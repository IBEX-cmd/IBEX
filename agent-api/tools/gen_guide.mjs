// lib/guide_text.js is the guide (public/llms.txt) and lib/kb_text.js the knowledge base (public/kb/*.md) as
// modules, for the MCP function, which serves them as the resources ibex://guide and ibex://kb/<name>: a function
// on Vercel does not carry the static files. WRITTEN BY this script, never by hand; mcp.test.mjs and kb.test.mjs
// fail in npm run build when a module and its files differ.
//   node agent-api/tools/gen_guide.mjs --write      (after every change to public/llms.txt or public/kb/)
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
const here = (p) => new URL(p, import.meta.url)
const guide = readFileSync(here('../public/llms.txt'), 'utf8')
const kb = Object.fromEntries(readdirSync(here('../public/kb/')).filter((f) => f.endsWith('.md')).sort().map((f) => [f.slice(0, -3), readFileSync(here('../public/kb/' + f), 'utf8')]))
const outs = {
  '../lib/guide_text.js': '// WRITTEN BY agent-api/tools/gen_guide.mjs from public/llms.txt. Never edited by hand.\nexport const GUIDE = ' + JSON.stringify(guide) + '\n',
  '../lib/kb_text.js': '// WRITTEN BY agent-api/tools/gen_guide.mjs from public/kb/*.md. Never edited by hand.\nexport const KB = ' + JSON.stringify(kb, null, 1) + '\n',
}
if (process.argv.includes('--write')) { for (const [p, out] of Object.entries(outs)) writeFileSync(here(p), out); console.log('written') }
else {
  const same = Object.entries(outs).every(([p, out]) => { try { return readFileSync(here(p), 'utf8') === out } catch { return false } })
  console.log(same ? 'lib/guide_text.js and lib/kb_text.js equal their files' : 'a module is NOT its files: run with --write'); process.exit(same ? 0 : 1)
}
