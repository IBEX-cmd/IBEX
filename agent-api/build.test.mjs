// Rule 1 of docs/design_agent_api.md, section 5, as a test: every builder's output over a grid of inputs is
// decoded and held to the table, and everything outside the table is refused. No chain; it runs in Vercel's
// build (npm run build). The encodings themselves are held against Foundry's cast by crosscheck.mjs.
import { approveTx, depositTx, depositOneTx, withdrawTx, topUpTx, MAX_TOP_UP_WEI, shapeOf, responseShape, SELECTORS, MAX_UINT } from './lib/build.js'
import { POOLS, TOKENS } from './lib/pools.js'
import { DIAMOND, GAS_BANK, CHAIN_ID, OUT_OF_SCOPE, POSITION_ADAPTERS, POSITION_MANAGERS, REWARD_ADAPTER, MULTICALL3 } from './lib/addresses.js'

let n = 0, bad = 0
const check = (what, ok, more = '') => { n++; if (!ok) { bad++; console.log('FAIL ', what, more) } }
const throws = (f) => { try { f(); return false } catch { return true } }
const low = (a) => a.toLowerCase()
const TOKEN_LIST = Object.keys(TOKENS)
const ok = { widthBps: 750, delaySeconds: 900, autoRebalance: true, autoCompound: false, deadline: 1_797_000_600, stake: true }

// --- the grid: every pool, a spread of amounts, widths, delays and flags
const AMOUNTS = [1n, 25_000_000n, 10n ** 18n, 123_456_789_012_345_678_901n, MAX_UINT]
const WIDTHS = [1, 10, 750, 24000], DELAYS = [0, 300, 3600, 604800]
let seen = 0
for (const p of POOLS) {
  for (let i = 0; i < AMOUNTS.length; i++) {
    const s = { ...ok, widthBps: WIDTHS[i % 4], delaySeconds: DELAYS[(i + 1) % 4], autoRebalance: i % 2 === 0, autoCompound: i % 3 === 0, stake: i % 2 === 1 }
    const a0 = AMOUNTS[i], a1 = AMOUNTS[(i + 2) % AMOUNTS.length]
    const d = shapeOf(depositTx({ poolId: p.poolId, amount0: a0, amount1: a1, ...s }))
    const one = shapeOf(depositOneTx({ poolId: p.poolId, token: i % 2 ? p.token0 : p.token1, amount: a0, ...s }))
    seen += 2
    if (d.call !== 'deposit' || d.poolId !== p.poolId || d.amount0 !== a0 || d.amount1 !== a1 || d.widthBps !== s.widthBps || d.delaySeconds !== s.delaySeconds
      || d.autoRebalance !== s.autoRebalance || d.autoCompound !== s.autoCompound || d.stake !== s.stake || d.deadline !== BigInt(s.deadline)) check(`deposit decodes as built: ${p.poolId} ${i}`, false)
    if (one.call !== 'depositOne' || one.poolId !== p.poolId || one.token !== low(i % 2 ? p.token0 : p.token1) || one.amount !== a0 || one.autoRebalance !== false
      || one.widthBps !== s.widthBps || one.stake !== s.stake) check(`one-token deposit decodes as built: ${p.poolId} ${i}`, false)
  }
}
check(`every pool of the list, ${seen} deposits: each decodes as it was built`, seen === POOLS.length * AMOUNTS.length * 2)
for (const t of TOKEN_LIST) for (const a of [1n, 25_000_000n, MAX_UINT - 1n]) {
  const x = approveTx(t, a), d = shapeOf(x)
  if (x.to !== t || d.token !== low(t) || d.spender !== DIAMOND || d.amount !== a || x.value !== '0') check(`approve ${t}`, false)
}
check('every token of the list: an approval names the vault and the exact amount', true)
for (const id of [1n, 53n, 2n ** 64n, MAX_UINT]) { const d = shapeOf(withdrawTx(id)); check(`withdraw ${id}`, d.positionId === id && d.returnNFT === false) }

// --- every transaction: the vault or a token of the list, no value, this chain, the target in checksum spelling
const all = [depositTx({ poolId: POOLS[0].poolId, amount0: 5, amount1: 7, ...ok }), depositOneTx({ poolId: POOLS[0].poolId, token: POOLS[0].token0, amount: 5, ...ok }), withdrawTx(53), approveTx(TOKEN_LIST[0], 5)]
check('value is "0", the chain is 4663, four fields and no other', all.every((t) => t.value === '0' && t.chainId === CHAIN_ID && Object.keys(t).length === 4))
check('the vault is the only target but for an approval', all.slice(0, 3).every((t) => t.to === DIAMOND) && all[3].to === TOKEN_LIST[0])
check('a one-token deposit is built with auto-rebalance off whatever was asked', shapeOf(depositOneTx({ poolId: POOLS[0].poolId, token: POOLS[0].token1, amount: 5, ...ok, autoRebalance: true })).autoRebalance === false)
check('the pool id may be given in upper case', shapeOf(depositTx({ poolId: '0x' + POOLS[3].poolId.slice(2).toUpperCase(), amount0: 5, amount1: 7, ...ok })).poolId === POOLS[3].poolId)
check('amounts may be decimal strings', shapeOf(depositTx({ poolId: POOLS[0].poolId, amount0: '5', amount1: '115792089237316195423570985008687907853269984665640564039457584007913129639935', ...ok })).amount1 === MAX_UINT)

// --- what the builders refuse
const dep = (o) => () => depositTx({ poolId: POOLS[0].poolId, amount0: 5, amount1: 7, ...ok, ...o })
const one = (o) => () => depositOneTx({ poolId: POOLS[0].poolId, token: POOLS[0].token0, amount: 5, ...ok, ...o })
const REFUSED = {
  'a pool outside the list': dep({ poolId: '0x' + 'ab'.repeat(32) }), 'a pool id that is not text': dep({ poolId: 5 }), 'no pool': dep({ poolId: undefined }),
  'an amount of 0': dep({ amount0: 0 }), 'the other amount 0': dep({ amount1: '0' }), 'a negative amount': dep({ amount0: -1 }), 'an amount over 2^256': dep({ amount0: 2n ** 256n }),
  'an amount in hex': dep({ amount0: '0x5' }), 'an amount with a point': dep({ amount0: '5.0' }), 'an amount as a fraction': dep({ amount0: 5.5 }), 'an amount with a leading zero': dep({ amount0: '05' }),
  'an amount with a space': dep({ amount0: ' 5' }), 'an amount in exponent form': dep({ amount0: '1e18' }), 'an amount that is null': dep({ amount0: null }), 'an unsafe number': dep({ amount0: 2 ** 60 }),
  'width 0': dep({ widthBps: 0 }), 'width 24001': dep({ widthBps: 24001 }), 'delay over 7 days': dep({ delaySeconds: 604801 }), 'a negative delay': dep({ delaySeconds: -1 }),
  'auto-rebalance as text': dep({ autoRebalance: 'true' }), 'auto-compound as 1': dep({ autoCompound: 1 }), 'stake missing': dep({ stake: undefined }),
  'no deadline': dep({ deadline: 0 }), 'a deadline in milliseconds': dep({ deadline: 1_797_000_600_000 }),
  'one token: a token of another pool': one({ token: TOKEN_LIST.find((t) => low(t) !== low(POOLS[0].token0) && low(t) !== low(POOLS[0].token1)) }),
  'one token: the vault as the token': one({ token: DIAMOND }), 'one token: amount 0': one({ amount: 0 }), 'one token: no token': one({ token: undefined }),
  'withdraw: position 0': () => withdrawTx(0), 'withdraw: a position as hex': () => withdrawTx('0x35'), 'withdraw: no position': () => withdrawTx(undefined), 'withdraw: an object': () => withdrawTx({}),
  'approve: a token outside the list': () => approveTx('0x' + '11'.repeat(20), 5), 'approve: the vault as the token': () => approveTx(DIAMOND, 5),
  'approve: amount 0': () => approveTx(TOKEN_LIST[0], 0), 'approve: unlimited': () => approveTx(TOKEN_LIST[0], MAX_UINT), 'approve: no amount': () => approveTx(TOKEN_LIST[0]),
}
for (const [what, f] of Object.entries(REFUSED)) check(`refused: ${what}`, throws(f))
for (const a of [...OUT_OF_SCOPE, GAS_BANK, MULTICALL3, REWARD_ADAPTER, ...Object.values(POSITION_ADAPTERS), ...Object.values(POSITION_MANAGERS), ...POOLS.slice(0, 5).map((p) => p.pool)])
  check(`refused: an approval on ${a}, which is no token of the list`, throws(() => approveTx(a, 5)))

// --- the table itself: a transaction changed by hand is refused, word by word
const base = depositTx({ poolId: POOLS[0].poolId, amount0: 5, amount1: 7, ...ok })
const baseOne = depositOneTx({ poolId: POOLS[0].poolId, token: POOLS[0].token0, amount: 5, ...ok })
const setWord = (t, i, hex64) => ({ ...t, data: t.data.slice(0, 10 + i * 64) + hex64 + t.data.slice(10 + (i + 1) * 64) })
const W = (v) => BigInt(v).toString(16).padStart(64, '0')
const stranger = '11'.repeat(20)
const TAMPERED = {
  'another target': { ...base, to: '0x' + stranger }, 'the gas bank as target': { ...base, to: GAS_BANK }, 'a target in another mix of cases': { ...base, to: '0xB5F57050a16fa7054fdf59b241f34ac99b713369' }, 'a target in lower case': { ...base, to: DIAMOND.toLowerCase() }, 'a target in upper case': { ...base, to: '0x' + DIAMOND.slice(2).toUpperCase() },
  'an approval on a token in lower case': { ...approveTx(TOKEN_LIST[0], 5), to: TOKEN_LIST[0].toLowerCase() },
  'a value': { ...base, value: '1' }, 'a value as a number': { ...base, value: 0 }, 'another chain': { ...base, chainId: 1 }, 'an extra field': { ...base, from: DIAMOND }, 'a missing field': { to: base.to, data: base.data, value: '0' },
  'an unknown selector': { ...base, data: '0xdeadbeef' + base.data.slice(10) }, 'no arguments': { ...base, data: SELECTORS.deposit }, 'one word too many': { ...base, data: base.data + W(0) },
  'one word too few': { ...base, data: base.data.slice(0, -64) }, 'a byte too many': { ...base, data: base.data + '00' }, 'upper-case data': { ...base, data: base.data.toUpperCase().replace('0X', '0x') }, 'data that is not text': { ...base, data: 5 },
  'a pool outside the list': setWord(base, 0, 'ab'.repeat(32)), 'amount0 of 0': setWord(base, 1, W(0)), 'amount1 of 0': setWord(base, 2, W(0)),
  'width 0': setWord(base, 3, W(0)), 'width 24001': setWord(base, 3, W(24001)), 'a delay of 8 days': setWord(base, 4, W(691200)),
  'auto-rebalance 2': setWord(base, 5, W(2)), 'auto-compound 2': setWord(base, 6, W(2)), 'deadline 0': setWord(base, 7, W(0)), 'a deadline past 2100': setWord(base, 7, W(4_102_444_801n)),
  'a referral address': setWord(base, 8, stranger.padStart(64, '0')), 'the caller as referrer': setWord(base, 8, DIAMOND.slice(2).padStart(64, '0')), 'stake 2': setWord(base, 9, W(2)),
  'one token: a stranger\'s token': setWord(baseOne, 1, stranger.padStart(64, '0')), 'one token: dirt above the address': setWord(baseOne, 1, 'ff' + POOLS[0].token0.slice(2).toLowerCase().padStart(62, '0')),
  'one token: auto-rebalance on': setWord(baseOne, 5, W(1)), 'one token: amount 0': setWord(baseOne, 2, W(0)), 'one token: a referral address': setWord(baseOne, 8, stranger.padStart(64, '0')),
  'withdraw with returnNFT true': setWord(withdrawTx(53), 1, W(1)), 'withdraw of position 0': setWord(withdrawTx(53), 0, W(0)), 'withdraw with a third word': { ...withdrawTx(53), data: withdrawTx(53).data + W(0) },
  'withdraw sent to a token': { ...withdrawTx(53), to: low(TOKEN_LIST[0]) },
  'an approval to a stranger': setWord(approveTx(TOKEN_LIST[0], 5), 0, stranger.padStart(64, '0')), 'an approval to the gas bank': setWord(approveTx(TOKEN_LIST[0], 5), 0, GAS_BANK.slice(2).padStart(64, '0')),
  'an unlimited approval': setWord(approveTx(TOKEN_LIST[0], 5), 1, 'f'.repeat(64)), 'an approval of 0': setWord(approveTx(TOKEN_LIST[0], 5), 1, W(0)),
  'an approval on the vault': { ...approveTx(TOKEN_LIST[0], 5), to: DIAMOND }, 'an approval on a pool': { ...approveTx(TOKEN_LIST[0], 5), to: low(POOLS[0].pool) },
  'a deposit sent to a token': { ...base, to: low(TOKEN_LIST[0]) },
  'transfer on a token': { ...approveTx(TOKEN_LIST[0], 5), data: '0xa9059cbb' + approveTx(TOKEN_LIST[0], 5).data.slice(10) },
  'transferFrom on a token': { ...approveTx(TOKEN_LIST[0], 5), data: '0x23b872dd' + W(1) + W(2) + W(3) },
  'setApprovalForAll': { ...approveTx(TOKEN_LIST[0], 5), data: '0xa22cb465' + DIAMOND.slice(2).padStart(64, '0') + W(1) },
  'increaseAllowance': { ...approveTx(TOKEN_LIST[0], 5), data: '0x39509351' + DIAMOND.slice(2).padStart(64, '0') + W(5) },
  'null': null, 'text': 'x', 'an array': [],
}
for (const [what, t] of Object.entries(TAMPERED)) check(`outside the table: ${what}`, throws(() => shapeOf(t)))
check('the untampered ones pass', [base, baseOne, withdrawTx(53), approveTx(TOKEN_LIST[0], 5)].every((t) => !throws(() => shapeOf(t))))

// --- a whole response: one action, and only the approvals it needs, each of exactly what it takes
{
  const P = POOLS[0], T0 = P.token0, T1 = P.token1
  const other = TOKEN_LIST.find((x) => low(x) !== low(T0) && low(x) !== low(T1))
  const d = depositTx({ poolId: P.poolId, amount0: 5, amount1: 7, ...ok }), o = depositOneTx({ poolId: P.poolId, token: T1, amount: 9, ...ok }), wd = withdrawTx(53)
  const GOOD = { 'a deposit alone': [d], 'one approval and the deposit': [approveTx(T1, 7), d], 'both approvals and the deposit': [approveTx(T0, 5), approveTx(T1, 7), d],
    'both approvals in the other order': [approveTx(T1, 7), approveTx(T0, 5), d], 'a one-token deposit with its approval': [approveTx(T1, 9), o], 'a one-token deposit alone': [o], 'a withdrawal alone': [wd] }
  for (const [what, r] of Object.entries(GOOD)) check(`a response passes: ${what}`, !throws(() => responseShape(r)) && responseShape(r).length === r.length)
  const BAD = { 'an approval of nearly everything beside a deposit of 5': [approveTx(T0, MAX_UINT - 1n), d], 'an approval of one more than the deposit takes': [approveTx(T0, 6), d],
    'an approval of one less': [approveTx(T0, 4), d], 'the two amounts swapped': [approveTx(T0, 7), approveTx(T1, 5), d], 'an approval of a token the deposit does not pull': [approveTx(other, 5), d],
    'two approvals of one token': [approveTx(T0, 5), approveTx(T0, 5), d], 'an approval alone': [approveTx(T0, 5)], 'an approval after the action': [d, approveTx(T0, 5)],
    'two actions': [d, d], 'a deposit then a withdrawal': [d, wd], 'an approval before a withdrawal': [approveTx(T0, 5), wd],
    'one-token: an approval of the other token': [approveTx(T0, 9), o], 'one-token: both tokens approved': [approveTx(T0, 9), approveTx(T1, 9), o], 'one-token: a larger approval': [approveTx(T1, 10), o],
    'four transactions': [approveTx(T0, 5), approveTx(T1, 7), approveTx(other, 1), d], 'an empty list': [], 'not a list': d, 'a list holding a tampered transaction': [{ ...d, value: '1' }], 'null': null }
  for (const [what, r] of Object.entries(BAD)) check(`a response is refused: ${what}`, throws(() => responseShape(r)))
}

// --- nothing a builder emits names an address that is out of scope
const hay = all.map((t) => t.to + t.data).join('').toLowerCase()
check('no out-of-scope address in any built transaction', OUT_OF_SCOPE.every((a) => !hay.includes(a.slice(2).toLowerCase())))
check('the selectors are all different', new Set(Object.values(SELECTORS)).size === Object.keys(SELECTORS).length)

// --- the gas tank's top-up: the one call with a value, to the gas bank, into the caller's own tank
{
  const ME = '0x' + '5a'.repeat(20), YOU = '0x' + '77'.repeat(20)
  const t = topUpTx(ME, 10n ** 16n), d = shapeOf(t)
  check('a top-up: the gas bank, the value as a decimal string, the owner named', t.to === GAS_BANK && t.value === '10000000000000000' && d.call === 'topUp' && d.owner === ME && d.value === 10n ** 16n && t.chainId === CHAIN_ID)
  check('0.05 ETH is the most', shapeOf(topUpTx(ME, MAX_TOP_UP_WEI)).value === 5n * 10n ** 16n && throws(() => topUpTx(ME, MAX_TOP_UP_WEI + 1n)))
  for (const [what, f] of Object.entries({ 'a top-up of 0': () => topUpTx(ME, 0), 'no owner': () => topUpTx(undefined, 5), 'the zero address as owner': () => topUpTx('0x' + '0'.repeat(40), 5), 'a short owner': () => topUpTx('0x12', 5) }))
    check(`refused: ${what}`, throws(f))
  const W = (v) => BigInt(v).toString(16).padStart(64, '0')
  for (const [what, x] of Object.entries({ 'a top-up sent to the vault': { ...t, to: DIAMOND }, 'a top-up sent to a token': { ...t, to: low(TOKEN_LIST[0]) }, 'a top-up of 0': { ...t, value: '0' }, 'a top-up over 0.05 ETH': { ...t, value: (MAX_TOP_UP_WEI + 1n).toString() },
    'a top-up with a value in hex': { ...t, value: '0x5' }, 'a top-up with a second word': { ...t, data: t.data + W(0) }, 'a top-up for the zero address': { ...t, data: SELECTORS.topUp + W(0) },
    'a deposit carrying a value': { ...base, value: '5' }, 'an approval carrying a value': { ...approveTx(TOKEN_LIST[0], 5), value: '5' }, 'a withdrawal carrying a value': { ...withdrawTx(53), value: '1' },
    'withdrawGas on the gas bank': { ...t, value: '0', data: '0x' + '2e1a7d4d' + W(5) } }))
    check(`outside the table: ${what}`, throws(() => shapeOf(x)))
  check('a response: a top-up alone, into the caller\'s tank', responseShape([t], ME).length === 1 && responseShape([t], ME.toUpperCase().replace('0X', '0x')).length === 1)
  for (const [what, f] of Object.entries({ 'a top-up into another address\'s tank': () => responseShape([t], YOU), 'a top-up with no caller named': () => responseShape([t]), 'a top-up before a deposit': () => responseShape([t, base], ME),
    'an approval before a top-up': () => responseShape([approveTx(TOKEN_LIST[0], 5), t], ME), 'two top-ups': () => responseShape([t, t], ME) }))
    check(`a response is refused: ${what}`, throws(f))
}

// --- the sale after a withdrawal: the one transaction to the zap and its approval, each alone, and only in an answer
// that was told the pool, the token and the amount
{
  const { zapTx, zapApproveTx } = await import('./lib/build.js'), { ZAP, ZAP_ROUTERS } = await import('./lib/addresses.js')
  const ME = '0x' + '5a'.repeat(20), W = (v) => BigInt(v).toString(16).padStart(64, '0')
  const names = POOLS.map((p) => [low(p.token0), low(p.token1)].sort().join() + p.venue + (p.venue === 'uni' ? p.uniFee : p.tickSpacing))
  check('no two pools of the list have one name at the zap', new Set(names).size === POOLS.length)
  let bad1 = 0
  for (const p of POOLS) for (const token of [p.token0, p.token1]) {
    const t = zapTx({ poolId: p.poolId, token, amount: 77n, minOut: 5n, deadline: 1_797_000_600 }), d = shapeOf(t)
    if (t.to !== ZAP || t.value !== '0' || d.call !== 'zap' || d.poolId !== p.poolId || d.token !== low(token) || d.amount !== 77n || d.minOut !== 5n || d.into === d.token) bad1++
    const a = zapApproveTx(token, 77n)
    if (shapeOf(a).spender !== ZAP || a.to !== token) bad1++
    if (throws(() => responseShape([t], ME, undefined, { poolId: p.poolId, token, amount: 77n })) || throws(() => responseShape([a], ME, undefined, { poolId: p.poolId, token, amount: 77n }))) bad1++
  }
  check('every pool of the list, both tokens: the sale and its approval are in the table and name that pool', bad1 === 0, String(bad1))
  const U = POOLS.find((p) => p.venue === 'up'), V = POOLS.find((p) => p.venue === 'uni')
  const mk = (p, o = {}) => zapTx({ poolId: p.poolId, token: p.token0, amount: 77n, minOut: 5n, deadline: 1_797_000_600, ...o })
  const z = mk(U), v = mk(V), sale = { poolId: U.poolId, token: U.token0, amount: 77n }, addr = (a) => low(a).slice(2).padStart(64, '0')
  for (const [what, f] of Object.entries({ 'a sale of 0': () => mk(U, { amount: 0n }), 'a sale of everything there is': () => mk(U, { amount: MAX_UINT }), 'no minimum': () => mk(U, { minOut: 0n }), 'no deadline': () => mk(U, { deadline: 0 }),
    'a token outside the pool': () => mk(U, { token: TOKEN_LIST.find((t) => low(t) !== low(U.token0) && low(t) !== low(U.token1)) }), 'a pool outside the list': () => mk({ ...U, poolId: '0x' + 'ab'.repeat(32) }),
    'an approval of 0 to the zap': () => zapApproveTx(U.token0, 0), 'an unlimited approval to the zap': () => zapApproveTx(U.token0, MAX_UINT), 'an approval to the zap on a stranger\'s token': () => zapApproveTx('0x' + '11'.repeat(20), 5) }))
    check(`refused: ${what}`, throws(f))
  for (const [what, t] of Object.entries({ 'a sale with a value': { ...z, value: '1' }, 'a sale sent to the vault': { ...z, to: DIAMOND }, 'a sale sent to the router': { ...z, to: ZAP_ROUTERS.up.router }, 'the zap in lower case': { ...z, to: low(ZAP) },
    'a stranger\'s token sold': setWord(z, 0, addr(ME)), 'a stranger\'s token bought': setWord(z, 1, addr(ME)), 'a token sold for itself': setWord(z, 1, z.data.slice(10, 74)), 'a part swapped': setWord(z, 3, W(76)), 'nothing swapped': setWord(z, 3, W(0)),
    'the other venue\'s kind': setWord(z, 4, W(2)), 'no kind': setWord(z, 4, W(0)), 'the other venue\'s router': setWord(z, 5, addr(ZAP_ROUTERS.uni.router)), 'a stranger\'s router': setWord(z, 5, addr(ME)), 'dirt above the router': setWord(z, 5, 'ff' + addr(ZAP_ROUTERS.up.router).slice(2)),
    'another spacing': setWord(z, 6, W(U.tickSpacing + 1)), 'a negative spacing': setWord(z, 6, 'f'.repeat(64)), 'a Uniswap sale by its spacing': setWord(v, 6, W(V.tickSpacing)), 'a minimum of 0': setWord(z, 7, W(0)), 'a deadline past 2100': setWord(z, 8, W(4_102_444_801n)), 'a tenth word': { ...z, data: z.data + W(0) },
    'a withdrawal sent to the zap': { ...withdrawTx(53), to: ZAP }, 'setRouter on the zap': { ...z, data: '0xc3c64674' + addr(ME) + W(1) }, 'a transfer on the zap': { ...z, data: '0xa9059cbb' + addr(ME) + W(5) }, 'an approval with the router as spender': setWord(zapApproveTx(U.token0, 5), 0, addr(ZAP_ROUTERS.up.router)) }))
    check(`outside the table: ${what}`, throws(() => shapeOf(t)))
  const ap = zapApproveTx(U.token0, 77n), dep2 = depositTx({ poolId: U.poolId, amount0: 77, amount1: 7, ...ok })
  for (const [what, f] of Object.entries({ 'a sale that no endpoint named': () => responseShape([z], ME), 'an approval to the zap that no endpoint named': () => responseShape([ap], ME), 'the approval and the sale together': () => responseShape([ap, z], ME, undefined, sale),
    'an approval to the zap before a deposit': () => responseShape([ap, dep2], ME), 'an approval to the vault before a sale': () => responseShape([approveTx(U.token0, 77n), z], ME, undefined, sale), 'an approval to the vault as the sale\'s': () => responseShape([approveTx(U.token0, 77n)], ME, undefined, sale),
    'a sale in another pool': () => responseShape([v], ME, undefined, sale), 'a sale of the other token': () => responseShape([mk(U, { token: U.token1 })], ME, undefined, sale), 'a sale of one more': () => responseShape([mk(U, { amount: 78n })], ME, undefined, sale), 'an approval of one more': () => responseShape([zapApproveTx(U.token0, 78n)], ME, undefined, sale),
    'a withdrawal as a sale': () => responseShape([withdrawTx(53)], ME, undefined, sale), 'a sale with a null for what it is': () => responseShape([z], ME, undefined, null), 'a sale whose pool is not in the list': () => responseShape([z], ME, undefined, { ...sale, poolId: '0x' + 'ab'.repeat(32) }), 'two sales': () => responseShape([z, z], ME, undefined, sale) }))
    check(`a response is refused: ${what}`, throws(f))
  check('the zap is in no transaction but these two', all.every((t) => !(t.to + t.data).toLowerCase().includes(low(ZAP).slice(2))))
}

console.log(bad ? `${bad} of ${n} checks FAILED` : `ALL ${n} CHECKS PASSED`)
process.exit(bad ? 1 : 0)
