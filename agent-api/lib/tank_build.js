// POST /api/v1/build/tank-top-up and POST /api/v1/build/tank-withdraw (docs/design_agent_api.md, sections 4 and
// 5): the caller's own gas tank in the gas bank. A top-up is depositGas(caller) with at most 0.05 ETH; a
// withdrawal is withdrawGas(amount), which the gas bank pays to whoever sends it. Each comes alone in its answer.
// Neither answer is kept (lib/handler.js): asked again after the transaction was sent, it must read the chain anew.
import { CHAIN_ID, GAS_BANK, MULTICALL3 } from './addresses.js'
import { word, wordAt } from './abi.js'
import { topUpTx, tankWithdrawTx, responseShape, MAX_TOP_UP_WEI } from './build.js'
import { revertName, WHAT_OK_DOES_NOT_MEAN, UNREAD } from './withdraw_build.js'

export const SELECTORS = { tank: '0x41087c93', minTank: '0x1fe2534c', getEthBalance: '0x4d2301cc' }
const SEL = SELECTORS
const get = (r, f) => { try { return r && r.success ? f(r.data) : UNREAD } catch { return UNREAD } }
const one = (d) => { if (d.length !== 66) throw new Error('unexpected length'); return wordAt(d, 0) }

// The notes of the two tank answers. The owner approves this wording.
export const TANK_NOTES = {
  topUp: 'The ETH goes to the tank of the `address` you gave, whoever sends the transaction, and only that address can withdraw it: send it from that address. The keeper\'s work on its positions is paid from the tank, and what is unused can be withdrawn at any time.',
  withdraw: 'The gas bank pays the ETH to the address that sends this transaction: your own.',
  under: 'This leaves your gas tank under the minimum: a position with an empty tank gets no service until you top it up.',
  whole: 'This empties your gas tank: your positions get no service until you top it up.',
}

const reads = (who) => () => [{ to: GAS_BANK, data: SEL.tank + word(BigInt(who)) }, { to: GAS_BANK, data: SEL.minTank }, { to: MULTICALL3, data: SEL.getEthBalance + word(BigInt(who)) }]
const refuse = (status, error, extra = {}) => ({ status, body: { error, chainId: CHAIN_ID, ...extra } })

async function tankAnswer({ who, tx, value, readAndSimulate, judge, what }) {
  const sims = () => [{ kind: 'call', from: who, to: tx.to, data: tx.data, value: tx.value }, { kind: 'estimate', from: who, to: tx.to, data: tx.data, value: tx.value }]
  const chain = await readAndSimulate([reads(who)], sims)
  if (chain.status !== 'ok') return refuse(422, `the chain could not be read: no ${what} is built from an unread answer`, { chain: { status: UNREAD, reasons: chain.reasons } })
  const at = { status: 'ok', block: chain.block, blockTime: chain.blockTime, source: chain.source }
  const a = chain.stages[0], f = { tank: get(a[0], one), minTank: get(a[1], one), eth: get(a[2], one) }
  const checks = []
  const stop = judge(f, checks)
  if (stop) return refuse(422, stop, { chain: at, checks })
  // a wallet that does not hold the top-up itself: said as that, before the estimate (a node cannot estimate
  // a call whose value the sender lacks, and "the gas could not be estimated" hid the reason; seen live 2026-12-13)
  if (value > 0n && f.eth !== UNREAD && f.eth < value) {
    checks.push({ check: 'gas', result: 'refused', detail: 'your ETH does not cover the top-up and the estimated gas at twice the current fee' })
    return refuse(422, checks.at(-1).detail, { chain: at, checks })
  }
  const [sim, est] = chain.sims
  if (sim.outcome === 'reverted') {
    const name = revertName(sim.data)
    checks.push({ check: 'simulation', result: 'refused', detail: `the ${what} would fail at this block${name ? ': ' + name : ''}` })
    return refuse(422, checks.at(-1).detail, { chain: at, checks, simulation: { status: 'reverted', block: chain.block, blockTime: chain.blockTime, error: name } })
  }
  let gas = UNREAD, gasOk = false
  if (chain.baseFeeWei !== null && f.eth !== UNREAD && est.outcome === 'ok' && est.gas !== undefined) {
    const need = est.gas * chain.baseFeeWei * 2n + value
    gas = { estimate: est.gas.toString(), baseFeeWei: chain.baseFeeWei.toString(), needWei: need.toString(), balanceWei: f.eth.toString() }
    gasOk = f.eth >= need
    checks.push({ check: 'gas', result: gasOk ? 'ok' : 'refused', detail: gasOk ? `your ETH covers ${value ? 'the top-up and ' : ''}the estimated gas at twice the current fee` : `your ETH does not cover ${value ? 'the top-up and ' : ''}the estimated gas at twice the current fee` })
  } else checks.push({ check: 'gas', result: 'refused', detail: 'the gas could not be estimated or your ETH could not be read' })
  if (!gasOk) return refuse(422, checks.at(-1).detail, { chain: at, checks })
  responseShape([tx], who)
  return { ok: true, at, f, gas, checks, simulation: { status: sim.outcome, block: chain.block, blockTime: chain.blockTime } }
}

export async function tankTopUpAnswer(req, { readAndSimulate }) {
  const who = req.address.toLowerCase(), wei = BigInt(req.amountWei)
  if (wei === 0n || wei > MAX_TOP_UP_WEI) return refuse(422, `amountWei must be from 1 to ${MAX_TOP_UP_WEI} (0.05 ETH)`)
  const tx = topUpTx(who, wei)
  const r = await tankAnswer({ who, tx, value: wei, readAndSimulate, what: 'top-up', judge: (f, checks) => {
    checks.push({ check: 'gasTank', result: f.tank === UNREAD ? 'warning' : 'ok', detail: f.tank === UNREAD ? 'your gas tank could not be read; the top-up is built all the same' : 'your gas tank was read' })
    return null
  } })
  if (!r.ok) return r
  const after = r.f.tank === UNREAD ? UNREAD : r.f.tank + wei
  return { status: 200, body: { chainId: CHAIN_ID, address: who, chain: r.at, transactions: [tx],
    summary: { amountWei: wei.toString(), tankWei: r.f.tank === UNREAD ? UNREAD : r.f.tank.toString(), tankAfterWei: after === UNREAD ? UNREAD : after.toString(),
      gasTankMinWei: r.f.minTank === UNREAD ? UNREAD : r.f.minTank.toString(), notes: [TANK_NOTES.topUp] },
    simulation: r.simulation, gas: r.gas, checks: r.checks, whatOkDoesNotMean: WHAT_OK_DOES_NOT_MEAN } }
}

export async function tankWithdrawAnswer(req, { readAndSimulate }) {
  const who = req.address.toLowerCase(), wei = BigInt(req.amountWei)
  if (wei === 0n) return refuse(422, 'amountWei must be at least 1')
  const tx = tankWithdrawTx(wei)
  // rule 1: the amount is at most the caller's tank, so an unread tank refuses
  const r = await tankAnswer({ who, tx, value: 0n, readAndSimulate, what: 'withdrawal', judge: (f, checks) => {
    if (f.tank === UNREAD) { checks.push({ check: 'gasTank', result: 'refused', detail: 'your gas tank could not be read' }); return checks.at(-1).detail }
    if (f.tank < wei) { checks.push({ check: 'gasTank', result: 'refused', detail: 'your gas tank holds less than that amount' }); return checks.at(-1).detail }
    checks.push({ check: 'gasTank', result: 'ok', detail: 'your gas tank holds the amount' })
    return null
  } })
  if (!r.ok) return r
  const after = r.f.tank - wei
  const notes = [TANK_NOTES.withdraw]
  if (after === 0n) notes.push(TANK_NOTES.whole)
  else if (r.f.minTank !== UNREAD && after < r.f.minTank) notes.push(TANK_NOTES.under)
  return { status: 200, body: { chainId: CHAIN_ID, address: who, chain: r.at, transactions: [tx],
    summary: { amountWei: wei.toString(), tankWei: r.f.tank.toString(), tankAfterWei: after.toString(),
      gasTankMinWei: r.f.minTank === UNREAD ? UNREAD : r.f.minTank.toString(), notes },
    simulation: r.simulation, gas: r.gas, checks: r.checks, whatOkDoesNotMean: WHAT_OK_DOES_NOT_MEAN } }
}
