// How the agent API reads the chain (docs/design_agent_api.md, section 4 item 3 and rule 9's measurement):
// - the head is read FIRST, and every call is then made AT that block's number, on the same endpoint, so an
//   answer never mixes two states of a load-balanced endpoint;
// - a head older than 30 seconds is not used;
// - every request has its own short timeout (a slow sample in the measurement took 25 s end to end);
// - publicnode first, the official RPC second; both failed in the same minute twice in a day, so a caller
//   must be ready for "unread", and never turns it into a zero or a guess.
// Read calls only: eth_getBlockByNumber, eth_call, for a build's simulation eth_estimateGas, and for the sale after
// a withdrawal that one transaction: its receipt, itself and the wallet's transaction count. No key, no state.
import { MULTICALL3 } from './addresses.js'
import { encodeAggregate3, decodeAggregate3, isHex } from './abi.js'

// windowS: how old the head may be, from its own timestamp, when the LAST request of a read is sent at it.
// publicnode answers eth_call only for blocks about 64 to 100 behind its head (7 to 10 seconds; older gets
// HTTP 403 "Archive requests require a personal token"; measured by the Checker, 2026-12-13), so a read
// there must be over within 5 seconds of its head or it moves to the official RPC, which answered thousands
// of blocks back. The design's limit for any answer is 30 seconds.
export const MAX_HEAD_AGE_S = 30
export const ENDPOINTS = [
  { name: 'publicnode', url: 'https://robinhood-rpc.publicnode.com', windowS: 5 },
  { name: 'official', url: 'https://rpc.mainnet.chain.robinhood.com', windowS: MAX_HEAD_AGE_S },
]
export const TIMEOUT_MS = 4000
// a whole read, both endpoints and every stage: past this nothing more is sent and what is left is 'timeout'
export const DEADLINE_MS = 12_000
export const CALLS_A_REQUEST = 250
export const MAX_CALLS = 2000
export const MAX_SIMS = 6   // simulated calls and gas estimates of one build
const QUANTITY = /^0x(0|[1-9a-f][0-9a-f]*)$/

async function post(url, method, params, { fetch, timeoutMs, abortAfter, now, endAt }) {
  // never past the read's own deadline
  const leftMs = endAt - now()
  if (!(leftMs > 0)) { const e = new Error('deadline'); e.name = 'TimeoutError'; throw e }
  timeoutMs = Math.max(1, Math.min(timeoutMs, Math.ceil(leftMs)))
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', 'user-agent': 'ibex-agent-api/1' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: abortAfter(timeoutMs),
    redirect: 'error',
  })
  if (!res.ok) throw new Error(`http ${res.status}`)
  const body = await res.json()
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('rpc error')
  if (body.error !== undefined) {
    // an execution revert is an ANSWER about the call, and only that: the node's revert code and its own two
    // words (both endpoints, measured 2026-12-13). Every other error is a failed request.
    const e = body.error
    if (e && typeof e === 'object' && e.code === 3 && typeof e.message === 'string' && e.message.startsWith('execution reverted')) {
      const err = new Error('reverted'); err.revertData = isHex(e.data) ? e.data.toLowerCase() : null; throw err
    }
    throw new Error('rpc error')
  }
  return body.result
}

// One simulated call or gas estimate of a build, made AT the read's own block on the same endpoint. It never
// fails the read: its outcome is one of three words (design section 4, item 3).
async function simulateOne(endpoint, head, sim, left, opts) {
  try {
    if (!(left() > 0)) return { outcome: 'unread' }
    const call = { from: sim.from, to: sim.to, data: sim.data }
    if (sim.value !== undefined && sim.value !== '0') call.value = '0x' + BigInt(sim.value).toString(16)
    const method = sim.kind === 'estimate' ? 'eth_estimateGas' : 'eth_call'
    const result = await post(endpoint.url, method, [call, head.number], { ...opts, timeoutMs: Math.max(1, Math.min(opts.timeoutMs, Math.ceil(left() * 1000))) })
    if (sim.kind === 'estimate') return QUANTITY.test(result) ? { outcome: 'ok', gas: BigInt(result) } : { outcome: 'unread' }
    return isHex(result) ? { outcome: 'ok', data: result } : { outcome: 'unread' }
  } catch (e) {
    return e && e.message === 'reverted' ? { outcome: 'reverted', data: e.revertData } : { outcome: 'unread' }
  }
}

// One transaction, its receipt, its block's time and how many transactions `address` had sent at the head, all from
// the endpoint the rest is read from. {known: false} when the endpoint has no receipt for the hash: it has not landed
// there yet, or there is no such transaction. Anything that does not fit together fails the read on this endpoint.
const HASH = /^0x[0-9a-f]{64}$/
async function readTx(endpoint, head, { hash, address }, left, opts) {
  const ask = (method, params) => {
    const s = left()
    if (!(s > 0)) throw new Error('old head')
    return post(endpoint.url, method, params, { ...opts, timeoutMs: Math.max(1, Math.min(opts.timeoutMs, Math.ceil(s * 1000))) })
  }
  const [tx, rc, count] = await Promise.all([ask('eth_getTransactionByHash', [hash]), ask('eth_getTransactionReceipt', [hash]), ask('eth_getTransactionCount', [address, head.number])])
  if (rc === null) return { known: false }
  const low = (v) => (typeof v === 'string' ? v.toLowerCase() : v), isAddr = (v) => isHex(v) && v.length === 42
  if (!tx || !rc || low(tx.hash) !== hash || low(rc.transactionHash) !== hash || !QUANTITY.test(tx.nonce) || !QUANTITY.test(count) || !QUANTITY.test(rc.blockNumber) || !HASH.test(low(rc.blockHash))
    || !['0x0', '0x1'].includes(rc.status) || !isAddr(tx.from) || !(tx.to === null || isAddr(tx.to)) || !isHex(tx.input) || !Array.isArray(rc.logs)
    || !rc.logs.every((l) => l && isAddr(l.address) && isHex(l.data) && Array.isArray(l.topics) && l.topics.every((t) => HASH.test(low(t))))) throw new Error('bad answer')
  // a receipt from past the head this read is made at would mix two states
  if (BigInt(rc.blockNumber) > BigInt(head.number)) throw new Error('old head')
  const block = await ask('eth_getBlockByNumber', [rc.blockNumber, false])
  if (!block || low(block.hash) !== low(rc.blockHash) || !QUANTITY.test(block.timestamp)) throw new Error('bad answer')
  return { known: true, ok: rc.status === '0x1', from: low(tx.from), to: low(tx.to), input: low(tx.input), nonce: Number(BigInt(tx.nonce)), count: Number(BigInt(count)), time: Number(BigInt(block.timestamp)),
    logs: rc.logs.map((l) => ({ address: low(l.address), topics: l.topics.map(low), data: low(l.data) })) }
}

async function readOn(endpoint, stages, opts) {
  const head = await post(endpoint.url, 'eth_getBlockByNumber', ['latest', false], opts)
  if (!head || typeof head !== 'object' || !QUANTITY.test(head.number) || !QUANTITY.test(head.timestamp)) throw new Error('bad head')
  const time = Number(BigInt(head.timestamp))
  const windowS = Math.min(endpoint.windowS ?? MAX_HEAD_AGE_S, MAX_HEAD_AGE_S)
  const age = () => opts.now() / 1000 - time
  // a head from the future by more than the limit is a clock that cannot be trusted either
  if (!(age() >= -MAX_HEAD_AGE_S)) throw new Error('old head')
  const done = []
  const txRead = opts.txOf ? await readTx(endpoint, head, opts.txOf, () => windowS - age(), opts) : undefined
  let total = 0
  for (const stage of stages) {
    // a later stage's calls depend on what an earlier one answered (a wallet's position ids, then each
    // position): all of them at the SAME block on the SAME endpoint
    const calls = stage(done, txRead)
    if (!Array.isArray(calls) || (total += calls.length) > (opts.maxCalls ?? MAX_CALLS)) throw new Error('too many calls')
    const results = []
    const size = opts.callsARequest ?? CALLS_A_REQUEST
    if (opts.sideBySide) {
      // the depth walk: one stage's requests go out TOGETHER at the head's number, each still checked against the
      // window before it is sent (Auditor, 2026-12-13: one after another the worst case did not fit any window)
      const left = windowS - age()
      if (calls.length && !(left > 0)) throw new Error('old head')
      const parts = []
      for (let i = 0; i < calls.length; i += size) parts.push(calls.slice(i, i + size))
      const answers = await Promise.all(parts.map((part) => post(endpoint.url, 'eth_call', [{ to: MULTICALL3, data: encodeAggregate3(part) }, head.number],
        { ...opts, timeoutMs: Math.max(1, Math.min(opts.timeoutMs, Math.ceil(left * 1000))) })))
      answers.forEach((answer, k) => { if (!isHex(answer)) throw new Error('bad answer'); results.push(...decodeAggregate3(answer, parts[k].length)) })
    } else for (let i = 0; i < calls.length; i += size) {
      // checked before EVERY request: a slow first part must not send a later one at a block the endpoint has
      // stopped serving, and each request may wait only for what is left of the window
      const left = windowS - age()
      if (!(left > 0)) throw new Error('old head')
      const part = calls.slice(i, i + size)
      const answer = await post(endpoint.url, 'eth_call', [{ to: MULTICALL3, data: encodeAggregate3(part) }, head.number],
      { ...opts, timeoutMs: Math.max(1, Math.min(opts.timeoutMs, Math.ceil(left * 1000))) })
      if (!isHex(answer)) throw new Error('bad answer')
      results.push(...decodeAggregate3(answer, part.length))
    }
    done.push(results)
  }
  const out = { status: 'ok', block: Number(BigInt(head.number)), blockTime: time, source: endpoint.name, stages: done }
  if (opts.sims) {
    // the head's own base fee, and each simulation at the head's number: same block, same endpoint
    out.baseFeeWei = QUANTITY.test(head.baseFeePerGas) ? BigInt(head.baseFeePerGas) : null
    const sims = opts.sims(done, { block: out.block, blockTime: time }, txRead)
    if (!Array.isArray(sims) || sims.length > MAX_SIMS) throw new Error('too many calls')
    out.sims = []
    for (const sim of sims) out.sims.push(await simulateOne(endpoint, head, sim, () => windowS - age(), opts))
  }
  return out
}

async function firstEndpoint(stages, { fetch, now, endpoints, timeoutMs, abortAfter, sims, maxCalls, callsARequest, sideBySide, txOf, deadlineMs = DEADLINE_MS }) {
  const reasons = []
  const endAt = now() + deadlineMs
  for (const endpoint of endpoints) {
    try {
      return await readOn(endpoint, stages, { fetch, now, timeoutMs, abortAfter, endAt, sims, maxCalls, callsARequest, sideBySide, txOf })
    } catch (e) {
      // the reason is one of our own short words, matched WHOLE, or the error's name: never an upstream body or a URL
      // a revert of the head read or of the multicall itself is a failed request, as before
      const msg = String(e && e.message) === 'reverted' ? 'rpc error' : String(e && e.message)
      const ours = /^(http \d{3}|rpc error|bad head|old head|bad answer|too many calls)$/.test(msg)
      reasons.push(`${endpoint.name}: ${ours ? msg : e && e.name === 'TimeoutError' ? 'timeout' : 'failed'}`)
    }
  }
  return { status: 'unread', reasons }
}

/** A read in stages, all at ONE block on one endpoint: each stage is a function of the earlier stages'
 *  results ([[{success, data}], ...]) that gives the next list of calls (it may be empty). Answers {status:
 *  'ok', block, blockTime, source, stages: [[...], ...]} or {status: 'unread', reasons}. At most 2,000 calls
 *  in all. A stage that throws fails the read on that endpoint, and the next endpoint starts from stage one.
 *  `maxCalls` and `callsARequest` are for the one read that is sized to its own worst case, the depth walk
 *  (lib/depth.js, which asks for 3,200): never more than 4,000 calls, in requests of at most 500; `sideBySide` sends one stage's requests
 *  together; `deadlineMs` is that read's own deadline, at most 25 seconds (a function lives 30). */
export async function readStages(stages, { fetch = globalThis.fetch, now = Date.now, endpoints = ENDPOINTS, timeoutMs = TIMEOUT_MS,
  abortAfter = (ms) => AbortSignal.timeout(ms), maxCalls = MAX_CALLS, callsARequest = CALLS_A_REQUEST, sideBySide = false, deadlineMs = DEADLINE_MS } = {}) {
  if (!Number.isInteger(maxCalls) || maxCalls < 1 || maxCalls > 4000 || !Number.isInteger(callsARequest) || callsARequest < 1 || callsARequest > 500
    || typeof sideBySide !== 'boolean' || !Number.isInteger(deadlineMs) || deadlineMs < 1 || deadlineMs > 25_000 || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10_000) throw new Error('call limits out of range')
  if (!Array.isArray(stages) || stages.length === 0 || stages.length > 4 || !stages.every((f) => typeof f === 'function')) throw new Error('one to four stages')
  return firstEndpoint(stages, { fetch, now, endpoints, timeoutMs, abortAfter, maxCalls, callsARequest, sideBySide, deadlineMs })
}

/** A read in stages and then a build's simulations, all at ONE block on one endpoint. `sims(done)` gives up to
 *  six of {kind: 'call' | 'estimate', from, to, data, value?} (it is also told the head: {block, blockTime}); the answer gains `baseFeeWei` (the head's, or
 *  null) and `sims`: for each, {outcome: 'ok', data | gas}, {outcome: 'reverted', data} (the revert data, or
 *  null when the node gave none) or {outcome: 'unread'}. A simulation that fails does not fail the read. */
export async function readAndSimulate(stages, sims, { fetch = globalThis.fetch, now = Date.now, endpoints = ENDPOINTS, timeoutMs = TIMEOUT_MS,
  abortAfter = (ms) => AbortSignal.timeout(ms) } = {}) {
  if (!Array.isArray(stages) || stages.length === 0 || stages.length > 4 || !stages.every((f) => typeof f === 'function') || typeof sims !== 'function') throw new Error('one to four stages and the simulations')
  return firstEndpoint(stages, { fetch, now, endpoints, timeoutMs, abortAfter, sims })
}

/** readAndSimulate after ONE transaction of `address` has been read by its `hash` on the same endpoint. Every stage
 *  and `sims` is told that read as its last argument: {known: false}, or {known: true, ok, from, to, input, nonce,
 *  count, time, logs} in lower case, `count` being the address's transaction count at the read's block. */
export async function readTxAndSimulate({ hash, address }, stages, sims, { fetch = globalThis.fetch, now = Date.now, endpoints = ENDPOINTS, timeoutMs = TIMEOUT_MS,
  abortAfter = (ms) => AbortSignal.timeout(ms) } = {}) {
  if (!HASH.test(hash) || !Array.isArray(stages) || stages.length === 0 || stages.length > 4 || !stages.every((f) => typeof f === 'function') || typeof sims !== 'function') throw new Error('a hash, one to four stages and the simulations')
  return firstEndpoint(stages, { fetch, now, endpoints, timeoutMs, abortAfter, sims, txOf: { hash, address } })
}

/** Reads `calls` ([{to, data}]) at ONE block. Answers {status: 'ok', block, blockTime, source, results:
 *  [{success, data}]}, or {status: 'unread', reasons} when neither endpoint gave a whole, fresh answer.
 *  A result with success false is that one call reverting at that block: the caller decides what it means. */
export async function readAt(calls, { fetch = globalThis.fetch, now = Date.now, endpoints = ENDPOINTS, timeoutMs = TIMEOUT_MS,
  abortAfter = (ms) => AbortSignal.timeout(ms) } = {}) {
  if (!Array.isArray(calls) || calls.length === 0 || calls.length > MAX_CALLS) throw new Error('between 1 and 2,000 calls')
  const r = await firstEndpoint([() => calls], { fetch, now, endpoints, timeoutMs, abortAfter })
  if (r.status !== 'ok') return r
  const { stages, ...rest } = r
  return { ...rest, results: stages[0] }
}
