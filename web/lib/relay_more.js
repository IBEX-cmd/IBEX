import { BASE_RELAY } from './relay_base.js'
// The chains the relay serves beside the one a visitor lands on: one line per chain, each from a file of its own
// in this folder (relay_<chain>.js). One since 2026-12-29. web/api/rpc.js adds these to its table.
export const MORE_RELAY = {
  '8453': BASE_RELAY,
}
