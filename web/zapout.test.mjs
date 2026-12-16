// The zap out's planner and receipt reader (src/zapout.ts) against docs/design_zap_out.md sections 2
// and 3. Run: `node zapout.test.mjs` (Node 23.6+ reads the .ts directly). Part of `npm run build`.
import assert from 'node:assert/strict'
if (!process.features?.typescript) { console.log('zapout: SKIPPED, this Node does not read .ts files'); process.exit(0) }
const { planSellAll, planSellV4, endTokenChoices, withdrawnFrom, marketGapRefusal, SellDeclined } = await import('./src/zapout.ts')

let checks = 0
const ok = (cond, what) => { checks++; assert.ok(cond, what) }
const declined = (fn, re, what) => { checks++; assert.throws(fn, (e) => e instanceof SellDeclined && re.test(e.message), what) }

// a WETH / USDG-like pool: token0 18 decimals, token1 six; tick -198000 is about 2,500 USDG per WETH
const T = -198000
const E18 = 10n ** 18n
const price = Math.pow(1.0001, T)                      // raw token1 per raw token0
const DEEP = 1e30
const base = { tick: T, avgTick: T, feePips: 500, liquidity: DEEP, slippageBps: 100 }

// 1. a deep pool at its average: the floor is 1% under the fee-adjusted fill
{
  const p = planSellAll({ ...base, amountIn: E18, sellToken0: true })
  const fair = 1e18 * (1 - 500 / 1e6) * price
  ok(Math.abs(p.expectedOut - fair) / fair < 1e-6, 'expected fill = amount x price x (1 - fee)')
  ok(Number(p.minOut) <= fair * 0.99 && Number(p.minOut) > fair * 0.989, 'floor 1% under the fill')
}
// 2. selling token1 the other way round
{
  const p = planSellAll({ ...base, amountIn: 2500n * 10n ** 6n, sellToken0: false })
  const fair = 2500e6 * (1 - 500 / 1e6) / price
  ok(Math.abs(p.expectedOut - fair) / fair < 1e-6, 'token1 sale: amount / price')
}
// 3. live price more than 1% from the average: no sale
declined(() => planSellAll({ ...base, avgTick: T + 150, amountIn: E18, sellToken0: true }), /from its average \(limit 1%\)/, 'pushed pool refused')
// 4. inside 1%, pushed AGAINST the seller: the floor follows the average (the better of the two)
{
  const p = planSellAll({ ...base, tick: T - 80, avgTick: T, amountIn: E18, sellToken0: true })
  const atAvg = 1e18 * (1 - 500 / 1e6) * price
  ok(Number(p.minOut) > atAvg * 0.989, 'floor from the average when the live price is worse')
  ok(Number(p.minOut) > p.expectedOut * 0.99, 'floor above the live fill: the sale reverts rather than fill there')
}
// 5. a thin pool: the sale would move it more than 3%
declined(() => planSellAll({ ...base, liquidity: 1e15, amountIn: 10n * E18, sellToken0: true }), /move the pool's price about .*limit 3%/, 'too large refused')
// 6. no liquidity, nothing to sell
declined(() => planSellAll({ ...base, liquidity: 0, amountIn: E18, sellToken0: true }), /no liquidity/, 'empty pool refused')
declined(() => planSellAll({ ...base, amountIn: 0n, sellToken0: true }), /Nothing to sell/, 'zero refused')

// 7. end tokens: both on a curated pool, V4 included, only the curated one on a community pool, only one with a market on an observed pool
{
  const t0 = { addr: '0xAAA0000000000000000000000000000000000001' }, t1 = { addr: '0xBBB0000000000000000000000000000000000002' }
  const curated = (a) => a === t1.addr
  ok(endTokenChoices({ venue: 'up', token0: t0, token1: t1 }, curated, curated, true).length === 2, 'curated pool: both')
  ok(endTokenChoices({ venue: 'uni', community: true, token0: t0, token1: t1 }, curated, curated, true).length === 1
    && endTokenChoices({ venue: 'uni', community: true, token0: t0, token1: t1 }, curated, curated, true)[0] === t1, 'community: the curated token only')
  ok(endTokenChoices({ venue: 'uni', community: true, token0: t0, token1: t1 }, () => false, () => false, true).length === 0, 'community of two strangers: none')
  ok(endTokenChoices({ venue: 'v4', token0: t0, token1: t1 }, curated, curated, true).length === 2, 'a V4 pool IBEX lists: both')
  ok(endTokenChoices({ venue: 'v4', community: true, token0: t0, token1: t1 }, curated, curated, true).length === 1, 'a community V4 pool: the curated token only')
  ok(endTokenChoices({ venue: 'v4', token0: t0, token1: t1 }, curated, () => true, false).length === 0, 'V4 with no zap named: no choice, so no button')
  ok(endTokenChoices({ venue: 'up', token0: t0, token1: t1 }, curated, curated, false).length === 2, 'and the other venues are not touched by it')
  // an observed pool: AMC is in IBEX's own list, but only through that pool, so it has no market price
  const both = () => true
  for (const community of [undefined, true]) {
    const c = endTokenChoices({ venue: 'v4', community, observed: { index: 1 }, token0: t0, token1: t1 }, both, curated, true)
    ok(c.length === 1 && c[0] === t1, 'observed: only the token with a market, whoever listed the pool')
  }
}

// 8. the receipt: only the diamond's log for this id and owner, exactly one
{
  const diamond = '0xb5f57050a16fa7054fdf59b241f34ac99b713369'
  const topic = '0x' + 'ab'.repeat(32)
  const owner = '0x488FFf40846007eE0D542F3b5C1Abbb44849F430'
  const id = 44n
  const t = (n) => '0x' + n.toString(16).padStart(64, '0')
  const ownerT = '0x' + owner.slice(2).toLowerCase().padStart(64, '0')
  const data = (a0, a1) => '0x' + a0.toString(16).padStart(64, '0') + a1.toString(16).padStart(64, '0') + (96n).toString(16).padStart(64, '0') + '0'.repeat(64)
  const real = { address: diamond, topics: [topic, t(id), ownerT], data: data(5n, 7n) }
  const forged = { address: '0x' + '11'.repeat(20), topics: [topic, t(id), ownerT], data: data(0n, 10n ** 30n) }
  const a = { diamond, topic, positionId: id, owner }
  const r = withdrawnFrom([forged, real], a)
  ok(r && r.amount0 === 5n && r.amount1 === 7n, 'the diamond\'s log is read, a forged one from a token is ignored')
  ok(withdrawnFrom([forged], a) === null, 'no diamond log: nothing')
  ok(withdrawnFrom([real, real], a) === null, 'two diamond logs: nothing')
  ok(withdrawnFrom([{ ...real, topics: [topic, t(45n), ownerT] }], a) === null, 'another position: nothing')
  ok(withdrawnFrom([{ ...real, topics: [topic, t(id), '0x' + '22'.repeat(32)] }], a) === null, 'another owner: nothing')
}

// 9. rule 6, the community pool's gap to the market: signed, the limit holds both ways
{
  ok(marketGapRefusal({ state: 'ok', gapPct: 0.4 }) === null && marketGapRefusal({ state: 'ok', gapPct: -0.9 }) === null, 'inside 1% either way: the sale may go')
  const below = marketGapRefusal({ state: 'ok', gapPct: -30 })
  ok(below !== null && /30\.0% from the market \(limit 1%\)/.test(below), 'a pool held 30% BELOW the market is refused, and the text has no minus sign')
  ok(marketGapRefusal({ state: 'ok', gapPct: 1.5 }) !== null, 'a pool 1.5% above is refused')
  ok(marketGapRefusal({ state: 'ok', gapPct: -1 }) !== null && marketGapRefusal({ state: 'ok', gapPct: 1 }) !== null, 'exactly 1% is refused')
  ok(/no market price/.test(marketGapRefusal({ state: 'none' })), "'none' refuses")
  ok(/could not be read/.test(marketGapRefusal({ state: 'failed' })) && /could not be read/.test(marketGapRefusal({ state: 'held', bound: true })), "'failed' and 'held' refuse")
  ok(/could not be read/.test(marketGapRefusal({ state: 'ok', gapPct: NaN })), 'a NaN gap refuses')
}

// 10. a Uniswap V4 pool (docs/design_v4_zap.md, section 3): the quote against the price the vault holds the pool to
{
  const fairOut = 1e18 * price
  const q = (under) => BigInt(Math.round(fairOut * (1 - under)))
  const b = { amountIn: E18, sellToken0: true, tick: T, fairTick: T, boundTicks: 111, slippageBps: 100, fair: 'the market price' }
  const close = (x, y) => Math.abs(Number(x) - y) / y < 1e-5
  const p = planSellV4({ ...b, quote: q(0.005) })
  ok(close(p.minOut, fairOut * 0.995 * 0.99), 'the floor is 1% under the quote')
  ok(Math.abs(p.underPct - 1.495) < 0.01, 'and how far that is under the fair price is said')
  // a cost of 2.4% goes, with the floor at 3% under the fair price, not 3.4%
  ok(close(planSellV4({ ...b, quote: q(0.024) }).minOut, fairOut * 0.97), 'the floor is never more than 3% under the fair price')
  declined(() => planSellV4({ ...b, quote: q(0.026) }), /about 2\.6% less than the market price, everything counted \(limit 2\.5%\)/, 'a cost over 2.5% refused: fee, hook and movement together')
  declined(() => planSellV4({ ...b, quote: 0n }), /about 100\.0% less/, 'a quote of nothing refused')
  // pushed against the seller, inside the limit: the floor follows the fair price
  const low = planSellV4({ ...b, tick: T - 80, quote: q(0.0085) })
  ok(close(low.minOut, fairOut * 0.9915 * Math.pow(1.0001, 80) * 0.99), 'the floor carries the quote to the fair price')
  ok(Number(low.minOut) <= Number(q(0.0085)), 'and the quote still clears it')
  // the limit is the lesser of 1% and the pool's own bound, both ways
  declined(() => planSellV4({ ...b, tick: T + 101, quote: q(0) }), /1\.0% from the market price \(limit 1\.0%\)/, 'over 100 ticks refused')
  declined(() => planSellV4({ ...b, boundTicks: 51, tick: T - 52, quote: q(0.005) }), /0\.5% from the market price \(limit 0\.5%\)/, "over the pool's own bound refused")
  ok(planSellV4({ ...b, boundTicks: 51, tick: T - 51, quote: q(0.005) }).minOut > 0n, 'at the bound it goes')
  declined(() => planSellV4({ ...b, tick: NaN, quote: q(0) }), /No swap just now/, 'an unread tick refuses')
  declined(() => planSellV4({ ...b, amountIn: 0n, quote: 0n }), /Nothing to sell/, 'zero refused')
  // selling token1
  const one = planSellV4({ ...b, sellToken0: false, amountIn: 2500n * 10n ** 6n, quote: BigInt(Math.round(2500e6 / price * 0.995)) })
  ok(close(one.minOut, 2500e6 / price * 0.995 * 0.99), 'token1 sale: the same rules the other way round')
  // whatever goes: the quote clears the floor, and the floor is within 3% of the fair price
  let went = 0
  for (const sell0 of [true, false]) for (let off = -100; off <= 100; off += 20) for (let c = -0.01; c <= 0.03; c += 0.002) {
    const at = sell0 ? fairOut : 1e18 / price
    const quote = BigInt(Math.round(at * (1 - c)))
    let r; try { r = planSellV4({ ...b, sellToken0: sell0, tick: T + off, quote }) } catch { continue }
    went++
    ok(Number(r.minOut) >= at * 0.97 * 0.999999 && Number(r.minOut) >= Number(quote) * 0.99 * 0.999999, 'the floor holds both limits')
  }
  ok(went > 300, 'the grid is not empty')
}

console.log(`zapout: ${checks} checks passed`)
