// Accept/reject cases for the relay's request validator. Runs before every
// build (package.json), so a loosened regex or allowlist cannot ship unnoticed
// (gate-2 review 2026-09-07). `node api/rpc.test.mjs`
import assert from 'node:assert/strict'
// the V2 contracts join the vault set through the Vercel env; the module reads it at
// load, so it is set here first — a stand-in diamond, and a malformed entry that must
// be dropped, never widened (gate review 2026-09-09)
const DIAMOND = '0xcbbe2a5c3a22be749d5ddf24e9534f98951983e2'
process.env.V2_CONTRACTS = ` ${DIAMOND.toUpperCase()} , not-an-address, 0x1234`
const { validLogsRequest, upstreamBody, upstream, filterIndexed, pathOf, validIndexLog } = await import('./rpc.js')

const VAULT = '0xa5D95aF71BBA66b1f3B31DB657b5fA76F9c5f8Ed'
const POOL = '0xEbc250ae14467403029D4943CA4ad4B53B511f34'
const CREATED = '0x122df793e932991c659ba0d9c044844fa40f9e9d8ef31c49a72f20eaf0731064'
const SWAP = '0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67'
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const req = (filter, extra = {}) => ({ jsonrpc: '2.0', id: 1, method: 'eth_getLogs', params: [filter], ...extra })

// the dashboard's own shapes pass
assert.equal(validLogsRequest(req({ address: VAULT, topics: [CREATED, null, ['0x' + '11'.repeat(32)]], fromBlock: '0x2a12e83', toBlock: 'latest' })), null)
// V2's events are dashboard events, but only on a vault contract (the diamond
// joins the set through V2_CONTRACTS at deploy time; here the V1 address stands in)
const CREATED_V2 = '0x1e6ef06fa06eece793902e47d72efe539f3891c9645b389e91d80e51d0e01237'
assert.equal(validLogsRequest(req({ address: VAULT, topics: [CREATED_V2, ['0x' + '00'.repeat(31) + '01']], fromBlock: '0x2a12e83', toBlock: 'latest' })), null)
assert.match(validLogsRequest(req({ address: POOL, topics: [CREATED_V2], fromBlock: '0x2a12e83' })) ?? '', /not a vault contract/)
// ...and on the diamond admitted through the env (case-insensitive), while the malformed entries stay out
assert.equal(validLogsRequest(req({ address: DIAMOND, topics: [CREATED_V2], fromBlock: '0x2a12e83', toBlock: 'latest' })), null)
assert.match(validLogsRequest(req({ address: '0x0000000000000000000000000000000000001234', topics: [CREATED_V2], fromBlock: '0x2a12e83' })) ?? '', /not a vault contract/)
assert.equal(validLogsRequest(req({ address: POOL, topics: [SWAP], fromBlock: '0x3000000', toBlock: '0x30dbba0' })), null) // 900_000 span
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
assert.deepEqual(upstream({ DWELLIR_API_KEY: 'k' }), { url: 'https://api-robinhood-mainnet-archive.n.dwellir.com/', headers: { 'x-api-key': 'k' } })
assert.deepEqual(upstream({ DWELLIR_API_KEY: 'k', LOGS_RPC_URL: ' https://x.example/v2/abc ' }), { url: 'https://x.example/v2/abc', headers: {} })
assert.equal(upstream({ DWELLIR_API_KEY: 'k', LOGS_RPC_URL: 'http://x.example/v2/abc' }), null)   // never plain http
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
console.log(`rpc.test: ${cases.length + 11} accept/reject cases ok`)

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
