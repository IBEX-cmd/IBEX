// Robinhood Chain + up-keeper contract config (network via ./net)
import { createPublicClient, defineChain, fallback, http } from 'viem'
import { IS_TESTNET, NET } from './net'

export const robinhoodChain = defineChain({
  id: NET.chainId,
  name: NET.name,
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: NET.rpcs } },
  blockExplorers: { default: { name: 'Blockscout', url: NET.explorer } },
  // multicall3 verified present on both networks (2026-09-01)
  contracts: { multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11' } },
})

// fallback over the whole list: bare http() only ever used rpcs[0], so a 429 or
// outage on the official RPC left every visitor stuck (found 2026-09-05).
// rank:false keeps the listed order. A failed call moves to the next URL at
// once (inner transports have no retries); viem's retries wrap the whole chain.
// Reverts do not fall through — the first URL's revert is final.
export const client = createPublicClient({
  chain: robinhoodChain,
  transport: fallback(NET.rpcs.map((u) => http(u)), { rank: false }),
})

// Log queries put publicnode LAST (today: official first): publicnode answers
// every eth_getLogs, any range, with 403 "archive requests require a personal
// token" (measured 2026-09-05), so with it in front each history load paid a
// wasted round trip before the fallback reached the official RPC. State reads
// and reverts keep the order above.
// In production the same-origin relay (web/api/rpc.js; no upstream since 2026-10-03,
// so it answers from the box's index or 503s) goes
// FIRST: the official RPC rate-limits eth_getLogs so tightly that a page's
// ~10 history queries drew 429s at random (2026-09-06). Relay unconfigured or
// throttled -> it answers 503/429 and the fallback moves on to the public pair.
// Dev has no relay (Vite would answer index.html), so it starts at the publics.
const PUBLIC_LOG_RPCS = [...NET.rpcs].sort((a, b) => +a.includes('publicnode') - +b.includes('publicnode'))
const LOG_RPCS = [
  ...(import.meta.env.PROD && !IS_TESTNET && typeof location !== 'undefined' ? [`${location.origin}/api/rpc`] : []),
  ...PUBLIC_LOG_RPCS,
]
export const logClient = createPublicClient({
  chain: robinhoodChain,
  transport: fallback(LOG_RPCS.map((u) => http(u)), { rank: false }),
})

// Price windows (Swap, Sync) skip the relay. The relay can answer only vault events, from the
// box's index; price windows it could serve only from an upstream, which it has not had since
// 2026-10-03 — so each window paid a 503 round trip and a console error before the fallback
// reached the official RPC (three per dashboard load, Verify 2026-11-25). The official RPC sees
// the same price-window load as before. If the relay gets an upstream back (LOGS_RPC_URL),
// point these at logClient again.
export const priceLogClient = createPublicClient({
  chain: robinhoodChain,
  transport: fallback(PUBLIC_LOG_RPCS.map((u) => http(u)), { rank: false }),
})

export const UP_TOKEN = NET.upToken
export const WETH = NET.weth
export const USDG = NET.usdg
export const UP_NFPM = NET.upNfpm
export const UNI_NFPM = NET.uniNfpm

export interface ManagedPool {
  label: string
  venue: 'slipstream' | 'univ3'
  pool: `0x${string}`
  gauge?: `0x${string}`
  key: number   // positions()[4]: tickSpacing (slipstream) or fee (univ3) — exact pool identity
  wallet?: `0x${string}`   // engine wallet for this pool (one pool per pair per wallet)
  token0: { symbol: string; decimals: number }
  token1: { symbol: string; decimals: number }
}

// mirrors up_keeper/run.py CONFIGS — one engine wallet per pool
export const MANAGED_POOLS: ManagedPool[] = [
  {
    label: 'up. WETH/USDG', venue: 'slipstream',
    pool: '0x16679e2ac1A798865eCf1c1639e67693ddB1C220',
    gauge: '0xC39791dF403a77E8Fb0f614d60eD96f790b69343',
    key: 10,
    wallet: '0x0000000000000000000000000000000000000000',
    token0: { symbol: 'WETH', decimals: 18 }, token1: { symbol: 'USDG', decimals: 6 },
  },
  {
    label: 'up. UP/WETH', venue: 'slipstream',
    pool: '0x23D641FeCcD207E8794c593e8240444A0674C4Ba',
    gauge: '0x889D370c7cBE4F34334EAAD8498af250297266A7',
    key: 200,
    wallet: '0x0000000000000000000000000000000000000000',
    token0: { symbol: 'WETH', decimals: 18 }, token1: { symbol: 'UP', decimals: 18 },
  },
  {
    label: 'up. UP/WETH (b)', venue: 'slipstream',
    pool: '0x23D641FeCcD207E8794c593e8240444A0674C4Ba',
    gauge: '0x889D370c7cBE4F34334EAAD8498af250297266A7',
    key: 200,
    wallet: '0x0000000000000000000000000000000000000000',
    token0: { symbol: 'WETH', decimals: 18 }, token1: { symbol: 'UP', decimals: 18 },
  },
  {
    label: 'up. YARD/WETH', venue: 'slipstream',
    pool: '0xEbc250ae14467403029D4943CA4ad4B53B511f34',
    gauge: '0x8aBF9BCd988d45D620ffc271088D88CF528388C6',
    key: 2000,
    wallet: '0x0000000000000000000000000000000000000000',
    token0: { symbol: 'WETH', decimals: 18 }, token1: { symbol: 'YARD', decimals: 18 },
  },
  {
    label: 'up. NVDA/USDG', venue: 'slipstream',
    pool: '0x18A5aF4E442F8be68968Cc1f00D537F8af2D12Cd',
    gauge: '0xCeE5D9356415A28407F723b1F5837F79de7D67EC',
    key: 60,
    wallet: '0x0000000000000000000000000000000000000000',
    token0: { symbol: 'USDG', decimals: 6 }, token1: { symbol: 'NVDA', decimals: 18 },
  },
  {
    label: 'up. AAPL/USDG', venue: 'slipstream',
    pool: '0x19D55ABa3E5d2C389B7011c634725136dFDcaE33',
    gauge: '0x9E0Fb6dFb40Bb8A8F7495E2f16c40373e2c90eae',
    key: 60,
    wallet: '0x0000000000000000000000000000000000000000',
    token0: { symbol: 'USDG', decimals: 6 }, token1: { symbol: 'AAPL', decimals: 18 },
  },
  {
    label: 'up. UP/WETH (c)', venue: 'slipstream',
    pool: '0x23D641FeCcD207E8794c593e8240444A0674C4Ba',
    gauge: '0x889D370c7cBE4F34334EAAD8498af250297266A7',
    key: 200,
    wallet: '0x0000000000000000000000000000000000000000',
    token0: { symbol: 'WETH', decimals: 18 }, token1: { symbol: 'UP', decimals: 18 },
  },
  {
    label: 'up. WETH/STONKBROKER', venue: 'slipstream',
    pool: '0xB11ba9a4d345434c25d625C076f23Ad14abC6B3c',
    gauge: '0x534577F108201CDD0f121ED5f7Ff97B8994bbD07',
    key: 200,
    wallet: '0x0000000000000000000000000000000000000000',
    token0: { symbol: 'WETH', decimals: 18 }, token1: { symbol: 'STONKBROKER', decimals: 18 },
  },
  {
    label: 'uni. CASHCAT/WETH', venue: 'univ3',
    pool: '0xA70fc67C9F69da90B63a0e4C05D229954574E313',
    key: 10000,   // 1% fee tier
    wallet: '0x0000000000000000000000000000000000000000',
    token0: { symbol: 'CASHCAT', decimals: 18 }, token1: { symbol: 'WETH', decimals: 18 },
  },
  {
    label: 'uni. WETH/USDG', venue: 'univ3',
    pool: '0x52e65B17fB6E5BA00Ed806f37Afcd2DaA50271Ca',
    key: 100,   // REAL fee tier: canonical Uni V3 keys positions by fee
    wallet: '0x0000000000000000000000000000000000000000',
    token0: { symbol: 'WETH', decimals: 18 }, token1: { symbol: 'USDG', decimals: 6 },
  },
]

export const POOL_ABI = [
  { name: 'slot0', type: 'function', stateMutability: 'view', inputs: [],
    outputs: [{ type: 'uint160' }, { type: 'int24' }, { type: 'uint16' }, { type: 'uint16' }, { type: 'uint16' }, { type: 'bool' }] },
  { name: 'tickSpacing', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'int24' }] },
] as const

// Uni v3 slot0 has 7 fields; only first two are used, so a loose ABI works for both venues
export const UNI_POOL_ABI = [
  { name: 'slot0', type: 'function', stateMutability: 'view', inputs: [],
    outputs: [{ type: 'uint160' }, { type: 'int24' }, { type: 'uint16' }, { type: 'uint16' }, { type: 'uint16' }, { type: 'uint8' }, { type: 'bool' }] },
  { name: 'tickSpacing', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'int24' }] },
] as const

export const ERC20_ABI = [
  { name: 'balanceOf', type: 'function', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
] as const

export const NFPM_ABI = [
  { name: 'balanceOf', type: 'function', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
  { name: 'tokenOfOwnerByIndex', type: 'function', stateMutability: 'view',
    inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'uint256' }] },
  { name: 'positions', type: 'function', stateMutability: 'view', inputs: [{ type: 'uint256' }],
    outputs: [{ type: 'uint96' }, { type: 'address' }, { type: 'address' }, { type: 'address' }, { type: 'int24' },
              { type: 'int24' }, { type: 'int24' }, { type: 'uint128' }, { type: 'uint256' }, { type: 'uint256' },
              { type: 'uint128' }, { type: 'uint128' }] },
] as const

export const GAUGE_ABI = [
  { name: 'stakedValues', type: 'function', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256[]' }] },
  { name: 'earned', type: 'function', stateMutability: 'view', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'uint256' }] },
  { name: 'rewardRate', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
] as const
