// Same-origin relay for the dashboard's LOG queries (2026-09-06).
//
// Why it exists: the browser reads position history with eth_getLogs (deposit
// lineage, gas charges, "price at the deposit block"). publicnode refuses every
// eth_getLogs on Robinhood Chain (403, "archive requests require a personal
// token"), and the official RPC rate-limits eth_getLogs per IP so tightly that
// a handful of sequential queries already draws 429s — whose responses carry a
// duplicate CORS header the browser cannot read. So a page load's real-PnL
// trace failed at random. Dwellir serves them all, but its key cannot ship in
// a public bundle; this function holds it server-side.
//
// Scope, deliberately narrow: POST, one JSON-RPC request, eth_getLogs only,
// one address, forwarded verbatim; Dwellir's JSON comes back as-is (errors
// included) so viem treats the relay like any RPC. Per-instance throttle as a
// speed bump. Not configured (no key) -> 503, and the client's fallback
// transport moves on to the public RPCs.
//
// Env (Vercel project settings): DWELLIR_API_KEY — a key of its own
// ("vercel-proxy"), NOT the box's IP-whitelisted one: function egress IPs are
// not stable. Revocable in the Dwellir dashboard on its own.
const DWELLIR = 'https://api-robinhood-mainnet-archive.n.dwellir.com/'
const ADDR = /^0x[0-9a-fA-F]{40}$/
const HEX = /^0x[0-9a-fA-F]{1,16}$/
const seen = new Map()
const WINDOW_MS = 60_000, PER_WINDOW = 120   // a dashboard load is ~10-20 queries
function throttled(ip) {
  const now = Date.now()
  const hits = (seen.get(ip) || []).filter((t) => now - t < WINDOW_MS)
  hits.push(now)
  seen.set(ip, hits)
  return hits.length > PER_WINDOW
}

export function validLogsRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'one request at a time'
  if (body.jsonrpc !== '2.0' || body.method !== 'eth_getLogs') return 'eth_getLogs only'
  const f = Array.isArray(body.params) && body.params.length === 1 ? body.params[0] : null
  if (!f || typeof f !== 'object') return 'one filter object'
  if (typeof f.address !== 'string' || !ADDR.test(f.address)) return 'one address'
  for (const k of ['fromBlock', 'toBlock']) {
    const v = f[k]
    if (v !== undefined && v !== 'latest' && !(typeof v === 'string' && HEX.test(v))) return `${k}: hex or latest`
  }
  if (f.blockHash !== undefined) return 'no blockHash'
  // every dashboard query names its event: an unfiltered scan of a busy pool
  // is the expensive request an abuser would reach for, so it is refused
  if (!Array.isArray(f.topics) || f.topics.length < 1 || f.topics.length > 4) return 'topics: 1 to 4'
  const ok = (x) => x === null || (typeof x === 'string' && /^0x[0-9a-fA-F]{64}$/.test(x))
  if (!ok(f.topics[0]) || f.topics[0] === null) return 'topics[0]: the event signature'
  for (const t of f.topics) {
    if (!(ok(t) || (Array.isArray(t) && t.length <= 8 && t.every(ok)))) return 'topics: 32-byte hex'
  }
  const id = body.id
  if (!(id === undefined || typeof id === 'number' || (typeof id === 'string' && id.length <= 36))) return 'id'
  return null
}

/** The upstream request rebuilt from the validated fields only — nothing the
 *  client sent beyond them travels to Dwellir. */
export function upstreamBody(body) {
  const f = body.params[0]
  const filter = { address: f.address, topics: f.topics }
  if (f.fromBlock !== undefined) filter.fromBlock = f.fromBlock
  if (f.toBlock !== undefined) filter.toBlock = f.toBlock
  return { jsonrpc: '2.0', id: body.id ?? 1, method: 'eth_getLogs', params: [filter] }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).json({ error: 'POST only' })
  }
  const key = process.env.DWELLIR_API_KEY
  if (!key) return res.status(503).json({ error: 'relay not configured' })
  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown'
  if (throttled(ip)) return res.status(429).json({ error: 'slow down' })
  const body = req.body
  const bad = validLogsRequest(body)
  if (bad) return res.status(400).json({ error: bad })
  const r = await fetch(DWELLIR, {
    method: 'POST',
    redirect: 'error',   // never carry the key across a redirect
    headers: { 'content-type': 'application/json', 'x-api-key': key },
    body: JSON.stringify(upstreamBody(body)),
  })
  const text = await r.text()
  // upstream HTTP failures (403 key, 5xx) become a JSON-RPC error the client
  // can read; a JSON-RPC error from the node passes through untouched
  if (!r.ok) {
    return res.status(200).json({ jsonrpc: '2.0', id: body.id ?? 1,
      error: { code: -32000, message: `relay upstream ${r.status}` } })
  }
  res.setHeader('content-type', 'application/json')
  res.setHeader('cache-control', 'no-store')
  return res.status(200).send(text)
}
