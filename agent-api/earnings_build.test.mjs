// The harvest build and the claim build (docs/design_agent_api.md, sections 4 and 5) against a made-up chain:
// rule 1's position checks, refusals only on what a successful read says, the simulation's own word. No chain is read.
import { harvestAnswer, claimAnswer, SELECTORS, HARVEST_NOTES, CLAIM_NOTES } from './lib/earnings_build.js'
import { buildHandler } from './lib/handler.js'
import { shapeOf, responseShape, harvestTx, claimTx, approveTx, withdrawTx, SELECTORS as BSEL } from './lib/build.js'
import { POOLS } from './lib/pools.js'
import { DIAMOND, GAS_BANK, POSITION_MANAGERS } from './lib/addresses.js'

let n = 0, bad = 0
const check = (what, ok, more = '') => { n++; if (!ok) { bad++; console.log('FAIL ', what, more) } }
const throws = (what, f) => { try { f(); check(what, false, '(no error)') } catch { check(what, true) } }
const W = (...v) => v.map((x) => BigInt.asUintN(256, BigInt(x)).toString(16).padStart(64, '0')).join('')
const OKD = (hex) => ({ success: true, data: '0x' + hex }), FAIL = { success: false, data: '0x' }
const WHO = '0x' + '5a'.repeat(20), OTHER = '0x' + '77'.repeat(20), ZERO = '0x' + '0'.repeat(40), RT = '0x' + 'c1'.repeat(20)
const G = POOLS.find((p) => p.rewardAdapter), U = POOLS.find((p) => !p.rewardAdapter)
const position = ({ owner = WHO, pool = G, strategy = 0, ranges = 1 } = {}) => OKD(W(0x20, owner, pool.poolId, strategy, 750, 900, 1, 0, 0, 0, 0, 1_797_000_000, 3, 1_797_000_500, 0, 0, 0, 0, 19 * 32, 0, ranges)
  + Array.from({ length: ranges }, (_, i) => W(901 + i, -196500, -195500, 10000, POSITION_MANAGERS[pool.venue])).join(''))

// --- the builders and the table
{
  const h = harvestTx(53n), c = claimTx('53')
  check('harvest: to the vault, no value, the position alone', h.to === DIAMOND && h.value === '0' && h.data === BSEL.harvest + W(53) && shapeOf(h).call === 'harvest' && shapeOf(h).positionId === 53n)
  check('claim: to the vault, no value, the position alone', c.to === DIAMOND && c.value === '0' && c.data === BSEL.claim + W(53) && shapeOf(c).call === 'claim')
  throws('harvest for position 0: refused', () => harvestTx(0)); throws('claim for position 0: refused', () => claimTx(0))
  for (const [t, name] of [[h, 'harvest'], [c, 'claim']]) {
    throws(`${name} with ETH: refused`, () => shapeOf({ ...t, value: '1' }))
    throws(`${name} sent to the gas bank: refused`, () => shapeOf({ ...t, to: GAS_BANK }))
    throws(`${name} with a second word: refused`, () => shapeOf({ ...t, data: t.data + W(0) }))
    check(`${name} alone: accepted`, responseShape([t], WHO)[0].call === name)
    throws(`${name} after an approval: refused`, () => responseShape([approveTx(G.token0, 5n), t], WHO))
    throws(`${name}, then a withdrawal: refused`, () => responseShape([t, withdrawTx(53)], WHO))
  }
  throws('a harvest and a claim together: refused', () => responseShape([h, c], WHO))
  check('no two builder selectors are the same', new Set(Object.values(BSEL)).size === Object.keys(BSEL).length && Object.keys(BSEL).length === 14)
}

// --- the made-up chain: every call answered by its selector
const chainOf = (o = {}) => async (stages, simsOf) => {
  if (o.status) return o.status
  const v = { staked: 0, pending: 5_000n, eth: 10n ** 18n, ...o }
  const fail = (k) => v.fail === k, pool = v.pool ?? G, asked = []
  const ans = (c) => {
    const s = c.data.slice(0, 10); asked.push(s)
    if (s === SELECTORS.getPosition) return fail('position') ? FAIL : (v.position ?? position({ pool }))
    if (s === SELECTORS.getEthBalance) return fail('eth') ? FAIL : OKD(W(v.eth))
    if (s === SELECTORS.isStaked) { const at = Number(BigInt('0x' + c.data.slice(10))) - 901; if (c.to !== pool.rewardAdapter || at < 0 || at > 5) throw new Error('the wrong gauge or range was asked'); const x = Array.isArray(v.staked) ? v.staked[at] : v.staked; return fail('staked') || x === null ? FAIL : OKD(W(x)) }
    if (s === SELECTORS.pendingRewards) { const x = Array.isArray(v.pending) ? v.pending[Number(BigInt('0x' + c.data.slice(10))) - 901] : v.pending; return fail('pending') || x === null ? FAIL : OKD(W(x)) }
    if (s === SELECTORS.rewardToken) return fail('token') ? FAIL : OKD(W(RT))
    throw new Error('a call the test does not know: ' + s)
  }
  const done = []
  for (const st of stages) done.push(st(done).map(ans))
  const list = simsOf(done, { blockTime: 1_797_001_000 })
  if (o.seen) { o.seen.sims = list; o.seen.asked = asked }
  const sims = list.map((s, i) => (v.sims ?? [])[i] ?? (s.kind === 'call' ? { outcome: 'ok', data: '0x' + W(v.earned ?? 5_000n) } : { outcome: 'ok', gas: 250_000n }))
  return { status: 'ok', block: 137_000_000, blockTime: 1_797_001_000, source: 'test', baseFeeWei: v.noFee ? null : 10n ** 8n, stages: done, sims }
}
const hv = (o = {}, body = {}) => harvestAnswer({ address: WHO, positionId: '53', ...body }, { readAndSimulate: chainOf(o) })
const cl = (o = {}, body = {}) => claimAnswer({ address: WHO, positionId: '53', ...body }, { readAndSimulate: chainOf({ staked: 1, ...o }) })

// --- harvest
{
  const seen = {}
  let r = await hv({ seen })
  check('harvest, not in the gauge: one transaction, simulated and estimated from the caller', r.status === 200 && shapeOf(r.body.transactions[0]).call === 'harvest' && seen.sims.length === 2 && seen.sims.every((s) => s.from === WHO && s.to === DIAMOND)
    && r.body.simulation.status === 'ok' && r.body.gas.estimate === '250000' && r.body.summary.inGauge === false)
  check('its notes, and no forecast of amounts', r.body.summary.notes.join('|') === [HARVEST_NOTES.pays, HARVEST_NOTES.amounts, HARVEST_NOTES.skipped].join('|') && r.body.summary.pendingRewards === undefined)
  check('a harvest is not judged by a figure: its call answers none', (await hv({ sims: [{ outcome: 'ok', data: '0x' }] })).status === 200 && (await hv({ earned: 0n })).status === 200)
  check('a harvest asks the gauge about the range only', !seen.asked.includes(SELECTORS.pendingRewards) && !seen.asked.includes(SELECTORS.rewardToken))
  r = await hv({ staked: 1 })
  check('in its gauge: refused, pointed to the claim, no transaction', r.status === 422 && /claim/.test(r.body.error) && r.body.transactions === undefined)
  r = await hv({ fail: 'staked' })
  check('the gauge unread: built, with a warning', r.status === 200 && r.body.checks.find((c) => c.check === 'gauge').result === 'warning' && r.body.summary.inGauge === 'unread')
  const seenU = {}; r = await hv({ pool: U, seen: seenU })
  check('a pool the list shows without a gauge: built, no gauge asked, a warning', r.status === 200 && !seenU.asked.includes(SELECTORS.isStaked) && r.body.checks.find((c) => c.check === 'gauge').result === 'warning')
  r = await hv({ sims: [{ outcome: 'reverted', data: '0xcee1c2c5' }] })
  check('no fees to collect: refused by the vault\'s own name', r.status === 422 && r.body.simulation.error === 'NoFeesToHarvest()' && r.body.transactions === undefined)
  r = await hv({ pool: U, sims: [{ outcome: 'reverted', data: '0x59c0b75c' }] })
  check('staked through a gauge the list does not name: refused by name', r.status === 422 && r.body.simulation.error === 'UseClaimStakingRewards()')
}

// --- claim
{
  const seen = {}
  let r = await cl({ seen })
  check('claim, in the gauge with rewards: one transaction, simulation ok', r.status === 200 && shapeOf(r.body.transactions[0]).call === 'claim' && seen.sims.length === 2 && r.body.simulation.status === 'ok')
  check('the forecast is the gauge\'s own figure, with the reward token', r.body.summary.pendingRewards === '5000' && r.body.summary.rewardToken === RT && r.body.summary.inGauge === true
    && r.body.summary.notes.join('|') === [CLAIM_NOTES.pays, CLAIM_NOTES.forecast, CLAIM_NOTES.skipped].join('|'))
  r = await cl({ staked: 0, pending: 0n })
  check('the pool\'s gauge does not hold it: built with a warning that points to the harvest, no figure, the simulation decides', r.status === 200 && r.body.checks.find((c) => c.check === 'gauge').result === 'warning'
    && /harvest/.test(r.body.checks.find((c) => c.check === 'gauge').detail) && r.body.summary.pendingRewards === 'unread' && !r.body.checks.some((c) => c.check === 'rewards'))
  r = await cl({ staked: 0, sims: [{ outcome: 'reverted', data: '0x039f2e18' }] })
  check('and when no gauge holds it: refused by the vault\'s own name', r.status === 422 && r.body.simulation.error === 'NotStaked()' && r.body.transactions === undefined)
  r = await cl({ pending: 0n })
  check('nothing earned yet: refused, nothing to send', r.status === 422 && /nothing to claim/.test(r.body.error) && r.body.transactions === undefined)
  // the vault's own answer to the simulated claim: what it paid. It runs "ok" when that is nothing
  for (const [what, o] of [['the gauge unread', { fail: 'staked' }], ['its figure unread', { fail: 'pending' }], ['the gauge does not hold it', { staked: 0, pending: 0n }], ['a pool without a gauge in the list', { pool: U }], ['the gauge reports rewards', {}]]) {
    r = await cl({ ...o, earned: 0n }); check(`the simulated claim pays nothing, ${what}: refused, nothing to send`, r.status === 422 && (['the gauge reports rewards', 'the gauge unread'].includes(what) ? /would not pay them at this block: try again later/ : /pay nothing at this block: nothing to claim now/).test(r.body.error) && r.body.transactions === undefined && r.body.simulation.status === 'ok' && r.body.checks.at(-1).result === 'refused', r.body.error)
    r = await cl({ ...o, earned: 1n }); check(`it pays something, ${what}: built, no warning about it`, r.status === 200 && !r.body.checks.some((c) => c.check === 'simulation'))
  }
  const told = (r) => r.status === 200 && r.body.transactions.length === 1 && r.body.checks.some((c) => c.check === 'simulation' && c.result === 'warning' && /may pay nothing/.test(c.detail))
  for (const [what, sim] of [['the simulation unread', { outcome: 'unread' }], ['an answer of no word', { outcome: 'ok', data: '0x' }], ['an answer of two words', { outcome: 'ok', data: '0x' + W(0, 0) }]]) {
    check(`${what} and the gauge's figure unread: built, and said that it may pay nothing`, told(await cl({ fail: 'pending', sims: [sim] })))
    check(`${what} and the gauge reports rewards: built without that warning`, (r = await cl({ sims: [sim] })).status === 200 && !told(r))
  }
  r = await cl({ fail: 'pending' })
  check('the gauge\'s figure unread: built, with a warning and no forecast note', r.status === 200 && r.body.summary.pendingRewards === 'unread' && !r.body.summary.notes.includes(CLAIM_NOTES.forecast) && r.body.checks.find((c) => c.check === 'rewards').result === 'warning')
  r = await cl({ fail: 'token' })
  check('the reward token unread: built, said unread', r.status === 200 && r.body.summary.rewardToken === 'unread')
  r = await cl({ fail: 'staked' })
  check('the gauge unread: built, with a warning', r.status === 200 && r.body.checks.find((c) => c.check === 'gauge').result === 'warning')
  const seenU = {}; r = await cl({ pool: U, seen: seenU })
  check('a pool the list shows without a gauge: built, no gauge asked, the simulation decides', r.status === 200 && seenU.asked.length === 2 && r.body.summary.pendingRewards === 'unread')
  r = await cl({ pool: U, sims: [{ outcome: 'reverted', data: '0x6d21e668' }] })
  check('no gauge and not staked: refused by the vault\'s own name', r.status === 422 && r.body.simulation.error === 'NoRewardAdapter()')
  r = await cl({ sims: [{ outcome: 'reverted', data: '0x039f2e18' }] })
  check('the vault says not staked: refused by name', r.status === 422 && r.body.simulation.error === 'NotStaked()')
}

// --- a curve and a bid-ask: every range is asked, never the first alone
{
  const P = position({ strategy: 1, ranges: 3 }), gauge = (r) => r.body.checks.find((c) => c.check === 'gauge')
  let r = await hv({ position: P, staked: [0, 0, 0] })
  check('no range in the gauge: the harvest is built', r.status === 200 && r.body.summary.inGauge === false)
  for (const part of [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) { r = await hv({ position: P, staked: part }); check(`one range in it (${part}): the harvest is refused, the way out named`, r.status === 422 && /staking on again, or off/.test(r.body.error) && r.body.transactions === undefined) }
  check('all in it: pointed to the claim', /collected with a claim/.test((await hv({ position: P, staked: [1, 1, 1] })).body.error))
  check('one range unread: built with a warning, said unread', gauge(await hv({ position: P, staked: [0, null, 0] })).result === 'warning')
  r = await cl({ position: P, staked: [1, 1, 1], pending: [5n, 0n, 7n] })
  check('a claim adds up what every range has earned', r.status === 200 && r.body.summary.pendingRewards === '12' && r.body.summary.rewardToken === RT && r.body.summary.inGauge === true && r.body.summary.notes.includes(CLAIM_NOTES.forecast))
  check('the first range with nothing: still built', (await cl({ position: P, staked: [1, 1, 1], pending: [0n, 0n, 7n] })).status === 200)
  check('every range with nothing: refused', /nothing to claim/.test((await cl({ position: P, staked: [1, 1, 1], pending: 0n })).body.error))
  r = await cl({ position: P, staked: [1, 0, 1], pending: [5n, 900n, 7n] })
  check('some in the gauge: the sum counts those alone, and says so', r.status === 200 && r.body.summary.pendingRewards === '12' && r.body.summary.inGauge === 'part' && /some of the/.test(gauge(r).detail))
  r = await cl({ position: P, staked: [1, 0, 1], pending: [0n, 900n, 0n] })
  check('some in the gauge with nothing earned there: a warning, the simulation decides', r.status === 200 && r.body.summary.pendingRewards === '0' && r.body.checks.find((c) => c.check === 'rewards').result === 'warning')
  r = await cl({ position: P, staked: [1, 0, 1], pending: 0n, earned: 0n })
  check('and refused when the simulated claim pays nothing: no earlier gauge holds the range either (Auditor, 2026-12-16)', r.status === 422 && /pay nothing/.test(r.body.error) && r.body.transactions === undefined)
  check('its simulation unread: built, and said that it may pay nothing', /may pay nothing/.test((await cl({ position: P, staked: [1, 0, 1], pending: 0n, sims: [{ outcome: 'unread' }] })).body.checks.find((c) => c.check === 'simulation')?.detail))
  r = await cl({ position: P, staked: [1, 0, 1], pending: 0n, sims: [{ outcome: 'reverted', data: '0x039f2e18' }] })
  check('and refused when the simulation says so', r.status === 422 && r.body.transactions === undefined)
  r = await cl({ position: P, staked: [1, 1, 1], pending: [0n, null, 0n] })
  check('one figure unread: the sum is unread and the claim is built', r.status === 200 && r.body.summary.pendingRewards === 'unread')
  check('a range out of the gauge with an unread figure does not matter', (await cl({ position: P, staked: [1, 0, 1], pending: [5n, null, 7n] })).body.summary.pendingRewards === '12')
}

// --- both: rule 1, the gas, the handler
for (const [ask, name] of [[hv, 'harvest'], [cl, 'claim']]) {
  let r
  for (const [o, what, re] of [[{ fail: 'position' }, 'the position unread', /could not be read/], [{ position: position({ owner: OTHER }) }, 'another owner', /another address/], [{ position: position({ owner: ZERO }) }, 'a closed position', /no such position/],
    [{ position: OKD(W(0x20, WHO, '0x' + 'ab'.repeat(32), 0, 750, 900, 1, 0, 0, 0, 0, 1, 3, 1, 0, 0, 0, 0, 19 * 32, 0, 0)) }, 'a pool outside the list', /outside/],
    [{ position: position({ ranges: 2 }) }, 'a plain band of two ranges', /this kind of position/], [{ position: position({ strategy: 3, ranges: 2 }) }, 'an order of two ranges', /this kind of position/], [{ position: position({ strategy: 2, ranges: 7 }) }, 'a shape of seven ranges', /this kind of position/]]) {
    const seen = {}; r = await ask({ ...o, seen })
    check(`${name}, ${what}: refused, nothing simulated, no gauge asked`, r.status === 422 && re.test(r.body.error) && r.body.transactions === undefined && seen.sims.length === 0 && seen.asked.length === 2, `${r.status} ${r.body.error}`)
  }
  check(`${name}, position 0: 400`, (await ask({}, { positionId: '0' })).status === 400)
  check(`${name}, the chain unread: refused`, (await ask({ status: { status: 'unread', reasons: ['x'] } })).status === 422)
  check(`${name}, ETH short of the gas: refused`, (await ask({ eth: 5n })).status === 422)
  check(`${name}, ETH unread: refused`, (await ask({ fail: 'eth' })).status === 422)
  check(`${name}, the estimate unread: refused`, (await ask({ sims: [undefined, { outcome: 'unread' }] })).status === 422)
  r = await ask({ sims: [{ outcome: 'unread' }] })
  check(`${name}, the simulation unread and the estimate read: built, and said unread`, r.status === 200 && r.body.simulation.status === 'unread')
  check(`${name}: the answer carries what ok does not mean`, Array.isArray((await ask()).body.whatOkDoesNotMean))
}
{
  const call = async (h, body) => { const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, end(t) { this.text = t } }
    const text = JSON.stringify(body); await h({ method: 'POST', headers: { 'content-type': 'application/json' }, [Symbol.asyncIterator]: async function* () { yield Buffer.from(text) } }, res); return { status: res.statusCode, body: JSON.parse(res.text) } }
  const h = buildHandler({ fields: { address: 'address', positionId: 'uint' }, answer: async (b) => harvestAnswer(b, { readAndSimulate: chainOf() }) })
  check('the body of two fields: 200', (await call(h, { address: WHO, positionId: '53' })).status === 200)
  check('an extra field: 400', (await call(h, { address: WHO, positionId: '53', to: OTHER })).status === 400)
  check('the zero address: 400', (await call(h, { address: ZERO, positionId: '53' })).status === 400)
}

console.log(bad ? `${bad} of ${n} checks FAILED` : `ALL ${n} CHECKS PASSED`)
process.exit(bad ? 1 : 0)
