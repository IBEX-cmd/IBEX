// The shell every GET endpoint of the agent API shares (docs/design_agent_api.md, section 6): JSON only, with
// nosniff; no cookie set or read; nothing of the request in the response; any method but GET refused.
// `answer` builds the body; `keepMs(body)` says for how long that body serves the other callers of this
// instance. EVERY body is kept for some time, a failed read too (shorter): while the RPCs refuse, each request
// must not start a new read against them (Checker, 2026-12-13).
/** One answer kept for every caller of this instance: the text of `answer()`, for `keepMs(body)`; callers that
 *  arrive while one read is under way share it. getHandler's own state, and the MCP function's
 *  (lib/mcp.js keeps by the same rule, with no second copy of it). */
export function keptText({ answer, keepMs, now = Date.now }) {
  let last = null
  let running = null
  return async function text() {
    if (last && now() - last.at < last.ms) return last.text
    running ??= answer()
      .then((body) => { const text = JSON.stringify(body); last = { at: now(), ms: keepMs(body), text }; return text })
      .finally(() => { running = null })
    return running
  }
}
export function getHandler({ answer, keepMs, now = Date.now }) {
  const text = keptText({ answer, keepMs, now })
  return async function handler(req, res) {
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cache-Control', 'no-store')
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET')
      res.statusCode = 405
      return res.end('{"error":"GET only"}')
    }
    try {
      const body = await text()
      res.statusCode = 200
      return res.end(body)
    } catch {
      // never the error's own text: it could carry an upstream's words
      res.statusCode = 500
      return res.end('{"error":"the answer could not be built"}')
    }
  }
}

export const isWalletAddress = (v) => typeof v === 'string' && /^0x[0-9a-fA-F]{40}$/.test(v)
/** The text of `answer(address)`, kept per address as addressHandler has always kept it. */
export function keptByAddress({ answer, keepMs, now = Date.now }) {
  const kept = new Map()      // address -> {at, ms, text}
  const running = new Map()   // address -> promise of the text
  return async function text(address) {
    const key = address.toLowerCase()
    const hit = kept.get(key)
    if (hit && now() - hit.at < hit.ms) return hit.text
    if (!running.has(key)) {
      running.set(key, answer(address)
        .then((body) => {
          const text = JSON.stringify(body)
          for (const [k, v] of kept) if (now() - v.at >= v.ms) kept.delete(k)
          if (kept.size >= 500) kept.delete(kept.keys().next().value)
          kept.set(key, { at: now(), ms: keepMs(body), text })
          return text
        })
        .finally(() => running.delete(key)))
    }
    return running.get(key)
  }
}
/** The shell of a POST endpoint whose body is one JSON object with one field, "address": a wallet's reads. An
 *  address in the body stays out of URLs, and so out of access logs (privacy rule). The body is read whole
 *  only up to 512 bytes. `answer(address)` builds the reply; `keepMs(body)` says for how long it serves the
 *  next callers asking for the SAME address on this instance (a failed read too, as in getHandler), and
 *  callers at once for one address share one read. At most 500 addresses are remembered. What bounds reads
 *  for many different addresses is the project's per-IP rate limit, not this. */
export function addressHandler({ answer, keepMs, now = Date.now }) {
  const text = keptByAddress({ answer, keepMs, now })
  return async function handler(req, res) {
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cache-Control', 'no-store')
    const refuse = (code, text) => { res.statusCode = code; return res.end(JSON.stringify({ error: text })) }
    if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return refuse(405, 'POST only') }
    let body
    try { body = await readBody(req) } catch { return refuse(400, 'the body must be JSON of at most 512 bytes: {"address": "0x…"}') }
    const address = body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length === 1 ? body.address : undefined
    if (!isWalletAddress(address)) return refuse(400, 'the body must be {"address": "0x…"}: 0x and 40 hex characters, and no other field')
    try {
      const out = await text(address)
      res.statusCode = 200
      return res.end(out)
    } catch {
      return refuse(500, 'the answer could not be built')
    }
  }
}

/** The shell of a build endpoint: POST, a JSON object of at most 512 bytes whose fields are EXACTLY the ones
 *  named in `fields`, each of one fixed type: 'address' (0x and 40 hex), 'uint' (a whole number as decimal
 *  digits or a JSON integer), 'int' (the same, and it may be negative), 'bool', 'poolId' and 'hash' (0x and 64 hex). An unknown or missing field refuses the whole
 *  request (400). No field holds free hex. `answer(values)` gives {status, body}. Callers at once with one
 *  body share one build, and a built answer of ONE transaction is kept two seconds for the same body (Auditor,
 *  2026-12-13: a build is five requests to a public RPC). Never kept: a refusal, a top-up, an answer with
 *  approvals. Each of those tells the caller to send something and ask again, and the caller's own
 *  transaction can land inside two seconds and make the kept answer false. At most 500 are remembered. */
export const BUILD_KEEP_MS = 2_000
const FIELD = {
  // never the zero address: nobody sends from it, and it is what a closed position's owner reads as
  address: (v) => typeof v === 'string' && /^0x[0-9a-fA-F]{40}$/.test(v) && !/^0x0{40}$/.test(v),
  uint: (v) => (typeof v === 'string' && /^(0|[1-9][0-9]{0,77})$/.test(v) && BigInt(v) < 1n << 256n) || (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0),
  // a tick: a whole number, negative too, as decimal text or a JSON integer
  int: (v) => (typeof v === 'string' && /^(0|-?[1-9][0-9]{0,6})$/.test(v)) || (typeof v === 'number' && Number.isSafeInteger(v) && !Object.is(v, -0)),
  bool: (v) => typeof v === 'boolean',
  poolId: (v) => typeof v === 'string' && /^0x[0-9a-fA-F]{64}$/.test(v),
  hash: (v) => typeof v === 'string' && /^0x[0-9a-fA-F]{64}$/.test(v),
  side: (v) => v === 'sell' || v === 'buy',
  shape: (v) => v === 'curve' || v === 'bidAsk',
}
/** Does `body` hold EXACTLY the fields named in `fields`, each of its type? The build shell's own rule, and
 *  the MCP link tool's. `together` names fields that may be left out, all of them or none. */
export function fieldsOk(fields, body, together = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false
  const all = Object.keys(together).some((n) => Object.hasOwn(body, n)) ? { ...fields, ...together } : fields, names = Object.keys(all).sort()
  return Object.keys(body).sort().join() === names.join() && names.every((n) => FIELD[all[n]](body[n]))
}
export function buildHandler({ fields, together = {}, answer, now = Date.now, keep = true }) {
  const kept = new Map()      // the body's own values -> {at, status, text}
  const running = new Map()
  const extra = Object.keys(together).sort(), names = [...Object.keys(fields).sort(), ...extra]
  const shape = 'the body must be JSON of at most 512 bytes with exactly these fields: ' + Object.keys(fields).sort().map((n) => `${n} (${fields[n]})`).join(', ') + (extra.length ? '; and all or none of: ' + extra.map((n) => `${n} (${together[n]})`).join(', ') : '')
  return async function handler(req, res) {
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cache-Control', 'no-store')
    const send = (code, body) => { res.statusCode = code; return res.end(JSON.stringify(body)) }
    if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return send(405, { error: 'POST only' }) }
    let body
    try { body = await readBody(req) } catch { return send(400, { error: shape }) }
    if (!fieldsOk(fields, body, together)) return send(400, { error: shape })
    const key = names.map((n) => String(body[n]).toLowerCase()).join('|')
    try {
      const hit = kept.get(key)
      if (hit && now() - hit.at < BUILD_KEEP_MS) { res.statusCode = hit.status; return res.end(hit.text) }
      if (!running.has(key)) {
        running.set(key, Promise.resolve().then(() => answer(body))
          .then((out) => {
            const made = { at: now(), status: out.status, text: JSON.stringify(out.body) }
            for (const [k, v] of kept) if (now() - v.at >= BUILD_KEEP_MS) kept.delete(k)
            if (keep && out.status === 200 && Array.isArray(out.body.transactions) && out.body.transactions.length === 1 && out.body.transactions[0].value === '0') {
              if (kept.size >= 500) kept.delete(kept.keys().next().value)
              kept.set(key, made)
            }
            return made
          })
          .finally(() => running.delete(key)))
      }
      const made = await running.get(key)
      res.statusCode = made.status
      return res.end(made.text)
    } catch {
      return send(500, { error: 'the answer could not be built' })
    }
  }
}

const MAX_BODY = 512
/** The request's JSON body, read whole only up to `max` bytes (512 for every endpoint; the MCP function passes its own). */
export async function readBody(req, max = MAX_BODY) {
  // Vercel may have parsed the body already; reading that property can throw on bad JSON
  const given = req.body
  if (given !== undefined && given !== null) {
    if (Buffer.isBuffer(given)) { if (given.length > max) throw new Error('too large'); return JSON.parse(given.toString('utf8')) }
    if (typeof given === 'string') { if (given.length > max) throw new Error('too large'); return JSON.parse(given) }
    if (JSON.stringify(given).length > max) throw new Error('too large')
    return given
  }
  let size = 0
  const parts = []
  for await (const chunk of req) { size += chunk.length; if (size > max) throw new Error('too large'); parts.push(chunk) }
  return JSON.parse(Buffer.concat(parts).toString('utf8'))
}
