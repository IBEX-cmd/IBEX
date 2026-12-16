// What POST /api/v1/positions answers for one wallet (docs/design_agent_api.md, section 3, "Read"): its open
// positions as the vault holds them, its gas tank, and the box's money rows. Rules of this file:
// - everything from the chain is read at ONE block, in three stages (the ids; each position; each range);
// - a value that could not be read is the word "unread", never a zero or a guess;
// - token amounts are computed here only for a pool of the built-in list, from the range's own liquidity on
//   its venue's position manager and the pool's price; a position in any other pool is listed with its
//   settings and "pool": null (an exit is never refused, so it is never hidden);
// - the box's money rows are passed on as given. `valueUsd` is the one figure priced here: the amounts above at
//   the dollar levels of the depth read this instance holds (lib/depth.js: the keeper's price rule, at most a
//   minute old, its block named in `prices`), and "unread" whenever a level is missing or the position's own
//   pool has its spot more than 200 ticks from its five-minute average (amounts at a pushed spot read too high).
import { POOLS, TOKENS } from './pools.js'
import { DIAMOND, GAS_BANK, CHAIN_ID, POSITION_MANAGERS } from './addresses.js'
import { wordAt, intAt, boolAt, addressAt, uintArray, word } from './abi.js'
import { amountsFor, averageTick, MIN_TICK, MAX_TICK } from './ticks.js'
import { quoteIs0, pricesAt } from './orient.js'
import { toUsdg, dollars, DRIFT_TICKS, WINDOW_S } from './depth.js'

export const UNREAD = 'unread'
export const SELECTORS = { userPositions: '0x613cf420', tank: '0x41087c93', minTank: '0x1fe2534c', getPosition: '0xeb02c301', stakingEnabled: '0x3c96de32',
  getStop: '0xa5a4038d', positions: '0x99fbab88', slot0: '0x3850c7bd', observe: '0x883bdbfd' }
const SEL = SELECTORS
const OBSERVE = SEL.observe + word(32n) + word(2n) + word(BigInt(WINDOW_S)) + word(0n)
export const MAX_IDS = 1000        // a wallet with more open positions than this is answered "unread"
export const MAX_DETAILED = 50     // positions read in full; the rest are listed by id only
export const MAX_RANGES = 60       // ranges read for one position
export const DEPTH_WAIT_MS = 3000      // how long an answer waits for a depth walk past its own read
export const MAX_PARKED_AGE_S = 3600   // the site's own limit (PARKED_FRESH_S): an older list is not believed
const STRATEGIES = ['spot', 'curve', 'bidAsk', 'limit']
const HEAD_WORDS = 19              // the Position struct's fields before its ranges
const BY_ID = new Map(POOLS.map((p) => [p.poolId.toLowerCase(), p]))
const arg = (v) => word(v)
const get = (r, f) => { try { return r && r.success ? f(r.data) : UNREAD } catch { return UNREAD } }
const num = (d, i, max) => { const v = wordAt(d, i); if (v > max) throw new Error('out of range'); return Number(v) }
// the vault takes any uint64 as an expiry: one past what a JSON number holds exactly is given as text
const timeAt = (d, i) => { const v = wordAt(d, i); if (v >> 64n) throw new Error('out of range'); return v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v.toString() }
const tickAt = (d, i) => { const v = intAt(d, i); if (v < BigInt(MIN_TICK) || v > BigInt(MAX_TICK)) throw new Error('not a tick'); return Number(v) }

/** getPosition's answer, strictly: the one layout the vault gives, and nothing after it. */
export function decodePosition(data) {
  if (wordAt(data, 0) !== 0x20n) throw new Error('unexpected layout')
  const w = (i) => 1 + i
  if (wordAt(data, w(17)) !== BigInt(HEAD_WORDS * 32)) throw new Error('unexpected layout')
  const n = num(data, w(HEAD_WORDS), 10_000n)
  if (data.length !== 2 + (1 + HEAD_WORDS + 1 + 5 * n) * 64) throw new Error('unexpected length')
  const strategy = num(data, w(2), 3n)
  return {
    owner: addressAt(data, w(0)),
    poolId: '0x' + wordAt(data, w(1)).toString(16).padStart(64, '0'),
    strategy: STRATEGIES[strategy],
    widthBps: num(data, w(3), (1n << 24n) - 1n),
    delaySeconds: num(data, w(4), 1n << 40n),
    autoRebalance: boolAt(data, w(5)),
    autoCompound: boolAt(data, w(6)),
    closeOnFill: boolAt(data, w(7)), expiry: timeAt(data, w(8)),     // a limit order's: 0 = no expiry
    depositTime: num(data, w(10), 1n << 40n),
    rebalances: num(data, w(11), (1n << 32n) - 1n),
    lastRebalanceTime: num(data, w(12), (1n << 32n) - 1n),
    sellSide: boolAt(data, w(16)),       // a limit order's contract side: true holds token0
    ranges: Array.from({ length: n }, (_, k) => { const at = w(HEAD_WORDS) + 1 + 5 * k; return {
      tokenId: wordAt(data, at), tickLower: tickAt(data, at + 1), tickUpper: tickAt(data, at + 2), weightBps: num(data, at + 3, 10_000n), manager: addressAt(data, at + 4) } }),
  }
}

/** getStop's answer, strictly: {tick, slippageBps, sellToken0}, or null when no stop is set (its allowance is 0). */
export function decodeStop(d) {
  if (d.length !== 2 + 3 * 64) throw new Error('unexpected length')
  const tick = tickAt(d, 0), slippageBps = num(d, 1, 65535n), sellToken0 = boolAt(d, 2)
  return slippageBps === 0 ? null : { tick, slippageBps, sellToken0 }
}
/** A stop as the answers show it: the tick, the allowance, the price there both ways and the token it sells. A
 *  limit order's stop sells what the order holds, whatever the stop's own flag says (as the vault). */
export const stopOut = (pool, st, pos) => {
  const a = (pos.strategy === 'limit' ? pos.sellSide : st.sellToken0) ? pool.token0 : pool.token1
  return { stopTick: st.tick, slippageBps: st.slippageBps, price: pricesAt(pool, st.tick), sells: { address: a, symbol: TOKENS[a].symbol, decimals: TOKENS[a].decimals } }
}

/** The box's row for an OPEN position, as given: null when the file has none for it, "unread" when the row is
 *  not what is expected or belongs to another wallet. */
const usd = (v) => (v === null || v === undefined ? null : typeof v === 'number' && Number.isFinite(v) ? v : (() => { throw new Error('not a number') })())
export function openRow(file, id, who) {
  if (!file || !Array.isArray(file.open)) return UNREAD
  const row = file.open.find((r) => r && r.id === id)
  if (!row) return null
  try {
    if (typeof row.owner !== 'string' || row.owner.toLowerCase() !== who || typeof row.priced !== 'boolean' || !Number.isInteger(row.asOf)) return UNREAD
    return { asOfBlock: row.asOf, priced: row.priced, depositUsd: usd(row.depositUsd), paidOutUsd: usd(row.paidOutUsd), gasUsd: usd(row.gasUsd), readsUsd: usd(row.readsUsd) }
  } catch { return UNREAD }
}
// how a position was closed: the four values scripts/closed_positions.py writes, and no other text. A free
// pattern here was room for a sentence aimed at a model, were the box's file ever tampered with (Auditor,
// 2026-12-15).
export const HOWS = new Set(['withdrawn', 'stop sold', 'limit filled', 'limit expired'])
/** The wallet's CLOSED positions out of the box's file. */
export function closedRows(file, who) {
  if (!file || !Array.isArray(file.positions)) return UNREAD
  const out = []
  for (const row of file.positions) {
    if (!row || typeof row.owner !== 'string' || row.owner.toLowerCase() !== who) continue
    try {
      const ok = Number.isInteger(row.id) && row.id > 0 && /^0x[0-9a-f]{64}$/.test(row.poolId) && HOWS.has(row.how)
        && Number.isInteger(row.opened) && Number.isInteger(row.closed) && typeof row.priced === 'boolean'
      if (!ok) return UNREAD
      out.push({ id: row.id, poolId: row.poolId, how: row.how, opened: row.opened, closed: row.closed, priced: row.priced,
        depositUsd: usd(row.depositUsd), receivedUsd: usd(row.receivedUsd), gasUsd: usd(row.gasUsd), readsUsd: usd(row.readsUsd), resultUsd: usd(row.resultUsd) })
    } catch { return UNREAD }
  }
  return out
}

/** The whole answer for `who` (0x + 40 hex, already checked by the endpoint). */
export async function positionsAnswer(who, { readStages, readFile, readDepth, now = Date.now, depthWaitMs = DEPTH_WAIT_MS }) {
  who = who.toLowerCase()
  let ids = UNREAD, details = []
  const stageA = () => [{ to: DIAMOND, data: SEL.userPositions + arg(BigInt(who)) }, { to: GAS_BANK, data: SEL.tank + arg(BigInt(who)) }, { to: GAS_BANK, data: SEL.minTank }]
  const stageB = ([a]) => {
    ids = get(a[0], (d) => uintArray(d, MAX_IDS))
    if (ids === UNREAD) return []
    return ids.slice(0, MAX_DETAILED).flatMap((id) => [SEL.getPosition, SEL.stakingEnabled, SEL.getStop].map((s) => ({ to: DIAMOND, data: s + arg(id) })))
  }
  const stageC = ([, b]) => {
    if (ids === UNREAD) return []
    const calls = []
    details = ids.slice(0, MAX_DETAILED).map((id, i) => {
      const p = get(b[3 * i], decodePosition)
      const pool = p === UNREAD ? undefined : BY_ID.get(p.poolId) ?? null
      const d = { id, p, pool, staking: get(b[3 * i + 1], (x) => boolAt(x, 0)),
        stop: get(b[3 * i + 2], decodeStop) }
      if (pool && p.ranges.length <= MAX_RANGES) {
        d.slot0At = calls.push({ to: pool.pool, data: SEL.slot0 }) - 1
        d.observeAt = calls.push({ to: pool.pool, data: OBSERVE }) - 1
        d.rangeAt = p.ranges.map((r) => (r.manager === POSITION_MANAGERS[pool.venue].toLowerCase()
          ? calls.push({ to: POSITION_MANAGERS[pool.venue], data: SEL.positions + arg(r.tokenId) }) - 1 : -1))
      }
      return d
    })
    return calls
  }
  // the wallet's own read waits for a depth walk three seconds at most past its own end (today's walk takes
  // about two): when the instance holds none, the walk it starts is shared by every caller (lib/depth.js), and
  // an answer that is ready long before it says "unread" for the value. Without the wait a cold instance
  // answered "unread" every time, and the walk ran on with nothing holding the function (Auditor, 2026-12-13).
  const own = readStages([stageA, stageB, stageC])
  // no timer is set once the walk has settled (it often has, before the wallet's own read ends)
  let timer, settled = false
  const late = own.then(() => {}, () => {}).then(() => (settled ? null : new Promise((f) => { timer = setTimeout(() => f(null), depthWaitMs) })))
  const [chain, file, parkedFile, depth] = await Promise.all([own, readFile('positions'), readFile('parked'),
    readDepth ? Promise.race([readDepth().catch(() => null), late]).finally(() => { settled = true; clearTimeout(timer) }) : null])
  const levels = depth && depth.levels ? depth.levels : null
  const ok = chain.status === 'ok'
  const fileOk = file.status === 'ok'
  // the parked list is believed for an hour, as on the site: a dead publisher must not read as "not parked"
  const parkedAge = parkedFile.status === 'ok' ? now() / 1000 - parkedFile.generated : NaN
  const parkedOk = parkedFile.status === 'ok' && parkedAge <= MAX_PARKED_AGE_S && parkedAge >= -3600
    && !!parkedFile.data.parked && typeof parkedFile.data.parked === 'object' && !Array.isArray(parkedFile.data.parked)
  const wei = (d) => { if (d.length !== 66) throw new Error('unexpected length'); return wordAt(d, 0).toString() }
  const c = ok ? chain.stages[2] : []
  const token = (a) => ({ address: a, symbol: TOKENS[a].symbol, decimals: TOKENS[a].decimals })
  const positions = !ok || ids === UNREAD ? UNREAD : details.map((d) => {
    const id = Number(d.id)
    const base = { id, parked: parkedOk ? Object.hasOwn(parkedFile.data.parked, String(id)) : UNREAD, money: fileOk ? openRow(file.data, id, who) : UNREAD }
    // a position that could not be read, or that the vault holds for another address, is said so and nothing more
    if (d.p === UNREAD || d.p.owner !== who) return { ...base, status: UNREAD }
    const p = d.p, pool = d.pool
    const out = { ...base, status: 'ok', poolId: p.poolId,
      pool: pool ? { pool: pool.pool, venue: pool.venue, token0: token(pool.token0), token1: token(pool.token1), tickSpacing: pool.tickSpacing } : null,
      strategy: p.strategy, widthBps: p.widthBps, delaySeconds: p.delaySeconds, autoRebalance: p.autoRebalance, autoCompound: p.autoCompound,
      staking: d.staking, stopSet: d.stop === UNREAD ? UNREAD : d.stop !== null, depositTime: p.depositTime, rebalances: p.rebalances, lastRebalanceTime: p.lastRebalanceTime,
      rangeCount: p.ranges.length }
    if (!pool) return out
    // what an order is: its side in the shown price, and how the keeper settles it (expiry null = none)
    if (p.strategy === 'limit') out.order = { side: p.sellSide === quoteIs0(pool) ? 'buy' : 'sell', closeOnFill: p.closeOnFill, expiry: p.expiry === 0 ? null : p.expiry }
    // the stop itself: null when none is set
    out.stop = d.stop === UNREAD || d.stop === null ? d.stop : stopOut(pool, d.stop, p)
    if (d.slot0At === undefined) return { ...out, tick: UNREAD, ranges: UNREAD, amount0: UNREAD, amount1: UNREAD, valueUsd: UNREAD }
    const sqrt = get(c[d.slot0At], (x) => { const v = wordAt(x, 0); if (v === 0n || v >> 160n) throw new Error('not a price'); return v })
    out.tick = get(c[d.slot0At], (x) => tickAt(x, 1))
    let sum0 = 0n, sum1 = 0n, whole = sqrt !== UNREAD
    out.ranges = p.ranges.map((r, k) => {
      // the manager's own record must be this range: the pool's two tokens and the same two ticks (an id read
      // on the wrong manager is a stranger's position, not an error); liquidity is its word 7
      const liquidity = d.rangeAt[k] < 0 ? UNREAD : get(c[d.rangeAt[k]], (x) => {
        if (addressAt(x, 2) !== pool.token0.toLowerCase() || addressAt(x, 3) !== pool.token1.toLowerCase() || tickAt(x, 5) !== r.tickLower || tickAt(x, 6) !== r.tickUpper) throw new Error('another position')
        const v = wordAt(x, 7); if (v >> 128n) throw new Error('not a liquidity'); return v })
      let amounts = UNREAD
      if (liquidity !== UNREAD && sqrt !== UNREAD) { try { amounts = amountsFor(liquidity, r.tickLower, r.tickUpper, sqrt) } catch { amounts = UNREAD } }
      if (amounts === UNREAD) whole = false; else { sum0 += amounts[0]; sum1 += amounts[1] }
      return { tokenId: r.tokenId.toString(), tickLower: r.tickLower, tickUpper: r.tickUpper,
        // a shape's only: the vault's weight for the range (what a curve's range was offered, not what it took); 0 = a range for what the shape could not hold
        ...(p.strategy === 'curve' || p.strategy === 'bidAsk' ? { weightBps: r.weightBps } : {}), liquidity: liquidity === UNREAD ? UNREAD : liquidity.toString(),
        amount0: amounts === UNREAD ? UNREAD : amounts[0].toString(), amount1: amounts === UNREAD ? UNREAD : amounts[1].toString() }
    })
    // what the ranges hold at the pool's price, in each token's smallest unit, before any exit fee; fees and
    // rewards not yet collected are not in it. Only given when every range was read.
    out.amount0 = whole ? sum0.toString() : UNREAD
    out.amount1 = whole ? sum1.toString() : UNREAD
    // the two amounts at their tokens' dollar levels: before any exit fee, without fees or rewards not yet collected
    const average = get(c[d.observeAt], (x) => { if (wordAt(x, 0) !== 64n || wordAt(x, 2) !== 2n) throw new Error('unexpected shape'); return averageTick(wordAt(x, 3), wordAt(x, 4), WINDOW_S) })
    out.valueUsd = (() => {
      if (!whole || !levels || average === UNREAD || out.tick === UNREAD || Math.abs(out.tick - average) > DRIFT_TICKS) return UNREAD
      const l0 = levels.get(pool.token0.toLowerCase()), l1 = levels.get(pool.token1.toLowerCase())
      if (typeof l0 !== 'number' || typeof l1 !== 'number') return UNREAD
      try { return dollars(toUsdg(sum0, l0) + toUsdg(sum1, l1)) } catch { return UNREAD }
    })()
    return out
  })
  return {
    chainId: CHAIN_ID,
    address: who,
    chain: ok ? { status: 'ok', block: chain.block, blockTime: chain.blockTime, source: chain.source } : { status: UNREAD, reasons: chain.reasons },
    // the wallet's tank on the gas bank, in wei
    gasTankWei: ok ? get(chain.stages[0][1], wei) : UNREAD,
    // the gas bank's own floor: with a tank under it the keeper's actions for this wallet are refused
    gasTankMinWei: ok ? get(chain.stages[0][2], wei) : UNREAD,
    positionCount: ok && ids !== UNREAD ? ids.length : UNREAD,
    // ids past the first 50, listed without detail
    moreIds: ok && ids !== UNREAD ? ids.slice(MAX_DETAILED).map((i) => i.toString()) : UNREAD,
    positions,
    money: fileOk ? { status: 'ok', generated: file.generated } : { status: UNREAD, reason: file.reason },
    // the depth read `valueUsd` took its dollar levels from: another block than `chain`, at most a minute older,
    // and it may be another endpoint's
    prices: levels ? { status: 'ok', block: depth.block, blockTime: depth.blockTime, source: depth.source } : { status: UNREAD },
    parkedList: parkedOk ? { status: 'ok', generated: parkedFile.generated } : { status: UNREAD, reason: parkedFile.status === 'ok' ? 'old' : parkedFile.reason },
    closed: fileOk ? closedRows(file.data, who) : UNREAD,
  }
}
