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
