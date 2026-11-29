// Token logos for the pool table. Run from web/:  node scripts/token_icons.mjs
//
// Reads every pool address in src/vaultdata.ts, asks DexScreener which tokens those pools
// trade and whether it has a logo for them, downloads each MISSING logo at icon size into
// public/tokens/<lowercase token address>.<ext>, and rewrites src/tokenicons.json (address →
// path) from the files that are there. A token DexScreener has no logo for is looked up on
// GeckoTerminal (slowly: its free API allows about 30 calls a minute) and shrunk with macOS
// `sips`. Re-run it after listing a pool. A token neither source knows keeps its letter until a
// file is dropped into public/tokens/ by hand under the same name; the next run picks it up.
import { readFileSync, writeFileSync, readdirSync, mkdirSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

const DIR = 'public/tokens'
const SIZE = 64
const MAX_BYTES = 200_000
// what the file must start with, by extension: only raster images are accepted
const MAGIC = { png: [0x89, 0x50, 0x4e, 0x47], jpg: [0xff, 0xd8, 0xff], webp: [0x52, 0x49, 0x46, 0x46] }
const kind = (b) => Object.keys(MAGIC).find((k) => MAGIC[k].every((v, i) => b[i] === v))

mkdirSync(DIR, { recursive: true })
const have = () => Object.fromEntries(readdirSync(DIR)
  .filter((f) => /^0x[0-9a-f]{40}\.(png|jpg|webp)$/.test(f)).map((f) => [f.slice(0, 42), `/tokens/${f}`]))

const pools = [...new Set([...readFileSync('src/vaultdata.ts', 'utf8').matchAll(/pool: '(0x[0-9a-fA-F]{40})'/g)].map((m) => m[1]))]
const tokens = new Map()   // lowercase address → { symbol, image }
for (let i = 0; i < pools.length; i += 30) {
  const r = await fetch(`https://api.dexscreener.com/latest/dex/pairs/robinhood/${pools.slice(i, i + 30).join(',')}`,
    { headers: { accept: 'application/json', 'user-agent': 'token-icons/1.0' } })
  if (!r.ok) throw new Error(`DexScreener answered ${r.status}`)
  for (const p of (await r.json()).pairs ?? []) {
    for (const t of [p.baseToken, p.quoteToken]) {
      const a = t.address.toLowerCase()
      if (!tokens.has(a)) tokens.set(a, { symbol: t.symbol, image: null })
    }
    // the pair's logo is its base token's
    if (p.info?.imageUrl) tokens.get(p.baseToken.address.toLowerCase()).image = p.info.imageUrl
  }
}

const before = have()
let got = 0
const failed = []
for (const [addr, t] of tokens) {
  if (before[addr] || !t.image) continue
  try {
    const u = new URL(t.image)
    if (u.protocol !== 'https:' || u.hostname !== 'cdn.dexscreener.com') throw new Error(`unexpected host ${u.hostname}`)
    u.searchParams.set('width', String(SIZE)); u.searchParams.set('height', String(SIZE)); u.searchParams.set('format', 'png')
    const r = await fetch(u, { headers: { accept: 'image/png,image/jpeg,image/webp', 'user-agent': 'token-icons/1.0' } })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const b = Buffer.from(await r.arrayBuffer())
    const k = kind(b)
    if (!k) throw new Error('not a PNG, JPEG or WebP')
    if (b.length > MAX_BYTES) throw new Error(`${b.length} bytes, over the ${MAX_BYTES} limit`)
    writeFileSync(`${DIR}/${addr}.${k}`, b)
    got++
  } catch (e) { failed.push(`${t.symbol}: ${e.message}`) }
}

// second source, for what DexScreener had no logo for
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
for (const [addr, t] of tokens) {
  if (have()[addr] || t.image) continue
  try {
    let image
    for (let i = 0; i < 3 && image === undefined; i++) {
      await sleep(i ? 20_000 : 4_000)
      const r = await fetch(`https://api.geckoterminal.com/api/v2/networks/robinhood/tokens/${addr}`, { headers: { accept: 'application/json' } })
      if (r.status === 404) image = null
      else if (r.ok) image = (await r.json()).data?.attributes?.image_url ?? null
    }
    if (!image) continue
    const u = new URL(image)
    if (u.protocol !== 'https:' || u.hostname !== 'coin-images.coingecko.com') throw new Error(`unexpected host ${u.hostname}`)
    const r = await fetch(u, { headers: { accept: 'image/png,image/jpeg,image/webp' } })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const b = Buffer.from(await r.arrayBuffer())
    if (!kind(b)) throw new Error('not a PNG, JPEG or WebP')
    if (b.length > 2_000_000) throw new Error(`${b.length} bytes`)
    const tmp = `${DIR}/.${addr}.tmp`
    writeFileSync(tmp, b)
    try { execFileSync('sips', ['-s', 'format', 'png', '-Z', String(SIZE), tmp, '--out', `${DIR}/${addr}.png`], { stdio: 'ignore' }) }
    finally { rmSync(tmp, { force: true }) }
    got++
  } catch (e) { failed.push(`${t.symbol}: ${e.message}`) }
}

const now = have()
writeFileSync('src/tokenicons.json', JSON.stringify(Object.fromEntries(Object.entries(now).sort()), null, 1) + '\n')
const missing = [...tokens].filter(([a]) => !now[a]).map(([, t]) => t.symbol).sort()
console.log(`${pools.length} pools, ${tokens.size} tokens: ${got} downloaded, ${Object.keys(now).length} icons in the manifest`)
if (missing.length) console.log(`no icon (drop a file into ${DIR}/ as <lowercase address>.png): ${missing.join(', ')}`)
if (failed.length) { console.log(`failed:\n  ${failed.join('\n  ')}`); process.exit(1) }
