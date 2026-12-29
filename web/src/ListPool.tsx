import { useEffect, useRef, useState } from 'react'
import { encodeAbiParameters, encodePacked, isAddress, keccak256, type Abi } from 'viem'
import './ibex.css'
import { Brand } from './ui'
import { FACTS, route, SHIPPED_LINK } from './chainfacts'
import { client, WETH } from './chain'
import { confirmedTxs, connect, errText, inRun, MOVED_STEP_LINE, WalletMoved, hasWallet, hasWalletConnect, isUserRejection, restore, sendTx, useAccount, useTabState, WATCH_BUTTON, WATCH_LINE } from './wallet'
import {
  communitySymbol, FACADE_KEY_ABI, fetchV4HookListingState, fetchV4ListingOpen, fetchV4ObservedListingState, V4_OBSERVED_ADAPTER, isCuratedToken, LISTING_ABI, PRICE_GAP_BLOCK_PCT, PRICE_REFERENCE_ABI, loadCommunityPools, V4_ADAPTER, V4_HOOK_ADAPTER, V4_POSM, VAULT2, VAULT_ABI, VAULT_POOLS, VENUE_ADAPTER, type V3Venue, type Venue,
} from './vaultdata'
import { feeGrowthSlots, feeRefusal, NO_FEE, NOT_PAID_YET, V4_DYNAMIC_FEE } from './listfee'

/** what the listing transaction used in the fork rehearsal of 2026-11-29 (8,704,807): growing the
 *  pool's observation ring to 360 slots is most of it */
const LISTING_GAS = 8_700_000n
const EXPLORER = FACTS.scan
const ZERO = '0x0000000000000000000000000000000000000000'

const POOL_KEY_ABI = [
  { name: 'token0', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { name: 'token1', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { name: 'fee', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint24' }] },
  { name: 'tickSpacing', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'int24' }] },
] as const
const ADAPTER_ABI = [
  { name: 'getPool', type: 'function', stateMutability: 'view',
    inputs: [{ type: 'address' }, { type: 'address' }, { type: 'uint24' }], outputs: [{ type: 'address' }] },
] as const
/** Uniswap V4: the PositionManager's record of a pool's key, and IBEX's adapter, where a pool is registered before it is listed */
const POOL_KEY_TUPLE = [
  { name: 'currency0', type: 'address' }, { name: 'currency1', type: 'address' }, { name: 'fee', type: 'uint24' },
  { name: 'tickSpacing', type: 'int24' }, { name: 'hooks', type: 'address' },
] as const
const V4_POSM_KEYS_ABI = [
  { name: 'poolKeys', type: 'function', stateMutability: 'view', inputs: [{ type: 'bytes25' }], outputs: POOL_KEY_TUPLE },
] as const
const V4_REGISTER_ABI = [
  { name: 'register', type: 'function', stateMutability: 'nonpayable', inputs: [{ name: 'key', type: 'tuple', components: POOL_KEY_TUPLE }],
    outputs: [{ type: 'uint24' }, { type: 'address' }] },
  { name: 'indexOf', type: 'function', stateMutability: 'view', inputs: [{ type: 'bytes32' }], outputs: [{ type: 'uint24' }] },
  { name: 'facades', type: 'function', stateMutability: 'view', inputs: [{ type: 'uint24' }], outputs: [{ type: 'address' }] },
  { name: 'poolManager', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { name: 'priceReference', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  ...['HookNotSupported', 'NativeCurrencyNotSupported', 'KeyNotSorted', 'FeeNotSupported', 'TokenNotPriced', 'PoolAlreadyRegistered', 'PoolNotInitialized',
    'NativeBelowWeth', 'BelongsToFirstAdapter', 'BothTokensPriced', 'NoTokenPriced']
    .map((name) => ({ type: 'error', name, inputs: [] } as const)),
] as unknown as Abi
/** the adapter's own limits (UniswapV4PositionAdapter): a fee of V4_DYNAMIC_FEE (listfee.ts) means "set by the hook", and no fee over 1% */
const V4_MAX_FEE = 10_000
/** the PoolManager's storage: a pool's state sits at keccak256(pool id, this slot), as the adapters read it (POOLS_SLOT) */
const V4_POOLS_SLOT = 6n
const EXTSLOAD_ABI = [
  { name: 'extsload', type: 'function', stateMutability: 'view', inputs: [{ type: 'bytes32' }], outputs: [{ type: 'bytes32' }] },
] as const
/** decided text (owner, 2026-12-06): a read that did not answer */
const UNREAD = 'Could not check this pool just now. Try again in a minute.'
/** the second adapter's own rule (UniswapV4HookAdapter.REFUSED_HOOK_BITS): a hook whose address carries any of these
 *  permissions (beforeRemoveLiquidity, afterRemoveLiquidity, and the two that change what an add or a removal pays)
 *  could act on a withdrawal, and is refused. The form says so before the wallet is asked. */
const REFUSED_HOOK_BITS = 0x303n
/** decided text (owner, 2026-12-02) */
const HOOK_REFUSED = 'This pool\u2019s hook can block or tax withdrawals. It cannot be listed.'
/** decided text (owner, 2026-12-05): a native-ETH pool whose other token's address sorts below WETH's */
const NATIVE_BELOW_WETH = 'This pool trades ETH against a token that IBEX cannot pair with WETH in the same order. It cannot be listed.'
const SYMBOL_ABI = [{ name: 'symbol', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] }] as const
/** listPool with the errors it can revert with, so a refusal reads as its name */
const LIST_ABI = [
  ...LISTING_ABI,
  ...['ListingNotOffered', 'PoolNotFound', 'PoolAlreadyListed', 'TokenRefused', 'WrongListingFee', 'ListingFeeNotPaid', 'ApprovalWithheld', 'PoolPaysNoFee', 'PoolHasPaidNothing', 'EnforcedPause', 'Paused']
    .map((name) => ({ type: 'error', name, inputs: [] } as const)),
] as unknown as Abi

const VENUE_NAME: Record<Venue, string> = { up: 'up.', uni: 'Uniswap V3', v4: 'Uniswap V4' }
/** the adapter a listing names: a V4 pool carries its own (one of IBEX's three V4 adapters); the other venues have one each */
const adapterOf = (f: { venue: Venue; v4?: { adapter: `0x${string}` } }): `0x${string}` => {
  const a = f.v4 ? f.v4.adapter : VENUE_ADAPTER[f.venue as V3Venue]
  // a pool is found only through its venue's adapter, so this cannot happen; it must never answer an address it does not have
  if (!a) throw new Error('this venue has no adapter on this chain')
  return a
}

/** A refusal in plain words. The names are ListingFacet's errors. */
function refusal(e: unknown, secondAdapter = false): string {
  const t = errText(e)
  if (/NativeBelowWeth/.test(t)) return NATIVE_BELOW_WETH
  if (/BelongsToFirstAdapter/.test(t)) return 'This pool belongs with the other Uniswap V4 listing. Paste its pool id again.'
  // the third adapter (observed pools): it takes a pool with exactly one token IBEX can price. wording approved by the owner 2026-12-07
  if (/BothTokensPriced/.test(t)) return 'IBEX has a price for both of these tokens, so this pool belongs with the other Uniswap V4 listing. Paste its pool id again.'
  if (/NoTokenPriced/.test(t)) return 'IBEX has no price for either of these tokens, so a Uniswap V4 pool of them cannot be listed.'
  // the second adapter refuses only a hook with a refused permission; the first refuses every hook
  if (/HookNotSupported/.test(t) && secondAdapter) return HOOK_REFUSED
  if (/ListingNotOffered/.test(t)) return 'Public listing is not open right now. Nothing was listed and no fee was taken.'
  if (/PoolAlreadyListed/.test(t)) return 'This pool is already listed, or was listed before and removed. A pool can be listed once.'
  if (/PoolNotFound/.test(t)) return 'The exchange has no pool for these tokens. Nothing was listed.'
  if (/HookNotSupported/.test(t)) return 'This pool has a hook. Only Uniswap V4 pools without a hook can be listed for now.'
  if (/NativeCurrencyNotSupported/.test(t)) return 'This pool trades ETH itself. Only pools of two tokens can be listed for now.'
  if (/FeeNotSupported/.test(t)) return 'This pool\u2019s fee is set by a hook or is over 1%. Such a pool cannot be listed.'
  if (/TokenNotPriced/.test(t)) return 'IBEX has no price for one of these tokens, so a Uniswap V4 pool of it cannot be listed yet.'
  if (/PoolAlreadyRegistered/.test(t)) return 'This pool was registered a moment ago. Paste its id again to go on.'
  if (/PoolNotInitialized/.test(t)) return 'Uniswap V4 has no pool with this key.'
  if (/TokenRefused/.test(t)) return 'One of the tokens is refused: it is not a token contract, or it is a contract the vault itself relies on.'
  if (/WrongListingFee/.test(t)) return 'The listing fee has changed. Reload the page and try again.'
  if (/ListingFeeNotPaid/.test(t)) return 'The fee could not be paid, so nothing was listed.'
  if (/ApprovalWithheld/.test(t)) return 'IBEX has blocked one of these tokens, so the public cannot list this pool.'
  // the vault's own refusal of a pool that pays its liquidity nothing (docs/design_no_fee_pools.md), in the page's words
  if (/PoolPaysNoFee/.test(t)) return NO_FEE
  if (/PoolHasPaidNothing/.test(t)) return NOT_PAID_YET
  if (/EnforcedPause|Paused/.test(t)) return 'The vault is paused. Listing is off until it is unpaused.'
  return t
}

interface Found {
  pool: `0x${string}`; venue: Venue; key: number
  /** an up. pool's own swap fee, in hundredths of a basis point (its key is the tick spacing, which says nothing of it) */
  upFee?: number
  /** Uniswap V4 only: the pool's key, its id, which of IBEX's three V4 adapters takes it, and whether it still has to be
   *  registered there (then `key` is 0 and `pool`, its facade, does not exist yet). `observed`: the third adapter's,
   *  a pool with only one token IBEX can price, held to its own recent price; `unpriced` names the other token */
  v4?: { key: readonly [`0x${string}`, `0x${string}`, number, number, `0x${string}`]; id: `0x${string}`; registered: boolean; adapter: `0x${string}`
         observed?: { unpriced: string } }
  token0: { addr: `0x${string}`; symbol: string }; token1: { addr: `0x${string}`; symbol: string }
}
type Look = { state: 'idle' } | { state: 'looking' } | { state: 'no'; why: string } | { state: 'found'; found: Found }

/** Look a pool address up on both venues: read its two tokens, its fee tier and its tick spacing,
 *  and ask each venue's adapter (as the vault will) whether that key gives this very pool. */
const NOT_A_POOL = 'This address is not a pool of the up. exchange or of Uniswap V3.'
async function lookUp(pool: `0x${string}`): Promise<Look> {
  try {
    if (VAULT_POOLS.some((p) => p.pool.toLowerCase() === pool.toLowerCase())) return { state: 'no', why: 'IBEX already lists this pool: it is in the table on the pools page.' }
    const p = { address: pool, abi: POOL_KEY_ABI } as const
    const [t0, t1, fee, spacing] = await client.multicall({
      contracts: [{ ...p, functionName: 'token0' }, { ...p, functionName: 'token1' }, { ...p, functionName: 'fee' }, { ...p, functionName: 'tickSpacing' }],
      allowFailure: true,
    })
    if (t0.status !== 'success' || t1.status !== 'success' || spacing.status !== 'success') {
      return { state: 'no', why: NOT_A_POOL }
    }
    const a = t0.result as `0x${string}`, b = t1.result as `0x${string}`
    // the vault names a pool by the venue's own key: the fee tier on Uniswap V3, the tick spacing on up.
    // each venue the page's chain has, with its own adapter: up. first, as ever
    const tries: { venue: V3Venue; key: number; adapter: `0x${string}` }[] = []
    if (VENUE_ADAPTER.up) tries.push({ venue: 'up', key: Number(spacing.result), adapter: VENUE_ADAPTER.up })
    if (fee.status === 'success') tries.push({ venue: 'uni', key: Number(fee.result), adapter: VENUE_ADAPTER.uni })
    const got = await client.multicall({
      contracts: tries.map((t) => ({ address: t.adapter, abi: ADAPTER_ABI, functionName: 'getPool', args: [a, b, t.key] } as const)),
      allowFailure: true,
    })
    const hit = tries.find((_, i) => got[i].status === 'success' && String(got[i].result).toLowerCase() === pool.toLowerCase())
    if (!hit) return { state: 'no', why: NOT_A_POOL }
    const [open, id] = await client.multicall({
      contracts: [
        { address: VAULT2, abi: LISTING_ABI, functionName: 'listingVenue', args: [hit.adapter] },
        { address: VAULT2, abi: LISTING_ABI, functionName: 'poolIdOf', args: [hit.adapter, pool] },
      ],
      allowFailure: false,
    })
    if (!open[0]) return { state: 'no', why: `Pools of ${VENUE_NAME[hit.venue]} cannot be listed by the public.` }
    const cfg = await client.readContract({ address: VAULT2, abi: VAULT_ABI, functionName: 'approvedPools', args: [id] })
    if (String(cfg[0]).toLowerCase() !== ZERO) return { state: 'no', why: 'This pool is already listed, or was listed before and removed. A pool can be listed once.' }
    // the pool's own fee (docs/design_no_fee_pools.md, rule 1): the tier on Uniswap V3, the fee module's answer on up.
    // A fee that did not answer is unread, never a pass.
    if (fee.status !== 'success') return { state: 'no', why: UNREAD }
    const noFee = feeRefusal({ fee: Number(fee.result) })
    if (noFee) return { state: 'no', why: noFee }
    const syms = await client.multicall({
      contracts: [a, b].map((t) => ({ address: t, abi: SYMBOL_ABI, functionName: 'symbol' } as const)),
      allowFailure: true,
    })
    const name = (t: `0x${string}`, i: number) => {
      const curated = VAULT_POOLS.flatMap((v) => [v.token0, v.token1]).find((k) => k.addr.toLowerCase() === t.toLowerCase())
      return curated?.symbol ?? communitySymbol(t, syms[i].status === 'success' ? syms[i].result : '').symbol
    }
    return { state: 'found', found: { pool, venue: hit.venue, key: hit.key, ...(hit.venue === 'up' ? { upFee: Number(fee.result) } : {}), token0: { addr: a, symbol: name(a, 0) }, token1: { addr: b, symbol: name(b, 1) } } }
  } catch {
    return { state: 'no', why: 'The chain did not answer. Try again in a moment.' }
  }
}

/** Look a Uniswap V4 pool id up: its key at the PositionManager, which of IBEX's two V4 adapters takes it, the
 *  adapter's refusals said in advance, and whether it is registered or listed already. A pool with no hook, no
 *  native ETH and a fixed fee is the first adapter's; any other the second's, once the vault says that venue is
 *  open (until then the form refuses it as it always has). */
async function lookUpV4(id: `0x${string}`): Promise<Look> {
  const notV4 = 'Only pools of the up. exchange and of Uniswap V3 can be listed.'
  try {
    if (!V4_ADAPTER || !V4_POSM) return { state: 'no', why: `This looks like a Uniswap V4 pool id. ${notV4}` }
    const [open1, state2, state3] = await Promise.all([
      client.readContract({ address: VAULT2, abi: LISTING_ABI, functionName: 'listingVenue', args: [V4_ADAPTER] }).then((v) => v[0] === true),
      fetchV4HookListingState(),
      fetchV4ObservedListingState(),
    ])
    const open2 = state2 === true, open3 = state3 === true
    if (!open1 && !open2 && !open3) return { state: 'no', why: `This looks like a Uniswap V4 pool id. ${notV4}` }
    if (VAULT_POOLS.some((p) => p.v4Id?.toLowerCase() === id.toLowerCase())) return { state: 'no', why: 'IBEX already lists this pool: it is in the table on the pools page.' }
    const key = await client.readContract({ address: V4_POSM, abi: V4_POSM_KEYS_ABI, functionName: 'poolKeys', args: [id.slice(0, 52) as `0x${string}`] })
    const [c0, c1, fee, spacing, hooks] = key
    // the PositionManager keeps a key under the first 25 bytes of its id: the whole id must be this key's
    if (Number(spacing) === 0 || keccak256(encodeAbiParameters([{ type: 'tuple', components: POOL_KEY_TUPLE }], [{ currency0: c0, currency1: c1, fee, tickSpacing: spacing, hooks }])).toLowerCase() !== id.toLowerCase()) {
      return { state: 'no', why: 'Uniswap V4\u2019s position manager does not know this pool id. It learns a pool when liquidity is first added through it.' }
    }
    const native = c0.toLowerCase() === ZERO
    const hooked = hooks.toLowerCase() !== ZERO
    const dynamic = fee === V4_DYNAMIC_FEE
    const second = hooked || native || dynamic
    // the vault holds WETH for native ETH: the pool's first token is WETH to IBEX
    const tok0 = native ? WETH : c0
    // how many of the two tokens IBEX can price (the first adapter's price reference, which every V4 adapter shares;
    // the chosen adapter's own answer is read again below): one goes to the third adapter, two to the first two
    const ref1 = await client.readContract({ address: V4_ADAPTER, abi: V4_REGISTER_ABI, functionName: 'priceReference' }) as `0x${string}`
    const [q0, q1] = await client.multicall({
      contracts: [tok0, c1].map((t) => ({ address: ref1, abi: PRICE_REFERENCE_ABI, functionName: 'priced', args: [t] } as const)),
      allowFailure: false,
    })
    const onePriced = (q0 === true) !== (q1 === true)
    let adapter: `0x${string}`
    if (onePriced && V4_OBSERVED_ADAPTER && state3 !== false) {
      // the third adapter: the second adapter's rules (UniswapV4ObservedAdapter.register), read before any transaction
      // decided text (owner, 2026-12-06), as for the second venue
      if (state3 === null) return { state: 'no', why: 'Could not check this pool just now. Try again in a minute.' }
      if (BigInt(hooks) & REFUSED_HOOK_BITS) return { state: 'no', why: HOOK_REFUSED }
      if (native && BigInt(WETH) >= BigInt(c1)) return { state: 'no', why: NATIVE_BELOW_WETH }
      if (!dynamic && fee > V4_MAX_FEE) return { state: 'no', why: 'This pool\u2019s fee is over 1%. Such a pool cannot be listed.' }
      adapter = V4_OBSERVED_ADAPTER
    } else if (!second) {
      if (!open1) return { state: 'no', why: `This looks like a Uniswap V4 pool id. ${notV4}` }
      // a fixed fee here (a fee the hook sets goes to the second adapter): it can only be over 1%
      if (fee > V4_MAX_FEE) return { state: 'no', why: 'This pool\u2019s fee is over 1%. Such a pool cannot be listed.' }
      adapter = V4_ADAPTER
    } else if (state2 === null && V4_HOOK_ADAPTER) {
      // neither read of the second venue answered: say so, not that it is closed (V4 stack audit, 2026-12-06)
      // decided text (owner, 2026-12-06)
      return { state: 'no', why: 'Could not check this pool just now. Try again in a minute.' }
    } else if (!open2 || !V4_HOOK_ADAPTER) {
      // the second venue closed: what the form has always said
      if (hooked) return { state: 'no', why: 'This pool has a hook. Only Uniswap V4 pools without a hook can be listed for now.' }
      if (native) return { state: 'no', why: 'This pool trades ETH itself. Only pools of two tokens can be listed for now.' }
      return { state: 'no', why: 'This pool\u2019s fee is set by a hook or is over 1%. Such a pool cannot be listed.' }
    } else {
      // the second adapter's rules, read here before any transaction (UniswapV4HookAdapter.register)
      if (BigInt(hooks) & REFUSED_HOOK_BITS) return { state: 'no', why: HOOK_REFUSED }
      if (native && BigInt(WETH) >= BigInt(c1)) return { state: 'no', why: NATIVE_BELOW_WETH }
      if (!dynamic && fee > V4_MAX_FEE) return { state: 'no', why: 'This pool\u2019s fee is over 1%. Such a pool cannot be listed.' }
      adapter = V4_HOOK_ADAPTER
    }
    // the fee rules (docs/design_no_fee_pools.md, Layer A): a fixed fee of 0 pays liquidity nothing, and a pool with a
    // hook must have paid its liquidity once. The counters are read from the PoolManager itself, because a pool not yet
    // registered has no facade. A read that fails ends in the catch below ("The chain did not answer"), never in a pass.
    let growth: readonly [bigint, bigint] | undefined
    if (hooked) {
      const pm = await client.readContract({ address: adapter, abi: V4_REGISTER_ABI, functionName: 'poolManager' }) as `0x${string}`
      const slots = feeGrowthSlots(BigInt(keccak256(encodePacked(['bytes32', 'uint256'], [id, V4_POOLS_SLOT]))))
      const [g0, g1] = await client.multicall({
        contracts: slots.map((s) => ({ address: pm, abi: EXTSLOAD_ABI, functionName: 'extsload', args: [s] } as const)),
        allowFailure: false,
      })
      growth = [BigInt(g0), BigInt(g1)]
    }
    const noFee = feeRefusal({ fee, v4: true, hooked, growth })
    if (noFee) return { state: 'no', why: noFee }
    const ref = await client.readContract({ address: adapter, abi: V4_REGISTER_ABI, functionName: 'priceReference' }) as `0x${string}`
    const [p0, p1, index, syms0, syms1] = await client.multicall({
      contracts: [
        { address: ref, abi: PRICE_REFERENCE_ABI, functionName: 'priced', args: [tok0] },
        { address: ref, abi: PRICE_REFERENCE_ABI, functionName: 'priced', args: [c1] },
        { address: adapter, abi: V4_REGISTER_ABI, functionName: 'indexOf', args: [id] },
        { address: tok0, abi: SYMBOL_ABI, functionName: 'symbol' },
        { address: c1, abi: SYMBOL_ABI, functionName: 'symbol' },
      ],
      allowFailure: true,
    })
    if (p0.status !== 'success' || p1.status !== 'success' || index.status !== 'success') return { state: 'no', why: 'The chain did not answer. Try again in a moment.' }
    const name = (t: `0x${string}`, sym: { status: string; result?: unknown }) => {
      const curated = VAULT_POOLS.flatMap((v) => [v.token0, v.token1]).find((k) => k.addr.toLowerCase() === t.toLowerCase())
      return curated?.symbol ?? communitySymbol(t, sym.status === 'success' ? sym.result : '').symbol
    }
    const t0 = { addr: tok0, symbol: name(tok0, syms0) }, t1 = { addr: c1, symbol: name(c1, syms1) }
    const unpriced = [[t0, p0.result] as const, [t1, p1.result] as const].filter(([, ok]) => ok !== true).map(([t]) => t.symbol)
    const observed = adapter === V4_OBSERVED_ADAPTER
    // the third adapter takes exactly one priced token; its own reference must agree with the routing read above
    if (observed && unpriced.length !== 1) return { state: 'no', why: 'Could not check this pool just now. Try again in a minute.' }
    if (!observed && unpriced.length) return { state: 'no', why: `IBEX has no price for ${unpriced.join(' or ')} in the pools it lists, so a Uniswap V4 pool of it cannot be listed yet.` }
    const idx = Number(index.result)
    let facade: `0x${string}` = ZERO
    if (idx !== 0) {
      facade = await client.readContract({ address: adapter, abi: V4_REGISTER_ABI, functionName: 'facades', args: [idx] }) as `0x${string}`
      // what the facade says of itself must be this pool: the listing names it by the adapter's index alone
      const said = await client.readContract({ address: facade, abi: FACADE_KEY_ABI, functionName: 'poolId' })
      if (said.toLowerCase() !== id.toLowerCase()) return { state: 'no', why: 'The chain did not answer. Try again in a moment.' }
      const vid = await client.readContract({ address: VAULT2, abi: LISTING_ABI, functionName: 'poolIdOf', args: [adapter, facade] })
      const cfg = await client.readContract({ address: VAULT2, abi: VAULT_ABI, functionName: 'approvedPools', args: [vid] })
      if (String(cfg[0]).toLowerCase() !== ZERO) return { state: 'no', why: 'This pool is already listed, or was listed before and removed. A pool can be listed once.' }
    }
    return { state: 'found', found: { pool: facade, venue: 'v4', key: idx, token0: t0, token1: t1,
      v4: { key: [c0, c1, fee, spacing, hooks], id, registered: idx !== 0, adapter, ...(observed ? { observed: { unpriced: unpriced[0] } } : {}) } } }
  } catch {
    return { state: 'no', why: 'The chain did not answer. Try again in a moment.' }
  }
}
const isPoolId = (s: string) => /^0x[0-9a-fA-F]{64}$/.test(s)

const fmtEth = (wei: bigint) => {
  const v = Number(wei) / 1e18
  return v >= 0.001 ? v.toFixed(4).replace(/0+$/, '').replace(/\.$/, '') : v.toPrecision(2)
}

/** "List a pool": anyone lists a pool of the up. exchange or Uniswap V3 through ListingFacet.listPool.
 *  The page offers nothing while the vault says listing is closed. */
export default function ListPool({ onHome, onBoard, onOpen, prefill, stray }: { onHome: () => void; onBoard: () => void; onOpen: (poolId: string) => void; prefill?: string | null; stray?: boolean }) {
  const account = useAccount()
  const tabState = useTabState()
  const [terms, setTerms] = useState<{ open: boolean; fee: bigint; gasPrice: bigint | null } | null | 'failed'>(null)
  // '#/list/<address>' (from Top fee pools): the address typed in once, as if pasted. It ticks nothing, and the
  // address bar goes back to '#/list' so a reload does not type it again (design_hunt.md 3.3)
  // lower case: a hand-made link with a wrong mixed-case checksum would fail the strict address check (Checker's nit)
  // the router reads the address bar and hands the pool's address over (`prefill`): the first one is typed at
  // mount, a later one by the effect below
  const [pre] = useState(() => prefill?.toLowerCase() ?? null)
  const [addr, setAddr] = useState(pre ?? '')
  const [look, setLook] = useState<Look>(pre ? { state: 'looking' } : { state: 'idle' })
  const [ack, setAck] = useState(false)
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [done, setDone] = useState<string | null>(null)
  // a transaction the wallet said it sent, and the chain has not shown a minute later
  const [slow, setSlow] = useState(false)
  // the page names Uniswap V4 only once the vault lets the public list its pools
  const [v4Open, setV4Open] = useState(false)
  useEffect(() => { let live = true; fetchV4ListingOpen().then((y) => { if (live) setV4Open(y) }); return () => { live = false } }, [])
  // the line on pools priced by their own trading shows only once that venue is open (read, never assumed)
  const [observedOpen, setObservedOpen] = useState(false)
  useEffect(() => { let live = true; fetchV4ObservedListingState().then((y) => { if (live) setObservedOpen(y === true) }); return () => { live = false } }, [])

  useEffect(() => { restore() }, [])
  useEffect(() => {
    let live = true
    ;(async () => {
      try {
        const [open, fee] = await client.multicall({
          contracts: [
            { address: VAULT2, abi: LISTING_ABI, functionName: 'listingOpen' },
            { address: VAULT2, abi: LISTING_ABI, functionName: 'listingFee' },
          ],
          allowFailure: false,
        })
        const gasPrice = await client.getGasPrice().catch(() => null)
        // what THIS wallet must send, where the vault answers that; the general fee otherwise
        const mine = account
          ? await client.readContract({ address: VAULT2, abi: LISTING_ABI, functionName: 'listingFeeFor', args: [account] }).catch(() => fee)
          : fee
        if (live) setTerms({ open, fee: mine, gasPrice })
      } catch { if (live) setTerms('failed') }
    })()
    return () => { live = false }
  }, [account])
  // a pasted address is looked up at once; the answer of an address since replaced is dropped.
  // `again`: pasting the SAME value looks it up afresh (the form asks for that when a registration
  // has not shown yet; without it the field did not change and nothing happened - Auditor, 2026-12-03)
  const [again, setAgain] = useState(0)
  // Every state change a keystroke causes is made in the input's own handlers, in one render with the new
  // address, and the effect below only starts the lookup. It used to reset the form from the effect, a second
  // update nested in each keystroke's commit: 50 keystrokes with no pause between them (an automated typist; a
  // person is slower) reached React's limit of nested updates, and the 51st character of a V4 pool id was lost
  // (Verify at 982148c and 8d0087f; reproduced in Chrome on a dev build)
  const valid = (a: string) => isAddress(a) || isPoolId(a)
  const reset = (a: string) => {
    setAck(false); setErr('')
    setLook((l) => (valid(a) ? { state: 'looking' } : l.state === 'idle' ? l : { state: 'idle' }))
  }
  // Every list link that arrives leaves the address bar, the way a used deposit link leaves (Ibex.tsx): this
  // page's entry in the history is replaced, the page stays. A link that arrives while the page is open (a second
  // one pasted into the address bar, or Forward) is typed like a paste, so the form never shows one pool under an
  // address bar that names another (Checker at 5ddc1ae), and it brings the form back after a finished listing
  // (Checker at 69dfc25). The one case in which a link is NOT typed: while a transaction is being sent the field
  // is locked and the link changes nothing. `stray`: an address under '#/list/' that is no pool address; it is
  // not typed and leaves the address bar too (Verify at 69dfc25)
  const [linked, setLinked] = useState(pre ? 1 : 0)
  useEffect(() => {
    const p = prefill?.toLowerCase() ?? null
    if (!p && !stray) return
    if (p && !busy && p !== addr) { setAddr(p); reset(p); setDone(null); setLinked((n) => n + 1) }
    location.replace(location.pathname + location.search + route('/list'))
    // only a new link runs this: `busy` and `addr` are read as they are when it arrives
  }, [prefill, stray])   // eslint-disable-line react-hooks/exhaustive-deps
  // the field a link typed into is brought into view: on a phone it sits below the first screen (Verify at 69dfc25).
  // Again once the terms have loaded, since the form is drawn only then
  const field = useRef<HTMLInputElement>(null)
  const formShown = terms !== null && terms !== 'failed' && terms.open && !done
  useEffect(() => { if (linked > 0 && formShown) field.current?.scrollIntoView({ block: 'center' }) }, [linked, formShown])
  useEffect(() => {
    if (!valid(addr)) return
    let live = true
    ;(isPoolId(addr) ? lookUpV4(addr as `0x${string}`) : lookUp(addr as `0x${string}`)).then((l) => { if (live) setLook(l) })
    return () => { live = false }
  }, [addr, again])

  const found = look.state === 'found' ? look.found : null
  // one run for the wallet module: registering and listing are two transactions of one press
  const list = () => inRun(listOnce)
  const listOnce = async () => {
    if (!found || terms === null || terms === 'failed' || !terms.open) return
    setErr('')
    let timer: ReturnType<typeof setTimeout> | undefined
    const sent = (text: string) => () => { setBusy(text); setSlow(false); clearTimeout(timer); timer = setTimeout(() => setSlow(true), 60_000) }
    const landed = () => { clearTimeout(timer); setSlow(false) }
    const before = confirmedTxs()
    try {
      let key = found.key, pool = found.pool, twoSteps = false
      if (found.v4 && !found.v4.registered) {
        // a V4 pool is first registered with IBEX's adapter (which makes its facade), then listed by the index it was given
        const [c0, c1, fee, tickSpacing, hooks] = found.v4.key
        twoSteps = true
        setBusy('Step 1 of 2: confirm the registration in your wallet')
        await sendTx({
          address: found.v4.adapter, abi: V4_REGISTER_ABI, functionName: 'register',
          args: [{ currency0: c0, currency1: c1, fee, tickSpacing, hooks }],
        }, { onSent: sent('Step 1 of 2: waiting for the chain') })
        landed()
        // the endpoint that answers this read may be a block behind the one that confirmed the registration: ask a few times
        for (let i = 0; i < 5; i++) {
          key = Number(await client.readContract({ address: found.v4.adapter, abi: V4_REGISTER_ABI, functionName: 'indexOf', args: [found.v4.id] }))
          if (key !== 0) break
          await new Promise((r) => setTimeout(r, 2000))
        }
        if (key === 0) throw new Error('The registration did not show on the chain yet. Paste the pool id again in a moment to go on.')
        pool = await client.readContract({ address: found.v4.adapter, abi: V4_REGISTER_ABI, functionName: 'facades', args: [key] }) as `0x${string}`
        // from here the pool is registered: a second try must go straight to the listing
        setLook({ state: 'found', found: { ...found, key, pool, v4: { ...found.v4, registered: true } } })
      }
      setBusy(twoSteps ? 'Step 2 of 2: confirm the listing in your wallet' : 'Confirm in your wallet')
      await sendTx({
        address: VAULT2, abi: LIST_ABI, functionName: 'listPool',
        args: [adapterOf(found), found.token0.addr, found.token1.addr, key], value: terms.fee,
      }, { onSent: sent('Listing: waiting for the chain') })
      landed()
      const id = await client.readContract({ address: VAULT2, abi: LISTING_ABI, functionName: 'poolIdOf', args: [adapterOf(found), pool] })
      await loadCommunityPools(true)
      setDone(id)
    } catch (e) {
      // the wallet was taken to another tab between the registration and the listing
      if (e instanceof WalletMoved && confirmedTxs() > before) setErr(MOVED_STEP_LINE)
      else if (!isUserRejection(e)) setErr(refusal(e, !!found.v4 && (found.v4.adapter === V4_HOOK_ADAPTER || found.v4.adapter === V4_OBSERVED_ADAPTER)))
    } finally { landed(); setBusy('') }
  }
  const doConnect = async (kind: 'injected' | 'walletconnect') => {
    setErr('')
    try { await connect(kind) } catch (e) { if (!isUserRejection(e)) setErr(errText(e)) }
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
        <h1>List a pool</h1>
        {/* said only while the vault says listing is open: closed, it would read as an offer */}
        {terms !== null && terms !== 'failed' && terms.open && (
          <p className="dim">
            Anyone can list a pool of the up. exchange{v4Open ? ', of Uniswap V3 or of Uniswap V4' : ' or of Uniswap V3'}. It appears under Community pools at once and
            anyone can deposit into it. IBEX does not review it.
          </p>
        )}
      </header>

      {terms === null ? <p className="dim listnote">Loading…</p>
        : terms === 'failed' ? <p className="warn listnote">The chain did not answer, so this page cannot say whether listing is open. Reload to try again.</p>
        : !terms.open ? <p className="listnote">Public listing is not open at the moment. <a href={route('/suggest')}>Suggest a pool to IBEX</a> instead.</p>
        : done ? (
          <p className="ok suggestdone">
            Listed. The pool is under Community pools now.{' '}
            <button className="linkbtn" onClick={() => onOpen(done)}>Open the pool</button>
          </p>
        ) : (
          <div className="suggest">
            <ul className="listterms">
              <li><b>Fee: {fmtEth(terms.fee)} ETH</b>, paid to IBEX&apos;s treasury when the pool is listed. It is not refunded.</li>
              <li>
                <b>Gas: about {(Number(LISTING_GAS) / 1e6).toFixed(1)} million</b>
                {terms.gasPrice != null && <>, roughly {fmtEth(terms.gasPrice * LISTING_GAS)} ETH at the current gas price</>}.
                Most of it enlarges the pool&apos;s price history, which the vault needs to price deposits.
                {v4Open && <> A Uniswap V4 pool costs less: about 2 million over its two transactions, most of it for the contract through which IBEX reads the pool&apos;s price.</>}
              </li>
              <li>A pool can be listed once. IBEX can remove a listed pool; a position in a removed pool can still be withdrawn.</li>
              {observedOpen && <li>A Uniswap V4 pool where IBEX can price only one token can be listed too: it is priced by its own trading, a position there is capped at 500 dollars when money goes in, and its depositors pay for the price reads.</li>}
              {/* decided text (owner, 2026-12-06): on V4 the facade's price is the pool's spot held to the curated pools, so a V4 pool takes deposits once listed (V4 stack audit, 2026-12-06) */}
              <li>A new up. or Uniswap V3 pool takes deposits once it is five minutes old.</li>
              <li>Tokens with a tax on buys work. A token that taxes every transfer, or transfers between wallets, does not: deposits into its pool fail.</li>
              <li>A token that refuses to be transferred can lock depositors&apos; funds in its pool. IBEX can remove such a pool but cannot recover what is locked.</li>
              <li>The site takes no deposit into a pool whose price is {PRICE_GAP_BLOCK_PCT}% or more away from the market price of its tokens, where it has one to compare with.</li>
              <li>In a small pool one trader can move the price and hold it there. Depositors with automatic rebalancing can lose money that way; the fewer depositors a pool has, the cheaper it is to do.</li>
              <li>On the up. exchange, a pool with a live gauge earns UP emissions from the start.</li>
            </ul>
            <label>
              <span>{v4Open ? 'Pool contract address, or the pool id for Uniswap V4' : 'Pool contract address'}</span>
              <input ref={field} className="addr" value={addr} onChange={(e) => { const a = e.target.value.trim(); if (a === addr) return; setAddr(a); reset(a) }}
                onPaste={() => { reset(addr); setAgain((n) => n + 1) }}
                placeholder="0x…" spellCheck={false} autoComplete="off" disabled={!!busy} />
              {addr && !isAddress(addr) && !isPoolId(addr) && <small className="warn">{v4Open ? 'This is not a valid address or pool id.' : 'This is not a valid address.'}</small>}
              {look.state === 'looking' && <small className="dim">looking the pool up…</small>}
              {/* once the public can list Uniswap V4 pools, an address that is no pool gets the hint that a V4 pool is named by its id */}
              {look.state === 'no' && <small className="warn">{look.why}{v4Open && look.why === NOT_A_POOL && ' For a Uniswap V4 pool, paste its pool id.'}</small>}
            </label>
            {found && (
              <div className="listfound">
                <p><b>{found.token0.symbol} / {found.token1.symbol}</b> on {VENUE_NAME[found.venue]}
                  {found.v4 ? (found.v4.key[2] === V4_DYNAMIC_FEE ? ' · fee set by the hook' : ` · fee ${found.v4.key[2] / 10000}%`) : found.venue === 'uni' ? ` · fee ${found.key / 10000}%` : ` · tick spacing ${found.key}${found.upFee != null ? ` · fee ${found.upFee / 10000}%` : ''}`}</p>
                {/* decided text (owner, 2026-12-05; design 14.5): what the form says before a listing on the second adapter */}
                {found.v4 && found.v4.key[0].toLowerCase() === ZERO && (
                  <p className="dim">This pool trades ETH itself. IBEX holds that side as WETH: deposits into the pool and withdrawals from it are in WETH.</p>
                )}
                {found.v4 && found.v4.key[4].toLowerCase() !== ZERO && (
                  <p className="warn">
                    This pool has a hook (<a href={`${EXPLORER}/address/${found.v4.key[4]}`} target="_blank" rel="noreferrer">{found.v4.key[4]}</a>):
                    a contract somebody else wrote that runs on every trade and every deposit in the pool. Nobody at IBEX has
                    read it. It cannot act on withdrawals, but it can refuse deposits and rebalances and it can take the
                    swap fees. It can also make each rebalance use much more gas, paid from the depositor&apos;s gas
                    tank. Depositors see the same notice on the pool&apos;s page.
                  </p>
                )}
                {/* the third adapter (design_v4_price_observer.md). wording approved by the owner 2026-12-07 */}
                {found.v4?.observed && (
                  <p className="warn">
                    IBEX has no price for {found.v4.observed.unpriced} from the pools it chose itself, so this pool would be priced by its
                    own trading: the vault holds it to its own price over the last 15 minutes, read by IBEX a few times a minute
                    while the pool is in use.
                    A position there may be worth at most 500 dollars when money goes in, and the pool takes plain bands only.
                    IBEX reads the pool&apos;s price in its first day after listing. After that it is read while a position there
                    pays for its reads; a pool with none is read for half an hour after anyone asks on its page, enough for a
                    first deposit. The depositors pay for the reads from the first day
                    (the deposit form shows the cost). Without reads the pool takes no deposit. A pool too thin to be read never
                    gets a price.
                  </p>
                )}
                {found.v4 && !found.v4.registered && (
                  <p className="dim">Two transactions: the first registers the pool with IBEX (gas only), the second lists it and pays the fee.</p>
                )}
                {[found.token0, found.token1].map((t) => (
                  <p key={t.addr} className="listtok">
                    {t.symbol}{isCuratedToken(t.addr) ? '' : ': the name the token gives itself. Nobody checked it.'}{' '}
                    <a href={`${EXPLORER}/token/${t.addr}`} target="_blank" rel="noreferrer">{t.addr}</a>
                  </p>
                ))}
                <label className="checkline">
                  <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
                  {/* the amount is named here too (the owner's approved wording, 2026-12-25): a list link opens the page at
                      this field, with the fee's own line above the screen (Verify at ce9c12d) */}
                  {' '}These are the tokens I mean to list, and I understand the {terms.fee > 0n ? `${fmtEth(terms.fee)} ETH ` : ''}fee is not refunded
                </label>
              </div>
            )}
            {tabState.note && <div className="hint">{tabState.note}</div>}
            {tabState.watch && !account && (
              <div className="hint">{WATCH_LINE}{' '}
                <button className="linkbtn" onClick={() => doConnect('walletconnect')}>{WATCH_BUTTON}</button></div>
            )}
            {!account ? (
              <div className="listconnect">
                {hasWallet() && <button className="act primaryact" onClick={() => doConnect('injected')}>Connect</button>}
                {hasWalletConnect() && <button className="act" onClick={() => doConnect('walletconnect')}>WalletConnect</button>}
              </div>
            ) : (
              <button className="act primaryact" disabled={!found || !ack || !!busy} onClick={list}>
                {busy || `${found?.v4 && !found.v4.registered ? 'Register and list' : 'List'} this pool for ${fmtEth(terms.fee)} ETH`}
              </button>
            )}
            {slow && <p className="warn">Nothing on the chain after a minute. Look at the transaction in your wallet: if it shows as failed or dropped, reload this page and send it again.</p>}
            {err && <p className="err">{err}</p>}
            <p className="dim listnote">A pool that cannot be listed here? <a href={route('/suggest')}>Suggest it to IBEX</a>.</p>
          </div>
        )}
    </div>
  )
}
