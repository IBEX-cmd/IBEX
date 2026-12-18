/** "Balance & deposit" on a Uniswap V4 pool: the swap runs in a CURATED up. or Uniswap V3 pool of
 *  the same pair, the deposit goes into the V4 pool (docs/design_v4_swap_in.md). So the planner
 *  has two pools: the band's ratio comes from the V4 pool's tick, which the swap does not move;
 *  the fill, its fee, its impact and its floor come from the swap pool.
 *
 *  Pure arithmetic with no imports, so `node zap2.test.mjs` reads it directly (as sim.ts). */

const sqrtAt = (tick: number) => Math.pow(1.0001, tick / 2)

/** the swap pool's live price may sit this far from the curated 5-minute average (rule 4) */
export const SWAP_AVG_LIMIT_TICKS = 100
/** the most the swap may move the swap pool (rule 3; the zap's own limit on the other venues) */
export const SWAP_MAX_IMPACT_BPS = 300

/** the planner's reason for offering no swap; the form shows it where the swap line would be. `most`: how much of the
 *  token sold the V4 pool itself could take (sizeOwnSwap) */
export class SwapDeclined extends Error {
  most?: { sellToken0: boolean; amount: bigint }
  constructor(message: string, most?: { sellToken0: boolean; amount: bigint }) { super(message); this.most = most }
}
/** the only fit there was sits at the band's edge, where the next trade leaves the band next to nothing to take */
export class EdgeDeclined extends SwapDeclined {
  constructor() { super('The price is right at the edge of this band just now. Try again in a moment, or choose a wider band.') }
}

export interface TwoPoolPlan {
  sellToken0: boolean
  amountIn: bigint
  /** the zap's floor: 1% (slippageBps) under the BETTER of the live fill and the fill at the average */
  minOut: bigint
  /** what the swap is expected to pay at the swap pool's live price, raw units of the token bought */
  expectedOut: number
  /** how far the floor sits under the expected live fill, in bps. Under half the tolerance the
   *  form warns: the price is moving against the seller and the swap may not go through (rule 5) */
  marginBps: number
}

/** token0 : token1 one unit of liquidity needs at the sqrt price `sp`. Infinity = all token0 (price at or
 *  below the band's lower edge), 0 = all token1 (at or above its upper one). The exact price, not its tick: near the
 *  edge of a one-spacing band half a tick sold far too much (Auditor LOW at c5a9fb4). */
function bandRatio(sp: number, lower: number, upper: number): number {
  const [sa, sb] = [sqrtAt(lower), sqrtAt(upper)]
  if (sp <= sa) return Infinity
  if (sp >= sb) return 0
  return (1 / sp - 1 / sb) / (sp - sa)
}

/** A swap under 4% of the side being sold is mostly fee, and is left out when the band uses at least this much of the
 *  amounts without it. Near the edge of a one-spacing band a tiny swap is all it needs, and without it the band takes
 *  little or nothing (Auditor LOW at bcb8c13) */
const FIT_SHARE = 0.9
/** the share of the amounts' value a band takes as they are: `r` is the token0 : token1 it needs, `p` the price */
export function bandUses(b0: number, b1: number, r: number, p: number): number {
  const used = r === Infinity ? b0 * p : r === 0 ? b1 : ((m) => m * r * p + m)(Math.min(b1, b0 / r))
  return used / (b0 * p + b1)
}
/** the share at which a band still counts as taking the amounts once the price has moved a little further */
const FIT_FURTHER = 0.5
/** how far "a little further" is, in ticks: half of one, less where the band is only a few ticks wide */
const further = (b: { tickLower: number; tickUpper: number }) => Math.min(0.5, (b.tickUpper - b.tickLower) / 20)

/** the swap pool's sqrt price after `amountIn` is sold into it, inside the current tick's liquidity */
function sqrtAfter(sp: number, sellToken0: boolean, amountIn: number, feePips: number, L: number): number {
  const eff = amountIn * (1 - feePips / 1e6)
  return sellToken0 ? 1 / (1 / sp + eff / L) : sp + eff / L
}

/** Plan the one swap that leaves the two balances in the ratio the V4 band needs.
 *  Null when the balances already fit closely enough that a swap would only cost fees.
 *  Throws SwapDeclined with the reason when a rule refuses the swap.
 *
 *  `tickLower`/`tickUpper` are the band the V4 deposit will mint (the caller's centeredRange on
 *  the V4 tick), `v4SqrtP` the V4 pool's sqrt price. `avgTick` is the curated 5-minute average of the pair, from the price
 *  reference the V4 pool's facade reads. */
export function planTwoPool(a: {
  bal0: bigint; bal1: bigint
  v4SqrtP: number; tickLower: number; tickUpper: number
  /** the band as it would be with the V4 pool at another tick */
  range: (tick: number) => { tickLower: number; tickUpper: number } | null
  swapTick: number; swapFeePips: number; swapLiquidity: number
  avgTick: number
  slippageBps: number
}): TwoPoolPlan | null {
  // rule 4: the swap pool must be at the curated average
  const off = Math.abs(a.swapTick - a.avgTick)
  if (!Number.isFinite(off) || off > SWAP_AVG_LIMIT_TICKS) throw new SwapDeclined(
    `No swap just now: the swap pool's price is ${(Math.abs(Math.pow(1.0001, a.swapTick - a.avgTick) - 1) * 100).toFixed(1)}% from the 5-minute average (limit 1%). Wait a few minutes, or bring both tokens.`)
  const L = a.swapLiquidity
  if (!(L > 0)) throw new SwapDeclined('No swap just now: the swap pool has no liquidity at its price.')

  const [b0, b1] = [Number(a.bal0), Number(a.bal1)]
  const r = bandRatio(a.v4SqrtP, a.tickLower, a.tickUpper)
  const f = 1 - a.swapFeePips / 1e6
  const sp = sqrtAt(a.swapTick)
  // which token is in excess of what the band needs
  const sellToken0 = r === 0 ? true : r === Infinity ? false : (b1 > 0 ? b0 / b1 : Infinity) > r
  const held = sellToken0 ? a.bal0 : a.bal1
  if (held <= 0n) return null

  // the fill is the geometric mean of the swap pool's price before and after (dy/dx = √p_pre·√p_post),
  // and the price after depends on the amount: solve, see where the swap lands, solve again
  let fill = sp * sp          // token1 per token0, raw units
  let sold = 0
  for (let i = 0; i < 4; i++) {
    sold = sellToken0
      ? (r === 0 ? b0 : (b0 - r * b1) / (1 + r * fill * f))
      : (r === Infinity ? b1 : (r * b1 - b0) / (r + f / fill))
    sold = Math.max(0, Math.min(sold, sellToken0 ? b0 : b1))
    const after = sqrtAfter(sp, sellToken0, sold, a.swapFeePips, L)
    if (!(after > 0) || !Number.isFinite(after)) throw new SwapDeclined('This swap is too large for the swap pool. Use a smaller amount, or bring both tokens.')
    fill = sp * after
  }
  // Number() rounds to nearest: never plan to sell a wei more than is there
  let amountIn = BigInt(Math.floor(sold))
  if (amountIn > held) amountIn = held
  // under 4% of the side being sold the swap is all fee and no fit; the vault returns the sliver
  if (amountIn <= 0n || ((amountIn * 100n) / held < 4n && bandUses(b0, b1, r, a.v4SqrtP ** 2) >= FIT_SHARE)) return null

  // all of a token sold leaves one side at zero: that is a one-sided range order, not the centred band the button names
  if (amountIn === held) return null

  // rule 3: the swap's own impact on the swap pool
  const after = sqrtAfter(sp, sellToken0, Number(amountIn), a.swapFeePips, L)
  const impact = Math.abs((after * after) / (sp * sp) - 1)
  if (impact * 10_000 > SWAP_MAX_IMPACT_BPS) throw new SwapDeclined(
    `This swap would move the swap pool's price about ${(impact * 100).toFixed(1)}% (limit ${SWAP_MAX_IMPACT_BPS / 100}%). Use a smaller amount, or bring both tokens.`)

  // rule 5: the floor is the tolerance under the BETTER of the live fill and the fill at the
  // average (same fee, same impact). A pool pushed against the seller inside rule 4's limit still
  // fills, at up to that much worse; nothing fills more than the tolerance under the average.
  const liveFill = sp * after
  const expectedOut = sellToken0 ? Number(amountIn) * f * liveFill : (Number(amountIn) * f) / liveFill

  // a fit right at the band's edge is none (as sizeOwnSwap). This swap does not move the V4 pool, so any trade there may
  // carry its price over the edge, either way: the band must take 90% now and still half a little further on each side
  const [n0, n1] = sellToken0 ? [b0 - Number(amountIn), b1 + expectedOut] : [b0 + expectedOut, b1 - Number(amountIn)]
  const takes = (ticks: number) => {
    const x = a.v4SqrtP * sqrtAt(ticks), b = a.range(Math.floor((2 * Math.log(x)) / Math.log(1.0001) + 1e-9))
    return b ? bandUses(n0, n1, bandRatio(x, b.tickLower, b.tickUpper), x * x) : 0
  }
  if (bandUses(n0, n1, r, a.v4SqrtP ** 2) < FIT_SHARE || takes(further(a)) < FIT_FURTHER || takes(-further(a)) < FIT_FURTHER) throw new EdgeDeclined()

  const avgOverLive = Math.pow(1.0001, a.avgTick - a.swapTick)    // token1 per token0, average ÷ live
  const outAtAvg = sellToken0 ? expectedOut * avgOverLive : expectedOut / avgOverLive
  const better = Math.max(expectedOut, outAtAvg)
  const minOut = BigInt(Math.floor(Math.max(0, better) * (1 - a.slippageBps / 10_000)))
  const marginBps = expectedOut > 0 ? ((expectedOut - Number(minOut)) / expectedOut) * 10_000 : 0
  return { sellToken0, amountIn, minOut, expectedOut, marginBps }
}

/** Rule 1: which candidate the swap goes through. A candidate is a curated up. or Uniswap V3
 *  pool of the same pair that passed the depth floor and whose plan was not declined. A pool
 *  that is the price reference of either token is the swap pool ONLY when no other candidate
 *  is left (with it, rule 4 compares a pool with its own average), even if its plan pays more.
 *  Among the rest: the one that pays the most out for what it sells. Null when there is none. */
export function chooseSwapPool<T extends { isReference: boolean; plan: TwoPoolPlan }>(candidates: T[]): T | null {
  const rate = (c: T) => c.plan.expectedOut / Number(c.plan.amountIn)
  const best = (list: T[]) => list.reduce<T | null>((b, c) => (b === null || rate(c) > rate(b) ? c : b), null)
  return best(candidates.filter((c) => !c.isReference)) ?? best(candidates.filter((c) => c.isReference))
}

// ── the swap in the V4 pool the deposit goes into (docs/design_v4_zap.md, section 3.2) ──────────

/** the room left between where the swap ends and the limit the deposit is refused at (rule 6) */
export const OWN_SWAP_ROOM_TICKS = 10

/** how far from its price the book is followed for a stop's sale: 40% down. A sale's average cost is well below how far
 *  it moves the price (the widest allowance is 10%) */
export const SALE_BOOK_TICKS = 5000
/** a V4 pool's price and the liquidity around it: `net` holds every initialised tick as far as it was read */
export interface PoolBook { tick: number; sqrtP: number; liq: number; net: ReadonlyMap<number, number> }
/** the ticks the pool's price must stay between for the deposit that follows to be taken */
export interface SwapWindow { lo: number; hi: number }

/** Rules 6 and 7: the lesser of the facade's bound around the average it uses and the form's own limit around the
 *  average the form shows. The form refuses AT its limit, the facade only past its own, so the form's is a tick further in. */
export function swapWindow(a: { fairTick: number; boundTicks: number; formMidTick: number; formLimitPct: number }): SwapWindow {
  const form = Math.floor(Math.log(1 + a.formLimitPct / 100) / Math.log(1.0001)) - 1
  return { lo: Math.max(a.fairTick - a.boundTicks, Math.ceil(a.formMidTick) - form),
           hi: Math.min(a.fairTick + a.boundTicks, Math.floor(a.formMidTick) + form) }
}
/** rule 7: the swap's own price limit, without the room */
export const sqrtLimitX96 = (w: SwapWindow, sellToken0: boolean): bigint => BigInt(Math.floor(sqrtAt(sellToken0 ? w.lo : w.hi) * 2 ** 96))

/** Sell `amount` tick by tick, the fee taken as 0 (which moves the price most), no further than `end`.
 *  `left` is what the pool did not take on the way there, `liq` the liquidity where it stopped. */
function walk(b: PoolBook, sell0: boolean, amount: number, end: number): { sqrtP: number; out: number; left: number; liq: number } {
  let at = b.sqrtP, L = b.liq, left = amount, out = 0
  if (sell0 ? at <= end : at >= end) return { sqrtP: at, out, left, liq: L }
  const ticks = [...b.net.keys()].filter((t) => (sell0 ? t <= b.tick : t > b.tick)).sort((x, y) => (sell0 ? y - x : x - y))
  for (const t of [...ticks, null]) {
    const edge = t === null ? end : sell0 ? Math.max(end, sqrtAt(t)) : Math.min(end, sqrtAt(t))
    const need = sell0 ? L * (1 / edge - 1 / at) : L * (edge - at)
    if (left <= need) {
      const to = sell0 ? 1 / (1 / at + left / L) : at + left / L
      return { sqrtP: to, out: out + (sell0 ? L * (at - to) : L * (1 / at - 1 / to)), left: 0, liq: L }
    }
    left -= Math.max(0, need)
    out += sell0 ? L * (at - edge) : L * (1 / at - 1 / edge)
    at = edge
    if (edge === end) break
    L += (sell0 ? -1 : 1) * b.net.get(t!)!
  }
  return { sqrtP: at, out, left, liq: L }
}
/** Past the window on the side the swap does NOT push towards: a pool that drifted there is left there by a small sale,
 *  and the deposit after it is refused (Auditor LOW at 6a6441f) */
const pastOther = (w: SwapWindow, sell0: boolean, sp: number) => (sell0 ? sp > sqrtAt(w.hi) : sp < sqrtAt(w.lo))
/** the pool's sqrt price after the sale, or null when it would end outside the window (less its room on the side it
 *  pushes towards) */
export function sqrtPriceAfter(b: PoolBook, w: SwapWindow, sell0: boolean, amount: number): number | null {
  const r = walk(b, sell0, amount, sqrtAt(sell0 ? w.lo + OWN_SWAP_ROOM_TICKS : w.hi - OWN_SWAP_ROOM_TICKS))
  return r.left > 0 || pastOther(w, sell0, r.sqrtP) ? null : r.sqrtP
}

/** What a panic sell or a stop would lose in this V4 pool if it sold `amount` now, in bps under the price its floor is
 *  built on: of the pool's price and the curated average, the one that pays the seller more (docs/design_v4_stop.md,
 *  section 3). `paid` is what Uniswap's quoter says the pool pays for the WHOLE sale: its fee, its hook and the movement
 *  are all in it. But the quoter sells into the position's own liquidity too, and the vault takes that out first: with
 *  `own`, the payout shrinks by what the book loses without it. The book is followed for SALE_BOOK_TICKS; what is still
 *  unsold there counts as paid nothing. Infinity when that is more than half (no allowance could cover it), or when only
 *  the position's own liquidity goes on from there: the sale would be left unfinished, and the zap refuses that. */
export function saleCostBps(a: { sqrtP: number; sell0: boolean; amount: number; paid: number; fairTick: number
  own?: { book: PoolBook; lower: number; upper: number; liq: number } }): number {
  let out = a.paid
  if (a.own) {
    const { book, lower, upper, liq } = a.own
    const b = { ...book, net: new Map(book.net) }
    if (b.tick >= lower && b.tick < upper) b.liq = Math.max(0, b.liq - liq)
    if (b.net.has(lower)) b.net.set(lower, b.net.get(lower)! - liq)
    if (b.net.has(upper)) b.net.set(upper, b.net.get(upper)! + liq)
    const end = book.sqrtP * sqrtAt(a.sell0 ? -SALE_BOOK_TICKS : SALE_BOOK_TICKS)
    const all = walk(book, a.sell0, a.amount, end), rest = walk(b, a.sell0, a.amount, end)
    const none = 1e-9 * Math.max(liq, book.liq)      // a billionth is what sums of large numbers can differ by
    if (rest.left > a.amount / 2 || (rest.left > a.amount * 1e-9 && rest.liq <= none && all.liq > none)) return Infinity
    out *= rest.out / all.out
  }
  const live = a.sqrtP ** 2, fair = Math.pow(1.0001, a.fairTick)
  const best = a.sell0 ? a.amount * Math.max(live, fair) : a.amount / Math.min(live, fair)
  return (1 - out / best) * 10_000
}

/** The one swap in the pool itself that leaves the balances in the ratio of the band minted AFTER it, at the price it
 *  leaves behind. `cost` is the part of the output the pool and its hook keep; `midOut` what the sale pays without it.
 *  Null when the amounts already fit. Throws SwapDeclined, with how much the pool can take, when the window is in the way. */
export function sizeOwnSwap(a: {
  bal0: bigint; bal1: bigint; book: PoolBook; win: SwapWindow; cost: number
  range: (tick: number) => { tickLower: number; tickUpper: number } | null
}): { sellToken0: boolean; amountIn: bigint; midOut: number } | null {
  const [b0, b1] = [Number(a.bal0), Number(a.bal1)]
  // token0 : token1 the band needs when the price is sp
  const need = (sp: number) => {
    const tick = Math.floor((2 * Math.log(sp)) / Math.log(1.0001) + 1e-9)
    const r = a.range(tick)
    if (!r) throw new SwapDeclined('no band at this price')
    const [sa, sb] = [sqrtAt(r.tickLower), sqrtAt(r.tickUpper)]
    return sp <= sa ? Infinity : sp >= sb ? 0 : (1 / sp - 1 / sb) / (sp - sa)
  }
  const excess0 = (n0: number, n1: number, r: number) => (r === Infinity ? false : n0 > r * n1)
  const sell0 = excess0(b0, b1, need(a.book.sqrtP))
  const held = sell0 ? a.bal0 : a.bal1
  if (held <= 0n) return null
  const end = sqrtAt(sell0 ? a.win.lo + OWN_SWAP_ROOM_TICKS : a.win.hi - OWN_SWAP_ROOM_TICKS)
  const at = (s: number) => walk(a.book, sell0, s, end)
  /** after selling s, is there still too much of the token being sold? */
  const more = (s: number) => {
    const { sqrtP, out } = at(s), got = out * (1 - a.cost)
    const [n0, n1] = sell0 ? [b0 - s, b1 + got] : [b0 + got, b1 - s]
    return excess0(n0, n1, need(sqrtP)) === sell0 && (sell0 ? n0 : n1) > 0
  }
  const all = Number(held)
  const room = all - at(all).left
  const top = Math.min(all, room)
  // before any search: amounts that fit as they are but for a sliver (under 4%, the rule below) need no swap. Asked at
  // the price now, which asks for more than a sale that moves it, so nothing that needs a swap gets past here
  const p = a.book.sqrtP ** 2, fits = bandUses(b0, b1, need(a.book.sqrtP), p) >= FIT_SHARE, s4 = all * 0.04, got4 = s4 * (sell0 ? p : 1 / p) * (1 - a.cost)
  if (fits && excess0(sell0 ? b0 - s4 : b0 + got4, sell0 ? b1 + got4 : b1 - s4, need(a.book.sqrtP)) !== sell0) return null
  // as planZap: a fit right at the band's edge is none, since the next trade carries the price over it. The sale, in whole
  // units, must leave a band that takes 90% at the price it leaves, and still half of it half a tick further on (less where
  // a spacing is only a few ticks)
  const holds = (sale: bigint) => {
    const s = Number(sale), { sqrtP, out } = at(s), got = out * (1 - a.cost)
    const [n0, n1] = sell0 ? [b0 - s, b1 + got] : [b0 + got, b1 - s]
    const r = a.range(Math.floor((2 * Math.log(sqrtP)) / Math.log(1.0001) + 1e-9))
    const on = sqrtP * sqrtAt((r ? further(r) : 0) * (sell0 ? -1 : 1))
    return bandUses(n0, n1, need(sqrtP), sqrtP ** 2) >= FIT_SHARE && bandUses(n0, n1, need(on), on ** 2) >= FIT_FURTHER
  }
  // the SMALLEST sale that fits and holds: a sale that carries the price over a spacing's edge moves the band, so a narrow
  // band can fit again at a far larger one, which pays fees for nothing
  let amountIn: bigint | null = null, sliver = false, passed = false, before = true
  for (let i = 1; i <= 200 && amountIn === null && !sliver; i++) {
    const now = more((top * i) / 200)
    if (before && !now) {
      let lo = (top * (i - 1)) / 200, hi = (top * i) / 200
      for (let k = 0; k < 80; k++) { const mid = (lo + hi) / 2; if (more(mid)) lo = mid; else hi = mid }
      const sale = BigInt(Math.floor(lo))
      // as planTwoPool: under 4% of the side being sold the swap is all fee and no fit
      sliver = fits && (sale * 100n) / held < 4n
      if (holds(sale)) amountIn = sale
      else passed = true
    }
    before = now
  }
  if (sliver) return null
  // the reason is the fit passed over, not the far larger sale a later one would need
  if (amountIn === null && passed) throw new EdgeDeclined()
  if (amountIn === null && before && room < all) throw new SwapDeclined('This swap is too large for the pool.', { sellToken0: sell0, amount: BigInt(Math.floor(Math.max(0, room))) })
  if (amountIn === null || amountIn <= 0n) return null
  const end1 = at(Number(amountIn))
  if (pastOther(a.win, sell0, end1.sqrtP)) throw new SwapDeclined('The pool is past the limit and this swap does not bring it back.')
  return { sellToken0: sell0, amountIn, midOut: end1.out }
}
