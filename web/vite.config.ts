import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  // The fork rehearsal's dev signer and RPC override (web/.env.fork, read by
  // `vite --mode fork`) must never reach any other build: a stray VITE_DEV_PK
  // or VITE_RPC in a production environment fails the build instead of being
  // inlined (review 2026-09-09).
  const env = loadEnv(mode, process.cwd(), '')
  if (mode !== 'fork' && (env.VITE_DEV_PK || env.VITE_RPC)) {
    throw new Error('VITE_DEV_PK / VITE_RPC are only allowed in --mode fork')
  }
  // V2 is the only vault and the testnet has no built-in V2 addresses (net.ts): a testnet
  // build without all three would have no vault at all
  if (env.VITE_NET === 'testnet' && !(/^0x[0-9a-fA-F]{40}$/.test(env.VITE_VAULT2 || '') &&
      /^0x[0-9a-fA-F]{40}$/.test(env.VITE_GAS_BANK2 || '') && /^\d+$/.test(env.VITE_VAULT2_BLOCK || ''))) {
    throw new Error('a testnet build needs VITE_VAULT2, VITE_GAS_BANK2 and VITE_VAULT2_BLOCK')
  }
  return { plugins: [react()] }
})
