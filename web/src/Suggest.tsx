import { useState, type FormEvent } from 'react'
import { isAddress } from 'viem'
import './ibex.css'
import { Brand } from './ui'
import { FACTS, route, SHIPPED_LINK } from './chainfacts'

const TG_HANDLE = /^@?[A-Za-z0-9_]{5,32}$/

/** "Suggest a pool" — two addresses, a Telegram handle and an optional note, relayed to the
 *  operator's Telegram by /api/suggest (the bot token lives server-side). */
export default function Suggest({ onHome, onBoard }: { onHome: () => void; onBoard: () => void }) {
  const [token, setToken] = useState('')
  const [pool, setPool] = useState('')
  const [tg, setTg] = useState('')
  const [note, setNote] = useState('')
  const [website, setWebsite] = useState('')   // honeypot, hidden from people
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle')
  const [err, setErr] = useState('')

  // a Telegram handle so the operator can answer: 5-32 letters, digits or
  // underscores, with or without the @ (the relay stores it with one)
  const tgOk = TG_HANDLE.test(tg)
  // a Uniswap V4 pool has no address of its own: it is named by its 32-byte id
  const poolOk = isAddress(pool) || /^0x[0-9a-fA-F]{64}$/.test(pool)
  const ready = isAddress(token) && poolOk && tgOk && state !== 'sending'

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!ready) return
    setState('sending'); setErr('')
    try {
      const r = await fetch('/api/suggest', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token, pool, tg, note, website, ...(FACTS.routePrefix ? { chain: FACTS.name } : {}) }),
      })
      if (!r.ok) {
        const j = await r.json().catch(() => ({}))
        throw new Error(j.error || `request failed (${r.status})`)
      }
      setState('sent')
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
      setState('error')
    }
  }

  return (
    <div className="ibex">
      <nav className="anav boardnav">
        <Brand onHome={onHome} />
        <div className="boardlinks">
          <a href={route('/pools')} onClick={(e) => { e.preventDefault(); onBoard() }}>← All pools</a>
          <a href={route('/docs')} {...SHIPPED_LINK}>Docs</a>
        </div>
      </nav>

      <header className="boardhead">
        <h1>Suggest a pool</h1>
        <p className="dim">
          Know a pool worth listing? Paste the token&apos;s contract address and
          the pool&apos;s contract address. It lands straight with the operator.
        </p>
      </header>

      {state === 'sent' ? (
        <p className="ok suggestdone">Sent — thank you. If it fits, you&apos;ll see it on the pools page.</p>
      ) : (
        <form className="suggest" onSubmit={submit}>
          <label>
            <span>Token contract address</span>
            <input className="addr" value={token} onChange={(e) => setToken(e.target.value.trim())}
              placeholder="0x…" spellCheck={false} autoComplete="off" />
            {token && !isAddress(token) && <small className="warn">not a valid address</small>}
          </label>
          <label>
            <span>Pool contract address, or the pool id for Uniswap V4</span>
            <input className="addr" value={pool} onChange={(e) => setPool(e.target.value.trim())}
              placeholder="0x…" spellCheck={false} autoComplete="off" />
            {pool && !poolOk && <small className="warn">not a valid address or pool id</small>}
          </label>
          <label>
            <span>Your Telegram handle <em className="dim">(so we can get back to you)</em></span>
            <input className="addr" value={tg} maxLength={33} onChange={(e) => setTg(e.target.value.trim())}
              placeholder="@handle" spellCheck={false} autoComplete="off" />
            {tg && !tgOk && <small className="warn">5 to 32 letters, digits or underscores</small>}
          </label>
          <label>
            <span>Anything else? <em className="dim">(optional)</em></span>
            <input className="addr" value={note} maxLength={280}
              onChange={(e) => setNote(e.target.value)} placeholder="venue, why it's interesting…" />
          </label>
          <label className="hp" aria-hidden="true">
            website<input tabIndex={-1} value={website} onChange={(e) => setWebsite(e.target.value)} />
          </label>
          <button type="submit" className="act primaryact" disabled={!ready}>
            {state === 'sending' ? 'Sending…' : 'Send suggestion'}
          </button>
          {state === 'error' && <p className="err">couldn&apos;t send: {err}</p>}
        </form>
      )}
    </div>
  )
}
