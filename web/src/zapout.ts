/** The zap out (docs/design_zap_out.md): after a withdraw, sell ALL of what the position paid out in
 *  one token for the other, in the position's own up. or Uniswap V3 pool, through the IbexZap.
 *
 *  Pure arithmetic and log reading with no imports, so `node zapout.test.mjs` reads it directly
 *  (as zap2.ts). */

/** the pool's live price may sit this far from its own average (rule 2) */
export const ZAP_OUT_AVG_LIMIT_TICKS = 100
/** the most the sale may move the pool (rule 3) */
export const ZAP_OUT_MAX_IMPACT_BPS = 300
/** a community pool: the most its price may sit from the curated price (rule 6, owner decision C) */
export const ZAP_OUT_GAP_LIMIT_PCT = 1

/** the planner's reason for not selling; shown to the user, who keeps both tokens */
export class SellDeclined extends Error {}

export interface SellPlan {
  /** the zap's floor: 1% (slippageBps) under the BETTER of the live fill and the fill at the average */
  minOut: bigint
  /** what the sale is expected to pay at the live price, raw units of the token bought */
  expectedOut: number
}

const sqrtAt = (tick: number) => Math.pow(1.0001, tick / 2)

/** Plan the sale of all of `amountIn` into the pool it came from (rules 2 to 4).
 *  `tick` and `liquidity` are read AFTER the withdraw; `avgTick` is the pool's own average over the
 *  vault's twapInterval. Throws SellDeclined with the reason. */
export function planSellAll(a: {
  amountIn: bigint; sellToken0: boolean
  tick: number; avgTick: number; feePips: number; liquidity: number
  slippageBps: number
}): SellPlan {
  if (a.amountIn <= 0n) throw new SellDeclined('Nothing to sell.')
  const off = Math.abs(a.tick - a.avgTick)
  if (!Number.isFinite(off) || off > ZAP_OUT_AVG_LIMIT_TICKS) throw new SellDeclined(
    `No swap just now: the pool's price is ${(Math.abs(Math.pow(1.0001, a.tick - a.avgTick) - 1) * 100).toFixed(1)}% from its average (limit 1%). Try again in a few minutes, or keep both tokens.`)
  const L = a.liquidity
  if (!(L > 0)) throw new SellDeclined('No swap just now: the pool has no liquidity at its price. Keep both tokens.')
  const f = 1 - a.feePips / 1e6
  const sp = sqrtAt(a.tick)
  const amt = Number(a.amountIn)
  const eff = amt * f
  // within the current tick's liquidity: selling token0 raises 1/√P by dx/L, selling token1 raises √P by dy/L
  const after = a.sellToken0 ? 1 / (1 / sp + eff / L) : sp + eff / L
  const impact = after > 0 && Number.isFinite(after) ? Math.abs((after * after) / (sp * sp) - 1) : Infinity
  if (impact * 10_000 > ZAP_OUT_MAX_IMPACT_BPS) throw new SellDeclined(
    `This sale would move the pool's price about ${Number.isFinite(impact) ? (impact * 100).toFixed(1) : 'over 100'}% (limit ${ZAP_OUT_MAX_IMPACT_BPS / 100}%). Keep both tokens, or sell part of it elsewhere.`)
  // the fill is the geometric mean of the price before and after (dy/dx = √p_pre·√p_post)
  const liveFill = sp * after                         // token1 per token0, raw units
  const expectedOut = a.sellToken0 ? eff * liveFill : eff / liveFill
  const avgOverLive = Math.pow(1.0001, a.avgTick - a.tick)
  const outAtAvg = a.sellToken0 ? expectedOut * avgOverLive : expectedOut / avgOverLive
  const better = Math.max(expectedOut, outAtAvg)
  const minOut = BigInt(Math.floor(Math.max(0, better) * (1 - a.slippageBps / 10_000)))
  if (minOut <= 0n) throw new SellDeclined('This sale is too small to sell. Keep both tokens.')
  return { minOut, expectedOut }
}

/** Rule 6 (owner decision C): a community pool's price against the curated market, from
 *  fetchPriceCheck. `gapPct` is SIGNED (+ = token0 dearer in this pool than elsewhere): the limit
 *  holds in either direction, since a pool held below the market sells token0 cheap and one held
 *  above it sells token1 cheap (Checker on 90d8c08). The refusal, or null when the sale may go. */
export function marketGapRefusal(c: { state: string; gapPct?: number }): string | null {
  if (c.state === 'none') return 'No swap here: IBEX has no market price to check this pool against. Keep both tokens.'
  if (c.state !== 'ok' || typeof c.gapPct !== 'number' || !Number.isFinite(c.gapPct)) return 'No swap just now: the market price could not be read. Try again in a minute, or keep both tokens.'
  const gap = Math.abs(c.gapPct)
  return gap < ZAP_OUT_GAP_LIMIT_PCT ? null
    : `No swap just now: this pool's price is ${gap.toFixed(1)}% from the market (limit ${ZAP_OUT_GAP_LIMIT_PCT}%). Keep both tokens.`
}

/** The tokens a position in this pool may close into (section 1): none on Uniswap V4; on a community
 *  pool only a token IBEX lists (owner decision B); otherwise either. */
export function endTokenChoices<T extends { addr: string }>(vp: { venue: string; community?: boolean; token0: T; token1: T },
  isCurated: (addr: string) => boolean): T[] {
  if (vp.venue !== 'up' && vp.venue !== 'uni') return []
  const both = [vp.token0, vp.token1]
  return vp.community ? both.filter((t) => isCurated(t.addr)) : both
}

type Log = { address: string; topics: readonly (string | null | undefined)[]; data: string }
const word = (data: string, i: number) => BigInt('0x' + data.slice(2 + i * 64, 2 + (i + 1) * 64))
const topicOf = (n: bigint) => '0x' + n.toString(16).padStart(64, '0')

/** What the vault paid the owner, from the withdraw's receipt (section 2 step 1): ONLY a
 *  PositionWithdrawn emitted by the diamond, for this position and this owner, and exactly one; a
 *  pair token can emit a log with the same topic from inside its own transfer (Auditor MEDIUM 1).
 *  Null when there is not exactly one such log. */
export function withdrawnFrom(logs: readonly Log[], a: { diamond: string; topic: string; positionId: bigint; owner: string }): { amount0: bigint; amount1: bigint } | null {
  const idTopic = topicOf(a.positionId)
  const ownerTopic = '0x' + a.owner.slice(2).toLowerCase().padStart(64, '0')
  const mine = logs.filter((l) => l.address.toLowerCase() === a.diamond.toLowerCase()
    && l.topics[0]?.toLowerCase() === a.topic.toLowerCase()
    && l.topics[1]?.toLowerCase() === idTopic
    && l.topics[2]?.toLowerCase() === ownerTopic)
  if (mine.length !== 1 || mine[0].data.length < 2 + 2 * 64) return null
  return { amount0: word(mine[0].data, 0), amount1: word(mine[0].data, 1) }
}
