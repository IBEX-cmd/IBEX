// "Balance & deposit" on up. and Uniswap V3 pools: planZap sizes the one swap before the deposit (src/zap.ts).
import assert from 'node:assert/strict'
const { planZap, centeredRange, mintUses, rangeRatio, ZapDeclined } = await import('./src/zap.ts')
let checks = 0
const ok = (c, m) => { checks++; assert.ok(c, m) }
const sq = (t) => Math.pow(1.0001, t / 2), t0 = -204000
const uses = (n0, n1, at, spacing, widthBps) => {
  const b = centeredRange(at, spacing, widthBps), u = mintUses(n0, n1, at, b.tickLower, b.tickUpper), p = sq(at) ** 2
  return (u.used0 * p + u.used1) / (n0 * p + n1)
}
/** the balances and the price a plan leaves behind, by a swap through one tick's liquidity */
const apply = (r, a) => {
  const f = 1 - a.feePips / 1e6, x = sq(a.tick), s = Number(r.amountIn)
  const y = !a.liquidity ? x : r.sellToken0 ? 1 / (1 / x + (s * f) / a.liquidity) : x + (s * f) / a.liquidity
  const out = r.sellToken0 ? s * f * x * y : (s * f) / (x * y), at = (2 * Math.log(y)) / Math.log(1.0001)
  return { at, out, n0: Number(a.bal0) + (r.sellToken0 ? -s : out), n1: Number(a.bal1) + (r.sellToken0 ? out : -s) }
}

ok(rangeRatio(t0, t0, t0 + 60) === Infinity && rangeRatio(t0 + 60, t0, t0 + 60) === 0, 'the edges: all of one token')

// every width, spacing, side and place in a spacing: the band then uses nearly all, nothing is sold whole, the floor is 1% under the fill
let plans = 0
for (const [spacing, n] of [[1, 1], [10, 1], [60, 1], [60, 3], [10, 21], [200, 3], [1, 401]]) for (let k = 0; k < 40; k++) for (const share0 of [0, 0.02, 0.5, 0.97, 1]) for (const liquidity of [1e16, 1e19, undefined]) {
  const at = t0 + ((k + 0.37) * spacing) / 40, p = sq(at) ** 2, v = 1e8
  const a = { bal0: BigInt(Math.floor((v * share0) / p)), bal1: BigInt(Math.floor(v * (1 - share0))), tick: at, spacing, widthBps: spacing * n, feePips: 3000, slippageBps: 100, liquidity }
  let r; try { r = planZap(a) } catch (e) { ok(e instanceof ZapDeclined, 'declined with a reason'); continue }
  if (!r) { ok(uses(Number(a.bal0), Number(a.bal1), at, spacing, a.widthBps) >= 0.9, `no swap only when the band takes the amounts: ${spacing} ${n} ${k} ${share0}`); continue }
  plans++
  const z = apply(r, a)
  ok(r.amountIn < (r.sellToken0 ? a.bal0 : a.bal1), 'never all of a token')
  ok(uses(z.n0, z.n1, z.at, spacing, a.widthBps) > 0.98, `the band then uses nearly all: ${spacing} ${n} ${k} ${share0} ${liquidity}`)
  ok(Math.abs(Number(r.minOut) - z.out * 0.99) <= 1 + z.out * 1e-9, 'the floor')
}
ok(plans > 2000, `the grid is not empty: ${plans}`)

// "Match" amounts, 2% over on one side: no swap, wherever the price sits
for (const [spacing, n] of [[60, 1], [60, 3], [10, 21], [10, 1], [1, 11]]) for (let k = 0; k < 60; k++) for (const over0 of [true, false]) {
  const at = t0 + ((k + 0.5) * spacing) / 60, b = centeredRange(at, spacing, spacing * n), r = rangeRatio(at, b.tickLower, b.tickUpper), n1 = 1e12
  ok(planZap({ bal0: BigInt(Math.floor(n1 * r * (over0 ? 1.02 : 1))), bal1: BigInt(Math.floor(n1 * (over0 ? 1 : 1.02))), tick: at, spacing, widthBps: spacing * n, feePips: 3000, slippageBps: 100, liquidity: 1e22 }) === null, 'a match needs no swap')
}
// the smallest sale is found however brief its fit: 4.8% of the side fits before the price leaves its spacing, 41% fits again
// further on (the search that went in steps took the 41%; Auditor and Checker at e6ef62b)
{
  const r = planZap({ bal0: 506038764053246528n, bal1: 300000000n, tick: -203998.187, spacing: 60, widthBps: 180, feePips: 3000, slippageBps: 100, liquidity: 1e16 })
  const share = Number(r.amountIn) / Number(r.sellToken0 ? 506038764053246528n : 300000000n)
  ok(share > 0.04 && share < 0.06, `the brief fit: ${share}`)
}
// a fit right at the edge is passed over for the next one that holds, or declined: never a dust sale before a band that takes
// next to nothing (Auditor at ce3c956)
// and where the next fit would move a thin pool too far, the reason given is the edge (Auditor and Checker at 1ab03fa)
for (const [liquidity, spacing] of [[1e15, 60], [1e19, 60], [3e13, 600]]) {
  const a = { bal0: BigInt(Math.floor(1e8 / sq(t0) ** 2)), bal1: 0n, tick: t0 + 0.01, spacing, widthBps: spacing, feePips: 3000, slippageBps: 100, liquidity }
  if (liquidity !== 1e15) { checks++; assert.throws(() => planZap(a), (e) => e instanceof ZapDeclined && /edge of this band/.test(e.message)); continue }
  const z = apply(planZap(a), a)
  ok(uses(z.n0, z.n1, z.at, 60, 60) > 0.98 && uses(z.n0, z.n1, z.at - 0.5, 60, 60) > 0.5, 'the next fit holds')
}
// the price well inside its spacing, and the sale takes it to the edge: the reason says that (Auditor at 68324cf)
{
  let edge = 0, to = 0
  for (let k = 1; k < 60; k++) for (const liquidity of [1e12, 1e13, 1e14, 1e15]) for (const only0 of [true, false]) {
    const tick = t0 + k * 10, p = sq(tick) ** 2
    try { planZap({ bal0: only0 ? BigInt(Math.floor(1e9 / p)) : 0n, bal1: only0 ? 0n : BigInt(1e9), tick, spacing: 600, widthBps: 600, feePips: 3000, slippageBps: 100, liquidity }) }
    catch (e) {
      const near = Math.min(k, 60 - k) <= 6
      if (/right at the edge/.test(e.message)) { edge++; ok(near, `at the edge only when it is: ${k}`) }
      if (/right to the edge/.test(e.message)) { to++; ok(!near, `to the edge only when it is not there: ${k}`) }
    }
  }
  ok(edge > 0 && to > 0, `both reasons are met: ${edge} ${to}`)
}
// too thin a pool is declined; nothing held is nothing to do
checks++; assert.throws(() => planZap({ bal0: 0n, bal1: BigInt(1e9), tick: t0 + 5, spacing: 10, widthBps: 1010, feePips: 3000, slippageBps: 100, liquidity: 1e14 }), ZapDeclined)
ok(planZap({ bal0: 0n, bal1: 0n, tick: t0, spacing: 10, widthBps: 1010, feePips: 3000, slippageBps: 100 }) === null, 'nothing to sell')

console.log(`zap: ${checks} checks passed`)
