// One per-IP rate limiter for the api/ functions (ultrareview 2026-10-04: rpc.js and
// suggest.js each carried their own copy, and suggest's map was never pruned). Best
// effort and per instance — instances are ephemeral, so this is a speed bump; the
// validation in each handler does the real work. `globalPerWindow` adds a budget for
// the whole instance, so cost scales with instance count and not with the number of
// IPs an abuser can bring.
export function makeThrottle({ perWindow, globalPerWindow = Infinity, windowMs = 60_000, maxKeys = 5000 }) {
  const seen = new Map()
  let globalHits = []
  return function throttled(ip) {
    const now = Date.now()
    // drop idle IPs so the map does not grow for the life of the instance
    if (seen.size > maxKeys) for (const [k, v] of seen) if (!v.length || now - v[v.length - 1] > windowMs) seen.delete(k)
    const hits = (seen.get(ip) || []).filter((t) => now - t < windowMs)
    hits.push(now)
    seen.set(ip, hits)
    globalHits = globalHits.filter((t) => now - t < windowMs)
    globalHits.push(now)
    return hits.length > perWindow || globalHits.length > globalPerWindow
  }
}
