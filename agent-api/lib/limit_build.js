// POST /api/v1/build/limit-order (docs/design_agent_expert.md, section 5): the unsigned transactions that place a
// limit order: the approval the wallet still lacks, of exactly the order's amount, then depositShape on the
// vault. Like a deposit it is REFUSED whenever a check fails or could not be read. Sell and buy, above and below
// mean the SHOWN price; lib/orient.js turns them into ticks and into the vault's own side.
import { CHAIN_ID, DIAMOND, GAS_BANK, MULTICALL3 } from './addresses.js'
import { POOLS, TOKENS } from './pools.js'
import { word, wordAt, boolAt, addressAt, intAt } from './abi.js'
import { amountsFor, averageTick, orderRange, sqrtRatioAtTick, MIN_TICK, MAX_TICK } from './ticks.js'
import { approveTx, limitOrderTx, topUpTx, responseShape, MIN_WIDTH_BPS, MAX_WIDTH_BPS, MIN_STOP_BPS, MAX_STOP_BPS } from './build.js'
import { routeOf, routeCalls, usdgValue, USDG_UNIT } from './price.js'
import { revertName, WHAT_OK_DOES_NOT_MEAN, UNREAD } from './withdraw_build.js'
import { refuse } from './settings_build.js'
import { DEPOSIT_NOTES, MIN_NEW_POSITION_USD, DEADLINE_S, TOP_UP_WEI, TWAP_S } from './deposit_build.js'
import { STOP_NOTES, PRICE_MARGIN_TICKS, WARN_PRICE_TICKS, WARN_BPS, WARN_OVER_FEE_BPS, depthPlan, depthWords, depthTicks, depthNets, saleRoom } from './stop_build.js'
import { quoteIs0, roles, belowRange, shownBelow, pricesAt, fallPercent } from './orient.js'

export const SELECTORS = { paused: '0x5c975abb', entryFeeBps: '0x578334ee', exitFeeBps: '0x57b17a52', approvedPools: '0x35d75781', tank: '0x41087c93', minTank: '0x1fe2534c',
  balanceOf: '0x70a08231', allowance: '0xdd62ed3e', getEthBalance: '0x4d2301cc', slot0: '0x3850c7bd', twapInterval: '0x3c1d5df0', observe: '0x883bdbfd',
  stopConfig: '0xd64beba2', zapRoute: '0xf04dbf60', fee: '0xddca3f43', liquidity: '0x1a686502' }
const SEL = SELECTORS
export const MIN_EXPIRY_S = 3_600, MAX_EXPIRY_S = 31_536_000      // an hour to a year
const OBSERVE = SEL.observe + word(32n) + word(2n) + word(BigInt(TWAP_S)) + word(0n)
const BY_ID = new Map(POOLS.map((p) => [p.poolId.toLowerCase(), p]))
const ZERO = '0x' + '0'.repeat(40)
const get = (r, f) => { try { return r && r.success ? f(r.data) : UNREAD } catch { return UNREAD } }
const exact = (d, n) => { if (d.length !== 2 + n * 64) throw new Error('unexpected length') }
const one = (d) => { exact(d, 1); return wordAt(d, 0) }
const flag = (d) => { exact(d, 1); return boolAt(d, 0) }
const fee100 = (d) => { const v = one(d); if (v > 100n) throw new Error('over the cap'); return v }
const token = (a) => ({ address: a, symbol: TOKENS[a].symbol, decimals: TOKENS[a].decimals })

// The notes of the answer. The owner approves this wording.
export const ORDER_NOTES = {
  sell: 'This order sells the base token as its price rises through the range, a little at each step.',
  buy: 'This order buys the base token as its price falls through the range, a little at each step.',
  unfills: 'If the price turns back before the order is settled, it un-fills the same way.',
  place: 'The vault lays the range when your transaction lands. It starts at the first whole tick spacing past both the pool\'s price and its five-minute average. `order` shows where it would lie at this block: a forecast.',
  fixed: 'The keeper never moves an order. Cancelling it is a withdrawal, at any time after the first minute.',
  closeOnFill: 'Once the price is past the whole range, on the live price and the five-minute average both, the keeper closes the order and pays you what it holds.',
  expiry: 'At the expiry the keeper closes the order whether it filled or not, and pays you what it holds.',
  bestEffort: 'The keeper does this from your gas tank, best effort. It waits while the vault is paused, the pool delisted, the tank under its minimum or the order parked, and up to a day after a daily ceiling of keeper actions.',
  forever: 'Nothing settles this order when it fills: it stays until you withdraw it, and un-fills if the price returns. Only a stop, if it has one, closes it sooner.',
  stopSells: 'At the stop it sells all it holds of the base token. Any quote token the order holds by then is paid out as it is.',
  fees: 'The entry fee is charged on what the order takes, so the fee shown is the most it can be. The exit fee is charged on what a settlement or a withdrawal pays.',
}

export async function limitOrderAnswer(req, { readAndSimulate }) {
  const who = req.address.toLowerCase(), amount = BigInt(req.amount), widthBps = Number(req.widthBps), expirySeconds = Number(req.expirySeconds)
  const withStop = req.stopTick !== undefined, stopTick = withStop ? Number(req.stopTick) : 0, stopBps = withStop ? Number(req.stopSlippageBps) : 0
  // --- what needs no chain
  const pool = BY_ID.get(req.poolId.toLowerCase())
  if (!pool) return refuse(422, 'the pool is not in this API\'s list')
  if (amount === 0n) return refuse(422, 'the amount is 0')
  if (!(widthBps >= MIN_WIDTH_BPS && widthBps <= MAX_WIDTH_BPS)) return refuse(422, 'widthBps must be from 1 to 24000')
  // the site's own rule: the nearest whole number of tick spacings, at least one
  const widthSpacings = Math.max(1, Math.round(widthBps / pool.tickSpacing))
  if (widthSpacings * pool.tickSpacing > MAX_WIDTH_BPS) return refuse(422, 'the width, rounded to the pool\'s tick spacings, is over 24000')
  if (expirySeconds !== 0 && !(expirySeconds >= MIN_EXPIRY_S && expirySeconds <= MAX_EXPIRY_S)) return refuse(422, 'expirySeconds must be 0, or from 3600 to 31536000')
  const { base, quote } = roles(pool), sells = req.side === 'sell', held = sells ? base : quote
  if (withStop && !sells) return refuse(422, 'a stop is for a sell order only')
  if (withStop && !(stopTick >= MIN_TICK && stopTick <= MAX_TICK)) return refuse(422, 'stopTick must be from -887272 to 887272')
  if (withStop && !(stopBps >= MIN_STOP_BPS && stopBps <= MAX_STOP_BPS)) return refuse(422, 'stopSlippageBps must be from 10 to 1000')
  const holds0 = held === pool.token0, route = routeOf(held)     // holds0: the vault's own "Sell", over the price in ticks

  const stageA = () => [{ to: DIAMOND, data: SEL.paused }, { to: DIAMOND, data: SEL.entryFeeBps }, { to: DIAMOND, data: SEL.exitFeeBps }, { to: DIAMOND, data: SEL.approvedPools + pool.poolId.slice(2) },
    { to: GAS_BANK, data: SEL.tank + word(BigInt(who)) }, { to: GAS_BANK, data: SEL.minTank }, { to: MULTICALL3, data: SEL.getEthBalance + word(BigInt(who)) },
    { to: held, data: SEL.balanceOf + word(BigInt(who)) }, { to: held, data: SEL.allowance + word(BigInt(who)) + word(BigInt(DIAMOND)) },
    { to: pool.pool, data: SEL.slot0 }, { to: DIAMOND, data: SEL.twapInterval }, { to: pool.pool, data: OBSERVE },
    { to: DIAMOND, data: SEL.stopConfig }, { to: DIAMOND, data: SEL.zapRoute + word(BigInt(pool.positionAdapter)) }, { to: pool.pool, data: SEL.fee }, { to: pool.pool, data: SEL.liquidity },
    ...(route ? routeCalls(route) : [])]
  const FIXED = 16
  let f = null, walk = null, built = [], kinds = [], checks = [], stop = null, tankShort = false
  // where filling starts, and how far from the live price that is, in percent of the shown price
  const startOf = () => (holds0 ? f.range[0] : f.range[1])
  const startPercent = () => Math.abs(fallPercent(pool, f.spot, startOf()))
  // what a full fill pays after both fees, in percent of what the amount is worth at the live price: the range
  // starts beside the price, so a narrow one gains less than the fees cost (the Auditor, 2026-12-15)
  const filledPercent = () => {
    // the exit fee through a function of v: Vercel's packager works out expressions made only of f's fields as if f
    // were still null, and stops on them (tools/trace_check.mjs)
    const afterExit = (v) => v - (v * f.exitBps) / 10_000n
    const q = sqrtRatioAtTick(f.spot), Q192 = 1n << 192n, out = afterExit(f.holds.end)
    return Number(holds0 ? (out * Q192 * 10_000n) / (amount * q * q) : (out * q * q * 10_000n) / (amount * Q192)) / 100
  }
  const readFacts = (a) => ({ paused: get(a[0], flag), entryBps: get(a[1], fee100), exitBps: get(a[2], fee100),
    listed: get(a[3], (d) => { exact(d, 8); if (addressAt(d, 0) !== pool.pool.toLowerCase()) throw new Error('another record'); return boolAt(d, 5) }),
    tank: get(a[4], one), minTank: get(a[5], one), eth: get(a[6], one), balance: get(a[7], one), allowance: get(a[8], one),
    spot: get(a[9], (d) => { const t = intAt(d, 1); if (wordAt(d, 0) === 0n || t < BigInt(MIN_TICK) || t > BigInt(MAX_TICK)) throw new Error('not a price'); return Number(t) }),
    average: get(a[11], (d) => { if (get(a[10], one) !== BigInt(TWAP_S)) throw new Error('another interval'); if (wordAt(d, 0) !== 64n || wordAt(d, 2) !== 2n) throw new Error('unexpected shape'); return averageTick(intAt(d, 3), intAt(d, 4), TWAP_S) }),
    zap: get(a[12], (d) => { exact(d, 1); return addressAt(d, 0) }), router: get(a[13], (d) => { exact(d, 2); return addressAt(d, 0) }),
    fee: get(a[14], (d) => { const v = one(d); if (v >= 1_000_000n) throw new Error('not a fee'); return Number(v) }),
    liquidity: get(a[15], (d) => { const v = one(d); if (v >> 128n) throw new Error('not a liquidity'); return v }),
    usd: route ? (() => { try { return usdgValue(held, amount, route, a.slice(FIXED, FIXED + routeCalls(route).length)) } catch { return UNREAD } })() : null })
  // the order as the vault would lay it at this block, what it would hold, and (with a stop) the depth walk
  const stageB = ([a]) => {
    f = readFacts(a); walk = null; f.range = UNREAD
    if (f.spot === UNREAD || f.average === UNREAD) return []
    try { f.range = orderRange(holds0 ? Math.max(f.average, f.spot) : Math.min(f.average, f.spot), pool.tickSpacing, widthSpacings, holds0) } catch { return [] }
    if (f.entryBps !== UNREAD) {
      const [lo, hi] = f.range, a0 = sqrtRatioAtTick(lo), b0 = sqrtRatioAtTick(hi), net = amount - (amount * f.entryBps) / 10_000n, Q96 = 1n << 96n
      const liq = holds0 ? (net * a0 * b0) / Q96 / (b0 - a0) : (net * Q96) / (b0 - a0)
      const start = amountsFor(liq, lo, hi, holds0 ? a0 : b0), end = amountsFor(liq, lo, hi, holds0 ? b0 : a0)
      f.holds = { liquidity: liq, start: holds0 ? start[0] : start[1], end: holds0 ? end[1] : end[0] }
    }
    if (!withStop || f.fee === UNREAD || f.liquidity === UNREAD) return []
    // an order that sells holds only the base token below its range, so a sale at the stop is of all of it
    walk = depthPlan(pool, { spot: f.spot, start: stopTick, room: Math.floor((stopBps * 100 - f.fee) / 100), sell0: holds0 })
    return walk ? depthWords(pool, walk) : []
  }
  const stageC = ([, b]) => (walk ? depthTicks(pool, walk, b) : [])
  const sims = ([, , c], head) => {
    checks = []; stop = null; tankShort = false; built = []; kinds = []
    const unread = (...v) => v.some((x) => x === UNREAD)
    const add = (check, ok, detail) => { checks.push({ check, result: ok ? 'ok' : 'refused', detail }); if (!ok && !stop) stop = detail }
    const warn = (check, ok, good, bad) => checks.push({ check, result: ok ? 'ok' : 'warning', detail: ok ? good : bad })
    if (unread(f.paused)) add('paused', false, 'whether the vault is paused could not be read'); else add('paused', !f.paused, f.paused ? 'the vault is paused: no order' : 'the vault is not paused')
    if (unread(f.listed)) add('listed', false, 'the pool\'s record could not be read'); else add('listed', f.listed, f.listed ? 'the vault lists the pool' : 'the vault has delisted the pool: no order')
    add('fees', !unread(f.entryBps, f.exitBps), unread(f.entryBps, f.exitBps) ? 'the entry or the exit fee could not be read' : 'the entry and the exit fee were read from the vault')
    if (unread(f.balance)) add('balance', false, 'your token balance could not be read'); else add('balance', f.balance >= amount, f.balance >= amount ? 'your balance covers the amount' : `your balance of ${TOKENS[held].symbol} is short of the amount`)
    add('allowance', !unread(f.allowance), unread(f.allowance) ? 'your allowance to the vault could not be read' : 'your allowance to the vault was read')
    if (f.usd === null) add('minimum', false, 'the order\'s token has no dollar price in this API: no order')
    else if (unread(f.usd)) add('minimum', false, 'the dollar price could not be read')
    else { const ok = f.usd >= MIN_NEW_POSITION_USD * USDG_UNIT; add('minimum', ok, ok ? 'the order is at least 25 dollars' : 'a new position must use at least 25 dollars: this order is smaller') }
    // the vault's own gate, read before any approval is handed out
    if (unread(f.spot, f.average)) add('averagePrice', false, 'the pool\'s price or its average could not be read')
    else {
      const ok = Math.abs(f.average - f.spot) <= Math.min(10 * pool.tickSpacing, 1000)
      add('averagePrice', ok, ok ? 'the pool\'s price is within the vault\'s limit of its recent average' : 'the pool\'s price is too far from its recent average: the vault refuses an order now')
      if (unread(f.range)) add('range', false, 'an order of this width has no place beside the price in this pool')
    }
    if (withStop && !unread(f.range, f.spot, f.average)) {
      const [lo, hi] = f.range
      if (unread(f.zap, f.router)) add('route', false, 'whether the vault can sell in this pool could not be read')
      else add('route', f.zap !== ZERO && f.router !== ZERO, f.zap !== ZERO && f.router !== ZERO ? 'the vault has a route to sell in this pool' : 'the vault has no route to sell in this pool: a stop could never fire')
      if (unread(f.fee)) add('stopAllowance', false, 'the pool\'s swap fee could not be read')
      else if (stopBps * 100 <= f.fee) add('stopAllowance', false, 'the allowance is not more than the pool\'s swap fee: the sale could never go through')
      else if (stopBps * 100 < f.fee + WARN_OVER_FEE_BPS * 100) warn('stopAllowance', false, '', 'the allowance is less than 1% over the pool\'s swap fee: a small price move during the sale, or a rise of the fee, can block it')
      else warn('stopAllowance', stopBps <= WARN_BPS, 'the allowance is more than the pool\'s swap fee and at most 3%', 'the allowance is over 3%: the sale may pay that much less than the price, and someone who pushes the pool\'s price can take it')
      const below = belowRange(pool, stopTick, lo, hi)
      add('stopSide', below, below ? 'the stop is below the order, in the price of the base token' : `the stop must be below the order, in the price of the base token: in this pool a tick ${quoteIs0(pool) ? 'over ' + hi : 'under ' + lo}`)
      const near = [f.spot, f.average].some((t) => !shownBelow(pool, stopTick, t) || Math.abs(t - stopTick) < PRICE_MARGIN_TICKS)
      if (near) add('stopPrice', false, 'the stop must be at least 1% (100 ticks) below both the pool\'s price and its five-minute average')
      else warn('stopPrice', Math.abs(f.spot - stopTick) >= WARN_PRICE_TICKS, 'the stop is at least 3% below the pool\'s price', 'the stop is less than 3% below the pool\'s price: an ordinary move can set it off')
      let room = UNREAD
      if (walk && walk.at) {
        const nets = depthNets(walk, c)
        if (nets) { try { room = saleRoom({ spot: f.spot, liquidity: f.liquidity, nets, own: 0n, ownLower: lo, ownUpper: hi, start: stopTick, room: walk.room, sellToken0: holds0 }) } catch { room = UNREAD } }
      }
      if (!unread(f.fee) && Math.floor((stopBps * 100 - f.fee) / 100) < 1) warn('stopDepth', false, '', 'the allowance leaves no room over the pool\'s swap fee: the sale would have to wait')
      else if (room === UNREAD || !f.holds) warn('stopDepth', false, '', 'whether the pool can take this sale within the allowance could not be read')
      else warn('stopDepth', room >= f.holds.start, 'the pool\'s liquidity could take this sale within the allowance at this block', 'the pool\'s liquidity may not take this sale within the allowance at this block: it may have to wait')
    }
    if (!unread(f.range, f.spot)) {
      const ticks = Math.abs(startOf() - f.spot)
      warn('start', ticks <= PRICE_MARGIN_TICKS, 'the order starts within 1% of the pool\'s price', `the order starts about ${startPercent()}% ${sells ? 'above' : 'below'} the pool\'s price, not at it`)
    }
    if (f.holds && !unread(f.exitBps)) {
      const p = filledPercent()
      warn('afterFees', p >= 100, 'filled completely, the order pays at least what its amount is worth at the pool\'s price now, after both fees', `filled completely, the order would pay about ${p}% of what its amount is worth at the pool's price now, after both fees: less than now. A wider order fills further from the price.`)
    }
    warn('settlement', req.closeOnFill || expirySeconds !== 0, 'the keeper settles this order', ORDER_NOTES.forever)
    if (unread(f.tank, f.minTank)) add('gasTank', false, 'your gas tank could not be read')
    else if (f.tank < f.minTank) { tankShort = true; checks.push({ check: 'gasTank', result: 'refused', detail: 'your gas tank is under the minimum: an order with an empty tank gets no service. Send the top-up in this answer, then ask again.' }) }
    else add('gasTank', true, 'your gas tank holds the minimum')
    const ask = (list) => { kinds = list.map((s) => s.kind); return list }
    if (stop) return []
    if (tankShort) { const t = topUpTx(who, TOP_UP_WEI); built = [t]; return ask([{ kind: 'estimate', from: who, to: t.to, data: t.data, value: t.value }]) }
    const deadline = head.blockTime + DEADLINE_S
    f.expiry = expirySeconds === 0 ? 0 : head.blockTime + expirySeconds
    const action = limitOrderTx({ poolId: pool.poolId, token: held, amount, widthSpacings, closeOnFill: req.closeOnFill, expiry: f.expiry, deadline, stake: req.stake, stopTick, stopSlippageBps: stopBps })
    built = f.allowance < amount ? [approveTx(held, amount), action] : [action]
    return ask(built.length > 1 ? [{ kind: 'estimate', from: who, to: built[0].to, data: built[0].data }]
      : [{ kind: 'call', from: who, to: action.to, data: action.data }, { kind: 'estimate', from: who, to: action.to, data: action.data }])
  }
  const chain = await readAndSimulate([stageA, stageB, stageC], sims)
  if (chain.status !== 'ok') return refuse(422, 'the chain could not be read: no order is built from an unread answer', { chain: { status: UNREAD, reasons: chain.reasons } })
  const at = { status: 'ok', block: chain.block, blockTime: chain.blockTime, source: chain.source }
  if (stop) return refuse(422, stop, { chain: at, checks })
  const needsApproval = built.length > 1, sim = needsApproval || tankShort ? null : chain.sims[kinds.indexOf('call')]
  // an order the chain would refuse is refused here by its own name, before the gas is looked at
  if (sim && sim.outcome === 'reverted') {
    const name = revertName(sim.data)
    checks.push({ check: 'simulation', result: 'refused', detail: `the order would fail at this block${name ? ': ' + name : ''}` })
    return refuse(422, checks.at(-1).detail, { chain: at, checks, simulation: { status: 'reverted', block: chain.block, blockTime: chain.blockTime, error: name } })
  }
  // the gas: every estimate must have been read, and the wallet's ETH must cover them at twice the fee
  const est = chain.sims.filter((_, i) => kinds[i] === 'estimate')
  let gas = UNREAD, gasOk = false
  if (chain.baseFeeWei !== null && f.eth !== UNREAD && est.length > 0 && est.every((s) => s.outcome === 'ok' && s.gas !== undefined)) {
    const units = est.reduce((x, s) => x + s.gas, 0n), need = units * chain.baseFeeWei * 2n + built.reduce((x, t) => x + BigInt(t.value), 0n)
    gas = { estimate: units.toString(), baseFeeWei: chain.baseFeeWei.toString(), needWei: need.toString(), balanceWei: f.eth.toString() }
    gasOk = f.eth >= need
    checks.push({ check: 'gas', result: gasOk ? 'ok' : 'refused', detail: gasOk ? 'your ETH covers the estimated gas at twice the current fee' : 'your ETH does not cover the estimated gas at twice the current fee' })
  } else checks.push({ check: 'gas', result: 'refused', detail: 'the gas could not be estimated or your ETH could not be read' })
  responseShape(built, who)
  if (tankShort) return refuse(422, 'your gas tank is under the minimum: send the top-up in `transactions`, then ask again', { chain: at, checks, transactions: built, gas })
  if (!gasOk) return refuse(422, checks.at(-1).detail, { chain: at, checks })
  const simulation = needsApproval
    ? { status: UNREAD, block: chain.block, blockTime: chain.blockTime, note: 'the order cannot be simulated before its approval is on chain. Send the approval, wait until it has landed, then ask for this build again: its simulation then runs. Send the order from that second answer. `gas` here counts the approval only.' }
    : { status: sim.outcome, block: chain.block, blockTime: chain.blockTime }
  const [lo, hi] = f.range, near = holds0 ? lo : hi, far = holds0 ? hi : lo, priced = (t) => ({ tick: t, ...pricesAt(pool, t) })
  const notes = [sells ? ORDER_NOTES.sell : ORDER_NOTES.buy, ORDER_NOTES.unfills, ORDER_NOTES.place, ORDER_NOTES.fixed]
  if (req.closeOnFill) notes.push(ORDER_NOTES.closeOnFill)
  if (expirySeconds) notes.push(ORDER_NOTES.expiry)
  notes.push(req.closeOnFill || expirySeconds ? ORDER_NOTES.bestEffort : ORDER_NOTES.forever, ORDER_NOTES.fees)
  if (req.stake) notes.push(DEPOSIT_NOTES.staking, DEPOSIT_NOTES.afterStake); else if (pool.rewardAdapter) notes.push(DEPOSIT_NOTES.noStake)
  if (withStop) notes.push(STOP_NOTES.what, STOP_NOTES.floor, STOP_NOTES.wait, ORDER_NOTES.stopSells)
  return { status: 200, body: { chainId: CHAIN_ID, address: who, chain: at, transactions: built,
    summary: { forecast: 'estimate', poolId: pool.poolId, pool: pool.pool, baseToken: token(base), quoteToken: token(quote), side: req.side, holds: token(held), becomes: token(held === base ? quote : base),
      amount: amount.toString(), entryFeeBps: Number(f.entryBps), entryFeeMax: ((amount * f.entryBps) / 10_000n).toString(), exitFeeBps: Number(f.exitBps),
      live: priced(f.spot), average: priced(f.average),
      order: { tickLower: lo, tickUpper: hi, tickSpacing: pool.tickSpacing, widthBps: widthSpacings * pool.tickSpacing, percentFromPrice: startPercent(), startsAt: priced(near), filledAt: priced(far), holdsAtStart: f.holds.start.toString(), holdsWhenFilled: f.holds.end.toString(), filledPercentOfPrice: filledPercent() },
      closeOnFill: req.closeOnFill, expiry: f.expiry === 0 ? null : f.expiry, stake: req.stake,
      stop: withStop ? { ...priced(stopTick), slippageBps: stopBps, poolFeeBps: f.fee / 100, percentBelowPrice: fallPercent(pool, f.spot, stopTick) } : null,
      deadline: chain.blockTime + DEADLINE_S, notes },
    simulation, gas, checks, whatOkDoesNotMean: WHAT_OK_DOES_NOT_MEAN } }
}
