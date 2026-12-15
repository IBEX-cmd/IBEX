// What GET /api/v1/pools answers (docs/design_agent_api.md, section 3, "Read"): the built-in pools with what the
// chain says of each at ONE block, and the box's band recommendation for each. Rules of this file:
// - a value that could not be read is the word "unread", never a zero, a null or a guess;
// - the recommendation is passed on as data: width and delay a profile, checked against the vault's own limits,
//   and the dollars the band takes (a size limit: some pools hold almost nothing); nothing here ranks pools, and
//   the recommender's estimates of a return are not served (rule 10);
// - whole numbers too large for JSON are decimal strings.
import { POOLS, TOKENS } from './pools.js'
import { DIAMOND, CHAIN_ID } from './addresses.js'
import { wordAt, intAt, boolAt, addressAt } from './abi.js'

export const UNREAD = 'unread'
const SEL = { paused: '0x5c975abb', entryFeeBps: '0x578334ee', exitFeeBps: '0x57b17a52', approvedPools: '0x35d75781',
  fee: '0xddca3f43', slot0: '0x3850c7bd', liquidity: '0x1a686502' }
export const SELECTORS = SEL
// each profile's delay as the box's job sets it (scripts/band_recommend.py PROFILES): any other value is not its work
export const PROFILE_DELAY_S = { conservative: 3600, balanced: 900, aggressive: 300 }
export const PROFILES = Object.keys(PROFILE_DELAY_S)
// the job runs every six hours: a file older than a day is four missed runs, and is not passed on
export const MAX_RECS_AGE_S = 86400
export const MAX_FLOW_FEE_BPS = 100n          // the vault's own cap on each fee (CLAUDE.md, diamondCut #6)
const MAX_WIDTH_BPS = 24000   // the vault's own cap on a band's width

const token = (a) => ({ address: a, symbol: TOKENS[a].symbol, decimals: TOKENS[a].decimals })
/** A call's answer through `f`, or "unread" when the call failed or its data is not what `f` expects. */
const get = (r, f) => { try { return r && r.success ? f(r.data) : UNREAD } catch { return UNREAD } }
const small = (max) => (d) => { const v = wordAt(d, 0); if (v > max) throw new Error('out of range'); return Number(v) }

/** One pool's recommendation out of the box's file: for each profile the box gives (it may give one, two or
 *  all three) the width in bps and the delay in seconds. Held to what the job can write, not only to what
 *  the vault accepts (Auditor, 2026-12-13: a tampered or broken file could otherwise recommend a width of 1 bps
 *  with no delay, the setting that drains a gas tank): the delay is the profile's own, and the width is a whole
 *  number of the pool's tick spacings, at least one, at most the vault's cap. "unread" when a profile it gives
 *  is anything else; null when the file has no entry, or no profile, for the pool. `capacityUsd` is the job's
 *  `capacity_usd` (the dollars at which a deposit is 5% of the liquidity in range), or "unread" when it is not a
 *  number from 0 up: the setting is still given, and the word says not to act on it. */
export function recommendationOf(file, pool, tickSpacing) {
  const pools = file && typeof file.pools === 'object' && file.pools !== null && !Array.isArray(file.pools) ? file.pools : null
  if (!pools) return UNREAD
  const key = Object.keys(pools).find((k) => k.toLowerCase() === pool.toLowerCase())
  if (key === undefined) return null
  const profiles = pools[key] && pools[key].profiles
  if (!profiles || typeof profiles !== 'object') return UNREAD
  const out = {}
  for (const name of PROFILES) {
    if (!Object.hasOwn(profiles, name)) continue
    const p = profiles[name]
    const ok = p && typeof p === 'object' && Number.isInteger(tickSpacing) && tickSpacing > 0
      && Number.isInteger(p.width_bps) && p.width_bps >= tickSpacing && p.width_bps <= MAX_WIDTH_BPS && p.width_bps % tickSpacing === 0
      && p.delay_s === PROFILE_DELAY_S[name]
    if (!ok) return UNREAD
    out[name] = { widthBps: p.width_bps, delaySeconds: p.delay_s, capacityUsd: Number.isFinite(p.capacity_usd) && p.capacity_usd >= 0 ? p.capacity_usd : UNREAD }
  }
  return Object.keys(out).length ? out : null
}

/** The whole answer. readAt and readFile are lib/rpc.js's and lib/blob.js's (or stand-ins in a test). */
export async function poolsAnswer({ readAt, readFile, now = Date.now }) {
  const calls = [{ to: DIAMOND, data: SEL.paused }, { to: DIAMOND, data: SEL.entryFeeBps }, { to: DIAMOND, data: SEL.exitFeeBps }]
  for (const p of POOLS) {
    calls.push({ to: DIAMOND, data: SEL.approvedPools + p.poolId.slice(2) }, { to: p.pool, data: SEL.fee },
      { to: p.pool, data: SEL.slot0 }, { to: p.pool, data: SEL.liquidity })
  }
  const [chain, recs] = await Promise.all([readAt(calls), readFile('recommendations')])
  const ok = chain.status === 'ok'
  const r = ok ? chain.results : []
  const age = recs.status === 'ok' ? now() / 1000 - recs.generated : NaN
  // a file from the future by more than an hour is a clock that cannot be trusted either
  const recsOk = recs.status === 'ok' && age <= MAX_RECS_AGE_S && age >= -3600
  const fee = small(MAX_FLOW_FEE_BPS)
  return {
    chainId: CHAIN_ID,
    chain: ok ? { status: 'ok', block: chain.block, blockTime: chain.blockTime, source: chain.source } : { status: UNREAD, reasons: chain.reasons },
    vault: {
      address: DIAMOND,
      paused: ok ? get(r[0], (d) => boolAt(d, 0)) : UNREAD,
      entryFeeBps: ok ? get(r[1], fee) : UNREAD,
      exitFeeBps: ok ? get(r[2], fee) : UNREAD,
    },
    recommendations: recsOk ? { status: 'ok', generated: recs.generated } : { status: UNREAD, reason: recs.status === 'ok' ? 'old' : recs.reason },
    pools: POOLS.map((p, i) => {
      const at = 3 + i * 4
      // the vault's record must still be this pool: its pool address is word 0, "active" word 5
      const listed = ok ? get(r[at], (d) => { if (addressAt(d, 0) !== p.pool.toLowerCase()) throw new Error('another pool'); return boolAt(d, 5) }) : UNREAD
      return {
        poolId: p.poolId, venue: p.venue, pool: p.pool, token0: token(p.token0), token1: token(p.token1),
        tickSpacing: p.tickSpacing, gauged: p.rewardAdapter !== null,
        listed,
        // the pool's own swap fee, in hundredths of a basis point (500 = 0.05%); 1,000,000 would be 100%
        feeHundredthsOfBip: ok ? get(r[at + 1], small(999_999n)) : UNREAD,
        sqrtPriceX96: ok ? get(r[at + 2], (d) => { const v = wordAt(d, 0); if (v === 0n || v >> 160n) throw new Error('not a price'); return v.toString() }) : UNREAD,
        tick: ok ? get(r[at + 2], (d) => { const v = intAt(d, 1); if (v < -887272n || v > 887272n) throw new Error('not a tick'); return Number(v) }) : UNREAD,
        liquidity: ok ? get(r[at + 3], (d) => { const v = wordAt(d, 0); if (v >> 128n) throw new Error('not a liquidity'); return v.toString() }) : UNREAD,
        recommendation: recsOk ? recommendationOf(recs.data, p.pool, p.tickSpacing) : UNREAD,
      }
    }),
  }
}
