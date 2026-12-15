// Vercel packs each endpoint with @vercel/nft, which also works out constant expressions and can stop on one the
// tests run without trouble: the deployment of 855d3f8 failed that way (2026-12-15) after every test had passed. This
// runs the same package over every endpoint before a push. NFT_PATH is the path of a local copy of it; Vercel may use
// another version.
//   NFT_PATH=.../node_modules/@vercel/nft node agent-api/tools/trace_check.mjs
import { createRequire } from 'node:module'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
const root = fileURLToPath(new URL('..', import.meta.url)), nft = process.env.NFT_PATH && resolve(process.env.NFT_PATH)
if (!nft || !existsSync(nft)) { console.log('@vercel/nft was not found: set NFT_PATH. Nothing was checked.'); process.exit(2) }
const { nodeFileTrace } = createRequire(import.meta.url)(nft), files = []
const walk = (d) => readdirSync(d).forEach((f) => { const p = d + '/' + f; if (statSync(p).isDirectory()) walk(p); else if (p.endsWith('.js')) files.push(p) })
walk(root + 'api')
let bad = 0
for (const f of files) try { await nodeFileTrace([f], { base: root }) } catch (e) { bad++; console.log('FAIL ', f.slice(root.length), e.message) }
console.log(bad || !files.length ? `${bad} of ${files.length} endpoints cannot be packed` : `ALL ${files.length} ENDPOINTS CAN BE PACKED`)
process.exit(bad || !files.length ? 1 : 0)
