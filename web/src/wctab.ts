// One tab at a time holds the WalletConnect client (design 29.26).
// Two tabs on one WalletConnect session are two connections to the relay under one client id, and nothing says
// which of them gets the wallet's answer. So a tab starts WalletConnect only while it holds a browser lock (Web
// Locks) for the whole site; every other tab has no client at all. This file is the lock and the hand-over between
// tabs, and nothing else: it knows no wallet. It is handed the browser's parts, so a test can drive it.

/** what a tab got when it asked: the lock, a lock held by another tab, or no lock to ask for (today's behaviour) */
export type Hold = 'held' | 'elsewhere' | 'off'
/** why a holder will not let go now: a request is with the wallet, its window to connect a wallet is open, or one
 *  of the page's actions is under way with no request open (between two of its transactions, or waiting on the chain) */
export type Busy = 'wallet' | 'pairing' | 'run'

type Msg = { k: 'ask' | 'busy' | 'pairing' | 'run' | 'released'; id: string }

export interface TabEnv {
  /** navigator.locks, or null where the browser has none */
  locks: { request: (name: string, opts: { ifAvailable?: boolean; steal?: boolean }, cb: (lock: unknown) => unknown) => Promise<unknown> } | null
  /** a BroadcastChannel of the site, or null */
  channel: { post: (m: Msg) => void; on: (cb: (m: Msg) => void) => void } | null
  wait: (ms: number) => Promise<void>
  id: () => string
}
export interface TabHooks {
  busy: () => Busy | null
  /** stop using the client and close its connection; the lock is released only after this has ended */
  give: () => Promise<void>
  /** the lock has left this tab: given (forced false) or taken by force (true). The tab reloads when it can */
  gone: (forced: boolean) => void
}

/** how long a lock request may take before the tab counts the lock as not free */
export const LOCK_SLOW_MS = 1000
/** how long another tab has to answer before the lock is taken by force, and how long a released lock is asked for */
export const ANSWER_MS = 2000
const POLL_MS = 100
/** how long a holder's own closing may take before it lets go anyway (the relayer bounds its close at 2 s) */
export const GIVE_MS = 1000

export function makeTab(env: TabEnv, hooks: TabHooks, name = 'ibex.wc') {
  const on = env.locks !== null && env.channel !== null
  let release: (() => void) | null = null
  const waiters = new Map<string, (k: Msg['k']) => void>()

  /** hold the lock until release() or until it is taken by force; `got` runs once it is held */
  const holdIn = (got: () => void) => new Promise<void>((done) => { release = done; got() })
  const taken = () => { if (release) { release = null; hooks.gone(true) } }

  /** ask for the lock if it is free. Never waits for another tab. */
  let asking: Promise<Hold> | null = null
  const ask = (): Promise<Hold> => {
    if (!on) return Promise.resolve('off')
    if (release) return Promise.resolve('held')
    // two asks at once in one tab are one request: a second request would find the first one's lock "elsewhere"
    if (!asking) asking = askOnce().finally(() => { asking = null })
    return asking
  }
  const askOnce = (): Promise<Hold> => {
    return new Promise<Hold>((res) => {
      let settled = false, late = false, mine = false
      const end = (h: Hold) => { if (!settled) { settled = true; res(h) } }
      let p: Promise<unknown>
      try {
        p = env.locks!.request(name, { ifAvailable: true }, (lock) => {
          if (!lock) { end('elsewhere'); return undefined }
          // a request that settles after the tab stopped waiting lets go at once: the tab already watches
          if (late) return undefined
          mine = true
          return holdIn(() => end('held'))
        })
      } catch { end('off'); return }
      // a request that throws is a browser without a working lock: today's behaviour. One that ends in an abort
      // after the lock was held is another tab taking it by force.
      p.then(() => undefined, () => { if (mine) taken(); else end('off') })
      void env.wait(LOCK_SLOW_MS).then(() => { if (!settled) { late = true; end('elsewhere') } })
    })
  }

  const steal = (): Promise<void> => new Promise<void>((res, rej) => {
    let mine = false
    let p: Promise<unknown>
    try { p = env.locks!.request(name, { steal: true }, () => { mine = true; return holdIn(res) }) } catch (e) { rej(e); return }
    p.then(() => undefined, (e) => { if (mine) taken(); else rej(e) })
  })

  /** Bring the wallet to this tab: ask the holder first; take by force only when no tab answers.
   *  `forced` says the lock was taken from a tab that never answered. */
  const take = async (): Promise<{ r: 'held' | 'off' | Busy; forced: boolean }> => {
    let a: Msg['k'] | null = null
    // two rounds of asking before anything is taken by force: the tab that held when this one first asked may
    // have given the wallet to a third tab in the meantime, and that tab is asked too
    for (let round = 0; round < 2; round++) {
      const h0 = await ask()
      if (h0 !== 'elsewhere') return { r: h0, forced: false }
      const id = env.id()
      const answer = new Promise<Msg['k'] | null>((res) => {
        waiters.set(id, res)
        void env.wait(ANSWER_MS).then(() => res(null))
      })
      env.channel!.post({ k: 'ask', id })
      a = await answer
      waiters.delete(id)
      if (a === 'busy') return { r: 'wallet', forced: false }
      if (a === 'pairing') return { r: 'pairing', forced: false }
      if (a === 'run') return { r: 'run', forced: false }
      if (a === 'released') {
        // the release and its message travel separately: keep asking for a moment
        for (let i = 0; i < ANSWER_MS / POLL_MS; i++) {
          const h = await ask()
          if (h !== 'elsewhere') return { r: h, forced: false }
          await env.wait(POLL_MS)
        }
        // released, and still not free: another tab got it first. It is asked in the next round.
      }
    }
    const h1 = await ask()
    if (h1 !== 'elsewhere') return { r: h1, forced: false }
    // two rounds without the lock: taken by force, and the tab says so
    await steal()
    return { r: 'held', forced: true }
  }

  env.channel?.on((m) => {
    if (m.k !== 'ask') { waiters.get(m.id)?.(m.k); return }
    if (!release) return
    const b = hooks.busy()
    if (b) { env.channel!.post({ k: b === 'wallet' ? 'busy' : b, id: m.id }); return }
    const r = release
    release = null   // from here this tab holds nothing, whatever give() does
    // a closing that hangs must not leave this tab with no wallet and no reload: it lets go after GIVE_MS anyway
    void Promise.race([hooks.give().catch(() => undefined), env.wait(GIVE_MS)]).then(() => {
      r()
      env.channel!.post({ k: 'released', id: m.id })
      hooks.gone(false)
    })
  })

  return { on, ask, take, holding: () => release !== null }
}

/** the browser's parts, or nulls where it lacks them */
export function browserEnv(): TabEnv {
  const locks = typeof navigator !== 'undefined' && 'locks' in navigator && navigator.locks ? navigator.locks : null
  let channel: TabEnv['channel'] = null
  if (locks && typeof BroadcastChannel !== 'undefined') {
    try {
      const ch = new BroadcastChannel('ibex.wc')
      channel = { post: (m) => ch.postMessage(m), on: (cb) => { ch.onmessage = (e) => { const d = e.data as Msg | undefined; if (d && typeof d.k === 'string' && typeof d.id === 'string') cb(d) } } }
    } catch { /* no channel: no lock either */ }
  }
  return {
    locks: locks as TabEnv['locks'], channel,
    wait: (ms) => new Promise((r) => setTimeout(r, ms)),
    id: () => Math.random().toString(36).slice(2) + Date.now().toString(36),
  }
}
