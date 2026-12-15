// The limit order build (docs/design_agent_expert.md, sections 5 and 6) against a made-up chain, in a pool whose
// quote token is token1 and in one where it is token0: a sell holds token0 in the first and token1 in the second.
// No chain is read.
import { limitOrderAnswer, SELECTORS as S, ORDER_NOTES, MAX_EXPIRY_S } from './lib/limit_build.js'
import { SELECTORS as DS, STOP_NOTES, saleRoom } from './lib/stop_build.js'
import { DEPOSIT_NOTES, DEADLINE_S, TOP_UP_WEI } from './lib/deposit_build.js'
import { shapeOf, responseShape, limitOrderTx, approveTx, withdrawTx, SELECTORS as B } from './lib/build.js'
import { harvestAnswer, claimAnswer, SELECTORS as ES } from './lib/earnings_build.js'
import { stakingAnswer, updateParametersAnswer, SELECTORS as SS } from './lib/settings_build.js'
import { orderRange, sqrtRatioAtTick, averageTick } from './lib/ticks.js'
import { quoteIs0, roles } from './lib/orient.js'
import { fieldsOk } from './lib/handler.js'
import { routeOf, routeCalls } from './lib/price.js'
import { POOLS, TOKENS } from './lib/pools.js'
import { DIAMOND, GAS_BANK, POSITION_MANAGERS } from './lib/addresses.js'

let n = 0, bad = 0
const check = (what, ok, more = '') => { n++; if (!ok) { bad++; console.log('FAIL ', what, more) } }
const throws = (what, f) => { try { f(); check(what, false, '(no error)') } catch { check(what, true) } }
const W = (...v) => v.map((x) => BigInt.asUintN(256, BigInt(x)).toString(16).padStart(64, '0')).join('')
const OKD = (hex) => ({ success: true, data: '0x' + hex }), FAIL = { success: false, data: '0x' }
const WHO = '0x' + '5a'.repeat(20), ZERO = '0x' + '0'.repeat(40), ZAP = '0x' + '33'.repeat(20), NOW = 1_797_000_000
const sym = (a) => TOKENS[a].symbol, low = (a) => a.toLowerCase()
const Q1 = POOLS.find((p) => sym(p.token0) === 'WETH' && sym(p.token1) === 'USDG' && p.tickSpacing === 10 && p.rewardAdapter)
const Q0 = POOLS.find((p) => sym(p.token0) === 'WETH' && sym(p.token1) === 'PONS')
check('the two pools of this test, one of each kind', !!Q1 && !!Q0 && !quoteIs0(Q1) && quoteIs0(Q0))

// --- where the vault lays an order (LibShapes.limit)
check('over the price: the next spacing on, whole spacings', orderRange(-201003, 10, 3, true).join() === '-201000,-200970' && orderRange(-201000, 10, 3, true).join() === '-200990,-200960')
check('under the price: up to the spacing that holds it', orderRange(-201003, 10, 3, false).join() === '-201040,-201010' && orderRange(-201000, 10, 3, false).join() === '-201030,-201000')
check('held inside the last usable tick', orderRange(887250, 10, 5, true).join() === '887260,887270'); throws('no place past it', () => orderRange(887265, 10, 5, true))

// --- the builder and the table
const good = { poolId: Q1.poolId, token: Q1.token0, amount: 5n, widthSpacings: 20, closeOnFill: true, expiry: NOW + 7200, deadline: NOW + 600, stake: false, stopTick: -203000, stopSlippageBps: 300 }
{
  const t = limitOrderTx(good), s = shapeOf(t)
  check('a sell of token0: the seventeen words', t.to === DIAMOND && t.value === '0' && t.data === B.depositShape + Q1.poolId.slice(2).toLowerCase() + W(3, 5, 0, 20, 0, 1, 0, 0, 0, 1, NOW + 7200, NOW + 600, 0, 0, -203000, 300))
  check('decoded', s.call === 'limitOrder' && s.token === low(Q1.token0) && s.amount === 5n && s.closeOnFill && !s.stake && s.stop.tick === -203000 && s.stop.slippageBps === 300)
  const b = limitOrderTx({ ...good, token: Q1.token1, stopTick: 0, stopSlippageBps: 0 })
  check('the other token: the vault\'s buy, no stop', b.data.slice(10 + 64) === W(3, 0, 5, 20, 0, 0, 0, 0, 0, 1, NOW + 7200, NOW + 600, 0, 0, 0, 0) && shapeOf(b).stop === null)
  for (const [what, o] of [['another token', { token: Q0.token1 }], ['amount 0', { amount: 0 }], ['no width', { widthSpacings: 0 }], ['a width past the cap', { widthSpacings: 2401 }], ['an expiry at the deadline', { expiry: NOW + 600 }], ['an expiry two years on', { expiry: NOW + 63_072_000 }],
    ['a flag that is text', { closeOnFill: 'true' }], ['an allowance under the vault\'s', { stopSlippageBps: 9 }], ['a tick with no allowance', { stopSlippageBps: 0 }], ['a tick out of range', { stopTick: 887273 }], ['a stop on an order that buys', { token: Q1.token1 }], ['a pool outside the list', { poolId: '0x' + '9'.repeat(64) }]])
    throws(`refuses ${what}`, () => limitOrderTx({ ...good, ...o }))
  const put = (i, v) => ({ ...t, data: t.data.slice(0, 10 + i * 64) + W(v) + t.data.slice(74 + i * 64) })
  for (const [what, i, v] of [['a curve', 1, 1], ['a bid-ask', 1, 2], ['a plain band', 1, 0], ['both amounts', 3, 5], ['shells', 5, 1], ['the side turned', 6, 0], ['a side of 2', 6, 2], ['a delay', 7, 1], ['auto-rebalance', 8, 1], ['auto-compound', 9, 1], ['a deadline of 0', 12, 0], ['a referral address', 13, 5], ['a stop tick not sign-extended', 15, (1n << 24n) - 5n]])
    throws(`the table refuses ${what}`, () => shapeOf(put(i, v)))
  check('the table\'s own word changes are read', shapeOf(put(14, 1)).stake === true)
  throws('a word more', () => shapeOf({ ...t, data: t.data + W(0) })); throws('with ETH', () => shapeOf({ ...t, value: '1' })); throws('to the gas bank', () => shapeOf({ ...t, to: GAS_BANK }))
  check('an approval of exactly its amount before it', responseShape([approveTx(Q1.token0, 5n), t], WHO).length === 2)
  throws('an approval of more', () => responseShape([approveTx(Q1.token0, 6n), t], WHO)); throws('of the other token', () => responseShape([approveTx(Q1.token1, 5n), t], WHO)); throws('two actions', () => responseShape([t, withdrawTx(5)], WHO))
  throws('a stop on an order that buys, quote token0', () => limitOrderTx({ ...good, poolId: Q0.poolId, token: Q0.token0 }))
  check('a stop on an order that sells, quote token0', shapeOf(limitOrderTx({ ...good, poolId: Q0.poolId, token: Q0.token1, widthSpacings: 2, stopTick: 96000 })).stop.tick === 96000)
}
// --- the request's fields
{
  const F = { side: 'side', amount: 'uint' }, T = { stopTick: 'int', stopSlippageBps: 'uint' }, ok = { side: 'sell', amount: '5' }
  check('both stop fields or neither', fieldsOk(F, ok, T) && fieldsOk(F, { ...ok, stopTick: -5, stopSlippageBps: 300 }, T) && !fieldsOk(F, { ...ok, stopTick: -5 }, T) && !fieldsOk(F, { ...ok, stopSlippageBps: 300 }, T) && !fieldsOk(F, { ...ok, x: 1 }, T) && !fieldsOk(F, { ...ok, side: 'Sell' }, T))
}

// --- the answer, in both kinds of pool. Distances are in SHOWN ticks: `at(below)` is the pool's own tick.
const observe = (avg) => W(64, 160, 2, 0, BigInt(avg) * 300n, 2, 0, 0)
const chainOf = (pool, held, o = {}) => async (stages, simsOf) => {
  if (o.down) return { status: 'unread', reasons: ['x'] }
  const mid = quoteIs0(pool) ? 94000 : -201000, r = routeCalls(routeOf(held))
  const v = { paused: 0, entry: 100, exit: 100, active: 1, tank: 10n ** 16n, minTank: 10n ** 15n, eth: 10n ** 18n, balance: 10n ** 30n, allowance: 10n ** 30n, spot: mid, avg: mid, zap: ZAP, router: ZAP, fee: 500, liq: 10n ** 22n, call: { outcome: 'ok' }, ...o }
  const g = (k, hex) => ((v.fail ?? []).includes(k) ? FAIL : OKD(hex)), out = []
  const answer = (c) => {
    const s = c.data.slice(0, 10)
    switch (s) {
      case S.paused: return g('paused', W(v.paused)); case S.entryFeeBps: return g('entry', W(v.entry)); case S.exitFeeBps: return g('exit', W(v.exit))
      case S.approvedPools: return g('listed', W(pool.pool, pool.token0, pool.token1, 0, pool.tickSpacing, v.active, pool.positionAdapter, 0))
      case S.tank: return g('tank', W(v.tank)); case S.minTank: return g('minTank', W(v.minTank)); case S.getEthBalance: return g('eth', W(v.eth))
      case S.balanceOf: if (c.to !== held) throw new Error('the wrong token'); return g('balance', W(v.balance))
      case S.allowance: if (c.to !== held) throw new Error('the wrong token'); return g('allowance', W(v.allowance))
      case S.twapInterval: return g('interval', W(v.interval ?? 300)); case S.observe: return g('observe', observe(v.avg))
      case S.stopConfig: return g('zap', W(v.zap)); case S.zapRoute: return g('route', W(v.router, 1)); case S.fee: return g('fee', W(v.fee)); case S.liquidity: return g('liquidity', W(v.liq))
      case S.slot0: return g('slot0', W(sqrtRatioAtTick(v.spot), v.spot, 0, 0, 0, 0, 0))
      case DS.tickBitmap: return g('bitmap', W(0)); case DS.ticks: return g('ticks', W(0, 0, 0, 0, 0, 0, 0, 1))
      default: throw new Error('a call this test does not know: ' + s)
    }
  }
  for (const stage of stages) {
    const calls = stage(out)
    // the dollar route's calls are the last of the first stage: answered with the test's own price
    const from = out.length === 0 ? calls.length - r.length : calls.length
    out.push(calls.map((c, i) => (i >= from ? (v.fail ?? []).includes('usd') ? FAIL : routeAnswer(c) : answer(c))))
  }
  const asked = simsOf(out, { blockTime: NOW })
  return { status: 'ok', block: 5, blockTime: NOW, source: 'test', baseFeeWei: v.baseFee === undefined ? 10n ** 7n : v.baseFee, stages: out, sims: asked.map((a) => (a.kind === 'call' ? v.call : v.gas ?? { outcome: 'ok', gas: 1_500_000n })) }
}
const routeAnswer = (c) => {
  const p = POOLS.find((x) => low(x.pool) === low(c.to))
  const t = p && sym(p.token0) === 'WETH' && sym(p.token1) === 'USDG' ? -201000 : p && quoteIs0(p) ? 94000 : 0
  return c.data === S.liquidity ? OKD(W(10n ** 18n)) : OKD(W(sqrtRatioAtTick(t), t, 0, 0, 0, 0, 0))
}
const BIG = { WETH: 10n ** 17n, USDG: 200n * 10n ** 6n, PONS: 10n ** 22n }
const ask = (pool, o = {}, chain = {}) => {
  const side = o.side ?? 'sell', held = roles(pool)[side === 'sell' ? 'base' : 'quote']
  return limitOrderAnswer({ address: WHO, poolId: pool.poolId, side, amount: BIG[sym(held)].toString(), widthBps: '200', closeOnFill: true, expirySeconds: '0', stake: false, ...o }, { readAndSimulate: chainOf(pool, held, chain) })
}
const of = (r, c) => r.body.checks.find((x) => x.check === c)
for (const pool of [Q1, Q0]) {
  const inv = quoteIs0(pool), mid = inv ? 94000 : -201000, sp = pool.tickSpacing, k = inv ? 'quote token0' : 'quote token1', at = (below) => (inv ? mid + below : mid - below), { base, quote } = roles(pool)
  let r = await ask(pool)
  const w = Math.max(1, Math.round(200 / sp))
  check(`${k}: a sell is built`, r.status === 200 && r.body.simulation.status === 'ok' && r.body.transactions.length === 1, JSON.stringify(r.body).slice(0, 400))
  let s = shapeOf(r.body.transactions[0]), o = r.body.summary.order
  check(`${k}: a sell holds the base token, over the price in the shown price`, s.token === low(base) && r.body.summary.holds.address === base && r.body.summary.becomes.address === quote && Number(o.startsAt.quotePerBase) >= Number(r.body.summary.live.quotePerBase) && Number(o.filledAt.quotePerBase) > Number(o.startsAt.quotePerBase))
  check(`${k}: the range is the vault's own`, [o.tickLower, o.tickUpper].join() === orderRange(mid, sp, w, !inv).join() && s.widthSpacings === w && o.widthBps === w * sp)
  check(`${k}: never moved, settled when filled, no expiry, no stop, the deadline`, s.closeOnFill && s.expiry === 0n && s.stop === null && s.deadline === BigInt(NOW + DEADLINE_S) && r.body.summary.expiry === null && r.body.summary.stop === null)
  check(`${k}: what it holds filled is worth its price`, (() => { const q = Number(o.holdsWhenFilled) / 10 ** TOKENS[quote].decimals, b = Number(o.holdsAtStart) / 10 ** TOKENS[base].decimals, p = q / b; return p > Number(o.startsAt.quotePerBase) * 0.999 && p < Number(o.filledAt.quotePerBase) * 1.001 && b > 0.98 * Number(BIG[sym(base)]) / 10 ** TOKENS[base].decimals && b <= 0.9901 * Number(BIG[sym(base)]) / 10 ** TOKENS[base].decimals })(), JSON.stringify(o))
  r = await ask(pool, { side: 'buy' }); s = shapeOf(r.body.transactions[0]); o = r.body.summary.order
  check(`${k}: a buy holds the quote token, under the price in the shown price`, r.status === 200 && s.token === low(quote) && Number(o.startsAt.quotePerBase) <= Number(r.body.summary.live.quotePerBase) && Number(o.filledAt.quotePerBase) < Number(o.startsAt.quotePerBase) && [o.tickLower, o.tickUpper].join() === orderRange(mid, sp, w, inv).join())
  check(`${k}: the notes of each side`, r.body.summary.notes.includes(ORDER_NOTES.buy) && !r.body.summary.notes.includes(ORDER_NOTES.sell) && (await ask(pool)).body.summary.notes.includes(ORDER_NOTES.sell))
  // the more careful of the live price and the average, as the vault
  const gap = Math.min(5 * sp, 400)
  for (const side of ['sell', 'buy']) for (const [spot, avg] of [[mid, mid + gap], [mid + gap, mid], [mid, mid - gap]]) {
    const above = (side === 'sell') === !inv
    r = await ask(pool, { side }, { spot, avg }); o = r.body.summary?.order
    check(`${k}: ${side}, live ${spot - mid}, average ${avg - mid}: beside both`, r.status === 200 && [o.tickLower, o.tickUpper].join() === orderRange(above ? Math.max(spot, avg) : Math.min(spot, avg), sp, w, above).join(), JSON.stringify(r.body).slice(0, 200))
  }
  const lim = Math.min(10 * sp, 1000)
  check(`${k}: the vault's price limit, at it and past it`, (await ask(pool, {}, { avg: mid + lim })).status === 200 && of(await ask(pool, {}, { avg: mid + lim + 1 }), 'averagePrice').result === 'refused')
  // the stop
  const farEdge = orderRange(mid, sp, w, !inv), stop = { stopTick: at(1000), stopSlippageBps: '300' }
  r = await ask(pool, stop); s = shapeOf(r.body.transactions?.[0] ?? {})
  check(`${k}: a sell with its stop below`, r.status === 200 && s.stop.tick === at(1000) && s.stop.slippageBps === 300 && r.body.summary.stop.tick === at(1000) && r.body.summary.stop.percentBelowPrice > 9 && of(r, 'stopDepth').result === 'ok' && r.body.summary.notes.includes(STOP_NOTES.what), JSON.stringify(r.body).slice(0, 500))
  for (const [what, b, c, name] of [['above the order', { stopTick: at(-3000) }, {}, 'stopSide'], ['99 ticks from the price', { stopTick: at(99) }, {}, 'stopPrice'], ['an allowance at the fee', {}, { fee: 30000 }, 'stopAllowance'], ['no route', {}, { router: ZERO }, 'route'], ['no zap', {}, { zap: ZERO }, 'route'], ['the fee unread', {}, { fail: ['fee'] }, 'stopAllowance'], ['the route unread', {}, { fail: ['route'] }, 'route']]) {
    r = await ask(pool, { ...stop, ...b }, c)
    check(`${k}: a stop with ${what}: refused, nothing to send`, r.status === 422 && r.body.transactions === undefined && of(r, name).result === 'refused', JSON.stringify(r.body).slice(0, 250))
  }
  check(`${k}: a stop on a buy: refused`, (await ask(pool, { side: 'buy', ...stop })).status === 422)
  check(`${k}: a thin pool, an unread bitmap, no room over the fee: warned`, /may not take/.test(of(await ask(pool, stop, { liq: 10n }), 'stopDepth').detail) && /could not be read/.test(of(await ask(pool, stop, { fail: ['bitmap'] }), 'stopDepth').detail) && /no room/.test(of(await ask(pool, stop, { fee: 29950 }), 'stopDepth').detail))
  check(`${k}: a narrow distance and a wide allowance: warned`, of(await ask(pool, { ...stop, stopTick: at(250) }), 'stopPrice').result === 'warning' && of(await ask(pool, { ...stop, stopSlippageBps: '301' }), 'stopAllowance').result === 'warning' && farEdge.length === 2)
  // the sale's room is the allowance less the pool's fee, held against what the order holds at its start
  {
    const fee = 20_000, big = 10n ** 24n, r0 = await ask(pool, stop, { fee }), need = BigInt(r0.body.summary.order.holdsAtStart)
    const at100 = saleRoom({ spot: mid, liquidity: big, nets: new Map(), own: 0n, ownLower: farEdge[0], ownUpper: farEdge[1], start: at(1000), room: 100, sellToken0: !inv })
    const liqFor = (n) => (big * n) / at100
    check(`${k}: the depth, half and twice what the sale needs after the fee`, at100 > 0n && of(await ask(pool, stop, { fee, liq: liqFor(need / 2n) }), 'stopDepth').result === 'warning' && of(await ask(pool, stop, { fee, liq: liqFor(need * 2n) }), 'stopDepth').result === 'ok')
    check(`${k}: the pool's fee in bps`, r0.body.summary.stop.poolFeeBps === 200)
  }
  {
    const g = Math.min(60, lim), avg = at(g), near = await ask(pool, { ...stop, stopTick: at(g + 90) }, { avg }), far = await ask(pool, { ...stop, stopTick: at(g + 110) }, { avg })
    check(`${k}: the stop's 1% counts from the average too`, of(near, 'stopPrice').result === 'refused' && of(far, 'stopPrice').result !== 'refused')
    check(`${k}: live and average are each themselves`, far.body.summary.live.tick === mid && far.body.summary.average.tick === avg)
  }
  {
    const f = (await ask(pool, {}, { entry: 100, exit: 50 })).body.summary
    check(`${k}: the fee shown is the entry rate's`, BigInt(f.entryFeeMax) === BigInt(f.amount) / 100n && f.entryFeeBps === 100 && f.exitFeeBps === 50)
  }
  // what a full fill pays after both fees against the price now, worked out apart: the geometric middle of the range
  for (const side of ['sell', 'buy']) for (const widthBps of ['200', '400', '600', '1200']) {
    const r2 = await ask(pool, { side, widthBps }, { entry: 100, exit: 50 }), o2 = r2.body.summary.order, live = Number(r2.body.summary.live.quotePerBase), avgFill = Math.sqrt(Number(o2.startsAt.quotePerBase) * Number(o2.filledAt.quotePerBase))
    const want = (side === 'sell' ? avgFill / live : live / avgFill) * 0.99 * 0.995 * 100, c = of(r2, 'afterFees')
    check(`${k}: ${side} ${widthBps} bps, what a full fill pays after the fees`, Math.abs(o2.filledPercentOfPrice - want) < 0.02 && c.result === (want >= 100 ? 'ok' : 'warning') && (want >= 100 || c.detail.includes(`about ${o2.filledPercentOfPrice}%`)), `${o2.filledPercentOfPrice} against ${want}`)
  }
  // how far from the live price the order starts: in the shown price, said as a warning past 100 ticks
  for (const side of ['sell', 'buy']) {
    const a = (side === 'sell') === !inv, far = await ask(pool, { side }, { avg: a ? mid + lim : mid - lim }), o2 = far.body.summary.order, start = a ? o2.tickLower : o2.tickUpper
    const want = side === 'sell' ? Number(o2.startsAt.quotePerBase) / Number(far.body.summary.live.quotePerBase) - 1 : 1 - Number(o2.startsAt.quotePerBase) / Number(far.body.summary.live.quotePerBase)
    const c = of(far, 'start'), past = Math.abs(start - mid) > 100
    check(`${k}: ${side}, how far it starts from the price`, want >= 0 && Math.abs(o2.percentFromPrice - 100 * want) < 0.011 && c.result === (past ? 'warning' : 'ok') && (!past || c.detail.includes(`${o2.percentFromPrice}% ${side === 'sell' ? 'above' : 'below'}`)), `${o2.percentFromPrice} ${want} ${JSON.stringify(c)}`)
  }
  check(`${k}: without a stop its readings refuse nothing`, (await ask(pool, {}, { fail: ['fee', 'route', 'zap', 'liquidity'] })).status === 200)
}
{
  // a pool with a spacing of 2000: the next whole spacing can be more than 20% away
  const wide = POOLS.find((p) => p.tickSpacing === 2000 && [p.token0, p.token1].some((a) => ['WETH', 'USDG'].includes(sym(a)))), held = roles(wide).quote, inv = quoteIs0(wide), spot = inv ? 2000 * 40 + 1 : 2000 * 40 + 1999
  const r = await limitOrderAnswer({ address: WHO, poolId: wide.poolId, side: 'buy', amount: BIG[sym(held)].toString(), widthBps: '2000', closeOnFill: true, expirySeconds: '0', stake: false }, { readAndSimulate: chainOf(wide, held, { spot, avg: spot }) })
  check('spacing 2000: the start is far from the price, and the answer warns', r.status === 200 && of(r, 'start').result === 'warning' && r.body.summary.order.percentFromPrice > 18, JSON.stringify(r.body).slice(0, 300))
}
{
  // the Auditor's own figures (2026-12-15): WETH / USDG, a sell, one tick spacing of 10 from the price, both fees 1%
  const got = []; for (const w of ['200', '400', '600']) got.push((await ask(Q1, { widthBps: w })).body.summary.order.filledPercentOfPrice)
  check('widths 200, 400 and 600: about 99.09, 100.09 and 101.10 percent', [99.09, 100.09, 101.1].every((x, i) => Math.abs(got[i] - x) < 0.02), got.join())
}
// --- every guard, once
for (const [name, c] of [['paused', { paused: 1 }], ['listed', { active: 0 }], ['balance', { balance: 5n }], ['gasTank', { fail: ['tank'] }], ['gas', { eth: 5n }], ['fees', { fail: ['exit'] }], ['fees', { entry: 101 }], ['paused', { fail: ['paused'] }], ['listed', { fail: ['listed'] }], ['balance', { fail: ['balance'] }], ['allowance', { fail: ['allowance'] }], ['averagePrice', { fail: ['observe'] }], ['averagePrice', { fail: ['slot0'] }], ['averagePrice', { interval: 600 }], ['minimum', { fail: ['usd'] }], ['gas', { fail: ['eth'] }], ['gas', { baseFee: null }]]) {
  const r = await ask(Q1, {}, c)
  check(`refused: ${name} ${JSON.stringify(c, (_, v) => (typeof v === 'bigint' ? String(v) : v))}`, r.status === 422 && r.body.transactions === undefined && of(r, name)?.result === 'refused', JSON.stringify(r.body).slice(0, 250))
}
{
  let r = await ask(Q1, { amount: (10n ** 15n).toString() }); check('under 25 dollars: refused', r.status === 422 && of(r, 'minimum').result === 'refused')
  r = await ask(Q1, {}, { down: true }); check('the chain unread: refused', r.status === 422 && r.body.transactions === undefined)
  r = await ask(Q1, {}, { call: { outcome: 'reverted', data: '0xa3b9f054' }, gas: { outcome: 'reverted' } }); check('a simulation that fails: refused by its name', r.status === 422 && r.body.simulation.error === 'TWAPSpotDivergence()' && r.body.transactions === undefined, JSON.stringify(r.body).slice(0, 250))
  r = await ask(Q1, {}, { allowance: 5n }); let t = responseShape(r.body.transactions, WHO)
  check('no allowance yet: the exact approval, then the order, not simulated', r.status === 200 && t.length === 2 && t[0].amount === BIG.WETH && t[1].call === 'limitOrder' && r.body.simulation.status === 'unread')
  r = await ask(Q1, {}, { tank: 5n }); t = responseShape(r.body.transactions, WHO)
  check('an empty tank: refused with the top-up alone', r.status === 422 && t.length === 1 && t[0].call === 'topUp' && t[0].value === TOP_UP_WEI)
  r = await ask(Q1, {}, { tank: 5n, paused: 1 }); check('an empty tank and a pause: nothing to send', r.status === 422 && r.body.transactions === undefined)
  for (const [what, o] of [['a pool outside the list', { poolId: '0x' + '9'.repeat(64) }], ['amount 0', { amount: '0' }], ['no width', { widthBps: '0' }], ['a width past the cap', { widthBps: '24001' }], ['an expiry under an hour', { expirySeconds: '3599' }], ['over a year', { expirySeconds: String(MAX_EXPIRY_S + 1) }], ['a stop allowance of 9', { stopTick: -203000, stopSlippageBps: '9' }]])
    check(`refused before any read: ${what}`, (await limitOrderAnswer({ address: WHO, poolId: Q1.poolId, side: 'sell', amount: '5', widthBps: '200', closeOnFill: true, expirySeconds: '0', stake: false, ...o }, { readAndSimulate: () => { throw new Error('read') } })).status === 422)
  r = await ask(Q1, { expirySeconds: '3600', closeOnFill: false }); check('the expiry from the block\'s time', r.status === 200 && shapeOf(r.body.transactions[0]).expiry === BigInt(NOW + 3600) && r.body.summary.expiry === NOW + 3600 && r.body.summary.notes.includes(ORDER_NOTES.expiry) && !r.body.summary.notes.includes(ORDER_NOTES.closeOnFill) && !r.body.summary.notes.includes(ORDER_NOTES.forever))
  check('a year is built', (await ask(Q1, { expirySeconds: String(MAX_EXPIRY_S) })).status === 200)
  r = await ask(Q1, { closeOnFill: false }); check('no settlement and no expiry: said so, as a warning too', r.status === 200 && of(r, 'settlement').result === 'warning' && of(await ask(Q1), 'settlement').result === 'ok' && of(await ask(Q1, { closeOnFill: false, expirySeconds: '3600' }), 'settlement').result === 'ok' && r.body.summary.notes.includes(ORDER_NOTES.forever) && !r.body.summary.notes.includes(ORDER_NOTES.bestEffort))
  r = await ask(Q1, { stake: true }); check('staking', r.status === 200 && shapeOf(r.body.transactions[0]).stake && r.body.summary.notes.includes(DEPOSIT_NOTES.afterStake))
}
// --- an order can be looked after: claim, harvest and staking take one, update-parameters does not
{
  const position = (strategy, ranges = 1) => OKD(W(0x20, WHO, Q1.poolId, strategy, 200, 0, 0, 0, 1, 0, 0, NOW, 0, 0, 0, 0, 0, 1, 19 * 32, 0, ranges) + Array.from({ length: ranges }, (_, i) => W(901 + i, -200990, -200790, 10000, POSITION_MANAGERS[Q1.venue])).join(''))
  const chain = (strategy, staked, ranges) => async (stages, simsOf) => {
    const out = []
    for (const st of stages) out.push(st(out).map((c) => { const s = c.data.slice(0, 10)
      if (s === ES.getPosition) return position(strategy, ranges)
      if (s === ES.isStaked) return OKD(W(staked)); if (s === ES.pendingRewards) return OKD(W(7)); if (s === ES.rewardToken) return OKD(W(Q1.token0))
      if (s === SS.stakingEnabled) return OKD(W(staked)); if (s === SS.paused) return OKD(W(0))
      if (s === SS.approvedPools) return OKD(W(Q1.pool, Q1.token0, Q1.token1, 0, 10, 1, Q1.positionAdapter, Q1.rewardAdapter))
      return OKD(W(10n ** 18n)) }))
    return { status: 'ok', block: 5, blockTime: NOW, source: 'test', baseFeeWei: 10n ** 7n, stages: out, sims: simsOf(out, { blockTime: NOW }).map((a) => (a.kind === 'call' ? { outcome: 'ok' } : { outcome: 'ok', gas: 100_000n })) }
  }
  const b = { address: WHO, positionId: '53' }
  for (const [what, f, o, staked] of [['a harvest', harvestAnswer, {}, 0], ['a claim', claimAnswer, {}, 1], ['staking on', stakingAnswer, { stake: true }, 0], ['staking off', stakingAnswer, { stake: false }, 1]]) {
    const r = await f({ ...b, ...o }, { readAndSimulate: chain(3, staked) })
    check(`${what} takes an order`, r.status === 200, JSON.stringify(r.body).slice(0, 300))
  }
  for (const [what, st, rg] of [['a curve', 1, 2], ['a bid-ask', 2, 2], ['a curve of one shell', 1, 1]]) check(`none of them takes ${what}`, /plain band or a limit order/.test((await harvestAnswer(b, { readAndSimulate: chain(st, 0, rg) })).body.error) && (await claimAnswer(b, { readAndSimulate: chain(st, 1, rg) })).status === 422 && (await stakingAnswer({ ...b, stake: true }, { readAndSimulate: chain(st, 0, rg) })).status === 422)
  check('update-parameters refuses an order', /withdraw it and place a new one/.test((await updateParametersAnswer({ ...b, widthBps: '500', delaySeconds: '0', autoRebalance: false, autoCompound: false }, { readAndSimulate: chain(3, 0) })).body.error))
}
check('the average of a flat price', averageTick(0n, BigInt.asUintN(56, -201000n * 300n), 300) === -201000)
console.log(bad ? `${bad} of ${n} checks FAILED` : `ALL ${n} CHECKS PASSED`)
process.exit(bad ? 1 : 0)
