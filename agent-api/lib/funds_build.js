// POST /api/v1/build/add-funds (docs/design_agent_api.md, sections 4 and 5): the unsigned transactions that add
// funds to a position's band as it stands: the approvals the wallet still lacks, each of exactly the amount, then
// increaseLiquidity(positionId, amount0, amount1, deadline) on the vault. Like a deposit, and unlike an exit, it
// is REFUSED whenever a guard fails or could not be read. The position must be the caller's own, in a pool of
// the list, with the plain band strategy (rule 1): all three are read from the vault, and unread refuses.
import { CHAIN_ID, DIAMOND, GAS_BANK, MULTICALL3, POSITION_MANAGERS } from './addresses.js'
import { POOLS, TOKENS } from './pools.js'
import { word, wordAt, boolAt, addressAt, intAt } from './abi.js'
import { taken, averageTick, MIN_TICK, MAX_TICK } from './ticks.js'
import { approveTx, addFundsTx, responseShape } from './build.js'
import { decodePosition } from './positions_read.js'
import { revertName, WHAT_OK_DOES_NOT_MEAN, UNREAD } from './withdraw_build.js'
import { DEADLINE_S, TWAP_S } from './deposit_build.js'

export const SELECTORS = { getPosition: '0xeb02c301', paused: '0x5c975abb', entryFeeBps: '0x578334ee', approvedPools: '0x35d75781',
  tank: '0x41087c93', minTank: '0x1fe2534c', getEthBalance: '0x4d2301cc', slot0: '0x3850c7bd', balanceOf: '0x70a08231', allowance: '0xdd62ed3e',
  twapInterval: '0x3c1d5df0', observe: '0x883bdbfd' }
// FundsFacet.increaseLiquidity refuses while the pool's tick is more than ten tick spacings, 1,000 ticks at most,
// from its average tick (TWAPDivergence)
export const MAX_DIVERGENCE_TICKS = 1000
const OBSERVE = SELECTORS.observe + word(32n) + word(2n) + word(BigInt(TWAP_S)) + word(0n)
const SEL = SELECTORS
const BY_ID = new Map(POOLS.map((p) => [p.poolId.toLowerCase(), p]))
const ZERO = '0x' + '0'.repeat(40)
const get = (r, f) => { try { return r && r.success ? f(r.data) : UNREAD } catch { return UNREAD } }
const one = (d) => { if (d.length !== 66) throw new Error('unexpected length'); return wordAt(d, 0) }
const flag = (d) => { if (d.length !== 66) throw new Error('unexpected length'); return boolAt(d, 0) }

// The notes of an add-funds answer. The owner approves this wording.
export const ADD_NOTES = {
  forecast: 'The vault adds to the position\'s band as it stands, takes what that band needs of each token at the pool\'s price when your transaction lands and returns the rest in the same transaction. The entry fee is charged on what it takes, so the fee shown is the most it can be.',
  takes: '`band` is the position\'s band and `takes0`, `takes1` what it would take of your amounts at this block\'s price: a forecast.',
  outside: 'At this block the pool\'s price is outside the position\'s band: the band would take one token only.',
  gate: 'The vault refuses added funds while the pool\'s price is more than ten tick spacings from its recent average.',
  staked: 'For a staked position, adding funds takes it out of the gauge, pays you the rewards earned so far and stakes it again. The vault refuses the whole call if it cannot stake it again.',
}

export async function addFundsAnswer(req, { readAndSimulate }) {
  const who = req.address.toLowerCase(), id = BigInt(req.positionId)
  const amount0 = BigInt(req.amount0), amount1 = BigInt(req.amount1)
  const refuse = (status, error, extra = {}) => ({ status, body: { error, chainId: CHAIN_ID, ...extra } })
  if (id === 0n) return refuse(400, 'positionId: not a position')
  if (amount0 === 0n && amount1 === 0n) return refuse(422, 'both amounts are 0')

  let pos = UNREAD, pool = null, sides = [], why = null
  const stageA = () => [{ to: DIAMOND, data: SEL.getPosition + word(id) }, { to: DIAMOND, data: SEL.paused }, { to: DIAMOND, data: SEL.entryFeeBps },
    { to: GAS_BANK, data: SEL.tank + word(BigInt(who)) }, { to: GAS_BANK, data: SEL.minTank }, { to: MULTICALL3, data: SEL.getEthBalance + word(BigInt(who)) }]
  // the position decides which pool, and so which tokens, are read next
  const stageB = ([a]) => {
    pos = get(a[0], decodePosition); pool = null; sides = []; why = null
    if (pos === UNREAD) why = 'the position could not be read: no funds are added from an unread answer'
    else if (pos.owner === ZERO) why = 'no such position, or already closed'
    else if (pos.owner !== who) why = 'the position belongs to another address'
    else if (!BY_ID.get(pos.poolId)) why = 'the position is in a pool outside this API\'s list'
    else if (pos.strategy !== 'spot' || pos.ranges.length !== 1) why = 'this API adds funds to a plain band position only'
    else if (pos.ranges[0].manager !== POSITION_MANAGERS[BY_ID.get(pos.poolId).venue].toLowerCase()) why = 'the position\'s range is not on the pool\'s position manager'
    if (why) return []
    pool = BY_ID.get(pos.poolId)
    sides = [{ token: pool.token0, amount: amount0 }, { token: pool.token1, amount: amount1 }].filter((s) => s.amount > 0n)
    const calls = [{ to: DIAMOND, data: SEL.approvedPools + pool.poolId.slice(2) }, { to: pool.pool, data: SEL.slot0 },
      { to: DIAMOND, data: SEL.twapInterval }, { to: pool.pool, data: OBSERVE }]
    for (const s of sides) calls.push({ to: s.token, data: SEL.balanceOf + word(BigInt(who)) }, { to: s.token, data: SEL.allowance + word(BigInt(who)) + word(BigInt(DIAMOND)) })
    return calls
  }
  let built = [], facts = null, kinds = []
  const sims = ([a, b], head) => {
    built = []; kinds = []; facts = null
    if (why) return []
    facts = readFacts(a, b)
    if (facts.refusal) return []
    const action = addFundsTx({ positionId: id, amount0, amount1, deadline: head.blockTime + DEADLINE_S })
    const approvals = sides.filter((s, i) => facts.allowance[i] < s.amount).map((s) => approveTx(s.token, s.amount))
    built = [...approvals, action]
    // an approval can be estimated now; the added funds only once nothing is left to approve
    const list = approvals.length ? approvals.map((t) => ({ kind: 'estimate', from: who, to: t.to, data: t.data }))
      : [{ kind: 'call', from: who, to: action.to, data: action.data }, { kind: 'estimate', from: who, to: action.to, data: action.data }]
    kinds = list.map((s) => s.kind)
    return list
  }
  function readFacts(a, b) {
    const f = { paused: get(a[1], flag), feeBps: get(a[2], (d) => { const v = one(d); if (v > 100n) throw new Error('over the cap'); return v }),
      tank: get(a[3], one), minTank: get(a[4], one), eth: get(a[5], one),
      // the vault's record must be this pool's own: its word 0 is the pool's address
      listed: get(b[0], (d) => { if (d.length !== 2 + 8 * 64 || addressAt(d, 0) !== pool.pool.toLowerCase()) throw new Error('another record'); return boolAt(d, 5) }),
      sqrt: get(b[1], (d) => { const v = wordAt(d, 0); if (v === 0n || v >> 160n) throw new Error('not a price'); return v }),
      tick: get(b[1], (d) => { const v = intAt(d, 1); if (v < BigInt(MIN_TICK) || v > BigInt(MAX_TICK)) throw new Error('not a tick'); return Number(v) }),
      avgTick: get(b[3], (d) => { if (get(b[2], one) !== BigInt(TWAP_S)) throw new Error('another interval'); if (wordAt(d, 0) !== 64n || wordAt(d, 2) !== 2n) throw new Error('unexpected shape'); return averageTick(intAt(d, 3), intAt(d, 4), TWAP_S) }),
      balance: sides.map((_, i) => get(b[4 + 2 * i], one)), allowance: sides.map((_, i) => get(b[5 + 2 * i], one)) }
    const checks = [{ check: 'owner', result: 'ok', detail: 'the vault names your address as the position\'s owner' }]
    const add = (check, ok, detail) => { checks.push({ check, result: ok ? 'ok' : 'refused', detail }); if (!ok && !f.refusal) f.refusal = detail }
    const unread = (...v) => v.some((x) => x === UNREAD)
    if (unread(f.paused)) add('paused', false, 'whether the vault is paused could not be read'); else add('paused', !f.paused, f.paused ? 'the vault is paused: no funds can be added' : 'the vault is not paused')
    if (unread(f.listed)) add('listed', false, 'the pool\'s record could not be read'); else add('listed', f.listed, f.listed ? 'the vault lists the pool' : 'the vault has delisted the pool: no funds can be added')
    add('entryFee', !unread(f.feeBps), unread(f.feeBps) ? 'the entry fee could not be read' : 'the entry fee was read from the vault')
    if (unread(...f.balance)) add('balance', false, 'your token balance could not be read')
    else { const short = sides.findIndex((s, i) => f.balance[i] < s.amount); add('balance', short < 0, short < 0 ? 'your balance covers the amounts' : `your balance of ${TOKENS[sides[short].token].symbol} is short of the amount`) }
    add('allowance', !unread(...f.allowance), unread(...f.allowance) ? 'your allowance to the vault could not be read' : 'your allowance to the vault was read')
    // the tank is no guard here (rule 4 names it for a first deposit): it is said, not refused
    if (unread(f.tank, f.minTank)) checks.push({ check: 'gasTank', result: 'warning', detail: 'your gas tank could not be read' })
    else if (f.tank < f.minTank) checks.push({ check: 'gasTank', result: 'warning', detail: 'your gas tank is under the minimum: a position with an empty tank gets no service until you top it up' })
    else checks.push({ check: 'gasTank', result: 'ok', detail: 'your gas tank holds the minimum' })
    // the vault's own average-price gate, read here so that no approval is sent for a call it would refuse now
    // (Auditor, 2026-12-13). Unread says nothing: the simulation of the second answer decides then.
    if (unread(f.tick, f.avgTick)) checks.push({ check: 'averagePrice', result: 'warning', detail: 'the pool\'s average price could not be read; the vault refuses added funds while the price is far from it' })
    else {
      const limit = Math.min(10 * pool.tickSpacing, MAX_DIVERGENCE_TICKS)
      add('averagePrice', Math.abs(f.avgTick - f.tick) <= limit, Math.abs(f.avgTick - f.tick) <= limit ? 'the pool\'s price is within the vault\'s limit of its recent average' : 'the pool\'s price is more than ten tick spacings from its recent average: the vault would refuse the added funds now')
    }
    // the forecast of what the band takes. An unread forecast refuses nothing; one that was read and takes
    // NOTHING of the amounts refuses, before any approval is handed out (Auditor, 2026-12-13: the call would
    // revert with no name, after an approval's gas was spent)
    f.takes = null
    if (!unread(f.sqrt)) { try { f.takes = taken(amount0, amount1, pos.ranges[0].tickLower, pos.ranges[0].tickUpper, f.sqrt) } catch { f.takes = null } }
    if (f.takes) add('takes', f.takes[0] > 0n || f.takes[1] > 0n, f.takes[0] > 0n || f.takes[1] > 0n ? 'the position\'s band would take some of your amounts at this block\'s price' : 'at this block\'s price the position\'s band would take nothing of these amounts: with the price inside the band it needs both tokens, outside it only one of them, and dust is too small')
    f.checks = checks
    return f
  }

  const chain = await readAndSimulate([stageA, stageB], sims)
  if (chain.status !== 'ok') return refuse(422, 'the chain could not be read: no funds are added from an unread answer', { chain: { status: UNREAD, reasons: chain.reasons } })
  const at = { status: 'ok', block: chain.block, blockTime: chain.blockTime, source: chain.source }
  if (why) return refuse(422, why, { chain: at, checks: [{ check: /could not be read/.test(why) ? 'position' : /belongs|no such/.test(why) ? 'owner' : 'position', result: 'refused', detail: why }] })
  const checks = facts.checks
  if (facts.refusal) return refuse(422, facts.refusal, { chain: at, checks })

  const needsApproval = built.length > 1
  const sim = needsApproval ? null : chain.sims[kinds.indexOf('call')]
  // a call the chain would refuse is refused here by its own name, before the gas is looked at
  if (sim && sim.outcome === 'reverted') {
    const name = revertName(sim.data)
    checks.push({ check: 'simulation', result: 'refused', detail: `adding the funds would fail at this block${name ? ': ' + name : ''}` })
    return refuse(422, checks.at(-1).detail, { chain: at, checks, simulation: { status: 'reverted', block: chain.block, blockTime: chain.blockTime, error: name } })
  }
  // the gas: every estimate must have been read, and the wallet's ETH must cover them at twice the fee
  const est = chain.sims.filter((_, i) => kinds[i] === 'estimate')
  let gas = UNREAD, gasOk = false
  if (chain.baseFeeWei !== null && facts.eth !== UNREAD && est.length > 0 && est.every((s) => s.outcome === 'ok' && s.gas !== undefined)) {
    const units = est.reduce((x, s) => x + s.gas, 0n), need = units * chain.baseFeeWei * 2n
    gas = { estimate: units.toString(), baseFeeWei: chain.baseFeeWei.toString(), needWei: need.toString(), balanceWei: facts.eth.toString() }
    gasOk = facts.eth >= need
    checks.push({ check: 'gas', result: gasOk ? 'ok' : 'refused', detail: gasOk ? 'your ETH covers the estimated gas at twice the current fee' : 'your ETH does not cover the estimated gas at twice the current fee' })
  } else checks.push({ check: 'gas', result: 'refused', detail: 'the gas could not be estimated or your ETH could not be read' })
  if (!gasOk) return refuse(422, checks.at(-1).detail, { chain: at, checks })

  responseShape(built, who, pool.poolId)
  const simulation = needsApproval
    ? { status: UNREAD, block: chain.block, blockTime: chain.blockTime, note: 'the added funds cannot be simulated before their approvals are on chain. Send the approvals, wait until they have landed, then ask for this build again: its simulation then runs. Send the transaction from that second answer. `gas` here counts the approvals only.' }
    : { status: sim.outcome, block: chain.block, blockTime: chain.blockTime }
  const token = (x) => ({ address: x, symbol: TOKENS[x].symbol, decimals: TOKENS[x].decimals })
  const fee = (x) => (x * facts.feeBps / 10000n).toString()
  const notes = [ADD_NOTES.forecast, ADD_NOTES.gate]
  if (facts.takes) { notes.push(ADD_NOTES.takes); if (amount0 > 0n && amount1 > 0n && facts.takes.some((x) => x === 0n)) notes.push(ADD_NOTES.outside) }
  if (pool.rewardAdapter) notes.push(ADD_NOTES.staked)
  return { status: 200, body: {
    chainId: CHAIN_ID, address: who, positionId: id.toString(), chain: at, transactions: built,
    summary: { forecast: facts.takes ? 'estimate' : 'none', poolId: pool.poolId, pool: pool.pool, token0: token(pool.token0), token1: token(pool.token1),
      amount0: amount0.toString(), amount1: amount1.toString(), entryFeeBps: Number(facts.feeBps), entryFeeMax0: fee(amount0), entryFeeMax1: fee(amount1),
      band: { tickLower: pos.ranges[0].tickLower, tickUpper: pos.ranges[0].tickUpper, tickSpacing: pool.tickSpacing },
      takes0: facts.takes ? facts.takes[0].toString() : UNREAD, takes1: facts.takes ? facts.takes[1].toString() : UNREAD,
      deadline: chain.blockTime + DEADLINE_S, notes },
    simulation, gas, checks, whatOkDoesNotMean: WHAT_OK_DOES_NOT_MEAN } }
}
