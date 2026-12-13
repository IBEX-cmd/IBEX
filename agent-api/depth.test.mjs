// lib/depth.js on made-up chains. No network: part of npm run build.
import { depthRead, keptDepth, _forget, sides, span, toUsdg, worstCaseCalls, listHubs, SELECTORS, UNREAD, MOVE_TICKS, DEPTH_MAX_CALLS, DEPTH_CALLS_A_REQUEST, DEPTH_TIMEOUT_MS, DEPTH_DEADLINE_MS, KEEP_MS, FAIL_KEEP_MS } from './lib/depth.js'
import { POOLS, TOKENS } from './lib/pools.js'
import { MAX_CALLS } from './lib/rpc.js'
import { word } from './lib/abi.js'
import { MIN_TICK, MAX_TICK } from './lib/ticks.js'

let n = 0, fails = 0
const check = (name, ok, detail = '') => { n++; if (!ok) { fails++; console.log(`FAIL  ${name} ${detail}`) } }
const two = (v) => word(v < 0n ? (1n << 256n) + v : v)
const W = (...ws) => ({ success: true, data: '0x' + ws.map((w) => two(BigInt(w))).join('') })
const FAIL = { success: false, data: '0x' }
const arg = (data) => { const v = BigInt('0x' + data.slice(10, 74)); return Number(v >> 255n ? v - (1n << 256n) : v) }
// made-up tokens and pools: USDG, WETH, UP are the hubs; T, Y and Z are not
const A = (k) => '0x' + String(k).repeat(40)
const USDG = A(1), WETH = A(2), UP = A(3), T = A(4), Y = A(5), Z = A(6)
const tokens = { [USDG]: { symbol: 'USDG', decimals: 6 }, [WETH]: { symbol: 'WETH', decimals: 18 }, [UP]: { symbol: 'UP', decimals: 18 }, [T]: { symbol: 'T', decimals: 6 }, [Y]: { symbol: 'Y', decimals: 6 }, [Z]: { symbol: 'Z', decimals: 6 } }
const hubs = [USDG, WETH, UP]
const pool = (k, token0, token1, tickSpacing = 10) => ({ poolId: '0x' + 'a'.repeat(62) + String(k).padStart(2, '0'), pool: '0x' + 'b'.repeat(38) + String(k).padStart(2, '0'), token0, token1, tickSpacing })
/** a chain from {pool address: {spot, liquidity, average = spot, nets = {tick: net}, bad}} */
function chainOf(state, { head = true } = {}) {
  const log = { calls: 0, opts: null, reads: 0 }
  const answer = (c) => {
    const s = state[c.to], sel = c.data.slice(0, 10)
    if (!s) return FAIL
    if (sel === SELECTORS.slot0) return s.bad === 'slot0' ? FAIL : W(1n << 96n, s.spot, 0, 1, 1, 0, 1)
    if (sel === SELECTORS.liquidity) return W(s.liquidity)
    if (sel === SELECTORS.observe) { const avg = s.average ?? s.spot; return W(64, 160, 2, 0, avg * 300, 2, 0, 0) }
    const spacing = s.spacing
    if (sel === SELECTORS.tickBitmap) {
      if (s.bad === 'word') return FAIL
      let bits = 0n
      for (const t of Object.keys(s.nets ?? {})) { const i = Math.floor(Number(t) / spacing); if (i >> 8 === arg(c.data)) bits |= 1n << BigInt(i & 255) }
      return s.allBits ? W((1n << 256n) - 1n) : W(bits)
    }
    if (sel === SELECTORS.ticks) return s.bad === 'tick' ? FAIL : W(0, s.allBits ? 0 : s.nets[arg(c.data)], 0, 0, 0, 0)
    return FAIL
  }
  const readStages = async (stages, opts) => {
    log.reads++; log.opts = opts
    if (!head) return { status: 'unread', reasons: ['publicnode: failed', 'official: failed'] }
    const done = []
    for (const st of stages) { const calls = st(done); log.calls += calls.length; done.push(calls.map(answer)) }
    return { status: 'ok', block: 500, blockTime: 1_797_000_000, source: 'publicnode', stages: done }
  }
  return { readStages, log }
}
const run = async (pools, state, o) => { for (const p of pools) if (state[p.pool]) state[p.pool].spacing = p.tickSpacing; const c = chainOf(state, o); return { ...(await depthRead({ readStages: c.readStages, pools, hubs, tokens })), log: c.log } }
const rowOf = (out, p) => out.answer.pools.find((x) => x.pool === p.pool)
const tok = (out, a) => out.answer.tokens.find((x) => x.address === a)
const L = 10n ** 18n
// in floating point, as the keeper counts: liquidity l held from tick a to tick b
const up = (l, a, b) => l * (1.0001 ** (b / 2) - 1.0001 ** (a / 2)), down = (l, a, b) => l * (1 / 1.0001 ** (b / 2) - 1 / 1.0001 ** (a / 2))
const near = (x, y, rel = 1e-9) => Math.abs(x - y) <= Math.max(0.02, rel * Math.abs(y))

{
  // one pool of T with USDG, the same liquidity all the way, price 1
  const p = pool(1, T, USDG)
  const out = await run([p], { [p.pool]: { spot: 0, liquidity: L } })
  const want = Math.min(up(1e18, 0, 488), down(1e18, 0, -488)) / 1e6
  check('even liquidity: the lesser of the two sides, as the keeper counts it', near(rowOf(out, p).depthUsd, want), `${rowOf(out, p).depthUsd} ${want}`)
  check('the answer names its block and time, the move and the floor', out.answer.chain.block === 500 && out.answer.chain.blockTime === 1_797_000_000 && out.answer.moveTicks === 488 && out.answer.averageSeconds === 300 && out.answer.minPriceDepthUsd === 1000)
  check('the spot, the average and their gap are served', rowOf(out, p).spotTick === 0 && rowOf(out, p).averageTick === 0 && rowOf(out, p).spotMinusAverageTicks === 0)
  check('T is priced through that pool, USDG through none', tok(out, T).priced === true && tok(out, T).pricedThrough === p.pool && tok(out, USDG).priced === true && tok(out, USDG).pricedThrough === null && out.levels.get(T) === 0 && out.levels.get(USDG) === 0)
  check('the read is made with its own limits', out.log.opts.maxCalls === DEPTH_MAX_CALLS && out.log.opts.callsARequest === DEPTH_CALLS_A_REQUEST && out.log.opts.sideBySide === true && out.log.opts.timeoutMs === DEPTH_TIMEOUT_MS && out.log.opts.deadlineMs === DEPTH_DEADLINE_MS && out.source === 'publicnode' && out.log.calls === 3 + span(0, 10).reduce((lo, hi) => (hi >> 8) - (lo >> 8) + 1))
  check('a token with no pool has no price, not an unread one', tok(out, Z).priced === false && out.levels.get(Z) === null)

  // the same liquidity as ONE position a single spacing wide
  const spike = await run([p], { [p.pool]: { spot: 5, liquidity: L, nets: { 0: L, 10: -L } } })
  // token0 is counted at the pool's own average, 5 ticks here
  const wantSpike = Math.min(up(1e18, 5, 10), down(1e18, 5, 0) * 1.0001 ** 5) / 1e6
  check('a spike one spacing wide does not read as depth across the move', near(rowOf(spike, p).depthUsd, wantSpike) && rowOf(spike, p).depthUsd < rowOf(out, p).depthUsd / 50, `${rowOf(spike, p).depthUsd} ${wantSpike}`)
  check('a pool prices its token while it is over the floor, spike or not', tok(spike, T).priced === true)

  // nothing below the price
  const drained = await run([p], { [p.pool]: { spot: 5, liquidity: 0n, nets: { 10: L, 400: -L } } })
  check('a side that costs nothing reads 0, a number', rowOf(drained, p).depthUsd === 0 && tok(drained, T).priced === false)
  const oneWay = await run([p], { [p.pool]: { spot: 15, liquidity: L, nets: { 10: L, 400: -L } } })
  check('liquidity that ends on the way is counted to its end only', near(rowOf(oneWay, p).depthUsd, Math.min(up(1e18, 15, 400), down(1e18, 15, 10) * 1.0001 ** 15) / 1e6))
  const steps = await run([p], { [p.pool]: { spot: 0, liquidity: L, nets: { 100: L, 200: -2n * L, [-100]: -L } } })
  check('each initialised tick changes what is held from there on', near(rowOf(steps, p).depthUsd, Math.min(up(1e18, 0, 100) + up(2e18, 100, 200), down(1e18, 0, -100) + down(2e18, -100, -488)) / 1e6), String(rowOf(steps, p).depthUsd))
}
{
  // the walk itself, at the spot's own boundary and at the ends of the tick range
  const [d0, u0] = sides(0, L, 10, new Map([[0, L]]))
  check('a spot on a tick: going down crosses that tick first, at no cost', d0 === 0n && u0 > 0n)
  const [d1, u1] = sides(MIN_TICK + 100, L, 10, new Map())
  const [d2, u2] = sides(MAX_TICK - 100, L, 10, new Map())
  check('the walk stops at the lowest and the highest tick, with no throw', d1 > 0n && u1 >= 0n && d2 >= 0n && u2 > 0n)
  check('the span stops there too', span(MIN_TICK + 100, 10)[0] === Math.ceil(MIN_TICK / 10) && span(MAX_TICK - 100, 10)[1] === Math.floor(MAX_TICK / 10) && span(-5, 10)[0] === -49 && span(-5, 10)[1] === 48)
  check('a level of 0 is one for one, and a level out of range throws', toUsdg(12345n, 0) === 12345n && (() => { try { toUsdg(1n, MAX_TICK + 1); return false } catch { return true } })())
  const p = pool(1, T, USDG)
  const low = await run([p], { [p.pool]: { spot: MIN_TICK + 100, liquidity: L } })
  check('a pool at the lowest ticks is read without a throw', typeof rowOf(low, p).depthUsd === 'number')
}
{
  // the floor: a thin pool gives no price
  const thin = pool(1, T, USDG), bare = pool(2, T, Y), deep = pool(3, T, USDG, 60)
  const few = 10n ** 9n      // about 24 dollars to move 5%
  let out = await run([thin, bare], { [thin.pool]: { spot: 0, liquidity: few }, [bare.pool]: { spot: 0, liquidity: L } })
  check('a pool under 1,000 dollars gives its token no price', rowOf(out, thin).depthUsd < 1000 && rowOf(out, thin).depthUsd > 1 && tok(out, T).priced === false && out.levels.get(T) === null)
  check('its own depth is still served: the hub prices it', typeof rowOf(out, thin).depthUsd === 'number')
  check('a pool with no hub and an unpriced token: unread, and named as no price', rowOf(out, bare).depthUsd === UNREAD && rowOf(out, bare).reason === 'no price' && rowOf(out, bare).spotTick === 0)
  out = await run([thin, bare, deep], { [thin.pool]: { spot: 0, liquidity: few }, [bare.pool]: { spot: 0, liquidity: L }, [deep.pool]: { spot: 100, liquidity: L } })
  check('with two candidates the deepest prices the token, at its own average', tok(out, T).pricedThrough === deep.pool && out.levels.get(T) === 100 && out.levels.get(Y) === null)
  // drift: the price pool's spot is far from its own average
  out = await run([deep, bare], { [deep.pool]: { spot: 0, average: 201, liquidity: L }, [bare.pool]: { spot: 0, liquidity: L } })
  check('a price pool more than 200 ticks from its average: the price is unread', tok(out, T).priced === UNREAD && out.levels.get(T) === UNREAD && rowOf(out, bare).reason === 'price unread' && typeof rowOf(out, deep).depthUsd === 'number' && rowOf(out, deep).spotMinusAverageTicks === -201)
  out = await run([deep], { [deep.pool]: { spot: 0, average: 200, liquidity: L } })
  check('at 200 ticks it still prices', tok(out, T).priced === true && out.levels.get(T) === 200)
  // a thin pool that has drifted is thin first: no price, not unread (the keeper's order)
  out = await run([thin], { [thin.pool]: { spot: 0, average: 500, liquidity: few } })
  check('thin comes before drifted', tok(out, T).priced === false)
}
{
  // the hubs in their order
  const wu = pool(1, WETH, USDG), tw = pool(2, T, WETH), uw = pool(3, UP, WETH), yu = pool(4, Y, UP), zy = pool(5, Z, Y)
  const big = 10n ** 24n
  const st = { [wu.pool]: { spot: -200000, liquidity: big }, [tw.pool]: { spot: 50000, liquidity: big }, [uw.pool]: { spot: -1000, liquidity: big }, [yu.pool]: { spot: 300, liquidity: 10n ** 30n }, [zy.pool]: { spot: 7, liquidity: 10n ** 30n } }
  let out = await run([wu, tw, uw, yu, zy], st)
  check('WETH through USDG, T and UP through WETH, Y through UP', out.levels.get(WETH) === -200000 && out.levels.get(T) === -150000 && out.levels.get(UP) === -201000 && out.levels.get(Y) === -200700)
  check('a token with no hub pool has no price, and its pool no figure', out.levels.get(Z) === null && rowOf(out, zy).reason === 'no price')
  check('a pool of two hubs counts by the hub that comes first', near(rowOf(out, uw).depthUsd, Math.min(up(1e24, -1000, -512) * 1.0001 ** -200000, down(1e24, -1000, -1488) * 1.0001 ** -201000) / 1e6, 1e-6))
  // token1 is the unpriced side here: WETH is token1, T token0; and the other way round
  const wt = pool(6, WETH, T)
  out = await run([wu, wt], { [wu.pool]: { spot: -200000, liquidity: big }, [wt.pool]: { spot: -50000, liquidity: big } })
  check('the level of a token1 is the hub\'s less the average', out.levels.get(T) === -150000)
  // a level past the tick range: unread for the token and for a pool that would count with it
  out = await run([wu, tw], { [wu.pool]: { spot: 880000, liquidity: big }, [tw.pool]: { spot: 10000, liquidity: big } })
  check('a level outside the tick range is unread, never a price', out.levels.get(WETH) === 880000 && out.levels.get(T) === UNREAD && tok(out, T).priced === UNREAD && rowOf(out, tw).reason === 'price unread')
  // WETH is never priced through UP or T
  out = await run([tw, uw], { [tw.pool]: { spot: 0, liquidity: big }, [uw.pool]: { spot: 0, liquidity: big } })
  check('a hub is priced only through a hub before it', out.levels.get(WETH) === null && out.levels.get(T) === null && out.levels.get(UP) === null && rowOf(out, tw).reason === 'no price')
  // an unread hub makes everything behind it unread
  out = await run([wu, tw], { [wu.pool]: { spot: -200000, average: -200500, liquidity: big }, [tw.pool]: { spot: 0, liquidity: big } })
  check('a drifted hub pool: the hub and what hangs on it are unread', out.levels.get(WETH) === UNREAD && out.levels.get(T) === UNREAD && rowOf(out, tw).reason === 'price unread' && typeof rowOf(out, wu).depthUsd === 'number')
}
{
  // reads that fail
  const p = pool(1, T, USDG), q = pool(2, Y, USDG)
  for (const bad of ['slot0', 'word', 'tick']) {
    const out = await run([p, q], { [p.pool]: { spot: 0, liquidity: L, nets: { 100: -L / 2n }, bad }, [q.pool]: { spot: 0, liquidity: L } })
    check(`a failed ${bad} read: that pool is unread, its token's price is unread, the other pool is whole`, rowOf(out, p).depthUsd === UNREAD && rowOf(out, p).reason === 'pool unread' && tok(out, T).priced === UNREAD && typeof rowOf(out, q).depthUsd === 'number' && tok(out, Y).priced === true)
    check('  and none of its ticks is served', rowOf(out, p).spotTick === UNREAD && rowOf(out, p).averageTick === UNREAD && rowOf(out, p).spotMinusAverageTicks === UNREAD)
  }
  const out = await run([p, q], { [p.pool]: { spot: 0, liquidity: L }, [q.pool]: { spot: 0, liquidity: L } }, { head: false })
  check('the chain unread: everything unread, the reasons passed on, no levels', out.answer.chain.status === UNREAD && out.answer.chain.reasons.length === 2 && out.levels === null && out.answer.pools.every((x) => x.depthUsd === UNREAD && x.reason === 'pool unread') && out.answer.tokens.every((t) => t.priced === UNREAD))
}
{
  // the budget, on the real list
  check('the three hubs are the keeper\'s, in its order', listHubs().join() === ['0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168', '0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73', '0x57C0E45cB534413D1C20A4240955d6bB250BB4F1'].map((a) => a.toLowerCase()).join())
  check('a dollar is a million raw USDG', TOKENS[Object.keys(TOKENS).find((a) => a.toLowerCase() === listHubs()[0])].decimals === 6)
  check('the list\'s worst case fits this read\'s own limit (a rebuilt list that passes it fails here)', worstCaseCalls() <= DEPTH_MAX_CALLS && worstCaseCalls() > MAX_CALLS, String(worstCaseCalls()))
  // every pool at tick 0 with every bit of every word set: no more calls than the worst case
  const state = Object.fromEntries(POOLS.map((p) => [p.pool, { spot: 3, liquidity: L, allBits: true, spacing: p.tickSpacing }]))
  const c = chainOf(state)
  const out = await depthRead({ readStages: c.readStages })
  check('every tick initialised: the calls stay within the worst case', c.log.calls <= worstCaseCalls() && c.log.calls > worstCaseCalls() - 2 * POOLS.length, `${c.log.calls} ${worstCaseCalls()}`)
  check('the real list: a row for each pool and each token, in the list\'s order', out.answer.pools.length === POOLS.length && out.answer.pools.every((x, i) => x.poolId === POOLS[i].poolId && x.pool === POOLS[i].pool) && out.answer.tokens.length === Object.keys(TOKENS).length)
  check('nothing in the answer but numbers, words and addresses', !/null|NaN|Infinity/.test(JSON.stringify(out.answer).replace(/"pricedThrough":null/g, '')))
}
{
  // one read a minute for every caller of the instance
  const p = POOLS[0]
  let t = 1_000_000
  const state = Object.fromEntries(POOLS.map((q) => [q.pool, { spot: 0, liquidity: L, spacing: q.tickSpacing }]))
  let c = chainOf(state)
  _forget()
  const [a, b] = await Promise.all([keptDepth({ readStages: c.readStages, now: () => t }), keptDepth({ readStages: c.readStages, now: () => t })])
  check('callers at once share one read', c.log.reads === 1 && a === b && a.levels !== null && a.answer.pools[0].pool === p.pool)
  t += KEEP_MS - 1; await keptDepth({ readStages: c.readStages, now: () => t })
  check('kept for a minute', c.log.reads === 1)
  t += 1; await keptDepth({ readStages: c.readStages, now: () => t })
  check('and read again after it', c.log.reads === 2)
  _forget(); c = chainOf(state, { head: false })
  const f = await keptDepth({ readStages: c.readStages, now: () => t })
  t += FAIL_KEEP_MS - 1; await keptDepth({ readStages: c.readStages, now: () => t })
  check('a failed read is kept two seconds', c.log.reads === 1 && f.levels === null)
  t += 1; await keptDepth({ readStages: c.readStages, now: () => t })
  check('and no longer', c.log.reads === 2)
  _forget()
}
console.log(fails ? `${fails} of ${n} checks FAILED` : `ALL ${n} CHECKS PASSED`)
process.exit(fails ? 1 : 0)
