import { useEffect, useState } from 'react'
import './ibex.css'
import upMark from './assets/up-mark.svg'
import uniMark from './assets/uniswap-mark.png'
import { ago, Brand } from './ui'
import tokenIcons from './tokenicons.json'
import { DOLLAR_SYMBOL, hubOf, fetchListingOpen, fmtApr, fmtNetDay, incomeApr, isCuratedToken, netPctDay, VAULT_POOLS, fetchBandRecs, type BandRecs, type VaultPool, type Venue } from './vaultdata'
import { usePools } from './poollist'
import { FACTS, route, SHIPPED_LINK } from './chainfacts'
import { NET } from './net'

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
  { id: 'v4', label: 'Uniswap V4', mark: uniMark },
]
/** The board's filter tabs: every venue, and the community pools alone (owner, 2026-12-14: they sat
 *  under the whole table of IBEX's pools, a long scroll down). */
type Filter = Venue | 'all' | 'community'
const TABS: { id: Filter; label: string; mark?: string }[] = [
  { id: 'all', label: 'All' },
  // a venue's tab is drawn where the chain has that venue
  ...VENUES.filter((v) => v.id !== 'up' || NET.upAdapter !== null),
  { id: 'community', label: 'Community pools' },
]

/** Set when the accounts go live; each link hides until its URL is real. */
const X_URL: string | null = 'https://x.com/IBEX_Robinhood'
const TG_URL: string | null = 'https://t.me/IBEX_Portal'
/** an invite that does not expire (read from Discord, 2026-12-14); a replaced invite must not expire either */
const DISCORD_URL: string | null = 'https://discord.com/invite/jbxqczaDVw'

/** Below this, a deposit of ordinary size IS the book. Said out loud. */
const THIN_USD = 1000
/** The board's default ORDER: best net income after impermanent loss on top (keeper gas is NOT
 *  in that figure — it is the separate gas/day line); thin and unmeasured pools sink to the
 *  bottom. No pool is labelled a "pick" any more (owner, 2026-12-02). */
/** 'order' is the default order; the others sort by one column */
type Sort = 'order' | 'cap' | 'apr' | 'net' | 'range' | 'band'
/** Token logos bundled with the site, by lowercase token address (files under public/tokens/,
 *  manifest written by scripts/token_icons.mjs). A token without one shows its first letter. */
const TOKEN_ICONS: Record<string, string> = FACTS.bundled ? tokenIcons : {}

function TokenIcon({ addr, symbol }: { addr: string; symbol: string }) {
  const src = TOKEN_ICONS[addr.toLowerCase()]
  return src ? <img className="tkicon" src={src} alt="" width={22} height={22} />
    : <span className="tkicon tkletter" aria-hidden="true">{symbol.slice(0, 1).toUpperCase()}</span>
}
/** Pair chart per pool address; DexScreener's page for the chain (chainfacts.ts). */
const DEXSCREENER = FACTS.dexscreener
const EXPLORER = FACTS.scan

const fmtUsd = (v: number | undefined) =>
  v == null ? '—'
    : v >= 1000 ? `$${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k`
      : `$${Math.round(v)}`

// the tab last chosen, kept while this page is loaded: every way back to the board (Back, a link, the menu)
// opens on it, highlighted; a reload starts on All
let lastVenue: Filter = 'all'

export default function Pools({ onOpen, onHome, pickSim }: {
  onOpen: (poolId: string) => void; onHome: () => void
  /** '#/pools/simulate': a row click opens that pool with the simulator open */
  pickSim: boolean
}) {
  // Esc leaves the pick state
  useEffect(() => {
    if (!pickSim) return
    const on = (e: KeyboardEvent) => { if (e.key === 'Escape') location.hash = route('/pools') }
    addEventListener('keydown', on)
    return () => removeEventListener('keydown', on)
  }, [pickSim])
  const [venue, setVenueState] = useState<Filter>(lastVenue)
  const setVenue = (v: Filter) => { lastVenue = v; setVenueState(v) }
  const [recs, setRecs] = useState<BandRecs | null>(null)
  const [sort, setSort] = useState<Sort>('order')
  const [desc, setDesc] = useState(true)
  // the filter row; 0 / '' / false = not set
  const [minCap, setMinCap] = useState(0)
  const [minApr, setMinApr] = useState(0)
  const [netMin, setNetMin] = useState('')
  const [quote, setQuote] = useState('')
  const [income, setIncome] = useState('')
  const activeFilters = [minCap > 0, minApr > 0, netMin !== '', quote !== '', income !== ''].filter(Boolean).length
  const clearFilters = () => { setMinCap(0); setMinApr(0); setNetMin(''); setQuote(''); setIncome('') }
  // search by ticker or contract address (a token's or the pool's); a query looks across both venues
  const [query, setQuery] = useState('')
  useEffect(() => { fetchBandRecs().then(setRecs) }, [])
  // the link to the listing form is offered only while the vault says listing is open
  const [listingOpen, setListingOpen] = useState(false)
  useEffect(() => { fetchListingOpen().then(setListingOpen) }, [])

  const balOf = (vp: VaultPool) => {
    const pr = recs?.pools[vp.pool]?.profiles
    return pr?.balanced ?? pr?.conservative ?? pr?.aggressive
  }
  // the same guarded net the card shows (netPctDay): a degenerate reading cannot outrank a real one
  const netOf = (vp: VaultPool) => { const b = balOf(vp); return b ? (netPctDay(b) ?? -Infinity) : -Infinity }
  const q = query.trim().toLowerCase()
  const matches = (p: VaultPool) => !q || [p.label, p.token0.symbol, p.token1.symbol, p.pool, p.token0.addr, p.token1.addr, p.poolId]
    .some((s) => s.toLowerCase().includes(q))
  const lane = (q || venue === 'all' ? VAULT_POOLS : VAULT_POOLS.filter((p) => p.venue === venue)).filter(matches)
  // the Community pools tab shows that section alone; a search still looks through every pool
  const communityOnly = venue === 'community' && !q
  // `|| 0`: two unmeasured pools are both -Infinity, and -Infinity minus
  // -Infinity is NaN, which a sort comparator must never return (the order of
  // such pairs became engine-dependent)
  const byNet = (a: VaultPool, b: VaultPool) => (netOf(b) - netOf(a)) || 0
  const thinOf = (vp: VaultPool) => { const c = balOf(vp)?.capacity_usd; return c != null && c < THIN_USD }
  // three tiers, each by net: measured pools, thin books, then the
  // unmeasured in listing order — so "thin and unmeasured at the bottom" is true
  const tiers = [
    lane.filter((p) => balOf(p) && !thinOf(p)).sort(byNet),
    lane.filter((p) => balOf(p) && thinOf(p)).sort(byNet),
    lane.filter((p) => !balOf(p)),
  ]
  const colOf = (vp: VaultPool): number => {
    const b = balOf(vp)!
    return sort === 'cap' ? (b.capacity_usd ?? -1) : sort === 'apr' ? (incomeApr(b) ?? -Infinity)
      : sort === 'net' ? netOf(vp) : sort === 'range' ? b.in_range_pct : b.width_bps
  }
  // a column sort orders the measured pools; the unmeasured keep the bottom either way
  const pools = !recs ? lane
    : sort === 'order' ? tiers.flat()
    : [...lane.filter((p) => balOf(p)).sort((a, b) => ((colOf(b) - colOf(a)) || 0) * (desc ? 1 : -1)), ...lane.filter((p) => !balOf(p))]
  // a figure filter needs the figure: an unmeasured pool passes none of them
  const passes = (vp: VaultPool) => {
    const b = balOf(vp)
    if (minCap > 0 && !(b && (b.capacity_usd ?? 0) >= minCap)) return false
    if (minApr > 0 && !(b && (incomeApr(b) ?? -Infinity) >= minApr)) return false
    // "Positive" means what the row SHOWS as positive: +0.005 is the smallest figure printed with a plus sign
    if (netMin !== '' && !(b && netOf(vp) >= Number(netMin) && (Number(netMin) > 0 || netOf(vp) >= 0.005))) return false
    // by ADDRESS: the wrapped ETH or the chain's dollar token, not a token that took the name
    if (quote && hubOf(vp.token0) !== quote && hubOf(vp.token1) !== quote) return false
    if (income && (income === 'emissions') !== vp.gauged) return false
    return true
  }
  const shown = activeFilters ? pools.filter(passes) : pools
  const sortBy = (k: Sort) => { if (k === sort && k !== 'order') setDesc(!desc); else { setSort(k); setDesc(true) } }
  const th = (k: Sort, label: string, cls = '') => (
    <button className={`pth ${cls} ${sort === k ? 'on' : ''}`} onClick={() => sortBy(k)} disabled={!recs}
      aria-label={`sort by ${label}`}>{label}{sort === k && k !== 'order' ? (desc ? ' ↓' : ' ↑') : ''}</button>
  )
  // Community pools: read from the vault, shown in their own section under the curated table.
  // They take the venue tab and the search, never the figure filters. A removed
  // pool, and one whose token would not say its decimals, is not offered (a position in one is
  // still on the dashboard).
  const community = usePools().filter((p) => p.community && p.active !== false && !p.unread
    && (q || venue === 'all' || venue === 'community' || p.venue === venue) && matches(p))

  return (
    <div className="ibex">
      <nav className="anav boardnav flat">
        <Brand onHome={onHome} />
        <div className="boardlinks">
          <a href={route('/app')}>My dashboard</a>
          <a href={route('/positions')}>My positions</a>
          {FACTS.simulator && <a href={pickSim ? route('/pools') : route('/pools/simulate')} className={pickSim ? 'on' : ''}>Simulator</a>}
          <a href={route('/docs')} {...SHIPPED_LINK}>Docs</a>
          {X_URL && <a href={X_URL} target="_blank" rel="noreferrer">X</a>}
          {TG_URL && <a href={TG_URL} target="_blank" rel="noreferrer">Telegram</a>}
          {DISCORD_URL && <a href={DISCORD_URL} target="_blank" rel="noreferrer">Discord</a>}
          {/* the Docs' table of contracts is one chain's (chainfacts.ts, routeIn): on another chain's board the link
              goes to that chain's own vault on its explorer */}
          {FACTS.bundled
            ? <a href={route('/docs/contracts')} {...SHIPPED_LINK}>Contracts</a>
            : <a href={`${FACTS.scan}/address/${NET.vault2}`} target="_blank" rel="noreferrer">Contracts</a>}
          {recs && (
            <span className="recstamp">
              Band data updated {ago(recs.generated)} · {(recs.samples ?? 0).toLocaleString()} samples over {Math.round(recs.window_h ?? 0)}h
            </span>
          )}
        </div>
      </nav>


      {/* decided text (owner, 2026-12-06) */}
      {pickSim && (
        <div className="simpick">
          <b>Simulator:</b> pick a pool to replay a band over its recorded history.
          <span className="dim"> Community pools have no recorded history yet.</span>
          {' '}<a href={route('/pools')}>Cancel</a>
        </div>
      )}

      <div className="pooltable">
        <div className="pbar">
          <div className="venues">
            {TABS.map((v) => (
              <button key={v.id} className={`vtab vmark ${venue === v.id ? 'on' : ''}`} onClick={() => setVenue(v.id)}>
                {v.mark && <img src={v.mark} alt="" width={16} height={16} />}
                {v.label}
              </button>
            ))}
            {/* Top fee pools: the pools not on IBEX yet with the highest fees (docs/design_hunt.md 3.4) */}
            {FACTS.hotPools && <a className="vtab" href={route('/hot')}>Hot pools</a>}
          </div>
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search a ticker or contract address" aria-label="search pools" spellCheck={false} />
          {/* the listing form while the vault says listing is open; the suggestion form otherwise. Read once, at load: should listing close afterwards, the listing page says so and links on to the suggestion form */}
          {listingOpen ? <a className="addpool" href={route('/list')}>List a pool</a> : <a className="addpool" href={route('/suggest')}>Suggest a pool</a>}
        </div>
        {!communityOnly && <>
        <div className="pfilters">
          <label>Capacity
            <select value={minCap} onChange={(e) => setMinCap(Number(e.target.value))}>
              <option value={0}>Any</option>
              {[1000, 2000, 5000, 10000, 25000].map((v) => <option key={v} value={v}>At least {fmtUsd(v)}</option>)}
            </select>
          </label>
          <label>APR
            <select value={minApr} onChange={(e) => setMinApr(Number(e.target.value))}>
              <option value={0}>Any</option>
              {[25, 50, 100, 200].map((v) => <option key={v} value={v}>At least {v}%</option>)}
            </select>
          </label>
          <label>Daily return
            <select value={netMin} onChange={(e) => setNetMin(e.target.value)}>
              <option value="">Any</option>
              <option value="0">Positive</option>
              <option value="0.5">At least 0.5% a day</option>
              <option value="1">At least 1% a day</option>
            </select>
          </label>
          <label>Paired with
            <select value={quote} onChange={(e) => setQuote(e.target.value)}>
              <option value="">Any</option>
              <option value="WETH">WETH</option>
              <option value="USD">{DOLLAR_SYMBOL}</option>
            </select>
          </label>
          {/* where the chain has no reward token every pool earns swap fees: nothing to choose */}
          {NET.upToken !== null && <label>Income
            <select value={income} onChange={(e) => setIncome(e.target.value)}>
              <option value="">Any</option>
              <option value="emissions">UP emissions</option>
              <option value="fees">Swap fees</option>
            </select>
          </label>}
          {activeFilters > 0 && (
            <span className="dim">{shown.length} of {pools.length} pools · <button className="linkbtn" onClick={clearFilters}>Clear</button></span>
          )}
        </div>
        <div className="prow phead">
          {th('order', 'Pool', 'pleft')}
          {th('cap', 'Capacity')}
          {th('apr', 'APR')}
          {th('net', 'Daily return', 'pwide')}
          {th('range', 'In range', 'pwide')}
          {th('band', 'Band', 'pwide')}
          <span />
        </div>
        {shown.length === 0 && (
          <div className="pempty dim">
            {pools.length > 0 ? 'No pool passes these filters'
              : q ? (community.length > 0 ? 'No pool chosen by IBEX matches — see Community pools below'
                : 'No listed pool matches — a pool has to be listed on IBEX before it can be used')
              : venue === 'v4' ? 'No Uniswap V4 pools yet' : 'No pools here yet'}
          </div>
        )}
        {shown.map(row)}
        </>}
      </div>

      <div className="pooltable pcommunity">
        <div className="pchead">
          {/* on the Community pools tab the board's own row above already carries this link (Verify, 2026-12-14) */}
          {listingOpen && !communityOnly && <a className="addpool" href={route('/list')}>List a pool</a>}
          <h2>Community pools</h2>
          <p className="dim">
            Listed by users, not by IBEX. Nobody at IBEX checked these pools or their tokens: a token can carry
            any name, so check its address before you deposit.
          </p>
        </div>
        {community.length === 0 && <div className="pempty dim">{q ? 'No community pool matches' : venue !== 'all' && venue !== 'community' ? 'No community pools on this exchange' : 'No community pools yet'}</div>}
        {community.map(row)}
      </div>
    </div>
  )

  function row(vp: VaultPool) {
          // Three honest states (audit 2026-09-01): still LOADING the recs file, loaded but this
          // pool has NO recorded history yet, and measured.
          const loading = recs === null
          const pr = recs?.pools[vp.pool]?.profiles
          const bal = pr?.balanced ?? pr?.conservative ?? pr?.aggressive
          const balName = pr?.balanced ? 'balanced' : pr?.conservative ? 'conservative' : 'aggressive'
          const unmeasured = !loading && !bal
          const thin = bal?.capacity_usd != null && bal.capacity_usd < THIN_USD
          const venue = VENUES.find((v) => v.id === vp.venue)
          const days = recs ? Math.max(1, Math.round(recs.window_h / 24)) : '?'
          const net = bal ? netPctDay(bal) : null
          const apr = bal ? incomeApr(bal) : null
          return (
            <div key={vp.poolId} className="prow" onClick={() => onOpen(vp.poolId)}>
              <div className="pcell pleft">
                <span className="tkpair">
                  <TokenIcon addr={vp.token0.addr} symbol={vp.token0.symbol} />
                  <TokenIcon addr={vp.token1.addr} symbol={vp.token1.symbol} />
                </span>
                <span className="prname">
                  <button className="pnamebtn" onClick={(e) => { e.stopPropagation(); onOpen(vp.poolId) }}>{vp.label}</button>
                  <span className="ptags">
                    {venue && <span className="ptag"><img src={venue.mark} alt="" width={12} height={12} />{venue.label}</span>}
                    {vp.gauged && <span className="ptag">Gauged</span>}
                    {vp.community && <span className="ptag warn">Community · not reviewed</span>}
                    {vp.community && [vp.token0, vp.token1].filter((t) => !isCuratedToken(t.addr)).map((t) => (
                      <a key={t.addr} className="ptag" href={`${EXPLORER}/token/${t.addr}`} target="_blank" rel="noreferrer"
                        onClick={(e) => e.stopPropagation()} title={`${t.symbol} is what this token calls itself. Its address: ${t.addr}`}>
                        {t.symbol} {t.addr.slice(0, 6)}…{t.addr.slice(-4)} ↗
                      </a>
                    ))}
                    {vp.lookalike && <span className="ptag warn">Uses the name of a token IBEX lists, from another address</span>}
                    {vp.community && <span className="ptag warn">Proceed at your own risk</span>}
                    {/* wording for observed pools, approved by the owner 2026-12-07 */}
                    {vp.observed && <span className="ptag warn">Own price · capped</span>}
                    {/* IBEX records no history for a community pool, so "young" would stay forever (owner's wording, 2026-12-09) */}
                    {unmeasured && <span className="ptag warn">{vp.community ? 'Not measured by IBEX — size unknown' : 'Young pool — no recorded history yet, size unknown'}</span>}
                    {thin && <span className="ptag warn">Thin book — even a small deposit cuts its own return</span>}
                  </span>
                </span>
              </div>
              <span className={`pcell pnum ${thin || unmeasured ? 'dim' : 'cap'}`}>{loading ? '…' : unmeasured ? '?' : fmtUsd(bal?.capacity_usd)}</span>
              <span className="pcell pnum"
                title={bal && apr != null ? NET.upToken === null ? `Income at the ${balName} band, annualised: swap fees ${fmtApr((bal.fees_pct_day ?? 0) * 365)} (estimated from the pool's fee growth), for a $${recs?.size_usd ?? 1000} position over the recorded ${days} days. Before impermanent loss and gas — today's rate, not a forecast.` : `Income at the ${balName} band, annualised: ${vp.gauged ? 'a staked position earns no swap fees on this exchange, so ' : `swap fees ${fmtApr((bal.fees_pct_day ?? 0) * 365)} (estimated from the pool's fee growth) + `}UP emissions ${fmtApr((bal.emis_pct_day ?? 0) * 365)} (measured from the gauge rate and staked share), for a $${recs?.size_usd ?? 1000} position over the recorded ${days} days. Before impermanent loss and gas — today's rate, not a forecast. The venue's own "max APR" is the rate of a band one tick step wide; this band is ${Math.max(1, Math.round(bal.width_bps / vp.tickSpacing))} steps wide, so its rate is about that much lower.` : undefined}>
                {loading ? '…' : apr != null ? fmtApr(apr) : '—'}
              </span>
              {/* the figure the order is built on: net of impermanent loss, per day, keeper gas apart */}
              <span className={`pcell pnum pwide ${net != null && fmtNetDay(net).startsWith('-') ? 'neg' : ''}`}
                title={net != null ? `What a $${recs?.size_usd ?? 1000} position at the ${balName} band netted per day over the recorded ${days} days: ${NET.upToken === null ? 'swap fees' : 'emissions on gauged pools, swap fees on fee-lane pools'}, minus impermanent loss with its rebalances included, against holding the same tokens (the vault never swaps on a rebalance, so there is no swap cost to deduct). Keeper gas and IBEX's entry and exit fees are not in it (see the pool's dashboard and Docs › Fees). A daily rate over a short window — the ranking figure, not a forecast.` : undefined}>
                {loading ? '…' : net != null ? fmtNetDay(net) : '—'}
              </span>
              <span className="pcell pnum pwide">{loading ? '…' : bal ? `${Math.round(bal.in_range_pct)}%` : '—'}</span>
              <span className="pcell pnum pwide">{loading ? '…' : bal ? `${(bal.width_bps / 100).toFixed(bal.width_bps >= 1000 ? 0 : 1)}%` : '—'}</span>
              <a className="pcell pchart" href={`${DEXSCREENER}/${vp.v4Id ?? vp.pool}`} target="_blank" rel="noreferrer"
                onClick={(e) => e.stopPropagation()} title="Price chart on DexScreener">Chart ↗</a>
            </div>
          )
  }
}
