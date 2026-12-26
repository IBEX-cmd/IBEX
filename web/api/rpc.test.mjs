// Accept/reject cases for the relay's request validator. Runs before every
// build (package.json), so a loosened regex or allowlist cannot ship unnoticed
// (gate-2 review 2026-09-07). `node api/rpc.test.mjs`
import assert from 'node:assert/strict'
// the vault contracts are built in since V1 was closed out (2026-11-25): the diamond, its
// gas bank and its StakingManager; V1's are refused
const { default: handler, validLogsRequest, upstreamBody, upstream, filterIndexed, pathOf, validIndexLog, relayChainOf, indexName } = await import('./rpc.js')

const VAULT = '0xb5F57050A16fa7054fDf59B241F34ac99B713369'   // the diamond, mixed case on purpose
const V1_VAULT = '0xa5D95aF71BBA66b1f3B31DB657b5fA76F9c5f8Ed'
const POOL = '0xEbc250ae14467403029D4943CA4ad4B53B511f34'
const CREATED = '0x122df793e932991c659ba0d9c044844fa40f9e9d8ef31c49a72f20eaf0731064'
const SWAP = '0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67'
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const req = (filter, extra = {}) => ({ jsonrpc: '2.0', id: 1, method: 'eth_getLogs', params: [filter], ...extra })

// the dashboard's own shapes pass
assert.equal(validLogsRequest(req({ address: VAULT, topics: [CREATED, null, ['0x' + '11'.repeat(32)]], fromBlock: '0x2a12e83', toBlock: 'latest' })), null)
// V2's events are dashboard events, but only on a vault contract
const CREATED_V2 = '0x1e6ef06fa06eece793902e47d72efe539f3891c9645b389e91d80e51d0e01237'
assert.equal(validLogsRequest(req({ address: VAULT, topics: [CREATED_V2, ['0x' + '00'.repeat(31) + '01']], fromBlock: '0x2a12e83', toBlock: 'latest' })), null)
assert.match(validLogsRequest(req({ address: POOL, topics: [CREATED_V2], fromBlock: '0x2a12e83' })) ?? '', /not a vault contract/)
// ...on the gas bank and StakingManager too, and never on the closed-out V1 vault
assert.equal(validLogsRequest(req({ address: '0x3fc7de6ae883b43543a7d73896e7ea9bbb0a9341', topics: [CREATED_V2], fromBlock: '0x2a12e83', toBlock: 'latest' })), null)
assert.equal(validLogsRequest(req({ address: '0x00420e992448522b2ae617b7cfe172314c5c5d88', topics: [CREATED_V2], fromBlock: '0x2a12e83', toBlock: 'latest' })), null)
assert.match(validLogsRequest(req({ address: V1_VAULT, topics: [CREATED_V2], fromBlock: '0x2a12e83' })) ?? '', /not a vault contract/)
assert.match(validLogsRequest(req({ address: '0x0000000000000000000000000000000000001234', topics: [CREATED_V2], fromBlock: '0x2a12e83' })) ?? '', /not a vault contract/)
assert.equal(validLogsRequest(req({ address: POOL, topics: [SWAP], fromBlock: '0x3000000', toBlock: '0x30dbba0' })), null) // 900_000 span
// the entry and exit fee events (diamondCut #6): served for the vault contracts, by owner or position, and nowhere else
const FLOW_FEE = '0x1d3ceb7e40ff981fa1cdd4d1cfbc8ea8e73721919aa5438ad97db14cca9cb351'
const FLOW_FORGONE = '0x3ea6f2436def401388da79c7c1654cf94ef6c402aeddc7bb1239f56411d6c909'
assert.equal(validLogsRequest(req({ address: VAULT, topics: [FLOW_FEE, null, '0x' + '00'.repeat(12) + 'b4'.repeat(20)], fromBlock: '0x2a12e83', toBlock: 'latest' })), null)
assert.equal(validLogsRequest(req({ address: VAULT, topics: [FLOW_FORGONE, '0x' + '00'.repeat(31) + '04'], fromBlock: '0x2a12e83', toBlock: 'latest' })), null)
assert.match(validLogsRequest(req({ address: POOL, topics: [FLOW_FEE], fromBlock: '0x2a12e83' })) ?? '', /not a vault contract/)
assert.match(validLogsRequest(req({ address: V1_VAULT, topics: [FLOW_FORGONE], fromBlock: '0x2a12e83' })) ?? '', /not a vault contract/)
// add-funds (the PnL panel's deposit base): by position, on the vault contracts only
const INCREASED = '0x9e9a73d0881dbbcc661766c64b169297ed2246c3ab95759242ab87e6f333acd3'
assert.equal(validLogsRequest(req({ address: VAULT, topics: [INCREASED, '0x' + '00'.repeat(31) + '04'], fromBlock: '0x2a12e83', toBlock: 'latest' })), null)
assert.match(validLogsRequest(req({ address: POOL, topics: [INCREASED], fromBlock: '0x2a12e83' })) ?? '', /not a vault contract/)
// refusals
const cases = [
  [req({ address: POOL, topics: [SWAP], fromBlock: '0x3000000', toBlock: 'latest' }), /toBlock/],
  [req({ address: POOL, topics: [SWAP], fromBlock: '0x3000000', toBlock: '0x30dbba1' }), /price window/],   // 900_001
  [req({ address: POOL, topics: [SWAP], fromBlock: '0x30dbba1', toBlock: '0x3000000' }), /price window/],   // negative
  [req({ address: POOL, topics: [CREATED], fromBlock: '0x2a12e83' }), /not a vault contract/],
  [req({ address: VAULT, topics: [TRANSFER], fromBlock: '0x2a12e83' }), /not a dashboard event/],
  [req({ address: VAULT, topics: [], fromBlock: '0x2a12e83' }), /topics/],
  [req({ address: VAULT, topics: [CREATED], fromBlock: '0x1' }), /before the vault/],
  [req({ address: VAULT, topics: [CREATED] }), /fromBlock required/],
  [req({ address: VAULT, topics: [CREATED], fromBlock: '0x2a12e83', blockHash: '0x00' }), /blockHash/],
  [req({ address: 'vault', topics: [CREATED], fromBlock: '0x2a12e83' }), /address/],
  [{ jsonrpc: '2.0', method: 'eth_call', params: [{}] }, /eth_getLogs only/],
  [[req({ address: VAULT, topics: [CREATED], fromBlock: '0x2a12e83' })], /one request/],
]
for (const [body, re] of cases) {
  const r = validLogsRequest(body)
  assert.ok(r && re.test(r), `expected ${re} for ${JSON.stringify(body).slice(0, 80)}, got ${r}`)
}
// only validated fields travel upstream
const up = upstreamBody(req({ address: VAULT, topics: [CREATED], fromBlock: '0x2a12e83', toBlock: 'latest', extra: 'x' }, { junk: true }))
assert.deepEqual(Object.keys(up.params[0]).sort(), ['address', 'fromBlock', 'toBlock', 'topics'])
assert.deepEqual(Object.keys(up).sort(), ['id', 'jsonrpc', 'method', 'params'])
// upstream choice (2026-09-11): LOGS_RPC_URL wins when set and is https; Dwellir with
// its key header otherwise; nothing configured -> null (the handler answers 503)
assert.equal(upstream({}), null)
assert.equal(upstream({ DWELLIR_API_KEY: 'k' }), null)   // the Dwellir key is no longer an upstream (2026-10-03)
assert.deepEqual(upstream({ LOGS_RPC_URL: ' https://x.example/v2/abc ' }), { url: 'https://x.example/v2/abc', headers: {} })
assert.equal(upstream({ LOGS_RPC_URL: 'http://x.example/v2/abc' }), null)   // never plain http
// the index filter (2026-09-11): address, positional topics with null / any-of, block range
const L = (address, topics, bn) => ({ address, topics, blockNumber: '0x' + bn.toString(16), data: '0x' })
const T1 = '0x' + 'aa'.repeat(32), T2 = '0x' + 'bb'.repeat(32), A = '0x' + '11'.repeat(32), B = '0x' + '22'.repeat(32)
const IDX = [L(VAULT.toLowerCase(), [T1, A], 100), L(VAULT.toLowerCase(), [T1, B], 200), L(VAULT.toLowerCase(), [T2, A], 300), L('0x' + '99'.repeat(20), [T1, A], 400)]
const pick = (f) => filterIndexed(IDX, f).map((l) => parseInt(l.blockNumber, 16))
assert.deepEqual(pick({ address: VAULT, topics: [T1], fromBlock: '0x0', toBlock: 'latest' }), [100, 200])
assert.deepEqual(pick({ address: VAULT, topics: [T1, B], fromBlock: '0x0' }), [200])
assert.deepEqual(pick({ address: VAULT, topics: [T1, [A, B]], fromBlock: '0x65', toBlock: '0xc8' }), [200])
assert.deepEqual(pick({ address: VAULT, topics: [null, A], fromBlock: '0x0', toBlock: 'latest' }), [100, 300])
assert.deepEqual(pick({ address: VAULT.toUpperCase().replace('0X', '0x'), topics: [T1.toUpperCase().replace('0X', '0x')], fromBlock: '0x0' }), [100, 200])
console.log(`rpc.test: ${cases.length + 13} accept/reject cases ok`)

// gate 2 (2026-09-17): the alias guard and the per-entry index check
for (const [u, want] of [['/api/rpc', '/api/rpc'], ['/api/rpc?x=1', '/api/rpc'], ['/api/rpc/', '/api/rpc/'], ['/api/rpc.js', '/api/rpc.js'], ['/api/RPC', '/api/RPC'], [undefined, '/']]) {
  assert.equal(pathOf(u), want, `pathOf(${u})`)
}
const goodLog = { address: '0x' + 'a'.repeat(40), topics: ['0x' + '1'.repeat(64)], blockNumber: '0x2a' }
for (const [l, want] of [[goodLog, true], [{ ...goodLog, topics: undefined }, false], [{ ...goodLog, blockNumber: 42 }, false],
                         [{ ...goodLog, address: 'nope' }, false], [null, false], [{ ...goodLog, topics: [1] }, false]]) {
  assert.equal(validIndexLog(l), want, 'validIndexLog ' + JSON.stringify(l))
}
console.log('pathOf / validIndexLog: ok')

// ── handler without an upstream (since 2026-10-03 none is configured): a query the
// box's index carries is answered from it; only what would have gone upstream 503s
{
  delete process.env.LOGS_RPC_URL; delete process.env.DWELLIR_API_KEY
  const REFERRER_SET = '0x5f7165288eef601591cf549e15ff19ef9060b7f71b9c115be946fa1fe7ebf68a'
  const indexed = { address: VAULT.toLowerCase(), topics: [REFERRER_SET, '0x' + '1'.repeat(64), '0x' + '2'.repeat(64)],
                    data: '0x', blockNumber: '0x2a110c4', logIndex: '0x0', transactionHash: '0x' + 'a'.repeat(64) }
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    assert.ok(String(url).includes('logs_v2.json'), 'the handler fetched something other than the V2 index: ' + url)
    return new Response(JSON.stringify({ generated: Math.floor(Date.now() / 1000), head: 1000, contracts: [VAULT.toLowerCase()], logs: [indexed] }),
                        { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const call = async (filter, url = '/api/rpc', method = 'POST') => {
    const out = { status: 0, headers: {}, body: null }
    const res = { setHeader: (k, v) => { out.headers[k] = v }, status: (c) => ({ json: (b) => { out.status = c; out.body = b; return out } }) }
    const req = { method, url, headers: { 'content-length': '200', 'x-forwarded-for': '203.0.113.' + Math.floor(Math.random() * 250) },
                  body: { jsonrpc: '2.0', id: 1, method: 'eth_getLogs', params: [filter] } }
    await handler(req, res)
    return out
  }
  const fromIndex = await call({ address: VAULT, topics: [REFERRER_SET], fromBlock: '0x2a110c3', toBlock: 'latest' })   // the vault's deploy block
  assert.equal(fromIndex.status, 200, JSON.stringify(fromIndex))
  assert.equal(fromIndex.headers['x-ibex-source'], 'index')
  assert.equal(fromIndex.body.result.length, 1)
  const SWAP = '0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67'
  const priceWindow = await call({ address: '0x4371Bdecf8Fb7d6679E49dfA0BaaA1F27437D8c3', topics: [SWAP], fromBlock: '0x2a6b0c3', toBlock: '0x2a6b253' })
  assert.equal(priceWindow.status, 503, JSON.stringify(priceWindow))
  // one chain's relay: its own chain named is as no chain named; any other chain is refused before anything is read
  const vaultFilter = { address: VAULT, topics: [REFERRER_SET], fromBlock: '0x2a110c3', toBlock: 'latest' }
  const own = await call(vaultFilter, '/api/rpc?chain=4663')
  assert.equal(own.status, 200, JSON.stringify(own))
  assert.equal(own.body.result.length, 1)
  assert.equal((await call(null, '/api/rpc?status=1&chain=4663', 'GET')).status, 200)
  assert.equal((await call(null, '/api/rpc?status=1', 'GET')).body.v2.head, 1000)
  let fetched = 0
  const counting = globalThis.fetch
  globalThis.fetch = async (...a) => { fetched++; return counting(...a) }
  for (const u of ['/api/rpc?chain=1', '/api/rpc?chain=', '/api/rpc?chain=04663', '/api/rpc?chain=4663&chain=1', '/api/rpc?chain=1&chain=4663', '/api/rpc?chain=4663%20']) {
    const other = await call(vaultFilter, u)
    assert.equal(other.status, 400, `${u}: ${JSON.stringify(other)}`)
    const st = await call(null, `${u}&status=1`, 'GET')
    assert.equal(st.status, 400, `${u} status: ${JSON.stringify(st)}`)
  }
  assert.equal(fetched, 0, 'a request for another chain read the index')
  globalThis.fetch = realFetch
  // the chain a request is for: none named is the relay's own; two that agree are one; anything else is no chain
  for (const [u, want] of [['/api/rpc', '4663'], ['/api/rpc?chain=4663', '4663'], ['/api/rpc?chain=4663&chain=4663', '4663'], ['/api/rpc?status=1', '4663'],
                           ['/api/rpc?chain=1', null], ['/api/rpc?chain=', null], ['/api/rpc?chain=__proto__', null], ['/api/rpc?chain=constructor', null],
                           ['/api/rpc?chain=toString', null], ['/api/rpc?chain=4663&chain=1', null], ['/api/rpc?chain=1&chain=4663', null], ['/api/rpc?CHAIN=1', '4663']]) {
    assert.equal(relayChainOf(u), want, `relayChainOf(${u})`)
  }
  // each chain's own: another chain's settings take none of this chain's contracts, block or upstream
  const other = { vaults: new Set(['0x' + '77'.repeat(20)]), earliest: 100, indexPrefix: 'x/', upstreamEnv: 'OTHER_RPC_URL' }
  assert.match(validLogsRequest(req({ address: VAULT, topics: [CREATED_V2], fromBlock: '0x2a12e83' }), other) ?? '', /not a vault contract/)
  assert.equal(validLogsRequest(req({ address: '0x' + '77'.repeat(20), topics: [CREATED_V2], fromBlock: '0x64' }), other), null)
  assert.match(validLogsRequest(req({ address: '0x' + '77'.repeat(20), topics: [CREATED_V2], fromBlock: '0x63' }), other) ?? '', /before the vault/)
  assert.match(validLogsRequest(req({ address: '0x' + '77'.repeat(20), topics: [CREATED_V2], fromBlock: '0x2a12e83' })) ?? '', /not a vault contract/)
  // a chain's index file: its prefix in front of the name, as the box publishes it; none for this chain
  assert.equal(indexName('v2'), 'logs_v2.json')
  assert.equal(indexName('v2', other), 'x/logs_v2.json')
  assert.equal(upstream({ LOGS_RPC_URL: 'https://x.example/a' }, other), null)
  assert.deepEqual(upstream({ OTHER_RPC_URL: 'https://y.example/b' }, other), { url: 'https://y.example/b', headers: {} })
  console.log('handler without upstream: index served, price window 503, another chain refused: ok')
}

// the shared per-IP limiter (lib/throttle.js, ultrareview 2026-10-04): a per-IP cap, an
// instance-wide budget, and idle keys pruned once the map is past its size
{
  const { makeThrottle } = await import('../lib/throttle.js')
  const t = makeThrottle({ perWindow: 3, globalPerWindow: 7, maxKeys: 2 })
  assert.deepEqual([t('a'), t('a'), t('a'), t('a')], [false, false, false, true])
  assert.equal(t('b'), false)
  assert.equal(t('c'), false)                 // sixth call: within the instance budget
  assert.equal(t('d'), false)                 // seventh: still within it
  assert.equal(t('e'), true)                  // eighth: over the instance budget whatever the IP
  const t2 = makeThrottle({ perWindow: 100, maxKeys: 1 })
  for (const ip of ['x', 'y', 'z']) t2(ip)
  assert.equal(t2('w'), false)                // the prune pass over maxKeys never refuses a live caller (the map itself is private)
  console.log('shared throttle: per-IP cap, instance budget, pruning: ok')
}
