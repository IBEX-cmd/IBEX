// lib/guide_text.js is the guide (public/llms.txt) as a module, for the MCP function, which serves it as the
// resource ibex://guide: a function on Vercel does not carry the static files. WRITTEN BY this script, never by
// hand; mcp.test.mjs fails in npm run build when the two differ.
//   node agent-api/tools/gen_guide.mjs --write      (after every change to public/llms.txt)
import { readFileSync, writeFileSync } from 'node:fs'
const here = (p) => new URL(p, import.meta.url)
const guide = readFileSync(here('../public/llms.txt'), 'utf8')
const out = '// WRITTEN BY agent-api/tools/gen_guide.mjs from public/llms.txt. Never edited by hand.\nexport const GUIDE = ' + JSON.stringify(guide) + '\n'
if (process.argv.includes('--write')) { writeFileSync(here('../lib/guide_text.js'), out); console.log('written') }
else { const same = (() => { try { return readFileSync(here('../lib/guide_text.js'), 'utf8') === out } catch { return false } })(); console.log(same ? 'lib/guide_text.js equals the guide' : 'lib/guide_text.js is NOT the guide: run with --write'); process.exit(same ? 0 : 1) }
