// POST /api/v1/build/shape (docs/design_agent_expert.md, section 5): the unsigned transactions that open a curve or
// a bid-ask: the approvals the wallet still lacks, each of exactly its amount, then depositShape on the vault. Like
// a deposit it is REFUSED whenever a check fails or could not be read. "Above" and "below" in every text mean the
// SHOWN price; lib/orient.js says which of the two ranges that is.
import { CHAIN_ID, DIAMOND, GAS_BANK, MULTICALL3 } from './addresses.js'
import { POOLS, TOKENS } from './pools.js'
import { word, wordAt, boolAt, addressAt, intAt } from './abi.js'
import { averageTick, shapeRanges, shapeTakes, CURVE_WEIGHTS, MIN_TICK, MAX_TICK } from './ticks.js'
import { approveTx, shapeTx, topUpTx, responseShape, MIN_WIDTH_BPS, MAX_WIDTH_BPS, MAX_DELAY_S } from './build.js'
import { routeOf, routeCalls, usdgValue, USDG_UNIT, WETH } from './price.js'
import { revertName, WHAT_OK_DOES_NOT_MEAN, UNREAD } from './withdraw_build.js'
import { refuse, SHAPE_SETTINGS_NOTES } from './settings_build.js'
import { DEPOSIT_NOTES, MIN_NEW_POSITION_USD, DEADLINE_S, TOP_UP_WEI, TWAP_S } from './deposit_build.js'
import { quoteIs0, roles, pricesAt } from './orient.js'

export const SELECTORS = { paused: '0x5c975abb', entryFeeBps: '0x578334ee', exitFeeBps: '0x57b17a52', approvedPools: '0x35d75781', tank: '0x41087c93', minTank: '0x1fe2534c',
  balanceOf: '0x70a08231', allowance: '0xdd62ed3e', getEthBalance: '0x4d2301cc', slot0: '0x3850c7bd', twapInterval: '0x3c1d5df0', observe: '0x883bdbfd' }
const SEL = SELECTORS
export const SMALL_TANK_WEI = 10n ** 16n      // 0.01 ETH, what the site suggests to start a tank with
export const WARN_MOVE_PERCENT = 1            // one keeper move over this share of the deposit: the site's own line
// the gas of one move of a group of `ranges` ranges, and what the gas bank adds: the site's figures (recutGas and
// recutCostWei in web/src/shapes.tsx; crosscheck.mjs holds them together)
export const moveGas = (ranges) => 250_000 + 1_300_000 * ranges
export const BANK_OVERHEAD_GAS = 60_000, MAX_CHARGED_GAS_PRICE = 10n ** 9n
const OBSERVE = SEL.observe + word(32n) + word(2n) + word(BigInt(TWAP_S)) + word(0n)
const BY_ID = new Map(POOLS.map((p) => [p.poolId.toLowerCase(), p]))
const get = (r, f) => { try { return r && r.success ? f(r.data) : UNREAD } catch { return UNREAD } }
const exact = (d, n) => { if (d.length !== 2 + n * 64) throw new Error('unexpected length') }
const one = (d) => { exact(d, 1); return wordAt(d, 0) }
const flag = (d) => { exact(d, 1); return boolAt(d, 0) }
const fee100 = (d) => { const v = one(d); if (v > 100n) throw new Error('over the cap'); return v }
const token = (a) => ({ address: a, symbol: TOKENS[a].symbol, decimals: TOKENS[a].decimals })
const unread = (...v) => v.some((x) => x === UNREAD)

// The notes of the answer. The owner approves this wording.
export const SHAPE_NOTES = {
  curve: 'A curve is one to four ranges laid around the pool\'s five-minute average price, each twice as wide as the one inside it. The innermost, the core, is offered the largest share of your amounts.',
  bidAsk: 'A bid-ask is two ranges of the same width beside the price: a bid below it that holds the quote token and buys as the price falls through it, and an ask above it that holds the base token and sells as the price rises through it. While the price is between the two, nothing earns.',
  place: 'The vault lays the ranges when your transaction lands, takes what they need of each token and returns the rest in the same transaction. `ranges` shows where they would lie at this block and what each would take: a forecast. The entry fee is charged on what they take, so the fee shown is the most it can be.',
  curveMoves: 'Once the price has been outside the core for the delay, the keeper takes the whole group apart and builds it again around the price. If it holds mostly one token by then, the ranges are laid on one side of the price, and what is left of the other token gets a range of its own.',
  bidAskMoves: 'Once the price has been past one whole side for the delay, the group holds one token. The keeper then builds one range of that token beside the price, and from then on there is one range at a time.',
  moveCost: 'A move does not swap and pays no entry fee. It is paid from your gas tank, costs the same for a small position as for a large one, and costs more the more ranges it builds: a curve of three or four costs several times a plain band\'s move. What a move cannot place again, under 1% of the position, is paid to you less the exit fee.',
  off: SHAPE_SETTINGS_NOTES.off,
  never: 'A shape never compounds and takes no added funds and no stop.',
}

export async function shapeAnswer(req, { readAndSimulate }) {
  const who = req.address.toLowerCase(), curve = req.shape === 'curve', amount0 = BigInt(req.amount0), amount1 = BigInt(req.amount1)
  const widthBps = Number(req.widthBps), delaySeconds = Number(req.delaySeconds), shells = req.shells === undefined ? 0 : Number(req.shells)
  // --- what needs no chain
  const pool = BY_ID.get(req.poolId.toLowerCase())
  if (!pool) return refuse(422, 'the pool is not in this API\'s list')
  if (amount0 === 0n || amount1 === 0n) return refuse(422, 'a curve and a bid-ask take both tokens: neither amount may be 0')
  if (curve && !Object.hasOwn(CURVE_WEIGHTS, shells)) return refuse(422, 'a curve needs `shells`, from 1 to 4')
  if (!curve && req.shells !== undefined) return refuse(422, '`shells` is for a curve only')
  if (!(widthBps >= MIN_WIDTH_BPS && widthBps <= MAX_WIDTH_BPS)) return refuse(422, 'widthBps must be from 1 to 24000')
  if (!(delaySeconds >= 0 && delaySeconds <= MAX_DELAY_S)) return refuse(422, 'delaySeconds must be from 0 to 604800')
  // the site's own rule: the nearest whole number of tick spacings, at least one
  const widthSpacings = Math.max(1, Math.round(widthBps / pool.tickSpacing)), built0 = widthSpacings * pool.tickSpacing, widest = built0 * 2 ** Math.max(0, shells - 1)
  if (widest > MAX_WIDTH_BPS) return refuse(422, `the widest range would be ${widest} bps, in whole tick spacings of this pool: the vault's limit is 24000`)
  const count = curve ? shells : 2
  const sides = [{ token: pool.token0, amount: amount0 }, { token: pool.token1, amount: amount1 }]
  const routes = [...sides.map((s) => routeOf(s.token)), routeOf(WETH)]     // the last one prices the gas of a move

  let routeAt = [], f = null, built = [], kinds = [], checks = [], stop = null, tankShort = false
  const stageA = () => {
    const calls = [{ to: DIAMOND, data: SEL.paused }, { to: DIAMOND, data: SEL.entryFeeBps }, { to: DIAMOND, data: SEL.exitFeeBps }, { to: DIAMOND, data: SEL.approvedPools + pool.poolId.slice(2) },
      { to: GAS_BANK, data: SEL.tank + word(BigInt(who)) }, { to: GAS_BANK, data: SEL.minTank }, { to: MULTICALL3, data: SEL.getEthBalance + word(BigInt(who)) },
      { to: pool.pool, data: SEL.slot0 }, { to: DIAMOND, data: SEL.twapInterval }, { to: pool.pool, data: OBSERVE }]
    for (const s of sides) calls.push({ to: s.token, data: SEL.balanceOf + word(BigInt(who)) }, { to: s.token, data: SEL.allowance + word(BigInt(who)) + word(BigInt(DIAMOND)) })
    routeAt = routes.map((r) => { if (!r) return -1; const at = calls.length; calls.push(...routeCalls(r)); return at })
    return calls
  }
  const readFacts = (a) => {
    const usd = (i, t, v) => { if (!routes[i]) return null; try { return usdgValue(t, v, routes[i], a.slice(routeAt[i], routeAt[i] + routeCalls(routes[i]).length)) } catch { return UNREAD } }
    return { paused: get(a[0], flag), entryBps: get(a[1], fee100), exitBps: get(a[2], fee100),
      listed: get(a[3], (d) => { exact(d, 8); if (addressAt(d, 0) !== pool.pool.toLowerCase()) throw new Error('another record'); return boolAt(d, 5) }),
      tank: get(a[4], one), minTank: get(a[5], one), eth: get(a[6], one),
      price: get(a[7], (d) => { const sqrt = wordAt(d, 0), t = intAt(d, 1); if (sqrt === 0n || sqrt >> 160n || t < BigInt(MIN_TICK) || t > BigInt(MAX_TICK)) throw new Error('not a price'); return { sqrt, tick: Number(t) } }),
      average: get(a[9], (d) => { if (get(a[8], one) !== BigInt(TWAP_S)) throw new Error('another interval'); if (wordAt(d, 0) !== 64n || wordAt(d, 2) !== 2n) throw new Error('unexpected shape'); return averageTick(intAt(d, 3), intAt(d, 4), TWAP_S) }),
      balance: [get(a[10], one), get(a[12], one)], allowance: [get(a[11], one), get(a[13], one)],
      usd: sides.map((s, i) => usd(i, s.token, s.amount)), weth: (wei) => usd(2, WETH, wei) }
  }
  const sims = ([a], head) => {
    f = readFacts(a); checks = []; stop = null; tankShort = false; built = []; kinds = []; f.ranges = UNREAD; f.takes = null; f.usdCounted = UNREAD
    const add = (check, ok, detail) => { checks.push({ check, result: ok ? 'ok' : 'refused', detail }); if (!ok && !stop) stop = detail }
    if (unread(f.paused)) add('paused', false, 'whether the vault is paused could not be read'); else add('paused', !f.paused, f.paused ? 'the vault is paused: no shape is opened' : 'the vault is not paused')
    if (unread(f.listed)) add('listed', false, 'the pool\'s record could not be read'); else add('listed', f.listed, f.listed ? 'the vault lists the pool' : 'the vault has delisted the pool: no shape is opened')
    add('fees', !unread(f.entryBps, f.exitBps), unread(f.entryBps, f.exitBps) ? 'the entry or the exit fee could not be read' : 'the entry and the exit fee were read from the vault')
    if (unread(...f.balance)) add('balance', false, 'your token balance could not be read')
    else { const short = sides.findIndex((s, i) => f.balance[i] < s.amount); add('balance', short < 0, short < 0 ? 'your balance covers the amounts' : `your balance of ${TOKENS[sides[short].token].symbol} is short of the amount`) }
    add('allowance', !unread(...f.allowance), unread(...f.allowance) ? 'your allowance to the vault could not be read' : 'your allowance to the vault was read')
    // the vault's own gates, read before any approval is handed out
    if (unread(f.price, f.average)) add('averagePrice', false, 'the pool\'s price or its average could not be read')
    else {
      const ok = Math.abs(f.average - f.price.tick) <= Math.min(10 * pool.tickSpacing, 1000)
      add('averagePrice', ok, ok ? 'the pool\'s price is within the vault\'s limit of its recent average' : 'the pool\'s price is too far from its recent average: the vault refuses a shape now')
      try { f.ranges = shapeRanges(req.shape, f.price.tick, f.average, pool.tickSpacing, widthSpacings, shells) } catch { add('ranges', false, 'a shape of this width has no place around the price in this pool') }
      if (curve && !unread(f.ranges)) {
        const inCore = f.price.tick >= f.ranges[0].tickLower && f.price.tick < f.ranges[0].tickUpper
        add('core', inCore, inCore ? 'the pool\'s price is inside the core' : 'the pool\'s price is outside the core, which lies around the five-minute average: the vault refuses this curve now')
      }
    }
    if (!unread(f.ranges, f.entryBps)) {
      // the vault holds the fee's share of each amount back from the ranges (StrategyFacet._depositShape)
      const net = sides.map((s) => s.amount - (s.amount * f.entryBps) / 10_000n)
      try { f.takes = shapeTakes(req.shape, f.ranges, net[0], net[1], f.price.sqrt) } catch { f.takes = null }
      const empty = !f.takes || f.takes.some(([x, y]) => x === 0n && y === 0n)
      add('takes', !empty, empty ? 'at least one range would take nothing of your amounts: the vault opens no shape with an empty range' : 'every range would take something of your amounts')
    }
    // the floor counts what the ranges would take, with the fee on it, as a deposit's does
    if (f.usd.some((u) => u === null)) add('minimum', false, 'a token of the pool has no dollar price in this API: no shape is opened')
    else if (unread(...f.usd) || !f.takes) add('minimum', false, 'the dollar price could not be read')
    else {
      f.usdCounted = sides.reduce((sum, s, i) => { const used = f.takes.reduce((x, t) => x + t[i], 0n); return sum + (f.usd[i] * used * 10_000n) / (10_000n - f.entryBps) / s.amount }, 0n)
      const ok = f.usdCounted >= MIN_NEW_POSITION_USD * USDG_UNIT
      add('minimum', ok, ok ? 'the position would use at least 25 dollars' : 'a new position must use at least 25 dollars: these ranges would take less of your amounts than that')
    }
    if (unread(f.tank, f.minTank)) add('gasTank', false, 'your gas tank could not be read')
    else if (f.tank < f.minTank) { tankShort = true; checks.push({ check: 'gasTank', result: 'refused', detail: 'your gas tank is under the minimum: a position with an empty tank gets no service. Send the top-up in this answer, then ask again.' }) }
    else checks.push(f.tank < SMALL_TANK_WEI ? { check: 'gasTank', result: 'warning', detail: 'your gas tank holds the minimum, but less than the 0.01 ETH IBEX suggests for a shape' } : { check: 'gasTank', result: 'ok', detail: 'your gas tank holds at least 0.01 ETH' })
    const ask = (list) => { kinds = list.map((s) => s.kind); return list }
    if (stop) return []
    if (tankShort) { const t = topUpTx(who, TOP_UP_WEI); built = [t]; return ask([{ kind: 'estimate', from: who, to: t.to, data: t.data, value: t.value }]) }
    const action = shapeTx({ poolId: pool.poolId, shape: req.shape, amount0, amount1, widthSpacings, shells, delaySeconds, autoRebalance: req.autoRebalance, deadline: head.blockTime + DEADLINE_S, stake: req.stake })
    const approvals = sides.filter((s, i) => f.allowance[i] < s.amount).map((s) => approveTx(s.token, s.amount))
    built = [...approvals, action]
    return ask(approvals.length ? approvals.map((t) => ({ kind: 'estimate', from: who, to: t.to, data: t.data }))
      : [{ kind: 'call', from: who, to: action.to, data: action.data }, { kind: 'estimate', from: who, to: action.to, data: action.data }])
  }
  const chain = await readAndSimulate([stageA], sims)
  if (chain.status !== 'ok') return refuse(422, 'the chain could not be read: no shape is built from an unread answer', { chain: { status: UNREAD, reasons: chain.reasons } })
  const at = { status: 'ok', block: chain.block, blockTime: chain.blockTime, source: chain.source }
  if (stop) return refuse(422, stop, { chain: at, checks })
  const needsApproval = built.length > 1, sim = needsApproval || tankShort ? null : chain.sims[kinds.indexOf('call')]
  // a shape the chain would refuse is refused here by its own name, before the gas is looked at
  if (sim && sim.outcome === 'reverted') {
    const name = revertName(sim.data)
    checks.push({ check: 'simulation', result: 'refused', detail: `the deposit would fail at this block${name ? ': ' + name : ''}` })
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
  // what one keeper move of this group would be charged at this block's fee, and its share of the position
  let move = null
  if (req.autoRebalance) {
    const units = moveGas(count), price = chain.baseFeeWei < MAX_CHARGED_GAS_PRICE ? chain.baseFeeWei : MAX_CHARGED_GAS_PRICE, wei = BigInt(units + BANK_OVERHEAD_GAS) * price, usd = f.weth(wei)
    const percent = usd === null || usd === UNREAD ? UNREAD : Number((usd * 1_000_000n) / f.usdCounted) / 10_000
    move = { gas: units, costWei: wei.toString(), percentOfPosition: percent }
    checks.push(percent === UNREAD ? { check: 'moveCost', result: 'warning', detail: 'what one keeper move would cost in dollars could not be read' }
      : percent > WARN_MOVE_PERCENT ? { check: 'moveCost', result: 'warning', detail: `one keeper move would cost about ${percent.toFixed(1)}% of this position at this block's gas fee, from your gas tank` }
        : { check: 'moveCost', result: 'ok', detail: 'one keeper move would cost at most 1% of this position at this block\'s gas fee' })
  }
  const simulation = needsApproval
    ? { status: UNREAD, block: chain.block, blockTime: chain.blockTime, note: 'the deposit cannot be simulated before its approvals are on chain. Send the approvals, wait until they have landed, then ask for this build again: its simulation then runs. Send the deposit from that second answer. `gas` here counts the approvals only.' }
    : { status: sim.outcome, block: chain.block, blockTime: chain.blockTime }
  const { base, quote } = roles(pool), inv = quoteIs0(pool), priced = (t) => ({ tick: t, ...pricesAt(pool, t) }), fee = (x) => ((x * f.entryBps) / 10_000n).toString()
  // a bid-ask's lower range in ticks holds token1: the bid where the quote is token1, the ask where it is token0
  const part = (i) => (curve ? (i === 0 ? 'core' : `shell ${i + 1}`) : (i === 0) !== inv ? 'bid' : 'ask')
  const ranges = f.ranges.map((r, i) => ({ part: part(i), tickLower: r.tickLower, tickUpper: r.tickUpper, weightBps: r.weightBps, from: pricesAt(pool, inv ? r.tickUpper : r.tickLower), to: pricesAt(pool, inv ? r.tickLower : r.tickUpper), takes0: f.takes[i][0].toString(), takes1: f.takes[i][1].toString() }))
  const total = (k) => f.takes.reduce((x, t) => x + t[k], 0n).toString()
  const notes = [curve ? SHAPE_NOTES.curve : SHAPE_NOTES.bidAsk, SHAPE_NOTES.place, DEPOSIT_NOTES.noGap, SHAPE_NOTES.never]
  if (req.autoRebalance) notes.push(curve ? SHAPE_NOTES.curveMoves : SHAPE_NOTES.bidAskMoves, SHAPE_NOTES.moveCost, DEPOSIT_NOTES.keeper)
  else notes.push(SHAPE_NOTES.off)
  // a bid-ask too: after its first move it is one range of this width
  if (req.autoRebalance && delaySeconds === 0 && widthSpacings < 2) notes.push(DEPOSIT_NOTES.tight)
  if (req.stake) notes.push(DEPOSIT_NOTES.staking, DEPOSIT_NOTES.afterStake); else if (pool.rewardAdapter) notes.push(DEPOSIT_NOTES.noStake)
  return { status: 200, body: { chainId: CHAIN_ID, address: who, chain: at, transactions: built,
    summary: { forecast: 'estimate', poolId: pool.poolId, pool: pool.pool, token0: token(pool.token0), token1: token(pool.token1), baseToken: token(base), quoteToken: token(quote), shape: req.shape,
      amount0: amount0.toString(), amount1: amount1.toString(), entryFeeBps: Number(f.entryBps), entryFeeMax0: fee(amount0), entryFeeMax1: fee(amount1), exitFeeBps: Number(f.exitBps),
      live: priced(f.price.tick), average: priced(f.average), widthBps: built0, shells: curve ? shells : null, tickSpacing: pool.tickSpacing, ranges, takes0: total(0), takes1: total(1),
      delaySeconds, autoRebalance: req.autoRebalance, stake: req.stake, move, deadline: chain.blockTime + DEADLINE_S, notes },
    simulation, gas, checks, whatOkDoesNotMean: WHAT_OK_DOES_NOT_MEAN } }
}
