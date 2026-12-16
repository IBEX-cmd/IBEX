// The concentrated-liquidity arithmetic a position's token amounts need, in whole numbers (BigInt), as
// Uniswap V3's TickMath and LiquidityAmounts compute them. ticks.test.mjs holds it against the library's own
// published constants. Amounts are rounded DOWN, as a withdrawal pays them.
export const MIN_TICK = -887272, MAX_TICK = 887272
const Q96 = 1n << 96n, MAX256 = (1n << 256n) - 1n
const MUL = ['fffcb933bd6fad37aa2d162d1a594001', 'fff97272373d413259a46990580e213a', 'fff2e50f5f656932ef12357cf3c7fdcc', 'ffe5caca7e10e4e61c3624eaa0941cd0',
  'ffcb9843d60f6159c9db58835c926644', 'ff973b41fa98c081472e6896dfb254c0', 'ff2ea16466c96a3843ec78b326b52861', 'fe5dee046a99a2a811c461f1969c3053',
  'fcbe86c7900a88aedcffc83b479aa3a4', 'f987a7253ac413176f2b074cf7815e54', 'f3392b0822b70005940c7a398e4b70f3', 'e7159475a2c29b7443b29c7fa6e889d9',
  'd097f3bdfd2022b8845ad8f792aa5825', 'a9f746462d870fdf8a65dc1f90e061e5', '70d869a156d2a1b890bb3df62baf32f7', '31be135f97d08fd981231505542fcfa6',
  '9aa508b5b7a84e1c677de54f3e99bc9', '5d6af8dedb81196699c329225ee604', '2216e584f5fa1ea926041bedfe98', '48a170391f7dc42444e8fa2'].map((h) => BigInt('0x' + h))

/** sqrt(1.0001^tick) * 2^96, as TickMath.getSqrtRatioAtTick. */
export function sqrtRatioAtTick(tick) {
  if (!Number.isInteger(tick) || tick < MIN_TICK || tick > MAX_TICK) throw new Error('tick out of range')
  const abs = BigInt(Math.abs(tick))
  let ratio = abs & 1n ? MUL[0] : 1n << 128n
  for (let i = 1; i < 20; i++) if (abs & (1n << BigInt(i))) ratio = (ratio * MUL[i]) >> 128n
  if (tick > 0) ratio = MAX256 / ratio
  return (ratio >> 32n) + (ratio % (1n << 32n) === 0n ? 0n : 1n)
}

/** The average tick over `seconds` from a pool's two tick cumulatives [then, now], as both of the vault's
 *  position adapters compute it (getTWAPTick): the difference divided, rounded toward negative infinity. */
export function averageTick(cumThen, cumNow, seconds) {
  const s = BigInt(seconds)
  if (s <= 0n) throw new Error('no interval')
  const delta = BigInt.asIntN(56, cumNow - cumThen)
  let tick = delta / s
  if (delta < 0n && delta % s !== 0n) tick -= 1n
  if (tick < BigInt(MIN_TICK) || tick > BigInt(MAX_TICK)) throw new Error('tick out of range')
  return Number(tick)
}

/** The band the vault lays for a width, as TickMath.calculateCenteredRange: the width in whole tick spacings
 *  (at least one), with (k - 1) / 2 of them below the spacing that holds `tick`. [tickLower, tickUpper]. */
export function centredBand(tick, spacing, widthBps) {
  if (![tick, spacing, widthBps].every(Number.isInteger) || spacing < 1 || widthBps < 1) throw new Error('not a band')
  const k = Math.max(1, Math.floor(widthBps / spacing))
  const base = Math.floor(tick / spacing) * spacing
  const minUsable = Math.trunc(MIN_TICK / spacing) * spacing, maxUsable = Math.trunc(MAX_TICK / spacing) * spacing
  const lower = Math.max(minUsable, base - Math.floor((k - 1) / 2) * spacing)
  const upper = Math.min(maxUsable, base - Math.floor((k - 1) / 2) * spacing + k * spacing)
  if (!(lower < upper)) throw new Error('not a band')
  return [lower, upper]
}

/** What a band takes of two offered amounts at the pool's sqrt price, as LiquidityAmounts: the liquidity
 *  both amounts can pay for, and the two amounts that liquidity holds: [amount0, amount1], rounded down. */
export function taken(amount0, amount1, tickLower, tickUpper, sqrtPriceX96) {
  const a = sqrtRatioAtTick(tickLower), b = sqrtRatioAtTick(tickUpper)
  const l0 = (lo, hi) => (amount0 * lo * hi) / Q96 / (hi - lo), l1 = (lo, hi) => (amount1 * Q96) / (hi - lo)
  const liq = sqrtPriceX96 <= a ? l0(a, b) : sqrtPriceX96 < b ? (() => { const x = l0(sqrtPriceX96, b), y = l1(a, sqrtPriceX96); return x < y ? x : y })() : l1(a, b)
  return amountsFor(liq, tickLower, tickUpper, sqrtPriceX96)
}

/** The two token amounts that `liquidity` between two ticks holds at the pool's sqrt price: [amount0, amount1]. */
export function amountsFor(liquidity, tickLower, tickUpper, sqrtPriceX96) {
  if (!(tickLower < tickUpper) || liquidity < 0n || sqrtPriceX96 <= 0n) throw new Error('not a range')
  const a = sqrtRatioAtTick(tickLower), b = sqrtRatioAtTick(tickUpper)
  const amount0 = (lo, hi) => ((liquidity << 96n) * (hi - lo)) / hi / lo
  const amount1 = (lo, hi) => (liquidity * (hi - lo)) / Q96
  if (sqrtPriceX96 <= a) return [amount0(a, b), 0n]
  if (sqrtPriceX96 < b) return [amount0(sqrtPriceX96, b), amount1(a, sqrtPriceX96)]
  return [0n, amount1(a, b)]
}

/** The one range of a limit order, as LibShapes.limit: `spacings` whole tick spacings entirely over the spacing that
 *  holds `tick` (above, in ticks), or entirely under it. [tickLower, tickUpper]. */
export function orderRange(tick, spacing, spacings, above) {
  if (![tick, spacing, spacings].every(Number.isInteger) || spacing < 1 || spacings < 1) throw new Error('not a range')
  const base = Math.floor(tick / spacing) * spacing
  const lower = Math.max(Math.trunc(MIN_TICK / spacing) * spacing, above ? base + spacing : base - spacings * spacing)
  const upper = Math.min(Math.trunc(MAX_TICK / spacing) * spacing, above ? base + spacing + spacings * spacing : base)
  if (!(lower < upper)) throw new Error('not a range')
  return [lower, upper]
}

/** The share of the money each range of a curve is offered, in bps, by the number of shells (LibShapes). */
export const CURVE_WEIGHTS = { 1: [10_000], 2: [6_000, 4_000], 3: [5_000, 3_000, 2_000], 4: [4_000, 3_000, 2_000, 1_000] }
/** The ranges of a shape as the vault lays them at a deposit (StrategyFacet._ranges): a curve's shells centred on
 *  the AVERAGE, each twice as wide as the last; a bid-ask's lower range under the lesser of the average and the live
 *  tick, its upper range over the greater. [{tickLower, tickUpper, weightBps}]. `shells` is 0 for a bid-ask. */
export function shapeRanges(kind, spot, average, spacing, spacings, shells) {
  if (kind === 'bidAsk') {
    const b = orderRange(Math.min(spot, average), spacing, spacings, false), a = orderRange(Math.max(spot, average), spacing, spacings, true)
    return [b, a].map(([tickLower, tickUpper]) => ({ tickLower, tickUpper, weightBps: 5_000 }))
  }
  if (kind !== 'curve' || !Object.hasOwn(CURVE_WEIGHTS, shells)) throw new Error('not a shape')
  return CURVE_WEIGHTS[shells].map((weightBps, i) => { const [tickLower, tickUpper] = centredBand(average, spacing, spacings * 2 ** i * spacing); return { tickLower, tickUpper, weightBps } })
}
/** What each range takes of the two amounts offered to the mints, in the vault's order (StrategyFacet._mintAll): a
 *  curve splits each token by weight and its last shell is offered all that is left; a bid-ask's lower range is
 *  offered token1, its upper range token0. [[amount0, amount1]], rounded down: a mint takes up to one unit more. */
export function shapeTakes(kind, ranges, amount0, amount1, sqrtPriceX96) {
  let left0 = amount0, left1 = amount1
  return ranges.map((r, i) => {
    const last = i + 1 === ranges.length, part = (all, left) => (last ? left : (all * BigInt(r.weightBps)) / 10_000n)
    const [o0, o1] = kind === 'bidAsk' ? (i === 0 ? [0n, amount1] : [amount0, 0n]) : [part(amount0, left0), part(amount1, left1)]
    const t = taken(o0, o1, r.tickLower, r.tickUpper, sqrtPriceX96)
    left0 -= t[0]; left1 -= t[1]
    return t
  })
}
