// lib/pools_read.js and lib/handler.js with stand-ins for the chain and the box's file. No network: part of
// npm run build.
import { poolsAnswer as poolsAnswerNow, recommendationOf, MAX_RECS_AGE_S, SELECTORS, UNREAD } from './lib/pools_read.js'
import { getHandler } from './lib/handler.js'
import { POOLS } from './lib/pools.js'
import { DIAMOND } from './lib/addresses.js'
import { word } from './lib/abi.js'

let n = 0, fails = 0
const check = (name, ok, detail = '') => { n++; if (!ok) { fails++; console.log(`FAIL  ${name} ${detail}`) } }
const W = (...ws) => ({ success: true, data: '0x' + ws.map((w) => word(w)).join('') })
const NEG = (v) => (1n << 256n) + BigInt(v)
const addr = (a) => BigInt(a)
// a chain where every call answers: per pool the record (pool, t0, t1, fee, spacing, active, adapters), fee, slot0, liquidity
const record = (p, active = 1) => W(addr(p.pool), addr(p.token0), addr(p.token1), 500, p.tickSpacing, active, addr(p.positionAdapter), p.rewardAdapter ? addr(p.rewardAdapter) : 0)
const chainOf = (change = (results) => results) => async (calls) => {
  const results = [W(0), W(100), W(100)]
  for (const p of POOLS) results.push(record(p), W(500), W(2n ** 96n, NEG(-203265), 0, 1, 1, 0, 1), W(12345678901234567890n))
  return { status: 'ok', block: 777, blockTime: 1_797_000_000, source: 'publicnode', results: change(results), calls }
}
// each pool's widths are whole tick spacings, as the box's job writes them (the first pool's: 1010, 750, 510)
const NOW = 1_797_000_100_000
const wide = (p, k) => Math.min(k, Math.floor(24000 / p.tickSpacing)) * p.tickSpacing
const FILE = { generated: 1_797_000_000, pools: Object.fromEntries(POOLS.map((p) => [p.pool, { name: 'x', profiles: {
  conservative: { width_bps: wide(p, 101), delay_s: 3600, est_net_pct_day: 9.9, capacity_usd: 13235 }, balanced: { width_bps: wide(p, 75), delay_s: 900, capacity_usd: 168.5 }, aggressive: { width_bps: wide(p, 51), delay_s: 300, capacity_usd: 0 } } }])) }
const poolsAnswer = (o) => poolsAnswerNow({ now: () => NOW, ...o })
const fileOk = async () => ({ status: 'ok', data: FILE, generated: FILE.generated })

{
  let seen = null
  const a = await poolsAnswer({ readAt: async (calls) => { seen = calls; return chainOf()(calls) }, readFile: fileOk })
  check('one read of 3 + 4 a pool', seen.length === 3 + 4 * POOLS.length)
  check('every call is one of the seven views, on the vault or on a pool of the list', seen.every((c) => Object.values(SELECTORS).includes(c.data.slice(0, 10))
    && (c.to === DIAMOND || POOLS.some((p) => p.pool === c.to))))
  check('the record is asked by the pool\'s own id', seen[3].data === SELECTORS.approvedPools + POOLS[0].poolId.slice(2) && seen[3].to === DIAMOND)
  check('the chain\'s block, time and source are given', a.chain.status === 'ok' && a.chain.block === 777 && a.chain.blockTime === 1_797_000_000 && a.chain.source === 'publicnode')
  check('the vault: not paused, both fees', a.vault.paused === false && a.vault.entryFeeBps === 100 && a.vault.exitFeeBps === 100 && a.vault.address === DIAMOND)
  check('every pool of the list, in order', a.pools.length === POOLS.length && a.pools.every((p, i) => p.poolId === POOLS[i].poolId))
  const p = a.pools[0]
  check('a pool\'s live fields', p.listed === true && p.feeHundredthsOfBip === 500 && p.tick === -203265 && p.sqrtPriceX96 === (2n ** 96n).toString() && p.liquidity === '12345678901234567890')
  check('its tokens carry symbol and decimals', p.token0.symbol && Number.isInteger(p.token0.decimals) && p.token1.address === POOLS[0].token1)
  check('its recommendation is width, delay and capacity a profile (a capacity of 0 stays 0), and nothing else of the box\'s entry', JSON.stringify(p.recommendation) === '{"conservative":{"widthBps":1010,"delaySeconds":3600,"capacityUsd":13235},"balanced":{"widthBps":750,"delaySeconds":900,"capacityUsd":168.5},"aggressive":{"widthBps":510,"delaySeconds":300,"capacityUsd":0}}')
  const KEYS = 'feeHundredthsOfBip,gauged,liquidity,listed,pool,poolId,recommendation,sqrtPriceX96,tick,tickSpacing,token0,token1,venue'
  check('a pool has exactly these fields', a.pools.every((x) => Object.keys(x).sort().join() === KEYS))
  check('the answer has exactly these parts', Object.keys(a).sort().join() === 'chain,chainId,pools,recommendations,vault')
  const text = JSON.stringify(a)
  check('no estimate of a return, rank or score is in the answer', !/est_|pct_day|rank|score|apr|apy|yield/i.test(text))
  check('nothing is unread', !text.includes('"unread"'))
}
{
  const a = await poolsAnswer({ readAt: async () => ({ status: 'unread', reasons: ['publicnode: timeout', 'official: http 429'] }), readFile: fileOk })
  check('the chain unread: said so, with the reasons', a.chain.status === UNREAD && a.chain.reasons.length === 2)
  check('  the vault\'s three values are unread, not false or 0', a.vault.paused === UNREAD && a.vault.entryFeeBps === UNREAD && a.vault.exitFeeBps === UNREAD)
  check('  every pool\'s five live fields are unread', a.pools.every((p) => [p.listed, p.feeHundredthsOfBip, p.sqrtPriceX96, p.tick, p.liquidity].every((v) => v === UNREAD)))
  check('  the list itself and the recommendations are still given', a.pools.length === POOLS.length && a.pools[0].recommendation.balanced.widthBps === 750)
}
const one = async (change, readFile = fileOk) => (await poolsAnswer({ readAt: chainOf((r) => { change(r); return r }), readFile }))
{
  const FAIL = { success: false, data: '0x' }
  let a = await one((r) => { r[0] = FAIL })
  check('paused() failing: paused is unread, the rest stands', a.vault.paused === UNREAD && a.vault.entryFeeBps === 100 && a.pools[0].listed === true)
  a = await one((r) => { r[0] = W(2) })
  check('paused() answering 2: unread', a.vault.paused === UNREAD)
  a = await one((r) => { r[1] = W(101) })
  check('an entry fee above the vault\'s cap: unread', a.vault.entryFeeBps === UNREAD && a.vault.exitFeeBps === 100)
  a = await one((r) => { r[3] = record(POOLS[0], 0) })
  check('a delisted pool: listed is false', a.pools[0].listed === false && a.pools[1].listed === true)
  a = await one((r) => { r[3] = record(POOLS[1]) })
  check('a record that is another pool\'s: listed is unread', a.pools[0].listed === UNREAD)
  a = await one((r) => { r[3] = W(0, 0, 0, 0, 0, 0, 0, 0) })
  check('an empty record: listed is unread, not false', a.pools[0].listed === UNREAD)
  a = await one((r) => { r[3] = FAIL; r[4] = FAIL })
  check('a pool\'s record and fee failing: those two unread, its price stands, the next pool whole', a.pools[0].listed === UNREAD && a.pools[0].feeHundredthsOfBip === UNREAD && a.pools[0].tick === -203265 && !Object.values(a.pools[1]).includes(UNREAD))
  a = await one((r) => { r[4] = W(1_000_000) })
  check('a fee of 100%: unread', a.pools[0].feeHundredthsOfBip === UNREAD)
  a = await one((r) => { r[5] = W(2n ** 96n, 887273) })
  check('a tick past the range: unread, the price stands', a.pools[0].tick === UNREAD && a.pools[0].sqrtPriceX96 !== UNREAD)
  a = await one((r) => { r[5] = W(0, 5) })
  check('a price of 0: unread', a.pools[0].sqrtPriceX96 === UNREAD && a.pools[0].tick === 5)
  a = await one((r) => { r[5] = W(2n ** 96n) })
  check('a slot0 of one word: the tick is unread', a.pools[0].tick === UNREAD)
  a = await one((r) => { r[6] = W(2n ** 128n) })
  check('a liquidity past 128 bits: unread', a.pools[0].liquidity === UNREAD)
  a = await one((r) => { r[6] = { success: true, data: '0x12' } })
  check('a short answer: unread', a.pools[0].liquidity === UNREAD)
}
{
  const a = await poolsAnswer({ readAt: chainOf(), readFile: async () => ({ status: 'unread', reason: 'timeout' }) })
  check('the file unread: said so, every recommendation unread, the chain\'s values stand', a.recommendations.status === UNREAD && a.recommendations.reason === 'timeout' && a.pools.every((p) => p.recommendation === UNREAD) && a.pools[0].listed === true)
}
const P = POOLS[0].pool
const TS = POOLS[0].tickSpacing
const rec = (profiles, ts = TS) => recommendationOf({ generated: 1, pools: { [P]: { profiles } } }, P, ts)
const good = { width_bps: 75 * TS, delay_s: 900, capacity_usd: 40 }, fast = { width_bps: 51 * TS, delay_s: 300, capacity_usd: 40 }
const G = JSON.stringify({ widthBps: 75 * TS, delaySeconds: 900, capacityUsd: 40 })
check('a pool the file does not name: null', recommendationOf({ pools: {} }, P, TS) === null)
check('the file\'s key may be in another case', recommendationOf({ pools: { [P.toLowerCase()]: { profiles: { balanced: good } } } }, P, TS).balanced.widthBps === 75 * TS)
check('one profile given: that one', JSON.stringify(rec({ balanced: good })) === `{"balanced":${G}}`)
check('no profile given: null', rec({}) === null)
check('an unknown profile is not passed on', JSON.stringify(rec({ balanced: good, turbo: good })) === `{"balanced":${G}}`)
for (const [what, bad] of Object.entries({ 'a width of 0': { width_bps: 0, delay_s: 300 }, 'a width over the vault\'s cap': { width_bps: 24000 + TS, delay_s: 300 },
  'a width that is not whole': { width_bps: 7.5, delay_s: 300 }, 'a width as text': { width_bps: String(51 * TS), delay_s: 300 }, 'a negative delay': { width_bps: 51 * TS, delay_s: -1 },
  'a delay of 0 (the setting that drains a tank)': { width_bps: 51 * TS, delay_s: 0 }, 'another profile\'s delay': { width_bps: 51 * TS, delay_s: 900 }, 'a delay of 7 days': { width_bps: 51 * TS, delay_s: 604800 },
  'no delay': { width_bps: 51 * TS }, 'a profile that is null': null, 'a profile that is a number': 5 }))
  check(`${what}: the pool's recommendation is unread`, rec({ balanced: good, aggressive: bad }) === UNREAD)
check('a width of 1 bps with no delay, which the vault would accept, is not passed on', rec({ aggressive: { width_bps: 1, delay_s: 0 } }, 1) === UNREAD)
check('a width under one tick spacing, or not a whole number of them: unread', rec({ aggressive: { width_bps: 100, delay_s: 300 } }, 200) === UNREAD && rec({ aggressive: { width_bps: 300, delay_s: 300 } }, 200) === UNREAD)
check('one tick spacing and the vault\'s cap are accepted', JSON.stringify(rec({ balanced: { width_bps: 200, delay_s: 900 }, aggressive: { width_bps: 24000, delay_s: 300 } }, 200)) === '{"balanced":{"widthBps":200,"delaySeconds":900,"capacityUsd":"unread"},"aggressive":{"widthBps":24000,"delaySeconds":300,"capacityUsd":"unread"}}')
for (const bad of [undefined, null, -1, '40', NaN, Infinity, {}]) check(`a capacity of ${String(bad)} is unread, and the setting is still given`, JSON.stringify(rec({ balanced: { ...good, capacity_usd: bad } }).balanced) === JSON.stringify({ widthBps: 75 * TS, delaySeconds: 900, capacityUsd: UNREAD }))
check('no tick spacing given: unread', recommendationOf({ pools: { [P]: { profiles: { balanced: good } } } }, P) === UNREAD)
{
  const at = (ageS) => poolsAnswerNow({ now: () => (FILE.generated + ageS) * 1000, readAt: chainOf(), readFile: fileOk })
  let a = await at(MAX_RECS_AGE_S)
  check('a recommendations file a day old is still passed on', a.recommendations.status === 'ok' && a.pools[0].recommendation.balanced.widthBps === 75 * TS)
  a = await at(MAX_RECS_AGE_S + 1)
  check('older than a day: unread, said "old", every recommendation unread, the chain\'s values stand', a.recommendations.status === UNREAD && a.recommendations.reason === 'old' && a.pools.every((p) => p.recommendation === UNREAD) && a.pools[0].listed === true)
  a = await at(-3601)
  check('a file from more than an hour in the future: unread', a.recommendations.status === UNREAD)
}
for (const file of [null, {}, { pools: null }, { pools: [] }, { pools: 'x' }]) check('a file with no pools object: unread', recommendationOf(file, P, TS) === UNREAD)
check('an entry with no profiles: unread', recommendationOf({ pools: { [P]: {} } }, P, TS) === UNREAD && recommendationOf({ pools: { [P]: null } }, P, TS) === UNREAD)

// the handler
const resOf = () => { const r = { headers: {}, setHeader: (k, v) => { r.headers[k] = v }, end: (t) => { r.body = t }, statusCode: 0 }; return r }
{
  let t = 1000, reads = 0, status = 'ok'
  const h = getHandler({ answer: async () => { reads++; return { chain: { status }, n: reads } }, keepMs: (b) => (b.chain.status === 'ok' ? 5000 : 2000), now: () => t })
  let r = resOf(); await h({ method: 'GET', headers: { cookie: 'a=b' }, url: '/api/v1/pools?x=<script>' }, r)
  check('GET: 200, JSON, nosniff, not stored', r.statusCode === 200 && r.headers['Content-Type'] === 'application/json' && r.headers['X-Content-Type-Options'] === 'nosniff' && r.headers['Cache-Control'] === 'no-store')
  check('no cookie is set and nothing of the request is in the body', !('Set-Cookie' in r.headers) && !r.body.includes('script') && JSON.parse(r.body).n === 1)
  r = resOf(); t += 4999; await h({ method: 'GET' }, r)
  check('within five seconds the same answer serves', reads === 1 && JSON.parse(r.body).n === 1)
  r = resOf(); t += 2; await h({ method: 'GET' }, r)
  check('after five seconds it is read again', reads === 2 && JSON.parse(r.body).n === 2)
  status = 'unread'; t += 6000
  r = resOf(); await h({ method: 'GET' }, r)
  for (let i = 0; i < 40; i++) { t += 49; await h({ method: 'GET' }, resOf()) }
  check('an answer whose chain read failed is given, and serves for two seconds: 41 requests, one read', reads === 3 && r.statusCode === 200 && JSON.parse(r.body).chain.status === 'unread')
  t += 100; await h({ method: 'GET' }, resOf())
  check('  after two seconds the chain is asked again', reads === 4)
  for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS', 'HEAD', undefined]) {
    r = resOf(); await h({ method }, r)
    check(`${method}: 405 with Allow, and no read`, r.statusCode === 405 && r.headers.Allow === 'GET' && r.headers['Content-Type'] === 'application/json' && reads === 4)
  }
}
{
  let reads = 0, release
  const h = getHandler({ answer: () => { reads++; return new Promise((ok) => { release = () => ok({ chain: { status: 'ok' } }) }) }, keepMs: () => 5000, now: () => 0 })
  const a = resOf(), b = resOf(); const pa = h({ method: 'GET' }, a), pb = h({ method: 'GET' }, b)
  release(); await Promise.all([pa, pb])
  check('two callers at once share one read', reads === 1 && a.statusCode === 200 && b.body === a.body)
}
{
  const h = getHandler({ answer: async () => { throw new Error('upstream said: https://secret.example/key') }, keepMs: () => 5000 })
  const r = resOf(); await h({ method: 'GET' }, r)
  check('an error: 500 with our own words only', r.statusCode === 500 && r.body === '{"error":"the answer could not be built"}' && r.headers['Content-Type'] === 'application/json')
  const again = resOf(); await h({ method: 'GET' }, again)
  check('  and the next caller is not stuck behind it', again.statusCode === 500)
}
console.log(fails ? `${fails} of ${n} checks FAILED` : `ALL ${n} CHECKS PASSED`)
process.exit(fails ? 1 : 0)
