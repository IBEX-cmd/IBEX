// POST /api/v1/build/withdraw (docs/design_agent_api.md, sections 3 and 4): the one unsigned transaction that
// closes a position, withdraw(positionId, false) on the vault, with a forecast, a simulation and the checks.
// An exit is never refused for a failed read: only two answers stop it, each from a read that SUCCEEDED: the
// position belongs to another address, or it has no owner (no such position, or already closed).
import { CHAIN_ID, DIAMOND, MULTICALL3, POSITION_MANAGERS } from './addresses.js'
import { POOLS, TOKENS } from './pools.js'
import { word, wordAt, addressAt, intAt, boolAt } from './abi.js'
import { withdrawTx, responseShape } from './build.js'
import { decodePosition, MAX_RANGES } from './positions_read.js'
import { amountsFor, MIN_TICK, MAX_TICK } from './ticks.js'
import { ERRORS } from './errors.js'

export const UNREAD = 'unread'
export const SELECTORS = { getPosition: '0xeb02c301', paused: '0x5c975abb', exitFeeBps: '0x57b17a52', approvedPools: '0x35d75781',
  slot0: '0x3850c7bd', positions: '0x99fbab88', getEthBalance: '0x4d2301cc' }
const SEL = SELECTORS
const BY_ID = new Map(POOLS.map((p) => [p.poolId.toLowerCase(), p]))
const ZERO = '0x' + '0'.repeat(40)
const get = (r, f) => { try { return r && r.success ? f(r.data) : UNREAD } catch { return UNREAD } }
const one = (d) => { if (d.length !== 66) throw new Error('unexpected length'); return wordAt(d, 0) }
const tickAt = (d, i) => { const v = intAt(d, i); if (v < BigInt(MIN_TICK) || v > BigInt(MAX_TICK)) throw new Error('not a tick'); return Number(v) }

// Fixed text on every build response (design section 4, item 4). The owner approves this wording.
export const WHAT_OK_DOES_NOT_MEAN = [
  'The price and the vault\'s state can change before your transaction lands: a keeper move, a pause, a delisting.',
  'A withdrawal that succeeds can still pay only one token: if a token refuses the transfer to you at that moment, that token stays in the vault. Compare your balances after every withdrawal.',
  'A withdrawal has no minimum payout and no deadline on chain: the amounts shown are a forecast, not a floor.',
  'The vault refuses a withdrawal in the first minute after the deposit.',
  'Closing a position ends its stop or limit order. Your gas tank stays in the gas bank until you withdraw it.',
  '"ok" says the call would have run at that block, from your address. It does not say the call is wise.',
]

/** What a simulation's revert was, from its data: one of the vault's own errors by name, else the selector
 *  alone. Revert text is never passed on. */
export function revertName(data) {
  if (typeof data !== 'string' || data.length < 10) return null
  return ERRORS[data.slice(0, 10)] ?? data.slice(0, 10)
}

export async function withdrawAnswer({ address, positionId }, { readAndSimulate }) {
  const who = address.toLowerCase(), id = BigInt(positionId)
  const tx = withdrawTx(id)
  let pos = UNREAD, pool = null, rangeAt = []
  const stageA = () => [{ to: DIAMOND, data: SEL.getPosition + word(id) }, { to: DIAMOND, data: SEL.paused }, { to: DIAMOND, data: SEL.exitFeeBps },
    { to: MULTICALL3, data: SEL.getEthBalance + word(BigInt(who)) }]
  const stageB = ([a]) => {
    pos = get(a[0], decodePosition)
    pool = pos === UNREAD ? null : BY_ID.get(pos.poolId) ?? null
    rangeAt = []
    if (!pool || pos.owner !== who || pos.ranges.length > MAX_RANGES) return []
    const calls = [{ to: DIAMOND, data: SEL.approvedPools + pool.poolId.slice(2) }, { to: pool.pool, data: SEL.slot0 }]
    rangeAt = pos.ranges.map((r) => (r.manager === POSITION_MANAGERS[pool.venue].toLowerCase()
      ? calls.push({ to: POSITION_MANAGERS[pool.venue], data: SEL.positions + word(r.tokenId) }) - 1 : -1))
    return calls
  }
  const sims = () => [{ kind: 'call', from: who, to: tx.to, data: tx.data }, { kind: 'estimate', from: who, to: tx.to, data: tx.data }]
  const chain = await readAndSimulate([stageA, stageB], sims)
  const ok = chain.status === 'ok'
  const checks = []
  const add = (check, result, detail) => checks.push({ check, result, detail })

  // --- the only two refusals
  // (a position with no owner is refused whoever asks: the zero address is what a closed position reads as)
  if (ok && pos !== UNREAD && (pos.owner !== who || pos.owner === ZERO)) {
    const reason = pos.owner === ZERO ? 'no such position, or already closed' : 'the position belongs to another address'
    add('owner', 'refused', reason)
    return { status: 422, body: { error: reason, chainId: CHAIN_ID, chain: { status: 'ok', block: chain.block, blockTime: chain.blockTime, source: chain.source }, checks } }
  }
  if (ok && pos !== UNREAD) add('owner', 'ok', 'the vault names your address as the position\'s owner')
  else add('owner', 'warning', 'the position\'s owner could not be read; the transaction is built all the same, and the vault refuses it unless you own the position')

  // --- the forecast: what the ranges hold at the pool's price, less the exit fee
  let summary = { forecast: 'none', note: !ok || pos === UNREAD ? 'the position could not be read' : pool ? 'no forecast for a position of this shape' : 'no forecast for a position in a pool outside this API\'s list' }
  if (ok && pos !== UNREAD && pool && rangeAt.length === pos.ranges.length && pos.ranges.length > 0) {
    const b = chain.stages[1]
    // the vault's record must be this pool's own: its word 0 is the pool's address
    const listed = get(b[0], (d) => { if (d.length !== 2 + 8 * 64 || addressAt(d, 0) !== pool.pool.toLowerCase()) throw new Error('another record'); return boolAt(d, 5) })
    const sqrt = get(b[1], (d) => { const v = wordAt(d, 0); if (v === 0n || v >> 160n) throw new Error('not a price'); return v })
    const paused = get(chain.stages[0][1], (d) => { if (d.length !== 66) throw new Error('unexpected length'); return boolAt(d, 0) })
    const feeBps = get(chain.stages[0][2], (d) => { const v = one(d); if (v > 100n) throw new Error('over the cap'); return v })
    let sum0 = 0n, sum1 = 0n, whole = sqrt !== UNREAD
    pos.ranges.forEach((r, k) => {
      const liq = rangeAt[k] < 0 ? UNREAD : get(b[rangeAt[k]], (x) => {
        if (addressAt(x, 2) !== pool.token0.toLowerCase() || addressAt(x, 3) !== pool.token1.toLowerCase() || tickAt(x, 5) !== r.tickLower || tickAt(x, 6) !== r.tickUpper) throw new Error('another position')
        const v = wordAt(x, 7); if (v >> 128n) throw new Error('not a liquidity'); return v })
      if (liq === UNREAD || !whole) { whole = false; return }
      try { const [a0, a1] = amountsFor(liq, r.tickLower, r.tickUpper, sqrt); sum0 += a0; sum1 += a1 } catch { whole = false }
    })
    const token = (a) => ({ address: a, symbol: TOKENS[a].symbol, decimals: TOKENS[a].decimals })
    if (whole && listed !== UNREAD && paused !== UNREAD && feeBps !== UNREAD) {
      const bps = paused || !listed ? 0n : feeBps
      const f0 = sum0 * bps / 10000n, f1 = sum1 * bps / 10000n
      summary = { forecast: 'estimate', pool: pool.pool, token0: token(pool.token0), token1: token(pool.token1),
        principal0: sum0.toString(), principal1: sum1.toString(), exitFeeBps: Number(bps), exitFee0: f0.toString(), exitFee1: f1.toString(),
        payout0: (sum0 - f0).toString(), payout1: (sum1 - f1).toString(),
        note: 'a forecast at this block\'s price, not a floor: a withdrawal has no minimum payout. Fees and rewards not yet collected are paid on top and are not in it.' }
    } else summary = { forecast: 'none', note: 'the position\'s amounts could not be read' }
  }

  // --- the simulation and the gas
  const sim = ok ? chain.sims[0] : { outcome: UNREAD }, est = ok ? chain.sims[1] : { outcome: UNREAD }
  const simulation = { status: sim.outcome, ...(ok ? { block: chain.block, blockTime: chain.blockTime } : {}), ...(sim.outcome === 'reverted' ? { error: revertName(sim.data) } : {}) }
  const balance = ok ? get(chain.stages[0][3], one) : UNREAD
  let gas = UNREAD
  if (est.outcome === 'ok' && ok && chain.baseFeeWei !== null && balance !== UNREAD) {
    // twice the block's base fee, as the design's guard: a fee guard on this chain needs that headroom
    const need = est.gas * chain.baseFeeWei * 2n
    add('gas', balance >= need ? 'ok' : 'warning', balance >= need ? 'your ETH covers the estimated gas at twice the current fee' : 'your ETH does not cover the estimated gas at twice the current fee')
    gas = { estimate: est.gas.toString(), baseFeeWei: chain.baseFeeWei.toString(), needWei: need.toString(), balanceWei: balance.toString() }
  } else {
    add('gas', 'warning', 'the gas could not be estimated or your ETH could not be read')
  }
  const transactions = [tx]
  responseShape(transactions)
  return { status: 200, body: {
    chainId: CHAIN_ID, address: who, positionId: id.toString(),
    chain: ok ? { status: 'ok', block: chain.block, blockTime: chain.blockTime, source: chain.source } : { status: UNREAD, reasons: chain.reasons },
    transactions, summary, simulation, gas, checks, whatOkDoesNotMean: WHAT_OK_DOES_NOT_MEAN } }
}
