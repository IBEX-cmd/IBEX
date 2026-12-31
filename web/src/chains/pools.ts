// The chains that have a pool list, and nothing else: one line per chain. A page reads its own chain's entry
// (vaultdata.ts); a chain with no entry has no curated pool.
import type { VaultPool } from '../pooltools'
import { ROBINHOOD_POOLS, ROBINHOOD_STOCKS } from './robinhood.pools'
import { BASE_POOLS, BASE_STOCKS } from './base.pools'

export const CHAIN_POOLS: Record<number, { pools: VaultPool[]; stocks: readonly string[] }> = {
  4663: { pools: ROBINHOOD_POOLS, stocks: ROBINHOOD_STOCKS },
  8453: { pools: BASE_POOLS, stocks: BASE_STOCKS },
}
