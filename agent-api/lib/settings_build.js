// POST /api/v1/build/update-parameters and POST /api/v1/build/staking (docs/design_agent_api.md, sections 3 to
// 5): one transaction each on the vault, for the caller's own position. Rule 1: the position must read as the
// caller's own, in a pool of the list, with the plain band strategy; all three are read from the vault, and
// unread refuses. Neither call moves a token of the position, and neither is built when it would change nothing.
import { CHAIN_ID, DIAMOND, GAS_BANK, MULTICALL3 } from './addresses.js'
import { POOLS } from './pools.js'
import { word, wordAt, boolAt, addressAt } from './abi.js'
import { updateParametersTx, setStakingTx, responseShape, MIN_WIDTH_BPS, MAX_WIDTH_BPS, MAX_DELAY_S } from './build.js'
import { decodePosition } from './positions_read.js'
import { revertName, WHAT_OK_DOES_NOT_MEAN, UNREAD } from './withdraw_build.js'
import { DEPOSIT_NOTES } from './deposit_build.js'

export const SELECTORS = { getPosition: '0xeb02c301', paused: '0x5c975abb', approvedPools: '0x35d75781', stakingEnabled: '0x3c96de32',
  isStaked: '0xbaa51f86', tank: '0x41087c93', minTank: '0x1fe2534c', getEthBalance: '0x4d2301cc' }
const SEL = SELECTORS
const BY_ID = new Map(POOLS.map((p) => [p.poolId.toLowerCase(), p]))
const ZERO = '0x' + '0'.repeat(40)
const get = (r, f) => { try { return r && r.success ? f(r.data) : UNREAD } catch { return UNREAD } }
const one = (d) => { if (d.length !== 66) throw new Error('unexpected length'); return wordAt(d, 0) }
const flag = (d) => { if (d.length !== 66) throw new Error('unexpected length'); return boolAt(d, 0) }
export const refuse = (status, error, extra = {}) => ({ status, body: { error, chainId: CHAIN_ID, ...extra } })

// The notes of the two answers. The owner approves this wording.
export const SETTINGS_NOTES = {
  all: 'This call writes all four settings at once: the ones you did not mean to change must be sent as they are. `before` is what the vault holds now, `after` what it would hold.',
  moves: 'This call changes the settings only. The band stays where it is; a new width is used the next time the band is moved, as a whole number of the pool\'s tick spacings, at least one.',
  rebalanceOn: 'With auto-rebalance on the keeper moves the band to the price once the price has been outside it for the delay. A band of one token placed to fill at a price is moved instead of being left to fill.',
}
// The same for a curve or a bid-ask, which has ranges and no one band.
export const SHAPE_SETTINGS_NOTES = {
  moves: 'This call changes the settings only. The ranges stay where they are; a new width, which is the core\'s of a curve and one side\'s of a bid-ask, is used the next time the group is moved.',
  off: 'With auto-rebalance off the keeper never moves the ranges. Once the price has left them they earn nothing until you move or close the position.',
}
export const STAKING_NOTES = {
  on: 'With staking on, the position earns the gauge\'s rewards instead of the pool\'s swap fees, and its exit can wait on the gauge. The vault refuses this call if the gauge does not take the position.',
  off: 'With staking off, the position earns the pool\'s swap fees and none of the gauge\'s rewards. This call takes it out of the gauge and pays you the rewards earned so far, and the keeper keeps it out from then on. The vault refuses this call if the gauge does not release the position.',
}

export const isShape = (pos) => pos.strategy === 'curve' || pos.strategy === 'bidAsk'
const MAX_SHAPE_RANGES = 6      // four shells and two ranges for what they could not hold (ShapeKeeperFacet)
/** Every range's own yes or no, as one word: all, none, part, or unread when any of them is. */
export const overRanges = (flags) => (flags.length === 0 || flags.some((x) => x === UNREAD) ? UNREAD : flags.every(Boolean) ? 'all' : flags.some(Boolean) ? 'part' : 'none')
/** The same in an answer: true, false, "part" or "unread". */
export const inGaugeOut = (w) => (w === 'all' ? true : w === 'none' ? false : w)

/** Rule 1 for a call that names a position: null, or why it is refused. */
export function notYours(pos, who, what, plain = 'this API changes a plain band position only', kinds = ['spot']) {
  if (pos === UNREAD) return `the position could not be read: ${what} from an unread answer`
  if (pos.owner === ZERO) return 'no such position, or already closed'
  if (pos.owner !== who) return 'the position belongs to another address'
  if (!BY_ID.get(pos.poolId)) return 'the position is in a pool outside this API\'s list'
  // a curve or a bid-ask has one range or more; a plain band and an order exactly one
  if (!kinds.includes(pos.strategy) || !(pos.ranges.length === 1 || (isShape(pos) && pos.ranges.length >= 1 && pos.ranges.length <= MAX_SHAPE_RANGES))) return plain
  return null
}
export const whyCheck = (why) => [{ check: /belongs|no such/.test(why) ? 'owner' : 'position', result: 'refused', detail: why }]
const tankCheck = (f) => (f.tank === UNREAD || f.minTank === UNREAD ? { check: 'gasTank', result: 'warning', detail: 'your gas tank could not be read' }
  : f.tank < f.minTank ? { check: 'gasTank', result: 'warning', detail: 'your gas tank is under the minimum: a position with an empty tank gets no service until you top it up' }
    : { check: 'gasTank', result: 'ok', detail: 'your gas tank holds the minimum' })

/** The simulation and the gas of ONE built transaction: a refusal, or what the answer carries. */
export function judged(chain, at, checks, eth, what) {
  const [sim, est] = chain.sims
  if (sim.outcome === 'reverted') {
    const name = revertName(sim.data)
    checks.push({ check: 'simulation', result: 'refused', detail: `${what} would fail at this block${name ? ': ' + name : ''}` })
    return { stop: refuse(422, checks.at(-1).detail, { chain: at, checks, simulation: { status: 'reverted', block: chain.block, blockTime: chain.blockTime, error: name } }) }
  }
  let gas = UNREAD, gasOk = false
  if (chain.baseFeeWei !== null && eth !== UNREAD && est.outcome === 'ok' && est.gas !== undefined) {
    const need = est.gas * chain.baseFeeWei * 2n
    gas = { estimate: est.gas.toString(), baseFeeWei: chain.baseFeeWei.toString(), needWei: need.toString(), balanceWei: eth.toString() }
    gasOk = eth >= need
    checks.push({ check: 'gas', result: gasOk ? 'ok' : 'refused', detail: gasOk ? 'your ETH covers the estimated gas at twice the current fee' : 'your ETH does not cover the estimated gas at twice the current fee' })
  } else checks.push({ check: 'gas', result: 'refused', detail: 'the gas could not be estimated or your ETH could not be read' })
  if (!gasOk) return { stop: refuse(422, checks.at(-1).detail, { chain: at, checks }) }
  return { gas, simulation: { status: sim.outcome, block: chain.block, blockTime: chain.blockTime } }
}
export const simsOf = (who, tx) => [{ kind: 'call', from: who, to: tx.to, data: tx.data }, { kind: 'estimate', from: who, to: tx.to, data: tx.data }]

/** What the vault refuses, or would keep without using, in a shape's settings: null, or why (FundsFacet.updateParameters). */
function shapeSettings(pos, pool, after) {
  if (after.autoCompound) return 'a shape never compounds: autoCompound must be false'
  if (after.widthBps % pool.tickSpacing !== 0) return `a shape's width must be a whole number of the pool's tick spacings: a multiple of ${pool.tickSpacing}`
  // the shells are the ranges with a weight: a range for what the shape could not hold has none
  const shells = pos.strategy === 'curve' ? pos.ranges.filter((r) => r.weightBps !== 0).length : 1
  if (shells < 1 || after.widthBps * 2 ** (shells - 1) > MAX_WIDTH_BPS) return `the curve's widest range would be over 24000: its width is the core's doubled ${shells - 1} times`
  return null
}

export async function updateParametersAnswer(req, { readAndSimulate }) {
  const who = req.address.toLowerCase(), id = BigInt(req.positionId)
  const widthBps = Number(req.widthBps), delaySeconds = Number(req.delaySeconds)
  if (id === 0n) return refuse(400, 'positionId: not a position')
  if (!(widthBps >= MIN_WIDTH_BPS && widthBps <= MAX_WIDTH_BPS)) return refuse(422, 'widthBps must be from 1 to 24000')
  if (!(delaySeconds >= 0 && delaySeconds <= MAX_DELAY_S)) return refuse(422, 'delaySeconds must be from 0 to 604800')
  const after = { widthBps, delaySeconds, autoRebalance: req.autoRebalance, autoCompound: req.autoCompound }
  const tx = updateParametersTx({ positionId: id, ...after })
  let pos = UNREAD, why = null, same = false
  const stage = () => [{ to: DIAMOND, data: SEL.getPosition + word(id) }, { to: GAS_BANK, data: SEL.tank + word(BigInt(who)) }, { to: GAS_BANK, data: SEL.minTank },
    { to: MULTICALL3, data: SEL.getEthBalance + word(BigInt(who)) }]
  const sims = ([a]) => {
    pos = get(a[0], decodePosition); why = notYours(pos, who, 'no setting is changed', pos !== UNREAD && pos.strategy === 'limit' ? 'an order\'s settings cannot be changed: withdraw it and place a new one' : undefined, ['spot', 'curve', 'bidAsk'])
    if (!why && isShape(pos)) why = shapeSettings(pos, BY_ID.get(pos.poolId), after)
    same = !why && pos.widthBps === widthBps && pos.delaySeconds === delaySeconds && pos.autoRebalance === after.autoRebalance && pos.autoCompound === after.autoCompound
    return why || same ? [] : simsOf(who, tx)
  }
  const chain = await readAndSimulate([stage], sims)
  if (chain.status !== 'ok') return refuse(422, 'the chain could not be read: no setting is changed from an unread answer', { chain: { status: UNREAD, reasons: chain.reasons } })
  const at = { status: 'ok', block: chain.block, blockTime: chain.blockTime, source: chain.source }
  if (why) return refuse(422, why, { chain: at, checks: whyCheck(why) })
  const pool = BY_ID.get(pos.poolId), a = chain.stages[0]
  const f = { tank: get(a[1], one), minTank: get(a[2], one), eth: get(a[3], one) }
  const before = { widthBps: pos.widthBps, delaySeconds: pos.delaySeconds, autoRebalance: pos.autoRebalance, autoCompound: pos.autoCompound }
  const checks = [{ check: 'owner', result: 'ok', detail: 'the vault names your address as the position\'s owner' }]
  if (same) { checks.push({ check: 'change', result: 'refused', detail: 'these are the position\'s settings already: nothing to send' }); return refuse(422, checks.at(-1).detail, { chain: at, checks, summary: { before } }) }
  checks.push({ check: 'change', result: 'ok', detail: 'at least one setting would change' }, tankCheck(f))
  const j = judged(chain, at, checks, f.eth, 'changing the settings')
  if (j.stop) return j.stop
  responseShape([tx], who)
  const shape = isShape(pos), notes = [SETTINGS_NOTES.all, shape ? SHAPE_SETTINGS_NOTES.moves : SETTINGS_NOTES.moves]
  if (after.autoRebalance && delaySeconds === 0 && widthBps < 2 * pool.tickSpacing) notes.push(DEPOSIT_NOTES.tight)
  if (!shape && after.autoRebalance && !before.autoRebalance) notes.push(SETTINGS_NOTES.rebalanceOn)
  if (!after.autoRebalance) notes.push(shape ? SHAPE_SETTINGS_NOTES.off : DEPOSIT_NOTES.noRebalance)
  if (after.autoRebalance) notes.push(DEPOSIT_NOTES.keeper)
  return { status: 200, body: { chainId: CHAIN_ID, address: who, positionId: id.toString(), chain: at, transactions: [tx],
    summary: { poolId: pool.poolId, pool: pool.pool, tickSpacing: pool.tickSpacing, before, after, notes },
    simulation: j.simulation, gas: j.gas, checks, whatOkDoesNotMean: WHAT_OK_DOES_NOT_MEAN } }
}

export async function stakingAnswer(req, { readAndSimulate }) {
  const who = req.address.toLowerCase(), id = BigInt(req.positionId), stake = req.stake
  if (id === 0n) return refuse(400, 'positionId: not a position')
  const tx = setStakingTx({ positionId: id, stake })
  let pos = UNREAD, pool = null, why = null, f = null, stop = null, checks = []
  const stageA = () => [{ to: DIAMOND, data: SEL.getPosition + word(id) }, { to: DIAMOND, data: SEL.stakingEnabled + word(id) }, { to: DIAMOND, data: SEL.paused },
    { to: GAS_BANK, data: SEL.tank + word(BigInt(who)) }, { to: GAS_BANK, data: SEL.minTank }, { to: MULTICALL3, data: SEL.getEthBalance + word(BigInt(who)) }]
  const stageB = ([a]) => {
    pos = get(a[0], decodePosition); pool = null
    why = notYours(pos, who, 'staking is not changed', 'this API does not change the staking of this kind of position', ['spot', 'limit', 'curve', 'bidAsk'])
    // a pool the list shows without a gauge refuses staking ON only. OFF stays the way out for a position still
    // in a gauge the pool no longer names (RewardsFacet.setStaking pays it through the adapter that held it;
    // Checker, 2026-12-13): there the gauge cannot be asked, and only the vault's own choice is read
    if (!why && stake && !BY_ID.get(pos.poolId).rewardAdapter) why = 'this pool has no gauge: there is nothing to stake in'
    if (why) return []
    pool = BY_ID.get(pos.poolId)
    const calls = [{ to: DIAMOND, data: SEL.approvedPools + pool.poolId.slice(2) }]
    if (pool.rewardAdapter) for (const r of pos.ranges) calls.push({ to: pool.rewardAdapter, data: SEL.isStaked + word(r.tokenId) })
    return calls
  }
  const sims = ([a, b]) => {
    f = null; stop = null; checks = []
    if (why) return []
    f = { enabled: get(a[1], flag), paused: get(a[2], flag), tank: get(a[3], one), minTank: get(a[4], one), eth: get(a[5], one),
      // the vault's record must be this pool's own (word 0), and its gauge the list's (word 7)
      record: get(b[0], (d) => { if (d.length !== 2 + 8 * 64 || addressAt(d, 0) !== pool.pool.toLowerCase()) throw new Error('another record'); return { listed: boolAt(d, 5), gauge: addressAt(d, 7) } }),
      staked: pool.rewardAdapter ? overRanges(pos.ranges.map((_, i) => get(b[1 + i], flag))) : UNREAD }
    checks = [{ check: 'owner', result: 'ok', detail: 'the vault names your address as the position\'s owner' }]
    const add = (check, ok, detail) => { checks.push({ check, result: ok ? 'ok' : 'refused', detail }); if (!ok && !stop) stop = detail }
    if (stake) {
      // staking is an entry: every guard must have been read and pass
      if (f.paused === UNREAD) add('paused', false, 'whether the vault is paused could not be read'); else add('paused', !f.paused, f.paused ? 'the vault is paused: no position is staked' : 'the vault is not paused')
      if (f.record === UNREAD) add('listed', false, 'the pool\'s record could not be read')
      else { add('listed', f.record.listed, f.record.listed ? 'the vault lists the pool' : 'the vault has delisted the pool: no position is staked')
        add('gauge', f.record.gauge === pool.rewardAdapter.toLowerCase(), f.record.gauge === pool.rewardAdapter.toLowerCase() ? 'the vault names the pool\'s gauge' : 'the vault names another gauge, or none, for this pool') }
      if (f.enabled === UNREAD || f.staked === UNREAD) add('change', false, 'whether the position is staked could not be read')
      else add('change', !(f.enabled && f.staked === 'all'), f.enabled && f.staked === 'all' ? 'the position is staked already: nothing to send' : f.staked === 'part' ? 'only some of the position\'s ranges are in the gauge now' : 'the position is not in the gauge now')
    } else {
      // staking off is the way out of a gauge: it is refused only when a successful read says there is nothing to do
      if (!pool.rewardAdapter && f.enabled === false) add('change', false, 'staking is off already: nothing to send')
      else if (!pool.rewardAdapter) checks.push({ check: 'change', result: 'warning', detail: 'this API\'s list names no gauge for this pool, so whether a gauge still holds the position could not be read; the call is built all the same' })
      else if (f.enabled === UNREAD || f.staked === UNREAD) checks.push({ check: 'change', result: 'warning', detail: 'whether the position is staked could not be read; the call is built all the same' })
      else add('change', f.enabled || f.staked !== 'none', f.enabled || f.staked !== 'none' ? 'the position is staked, or set to be' : 'staking is off already and the position is not in the gauge: nothing to send')
    }
    checks.push(tankCheck(f))
    return stop ? [] : simsOf(who, tx)
  }
  const chain = await readAndSimulate([stageA, stageB], sims)
  if (chain.status !== 'ok') return refuse(422, 'the chain could not be read: staking is not changed from an unread answer', { chain: { status: UNREAD, reasons: chain.reasons } })
  const at = { status: 'ok', block: chain.block, blockTime: chain.blockTime, source: chain.source }
  if (why) return refuse(422, why, { chain: at, checks: whyCheck(why) })
  if (stop) return refuse(422, stop, { chain: at, checks })
  const j = judged(chain, at, checks, f.eth, stake ? 'staking the position' : 'taking the position out of the gauge')
  if (j.stop) return j.stop
  responseShape([tx], who)
  return { status: 200, body: { chainId: CHAIN_ID, address: who, positionId: id.toString(), chain: at, transactions: [tx],
    summary: { poolId: pool.poolId, pool: pool.pool, stake, stakingSetBefore: f.enabled, inGaugeBefore: inGaugeOut(f.staked), notes: [stake ? STAKING_NOTES.on : STAKING_NOTES.off] },
    simulation: j.simulation, gas: j.gas, checks, whatOkDoesNotMean: WHAT_OK_DOES_NOT_MEAN } }
}
