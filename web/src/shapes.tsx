// Shapes (IBEX V2, leg D): the display-side port of contracts/src/v2/libraries/
// LibShapes.sol, so the deposit form can draw what the diamond will mint before
// the user signs, and the card can name what it holds. The mint itself uses the
// on-chain math; this port is display only. Every bound is a multiple of the
// spacing, as on chain.
import { STRATEGY_BIDASK, STRATEGY_CURVE, STRATEGY_LIMIT, STRATEGY_SPOT } from './vaultdata'

export interface ShapeRange { lower: number; upper: number; weightBps: number }

const MIN_TICK = -887272, MAX_TICK = 887272

export const CURVE_WEIGHTS: Record<number, number[]> = {
  1: [10_000], 2: [6_000, 4_000], 3: [5_000, 3_000, 2_000], 4: [4_000, 3_000, 2_000, 1_000],
}
export const MAX_CURVE_RANGES = 4

/** TickMath.roundDownToSpacing */
export const roundDown = (tick: number, spacing: number) => Math.floor(tick / spacing) * spacing

function clamp(lo: number, hi: number, spacing: number): [number, number] | null {
  const minU = Math.trunc(MIN_TICK / spacing) * spacing, maxU = Math.trunc(MAX_TICK / spacing) * spacing
  if (lo < minU) lo = minU
  if (hi > maxU) hi = maxU
  return lo >= hi ? null : [lo, hi]
}

/** LibShapes.centred: n spacings holding the price, (n−1)/2 below the price's space. */
export function centred(tick: number, spacing: number, n: number): [number, number] | null {
  const base = roundDown(tick, spacing)
  const below = Math.trunc((n - 1) / 2)
  return clamp(base - below * spacing, base - below * spacing + n * spacing, spacing)
}

/** LibShapes.curve: k nested ranges, widths w, 2w, 4w… spacings, fixed weights. */
export function curveRanges(tick: number, spacing: number, widthSpacings: number, k: number): ShapeRange[] {
  const w = CURVE_WEIGHTS[k]
  if (!w || widthSpacings < 1) return []
  const out: ShapeRange[] = []
  let width = widthSpacings
  for (let i = 0; i < k; i++) {
    const r = centred(tick, spacing, width)
    if (!r) return []
    out.push({ lower: r[0], upper: r[1], weightBps: w[i] })
    width *= 2
  }
  return out
}

/** LibShapes.bidAsk: a bid below the price's space and an ask above it, equal weight. */
export function bidAskRanges(tick: number, spacing: number, widthSpacings: number): ShapeRange[] {
  if (widthSpacings < 1) return []
  const base = roundDown(tick, spacing)
  const b = clamp(base - widthSpacings * spacing, base, spacing)
  const a = clamp(base + spacing, base + spacing + widthSpacings * spacing, spacing)
  if (!b || !a) return []
  return [{ lower: b[0], upper: b[1], weightBps: 5_000 }, { lower: a[0], upper: a[1], weightBps: 5_000 }]
}

/** LibShapes.limit: a sell entirely above the price's space, a buy entirely below. */
export function limitRange(tick: number, spacing: number, widthSpacings: number, sell: boolean): ShapeRange[] {
  if (widthSpacings < 1) return []
  const base = roundDown(tick, spacing)
  const r = sell
    ? clamp(base + spacing, base + spacing + widthSpacings * spacing, spacing)
    : clamp(base - widthSpacings * spacing, base, spacing)
  return r ? [{ lower: r[0], upper: r[1], weightBps: 10_000 }] : []
}

/** What the deposit form's choice mints at `tick` (StrategyFacet places flanks
 *  and limits against the conservative of TWAP and spot; here spot stands for
 *  both, so an edge can sit one step off while the two disagree). */
export function previewRanges(strategy: number, tick: number, spacing: number, widthSpacings: number,
                              shells: number, sell: boolean): ShapeRange[] {
  if (strategy === STRATEGY_CURVE) return curveRanges(tick, spacing, widthSpacings, shells)
  if (strategy === STRATEGY_BIDASK) return bidAskRanges(tick, spacing, widthSpacings)
  if (strategy === STRATEGY_LIMIT) return limitRange(tick, spacing, widthSpacings, sell)
  const r = centred(tick, spacing, widthSpacings)
  return r ? [{ lower: r[0], upper: r[1], weightBps: 10_000 }] : []
}

/** Gas of one keeper re-cut of a shape with `ranges` ranges. Shapes are from the fork rehearsal
 *  of 2026-09-09: a 3-shell curve 3.7–3.9M, a curve with a tail 5.2M, one flank 1.7M, a limit
 *  close 0.9M; about 1.3M per range plus the unwind. The spot band is from LIVE receipts of the V2
 *  keeper (2026-11): 1.54M and 1.65M for a staked band's rebalance (the rehearsal's 0.85M was an
 *  unstaked one). */
export function recutGas(strategy: number, ranges: number): number {
  if (strategy === STRATEGY_SPOT) return 1_650_000
  if (strategy === STRATEGY_LIMIT) return 900_000
  return 250_000 + 1_300_000 * Math.max(1, ranges)
}

/** What the gas bank charges for that re-cut, in wei: gas plus its 60k overhead at the
 *  price the keeper's transaction pays — the basefee on this chain (a 1559 tx's
 *  tx.gasprice; the bank caps at min(2 × basefee, 1 gwei), so a busy block can double it). */
export function recutCostWei(gas: number, baseFee: bigint): bigint {
  const cap = 1_000_000_000n
  const price = baseFee < cap ? baseFee : cap
  return BigInt(gas + 60_000) * price
}

/** The tracking call the keeper sends before each move (action 1): 163k–182k gas in live receipts. */
export const TRACK_GAS = 180_000

export const shapeName = (strategy: number): string =>
  strategy === STRATEGY_CURVE ? 'Curve' : strategy === STRATEGY_BIDASK ? 'Bid-ask' : strategy === STRATEGY_LIMIT ? 'Limit' : 'Spot'

/** The one-sentence descriptions the picker shows (plan spec 2026-09-08). */
export const SHAPE_BLURB: Record<number, string> = {
  [STRATEGY_SPOT]: 'one band around the price',
  [STRATEGY_CURVE]: 'stacked bands, most at the centre',
  [STRATEGY_BIDASK]: 'two flanks, empty middle',
  [STRATEGY_LIMIT]: 'one side, closes when crossed',
}

/** The distribution glyph: the same drawing for the picker tile and the card
 *  badge. Liquidity per price level, left to right = price up. A tail range
 *  (weight 0) is drawn faint. */
export function ShapeGlyph({ strategy, shells = 3, sell = false, ranges, width = 80, height = 22, flip = false, red }: {
  strategy: number; shells?: number; sell?: boolean
  /** a live position's ranges (ticks); the glyph then draws those instead of the archetype */
  ranges?: ShapeRange[]; width?: number; height?: number
  /** mirror: the pool is shown quoted the other way round, so a higher tick is a lower shown price */
  flip?: boolean
  /** per live range: drawn red (holds the base token: an ask, a sell) rather than green */
  red?: boolean[]
}) {
  const bars: { x0: number; x1: number; h: number; faint?: boolean; red?: boolean }[] = []
  const mid = width / 2
  if (ranges && ranges.length) {
    const lo = Math.min(...ranges.map((r) => r.lower)), hi = Math.max(...ranges.map((r) => r.upper))
    const span = Math.max(1, hi - lo)
    // a shape range's height follows its weight (liquidity stacks where ranges overlap)
    const levels = [...new Set(ranges.flatMap((r) => [r.lower, r.upper]))].sort((a, b) => a - b)
    for (let i = 0; i + 1 < levels.length; i++) {
      const a = levels[i], b = levels[i + 1]
      let dens = 0
      let anyTail = false, anyRed = false
      ranges.forEach((r, k) => {
        if (r.lower <= a && r.upper >= b) {
          dens += r.weightBps === 0 ? 2_000 : r.weightBps / (r.upper - r.lower) * span / ranges.length
          if (r.weightBps === 0) anyTail = true
          if (red?.[k]) anyRed = true
        }
      })
      if (dens > 0) bars.push({ x0: ((a - lo) / span) * width, x1: ((b - lo) / span) * width, h: dens, faint: anyTail, red: anyRed })
    }
    const max = Math.max(...bars.map((b) => b.h), 1)
    bars.forEach((b) => { b.h = Math.max(3, (b.h / max) * (height - 3)) })
  } else if (strategy === STRATEGY_CURVE) {
    const k = Math.min(MAX_CURVE_RANGES, Math.max(1, shells))
    const w = CURVE_WEIGHTS[k]
    // nested widths w, 2w, 4w…: density at a level = sum of the weights of the shells holding it
    // cells of half the core's width, so every shell is centred on the price line; equal neighbours make one bar
    const cells = 2 ** (k + 1), unit = width / cells
    for (let i = 0; i < cells; i++) {
      let d = 0
      for (let s = 0; s < k; s++) if (i >= 2 ** k - 2 ** s && i < 2 ** k + 2 ** s) d += w[s] / 2 ** s
      const last = bars[bars.length - 1]
      if (last && last.h === d) last.x1 += unit
      else if (d > 0) bars.push({ x0: i * unit, x1: (i + 1) * unit, h: d })
    }
    const max = Math.max(...bars.map((b) => b.h), 1)
    bars.forEach((b) => { b.h = Math.max(3, (b.h / max) * (height - 3)) })
  } else if (strategy === STRATEGY_BIDASK) {
    bars.push({ x0: 4, x1: mid - 6, h: height - 6 }, { x0: mid + 6, x1: width - 4, h: height - 6, red: true })
  } else if (strategy === STRATEGY_LIMIT) {
    if (sell) bars.push({ x0: mid + 6, x1: width - 4, h: height - 6, red: true })
    else bars.push({ x0: 4, x1: mid - 6, h: height - 6 })
  } else {
    bars.push({ x0: width * 0.3, x1: width * 0.7, h: height - 6 })
  }
  return (
    <svg className="glyph" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      {bars.map((b, i) => (
        <rect key={i} x={(flip ? width - b.x1 : b.x0) + 0.5} y={height - b.h} width={Math.max(1, b.x1 - b.x0 - 1)} height={b.h}
          fill={b.faint ? 'var(--ib-dim, #8b9a92)' : b.red ? 'var(--ib-red, #d95f5f)' : 'var(--ib-fill, var(--ib-green, #3ddc84))'}
          opacity={b.faint ? 0.35 : 0.8} rx={1} />
      ))}
      {!ranges && <line x1={mid} x2={mid} y1={0} y2={height} stroke="var(--ib-dim, #8b9a92)" strokeDasharray="2 2" opacity={0.7} />}
    </svg>
  )
}
