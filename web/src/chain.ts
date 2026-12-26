// Robinhood Chain + up-keeper contract config (network via ./net)
import { createPublicClient, defineChain, fallback, http } from 'viem'
import { IS_TESTNET, NET } from './net'
import { relayPath } from './chainfacts'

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
  ...(import.meta.env.PROD && !IS_TESTNET && typeof location !== 'undefined' ? [`${location.origin}${relayPath()}`] : []),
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
export const IBEX_TOKEN = NET.ibexToken
export const WETH = NET.weth
/** the chain's dollar token (USDG on Robinhood Chain): its address, the name the page shows, its decimals */
export const DOLLAR = NET.dollarToken
export const DOLLAR_SYMBOL = NET.dollarSymbol
export const DOLLAR_DECIMALS = NET.dollarDecimals
export const UP_NFPM = NET.upNfpm
export const UNI_NFPM = NET.uniNfpm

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
