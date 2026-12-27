// One tab at a time holds the WalletConnect client (src/wctab.ts), against its design (29.26).
// Several "tabs" over one made-up lock manager and channel, on a made-up clock. Run: `node wctab.test.mjs`.
import assert from 'node:assert/strict'
if (!process.features?.typescript) { console.log('wctab: SKIPPED, this Node does not read .ts files'); process.exit(0) }
const { makeTab, LOCK_SLOW_MS, ANSWER_MS, GIVE_MS } = await import('./src/wctab.ts')

let checks = 0
const eq = (got, want, what) => { checks++; assert.deepEqual(got, want, what) }

/** one browser: a lock, a channel, a clock. `slow` delays every lock request by that many ms. */
function world() {
  let now = 0, seq = 0
  const timers = []
  const wait = (ms) => new Promise((r) => { timers.push({ at: now + ms, r, n: seq++ }) })
  const flush = async () => { for (let i = 0; i < 50; i++) await Promise.resolve() }
  /** run the clock forward by ms, timers in order */
  const run = async (ms) => {
    const end = now + ms
    for (;;) {
      await flush()
      timers.sort((a, b) => a.at - b.at || a.n - b.n)
      if (!timers.length || timers[0].at > end) break
      const t = timers.shift(); now = t.at; t.r()
    }
    now = end; await flush()
  }
  let held = null   // { owner, abort }
  const tabs = []
  const mkLocks = (owner, o) => o.noLocks ? null : {
    request: (name, opts, cb) => {
      if (o.throws) throw new Error('SecurityError')
      if (tabs[owner]?.gone_) return new Promise(() => {})   // a closed page's code no longer runs
      const go = () => new Promise((res, rej) => {
        if (opts.steal) { if (held) { const h = held; held = null; h.abort(Object.assign(new Error('Lock broken by another request with the \'steal\' option.'), { name: 'AbortError' })) } }
        else if (held) { Promise.resolve(cb(null)).then(res, rej); return }
        const me = { owner, abort: rej }
        held = me
        Promise.resolve(cb({ name })).then((v) => { if (held === me) held = null; res(v) }, (e) => { if (held === me) held = null; rej(e) })
      })
      return o.slow ? wait(o.slow).then(go) : go()
    },
  }
  const listeners = []
  const mkChannel = (owner) => ({
    post: (m) => { for (const l of listeners) if (l.owner !== owner && !l.dead()) void wait(1).then(() => l.cb(m)) },
    on: (cb) => { listeners.push({ owner, cb, dead: () => tabs[owner]?.dead }) },
  })
  const tab = (o = {}) => {
    const owner = tabs.length
    const st = { busy: null, gave: 0, gone: [], dead: false, giveMs: o.giveMs ?? 0, order: [] }
    tabs.push(st)
    st.t = makeTab({ locks: mkLocks(owner, o), channel: o.noLocks ? null : mkChannel(owner), wait, id: () => 'q' + seq++ }, {
      busy: () => st.busy,
      give: async () => { st.order.push('give start'); if (st.giveMs === Infinity) await new Promise(() => {}); if (st.giveMs) await wait(st.giveMs); st.gave++; st.order.push('give end') },
      gone: (forced) => { st.gone.push(forced); st.order.push('gone') },
    })
    /** the tab's page goes away: its lock is freed, it hears nothing more */
    st.close = () => { st.dead = true; st.gone_ = true; if (held?.owner === owner) held = null }
    return st
  }
  return { tab, run, holder: () => held?.owner ?? null }
}
const settle = async (w, p, ms = 0) => { let v; p.then((x) => { v = x }); await w.run(ms); return v }

// a lone tab: gets the lock, keeps it, asks again and still has it
{
  const w = world(); const a = w.tab()
  eq(await settle(w, a.t.ask()), 'held', 'a lone tab holds')
  eq(a.t.holding(), true, 'and says so')
  eq(await settle(w, a.t.ask()), 'held', 'asking again while holding')
  eq(w.holder(), 0, 'one lock')
}
// a second tab finds it not free and takes nothing
{
  const w = world(); const a = w.tab(), b = w.tab()
  await settle(w, a.t.ask())
  eq(await settle(w, b.t.ask()), 'elsewhere', 'the second tab watches')
  eq(b.t.holding(), false, 'and holds nothing')
  eq(a.gone, [], 'the holder was not disturbed by a plain ask')
}
// no API, or a request that throws: today's behaviour
{
  const w = world(); const a = w.tab({ noLocks: true }), b = w.tab({ throws: true })
  eq(a.t.on, false, 'no API: off'); eq(await settle(w, a.t.ask()), 'off', 'no API answers off')
  eq(await settle(w, b.t.ask()), 'off', 'a request that throws answers off')
  eq((await settle(w, a.t.take())), { r: 'off', forced: false }, 'take with no API is off, not forced')
}
// a slow lock request counts as not free, and lets go at once when it settles late
{
  const w = world(); const a = w.tab({ slow: LOCK_SLOW_MS + 500 })
  eq(await settle(w, a.t.ask(), LOCK_SLOW_MS), 'elsewhere', 'slow: the tab watches')
  await w.run(1000)
  eq(a.t.holding(), false, 'the late grant is not kept')
  eq(w.holder(), null, 'and the lock is free again')
}
// take-over, the normal way: asked, the holder gives, then the taker holds; the holder's order is give, release, gone
{
  const w = world(); const a = w.tab({ giveMs: 300 }), b = w.tab()
  await settle(w, a.t.ask())
  let got; b.t.take().then((x) => { got = x })
  await w.run(100)
  eq(w.holder(), 0, 'while the holder is still closing its connection the lock has not moved')
  eq(got, undefined, 'and the taker has nothing yet')
  await w.run(1000)
  eq(got, { r: 'held', forced: false }, 'the taker holds, not by force')
  eq(w.holder(), 1, 'the lock is with the taker')
  eq(a.order, ['give start', 'give end', 'gone'], 'the holder closed first, then let go')
  eq(a.gone, [false], 'the holder was told it gave'); eq(a.t.holding(), false, 'and holds nothing')
}
// a busy holder refuses and nothing moves, for a request with the wallet and for an open QR window
for (const [busy, want] of [['wallet', 'wallet'], ['pairing', 'pairing'], ['run', 'run']]) {
  const w = world(); const a = w.tab(), b = w.tab()
  await settle(w, a.t.ask()); a.busy = busy
  eq(await settle(w, b.t.take(), ANSWER_MS * 3), { r: want, forced: false }, `busy (${busy}) is answered`)
  eq(w.holder(), 0, 'the lock stayed with the busy tab'); eq(a.gave, 0, 'it closed nothing'); eq(a.gone, [], 'and was not told to go')
  eq(b.t.holding(), false, 'the refused tab holds nothing')
  // once it has finished, the next press takes it
  a.busy = null
  eq(await settle(w, b.t.take(), ANSWER_MS), { r: 'held', forced: false }, 'pressed again after it finished')
}
// a holder that never answers: taken by force after the wait, and it is told so when it wakes
{
  const w = world(); const a = w.tab(), b = w.tab()
  await settle(w, a.t.ask()); a.dead = true   // frozen: hears nothing, still holds
  let got; b.t.take().then((x) => { got = x })
  await w.run(ANSWER_MS * 2 - 10)
  eq(got, undefined, 'nothing by force before it has asked twice'); eq(w.holder(), 0, 'still with the silent tab')
  await w.run(50)
  eq(got, { r: 'held', forced: true }, 'taken by force'); eq(w.holder(), 1, 'the lock moved')
  eq(a.gone, [true], 'the tab taken from learns it was by force'); eq(a.gave, 0, 'it was never asked to give')
  eq(a.t.holding(), false, 'and holds nothing')
}
// the holder's tab is closed: the next ask is simply granted, no force
{
  const w = world(); const a = w.tab(), b = w.tab()
  await settle(w, a.t.ask()); a.close()
  eq(await settle(w, b.t.take()), { r: 'held', forced: false }, 'a closed holder: the lock was free')
}
// two tabs ask at once: the lock decides, exactly one ends holding
{
  const w = world(); const a = w.tab(), b = w.tab(), c = w.tab()
  await settle(w, a.t.ask())
  let gb, gc; b.t.take().then((x) => { gb = x }); c.t.take().then((x) => { gc = x })
  await w.run(ANSWER_MS * 4)
  eq([b.t.holding(), c.t.holding()].filter(Boolean).length, 1, 'one holder after two take-overs at once')
  eq(a.t.holding(), false, 'the first holder let go')
  eq(a.gave, 1, 'it gave once')
  eq(gb.r === 'held' && gc.r === 'held', true, 'both presses ended (the later one took from the earlier)')
  eq([gb.forced, gc.forced], [false, false], 'and neither by force: the second asked the tab that had just got it')
  eq([b.gone, c.gone].flat(), [false], 'the tab that had just got it was asked and gave, not broken into')
}
// a tab that asked and was closed before the answer: the holder has let go, nobody holds, the next tab gets it free
{
  const w = world(); const a = w.tab(), b = w.tab(), c = w.tab()
  await settle(w, a.t.ask())
  b.t.take(); b.close()
  await w.run(ANSWER_MS * 3)
  eq(a.t.holding(), false, 'the holder gave'); eq(w.holder(), null, 'nobody holds')
  eq(await settle(w, c.t.ask()), 'held', 'the next tab shown takes it')
}
// a tab that holds and "takes" keeps what it has, and never breaks its own lock
{
  const w = world(); const a = w.tab()
  await settle(w, a.t.ask())
  eq(await settle(w, a.t.take()), { r: 'held', forced: false }, 'a holder taking is a no-op')
  eq(a.gone, [], 'its lock was not broken')
}
// a tab that does not hold ignores an ask (it stays silent; the asker then waits out the two seconds)
{
  const w = world(); const a = w.tab(), b = w.tab(), c = w.tab()
  await settle(w, a.t.ask())
  let got; c.t.take().then((x) => { got = x })
  await w.run(ANSWER_MS * 3)
  eq(b.gave, 0, 'a watching tab gives nothing'); eq(b.gone, [], 'and is not told to go')
  eq(got, { r: 'held', forced: false }, 'the holder answered, so not by force')
}
// two asks at once in ONE tab are one request: both hold, neither sees its own lock as another tab's
{
  const w = world(); const a = w.tab()
  let x, y; a.t.ask().then((v) => { x = v }); a.t.ask().then((v) => { y = v })
  await w.run(10)
  eq([x, y], ['held', 'held'], 'two asks at once in one tab')
  let t1, t2; const b = w.tab(); await settle(w, b.t.ask())
  eq(b.t.holding(), false, 'the second tab watches')
}
// a holder whose closing never ends still lets go, is told so, and the taker is not "by force"
{
  const w = world(); const a = w.tab({ giveMs: Infinity }), b = w.tab()
  await settle(w, a.t.ask())
  eq(await settle(w, b.t.take(), GIVE_MS + ANSWER_MS), { r: 'held', forced: false }, 'a hanging close is cut short')
  eq(a.gone, [false], 'the holder is told it gave, so it reloads'); eq(a.t.holding(), false, 'and holds nothing')
  eq(w.holder(), 1, 'the lock moved')
}
// a slow closing, longer than the bound: the same
{
  const w = world(); const a = w.tab({ giveMs: 2500 }), b = w.tab()
  await settle(w, a.t.ask())
  eq(await settle(w, b.t.take(), 6000), { r: 'held', forced: false }, 'a slow close does not make the taker say "did not answer"')
  eq(a.gone, [false], 'the holder was told once')
}
// released, but a third tab got the lock first: that tab is asked in the second round, nothing by force
{
  const w = world(); const a = w.tab(), b = w.tab(), c = w.tab()
  await settle(w, a.t.ask())
  let gb, gc; b.t.take().then((x) => { gb = x }); c.t.take().then((x) => { gc = x })
  await w.run(ANSWER_MS * 6)
  eq([gb.forced, gc.forced], [false, false], 'no force between three live tabs')
  eq([a.gone, b.gone, c.gone].flat().includes(true), false, 'no tab was broken into')
}
console.log(`wctab: all pass (${checks} checks)`)
