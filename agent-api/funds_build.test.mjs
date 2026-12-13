// The add-funds build and the two gas tank builds (docs/design_agent_api.md, sections 4 and 5) against a made-up
// chain: every guard refuses, an unread answer refuses, approvals are exact, the tank's limits. No chain is read.
import { addFundsAnswer, SELECTORS, ADD_NOTES } from './lib/funds_build.js'
import { tankTopUpAnswer, tankWithdrawAnswer, TANK_NOTES, SELECTORS as TSEL } from './lib/tank_build.js'
import { DEADLINE_S } from './lib/deposit_build.js'
import { buildHandler } from './lib/handler.js'
import { shapeOf, responseShape, addFundsTx, tankWithdrawTx, topUpTx, approveTx, withdrawTx, MAX_TOP_UP_WEI, SELECTORS as BSEL } from './lib/build.js'
import { POOLS, TOKENS } from './lib/pools.js'
import { DIAMOND, GAS_BANK, POSITION_MANAGERS } from './lib/addresses.js'
import { sqrtRatioAtTick } from './lib/ticks.js'

let n = 0, bad = 0
const check = (what, ok, more = '') => { n++; if (!ok) { bad++; console.log('FAIL ', what, more) } }
const throws = (what, f) => { try { f(); check(what, false, '(no error)') } catch { check(what, true) } }
const W = (...v) => v.map((x) => BigInt.asUintN(256, BigInt(x)).toString(16).padStart(64, '0')).join('')
const OKD = (hex) => ({ success: true, data: '0x' + hex }), FAIL = { success: false, data: '0x' }
const low = (a) => a.toLowerCase()
const WHO = '0x' + '5a'.repeat(20), OTHER = '0x' + '77'.repeat(20), ZERO = '0x' + '0'.repeat(40)
const P = POOLS.find((p) => TOKENS[p.token0].symbol === 'WETH' && TOKENS[p.token1].symbol === 'USDG'), MGR = POSITION_MANAGERS[P.venue]
const Q = POOLS.find((p) => p.poolId !== P.poolId && low(p.token0) !== low(P.token0) && low(p.token1) !== low(P.token1))
const LO = -196500, HI = -195500, SQRT = sqrtRatioAtTick(-196000)
const A0 = 10n ** 16n, A1 = 40_000_000n
const position = ({ owner = WHO, poolId = P.poolId, strategy = 0, ranges = [[901n, LO, HI]] } = {}) => OKD(W(0x20, owner, poolId, strategy, 750, 900, 1, 0, 0, 0, 0, 1_797_000_000, 3, 1_797_000_500, 0, 0, 0, 0, 19 * 32, 0, ranges.length)
  + ranges.map(([id, lo, hi, mgr = MGR]) => W(id, lo, hi, 10000, mgr)).join(''))

// --- the builders and the table
{
  const t = addFundsTx({ positionId: 53n, amount0: A0, amount1: A1, deadline: 1_797_001_500 }), s = shapeOf(t)
  check('add funds: to the vault, no value, the four arguments', t.to === DIAMOND && t.value === '0' && s.call === 'addFunds' && s.positionId === 53n && s.amount0 === A0 && s.amount1 === A1 && s.deadline === 1_797_001_500n)
  check('one amount may be 0', shapeOf(addFundsTx({ positionId: 1, amount0: 0, amount1: 5, deadline: 5 })).amount0 === 0n)
  throws('both amounts 0: refused', () => addFundsTx({ positionId: 1, amount0: 0, amount1: 0, deadline: 5 }))
  throws('position 0: refused', () => addFundsTx({ positionId: 0, amount0: 1, amount1: 1, deadline: 5 }))
  throws('no deadline: refused', () => addFundsTx({ positionId: 1, amount0: 1, amount1: 1, deadline: 0 }))
  throws('added funds with ETH: refused', () => shapeOf({ ...t, value: '1' }))
  throws('added funds sent to the gas bank: refused', () => shapeOf({ ...t, to: GAS_BANK }))
  throws('a fifth word: refused', () => shapeOf({ ...t, data: t.data + W(0) }))
  const w = tankWithdrawTx(7n), ws = shapeOf(w)
  check('tank withdrawal: to the gas bank, no value, the amount, no recipient', w.to === GAS_BANK && w.value === '0' && ws.call === 'tankWithdraw' && ws.amount === 7n && w.data.length === 10 + 64)
  throws('a tank withdrawal of 0: refused', () => tankWithdrawTx(0))
  throws('a tank withdrawal sent to the vault: refused', () => shapeOf({ ...w, to: DIAMOND }))
  throws('a tank withdrawal with ETH: refused', () => shapeOf({ ...w, value: '1' }))
  check('no two builder selectors are the same', new Set(Object.values(BSEL)).size === Object.keys(BSEL).length)
  // whole responses
  const ap0 = approveTx(P.token0, A0), ap1 = approveTx(P.token1, A1)
  check('approvals of exactly the amounts, on the position\'s pool, then the added funds: accepted', responseShape([ap0, ap1, t], WHO, P.poolId).length === 3 && responseShape([t], WHO, P.poolId).length === 1)
  throws('added funds without the position\'s pool: refused', () => responseShape([t], WHO))
  throws('added funds with a pool outside the list: refused', () => responseShape([t], WHO, '0x' + 'ab'.repeat(32)))
  throws('an approval of another amount: refused', () => responseShape([approveTx(P.token0, A0 + 1n), t], WHO, P.poolId))
  throws('an approval on a token of another pool: refused', () => responseShape([approveTx(Q.token0, A0), t], WHO, P.poolId))
  throws('the same approvals judged against another pool: refused', () => responseShape([ap0, ap1, t], WHO, Q.poolId))
  throws('an approval for a side whose amount is 0: refused', () => responseShape([approveTx(P.token0, 5n), addFundsTx({ positionId: 1, amount0: 0, amount1: 5, deadline: 5 })], WHO, P.poolId))
  throws('a tank withdrawal after an approval: refused', () => responseShape([ap0, w], WHO))
  throws('a tank withdrawal beside a withdrawal: refused', () => responseShape([w, withdrawTx(1)], WHO))
  throws('added funds, then a tank withdrawal: refused', () => responseShape([t, w], WHO, P.poolId))
  check('a tank withdrawal alone: accepted', responseShape([w], WHO)[0].call === 'tankWithdraw')
}

// --- the made-up chain for added funds: stage A by position, stage B by selector
const chainOf = (o = {}) => async (stages, simsOf) => {
  if (o.status) return o.status
  const v = { paused: 0, fee: 100, active: 1, tank: 10n ** 16n, minTank: 10n ** 15n, eth: 10n ** 18n, balance: 10n ** 30n, allowance: 0n, sqrt: SQRT, ...o }
  const fail = (k) => v.fail === k
  const A = [fail('position') ? FAIL : (v.position ?? position()), fail('paused') ? FAIL : OKD(W(v.paused)), fail('fee') ? FAIL : OKD(W(v.fee)),
    fail('tank') ? FAIL : OKD(W(v.tank)), fail('minTank') ? FAIL : OKD(W(v.minTank)), fail('eth') ? FAIL : OKD(W(v.eth))]
  const callsB = stages[1]([A])
  const B = callsB.map((c) => {
    const s = c.data.slice(0, 10)
    if (s === SELECTORS.approvedPools) return fail('pool') ? FAIL : OKD(W(v.recordOf ?? P.pool, P.token0, P.token1, 3000, P.tickSpacing, v.active, P.positionAdapter, 0))
    if (s === SELECTORS.slot0) return fail('price') ? FAIL : OKD(W(v.sqrt, v.tick ?? -196000, 0, 0, 0, 1))
    if (s === SELECTORS.twapInterval) return fail('interval') ? FAIL : OKD(W(v.interval ?? 300))
    if (s === SELECTORS.observe) return fail('observe') ? FAIL : OKD(W(64, 160, 2, 0, BigInt(v.avgTick ?? v.tick ?? -196000) * 300n, 2, 0, 0))
    if (s === SELECTORS.balanceOf) return fail('balance') ? FAIL : OKD(W(typeof v.balance === 'function' ? v.balance(c.to) : v.balance))
    if (s === SELECTORS.allowance) return fail('allowance') ? FAIL : OKD(W(typeof v.allowance === 'function' ? v.allowance(c.to) : v.allowance))
    throw new Error('a call the test does not know: ' + s)
  })
  const asked = simsOf([A, B], { block: 500, blockTime: 1_797_000_900 })
  if (o.seen) Object.assign(o.seen, { callsA: stages[0]([]), callsB, asked })
  const sims = o.sims ? o.sims(asked) : asked.map((q) => (q.kind === 'estimate' ? { outcome: 'ok', gas: 300_000n } : { outcome: 'ok', data: '0x' + W(1) }))
  return { status: 'ok', block: 500, blockTime: 1_797_000_900, source: 'publicnode', stages: [A, B], baseFeeWei: 'baseFee' in o ? o.baseFee : 20_000_000n, sims }
}
const body = (o = {}) => ({ address: WHO, positionId: '53', amount0: A0.toString(), amount1: A1.toString(), ...o })
const ask = (chain = {}, b = {}) => addFundsAnswer(body(b), { readAndSimulate: chainOf(chain) })
const refused = async (what, chain, b, re) => { const r = await ask(chain, b); check(`refused, no transaction: ${what}`, r.status === 422 && r.body.transactions === undefined && (!re || re.test(r.body.error)), `${r.status} ${r.body.error}`) }

{
  const seen = {}
  let r = await ask({ seen })
  let shapes = responseShape(r.body.transactions, WHO, P.poolId)
  check('first build: two exact approvals to the vault, then the added funds', r.status === 200 && shapes.map((s) => s.call).join() === 'approve,approve,addFunds' && shapes[0].amount === A0 && shapes[1].amount === A1 && shapes[2].positionId === 53n)
  check('the deadline is ten minutes from the block\'s own time', shapes[2].deadline === BigInt(1_797_000_900 + DEADLINE_S) && r.body.summary.deadline === 1_797_000_900 + DEADLINE_S)
  check('the simulation waits for the approvals; only they are estimated', r.body.simulation.status === 'unread' && seen.asked.length === 2 && seen.asked.every((q) => q.kind === 'estimate' && q.from === WHO))
  check('the reads: the position, the pause, the fee, the tank, the wallet; then the pool\'s record, its price, balances and allowances', seen.callsA.length === 6 && seen.callsA[0].data === SELECTORS.getPosition + W(53) && seen.callsB.length === 8
    && seen.callsB[7].data === SELECTORS.allowance + W(WHO) + W(DIAMOND))
  r = await ask({ allowance: 10n ** 30n, seen })
  shapes = responseShape(r.body.transactions, WHO, P.poolId)
  check('allowances enough: the added funds alone, simulated from the caller', r.status === 200 && shapes.length === 1 && r.body.simulation.status === 'ok' && seen.asked.map((q) => q.kind).join() === 'call,estimate' && seen.asked.every((q) => q.from === WHO && q.to === DIAMOND))
  check('one allowance short: one approval', (await ask({ allowance: (t) => (low(t) === low(P.token0) ? 10n ** 30n : 0n) })).body.transactions.length === 2)
  const s = r.body.summary
  check('the summary: the pool, the fee at most, the band as the vault holds it, what it would take', s.poolId === P.poolId && s.entryFeeBps === 100 && s.entryFeeMax0 === (A0 / 100n).toString() && s.band.tickLower === LO && s.band.tickUpper === HI
    && BigInt(s.takes0) > 0n && BigInt(s.takes0) <= A0 && BigInt(s.takes1) > 0n && BigInt(s.takes1) <= A1 && s.forecast === 'estimate')
  check('notes: the forecast, the gate, the takes; the staked note in a gauged pool only', s.notes.includes(ADD_NOTES.forecast) && s.notes.includes(ADD_NOTES.gate) && s.notes.includes(ADD_NOTES.takes) && s.notes.includes(ADD_NOTES.staked) === !!P.rewardAdapter && !s.notes.includes(ADD_NOTES.outside))
  r = await ask({ allowance: 10n ** 30n, sqrt: sqrtRatioAtTick(-190000), tick: -190000 })
  check('the price above the band: one token taken, and said', r.body.summary.takes0 === '0' && r.body.summary.notes.includes(ADD_NOTES.outside))
  // a band that would take nothing refuses before any approval (Auditor)
  r = await ask({ sqrt: sqrtRatioAtTick(-190000), tick: -190000 }, { amount1: '0' })
  check('one token on the wrong side of the band: refused before any approval, with the reason', r.status === 422 && r.body.transactions === undefined && /would take nothing/.test(r.body.error))
  r = await ask({}, { amount0: '1', amount1: '1' })
  check('dust the band takes nothing of: refused, with the reason', r.status === 422 && /would take nothing/.test(r.body.error), `${r.status} ${r.body.error}`)
  // the vault's average-price gate, checked before any approval
  const sp = P.tickSpacing, lim = Math.min(10 * sp, 1000)
  r = await ask({ avgTick: -196000 + lim + 1 })
  check('the price past the vault\'s limit from its average: refused before any approval', r.status === 422 && r.body.transactions === undefined && /ten tick spacings/.test(r.body.error))
  check('exactly at the limit: built', (await ask({ avgTick: -196000 + lim })).status === 200 && (await ask({ avgTick: -196000 - lim })).status === 200)
  for (const k of ['observe', 'interval']) { r = await ask({ fail: k, allowance: 10n ** 30n }); check(`the average unread (${k}): built, with a warning; the simulation decides`, r.status === 200 && r.body.checks.find((c) => c.check === 'averagePrice').result === 'warning') }
  check('the vault on another interval: a warning, never a guess', (await ask({ interval: 600, avgTick: -100000 })).body.checks.find((c) => c.check === 'averagePrice').result === 'warning')
  r = await ask({ allowance: 10n ** 30n, sqrt: sqrtRatioAtTick(-190000), tick: -190000 }, { amount0: '0' })
  check('the price above the band, token1 alone: built, no "outside" note', r.status === 200 && responseShape(r.body.transactions, WHO, P.poolId)[0].amount0 === 0n && A1 - BigInt(r.body.summary.takes1) < 3n && r.body.summary.takes0 === '0' && !r.body.summary.notes.includes(ADD_NOTES.outside), `${r.status} ${JSON.stringify(r.body.summary ?? r.body.error)}`)
  r = await ask({ allowance: 10n ** 30n }, { amount0: '0' })
  check('the price inside the band, one token alone: the band needs both, refused with the reason', r.status === 422 && /would take nothing/.test(r.body.error))
  r = await ask({ allowance: 10n ** 30n, fail: 'price' })
  check('the price unread: still built, no forecast (an unread forecast is no guard)', r.status === 200 && r.body.summary.forecast === 'none' && r.body.summary.takes0 === 'unread')
  r = await ask({ allowance: 10n ** 30n, tank: 0n })
  check('an empty tank: built, with a warning', r.status === 200 && r.body.checks.find((c) => c.check === 'gasTank').result === 'warning')
  check('the fixed text is on the answer', Array.isArray(r.body.whatOkDoesNotMean) && r.body.whatOkDoesNotMean.length === 6)
}
// --- what refuses: the position, the owner, the list, the strategy, every guard, every unread answer
await refused('the chain unread', { status: { status: 'unread', reasons: ['publicnode: timeout'] } }, {}, /could not be read/)
await refused('the position unread', { fail: 'position' }, {}, /position could not be read/)
await refused('no owner', { position: position({ owner: ZERO }) }, {}, /no such position/)
await refused('another owner', { position: position({ owner: OTHER }) }, {}, /another address/)
await refused('a pool outside the list', { position: position({ poolId: '0x' + 'cd'.repeat(32) }) }, {}, /outside this API/)
for (const st of [1, 2, 3]) await refused(`strategy ${st}, not the plain band`, { position: position({ strategy: st }) }, {}, /plain band/)
await refused('two ranges', { position: position({ ranges: [[1n, LO, HI], [2n, LO, HI]] }) }, {}, /plain band/)
await refused('a range on another position manager', { position: position({ ranges: [[1n, LO, HI, OTHER]] }) }, {}, /position manager/)
await refused('both amounts 0', {}, { amount0: '0', amount1: '0' }, /both amounts/)
await refused('the vault paused', { paused: 1 }, {}, /paused/)
await refused('the pool delisted', { active: 0 }, {}, /delisted/)
await refused('the vault answering another pool\'s record', { recordOf: Q.pool }, {}, /record could not be read/)
await refused('an entry fee over the cap', { fee: 101 }, {}, /entry fee/)
await refused('a balance short', { balance: (t) => (low(t) === low(P.token1) ? A1 - 1n : 10n ** 30n) }, {}, /USDG is short/)
for (const k of ['paused', 'fee', 'pool', 'balance', 'allowance', 'eth']) await refused(`${k} unread`, { fail: k, allowance: 10n ** 30n })
await refused('ETH short of the gas', { eth: 1n, allowance: 10n ** 30n }, {}, /does not cover/)
await refused('the estimate unread', { allowance: 10n ** 30n, sims: (q) => q.map((x) => (x.kind === 'estimate' ? { outcome: 'unread' } : { outcome: 'ok', data: '0x' })) }, {}, /could not be estimated/)
await refused('no base fee', { allowance: 10n ** 30n, baseFee: null })
{
  let r = await ask({ allowance: 10n ** 30n, sims: () => [{ outcome: 'reverted', data: '0x' + 'ab'.repeat(4) }, { outcome: 'reverted', data: null }] })
  check('a call that would revert: refused with its four bytes, no transaction', r.status === 422 && r.body.transactions === undefined && r.body.simulation.status === 'reverted' && /would fail at this block: 0xabababab/.test(r.body.error))
  r = await ask({ allowance: 10n ** 30n, sims: () => [{ outcome: 'unread' }, { outcome: 'ok', gas: 5n }] })
  check('a simulation that could not run: built, and said "unread"', r.status === 200 && r.body.simulation.status === 'unread')
  check('position 0: 400', (await ask({}, { positionId: '0' })).status === 400)
}

// --- the gas tank
const tankChain = (o = {}) => async (stages, simsOf) => {
  if (o.status) return o.status
  const v = { tank: 5n * 10n ** 15n, minTank: 10n ** 15n, eth: 10n ** 18n, ...o }, fail = (k) => v.fail === k
  const calls = stages[0]([])
  const A = calls.map((c) => { const s = c.data.slice(0, 10)
    if (s === TSEL.tank) return fail('tank') ? FAIL : OKD(W(v.tank))
    if (s === TSEL.minTank) return fail('minTank') ? FAIL : OKD(W(v.minTank))
    if (s === TSEL.getEthBalance) return fail('eth') ? FAIL : OKD(W(v.eth))
    throw new Error('a call the test does not know: ' + s) })
  const asked = simsOf([A], { block: 500, blockTime: 1_797_000_900 })
  if (o.seen) Object.assign(o.seen, { calls, asked })
  return { status: 'ok', block: 500, blockTime: 1_797_000_900, source: 'publicnode', stages: [A], baseFeeWei: 'baseFee' in o ? o.baseFee : 20_000_000n,
    sims: o.sims ?? [{ outcome: 'ok', data: '0x' }, { outcome: 'ok', gas: 60_000n }] }
}
const up = (chain = {}, wei = 10n ** 16n) => tankTopUpAnswer({ address: WHO, amountWei: wei.toString() }, { readAndSimulate: tankChain(chain) })
const out = (chain = {}, wei = 10n ** 15n) => tankWithdrawAnswer({ address: WHO, amountWei: wei.toString() }, { readAndSimulate: tankChain(chain) })
{
  const seen = {}
  let r = await up({ seen })
  let s = responseShape(r.body.transactions, WHO)
  check('a top-up: one transaction, to the gas bank, into the caller\'s own tank, carrying the amount', r.status === 200 && s.length === 1 && s[0].call === 'topUp' && s[0].owner === WHO && s[0].value === 10n ** 16n && r.body.transactions[0].value === (10n ** 16n).toString())
  check('it is simulated and estimated with its value, from the caller', seen.asked.length === 2 && seen.asked.every((q) => q.from === WHO && q.to === GAS_BANK && q.value === (10n ** 16n).toString()))
  check('the summary: the tank now and after, the minimum, the note', r.body.summary.tankWei === (5n * 10n ** 15n).toString() && r.body.summary.tankAfterWei === (15n * 10n ** 15n).toString() && r.body.summary.notes[0] === TANK_NOTES.topUp)
  check('the gas counts the top-up itself', BigInt(r.body.gas.needWei) === 60_000n * 20_000_000n * 2n + 10n ** 16n)
  check('a top-up over 0.05 ETH, or of 0: refused', (await up({}, MAX_TOP_UP_WEI + 1n)).status === 422 && (await up({}, 0n)).status === 422 && (await up({}, MAX_TOP_UP_WEI)).status === 200)
  check('ETH short of the top-up itself, the node unable to estimate: refused as ETH short, not as an unread estimate', /does not cover the top-up/.test((await up({ eth: 10n ** 15n, sims: [{ outcome: 'unread' }, { outcome: 'unread' }] })).body.error))
  check('ETH short of the top-up and its gas: refused, no transaction', (await up({ eth: 10n ** 16n })).status === 422 && (await up({ eth: 10n ** 16n })).body.transactions === undefined)
  check('ETH unread, the chain unread, a reverting top-up: refused', (await up({ fail: 'eth' })).status === 422 && (await up({ status: { status: 'unread', reasons: [] } })).status === 422
    && (await up({ sims: [{ outcome: 'reverted', data: null }, { outcome: 'reverted', data: null }] })).status === 422)
  check('the tank unread: the top-up is built all the same, with a warning', (await up({ fail: 'tank' })).status === 200 && (await up({ fail: 'tank' })).body.summary.tankAfterWei === 'unread')

  r = await out({ seen })
  s = responseShape(r.body.transactions, WHO)
  check('a withdrawal: one transaction, to the gas bank, no value, the amount', r.status === 200 && s.length === 1 && s[0].call === 'tankWithdraw' && s[0].amount === 10n ** 15n && r.body.transactions[0].value === '0')
  check('the summary: the tank now and after', r.body.summary.tankWei === (5n * 10n ** 15n).toString() && r.body.summary.tankAfterWei === (4n * 10n ** 15n).toString() && r.body.summary.notes.join() === TANK_NOTES.withdraw)
  check('more than the tank holds: refused, no transaction', (await out({}, 5n * 10n ** 15n + 1n)).status === 422 && (await out({}, 5n * 10n ** 15n + 1n)).body.transactions === undefined)
  check('the tank unread: refused (the amount cannot be held to it)', (await out({ fail: 'tank' })).status === 422)
  check('leaving the tank under the minimum: said', (await out({}, 45n * 10n ** 14n)).body.summary.notes.includes(TANK_NOTES.under))
  check('emptying the tank: said, in its own words', (await out({}, 5n * 10n ** 15n)).body.summary.notes.includes(TANK_NOTES.whole) && !(await out({}, 5n * 10n ** 15n)).body.summary.notes.includes(TANK_NOTES.under))
  check('the minimum unread: built, and nothing is claimed about it', (await out({ fail: 'minTank' }, 45n * 10n ** 14n)).body.summary.notes.join() === TANK_NOTES.withdraw)
  check('a withdrawal of 0, a reverting one, ETH short of the gas: refused', (await out({}, 0n)).status === 422 && (await out({ sims: [{ outcome: 'reverted', data: null }, { outcome: 'ok', gas: 1n }] })).status === 422 && (await out({ eth: 1n })).status === 422)
}
// --- the tank endpoints keep no answer: a kept withdrawal sent twice would withdraw twice
{
  let built = 0
  const h = buildHandler({ fields: { address: 'address', amountWei: 'uint' }, keep: false, now: () => 5, answer: async () => { built++; return { status: 200, body: { transactions: [tankWithdrawTx(5)] } } } })
  for (let i = 0; i < 3; i++) await h({ method: 'POST', body: { address: WHO, amountWei: '5' } }, { headers: {}, setHeader() {}, end() {} })
  check('asked three times inside two seconds: built three times', built === 3)
}
console.log(bad ? `${bad} of ${n} checks FAILED` : `ALL ${n} CHECKS PASSED`)
process.exit(bad ? 1 : 0)
