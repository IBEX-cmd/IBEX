// Same-origin relay for the dashboard's LOG queries (2026-09-06).
//
// Why it exists: the browser reads position history with eth_getLogs (deposit
// lineage, gas charges, "price at the deposit block"). publicnode refuses every
// eth_getLogs on Robinhood Chain (403, "archive requests require a personal
// token"), and the official RPC rate-limits eth_getLogs per IP so tightly that
// a handful of sequential queries already draws 429s — whose responses carry a
// duplicate CORS header the browser cannot read. So a page load's real-PnL
// trace failed at random. A paid provider served them all, but its key cannot
// ship in a public bundle; this function holds it server-side.
//
// Scope, deliberately narrow: POST, one JSON-RPC request, eth_getLogs only,
// one address, forwarded verbatim; the upstream's JSON comes back as-is (errors
// included) so viem treats the relay like any RPC. Per-instance throttle as a
// speed bump; the global per-IP cap (120 per 60 s, 429) is a Vercel Firewall
// rule on this path since 2026-09-11, enforced at the edge before the
// function runs. Not configured (no key) -> 503, and the client's fallback
// transport moves on to the public RPCs.
//
// Env (Vercel project settings): LOGS_RPC_URL — a full JSON-RPC URL, key in its
// path (Alchemy style). The URL is never logged or echoed. Unset -> 503 and the
// client moves on. Dwellir (DWELLIR_API_KEY, header auth) was the upstream from
// 2026-09-06 to 2026-10-03; since 2026-09-11 the vault events come from the box's
// own index below and prices from its telemetry, so no upstream is configured:
// the few queries that still reach here (price windows older than the index)
// fall through to the public RPCs.
import { makeThrottle } from '../lib/throttle.js'
import { MORE_RELAY } from '../lib/relay_more.js'

const ADDR = /^0x[0-9a-fA-F]{40}$/
const HEX = /^0x[0-9a-fA-F]{1,16}$/
// The dashboard asks for exactly these events, and never before the vault's
// neighbourhood on the chain (VAULT_DEPLOY_BLOCK 44108035 minus the widest
// price window). Anything else is somebody using the key as a free archive
// node (audit 2026-09-07). Regenerate with `cast sig-event` if a query is added.
const TOPICS = new Set([
  '0x125c342de1fd6de2d82c27973075e1bf1f9764930449bc7eeae87efc59eadfaf', // SnuggleRebalanced
  '0x122df793e932991c659ba0d9c044844fa40f9e9d8ef31c49a72f20eaf0731064', // PositionCreated
  '0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67', // Swap (V3 / Slipstream)
  '0xcf2aa50876cdfbb541206f89af0ee78d44a2abf8d328e37fa4917f982149848a', // Sync (V2)
  '0x54a99d0cb8a7bf1159e0e5b1f355db2f475a5ffcbe759438d77e6df3f308cf65', // ActionCharged
  '0x55ffbf9681080527dff42e69485eb3b96f061a1d0c61f43b4dfcc59263b5c5b0', // PerformanceFeeCollected
  '0x017fe984d1819581b329031cba1c4df3f1d1d987e4e814dbded3d20ebd651441', // ProtocolFeesDistributed
  '0xb19e120424dc7206efc350c5362f1b686aeea718d4c37d6c9600ffb67a97ee65', // ReferralPaymentFailed
  '0x91e3d97d7860a7a9e20d5d98626c5e9adea931f192e89142f86f865168b47fbd', // ReferralPaymentRedirected
  '0x5f7165288eef601591cf549e15ff19ef9060b7f71b9c115be946fa1fe7ebf68a', // ReferrerSet
  // IBEX V2 (the diamond): same names, different shapes — the position id leads
  '0x1e6ef06fa06eece793902e47d72efe539f3891c9645b389e91d80e51d0e01237', // PositionCreated (V2)
  '0xd09e9af93a5888750fc32a89d11de4f2e7cb13f654a0090dbd479dfdcc512bcb', // SnuggleRebalanced (V2)
  // the entry and exit fees (diamondCut #6, 2026-11-26)
  '0x1d3ceb7e40ff981fa1cdd4d1cfbc8ea8e73721919aa5438ad97db14cca9cb351', // FlowFeeCollected
  '0x3ea6f2436def401388da79c7c1654cf94ef6c402aeddc7bb1239f56411d6c909', // FlowFeeForgone
  '0x9e9a73d0881dbbcc661766c64b169297ed2246c3ab95759242ab87e6f333acd3', // LiquidityIncreased (add-funds)
])
const EARLIEST_BLOCK = 43_000_000
const MAX_BODY = 8192
// Gate-2 review 2026-09-07: the allowlist bounded WHAT could be asked, not
// HOW MUCH. Swap/Sync are universal DEX events, so "Swap on the busiest pool
// from block 43M to latest" was a maximal archive scan billed to the key, and
// the per-IP throttle multiplies by instance count. Two bounds close it: the
// price-window events (Swap, Sync) must name a numeric toBlock within the
// dashboard's widest window (vaultdata LOOKBACK max 900_000), and every
// other event may only be asked of the three contracts that emit it.
const PRICE_TOPICS = new Set([
  '0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67', // Swap
  '0xcf2aa50876cdfbb541206f89af0ee78d44a2abf8d328e37fa4917f982149848a', // Sync
])
const MAX_PRICE_SPAN = 900_000
// IBEX V2, the only vault since V1 was closed out on chain (2026-11-25). Built in: these
// used to arrive only through V2_CONTRACTS on Vercel, beside a hardcoded V1 set, so a
// missing or mistyped entry turned every V2 event query into a 400 while V1's still
// worked (Auditor 2026-11-25). The V1 contracts are no longer served.
const VAULT_CONTRACTS = new Set([
  '0xb5f57050a16fa7054fdf59b241f34ac99b713369', // the diamond
  '0x3fc7de6ae883b43543a7d73896e7ea9bbb0a9341', // IbexGasBankV2 (ActionCharged)
  '0x00420e992448522b2ae617b7cfe172314c5c5d88', // StakingManager V2 (ProtocolFeesDistributed, ReferralPaymentRedirected)
])
// a budget for the whole instance, so cost scales with instance count and
// not with the number of IPs an abuser can bring
const GLOBAL_PER_WINDOW = 1000
const RELAY_CHAIN = '4663'
// Each chain the relay serves, with what is that chain's own: the contracts whose events may be asked, the block
// nothing is asked before, the name its index file carries in the Blob store, and the setting that holds its
// upstream node. RELAY_CHAIN is the chain of a request that names none. A chain that is not here is refused.
// Further chains come from ../lib/relay_more.js; RELAY_CHAIN's line is written LAST, so nothing there can replace it.
const RELAY = {
  ...MORE_RELAY,
  [RELAY_CHAIN]: { vaults: VAULT_CONTRACTS, earliest: EARLIEST_BLOCK, indexPrefix: '', upstreamEnv: 'LOGS_RPC_URL' },
}
/** The chain a request is for: the one it names, RELAY_CHAIN when it names none; null when it names a chain
 *  this relay does not serve, or two different ones. */
export function relayChainOf(url) {
  let named
  try { named = new URL(String(url || ''), 'http://x').searchParams.getAll('chain') } catch { return null }
  const chain = named.length ? named[0] : RELAY_CHAIN
  return named.every((c) => c === chain) && Object.hasOwn(RELAY, chain) ? chain : null
}
export const maxDuration = 20   // Vercel: a hung upstream must not hold the function for minutes
// a dashboard load is ~10-20 queries (the limiter itself: lib/throttle.js)
const throttled = makeThrottle({ perWindow: 120, globalPerWindow: GLOBAL_PER_WINDOW })

export function validLogsRequest(body, cfg = RELAY[RELAY_CHAIN]) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'one request at a time'
  if (body.jsonrpc !== '2.0' || body.method !== 'eth_getLogs') return 'eth_getLogs only'
  const f = Array.isArray(body.params) && body.params.length === 1 ? body.params[0] : null
  if (!f || typeof f !== 'object') return 'one filter object'
  if (typeof f.address !== 'string' || !ADDR.test(f.address)) return 'one address'
  for (const k of ['fromBlock', 'toBlock']) {
    const v = f[k]
    if (v !== undefined && v !== 'latest' && !(typeof v === 'string' && HEX.test(v))) return `${k}: hex or latest`
  }
  if (typeof f.fromBlock === 'string' && f.fromBlock !== 'latest' && parseInt(f.fromBlock, 16) < cfg.earliest) return 'fromBlock: before the vault'
  if (f.fromBlock === undefined) return 'fromBlock required'
  if (f.blockHash !== undefined) return 'no blockHash'
  // every dashboard query names its event: an unfiltered scan of a busy pool
  // is the expensive request an abuser would reach for, so it is refused
  if (!Array.isArray(f.topics) || f.topics.length < 1 || f.topics.length > 4) return 'topics: 1 to 4'
  const ok = (x) => x === null || (typeof x === 'string' && /^0x[0-9a-fA-F]{64}$/.test(x))
  if (!ok(f.topics[0]) || f.topics[0] === null) return 'topics[0]: the event signature'
  const topic0 = f.topics[0].toLowerCase()
  if (!TOPICS.has(topic0)) return 'topics[0]: not a dashboard event'
  if (PRICE_TOPICS.has(topic0)) {
    if (typeof f.toBlock !== 'string' || f.toBlock === 'latest') return 'toBlock: a block number for price queries'
    if (f.fromBlock === 'latest') return 'fromBlock: a block number for price queries'
    const span = parseInt(f.toBlock, 16) - parseInt(f.fromBlock, 16)
    if (!(span >= 0 && span <= MAX_PRICE_SPAN)) return `price window: at most ${MAX_PRICE_SPAN} blocks`
  } else if (!cfg.vaults.has(f.address.toLowerCase())) {
    return 'address: not a vault contract for this event'
  }
  for (const t of f.topics) {
    if (!(ok(t) || (Array.isArray(t) && t.length <= 8 && t.every(ok)))) return 'topics: 32-byte hex'
  }
  const id = body.id
  if (!(id === undefined || typeof id === 'number' || (typeof id === 'string' && id.length <= 36))) return 'id'
  return null
}

/** The upstream request rebuilt from the validated fields only — nothing the
 *  client sent beyond them travels upstream. */
// ── the box's own index of vault events (2026-09-11) ──────────────────────
// Every provider we can reach caps eth_getLogs far below the dashboard's
// from-deploy-block scans (Dwellir capped at 500 blocks; Alchemy 10, QuickNode 5). So the
// box keeps the vault-event logs itself (scripts/log_index.py) and publishes
// them to Vercel Blob; vault-event queries are answered from that file here,
// and only the price-window events still travel upstream. The file is public
// chain data. A copy is served for up to INDEX_HARD_S (a day) — re-fetched once when it is past
// 30 min, kept when a fetch fails or a new copy is malformed; with no usable copy at all -> the upstream, which
// has not existed since 2026-10-03, so such a query answers 503 (as every price window does).
const INDEX_BASE = process.env.LOGS_INDEX_BASE || 'https://byeqiotui2qlazma.public.blob.vercel-storage.com/'
const INDEX_TTL_MS = 60_000
// An index file is complete up to its `head`, which beats the upstream's empty
// answer (500-block cap) for as long as the file is plausibly ours: a day. The
// head travels in x-ibex-index-head so the client can say "history as of block N"
// (gate 2, 2026-09-17; the old 30-min rule dropped to the upstream, i.e. to nothing).
const INDEX_HARD_S = 86_400
/** One indexed log entry as the relay needs it; anything else is dropped at load
 *  so a malformed entry cannot 500 every index-served query (gate 2 L2). */
export function validIndexLog(l) {
  return !!l && typeof l === 'object' && typeof l.address === 'string' && /^0x[0-9a-fA-F]{40}$/.test(l.address)
    && Array.isArray(l.topics) && l.topics.every((t) => typeof t === 'string')
    && typeof l.blockNumber === 'string' && /^0x[0-9a-fA-F]+$/.test(l.blockNumber)
}
const indexCache = new Map()   // kind -> { at, etag, file, p: Promise<file | null> }
/** The published index for one contract set: { generated, head, contracts, logs }
 *  or null. Re-fetched at most once a minute per instance, conditionally (an
 *  unchanged file costs a 304, not the multi-MB body); a failed fetch is not
 *  cached, so the next request retries (review 2026-09-11). */
function usable(file) {
  return file && Date.now() / 1000 - file.generated <= INDEX_HARD_S ? file : null
}
/** The name a chain's index file has in the Blob store: the chain's prefix IN FRONT, as the box writes it
 *  (blob_path in up_keeper/chains.py: prefix + "logs_v2.json"). */
export function indexName(kind, cfg = RELAY[RELAY_CHAIN]) {
  return `${cfg.indexPrefix}logs_${kind}.json`
}
async function indexFile(kindOf, cfg = RELAY[RELAY_CHAIN]) {
  // a chain's file has its own name and its own place in the cache: one chain's index never answers for another
  const name = indexName(kindOf, cfg), kind = name
  const hit = indexCache.get(kind)
  if (hit && Date.now() - hit.at < INDEX_TTL_MS) return hit.p
  const prev = hit?.file || null, etag = hit?.etag || null
  const p = (async () => {
    try {
      const r = await fetch(`${INDEX_BASE}${name}?t=${Math.floor(Date.now() / INDEX_TTL_MS)}`,
        { signal: AbortSignal.timeout(4_000), headers: etag ? { 'if-none-match': etag } : {} })
      let file = prev
      if (r.status !== 304) {
        if (!r.ok) throw new Error(String(r.status))
        const j = await r.json()
        if (!j || !Array.isArray(j.logs) || typeof j.generated !== 'number' || !Array.isArray(j.contracts)) throw new Error('shape')
        let fresh = j, freshEtag = r.headers.get('etag')
        // the Blob CDN ignores the query string and, after an idle spell, answers the
        // first request with a copy well past its max-age while it revalidates; a second
        // request gets the new file (measured 2026-09-16: 36 min stale on the first). So an
        // old-looking file is fetched once more before it is trusted (sixth pass 2026-09-17).
        if (Date.now() / 1000 - j.generated > 1800) {
          try {
            const r2 = await fetch(`${INDEX_BASE}${name}`, { signal: AbortSignal.timeout(4_000), cache: 'no-store' })
            if (r2.ok) {
              const j2 = await r2.json()
              if (j2 && Array.isArray(j2.logs) && typeof j2.generated === 'number' && Array.isArray(j2.contracts) && j2.generated > j.generated) { fresh = j2; freshEtag = r2.headers.get('etag') }
            }
          } catch { /* keep the first copy */ }
        }
        file = { ...fresh, logs: fresh.logs.filter(validIndexLog), contracts: fresh.contracts.filter((c) => typeof c === 'string').map((c) => c.toLowerCase()) }
        indexCache.set(kind, { at: Date.now(), etag: freshEtag, file, p: Promise.resolve(file) })
      }
      return usable(file)
    } catch {
      // a transient Blob failure keeps the copy in memory (gate 2 L1); the next
      // request retries the fetch
      if (usable(prev)) { indexCache.set(kind, { at: Date.now(), etag, file: prev, p: Promise.resolve(prev) }); return prev }
      indexCache.delete(kind)
      return null
    }
  })()
  indexCache.set(kind, { at: Date.now(), etag, file: prev, p })
  return p
}

/** The validated filter applied to indexed logs: exact address, positional
 *  topics (null = any, array = any of), inclusive block range. */
export function filterIndexed(logs, f) {
  const addr = f.address.toLowerCase()
  const from = f.fromBlock === 'latest' ? Infinity : parseInt(f.fromBlock, 16)
  const to = f.toBlock === undefined || f.toBlock === 'latest' ? Infinity : parseInt(f.toBlock, 16)
  const want = f.topics.map((t) => t === null ? null : Array.isArray(t) ? t.map((x) => x.toLowerCase()) : t.toLowerCase())
  return logs.filter((l) => {
    if (l.address !== addr) return false
    const bn = parseInt(l.blockNumber, 16)
    if (bn < from || bn > to) return false
    for (let i = 0; i < want.length; i++) {
      const w = want[i]
      if (w === null) continue
      const have = (l.topics[i] || '').toLowerCase()
      if (Array.isArray(w) ? !w.includes(have) : have !== w) return false
    }
    return true
  })
}

export function upstreamBody(body) {
  const f = body.params[0]
  const filter = { address: f.address, topics: f.topics }
  if (f.fromBlock !== undefined) filter.fromBlock = f.fromBlock
  if (f.toBlock !== undefined) filter.toBlock = f.toBlock
  return { jsonrpc: '2.0', id: body.id ?? 1, method: 'eth_getLogs', params: [filter] }
}

/** Where the validated query goes: LOGS_RPC_URL when set (must be https);
 *  null when it is not configured. */
/** The request path without query, for the alias guard. */
export function pathOf(url) {
  try { return new URL(String(url || ''), 'http://x').pathname } catch { return '' }
}

export function upstream(env, cfg = RELAY[RELAY_CHAIN]) {
  const u = String(env[cfg.upstreamEnv] || '').trim()
  return u && u.startsWith('https://') ? { url: u, headers: {} } : null
}

export default async function handler(req, res) {
  // Vercel also routes the function at /api/rpc/ and /api/rpc.js; the edge rate
  // limit matches the path exactly, so the aliases refuse here and the limit
  // cannot be walked around by spelling (gate 2 H1, 2026-09-17)
  if (pathOf(req.url) !== '/api/rpc') return res.status(404).json({ error: 'not found' })
  // One chain's relay: its vault set and its index are that chain's. A request that names another chain is refused
  // before anything is read, so another chain's page is never answered with this chain's history or index head.
  // No chain named = this one, as the site has always asked.
  const chain = relayChainOf(req.url)
  if (chain === null) return res.status(400).json({ error: `this relay serves chain ${Object.keys(RELAY).join(', ')}` })
  const cfg = RELAY[chain]
  // GET ?status: how far the served history runs, so the client can say "as of
  // block N" when the index is behind instead of showing a short history as
  // complete (sixth pass 2026-09-17, M3). Public chain metadata, cheap: the
  // cached files only.
  if (req.method === 'GET' && new URL(String(req.url || ''), 'http://x').searchParams.has('status')) {
    const v2 = await indexFile('v2', cfg)
    res.setHeader('cache-control', 'no-store')
    return res.status(200).json({
      v2: v2 ? { head: v2.head ?? null, generated: v2.generated } : null,
    })
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).json({ error: 'POST only' })
  }
  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown'
  if (throttled(ip)) return res.status(429).json({ error: 'slow down' })
  if (+(req.headers['content-length'] || 0) > MAX_BODY) return res.status(413).json({ error: 'too large' })
  const body = req.body
  const bad = validLogsRequest(body, cfg)
  if (bad) return res.status(400).json({ error: bad })
  const f = body.params[0]
  if (!PRICE_TOPICS.has(f.topics[0].toLowerCase())) {
    const idx = await indexFile('v2', cfg)
    // only for contracts the file names: a contract in the allowlist but not yet
    // indexed must go upstream, not get an empty answer (review 2026-09-11)
    if (idx && idx.contracts.includes(f.address.toLowerCase())) {
      res.setHeader('cache-control', 'no-store')
      res.setHeader('x-ibex-source', 'index')
      res.setHeader('x-ibex-index-head', String(idx.head ?? ''))
      return res.status(200).json({ jsonrpc: '2.0', id: body.id ?? 1, result: filterIndexed(idx.logs, f) })
    }
  }
  // the index answers first (above), so "not configured" only refuses what would
  // have gone upstream: price windows and contracts the index does not carry yet
  const up = upstream(process.env, cfg)
  if (!up) return res.status(503).json({ error: 'relay not configured' })
  // a thrown fetch (DNS, reset, the redirect:'error' path) or a hung socket
  // becomes the same JSON-RPC error the client already handles, instead of a
  // platform 500 or a function held open for minutes (audit 2026-09-07)
  let r, text
  try {
    r = await fetch(up.url, {
      method: 'POST',
      redirect: 'error',   // never carry the key across a redirect
      headers: { 'content-type': 'application/json', ...up.headers },
      body: JSON.stringify(upstreamBody(body)),
      signal: AbortSignal.timeout(15_000),
    })
    text = await r.text()
  } catch {
    return res.status(200).json({ jsonrpc: '2.0', id: body.id ?? 1,
      error: { code: -32000, message: 'relay upstream unreachable' } })
  }
  // upstream HTTP failures (403 key, 5xx) become a JSON-RPC error the client
  // can read; a JSON-RPC error from the node passes through untouched — also
  // when it rides on a 4xx status, as Alchemy's do (a range or size refusal
  // is the message the client needs, not "upstream 400"; 2026-09-11)
  if (!r.ok) {
    let j = null
    try { j = JSON.parse(text) } catch { /* not JSON: fall through */ }
    if (j && j.jsonrpc === '2.0' && j.error && typeof j.error.message === 'string') {
      return res.status(200).json({ jsonrpc: '2.0', id: body.id ?? 1,
        error: { code: Number(j.error.code) || -32000, message: String(j.error.message).slice(0, 300) } })
    }
    return res.status(200).json({ jsonrpc: '2.0', id: body.id ?? 1,
      error: { code: -32000, message: `relay upstream ${r.status}` } })
  }
  res.setHeader('content-type', 'application/json')
  res.setHeader('cache-control', 'no-store')
  return res.status(200).send(text)
}
