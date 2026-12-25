// node chainfacts.test.mjs
// A chain's facts are written in ONE place each: its outward links, data hosts, id and block windows in
// src/chainfacts.ts, its contracts and RPCs in src/net.ts, its pools in the pool list of src/vaultdata.ts.
// This walks web/src and web/api and fails on any of them written elsewhere. The exceptions are listed by file
// AND count, never by whole file: a new one fails until it is moved or listed.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import { CHAIN_FACTS, FACTS, chainOfHash, pathOf, relayPath, relayPathOf, route, savedKey, stripPrefix } from './src/chainfacts.ts'

// today's values, held to the literals they replaced
assert.deepEqual(FACTS, {
  id: 4663, name: 'Robinhood Chain', scan: 'https://robin.etherscan.io', dexscreener: 'https://dexscreener.com/robinhood',
  gecko: 'robinhood', blob: 'https://byeqiotui2qlazma.public.blob.vercel-storage.com/',
  lookbackBlocks: [400, 2000, 20000, 200000, 900000], indexStaleBlocks: 6000, routePrefix: '', keyPrefix: '', gasKeptEth: '0.0003', bundled: true,
})
// Robinhood Chain's addresses are what they always were, and every hash is Robinhood Chain's
assert.equal(route('/pools'), '#/pools')
assert.equal(route('/app/0xabc/replay/7'), '#/app/0xabc/replay/7')
assert.equal(route('/'), '#/')
for (const h of ['', '#/', '#/pools', '#/app/0xabc/deposit?w=1000', '#/positions/0x0000000000000000000000000000000000000001', '#/nonsense/x']) assert.equal(chainOfHash(h), 4663)
// one chain only for now
assert.deepEqual(Object.keys(CHAIN_FACTS), ['4663'], 'a second chain is configured before stage 2 is whole (NET, the relay, the icons and the bundled recommendations are still one chain\'s)')
// What any table of chains must hold (stage 2): the chain a visitor lands on keeps bare addresses and bare saved
// names; every other chain has a route prefix, a key prefix and a Blob folder of its own, shared with no chain.
// A route prefix may not be the name of a page: '#/pools/simulate' would then be read as the other chain's. The
// names are every first path segment the router or a link of the site's code uses, read from the source. The walk
// sees a name written straight after '#/' or after route('/ : write a new page's name that way (an alternation in
// a regex, a split of the hash or a choice inside route() is not seen).
const codeOf = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*\/\//.test(l)).map((l) => l.replace(/\s\/\/ .*$/, '')).join('\n')
const srcOf = (f) => readFileSync(new URL(`./src/${f}`, import.meta.url), 'utf8')
const PAGES = new Set()
for (const f of readdirSync(new URL('./src/', import.meta.url)).filter((n) => /\.tsx?$/.test(n)))
  for (const m of codeOf(srcOf(f)).matchAll(/(?:#\\?\/|route\([`'"]\/)([a-z0-9]+)/g)) PAGES.add(m[1])
assert.deepEqual([...PAGES].sort(), ['academy', 'app', 'docs', 'hot', 'list', 'pools', 'positions', 'suggest'], 'a page was added or removed: a chain\'s route prefix may not be its name')
const tableFaults = (table) => {
  const out = [], seen = { routePrefix: new Set(), keyPrefix: new Set(), blob: new Set() }
  if (!table[4663]) out.push('no landing chain')
  // the files shipped with the site (token icons, bundled recommendations) are one chain's: exactly one entry claims them
  if (Object.values(table).filter((f) => f.bundled === true).length !== 1 || Object.values(table).some((f) => typeof f.bundled !== 'boolean')) out.push('the bundled files are claimed by no chain or by two')
  for (const [k, f] of Object.entries(table)) {
    if (typeof f.id !== 'number') out.push(`${k}: the id is not a number`)
    if (PAGES.has(String(f.routePrefix).slice(1))) out.push(`${k}: route prefix ${f.routePrefix} is a page's name`)
    if (String(f.id) !== k) out.push(`${k}: the entry's id is ${f.id}`)
    if (f.id === 4663) { if (f.routePrefix !== '' || f.keyPrefix !== '') out.push(`${k}: the landing chain has a prefix`) }
    else {
      if (!/^\/[a-z0-9]+$/.test(f.routePrefix)) out.push(`${k}: route prefix ${JSON.stringify(f.routePrefix)}`)
      if (!/^[a-z0-9]+\.$/.test(f.keyPrefix)) out.push(`${k}: key prefix ${JSON.stringify(f.keyPrefix)}`)
    }
    if (!/^https:\/\/[a-z0-9.-]+\/([a-z0-9]+\/)*$/.test(f.blob)) out.push(`${k}: blob ${f.blob}`)
    for (const n of Object.keys(seen)) { if (seen[n].has(f[n])) out.push(`${k}: ${n} is another chain's`); seen[n].add(f[n]) }
  }
  return out
}
assert.deepEqual(tableFaults(CHAIN_FACTS), [])
{
  const R = CHAIN_FACTS[4663], good = { ...R, id: 1, routePrefix: '/x', keyPrefix: 'x.', blob: `${R.blob}x/`, bundled: false }
  assert.deepEqual(tableFaults({ 4663: R, 1: good }), [])
  for (const bad of [{ routePrefix: '' }, { keyPrefix: '' }, { blob: R.blob }, { routePrefix: 'x' }, { keyPrefix: 'x' }, { id: 2 }, { id: '1' }, { bundled: true }, { bundled: undefined },
    { blob: `${R.blob.toUpperCase()}x/` }, { blob: R.blob.replace('.com/', '.com:443/') + 'x/' },
    ...[...PAGES].map((n) => ({ routePrefix: `/${n}` }))])
    assert.notDeepEqual(tableFaults({ 4663: R, 1: { ...good, ...bad } }), [], `a second chain with ${JSON.stringify(bad)} passes`)
  assert.notDeepEqual(tableFaults({ 4663: R, 1: good, 2: { ...good, id: 2 } }), [], 'two chains with one prefix pass')
  assert.notDeepEqual(tableFaults({ 4663: { ...R, keyPrefix: 'r.' } }), [], 'the landing chain with a key prefix passes')
  assert.notDeepEqual(tableFaults({ 1: good }), [], 'a table with no landing chain passes')
}

const walk = (dir, ext) => readdirSync(new URL(`./${dir}/`, import.meta.url), { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile() && ext.test(e.name) && !/\.test\./.test(e.name))
  .map((e) => `${e.parentPath ?? e.path}/${e.name}`.replace(/\/+/g, '/').replace(/^.*\/web\//, ''))
const files = [...walk('src', /\.(ts|tsx)$/), ...walk('api', /\.js$/)]
assert.ok(files.length > 30, 'the walk found the source files')
const text = Object.fromEntries(files.map((f) => [f, readFileSync(new URL(`./${f}`, import.meta.url), 'utf8')]))
const count = (patterns) => {
  const found = {}
  for (const f of files) for (const [name, re] of Object.entries(patterns)) {
    const n = (text[f].match(re) ?? []).length
    if (n) (found[f] ??= {})[name] = n
  }
  return found
}

// 1. chain-shaped text: an explorer, a chart site, the Blob store, the chain id
assert.deepEqual(count({
  // any explorer of the Etherscan or Blockscout families, whatever the chain
  explorer: /[a-z0-9.-]*scan\.(io|org|com)|blockscout\.com/g,
  dexscreener: /dexscreener\.com/g,
  gecko: /geckoterminal\.com/g,
  blob: /public\.blob\.vercel-storage\.com/g,
  chainId: /\b4663\b|\b0x1237\b/gi,
}), {
  'src/chainfacts.ts': { explorer: 1, dexscreener: 1, blob: 1, chainId: 2 },   // the one place (the id, and its key in CHAIN_FACTS)
  'src/net.ts': { chainId: 2, explorer: 1 },            // NET: the chain id in the entry and as its key in CHAINS, and the explorer a wallet is told when the chain is added
  'src/BandChart.tsx': { gecko: 2 },                    // GeckoTerminal's API and page hosts; the chain's name in both comes from FACTS
  'src/lessons.ts': { chainId: 2 },                     // the Academy's captions, word for word from the videos
  'src/Docs.tsx': { chainId: 1 },                       // one fixed sentence of the Docs ("Chain 4663. Read the source ...")
  'api/rpc.js': { blob: 1, chainId: 1 },                // the relay's index host and the one chain it serves: a serverless function with no build step
}, 'a chain fact is written outside its one place (or an exception went away: update the list)')

// 2. every web host: one that belongs to no chain may be anywhere; any other only in the file listed for it
const NEUTRAL = new Set(['github.com', 'api.ibex.farm', 'x.com', 't.me', 'discord.com', 'www.w3.org', 'snuggle.fi', 'developers.uniswap.org',
  'blob.vercel-storage.com', 'x', 'www.geckoterminal.com', 'api.geckoterminal.com', 'dexscreener.com'])
const CHAIN_HOSTS = {
  'src/chainfacts.ts': ['byeqiotui2qlazma.public.blob.vercel-storage.com', 'robin.etherscan.io'],
  'src/net.ts': ['robinhood-rpc.publicnode.com', 'robinhoodchain.blockscout.com', 'rpc.mainnet.chain.robinhood.com'],
  'src/testnet.gen.ts': ['explorer.testnet.chain.robinhood.com', 'robinhood-sepolia-rpc.publicnode.com', 'rpc.testnet.chain.robinhood.com'],
  'api/rpc.js': ['byeqiotui2qlazma.public.blob.vercel-storage.com'],
}
const hosts = {}
for (const f of files) {
  const own = [...new Set([...text[f].matchAll(/https?:\/\/([A-Za-z0-9.-]+)/g)].map((m) => m[1].toLowerCase()))].filter((h) => !NEUTRAL.has(h)).sort()
  if (own.length) hosts[f] = own
}
assert.deepEqual(hosts, CHAIN_HOSTS, 'a web host that belongs to a chain (or an unknown one) is written outside its file')

// 3. addresses (the zero address aside). vaultdata.ts may hold them only inside its pool list
const ADDR = /0x[0-9a-fA-F]{40}\b/g, ZERO = /^0x0{40}$/
const vd = text['src/vaultdata.ts']
const from = vd.indexOf('// Curated-pool tokens'), to = vd.indexOf("/** The venues' position adapters")
assert.ok(from > 0 && to > from, "the pool list's two markers are in vaultdata.ts")
const addrs = {}
for (const f of files) {
  if (f === 'src/net.ts' || f === 'src/testnet.gen.ts') continue   // NET and the generated testnet entry: the place for them
  const t = f === 'src/vaultdata.ts' ? vd.slice(0, from) + vd.slice(to) : text[f]
  const n = (t.match(ADDR) ?? []).filter((a) => !ZERO.test(a)).length
  if (n) addrs[f] = n
}
assert.deepEqual(addrs, {
  'src/chain.ts': 1,         // Multicall3, the same address on every chain
  'src/Docs.tsx': 13,        // the Docs' contract table, fixed text
  'src/Landing.tsx': 1,      // the landing page's Contracts link (the vault); the landing page does not load the app
  'api/rpc.js': 3,           // the relay's vault set: a serverless function with no build step
}, 'an address is written outside NET, the pool list or the listed exceptions')
assert.ok((vd.slice(from, to).match(ADDR) ?? []).length > 100, 'the pool list holds its addresses')
// NET is the entry of the page's chain (stage 2): net.ts keeps one entry per chain in CHAINS, with the same chain
// ids as CHAIN_FACTS, each entry naming its own id and the chain's name, and NET is chosen from FACTS once.
{
  const n = codeOf(text['src/net.ts'])
  assert.equal(n.split('export const NET = IS_TESTNET ? TESTNET_NET : CHAINS[FACTS.id]\n').length - 1, 1, 'NET is not the entry of the page\'s chain')
  assert.equal(n.split('export const NET').length - 1, 1)
  assert.equal(n.split('CHAINS').length - 1, 2, 'CHAINS is read or written somewhere else in net.ts')
  for (const f of files) if (f !== 'src/net.ts') assert.ok(!/\bCHAINS\b/.test(codeOf(text[f])), `${f} reads CHAINS: a page holds one chain's addresses, NET`)
  const table = /export const CHAINS: Record<number, typeof ROBINHOOD> = \{([^}]*)\}\n/.exec(n)
  assert.ok(table, 'the CHAINS table is not where it was')
  const entries = [...table[1].matchAll(/(\d+):\s*([A-Z_0-9]+)/g)].map((m) => [m[1], m[2]])
  assert.deepEqual(entries.map((e) => e[0]), Object.keys(CHAIN_FACTS), 'CHAINS and CHAIN_FACTS name different chains')
  assert.equal(table[1].replace(/\s*\d+:\s*[A-Z_0-9]+\s*,?/g, '').trim(), '', 'the CHAINS table holds something else than id: ENTRY')
  // An entry of any chain but the landing one is written out whole: no spread (a copy of Robinhood Chain's entry
  // that kept `...V2` would name Robinhood Chain's vault and gas bank in another chain's transactions), its vault
  // and gas bank named in it, and none of IBEX's own contracts the address of another entry's or of V2's.
  const IBEX_FIELDS = ['vault2', 'gasBank2', 'zap', 'zapV4', 'upAdapter', 'uniAdapter', 'v4Adapter', 'v4HookAdapter', 'v4ObservedAdapter', 'readTank', 'facade', 'observer']
  const entryFaults = (src, list) => {
    const out = [], bodyOf = (nm) => new RegExp(`const ${nm} = \\{\\n([\\s\\S]*?)\\n\\}\\n`).exec(src)?.[1] ?? ''
    const ibex = (b) => IBEX_FIELDS.flatMap((f) => [...b.matchAll(new RegExp(`\\b${f}: '(0x[0-9a-fA-F]{40})'`, 'g'))].map((m) => m[1].toLowerCase()))
    const taken = new Map(ibex(bodyOf('MAINNET_V2')).map((x) => [x, 'MAINNET_V2']))
    for (const [id, nm] of list) {
      const b = bodyOf(nm), mine = ibex(b)
      if (id !== '4663') {
        if (b.includes('...')) out.push(`${nm}: a spread`)
        // each of IBEX's own fields is an address written out, null, or an object of them: never another entry's value by name
        for (const f of IBEX_FIELDS) for (const m of b.matchAll(new RegExp(`\\b${f}: ([^\\n]*)`, 'g')))
          if (!/^('0x[0-9a-fA-F]{40}'|null\b|\{)/.test(m[1])) out.push(`${nm}: ${f} is not an address written out`)
        if (/\bv4ObservedAmc: (?!null\b|\{)/.test(b)) out.push(`${nm}: v4ObservedAmc is not written out`)
        if (src.split(new RegExp(`\\b${nm}\\b`)).length - 1 !== 2) out.push(`${nm} is named somewhere besides its definition and the table`)
        for (const f of ['vault2', 'gasBank2']) if (!new RegExp(`(?:^|\\n)  ${f}: '0x[0-9a-fA-F]{40}'`).test(b)) out.push(`${nm}: no ${f} of its own`)
      }
      for (const x of mine) { if (taken.has(x) && taken.get(x) !== nm) out.push(`${nm}: ${x} is ${taken.get(x)}'s`); taken.set(x, nm) }
    }
    return out
  }
  assert.deepEqual(entryFaults(n, entries), [])
  {
    const A = (c) => `0x${c.repeat(40)}`, tail = "\n  chainId: 1,\n  name: 'X',\n}\n"
    const own = `const OTHER = {\n  vault2: '${A('1')}' as \`0x\${string}\`,\n  gasBank2: '${A('2')}',\n  zap: '${A('3')}',${tail}`
    const two = [...entries, ['1', 'OTHER']]
    assert.deepEqual(entryFaults(n + own + 'const T = { 1: OTHER }\n', two), [], 'a second entry with contracts of its own is refused')
    const rob = /const ROBINHOOD = \{\n([\s\S]*?)\n\}\n/.exec(n)[1], robZap = /\bzap: '(0x[0-9a-fA-F]{40})'/.exec(rob)[1]
    for (const [why, bad] of [
      ['a copy that kept ...V2', `const OTHER = {\n${rob.replace('chainId: 4663', 'chainId: 1')}\n}\n`],
      ['...ROBINHOOD', `const OTHER = {\n  ...ROBINHOOD,${tail}`],
      ['Robinhood Chain\'s vault', own.replace(A('1'), /vault2: '(0x[0-9a-fA-F]{40})'/.exec(n)[1])],
      ['Robinhood Chain\'s zap in other letters', own.replace(A('3'), robZap.toUpperCase().replace('0X', '0x'))],
      ['no gas bank', own.replace(`\n  gasBank2: '${A('2')}',`, '')],
      ['Robinhood Chain\'s zap by name', own.replace(`'${A('3')}'`, 'ROBINHOOD.zap')],
      ['an address in double quotes', own.replace(`'${A('3')}'`, `"${robZap}"`)],
      ['Robinhood Chain\'s observed pool by name', own.replace(tail, `\n  v4ObservedAmc: ROBINHOOD.v4ObservedAmc,${tail}`)],
      ['a write after the table', own + 'Object.assign(OTHER, MAINNET_V2)\n'],
    ]) assert.notDeepEqual(entryFaults(n + bad + 'const T = { 1: OTHER }\n', two), [], `a second entry with ${why} passes`)
  }
  for (const [id, name] of entries) {
    const body = new RegExp(`const ${name} = \\{\\n([\\s\\S]*?)\\n\\}\\n`).exec(n)
    assert.ok(body, `no entry ${name}`)
    assert.ok(body[1].includes(`\n  chainId: ${id},\n`), `${name} does not name chain ${id}`)
    assert.ok(body[1].includes(`\n  name: '${CHAIN_FACTS[id].name}',\n`), `${name} has another name than the chain's facts`)
  }
}
// The relay (stage 2): the site asks it through relayPath() alone: bare for the landing chain, as always; any other
// chain names itself. The relay serves the one chain FACTS names and refuses a request that names another.
assert.equal(relayPath(), '/api/rpc')
assert.equal(relayPath(true), '/api/rpc?status=1')
assert.equal(relayPathOf({ ...FACTS, id: 1, routePrefix: '/x' }), '/api/rpc?chain=1')
assert.equal(relayPathOf({ ...FACTS, id: 1, routePrefix: '/x' }, true), '/api/rpc?status=1&chain=1')
{
  const asks = {}
  for (const f of files) { const k = (codeOf(text[f]).match(/api\/rpc/g) ?? []).length; if (k && f.startsWith('src/')) asks[f] = k }
  assert.deepEqual(asks, { 'src/chainfacts.ts': 1 }, 'the relay is asked somewhere else than through relayPath()')
  assert.equal(codeOf(text['src/chain.ts']).split('`${location.origin}${relayPath()}`').length - 1, 1)
  assert.equal(codeOf(text['src/vaultdata.ts']).split('fetch(`${location.origin}${relayPath(true)}`').length - 1, 1)
  const r = codeOf(text['api/rpc.js'])
  assert.ok(r.includes(`const RELAY_CHAIN = '${FACTS.id}'\n`), 'the relay serves another chain than the site\'s')
  assert.ok(r.indexOf("searchParams.getAll('chain')") > 0 && r.indexOf("searchParams.getAll('chain')") < r.indexOf("searchParams.has('status')"), 'the relay answers before it has looked at the chain')
}
// The files shipped with the site are one chain's (stage 2): the icons' list is used, and the bundled recommendations
// are fetched, only on the pages of the chain that claims them; a recommendations file that names a chain is read
// only on that chain's pages, wherever it came from.
{
  assert.equal(FACTS.bundled, true)
  assert.equal(codeOf(text['src/Pools.tsx']).split('const TOKEN_ICONS: Record<string, string> = FACTS.bundled ? tokenIcons : {}\n').length - 1, 1, 'the icons are used whatever the page\'s chain')
  assert.equal(codeOf(text['src/Pools.tsx']).split('tokenIcons').length - 1, 2, 'the icons\' list is read somewhere else')
  const v = codeOf(text['src/vaultdata.ts'])
  assert.equal(v.split("FACTS.bundled ? fetchRecsFrom('/band_recommendations.json') : Promise.resolve(null)").length - 1, 1, 'the bundled recommendations are fetched whatever the page\'s chain')
  assert.equal(v.split("'/band_recommendations.json'").length - 1, 1)
  assert.equal(v.split('if (fileChain != null && fileChain !== NET.chainId) return null').length - 1, 1, 'a recommendations file of another chain is read')
  assert.ok(v.indexOf('fileChain !== NET.chainId') < v.indexOf("if (!fin(d.generated)) return null"), 'the file\'s chain is looked at after its figures')
}
// the landing page's vault is NET's
assert.ok(text['src/net.ts'].includes("vault2: '0xb5f57050a16fa7054fdf59b241f34ac99b713369'") && text['src/Landing.tsx'].includes('/address/0xb5f57050a16fa7054fdf59b241f34ac99b713369'))

// 4. routes: a '#/' in code (comments aside) only where routes are READ, and in the agent links, which are
// Robinhood Chain's for good
const routes = {}
for (const f of files) {
  const n = (codeOf(text[f]).match(/#\\?\//g) ?? []).length
  if (n) routes[f] = n
}
assert.deepEqual(routes, {
  'src/main.tsx': 16, // the router: the one place that reads the address
  'src/agentlink.ts': 4,  // the agent links' readers and the hash a used link leaves, all as the ROUTER knows them (prefix off)
  'src/hunt.ts': 1,  // the list link's reader ('#/list/<address>'), handed the address as the router knows it (pathOf, in main.tsx)
}, 'a route is written without route() (src/chainfacts.ts), or read outside the router')
// a hash put together from parts ('#' + path, `#${path}`) is a route too: only route() itself builds one
const built = {}
for (const f of files) {
  const n = (codeOf(text[f]).match(/(['"])#\1\s*\+|`#\$\{|\/#\$\{|\/#['"]\s*\+/g) ?? []).length
  if (n) built[f] = n
}
assert.deepEqual(built, {
  'src/chainfacts.ts': 4, // route(), chainOfHash() and stripPrefix() (twice)
  'src/BandChart.tsx': 1, 'src/Ibex.tsx': 3, 'src/ZapOutFlow.tsx': 1, // position numbers as text (#12), not addresses
}, 'a hash is put together outside route() and chainOfHash() (src/chainfacts.ts)')
// the send refuses when the address bar names another chain than the page's, and BEFORE it asks the wallet anything
{
  const w = codeOf(text['src/wallet.ts'])
  const fn = w.slice(w.indexOf('export async function sendTx'))
  const chk = fn.indexOf('chainOfHash(location.hash) !== FACTS.id'), ens = fn.indexOf('await ensureChain(p)')
  assert.ok(w.indexOf('export async function sendTx') >= 0 && chk >= 0 && ens >= 0 && chk < ens, 'sendTx compares the address bar with the page before ensureChain')
  assert.equal(w.split('chainOfHash(location.hash) !== FACTS.id').length, 2, 'one such check, in sendTx')
}
// the router reads the address through pathOf(): with Robinhood Chain's empty prefix every hash comes back as it is
for (const h of ['', '#/', '#/pools', '#/app/0xabc/deposit?w=1000', '#/x/pools', '#x/pools']) assert.equal(pathOf(h), h)
assert.equal(stripPrefix('#/x/pools', '/x'), '#/pools')
assert.equal(stripPrefix('#/x/', '/x'), '#/')
assert.equal(stripPrefix('#/xy/pools', '/x'), '#/xy/pools')
assert.equal(stripPrefix('#/x', '/x'), '#/x')
assert.equal(stripPrefix('#/pools', ''), '#/pools')
{
  // the address bar is READ in three places only: the page's chain at load, the router, sendTx
  const reads = {}
  for (const f of files) { const n = (codeOf(text[f]).match(/location\.hash(?!\s*=[^=])/g) ?? []).length; if (n) reads[f] = n }
  assert.deepEqual(reads, { 'src/chainfacts.ts': 1, 'src/main.tsx': 3, 'src/wallet.ts': 1 }, 'the address bar is read somewhere new')
  const other = {}
  for (const f of files) { const n = (codeOf(text[f]).match(/location\.href|\}\s*=\s*(window\.)?location\b|document\.URL/g) ?? []).length; if (n) other[f] = n }
  assert.deepEqual(other, {}, 'the whole address is read somewhere new')
  // the address is written only as a hash or by the location.replace of a used link (two, below): no other way to move the page
  const moves = {}
  for (const f of files) { const n = (codeOf(text[f]).match(/location\.assign|\b(replace|push)State\b/g) ?? []).length; if (n) moves[f] = n }
  assert.deepEqual(moves, {}, 'the address is written by location.assign or the history API')
  const m = codeOf(text['src/main.tsx'])
  assert.equal(m.split('pathOf(location.hash)').length - 1, 2, 'the router reads the address through pathOf()')
  const on = m.slice(m.indexOf('const on = () => {'))
  assert.ok(on.indexOf('chainOfHash(location.hash) !== FACTS.id) { location.reload(); return }') >= 0
    && on.indexOf('chainOfHash(location.hash) !== FACTS.id') < on.indexOf('setHash('), 'another chain in the address reloads the page before the router follows it')
  assert.equal(codeOf(text['src/chainfacts.ts']).split('export const FACTS').length - 1, 1)
}
// a used link's address is written back through route(), by its one caller
{
  const ib = codeOf(text['src/Ibex.tsx'])
  assert.equal(ib.split('usedLinkHash(').length - 1, 1)
  assert.ok(ib.includes('location.search + route(usedLinkHash(linkPool.poolId).slice(1))'), 'a used link leaves the page\'s chain')
  // and so is a used list link's ('#/list/<address>', from Top fee pools), by the listing page. The router hands
  // every such link over, the page takes each one that arrives (not the first alone), and the list's file is read
  // as this page's chain's
  assert.equal(codeOf(text['src/main.tsx']).split('<ListPool prefill={parseListLink(hash)} ').length - 1, 1, 'the router does not hand the list link over')
  assert.equal(codeOf(text['src/main.tsx']).split("stray={hash.startsWith('#/list/') && parseListLink(hash) === null} ").length - 1, 1, 'a broken list link is not told to the listing page')
  assert.equal(codeOf(text['src/HotPools.tsx']).split('fmtPct(shareShown(r))').length - 1, 1, 'the share of an estimated liquidity is shown')
  {
    const lp = codeOf(text['src/ListPool.tsx'])
    const eff = lp.includes(`  useEffect(() => {
    const p = prefill?.toLowerCase() ?? null
    if (!p && !stray) return
    if (p && !busy && p !== addr) { setAddr(p); reset(p); setDone(null); setLinked((n) => n + 1) }
    location.replace(location.pathname + location.search + route('/list'))
`) && /\n  \}, \[prefill, stray\]\)/.test(lp)
    assert.ok(eff, 'a list link that arrives while the page is open is not typed, or does not leave the address bar')
  }
  assert.equal(codeOf(text['src/HotPools.tsx']).split('readHuntFile(d, Date.now() / 1000, FACTS.id)').length - 1, 1, 'the list is read without the page\'s chain')
  assert.equal(codeOf(text['src/ListPool.tsx']).split("location.replace(location.pathname + location.search + route('/list'))").length - 1, 1, 'a used list link leaves the page\'s chain')
  assert.equal(Object.values(text).map(codeOf).join('\n').split('location.replace(').length - 1, 2, 'two location.replace in the site: a used deposit link and a used list link')
}
// the address bar is written only through route(), or by the router's own go()
{
  const writes = {}
  for (const f of files) for (const m of codeOf(text[f]).matchAll(/location\.hash\s*=(?!=)\s*([^\n]{0,8})/g)) if (!m[1].startsWith('route(')) writes[f] = (writes[f] ?? 0) + 1
  assert.deepEqual(writes, { 'src/main.tsx': 1 }, 'the address bar is written without route()')
}
// 5. what the site saves in the browser for ONE chain goes through savedKey(), and the ETH kept back for gas is the entry's
assert.equal(savedKey('ibex.zapout'), 'ibex.zapout')
assert.equal(FACTS.keyPrefix, '')
assert.equal(FACTS.gasKeptEth, '0.0003')
{
  // one list for both rules below: a name of one chain is on it AND written through savedKey()
  const ONE_CHAIN = ['ibex.zapout', 'ibex.community.tokens.v1', 'ibex.community.ack.', 'ibex.ref.seen.v1', 'ibex.topup']
  const names = ONE_CHAIN
  const seen = {}
  for (const f of files) for (const n of names) {
    const c = codeOf(text[f])
    const all = c.split(n).length - 1
    const through = ["savedKey('" + n, 'savedKey(`' + n].reduce((k, s) => k + c.split(s).length - 1, 0)
    assert.equal(all, through, `${f}: ${n} is written without savedKey()`)
    if (all) seen[n] = (seen[n] ?? 0) + all
  }
  assert.deepEqual(seen, { 'ibex.zapout': 1, 'ibex.community.tokens.v1': 1, 'ibex.community.ack.': 1, 'ibex.ref.seen.v1': 1, 'ibex.topup': 2 })
  // every name the site saves under is on one of two lists: a NEW one is a decision (one chain's, or shared)
  const SHARED = ['ibex.wallet', 'ibex.addr', 'ibex.mode', 'ibex.panicAuto', 'ibex.panicPct', 'ibex.ref', 'ibex.chunkReload']
  const found = new Set()
  for (const f of files) for (const m of codeOf(text[f]).matchAll(/['"`](ibex\.[A-Za-z0-9.]+)/g)) found.add(m[1])
  assert.deepEqual([...found].sort(), [...SHARED, ...ONE_CHAIN].sort(), 'a saved name is new: put it on SHARED or ONE_CHAIN (and through savedKey())')
  assert.ok(codeOf(text['src/Ibex.tsx']).includes('const GAS_DUST = parseUnits(FACTS.gasKeptEth, 18)'), 'GAS_DUST reads the entry')
  const gas = {}
  for (const f of files) { const n = codeOf(text[f]).split('0.0003').length - 1; if (n) gas[f] = n }
  assert.deepEqual(gas, { 'src/chainfacts.ts': 1 }, 'the ETH kept back for gas is written outside src/chainfacts.ts')
}
// 6. chain facts outside the walked code: the relay's own copies, the token icons and the bundled recommendations.
// The relay is a server function and cannot import the site's files, so its copies are held to them here.
{
  const relay = codeOf(text['api/rpc.js']), net = codeOf(text['src/net.ts'])
  assert.ok(relay.includes(`process.env.LOGS_INDEX_BASE || '${FACTS.blob}'`), "the relay's index host is the entry's blob host")
  const inNet = (name) => net.match(new RegExp(`${name}: '(0x[0-9a-fA-F]{40})'`))?.[1].toLowerCase()
  for (const name of ['vault2', 'gasBank2']) assert.ok(inNet(name) && relay.includes(`'${inNet(name)}'`), `the relay serves NET's ${name}`)
  // the relay's third address, the staking manager, is in no file of the site: held to the literal
  assert.ok(relay.includes("'0x00420e992448522b2ae617b7cfe172314c5c5d88'"), "the relay serves the staking manager")
  // the icons are Robinhood Chain's tokens, by address: a second chain needs its own list (an address can be another token there)
  const iconsText = readFileSync(new URL('./src/tokenicons.json', import.meta.url), 'utf8')
  const icons = JSON.parse(iconsText)
  assert.equal((iconsText.match(/"0x[0-9a-fA-F]{40}"\s*:/g) ?? []).length, Object.keys(icons).length, 'tokenicons.json names an address twice')
  for (const [k, v] of Object.entries(icons)) {
    assert.match(k, /^0x[0-9a-f]{40}$/, `tokenicons.json: ${k}`)
    assert.match(v, new RegExp(`^/tokens/${k}\\.(png|jpg|jpeg|webp|svg)$`), `tokenicons.json: ${k} -> ${v}`)
    assert.ok(existsSync(new URL(`./public${v}`, import.meta.url)), `tokenicons.json: ${v} is not in web/public`)
  }
  assert.equal(codeOf(Object.values(text).join('\n')).split('tokenicons.json').length - 1, 1, 'tokenicons.json is read in one place')
  // the bundled recommendations are the configured chain's; the box's files name their chain since 2026-12-21
  const recs = JSON.parse(readFileSync(new URL('./public/band_recommendations.json', import.meta.url), 'utf8'))
  if ('chain' in recs) assert.equal(recs.chain, FACTS.id, 'the bundled band_recommendations.json is another chain\'s')
  if ('vault' in recs) assert.equal(String(recs.vault).toLowerCase(), inNet('vault2'), 'the bundled band_recommendations.json is another vault\'s')
  assert.ok(Number.isInteger(recs.generated) && recs.pools && typeof recs.pools === 'object')
}
// 7. the wallet: every client that can send names the page's chain (viem then reads the wallet's chain id back
// and refuses a mismatch before it sends), and nothing sends or signs outside src/wallet.ts
{
  const SENDS = /createWalletClient|writeContract|sendTransaction|sendRawTransaction|signMessage|signTypedData|signTransaction|eth_sendTransaction|eth_sign|personal_sign|wallet_sendCalls|walletActions|deployContract|sendCalls/g
  const sends = {}
  for (const f of files) for (const m of codeOf(text[f]).matchAll(SENDS)) (sends[f] ??= {})[m[0]] = (sends[f][m[0]] ?? 0) + 1
  assert.deepEqual(sends, { 'src/wallet.ts': { createWalletClient: 4, writeContract: 2, sendTransaction: 1, eth_sendTransaction: 1 } },
    'a send or a signature outside src/wallet.ts, or one more inside it')
  const w = codeOf(text['src/wallet.ts'])
  const clients = [...w.matchAll(/createWalletClient\(\{([^}]*)\}\)/g)]
  assert.equal(clients.length, 3)
  // and no send switches viem's check of the wallet's chain off at the call itself
  // (each send is one line, closed on it; the word chain, a spread other than the simulated request, and a
  // variable for the whole argument are refused; the simulated request is built from sendTx's own req, whose type has no chain)
  const calls = [...w.matchAll(/\.(writeContract|sendTransaction)\(([^\n]*)/g)]
  assert.equal(calls.length, 3)
  for (const c of calls) {
    assert.match(c[2], /^\{.*\}( as any)?\)$/, `a send that is not one closed line: ${c[0].slice(0, 60)}`)
    assert.doesNotMatch(c[2].replace('...(request as any)', ''), /chain|assertChainId|\.\.\./i, `a send that names its own chain, skips the check or spreads something in: ${c[0].slice(0, 60)}`)
  }
  assert.ok(w.includes('const simulate = () => client.simulateContract({ ...req, account } as any)'), 'the simulated request is sendTx\'s own req')
  assert.match(w, /export async function sendTx\(req: \{\n  address: Address; abi: Abi; functionName: string\n  args\?: readonly unknown\[\]; value\?: bigint\n\}, /, "sendTx's request has no chain field")
  assert.equal(w.split('assertChainId').length - 1, 0)
  for (const c of clients) assert.match(c[1], /(^|[\s,{])chain: robinhoodChain(,|\s|$)/, `a wallet client without the page's chain: ${c[0]}`)
  assert.equal(codeOf(Object.values(text).join('\n')).split('robinhoodChain = ').length - 1, 1, 'robinhoodChain is defined once (src/chain.ts)')
}
console.log(`chainfacts: all pass (${files.length} files walked)`)
