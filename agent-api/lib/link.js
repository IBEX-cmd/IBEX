// The link an agent hands to its user (docs/design_agent_links.md, section 5): ibex.farm's own deposit form for
// one pool, with the band, the delay and the amounts typed in. Built from validated fields only; it reads
// nothing, holds no state and builds no transaction. The site's reader of the same format is
// web/src/agentlink.ts (parseDepositLink): the limits below are the same ones, and a link this file builds
// must be one that reader accepts.
import { POOLS, TOKENS } from './pools.js'
import { CHAIN_ID } from './addresses.js'

export const LINK_SITE = 'https://ibex.farm/'
const MAX_WIDTH_BPS = 24_000, MAX_DELAY_S = 7 * 86_400, MAX_AMOUNT_CHARS = 30
const BY_ID = new Map(POOLS.map((p) => [p.poolId.toLowerCase(), p]))
const refuse = (status, error) => ({ status, body: { error, chainId: CHAIN_ID } })

/** base units as a visitor types the amount: digits, a dot only when a fraction is left, no trailing zeros */
export function typed(amount, decimals) {
  const s = amount.toString().padStart(decimals + 1, '0')
  const whole = s.slice(0, s.length - decimals), frac = s.slice(s.length - decimals).replace(/0+$/, '')
  return frac ? `${whole}.${frac}` : whole
}

/** `req`: poolId, amount0, amount1 (base units), widthBps, delaySeconds, as the deposit build takes them. */
export function linkAnswer(req) {
  const pool = BY_ID.get(req.poolId.toLowerCase())
  if (!pool) return refuse(422, 'the pool is not in this API\'s list')
  const amount0 = BigInt(req.amount0), amount1 = BigInt(req.amount1)
  const widthBps = Number(req.widthBps), delaySeconds = Number(req.delaySeconds)
  if (amount0 === 0n && amount1 === 0n) return refuse(422, 'both amounts are 0')
  if (!(widthBps >= 1 && widthBps <= MAX_WIDTH_BPS)) return refuse(422, 'widthBps must be from 1 to 24000')
  if (!(delaySeconds >= 0 && delaySeconds <= MAX_DELAY_S)) return refuse(422, 'delaySeconds must be from 0 to 604800')
  const parts = [`w=${widthBps}`, `d=${delaySeconds}`]
  for (const [key, amount, token] of [['a0', amount0, pool.token0], ['a1', amount1, pool.token1]]) {
    if (amount === 0n) continue
    const text = typed(amount, TOKENS[token].decimals)
    if (text.length > MAX_AMOUNT_CHARS) return refuse(422, 'an amount is too long for a link')
    parts.push(`${key}=${text}`)
  }
  return { status: 200, body: { chainId: CHAIN_ID, link: `${LINK_SITE}#/app/${pool.poolId.toLowerCase()}/deposit?${parts.join('&')}` } }
}
