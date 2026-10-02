import wordmark from './assets/ibex-wordmark.png'

/** CSS-mask style for a monochrome asset: fills the image's alpha with the
 *  element's background colour, preserving line art exactly (a filter chain
 *  would only approximate the hue). One definition — Docs keeps its own
 *  light-theme variant by design. */
export const maskOf = (url: string) => ({
  WebkitMaskImage: `url(${url})`, maskImage: `url(${url})`,
})

/** The dark-theme brand button (board + dashboard navs). */
export function Brand({ onHome }: { onHome: () => void }) {
  return (
    <button className="bbrand" onClick={onHome} aria-label="IBEX — home">
      <span className="bmark bword" style={maskOf(wordmark)} />
    </button>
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
