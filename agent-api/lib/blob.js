// The box's three published files (docs/design_agent_api.md, sections 3 and 6): the band recommendations, the
// positions' money rows and the parked list. Public files on Vercel Blob, the same the site reads. Cached in
// the function for a minute, so the API adds little to the store's traffic. A file that cannot be fetched, is
// too large or is not the JSON object expected is "unread": never an empty list.
const BASE = 'https://byeqiotui2qlazma.public.blob.vercel-storage.com/'
export const FILES = {
  recommendations: 'band_recommendations.json',
  positions: 'closed_positions.json',
  parked: 'parked.json',
}
export const KEEP_MS = 60_000
// a failed read is kept this long: while the store is down each request must not ask it again (Auditor)
export const FAIL_KEEP_MS = 2_000
export const TIMEOUT_MS = 4000
export const MAX_BYTES = 4_000_000
const cache = new Map()   // per function instance: key -> {at, ms, promise}

async function fetchFile(key, { fetch, timeoutMs }) {
  try {
    const res = await fetch(BASE + FILES[key], {
      headers: { accept: 'application/json', 'user-agent': 'ibex-agent-api/1' },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    })
    if (!res.ok) return { status: 'unread', reason: `http ${res.status}` }
    const text = await res.text()
    if (text.length > MAX_BYTES) return { status: 'unread', reason: 'too large' }
    const data = JSON.parse(text)
    if (!data || typeof data !== 'object' || Array.isArray(data) || !Number.isInteger(data.generated) || data.generated <= 0)
      return { status: 'unread', reason: 'not the file expected' }
    return { status: 'ok', data, generated: data.generated }
  } catch (e) {
    return { status: 'unread', reason: e && e.name === 'TimeoutError' ? 'timeout' : 'failed' }
  }
}

/** {status: 'ok', data, generated} (generated = the box's own time on the file, seconds), or {status: 'unread',
 *  reason}. A good answer is kept for a minute, a failed one for two seconds. */
export async function readFile(key, { fetch = globalThis.fetch, now = Date.now, timeoutMs = TIMEOUT_MS } = {}) {
  if (!Object.hasOwn(FILES, key)) throw new Error('no such file')
  const hit = cache.get(key)
  if (hit && now() - hit.at < hit.ms) return hit.promise
  const promise = fetchFile(key, { fetch, timeoutMs })
  const entry = { at: now(), ms: KEEP_MS, promise }
  cache.set(key, entry)
  const out = await promise
  if (out.status !== 'ok') { entry.at = now(); entry.ms = FAIL_KEEP_MS }
  return out
}

/** For the tests only. */
export const _forget = () => cache.clear()
