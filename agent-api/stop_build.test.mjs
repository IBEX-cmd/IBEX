// The stop builds (docs/design_agent_expert.md, section 4) and lib/orient.js against a made-up chain, in a pool
// whose quote token is token1 and in one where it is token0: "below" is a lower tick in the first and a HIGHER
// tick in the second, and neither the vault nor a simulation would catch a mistake. No chain is read.
import { stopSetAnswer, stopClearAnswer, saleRoom, SELECTORS as S, STOP_NOTES, CLEAR_NOTES } from './lib/stop_build.js'
import { quoteIs0, roles, shownBelow, belowRange, pricesAt, fallPercent, decimal } from './lib/orient.js'
import { buildHandler } from './lib/handler.js'
import { shapeOf, responseShape, setStopTx, clearStopTx, approveTx, withdrawTx, SELECTORS as B } from './lib/build.js'
import { amountsFor, sqrtRatioAtTick } from './lib/ticks.js'
import { POOLS, TOKENS } from './lib/pools.js'
import { DIAMOND, GAS_BANK, POSITION_MANAGERS } from './lib/addresses.js'

let n = 0, bad = 0
const check = (what, ok, more = '') => { n++; if (!ok) { bad++; console.log('FAIL ', what, more) } }
const throws = (what, f) => { try { f(); check(what, false, '(no error)') } catch { check(what, true) } }
const W = (...v) => v.map((x) => BigInt.asUintN(256, BigInt(x)).toString(16).padStart(64, '0')).join('')
const OKD = (hex) => ({ success: true, data: '0x' + hex }), FAIL = { success: false, data: '0x' }
const WHO = '0x' + '5a'.repeat(20), OTHER = '0x' + '77'.repeat(20), ZERO = '0x' + '0'.repeat(40), ZAP = '0x' + '33'.repeat(20)
const sym = (a) => TOKENS[a].symbol
const Q1 = POOLS.find((p) => sym(p.token0) === 'WETH' && sym(p.token1) === 'USDG' && p.tickSpacing === 10)
const Q0 = POOLS.find((p) => sym(p.token0) === 'WETH' && sym(p.token1) === 'PONS')
check('the two pools of this test exist, one of each kind', !!Q1 && !!Q0 && !quoteIs0(Q1) && quoteIs0(Q0))

// --- orientation
{
  check('roles: the dollar, else WETH, is the quote', sym(roles(Q1).quote) === 'USDG' && sym(roles(Q1).base) === 'WETH' && sym(roles(Q0).quote) === 'WETH' && sym(roles(Q0).base) === 'PONS')
  const odd = POOLS.filter((p) => ![p.token0, p.token1].some((a) => ['USDG', 'WETH'].includes(sym(a))))
  check('a pool with neither: token1 is the quote', odd.length === 2 && odd.every((p) => !quoteIs0(p)), String(odd.length))
  check('below, by the shown price', shownBelow(Q1, -100, 0) && !shownBelow(Q1, 100, 0) && shownBelow(Q0, 100, 0) && !shownBelow(Q0, -100, 0) && !shownBelow(Q0, 0, 0))
  check('below a range: an edge is inside it', belowRange(Q1, -11, -10, 10) && !belowRange(Q1, -10, -10, 10) && !belowRange(Q1, 11, -10, 10) && belowRange(Q0, 11, -10, 10) && !belowRange(Q0, 10, -10, 10) && !belowRange(Q0, -11, -10, 10))
  const a = pricesAt(Q1, -201000), b = pricesAt(Q0, 94000)
  check('the price both ways', Math.abs(Number(a.quotePerBase) - 1866.88) < 0.01 && Math.abs(Number(a.quotePerBase) * Number(a.basePerQuote) - 1) < 1e-8 && Math.abs(Number(b.basePerQuote) - Math.pow(1.0001, 94000)) < 1e-3)
  check('a fall is positive in both kinds', fallPercent(Q1, 0, -100) === fallPercent(Q0, 0, 100) && Math.abs(fallPercent(Q1, 0, -100) - 0.99) < 0.02 && fallPercent(Q1, 0, 100) < 0 && fallPercent(Q0, 0, -100) < 0)
  check('decimal: never an exponent', decimal(1e-12) === '0.000000000001' && decimal(100) === '100' && decimal(1.5e21) === '1500000000000000000000')
  throws('decimal of 0', () => decimal(0)); throws('a price past the last tick', () => pricesAt(Q1, 887273))
}

// --- the builders and the table
{
  const t = setStopTx({ positionId: 53n, stopTick: -201000, slippageBps: 300 }), s = shapeOf(t)
  check('set: to the vault, no value, the tick sign-extended', t.to === DIAMOND && t.value === '0' && t.data === B.setStop + W(53, -201000, 300) && s.call === 'setStop' && s.stopTick === -201000 && s.slippageBps === 300 && s.positionId === 53n)
  const c = clearStopTx(53)
  check('clear: both words 0', c.data === B.setStop + W(53, 0, 0) && shapeOf(c).call === 'clearStop')
  check('tick 0 with an allowance is a stop, not a clear', shapeOf(setStopTx({ positionId: 1, stopTick: 0, slippageBps: 10 })).call === 'setStop')
  for (const [what, o] of [['9', { slippageBps: 9 }], ['1001', { slippageBps: 1001 }], ['a tick too high', { stopTick: 887273 }], ['a tick too low', { stopTick: -887273 }], ['a tick that is text', { stopTick: '5' }], ['a fraction', { stopTick: 1.5 }], ['position 0', { positionId: 0 }]])
    throws(`set refuses ${what}`, () => setStopTx({ positionId: 1, stopTick: 5, slippageBps: 300, ...o }))
  for (const [what, d] of [['a tick that is not sign-extended', W(53, (1n << 24n) - 5n, 300)], ['an allowance of 0 with a tick', W(53, 5, 0)], ['an allowance past the limit', W(53, 5, 1001)], ['position 0', W(0, 5, 300)], ['four words', W(53, 5, 300, 0)], ['two words', W(53, 5)]])
    throws(`the table refuses ${what}`, () => shapeOf({ ...t, data: B.setStop + d }))
  throws('with ETH', () => shapeOf({ ...t, value: '1' })); throws('to the gas bank', () => shapeOf({ ...t, to: GAS_BANK }))
  check('each comes alone', responseShape([t], WHO).length === 1 && responseShape([c], WHO).length === 1)
  for (const x of [t, c]) { throws('an approval before it', () => responseShape([approveTx(Q1.token0, 5n), x], WHO)); throws('another action after it', () => responseShape([x, withdrawTx(53)], WHO)) }
}

// --- the made-up chain. Distances are written in SHOWN ticks: `d` turns "100 below" into the pool's own tick.
const d = (pool, base, below) => (quoteIs0(pool) ? base + below : base - below)
const MID = { [Q1.poolId]: -201000, [Q0.poolId]: 94000 }
const LIQ = 10n ** 15n, OWN = 10n ** 13n
const edges = (pool) => [MID[pool.poolId] - 1000, MID[pool.poolId] + 1000].map((t) => Math.floor(t / pool.tickSpacing) * pool.tickSpacing)
const position = (pool, { owner = WHO, strategy = 0, sellSide = 0, ranges = 1, poolId = pool.poolId } = {}) => OKD(W(0x20, owner, poolId, strategy, 750, 900, 1, 0, 0, 0, 0, 1_797_000_000, 3, 1_797_000_500, 0, 0, 0, sellSide, 19 * 32, 0, ranges)
  + Array.from({ length: ranges }, (_, i) => W(901 + i, ...edges(pool), 10000, POSITION_MANAGERS[pool.venue])).join(''))
const chainOf = (pool, o = {}) => async (stages, simsOf) => {
  if (o.down) return { status: 'unread', reasons: ['x'] }
  const v = { paused: 0, exit: 100, zap: ZAP, router: ZAP, tank: 10n ** 16n, minTank: 10n ** 15n, eth: 10n ** 18n, active: 1, spot: MID[pool.poolId], avg: MID[pool.poolId], fee: 500, liq: LIQ, own: OWN, was: [0, 0, 0], nets: {}, ...o }
  const [lo, hi] = edges(pool), fail = (k) => (v.fail ?? []).includes(k), g = (k, hex) => (fail(k) ? FAIL : OKD(hex))
  const nets = new Map(Object.entries(v.nets).map(([t, x]) => [Number(t), BigInt(x)]))
  const ans = (c) => {
    const s = c.data.slice(0, 10)
    if ([S.slot0, S.observe, S.fee, S.liquidity, S.tickBitmap, S.ticks].includes(s) && c.to !== pool.pool) throw new Error('the wrong pool')
    switch (s) {
      case S.getPosition: return fail('position') ? FAIL : v.position ?? position(pool)
      case S.getStop: return g('stop', W(...v.was))
      case S.paused: return g('paused', W(v.paused))
      case S.exitFeeBps: return g('exit', W(v.exit))
      case S.stopConfig: return g('zap', W(v.zap))
      case S.zapRoute: if (c.data.slice(-40) !== pool.positionAdapter.slice(2).toLowerCase()) throw new Error('the wrong adapter'); return g('route', W(v.router, 1))
      case S.tank: return g('tank', W(v.tank))
      case S.minTank: return g('minTank', W(v.minTank))
      case S.getEthBalance: return g('eth', W(v.eth))
      case S.approvedPools: return g('listed', W(pool.pool, pool.token0, pool.token1, 3000, pool.tickSpacing, v.active, pool.positionAdapter, 0))
      case S.slot0: return g('spot', W(sqrtRatioAtTick(v.spot), v.spot, 0, 1, 1, 0, 1))
      case S.observe: return g('avg', W(64, 160, 2, 0, v.avg * 300, 2, 0, 0))
      case S.fee: return g('fee', W(v.fee))
      case S.liquidity: return g('liq', W(v.liq))
      case S.positions: return g('own', W(0, 0, pool.token0, pool.token1, pool.tickSpacing, lo, hi, v.own, 0, 0, 0, 0))
      case S.tickBitmap: { const w = Number(BigInt.asIntN(256, BigInt('0x' + c.data.slice(10)))); let bits = 0n; for (const t of nets.keys()) { const i = t / pool.tickSpacing; if (i >> 8 === w) bits |= 1n << BigInt(i & 255) } return g('bitmap', W(bits)) }
      case S.ticks: return g('ticks', W(1, nets.get(Number(BigInt.asIntN(256, BigInt('0x' + c.data.slice(10))))), 0, 0))
      default: throw new Error('a call the test does not know: ' + s)
    }
  }
  const done = []
  for (const st of stages) done.push(st(done).map(ans))
  const list = simsOf(done, { blockTime: 1_797_001_000 })
  if (o.seen) o.seen.sims = list
  return { status: 'ok', block: 137_000_000, blockTime: 1_797_001_000, source: 'test', baseFeeWei: 10n ** 8n, stages: done, sims: list.map((s, i) => (v.sims ?? [])[i] ?? (s.kind === 'call' ? { outcome: 'ok', data: '0x' } : { outcome: 'ok', gas: 200_000n })) }
}
const NOW = 1_797_001_000_000
const parkedFile = (o = {}) => async () => ({ status: 'ok', generated: NOW / 1000 - 60, data: { parked: {} }, ...o })
const set = (pool, o = {}, body = {}, file = parkedFile()) => stopSetAnswer({ address: WHO, positionId: '53', stopTick: d(pool, MID[pool.poolId], 1500), slippageBps: '300', ...body }, { readAndSimulate: chainOf(pool, o), readFile: file, now: () => NOW })
const of = (r, c) => r.body.checks.find((x) => x.check === c)
const refused = (what, r, re) => check(what, r.status === 422 && r.body.transactions === undefined && re.test(r.body.error), `${r.status} ${r.body.error}`)

for (const pool of [Q1, Q0]) {
  const k = quoteIs0(pool) ? 'quote is token0' : 'quote is token1', M = MID[pool.poolId], at = (below) => d(pool, M, below), [lo, hi] = edges(pool)
  const edge = quoteIs0(pool) ? hi : lo, far = quoteIs0(pool) ? lo : hi, base = quoteIs0(pool) ? pool.token1 : pool.token0, quote = quoteIs0(pool) ? pool.token0 : pool.token1
  const seen = {}
  let r = await set(pool, { seen })
  const s = r.body.summary
  check(`${k}: built, one transaction, from the caller, all checks ok`, r.status === 200 && r.body.transactions.length === 1 && shapeOf(r.body.transactions[0]).stopTick === at(1500) && seen.sims.every((x) => x.from === WHO && x.to === DIAMOND) && r.body.checks.every((c) => c.result === 'ok'), JSON.stringify(r.body.checks ?? r.body))
  check(`${k}: it sells the base token for the quote token`, s.sells.address === base && s.receives.address === quote && s.baseToken.address === base && s.quoteToken.address === quote)
  check(`${k}: the distances are falls`, s.percentBelowPrice > 13 && s.percentBelowPrice < 15 && s.percentBelowRange > 4 && s.percentBelowRange < 6 && Number(s.stop.quotePerBase) < Number(s.live.quotePerBase) && Number(s.range.nearEdge.quotePerBase) > Number(s.stop.quotePerBase))
  // at the stop the band holds the base token alone: the least is its worth there, less 3%, less the 1% fee
  {
    const q = sqrtRatioAtTick(at(1500)), [x0, x1] = amountsFor(OWN, lo, hi, q), have = quoteIs0(pool) ? x1 : x0, other = quoteIs0(pool) ? x0 : x1
    const worth = quoteIs0(pool) ? (have << 192n) / (q * q) : (have * q * q) >> 192n, floor = worth * 9700n / 10000n
    check(`${k}: what it sells and the least it pays there`, other === 0n && have > 0n && s.ifItSellsAt.tick === at(1500) && s.ifItSellsAt.amountSold === have.toString() && s.ifItSellsAt.receivesAtLeast === (floor - floor * 100n / 10000n).toString())
  }
  check(`${k}: the notes, and no stop before`, s.before === null && ['what', 'floor', 'wait', 'guards', 'soon', 'stays'].every((x) => s.notes.includes(STOP_NOTES[x])) && !s.notes.includes(STOP_NOTES.past))
  refused(`${k}: on the OTHER side of the band, which the vault would take: refused`, await set(pool, {}, { stopTick: d(pool, M, -1500) }), /must be below the position/)
  refused(`${k}: inside the band`, await set(pool, {}, { stopTick: at(500) }), /must be below the position/)
  refused(`${k}: on the edge`, await set(pool, {}, { stopTick: edge }), /must be below the position/)
  refused(`${k}: the live price past it`, await set(pool, { spot: at(1600) }), /at least 1%/)
  refused(`${k}: the average past it`, await set(pool, { avg: at(1600) }), /at least 1%/)
  refused(`${k}: 99 ticks from the price`, await set(pool, { spot: at(1401) }), /at least 1%/)
  r = await set(pool, { spot: at(1400) })
  check(`${k}: 100 ticks from the price: built, with the near-price warning`, r.status === 200 && of(r, 'price').result === 'warning')
  r = await set(pool, {}, { stopTick: d(pool, edge, 99) })
  check(`${k}: under 1% below the edge: built, with a warning`, r.status === 200 && of(r, 'band').result === 'warning')
  // the owner's remedy: the same tick, a wider allowance, whatever the price did since
  const was = [at(1500), 100, quoteIs0(pool) ? 0 : 1]
  r = await set(pool, { was, spot: at(1700), avg: at(1650) })
  check(`${k}: same tick, the price past it: built, says it can sell next cycle, and sells from the live price`, r.status === 200 && r.body.summary.notes[0] === STOP_NOTES.past && of(r, 'price').result === 'warning' && r.body.summary.ifItSellsAt.tick === at(1700) && r.body.summary.sells.address === base && r.body.summary.before.slippageBps === 100, JSON.stringify(r.body).slice(0, 300))
  refused(`${k}: the same stop again`, await set(pool, { was: [at(1500), 300, was[2]] }), /set already/)
  r = await set(pool, { was: [d(pool, M, -1500), 100, quoteIs0(pool) ? 1 : 0] }, { stopTick: d(pool, M, -1500) })
  check(`${k}: same tick on a stop set the other way: the stored side decides the token sold`, r.status === 200 && r.body.summary.sells.address === quote && r.body.summary.notes.includes(STOP_NOTES.whatUp) && r.body.summary.notes.includes(STOP_NOTES.floorUp) && !r.body.summary.notes.includes(STOP_NOTES.what) && !r.body.summary.notes.includes(STOP_NOTES.floor))
  // no stop reads as tick 0: that is not "the same tick"
  refused(`${k}: no stop set and stopTick 0: judged as a new stop`, await set(pool, {}, { stopTick: 0 }), /./)
  // a limit order
  const sell = position(pool, { strategy: 3, sellSide: quoteIs0(pool) ? 0 : 1 }), buy = position(pool, { strategy: 3, sellSide: quoteIs0(pool) ? 1 : 0 })
  r = await set(pool, { position: sell })
  check(`${k}: a sell order: built, sells the base token, no word about a moving band`, r.status === 200 && r.body.summary.sells.address === base && !r.body.summary.notes.includes(STOP_NOTES.stays) && r.body.summary.notes.includes(STOP_NOTES.soonOrder) && !r.body.summary.notes.includes(STOP_NOTES.soon), JSON.stringify(r.body).slice(0, 300))
  refused(`${k}: a buy order`, await set(pool, { position: buy }), /sell order only/)
  refused(`${k}: a sell order's stop on its fill side`, await set(pool, { position: sell }, { stopTick: d(pool, far, -50) }), /must be below/)
  // a buy order whose stop was set on ibex.farm: only its allowance, told as a stop that fires on a rise
  r = await set(pool, { position: buy, was: [d(pool, M, -1500), 100, 0] }, { stopTick: d(pool, M, -1500) })
  check(`${k}: a buy order's stop widened: it sells the quote token and the notes say the price rises`, r.status === 200 && r.body.summary.sells.address === quote && r.body.summary.receives.address === base && r.body.summary.notes.includes(STOP_NOTES.whatUp) && !r.body.summary.notes.includes(STOP_NOTES.what) && r.body.summary.percentBelowPrice < 0, JSON.stringify(r.body).slice(0, 300))
  // which figure is which
  r = await set(pool, { spot: at(0), avg: at(40), fee: 3000 })
  check(`${k}: live, average, the near edge and the fee are each their own`, r.body.summary.live.tick === at(0) && r.body.summary.average.tick === at(40) && r.body.summary.poolFeeBps === 30 && JSON.stringify(r.body.summary.range.nearEdge) === JSON.stringify(pricesAt(pool, edge)))
  r = await set(pool, { was, spot: at(1700), avg: at(1400) })
  check(`${k}: the live price alone past it: not yet "past"`, r.status === 200 && !r.body.summary.notes.includes(STOP_NOTES.past) && of(r, 'price').result === 'ok')
  // the vault prices the sale at the better of the two: a live price ahead of the average uses the allowance up
  r = await set(pool, { was, spot: at(2590), avg: at(1500) })
  check(`${k}: the live price 1,090 ticks past the average: nothing can be sold yet, and it says so`, r.status === 200 && of(r, 'depth').result === 'warning' && /ahead of its five-minute average/.test(of(r, 'depth').detail), JSON.stringify(of(r, 'depth')))
  r = await set(pool, { was, spot: at(1700), avg: at(1400) })
  check(`${k}: an average not at the stop yet counts as the stop: 200 ticks ahead of it, 295 left, still room`, of(r, 'depth').result === 'ok', JSON.stringify(of(r, 'depth')))
  r = await set(pool, { was, spot: at(1800), avg: at(1400) })
  check(`${k}: 300 ticks ahead of the stop, 295 left: no room`, /ahead of its five-minute average/.test(of(r, 'depth').detail), JSON.stringify(of(r, 'depth')))
  // the room is the allowance LESS the fee: between the two sits a liquidity that takes the sale in one and not the other
  {
    const fits = async (liq, fee) => of(await set(pool, { liq, fee }), 'depth').result === 'ok'
    let lo2 = OWN, hi2 = LIQ; for (let i = 0; i < 60; i++) { const m = (lo2 + hi2) / 2n; if (await fits(m, 0)) hi2 = m; else lo2 = m }
    check(`${k}: the pool's fee comes off the room`, await fits(hi2, 0) && !(await fits(hi2, 10000)))
  }
  // depth: the pool's own liquidity away from the position
  r = await set(pool, { liq: OWN })
  check(`${k}: the position is the whole pool: the depth check warns, its own liquidity does not count`, r.status === 200 && of(r, 'depth').result === 'warning' && /may not take/.test(of(r, 'depth').detail), JSON.stringify(of(r, 'depth')))
}

// --- every read that fails refuses, or warns where the keeper alone is concerned
for (const [f, re] of [['position', /could not be read/], ['stop', /could not be read/], ['zap', /route|sell in this pool/], ['route', /sell in this pool/], ['fee', /fee could not be read/], ['spot', /price or its average/], ['avg', /price or its average/], ['eth', /gas could not/]])
  refused(`unread ${f}: refused`, await set(Q0, { fail: [f] }), re)
for (const [f, c] of [['paused', 'paused'], ['listed', 'listed'], ['tank', 'gasTank'], ['minTank', 'gasTank'], ['own', 'depth'], ['liq', 'depth'], ['bitmap', 'depth'], ['exit', 'depth']]) {
  const r = await set(Q0, { fail: [f] })
  check(`unread ${f}: built with a warning`, r.status === 200 && of(r, c).result === 'warning' && /could not be read/.test(of(r, c).detail), JSON.stringify(r.body).slice(0, 200))
}
check('unread ticks: the depth is unread', of(await set(Q1, { fail: ['ticks'], nets: { [d(Q1, -201000, 1600)]: 5 } }), 'depth').result === 'warning')
check('unread position liquidity: the sale is unread, never 0', (await set(Q0, { fail: ['own'] })).body.summary.ifItSellsAt.amountSold === 'unread')
refused('the chain unread', await set(Q0, { down: true }), /chain could not be read/)
refused('another\'s position', await set(Q0, { position: position(Q0, { owner: OTHER }) }), /another address/)
refused('a closed position', await set(Q0, { position: position(Q0, { owner: ZERO }) }), /already closed/)
refused('a pool outside the list', await set(Q0, { position: position(Q0, { poolId: '0x' + '99'.repeat(32) }) }), /outside this API/)
for (const st of [1, 2]) refused(`strategy ${st}`, await set(Q0, { position: position(Q0, { strategy: st }) }), /plain band or a limit order/)
refused('two ranges', await set(Q0, { position: position(Q0, { ranges: 2 }) }), /plain band or a limit order/)
refused('no zap', await set(Q0, { zap: 0 }), /no route/); refused('no router', await set(Q0, { router: 0 }), /no route/)
refused('no ETH', await set(Q0, { eth: 0 }), /does not cover/)
{
  const r = await set(Q0, { sims: [{ outcome: 'reverted', data: '0x7299109b' }] })
  check('the simulation fails: refused, named', r.status === 422 && r.body.simulation.error === 'StopAlreadyPast()' && r.body.transactions === undefined)
}
// the allowance against the pool's fee, in hundredths of a basis point
refused('an allowance equal to the fee', await set(Q0, { fee: 10000 }, { slippageBps: '100' }), /not more than the pool/)
refused('a fee a hair over the allowance', await set(Q0, { fee: 10046 }, { slippageBps: '100' }), /not more than the pool/)
check('a fee a hair under it: built, warned', of(await set(Q0, { fee: 9999 }, { slippageBps: '100' }), 'allowance').result === 'warning')
check('2% allowance over a 1% fee: ok', of(await set(Q0, { fee: 10000 }, { slippageBps: '200' }), 'allowance').result === 'ok')
check('a fee within 1 bps of the allowance: no room, and it says so, not "unread"', /leaves no room/.test(of(await set(Q0, { fee: 9999 }, { slippageBps: '100' }), 'depth').detail))
check('the fee alone leaves no room, with a gap too: the fee is the reason given', /leaves no room/.test(of(await set(Q0, { fee: 9999, was: [95500, 300, 0], spot: 95600, avg: 95590 }, { slippageBps: '100' }), 'depth').detail))
check('over 3%: warned', of(await set(Q0, {}, { slippageBps: '301' }), 'allowance').result === 'warning')
for (const b of [{ slippageBps: '9' }, { slippageBps: '1001' }, { stopTick: '887273' }, { stopTick: '-887273' }]) check(`out of range ${JSON.stringify(b)}`, (await set(Q0, {}, b)).status === 422)
check('position 0', (await set(Q0, {}, { positionId: '0' })).status === 400)
// the keeper's own conditions: warnings only
for (const [o, c] of [[{ paused: 1 }, 'paused'], [{ active: 0 }, 'listed'], [{ tank: 5 }, 'gasTank']]) { const r = await set(Q0, o); check(`${c}: a warning, still built`, r.status === 200 && of(r, c).result === 'warning') }
check('parked: a warning', of(await set(Q0, {}, {}, parkedFile({ data: { parked: { 53: 1 } } })), 'parked').result === 'warning')
check('an old parked list is not believed', /could not be read/.test(of(await set(Q0, {}, {}, parkedFile({ generated: NOW / 1000 - 3700 })), 'parked').detail))
check('no parked list', /could not be read/.test(of(await set(Q0, {}, {}, async () => ({ status: 'unread', reason: 'timeout' })), 'parked').detail))

// --- the walk itself, against sums made by hand
{
  const a = (l, x, y) => amountsFor(l, Math.min(x, y), Math.max(x, y), sqrtRatioAtTick(Math.max(x, y)))[1], b = (l, x, y) => amountsFor(l, Math.min(x, y), Math.max(x, y), sqrtRatioAtTick(Math.min(x, y)))[0]
  const near = (x, y) => (x > y ? x - y : y - x) <= 3n
  const args = { spot: 0, liquidity: 1000n * 10n ** 12n, own: 10n ** 12n, ownLower: -100, ownUpper: 100, start: -200, room: 50 }
  // the own band's two ticks carry its liquidity; a stranger's edge at -220 takes 400 away going down
  const E = 10n ** 12n, nets = new Map([[-100, E], [100, -E], [-220, 400n * E]])
  check('token0 sold: the own liquidity is out, a stranger\'s edge counts', near(saleRoom({ ...args, nets, sellToken0: true }), b(999n * E, -220, -200) + b(599n * E, -250, -220)), String(saleRoom({ ...args, nets, sellToken0: true })))
  const up = new Map([[-100, E], [100, -E], [220, -400n * E]])
  check('token1 sold: the mirror', near(saleRoom({ ...args, start: 200, nets: up, sellToken0: false }), a(999n * E, 200, 220) + a(599n * E, 220, 250)))
  check('the position alone in the pool: no room', saleRoom({ ...args, liquidity: E, nets: new Map([[-100, E], [100, -E]]), sellToken0: true }) === 0n && saleRoom({ ...args, liquidity: E, start: 200, nets: new Map([[-100, E], [100, -E]]), sellToken0: false }) === 0n)
  check('the price past the band already: the own liquidity is not taken off twice', near(saleRoom({ ...args, spot: -200, liquidity: 999n * E, nets: new Map([[-100, E], [100, -E]]), sellToken0: true }), b(999n * E, -250, -200)))
}

// --- clear: an exit from a setting, refused only on what a successful read says
{
  const clr = (o = {}, body = {}) => stopClearAnswer({ address: WHO, positionId: '53', ...body }, { readAndSimulate: chainOf(Q0, { was: [95500, 300, 0], ...o }) })
  let r = await clr()
  check('clear: built, with what it was', r.status === 200 && shapeOf(r.body.transactions[0]).call === 'clearStop' && r.body.summary.before.stopTick === 95500 && r.body.summary.before.slippageBps === 300 && r.body.summary.before.sells.symbol === 'PONS' && r.body.summary.notes.join() === CLEAR_NOTES.off)
  refused('clear: no stop', await clr({ was: [0, 0, 0] }), /no stop is set/)
  refused('clear: another\'s', await clr({ position: position(Q0, { owner: OTHER }) }), /another address/)
  refused('clear: closed', await clr({ position: position(Q0, { owner: ZERO }) }), /already closed/)
  for (const f of ['position', 'stop', 'eth']) check(`clear, unread ${f}: built with a warning`, await clr({ fail: [f] }).then((x) => x.status === 200 && x.body.checks.some((c) => c.result === 'warning')))
  r = await clr({ down: true })
  check('clear, the chain unread: built all the same', r.status === 200 && r.body.simulation.status === 'unread' && r.body.summary.before === 'unread' && r.body.chain.status === 'unread')
  r = await clr({ position: position(Q0, { poolId: '0x' + '99'.repeat(32) }) })
  check('clear, a pool outside the list: built, the tick without a price', r.status === 200 && r.body.summary.before.stopTick === 95500 && r.body.summary.before.price === undefined)
}

// --- the endpoint's body: a negative tick, and nothing that is not one
{
  const ask = async (body) => { const res = { headers: {}, setHeader() {}, end(t) { this.text = t } }; await buildHandler({ fields: { address: 'address', positionId: 'uint', stopTick: 'int', slippageBps: 'uint' }, answer: async () => ({ status: 200, body: {} }) })({ method: 'POST', body }, res); return res.statusCode }
  const good = { address: WHO, positionId: '53', stopTick: '-201000', slippageBps: 300 }
  check('a negative tick as text and as a number', await ask(good) === 200 && await ask({ ...good, stopTick: -201000 }) === 200 && await ask({ ...good, stopTick: 0 }) === 200)
  for (const t of ['-0', '+5', '1.5', '0x10', '', ' 5', '05', null, 1.5, '99999999', -0]) check(`stopTick ${JSON.stringify(t)} (${Object.is(t, -0) ? 'minus zero' : typeof t}): 400`, await ask({ ...good, stopTick: t }) === 400)
  check('a fifth field: 400', await ask({ ...good, x: 1 }) === 400)
}
console.log(bad ? `${bad} of ${n} checks FAILED` : `ALL ${n} CHECKS PASSED`)
process.exit(bad ? 1 : 0)
