// The panic sell of a band and the stop of a sell order (docs/design_agent_expert.md, section 4): one
// transaction each, setStop on the vault, for the caller's own position. Setting one is refused whenever a check
// fails or could not be read. Taking one off is refused only on what a successful read says, like a withdrawal.
// Below, above, sell and buy mean the SHOWN price here; lib/orient.js turns them into ticks.
import { CHAIN_ID, DIAMOND, GAS_BANK, MULTICALL3, POSITION_MANAGERS } from './addresses.js'
import { POOLS, TOKENS } from './pools.js'
import { word, wordAt, intAt, boolAt, addressAt } from './abi.js'
import { setStopTx, clearStopTx, responseShape, MIN_STOP_BPS, MAX_STOP_BPS } from './build.js'
import { decodePosition, decodeStop, stopOut, MAX_PARKED_AGE_S } from './positions_read.js'
import { revertName, WHAT_OK_DOES_NOT_MEAN, UNREAD } from './withdraw_build.js'
import { refuse, judged, simsOf, whyCheck } from './settings_build.js'
import { amountsFor, averageTick, sqrtRatioAtTick, MIN_TICK, MAX_TICK } from './ticks.js'
import { quoteIs0, roles, belowRange, shownBelow, pricesAt, fallPercent } from './orient.js'

export const SELECTORS = { getPosition: '0xeb02c301', getStop: '0xa5a4038d', paused: '0x5c975abb', exitFeeBps: '0x57b17a52', approvedPools: '0x35d75781',
  stopConfig: '0xd64beba2', zapRoute: '0xf04dbf60', tank: '0x41087c93', minTank: '0x1fe2534c', getEthBalance: '0x4d2301cc', slot0: '0x3850c7bd', observe: '0x883bdbfd',
  fee: '0xddca3f43', liquidity: '0x1a686502', positions: '0x99fbab88', tickBitmap: '0x5339c296', ticks: '0xf30dba93' }
const SEL = SELECTORS
export const PRICE_MARGIN_TICKS = 100      // a stop this near the price (about 1%) is refused, at any tick spacing
export const WARN_EDGE_TICKS = 100, WARN_PRICE_TICKS = 300, WARN_BPS = 300, WARN_OVER_FEE_BPS = 100
export const MAX_WORDS = 60, MAX_TICKS_READ = 600     // the depth walk's own limits: past them the depth is unread
const WINDOW_S = 300
const OBSERVE = SEL.observe + word(32n) + word(2n) + word(BigInt(WINDOW_S)) + word(0n)
const BY_ID = new Map(POOLS.map((p) => [p.poolId.toLowerCase(), p]))
const ZERO = '0x' + '0'.repeat(40), Q96 = 1n << 96n
const get = (r, f) => { try { return r && r.success ? f(r.data) : UNREAD } catch { return UNREAD } }
const exact = (d, n) => { if (d.length !== 2 + n * 64) throw new Error('unexpected length') }
const one = (d) => { exact(d, 1); return wordAt(d, 0) }
const tickAt = (d, i) => { const v = intAt(d, i); if (v < BigInt(MIN_TICK) || v > BigInt(MAX_TICK)) throw new Error('not a tick'); return Number(v) }
const signed = (n) => word(BigInt.asUintN(256, BigInt(n)))
const token = (a) => ({ address: a, symbol: TOKENS[a].symbol, decimals: TOKENS[a].decimals })

// The notes of the two answers. The owner approves this wording.
export const STOP_NOTES = {
  what: 'When the pool\'s live price and its five-minute average have both fallen to this price, IBEX\'s keeper closes the position, sells what it guards for the quote token and pays the owner. It is a sale, usually at a loss.',
  floor: 'The sale is never made for less than the allowance under the price at the moment of the sale. That is not a floor under this figure: if the price is lower by then, the sale pays less, with no lower limit.',
  whatUp: 'This stop works the other way round. This API cannot set one, only change its allowance or take it off: when the pool\'s live price and its five-minute average have both risen to this price, IBEX\'s keeper closes the position, sells the quote token it holds for the base token and pays the owner.',
  floorUp: 'The sale is never made for less than the allowance under the price at the moment of the sale. That is not a floor under this figure: if the base token costs more by then, the sale pays less of it, with no lower limit.',
  wait: 'It can wait. If the pool cannot take the sale within the allowance, nothing is sold and the keeper tries again. It also waits while the vault is paused, the pool delisted, the gas tank under its minimum or the position parked, and up to a day after a daily ceiling of keeper actions.',
  soon: 'Send this soon. The call has no deadline, and the vault decides which token the stop sells from where the band is when the call lands. Afterwards read `stop.sells` in the positions answer: if it does not name the token in `sells` here, take the stop off with `stop-clear`.',
  soonOrder: 'Send this soon: the call has no deadline.',
  stays: 'This price does not move when the keeper moves the band. After a move, check that it is still where you want it.',
  guards: 'Only the token named in `sells` is sold. Anything else the position holds at that moment is paid out as it is.',
  past: 'The price is at or past this stop already: the keeper can sell as soon as its next cycle, if the pool can take the sale.',
}
export const CLEAR_NOTES = {
  off: 'With the stop off, the keeper no longer closes this position at that price. `before` holds what it was. Setting it again is a new stop and is judged as one: it is refused when the price is past it or within 1% of it, or when it is not below the position.',
}

const yours = (pos, who) => {
  if (pos === UNREAD) return 'the position could not be read: no stop is set from an unread answer'
  if (pos.owner === ZERO) return 'no such position, or already closed'
  if (pos.owner !== who) return 'the position belongs to another address'
  if (!BY_ID.get(pos.poolId)) return 'the position is in a pool outside this API\'s list'
  if ((pos.strategy !== 'spot' && pos.strategy !== 'limit') || pos.ranges.length !== 1) return 'a stop is for a plain band or a limit order only'
  return null
}
/** What can be sold from `start`, in raw units of the token sold, before the price has moved `room` ticks further
 *  (down when token0 is sold, else up), through every other holder's liquidity: the position's own is left out,
 *  since the vault takes it out before it sells. `nets`: Map tick -> liquidityNet of every initialised tick from the
 *  spot to the end of the walk. */
export function saleRoom({ spot, liquidity, nets, own, ownLower, ownUpper, start, room, sellToken0 }) {
  const net = new Map(nets)
  net.set(ownLower, (net.get(ownLower) ?? 0n) - own); net.set(ownUpper, (net.get(ownUpper) ?? 0n) + own)
  let have = liquidity - (spot >= ownLower && spot < ownUpper ? own : 0n)
  for (const [t, v] of net) { if (t > spot && t <= start) have += v; else if (t <= spot && t > start) have -= v }
  const end = sellToken0 ? Math.max(start - room, MIN_TICK) : Math.min(start + room, MAX_TICK)
  const on = [...net.keys()].filter((t) => (sellToken0 ? t <= start && t > end : t > start && t < end)).sort((a, b) => (sellToken0 ? b - a : a - b))
  let at = start, sum = 0n
  for (const t of [...on, end]) {
    const a = sqrtRatioAtTick(at), b = sqrtRatioAtTick(t), l = have > 0n ? have : 0n
    sum += sellToken0 ? (l * Q96 * (a - b)) / (a * b) : (l * (b - a)) / Q96
    if (t !== end) have += sellToken0 ? -net.get(t) : net.get(t)
    at = t
  }
  return sum
}

/** The depth walk's first stage: the bitmap words from the spot to the end of the sale's room. null = not walked. */
export function depthPlan(pool, { spot, start, room, sell0 }) {
  if (room < 1) return null
  const end = sell0 ? Math.max(start - room, MIN_TICK) : Math.min(start + room, MAX_TICK)
  const lo = Math.floor(Math.min(spot, end) / pool.tickSpacing), hi = Math.floor(Math.max(spot, end) / pool.tickSpacing), words = []
  for (let w = lo >> 8; w <= hi >> 8; w++) words.push(w)
  return words.length > MAX_WORDS ? null : { room, lo, hi, words, at: null }
}
export const depthWords = (pool, walk) => walk.words.map((w) => ({ to: pool.pool, data: SEL.tickBitmap + signed(w) }))
/** Its second stage: the ticks set in those words. walk.at stays null when a word is unread or they are too many. */
export function depthTicks(pool, walk, words) {
  const at = []
  walk.at = null
  for (const [k, w] of walk.words.entries()) {
    const bits = get(words[k], one)
    if (bits === UNREAD) return []
    for (let i = 0; i < 256; i++) { const t = w * 256 + i; if (t >= walk.lo && t <= walk.hi && (bits >> BigInt(i)) & 1n) at.push(t * pool.tickSpacing) }
  }
  if (at.length > MAX_TICKS_READ) return []
  walk.at = at
  return at.map((t) => ({ to: pool.pool, data: SEL.ticks + signed(t) }))
}
/** Map tick -> liquidityNet from the second stage's answers, or null when one is unread. */
export function depthNets(walk, d) {
  const nets = new Map()
  walk.at.forEach((t, k) => nets.set(t, get(d[k], (x) => { if (x.length < 2 + 2 * 64) throw new Error('short'); const v = intAt(x, 1); if (v >= 1n << 127n || v < -(1n << 127n)) throw new Error('not a net'); return v })))
  return [...nets.values()].includes(UNREAD) ? null : nets
}

export async function stopSetAnswer(req, { readAndSimulate, readFile, now = Date.now }) {
  const who = req.address.toLowerCase(), id = BigInt(req.positionId), stopTick = Number(req.stopTick), bps = Number(req.slippageBps)
  if (id === 0n) return refuse(400, 'positionId: not a position')
  if (!(stopTick >= MIN_TICK && stopTick <= MAX_TICK)) return refuse(422, 'stopTick must be from -887272 to 887272')
  if (!(bps >= MIN_STOP_BPS && bps <= MAX_STOP_BPS)) return refuse(422, 'slippageBps must be from 10 to 1000')
  const tx = setStopTx({ positionId: id, stopTick, slippageBps: bps })
  let pos = UNREAD, pool = null, why = null, was = UNREAD, f = null, walk = null, stop = null, checks = []
  const stageA = () => [{ to: DIAMOND, data: SEL.getPosition + word(id) }, { to: DIAMOND, data: SEL.getStop + word(id) }, { to: DIAMOND, data: SEL.paused }, { to: DIAMOND, data: SEL.exitFeeBps },
    { to: DIAMOND, data: SEL.stopConfig }, { to: GAS_BANK, data: SEL.tank + word(BigInt(who)) }, { to: GAS_BANK, data: SEL.minTank }, { to: MULTICALL3, data: SEL.getEthBalance + word(BigInt(who)) }]
  const stageB = ([a]) => {
    pos = get(a[0], decodePosition); was = get(a[1], decodeStop); why = yours(pos, who); pool = null; f = null
    if (why) return []
    pool = BY_ID.get(pos.poolId)
    const r = pos.ranges[0], calls = [{ to: DIAMOND, data: SEL.approvedPools + pool.poolId.slice(2) }, { to: DIAMOND, data: SEL.zapRoute + word(BigInt(pool.positionAdapter)) },
      { to: pool.pool, data: SEL.slot0 }, { to: pool.pool, data: OBSERVE }, { to: pool.pool, data: SEL.fee }, { to: pool.pool, data: SEL.liquidity }]
    if (r.manager === POSITION_MANAGERS[pool.venue].toLowerCase()) calls.push({ to: POSITION_MANAGERS[pool.venue], data: SEL.positions + word(r.tokenId) })
    return calls
  }
  // the depth walk's two stages: the bitmap from the spot to the end of the sale's room, then the ticks set in it
  const stageC = ([a, b]) => {
    walk = null
    if (why) return []
    const r = pos.ranges[0]
    f = { paused: get(a[2], (d) => { exact(d, 1); return boolAt(d, 0) }), exitBps: get(a[3], (d) => { const v = one(d); if (v > 100n) throw new Error('over the cap'); return v }),
      zap: get(a[4], (d) => { exact(d, 1); return addressAt(d, 0) }), tank: get(a[5], one), minTank: get(a[6], one), eth: get(a[7], one),
      listed: get(b[0], (d) => { exact(d, 8); if (addressAt(d, 0) !== pool.pool.toLowerCase()) throw new Error('another record'); return boolAt(d, 5) }),
      router: get(b[1], (d) => { exact(d, 2); return addressAt(d, 0) }),
      spot: get(b[2], (d) => { if (wordAt(d, 0) === 0n) throw new Error('not a price'); return tickAt(d, 1) }),
      average: get(b[3], (d) => { if (wordAt(d, 0) !== 64n || wordAt(d, 2) !== 2n) throw new Error('unexpected shape'); return averageTick(wordAt(d, 3), wordAt(d, 4), WINDOW_S) }),
      // the pool's swap fee in hundredths of a basis point
      fee: get(b[4], (d) => { const v = one(d); if (v >= 1_000_000n) throw new Error('not a fee'); return Number(v) }),
      liquidity: get(b[5], (d) => { const v = one(d); if (v >> 128n) throw new Error('not a liquidity'); return v }),
      own: get(b[6], (d) => { if (addressAt(d, 2) !== pool.token0.toLowerCase() || addressAt(d, 3) !== pool.token1.toLowerCase() || tickAt(d, 5) !== r.tickLower || tickAt(d, 6) !== r.tickUpper) throw new Error('another position'); const v = wordAt(d, 7); if (v >> 128n) throw new Error('not a liquidity'); return v }) }
    f.same = was !== UNREAD && was !== null && was.tick === stopTick
    // the token sold: a limit order's own side; a band's stored side for the same tick, else the base token, the
    // one a band below whose price is left holds
    f.sell0 = pos.strategy === 'limit' ? pos.sellSide : f.same ? was.sellToken0 : !quoteIs0(pool)
    if (f.spot === UNREAD || f.average === UNREAD) return []
    const past = (t) => (f.sell0 ? t <= stopTick : t >= stopTick)
    f.past = past(f.spot) && past(f.average)
    f.start = past(f.spot) ? f.spot : stopTick
    if (f.fee === UNREAD || f.liquidity === UNREAD || f.own === UNREAD) return []
    // the vault sets its minimum from the BETTER of the live price and the average, so a live price that ran ahead
    // of the average has used that much of the allowance already (Auditor, 2026-12-15). The sale cannot happen
    // before the average is at the stop too, so an average not there yet counts as the stop.
    const ref = f.sell0 ? Math.max(f.start, Math.min(f.average, stopTick)) : Math.min(f.start, Math.max(f.average, stopTick))
    f.gap = Math.abs(ref - f.start)
    const room = Math.floor((bps * 100 - f.fee) / 100) - f.gap
    if (room < 1) { f.noRoom = true; f.feeAlone = Math.floor((bps * 100 - f.fee) / 100) < 1; return [] }
    walk = depthPlan(pool, { spot: f.spot, start: f.start, room, sell0: f.sell0 })
    return walk ? depthWords(pool, walk) : []
  }
  const stageD = ([, , c]) => (walk ? depthTicks(pool, walk, c) : [])
  const sims = ([, , , d]) => {
    stop = null; checks = []
    if (why) return []
    const r = pos.ranges[0]
    const add = (check, ok, detail) => { checks.push({ check, result: ok ? 'ok' : 'refused', detail }); if (!ok && !stop) stop = detail }
    const warn = (check, ok, good, bad) => checks.push({ check, result: ok ? 'ok' : 'warning', detail: ok ? good : bad })
    checks.push({ check: 'owner', result: 'ok', detail: 'the vault names your address as the position\'s owner' })
    if (was === UNREAD) add('change', false, 'whether a stop is set already could not be read')
    else add('change', !(f.same && was.slippageBps === bps), f.same && was.slippageBps === bps ? 'this stop is set already: nothing to send' : was === null ? 'no stop is set now' : 'this replaces the stop that is set now')
    if (f.zap === UNREAD || f.router === UNREAD) add('route', false, 'whether the vault can sell in this pool could not be read')
    else add('route', f.zap !== ZERO && f.router !== ZERO, f.zap !== ZERO && f.router !== ZERO ? 'the vault has a route to sell in this pool' : 'the vault has no route to sell in this pool: a stop could never fire')
    if (f.fee === UNREAD) add('allowance', false, 'the pool\'s swap fee could not be read')
    else if (bps * 100 <= f.fee) add('allowance', false, 'the allowance is not more than the pool\'s swap fee: the sale could never go through')
    else if (bps * 100 < f.fee + WARN_OVER_FEE_BPS * 100) checks.push({ check: 'allowance', result: 'warning', detail: 'the allowance is less than 1% over the pool\'s swap fee: a small price move during the sale, or a rise of the fee, can block it' })
    else warn('allowance', bps <= WARN_BPS, 'the allowance is more than the pool\'s swap fee and at most 3%', 'the allowance is over 3%: the sale may pay that much less than the price, and someone who pushes the pool\'s price can take it')
    // the same tick as the stop already set is the owner's remedy for one that cannot sell: the vault takes it
    // whatever the price or the band did since, so the side, the band and the price are not judged again
    if (f.same) {
      checks.push({ check: 'side', result: 'ok', detail: 'the price of the stop is the one already set: only its allowance changes' })
      if (f.spot === UNREAD || f.average === UNREAD) add('price', false, 'the pool\'s price or its average could not be read')
      else warn('price', !f.past, 'the price has not reached the stop', STOP_NOTES.past)
    } else {
      if (pos.strategy === 'limit' && pos.sellSide === quoteIs0(pool)) add('side', false, 'a stop is for a sell order only: this order buys')
      else add('side', belowRange(pool, stopTick, r.tickLower, r.tickUpper), belowRange(pool, stopTick, r.tickLower, r.tickUpper) ? 'the stop is below the position, in the price of the base token'
        : `the stop must be below the position, in the price of the base token: in this pool a tick ${quoteIs0(pool) ? 'over ' + r.tickUpper : 'under ' + r.tickLower}`)
      if (f.spot === UNREAD || f.average === UNREAD) add('price', false, 'the pool\'s price or its average could not be read')
      else {
        const near = [f.spot, f.average].some((t) => !shownBelow(pool, stopTick, t) || Math.abs(t - stopTick) < PRICE_MARGIN_TICKS)
        if (near) add('price', false, 'the stop must be at least 1% (100 ticks) below both the pool\'s price and its five-minute average')
        else warn('price', Math.abs(f.spot - stopTick) >= WARN_PRICE_TICKS, 'the stop is at least 3% below the pool\'s price', 'the stop is less than 3% below the pool\'s price: an ordinary move can set it off')
      }
      const edge = quoteIs0(pool) ? stopTick - r.tickUpper : r.tickLower - stopTick
      if (edge > 0) warn('band', edge >= WARN_EDGE_TICKS, 'the stop is at least 1% below the position\'s own edge', 'the stop is less than 1% below the position\'s own edge')
    }
    // the keeper's side: none of these stops the call
    if (f.paused === UNREAD) warn('paused', false, '', 'whether the vault is paused could not be read'); else warn('paused', !f.paused, 'the vault is not paused', 'the vault is paused: the keeper does not sell until it is unpaused')
    if (f.listed === UNREAD) warn('listed', false, '', 'whether the vault lists the pool could not be read'); else warn('listed', f.listed, 'the vault lists the pool', 'the vault has delisted the pool: the keeper does not sell here')
    if (f.tank === UNREAD || f.minTank === UNREAD) warn('gasTank', false, '', 'your gas tank could not be read'); else warn('gasTank', f.tank >= f.minTank, 'your gas tank holds the minimum', 'your gas tank is under the minimum: the keeper does not sell until you top it up')
    // what it sells and what that pays, if it sells at the stop (or at the price, when that is past it)
    f.sale = UNREAD
    if (f.start !== undefined && f.own !== UNREAD && f.exitBps !== UNREAD) {
      try {
        const sqrt = sqrtRatioAtTick(f.start), [x0, x1] = amountsFor(f.own, r.tickLower, r.tickUpper, sqrt)
        const amount = f.sell0 ? x0 : x1, worth = f.sell0 ? (amount * sqrt * sqrt) >> 192n : (amount << 192n) / (sqrt * sqrt)
        const floor = (worth * BigInt(10_000 - bps)) / 10_000n
        f.sale = { amount, atLeast: floor - (floor * f.exitBps) / 10_000n }
      } catch { f.sale = UNREAD }
    }
    let room = UNREAD
    if (walk && walk.at && f.sale !== UNREAD) {
      const nets = depthNets(walk, d)
      if (nets) { try { room = saleRoom({ spot: f.spot, liquidity: f.liquidity, nets, own: f.own, ownLower: r.tickLower, ownUpper: r.tickUpper, start: f.start, room: walk.room, sellToken0: f.sell0 }) } catch { room = UNREAD } }
    }
    if (f.noRoom) warn('depth', false, '', !f.feeAlone ? 'the pool\'s live price has run ahead of its five-minute average by more than the allowance leaves over the swap fee: the sale waits until the average catches up, or the allowance is wider' : 'the allowance leaves no room over the pool\'s swap fee: the sale may never go through')
    else if (room === UNREAD) warn('depth', false, '', 'whether the pool can take this sale within the allowance could not be read')
    else warn('depth', room >= f.sale.amount, 'the pool\'s other liquidity could take this sale within the allowance at this block', 'the pool\'s other liquidity may not take this sale within the allowance at this block: it may have to wait')
    return stop ? [] : simsOf(who, tx)
  }
  const [chain, file] = await Promise.all([readAndSimulate([stageA, stageB, stageC, stageD], sims), readFile('parked')])
  if (chain.status !== 'ok') return refuse(422, 'the chain could not be read: no stop is set from an unread answer', { chain: { status: UNREAD, reasons: chain.reasons } })
  const at = { status: 'ok', block: chain.block, blockTime: chain.blockTime, source: chain.source }
  if (why) return refuse(422, why, { chain: at, checks: whyCheck(why) })
  const age = file.status === 'ok' ? now() / 1000 - file.generated : NaN, list = file.status === 'ok' ? file.data.parked : null
  const parked = age <= MAX_PARKED_AGE_S && age >= -3600 && !!list && typeof list === 'object' && !Array.isArray(list) ? Object.hasOwn(list, id.toString()) : UNREAD
  checks.push({ check: 'parked', result: parked === false ? 'ok' : 'warning', detail: parked === UNREAD ? 'whether the keeper has set this position aside could not be read' : parked ? 'the keeper has set this position aside as too small to manage: it does not sell it' : 'the keeper has not set this position aside' })
  if (stop) return refuse(422, stop, { chain: at, checks })
  const j = judged(chain, at, checks, f.eth, 'setting the stop')
  if (j.stop) return j.stop
  responseShape([tx], who)
  const r = pos.ranges[0], { base, quote } = roles(pool), sold = f.sell0 ? pool.token0 : pool.token1, got = f.sell0 ? pool.token1 : pool.token0
  const priced = (t) => ({ tick: t, ...pricesAt(pool, t) })
  // a stop that guards the quote token (a buy order's, or one set above a band elsewhere) fires when the price RISES
  const up = sold === quote
  const notes = [up ? STOP_NOTES.whatUp : STOP_NOTES.what, up ? STOP_NOTES.floorUp : STOP_NOTES.floor, STOP_NOTES.wait, STOP_NOTES.guards, pos.strategy === 'limit' ? STOP_NOTES.soonOrder : STOP_NOTES.soon]
  if (pos.strategy === 'spot') notes.push(STOP_NOTES.stays)
  if (f.past) notes.unshift(STOP_NOTES.past)
  return { status: 200, body: { chainId: CHAIN_ID, address: who, positionId: id.toString(), chain: at, transactions: [tx],
    summary: { poolId: pool.poolId, pool: pool.pool, baseToken: token(base), quoteToken: token(quote), sells: token(sold), receives: token(got),
      stop: priced(stopTick), slippageBps: bps, poolFeeBps: f.fee / 100, live: priced(f.spot), average: priced(f.average),
      range: { tickLower: r.tickLower, tickUpper: r.tickUpper, nearEdge: pricesAt(pool, quoteIs0(pool) ? r.tickUpper : r.tickLower) },
      percentBelowPrice: fallPercent(pool, f.spot, stopTick), percentBelowRange: fallPercent(pool, quoteIs0(pool) ? r.tickUpper : r.tickLower, stopTick),
      ifItSellsAt: { tick: f.start, amountSold: f.sale === UNREAD ? UNREAD : f.sale.amount.toString(), receivesAtLeast: f.sale === UNREAD ? UNREAD : f.sale.atLeast.toString() },
      before: was === null ? null : stopOut(pool, was, pos), notes },
    simulation: j.simulation, gas: j.gas, checks, whatOkDoesNotMean: WHAT_OK_DOES_NOT_MEAN } }
}

export async function stopClearAnswer(req, { readAndSimulate }) {
  const who = req.address.toLowerCase(), id = BigInt(req.positionId)
  if (id === 0n) return refuse(400, 'positionId: not a position')
  const tx = clearStopTx(id)
  const chain = await readAndSimulate([() => [{ to: DIAMOND, data: SEL.getPosition + word(id) }, { to: DIAMOND, data: SEL.getStop + word(id) }, { to: MULTICALL3, data: SEL.getEthBalance + word(BigInt(who)) }]], () => simsOf(who, tx))
  const ok = chain.status === 'ok', a = ok ? chain.stages[0] : []
  const pos = get(a[0], decodePosition), was = get(a[1], decodeStop), eth = get(a[2], one), checks = []
  const at = ok ? { status: 'ok', block: chain.block, blockTime: chain.blockTime, source: chain.source } : { status: UNREAD, reasons: chain.reasons }
  if (pos !== UNREAD && (pos.owner === ZERO || pos.owner !== who)) { const why = pos.owner === ZERO ? 'no such position, or already closed' : 'the position belongs to another address'; return refuse(422, why, { chain: at, checks: whyCheck(why) }) }
  checks.push(pos === UNREAD ? { check: 'owner', result: 'warning', detail: 'the position\'s owner could not be read; the transaction is built all the same, and the vault refuses it unless you own the position' }
    : { check: 'owner', result: 'ok', detail: 'the vault names your address as the position\'s owner' })
  if (was === null) { checks.push({ check: 'change', result: 'refused', detail: 'no stop is set on this position: nothing to send' }); return refuse(422, checks.at(-1).detail, { chain: at, checks }) }
  checks.push(was === UNREAD ? { check: 'change', result: 'warning', detail: 'whether a stop is set could not be read; the transaction is built all the same' } : { check: 'change', result: 'ok', detail: 'a stop is set now' })
  const sim = ok ? chain.sims[0] : { outcome: UNREAD }, est = ok ? chain.sims[1] : { outcome: UNREAD }
  let gas = UNREAD
  if (ok && est.outcome === 'ok' && est.gas !== undefined && chain.baseFeeWei !== null && eth !== UNREAD) {
    const need = est.gas * chain.baseFeeWei * 2n
    gas = { estimate: est.gas.toString(), baseFeeWei: chain.baseFeeWei.toString(), needWei: need.toString(), balanceWei: eth.toString() }
    checks.push({ check: 'gas', result: eth >= need ? 'ok' : 'warning', detail: eth >= need ? 'your ETH covers the estimated gas at twice the current fee' : 'your ETH does not cover the estimated gas at twice the current fee' })
  } else checks.push({ check: 'gas', result: 'warning', detail: 'the gas could not be estimated or your ETH could not be read' })
  responseShape([tx], who)
  const pool = pos === UNREAD ? null : BY_ID.get(pos.poolId) ?? null
  const before = was === UNREAD ? UNREAD : pool ? stopOut(pool, was, pos) : { stopTick: was.tick, slippageBps: was.slippageBps }
  return { status: 200, body: { chainId: CHAIN_ID, address: who, positionId: id.toString(), chain: at, transactions: [tx], summary: { before, notes: [CLEAR_NOTES.off] },
    simulation: { status: sim.outcome, ...(ok ? { block: chain.block, blockTime: chain.blockTime } : {}), ...(sim.outcome === 'reverted' ? { error: revertName(sim.data) } : {}) },
    gas, checks, whatOkDoesNotMean: WHAT_OK_DOES_NOT_MEAN } }
}
