import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import Landing from './Landing'
import Ibex from './Ibex'
import Ops from './App'
import Docs from './Docs'
import './index.css'

/** Hash routing, no dependency: #/ landing · #/app product · #/docs · #/ops. */
function Router() {
  const [hash, setHash] = useState(location.hash || '#/')
  useEffect(() => {
    const on = () => setHash(location.hash || '#/')
    addEventListener('hashchange', on)
    return () => removeEventListener('hashchange', on)
  }, [])
  const go = (h: string) => { location.hash = h }
  if (hash.startsWith('#/ops')) return <Ops />
  if (hash.startsWith('#/app')) return <Ibex onHome={() => go('#/')} />
  if (hash.startsWith('#/docs')) return <Docs onHome={() => go('#/')} />
  return <Landing onLaunch={() => go('#/app')} />
}

createRoot(document.getElementById('root')!).render(<StrictMode><Router /></StrictMode>)
