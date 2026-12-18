/** Zap planning: how much of one token to sell so a deposit matches its band.
 *
 *  Ported from up_keeper/zapmath.py (9/9 tested there) plus the vault's own
 *  TickMath.calculateCenteredRange, so the ratio we solve for is the ratio the
 *  mint will actually ask of us — not an idealised one. Getting this slightly
 *  wrong is harmless (the vault refunds whatever it can't use); getting the
 *  band wrong would not be, which is why it is a port and not a rewrite.
 *  No imports, so `node zap.test.mjs` reads it directly (as zap2.ts).
 */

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
 *  token0 (price below the band); 0 = all token1 (above it). `tick` may carry
 *  its fraction, here and below: near the edge of a one-spacing band half a
 *  tick changes the ratio a lot. */
export function rangeRatio(tick: number, ta: number, tb: number): number {
  if (tick <= ta) return Infinity
  if (tick >= tb) return 0
  const [sp, sa, sb] = [sqrtRatio(tick), sqrtRatio(ta), sqrtRatio(tb)]
  return (1 / sp - 1 / sb) / (sp - sa)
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
  return (2 * Math.log(spNew)) / Math.log(1.0001)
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
 *  the band could use and had it refunded. So it looks for the SMALLEST sale
 *  that leaves the balances in the ratio of the band minted at the price that
 *  sale leaves behind (as sizeOwnSwap in zap2.ts; until 2026-12-16 it solved and
 *  re-solved, which near the edge of a narrow band could settle on a far larger
 *  sale or miss). Unknown depth models no impact. `tick` is the exact price in
 *  ticks, fraction included (fetchZapPoolState's `at`). */
export function planZap(args: {
  bal0: bigint; bal1: bigint
  tick: number; spacing: number; widthBps: number; feePips: number
  slippageBps: number; liquidity?: number
}): { sellToken0: boolean; amountIn: bigint; minOut: bigint; tickLower: number; tickUpper: number } | null {
  const [b0, b1, f, L] = [Number(args.bal0), Number(args.bal1), 1 - args.feePips / 1e6, args.liquidity ?? 0]
  const bandAt = (tick: number) => centeredRange(tick, args.spacing, args.widthBps)
  /** is there more token0 than the band at this price takes? */
  const excess0 = (n0: number, n1: number, tick: number) => {
    const b = bandAt(tick)
    const r = b ? rangeRatio(tick, b.tickLower, b.tickUpper) : Infinity
    return r !== Infinity && n0 > r * n1
  }
  const now = bandAt(args.tick)
  if (!now) return null
  const sellToken0 = excess0(b0, b1, args.tick)
  const held = sellToken0 ? args.bal0 : args.bal1
  if (held <= 0n) return null
  const all = Number(held), p = sqrtRatio(args.tick) ** 2    // token1 per token0, raw units
  const after = (s: number) => postSwapTick(args.tick, sellToken0, s, args.feePips, L)
  // A swap through one tick's liquidity fills at the geometric mean of the pre- and
  // post-swap prices (dy/dx = √p_pre·√p_post)
  const paid = (s: number, post: number) => { const fill = sqrtRatio(args.tick) * sqrtRatio(post); return sellToken0 ? s * f * fill : (s * f) / fill }
  /** after selling s, which leaves the pool at `post`, is there still too much of the token sold? */
  const more = (s: number, post: number) => {
    const out = paid(s, post)
    return (sellToken0 ? excess0(b0 - s, b1 + out, post) : !excess0(b0 + out, b1 - s, post)) && s < all
  }
  // Below 4% of the side being sold the swap is all fee and no fit: the vault
  // returns the sliver a band cannot place, which costs nothing, while a swap
  // that size pays the pool fee (1% on some pools) to fix a rounding gap. "fill
  // both" leaves exactly such a gap by design (2% over on the matched side), and
  // the form was still offering to balance it (2026-09-10). Only when the band
  // takes at least 90% of the amounts as they are, though: near the edge of a
  // one-spacing band a tiny swap is all it needs, and without it the band takes
  // little or nothing (Auditor, 2026-12-16, on the V4 planner's copy of this rule).
  const u = mintUses(b0, b1, args.tick, now.tickLower, now.tickUpper)
  const fits = u.used0 * p + u.used1 >= 0.9 * (b0 * p + b1)
  if (fits && !more(all * 0.04, args.tick)) return null
  /** the smallest sale between lo and hi that leaves enough sold, in whole units */
  const within = (lo: number, hi: number) => {
    for (let k = 0; k < 60; k++) { const mid = (lo + hi) / 2; if (more(mid, after(mid))) lo = mid; else hi = mid }
    return BigInt(Math.floor(lo))
  }
  // A fit right at the band's edge is none: the next trade carries the price over it and the band
  // takes next to nothing (Auditor, 2026-12-16). So the sale, in whole units, must leave a band that
  // takes 90% at the price it leaves, and still half of it a little further on (half a tick, less
  // where a spacing is only a few ticks): near an edge the rest is one small refund, over it nearly all.
  const holds = (sale: bigint) => {
    const s = Number(sale), post = after(s), out = paid(s, post)
    const [n0, n1] = sellToken0 ? [b0 - s, b1 + out] : [b0 + out, b1 - s]
    const takes = (t: number) => {
      const b = bandAt(t), q = sqrtRatio(t) ** 2
      if (!b) return 0
      const v = mintUses(n0, n1, t, b.tickLower, b.tickUpper)
      return (v.used0 * q + v.used1) / (n0 * q + n1)
    }
    return takes(post) >= 0.9 && takes(post + Math.min(0.5, args.spacing / 20) * (sellToken0 ? -1 : 1)) >= 0.5
  }
  // The band changes only where the price crosses a spacing, and between two crossings
  // selling more always means less of it left over: so the first crossing with enough
  // sold by then holds the smallest sale, and if that one does not hold, the next has
  // another. Past the impact limit the walk stops, and the plan is declined with what
  // the sale would do.
  let lo = 0, amountIn: bigint | null = null, passed = false
  const x = sqrtRatio(args.tick), base = roundDownToSpacing(args.tick, args.spacing)
  for (let n = 0; L > 0; n++) {
    const edge = sellToken0 ? base - n * args.spacing : base + (n + 1) * args.spacing
    const s = (sellToken0 ? 1 / sqrtRatio(edge) - 1 / x : sqrtRatio(edge) - x) * L / f     // the sale that takes the price there
    if (s >= all || lo > 0 && Math.abs(edge - args.tick) > ZAP_MAX_IMPACT_BPS + args.spacing) break
    if (!more(s, sellToken0 ? edge : edge - 1e-9)) {
      const sale = within(lo, s)
      if (holds(sale) || fits && (sale * 100n) / held < 4n) { amountIn = sale; break }
      passed = true
    }
    lo = s
  }
  if (amountIn === null) amountIn = within(lo, all)
  if (amountIn <= 0n || ((amountIn * 100n) / held < 4n && fits)) return null
  // all of a token sold leaves one side at zero: that is a one-sided range order,
  // not the centred band the button names
  if (amountIn >= held) return null

  // The floor. It used to come off the modelled POST-swap price, which made the real
  // tolerance "1% plus half the impact" on a thin pool — the half a sandwich takes
  // (gate 2 2026-09-17). A swap through one tick's liquidity fills at the geometric
  // mean of the pre- and post-swap prices (dy/dx = √p_pre·√p_post), so that is the
  // fill to expect; the floor sits the tolerance under it, no lower. And a swap that
  // models more than ZAP_MAX_IMPACT_BPS of its own impact is declined with a reason
  // rather than quoted: past that the model is extrapolating and the floor would be
  // meaningless. Unknown depth (no liquidity) models no impact: the floor is then the
  // pre-swap price less the tolerance.
  const sold = Number(amountIn), post = after(sold)
  // the swap's own modelled impact; the model assumes it stays inside the current
  // tick's liquidity, so a move wider than the band itself is declined too
  const impact = Math.abs(Math.pow(1.0001, post - args.tick) - 1)
  const tooFar = impact * 10_000 > ZAP_MAX_IMPACT_BPS || Math.abs(post - args.tick) > snapWidth(args.widthBps, args.spacing)
  // a fit at the edge was passed over and the next one is too far: the edge is the reason, not the far larger sale
  // (Auditor nit at 1ab03fa). The price may be there already (within a tick or a tenth of a spacing), or the sale takes it
  // there, where only a smaller one or both tokens help (Auditor nit at 68324cf)
  const toEdge = Math.min(args.tick - base, base + args.spacing - args.tick)
  if (tooFar ? passed : !holds(amountIn)) throw new ZapDeclined(toEdge <= Math.max(1, args.spacing / 10)
    ? 'The price is right at the edge of this band just now. Try again in a moment, or choose a wider band.'
    : 'This swap would move the price right to the edge of this band. Use a smaller amount, or bring both tokens.')
  if (impact * 10_000 > ZAP_MAX_IMPACT_BPS) throw new ZapDeclined(
    `This swap would move the pool price about ${(impact * 100).toFixed(1)}% on its own — more than the ${ZAP_MAX_IMPACT_BPS / 100}% the zap accepts. Deposit one-sided, or balance a smaller amount.`)
  if (Math.abs(post - args.tick) > snapWidth(args.widthBps, args.spacing)) throw new ZapDeclined(
    `This swap would move the pool price about ${(impact * 100).toFixed(1)}% — past the band itself. Deposit one-sided, or balance a smaller amount.`)
  const minOut = BigInt(Math.floor(Math.max(0, paid(sold, post)) * (1 - args.slippageBps / 10_000)))
  const { tickLower, tickUpper } = bandAt(post) ?? now
  return { sellToken0, amountIn, minOut, tickLower, tickUpper }
}
