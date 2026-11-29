// The site's simulator engine (src/sim.ts) against the Python engine it is a port of
// (up_keeper/report.py simulate, policy "park"). testdata/sim_fixture.json holds recorded
// history for three pools in the published shape and what Python returned for each case
// (tests/gen_sim_fixture.py). Run: `node sim.test.mjs` (Node 23.6+ reads the .ts directly).
//
// Python worked on the samples' exact integers and rounded its results; the rows carry 7
// significant digits. So every figure is compared within a small tolerance, and the counted
// ones (rebalances, exits, capped intervals) must match exactly.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
// part of `npm run build` since 2026-11-29, so a change to sim.ts that leaves the Python answers fails the
// build. A Node that cannot read .ts (before 22.18) skips it and says so, rather than failing a build.
if (!process.features?.typescript) { console.log('sim: SKIPPED, this Node does not read .ts files'); process.exit(0) }
const { simulate, centeredRange, snuggleRange } = await import('./src/sim.ts')

const fx = JSON.parse(readFileSync(new URL('./testdata/sim_fixture.json', import.meta.url), 'utf8'))
let checks = 0
const close = (got, want, abs, what) => {
  checks++
  assert.ok(Math.abs(got - want) <= abs, `${what}: got ${got}, Python ${want} (allowed ±${abs})`)
}

// ---- the tick helpers, against up_keeper/tickmath.py's documented cases
assert.deepEqual(centeredRange(-290759, 60, 60), [-290760, -290700])          // 1 spacing: the one that holds the price
assert.deepEqual(centeredRange(-290759, 60, 180), [-290820, -290640])         // 3 spacings: one below, the rest above
assert.deepEqual(centeredRange(-290759, 60, 360), [-290880, -290520])         // 6 spacings: (6-1)//2 = 2 below
assert.deepEqual(centeredRange(100, 200, 50), [0, 200])                       // a width under one spacing is one spacing
assert.deepEqual(snuggleRange(-1000, 200, 600, -800), [-800, -200])           // fell below the band: band above the price
assert.deepEqual(snuggleRange(-1001, 200, 600, -800), [-1000, -400])          // off-grid below: next spacing up
assert.deepEqual(snuggleRange(450, 200, 600, -800), [-200, 400])              // rose above: band below the price
assert.deepEqual(snuggleRange(400, 200, 600, -800), [-400, 200])              // on-grid above: one spacing further down
checks += 8

let cases = 0, moved = 0
for (const pool of fx.pools) {
  const name = `${pool.meta.sym0}/${pool.meta.sym1}${pool.meta.gauged ? ' (gauged)' : ''}`
  for (const c of pool.cases) {
    const what = `${name} width ${c.widthSpacings} size ${c.sizeUsd} delay ${c.delayS} from ${c.startTs}`
    const r = simulate(pool, { widthSpacings: c.widthSpacings, sizeUsd: c.sizeUsd, delayS: c.delayS, startTs: c.startTs })
    const e = c.expect
    assert.ok(r && e, `${what}: no result`)
    cases++
    const days = r.days
    close(days, e.days, 0.0006, `${what} days`)
    close(r.inRangePct, e.in_range_pct, 0.06, `${what} in range %`)
    // counted, so exact: Python reports them per day, rounded to one decimal
    close(r.rebalances / days, e.rebal_per_day, 0.051, `${what} rebalances/day`)
    close(r.exits / days, e.exits_per_day, 0.051, `${what} exits/day`)
    assert.equal(r.feeCappedIntervals, e.fee_capped_intervals, `${what} capped intervals`); checks++
    assert.equal(r.feesIfUnstakedMeasurable, e.fees_if_unstaked_measurable, `${what} fees measurable`); checks++
    // dollars per day, rounded to the cent by Python; relative slack for the rows' 7 digits
    const usd = (got, want, label) => close(got / days, want, 0.0051 + Math.abs(want) * 2e-5, `${what} ${label}`)
    usd(pool.meta.gauged ? r.emissionsUsd : 0, pool.meta.gauged ? e.emis_usd_day : 0, 'emissions $/day')
    if (!pool.meta.gauged) usd(r.emissionsUsd, e.emis_usd_day, 'emissions $/day (no gauge)')
    usd(r.feesUsd, e.fees_usd_day, 'fees $/day')
    usd(r.feesIfUnstakedUsd, e.fees_if_unstaked_usd_day, 'fees if unstaked $/day')
    usd(r.finalUsd - r.hodlUsd, e.il_usd_day, 'result against holding $/day')
    close(100 * r.netUsd / days / c.sizeUsd, e.net_pct_day, 0.00051 + Math.abs(e.net_pct_day) * 2e-5, `${what} net %/day`)
    close(r.bookSharePct, e.book_share_pct, 0.051, `${what} book share %`)
    // the bands: the first is the centred one, each later one is a move
    assert.equal(r.bands.length - 1, r.rebalances, `${what} one band per move`); checks++
    if (r.rebalances) moved++
  }
}
assert.ok(cases >= 24 && moved >= 15, `fixture too thin: ${cases} cases, ${moved} with a move`)

// ---- what the Python engine has no switch for, checked on its own terms
const g = fx.pools.find((p) => p.meta.gauged), u = fx.pools.find((p) => !p.meta.gauged)
const base = { widthSpacings: 7, sizeUsd: 1000, delayS: 900 }
const st = simulate(g, base), un = simulate(g, { ...base, staked: false })
assert.ok(st.emissionsUsd > 0 && st.feesUsd === 0, 'staked on a gauged pool: emissions, no swap fees')
assert.ok(un.emissionsUsd === 0 && un.feesUsd === st.feesIfUnstakedUsd, 'unstaked on a gauged pool: the swap fees instead')
assert.ok(Math.abs((un.netUsd - st.netUsd) - (un.feesUsd - st.emissionsUsd)) < 1e-9, 'the two differ by income only')
assert.deepEqual(simulate(u, { ...base, staked: false }), simulate(u, base), 'no gauge: the choice changes nothing')
// the keeper's cap: lifting it can only add moves
const capped = simulate(g, { ...base, widthSpacings: 1, delayS: 0 }), free = simulate(g, { ...base, widthSpacings: 1, delayS: 0, maxRebDay: null })
assert.ok(free.rebalances > capped.rebalances, 'without the daily cap a one-spacing band moves more')
// a window: only the samples inside it are used
const rows = g.rows, a = rows[250][0], b = rows[500][0]   // clear of the fixture's outage
const win = simulate(g, { ...base, startTs: a, endTs: b })
// (a gap over 5 minutes counts as 5, so the days replayed can fall a little short of the calendar span)
assert.ok(win.fromTs === a && win.toTs === b && win.days <= (b - a) / 86400 + 1e-9 && win.days > (b - a) / 86400 - 0.01, 'start and end dates bound the replay')
// too little to replay, or nothing to price the deposit with
assert.equal(simulate(g, { ...base, startTs: rows[rows.length - 1][0] }), null)
assert.equal(simulate({ ...g, rows: rows.map((r) => r.map((v, i) => (i === 8 || i === 9 ? 0 : v))) }, base), null)
checks += 8

// ---- two rules the recorded days never exercise (no fee reading hit the ceiling, no gauge
//      period ended), on a three-sample history small enough to work out by hand
const tiny = (gauged, rows) => ({ v: 1, pool: '0x0', generated: 0, step: 300, cols: fx.pools[0].cols,
  meta: { token0: 'a', token1: 'b', sym0: 'A', sym1: 'B', dec0: 18, dec1: 18, tickSpacing: 10, gauged, fee: 3000 }, rows })
// ts, tick, L, sL, rRate, pFin, f0, f1, usd0, usd1, up
const feeRows = [[0, 0, 1e18, null, null, null, null, null, 1, 1, 0], [300, 0, 1e18, null, null, null, 1e6, 0, 1, 1, 0], [600, 0, 1e18, null, null, null, 0, 0, 1, 1, 0]]
const cappedRun = simulate(tiny(false, feeRows), { widthSpacings: 3, sizeUsd: 1000, delayS: 0 })
// the first interval reads a fee worth far more than the deposit: it is cut to 1% of the deposit, and counted
assert.ok(Math.abs(cappedRun.feesUsd - 10) < 1e-9 && cappedRun.feeCappedIntervals === 1, `the fee ceiling: got ${cappedRun.feesUsd}, ${cappedRun.feeCappedIntervals} capped`)
const emRows = (pFin) => [[0, 0, 1e18, 1e30, 1e18, pFin, null, null, 1, 1, 1], [300, 0, 1e18, 1e30, 1e18, pFin, 0, 0, 1, 1, 1], [600, 0, 1e18, 1e30, 1e18, pFin, 0, 0, 1, 1, 1]]
const run = (pFin) => simulate(tiny(true, emRows(pFin)), { widthSpacings: 3, sizeUsd: 1000, delayS: 0 }).emissionsUsd
// a reward period that ends 150 s into the second interval pays for 450 of the 600 seconds
assert.ok(run(null) > 0 && Math.abs(run(450) / run(null) - 0.75) < 1e-12, `emissions stop at the period's end: ${run(450) / run(null)}`)
assert.ok(run(0) === 0 && Math.abs(run(10_000) - run(null)) < 1e-12, 'a period already over pays nothing; one that outlasts the window pays in full')
checks += 3

// ---- three more the recorded days cannot tell apart (Checker, 2026-11-29)
const opts = { widthSpacings: 3, sizeUsd: 1000, delayS: 0 }   // the band is [-10, 20): ticks 0, 5 and 8 are inside it
// (a) "fees if unstaked" is a floor, and flagged, when most tick-moving in-range intervals had the whole book staked
const stakedRows = (sL, ticks) => ticks.map((t, i) => [i * 300, t, 1e18, sL, 1e18, null, i ? 0 : null, i ? 0 : null, 1, 1, 1])
assert.equal(simulate(tiny(true, stakedRows(1e18, [0, 5, 8])), opts).feesIfUnstakedMeasurable, false, 'whole book staked while the price moved: not measurable')
assert.equal(simulate(tiny(true, stakedRows(5e17, [0, 5, 8])), opts).feesIfUnstakedMeasurable, true, 'half the book staked: measurable')
assert.equal(simulate(tiny(true, stakedRows(1e18, [0, 0, 0])), opts).feesIfUnstakedMeasurable, true, 'whole book staked but the price never moved: nothing to judge by')
// exactly half the moving intervals fully staked is still measurable (more than half is the rule)
const halfRows = stakedRows(1e18, [0, 5, 8]); halfRows[1][3] = 5e17
assert.equal(simulate(tiny(true, halfRows), opts).feesIfUnstakedMeasurable, true, 'one of two moving intervals fully staked: measurable')
// (b) each token's fee is read on its own: a missing step on one side leaves the other side's fee in
const sideRows = (f0, f1) => [[0, 0, 1e18, null, null, null, null, null, 2, 3, 0], [300, 0, 1e18, null, null, null, f0, f1, 2, 3, 0], [600, 0, 1e18, null, null, null, 0, 0, 2, 3, 0]]
const fee = (f0, f1) => simulate(tiny(false, sideRows(f0, f1)), opts).feesUsd
const only0 = fee(1e-3, null), only1 = fee(null, 2e-3), both = fee(1e-3, 2e-3)
assert.ok(only0 > 0 && only1 > 0 && Math.abs(both - (only0 + only1)) < 1e-12 * both, `fee sides add up: ${only0} + ${only1} vs ${both}`)
assert.ok(Math.abs(only1 / only0 - (2e-3 * 3) / (1e-3 * 2)) < 1e-9, 'each side is priced with its own token')
// (c) an interval is paid at the reward rate of the sample that OPENS it
const rateRows = (rates) => rates.map((rr, i) => [i * 300, 0, 1e18, 1e30, rr, null, i ? 0 : null, i ? 0 : null, 1, 1, 1])
const em = (rates) => simulate(tiny(true, rateRows(rates)), opts).emissionsUsd
assert.ok(Math.abs(em([1e18, 3e18, 9e18]) / em([1e18, 1e18, 1e18]) - 2) < 1e-12, `reward rate of the earlier sample: ${em([1e18, 3e18, 9e18]) / em([1e18, 1e18, 1e18])}`)
checks += 7
// the fixture must keep a pool whose second token has no dollar price of its own (it is priced
// off the first through the pool's own tick): Uniswap-only tokens depend on that path
assert.ok(fx.pools.some((p) => p.rows.every((r) => !r[9]) && p.rows.every((r) => r[8] > 0)), 'fixture lost its unpriced-token1 pool')
checks++

console.log(`sim: ${cases} Python cases, ${checks} checks passed`)
