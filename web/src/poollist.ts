import { useEffect, useSyncExternalStore } from 'react'
import { allPools, loadCommunityPools, poolsAnswered, poolsSettled, subscribePools, type VaultPool } from './vaultdata'

/** Every pool the vault lists: the curated ones at once, the community ones (read from the
 *  vault) as soon as they arrive. The array is the same object until the list changes. */
export function usePools(): VaultPool[] {
  useEffect(() => { loadCommunityPools() }, [])
  return useSyncExternalStore(subscribePools, allPools)
}

/** false until the first read of the community list has ended (see poolsSettled) */
export function usePoolsSettled(): boolean {
  return useSyncExternalStore(subscribePools, poolsSettled)
}
/** false until the community list has answered once (a failed read does not count) */
export function usePoolsAnswered(): boolean {
  return useSyncExternalStore(subscribePools, poolsAnswered)
}
