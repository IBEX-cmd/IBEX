// The Simulate panel on a pool's page (2026-11-29): replays one band over the pool's recorded
// history in the browser (sim.ts, a port of the box's yield model) and says what it would
// have done against simply holding the two tokens. The history is the per-pool file the box
// publishes (scripts/sim_history.py). Display only: nothing here reads a wallet or sends a
// transaction.
import { useEffect, useMemo, useRef, useState } from 'react'
import { simulate, type SimHist, type SimResult, type SimRow } from './sim'
import { centredWidth } from './zap'
import { FACTS } from './chainfacts'
import type { PoolGas, VaultPool } from './vaultdata'

const SIM_BASE = `${FACTS.blob}sim/`
const COLS = 'ts,tick,L,sL,rRate,pFin,f0,f1,usd0,usd1,up'
/** the vault's own cap on a band's width (maxRangeWidthBps) */
const WIDTH_MAX_BPS = 24000
/** a pool's usable ticks end here; a sample at the bound is not a price */
const MAX_TICK = 887272
const AMOUNT_MAX = 1e9
/** the box publishes a pool's history four times a day; a file whose last sample is older than this is stale */
const STALE_S = 86400
const SPANS = [{ d: 1, label: '1 day' }, { d: 3, label: '3 days' }, { d: 5, label: '5 days' }, { d: 7, label: '7 days' }, { d: 14, label: '14 days' }, { d: 30, label: '30 days' }]
const DELAYS = [{ s: 0, label: 'No delay' }, { s: 300, label: '5 min' }, { s: 900, label: '15 min' }, { s: 3600, label: '1 hour' }, { s: 14400, label: '4 hours' }, { s: 86400, label: '24 hours' }]

/** A band the simulated position held, in ticks, for the chart: from / to in unix seconds. */
export interface SimBand { from: number; to: number; lower: number; upper: number }

/** The published history of one pool, or null when there is none or it is not the shape this
 *  build reads. Every row is checked: the engine must never be handed a malformed number. */
async function fetchHist(vp: VaultPool, signal: AbortSignal): Promise<SimHist | null> {
  // the box publishes histories for the pools in its pools.json (scripts/sim_history.py): every
  // gauged up. pool and every Uniswap V3 candidate, so a community up. or V3 pool can have one.
  // A community V4 pool cannot: its facade is never in pools.json (the recorder keeps its community
  // entries out). Asking for one would only log a 404 in the console (Verify, 2026-12-06).
  if (vp.community && vp.venue === 'v4') return null
  const pool = vp.pool
  const r = await fetch(`${SIM_BASE}${pool.toLowerCase()}.json`, { signal })
  if (r.status === 404) return null
  if (!r.ok) throw new Error(`history ${r.status}`)
  const j = await r.json() as SimHist
  const m = j?.meta
  if (j?.v !== 1 || !Array.isArray(j.cols) || j.cols.join(',') !== COLS || !Array.isArray(j.rows) || !m) return null
  if (typeof j.pool !== 'string' || j.pool.toLowerCase() !== pool.toLowerCase()) return null
  // the file must describe THIS pool as the site knows it: the width typed here is turned into
  // spacings with the site's spacing, and amounts are scaled with the site's decimals
  const same = (a: unknown, b: string) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase()
  if (m.tickSpacing !== vp.tickSpacing || m.dec0 !== vp.token0.decimals || m.dec1 !== vp.token1.decimals || m.gauged !== vp.gauged
    || !same(m.token0, vp.token0.addr) || !same(m.token1, vp.token1.addr)) throw new Error('it does not match this pool')
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
  // an optional column: empty, or a number that is not negative (a negative fee step would be credited as negative income)
  const opt = (v: unknown) => v === null || (num(v) && v >= 0)
  let last = 0
  const rows: SimRow[] = []
  for (const x of j.rows as unknown[]) {
    if (!Array.isArray(x) || x.length !== 11) return null
    const ok = num(x[0]) && Number.isInteger(x[1]) && Math.abs(x[1]) < MAX_TICK && num(x[2]) && x[2] > 0 && opt(x[3]) && opt(x[4]) && opt(x[5]) && opt(x[6]) && opt(x[7])
      && num(x[8]) && x[8] >= 0 && num(x[9]) && x[9] >= 0 && num(x[10]) && x[10] >= 0 && x[0] > last
    if (!ok) return null
    last = x[0]
    rows.push(x as SimRow)
  }
  return rows.length >= 2 ? { ...j, rows } : null
}

const usd = (v: number) => {
  const a = Math.abs(v)
  return `${v < 0 ? '−' : ''}$${a.toLocaleString(undefined, { minimumFractionDigits: a < 100 ? 2 : 0, maximumFractionDigits: a < 100 ? 2 : 0 })}`
}
const signed = (v: number) => (v >= 0 ? '+' : '') + usd(v)
const day = (ts: number) => new Date(ts * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
const pct = (v: number) => `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(Math.abs(v) < 10 ? 2 : 1)}%`

export default function Simulator({ vp, gas, entryBps, exitBps, feesKnown, feesLoading, defaultWidthBps, defaultDelayS, onBands }: {
  vp: VaultPool
  /** the pool's metered keeper gas per move, from the band file; undefined = no gas line */
  gas?: PoolGas
  /** IBEX's fees as this visitor is charged them */
  entryBps: number; exitBps: number
  /** false while the vault's fees could not be read: the panel then says so and leaves them out */
  feesKnown: boolean
  /** true until the first fee read has landed: "still being read" is said then, not "could not be read" */
  feesLoading?: boolean
  /** where the controls start: the balanced card's band when the pool has one */
  defaultWidthBps?: number; defaultDelayS?: number
  /** every band the simulated position held, for the chart; null when there is no result */
  onBands: (b: SimBand[] | null) => void
}) {
  const [hist, setHist] = useState<SimHist | null | undefined>(undefined)   // undefined = loading
  const [err, setErr] = useState('')
  const [days, setDays] = useState(7)
  const [widthPct, setWidthPct] = useState(() => String((defaultWidthBps ?? 1000) / 100))
  const [delayS, setDelayS] = useState(defaultDelayS ?? 900)
  // The recommendations can load after the simulator opens: their width and delay are taken when they arrive,
  // each only while the visitor has not set that field himself. Without this the same link started at 10%
  // or at the pool's own width, by which file loaded first.
  const touched = useRef({ width: false, delay: false })
  useEffect(() => { if (defaultWidthBps != null && !touched.current.width) setWidthPct(String(defaultWidthBps / 100)) }, [defaultWidthBps])
  useEffect(() => { if (defaultDelayS != null && !touched.current.delay) setDelayS(defaultDelayS) }, [defaultDelayS])
  const [amount, setAmount] = useState('1000')
  const [staked, setStaked] = useState(true)
  const [more, setMore] = useState(false)

  useEffect(() => {
    const ctl = new AbortController()
    setHist(undefined); setErr('')
    fetchHist(vp, ctl.signal).then((h) => { if (!ctl.signal.aborted) setHist(h) })
      .catch((e) => { if (!ctl.signal.aborted) { setHist(null); setErr(String((e as Error)?.message ?? e).slice(0, 80)) } })
    return () => ctl.abort()
  }, [vp])

  const widthBps = Number(widthPct) * 100
  const size = Number(amount)
  const widthOk = Number.isFinite(widthBps) && widthBps > 0 && widthBps <= WIDTH_MAX_BPS
  const sizeOk = Number.isFinite(size) && size >= 1 && size <= AMOUNT_MAX
  // the band the deposit form would mint for this width: whole spacings, an odd count when narrow
  const ticks = widthOk ? centredWidth(Math.max(widthBps, vp.tickSpacing), vp.tickSpacing, WIDTH_MAX_BPS) : 0
  const spacings = ticks / vp.tickSpacing

  // the periods this pool's history can cover; the one in use is always one of those offered, so
  // the control never shows a period the replay is not using (a newly listed pool has a short file)
  const span = hist ? (hist.rows[hist.rows.length - 1][0] - hist.rows[0][0]) / 86400 : 0
  const offered = SPANS.filter((s) => s.d <= Math.max(1, Math.ceil(span)))
  const useDays = offered.some((s) => s.d === days) ? days : offered[offered.length - 1].d

  const out = useMemo(() => {
    if (!hist || !widthOk || !sizeOk || spacings < 1) return null
    const end = hist.rows[hist.rows.length - 1][0]
    const startTs = end - useDays * 86400
    const r: SimResult | null = simulate(hist, { widthSpacings: spacings, sizeUsd: size, delayS, startTs, staked })
    if (!r) return null
    // keeper gas the way the band file prices it: a move is a tracking call plus the re-cut, an
    // exit that came back by itself is two tracking calls
    const wobbles = Math.max(r.exits - r.rebalances, 0)
    const gasUsd = gas ? (r.rebalances * (gas.rebalance_gas + gas.track_gas) + wobbles * 2 * gas.track_gas) * gas.gwei * 1e9 * gas.eth_usd / 1e18 : null
    // IBEX's fees: entry on what the deposit takes, exit on the principal the close pays out
    const entryUsd = size * entryBps / 1e4, exitUsd = r.finalUsd * exitBps / 1e4
    // swap fees paid in a token while it had no dollar price in the record are left out of the income
    // (the engine and the band cards alike). When fees are what this run earns, say which token and
    // for how much of the period: any unpriced sample counts, since each one drops that side's fee
    let no0 = 0, no1 = 0, n = 0
    if (!hist.meta.gauged || !staked) {
      for (const x of hist.rows) if (x[0] >= startTs) { n++; if (!(x[8] > 0)) no0++; if (!(x[9] > 0)) no1++ }
    }
    const unpriced = [{ sym: vp.token0.symbol, share: n ? no0 / n : 0 }, { sym: vp.token1.symbol, share: n ? no1 / n : 0 }].filter((u) => u.share > 0)
    return { r, gasUsd, entryUsd, exitUsd, unpriced, after: r.netUsd - (gasUsd ?? 0) - entryUsd - exitUsd }
  }, [hist, vp, widthOk, sizeOk, spacings, size, delayS, useDays, staked, gas, entryBps, exitBps])

  // the bands go up to the chart; cleared when the panel closes or there is no result
  useEffect(() => {
    if (!out) { onBands(null); return }
    const b = out.r.bands
    onBands(b.map(([from, lower, upper], i) => ({ from, to: i + 1 < b.length ? b[i + 1][0] : out.r.toTs, lower, upper })))
  }, [out, onBands])
  useEffect(() => () => onBands(null), [onBands])

  if (hist === undefined) return <div className="simbox dim">Loading this pool&apos;s recorded history…</div>
  if (hist === null) {
    return <div className="simbox dim">{/does not match/.test(err) ? 'The published history does not match this pool as the site lists it, so it is not used.'
      : err ? `The recorded history could not be loaded (${err}). Try again in a minute.` : 'No recorded history is published for this pool yet, so there is nothing to replay.'}</div>
  }
  const r = out?.r
  const income = r ? r.emissionsUsd + r.feesUsd : 0
  const vsHold = r ? r.finalUsd - r.hodlUsd : 0
  const lastTs = hist.rows[hist.rows.length - 1][0]
  const stale = Date.now() / 1000 - lastTs > STALE_S
  const gasKnown = out?.gasUsd != null
  return (
    <div className="simbox">
      <div className="simrow">
        <label>Period
          <select value={useDays} onChange={(e) => setDays(Number(e.target.value))}>
            {offered.map((s) => <option key={s.d} value={s.d}>{s.label}</option>)}
          </select>
        </label>
        <label>Band width %
          <input value={widthPct} inputMode="decimal" onChange={(e) => { touched.current.width = true; setWidthPct(e.target.value.trim()) }} aria-invalid={!widthOk} />
        </label>
        <label>Rebalance delay
          <select value={delayS} onChange={(e) => { touched.current.delay = true; setDelayS(Number(e.target.value)) }}>
            {DELAYS.map((d) => <option key={d.s} value={d.s}>{d.label}</option>)}
          </select>
        </label>
        <label>Amount $
          <input value={amount} inputMode="decimal" onChange={(e) => setAmount(e.target.value.trim())} aria-invalid={!sizeOk} />
        </label>
        {hist.meta.gauged && (
          <label>Earn
            <select value={staked ? 'up' : 'fees'} onChange={(e) => setStaked(e.target.value === 'up')}>
              <option value="up">UP emissions</option>
              <option value="fees">Swap fees</option>
            </select>
          </label>
        )}
      </div>
      {!widthOk && <div className="warn simnote">Enter a band width between {(vp.tickSpacing / 100).toFixed(vp.tickSpacing >= 100 ? 0 : 2)}% and {WIDTH_MAX_BPS / 100}%.</div>}
      {!sizeOk && <div className="warn simnote">Enter an amount between $1 and ${AMOUNT_MAX.toLocaleString()}.</div>}
      {widthOk && sizeOk && !r && <div className="dim simnote">Not enough recorded history in that window to replay this band.</div>}
      {r && out && (
        <>
          <div className="simresult">
            Over {r.days < 1 ? `${(r.days * 24).toFixed(1)} hours` : `${r.days.toFixed(r.days < 10 ? 1 : 0)} days`} ({day(r.fromTs)} to {day(r.toTs)}), {usd(size)} in a {(ticks / 100).toFixed(ticks >= 1000 ? 0 : 1)}% band would be{' '}
            <b>{usd(r.finalUsd + income)}</b> with its income, against <b>{usd(r.hodlUsd)}</b> for just holding the two tokens:{' '}
            <b className={r.netUsd >= 0 ? 'ok' : 'warn'}>{signed(r.netUsd)} ({pct(100 * r.netUsd / size)})</b>
            <span className="dim"> · {
              feesKnown && gasKnown ? <>after keeper gas and IBEX&apos;s fees <b className={out.after >= 0 ? 'ok' : 'warn'}>{signed(out.after)}</b></>
                : feesKnown ? <>after IBEX&apos;s fees <b className={out.after >= 0 ? 'ok' : 'warn'}>{signed(out.after)}</b> (keeper gas is not known for this pool and is not taken off)</>
                  : gasKnown ? <>after keeper gas <b className={out.after >= 0 ? 'ok' : 'warn'}>{signed(out.after)}</b> (IBEX&apos;s fees {feesLoading ? 'are still being read' : 'could not be read right now'} and are not taken off)</>
                    : <>keeper gas is not known for this pool and IBEX&apos;s fees {feesLoading ? 'are still being read' : 'could not be read right now'}: neither is taken off</>
            }</span>
            {' '}<button className="linkbtn" onClick={() => setMore(!more)} aria-expanded={more}>{more ? 'Hide detail' : 'Detail'}</button>
          </div>
          {/* what qualifies the figure above stays next to it, not behind Detail */}
          {stale && <div className="warn simnote">This pool&apos;s recorded history ends on {day(lastTs)}: the replay covers the days up to then, not up to today.</div>}
          {r.days < 1 && <div className="warn simnote">Only {(r.days * 24).toFixed(1)} hours of history are recorded for this pool so far: too short to judge a band by.</div>}
          {r.bookSharePct >= 5 && <div className="warn simnote">This amount would be {r.bookSharePct.toFixed(0)}% of the liquidity in range: the result is less reliable at that size{r.bookSharePct >= 50 ? ', and a deposit this large would itself change the pool' : ''}.</div>}
          {r.feeCappedIntervals > 0 && <div className="warn simnote">{r.feeCappedIntervals} fee reading{r.feeCappedIntervals === 1 ? '' : 's'} looked implausible and {r.feeCappedIntervals === 1 ? 'was' : 'were'} cut to 1% of the deposit.</div>}
          {hist.meta.gauged && !staked && !r.feesIfUnstakedMeasurable && <div className="warn simnote">Most of this pool&apos;s liquidity is staked, so its swap fees could not be measured: the income shown is a floor.</div>}
          {out.unpriced.map((u) => (
            <div key={u.sym} className="warn simnote">Swap fees paid in {u.sym} had no dollar price for {u.share >= 1 ? 'all' : u.share < 0.01 ? 'under 1%' : `${Math.round(u.share * 100)}%`} of this period and are left out there, so the income shown is low.</div>
          ))}
          {more && (
            <div className="simdetail dim">
              <span>Income {usd(income)} ({hist.meta.gauged && staked ? 'UP emissions' : 'swap fees'})</span>
              <span>Position against holding {signed(vsHold)}</span>
              <span>{r.rebalances} rebalance{r.rebalances === 1 ? '' : 's'} · in range {r.inRangePct.toFixed(0)}% of the time</span>
              <span>Keeper gas {out.gasUsd == null ? 'not known for this pool' : `≈ ${usd(out.gasUsd)}`}</span>
              {feesKnown
                ? <span>IBEX fees ≈ {usd(out.entryUsd + out.exitUsd)}{entryBps + exitBps > 0 ? ` (${entryBps / 100}% in, ${exitBps / 100}% out)` : ''}</span>
                : feesLoading ? <span>Reading IBEX&apos;s fees…</span>
                  : <span className="warn">IBEX&apos;s fees could not be read right now: reload to see them</span>}
            </div>
          )}
        </>
      )}
      <div className="dim simnote">
        A replay of this pool&apos;s recorded history in 5-minute steps, with the keeper&apos;s rebalances as the vault makes them; the purple
        boxes on the chart are the bands the position held. Income is an estimate; a plain band only (no shapes, no stop). The past is
        not a forecast.
      </div>
    </div>
  )
}
