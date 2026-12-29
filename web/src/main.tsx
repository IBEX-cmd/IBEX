import { Component, StrictMode, useEffect, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import Landing from './Landing'
import Ibex from './Ibex'
import Docs from './Docs'
import Academy from './Academy'
import Pools from './Pools'
import Suggest from './Suggest'
import ListPool from './ListPool'
import HotPools from './HotPools'
import NewVersion from './NewVersion'
import { captureRef } from './referral'
import { appViewKey, parseDepositLink, parseWatchLink } from './agentlink'
import { parseListLink } from './hunt'
import './index.css'
import { chainOfHash, coloursCss, FACTS, isShippedPath, pathOf, route } from './chainfacts'

/** Hash routing, no dependency: #/ landing · #/pools board · #/app dashboard
 *  (optionally #/app/<poolId> focused on one pool) · #/positions the wallet's positions · #/docs · #/academy.
 *  Two links an agent can hand to its user (docs/design_agent_links.md): #/app/<poolId>/deposit?… opens that
 *  pool's deposit form with values typed in, #/positions/<address> shows one address read-only.
 *  IA decision 2026-08-31: Launch App opens the pool board; picking a pool
 *  opens the dashboard focused on it. #/app alone stays the full dashboard. */
function Router() {
  const [hash, setHash] = useState(pathOf(location.hash) || '#/')
  useEffect(() => {
    captureRef()   // `?ref=0x…` on any landing URL is remembered for the first deposit
    const on = () => {
      // an address that names another chain than this page's: the page is loaded again as that chain's, whole
      // (it cannot happen while one chain is configured)
      if (chainOfHash(location.hash) !== FACTS.id) { location.reload(); return }
      setHash(pathOf(location.hash) || '#/')
    }
    addEventListener('hashchange', on)
    return () => removeEventListener('hashchange', on)
  }, [])
  const go = (h: string) => { location.hash = h }
  // The Docs and the Video Academy are one chain's (chainfacts.ts, routeIn). An address that asks for them under
  // another chain's prefix is sent to that chain's: route() gives its address, and the listener above then loads
  // the page again as that chain's. Nothing of them is drawn here.
  const elsewhere = !FACTS.bundled && isShippedPath(hash.slice(1))
  useEffect(() => {
    if (elsewhere) location.replace(location.pathname + location.search + route(hash.slice(1)))
  }, [elsewhere, hash])
  if (elsewhere) return null
  if (hash.startsWith('#/app')) {
    // Any path segment is passed through: Ibex tells the user when a deep
    // link doesn't resolve, instead of a near-miss silently opening a
    // different screen (audit 2026-09-01).
    const focus = hash.match(/^#\/app\/([^/?#]+)/)?.[1] ?? null
    // keyed on the focus (lower case: appViewKey) so a jump from one pool link to another remounts
    // (per-pool UI state — open chart, forms — starts clean for the new pool)
    // '#/app/<poolId>/simulate' opens that pool with the simulator open (from the board's Simulator link)
    const simulate = /^#\/app\/[^/?#]+\/simulate$/.test(hash)
    // '#/app/<poolId>/replay/<positionId>': that pool's chart replays the position (docs/design_position_replay.md)
    const rm = hash.match(/^#\/app\/[^/?#]+\/replay\/([0-9]{1,9})$/)
    const replayId = rm ? Number(rm[1]) : null
    // a filled-in link is handed over as its own text: the dashboard reads it once, and takes it out of the
    // address bar when its values are used (the key stays the pool, so that change does not remount the form)
    const link = parseDepositLink(hash) ? hash : null
    return <Ibex key={appViewKey(hash)} onHome={() => go(route('/'))} focusPoolId={focus} simulate={simulate} onBoard={() => go(route('/pools'))} replayId={replayId} link={link} />
  }
  if (hash.startsWith('#/positions')) {
    // the wallet's open and closed positions, one total, a CSV (docs/design_my_positions.md): a view of the dashboard
    // '#/positions/<address>': that address, read-only and not remembered. It is part of the key, so going
    // on to '#/positions' is a new mount that shows what this browser had before
    const watch = parseWatchLink(hash)
    return <Ibex key={`positions:${watch ?? ''}`} onHome={() => go(route('/'))} focusPoolId={null} simulate={false} onBoard={() => go(route('/pools'))} view="positions" watch={watch} />
  }
  if (hash.startsWith('#/pools')) {
    // '#/pools/simulate': the board in "pick a pool to simulate" state (owner, 2026-12-06)
    const pick = hash.startsWith('#/pools/simulate')
    return <Pools pickSim={pick} onHome={() => go(route('/'))} onOpen={(id) => go(route(`/app/${id}${pick ? '/simulate' : ''}`))} />
  }
  if (hash.startsWith('#/hot')) {
    // Top fee pools, behind "Hot pools" on the board (docs/design_hunt.md 3.4)
    return <HotPools onHome={() => go(route('/'))} />
  }
  if (hash.startsWith('#/list')) {
    // '#/list/<address>' types that pool's address into the form once (from Top fee pools)
    return <ListPool prefill={parseListLink(hash)} stray={hash.startsWith('#/list/') && parseListLink(hash) === null} onHome={() => go(route('/'))} onBoard={() => go(route('/pools'))} onOpen={(id) => go(route(`/app/${id}`))} />
  }
  if (hash.startsWith('#/suggest')) {
    return <Suggest onHome={() => go(route('/'))} onBoard={() => go(route('/pools'))} />
  }
  if (hash.startsWith('#/academy')) {
    // the Video Academy: short videos of single tasks ('#/academy#<id>' is not a thing: one page, no deep links)
    return <Academy onHome={() => go(route('/'))} />
  }
  if (hash.startsWith('#/docs')) {
    // '#/docs/<sectionId>' deep-links a docs section (e.g. contracts)
    const section = hash.match(/^#\/docs\/([\w-]+)/)?.[1] ?? null
    return <Docs onHome={() => go(route('/'))} scrollTo={section} />
  }
  return <Landing onLaunch={() => go(route('/pools'))} />
}

/** A render error in one view must not be a white page for the whole app
 *  (gate-2 review 2026-09-07): show what happened and a way back. */
class Boundary extends Component<{ children: ReactNode }, { err: string | null }> {
  state = { err: null as string | null }
  static getDerivedStateFromError(e: unknown) { return { err: String((e as { message?: string })?.message ?? e).slice(0, 200) } }
  render() {
    if (this.state.err) return (
      <div style={{ padding: '2rem', fontFamily: 'system-ui, sans-serif' }}>
        <p><strong>Something went wrong drawing this page.</strong></p>
        <p style={{ opacity: 0.7 }}>{this.state.err}</p>
        <p><a href={route('/')} onClick={() => setTimeout(() => location.reload(), 0)}>Back to the start</a></p>
      </div>
    )
    return this.props.children
  }
}

/** A tab that was open across a deploy asks for a lazy chunk by its old hashed
 *  name and gets a 404 (owner's dashboard, 2026-10-02): load the new build
 *  instead of showing the error. Once a minute at most, so a chunk that is
 *  really missing ends on the Boundary rather than in a reload loop. */
addEventListener('vite:preloadError', () => {
  if (!navigator.onLine) return   // offline: a reload would only swap the app for the browser's offline page
  try {
    const last = Number(sessionStorage.getItem('ibex.chunkReload') ?? 0)
    if (Date.now() - last < 60_000) return
    sessionStorage.setItem('ibex.chunkReload', String(Date.now()))
  } catch { return }
  location.reload()
})

// the page's chain may bring its own accent colours for the app's views: one style rule, written before anything is drawn
{
  const css = coloursCss(FACTS)
  if (css) { const el = document.createElement('style'); el.id = 'chain-colours'; el.textContent = css; document.head.appendChild(el) }
}

createRoot(document.getElementById('root')!).render(<StrictMode><Boundary><Router /></Boundary><NewVersion /></StrictMode>)
