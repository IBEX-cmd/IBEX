/** "Balance & deposit" on a Uniswap V4 pool: the swap runs in a CURATED up. or Uniswap V3 pool of
 *  the same pair, the deposit goes into the V4 pool (docs/design_v4_swap_in.md). So the planner
 *  has two pools: the band's ratio comes from the V4 pool's tick, which the swap does not move;
 *  the fill, its fee, its impact and its floor come from the swap pool.
 *
 *  Pure arithmetic with no imports, so `node zap2.test.mjs` reads it directly (as sim.ts). */

const sqrtAt = (tick: number) => Math.pow(1.0001, tick / 2)

/** the swap pool's live price may sit this far from the curated 5-minute average (rule 4) */
export const SWAP_AVG_LIMIT_TICKS = 100
/** the most the swap may move the swap pool (rule 3; the zap's own limit on the other venues) */
export const SWAP_MAX_IMPACT_BPS = 300

/** the planner's reason for offering no swap; the form shows it where the swap line would be */
export class SwapDeclined extends Error {}

export interface TwoPoolPlan {
  sellToken0: boolean
  amountIn: bigint
  /** the zap's floor: 1% (slippageBps) under the BETTER of the live fill and the fill at the average */
  minOut: bigint
  /** what the swap is expected to pay at the swap pool's live price, raw units of the token bought */
  expectedOut: number
  /** how far the floor sits under the expected live fill, in bps. Under half the tolerance the
   *  form warns: the price is moving against the seller and the swap may not go through (rule 5) */
  marginBps: number
}

/** token0 : token1 one unit of liquidity needs at `tick` in [lower, upper). Infinity = all
 *  token0 (price below the band), 0 = all token1 (above it). */
function bandRatio(tick: number, lower: number, upper: number): number {
  const [sp, sa, sb] = [sqrtAt(tick), sqrtAt(lower), sqrtAt(upper)]
  if (tick < lower) return Infinity
  if (tick >= upper) return 0
  return (1 / sp - 1 / sb) / (sp - sa)
}

/** the swap pool's sqrt price after `amountIn` is sold into it, inside the current tick's liquidity */
function sqrtAfter(sp: number, sellToken0: boolean, amountIn: number, feePips: number, L: number): number {
  const eff = amountIn * (1 - feePips / 1e6)
  return sellToken0 ? 1 / (1 / sp + eff / L) : sp + eff / L
}

/** Plan the one swap that leaves the two balances in the ratio the V4 band needs.
 *  Null when the balances already fit closely enough that a swap would only cost fees.
 *  Throws SwapDeclined with the reason when a rule refuses the swap.
 *
 *  `tickLower`/`tickUpper` are the band the V4 deposit will mint (the caller's centeredRange on
 *  the V4 tick). `avgTick` is the curated 5-minute average of the pair, from the price
 *  reference the V4 pool's facade reads. */
export function planTwoPool(a: {
  bal0: bigint; bal1: bigint
  v4Tick: number; tickLower: number; tickUpper: number
  swapTick: number; swapFeePips: number; swapLiquidity: number
  avgTick: number
  slippageBps: number
}): TwoPoolPlan | null {
  // rule 4: the swap pool must be at the curated average
  const off = Math.abs(a.swapTick - a.avgTick)
  if (!Number.isFinite(off) || off > SWAP_AVG_LIMIT_TICKS) throw new SwapDeclined(
    `The pool this swap would go through is priced ${(Math.abs(Math.pow(1.0001, a.swapTick - a.avgTick) - 1) * 100).toFixed(1)}% away from the 5-minute average of the pools IBEX lists, more than the 1% a swap accepts.`)
  const L = a.swapLiquidity
  if (!(L > 0)) throw new SwapDeclined('The pool this swap would go through has no liquidity at its price just now.')

  const [b0, b1] = [Number(a.bal0), Number(a.bal1)]
  const r = bandRatio(a.v4Tick, a.tickLower, a.tickUpper)
  const f = 1 - a.swapFeePips / 1e6
  const sp = sqrtAt(a.swapTick)
  // which token is in excess of what the band needs
  const sellToken0 = r === 0 ? true : r === Infinity ? false : (b1 > 0 ? b0 / b1 : Infinity) > r
  const held = sellToken0 ? a.bal0 : a.bal1
  if (held <= 0n) return null

  // the fill is the geometric mean of the swap pool's price before and after (dy/dx = √p_pre·√p_post),
  // and the price after depends on the amount: solve, see where the swap lands, solve again
  let fill = sp * sp          // token1 per token0, raw units
  let sold = 0
  for (let i = 0; i < 4; i++) {
    sold = sellToken0
      ? (r === 0 ? b0 : (b0 - r * b1) / (1 + r * fill * f))
      : (r === Infinity ? b1 : (r * b1 - b0) / (r + f / fill))
    sold = Math.max(0, Math.min(sold, sellToken0 ? b0 : b1))
    const after = sqrtAfter(sp, sellToken0, sold, a.swapFeePips, L)
    if (!(after > 0) || !Number.isFinite(after)) throw new SwapDeclined('This swap is too large for the pool it would go through.')
    fill = sp * after
  }
  // Number() rounds to nearest: never plan to sell a wei more than is there
  let amountIn = BigInt(Math.floor(sold))
  if (amountIn > held) amountIn = held
  // under 4% of the side being sold the swap is all fee and no fit; the vault returns the sliver
  if (amountIn <= 0n || (amountIn * 100n) / held < 4n) return null

  // rule 3: the swap's own impact on the swap pool
  const after = sqrtAfter(sp, sellToken0, Number(amountIn), a.swapFeePips, L)
  const impact = Math.abs((after * after) / (sp * sp) - 1)
  if (impact * 10_000 > SWAP_MAX_IMPACT_BPS) throw new SwapDeclined(
    `This swap would move the pool it goes through about ${(impact * 100).toFixed(1)}%, more than the ${SWAP_MAX_IMPACT_BPS / 100}% a swap accepts. Balance a smaller amount, or bring both tokens.`)

  // rule 5: the floor is the tolerance under the BETTER of the live fill and the fill at the
  // average (same fee, same impact). A pool pushed against the seller inside rule 4's limit still
  // fills, at up to that much worse; nothing fills more than the tolerance under the average.
  const liveFill = sp * after
  const expectedOut = sellToken0 ? Number(amountIn) * f * liveFill : (Number(amountIn) * f) / liveFill
  const avgOverLive = Math.pow(1.0001, a.avgTick - a.swapTick)    // token1 per token0, average ÷ live
  const outAtAvg = sellToken0 ? expectedOut * avgOverLive : expectedOut / avgOverLive
  const better = Math.max(expectedOut, outAtAvg)
  const minOut = BigInt(Math.floor(Math.max(0, better) * (1 - a.slippageBps / 10_000)))
  const marginBps = expectedOut > 0 ? ((expectedOut - Number(minOut)) / expectedOut) * 10_000 : 0
  return { sellToken0, amountIn, minOut, expectedOut, marginBps }
}

/** Rule 1: which candidate the swap goes through. A candidate is a curated up. or Uniswap V3
 *  pool of the same pair that passed the depth floor and whose plan was not declined. A pool
 *  that is the price reference of either token is the swap pool ONLY when no other candidate
 *  is left (with it, rule 4 compares a pool with its own average), even if its plan pays more.
 *  Among the rest: the one that pays the most out for what it sells. Null when there is none. */
export function chooseSwapPool<T extends { isReference: boolean; plan: TwoPoolPlan }>(candidates: T[]): T | null {
  const rate = (c: T) => c.plan.expectedOut / Number(c.plan.amountIn)
  const best = (list: T[]) => list.reduce<T | null>((b, c) => (b === null || rate(c) > rate(b) ? c : b), null)
  return best(candidates.filter((c) => !c.isReference)) ?? best(candidates.filter((c) => c.isReference))
}
