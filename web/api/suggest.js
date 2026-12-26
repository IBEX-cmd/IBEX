// Vercel serverless relay for the "suggest a pool" form (#/suggest).
// Each valid suggestion is stored as one small JSON object in the PRIVATE
// Blob store `ibex-suggestions` under suggestions/<utc-timestamp>-<pool>.json.
// Nothing is sent to Telegram (2026-09-03): every message that lands in a
// chat the operator's assistant reads costs real money, so suggestions are
// pulled. The store is private because a suggestion carries the sender's
// Telegram handle (2026-09-04): only the store's token can list or read it.
//   read:  cd web && vercel env pull .env.local --environment production
//          vercel blob list --prefix suggestions/ --rw-token "$SUGGEST_READ_WRITE_TOKEN"
//          vercel blob get <pathname> --rw-token "$SUGGEST_READ_WRITE_TOKEN"
//
// Env (Vercel project settings): SUGGEST_READ_WRITE_TOKEN (required — the
// private store's token; BLOB_READ_WRITE_TOKEN is the PUBLIC data store used
// for band recommendations and must not be used here).

import { makeThrottle } from '../lib/throttle.js'

const ADDR = /^0x[0-9a-fA-F]{40}$/
const POOL_ID = /^0x[0-9a-fA-F]{64}$/
const TG_HANDLE = /^@?[A-Za-z0-9_]{5,32}$/   // Telegram usernames: 5-32 [A-Za-z0-9_]
const NOTE_MAX = 280

// best-effort per-instance throttle (lib/throttle.js, shared with rpc.js); the
// honeypot + validation do the real work
const throttled = makeThrottle({ perWindow: 5 })
export const maxDuration = 10   // Vercel: a hung Blob write must not hold the function

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).json({ error: 'POST only' })
  }
  const token = process.env.SUGGEST_READ_WRITE_TOKEN
  if (!token) return res.status(503).json({ error: 'relay not configured' })

  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown'
  if (throttled(ip)) return res.status(429).json({ error: 'slow down' })

  const body = typeof req.body === 'object' && req.body ? req.body : {}
  const tokenCa = String(body.token || '').trim()
  const poolCa = String(body.pool || '').trim()
  const note = String(body.note || '').trim().slice(0, NOTE_MAX)
  const tgRaw = String(body.tg || '').trim()
  if (body.website) return res.status(200).json({ ok: true })   // honeypot: pretend success
  // a page of another chain than the landing one says which chain the suggestion is for: a short plain name
  const chain = body.chain === undefined ? null : body.chain
  if (chain !== null && (typeof chain !== 'string' || !/^[A-Za-z][A-Za-z ]{1,19}$/.test(chain))) return res.status(400).json({ error: 'not a chain name' })
  // the pool: an address, or a Uniswap V4 pool id (32 bytes)
  if (!ADDR.test(tokenCa) || !(ADDR.test(poolCa) || POOL_ID.test(poolCa))) {
    return res.status(400).json({ error: 'token must be a 0x address, pool a 0x address or a Uniswap V4 pool id' })
  }
  if (!TG_HANDLE.test(tgRaw)) {
    return res.status(400).json({ error: 'a Telegram handle is required (5-32 letters, digits or underscores)' })
  }
  const tg = '@' + tgRaw.replace(/^@/, '')

  const ts = new Date().toISOString().replace(/[:.]/g, '-')
  const pathname = `suggestions/${ts}-${poolCa.toLowerCase()}.json`
  let r
  try {
    r = await fetch(`https://blob.vercel-storage.com/${pathname}`, {
      method: 'PUT',
      signal: AbortSignal.timeout(6_000),   // a hung store answered nothing before; the user gets a 502 and can retry
      headers: {
        authorization: `Bearer ${token}`,
        'x-api-version': '7',
        'x-vercel-blob-access': 'private',   // the store refuses public-access writes
        'x-content-type': 'application/json',
        'x-add-random-suffix': '0',
        'x-allow-overwrite': '0',
      },
      body: JSON.stringify({ at: new Date().toISOString(), token: tokenCa, pool: poolCa, tg, note, ...(chain === null ? {} : { chain }) }),
    })
  } catch {
    return res.status(502).json({ error: 'could not store the suggestion' })
  }
  if (!r.ok) return res.status(502).json({ error: 'could not store the suggestion' })
  return res.status(200).json({ ok: true })
}
