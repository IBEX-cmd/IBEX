import { Logo } from './Wordmark'
import { FACTS, badgeOf, markOf, markOfId, switchLinks } from './chainfacts'

const BADGE = badgeOf(FACTS)
const MARK = markOf(FACTS)

/** A chain's own mark, unchanged, at the size its owner's rules allow (22px: Robinhood Chain's least is 20). */
const Mark = ({ src }: { src: string | null }) => (src ? <img className="cmark" src={src} alt="" width={22} height={22} /> : null)

/** The dark-theme brand button (board + dashboard navs). Beside it, where another chain is shown: this chain's chip
 *  and a chip for each other chain; where none is, the chain's badge if it has one. */
export function Brand({ onHome }: { onHome: () => void }) {
  const home = (
    <button className="bbrand" onClick={onHome} aria-label="IBEX — home">
      <Logo className="bword" />
    </button>
  )
  // the other chains' pages, each in a tab of its own: this page stays as it is, with what was typed into it
  const others = switchLinks(location.hash)
  if (!BADGE && others.length === 0) return home
  return (
    <span className="bbrandrow">
      {home}
      {others.length === 0 && BADGE && <span className="cbadge" style={{ background: BADGE.colour, color: BADGE.onColour }}>{BADGE.text}</span>}
      {others.length > 0 && <span className="cchip chere"><Mark src={MARK} />{FACTS.name}</span>}
      {others.map((o) => <a key={o.id} className="cchip cswitch" href={o.href} target="_blank" rel="noopener" title={`Opens IBEX on ${o.name} in a new tab.`}><Mark src={markOfId(o.id)} />{o.name}<span className="cnew" aria-hidden="true">↗</span></a>)}
    </span>
  )
}

/** "12m ago" / "3h ago" / "2d ago" for a unix-seconds stamp; '—' when unset. */
export const ago = (sec: number) => {
  if (!sec) return '—'
  const d = Math.floor(Date.now() / 1000) - sec
  if (d < 3600) return `${Math.floor(d / 60)}m ago`
  if (d < 86400) return `${Math.floor(d / 3600)}h ago`
  return `${Math.floor(d / 86400)}d ago`
}

/** "moments" / "12 minutes" / "10 hours" / "2 days 3 hours" since a unix-seconds stamp, spelled out. */
export const since = (sec: number) => {
  const d = Math.max(0, Math.floor(Date.now() / 1000) - sec)
  const n = (v: number, unit: string) => `${v} ${unit}${v === 1 ? '' : 's'}`
  if (d < 60) return 'moments'
  if (d < 3600) return n(Math.floor(d / 60), 'minute')
  if (d < 86400) return n(Math.floor(d / 3600), 'hour')
  return `${n(Math.floor(d / 86400), 'day')} ${n(Math.floor((d % 86400) / 3600), 'hour')}`
}
