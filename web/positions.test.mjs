// The "My positions" page's arithmetic, staleness rule and CSV writer (src/positions.ts), against
// docs/design_my_positions.md sections 4 and 5b. Run: `node positions.test.mjs`. Part of `npm run build`.
import assert from 'node:assert/strict'
if (!process.features?.typescript) { console.log('positions: SKIPPED, this Node does not read .ts files'); process.exit(0) }
const { isStale, openResult, csvCell, toCsv, isoDay, CSV_COLUMNS } = await import('./src/positions.ts')

let checks = 0
const ok = (cond, what) => { checks++; assert.ok(cond, what) }
const eq = (got, want, what) => { checks++; assert.deepEqual(got, want, what) }

// ---- staleness (design 5b)
const f = { id: 4, owner: '0xaa', poolId: '0x11', asOf: 100, deposits: 1, ranges: ['361850', '361900'],
  counters: { rewards: 218n, fees0: 0n, fees1: 0n, rebalances: 42 }, gasWei: 1000n,
  usd: { deposited: 317.69, paidOut: 45.48, gas: 2.97, reads: 0 }, why: null }
const now = { parts: 1, gasWei: 1000n, tokenIds: [361900n], rewards: 218n, fees0: 0n, fees1: 0n, rebalances: 42 }
ok(!isStale(f, now), 'nothing changed: current')
ok(isStale(f, { ...now, parts: 2 }), 'an add-funds since: stale')
ok(isStale(f, { ...now, tokenIds: [361999n] }), 'a range minted since: stale')
ok(isStale(f, { ...now, rewards: 219n }), 'a claim since: stale')
ok(isStale(f, { ...now, fees1: 5n }), 'a harvest since: stale')
ok(isStale(f, { ...now, rebalances: 43 }), 'a rebalance since: stale')
ok(isStale(f, { ...now, gasWei: 1001n }), 'a keeper charge since: stale')
ok(isStale(f, { ...now, parts: null }), 'the trace not read: stale (counting)')
ok(isStale(f, { ...now, gasWei: null }), 'the trace has no gas figure: stale (counting)')
ok(isStale({ ...f, gasWei: null }, now), 'the box gave no gas figure: stale')

// ---- the open result: value now + paid out + UP pending - put in - gas - reads
eq(Math.round(openResult(300, 1.5, f.usd) * 100) / 100, Math.round((300 + 45.48 + 1.5 - 317.69 - 2.97 - 0) * 100) / 100, 'open result')

// ---- CSV (design 4)
eq(csvCell(null), '""', 'missing: empty quoted cell')
eq(csvCell(-2.094), '"-2.09"', 'a negative number stays a number, two decimals, no prefix')
eq(csvCell(Number.NaN), '""', 'a non-finite number is empty')
eq(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`, 'a formula-leading label gets an apostrophe; quotes doubled')
for (const c of ['+1', '-1', '@SUM', '\tx', '\rx']) ok(csvCell(c).startsWith(`"'`), `text starting with ${JSON.stringify(c[0])} is prefixed`)
eq(csvCell('a\nb'), '"a\nb"', 'a line break stays inside the quotes')
eq(csvCell('WETH / PONS'), '"WETH / PONS"', 'plain text unchanged')
eq(isoDay(1796315987), '2026-12-03', 'a day in UTC')
eq(isoDay(null), null, 'no day')
const row = Object.fromEntries(CSV_COLUMNS.map((c) => [c, null]))
const csv = toCsv([{ ...row, status: 'closed', position: '#38', pool: 'SPY / USDG', result_usd: -0.41 }])
const lines = csv.split('\r\n')
eq(lines.length, 3, 'header, one row, trailing line end')
eq(lines[0].split(',').length, CSV_COLUMNS.length, 'every column in the header')
ok(lines[1].startsWith('"closed","#38","SPY / USDG"') && lines[1].includes('"-0.41"'), 'the row in column order')

console.log(`positions: ${checks} checks passed`)
