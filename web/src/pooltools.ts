// What a pool list is written with: the pool's type and the two ids. No address and no chain in here: a chain's own
// list (src/chains/<chain>.pools.ts) imports this, and so does vaultdata.ts, which re-exports the two types.
import { encodeAbiParameters, keccak256, toBytes } from 'viem'

/** Venue tabs (UI decision 2026-08-25: up. and Uni V3 never share a list). */
export type Venue = 'up' | 'uni' | 'v4'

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

/** poolId = keccak256 of the registration preimage used at addPoolDirect
 *  ("up:<T0>/<T1>:ts<N>" / "uni:<T0>/<T1>:f<fee>"; the two originals predate
 *  the suffix convention). Derived at module load so a pool entry cannot
 *  carry a mistyped hash — the class of error that shipped six checksum bugs
 *  on 2026-08-31. A wrong PREIMAGE still fails loudly: the vault lookup
 *  misses and the pool renders inactive, instead of a silent wrong-id read. */
export const pid = (preimage: string) => keccak256(toBytes(preimage))

/** a V4 pool's id: the hash of its key (the two tokens in address order, fee, tick spacing, hook; no hook by default) */
export const v4PoolId = (token0: `0x${string}`, token1: `0x${string}`, feePips: number, spacing: number,
                  hooks: `0x${string}` = '0x0000000000000000000000000000000000000000') => keccak256(encodeAbiParameters(
  [{ type: 'address' }, { type: 'address' }, { type: 'uint24' }, { type: 'int24' }, { type: 'address' }],
  [token0, token1, feePips, spacing, hooks]))
