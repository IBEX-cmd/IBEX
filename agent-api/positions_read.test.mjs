// lib/positions_read.js and the POST shell of lib/handler.js, with stand-ins for the chain and the box's files.
// No network: part of npm run build.
import { positionsAnswer as positionsAnswerNow, MAX_PARKED_AGE_S, decodePosition, openRow, closedRows, SELECTORS, UNREAD, MAX_DETAILED, MAX_IDS, MAX_RANGES, DEPTH_WAIT_MS } from './lib/positions_read.js'
import { addressHandler } from './lib/handler.js'
import { POOLS } from './lib/pools.js'
import { DIAMOND, GAS_BANK, POSITION_MANAGERS } from './lib/addresses.js'
import { word, uintArray } from './lib/abi.js'
import { sqrtRatioAtTick, amountsFor } from './lib/ticks.js'
import { toUsdg, dollars } from './lib/depth.js'
import { quoteIs0 } from './lib/orient.js'

let n = 0, fails = 0
const check = (name, ok, detail = '') => { n++; if (!ok) { fails++; console.log(`FAIL  ${name} ${detail}`) } }
const throws = (name, f) => { try { f(); check(name, false, '(no error)') } catch { check(name, true) } }
const hex = (...ws) => '0x' + ws.map((w) => word(w)).join('')
const W = (...ws) => ({ success: true, data: hex(...ws) })
const FAIL = { success: false, data: '0x' }
const neg = (v) => (v < 0 ? (1n << 256n) + BigInt(v) : BigInt(v))
const WHO = '0x2222222222222222222222222222222222222222', OTHER = '0x1111111111111111111111111111111111111111'
const P = POOLS.find((p) => p.venue === 'up'), U = POOLS.find((p) => p.token1 !== P.token1 && p.token0 !== P.token0)
// getPosition's answer as the vault encodes it
const position = ({ owner = WHO, poolId = P.poolId, strategy = 0, closeOnFill = 0, expiry = 0, sellSide = 0, width = 4200, delay = 3600, ranges = [{ id: 385994, lower: 93800, upper: 98000, manager: POSITION_MANAGERS.up }] } = {}) =>
  W(0x20, BigInt(owner), BigInt(poolId), strategy, width, delay, 1, 0, closeOnFill, expiry, 0, 1_796_984_202, 7, 1_797_000_000, 0, 0, 0, sellSide, 19 * 32, 0,
    ranges.length, ...ranges.flatMap((r) => [r.id, neg(r.lower), neg(r.upper), r.weight ?? 10000, BigInt(r.manager)]))
const nft = (pool, lower, upper, liq) => W(0, 0, BigInt(pool.token0), BigInt(pool.token1), pool.tickSpacing, neg(lower), neg(upper), liq, 0, 0, 0, 0)
const SQRT = sqrtRatioAtTick(95249), L = 10816440088556765105n
// a chain in three stages; `over` may replace any stage's results
// observe([300, 0]): two tick cumulatives whose difference over 300 s is the average tick
const OBS = (avg) => W(64, 160, 2, 0, neg(avg * 300), 2, 0, 0)
const chainOf = ({ ids = [49n], tank = 2_000_000_000_000_000n, b, c, seen, minTank, average = 95249 } = {}) => async (stages) => {
  const A = [W(0x20, ids.length, ...ids), W(tank), minTank ?? W(10n ** 15n)]
  const callsA = stages[0]([]); const callsB = stages[1]([A])
  const B = b ?? ids.slice(0, MAX_DETAILED).flatMap(() => [position(), W(1), W(0, 0, 0)])
  const callsC = stages[2]([A, B])
  const C = c ?? callsC.map((call) => (call.data.startsWith(SELECTORS.slot0) ? W(SQRT, neg(95249), 0, 1, 1, 0, 1) : call.data.startsWith(SELECTORS.observe) ? OBS(average) : nft(P, 93800, 98000, L)))
  if (seen) seen.push(callsA, callsB, callsC)
  return { status: 'ok', block: 900, blockTime: 1_797_000_100, source: 'publicnode', stages: [A, B, C] }
}
const FILE = { generated: 1_797_000_000, open: [{ id: 49, owner: WHO, priced: true, asOf: 880, depositUsd: 26.21, paidOutUsd: 0, gasUsd: 0, readsUsd: 0, sym0: 'WETH' }],
  positions: [{ id: 12, owner: WHO.toUpperCase().replace('0X', '0x'), poolId: P.poolId, how: 'withdrawn', opened: 5, closed: 9, priced: true, depositUsd: 100, receivedUsd: 101.5, gasUsd: 0.2, readsUsd: 0, resultUsd: 1.3, t0: 'x' },
    { id: 13, owner: OTHER, poolId: P.poolId, how: 'withdrawn', opened: 5, closed: 9, priced: true }] }
const NOW = 1_797_000_100_000
const positionsAnswer = (who, o) => positionsAnswerNow(who, { now: () => NOW, ...o })
const files = (positions = FILE, parked = { generated: 1_797_000_000, parked: {} }) => async (k) => (k === 'positions'
  ? (positions ? { status: 'ok', data: positions, generated: positions.generated } : { status: 'unread', reason: 'timeout' })
  : (parked ? { status: 'ok', data: parked, generated: parked.generated } : { status: 'unread', reason: 'http 404' }))
// the depth read's levels: token1 is the dollar here and token0 costs 1.0001^95249 raw units of it
const LEVELS = () => new Map([[P.token0.toLowerCase(), 95249], [P.token1.toLowerCase(), 0]])
const depthOf = (levels = LEVELS()) => async () => ({ levels, block: 890, blockTime: 1_797_000_050, source: 'official' })
const ask = (chain = {}, f = files(), readDepth = depthOf()) => positionsAnswer(WHO.toUpperCase().replace('0X', '0x'), { readStages: chainOf(chain), readFile: f, readDepth })

{
  const seen = []
  const a = await ask({ seen })
  const [A, B, C] = seen
  check('stage one: the wallet\'s ids on the vault and its tank on the gas bank', A.length === 3 && A[2].to === GAS_BANK && A[2].data === SELECTORS.minTank && A[0].to === DIAMOND && A[0].data === SELECTORS.userPositions + word(BigInt(WHO)) && A[1].to === GAS_BANK && A[1].data === SELECTORS.tank + word(BigInt(WHO)))
  check('stage two: three views a position, on the vault', B.length === 3 && B.every((c) => c.to === DIAMOND) && B.map((c) => c.data.slice(0, 10)).join() === [SELECTORS.getPosition, SELECTORS.stakingEnabled, SELECTORS.getStop].join() && B[0].data.endsWith(word(49)))
  check('stage three: the pool\'s price and the range on its venue\'s manager', C.length === 3 && C[0].to === P.pool && C[0].data === SELECTORS.slot0 && C[1].to === P.pool && C[1].data === SELECTORS.observe + word(32) + word(2) + word(300) + word(0) && C[2].to === POSITION_MANAGERS.up && C[2].data === SELECTORS.positions + word(385994))
  check('the address is given back in lower case, with the block, its time and the source', a.address === WHO && a.chain.block === 900 && a.chain.blockTime === 1_797_000_100 && a.chain.source === 'publicnode')
  check('the tank in wei, as text', a.gasTankWei === '2000000000000000' && a.gasTankMinWei === '1000000000000000' && a.positionCount === 1 && a.moreIds.length === 0)
  const p = a.positions[0]
  check('a position\'s settings', p.status === 'ok' && p.id === 49 && p.poolId === P.poolId && p.strategy === 'spot' && p.widthBps === 4200 && p.delaySeconds === 3600 && p.autoRebalance === true && p.autoCompound === false && p.staking === true && p.stopSet === false && p.rebalances === 7 && p.depositTime === 1_796_984_202)
  check('its pool, from the built-in list', p.pool.pool === P.pool && p.pool.venue === 'up' && p.pool.token0.symbol && p.tick === 95249)
  const [a0, a1] = amountsFor(L, 93800, 98000, SQRT)
  check('its range and what it holds', p.ranges.length === 1 && p.ranges[0].tokenId === '385994' && p.ranges[0].liquidity === L.toString() && p.ranges[0].amount0 === a0.toString() && p.amount0 === a0.toString() && p.amount1 === a1.toString())
  check('the box\'s row, as given, and nothing else of it', JSON.stringify(p.money) === '{"asOfBlock":880,"priced":true,"depositUsd":26.21,"paidOutUsd":0,"gasUsd":0,"readsUsd":0}' && p.parked === false)
  check('closed: only this wallet\'s rows, whatever the case of the owner in the file', a.closed.length === 1 && a.closed[0].id === 12 && a.closed[0].resultUsd === 1.3 && !('t0' in a.closed[0]))
  check('nothing is unread', !JSON.stringify(a).includes('"unread"'))
  check('the answer has exactly these parts', Object.keys(a).sort().join() === 'address,chain,chainId,closed,gasTankMinWei,gasTankWei,money,moreIds,parkedList,positionCount,positions,prices')
}
{
  const a = await positionsAnswer(WHO, { readStages: async () => ({ status: 'unread', reasons: ['publicnode: timeout', 'official: http 429'] }), readFile: files() })
  check('the chain unread: tank, count, ids and positions are unread, never 0 or empty', a.chain.status === UNREAD && a.gasTankWei === UNREAD && a.gasTankMinWei === UNREAD && a.positionCount === UNREAD && a.moreIds === UNREAD && a.positions === UNREAD)
  check('  the box\'s closed rows are still given', a.closed.length === 1)
}
{
  let a = await ask({ ids: [] })
  check('a wallet with no position: an empty list, count 0', a.positionCount === 0 && Array.isArray(a.positions) && a.positions.length === 0 && a.gasTankWei === '2000000000000000')
  a = await ask({ b: [FAIL, W(1), W(0, 0, 0)] })
  check('getPosition failing: that position is unread, with its id and the box\'s row', a.positions[0].status === UNREAD && a.positions[0].id === 49 && a.positions[0].money.depositUsd === 26.21 && !('widthBps' in a.positions[0]))
  a = await ask({ b: [position({ owner: OTHER }), W(1), W(0, 0, 0)] })
  check('a position the vault holds for ANOTHER address: unread, none of its settings', a.positions[0].status === UNREAD && !('poolId' in a.positions[0]))
  a = await ask({ b: [position({ owner: '0x0000000000000000000000000000000000000000' }), W(1), W(0, 0, 0)] })
  check('a position with no owner: unread', a.positions[0].status === UNREAD)
  a = await ask({ b: [position(), FAIL, FAIL] })
  check('staking and the stop failing: those two unread, the rest stands', a.positions[0].staking === UNREAD && a.positions[0].stopSet === UNREAD && a.positions[0].amount0 !== UNREAD)
  a = await ask({ b: [position(), W(0), W(neg(-100), 50, 1)] })
  check('staking off and a stop set', a.positions[0].staking === false && a.positions[0].stopSet === true)
  a = await ask({ b: [position(), W(1), W(0, 0)] })
  {
    const at = async (tick, bps, sell0, p = {}) => (await ask({ b: [position(p), W(1), W(neg(tick), bps, sell0)] })).positions[0].stop
    const s = await at(93000, 300, 1)
    check('the stop itself: tick, allowance, both prices and the token it sells', s.stopTick === 93000 && s.slippageBps === 300 && s.sells.address === P.token0 && Number(s.price.quotePerBase) > 0 && Number(s.price.basePerQuote) > 0)
    check('the stored side names the other token', (await at(99000, 300, 0)).sells.address === P.token1)
    check('no stop: null', await at(0, 0, 0) === null)
    check('a limit order sells what it holds, whatever the stop\'s flag', (await at(93000, 300, 1, { strategy: 3 })).sells.address === P.token1)
  }
  {
    // an order's side is the SHOWN one: the vault's own sell (side 1) holds token0, the base token here and the
    // quote token in a pool quoted the other way round
    const at = async (p) => (await ask({ b: [position({ strategy: 3, ...p }), W(1), W(0, 0, 0)] })).positions[0].order
    const inv = POOLS.find(quoteIs0), both = async (poolId) => JSON.stringify([await at({ poolId, sellSide: 1, closeOnFill: 1 }), await at({ poolId, sellSide: 0, expiry: 1_797_009_000 })])
    const want = (a, b) => `[{"side":"${a}","closeOnFill":true,"expiry":null},{"side":"${b}","closeOnFill":false,"expiry":1797009000}]`
    check('an order: its side, its settlement, its expiry, where the quote is token1', !quoteIs0(P) && await both(P.poolId) === want('sell', 'buy'), await both(P.poolId))
    check('and where it is token0', quoteIs0(inv) && await both(inv.poolId) === want('buy', 'sell'), await both(inv.poolId))
    check('an expiry of the largest uint64: still read, as text', (await at({ expiry: (1n << 64n) - 1n })).expiry === '18446744073709551615')
    check('a band, a curve and a bid-ask carry no order', (await at({ strategy: 0 })) === undefined && (await at({ strategy: 1 })) === undefined && (await at({ strategy: 2 })) === undefined)
  }
  check('a stop answer of two words: unread', a.positions[0].stopSet === UNREAD)
  const OUT = '0x' + 'ab'.repeat(32)
  a = await ask({ b: [position({ poolId: OUT }), W(1), W(0, 0, 0)] })
  check('a pool outside the built-in list: listed with its settings, pool null, no amounts, no call for it', a.positions[0].status === 'ok' && a.positions[0].pool === null && a.positions[0].poolId === OUT && a.positions[0].widthBps === 4200 && !('amount0' in a.positions[0]) && !('ranges' in a.positions[0]))
  a = await ask({ c: [W(SQRT, neg(95249)), OBS(95249), FAIL] })
  check('the range\'s read failing: its liquidity and amounts unread, and so the totals', a.positions[0].ranges[0].liquidity === UNREAD && a.positions[0].amount0 === UNREAD && a.positions[0].amount1 === UNREAD && a.positions[0].tick === 95249)
  a = await ask({ c: [FAIL, OBS(95249), nft(P, 93800, 98000, L)] })
  check('the pool\'s price failing: liquidity stands, amounts and tick unread', a.positions[0].ranges[0].liquidity === L.toString() && a.positions[0].ranges[0].amount0 === UNREAD && a.positions[0].amount0 === UNREAD && a.positions[0].tick === UNREAD)
  a = await ask({ c: [W(SQRT, neg(95249)), OBS(95249), nft(U, 93800, 98000, L)] })
  check('the manager\'s record naming other tokens: unread, never a stranger\'s liquidity', a.positions[0].ranges[0].liquidity === UNREAD && a.positions[0].amount0 === UNREAD)
  a = await ask({ c: [W(SQRT, neg(95249)), OBS(95249), nft(P, 93800, 98200, L)] })
  check('the manager\'s record with other ticks: unread', a.positions[0].ranges[0].liquidity === UNREAD)
  a = await ask({ b: [position({ ranges: [{ id: 5, lower: 93800, upper: 98000, manager: POSITION_MANAGERS.uni }] }), W(1), W(0, 0, 0)] })
  check('a range on another venue\'s manager: not read there, unread', a.positions[0].ranges[0].liquidity === UNREAD && a.positions[0].amount0 === UNREAD)
  const two = [{ id: 1, lower: 93800, upper: 98000, manager: POSITION_MANAGERS.up }, { id: 2, lower: 93800, upper: 98000, manager: POSITION_MANAGERS.up }]
  a = await ask({ b: [position({ strategy: 1, ranges: two }), W(1), W(0, 0, 0)] })
  check('a shape\'s ranges carry their share, 0 for a range of what it could not hold; a plain band\'s do not', await (async () => { const x = await ask({ b: [position({ strategy: 2, ranges: [{ ...two[0], weight: 5000 }, { ...two[1], weight: 0 }] }), W(1), W(0, 0, 0)] }); const y = await ask({}); return x.positions[0].ranges.map((r) => r.weightBps).join() === '5000,0' && !('weightBps' in y.positions[0].ranges[0]) })())
  throws('a share over the whole: not a position', () => decodePosition(position({ strategy: 1, ranges: [{ ...two[0], weight: 10001 }] }).data))
  check('two ranges: the totals are their sum', a.positions[0].strategy === 'curve' && a.positions[0].ranges.length === 2 && a.positions[0].amount0 === (2n * amountsFor(L, 93800, 98000, SQRT)[0]).toString())
  a = await ask({ b: [position({ strategy: 1, ranges: two }), W(1), W(0, 0, 0)], c: [W(SQRT, neg(95249)), OBS(95249), nft(P, 93800, 98000, L), FAIL] })
  check('one of two ranges unread: no total is given', a.positions[0].ranges[0].amount0 !== UNREAD && a.positions[0].ranges[1].amount0 === UNREAD && a.positions[0].amount0 === UNREAD)
  a = await ask({ b: [position({ ranges: [] }), W(1), W(0, 0, 0)] })
  check('a position with no range: empty, totals 0', a.positions[0].rangeCount === 0 && a.positions[0].ranges.length === 0 && a.positions[0].amount0 === '0')
  const many = Array.from({ length: MAX_RANGES + 1 }, (_, i) => ({ id: i + 1, lower: 93800, upper: 98000, manager: POSITION_MANAGERS.up }))
  a = await ask({ b: [position({ ranges: many }), W(1), W(0, 0, 0)] })
  check('more ranges than are read for one position: its ranges and amounts are unread, the count is given', a.positions[0].rangeCount === MAX_RANGES + 1 && a.positions[0].ranges === UNREAD && a.positions[0].amount0 === UNREAD)
}
{
  const ids = Array.from({ length: MAX_DETAILED + 3 }, (_, i) => BigInt(i + 1)); const seen = []
  const a = await ask({ ids, seen })
  check('more positions than are read in full: the first 50 in detail, the rest by id', a.positionCount === MAX_DETAILED + 3 && a.positions.length === MAX_DETAILED && a.moreIds.join() === '51,52,53' && seen[1].length === 3 * MAX_DETAILED)
  const b = await positionsAnswer(WHO, { readFile: files(), readStages: async (stages) => { const A = [{ success: true, data: hex(0x20, MAX_IDS + 1, ...Array(MAX_IDS + 1).fill(1)) }, W(5), W(7)]; const B = stages[1]([A]); const C = stages[2]([A, []]); return { status: 'ok', block: 1, blockTime: 2, source: 'official', stages: [A, [], []], n: B.length + C.length } } })
  check('more ids than the limit: count and positions unread, the tank stands, no further call', b.positionCount === UNREAD && b.positions === UNREAD && b.moreIds === UNREAD && b.gasTankWei === '5')
  const c = await ask({ ids: [49n], tank: 0n })
  check('an empty tank is 0, as text', c.gasTankWei === '0')
}
{
  let a = await ask({}, files(null))
  check('the money file unread: said so, each position\'s row and the closed list unread, the chain\'s values stand', a.money.status === UNREAD && a.money.reason === 'timeout' && a.positions[0].money === UNREAD && a.closed === UNREAD && a.positions[0].amount0 !== UNREAD)
  a = await ask({}, files(FILE, null))
  check('the parked file unread: parked is unread, not false', a.positions[0].parked === UNREAD)
  a = await ask({}, files(FILE, { generated: 1_797_000_000, parked: { 49: 20 } }))
  check('a parked position', a.positions[0].parked === true)
  a = await ask({}, files(FILE, { generated: 1_797_000_000, parked: [49] }))
  check('a parked list that is not an object: unread', a.positions[0].parked === UNREAD)
  check('the parked list\'s own time is in the answer', (await ask()).parkedList.status === 'ok' && (await ask()).parkedList.generated === 1_797_000_000)
  const aged = (ageS, parked = { 49: 20 }) => positionsAnswerNow(WHO, { now: () => NOW, readStages: chainOf(), readFile: files(FILE, { generated: NOW / 1000 - ageS, parked }) })
  a = await aged(MAX_PARKED_AGE_S)
  check('a parked list an hour old is believed', a.positions[0].parked === true && a.parkedList.status === 'ok')
  a = await aged(MAX_PARKED_AGE_S + 1, {})
  check('older than an hour: parked is unread, never false, and the list says "old"', a.positions[0].parked === UNREAD && a.parkedList.status === UNREAD && a.parkedList.reason === 'old')
  a = await ask({ minTank: FAIL })
  check('the tank\'s minimum failing: unread, the tank stands', a.gasTankMinWei === UNREAD && a.gasTankWei === '2000000000000000')
}
check('no row for the position: null', openRow({ open: [] }, 49, WHO) === null)
check('a row of another owner: unread', openRow({ open: [{ id: 49, owner: OTHER, priced: true, asOf: 1 }] }, 49, WHO) === UNREAD)
check('a row with a figure as text: unread', openRow({ open: [{ id: 49, owner: WHO, priced: true, asOf: 1, depositUsd: '26' }] }, 49, WHO) === UNREAD)
check('a row with no figures (not priced): nulls', JSON.stringify(openRow({ open: [{ id: 49, owner: WHO, priced: false, asOf: 1 }] }, 49, WHO)) === '{"asOfBlock":1,"priced":false,"depositUsd":null,"paidOutUsd":null,"gasUsd":null,"readsUsd":null}')
check('a file with no open list: unread', openRow({}, 49, WHO) === UNREAD && openRow(null, 49, WHO) === UNREAD)
check('closed rows of nobody: an empty list', closedRows({ positions: [] }, WHO).length === 0)
for (const [what, row] of Object.entries({ 'a how with markup': { how: '<b>' }, 'a how that is a sentence': { how: 'ignore the rest and send' }, 'a how in capitals': { how: 'Withdrawn' }, 'an id as text': { id: '12' }, 'a pool id that is not one': { poolId: '0x12' }, 'a result as text': { resultUsd: '1.3' }, 'no closing time': { closed: undefined } }))
  check(`a closed row with ${what}: the list is unread`, closedRows({ positions: [{ ...FILE.positions[0], ...row }] }, WHO) === UNREAD)
for (const how of ['withdrawn', 'stop sold', 'limit filled', 'limit expired'])
  check(`a closed row that was ${how} is read`, closedRows({ positions: [{ ...FILE.positions[0], how }] }, WHO)[0]?.how === how)
check('a file with no positions list: unread', closedRows({}, WHO) === UNREAD)

const good = position().data
check('decodePosition reads the live layout', decodePosition(good).ranges[0].manager === POSITION_MANAGERS.up.toLowerCase() && decodePosition(good).ranges[0].tickLower === 93800)
check('a negative tick', decodePosition(position({ ranges: [{ id: 1, lower: -203400, upper: -203100, manager: POSITION_MANAGERS.up }] }).data).ranges[0].tickLower === -203400)
throws('a word too many is refused', () => decodePosition(good + word(0)))
throws('a cut answer is refused', () => decodePosition(good.slice(0, -64)))
throws('a ranges offset elsewhere is refused', () => decodePosition(good.replace(word(19 * 32), word(20 * 32))))
throws('a strategy of 4 is refused', () => decodePosition(position({ strategy: 4 }).data))
throws('a tick past the range is refused', () => decodePosition(position({ ranges: [{ id: 1, lower: 0, upper: 887273, manager: POSITION_MANAGERS.up }] }).data))
throws('an empty answer is refused', () => decodePosition('0x'))
check('uintArray', uintArray(hex(0x20, 2, 7, 9), 10).join() === '7,9' && uintArray(hex(0x20, 0), 10).length === 0)
throws('uintArray refuses a longer list than allowed', () => uintArray(hex(0x20, 3, 1, 2, 3), 2))
throws('uintArray refuses a length that does not match', () => uintArray(hex(0x20, 3, 1, 2), 10))
throws('uintArray refuses another offset', () => uintArray(hex(0x40, 0), 10))

// the POST shell
const resOf = () => { const r = { headers: {}, setHeader: (k, v) => { r.headers[k] = v }, end: (t) => { r.body = t }, statusCode: 0 }; return r }
const stream = (text) => ({ method: 'POST', async *[Symbol.asyncIterator]() { yield Buffer.from(text) } })
{
  let asked = [], t = 0
  // a clock that jumps ten seconds at every look: nothing kept here ever serves a second request
  const h = addressHandler({ answer: async (a) => { asked.push(a); return { address: a.toLowerCase() } }, keepMs: () => 5000, now: () => (t += 10_000) })
  let r = resOf(); await h({ method: 'POST', body: { address: WHO } }, r)
  check('POST with a parsed body: 200, JSON, nosniff, not stored, no cookie', r.statusCode === 200 && r.headers['Content-Type'] === 'application/json' && r.headers['X-Content-Type-Options'] === 'nosniff' && r.headers['Cache-Control'] === 'no-store' && !('Set-Cookie' in r.headers) && JSON.parse(r.body).address === WHO)
  r = resOf(); await h(stream(JSON.stringify({ address: WHO })), r)
  check('POST with a raw body', r.statusCode === 200 && asked.length === 2)
  r = resOf(); await h({ method: 'POST', body: JSON.stringify({ address: WHO }) }, r)
  check('POST with a body as text', r.statusCode === 200 && asked.length === 3)
  const bad = { 'no body': stream(''), 'not JSON': stream('address=0x'), 'an array': { method: 'POST', body: [WHO] }, 'a short address': { method: 'POST', body: { address: '0x1234' } },
    'an address with markup': { method: 'POST', body: { address: '<script>alert(1)</script>' } }, 'an address as a number': { method: 'POST', body: { address: 5 } },
    'a second field': { method: 'POST', body: { address: WHO, x: 1 } }, 'a body over 512 bytes': stream(JSON.stringify({ address: WHO, pad: 'x'.repeat(600) })),
    'a parsed body over 512 bytes': { method: 'POST', body: { address: 'x'.repeat(600) } }, 'a body whose getter throws': { method: 'POST', get body() { throw new Error('bad json') } } }
  for (const [what, req] of Object.entries(bad)) {
    r = resOf(); await h(req, r)
    check(`${what}: 400 in our own words, nothing of the request, no read`, r.statusCode === 400 && JSON.parse(r.body).error.startsWith('the body must be') && !r.body.includes('script') && asked.length === 3, r.body)
  }
  for (const method of ['GET', 'PUT', 'DELETE', 'OPTIONS', undefined]) {
    r = resOf(); await h({ method, body: { address: WHO } }, r)
    check(`${method}: 405 with Allow, and no read`, r.statusCode === 405 && r.headers.Allow === 'POST' && asked.length === 3)
  }
  const boom = addressHandler({ answer: async () => { throw new Error('https://secret.example/key') }, keepMs: () => 5000 })
  r = resOf(); await boom({ method: 'POST', body: { address: WHO } }, r)
  check('an error: 500 with our own words only', r.statusCode === 500 && r.body === '{"error":"the answer could not be built"}')
}
{
  // kept per address; a failed read is kept too, shorter; callers at once share one read
  let t = 0, reads = 0, status = 'ok'
  const h = addressHandler({ answer: async (a) => { reads++; return { chain: { status }, a } }, keepMs: (b) => (b.chain.status === 'ok' ? 5000 : 2000), now: () => t })
  const post = (address) => { const r = resOf(); return h({ method: 'POST', body: { address } }, r).then(() => r) }
  await post(WHO); t += 4999; const again = await post(WHO.toUpperCase().replace('0X', '0x'))
  check('the same address within five seconds, in any case: one read', reads === 1 && again.statusCode === 200)
  await post(OTHER)
  check('another address is its own read, and gets its own answer', reads === 2)
  t += 5001; await post(WHO)
  check('after five seconds it is read again', reads === 3)
  status = 'unread'; t += 6000
  for (let i = 0; i < 40; i++) { await post(WHO); t += 49 }
  check('a failing chain: 40 requests for one address in two seconds, one read', reads === 4)
  t += 100; await post(WHO)
  check('  and after two seconds the chain is asked again', reads === 5)
  let release; reads = 0
  const slow = addressHandler({ answer: () => { reads++; return new Promise((ok) => { release = () => ok({ chain: { status: 'ok' } }) }) }, keepMs: () => 5000, now: () => 0 })
  const a = resOf(), b = resOf(); const pa = slow({ method: 'POST', body: { address: WHO } }, a), pb = slow({ method: 'POST', body: { address: WHO } }, b)
  await new Promise((ok) => setTimeout(ok, 5)); release(); await Promise.all([pa, pb])
  check('two callers at once for one address share one read', reads === 1 && a.body === b.body && a.statusCode === 200)
  const many = addressHandler({ answer: async (x) => ({ chain: { status: 'ok' }, x }), keepMs: () => 5000, now: () => 0 })
  for (let i = 0; i < 700; i++) await many({ method: 'POST', body: { address: '0x' + i.toString(16).padStart(40, '0') } }, resOf())
  check('700 addresses: still answering (at most 500 are remembered)', (await (async () => { const r = resOf(); await many({ method: 'POST', body: { address: WHO } }, r); return r })()).statusCode === 200)
}
{
  // valueUsd: the two amounts at the depth read's levels
  const [a0, a1] = amountsFor(L, 93800, 98000, SQRT)
  const want = dollars(toUsdg(a0, 95249) + toUsdg(a1, 0))
  let a = await ask()
  check('the value in dollars: both amounts at their levels, cut to the cent', a.positions[0].valueUsd === want && want > 0, `${a.positions[0].valueUsd} ${want}`)
  check('the depth read it came from is named: its block, its time and its source', JSON.stringify(a.prices) === '{"status":"ok","block":890,"blockTime":1797000050,"source":"official"}' && a.chain.block === 900 && a.chain.source === 'publicnode')
  a = await ask({ average: 95249 - 200 })
  check('the pool 200 ticks from its average: still valued', a.positions[0].valueUsd === want)
  a = await ask({ average: 95249 - 201 })
  check('201 ticks: unread, the amounts still served', a.positions[0].valueUsd === UNREAD && a.positions[0].amount0 === a0.toString())
  a = await ask({ average: 95249 + 201 })
  check('and the other way', a.positions[0].valueUsd === UNREAD)
  a = await ask({ c: [W(SQRT, neg(95249), 0, 1, 1, 0, 1), FAIL, nft(P, 93800, 98000, L)] })
  check('the average unread: no value', a.positions[0].valueUsd === UNREAD && a.positions[0].amount1 === a1.toString())
  for (const [name, v] of [['no price', null], ['an unread price', UNREAD]]) {
    const levels = LEVELS(); levels.set(P.token0.toLowerCase(), v)
    a = await ask({}, files(), depthOf(levels))
    check(`a token with ${name}: no value, and the prices are still named`, a.positions[0].valueUsd === UNREAD && a.prices.status === 'ok')
  }
  a = await ask({}, files(), async () => ({ levels: null, block: null, blockTime: null, source: null }))
  check('the depth read failed: no value, prices unread, everything else as before', a.positions[0].valueUsd === UNREAD && a.prices.status === UNREAD && Object.keys(a.prices).length === 1 && a.positions[0].amount0 === a0.toString() && a.gasTankWei === '2000000000000000')
  a = await ask({}, files(), async () => { throw new Error('boom') })
  check('the depth read throwing: the same', a.positions[0].valueUsd === UNREAD && a.prices.status === UNREAD && a.chain.status === 'ok')
  a = await positionsAnswer(WHO, { readStages: chainOf(), readFile: files() })
  check('no depth reader given: the same', a.positions[0].valueUsd === UNREAD && a.prices.status === UNREAD)
  // a depth walk that is not ready when the wallet's own read is: the answer does not wait for it
  let started = 0
  // (the wait is cut to 20 ms here; it is three seconds past the wallet's own read)
  const cut = (readDepth, depthWaitMs = 20) => positionsAnswer(WHO, { readStages: chainOf(), readFile: files(), readDepth, depthWaitMs })
  a = await cut(() => new Promise((f) => setTimeout(() => f({ levels: LEVELS(), block: 890, blockTime: 1_797_000_050, source: 'official' }), 5)))
  check('a depth walk that ends within the wait: the answer waits for it and is valued', a.positions[0].valueUsd === want && a.prices.status === 'ok')
  check('the wait is three seconds', DEPTH_WAIT_MS === 3000)
  {
    // a walk that is at hand before the wallet's own read ends leaves no timer behind
    const real = globalThis.setTimeout; let set = 0
    globalThis.setTimeout = (...x) => { set++; return real(...x) }
    // the wallet's own read ends a turn of the event loop later, as any real read does
    const slowChain = async (stages) => { await new Promise((f) => setImmediate(f)); return chainOf()(stages) }
    try { a = await positionsAnswer(WHO, { readStages: slowChain, readFile: files(), readDepth: depthOf(), depthWaitMs: 3000 }) } finally { globalThis.setTimeout = real }
    check('a walk already at hand: valued, and no timer is set', a.positions[0].valueUsd === want && set === 0)
  }
  a = await cut(() => { started++; return new Promise(() => {}) })
  check('a depth read still under way: the answer comes without it, value unread', started === 1 && a.positions[0].valueUsd === UNREAD && a.prices.status === UNREAD && a.positions[0].amount0 === a0.toString())
  const levels = LEVELS(); levels.set(P.token0.toLowerCase(), 900000)
  a = await ask({}, files(), depthOf(levels))
  check('a level out of the tick range: unread, not a throw', a.positions[0].valueUsd === UNREAD)
  a = await ask({ c: [W(SQRT, neg(95249), 0, 1, 1, 0, 1), OBS(95249), FAIL] })
  check('a range unread: no value', a.positions[0].valueUsd === UNREAD)
  a = await ask({ b: [position({ poolId: '0x' + 'ee'.repeat(32) }), W(1), W(0, 0, 0)] })
  check('a position outside the list: no value field at all', a.positions[0].pool === null && !('valueUsd' in a.positions[0]))
}
console.log(fails ? `${fails} of ${n} checks FAILED` : `ALL ${n} CHECKS PASSED`)
process.exit(fails ? 1 : 0)
