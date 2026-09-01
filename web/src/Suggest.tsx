import { useState, type FormEvent } from 'react'
import { isAddress } from 'viem'
import './ibex.css'
import { Brand } from './ui'

/** "Suggest a pool" — two addresses and an optional note, relayed to the
 *  operator's Telegram by /api/suggest (the bot token lives server-side). */
export default function Suggest({ onHome, onBoard }: { onHome: () => void; onBoard: () => void }) {
  const [token, setToken] = useState('')
  const [pool, setPool] = useState('')
  const [note, setNote] = useState('')
  const [website, setWebsite] = useState('')   // honeypot, hidden from people
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle')
  const [err, setErr] = useState('')

  const ready = isAddress(token) && isAddress(pool) && state !== 'sending'

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!ready) return
    setState('sending'); setErr('')
    try {
      const r = await fetch('/api/suggest', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token, pool, note, website }),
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
          <a href="#/pools" onClick={(e) => { e.preventDefault(); onBoard() }}>← the board</a>
          <a href="#/docs">docs</a>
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
        <p className="ok suggestdone">Sent — thank you. If it fits, you&apos;ll see it on the board.</p>
      ) : (
        <form className="suggest" onSubmit={submit}>
          <label>
            <span>Token contract address</span>
            <input className="addr" value={token} onChange={(e) => setToken(e.target.value.trim())}
              placeholder="0x…" spellCheck={false} autoComplete="off" />
            {token && !isAddress(token) && <small className="warn">not a valid address</small>}
          </label>
          <label>
            <span>Pool contract address</span>
            <input className="addr" value={pool} onChange={(e) => setPool(e.target.value.trim())}
              placeholder="0x…" spellCheck={false} autoComplete="off" />
            {pool && !isAddress(pool) && <small className="warn">not a valid address</small>}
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
            {state === 'sending' ? 'sending…' : 'send suggestion'}
          </button>
          {state === 'error' && <p className="err">couldn&apos;t send: {err}</p>}
        </form>
      )}
    </div>
  )
}
