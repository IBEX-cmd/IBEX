// The two-pool swap planner (src/zap2.ts) against worked numbers: docs/design_v4_swap_in.md, section 5.1
// and 5.2. Run: `node zap2.test.mjs` (Node 23.6+ reads the .ts directly). Part of `npm run build`.
import assert from 'node:assert/strict'
if (!process.features?.typescript) { console.log('zap2: SKIPPED, this Node does not read .ts files'); process.exit(0) }
const { planTwoPool, chooseSwapPool, SwapDeclined, sizeOwnSwap, swapWindow, sqrtLimitX96, sqrtPriceAfter, OWN_SWAP_ROOM_TICKS, bandUses } = await import('./src/zap2.ts')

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
const base = { v4SqrtP: sq(T), ...band, swapTick: T, swapFeePips: 3000, swapLiquidity: DEEP, avgTick: T, slippageBps: 100 }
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
  const plan = planTwoPool({ ...base, v4SqrtP: sq(T + 50), ...b, bal0: 10_000n * E18, bal1: 0n })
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
declined(() => planTwoPool({ ...base, bal0: 10_000n * E18, bal1: 0n, swapLiquidity: 2e16 }), /move the swap pool's price/, 'thin swap pool')
declined(() => planTwoPool({ ...base, bal0: 10_000n * E18, bal1: 0n, swapLiquidity: 0 }), /no liquidity/, 'empty swap pool')
// with impact inside the limit the fill is worse than the price less the fee, and the ratio still holds
{
  const plan = planTwoPool({ ...base, bal0: 10_000n * E18, bal1: 0n, swapLiquidity: 2e18 })
  ok(plan.expectedOut < Number(plan.amountIn) * 0.997 * p, 'impact lowers the fill')
  near((Number(10_000n * E18 - plan.amountIn)) / plan.expectedOut, ratio(T, band.tickLower, band.tickUpper), 1e-4, 'ratio with impact')
}

// ---- a band the price sits outside (the form never makes one): a plan would sell everything and leave a one-sided order,
//      so there is none; the right token alone needs no swap
{
  const above = { tickLower: T - 3000, tickUpper: T - 1500 }      // price above the band: all token1
  ok(planTwoPool({ ...base, ...above, bal0: 10_000n * E18, bal1: 5n * E6 }) === null, 'above the band: not all token0')
  ok(planTwoPool({ ...base, ...above, bal0: 0n, bal1: 500n * E6 }) === null, 'above the band with token1 only: nothing to do')
  const below = { tickLower: T + 1500, tickUpper: T + 3000 }      // price below the band: all token0
  ok(planTwoPool({ ...base, ...below, bal0: 0n, bal1: 500n * E6 }) === null, 'below the band: not all token1')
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

// ---- the swap in the V4 pool itself (docs/design_v4_zap.md, section 3.2)
{
  const t0 = -204000
  const tickAt = (x) => (2 * Math.log(x)) / Math.log(1.0001)
  const range = (w, sp) => (tick) => { const lo = Math.floor(tick / sp) * sp - Math.floor((w / sp - 1) / 2) * sp; return { tickLower: lo, tickUpper: lo + w } }
  const win = swapWindow({ fairTick: t0, boundTicks: 51, formMidTick: t0 + 2, formLimitPct: 5 })
  ok(win.lo === t0 - 51 && win.hi === t0 + 51, 'a wide band: the facade bound')
  // a 1% band is refused AT 0.5%, 49.9 ticks from the form's own average; the limit is one tick further in
  const nar = swapWindow({ fairTick: t0, boundTicks: 51, formMidTick: t0 + 2, formLimitPct: 0.5 })
  ok(nar.lo === t0 + 2 - 48 && nar.hi === t0 + 2 + 48, `a narrow band: the form's own limit, a tick inside: ${nar.lo - t0} ${nar.hi - t0}`)
  ok(Math.abs(Number(sqrtLimitX96(win, true)) / 2 ** 96 / sq(t0 - 51) - 1) < 1e-12 && sqrtLimitX96(win, false) > sqrtLimitX96(win, true), 'the price limit is the window edge on the side the swap pushes')

  // liquidity in three steps: a wall near the price, thin beyond it
  const net = new Map([[t0 - 600, 4e15], [t0 - 20, 6e16], [t0 + 20, -6e16], [t0 + 600, -4e15]])
  const book = { tick: t0, sqrtP: sq(t0 + 0.5), liq: 6.4e16, net }
  // an independent walk: many tiny steps
  const brute = (sell0, amount) => {
    let x = book.sqrtP, out = 0; const n = 200000, d = amount / n
    for (let i = 0; i < n; i++) {
      const t = tickAt(x), L = t >= t0 - 20 && t < t0 + 20 ? 6.4e16 : t >= t0 - 600 && t < t0 + 600 ? 4e15 : 0
      const y = sell0 ? 1 / (1 / x + d / L) : x + d / L
      out += sell0 ? L * (x - y) : L * (1 / x - 1 / y); x = y
    }
    return { x, out }
  }
  for (const sell0 of [true, false]) for (const part of [0.05, 0.4]) {
    const within = sell0 ? 6.4e16 * (1 / sq(t0 - 20) - 1 / book.sqrtP) : 6.4e16 * (sq(t0 + 20) - book.sqrtP)
    for (const amount of [within * part, within * 1.02]) {
      const x = sqrtPriceAfter(book, win, sell0, amount), b = brute(sell0, amount)
      ok(x !== null && Math.abs(tickAt(x) - tickAt(b.x)) < 0.05, 'the price after, through a tick, as a step-by-step walk has it')
    }
    ok(sqrtPriceAfter(book, win, sell0, within * 10) === null, 'a sale past the window has no price after')
  }
  const p0 = book.sqrtP ** 2
  let sized = 0
  for (const [w, sp] of [[600, 10], [2000, 10], [401, 1], [1800, 600]]) for (const cost of [0, 0.02]) for (const sell0 of [true, false]) for (const usd of [1e6, 1e8, 4e8]) {
    const bal0 = sell0 ? BigInt(Math.floor(usd / p0)) : 0n, bal1 = sell0 ? 0n : BigInt(usd)
    let r; try { r = sizeOwnSwap({ bal0, bal1, book, win, range: range(w, sp), cost }) } catch (e) { ok(e instanceof SwapDeclined && e.most.sellToken0 === sell0, 'too large, with the side'); continue }
    sized++
    ok(r.sellToken0 === sell0, 'the side in excess is sold')
    const x = sqrtPriceAfter(book, win, sell0, Number(r.amountIn))
    ok(x !== null && tickAt(x) >= win.lo + OWN_SWAP_ROOM_TICKS - 1e-6 && tickAt(x) <= win.hi - OWN_SWAP_ROOM_TICKS + 1e-6, 'it ends inside the window less its room')
    // the band minted at the price it leaves behind takes the balances it leaves, but for the jump where the band moves over by one spacing
    const b = range(w, sp)(Math.floor(tickAt(x) + 1e-9)), got = r.midOut * (1 - cost)
    const [n0, n1] = sell0 ? [Number(bal0 - r.amountIn), got] : [got, Number(bal1 - r.amountIn)]
    const rr = (1 / x - 1 / sq(b.tickUpper)) / (x - sq(b.tickLower))
    const used1 = Math.min(n1, n0 / rr), left = 1 - (used1 * rr * p0 + used1) / (n0 * p0 + n1)
    ok(left < Math.max(0.004, (1.2 * sp) / w), `what the band cannot use is small: ${left} at ${w}/${sp}`)
  }
  ok(sized > 30, `the grid is not empty: ${sized}`)
  // exactly what fits: nothing to do; a pool with no room says it can take nothing
  const fit = sizeOwnSwap({ bal0: BigInt(Math.floor(1e8 / p0)), bal1: 0n, book, win, range: range(600, 10), cost: 0 })
  ok(sizeOwnSwap({ bal0: BigInt(Math.floor(1e8 / p0)) - fit.amountIn, bal1: BigInt(Math.floor(fit.midOut)), book: { ...book, sqrtP: sqrtPriceAfter(book, win, true, Number(fit.amountIn)) }, win, range: range(600, 10), cost: 0 }) === null, 'after the swap there is none left to do')
  // a pool that drifted past the window on the OTHER side: a small sale leaves it there, one that brings it back is fine
  for (const sell0 of [true, false]) {
    const at = sell0 ? t0 + 60 : t0 - 60
    const away = { tick: at, sqrtP: sq(at + 0.5), liq: 4e15, net: new Map([[t0 - 600, 4e15], [t0 + 600, -4e15]]) }
    const ticks = (n) => (sell0 ? 4e15 * (1 / sq(at + 0.5 - n) - 1 / away.sqrtP) : 4e15 * (sq(at + 0.5 + n) - away.sqrtP))
    ok(sqrtPriceAfter(away, win, sell0, ticks(3)) === null, 'left past the limit on the other side: refused')
    ok(sqrtPriceAfter(away, win, sell0, ticks(20)) !== null, 'brought back inside: taken')
    const usd = (n) => BigInt(Math.floor(ticks(n)))
    const bal = (n) => (sell0 ? { bal0: usd(n), bal1: 0n } : { bal0: 0n, bal1: usd(n) })
    checks++; assert.throws(() => sizeOwnSwap({ ...bal(6), book: away, win, range: range(600, 10), cost: 0 }), SwapDeclined)
    ok(sizeOwnSwap({ ...bal(60), book: away, win, range: range(600, 10), cost: 0 })?.sellToken0 === sell0, 'and a larger one is sized')
  }
  // one spacing of 60 with the price 57 up: a tiny swap is all the band needs, and without it the band takes nothing or
  // half (Auditor LOW at bcb8c13). Both routes make that swap; a pool with no room says so
  {
    const at = -204000 + 57, sp = sq(at + 0.5), p = sp * sp, one = range(60, 60), b = one(at)
    const near = { tick: at, sqrtP: sp, liq: 4e15, net: new Map([[t0 - 600, 4e15], [t0 + 600, -4e15]]) }
    const w = swapWindow({ fairTick: at, boundTicks: 51, formMidTick: at, formLimitPct: 5 })
    const r = (1 / sp - 1 / sq(b.tickUpper)) / (sp - sq(b.tickLower))
    ok(b.tickLower === t0 && b.tickUpper === t0 + 60, 'the band is the spacing the price is in')
    for (const [v0, v1] of [[0, 1e8], [2e6, 9.8e7]]) {
      const bal0 = BigInt(Math.floor(v0 / p)), bal1 = BigInt(v1)
      ok(bandUses(v0 / p, v1, r, p) < 0.6, 'the band uses little without a swap')
      const own = sizeOwnSwap({ bal0, bal1, book: near, win: w, range: one, cost: 0.003 })
      ok(own && Number(own.amountIn) / v1 < 0.04, 'a small swap is planned all the same')
      const x = sqrtPriceAfter(near, w, false, Number(own.amountIn)), bx = one(Math.floor(tickAt(x) + 1e-9))
      ok(bandUses(v0 / p + own.midOut * 0.997, v1 - Number(own.amountIn), (1 / x - 1 / sq(bx.tickUpper)) / (x - sq(bx.tickLower)), x * x) > 0.9, 'and the band then uses nearly all')
      checks++; assert.throws(() => sizeOwnSwap({ bal0, bal1, book: near, win: { lo: at - 5, hi: at + 5 }, range: one, cost: 0.003 }), SwapDeclined)
      ok(planTwoPool({ bal0, bal1, v4SqrtP: sp, tickLower: b.tickLower, tickUpper: b.tickUpper, swapTick: at, swapFeePips: 100, swapLiquidity: 1e18, avgTick: at, slippageBps: 100 }) !== null, 'the curated route too')
    }
  }
  // the curated route near the lower edge of a one-spacing band, either token alone: the band uses nearly all afterwards,
  // and a plan never sells everything (Auditor LOW at c5a9fb4)
  for (const up of [0.02, 0.3, 0.5, 1.4, 3.5, 10.5, 30.5, 57.5, 59.9]) for (const only0 of [true, false]) {
    const x = sq(t0 + up), p = x * x, [bal0, bal1] = only0 ? [BigInt(Math.floor(1e9 / p)), 0n] : [0n, BigInt(1e9)]
    const pl = planTwoPool({ bal0, bal1, v4SqrtP: x, tickLower: t0, tickUpper: t0 + 60, swapTick: t0, swapFeePips: 100, swapLiquidity: 1e19, avgTick: t0, slippageBps: 100 })
    const rr = (1 / x - 1 / sq(t0 + 60)) / (x - sq(t0)), a = Number(pl.amountIn)
    ok(pl.amountIn < (only0 ? bal0 : bal1), 'never all of it')
    ok(bandUses(only0 ? Number(bal0) - a : pl.expectedOut, only0 ? pl.expectedOut : 1e9 - a, rr, p) > 0.99, `the band uses nearly all: ${up} ${only0}`)
  }
  ok(planTwoPool({ bal0: 0n, bal1: BigInt(1e9), v4SqrtP: sq(t0), tickLower: t0, tickUpper: t0 + 60, swapTick: t0, swapFeePips: 100, swapLiquidity: 1e19, avgTick: t0, slippageBps: 100 }) === null, 'at the very edge: no plan that sells everything')
  // "Match" amounts (2% over on one side) at every place in a spacing, in a pool thin enough for the sale to cross its edge:
  // never a swap (Checker LOW at bcb8c13: up to 87% was offered)
  {
    let asked = 0
    for (const n of [1, 3, 5, 11]) for (let up = 0.25; up < 60; up += 0.5) for (const over0 of [true, false]) {
      const x = sq(t0 + up), b = range(60 * n, 60)(t0 + Math.floor(up)), m0 = 5e8 * (1 / x - 1 / sq(b.tickUpper)), m1 = 5e8 * (x - sq(b.tickLower))
      const k = 5e8 / (m0 * x * x + m1)    // 500 dollars
      const r = sizeOwnSwap({ bal0: BigInt(Math.floor(m0 * k * (over0 ? 1.02 : 1))), bal1: BigInt(Math.floor(m1 * k * (over0 ? 1 : 1.02))),
        book: { tick: t0 + Math.floor(up), sqrtP: x, liq: 2e16, net: new Map([[t0 - 1200, 2e16], [t0 + 1200, -2e16]]) },
        win: swapWindow({ fairTick: t0 + 30, boundTicks: 100, formMidTick: t0 + 30, formLimitPct: 5 }), range: range(60 * n, 60), cost: 0.003 })
      if (r) asked++
    }
    ok(asked === 0, `matched amounts are never offered a swap: ${asked}`)
  }
  const none = { lo: t0 - 5, hi: t0 + 5 }
  // a pool with no room: amounts typed with "Match" (2% over on one side) need no swap and are not told they were refused
  {
    const b = range(600, 10)(t0), sp = book.sqrtP, n0 = 1e8 * (1 / sp - 1 / sq(b.tickUpper)), n1 = 1e8 * (sp - sq(b.tickLower)), raw = (x) => BigInt(Math.round(x * 1e6))
    for (const win0 of [none, win]) for (const [k0, k1] of [[1.02, 1], [1, 1.02]]) ok(sizeOwnSwap({ bal0: raw(n0 * k0), bal1: raw(n1 * k1), book, win: win0, range: range(600, 10), cost: 0.01 }) === null, 'a match needs no swap')
    for (const [k0, k1] of [[1.2, 1], [1, 1.2]]) { checks++; assert.throws(() => sizeOwnSwap({ bal0: raw(n0 * k0), bal1: raw(n1 * k1), book, win: none, range: range(600, 10), cost: 0.01 }), SwapDeclined) }
  }
  checks++; assert.throws(() => sizeOwnSwap({ bal0: E18, bal1: 0n, book, win: none, range: range(600, 10), cost: 0 }), (e) => e instanceof SwapDeclined && e.most.amount === 0n)
  ok(sizeOwnSwap({ bal0: 0n, bal1: 0n, book, win, range: range(600, 10), cost: 0 }) === null, 'nothing to sell')
}

console.log(`zap2: ${checks} checks passed`)
