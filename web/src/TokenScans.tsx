import { useEffect, useState } from 'react'
import { ago } from './ui'
import { fetchTokenScans, isCuratedToken, type TokenScan, type VaultPool } from './vaultdata'

/** hoodscanner's verdicts, once read: undefined while loading, null when the file could not be read */
function useTokenScans(on: boolean): Map<string, TokenScan> | null | undefined {
  const [scans, setScans] = useState<Map<string, TokenScan> | null | undefined>(undefined)
  useEffect(() => {
    if (!on) return
    let dead = false
    fetchTokenScans().then((m) => { if (!dead) setScans(m) })
    return () => { dead = true }
  }, [on])
  return scans
}

/** the few words for one verdict; a scan that could not finish is never worded as clean */
const WORDS: Record<TokenScan['kind'], string> = { trap: 'trap', high: 'high risk', some: 'some risk', none: 'no red flags found' }
const words = (s: TokenScan) => (s.kind === 'none' && s.unread ? 'scan incomplete' : WORDS[s.kind])
const bad = (s: TokenScan) => s.kind === 'trap' || s.kind === 'high'

/** What hoodscanner says about a community pool's tokens (the ones IBEX does not list itself).
 *  `short` is the pool table's tag; the long form lists the red flags too. Shown, never enforced:
 *  no button on the page reads this. */
export function TokenScans({ vp, short }: { vp: VaultPool; short?: boolean }) {
  const scans = useTokenScans(!!vp.community)
  if (!vp.community || scans === undefined) return null
  const tokens = [vp.token0, vp.token1].filter((t) => !isCuratedToken(t.addr))
  if (tokens.length === 0) return null
  if (short) {
    return (
      <>
        {tokens.map((t) => {
          // the file not read is not "not scanned": the published verdict may be a trap (Checker on 175bc59)
          if (!scans) return <span key={t.addr} className="ptag scan">hoodscanner: {t.symbol} result not loaded</span>
          const s = scans.get(t.addr.toLowerCase())
          if (!s) return <span key={t.addr} className="ptag scan">hoodscanner: {t.symbol} not scanned yet</span>
          const text = `hoodscanner: ${t.symbol} ${words(s)}`
          return s.url
            ? <a key={t.addr} className={`ptag scan${bad(s) ? ' warn' : ''}`} href={s.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>{text} ↗</a>
            : <span key={t.addr} className={`ptag scan${bad(s) ? ' warn' : ''}`}>{text}</span>
        })}
      </>
    )
  }
  return (
    <>
      {tokens.map((t) => {
        if (!scans) return <p key={t.addr} className="dim">hoodscanner&apos;s result for {t.symbol} could not be loaded just now.</p>
        const s = scans.get(t.addr.toLowerCase())
        if (!s) return <p key={t.addr} className="dim">hoodscanner has not scanned {t.symbol} yet.</p>
        return (
          <p key={t.addr} className={bad(s) ? 'warn' : undefined}>
            <b>hoodscanner on {t.symbol}: {words(s)}.</b>
            {s.reds.length > 0 && <> {s.reds.join(' · ')}.</>}
            {s.kind === 'none' && s.unread && <> One of its checks did not run, so finding no red flags is not a clean result.</>}
            {s.kind === 'none' && !s.unread && <> That is the result of an automatic scan, not a guarantee.</>}
            {s.scannedAt !== null && <> Scanned {ago(s.scannedAt)}.</>}
            {s.url && <> <a href={s.url} target="_blank" rel="noreferrer">Report ↗</a></>}
          </p>
        )
      })}
    </>
  )
}
