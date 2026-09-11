// Accept/reject cases for the relay's request validator. Runs before every
// build (package.json), so a loosened regex or allowlist cannot ship unnoticed
// (gate-2 review 2026-09-07). `node api/rpc.test.mjs`
import assert from 'node:assert/strict'
// the V2 contracts join the vault set through the Vercel env; the module reads it at
// load, so it is set here first — a stand-in diamond, and a malformed entry that must
// be dropped, never widened (gate review 2026-09-09)
const DIAMOND = '0xcbbe2a5c3a22be749d5ddf24e9534f98951983e2'
process.env.V2_CONTRACTS = ` ${DIAMOND.toUpperCase()} , not-an-address, 0x1234`
const { validLogsRequest, upstreamBody, upstream } = await import('./rpc.js')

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
console.log(`rpc.test: ${cases.length + 6} accept/reject cases ok`)
