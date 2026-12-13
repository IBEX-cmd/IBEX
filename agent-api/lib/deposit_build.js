// POST /api/v1/build/deposit (docs/design_agent_api.md, sections 4 and 5): the unsigned transactions that open
// a position with the plain band: the approvals the wallet still lacks, each of exactly what the deposit
// takes, then the deposit. Unlike an exit, a deposit is REFUSED whenever a guard fails or could not be read.
import { CHAIN_ID, DIAMOND, GAS_BANK, MULTICALL3 } from './addresses.js'
import { POOLS, TOKENS } from './pools.js'
import { word, wordAt, boolAt, addressAt, intAt } from './abi.js'
import { centredBand, taken, averageTick, MIN_TICK, MAX_TICK } from './ticks.js'
import { approveTx, depositTx, depositOneTx, topUpTx, responseShape, MIN_WIDTH_BPS, MAX_WIDTH_BPS, MAX_DELAY_S } from './build.js'
import { routeOf, routeCalls, usdgValue, USDG_UNIT } from './price.js'
import { revertName, WHAT_OK_DOES_NOT_MEAN, UNREAD } from './withdraw_build.js'

export const SELECTORS = { paused: '0x5c975abb', entryFeeBps: '0x578334ee', approvedPools: '0x35d75781', tank: '0x41087c93', minTank: '0x1fe2534c',
  balanceOf: '0x70a08231', allowance: '0xdd62ed3e', getEthBalance: '0x4d2301cc', slot0: '0x3850c7bd',
  twapInterval: '0x3c1d5df0', observe: '0x883bdbfd' }
// The vault lays a two-token band around the pool's average tick over its own interval, 300 seconds today. The
// read asks the pool for that interval and the vault for its interval in the same read: another interval is an
// unread price, never a guess.
export const TWAP_S = 300
const OBSERVE = SELECTORS.observe + word(32n) + word(2n) + word(BigInt(TWAP_S)) + word(0n)
const SEL = SELECTORS
export const MIN_NEW_POSITION_USD = 25n
export const DEADLINE_S = 600                 // ten minutes from the block's own time
export const TOP_UP_WEI = 10n ** 16n          // 0.01 ETH, the site's own default top-up
const BY_ID = new Map(POOLS.map((p) => [p.poolId.toLowerCase(), p]))
const get = (r, f) => { try { return r && r.success ? f(r.data) : UNREAD } catch { return UNREAD } }
const one = (d) => { if (d.length !== 66) throw new Error('unexpected length'); return wordAt(d, 0) }
const flag = (d) => { if (d.length !== 66) throw new Error('unexpected length'); return boolAt(d, 0) }

// Fixed text on a deposit's answer, besides WHAT_OK_DOES_NOT_MEAN. The owner approves this wording.
export const DEPOSIT_NOTES = {
  forecast: 'The vault lays the band around the pool\'s recent average price when your transaction lands, takes what that band needs of each token and returns the rest in the same transaction. The entry fee is charged on what it takes, so the fee shown is the most it can be.',
  band: 'The vault makes the band a whole number of the pool\'s tick spacings, at least one. `band` shows the ticks it would lay around this block\'s average price and `takes0`, `takes1` what that band would take of your amounts: a forecast.',
  beside: 'At this block the band would lie beside the pool\'s price: the position would start out of range, take one token only and earn no fees until the price enters it.',
  tight: 'A band this narrow with no delay and auto-rebalance on is moved at nearly every price move. A move does not swap, but each one is paid from your gas tank, up to 24 a day.',
  noRebalance: 'With auto-rebalance off the band stays where it is laid. Once the price leaves it, it earns nothing until you move it or close it.',
  noStake: 'With staking off, a position in a gauged pool earns the pool\'s swap fees and none of the gauge\'s rewards.',
  noGap: 'This API claims no price check of its own on these pools. The vault\'s own average-price gate is what holds a deposit when the pool\'s price is far from its recent average.',
  oneToken: 'A deposit of one token is a range order beside the price. It is built with auto-rebalance off: a keeper that re-centred it would undo it.',
  staking: 'With staking on, a position in a gauged pool earns the gauge\'s rewards instead of the pool\'s swap fees, and its exit can wait on the gauge. In a pool without a gauge staking does nothing.',
  keeper: 'The keeper serves a position only while its owner\'s gas tank holds the minimum and the position is not too small to manage.',
  afterStake: 'A deposit with staking on succeeds even if the stake itself failed. Read the position afterwards.',
}

export async function depositAnswer(req, { readAndSimulate }) {
  const who = req.address.toLowerCase()
  const amount0 = BigInt(req.amount0), amount1 = BigInt(req.amount1)
  const widthBps = Number(req.widthBps), delaySeconds = Number(req.delaySeconds)
  const refuse = (status, error, extra = {}) => ({ status, body: { error, chainId: CHAIN_ID, ...extra } })
  // --- what needs no chain
  const pool = BY_ID.get(req.poolId.toLowerCase())
  if (!pool) return refuse(422, 'the pool is not in this API\'s list')
  if (amount0 === 0n && amount1 === 0n) return refuse(422, 'both amounts are 0')
  if (!(widthBps >= MIN_WIDTH_BPS && widthBps <= MAX_WIDTH_BPS)) return refuse(422, 'widthBps must be from 1 to 24000')
  if (!(delaySeconds >= 0 && delaySeconds <= MAX_DELAY_S)) return refuse(422, 'delaySeconds must be from 0 to 604800')
  const oneToken = amount0 === 0n || amount1 === 0n
  const sides = [{ token: pool.token0, amount: amount0 }, { token: pool.token1, amount: amount1 }].filter((s) => s.amount > 0n)
  const routes = sides.map((s) => routeOf(s.token))

  // --- one read: the vault, the pool's record, the tank, the wallet's balances and allowances, the price routes
  let routeAt = []
  const stageA = () => {
    const calls = [{ to: DIAMOND, data: SEL.paused }, { to: DIAMOND, data: SEL.entryFeeBps }, { to: DIAMOND, data: SEL.approvedPools + pool.poolId.slice(2) },
      { to: GAS_BANK, data: SEL.tank + word(BigInt(who)) }, { to: GAS_BANK, data: SEL.minTank }, { to: MULTICALL3, data: SEL.getEthBalance + word(BigInt(who)) },
      { to: pool.pool, data: SEL.slot0 }, { to: DIAMOND, data: SEL.twapInterval }, { to: pool.pool, data: OBSERVE }]
    for (const s of sides) calls.push({ to: s.token, data: SEL.balanceOf + word(BigInt(who)) }, { to: s.token, data: SEL.allowance + word(BigInt(who)) + word(BigInt(DIAMOND)) })
    routeAt = routes.map((r) => { if (!r) return -1; const at = calls.length; calls.push(...routeCalls(r)); return at })
    return calls
  }
  // the transactions are built inside the read, once the block's time (the deadline) and the allowances are known
  let built = null, facts = null, kinds = []
  const ask = (list) => { kinds = list.map((s) => s.kind); return list }
  const sims = ([a], head) => {
    facts = readFacts(a)
    if (facts.refusal || facts.tankShort) {
      built = facts.tankShort && !facts.refusal ? [topUpTx(who, TOP_UP_WEI)] : []
      return ask(built.map((t) => ({ kind: 'estimate', from: who, to: t.to, data: t.data, value: t.value })))
    }
    const settings = { poolId: pool.poolId, widthBps, delaySeconds, autoRebalance: req.autoRebalance, autoCompound: req.autoCompound, deadline: head.blockTime + DEADLINE_S, stake: req.stake }
    const action = oneToken ? depositOneTx({ ...settings, token: sides[0].token, amount: sides[0].amount }) : depositTx({ ...settings, amount0, amount1 })
    const approvals = sides.filter((s, i) => facts.allowance[i] < s.amount).map((s) => approveTx(s.token, s.amount))
    built = [...approvals, action]
    // an approval can be estimated now; the deposit only once nothing is left to approve
    return ask(approvals.length ? approvals.map((t) => ({ kind: 'estimate', from: who, to: t.to, data: t.data }))
      : [{ kind: 'call', from: who, to: action.to, data: action.data }, { kind: 'estimate', from: who, to: action.to, data: action.data }])
  }
  function readFacts(a) {
    const f = { paused: get(a[0], flag), feeBps: get(a[1], (d) => { const v = one(d); if (v > 100n) throw new Error('over the cap'); return v }),
      listed: get(a[2], (d) => { if (d.length !== 2 + 8 * 64 || addressAt(d, 0) !== pool.pool.toLowerCase()) throw new Error('another record'); return boolAt(d, 5) }),
      tank: get(a[3], one), minTank: get(a[4], one), eth: get(a[5], one),
      price: get(a[6], (d) => { const sqrt = wordAt(d, 0), tick = intAt(d, 1); if (sqrt === 0n || sqrt >> 160n || tick < BigInt(MIN_TICK) || tick > BigInt(MAX_TICK)) throw new Error('not a price'); return { sqrt, tick: Number(tick) } }),
      // observe([300, 0]) answers two arrays: words 0 and 1 their offsets, then the two tick cumulatives at 3 and 4
      avgTick: get(a[8], (d) => { if (get(a[7], one) !== BigInt(TWAP_S)) throw new Error('another interval'); if (wordAt(d, 0) !== 64n || wordAt(d, 2) !== 2n) throw new Error('unexpected shape'); return averageTick(intAt(d, 3), intAt(d, 4), TWAP_S) }),
      balance: sides.map((_, i) => get(a[9 + 2 * i], one)), allowance: sides.map((_, i) => get(a[10 + 2 * i], one)) }
    f.usd = sides.map((s, i) => { if (!routes[i]) return null; try { return usdgValue(s.token, s.amount, routes[i], a.slice(routeAt[i], routeAt[i] + routeCalls(routes[i]).length)) } catch { return UNREAD } })
    const checks = []
    const add = (check, ok, detail) => { checks.push({ check, result: ok ? 'ok' : 'refused', detail }); if (!ok && !f.refusal) f.refusal = detail }
    const unread = (...v) => v.some((x) => x === UNREAD)
    if (unread(f.paused)) add('paused', false, 'whether the vault is paused could not be read'); else add('paused', !f.paused, f.paused ? 'the vault is paused: no deposit' : 'the vault is not paused')
    if (unread(f.listed)) add('listed', false, 'the pool\'s record could not be read'); else add('listed', f.listed, f.listed ? 'the vault lists the pool' : 'the vault has delisted the pool: no deposit')
    add('entryFee', !unread(f.feeBps), unread(f.feeBps) ? 'the entry fee could not be read' : 'the entry fee was read from the vault')
    if (unread(...f.balance)) add('balance', false, 'your token balance could not be read')
    else { const short = sides.findIndex((s, i) => f.balance[i] < s.amount); add('balance', short < 0, short < 0 ? 'your balance covers the amounts' : `your balance of ${TOKENS[sides[short].token].symbol} is short of the amount`) }
    add('allowance', !unread(...f.allowance), unread(...f.allowance) ? 'your allowance to the vault could not be read' : 'your allowance to the vault was read')
    // the floor counts what the band would TAKE, laid as the vault lays it (Auditor, 2026-12-13: a narrow band
    // takes the two tokens in a lopsided ratio, far less than was offered). A one-token deposit is a range
    // order: it takes its whole amount.
    if (f.usd.some((u) => u === null)) add('minimum', false, 'a token of the pool has no dollar price in this API: no deposit')
    else if (unread(...f.usd, f.price, f.feeBps) || (!oneToken && unread(f.avgTick))) add('minimum', false, 'the dollar price could not be read')
    else {
      try {
        const offer = (x) => x   // counted with the entry fee in it, as the site counts a deposit
        if (oneToken) f.takes = [offer(amount0), offer(amount1)]
        else { f.band = centredBand(f.avgTick, pool.tickSpacing, widthBps); f.takes = taken(offer(amount0), offer(amount1), f.band[0], f.band[1], f.price.sqrt) }
        // each side's value is its offered value, in proportion to what is taken of it
        f.usdCounted = sides.reduce((sum, s, i) => sum + f.usd[i] * (s.token === pool.token0 ? f.takes[0] : f.takes[1]) / s.amount, 0n)
        const ok = f.usdCounted >= MIN_NEW_POSITION_USD * USDG_UNIT
        add('minimum', ok, ok ? 'the position would use at least 25 dollars' : 'a new position must use at least 25 dollars: this band would take less of your amounts than that')
      } catch { add('minimum', false, 'the dollar price could not be read') }
    }
    if (unread(f.tank, f.minTank)) add('gasTank', false, 'your gas tank could not be read')
    else if (f.tank < f.minTank) { f.tankShort = true; checks.push({ check: 'gasTank', result: 'refused', detail: 'your gas tank is under the minimum: a position with an empty tank gets no service. Send the top-up in this answer, then ask again.' }) }
    else add('gasTank', true, 'your gas tank holds the minimum')
    f.checks = checks
    return f
  }
  const chain = await readAndSimulate([stageA], sims)
  if (chain.status !== 'ok') return refuse(422, 'the chain could not be read: no deposit is built from an unread answer', { chain: { status: UNREAD, reasons: chain.reasons } })
  const at = { status: 'ok', block: chain.block, blockTime: chain.blockTime, source: chain.source }
  const checks = facts.checks
  // --- the gas: every estimate must have been read, and the wallet's ETH must cover them at twice the fee
  const est = chain.sims.filter((_, i) => kinds[i] === 'estimate')
  let gas = UNREAD, gasOk = false
  if (!facts.refusal && built.length && chain.baseFeeWei !== null && facts.eth !== UNREAD && est.length > 0 && est.every((s) => s.outcome === 'ok' && s.gas !== undefined)) {
    const units = est.reduce((x, s) => x + s.gas, 0n), value = built.reduce((x, t) => x + BigInt(t.value), 0n)
    const need = units * chain.baseFeeWei * 2n + value
    gas = { estimate: units.toString(), baseFeeWei: chain.baseFeeWei.toString(), needWei: need.toString(), balanceWei: facts.eth.toString() }
    gasOk = facts.eth >= need
    checks.push({ check: 'gas', result: gasOk ? 'ok' : 'refused', detail: gasOk ? 'your ETH covers the estimated gas at twice the current fee' : 'your ETH does not cover the estimated gas at twice the current fee' })
  } else if (!facts.refusal && built.length) checks.push({ check: 'gas', result: 'refused', detail: 'the gas could not be estimated or your ETH could not be read' })

  if (facts.refusal) return refuse(422, facts.refusal, { chain: at, checks })
  if (facts.tankShort) {
    // the top-up is handed over even when its own gas check failed: the caller sees why in `checks`
    responseShape(built, who)
    return refuse(422, 'your gas tank is under the minimum: send the top-up in `transactions`, then ask again', { chain: at, checks, transactions: built, gas })
  }
  const needsApproval = built.length > 1
  const sim = needsApproval ? null : chain.sims[kinds.indexOf('call')]
  // a deposit the chain would refuse is refused here by its own name, before the gas is looked at: its gas
  // estimate reverts too, and "the gas could not be estimated" would hide the reason (Auditor, 2026-12-13)
  if (sim && sim.outcome === 'reverted') {
    const name = revertName(sim.data)
    checks.push({ check: 'simulation', result: 'refused', detail: `the deposit would fail at this block${name ? ': ' + name : ''}` })
    return refuse(422, checks.at(-1).detail, { chain: at, checks: checks.filter((c) => c.check !== 'gas'), simulation: { status: 'reverted', block: chain.block, blockTime: chain.blockTime, error: name } })
  }
  if (!gasOk) return refuse(422, checks.at(-1).detail, { chain: at, checks })
  responseShape(built, who)
  const simulation = needsApproval
    ? { status: UNREAD, block: chain.block, blockTime: chain.blockTime, note: 'the deposit cannot be simulated before its approvals are on chain. Send the approvals, wait until they have landed, then ask for this build again: its simulation then runs. Send the deposit from that second answer. `gas` here counts the approvals only.' }
    : { status: sim.outcome, block: chain.block, blockTime: chain.blockTime }
  const token = (a) => ({ address: a, symbol: TOKENS[a].symbol, decimals: TOKENS[a].decimals })
  const fee = (x) => (x * facts.feeBps / 10000n).toString()
  const notes = [DEPOSIT_NOTES.forecast, DEPOSIT_NOTES.noGap, DEPOSIT_NOTES.keeper]
  const rebalances = !oneToken && req.autoRebalance
  if (oneToken) notes.push(DEPOSIT_NOTES.oneToken)
  else notes.push(DEPOSIT_NOTES.band)
  if (!oneToken && facts.takes.some((x) => x === 0n)) notes.push(DEPOSIT_NOTES.beside)
  // rule 6: the settings that cost service, income or tank ETH are named when they are asked for
  if (rebalances && delaySeconds === 0 && widthBps < 2 * pool.tickSpacing) notes.push(DEPOSIT_NOTES.tight)
  if (!oneToken && !req.autoRebalance) notes.push(DEPOSIT_NOTES.noRebalance)
  if (req.stake) notes.push(DEPOSIT_NOTES.staking, DEPOSIT_NOTES.afterStake)
  else if (pool.rewardAdapter) notes.push(DEPOSIT_NOTES.noStake)
  return { status: 200, body: {
    chainId: CHAIN_ID, address: who, chain: at, transactions: built,
    summary: { forecast: 'estimate', poolId: pool.poolId, pool: pool.pool, token0: token(pool.token0), token1: token(pool.token1),
      amount0: amount0.toString(), amount1: amount1.toString(), entryFeeBps: Number(facts.feeBps), entryFeeMax0: fee(amount0), entryFeeMax1: fee(amount1),
      widthBps, delaySeconds, autoRebalance: oneToken ? false : req.autoRebalance, autoCompound: req.autoCompound, stake: req.stake,
      band: facts.band ? { tickLower: facts.band[0], tickUpper: facts.band[1], tickSpacing: pool.tickSpacing } : null, takes0: facts.takes[0].toString(), takes1: facts.takes[1].toString(),
      deadline: chain.blockTime + DEADLINE_S, notes },
    simulation, gas, checks, whatOkDoesNotMean: WHAT_OK_DOES_NOT_MEAN } }
}
