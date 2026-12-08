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
/** The width the vault will ACTUALLY mint for a requested widthBps: snapped
 *  down to a multiple of the spacing, floored at one spacing (TickMath
 *  _roundWidth). Exposed so forms can display and submit the effective width
 *  instead of a number the pool will silently override — on a ts2000 pool a
 *  requested 2% otherwise mints a ~22% band while the card still says 2%. */
export function snapWidth(widthBps: number, spacing: number): number {
  const total = widthBps > MAX_WIDTH_TICKS ? MAX_WIDTH_TICKS : widthBps
  let w = Math.trunc(total / spacing) * spacing
  if (w < spacing) w = spacing
  return w
}

/** The width a CENTRED band should ask for: snapWidth, then an odd number of
 *  spacings. calculateCenteredRange puts (k−1)/2 spacings below the price's
 *  own spacing and the rest above, so with an even k the band's midpoint sits
 *  at the TOP of the price's spacing — up to a whole spacing above the price,
 *  always on the same side. Position 8 (USDG/GME, ts2000, 120% = 6 spacings)
 *  minted 65/35 that way (2026-09-12). An odd k centres the band on the
 *  price's spacing: at most half a spacing off, either side. The extra spacing
 *  is added when the cap allows it, otherwise taken away. Only while a spacing
 *  is at least a twentieth of the band: past that the miss is under 5% of the
 *  width and the rounding would just rename every fine-pool deposit by a tick.
 *  Spot and curve cores only — a flank or a limit is one-sided and its parity
 *  means nothing. */
export function centredWidth(widthBps: number, spacing: number, capBps: number): number {
  const w = snapWidth(widthBps, spacing)
  const k = Math.round(w / spacing)
  if (k % 2 === 1 || k > 20) return w
  return w + spacing <= capBps ? w + spacing : w - spacing
}

export function centeredRange(currentTick: number, spacing: number, widthBps: number):
    { tickLower: number; tickUpper: number } | null {
  const roundedWidth = snapWidth(widthBps, spacing)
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

/** What a mint into [ta, tb] at this tick takes of (bal0, bal1), raw units: the side the band
 *  has too much of is refunded by the vault. */
export function mintUses(bal0: number, bal1: number, tick: number, ta: number, tb: number): { used0: number; used1: number } {
  const r = rangeRatio(tick, ta, tb)
  if (r === Infinity) return { used0: bal0, used1: 0 }
  if (r === 0) return { used0: 0, used1: bal1 }
  const used1 = Math.min(bal1, bal0 / r)
  return { used0: used1 * r, used1 }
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

/** Where the pool ends up after selling `amountIn` into it, within the current
 *  tick's liquidity. Selling token1 raises sqrtP by dy/L; selling token0 raises
 *  1/sqrtP by dx/L. Crossing a tick boundary invalidates this, but at retail
 *  size it is far closer than assuming no impact at all. */
function postSwapTick(
  tick: number, sellToken0: boolean, amountIn: number, feePips: number, L: number,
): number {
  if (!(L > 0) || !(amountIn > 0)) return tick
  const sp = sqrtRatio(tick)
  const eff = amountIn * (1 - feePips / 1e6)
  const spNew = sellToken0 ? 1 / (1 / sp + eff / L) : sp + eff / L
  if (!(spNew > 0) || !isFinite(spNew)) return tick
  return Math.round((2 * Math.log(spNew)) / Math.log(1.0001))
}

/** The most price impact a zap will quote for (3%). Beyond it planZap throws
 *  ZapDeclined with the reason, which the form shows in place of the swap line. */
export const ZAP_MAX_IMPACT_BPS = 300
export class ZapDeclined extends Error {}

/** Plan a zap in wei, with a slippage floor on the swap output.
 *  Returns null when the balances already sit close enough to the band's
 *  ratio that a swap would only cost fees.
 *
 *  The swap moves the price, and the vault mints its band around the price it
 *  finds AFTER the swap — so solving at the pre-swap tick systematically buys
 *  too much of the other side. The first live zap bought ~25% more WETH than
 *  the band could use and had it refunded. So iterate: solve, work out where
 *  the swap lands the price, re-solve against the band that will actually be
 *  minted there. Converges in two or three passes; falls back to the naive
 *  single-pass answer when pool depth is unknown. */
export function planZap(args: {
  bal0: bigint; bal1: bigint
  tick: number; spacing: number; widthBps: number; feePips: number
  slippageBps: number; liquidity?: number
}): { sellToken0: boolean; amountIn: bigint; minOut: bigint; tickLower: number; tickUpper: number } | null {
  let workTick = args.tick
  let band = centeredRange(workTick, args.spacing, args.widthBps)
  if (!band) return null
  let q = zapQuote(Number(args.bal0), Number(args.bal1), workTick,
                   band.tickLower, band.tickUpper, args.feePips)
  // the swap's own modelled impact, from the real starting tick; past
  // ZAP_MAX_IMPACT_BPS the plan is declined with the reason (gate 2 2026-09-17)
  const impactOf = (t: number) => Math.abs(Math.pow(1.0001, t - args.tick) - 1)
  const declineIfWide = (t: number) => {
    const impact = impactOf(t)
    if (impact * 10_000 > ZAP_MAX_IMPACT_BPS) throw new ZapDeclined(
      `This swap would move the pool price about ${(impact * 100).toFixed(1)}% on its own — more than the ${ZAP_MAX_IMPACT_BPS / 100}% the zap accepts. Deposit one-sided, or balance a smaller amount.`)
  }

  for (let i = 0; i < 3 && args.liquidity; i++) {
    // always measure impact from the REAL starting tick, not the working one
    const next = postSwapTick(args.tick, q.sellToken0, q.amountIn, args.feePips, args.liquidity)
    if (next === workTick) break
    // The impact model assumes the swap stays inside the current tick's
    // liquidity. Once it claims a move wider than the band itself, it is
    // extrapolating well past that — and on a thin pool it will happily
    // report a price 36% away. A trade that genuinely moves the price that
    // far cannot be zapped sensibly, so decline rather than quote a number
    // the model cannot support.
    if (Math.abs(next - args.tick) > snapWidth(args.widthBps, args.spacing)) {
      declineIfWide(next)
      throw new ZapDeclined(`This swap would move the pool price about ${(impactOf(next) * 100).toFixed(1)}% — past the band itself. Deposit one-sided, or balance a smaller amount.`)
    }
    workTick = next
    const b = centeredRange(workTick, args.spacing, args.widthBps)
    if (!b) break
    band = b
    q = zapQuote(Number(args.bal0), Number(args.bal1), workTick,
                 band.tickLower, band.tickUpper, args.feePips)
  }
  const { tickLower, tickUpper } = band

  const held = q.sellToken0 ? args.bal0 : args.bal1
  // Number() rounds to nearest, so an all-in leg can round a wei or two ABOVE
  // the real balance and make transferFrom revert. Never plan to sell more
  // than is actually there.
  let amountIn = BigInt(Math.floor(q.amountIn))
  if (amountIn > held) amountIn = held
  // Below 4% of the side being sold the swap is all fee and no fit: the vault
  // returns the sliver a band cannot place, which costs nothing, while a swap
  // that size pays the pool fee (1% on some pools) to fix a rounding gap. "fill
  // both" leaves exactly such a gap by design (2% over on the matched side), and
  // the form was still offering to balance it (2026-09-10).
  if (amountIn <= 0n || held === 0n || (amountIn * 100n) / held < 4n) return null

  // The floor. It used to come off the modelled POST-swap price, which made the real
  // tolerance "1% plus half the impact" on a thin pool — the half a sandwich takes
  // (gate 2 2026-09-17). A swap through one tick's liquidity fills at the geometric
  // mean of the pre- and post-swap prices (dy/dx = √p_pre·√p_post), so that is the
  // fill to expect; the floor sits the tolerance under it, no lower. And a swap that
  // models more than ZAP_MAX_IMPACT_BPS of its own impact is declined with a reason
  // rather than quoted: past that the model is extrapolating and the floor would be
  // meaningless. Unknown depth (no liquidity) models no impact: the floor is then the
  // pre-swap price less the tolerance.
  const sold = Number(amountIn)
  const post = postSwapTick(args.tick, q.sellToken0, sold, args.feePips, args.liquidity ?? 0)
  declineIfWide(post)
  const fill = sqrtRatio(args.tick) * sqrtRatio(post)   // token1 per token0 at the expected fill, raw units
  const f = 1 - args.feePips / 1e6
  const expectedOut = q.sellToken0 ? sold * f * fill : (sold * f) / fill
  const minOut = BigInt(Math.floor(Math.max(0, expectedOut) * (1 - args.slippageBps / 10_000)))
  return { sellToken0: q.sellToken0, amountIn, minOut, tickLower, tickUpper }
}
