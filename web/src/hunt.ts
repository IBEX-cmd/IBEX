// Top fee pools ("Hot pools" on the board; HUNT is the working name): the list the box makes once a day
// (scripts/hunt.py, scripts/hunt_run.py) and the site's own checks on it (docs/design_hunt.md, 3.1 to 3.4).
// Pure, with no imports, so `node hunt.test.mjs` reads it directly (part of `npm run build`).

/** the file's name among the box's published files (deploy/publish_blob.sh, from the scout's daily run); the
 *  page puts its chain's address before it */
export const HUNT_FILE = 'hunt.json'
/** a file older than this is not shown: the page says the list is not available just now (design 3.1) */
export const HUNT_FRESH_S = 36 * 3600
/** the box sends at most 20 rows; a file with more is not believed */
export const HUNT_MAX_ROWS = 20

// ── the symbol rule, ONE rule on the box and the site (design 3.2, point 9) ──────────────────────────
/** letters and digits only, upper-cased: "GLD." and "gld" are GLD (scripts/hunt.py bare) */
export const bareSymbol = (sym: string): string => sym.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
/** bareSymbol, then 0 read as O and 1, l and I as one letter: "lBEX" and "1BEX" are IBEX (hunt.py folded) */
export const foldedSymbol = (sym: string): string => bareSymbol(sym).replace(/0/g, 'O').replace(/1/g, 'I').replace(/L/g, 'I')
/** only A to Z, a to z, 0 to 9, "." and "-", 1 to 16 characters: no look-alike letter from another alphabet */
export const symbolAllowed = (sym: unknown): sym is string => typeof sym === 'string' && /^[A-Za-z0-9.-]{1,16}$/.test(sym)

/** The names a token may not take from another address: every known token's symbol, kept both ways. */
export interface KnownNames { byAddr: Map<string, string>; bare: Set<string>; folded: Set<string> }
/** `known`: lower-case address -> symbol; `extra`: names no token may take at all (the site's "ETH", "USD") */
export function knownNames(known: Iterable<[string, string]>, extra: string[] = []): KnownNames {
  const byAddr = new Map<string, string>()
  for (const [a, s] of known) byAddr.set(a.toLowerCase(), s)
  const names = [...byAddr.values(), ...extra]
  return { byAddr, bare: new Set(names.map(bareSymbol)), folded: new Set(names.map(foldedSymbol)) }
}
/** true when this symbol, from this address, answers to a known token's name (either comparison refuses).
 *  A known token at its own address is never borrowed. */
export function borrowedName(sym: string, addr: string, k: KnownNames): boolean {
  if (k.byAddr.has(addr.toLowerCase())) return false
  return k.bare.has(bareSymbol(sym)) || k.folded.has(foldedSymbol(sym))
}

// ── the prefill link ─────────────────────────────────────────────────────────────────────────────────
/** `#/list/<address>`: the listing page with that pool's address typed in. Like the agent links it only
 *  types: it ticks nothing, the page takes it out of the address bar once read. Phase 1 takes a 20-byte
 *  address only, never a V4 pool id (design 3.3). Null for anything else. */
export function parseListLink(hash: string): string | null {
  const m = /^#\/list\/(0x[0-9a-fA-F]{40})$/.exec(hash)
  return m ? m[1] : null
}

// ── the file ─────────────────────────────────────────────────────────────────────────────────────────
export interface HuntToken { address: string; symbol: string; known: boolean }
export interface HuntRow {
  pool: string; venue: 'up' | 'uni'; fee: number
  tokens: [HuntToken, HuntToken]
  /** dollars a day: the median of the last seven days' figures */
  feesDay: number; goodDays: number; daysMeasured: number
  /** the newest figure is a two-day average (one run was missed) */
  twoDay: boolean
  /** DexScreener's 24-hour volume; null when it was not read */
  volume24h: number | null
  liquidityUsd: number | null
  /** the other token has no price: liquidity is twice the hub side */
  liquidityHubOnly: boolean
  /** the other token has no outside price: it is valued at this pool's own price (the box, from its change of
   *  2026-12-25; never together with liquidityHubOnly) */
  liquidityOwnPrice: boolean
  feesShareOfLiquidity: number | null
  depthUsd: number
}
export type HuntFile =
  | { state: 'ok'; generatedAt: number; rows: HuntRow[] }
  | { state: 'stale'; generatedAt: number }
  | { state: 'bad' }

const isAddr = (x: unknown): x is string => typeof x === 'string' && /^0x[0-9a-fA-F]{40}$/.test(x)
const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)
const finOrNull = (x: unknown): x is number | null => x === null || x === undefined || fin(x)

/** One row as the box wrote it, or null when any field is not what the box writes. */
function readRow(r: unknown): HuntRow | null {
  if (!r || typeof r !== 'object') return null
  const o = r as Record<string, unknown>
  if (!isAddr(o.pool) || (o.venue !== 'up' && o.venue !== 'uni')) return null
  if (!fin(o.fee) || o.fee <= 0 || o.fee > 1_000_000) return null
  if (!Array.isArray(o.tokens) || o.tokens.length !== 2) return null
  const toks: HuntToken[] = []
  for (const t of o.tokens) {
    const x = (t ?? {}) as Record<string, unknown>
    if (!isAddr(x.address) || !symbolAllowed(x.symbol)) return null
    toks.push({ address: x.address, symbol: x.symbol, known: x.known === true })
  }
  if (toks[0].address.toLowerCase() === toks[1].address.toLowerCase()) return null
  if (!fin(o.feesDay) || o.feesDay <= 0 || !fin(o.goodDays) || !fin(o.daysMeasured) || !fin(o.depthUsd)) return null
  if (!finOrNull(o.volume24h) || !finOrNull(o.liquidityUsd) || !finOrNull(o.feesShareOfLiquidity)) return null
  return {
    pool: o.pool, venue: o.venue, fee: o.fee, tokens: [toks[0], toks[1]],
    feesDay: o.feesDay, goodDays: o.goodDays, daysMeasured: o.daysMeasured, twoDay: o.twoDay === true,
    volume24h: (o.volume24h as number | null | undefined) ?? null, liquidityUsd: (o.liquidityUsd as number | null | undefined) ?? null,
    liquidityHubOnly: o.liquidityHubOnly === true,
    liquidityOwnPrice: o.liquidityOwnPrice === true && o.liquidityHubOnly !== true,
    feesShareOfLiquidity: (o.feesShareOfLiquidity as number | null | undefined) ?? null, depthUsd: o.depthUsd,
  }
}

/** The box's file as the page will show it. `now` in unix seconds. A malformed file, or one with a malformed
 *  row, is 'bad' as a whole: the page never shows part of a file it does not understand. */
/** `chain`: the page's chain. A file that names another chain is not this page's list (the box writes its chain
 *  into every file since 2026-12-21); one that names none is read, as the other published files are. */
export function readHuntFile(d: unknown, now: number, chain?: number): HuntFile {
  if (!d || typeof d !== 'object') return { state: 'bad' }
  const o = d as Record<string, unknown>
  if (chain != null && o.chain != null && o.chain !== chain) return { state: 'bad' }
  if (!fin(o.generatedAt) || !Array.isArray(o.pools) || o.pools.length > HUNT_MAX_ROWS) return { state: 'bad' }
  // a file from the future (a wrong clock) is not believed either
  if (o.generatedAt > now + 600) return { state: 'bad' }
  if (now - o.generatedAt > HUNT_FRESH_S) return { state: 'stale', generatedAt: o.generatedAt }
  const rows: HuntRow[] = []
  const seen = new Set<string>()
  for (const r of o.pools) {
    const row = readRow(r)
    if (!row || seen.has(row.pool.toLowerCase())) return { state: 'bad' }
    seen.add(row.pool.toLowerCase())
    rows.push(row)
  }
  return { state: 'ok', generatedAt: o.generatedAt, rows }
}

/** Fees a day as a share of the pool's liquidity, as the page shows it: none where the liquidity is only twice
 *  the side IBEX can price (`liquidityHubOnly`). That estimate was eight times too small for a pool holding
 *  mostly its other token (Verify at 69dfc25: USDG / NET, 58k shown for about 468k), and a share worked out
 *  from it is as wrong the other way. */
export const shareShown = (r: HuntRow): number | null => (r.liquidityHubOnly ? null : r.feesShareOfLiquidity)

/** The site's own checks before a row is shown (design 3.3): a pool on the site's list or in its own live read
 *  of community pools (`listed`: lower-case pool addresses, active or removed) is not shown, whatever the file
 *  says; nor is a row with a token whose name is borrowed by the site's own list. */
export function showable(rows: HuntRow[], listed: Set<string>, k: KnownNames): HuntRow[] {
  return rows.filter((r) => !listed.has(r.pool.toLowerCase())
    && !r.tokens.some((t) => borrowedName(t.symbol, t.address, k)))
}

/** How a token is named in a row: a token the site knows by its address shows the site's symbol; any other
 *  shows the name it gives itself, marked as its own (`own`). */
export function rowName(t: HuntToken, k: KnownNames): { symbol: string; own: boolean } {
  const s = k.byAddr.get(t.address.toLowerCase())
  return s ? { symbol: s, own: false } : { symbol: t.symbol, own: true }
}
