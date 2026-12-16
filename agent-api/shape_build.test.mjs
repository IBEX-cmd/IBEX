// The curve and bid-ask build (docs/design_agent_expert.md, section 5) against a made-up chain, in a pool whose
// quote token is token1 and in one where it is token0. No chain is read.
import { readFileSync } from 'node:fs'
import { shapeAnswer, SELECTORS as S, SHAPE_NOTES, moveGas } from './lib/shape_build.js'
import { DEPOSIT_NOTES, DEADLINE_S, TOP_UP_WEI } from './lib/deposit_build.js'
import { shapeOf, responseShape, shapeTx, approveTx, withdrawTx, SELECTORS as B } from './lib/build.js'
import { shapeRanges, shapeTakes, orderRange, centredBand, sqrtRatioAtTick, taken, CURVE_WEIGHTS } from './lib/ticks.js'
import { quoteIs0, roles } from './lib/orient.js'
import { fieldsOk } from './lib/handler.js'
import { routeOf } from './lib/price.js'
import { POOLS, TOKENS } from './lib/pools.js'
import { DIAMOND, GAS_BANK } from './lib/addresses.js'

let n = 0, bad = 0
const check = (what, ok, more = '') => { n++; if (!ok) { bad++; console.log('FAIL ', what, more) } }
const throws = (what, f) => { try { f(); check(what, false, '(no error)') } catch { check(what, true) } }
const W = (...v) => v.map((x) => BigInt.asUintN(256, BigInt(x)).toString(16).padStart(64, '0')).join('')
const OKD = (hex) => ({ success: true, data: '0x' + hex }), FAIL = { success: false, data: '0x' }
const WHO = '0x' + '5a'.repeat(20), NOW = 1_797_000_000
const sym = (a) => TOKENS[a].symbol, low = (a) => a.toLowerCase()
const Q1 = POOLS.find((p) => sym(p.token0) === 'WETH' && sym(p.token1) === 'USDG' && p.tickSpacing === 10 && p.rewardAdapter)
const Q0 = POOLS.find((p) => sym(p.token0) === 'WETH' && sym(p.token1) === 'PONS')
check('the two pools of this test, one of each kind', !!Q1 && !!Q0 && !quoteIs0(Q1) && quoteIs0(Q0))

// --- where the vault lays the ranges, worked by hand from LibShapes
{
  const r = shapeRanges('curve', -201003, -201001, 10, 3, 4)
  check('a curve of four: centred on the average, each twice the last, the weights', r.map((x) => [x.tickLower, x.tickUpper, x.weightBps].join()).join(' ') === '-201020,-200990,4000 -201030,-200970,3000 -201060,-200940,2000 -201120,-200880,1000', JSON.stringify(r))
  check('each shell holds the one inside it, for every count', [1, 2, 3, 4].every((k) => { const a = shapeRanges('curve', 0, 7, 10, 5, k); return a.length === k && a.every((x, i) => x.tickUpper - x.tickLower === 50 * 2 ** i && (i === 0 || (x.tickLower <= a[i - 1].tickLower && x.tickUpper >= a[i - 1].tickUpper))) }))
  const b = shapeRanges('bidAsk', -201003, -201021, 10, 3, 0)
  check('a bid-ask: one range under the lesser of the two ticks, one over the greater', b.map((x) => [x.tickLower, x.tickUpper, x.weightBps].join()).join(' ') === '-201060,-201030,5000 -201000,-200970,5000')
  throws('a fifth shell', () => shapeRanges('curve', 0, 0, 10, 3, 5)); throws('no shell', () => shapeRanges('curve', 0, 0, 10, 3, 0)); throws('another shape', () => shapeRanges('spot', 0, 0, 10, 3, 1))
  check('the weights add up', Object.entries(CURVE_WEIGHTS).every(([k, w]) => w.length === Number(k) && w.reduce((x, y) => x + y, 0) === 10_000))
  // the split: a share each, and the last shell offered all that the others left
  const sq = sqrtRatioAtTick(-201001), c = shapeRanges('curve', -201001, -201001, 10, 30, 3), A = 10n ** 18n, Z = 10n ** 9n, t = shapeTakes('curve', c, A, Z, sq)
  const t0 = taken(A / 2n, Z / 2n, c[0].tickLower, c[0].tickUpper, sq), t1 = taken((A * 3n) / 10n, (Z * 3n) / 10n, c[1].tickLower, c[1].tickUpper, sq)
  check('a curve\'s takes', t[0].join() === t0.join() && t[1].join() === t1.join() && t[2].join() === taken(A - t0[0] - t1[0], Z - t0[1] - t1[1], c[2].tickLower, c[2].tickUpper, sq).join())
  check('a bid-ask\'s takes: the lower range token1 alone, the upper token0 alone', (() => { const x = shapeTakes('bidAsk', b, A, Z, sqrtRatioAtTick(-201003)); return x[0][0] === 0n && x[0][1] > 0n && x[0][1] <= Z && x[1][0] > 0n && x[1][0] <= A && x[1][1] === 0n })())
}

// --- the builder and the table
const good = { poolId: Q1.poolId, shape: 'curve', amount0: 5n, amount1: 7n, widthSpacings: 20, shells: 3, delaySeconds: 900, autoRebalance: true, deadline: NOW + 600, stake: false }
{
  const t = shapeTx(good), s = shapeOf(t), ba = { ...good, shape: 'bidAsk', shells: 0, stake: true }
  check('a curve: the seventeen words', t.to === DIAMOND && t.value === '0' && t.data === B.depositShape + Q1.poolId.slice(2).toLowerCase() + W(1, 5, 7, 20, 3, 0, 900, 1, 0, 0, 0, NOW + 600, 0, 0, 0, 0))
  check('decoded', s.call === 'curve' && s.amount0 === 5n && s.amount1 === 7n && s.shells === 3 && s.delaySeconds === 900 && s.autoRebalance && !s.stake && s.widthSpacings === 20)
  check('a bid-ask: the seventeen words', shapeTx(ba).data.slice(74) === W(2, 5, 7, 20, 0, 0, 900, 1, 0, 0, 0, NOW + 600, 0, 1, 0, 0) && shapeOf(shapeTx(ba)).call === 'bidAsk' && shapeOf(shapeTx(ba)).stake)
  for (const [what, o] of [['another shape', { shape: 'limit' }], ['amount0 of 0', { amount0: 0 }], ['amount1 of 0', { amount1: 0 }], ['no width', { widthSpacings: 0 }], ['no shell on a curve', { shells: 0 }], ['five shells', { shells: 5 }], ['a shell on a bid-ask', { shape: 'bidAsk', shells: 1 }],
    ['a delay over a week', { delaySeconds: 604_801 }], ['a flag that is text', { autoRebalance: 'true' }], ['no deadline', { deadline: 0 }], ['a pool outside the list', { poolId: '0x' + '9'.repeat(64) }]]) throws(`refuses ${what}`, () => shapeTx({ ...good, ...o }))
  for (const k of [1, 2, 3, 4]) { const most = 2400 / 2 ** (k - 1); check(`${k} shells at the cap`, shapeOf(shapeTx({ ...good, shells: k, widthSpacings: most })).widthSpacings === most); throws(`${k} shells over it`, () => shapeTx({ ...good, shells: k, widthSpacings: most + 1 })) }
  const put = (i, v) => ({ ...t, data: t.data.slice(0, 10 + i * 64) + W(v) + t.data.slice(74 + i * 64) })
  for (const [what, i, v] of [['a plain band', 1, 0], ['a fourth strategy', 1, 4], ['an order\'s side', 6, 1], ['a flag of 2', 8, 2], ['auto-compound', 9, 1], ['close when filled', 10, 1], ['an expiry', 11, NOW + 7200], ['a deadline of 0', 12, 0], ['a referral address', 13, 5], ['a stop tick', 15, 5], ['a stop\'s allowance', 16, 300], ['a huge width', 4, 1n << 255n], ['huge shells', 5, 1n << 200n]])
    throws(`the table refuses ${what}`, () => shapeOf(put(i, v)))
  throws('a word more', () => shapeOf({ ...t, data: t.data + W(0) })); throws('with ETH', () => shapeOf({ ...t, value: '1' })); throws('to the gas bank', () => shapeOf({ ...t, to: GAS_BANK }))
  for (const x of [t, shapeTx(ba)]) {
    check('approvals of exactly its two amounts before it', responseShape([approveTx(Q1.token0, 5n), approveTx(Q1.token1, 7n), x], WHO).length === 3)
    throws('an approval of more', () => responseShape([approveTx(Q1.token0, 6n), x], WHO)); throws('the amounts turned', () => responseShape([approveTx(Q1.token0, 7n), x], WHO)); throws('a third token', () => responseShape([approveTx(Q0.token1, 5n), x], WHO)); throws('two actions', () => responseShape([x, withdrawTx(5)], WHO))
  }
}
{
  const F = { shape: 'shape' }, T = { shells: 'uint' }
  check('the request\'s own fields', fieldsOk(F, { shape: 'curve', shells: '3' }, T) && fieldsOk(F, { shape: 'bidAsk' }, T) && !fieldsOk(F, { shape: 'Curve' }, T) && !fieldsOk(F, { shape: 'limit' }, T) && !fieldsOk(F, { shape: 'curve', shells: 3.5 }, T) && !fieldsOk(F, { shape: 'curve', stopTick: 5 }, T))
}

// --- the answer, in both kinds of pool
// one set of prices for every pool of a dollar route: a token's tick against USDG
const level = (a) => ({ USDG: 0, WETH: -201000, PONS: -295000 })[sym(a)] ?? (() => { throw new Error('no price for ' + sym(a)) })()
const midOf = (p) => (quoteIs0(p) ? 94000 : -201000)
const chainOf = (pool, o = {}) => async (stages, simsOf) => {
  if (o.down) return { status: 'unread', reasons: ['x'] }
  const mid = midOf(pool), v = { paused: 0, entry: 100, exit: 100, active: 1, tank: 10n ** 16n, minTank: 10n ** 15n, eth: 10n ** 18n, balance: [10n ** 30n, 10n ** 30n], allowance: [10n ** 30n, 10n ** 30n], spot: mid, avg: mid, call: { outcome: 'ok' }, ...o }
  const g = (k, hex) => ((v.fail ?? []).includes(k) ? FAIL : OKD(hex)), side = (c) => (c.to === pool.token0 ? 0 : c.to === pool.token1 ? 1 : (() => { throw new Error('the wrong token') })())
  let own = 0
  const answer = (c) => {
    const s = c.data.slice(0, 10)
    switch (s) {
      case S.paused: return g('paused', W(v.paused)); case S.entryFeeBps: return g('entry', W(v.entry)); case S.exitFeeBps: return g('exit', W(v.exit))
      case S.approvedPools: return g('listed', W(v.recordOf ?? pool.pool, pool.token0, pool.token1, 0, pool.tickSpacing, v.active, pool.positionAdapter, 0))
      case S.tank: return g('tank', W(v.tank)); case S.minTank: return g('minTank', W(v.minTank)); case S.getEthBalance: return g('eth', W(v.eth))
      case S.balanceOf: return g('balance', W(v.balance[side(c)])); case S.allowance: return g('allowance', W(v.allowance[side(c)]))
      case S.twapInterval: return g('interval', W(v.interval ?? 300)); case S.observe: return g('observe', W(64, 160, 2, 0, BigInt(v.avg) * 300n, 2, 0, 0))
      case S.slot0: if (own++ === 0) return g('slot0', W(sqrtRatioAtTick(v.spot), v.spot, 0, 0, 0, 0, 0)); break
      case '0x1a686502': break
      default: throw new Error('a call this test does not know: ' + s)
    }
    // the dollar routes, at the test's own prices
    if ((v.fail ?? []).includes('usd')) return FAIL
    const p = POOLS.find((x) => low(x.pool) === low(c.to)), t = level(p.token0) - level(p.token1)
    return s === '0x1a686502' ? OKD(W(10n ** 18n)) : OKD(W(sqrtRatioAtTick(t), t, 0, 0, 0, 0, 0))
  }
  const out = []
  for (const stage of stages) out.push(stage(out).map(answer))
  const asked = simsOf(out, { blockTime: NOW })
  if (o.seen) o.seen.asked = asked
  return { status: 'ok', block: 5, blockTime: NOW, source: 'test', baseFeeWei: v.baseFee === undefined ? 10n ** 7n : v.baseFee, stages: out, sims: asked.map((a) => (a.kind === 'call' ? v.call : v.gas ?? { outcome: 'ok', gas: 4_000_000n })) }
}
// about 1 WETH and its worth of the other token at the test's prices
const amounts = (p) => { const a0 = 10n ** 18n, sq = sqrtRatioAtTick(midOf(p)); return { amount0: a0.toString(), amount1: ((a0 * sq * sq) >> 192n).toString() } }
const ask = (pool, o = {}, chain = {}) => { const b = { address: WHO, poolId: pool.poolId, shape: 'curve', ...amounts(pool), widthBps: String(20 * pool.tickSpacing), shells: '3', delaySeconds: '900', autoRebalance: true, stake: false, ...o }; if (b.shells === null) delete b.shells; return shapeAnswer(b, { readAndSimulate: chainOf(pool, chain) }) }
const BA = { shape: 'bidAsk', shells: null }, of = (r, c) => r.body.checks?.find((x) => x.check === c)
const refused = (r, name) => r.status === 422 && r.body.transactions === undefined && of(r, name)?.result === 'refused'
for (const pool of [Q1, Q0]) {
  const inv = quoteIs0(pool), mid = midOf(pool), sp = pool.tickSpacing, k = inv ? 'quote token0' : 'quote token1'
  for (const shells of [1, 2, 3, 4]) {
    const w = shells === 4 ? 5 : 20, r = await ask(pool, { shells: String(shells), widthBps: String(w * sp) }), s = r.status === 200 ? shapeOf(r.body.transactions[0]) : {}, u = r.body.summary
    check(`${k}: a curve of ${shells} is built`, r.status === 200 && r.body.simulation.status === 'ok' && r.body.transactions.length === 1 && s.call === 'curve' && s.shells === shells && s.widthSpacings === w && s.deadline === BigInt(NOW + DEADLINE_S), JSON.stringify(r.body).slice(0, 400))
    const want = shapeRanges('curve', mid, mid, sp, w, shells)
    check(`${k}: its ranges are the vault's, inner one first, named`, u.ranges.length === shells && u.ranges.every((x, i) => x.tickLower === want[i].tickLower && x.tickUpper === want[i].tickUpper && x.weightBps === want[i].weightBps && x.part === (i === 0 ? 'core' : `shell ${i + 1}`)))
    check(`${k}: each range's prices rise, in the shown price, and hold the live one in the core`, u.ranges.every((x) => Number(x.from.quotePerBase) < Number(x.to.quotePerBase)) && Number(u.ranges[0].from.quotePerBase) <= Number(u.live.quotePerBase) && Number(u.live.quotePerBase) <= Number(u.ranges[0].to.quotePerBase))
    const net = (x) => BigInt(x) - BigInt(x) / 100n, a = amounts(pool), tk = shapeTakes('curve', want, net(a.amount0), net(a.amount1), sqrtRatioAtTick(mid))
    check(`${k}: what they take, net of the entry fee`, u.ranges.every((x, i) => x.takes0 === tk[i][0].toString() && x.takes1 === tk[i][1].toString()) && BigInt(u.takes0) === tk.reduce((x, y) => x + y[0], 0n) && BigInt(u.takes1) === tk.reduce((x, y) => x + y[1], 0n) && BigInt(u.takes0) <= net(a.amount0) && BigInt(u.takes1) <= net(a.amount1))
    check(`${k}: a move's cost, by the number of ranges`, u.move.gas === moveGas(shells) && u.move.costWei === String(BigInt(moveGas(shells) + 60_000) * 10n ** 7n) && u.move.percentOfPosition > 0 && of(r, 'moveCost').result === 'ok')
  }
  let r = await ask(pool, BA), u = r.body.summary, s = shapeOf(r.body.transactions?.[0] ?? {})
  check(`${k}: a bid-ask is built`, r.status === 200 && s.call === 'bidAsk' && s.shells === 0 && u.shells === null && u.ranges.length === 2, JSON.stringify(r.body).slice(0, 300))
  const bid = u.ranges.find((x) => x.part === 'bid'), askR = u.ranges.find((x) => x.part === 'ask'), q = inv ? 'takes0' : 'takes1', b = inv ? 'takes1' : 'takes0'
  check(`${k}: the bid is below the price and holds the quote token, the ask above it and holds the base token`, Number(bid.to.quotePerBase) <= Number(u.live.quotePerBase) * 1.00001 && Number(askR.from.quotePerBase) >= Number(u.live.quotePerBase) * 0.99999 && BigInt(bid[q]) > 0n && bid[b] === '0' && BigInt(askR[b]) > 0n && askR[q] === '0' && u.quoteToken.address === roles(pool).quote)
  const gap = Math.min(5 * sp, 400)
  for (const [spot, avg] of [[mid, mid + gap], [mid + gap, mid]]) { r = await ask(pool, BA, { spot, avg }); check(`${k}: live ${spot - mid}, average ${avg - mid}: beside both`, r.status === 200 && r.body.summary.ranges.map((x) => [x.tickLower, x.tickUpper].join()).join(' ') === [orderRange(Math.min(spot, avg), sp, 20, false), orderRange(Math.max(spot, avg), sp, 20, true)].map((x) => x.join()).join(' '), JSON.stringify(r.body).slice(0, 300)) }
  // the vault's two gates on the price
  const lim = Math.min(10 * sp, 1000)
  check(`${k}: the limit to the average, at it and past it`, (await ask(pool, { ...BA }, { avg: mid + lim })).status === 200 && refused(await ask(pool, BA, { avg: mid + lim + 1 }), 'averagePrice') && refused(await ask(pool, BA, { avg: mid - lim - 1 }), 'averagePrice'))
  const core = centredBand(mid, sp, 3 * sp)
  check(`${k}: a curve with the price at its core's edges`, (await ask(pool, { widthBps: String(3 * sp), shells: '1' }, { avg: mid, spot: core[0] })).status === 200 && refused(await ask(pool, { widthBps: String(3 * sp), shells: '1' }, { avg: mid, spot: core[0] - 1 }), 'core') && refused(await ask(pool, { widthBps: String(3 * sp), shells: '1' }, { avg: mid, spot: core[1] }), 'core'))
  check(`${k}: a bid-ask has no core to be outside of`, of(await ask(pool, BA), 'core') === undefined)
  for (const [what, c, name] of [['paused', { paused: 1 }, 'paused'], ['the pause unread', { fail: ['paused'] }, 'paused'], ['delisted', { active: 0 }, 'listed'], ['another record', { recordOf: WHO }, 'listed'], ['the entry fee unread', { fail: ['entry'] }, 'fees'], ['the exit fee unread', { fail: ['exit'] }, 'fees'], ['a fee over 1%', { entry: 101 }, 'fees'],
    ['a short balance of token0', { balance: [1n, 10n ** 30n] }, 'balance'], ['of token1', { balance: [10n ** 30n, 1n] }, 'balance'], ['a balance unread', { fail: ['balance'] }, 'balance'], ['an allowance unread', { fail: ['allowance'] }, 'allowance'], ['the price unread', { fail: ['slot0'] }, 'averagePrice'], ['the average unread', { fail: ['observe'] }, 'averagePrice'], ['another interval', { interval: 600 }, 'averagePrice'],
    ['the dollars unread', { fail: ['usd'] }, 'minimum'], ['the tank unread', { fail: ['tank'] }, 'gasTank'], ['the tank\'s floor unread', { fail: ['minTank'] }, 'gasTank'], ['the ETH unread', { fail: ['eth'] }, 'gas'], ['short of ETH', { eth: 5n }, 'gas'], ['no base fee', { baseFee: null }, 'gas'], ['the estimate unread', { gas: { outcome: 'unread' } }, 'gas']])
    for (const o of [{}, BA]) { const x = await ask(pool, o, c); check(`${k}: ${o.shape ?? 'curve'}, ${what}: refused, nothing to send`, refused(x, name), JSON.stringify(x.body).slice(0, 250)) }
  // approvals: one for each token that lacks it, exact, and no simulation yet
  const a = amounts(pool)
  r = await ask(pool, {}, { allowance: [0n, 0n] })
  check(`${k}: two approvals, then the curve, not simulated`, r.status === 200 && r.body.transactions.map((t) => shapeOf(t).call).join() === 'approve,approve,curve' && shapeOf(r.body.transactions[0]).amount === BigInt(a.amount0) && shapeOf(r.body.transactions[1]).amount === BigInt(a.amount1) && r.body.simulation.status === 'unread')
  check(`${k}: one approval when one is enough already`, (await ask(pool, BA, { allowance: [10n ** 30n, 0n] })).body.transactions.map((t) => shapeOf(t).call).join() === 'approve,bidAsk')
  for (const c of [{ avg: mid + lim + 1 }, { paused: 1 }]) check(`${k}: no approval is handed out for a shape the vault would refuse`, (await ask(pool, {}, { allowance: [0n, 0n], ...c })).body.transactions === undefined)
  // an amount so small one range takes nothing, a small position, the widest range
  check(`${k}: under 25 dollars: refused`, refused(await ask(pool, { amount0: (BigInt(a.amount0) / 1000n).toString(), amount1: (BigInt(a.amount1) / 1000n).toString() }), 'minimum'))
  { const x = await ask(pool, { amount1: '1000' }); check(`${k}: the floor counts what is taken, not what is offered`, refused(x, 'minimum') && of(x, 'balance').result === 'ok', JSON.stringify(x.body.checks)) }
  { const t = shapeTakes('bidAsk', shapeRanges('bidAsk', mid, mid, sp, 2000 / sp | 0 || 1, 0), BigInt(a.amount0), 0n, sqrtRatioAtTick(mid)); check(`${k}: a range offered nothing takes nothing`, t[0].join() === '0,0') }
  { const x = await ask(pool, { ...BA, amount0: '1', widthBps: String(sp) }); check(`${k}: a range that would take nothing: refused before any approval`, refused(x, 'takes')) }
}
{
  let r = await ask(Q1, { amount0: '0' }); check('an amount of 0: refused', r.status === 422 && /both tokens/.test(r.body.error))
  check('a curve with no shells, five shells, and a bid-ask with shells: refused', /needs `shells`/.test((await ask(Q1, { shells: null })).body.error) && (await ask(Q1, { shells: '5' })).status === 422 && (await ask(Q1, { shells: '0' })).status === 422 && /curve only/.test((await ask(Q1, { shape: 'bidAsk', shells: '1' })).body.error))
  check('a width out of range, a delay over a week, a pool outside the list: refused', (await ask(Q1, { widthBps: '0' })).status === 422 && (await ask(Q1, { widthBps: '24001' })).status === 422 && (await ask(Q1, { delaySeconds: '604801' })).status === 422 && (await ask(Q1, { poolId: '0x' + '9'.repeat(64) })).status === 422)
  check('the widest range at the cap: built', (await ask(Q1, { widthBps: '6000', shells: '3' })).status === 200)
  check('over the cap: refused before the chain is read', /widest range would be 24040/.test((await ask(Q1, { widthBps: '6010', shells: '3' }, { down: true })).body.error))
  check('the width is rounded as on the site', (await ask(Q1, { widthBps: '204' })).body.summary.widthBps === 200 && (await ask(Q1, { widthBps: '205' })).body.summary.widthBps === 210 && shapeOf((await ask(Q1, { widthBps: '1', shells: '1' })).body.transactions[0]).widthSpacings === 1)
  check('the chain unread: refused', (await ask(Q1, {}, { down: true })).status === 422)
  // the words of the transaction and the figures beside it, each with a value of its own
  r = await ask(Q1, { delaySeconds: '77', stake: true, autoRebalance: false }); let t = shapeOf(r.body.transactions[0])
  check('the delay, staking and auto-rebalance as asked', t.delaySeconds === 77 && t.stake === true && t.autoRebalance === false && r.body.summary.delaySeconds === 77 && r.body.summary.stake === true && r.body.summary.autoRebalance === false)
  t = shapeOf((await ask(Q1, { delaySeconds: '0' })).body.transactions[0]); check('and the other way', t.delaySeconds === 0 && t.stake === false && t.autoRebalance === true)
  r = await ask(Q1, {}, { spot: -201000, avg: -201030 }); check('the live price and the average are each their own', r.body.summary.live.tick === -201000 && r.body.summary.average.tick === -201030)
  const am = amounts(Q1), x0 = BigInt(am.amount0), x1 = BigInt(am.amount1)
  check('the most each entry fee can be', r.body.summary.entryFeeMax0 === (x0 / 100n).toString() && r.body.summary.entryFeeMax1 === (x1 / 100n).toString() && x0 !== x1)
  check('an allowance of exactly the amount needs no approval, one unit less does', (await ask(Q1, {}, { allowance: [x0, x1] })).body.transactions.length === 1 && (await ask(Q1, {}, { allowance: [x0, x1 - 1n] })).body.transactions.length === 2 && (await ask(Q1, {}, { allowance: [x0 - 1n, x1] })).body.transactions.length === 2)
  // a bid-ask takes everything but the fee: 25.10 dollars offered puts 24.85 into the ranges, and the fee counts
  const worth = (cents) => { const usdg = BigInt(cents) * 5_000n, sq = sqrtRatioAtTick(-201000); return { ...BA, amount1: usdg.toString(), amount0: ((usdg << 192n) / (sq * sq)).toString() } }
  check('the 25 dollars count the fee: 25.10 offered is built, 24.90 is not', (await ask(Q1, worth(2510))).status === 200 && refused(await ask(Q1, worth(2490)), 'minimum'))
  // the tank
  r = await ask(Q1, {}, { tank: 5n }); check('a tank under the minimum: refused with the top-up alone', r.status === 422 && r.body.transactions.length === 1 && shapeOf(r.body.transactions[0]).call === 'topUp' && shapeOf(r.body.transactions[0]).value === TOP_UP_WEI && shapeOf(r.body.transactions[0]).owner === WHO)
  check('a tank under 0.01 ETH: a warning, still built', of(await ask(Q1, {}, { tank: 10n ** 16n - 1n }), 'gasTank').result === 'warning' && (await ask(Q1, {}, { tank: 10n ** 16n - 1n })).status === 200 && of(await ask(Q1), 'gasTank').result === 'ok')
  // the cost of a move: 4,210,000 gas at 1 gwei is 0.00421 WETH, over 1% of a tenth of a WETH each side
  const part = { amount0: '50000000000000000', amount1: (BigInt(amounts(Q1).amount1) / 20n).toString() }
  r = await ask(Q1, part, { baseFee: 10n ** 9n }); const pct = r.body.summary.move.percentOfPosition
  check('a move over 1% of the position: a warning with the figure', r.status === 200 && of(r, 'moveCost').result === 'warning' && of(r, 'moveCost').detail.includes(`${pct.toFixed(1)}%`) && pct > 4 && pct < 6, JSON.stringify(of(r, 'moveCost')))
  check('the charged price stops at 1 gwei', (await ask(Q1, part, { baseFee: 10n ** 10n })).body.summary.move.costWei === r.body.summary.move.costWei)
  check('with auto-rebalance off there is no move to price', (await ask(Q1, { autoRebalance: false }, { baseFee: 10n ** 9n })).body.summary.move === null && of(await ask(Q1, { autoRebalance: false }), 'moveCost') === undefined)
  // the simulation
  r = await ask(Q1, {}, { call: { outcome: 'reverted', data: '0xb42df87a' } }); check('a shape the vault would refuse: refused, nothing to send', r.status === 422 && r.body.transactions === undefined && r.body.simulation.status === 'reverted')
  check('the simulation unread: built, and said', (await ask(Q1, {}, { call: { outcome: 'unread' } })).body.simulation.status === 'unread')
  const seen = {}; await ask(Q1, {}, { seen }); check('simulated and estimated from the caller, to the vault', seen.asked.map((x) => x.kind).join() === 'call,estimate' && seen.asked.every((x) => x.from === WHO && x.to === DIAMOND))
  // the notes
  const notes = async (o) => (await ask(Q1, o)).body.summary.notes
  let x = await notes({}); check('a curve\'s notes', [SHAPE_NOTES.curve, SHAPE_NOTES.place, SHAPE_NOTES.never, SHAPE_NOTES.curveMoves, SHAPE_NOTES.moveCost, DEPOSIT_NOTES.noStake, DEPOSIT_NOTES.keeper].every((t) => x.includes(t)) && !x.includes(SHAPE_NOTES.bidAsk) && !x.includes(SHAPE_NOTES.bidAskMoves))
  x = await notes({ ...BA, stake: true }); check('a bid-ask\'s', [SHAPE_NOTES.bidAsk, SHAPE_NOTES.bidAskMoves, DEPOSIT_NOTES.staking, DEPOSIT_NOTES.afterStake].every((t) => x.includes(t)) && !x.includes(SHAPE_NOTES.curveMoves) && !x.includes(DEPOSIT_NOTES.noStake))
  x = await notes({ autoRebalance: false }); check('auto-rebalance off', x.includes(SHAPE_NOTES.off) && !x.includes(SHAPE_NOTES.moveCost) && !x.includes(DEPOSIT_NOTES.keeper))
  check('a core of one spacing and no delay', (await notes({ widthBps: '10', delaySeconds: '0' })).includes(DEPOSIT_NOTES.tight) && !(await notes({ widthBps: '20', delaySeconds: '0' })).includes(DEPOSIT_NOTES.tight))
  check('a bid-ask of one spacing and no delay too, and not with a delay or with auto-rebalance off', (await notes({ ...BA, widthBps: '10', delaySeconds: '0' })).includes(DEPOSIT_NOTES.tight) && !(await notes({ ...BA, widthBps: '20', delaySeconds: '0' })).includes(DEPOSIT_NOTES.tight) && !(await notes({ ...BA, widthBps: '10', delaySeconds: '60' })).includes(DEPOSIT_NOTES.tight) && !(await notes({ ...BA, widthBps: '10', delaySeconds: '0', autoRebalance: false })).includes(DEPOSIT_NOTES.tight))
  check('the endpoint names the fields the answer reads', (() => { const t = readFileSync(new URL('./api/v1/build/shape.js', import.meta.url), 'utf8'); return t.includes("shape: 'shape'") && t.includes("together: { shells: 'uint' }") && !t.includes('autoCompound') })())
  check('every pool with a dollar route takes both shapes\' arithmetic', POOLS.filter((p) => routeOf(p.token0) && routeOf(p.token1)).every((p) => shapeRanges('curve', 1234, 1230, p.tickSpacing, 1, 1).length === 1 && shapeRanges('bidAsk', 1234, 1230, p.tickSpacing, 1, 0).length === 2))
}
console.log(bad ? `${bad} of ${n} checks FAILED` : `ALL ${n} CHECKS PASSED`)
process.exit(bad ? 1 : 0)
