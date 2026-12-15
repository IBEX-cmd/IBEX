// The MCP server (docs/design_mcp_server.md). No network: the reads are stubs, the protocol is the code's own.
import { readFileSync } from 'node:fs'
import { createMcp, UNPARSED, TOOLS, MODERN, LEGACY, SERVER, GUIDE_URI, SHORT_LIST, MAX_POOLS, KB_NAMES, kbUri } from './lib/mcp.js'
import { POOLS, TOKENS } from './lib/pools.js'
import { linkAnswer } from './lib/link.js'
import { GUIDE } from './lib/guide_text.js'
import { KB } from './lib/kb_text.js'
let n = 0, fails = 0
const check = (name, ok, detail = '') => { n++; if (!ok) { fails++; console.log(`FAIL  ${name} ${detail}`) } }
const here = (p) => new URL(p, import.meta.url)
const low = (a) => a.toLowerCase()
const IDS = POOLS.map((p) => low(p.poolId))
// stand-ins for the three kept answers, shaped as the endpoints' are
const FULL_POOLS = { chainId: 4663, chain: { status: 'ok', block: 5 }, vault: { paused: false }, recommendations: { status: 'ok' }, pools: IDS.map((poolId, i) => ({ poolId, n: i })) }
const FULL_DEPTH = { chainId: 4663, chain: { status: 'ok', block: 5 }, moveTicks: 488, tokens: Object.keys(TOKENS).map((address) => ({ address, symbol: TOKENS[address].symbol })), pools: IDS.map((poolId, i) => ({ poolId, depthUsd: i })) }
const seen = { pools: 0, depth: 0, positions: [] }
let fail = false
const reads = {
  poolsText: async () => { seen.pools++; if (fail) throw new Error('upstream words'); return JSON.stringify(FULL_POOLS) },
  depthText: async () => { seen.depth++; return JSON.stringify(FULL_DEPTH) },
  positionsText: async (a) => { seen.positions.push(a); return JSON.stringify({ chainId: 4663, address: low(a), positions: [] }) },
  link: linkAnswer,
}
const handle = createMcp({ reads, guide: GUIDE, kb: KB })
const META = { 'io.modelcontextprotocol/protocolVersion': MODERN, 'io.modelcontextprotocol/clientCapabilities': {} }
// a modern request, with its headers made from the message as a client makes them
const modern = (method, params = {}, over = {}) => {
  const body = { jsonrpc: '2.0', id: 7, method, params: { ...params, _meta: META } }
  const headers = { 'mcp-protocol-version': MODERN, 'mcp-method': method }
  if (method === 'tools/call') headers['mcp-name'] = params.name
  if (method === 'resources/read') headers['mcp-name'] = params.uri
  return handle({ httpMethod: 'POST', headers: { ...headers, ...(over.headers ?? {}) }, body: over.body ?? body })
}
const legacy = (method, params, headers = {}) => handle({ httpMethod: 'POST', headers, body: { jsonrpc: '2.0', id: 'x', method, ...(params === undefined ? {} : { params }) } })
const errOf = (r) => [r.status, r.body?.error?.code].join()
const text = (r) => JSON.stringify(r.body ?? null)

// --- transport
check('GET, DELETE, OPTIONS: 405, POST allowed', (await Promise.all(['GET', 'DELETE', 'OPTIONS', 'PUT'].map((m) => handle({ httpMethod: m, headers: {}, body: undefined })))).every((r) => r.status === 405 && r.allow === 'POST'))
{
  const o = await handle({ httpMethod: 'POST', headers: { origin: 'https://ibex.farm' }, body: { jsonrpc: '2.0', id: 1, method: 'ping' } })
  check('any Origin: 403, a body with no id', o.status === 403 && !('id' in o.body) && o.body.error.code === -32600 && (await handle({ httpMethod: 'POST', headers: { origin: 'null' }, body: { jsonrpc: '2.0', id: 1, method: 'ping' } })).status === 403)
}
check('a body that is not JSON, or too long: 400 with -32700', errOf(await handle({ httpMethod: 'POST', headers: {}, body: UNPARSED })) === '400,-32700')
for (const [what, body] of Object.entries({ 'an array (a batch)': [{ jsonrpc: '2.0', id: 1, method: 'ping' }], 'no jsonrpc': { id: 1, method: 'ping' }, 'a method that is not text': { jsonrpc: '2.0', id: 1, method: 5 }, 'null': null, 'text': 'ping' }))
  check(`refused with 400 and -32600: ${what}`, errOf(await handle({ httpMethod: 'POST', headers: {}, body })) === '400,-32600')
for (const id of [null, {}, [1], true, 'x'.repeat(129), Infinity]) check(`an id that is ${JSON.stringify(id)}: 400`, errOf(await handle({ httpMethod: 'POST', headers: {}, body: { jsonrpc: '2.0', id, method: 'ping' } })) === '400,-32600')
check('a notification is accepted with 202 and no body, in both dialects', (await handle({ httpMethod: 'POST', headers: {}, body: { jsonrpc: '2.0', method: 'notifications/initialized' } })).status === 202
  && (await handle({ httpMethod: 'POST', headers: {}, body: { jsonrpc: '2.0', method: 'notifications/initialized' } })).body === null
  && (await handle({ httpMethod: 'POST', headers: { 'mcp-protocol-version': MODERN }, body: { jsonrpc: '2.0', method: 'notifications/cancelled' } })).status === 202)
{
  const r = await handle({ httpMethod: 'POST', headers: { 'mcp-protocol-version': '2024-11-05' }, body: { jsonrpc: '2.0', id: 1, method: 'ping' } })
  check('an unsupported version: 400, -32022, what is supported and what was asked', errOf(r) === '400,-32022' && r.body.error.data.supported.join() === [MODERN, ...LEGACY].join() && r.body.error.data.requested === '2024-11-05')
  const odd = await handle({ httpMethod: 'POST', headers: { 'mcp-protocol-version': '<script>' }, body: { jsonrpc: '2.0', id: 1, method: 'ping' } })
  check('a version that is not a date is refused and not repeated', errOf(odd) === '400,-32022' && !('requested' in odd.body.error.data) && !text(odd).includes('script'))
}

// --- the modern dialect (2026-07-28)
{
  const d = await modern('server/discover')
  check('discover: complete, the three versions it speaks, tools and resources, an hour, public, who we are', d.status === 200 && d.body.id === 7 && d.body.result.resultType === 'complete' && d.body.result.supportedVersions.join() === [MODERN, ...LEGACY].join()
    && JSON.stringify(d.body.result.capabilities) === '{"tools":{},"resources":{}}' && d.body.result.ttlMs === 3_600_000 && d.body.result.cacheScope === 'public'
    && JSON.stringify(d.body.result._meta) === JSON.stringify({ 'io.modelcontextprotocol/serverInfo': SERVER }) && !('instructions' in d.body.result))
  check('no Mcp-Method header: 400, -32020', errOf(await modern('server/discover', {}, { headers: { 'mcp-method': undefined } })) === '400,-32020')
  check('an Mcp-Method that is another method: 400, -32020', errOf(await modern('server/discover', {}, { headers: { 'mcp-method': 'tools/list' } })) === '400,-32020')
  check('no _meta: 400, -32602', errOf(await modern('x', {}, { headers: { 'mcp-method': 'server/discover' }, body: { jsonrpc: '2.0', id: 1, method: 'server/discover', params: {} } })) === '400,-32602')
  check('no client capabilities in _meta: 400, -32602', errOf(await modern('x', {}, { headers: { 'mcp-method': 'server/discover' }, body: { jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN } } } })) === '400,-32602')
  check('a version in _meta that is not the header\'s: 400, -32020', errOf(await modern('x', {}, { headers: { 'mcp-method': 'server/discover' }, body: { jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: { ...META, 'io.modelcontextprotocol/protocolVersion': LEGACY[0] } } } })) === '400,-32020')
  check('an unknown method: 404, -32601', errOf(await modern('prompts/list')) === '404,-32601')
  check('initialize and ping are not methods of this revision: 404', errOf(await modern('initialize')) === '404,-32601' && errOf(await modern('ping')) === '404,-32601')
  check('a tool call without Mcp-Name, or with another name: 400, -32020', errOf(await modern('tools/call', { name: 'ibex_pools' }, { headers: { 'mcp-name': undefined } })) === '400,-32020'
    && errOf(await modern('tools/call', { name: 'ibex_pools' }, { headers: { 'mcp-name': 'ibex_depth' } })) === '400,-32020')
  check('Mcp-Name in base64 is read', (await modern('tools/call', { name: 'ibex_pools' }, { headers: { 'mcp-name': `=?base64?${Buffer.from('ibex_pools').toString('base64')}?=` } })).body.result?.isError === false)
  const l = await modern('tools/list')
  check('tools/list: the four tools, cacheable', l.body.result.tools.map((t) => t.name).join() === 'ibex_pools,ibex_depth,ibex_positions,ibex_deposit_link' && l.body.result.ttlMs === 3_600_000 && l.body.result.resultType === 'complete')
  const c = await modern('tools/call', { name: 'ibex_pools', arguments: {} })
  check('a tool result: complete, not cacheable, the text is the structured content', c.body.result.resultType === 'complete' && !('ttlMs' in c.body.result) && c.body.result.content.length === 1 && c.body.result.content[0].type === 'text'
    && c.body.result.content[0].text === JSON.stringify(c.body.result.structuredContent) && c.body.result.isError === false)
  const rl = await modern('resources/list'), rr = await modern('resources/read', { uri: GUIDE_URI })
  check('resources: the guide, then the knowledge base, nothing else', rl.body.result.resources.map((r) => r.uri).join() === [GUIDE_URI, ...KB_NAMES.map(kbUri)].join() && rr.body.result.contents.length === 1 && rr.body.result.contents[0].text === GUIDE && rr.body.result.contents[0].uri === GUIDE_URI && rr.body.result.ttlMs === 3_600_000)
  for (const n of KB_NAMES) { const r = await modern('resources/read', { uri: kbUri(n) }); check(`knowledge base ${n}: its own text, as markdown, an hour`, r.body.result.contents.length === 1 && r.body.result.contents[0].text === KB[n] && r.body.result.contents[0].uri === kbUri(n) && r.body.result.contents[0].mimeType === 'text/markdown' && r.body.result.ttlMs === 3_600_000) }
  check('a knowledge-base text that could not be loaded: -32603, the others still answer', await (async () => { const h = createMcp({ reads, guide: GUIDE, kb: { bands: 'x' } }); const rd = (uri) => h({ httpMethod: 'POST', headers: {}, body: { jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri } } }); return (await rd(kbUri('fees'))).body.error.code === -32603 && (await rd(kbUri('bands'))).body.result.contents[0].text === 'x' && (await createMcp({ reads, guide: GUIDE })({ httpMethod: 'POST', headers: {}, body: { jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri: kbUri('bands') } } })).body.error.code === -32603 })())
  for (const uri of ['ibex://other', 'ibex://kb/', 'ibex://kb/Bands', 'ibex://kb/bands.md', 'ibex://kb/../guide', 'ibex://kb/__proto__', 'ibex://kb/constructor', 'file:///etc/passwd', 'https://ibex.farm/', '../public/llms.txt']) { const r = await modern('resources/read', { uri }); check(`an unknown resource ${uri}: -32602, the URI not repeated`, r.body.error?.code === -32602 && !text(r).includes(uri)) }
  check('a guide that could not be loaded: -32603', (await createMcp({ reads, guide: null })({ httpMethod: 'POST', headers: {}, body: { jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri: GUIDE_URI } } })).body.error.code === -32603)
}

// --- the legacy dialect (2025-11-25, 2025-06-18, or no header)
{
  for (const v of LEGACY) { const r = await legacy('initialize', { protocolVersion: v, capabilities: {}, clientInfo: { name: 'c', version: '1' } }); check(`initialize ${v}: that version, fixed capabilities, no session, no resultType`, r.status === 200 && r.body.result.protocolVersion === v && JSON.stringify(r.body.result.capabilities) === '{"tools":{},"resources":{}}' && JSON.stringify(r.body.result.serverInfo) === JSON.stringify(SERVER) && Object.keys(r.body.result).join() === 'protocolVersion,capabilities,serverInfo' && r.allow === undefined) }
  for (const v of ['2024-11-05', MODERN, '<b>', 5, undefined]) { const r = await legacy('initialize', { protocolVersion: v }); check(`initialize asking ${v}: answered with ${LEGACY[0]}, nothing repeated`, r.body.result.protocolVersion === LEGACY[0] && !text(r).includes('<b>')) }
  check('ping: an empty result', JSON.stringify((await legacy('ping')).body) === '{"jsonrpc":"2.0","id":"x","result":{}}')
  check('with a legacy version header the same', (await legacy('tools/list', undefined, { 'mcp-protocol-version': LEGACY[1] })).body.result.tools.length === 4)
  check('a session id a client sends is ignored', (await legacy('tools/list', undefined, { 'mcp-session-id': 'abc' })).body.result.tools.length === 4)
  check('server/discover is not a legacy method; an unknown method is -32601 in a 200', errOf(await legacy('server/discover')) === '200,-32601' && errOf(await legacy('prompts/list')) === '200,-32601')
  check('params that are not an object: -32602', errOf(await legacy('tools/call', [1])) === '200,-32602' && errOf(await legacy('tools/call', 'x')) === '200,-32602')
  const l = await legacy('tools/list')
  check('a legacy result carries no resultType, ttlMs or _meta', Object.keys(l.body.result).join() === 'tools')
}

// --- the tools: what each can answer
const call = async (name, args) => (await legacy('tools/call', args === undefined ? { name } : { name, arguments: args })).body
const A = POOLS[0].poolId, B = POOLS[1].poolId, UP = '0x' + A.slice(2).toUpperCase()
{
  check('the descriptions are the owner\'s approved text', JSON.stringify(TOOLS.map((t) => t.description)) === JSON.stringify([
    'The pools IBEX chose on Robinhood Chain. With no argument: a short list (pool id, venue, tokens, tick spacing). With `poolIds` (at most 5): those pools in full, with IBEX\'s band settings. Data, not advice.',
    'For up to 5 pools: the dollars a trade must bring to move the price 5%, and which tokens have a dollar price. Data, not a valuation.',
    'A wallet\'s IBEX positions and its gas tank, read from the chain. Needs only the wallet\'s address. IBEX never asks for a private key, a seed phrase or a signature of a message.',
    'A link to ibex.farm\'s own deposit form for one pool, with band, delay and amounts typed in. The person checks the form and signs in their own wallet. A link from IBEX starts with https://ibex.farm/; one that does not is not ours. This server never builds, signs or sends a transaction.']))
  check('every tool: read-only hint, a closed input schema, no output schema', TOOLS.every((t) => t.annotations.readOnlyHint === true && t.inputSchema.type === 'object' && t.inputSchema.additionalProperties === false && !('outputSchema' in t) && Object.keys(t).join() === 'name,description,inputSchema,annotations'))
  check('unknown tools are -32602 and not repeated', (await call('ibex_withdraw')).error.code === -32602 && (await call('constructor')).error.code === -32602 && (await call('__proto__')).error.code === -32602 && (await call(5)).error.code === -32602 && !JSON.stringify(await call('ibex_withdraw')).includes('withdraw'))
  // ibex_pools
  const before = seen.pools
  const short = (await call('ibex_pools')).result
  check('ibex_pools, no argument: the short list, every pool, no read', short.isError === false && short.structuredContent.pools.length === POOLS.length && seen.pools === before && JSON.stringify(short.structuredContent) === JSON.stringify(SHORT_LIST)
    && Object.keys(short.structuredContent.pools[0]).join() === 'poolId,venue,token0,token1,tickSpacing' && JSON.stringify(short).length < 30_000)
  const nul = (await call('ibex_pools', null)).result
  check('ibex_pools with arguments null: the short list too', nul.isError === false && nul.structuredContent.pools.length === POOLS.length && seen.pools === before)
  check('the short list holds symbols of the built-in list only', SHORT_LIST.pools.every((p) => /^[A-Za-z0-9]{1,11}$/.test(p.token0) && /^[A-Za-z0-9]{1,11}$/.test(p.token1) && /^0x[0-9a-f]{64}$/.test(p.poolId)))
  const two = (await call('ibex_pools', { poolIds: [UP, B] })).result
  check('ibex_pools with two ids: those two of the kept answer, the rest of it unchanged, one read', two.isError === false && two.structuredContent.pools.map((p) => p.poolId).join() === [low(A), low(B)].join() && JSON.stringify({ ...two.structuredContent, pools: 0 }) === JSON.stringify({ ...FULL_POOLS, pools: 0 }) && seen.pools === before + 1)
  const five = (await call('ibex_pools', { poolIds: IDS.slice(0, MAX_POOLS) })).result
  check('five pools are answered', five.structuredContent.pools.length === 5)
  for (const [what, args] of Object.entries({ 'six ids': { poolIds: IDS.slice(0, 6) }, 'no ids': { poolIds: [] }, 'an id outside the list': { poolIds: ['0x' + '1'.repeat(64)] }, 'an id twice': { poolIds: [A, UP] }, 'ids as text': { poolIds: A }, 'an id that is not one': { poolIds: ['0x12'] }, 'a number': { poolIds: [5] },
    'another argument': { poolIds: [A], venue: 'up' }, 'arguments as a list': [A], 'arguments as text': 'all', 'null ids': { poolIds: null } })) {
    const was = seen.pools, r = (await call('ibex_pools', args)).result
    check(`ibex_pools refused, with no read: ${what}`, r.isError === true && r.structuredContent.error.startsWith('poolIds:') && seen.pools === was && !JSON.stringify(r).includes('1111'))
  }
  fail = true
  const broken = (await call('ibex_pools', { poolIds: [A] })).result
  fail = false
  check('a read that throws: a fixed error, none of its words', broken.isError === true && broken.structuredContent.error === 'the answer could not be built' && !JSON.stringify(broken).includes('upstream'))
  // ibex_depth
  const d = (await call('ibex_depth', { poolIds: [A] })).result
  const P0 = POOLS[0]
  check('ibex_depth: that pool and its two tokens, the rest unchanged', d.isError === false && d.structuredContent.pools.length === 1 && d.structuredContent.pools[0].poolId === low(A) && d.structuredContent.tokens.map((t) => t.address).sort().join() === [P0.token0, P0.token1].sort().join() && d.structuredContent.moveTicks === 488)
  check('ibex_depth needs poolIds', (await call('ibex_depth')).result.isError === true && (await call('ibex_depth', {})).result.isError === true && (await call('ibex_depth', { poolIds: IDS.slice(0, 6) })).result.isError === true)
  // ibex_positions
  const W = '0x' + 'aB'.repeat(20)
  const pos = (await call('ibex_positions', { address: W })).result
  check('ibex_positions: the wallet\'s answer, asked with the address as given', pos.isError === false && pos.structuredContent.address === low(W) && seen.positions.at(-1) === W)
  for (const [what, args] of Object.entries({ 'no address': {}, 'a short address': { address: '0x12' }, 'an ENS name': { address: 'vitalik.eth' }, 'a second argument': { address: W, privateKey: 'x' }, 'a number': { address: 5 } })) {
    const was = seen.positions.length, r = (await call('ibex_positions', args)).result
    check(`ibex_positions refused, with no read: ${what}`, r.isError === true && seen.positions.length === was && !JSON.stringify(r).includes('vitalik'))
  }
  // ibex_deposit_link
  const base = { poolId: A, amount0: '0', amount1: '30000000', widthBps: 300, delaySeconds: '900' }
  const link = (await call('ibex_deposit_link', base)).result
  check('ibex_deposit_link: the endpoint\'s own answer', link.isError === false && JSON.stringify(link.structuredContent) === JSON.stringify(linkAnswer(base).body) && link.structuredContent.link.startsWith('https://ibex.farm/#/app/'))
  check('a refusal of the link builder is an error result with its body', (() => true)() && JSON.stringify((await call('ibex_deposit_link', { ...base, amount1: '0' })).result.structuredContent) === JSON.stringify(linkAnswer({ ...base, amount1: '0' }).body) && (await call('ibex_deposit_link', { ...base, amount1: '0' })).result.isError === true)
  for (const [what, args] of Object.entries({ 'a missing field': { poolId: A, amount0: '0', amount1: '1', widthBps: 300 }, 'an extra field': { ...base, address: W }, 'an amount with a dot': { ...base, amount1: '30.5' }, 'no arguments': undefined }))
    check(`ibex_deposit_link refused: ${what}`, (await call('ibex_deposit_link', args)).result.isError === true)
  // nothing that any tool answered holds a transaction
  const all = [short, two, d, pos, link]
  check('no tool answer holds a transaction', all.every((r) => !/"(transactions|data|to|value|calldata)"\s*:/.test(JSON.stringify(r.structuredContent))))
}

// --- the files: read-only by construction
{
  const core = readFileSync(here('lib/mcp.js'), 'utf8'), ep = readFileSync(here('api/read/mcp.js'), 'utf8')
  const imports = (src) => [...src.matchAll(/from '([^']+)'/g)].map((m) => m[1].split('/').pop()).sort().join()
  check('lib/mcp.js imports the pool list, the chain id and the handler\'s validators, nothing else', imports(core) === 'addresses.js,handler.js,pools.js', imports(core))
  check('api/read/mcp.js imports the reads, the link, the guide and no builder', imports(ep) === 'blob.js,depth.js,guide_text.js,handler.js,kb_text.js,link.js,mcp.js,pools_read.js,positions_read.js,rpc.js', imports(ep))
  check('neither file names a builder, an environment variable or a simulation', !/_build|build\.js|process\.env|readAndSimulate|Tx\(/.test(core + ep))
  check('the guide module is the guide', GUIDE === readFileSync(here('public/llms.txt'), 'utf8'), 'run: node agent-api/tools/gen_guide.mjs --write')
}
console.log(fails ? `${fails} of ${n} checks FAILED` : `mcp: ALL ${n} CHECKS PASSED`)
process.exit(fails ? 1 : 0)
