// Price chart with the user's band drawn on it (2026-09-06).
// Candles come from GeckoTerminal's public OHLCV endpoint (keyless, CORS-open,
// covers Robinhood Chain); the band edges and the live price come from the
// chain through the same numbers the range bar uses, so the two never
// disagree. One instance is mounted at a time — the pool the user opened.
import { useEffect, useRef, useState } from 'react'
import {
  CandlestickSeries, ColorType, createChart, HistogramSeries, LineStyle,
  type IChartApi, type IPriceLine, type IPrimitivePaneRenderer, type IPrimitivePaneView,
  type ISeriesApi, type ISeriesPrimitive, type SeriesAttachedParameter, type Time,
} from 'lightweight-charts'
import {
  priceLabel, pricePrecision, quoteInToken0, shownPrice, STRATEGY_BIDASK, STRATEGY_CURVE, STRATEGY_LIMIT, STRATEGY_SPOT, tickToPrice,
  type VaultPool, type VaultPosition,
} from './vaultdata'
import type { ShapeRange } from './shapes'
import { bandAt, type ReplayBand, type Tf } from './replay'
import { chartColours, FACTS } from './chainfacts'
/** GeckoTerminal path + how many candles: a day of 5m, two weeks of 1h, half a year of 1d */
const TF: Record<Tf, { path: string; limit: number }> = {
  '5m': { path: 'minute?aggregate=5', limit: 288 },
  '1h': { path: 'hour?aggregate=1', limit: 336 },
  '1d': { path: 'day?aggregate=1', limit: 180 },
}
const GECKO = `https://api.geckoterminal.com/api/v2/networks/${FACTS.gecko}/pools`
const REFRESH_MS = 60_000

const GREEN = '#3ddc84', GREEN_DIM = '#1f7a4c', WARN = '#e0b341', RED = '#d95f5f'
// the band a position holds, its edge lines and tags, and the "now" line follow the page's chain; with none set they are
// GREEN and GREEN_DIM. Candles, bids and asks, and a limit's sides stay GREEN and RED on every chain.
const { band: BAND, bandDim: BAND_DIM, bandRgb: BAND_RGB, preview: PREVIEW, previewRgb: PREVIEW_RGB, previewWord: PREVIEW_WORD } = chartColours(FACTS)
const DIM = '#8b9a92', LINE = '#1e2b25'

interface Candle { time: Time; open: number; high: number; low: number; close: number; volume: number }
/** last answer per pool+timeframe, so flipping between timeframes does not
 *  spend a fresh GeckoTerminal call each time (module-level: survives remounts) */
const CANDLE_CACHE = new Map<string, { rows: Candle[]; at: number }>()

/** GeckoTerminal quotes its `base` token in the `quote` token. The app shows
 *  each pool in its most money-like token (vaultdata.quoteInToken0), so the
 *  rows are inverted candle by candle (high and low swap) whenever the API's
 *  orientation differs from the shown one. */
async function fetchCandles(vp: VaultPool, tf: Tf, signal: AbortSignal): Promise<Candle[]> {
  const { path, limit } = TF[tf]
  const sep = path.includes('?') ? '&' : '?'
  const r = await fetch(`${GECKO}/${vp.v4Id ?? vp.pool}/ohlcv/${path}${sep}currency=token&limit=${limit}`, { signal })
  if (!r.ok) throw new Error(`GeckoTerminal ${r.status}`)
  const j = await r.json() as {
    data?: { attributes?: { ohlcv_list?: number[][] } }
    meta?: { base?: { address?: string } }
  }
  const base = (j.meta?.base?.address ?? '').toLowerCase()
  // GeckoTerminal quotes its base in its quote: base == token0 means the rows
  // are token1 per token0. Invert whenever that differs from the orientation
  // the app shows for this pool (USDG over WETH over the rest; see shownPrice)
  let rowsAreT1perT0: boolean
  // a Uniswap V4 pool of native ETH: GeckoTerminal names the pool's first currency by the zero address,
  // where the vault and this page hold WETH for it. ETH sorts first in a V4 key, so it is token0.
  const nativeBase = vp.venue === 'v4' && base === '0x0000000000000000000000000000000000000000'
  if (base === vp.token0.addr.toLowerCase() || nativeBase) rowsAreT1perT0 = true
  else if (base === vp.token1.addr.toLowerCase()) rowsAreT1perT0 = false
  else throw new Error('GeckoTerminal pair does not match this pool')
  const invert = rowsAreT1perT0 === quoteInToken0(vp)
  const rows = j.data?.attributes?.ohlcv_list ?? []
  const out: Candle[] = []
  const seen = new Set<number>()
  // the library draws timestamps as UTC and has no timezone setting; shifting
  // them by the viewer's offset is its documented way to a local-time axis
  const shift = -new Date().getTimezoneOffset() * 60
  for (const [t, o, h, l, c, v] of rows) {
    if (!(t > 0) || !(o > 0) || !(h > 0) || !(l > 0) || !(c > 0) || seen.has(t)) continue
    seen.add(t)
    const time = (t + shift) as Time
    out.push(invert
      ? { time, open: 1 / o, high: 1 / l, low: 1 / h, close: 1 / c, volume: v ?? 0 }
      : { time, open: o, high: h, low: l, close: c, volume: v ?? 0 })
  }
  return out.sort((a, b) => (a.time as number) - (b.time as number))   // API is newest-first
}

/** Fills each band's price range across the whole pane, under the candles, and
 *  folds the bands into the autoscale so a band the price has left is still on
 *  screen — the point of the chart is where the price sits relative to it. */
class BandPrimitive implements ISeriesPrimitive<Time> {
  private bands: { lo: number; hi: number; fill: string }[] = []
  private series: ISeriesApi<'Candlestick'> | null = null
  private requestUpdate: (() => void) | null = null
  private readonly view: IPrimitivePaneView = { zOrder: () => 'bottom', renderer: () => this.renderer() }

  attached(p: SeriesAttachedParameter<Time>) {
    this.series = p.series as ISeriesApi<'Candlestick'>
    this.requestUpdate = p.requestUpdate
  }
  detached() { this.series = null; this.requestUpdate = null }
  paneViews() { return [this.view] }
  autoscaleInfo() {
    if (!this.bands.length) return null
    const lo = Math.min(...this.bands.map((b) => b.lo)), hi = Math.max(...this.bands.map((b) => b.hi))
    return { priceRange: { minValue: lo, maxValue: hi } }
  }
  set(bands: { lo: number; hi: number; fill: string }[]) { this.bands = bands; this.requestUpdate?.() }

  private renderer(): IPrimitivePaneRenderer | null {
    const s = this.series
    if (!s || !this.bands.length) return null
    const rects: { top: number; bottom: number; fill: string }[] = []
    for (const b of this.bands) {
      const y1 = s.priceToCoordinate(b.hi), y2 = s.priceToCoordinate(b.lo)
      if (y1 == null || y2 == null) continue
      rects.push({ top: Math.min(y1, y2), bottom: Math.max(y1, y2), fill: b.fill })
    }
    if (!rects.length) return null
    return {
      draw: (target) => target.useBitmapCoordinateSpace(({ context, bitmapSize, verticalPixelRatio }) => {
        for (const r of rects) {
          const top = Math.round(r.top * verticalPixelRatio), bottom = Math.round(r.bottom * verticalPixelRatio)
          context.fillStyle = r.fill
          context.fillRect(0, top, bitmapSize.width, Math.max(1, bottom - top))
        }
      }),
    }
  }
}

/** The simulator's bands: each one covers a stretch of TIME as well as a price range, so the
 *  chart shows where the simulated position sat and every move the keeper would have made.
 *  A band's ends are drawn at the nearest candles: on a daily chart a move inside one day
 *  starts at that day's candle. */
type TimeBand = { from: number; to: number; lo: number; hi: number; fill?: string; stroke?: string; mark?: string; minW?: number }
class SimPrimitive implements ISeriesPrimitive<Time> {
  private bands: TimeBand[] = []
  private times: number[] = []
  private series: ISeriesApi<'Candlestick'> | null = null
  private chart: IChartApi | null = null
  private requestUpdate: (() => void) | null = null
  private readonly view: IPrimitivePaneView = { zOrder: () => 'bottom', renderer: () => this.renderer() }

  attached(p: SeriesAttachedParameter<Time>) {
    this.series = p.series as ISeriesApi<'Candlestick'>
    this.chart = p.chart as IChartApi
    this.requestUpdate = p.requestUpdate
  }
  detached() { this.series = null; this.chart = null; this.requestUpdate = null }
  paneViews() { return [this.view] }
  autoscaleInfo() {
    if (!this.bands.length) return null
    return { priceRange: { minValue: Math.min(...this.bands.map((b) => b.lo)), maxValue: Math.max(...this.bands.map((b) => b.hi)) } }
  }
  /** `bands` in shown prices and chart time; `times` = the candles' times, ascending */
  set(bands: TimeBand[], times: number[]) {
    this.bands = bands; this.times = times; this.requestUpdate?.()
  }

  /** the last candle at or before t, clamped to the first */
  private candleAt(t: number): number {
    const ts = this.times
    let a = 0, b = ts.length - 1
    while (a < b) { const m = (a + b + 1) >> 1; if (ts[m] <= t) a = m; else b = m - 1 }
    return ts[a]
  }

  private renderer(): IPrimitivePaneRenderer | null {
    const s = this.series, c = this.chart, ts = this.times
    if (!s || !c || !this.bands.length || !ts.length) return null
    const rects: { x1: number; x2: number; top: number; bottom: number; fill: string; stroke: string; mark?: string }[] = []
    // (minW: a replay band shorter than a candle is still drawn wide enough to see)
    for (const b of this.bands) {
      if (b.to < ts[0] || b.from > ts[ts.length - 1] + 86400) continue   // wholly outside the candles shown
      const x1 = c.timeScale().timeToCoordinate(this.candleAt(b.from) as Time), x2 = c.timeScale().timeToCoordinate(this.candleAt(b.to) as Time)
      const y1 = s.priceToCoordinate(b.hi), y2 = s.priceToCoordinate(b.lo)
      if (x1 == null || x2 == null || y1 == null || y2 == null) continue
      rects.push({ x1, x2: Math.max(x2, x1 + (b.minW ?? 2)), top: Math.min(y1, y2), bottom: Math.max(y1, y2),
        fill: b.fill ?? 'rgba(178,132,255,0.16)', stroke: b.stroke ?? 'rgba(178,132,255,0.75)', mark: b.mark })
    }
    if (!rects.length) return null
    return {
      draw: (target) => target.useBitmapCoordinateSpace(({ context, horizontalPixelRatio, verticalPixelRatio }) => {
        for (const r of rects) {
          const x = Math.round(r.x1 * horizontalPixelRatio), w = Math.max(1, Math.round((r.x2 - r.x1) * horizontalPixelRatio))
          const y = Math.round(r.top * verticalPixelRatio), h = Math.max(1, Math.round((r.bottom - r.top) * verticalPixelRatio))
          context.fillStyle = r.fill
          context.fillRect(x, y, w, h)
          context.strokeStyle = r.stroke
          context.lineWidth = Math.max(1, Math.round(horizontalPixelRatio))
          context.strokeRect(x + 0.5, y + 0.5, w, h)
          if (r.mark) {   // a re-cut: a short tick at the band's start, above it
            context.fillStyle = r.mark
            context.fillRect(x - Math.round(horizontalPixelRatio), Math.max(0, y - Math.round(8 * verticalPixelRatio)),
              Math.max(2, Math.round(3 * horizontalPixelRatio)), Math.round(8 * verticalPixelRatio))
          }
        }
      }),
    }
  }
}

export default function BandChart({ vp, positions, tick, preview, sim, replay }: {
  vp: VaultPool
  positions: VaultPosition[]
  /** live pool tick, null while the pool state is still loading */
  tick: number | null
  /** the deposit form's shape, drawn before it is signed (expert mode) */
  preview?: ShapeRange[] | null
  /** the simulator's bands (ticks, unix seconds), drawn across the time each was held */
  sim?: { from: number; to: number; lower: number; upper: number }[] | null
  /** a position's replay (docs/design_position_replay.md): its bands, the scrubber's time (unix s), the
   *  timeframe to open on; `key` changes when another replay opens */
  replay?: { key: string; bands: ReplayBand[]; at: number; tf: Tf } | null
}) {
  const box = useRef<HTMLDivElement>(null)
  const chart = useRef<IChartApi | null>(null)
  const candles = useRef<ISeriesApi<'Candlestick'> | null>(null)
  const volume = useRef<ISeriesApi<'Histogram'> | null>(null)
  const bands = useRef<BandPrimitive | null>(null)
  const simBands = useRef<SimPrimitive | null>(null)
  const replayBands = useRef<SimPrimitive | null>(null)
  const [replayNote, setReplayNote] = useState<string | null>(null)
  const candleTimes = useRef<number[]>([])
  // bumped whenever the candles on the chart change (a timeframe switch, a refresh, a failed load):
  // what is drawn against candle times is redrawn then, never against the previous timeframe's
  const [candleRev, setCandleRev] = useState(0)
  const lines = useRef<IPriceLine[]>([])
  const fitRef = useRef<() => void>(() => {})
  const capsRef = useRef<() => void>(() => {})
  const touched = useRef(false)   // the user zoomed or dragged: from then on their view wins over refits
  const [viewTouched, setViewTouched] = useState(false)   // shows the reset link
  const resetView = () => { touched.current = false; setViewTouched(false); fitRef.current() }
  const [tf, setTf] = useState<Tf>('1h')
  const [note, setNote] = useState<string>('loading candles…')
  const [lastClose, setLastClose] = useState<number | null>(null)
  // full screen: on a phone the chart is cramped in portrait; this takes the
  // whole screen and, where the browser lets a page ask (Android), turns it
  // sideways. iOS has no element fullscreen, so the button stays hidden there
  // and the user rotates the phone instead.
  const wrap = useRef<HTMLDivElement>(null)
  const [full, setFull] = useState(false)
  const canFull = typeof document !== 'undefined' && typeof document.documentElement.requestFullscreen === 'function'
  useEffect(() => {
    const on = () => {
      const isFull = document.fullscreenElement === wrap.current
      setFull(isFull)
      if (!isFull) { try { (screen.orientation as { unlock?: () => void }).unlock?.() } catch { /* fine */ } }
    }
    document.addEventListener('fullscreenchange', on)
    return () => document.removeEventListener('fullscreenchange', on)
  }, [])
  const toggleFull = async () => {
    const el = wrap.current
    if (!el) return
    if (document.fullscreenElement) { try { await document.exitFullscreen() } catch { /* fine */ } return }
    try { await el.requestFullscreen() } catch { return }
    try { await (screen.orientation as { lock?: (o: string) => Promise<void> }).lock?.('landscape') } catch { /* not allowed here: the user can rotate */ }
  }

  const dec0 = vp.token0.decimals, dec1 = vp.token1.decimals
  const price = tick == null ? null : tickToPrice(tick, dec0, dec1)

  // chart lifecycle: one per mounted pool
  useEffect(() => {
    const el = box.current
    if (!el) return
    const c = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: DIM, fontSize: 11,
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
      },
      grid: { vertLines: { color: LINE }, horzLines: { color: LINE } },
      // linear axis, one version (user, 2026-09-07). A small bottom margin:
      // the deep one that made room for volume was what dragged a token down
      // 8x below zero on a linear axis; volume now overlaps the lowest
      // candles instead, the usual charting look
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.08, bottom: 0.06 } },
      // fixed edges (a pan stops at the first and last candle) and the
      // zoom-out cap (minBarSpacing) are applied in fit(), once candles exist:
      // set on an empty chart, fixed edges throw inside the library's draw loop
      timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false },
      crosshair: { horzLine: { labelBackgroundColor: BAND_DIM }, vertLine: { labelBackgroundColor: BAND_DIM } },
      // the wheel zooms the chart, always (user, 2026-09-07: the click-first
      // version "moved only a tiny bit"; page scrolling over the chart is the
      // accepted cost). Safe now because zoom-out is capped at 'all candles
      // visible' and the edges are fixed, so a stray wheel can no longer
      // bunch the candles. A vertical touch drag still passes through so a
      // phone can scroll past.
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: true, axisDoubleClickReset: true },
    })
    const cs = c.addSeries(CandlestickSeries, {
      upColor: GREEN, downColor: RED, borderVisible: false, wickUpColor: GREEN, wickDownColor: RED,
      // the live pool price is its own line below; the series' last-close line would double it
      lastValueVisible: false, priceLineVisible: false,
    })
    // volume as an overlay along the bottom fifth (a separate pane drew
    // nothing and threw inside the library's draw loop — not pursued)
    const vs = c.addSeries(HistogramSeries, {
      priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false,
    })
    c.priceScale('vol').applyOptions({ scaleMargins: { top: 0.8, bottom: 0 }, visible: false })
    const bp = new BandPrimitive()
    cs.attachPrimitive(bp)
    const sp = new SimPrimitive()
    cs.attachPrimitive(sp)
    const rp = new SimPrimitive()
    cs.attachPrimitive(rp)
    chart.current = c; candles.current = cs; volume.current = vs; bands.current = bp; simBands.current = sp; replayBands.current = rp
    // On a resize (phone rotated, full screen, a tab that was in the
    // background while it loaded — browsers hold ResizeObserver back there, so
    // the chart is still tiny when the candles arrive) the library keeps the
    // bar spacing, and the candles bunch up at the right of the wider pane.
    // Refit whenever the width the candles were last fitted to has changed.
    // The library's own observer applies the new size in the same tick, so
    // the check runs a frame later.
    let fitW = -1
    // a drag on the price axis switches the library's autoscale off for good;
    // a fit is only a fit if it turns it back on (review, 2026-09-07)
    const fit = () => {
      c.priceScale('right').applyOptions({ autoScale: true })
      // the smallest bar spacing is the one that fits every candle in the
      // width, so a wheel zoom-out ends at 'all visible' rather than in
      // blank space (user, 2026-09-07: "the chart looks a bit funny")
      caps()
      c.timeScale().fitContent(); fitW = c.timeScale().width()
    }
    // zoom-out cap + fixed edges, from the current width and candle count;
    // kept current on every resize even when the user owns the view
    const caps = () => {
      const n = cs.data().length, tw = c.timeScale().width()
      if (n > 0 && tw > 0) c.timeScale().applyOptions({ minBarSpacing: Math.max(0.5, tw / n), fixLeftEdge: true, fixRightEdge: true })
    }
    fitRef.current = fit
    capsRef.current = caps
    touched.current = false
    // a wheel zoom, a click or a sideways drag hands the view to the user:
    // refits stop until 'reset view' or a timeframe change
    const mark = () => { if (!touched.current) { touched.current = true; setViewTouched(true) } }
    // a wheel counts only if it moved the view: at the zoom-out cap the
    // library ignores a wheel-out, and a page scroll over the chart must not
    // freeze the automatic fit for nothing (review, 2026-09-07)
    // the library's own wheel listener sits on an inner element and updates
    // the time scale synchronously, so: read the range in the capture phase
    // (before it runs), compare in the bubble phase (after)
    let wheelBefore: { from: number; to: number } | null = null
    const onWheelCapture = () => { wheelBefore = c.timeScale().getVisibleLogicalRange() }
    const onWheel = () => {
      const b = wheelBefore, a = c.timeScale().getVisibleLogicalRange()
      if (!b || !a) return
      const span = Math.max(1, b.to - b.from)
      // more than 1% of the span: a real zoom or pan, not the sub-bar nudge
      // the library makes when it clamps at the cap
      if (Math.abs(a.from - b.from) > 0.01 * span || Math.abs((a.to - a.from) - span) > 0.01 * span) mark()
    }
    el.addEventListener('wheel', onWheelCapture, { passive: true, capture: true })
    el.addEventListener('wheel', onWheel, { passive: true })
    // touch counts only when the chart consumes the gesture — a sideways drag
    // or a pinch. A vertical swipe passes through to the page (vertTouchDrag
    // is off) and must not switch the automatic fit off (review, 2026-09-07)
    let t0: { x: number; y: number } | null = null
    const onTouchStart = (e: TouchEvent) => {
      t0 = { x: e.touches[0].clientX, y: e.touches[0].clientY }
      if (e.touches.length > 1) mark()
    }
    const onTouchMove = (e: TouchEvent) => {
      if (t0 && e.touches.length === 1 && Math.abs(e.touches[0].clientX - t0.x) > Math.abs(e.touches[0].clientY - t0.y)) mark()
    }
    el.addEventListener('mousedown', mark, { passive: true })
    el.addEventListener('touchstart', onTouchStart, { passive: true })
    el.addEventListener('touchmove', onTouchMove, { passive: true })
    const ro = new ResizeObserver(() => requestAnimationFrame(() => {
      if (chart.current !== c) return
      const tw = c.timeScale().width()
      if (tw > 0 && tw !== fitW) { if (touched.current) caps(); else fit() }
    }))
    ro.observe(el)
    return () => {
      ro.disconnect()
      el.removeEventListener('mousedown', mark)
      el.removeEventListener('wheel', onWheelCapture, { capture: true })
      el.removeEventListener('wheel', onWheel)
      el.removeEventListener('touchstart', onTouchStart)
      el.removeEventListener('touchmove', onTouchMove)
      lines.current = []
      chart.current = null; candles.current = null; volume.current = null; bands.current = null; simBands.current = null; replayBands.current = null
      c.remove()
    }
  }, [vp.pool])

  // candles: fetch on mount / timeframe change, then every minute while open
  useEffect(() => {
    const ctl = new AbortController()
    let first = true
    touched.current = false; setViewTouched(false)   // a new timeframe is a new data set: always fit it
    const key = `${vp.pool}:${tf}`
    const load = async () => {
      try {
        // GeckoTerminal rate-limits bursts (a 429 reaches the page as a bare
        // "Failed to fetch"): reuse a recent answer when flipping between
        // timeframes, and give one failed call a second try after a pause
        const hit = CANDLE_CACHE.get(key)
        let rows: Candle[]
        if (first && hit && Date.now() - hit.at < REFRESH_MS) rows = hit.rows
        else {
          try { rows = await fetchCandles(vp, tf, ctl.signal) }
          catch (e) {
            if (ctl.signal.aborted) throw e
            await new Promise((r) => setTimeout(r, 2500))
            if (ctl.signal.aborted) throw e
            rows = await fetchCandles(vp, tf, ctl.signal)
          }
          CANDLE_CACHE.set(key, { rows, at: Date.now() })
        }
        const cs = candles.current, vs = volume.current
        if (!cs || !vs || ctl.signal.aborted) return
        if (!rows.length) { cs.setData([]); vs.setData([]); candleTimes.current = []; setCandleRev((n) => n + 1); setNote('GeckoTerminal has no candles for this pool yet'); return }
        const prec = pricePrecision(rows[rows.length - 1].close)
        cs.applyOptions({ priceFormat: { type: 'price', precision: prec, minMove: 10 ** -prec } })
        cs.setData(rows.map(({ time, open, high, low, close }) => ({ time, open, high, low, close })))
        candleTimes.current = rows.map((r) => r.time as number)
        setCandleRev((n) => n + 1)
        vs.setData(rows.map((r) => ({ time: r.time, value: r.volume, color: r.close >= r.open ? 'rgba(61,220,132,0.35)' : 'rgba(217,95,95,0.35)' })))
        if (!touched.current) fitRef.current()   // every refresh, until the user takes the view over
        else capsRef.current()                   // their view stays; the zoom cap follows the new candle count
        first = false
        setLastClose(rows[rows.length - 1].close)
        setNote('')
      } catch (e) {
        if (ctl.signal.aborted) return
        const msg = String((e as Error)?.message ?? e)
        const why = /Failed to fetch|429/.test(msg) ? 'GeckoTerminal is rate-limiting this address, try again in a minute' : msg.slice(0, 80)
        if (first) {
          // never leave another timeframe's candles under this one's label
          // (and release the fixed edges: on an empty chart they throw)
          chart.current?.timeScale().applyOptions({ fixLeftEdge: false, fixRightEdge: false })
          candles.current?.setData([]); volume.current?.setData([])
          candleTimes.current = []; setCandleRev((n) => n + 1)
          setNote(`candles unavailable — ${why}`)
        } else {
          setNote(`candles not refreshed — ${why}`)   // the earlier candles stay drawn
        }
      }
    }
    void load()
    const id = setInterval(() => { void load() }, REFRESH_MS)
    return () => { ctl.abort(); clearInterval(id) }
  }, [vp, tf])

  // band(s) + live price: redrawn whenever the positions or the pool tick move.
  // A shape draws every range: a curve's shells stacked (the core darkest, each
  // shell lighter — alpha follows liquidity density), a bid-ask's bid green and
  // ask red, a limit red (sell) or green (buy), a tail faint grey; a preview
  // from the deposit form in the chain's preview colour (blue on Robinhood Chain). Edge lines: the band the keeper judges gets
  // max / min; a curve's outermost shell, a bid-ask's second flank and a limit's
  // trigger edge are named as such.
  useEffect(() => {
    const cs = candles.current, bp = bands.current
    if (!cs || !bp) return
    for (const l of lines.current) cs.removePriceLine(l)
    lines.current = []
    const many = positions.length > 1
    // band edges in the shown orientation: when the price is inverted for
    // display, the upper tick becomes the lower shown price, so sort after
    const edges = (lower: number, upper: number) => {
      const a = shownPrice(vp, tickToPrice(lower, dec0, dec1)), b = shownPrice(vp, tickToPrice(upper, dec0, dec1))
      return { lo: Math.min(a, b), hi: Math.max(a, b) }
    }
    const fills: { lo: number; hi: number; fill: string }[] = []
    const line = (price: number, color: string, title: string, style = LineStyle.Solid) =>
      lines.current.push(cs.createPriceLine({ price, color, lineWidth: 1, lineStyle: style, axisLabelVisible: true, title }))
    for (const p of positions) {
      const inRange = tick != null && tick >= p.tickLower && tick < p.tickUpper
      const color = inRange ? BAND_DIM : WARN
      const tag = many ? `#${p.id} ` : ''
      // a V1 band, or a V2 spot band (one range, strategy spot): the band and its two
      // edges. Before 2026-09-10 a V2 spot took the flank branch below: a faint red
      // fill as if it were an ask, and no edge lines (user: "band not showing on the
      // chart", the first V2 position).
      if (!p.ranges || p.strategy === STRATEGY_SPOT) {
        fills.push({ ...edges(p.tickLower, p.tickUpper), fill: inRange ? `rgba(${BAND_RGB},0.13)` : 'rgba(224,179,65,0.11)' })
        const { lo, hi } = edges(p.tickLower, p.tickUpper)
        line(hi, color, `${tag}max`); line(lo, color, `${tag}min`)
        continue
      }
      const shape = p.ranges.filter((r) => r.weightBps !== 0)
      const inv = quoteInToken0(vp)
      // a flank under the SHOWN price is the bid (holds the quote token, green); the
      // contract's sell side (token0 in, above in ticks) is a sell of the base only when
      // the pool is shown the usual way round
      // with both flanks the tick-lower one is the bid whatever the price did since
      // (a bid the price fell through is still the bid); one flank left: below the
      // tick a bid, above it an ask, holding the price unknown (drawn as a bid)
      const isBid = (r: { lower: number; upper: number }) => {
        const tickBid = shape.length === 2 ? r === shape[0] : tick == null ? true : r.upper <= tick ? true : r.lower > tick ? false : true
        return tickBid !== inv
      }
      const sellOfBase = !!p.sellSide !== inv
      for (const r of p.ranges) {
        const e = edges(r.lower, r.upper)
        if (r.weightBps === 0) { fills.push({ ...e, fill: 'rgba(139,154,146,0.10)' }); continue }
        if (p.strategy === STRATEGY_CURVE) {
          // density ∝ weight / width: the core is the densest, every shell out lighter
          const dens = r.weightBps / Math.max(1, r.upper - r.lower)
          const top = Math.max(...shape.map((x) => x.weightBps / Math.max(1, x.upper - x.lower)))
          const a = 0.05 + 0.13 * (dens / top)
          fills.push({ ...e, fill: inRange ? `rgba(${BAND_RGB},${a.toFixed(3)})` : `rgba(224,179,65,${(a * 0.85).toFixed(3)})` })
        } else {
          // green holds the quote (a bid, a buy of the base); red holds the base (an ask, a sell)
          const green = p.strategy === STRATEGY_LIMIT ? !sellOfBase : isBid(r)
          // fully crossed = the price is past the flank on its far side (a tick-bid
          // below the lower edge, a tick-ask above the upper), not merely away from it
          const tickBid = isBid(r) !== inv
          const converted = tick != null && p.strategy === STRATEGY_BIDASK && (tickBid ? tick < r.lower : tick >= r.upper)
          const a = converted ? 0.06 : 0.12
          fills.push({ ...e, fill: green ? `rgba(61,220,132,${a})` : `rgba(217,95,95,${a})` })
        }
      }
      if (p.strategy === STRATEGY_CURVE) {
        const core = shape[0], outer = shape[shape.length - 1]
        const c = edges(core.lower, core.upper)
        line(c.hi, color, `${tag}core max`); line(c.lo, color, `${tag}core min`)
        if (outer !== core) {
          const o = edges(outer.lower, outer.upper)
          line(o.hi, color, `${tag}max`, LineStyle.Dashed); line(o.lo, color, `${tag}min`, LineStyle.Dashed)
        }
      } else if (p.strategy === STRATEGY_LIMIT) {
        const r = shape[0] ?? p.ranges[0]
        const e = edges(r.lower, r.upper)
        // the edge the price must cross for the order to fill: a sell fills when the
        // price rises through its top, a buy when it falls through its bottom
        line(sellOfBase ? e.hi : e.lo, sellOfBase ? RED : GREEN, `${tag}fills at`)
        line(sellOfBase ? e.lo : e.hi, DIM, `${tag}${sellOfBase ? 'sell' : 'buy'} edge`, LineStyle.Dashed)
      } else if (p.strategy === STRATEGY_BIDASK) {
        for (const r of shape) {
          const e = edges(r.lower, r.upper)
          const bid = isBid(r)
          const name = bid ? 'bid' : 'ask'
          line(e.hi, bid ? GREEN_DIM : RED, `${tag}${name} max`); line(e.lo, bid ? GREEN_DIM : RED, `${tag}${name} min`)
        }
      }
    }
    if (preview && preview.length) {
      for (const r of preview) fills.push({ ...edges(r.lower, r.upper), fill: `rgba(${PREVIEW_RGB},${(0.05 + 0.09 * r.weightBps / 10_000).toFixed(3)})` })
      const lo = Math.min(...preview.map((r) => r.lower)), hi = Math.max(...preview.map((r) => r.upper))
      const e = edges(lo, hi)
      line(e.hi, PREVIEW, 'preview max', LineStyle.Dashed); line(e.lo, PREVIEW, 'preview min', LineStyle.Dashed)
    }
    bp.set(fills)
    if (price != null) {
      const inAny = positions.some((p) => tick! >= p.tickLower && tick! < p.tickUpper)
      line(shownPrice(vp, price), inAny || positions.length === 0 ? BAND : WARN, 'now', LineStyle.Dotted)
    }
  }, [positions, tick, price, dec0, dec1, vp, lastClose, preview])   // lastClose: re-run once candles exist, so the lines land on a scaled chart

  // the simulator's bands: redrawn when the result or the candles change. Candle times are
  // shifted to the viewer's clock (see fetchCandles), so the bands' times are shifted the same way
  useEffect(() => {
    const sp = simBands.current
    if (!sp) return
    const shift = -new Date().getTimezoneOffset() * 60
    sp.set((sim ?? []).map((b) => {
      const a = shownPrice(vp, tickToPrice(b.lower, dec0, dec1)), z = shownPrice(vp, tickToPrice(b.upper, dec0, dec1))
      return { from: b.from + shift, to: b.to + shift, lo: Math.min(a, z), hi: Math.max(a, z) }
    }), candleTimes.current)
  }, [sim, vp, dec0, dec1, candleRev])

  // a replay opens on the timeframe that reaches back to the position's opening (design section 3)
  const replayKey = replay?.key ?? null, replayTf = replay?.tf ?? null
  useEffect(() => { if (replayKey && replayTf) setTf(replayTf) }, [replayKey, replayTf])
  // the replay's bands up to the scrubber: later ones hidden, the one holding brighter, a mark at each re-cut
  // (keeper green, owner yellow). Candles that do not reach the opening draw nothing (never a partial history)
  useEffect(() => {
    const rp = replayBands.current
    if (!rp) return
    const ts = candleTimes.current
    if (!replay || !ts.length) { rp.set([], ts); setReplayNote(null); return }
    const shift = -new Date().getTimezoneOffset() * 60
    if (replay.bands[0].from + shift < ts[0]) {
      rp.set([], ts)
      setReplayNote("this timeframe's candles do not reach back to the position's opening: pick a longer one")
      return
    }
    setReplayNote(null)
    const k = bandAt(replay.bands, replay.at)
    rp.set(replay.bands.slice(0, k + 1).map((b, i) => {
      const a = shownPrice(vp, tickToPrice(b.lower, dec0, dec1)), z = shownPrice(vp, tickToPrice(b.upper, dec0, dec1))
      const now = i === k
      return {
        from: b.from + shift, to: Math.min(b.to, replay.at) + shift, lo: Math.min(a, z), hi: Math.max(a, z),
        fill: now ? 'rgba(90,200,255,0.22)' : 'rgba(90,200,255,0.07)', stroke: now ? 'rgba(90,200,255,0.95)' : 'rgba(90,200,255,0.35)',
        mark: b.manual == null ? undefined : b.manual ? WARN : GREEN, minW: 6,
      }
    }), ts)
  }, [replay, vp, dec0, dec1, candleRev])

  return (
    <div className="chartwrap" ref={wrap}>
      <div className="bandchart" ref={box} />
      <div className="chartbar">
        <span className="charttf">
          {(['5m', '1h', '1d'] as Tf[]).map((t) => (
            <button key={t} className={t === tf ? 'on' : ''} onClick={() => setTf(t)}>{t}</button>
          ))}
          {canFull && (
            <button className="fullbtn" onClick={() => { void toggleFull() }} title={full ? 'back to the page' : 'fill the screen — sideways on a phone'}>
              {full ? 'Exit full screen' : 'Full screen'}
            </button>
          )}
          {viewTouched && (
            <button className="fullbtn" onClick={resetView} title="fit all candles again">reset view</button>
          )}
        </span>
        <span className="dim">
          {replayNote ? <span className="warn">{replayNote}</span> : note || <>{priceLabel(vp)} · candles from <a href={`https://www.geckoterminal.com/${FACTS.gecko}/pools/${vp.v4Id ?? vp.pool}`} target="_blank" rel="noreferrer">GeckoTerminal</a> · bands and price from the chain{preview?.length ? ` · ${PREVIEW_WORD}: the deposit form's shape` : ''}{replay ? ' · light blue: the replayed position\'s bands' : ''}</>}
        </span>
      </div>
    </div>
  )
}
