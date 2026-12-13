// What GET /api/v1/depth answers, and the dollar levels the positions answer takes from it
// (docs/design_agent_api.md, stage 4a). One read walks every pool of the list at ONE block:
// - a pool's depth is the dollars a trade must bring to move its price 5% (488 ticks) from its spot, the lesser
//   of up (paid in token1) and down (paid in token0), counted tick by tick through the liquidity that is really
//   there: the keeper's depth_usd (up_keeper/vaultkeeper_v2.py) and the site's depthUsd, in whole numbers,
//   without the keeper's 25,000-dollar cap;
// - a token's dollar level is the keeper's _level: through its pools with a hub (USDG, then WETH, then UP; a hub
//   only through a hub before it), each at its FIVE-MINUTE AVERAGE, the deepest of them; that pool must take
//   1,000 dollars to move 5%, else the token has NO price, and its spot must lie within 200 ticks of its own
//   average, else the price is "unread";
// - nothing here is a valuation: a pool's liquidity can leave in the next block, and an average can be moved by
//   someone who pays for five minutes of it. No build endpoint reads any of it.
import { POOLS, TOKENS } from './pools.js'
import { CHAIN_ID } from './addresses.js'
import { wordAt, intAt, word } from './abi.js'
import { sqrtRatioAtTick, averageTick, MIN_TICK, MAX_TICK } from './ticks.js'

export const UNREAD = 'unread'
export const MOVE_TICKS = 488          // 5%, the keeper's PUBLIC_PRICE_GAP_TICKS
export const WINDOW_S = 300            // the vault's own average window
export const MIN_REF_USD = 1000n       // the keeper's PUBLIC_REF_MIN_USD
export const DRIFT_TICKS = 200         // the keeper's PUBLIC_REF_DRIFT_TICKS
// this read's own limits: sized to the list's worst case (every spacing inside the move initialised), which the
// build test recomputes from the list; requests of 500 so that the worst case fits one endpoint's window
export const DEPTH_MAX_CALLS = 3200
export const DEPTH_CALLS_A_REQUEST = 500
// One stage's requests go out side by side, each may take 8 seconds and the whole read 20 (Auditor, 2026-12-13,
// measured from the Mac: six requests of 500 side by side took 3.7 to 3.9 s on publicnode and 4.1 to 4.2 s on
// the official RPC; one after another the worst case timed out on publicnode and took 6.3 to 6.9 s on the
// official RPC). publicnode's window is 5 seconds, so a worst-case walk is planned on the official RPC.
export const DEPTH_TIMEOUT_MS = 8_000, DEPTH_DEADLINE_MS = 20_000
export const KEEP_MS = 60_000, FAIL_KEEP_MS = 2_000
export const SELECTORS = { slot0: '0x3850c7bd', liquidity: '0x1a686502', observe: '0x883bdbfd', tickBitmap: '0x5339c296', ticks: '0xf30dba93' }
const SEL = SELECTORS
const OBSERVE = SEL.observe + word(32n) + word(2n) + word(BigInt(WINDOW_S)) + word(0n)
const Q96 = 1n << 96n
const low = (a) => a.toLowerCase()
const signed = (n) => word(n < 0 ? (1n << 256n) + BigInt(n) : BigInt(n))
const bySymbol = (s) => { const hit = Object.keys(TOKENS).filter((a) => TOKENS[a].symbol === s); if (hit.length !== 1) throw new Error(`the list must hold exactly one ${s}`); return low(hit[0]) }
// The hubs are looked up when a read is made, never when this file is loaded: the build endpoints load it
// through lib/positions_read.js, and a list without one of the three must not take them down (Checker,
// 2026-12-13). Such a list fails the depth read alone.
export const listHubs = () => ['USDG', 'WETH', 'UP'].map(bySymbol)
const DOLLAR = 1_000_000n      // raw USDG a dollar: its six decimals, held by depth.test.mjs

/** The tick indices (tick / spacing) a 5% walk either way can touch: [lowest, highest]. */
export function span(spot, spacing) {
  return [Math.max(Math.ceil((spot - MOVE_TICKS) / spacing), Math.ceil(MIN_TICK / spacing)), Math.min(Math.floor((spot + MOVE_TICKS) / spacing), Math.floor(MAX_TICK / spacing))]
}

/** The most calls the read can need for `pools`: three a pool, every bitmap word a move can touch and every
 *  spacing inside it initialised. */
export function worstCaseCalls(pools = POOLS) {
  return pools.reduce((sum, p) => { const n = Math.floor(2 * MOVE_TICKS / p.tickSpacing) + 1; return sum + 3 + Math.ceil(n / 256) + 1 + n }, 0)
}

/** What a move of 5% either way takes, in raw token amounts: [token0 paid to move the price DOWN, token1 paid
 *  to move it UP]. `nets`: Map of tick index -> liquidityNet for every initialised tick of the span. The walk
 *  is the keeper's: up crosses the ticks above the spot, down the spot's own lower boundary and those below;
 *  liquidity never goes under 0; the ends stop at the lowest and the highest tick. */
export function sides(spot, liquidity, spacing, nets) {
  const endUp = Math.min(spot + MOVE_TICKS, MAX_TICK), endDown = Math.max(spot - MOVE_TICKS, MIN_TICK)
  const idx = [...nets.keys()].sort((a, b) => a - b)
  const run = (up) => {
    const steps = up ? idx.filter((i) => i * spacing > spot && i * spacing <= endUp) : idx.filter((i) => i * spacing <= spot && i * spacing >= endDown).reverse()
    let at = spot, have = liquidity, cost = 0n
    for (const i of [...steps, null]) {
      const to = i === null ? (up ? endUp : endDown) : i * spacing
      const a = sqrtRatioAtTick(at), b = sqrtRatioAtTick(to)
      cost += up ? (have * (b - a)) / Q96 : (have * Q96 * (a - b)) / (a * b)
      if (i !== null) { have = up ? have + nets.get(i) : have - nets.get(i); if (have < 0n) have = 0n; at = to }
    }
    return cost
  }
  return [run(false), run(true)]
}

/** `amount` raw units of a token whose level is `level` ticks against raw USDG, in raw USDG. */
export const toUsdg = (amount, level) => { const s = sqrtRatioAtTick(level); return (amount * s * s) >> 192n }
/** Raw USDG as dollars, cut to the cent. */
export const dollars = (usdg) => Number(usdg / (DOLLAR / 100n)) / 100

/** The read and what follows from it: {answer, block, blockTime, source, levels}. `levels`: Map of token (lower case)
 *  -> its level in ticks (a number), null (no price) or "unread"; null as a whole when the chain was not read. */
export async function depthRead({ readStages, pools = POOLS, hubs = listHubs(), tokens = TOKENS, keepRaw = false }) {
  let reads, words, ticks
  const stage1 = () => { reads = new Map(); return pools.flatMap((p) => [{ to: p.pool, data: SEL.slot0 }, { to: p.pool, data: SEL.liquidity }, { to: p.pool, data: OBSERVE }]) }
  const stage2 = (done) => {
    words = []
    pools.forEach((p, i) => {
      try {
        const [s, l, o] = done[0].slice(3 * i, 3 * i + 3)
        if (!s.success || !l.success || !o.success || l.data.length !== 66) throw new Error('unread')
        const spot = intAt(s.data, 1), liquidity = wordAt(l.data, 0)
        if (wordAt(s.data, 0) === 0n || spot < BigInt(MIN_TICK) || spot > BigInt(MAX_TICK) || liquidity >> 128n) throw new Error('unread')
        if (wordAt(o.data, 0) !== 64n || wordAt(o.data, 2) !== 2n) throw new Error('unexpected shape')
        const r = { spot: Number(spot), liquidity, average: averageTick(wordAt(o.data, 3), wordAt(o.data, 4), WINDOW_S), nets: new Map(), whole: true }
        reads.set(p.pool, r)
        const [lo, hi] = span(r.spot, p.tickSpacing)
        for (let w = lo >> 8; w <= hi >> 8; w++) words.push({ p, r, w, lo, hi })
      } catch { /* this pool is unread */ }
    })
    return words.map((c) => ({ to: c.p.pool, data: SEL.tickBitmap + signed(c.w) }))
  }
  const stage3 = (done) => {
    ticks = []
    words.forEach((c, k) => {
      const a = done[1][k]
      if (!a.success || a.data.length !== 66) { c.r.whole = false; return }
      const bits = wordAt(a.data, 0)
      for (let b = 0; b < 256; b++) { const i = c.w * 256 + b; if (i >= c.lo && i <= c.hi && (bits >> BigInt(b)) & 1n) ticks.push({ p: c.p, r: c.r, i }) }
    })
    return ticks.map((c) => ({ to: c.p.pool, data: SEL.ticks + signed(c.i * c.p.tickSpacing) }))
  }
  const chain = await readStages([stage1, stage2, stage3], { maxCalls: DEPTH_MAX_CALLS, callsARequest: DEPTH_CALLS_A_REQUEST, sideBySide: true, timeoutMs: DEPTH_TIMEOUT_MS, deadlineMs: DEPTH_DEADLINE_MS })
  const ok = chain.status === 'ok'
  const token = (a) => { const k = Object.keys(tokens).find((x) => low(x) === low(a)); return { address: k, symbol: tokens[k].symbol, decimals: tokens[k].decimals } }
  const head = { chainId: CHAIN_ID, chain: ok ? { status: 'ok', block: chain.block, blockTime: chain.blockTime, source: chain.source } : { status: UNREAD, reasons: chain.reasons },
    moveTicks: MOVE_TICKS, averageSeconds: WINDOW_S, minPriceDepthUsd: Number(MIN_REF_USD) }
  if (!ok) {
    return { block: null, blockTime: null, source: null, levels: null, answer: { ...head,
      tokens: Object.keys(tokens).map((a) => ({ ...token(a), priced: UNREAD })),
      pools: pools.map((p) => ({ poolId: p.poolId, pool: p.pool, depthUsd: UNREAD, reason: 'pool unread' })) } }
  }
  ticks.forEach((c, k) => {
    const a = chain.stages[2][k]
    // liquidityNet is the second word on both venues, a signed 128-bit number
    try { if (!a.success || a.data.length < 2 + 2 * 64) throw new Error('unread'); const net = intAt(a.data, 1); if (net >= 1n << 127n || net < -(1n << 127n)) throw new Error('not a net'); c.r.nets.set(c.i, net) } catch { c.r.whole = false }
  })
  const readOf = (p) => { const r = reads.get(p.pool); return r && r.whole ? r : UNREAD }
  const rank = (t) => hubs.indexOf(t)
  const has = (p, t) => low(p.token0) === t || low(p.token1) === t
  // the pool's hub: its token that comes first among the hubs
  const hubOf = (p) => [low(p.token0), low(p.token1)].filter((t) => rank(t) >= 0).sort((a, b) => rank(a) - rank(b))[0] ?? null
  const depths = new Map(), levelsSeen = new Map()
  /** {level, pool} | {none: true} | {unread: true} */
  const levelOf = (t) => {
    if (levelsSeen.has(t)) return levelsSeen.get(t)
    const out = (() => {
      if (rank(t) === 0) return { level: 0, pool: null }
      let best = null
      for (const p of pools) {
        const hub = hubOf(p)
        if (!has(p, t) || hub === null || hub === t || (rank(t) >= 0 && rank(hub) >= rank(t))) continue
        const base = levelOf(hub)
        if (base.unread) return { unread: true }
        if (base.none) continue
        const r = readOf(p), d = depthOf(p)
        // a candidate that could not be read gives no verdict on which is deepest
        if (r === UNREAD || d.usdg === undefined) return { unread: true }
        const level = low(p.token0) === t ? base.level + r.average : base.level - r.average
        // a level outside the tick range cannot be counted with: unread, here and for every pool that uses it
        if (level < MIN_TICK || level > MAX_TICK) return { unread: true }
        if (!best || d.usdg > best.usdg) best = { usdg: d.usdg, level, r, pool: p.pool }
      }
      // the floor first, as the keeper: a pool too thin to be a reference decides nothing, moving or not
      if (!best || best.usdg < MIN_REF_USD * DOLLAR) return { none: true }
      if (Math.abs(best.r.average - best.r.spot) > DRIFT_TICKS) return { unread: true }
      return { level: best.level, pool: best.pool }
    })()
    levelsSeen.set(t, out)
    return out
  }
  /** {usdg} | {reason} */
  function depthOf(p) {
    if (depths.has(p.pool)) return depths.get(p.pool)
    const out = (() => {
      const r = readOf(p)
      if (r === UNREAD) return { reason: 'pool unread' }
      const t0 = low(p.token0), t1 = low(p.token1), hub = hubOf(p)
      let l0, l1
      if (hub !== null) {
        // the hub at its level, the other token at the hub's level and THIS pool's own average
        const base = levelOf(hub)
        if (base.unread) return { reason: 'price unread' }
        if (base.none) return { reason: 'no price' }
        if (hub === t1) { l1 = base.level; l0 = base.level + r.average } else { l0 = base.level; l1 = base.level - r.average }
      } else {
        const a = levelOf(t0), b = levelOf(t1)
        if (a.unread || b.unread) return { reason: 'price unread' }
        if (a.none || b.none) return { reason: 'no price' }
        l0 = a.level; l1 = b.level
      }
      try {
        const [down, up] = sides(r.spot, r.liquidity, p.tickSpacing, r.nets)
        const d = toUsdg(down, l0), u = toUsdg(up, l1)
        return { usdg: d < u ? d : u, l0, l1 }
      } catch { return { reason: 'price unread' } }
    })()
    depths.set(p.pool, out)
    return out
  }
  const levels = new Map()
  const tokenRows = Object.keys(tokens).map((a) => {
    const l = levelOf(low(a))
    levels.set(low(a), l.unread ? UNREAD : l.none ? null : l.level)
    return { ...token(a), ...(l.unread ? { priced: UNREAD } : l.none ? { priced: false } : { priced: true, pricedThrough: l.pool }) }
  })
  const poolRows = pools.map((p) => {
    const r = readOf(p), d = depthOf(p)
    return { poolId: p.poolId, pool: p.pool,
      ...(d.usdg !== undefined ? { depthUsd: dollars(d.usdg) } : { depthUsd: UNREAD, reason: d.reason }),
      spotTick: r === UNREAD ? UNREAD : r.spot, averageTick: r === UNREAD ? UNREAD : r.average,
      spotMinusAverageTicks: r === UNREAD ? UNREAD : r.spot - r.average }
  })
  const out = { block: chain.block, blockTime: chain.blockTime, source: chain.source, levels, answer: { ...head, tokens: tokenRows, pools: poolRows } }
  // for tools/depth_check: what each pool's figure was made from, and every raw answer the walk read
  if (keepRaw) {
    out.raw = pools.map((p, i) => {
      const r = readOf(p), d = depthOf(p), calls = {}
      words.forEach((c, k) => { if (c.p === p) calls[SEL.tickBitmap + signed(c.w)] = chain.stages[1][k].data })
      ticks.forEach((c, k) => { if (c.p === p) calls[SEL.ticks + signed(c.i * p.tickSpacing)] = chain.stages[2][k].data })
      return r === UNREAD || d.usdg === undefined ? { pool: p.pool, skipped: true }
        : { pool: p.pool, spacing: p.tickSpacing, spot: r.spot, liquidity: r.liquidity.toString(), l0: d.l0, l1: d.l1, usdg: d.usdg.toString(), calls }
    })
  }
  return out
}

// One depth read serves every caller of this instance for a minute (a failed one two seconds), and callers
// at once share it: the endpoint and the positions answer both come here.
let kept = null, running = null
export function keptDepth({ readStages, now = Date.now }) {
  if (kept && now() - kept.at < kept.ms) return Promise.resolve(kept.value)
  running ??= depthRead({ readStages })
    .then((value) => { kept = { at: now(), ms: value.levels ? KEEP_MS : FAIL_KEEP_MS, value }; return value })
    .finally(() => { running = null })
  return running
}
export const _forget = () => { kept = null; running = null }
