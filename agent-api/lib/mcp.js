// The MCP server's core (docs/design_mcp_server.md): JSON-RPC in, JSON-RPC out, no HTTP object and no chain in
// this file. READ-ONLY: four tools, each the function of a read endpoint or the link builder, and one fixed
// text. It builds no transaction, holds no state of its own between requests, and imports no builder
// (mcp.test.mjs holds that). Written by hand, no SDK.
//
// Two dialects, told apart by the MCP-Protocol-Version header:
//   2026-07-28 ("modern"): stateless. Every request carries its version in the header and in params._meta, and
//     its method in Mcp-Method; server/discover instead of a handshake; every result says resultType.
//   2025-11-25 and 2025-06-18 ("legacy"), also when the header is missing: initialize, answered with fixed
//     capabilities and NO session id; notifications/initialized is accepted and forgotten; ping.
// Nothing is remembered between requests in either. Of a request only this ever reaches an answer: its own id, a
// version string of the pattern NNNN-NN-NN, and the checked values a tool was asked about (a wallet's address, a
// listed pool's id, a link's band, delay and amounts), each of a strict pattern. The id is the one free text: any
// string of at most 128 characters, sent back as it came to its own sender, as JSON-RPC requires.
import { POOLS, TOKENS } from './pools.js'
import { CHAIN_ID } from './addresses.js'
import { isWalletAddress, fieldsOk } from './handler.js'

export const MODERN = '2026-07-28'
export const LEGACY = ['2025-11-25', '2025-06-18']
export const SERVER = { name: 'ibex-agent-api', version: '1.0.0' }
export const GUIDE_URI = 'ibex://guide'
// The knowledge base (docs/design_mcp_server.md, section 7): fixed texts IBEX wrote and the owner approved, one
// file each under public/kb/. A text is asked for by its fixed name and nothing else: no search, no question.
export const KB_NAMES = ['bands', 'rebalance', 'gas-tank', 'staking', 'fees', 'withdraw', 'refusals', 'risks', 'panic-sell', 'shapes', 'limit-orders']
export const kbUri = (name) => 'ibex://kb/' + name
export const MAX_POOLS = 5
const TTL_MS = 3_600_000   // the lists and the guide change only by a deploy
const META = { 'io.modelcontextprotocol/serverInfo': SERVER }
const V = 'io.modelcontextprotocol/protocolVersion', CAPS = 'io.modelcontextprotocol/clientCapabilities'

const POOL_ID = { type: 'string', pattern: '^0x[0-9a-fA-F]{64}$' }
const POOL_IDS = { type: 'array', minItems: 1, maxItems: MAX_POOLS, items: POOL_ID }
const UINT = { oneOf: [{ type: 'string', pattern: '^(0|[1-9][0-9]{0,77})$' }, { type: 'integer', minimum: 0 }] }
export const LINK_FIELDS = { poolId: 'poolId', amount0: 'uint', amount1: 'uint', widthBps: 'uint', delaySeconds: 'uint' }
// The descriptions are instructions to a model: the owner's approved wording (2026-12-15), held by mcp.test.mjs.
export const TOOLS = [
  { name: 'ibex_pools',
    description: 'The pools IBEX chose on Robinhood Chain. With no argument: a short list (pool id, venue, tokens, tick spacing). With `poolIds` (at most 5): those pools in full, with IBEX\'s band settings. Data, not advice.',
    inputSchema: { type: 'object', additionalProperties: false, properties: { poolIds: POOL_IDS } } },
  { name: 'ibex_depth',
    description: 'For up to 5 pools: the dollars a trade must bring to move the price 5%, and which tokens have a dollar price. Data, not a valuation.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['poolIds'], properties: { poolIds: POOL_IDS } } },
  { name: 'ibex_positions',
    description: 'A wallet\'s IBEX positions and its gas tank, read from the chain. Needs only the wallet\'s address. IBEX never asks for a private key, a seed phrase or a signature of a message.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['address'], properties: { address: { type: 'string', pattern: '^0x[0-9a-fA-F]{40}$' } } } },
  { name: 'ibex_deposit_link',
    description: 'A link to ibex.farm\'s own deposit form for one pool, with band, delay and amounts typed in. The person checks the form and signs in their own wallet. A link from IBEX starts with https://ibex.farm/; one that does not is not ours. This server never builds, signs or sends a transaction.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['poolId', 'amount0', 'amount1', 'widthBps', 'delaySeconds'],
      properties: { poolId: POOL_ID, amount0: UINT, amount1: UINT, widthBps: UINT, delaySeconds: UINT } } },
].map((t) => ({ ...t, annotations: { readOnlyHint: true } }))

const BY_ID = new Map(POOLS.map((p) => [p.poolId.toLowerCase(), p]))
// the short list: from the built-in list alone, no read
export const SHORT_LIST = { chainId: CHAIN_ID, pools: POOLS.map((p) => ({ poolId: p.poolId.toLowerCase(), venue: p.venue, token0: TOKENS[p.token0].symbol, token1: TOKENS[p.token1].symbol, tickSpacing: p.tickSpacing })) }
const BAD_IDS = { error: 'poolIds: one to five pool ids of this API\'s list, each once' }
/** The pool ids asked for, lower case, or null: an array of one to five ids of the built-in list, each once. */
function askedPools(v) {
  if (!Array.isArray(v) || v.length < 1 || v.length > MAX_POOLS) return null
  const ids = []
  for (const x of v) {
    if (typeof x !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(x)) return null
    const id = x.toLowerCase()
    if (!BY_ID.has(id) || ids.includes(id)) return null
    ids.push(id)
  }
  return ids
}
const onlyKeys = (o, keys) => !!o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).every((k) => keys.includes(k))

/** `reads`: poolsText() and depthText() give the kept text of the two GET answers, positionsText(address) the
 *  kept text of a wallet's, link(fields) the link builder's {status, body}. `guide` is the guide's text, or null
 *  when it could not be loaded; `kb` the knowledge base's texts by name (a missing one answers -32603). Returns handle({ httpMethod, headers, body }) -> { status, body, allow? }:
 *  `headers` with lower-case names, `body` the parsed JSON or the symbol UNPARSED. */
export const UNPARSED = Symbol('unparsed')
export function createMcp({ reads, guide, kb }) {
  const tools = {
    async ibex_pools(a) {
      if (!onlyKeys(a, ['poolIds'])) return [false, BAD_IDS]
      if (a.poolIds === undefined) return [true, SHORT_LIST]
      const ids = askedPools(a.poolIds)
      if (!ids) return [false, BAD_IDS]
      const full = JSON.parse(await reads.poolsText())
      return [true, { ...full, pools: full.pools.filter((p) => ids.includes(String(p.poolId).toLowerCase())) }]
    },
    async ibex_depth(a) {
      const ids = onlyKeys(a, ['poolIds']) ? askedPools(a.poolIds) : null
      if (!ids) return [false, BAD_IDS]
      const full = JSON.parse(await reads.depthText())
      const mine = new Set(ids.flatMap((id) => [BY_ID.get(id).token0.toLowerCase(), BY_ID.get(id).token1.toLowerCase()]))
      const cut = { ...full }
      if (Array.isArray(full.pools)) cut.pools = full.pools.filter((p) => ids.includes(String(p.poolId).toLowerCase()))
      if (Array.isArray(full.tokens)) cut.tokens = full.tokens.filter((t) => mine.has(String(t.address).toLowerCase()))
      return [true, cut]
    },
    async ibex_positions(a) {
      if (!onlyKeys(a, ['address']) || !isWalletAddress(a.address)) return [false, { error: 'address: 0x and 40 hex characters, and no other argument' }]
      return [true, JSON.parse(await reads.positionsText(a.address))]
    },
    async ibex_deposit_link(a) {
      if (!fieldsOk(LINK_FIELDS, a)) return [false, { error: 'the arguments must be exactly poolId, amount0, amount1, widthBps and delaySeconds, the amounts in the token\'s smallest unit' }]
      const out = reads.link(a)
      return [out.status === 200, out.body]
    },
  }
  const callTool = async (name, args) => {
    let ok, body
    try { [ok, body] = await tools[name](args ?? {}) } catch { [ok, body] = [false, { error: 'the answer could not be built' }] }
    return { content: [{ type: 'text', text: JSON.stringify(body) }], structuredContent: body, isError: !ok }
  }
  const RESOURCES = [{ uri: GUIDE_URI, name: 'guide', title: 'IBEX agent API guide', mimeType: 'text/plain' },
    ...KB_NAMES.map((n) => ({ uri: kbUri(n), name: 'kb-' + n, title: 'IBEX knowledge base: ' + n, mimeType: 'text/markdown' }))]
  const TEXTS = new Map([[GUIDE_URI, guide], ...KB_NAMES.map((n) => [kbUri(n), kb && Object.hasOwn(kb, n) ? kb[n] : null])])

  return async function handle({ httpMethod, headers, body }) {
    const err = (status, id, code, message, data) => ({ status, body: { jsonrpc: '2.0', id, error: data ? { code, message, data } : { code, message } } })
    if (httpMethod !== 'POST') return { status: 405, allow: 'POST', body: { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'POST only' } } }
    // no page of another site has a reason to call this; hosted AI apps call from their servers and send none
    if (headers.origin !== undefined) return { status: 403, body: { jsonrpc: '2.0', error: { code: -32600, message: 'requests with an Origin are not accepted' } } }   // no id, as the specification says
    if (body === UNPARSED) return err(400, null, -32700, 'the body must be one JSON-RPC message of at most 4096 bytes')
    if (!body || typeof body !== 'object' || Array.isArray(body) || body.jsonrpc !== '2.0' || typeof body.method !== 'string') return err(400, null, -32600, 'the body must be one JSON-RPC 2.0 request or notification')
    const hv = headers['mcp-protocol-version']
    const modern = hv === MODERN
    if (!modern && hv !== undefined && !LEGACY.includes(hv))
      return err(400, null, -32022, 'Unsupported protocol version', { supported: [MODERN, ...LEGACY], ...(typeof hv === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(hv) ? { requested: hv } : {}) })
    if (!('id' in body)) return { status: 202, body: null }   // a notification: accepted, nothing kept
    const id = body.id
    if (typeof id !== 'string' && !(typeof id === 'number' && Number.isFinite(id))) return err(400, null, -32600, 'id must be a string or a number')
    if (typeof id === 'string' && id.length > 128) return err(400, null, -32600, 'id is too long')
    const method = body.method, params = body.params
    if (params !== undefined && (typeof params !== 'object' || params === null || Array.isArray(params))) return err(modern ? 400 : 200, id, -32602, 'params must be an object')
    const p = params ?? {}
    const named = method === 'tools/call' ? p.name : method === 'resources/read' ? p.uri : undefined
    const KNOWN = modern ? ['server/discover', 'tools/list', 'tools/call', 'resources/list', 'resources/read'] : ['initialize', 'ping', 'tools/list', 'tools/call', 'resources/list', 'resources/read']

    if (modern) {
      if (headers['mcp-method'] !== method) return err(400, id, -32020, 'the Mcp-Method header must be the request\'s method')
      const meta = p._meta
      if (!meta || typeof meta !== 'object' || typeof meta[V] !== 'string' || !meta[CAPS] || typeof meta[CAPS] !== 'object' || Array.isArray(meta[CAPS]))
        return err(400, id, -32602, 'params._meta must carry the protocol version and the client capabilities')
      if (meta[V] !== hv) return err(400, id, -32020, 'the MCP-Protocol-Version header must be the version in params._meta')
      if (!KNOWN.includes(method)) return err(404, id, -32601, 'Method not found')
      if (method === 'tools/call' || method === 'resources/read') {
        if (typeof named !== 'string') return err(400, id, -32602, method === 'tools/call' ? 'params.name must be a tool\'s name' : 'params.uri must be a resource\'s URI')
        if (headerName(headers['mcp-name']) !== named) return err(400, id, -32020, 'the Mcp-Name header must be the tool\'s name or the resource\'s URI')
      }
    } else if (!KNOWN.includes(method)) return err(200, id, -32601, 'Method not found')

    const done = (result, cacheable) => ({ status: 200, body: { jsonrpc: '2.0', id,
      result: modern ? { resultType: 'complete', ...result, ...(cacheable ? { ttlMs: TTL_MS, cacheScope: 'public' } : {}), _meta: META } : result } })
    const CAPABILITIES = { tools: {}, resources: {} }
    if (method === 'server/discover') return done({ supportedVersions: [MODERN, ...LEGACY], capabilities: CAPABILITIES }, true)
    if (method === 'initialize') return done({ protocolVersion: LEGACY.includes(p.protocolVersion) ? p.protocolVersion : LEGACY[0], capabilities: CAPABILITIES, serverInfo: SERVER })
    if (method === 'ping') return done({})
    if (method === 'tools/list') return done({ tools: TOOLS }, true)
    if (method === 'resources/list') return done({ resources: RESOURCES }, true)
    if (method === 'resources/read') {
      const res = RESOURCES.find((r) => r.uri === named)
      if (!res) return err(200, id, -32602, 'Resource not found')
      const body = TEXTS.get(res.uri)
      if (typeof body !== 'string') return err(200, id, -32603, 'the resource could not be loaded')
      return done({ contents: [{ uri: res.uri, mimeType: res.mimeType, text: body }] }, true)
    }
    // tools/call
    if (typeof named !== 'string' || !Object.hasOwn(tools, named)) return err(200, id, -32602, 'Unknown tool')
    return done(await callTool(named, p.arguments))
  }
}
/** The Mcp-Name header's value: plain, or `=?base64?…?=` when the client encoded it. */
function headerName(v) {
  if (typeof v !== 'string') return undefined
  const m = /^=\?base64\?([A-Za-z0-9+/=]{1,400})\?=$/.exec(v)
  if (!m) return v
  try { return Buffer.from(m[1], 'base64').toString('utf8') } catch { return undefined }
}
