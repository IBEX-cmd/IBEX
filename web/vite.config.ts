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
  return { plugins: [react()] }
})
