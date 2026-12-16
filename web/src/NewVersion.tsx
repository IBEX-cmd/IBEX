import { useEffect, useState } from 'react'
import { entryOf, isNewer } from './buildname'

const EVERY_MS = 10 * 60_000
const APART_MS = 60_000

/** One line at the foot of the screen when a newer build is out than the one this tab runs (owner, 2026-12-16:
 *  a tab from before a deploy showed the old buttons). Asked when the tab is looked at again and every ten
 *  minutes while it is; it never reloads by itself. Wording approved by the owner 2026-12-16. */
export default function NewVersion() {
  const [out, setOut] = useState(false)
  useEffect(() => {
    if (out) return
    const mine = entryOf(document.documentElement.outerHTML)
    if (!mine) return   // the dev server: no built entry
    let last = Date.now(), gone = false
    const ask = async () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < APART_MS) return
      last = Date.now()
      try {
        const r = await fetch('/', { cache: 'no-store' })
        if (r.ok && isNewer(mine, entryOf(await r.text())) && !gone) setOut(true)
      } catch { /* offline or refused: asked again later */ }
    }
    const t = setInterval(ask, EVERY_MS)
    document.addEventListener('visibilitychange', ask)
    return () => { gone = true; clearInterval(t); document.removeEventListener('visibilitychange', ask) }
  }, [out])
  if (!out) return null
  return (
    <div className="newversion" role="status">
      A new version of this page is out. <button onClick={() => location.reload()}>Reload</button> to get it.
    </div>
  )
}
