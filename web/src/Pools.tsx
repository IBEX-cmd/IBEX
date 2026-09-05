import { useEffect, useState } from 'react'
import './ibex.css'
import upMark from './assets/up-mark.svg'
import uniMark from './assets/uniswap-mark.png'
import { ago, Brand } from './ui'
import { VAULT_POOLS, fetchBandRecs, fmtApr, incomeApr, type BandRecs, type Venue } from './vaultdata'

/** Pool board — the entry screen behind Launch App (IA decision 2026-08-31:
 *  landing → pools → per-pool dashboard). The content decision is settled:
 *  capacity is the headline ("a pool is good up to a size"), band shape and
 *  in-range time support it. Since 2026-09-05 a gross-income APR (fees +
 *  emissions, before IL and gas) sits beside them as a secondary figure; the
 *  net-of-IL estimate is still not shown. A thin book is said plainly rather
 *  than styled away. */
const VENUES: { id: Venue; label: string; mark: string }[] = [
  { id: 'up', label: 'up.', mark: upMark },
  { id: 'uni', label: 'Uniswap V3', mark: uniMark },
]

/** Set when the accounts go live; each link hides until its URL is real. */
const X_URL: string | null = 'https://x.com/IBEX_Robinhood'
const TG_URL: string | null = 'https://t.me/IBEX_Portal'

/** Below this, a deposit of ordinary size IS the book. Said out loud. */
const THIN_USD = 1000
/** Pair chart per pool address; DexScreener's chain slug for 4663 is "robinhood". */
const DEXSCREENER = 'https://dexscreener.com/robinhood'
/** Quote-side assets: when one of these is token0 the trend chip is shown
 *  for the other token, which is the one that actually moved. */
const QUOTE = new Set(['USDG', 'WETH', 'UP', 'aUSD'])
const STABLE = new Set(['USDG', 'aUSD'])

const fmtUsd = (v: number | undefined) =>
  v == null ? '—'
    : v >= 1000 ? `$${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k`
      : `$${Math.round(v)}`

export default function Pools({ onOpen, onHome }: {
  onOpen: (poolId: string) => void; onHome: () => void
}) {
  const [venue, setVenue] = useState<Venue>('up')
  const [recs, setRecs] = useState<BandRecs | null>(null)
  useEffect(() => { fetchBandRecs().then(setRecs) }, [])

  const pools = VAULT_POOLS.filter((p) => p.venue === venue)

  return (
    <div className="ibex">
      <nav className="anav boardnav">
        <Brand onHome={onHome} />
        <div className="venues">
          {VENUES.map((v) => (
            <button key={v.id} className={`vtab vmark ${venue === v.id ? 'on' : ''}`} onClick={() => setVenue(v.id)}>
              <img src={v.mark} alt="" width={18} height={18} />
              {v.label}
            </button>
          ))}
        </div>
        <div className="boardlinks">
          <a href="#/app">my dashboard</a>
          <a href="#/docs">docs</a>
          {X_URL && <a href={X_URL} target="_blank" rel="noreferrer">X</a>}
          {TG_URL && <a href={TG_URL} target="_blank" rel="noreferrer">Telegram</a>}
          <a href="#/docs/contracts">contracts</a>
        </div>
      </nav>

      <header className="boardhead">
        <div>
          <h1>Pick a pool</h1>
          <p className="dim">
            Capacity is how much a pool can absorb before your deposit becomes
            the book — it matters more than any yield figure. Band shapes come
            from recorded pool behaviour, not promises. The move figure is how
            far the pair ran over that window; a pair that just ran hard is
            the worst moment to enter, however good the rest looks. The gas
            figure is what keeping would cost your tank per day at today&apos;s
            prices — a fixed cost, so it weighs far more on a small position.
          </p>
          {recs && (
            <p className="dim recstamp">
              band data updated {ago(recs.generated)} · {(recs.samples ?? 0).toLocaleString()} samples over {Math.round(recs.window_h ?? 0)}h
            </p>
          )}
        </div>
        <p className="suggestlink">
          Know a pool we should list?<br /><a href="#/suggest">Suggest a pool →</a>
        </p>
      </header>

      <div className="poolboard">
        {pools.map((vp) => {
          // Three honest states (audit 2026-09-01): still LOADING the recs
          // file, loaded but this pool has NO recorded history yet, and
          // measured. The old cards rendered all three identically, so the
          // thin-book warning could never fire on exactly the young pools
          // most likely to be thin.
          const loading = recs === null
          const pr = recs?.pools[vp.pool]?.profiles
          const bal = pr?.balanced ?? pr?.conservative ?? pr?.aggressive
          const balName = pr?.balanced ? 'balanced' : pr?.conservative ? 'conservative' : 'aggressive'
          const unmeasured = !loading && !bal
          const thin = bal?.capacity_usd != null && bal.capacity_usd < THIN_USD
          // How far token0 ran against token1 over the recorded window. A pair
          // that just moved 25%+ is flagged: the yield shape still reads fine
          // because the band kept re-placing itself, but entering after a run
          // is the impermanent-loss trade the docs warn about.
          // The file measures token0 against token1. Show the move of the
          // token people actually think of as "the coin": when token0 is the
          // quote asset (USDG/GME, USDG/NVDA…) invert it so "+51%" does not
          // read as GME up when GME fell a third.
          const tr = recs?.pools[vp.pool]?.trend
          const gas = recs?.pools[vp.pool]?.gas
          // subject = the non-quote token; when both are quote assets, the
          // non-stable one (WETH/UP), whichever side the address sort put it on
          const t0q = QUOTE.has(vp.token0.symbol), t1q = QUOTE.has(vp.token1.symbol)
          const flip = tr != null && ((t0q && !t1q) || (t0q && t1q && STABLE.has(vp.token0.symbol) && !STABLE.has(vp.token1.symbol)))
          const subject = flip ? vp.token1.symbol : vp.token0.symbol
          const move = tr == null ? 0 : flip ? (1 / (1 + tr.move_pct / 100) - 1) * 100 : tr.move_pct
          const hot = tr != null && Math.abs(move) >= 25
          const days = tr ? Math.max(1, Math.round(tr.hours / 24)) : 0
          return (
            <div key={vp.poolId} className="pcwrap">
            {/* the chart link sits OUTSIDE the card button, above it: an <a>
                inside a <button> is invalid HTML and its click would open the pool */}
            <a className="pcchart" href={`${DEXSCREENER}/${vp.pool}`} target="_blank" rel="noreferrer"
               title="Price chart on DexScreener">chart ↗</a>
            <button className="poolcard" onClick={() => onOpen(vp.poolId)}>
              <div className="pcname">
                <strong>{vp.label}</strong>
                {vp.gauged && <span className="chip-ish">GAUGED</span>}
              </div>
              {/* two headline numbers: capacity (the decision) left, income APR right */}
              <div className={`pccap ${thin || unmeasured ? 'thin' : ''}`}>
                <span className="pcbig">
                  <span className="pcnum">{loading ? '…' : unmeasured ? '?' : fmtUsd(bal?.capacity_usd)}</span>
                  <span className="pclbl">capacity</span>
                </span>
                {bal && incomeApr(bal) != null && (
                  <span className="pcbig apr"
                    title={`Income at the ${balName} band, annualised: swap fees ${fmtApr((bal.fees_pct_day ?? 0) * 365)} (estimated from the pool's fee growth) + UP emissions ${fmtApr((bal.emis_pct_day ?? 0) * 365)} (measured from the gauge rate and staked share), for a $${recs?.size_usd ?? 1000} position over the recorded ${recs ? Math.max(1, Math.round(recs.window_h / 24)) : '?'} days. Before impermanent loss and gas — today's rate, not a forecast.`}>
                    <span className="pcnum">{fmtApr(incomeApr(bal)!)}</span>
                    <span className="pclbl">APR</span>
                  </span>
                )}
              </div>
              <div className="pcstats">
                <span><em>{loading ? '…' : bal ? `${Math.round(bal.in_range_pct)}%` : '—'}</em> in range</span>
                <span><em>{loading ? '…' : bal ? `${(bal.width_bps / 100).toFixed(bal.width_bps >= 1000 ? 0 : 1)}%` : '—'}</em> band</span>
                {bal?.gas_usd_day != null && gas && (
                  <span title={`Keeper gas at the ${balName} band: ${bal.rebal_per_day.toFixed(1)} rebalances/day × ~${(gas.rebalance_gas / 1e6).toFixed(1)}M gas${gas.measured ? ' (measured on this pool)' : ' (estimate for this tick spacing)'} at ${gas.gwei} gwei, ETH $${Math.round(gas.eth_usd)} — charged to your tank, the same whatever your size`}>
                    <em>{bal.gas_usd_day < 0.01 ? '$0' : `$${bal.gas_usd_day.toFixed(bal.gas_usd_day >= 10 ? 0 : 2)}`}/d</em> gas
                  </span>
                )}
                {tr && (
                  <span className={hot ? 'trendhot' : ''} title={`${subject} against ${flip ? vp.token0.symbol : vp.token1.symbol} over the recorded window · daily volatility ${tr.dvol_pct}%`}>
                    <em>{move > 0 ? '+' : ''}{Math.round(move)}%</em> {subject} / {days}d
                  </span>
                )}
              </div>
              <div className="pcfoot dim">
                {loading ? 'loading recorded behaviour…'
                  : unmeasured ? 'young pool — no recorded history yet, size unknown'
                  : thin ? 'thin book — a small deposit is most of it'
                  : vp.gauged ? 'swap fees + UP emissions' : 'swap fees only'}
                <span className="pcgo">open →</span>
              </div>
            </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}
