// Position replay: the pure rules (docs/design_position_replay.md, sections 3, 5 and 6). A single-band
// (Spot) position's bands over time, from its PositionCreated and SnuggleRebalanced events. Complete or
// refused: nothing here ever hands back a partial history.

export type Tf = '5m' | '1h' | '1d'
/** How far back each timeframe's candles reach (BandChart's limits: 288 × 5 min, 336 × 1 h, 180 × 1 d) */
export const TF_REACH_S: Record<Tf, number> = { '5m': 287 * 300, '1h': 335 * 3600, '1d': 179 * 86400 }
/** One candle's length on each timeframe */
export const TF_STEP_S: Record<Tf, number> = { '5m': 300, '1h': 3600, '1d': 86400 }

export interface ReplayEvent { block: number; logIndex: number; lower: number; upper: number }
export interface ReplayRecut extends ReplayEvent { manual: boolean; n: number }
/** `manual` is null for the opening band, else whether the owner made the re-cut */
export interface ReplayBand { from: number; to: number; lower: number; upper: number; manual: boolean | null }
export type Replay = { ok: true; bands: ReplayBand[] } | { ok: false; why: string }

export const STILL_INDEXING = "this position's history is still being indexed, try again in a few minutes"

/**
 * created: the PositionCreated row; recuts: its SnuggleRebalanced rows in any order;
 * expectedN: the position's re-cut count (getPosition's totalRebalances while open, the box's
 * published count once closed); end: unix seconds the last band runs to (now, or the close);
 * times: unix seconds by block number.
 */
export function replayBands(created: ReplayEvent | null, recuts: ReplayRecut[], expectedN: number,
  end: number, times: Map<number, number>): Replay {
  if (!created) return { ok: false, why: STILL_INDEXING }
  const rs = [...recuts].sort((a, b) => a.block - b.block || a.logIndex - b.logIndex)
  // the count proves the rows: 1, 2, … N with no gap and no repeat, and N is the position's own
  if (rs.length !== expectedN) return { ok: false, why: STILL_INDEXING }
  for (let i = 0; i < rs.length; i++) if (rs[i].n !== i + 1) return { ok: false, why: STILL_INDEXING }
  if (rs.length && (rs[0].block < created.block || (rs[0].block === created.block && rs[0].logIndex < created.logIndex))) {
    return { ok: false, why: STILL_INDEXING }
  }
  const at = (b: number) => times.get(b)
  const steps: { t: number | undefined; e: ReplayEvent; manual: boolean | null }[] = [
    { t: at(created.block), e: created, manual: null },
    ...rs.map((r) => ({ t: at(r.block), e: r as ReplayEvent, manual: r.manual })),
  ]
  if (steps.some((s) => s.t == null)) return { ok: false, why: "could not read this position's history, try again" }
  const bands: ReplayBand[] = []
  for (let i = 0; i < steps.length; i++) {
    const from = steps[i].t!, to = i + 1 < steps.length ? steps[i + 1].t! : end
    if (!(to >= from)) return { ok: false, why: "could not read this position's history, try again" }
    bands.push({ from, to, lower: steps[i].e.lower, upper: steps[i].e.upper, manual: steps[i].manual })
  }
  return { ok: true, bands }
}

/** The timeframe whose candles reach back to the opening, chosen from the time since it; null past 1d's reach */
export function replayTf(opened: number, now: number): Tf | null {
  const age = now - opened
  if (age <= TF_REACH_S['5m']) return '5m'
  if (age <= TF_REACH_S['1h']) return '1h'
  if (age <= TF_REACH_S['1d']) return '1d'
  return null
}

/** The band holding at time t (the last one started at or before t), or -1 before the first */
export function bandAt(bands: ReplayBand[], t: number): number {
  let k = -1
  for (let i = 0; i < bands.length; i++) if (bands[i].from <= t) k = i
  return k
}
