// Vercel serverless relay for the "suggest a pool" form (#/suggest).
// The Telegram bot token must never reach the browser bundle, so the page
// POSTs here and this function forwards to the operator's Telegram chat.
//
// Env (Vercel project settings): TELEGRAM_BOT_TOKEN (required),
// TG_CHAT_ID (optional, defaults to the operator's chat).

const CHAT_ID_DEFAULT = '-1004402558634'   // IBEX Ops channel (never the OpenClaw agent chat)
const ADDR = /^0x[0-9a-fA-F]{40}$/
const NOTE_MAX = 280
const EXPLORER = 'https://robinhoodchain.blockscout.com/address/'

// best-effort per-instance throttle; instances are ephemeral so this is a
// speed bump, not a guarantee — the honeypot + validation do the real work
const seen = new Map()
const WINDOW_MS = 60_000, PER_WINDOW = 5

function throttled(ip) {
  const now = Date.now()
  const hits = (seen.get(ip) || []).filter((t) => now - t < WINDOW_MS)
  hits.push(now)
  seen.set(ip, hits)
  return hits.length > PER_WINDOW
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).json({ error: 'POST only' })
  }
  const token = process.env.TELEGRAM_BOT_TOKEN
  if (!token) return res.status(503).json({ error: 'relay not configured' })

  const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown'
  if (throttled(ip)) return res.status(429).json({ error: 'slow down' })

  const body = typeof req.body === 'object' && req.body ? req.body : {}
  const tokenCa = String(body.token || '').trim()
  const poolCa = String(body.pool || '').trim()
  const note = String(body.note || '').trim().slice(0, NOTE_MAX)
  if (body.website) return res.status(200).json({ ok: true })   // honeypot: pretend success
  if (!ADDR.test(tokenCa) || !ADDR.test(poolCa)) {
    return res.status(400).json({ error: 'token and pool must be 0x addresses' })
  }

  const text = [
    'IBEX pool suggestion',
    `token: ${tokenCa}`,
    `  ${EXPLORER}${tokenCa}`,
    `pool:  ${poolCa}`,
    `  ${EXPLORER}${poolCa}`,
    note ? `note:  ${note}` : null,
  ].filter(Boolean).join('\n')

  const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      chat_id: process.env.TG_CHAT_ID || CHAT_ID_DEFAULT,
      text,
      disable_web_page_preview: true,
    }),
  })
  if (!r.ok) return res.status(502).json({ error: 'telegram rejected the message' })
  return res.status(200).json({ ok: true })
}
