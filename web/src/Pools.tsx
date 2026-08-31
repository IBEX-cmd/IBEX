import { useEffect, useState } from 'react'
import './ibex.css'
import { VAULT_POOLS, fetchBandRecs, type BandRecs, type Venue } from './vaultdata'

/** Pool board v0 — the entry screen behind Launch App (IA decision
 *  2026-08-31: landing → pools → per-pool dashboard). Structural version:
 *  the visual design pass will restyle it; the content decision is already
 *  settled — capacity is the headline ("a pool is good up to a size"),
 *  band shape and in-range time support it, and no %/day is shown. */
const VENUES: { id: Venue; label: string }[] = [
  { id: 'up', label: 'up.' },
  { id: 'uni', label: 'Uniswap V3' },
]

/** Set when the accounts go live; each link hides until its URL is real. */
const X_URL: string | null = 'https://x.com/IBEX_Robinhood'
const TG_URL: string | null = null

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
      <nav className="anav">
        <button className="homelink" onClick={onHome}>← IBEX</button>
        <div className="venues">
          {VENUES.map((v) => (
            <button key={v.id} className={`vtab ${venue === v.id ? 'on' : ''}`} onClick={() => setVenue(v.id)}>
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

      <div className="poolboard">
        {pools.map((vp) => {
          const pr = recs?.pools[vp.pool]?.profiles
          const bal = pr?.balanced ?? pr?.conservative ?? pr?.aggressive
          return (
            <button key={vp.poolId} className="poolcard" onClick={() => onOpen(vp.poolId)}>
              <div className="pcname">
                <strong>{vp.label}</strong>
                {vp.gauged && <span className="chip-ish">GAUGED</span>}
              </div>
              <div className="pcstats">
                <span><em>{fmtUsd(bal?.capacity_usd)}</em> capacity</span>
                <span><em>{bal ? `${Math.round(bal.in_range_pct)}%` : '—'}</em> in range</span>
                <span><em>{bal ? `${(bal.width_bps / 100).toFixed(bal.width_bps >= 1000 ? 0 : 1)}%` : '—'}</em> band</span>
              </div>
              <div className="pcfoot dim">
                {vp.gauged ? 'swap fees + UP emissions' : 'swap fees only'} · open →
              </div>
            </button>
          )
        })}
      </div>
      <p className="dim boardnote">
        Capacity is how much a pool can absorb before your deposit becomes the
        book — the number that matters more than any yield figure. Band shapes
        from recorded pool behaviour.
      </p>
    </div>
  )
}
