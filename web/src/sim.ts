/** The simulator's engine: replays a band over a pool's recorded history the way the vault
 *  behaves. A port of up_keeper/report.py `simulate` with policy "park" (the snuggle: when
 *  the price has been out of the band for the rebalance delay, the whole position is
 *  re-minted single-sided against the price, with no swap) and of the tick helpers it uses
 *  (up_keeper/tickmath.py). The two must give the same answer on the same history:
 *  `node sim.test.mjs` replays a recorded fixture through this file and compares it with
 *  what the Python engine returned (tests/gen_sim_fixture.py writes the fixture).
 *
 *  The history is the file scripts/sim_history.py publishes per pool (sim/<pool>.json): one
 *  row per 5 minutes with the columns below. Plain bands only: no curve, bid-ask or limit
 *  shapes, no stop or panic sell. */

/** ts, tick, L, sL, rRate, pFin, f0, f1, usd0, usd1, up — see scripts/sim_history.py */
export type SimRow = [number, number, number, number | null, number | null, number | null, number | null, number | null, number, number, number]
export interface SimHist {
  v: number; pool: string; generated: number; step: number; cols: string[]
  meta: { token0: string; token1: string; sym0: string | null; sym1: string | null; dec0: number; dec1: number; tickSpacing: number; gauged: boolean; fee: number | null }
  rows: SimRow[]
}
export interface SimOpts {
  /** band width in tick spacings */
  widthSpacings: number
  sizeUsd: number
  /** the position's rebalance delay: out of range this long before the keeper moves it */
  delayS: number
  /** first and last sample used (unix seconds); default: the whole file */
  startTs?: number
  endTs?: number
  /** the keeper's rolling-24h cap on moves per position; null = none */
  maxRebDay?: number | null
  /** on a gauged pool: true = staked, earns UP emissions (the vault's default); false = earns
   *  the swap fees instead. Ignored on a pool with no gauge, which earns swap fees. */
  staked?: boolean
}
export interface SimResult {
  days: number
  /** what the position is worth at the end, and what holding the two entry amounts would be */
  finalUsd: number; hodlUsd: number
  emissionsUsd: number
  /** swap fees credited to the result (0 for a staked position on a gauged pool) */
  feesUsd: number
  /** what the band would have earned in swap fees out of the gauge */
  feesIfUnstakedUsd: number
  /** emissions + credited fees + (final - hold): the result against holding, before keeper gas and IBEX's fees */
  netUsd: number
  inRangePct: number
  rebalances: number
  /** times the price left the band: each is a keeper tracking call, whether or not a move followed */
  exits: number
  /** intervals whose fee reading hit the ceiling (1% of the deposit per interval) and was cut to it */
  feeCappedIntervals: number
  /** false when most tick-moving in-range intervals were fully staked: feesIfUnstakedUsd is then a floor */
  feesIfUnstakedMeasurable: boolean
  /** time-weighted share of the in-range book this position would have been, in percent */
  bookSharePct: number
  /** every band the position held: [from ts, lower tick, upper tick] */
  bands: [number, number, number][]
  /** first and last sample used */
  fromTs: number; toTs: number
}

const SECS_DAY = 86400
/** a gap between samples is capped at this (report.MAX_DT) */
const MAX_DT = 300
/** ceiling on one interval's fee reading, as a fraction of the deposit (report.MAX_FEE_FRAC_PER_INTERVAL) */
const MAX_FEE_FRAC_PER_INTERVAL = 0.01
/** the keeper's rolling-24h cap (vaultkeeper MAX_REBALANCES_PER_DAY) */
export const MAX_REBALANCES_PER_DAY = 8

// ---- tick helpers (up_keeper/tickmath.py)
const snap = (tick: number, spacing: number) => Math.floor(tick / spacing) * spacing
const roundWidth = (w: number, spacing: number) => Math.max(Math.floor(w / spacing) * spacing, spacing)
const sqrtRatio = (tick: number) => 1.0001 ** (tick / 2)

/** The band the vault mints around a tick (TickMath.calculateCenteredRange). */
export function centeredRange(tick: number, spacing: number, widthTicks: number): [number, number] {
  const w = roundWidth(widthTicks, spacing)
  const lo = snap(tick, spacing) - Math.floor((w / spacing - 1) / 2) * spacing
  return [lo, lo + w]
}

/** The single-sided band placed against the price after it left [posLower, posUpper). */
export function snuggleRange(tick: number, spacing: number, widthTicks: number, posLower: number): [number, number] {
  const w = roundWidth(widthTicks, spacing)
  if (tick < posLower) {                 // price fell below the band: all token0, band above the price
    const lo = snap(tick, spacing) + spacing
    return [lo, lo + w]
  }
  let hi = snap(tick, spacing)           // price rose above it: all token1, band below the price
  if (hi >= tick) hi -= spacing          // on-grid tick: the contract steps one spacing down
  return [hi - w, hi]
}

/** (amount0, amount1) in raw units for liquidity L in [ta, tb) at `tick`. */
function positionAmounts(L: number, tick: number, ta: number, tb: number): [number, number] {
  const sa = sqrtRatio(ta), sb = sqrtRatio(tb)
  if (tick < ta) return [L * (1 / sa - 1 / sb), 0]
  if (tick >= tb) return [0, L * (sb - sa)]
  const sp = sqrtRatio(tick)
  return [L * (1 / sp - 1 / sb), L * (sp - sa)]
}
const posValueT1 = (L: number, tick: number, ta: number, tb: number) => {
  const [a0, a1] = positionAmounts(L, tick, ta, tb)
  return a1 + a0 * 1.0001 ** tick
}
function liquidityForValue(valueT1: number, tick: number, ta: number, tb: number): number {
  const unit = posValueT1(1, tick, ta, tb)
  return unit > 0 ? valueT1 / unit : 0
}

/** Replay one band over the history. null when there is too little history in the window or
 *  the pool's token1 has no dollar price at the first sample. */
export function simulate(h: SimHist, o: SimOpts): SimResult | null {
  const { dec0, dec1, tickSpacing: tsSp, gauged } = h.meta
  const rows = h.rows.filter((r) => (o.startTs == null || r[0] >= o.startTs) && (o.endTs == null || r[0] <= o.endTs))
  if (rows.length < 2) return null
  const maxReb = o.maxRebDay === undefined ? MAX_REBALANCES_PER_DAY : o.maxRebDay
  const staked = gauged && o.staked !== false
  const w = o.widthSpacings * tsSp

  /** dollars per raw-unit-scaled token1 at a row: its own price, else off token0's through this pool's tick */
  const t1Usd = (r: SimRow) => {
    if (r[9] > 0) return r[9]
    if (r[8] > 0) {
      const t1PerT0 = 1.0001 ** r[1] * 10 ** (dec0 - dec1)
      return t1PerT0 > 0 ? r[8] / t1PerT0 : 0
    }
    return 0
  }

  const first = rows[0]
  const p1 = t1Usd(first)
  if (p1 <= 0) return null
  const tick0 = first[1]
  let [lo, hi] = centeredRange(tick0, tsSp, w)
  let L = liquidityForValue(o.sizeUsd / p1 * 10 ** dec1, tick0, lo, hi)
  const [h0, h1] = positionAmounts(L, tick0, lo, hi)   // the hold benchmark: the entry amounts
  const bands: [number, number, number][] = [[first[0], lo, hi]]

  let emissionsUsd = 0, feesUsd = 0, feesAltUsd = 0, shareS = 0
  let feeCapped = 0, feeMoving = 0, feeMovingStaked = 0
  let rebalances = 0, exits = 0, inRangeS = 0, totalS = 0
  let outSince: number | null = null
  let rebTimes: number[] = []

  let prev = first
  for (let i = 1; i < rows.length; i++) {
    const rec = rows[i]
    const gap = rec[0] - prev[0]
    const dt = Math.min(gap, MAX_DT)
    if (dt <= 0) { prev = rec; continue }
    const tick = prev[1]
    totalS += dt
    if (lo <= tick && tick < hi) {
      outSince = null
      inRangeS += dt
      const poolL = prev[2]
      const sL = prev[3] ?? 0, rr = prev[4] ?? 0, upUsd = prev[10]
      // a gauge keeps its last reward rate after the period ends while paying nothing
      const dtE = prev[5] != null ? Math.max(0, Math.min(dt, prev[5] - prev[0])) : dt
      if (sL + L > 0 && rr > 0 && upUsd > 0 && dtE > 0) emissionsUsd += rr * dtE * (L / (sL + L)) / 1e18 * upUsd
      // swap fees only where the price was inside the band at BOTH ends of the interval: fee
      // growth is pool-wide and cannot say where a fee was earned
      if (lo <= rec[1] && rec[1] < hi) {
        let f = 0
        if (L > 0 && poolL > 0) {
          const share = poolL * (L / (poolL + L))        // the pool's take over the interval, times our cut of it
          if (rec[6] != null && prev[8] > 0) f += rec[6] * share / 10 ** dec0 * prev[8]
          if (rec[7] != null && prev[9] > 0) f += rec[7] * share / 10 ** dec1 * prev[9]
          f *= dt / gap                                   // a recorder outage is pro-rated, not credited whole
        }
        const ceiling = o.sizeUsd * MAX_FEE_FRAC_PER_INTERVAL
        if (f > ceiling) { feeCapped++; f = ceiling }
        feesAltUsd += f
        if (!gauged) feesUsd += f
        if (rec[1] !== tick) {
          feeMoving++
          // Python compares the two exact integers; the rows carry 7 significant digits, so a book
          // staked to within one part in ten million counts as fully staked here too
          if (prev[3] != null && prev[3] === poolL) feeMovingStaked++
        }
      }
      if (poolL + L > 0) shareS += (L / (poolL + L)) * dt
    } else {
      const cur = rec[1]
      if (outSince === null) { outSince = prev[0]; exits++ }   // tracking starts at the first out-of-range sample
      rebTimes = rebTimes.filter((t) => rec[0] - t < SECS_DAY)
      const gated = rec[0] - outSince < o.delayS                // vault: DelayNotMet
        || (maxReb != null && rebTimes.length >= maxReb)        // keeper cap
      // only when the CURRENT tick is out of the band too, and the new band differs from the old
      if (!gated && (cur < lo || cur >= hi)) {
        const [nlo, nhi] = snuggleRange(cur, tsSp, w, lo)
        if (nlo !== lo || nhi !== hi) {
          const v = posValueT1(L, cur, lo, hi)
          lo = nlo; hi = nhi
          L = liquidityForValue(v, cur, lo, hi)
          rebalances++
          rebTimes.push(rec[0])
          outSince = null
          bands.push([rec[0], lo, hi])
        }
      }
    }
    prev = rec
  }

  const last = rows[rows.length - 1]
  const p1End = t1Usd(last) || p1
  const finalUsd = posValueT1(L, last[1], lo, hi) / 10 ** dec1 * p1End
  const hodlUsd = (h1 + h0 * 1.0001 ** last[1]) / 10 ** dec1 * p1End
  // a staked position on a gauged pool earns emissions instead of swap fees; unstaked, the fees instead
  const credited = gauged ? (staked ? emissionsUsd : feesAltUsd) : emissionsUsd + feesUsd
  return {
    days: totalS ? totalS / SECS_DAY : 1,
    finalUsd, hodlUsd,
    emissionsUsd: gauged && !staked ? 0 : emissionsUsd,
    feesUsd: gauged ? (staked ? 0 : feesAltUsd) : feesUsd,
    feesIfUnstakedUsd: feesAltUsd,
    netUsd: credited + (finalUsd - hodlUsd),
    inRangePct: totalS ? 100 * inRangeS / totalS : 0,
    rebalances, exits,
    feeCappedIntervals: feeCapped,
    feesIfUnstakedMeasurable: !(feeMoving > 0 && feeMovingStaked * 2 > feeMoving),
    bookSharePct: inRangeS ? 100 * shareS / inRangeS : 100,
    bands, fromTs: first[0], toTs: last[0],
  }
}
