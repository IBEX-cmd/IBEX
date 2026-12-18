// "Balance & deposit" with the swap in the Uniswap V4 pool itself, through IbexZapV4 (docs/design_v4_zap.md,
// sections 3 and 3.2). The reads and the quote; the sizing is zap2.ts, the price rules zapout.ts.
import { centeredRange } from './zap'
import { EdgeDeclined, SALE_BOOK_TICKS, saleCostBps, sizeOwnSwap, sqrtLimitX96, swapWindow, SwapDeclined, sqrtPriceAfter } from './zap2'
import { planSellV4, SellDeclined } from './zapout'
import { fetchPriceCheck, fetchV4Book, fetchV4SwapState, gapLimitPct, quoteV4, type PriceCheck, type V4Key, type VaultPool } from './vaultdata'

export interface OwnPlan {
  sellToken0: boolean; amountIn: bigint; minOut: bigint
  key: V4Key; sqrtLimit: bigint
  /** the floor, in percent under the fair price (everything counted) */
  underPct: number
}
/** 'fits': no swap needed. 'stop': no swap anywhere just now (the pool is pushed or has no price: the deposit waits
 *  too). 'refused': not in this pool, so the curated route may be used (the owner's decision of 2026-12-16). */
export type OwnSwap = { state: 'ok'; plan: OwnPlan } | { state: 'fits' } | { state: 'stop' | 'refused'; why: string }

/** what the fair price of a V4 pool is called on the page */
export const fairName = (vp: VaultPool) => (vp.observed ? 'its own recent price' : 'the market price')
const REFUSES = 'No swap here: this pool refuses it, or cannot fill all of it. Use a smaller amount, or bring both tokens.'
const amountText = (raw: bigint, t: { symbol: string; decimals: number }) =>
  `${(Number(raw) / 10 ** t.decimals).toLocaleString(undefined, { maximumSignificantDigits: 3 })} ${t.symbol}`

/** Plan (or, with `fixed`, judge again) the swap in this pool. `limitPct` is the form's own limit for the band
 *  chosen. `check` is the page's reading of the pool's price, read here when absent. A read that failed throws. */
export async function ownSwap(vp: VaultPool, bal0: bigint, bal1: bigint, widthBps: number, limitPct: number, from: `0x${string}`,
  o: { check?: PriceCheck; fixed?: { sellToken0: boolean; amountIn: bigint } } = {}): Promise<OwnSwap> {
  const [st, check] = await Promise.all([fetchV4SwapState(vp), o.check ?? fetchPriceCheck(vp)])
  // the pool is past its bound of the fair price: it has one, and is too far from it (Checker nit at 1d60e98)
  if (st.state === 'ok' && check.state === 'held' && check.bound) return { state: 'stop', why: pushed(st.tick, st.fairTick, st.boundTicks, fairName(vp)) }
  if (st.state === 'noprice' || (check.state !== 'ok' && check.state !== 'failed')) return { state: 'stop',
    why: vp.observed ? 'No swap just now: IBEX has no recent price for this pool.' : 'No swap just now: no average price for these two tokens. Bring both tokens, or try later.' }
  if (check.state !== 'ok' || check.midTick === undefined) throw new Error('price check failed')
  const book = await fetchV4Book(vp, st)
  const win = swapWindow({ fairTick: st.fairTick, boundTicks: st.boundTicks, formMidTick: check.midTick, formLimitPct: gapLimitPct(check, limitPct) })
  const range = (tick: number) => centeredRange(tick, vp.tickSpacing, widthBps)
  const fair = fairName(vp)
  try {
    let sellToken0: boolean, amountIn: bigint, quote: bigint | null
    if (o.fixed) {
      ({ sellToken0, amountIn } = o.fixed)
      if (sqrtPriceAfter(book, win, sellToken0, Number(amountIn)) === null) return { state: 'refused', why: 'The pool’s price moved, so this swap no longer fits.' }
      quote = await quoteV4(st.key, sellToken0, amountIn, from)
    } else {
      // sized once with no fee, then with what the pool really keeps (its fee and whatever its hook takes)
      const first = sizeOwnSwap({ bal0, bal1, book, win, range, cost: 0 })
      if (first === null) return { state: 'fits' }
      const q = await quoteV4(st.key, first.sellToken0, first.amountIn, from)
      if (q === null) return { state: 'refused', why: REFUSES }
      const size = sizeOwnSwap({ bal0, bal1, book, win, range, cost: Math.min(0.5, Math.max(0, 1 - Number(q) / first.midOut)) })
      if (size === null) return { state: 'fits' }
      ;({ sellToken0, amountIn } = size)
      quote = await quoteV4(st.key, sellToken0, amountIn, from)
    }
    if (quote === null) return { state: 'refused', why: REFUSES }
    const p = planSellV4({ amountIn, sellToken0, quote, tick: st.tick, fairTick: st.fairTick, boundTicks: st.boundTicks, slippageBps: 100, fair })
    return { state: 'ok', plan: { sellToken0, amountIn, minOut: p.minOut, key: st.key, sqrtLimit: sqrtLimitX96(win, sellToken0), underPct: p.underPct } }
  } catch (e) {
    if (e instanceof SwapDeclined) {
      const t = e.most?.sellToken0 ? vp.token0 : vp.token1
      // a pool already outside the window cannot be told apart by size: judged by rule 1 first
      if (Math.abs(st.tick - st.fairTick) > Math.min(100, st.boundTicks)) return { state: 'stop', why: pushed(st.tick, st.fairTick, st.boundTicks, fair) }
      if (e instanceof EdgeDeclined) return { state: 'refused', why: e.message }
      return { state: 'refused', why: e.most && e.most.amount > 0n
        ? `This swap is too large for this pool: it can take about ${amountText(e.most.amount, t)} here. Use a smaller amount, or bring both tokens.`
        : 'No swap in this pool with this band: it would move the price too far for the deposit. Use a wider band, or bring both tokens.' }
    }
    if (e instanceof SellDeclined) return e.rule === 'pushed' ? { state: 'stop', why: pushed(st.tick, st.fairTick, st.boundTicks, fair) }
      : { state: 'refused', why: e.rule === 'cost' ? `This swap would pay about ${e.pct}% less than ${fair}, everything counted (limit 2.5%). Use a smaller amount, or bring both tokens.` : REFUSES }
    throw e
  }
}

/** Could a panic sell or a stop on this V4 pool go through today? The cost of selling everything the position is worth,
 *  in bps under the price its floor is built on (saleCostBps), or why there is no figure. Uniswap's quoter is asked for
 *  the whole sale, so a hook that refuses a large one, or takes more of it, shows here too. */
export async function stopSaleCost(vp: VaultPool, sell0: boolean, held: (sqrtP: number) => { amount0: number; amount1: number },
  from: `0x${string}`, own?: { lower: number; upper: number; liq: number }): Promise<number | 'noprice'> {
  const st = await fetchV4SwapState(vp)
  if (st.state === 'noprice') return 'noprice'
  const p = st.sqrtP ** 2, h = held(st.sqrtP)
  const amount = Math.floor(sell0 ? h.amount0 + h.amount1 / p : h.amount1 + h.amount0 * p)
  if (!(amount >= 1)) return 0
  const [paid, book] = await Promise.all([quoteV4(st.key, sell0, BigInt(amount), from), own ? fetchV4Book(vp, st, SALE_BOOK_TICKS + 2) : null])
  if (paid === null) return Infinity
  return saleCostBps({ sqrtP: st.sqrtP, sell0, amount, paid: Number(paid), fairTick: st.fairTick, own: own && book ? { ...own, book } : undefined })
}

const pct = (ticks: number) => ((Math.pow(1.0001, ticks) - 1) * 100).toFixed(1)
const pushed = (tick: number, fairTick: number, bound: number, fair: string) =>
  `No swap just now: this pool's price is ${pct(Math.abs(tick - fairTick))}% from ${fair} (limit ${pct(Math.min(100, bound))}%). Wait a few minutes, or bring both tokens.`
