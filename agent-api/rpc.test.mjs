// lib/rpc.js and lib/blob.js with a stand-in for fetch. No chain, no network: part of npm run build.
import { readAt, readStages, ENDPOINTS, MAX_HEAD_AGE_S, CALLS_A_REQUEST, DEADLINE_MS, MAX_CALLS } from './lib/rpc.js'
import { readFile, _forget, KEEP_MS, FAIL_KEEP_MS, MAX_BYTES } from './lib/blob.js'
import { word, encodeAggregate3 } from './lib/abi.js'
import { DIAMOND, MULTICALL3 } from './lib/addresses.js'

let n = 0, fails = 0
const check = (name, ok, detail = '') => { n++; if (!ok) { fails++; console.log(`FAIL  ${name} ${detail}`) } }
const NOW = 1_797_000_000_000
const now = () => NOW
const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) })
const headOf = (number, age = 1) => ({ number: '0x' + number.toString(16), timestamp: '0x' + (NOW / 1000 - age).toString(16) })
// the answer of aggregate3 to k calls, each succeeding with one word that holds its index
const answer = (k, from = 0) => {
  const els = Array.from({ length: k }, (_, i) => word(1) + word(0x40) + word(32) + word(from + i))
  return '0x' + word(0x20) + word(k) + els.map((_, i) => word(k * 32 + i * 128)).join('') + els.join('')
}
const CALL = { to: DIAMOND, data: '0x8da5cb5b' }

// a stand-in node: per endpoint name a behaviour, and a log of every request
function node(behaviour) {
  const log = []
  const fetch = async (url, init) => {
    const name = ENDPOINTS.find((e) => e.url === url)?.name
    const req = JSON.parse(init.body)
    log.push({ name, method: req.method, params: req.params, init })
    return behaviour(name, req, log)
  }
  return { fetch, log }
}
const good = (number = 1000) => (name, req) => req.method === 'eth_getBlockByNumber'
  ? json({ jsonrpc: '2.0', id: 1, result: headOf(number) })
  : json({ jsonrpc: '2.0', id: 1, result: answer(3) })

{
  const { fetch, log } = node(good())
  const r = await readAt([CALL, CALL, CALL], { fetch, now })
  check('a good read: ok, with the block, its time and the source', r.status === 'ok' && r.block === 1000 && r.blockTime === NOW / 1000 - 1 && r.source === 'publicnode')
  check('three results, in order', r.results.length === 3 && r.results.every((x, i) => x.success && BigInt(x.data) === BigInt(i)))
  check('the head is read first', log[0].method === 'eth_getBlockByNumber' && log[0].params[0] === 'latest' && log[0].params[1] === false)
  check('the call is made AT the head\'s number, to Multicall3', log[1].method === 'eth_call' && log[1].params[1] === '0x3e8' && log[1].params[0].to === MULTICALL3 && log[1].params[0].data === encodeAggregate3([CALL, CALL, CALL]))
  check('only the first endpoint was asked', log.every((l) => l.name === 'publicnode') && log.length === 2)
  check('every request is a POST with a timeout and no redirect', log.every((l) => l.init.method === 'POST' && l.init.signal && l.init.redirect === 'error'))
  check('only the two read methods are ever sent', log.every((l) => ['eth_getBlockByNumber', 'eth_call'].includes(l.method)))
}
// each way the first endpoint can fail: the second answers, and the first's reason is not lost when both fail
const cases = {
  'a head older than 30 seconds': (name, req) => name === 'publicnode' && req.method === 'eth_getBlockByNumber' ? json({ result: headOf(900, MAX_HEAD_AGE_S + 1) }) : good()(name, req),
  'a head from the future': (name, req) => name === 'publicnode' && req.method === 'eth_getBlockByNumber' ? json({ result: headOf(900, -(MAX_HEAD_AGE_S + 1)) }) : good()(name, req),
  'HTTP 429': (name, req) => name === 'publicnode' ? json({}, 429) : good()(name, req),
  'HTTP 503 on the call': (name, req) => name === 'publicnode' && req.method === 'eth_call' ? json({}, 503) : good()(name, req),
  'a JSON-RPC error': (name, req) => name === 'publicnode' && req.method === 'eth_call' ? json({ error: { code: -32000, message: 'header not found' } }) : good()(name, req),
  'an execution revert of the whole call': (name, req) => name === 'publicnode' && req.method === 'eth_call' ? json({ error: { code: 3, message: 'execution reverted', data: '0x' } }) : good()(name, req),
  'a null result': (name, req) => name === 'publicnode' && req.method === 'eth_call' ? json({ result: null }) : good()(name, req),
  'a result that is not hex': (name, req) => name === 'publicnode' && req.method === 'eth_call' ? json({ result: 'ok' }) : good()(name, req),
  'an answer for another number of calls': (name, req) => name === 'publicnode' && req.method === 'eth_call' ? json({ result: answer(2) }) : good()(name, req),
  'a head with no number': (name, req) => name === 'publicnode' && req.method === 'eth_getBlockByNumber' ? json({ result: { timestamp: '0x1' } }) : good()(name, req),
  'a head number with a leading zero': (name, req) => name === 'publicnode' && req.method === 'eth_getBlockByNumber' ? json({ result: { ...headOf(900), number: '0x0384' } }) : good()(name, req),
  'a body that is an array': (name, req) => name === 'publicnode' ? json([{ result: '0x' }]) : good()(name, req),
  'a body that is not JSON': (name, req) => name === 'publicnode' ? { ok: true, status: 200, json: async () => { throw new SyntaxError('x') } } : good()(name, req),
  'a timeout': (name, req) => { if (name === 'publicnode') { const e = new Error('The operation timed out'); e.name = 'TimeoutError'; throw e } return good()(name, req) },
  'a refused connection': (name, req) => { if (name === 'publicnode') throw new TypeError('fetch failed: https://secret.example/key') ; return good()(name, req) },
}
for (const [what, behaviour] of Object.entries(cases)) {
  const { fetch, log } = node(behaviour)
  const r = await readAt([CALL, CALL, CALL], { fetch, now })
  check(`${what} on the first endpoint: the second answers`, r.status === 'ok' && r.source === 'official' && r.results.length === 3, JSON.stringify(r).slice(0, 120))
  check(`${what}: the second endpoint's call is at ITS head`, log.filter((l) => l.name === 'official').map((l) => l.method).join() === 'eth_getBlockByNumber,eth_call')
  const both = await readAt([CALL, CALL, CALL], { fetch: node((name, req) => behaviour('publicnode', req)).fetch, now })
  check(`${what} on both: unread, with a reason for each`, both.status === 'unread' && both.reasons.length === 2 && both.results === undefined, JSON.stringify(both))
  check(`${what}: a reason never carries a URL or an upstream text`, both.reasons.every((s) => /^(publicnode|official): (http \d{3}|rpc error|bad head|old head|bad answer|timeout|failed)$/.test(s)), JSON.stringify(both.reasons))
}
{
  // more calls than one request holds: several eth_calls, all at the same block, results in order
  const k = CALLS_A_REQUEST + 7
  let seen = 0
  const { fetch, log } = node((name, req) => {
    if (req.method === 'eth_getBlockByNumber') return json({ result: headOf(2000 + log.length) })
    const size = seen === 0 ? CALLS_A_REQUEST : 7
    const out = json({ result: answer(size, seen) }); seen += size
    return out
  })
  const r = await readAt(Array.from({ length: k }, () => CALL), { fetch, now })
  const callsMade = log.filter((l) => l.method === 'eth_call')
  check('a long list is read in two requests at ONE block', r.status === 'ok' && callsMade.length === 2 && callsMade[0].params[1] === callsMade[1].params[1] && log.filter((l) => l.method === 'eth_getBlockByNumber').length === 1)
  check('its results are in order', r.results.length === k && r.results.every((x, i) => BigInt(x.data) === BigInt(i)))
}
{
  // a call that reverts inside the batch is that call's own result, not a failed read
  const one = '0x' + word(0x20) + word(1) + word(0x20) + word(0) + word(0x40) + word(0)
  const r = await readAt([CALL], { fetch: node((name, req) => req.method === 'eth_getBlockByNumber' ? json({ result: headOf(5) }) : json({ result: one })).fetch, now })
  check('a reverting call is its own result', r.status === 'ok' && r.results[0].success === false && r.results[0].data === '0x')
}
{
  // publicnode stops serving a block a few seconds after it: a read there must be over within its window
  const k = CALLS_A_REQUEST * 3
  const slow = (seconds) => {
    let t = NOW
    const { fetch, log } = node((name, req) => {
      if (req.method === 'eth_getBlockByNumber') return json({ result: { number: '0x64', timestamp: '0x' + Math.floor(t / 1000 - 1).toString(16) } })
      if (name === 'publicnode') t += seconds * 1000        // each part takes this long there
      return json({ result: answer(CALLS_A_REQUEST, (log.filter((l) => l.name === name && l.method === 'eth_call').length - 1) * CALLS_A_REQUEST) })
    })
    const waits = []
    return { fetch, log, now: () => t, waits, abortAfter: (ms) => { waits.push(ms); return AbortSignal.timeout(60_000) } }
  }
  const quick = slow(1)
  const a = await readAt(Array.from({ length: k }, () => CALL), { fetch: quick.fetch, now: quick.now, abortAfter: quick.abortAfter })
  check('three parts of a second each on publicnode: read there', a.status === 'ok' && a.source === 'publicnode' && a.results.length === k)
  const late = slow(3)
  const b = await readAt(Array.from({ length: k }, () => CALL), { fetch: late.fetch, now: late.now })
  const pn = late.log.filter((l) => l.name === 'publicnode' && l.method === 'eth_call').length
  check('three parts of three seconds each: publicnode is left after the second, before a request it would refuse', pn === 2, String(pn))
  check('  and the whole read is made again on the official RPC, at its own head', b.status === 'ok' && b.source === 'official' && b.results.length === k && b.results.every((x, i) => BigInt(x.data) === BigInt(i)))
  check('the head waits 4 seconds at most; each part only for what is left of the window', quick.waits.join() === '4000,4000,3000,2000', quick.waits.join())
  // a head that is already old when read: publicnode is not asked for a call at all, the official RPC is
  const stale = node((name, req) => req.method === 'eth_getBlockByNumber' ? json({ result: headOf(77, 12) }) : json({ result: answer(1) }))
  const c = await readAt([CALL], { fetch: stale.fetch, now })
  check('a head 12 seconds old: no call on publicnode, the official RPC answers', c.status === 'ok' && c.source === 'official' && stale.log.filter((l) => l.name === 'publicnode').length === 1)
}
{
  const leak = await readAt([CALL], { fetch: async () => { throw new Error('http 500 body: <html>secret</html>') }, now })
  check('a thrown message that only STARTS like one of our words is not passed on', leak.reasons.join() === 'publicnode: failed,official: failed', leak.reasons.join())
}
{
  // one time limit for a whole read: endpoints that hang cannot hold a request past it
  let t0 = NOW; const waits = []
  const hang = async (url, init) => { t0 += waits.at(-1); const e = new Error('t'); e.name = 'TimeoutError'; throw e }
  const three = [...ENDPOINTS, { name: 'official', url: ENDPOINTS[1].url, windowS: 30 }, { name: 'official', url: ENDPOINTS[1].url, windowS: 30 }]
  const r = await readAt([CALL], { fetch: hang, now: () => t0, endpoints: three, abortAfter: (ms) => { waits.push(ms); return AbortSignal.timeout(60_000) } })
  check('four hanging endpoints: unread once the read\'s own limit is spent, each named', r.status === 'unread' && r.reasons.length === 4 && r.reasons.every((s) => s.endsWith(': timeout')))
  check('  no request waits past the limit, and none is sent after it', waits.reduce((a, b) => a + b, 0) === DEADLINE_MS && waits.join() === '4000,4000,4000', waits.join())
}
for (const bad of [[], 'x', Array.from({ length: 2001 }, () => CALL)]) {
  let threw = false
  try { await readAt(bad, { fetch: node(good()).fetch, now }) } catch { threw = true }
  check('no calls, not a list, or more than 2,000: refused before any request', threw)
}

// the published files
const FILE = { generated: 1_797_000_000, pools: { a: 1 } }
const blob = (behaviour) => { const log = []; return { log, fetch: async (url, init) => { log.push({ url, init }); return behaviour(url) } } }
{
  _forget()
  let t = NOW
  const b = blob(() => json(FILE))
  const r = await readFile('recommendations', { fetch: b.fetch, now: () => t })
  check('a good file: ok, with its data and the box\'s own time', r.status === 'ok' && r.data.pools.a === 1 && r.generated === FILE.generated)
  check('it is fetched from the public store, with a timeout and no redirect', b.log.length === 1 && b.log[0].url.endsWith('.public.blob.vercel-storage.com/band_recommendations.json') && b.log[0].init.signal && b.log[0].init.redirect === 'error' && b.log[0].init.method === undefined)
  await readFile('recommendations', { fetch: b.fetch, now: () => t })
  t += KEEP_MS - 1
  await readFile('recommendations', { fetch: b.fetch, now: () => t })
  check('within a minute it is not fetched again', b.log.length === 1)
  t += 2
  await readFile('recommendations', { fetch: b.fetch, now: () => t })
  check('after a minute it is', b.log.length === 2)
  await readFile('parked', { fetch: b.fetch, now: () => t })
  check('each file has its own place in the cache', b.log.length === 3 && b.log[2].url.endsWith('/parked.json'))
  _forget()
  const [x, y] = await Promise.all([readFile('positions', { fetch: b.fetch, now: () => t }), readFile('positions', { fetch: b.fetch, now: () => t })])
  check('two callers at once share one fetch', b.log.length === 4 && x === y)
}
const badFiles = {
  'HTTP 404': () => json({}, 404),
  'an array': () => json([1, 2]),
  'a file with no time of its own': () => json({ pools: {} }),
  'a time that is not a whole number': () => json({ generated: '1797000000' }),
  'text that is not JSON': () => ({ ok: true, status: 200, text: async () => '<html>' }),
  'a file too large': () => ({ ok: true, status: 200, text: async () => ' '.repeat(MAX_BYTES + 1) }),
  'a timeout': () => { const e = new Error('t'); e.name = 'TimeoutError'; throw e },
  'a failed fetch': () => { throw new TypeError('fetch failed https://x.example/secret') },
}
for (const [what, behaviour] of Object.entries(badFiles)) {
  _forget()
  const b = blob(behaviour); let at = NOW
  const r = await readFile('parked', { fetch: b.fetch, now: () => at })
  check(`${what}: unread, with no data`, r.status === 'unread' && r.data === undefined && /^(http \d{3}|too large|not the file expected|timeout|failed)$/.test(r.reason), JSON.stringify(r))
  at += FAIL_KEEP_MS - 1; await readFile('parked', { fetch: b.fetch, now: () => at })
  check(`${what}: a failure is kept two seconds, so the store is not asked by every caller`, b.log.length === 1)
  at += 2; await readFile('parked', { fetch: b.fetch, now: () => at })
  check(`${what}: after two seconds the next caller tries again`, b.log.length === 2)
}
{
  let threw = false
  try { await readFile('constructor', { fetch: blob(() => json(FILE)).fetch, now }) } catch { threw = true }
  let threw2 = false
  try { await readFile('../secret', { fetch: blob(() => json(FILE)).fetch, now }) } catch { threw2 = true }
  check('only the three named files can be asked for', threw && threw2)
}
{
  // the depth walk's own limits: more calls in all, larger requests, and nothing else changes
  const sized = () => node((name, req) => req.method === 'eth_getBlockByNumber' ? json({ jsonrpc: '2.0', id: 1, result: headOf(1000) })
    : json({ jsonrpc: '2.0', id: 1, result: answer((req.params[0].data.length - 2 - 8 - 128) / 64 / 6) }))
  const many = (k) => Array.from({ length: k }, () => CALL)
  let a = sized()
  let r = await readStages([() => many(1200)], { fetch: a.fetch, now, maxCalls: 3200, callsARequest: 500 })
  check('requests of 500: 1,200 calls go out in three', r.status === 'ok' && r.stages[0].length === 1200 && a.log.filter((x) => x.method === 'eth_call').length === 3)
  a = sized()
  r = await readStages([() => many(1200), () => many(1300)], { fetch: a.fetch, now, maxCalls: 3200, callsARequest: 500 })
  check('a limit of 3,200 lets 2,500 calls through', r.status === 'ok' && r.stages[1].length === 1300)
  a = sized()
  r = await readStages([() => many(MAX_CALLS + 1)], { fetch: a.fetch, now })
  check('without it the limit is still 2,000', r.status === 'unread' && r.reasons.every((x) => x.endsWith('too many calls')))
  a = sized()
  r = await readStages([() => many(3201)], { fetch: a.fetch, now, maxCalls: 3200, callsARequest: 500 })
  check('and 3,201 calls are refused at 3,200', r.status === 'unread')
  let threw = 0
  for (const o of [{ maxCalls: 4001 }, { maxCalls: 0 }, { callsARequest: 501 }, { callsARequest: 0 }, { maxCalls: 1.5 }, { deadlineMs: 25_001 }, { timeoutMs: 10_001 }, { sideBySide: 1 }]) { try { await readStages([() => many(1)], { fetch: a.fetch, now, ...o }) } catch { threw++ } }
  check('limits out of range are refused outright', threw === 8)
  // side by side: a stage's requests are all sent before the first is answered, and the results keep their order
  let open = 0, most = 0
  const slow = node(async (name, req) => {
    if (req.method === 'eth_getBlockByNumber') return json({ jsonrpc: '2.0', id: 1, result: headOf(1000) })
    open++; most = Math.max(most, open); await new Promise((f) => setTimeout(f, 5)); open--
    const k = (req.params[0].data.length - 2 - 8 - 128) / 64 / 6
    return json({ jsonrpc: '2.0', id: 1, result: answer(k, k === 200 ? 1000 : 0) })
  })
  r = await readStages([() => many(1200)], { fetch: slow.fetch, now, maxCalls: 3200, callsARequest: 500, sideBySide: true })
  check('side by side: three requests open at once', r.status === 'ok' && most === 3 && slow.log.filter((x) => x.method === 'eth_call').every((x) => x.params[1] === '0x3e8'))
  check('  and the last part stays last', r.stages[0].length === 1200 && BigInt(r.stages[0][1000].data) === 1000n && BigInt(r.stages[0][0].data) === 0n)
  most = 0
  r = await readStages([() => many(1200)], { fetch: slow.fetch, now, maxCalls: 3200, callsARequest: 500 })
  check('without it, one after another as before', r.status === 'ok' && most === 1)
  const broken = node((name, req) => req.method === 'eth_getBlockByNumber' ? json({ jsonrpc: '2.0', id: 1, result: headOf(1000) }) : json({ jsonrpc: '2.0', id: 1, result: (req.params[0].data.length - 2 - 8 - 128) / 64 / 6 === 200 ? 'nope' : answer(500) }))
  r = await readStages([() => many(1200)], { fetch: broken.fetch, now, maxCalls: 3200, callsARequest: 500, sideBySide: true })
  check('side by side: one bad part fails the whole read on both endpoints', r.status === 'unread' && r.reasons.length === 2)
}
console.log(fails ? `${fails} of ${n} checks FAILED` : `ALL ${n} CHECKS PASSED`)
process.exit(fails ? 1 : 0)
