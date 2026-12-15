// Which way round a pool reads (docs/design_agent_expert.md, section 1). The vault speaks in ticks: token1 per
// token0. People and the site speak in the SHOWN price: the base token priced in the quote token, where the
// quote is USDG, else WETH, else token1, by ADDRESS. In most pools of the list the quote is token0, and there
// "below" is a HIGHER tick. Neither the vault nor a simulation catches a mistake here, so every side of a stop
// or an order goes through this file. crosscheck.mjs holds it to the site's own rule for every pool.
import { TOKENS } from './pools.js'
import { MIN_TICK, MAX_TICK } from './ticks.js'

const low = (a) => a.toLowerCase()
const bySymbol = (s) => { const hit = Object.keys(TOKENS).filter((a) => TOKENS[a].symbol === s); if (hit.length !== 1) throw new Error(`the list must hold exactly one ${s}`); return low(hit[0]) }
const rank = (a) => (low(a) === bySymbol('USDG') ? 2 : low(a) === bySymbol('WETH') ? 1 : 0)

/** Is the pool's quote token its token0? */
export const quoteIs0 = (pool) => rank(pool.token0) > rank(pool.token1)
/** {base, quote}: the pool's two token addresses by role. */
export const roles = (pool) => (quoteIs0(pool) ? { base: pool.token1, quote: pool.token0 } : { base: pool.token0, quote: pool.token1 })
/** Is the shown price at `a` below the shown price at `b`? Both ticks. */
export const shownBelow = (pool, a, b) => (quoteIs0(pool) ? a > b : a < b)
/** Is `tick` outside the range and below it in the shown price? As the vault bounds it: an edge is inside. */
export const belowRange = (pool, tick, tickLower, tickUpper) => (quoteIs0(pool) ? tick > tickUpper : tick < tickLower)

/** A number as plain decimal digits, ten of them significant, never in exponent form. */
export function decimal(x) {
  if (!(x > 0) || !Number.isFinite(x)) throw new Error('not a price')
  const e = Math.floor(Math.log10(x))
  return e >= 9 ? BigInt(Math.round(x)).toString() : x.toFixed(Math.min(100, 9 - e)).replace(/\.?0+$/, '')
}
/** The price at a tick in whole tokens, the shown way and the other way: {quotePerBase, basePerQuote}. */
export function pricesAt(pool, tick) {
  if (!Number.isInteger(tick) || tick < MIN_TICK || tick > MAX_TICK) throw new Error('tick out of range')
  const raw = Math.pow(1.0001, tick) * Math.pow(10, TOKENS[pool.token0].decimals - TOKENS[pool.token1].decimals)
  const shown = quoteIs0(pool) ? 1 / raw : raw
  return { quotePerBase: decimal(shown), basePerQuote: decimal(1 / shown) }
}
/** How far the shown price falls from `from` to `to`, in percent with two decimals; negative when it rises. */
export function fallPercent(pool, from, to) {
  const d = quoteIs0(pool) ? to - from : from - to
  return Math.round((1 - Math.pow(1.0001, -d)) * 10_000) / 100
}
