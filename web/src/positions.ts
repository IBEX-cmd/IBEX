// The "My positions" page's arithmetic, staleness rule and CSV writer (docs/design_my_positions.md).
// No imports: `node positions.test.mjs` reads this file directly (part of `npm run build`).

/** What the box published for one OPEN position, as of block `asOf` (design 5b). */
export interface OpenFigures {
  id: number; owner: string; poolId: string; asOf: number
  /** deposit transactions it has had (the opening one and every add-funds) */
  deposits: number
  /** every range token id it has had, as decimal strings */
  ranges: string[]
  /** the vault's own counters, read at `asOf` */
  counters: { rewards: bigint; fees0: bigint; fees1: bigint; rebalances: number }
  /** keeper gas charged so far, wei; null when the box gave no figure */
  gasWei: bigint | null
  /** all four present, or none */
  usd: { deposited: number; paidOut: number; gas: number; reads: number } | null
  /** the box's reason when usd is null */
  why: string | null
}

/** What the site reads about the same position now. A piece it could not read is null. */
export interface OpenNow {
  /** the deposit trace's parts (opening deposit + each add-funds); null while unread */
  parts: number | null
  /** keeper gas charged so far, from the trace; null while unread */
  gasWei: bigint | null
  /** the token ids of its ranges now */
  tokenIds: bigint[]
  rewards: bigint; fees0: bigint; fees1: bigint; rebalances: number
}

/** The box's row no longer describes the position (design 5b): something was deposited, minted, paid out or
 *  charged after `asOf`, or the site could not read what it compares. The row then says "counting…". */
export function isStale(f: OpenFigures, now: OpenNow): boolean {
  if (now.parts == null || now.gasWei == null || f.gasWei == null) return true
  if (now.parts !== f.deposits) return true
  const known = new Set(f.ranges)
  if (now.tokenIds.some((t) => !known.has(t.toString()))) return true
  if (now.rewards !== f.counters.rewards || now.fees0 !== f.counters.fees0 || now.fees1 !== f.counters.fees1) return true
  if (now.rebalances !== f.counters.rebalances) return true
  return now.gasWei !== f.gasWei
}

/** An open position's result in dollars: what it is worth now and has paid out, plus its UP still pending,
 *  against what went in, the keeper gas and the price reads (design 5b). */
export function openResult(valueNow: number, upPending: number, u: NonNullable<OpenFigures['usd']>): number {
  return valueNow + u.paidOut + upPending - u.deposited - u.gas - u.reads
}

/** A day in UTC, YYYY-MM-DD; null when unknown. */
export function isoDay(ts: number | null): string | null {
  return ts == null || !Number.isFinite(ts) ? null : new Date(ts * 1000).toISOString().slice(0, 10)
}

export type Cell = string | number | null

/** One CSV cell (RFC 4180): always quoted, an embedded quote doubled, a line break kept inside the quotes.
 *  A number is written with two decimals. A TEXT cell that a spreadsheet would run as a formula (a leading
 *  =, +, -, @, tab or carriage return) gets a leading apostrophe: a pool's label is a token's own symbol,
 *  anybody's text since public listing (design section 4). */
export function csvCell(v: Cell): string {
  if (v == null) return '""'
  if (typeof v === 'number') return Number.isFinite(v) ? `"${v.toFixed(2)}"` : '""'
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v
  return `"${s.replace(/"/g, '""')}"`
}

export const CSV_COLUMNS = ['status', 'position', 'pool', 'venue', 'opened_utc', 'closed_utc', 'how', 'put_in_usd',
  'value_now_usd', 'paid_out_usd', 'up_pending_usd', 'keeper_gas_usd', 'price_reads_usd', 'result_usd', 'note'] as const
export type CsvRow = Record<(typeof CSV_COLUMNS)[number], Cell>

export function toCsv(rows: CsvRow[]): string {
  const lines = [CSV_COLUMNS.map((c) => csvCell(c)).join(',')]
  for (const r of rows) lines.push(CSV_COLUMNS.map((c) => csvCell(r[c])).join(','))
  return lines.join('\r\n') + '\r\n'
}
