// lib/ticks.js against the constants Uniswap V3's TickMath publishes and against its own identities. No network.
import { sqrtRatioAtTick, amountsFor, centredBand, taken, averageTick, MIN_TICK, MAX_TICK } from './lib/ticks.js'
let n = 0, fails = 0
const check = (name, ok, detail = '') => { n++; if (!ok) { fails++; console.log(`FAIL  ${name} ${detail}`) } }
const throws = (name, f) => { try { f(); check(name, false, '(no error)') } catch { check(name, true) } }
const Q96 = 1n << 96n
check('tick 0 is 2^96', sqrtRatioAtTick(0) === Q96)
check('MIN_TICK is TickMath.MIN_SQRT_RATIO', sqrtRatioAtTick(MIN_TICK) === 4295128739n)
check('MAX_TICK is TickMath.MAX_SQRT_RATIO', sqrtRatioAtTick(MAX_TICK) === 1461446703485210103287273052203988822378723970342n)
// v3-core's TickMath test vectors
check('tick 50', sqrtRatioAtTick(50) === 79426470787362580746886972461n, String(sqrtRatioAtTick(50)))
check('tick -50', sqrtRatioAtTick(-50) === 79030349367926598376800521322n, String(sqrtRatioAtTick(-50)))
check('tick 100', sqrtRatioAtTick(100) === 79625275426524748796330556128n, String(sqrtRatioAtTick(100)))
check('tick MIN_TICK + 1', sqrtRatioAtTick(MIN_TICK + 1) === 4295343490n)
check('tick MAX_TICK - 1', sqrtRatioAtTick(MAX_TICK - 1) === 1461373636630004318706518188784493106690254656249n)
let mono = true; for (let t = -887272, prev = 0n; t <= 887272; t += 4099) { const v = sqrtRatioAtTick(t); if (v <= prev) mono = false; prev = v }
check('it rises with the tick', mono)
// 1.0001^t within one part in 10^9 of the float
for (const t of [-203265, -60, 1, 6932, 250000]) { const got = Number(sqrtRatioAtTick(t)) / 2 ** 96, want = Math.sqrt(1.0001 ** t); check(`tick ${t} against the float`, Math.abs(got / want - 1) < 1e-9) }
for (const bad of [MIN_TICK - 1, MAX_TICK + 1, 1.5, '5', NaN]) throws(`tick ${bad} is refused`, () => sqrtRatioAtTick(bad))

const L = 10n ** 18n
const below = amountsFor(L, 100, 200, sqrtRatioAtTick(50)), above = amountsFor(L, 100, 200, sqrtRatioAtTick(250)), mid = amountsFor(L, 100, 200, sqrtRatioAtTick(150))
check('below the range: token0 only', below[0] > 0n && below[1] === 0n)
check('above the range: token1 only', above[0] === 0n && above[1] > 0n)
check('inside: both, each less than the one-sided amount', mid[0] > 0n && mid[1] > 0n && mid[0] < below[0] && mid[1] < above[1])
check('at the lower tick exactly: token0 only; at the upper: token1 only', amountsFor(L, 100, 200, sqrtRatioAtTick(100))[1] === 0n && amountsFor(L, 100, 200, sqrtRatioAtTick(200))[0] === 0n)
// the one-sided amounts by the closed form: L (sb - sa) / 2^96 and L 2^96 (sb - sa) / (sa sb)
const sa = sqrtRatioAtTick(100), sb = sqrtRatioAtTick(200)
check('token1 above is L (sb - sa) / 2^96, rounded down', above[1] === (L * (sb - sa)) / Q96)
check('token0 below is L 2^96 (sb - sa) / sb / sa', below[0] === ((L << 96n) * (sb - sa)) / sb / sa)
check('around tick 0 a narrow range holds about L * width / 2 a side', (() => { const [a0, a1] = amountsFor(L, -10, 10, Q96); const want = Number(L) * (1.0001 ** 5 - 1); return Math.abs(Number(a0) / want - 1) < 1e-3 && Math.abs(Number(a1) / want - 1) < 1e-3 })())
check('no liquidity: nothing', amountsFor(0n, 100, 200, sqrtRatioAtTick(150)).join() === '0,0')
check('amounts scale with liquidity', amountsFor(2n * L, 100, 200, sqrtRatioAtTick(150))[1] >= 2n * mid[1])
throws('lower not under upper is refused', () => amountsFor(L, 200, 200, Q96))
throws('a price of 0 is refused', () => amountsFor(L, 100, 200, 0n))
throws('negative liquidity is refused', () => amountsFor(-1n, 100, 200, Q96))
// the average tick as the adapters' getTWAPTick: divided, rounded toward negative infinity
check('an exact average, either sign', averageTick(0n, 300n * 143402n, 300) === 143402 && averageTick(5n, 5n - 300n * 196000n, 300) === -196000)
check('a negative average with a remainder rounds down; a positive one truncates', averageTick(0n, -300n * 196000n - 1n, 300) === -196001 && averageTick(0n, 300n * 100n + 299n, 300) === 100)
check('the cumulative may wrap its 56 bits, as the unchecked subtraction does', averageTick((1n << 55n) - 1n, -(1n << 55n) + 299n, 300) === 1)
throws('an average outside the tick range is refused', () => averageTick(0n, 300n * 900000n, 300))
throws('no interval is refused', () => averageTick(0n, 1n, 0))
// the band as TickMath.calculateCenteredRange lays it: whole spacings, at least one, (k - 1) / 2 below the spacing holding the tick
{
  const eq = (a, b) => a[0] === b[0] && a[1] === b[1]
  check('one spacing: the spacing that holds the price', eq(centredBand(-196005, 10, 10), [-196010, -196000]) && eq(centredBand(5, 200, 1), [0, 200]) && eq(centredBand(-1, 60, 59), [-60, 0]))
  check('two spacings: none below, both from the base up', eq(centredBand(-196005, 10, 25), [-196010, -195990]))
  check('three spacings: one below', eq(centredBand(-1, 60, 180), [-120, 60]))
  check('a hundred spacings: 49 below, 51 from the base up', eq(centredBand(-196000, 10, 1000), [-196490, -195490]))
  check('the price is always inside, on whole spacings', [[-196000, 10, 10], [7, 1, 1], [-887270, 10, 30], [887265, 10, 30]].every(([t, s, w]) => { const [lo, hi] = centredBand(t, s, w); return lo <= t && lo < hi && lo % s === 0 && hi % s === 0 }))
  const S = sqrtRatioAtTick(-196000), [lo, hi] = centredBand(-196000, 10, 1000)
  const got = taken(10n ** 16n, 40_000_000n, lo, hi, S)
  check('what a band takes: never more than offered, one side taken whole to within rounding', got[0] <= 10n ** 16n && got[1] <= 40_000_000n && (10n ** 16n - got[0] < 10n ** 6n || 40_000_000n - got[1] < 2n))
  check('a price below the band takes token0 only; above, token1 only', taken(5n, 7n, 10, 20, sqrtRatioAtTick(0))[1] === 0n && taken(10n ** 9n, 10n ** 9n, 10, 20, sqrtRatioAtTick(30))[0] === 0n)
}
console.log(fails ? `${fails} of ${n} checks FAILED` : `ALL ${n} CHECKS PASSED`)
process.exit(fails ? 1 : 0)
