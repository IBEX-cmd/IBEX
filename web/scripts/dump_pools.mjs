#!/usr/bin/env node
// Prints the page's pool list as DATA: every row of VAULT_POOLS as the site's own modules build it, with each
// pool's stock flag and quote side, and the venues' adapters. For a change that moves or rewrites the list: run it on
// the commit before and the commit after, and the two outputs must be the same file.
//   cd web && node scripts/dump_pools.mjs > /some/where/pools.json
// It bundles src/vaultdata.ts for node with a production environment and runs it; it reads no chain and no network.
import { rolldown } from 'rolldown'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const dir = mkdtempSync(path.join(tmpdir(), 'ibex-pools-'))
try {
  const entry = path.join(dir, 'entry.ts')
  writeFileSync(entry, `import { VAULT_POOLS, isStockPool, quoteInToken0, VENUE_ADAPTER } from ${JSON.stringify(path.resolve('src/vaultdata.ts'))}
const rows = VAULT_POOLS.map((p) => ({ ...p, stock: isStockPool(p), quoteIn0: quoteInToken0(p) }))
console.log(JSON.stringify({ n: rows.length, adapters: VENUE_ADAPTER, rows }, (_k, v) => typeof v === 'bigint' ? v.toString() : v, 1))
`)
  const b = await rolldown({ input: entry, platform: 'node', logLevel: 'silent',
    transform: { define: { 'import.meta.env': '({DEV:false,PROD:true,MODE:"production"})' } } })
  await b.write({ dir: path.join(dir, 'out'), format: 'esm', entryFileNames: 'dump.mjs' })
  await import(pathToFileURL(path.join(dir, 'out', 'dump.mjs')).href)
} finally { rmSync(dir, { recursive: true, force: true }) }
