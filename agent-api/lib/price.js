// A token's value in USDG, from the list's own pools at the read's own block: straight through a pool with
// USDG, else through WETH. It serves ONE purpose, the floor of 25 dollars on a new position (design section 5,
// rule 4): a pool's spot price can be pushed for a block, so nothing here is a valuation and none is served
// as one. A token with no such route has no price, and a deposit of it is refused.
import { POOLS, TOKENS } from './pools.js'
import { wordAt } from './abi.js'

const low = (a) => a.toLowerCase()
const bySymbol = (s) => { const hit = Object.keys(TOKENS).filter((a) => TOKENS[a].symbol === s); if (hit.length !== 1) throw new Error(`the list must hold exactly one ${s}`); return low(hit[0]) }
export const USDG = bySymbol('USDG'), WETH = bySymbol('WETH')
export const USDG_UNIT = 10n ** BigInt(TOKENS[Object.keys(TOKENS).find((a) => low(a) === USDG)].decimals)
export const SLOT0 = '0x3850c7bd', LIQUIDITY = '0x1a686502'
const pairs = (a, b) => POOLS.filter((p) => { const x = low(p.token0), y = low(p.token1); return (x === a && y === b) || (x === b && y === a) })

/** The pools a token's value is read through, in hops: [] for USDG itself, [pools with USDG], or
 *  [pools with WETH, pools of WETH with USDG]; null when the list holds no route. */
export function routeOf(token) {
  const t = low(token)
  if (t === USDG) return []
  const direct = pairs(t, USDG)
  if (direct.length) return [direct]
  const viaWeth = pairs(t, WETH), wethUsdg = pairs(WETH, USDG)
  return viaWeth.length && wethUsdg.length ? [viaWeth, wethUsdg] : null
}

/** The calls that read a route: each pool's slot0 and liquidity. */
export const routeCalls = (route) => route.flat().flatMap((p) => [{ to: p.pool, data: SLOT0 }, { to: p.pool, data: LIQUIDITY }])

/** `amount` of `token` in USDG's smallest unit, through the deepest pool of each hop (same pair, so the
 *  pools' liquidity figures compare). `results` are the answers to routeCalls(route), in order. THROWS when
 *  any pool of the route could not be read: a price is never made from part of a route. */
export function usdgValue(token, amount, route, results) {
  let at = low(token), value = BigInt(amount), k = 0
  for (const hop of route) {
    let best = null
    for (const p of hop) {
      const s = results[k++], l = results[k++]
      if (!s || !s.success || !l || !l.success || l.data.length !== 66) throw new Error('unread')
      const sqrt = wordAt(s.data, 0), liq = wordAt(l.data, 0)
      if (sqrt === 0n || sqrt >> 160n || liq >> 128n) throw new Error('unread')
      if (!best || liq > best.liq) best = { p, sqrt, liq }
    }
    if (best.liq === 0n) throw new Error('unread')
    const q = best.sqrt * best.sqrt
    if (low(best.p.token0) === at) { value = (value * q) >> 192n; at = low(best.p.token1) } else { value = (value << 192n) / q; at = low(best.p.token0) }
  }
  if (at !== USDG) throw new Error('unread')
  return value
}
