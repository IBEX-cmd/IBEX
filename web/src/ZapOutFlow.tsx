// The zap out (docs/design_zap_out.md, owner 2026-12-06; Uniswap V4: docs/design_v4_zap.md): close a position
// into one token. The withdraw is the vault's own; the sale is one call to IBEX's zap (the IbexZap, or
// IbexZapV4 for a V4 pool) in the position's own pool, signed by the owner. A sale that does not happen leaves both tokens in the
// wallet (today's result) and a panel on the pool's page to try again.
import { useEffect, useState } from 'react'
import { toEventSelector, type TransactionReceipt } from 'viem'
import { client } from './chain'
import { savedKey } from './chainfacts'
import { ERC20_ABI, fetchPriceCheck, fetchV4SwapState, fetchZapPoolState, quoteV4, VAULT_ABI, VAULT2, ZAP, ZAP_ABI, ZAP_ROUTER, ZAP_V4, ZAP_V4_ABI, type VaultPool } from './vaultdata'
import { TxReplaced } from './replaced'
import { sendTx } from './wallet'
import { marketGapRefusal, planSellAll, planSellV4, SellDeclined, withdrawnFrom } from './zapout'

const WITHDRAWN_TOPIC = toEventSelector('PositionWithdrawn(uint256,address,uint256,uint256,uint256[])')
const SLIPPAGE_BPS = 100          // owner decision A: the deposit swap's 1%
const DEADLINE_S = 20 * 60
const KEEP_MS = 24 * 3600_000
const KEY = savedKey('ibex.zapout')
const OBSERVE_ABI = [
  { name: 'observe', type: 'function', stateMutability: 'view', inputs: [{ type: 'uint32[]' }],
    outputs: [{ type: 'int56[]' }, { type: 'uint160[]' }] },
] as const

type Tok = { addr: `0x${string}`; symbol: string; decimals: number }

/** a sale still to make: kept per owner for a day (section 4) */
export interface PendingSale {
  owner: string; positionId: string; poolId: string
  sell: Tok; buy: Tok
  amount: string            // raw units, as a string (bigint does not go through JSON)
  at: number
  hash?: `0x${string}`      // the sale's transaction once sent: checked before a sale is offered again
}

const loadAll = (): PendingSale[] => {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? '[]') as PendingSale[]
    return Array.isArray(all) ? all.filter((s) => Date.now() - s.at < KEEP_MS) : []
  } catch { return [] }
}
const saveAll = (all: PendingSale[]) => {
  try { localStorage.setItem(KEY, JSON.stringify(all)) } catch { /* storage full or off: the panel is a convenience */ }
  dispatchEvent(new Event(KEY))
}
const same = (a: PendingSale, b: { owner: string; positionId: string }) =>
  a.owner.toLowerCase() === b.owner.toLowerCase() && a.positionId === b.positionId
const putPending = (s: PendingSale) => saveAll([...loadAll().filter((x) => !same(x, s)), s])
const dropPending = (s: { owner: string; positionId: string }) => saveAll(loadAll().filter((x) => !same(x, s)))

const balanceOf = (token: `0x${string}`, owner: `0x${string}`) =>
  client.readContract({ address: token, abi: ERC20_ABI, functionName: 'balanceOf', args: [owner] }) as Promise<bigint>

/** the owner's balance once the read node has reached `block` (a node a block behind would show
 *  the balance before the withdraw); latest state only, no archive read */
async function balanceFrom(token: `0x${string}`, owner: `0x${string}`, block: bigint): Promise<bigint> {
  for (let i = 0; i < 20; i++) {
    if (await client.getBlockNumber({ cacheTime: 0 }).catch(() => 0n) >= block) return balanceOf(token, owner)
    await new Promise((r) => setTimeout(r, 1000))
  }
  throw new Error('read node behind')
}

function revertName(e: unknown): string {
  const c = (e as { cause?: { data?: { errorName?: string } } })?.cause
  return c?.data?.errorName ?? ((e as { message?: string })?.message?.match(/Error: ([A-Za-z0-9_]+)\(/)?.[1] ?? '')
}

/** Close `positionId` and sell what it paid in the other token for `buy` (section 2). `withdraw`
 *  is the page's own withdraw call, which reports its receipt. */
export async function closeIntoOne(a: {
  vp: VaultPool; positionId: bigint; owner: `0x${string}`; buy: Tok
  withdraw: (onReceipt: (r: TransactionReceipt) => void) => Promise<unknown>
  step: (l: string) => void
}): Promise<void> {
  const sell = (a.buy.addr.toLowerCase() === a.vp.token0.addr.toLowerCase() ? a.vp.token1 : a.vp.token0) as Tok
  const sellIs0 = sell.addr.toLowerCase() === a.vp.token0.addr.toLowerCase()
  // read before the withdraw is sent, and again after it: the increase is what arrived
  const before = await balanceOf(sell.addr, a.owner)
  let rcpt: TransactionReceipt | undefined
  await a.withdraw((r) => { rcpt = r })
  if (!rcpt) throw new Error('The position is closed, but its receipt could not be read. Both tokens are in your wallet.')
  const paid = withdrawnFrom(rcpt.logs, { diamond: VAULT2, topic: WITHDRAWN_TOPIC, positionId: a.positionId, owner: a.owner })
  if (!paid) throw new Error('The position is closed, but the vault’s record of what it paid could not be read, so nothing was sold. Both tokens are in your wallet.')
  const byEvent = sellIs0 ? paid.amount0 : paid.amount1
  if (byEvent === 0n) return                                  // it paid only the chosen token: nothing to sell
  // what actually arrived: a token that takes a cut on transfer makes the event overstate it, and
  // tokens the wallet already held are never sold (Auditor LOW 2)
  a.step('Position closed · reading what arrived')
  const after = await balanceFrom(sell.addr, a.owner, rcpt.blockNumber).catch(() => null)
  if (after === null) throw new Error(`The position is closed, but the ${sell.symbol} that arrived could not be read, so nothing was sold. Both tokens are in your wallet.`)
  const arrived = after > before ? after - before : 0n
  const amount = byEvent < arrived ? byEvent : arrived
  if (amount === 0n) throw new Error(`The position is closed, but no ${sell.symbol} arrived to sell. Both tokens are in your wallet.`)
  const pending: PendingSale = { owner: a.owner, positionId: a.positionId.toString(), poolId: a.vp.poolId, sell, buy: a.buy, amount: amount.toString(), at: Date.now() }
  putPending(pending)
  await sellPending({ s: pending, vp: a.vp, step: a.step })
}

const CANNOT_FILL = 'This pool refuses this swap, or cannot fill all of it. Nothing was sold. Keep both tokens.'

/** The sale in an up. or Uniswap V3 pool, planned from live reads. Throws with the reason for not selling. */
async function planV3(vp: VaultPool & { venue: 'up' | 'uni' }, s: PendingSale, sellIs0: boolean, amount: bigint) {
  // a community pool: its price against the curated market, within 1% (rule 6, owner decision C)
  if (vp.community) {
    const why = marketGapRefusal(await fetchPriceCheck(vp))
    if (why) throw new SellDeclined(why)
  }
  const [st, twap] = await Promise.all([
    fetchZapPoolState(vp),
    client.readContract({ address: VAULT2, abi: VAULT_ABI, functionName: 'twapInterval' }) as Promise<number>,
  ])
  if (!st) throw new Error('The pool could not be read. Try again in a minute.')
  const win = Number(twap)
  const obs = await client.readContract({ address: vp.pool, abi: OBSERVE_ABI, functionName: 'observe', args: [[win, 0]] })
    .catch(() => null)
  if (!obs || !(win > 0)) throw new SellDeclined('No swap here: the pool gives no average price. Keep both tokens.')
  const cum = obs[0]
  const avgTick = Math.floor(Number(cum[1] - cum[0]) / win)
  const plan = planSellAll({ amountIn: amount, sellToken0: sellIs0, tick: st.tick, avgTick, feePips: st.feePips, liquidity: st.liquidity, slippageBps: SLIPPAGE_BPS })
  const venue = ZAP_ROUTER[vp.venue]
  // a pool of a venue the page's chain does not have cannot be on its list: never a call with no router
  if (!venue) throw new Error('This venue has no swap route on this chain. Nothing was sold.')
  return {
    note: '',
    call: (deadline: bigint) => ({
      address: ZAP!, abi: ZAP_ABI, functionName: 'zap',
      args: [s.sell.addr, s.buy.addr, amount, amount, venue.kind, venue.addr,
             vp.venue === 'uni' ? st.feePips : vp.tickSpacing, plan.minOut, deadline],
    }),
  }
}

/** The sale in a Uniswap V4 pool (docs/design_v4_zap.md, section 3). The quote is taken after the withdraw, with the
 *  user's own liquidity out of the pool, as the wallet that will sell. */
async function planV4(vp: VaultPool, s: PendingSale, sellIs0: boolean, amount: bigint) {
  const st = await fetchV4SwapState(vp).catch(() => { throw new Error('The pool could not be read. Try again in a minute.') })
  if (st.state === 'noprice') throw new SellDeclined(vp.observed
    ? 'No swap just now: IBEX has no recent price for this pool. “+ New position” shows when it can have one and lets you ask. Try again once it does, or keep both tokens.'
    : 'No swap here: IBEX has no market price to check this pool against. Keep both tokens.')
  const quote = await quoteV4(st.key, sellIs0, amount, s.owner as `0x${string}`).catch(() => { throw new Error('The pool could not be read. Try again in a minute.') })
  if (quote === null) throw new SellDeclined(CANNOT_FILL)
  const fair = vp.observed ? 'its own recent price' : 'the market price'
  const plan = planSellV4({ amountIn: amount, sellToken0: sellIs0, quote, tick: st.tick, fairTick: st.fairTick, boundTicks: st.boundTicks, slippageBps: SLIPPAGE_BPS, fair })
  const least = (Number(plan.minOut) / 10 ** s.buy.decimals).toLocaleString(undefined, { maximumSignificantDigits: 6 })
  return {
    note: ` · pays at least ${least} ${s.buy.symbol} (${plan.underPct.toFixed(1)}% under ${fair})`,
    call: (deadline: bigint) => ({
      address: ZAP_V4!, abi: ZAP_V4_ABI, functionName: 'zap',
      args: [st.key, sellIs0, amount, amount, plan.minOut, 0n, deadline],
    }),
  }
}

/** Sell a pending sale (rules in section 3). Throws with the reason; the sale stays pending. */
export async function sellPending(a: { s: PendingSale; vp: VaultPool; step: (l: string) => void }): Promise<void> {
  const { s, vp } = a
  const owner = s.owner as `0x${string}`
  const v4 = vp.venue === 'v4'
  const zap = v4 ? ZAP_V4 : ZAP
  if (!zap) throw new Error('The swap is not available just now. Both tokens are in your wallet.')
  // a sale sent before: never sell a second time from the wallet's other holdings (Auditor LOW 3)
  if (s.hash) {
    const r = await client.getTransactionReceipt({ hash: s.hash }).catch(() => null)
    if (r?.status === 'success') { dropPending(s); return }
    if (!r) throw new Error('The swap sent earlier has not confirmed yet. Wait for it before trying again.')
    putPending({ ...s, hash: undefined })                     // it reverted: nothing was sold
  }
  const sellIs0 = s.sell.addr.toLowerCase() === vp.token0.addr.toLowerCase()
  const live = await balanceOf(s.sell.addr, owner)
  const amount = BigInt(s.amount) < live ? BigInt(s.amount) : live
  if (amount === 0n) { dropPending(s); throw new Error(`No ${s.sell.symbol} is left in your wallet to sell.`) }
  a.step('Checking the price')
  let plan = v4 ? await planV4(vp, s, sellIs0, amount) : await planV3(vp as VaultPool & { venue: 'up' | 'uni' }, s, sellIs0, amount)
  const allowance = await client.readContract({ address: s.sell.addr, abi: ERC20_ABI, functionName: 'allowance', args: [owner, zap] }) as bigint
  if (allowance < amount) {
    a.step(`Approve ${s.sell.symbol} for the swap · confirm in your wallet`)
    await sendTx({ address: s.sell.addr, abi: ERC20_ABI, functionName: 'approve', args: [zap, amount] },
                 { from: owner, onSent: () => a.step('Approval sent · waiting for it to confirm') })
    // an approval can wait in the wallet for minutes: a V4 sale is quoted again before it is signed
    if (v4) { a.step('Checking the price'); plan = await planV4(vp, s, sellIs0, amount) }
  }
  a.step(`Swap ${s.sell.symbol} to ${s.buy.symbol}${plan.note} · confirm in your wallet`)
  const deadline = BigInt(Math.floor(Date.now() / 1000) + DEADLINE_S)
  await sendTx(plan.call(deadline), { from: owner, onSent: (h) => { putPending({ ...s, hash: h }); a.step('Swap sent · waiting for it to confirm') } }).catch((e) => {
    if (e instanceof TxReplaced) { putPending({ ...s, hash: undefined }); throw e }   // its hash will never confirm: the sale is offered again
    const n = revertName(e)
    // a V4 floor can sit closer than 1% to the quote (it is never more than 3% under the fair price), so no figure there
    if (n === 'Undersold' && v4) throw new Error('The price moved too far against this swap. Nothing was sold. Try again in a few minutes, or keep both tokens.')
    if (n === 'Undersold') throw new Error('The price moved more than 1% against this swap. Nothing was sold. Try again in a few minutes, or keep both tokens.')
    if (n === 'PartialFill') throw new Error(CANNOT_FILL)
    if (n === 'Expired') throw new Error('The 20-minute deadline passed before the swap confirmed. Nothing was sold. Try again.')
    throw e
  })
  dropPending(s)
}

/** The sales still to make for this wallet on this pool, with Swap and Dismiss (section 4). Shown
 *  only while the owner's own wallet is connected. */
export function PendingSales({ vp, account, run, busy, status, statusAt }: {
  vp: VaultPool; account: `0x${string}` | null
  run: (label: string, fn: (step: (l: string) => void) => Promise<unknown>) => Promise<boolean>
  busy: string
  /** the page's last action and its outcome: a sale's refusal is shown in its own panel, since the
   *  position's card is gone after the withdraw (Checker nit on 90d8c08) */
  status: string; statusAt: string
}) {
  const [all, setAll] = useState(loadAll)
  useEffect(() => {
    const on = () => setAll(loadAll())
    addEventListener(KEY, on); addEventListener('storage', on)
    return () => { removeEventListener(KEY, on); removeEventListener('storage', on) }
  }, [])
  const mine = account ? all.filter((s) => s.owner.toLowerCase() === account.toLowerCase() && s.poolId.toLowerCase() === vp.poolId.toLowerCase()) : []
  // a sale sent before the tab closed: a mined one clears the panel without asking
  useEffect(() => {
    for (const s of mine) if (s.hash) client.getTransactionReceipt({ hash: s.hash }).then((r) => { if (r.status === 'success') dropPending(s) }).catch(() => {})
  }, [mine.map((s) => s.hash).join()])  // eslint-disable-line react-hooks/exhaustive-deps
  if (mine.length === 0) return null
  return (
    <>
      {mine.map((s) => {
        const amt = Number(BigInt(s.amount)) / 10 ** s.sell.decimals
        return (
          <div key={s.positionId} className="zapoutpending">
            {/* decided text (owner, 2026-12-06) */}
            You received {amt.toLocaleString(undefined, { maximumSignificantDigits: 6 })} {s.sell.symbol} from #{s.positionId}. Swap it to {s.buy.symbol}?
            {' '}<button className="act" disabled={!!busy} onClick={() => run(`Swapping to ${s.buy.symbol} #${s.positionId}`, (step) => sellPending({ s, vp, step }))}>Swap</button>
            {' '}<button className="act ghosted" disabled={!!busy} onClick={() => dropPending(s)}>Dismiss</button>
            {(status || busy) && statusAt.endsWith(`#${s.positionId}`) && <div className={status ? 'err' : 'busy'}>{status || `${busy}…`}</div>}
          </div>
        )
      })}
    </>
  )
}
