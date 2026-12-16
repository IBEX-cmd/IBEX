// node buildname.test.mjs (after npm run build: it also reads the built page)
import { readFileSync, existsSync } from 'node:fs'
import assert from 'node:assert/strict'
import { entryOf, isNewer } from './src/buildname.ts'

const page = (n) => `<html><head><script type="module" crossorigin src="/assets/index-${n}.js"></script></head></html>`
assert.equal(entryOf(page('9q73HrZ4')), '/assets/index-9q73HrZ4.js')
assert.equal(entryOf(page('a_b-C')), '/assets/index-a_b-C.js')
for (const not of ['', '<html>challenge</html>', '<script type="module" src="/src/main.tsx"></script>',
  '<script src="https://elsewhere.example/assets/index-abc.js"></script>', '<link href="/assets/index-abc.css">']) assert.equal(entryOf(not), null)
assert.equal(isNewer('/assets/index-a.js', '/assets/index-b.js'), true)
assert.equal(isNewer('/assets/index-a.js', '/assets/index-a.js'), false)
assert.equal(isNewer('/assets/index-a.js', null), false)   // a challenge or an error page says nothing
assert.equal(isNewer(null, '/assets/index-b.js'), false)
const built = new URL('./dist/index.html', import.meta.url)
if (existsSync(built)) assert.match(entryOf(readFileSync(built, 'utf8')) ?? 'none', /^\/assets\/index-/)
console.log('buildname: all pass')
