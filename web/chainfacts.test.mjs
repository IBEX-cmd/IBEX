import { createHash } from 'node:crypto'
// node chainfacts.test.mjs
// A chain's facts are written in ONE place each: its outward links, data hosts, id and block windows in
// src/chainfacts.ts, its contracts and RPCs in src/net.ts, its pools in its own list, src/chains/<chain>.pools.ts.
// This walks web/src and web/api and fails on any of them written elsewhere. The exceptions are listed by file
// AND count, never by whole file: a new one fails until it is moved or listed.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import { CHAIN_FACTS, COLOUR_VARS, FACTS, badgeOf, markOf, markOfId, chainOfHash, chainOfHashIn, chartColours, coloursCss, SHIPPED_LINK, SHIPPED_PAGES, isShippedPath, pathOf, relayPath, relayPathOf, route, routeIn, savedKey, stripPrefix, switchLinks, switchLinksIn } from './src/chainfacts.ts'

// today's values, held to the literals they replaced
assert.deepEqual(FACTS, {
  id: 4663, name: 'Robinhood Chain', scan: 'https://robin.etherscan.io', dexscreener: 'https://dexscreener.com/robinhood',
  gecko: 'robinhood', blob: 'https://byeqiotui2qlazma.public.blob.vercel-storage.com/',
  lookbackBlocks: [400, 2000, 20000, 200000, 900000], indexStaleBlocks: 6000, routePrefix: '', keyPrefix: '', gasKeptEth: '0.0003', bundled: true, hotPools: true, simulator: true, inSwitch: true, colours: {}, preview: { colour: '#5aa0ff', word: 'blue' }, badge: null, mark: '/chainmarks/robinhood-chain.jpg',
})
// Robinhood Chain's addresses are what they always were, and every hash is Robinhood Chain's
assert.equal(route('/pools'), '#/pools')
assert.equal(route('/app/0xabc/replay/7'), '#/app/0xabc/replay/7')
assert.equal(route('/'), '#/')
for (const h of ['', '#/', '#/pools', '#/app/0xabc/deposit?w=1000', '#/positions/0x0000000000000000000000000000000000000001', '#/nonsense/x']) assert.equal(chainOfHash(h), 4663)
// the chain a visitor lands on is in the table; further chains come from src/chains/ (held further down)
assert.ok(Object.keys(CHAIN_FACTS).includes('4663'))
const byId = (list) => [...list].map(String).sort((a, b) => Number(a) - Number(b))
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
  const out = [], seen = { routePrefix: new Set(), keyPrefix: new Set(), blob: new Set(), name: new Set(), scan: new Set(), dexscreener: new Set(), gecko: new Set() }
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
    for (const n of Object.keys(seen)) { const v = ['name', 'scan', 'dexscreener', 'gecko'].includes(n) ? String(f[n]).toLowerCase().replace(/\/+$/, '') : f[n]; if (seen[n].has(v)) out.push(`${k}: ${n} is another chain's`); seen[n].add(v) }
  }
  return out
}
assert.deepEqual(tableFaults(CHAIN_FACTS), [])
{
  const R = CHAIN_FACTS[4663], good = { ...R, id: 1, routePrefix: '/x', keyPrefix: 'x.', blob: `${R.blob}x/`, bundled: false, name: 'X', scan: 'https://scan.x.example', dexscreener: 'https://charts.x.example/x', gecko: 'x' }
  assert.deepEqual(tableFaults({ 4663: R, 1: good }), [])
  for (const bad of [{ name: R.name }, { scan: R.scan }, { dexscreener: R.dexscreener }, { gecko: R.gecko }, { dexscreener: `${R.dexscreener}/` }, { gecko: R.gecko.toUpperCase() }, { name: R.name.toUpperCase() }, { routePrefix: '' }, { keyPrefix: '' }, { blob: R.blob }, { routePrefix: 'x' }, { keyPrefix: 'x' }, { id: 2 }, { id: '1' }, { bundled: true }, { bundled: undefined },
    { blob: `${R.blob.toUpperCase()}x/` }, { blob: R.blob.replace('.com/', '.com:443/') + 'x/' },
    ...[...PAGES].map((n) => ({ routePrefix: `/${n}` }))])
    assert.notDeepEqual(tableFaults({ 4663: R, 1: { ...good, ...bad } }), [], `a second chain with ${JSON.stringify(bad)} passes`)
  assert.notDeepEqual(tableFaults({ 4663: R, 1: good, 2: { ...good, id: 2, name: 'Y', scan: 'https://scan.y.example', dexscreener: 'https://charts.y.example/y', gecko: 'y' } }), [], 'two chains with one prefix pass')
  assert.notDeepEqual(tableFaults({ 4663: { ...R, keyPrefix: 'r.' } }), [], 'the landing chain with a key prefix passes')
  assert.notDeepEqual(tableFaults({ 1: good }), [], 'a table with no landing chain passes')
}

const walk = (dir, ext) => readdirSync(new URL(`./${dir}/`, import.meta.url), { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile() && ext.test(e.name) && !/\.test\./.test(e.name))
  .map((e) => `${e.parentPath ?? e.path}/${e.name}`.replace(/\/+/g, '/').replace(/^.*\/web\//, ''))
const files = [...walk('src', /\.(ts|tsx)$/), ...walk('api', /\.js$/)]
assert.ok(files.length > 30, 'the walk found the source files')
const text = Object.fromEntries(files.map((f) => [f, readFileSync(new URL(`./${f}`, import.meta.url), 'utf8')]))
// a further chain's own files (its facts and its addresses) are that chain's one place, as chainfacts.ts and
// net.ts are Robinhood Chain's: the two rules below pass them by, and a third holds their hosts to them
const OWN_FILE = (f) => /^src\/chains\/[a-z]+\.(net\.)?ts$/.test(f) && !['src/chains/index.ts', 'src/chains/nets.ts', 'src/chains/pools.ts'].includes(f)
const count = (patterns) => {
  const found = {}
  for (const f of files.filter((x) => !OWN_FILE(x))) for (const [name, re] of Object.entries(patterns)) {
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
  'src/chains/pools.ts': { chainId: 1 },                // the pool lists' index: the chain's id as its key
  'src/net.ts': { chainId: 2, explorer: 1 },            // NET: the chain id in the entry and as its key in CHAINS, and the explorer a wallet is told when the chain is added
  'src/BandChart.tsx': { gecko: 2 },                    // GeckoTerminal's API and page hosts; the chain's name in both comes from FACTS
  'src/lessons.ts': { chainId: 2 },                     // the Academy's captions, word for word from the videos
  'src/Docs.tsx': { chainId: 1 },                       // one fixed sentence of the Docs ("Robinhood Chain is chain 4663 and Base is chain 8453. ...")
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
const hosts = {}, ownHosts = {}
for (const f of files) {
  const own = [...new Set([...text[f].matchAll(/https?:\/\/([A-Za-z0-9.-]+)/g)].map((m) => m[1].toLowerCase()))].filter((h) => !NEUTRAL.has(h)).sort()
  if (own.length) (OWN_FILE(f) ? ownHosts : hosts)[f] = own
}
assert.deepEqual(hosts, CHAIN_HOSTS, 'a web host that belongs to a chain (or an unknown one) is written outside its file')
// a further chain's hosts are in its own two files and nowhere else; the Blob store is one store with a folder a chain
{
  const STORE = 'byeqiotui2qlazma.public.blob.vercel-storage.com', chainOf = (f) => /^src\/chains\/([a-z]+)\./.exec(f)[1]
  for (const [f, list] of Object.entries(ownHosts)) for (const h of list.filter((x) => x !== STORE)) {
    for (const g of files) if (g !== f && !(OWN_FILE(g) && chainOf(g) === chainOf(f))) assert.ok(!text[g].toLowerCase().includes(h), `${h}, a host of ${f}, is also written in ${g}`)
  }
}

// 3. addresses (the zero address aside). A chain's pool list is a file of its own, src/chains/<chain>.pools.ts, and
// vaultdata.ts holds none
const ADDR = /0x[0-9a-fA-F]{40}\b/g, ZERO = /^0x0{40}$/
const POOL_FILE = /^src\/chains\/[a-z]+\.pools\.ts$/
const addrs = {}
for (const f of files) {
  // NET, the generated testnet entry, a chain's own pool list and a further chain's address file: the places for them
  if (f === 'src/net.ts' || f === 'src/testnet.gen.ts' || POOL_FILE.test(f) || /^src\/chains\/[a-z]+\.net\.ts$/.test(f)) continue
  const n = (text[f].match(ADDR) ?? []).filter((a) => !ZERO.test(a)).length
  if (n) addrs[f] = n
}
assert.deepEqual(addrs, {
  'src/chain.ts': 1,         // Multicall3, the same address on every chain
  'src/Docs.tsx': 22,        // the Docs' contract table, fixed text
  'api/rpc.js': 3,           // the relay's vault set: a serverless function with no build step
}, 'an address is written outside NET, the pool list or the listed exceptions')
assert.ok((text['src/chains/robinhood.pools.ts'].match(ADDR) ?? []).length > 100, 'the pool list holds its addresses')
// The pool lists: one file per chain, one index that names them and nothing else, and the page's list chosen by its
// chain as the modules load (as NET is). The index is held to the folder, so a list that is there is named and a
// list that is named is there.
{
  const lists = files.filter((f) => POOL_FILE.test(f)).map((f) => f.slice('src/chains/'.length, -'.pools.ts'.length)).sort()
  const idx = text['src/chains/pools.ts']
  const imported = [...idx.matchAll(/from '\.\/([a-z]+)\.pools'/g)].map((m) => m[1]).sort()
  assert.deepEqual(imported, lists, 'chains/pools.ts and the pool list files in the folder name different chains')
  const keys = [...idx.matchAll(/^  (\d+): \{ pools: ([A-Z_]+), stocks: ([A-Z_]+) \},$/gm)].map((m) => m.slice(1))
  assert.deepEqual(keys.find((k) => k[0] === '4663'), ['4663', 'ROBINHOOD_POOLS', 'ROBINHOOD_STOCKS'], 'the index gives each chain its own list and stock set')
  for (const k of keys) assert.ok(/^([A-Z]+)_POOLS,\1_STOCKS$/.test(`${k[1]},${k[2]}`), `chain ${k[0]}'s list and stock set are not one chain's`)
  assert.equal(new Set(keys.flatMap((k) => [k[1], k[2]])).size, 2 * keys.length, 'two chains share a list or a stock set')
  assert.equal(codeOf(idx).replace(/^import [^\n]*\n/gm, '').replace(/export const CHAIN_POOLS: Record<number, \{ pools: VaultPool\[\]; stocks: readonly string\[\] \}> = \{\n(  \d+: \{ pools: [A-Z_]+, stocks: [A-Z_]+ \},\n)*\}\n/, '').trim(), '', 'chains/pools.ts holds something besides its imports and its table')
  assert.deepEqual(byId(keys.map((k) => k[0])), byId(Object.keys(CHAIN_FACTS)), 'a pool list for a chain that is not configured, or a configured chain with none')
  const v = text['src/vaultdata.ts']
  assert.ok(v.includes('const OWN = CHAIN_POOLS[FACTS.id] ?? { pools: [], stocks: [] }'), 'the list is chosen by the page\'s chain, once')
  assert.match(v, /export const VAULT_POOLS: VaultPool\[\] = TESTNET_POOL \? \[[\s\S]*?\n\] : OWN\.pools\n/)
  assert.ok(v.includes('const STOCK_TOKENS = new Set<string>(OWN.stocks.map((a) => a.toLowerCase()))'))
  for (const f of files) if (f !== 'src/vaultdata.ts' && f !== 'src/chains/pools.ts') assert.ok(!/\bCHAIN_POOLS\b|ROBINHOOD_(POOLS|STOCKS)\b/.test(codeOf(text[f]).replace(/export const ROBINHOOD_(POOLS|STOCKS)/g, '')), `${f} reads a chain's pool list directly: a page has one list, VAULT_POOLS`)
  // and by any other name: nothing but vaultdata.ts imports the index, and nothing but the index imports a chain's list
  for (const f of files) {
    const from = [...text[f].matchAll(/(?:from|import)\s*\(?\s*['"`]([^'"`]*chains\/[^'"`]*)['"`]/g)].map((m) => m[1])
    // the three tables, each read by the one module that builds from it: the pool lists, the further chains' facts, their addresses
    const may = { 'src/vaultdata.ts': ['./chains/pools'], 'src/chainfacts.ts': ['./chains/index.ts'], 'src/net.ts': ['./chains/nets'] }[f] ?? []
    assert.deepEqual(from, may, `${f} imports from chains/`)
  }
  // inside the folder: the index imports the lists and a type, a list imports net.ts and pooltools.ts, and nothing else
  assert.deepEqual([...text['src/chains/pools.ts'].matchAll(/from '([^']+)'/g)].map((m) => m[1]).sort(), ['../pooltools', ...lists.map((l) => `./${l}.pools`)].sort())
  // each line of it whole: a chain's two names come from that chain's own file under their own names (no alias,
  // which could cross two chains' lists), and nothing is imported for its effect
  assert.deepEqual([...codeOf(text['src/chains/pools.ts']).matchAll(/^import [^\n]*$/gm)].map((m) => m[0]).sort(),
    ["import type { VaultPool } from '../pooltools'", ...lists.map((l) => `import { ${l.toUpperCase()}_POOLS, ${l.toUpperCase()}_STOCKS } from './${l}.pools'`)].sort(), 'chains/pools.ts: an import line that is not a chain\'s two lists under their own names')
  assert.equal((codeOf(text['src/chains/pools.ts']).match(/\bimport\b/g) ?? []).length, lists.length + 1, 'chains/pools.ts imports something else')
  for (const f of files.filter((x) => POOL_FILE.test(x))) assert.deepEqual([...text[f].matchAll(/from '([^']+)'/g)].map((m) => m[1]), ['../net', '../pooltools'], `${f} imports something else`)
  for (const f of files) assert.ok(!/import\.meta\.glob/.test(codeOf(text[f])), `${f} imports by a pattern: every import is named`)

  // The up. venue may be absent from a chain. Five fields of an entry are up.'s: a chain has all five
  // or none; a chain with none lists no pool of venue 'up'; and no reader may assert one of them into existence. The
  // compiler's null check is the rule (they are `| null` in the type and the build runs tsc); this is a net under it.
  {
    const n = text['src/net.ts'], UPS = ['upNfpm', 'upToken', 'upRouter', 'upAdapter', 'upUsdgV2']
    const entries = [...n.matchAll(/\nconst ([A-Z_]+) = \{\n([\s\S]*?)\n\}\n/g)].filter((m) => /\n  chainId: /.test('\n' + m[2]))
    assert.deepEqual(entries.map((m) => m[1]), ['TESTNET_NET', 'ROBINHOOD'])
    for (const [, name, body] of entries) {
      const set = UPS.map((f) => { const m = new RegExp(`\\n  ${f}: ([^\\n]*?) as \`0x\\$\\{string\\}\` \\| null,`).exec('\n' + body); assert.ok(m, `${name}.${f} is not typed as possibly absent`); return m[1].trim() !== 'null' })
      assert.ok(set.every((x) => x) || set.every((x) => !x), `${name} has some of up.'s addresses and not all`)
      if (name === 'ROBINHOOD') assert.ok(set.every((x) => x), 'Robinhood Chain has up.')
    }
    // a chain whose entry has no up. lists no pool of venue 'up': the list's chain (the index), its entry (CHAINS), its five
    const upOf = Object.fromEntries(entries.map(([, name, body]) => [name, !/\n  upAdapter: null as /.test('\n' + body)]))
    const entryOf = Object.fromEntries([...(/export const CHAINS: [^=]*= \{([^}]*)\}/.exec(n)[1]).matchAll(/(\d+): ([A-Z_]+)/g)].map((m) => [m[1], m[2]]))
    // a further chain's entry is its own file (src/chains/<chain>.net.ts), typed as an entry: all five of up.'s, or none
    for (const f of files.filter((x) => /^src\/chains\/[a-z]+\.net\.ts$/.test(x))) {
      const m = /\nexport const ([A-Z_0-9]+): NetEntry = \{\n([\s\S]*?)\n\}\n/.exec(codeOf(text[f]))
      assert.ok(m, `${f} is not one entry typed NetEntry`)
      assert.equal(codeOf(text[f]).replace(/^import [^\n]*\n/, '').trim(), m[0].trim(), `${f} holds something besides its one entry`)
      // a key is a plain name at the start of its line (two spaces in, or four inside an inner object); none is quoted or computed
      for (const l of m[2].split('\n')) {
        assert.match(l, /^  [A-Za-z0-9]+: |^    [A-Za-z0-9]+: |^    '[^']*',?$|^  [}\]],?$|^\s*$/, `${f}: a line that is not "key: value": ${l.trim().slice(0, 40)}`)
        // one key a line: a second one may stand only inside an inner object or a list written on that line
        if (!/^  [A-Za-z0-9]+: [[{]/.test(l)) assert.doesNotMatch(l, /,\s*['"]?[A-Za-z0-9_$]+['"]?\s*:/, `${f}: a second key on one line: ${l.trim().slice(0, 40)}`)
        // and a list or an inner object that closes on its line ends the line: nothing may follow its bracket
        else if (/[\]}]/.test(l)) assert.match(l.replace(/[ \t]+$/, ''), /^  [A-Za-z0-9]+: (\[[^\]]*\]|\{[^}]*\}),?$/, `${f}: something after a list or an inner object on its line: ${l.trim().slice(0, 40)}`)
      }
      assert.doesNotMatch(m[2], /['"`\]]\s*:/, `${f}: a quoted or computed key`)
      const set = UPS.map((u) => { const x = new RegExp(`\\n  ${u}: ([^\\n]*),`).exec('\n' + m[2]); assert.ok(x, `${m[1]} does not name ${u}`); return !/^null\b/.test(x[1].trim()) })
      assert.ok(set.every((x) => x) || set.every((x) => !x), `${m[1]} has some of up.'s addresses and not all`)
      upOf[m[1]] = set[0]
    }
    for (const [, id, name] of text['src/chains/nets.ts'].matchAll(/^  (\d+): ([A-Z_0-9]+),$/gm)) entryOf[id] = name
    for (const [, id, listName] of text['src/chains/pools.ts'].matchAll(/^  (\d+): \{ pools: ([A-Z]+)_POOLS,/gm)) {
      const list = text[`src/chains/${listName.toLowerCase()}.pools.ts`]
      assert.ok(entryOf[id] in upOf, `chain ${id} has a pool list and no entry in net.ts`)
      if (!upOf[entryOf[id]]) assert.ok(!/venue: 'up'/.test(list), `chain ${id} has no up. and lists a pool of venue 'up'`)
    }
    for (const f of files) {
      const c = codeOf(text[f])
      assert.doesNotMatch(c, /\b(upNfpm|upToken|upRouter|upAdapter|upUsdgV2|UP_NFPM|UP_TOKEN|UP_USDG_V2)!/, `${f} asserts an up. address into existence`)
      assert.doesNotMatch(c, /\b(UP_NFPM|UP_TOKEN|UP_USDG_V2|NET\.up[A-Za-z0-9]+) as [`A-Za-z]/, `${f} casts an up. address`)
      assert.doesNotMatch(c, /(VENUE_ADAPTER|ZAP_ROUTER)(\.up|\[[^\]]+\])!/, `${f} asserts a venue's row into existence`)
      assert.doesNotMatch(c, /(VENUE_ADAPTER|ZAP_ROUTER)(\.up|\[[^\]]+\]) as [`A-Za-z{]/, `${f} casts a venue's row`)
    }
    const v = text['src/vaultdata.ts']
    assert.ok(v.includes("  ...(NET.upAdapter ? { up: NET.upAdapter } : {}),\n  uni: NET.uniAdapter,"), 'the adapters table has a row only for a venue the chain has')
    assert.ok(v.includes("  ...(NET.upRouter ? { up: { addr: NET.upRouter, kind: IS_TESTNET ? 2 : 1 } } : {}),\n  uni: { addr: NET.uniRouter, kind: 2 },"))
    assert.ok(v.includes("return venue === 'uni' ? UNI_NFPM : venue === 'up' ? UP_NFPM : null"), 'a range whose manager is not known is not read on up.\'s by default')
  }
  // pooltools.ts is what a list is written with: no address, no chain, no import from the app
  const t = text['src/pooltools.ts']
  assert.deepEqual([...t.matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1]), ['viem'], 'pooltools.ts imports from the app')
}
// NET is the entry of the page's chain (stage 2): net.ts keeps one entry per chain in CHAINS, with the same chain
// ids as CHAIN_FACTS, each entry naming its own id and the chain's name, and NET is chosen from FACTS once.
{
  const n = codeOf(text['src/net.ts'])
  assert.equal(n.split('export const NET = IS_TESTNET ? TESTNET_NET : CHAINS[FACTS.id]\n').length - 1, 1, 'NET is not the entry of the page\'s chain')
  assert.equal(n.split('export const NET').length - 1, 1)
  assert.equal(n.split(/\bCHAINS\b/).length - 1, 2, 'CHAINS is read or written somewhere else in net.ts')
  for (const f of files) if (f !== 'src/net.ts') assert.ok(!/\bCHAINS\b/.test(codeOf(text[f])), `${f} reads CHAINS: a page holds one chain's addresses, NET`)
  // The table is Robinhood Chain's entry and then the further chains' (chains/nets.ts), as CHAIN_FACTS is its facts
  // and then theirs (chains/index.ts). A further chain is three files of its own in src/chains/: <chain>.ts (facts),
  // <chain>.net.ts (addresses) and <chain>.pools.ts (its list); each index names exactly the files that are there.
  assert.ok(n.includes('export const CHAINS: Record<number, NetEntry> = { 4663: ROBINHOOD, ...MORE_NET }\n'), 'the CHAINS table is not where it was')
  assert.ok(n.includes('export type NetEntry = typeof ROBINHOOD\n'))
  assert.ok(text['src/chainfacts.ts'].includes('export const CHAIN_FACTS: Record<number, ChainFacts> = { 4663: ROBINHOOD, ...MORE_FACTS }\n'), 'the CHAIN_FACTS table is not where it was')
  const tableOf = (f, name, type) => {
    const t = codeOf(text[f]), m = new RegExp(`export const ${name}: Record<number, ${type}> = \\{\\n([\\s\\S]*?)\\}\\n`).exec(t)
    assert.ok(m, `${f}: no table ${name}`)
    assert.equal(m[1].replace(/^  \d+: [A-Z_0-9]+,\n/gm, ''), '', `${f}: the table holds something else than "id: ENTRY," lines`)
    assert.equal(t.split(name).length - 1, 1, `${f}: ${name} is read or written again`)
    const rows = [...m[1].matchAll(/^  (\d+): ([A-Z_0-9]+),$/gm)].map((x) => [x[1], x[2]])
    const imps = [...t.matchAll(/^import (type )?\{ ([^}]+) \} from '([^']+)'$/gm)].map((x) => [x[1] ? 'type' : 'value', x[2], x[3]])
    assert.equal(t.replace(/^import [^\n]*\n/gm, '').replace(m[0], '').trim(), '', `${f} holds something besides its imports and its table`)
    return { rows, imps }
  }
  const moreNet = tableOf('src/chains/nets.ts', 'MORE_NET', 'NetEntry'), moreFacts = tableOf('src/chains/index.ts', 'MORE_FACTS', 'ChainFacts')
  assert.deepEqual(moreNet.rows.map((r) => r[0]), moreFacts.rows.map((r) => r[0]), 'the two indexes name different chains')
  assert.ok(!moreNet.rows.some((r) => r[0] === '4663') && new Set(moreNet.rows.map((r) => r[0])).size === moreNet.rows.length, 'a chain is listed twice, or the landing chain again')
  {
    const inFolder = (re) => files.filter((f) => f.startsWith('src/chains/') && re.test(f)).map((f) => f.slice('src/chains/'.length)).sort()
    const others = inFolder(/./).filter((f) => !['index.ts', 'nets.ts', 'pools.ts'].includes(f) && !/^[a-z]+\.(pools\.|net\.)?ts$/.test(f))
    assert.deepEqual(others, [], 'a file in src/chains/ that is no chain\'s facts, addresses or list')
    const named = (t, tail) => t.imps.filter((i) => i[0] === 'value').map((i) => i[2].replace(/^\.\//, '') + tail).sort()
    assert.deepEqual(named(moreFacts, ''), inFolder(/^src\/chains\/[a-z]+\.ts$/).filter((f) => !['index.ts', 'nets.ts', 'pools.ts'].includes(f)), 'chains/index.ts and the facts files in the folder differ')
    assert.deepEqual(named(moreNet, '.ts'), inFolder(/\.net\.ts$/), 'chains/nets.ts and the address files in the folder differ')
    assert.deepEqual(moreFacts.imps.filter((i) => i[0] === 'type'), [['type', 'ChainFacts', '../chainfacts.ts']])
    assert.deepEqual(moreNet.imps.filter((i) => i[0] === 'type'), [['type', 'NetEntry', '../net']])
    // a facts file is loaded outside the app (by the landing page and by this test): a type is all it may import; an
    // address file imports the entry's type and nothing else
    for (const f of inFolder(/^src\/chains\/[a-z]+\.ts$/).filter((x) => !['index.ts', 'nets.ts', 'pools.ts'].includes(x)))
      assert.deepEqual([...text[`src/chains/${f}`].matchAll(/^import ([^\n]*)$/gm)].map((m) => m[1]), ["type { ChainFacts } from '../chainfacts.ts'"], `${f} imports something else`)
    for (const f of inFolder(/^src\/chains\/[a-z]+\.ts$/).filter((x) => !['index.ts', 'nets.ts', 'pools.ts'].includes(x))) {
      const c = codeOf(text[`src/chains/${f}`]).replace(/^import [^\n]*\n/, '').trim()
      assert.match(c, /^export const [A-Z_0-9]+_FACTS: ChainFacts = \{\n(  [^\n]*\n)*\}$/, `${f} holds something besides its one facts object`)
      assert.ok(!/\bimport\b|\brequire\b|\beval\b|=>|\bfunction\b|[()`]|\bnew\b/.test(c), `${f} holds code: a facts file is values`)
    }
    for (const f of inFolder(/\.net\.ts$/))
      assert.deepEqual([...text[`src/chains/${f}`].matchAll(/^import ([^\n]*)$/gm)].map((m) => m[1]), ["type { NetEntry } from '../net'"], `${f} imports something else`)
  }
  const entries = [['4663', 'ROBINHOOD'], ...moreNet.rows]
  // one chain, one name: its entry NAME, its facts NAME_FACTS, its list NAME_POOLS (so two chains' rows cannot be swapped)
  {
    const poolRows = Object.fromEntries([...text['src/chains/pools.ts'].matchAll(/^  (\d+): \{ pools: ([A-Z_0-9]+)_POOLS,/gm)].map((m) => [m[1], m[2]]))
    const factRows = Object.fromEntries(moreFacts.rows)
    for (const [id, name] of entries) {
      assert.equal(poolRows[id], name, `chain ${id}'s pool list is named for another chain`)
      if (id !== '4663') assert.equal(factRows[id], `${name}_FACTS`, `chain ${id}'s facts are named for another chain`)
    }
  }
  assert.deepEqual(byId(entries.map((e) => e[0])), byId(Object.keys(CHAIN_FACTS)), 'CHAINS and CHAIN_FACTS name different chains')
  // the entries' source: net.ts, then each further chain's address file, then the index without its import lines
  const netSrc = n + files.filter((f) => /^src\/chains\/[a-z]+\.net\.ts$/.test(f)).map((f) => codeOf(text[f]).replace(/[ \t]+$/gm, '').replace(/^import [^\n]*\n/gm, '').replace(/^export /gm, '')).join('')
    + codeOf(text['src/chains/nets.ts']).replace(/^import [^\n]*\n/gm, '')
  // An entry of any chain but the landing one is written out whole: no spread (a copy of Robinhood Chain's entry
  // that kept `...V2` would name Robinhood Chain's vault and gas bank in another chain's transactions), its vault
  // and gas bank named in it, and none of IBEX's own contracts the address of another entry's or of V2's.
  const IBEX_FIELDS = ['vault2', 'gasBank2', 'zap', 'zapV4', 'upAdapter', 'uniAdapter', 'v4Adapter', 'v4HookAdapter', 'v4ObservedAdapter', 'readTank', 'facade', 'observer']
  const entryFaults = (src, list) => {
    const out = [], bodyOf = (nm) => new RegExp(`const ${nm}(?:: NetEntry)? = \\{\\n([\\s\\S]*?)\\n\\}\\n`).exec(src)?.[1] ?? ''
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
  assert.deepEqual(entryFaults(netSrc, entries), [])
  {
    const A = (c) => `0x${c.repeat(40)}`, tail = "\n  chainId: 1,\n  name: 'X',\n}\n"
    const own = `const OTHER = {\n  vault2: '${A('1')}' as \`0x\${string}\`,\n  gasBank2: '${A('2')}',\n  zap: '${A('3')}',${tail}`
    const two = [...entries, ['1', 'OTHER']]
    assert.deepEqual(entryFaults(netSrc + own + 'const T = { 1: OTHER }\n', two), [], 'a second entry with contracts of its own is refused')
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
    ]) assert.notDeepEqual(entryFaults(netSrc + bad + 'const T = { 1: OTHER }\n', two), [], `a second entry with ${why} passes`)
  }
  for (const [id, name] of entries) {
    const body = new RegExp(`const ${name}(?:: NetEntry)? = \\{\\n([\\s\\S]*?)\\n\\}\\n`).exec(netSrc)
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
  const h = r.slice(r.indexOf('export default async function handler'))
  assert.ok(h.indexOf('relayChainOf(req.url)') > 0 && h.indexOf('if (chain === null) return res.status(400)') > h.indexOf('relayChainOf(req.url)') && h.indexOf('if (chain === null) return res.status(400)') < h.indexOf("searchParams.has('status')"), 'the relay answers before it has looked at the chain')
  // one chain in the relay's table, the site's; and every read in the handler is that chain's (no call without its settings)
  assert.ok(r.includes("const RELAY = {\n  ...MORE_RELAY,\n  [RELAY_CHAIN]: { vaults: VAULT_CONTRACTS, earliest: EARLIEST_BLOCK, indexPrefix: '', upstreamEnv: 'LOGS_RPC_URL' },\n}\n"), 'the relay\'s table is not the further chains\' and then, last, the landing chain with the settings it had')
  assert.equal(r.split('MORE_RELAY').length - 1, 2, 'the further chains\' table is read somewhere else in the relay')
  // The further chains' table (web/lib/relay_more.js) and each chain's own file beside it (relay_<chain>.js): the
  // table is its imports and its lines; it names the chains the site has configured and no other; a chain's line
  // serves that chain's vault and gas bank and none of another chain's contracts, from its own Blob folder, with
  // an upstream setting of its own.
  {
    const lib = (f) => readFileSync(new URL(`./lib/${f}`, import.meta.url), 'utf8')
    const more = codeOf(lib('relay_more.js')), mods = readdirSync(new URL('./lib/', import.meta.url)).filter((f) => /^relay_/.test(f) && f !== 'relay_more.js').sort()
    const imps = [...more.matchAll(/^import \{ ([A-Z_0-9]+)_RELAY \} from '\.\/(relay_[a-z]+\.js)'$/gm)].map((m) => [m[1], m[2]])
    const rows = [...more.matchAll(/^  '(\d+)': ([A-Z_0-9]+)_RELAY,$/gm)].map((m) => [m[1], m[2]])
    assert.equal(more.replace(/^import [^\n]*\n/gm, '').replace(/export const MORE_RELAY = \{\n(  '\d+': [A-Z_0-9]+_RELAY,\n)*\}\n/, '').trim(), '', 'lib/relay_more.js holds something besides its imports and its table')
    assert.deepEqual(imps.map((i) => i[1]).sort(), mods, 'lib/relay_more.js and the relay files in the folder differ')
    assert.equal((more.match(/\bimport\b/g) ?? []).length, imps.length, 'lib/relay_more.js imports something that is not a chain\'s line (it would run inside the relay)')
    assert.deepEqual(imps.map((i) => i[0]).sort(), rows.map((x) => x[1]).sort(), 'a relay file is imported and not in the table, or the other way round')
    const further = Object.keys(CHAIN_FACTS).filter((k) => k !== '4663')
    assert.deepEqual(byId(rows.map((x) => x[0])), byId(further), 'the relay serves a chain the site has not configured, or not one it has')
    const { MORE_RELAY } = await import(new URL('./lib/relay_more.js', import.meta.url))
    assert.deepEqual(byId(Object.keys(MORE_RELAY)), byId(further))
    const landing = [...r.matchAll(/'(0x[0-9a-f]{40})'/g)].map((m) => m[1]), taken = new Set(landing), envs = new Set(['LOGS_RPC_URL'])
    const nameOf = Object.fromEntries([...text['src/chains/nets.ts'].matchAll(/^  (\d+): ([A-Z_0-9]+),$/gm)].map((m) => [m[1], m[2]]))
    for (const [id, name] of rows) {
      const c = MORE_RELAY[id], f = CHAIN_FACTS[id]
      assert.equal(name, nameOf[id], `chain ${id}'s relay line is named for another chain`)
      assert.deepEqual(Object.keys(c).sort(), ['earliest', 'indexPrefix', 'upstreamEnv', 'vaults'], `chain ${id}'s relay line has other settings`)
      assert.ok(c.vaults instanceof Set && c.vaults.size >= 2 && [...c.vaults].every((a) => /^0x[0-9a-f]{40}$/.test(a)), `chain ${id}: the relay's contracts are lower-case addresses`)
      for (const a of c.vaults) { assert.ok(!taken.has(a), `chain ${id}: ${a} is another chain's contract in the relay`); taken.add(a) }
      const net = codeOf(text[files.find((x) => new RegExp(`^src/chains/[a-z]+\\.net\\.ts$`).test(x) && text[x].includes(`export const ${name}: NetEntry`))])
      for (const k of ['vault2', 'gasBank2']) assert.ok(c.vaults.has(new RegExp(`\\n  ${k}: '(0x[0-9a-fA-F]{40})'`).exec(net)[1].toLowerCase()), `chain ${id}: the relay does not serve its ${k}`)
      assert.ok(Number.isInteger(c.earliest) && c.earliest > 0, `chain ${id}: earliest`)
      assert.ok(/^[a-z0-9]+\/$/.test(c.indexPrefix) && f.blob === `${CHAIN_FACTS[4663].blob}${c.indexPrefix}`, `chain ${id}: the relay's index is not in the chain's own Blob folder`)
      assert.ok(c.upstreamEnv === `LOGS_RPC_URL_${name}` && !envs.has(c.upstreamEnv), `chain ${id}: the upstream setting is not LOGS_RPC_URL_${name}`); envs.add(c.upstreamEnv)
      assert.ok(codeOf(lib(imps.find((i) => i[0] === name)[1])).includes(`\n  upstreamEnv: '${c.upstreamEnv}',\n`), `chain ${id}: the upstream setting is not written out`)
      // nothing is asked before `earliest`: later than the chain's own vault, its first events would be refused
      assert.ok(BigInt(c.earliest) <= BigInt(/\n  vault2DeployBlock: ([0-9_]+)n,/.exec(net)[1].replace(/_/g, '')), `chain ${id}: the relay's earliest block is after the vault's deploy block`)
    }
    // a chain's own file is one object of values: no import, no call but the Set of its contracts
    for (const f of mods) {
      const c = codeOf(lib(f)).trim()
      assert.match(c, /^export const [A-Z_0-9]+_RELAY = \{\n(  [^\n]*\n)*\}$/, `lib/${f} holds something besides its one line of the table`)
      assert.ok(!/\bimport\b|\brequire\b|\beval\b|=>|\bfunction\b|`|process\.|\.\.\.|globalThis|\?\?|\|\||&&|\?/.test(c) && c.replace(/new Set\(\[/g, '').replace(/\]\)/g, '').indexOf('(') < 0, `lib/${f} holds code`)
    }
  }
  assert.doesNotMatch(h, /indexFile\('v2'\)|validLogsRequest\(body\)|upstream\(process\.env\)/, 'a read in the handler without its chain')
  // the table is written once and never added to; the handler's settings are the REQUEST's chain's, passed by name
  assert.equal((r.match(/\bRELAY\b(?!_)/g) ?? []).length, 8, 'the relay\'s table is read or written somewhere new')
  assert.doesNotMatch(r, /\bRELAY\[[^\]]*\]\s*=[^=]|Object\.assign\(RELAY|RELAY\.[A-Za-z_$]/, 'a chain added to the relay after its table')
  assert.ok(h.includes('  const cfg = RELAY[chain]\n') && !h.includes('RELAY[RELAY_CHAIN]'), 'the handler\'s settings are its request\'s chain\'s')
  assert.equal((h.match(/indexFile\('v2', cfg\)/g) ?? []).length, 2); assert.ok(h.includes('validLogsRequest(body, cfg)') && h.includes('upstream(process.env, cfg)'))
  // a chain's index file is named in one place, prefix first, and both fetches and the cache go by that name
  assert.ok(r.includes('  return `${cfg.indexPrefix}logs_${kind}.json`\n') && r.includes('const name = indexName(kindOf, cfg), kind = name\n'))
  assert.equal((r.match(/fetch\(`\$\{INDEX_BASE\}\$\{name\}/g) ?? []).length, 2, 'an index fetch that does not use the chain\'s file name')
  assert.equal((r.match(/logs_/g) ?? []).length, 1, 'the index file is named somewhere else')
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
assert.ok(text['src/net.ts'].includes("vault2: '0xb5f57050a16fa7054fdf59b241f34ac99b713369'") && text['src/Landing.tsx'].includes('/address/${NET.vault2}`}'), 'the landing page reads the vault from NET (a literal there was Robinhood Chain\'s on every chain\'s page)')

// 4. routes: a '#/' in code (comments aside) only where routes are READ, and in the agent links, which are
// Robinhood Chain's for good
const routes = {}
for (const f of files) {
  const n = (codeOf(text[f]).match(/#\\?\//g) ?? []).length
  if (n) routes[f] = n
}
assert.deepEqual(routes, {
  'src/main.tsx': 16, // the router: the one place that reads the address (the Docs' and the Academy's pages are named once each; what is one chain's is asked of isShippedPath)
  'src/chainfacts.ts': 1, // stripPrefix(): a chain's prefix alone is that chain's first page, '#/'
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
  'src/chainfacts.ts': 3, // routeOn() (route() and routeIn() build through it), hasPrefix() and stripPrefix()
  'src/BandChart.tsx': 1, 'src/Ibex.tsx': 3, 'src/ZapOutFlow.tsx': 1, // position numbers as text (#12), not addresses
}, 'a hash is put together outside route() and chainOfHash() (src/chainfacts.ts)')
// the send refuses when the address bar names another chain than the page's, and BEFORE it asks the wallet anything
{
  const w = codeOf(text['src/wallet.ts'])
  // sendTx counts the send and hands it to sendOnce, which does the work (design 29.26)
  const outer = w.slice(w.indexOf('export async function sendTx'), w.indexOf('async function sendOnce'))
  assert.ok(outer.includes('sending++; asking++\n') && outer.includes('try { return await sendOnce(req, opts, answered) } finally { answered(); sending--; lastEndAt = lastSendAt = Date.now(); reloadIfIdle() }'), 'sendTx counts the tab busy from its first line until the wallet has answered')
  assert.ok(outer.indexOf('if (moved) throw new WalletMoved(MOVED_LINE)') >= 0 && outer.indexOf('if (moved) throw new WalletMoved(MOVED_LINE)') < outer.indexOf('sending++; asking++'), 'a tab that let go sends nothing')
  assert.equal(w.slice(w.indexOf('async function sendOnce')).split('answered()').length - 1, 2, 'the wallet has answered at each of the two hashes')
  assert.ok(/async function withWallet<T>\(f: \(\) => Promise<T>\): Promise<T> \{\s*if \(moved\) throw new WalletMoved\(MOVED_LINE\)\s*asking\+\+\s*try \{ return await f\(\) \} finally \{ asking-- \}\s*\}/.test(w), 'no wallet request leaves a tab that let go, and each is counted')
  // what makes a tab busy, whole: a pairing window, a wallet request, or a page's action in progress
  assert.ok(w.includes("const busyNow = (): Busy | null => pairing > 0 ? 'pairing' : asking > 0 ? 'wallet' : runs > 0 ? 'run' : null"), 'busyNow')
  // connect counts its pairing window, then the wallet request after it, and balances on every exit
  assert.ok(w.includes("const c = { pairing: k === 'walletconnect' }\n  if (c.pairing) pairing++; else asking++\n  const paired = () => { if (c.pairing) { c.pairing = false; pairing--; asking++ } }\n  try { return await connectOnce(k, paired, pick) } finally { if (c.pairing) pairing--; else asking--; reloadIfIdle() }"), 'connect counts the pairing')
  // a result stays eight seconds, and the wait ends in another look, never in the reload itself
  assert.ok(w.includes("const left = (bare ? lastSendAt : lastEndAt) + 8000 - Date.now()\n  if (left <= 0) { location.reload(); return }") && w.includes('if (reloadTimer === null) reloadTimer = setTimeout(() => { reloadTimer = null; reloadIfIdle() }, left)'), 'the eight seconds')
  assert.equal(w.split('location.reload()').length - 1, 2, 'the wallet module reloads in two places: when idle, and a page brought back from the page cache')
  assert.ok(w.includes('finally { runs--; lastEndAt = Date.now(); reloadIfIdle() }') && w.includes('lastEndAt = lastSendAt = Date.now()'), 'the eight seconds count from the end of a send and of an action')
  assert.ok(w.includes('if (had) setTab({ note: WATCH_LINE }); else bare = true'), 'a tab that had no wallet waits only for a send it made')
  // ONE answer to "which wallet is this tab's": the saved ibex.wallet. No second mark beside it (three rounds of defects, 2026-12-27)
  assert.ok(!/KEEP_KEY|keepMark|ibex\.wc\.keep/.test(w), 'no second mark for the way in')
  assert.ok(codeOf(text['src/ListPool.tsx']).includes('if (e instanceof WalletMoved && confirmedTxs() > before) setErr(MOVED_STEP_LINE)\n      else if (!isUserRejection(e)) setErr(refusal(e,'), "the listing page's between-steps sentence")
  assert.ok(w.includes("if (!reloadWhenIdle || runs !== 0 || sending !== 0 || asking !== 0 || pairing !== 0 || typeof location === 'undefined') return"), 'no reload while anything is in progress')
  assert.ok(/export async function inRun<T>\(f: \(\) => Promise<T>\): Promise<T> \{\s*runs\+\+\s*try \{ return await f\(\) \} finally \{ runs--; lastEndAt = Date\.now\(\); reloadIfIdle\(\) \}\s*\}/.test(w), 'inRun counts the action')
  assert.ok(codeOf(text['src/Ibex.tsx']).includes('try { await inRun(async () => { await fn((l) => setBusy(l)); await refreshRef.current() }); return true }'), "the app page's every action is one run")
  assert.ok(codeOf(text['src/ListPool.tsx']).includes('const list = () => inRun(listOnce)'), "the listing page's action is one run")
  // the tab that holds the lock answers an ask through these two, and each ends in the reload when idle
  assert.ok(w.includes('if (forced) { const lost = sending > 0 && provider !== null && provider === wcProvider; void letGo(); if (lost) setTab({ note: TAKEN_LINE }) }\n    reloadWhenIdle = true\n    reloadIfIdle()\n  },'), 'gone')
  assert.ok(w.includes("if (t.r === 'wallet') throw new TabBusy(BUSY_LINE)") && w.includes("if (t.r === 'pairing') throw new TabBusy(PAIRING_LINE)"), 'the two busy answers end connect with their lines')
  const fn = w.slice(w.indexOf('async function sendOnce'))
  const chk = fn.indexOf('chainOfHash(location.hash) !== FACTS.id'), ens = fn.indexOf('ensureChain(p)')
  assert.ok(fn.includes('await withWallet(() => ensureChain(p))'), "the send's network step is a counted wallet request")
  assert.ok(w.indexOf('async function sendOnce') >= 0 && chk >= 0 && ens >= 0 && chk < ens, 'the send compares the address bar with the page before ensureChain')
  // one tab at a time holds the WalletConnect client: the client is started in two places only, each after the lock
  assert.equal(w.split('wcInit()').length - 1, 3, 'wcInit() is named where it is defined and called twice')
  assert.equal(w.split('await wcInit()').length - 1, 2, 'the client is started in two places')
  const conn = w.slice(w.indexOf('async function connectOnce'), w.indexOf('function wire(') > w.indexOf('async function connectOnce') ? w.indexOf('function wire(') : w.indexOf('export async function restore'))
  assert.ok(conn.indexOf('await tab.take()') >= 0 && conn.indexOf('await tab.take()') < conn.indexOf('await wcInit()'), 'connect takes the lock before it starts the client')
  assert.ok(conn.indexOf("if (t.r === 'wallet') throw") < conn.indexOf('await wcInit()') && conn.indexOf("if (t.r === 'pairing') throw") < conn.indexOf('await wcInit()'), 'a busy answer ends connect before the client')
  const res = w.slice(w.indexOf('async function resume('), w.indexOf('function watchTabs('))
  assert.ok(res.indexOf('await tab.ask()') >= 0 && res.indexOf("if (h === 'elsewhere') {") > res.indexOf('await tab.ask()') && res.indexOf("if (h === 'elsewhere') {") < res.indexOf('await wcInit()'), 'restore starts the client only with the lock (or with no lock to ask for)')
  assert.ok(res.includes("if (tab.on && !shown) return\n") && res.indexOf('if (tab.on && !shown) return') < res.indexOf('tab.ask()'), 'a hidden tab does not ask')
  assert.ok(res.includes("const h = tab.on && atLoad && gaveMark() ? 'elsewhere' : await tab.ask()"), 'a tab that gave does not ask at its own reload')
  assert.ok(res.includes("if (h === 'elsewhere') { setTab({ watch: { addr: watchedAddr() } }); return }"), 'a tab without the lock watches and starts nothing')
  assert.ok(res.includes('if (resuming || moved || wcSpent || provider || pairing > 0) return'), 'resume leaves a tab alone that is connected, gave, or is pairing')
  assert.ok(!/steal|tab\.take/.test(res), 'restore never takes from another tab')
  // letting go: the account and provider are dropped BEFORE the connection is closed, and nothing reopens it
  const lg = w.slice(w.indexOf('async function letGo('), w.indexOf('let moved = false'))
  const at = (x) => { const i = lg.indexOf(x); assert.ok(i >= 0, `letGo: ${x}`); return i }
  assert.ok(at('account = null; provider = null') < at('transportClose') && at('moved = true') < at('transportClose') && at('wcSpent = true') < at('transportClose'), 'letGo stops the tab before it closes the connection')
  assert.ok(/if \(!provider \|\| provider === wc\) \{\s*const had = provider !== null\s*account = null; provider = null\s*moved = true\s*if \(had\) setTab\(\{ note: WATCH_LINE \}\); else bare = true\s*\}\s*emit\(\)/.test(lg), 'a tab on a browser wallet keeps it, and is not marked as moved, when its unused client goes')
  assert.equal(lg.split('moved = true').length - 1, 1, 'letGo marks the tab as moved in one place')
  assert.ok(/export async function restore\(\): Promise<void> \{\s*watchTabs\(\)\s*if \(provider\) return\s/.test(w), 'restore leaves a tab alone that already has a wallet')
  // the wallet a tab has is the one picked last: whatever waited through a Connect or a Disconnect sets nothing
  assert.equal(w.split('provider = ').length - 1, 8, 'the places that set or clear the provider (count them again when one is added)')
  assert.ok(w.includes('const pick = ++presses\n') && /export async function disconnect\(\) \{\s*settled = \+\+presses\s/.test(w), 'every Connect takes a number, and a Disconnect settles')
  assert.equal(w.split('settled = ').length - 1, 3, 'settled is written where it is declared, where a Connect sets the wallet, and at Disconnect')
  assert.ok(w.includes('if (pick < settled) return accs[0] as Address\n  settled = pick\n  provider = p\n'), 'a Connect gives way only to a later press that set the wallet, or to a Disconnect')
  assert.ok(w.includes('const still = () => was === settled && !provider') && w.includes('if (still()) { provider = p; account = a; emit() }') && w.includes('if (held && still()) { provider = held.p;'), 'restore sets nothing after a press')
  assert.ok(res.includes('const wc = await wcInit()\n    if (was !== settled || provider) return\n    const mine = sessionAccounts(wc.session, robinhoodChain.id)\n    if (mine.length) {'), 'resume sets nothing after a press')
  assert.ok(w.includes("if (moved || (wcSpent && k === 'walletconnect')) throw new WalletMoved(MOVED_LINE)"), 'a closed client is never started again without the reload')
  assert.equal(w.split('chainOfHash(location.hash) !== FACTS.id').length, 2, 'one such check, in sendTx')
}
// a wallet that left the page's network between the switch and the send: viem refuses before it
// asks the wallet to send; sendTx asks for the switch once more and sends again, and otherwise stops in plain words
{
  const { onPageNetwork, isChainMismatch, WrongNetwork } = await import('./src/network.ts')
  const { ChainMismatchError, ContractFunctionExecutionError, BaseError } = await import('viem')
  const mismatch = () => new ChainMismatchError({ chain: { id: 4663, name: 'Robinhood Chain' }, currentChainId: 1 })
  const wrapped = () => new ContractFunctionExecutionError(mismatch(), { abi: [], functionName: 'f' })
  assert.ok(isChainMismatch(mismatch()) && isChainMismatch(wrapped()))
  for (const e of [new Error('x'), new BaseError('y'), null, undefined, 'ChainMismatchError', { name: 'ChainMismatchError' }]) assert.ok(!isChainMismatch(e))
  const run = async (answers, switchFails = false) => {
    const log = []
    const send = async () => { const a = answers[log.filter((x) => x === 'send').length]; log.push('send'); if (a instanceof Error) throw a; return a }
    const out = await onPageNetwork(send, async () => { log.push('switch'); if (switchFails) throw new Error('rejected') }, 'Robinhood Chain').then((v) => ({ v }), (e) => ({ e }))
    return { ...out, log: log.join(' ') }
  }
  const STOP = 'Your wallet is on another network, so this stopped. Nothing more was sent. Switch it to Robinhood Chain and try again.'
  assert.deepEqual(await run(['0xh']), { v: '0xh', log: 'send' })                                  // the usual send: one try, no switch
  assert.deepEqual(await run([wrapped(), '0xh']), { v: '0xh', log: 'send switch send' })          // switched back: sent once
  let r = await run([wrapped(), mismatch()]); assert.ok(r.e instanceof WrongNetwork && r.e.message === STOP && r.log === 'send switch send')
  r = await run([mismatch(), '0xh'], true); assert.ok(r.e instanceof WrongNetwork && r.e.message === STOP && r.log === 'send switch', 'a switch that is not made sends nothing')
  const other = new Error('user rejected')
  r = await run([other]); assert.ok(r.e === other && r.log === 'send', 'another failure is not sent again')
  r = await run([wrapped(), other]); assert.ok(r.e === other && r.log === 'send switch send')
  // viem itself, as installed: a wallet on another chain is refused with an error isChainMismatch knows, and the
  // wallet is asked for its chain and NOTHING else (so "nothing was sent" is true, and sending again is safe)
  {
    const { createWalletClient, custom } = await import('viem')
    const asked = []
    const fake = (chainHex) => custom({ request: async ({ method }) => { asked.push(method); if (method === 'eth_chainId') return chainHex; if (method === 'eth_sendTransaction') return '0x' + 'ab'.repeat(32); throw new Error('not expected: ' + method) } })
    const chain = { id: 4663, name: 'Robinhood Chain', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: ['http://127.0.0.1:1'] } } }
    const call = { address: '0x' + '11'.repeat(20), abi: [{ type: 'function', name: 'f', stateMutability: 'nonpayable', inputs: [], outputs: [] }], functionName: 'f', gas: 100000n }
    const err = await createWalletClient({ chain, account: '0x' + '22'.repeat(20), transport: fake('0x1') }).writeContract(call).then(() => null, (e) => e)
    assert.ok(err && isChainMismatch(err), 'viem\'s refusal of a wallet on another chain is not recognised: ' + (err && err.name))
    assert.deepEqual(asked, ['eth_chainId'], 'viem asked the wallet for more than its chain before refusing')
    asked.length = 0
    assert.equal(await createWalletClient({ chain, account: '0x' + '22'.repeat(20), transport: fake('0x1237') }).writeContract(call), '0x' + 'ab'.repeat(32))
    assert.deepEqual(asked, ['eth_chainId', 'eth_sendTransaction'])
  }
  // the one caller that tries a send again by itself, the panic sell after a deposit, ends at the first WrongNetwork
  {
    const x = codeOf(text['src/Ibex.tsx'])
    const acc = x.indexOf("if (e instanceof AccountChanged) throw new Error('Deposited, but the panic sell was not set because your wallet account changed."), wn = x.indexOf("if (e instanceof WrongNetwork) throw new Error(`Deposited, but the panic sell was not set because your wallet is on another network. Switch it to ${FACTS.name} and set it from the card.`)")
    assert.ok(acc > 0 && wn > acc && wn < x.indexOf("step('Panic sell · the network is catching up, trying again')"), 'the panic sell after a deposit tries again after a wallet that stayed on another network')
  }
  // both of sendTx's sends go through it, and nothing else in the site sends
  const w = codeOf(text['src/wallet.ts'])
  assert.equal((w.match(/\.writeContract\(/g) ?? []).length, 2)
  assert.equal((w.match(/await withWallet\(\(\) => onPageNetwork\(\(\) => wcb?\.writeContract\(/g) ?? []).length, 2, 'a send that does not go through onPageNetwork, counted as a request with the wallet')
  assert.equal((w.match(/\), \(\) => ensureChain\(p\), FACTS\.name\)/g) ?? []).length, 2)
  for (const f of files) if (f !== 'src/wallet.ts') assert.doesNotMatch(codeOf(text[f]), /\.writeContract\(|\.sendTransaction\(|eth_sendTransaction/, `${f} sends a transaction itself`)
}
// the router reads the address through pathOf(): with Robinhood Chain's empty prefix every hash comes back as it is
for (const h of ['', '#/', '#/pools', '#/app/0xabc/deposit?w=1000', '#/x/pools', '#x/pools']) assert.equal(pathOf(h), h)
assert.equal(stripPrefix('#/x/pools', '/x'), '#/pools')
assert.equal(stripPrefix('#/x/', '/x'), '#/')
assert.equal(stripPrefix('#/xy/pools', '/x'), '#/xy/pools')
// a chain's prefix with nothing after it is that chain's first page, with or without a query
assert.equal(stripPrefix('#/x', '/x'), '#/')
assert.equal(stripPrefix('#/x?a=1', '/x'), '#/?a=1')
assert.equal(stripPrefix('#/x/pools?a=1', '/x'), '#/pools?a=1')
for (const h of ['#/xy', '#/xy?a=1', '#/X', '#x', '#/', '', '#/pools/x']) assert.equal(stripPrefix(h, '/x'), h)
{
  // ids on both sides of the landing chain's: a table is walked in the order of its ids, and a chain after the
  // landing chain must not lose its addresses to the landing chain's empty prefix
  const T = { 4663: { id: 4663, routePrefix: '' }, 1: { id: 1, routePrefix: '/x' }, 99999: { id: 2, routePrefix: '/xy' } }
  for (const [h, want] of [['#/x', 1], ['#/x/', 1], ['#/x/pools', 1], ['#/x?a=1', 1], ['#/xy', 2], ['#/xy/app', 2], ['#/xyz', 4663], ['#/xz/pools', 4663],
                           ['#/X/pools', 4663], ['#x/pools', 4663], ['', 4663], ['#/', 4663], ['#/pools', 4663], ['#/pools/x', 4663], ['#/app/x/deposit', 4663]]) {
    assert.equal(chainOfHashIn(h, T, 4663), want, `chainOfHashIn(${h})`)
  }
}
assert.equal(stripPrefix('#/pools', ''), '#/pools')
{
  // the address bar is READ in four places only: the page's chain at load, the router, sendTx, and the links
  // beside the logo (which page the other chain's link opens; it decides nothing about THIS page)
  const reads = {}
  for (const f of files) { const n = (codeOf(text[f]).match(/location\.hash(?!\s*=[^=])/g) ?? []).length; if (n) reads[f] = n }
  assert.deepEqual(reads, { 'src/chainfacts.ts': 1, 'src/main.tsx': 3, 'src/ui.tsx': 1, 'src/wallet.ts': 1 }, 'the address bar is read somewhere new')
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
  assert.equal(Object.values(text).map(codeOf).join('\n').split('location.replace(').length - 1, 3, 'three location.replace in the site: a used deposit link, a used list link, and the router sending the Docs\' address to the chain they are of')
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
  // 'ibex.wc' names the one browser lock and channel of the whole site, and 'ibex.wc.gave' is a tab's own mark (design 29.26)
  // 'ibex.wallet' and 'ibex.wallet.addr' are every chain's: a wallet is one wallet, and a WalletConnect session is ONE session
  // carrying every shown chain (design 29.25); a name of their own per chain would bring back two sessions, which a wallet ends
  const SHARED = ['ibex.addr', 'ibex.mode', 'ibex.panicAuto', 'ibex.panicPct', 'ibex.ref', 'ibex.chunkReload', 'ibex.wc', 'ibex.wc.gave', 'ibex.wallet', 'ibex.wallet.addr']
  const found = new Set()
  for (const f of files) for (const m of codeOf(text[f]).matchAll(/['"`](ibex\.[A-Za-z0-9.]+)/g)) found.add(m[1])
  assert.deepEqual([...found].sort(), [...SHARED, ...ONE_CHAIN].sort(), 'a saved name is new: put it on SHARED or ONE_CHAIN (and through savedKey())')
  assert.ok(codeOf(text['src/Ibex.tsx']).includes('const GAS_DUST = parseUnits(FACTS.gasKeptEth, 18)'), 'GAS_DUST reads the entry')
  const gas = {}
  for (const f of files.filter((x) => !OWN_FILE(x))) { const n = codeOf(text[f]).split('0.0003').length - 1; if (n) gas[f] = n }
  assert.deepEqual(gas, { 'src/chainfacts.ts': 1 }, 'the ETH kept back for gas is written outside src/chainfacts.ts or a further chain\'s own facts')
}
// 6. chain facts outside the walked code: the relay's own copies, the token icons and the bundled recommendations.
// The page's nodes for logs and the explorer's name are the entry's: chain.ts names no node and no explorer.
{
  const c = codeOf(text['src/chain.ts']), n = codeOf(text['src/net.ts'])
  assert.ok(c.includes('blockExplorers: { default: { name: NET.explorerName, url: NET.explorer } },') && c.includes('const PUBLIC_LOG_RPCS = NET.logRpcs\n'), 'chain.ts does not take the explorer\'s name or the log nodes from the entry')
  assert.doesNotMatch(c, /publicnode|blockscout|\.sort\(|\.reverse\(/i, 'chain.ts names a node or an explorer, or orders the nodes itself')
  // the three clients take their lists as they stand: state reads the entry's nodes, logs the relay and then the
  // entry's log nodes, price windows the entry's log nodes
  for (const l of ['  transport: fallback(NET.rpcs.map((u) => http(u)), { rank: false }),', '  transport: fallback(LOG_RPCS.map((u) => http(u)), { rank: false }),', '  transport: fallback(PUBLIC_LOG_RPCS.map((u) => http(u)), { rank: false }),'])
    assert.equal(c.split(l + '\n').length - 1, 1, `chain.ts: a client's node list changed: ${l.trim()}`)
  assert.equal(c.split('fallback(').length - 1, 3, 'chain.ts builds another client')
  // which client has which list, and the log list itself: the relay first in production, then the entry's log nodes
  for (const [nm, list] of [['client', 'NET.rpcs'], ['logClient', 'LOG_RPCS'], ['priceLogClient', 'PUBLIC_LOG_RPCS']])
    assert.ok(c.includes(`export const ${nm} = createPublicClient({\n  chain: robinhoodChain,\n  transport: fallback(${list}.map((u) => http(u)), { rank: false }),\n})\n`), `chain.ts: ${nm} is not on ${list}`)
  assert.equal(c.split('createPublicClient(').length - 1, 3, 'chain.ts builds another client')
  assert.ok(c.includes("const LOG_RPCS = [\n  ...(import.meta.env.PROD && !IS_TESTNET && typeof location !== 'undefined' ? [`${location.origin}${relayPath()}`] : []),\n  ...PUBLIC_LOG_RPCS,\n]\n"), 'chain.ts: the log list is not the relay and then the entry\'s log nodes')
  // Robinhood Chain's order for logs is what the sort gave: the official RPC, then publicnode; in a fork build the one fork node
  assert.ok(n.includes("  logRpcs: import.meta.env.DEV && import.meta.env.VITE_RPC\n    ? [String(import.meta.env.VITE_RPC)]\n    : ['https://rpc.mainnet.chain.robinhood.com', 'https://robinhood-rpc.publicnode.com'],\n"), 'Robinhood Chain\'s log nodes changed')
  assert.ok(n.includes("    : ['https://robinhood-rpc.publicnode.com', 'https://rpc.mainnet.chain.robinhood.com'],\n"), 'Robinhood Chain\'s nodes changed')
  assert.equal(n.split("explorerName: 'Blockscout' as string,").length - 1, 2)
}
// A further chain's files as they ship: every node is https on a public host (a local or private one is a fork
// view's, or a mistake), and no file is one a fork view wrote (they say so on their first line; read RAW, before
// any comment is taken out).
{
  const own = files.filter((f) => /^src\/chains\/[a-z]+\.(net\.|pools\.)?ts$/.test(f) && !['src/chains/index.ts', 'src/chains/nets.ts', 'src/chains/pools.ts', 'src/chains/robinhood.pools.ts'].includes(f))
  const relays = readdirSync(new URL('./lib/', import.meta.url)).filter((f) => /^relay_/.test(f)).map((f) => [`lib/${f}`, readFileSync(new URL(`./lib/${f}`, import.meta.url), 'utf8')])
  // the words anywhere in the raw file, not only on its first line (a blank line or a block comment could hide them there)
  for (const [f, t] of [...own.map((f) => [f, text[f]]), ...relays]) assert.doesNotMatch(t, /fork view/i, `${f} was written for a fork view: it never ships`)
  // https, a public name (its last label a real top-level one by shape, none of the private endings), no port, no
  // user, no query; not a name that resolves to this machine; and not a provider whose address carries the
  // account's key in its path
  const PRIVATE_END = /\.(local|localhost|internal|test|lan|home|corp|intranet|arpa|invalid|localdomain|private)$/
  const SELF_NAMES = /(^|\.)(localtest\.me|lvh\.me|nip\.io|sslip\.io|xip\.io|localhost)$/
  const KEYED = /(^|\.)(alchemy\.com|alchemyapi\.io|infura\.io|quiknode\.pro|chainstack\.com|ankr\.com|blastapi\.io|getblock\.io|nodereal\.io|drpc\.org|blockpi\.network|tenderly\.co)$/
  const publicNode = (u) => {
    const m = /^https:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)(\/[A-Za-z0-9._\/-]*)?$/.exec(u)
    if (!m) return false
    const host = m[1], path = m[2] ?? ''
    if (!/\.[a-z]{2,}$/.test(host) || /^[0-9.]+$/.test(host) || /^0x/i.test(host)) return false
    if (PRIVATE_END.test(host) || SELF_NAMES.test(host)) return false
    // a name that begins "localhost", or with an address written out (four numeric labels), points at a machine, not a service;
    // and a label as long as a key is a key
    if (/^localhost(\.|$)/.test(host) || /^(\d+\.){3}\d+\./.test(host) || host.split('.').some((l) => l.length >= 20)) return false
    // a keyed provider is refused whole; anywhere else a path segment that looks like a key is refused
    if (KEYED.test(host) || /\/[A-Za-z0-9_-]{20,}(\/|$)/.test(path)) return false
    return true
  }
  for (const u of ['https://rpc.examples.org', 'https://a.b-c.examples.com/v1', 'https://1rpc.io/x', 'https://mainnet.examples.org', 'https://x-rpc.publicnode.com'])
    assert.ok(publicNode(u), `a public node is refused: ${u}`)
  for (const u of ['http://rpc.examples.org', 'https://127.0.0.1', 'http://127.0.0.1:8551', 'https://localhost', 'https://10.0.0.5/x', 'https://box.internal', 'https://rpc.examples.org/?k=1', 'https://[::1]',
    'https://nas.lan', 'https://box.home', 'https://x.corp', 'https://x.intranet', 'https://x.home.arpa', 'https://localtest.me', 'https://a.lvh.me', 'https://a.127.0.0.1.nip.io', 'https://rpc.examples.org:8545',
    'https://u@rpc.examples.org', 'https://x-mainnet.g.alchemy.com/v2/abc', 'https://rpc.examples.org/v2/abcdefghijklmnopqrstuvwx', 'https://x.gateway.tenderly.co', 'https://2130706433', 'https://0x7f000001',
    'https://localhost.localdomain', 'https://localhost.a.org', 'https://127.0.0.1.traefik.me', 'https://x.private', 'https://0123456789abcdef0123456789abcdef.examples.org'])
    assert.ok(!publicNode(u), `a node that is not public, or is keyed, is accepted: ${u}`)
  for (const f of own.filter((x) => x.endsWith('.net.ts'))) {
    const c = codeOf(text[f])
    for (const k of ['rpcs', 'logRpcs']) {
      const m = new RegExp(`\\n  ${k}: \\[([^\\]]*)\\]`).exec(c)
      assert.ok(m, `${f}: no ${k}`)
      const nodes = [...m[1].matchAll(/'([^']*)'/g)].map((x) => x[1])
      assert.ok(nodes.length >= 1 && m[1].replace(/'[^']*'/g, '').replace(/[\s,]/g, '') === '', `${f}: ${k} is not a list of written-out addresses`)
      for (const u of nodes) assert.ok(publicNode(u), `${f}: ${k} names a node that is not https on a public host: ${u.slice(0, 40)}`)
    }
  }
}
// ONE WalletConnect session for every shown chain (design 29.25): no store of a chain's own, every shown chain
// offered, and a page's account read from the SESSION for the page's own chain.
{
  const { otherShown, offeredChains, pageAccount, sessionAccounts } = await import('./src/wcchains.ts')
  const T = { 4663: { id: 4663, inSwitch: true }, 99: { id: 99, inSwitch: true }, 98: { id: 98, inSwitch: false }, 7: { id: 7, inSwitch: true } }
  assert.deepEqual(otherShown({ 4663: T[4663] }, 4663), [], 'one chain: no other is shown')
  assert.deepEqual(otherShown(T, 4663), [7, 99], 'the other shown chains, never a hidden one, never the page\'s own')
  assert.deepEqual(otherShown(T, 98), [7, 99, 4663], 'a hidden chain\'s page offers the shown ones')
  assert.deepEqual(otherShown(T, 46630), [7, 99, 4663])
  assert.deepEqual(otherShown(CHAIN_FACTS, FACTS.id), [8453], 'with the table as it is, a Robinhood Chain page offers Base too')
  assert.deepEqual(offeredChains(4663, []), [4663, 1], 'one chain: the page\'s chain and Ethereum mainnet, as always')
  assert.deepEqual(offeredChains(99, [7, 4663]), [99, 7, 4663, 1], 'the page\'s own chain first')
  assert.deepEqual(offeredChains(1, [1, 4663]), [1, 4663], 'no chain twice')
  const A = '0x' + 'aB'.repeat(20), B = '0x' + '12'.repeat(20)
  const S = { namespaces: { eip155: { accounts: [`eip155:1:${A}`, `eip155:4663:${A}`, `eip155:4663:${B}`, `eip155:4663:${A.toLowerCase()}`, `eip155:46630:${B}`, 'eip155:4663:0x12', 7, null] }, 'eip155:99': { accounts: [`eip155:99:${B}`] }, solana: { accounts: [`eip155:4663:${B}`] } } }
  assert.deepEqual(sessionAccounts(S, 4663), [A, B], 'a chain\'s accounts in the session\'s order, once each, whole addresses only, eip155 only')
  assert.deepEqual(sessionAccounts(S, 1), [A]); assert.deepEqual(sessionAccounts(S, 99), [B], 'a namespace keyed by its chain counts')
  assert.deepEqual(sessionAccounts(S, 466), [], 'a chain id that another begins with has no account')
  assert.deepEqual(sessionAccounts(S, 8), [])
  for (const none of [undefined, null, {}, { namespaces: null }, { namespaces: 'x' }, { namespaces: { eip155: null } }, { namespaces: { eip155: { accounts: 'x' } } }]) assert.deepEqual(sessionAccounts(none, 4663), [], 'no session, or a broken one, has no account')

  // an account change: the wallet's pick stands, unless the session lists it for another chain and not the page's
  {
    const C = '0x' + 'cd'.repeat(20), P = { namespaces: { eip155: { accounts: [`eip155:4663:${A}`, `eip155:4663:${B}`, `eip155:1:${C}`] } } }
    assert.equal(pageAccount(P, 4663, B), B, 'the second account of the page\'s chain, picked in the wallet, is not taken')
    const up = (x) => '0x' + x.slice(2).toUpperCase()
    assert.equal(pageAccount(P, 4663, up(B)), up(B))
    assert.equal(pageAccount(P, 4663, up(C)), A, 'another chain\'s account in another spelling is not known again')
    assert.equal(pageAccount({ namespaces: { eip155: { accounts: [`eip155:4663:${A}`] }, solana: { accounts: [`solana:1:${C}`, `x:1:${C}`] } } }, 4663, C), C, 'an address held by a namespace that is not eip155 counts as another chain\'s')
    assert.equal(pageAccount(P, 4663, A), A)
    assert.equal(pageAccount(P, 4663, C), A, 'an account of another chain alone is taken for the page\'s')
    const N = '0x' + '77'.repeat(20)
    assert.equal(pageAccount(P, 4663, N), N, 'a pick the session does not list yet (the event came before the update) is not taken')
    assert.equal(pageAccount({ namespaces: { eip155: { accounts: [`eip155:1:${C}`] } } }, 4663, C), C, 'a session with no account for the page\'s chain changes nothing')
    for (const none of [undefined, null, {}, { namespaces: 'x' }]) assert.equal(pageAccount(none, 4663, A), A)
  }
  const w = codeOf(text['src/wallet.ts'])
  // no store is handed to WalletConnect and no name of its own per chain: the file is gone and nothing spells it
  assert.ok(!files.includes('src/wcstore.ts'), 'the store per chain is back')
  for (const f of files) assert.doesNotMatch(codeOf(text[f]), /wcstore|prefixedStore|keyvaluestorage|KeyValueStorage|customStoragePrefix|storageOptions/, `${f}: WalletConnect is given a store or a name prefix of the page's own`)
  assert.ok(w.includes("const KIND_KEY = 'ibex.wallet'\n") && w.includes("const ADDR_KEY = 'ibex.wallet.addr'\n"), 'the way in and the watched address are not one name for every chain')
  const fs = await import('node:fs'), ver = (n) => JSON.parse(fs.readFileSync(new URL(`./node_modules/@walletconnect/${n}/package.json`, import.meta.url), 'utf8')).version
  // the versions are the LOCK's (what Vercel installs), and the packages installed here must be the lock's too: on
  // 2026-12-27 this Mac's were older than the lock, and the code had been read in a version that does not ship
  const lock = JSON.parse(fs.readFileSync(new URL('./package-lock.json', import.meta.url), 'utf8')).packages
  const WC = ['ethereum-provider', 'universal-provider', 'core', 'sign-client']
  assert.deepEqual(WC.map((n) => lock[`node_modules/@walletconnect/${n}`].version), ['2.26.1', '2.26.1', '2.26.1', '2.26.1'], 'the lock names another WalletConnect: read again how it keeps its chain, answers a switch and lists accounts (design 29.25)')
  assert.deepEqual(WC.map(ver), WC.map((n) => lock[`node_modules/@walletconnect/${n}`].version), 'the WalletConnect packages installed here are not the lock\'s: run npm ci in web/')
  for (const n of ['viem', 'vite', 'react']) assert.equal(JSON.parse(fs.readFileSync(new URL(`./node_modules/${n}/package.json`, import.meta.url), 'utf8')).version, lock[`node_modules/${n}`].version, `${n} installed here is not the lock's: run npm ci in web/`)
  // init's options are plain names, exactly today's six, nothing spread in: a core, a client or a storage of the
  // page's own would bring a second store
  const init = /EthereumProvider\.init\(\{([\s\S]*?)\n  \}\)/.exec(w)[1]
  assert.deepEqual([...init.matchAll(/^    ([A-Za-z]+):/gm)].map((m) => m[1]), ['projectId', 'optionalChains', 'rpcMap', 'showQrModal', 'qrModalOptions', 'metadata'], 'init has another option than today\'s six')
  assert.doesNotMatch(init, /^    \[|\bcore\b|\bclient\b|storage|\.\.\./mi, 'init has a computed option name, a spread, or a core, client or storage of its own')
  // what a page offers: every shown chain, the page's first; with one chain in the table that is [its chain, 1]
  assert.ok(init.includes('    optionalChains: offeredChains(robinhoodChain.id, others),\n    rpcMap: { [robinhoodChain.id]: robinhoodChain.rpcUrls.default.http[0] },\n'), 'what a page offers a wallet is not the shown chains, or it names a node that is not its own chain\'s')
  assert.ok(w.includes('  const others = otherShown(CHAIN_FACTS, FACTS.id)\n  const p = await EthereumProvider.init({'), 'the other chains offered are not the table\'s shown ones')
  assert.ok(init.includes("description: 'Concentrated liquidity, kept for you.',"), 'the description a wallet shows changed: its wording is the owner\'s (2026-12-28: it names no chain, one session serves every chain)')
  // the provider's own account list is filtered by a chain every tab shares: it decides nothing. A session is
  // reused, and a wallet restored, by the SESSION's accounts for the page's chain
  assert.equal(w.split('wc.accounts').length - 1, 1, 'the provider\'s own account list is read in another place than the one fall-back')
  assert.ok(w.includes('    const mine = sessionAccounts(wc.session, robinhoodChain.id)\n    accs = mine.length ? mine : wc.accounts\n'), 'connect takes another account than the session\'s for the page\'s chain')
  assert.ok(w.includes("    const inUse = t.r === 'off' && otherShown(CHAIN_FACTS, FACTS.id).some((id) => sessionAccounts(wc.session, id).length)\n    if (wc.session && !inUse && !sessionAccounts(wc.session, robinhoodChain.id).length) {\n      try { await wc.disconnect() }"), 'a held session is reused, or ended, by something else than its accounts for the page\'s chain; or one that another tab may be using is ended where no lock exists')
  assert.ok(w.includes('    account = ((a as string[])[0] as Address | undefined) ?? null\n    if (account && p === wcProvider) account = pageAccount(wcProvider.session, robinhoodChain.id, account) as Address\n'), 'an account change does not start from the wallet\'s pick, or takes another chain\'s account')
  assert.equal(w.split('pageAccount(').length - 1, 1)
  // a pairing that ends with no session ends like a failed first pairing, with no saved names, and the tab clears
  // its own watching line too (the phone test of 2026-12-27: a closed QR window after a re-pairing left both tabs
  // saying the wallet was connected in another tab); only where the tab holds the lock
  assert.ok(w.includes("    try {\n      if (!wc.session) await wc.connect()\n    } finally {\n      if (!wc.session && tab.holding()) {\n        if (lsGet(KIND_KEY) === 'walletconnect') { lsDel(KIND_KEY); lsDel(ADDR_KEY) }\n        setTab({ watch: null })\n      }\n    }\n    paired()\n"), 'a pairing that ends with no session leaves the saved way in, or this tab\'s watching line, or clears them in a tab that does not hold the lock at that moment')
  assert.equal(w.split('await wc.connect()').length - 1, 1)
  // and where an old session is ended the saved way in goes at once (a tab closed with its QR window open runs no
  // finally), only once the session is really gone and only a WalletConnect one
  assert.ok(w.includes("      try { await wc.disconnect() } catch {  }\n      lsDel(ADDR_KEY)\n      if (!wc.session && lsGet(KIND_KEY) === 'walletconnect') lsDel(KIND_KEY)\n    }\n    try {\n"), 'ending a session the page lacks leaves the saved way in until the pairing ends, or removes it while the session stays, or removes a browser wallet\'s')
  assert.equal(w.split('sessionAccounts(').length - 1, 5)
  // at load the page's chain is set IN THE PAGE and only for a session that has it; a switch request can reach
  // the wallet, and is made in one place (ensureChain, before a send or at a connect the visitor pressed)
  assert.equal(w.split('setDefaultChain').length - 1, 2)
  assert.ok(w.includes('    if (mine.length) {\n      if (wc.chainId !== robinhoodChain.id) wc.signer?.setDefaultChain?.(`eip155:${robinhoodChain.id}`)\n      provider = wc; account = mine[0] as Address; wire(wc)\n'), 'restore sets the chain some other way, or takes the account before it')
  assert.equal(w.split('wallet_switchEthereumChain').length - 1, 2, 'a switch request is made outside ensureChain (the dev signer answers one)')
  const res = /async function resume\(atLoad: boolean\)[\s\S]*?\n}\n/.exec(w)[0]
  assert.doesNotMatch(res, /ensureChain|\.request\(/, 'restore asks the wallet something at load')
  // the saved names go only when the session serves no shown chain at all
  assert.ok(res.includes("    } else if (h === 'held' && !otherShown(CHAIN_FACTS, FACTS.id).some((id) => sessionAccounts(wc.session, id).length)) {\n      lsDel(KIND_KEY); lsDel(ADDR_KEY)\n    }"), 'restore forgets a session that serves another shown chain, or keeps one that serves none')
  const deps = JSON.parse(text['package.json'] ?? fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8')).dependencies
  assert.equal(deps['@walletconnect/keyvaluestorage'], undefined, 'the store package is a dependency of the site\'s own again')
  // the installed provider, as read: accounts filtered by its own chain, a request sent under its own chain, a switch
  // to an approved chain answered in the page
  const dist = (n) => fs.readFileSync(new URL(`./node_modules/@walletconnect/${n}/dist/index.js`, import.meta.url), 'utf8')
  assert.ok(dist('ethereum-provider').includes('this.signer.request(t,this.formatChainId(this.chainId),e)') && dist('ethereum-provider').includes('===this.chainId).map(') && dist('universal-provider').includes('if(this.isChainApproved(s))this.setDefaultChain(`${s}`);else if'), 'the installed WalletConnect no longer keeps its chain, lists accounts or answers a switch as read (design 29.25)')
}

// The links beside the logo (design 29.24): one per OTHER chain that is shown, in a tab of its own, and nothing else.
{
  const T = { 4663: { id: 4663, name: 'Landing', routePrefix: '', inSwitch: true }, 99: { id: 99, name: 'Other', routePrefix: '/x', inSwitch: true }, 98: { id: 98, name: 'Hidden', routePrefix: '/y', inSwitch: false } }
  const A = '0x' + 'aB'.repeat(20)
  const on = (here, hash) => switchLinksIn(T, T[here], hash).map((l) => `${l.name} ${l.href}`)
  assert.deepEqual(switchLinks('#/pools'), [{ id: 8453, name: 'Base', href: '#/base/pools' }], 'the one other chain in the switch is linked, at the same page')
  assert.deepEqual(on(4663, '#/pools'), ['Other #/x/pools'], 'the landing chain shows the shown chain, never the hidden one, never itself')
  assert.deepEqual(on(99, '#/x/app/0xabc/deposit?w=100'), ['Landing #/pools'], 'a pool page leads to the other chain\'s board, with nothing carried')
  assert.deepEqual(on(98, '#/y/pools'), ['Other #/x/pools', 'Landing #/pools'], 'a hidden chain\'s page leads to the shown ones, in the order of their chain ids')
  assert.deepEqual(on(4663, '#/positions'), ['Other #/x/positions'], 'My positions leads to My positions')
  assert.deepEqual(on(99, `#/x/positions/${A}`), [`Landing #/positions/${A}`], 'and carries a whole address')
  assert.deepEqual(on(4663, `#/positions/${A}?x=1`), [`Other #/x/positions/${A}`], 'without the query')
  for (const bad of [`#/positions/${A}0`, `#/positions/${A.slice(0, 41)}`, '#/positions/javascript:alert(1)', `#/positions/${A}/../x`, '#/positions/%0a', `#/positionsX/${A}`])
    assert.deepEqual(on(4663, bad), ['Other #/x/pools'], `anything but a whole address is not carried: ${bad}`)
  const ui = text['src/ui.tsx']
  assert.equal(ui.split('{others.map((o) => <a key={o.id} className="cchip cswitch" href={o.href} target="_blank" rel="noopener" title={`Opens IBEX on ${o.name} in a new tab.`}><Mark src={markOfId(o.id)} />{o.name}<span className="cnew" aria-hidden="true">↗</span></a>)}').length - 1, 1, 'the link beside the logo: a plain anchor, a new tab, noopener, the chain\'s name as its text, and the owner\'s approved hover text (2026-12-28)')
  assert.equal((ui.match(/target="_blank"/g) ?? []).length, 1, 'ui.tsx opens one kind of link in a new tab')
  // read at every draw, inside Brand: read once when the page loads, the link would go stale as the visitor moves
  {
    const start = ui.indexOf('export function Brand('), end = ui.indexOf('\n}\n', start), at = ui.indexOf('\n  const others = switchLinks(location.hash)\n')
    assert.ok(start >= 0 && at > start && at < end && ui.split('switchLinks(').length - 1 === 1, 'the links beside the logo are read inside Brand, at each draw')
  }
  assert.ok(!files.some((f) => f !== 'src/chainfacts.ts' && /\brouteOn\b/.test(text[f])), 'a route of another chain is built in one place, for the link beside the logo')
}

// What a page does not draw, and says otherwise, on a chain that lacks a thing (design 29.23; the owner's approved
// wording): decided by the chain's entry and facts, never by its name. Robinhood Chain has every one of them, so
// its pages keep each control and each sentence word for word.
{
  const P = text['src/Pools.tsx'], I = text['src/Ibex.tsx'], V = text['src/vaultdata.ts']
  for (const [f, t, piece] of [
    ['Pools.tsx', P, "  ...VENUES.filter((v) => v.id !== 'up' || NET.upAdapter !== null),\n"],
    ['Pools.tsx', P, "{FACTS.simulator && <a href={pickSim ? route('/pools') : route('/pools/simulate')} className={pickSim ? 'on' : ''}>Simulator</a>}"],
    ['Pools.tsx', P, `{FACTS.hotPools && <a className="vtab" href={route('/hot')}>Hot pools</a>}`],
    ['Pools.tsx', P, '{NET.upToken !== null && <label>Income\n'],
    ['Pools.tsx', P, "(estimated from the pool's fee growth), for a $${recs?.size_usd ?? 1000} position over the recorded ${days} days. Before impermanent loss and gas — today's rate, not a forecast.` : `Income at the ${balName} band, annualised: ${vp.gauged ? 'a staked position earns no swap fees on this exchange, so ' : `swap fees ${fmtApr((bal.fees_pct_day ?? 0) * 365)} (estimated from the pool's fee growth) + `}UP emissions ${fmtApr((bal.emis_pct_day ?? 0) * 365)} (measured from the gauge rate and staked share), for a $"],
    ['Pools.tsx', P, "${NET.upToken === null ? 'swap fees' : 'emissions on gauged pools, swap fees on fee-lane pools'}, minus impermanent loss"],
    ['Ibex.tsx', I, "{FACTS.simulator && <button className=\"act newpos\" onClick={() => { setSimBands(null); setSimOpen(simOpen === vp.poolId ? null : vp.poolId) }}>"],
    ['Ibex.tsx', I, "annualised: ${UP_TOKEN === null ? 'swap fees' : 'UP emissions on gauged pools, swap fees on fee-lane pools'}. Before impermanent loss and gas; today's rate, not a forecast.`}"],
    ['Ibex.tsx', I, "(${UP_TOKEN === null ? 'principal, rebalance returns and fees' : 'principal, rebalance returns, fees and UP claimed'}, each in the dollars of its day)${UP_TOKEN === null ? '' : ` + UP pending ${fmtUsd(pendingUsd)}`} − put in"],
    ['Ibex.tsx', I, "title={`Position ${fmtUsd(now * usd1)}${UP_TOKEN === null ? '' : ` + UP earned ${fmtUsd(rewardsUsdg)}`} − keeper gas"],
    ['Ibex.tsx', I, "({UP_TOKEN === null ? 'principal, rebalance returns and fees' : 'principal, rebalance returns, fees and UP claimed'}, each in the dollars of its day)\n"],
    ['Ibex.tsx', I, "What the balanced band netted per day over the recorded window: ${UP_TOKEN === null ? 'swap fees' : 'emissions on gauged pools, swap fees on fee-lane pools'}, minus impermanent loss with its rebalances included"],
    ['Ibex.tsx', I, "<th>Put in</th><th>Paid out</th>{UP_TOKEN !== null && <th>UP pending</th>}<th>Keeper gas</th>"],
    ['Ibex.tsx', I, "      {UP_TOKEN !== null && <td>{state.kind === 'figure' ? fmtUsd(state.upPending) : '—'}</td>}\n"],
    ['vaultdata.ts', V, "reason: `No swap here: IBEX lists no ${NET.upAdapter === null ? '' : 'up. or '}Uniswap V3 pool of these two tokens. Bring both tokens.` }"],
  ]) assert.equal(t.split(piece).length - 1, 1, `${f}: a control or a sentence that depends on what the chain has was changed: ${piece.slice(0, 60)}`)
  // every word of each such sentence, in both forms: the whole line is held (its hash changes with any word; a new
  // wording is the owner's, and this figure is written again with it)
  const seen = {}
  for (const [f, anchor, want] of [
    ['src/Pools.tsx', "title={bal && apr != null ? NET.upToken === null", '07541dc74c679f88'],
    ['src/Pools.tsx', "title={net != null ? `What a $", '39a6fdc26e7666a0'],
    ['src/Ibex.tsx', "title={`Worth now ${fmtUsd(now * usd1)} + paid out", '5f02ebe1b60129c0'],
    ['src/Ibex.tsx', "title={`Position ${fmtUsd(now * usd1)}", '6ac3f86d839f740a'],
    ['src/Ibex.tsx', "· put in {fmtUsd(u.deposited)} → worth now {fmtUsd(worth)} + paid out", 'b883d1387994848a'],
    ['src/Ibex.tsx', "{pendingUsd > 0 && <> + UP pending {fmtUsd(pendingUsd)}</>} − keeper gas", 'f1e65d5080608a5e'],
    ['src/Ibex.tsx', "What the recorder measured for the balanced band", 'af0cae78872480e4'],
    ['src/Ibex.tsx', "What the balanced band netted per day over the recorded window", 'b5096196ac6c5bf7'],
    ['src/vaultdata.ts', "reason: `No swap here: IBEX lists no", 'bf56898060d333b9'],
  ]) {
    const ls = text[f].split('\n').filter((l) => l.includes(anchor))
    assert.equal(ls.length, 1, `${f}: the line with "${anchor.slice(0, 40)}" is gone or doubled`)
    assert.equal(createHash('sha256').update(ls[0].trim()).digest('hex').slice(0, 16), want, `${f}: a sentence that depends on what the chain has was reworded: ${anchor.slice(0, 50)}`)
    // and each stays where it is: on its own element, in this order within its file (two hovers exchanged would pass the hashes)
    const here = text[f].indexOf(anchor)
    assert.ok(here > (seen[f] ?? -1), `${f}: the sentences that depend on what the chain has are no longer in their order: ${anchor.slice(0, 50)}`)
    seen[f] = here
  }
  // a suggestion names its chain only from a page of another chain than the landing one; the relay takes a short plain name
  assert.ok(text['src/Suggest.tsx'].includes("body: JSON.stringify({ token, pool, tg, note, website, ...(FACTS.routePrefix ? { chain: FACTS.name } : {}) }),"))
  const sg = text['api/suggest.js']
  // the relay's checks stand as one block, in this order, none of them a comment: the honeypot answers first
  const block = `  if (body.website) return res.status(200).json({ ok: true })   // honeypot: pretend success
  // a page of another chain than the landing one says which chain the suggestion is for: a short plain name
  const chain = body.chain === undefined ? null : body.chain
  if (chain !== null && (typeof chain !== 'string' || !/^[A-Za-z][A-Za-z ]{1,19}$/.test(chain))) return res.status(400).json({ error: 'not a chain name' })
  // the pool: an address, or a Uniswap V4 pool id (32 bytes)
  if (!ADDR.test(tokenCa) || !(ADDR.test(poolCa) || POOL_ID.test(poolCa))) {
`
  // looked for with every /* */ comment taken out, so the block cannot stand inside one
  assert.equal(sg.replace(/\/\*[\s\S]*?\*\//g, '').split(block).length - 1, 1, 'the suggestion relay: the honeypot, the chain name and the addresses are checked in that order, as one block, outside any comment')
  assert.ok(sg.includes("tg, note, ...(chain === null ? {} : { chain }) }),"), 'the suggestion relay stores a chain name for the landing chain, or none for another')
}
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
    // a contract send is handed to onPageNetwork with the switch and the network's name after it, and nothing else
    // (the last bracket closes withWallet, which counts the request as one that is with the wallet: design 29.26)
    const AFTER = ', () => ensureChain(p), FACTS.name))'
    const arg = c[1] === 'writeContract' && c[2].endsWith(AFTER) ? c[2].slice(0, -AFTER.length) : c[2]
    assert.match(arg, /^\{.*\}( as any)?\)$/, `a send that is not one closed line: ${c[0].slice(0, 60)}`)
    assert.doesNotMatch(arg.replace('...(request as any)', ''), /chain|assertChainId|\.\.\./i, `a send that names its own chain, skips the check or spreads something in: ${c[0].slice(0, 60)}`)
  }
  assert.ok(w.includes('const simulate = () => client.simulateContract({ ...req, account } as any)'), 'the simulated request is sendTx\'s own req')
  assert.match(w, /export async function sendTx\(req: \{\n  address: Address; abi: Abi; functionName: string\n  args\?: readonly unknown\[\]; value\?: bigint\n\}, /, "sendTx's request has no chain field")
  assert.match(w, /async function sendOnce\(req: \{\n  address: Address; abi: Abi; functionName: string\n  args\?: readonly unknown\[\]; value\?: bigint\n\}, opts: /, "sendOnce's request has no chain field")
  assert.equal(w.split('assertChainId').length - 1, 0)
  for (const c of clients) assert.match(c[1], /(^|[\s,{])chain: robinhoodChain(,|\s|$)/, `a wallet client without the page's chain: ${c[0]}`)
  assert.equal(codeOf(Object.values(text).join('\n')).split('robinhoodChain = ').length - 1, 1, 'robinhoodChain is defined once (src/chain.ts)')
}
// Eighth: the accent colours. A filled thing (a button, a bar, an outline) reads --ib-fill, the text on it --ib-on-fill,
// and each falls back to today's value. A chain's entry may set them for the app's views (colours, through coloursCss and
// one style rule written by main.tsx); Robinhood Chain's entry sets NONE, so its pages are drawn from the style sheets as
// before. Every other mention of a name must be a read with its fallback.
{
  assert.deepEqual(CHAIN_FACTS[4663].colours, {}, "Robinhood Chain sets no colour: its look is the style sheets'")
  assert.equal(coloursCss(CHAIN_FACTS[4663]), '')
  assert.equal(coloursCss({ colours: { accent: '#c080ff', fill: '#a050f0', onFill: '#120420' } }), '.ibex{--ib-green:#c080ff;--ib-fill:#a050f0;--ib-on-fill:#120420}')
  for (const bad of [{ colour: '#fff000' }, { accent: 'red' }, { accent: '#fff' }, { fill: '#a050f0;} body{display:none' }, { fill: 'url(x)' }, { accent: 7 }, { constructor: '#000000' }, { toString: '#000000' }, { '--ib-fill': '#000000' }])
    assert.throws(() => coloursCss({ colours: bad }), /not a (colour a chain may set|hex colour)/, `a colour entry that must be refused: ${JSON.stringify(bad)}`)
  for (const f of Object.values(CHAIN_FACTS)) assert.doesNotThrow(() => coloursCss(f), `${f.name}'s colours`)
  // the price chart (a canvas): with no colours set, its own greens, to the letter; a chain's fill and dim accent otherwise
  const P = { colour: '#5aa0ff', word: 'blue' }
  assert.deepEqual(chartColours(CHAIN_FACTS[4663]), { band: '#3ddc84', bandDim: '#1f7a4c', bandRgb: '61,220,132', preview: '#5aa0ff', previewRgb: '90,160,255', previewWord: 'blue' })
  assert.deepEqual(chartColours({ colours: { fill: '#a050f0', accentDim: '#6030a0', accent: '#c080ff' }, preview: { colour: '#f0e0d0', word: 'cream' } }),
    { band: '#a050f0', bandDim: '#6030a0', bandRgb: '160,80,240', preview: '#f0e0d0', previewRgb: '240,224,208', previewWord: 'cream' })
  assert.throws(() => chartColours({ colours: { fill: '#a050f080' }, preview: P }), /six-digit/)
  assert.throws(() => chartColours({ colours: {}, preview: { colour: 'red', word: 'cream' } }), /six-digit/)
  for (const w of ['', 'Cream', "blue's", 'a b c', '<b>', 7]) assert.throws(() => chartColours({ colours: {}, preview: { colour: '#f0e0d0', word: w } }), /plain word|test is not/, `a preview word that must be refused: ${w}`)
  // a preview must stand apart from the band it is drawn over: never the band's own colour
  for (const f of Object.values(CHAIN_FACTS)) { const c = chartColours(f); assert.notEqual(c.preview.toLowerCase(), c.band.toLowerCase(), `${f.name}: the preview is the band's colour`) }
  for (const f of Object.values(CHAIN_FACTS)) assert.doesNotThrow(() => chartColours(f), `${f.name}'s chart colours`)
  {
    const b = srcOf('BandChart.tsx')
    assert.ok(b.includes('const { band: BAND, bandDim: BAND_DIM, bandRgb: BAND_RGB, preview: PREVIEW, previewRgb: PREVIEW_RGB, previewWord: PREVIEW_WORD } = chartColours(FACTS)'))
    assert.ok(b.includes("line(e.hi, PREVIEW, 'preview max', LineStyle.Dashed); line(e.lo, PREVIEW, 'preview min', LineStyle.Dashed)"))
    assert.ok(b.includes("{preview?.length ? ` · ${PREVIEW_WORD}: the deposit form's shape` : ''}"))
    assert.doesNotMatch(b, /#5aa0ff|90,160,255|blue: the deposit/, 'the preview colour or its word is written in the chart again')
    // the candles and the volume bars keep the fixed green and red
    assert.ok(b.includes('upColor: GREEN, downColor: RED, borderVisible: false, wickUpColor: GREEN, wickDownColor: RED,'))
    assert.ok(b.includes("r.close >= r.open ? 'rgba(61,220,132,0.35)' : 'rgba(217,95,95,0.35)'"))
    // bids and asks, and a limit order's sides, too
    assert.ok(b.includes('fill: green ? `rgba(61,220,132,${a})` : `rgba(217,95,95,${a})`'))
    assert.ok(b.includes('sellOfBase ? RED : GREEN'))
    assert.equal(b.split(/\bBAND_RGB\b/).length - 1, 3); assert.equal(b.split('BAND_DIM').length - 1, 4)
    // the now line follows the chain; the out-of-range amber and the replay's keeper mark do not
    assert.ok(b.includes("inAny || positions.length === 0 ? BAND : WARN, 'now'"))
    assert.ok(b.includes('const color = inRange ? BAND_DIM : WARN'))
    assert.ok(b.includes("fill: inRange ? `rgba(${BAND_RGB},0.13)` : 'rgba(224,179,65,0.11)'"))
    assert.ok(b.includes('mark: b.manual == null ? undefined : b.manual ? WARN : GREEN,'))
    assert.equal(b.split(/\bBAND\b/).length - 1, 2, 'BAND: its definition and the now line')
  }
  // a chain that sets an accent and no fill: its buttons take the accent (the style sheet's fallback), and so does its chart
  assert.equal(chartColours({ colours: { accent: '#c080ff' }, preview: { colour: '#5aa0ff', word: 'blue' } }).band, '#c080ff')
  {
    const ib = srcOf('ibex.css')
    assert.ok(ib.includes(':where(.ibex) :is(button, a, select):focus-visible { outline: 2px solid var(--ib-fill, var(--ib-green, #3ddc84)); outline-offset: 2px; }'))
    // the one parent that clips its buttons: the outline is drawn inside there
    assert.match(ib, /\.stakechoice \.seg \{[^}]*overflow: hidden/)
    // every text box of the app has its own border on focus: the six groups, by name
    for (const g of ['.addr:focus', '.tankact input:focus', '.deprow input:focus, .deprow select:focus', '.pbar input:focus', '.simrow input:focus', '.stopedit input:focus'])
      assert.ok(ib.includes(`${g} { outline: none; border-color: var(--ib-green-dim, #1f7a4c); }`), `${g} lost its focus border`)
    // the panic sell editor's price box is wide enough for the longest price the editor fills in
    assert.ok(ib.includes('.stopedit input.price { width: 11em; }'))   // by its class since the percentage box stands before it (2026-12-31)
    // the simulator's boxes: the dark border on focus, and the invalid red still wins (it comes after)
    assert.ok(ib.includes('.simrow input:focus { outline: none; border-color: var(--ib-green-dim, #1f7a4c); }\n.simrow input[aria-invalid="true"] { border-color: var(--ib-red, #e06c6c); }'))
    assert.ok(ib.includes('.stakechoice .seg button:focus-visible { outline-offset: -2px; }'))
  }
  assert.deepEqual(Object.values(COLOUR_VARS), ['--ib-green', '--ib-green-dim', '--ib-fill', '--ib-on-fill', '--ib-band-edge', '--ib-sel-bg', '--ib-dot'])
  // the logo's dot and the badge beside it: a chain may set both, and the chain a visitor lands on sets neither
  assert.equal(coloursCss({ colours: { dot: '#c080ff' } }), '.ibex{--ib-dot:#c080ff}')
  assert.equal(badgeOf(CHAIN_FACTS[4663]), null)
  // every configured chain's badge is checked here, as its colours are: a mistyped one would throw when the bar loads
  for (const f of Object.values(CHAIN_FACTS)) assert.doesNotThrow(() => badgeOf(f), `chain ${f.id}'s badge`)
  assert.deepEqual(badgeOf({ badge: { text: 'Some Chain', colour: '#a050f0', onColour: '#ffffff', extra: 1 } }), { text: 'Some Chain', colour: '#a050f0', onColour: '#ffffff' })
  for (const bad of [{ text: '', colour: '#a050f0', onColour: '#ffffff' }, { text: '<b>x</b>', colour: '#a050f0', onColour: '#ffffff' }, { text: 'x'.repeat(21), colour: '#a050f0', onColour: '#ffffff' },
    { text: 'Chain', colour: 'red', onColour: '#ffffff' }, { text: 'Chain', colour: '#a050f0', onColour: '#fff' }, { text: 'Chain', colour: '#a050f0;x', onColour: '#ffffff' }, { text: 7, colour: '#a050f0', onColour: '#ffffff' }])
    assert.throws(() => badgeOf({ badge: bad }), /short plain name|six-digit hex/, `a badge that must be refused: ${JSON.stringify(bad)}`)
  {
    const ui = srcOf('ui.tsx'), wm = srcOf('Wordmark.tsx'), css = srcOf('ibex.css')
    assert.ok(ui.includes('const BADGE = badgeOf(FACTS)') && ui.includes('if (!BADGE && others.length === 0) return home') && ui.includes('{others.length === 0 && BADGE && <span className="cbadge" style={{ background: BADGE.colour, color: BADGE.onColour }}>{BADGE.text}</span>}'), 'the badge is drawn from something other than the checked entry, or where a chain has none')
    assert.equal(ui.split('cbadge').length - 1, 1, 'the badge is drawn once')
    // the chips beside the logo, drawn only where another chain is shown: this chain's own, with its name from its
    // entry, and each mark a file of this site drawn unchanged at 22px (Robinhood Chain's rules ask for 20 at least)
    assert.ok(ui.includes('{others.length > 0 && <span className="cchip chere"><Mark src={MARK} />{FACTS.name}</span>}') && ui.includes('const MARK = markOf(FACTS)'), "this chain's chip")
    assert.ok(ui.includes('const Mark = ({ src }: { src: string | null }) => (src ? <img className="cmark" src={src} alt="" width={22} height={22} /> : null)'), 'a mark is drawn another way')
    assert.equal(ui.split('<img').length - 1, 1, 'ui.tsx draws one kind of image')
    // the chips took about 200px of the app's bar: its address box starts narrow and grows to its old 380px, so the
    // row does not break at laptop widths (measured one row from 1060px with no wallet connected); phones keep their rule
    assert.ok(css.includes('@media (min-width: 641px) {\n  .anav .addr { flex: 1 1 140px; min-width: 120px; max-width: 380px; }\n}\n'), "the app bar's address box no longer gives way to the chips")
    assert.ok(css.includes('.cchip .cmark { display: block; width: 22px; height: 22px; margin-left: -7px; }') && !/\.cmark[^}]*(border-radius|filter|opacity|transform)/.test(css), "a chain's mark is resized, rounded or tinted")
    for (const f of Object.values(CHAIN_FACTS)) {
      const m = markOf(f)
      if (m !== null) assert.ok(readFileSync(new URL(`./public${m}`, import.meta.url)).length > 0, `chain ${f.id}'s mark is not a file of the site`)
    }
    assert.equal(markOf({ mark: null }), null)
    assert.equal(markOfId(1), null, 'a chain that is not in the table has no mark')
    for (const bad of ['https://x.example/a.svg', '//x.example/a.svg', '/chainmarks/../x.svg', '/chainmarks/a.gif', 'chainmarks/a.svg', '/chainmarks/A.svg', '/chainmarks/a.svg?x', 7, undefined])
      assert.throws(() => markOf({ mark: bad }), /a file under \/chainmarks\//, `a mark that must be refused: ${String(bad)}`)
    assert.ok(ui.includes('<span className="cbadge" style={{ background: BADGE.colour, color: BADGE.onColour }}>{BADGE.text}</span>'), 'the badge shows something other than its name on its ground, in its text colour')
    assert.ok(css.includes('.bword .ldot { fill: var(--ib-dot, #B9F511); }'), "the bar's dot does not fall back to the brand lime")
    // the wordmark of the landing page, the Docs and the Academy keeps its lime dot: only the bar's logo has the class
    assert.equal(wm.split('className="ldot"').length - 1, 1)
    assert.equal(wm.split('fill="#B9F511"').length - 1, 2)
  }
  // the rule is written once, by main.tsx, from the page's own entry, before the first render; nothing else writes a style
  const m = srcOf('main.tsx')
  assert.equal(codeOf(Object.values(text).join('\n')).split('coloursCss(').length - 1, 1, 'coloursCss is called once')
  assert.ok(m.includes("const css = coloursCss(FACTS)\n  if (css) { const el = document.createElement('style'); el.id = 'chain-colours'; el.textContent = css; document.head.appendChild(el) }"))
  assert.ok(m.indexOf('coloursCss(FACTS)') < m.indexOf('createRoot('), 'the colours are set before the page is drawn')
  // however it is spelt: one style element in our whole source, no rule written any other way, and coloursCss under its own name only
  const code = codeOf(Object.values(text).join('\n'))
  assert.equal(code.split("createElement('style')").length - 1, 1, 'one style element is made in our source')
  assert.equal([...code.matchAll(/createElement\(\s*["'`]style["'`]\s*\)/g)].length, 1, 'a style element made under another spelling')
  for (const re of [/<style[\s>/]/, /insertRule|adoptedStyleSheets|CSSStyleSheet|replaceSync/, /setProperty\(/, /cssText/])
    assert.doesNotMatch(code, re, `a style written another way: ${re}`)
  assert.equal(code.split('coloursCss').length - 1, 3, 'coloursCss: its definition, its import in main.tsx, its one call')
  assert.doesNotMatch(code, /coloursCss\s+as\s|\*\s+as\s+\w+\s+from\s+'\.\/chainfacts'/, 'coloursCss under another name')
  // the two older accent names: set in landing.css alone, to today's values, and in no inline style
  {
    const sheets = readdirSync(new URL('./src/', import.meta.url)).filter((n) => /\.css$/.test(n))
    const sets = sheets.flatMap((n) => [...srcOf(n).matchAll(/(--ib-green(?:-dim)?)\s*:\s*([^;}]+)/g)].map((x) => `${n} ${x[1]}: ${x[2].trim()}`))
    assert.deepEqual(sets, ['landing.css --ib-green: #B9F511', 'landing.css --ib-green-dim: #1f7a4c'], 'the accent is set somewhere else, or to another colour: every page would change')
    assert.doesNotMatch(code + readFileSync(new URL('./index.html', import.meta.url), 'utf8'), /['"`]--ib-green(-dim)?['"`]\s*:/, 'an accent set in an inline style')
    assert.equal(srcOf('chainfacts.ts').split("'--ib-green").length - 1, 2, 'the two older names are written once each, in COLOUR_VARS')
    // every mention outside the style sheets, however it is written: the two in COLOUR_VARS and the one read in shapes.tsx
    const outside = Object.entries(text).map(([f, t]) => [f, t.split('ib-green').length - 1]).filter((x) => x[1])
    assert.deepEqual(outside, [['src/chainfacts.ts', 2], ['src/shapes.tsx', 1]], 'the accent is named somewhere new outside the style sheets')
    assert.equal(readFileSync(new URL('./index.html', import.meta.url), 'utf8').split('ib-green').length - 1, 0, 'index.html names the accent')
  }
  const css = readdirSync(new URL('./src/', import.meta.url)).filter((n) => /\.css$/.test(n)).map((n) => srcOf(n)).join('\n')
  const all = css + '\n' + Object.values(text).join('\n') + '\n' + readFileSync(new URL('./index.html', import.meta.url), 'utf8')
  // EVERY mention of a name is counted, and each must be a read with its fallback, written exactly so: an inline style,
  // a name held in a variable, @property, or var( ) with spaces is then a mention that is not such a read, and fails
  const READ = { '--ib-fill': 'var(--ib-fill, var(--ib-green, #3ddc84))', '--ib-on-fill': 'var(--ib-on-fill, #07130d)', '--ib-band-edge': 'var(--ib-band-edge, #00c805)', '--ib-sel-bg': 'var(--ib-sel-bg, #10201766)' }
  const COUNT = { '--ib-fill': 13, '--ib-on-fill': 3, '--ib-band-edge': 2, '--ib-sel-bg': 1 }
  // the one mention that is not a read: its line in COLOUR_VARS (src/chainfacts.ts), held above
  const facts = srcOf('chainfacts.ts')
  for (const v of Object.keys(READ)) {
    assert.equal(facts.split(v.slice(2)).length - 1, 1, `${v} is written once in chainfacts.ts, in COLOUR_VARS`)
    const mentions = all.split(v.slice(2)).length - 1 - 1      // the bare word, however it is written around it; less that one
    assert.equal(all.split(READ[v]).length - 1, COUNT[v], `${v}: reads with today's fallback`)
    assert.equal(mentions, COUNT[v], `${v} is mentioned ${mentions} times, ${COUNT[v]} of them reads with a fallback: something sets it or reads it another way`)
  }
  const ib = srcOf('ibex.css')
  assert.equal(ib.split('var(--ib-fill, var(--ib-green, #3ddc84))').length - 1, 12, 'the twelve fills of the app stylesheet')
  assert.equal(ib.split('var(--ib-on-fill, #07130d)').length - 1, 3)
  assert.doesNotMatch(ib.split('var(--ib-fill, var(--ib-green, #3ddc84))').join('FILL'), /(background|border[a-z-]*|outline|fill|stroke)\s*:[^;{}]*var\(--ib-green,/, 'a fill or an outline that still reads the text colour')
}
// A stop's allowance must be more than the pool's swap fee on up. and Uniswap V3 (the Auditor's LOW of 2026-12-26):
// the rule itself, and that each of the site's three places that set a stop asks it.
{
  const { allowanceUnderFee, underFeeText, feeUnreadText } = await import('./src/stopfee.ts')
  for (const [bps, fee, want] of [[300, 3000, null], [300, 10000, null], [101, 10000, null], [100, 10000, underFeeText(10000)], [50, 10000, underFeeText(10000)],
                                  [30, 3000, underFeeText(3000)], [31, 3000, null], [10, 500, null], [10, 1000, underFeeText(1000)], [10, 100, null], [300, 30000, underFeeText(30000)],
                                  [300, 0, null], [300, null, ''], [300, 'unread', feeUnreadText], [300, NaN, feeUnreadText], [300, -1, feeUnreadText]]) {
    assert.equal(allowanceUnderFee(bps, fee), want, `allowanceUnderFee(${bps}, ${fee})`)
  }
  assert.equal(underFeeText(10000), "The allowance must be more than the pool's swap fee (1%), or the sale could never go through.")
  assert.equal(underFeeText(500), "The allowance must be more than the pool's swap fee (0.05%), or the sale could never go through.")
  // the same line as the agent API's refusal draws (hundredths of a bip against bps)
  const api = (await import('node:fs')).readFileSync(new URL('../agent-api/lib/stop_build.js', import.meta.url), 'utf8')
  assert.ok(api.includes("else if (bps * 100 <= f.fee) add('allowance', false,"), 'the agent API\'s rule is no longer the one this was written from')
  const x = codeOf(text['src/Ibex.tsx'])
  assert.ok(x.includes(": vp.venue !== 'v4' ? (allowanceUnderFee(stopSlipBps, pool.feePips) || null)"), 'the deposit form\'s stop does not ask the rule')
  assert.ok(x.includes(": vp.venue !== 'v4' && pool ? (allowanceUnderFee(STOP_DEFAULT_BPS, pool.feePips) || null)"), 'the deposit form\'s panic sell does not ask the rule')
  assert.ok(x.includes("const feeWhy = vp.venue === 'v4' ? null : allowanceUnderFee(bps, stopFee && stopFee.key === pk(p) ? stopFee.fee : null)")
    && x.includes('const ok = beyond && inRange && feeWhy === null'), 'the card\'s editor saves without asking the rule')
  // every place the site sends a setStop is counted: a new one must ask the rule too (a removal, tick 0, needs none)
  assert.equal((x.match(/functionName: 'setStop'/g) ?? []).length, 4, 'a new place sets a stop: it must ask the rule too')
  // and no other file sends a stop or a shape: the one depositShape carries its stop only when stopOn
  for (const f of files) if (f !== 'src/Ibex.tsx') assert.doesNotMatch(codeOf(text[f]), /functionName: '(setStop|depositShape)'/, `${f} sets a stop or places an order itself`)
  assert.equal((x.match(/functionName: 'depositShape'/g) ?? []).length, 1)
  assert.ok(x.includes('args: (stopOn ? [params, !(vp.gauged && !stake), stopTick, stopSlipBps]'), 'the order carries a stop on another condition than stopOn')
  // a stop that is typed and cannot be set holds the order: the button is off and a press sends nothing
  assert.ok(x.includes("const stopHeld = stopsHere && shape === STRATEGY_LIMIT && sell && stopPrice !== '' && !stopOn\n"))
  // no stop is on before the pool has been read (its fee is not known then), and its note shows only with its boxes
  assert.ok(x.includes("&& !stopWrong && stopTick !== null && !!pool\n"), 'a stop counts as set before the pool has been read')
  assert.ok(x.includes("const stopWhy = stopWrong ?? (pool ? null : 'The pool price has not loaded yet; wait a moment')\n"), 'a held order says nothing while the pool has not been read')
  assert.ok(x.includes('{stopHeld && stopWhy && <div className="wrapnote">{stopWhy}</div>}') && !x.includes('{stopWrong && <div'), 'the stop\'s note shows where its boxes are not')
  assert.ok(x.includes('readsUnfunded || capWrong !== null || stopHeld || !!busy} onClick={submitShape}>'), 'the order button is on while its typed stop cannot be set')
  {
    const sub = x.slice(x.indexOf('const submitShape = () =>'))
    assert.ok(sub.indexOf('if (stopHeld) throw new Error(`The stop is typed but not set.') > 0 && sub.indexOf('if (stopHeld) throw new Error(') < sub.indexOf('await refuseEarly(VAULT2!)'), 'a press with a stop that cannot be set goes on to send')
  }
  // each opening of the card's editor is a read of its own
  assert.ok(x.includes('const key = pk(p), read = ++stopFeeRead.current') && x.includes('if (stopFeeRead.current === read) setStopFee({ key, fee })'), 'a late fee of another opening is taken')
}

// The dollar token is the chain's. Its name is written in an entry (dollarSymbol), in a chain's
// pool list, in the testnet's one pool, in up.'s UP / USDG pair's own name, and in the fixed texts; nowhere else
// in code. The money paths tell it by ADDRESS (hubOf answers 'USD'), and no figure assumes its decimals.
{
  const FIXED = new Set(['src/Docs.tsx', 'src/lessons.ts'])
  for (const f of files) {
    if (FIXED.has(f) || POOL_FILE.test(f)) continue
    let c = codeOf(text[f]).replace(/\bUP_USDG_V2\b|\bupUsdgV2\b/g, '')
    if (f === 'src/net.ts') c = c.replace(/\n  dollarSymbol: 'USDG' as string,/g, '')
    if (f === 'src/vaultdata.ts') {
      const row = /export const VAULT_POOLS: VaultPool\[\] = TESTNET_POOL \? \[[\s\S]*?\n\] : OWN\.pools/.exec(c)
      assert.ok(row, 'the testnet\'s one pool is where it was')
      c = c.replace(row[0], '')
    }
    assert.doesNotMatch(c, /USDG/, `${f} names USDG in code: the dollar token is the entry's`)
  }
  const n = text['src/net.ts'], v = text['src/vaultdata.ts']
  assert.equal((n.match(/\n  dollarToken: /g) ?? []).length, 2, 'each entry has a dollar token')
  assert.equal((n.match(/\n  dollarSymbol: '[A-Za-z]+' as string,\n  dollarDecimals: \d+ as number,/g) ?? []).length, 2, 'with its symbol and its decimals')
  assert.ok(n.includes("  dollarToken: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168' as `0x${string}`,\n  dollarSymbol: 'USDG' as string,\n  dollarDecimals: 6 as number,"), 'Robinhood Chain: USDG, 6 decimals')
  assert.ok(v.includes("a === DOLLAR.toLowerCase() ? 'USD'"), 'the dollar hub is told by its address')
  assert.ok(v.includes("const DOLLAR_UNIT = 10 ** DOLLAR_DECIMALS"))
  // the ETH price and a hub's dollar worth find the WETH / dollar pool by ADDRESS: by symbol a chain whose dollar
  // token has another name got no ETH price and no dollar value, without an error
  for (const fn of ['export async function fetchEthPrice', 'export async function fetchHubUsdAt']) {
    const body = v.slice(v.indexOf(fn), v.indexOf('\n}\n', v.indexOf(fn)))
    assert.ok(body.length > 100 && !/\bsymbol\b/.test(codeOf(body)), `${fn} reads a token's symbol`)
  }
  assert.doesNotMatch(codeOf(text['src/Pools.tsx']), /token[01]\.symbol [!=]== quote/, 'the board\'s "Paired with" compares addresses')
  // no hub figure divides by a fixed million, however it is written: the three left are up.'s own UP / USDG pair
  // (twice) and the observed caps' own unit
  const MILLION = /\b1e6\b|\b1e-6\b|\b1_?000_?000\b(?!_)|10 \*\* -?6\b/g
  assert.equal((codeOf(v).match(MILLION) ?? []).length, 3, 'a new fixed million in vaultdata.ts')
  for (const f of ['src/Ibex.tsx', 'src/Pools.tsx', 'src/ZapOutFlow.tsx', 'src/positions.ts']) assert.equal((codeOf(text[f]).match(MILLION) ?? []).length, 0, `a fixed million in ${f}`)
}

// The Docs and the Video Academy are shipped with the site and are ONE chain's (the entry that says `bundled`). From a
// page of another chain a link to them opens that chain's; every other route stays on the page's chain; and the
// chain that owns them is untouched. (A copy under another chain's prefix showed its vault's address, which has no
// code there, linked to that chain's explorer.)
{
  const own = { routePrefix: '', bundled: true }, other = { routePrefix: '/x', bundled: false }, table = { 1: own, 2: other }
  for (const p of ['/docs', '/docs/contracts', '/docs/terms', '/academy', '/docs?x=1', '/docs#contracts', '/academy?x', '/docs/contracts?x=1#y']) {
    assert.equal(routeIn(table, other, p), `#${p}`, `${p} from another chain's page opens the chain the Docs are of`)
    assert.equal(routeIn(table, own, p), `#${p}`)
    assert.equal(route(p), `#${p}`)
    assert.equal(isShippedPath(p), true)
  }
  for (const p of ['/', '/pools', '/app/0xabc', '/positions', '/list', '/app/docs', '/pools/docs', '/hot']) {
    assert.equal(routeIn(table, other, p), `#/x${p}`, `${p} stays on the page's chain`)
    assert.equal(isShippedPath(p), false)
  }
  // no entry says `bundled` (cannot be: the table's own rule): the link stays where it is and never throws
  assert.equal(routeIn({ 2: other }, other, '/docs'), '#/x/docs')
  const m = text['src/main.tsx'], po = text['src/Pools.tsx'], la = text['src/Landing.tsx']
  assert.ok(m.includes('const elsewhere = !FACTS.bundled && isShippedPath(hash.slice(1))') && m.includes('if (elsewhere) return null')
    && m.includes('if (elsewhere) location.replace(location.pathname + location.search + route(hash.slice(1)))'), 'a typed address of the Docs under another chain is sent on, and nothing of them is drawn')
  assert.ok(m.indexOf('if (elsewhere) return null') < m.indexOf("if (hash.startsWith('#/app'))"), 'before any page is chosen')
  // ONE rule: the pages the router draws as the Docs and the Academy are exactly those isShippedPath names
  assert.deepEqual([...SHIPPED_PAGES], ['/docs', '/academy'])
  for (const p of SHIPPED_PAGES) assert.equal(m.split(`if (hash.startsWith('#${p}'))`).length - 1, 1, `the router chooses ${p} by the same start of the address`)
  assert.equal((m.match(/hash\.startsWith\('#\/(docs|academy)/g) ?? []).length, 2, 'and by nothing else')
  // a link to them from any other page carries SHIPPED_LINK (a new tab on another chain's page; nothing on this one)
  assert.deepEqual(SHIPPED_LINK, {})
  let links = 0
  for (const f of files) {
    if (f === 'src/Docs.tsx' || f === 'src/Academy.tsx') continue
    for (const hit of codeOf(text[f]).matchAll(/route\((['`])\/(docs|academy)[^)]*\)([^\n]{0,24})/g)) {
      assert.ok(hit[3].startsWith('} {...SHIPPED_LINK}>'), `${f}: a link to the Docs or the Academy without SHIPPED_LINK`)
      links++
    }
  }
  assert.equal(links, 10, 'ten such links outside the Docs and the Academy themselves')
  assert.ok(po.includes("{FACTS.bundled\n            ? <a href={route('/docs/contracts')} {...SHIPPED_LINK}>Contracts</a>\n            : <a href={`${FACTS.scan}/address/${NET.vault2}`} target=\"_blank\" rel=\"noreferrer\">Contracts</a>}"), 'the board\'s Contracts link is the page\'s own vault where the Docs are not the chain\'s')
  assert.ok(la.includes('<a href={`${FACTS.scan}/address/${NET.vault2}`}') && !/0x[0-9a-fA-F]{40}/.test(la), 'the landing page names the page\'s own vault, from NET')
}
console.log(`chainfacts: all pass (${files.length} files walked)`)
