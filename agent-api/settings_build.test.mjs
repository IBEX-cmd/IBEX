// The update-parameters build and the staking build (docs/design_agent_api.md, sections 3 to 5) against a made-up
// chain: rule 1's position checks, unread refuses, nothing is built that would change nothing. No chain is read.
import { updateParametersAnswer, stakingAnswer, SELECTORS, SETTINGS_NOTES, SHAPE_SETTINGS_NOTES, STAKING_NOTES } from './lib/settings_build.js'
import { DEPOSIT_NOTES } from './lib/deposit_build.js'
import { buildHandler } from './lib/handler.js'
import { shapeOf, responseShape, updateParametersTx, setStakingTx, approveTx, withdrawTx, SELECTORS as BSEL } from './lib/build.js'
import { POOLS, TOKENS } from './lib/pools.js'
import { DIAMOND, GAS_BANK, POSITION_MANAGERS } from './lib/addresses.js'

let n = 0, bad = 0
const check = (what, ok, more = '') => { n++; if (!ok) { bad++; console.log('FAIL ', what, more) } }
const throws = (what, f) => { try { f(); check(what, false, '(no error)') } catch { check(what, true) } }
const W = (...v) => v.map((x) => BigInt.asUintN(256, BigInt(x)).toString(16).padStart(64, '0')).join('')
const OKD = (hex) => ({ success: true, data: '0x' + hex }), FAIL = { success: false, data: '0x' }
const WHO = '0x' + '5a'.repeat(20), OTHER = '0x' + '77'.repeat(20), ZERO = '0x' + '0'.repeat(40)
const G = POOLS.find((p) => p.rewardAdapter), U = POOLS.find((p) => !p.rewardAdapter)
const position = ({ owner = WHO, pool = G, strategy = 0, width = 750, delay = 900, reb = 1, comp = 0, ranges = 1, weights = [] } = {}) => OKD(W(0x20, owner, pool.poolId, strategy, width, delay, reb, comp, 0, 0, 0, 1_797_000_000, 3, 1_797_000_500, 0, 0, 0, 0, 19 * 32, 0, ranges)
  + Array.from({ length: ranges }, (_, i) => W(901 + i, -196500, -195500, weights[i] ?? 10000, POSITION_MANAGERS[pool.venue])).join(''))

// --- the builders and the table
{
  const t = updateParametersTx({ positionId: 53n, widthBps: 1200, delaySeconds: 300, autoRebalance: true, autoCompound: false }), s = shapeOf(t)
  check('update parameters: to the vault, no value, the delay before the width', t.to === DIAMOND && t.value === '0' && t.data === BSEL.updateParams + W(53, 300, 1200, 1, 0)
    && s.call === 'updateParams' && s.widthBps === 1200 && s.delaySeconds === 300 && s.autoRebalance === true && s.autoCompound === false)
  throws('width 0: refused', () => updateParametersTx({ positionId: 1, widthBps: 0, delaySeconds: 0, autoRebalance: true, autoCompound: true }))
  throws('width over the cap: refused', () => updateParametersTx({ positionId: 1, widthBps: 24001, delaySeconds: 0, autoRebalance: true, autoCompound: true }))
  throws('a delay over a week: refused', () => updateParametersTx({ positionId: 1, widthBps: 5, delaySeconds: 604801, autoRebalance: true, autoCompound: true }))
  throws('a flag that is not true or false: refused', () => updateParametersTx({ positionId: 1, widthBps: 5, delaySeconds: 0, autoRebalance: 1, autoCompound: true }))
  throws('position 0: refused', () => updateParametersTx({ positionId: 0, widthBps: 5, delaySeconds: 0, autoRebalance: true, autoCompound: true }))
  throws('a flag word of 2: refused', () => shapeOf({ ...t, data: BSEL.updateParams + W(53, 300, 1200, 2, 0) }))
  throws('a width and delay swapped past the limits: refused', () => shapeOf({ ...t, data: BSEL.updateParams + W(53, 700000, 1200, 1, 0) }))
  throws('a sixth word: refused', () => shapeOf({ ...t, data: t.data + W(0) }))
  throws('with ETH: refused', () => shapeOf({ ...t, value: '1' }))
  throws('sent to the gas bank: refused', () => shapeOf({ ...t, to: GAS_BANK }))
  const k = setStakingTx({ positionId: 53, stake: true }), ks = shapeOf(k)
  check('staking: to the vault, no value, the position and the flag', k.to === DIAMOND && k.value === '0' && k.data === BSEL.setStaking + W(53, 1) && ks.call === 'setStaking' && ks.stake === true
    && shapeOf(setStakingTx({ positionId: 53, stake: false })).stake === false)
  throws('staking for position 0: refused', () => setStakingTx({ positionId: 0, stake: true }))
  throws('a stake flag of 2: refused', () => shapeOf({ ...k, data: BSEL.setStaking + W(53, 2) }))
  throws('staking with a third word: refused', () => shapeOf({ ...k, data: k.data + W(0) }))
  check('no two builder selectors are the same', new Set(Object.values(BSEL)).size === Object.keys(BSEL).length)
  check('each comes alone: accepted', responseShape([t], WHO)[0].call === 'updateParams' && responseShape([k], WHO)[0].call === 'setStaking')
  throws('an approval before a change of settings: refused', () => responseShape([approveTx(G.token0, 5n), t], WHO))
  throws('an approval before a change of staking: refused', () => responseShape([approveTx(G.token0, 5n), k], WHO))
  throws('settings, then staking: refused', () => responseShape([t, k], WHO))
  throws('staking, then a withdrawal: refused', () => responseShape([k, withdrawTx(53)], WHO))
}

// --- the made-up chain: every call answered by its selector
const chainOf = (o = {}) => async (stages, simsOf) => {
  if (o.status) return o.status
  const v = { paused: 0, active: 1, enabled: 1, staked: 1, tank: 10n ** 16n, minTank: 10n ** 15n, eth: 10n ** 18n, ...o }
  const fail = (k) => v.fail === k, pool = v.pool ?? G
  const ans = (c) => {
    const s = c.data.slice(0, 10)
    if (s === SELECTORS.getPosition) return fail('position') ? FAIL : (v.position ?? position({ pool }))
    if (s === SELECTORS.stakingEnabled) return fail('enabled') ? FAIL : OKD(W(v.enabled))
    if (s === SELECTORS.paused) return fail('paused') ? FAIL : OKD(W(v.paused))
    if (s === SELECTORS.tank) return fail('tank') ? FAIL : OKD(W(v.tank))
    if (s === SELECTORS.minTank) return OKD(W(v.minTank))
    if (s === SELECTORS.getEthBalance) return fail('eth') ? FAIL : OKD(W(v.eth))
    if (s === SELECTORS.approvedPools) return fail('pool') ? FAIL : OKD(W(v.recordOf ?? pool.pool, pool.token0, pool.token1, 3000, pool.tickSpacing, v.active, pool.positionAdapter, v.gauge ?? pool.rewardAdapter ?? 0))
    if (s === SELECTORS.isStaked) { o.seen && (o.seen.isStaked = c); const at = Number(BigInt('0x' + c.data.slice(10))) - 901, x = Array.isArray(v.staked) ? v.staked[at] : v.staked; return fail('staked') || x === null ? FAIL : OKD(W(x)) }
    throw new Error('a call the test does not know: ' + s)
  }
  const done = []
  for (const st of stages) done.push(st(done).map(ans))
  const list = simsOf(done, { blockTime: 1_797_001_000 })
  if (o.seen) o.seen.sims = list
  const sims = list.map((s, i) => (v.sims ?? [])[i] ?? (s.kind === 'call' ? { outcome: 'ok', data: '0x' } : { outcome: 'ok', gas: 300_000n }))
  return { status: 'ok', block: 137_000_000, blockTime: 1_797_001_000, source: 'test', baseFeeWei: v.noFee ? null : 10n ** 8n, stages: done, sims }
}
const NEW = { widthBps: '1200', delaySeconds: '300', autoRebalance: true, autoCompound: false }
const upd = (o = {}, body = {}) => updateParametersAnswer({ address: WHO, positionId: '53', ...NEW, ...body }, { readAndSimulate: chainOf(o) })
const stk = (o = {}, body = {}) => stakingAnswer({ address: WHO, positionId: '53', stake: false, ...body }, { readAndSimulate: chainOf(o) })

// --- update parameters
{
  const seen = {}
  let r = await upd({ seen })
  check('settings: one transaction to the vault, simulated and estimated from the caller', r.status === 200 && r.body.transactions.length === 1 && shapeOf(r.body.transactions[0]).call === 'updateParams'
    && seen.sims.length === 2 && seen.sims.every((s) => s.from === WHO && s.to === DIAMOND) && r.body.simulation.status === 'ok' && r.body.gas.estimate === '300000')
  check('before is the vault\'s, after is the request\'s, all four each', JSON.stringify(r.body.summary.before) === JSON.stringify({ widthBps: 750, delaySeconds: 900, autoRebalance: true, autoCompound: false })
    && JSON.stringify(r.body.summary.after) === JSON.stringify({ widthBps: 1200, delaySeconds: 300, autoRebalance: true, autoCompound: false }))
  check('the notes say all four are written and that nothing moves', r.body.summary.notes.includes(SETTINGS_NOTES.all) && r.body.summary.notes.includes(SETTINGS_NOTES.moves) && r.body.summary.notes.includes(DEPOSIT_NOTES.keeper)
    && !r.body.summary.notes.includes(SETTINGS_NOTES.rebalanceOn) && !r.body.summary.notes.includes(DEPOSIT_NOTES.noRebalance))
  r = await upd({}, { widthBps: '750', delaySeconds: '900' })
  check('the same four settings: refused, nothing to send', r.status === 422 && r.body.transactions === undefined && /already/.test(r.body.error))
  check('one flag changed alone: built', (await upd({}, { widthBps: '750', delaySeconds: '900', autoCompound: true })).status === 200)
  r = await upd({}, { autoRebalance: false })
  check('auto-rebalance off: said', r.status === 200 && r.body.summary.notes.includes(DEPOSIT_NOTES.noRebalance) && !r.body.summary.notes.includes(DEPOSIT_NOTES.keeper))
  r = await upd({ position: position({ reb: 0 }) })
  check('auto-rebalance turned on: said', r.body.summary.notes.includes(SETTINGS_NOTES.rebalanceOn))
  r = await upd({}, { widthBps: String(2 * G.tickSpacing - 1), delaySeconds: '0' })
  check('a tight band with no delay: said', r.status === 200 && r.body.summary.notes.includes(DEPOSIT_NOTES.tight))
  check('the same width with auto-rebalance off: not said', !(await upd({}, { widthBps: String(2 * G.tickSpacing - 1), delaySeconds: '0', autoRebalance: false })).body.summary.notes.includes(DEPOSIT_NOTES.tight))
  for (const [body, what] of [[{ widthBps: '0' }, 'width 0'], [{ widthBps: '24001' }, 'width over the cap'], [{ delaySeconds: '604801' }, 'a delay over a week'], [{ widthBps: '9'.repeat(70) }, 'an absurd width']]) {
    r = await upd({}, body); check(`${what}: refused, no transaction`, r.status === 422 && r.body.transactions === undefined)
  }
  check('position 0: 400', (await upd({}, { positionId: '0' })).status === 400)
  r = await upd({ status: { status: 'unread', reasons: ['x'] } })
  check('the chain unread: refused', r.status === 422 && r.body.chain.status === 'unread')
  for (const [o, what, re] of [[{ fail: 'position' }, 'the position unread', /could not be read/], [{ position: position({ owner: OTHER }) }, 'another owner', /another address/],
    [{ position: position({ owner: ZERO }) }, 'a closed position', /no such position/], [{ position: OKD(W(0x20, WHO, '0x' + 'ab'.repeat(32), 0, 750, 900, 1, 0, 0, 0, 0, 1, 3, 1, 0, 0, 0, 0, 19 * 32, 0, 0)) }, 'a pool outside the list', /outside/],
    [{ position: position({ ranges: 2 }) }, 'two ranges', /plain band/], [{ position: position({ strategy: 1, ranges: 0 }) }, 'a curve of no range', /plain band/], [{ position: position({ strategy: 1, ranges: 7 }) }, 'a curve of seven ranges', /plain band/]]) {
    const seen2 = {}; r = await upd({ ...o, seen: seen2 })
    check(`${what}: refused, nothing simulated, no transaction`, r.status === 422 && re.test(r.body.error) && r.body.transactions === undefined && seen2.sims.length === 0, `${r.status} ${r.body.error}`)
  }
  r = await upd({ sims: [{ outcome: 'reverted', data: '0x30cd7471' }] })
  check('a reverting simulation: refused', r.status === 422 && r.body.simulation.status === 'reverted' && r.body.transactions === undefined)
  check('ETH short of the gas: refused', (await upd({ eth: 5n })).status === 422)
  check('ETH unread: refused', (await upd({ fail: 'eth' })).status === 422)
  check('the estimate unread: refused', (await upd({ sims: [undefined, { outcome: 'unread' }] })).status === 422)
  check('no base fee: refused', (await upd({ noFee: true })).status === 422)
  r = await upd({ sims: [{ outcome: 'unread' }] })
  check('the simulation unread, the estimate read: built, and said unread', r.status === 200 && r.body.simulation.status === 'unread')
  r = await upd({ tank: 0n })
  check('an empty tank: a warning, still built', r.status === 200 && r.body.checks.find((c) => c.check === 'gasTank').result === 'warning')
  check('the tank unread: a warning, still built', (await upd({ fail: 'tank' })).status === 200)
  check('a pool without a gauge: built all the same', (await upd({ pool: U })).status === 200)
}

// --- staking
{
  const seen = {}
  let r = await stk({ seen })
  check('staking off: one transaction, the gauge asked about the range', r.status === 200 && shapeOf(r.body.transactions[0]).stake === false && seen.isStaked.to === G.rewardAdapter && seen.isStaked.data === SELECTORS.isStaked + W(901)
    && r.body.summary.stakingSetBefore === true && r.body.summary.inGaugeBefore === true && r.body.summary.notes.join() === STAKING_NOTES.off)
  check('off while the vault is paused or the pool delisted: still built (the way out)', (await stk({ paused: 1, active: 0 })).status === 200 && (await stk({ fail: 'paused' })).status === 200 && (await stk({ fail: 'pool' })).status === 200)
  r = await stk({ enabled: 0, staked: 0 })
  check('off, when it is off and out of the gauge: refused, nothing to send', r.status === 422 && /already/.test(r.body.error) && r.body.transactions === undefined)
  check('off, set off but still in the gauge: built', (await stk({ enabled: 0, staked: 1 })).status === 200)
  check('off, set on but not in the gauge: built', (await stk({ enabled: 1, staked: 0 })).status === 200)
  r = await stk({ fail: 'staked' })
  check('off, the gauge unread: built, with a warning', r.status === 200 && r.body.checks.find((c) => c.check === 'change').result === 'warning' && r.body.summary.inGaugeBefore === 'unread')
  r = await stk({ enabled: 0, staked: 0 }, { stake: true })
  check('staking on: built, and its note', r.status === 200 && shapeOf(r.body.transactions[0]).stake === true && r.body.summary.notes.join() === STAKING_NOTES.on)
  check('on, set on but not in the gauge: built', (await stk({ enabled: 1, staked: 0 }, { stake: true })).status === 200)
  r = await stk({}, { stake: true })
  check('on, when it is staked already: refused', r.status === 422 && /already/.test(r.body.error))
  for (const [o, what] of [[{ paused: 1 }, 'the vault paused'], [{ fail: 'paused' }, 'the pause unread'], [{ active: 0 }, 'the pool delisted'], [{ fail: 'pool' }, 'the record unread'], [{ recordOf: OTHER }, 'another pool\'s record'],
    [{ gauge: OTHER }, 'another gauge on the record'], [{ gauge: 0 }, 'no gauge on the record'], [{ fail: 'staked' }, 'the gauge unread'], [{ fail: 'enabled' }, 'the choice unread']]) {
    const seen2 = {}; r = await stk({ enabled: 0, staked: 0, ...o, seen: seen2 }, { stake: true })
    check(`on, ${what}: refused, nothing simulated`, r.status === 422 && r.body.transactions === undefined && seen2.sims.length === 0, `${r.status} ${r.body.error}`)
  }
  r = await stk({ pool: U, enabled: 0 }, { stake: true })
  check('a pool without a gauge, staking on: refused', r.status === 422 && /no gauge/.test(r.body.error) && r.body.transactions === undefined)
  {
    const seen3 = {}; r = await stk({ pool: U, enabled: 1, seen: seen3 })
    check('a pool the list shows without a gauge, staking off while the choice is on: built, with a warning, no gauge asked', r.status === 200 && shapeOf(r.body.transactions[0]).stake === false && seen3.isStaked === undefined
      && r.body.checks.find((c) => c.check === 'change').result === 'warning' && r.body.summary.inGaugeBefore === 'unread')
    check('the same with the choice unread: built', (await stk({ pool: U, fail: 'enabled' })).status === 200)
    r = await stk({ pool: U, enabled: 0 })
    check('the same with the choice off already: refused, nothing to send', r.status === 422 && /off already/.test(r.body.error))
  }
  for (const stake of [true, false]) {
    for (const [o, what, re] of [[{ fail: 'position' }, 'the position unread', /could not be read/], [{ position: position({ owner: OTHER }) }, 'another owner', /another address/],
      [{ position: position({ owner: ZERO }) }, 'a closed position', /no such/], [{ position: position({ ranges: 2 }) }, 'a plain band of two ranges', /this kind of position/]]) {
      r = await stk({ enabled: 0, staked: 0, ...o }, { stake }); check(`stake ${stake}, ${what}: refused`, r.status === 422 && re.test(r.body.error) && r.body.transactions === undefined)
    }
  }
  r = await stk({ sims: [{ outcome: 'reverted', data: '0xce3a19d2' }] })
  check('the gauge would not release it: refused by name', r.status === 422 && r.body.simulation.error === 'UnstakeFailed()' && /UnstakeFailed/.test(r.body.error))
  check('ETH short of the gas: refused', (await stk({ eth: 5n })).status === 422)
  check('position 0: 400', (await stk({}, { positionId: '0' })).status === 400)
  check('the chain unread: refused', (await stk({ status: { status: 'unread', reasons: ['x'] } })).status === 422)
}

// --- a curve and a bid-ask: the vault's own rules for their settings, and every range asked in the gauge
{
  const sp = G.tickSpacing, shape = (o) => position({ width: 10 * sp, ...o }), set = (o, body) => upd({ position: shape(o) }, { widthBps: String(20 * sp), autoCompound: false, ...body })
  let r = await set({ strategy: 1, ranges: 3, weights: [5000, 3000, 2000] })
  check('a curve\'s width changed: built, with the notes of a shape', r.status === 200 && shapeOf(r.body.transactions[0]).widthBps === 20 * sp && r.body.summary.notes.includes(SHAPE_SETTINGS_NOTES.moves) && !r.body.summary.notes.includes(SETTINGS_NOTES.moves), JSON.stringify(r.body).slice(0, 300))
  check('and a bid-ask\'s', (await set({ strategy: 2, ranges: 2, weights: [5000, 5000] })).status === 200)
  r = await set({ strategy: 1, ranges: 1 }, { autoRebalance: false })
  check('auto-rebalance off on a shape: said in its own words', r.body.summary.notes.includes(SHAPE_SETTINGS_NOTES.off) && !r.body.summary.notes.includes(DEPOSIT_NOTES.noRebalance))
  r = await set({ strategy: 1, ranges: 2, weights: [6000, 4000] }, { widthBps: String(20 * sp + 1) })
  check('a width that is not whole spacings: refused, never rounded', r.status === 422 && /whole number of the pool's tick spacings/.test(r.body.error) && r.body.transactions === undefined)
  check('auto-compound on a shape: refused', /never compounds/.test((await set({ strategy: 2, ranges: 2 }, { autoCompound: true })).body.error))
  const most = (shells) => String(Math.floor(24000 / 2 ** (shells - 1) / sp) * sp), over = (shells) => String((Math.floor(24000 / 2 ** (shells - 1) / sp) + 1) * sp)
  for (const [shells, weights] of [[2, [6000, 4000]], [3, [5000, 3000, 2000]], [4, [4000, 3000, 2000, 1000]]]) {
    check(`${shells} shells: the widest core the cap lets, and one spacing more refused`, (await set({ strategy: 1, ranges: shells, weights }, { widthBps: most(shells) })).status === 200 && /widest range/.test((await set({ strategy: 1, ranges: shells, weights }, { widthBps: over(shells) })).body.error))
    check(`${shells} shells: a range of no weight is not counted`, (await set({ strategy: 1, ranges: shells + 1, weights: [...weights, 0] }, { widthBps: most(shells) })).status === 200)
  }
  { const t = async (w, o = {}) => (await set({ strategy: 2, ranges: 2, weights: [5000, 5000] }, { widthBps: String(w * G.tickSpacing), delaySeconds: '0', autoRebalance: true, ...o })).body.summary.notes.includes(DEPOSIT_NOTES.tight)
    check('a bid-ask of one spacing with no delay: said, not for two or with auto-rebalance off', await t(1) && !(await t(2)) && !(await t(1, { autoRebalance: false }))) }
  check('a bid-ask: the cap is one side\'s', (await set({ strategy: 2, ranges: 2, weights: [5000, 5000] }, { widthBps: most(1) })).status === 200)
  const st = (staked, stake, o = {}) => stk({ position: position({ strategy: 1, ranges: 3 }), enabled: 1, staked, ...o }, { stake })
  check('every range in the gauge: staking on refused as done', /already/.test((await st([1, 1, 1], true)).body.error))
  for (const part of [[0, 1, 1], [1, 0, 1], [1, 1, 0]]) {
    r = await st(part, true); check(`only some in the gauge (${part}): staking on is built`, r.status === 200 && r.body.summary.inGaugeBefore === 'part', JSON.stringify(r.body).slice(0, 200))
    check(`and off (${part}), with the choice off`, (await st(part, false, { enabled: 0 })).status === 200)
  }
  check('none in it and the choice off: off refused', /off already/.test((await st([0, 0, 0], false, { enabled: 0 })).body.error))
  check('one of them unread: on refused, off built with a warning', (await st([1, null, 1], true)).status === 422 && (await st([0, null, 0], false, { enabled: 0 })).status === 200)
}

// --- through the handler: exact fields
{
  const call = async (h, body) => { const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, end(t) { this.text = t } }
    const text = JSON.stringify(body); await h({ method: 'POST', headers: { 'content-type': 'application/json' }, [Symbol.asyncIterator]: async function* () { yield Buffer.from(text) } }, res); return { status: res.statusCode, body: JSON.parse(res.text) } }
  const hu = buildHandler({ fields: { address: 'address', positionId: 'uint', widthBps: 'uint', delaySeconds: 'uint', autoRebalance: 'bool', autoCompound: 'bool' }, answer: async (b) => updateParametersAnswer(b, { readAndSimulate: chainOf() }) })
  const hs = buildHandler({ fields: { address: 'address', positionId: 'uint', stake: 'bool' }, answer: async (b) => stakingAnswer(b, { readAndSimulate: chainOf() }) })
  check('the settings body: 200', (await call(hu, { address: WHO, positionId: '53', ...NEW })).status === 200)
  check('a setting left out: 400 (the builder fills nothing in)', (await call(hu, { address: WHO, positionId: '53', widthBps: '1200', delaySeconds: '300', autoRebalance: true })).status === 400)
  check('a flag as a string: 400', (await call(hu, { address: WHO, positionId: '53', ...NEW, autoCompound: 'false' })).status === 400)
  check('the staking body: 200', (await call(hs, { address: WHO, positionId: '53', stake: false })).status === 200)
  check('stake as 1: 400', (await call(hs, { address: WHO, positionId: '53', stake: 1 })).status === 400)
  check('an extra field: 400', (await call(hs, { address: WHO, positionId: '53', stake: false, to: OTHER })).status === 400)
}

console.log(bad ? `${bad} of ${n} checks FAILED` : `ALL ${n} CHECKS PASSED`)
process.exit(bad ? 1 : 0)
