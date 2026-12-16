// The transaction builders (docs/design_agent_api.md, section 5, rules 1 to 3). Each one can emit only what
// rule 1's table allows; nothing here takes calldata, a target or a spender from a caller. `shapeOf` is the
// table itself as code: it decodes a transaction and THROWS on anything outside it. Every builder passes its
// own output through it, the endpoints pass every response through `responseShape`, and build.test.mjs runs it over
// a grid of inputs in npm run build. No chain is read here.
//
// Built so far (stage 4, first to third group): approve, deposit with two tokens, deposit with one token,
// withdraw, add funds, the gas tank's top-up and withdrawal, update parameters, staking on or off, harvest and
// claim. That is every row of that table; the expert stage (docs/design_agent_expert.md) added a stop, a limit order
// and the two shapes, and docs/design_agent_zap_out.md the sale after a withdrawal.
import { CHAIN_ID, DIAMOND, GAS_BANK, ZAP, ZAP_ROUTERS } from './addresses.js'
import { POOLS, TOKENS } from './pools.js'
import { word, isAddress } from './abi.js'
import { MIN_TICK, MAX_TICK } from './ticks.js'
import { roles } from './orient.js'

export const SELECTORS = {
  approve: '0x095ea7b3',      // approve(address,uint256)
  deposit: '0xd94369ed',      // deposit(bytes32,uint256,uint256,uint24,uint256,bool,bool,uint256,address,bool)
  depositOne: '0x0b998254',   // depositSingleSided(bytes32,address,uint256,uint24,uint256,bool,bool,uint256,address,bool)
  withdraw: '0x38d07436',     // withdraw(uint256,bool)
  topUp: '0xc123cb44',        // depositGas(address)
  addFunds: '0xe78a432f',     // increaseLiquidity(uint256,uint256,uint256,uint256)
  tankWithdraw: '0x91657544', // withdrawGas(uint256), on the gas bank
  updateParams: '0x3c351238', // updateParameters(uint256,uint256,uint24,bool,bool): the DELAY comes before the width
  setStaking: '0x9c709bf7',   // setStaking(uint256,bool)
  harvest: '0xddc63262',      // harvest(uint256)
  claim: '0x8fad2627',        // claimStakingRewards(uint256)
  setStop: '0x40442617',      // setStop(uint256,int24,uint16)
  zap: '0x956da987',          // zap(address,address,uint256,uint256,uint8,address,int24,uint256,uint256), on the zap
  depositShape: '0x8224f9b6', // depositShape(ShapeParams,bool,int24,uint16): the params are 14 plain words
}
export const MAX_TOP_UP_WEI = 5n * 10n ** 16n   // 0.05 ETH, the most one response tops a tank up by
export const MIN_WIDTH_BPS = 1, MAX_WIDTH_BPS = 24000   // the vault's own limits on a band
export const MAX_DELAY_S = 7 * 86400
export const MIN_STOP_BPS = 10, MAX_STOP_BPS = 1000      // the vault's own limits on a stop's allowance
export const MAX_UINT = (1n << 256n) - 1n
// a deadline is a time in seconds: anything past the year 2100 is not one
const MAX_DEADLINE = 4_102_444_800n
// an order's expiry is after its deadline and at most a year and a day past it
const MAX_EXPIRY_PAST_DEADLINE_S = 366n * 86_400n
const CURVE = 1n, BID_ASK = 2n, LIMIT = 3n             // the vault's Strategy
const MAX_SHELLS = 4

const POOL_BY_ID = new Map(POOLS.map((p) => [p.poolId.toLowerCase(), p]))
const low = (a) => a.toLowerCase()
// a token's address as the list spells it (checksum), by its lower-case form
const TOKEN_BY_LOW = new Map(Object.keys(TOKENS).map((a) => [low(a), a]))
const addrWord = (a) => low(a).slice(2).padStart(64, '0')
const fail = (why) => { throw new Error(why) }

/** A whole number from `min` to `max`, given as a bigint, a safe integer or a string of decimal digits. */
export function uint(v, min, max, what) {
  let n
  if (typeof v === 'bigint') n = v
  else if (typeof v === 'number' && Number.isSafeInteger(v)) n = BigInt(v)
  else if (typeof v === 'string' && /^(0|[1-9][0-9]{0,77})$/.test(v)) n = BigInt(v)
  else fail(`${what}: not a whole number`)
  if (n < BigInt(min) || n > BigInt(max)) fail(`${what}: out of range`)
  return n
}
const flag = (v, what) => (typeof v === 'boolean' ? v : fail(`${what}: not true or false`))
const poolOf = (poolId) => (typeof poolId === 'string' && POOL_BY_ID.get(poolId.toLowerCase())) || fail('pool: not in the list')
const tx = (to, data) => ({ to, data, value: '0', chainId: CHAIN_ID })

/** approve(the vault, amount) on a token of the list. The amount is exactly what the action takes: never 0,
 *  never unlimited. */
export function approveTx(token, amount) {
  if (!isAddress(token) || !TOKEN_BY_LOW.has(low(token))) fail('token: not in the list')
  const n = uint(amount, 1, MAX_UINT - 1n, 'amount')
  return checked(tx(TOKEN_BY_LOW.get(low(token)), SELECTORS.approve + addrWord(DIAMOND) + word(n)))
}

function settings({ widthBps, delaySeconds, autoRebalance, autoCompound, deadline, stake }) {
  return {
    width: uint(widthBps, MIN_WIDTH_BPS, MAX_WIDTH_BPS, 'widthBps'), delay: uint(delaySeconds, 0, MAX_DELAY_S, 'delaySeconds'),
    reb: flag(autoRebalance, 'autoRebalance'), comp: flag(autoCompound, 'autoCompound'),
    deadline: uint(deadline, 1, MAX_DEADLINE, 'deadline'), stake: flag(stake, 'stake'),
  }
}
const tail = (s) => word(s.width) + word(s.delay) + word(s.reb ? 1 : 0) + word(s.comp ? 1 : 0) + word(s.deadline) + word(0) + word(s.stake ? 1 : 0)

/** A deposit of both tokens. The referral address is always zero. */
export function depositTx({ poolId, amount0, amount1, ...rest }) {
  const p = poolOf(poolId), s = settings(rest)
  const a0 = uint(amount0, 1, MAX_UINT, 'amount0'), a1 = uint(amount1, 1, MAX_UINT, 'amount1')
  return checked(tx(DIAMOND, SELECTORS.deposit + p.poolId.slice(2).toLowerCase() + word(a0) + word(a1) + tail(s)))
}

/** A deposit of one token of the pool. Auto-rebalance is always off, as on the site: the band is a range order,
 *  and a keeper that re-centred it would undo it. */
export function depositOneTx({ poolId, token, amount, ...rest }) {
  const p = poolOf(poolId), s = settings({ ...rest, autoRebalance: false })
  if (!isAddress(token) || (low(token) !== low(p.token0) && low(token) !== low(p.token1))) fail('token: not a token of the pool')
  const a = uint(amount, 1, MAX_UINT, 'amount')
  return checked(tx(DIAMOND, SELECTORS.depositOne + p.poolId.slice(2).toLowerCase() + addrWord(token) + word(a) + tail(s)))
}

/** withdraw(positionId, false): the plain exit, tokens to the position's owner, the emptied NFT burnt. */
export function withdrawTx(positionId) {
  return checked(tx(DIAMOND, SELECTORS.withdraw + word(uint(positionId, 1, MAX_UINT, 'positionId')) + word(0)))
}

/** depositGas(owner) on the gas bank with `wei` of ETH: the one transaction that carries a value. The ETH goes
 *  to the owner's own tank, from which the owner can withdraw it. */
export function topUpTx(owner, wei) {
  if (!isAddress(owner) || /^0x0{40}$/.test(owner)) fail('owner: not an address')
  const v = uint(wei, 1, MAX_TOP_UP_WEI, 'wei')
  return checked({ to: GAS_BANK, data: SELECTORS.topUp + addrWord(owner), value: v.toString(), chainId: CHAIN_ID })
}

/** increaseLiquidity(positionId, amount0, amount1, deadline): more funds into a position's band as it stands.
 *  One amount may be 0, never both. */
export function addFundsTx({ positionId, amount0, amount1, deadline }) {
  const id = uint(positionId, 1, MAX_UINT, 'positionId'), a0 = uint(amount0, 0, MAX_UINT, 'amount0'), a1 = uint(amount1, 0, MAX_UINT, 'amount1')
  if (a0 === 0n && a1 === 0n) fail('amounts: both 0')
  return checked(tx(DIAMOND, SELECTORS.addFunds + word(id) + word(a0) + word(a1) + word(uint(deadline, 1, MAX_DEADLINE, 'deadline'))))
}

/** withdrawGas(amount) on the gas bank: the caller's own tank, paid to the caller. It carries no ETH and names
 *  no recipient: the gas bank pays whoever sends it. */
export function tankWithdrawTx(wei) {
  return checked(tx(GAS_BANK, SELECTORS.tankWithdraw + word(uint(wei, 1, MAX_UINT, 'wei'))))
}

/** updateParameters(positionId, delay, width, autoRebalance, autoCompound): all four settings, written every
 *  time. On chain the delay comes BEFORE the width. */
export function updateParametersTx({ positionId, widthBps, delaySeconds, autoRebalance, autoCompound }) {
  const id = uint(positionId, 1, MAX_UINT, 'positionId')
  const width = uint(widthBps, MIN_WIDTH_BPS, MAX_WIDTH_BPS, 'widthBps'), delay = uint(delaySeconds, 0, MAX_DELAY_S, 'delaySeconds')
  return checked(tx(DIAMOND, SELECTORS.updateParams + word(id) + word(delay) + word(width) + word(flag(autoRebalance, 'autoRebalance') ? 1 : 0) + word(flag(autoCompound, 'autoCompound') ? 1 : 0)))
}

/** setStaking(positionId, stake): the position into its pool's gauge, or out of it. */
export function setStakingTx({ positionId, stake }) {
  return checked(tx(DIAMOND, SELECTORS.setStaking + word(uint(positionId, 1, MAX_UINT, 'positionId')) + word(flag(stake, 'stake') ? 1 : 0)))
}

/** harvest(positionId): the swap fees a position has earned, paid to its owner. */
export function harvestTx(positionId) {
  return checked(tx(DIAMOND, SELECTORS.harvest + word(uint(positionId, 1, MAX_UINT, 'positionId'))))
}

/** claimStakingRewards(positionId): the gauge's rewards a staked position has earned, paid to its owner. */
export function claimTx(positionId) {
  return checked(tx(DIAMOND, SELECTORS.claim + word(uint(positionId, 1, MAX_UINT, 'positionId'))))
}

/** setStop(positionId, tick, allowance): the price at which the keeper closes the position and sells. Which side
 *  of the band the tick may be on is the endpoint's rule (lib/stop_build.js): the vault takes either. */
export function setStopTx({ positionId, stopTick, slippageBps }) {
  if (!Number.isInteger(stopTick) || stopTick < MIN_TICK || stopTick > MAX_TICK) fail('stopTick: out of range')
  return checked(tx(DIAMOND, SELECTORS.setStop + word(uint(positionId, 1, MAX_UINT, 'positionId')) + word(BigInt.asUintN(256, BigInt(stopTick))) + word(uint(slippageBps, MIN_STOP_BPS, MAX_STOP_BPS, 'slippageBps'))))
}
/** setStop(positionId, 0, 0): the stop taken off. */
export function clearStopTx(positionId) {
  return checked(tx(DIAMOND, SELECTORS.setStop + word(uint(positionId, 1, MAX_UINT, 'positionId')) + word(0) + word(0)))
}

/** depositShape for a limit order: one token of the pool, on the side of the price that token belongs on (the
 *  vault's Sell for token0, Buy for token1). Never moved, never compounded, no referral address. A stop only on an
 *  order that holds the base token; `stopSlippageBps` 0 = none. */
export function limitOrderTx({ poolId, token, amount, widthSpacings, closeOnFill, expiry, deadline, stake, stopTick = 0, stopSlippageBps = 0 }) {
  const p = poolOf(poolId)
  if (!isAddress(token) || (low(token) !== low(p.token0) && low(token) !== low(p.token1))) fail('token: not a token of the pool')
  const sells0 = low(token) === low(p.token0), a = uint(amount, 1, MAX_UINT, 'amount')
  if (!Number.isInteger(stopTick)) fail('stopTick: out of range')
  return checked(tx(DIAMOND, SELECTORS.depositShape + p.poolId.slice(2).toLowerCase() + word(LIMIT) + word(sells0 ? a : 0n) + word(sells0 ? 0n : a)
    + word(uint(widthSpacings, 1, MAX_WIDTH_BPS, 'widthSpacings')) + word(0) + word(sells0 ? 1 : 0) + word(0) + word(0) + word(0) + word(flag(closeOnFill, 'closeOnFill') ? 1 : 0)
    + word(uint(expiry, 0, MAX_DEADLINE + MAX_EXPIRY_PAST_DEADLINE_S, 'expiry')) + word(uint(deadline, 1, MAX_DEADLINE, 'deadline')) + word(0)
    + word(flag(stake, 'stake') ? 1 : 0) + word(BigInt.asUintN(256, BigInt(stopTick))) + word(uint(stopSlippageBps, 0, MAX_STOP_BPS, 'stopSlippageBps'))))
}

/** depositShape for a curve (`shells` 1 to 4) or a bid-ask (`shells` 0): both tokens, always. Never compounded, no
 *  order's fields, no stop (the vault takes none on a shape), no referral address. */
export function shapeTx({ poolId, shape, amount0, amount1, widthSpacings, shells, delaySeconds, autoRebalance, deadline, stake }) {
  const p = poolOf(poolId), kind = shape === 'curve' ? CURVE : shape === 'bidAsk' ? BID_ASK : fail('shape: not a curve or a bid-ask')
  return checked(tx(DIAMOND, SELECTORS.depositShape + p.poolId.slice(2).toLowerCase() + word(kind) + word(uint(amount0, 1, MAX_UINT, 'amount0')) + word(uint(amount1, 1, MAX_UINT, 'amount1'))
    + word(uint(widthSpacings, 1, MAX_WIDTH_BPS, 'widthSpacings')) + word(uint(shells, 0, MAX_SHELLS, 'shells')) + word(0) + word(uint(delaySeconds, 0, MAX_DELAY_S, 'delaySeconds'))
    + word(flag(autoRebalance, 'autoRebalance') ? 1 : 0) + word(0) + word(0) + word(0) + word(uint(deadline, 1, MAX_DEADLINE, 'deadline')) + word(0) + word(flag(stake, 'stake') ? 1 : 0) + word(0) + word(0)))
}

// how the zap names a pool: its two tokens, the venue's kind, and the tick spacing (up.) or the fee (Uniswap V3)
const zapNames = (p) => ({ kind: BigInt(ZAP_ROUTERS[p.venue].kind), router: low(ZAP_ROUTERS[p.venue].router), by: BigInt(p.venue === 'uni' ? p.uniFee : p.tickSpacing) })
/** The approval before a sale: the ZAP as spender, of exactly the sale's amount. */
export function zapApproveTx(token, amount) {
  if (!isAddress(token) || !TOKEN_BY_LOW.has(low(token))) fail('token: not in the list')
  return checked(tx(TOKEN_BY_LOW.get(low(token)), SELECTORS.approve + addrWord(ZAP) + word(uint(amount, 1, MAX_UINT - 1n, 'amount'))))
}
/** The sale after a withdrawal: ALL of `amount` of one token of a listed pool for the other, in that pool, through the
 *  venue's one router. The minimum is the endpoint's (lib/zap_build.js): here it only has to be more than 0. */
export function zapTx({ poolId, token, amount, minOut, deadline }) {
  const p = poolOf(poolId), z = zapNames(p), a = uint(amount, 1, MAX_UINT - 1n, 'amount')
  if (!isAddress(token) || (low(token) !== low(p.token0) && low(token) !== low(p.token1))) fail('token: not a token of the pool')
  return checked(tx(ZAP, SELECTORS.zap + addrWord(token) + addrWord(low(token) === low(p.token0) ? p.token1 : p.token0) + word(a) + word(a) + word(z.kind) + addrWord(z.router) + word(z.by)
    + word(uint(minOut, 1, MAX_UINT, 'minOut')) + word(uint(deadline, 1, MAX_DEADLINE, 'deadline'))))
}

function checked(t) { shapeOf(t); return t }

/** Rule 1's table for a WHOLE response (Checker, 2026-12-13: one transaction cannot know what the action
 *  takes, so an approval of any amount passed shapeOf). A response is one action, with before it only the
 *  approvals that action needs: at most one a token, each on a token the action pulls and of EXACTLY the amount
 *  it pulls. A withdrawal comes alone. A top-up comes alone too, and only into the tank of `caller`, the address
 *  the response was built for. A withdrawal from the tank comes alone. Added funds name a position, not a pool:
 *  the endpoint says which pool of the list the position is in (`poolId`, read from the vault), and the approvals
 *  are held to that pool's two tokens. A change of settings, a change of staking, a harvest, a claim and a stop pull no token: each
 *  comes alone. A sale after a withdrawal is its own kind of answer: the endpoint passes `sale`, the pool, the token and
 *  the amount it read from the withdrawal, and the answer is ONE transaction, the approval to the zap of exactly that
 *  or the sale of exactly that. Without `sale` nothing that names the zap passes.
 *  Anything else THROWS. Returns the decoded transactions. */
export function responseShape(transactions, caller, poolId, sale) {
  if (!Array.isArray(transactions) || transactions.length < 1 || transactions.length > 3) fail('response: count')
  const shapes = transactions.map(shapeOf), action = shapes[shapes.length - 1], approvals = shapes.slice(0, -1)
  if (sale !== undefined) {
    if (shapes.length !== 1) fail('response: a sale or its approval comes alone')
    const p = POOL_BY_ID.get(String(sale?.poolId).toLowerCase()) ?? fail('response: a sale without its pool'), token = low(String(sale.token))
    if (token !== low(p.token0) && token !== low(p.token1)) fail('response: a sale of a token outside its pool')
    if (action.call === 'approve' ? action.spender !== ZAP : action.call !== 'zap' || action.poolId !== p.poolId) fail('response: neither this sale nor its approval')
    if (action.token !== token || action.amount !== sale.amount) fail('response: not exactly what the withdrawal paid')
    return shapes
  }
  if (shapes.some((s) => s.call === 'zap' || s.spender === ZAP)) fail('response: the zap outside a sale')
  if (action.call === 'topUp') {
    if (approvals.length) fail('response: a top-up comes alone')
    if (!isAddress(caller) || action.owner !== low(caller)) fail('response: a top-up into another address\'s tank')
    return shapes
  }
  if (action.call === 'tankWithdraw' && approvals.length) fail('response: a tank withdrawal comes alone')
  if (action.call === 'approve' || approvals.some((s) => s.call !== 'approve')) fail('response: one action, last')
  const p = action.call === 'addFunds' ? (typeof poolId === 'string' && POOL_BY_ID.get(poolId.toLowerCase())) || fail('response: added funds without the position\'s pool')
    : action.poolId ? POOL_BY_ID.get(action.poolId) : null
  const pulls = ['deposit', 'addFunds', 'curve', 'bidAsk'].includes(action.call) ? new Map([[low(p.token0), action.amount0], [low(p.token1), action.amount1]])
    : action.call === 'depositOne' || action.call === 'limitOrder' ? new Map([[action.token, action.amount]]) : new Map()
  const seen = new Set()
  for (const a of approvals) {
    if (seen.has(a.token)) fail('response: two approvals of one token')
    seen.add(a.token)
    if (pulls.get(a.token) !== a.amount) fail('response: an approval that is not exactly what the action takes')
  }
  return shapes
}

/** Rule 1's table. Decodes one transaction and says what it is, or THROWS. It trusts nothing about where the
 *  transaction came from: the target, the value, the selector, the length and every argument are read from
 *  the transaction itself. */
export function shapeOf(t) {
  if (!t || typeof t !== 'object' || Object.keys(t).sort().join() !== 'chainId,data,to,value') fail('shape: fields')
  if (t.chainId !== CHAIN_ID) fail('shape: chain')
  if (typeof t.value !== 'string' || !/^(0|[1-9][0-9]{0,17})$/.test(t.value)) fail('shape: value')
  // the target in the ONE spelling this API emits: the vault's, the gas bank's or a listed token's own checksum
  // form. All lower case, or any other mix of cases, is not ours.
  if (!isAddress(t.to) || (t.to !== DIAMOND && t.to !== GAS_BANK && t.to !== ZAP && !Object.hasOwn(TOKENS, t.to))) fail('shape: target')
  if (typeof t.data !== 'string' || !/^0x[0-9a-f]*$/.test(t.data) || (t.data.length - 10) % 64 !== 0 || t.data.length < 10) fail('shape: data')
  const sel = t.data.slice(0, 10), body = t.data.slice(10), n = body.length / 64
  const w = (i) => BigInt('0x' + body.slice(i * 64, i * 64 + 64))
  const hexw = (i) => body.slice(i * 64, i * 64 + 64)
  const addr = (i) => (w(i) >> 160n === 0n ? '0x' + hexw(i).slice(24) : fail('shape: address'))
  const bool = (i) => { const v = w(i); return v === 0n ? false : v === 1n ? true : fail('shape: flag') }

  if (sel === SELECTORS.topUp) {
    // the only call that carries ETH: to the gas bank, at most 0.05 ETH, into the tank of the address it names
    if (t.to !== GAS_BANK) fail('shape: target')
    const value = BigInt(t.value)
    if (value === 0n || value > MAX_TOP_UP_WEI) fail('shape: value')
    if (n !== 1) fail('shape: length')
    const owner = addr(0)
    if (/^0x0{40}$/.test(owner)) fail('shape: owner')
    return { call: 'topUp', owner, value }
  }
  if (t.value !== '0') fail('shape: value')
  if (sel === SELECTORS.tankWithdraw) {
    if (t.to !== GAS_BANK) fail('shape: target')
    if (n !== 1) fail('shape: length')
    if (w(0) === 0n) fail('shape: amount')
    return { call: 'tankWithdraw', amount: w(0) }
  }
  if (sel === SELECTORS.approve) {
    if (!Object.hasOwn(TOKENS, t.to)) fail('shape: approve on a token outside the list')
    if (n !== 2) fail('shape: length')
    const spender = addr(0) === low(DIAMOND) ? DIAMOND : addr(0) === low(ZAP) ? ZAP : fail('shape: spender')
    const amount = w(1)
    if (amount === 0n || amount === MAX_UINT) fail('shape: approval amount')
    return { call: 'approve', token: low(t.to), spender, amount }
  }
  if (sel === SELECTORS.zap) {
    if (t.to !== ZAP) fail('shape: target')
    if (n !== 9) fail('shape: length')
    const token = addr(0), into = addr(1), amount = w(2), router = addr(5)
    // the tokens, the kind, the router and the spacing or fee are together those of ONE pool of the list
    const p = POOLS.find((x) => { const z = zapNames(x); return ((low(x.token0) === token && low(x.token1) === into) || (low(x.token1) === token && low(x.token0) === into)) && z.kind === w(4) && z.router === router && z.by === w(6) }) ?? fail('shape: pool')
    if (amount === 0n || amount === MAX_UINT) fail('shape: amounts')
    if (w(3) !== amount) fail('shape: a sale of less than the whole')
    if (w(7) === 0n) fail('shape: no minimum')
    if (w(8) === 0n || w(8) > MAX_DEADLINE) fail('shape: deadline')
    return { call: 'zap', poolId: p.poolId, token, into, amount, minOut: w(7), deadline: w(8) }
  }
  if (t.to !== DIAMOND) fail('shape: target')
  const common = (i) => {
    const width = w(i), delay = w(i + 1)
    if (width < BigInt(MIN_WIDTH_BPS) || width > BigInt(MAX_WIDTH_BPS)) fail('shape: width')
    if (delay > BigInt(MAX_DELAY_S)) fail('shape: delay')
    const deadline = w(i + 4)
    if (deadline === 0n || deadline > MAX_DEADLINE) fail('shape: deadline')
    if (w(i + 5) !== 0n) fail('shape: referral address')
    return { widthBps: Number(width), delaySeconds: Number(delay), autoRebalance: bool(i + 2), autoCompound: bool(i + 3), deadline, stake: bool(i + 6) }
  }
  if (sel === SELECTORS.deposit) {
    if (n !== 10) fail('shape: length')
    const p = POOL_BY_ID.get('0x' + hexw(0)) ?? fail('shape: pool')
    const amount0 = w(1), amount1 = w(2)
    if (amount0 === 0n || amount1 === 0n) fail('shape: amounts')
    return { call: 'deposit', poolId: p.poolId, amount0, amount1, ...common(3) }
  }
  if (sel === SELECTORS.depositOne) {
    if (n !== 10) fail('shape: length')
    const p = POOL_BY_ID.get('0x' + hexw(0)) ?? fail('shape: pool')
    const token = addr(1), amount = w(2)
    if (token !== low(p.token0) && token !== low(p.token1)) fail('shape: token')
    if (amount === 0n) fail('shape: amounts')
    const c = common(3)
    if (c.autoRebalance) fail('shape: auto-rebalance on a one-token deposit')
    return { call: 'depositOne', poolId: p.poolId, token, amount, ...c }
  }
  if (sel === SELECTORS.addFunds) {
    if (n !== 4) fail('shape: length')
    if (w(0) === 0n) fail('shape: position')
    if (w(1) === 0n && w(2) === 0n) fail('shape: amounts')
    if (w(3) === 0n || w(3) > MAX_DEADLINE) fail('shape: deadline')
    return { call: 'addFunds', positionId: w(0), amount0: w(1), amount1: w(2), deadline: w(3) }
  }
  if (sel === SELECTORS.updateParams) {
    if (n !== 5) fail('shape: length')
    if (w(0) === 0n) fail('shape: position')
    if (w(1) > BigInt(MAX_DELAY_S)) fail('shape: delay')
    if (w(2) < BigInt(MIN_WIDTH_BPS) || w(2) > BigInt(MAX_WIDTH_BPS)) fail('shape: width')
    return { call: 'updateParams', positionId: w(0), delaySeconds: Number(w(1)), widthBps: Number(w(2)), autoRebalance: bool(3), autoCompound: bool(4) }
  }
  if (sel === SELECTORS.setStaking) {
    if (n !== 2) fail('shape: length')
    if (w(0) === 0n) fail('shape: position')
    return { call: 'setStaking', positionId: w(0), stake: bool(1) }
  }
  if (sel === SELECTORS.setStop) {
    if (n !== 3) fail('shape: length')
    if (w(0) === 0n) fail('shape: position')
    if (w(1) === 0n && w(2) === 0n) return { call: 'clearStop', positionId: w(0) }
    // an int24, sign-extended over the whole word, and a tick a pool can have
    const tick = BigInt.asIntN(256, w(1))
    if (tick < BigInt(MIN_TICK) || tick > BigInt(MAX_TICK)) fail('shape: tick')
    if (w(2) < BigInt(MIN_STOP_BPS) || w(2) > BigInt(MAX_STOP_BPS)) fail('shape: allowance')
    return { call: 'setStop', positionId: w(0), stopTick: Number(tick), slippageBps: Number(w(2)) }
  }
  if (sel === SELECTORS.depositShape) {
    if (n !== 17) fail('shape: length')
    const p = POOL_BY_ID.get('0x' + hexw(0)) ?? fail('shape: pool')
    if (w(1) === CURVE || w(1) === BID_ASK) {
      const curve = w(1) === CURVE, shells = w(5), deadline = w(12)
      if (w(2) === 0n || w(3) === 0n) fail('shape: amounts')
      if (curve ? shells < 1n || shells > BigInt(MAX_SHELLS) : shells !== 0n) fail('shape: shells')
      // the widest range under the vault's cap: a curve's last shell is the core doubled `shells` - 1 times
      if (w(4) === 0n || w(4) > BigInt(MAX_WIDTH_BPS) || (w(4) * BigInt(p.tickSpacing)) << (curve ? shells - 1n : 0n) > BigInt(MAX_WIDTH_BPS)) fail('shape: width')
      if (w(7) > BigInt(MAX_DELAY_S)) fail('shape: delay')
      if (w(6) !== 0n || w(10) !== 0n || w(11) !== 0n) fail('shape: an order\'s field on a shape')
      if (w(9) !== 0n) fail('shape: auto-compound on a shape')
      if (deadline === 0n || deadline > MAX_DEADLINE) fail('shape: deadline')
      if (w(13) !== 0n) fail('shape: referral address')
      if (w(15) !== 0n || w(16) !== 0n) fail('shape: a stop on a shape')
      return { call: curve ? 'curve' : 'bidAsk', poolId: p.poolId, amount0: w(2), amount1: w(3), widthSpacings: Number(w(4)), shells: Number(shells), delaySeconds: Number(w(7)), autoRebalance: bool(8), deadline, stake: bool(14) }
    }
    if (w(1) !== LIMIT) fail('shape: strategy')
    // the vault's side: 1 = Sell holds token0, 0 = Buy holds token1. Exactly that one amount.
    const sells0 = bool(6), amount = sells0 ? w(2) : w(3), token = low(sells0 ? p.token0 : p.token1)
    if (amount === 0n || (sells0 ? w(3) : w(2)) !== 0n) fail('shape: amounts')
    if (w(4) === 0n || w(4) * BigInt(p.tickSpacing) > BigInt(MAX_WIDTH_BPS)) fail('shape: width')
    if (w(5) !== 0n) fail('shape: shells')
    if (w(7) !== 0n) fail('shape: delay')
    if (bool(8)) fail('shape: auto-rebalance on an order')
    if (bool(9)) fail('shape: auto-compound on an order')
    const expiry = w(11), deadline = w(12)
    if (deadline === 0n || deadline > MAX_DEADLINE) fail('shape: deadline')
    if (expiry !== 0n && (expiry <= deadline || expiry > deadline + MAX_EXPIRY_PAST_DEADLINE_S)) fail('shape: expiry')
    if (w(13) !== 0n) fail('shape: referral address')
    let stop = null
    if (w(15) !== 0n || w(16) !== 0n) {
      const tick = BigInt.asIntN(256, w(15))
      if (tick < BigInt(MIN_TICK) || tick > BigInt(MAX_TICK)) fail('shape: tick')
      if (w(16) < BigInt(MIN_STOP_BPS) || w(16) > BigInt(MAX_STOP_BPS)) fail('shape: allowance')
      if (token !== low(roles(p).base)) fail('shape: a stop on an order that buys')
      stop = { tick: Number(tick), slippageBps: Number(w(16)) }
    }
    return { call: 'limitOrder', poolId: p.poolId, token, amount, widthSpacings: Number(w(4)), closeOnFill: bool(10), expiry, deadline, stake: bool(14), stop }
  }
  if (sel === SELECTORS.harvest || sel === SELECTORS.claim) {
    if (n !== 1) fail('shape: length')
    if (w(0) === 0n) fail('shape: position')
    return { call: sel === SELECTORS.harvest ? 'harvest' : 'claim', positionId: w(0) }
  }
  if (sel === SELECTORS.withdraw) {
    if (n !== 2) fail('shape: length')
    if (w(0) === 0n) fail('shape: position')
    if (w(1) !== 0n) fail('shape: returnNFT')
    return { call: 'withdraw', positionId: w(0), returnNFT: false }
  }
  fail('shape: call')
}
