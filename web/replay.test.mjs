// Position replay's pure rules (src/replay.ts) against docs/design_position_replay.md section 6.
// Run: `node replay.test.mjs`. Part of `npm run build`.
import assert from 'node:assert/strict'
if (!process.features?.typescript) { console.log('replay: SKIPPED, this Node does not read .ts files'); process.exit(0) }
const { replayBands, replayTf, bandAt, STILL_INDEXING } = await import('./src/replay.ts')

let checks = 0
const ok = (cond, what) => { checks++; assert.ok(cond, what) }
const eq = (got, want, what) => { checks++; assert.deepEqual(got, want, what) }

const created = { block: 100, logIndex: 3, lower: -10, upper: 10 }
const rc = (block, logIndex, n, lower, manual = false) => ({ block, logIndex, n, lower, upper: lower + 20, manual })
const times = new Map([[100, 1000], [200, 2000], [300, 3000]])

// an open position, never re-cut: one band to now
let r = replayBands(created, [], 0, 5000, times)
eq(r, { ok: true, bands: [{ from: 1000, to: 5000, lower: -10, upper: 10, manual: null }] }, 'no re-cut: one band to now')

// ordering: rows given out of order come back by (block, logIndex)
r = replayBands(created, [rc(300, 1, 2, 40, true), rc(200, 0, 1, 20)], 2, 4000, times)
ok(r.ok, 'two re-cuts: drawn')
eq(r.bands.map((b) => [b.from, b.to, b.lower, b.manual]), [[1000, 2000, -10, null], [2000, 3000, 20, false], [3000, 4000, 40, true]],
  'bands in order, each to the next re-cut, the last to the end, owner re-cut marked')

// a closed position: the last band ends at the close time given
r = replayBands(created, [rc(200, 0, 1, 20)], 1, 2500, times)
eq(r.bands.at(-1).to, 2500, 'closed: last band ends at the close')

// two re-cuts in one block: ordered by logIndex
r = replayBands(created, [rc(200, 9, 2, 60), rc(200, 4, 1, 50)], 2, 2600, times)
eq(r.bands.map((b) => b.lower), [-10, 50, 60], 'same block: by logIndex')
eq(r.bands[1].from, r.bands[1].to, 'same block: the first of the pair holds for no time')

// refusals
eq(replayBands(created, [rc(200, 0, 1, 20)], 2, 4000, times), { ok: false, why: STILL_INDEXING }, 'count short of the position: refused')
eq(replayBands(created, [rc(200, 0, 1, 20), rc(300, 0, 3, 30)], 2, 4000, times), { ok: false, why: STILL_INDEXING }, 'gap in totalRebalances: refused')
eq(replayBands(created, [rc(200, 0, 1, 20), rc(300, 0, 1, 30)], 2, 4000, times), { ok: false, why: STILL_INDEXING }, 'repeat in totalRebalances: refused')
eq(replayBands(null, [], 0, 4000, times), { ok: false, why: STILL_INDEXING }, 'no creation row: refused')
ok(!replayBands(created, [rc(250, 0, 1, 20)], 1, 4000, times).ok, 'a missing block time: refused')
ok(!replayBands(created, [rc(90, 0, 1, 20)], 1, 4000, times).ok, 'a re-cut before the creation: refused')
ok(!replayBands(created, [rc(300, 0, 1, 20)], 1, 2500, times).ok, 'an end before the last re-cut: refused')
// owner 0 with no closed row is refused by the caller before this: a closed position never re-cut reads
// totalRebalances 0, which this function alone cannot tell from an open one (design section 5)

// timeframe from the time since opening
const now = 10_000_000
eq(replayTf(now - 3600, now), '5m', 'opened an hour ago: 5m')
eq(replayTf(now - 3 * 86400, now), '1h', 'opened three days ago: 1h')
eq(replayTf(now - 60 * 86400, now), '1d', 'opened sixty days ago: 1d')
eq(replayTf(now - 200 * 86400, now), null, 'opened past 1d reach: refused')

// the band holding at a time
const bands = [{ from: 10 }, { from: 20 }, { from: 30 }]
eq([bandAt(bands, 5), bandAt(bands, 10), bandAt(bands, 25), bandAt(bands, 99)], [-1, 0, 1, 2], 'band at a time')

console.log(`replay: ${checks} checks passed`)
