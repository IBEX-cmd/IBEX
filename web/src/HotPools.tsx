import { useEffect, useState } from 'react'
import './ibex.css'
import upMark from './assets/up-mark.svg'
import uniMark from './assets/uniswap-mark.png'
import { ago, Brand } from './ui'
import { fetchVaultPoolAddrs, KNOWN_NAMES } from './vaultdata'
import { usePools, usePoolsAnswered, usePoolsSettled } from './poollist'
import { FACTS, route, SHIPPED_LINK } from './chainfacts'
import { HUNT_FILE, readHuntFile, shareShown, rowName, showable, type HuntFile, type HuntRow } from './hunt'

/** Top fee pools, behind "Hot pools" on the board (docs/design_hunt.md 3.4): the pools on the up. exchange and
 *  Uniswap V3 that are not on IBEX yet, highest fees first, from the list the box makes once a day. Each row
 *  offers "List this pool", which only types the address into the listing page. Nothing here asks the wallet. */
const VENUE = { up: { label: 'up.', mark: upMark }, uni: { label: 'Uniswap V3', mark: uniMark } } as const
const DEXSCREENER = FACTS.dexscreener
const EXPLORER = FACTS.scan
// a token's issuer can make an own-priced liquidity any size (design_hunt.md 3.3): from 999.5 million up the cell
// says only ">$1B", never a number that runs across the row
const fmtUsd = (v: number | null) =>
  v == null ? '—' : v >= 999.5e6 ? '>$1B' : v >= 999_500 ? `$${(v / 1e6).toFixed(v >= 9.95e6 ? 0 : 1)}M`
    : v >= 1000 ? `$${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k` : `$${Math.round(v)}`
const fmtPct = (v: number | null) => (v == null ? '—' : `${(v * 100).toFixed(v >= 0.1 ? 0 : v >= 0.01 ? 1 : 2)}%`)

export default function HotPools({ onHome }: { onHome: () => void }) {
  const [file, setFile] = useState<HuntFile | null>(null)
  useEffect(() => {
    let live = true
    fetch(`${FACTS.blob}${HUNT_FILE}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (live) setFile(readHuntFile(d, Date.now() / 1000, FACTS.id)) })
      .catch(() => { if (live) setFile({ state: 'bad' }) })
    return () => { live = false }
  }, [])
  // the vault's own pool list, read now: it holds a pool listed since the site was built
  const [vaultPools, setVaultPools] = useState<Set<string> | null | 'failed'>(null)
  useEffect(() => {
    let live = true
    fetchVaultPoolAddrs().then((s) => { if (live) setVaultPools(s ?? 'failed') })
    return () => { live = false }
  }, [])
  // every pool the site knows, curated and community, active or removed: none of them is offered for listing
  const pools = usePools()
  const settled = usePoolsSettled()
  const answered = usePoolsAnswered()
  const listed = new Set([...pools.map((p) => p.pool.toLowerCase()), ...(vaultPools instanceof Set ? vaultPools : [])])
  // the community list and the vault's pool list must both have been read: without them a pool listed today could still show
  const waiting = file === null || !settled || vaultPools === null
  const unavailable = !waiting && (file.state !== 'ok' || !answered || vaultPools === 'failed')
  const rows = !waiting && !unavailable && file.state === 'ok' ? showable(file.rows, listed, KNOWN_NAMES) : []

  return (
    <div className="ibex">
      <nav className="anav boardnav">
        <Brand onHome={onHome} />
        <div className="boardlinks">
          <a href={route('/pools')}>← All pools</a>
          <a href={route('/docs')} {...SHIPPED_LINK}>Docs</a>
        </div>
      </nav>

      <header className="boardhead hothead">
        <div>
          <h1>Top fee pools</h1>
          {/* the owner's approved wording (2026-12-26: two sentences and a link; the full account is the Docs'
              "Hot pools" section): a change to it needs his approval again */}
          <p className="dim">
            Pools not on IBEX yet, ranked by the fees they paid their liquidity providers over the last seven days.
            IBEX has checked nothing about these tokens, and a pool listed from here is a community pool, at your own
            risk. <a href={route('/docs/hot')} {...SHIPPED_LINK}>How this is measured</a>
          </p>
        </div>
      </header>

      <div className="pooltable">
        <div className="prow phead hotrow">
          <span className="pth pleft">Pool</span>
          <span className="pth">Fees a day</span>
          <span className="pth pwide">Volume 24h</span>
          <span className="pth pwide">Liquidity</span>
          <span className="pth pwide" title="Fees a day as a share of the pool's liquidity">Fees ÷ liquidity</span>
          <span />
        </div>
        {waiting && <div className="pempty dim">Loading…</div>}
        {unavailable && <div className="pempty dim">The list is not available just now.</div>}
        {!waiting && !unavailable && rows.length === 0 && <div className="pempty dim">No pool on the list today.</div>}
        {rows.map((r) => <Row key={r.pool} r={r} />)}
        {/* the owner's approved wording (2026-12-25): shown whenever a row carries the star, not only on hover.
            `pwide`: it goes where the Liquidity column goes, so on a phone, where that column and its star are not
            shown, it is not left standing under the fees (Checker at f3327a4) */}
        {rows.some((r) => r.liquidityHubOnly) && (
          <div className="pempty dim hotnote pwide">
            * IBEX has no price for this pool&apos;s other token: the figure is twice the side it can price, and can be
            far from the pool&apos;s real size.
          </div>
        )}
        {/* the owner's approved wording (2026-12-25) for a liquidity valued at the pool's own price, which the box
            writes from its change of that day; a row carries one of the two flags, never both */}
        {rows.some((r) => r.liquidityOwnPrice) && (
          <div className="pempty dim hotnote pwide">
            * IBEX has no outside price for this pool&apos;s other token: it is valued at this pool&apos;s own price.
          </div>
        )}
        {/* the dagger's footnote (the owner's approved wording, 2026-12-25). Not hidden on a phone: the Fees a day
            column, and so the dagger, shows there too. Only after a missed daily run does a row carry one */}
        {rows.some((r) => r.twoDay) && (
          <div className="pempty dim hotnote">
            † The newest daily reading behind this figure covers two days, counted as one day&apos;s average: one daily reading was missed.
          </div>
        )}
        {!waiting && !unavailable && file?.state === 'ok' && (
          <div className="pempty dim">Made {ago(file.generatedAt)} · the list is made once a day.</div>
        )}
      </div>
    </div>
  )
}

function Row({ r }: { r: HuntRow }) {
  const v = VENUE[r.venue]
  const names = r.tokens.map((t) => ({ t, ...rowName(t, KNOWN_NAMES) }))
  return (
    <div className="prow hotrow">
      <div className="pcell pleft">
        <span className="prname">
          <b>{names[0].symbol} / {names[1].symbol}</b>
          <span className="ptags">
            <span className="ptag"><img src={v.mark} alt="" width={12} height={12} />{v.label}</span>
            <span className="ptag">fee {r.fee / 10000}%</span>
            {names.filter((n) => n.own).map((n) => (
              <a key={n.t.address} className="ptag" href={`${EXPLORER}/token/${n.t.address}`} target="_blank" rel="noreferrer"
                title={`${n.symbol} is what this token calls itself. Its address: ${n.t.address}`}>
                {n.symbol} {n.t.address.slice(0, 6)}…{n.t.address.slice(-4)} ↗
              </a>
            ))}
            <a className="ptag" href={`${DEXSCREENER}/${r.pool}`} target="_blank" rel="noreferrer" title="Price chart on DexScreener">Chart ↗</a>
          </span>
        </span>
      </div>
      <span className="pcell pnum" title={`Fees on ${r.goodDays} of the last ${r.daysMeasured} measured days were 15 dollars or more.${r.twoDay ? ' The newest figure is a two-day average: one daily reading was missed.' : ''}`}>
        {/* a dagger, never the star: the star is the liquidity's, and its footnote must not be read as this figure's */}
        {fmtUsd(r.feesDay)}{r.twoDay ? '†' : ''}
      </span>
      <span className="pcell pnum pwide">{fmtUsd(r.volume24h)}</span>
      <span className="pcell pnum pwide" title={r.liquidityHubOnly ? 'IBEX has no price for the other token: this is twice the side it can price, and can be far from the pool\'s real size.'
        : r.liquidityOwnPrice ? 'IBEX has no outside price for the other token: it is valued at this pool\'s own price.' : undefined}>
        {fmtUsd(r.liquidityUsd)}{r.liquidityHubOnly || r.liquidityOwnPrice ? '*' : ''}
      </span>
      <span className="pcell pnum pwide">{fmtPct(shareShown(r))}</span>
      <a className="pcell hotlist" href={route(`/list/${r.pool}`)}>List this pool</a>
    </div>
  )
}
