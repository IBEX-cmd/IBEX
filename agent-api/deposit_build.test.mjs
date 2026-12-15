// The deposit build (docs/design_agent_api.md, sections 4 and 5) against a made-up chain: every guard refuses,
// an unread answer refuses, approvals are exact, and the price route. No chain is read.
import { depositAnswer, SELECTORS, MIN_NEW_POSITION_USD, DEADLINE_S, TOP_UP_WEI, DEPOSIT_NOTES } from './lib/deposit_build.js'
import { routeOf, routeCalls, usdgValue, USDG, WETH, USDG_UNIT } from './lib/price.js'
import { shapeOf, responseShape } from './lib/build.js'
import { POOLS, TOKENS } from './lib/pools.js'
import { DIAMOND, GAS_BANK } from './lib/addresses.js'
import { sqrtRatioAtTick, centredBand } from './lib/ticks.js'

let n = 0, bad = 0
const check = (what, ok, more = '') => { n++; if (!ok) { bad++; console.log('FAIL ', what, more) } }
const W = (...v) => v.map((x) => BigInt.asUintN(256, BigInt(x)).toString(16).padStart(64, '0')).join('')
const OKD = (hex) => ({ success: true, data: '0x' + hex }), FAIL = { success: false, data: '0x' }
const low = (a) => a.toLowerCase(), sym = (a) => TOKENS[a].symbol
const WHO = '0x' + '5a'.repeat(20)
// a WETH / USDG pool: WETH is token0. At tick -196000 one WETH (1e18) is about 3,074 USDG (1e6 units each).
const P = POOLS.find((p) => sym(p.token0) === 'WETH' && sym(p.token1) === 'USDG')
const SQRT = sqrtRatioAtTick(-196000), ONE_WETH = 10n ** 18n
const WETH_USD = (ONE_WETH * SQRT * SQRT) >> 192n
check('the made-up price is about 3,000 dollars a WETH', WETH_USD > 2900n * USDG_UNIT && WETH_USD < 3200n * USDG_UNIT, String(WETH_USD))
const A0 = ONE_WETH / 100n, A1 = 40n * USDG_UNIT     // about 30 dollars of WETH and 40 of USDG
const body = (o = {}) => ({ address: WHO, poolId: P.poolId, amount0: A0.toString(), amount1: A1.toString(), widthBps: 1000, delaySeconds: 900, autoRebalance: true, autoCompound: false, stake: false, ...o })
// the made-up chain answers each call by its selector and target
const chainOf = (o = {}) => async (stages, simsOf) => {
  if (o.status) return o.status
  const calls = stages[0]([])
  const v = { paused: 0, fee: 100, active: 1, tank: 10n ** 16n, minTank: 10n ** 15n, eth: 10n ** 18n, balance: 10n ** 30n, allowance: 0n, sqrt: SQRT, liq: 10n ** 20n, ...o }
  const A = calls.map((c) => {
    const s = c.data.slice(0, 10), fail = (k) => v.fail === k
    if (s === SELECTORS.paused && low(c.to) === low(DIAMOND)) return fail('paused') ? FAIL : OKD(W(v.paused))
    if (s === SELECTORS.entryFeeBps) return fail('fee') ? FAIL : OKD(W(v.fee))
    if (s === SELECTORS.approvedPools) return fail('pool') ? FAIL : OKD(W(P.pool, P.token0, P.token1, 3000, P.tickSpacing, v.active, P.positionAdapter, 0))
    if (s === SELECTORS.tank) return fail('tank') ? FAIL : OKD(W(v.tank))
    if (s === SELECTORS.minTank) return fail('minTank') ? FAIL : OKD(W(v.minTank))
    if (s === SELECTORS.getEthBalance) return fail('eth') ? FAIL : OKD(W(v.eth))
    if (s === SELECTORS.balanceOf) return fail('balance') ? FAIL : OKD(W(typeof v.balance === 'function' ? v.balance(c.to) : v.balance))
    if (s === SELECTORS.allowance) return fail('allowance') ? FAIL : OKD(W(typeof v.allowance === 'function' ? v.allowance(c.to) : v.allowance))
    if (s === '0x3850c7bd') return fail('price') ? FAIL : OKD(W(v.sqrt, v.tick ?? -196000, 0, 0, 0, 1))
    if (s === SELECTORS.twapInterval) return fail('interval') ? FAIL : OKD(W(v.interval ?? 300))
    if (s === SELECTORS.observe) return fail('observe') ? FAIL : OKD(W(64, 160, 2, 0, BigInt(v.avgTick ?? v.tick ?? -196000) * 300n + BigInt(v.avgRem ?? 0), 2, 0, 0))
    if (s === '0x1a686502') return fail('liquidity') ? FAIL : OKD(W(v.liq))
    throw new Error('a call the test does not know: ' + s)
  })
  const asked = simsOf([A], { block: 500, blockTime: 1_797_000_900 })
  if (o.seen) Object.assign(o.seen, { calls, asked })
  const sims = o.sims ? o.sims(asked) : asked.map((q) => (q.kind === 'estimate' ? { outcome: 'ok', gas: 200_000n } : { outcome: 'ok', data: '0x' + W(54) }))
  return { status: 'ok', block: 500, blockTime: 1_797_000_900, source: 'publicnode', stages: [A], baseFeeWei: 'baseFee' in o ? o.baseFee : 20_000_000n, sims }
}
const ask = (chain = {}, b = {}) => depositAnswer(body(b), { readAndSimulate: chainOf(chain) })
const refused = async (what, chain, b, re) => { const r = await ask(chain, b); check(`refused, no transaction: ${what}`, r.status === 422 && r.body.transactions === undefined && (!re || re.test(r.body.error)), `${r.status} ${r.body.error}`) }

// --- a first build: both approvals, exact, then the deposit; no simulation before the approvals
{
  const seen = {}
  const { status, body: a } = await ask({ seen })
  const shapes = responseShape(a.transactions, WHO)
  check('built: two approvals and the deposit, inside the table', status === 200 && shapes.map((s) => s.call).join() === 'approve,approve,deposit')
  check('each approval is exactly the amount of its token, to the vault', shapes[0].token === low(P.token0) && shapes[0].amount === A0 && shapes[1].token === low(P.token1) && shapes[1].amount === A1 && shapes.slice(0, 2).every((s) => s.spender === DIAMOND))
  check('the deposit: the pool, the amounts, the settings, no referrer (the table), ten minutes from the block\'s time', shapes[2].poolId === P.poolId && shapes[2].amount0 === A0 && shapes[2].amount1 === A1 && shapes[2].widthBps === 1000
    && shapes[2].delaySeconds === 900 && shapes[2].autoRebalance === true && shapes[2].stake === false && shapes[2].deadline === BigInt(1_797_000_900 + DEADLINE_S) && a.summary.deadline === 1_797_000_900 + DEADLINE_S)
  check('the simulation waits: unread, with what to do', a.simulation.status === 'unread' && /ask for this build again/.test(a.simulation.note))
  check('only the approvals are estimated before they are sent; the deposit is not simulated', seen.asked.length === 2 && seen.asked.every((q) => q.kind === 'estimate' && q.from === WHO) && seen.asked[0].to === P.token0)
  check('every read is of the vault, the gas bank, Multicall3, the pool\'s two tokens or a pool of the list', seen.calls.every((c) => [low(DIAMOND), low(GAS_BANK), '0xca11bde05977b3631167028862be2a173976ca11', low(P.token0), low(P.token1), ...POOLS.map((p) => low(p.pool))].includes(low(c.to))))
  check('the summary: the fee is 1% of each amount at most, and it is a forecast', a.summary.entryFeeBps === 100 && a.summary.entryFeeMax0 === (A0 / 100n).toString() && a.summary.entryFeeMax1 === (A1 / 100n).toString() && a.summary.forecast === 'estimate'
    && a.summary.notes.includes(DEPOSIT_NOTES.forecast) && a.summary.notes.includes(DEPOSIT_NOTES.noGap) && !a.summary.notes.includes(DEPOSIT_NOTES.oneToken) && !a.summary.notes.includes(DEPOSIT_NOTES.staking))
  check('the gas: the two estimates at twice the base fee', a.gas.estimate === '400000' && a.gas.needWei === (400_000n * 20_000_000n * 2n).toString())
  check('every check is ok', a.checks.every((c) => c.result === 'ok') && a.checks.map((c) => c.check).join() === 'paused,listed,entryFee,balance,allowance,minimum,gasTank,gas')
  check('the answer has exactly these parts', Object.keys(a).sort().join() === 'address,chain,chainId,checks,gas,simulation,summary,transactions,whatOkDoesNotMean')
}
// --- allowances already there
{
  const seen = {}
  let r = await ask({ allowance: 10n ** 30n, seen })
  check('both allowances in place: the deposit alone, simulated from the caller and estimated', r.status === 200 && r.body.transactions.length === 1 && r.body.simulation.status === 'ok' && seen.asked.map((q) => q.kind).join() === 'call,estimate'
    && seen.asked.every((q) => q.from === WHO && q.to === DIAMOND && q.data === r.body.transactions[0].data))
  r = await ask({ allowance: (t) => (low(t) === low(P.token0) ? A0 : A1 - 1n) })
  check('one allowance one short: that token alone is approved, for the whole amount', r.body.transactions.length === 2 && shapeOf(r.body.transactions[0]).token === low(P.token1) && shapeOf(r.body.transactions[0]).amount === A1)
  r = await ask({ allowance: 10n ** 30n, sims: (q) => [{ outcome: 'reverted', data: '0xdb30f2ac' }, { outcome: 'ok', gas: 5n }] })
  check('a deposit that would revert: refused by the revert\'s own name, no transaction, whatever the estimate said', r.status === 422 && r.body.transactions === undefined && r.body.simulation.error === 'PoolNotApproved()'
    && /would fail at this block: PoolNotApproved\(\)/.test(r.body.error) && r.body.checks.at(-1).check === 'simulation')
  r = await ask({ allowance: 10n ** 30n, sims: (q) => [{ outcome: 'reverted', data: null }, { outcome: 'reverted', data: null }] })
  check('a revert with no reason, the estimate reverting too: still refused as a failing deposit, not as gas', r.status === 422 && /would fail at this block$/.test(r.body.error) && r.body.simulation.error === null)
  r = await ask({ allowance: 10n ** 30n, sims: (q) => [{ outcome: 'unread' }, { outcome: 'ok', gas: 5n }] })
  check('an unread simulation: unread, never ok', r.status === 200 && r.body.simulation.status === 'unread')
}
// --- one token
{
  let r = await ask({}, { amount0: '0' })
  const s = responseShape(r.body.transactions, WHO)
  check('amount0 of 0: a one-token deposit of token1, one approval, auto-rebalance off though it was asked on', r.status === 200 && s.map((x) => x.call).join() === 'approve,depositOne' && s[1].token === low(P.token1) && s[1].amount === A1
    && s[1].autoRebalance === false && r.body.summary.autoRebalance === false && r.body.summary.notes.includes(DEPOSIT_NOTES.oneToken) && r.body.summary.entryFeeMax0 === '0')
  r = await ask({}, { amount1: '0', stake: true })
  check('amount1 of 0, staking on: token0, and the staking notes', shapeOf(r.body.transactions[1]).token === low(P.token0) && shapeOf(r.body.transactions[1]).stake === true && r.body.summary.notes.includes(DEPOSIT_NOTES.staking) && r.body.summary.notes.includes(DEPOSIT_NOTES.afterStake))
  await refused('a one-token deposit under 25 dollars', {}, { amount0: '0', amount1: (24n * USDG_UNIT).toString() }, /25 dollars/)
  check('a one-token deposit of exactly 25 dollars passes', (await ask({}, { amount0: '0', amount1: (MIN_NEW_POSITION_USD * USDG_UNIT).toString() })).status === 200)
}
// --- every guard refuses, and an unread answer refuses
await refused('a pool outside the list', {}, { poolId: '0x' + 'ab'.repeat(32) }, /not in this API/)
await refused('both amounts 0', {}, { amount0: '0', amount1: '0' })
await refused('width 0', {}, { widthBps: 0 }); await refused('width 24001', {}, { widthBps: 24001 }); await refused('a delay over 7 days', {}, { delaySeconds: 604801 })
await refused('the chain unread', { status: { status: 'unread', reasons: ['publicnode: timeout'] } }, {}, /could not be read/)
await refused('the vault paused', { paused: 1 }, {}, /paused/); await refused('paused unread', { fail: 'paused' })
await refused('the pool delisted', { active: 0 }, {}, /delisted/); await refused('the pool\'s record unread', { fail: 'pool' })
await refused('the entry fee unread', { fail: 'fee' }, {}, /entry fee/); await refused('an entry fee over the cap', { fee: 101 }, {}, /entry fee/)
await refused('a balance short', { balance: (t) => (low(t) === low(P.token1) ? A1 - 1n : A0) }, {}, /USDG is short/); await refused('the balance unread', { fail: 'balance' })
await refused('the allowance unread', { fail: 'allowance' }, {}, /allowance/)
await refused('a band that would take under 25 dollars of amounts worth 42', {}, { amount1: (12n * USDG_UNIT).toString() }, /would take less/)
{
  // the floor counts what the band takes (Auditor): 30 and 40 dollars offered, but a band one spacing wide with the price near its top takes little of token0
  const spacing = P.tickSpacing, edge = -196000 + spacing - 1
  let r = await ask({ tick: edge, sqrt: sqrtRatioAtTick(edge) }, { widthBps: spacing, amount0: A0.toString(), amount1: (20n * USDG_UNIT).toString() })
  check('one spacing wide, the price at the band\'s top edge: 50 dollars offered, refused', r.status === 422 && /would take less/.test(r.body.error), `${r.status} ${r.body.error}`)
  r = await ask({}, { widthBps: 1000 })
  const s = r.body.summary
  check('the summary shows the band the vault would lay and what it would take', s.band.tickLower === -196490 && s.band.tickUpper === -195490 && s.band.tickSpacing === spacing && BigInt(s.takes0) > 0n && BigInt(s.takes0) <= A0 && BigInt(s.takes1) > 0n && BigInt(s.takes1) <= A1
    && (BigInt(s.takes0) === A0 || BigInt(s.takes1) === A1 || A0 - BigInt(s.takes0) < 10n ** 6n) && s.notes.includes(DEPOSIT_NOTES.band))
  check('a width under one spacing is laid as one spacing, and the summary shows it', (await ask({}, { widthBps: 1, amount0: (ONE_WETH).toString(), amount1: (3000n * USDG_UNIT).toString() })).body.summary.band.tickUpper - (await ask({}, { widthBps: 1, amount0: (ONE_WETH).toString(), amount1: (3000n * USDG_UNIT).toString() })).body.summary.band.tickLower === spacing)
  r = await ask({}, { amount0: '0' })
  check('one token: no band forecast, it takes its whole amount', r.body.summary.band === null && r.body.summary.takes1 === A1.toString() && r.body.summary.takes0 === '0')
}
// --- the band is laid at the vault's average tick, not the spot tick (Auditor, 2026-12-13)
{
  const sp = P.tickSpacing
  let r = await ask({ avgTick: -196000 + 5 * sp }, { widthBps: sp, amount0: ONE_WETH.toString(), amount1: (3000n * USDG_UNIT).toString() })
  check('the average five spacings above the spot, a band of one spacing: it lies beside the price, takes one token, and the summary shows it', r.status === 200 && r.body.summary.band.tickLower === -196000 + 5 * sp && r.body.summary.takes1 === '0' && BigInt(r.body.summary.takes0) > 0n && r.body.summary.notes.includes(DEPOSIT_NOTES.beside) && !(await ask({}, { widthBps: 1000 })).body.summary.notes.includes(DEPOSIT_NOTES.beside), JSON.stringify(r.body.summary?.band ?? r.body.error))
  r = await ask({ avgTick: -196000 + 5 * sp }, { widthBps: sp, amount0: '1000', amount1: (3000n * USDG_UNIT).toString() })
  check('the same band with nearly all the value in the token it does not take: refused', r.status === 422 && /would take less/.test(r.body.error))
  check('a negative average with a remainder rounds down, as the adapters do', (await ask({ avgTick: -196001, avgRem: 1 }, { widthBps: 1000 })).body.summary.band.tickLower === centredBand(-196001, P.tickSpacing, 1000)[0] && centredBand(-196001, P.tickSpacing, 1000)[0] !== centredBand(-196000, P.tickSpacing, 1000)[0])
  for (const what of ['interval', 'observe']) check(`the ${what} unread: refused, no transaction`, (await ask({ fail: what })).status === 422)
  check('the vault on another interval: refused, never a guess', (await ask({ interval: 600 })).status === 422)
  check('a one-token deposit does not need the average', (await ask({ fail: 'observe' }, { amount0: '0' })).status === 200)
}
// --- rule 6: the settings that cost are named when asked for
{
  const big = { amount0: ONE_WETH.toString(), amount1: (3000n * USDG_UNIT).toString() }
  const notes = async (b) => (await ask({}, { ...big, ...b })).body.summary.notes
  check('a band of one spacing, no delay, auto-rebalance on: the tank\'s cost is named', (await notes({ widthBps: 1, delaySeconds: 0, autoRebalance: true })).includes(DEPOSIT_NOTES.tight))
  check('the same with a delay, or a wide band: not named', !(await notes({ widthBps: 1, delaySeconds: 300 })).includes(DEPOSIT_NOTES.tight) && !(await notes({ widthBps: 1000, delaySeconds: 0 })).includes(DEPOSIT_NOTES.tight))
  check('auto-rebalance off: said', (await notes({ autoRebalance: false })).includes(DEPOSIT_NOTES.noRebalance) && !(await notes({ autoRebalance: true })).includes(DEPOSIT_NOTES.noRebalance))
  check('staking off in a gauged pool: said; staking on: its own notes', (await notes({ stake: false })).includes(DEPOSIT_NOTES.noStake) === !!P.rewardAdapter && !(await notes({ stake: true })).includes(DEPOSIT_NOTES.noStake))
}
await refused('the price unread', { fail: 'price' }, {}, /price/); await refused('a pool of the route with no liquidity read', { fail: 'liquidity' }, {}, /price/)
await refused('a price of 0', { sqrt: 0n }, {}, /price/); await refused('a route with no liquidity at all', { liq: 0n }, {}, /price/)
await refused('the gas tank unread', { fail: 'tank' }, {}, /gas tank/); await refused('the tank\'s minimum unread', { fail: 'minTank' }, {}, /gas tank/)
await refused('ETH short of the gas', { eth: 5n }, {}, /does not cover/); await refused('ETH unread', { fail: 'eth' }, {}, /gas/)
await refused('an estimate unread', { sims: (q) => q.map(() => ({ outcome: 'unread' })) }, {}, /gas/); await refused('an estimate reverting', { sims: (q) => q.map(() => ({ outcome: 'reverted', data: null })) }, {}, /gas/)
await refused('no base fee in the head', { baseFee: null }, {}, /gas/)
check('a band that would take just over 25 dollars passes', (await ask({}, { amount1: (13n * USDG_UNIT).toString() })).status === 200)
// --- the empty tank: the top-up and nothing else
{
  const seen = {}
  let r = await ask({ tank: 10n ** 15n - 1n, seen })
  const s = r.body.transactions ? responseShape(r.body.transactions, WHO) : []
  check('a tank under the minimum: refused, with the top-up alone, into the caller\'s tank', r.status === 422 && s.length === 1 && s[0].call === 'topUp' && s[0].owner === WHO && s[0].value === TOP_UP_WEI && /ask again/.test(r.body.error))
  check('the top-up is estimated with its value, and nothing else is simulated', seen.asked.length === 1 && seen.asked[0].kind === 'estimate' && seen.asked[0].value === TOP_UP_WEI.toString() && seen.asked[0].to === GAS_BANK)
  check('its gas counts the value', r.body.gas.needWei === (200_000n * 20_000_000n * 2n + TOP_UP_WEI).toString())
  r = await ask({ tank: 0n, paused: 1 })
  check('an empty tank AND a failed guard: refused for the guard, no top-up', r.status === 422 && r.body.transactions === undefined && /paused/.test(r.body.error))
  check('a tank of exactly the minimum passes', (await ask({ tank: 10n ** 15n })).status === 200)
}
// --- the price route
{
  check('USDG needs no route; WETH goes straight; every token of the list has one', routeOf(USDG).length === 0 && routeOf(WETH).length === 1 && Object.keys(TOKENS).every((t) => routeOf(t) !== null))
  const via = Object.keys(TOKENS).find((t) => routeOf(t).length === 2)
  check('a token with no USDG pool goes through WETH', !!via && routeOf(via)[0].every((p) => [low(p.token0), low(p.token1)].includes(WETH)) && routeOf(via)[1].every((p) => [low(p.token0), low(p.token1)].includes(USDG)))
  check('a token outside the list has no route', routeOf('0x' + '11'.repeat(20)) === null)
  const r1 = routeOf(WETH), ans = (sq, liqs) => r1[0].flatMap((_, i) => [OKD(W(sq[i] ?? sq[0], 0)), OKD(W(liqs[i] ?? 1n))])
  check('one WETH through one pool is the price', usdgValue(WETH, ONE_WETH, r1, ans([SQRT], r1[0].map(() => 5n))) === WETH_USD)
  if (r1[0].length > 1) {
    const cheap = sqrtRatioAtTick(-230000), liqs = r1[0].map((_, i) => (i === 1 ? 10n ** 20n : 10n))
    check('of several pools of one pair, the deepest gives the price', usdgValue(WETH, ONE_WETH, r1, r1[0].flatMap((_, i) => [OKD(W(i === 1 ? SQRT : cheap, 0)), OKD(W(liqs[i]))])) === WETH_USD)
  }
  const bad1 = ans([SQRT], r1[0].map(() => 5n)); bad1[bad1.length - 1] = FAIL
  let threw = false; try { usdgValue(WETH, ONE_WETH, r1, bad1) } catch { threw = true }
  check('one pool of the route unread: no price at all, never a price from the rest', threw)
  check('USDG is its own value', usdgValue(USDG, 123n, [], []) === 123n)
  check('routeCalls: a price and a liquidity read for each pool', routeCalls(r1).length === 2 * r1[0].length)
}
console.log(bad ? `${bad} of ${n} checks FAILED` : `ALL ${n} CHECKS PASSED`)
process.exit(bad ? 1 : 0)
