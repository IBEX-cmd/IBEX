import { useEffect, useState } from 'react'
import './ibex.css'
import head from './assets/ibex-head.png'
import upMark from './assets/up-mark.svg'
import uniMark from './assets/uniswap-mark.png'
import { ago, Brand } from './ui'
import { fmtApr, fmtNetDay, incomeApr, netPctDay, VAULT_POOLS, fetchBandRecs, type BandRecs, type VaultPool, type Venue } from './vaultdata'

/** Pool board — the entry screen behind Launch App (IA decision 2026-08-31:
 *  landing → pools → per-pool dashboard). The content decision is settled:
 *  capacity is the headline ("a pool is good up to a size"), band shape and
 *  in-range time support it. Since 2026-09-05 a gross-income APR (fees +
 *  emissions, before IL and gas) sits beside them as a secondary figure, and
 *  since 2026-09-06 the net-of-IL daily rate the order is built on sits in the
 *  stats row. A thin book is said plainly rather than styled away. */
const VENUES: { id: Venue; label: string; mark: string }[] = [
  { id: 'up', label: 'up.', mark: upMark },
  { id: 'uni', label: 'Uniswap V3', mark: uniMark },
]

/** The header's illustration (user pick 2026-09-06, over a mountain-range
 *  alternative): a price path and the band that follows it. Where the price
 *  leaves the band, the next band is minted against it on the side it left —
 *  the park policy the band file simulates and the vault runs. Decorative in
 *  scale, true in mechanism; no numbers, so nothing on it can go stale. */
function BandMotif() {
  const green = 'var(--ib-green, #3ddc84)'
  const band = { stroke: green, fill: green, fillOpacity: 0.10, strokeWidth: 1.2 }
  return (
    <svg className="bandmotif" viewBox="0 0 420 138" aria-hidden="true" focusable="false">
      {/* ink from the top edge to the caption, so the box reads as tall as it is */}
      <rect x="0" y="62" width="140" height="44" style={band} />
      <rect x="140" y="6" width="140" height="44" style={band} />
      <rect x="280" y="64" width="140" height="44" style={band} />
      {/* the price */}
      <polyline fill="none" stroke="var(--ib-dim, #8b9a92)" strokeWidth="1.6" strokeLinejoin="round"
        points="0,84 30,78 60,90 92,76 118,82 140,42 165,32 200,26 236,38 262,30 280,88 305,96 340,90 372,100 420,94" />
      {/* the two rebalances */}
      <circle cx="140" cy="42" r="3.2" style={{ fill: green }} />
      <circle cx="280" cy="88" r="3.2" style={{ fill: green }} />
      <text x="0" y="134" fill="var(--ib-dim, #8b9a92)" fontSize="11" letterSpacing="0.06em">THE BAND FOLLOWS THE PRICE · RE-MINTED WHERE IT LEAVES</text>
    </svg>
  )
}

/** Set when the accounts go live; each link hides until its URL is real. */
const X_URL: string | null = 'https://x.com/IBEX_Robinhood'
const TG_URL: string | null = 'https://t.me/IBEX_Portal'

/** Below this, a deposit of ordinary size IS the book. Said out loud. */
const THIN_USD = 1000
/** The scout's candidate screens, mirrored (scripts/pool_scout.py MIN_*): a pool
 *  whose balanced band clears all three is a "pick". The board's ORDER is the
 *  recommendation (user decision 2026-09-05): picks first, best net income
 *  after impermanent loss on top (keeper gas is NOT in that figure — it is the
 *  separate gas/day line), the first three labelled; thin and unmeasured pools
 *  sink to the bottom. The net figure shows in the card's stats row. */
const PICK_MIN_NET_PCT_DAY = 0.5
const PICK_MIN_CAPACITY_USD = 2_000
const PICK_MIN_IN_RANGE = 80
const PICK_TOP = 3
type Sort = 'picks' | 'deepest'
/** Pair chart per pool address; DexScreener's chain slug for 4663 is "robinhood". */
const DEXSCREENER = 'https://dexscreener.com/robinhood'

const fmtUsd = (v: number | undefined) =>
  v == null ? '—'
    : v >= 1000 ? `$${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k`
      : `$${Math.round(v)}`

export default function Pools({ onOpen, onHome }: {
  onOpen: (poolId: string) => void; onHome: () => void
}) {
  const [venue, setVenue] = useState<Venue>('up')
  const [recs, setRecs] = useState<BandRecs | null>(null)
  const [sort, setSort] = useState<Sort>('picks')
  // search by ticker or contract address (a token's or the pool's); a query looks across both venues
  const [query, setQuery] = useState('')
  useEffect(() => { fetchBandRecs().then(setRecs) }, [])

  const balOf = (vp: VaultPool) => {
    const pr = recs?.pools[vp.pool]?.profiles
    return pr?.balanced ?? pr?.conservative ?? pr?.aggressive
  }
  // the same guarded net the card shows (netPctDay): a degenerate reading can
  // neither be a pick nor outrank a real one
  const netOf = (vp: VaultPool) => { const b = balOf(vp); return b ? (netPctDay(b) ?? -Infinity) : -Infinity }
  const isPick = (vp: VaultPool) => {
    const b = balOf(vp)
    return !!b && (b.capacity_usd ?? 0) >= PICK_MIN_CAPACITY_USD
      && b.in_range_pct >= PICK_MIN_IN_RANGE && netOf(vp) >= PICK_MIN_NET_PCT_DAY
  }
  const q = query.trim().toLowerCase()
  const matches = (p: VaultPool) => !q || [p.label, p.token0.symbol, p.token1.symbol, p.pool, p.token0.addr, p.token1.addr, p.poolId]
    .some((s) => s.toLowerCase().includes(q))
  const lane = (q ? VAULT_POOLS : VAULT_POOLS.filter((p) => p.venue === venue)).filter(matches)
  // `|| 0`: two unmeasured pools are both -Infinity, and -Infinity minus
  // -Infinity is NaN, which a sort comparator must never return (the order of
  // such pairs became engine-dependent)
  const byNet = (a: VaultPool, b: VaultPool) => (netOf(b) - netOf(a)) || 0
  const thinOf = (vp: VaultPool) => { const c = balOf(vp)?.capacity_usd; return c != null && c < THIN_USD }
  // four tiers, each by net: picks, other measured pools, thin books, then the
  // unmeasured in listing order — so "thin and unmeasured at the bottom" is true
  const picks = recs ? lane.filter(isPick).sort(byNet) : []
  const tiers = [
    picks,
    lane.filter((p) => !isPick(p) && balOf(p) && !thinOf(p)).sort(byNet),
    lane.filter((p) => !isPick(p) && balOf(p) && thinOf(p)).sort(byNet),
    lane.filter((p) => !balOf(p)),
  ]
  const pools = !recs ? lane
    : sort === 'deepest' ? [...lane].sort((a, b) => (balOf(b)?.capacity_usd ?? -1) - (balOf(a)?.capacity_usd ?? -1))
    : tiers.flat()
  const pickRank = new Map(picks.slice(0, PICK_TOP).map((p, i) => [p.poolId, i + 1] as const))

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
          {/* two short columns instead of one tall block (2026-09-06): the
              cards should start above the fold */}
          <div className="boardblurb">
            <p className="dim">
              Capacity is how much a pool can absorb before your deposit becomes
              the book — it matters more than any yield figure. The APR is what
              the balanced band earned over the recorded window (UP emissions on gauged pools, swap fees on fee-lane pools) plus
              emissions, annualised: gross income before impermanent loss and
              gas, today&apos;s rate rather than a promise. It is far below the
              venue&apos;s &ldquo;max APR&rdquo; on purpose: that figure is for a band one tick
              step wide, this one for a band you can hold — <a href="#/docs/bands">why</a>.
            </p>
            <p className="dim">
              The order is the recommendation: pools that clear the same
              thresholds the scout applies come first, best net income after
              impermanent loss on top; that net figure, per day, is on each
              card; thin and unmeasured pools sit at the bottom. Band shapes
              come from recorded pool behaviour; what keeping costs your tank
              per day is on each pool&apos;s dashboard.
            </p>
            <BandMotif />
          </div>
          <p className="searchbar">
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="search a ticker or contract address" aria-label="search pools" spellCheck={false} />
            {q && <span className="dim">{lane.length === 0 ? 'no listed pool matches — a pool has to be listed on IBEX before it can be used' : `${lane.length} match${lane.length === 1 ? '' : 'es'} across both venues`}</span>}
          </p>
          {recs && (
            <p className="sortbar dim">
              order:{' '}
              <button className={`linkbtn ${sort === 'picks' ? 'on' : ''}`} onClick={() => setSort('picks')}>picks first</button>
              {' · '}
              <button className={`linkbtn ${sort === 'deepest' ? 'on' : ''}`} onClick={() => setSort('deepest')}>deepest first</button>
            </p>
          )}
          {recs && (
            <p className="dim recstamp">
              band data updated {ago(recs.generated)} · {(recs.samples ?? 0).toLocaleString()} samples over {Math.round(recs.window_h ?? 0)}h
            </p>
          )}
        </div>
        {/* the head above the suggest link fills the header's right side (user, 2026-09-06) */}
        <div className="boardside">
          <img className="boardmark" src={head} alt="" aria-hidden="true" />
          <p className="suggestlink">
            Know a pool we should list?<br /><a href="#/suggest">Suggest a pool →</a>
          </p>
        </div>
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
          const rank = pickRank.get(vp.poolId)
          // The trend chip and the gas/day figure left the card 2026-09-05
          // (user: not relevant here); gas per day lives on the dashboard's
          // pool header and profile cards, the trend stays in the band file.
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
                    title={`Income at the ${balName} band, annualised: ${vp.gauged ? 'a staked position earns no swap fees on this exchange, so ' : `swap fees ${fmtApr((bal.fees_pct_day ?? 0) * 365)} (estimated from the pool's fee growth) + `}UP emissions ${fmtApr((bal.emis_pct_day ?? 0) * 365)} (measured from the gauge rate and staked share), for a $${recs?.size_usd ?? 1000} position over the recorded ${recs ? Math.max(1, Math.round(recs.window_h / 24)) : '?'} days. Before impermanent loss and gas — today's rate, not a forecast. The venue's own "max APR" is the rate of a band one tick step wide; this band is ${Math.max(1, Math.round(bal.width_bps / vp.tickSpacing))} steps wide, so its rate is about that much lower.`}>
                    <span className="pcnum">{fmtApr(incomeApr(bal)!)}</span>
                    <span className="pclbl">APR</span>
                  </span>
                )}
              </div>
              <div className="pcstats">
                <span><em>{loading ? '…' : bal ? `${Math.round(bal.in_range_pct)}%` : '—'}</em> in range</span>
                <span><em>{loading ? '…' : bal ? `${(bal.width_bps / 100).toFixed(bal.width_bps >= 1000 ? 0 : 1)}%` : '—'}</em> band</span>
                {/* the figure the order is built on, shown since 2026-09-06: net of
                    impermanent loss, per day, keeper gas apart. No swap-cost term:
                    the band file simulates the vault's park policy (single-sided
                    re-mint, never a swap), so rebalances reach the number only
                    through the path the position took. */}
                {bal && netPctDay(bal) != null && (
                  <span className={fmtNetDay(netPctDay(bal)!).startsWith('-') ? 'neg' : ''}
                    title={`What a $${recs?.size_usd ?? 1000} position at the ${balName} band netted per day over the recorded ${recs ? Math.max(1, Math.round(recs.window_h / 24)) : '?'} days: emissions on gauged pools, swap fees on fee-lane pools, minus impermanent loss with its rebalances included, against holding the same tokens (the vault never swaps on a rebalance, so there is no swap cost to deduct). Keeper gas and IBEX's entry and exit fees are not in it (see the pool's dashboard and Docs › Fees). A daily rate over a short window — the ranking figure, not a forecast.`}>
                    <em>{fmtNetDay(netPctDay(bal)!)}</em>/day net of IL
                  </span>
                )}
              </div>
              <div className="pcfoot dim">
                {loading ? 'loading recorded behaviour…'
                  : unmeasured ? 'young pool — no recorded history yet, size unknown'
                  : thin ? 'thin book — a small deposit is most of it'
                  : rank ? (
                    <span className="pick" title={`Clears the same thresholds the scout applies (capacity ≥ $${PICK_MIN_CAPACITY_USD.toLocaleString()}, in range ≥ ${PICK_MIN_IN_RANGE}%, net ≥ ${PICK_MIN_NET_PCT_DAY}%/day after impermanent loss over the recorded window; keeper gas is separate) and ranks #${rank} by that net figure. Still a statistic, not a promise.`}>
                      IBEX pick #{rank} · {vp.gauged ? 'emissions' : 'fees only'}
                    </span>
                  )
                  : vp.gauged ? 'UP emissions' : 'swap fees only'}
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
