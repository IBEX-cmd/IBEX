// IBEX product layer — vault-side config, ABIs and read helpers.
// The ops dashboard (App.tsx) reads engine data; this reads the product:
// user positions inside the vault, their gas tank, and pool metadata.
import { client, logClient, POOL_ABI, priceLogClient, UNI_NFPM, UNI_POOL_ABI, UP_NFPM, UP_TOKEN, WETH, USDG } from './chain'
import { IS_TESTNET, NET, TESTNET_POOL } from './net'
import type { OpenFigures } from './positions'
import { replayBands, replayTf, type ReplayBand, type Tf } from './replay'

import { createPublicClient, fallback, http } from 'viem'
import { ContractFunctionExecutionError, ContractFunctionRevertedError, decodeFunctionResult, encodeAbiParameters, encodeFunctionData, keccak256, toBytes, type Abi } from 'viem'

/** poolId = keccak256 of the registration preimage used at addPoolDirect
 *  ("up:<T0>/<T1>:ts<N>" / "uni:<T0>/<T1>:f<fee>"; the two originals predate
 *  the suffix convention). Derived at module load so a pool entry cannot
 *  carry a mistyped hash — the class of error that shipped six checksum bugs
 *  on 2026-08-31. A wrong PREIMAGE still fails loudly: the vault lookup
 *  misses and the pool renders inactive, instead of a silent wrong-id read. */
const pid = (preimage: string) => keccak256(toBytes(preimage))

/** IBEX V2 (the diamond) and its gas bank: the only vault since V1 was closed out
 *  (paused, swept, keeper revoked 2026-11-25). Built in for mainnet (net.ts). */
export const VAULT2: `0x${string}` = NET.vault2
export const GAS_BANK2: `0x${string}` = NET.gasBank2
export const VAULT2_DEPLOY_BLOCK: bigint = NET.vault2DeployBlock

export const VAULT_ABI = [
  { name: 'positions', type: 'function', stateMutability: 'view', inputs: [{ type: 'uint256' }],
    outputs: [
      { name: 'tokenId', type: 'uint256' }, { name: 'poolId', type: 'bytes32' },
      { name: 'owner', type: 'address' }, { name: 'rangeWidthBps', type: 'uint24' },
      { name: 'currentTickLower', type: 'int24' }, { name: 'currentTickUpper', type: 'int24' },
      { name: 'autoSnuggleEnabled', type: 'bool' }, { name: 'autoCompoundEnabled', type: 'bool' },
      { name: 'rebalanceDelay', type: 'uint64' }, { name: 'outOfRangeSince', type: 'uint64' },
      { name: 'totalRebalances', type: 'uint32' }, { name: 'lastRebalanceTime', type: 'uint32' },
      { name: 'depositTimestamp', type: 'uint64' }, { name: 'cumulativeFees0', type: 'uint128' },
      { name: 'cumulativeFees1', type: 'uint128' }, { name: 'cumulativeRewards', type: 'uint128' },
      { name: 'reserved', type: 'uint128' }] },
  { name: 'userPositions', type: 'function', stateMutability: 'view',
    inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'uint256' }] },
  { name: 'approvedPools', type: 'function', stateMutability: 'view', inputs: [{ type: 'bytes32' }],
    outputs: [
      { name: 'pool', type: 'address' }, { name: 'token0', type: 'address' },
      { name: 'token1', type: 'address' }, { name: 'fee', type: 'uint24' },
      { name: 'tickSpacing', type: 'int24' }, { name: 'active', type: 'bool' },
      { name: 'positionAdapter', type: 'address' }, { name: 'rewardAdapter', type: 'address' }] },
  { name: 'performanceFeeBps', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  // the emissions-or-fees choice (2026-09-16): false when the owner chose swap fees; absent before the cut
  { name: 'stakingEnabled', type: 'function', stateMutability: 'view', inputs: [{ type: 'uint256' }], outputs: [{ type: 'bool' }] },
  // referrals (2026-09-06): who referred a wallet, and the share the vault pays a referrer
  { name: 'referrer', type: 'function', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'address' }] },
  { name: 'referralFeeBps', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { name: 'stakingManager', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { name: 'twapInterval', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint32' }] },
  { name: 'paused', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'bool' }] },
  // the entry and exit fees (2026-11): both views arrive with the fee cut; before it the calls revert
  { name: 'entryFeeBps', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { name: 'exitFeeBps', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { name: 'feeExempt', type: 'function', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'bool' }] },
] as const

/** The vault's fees as it charges them NOW, read from the vault itself: the app never states a
 *  fee from a constant. `known` is false when the chain did not answer — then nothing is claimed
 *  either way. A vault that answers performanceFeeBps but has no entry/exit views is the vault
 *  before the fee cut: both rates are 0. `exempt` is the wallet's own flag (false with no wallet). */
export interface FlowFees { known: boolean; entryBps: number; exitBps: number; perfBps: number; exempt: boolean
  /** set by the app's re-read, never by the chain: these are the last terms the vault gave, and
   *  the latest re-read failed */
  unconfirmed?: boolean }
export async function fetchFlowFees(owner?: `0x${string}` | null): Promise<FlowFees> {
  const none: FlowFees = { known: false, entryBps: 0, exitBps: 0, perfBps: 0, exempt: false }
  try {
    const t = { address: VAULT2, abi: VAULT_ABI } as const
    const res = await client.multicall({
      contracts: [
        { ...t, functionName: 'performanceFeeBps' },
        { ...t, functionName: 'entryFeeBps' },
        { ...t, functionName: 'exitFeeBps' },
        { ...t, functionName: 'feeExempt', args: [owner ?? '0x0000000000000000000000000000000000000000'] },
      ],
      allowFailure: true,
    })
    if (res[0].status !== 'success') return none
    return {
      known: true,
      perfBps: Number(res[0].result),
      entryBps: res[1].status === 'success' ? Number(res[1].result) : 0,
      exitBps: res[2].status === 'success' ? Number(res[2].result) : 0,
      exempt: !!owner && res[3].status === 'success' && res[3].result === true,
    }
  } catch { return none }
}

/** Does the vault waive the exit fee for this pool right now? It does while it is paused or
 *  the pool is not active (PositionBase._exitFee). null when the chain did not answer. */
export async function fetchExitWaived(poolId: `0x${string}`): Promise<boolean | null> {
  try {
    const [paused, pc] = await client.multicall({
      contracts: [
        { address: VAULT2, abi: VAULT_ABI, functionName: 'paused' },
        { address: VAULT2, abi: VAULT_ABI, functionName: 'approvedPools', args: [poolId] },
      ],
      allowFailure: false,
    })
    return paused === true || pc[5] === false
  } catch { return null }
}

export const GAS_BANK_ABI = [
  { name: 'tank', type: 'function', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
  { name: 'MIN_TANK_WEI', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
] as const

/** The V2 diamond's read surface. Positions are keyed by the diamond's own
 *  POSITION id (stable across rebalances); the range's NFT id sits inside
 *  `ranges[0]`. `approvedPools`, `referrer`, `twapInterval` and `paused` keep
 *  V1's shapes, so VAULT_ABI's entries for those work on the diamond too. */
export const VAULT2_ABI = [
  { name: 'getPosition', type: 'function', stateMutability: 'view', inputs: [{ type: 'uint256' }],
    outputs: [{ type: 'tuple', components: [
      { name: 'owner', type: 'address' }, { name: 'poolId', type: 'bytes32' }, { name: 'strategy', type: 'uint8' },
      { name: 'rangeWidthBps', type: 'uint24' }, { name: 'rebalanceDelay', type: 'uint64' },
      { name: 'autoSnuggle', type: 'bool' }, { name: 'autoCompound', type: 'bool' }, { name: 'closeOnFill', type: 'bool' },
      { name: 'expiry', type: 'uint64' }, { name: 'outOfRangeSince', type: 'uint64' }, { name: 'depositTimestamp', type: 'uint64' },
      { name: 'totalRebalances', type: 'uint32' }, { name: 'lastRebalanceTime', type: 'uint32' },
      { name: 'cumulativeFees0', type: 'uint128' }, { name: 'cumulativeFees1', type: 'uint128' }, { name: 'cumulativeRewards', type: 'uint128' },
      { name: 'sellSide', type: 'bool' },
      { name: 'ranges', type: 'tuple[]', components: [
        { name: 'tokenId', type: 'uint256' }, { name: 'lower', type: 'int24' }, { name: 'upper', type: 'int24' },
        { name: 'weightBps', type: 'uint16' }, { name: 'manager', type: 'address' }] },
    ] }] },
  // the diamond returns the whole per-user index in one call (V1 indexes it by slot)
  { name: 'userPositions', type: 'function', stateMutability: 'view',
    inputs: [{ type: 'address' }], outputs: [{ type: 'uint256[]' }] },
  { name: 'positionOwner', type: 'function', stateMutability: 'view', inputs: [{ type: 'uint256' }], outputs: [{ type: 'address' }] },
  { name: 'approvedPools', type: 'function', stateMutability: 'view', inputs: [{ type: 'bytes32' }],
    outputs: [
      { name: 'pool', type: 'address' }, { name: 'token0', type: 'address' },
      { name: 'token1', type: 'address' }, { name: 'fee', type: 'uint24' },
      { name: 'tickSpacing', type: 'int24' }, { name: 'active', type: 'bool' },
      { name: 'positionAdapter', type: 'address' }, { name: 'rewardAdapter', type: 'address' }] },
  // the emissions-or-fees choice (RewardsFacet): false when the owner chose swap fees. This
  // entry was missing (gate 2 2026-09-17): the read failed on every V2 position and the
  // failure read as "staking", so a fees-mode position showed "not staked" with a repair
  // button that would have re-staked it. fetchV2Positions checks the name against this abi.
  { name: 'stakingEnabled', type: 'function', stateMutability: 'view', inputs: [{ type: 'uint256' }], outputs: [{ type: 'bool' }] },
  // the limit-order stop (cut 2026-10-03): slippageBps 0 = no stop. Absent on the diamond
  // until that cut executes: the loader reads it with allowFailure and shows no stop.
  { name: 'getStop', type: 'function', stateMutability: 'view', inputs: [{ type: 'uint256' }],
    outputs: [{ type: 'tuple', components: [{ name: 'tick', type: 'int24' }, { name: 'slippageBps', type: 'uint16' }, { name: 'sellToken0', type: 'bool' }] }] },
] as const
/** V2 strategies (AppStorage.Strategy). Spot is what simple mode mints; the
 *  three shapes live under expert mode (leg D). */
export const STRATEGY_SPOT = 0
export const STRATEGY_CURVE = 1
export const STRATEGY_BIDASK = 2
export const STRATEGY_LIMIT = 3

const MAX_U128 = (1n << 128n) - 1n
const NFPM_COLLECT_ABI = [
  { name: 'collect', type: 'function', stateMutability: 'nonpayable',
    inputs: [{ name: 'params', type: 'tuple', components: [
      { name: 'tokenId', type: 'uint256' }, { name: 'recipient', type: 'address' },
      { name: 'amount0Max', type: 'uint128' }, { name: 'amount1Max', type: 'uint128' }] }],
    outputs: [{ name: 'amount0', type: 'uint256' }, { name: 'amount1', type: 'uint256' }] },
] as const
export const NFPM_MIN_ABI = [
  { name: 'positions', type: 'function', stateMutability: 'view', inputs: [{ type: 'uint256' }],
    outputs: [{ type: 'uint96' }, { type: 'address' }, { type: 'address' }, { type: 'address' }, { type: 'int24' },
              { type: 'int24' }, { type: 'int24' }, { type: 'uint128' }, { type: 'uint256' }, { type: 'uint256' },
              { type: 'uint128' }, { type: 'uint128' }] },
] as const

/** Venue tabs (UI decision 2026-08-25: up. and Uni V3 never share a list). */
export type Venue = 'up' | 'uni' | 'v4'
/** the venues with a V3-style pool contract, position manager and swap router of their own */
export type V3Venue = Exclude<Venue, 'v4'>
/** Uniswap V4: the venue's PositionManager, where a V4 range's liquidity is read. IBEX's position
 *  adapter is not written here: it is read from the vault's own record of the pool (poolAdapter),
 *  so nothing about V4 depends on a second constant being remembered. A V4 pool's `pool` address is
 *  its FACADE, a contract of IBEX's that answers a V3 pool's reads (slot0, liquidity, ticks) from
 *  the PoolManager and refuses to give an average price while the pool is away from the curated one. */
export const V4_POSM: `0x${string}` | null = NET.v4Posm
/** IBEX's position adapter for Uniswap V4: the venue a public V4 listing names */
export const V4_ADAPTER: `0x${string}` | null = NET.v4Adapter
/** IBEX's second position adapter for Uniswap V4 (pools with a hook, native ETH or a fee the hook sets): a
 *  community pool on it is a V4 pool too, and a public listing names it once the vault says its venue is open */
export const V4_HOOK_ADAPTER: `0x${string}` | null = NET.v4HookAdapter
/** IBEX's third position adapter for Uniswap V4 (docs/design_v4_price_observer.md): a pool where only ONE token has a
 *  price IBEX trusts, held to its own recent price (its observer's median) and capped in size. null until deployed */
export const V4_OBSERVED_ADAPTER: `0x${string}` | null = NET.v4ObservedAdapter
const isObservedAdapter = (a: string) => !!V4_OBSERVED_ADAPTER && V4_OBSERVED_ADAPTER.toLowerCase() === a.toLowerCase()
/** is this one of IBEX's V4 position adapters? */
const isV4Adapter = (a: string) => [V4_ADAPTER, V4_HOOK_ADAPTER, V4_OBSERVED_ADAPTER].some((x) => !!x && x.toLowerCase() === a.toLowerCase())
const isV4Manager = (m: string | undefined) => !!V4_POSM && !!m && m.toLowerCase() === V4_POSM.toLowerCase()
/** a pool's slot0 in the shape its venue answers: the up. exchange has six fields, Uniswap V3 and a V4 facade seven */
export const slotAbi = (p: { venue: Venue }) => (p.venue === 'up' ? POOL_ABI : UNI_POOL_ABI)
/** Is this pool's price compared with the market before money goes in or a band is re-placed?
 *  Community pools, and every V4 pool: the keeper holds both to the same comparison. */
export const priceChecked = (vp: { community?: boolean; venue: Venue }): boolean => !!vp.community || vp.venue === 'v4'
/** what a V4 pool's facade says about its pool: the fee, the id at the PoolManager, and the contract its prices come from */
export const FACADE_KEY_ABI = [
  { name: 'fee', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint24' }] },
  { name: 'poolId', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'bytes32' }] },
  { name: 'priceReference', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
] as const
const FACADE_DYNAMIC_ABI = [
  { name: 'dynamicFee', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'bool' }] },
] as const
/** what only the second adapter's facades answer: the pool's hook (the zero address for none) and whether the hook sets the fee */
const FACADE_HOOK_ABI = [
  ...FACADE_DYNAMIC_ABI,
  { name: 'hooks', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
] as const
/** what only the third adapter's facades answer: the observer whose median the pool is held to, and how far from it */
const FACADE_OBSERVED_ABI = [
  { name: 'observer', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { name: 'maxOffsetTicks', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'int24' }] },
] as const
/** V4PoolObserver: the pool's recent price, or NoPrice(why): 1 still being measured, 2 not read lately, 3 moving too fast */
const OBSERVER_ABI = [
  { name: 'median', type: 'function', stateMutability: 'view', inputs: [{ type: 'bytes32' }], outputs: [{ type: 'int24' }] },
  { name: 'history', type: 'function', stateMutability: 'view', inputs: [{ type: 'bytes32' }], outputs: [{ name: 'ticks', type: 'int24[]' }, { name: 'times', type: 'uint32[]' }] },
  { name: 'period', type: 'function', stateMutability: 'view', inputs: [{ type: 'bytes32' }], outputs: [{ name: 'reads', type: 'int24[]' }, { name: 'start', type: 'uint32' }, { name: 'lastBlock', type: 'uint32' }] },
  { name: 'NoPrice', type: 'error', inputs: [{ name: 'why', type: 'uint8' }] },
] as const
/** the third adapter: its caps contract, and a cold pool's request to be read again */
export const OBSERVED_ADAPTER_ABI = [
  { name: 'caps', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { name: 'lastPriceRequest', type: 'function', stateMutability: 'view', inputs: [{ type: 'bytes32' }], outputs: [{ type: 'uint256' }] },
  { name: 'REQUEST_INTERVAL', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { name: 'requestPrice', type: 'function', stateMutability: 'nonpayable', inputs: [{ name: 'poolId', type: 'bytes32' }], outputs: [] },
  { name: 'TooSoon', type: 'error', inputs: [] },
  { name: 'PoolNotRegistered', type: 'error', inputs: [] },
] as const
/** V4ObservedCaps: dollars in the quote token (USDG, 6 decimals). poolValue reverts while the pool has no price */
const OBSERVED_CAPS_ABI = [
  { name: 'POSITION_CAP', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { name: 'POOL_CAP', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { name: 'GLOBAL_CAP', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { name: 'MIN_ADD', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { name: 'totalEntry', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { name: 'poolValue', type: 'function', stateMutability: 'view', inputs: [{ type: 'uint24' }], outputs: [{ type: 'uint256' }] },
  { name: 'liveCount', type: 'function', stateMutability: 'view', inputs: [{ type: 'uint24' }], outputs: [{ type: 'uint256' }] },
] as const
/** V4ObservedCaps.MAX_LIVE (the second build): a pool with this many live ranges takes no new one */
const OBSERVED_MAX_LIVE = 200n
export const PRICE_REFERENCE_ABI = [
  { name: 'pairFeeTicks', type: 'function', stateMutability: 'view', inputs: [{ type: 'address' }, { type: 'address' }], outputs: [{ type: 'uint256' }] },
  { name: 'priced', type: 'function', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'bool' }] },
] as const
/** A Uniswap V4 pool's bound of the curated price as a registration TODAY would set it, in ticks:
 *  50 + the pool's fee + the reference pools' fees, never over 250 (the adapter's own formula). A
 *  public V4 pool was registered by whoever listed it, at whatever the fees were then; the site
 *  and the keeper hold it to today's figure (vaultkeeper_v2.py, _v4_bound_now). Throws if a read fails. */
async function v4BoundTicksNow(vp: VaultPool): Promise<number> {
  // a fee the pool's hook sets counts as nothing, as in the adapter and the keeper: the facade's fee()
  // there is only the pool's stored fee (Checker on 0ff5b23). The first adapter's facade has no
  // dynamicFee() and reverts: a fixed fee. It is asked in ONE call with fee(): when fee() answered, a failed
  // dynamicFee() is the facade's word and not a failed read (Auditor at 983f3fd); when fee() failed, this throws
  const [fee, ref, dyn] = await client.multicall({
    contracts: [{ address: vp.pool, abi: FACADE_KEY_ABI, functionName: 'fee' }, { address: vp.pool, abi: FACADE_KEY_ABI, functionName: 'priceReference' },
                { address: vp.pool, abi: FACADE_DYNAMIC_ABI, functionName: 'dynamicFee' }],
    allowFailure: true,
  })
  if (fee.status !== 'success' || ref.status !== 'success') throw new Error('the facade could not be read')
  const dynamic = dyn.status === 'success' && dyn.result
  const pair = await client.readContract({ address: ref.result, abi: PRICE_REFERENCE_ABI, functionName: 'pairFeeTicks', args: [vp.token0.addr, vp.token1.addr] })
  return Math.min(250, 50 + (dynamic ? 0 : Math.ceil(Number(fee.result) / 100)) + Number(pair))
}
const V4_POSM_ABI = [
  { name: 'getPositionLiquidity', type: 'function', stateMutability: 'view', inputs: [{ type: 'uint256' }], outputs: [{ type: 'uint128' }] },
] as const
const V4_ADAPTER_ABI = [
  { name: 'collect', type: 'function', stateMutability: 'nonpayable', inputs: [{ name: 'tokenId', type: 'uint256' }, { name: 'recipient', type: 'address' }],
    outputs: [{ name: 'amount0', type: 'uint256' }, { name: 'amount1', type: 'uint256' }] },
] as const
/** a V4 pool's id: the hash of its key (the two tokens in address order, fee, tick spacing, hook; no hook by default) */
const v4PoolId = (token0: `0x${string}`, token1: `0x${string}`, feePips: number, spacing: number,
                  hooks: `0x${string}` = '0x0000000000000000000000000000000000000000') => keccak256(encodeAbiParameters(
  [{ type: 'address' }, { type: 'address' }, { type: 'uint24' }, { type: 'int24' }, { type: 'address' }],
  [token0, token1, feePips, spacing, hooks]))
/** a facade's refusals to give an average price: the pool is past its bound of the curated price, or has no curated price */
const NO_PRICE_ERRORS = ['PriceOutOfBounds', 'PoolNotCurated', 'NotPriced', 'ChainTooLong'] as const

export interface VaultPool {
  poolId: `0x${string}`
  label: string
  venue: Venue
  pool: `0x${string}`
  token0: { symbol: string; decimals: number; addr: `0x${string}` }
  token1: { symbol: string; decimals: number; addr: `0x${string}` }
  tickSpacing: number
  gauged: boolean
  /** Uniswap V4 only: the pool's id in the PoolManager, which is what a price chart knows it by
   *  (`pool` is IBEX's facade, an address no chart has heard of) */
  v4Id?: `0x${string}`
  /** listed by the public through ListingFacet, read from the chain: nobody at IBEX chose it */
  community?: boolean
  /** community pools only: false once the pool was removed (positions stay withdrawable) */
  active?: boolean
  /** community pools only: a token answers a curated token's symbol from a different address */
  lookalike?: boolean
  /** community pools only: a token would not say its decimals; 18 is assumed, amounts may be at the wrong scale */
  unread?: boolean
  /** Uniswap V4 only: the pool's hook, a contract somebody else owns that runs on every trade and add */
  hook?: `0x${string}`
  /** the third V4 adapter's pools: priced by their own recent trading (the observer's median), not by the pools IBEX
   *  lists. `index` is the adapter's registry index (the vault's fee slot), what the caps key the pool by */
  observed?: { observer: `0x${string}`; index: number }
}

// Curated-pool tokens (2026-08-31 listing; all 18 decimals except USDG's 6)
const CASHCAT = '0x020bfC650A365f8BB26819deAAbF3E21291018b4' as const
const YARD = '0xE3FA12dA7fa026B21817f16622E8AE48fA785166' as const
const STONKBROKER = '0xe934e36A439C94017B64a3FecE66AF12099aBF50' as const
const GME = '0xc2362AfF2A2a4CC1f48cF3Dab2C4e2605eb94BA3' as const
const UP = '0x57C0E45cB534413D1C20A4240955d6bB250BB4F1' as const
const PONS = '0x39dBED3a2bd333467115dE45665cC57F813C4571' as const
const TENDIES = '0x45242320DBB855EeA8Fd36804C6487E10E97FCF9' as const
const AI = '0x2E8c31162b855A2ffa90F6F8634643Ad6F111e18' as const
// Uni-lane tokenized stocks + commodities (2026-08-31 listing)
const NVDA = '0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC' as const
const USO = '0xa30FA36Db767ad9eD3f7a60fC79526fB4d56D344' as const
const SPCX = '0x4a0E65A3EcceC6dBe60AE065F2e7bb85Fae35eEa' as const
const AAPL = '0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9' as const
const MSFT = '0xe93237C50D904957Cf27E7B1133b510C669c2e74' as const
// Uni-lane stock boutiques (small honest books; capacity says so on the card)
const SPY = '0x117cc2133c37B721F49dE2A7a74833232B3B4C0C' as const
const TSLA = '0x322F0929c4625eD5bAd873c95208D54E1c003b2d' as const
const GOOGL = '0x2e0847E8910a9732eB3fb1bb4b70a580ADAD4FE3' as const
const CBBTC = '0xCEC185eB182c47d1bA1EFc84e6959e18cd620Be4' as const
// Uni-lane memes (user-picked 2026-08-31; young pools, no telemetry yet)
const IF = '0x232CDFc415D10b673845D83Dc02ba2eaBe7e30d1' as const
const JUGGERNAUT = '0xD7321801CAae694090694Ff55A9323139F043B88' as const
const FRONG = '0x6245e67affA44a23077f0Ea7f981a8DC743a0c47' as const
const POOLS_T = '0x385b36Ff682Ab4C76E7c37A66b96aABC466471d5' as const
const RVH = '0x96765066f6a040a21EB027167D2315B707c82633' as const   // Ravenhood (user-added 2026-09-02)
const AMC = '0x05a3d1Cd21d0C88145E82600E62e7E496e0F222B' as const   // AMC Entertainment • Robinhood Token (observed pool, 2026-12-07)
const AUSD = '0x4f11d7603D1B0D0f021Db552D8A6d88d7fa38ecf' as const  // Arrow USD, 18 decimals (user-added 2026-09-02)
const STRIKE = '0x5aeD379A72BD2533371d153135c47d5EB61BaBc8' as const  // Strike (OAKToken, fixed supply; scout candidate, user-added 2026-09-03)
const DJT = '0x1D11f0496982706C5e14A514D4E79F2e6BdE4516' as const
// three more Robinhood stock tokens (official beacon, verified 2026-09-12), V2 listings
const QQQ = '0xD5f3879160bc7c32ebb4dC785F8a4F505888de68' as const
const TTWO = '0x5e81213613b6B86EaB4c6c50d718d34359459786' as const
const IBM = '0x980dcf6766FA79f5Cf0c4AAdb3ab477ff15a9619' as const
// the up. stock lanes of 2026-09-12 bring three tokens the vault had not held (official beacon, LP probe clean)
const GLD = '0xC9a981FEE1F9DEc688bb123ccDeCc63D0deBFC4e' as const
const HIMS = '0xCceE82fE024c36fA15E1005edE3E9e4787e23D09' as const
const DELTA = '0xe8ffd7e24187F72afB08d75B1bb13088A989a791' as const
const INJOH = '0x2cC0FAC44B8252f6B10208B091aFf2c94B4da77D' as const
const VIRTUAL = '0xc6911796042b15d7Fa4F6CDe69e245DdCd3d9c31' as const
const COIN = '0x6330D8C3178a418788dF01a47479c0ce7CCF450b' as const
const INTC = '0xc72b96e0E48ecd4DC75E1e45396e26300BC39681' as const    // Trump Media wrapper (scout candidate, listed 2026-09-04)
const RBLX = '0xF0C4BF4C582cb3836e98394b1d4e7B7281101bE8' as const   // Roblox wrapper (scout candidate, listed 2026-09-04)
const CHUMP = '0x0E0d2C89a5a019FE1cF762e5e33187631DACC21B' as const  // Chump Coin (vetted + listed 2026-09-09, claude-mem #14685)
const MICRODUCK = '0xD5f1afEA47b1A9eab414D2ee740cF1d6d039E725' as const   // Pons launcher token, fixed supply, no owner (user-added 2026-09-07)
const ORBIO = '0xAa07A0e9209e16aC99708C3EC70159c6eF3128A3' as const   // Pons launcher token, fixed supply, no owner (user-added 2026-09-27)
const WALLET = '0x0339f5459FC690aC85F1782e15782A151b4A9E1b' as const   // launcher token (LaunchToken), fixed supply, no owner, launch caps long expired (user-added 2026-10-01)
const BUN = '0x07EBB29a38Fbcb41563817e5E19f2ceC619C90D2' as const   // Bundle Cat: Pons V2 launcher token, fixed supply, no owner, no tax (user-added 2026-10-02)
const SHROOM = '0xab093dEF657F15dF31b33922A95e047aDd645B29' as const   // Mushroom: Pons V2 launcher token, fixed supply, no owner, no tax (user-added 2026-10-03)
const MANCER = '0xc72F232a6869e6CF34dC06129AfFD07F8a2a246A' as const   // Clutch collection token: fixed supply, no owner, no fees (user-added 2026-10-03)
const MOO = '0xD9dB30BB0D2b8d2eae3826A1372117E058791e18' as const      // Memory cow Moo: Doppler launch token, fixed supply, balance limit off (user-added 2026-10-03)

/** Pools the vault has approved. poolId = keccak256 of the label used at
 *  addPoolDirect; the phantom fee-helper entry is deliberately excluded.
 *  On testnet (VITE_NET=testnet) the list is the shakedown world's single
 *  seeded pool; the mainnet listings below are unreachable there. */
export const VAULT_POOLS: VaultPool[] = TESTNET_POOL ? [
  {
    poolId: pid('uni:WETH/USDG:f500'),
    label: 'WETH / USDG · 0.05%', venue: 'uni',
    pool: TESTNET_POOL.pool,
    token0: TESTNET_POOL.weth.toLowerCase() < TESTNET_POOL.usdg.toLowerCase()
      ? { symbol: 'WETH', decimals: 18, addr: TESTNET_POOL.weth }
      : { symbol: 'USDG', decimals: 6, addr: TESTNET_POOL.usdg },
    token1: TESTNET_POOL.weth.toLowerCase() < TESTNET_POOL.usdg.toLowerCase()
      ? { symbol: 'USDG', decimals: 6, addr: TESTNET_POOL.usdg }
      : { symbol: 'WETH', decimals: 18, addr: TESTNET_POOL.weth },
    tickSpacing: 10, gauged: false,
  },
] : [
  {
    poolId: pid('up:WETH/USDG'),
    label: 'WETH / USDG', venue: 'up',
    pool: '0x16679e2ac1A798865eCf1c1639e67693ddB1C220',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 10, gauged: true,
  },
  // Stable pair; gauge exists but pays nothing until its first epoch (listed
  // with the reward adapter attached so positions are staked from day one)
  {
    poolId: pid('up:aUSD/USDG:ts10'),
    label: 'aUSD / USDG', venue: 'up',
    pool: '0x29e3F3d9891cAcF213361Bcbcb7728970D53BaA8',
    token0: { symbol: 'aUSD', decimals: 18, addr: AUSD }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 10, gauged: true,
  },
  // User-added 2026-09-07 (vetted: both tokens already listed elsewhere; fork
  // LP probe 100% back; gauge alive; cardinality raised to 360 the same day)
  {
    poolId: pid('up:WETH/cbBTC:ts10'),
    label: 'WETH / cbBTC', venue: 'up',
    pool: '0xCA56c414FBd2ecB49Be6AFf2B53cf1694876AE05',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'cbBTC', decimals: 8, addr: CBBTC },
    tickSpacing: 10, gauged: true,
  },
  // User-added 2026-09-07: Pons launcher token (verified, fixed supply, burn
  // only, no owner/tax), fork LP probe 100% back, gauge alive ~1,050 UP/day,
  // 0.75% fee; young pool (created 2026-09-03), cardinality raised to 360
  {
    poolId: pid('up:USDG/microduck:ts60'),
    label: 'USDG / microduck', venue: 'up',
    pool: '0x96A075e458Ec5d18D120F2Ea933d269C69272A8D',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'microduck', decimals: 18, addr: MICRODUCK },
    tickSpacing: 60, gauged: true,
  },
  // Scout candidate 2026-09-03: emissions-driven (fees ~$10/d, UP ~$750/d
  // pool-wide), capacity ~$2.6k. Token vetted: plain fixed-supply ERC-20,
  // no owner/tax/pause; pool carries 3000 observation slots.
  {
    poolId: pid('up:STRIKE/USDG:ts2000'),
    label: 'STRIKE / USDG', venue: 'up',
    pool: '0x97Cf6A6271FF5CabdF3A6698E218a47Fb65a15d7',
    token0: { symbol: 'STRIKE', decimals: 18, addr: STRIKE }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 2000, gauged: true,
  },
  // Curated 2026-08-31 (scored over 13 days of telemetry; capacity-ranked).
  // poolId = keccak256("up:<T0>/<T1>:ts<N>") — the ts suffix keeps ids unique
  // across same-pair pools with different spacings (e.g. CASHCAT/WETH ts60).
  {
    poolId: pid('up:CASHCAT/WETH:ts200'),
    label: 'CASHCAT / WETH', venue: 'up',
    pool: '0x4E8649Be40aE67EBbcff99C291B92eE03015917b',
    token0: { symbol: 'CASHCAT', decimals: 18, addr: CASHCAT }, token1: { symbol: 'WETH', decimals: 18, addr: WETH },
    tickSpacing: 200, gauged: true,
  },
  {
    poolId: pid('up:WETH/YARD:ts2000'),
    label: 'WETH / YARD', venue: 'up',
    pool: '0xEbc250ae14467403029D4943CA4ad4B53B511f34',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'YARD', decimals: 18, addr: YARD },
    tickSpacing: 2000, gauged: true,
  },
  {
    poolId: pid('up:YARD/STONKBROKER:ts2000'),
    label: 'YARD / STONKBROKER', venue: 'up',
    pool: '0x1BD5b5315e5350836bd033eF8C0679E5840E5740',
    token0: { symbol: 'YARD', decimals: 18, addr: YARD }, token1: { symbol: 'STONKBROKER', decimals: 18, addr: STONKBROKER },
    tickSpacing: 2000, gauged: true,
  },
  {
    poolId: pid('up:USDG/GME:ts2000'),
    label: 'USDG / GME', venue: 'up',
    pool: '0x5C4cA790d5944e0D5Eb46456FD1B700bf6040849',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'GME', decimals: 18, addr: GME },
    tickSpacing: 2000, gauged: true,
  },
  {
    poolId: pid('up:UP/STONKBROKER:ts200'),
    label: 'UP / STONKBROKER', venue: 'up',
    pool: '0x73eF7245B40392ae8710dFB5398f270b07E20d1D',
    token0: { symbol: 'UP', decimals: 18, addr: UP }, token1: { symbol: 'STONKBROKER', decimals: 18, addr: STONKBROKER },
    tickSpacing: 200, gauged: true,
  },
  {
    poolId: pid('up:WETH/UP:ts200'),
    label: 'WETH / UP', venue: 'up',
    pool: '0x23D641FeCcD207E8794c593e8240444A0674C4Ba',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'UP', decimals: 18, addr: UP },
    tickSpacing: 200, gauged: true,
  },
  // Manual listings 2026-08-31 (user-picked; thin and/or trending — the
  // capacity headline carries the honesty)
  {
    poolId: pid('up:WETH/STONKBROKER:ts200'),
    label: 'WETH / STONKBROKER', venue: 'up',
    pool: '0xB11ba9a4d345434c25d625C076f23Ad14abC6B3c',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'STONKBROKER', decimals: 18, addr: STONKBROKER },
    tickSpacing: 200, gauged: true,
  },
  {
    poolId: pid('up:WETH/PONS:ts200'),
    label: 'WETH / PONS', venue: 'up',
    pool: '0x25C93DaC3A72E48E67314709f058CCf56C0Cf43a',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'PONS', decimals: 18, addr: PONS },
    tickSpacing: 200, gauged: true,
  },
  {
    poolId: pid('up:PONS/USDG:ts60'),
    label: 'PONS / USDG', venue: 'up',
    pool: '0x2F393B60eF0CFAf669af63284e5592DC3a657B73',
    token0: { symbol: 'PONS', decimals: 18, addr: PONS }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 60, gauged: true,
  },
  {
    poolId: pid('up:WETH/TENDIES:ts200'),
    label: 'WETH / TENDIES', venue: 'up',
    pool: '0xD53a623c17A5853838FA140cE5706eA008565dA8',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'TENDIES', decimals: 18, addr: TENDIES },
    tickSpacing: 200, gauged: true,
  },
  {
    poolId: pid('up:WETH/AI:ts200'),
    label: 'WETH / AI', venue: 'up',
    pool: '0x1e49a549e9FbbC09e95f7126dCe2071511868aDe',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'AI', decimals: 18, addr: AI },
    tickSpacing: 200, gauged: true,
  },
  // Listed 2026-09-10 on V2 only (satellite v7 queue → execute, reward adapter V2); the
  // pool's observation ring was raised to 360 the same day. ~2 WETH deep, gauge live.
  {
    poolId: pid('up:WETH/JUGGERNAUT:ts200'),
    label: 'WETH / JUGGERNAUT', venue: 'up',
    pool: '0x038c8887edDD3D107bAD196C10f9A7395Ae269DD',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'JUGGERNAUT', decimals: 18, addr: JUGGERNAUT },
    tickSpacing: 200, gauged: true,
  },
  {
    poolId: pid('up:WETH/DELTA:ts200'),
    label: 'WETH / DELTA', venue: 'up',
    pool: '0x98EE4aA349D837961abEde0Ed2aA121F161668b6',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'DELTA', decimals: 18, addr: DELTA },
    tickSpacing: 200, gauged: true,
  },
  {
    poolId: pid('up:AI/USDG:ts10'),
    label: 'AI / USDG', venue: 'up',
    pool: '0x8C6A1726427e088575D39d6f0e2Ff6bD892b3FEa',
    token0: { symbol: 'AI', decimals: 18, addr: AI }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 10, gauged: true,
  },
  // Listed 2026-09-27 on V2 only: a $4k gauged book under $77k/day of volume (373 UP/day);
  // our deposit is most of it — a lane to watch, not to size up.
  {
    poolId: pid('up:USDG/ORBIO:ts100'),
    label: 'USDG / ORBIO', venue: 'up',
    pool: '0xcF357BA92Ad61D4F3A9E865D859C8492344B6266',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'ORBIO', decimals: 18, addr: ORBIO },
    tickSpacing: 100, gauged: true,
  },
  // Listed 2026-10-01 on V2 only: a $650 gauged book under $15k/day of volume (231 UP/day);
  // any deposit is most of the pool — a lane to watch, not to size up.
  {
    poolId: pid('up:WALLET/WETH:ts200'),
    label: 'WALLET / WETH', venue: 'up',
    pool: '0x4371Bdecf8Fb7d6679E49dfA0BaaA1F27437D8c3',
    token0: { symbol: 'WALLET', decimals: 18, addr: WALLET }, token1: { symbol: 'WETH', decimals: 18, addr: WETH },
    tickSpacing: 200, gauged: true,
  },
  // Listed 2026-10-02 on V2 only: a $3.3k gauged book under ~$40k/day of volume (317 UP/day);
  // any deposit is most of the pool — a lane to watch, not to size up.
  {
    poolId: pid('up:BUN/USDG:ts200'),
    label: 'BUN / USDG', venue: 'up',
    pool: '0x38951689db00942D82f85d04F70988bfbB5f67D8',
    token0: { symbol: 'BUN', decimals: 18, addr: BUN }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 200, gauged: true,
  },
  // Listed 2026-10-03 on V2 only: three small gauged books (SHROOM $1.9k, MANCER $480, MOO $5k);
  // any deposit is most of the pool — lanes to watch, not to size up.
  {
    poolId: pid('up:USDG/SHROOM:ts100'),
    label: 'USDG / SHROOM', venue: 'up',
    pool: '0x57dDE9d1677603aC5729D4753B8d64D79c7C8446',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'SHROOM', decimals: 18, addr: SHROOM },
    tickSpacing: 100, gauged: true,
  },
  {
    poolId: pid('up:WETH/MANCER:ts200'),
    label: 'WETH / MANCER', venue: 'up',
    pool: '0xE39a15C1F044Cf44cE8c32a15385A2828F3D90BE',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'MANCER', decimals: 18, addr: MANCER },
    tickSpacing: 200, gauged: true,
  },
  {
    poolId: pid('up:WETH/MOO:ts200'),
    label: 'WETH / MOO', venue: 'up',
    pool: '0x88e97c5b9c8B1183F60D7Ce7fCA5BAb7392fa445',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'MOO', decimals: 18, addr: MOO },
    tickSpacing: 200, gauged: true,
  },
  // Listed 2026-09-10 on V2 only (satellite v7 queue → execute, reward adapter V2);
  // ~1.9 WETH deep, gauge live at ~94 UP/day: a small pool, and the card says so.
  {
    poolId: pid('up:WETH/FRONG:ts200'),
    label: 'WETH / FRONG', venue: 'up',
    pool: '0x9334BbCBE77C0883d704f71Db35CCF636639334c',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'FRONG', decimals: 18, addr: FRONG },
    tickSpacing: 200, gauged: true,
  },
  // Listed 2026-09-12 on V2 only: the fourth STONKBROKER pool, USDG-quoted on the 60
  // spacing; gauge live, the scout's best gauged net over the recorded week.
  {
    poolId: pid('up:USDG/STONKBROKER:ts60'),
    label: 'USDG / STONKBROKER', venue: 'up',
    pool: '0x3319CaF98A5C6C947Cb7e6eC6D45d0a8CA090668',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'STONKBROKER', decimals: 18, addr: STONKBROKER },
    tickSpacing: 60, gauged: true,
  },
  // 2026-09-12, V2 only: the up. stock lanes — every gauged Robinhood-stock pool on up. with
  // $25k+ of book (AAPL $339k down to INTC $25k), all paying UP; the first stock pools with
  // emissions rather than fees. Rings raised to 360 where needed, probes clean.
  {
    poolId: pid('up:USDG/AAPL:ts60'),
    label: 'USDG / AAPL', venue: 'up',
    pool: '0x19D55ABa3E5d2C389B7011c634725136dFDcaE33',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'AAPL', decimals: 18, addr: AAPL },
    tickSpacing: 60, gauged: true,
  },
  {
    poolId: pid('up:USDG/GLD:ts10'),
    label: 'USDG / GLD', venue: 'up',
    pool: '0xc9dc17b3fa4d12022E980B1e8Ed118d29c58F2a8',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'GLD', decimals: 18, addr: GLD },
    tickSpacing: 10, gauged: true,
  },
  {
    poolId: pid('up:USDG/MSFT:ts60'),
    label: 'USDG / MSFT', venue: 'up',
    pool: '0x4230750b3C69AE6054A3F778d75Adc2e9A27D70f',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'MSFT', decimals: 18, addr: MSFT },
    tickSpacing: 60, gauged: true,
  },
  {
    poolId: pid('up:GOOGL/USDG:ts60'),
    label: 'GOOGL / USDG', venue: 'up',
    pool: '0xE279774B0Bf7e23E4f4aaf3c7bbC552BC5A92A28',
    token0: { symbol: 'GOOGL', decimals: 18, addr: GOOGL }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 60, gauged: true,
  },
  {
    poolId: pid('up:SPCX/USDG:ts10'),
    label: 'SPCX / USDG', venue: 'up',
    pool: '0x9d590437ABaAe12cf9fE0627cAF4CFd633152599',
    token0: { symbol: 'SPCX', decimals: 18, addr: SPCX }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 10, gauged: true,
  },
  {
    poolId: pid('up:TSLA/USDG:ts60'),
    label: 'TSLA / USDG', venue: 'up',
    pool: '0x77BF6D7D6F18C2c0cA0673f95af96a8812a3cb86',
    token0: { symbol: 'TSLA', decimals: 18, addr: TSLA }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 60, gauged: true,
  },
  {
    poolId: pid('up:SPY/USDG:ts60'),
    label: 'SPY / USDG', venue: 'up',
    pool: '0x5aD1A528CD9DE3962CB6C75fF250e434887479C1',
    token0: { symbol: 'SPY', decimals: 18, addr: SPY }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 60, gauged: true,
  },
  {
    poolId: pid('up:USDG/COIN:ts60'),
    label: 'USDG / COIN', venue: 'up',
    pool: '0xF13a2d87E13904E0B38270686D5953A7D8207b91',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'COIN', decimals: 18, addr: COIN },
    tickSpacing: 60, gauged: true,
  },
  {
    poolId: pid('up:USDG/NVDA:ts60'),
    label: 'USDG / NVDA', venue: 'up',
    pool: '0x18A5aF4E442F8be68968Cc1f00D537F8af2D12Cd',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'NVDA', decimals: 18, addr: NVDA },
    tickSpacing: 60, gauged: true,
  },
  {
    poolId: pid('up:USDG/INTC:ts60'),
    label: 'USDG / INTC', venue: 'up',
    pool: '0x6290Be6e6913708866E6f17eaf3F4FCC7d3fdF67',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'INTC', decimals: 18, addr: INTC },
    tickSpacing: 60, gauged: true,
  },
  // Uni lane carries the fee tier in the label: WETH/USDG lists at two tiers,
  // and the tier is real information on every card.
  {
    poolId: pid('uni:WETH/USDG'),
    label: 'WETH / USDG · 0.01%', venue: 'uni',
    pool: '0x52e65B17fB6E5BA00Ed806f37Afcd2DaA50271Ca',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 1, gauged: false,
  },
  // Curated 2026-08-31 (uni telemetry is young — capacity-ranked, one tier
  // per pair). poolId = keccak256("uni:<T0>/<T1>:f<fee>").
  {
    poolId: pid('uni:WETH/USDG:f500'),
    label: 'WETH / USDG · 0.05%', venue: 'uni',
    pool: '0x69BfaF19C9f377BB306a89aEd9F6B07e2c1a8d9a',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 10, gauged: false,
  },
  // Scout candidates 2026-09-04: deep books with real arbitrage flow against
  // the underlying stocks (DJT $2.8M/24h on $540k, RBLX $5.5M on $950k).
  {
    poolId: pid('uni:DJT/USDG:f10000'),
    label: 'DJT / USDG · 1%', venue: 'uni',
    pool: '0x31a89afd92F9397465649AD03226c52292fc1ae5',
    token0: { symbol: 'DJT', decimals: 18, addr: DJT }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 200, gauged: false,
  },
  // 2026-09-09: 40-day-old meme with 10.9k holders and no whale, $1.16M book, token
  // source verified with every owner power gone (the max-wallet cap is off for
  // good), LP probe clean. Fee lane on the 1% tier — volatile, IL is the risk.
  {
    poolId: pid('uni:WETH/CHUMP:f10000'),
    label: 'WETH / CHUMP · 1%', venue: 'uni',
    pool: '0x714442e9A611f8561A7dF108D6d925132937cFb8',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'CHUMP', decimals: 18, addr: CHUMP },
    tickSpacing: 200, gauged: false,
  },
  {
    poolId: pid('uni:USDG/RBLX:f3000'),
    label: 'USDG / RBLX · 0.3%', venue: 'uni',
    pool: '0x1BDB8e3A79Cb1a7F228808739311E23098D33d43',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'RBLX', decimals: 18, addr: RBLX },
    tickSpacing: 60, gauged: false,
  },
  // 2026-09-12, V2 only: three more stock lanes from the scout's top net-yield rows —
  // QQQ for capacity ($34k, 94% in range), TTWO and IBM for yield (0.8–0.9%/day net).
  // Tokens are Robinhood's own (official beacon), so they are in the keeper's stock set.
  {
    poolId: pid('uni:USDG/QQQ:f500'),
    label: 'USDG / QQQ · 0.05%', venue: 'uni',
    pool: '0xD60A5d14dB690B7Afad71F76B108071D7175597d',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'QQQ', decimals: 18, addr: QQQ },
    tickSpacing: 10, gauged: false,
  },
  {
    poolId: pid('uni:TTWO/USDG:f3000'),
    label: 'TTWO / USDG · 0.3%', venue: 'uni',
    pool: '0xD9Ab4b7fAe6DC2f7020134Ec744A8F53Ef3E5E24',
    token0: { symbol: 'TTWO', decimals: 18, addr: TTWO }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: pid('uni:USDG/IBM:f3000'),
    label: 'USDG / IBM · 0.3%', venue: 'uni',
    pool: '0x8cD848ce18b829C5c769AFf27164078bB52e0E97',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'IBM', decimals: 18, addr: IBM },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: pid('uni:USDG/HIMS:f3000'),
    label: 'USDG / HIMS · 0.3%', venue: 'uni',
    pool: '0xC8C90d3a1c1a24967E773ac2aD0d456BA3E31F64',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'HIMS', decimals: 18, addr: HIMS },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: pid('uni:USDG/GLD:f3000'),
    label: 'USDG / GLD · 0.3%', venue: 'uni',
    pool: '0x7A6A053eCCf1446A2633E05aA6D40D09381997ec',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'GLD', decimals: 18, addr: GLD },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: pid('uni:WETH/DELTA:f10000'),
    label: 'WETH / DELTA · 1%', venue: 'uni',
    pool: '0xD64FbdA67E1015dF43Fa5e49F02cA844729E5F94',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'DELTA', decimals: 18, addr: DELTA },
    tickSpacing: 200, gauged: false,
  },
  {
    poolId: pid('uni:WETH/INJOH:f10000'),
    label: 'WETH / INJOH · 1%', venue: 'uni',
    pool: '0xB09fa4f04032b9d9e690ac4a1d29523b5f9A72DC',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'INJOH', decimals: 18, addr: INJOH },
    tickSpacing: 200, gauged: false,
  },
  {
    poolId: pid('uni:WETH/VIRTUAL:f3000'),
    label: 'WETH / VIRTUAL · 0.3%', venue: 'uni',
    pool: '0x7a11bC7f32AEA2f81E83DA399C70315d9662869C',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'VIRTUAL', decimals: 18, addr: VIRTUAL },
    tickSpacing: 60, gauged: false,
  },
  // Listed 2026-09-27 on V2 only: ORBIO's Uni V3 lane, $104k book, ~$95k/day of volume on the 1% tier.
  {
    poolId: pid('uni:USDG/ORBIO:f10000'),
    label: 'USDG / ORBIO · 1%', venue: 'uni',
    pool: '0x75Ee717303F5212CC1bE3C52ea21f7128954902e',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'ORBIO', decimals: 18, addr: ORBIO },
    tickSpacing: 200, gauged: false,
  },
  // Listed 2026-10-01 on V2 only: WALLET's main pool, $2.2M book, ~$1.8M/day of volume on the 1% tier.
  {
    poolId: pid('uni:WALLET/WETH:f10000'),
    label: 'WALLET / WETH · 1%', venue: 'uni',
    pool: '0x9501A20Bedb8beA0798FE5D4c411f5e270965D49',
    token0: { symbol: 'WALLET', decimals: 18, addr: WALLET }, token1: { symbol: 'WETH', decimals: 18, addr: WETH },
    tickSpacing: 200, gauged: false,
  },
  // Listed 2026-10-02 on V2 only: BUN's main pool, $290k book, ~$535k/day of volume on the 1% tier.
  {
    poolId: pid('uni:BUN/WETH:f10000'),
    label: 'BUN / WETH · 1%', venue: 'uni',
    pool: '0x4F22b1A543711903604d5E84333A9FdD4A63166d',
    token0: { symbol: 'BUN', decimals: 18, addr: BUN }, token1: { symbol: 'WETH', decimals: 18, addr: WETH },
    tickSpacing: 200, gauged: false,
  },
  // Listed 2026-10-03 on V2 only: each token's main pool on the 1% tier (SHROOM $66k book / ~$58k a day,
  // MANCER $472k / ~$102k, MOO $80k / ~$421k).
  {
    poolId: pid('uni:WETH/SHROOM:f10000'),
    label: 'WETH / SHROOM · 1%', venue: 'uni',
    pool: '0xC641a0DC848E7aadd7c69d800BAE2FEA9b258610',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'SHROOM', decimals: 18, addr: SHROOM },
    tickSpacing: 200, gauged: false,
  },
  {
    poolId: pid('uni:WETH/MANCER:f10000'),
    label: 'WETH / MANCER · 1%', venue: 'uni',
    pool: '0x543127d6a1932689fAaCc1Afad4A81146d9ccF54',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'MANCER', decimals: 18, addr: MANCER },
    tickSpacing: 200, gauged: false,
  },
  {
    poolId: pid('uni:WETH/MOO:f10000'),
    label: 'WETH / MOO · 1%', venue: 'uni',
    pool: '0x9036A9406DAC1c252C364D037f489E5F0A752F54',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'MOO', decimals: 18, addr: MOO },
    tickSpacing: 200, gauged: false,
  },
  {
    poolId: pid('uni:USDG/NVDA:f500'),
    label: 'USDG / NVDA · 0.05%', venue: 'uni',
    pool: '0xd4EB21209C4D6093f80B5b84f5C45cc093EA14a3',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'NVDA', decimals: 18, addr: NVDA },
    tickSpacing: 10, gauged: false,
  },
  {
    poolId: pid('uni:USDG/USO:f3000'),
    label: 'USDG / USO · 0.3%', venue: 'uni',
    pool: '0x02175608F1b5E6b5ed221cCFdC7Be197D111D915',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'USO', decimals: 18, addr: USO },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: pid('uni:SPCX/USDG:f3000'),
    label: 'SPCX / USDG · 0.3%', venue: 'uni',
    pool: '0xEb07d9587eFD1778dFb9c385Ec43EF6d5F9fE401',
    token0: { symbol: 'SPCX', decimals: 18, addr: SPCX }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: pid('uni:USDG/AAPL:f3000'),
    label: 'USDG / AAPL · 0.3%', venue: 'uni',
    pool: '0x783C9bbB765047CFdD2b84b92b2Ca9F11D34b7Ed',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'AAPL', decimals: 18, addr: AAPL },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: pid('uni:USDG/MSFT:f3000'),
    label: 'USDG / MSFT · 0.3%', venue: 'uni',
    pool: '0xeb60bCD1D920ad6E102690CCFC6fB488899E1510',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'MSFT', decimals: 18, addr: MSFT },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: pid('uni:SPY/USDG:f3000'),
    label: 'SPY / USDG · 0.3%', venue: 'uni',
    pool: '0xA43b424Bc609495AED4BCD88d654934b510B0aD9',
    token0: { symbol: 'SPY', decimals: 18, addr: SPY }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: pid('uni:TSLA/USDG:f3000'),
    label: 'TSLA / USDG · 0.3%', venue: 'uni',
    pool: '0xf4ACdAEEB7022862A763C9B1B885e11191c889E3',
    token0: { symbol: 'TSLA', decimals: 18, addr: TSLA }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: pid('uni:GOOGL/USDG:f500'),
    label: 'GOOGL / USDG · 0.05%', venue: 'uni',
    pool: '0x34D0dC122CF9A8Eb296fC5e0D3A233625D7d19b7',
    token0: { symbol: 'GOOGL', decimals: 18, addr: GOOGL }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 10, gauged: false,
  },
  // The BTC card (user call 2026-08-31: small book today, bet is it grows —
  // the deep cbBTC/USDG liquidity is on Uniswap V4, which needs its own
  // adapter before the vault can touch it)
  {
    poolId: pid('uni:WETH/cbBTC:f3000'),
    label: 'WETH / cbBTC · 0.3%', venue: 'uni',
    pool: '0xD30e44aaE604B42a63f6F9A8109FD0408F35b9fb',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'cbBTC', decimals: 8, addr: CBBTC },
    tickSpacing: 60, gauged: false,
  },
  // Memes (user-picked; freshly added to the recorder, so capacity/band data
  // arrives over the coming days — cards show em dashes until then)
  {
    poolId: pid('uni:WETH/IF:f10000'),
    label: 'WETH / IF · 1%', venue: 'uni',
    pool: '0x39A200271525E9641e799127bdAB299DAeF21953',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'IF', decimals: 18, addr: IF },
    tickSpacing: 200, gauged: false,
  },
  {
    poolId: pid('uni:WETH/AI:f10000'),
    label: 'WETH / AI · 1%', venue: 'uni',
    pool: '0xc4a21f9d6485FC5893DD4A491B320a83DAF4Da1D',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'AI', decimals: 18, addr: AI },
    tickSpacing: 200, gauged: false,
  },
  {
    poolId: pid('uni:WETH/JUGGERNAUT:f10000'),
    label: 'WETH / JUGGERNAUT · 1%', venue: 'uni',
    pool: '0x588b0785f50063260003B7790C42f1eF74902746',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'JUGGERNAUT', decimals: 18, addr: JUGGERNAUT },
    tickSpacing: 200, gauged: false,
  },
  {
    poolId: pid('uni:WETH/POOLS:f10000'),
    label: 'WETH / POOLS · 1%', venue: 'uni',
    pool: '0x18C346687DE02eE8814364148F0825EB7f674D44',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'POOLS', decimals: 18, addr: POOLS_T },
    tickSpacing: 200, gauged: false,
  },
  {
    poolId: pid('uni:WETH/PONS:f3000'),
    label: 'WETH / PONS · 0.3%', venue: 'uni',
    pool: '0xEd50bDeeA8aDC232f159486192a4157281D722ff',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'PONS', decimals: 18, addr: PONS },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: pid('uni:CASHCAT/WETH:f10000'),
    label: 'CASHCAT / WETH · 1%', venue: 'uni',
    pool: '0xA70fc67C9F69da90B63a0e4C05D229954574E313',
    token0: { symbol: 'CASHCAT', decimals: 18, addr: CASHCAT }, token1: { symbol: 'WETH', decimals: 18, addr: WETH },
    tickSpacing: 200, gauged: false,
  },
  {
    poolId: pid('uni:WETH/RVH:f10000'),
    label: 'WETH / RVH · 1%', venue: 'uni',
    pool: '0xfBd1b5e73760B59b65c63Cf8214BFd96EB4f4870',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'RVH', decimals: 18, addr: RVH },
    tickSpacing: 200, gauged: false,
  },
  // Uniswap V4, the first pool (listed 2026-12-02). `pool` is IBEX's facade for it, which answers the V3
  // views; `v4Id` is the pool's id at the PoolManager, which the chart links use.
  {
    poolId: pid('v4:PONS/USDG:f3000'),
    label: 'PONS / USDG · 0.3%', venue: 'v4',
    pool: '0x3D5c32bC2181408bdDADE6d4e256f159062363B3',
    token0: { symbol: 'PONS', decimals: 18, addr: PONS }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 60, gauged: false, v4Id: v4PoolId(PONS, USDG, 3000, 60),
  },
  // Uniswap V4, the first pool of the second adapter (listed 2026-12-04): ETH / USDG 0.05%, no hook. In the
  // pool's key the first currency is native ETH (the zero address), which is what `v4Id` is made from; the
  // vault holds WETH for it, so the page's token0 is WETH and a deposit or a payout is in WETH, never ETH.
  {
    poolId: pid('v4b:ETH/USDG:f500'),
    label: 'WETH / USDG · 0.05%', venue: 'v4',
    pool: '0x87Ec2c1B878c06855b65ED2F012260BEC5D0A06b',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 10, gauged: false, v4Id: v4PoolId('0x0000000000000000000000000000000000000000', USDG, 500, 10),
  },
  // Uniswap V4, the second adapter's second pool (listed 2026-12-05): ETH / USDG with a hook that sets the swap
  // fee (0x800000 in the key: the dynamic-fee flag) and a tick spacing of 1. The hook is a proxy whose owner can
  // change its code and fee settings at any time (docs/design_v4_second_adapter.md 14.8); the keeper watches it.
  {
    poolId: pid('v4b:ETH/USDG:dyn:987e'),
    label: 'WETH / USDG · hook fee', venue: 'v4',
    pool: '0x7E52Aa7F9dFf2D1a17A2baD44C2C162bACc98e30',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 1, gauged: false, hook: '0x987E330F00B79864a07FE81dFaC344D0078ABCC0',
    v4Id: v4PoolId('0x0000000000000000000000000000000000000000', USDG, 0x800000, 1, '0x987E330F00B79864a07FE81dFaC344D0078ABCC0'),
  },
  // Uniswap V4, the third adapter's first pool (owner's choice of 2026-12-07): AMC / USDG 0.1%, no hook, listed by
  // IBEX with addPoolDirect, so it is a curated pool and NOT read by loadCommunityPools. AMC is the AMC Entertainment
  // Robinhood token (0x05a3…222b), which IBEX's price reference does not price: the pool is held to its own recent
  // price (`observed`: the observer's median, the caps). Shown only once net.ts names its facade, observer and index.
  ...(NET.v4ObservedAmc && V4_OBSERVED_ADAPTER ? [{
    poolId: pid('v4o2:AMC/USDG:f1000'),
    label: 'AMC / USDG · 0.1%', venue: 'v4' as Venue,
    pool: NET.v4ObservedAmc.facade,
    token0: { symbol: 'AMC', decimals: 18, addr: AMC }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 10, gauged: false, v4Id: v4PoolId(AMC, USDG, 1000, 10),
    observed: { observer: NET.v4ObservedAmc.observer, index: NET.v4ObservedAmc.index },
  }] : []),
]

// ── Community pools: listed by anyone through ListingFacet.listPool, read from the vault ──────
//
// VAULT_POOLS above is the curated list, built into the page. A community pool exists only on
// chain, so the page reads the vault's own list (communityPoolIds) and each pool's config.
// Everything about such a pool is somebody else's text: the token symbols are whatever the
// token contract answers, and a token may call itself WETH. So:
//  - a symbol is cut to letters, digits and . _ $ - +, 12 characters;
//  - a token whose address is a curated token's gets the curated symbol and decimals;
//  - a token that answers a curated SYMBOL from another address (compared without case or
//    punctuation: "weth", "WETH.", "$UP") is flagged (`lookalike`) and is NEVER shown under
//    that name: it reads "WETH·62b2", the name with four digits of its address. So no code
//    that compares a symbol with 'WETH', 'USDG' or 'UP' can match a community token;
//  - the money paths do not rely on that: what is WETH, USDG or UP is told by ADDRESS (hubOf);
//  - nothing that prices a hub token (fetchHubUsdAt, the WETH/USDG lookups) reads this list:
//    those keep VAULT_POOLS, so no listing can move a price the page shows elsewhere;
//  - each token is read in its own call, with a gas limit and a time limit, so one token that
//    burns its gas cannot hide or stall the others; a pool whose token will not say its decimals is kept
//    (`unread`) so a position in it still shows and withdraws, and is not offered for deposits.

/** Which hub asset is this token, by its ADDRESS: the wrapped ETH the app wraps into, the dollar
 *  token, the UP token. Never by a symbol: a token can call itself anything (Checker on 1ab02bc:
 *  a community token named WETH would have had the wallet's ETH "wrapped" into it). */
export const hubOf = (t: { addr: string }): 'WETH' | 'USDG' | 'UP' | null => {
  const a = t.addr.toLowerCase()
  return a === WETH.toLowerCase() ? 'WETH' : a === USDG.toLowerCase() ? 'USDG' : a === UP_TOKEN.toLowerCase() ? 'UP' : null
}

export const LISTING_ABI = [
  { name: 'communityPoolIdsCount', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { name: 'communityPoolIds', type: 'function', stateMutability: 'view', inputs: [{ type: 'uint256' }], outputs: [{ type: 'bytes32' }] },
  { name: 'listingOpen', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'bool' }] },
  { name: 'listingFee', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { name: 'listingFeeFor', type: 'function', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
  { name: 'listingVenue', type: 'function', stateMutability: 'view', inputs: [{ type: 'address' }],
    outputs: [{ name: 'open', type: 'bool' }, { name: 'rewardAdapter', type: 'address' }] },
  { name: 'poolIdOf', type: 'function', stateMutability: 'pure', inputs: [{ type: 'address' }, { type: 'address' }], outputs: [{ type: 'bytes32' }] },
  { name: 'refreshRewardAdapter', type: 'function', stateMutability: 'nonpayable', inputs: [{ name: 'poolId', type: 'bytes32' }], outputs: [] },
  { name: 'listPool', type: 'function', stateMutability: 'payable',
    inputs: [{ name: 'positionAdapter', type: 'address' }, { name: 'tokenA', type: 'address' }, { name: 'tokenB', type: 'address' }, { name: 'fee', type: 'uint24' }],
    outputs: [{ type: 'bytes32' }] },
] as const
const TOKEN_META_ABI = [
  { name: 'symbol', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] },
  { name: 'decimals', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint8' }] },
] as const

/** The venues' position adapters on mainnet: the address a public listing names, and how a
 *  community pool's venue is told. */
export const VENUE_ADAPTER: Record<V3Venue, `0x${string}`> = {
  up: '0x42e6f1C48e3581998609E368CC4CF2e62c72558f',
  uni: '0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1',
}

const ZERO_ADDR = '0x0000000000000000000000000000000000000000'
/** a token's symbol as the page will print it: letters, digits and . _ $ - + only (no slash,
 *  percent or space: "WETH/USDG" as ONE token's name would read as a pair), at most 12 characters */
export const cleanSymbol = (raw: unknown): string =>
  (typeof raw === 'string' ? raw.slice(0, 256) : '').replace(/[^A-Za-z0-9._$+-]/g, '').slice(0, 12)
/** a symbol without case or punctuation, for telling a copy of a listed name */
const bareSymbol = (sym: string) => sym.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
const shortAddr = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`
const CURATED_TOKENS: Map<string, { symbol: string; decimals: number }> = new Map(
  VAULT_POOLS.flatMap((p) => [p.token0, p.token1]).map((t) => [t.addr.toLowerCase(), { symbol: t.symbol, decimals: t.decimals }]))
/** is this token one the curated pools use (so its symbol on the page is IBEX's, not the token's own word)? */
export const isCuratedToken = (addr: string): boolean => CURATED_TOKENS.has(addr.toLowerCase())
const MARKET_TOKENS = new Set(VAULT_POOLS.filter((p) => !p.observed).flatMap((p) => [p.token0.addr.toLowerCase(), p.token1.addr.toLowerCase()]))
/** is this token in a curated pool that is held to the market (not only in one priced by its own recent trading)? */
export const hasMarketToken = (addr: string): boolean => MARKET_TOKENS.has(addr.toLowerCase())
const CURATED_SYMBOLS = new Set([...CURATED_TOKENS.values()].map((t) => bareSymbol(t.symbol)).concat(['WETH', 'USDG', 'UP', 'ETH', 'USD']))
/** How a token that is NOT a curated one is named on the page, from what it calls itself: its
 *  cleaned symbol, or, when that copies a listed name, the name with four digits of its address. */
export function communitySymbol(addr: string, raw: unknown): { symbol: string; lookalike: boolean } {
  const clean = cleanSymbol(raw)
  if (!clean) return { symbol: shortAddr(addr), lookalike: false }
  if (CURATED_SYMBOLS.has(bareSymbol(clean))) return { symbol: `${clean.slice(0, 7)}·${addr.slice(2, 6)}`, lookalike: true }
  return { symbol: clean, lookalike: false }
}
/** token metadata already read, by lower-case address: a token is asked once per page load */
const tokenMeta = new Map<string, { symbol: string; decimals: number | null; lookalike: boolean }>()
// ...and once per browser: what a token ANSWERED is kept in localStorage, so a later visit does
// not ask every token of every community pool again (Auditor, 2026-11-30). Only the token's own
// cleaned word and its decimals are kept; the name shown is worked out again from them on every
// load, so a copy of a listed name is still marked. A token that later changes its answer keeps
// the old one here: its decimals do not change what the vault pays, only how amounts are shown.
const TOKEN_ANSWERS_KEY = 'ibex.community.tokens.v1'
const TOKEN_ANSWERS_MAX = 2000
// lower-case address -> [the token's cleaned word, decimals, the address as the vault spells it]
let tokenAnswers: Record<string, [string, number, string]> = {}
try {
  const kept = JSON.parse(localStorage.getItem(TOKEN_ANSWERS_KEY) ?? '{}') as unknown
  if (kept && typeof kept === 'object' && !Array.isArray(kept)) {
    for (const [a, v] of Object.entries(kept as Record<string, unknown>).slice(0, TOKEN_ANSWERS_MAX)) {
      if (!/^0x[0-9a-f]{40}$/.test(a) || !Array.isArray(v) || typeof v[0] !== 'string') continue
      const d = v[1]
      if (typeof d !== 'number' || !Number.isInteger(d) || d < 0 || d > 36 || CURATED_TOKENS.has(a)) continue
      // the name is built from the address in the vault's own spelling, as on a fresh read
      const spelt = typeof v[2] === 'string' && v[2].toLowerCase() === a ? v[2] : a
      tokenAnswers[a] = [cleanSymbol(v[0]), d, spelt]
      tokenMeta.set(a, { ...communitySymbol(spelt, v[0]), decimals: d })
    }
  }
} catch { tokenAnswers = {} }
function keepTokenAnswer(addr: string, sym: unknown, decimals: number) {
  if (Object.keys(tokenAnswers).length >= TOKEN_ANSWERS_MAX) return
  tokenAnswers[addr.toLowerCase()] = [cleanSymbol(sym), decimals, addr]
  try { localStorage.setItem(TOKEN_ANSWERS_KEY, JSON.stringify(tokenAnswers)) } catch { /* no storage: asked again next visit */ }
}

/** Is public listing open right now (the vault's own answer)? null when the chain did not
 *  answer or the vault has no listing facet. */
export async function fetchListingState(): Promise<boolean | null> {
  try { return await client.readContract({ address: VAULT2, abi: LISTING_ABI, functionName: 'listingOpen' }) === true }
  catch { return null }
}
/** Can the public list Uniswap V4 pools right now (the vault's own answer for IBEX's V4 adapter)?
 *  Anything but a clear yes is a no: the pages then keep the text that names two exchanges. */
export async function fetchV4ListingOpen(): Promise<boolean> {
  if (!V4_ADAPTER) return false
  // asked twice: one read that did not come back must not make the pages say V4 pools cannot be listed
  for (let i = 0; i < 2; i++) {
    try {
      const v = await client.readContract({ address: VAULT2, abi: LISTING_ABI, functionName: 'listingVenue', args: [V4_ADAPTER] }) as readonly unknown[]
      return v[0] === true
    } catch { if (i === 0) await new Promise((r) => setTimeout(r, 1500)) }
  }
  return false
}
/** Can the public list pools of the SECOND V4 adapter (a hook, native ETH, a fee the hook sets) right now? The
 *  vault's own answer, asked twice as above: true, false, or null when neither read answered. */
export async function fetchV4HookListingState(): Promise<boolean | null> {
  if (!V4_HOOK_ADAPTER) return false
  for (let i = 0; i < 2; i++) {
    try {
      const v = await client.readContract({ address: VAULT2, abi: LISTING_ABI, functionName: 'listingVenue', args: [V4_HOOK_ADAPTER] }) as readonly unknown[]
      return v[0] === true
    } catch { if (i === 0) await new Promise((r) => setTimeout(r, 1500)) }
  }
  return null
}
/** The same for the third V4 adapter (observed pools): false while it is not deployed (no address). */
export async function fetchV4ObservedListingState(): Promise<boolean | null> {
  if (!V4_OBSERVED_ADAPTER) return false
  for (let i = 0; i < 2; i++) {
    try {
      const v = await client.readContract({ address: VAULT2, abi: LISTING_ABI, functionName: 'listingVenue', args: [V4_OBSERVED_ADAPTER] }) as readonly unknown[]
      return v[0] === true
    } catch { if (i === 0) await new Promise((r) => setTimeout(r, 1500)) }
  }
  return null
}
/** ...as a yes or no: anything but a clear yes is a no, and the pages keep today's text. */
export const fetchV4HookListingOpen = async (): Promise<boolean> => (await fetchV4HookListingState()) === true
/** ...as a yes or no: anything but a clear yes offers no listing form. */
export const fetchListingOpen = async (): Promise<boolean> => (await fetchListingState()) === true

/** Call a contract nobody at IBEX reviewed (a community token) and survive it: its own eth_call
 *  with a gas limit, raced against a timer. One such contract in a shared multicall fails every
 *  read packed with it, and on a node with a high call-gas ceiling holds the read as long as it
 *  likes. undefined = no answer (reverted, out of gas, too slow, undecodable, or the RPC). */
export async function readUntrusted(req: { address: `0x${string}`; abi: Abi; functionName: string; args?: readonly unknown[] },
  gas = 200_000n, ms = 8_000): Promise<unknown> {
  try {
    const r = await Promise.race([
      client.call({ to: req.address, data: encodeFunctionData(req as never), gas }),
      new Promise<never>((_, no) => setTimeout(() => no(new Error('timeout')), ms)),
    ])
    return r.data ? decodeFunctionResult({ ...req, data: r.data } as never) : undefined
  } catch { return undefined }
}

/** Would ListingFacet.refreshRewardAdapter go through for this pool right now? True only for a
 *  public pool that was listed before its gauge existed and whose gauge is live now (the vault
 *  decides; it reverts NothingToUpdate otherwise). A simulated call with a gas and a time limit;
 *  any failure, the chain not answering included, is "no". */
export async function canRefreshGauge(poolId: `0x${string}`): Promise<boolean> {
  try {
    await Promise.race([
      client.call({ to: VAULT2, data: encodeFunctionData({ abi: LISTING_ABI, functionName: 'refreshRewardAdapter', args: [poolId] }), gas: 1_500_000n }),
      new Promise<never>((_, no) => setTimeout(() => no(new Error('timeout')), 8_000)),
    ])
    return true
  } catch { return false }
}

let communityList: VaultPool[] = []
/** the community pool ids read so far, in the vault's order */
let communityIds: `0x${string}`[] = []
let everyPool: VaultPool[] = VAULT_POOLS
let communityAt = 0
let communityLoad: Promise<VaultPool[]> | null = null
let communityTried = false
/** true once the community list has ANSWERED (not merely been tried): until then a position whose pool the
 *  page does not know may be in a community pool not read yet */
let communityAnswered = false
const poolSubs = new Set<() => void>()
/** for useSyncExternalStore: called when the community list changed */
export const subscribePools = (f: () => void) => { poolSubs.add(f); return () => { poolSubs.delete(f) } }
/** the curated pools, then the community pools read so far (the same array until the list changes) */
export const allPools = (): VaultPool[] => everyPool
export const communityPools = (): VaultPool[] => communityList
/** true once the first read of the community list has ended, answered or not: until then a
 *  pool id the page does not know may still be a community pool */
export const poolsSettled = (): boolean => communityTried
export const poolsAnswered = (): boolean => communityAnswered
/** a pool by its id, curated or community; undefined while a community list has not arrived */
export const findPool = (poolId: string): VaultPool | undefined => {
  const k = poolId.toLowerCase()
  return everyPool.find((p) => p.poolId.toLowerCase() === k)
}

/** Read the vault's community pools. A pool whose config, venue or token decimals cannot be
 *  read is left out rather than guessed. Removed pools stay in (active: false): a position in
 *  one must still be shown and withdrawn. A vault without the listing facet answers nothing:
 *  an empty list. Cached for a minute; `force` re-reads. Never throws. */
export function loadCommunityPools(force = false): Promise<VaultPool[]> {
  if (communityLoad) return communityLoad
  if (!force && communityAt && Date.now() - communityAt < 60_000) return Promise.resolve(communityList)
  communityLoad = (async () => {
    try {
      const v = { address: VAULT2, abi: LISTING_ABI } as const
      const n = Number(await client.readContract({ ...v, functionName: 'communityPoolIdsCount' }))
      // the list only grows and an id never changes, so only the ids past the ones already
      // read are asked for (Auditor, 2026-11-30: every read of the list asked for all of them)
      if (n < communityIds.length) communityIds = []
      if (n > communityIds.length) {
        const more = await client.multicall({
          contracts: Array.from({ length: n - communityIds.length }, (_, i) => ({ ...v, functionName: 'communityPoolIds', args: [BigInt(communityIds.length + i)] } as const)),
          allowFailure: false,
        }) as `0x${string}`[]
        communityIds = [...communityIds, ...more]
      }
      const ids = communityIds
      const cfgs = ids.length === 0 ? [] : await client.multicall({
        contracts: ids.map((id) => ({ address: VAULT2, abi: VAULT_ABI, functionName: 'approvedPools', args: [id] } as const)),
        allowFailure: true,
      })
      const tokens = new Set<string>()
      cfgs.forEach((c) => { if (c.status === 'success') { tokens.add((c.result as readonly unknown[])[1] as string); tokens.add((c.result as readonly unknown[])[2] as string) } })
      const need = [...tokens].filter((t) => !CURATED_TOKENS.has(t.toLowerCase()) && !tokenMeta.has(t.toLowerCase()))
      const unreadNow = new Map<string, { symbol: string; decimals: number | null; lookalike: boolean }>()
      // Each token is asked ALONE, with a gas limit and a time limit: a token's symbol() or
      // decimals() is somebody else's code. In a shared multicall one token that burns its gas
      // fails every read packed with it, and on a node with a high call-gas ceiling it holds the
      // whole read for as long as it likes (tried on a fork: the list never came back). An
      // ANSWER is kept for the page load; a read that failed may be the RPC and not the token,
      // so it is asked again on the next read of the list (Checker on 1ab02bc and d5555e5).
      const ask = (t: string, functionName: 'symbol' | 'decimals') =>
        readUntrusted({ address: t as `0x${string}`, abi: TOKEN_META_ABI as unknown as Abi, functionName })
      for (let i = 0; i < need.length; i += 8) {
        await Promise.all(need.slice(i, i + 8).map(async (t) => {
          const [sym, dec] = await Promise.all([ask(t, 'symbol'), ask(t, 'decimals')])
          const d = dec === undefined ? NaN : Number(dec)
          const named = communitySymbol(t, sym)
          const decimals = Number.isInteger(d) && d >= 0 && d <= 36 ? d : null
          if (decimals !== null) {
            tokenMeta.set(t.toLowerCase(), { ...named, decimals })
            // kept in the browser only when the symbol read answered too: a read that timed out once
            // must not leave the token without a name on every later visit (Checker on 82a65ef)
            if (sym !== undefined) keepTokenAnswer(t, sym, decimals)
          }
          else unreadNow.set(t.toLowerCase(), { ...named, decimals })
        }))
      }
      const tok = (a: string) => {
        const c = CURATED_TOKENS.get(a.toLowerCase())
        if (c) return { symbol: c.symbol, decimals: c.decimals, addr: a as `0x${string}`, lookalike: false, unread: false }
        const m = tokenMeta.get(a.toLowerCase()) ?? unreadNow.get(a.toLowerCase())
        // no decimals: 18 is assumed so the pool can still be shown and a position in it withdrawn;
        // `unread` says so on the page and takes the pool out of what is offered for deposits
        return m ? { symbol: m.symbol, decimals: m.decimals ?? 18, addr: a as `0x${string}`, lookalike: m.lookalike, unread: m.decimals === null } : null
      }
      const curatedIds = new Set(VAULT_POOLS.map((p) => p.poolId.toLowerCase()))
      // the facades of the V4 pools in the list (IBEX's own contracts, made by an adapter): fee and pool id, and on
      // the second adapter the pool's hook and whether the hook sets the fee
      const facades = cfgs.flatMap((c) => {
        if (c.status !== 'success') return []
        const r = c.result as readonly unknown[]
        // the third adapter's facades answer what the second's do (hook, fee kind), and name their observer
        const observed = isObservedAdapter(String(r[6]))
        const second = observed || (!!V4_HOOK_ADAPTER && String(r[6]).toLowerCase() === V4_HOOK_ADAPTER.toLowerCase())
        return isV4Adapter(String(r[6])) ? [{ f: r[0] as `0x${string}`, second, observed }] : []
      })
      const facadeKeys = new Map<string, { fee: number; v4Id: `0x${string}`; dynamic: boolean; hook?: `0x${string}`; observer?: `0x${string}` }>()
      if (facades.length) {
        const got = await client.multicall({
          contracts: facades.flatMap(({ f }) => [
            { address: f, abi: FACADE_KEY_ABI, functionName: 'fee' } as const,
            { address: f, abi: FACADE_KEY_ABI, functionName: 'poolId' } as const,
            { address: f, abi: FACADE_HOOK_ABI, functionName: 'hooks' } as const,
            { address: f, abi: FACADE_HOOK_ABI, functionName: 'dynamicFee' } as const,
            { address: f, abi: FACADE_OBSERVED_ABI, functionName: 'observer' } as const,
          ]),
          allowFailure: true,
        })
        facades.forEach(({ f, second, observed }, i) => {
          const [fee, pid, hk, dyn, obs] = got.slice(5 * i, 5 * i + 5)
          if (fee.status !== 'success' || pid.status !== 'success') return
          // a facade of the second adapter that did not say its hook or its fee kind is left out, not guessed
          // (the first adapter's facades have neither: no hook, a fixed fee)
          if (second && (hk.status !== 'success' || dyn.status !== 'success')) return
          // an observed pool whose facade did not name its observer is left out: it could only be priced wrong
          if (observed && (obs.status !== 'success' || String(obs.result).toLowerCase() === ZERO_ADDR)) return
          const hook = second && String(hk.result).toLowerCase() !== ZERO_ADDR ? hk.result as `0x${string}` : undefined
          facadeKeys.set(f.toLowerCase(), { fee: Number(fee.result), v4Id: pid.result as `0x${string}`, dynamic: second && dyn.result === true, ...(hook ? { hook } : {}),
            ...(observed ? { observer: obs.result as `0x${string}` } : {}) })
        })
      }
      // A call that failed is not an answer (Auditor, full sweep 5): with allowFailure a batch that hit 429s on
      // every RPC comes back as failed calls, not a throw, and dropping those pools took a position's card and
      // its Withdraw button away. A pool that was shown before and is unread now keeps its last entry.
      if (ids.length > 0 && cfgs.every((c) => c.status !== 'success')) throw new Error('no pool of the list answered')
      const before = new Map(communityList.map((p) => [p.poolId.toLowerCase(), p]))
      const out: VaultPool[] = []
      ids.forEach((id, i) => {
        const c = cfgs[i]
        if (curatedIds.has(id.toLowerCase())) return
        const kept = before.get(id.toLowerCase())
        if (c.status !== 'success') { if (kept) out.push(kept); return }
        const [pool, t0, t1, fee, spacing, active, adapter, reward] = c.result as readonly [`0x${string}`, string, string, number, number, boolean, string, string]
        const venue: Venue | null = adapter.toLowerCase() === VENUE_ADAPTER.up.toLowerCase() ? 'up'
          : adapter.toLowerCase() === VENUE_ADAPTER.uni.toLowerCase() ? 'uni'
          : isV4Adapter(adapter) ? 'v4' : null
        const a = tok(t0), b = tok(t1)
        if (!venue || !a || !b || pool.toLowerCase() === ZERO_ADDR || !(Number(spacing) > 0)) return
        // a V4 pool: the vault's fee slot holds the adapter's index, so the fee and the pool's id at the
        // PoolManager come from the facade. One whose facade did not answer is never guessed: it keeps its last
        // entry, with what the vault says NOW (a removal must show), or is left out if it has none yet.
        const key = venue === 'v4' ? facadeKeys.get(pool.toLowerCase()) : undefined
        if (venue === 'v4' && !key) { if (kept) out.push({ ...kept, active, gauged: reward.toLowerCase() !== ZERO_ADDR }); return }
        out.push({
          poolId: id, venue, pool, ...(key ? { v4Id: key.v4Id } : {}), ...(key?.hook ? { hook: key.hook } : {}),
          // the vault's fee slot on the third adapter is its registry index, what the caps key the pool by
          ...(key?.observer ? { observed: { observer: key.observer, index: Number(fee) } } : {}),
          // Uniswap names a pool by its fee tier (a fee the hook sets has none: "hook fee", as on the pool IBEX
          // lists); the up. venue by its tick spacing. Native ETH is WETH here: the vault's record holds WETH
          label: `${a.symbol} / ${b.symbol} · ${key ? (key.dynamic ? 'hook fee' : `${key.fee / 10000}%`) : venue === 'uni' ? `${Number(fee) / 10000}%` : `spacing ${Number(spacing)}`}`,
          token0: { symbol: a.symbol, decimals: a.decimals, addr: a.addr },
          token1: { symbol: b.symbol, decimals: b.decimals, addr: b.addr },
          tickSpacing: Number(spacing), gauged: reward.toLowerCase() !== ZERO_ADDR,
          community: true, active, lookalike: a.lookalike || b.lookalike, unread: a.unread || b.unread,
        })
      })
      const same = out.length === communityList.length && out.every((p, i) => {
        const q = communityList[i]
        return q.poolId === p.poolId && q.active === p.active && q.gauged === p.gauged && q.label === p.label && q.unread === p.unread && q.hook === p.hook
          && q.observed?.observer === p.observed?.observer
      })
      communityAt = Date.now()
      if (!communityAnswered) { communityAnswered = true; if (same) poolSubs.forEach((f) => f()) }
      if (!same) {
        communityList = out
        everyPool = out.length ? [...VAULT_POOLS, ...out] : VAULT_POOLS
        poolSubs.forEach((f) => f())
      }
    } catch { /* the chain did not answer: keep what we had */ }
    communityLoad = null
    if (!communityTried) { communityTried = true; poolSubs.forEach((f) => f()) }
    return communityList
  })()
  return communityLoad
}

export interface VaultPosition {
  /** the key every action takes: the V2 position id */
  id: bigint
  /** the range's NFT id — what the NFPM and the gauge key off */
  tokenId: bigint
  poolId: `0x${string}`
  owner: `0x${string}`
  widthBps: number
  tickLower: number
  tickUpper: number
  autoSnuggle: boolean
  autoCompound: boolean
  delaySec: number
  outOfRangeSince: number
  rebalances: number
  depositedAt: number
  cumulativeFees0: bigint
  cumulativeFees1: bigint
  cumulativeRewards: bigint
  /** UP accrued in the gauge but not yet claimed (0n on non-gauged pools) */
  pendingUp: bigint
  /** false when the gauge does not know this position — the deposit-time
   *  stake failed and it is earning no emissions (audit 2026-09-07) */
  staked: boolean
  /** V2: false when the owner chose swap fees over emissions (setStaking / deposit flag);
   *  undefined on V1, and on V2 when the read failed — an UNKNOWN choice, not "staking" (gate 2 2026-09-17) */
  stakingEnabled?: boolean
  /** V2, unstaked ranges: swap fees sitting in the NFT, not yet collected (a static collect) */
  accrued0?: bigint; accrued1?: bigint
  liquidity?: bigint
  /** V2: the position's shape (STRATEGY_*); V1 is always spot */
  strategy: number
  /** V2 shapes: every range of the group. tickLower/tickUpper above are then
   *  the band the keeper judges (a curve's core, a bid-ask's flank union). A
   *  weight of 0 marks a tail: surplus the shape could not take, parked
   *  against the price by a rebalance. */
  ranges?: PositionRange[]
  /** limit orders: settle to the wallet once fully crossed / after expiry (0 = none) */
  closeOnFill?: boolean
  expiry?: number
  sellSide?: boolean
  /** limit orders (cut #4) and spot bands (the panic sell, cut #5): past this tick on TWAP and
   *  spot the keeper closes the position and sells what it holds of the guarded token to the
   *  pair's other token within slippageBps. `sellToken0` says which token the stop guards
   *  (below the band = token0); unknown under cut #4's layout, where only limit orders carry one */
  stop?: { tick: number; slippageBps: number; sellToken0?: boolean }
}

export interface PositionRange {
  tokenId: bigint; lower: number; upper: number; weightBps: number; manager: `0x${string}`
  liquidity?: bigint
  staked: boolean
  pendingUp: bigint
}

/** What a position holds at `tick`, both tokens in raw units: one range for
 *  V1 and V2 spot, every range summed for a shape. Null while any range's
 *  liquidity read is missing. */
export function positionHoldings(p: VaultPosition, tick: number): { amount0: number; amount1: number } | null {
  if (p.ranges) {
    let amount0 = 0, amount1 = 0
    for (const r of p.ranges) {
      if (r.liquidity === undefined) return null
      const a = positionAmounts(r.liquidity, tick, r.lower, r.upper)
      amount0 += a.amount0; amount1 += a.amount1
    }
    return { amount0, amount1 }
  }
  if (p.liquidity === undefined) return null
  return positionAmounts(p.liquidity, tick, p.tickLower, p.tickUpper)
}

/** All vault positions owned by `who`, newest first. Enumerates the vault's
 *  own per-user index, so it never depends on NFT custody (positions live in
 *  the gauge while staked). Enumeration runs in multicall chunks: a failed
 *  slot is the index's out-of-bounds revert (the end), while a transport
 *  failure throws to the caller — a flaky RPC must never masquerade as an
 *  empty account. Cap matches the vault's own 500-per-user limit. */
export async function fetchVaultPositions(who: `0x${string}`): Promise<VaultPosition[]> {
  // a position may sit in a community pool: the venue and the gauge are looked up in the merged list
  await loadCommunityPools()
  return fetchV2Positions(who)
}

/** A pool's position adapter, as the vault holds it (asked once per pool and page load). */
const poolAdapters = new Map<string, Promise<`0x${string}`>>()
function poolAdapter(poolId: `0x${string}`): Promise<`0x${string}`> {
  const k = poolId.toLowerCase()
  let got = poolAdapters.get(k)
  if (!got) {
    got = client.readContract({ address: VAULT2, abi: VAULT_ABI, functionName: 'approvedPools', args: [poolId] })
      .then((r) => (r as readonly unknown[])[6] as `0x${string}`)
    got.catch(() => poolAdapters.delete(k))      // a failed read is asked again next time
    poolAdapters.set(k, got)
  }
  return got
}

/** Liquidity of each range NFT, read on the manager of its venue. tokenIds are
 *  per-NFPM: a uni-venue id resolved on the wrong manager returns a STRANGER's
 *  liquidity, not an error. */
async function fetchLiquidity(entries: { poolId: string; tokenId: bigint; manager?: `0x${string}` }[]): Promise<(bigint | undefined)[]> {
  if (!entries.length) return []
  const liq = await client.multicall({
    contracts: entries.map((e) => {
      // V2 records the manager each range was minted on; V1 is inferred from the venue
      const vp = findPool(e.poolId)
      // a V4 range lives on the V4 PositionManager, which has no positions(): its liquidity has a read of its own
      if (isV4Manager(e.manager)) return { address: e.manager!, abi: V4_POSM_ABI, functionName: 'getPositionLiquidity', args: [e.tokenId] } as const
      return { address: e.manager ?? (vp?.venue === 'uni' ? UNI_NFPM : UP_NFPM),
               abi: NFPM_MIN_ABI, functionName: 'positions', args: [e.tokenId] } as const
    }),
    allowFailure: true,
  })
  return liq.map((l, i) => l.status !== 'success' ? undefined
    : isV4Manager(entries[i].manager) ? (l.result as bigint) : ((l.result as readonly unknown[])[7] as bigint))
}

/** Unclaimed gauge UP rides along with every position so the row, not just the
 *  PnL panel, shows income from day one (2026-09-02: a fresh position read
 *  "earned 0" while the gauge already held 0.011 UP for it). */
async function attachPendingUp(positions: VaultPosition[]) {
  await Promise.all(positions.map(async (pos) => {
    const vp = findPool(pos.poolId)
    if (!vp) return
    const vault = VAULT2
    if (pos.ranges) {
      // a shape: every range is its own stake; the group's UP is their sum and
      // the group counts as staked only when each of them is
      await Promise.all(pos.ranges.map(async (r) => {
        const got = await fetchPendingUp(vp, r.tokenId, vault)
        r.pendingUp = got ?? 0n
        r.staked = got !== null
      }))
      pos.pendingUp = pos.ranges.reduce((s, r) => s + r.pendingUp, 0n)
      pos.staked = pos.ranges.every((r) => r.staked)
      return
    }
    const r = await fetchPendingUp(vp, pos.tokenId, vault)
    pos.pendingUp = r ?? 0n
    pos.staked = r !== null
  }))
}

type V2Range = { tokenId: bigint; lower: number; upper: number; weightBps: number; manager: `0x${string}` }
type V2Position = {
  owner: `0x${string}`; poolId: `0x${string}`; strategy: number; rangeWidthBps: number; rebalanceDelay: bigint
  autoSnuggle: boolean; autoCompound: boolean; closeOnFill: boolean; expiry: bigint; outOfRangeSince: bigint
  depositTimestamp: bigint; totalRebalances: number; lastRebalanceTime: number
  cumulativeFees0: bigint; cumulativeFees1: bigint; cumulativeRewards: bigint; sellSide: boolean; ranges: readonly V2Range[]
}

/** The band the diamond's keeper judges: the one range (spot, limit), the core
 *  (a curve's ranges[0]) or the flanks' union (bid-ask). Tails (weight 0) are
 *  never the band — KeeperFacet._band, mirrored. */
function groupBand(strategy: number, ranges: readonly { lower: number; upper: number; weightBps: number }[]): [number, number] {
  const shape = ranges.filter((r) => r.weightBps !== 0)
  const use = shape.length ? shape : ranges
  const lower = Number(use[0].lower)
  const upper = Number(strategy === STRATEGY_BIDASK ? use[use.length - 1].upper : use[0].upper)
  return [lower, upper]
}

/** The user's V2 positions, every shape: one card per position, the group is
 *  the unit (the ranges ride along for the chart and the per-range list). A
 *  position with no range left (a limit already settled) is not shown. */
async function fetchV2Positions(who: `0x${string}`): Promise<VaultPosition[]> {
  const vault = VAULT2
  const ids = [...(await client.readContract({ address: vault, abi: VAULT2_ABI, functionName: 'userPositions', args: [who] }) as readonly bigint[])]
  if (!ids.length) return []
  const rows = await client.multicall({
    contracts: ids.map((id) => ({ address: vault, abi: VAULT2_ABI, functionName: 'getPosition', args: [id] } as const)),
    allowFailure: false,
  })
  const kept: { id: bigint; p: V2Position }[] = []
  rows.forEach((r, i) => {
    const p = r as unknown as V2Position
    if (p.ranges.length >= 1) kept.push({ id: ids[i], p })
  })
  // one liquidity read per range, all positions in one multicall
  const flat = kept.flatMap(({ p }) => p.ranges.map((r) => ({ poolId: p.poolId, tokenId: r.tokenId, manager: r.manager })))
  const liq = await fetchLiquidity(flat)
  // the emissions-or-fees choice: one view per position. A failed read is UNKNOWN, never
  // "staking" — the card then offers no stake / switch / claim-fees button rather than one
  // that reverses a choice it cannot see (gate 2 2026-09-17). `satisfies` fails the build
  // if the name ever leaves VAULT2_ABI again.
  const choice = await client.multicall({
    contracts: kept.map(({ id }) => ({ address: vault, abi: VAULT2_ABI, functionName: 'stakingEnabled' satisfies (typeof VAULT2_ABI)[number]['name'], args: [id] } as const)),
    allowFailure: true,
  })
  const enabled = choice.map((c) => c.status === 'success' ? (c.result as boolean) : undefined)
  // the stops on limit orders (cut #4) and spot bands (the panic sell, cut #5): one raw call
  // each, decoded by length — two words under cut #4's layout, three (with the guarded side)
  // under cut #5's — so the page reads both before and after that cut. A failed read is "no stop".
  const stoppable = kept.filter(({ p }) => p.strategy === STRATEGY_LIMIT || p.strategy === STRATEGY_SPOT)
  const stops = new Map<bigint, { tick: number; slippageBps: number; sellToken0?: boolean }>()
  await Promise.all(stoppable.map(async ({ id }) => {
    try {
      const { data } = await client.call({ to: vault, data: `${GET_STOP_SEL}${id.toString(16).padStart(64, '0')}` as `0x${string}` })
      if (!data || data.length < 2 + 128) return
      const tick = Number(BigInt.asIntN(256, BigInt(`0x${data.slice(2, 66)}`)))
      const slippageBps = Number(BigInt(`0x${data.slice(66, 130)}`))
      const sellToken0 = data.length >= 2 + 192 ? BigInt(`0x${data.slice(130, 194)}`) !== 0n : undefined
      if (slippageBps) stops.set(id, { tick, slippageBps, sellToken0 })
    } catch { /* no getStop on the diamond yet, or a transport error: no stop shown */ }
  }))
  // fees accruing inside an unstaked range: a static collect as the diamond (the NFT owner).
  // On a pool without a gauge the range is never staked whatever stakingEnabled says (it
  // reads !noStake, true by default), so its fees sit in the NFT too — the owner's uni
  // WALLET/WETH band showed "accruing" nothing for three hours of $13/day (2026-10-04)
  const accrued = await Promise.all(kept.map(async ({ p }, i) => {
    const gauged = findPool(p.poolId)?.gauged ?? true
    if (enabled[i] !== false && gauged) return null
    let a0 = 0n, a1 = 0n
    for (const r of p.ranges) {
      try {
        // a collect runs the pool's two tokens' own transfer code: a gas limit and a timer, so a
        // community token that burns gas there cannot hold the whole position list (Auditor pass 2)
        // on V4 the vault collects through IBEX's adapter (the fees of a range are paid out to
        // the adapter and passed on): the adapter the vault itself names for the pool. A read of
        // it that fails throws, and the range is shown as nothing accrued, like any failed quote.
        const v4Adapter = isV4Manager(r.manager) ? await poolAdapter(p.poolId) : null
        const { result } = await Promise.race([
          v4Adapter
            ? client.simulateContract({ address: v4Adapter, abi: V4_ADAPTER_ABI, functionName: 'collect', account: vault, gas: 3_000_000n, args: [r.tokenId, vault] })
            : client.simulateContract({
            address: r.manager, abi: NFPM_COLLECT_ABI, functionName: 'collect', account: vault, gas: 3_000_000n,
            args: [{ tokenId: r.tokenId, recipient: vault, amount0Max: MAX_U128, amount1Max: MAX_U128 }],
          }),
          new Promise<never>((_, no) => setTimeout(() => no(new Error('timeout')), 6_000)),
        ])
        a0 += result[0]; a1 += result[1]
      } catch { /* a range the manager refuses to quote: shown as nothing accrued */ }
    }
    return [a0, a1] as const
  }))
  let k = 0
  const positions: VaultPosition[] = kept.map(({ id, p }, i) => {
    const ranges: PositionRange[] = p.ranges.map((r) => ({
      tokenId: r.tokenId, lower: Number(r.lower), upper: Number(r.upper), weightBps: Number(r.weightBps), manager: r.manager,
      liquidity: liq[k++], staked: true, pendingUp: 0n,
    }))
    const [tickLower, tickUpper] = groupBand(p.strategy, ranges)
    const spot = p.strategy === STRATEGY_SPOT
    return {
      id,
      tokenId: ranges[0].tokenId, poolId: p.poolId, owner: p.owner,
      widthBps: Number(p.rangeWidthBps), tickLower, tickUpper,
      autoSnuggle: p.autoSnuggle, autoCompound: p.autoCompound,
      delaySec: Number(p.rebalanceDelay), outOfRangeSince: Number(p.outOfRangeSince), rebalances: Number(p.totalRebalances),
      depositedAt: Number(p.depositTimestamp),
      cumulativeFees0: p.cumulativeFees0, cumulativeFees1: p.cumulativeFees1, cumulativeRewards: p.cumulativeRewards,
      pendingUp: 0n,
      staked: enabled[i] ?? true,
      stakingEnabled: enabled[i],
      accrued0: accrued[i]?.[0], accrued1: accrued[i]?.[1],
      liquidity: spot ? ranges[0].liquidity : undefined,
      strategy: p.strategy,
      // a spot position keeps V1's single-range reads (liquidity, tokenId); a
      // shape carries its ranges and every holdings figure sums over them
      ranges: spot ? undefined : ranges,
      closeOnFill: p.closeOnFill, expiry: Number(p.expiry), sellSide: p.sellSide,
      stop: stops.get(id),
    }
  }).reverse()
  await attachPendingUp(positions)
  return positions
}

/** Where every position write and every new deposit goes: the diamond. */
export const DEPOSIT_VAULT: `0x${string}` = VAULT2

/** Gas tank state for a user on the V2 gas bank: balance, floor, and whether
 *  keeping is paused. */
export async function fetchTank(who: `0x${string}`, bank: `0x${string}` = GAS_BANK2) {
  const [bal, floor] = await client.multicall({
    contracts: [
      { address: bank, abi: GAS_BANK_ABI, functionName: 'tank', args: [who] },
      { address: bank, abi: GAS_BANK_ABI, functionName: 'MIN_TANK_WEI' },
    ],
    allowFailure: false,
  })
  return { balance: bal as bigint, floor: floor as bigint, active: (bal as bigint) >= (floor as bigint) }
}

/** Amounts a position currently holds, from liquidity and the range.
 *  Mirrors up_keeper/tickmath.position_amounts. */
export function positionAmounts(liquidity: bigint, tick: number, lower: number, upper: number) {
  const L = Number(liquidity)
  const sq = (t: number) => Math.pow(1.0001, t / 2)
  const [sp, sa, sb] = [sq(tick), sq(lower), sq(upper)]
  if (tick < lower) return { amount0: L * (1 / sa - 1 / sb), amount1: 0 }
  if (tick >= upper) return { amount0: 0, amount1: L * (sb - sa) }
  return { amount0: L * (1 / sp - 1 / sb), amount1: L * (sp - sa) }
}

export const tickToPrice = (tick: number, dec0: number, dec1: number) =>
  Math.pow(1.0001, tick) * Math.pow(10, dec0 - dec1)
/** The inverse, for a price typed in the SHOWN orientation: the tick (floored) whose
 *  price is at most it. Null when the price is not a positive number. */
export const shownPriceToTick = (vp: VaultPool, shown: number): number | null => {
  if (!(shown > 0) || !Number.isFinite(shown)) return null
  const price10 = quoteInToken0(vp) ? 1 / shown : shown
  return Math.floor(Math.log(price10 / Math.pow(10, vp.token0.decimals - vp.token1.decimals)) / Math.log(1.0001))
}
/** The stop's slippage bounds, as the diamond enforces them (StrategyFacet MIN/MAX_STOP_SLIPPAGE_BPS). */
export const STOP_SLIPPAGE_MIN_BPS = 10
export const STOP_SLIPPAGE_MAX_BPS = 1000
/** The panic sell's fixed allowance in simple mode (and the form's default elsewhere). */
export const STOP_DEFAULT_BPS = 300
const GET_STOP_SEL = `0x${keccak256(toBytes('getStop(uint256)')).slice(2, 10)}` as `0x${string}`

/** Which way round a pool's price reads naturally (2026-09-07): quote in the
 *  more money-like token — USDG over WETH over anything else. A pool whose
 *  token0 is the natural quote (WETH/AI: AI per WETH is the raw order) is
 *  shown inverted, as WETH per AI, which is how DexScreener and every trader
 *  reads it; the raw order made a 9x rally in AI look like a collapse. */
const QUOTE_RANK: Record<string, number> = { USDG: 2, WETH: 1 }
/** the rank of a token as a quote, by its ADDRESS (a token named USDG is not the dollar token) */
const quoteRank = (t: { addr: string }) => QUOTE_RANK[hubOf(t) ?? ''] ?? 0
export const quoteInToken0 = (vp: VaultPool): boolean => quoteRank(vp.token0) > quoteRank(vp.token1)
/** raw token1-per-token0 price -> the price as shown */
export const shownPrice = (vp: VaultPool, price10: number): number => quoteInToken0(vp) && price10 > 0 ? 1 / price10 : price10
/** Robinhood's tokenized stocks and ETFs among the listed tokens — the keeper's
 *  STOCK_TOKENS set (up_keeper/vaultkeeper.py), kept in step by hand when a
 *  stock pool is listed. The keeper has NO quiet window for them (off since
 *  2026-09-03, re-measured 2026-10-04 over 15 days: the mean 5-minute price move
 *  of every listed stock pool is 2–15× larger in the US session than outside it,
 *  median 5.4×), so the card says plainly that keeping runs around the clock.
 *  GME here is the 24/7 meme token, not the wrapper — it is not a stock. */
const STOCK_TOKENS = new Set<string>([NVDA, USO, SPCX, AAPL, MSFT, SPY, TSLA, GOOGL, DJT, RBLX, QQQ, TTWO, IBM, GLD, COIN, INTC, HIMS].map((a) => a.toLowerCase()))
export const isStockPool = (vp: VaultPool): boolean =>
  STOCK_TOKENS.has(vp.token0.addr.toLowerCase()) || STOCK_TOKENS.has(vp.token1.addr.toLowerCase())
/** "USDG per NVDA", "WETH per AI" */
export const priceLabel = (vp: VaultPool): string =>
  quoteInToken0(vp) ? `${vp.token0.symbol} per ${vp.token1.symbol}` : `${vp.token1.symbol} per ${vp.token0.symbol}`

/** Decimal places that keep a price of this size readable: two above 1000,
 *  four above 1, and for a sub-1 price (WETH per CASHCAT ≈ 0.0000088) three
 *  significant digits — two decimals rendered such a header as "0". */
export const pricePrecision = (p: number): number => {
  if (!(p > 0)) return 2
  if (p >= 1000) return 2
  if (p >= 1) return 4
  return Math.min(10, Math.ceil(-Math.log10(p)) + 3)
}

// ── write-side ABIs ──────────────────────────────────────────────────────────

export const VAULT_WRITE_ABI = [
  { name: 'deposit', type: 'function', stateMutability: 'nonpayable',
    inputs: [{ type: 'bytes32' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint24' },
             { type: 'uint256' }, { type: 'bool' }, { type: 'bool' }, { type: 'uint256' }, { type: 'address' }],
    outputs: [{ type: 'uint256' }] },
  { name: 'depositSingleSided', type: 'function', stateMutability: 'nonpayable',
    inputs: [{ type: 'bytes32' }, { type: 'address' }, { type: 'uint256' }, { type: 'uint24' },
             { type: 'uint256' }, { type: 'bool' }, { type: 'bool' }, { type: 'uint256' }, { type: 'address' }],
    outputs: [{ type: 'uint256' }] },
  { name: 'withdraw', type: 'function', stateMutability: 'nonpayable',
    inputs: [{ type: 'uint256' }, { type: 'bool' }], outputs: [] },
  // added by the 2026-08-30 upgrade
  { name: 'increaseLiquidity', type: 'function', stateMutability: 'nonpayable',
    inputs: [{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }],
    outputs: [{ type: 'uint128' }] },
  { name: 'stakePosition', type: 'function', stateMutability: 'nonpayable',
    inputs: [{ type: 'uint256' }], outputs: [] },
  { name: 'claimStakingRewards', type: 'function', stateMutability: 'nonpayable',
    inputs: [{ type: 'uint256' }], outputs: [{ type: 'uint256' }] },
  { name: 'updateParameters', type: 'function', stateMutability: 'nonpayable',
    inputs: [{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint24' }, { type: 'bool' }, { type: 'bool' }],
    outputs: [] },
  { name: 'manualSnuggle', type: 'function', stateMutability: 'nonpayable',
    inputs: [{ type: 'uint256' }], outputs: [] },
  // fee-lane (gaugeless) pools realise trading fees through harvest
  { name: 'harvest', type: 'function', stateMutability: 'nonpayable',
    inputs: [{ type: 'uint256' }], outputs: [] },
  // The library's custom errors, so a revert reaches the user by name instead
  // of as a bare 4-byte signature. Without these viem cannot decode them, and
  // "PoolInactive" — a delisted pool — is not something to leave looking like a
  // transient failure.
  ...(['RestakeFailed', 'NotOwner', 'Expired', 'NoGauge', 'PoolInactive',
       'TWAPDivergence', 'TWAPObservationFailed', 'NoSuchPosition', 'AlreadyInGauge',
       // every revert a user can reach from the UI, so none shows as a bare
       // selector (audit 2026-09-07)
       'PoolNotApproved', 'TWAPSpotDivergence', 'ZeroLiquidityMinted', 'MinimumHoldTimeNotMet',
       'NotStaked', 'NoRewardAdapter', 'MaxPositionsPerUserReached', 'DeadlineExpired',
       'InvalidRangeWidth', 'InvalidRebalanceDelay', 'CannotReferSelf',
       // manualSnuggle's two refusals (2026-09-06): named here so the
       // dashboard can say what they mean instead of showing 0x010f32d0
       'PositionInRange', 'RebalanceWouldNotChangeRange',
       'NoFeesToHarvest', 'UseClaimStakingRewards'] as const)
    // `as const` must sit INSIDE the callback: the outer one cannot reach
    // through .map(), so `type` widens to string and fails abitype's Abi union.
    .map((name) => ({ name, type: 'error', inputs: [] } as const)),
] as const

/** The V2 diamond's write surface: V1's calls by the same names and shapes,
 *  keyed by the POSITION id, plus `remint` (the owner's "apply my width now")
 *  and the diamond's own refusals. */
export const VAULT2_WRITE_ABI = [
  ...VAULT_WRITE_ABI,
  { name: 'remint', type: 'function', stateMutability: 'nonpayable', inputs: [{ type: 'uint256' }], outputs: [] },
  // the one-token deposit with the emissions choice (cut 2026-09-16, second)
  { name: 'depositSingleSided', type: 'function', stateMutability: 'nonpayable',
    inputs: [{ type: 'bytes32' }, { type: 'address' }, { type: 'uint256' }, { type: 'uint24' },
             { type: 'uint256' }, { type: 'bool' }, { type: 'bool' }, { type: 'uint256' }, { type: 'address' }, { type: 'bool' }],
    outputs: [{ type: 'uint256' }] },
  // StrategyFacet.depositShape(ShapeParams): a curve, a bid-ask or a limit order
  { name: 'depositShape', type: 'function', stateMutability: 'nonpayable', outputs: [{ type: 'uint256' }],
    inputs: [{ name: 'p', type: 'tuple', components: [
      { name: 'poolId', type: 'bytes32' }, { name: 'strategy', type: 'uint8' },
      { name: 'amount0Desired', type: 'uint256' }, { name: 'amount1Desired', type: 'uint256' },
      { name: 'widthSpacings', type: 'int24' }, { name: 'shells', type: 'uint8' }, { name: 'side', type: 'uint8' },
      { name: 'rebalanceDelay', type: 'uint256' }, { name: 'autoSnuggle', type: 'bool' }, { name: 'autoCompound', type: 'bool' },
      { name: 'closeOnFill', type: 'bool' }, { name: 'expiry', type: 'uint64' }, { name: 'deadline', type: 'uint256' },
      { name: 'ref', type: 'address' }] }] },
  // the same with the emissions choice (cut 2026-09-16, second)
  { name: 'depositShape', type: 'function', stateMutability: 'nonpayable', outputs: [{ type: 'uint256' }],
    inputs: [{ name: 'p', type: 'tuple', components: [
      { name: 'poolId', type: 'bytes32' }, { name: 'strategy', type: 'uint8' },
      { name: 'amount0Desired', type: 'uint256' }, { name: 'amount1Desired', type: 'uint256' },
      { name: 'widthSpacings', type: 'int24' }, { name: 'shells', type: 'uint8' }, { name: 'side', type: 'uint8' },
      { name: 'rebalanceDelay', type: 'uint256' }, { name: 'autoSnuggle', type: 'bool' }, { name: 'autoCompound', type: 'bool' },
      { name: 'closeOnFill', type: 'bool' }, { name: 'expiry', type: 'uint64' }, { name: 'deadline', type: 'uint256' },
      { name: 'ref', type: 'address' }] }, { name: 'stake', type: 'bool' }] },
  // the same with a stop (cut 2026-10-03): past stopTick on TWAP and spot the keeper closes the
  // order and sells what it held to the pair's other token, within stopSlippageBps of the TWAP price
  { name: 'depositShape', type: 'function', stateMutability: 'nonpayable', outputs: [{ type: 'uint256' }],
    inputs: [{ name: 'p', type: 'tuple', components: [
      { name: 'poolId', type: 'bytes32' }, { name: 'strategy', type: 'uint8' },
      { name: 'amount0Desired', type: 'uint256' }, { name: 'amount1Desired', type: 'uint256' },
      { name: 'widthSpacings', type: 'int24' }, { name: 'shells', type: 'uint8' }, { name: 'side', type: 'uint8' },
      { name: 'rebalanceDelay', type: 'uint256' }, { name: 'autoSnuggle', type: 'bool' }, { name: 'autoCompound', type: 'bool' },
      { name: 'closeOnFill', type: 'bool' }, { name: 'expiry', type: 'uint64' }, { name: 'deadline', type: 'uint256' },
      { name: 'ref', type: 'address' }] }, { name: 'stake', type: 'bool' }, { name: 'stopTick', type: 'int24' }, { name: 'stopSlippageBps', type: 'uint16' }] },
  // set, move or clear (slippageBps 0) the stop on a resting limit order
  { name: 'setStop', type: 'function', stateMutability: 'nonpayable', outputs: [],
    inputs: [{ name: 'positionId', type: 'uint256' }, { name: 'stopTick', type: 'int24' }, { name: 'slippageBps', type: 'uint16' }] },
  ...(['NotSpot', 'PositionDoesNotExist', 'NotAuthorized', 'NotPositionOwner', 'Paused', 'Reentrancy',
       'ManagerMismatch', 'TokenIdCollision', 'PoolAlreadyAdded', 'InvalidActionType', 'InvalidAddress',
       'MaxTotalPositionsReached', 'MaxPositionsPerUserReached', 'StakingManagerNotSet', 'ZeroDeposit',
       'TokenNotInPool', 'PositionManagerNotAllowed', 'DelayNotMet', 'AlreadyTracking', 'OutOfRangeNotTracked',
       'StillOutOfRange', 'TooSoonToResetTracking', 'PriceUnavailable', 'NotFilled', 'NotALimit',
       // the shape facets' own refusals (leg D)
       'NotAShape', 'WrongSideAmounts', 'CloseOnFillOnlyForLimit', 'BadExpiry', 'ShapeTooWide', 'BadRangeCount',
       'BadWidth', 'RangeAtBoundary', 'NotRebalanceable', 'RangeUnchanged', 'InvalidShapeWidth',
       // the limit-order stop (cut 2026-10-03)
       'StopShapeUnsupported', 'StopInsideOrder', 'StopSlippageOutOfRange', 'StopNotConfigured', 'StopAlreadyPast',
       // a V4 pool's facade: no average price while the pool is away from the curated one
       ...NO_PRICE_ERRORS,
       // the third V4 adapter's caps on an observed pool (design_v4_price_observer.md, section 5)
       'BelowMinimum', 'PositionCapExceeded', 'PoolCapExceeded', 'GlobalCapExceeded', 'TooManyRanges'] as const)
    .map((name) => ({ name, type: 'error', inputs: [] } as const)),
  // an observed pool's observer: no price (1 still being measured, 2 not read lately, 3 moving too fast)
  { name: 'NoPrice', type: 'error', inputs: [{ name: 'why', type: 'uint8' }] },
  // the emissions-or-fees choice (2026-09-16): the deposit with a trailing `stake`, and the switch on a live position
  { name: 'deposit', type: 'function', stateMutability: 'nonpayable',
    inputs: [{ type: 'bytes32' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint24' },
             { type: 'uint256' }, { type: 'bool' }, { type: 'bool' }, { type: 'uint256' }, { type: 'address' }, { type: 'bool' }],
    outputs: [{ type: 'uint256' }] },
  { name: 'setStaking', type: 'function', stateMutability: 'nonpayable',
    inputs: [{ type: 'uint256' }, { type: 'bool' }], outputs: [] },
] as const
/** Where every position write goes: the diamond (V1 is closed out, 2026-11-25). */
export const VAULT2_TARGET = { address: VAULT2, abi: VAULT2_WRITE_ABI } as const

/** The read tank of observed pools (docs/design_observed_read_tank.md); null until deployed. */
export const READ_TANK: `0x${string}` | null = NET.readTank
export const READ_TANK_ABI = [
  { name: 'poolRate', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { name: 'tank', type: 'function', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
  { name: 'paidUntil', type: 'function', stateMutability: 'view', inputs: [{ type: 'uint256' }], outputs: [{ type: 'uint256' }] },
  { name: 'depositFor', type: 'function', stateMutability: 'payable', inputs: [{ type: 'address' }], outputs: [] },
  { name: 'withdraw', type: 'function', stateMutability: 'nonpayable', inputs: [{ type: 'uint256' }], outputs: [] },
] as const

/** A wallet's read tank and the pool's daily rate (wei); null when there is no tank or the read failed. */
export async function fetchReadTank(who: `0x${string}`): Promise<{ balance: bigint; poolRate: bigint } | null> {
  if (!READ_TANK) return null
  try {
    const [bal, rate] = await client.multicall({
      contracts: [
        { address: READ_TANK, abi: READ_TANK_ABI, functionName: 'tank', args: [who] },
        { address: READ_TANK, abi: READ_TANK_ABI, functionName: 'poolRate' },
      ],
      allowFailure: false,
    })
    return { balance: bal as bigint, poolRate: rate as bigint }
  } catch { return null }
}

/** Until when (unix seconds) a position's reads are paid; null when the read failed. */
export async function fetchPaidUntil(id: bigint): Promise<number | null> {
  if (!READ_TANK) return null
  try {
    return Number(await client.readContract({ address: READ_TANK, abi: READ_TANK_ABI, functionName: 'paidUntil', args: [id] }) as bigint)
  } catch { return null }
}

export const GAS_BANK_WRITE_ABI = [
  { name: 'depositGas', type: 'function', stateMutability: 'payable',
    inputs: [{ type: 'address' }], outputs: [] },
  { name: 'withdrawGas', type: 'function', stateMutability: 'nonpayable',
    inputs: [{ type: 'uint256' }], outputs: [] },
] as const

export const ERC20_ABI = [
  { name: 'balanceOf', type: 'function', stateMutability: 'view',
    inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
  { name: 'allowance', type: 'function', stateMutability: 'view',
    inputs: [{ type: 'address' }, { type: 'address' }], outputs: [{ type: 'uint256' }] },
  { name: 'approve', type: 'function', stateMutability: 'nonpayable',
    inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'bool' }] },
  // WETH-only: wrap native ETH
  { name: 'deposit', type: 'function', stateMutability: 'payable', inputs: [], outputs: [] },
] as const

// ── PnL + recommendations ────────────────────────────────────────────────────

export const UP_USDG_V2 = '0x87086329B677c94dF4dA5DFE9a8DA90C73c535bf' as const

const V2_PAIR_ABI = [
  { name: 'getReserves', type: 'function', stateMutability: 'view', inputs: [],
    outputs: [{ type: 'uint112' }, { type: 'uint112' }, { type: 'uint32' }] },
] as const

/** USDG per UP, from the live UP/USDG V2 pair (UP = token0). */
export async function fetchUpPrice(): Promise<number | null> {
  if (IS_TESTNET) return null // no UP token / V2 pair on the shakedown world
  const [r0, r1] = await client.readContract({
    address: UP_USDG_V2, abi: V2_PAIR_ABI, functionName: 'getReserves',
  }) as unknown as [bigint, bigint, number]
  if (r0 === 0n || r1 === 0n) return null
  return (Number(r1) / 1e6) / (Number(r0) / 1e18)
}

/** USDG per WETH from the live tick of the first listed WETH/USDG pool, in
 *  either token order — prices WETH-quoted positions in dollars. Null when no
 *  such pool is listed or its read failed. */
export async function fetchEthPrice(): Promise<number | null> {
  const isPair = (a: string, b: string) => (p: VaultPool) => p.token0.symbol === a && p.token1.symbol === b
  const vp = VAULT_POOLS.find(isPair('WETH', 'USDG')) ?? VAULT_POOLS.find(isPair('USDG', 'WETH'))
  if (!vp) return null
  const s = await fetchZapPoolState(vp)
  if (!s) return null
  const price = tickToPrice(s.tick, vp.token0.decimals, vp.token1.decimals)   // token1 per token0
  return vp.token0.symbol === 'WETH' ? price : price > 0 ? 1 / price : null
}



/** Is a community pool's price where the market is? The vault and the form price a pool only
 *  against itself, so a pool of two genuine tokens created at a made-up price (WETH/USDG at 1
 *  USDG per WETH) would sell a depositor's tokens to its creator at that price (Auditor pass 2).
 *  Each token is priced from what IBEX itself lists, the same way the keeper does it
 *  (vaultkeeper_v2.py, _level), in ticks so that decimals never enter: a pool's tick is
 *  level(token0) - level(token1), a level being the token's worth against USDG.
 *  - A token is priced through a CURATED pool that pairs it with a hub (USDG, WETH, UP; a hub
 *    only through a hub before it). Of its candidates the DEEPEST is taken, measured as the
 *    dollars a trade must bring to move that pool's price 5%, the lesser of the two directions,
 *    through the liquidity really there at every initialised tick on the way; one under
 *    PRICE_REF_MIN_USD prices nothing (Auditor pass 3: the first in the list could hold two
 *    dollars, and a price there costs nothing to make up).
 *  - A reference is read at its five-minute average, and gives no verdict ('failed', which
 *    blocks) while its spot is more than about 2% from that average.
 *  `gapPct` is how far the pool's own price is from the ratio of the two (+ = token0 dearer here
 *  than elsewhere). 'none': a token has no reference, nothing to compare with. 'failed': a read
 *  failed, or the reference is moving. */
/** `capPct`, on a community Uniswap V4 pool or one with a hook: the gap at which nothing is sent whatever the band's
 *  width, the bound a registration today would give (v4BoundTicksNow), as a percentage; `capHit`: the gap is at or past it. */
/** `observed`: the gap is from the pool's own recent price (its observer's median), not from the pools IBEX lists.
 *  'noprice': an observed pool's observer gives no price; `why` 1 still being measured, 2 not read lately, 3 moving too fast */
/** `midTick`: the price the gap is measured from */
export type PriceCheck = { state: 'ok'; gapPct: number; midTick?: number; capPct?: number; capHit?: boolean; observed?: boolean } | { state: 'none' } | { state: 'failed' }
  | { state: 'noprice'; why: number; reading?: boolean }
  // a V4 pool's facade gives no average: `bound` = the pool is past its bound of the curated price
  // (PriceOutOfBounds); otherwise the curated price itself cannot be had (a reference removed or unset)
  | { state: 'held'; bound: boolean }
export async function fetchPriceCheck(vp: VaultPool): Promise<PriceCheck> {
  if (vp.observed) return fetchObservedCheck(vp, vp.observed.observer)
  try {
    // A V4 pool first: its facade gives no average price while the pool is past its bound of the
    // curated price (or has none), and then the vault takes no deposit and the keeper waits
    // ('held'). Any other failure of that read is a read that failed.
    if (vp.venue === 'v4') {
      try {
        await client.readContract({ address: vp.pool, abi: FACADE_OBSERVE_ABI, functionName: 'observe', args: [[PRICE_REF_WINDOW_S, 0]] })
      } catch (e) {
        const cause = e instanceof ContractFunctionExecutionError ? e.cause : e
        const name = cause instanceof ContractFunctionRevertedError ? cause.data?.errorName : undefined
        return (NO_PRICE_ERRORS as readonly string[]).includes(name ?? '') ? { state: 'held', bound: name === 'PriceOutOfBounds' } : { state: 'failed' }
      }
    }
    const rank = { USDG: 0, WETH: 1, UP: 2 } as const
    const rankOf = (addr: string) => { const h = hubOf({ addr }); return h ? rank[h] : null }
    const is = (t: { addr: string }, addr: string) => t.addr.toLowerCase() === addr.toLowerCase()
    // the curated pools that can price a token, each with the hub on its other side
    // (never a V4 pool: its facade's average IS the curated price, so it can price nothing)
    const candidates = (tok: string) => VAULT_POOLS.filter((p) => p.venue !== 'v4').flatMap((p) => {
      const hub = is(p.token0, tok) ? p.token1.addr : is(p.token1, tok) ? p.token0.addr : null
      const rh = hub === null ? null : rankOf(hub), rt = rankOf(tok)
      return hub !== null && rh !== null && (rt === null || rh < rt) ? [{ p, hub, tokIs0: is(p.token0, tok), rank: rh }] : []
    }).sort((a, b) => a.rank - b.rank)      // the dollar pool first, as the keeper lists them: it wins a tie at the cap
    // every pool a verdict can need: the two tokens' candidates, and those of the hubs behind them
    const need = new Map<string, VaultPool>()
    const collect = (tok: string) => {
      for (const c of candidates(tok)) {
        if (need.has(c.p.pool.toLowerCase())) continue
        need.set(c.p.pool.toLowerCase(), c.p)
        collect(c.hub)
      }
    }
    collect(vp.token0.addr); collect(vp.token1.addr)
    const pools = [...need.values()]
    const [here, slots, observed, liqs] = await Promise.all([
      client.readContract({ address: vp.pool, abi: slotAbi(vp), functionName: 'slot0' }),
      client.multicall({ contracts: pools.map((p) => ({ address: p.pool, abi: slotAbi(p), functionName: 'slot0' } as const)), allowFailure: false, batchSize: PRICE_REF_BATCH_BYTES }),
      // a reference is taken at its FIVE-MINUTE AVERAGE, not its spot: a spot can be pushed to a
      // made-up price with one trade, holding it there for five minutes against arbitrage is
      // another matter (Checker on 52e6a05)
      client.multicall({ contracts: pools.map((p) => ({ address: p.pool, abi: OBSERVE_ABI, functionName: 'observe', args: [[PRICE_REF_WINDOW_S, 0]] } as const)), allowFailure: false, batchSize: PRICE_REF_BATCH_BYTES }),
      client.multicall({ contracts: pools.map((p) => ({ address: p.pool, abi: DEPTH_ABI, functionName: 'liquidity' } as const)), allowFailure: false, batchSize: PRICE_REF_BATCH_BYTES }),
    ])
    const read = new Map(pools.map((p, i) => {
      const cum = (observed[i] as readonly [readonly bigint[], unknown])[0]
      return [p.pool.toLowerCase(), {
        avg: Math.floor(Number(cum[1] - cum[0]) / PRICE_REF_WINDOW_S),
        spot: Number((slots[i] as readonly unknown[])[1]),
        liq: Number(liqs[i] as bigint),
        spacing: p.tickSpacing,
        net: new Map<number, number>(),      // initialised tick within 5% of the spot -> its liquidityNet
      }] as const
    }))
    await readDepthNets(pools, read)
    const levels = new Map<string, number | null>()
    const level = (tok: string): number | null => {
      const key = tok.toLowerCase()
      if (rankOf(tok) === 0) return 0
      if (levels.has(key)) return levels.get(key)!
      let best: { usd: number; level: number; avg: number; spot: number } | null = null
      for (const c of candidates(tok)) {
        const base = level(c.hub)
        if (base === null) continue
        const r = read.get(c.p.pool.toLowerCase())!
        const usdHub = Math.pow(1.0001, base) / 1e6           // dollars per raw unit of the hub
        const price = Math.pow(1.0001, r.avg)                 // raw token1 per raw token0
        const usd = c.tokIs0 ? depthUsd(r, usdHub * price, usdHub) : depthUsd(r, usdHub, usdHub / price)
        if (best === null || usd > best.usd) best = { usd, level: c.tokIs0 ? base + r.avg : base - r.avg, avg: r.avg, spot: r.spot }
      }
      let out: number | null = null
      // the floor first: a pool too thin to be a reference decides nothing, moving or not (a
      // few-dollar pool nudged off its average would otherwise switch deposits off for its token's
      // pools - Checker on 61a22bc). A reference that WAS deep enough and has been drained is
      // caught by refRemember below.
      if (best !== null && best.usd >= PRICE_REF_MIN_USD) {
        // the chosen reference is moving, or being moved: no verdict from it
        if (Math.abs(best.avg - best.spot) > PRICE_REF_MAX_DRIFT_TICKS) throw new Error('reference moving')
        out = best.level
      }
      levels.set(key, out)
      return out
    }
    const l0 = level(vp.token0.addr), l1 = level(vp.token1.addr)
    // a token that had a reference in this browser within the last day and has none now is not
    // "nothing to compare with": its reference pool may have been drained to switch the check
    // off (the keeper keeps the same memory on disk). It blocks, like a read that failed.
    const lost = [[vp.token0.addr, l0] as const, [vp.token1.addr, l1] as const].filter(([t, lv]) => !refRemember(t, lv !== null))
    if (lost.length) return { state: 'failed' }
    if (l0 === null || l1 === null) return { state: 'none' }
    const gapTicks = Number((here as readonly unknown[])[1]) - (l0 - l1)
    if (!Number.isFinite(gapTicks)) return { state: 'failed' }
    const gapPct = (Math.pow(1.0001, gapTicks) - 1) * 100
    // the facade's own bound as a cap where the keeper applies it: a community V4 pool, and any V4
    // pool with a hook, which the keeper holds as public (V4 stack audit, 2026-12-06)
    if (vp.venue !== 'v4' || !(vp.community || vp.hook)) return { state: 'ok', gapPct, midTick: l0 - l1 }
    // a read that fails here is caught below: 'failed', which holds
    // judged in ticks, as the keeper does: a percentage reads a gap below the market smaller than the same gap above it
    const capTicks = await v4BoundTicksNow(vp)
    return { state: 'ok', gapPct, midTick: l0 - l1, capPct: (Math.pow(1.0001, capTicks) - 1) * 100, capHit: Math.abs(gapTicks) >= capTicks }
  } catch { return { state: 'failed' } }
}
/** An observed pool (the third V4 adapter): its spot against its observer's median, held to the facade's own bound,
 *  as the vault and the keeper hold it (design_v4_price_observer.md, section 6). No curated pool prices both tokens,
 *  so there is no market to compare with: the median IS the check. */
async function fetchObservedCheck(vp: VaultPool, observer: `0x${string}`): Promise<PriceCheck> {
  if (!vp.v4Id) return { state: 'failed' }
  let median: number
  try {
    median = Number(await client.readContract({ address: observer, abi: OBSERVER_ABI, functionName: 'median', args: [vp.v4Id] }))
  } catch (e) {
    const cause = e instanceof ContractFunctionExecutionError ? e.cause : e
    if (cause instanceof ContractFunctionRevertedError && cause.data?.errorName === 'NoPrice') {
      const why = Number((cause.data.args ?? [])[0])
      // "still being measured" is also the observer's answer for a pool with no sample at all (Checker LOW at
      // 0f4767a): reads are known to arrive only from a sample, or an open period with a read, in the last 3 minutes
      let reading = false
      if (why === 1) {
        try {
          const [h, p] = await Promise.all([
            client.readContract({ address: observer, abi: OBSERVER_ABI, functionName: 'history', args: [vp.v4Id] }),
            client.readContract({ address: observer, abi: OBSERVER_ABI, functionName: 'period', args: [vp.v4Id] }),
          ])
          const now = Date.now() / 1000
          reading = (h[1].length > 0 && now - Number(h[1][0]) < 180) || (p[0].length > 0 && now - Number(p[1]) < 180)
        } catch { /* not known: the lines stay as for a pool that is not read */ }
      }
      return { state: 'noprice', why, reading }
    }
    return { state: 'failed' }
  }
  try {
    const [slot, bound] = await client.multicall({
      contracts: [{ address: vp.pool, abi: UNI_POOL_ABI, functionName: 'slot0' }, { address: vp.pool, abi: FACADE_OBSERVED_ABI, functionName: 'maxOffsetTicks' }],
      allowFailure: false,
    })
    const gapTicks = Number((slot as readonly unknown[])[1]) - median
    const capTicks = Number(bound)
    if (!Number.isFinite(gapTicks) || !(capTicks >= 0 && capTicks <= 250)) return { state: 'failed' }
    return { state: 'ok', gapPct: (Math.pow(1.0001, gapTicks) - 1) * 100, midTick: median, capPct: (Math.pow(1.0001, capTicks) - 1) * 100,
             capHit: Math.abs(gapTicks) >= capTicks, observed: true }
  } catch { return { state: 'failed' } }
}

/** An observed pool's caps, in dollars (design_v4_price_observer.md, section 5; the owner's decision of 2026-12-07:
 *  shown on the deposit form): the most one position may be worth, the room left in this pool and over every
 *  observed pool together, and the smallest add of new money. `poolRoom` is null while the pool has no price.
 *  null when a read failed. */
export interface ObservedRoom { positionCap: number; poolRoom: number | null; globalRoom: number; minAdd: number }
export async function fetchObservedRoom(vp: VaultPool): Promise<ObservedRoom | null> {
  if (!vp.observed || !V4_OBSERVED_ADAPTER) return null
  try {
    const caps = await client.readContract({ address: V4_OBSERVED_ADAPTER, abi: OBSERVED_ADAPTER_ABI, functionName: 'caps' }) as `0x${string}`
    const c = { address: caps, abi: OBSERVED_CAPS_ABI } as const
    const [pos, poolCap, global, minAdd, total, value, live] = await client.multicall({
      contracts: [{ ...c, functionName: 'POSITION_CAP' }, { ...c, functionName: 'POOL_CAP' }, { ...c, functionName: 'GLOBAL_CAP' },
                  { ...c, functionName: 'MIN_ADD' }, { ...c, functionName: 'totalEntry' }, { ...c, functionName: 'poolValue', args: [vp.observed.index] },
                  { ...c, functionName: 'liveCount', args: [vp.observed.index] }],
      allowFailure: true,
    })
    if ([pos, poolCap, global, minAdd, total].some((r) => r.status !== 'success')) return null
    const usd = (x: unknown) => Number(x as bigint) / 1e6
    return {
      positionCap: usd(pos.result), minAdd: usd(minAdd.result),
      // a pool at its 200 ranges has no room, whatever its value
      poolRoom: live.status === 'success' && (live.result as bigint) >= OBSERVED_MAX_LIVE ? 0
        : value.status === 'success' ? Math.max(0, usd(poolCap.result) - usd(value.result)) : null,
      globalRoom: Math.max(0, usd(global.result) - usd(total.result)),
    }
  } catch { return null }
}

/** A pool's listing on the vault (approvedPools): 'listed' while active, 'never' while the vault holds no entry for it
 *  (pool address zero), 'removed' after removePool (which clears only `active`, AdminFacet.removePool). An observed
 *  pool is registered on its adapter before IBEX lists it, and nothing reads its price until it is listed
 *  (observer_reader.py): its page must not say it is being measured meanwhile (Checker LOW at 7f90154), nor call a
 *  removed pool not yet open (Checker LOW at 37c3f51). null on a failed read. */
export type PoolListing = 'listed' | 'never' | 'removed'
export async function fetchPoolListed(poolId: `0x${string}`): Promise<PoolListing | null> {
  try {
    const r = await client.readContract({ address: VAULT2, abi: VAULT_ABI, functionName: 'approvedPools', args: [poolId] }) as readonly unknown[]
    if (r[5] === true) return 'listed'
    return BigInt(r[0] as string) === 0n ? 'never' : 'removed'
  } catch { return null }
}

/** When an observed pool was last asked to be read (requestPrice), and the wait between two asks, in seconds. null on a failed read. */
export async function fetchPriceRequest(vp: VaultPool): Promise<{ last: number; interval: number } | null> {
  if (!vp.observed || !vp.v4Id || !V4_OBSERVED_ADAPTER) return null
  try {
    const [last, interval] = await client.multicall({
      contracts: [{ address: V4_OBSERVED_ADAPTER, abi: OBSERVED_ADAPTER_ABI, functionName: 'lastPriceRequest', args: [vp.v4Id] },
                  { address: V4_OBSERVED_ADAPTER, abi: OBSERVED_ADAPTER_ABI, functionName: 'REQUEST_INTERVAL' }],
      allowFailure: false,
    })
    return { last: Number(last), interval: Number(interval) }
  } catch { return null }
}

type DepthRead = { spot: number; liq: number; spacing: number; net: Map<number, number> }
/** Fills `net` of every pool in `read` (initialised tick within 5% of the spot -> its liquidityNet).
 *  Depth is counted through the liquidity that is really there, tick by tick, over the 5% either
 *  way: liquidity() at the spot taken as constant would let ONE position a single spacing wide
 *  read as depth across the whole move (Checker on 37e82fb). Two more rounds of reads: the tick
 *  bitmap words that cover the move, then liquidityNet of every initialised tick in it. */
async function readDepthNets(pools: readonly { pool: `0x${string}` }[], read: Map<string, DepthRead>): Promise<void> {
  const span = (r: { spot: number; spacing: number }) => [Math.ceil((r.spot - PRICE_REF_MOVE_TICKS) / r.spacing), Math.floor((r.spot + PRICE_REF_MOVE_TICKS) / r.spacing)] as const
  const wordCalls = pools.flatMap((p) => {
    const [lo, hi] = span(read.get(p.pool.toLowerCase())!)
    const out: { pool: `0x${string}`; word: number }[] = []
    for (let w = lo >> 8; w <= hi >> 8; w++) out.push({ pool: p.pool, word: w })
    return out
  })
  const words = wordCalls.length === 0 ? [] : await client.multicall({
    contracts: wordCalls.map((c) => ({ address: c.pool, abi: DEPTH_ABI, functionName: 'tickBitmap', args: [c.word] } as const)), allowFailure: false, batchSize: PRICE_REF_BATCH_BYTES,
  })
  const tickCalls: { pool: `0x${string}`; tick: number }[] = []
  wordCalls.forEach((c, k) => {
    const r = read.get(c.pool.toLowerCase())!, [lo, hi] = span(r), bits = words[k] as bigint
    for (let b = 0; b < 256; b++) {
      const i = c.word * 256 + b
      if (i >= lo && i <= hi && (bits >> BigInt(b)) & 1n) tickCalls.push({ pool: c.pool, tick: i * r.spacing })
    }
  })
  const nets = tickCalls.length === 0 ? [] : await client.multicall({
    contracts: tickCalls.map((c) => ({ address: c.pool, abi: DEPTH_ABI, functionName: 'ticks', args: [c.tick] } as const)), allowFailure: false, batchSize: PRICE_REF_BATCH_BYTES,
  })
  tickCalls.forEach((c, k) => read.get(c.pool.toLowerCase())!.net.set(c.tick, Number((nets[k] as readonly [bigint, bigint])[1])))
}
/** dollars a trade must bring to move the pool's price 5% from its spot, the lesser of up
 *  (paid in token1) and down (paid in token0), capped: the keeper's _depth_usd */
const depthUsd = (r: DepthRead, usd0: number, usd1: number) => {
  const walk = (up: boolean) => {
    const end = up ? r.spot + PRICE_REF_MOVE_TICKS : r.spot - PRICE_REF_MOVE_TICKS
    const ticks = [...r.net.keys()].filter((t) => (up ? t > r.spot : t <= r.spot)).sort((a, b) => (up ? a - b : b - a))
    let at = r.spot, have = r.liq, cost = 0
    for (const to of [...ticks, end]) {
      const a = Math.pow(1.0001, at / 2), b = Math.pow(1.0001, to / 2)
      cost += up ? have * (b - a) * usd1 : have * (1 / b - 1 / a) * usd0
      if (cost >= PRICE_REF_CAP_USD) return PRICE_REF_CAP_USD
      const n = r.net.get(to)
      if (to !== end && n !== undefined) { have = Math.max(0, up ? have + n : have - n); at = to }
    }
    return cost
  }
  return Math.min(walk(true), walk(false))
}
/** a community pool this far from the market takes no deposit from the form; half of it is said out loud */
export const PRICE_GAP_BLOCK_PCT = 5
/** the gap that holds on this pool: `limitPct`, or the pool's own tighter cap where the check gave one */
export const gapLimitPct = (c: PriceCheck | null, limitPct: number): number =>
  c !== null && c.state === 'ok' && c.capPct !== undefined ? Math.min(limitPct, c.capPct) : limitPct
/** the window a reference pool's price is averaged over (the vault's own TWAP window) */
const PRICE_REF_WINDOW_S = 300
/** a reference whose spot is further than this from its own average gives no verdict (200 ticks ≈ 2%) */
const PRICE_REF_MAX_DRIFT_TICKS = 200
/** a reference pool must take this many dollars of its hub token to move its price 5% (the keeper's PUBLIC_REF_MIN_USD) */
const PRICE_REF_MIN_USD = 1_000
/** calldata bytes one multicall request of the price check may carry. viem's default (1,024) would
 *  cut the tick reads of a busy pool into dozens of requests, every 30 s per open form (Checker on
 *  62de3eb: 232 initialised ticks within 5% of the finest WETH/USDG pool today, 977 at most). */
const PRICE_REF_BATCH_BYTES = 48_000
/** How long "this token had a reference" is remembered (the keeper's PUBLIC_REF_MEMORY_S). */
const PRICE_REF_MEMORY_MS = 24 * 3600 * 1000
const REF_SEEN_KEY = 'ibex.ref.seen.v1'
let refSeen: Record<string, number> | null = null
/** Note that a token has a reference now (true), or say whether its having none can be taken at
 *  its word: false when this browser saw it with one within the last day. Kept in localStorage,
 *  written at most every ten minutes per token; without storage it lasts the page load. */
function refRemember(tok: string, has: boolean): boolean {
  if (refSeen === null) {
    refSeen = {}
    try {
      const kept = JSON.parse(localStorage.getItem(REF_SEEN_KEY) ?? '{}') as unknown
      if (kept && typeof kept === 'object' && !Array.isArray(kept)) {
        for (const [a, v] of Object.entries(kept as Record<string, unknown>).slice(0, 2000)) {
          if (/^0x[0-9a-f]{40}$/.test(a) && typeof v === 'number' && Number.isFinite(v)) refSeen[a] = v
        }
      }
    } catch { /* no storage: the memory lasts the page load */ }
  }
  const key = tok.toLowerCase(), now = Date.now()
  // a stamp from the future (a clock set back, or a tampered store) counts as just seen
  const age = now - Math.min(refSeen[key] ?? 0, now)
  if (!has) return age >= PRICE_REF_MEMORY_MS
  if (age >= 600_000) {
    refSeen[key] = now
    try { localStorage.setItem(REF_SEEN_KEY, JSON.stringify(refSeen)) } catch { /* as above */ }
  }
  return true
}
/** the count of a reference pool's depth stops here (the keeper's PUBLIC_REF_CAP_USD) */
const PRICE_REF_CAP_USD = 25_000
/** the move a reference's depth is measured over: 5% in ticks */
const PRICE_REF_MOVE_TICKS = 488
const DEPTH_ABI = [
  { name: 'liquidity', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint128' }] },
  { name: 'tickBitmap', type: 'function', stateMutability: 'view', inputs: [{ type: 'int16' }], outputs: [{ type: 'uint256' }] },
  // only the first two words are read: liquidityGross, liquidityNet (the same on both venues)
  { name: 'ticks', type: 'function', stateMutability: 'view', inputs: [{ type: 'int24' }], outputs: [{ type: 'uint128' }, { type: 'int128' }] },
] as const
const OBSERVE_ABI = [
  { name: 'observe', type: 'function', stateMutability: 'view', inputs: [{ type: 'uint32[]' }],
    outputs: [{ type: 'int56[]' }, { type: 'uint160[]' }] },
] as const

const FACADE_OBSERVE_ABI = [
  ...OBSERVE_ABI,
  ...NO_PRICE_ERRORS.map((name) => ({ name, type: 'error', inputs: [] } as const)),
] as const

const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'

export interface PnlBase {
  /** everything the owner has put in: the opening deposit plus every add-funds, as it left the
   *  wallet (so each entry fee is inside) */
  amount0: bigint; amount1: bigint
  /** the same, one entry per transaction, the opening deposit first: each is valued at its own block */
  parts: { block: bigint; amount0: bigint; amount1: bigint }[]
  rootId: bigint; txHash: `0x${string}`; poolId: `0x${string}`
  /** block of the original deposit, and the ids the real-PnL trace keys off
   *  (a V2 position id never changes, so this is just that id) */
  block: bigint; lineage: bigint[]
}

/** Find a position's original deposit from its creation event, then read the
 *  exact deposited amounts from that transaction's owner→vault ERC20 transfers.
 *  Pure event reads — works for any viewer. */

/** V2's creation event: the position id is the key and never changes, so the
 *  trace is one log — no lineage walk. */
const CREATED_V2_EVT = {
  name: 'PositionCreated', type: 'event',
  inputs: [
    { name: 'positionId', type: 'uint256', indexed: true },
    { name: 'owner', type: 'address', indexed: true },
    { name: 'poolId', type: 'bytes32', indexed: true },
    { name: 'strategy', type: 'uint8' }, { name: 'tokenId', type: 'uint256' },
    { name: 'tickLower', type: 'int24' }, { name: 'tickUpper', type: 'int24' },
    { name: 'liquidity', type: 'uint128' }, { name: 'autoSnuggle', type: 'bool' },
  ],
} as const
const CREATED_V2_TOPIC = '0x1e6ef06fa06eece793902e47d72efe539f3891c9645b389e91d80e51d0e01237'
/** An add-funds (FundsFacet). `used0/1` is what went into the pool; the base adds the entry fee
 *  charged on it, so it counts what left the wallet, like the opening deposit. */
const INCREASED_EVT = {
  name: 'LiquidityIncreased', type: 'event',
  inputs: [
    { name: 'positionId', type: 'uint256', indexed: true }, { name: 'owner', type: 'address', indexed: true },
    { name: 'liquidity', type: 'uint128' }, { name: 'used0', type: 'uint256' }, { name: 'used1', type: 'uint256' },
  ],
} as const
const FLOW_FEE_TOPIC = '0x1d3ceb7e40ff981fa1cdd4d1cfbc8ea8e73721919aa5438ad97db14cca9cb351'   // FlowFeeCollected

export async function fetchDepositBase(
  id: bigint, owner: `0x${string}`, expectPoolId?: `0x${string}`,
): Promise<PnlBase | null> {
  const vault = VAULT2
  const fromBlock = VAULT2_DEPLOY_BLOCK
  // a V2 position id survives every rebalance: the trace is the id itself, no NFT lineage
  const root = id
  const lineage = [id]
  const created = await logClient.getLogs({ address: vault, event: CREATED_V2_EVT, args: { positionId: root }, fromBlock, toBlock: 'latest' })
  if (!created.length) return null
  const createdTopic = CREATED_V2_TOPIC
  const poolId = created[0].args.poolId as `0x${string}`
  // a position created in a different pool than the card's means the trace is wrong
  if (expectPoolId && poolId.toLowerCase() !== expectPoolId.toLowerCase()) return null
  await loadCommunityPools()
  const vp = findPool(poolId)
  if (!vp) return null

  const rcpt = await client.getTransactionReceipt({ hash: created[0].transactionHash })
  // a batched tx minting several positions makes per-position attribution of
  // the transfers impossible — better no baseline than a shared one
  let creates = 0
  for (const l of rcpt.logs) {
    if (l.address.toLowerCase() === vault.toLowerCase() && l.topics[0] === createdTopic) creates++
  }
  if (creates !== 1) return null

  // deposit baseline = owner->vault transfers NET of same-tx vault->owner
  // refunds (the vault returns whatever the band's ratio didn't consume)
  let amount0 = 0n, amount1 = 0n
  for (const l of rcpt.logs) {
    if (l.topics[0] !== TRANSFER_TOPIC || l.topics.length !== 3) continue
    const from = `0x${l.topics[1]!.slice(26)}`.toLowerCase()
    const to = `0x${l.topics[2]!.slice(26)}`.toLowerCase()
    const amt = BigInt(l.data)
    let sign = 0n
    if (from === owner.toLowerCase() && to === vault.toLowerCase()) sign = 1n
    else if (from === vault.toLowerCase() && to === owner.toLowerCase()) sign = -1n
    else continue
    if (l.address.toLowerCase() === vp.token0.addr.toLowerCase()) amount0 += sign * amt
    else if (l.address.toLowerCase() === vp.token1.addr.toLowerCase()) amount1 += sign * amt
  }
  if (amount0 < 0n || amount1 < 0n) return null
  const parts = [{ block: created[0].blockNumber, amount0, amount1 }]

  // every add-funds since. What one took from the wallet is what went into the pool (the
  // event's used0/used1) plus the entry fee charged on it (FlowFeeCollected, same transaction,
  // same position). Not the transaction's transfers: on a gauged pool an add-funds also pays
  // the owner the UP earned so far, which on a UP pool would be netted off the deposit.
  // A read that fails throws: a base missing a top-up would show that top-up as profit, so
  // there is no partial base (owner, 2026-11-27).
  const adds = await logClient.getLogs({ address: vault, event: INCREASED_EVT, args: { positionId: root }, fromBlock, toBlock: 'latest' })
  const byTx = new Map<`0x${string}`, { block: bigint; amount0: bigint; amount1: bigint }>()
  for (const a of adds) {
    const part = byTx.get(a.transactionHash) ?? { block: a.blockNumber, amount0: 0n, amount1: 0n }
    part.amount0 += a.args.used0 ?? 0n
    part.amount1 += a.args.used1 ?? 0n
    byTx.set(a.transactionHash, part)
  }
  const idTopic = `0x${root.toString(16).padStart(64, '0')}`
  const tok = (t: string | undefined) => `0x${(t ?? '').slice(26)}`.toLowerCase()
  for (const [hash, part] of byTx) {
    const r = await client.getTransactionReceipt({ hash })
    for (const l of r.logs) {
      if (l.address.toLowerCase() !== vault.toLowerCase() || l.topics[0] !== FLOW_FEE_TOPIC || l.topics[1] !== idTopic) continue
      // data: isExit (bool), fee (uint256)
      if (BigInt(`0x${l.data.slice(2, 66)}`) !== 0n) continue
      const fee = BigInt(`0x${l.data.slice(66, 130)}`)
      if (tok(l.topics[3]) === vp.token0.addr.toLowerCase()) part.amount0 += fee
      else if (tok(l.topics[3]) === vp.token1.addr.toLowerCase()) part.amount1 += fee
    }
    parts.push(part)
  }
  return {
    amount0: parts.reduce((s, x) => s + x.amount0, 0n), amount1: parts.reduce((s, x) => s + x.amount1, 0n),
    parts, rootId: root, txHash: created[0].transactionHash, poolId,
    block: created[0].blockNumber, lineage,
  }
}

// ── real PnL: what the deposit was worth when it was made ───────────────────

const SWAP_V3_EVT = {
  name: 'Swap', type: 'event',
  inputs: [
    { name: 'sender', type: 'address', indexed: true }, { name: 'recipient', type: 'address', indexed: true },
    { name: 'amount0', type: 'int256' }, { name: 'amount1', type: 'int256' },
    { name: 'sqrtPriceX96', type: 'uint160' }, { name: 'liquidity', type: 'uint128' }, { name: 'tick', type: 'int24' },
  ],
} as const
// the UP/USDG pair is a Velodrome-style V2: Sync carries uint256 reserves
const SYNC_V2_EVT = {
  name: 'Sync', type: 'event',
  inputs: [{ name: 'reserve0', type: 'uint256' }, { name: 'reserve1', type: 'uint256' }],
} as const
const ACTION_CHARGED_EVT = {
  name: 'ActionCharged', type: 'event',
  inputs: [
    { name: 'tokenId', type: 'uint256', indexed: true }, { name: 'posOwner', type: 'address', indexed: true },
    { name: 'action', type: 'uint8' }, { name: 'gasUsed', type: 'uint256' }, { name: 'price', type: 'uint256' },
    { name: 'charge', type: 'uint256' },
  ],
} as const
/** The vault's entry and exit fees as charged (diamondCut #6, 2026-11-26): one event per token. */
const FLOW_FEE_EVT = {
  name: 'FlowFeeCollected', type: 'event',
  inputs: [
    { name: 'positionId', type: 'uint256', indexed: true }, { name: 'owner', type: 'address', indexed: true },
    { name: 'token', type: 'address', indexed: true }, { name: 'isExit', type: 'bool' }, { name: 'fee', type: 'uint256' },
  ],
} as const
/** Search windows for "the last trade at or before block B": a busy pool answers
 *  in the first, a quiet one may need a day (~860k blocks). The public RPC caps
 *  a query at 10k logs, so a window that errors is simply skipped — a pool that
 *  busy has already answered from a smaller one. */
const LOOKBACK = [400n, 2_000n, 20_000n, 200_000n, 900_000n]

// ── the box's price index (2026-09-11) ──────────────────────────────────────
// Every log provider we can reach caps eth_getLogs far below these windows
// (Dwellir 500 blocks on our plan, permanent), so the price at a block comes
// from the recorder's telemetry: one [block, sqrtPriceX96] sample per 5 minutes
// per recorded pool, published per pool by scripts/log_index.py. The log
// windows above stay as the fallback (a 400-block window still fits) and for
// blocks older than the index.
const PRICE_INDEX_BASE = 'https://byeqiotui2qlazma.public.blob.vercel-storage.com/price/'
const priceSeries = new Map<string, Promise<[number, string][] | null>>()
function fetchPriceSeries(pool: string): Promise<[number, string][] | null> {
  const key = pool.toLowerCase()
  let p = priceSeries.get(key)
  if (!p) {
    p = fetch(`${PRICE_INDEX_BASE}${key}.json?v=${Math.floor(Date.now() / 300_000)}`, { cache: 'no-store' })
      .then((r) => r.ok ? r.json() : null)
      .then((j) => Array.isArray(j?.samples) && j.samples.length ? j.samples as [number, string][] : null)
      .catch(() => null)
    priceSeries.set(key, p)
    setTimeout(() => priceSeries.delete(key), 300_000)
  }
  return p
}
/** The index's last sample at or before `block`, as token1 per token0 in human
 *  units; null when the block is before the index or the pool is not in it. A
 *  sample more than ~10 minutes (6000 blocks at ~10 blocks/s; 2400 was ~4 min
 *  and sent routine reads to the provider — gate 2 2026-09-17) before the block
 *  is returned as `stale: true` so the caller can try the chain first. */
async function priceFromIndex(pool: string, dec0: number, dec1: number, block: bigint): Promise<{ price: number; stale: boolean; old: boolean } | null> {
  const samples = await fetchPriceSeries(pool)
  if (!samples) return null
  const b = Number(block)
  if (b < samples[0][0]) return null
  let lo = 0, hi = samples.length - 1
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (samples[mid][0] <= b) lo = mid; else hi = mid - 1 }
  const sp = Number(samples[lo][1]) / 2 ** 96
  // `old`: more than the longest look-back (about a day) before the block. The index stops
  // republishing a pool it no longer keeps and the file stays where it was, so a sample of any age
  // could stand for today's price (Auditor, 2026-12-03); an old one is never the fallback.
  return { price: sp * sp * 10 ** (dec0 - dec1), stale: b - samples[lo][0] > 6000, old: b - samples[lo][0] > Number(LOOKBACK[LOOKBACK.length - 1]) }
}

/** Pool price (token1 per token0, human units) at `block`: the sqrt price of
 *  the last Swap at or before it. Null when the pool had no trade in the day
 *  before, or every read failed. Both venues' pools emit the V3 Swap event. */
export async function fetchPoolPriceAt(
  pool: `0x${string}`, dec0: number, dec1: number, block: bigint,
): Promise<number | null> {
  const idx = IS_TESTNET ? null : await priceFromIndex(pool, dec0, dec1, block)
  if (idx && !idx.stale) return idx.price
  for (const span of LOOKBACK) {
    try {
      const logs = await priceLogClient.getLogs({
        address: pool, event: SWAP_V3_EVT, fromBlock: block > span ? block - span : 0n, toBlock: block,
      })
      if (logs.length) {
        const sp = Number(logs[logs.length - 1].args.sqrtPriceX96) / 2 ** 96
        return sp * sp * 10 ** (dec0 - dec1)
      }
    } catch { /* window too busy or transient — try the next */ }
    if (idx && !idx.old) return idx.price   // the chain's short window did not answer: the index's sample is close enough
  }
  return null
}

/** Dollars per one hub token (USDG, WETH or UP) at `block`, or null. */
export async function fetchHubUsdAt(symbol: string, block: bigint): Promise<number | null> {
  if (symbol === 'USDG') return 1
  if (symbol === 'WETH') {
    // any listed WETH/USDG pool, either token order — the first that traded answers
    for (const vp of VAULT_POOLS) {
      const s0 = vp.token0.symbol, s1 = vp.token1.symbol
      if (!((s0 === 'WETH' && s1 === 'USDG') || (s0 === 'USDG' && s1 === 'WETH'))) continue
      const px = await fetchPoolPriceAt(vp.pool, vp.token0.decimals, vp.token1.decimals, block)
      if (px && px > 0) return s0 === 'WETH' ? px : 1 / px
    }
    return null
  }
  if (symbol === 'UP') {
    if (IS_TESTNET) return null
    let viaIndex: number | null = null
    // a listed WETH/UP V3 pool is in the price index; the UP/USDG V2 pair's
    // Sync logs stay as the fallback
    for (const vp of VAULT_POOLS) {
      const s0 = vp.token0.symbol, s1 = vp.token1.symbol
      if (!((s0 === 'WETH' && s1 === 'UP') || (s0 === 'UP' && s1 === 'WETH'))) continue
      const idx = await priceFromIndex(vp.pool, vp.token0.decimals, vp.token1.decimals, block)
      if (!idx) continue
      const weth = await fetchHubUsdAt('WETH', block)
      if (weth == null) break
      const upInWeth = s0 === 'UP' ? idx.price : 1 / idx.price   // token1 per token0
      if (!(upInWeth > 0)) continue
      if (!idx.stale) return upInWeth * weth
      viaIndex = upInWeth * weth   // a sample >10 min before the block: the chain first, this as the fallback
    }
    for (const span of LOOKBACK) {
      try {
        const logs = await priceLogClient.getLogs({
          address: UP_USDG_V2, event: SYNC_V2_EVT, fromBlock: block > span ? block - span : 0n, toBlock: block,
        })
        if (logs.length) {
          const { reserve0, reserve1 } = logs[logs.length - 1].args   // UP = token0 (18), USDG = token1 (6)
          if (reserve0 && reserve1) return (Number(reserve1) / 1e6) / (Number(reserve0) / 1e18)
        }
      } catch { /* next window */ }
      if (viaIndex != null) return viaIndex
    }
  }
  return null
}

export interface RealPnlInputs {
  /** dollars the deposited tokens were worth: the opening deposit and each add-funds at its own block */
  depositUsd: number
  depositTs: number
  /** keeper gas charged to the tank for this position and every tokenId before it, wei */
  gasWei: bigint
  /** IBEX's entry and exit fees this position has paid so far, per pool token, raw units; null when
   *  that read failed. Information only: the deposit base already contains the entry fee, and an
   *  exit fee on a live position is on funds that left it, so neither is subtracted again. */
  flowFees: { entry0: bigint; entry1: bigint; exit0: bigint; exit1: bigint } | null
}

/** The deposit valued at its own moment, plus the keeper gas it has cost since.
 *  Pure event reads. Null when the pool's or the hub's price at that block
 *  cannot be read — the panel then says so rather than guessing. */
/** How far the relay's served history runs (see web/api/rpc.js GET ?status):
 *  { head, generated } per vault kind, or null when unknown / not in production.
 *  Cached a minute. The relay serves its last good index for up to a day, so a
 *  panel that sums that history must be able to say it is behind. */
let indexStatusAt = 0
type IndexHead = { head: number | null; generated: number } | null
let indexStatusP: Promise<{ v2: IndexHead } | null> | null = null
export function fetchIndexStatus(): Promise<{ v2: IndexHead } | null> {
  if (!import.meta.env.PROD || IS_TESTNET || typeof location === 'undefined') return Promise.resolve(null)
  if (indexStatusP && Date.now() - indexStatusAt < 60_000) return indexStatusP
  indexStatusAt = Date.now()
  indexStatusP = fetch(`${location.origin}/api/rpc?status=1`, { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => (j && typeof j === 'object' ? { v2: j.v2 ?? null } : null))
    .catch(() => null)
  return indexStatusP
}

export async function fetchRealPnlInputs(base: PnlBase, vp: VaultPool, owner: `0x${string}`): Promise<RealPnlInputs | null> {
  // the V2 bank's ActionCharged names the POSITION id, which is what base.lineage holds
  const bank = GAS_BANK2
  const fromBlock = VAULT2_DEPLOY_BLOCK
  const [blk, charged, feeLogs] = await Promise.all([
    client.getBlock({ blockNumber: base.block }),
    // one owner's charges since deploy — capped at 24 a day by the gas bank, so
    // this is the first of the file's full-history reads that could one day
    // need chunking under the RPC's 10k-log cap; a failed read yields null,
    // never a partial sum
    logClient.getLogs({
      address: bank, event: ACTION_CHARGED_EVT, args: { posOwner: owner },
      fromBlock, toBlock: 'latest',
    }).catch(() => null),
    logClient.getLogs({
      address: VAULT2, event: FLOW_FEE_EVT, args: { owner },
      fromBlock, toBlock: 'latest',
    }).catch(() => null),
  ])
  if (charged === null) return null
  const d0 = 10 ** vp.token0.decimals, d1 = 10 ** vp.token1.decimals
  // the opening deposit and every add-funds, each in the dollars of its own block. One that
  // cannot be priced means no figure at all, never a sum with a hole in it (owner, 2026-11-27).
  let depositUsd = 0
  for (const part of base.parts) {
    const priceAt = await fetchPoolPriceAt(vp.pool, vp.token0.decimals, vp.token1.decimals, part.block)
    if (priceAt === null || !(priceAt > 0)) return null
    // dollars per token1 at that block, through whichever side is a hub
    let usd1: number | null = null
    // a hub by its ADDRESS, never by what a token calls itself
    const hub1 = hubOf(vp.token1), hub0 = hubOf(vp.token0)
    if (hub1) usd1 = await fetchHubUsdAt(hub1, part.block)
    else if (hub0) {
      const h = await fetchHubUsdAt(hub0, part.block)
      usd1 = h != null ? h / priceAt : null
    }
    if (usd1 == null) return null
    depositUsd += ((Number(part.amount0) / d0) * priceAt + Number(part.amount1) / d1) * usd1
  }
  const ids = new Set(base.lineage.map(String))
  const gasWei = charged.reduce((s, l) => ids.has(String(l.args.tokenId)) ? s + (l.args.charge ?? 0n) : s, 0n)
  let flowFees: RealPnlInputs['flowFees'] = null
  if (feeLogs !== null) {
    flowFees = { entry0: 0n, entry1: 0n, exit0: 0n, exit1: 0n }
    const t0 = vp.token0.addr.toLowerCase(), t1 = vp.token1.addr.toLowerCase()
    for (const l of feeLogs) {
      if (!ids.has(String(l.args.positionId))) continue
      const tok = (l.args.token ?? '').toLowerCase(), fee = l.args.fee ?? 0n
      const side = tok === t0 ? '0' : tok === t1 ? '1' : null
      if (side) flowFees[`${l.args.isExit ? 'exit' : 'entry'}${side}`] += fee
    }
  }
  return { depositUsd, depositTs: Number(blk.timestamp), gasWei, flowFees }
}

export interface BandProfile {
  width_bps: number; delay_s: number
  est_net_pct_day: number; rebal_per_day: number; in_range_pct: number
  // present since the capacity model (2026-08-30); optional for older files
  capacity_usd?: number; book_share_pct?: number
  // keeper gas this profile burns per day at generation-time prices, from the
  // gas bank's own ledger (2026-09-04); absolute dollars, not a % — the same
  // rebalance costs the same whether the position is $200 or $20k
  gas_usd_day?: number
  // income the recorder measured for a size_usd position at this band over the
  // window, per day: swap fees (from the pool's fee growth and this band's
  // share of the in-range book — an estimate) and UP emissions (gauge rate ×
  // this band's share of staked liquidity — measured). Present since 2026-08-30.
  fees_pct_day?: number; emis_pct_day?: number
  // the other side of the emissions-or-fees choice (2026-09-16): the swap fees this band
  // would earn OUT of the gauge (equals fees_pct_day on a fee-lane pool)
  fees_if_unstaked_pct_day?: number
}
/** Annualised income of a band profile, fees + emissions, before impermanent
 *  loss and gas: the APR shown on the board and dashboard (user decision
 *  2026-09-05, annualised headline). Null where the file predates the fields. */
export function incomeApr(pr: BandProfile): number | null {
  if (pr.fees_pct_day == null || pr.emis_pct_day == null) return null
  return (pr.fees_pct_day + pr.emis_pct_day) * 365
}
export const fmtApr = (v: number) => `${Math.round(v).toLocaleString()}%`
/** Net income per day at a band after impermanent loss (est_net_pct_day:
 *  emissions + fees + (final − hold) over the window, size_usd basis; since
 *  2026-10-02 the recommender's running mean of that figure across runs). The
 *  band file simulates the vault's park policy — a rebalance re-mints
 *  single-sided, never swaps — so there is no swap-cost term; rebalances reach
 *  the number through the path the position took. Keeper gas is NOT in it (the
 *  separate gas/day line). Shown as a daily rate, not annualised: a few days
 *  of IL do not extrapolate. Null for a degenerate reading — a band that IS
 *  the book (uni TSLA/USDG f500, 2026-09-06: -3.8e29) says nothing real; the
 *  typeof check is defence for an unvalidated JSON cast. */
export const NET_SANE_PCT_DAY = 100
export function netPctDay(pr: BandProfile): number | null {
  const v = pr.est_net_pct_day
  return typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= NET_SANE_PCT_DAY ? v : null
}
export const fmtNetDay = (v: number) => {
  // decide on the rounded value: 9.96 → "+10%"; a small loss keeps its sign at two
  // decimals (−0.039 → "−0.04%", not the "0.0%" that read as break-even — owner, 2026-10-03)
  const s = Math.abs(v) >= 9.95 ? v.toFixed(0) : Math.abs(v) >= 0.095 ? v.toFixed(1) : v.toFixed(2)
  const n = Number(s)
  return `${n > 0 ? '+' : ''}${n === 0 ? '0.0' : s}%`   // -0.004 → "0.0%", not "-0.00%"
}
/** Per-pool gas facts behind gas_usd_day: metered gas per rebalance and per
 *  tracking call (what the tank is actually charged), and the price basis. */
export interface PoolGas { rebalance_gas: number; track_gas: number; gwei: number; eth_usd: number; measured: boolean }
/** How far token0 moved against token1 over the recorded window (price =
 *  token1 per token0, so positive = token0 rose) and the pair's daily
 *  realised volatility. Present since 2026-09-03; optional for older files. */
export interface PoolTrend { move_pct: number; hours: number; dvol_pct: number }
export interface PoolRecs { name: string; tick_spacing: number; trend?: PoolTrend; gas?: PoolGas; profiles: Record<string, BandProfile> }
export interface BandRecs {
  generated: number; samples: number; window_h: number; size_usd: number
  pools: Record<string, PoolRecs>
}

/** Band recommendations computed from recorded pool behaviour. One fetch per
 *  session shared by every consumer (board + dashboard both mount-fetch), and
 *  `no-store` because the file lives un-hashed in public/ — a browser-cached
 *  pre-listing copy silently blanked every new card's capacity. */
/** Where the box publishes fresh recommendations: a public Vercel Blob URL
 *  rewritten every 6h by deploy/publish_recs.sh (store ibex-data-public).
 *  Not a secret. Testnet builds have no live feed — bundled file only —
 *  and VITE_RECS_URL can override the default for either build. */
const LIVE_RECS_URL = 'https://byeqiotui2qlazma.public.blob.vercel-storage.com/band_recommendations.json'

// ── closed positions (2026-11-29) ───────────────────────────────────────────
// The diamond deletes a position when it closes, so its result is rebuilt from history on the
// box (scripts/closed_positions.py: money sent in against everything paid back, each transfer
// in the dollars of its own block) and published as one small file. Read here, never computed.
const CLOSED_URL = 'https://byeqiotui2qlazma.public.blob.vercel-storage.com/closed_positions.json'
export interface ClosedPosition {
  id: number; pair: string; how: string
  /** the vault pool id, for the venue; null on a malformed row */
  poolId: string | null
  /** unix seconds; absent when the position could not be read at all */
  opened: number | null; closed: number | null
  /** the re-cuts the box counted from the full history (SnuggleRebalanced and ShapeRebalanced); null when
   *  absent or malformed. The replay's proof of a closed position's history (docs/design_position_replay.md 5) */
  rebalances: number | null
  /** all present, or none: a position with a piece missing has no figure. `reads` (price reads on an
   *  observed pool) is 0 on rows from before the box counted them; `result` already subtracts it */
  usd: { deposited: number; received: number; gas: number; reads: number; result: number } | null
  /** the box's reason when usd is null */
  why: string | null
}
// Positions the keeper has parked: too small to keep (docs/design_min_deposit.md, Layer A). The box
// publishes the keeper's own list (scripts/log_index.py) at least every ten minutes; a file older than
// PARKED_FRESH_S is not believed, so a dead publisher shows no card, never a stale one.
const PARKED_URL = 'https://byeqiotui2qlazma.public.blob.vercel-storage.com/parked.json'
const PARKED_FRESH_S = 3600
let parkedAt = 0
let parkedP: Promise<Map<string, number>> | null = null
/** position id -> the floor, in dollars, it was parked under; empty when the file is missing, stale or malformed */
export function fetchParked(): Promise<Map<string, number>> {
  if (IS_TESTNET) return Promise.resolve(new Map())   // the file is mainnet's keeper: a testnet id must not match it
  if (parkedP && Date.now() - parkedAt < 60_000) return parkedP
  parkedAt = Date.now()
  parkedP = fetch(PARKED_URL, { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => {
      const out = new Map<string, number>()
      if (!d || typeof d.generated !== 'number' || Date.now() / 1000 - d.generated > PARKED_FRESH_S) return out
      if (!d.parked || typeof d.parked !== 'object') return out
      for (const [id, floor] of Object.entries(d.parked as Record<string, unknown>)) {
        if (/^[0-9]{1,20}$/.test(id) && typeof floor === 'number' && Number.isFinite(floor) && floor > 0 && floor < 1000) out.set(id, floor)
      }
      return out
    })
    .catch(() => new Map<string, number>())
  return parkedP
}
let closedAt = 0
type ClosedFile = { generated: number | null; head: number | null; rows: { owner: string; p: ClosedPosition }[]; open: OpenFigures[] }
let closedP: Promise<ClosedFile | null> | null = null
function loadClosed(): Promise<ClosedFile | null> {
  if (closedP && Date.now() - closedAt < 5 * 60_000) return closedP
  closedAt = Date.now()
  closedP = fetch(CLOSED_URL, { cache: 'no-store' })
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => {
      if (!d || !Array.isArray(d.positions)) return null
      const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)
      const str = (x: unknown) => (typeof x === 'string' ? x.slice(0, 24) : '')
      // a token's name on the closed line: IBEX's own for a curated token; for any other, what the
      // token calls itself, cleaned, and marked with part of its address when it copies a listed
      // name (Auditor, 2026-11-30). A row from before the file carried addresses is a curated pool.
      const side = (addr: unknown, sym: unknown): string => {
        if (typeof addr !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(addr)) return cleanSymbol(sym)
        return CURATED_TOKENS.get(addr.toLowerCase())?.symbol ?? communitySymbol(addr, sym).symbol
      }
      const out: { owner: string; p: ClosedPosition }[] = []
      // every field the page formats is checked here: one malformed row is dropped, not rendered
      for (const r of d.positions as Record<string, unknown>[]) {
        if (!r || typeof r !== 'object' || !fin(r.id) || typeof r.owner !== 'string') continue
        const ok = r.priced === true && fin(r.depositUsd) && fin(r.receivedUsd) && fin(r.gasUsd) && fin(r.resultUsd) && (r.depositUsd as number) > 0
          && (r.readsUsd === undefined || fin(r.readsUsd))
        out.push({
          owner: r.owner.toLowerCase(),
          p: {
            id: r.id, pair: side(r.t0, r.sym0) && side(r.t1, r.sym1) ? `${side(r.t0, r.sym0)} / ${side(r.t1, r.sym1)}` : 'pool', how: str(r.how) || 'closed',
            poolId: typeof r.poolId === 'string' && /^0x[0-9a-fA-F]{64}$/.test(r.poolId) ? r.poolId.toLowerCase() : null,
            opened: fin(r.opened) ? r.opened : null, closed: fin(r.closed) ? r.closed : null,
            rebalances: Number.isSafeInteger(r.rebalances) && (r.rebalances as number) >= 0 ? r.rebalances as number : null,
            usd: ok ? { deposited: r.depositUsd as number, received: r.receivedUsd as number, gas: r.gasUsd as number,
                        reads: fin(r.readsUsd) ? r.readsUsd : 0, result: r.resultUsd as number } : null,
            why: ok ? null : (typeof r.why === 'string' ? cleanWhy(r.why) : null),
          },
        })
      }
      return { generated: fin(d.generated) ? d.generated : null, head: fin(d.head) ? d.head : null, rows: out, open: readOpen(d.open) }
    })
    .catch(() => null)
  return closedP
}
/** The box's reason, as plain text and short: it is shown and written to the CSV */
function cleanWhy(s: string): string {
  return s.replace(/[^\x20-\x7E]/g, ' ').slice(0, 160)
}

/** The box's open list (docs/design_my_positions.md 5b), every field checked: a malformed row is dropped,
 *  and the page then says "counting…" for that position rather than show a figure. */
function readOpen(raw: unknown): OpenFigures[] {
  if (!Array.isArray(raw)) return []
  const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)
  const big = (x: unknown): bigint | null => (typeof x === 'string' && /^[0-9]{1,78}$/.test(x) ? BigInt(x) : null)
  const out: OpenFigures[] = []
  for (const r of raw as Record<string, unknown>[]) {
    if (!r || typeof r !== 'object' || !fin(r.id) || typeof r.owner !== 'string' || typeof r.poolId !== 'string' || !fin(r.asOf)) continue
    if (!fin(r.deposits) || !Array.isArray(r.ranges) || !r.ranges.every((x) => Number.isSafeInteger(x) && x >= 0)) continue
    const c = r.counters as Record<string, unknown> | undefined
    const rewards = big(c?.rewards), fees0 = big(c?.fees0), fees1 = big(c?.fees1)
    if (rewards == null || fees0 == null || fees1 == null || !fin(c?.rebalances)) continue
    const priced = r.priced === true && fin(r.depositUsd) && fin(r.paidOutUsd) && fin(r.gasUsd) && fin(r.readsUsd)
      && (r.depositUsd as number) > 0 && big(r.gasWei) != null
    out.push({
      id: r.id, owner: r.owner.toLowerCase(), poolId: r.poolId.toLowerCase(), asOf: r.asOf, deposits: r.deposits,
      ranges: (r.ranges as number[]).map((x) => BigInt(x).toString()),
      counters: { rewards, fees0, fees1, rebalances: c!.rebalances as number },
      gasWei: big(r.gasWei),
      usd: priced ? { deposited: r.depositUsd as number, paidOut: r.paidOutUsd as number, gas: r.gasUsd as number, reads: r.readsUsd as number } : null,
      why: priced ? null : (typeof r.why === 'string' ? cleanWhy(r.why) : null),
    })
  }
  return out
}

/** One owner's positions as the box last computed them: the closed ones, newest first, and the open ones by
 *  id; when the file was made (the box republishes it about every half hour, at least every six hours) and
 *  up to which block; null when the file could not be read. */
export async function fetchAccounting(owner: `0x${string}`): Promise<{
  closed: ClosedPosition[]; open: Map<number, OpenFigures>; generated: number | null; head: number | null
} | null> {
  const all = await loadClosed()
  if (!all) return null
  const me = owner.toLowerCase()
  return {
    closed: all.rows.filter((x) => x.owner === me).map((x) => x.p).sort((a, b) => (b.closed ?? 0) - (a.closed ?? 0)),
    open: new Map(all.open.filter((o) => o.owner === me).map((o) => [o.id, o])),
    generated: all.generated, head: all.head,
  }
}

// ── position replay (docs/design_position_replay.md) ────────────────────────
/** KeeperFacet.sol:43, spelled exactly (topic 0xd09e9af9…): any other spelling hashes elsewhere and the relay refuses it */
const SNUGGLE_V2_EVT = {
  name: 'SnuggleRebalanced', type: 'event',
  inputs: [
    { name: 'positionId', type: 'uint256', indexed: true }, { name: 'owner', type: 'address', indexed: true },
    { name: 'oldTokenId', type: 'uint256' }, { name: 'newTokenId', type: 'uint256' },
    { name: 'newTickLower', type: 'int24' }, { name: 'newTickUpper', type: 'int24' },
    { name: 'protocolFee0', type: 'uint256' }, { name: 'protocolFee1', type: 'uint256' },
    { name: 'wasManual', type: 'bool' }, { name: 'totalRebalances', type: 'uint32' },
  ],
} as const
/** Block times in batches: the shared client does not batch (chain.ts), and a position with a hundred re-cuts
 *  would otherwise be a hundred requests. The fallback moves to the next endpoint once on a failure. */
const batchClient = createPublicClient({
  chain: client.chain,
  transport: fallback(NET.rpcs.map((u) => http(u, { batch: { batchSize: 100 } })), { rank: false }),
})
const blockTimes = new Map<number, number>()
const NEXT_ID_ABI = [{ name: 'nextPositionId', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] }] as const

export type ReplayRead =
  | { ok: true; bands: ReplayBand[]; opened: number; poolId: string; closed: boolean; tf: Tf | null }
  | { ok: false; why: string }

/** A Spot position's bands over time, complete or refused (design sections 2 and 5) */
export async function fetchReplay(id: number): Promise<ReplayRead> {
  const failed = { ok: false as const, why: "could not read this position's history, try again" }
  try {
    const p = await client.readContract({ address: VAULT2, abi: VAULT2_ABI, functionName: 'getPosition', args: [BigInt(id)] })
    const open = p.owner !== '0x0000000000000000000000000000000000000000'
    let expectedN: number, end: number
    if (open) {
      if (p.strategy !== STRATEGY_SPOT) return { ok: false, why: 'replay is for single-band positions only' }
      expectedN = Number(p.totalRebalances)
      end = Math.floor(Date.now() / 1000)
    } else {
      // withdraw deletes the position: closed only on the box's row, with its own count and close time
      const all = await loadClosed()
      if (!all) return failed   // the closed file unread is not "no closed row"
      const row = all.rows.find((x) => x.p.id === id)?.p
      if (!row) {
        // owner 0 is also what an id that never existed reads: ids start at 1 and only grow
        // (PositionBase._create), so one below nextPositionId() was created; read from the chain, not the index
        const next = await client.readContract({ address: VAULT2, abi: NEXT_ID_ABI, functionName: 'nextPositionId' })
        return { ok: false, why: id >= 1 && BigInt(id) < next ? 'this position has just closed; its replay opens once IBEX has counted it' : `there is no position #${id}` }
      }
      if (row.rebalances == null || row.closed == null) return { ok: false, why: 'IBEX has no complete record of this position' }
      expectedN = row.rebalances
      end = row.closed
    }
    const [created, recuts] = await Promise.all([
      logClient.getLogs({ address: VAULT2, event: CREATED_V2_EVT, args: { positionId: BigInt(id) }, fromBlock: VAULT2_DEPLOY_BLOCK, toBlock: 'latest' }),
      logClient.getLogs({ address: VAULT2, event: SNUGGLE_V2_EVT, args: { positionId: BigInt(id) }, fromBlock: VAULT2_DEPLOY_BLOCK, toBlock: 'latest' }),
    ])
    const c = created[0]
    if (created.length > 1) return failed
    if (c && c.args.strategy !== STRATEGY_SPOT) return { ok: false, why: 'replay is for single-band positions only' }
    const blocks = [...new Set([c, ...recuts].filter(Boolean).map((l) => Number(l!.blockNumber)))].filter((b) => !blockTimes.has(b))
    const got = await Promise.all(blocks.map((b) => batchClient.getBlock({ blockNumber: BigInt(b) })))
    got.forEach((b) => blockTimes.set(Number(b.number), Number(b.timestamp)))
    const r = replayBands(
      c ? { block: Number(c.blockNumber), logIndex: c.logIndex, lower: Number(c.args.tickLower), upper: Number(c.args.tickUpper) } : null,
      recuts.map((l) => ({ block: Number(l.blockNumber), logIndex: l.logIndex, lower: Number(l.args.newTickLower), upper: Number(l.args.newTickUpper),
                           manual: !!l.args.wasManual, n: Number(l.args.totalRebalances) })),
      expectedN, end, blockTimes)
    if (!r.ok) return r
    // the timeframe is chosen once, when read: a re-choice later would undo the user's own switch
    return { ok: true, bands: r.bands, opened: r.bands[0].from, poolId: (c!.args.poolId as string).toLowerCase(), closed: !open,
             tf: replayTf(r.bands[0].from, Math.floor(Date.now() / 1000)) }
  } catch {
    return failed
  }
}

const RECS_URL: string | undefined =
  import.meta.env.VITE_RECS_URL || (IS_TESTNET ? undefined : LIVE_RECS_URL)

async function fetchRecsFrom(url: string): Promise<BandRecs | null> {
  try {
    const r = await fetch(url, { cache: 'no-store' })
    if (!r.ok) return null
    const d = await r.json() as BandRecs
    if (!d || !d.pools || typeof d.pools !== 'object') return null
    // one malformed profile in a published file used to white-page every
    // visit to that pool (toFixed on a null); drop what does not parse and
    // keep the rest (gate-2 review 2026-09-07)
    const fin = (x: unknown) => typeof x === 'number' && Number.isFinite(x)
    // every number the render side calls toFixed / toLocaleString on is either finite
    // or gone (gate 2 2026-09-17): the top-level stamps, each optional profile field,
    // and the per-pool trend / gas blocks — a string in gas_usd_day threw in render
    if (!fin(d.generated)) return null   // the newest-wins key between live and bundled
    for (const k of ['samples', 'window_h', 'size_usd'] as const) if (!fin(d[k])) delete (d as Partial<BandRecs>)[k]
    const OPTIONAL: (keyof BandProfile)[] = ['est_net_pct_day', 'capacity_usd', 'book_share_pct', 'gas_usd_day',
                                             'fees_pct_day', 'emis_pct_day', 'fees_if_unstaked_pct_day']
    for (const pool of Object.values(d.pools) as (Partial<PoolRecs> & { profiles?: Record<string, Partial<BandProfile> | undefined> })[]) {
      if (!pool || typeof pool !== 'object' || !pool.profiles || typeof pool.profiles !== 'object') { if (pool) pool.profiles = {}; continue }
      if (pool.trend && !(fin(pool.trend.move_pct) && fin(pool.trend.hours) && fin(pool.trend.dvol_pct))) delete pool.trend
      if (pool.gas && !(fin(pool.gas.rebalance_gas) && fin(pool.gas.track_gas) && fin(pool.gas.gwei) && fin(pool.gas.eth_usd))) delete pool.gas
      for (const k of Object.keys(pool.profiles)) {
        const pr = pool.profiles[k]
        if (!pr || !fin(pr.width_bps) || !fin(pr.delay_s) || !fin(pr.rebal_per_day) || !fin(pr.in_range_pct)) { delete pool.profiles[k]; continue }
        for (const f of OPTIONAL) if (pr[f] !== undefined && !fin(pr[f])) delete pr[f]
      }
    }
    // the app looks a pool up by its address as spelled in VAULT_POOLS; the file is keyed by
    // the checksum. One hand-typed listing with the wrong letter case had no cards for nine
    // days (uni WETH/VIRTUAL, found 2026-10-01): alias every listed pool by a case-blind match.
    const byLower = new Map(Object.keys(d.pools).map((k) => [k.toLowerCase(), k] as const))
    for (const vp of allPools()) {
      const k = byLower.get(vp.pool.toLowerCase())
      if (k && k !== vp.pool && !d.pools[vp.pool]) d.pools[vp.pool] = d.pools[k]
    }
    return d
  } catch { return null }
}

let recsOnce: Promise<BandRecs | null> | undefined
export function fetchBandRecs(): Promise<BandRecs | null> {
  return recsOnce ??= (async () => {
    // Live copy and bundled copy, newest `generated` wins: a blob outage
    // degrades to older data rather than blank cards, and a box that stops
    // publishing can never pin the board to a stale blob past a newer
    // bundled file — the "updated X ago" stamp stays honest either way.
    const bust = RECS_URL ? `${RECS_URL}${RECS_URL.includes('?') ? '&' : '?'}t=${Date.now()}` : null
    const [live, bundled] = await Promise.all([
      bust ? fetchRecsFrom(bust) : Promise.resolve(null),
      fetchRecsFrom('/band_recommendations.json'),
    ])
    if (live && bundled) return live.generated >= bundled.generated ? live : bundled
    return live ?? bundled
  })()
}

// ── zap ──────────────────────────────────────────────────────────────────────

/** IbexZap. Set to null to hide the zap from the deposit form without
 *  touching anything else. */
export const ZAP: `0x${string}` | null = NET.zap

/** Swap venue the zap routes through, per pool venue. On testnet both point
 *  at the deployed SwapRouter02 (kind 2 — the uni calling convention). */
export const ZAP_ROUTER: Record<V3Venue, { addr: `0x${string}`; kind: number }> = {
  up: { addr: NET.upRouter, kind: IS_TESTNET ? 2 : 1 },
  uni: { addr: NET.uniRouter, kind: 2 },
}

export const ZAP_ABI = [
  { name: 'zap', type: 'function', stateMutability: 'nonpayable',
    inputs: [
      { name: 'tokenIn', type: 'address' }, { name: 'tokenOut', type: 'address' },
      { name: 'amountIn', type: 'uint256' }, { name: 'swapAmount', type: 'uint256' },
      { name: 'kind', type: 'uint8' }, { name: 'router', type: 'address' },
      { name: 'spacingOrFee', type: 'int24' }, { name: 'minOut', type: 'uint256' },
      { name: 'deadline', type: 'uint256' }],
    outputs: [{ type: 'uint256' }, { type: 'uint256' }] },
  // the zap's refusals by name (gate-2 review 2026-09-07): Undersold is the
  // slippage floor a user will actually meet
  { name: 'Undersold', type: 'error', inputs: [{ type: 'uint256' }, { type: 'uint256' }] },
  { name: 'Overspent', type: 'error', inputs: [{ type: 'uint256' }, { type: 'uint256' }] },
  { name: 'RouterNotAllowed', type: 'error', inputs: [{ type: 'address' }] },
  { name: 'Residue', type: 'error', inputs: [{ type: 'address' }, { type: 'uint256' }] },
  ...(['Expired', 'SwapTooLarge', 'NothingIn', 'BadKind', 'Reentrancy'] as const)
    .map((name) => ({ name, type: 'error', inputs: [] } as const)),
] as const

// ── the swap before a deposit into a Uniswap V4 pool (docs/design_v4_swap_in.md) ──────────────

const SWAP_REF_ABI = [
  { name: 'observePair', type: 'function', stateMutability: 'view',
    inputs: [{ type: 'address' }, { type: 'address' }, { type: 'uint32[]' }], outputs: [{ type: 'int56[]' }] },
  { name: 'references', type: 'function', stateMutability: 'view', inputs: [{ type: 'address' }],
    outputs: [{ name: 'poolId', type: 'bytes32' }, { name: 'pool', type: 'address' }, { name: 'hub', type: 'address' }, { name: 'tokenIs0', type: 'bool' }] },
] as const

/** a curated pool the swap could go through, as it stands now */
export interface SwapCandidate {
  pool: VaultPool
  tick: number; feePips: number; liquidity: number
  /** it is the price reference of one of the two tokens: the swap pool only when nothing else is left (rule 1) */
  isReference: boolean
}
/** What a swap before a V4 deposit can go through. `none` carries the reason no swap is offered. */
export type SwapVia =
  | { state: 'ok'; v4Tick: number; v4SqrtP: number; avgTick: number; candidates: SwapCandidate[] }
  | { state: 'none'; reason: string }

/** The curated up. and Uniswap V3 pools of a V4 pool's own pair that may carry the swap, with the
 *  curated 5-minute average of the pair (the price reference the pool's facade reads) and the V4
 *  pool's tick. Left out here: a community pool (never a candidate), a pool the vault has delisted, a pool under the depth floor
 *  a price reference must pass (PRICE_REF_MIN_USD, the keeper's count). The planner applies the
 *  rest (zap2.ts). Null when a read failed: the caller keeps what it had. */
export async function fetchSwapVia(vp: VaultPool): Promise<SwapVia | null> {
  if (vp.venue !== 'v4') return null
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
  const pools = VAULT_POOLS.filter((p) => p.venue !== 'v4' && same(p.token0.addr, vp.token0.addr) && same(p.token1.addr, vp.token1.addr))
  const unlisted = { state: 'none', reason: 'No swap here: IBEX lists no up. or Uniswap V3 pool of these two tokens. Bring both tokens.' } as const
  if (pools.length === 0) return unlisted
  try {
    const ref = await client.readContract({ address: vp.pool, abi: FACADE_KEY_ABI, functionName: 'priceReference' })
    const window = [PRICE_REF_WINDOW_S, 0] as const
    const [here, pair, ref0, ref1, lvl0, lvl1] = await client.multicall({
      contracts: [
        { address: vp.pool, abi: slotAbi(vp), functionName: 'slot0' },
        { address: ref, abi: SWAP_REF_ABI, functionName: 'observePair', args: [vp.token0.addr, vp.token1.addr, window] },
        { address: ref, abi: SWAP_REF_ABI, functionName: 'references', args: [vp.token0.addr] },
        { address: ref, abi: SWAP_REF_ABI, functionName: 'references', args: [vp.token1.addr] },
        // each token's own level against the dollar token, for the depth count
        { address: ref, abi: SWAP_REF_ABI, functionName: 'observePair', args: [vp.token0.addr, USDG, window] },
        { address: ref, abi: SWAP_REF_ABI, functionName: 'observePair', args: [vp.token1.addr, USDG, window] },
      ],
      allowFailure: true,
    })
    if (here.status !== 'success' || ref0.status !== 'success' || ref1.status !== 'success') return null
    // no curated average of the pair (a token with no reference, a reference removed): no swap
    if (pair.status !== 'success') return { state: 'none', reason: 'No swap just now: no average price for these two tokens. Bring both tokens, or try later.' }
    const avgOf = (cum: unknown) => { const c = cum as readonly bigint[]; return Math.floor(Number(c[1] - c[0]) / PRICE_REF_WINDOW_S) }
    const avgTick = avgOf(pair.result)
    // dollars per raw unit: the dollar token is a millionth; another token from its level against it
    const usdOf = (tok: string, lvl: typeof lvl0): number | null =>
      same(tok, USDG) ? 1e-6 : lvl.status === 'success' ? Math.pow(1.0001, avgOf(lvl.result)) / 1e6 : null
    const [usd0, usd1] = [usdOf(vp.token0.addr, lvl0), usdOf(vp.token1.addr, lvl1)]
    const refPools = [ref0.result, ref1.result].map((r) => ((r as readonly unknown[])[1] as string).toLowerCase())

    const state = await client.multicall({
      contracts: pools.flatMap((p) => [
        { address: p.pool, abi: slotAbi(p), functionName: 'slot0' },
        { address: p.pool, abi: POOL_FEE_ABI, functionName: 'fee' },
        { address: p.pool, abi: POOL_LIQ_ABI, functionName: 'liquidity' },
        // still listed on the vault: removePool, the brake for one pool, takes it out of the swap path too (Checker, 2026-12-04)
        { address: VAULT2, abi: VAULT_ABI, functionName: 'approvedPools', args: [p.poolId] },
      ] as const),
      allowFailure: false,
    })
    const N = 4
    const read = new Map(pools.map((p, i) => [p.pool.toLowerCase(), {
      spot: Number((state[i * N] as readonly unknown[])[1]), liq: Number(state[i * N + 2] as bigint),
      spacing: p.tickSpacing, net: new Map<number, number>(),
    }] as const))
    await readDepthNets(pools, read)
    const candidates: SwapCandidate[] = []
    let listed = 0
    pools.forEach((p, i) => {
      const r = read.get(p.pool.toLowerCase())!
      const cfg = state[i * N + 3] as readonly unknown[]
      if (cfg[5] !== true || !same(cfg[0] as string, p.pool)) return
      listed++
      // the depth floor; a pool whose dollars cannot be counted is not a candidate
      if (usd0 === null || usd1 === null || !(depthUsd(r, usd0, usd1) >= PRICE_REF_MIN_USD)) return
      candidates.push({ pool: p, tick: r.spot, feePips: Number(state[i * N + 1] as number), liquidity: r.liq,
                        isReference: refPools.includes(p.pool.toLowerCase()) })
    })
    if (listed === 0) return unlisted
    if (candidates.length === 0) return { state: 'none', reason: 'No swap just now: the pools of these two tokens are too thin. Bring both tokens.' }
    const slot = (here as { result: readonly unknown[] }).result
    return { state: 'ok', v4Tick: Number(slot[1]), v4SqrtP: Number(slot[0]) / 2 ** 96, avgTick, candidates }
  } catch { return null }
}

// ── a swap in the Uniswap V4 pool itself (docs/design_v4_zap.md) ─────────────────────────────

/** IbexZapV4. null hides every swap in a V4 pool. */
export const ZAP_V4: `0x${string}` | null = NET.zapV4
const V4_KEY = { type: 'tuple', components: [
  { name: 'currency0', type: 'address' }, { name: 'currency1', type: 'address' }, { name: 'fee', type: 'uint24' },
  { name: 'tickSpacing', type: 'int24' }, { name: 'hooks', type: 'address' }] } as const
export const ZAP_V4_ABI = [
  { name: 'zap', type: 'function', stateMutability: 'nonpayable',
    inputs: [
      { name: 'key', ...V4_KEY }, { name: 'zeroForOne', type: 'bool' }, { name: 'amountIn', type: 'uint256' },
      { name: 'swapAmount', type: 'uint256' }, { name: 'minOut', type: 'uint256' },
      { name: 'sqrtPriceLimitX96', type: 'uint160' }, { name: 'deadline', type: 'uint256' }],
    outputs: [{ type: 'uint256' }, { type: 'uint256' }] },
  { name: 'Undersold', type: 'error', inputs: [{ type: 'uint256' }, { type: 'uint256' }] },
  { name: 'PartialFill', type: 'error', inputs: [{ type: 'uint256' }, { type: 'uint256' }] },
  { name: 'ShortArrival', type: 'error', inputs: [{ type: 'uint256' }, { type: 'uint256' }] },
  { name: 'BalanceFell', type: 'error', inputs: [{ type: 'address' }] },
  ...(['Expired', 'NothingIn', 'BadSwapAmount', 'BadKey', 'BadDelta', 'Reentrancy', 'NotPoolManager', 'NoEthHere'] as const)
    .map((name) => ({ name, type: 'error', inputs: [] } as const)),
] as const
const V4_KEYS_ABI = [
  { name: 'keys', type: 'function', stateMutability: 'view', inputs: [{ type: 'uint24' }], outputs: V4_KEY.components },
] as const
const FACADE_BOUND_ABI = [
  { name: 'maxOffsetTicks', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'int24' }] },
] as const
const V4_QUOTER_ABI = [
  { name: 'quoteExactInputSingle', type: 'function', stateMutability: 'nonpayable',
    inputs: [{ name: 'params', type: 'tuple', components: [
      { name: 'poolKey', ...V4_KEY }, { name: 'zeroForOne', type: 'bool' }, { name: 'exactAmount', type: 'uint128' }, { name: 'hookData', type: 'bytes' }] }],
    outputs: [{ name: 'amountOut', type: 'uint256' }, { name: 'gasEstimate', type: 'uint256' }] },
] as const

/** Did the CONTRACT refuse, rather than the read fail? viem gives an RPC's own internal error (-32603) the class of a
 *  revert, so only a refusal that carries the contract's revert data counts (Auditor LOW at acbea15): hex, four bytes or
 *  more, since an RPC can put its own text there */
const contractRefused = (e: unknown): boolean => {
  const cause = e instanceof ContractFunctionExecutionError ? e.cause : e
  return cause instanceof ContractFunctionRevertedError && /^0x[0-9a-f]{8,}$/i.test(String(cause.raw))
}

export interface V4Key { currency0: `0x${string}`; currency1: `0x${string}`; fee: number; tickSpacing: number; hooks: `0x${string}` }
/** A V4 pool as a swap needs it: its key, its live tick, the price the vault holds it to (`fairTick`: the curated
 *  five-minute average of the pair, or an observed pool's own median) and how far from it the pool may be.
 *  'noprice': there is no such price now. A read that failed throws. */
export type V4SwapState = { state: 'ok'; key: V4Key; tick: number; sqrtP: number; fairTick: number; boundTicks: number } | { state: 'noprice' }
export async function fetchV4SwapState(vp: VaultPool): Promise<V4SwapState> {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
  const [cfg, id, slot, bound, ref] = await client.multicall({
    contracts: [
      { address: VAULT2, abi: VAULT_ABI, functionName: 'approvedPools', args: [vp.poolId] },
      { address: vp.pool, abi: FACADE_KEY_ABI, functionName: 'poolId' },
      { address: vp.pool, abi: slotAbi(vp), functionName: 'slot0' },
      { address: vp.pool, abi: FACADE_BOUND_ABI, functionName: 'maxOffsetTicks' },
      { address: vp.pool, abi: FACADE_KEY_ABI, functionName: 'priceReference' },
    ],
    allowFailure: false,
  })
  const rec = cfg as readonly unknown[]
  const adapter = String(rec[6]) as `0x${string}`
  // the key comes from IBEX's own adapter and must be the very pool the position was in
  if (!same(String(rec[0]), vp.pool) || !isV4Adapter(adapter)) throw new Error('not a V4 pool of the vault')
  const k = await client.readContract({ address: adapter, abi: V4_KEYS_ABI, functionName: 'keys', args: [Number(rec[3])] })
  const key: V4Key = { currency0: k[0], currency1: k[1], fee: k[2], tickSpacing: k[3], hooks: k[4] }
  const held = (c: string) => (same(c, ZERO_ADDR) ? NET.weth : c)
  if (!same(v4PoolId(key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks), id)
    || !same(held(key.currency0), vp.token0.addr) || !same(held(key.currency1), vp.token1.addr)) throw new Error('the pool key does not match')
  let fairTick: number
  try {
    if (vp.observed) fairTick = Number(await client.readContract({ address: vp.observed.observer, abi: OBSERVER_ABI, functionName: 'median', args: [id] }))
    else {
      const cum = await client.readContract({ address: ref, abi: SWAP_REF_ABI, functionName: 'observePair', args: [vp.token0.addr, vp.token1.addr, [PRICE_REF_WINDOW_S, 0]] })
      fairTick = Math.floor(Number(cum[1] - cum[0]) / PRICE_REF_WINDOW_S)
    }
  } catch (e) {
    // the contract's own refusal means there is no price now; anything else is a read that failed
    if (contractRefused(e)) return { state: 'noprice' }
    throw e
  }
  return { state: 'ok', key, tick: Number((slot as readonly unknown[])[1]), sqrtP: Number((slot as readonly unknown[])[0]) / 2 ** 96, fairTick, boundTicks: Number(bound) }
}
/** the liquidity around the pool's price, for sizing a swap (zap2.ts, PoolBook). A read that failed throws. */
export async function fetchV4Book(vp: VaultPool, st: { tick: number; sqrtP: number }) {
  const liq = Number(await client.readContract({ address: vp.pool, abi: DEPTH_ABI, functionName: 'liquidity' }))
  const r: DepthRead = { spot: st.tick, liq, spacing: vp.tickSpacing, net: new Map() }
  await readDepthNets([vp], new Map([[vp.pool.toLowerCase(), r]]))
  return { tick: st.tick, sqrtP: st.sqrtP, liq, net: r.net }
}

/** What the pool pays for `amount` now, from Uniswap's quoter: the real swap with the pool's real hook, undone. Asked
 *  as the wallet that will swap, because a hook may answer by who is asking. null when the pool refuses the swap or
 *  cannot fill it; a read that failed throws. */
export async function quoteV4(key: V4Key, zeroForOne: boolean, amount: bigint, from: `0x${string}`): Promise<bigint | null> {
  if (!NET.v4Quoter) return null
  try {
    const r = await client.simulateContract({ address: NET.v4Quoter, abi: V4_QUOTER_ABI, functionName: 'quoteExactInputSingle',
      args: [{ poolKey: key, zeroForOne, exactAmount: amount, hookData: '0x' }], account: from })
    return r.result[0]
  } catch (e) {
    if (contractRefused(e)) return null
    throw e
  }
}

/** Live tick and pool fee — what the zap needs to size the swap. The fee comes
 *  from the vault's own pool record rather than the pool, so the number we
 *  quote with is the one the vault considers authoritative. */
export async function fetchZapPoolState(
  vp: VaultPool,
): Promise<{ tick: number; feePips: number; liquidity: number } | null> {
  try {
    // active liquidity comes along so the zap can account for the price its own
    // swap moves; without it the quote assumes an infinitely deep pool
    // The swap fee comes from the POOL, not the vault record: for up. pools the
    // record's `fee` slot holds the tick spacing (10/60), and quoting a 1% pool
    // as 0.001% set minOut above any real fill, so the zap reverted Undersold
    // on ordinary drift (audit 2026-09-07). The uni router still takes the
    // record's fee, which is the real fee there.
    const [slot0, fee, liq] = await client.multicall({
      contracts: [
        { address: vp.pool, abi: slotAbi(vp), functionName: 'slot0' },
        { address: vp.pool, abi: POOL_FEE_ABI, functionName: 'fee' },
        { address: vp.pool, abi: POOL_LIQ_ABI, functionName: 'liquidity' },
      ],
      allowFailure: false,
    })
    return {
      tick: Number((slot0 as readonly unknown[])[1]),
      feePips: Number(fee as number),
      liquidity: Number(liq as bigint),
    }
  } catch { return null }
}

const POOL_LIQ_ABI = [
  { name: 'liquidity', type: 'function', stateMutability: 'view',
    inputs: [], outputs: [{ type: 'uint128' }] },
] as const
const POOL_FEE_ABI = [
  { name: 'fee', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint24' }] },
] as const

const VOTER_ABI = [
  { name: 'gauges', type: 'function', stateMutability: 'view',
    inputs: [{ type: 'address' }], outputs: [{ type: 'address' }] },
] as const

const GAUGE_EARNED_ABI = [
  { name: 'earned', type: 'function', stateMutability: 'view',
    inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'uint256' }] },
] as const

// gauge + reward adapter are static per pool — resolve once, keep for the session
const gaugeInfo = new Map<string, { gauge: `0x${string}`; adapter: `0x${string}` } | null>()

/** Live unclaimed UP for a staked position, read straight from its gauge.
 *  The position's cumulativeRewards counter only moves when rewards are
 *  actually claimed (keeper harvest or withdraw), so a position quietly
 *  accruing in the gauge shows 0 UP until the very end — 2026-09-01 a
 *  1.62 UP payout surfaced only at withdraw. The gauge accounts staked
 *  NFTs under the pool's reward adapter, hence earned(adapter, tokenId).
 *  Returns 0n for non-gauged pools and unstaked positions (gauge reverts). */
/** UP accrued in the gauge for this position. `null` means the gauge does not
 *  know the position — the deposit-time stake failed (a documented live case)
 *  and it earns nothing until stakePosition() is called. A transport failure
 *  reads as 0n, never as unstaked (audit 2026-09-07). */
export async function fetchPendingUp(vp: VaultPool, tokenId: bigint, vault: `0x${string}` = VAULT2): Promise<bigint | null> {
  if (!vp.gauged || !NET.voter) return 0n
  try {
    // each vault stakes through its own reward adapter, and the gauge's earned()
    // is keyed by that adapter — so the cache is per vault as well as per pool
    const key = `${vault.toLowerCase()}:${vp.poolId}`
    let info = gaugeInfo.get(key)
    if (info === undefined) {
      const [gauge, cfg] = await client.multicall({
        contracts: [
          { address: NET.voter, abi: VOTER_ABI, functionName: 'gauges', args: [vp.pool] },
          { address: vault, abi: VAULT_ABI, functionName: 'approvedPools', args: [vp.poolId] },
        ],
        allowFailure: false,
      })
      const g = gauge as `0x${string}`
      const adapter = (cfg as readonly unknown[])[7] as `0x${string}`
      info = /^0x0{40}$/.test(g) || /^0x0{40}$/.test(adapter) ? null : { gauge: g, adapter }
      gaugeInfo.set(key, info)
    }
    if (!info) return 0n
    try {
      return await client.readContract({
        address: info.gauge, abi: GAUGE_EARNED_ABI,
        functionName: 'earned', args: [info.adapter, tokenId],
      }) as bigint
    } catch (e) {
      // a contract revert from earned() = the gauge does not hold this
      // token; anything else (RPC) is unknown, not "unstaked"
      return contractRefused(e) ? null : 0n
    }
  } catch { return 0n }
}
