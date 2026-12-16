// POST /api/v1/build/harvest and POST /api/v1/build/claim (docs/design_agent_api.md, sections 4 and 5): one
// transaction each on the vault, for the caller's own position. harvest(positionId) collects the swap fees of a
// position that is not in a gauge; claimStakingRewards(positionId) collects the gauge's rewards of one that is.
// Rule 1: the position must read as the caller's own, in a pool of the list, with the plain band strategy; all
// read from the vault, unread refuses. Neither call touches the band or the principal, and neither is paused.
import { CHAIN_ID, DIAMOND, MULTICALL3 } from './addresses.js'
import { POOLS } from './pools.js'
import { word, wordAt, boolAt, addressAt } from './abi.js'
import { harvestTx, claimTx, responseShape } from './build.js'
import { decodePosition } from './positions_read.js'
import { WHAT_OK_DOES_NOT_MEAN, UNREAD } from './withdraw_build.js'
import { refuse, notYours, whyCheck, judged, simsOf, overRanges, inGaugeOut } from './settings_build.js'

export const SELECTORS = { getPosition: '0xeb02c301', getEthBalance: '0x4d2301cc', isStaked: '0xbaa51f86', pendingRewards: '0x7dcb2abf', rewardToken: '0xf7c618c1' }
const SEL = SELECTORS
const BY_ID = new Map(POOLS.map((p) => [p.poolId.toLowerCase(), p]))
const get = (r, f) => { try { return r && r.success ? f(r.data) : UNREAD } catch { return UNREAD } }
const one = (d) => { if (d.length !== 66) throw new Error('unexpected length'); return wordAt(d, 0) }
const flag = (d) => { if (d.length !== 66) throw new Error('unexpected length'); return boolAt(d, 0) }
const addr = (d) => { if (d.length !== 66) throw new Error('unexpected length'); return addressAt(d, 0) }
const PLAIN = 'this API does not collect for this kind of position'

// The notes of the two answers. The owner approves this wording.
const SKIPPED = 'If a token refuses the transfer to you at that moment, that token stays in the vault and the call still succeeds. Compare your balances afterwards.'
export const HARVEST_NOTES = {
  pays: 'This collects the swap fees the position has earned so far and pays them to you. The band and what you deposited are not touched.',
  amounts: 'This API does not forecast the amounts. The simulation says only whether there are fees to collect at this block.',
  skipped: SKIPPED,
}
export const CLAIM_NOTES = {
  pays: 'This collects the rewards the position has earned in its gauge so far and pays them to you in the gauge\'s reward token. The position stays in the gauge.',
  forecast: '`pendingRewards` is what the gauge reports as earned at this block, in the smallest unit of `rewardToken`: a forecast.',
  skipped: SKIPPED,
}

async function earningsAnswer(req, { readAndSimulate }, claim) {
  const who = req.address.toLowerCase(), id = BigInt(req.positionId)
  if (id === 0n) return refuse(400, 'positionId: not a position')
  const tx = claim ? claimTx(id) : harvestTx(id), what = claim ? 'no reward is claimed' : 'no fee is harvested'
  let pos = UNREAD, pool = null, why = null, f = null, stop = null, checks = []
  const stageA = () => [{ to: DIAMOND, data: SEL.getPosition + word(id) }, { to: MULTICALL3, data: SEL.getEthBalance + word(BigInt(who)) }]
  const stageB = ([a]) => {
    pos = get(a[0], decodePosition); pool = null
    why = notYours(pos, who, what, PLAIN, ['spot', 'limit', 'curve', 'bidAsk'])
    if (why) return []
    pool = BY_ID.get(pos.poolId)
    // a pool the list shows without a gauge: no gauge can be asked, and the simulation alone decides
    if (!pool.rewardAdapter) return []
    // every range has a stake of its own: all are asked, never the first alone
    const each = (sel) => pos.ranges.map((r) => ({ to: pool.rewardAdapter, data: sel + word(r.tokenId) }))
    return claim ? [...each(SEL.isStaked), ...each(SEL.pendingRewards), { to: pool.rewardAdapter, data: SEL.rewardToken }] : each(SEL.isStaked)
  }
  const sims = ([a, b]) => {
    f = null; stop = null; checks = []
    if (why) return []
    const g = !!pool.rewardAdapter, n = pos.ranges.length, held = g ? pos.ranges.map((_, i) => get(b[i], flag)) : []
    // the gauge's figure of every range it holds, added up; one of them unread makes the sum unread
    const owed = g && claim ? held.map((h, i) => (h === false ? 0n : get(b[n + i], one))) : []
    f = { eth: get(a[1], one), staked: overRanges(held), pending: owed.length && !owed.includes(UNREAD) ? owed.reduce((x, y) => x + y, 0n) : UNREAD, rewardToken: g && claim ? get(b[2 * n], addr) : UNREAD }
    const some = f.staked === 'all' || f.staked === 'part'
    checks = [{ check: 'owner', result: 'ok', detail: 'the vault names your address as the position\'s owner' }]
    const add = (check, ok, detail) => { checks.push({ check, result: ok ? 'ok' : 'refused', detail }); if (!ok && !stop) stop = detail }
    const warn = (check, detail) => checks.push({ check, result: 'warning', detail })
    // refused only on what a successful read says; an unread gauge warns and the simulation decides
    if (!g) warn('gauge', 'this API\'s list names no gauge for this pool, so whether a gauge holds the position could not be read; the simulation decides')
    else if (f.staked === UNREAD) warn('gauge', 'whether the position is in its gauge could not be read; the simulation decides')
    // a claim is never refused on "the pool's gauge does not hold it": the vault claims through the gauge it noted
    // for the range, which after a repoint is not the list's (Checker, 2026-12-13). The simulation decides.
    else if (claim && !some) warn('gauge', 'the pool\'s gauge does not hold the position. The vault still pays a position an earlier gauge holds, so the simulation decides; swap fees are collected with a harvest')
    else if (claim) add('gauge', true, f.staked === 'part' ? 'some of the position\'s ranges are in the gauge: the claim pays what those have earned' : 'the position is in its gauge')
    else if (f.staked === 'part') add('gauge', false, 'some of the position\'s ranges are in the gauge, and the vault harvests none while any is: turn staking on again, or off, then ask again')
    else add('gauge', !some, some ? 'the position is in its gauge: its earnings are the gauge\'s rewards, collected with a claim' : 'the position is not in a gauge')
    // the gauge's own figure counts only for a position that gauge holds
    if (claim && g && some) {
      if (f.pending === UNREAD) warn('rewards', 'what the gauge reports as earned could not be read')
      // a range outside this gauge may be in an earlier one, which the vault also pays (Auditor, 2026-12-15)
      else if (f.staked === 'part' && f.pending === 0n) warn('rewards', 'the gauge reports nothing earned yet on the ranges it holds. The vault also pays a range an earlier gauge holds, so the simulation decides')
      else add('rewards', f.pending > 0n, f.pending > 0n ? 'the gauge reports rewards earned' : 'the gauge reports nothing earned yet: nothing to claim now')
    }
    return stop ? [] : simsOf(who, tx)
  }
  const chain = await readAndSimulate([stageA, stageB], sims)
  if (chain.status !== 'ok') return refuse(422, `the chain could not be read: ${what} from an unread answer`, { chain: { status: UNREAD, reasons: chain.reasons } })
  const at = { status: 'ok', block: chain.block, blockTime: chain.blockTime, source: chain.source }
  if (why) return refuse(422, why, { chain: at, checks: whyCheck(why) })
  if (stop) return refuse(422, stop, { chain: at, checks })
  if (claim) {
    // claimStakingRewards answers what it claimed, and fails only when no gauge holds any range: a claim that pays
    // nothing runs "ok", and its gas estimate counts no payment (Auditor, 2026-12-16)
    const sim = chain.sims[0], earned = sim.outcome === 'ok' ? get({ success: true, data: sim.data }, one) : UNREAD
    if (earned === 0n) {
      // the adapter answers 0 too when the gauge owes rewards and its payout fails (Auditor, 2026-12-16)
      const owes = f.pending !== UNREAD && f.pending > 0n
      checks.push({ check: 'simulation', result: 'refused', detail: owes ? 'the gauge reports rewards earned, but the claim would not pay them at this block: try again later' : 'the claim would pay nothing at this block: nothing to claim now' })
      return refuse(422, checks.at(-1).detail, { chain: at, checks, simulation: { status: 'ok', block: chain.block, blockTime: chain.blockTime } })
    }
    if (earned === UNREAD && sim.outcome !== 'reverted' && !(f.pending !== UNREAD && f.pending > 0n)) checks.push({ check: 'simulation', result: 'warning', detail: 'what the claim would pay could not be read: it may pay nothing, and need more gas than the estimate says. Ask for this build again before you send it' })
  }
  const j = judged(chain, at, checks, f.eth, claim ? 'claiming the rewards' : 'harvesting the fees')
  if (j.stop) return j.stop
  responseShape([tx], who)
  const token = (x) => ({ address: x })
  const paid = f.staked === 'all' || f.staked === 'part'
  const summary = claim
    ? { poolId: pool.poolId, pool: pool.pool, inGauge: inGaugeOut(f.staked), pendingRewards: f.pending === UNREAD || !paid ? UNREAD : f.pending.toString(), rewardToken: f.rewardToken,
      notes: [CLAIM_NOTES.pays, ...(f.pending === UNREAD || !paid ? [] : [CLAIM_NOTES.forecast]), CLAIM_NOTES.skipped] }
    : { poolId: pool.poolId, pool: pool.pool, token0: token(pool.token0), token1: token(pool.token1), inGauge: inGaugeOut(f.staked), notes: [HARVEST_NOTES.pays, HARVEST_NOTES.amounts, HARVEST_NOTES.skipped] }
  return { status: 200, body: { chainId: CHAIN_ID, address: who, positionId: id.toString(), chain: at, transactions: [tx], summary,
    simulation: j.simulation, gas: j.gas, checks, whatOkDoesNotMean: WHAT_OK_DOES_NOT_MEAN } }
}

export const harvestAnswer = (req, deps) => earningsAnswer(req, deps, false)
export const claimAnswer = (req, deps) => earningsAnswer(req, deps, true)
