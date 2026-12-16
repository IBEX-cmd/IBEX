// POST /api/v1/build/zap-out (docs/design_agent_zap_out.md): after a withdrawal has landed, the unsigned transactions
// that sell ONE of the two tokens it paid for the other, in the position's own pool. The first answer is the approval
// alone, the second, once that has landed, the sale alone. The amount and the pool are read from the withdrawal's own
// receipt, never given by the caller. REFUSED whenever a check fails or could not be read: the wallet then holds both
// tokens, which is what a withdrawal gives anyway.
import { CHAIN_ID, DIAMOND, MULTICALL3, ZAP, ZAP_ROUTERS } from './addresses.js'
import { POOLS, TOKENS } from './pools.js'
import { word, wordAt, boolAt, intAt } from './abi.js'
import { averageTick, MIN_TICK, MAX_TICK } from './ticks.js'
import { zapApproveTx, zapTx, shapeOf, responseShape, SELECTORS as BUILT } from './build.js'
import { revertName, UNREAD } from './withdraw_build.js'
import { TWAP_S, DEADLINE_S } from './deposit_build.js'

export const SELECTORS = { balanceOf: '0x70a08231', allowance: '0xdd62ed3e', getEthBalance: '0x4d2301cc', slot0: '0x3850c7bd', twapInterval: '0x3c1d5df0',
  observe: '0x883bdbfd', fee: '0xddca3f43', liquidity: '0x1a686502', allowedRouter: '0x30ca07d5' }
// crosscheck.mjs holds each to cast's keccak. Written without their 0x: the repository refuses 0x + 64 hex, as a key.
export const TOPICS = { // Transfer(address,address,uint256); Burn(address,int24,int24,uint128,uint256,uint256); PositionWithdrawn(uint256,address,uint256,uint256,uint256[])
  transfer: '0x' + 'ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', burn: '0x' + '0c396cd989a39f4459b5fa1aed6a9a8dcdbc45908acfd67e028cd568da98982c',
  withdrawn: '0x' + '7233cca5a950c6a5053dbb399fa3581928fbad4876aa9aa008e7fff0965b0e04' }
const SEL = SELECTORS
const OBSERVE = SEL.observe + word(32n) + word(2n) + word(BigInt(TWAP_S)) + word(0n)
export const MAX_AGE_S = 86_400               // a withdrawal at most a day old, as on the site
// the site's own numbers (web/src/zapout.ts); crosscheck.mjs runs the two planners over one grid
export const AVG_LIMIT_TICKS = 100, MAX_IMPACT_BPS = 300, SLIPPAGE_BPS = 100
const low = (a) => a.toLowerCase()
const BY_POOL = new Map(POOLS.map((p) => [low(p.pool), p]))
const get = (r, f) => { try { return r && r.success ? f(r.data) : UNREAD } catch { return UNREAD } }
const one = (d) => { if (d.length !== 66) throw new Error('unexpected length'); return wordAt(d, 0) }
const topicOf = (a) => '0x' + low(a).slice(2).padStart(64, '0')

// Fixed text on the answer. The owner approves this wording.
export const ZAP_NOTES = {
  approval: 'This is the approval alone, of exactly the amount, to IBEX\'s zap. Send it with the nonce in `summary.nonce` and no other, wait until it has landed, then ask again with the same body: that answer is the sale.',
  sale: 'The sale is in the pool the position was in, of all the withdrawal paid you in that token. It fails, and sells nothing, if it would pay less than `minOut` or lands after `deadline`.',
  fee: 'IBEX takes no fee on the sale. The pool\'s own fee is charged and is counted in `minOut` and `expectedOut`.',
  once: 'Send each of the two transactions once. If the position was closed on ibex.farm, its page may go on offering the same sale: make it in one place only.',
}
export const ZAP_WHAT_OK_DOES_NOT_MEAN = [
  'The price can change before your transaction lands: `minOut` is what protects the sale, and past it the sale fails and sells nothing.',
  '"ok" says the call would have run at that block, from your address. It does not say the call is wise.',
]

/** What a withdrawal paid, from its transaction (readTxAndSimulate's read): {pool, positionId, amounts: [a0, a1], nonce}
 *  or {refused}. Four things must hold: it succeeded and the wallet itself sent it to the vault; the vault's own event,
 *  once, names the wallet and the call's position; exactly one pool of the list had liquidity burned; and the two
 *  tokens of THAT pool were really paid by the vault to the wallet, at least what the event says. Without the last
 *  one a hostile token in another pool could burn a speck in a listed pool from inside its own transfer. */
export function paidBy(t, wallet) {
  const who = low(wallet), refused = (why) => ({ refused: why })
  if (!t.known) return refused('this withdrawal is not known here yet: wait until it has landed, or check the hash')
  if (t.from !== who || t.to !== low(DIAMOND) || !t.input.startsWith(BUILT.withdraw) || t.input.length < 138) return refused('this transaction is not a withdrawal your address sent to the vault')
  if (!t.ok) return refused('that withdrawal failed: nothing was paid')
  const id = wordAt('0x' + t.input.slice(10, 138), 0)
  const events = t.logs.filter((l) => l.address === low(DIAMOND) && l.topics[0] === TOPICS.withdrawn)
  const e = events[0]
  if (events.length !== 1 || e.topics.length !== 3 || BigInt(e.topics[1]) !== id || e.topics[2] !== topicOf(who) || e.data.length < 130) return refused('what that withdrawal paid could not be read from it')
  const amounts = [wordAt(e.data, 0), wordAt(e.data, 1)]
  const pools = [...new Set(t.logs.filter((l) => l.topics[0] === TOPICS.burn && BY_POOL.has(l.address)).map((l) => l.address))]
  if (pools.length !== 1) return refused('that withdrawal was not from a pool in this API\'s list')
  const pool = BY_POOL.get(pools[0])
  const paid = (token) => t.logs.filter((l) => l.address === low(token) && l.topics.length === 3 && l.topics[0] === TOPICS.transfer && l.topics[1] === topicOf(DIAMOND) && l.topics[2] === topicOf(who) && l.data.length === 66)
    .reduce((sum, l) => sum + wordAt(l.data, 0), 0n)
  if (paid(pool.token0) < amounts[0] || paid(pool.token1) < amounts[1]) return refused('the pool\'s two tokens were not paid to you as that withdrawal says')
  return { pool, positionId: id, amounts, nonce: t.nonce }
}

const sqrtAt = (tick) => Math.pow(1.0001, tick / 2)
/** The site's planSellAll, number for number: {minOut, expectedOut} or {declined}. All of `amountIn` within the
 *  liquidity in range now; the minimum 1% under the BETTER of the fill at the live price and at the average. */
export function planSale({ amountIn, sellToken0, tick, avgTick, feePips, liquidity }) {
  if (amountIn <= 0n) return { declined: 'there is nothing to sell' }
  const off = Math.abs(tick - avgTick)
  if (!Number.isFinite(off) || off > AVG_LIMIT_TICKS) return { declined: 'the pool\'s price is more than 1% from its five-minute average: ask again in a few minutes, or keep both tokens' }
  const L = liquidity
  if (!(L > 0)) return { declined: 'the pool has no liquidity at its price: keep both tokens' }
  const sp = sqrtAt(tick), eff = Number(amountIn) * (1 - feePips / 1e6)
  const after = sellToken0 ? 1 / (1 / sp + eff / L) : sp + eff / L
  const impact = after > 0 && Number.isFinite(after) ? Math.abs((after * after) / (sp * sp) - 1) : Infinity
  if (impact * 10_000 > MAX_IMPACT_BPS) return { declined: 'this sale would move the pool\'s price more than 3%: keep both tokens, or sell part of it elsewhere' }
  const liveFill = sp * after
  const expectedOut = sellToken0 ? eff * liveFill : eff / liveFill
  const avgOverLive = Math.pow(1.0001, avgTick - tick)
  const better = Math.max(expectedOut, sellToken0 ? expectedOut * avgOverLive : expectedOut / avgOverLive)
  const minOut = BigInt(Math.floor(Math.max(0, better) * (1 - SLIPPAGE_BPS / 10_000)))
  if (minOut <= 0n) return { declined: 'the amount is too small to sell: keep both tokens' }
  return { minOut, expectedOut }
}

export async function zapOutAnswer({ address, withdrawTx, into }, { readTxAndSimulate }) {
  const who = low(address), end = low(into)
  let paid = null, f = null, plan = null, built = [], step = null
  const checks = []
  const add = (check, ok, detail) => { checks.push({ check, result: ok ? 'ok' : 'refused', detail }); if (!ok && !f.refusal) f.refusal = detail }

  const stageA = (_, t) => {
    // a second endpoint starts from here again: nothing of the first one's answer is kept
    f = { refusal: null }; plan = null; built = []; step = null; checks.length = 0
    paid = paidBy(t, who)
    if (paid.refused) { add('withdrawal', false, paid.refused); return [] }
    add('withdrawal', true, 'read from your own withdrawal: its position, its pool and what it paid you')
    const p = paid.pool
    if (end !== low(p.token0) && end !== low(p.token1)) { add('into', false, 'into is not one of the two tokens of the position\'s pool'); return [] }
    f.sells0 = end === low(p.token1); f.sell = f.sells0 ? p.token0 : p.token1; f.buy = f.sells0 ? p.token1 : p.token0
    f.amount = paid.amounts[f.sells0 ? 0 : 1]; f.time = t.time; f.count = t.count
    if (f.amount === 0n) { add('amount', false, 'the withdrawal already paid everything in the token you asked for: there is nothing to sell'); return [] }
    return [{ to: f.sell, data: SEL.balanceOf + word(BigInt(who)) }, { to: f.sell, data: SEL.allowance + word(BigInt(who)) + word(BigInt(ZAP)) }, { to: f.sell, data: SEL.balanceOf + word(BigInt(ZAP)) },
      { to: MULTICALL3, data: SEL.getEthBalance + word(BigInt(who)) }, { to: p.pool, data: SEL.slot0 }, { to: DIAMOND, data: SEL.twapInterval }, { to: p.pool, data: OBSERVE },
      { to: p.pool, data: SEL.fee }, { to: p.pool, data: SEL.liquidity }, { to: ZAP, data: SEL.allowedRouter + word(BigInt(ZAP_ROUTERS[p.venue].router)) }]
  }
  const sims = ([a], head) => {
    if (f.refusal) return []
    const p = paid.pool
    const balance = get(a[0], one), allowance = get(a[1], one)
    f.zapHolds = get(a[2], one); f.eth = get(a[3], one)
    f.tick = get(a[4], (d) => { const s = wordAt(d, 0), v = intAt(d, 1); if (s === 0n || s >> 160n || v < BigInt(MIN_TICK) || v > BigInt(MAX_TICK)) throw new Error('not a price'); return Number(v) })
    f.avgTick = get(a[6], (d) => { if (get(a[5], one) !== BigInt(TWAP_S)) throw new Error('another interval'); if (wordAt(d, 0) !== 64n || wordAt(d, 2) !== 2n) throw new Error('unexpected shape'); return averageTick(intAt(d, 3), intAt(d, 4), TWAP_S) })
    f.feePips = get(a[7], (d) => { const v = one(d); if (v >= 1_000_000n || (p.venue === 'uni' && v !== BigInt(p.uniFee))) throw new Error('not the pool\'s fee'); return Number(v) })
    f.liquidity = get(a[8], (d) => { const v = one(d); if (v >> 128n) throw new Error('not a liquidity'); return v })
    const router = get(a[9], (d) => { if (d.length !== 66) throw new Error('unexpected length'); return boolAt(d, 0) })
    const age = head.blockTime - f.time
    add('age', age >= 0 && age <= MAX_AGE_S, age >= 0 && age <= MAX_AGE_S ? 'the withdrawal is at most 24 hours old' : 'the withdrawal is more than 24 hours old')
    if (balance === UNREAD) add('balance', false, 'your token balance could not be read')
    else add('balance', balance >= f.amount, balance >= f.amount ? 'you still hold what the position paid' : 'you no longer hold what the position paid: it may have been sold already')
    add('router', router === true, router === UNREAD ? 'whether the zap still takes this route could not be read' : router ? 'the zap takes this route' : 'the zap no longer takes this route')
    if ([f.tick, f.avgTick, f.feePips, f.liquidity].includes(UNREAD)) add('price', false, 'the pool\'s price, its average, its fee or its liquidity could not be read')
    else {
      plan = planSale({ amountIn: f.amount, sellToken0: f.sells0, tick: f.tick, avgTick: f.avgTick, feePips: f.feePips, liquidity: Number(f.liquidity) })
      add('price', !plan.declined, plan.declined ?? 'the pool\'s price is within 1% of its average and the sale moves it at most 3%')
    }
    // the sale only on an allowance of EXACTLY the amount, which the sale uses up; the approval only while nothing has
    // been sent since the withdrawal: that transaction could have been this very sale
    if (allowance === UNREAD || f.zapHolds === UNREAD) add('once', false, 'your allowance to the zap could not be read')
    else if (allowance === f.amount) { step = 'sale'; add('once', true, 'your allowance to the zap is exactly the amount') }
    else if (f.count === paid.nonce + 1) { step = 'approval'; add('once', true, 'you have sent nothing since the withdrawal') }
    else add('once', false, 'you have sent another transaction since the withdrawal, and it could have been this very sale: this API builds no approval after that')
    if (f.refusal) return []
    f.deadline = head.blockTime + DEADLINE_S
    const t = step === 'sale' ? zapTx({ poolId: p.poolId, token: f.sell, amount: f.amount, minOut: plan.minOut, deadline: f.deadline }) : zapApproveTx(f.sell, f.amount)
    built = [t]
    return [{ kind: 'call', from: who, to: t.to, data: t.data }, { kind: 'estimate', from: who, to: t.to, data: t.data }]
  }

  const chain = await readTxAndSimulate({ hash: low(withdrawTx), address: who }, [stageA], sims)
  const refuse = (error, extra = {}) => ({ status: 422, body: { error, chainId: CHAIN_ID, ...extra } })
  if (chain.status !== 'ok') return refuse('the chain could not be read: no sale is built from an unread answer', { chain: { status: UNREAD, reasons: chain.reasons } })
  const at = { status: 'ok', block: chain.block, blockTime: chain.blockTime, source: chain.source }
  if (f.refusal) return refuse(f.refusal, { chain: at, checks })

  // --- the simulation: the sale's own figures are the forecast, and an unread one is a refusal
  const [sim, est] = chain.sims, what = step === 'sale' ? 'sale' : 'approval'
  if (sim.outcome === 'reverted') {
    const name = revertName(sim.data), why = `the ${what} would fail at this block${name ? ': ' + name : ''}`
    return refuse(why, { chain: at, checks: [...checks, { check: 'simulation', result: 'refused', detail: why }], simulation: { status: 'reverted', block: chain.block, blockTime: chain.blockTime, error: name } })
  }
  let gotOut = null
  if (step === 'sale') {
    // the zap hands back ALL it holds of the token sold: nothing of yours is kept only when that is what it held before
    try { if (sim.outcome === 'ok' && sim.data.length === 130 && wordAt(sim.data, 0) === f.zapHolds && wordAt(sim.data, 1) >= plan.minOut) gotOut = wordAt(sim.data, 1) } catch { /* unread */ }
    add('simulation', gotOut !== null, gotOut !== null ? 'the sale ran at this block and sold the whole amount' : 'the sale could not be simulated whole: ask again in a few seconds')
  } else add('simulation', sim.outcome === 'ok', sim.outcome === 'ok' ? 'the approval ran at this block' : 'the approval could not be simulated: ask again in a few seconds')
  if (f.refusal) return refuse(f.refusal, { chain: at, checks })
  if (est.outcome !== 'ok' || est.gas === undefined || chain.baseFeeWei === null || f.eth === UNREAD) { add('gas', false, 'the gas could not be estimated or your ETH could not be read'); return refuse(f.refusal, { chain: at, checks }) }
  const need = est.gas * chain.baseFeeWei * 2n
  const gas = { estimate: est.gas.toString(), baseFeeWei: chain.baseFeeWei.toString(), needWei: need.toString(), balanceWei: f.eth.toString() }
  add('gas', f.eth >= need, f.eth >= need ? 'your ETH covers the estimated gas at twice the current fee' : 'your ETH does not cover the estimated gas at twice the current fee')
  if (f.refusal) return refuse(f.refusal, { chain: at, checks, gas })

  const token = (a) => ({ address: a, symbol: TOKENS[a].symbol, decimals: TOKENS[a].decimals })
  const p = paid.pool, sale = step === 'sale'
  const summary = { step, positionId: paid.positionId.toString(), poolId: p.poolId, pool: p.pool, sell: token(f.sell), buy: token(f.buy), amountIn: f.amount.toString(),
    tick: f.tick, averageTick: f.avgTick, poolFeePips: f.feePips, liquidity: f.liquidity.toString(),
    nonce: sale ? null : paid.nonce + 1, minOut: sale ? plan.minOut.toString() : null, expectedOut: sale ? gotOut.toString() : null, deadline: sale ? f.deadline : null,
    notes: sale ? [ZAP_NOTES.sale, ZAP_NOTES.fee, ZAP_NOTES.once] : [ZAP_NOTES.approval, ZAP_NOTES.once] }
  responseShape(built, who, undefined, { poolId: p.poolId, token: f.sell, amount: f.amount })
  if (sale) {
    // the table cannot judge a minimum: worked out once more from the figures the answer itself shows
    const again = planSale({ amountIn: BigInt(summary.amountIn), sellToken0: low(summary.sell.address) === low(p.token0), tick: summary.tick, avgTick: summary.averageTick, feePips: summary.poolFeePips, liquidity: Number(BigInt(summary.liquidity)) })
    const s = shapeOf(built[0])
    if (again.minOut !== s.minOut || summary.minOut !== s.minOut.toString() || s.deadline !== BigInt(chain.blockTime + DEADLINE_S)) throw new Error('the minimum does not follow from the answer')
  }
  return { status: 200, body: { chainId: CHAIN_ID, address: who, withdrawTx: low(withdrawTx), chain: at, transactions: built, summary,
    simulation: { status: 'ok', block: chain.block, blockTime: chain.blockTime }, gas, checks, whatOkDoesNotMean: ZAP_WHAT_OK_DOES_NOT_MEAN } }
}
