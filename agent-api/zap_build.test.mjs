// lib/zap_build.js with made-up receipts and a stand-in chain (docs/design_agent_zap_out.md, section 6). No network:
// part of npm run build. Every address of a person in here is made up.
import { zapOutAnswer, paidBy, planSale, TOPICS, SELECTORS as SEL, ZAP_NOTES, MAX_AGE_S } from './lib/zap_build.js'
import { readTxAndSimulate } from './lib/rpc.js'
import { DIAMOND, ZAP, ZAP_ROUTERS } from './lib/addresses.js'
import { POOLS, TOKENS } from './lib/pools.js'
import { word } from './lib/abi.js'
import { shapeOf } from './lib/build.js'
import { buildHandler } from './lib/handler.js'
let n = 0, bad = 0
const check = (name, ok, detail = '') => { n++; if (!ok) { bad++; console.log(`FAIL  ${name} ${detail}`) } }
const low = (a) => a.toLowerCase()
const ME = '0x' + '5a'.repeat(20), YOU = '0x' + '77'.repeat(20), HASH = '0x' + 'cd'.repeat(32), T = 1_797_000_000
const topic = (a) => '0x' + low(a).slice(2).padStart(64, '0')
const sym = (a) => TOKENS[a].symbol
const U = POOLS.find((p) => p.venue === 'up' && sym(p.token0) === 'WETH' && sym(p.token1) === 'USDG'), V = POOLS.find((p) => p.venue === 'uni' && sym(p.token0) === 'WETH' && sym(p.token1) === 'USDG')
const A0 = 10n ** 16n, A1 = 30n * 10n ** 6n, ID = 53n
const withdrawn = (o = {}) => ({ address: low(DIAMOND), topics: [TOPICS.withdrawn, '0x' + word(ID), topic(ME)], data: '0x' + word(A0) + word(A1) + word(96) + word(0), ...o })
const burn = (p) => ({ address: low(p.pool), topics: [TOPICS.burn, topic(DIAMOND), '0x' + word(1), '0x' + word(2)], data: '0x' + word(5) + word(A0) + word(A1) })
const pay = (token, amount, o = {}) => ({ address: low(token), topics: [TOPICS.transfer, topic(DIAMOND), topic(ME)], data: '0x' + word(amount), ...o })
const landed = (p = U, o = {}) => ({ known: true, ok: true, from: ME, to: low(DIAMOND), input: '0x38d07436' + word(ID) + word(0), nonce: 7, count: 8, time: T - 60,
  logs: [burn(p), pay(p.token0, A0), pay(p.token1, A1), withdrawn()], ...o })

// --- what a withdrawal paid
{
  const a = paidBy(landed(), ME)
  check('a withdrawal: its pool, its position, its two amounts and its nonce', a.pool === U && a.positionId === ID && a.amounts[0] === A0 && a.amounts[1] === A1 && a.nonce === 7, JSON.stringify(a, (k, v) => typeof v === 'bigint' ? String(v) : v))
  check('several ranges burned in one pool are one pool', paidBy(landed(U, { logs: [burn(U), burn(U), burn(U), pay(U.token0, A0), pay(U.token1, A1), withdrawn()] }), ME).pool === U)
  check('a burn in a pool that is not in the list does not count', paidBy(landed(U, { logs: [burn(U), { ...burn(U), address: low(YOU) }, pay(U.token0, A0), pay(U.token1, A1), withdrawn()] }), ME).pool === U)
  check('more paid than the event says passes: fees come on top', !paidBy(landed(U, { logs: [burn(U), pay(U.token0, A0), pay(U.token0, 5n), pay(U.token1, A1), withdrawn()] }), ME).refused)
  const other = V
  // a hostile token's pool outside the list: from inside its own transfer it burned a speck in a listed pool
  const hostile = [burn(U), pay(YOU, A0), pay(U.token1, A1), withdrawn()]
  const CASES = { 'not known yet': { known: false }, 'another sender': landed(U, { from: YOU }), 'sent to another contract': landed(U, { to: YOU }), 'a contract creation': landed(U, { to: null }), 'another call to the vault': landed(U, { input: '0xddc63262' + word(ID) }),
    'a withdraw with half its words': landed(U, { input: '0x38d07436' + word(ID) }), 'a failed one': landed(U, { ok: false }), 'no event': landed(U, { logs: landed().logs.slice(0, 3) }), 'two events': landed(U, { logs: [...landed().logs, withdrawn()] }),
    'another owner in the event': landed(U, { logs: [...landed().logs.slice(0, 3), withdrawn({ topics: [TOPICS.withdrawn, '0x' + word(ID), topic(YOU)] })] }), 'another position in the event': landed(U, { logs: [...landed().logs.slice(0, 3), withdrawn({ topics: [TOPICS.withdrawn, '0x' + word(54), topic(ME)] })] }),
    'the event from a token\'s address': landed(U, { logs: [...landed().logs.slice(0, 3), withdrawn({ address: low(U.token0) })] }), 'an event cut short': landed(U, { logs: [...landed().logs.slice(0, 3), withdrawn({ data: '0x' + word(A0) })] }),
    'no pool of the list': landed(U, { logs: landed().logs.slice(1) }), 'two pools of the list': landed(U, { logs: [burn(other), ...landed().logs] }), 'a hostile token\'s receipt': landed(U, { logs: hostile }),
    'token0 one unit short': landed(U, { logs: [burn(U), pay(U.token0, A0 - 1n), pay(U.token1, A1), withdrawn()] }), 'token1 one unit short': landed(U, { logs: [burn(U), pay(U.token0, A0), pay(U.token1, A1 - 1n), withdrawn()] }),
    'paid to somebody else': landed(U, { logs: [burn(U), pay(U.token0, A0, { topics: [TOPICS.transfer, topic(DIAMOND), topic(YOU)] }), pay(U.token1, A1), withdrawn()] }), 'paid by somebody else': landed(U, { logs: [burn(U), pay(U.token0, A0, { topics: [TOPICS.transfer, topic(YOU), topic(ME)] }), pay(U.token1, A1), withdrawn()] }) }
  for (const [what, t] of Object.entries(CASES)) check(`refused: ${what}`, typeof paidBy(t, ME).refused === 'string' && paidBy(t, ME).pool === undefined, JSON.stringify(paidBy(t, ME).refused))
  check('a null receipt says to wait or check the hash, never that it failed', paidBy({ known: false }, ME).refused.includes('not known here yet') && !paidBy({ known: false }, ME).refused.includes('failed'))
}

// --- a whole answer. `c` is the chain's state; the stand-in runs the stages as the reader does
const TICK = -196_000
const state = (o = {}) => ({ balance: A0 * 3n, allowance: 0n, zapHolds: 0n, eth: 10n ** 18n, tick: TICK, avg: TICK, interval: 300n, fee: null, liquidity: 10n ** 19n, router: 1n, kept: null, got: null, simCall: null, simGas: { outcome: 'ok', gas: 300_000n }, baseFee: 10_000_000n, blockTime: T, ...o })
const reader = (t, c, seen = {}) => async (ask, stages, sims) => {
  seen.ask = ask
  const calls = stages[0]([], t), p = calls.length ? POOLS.find((x) => calls.some((k) => low(k.to) === low(x.pool))) : null
  const words = (...w) => ({ success: true, data: '0x' + w.map((x) => word(BigInt.asUintN(256, BigInt(x)))).join('') })
  const answers = calls.map(({ to, data }) => {
    const s = data.slice(0, 10)
    if (c.dead === s) return { success: false, data: '0x' }
    if (s === SEL.balanceOf) return words(data.endsWith(low(ZAP).slice(2)) ? c.zapHolds : c.balance)
    if (s === SEL.allowance) return words(c.allowance)
    if (s === SEL.getEthBalance) return words(c.eth)
    if (s === SEL.slot0) return words(79228162514264337593543950336n, c.tick, 0, 0, 0, 0, 1)
    if (s === SEL.twapInterval) return words(c.interval)
    if (s === SEL.observe) return words(64, 160, 2, 0, BigInt(c.avg) * 300n, 2, 0, 0)
    if (s === SEL.fee) return words(c.fee ?? (p.venue === 'uni' ? p.uniFee : 2058))
    if (s === SEL.liquidity) return words(c.liquidity)
    if (s === SEL.allowedRouter) return words(c.router)
    throw new Error('an unexpected call ' + s + to)
  })
  seen.calls = calls
  const list = sims([answers], { block: 1000, blockTime: c.blockTime }, t)
  seen.sims = list
  const sale = list[0] && shapeOf({ to: list[0].to, data: list[0].data, value: '0', chainId: 4663 }).call === 'zap' ? shapeOf({ to: list[0].to, data: list[0].data, value: '0', chainId: 4663 }) : null
  return { status: 'ok', block: 1000, blockTime: c.blockTime, source: 'publicnode', stages: [answers], baseFeeWei: c.baseFee,
    sims: list.map((s) => (s.kind === 'estimate' ? c.simGas : c.simCall ?? { outcome: 'ok', data: sale ? '0x' + word(c.kept ?? c.zapHolds) + word(c.got ?? sale.minOut * 101n / 100n) : '0x' + word(1) })) }
}
const ask = (o = {}, t = landed(), p = U, seen) => zapOutAnswer({ address: ME, withdrawTx: HASH.toUpperCase().replace('0X', '0x'), into: p.token1 }, { readTxAndSimulate: reader(t, state(o), seen) })
for (const p of [U, V]) {
  const seen = {}, a = await ask({}, landed(p), p, seen), t = a.body.transactions?.[0]
  check(`${p.venue}: first the approval alone, of exactly the amount, to the zap, its nonce named`, a.status === 200 && a.body.transactions.length === 1 && shapeOf(t).call === 'approve' && shapeOf(t).spender === ZAP && shapeOf(t).amount === A0 && t.to === p.token0
    && a.body.summary.step === 'approval' && a.body.summary.nonce === 8 && a.body.summary.minOut === null && a.body.summary.notes.includes(ZAP_NOTES.approval), JSON.stringify(a.body))
  check('the reader was asked for that hash in lower case and that wallet', seen.ask.hash === HASH && seen.ask.address === ME)
  const b = await ask({ allowance: A0 }, landed(p), p), z = b.body.transactions?.[0]
  check(`${p.venue}: then the sale alone, whole, in that pool, with the minimum shown`, b.status === 200 && b.body.transactions.length === 1 && z.to === ZAP && shapeOf(z).call === 'zap' && shapeOf(z).poolId === p.poolId && shapeOf(z).amount === A0 && shapeOf(z).token === low(p.token0)
    && shapeOf(z).minOut.toString() === b.body.summary.minOut && shapeOf(z).deadline === BigInt(T + 600) && b.body.summary.deadline === T + 600 && b.body.summary.step === 'sale' && b.body.summary.nonce === null && BigInt(b.body.summary.expectedOut) > BigInt(b.body.summary.minOut), JSON.stringify(b.body))
  check(`${p.venue}: the venue's own router`, z.data.includes(low(ZAP_ROUTERS[p.venue].router).slice(2)))
  const c = await zapOutAnswer({ address: ME, withdrawTx: HASH, into: p.token0 }, { readTxAndSimulate: reader(landed(p), state({ allowance: A1 })) })
  check(`${p.venue}: the other way sells the other token`, c.status === 200 && shapeOf(c.body.transactions[0]).token === low(p.token1) && shapeOf(c.body.transactions[0]).amount === A1, JSON.stringify(c.body))
}
check('the sale is still built after other transactions, on an allowance of exactly the amount', (await ask({ allowance: A0 }, landed(U, { count: 12 }))).body.summary?.step === 'sale')
check('a larger old allowance is replaced by the exact one', shapeOf((await ask({ allowance: A0 * 2n })).body.transactions[0]).amount === A0)
check('a smaller one too', (await ask({ allowance: A0 - 1n })).body.summary.step === 'approval')
check('the fee in the answer is the pool\'s own, not the spacing', (await ask()).body.summary.poolFeePips === 2058)
check('a zap that holds 1 wei of the token blocks nothing', (await ask({ allowance: A0, zapHolds: 1n })).body.summary?.step === 'sale')
check('exactly 24 hours old still passes', (await ask({}, landed(U, { time: T - MAX_AGE_S }))).status === 200)
const REFUSED = {
  'another transaction since the withdrawal, no exact allowance': [{ allowance: A0 * 2n }, landed(U, { count: 9 }), /this very sale/], 'a sale that landed left no allowance': [{}, landed(U, { count: 10 }), /this very sale/], 'a node behind the withdrawal': [{}, landed(U, { count: 7 }), /this very sale/],
  'the tokens moved away': [{ balance: A0 - 1n }, landed(), /no longer hold/], 'nothing of the other token': [{}, landed(U, { logs: [burn(U), pay(U.token1, A1), withdrawn({ data: '0x' + word(0) + word(A1) + word(96) + word(0) })] }), /nothing to sell/],
  'a day and a second old': [{}, landed(U, { time: T - MAX_AGE_S - 1 }), /24 hours/], 'from the future': [{}, landed(U, { time: T + 1 }), /24 hours/], 'the price 101 ticks from its average': [{ avg: TICK + 101 }, landed(), /1% from its/], 'and 101 the other way': [{ avg: TICK - 101 }, landed(), /1% from its/],
  'a thin pool': [{ liquidity: 10n ** 13n }, landed(), /more than 3%/], 'no liquidity': [{ liquidity: 0n }, landed(), /no liquidity/], 'the router no longer allowed': [{ router: 0n }, landed(), /no longer takes/], 'another averaging interval': [{ interval: 600n }, landed(), /could not be read/],
  'the sale would fail': [{ allowance: A0, simCall: { outcome: 'reverted', data: '0xebca09eb' + word(1) + word(2) } }, landed(), /Undersold/], 'the sale not simulated': [{ allowance: A0, simCall: { outcome: 'unread' } }, landed(), /could not be simulated/], 'the zap kept a part': [{ allowance: A0, kept: 1n }, landed(), /could not be simulated whole/],
  'less than the minimum in the simulation': [{ allowance: A0, got: 1n }, landed(), /could not be simulated whole/], 'no gas estimate': [{ simGas: { outcome: 'unread' } }, landed(), /gas/], 'no base fee': [{ baseFee: null }, landed(), /gas/], 'no ETH for the gas': [{ eth: 5n }, landed(), /ETH does not cover/],
}
for (const [what, [o, t, why]] of Object.entries(REFUSED)) { const a = await ask(o, t); check(`refused: ${what}`, a.status === 422 && why.test(a.body.error) && a.body.transactions === undefined && a.body.checks.at(-1) !== undefined && a.body.checks.some((c) => c.result === 'refused'), JSON.stringify(a.body)) }
for (const s of [SEL.balanceOf, SEL.allowance, SEL.getEthBalance, SEL.slot0, SEL.twapInterval, SEL.observe, SEL.fee, SEL.liquidity, SEL.allowedRouter]) { const a = await ask({ dead: s }); check(`refused when ${Object.keys(SEL).find((k) => SEL[k] === s)} could not be read`, a.status === 422 && a.body.transactions === undefined && /could not be read/.test(a.body.error), a.body.error) }
check('refused: a Uniswap pool whose fee is not the list\'s', (await ask({ fee: V.uniFee + 1 }, landed(V), V)).status === 422)
{
  const a = await zapOutAnswer({ address: ME, withdrawTx: HASH, into: YOU }, { readTxAndSimulate: reader(landed(), state()) })
  check('refused: into a third token', a.status === 422 && /into is not one/.test(a.body.error) && a.body.transactions === undefined)
  const b = await zapOutAnswer({ address: ME, withdrawTx: HASH, into: U.token1 }, { readTxAndSimulate: async () => ({ status: 'unread', reasons: ['publicnode: timeout'] }) })
  check('refused: an unread chain', b.status === 422 && b.body.chain.status === 'unread' && b.body.transactions === undefined)
}
// --- the planner's edges (its equality with the site's own is crosscheck.mjs's)
check('100 ticks from the average passes, 101 does not', !planSale({ amountIn: A0, sellToken0: true, tick: 0, avgTick: 100, feePips: 500, liquidity: 1e24 }).declined && !!planSale({ amountIn: A0, sellToken0: true, tick: 0, avgTick: 101, feePips: 500, liquidity: 1e24 }).declined)
check('an amount worth under one unit is declined', /too small/.test(planSale({ amountIn: 1n, sellToken0: true, tick: -100_000, avgTick: -100_000, feePips: 500, liquidity: 1e24 }).declined))

// --- the reader of the transaction itself, over a stand-in for fetch
{
  const NOW = T * 1000, json = (result) => ({ ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: 1, result }) }), q = (v) => '0x' + BigInt(v).toString(16)
  const bh = '0x' + 'ef'.repeat(32), base = { tx: { hash: HASH, from: ME, to: DIAMOND, input: '0x38d07436' + word(ID) + word(0), nonce: '0x7' }, rc: { transactionHash: HASH, blockNumber: q(900), blockHash: bh, status: '0x1', logs: [] }, count: '0x8', block: { hash: bh, number: q(900), timestamp: q(T - 60) } }
  const run = async (o, o2 = null) => {
    const log = [], fetch = async (url, init) => {
      const m = JSON.parse(init.body), pub = url.includes('publicnode'), s = { ...base, ...(pub ? o : o2 ?? o) }; log.push([pub, m.method, m.params])
      if (m.method === 'eth_getTransactionByHash') return json(s.tx); if (m.method === 'eth_getTransactionReceipt') return json(s.rc); if (m.method === 'eth_getTransactionCount') return json(s.count)
      if (m.method === 'eth_getBlockByNumber') return json(m.params[0] === 'latest' ? { number: q(1000), timestamp: q(T - 1), baseFeePerGas: '0x5' } : s.block)
      throw new Error('unexpected ' + m.method)
    }
    let got = null
    const r = await readTxAndSimulate({ hash: HASH, address: ME }, [(_, t) => { got = t; return [] }], () => [], { fetch, now: () => NOW })
    return { r, got, log }
  }
  const g = await run({})
  check('the transaction as read: sender, target, nonce, count, its block\'s time', g.r.status === 'ok' && g.got.known && g.got.ok && g.got.from === ME && g.got.to === low(DIAMOND) && g.got.nonce === 7 && g.got.count === 8 && g.got.time === T - 60)
  check('the count is asked at the head\'s number, and all of it from one endpoint', g.log.find((l) => l[1] === 'eth_getTransactionCount')[2].join() === [ME, '0x3e8'].join() && g.log.every((l) => l[0]))
  check('no receipt: not known, and that is an answer', (await run({ rc: null })).got.known === false && (await run({ rc: null, tx: null })).r.status === 'ok')
  const ODD = { 'a receipt of another transaction': { rc: { ...base.rc, transactionHash: bh } }, 'another transaction': { tx: { ...base.tx, hash: bh } }, 'a receipt without its transaction': { tx: null }, 'a receipt past the head': { rc: { ...base.rc, blockNumber: q(1001) } },
    'a block with another hash': { block: { ...base.block, hash: HASH } }, 'no block': { block: null }, 'no status': { rc: { ...base.rc, status: undefined } }, 'logs that are not a list': { rc: { ...base.rc, logs: null } }, 'a log that is not one': { rc: { ...base.rc, logs: [{ address: ME, topics: ['x'], data: '0x' }] } }, 'no count': { count: null } }
  for (const [what, o] of Object.entries(ODD)) {
    check(`unread on both endpoints: ${what}`, (await run(o)).r.status === 'unread')
    const s = await run(o, {}); check(`the second endpoint answers: ${what}`, s.r.status === 'ok' && s.r.source === 'official' && s.got.known)
  }
}
// --- the shell: a body of the three fields, and nothing kept between two requests
{
  let builds = 0
  const h = buildHandler({ fields: { address: 'address', withdrawTx: 'hash', into: 'address' }, keep: false, answer: async () => { builds++; return { status: 200, body: { transactions: [{ value: '0' }] } } } })
  const call = async (body) => { const res = { setHeader() {}, end(t) { this.text = t } }; await h({ method: 'POST', body }, res); return res.statusCode }
  const body = { address: ME, withdrawTx: HASH, into: U.token1 }
  check('the body passes, and is built again each time', await call(body) === 200 && await call(body) === 200 && builds === 2)
  for (const [what, b] of Object.entries({ 'no hash': { address: ME, into: U.token1 }, 'a short hash': { ...body, withdrawTx: HASH.slice(0, -1) }, 'an amount': { ...body, amount: '5' }, 'a router': { ...body, router: YOU }, 'into as a symbol': { ...body, into: 'WETH' } })) check(`400: ${what}`, await call(b) === 400)
}
console.log(bad ? `${bad} of ${n} checks FAILED` : `ALL ${n} CHECKS PASSED`)
process.exit(bad ? 1 : 0)
