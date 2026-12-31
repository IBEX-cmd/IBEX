// The address entries of the chains configured beside the one a visitor lands on: one line per chain, each from
// a file of its own in this folder (<chain>.net.ts). One since 2026-12-29. net.ts adds these to its table.
import type { NetEntry } from '../net'
import { BASE } from './base.net'

export const MORE_NET: Record<number, NetEntry> = {
  8453: BASE,
}
