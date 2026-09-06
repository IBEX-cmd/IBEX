import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import Landing from './Landing'
import Ibex from './Ibex'
import Ops from './App'
import Docs from './Docs'
import Pools from './Pools'
import Suggest from './Suggest'
import { captureRef } from './referral'
import './index.css'

/** Hash routing, no dependency: #/ landing · #/pools board · #/app dashboard
 *  (optionally #/app/<poolId> focused on one pool) · #/docs · #/ops.
 *  IA decision 2026-08-31: Launch App opens the pool board; picking a pool
 *  opens the dashboard focused on it. #/app alone stays the full dashboard. */
function Router() {
  const [hash, setHash] = useState(location.hash || '#/')
  useEffect(() => {
    captureRef()   // `?ref=0x…` on any landing URL is remembered for the first deposit
    const on = () => setHash(location.hash || '#/')
    addEventListener('hashchange', on)
    return () => removeEventListener('hashchange', on)
  }, [])
  const go = (h: string) => { location.hash = h }
  if (hash.startsWith('#/ops')) return <Ops />
  if (hash.startsWith('#/app')) {
    // Any path segment is passed through: Ibex tells the user when a deep
    // link doesn't resolve, instead of a near-miss silently opening a
    // different screen (audit 2026-09-01).
    const focus = hash.match(/^#\/app\/([^/?#]+)/)?.[1] ?? null
    // keyed on the focus so a jump from one pool link to another remounts
    // (per-pool UI state — open chart, forms — starts clean for the new pool)
    return <Ibex key={focus ?? 'all'} onHome={() => go('#/')} focusPoolId={focus} onBoard={() => go('#/pools')} />
  }
  if (hash.startsWith('#/pools')) {
    return <Pools onHome={() => go('#/')} onOpen={(id) => go(`#/app/${id}`)} />
  }
  if (hash.startsWith('#/suggest')) {
    return <Suggest onHome={() => go('#/')} onBoard={() => go('#/pools')} />
  }
  if (hash.startsWith('#/docs')) {
    // '#/docs/<sectionId>' deep-links a docs section (e.g. contracts)
    const section = hash.match(/^#\/docs\/([\w-]+)/)?.[1] ?? null
    return <Docs onHome={() => go('#/')} scrollTo={section} />
  }
  return <Landing onLaunch={() => go('#/pools')} />
}

createRoot(document.getElementById('root')!).render(<StrictMode><Router /></StrictMode>)
