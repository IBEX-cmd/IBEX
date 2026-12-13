// The withdraw build (docs/design_agent_api.md, sections 3 and 4) against a made-up chain: what refuses, what
// only warns, the forecast, the simulation's three words, and the endpoint's shell. No chain is read.
import { withdrawAnswer, revertName, UNREAD, SELECTORS, WHAT_OK_DOES_NOT_MEAN } from './lib/withdraw_build.js'
import { buildHandler, BUILD_KEEP_MS } from './lib/handler.js'
import { readAndSimulate, MAX_SIMS } from './lib/rpc.js'
import { shapeOf, responseShape } from './lib/build.js'
import { POOLS } from './lib/pools.js'
import { DIAMOND, MULTICALL3, POSITION_MANAGERS } from './lib/addresses.js'
import { sqrtRatioAtTick, amountsFor } from './lib/ticks.js'

let n = 0, bad = 0
const check = (what, ok, more = '') => { n++; if (!ok) { bad++; console.log('FAIL ', what, more) } }
const W = (...v) => v.map((x) => (BigInt.asUintN(256, BigInt(x))).toString(16).padStart(64, '0')).join('')
const OKD = (hex) => ({ success: true, data: '0x' + hex }), FAIL = { success: false, data: '0x' }
const WHO = '0x' + '5a'.repeat(20), OTHER = '0x' + '77'.repeat(20)
const P = POOLS[0], MGR = POSITION_MANAGERS[P.venue]
const LIQ = 10n ** 18n, LO = -600, HI = 600
const position = ({ owner = WHO, poolId = P.poolId, ranges = [[901n, LO, HI]] } = {}) => OKD(W(0x20, owner, poolId, 0, 750, 900, 1, 0, 0, 0, 0, 1_797_000_000, 3, 1_797_000_500, 0, 0, 0, 0, 19 * 32, 0, ranges.length)
  + ranges.map(([id, lo, hi, mgr = MGR]) => W(id, lo, hi, 10000, mgr)).join(''))
const nft = (lo = LO, hi = HI, liq = LIQ, t0 = P.token0, t1 = P.token1) => OKD(W(0, 0, t0, t1, 3000, lo, hi, liq, 0, 0, 0, 0))
const poolRec = (active = 1) => OKD(W(P.pool, P.token0, P.token1, 3000, P.tickSpacing, active, P.positionAdapter, 0))
const SQRT = sqrtRatioAtTick(0)
const chainOf = ({ a, b, sims, seen, baseFee = 20_000_000n, status } = {}) => async (stages, simsOf) => {
  if (status) return status
  const A = a ?? [position(), OKD(W(0)), OKD(W(100)), OKD(W(10n ** 18n))]
  const callsB = stages[1]([A])
  const B = b ? b(callsB) : callsB.map((c, i) => (i === 0 ? poolRec() : i === 1 ? OKD(W(SQRT, 0, 0, 0, 0, 1)) : nft()))
  const asked = simsOf([A, B])
  if (seen) Object.assign(seen, { callsA: stages[0]([]), callsB, asked })
  return { status: 'ok', block: 500, blockTime: 1_797_000_900, source: 'publicnode', stages: [A, B], baseFeeWei: baseFee,
    sims: sims ?? [{ outcome: 'ok', data: '0x' }, { outcome: 'ok', gas: 1_000_000n }] }
}
const ask = (chain = {}, who = WHO, id = '53') => withdrawAnswer({ address: who, positionId: id }, { readAndSimulate: chainOf(chain) })
const [E0, E1] = amountsFor(LIQ, LO, HI, SQRT)

{
  const seen = {}
  const { status, body: a } = await ask({ seen }, WHO.toUpperCase().replace('0X', '0x'))
  check('a position of the caller: built', status === 200 && a.transactions.length === 1 && shapeOf(a.transactions[0]).positionId === 53n && shapeOf(a.transactions[0]).returnNFT === false)
  check('the answer has exactly these parts', Object.keys(a).sort().join() === 'address,chain,chainId,checks,gas,positionId,simulation,summary,transactions,whatOkDoesNotMean')
  check('the first reads: the position, paused, the exit fee, the caller\'s ETH', seen.callsA.length === 4 && seen.callsA[0].to === DIAMOND && seen.callsA[0].data === SELECTORS.getPosition + W(53)
    && seen.callsA[3].to === MULTICALL3 && seen.callsA[3].data === SELECTORS.getEthBalance + W(WHO))
  check('then the pool\'s record, its price and each range on the venue\'s own manager', seen.callsB.length === 3 && seen.callsB[1].to === P.pool && seen.callsB[2].to === MGR && seen.callsB[2].data === SELECTORS.positions + W(901))
  check('two simulations, both of the built transaction, from the caller', seen.asked.length === 2 && seen.asked.length <= MAX_SIMS && seen.asked[0].kind === 'call' && seen.asked[1].kind === 'estimate'
    && seen.asked.every((s) => s.from === WHO && s.to === a.transactions[0].to && s.data === a.transactions[0].data && s.value === undefined))
  const s = a.summary
  check('the forecast: principal, a 1% exit fee, the payout', s.forecast === 'estimate' && s.principal0 === E0.toString() && s.principal1 === E1.toString() && s.exitFeeBps === 100
    && s.exitFee0 === (E0 / 100n).toString() && s.payout0 === (E0 - E0 / 100n).toString() && s.payout1 === (E1 - E1 / 100n).toString() && s.token0.symbol.length > 0)
  check('the simulation: ok, with its block and time', a.simulation.status === 'ok' && a.simulation.block === 500 && a.simulation.blockTime === 1_797_000_900 && a.simulation.error === undefined)
  check('the gas: the estimate at twice the base fee against the caller\'s ETH', a.gas.needWei === (1_000_000n * 20_000_000n * 2n).toString() && a.gas.balanceWei === (10n ** 18n).toString())
  check('checks: owner ok, gas ok', a.checks.map((c) => c.check + ':' + c.result).join() === 'owner:ok,gas:ok')
  check('the fixed text is on the response', a.whatOkDoesNotMean === WHAT_OK_DOES_NOT_MEAN && a.whatOkDoesNotMean.length === 6)
  check('amounts are strings, never numbers', [s.principal0, s.payout1, a.gas.estimate, a.positionId].every((v) => typeof v === 'string'))
}
// --- the only two refusals, each from a read that succeeded
{
  let r = await ask({ a: [position({ owner: OTHER }), OKD(W(0)), OKD(W(100)), OKD(W(1))] })
  check('another address owns it: refused, no transaction', r.status === 422 && r.body.error === 'the position belongs to another address' && r.body.transactions === undefined && r.body.checks[0].result === 'refused')
  r = await ask({ a: [position({ owner: '0x' + '0'.repeat(40), poolId: '0x' + '0'.repeat(64), ranges: [] }), OKD(W(0)), OKD(W(100)), OKD(W(1))] })
  check('no owner: refused as "no such position, or already closed"', r.status === 422 && r.body.error === 'no such position, or already closed')
  r = await ask({ a: [position({ owner: '0x' + '0'.repeat(40), poolId: '0x' + '0'.repeat(64), ranges: [] }), OKD(W(0)), OKD(W(100)), OKD(W(1))] }, '0x' + '0'.repeat(40))
  check('no owner, asked from the zero address itself: refused all the same (seen live on a closed position, 2026-12-13)', r.status === 422 && r.body.error === 'no such position, or already closed' && r.body.transactions === undefined)
}
// --- everything else builds
{
  let r = await ask({ status: { status: 'unread', reasons: ['publicnode: timeout', 'official: http 429'] } })
  check('the chain unread: still built, simulation unread, owner and gas warned, no forecast', r.status === 200 && shapeOf(r.body.transactions[0]).call === 'withdraw' && r.body.simulation.status === UNREAD
    && r.body.simulation.block === undefined && r.body.gas === UNREAD && r.body.summary.forecast === 'none' && r.body.checks.every((c) => c.result === 'warning') && r.body.chain.status === UNREAD)
  r = await ask({ a: [FAIL, OKD(W(0)), OKD(W(100)), OKD(W(1))] })
  check('the position read failing: built, owner warned', r.status === 200 && r.body.checks[0].result === 'warning' && r.body.summary.forecast === 'none')
  r = await ask({ a: [OKD(W(0x20, WHO)), OKD(W(0)), OKD(W(100)), OKD(W(1))] })
  check('a position answer of another layout: unread, built, never refused', r.status === 200 && r.body.checks[0].result === 'warning')
  r = await ask({ a: [position({ poolId: '0x' + 'ab'.repeat(32) }), OKD(W(0)), OKD(W(100)), OKD(W(10n ** 18n))], b: () => [] })
  check('a pool outside the list: built, "no forecast"', r.status === 200 && r.body.summary.forecast === 'none' && /outside this API/.test(r.body.summary.note) && r.body.checks[0].result === 'ok')
  r = await ask({ a: [position(), OKD(W(0)), OKD(W(100)), OKD(W(5))] })
  check('ETH short of the gas: a warning, and the transaction all the same', r.status === 200 && r.body.checks[1].result === 'warning' && r.body.transactions.length === 1)
  r = await ask({ sims: [{ outcome: 'ok', data: '0x' }, { outcome: 'unread' }] })
  check('the estimate unread: gas unread, a warning', r.body.gas === UNREAD && r.body.checks[1].result === 'warning' && r.body.simulation.status === 'ok')
  r = await ask({ baseFee: null })
  check('no base fee in the head: gas unread', r.body.gas === UNREAD)
}
// --- the forecast is given only when every part of it was read
{
  const none = async (what, chain) => { const r = await ask(chain); check(`no forecast: ${what}`, r.status === 200 && r.body.summary.forecast === 'none' && r.body.summary.payout0 === undefined, JSON.stringify(r.body.summary)) }
  await none('the price failing', { b: (c) => c.map((_, i) => (i === 0 ? poolRec() : i === 1 ? FAIL : nft())) })
  await none('a price of 0', { b: (c) => c.map((_, i) => (i === 0 ? poolRec() : i === 1 ? OKD(W(0, 0)) : nft())) })
  await none('the range failing', { b: (c) => c.map((_, i) => (i === 0 ? poolRec() : i === 1 ? OKD(W(SQRT, 0)) : FAIL)) })
  await none('the manager naming other ticks', { b: (c) => c.map((_, i) => (i === 0 ? poolRec() : i === 1 ? OKD(W(SQRT, 0)) : nft(LO, HI + 60))) })
  await none('the manager naming another token', { b: (c) => c.map((_, i) => (i === 0 ? poolRec() : i === 1 ? OKD(W(SQRT, 0)) : nft(LO, HI, LIQ, POOLS[5].token0))) })
  await none('a range on a manager that is not the venue\'s', { a: [position({ ranges: [[901n, LO, HI, OTHER]] }), OKD(W(0)), OKD(W(100)), OKD(W(10n ** 18n))] })
  await none('the vault answering another pool\'s record', { b: (c) => c.map((_, i) => (i === 0 ? OKD(W(POOLS[5].pool, P.token0, P.token1, 3000, P.tickSpacing, 1, P.positionAdapter, 0)) : i === 1 ? OKD(W(SQRT, 0)) : nft())) })
  await none('the pool record failing', { b: (c) => c.map((_, i) => (i === 0 ? FAIL : i === 1 ? OKD(W(SQRT, 0)) : nft())) })
  await none('the exit fee failing', { a: [position(), OKD(W(0)), FAIL, OKD(W(10n ** 18n))] })
  await none('an exit fee over the cap', { a: [position(), OKD(W(0)), OKD(W(101)), OKD(W(10n ** 18n))] })
  await none('paused failing', { a: [position(), FAIL, OKD(W(100)), OKD(W(10n ** 18n))] })
  let r = await ask({ a: [position(), OKD(W(1)), OKD(W(100)), OKD(W(10n ** 18n))] })
  check('the vault paused: no exit fee in the forecast', r.body.summary.exitFeeBps === 0 && r.body.summary.payout0 === E0.toString())
  r = await ask({ b: (c) => c.map((_, i) => (i === 0 ? poolRec(0) : i === 1 ? OKD(W(SQRT, 0)) : nft())) })
  check('the pool delisted: no exit fee in the forecast', r.body.summary.exitFeeBps === 0 && r.body.summary.exitFee1 === '0')
  r = await ask({ a: [position({ ranges: [[901n, LO, HI], [902n, -1200, 1200]] }), OKD(W(0)), OKD(W(100)), OKD(W(10n ** 18n))], b: (c) => c.map((_, i) => (i === 0 ? poolRec() : i === 1 ? OKD(W(SQRT, 0)) : i === 2 ? nft() : nft(-1200, 1200))) })
  const [F0] = amountsFor(LIQ, -1200, 1200, SQRT)
  check('two ranges: the forecast is their sum', r.body.summary.principal0 === (E0 + F0).toString())
}
// --- the simulation's three words, and a revert's name
{
  let r = await ask({ sims: [{ outcome: 'reverted', data: '0xb586467e' }, { outcome: 'reverted', data: '0xb586467e' }] })
  check('a revert of the vault\'s own: named', r.status === 200 && r.body.simulation.status === 'reverted' && r.body.simulation.error === 'MinimumHoldTimeNotMet()' && r.body.transactions.length === 1)
  r = await ask({ sims: [{ outcome: 'reverted', data: '0x08c379a0' + W(0x20, 5) + '68656c6c6f'.padEnd(64, '0') }, { outcome: 'unread' }] })
  check('a revert with text: the selector alone, never the text', r.body.simulation.error === '0x08c379a0' && !JSON.stringify(r.body).includes('68656c6c6f'))
  r = await ask({ sims: [{ outcome: 'reverted', data: null }, { outcome: 'unread' }] })
  check('a revert with no data: reverted, no name', r.body.simulation.status === 'reverted' && r.body.simulation.error === null)
  r = await ask({ sims: [{ outcome: 'unread' }, { outcome: 'ok', gas: 5n }] })
  check('the simulation unread: said so, never ok', r.body.simulation.status === UNREAD)
  check('revertName: known, unknown, too short, not text', revertName('0x70d645e3') === 'NotPositionOwner()' && revertName('0x12345678ff') === '0x12345678' && revertName('0x12') === null && revertName(null) === null)
}
// --- the reader's simulations: a revert is an answer, everything else is unread, all at the head's number
{
  const HEAD = { number: '0x1f4', timestamp: '0x' + (1_797_000_900).toString(16), baseFeePerGas: '0x1312d00' }
  const log = []
  const rpc = (answers) => async (url, init) => { const q = JSON.parse(init.body); log.push(q)
    const a = q.method === 'eth_getBlockByNumber' ? { result: HEAD } : q.params[0].to === MULTICALL3 ? { result: '0x' + W(0x20, 0) } : answers[q.method]
    if (a === 'throw') throw new Error('https://secret.example/key')
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id: 1, ...a }) } }
  const run = (answers) => { log.length = 0; return readAndSimulate([() => []], () => [{ kind: 'call', from: WHO, to: DIAMOND, data: '0x38d07436' }, { kind: 'estimate', from: WHO, to: DIAMOND, data: '0x38d07436', value: '5' }],
    { fetch: rpc(answers), now: () => 1_797_000_901_000, endpoints: [{ name: 'publicnode', url: 'https://x.example', windowS: 5 }] }) }
  let r = await run({ eth_call: { result: '0x' }, eth_estimateGas: { result: '0x117ff4' } })
  check('ok: a hex result (0x alone included) and a gas quantity; the base fee is the head\'s', r.sims[0].outcome === 'ok' && r.sims[0].data === '0x' && r.sims[1].gas === 0x117ff4n && r.baseFeeWei === 0x1312d00n)
  check('each is sent at the head\'s own number, from the caller, value only when it is not 0', log.slice(-2).every((q) => q.params[1] === '0x1f4' && q.params[0].from === WHO) && log.at(-2).params[0].value === undefined && log.at(-1).params[0].value === '0x5')
  r = await run({ eth_call: { error: { code: 3, message: 'execution reverted', data: '0x70D645E3' } }, eth_estimateGas: { error: { code: 3, message: 'execution reverted: x' } } })
  check('reverted: only the node\'s revert code with its own words; the data in lower case, or null', r.status === 'ok' && r.sims[0].outcome === 'reverted' && r.sims[0].data === '0x70d645e3' && r.sims[1].outcome === 'reverted' && r.sims[1].data === null)
  for (const [what, e] of Object.entries({ 'a rate limit': { error: { code: -32005, message: 'rate limited' } }, 'another code with the words': { error: { code: -32000, message: 'execution reverted' } },
    'code 3 with other words': { error: { code: 3, message: 'header not found' } }, 'an error that is text': { error: 'execution reverted' }, 'a null result': { result: null }, 'a result that is not hex': { result: 'ok' },
    'a thrown fetch': 'throw' })) {
    r = await run({ eth_call: e, eth_estimateGas: e })
    check(`unread: ${what}`, r.status === 'ok' && r.sims.every((s) => s.outcome === 'unread') && !JSON.stringify(r.sims).includes('secret'))
  }
  r = await run({ eth_call: { result: '0x' }, eth_estimateGas: { result: '117ff4' } })
  check('a gas answer that is not a quantity: unread', r.sims[1].outcome === 'unread')
  const many = await readAndSimulate([() => []], () => Array(MAX_SIMS + 1).fill({ kind: 'call', from: WHO, to: DIAMOND, data: '0x' }), { fetch: rpc({ eth_call: { result: '0x' } }), now: () => 1_797_000_901_000, endpoints: [{ name: 'a', url: 'https://x.example' }] })
  check('more simulations than the limit: the read fails, nothing is sent for them', many.status === 'unread')
}
// --- the endpoint's shell: typed fields, and nothing else
{
  const calls = []
  const h = buildHandler({ fields: { address: 'address', positionId: 'uint' }, answer: async (b) => { calls.push(b); return { status: 200, body: { ok: true } } } })
  const run = async (body, method = 'POST') => { const r = { headers: {}, setHeader(k, v) { this.headers[k] = v }, end(t) { this.text = t } }; await h({ method, body }, r); return r }
  let r = await run({ address: WHO, positionId: '53' })
  check('a good body: answered, JSON, nosniff, no-store, no cookie', r.statusCode === 200 && r.headers['Content-Type'] === 'application/json' && r.headers['X-Content-Type-Options'] === 'nosniff' && r.headers['Cache-Control'] === 'no-store' && !('Set-Cookie' in r.headers))
  check('an integer is accepted for a whole number', (await run({ address: WHO, positionId: 53 })).statusCode === 200)
  const BAD = { 'an unknown field': { address: WHO, positionId: '53', to: DIAMOND }, 'a data field': { address: WHO, positionId: '53', data: '0x' }, 'a missing field': { address: WHO }, 'a short address': { address: '0x12', positionId: '53' },
    'an id in hex': { address: WHO, positionId: '0x35' }, 'a negative id': { address: WHO, positionId: -1 }, 'a fraction': { address: WHO, positionId: 5.5 }, 'an id as a list': { address: WHO, positionId: [53] },
    'an id of 79 digits': { address: WHO, positionId: '1'.repeat(79) }, 'an address as a number': { address: 5, positionId: '53' }, 'a list': [WHO, '53'], 'text that is not JSON': '{', 'a body over 512 bytes': { address: WHO, positionId: '53', x: 'y'.repeat(600) } }
  const before = calls.length
  for (const [what, b] of Object.entries(BAD)) { r = await run(b); check(`refused with 400: ${what}`, r.statusCode === 400 && !r.text.includes('yyyy') && !r.text.includes(DIAMOND)) }
  check('no refused body reached the builder', calls.length === before)
  check('an id of 2^256 or more, 78 digits: 400, not 500', (await run({ address: WHO, positionId: '9'.repeat(78) })).statusCode === 400 && (await run({ address: WHO, positionId: (2n ** 256n - 1n).toString() })).statusCode === 200)
  {
    // one caller repeating one body: one build for two seconds; callers at once share it; another body builds
    let t = 1000, built = 0
    const k = buildHandler({ fields: { address: 'address', positionId: 'uint' }, now: () => t, answer: async (b) => { built++; await new Promise((r) => setTimeout(r, 5)); return { status: b.positionId === '7' ? 422 : 200, body: { n: built, transactions: [{ to: DIAMOND, data: '0x', value: '0', chainId: 4663 }] } } } })
    const go = async (body) => { const r = { headers: {}, setHeader(k2, v) { this.headers[k2] = v }, end(x) { this.text = x } }; await k({ method: 'POST', body }, r); return r }
    const same = await Promise.all(Array.from({ length: 20 }, () => go({ address: WHO, positionId: '53' })))
    check('twenty callers at once with one body: one build', built === 1 && same.every((r) => r.statusCode === 200 && JSON.parse(r.text).n === 1))
    t += BUILD_KEEP_MS - 1; await go({ address: WHO.toUpperCase().replace('0X', '0x'), positionId: '53' })
    check('asked again inside two seconds, the address in another case: the kept answer', built === 1)
    await go({ address: WHO, positionId: '54' }); check('another position: its own build', built === 2)
    t += 2; await go({ address: WHO, positionId: '53' }); check('after two seconds: built again', built === 3)
    const a = await go({ address: WHO, positionId: '7' }), b2 = await go({ address: WHO, positionId: '7' })
    check('a refusal is never kept: the caller may have acted on it', a.statusCode === 422 && b2.statusCode === 422 && built === 5)
    // an answer that tells the caller to send something first (a top-up, approvals) is never kept either
    let made = 0
    const tx = (value = '0') => ({ to: DIAMOND, data: '0x', value, chainId: 4663 })
    for (const [what, body, keeps] of [['a top-up', { transactions: [tx('5')] }, false], ['approvals and a deposit', { transactions: [tx(), tx(), tx()] }, false], ['one transaction', { transactions: [tx()] }, true]]) {
      made = 0
      const h2 = buildHandler({ fields: { address: 'address' }, now: () => 5, answer: (b) => { made++; return { status: 200, body } } })
      for (let i = 0; i < 3; i++) { const r = { headers: {}, setHeader() {}, end() {} }; await h2({ method: 'POST', body: { address: WHO } }, r) }
      check(`${what}: ${keeps ? 'kept two seconds' : 'never kept'}; an answer that is not a promise is taken too`, made === (keeps ? 1 : 3))
    }
  }
  check('the zero address as the caller: 400', (await run({ address: '0x' + '0'.repeat(40), positionId: '53' })).statusCode === 400)
  r = await run(undefined, 'GET')
  check('GET: 405', r.statusCode === 405 && r.headers.Allow === 'POST')
  const boom = buildHandler({ fields: { address: 'address' }, answer: async () => { throw new Error('https://secret.example') } })
  const res = { headers: {}, setHeader() {}, end(t) { this.text = t } }; await boom({ method: 'POST', body: { address: WHO } }, res)
  check('a thrown answer: 500 with fixed text', res.statusCode === 500 && !res.text.includes('secret'))
}
check('a built response always passes the table', responseShape((await ask()).body.transactions).length === 1)
console.log(bad ? `${bad} of ${n} checks FAILED` : `ALL ${n} CHECKS PASSED`)
process.exit(bad ? 1 : 0)
