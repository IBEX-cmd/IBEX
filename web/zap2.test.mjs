// The two-pool swap planner (src/zap2.ts) against worked numbers: docs/design_v4_swap_in.md, section 5.1
// and 5.2. Run: `node zap2.test.mjs` (Node 23.6+ reads the .ts directly). Part of `npm run build`.
import assert from 'node:assert/strict'
if (!process.features?.typescript) { console.log('zap2: SKIPPED, this Node does not read .ts files'); process.exit(0) }
const { planTwoPool, chooseSwapPool, SwapDeclined } = await import('./src/zap2.ts')

let checks = 0
const ok = (cond, what) => { checks++; assert.ok(cond, what) }
const near = (got, want, rel, what) => { checks++; assert.ok(Math.abs(got - want) <= Math.abs(want) * rel, `${what}: got ${got}, want ${want} (±${rel * 100}%)`) }
const sq = (t) => Math.pow(1.0001, t / 2)
// token0 : token1 a band needs at a tick (the vault's own amounts for one unit of liquidity)
const ratio = (t, lo, hi) => (1 / sq(t) - 1 / sq(hi)) / (sq(t) - sq(lo))
const declined = (fn, re, what) => { checks++; assert.throws(fn, (e) => e instanceof SwapDeclined && re.test(e.message), what) }

// A PONS / USDG-like pair: token0 has 18 decimals, token1 six; tick -298900 is about 0.104 token1 per token0.
const T = -298900
const band = { tickLower: T - 1500, tickUpper: T + 1560 }
const DEEP = 1e26        // a swap pool so deep the swap does not move it
const base = { v4Tick: T, ...band, swapTick: T, swapFeePips: 3000, swapLiquidity: DEEP, avgTick: T, slippageBps: 100 }
const E18 = 10n ** 18n, E6 = 10n ** 6n
const p = Math.pow(1.0001, T)          // token1 per token0, raw units

// ---- both pools at the average, a deep swap pool: the balances after the swap are in the band's ratio
for (const [bal0, bal1, sell0] of [[10_000n * E18, 0n, true], [0n, 1_000n * E6, false], [10_000n * E18, 100n * E6, true], [1_000n * E18, 1_000n * E6, false]]) {
  const plan = planTwoPool({ ...base, bal0, bal1 })
  ok(plan !== null && plan.sellToken0 === sell0, `direction for ${bal0}/${bal1}`)
  const [post0, post1] = sell0
    ? [Number(bal0 - plan.amountIn), Number(bal1) + plan.expectedOut]
    : [Number(bal0) + plan.expectedOut, Number(bal1 - plan.amountIn)]
  near(post0 / post1, ratio(T, band.tickLower, band.tickUpper), 1e-6, `ratio after the swap for ${bal0}/${bal1}`)
  // no impact, live = average: the fill is the price less the fee, and the floor is 1% under it
  const want = sell0 ? Number(plan.amountIn) * 0.997 * p : (Number(plan.amountIn) * 0.997) / p
  near(plan.expectedOut, want, 1e-6, 'fill at the price less the fee')
  near(Number(plan.minOut), want * 0.99, 1e-6, 'floor 1% under the fill')
  near(plan.marginBps, 100, 0.01, 'the whole tolerance is left')
}

// ---- the band comes from the V4 tick, the fill from the swap pool: a V4 pool 50 ticks above the swap pool
{
  const b = { tickLower: T + 50 - 1500, tickUpper: T + 50 + 1560 }
  const plan = planTwoPool({ ...base, v4Tick: T + 50, ...b, bal0: 10_000n * E18, bal1: 0n })
  near((Number(10_000n * E18 - plan.amountIn)) / plan.expectedOut, ratio(T + 50, b.tickLower, b.tickUpper), 1e-6, 'ratio is the V4 band’s')
  near(plan.expectedOut, Number(plan.amountIn) * 0.997 * p, 1e-6, 'fill is the swap pool’s')
}

// ---- the swap pool 0.5% from the average, each way: the floor comes from the better price
{
  const bal = { bal0: 10_000n * E18, bal1: 0n }               // selling token0: a HIGHER token1-per-token0 price is better
  const worse = planTwoPool({ ...base, ...bal, swapTick: T - 50 })   // live 0.5% under the average: floor from the average
  near(Number(worse.minOut), worse.expectedOut * Math.pow(1.0001, 50) * 0.99, 1e-6, 'floor from the average when live is worse')
  near(worse.marginBps, 100 - 50, 0.03, 'about half the tolerance left')
  const better = planTwoPool({ ...base, ...bal, swapTick: T + 50 })  // live 0.5% over the average: floor from the live fill
  near(Number(better.minOut), better.expectedOut * 0.99, 1e-6, 'floor from the live fill when live is better')
  near(better.marginBps, 100, 0.01, 'the whole tolerance left')
  // and the other direction: selling token1, a LOWER price is better
  const bal1 = { bal0: 0n, bal1: 1_000n * E6 }
  const w1 = planTwoPool({ ...base, ...bal1, swapTick: T + 50 })
  near(Number(w1.minOut), w1.expectedOut * Math.pow(1.0001, 50) * 0.99, 1e-6, 'selling token1: floor from the average when live is worse')
  const b1 = planTwoPool({ ...base, ...bal1, swapTick: T - 50 })
  near(Number(b1.minOut), b1.expectedOut * 0.99, 1e-6, 'selling token1: floor from the live fill when live is better')
}

// ---- a move nobody pushed: live 0.8% under the average for the token sold. It is planned (rule 4 passes),
// the floor sits about 0.2% under the live fill, and the margin is under half the tolerance: the form warns
{
  const plan = planTwoPool({ ...base, bal0: 10_000n * E18, bal1: 0n, swapTick: T - 80 })
  ok(plan !== null, 'planned at 0.8% under the average')
  ok(plan.marginBps > 15 && plan.marginBps < 25, `margin about 20 bps, got ${plan.marginBps}`)
  ok(plan.marginBps < 100 / 2, 'under half the tolerance: the warning shows')
}

// ---- rule 4: more than 1% from the average is declined, either side; no average is declined
declined(() => planTwoPool({ ...base, bal0: 10_000n * E18, bal1: 0n, swapTick: T - 150 }), /5-minute average/, '1.5% under the average')
declined(() => planTwoPool({ ...base, bal0: 10_000n * E18, bal1: 0n, swapTick: T + 150 }), /5-minute average/, '1.5% over the average')
declined(() => planTwoPool({ ...base, bal0: 10_000n * E18, bal1: 0n, avgTick: NaN }), /5-minute average/, 'no average to be had')
ok(planTwoPool({ ...base, bal0: 10_000n * E18, bal1: 0n, swapTick: T - 100 }) !== null, 'exactly 100 ticks is inside the limit')

// ---- rule 3: a thin swap pool is declined at 3% impact; a pool with no liquidity is declined
declined(() => planTwoPool({ ...base, bal0: 10_000n * E18, bal1: 0n, swapLiquidity: 2e16 }), /move the pool it goes through/, 'thin swap pool')
declined(() => planTwoPool({ ...base, bal0: 10_000n * E18, bal1: 0n, swapLiquidity: 0 }), /no liquidity/, 'empty swap pool')
// with impact inside the limit the fill is worse than the price less the fee, and the ratio still holds
{
  const plan = planTwoPool({ ...base, bal0: 10_000n * E18, bal1: 0n, swapLiquidity: 2e18 })
  ok(plan.expectedOut < Number(plan.amountIn) * 0.997 * p, 'impact lowers the fill')
  near((Number(10_000n * E18 - plan.amountIn)) / plan.expectedOut, ratio(T, band.tickLower, band.tickUpper), 1e-4, 'ratio with impact')
}

// ---- a band the price sits outside: everything of the wrong token is sold; the right token alone needs no swap
{
  const above = { tickLower: T - 3000, tickUpper: T - 1500 }      // price above the band: all token1
  const plan = planTwoPool({ ...base, ...above, bal0: 10_000n * E18, bal1: 5n * E6 })
  ok(plan.sellToken0 && plan.amountIn === 10_000n * E18, 'above the band: all token0 sold')
  ok(planTwoPool({ ...base, ...above, bal0: 0n, bal1: 500n * E6 }) === null, 'above the band with token1 only: nothing to do')
  const below = { tickLower: T + 1500, tickUpper: T + 3000 }      // price below the band: all token0
  const plan2 = planTwoPool({ ...base, ...below, bal0: 0n, bal1: 500n * E6 })
  ok(!plan2.sellToken0 && plan2.amountIn === 500n * E6, 'below the band: all token1 sold')
}

// ---- balances that already fit: no swap (under 4% of the side would be sold)
{
  const r = ratio(T, band.tickLower, band.tickUpper)
  const bal1 = 500n * E6
  const bal0 = BigInt(Math.floor(Number(bal1) * r * 1.02))
  ok(planTwoPool({ ...base, bal0, bal1 }) === null, 'a 2% surplus is left to the vault to return')
}

// ---- rule 1: choosing the pool
{
  const plan = (out) => ({ sellToken0: true, amountIn: 1000n, minOut: 0n, expectedOut: out, marginBps: 100 })
  const up = { name: 'up', isReference: false, plan: plan(990) }
  const other = { name: 'other', isReference: false, plan: plan(995) }
  const ref = { name: 'reference', isReference: true, plan: plan(999) }
  ok(chooseSwapPool([up, other])?.name === 'other', 'the one that pays more')
  ok(chooseSwapPool([up, ref])?.name === 'up', 'the reference is not chosen while another qualifies, though it pays more')
  ok(chooseSwapPool([ref])?.name === 'reference', 'the reference is the fallback when it is the only one')
  ok(chooseSwapPool([]) === null, 'no candidate, no swap')
  // "pays more" is per unit sold: a plan that sells more is not better for it
  const big = { name: 'big', isReference: false, plan: { ...plan(1900), amountIn: 2000n } }
  ok(chooseSwapPool([up, big])?.name === 'up', 'the rate, not the size')
}

console.log(`zap2: ${checks} checks passed`)
