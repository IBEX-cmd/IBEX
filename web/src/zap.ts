/** Zap planning: how much of one token to sell so a deposit matches its band.
 *
 *  Ported from up_keeper/zapmath.py (9/9 tested there) plus the vault's own
 *  TickMath.calculateCenteredRange, so the ratio we solve for is the ratio the
 *  mint will actually ask of us — not an idealised one. Getting this slightly
 *  wrong is harmless (the vault refunds whatever it can't use); getting the
 *  band wrong would not be, which is why it is a port and not a rewrite.
 */

import { positionAmounts } from './vaultdata'

const MIN_TICK = -887272
const MAX_TICK = 887272
const MAX_WIDTH_TICKS = MAX_TICK - MIN_TICK   // the full usable span, not half of it

const sqrtRatio = (tick: number) => Math.pow(1.0001, tick / 2)

function roundDownToSpacing(tick: number, spacing: number): number {
  let compressed = Math.trunc(tick / spacing)
  if (tick < 0 && tick % spacing !== 0) compressed--
  return compressed * spacing
}

/** Exact port of TickMath.calculateCenteredRange — the band the vault mints.
 *  Note it is not symmetric about the current tick: the width is snapped down
 *  to a multiple of the spacing and laid upward from a rounded base, so the
 *  required token ratio is near 50/50 by value but rarely exactly it. */
export function centeredRange(currentTick: number, spacing: number, widthBps: number):
    { tickLower: number; tickUpper: number } | null {
  const total = widthBps > MAX_WIDTH_TICKS ? MAX_WIDTH_TICKS : widthBps
  let roundedWidth = Math.trunc(total / spacing) * spacing
  if (roundedWidth < spacing) roundedWidth = spacing
  const base = roundDownToSpacing(currentTick, spacing)
  const spacesBelow = Math.trunc((roundedWidth / spacing - 1) / 2)
  let tickLower = base - spacesBelow * spacing
  let tickUpper = tickLower + roundedWidth
  // V35-05: clamp to the spacing-aligned usable extremes, as the vault does.
  const minUsable = Math.trunc(MIN_TICK / spacing) * spacing
  const maxUsable = Math.trunc(MAX_TICK / spacing) * spacing
  if (tickLower < minUsable) tickLower = minUsable
  if (tickUpper > maxUsable) tickUpper = maxUsable
  if (tickLower >= tickUpper) return null      // the vault reverts here
  return { tickLower, tickUpper }
}

/** token0:token1 ratio one unit of liquidity needs here. Infinity = all
 *  token0 (price below the band); 0 = all token1 (above it). */
export function rangeRatio(tick: number, ta: number, tb: number): number {
  const { amount0: a0, amount1: a1 } = positionAmounts(1n, tick, ta, tb)
  return a1 === 0 ? Infinity : a0 / a1
}

export interface ZapPlan {
  sellToken0: boolean
  amountIn: number   // raw units of the token being sold; 0 = nothing to do
  post0: number      // expected balances after the swap
  post1: number
}

/** The single swap that leaves (bal0, bal1) in the band's ratio.
 *  Assumes the swap does not move the pool price — fine at retail size. Past
 *  that the estimate drifts optimistic, and the swap's own minOut floor is
 *  what stops a bad fill (the zap reverts rather than filling wide). Fee is
 *  taken on the input side. */
export function zapQuote(
  bal0: number, bal1: number, tick: number,
  tickLower: number, tickUpper: number, feePips: number,
): ZapPlan {
  const p = Math.pow(sqrtRatio(tick), 2)     // token1 per token0, raw units
  const f = 1 - feePips / 1e6
  const r = rangeRatio(tick, tickLower, tickUpper)

  if (r === Infinity) {                       // below the band: want all token0
    if (bal1 <= 0) return { sellToken0: false, amountIn: 0, post0: bal0, post1: bal1 }
    return { sellToken0: false, amountIn: bal1, post0: bal0 + (bal1 * f) / p, post1: 0 }
  }
  if (r === 0) {                              // above the band: want all token1
    if (bal0 <= 0) return { sellToken0: true, amountIn: 0, post0: bal0, post1: bal1 }
    return { sellToken0: true, amountIn: bal0, post0: 0, post1: bal1 + bal0 * f * p }
  }

  const have = bal1 > 0 ? bal0 / bal1 : Infinity
  if (have > r) {                             // too much token0 — sell token0
    const s = Math.max(0, Math.min((bal0 - r * bal1) / (1 + r * p * f), bal0))
    return { sellToken0: true, amountIn: s, post0: bal0 - s, post1: bal1 + s * f * p }
  }
  const t = Math.max(0, Math.min((r * bal1 - bal0) / (r + f / p), bal1))
  return { sellToken0: false, amountIn: t, post0: bal0 + (t * f) / p, post1: bal1 - t }
}

/** Plan a zap in wei, with a slippage floor on the swap output.
 *  Returns null when the balances already sit close enough to the band's
 *  ratio that a swap would only cost fees. */
export function planZap(args: {
  bal0: bigint; bal1: bigint
  tick: number; spacing: number; widthBps: number; feePips: number
  slippageBps: number
}): { sellToken0: boolean; amountIn: bigint; minOut: bigint; tickLower: number; tickUpper: number } | null {
  const band = centeredRange(args.tick, args.spacing, args.widthBps)
  if (!band) return null
  const { tickLower, tickUpper } = band
  const q = zapQuote(Number(args.bal0), Number(args.bal1), args.tick,
                     tickLower, tickUpper, args.feePips)

  const held = q.sellToken0 ? args.bal0 : args.bal1
  // Number() rounds to nearest, so an all-in leg can round a wei or two ABOVE
  // the real balance and make transferFrom revert. Never plan to sell more
  // than is actually there.
  let amountIn = BigInt(Math.floor(q.amountIn))
  if (amountIn > held) amountIn = held
  // Below a thousandth of the side being sold the swap is all fee and no fit.
  if (amountIn <= 0n || held === 0n || (amountIn * 1000n) / held === 0n) return null

  const expectedOut = q.sellToken0 ? q.post1 - Number(args.bal1) : q.post0 - Number(args.bal0)
  const minOut = BigInt(Math.floor(Math.max(0, expectedOut) * (1 - args.slippageBps / 10_000)))
  return { sellToken0: q.sellToken0, amountIn, minOut, tickLower, tickUpper }
}
