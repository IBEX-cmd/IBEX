import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { formatUnits, getAddress, keccak256, parseUnits, toBytes, toEventSelector, zeroAddress, type Abi, type TransactionReceipt } from 'viem'
import { client, UP_TOKEN } from './chain'
import { FACTS, route, savedKey, SHIPPED_LINK } from './chainfacts'
import {
  ERC20_ABI, fetchBandRecs, fetchDepositBase, fetchEthPrice, fetchIndexStatus, fetchRealPnlInputs, fetchTank, fetchUpPrice,
  fetchVaultPositions, fetchSwapVia, fetchZapPoolState, type SwapCandidate, type SwapVia, fmtApr, fmtNetDay, GAS_BANK_WRITE_ABI, incomeApr,
  DEPOSIT_VAULT, GAS_BANK2, VAULT2, VAULT2_ABI, VAULT2_TARGET, VAULT2_WRITE_ABI,
  canRefreshGauge, LISTING_ABI, loadCommunityPools, fetchPriceCheck, gapLimitPct, hubOf, hasMarketToken, isCuratedToken, isStockPool, netPctDay, PRICE_GAP_BLOCK_PCT, readUntrusted, type PriceCheck, positionAmounts, positionHoldings, priceLabel, pricePrecision, quoteInToken0, shownPrice, shownPriceToTick, tickToPrice, VAULT_ABI, allPools,
  STOP_DEFAULT_BPS, STOP_SLIPPAGE_MAX_BPS, STOP_SLIPPAGE_MIN_BPS,
  STRATEGY_BIDASK, STRATEGY_CURVE, STRATEGY_LIMIT, STRATEGY_SPOT, fetchReplay, type ReplayRead,
  ZAP, ZAP_ABI, ZAP_ROUTER, ZAP_V4, ZAP_V4_ABI, priceChecked, slotAbi,
  type BandProfile, type BandRecs, type PnlBase, type PoolRecs, type RealPnlInputs,
  type VaultPool, type VaultPosition, VAULT_POOLS,
  fetchAccounting, fetchExitWaived, fetchFlowFees, type ClosedPosition, type FlowFees,
  fetchObservedRoom, fetchPoolListed, fetchPriceRequest, OBSERVED_ADAPTER_ABI, V4_OBSERVED_ADAPTER, type ObservedRoom, type PoolListing,
  fetchPaidUntil, fetchParked, fetchReadTank, READ_TANK, READ_TANK_ABI,
} from './vaultdata'
import { usePools, usePoolsAnswered, usePoolsSettled } from './poollist'
import { centeredRange, centredWidth, mintUses, planZap, snapWidth, ZapDeclined } from './zap'
import { chooseSwapPool, planTwoPool, SwapDeclined } from './zap2'
import { fairName, ownSwap, stopSaleCost, type OwnPlan, type OwnSwap } from './v4swap'
import { endTokenChoices } from './zapout'
import { closeIntoOne, PendingSales } from './ZapOutFlow'
import { TxReplaced } from './replaced'
import { centred, CURVE_WEIGHTS, MAX_CURVE_RANGES, previewRanges, recutCostWei, recutGas, TRACK_GAS, SHAPE_BLURB, ShapeGlyph, shapeName, type ShapeRange } from './shapes'
import { WrongNetwork } from './network'
import { allowanceUnderFee, cleanPct, COMMA_LINE, pctInRange, pctText, pctToPrice, pctUnder, readPrice, thousandsComma, type PoolFee } from './stopfee'
import { AccountChanged, confirmedTxs, connect, disconnect, errText, inRun, MOVED_STEP_LINE, WalletMoved, isUserRejection, hasWallet, hasWalletConnect, restore, sendTx, useAccount, useTabState, WATCH_BUTTON, WATCH_LINE, type WalletKind } from './wallet'
import { fetchReferralStats, referralLink, referrerFor, type ReferralStats } from './referral'
import './ibex.css'
// the chart library is its own chunk, fetched the first time a chart opens
const BandChart = lazy(() => import('./BandChart'))
const Simulator = lazy(() => import('./Simulator'))
import { ago, Brand, since } from './ui'
import { isoDay, isStale, openResult, toCsv, type CsvRow, type OpenFigures } from './positions'
import { bandAt, TF_STEP_S } from './replay'
import { amountFits, carriesOn, isRemembered, parseDepositLink, usedLinkHash, walletStep, widthText, type DepositLink, type LinkValues } from './agentlink'
import type { SimBand } from './Simulator'

/** What the form's swap line and buttons work from. On a Uniswap V4 pool the swap runs in the pool itself (`own`,
 *  docs/design_v4_zap.md 3.2), or when that is refused in a curated pool of the same pair (`via`; `thin` says the
 *  floor sits close under the expected fill: the price is moving against the seller and the swap may not go through).
 *  `underPct`: how far the floor is under the fair price, everything counted. */
type FormPlan = Pick<NonNullable<ReturnType<typeof planZap>>, 'sellToken0' | 'amountIn' | 'minOut'>
  & { via?: SwapCandidate; thin?: boolean; own?: OwnPlan; underPct?: number }
/** where a plan's swap runs and which token it sells, to compare the one on the screen with the one worked out at the
 *  click: with both tokens typed a few ticks can turn a small swap round (Auditor nit at 6a6441f) */
const routeOf = (p: FormPlan | null) => (p === null ? '' : `${p.own ? 'own' : p.via ? p.via.pool.poolId : 'pool'}:${p.sellToken0}`)
/** The swap before a V4 deposit: the pool itself; the curated route only when the pool's own swap is refused. When
 *  neither goes, the pool's own reason, which says how much it can take. */
function pickV4(own: OwnSwap | null, via: SwapVia | null, bal0: bigint, bal1: bigint, spacing: number, widthBps: number): [FormPlan | null, string | null] {
  if (own?.state === 'ok') return [{ ...own.plan, own: own.plan }, null]
  if (own?.state === 'fits') return [null, null]
  if (own?.state === 'stop') return [null, own.why]
  const [plan, why] = via ? planVia(via, bal0, bal1, spacing, widthBps) : [null, null]
  return plan ? [plan, null] : [null, own ? own.why : why]
}

/** Slippage floor on the zap's swap leg. 1% is loose enough to survive a
 *  block of drift on these books and tight enough to stop a sandwich. */
const ZAP_SLIPPAGE_BPS = 100

/** topic0 of ERC-20 Transfer, derived rather than pasted as a hex literal. */
const TRANSFER_TOPIC = toEventSelector('Transfer(address,address,uint256)')

const DELAYS = [
  { s: 0, label: 'No delay' }, { s: 300, label: '5 min' }, { s: 900, label: '15 min' },
  { s: 3600, label: '1 hour' }, { s: 14400, label: '4 hours' }, { s: 86400, label: '24 hours' },
]
// the vault's own limits (SnuggleLogic.MAX_REBALANCE_DELAY, vault maxRangeWidthBps);
// expert mode exposes them as they are, nothing narrower (user 2026-09-05:
// "expert mode means expert mode")
const DELAY_MAX_S = 7 * 86400
const WIDTH_MAX_BPS = 24000
/** ETH kept back from any wrap, for gas: a staked curve of four sends with a limit of about 7 million gas, about
 *  0.00021 ETH at 1.5 times a base fee of 0.02 gwei (Checker, 2026-12-16) */
const GAS_DUST = parseUnits(FACTS.gasKeptEth, 18)
/** A typed number: a phone keyboard in a comma locale types "0,5", which
 *  parseUnits rejects — every button then greyed out with no reason (user on
 *  mobile, 2026-09-09). Commas become dots on the way in. */
const num = (s: string) => s.trim().replace(',', '.')

/** Free delay entry: a number and a unit, anything from 0 to the vault's 7-day
 *  ceiling. Presets are for simple mode; here the user types the seconds. */
function DelayField({ s, onChange }: { s: number; onChange: (s: number) => void }) {
  const guess = s > 0 && s % 86400 === 0 ? 86400 : s > 0 && s % 3600 === 0 ? 3600 : 60
  const [unit, setUnit] = useState(guess)
  const [txt, setTxt] = useState(() => String(Number((s / guess).toFixed(4))))
  // follow an external change of `s` (the recommendation seeding the form
  // after mount): the field showed "15 min" while 3600 was submitted (audit
  // 2026-09-07). A value the field itself produced is left alone.
  useEffect(() => {
    const shown = Math.round(Number(txt) * unit)
    if (Number.isFinite(s) && shown !== s) {
      const g = s > 0 && s % 86400 === 0 ? 86400 : s > 0 && s % 3600 === 0 ? 3600 : 60
      setUnit(g); setTxt(String(Number((s / g).toFixed(4))))
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s])
  const apply = (raw: string, u: number) => {
    const t = num(raw)
    setTxt(t); setUnit(u)
    const n = Number(t)
    onChange(Number.isFinite(n) && n >= 0 ? Math.round(n * u) : NaN)
  }
  return (
    <span className="delayfield">
      <input value={txt} inputMode="decimal" onChange={(e) => apply(e.target.value.trim(), unit)} />
      {/* a unit change converts the value (15 min → 0.25 hours), never re-reads it as 15 hours */}
      <select value={unit} onChange={(e) => {
        const u = Number(e.target.value); const n = Number(txt)
        apply(Number.isFinite(n) ? String(Number(((n * unit) / u).toFixed(4))) : txt, u)
      }}>
        <option value={60}>min</option><option value={3600}>hours</option><option value={86400}>days</option>
      </select>
    </span>
  )
}
const delayBad = (s: number) => !Number.isFinite(s) || s < 0 || s > DELAY_MAX_S

const fmt = (v: bigint, dec: number, places = 4) =>
  Number(formatUnits(v, dec)).toLocaleString(undefined, { maximumFractionDigits: places })

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`
/** A 40-hex address in its checksum form whatever casing it arrived in; anything else unchanged. */
const normAddr = (v: string) => (/^0x[a-fA-F0-9]{40}$/.test(v) ? getAddress(v.toLowerCase() as `0x${string}`) : v)

/** Display decimals for a token amount. Only 6-decimal stables read well at
 *  two places; a 2dp cbBTC or WETH amount renders a real position as 0.00
 *  (audit 2026-09-01). */
const showDecs = (decimals: number) => decimals === 6 ? 2 : 5
const fmtN = (v: number, decimals: number) => v.toFixed(showDecs(decimals))

/** Range visual: the band, the live price marker, and how much room is left
 *  on each side. Out-of-range positions show which way they fell out. A shape
 *  draws every range (a curve's shells darkest at the core, a bid-ask's two
 *  flanks, a limit's one side; tails faint) and names its state in the
 *  shape's own words. */
function Range({ tick, p, vp, now, paused = false, stopNote = '' }: { tick: number; p: VaultPosition; vp: VaultPool; now: number
  /** the owner's gas tank is below its floor: the keeper leaves this position alone */
  paused?: boolean
  /** what the stop's floor leaves out: the exit fee on the sale's proceeds, if any */
  stopNote?: string }) {
  const shape = p.ranges?.filter((r) => r.weightBps !== 0)
  const all = p.ranges ?? [{ lower: p.tickLower, upper: p.tickUpper, weightBps: 10_000 }]
  const oLo = Math.min(...all.map((r) => r.lower)), oHi = Math.max(...all.map((r) => r.upper))
  const w = oHi - oLo
  const lo = oLo - w * 0.6, hi = oHi + w * 0.6
  // every word and pixel here is in the SHOWN price's direction (the chart's
  // y-axis): on a pool quoted the other way round (USDG/NVDA reads NVDA in USDG)
  // a higher tick is a lower shown price, so the bar is mirrored and "above"
  // means above on the chart (review 2026-09-09)
  const inv = quoteInToken0(vp)
  const raw = (t: number) => ((t - lo) / (hi - lo)) * 100
  const pct = (t: number) => Math.min(99, Math.max(1, inv ? 100 - raw(t) : raw(t)))
  const inRange = tick >= p.tickLower && tick < p.tickUpper
  const side = (tick < p.tickLower) !== inv ? 'below' : 'above'
  /** Which flank is the bid (holds the quote token, sits under the shown price when
   *  open). With both flanks it is the tick-lower one, mirrored on an inverted
   *  pool; a flank the price fell through is STILL the bid, so side-of-price is
   *  not the test. One flank left after a re-cut: below the tick it is a bid,
   *  above it an ask; holding the price its side is unknown (null). */
  const isBid = (r: { lower: number; upper: number }): boolean | null => {
    if (!shape) return null
    if (shape.length === 2) return (r === shape[0]) !== inv
    if (r.upper <= tick) return !inv
    if (r.lower > tick) return inv
    return null
  }
  // A saved width is the instruction for the NEXT re-mint; the band on screen
  // keeps the edges it was minted with (one tick per bp). After an edit the
  // two differ, and showing only the saved number beside the old band read as
  // "the edit did nothing" (user, 2026-09-08). Name both until they agree.
  const pctOf = (bps: number) => (bps / 100).toFixed(2) + '%'
  const minted = p.tickUpper - p.tickLower
  const pending = !p.ranges && minted !== p.widthBps
  const priceAt = (t: number) => {
    const v = shownPrice(vp, tickToPrice(t, vp.token0.decimals, vp.token1.decimals))
    return v.toLocaleString(undefined, { maximumFractionDigits: pricePrecision(v) })
  }
  const top = shape ? Math.max(...shape.map((r) => r.weightBps / Math.max(1, r.upper - r.lower))) : 1
  const state = ((): { text: string; ok: boolean } => {
    if (!shape) {
      if (inRange) return { text: 'In range', ok: true }
      // the first outside user (2026-09-17) read "repositioning" for seventeen hours while
      // the keeper held for two true reasons the card never named: an empty tank, and a
      // price one step past the edge, where a park re-cut yields the same band
      if (paused) return { text: `Out of range (${side}) · keeper paused: gas tank below its floor`, ok: false }
      const adjacent = tick < p.tickLower ? tick >= p.tickLower - vp.tickSpacing : tick < p.tickUpper + vp.tickSpacing
      if (adjacent) return { text: `Out of range (${side}) · the band already touches the price, so the keeper holds — Edit band → Save and apply now re-centres it`, ok: false }
      return { text: `Out of range (${side}) · repositioning`, ok: false }
    }
    if (p.strategy === STRATEGY_CURVE) {
      if (inRange) return { text: 'In range · core', ok: true }
      const k = shape.findIndex((r) => r.lower <= tick && tick < r.upper)
      if (k > 0) return { text: `Price in shell ${k + 1} · core left, repositioning`, ok: false }
      // every shell on one side of the price: a re-cut already hugged the price with
      // the one token it holds, and it waits there for the price to come back
      const above = shape.every((r) => r.lower > tick), below = shape.every((r) => r.upper <= tick)
      if (above || below) return { text: `shells hug the price from ${above !== inv ? 'above' : 'below'} · waiting for it`, ok: false }
      return { text: `Out of range (${side}) · repositioning`, ok: false }
    }
    if (p.strategy === STRATEGY_BIDASK) {
      const name = (r: { lower: number; upper: number }) => { const b = isBid(r); return b === null ? 'flank' : b ? 'bid' : 'ask' }
      const holding = shape.find((r) => r.lower <= tick && tick < r.upper)
      if (holding) return { text: `${name(holding)} filling`, ok: true }
      if (shape.length === 2) {
        // the price outside both flanks went through one of them: it has converted
        if (tick < shape[0].lower) return { text: `${name(shape[0])} filled · repositioning`, ok: false }
        if (tick >= shape[1].upper) return { text: `${name(shape[1])} filled · repositioning`, ok: false }
        return { text: 'Both sides open', ok: true }
      }
      // one flank left: the other converted and was re-cut into this one
      return { text: isBid(shape[0]) ? 'Bid open · ask filled' : 'Ask open · bid filled', ok: true }
    }
    // limit: sellSide is the contract's side (token0 in, above the price in
    // ticks); the crossing edge is a tick, so the fill price is orientation-proof
    const r = shape[0]
    const sell = !!p.sellSide
    const crossed = sell ? tick >= r.upper : tick < r.lower
    const filling = r.lower <= tick && tick < r.upper
    const expired = !!p.expiry && now > p.expiry
    const fillAt = priceAt(sell ? r.upper : r.lower)
    if (expired) return { text: 'Expired · the keeper settles it to your wallet (from your V2 gas tank)', ok: false }
    if (crossed) return { text: p.closeOnFill ? 'Filled · the keeper settles it to your wallet (from your V2 gas tank)' : 'Filled · cancel to settle', ok: true }
    if (filling) return { text: `Filling · done at ${fillAt}`, ok: true }
    return { text: `Resting · fills at ${fillAt}`, ok: true }
  })()
  const expiresIn = p.strategy === STRATEGY_LIMIT && p.expiry ? (p.expiry - now > 0 ? `Expires in ${fmtDur(p.expiry - now)}` : 'Expired') : null
  return (
    <div className="rangewrap">
      <div className="range">
        {all.map((r, i) => {
          const tail = r.weightBps === 0
          const dens = tail ? 0 : (r.weightBps / Math.max(1, r.upper - r.lower)) / top
          // red = holds the base token (an ask, or a sell of the base); green = holds the quote
          const ask = p.strategy === STRATEGY_BIDASK ? isBid(r) === false : p.strategy === STRATEGY_LIMIT ? !!p.sellSide !== inv : false
          const a = pct(r.lower), b = pct(r.upper)
          return <div key={i} className={`band ${tail ? 'tail' : ask ? 'ask' : ''}`}
            style={{ left: `${Math.min(a, b)}%`, width: `${Math.abs(b - a)}%`, ...(p.ranges ? { opacity: tail ? 0.25 : 0.3 + 0.5 * dens } : {}) }} />
        })}
        <div className={`mark ${inRange ? 'in' : 'out'}`} style={{ left: `${pct(tick)}%` }} />
      </div>
      <div className="rangemeta">
        <span className={state.ok ? 'ok' : 'warn'}>{state.text}</span>
        <span className="dim">
          {pending
            ? <>Band {pctOf(minted)} (minted) · next rebalance {pctOf(p.widthBps)}</>
            : <>{p.strategy === STRATEGY_CURVE && shape?.length !== 1 ? 'Core width' : p.strategy === STRATEGY_BIDASK ? 'Flank width' : p.strategy === STRATEGY_LIMIT ? 'Order width' : 'Width'} {pctOf(p.widthBps)}</>}
          {p.strategy === STRATEGY_CURVE && shape && <> · {shape.length} shell{shape.length === 1 ? '' : 's'}</>}
          {p.strategy !== STRATEGY_LIMIT && <>{' · '}delay {p.delaySec ? `${p.delaySec / 60}m` : 'none'}</>}
          {expiresIn && <>{' · '}{expiresIn}</>}
          {p.stop && (() => {
            const guardsToken0 = p.stop.sellToken0 ?? !!p.sellSide
            const out = guardsToken0 ? vp.token1.symbol : vp.token0.symbol
            const word = p.strategy === STRATEGY_LIMIT ? 'stop' : 'panic sell'
            // a plain band's panic sell also as a percentage under the band as it stands now (the owner, 2026-12-31);
            // nothing when the band has since moved below it
            const shownOf = (t: number) => shownPrice(vp, tickToPrice(t, vp.token0.decimals, vp.token1.decimals))
            const under = p.strategy === STRATEGY_SPOT && !p.ranges
              ? pctText(pctUnder(shownOf(inv ? p.tickUpper + vp.tickSpacing : p.tickLower - vp.tickSpacing), shownOf(p.stop.tick))) : ''
            return <span title={`If ${stopPrices(vp)} ${vp.venue === 'v4' ? 'all' : 'both'} pass this, the keeper closes the position and sells what it holds to ${out}, never for more than ${p.stop.slippageBps / 100}% under the fair price${stopNote ? '.' + stopNote : ''}`}>
              {' · '}{word} at {priceAt(p.stop.tick)}{under && <> ({under}% under the band)</>} → {out} (within {p.stop.slippageBps / 100}%)</span>
          })()}
        </span>
      </div>
    </div>
  )
}

/** "3h 20m", "2d 4h" */
function fmtDur(s: number): string {
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m`
  return `${Math.floor(s / 86400)}d ${Math.round((s % 86400) / 3600)}h`
}

/** localStorage that cannot throw: a browser blocking site data throws on the
 *  accessor itself, which inside a useState initialiser blanked the page
 *  (audit 2026-09-07). Absent storage reads as absent, writes are dropped. */
export const lsGet = (k: string): string | null => { try { return localStorage.getItem(k) } catch { return null } }
export const lsSet = (k: string, v: string) => { try { localStorage.setItem(k, v) } catch { /* fine */ } }
const lsDel = (k: string) => { try { localStorage.removeItem(k) } catch { /* fine */ } }

/** `step` renames the busy label mid-flow: a deposit is several signatures, and a label
 *  stuck on the first one ("zapping…") hid which prompt the wallet was holding (user, 2026-09-10). */
type Runner = (label: string, fn: (step: (label: string) => void) => Promise<unknown>) => Promise<boolean>

/** The deposit form writes to the diamond (V1 closed out 2026-11-25). */
const DEPOSIT_ABI = VAULT2_WRITE_ABI
/** Per-card state key. Kept as "v2:<id>" (the format from when V1 and V2 cards shared
 *  the board) because it is also part of the PnL cache key: existing caches stay valid. */
const pk = (p: VaultPosition) => `v2:${p.id}`
/** an exchange's name as the pools page says it: a pair can be listed on more than one */
const VENUE_LABEL: Record<VaultPool['venue'], string> = { up: 'up.', uni: 'Uniswap V3', v4: 'Uniswap V4' }
/** Whether a position's emissions-or-fees choice is known: only when the
 *  stakingEnabled read succeeded (gate 2 2026-09-17). */
const choiceKnown = (p: VaultPosition) => p.stakingEnabled !== undefined

/** One keeper move per shape, as the tank card prices it: a band re-centre, a
 *  three-shell curve re-cut, a bid-ask flank re-cut, a limit settlement — the
 *  form's defaults, from the same model as the form's own cost line (shapes.tsx,
 *  fork rehearsal 2026-09-09). Lived on the board's cards 2026-09-10/11; moved
 *  here because the card was getting messy (user). */
const SHAPE_MOVES: [string, number, number][] = [
  ['band', STRATEGY_SPOT, 1], ['curve', STRATEGY_CURVE, 3], ['bid-ask', STRATEGY_BIDASK, 2], ['limit', STRATEGY_LIMIT, 1],
]
/** A small ETH amount with digits that mean something: four decimals from 0.001 up, two
 *  significant digits below (0.000034, never 0.0000), nothing in exponent form. */
const fmtEthCost = (eth: number) => {
  if (!(eth > 0)) return '0'
  if (eth >= 0.01) return eth.toFixed(3)
  if (eth >= 0.001) return eth.toFixed(4)
  return eth.toFixed(Math.min(18, 1 - Math.floor(Math.log10(eth))))
}
const fmtMove = (wei: bigint, ethUsd: number | null) => {
  const eth = Number(wei) / 1e18
  if (ethUsd == null) return `${fmtEthCost(eth)} ETH`
  const usd = eth * ethUsd
  // under half a cent it would round to 0¢: say so
  return usd >= 1 ? `$${usd.toFixed(2)}` : usd >= 0.005 ? `${Math.round(usd * 100)}¢` : 'under 1¢'
}

// ---------- the read tank of observed pools (docs/design_observed_read_tank.md; wording: the owner's decision 5, 2026-12-07) ----------

type ReadTank = { balance: bigint; poolRate: bigint }
/** the reader's WARM_S: the reads a request buys a pool with no paid position (up_keeper/observer_reader.py) */
const OBSERVED_WARM_S = 1800
const READ_SHORT = 'Your read tank is empty: IBEX does not rebalance this position, and you can\u2019t add money here until you top it up. You can always withdraw.'

/** A wallet's read tank and the daily rate, read every half minute; null with no tank deployed or no answer yet. */
function useReadTank(who: `0x${string}` | null | undefined, tick = 0): ReadTank | null {
  const [rt, setRt] = useState<ReadTank | null>(null)
  useEffect(() => {
    setRt(null)
    if (!READ_TANK || !who) return
    let live = true
    const read = () => fetchReadTank(who).then((r) => { if (live && r) setRt(r) })
    read()
    const t = setInterval(read, 30_000)
    return () => { live = false; clearInterval(t) }
  }, [who, tick])
  return rt
}

/** whether a read tank holds less than one pool's day: the site then takes no new money and offers no rebalance on an
 *  observed pool (a tank not read yet does not block: nothing on chain ties the vault to it) */
/** the days typed, as a whole number of at most ten years (a longer entry must not reach BigInt as Infinity) */
const readDaysOf = (s: string) => BigInt(Math.min(3650, Math.max(0, Math.floor(Number(s) || 0))))
const readShort = (rt: ReadTank | null) => rt !== null && rt.poolRate > 0n && rt.balance < rt.poolRate

/** The deposit form's line on an observed pool: the day's price reads, the tank, and how many days to add. */
function ReadTankLine({ rt, days, setDays, add }: { rt: ReadTank | null; days: string; setDays: (s: string) => void; add: bigint }) {
  if (!READ_TANK) return null
  if (rt === null) return <div className="deprow"><p className="dim">Reading your read tank…</p></div>
  if (rt.poolRate === 0n) return null
  const n = Number(rt.balance / rt.poolRate)
  return (
    <div className="deprow">
      <p>
        Price reads: while this pool is read, IBEX reads its price a few times a minute, and without the reads it cannot rebalance your
        position. They cost about {fmtEthCost(Number(rt.poolRate) / 1e18)} ETH a day for the whole pool, split equally between
        the positions in it that are paying for reads: the first position in a pool pays all of it for its first day. You pay from your read tank, ETH you keep with IBEX for
        this (balance {fmtEthCost(Number(rt.balance) / 1e18)} ETH, about {n.toLocaleString()} day{n === 1 ? '' : 's'} if you pay the whole pool&apos;s cost alone).
        Add: <input value={days} onChange={(e) => setDays(e.target.value.replace(/[^0-9]/g, ''))} inputMode="numeric"
                    aria-label="days of price reads to add" maxLength={4} style={{ width: '4em' }} /> days
        {add > 0n ? <>: about {fmtEthCost(Number(add) / 1e18)} ETH, sent to your read tank in a transaction of its own before the deposit{Number(days) > 0 ? '' : ' (one day is the least)'}.</> : '.'}
      </p>
      <p className="dim">Only this wallet can take it back, any time, on the Dashboard. Price reads are charged from a pool&apos;s first day after listing too.
        IBEX reads this pool every day while a position in it pays for its reads.</p>
    </div>
  )
}

/** "Reads paid until" on a position in an observed pool. */
function ReadsPaid({ id }: { id: bigint }) {
  const [until, setUntil] = useState<number | null>(null)
  useEffect(() => {
    let live = true
    const read = () => fetchPaidUntil(id).then((u) => { if (live && u !== null) setUntil(u) })
    read()
    const t = setInterval(read, 60_000)
    return () => { live = false; clearInterval(t) }
  }, [id])
  if (!READ_TANK || until === null || until === 0) return null
  return <span className="dim depnote">Reads paid until {whenLocal(until)}</span>
}

/** A position the keeper has parked says so on its card (owner's wording, 2026-12-08). */
function ParkedNote({ id }: { id: bigint }) {
  const [floor, setFloor] = useState<number | null>(null)
  useEffect(() => {
    let live = true
    const read = () => fetchParked().then((m) => { if (live) setFloor(m.get(id.toString()) ?? null) })
    read()
    const t = setInterval(read, 120_000)
    return () => { live = false; clearInterval(t) }
  }, [id])
  if (floor === null) return null
  const f = Number.isInteger(floor) ? floor.toString() : floor.toFixed(2)
  return (
    <div className="wrapnote">
      Too small for the keeper. This position is worth less than {f} dollars, so the keeper does not rebalance it and
      does not run its stop or limit order. Add funds to bring it back, or withdraw any time.
    </div>
  )
}

/** The read tank: its balance, top up and withdraw (only the wallet it was paid in for). */
function ReadTankCard({ owner, isOwner, run, busy, show }: {
  owner: `0x${string}`; isOwner: boolean; run: Runner; busy: string; show: boolean
}) {
  const [tick, setTick] = useState(0)
  const rt = useReadTank(owner, tick)
  const [days, setDays] = useState('30')
  if (!READ_TANK || rt === null || (!show && rt.balance === 0n)) return null
  const n = rt.poolRate > 0n ? Number(rt.balance / rt.poolRate) : null
  const add = rt.poolRate * readDaysOf(days)
  return (
    <div className={`tank ${readShort(rt) ? 'empty' : ''}`}>
      <div className="tankhead">
        <span className="lbl">Read tank</span>
        {readShort(rt) ? <span className="bad">Empty</span> : n !== null && <span className="ok">About {n.toLocaleString()} day{n === 1 ? '' : 's'}</span>}
      </div>
      <div className="tankmeta">
        <span>{fmtEthCost(Number(rt.balance) / 1e18)} ETH</span>
        <span className="dim">Price reads on observed pools{rt.poolRate > 0n && <>: about {fmtEthCost(Number(rt.poolRate) / 1e18)} ETH a day, shared by the positions in each pool</>}</span>
      </div>
      {readShort(rt) && <span className="warn depnote">{READ_SHORT}</span>}
      {isOwner && (
        <div className="tankact">
          <input value={days} onChange={(e) => setDays(e.target.value.replace(/[^0-9]/g, ''))} inputMode="numeric" maxLength={4} aria-label="days of price reads to add" /> days
          <button className="act" disabled={!!busy || add === 0n}
            onClick={() => run('Topping up the read tank', () => sendTx({
              address: READ_TANK!, abi: READ_TANK_ABI, functionName: 'depositFor', args: [owner], value: add,
            })).then(() => setTick((x) => x + 1))}>Top up</button>
          <button className="act ghosted" disabled={!!busy || rt.balance === 0n}
            onClick={() => run('Withdrawing the read tank', async () => {
              const live = await fetchReadTank(owner)      // the shown balance can be half a minute old
              if (!live || live.balance === 0n) throw new Error('Read tank already empty')
              return sendTx({ address: READ_TANK!, abi: READ_TANK_ABI, functionName: 'withdraw', args: [live.balance] })
            }).then(() => setTick((x) => x + 1))}>Withdraw</button>
          <span className="dim">Only this wallet can take it back.</span>
        </div>
      )}
    </div>
  )
}

/** The keeper gas tank on the V2 gas bank. */
function TankCard({ tank, owner, isOwner, run, busy, bank = GAS_BANK2, label = 'Keeper gas', baseFee = null, ethUsd = null }: {
  tank: { balance: bigint; floor: bigint; active: boolean } | null
  owner: `0x${string}`; isOwner: boolean; run: Runner; busy: string
  bank?: `0x${string}`; label?: string
  /** today's basefee and ETH price: with them the V2 card prices one move per shape */
  baseFee?: bigint | null; ethUsd?: number | null
}) {
  // a shape re-cut is 4–5M gas, so the suggested top-up is sized for several
  const [amt, setAmt] = useState('0.01')
  if (!tank) return null
  const bal = Number(formatUnits(tank.balance, 18))
  const floor = Number(formatUnits(tank.floor, 18))
  const pct = Math.min(100, (bal / (floor * 4)) * 100)
  const topUp = () => run(`Topping up ${amt} ETH`, () => sendTx({
    address: bank, abi: GAS_BANK_WRITE_ABI, functionName: 'depositGas',
    args: [owner], value: parseUnits(amt, 18),
  }))
  return (
    <div className={`tank ${tank.active ? '' : 'empty'}`}>
      <div className="tankhead">
        <span className="lbl">{label}</span>
        <span className={tank.active ? 'ok' : 'bad'}>{tank.active ? 'Keeping active' : 'Keeping paused'}</span>
      </div>
      <div className="tankbar"><div className="fill" style={{ width: `${pct}%` }} /></div>
      <div className="tankmeta">
        <span>{bal.toFixed(5)} ETH</span>
        <span className="dim">Floor {floor.toFixed(3)} · charged per action, withdraw any time{baseFee == null && ' · a shape re-cut uses 4–5 million gas: keep enough for several'}</span>
      </div>
      {baseFee != null && (
        <div className="tankmoves dim"
          title="What one keeper move charges this tank at today's basefee, per shape: a band re-centre, a three-shell curve re-cut, a bid-ask flank re-cut, a limit-order settlement. From the same model as the deposit form's cost line; a busy block can double it. Keep several moves' worth in the tank.">
          One keeper move at today's gas · {SHAPE_MOVES.map(([name, st, n], i) => (
            <span key={name}>{i > 0 && ' · '}{name} <em>{fmtMove(recutCostWei(recutGas(st, n), baseFee), ethUsd)}</em></span>
          ))}
        </div>
      )}
      {isOwner && (
        <div className="tankact">
          <input value={amt} onChange={(e) => setAmt(num(e.target.value))} inputMode="decimal" />
          <button className="act" disabled={!!busy} onClick={topUp}>Top up</button>
          <button className="act ghosted" disabled={!!busy || tank.balance === 0n}
            onClick={() => run('Withdrawing tank', async () => {
              const live = await fetchTank(owner, bank)  // displayed balance can be 20s stale
              if (live.balance === 0n) throw new Error('Tank already empty')
              return sendTx({
                address: bank, abi: GAS_BANK_WRITE_ABI, functionName: 'withdrawGas', args: [live.balance],
              })
            })}>Withdraw all</button>
        </div>
      )}
    </div>
  )
}

const PROFILE_ORDER = ['conservative', 'balanced', 'aggressive'] as const

/** Normal-mode band picker: three profiles computed from recorded pool
 *  behaviour, honest numbers included (negatives show as negatives). */
function ProfileCards({ recs, sel, onSel }: {
  recs: PoolRecs; sel: string | null; onSel: (k: string, p: BandProfile) => void
}) {
  // Two cards that differ only in the delay say the same thing when the band
  // never re-cuts (SHROOM 2026-10-03: both profiles on the widest width, 0
  // rebalances — the owner read two identical cards as a glitch). One card
  // then, under the balanced name, and a line on why there are fewer than three.
  const { balanced: b, aggressive: a, conservative: c } = recs.profiles
  const merged = !!(b && a && a.width_bps === b.width_bps && a.rebal_per_day === b.rebal_per_day && a.est_net_pct_day === b.est_net_pct_day)
  const shown = PROFILE_ORDER.filter((k) => recs.profiles[k] && !(merged && k === 'aggressive'))
  const why: string[] = []
  if (recs.trend && recs.trend.hours >= 1) {
    const days = recs.trend.hours / 24
    why.push(`The price moved ${Math.abs(recs.trend.move_pct).toFixed(0)}% in ${days >= 1.5 ? `${days.toFixed(0)} days` : `${recs.trend.hours.toFixed(0)} hours`} (${recs.trend.dvol_pct.toFixed(0)}%/day)`)
  }
  // conservative is the WIDER band (band_recommend: wider than balanced, ≤ 2 re-cuts/day,
  // and it must hold up net of IL); when balanced already sits at the widest width
  // allowed, or no wider band held up, there is none to show
  if (!c && b) why.push('Balanced is already the widest band that held up after impermanent loss, so there is no conservative card')
  // the aggressive card alone: no calmer width qualified (AI/USDG 2026-10-05: one lone AGGRESSIVE card read as a glitch)
  if (!b && !c && a) why.push('No calmer band held up over that window, so only the aggressive one is shown. Check its daily return before you use it')
  if (merged) why.push('Balanced and aggressive land on the same band — one card')
  return (
    <>
    <div className="profiles">
      {shown.map((k) => {
        const pr = recs.profiles[k]
        if (!pr) return null
        const d = DELAYS.find((x) => x.s === pr.delay_s)
        return (
          <button key={k} type="button" className={`profile ${sel === k ? 'sel' : ''}`} onClick={() => onSel(k, pr)}>
            <span className="pname">{k}</span>
            {/* The APR is gross income (fees + emissions) the recorder measured
                for this band, annualised — before impermanent loss and gas, and
                today's rate rather than a forecast (docs: Bands and width).
                est_net_pct_day (fees + emissions − IL, rebalances included via
                the path the position took; the park policy never swaps, so no
                swap-cost term) follows since 2026-09-06 as a daily rate, never
                annualised: a few days of IL do not extrapolate. */}
            <span className="dim pmeta">
              {(pr.width_bps / 100).toFixed(1)}% wide · {d ? d.label : `${pr.delay_s}s`} delay ·{' '}
              {pr.rebal_per_day.toFixed(1)} rebal/day · {pr.in_range_pct.toFixed(0)}% in range
              {pr.gas_usd_day != null && <> · ≈${pr.gas_usd_day < 0.01 ? '0' : pr.gas_usd_day.toFixed(pr.gas_usd_day >= 10 ? 0 : 2)}/day gas</>}
              {incomeApr(pr) != null && <> · ≈{fmtApr(incomeApr(pr)!)} APR income</>}
              {netPctDay(pr) != null && <span title="What this band netted per day over the recorded window, after impermanent loss with its rebalances included, against holding. Keeper gas and IBEX's entry and exit fees are not in it."> · {fmtNetDay(netPctDay(pr)!)} daily return</span>}
            </span>
          </button>
        )
      })}
    </div>
    {shown.length < PROFILE_ORDER.length && why.length > 0 && <div className="dim profilewhy">{why.join('. ')}.</div>}
    </>
  )
}

// unread0 / unread1: that token's balance could not be read (a community token whose balanceOf
// failed or timed out), so t0 / t1 is a stand-in 0, not a balance
interface Balances { eth: bigint; t0: bigint; t1: bigint; unread0?: boolean; unread1?: boolean }

/** New-position form. Fill one side for a single-sided deposit, both for a
 *  classic centered deposit. Approvals run first, in the same click. */
/** The vault's fees for a wallet, read live (see fetchFlowFees). null until the read lands. */
function useFlowFees(owner?: `0x${string}` | null): [FlowFees | null, () => Promise<FlowFees>] {
  const [f, setF] = useState<FlowFees | null>(null)
  // re-read on the dashboard's own 20 s beat: a tab left open across a fee change must not
  // keep the old terms (Auditor, 2026-11-25). A failed re-read keeps the last real answer,
  // marked unconfirmed so a close can say so (a deposit is refused outright, sameEntryFee).
  const read = useCallback(async () => {
    const v = await fetchFlowFees(owner)
    setF((was) => (v.known || !was ? v : { ...was, unconfirmed: true }))
    return v
  }, [owner])
  useEffect(() => {
    let on = true
    setF(null)
    const go = () => { fetchFlowFees(owner).then((v) => { if (on) setF((was) => (v.known || !was ? v : { ...was, unconfirmed: true })) }).catch(() => {}) }
    go()
    const t = setInterval(go, 20_000)
    return () => { on = false; clearInterval(t) }
  }, [owner])
  return [f, read]
}
/** The fee a wallet is charged, as a rate: 0 when exempt (said nowhere: an exempt wallet simply
 *  sees no fee line). */
const charged = (f: FlowFees | null, side: 'entryBps' | 'exitBps') => (f && f.known && !f.exempt ? f[side] : 0)
/** Before a deposit or an add is sent: read the fees again, and stop if the entry fee is not the
 *  one the form was showing — or if the vault did not answer, since the form keeps its last
 *  known terms and would not say so (Checker, 2026-11-26). Nothing has been sent at that
 *  point, and a deposit can always wait; no withdrawal goes through here. */
async function sameEntryFee(shown: FlowFees | null, reread: () => Promise<FlowFees>) {
  const now = await reread()
  if (!now.known) throw new Error('Could not confirm the vault\'s fees just now. Nothing was sent — press again in a moment.')
  const a = charged(shown, 'entryBps'), b = charged(now, 'entryBps')
  if (a !== b) throw new Error(`The vault's entry fee is ${bpsPct(b)}% now — this form was showing ${a ? bpsPct(a) + '%' : 'none'}. Nothing was sent. Check the form, then press again.`)
}
/** What a stop or panic sell leaves out when it promises a floor under the fair price: the exit
 *  fee comes off the proceeds after it. Empty when the vault charges none. */
const stopFeeNote = (f: FlowFees | null) =>
  !f ? '' : !f.known ? ' An exit fee, if the vault charges one, then comes off what the sale pays you.'
    : charged(f, 'exitBps') > 0 ? ` The ${bpsPct(f.exitBps)}% exit fee then comes off what the sale pays you.` : ''
const bpsPct = (bps: number) => (bps / 100).toFixed(bps % 100 ? 2 : 0)
/** Referrals pay out of the performance fee: with that fee at 0 there is nothing to pay, so the
 *  app stops offering links (the card goes). A deposit through an existing link still names
 *  its referrer. Not read yet, or unreadable = no card either: since the performance fee went to
 *  0 (2026-11-26) the card must not flash a link while the fees load (Verify, 44f5e62). */
const referralsOff = (f: FlowFees | null) => !(f && f.known && f.perfBps > 0)

/** Referrals (2026-09-06): the viewed wallet's link, who referred it (from
 *  the vault itself), the wallets whose first deposit named it, and what the
 *  vault has paid it as referrer, per token. Read-only — the only write is the
 *  referrer passed on a first deposit (DepositForm). */
function ReferralCard({ owner, isOwner }: { owner: `0x${string}`; isOwner: boolean }) {
  const [st, setSt] = useState<ReferralStats | 'loading' | 'error'>('loading')
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    let dead = false
    setSt('loading')
    fetchReferralStats(owner).then((s) => { if (!dead) setSt(s) }).catch(() => { if (!dead) setSt('error') })
    return () => { dead = true }
  }, [owner])
  const link = referralLink(owner)
  const copy = () => {
    navigator.clipboard?.writeText(link).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) }).catch(() => {})
  }
  const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`
  const s = typeof st === 'string' ? null : st
  return (
    <div className="tank refcard">
      <div className="tankhead">
        <span className="lbl">Referrals</span>
        {s && (
          <span className="dim">
            {s.feeBps > 0
              ? <>A referrer receives {(Math.min(s.shareBps, s.feeBps) / 100).toFixed(Math.min(s.shareBps, s.feeBps) % 100 ? 2 : 0)}% of the referred positions&apos; earnings
                  {' '}— {Math.round((Math.min(s.shareBps, s.feeBps) / s.feeBps) * 100)}% of the {(s.feeBps / 100).toFixed(0)}% fee, paid in kind to the wallet; the referred earnings are unchanged</>
              : <>Referrals pay nothing: they were paid out of the performance fee, and the vault charges none</>}
          </span>
        )}
      </div>
      {isOwner && (
        <div className="tankact refrow">
          <code className="reflink" title="Your referral link: a wallet with no referrer yet that opens IBEX through it and then deposits names you as referrer, permanently">{link}</code>
          <button className="act" onClick={copy}>{copied ? 'Copied' : 'Copy link'}</button>
        </div>
      )}
      <div className="tankmeta">
        {st === 'loading' && <span className="dim">Reading referrals…</span>}
        {st === 'error' && <span className="dim">Referral data unavailable right now</span>}
        {s && (
          <>
            <span>
              {s.referred.length === 0 ? 'No wallets referred yet'
                : `${s.referred.length} wallet${s.referred.length === 1 ? '' : 's'} referred`}
              {' · '}
              {s.paid.length === 0 ? 'Nothing paid yet'
                : <>Paid: {s.paid.map((p, i) => (
                    <span key={p.token}>{i ? ' · ' : ''}{Number(formatUnits(p.amount, p.decimals)).toLocaleString(undefined, { maximumFractionDigits: 4 })} {p.symbol}</span>
                  ))}</>}
            </span>
            <span className="dim" title={s.referredBy ?? undefined}>
              {s.referredBy ? `Referred by ${short(s.referredBy)}` : 'No referrer on this wallet · set once, by a deposit made through a referral link'}
            </span>
          </>
        )}
      </div>
    </div>
  )
}

function DepositForm({ vp, account, balances, recs, recAge, expert, onExpert, run, busy, status, onDone, onPreview, tank2, priceInfo, link, onLinkUsed, startBand }: {
  vp: VaultPool; account: `0x${string}`; balances: Balances | null
  recs: PoolRecs | null; recAge: string; expert: boolean; onExpert: (b: boolean) => void
  run: Runner; busy: string; status: string; onDone: () => void
  /** the shape about to be minted, for the pool's chart (null = nothing to draw) */
  onPreview?: (r: ShapeRange[] | null) => void
  /** the V2 gas tank, when V2 takes the deposit: the form says so, and whether it is funded */
  tank2?: { balance: bigint; floor: bigint; active: boolean } | null
  /** for the cost line: token1 per token0, dollars per token1 (null = unpriced), dollars per ETH, the chain's basefee */
  priceInfo?: { price: number; usd1: number | null; ethUsd: number | null; baseFee: bigint | null }
  /** values a filled-in link types into this form as it opens (docs/design_agent_links.md, section 4). A link
   *  only types: it ticks nothing, presses nothing, and every check below runs on what it typed */
  link?: LinkValues | null
  /** told once, as the form that shows a link's values mounts: the values are used up */
  onLinkUsed?: () => void
  /** the recommended band pressed on the pool page: the form starts on it instead of on balanced */
  startBand?: string | null
}) {
  // what the link typed, kept to say so above the form while those values still stand
  const [linked] = useState<LinkValues | null>(link ?? null)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (linked) onLinkUsed?.() }, [])
  const [v0, setV0] = useState(linked?.a0 ?? '')
  const [v1, setV1] = useState(linked?.a1 ?? '')
  // a community pool takes no deposit from this form until the visitor has ticked, once per pool
  // and browser, that nobody at IBEX reviewed it
  const ackKey = savedKey(`ibex.community.ack.${vp.poolId.toLowerCase()}`)
  const [ack, setAck] = useState(() => lsGet(ackKey) === '1')
  // ...nor while its price is far from the market, or could not be compared with it: the vault
  // prices a pool only against itself, so a pool created at a made-up price would sell the
  // deposit to its creator at that price (Auditor pass 2). Re-read every half minute.
  const [priceCheck] = usePriceCheck(vp)
  // a link's width arrives as a typed width does: the visitor's own, with no profile card chosen
  const [widthPct, setWidthPct] = useState(linked?.w !== undefined ? widthText(linked.w) : '2')
  const [own, setOwn] = useState(linked?.w !== undefined)   // simple mode: a typed width instead of a profile card (user, 2026-09-29)
  const [delay, setDelay] = useState(linked?.d ?? 900)
  const [auto, setAuto] = useState(true)
  const [comp, setComp] = useState(true)
  // the emissions-or-fees choice on a gauged pool (V2, 2026-09-16): staked = UP emissions,
  // unstaked = the pool's swap fees. Emissions by default; the line under it says which
  // side the recorder measured higher for this band
  const [stake, setStake] = useState(true)
  // an empty V2 tank: the first deposit click flashes the tank block with a top-up instead
  // of sending (the first outside user deposited into an empty tank and the keeper held
  // for seventeen hours, 2026-09-17); the second click deposits anyway
  const [tankNudged, setTankNudged] = useState(false)
  // the read tank, on an observed pool: days of reads to add with the deposit (at least what one day needs)
  const [readDays, setReadDays] = useState('30')
  const [readTick, setReadTick] = useState(0)
  const readTank = useReadTank(vp.observed ? account : null, readTick)
  // the days asked were paid in by an earlier click of this form whose deposit then failed: a retry tops up only what
  // one day needs, never the days again (Checker LOW at 39d3114). Cleared by a deposit that lands or a new number of days
  const readsPaid = useRef(false)
  useEffect(() => { readsPaid.current = false }, [readDays, vp])
  // also at the edit itself, so the render that follows already shows the new days' figure (Checker nit at ca372a3)
  const editReadDays = (s: string) => { readsPaid.current = false; setReadDays(s) }
  const payReads = async (step: (s: string) => void) => {
    if (!vp.observed || !READ_TANK) return
    const live = await fetchReadTank(account)
    if (!live) throw new Error('Your read tank could not be read just now. Try again in a moment. Nothing was sent.')
    if (live.poolRate === 0n) return
    let add = readsPaid.current ? 0n : live.poolRate * readDaysOf(readDays)
    if (live.balance + add < live.poolRate) add = live.poolRate - live.balance    // the first day at the least
    if (add === 0n) return
    step('Read tank · confirm in your wallet')
    await sendTx({ address: READ_TANK, abi: READ_TANK_ABI, functionName: 'depositFor', args: [account], value: add },
                 { from: account, onSent: () => { readsPaid.current = true; step('Read tank top-up sent · waiting for it to confirm') } })
    readsPaid.current = true
    setReadTick((x) => x + 1)      // the line shows the tank as it is now, not half a minute old
  }
  // what the deposit will pay into the read tank (as payReads works it out), for the form's line and its hold
  const readAdd = (() => {
    if (!vp.observed || !readTank || readTank.poolRate === 0n) return 0n
    let add = readsPaid.current ? 0n : readTank.poolRate * readDaysOf(readDays)
    if (readTank.balance + add < readTank.poolRate) add = readTank.poolRate - readTank.balance
    return add
  })()
  const [tankAmt, setTankAmt] = useState('0.01')
  const needTank = !!tank2 && !tank2.active
  const nudge = () => { if (needTank && !tankNudged) { setTankNudged(true); return true } return false }
  // the referrer, read ONCE per form mount: what the form shows is what every submit
  // path signs, even if another tab stored a different ?ref= meanwhile (gate 2 2026-09-17)
  const ref = useMemo(() => referrerFor(account), [account])
  // the fees this deposit will pay, from the vault. The referrer is still named on a first
  // deposit after referrals stop paying (owner, 2026-11-25): the record is what lets a
  // partner be rewarded by hand
  const [fees, rereadFees] = useFlowFees(account)
  const [profile, setProfile] = useState<string | null>(null)
  const [zapOn, setZapOn] = useState(true)
  const [pool, setPool] = useState<{ tick: number; at: number; feePips: number; liquidity: number } | null>(null)
  // a Uniswap V4 pool: the curated pools of its pair a swap can go through, re-read with the tick
  const [via, setVia] = useState<SwapVia | null>(null)
  // ...and the swap in the pool itself, quoted for the amounts and the band it is keyed to; 'failed': a read failed
  const [ownQ, setOwnSwap] = useState<{ key: string; swap: OwnSwap | 'failed' } | null>(null)
  // shapes (leg D): expert mode only, V2 only; simple mode always mints spot
  const [shape, setShape] = useState<number>(STRATEGY_SPOT)
  const [shells, setShells] = useState(3)
  // limit: the user's side is "sell the base token above the price" or "buy it
  // below", in the SHOWN price's direction. The contract's Side.Sell is token0
  // in, above the price in ticks — the same thing unless the pool is quoted the
  // other way round (USDG/NVDA shows NVDA in USDG: the base is token1), when
  // "sell the base above" is the contract's Buy (review 2026-09-09)
  const [sell, setSell] = useState(true)
  const inv = quoteInToken0(vp)
  const contractSell = sell !== inv
  const base = inv ? vp.token1 : vp.token0, quote = inv ? vp.token0 : vp.token1
  const [closeOnFill, setCloseOnFill] = useState(true)
  const [expiryH, setExpiryH] = useState('')      // limit: hours from now, blank = none
  // limit, sell side: the stop (cut 2026-10-03) — a price, in the shown orientation, below
  // which the keeper closes the order and sells what it holds back to the quote token,
  // allowing up to `stopSlip` % under the fair (TWAP) price. Blank = no stop.
  const [stopPrice, setStopPrice] = useState('')
  // no stop and no panic sell on an observed pool: the vault has no route to sell through there (setStop reverts
  // StopNotConfigured), by the owner's decision of 2026-12-16 (docs/design_v4_stop.md, section 8)
  const stopsHere = !vp.observed
  // on a Uniswap V4 pool the vault judges a stop by the curated price too, and refuses one that price is past already
  const marketTick = vp.venue === 'v4' && priceCheck?.state === 'ok' ? priceCheck.midTick ?? null : null
  const [stopSlip, setStopSlip] = useState('3')
  const stopTick = stopPrice !== '' ? shownPriceToTick(vp, readPrice(stopPrice)) : null
  const stopSlipBps = Math.round(Number(stopSlip || '0') * 100)
  // the diamond's own rules, mirrored so the form can say so before a signature: the stop
  // sits on the far side of the order from the fill (below the price for a sell) and the
  // allowance is 0.1-10 %
  const stopWrong = stopPrice === '' ? null
    : stopTick === null ? (thousandsComma(stopPrice) ? COMMA_LINE : 'Enter the stop as a price')
    : !pool ? null
    : (contractSell ? stopTick >= pool.tick - vp.tickSpacing : stopTick <= pool.tick + vp.tickSpacing)
      ? 'The stop must sit below the current price, not at or above it'
    : marketTick !== null && (contractSell ? stopTick >= marketTick : stopTick <= marketTick)
      ? 'The stop must also sit below the market price of these tokens'
    : !Number.isFinite(stopSlipBps) || stopSlipBps < STOP_SLIPPAGE_MIN_BPS || stopSlipBps > STOP_SLIPPAGE_MAX_BPS ? 'The allowance is 0.1% to 10%'
    // on up. and Uniswap V3 an allowance that is not more than the pool's swap fee could never be met (stopfee.ts)
    : vp.venue !== 'v4' ? (allowanceUnderFee(stopSlipBps, pool.feePips) || null)
    : null
  // not before the pool has been read: until then nothing about the stop has been judged, its allowance against
  // the pool's fee included (the Checker's nit at 04412f8), and the order waits as the panic sell's deposit does
  const stopOn = stopsHere && shape === STRATEGY_LIMIT && sell && stopPrice !== '' && !stopWrong && stopTick !== null && !!pool
  const stopWhy = stopWrong ?? (pool ? null : 'The pool price has not loaded yet; wait a moment')
  // a stop that is typed and cannot be set HOLDS the order: placed without it, the order would go out with no stop
  // and no word (the Checker's LOW at 840ac56; the panic sell has held its deposit the same way since 2026-10-05)
  const stopHeld = stopsHere && shape === STRATEGY_LIMIT && sell && stopPrice !== '' && !stopOn
  useEffect(() => { if (!expert) setShape(STRATEGY_SPOT) }, [expert])
  // an observed pool takes plain bands only: no curve, bid-ask or limit order (the owner's decisions of 2026-12-06,
  // design_v4_price_observer.md section 6). A site rule: nothing on chain refuses them
  useEffect(() => { if (vp.observed) setShape(STRATEGY_SPOT) }, [vp])

  // expert mode fills in its default band once (below); a link's band counts as that once, so a link asking
  // for exactly 2% and 15 minutes keeps them when the recommendations arrive
  const seeded = useRef(linked?.w !== undefined)

  // the zap needs the live tick to size its swap, the shape preview to place
  // its ranges; refresh it per pool
  const poolOf = useRef<string | null>(null)
  useEffect(() => {
    let live = true
    // emptied only for ANOTHER pool: a switch between simple and expert mode re-runs this effect
    // for the same pool, and emptying it there took "Match" and the swap offer away until the
    // next read landed, up to twenty seconds when that read failed (Verify, 2026-11-30)
    if (poolOf.current !== vp.poolId) { setPool(null); setVia(null); poolOf.current = vp.poolId }
    const want = ZAP || expert
    if (want) fetchZapPoolState(vp).then((s) => { if (live) setPool((prev) => s ?? prev) })   // a failed read keeps what the same pool last gave
    // keep the tick fresh while the form is open, in every mode: the zap plan, the
    // "match" ratio and the "fill both" line all read it, and a 2% band's split
    // swings with where the price sits inside the spacing — a match computed on a
    // tick from minutes ago left the form proposing a swap against its own
    // numbers (user, 2026-09-11)
    const iv = want
      ? setInterval(() => { fetchZapPoolState(vp).then((s) => { if (live && s) setPool((prev) => prev && prev.at === s.at ? prev : s) }) }, 20_000)
      : null
    const readVia = () => { fetchSwapVia(vp).then((v) => { if (live && v) setVia(v) }) }   // a failed read keeps the last one
    const iv2 = ZAP && vp.venue === 'v4' ? (readVia(), setInterval(readVia, 20_000)) : null
    return () => { live = false; if (iv) clearInterval(iv); if (iv2) clearInterval(iv2) }
  }, [vp, expert])

  // both modes start on the balanced recommendation, or on the one pressed on
  // the pool page (`startBand`), or on the first there is where a pool has no
  // balanced one (Verify, 2026-12-16: the form silently stood at 2%). Simple mode re-selects it
  // whenever no profile is chosen; expert mode is seeded once, and only while
  // the fields still hold the bare defaults — 2% is one spacing, the narrowest
  // band allowed, and it was the silent expert default (user, 2026-09-07).
  useEffect(() => {
    const name = [startBand, 'balanced', ...PROFILE_ORDER].find((k) => k && recs?.profiles[k]) ?? 'balanced'
    const bal = recs?.profiles[name]
    if (!bal) return
    const w = (bal.width_bps / 100).toString()
    if (!expert && profile === null && !own) {
      setProfile(name); setWidthPct(w); setDelay(bal.delay_s)
    } else if (expert && !seeded.current && widthPct === '2' && delay === 900) {
      setWidthPct(w); setDelay(bal.delay_s)
    }
    seeded.current = true
  }, [expert, recs, profile, widthPct, delay, own, startBand])

  const a0 = useMemo(() => { try { return parseUnits(v0 || '0', vp.token0.decimals) } catch { return -1n } }, [v0, vp])
  const a1 = useMemo(() => { try { return parseUnits(v1 || '0', vp.token1.decimals) } catch { return -1n } }, [v1, vp])
  const widthBps = Math.round(Number(widthPct) * 100)
  // What the vault will actually mint: snapped to the pool's spacing, floored
  // at one spacing. On coarse pools (ts2000) a typed 2% otherwise mints ~22%
  // while every display keeps saying 2% (audit 2026-09-01) — so the SNAPPED
  // width is what gets submitted, planned against, and shown. A centred band
  // (spot, curve core) also takes an odd number of spacings, see centredWidth;
  // a one-sided spot deposit is laid on one side of the price and keeps the
  // plain snap (plainWidth), as do flanks and limits.
  const plainWidth = snapWidth(widthBps, vp.tickSpacing)
  const effWidth = shape === STRATEGY_SPOT || shape === STRATEGY_CURVE
    ? centredWidth(widthBps, vp.tickSpacing, WIDTH_MAX_BPS) : plainWidth
  const widthTooWide = widthBps > WIDTH_MAX_BPS
  // the gap that holds a deposit: 5%, and on every Uniswap V4 pool half the band's width if
  // that is less, the keeper's own rule for moving the band (design_v4.md 11.3). A band placed
  // against a price further off than that lies wholly off the market, and the keeper then leaves
  // it there (Auditor, 2026-12-03). The pool's own cap is applied on top by gapLimitPct.
  const depositGapPct = v4PublicGapPct(vp, effWidth)
  const widestGapPct = v4PublicGapPct(vp, WIDTH_MAX_BPS)
  const priceBlocked = priceHolds(vp, priceCheck, depositGapPct)
  // the panic sell on a spot band (cut #5): a price below today's, in the shown orientation;
  // past it the keeper closes the band and sells everything to the quote token. Set in a
  // second signature right after the deposit; the allowance is fixed (STOP_DEFAULT_BPS).
  const [panicPrice, setPanicPrice] = useState('')
  // easy mode: a checkbox that keeps the price at a tenth under the band's lower edge
  // (owner, 2026-10-04: "automate this"); expert mode types a price, which unticks it
  // The box and the dial persist in this browser: a rebuilt form (the owner's deposit of
  // 2026-10-06 ran with the box off while it had been ticked — a re-mount between the tick and
  // the click resets every field) comes back as it was. Off by default on a fresh browser.
  const [panicAuto, setPanicAuto] = useState(() => lsGet('ibex.panicAuto') === '1')
  // how far under the band the app puts it, in percent — the easy-mode dial (owner, 2026-10-05:
  // the checkbox alone had taken the number away); 1 to 90, a tenth by default
  const [panicPct, setPanicPct] = useState(() => lsGet('ibex.panicPct') ?? '10')
  // expert mode's percentage box while it is being typed in; null = it shows what the price field gives
  const [panicPctX, setPanicPctX] = useState<string | null>(null)
  // asked for by a percentage that has given no price yet (out of 1 to 90, or the pool not read): never a silent "no panic sell"
  const panicPctAsked = expert && panicPctX != null && panicPctX !== ''
  useEffect(() => { lsSet('ibex.panicAuto', panicAuto ? '1' : '0') }, [panicAuto])
  useEffect(() => { lsSet('ibex.panicPct', panicPct) }, [panicPct])
  // the trace for the next time: when this form is built and torn down
  useEffect(() => { console.info(`deposit form built for ${vp.label} (${account})`); return () => console.info(`deposit form torn down for ${vp.label}`) }, [vp.label, account])
  const panicPctOk = Number.isFinite(Number(panicPct)) && Number(panicPct) >= 1 && Number(panicPct) <= 90
  const panicFactor = 1 - (panicPctOk ? Number(panicPct) : 10) / 100
  const panicTick = panicPrice !== '' ? shownPriceToTick(vp, readPrice(panicPrice)) : null
  // The band the panic sell must clear. A deposit of both tokens is centred on the price; a
  // one-token deposit is laid beside it (token0 above the pool tick, token1 below, the plain
  // width — SnuggleRebalanceLib/_buildDirectionalRange). With one token entered either button
  // may be pressed, so the stricter of the two bands applies (owner's SHROOM order 2026-10-03:
  // the centred bound alone let a price inside the one-sided band through to a refused signature).
  const panicBand = (() => {
    if (!pool) return null
    const centred: [number, number] = [pool.tick - effWidth / 2, pool.tick + effWidth / 2]
    if ((a0 > 0n) === (a1 > 0n)) return centred
    const aside: [number, number] = a0 > 0n
      ? [pool.tick + vp.tickSpacing, pool.tick + vp.tickSpacing + plainWidth]
      : [pool.tick - vp.tickSpacing - plainWidth, pool.tick - vp.tickSpacing]
    return [Math.min(centred[0], aside[0]), Math.max(centred[1], aside[1])] as [number, number]
  })()
  // the band's lower edge as the user sees prices, and a suggestion a tenth under it —
  // "below the band" alone sent the owner (WALLET/WETH, 2026-10-04) guessing at a price
  // with five leading zeros; the number has to be on the form
  const fmtShown = (v: number) => v.toLocaleString(undefined, { maximumFractionDigits: pricePrecision(v) })
  const panicEdge = panicBand ? shownPrice(vp, tickToPrice(inv ? panicBand[1] + vp.tickSpacing : panicBand[0] - vp.tickSpacing, vp.token0.decimals, vp.token1.decimals)) : null
  // the suggestion goes into the field as a plain decimal (the shown form may carry locale separators)
  const panicSuggestRaw = panicEdge != null ? (panicEdge * panicFactor).toFixed(pricePrecision(panicEdge * panicFactor)) : null
  const panicSuggest = panicSuggestRaw != null ? fmtShown(Number(panicSuggestRaw)) : null
  // ticked: the price follows the band and the percentage; a percentage that is not 1–90 arms nothing
  useEffect(() => { if (panicAuto) { setPanicPctX(null); if (!panicPctOk) setPanicPrice(''); else if (panicSuggestRaw != null) setPanicPrice(panicSuggestRaw) } }, [panicAuto, panicSuggestRaw, panicPctOk])
  // expert mode's typed percentage: gone when the mode changes. While it stands it is what the user asked for, and the
  // price follows it: when the band's edge moves (another width, a price that moved, a pool read at last) the price is
  // worked out again from the percentage. A typed price takes the percentage away, and then the price is what stands
  // and the percent box shows what it gives (Verify, 2026-12-31: 3% typed, the band widened, the form showed 0.1%)
  useEffect(() => { if (!expert) setPanicPctX(null) }, [expert])
  // easy mode's tick with a percentage that is not 1-90 sets nothing, and expert mode has no tick box to untick: there
  // it is dropped, or the form would hold the deposit with two empty boxes and no reason (the Checker, 2026-12-31)
  useEffect(() => { if (expert && panicAuto && !panicPctOk) setPanicAuto(false) }, [expert, panicAuto, panicPctOk])
  useEffect(() => {
    if (!expert || panicPctX == null) return
    const at = pctToPrice(panicEdge, panicPctX), want = at != null ? at.toFixed(pricePrecision(at)) : ''
    if (want !== panicPrice) setPanicPrice(want)
  }, [expert, panicPctX, panicPrice, panicEdge])
  // easy mode has no price field: a price typed in expert mode becomes the auto value there
  // (or, were it unsettable, the box would show armed with an uneditable refusal under it)
  useEffect(() => { if (!expert && panicPrice !== '' && !panicAuto) setPanicAuto(true) }, [expert, panicPrice, panicAuto])
  const panicWrong = panicPrice === '' ? null
    : panicTick === null ? (thousandsComma(panicPrice) ? COMMA_LINE : 'Enter the panic sell as a price')
    : !panicBand ? null
    // outside the band on the side the price falls to, with a spacing to spare (the band's
    // edges snap to the spacing); the diamond refuses a stop inside the band or already past
    : (inv ? panicTick <= panicBand[1] + vp.tickSpacing : panicTick >= panicBand[0] - vp.tickSpacing)
      ? `The panic sell must sit below the band — its lower edge is ${fmtShown(panicEdge!)} ${priceLabel(vp)}; ${panicSuggest} would be ${panicPctOk ? Number(panicPct) : 10}% under it`
    : marketTick !== null && (inv ? panicTick <= marketTick : panicTick >= marketTick)
      ? 'The panic sell must also sit below the market price of these tokens'
    // its allowance is fixed (STOP_DEFAULT_BPS): a pool whose swap fee is that much or more could never sell it (stopfee.ts)
    : vp.venue !== 'v4' && pool ? (allowanceUnderFee(STOP_DEFAULT_BPS, pool.feePips) || null)
    : null
  const panicOn = stopsHere && shape === STRATEGY_SPOT && panicPrice !== '' && !panicWrong && panicTick !== null
  // simple mode keeps a 0.1% floor as a typo guard; expert mode goes down to the
  // vault's own floor (one tick spacing — snapWidth lifts anything smaller to it)
  // NaN (a letter in the field) must read as bad, not slip past both bounds (ultrareview 2026-10-04)
  const widthTooNarrow = !Number.isFinite(widthBps) || (expert ? !(widthBps >= 1) : widthBps < 10)
  // a curve's widest shell (core × 2^(shells−1)) must fit under the vault's cap too
  const curveTooWide = shape === STRATEGY_CURVE && effWidth * 2 ** (shells - 1) > WIDTH_MAX_BPS
  // what each shape takes: a curve and a bid-ask hold both tokens; a sell is
  // token0 only, a buy token1 only (StrategyFacet._checkAmounts)
  const amountsWrong = shape === STRATEGY_LIMIT
    ? (contractSell ? !(a0 > 0n && a1 === 0n) : !(a1 > 0n && a0 === 0n))
    : shape !== STRATEGY_SPOT ? !(a0 > 0n && a1 > 0n) : false
  const expiryBad = shape === STRATEGY_LIMIT && expiryH !== '' && !(Number(expiryH) > 0 && Number(expiryH) <= 24 * 365)
  // an observed pool's room, fed by its notice below; checked against what the mint will use (capWrong, after newUsd)
  const [obsRoom, setObsRoom] = useState<ObservedRoom | null>(null)
  const bad = a0 < 0n || a1 < 0n || (a0 === 0n && a1 === 0n) || widthTooNarrow || widthTooWide || delayBad(delay)
    || curveTooWide || amountsWrong || expiryBad || (!!vp.community && !ack) || priceBlocked
  // the shape the diamond would mint at today's tick, for the chart and the text below
  const widthSpacings = Math.max(1, Math.round(effWidth / vp.tickSpacing))
  const preview = useMemo<ShapeRange[] | null>(() => {
    if (!expert || !pool || widthTooWide || widthTooNarrow || curveTooWide) return null
    return previewRanges(shape, pool.tick, vp.tickSpacing, widthSpacings, shells, contractSell)
  }, [expert, pool, shape, widthSpacings, shells, contractSell, vp.tickSpacing, widthTooWide, widthTooNarrow, curveTooWide])
  useEffect(() => { onPreview?.(shape === STRATEGY_SPOT ? null : preview) }, [preview, shape, onPreview])

  /** "lo – hi" in shown prices, whichever tick is which */
  const span = (r: ShapeRange) => {
    const a = shownPrice(vp, tickToPrice(r.lower, vp.token0.decimals, vp.token1.decimals))
    const b = shownPrice(vp, tickToPrice(r.upper, vp.token0.decimals, vp.token1.decimals))
    const f = (v: number) => v.toLocaleString(undefined, { maximumFractionDigits: pricePrecision(v) })
    return `${f(Math.min(a, b))} – ${f(Math.max(a, b))}`
  }
  useEffect(() => () => onPreview?.(null), [onPreview])
  const priceAt = (t: number) => {
    const v = shownPrice(vp, tickToPrice(t, vp.token0.decimals, vp.token1.decimals))
    return v.toLocaleString(undefined, { maximumFractionDigits: pricePrecision(v) })
  }

  // WETH shortfall the wallet could cover by wrapping ETH (leave dust for
  // gas). WETH can sit on either side — CASHCAT/WETH lists it as token1.
  // WETH by its ADDRESS: the wrap sends the wallet's ETH to this token's contract, and a
  // community token can call itself WETH (Checker on 1ab02bc)
  const wethTok = hubOf(vp.token0) === 'WETH' ? vp.token0
    : hubOf(vp.token1) === 'WETH' ? vp.token1 : null
  const wethAmt = wethTok === vp.token0 ? a0 : a1
  const wethBal = (wethTok === vp.token0 ? balances?.t0 : balances?.t1) ?? 0n
  const wethGap = balances && wethTok && wethAmt > wethBal ? wethAmt - wethBal : 0n
  // >=: "max" fills WETH plus every spendable wei of ETH, so the gap equals eth − dust exactly
  // on an observed pool the deposit pays the read tank first, so that ETH is kept back too (Checker LOW at ca372a3)
  const ethKeep = GAS_DUST + readAdd
  const canWrap = balances && wethGap > 0n && balances.eth >= wethGap + ethKeep
  // "pay with ETH" (user 2026-09-09): the WETH side counts the wallet's ETH as
  // spendable — the balance line and "max" include it — and the deposit wraps
  // the shortfall itself, first, as one extra signature. On by default whenever
  // the wallet holds ETH; off, the shortfall is a warning with a manual wrap.
  const [payEth, setPayEth] = useState(true)
  const ethSpendable = balances && balances.eth > ethKeep ? balances.eth - ethKeep : 0n
  const payEthOn = !!wethTok && payEth && ethSpendable > 0n
  const autoWrap = payEthOn && wethGap > 0n && !!canWrap

  // "match" and "fill both" (user, 2026-09-10): a wallet's two balances are rarely in
  // the band's ratio, and max on both sides handed the zap most of one token to sell
  // ($10 of WETH and all the UP). The band, not the depositor, sets the ratio: fill
  // the other side from the one typed, or both to the most the wallet can place
  // without a swap. A spot band is one range; a curve's shells hold their weight
  // shares by value, so the group's ratio is the weighted sum of the shells'.
  const bandNeed = useMemo(() => {
    if (!pool || (shape !== STRATEGY_SPOT && shape !== STRATEGY_CURVE) || widthTooWide || widthTooNarrow || curveTooWide) return null
    let ranges: ShapeRange[]
    if (shape === STRATEGY_SPOT) {
      const r = centred(pool.tick, vp.tickSpacing, widthSpacings)
      ranges = r ? [{ lower: r[0], upper: r[1], weightBps: 10_000 }] : []
    } else ranges = preview ?? previewRanges(shape, pool.tick, vp.tickSpacing, widthSpacings, shells, contractSell)
    const sqrtP = Math.pow(1.0001, pool.at / 2), px = sqrtP * sqrtP      // the exact price, as the swap's planners: on a narrow band the whole tick is too coarse
    let n0 = 0, n1 = 0
    for (const r of ranges) {
      const n = needPerLiquidity(sqrtP, r.lower, r.upper)
      const val = n.amount0 * px + n.amount1        // token1 per unit of liquidity in this range
      if (!(val > 0)) continue
      const L = r.weightBps / val                    // the range's capital share, as liquidity
      n0 += L * n.amount0; n1 += L * n.amount1
    }
    return n0 > 0 && n1 > 0 ? { amount0: n0, amount1: n1 } : null
  }, [pool, shape, widthSpacings, shells, contractSell, preview, vp.tickSpacing, widthTooWide, widthTooNarrow, curveTooWide])
  /** what the other side needs for `amt` on `side`, 2% over: the surplus comes straight back */
  const counterpart = (side: 0 | 1, amt: bigint): bigint | null => {
    if (!bandNeed || amt <= 0n) return null
    const x = side === 0 ? (Number(amt) * bandNeed.amount1) / bandNeed.amount0 : (Number(amt) * bandNeed.amount0) / bandNeed.amount1
    return Number.isFinite(x) && x > 0 ? BigInt(Math.ceil(x * 1.02)) : null
  }
  // what each side can spend: the wallet's token, plus its ETH on the WETH side when paying with ETH
  const spendable0 = (balances?.t0 ?? 0n) + (wethTok === vp.token0 && payEthOn ? ethSpendable : 0n)
  const spendable1 = (balances?.t1 ?? 0n) + (wethTok === vp.token1 && payEthOn ? ethSpendable : 0n)
  const [matchNote, setMatchNote] = useState<{ text: string; swapText?: string; v0: string; v1: string } | null>(null)
  const matchFrom = (side: 0 | 1) => {
    let want = counterpart(side, side === 0 ? a0 : a1)
    if (want == null) return
    const cap = side === 0 ? spendable1 : spendable0
    const [mine, other] = side === 0 ? [vp.token0, vp.token1] : [vp.token1, vp.token0]
    const short = want > cap
    if (short) want = cap
    const v = formatUnits(want, other.decimals)
    ;(side === 0 ? setV1 : setV0)(v)
    setMatchNote(short ? { text: `Your ${other.symbol} covers less than that — filled to the balance; the ${mine.symbol} beyond it comes straight back`,
                          // with the swap ticked nothing of it is left over: the swap sells it
                          swapText: `Your ${other.symbol} covers less than that — filled to the balance; the swap below makes up the rest from your ${mine.symbol}`,
                          v0: side === 0 ? v0 : v, v1: side === 0 ? v : v1 } : null)
  }
  const balancedMax = useMemo(() => {
    if (!bandNeed || !balances) return null
    const need1 = counterpart(0, spendable0)
    if (need1 != null && need1 <= spendable1) return { d0: spendable0, d1: need1 }
    const need0 = counterpart(1, spendable1)
    return need0 != null ? { d0: need0 > spendable0 ? spendable0 : need0, d1: spendable1 } : null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bandNeed, balances, spendable0, spendable1])
  /** both sides to the most the band takes without a swap; `side` is the side whose max was pressed,
   *  and the note says what of its balance the band leaves in the wallet */
  const fillBoth = (side?: 0 | 1) => {
    if (!balancedMax) return
    const s0 = formatUnits(balancedMax.d0, vp.token0.decimals), s1 = formatUnits(balancedMax.d1, vp.token1.decimals)
    setV0(s0); setV1(s1)
    if (side === undefined) { setMatchNote(null); return }
    const [mine, other] = side === 0 ? [vp.token0, vp.token1] : [vp.token1, vp.token0]
    // paying with ETH, the WETH side's balance is the wallet's WETH plus its ETH, and the deposit wraps
    // only what the WETH does not cover: name each of the two that stays (Checker on 6cec5dc)
    const d = side === 0 ? balancedMax.d0 : balancedMax.d1
    const tokBal = (side === 0 ? balances?.t0 : balances?.t1) ?? 0n
    const plusEth = mine === wethTok && payEthOn ? ethSpendable : 0n
    const tokLeft = tokBal > d ? tokBal - d : 0n
    const ethLeft = d > tokBal ? plusEth - (d - tokBal) : plusEth
    const parts = [
      ...(tokLeft > 0n ? [`${fmt(tokLeft, mine.decimals, showDecs(mine.decimals))} ${mine.symbol}`] : []),
      ...(ethLeft > 0n ? [`${fmt(ethLeft, 18, 4)} ETH`] : []),
    ]
    setMatchNote(parts.length ? { text: `Filled both sides: the band needs ${other.symbol} beside ${mine.symbol}, so ${parts.join(' and ')} ${parts.length > 1 ? 'stay' : 'stays'} in your wallet`,
                                 v0: s0, v1: s1 } : null)
  }
  /** Wrap what the typed WETH amount needs beyond the wallet's WETH, from the
   *  LIVE balance: a retry after a failed deposit must not wrap a second time
   *  on stale numbers. Nothing to do when the wallet already holds enough. */
  const wrapIfNeeded = async () => {
    if (!payEthOn || !wethTok || wethAmt <= 0n) return
    const live = await client.readContract({ address: wethTok.addr, abi: ERC20_ABI, functionName: 'balanceOf', args: [account] }) as bigint
    if (wethAmt <= live) return
    const gap = wethAmt - live
    const eth = await client.getBalance({ address: account })
    if (eth < gap + GAS_DUST) throw new Error(`${fmt(gap, 18, 6)} WETH short and not enough ETH to wrap it — lower the amount.`)
    await sendTx({ address: wethTok.addr, abi: ERC20_ABI, functionName: 'deposit', value: gap }, { from: account })
  }

  // A Uniswap V4 pool's own swap is quoted by Uniswap, so it is worked out apart: half a second after the last change,
  // and again with every new reading of the pool's price (half a minute). `ownPending`: not known yet for what is typed
  const ownKey = `${vp.poolId}:${a0}:${a1}:${effWidth}`
  const wantsOwn = vp.venue === 'v4' && !!ZAP_V4 && shape === STRATEGY_SPOT && !bad && !busy
  useEffect(() => {
    if (!wantsOwn || priceCheck === null) return
    let live = true
    const t = setTimeout(() => {
      ownSwap(vp, a0, a1, effWidth, depositGapPct, account, { check: priceCheck })
        .then((swap) => { if (live) setOwnSwap({ key: ownKey, swap }) }, () => { if (live) setOwnSwap({ key: ownKey, swap: 'failed' }) })
    }, 500)
    return () => { live = false; clearTimeout(t) }
  }, [ownKey, wantsOwn, priceCheck, account])  // eslint-disable-line react-hooks/exhaustive-deps
  const ownPending = wantsOwn && ownQ?.key !== ownKey

  // What the band actually needs versus what was typed. Null when the amounts
  // already fit closely enough that swapping would only burn fees.
  // `declined` is the planner's own reason for offering no swap (too much price impact —
  // gate 2 2026-09-17); shown where the swap line would be, so the missing button is explained
  const [plan, declined] = useMemo((): [FormPlan | null, string | null] => {
    if (!ZAP || bad || shape !== STRATEGY_SPOT) return [null, null]
    if (vp.venue === 'v4') {
      if (!ZAP_V4) return pickV4(null, via, a0, a1, vp.tickSpacing, effWidth)
      if (ownQ?.key !== ownKey) return [null, null]
      if (ownQ.swap === 'failed') return [null, 'The swap could not be worked out just now. It is tried again every half minute.']
      return pickV4(ownQ.swap, via, a0, a1, vp.tickSpacing, effWidth)
    }
    if (!pool) return [null, null]
    try {
      return [planZap({
        bal0: a0, bal1: a1, tick: pool.at, spacing: vp.tickSpacing,
        widthBps: effWidth, feePips: pool.feePips, slippageBps: ZAP_SLIPPAGE_BPS,
        liquidity: pool.liquidity,
      }), null]
    } catch (e) { return [null, e instanceof ZapDeclined ? e.message : null] }
  }, [pool, via, ownQ, ownKey, a0, a1, effWidth, vp, bad, shape])

  const zapping = zapOn && plan !== null
  // The minimum for a NEW position (owner, 2026-12-08; docs/design_min_deposit.md, Layer A): 25 dollars of
  // what the mint will USE, not of what is typed, because the vault refunds the side a band cannot take.
  // null = no dollar price for these tokens (the form says so and does not refuse); undefined = not known yet.
  const newUsd = useMemo((): number | null | undefined => {
    if (!priceInfo) return undefined
    if (priceInfo.usd1 == null) return null
    if (a0 < 0n || a1 < 0n || (a0 === 0n && a1 === 0n)) return undefined
    const [n0, n1] = [Number(a0), Number(a1)]
    const [h0, h1] = [n0 / 10 ** vp.token0.decimals * priceInfo.price, n1 / 10 ** vp.token1.decimals]   // both in token1
    let worth = h0 + h1                         // a zap, a one-sided range order, a limit order and a bid-ask (a flank for each token) use all of it
    if (shape === STRATEGY_CURVE) worth = 2 * Math.min(h0, h1)   // the two sides are cut to match
    else if (shape === STRATEGY_SPOT && a0 > 0n && a1 > 0n && !zapping) {
      const r = pool ? centeredRange(pool.tick, vp.tickSpacing, effWidth) : null
      if (!pool || !r) return undefined
      const u = mintUses(n0, n1, pool.at, r.tickLower, r.tickUpper)
      worth = u.used0 / 10 ** vp.token0.decimals * priceInfo.price + u.used1 / 10 ** vp.token1.decimals
    }
    return worth * priceInfo.usd1
  }, [priceInfo, a0, a1, vp, shape, zapping, pool, effWidth])
  const tooSmall = typeof newUsd === 'number' && newUsd < MIN_NEW_POSITION_USD
  // An observed pool's caps, checked before anything is sent (Auditor, full sweep 5): the read-tank payment and the
  // approvals went out first and the vault then refused PositionCapExceeded. Valued as the vault values it, on what
  // the mint will USE (newUsd; the side a band cannot take is refunded), at today's spot where the vault takes the
  // pool's own 15-minute price, within the deposit's price limit of it: near a line it is the vault's call.
  // Unknown room or value: nothing is refused here.
  const capWrong = !vp.observed || !obsRoom || typeof newUsd !== 'number' || !(newUsd > 0) ? null
    : newUsd > obsRoom.positionCap ? `This deposit would put about ${usd0(newUsd)} in the position; a position here may be worth at most ${usd0(obsRoom.positionCap)}.`
    : obsRoom.poolRoom !== null && newUsd > obsRoom.poolRoom ? `This deposit would put about ${usd0(newUsd)} in the position; this pool has room for ${usd0(obsRoom.poolRoom)}.`
    : newUsd > obsRoom.globalRoom ? `This deposit would put about ${usd0(newUsd)} in the position; pools of this kind have room for ${usd0(obsRoom.globalRoom)} in all.`
    : newUsd < obsRoom.minAdd ? `This deposit would put about ${usd0(newUsd)} in the position; each deposit here must be at least ${usd0(obsRoom.minAdd)}.`
    : null
  // an observed pool: the wallet's ETH does not cover what the deposit pays into the read tank first
  const readsUnfunded = readAdd > 0n && !!balances && balances.eth < readAdd + GAS_DUST
  // lowering the days helps only while the pay-in is more than the gap to one day (Checker nit at 462e60f)
  const readsCanLower = !!readTank && readAdd > (readTank.balance < readTank.poolRate ? readTank.poolRate - readTank.balance : 0n)
  const zapTok = plan?.sellToken0 ? vp.token0 : vp.token1
  const zapGet = plan?.sellToken0 ? vp.token1 : vp.token0
  // a Uniswap V4 pool: the swap may run in another pool, and the form says where, with the least it pays
  const zapLeast = plan?.underPct === undefined || !zapGet ? null
    : <> Pays at least {fmt(plan.minOut, zapGet.decimals, showDecs(zapGet.decimals))} {zapGet.symbol}, {plan.underPct.toFixed(1)}% under {fairName(vp)}, everything counted.</>
  const zapVia = plan?.own ? ' in this pool' : plan?.via ? ` in the ${VENUE_LABEL[plan.via.pool.venue]} ${plan.via.pool.label} pool` : ''

  /** A zap that already went through, and the deposit legs it produced. A
   *  deposit can fail after the swap has settled — a rejected signature, a
   *  paused vault — and clicking again must not sell a second time. Keyed to
   *  the inputs, so changing them starts over honestly. */
  const zapped = useRef<{ key: string; d0: bigint; d1: bigint } | null>(null)
  const planKey = `${vp.poolId}:${a0}:${a1}:${effWidth}`
  // the wallet cannot pay what is typed: no button until it can. Before, the form went on to ask for an approval
  // (gas) for a deposit that could only be refused (Verify, 2026-12-15: 30 USDG typed over a balance of 0; a
  // filled-in link makes that easy to meet). No verdict while the balances are unread, for a side whose own
  // balance could not be read (its figure is a stand-in 0, as in Add funds), or while the amounts in the form
  // are the ones its own swap just produced: the balances on the page are still those from before the swap
  // (Checker, 2026-12-15).
  // the WETH line is held back in the same two cases: after the form's own swap it would state the balance from
  // before it ("You have 0 WETH" over a wallet the swap had just filled; Checker, 2026-12-15), and an unread
  // WETH balance is a stand-in 0
  const wethUnjudged = zapped.current?.key === planKey || !!(wethTok === vp.token0 ? balances?.unread0 : balances?.unread1)
  const shortTok = !balances || zapped.current?.key === planKey ? null
    : !balances.unread0 && a0 > spendable0 ? vp.token0
    : !balances.unread1 && a1 > spendable1 ? vp.token1
    : null

  /** Sell the slice the band doesn't need, and report what came back. The zap
   *  is handed only that slice — never the whole deposit — so the approval it
   *  holds is the smallest one that does the job. */
  const runZap = async (p: NonNullable<typeof plan>, feePips: number, deadline: bigint, step: (l: string) => void): Promise<[bigint, bigint]> => {
    const sell = p.sellToken0 ? vp.token0 : vp.token1
    const buy = p.sellToken0 ? vp.token1 : vp.token0
    // the pool the swap runs in: this one, or on a Uniswap V4 pool the curated pool the plan chose
    const swapPool = p.via?.pool ?? vp
    if (!p.own && swapPool.venue === 'v4') throw new Error('No swap is available on a Uniswap V4 pool.')
    const zap = p.own ? ZAP_V4! : ZAP!
    const allowance = await client.readContract({
      address: sell.addr, abi: ERC20_ABI, functionName: 'allowance', args: [account, zap],
    }) as bigint
    if (allowance < p.amountIn) {
      step(`Approve ${sell.symbol} for the swap · confirm in your wallet`)
      await sendTx({ address: sell.addr, abi: ERC20_ABI, functionName: 'approve', args: [zap, p.amountIn] },
                   { from: account, onSent: () => step('Approval sent · waiting for it to confirm') })
    }
    let own = p.own
    if (own) {
      // the approval can wait in the wallet for minutes: the same amount is quoted and judged again before the swap
      step('Checking the price')
      const again = await ownSwap(vp, a0, a1, effWidth, depositGapPct, account, { fixed: own })
      if (again.state !== 'ok') throw new Error(`${again.state === 'fits' ? '' : `${again.why} `}Nothing was sold.`)
      own = again.plan
      // the curated route too: the approval can wait for minutes, and the deposit after the swap is refused past the limit
    } else if (p.via) await refuseIfPriceOff(vp, depositGapPct, 'the swap')
    step(own ? `Swap ${sell.symbol} to ${buy.symbol} · pays at least ${fmt(own.minOut, buy.decimals, showDecs(buy.decimals))} ${buy.symbol} (${own.underPct.toFixed(1)}% under ${fairName(vp)}) · confirm in your wallet`
      : 'Swap · confirm in your wallet')
    let swapRcpt: TransactionReceipt | undefined
    const venue = swapPool.venue === 'v4' ? null : ZAP_ROUTER[swapPool.venue]
    // a pool of a venue the page's chain does not have cannot be on its list: never a call with no router
    if (!own && !venue) throw new Error('This venue has no swap route on this chain. Nothing was sent.')
    const hash = await sendTx(own ? {
      address: zap, abi: ZAP_V4_ABI, functionName: 'zap',
      args: [own.key, own.sellToken0, own.amountIn, own.amountIn, own.minOut, own.sqrtLimit, deadline],
    } : {
      address: zap, abi: ZAP_ABI, functionName: 'zap',
      args: [sell.addr, buy.addr, p.amountIn, p.amountIn, venue!.kind, venue!.addr,
             swapPool.venue === 'uni' ? feePips : swapPool.tickSpacing, p.minOut, deadline],
    }, { from: account, onSent: () => step('Swap sent · waiting for it to confirm'), onReceipt: (r) => { swapRcpt = r } }).catch((e) => {
      // the zap's own refusals in plain words (gate-2 review 2026-09-07)
      const n = revertName(e)
      // through a curated pool the floor follows the 5-minute average: a retry at once meets the same average
      if (own && n === 'PartialFill') throw new Error('The pool’s price moved while the swap was pending, so it no longer fits. Nothing was sold. Try again in a few minutes, or bring both tokens.')
      // the V4 pool's own floor can sit closer than 1% to the quote, so no figure there
      if (n === 'Undersold' && own) throw new Error('The price moved too far against this swap. Nothing was sold. Wait a few minutes, or bring both tokens.')
      if (n === 'Undersold' && p.via) throw new Error('The price moved more than 1% against this swap. Nothing was sold. Wait a few minutes, or bring both tokens.')
      if (n === 'Undersold') throw new Error('The price moved more than 1% while the swap was pending — nothing was sold. Try again.')
      if (n === 'Expired') throw new Error('The 20-minute deadline passed before the swap confirmed — nothing was sold. Try again.')
      // a push between the pre-check and the block reverts the mined swap with no name to read (fork test 2026-12-04)
      if ((p.via || own) && e instanceof Error && e.message.startsWith('Transaction reverted on-chain')) throw new Error(
        'The swap did not go through. Nothing was sold. Wait a few minutes, or bring both tokens.')
      throw e
    })
    // Read what the swap paid out of its own receipt. A balance delta would
    // also count anything else that landed in the same window — a keeper
    // payout, another wallet of theirs — and deposit funds they never offered.
    // (the receipt sendTx waited for, not a second fetch a lagging node may not answer — that
    // would stop here with the swap done and nothing deposited)
    const rcpt = swapRcpt ?? await client.getTransactionReceipt({ hash })
    const got = rcpt.logs.reduce((sum, l) => (
      l.address.toLowerCase() === buy.addr.toLowerCase() &&
      l.topics[0] === TRANSFER_TOPIC &&
      l.topics[2]?.toLowerCase().endsWith(account.slice(2).toLowerCase())
        ? sum + BigInt(l.data) : sum), 0n)
    return p.sellToken0 ? [a0 - p.amountIn, a1 + got] : [a0 + got, a1 - p.amountIn]
  }

  /** A paused vault or a delisted pool used to surface only AFTER the wrap, the
   *  swap and the approvals were signed (gate 2 2026-09-17): both are one read,
   *  so refuse before the first signature. A read that fails (an RPC blip) refuses
   *  nothing — the vault's own revert still catches it, as before. */
  const refuseEarly = async (vault: `0x${string}`) => {
    await sameEntryFee(fees, rereadFees)
    const [paused, pc] = await client.multicall({
      contracts: [
        { address: vault, abi: VAULT_ABI, functionName: 'paused' },
        { address: vault, abi: VAULT_ABI, functionName: 'approvedPools', args: [vp.poolId] },
      ],
      allowFailure: true,
    })
    if (paused.status === 'success' && paused.result) throw new Error(
      'The vault is paused, so deposits are switched off for the moment. Existing positions and withdrawals are unaffected.')
    if (pc.status === 'success' && !(pc.result as unknown as readonly unknown[])[5]) throw new Error(
      'This pool is not open for new positions on the vault. If it was listed, it has '
      + 'been delisted; existing positions and withdrawals are unaffected.')
  }

  // a panic sell that is asked for (ticked, a price typed, or a percentage typed) but not set: the deposit buttons are
  // off while it stands, with the reason under the form, and a press is refused as before
  const panicHeld = stopsHere && shape === STRATEGY_SPOT && (panicAuto || panicPrice !== '' || panicPctAsked) && !panicOn

  /** 'zap' sells the slice the band doesn't need and deposits both sides;
   *  'single' places the one token as a range order (auto-rebalance forced
   *  off, or the keeper would re-centre the fill); 'both' deposits as typed. */
  const submit = (mode: 'zap' | 'single' | 'both') => { if (nudge()) return; return run(mode === 'zap' ? 'Preparing the swap' : 'Depositing', async (step) => {
    // A panic sell that is asked for but not armed must stop the deposit, not be dropped in
    // silence (owner, 2026-10-05: a ticked box, a deposit, no stop and no message). Nothing
    // has been sent at this point.
    if (panicHeld) {
      throw new Error(`The panic sell is ticked but not set. ${(panicWrong ?? ((panicPctAsked ? !pctInRange(panicPctX!) : !panicPctOk) ? 'Its percentage must be 1 to 90' : 'The pool price has not loaded yet; wait a moment')).replace(/\.$/, '')}. Fix it or untick the box, then deposit again. Nothing was sent.`)
    }
    console.info(`deposit mode=${mode} panicOn=${panicOn} panicAuto=${panicAuto} panicPrice=${panicPrice || '(empty)'} panicTick=${panicTick} pct=${panicPct} expert=${expert} shape=${shape}`)
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 1200)
    await refuseEarly(DEPOSIT_VAULT)
    // a Uniswap V4 pool's swap, worked out again from live reads: the pool itself or, when it refuses, the curated
    // route. When that is not the one on the screen nothing is sent: the form shows the new one and waits for another
    // click, so the wallet never asks for an approval to a contract the form did not name (design_v4_zap.md 3.2)
    const v4Plan = async (): Promise<FormPlan | null> => {
      const unread = () => { throw new Error('Could not read the pool price — try again') }
      const [swap, v] = await Promise.all([
        ZAP_V4 ? ownSwap(vp, a0, a1, effWidth, depositGapPct, account).catch(unread) : null, fetchSwapVia(vp)])
      if (!v && (swap === null || swap.state === 'refused')) return unread()
      const [f, why] = pickV4(swap, v, a0, a1, vp.tickSpacing, effWidth)
      if (routeOf(f) !== routeOf(plan)) {
        if (v) setVia(v)
        if (swap) setOwnSwap({ key: ownKey, swap })
        throw new Error(f ? 'The swap is no longer the one the form showed. The form shows the new one: check it and press again. Nothing more was sent.'
          : `${why ?? 'These amounts no longer need a swap.'} Nothing more was sent.`)
      }
      return f
    }
    const v4Zaps = mode === 'zap' && vp.venue === 'v4' && zapped.current?.key !== planKey && plan !== null
    if (v4Zaps) { await refuseIfPriceOff(vp, depositGapPct, 'the swap'); step('Checking the price'); await v4Plan() }
    await payReads(step)
    await wrapIfNeeded()   // the WETH must exist before the zap can sell a slice of it
    let [d0, d1] = [a0, a1]
    if (mode === 'zap' && zapped.current?.key === planKey) {
      // the swap already happened; this click is only retrying the deposit
      ;({ d0, d1 } = zapped.current)
    } else if (mode === 'zap' && plan) {
      // Re-price against the live tick. The displayed quote can be minutes or
      // hours old, and a stale tick sets a slippage floor that is loose in
      // exactly the direction an attacker wants.
      await refuseIfPriceOff(vp, depositGapPct, 'the swap')
      let fresh: FormPlan | null, feeNow: number
      if (vp.venue === 'v4') {
        // everything once more: the read payment and the wrap may have waited in the wallet
        fresh = await v4Plan(); feeNow = fresh?.via?.feePips ?? 0
      } else {
        const now = await fetchZapPoolState(vp)
        if (!now) throw new Error('Could not read the pool price — try again')
        fresh = planZap({
          bal0: a0, bal1: a1, tick: now.at, spacing: vp.tickSpacing,
          widthBps: effWidth, feePips: now.feePips, slippageBps: ZAP_SLIPPAGE_BPS,
          liquidity: now.liquidity,
        })
        feeNow = now.feePips
      }
      if (fresh) {
        ;[d0, d1] = await runZap(fresh, feeNow, deadline, step)
        // the form now shows the post-swap legs, so a retry after a failed
        // deposit (or a press of max) re-plans from what the wallet holds
        // and never sells a second slice (audit 2026-09-07)
        zapped.current = { key: `${vp.poolId}:${d0}:${d1}:${effWidth}`, d0, d1 }
        setV0(formatUnits(d0, vp.token0.decimals)); setV1(formatUnits(d1, vp.token1.decimals))
      } else if ((a0 === 0n) !== (a1 === 0n)) {
        // the on-screen quote promised a swap and a centred band; the live
        // re-price could not size one (impact wider than the band, or a
        // dust slice). Falling through would place a single-sided range
        // order with auto-rebalance ON — not what the button said
        // (gate-2 review 2026-09-07)
        throw new Error('The pool moved and the swap could not be sized — close and re-open the form to re-quote. Nothing was deposited.')
      }
    }
    for (const [amt, tok] of [[d0, vp.token0], [d1, vp.token1]] as const) {
      if (amt <= 0n) continue
      const allowance = await client.readContract({
        address: tok.addr, abi: ERC20_ABI, functionName: 'allowance', args: [account, DEPOSIT_VAULT],
      }) as bigint
      if (allowance < amt) {
        step(`Approve ${tok.symbol} for the deposit · confirm in your wallet`)
        await sendTx({ address: tok.addr, abi: ERC20_ABI, functionName: 'approve', args: [DEPOSIT_VAULT, amt] },
                     { from: account, onSent: () => step('Approval sent · waiting for it to confirm') })
      }
    }
    await refuseIfPriceOff(vp, depositGapPct, 'the deposit')
    step('Deposit · confirm in your wallet')
    let depositRcpt: TransactionReceipt | undefined
    const sent = { from: account, onSent: () => step('Deposit sent · waiting for it to confirm'), onReceipt: (r: TransactionReceipt) => { depositRcpt = r } }
    // a vault refusal in plain words (the raw "reverted with signature 0x…"
    // is what the user saw for a pool with too short an observation ring)
    const plain = (e: unknown) => { const s = depositRefusal(e, 'Press max again to re-price, then try again.'); throw s ? new Error(s) : e }
    let hash: `0x${string}` | undefined
    if (d0 > 0n && d1 > 0n) {
      hash = await sendTx({
        address: DEPOSIT_VAULT, abi: DEPOSIT_ABI, functionName: 'deposit',
        // the referrer travels only on the first deposit; the vault ignores it after that.
        // Choosing fees on a gauged pool takes the overload with the trailing flag (V2 only)
        args: (vp.gauged && !stake
          ? [vp.poolId, d0, d1, effWidth, BigInt(delay), auto, comp, deadline, ref, false]
          : [vp.poolId, d0, d1, effWidth, BigInt(delay), auto, comp, deadline, ref]) as never,
      }, sent).catch(plain)
    } else {
      const tok = d0 > 0n ? vp.token0 : vp.token1
      hash = await sendTx({
        address: DEPOSIT_VAULT, abi: DEPOSIT_ABI, functionName: 'depositSingleSided',
        // choosing fees on a gauged pool takes the overload with the trailing flag (V2 only)
        args: (vp.gauged && !stake
          ? [vp.poolId, tok.addr, d0 > 0n ? d0 : d1, plainWidth, BigInt(delay), mode === 'single' ? false : auto, comp, deadline, ref, false]
          : [vp.poolId, tok.addr, d0 > 0n ? d0 : d1, plainWidth, BigInt(delay), mode === 'single' ? false : auto, comp, deadline, ref]) as never,
      }, sent).catch(plain)
    }
    zapped.current = null
    setV0(''); setV1('')
    if (panicOn && hash) {
      // the panic sell rides on the position the deposit just created: its id is in the
      // receipt's PositionCreated. A refusal here leaves the deposit standing; the card
      // offers the same control.
      // the receipt sendTx already waited for — not a second fetch, which a lagging node answers
      // with "receipt not found" and ends this step before the stop is ever tried
      const rcpt = depositRcpt ?? await client.getTransactionReceipt({ hash })
      const topic = keccak256(toBytes('PositionCreated(uint256,address,bytes32,uint8,uint256,int24,int24,uint128,bool)'))
      const log = rcpt.logs.find((l) => l.address.toLowerCase() === VAULT2!.toLowerCase() && l.topics[0] === topic)
      const id = log?.topics[1] ? BigInt(log.topics[1]) : null
      if (id === null) throw new Error('Deposited — but the new position could not be read from the receipt, so the panic sell was not set. Set it from the card.')
      // The node that simulates the next call can still be a block behind the one that
      // returned the receipt (ten blocks a second behind a load balancer): to it the position
      // does not exist yet, setStop reverts NotPositionOwner in simulation and the wallet is
      // never asked — the owner's two deposits of 2026-10-05 lost their panic sell that way
      // (reproduced on an archive node: refused at block N-1, fine at N). So wait until the
      // position is visible, and try again on a refusal that is not one of the stop's own.
      step('Panic sell · waiting for the network to show the new position')
      const visible = async () => {
        try {
          const o = await client.readContract({ address: VAULT2!, abi: VAULT2_ABI, functionName: 'positionOwner', args: [id] }) as string
          return o.toLowerCase() === account!.toLowerCase()
        } catch { return false }
      }
      for (let i = 0; i < 24 && !(await visible()); i++) await new Promise((r) => setTimeout(r, 750))
      let sentStop = false
      for (let attempt = 0; !sentStop; attempt++) {
        step('Panic sell · confirm in your wallet (one more signature)')
        let broadcast = false   // once the wallet has signed and sent, a failure is the chain's answer: never ask twice
        // two pre-checked tries; after that the read nodes are not believed any more and the
        // wallet is asked without a pre-check (setStop uses up to ~340k gas on a V4 pool; the chain is the judge)
        const blind = attempt >= 2
        try {
          await sendTx({ address: VAULT2!, abi: VAULT2_WRITE_ABI, functionName: 'setStop', args: [id, panicTick!, STOP_DEFAULT_BPS] },
                       { from: account, onSent: () => { broadcast = true; step('Panic sell sent · waiting for it to confirm') }, ...(blind ? { blindGas: 600_000n } : {}) })
          sentStop = true
        } catch (e) {
          console.error('panic sell after deposit', { attempt, blind, id: String(id), tick: panicTick }, e)
          // the account was switched after the deposit: final, and said in its own words (the general
          // sentence is cut at 80 characters below and says "nothing more was sent" after a deposit that was)
          if (e instanceof AccountChanged) throw new Error('Deposited, but the panic sell was not set because your wallet account changed. Switch back and set it from the card.')
          // the wallet left the page's network and did not come back (sendTx has asked for the switch once more already):
          // final at the first such refusal, as the account's, and in its own words for the same two reasons
          if (e instanceof WrongNetwork) throw new Error(`Deposited, but the panic sell was not set because your wallet is on another network. Switch it to ${FACTS.name} and set it from the card.`)
          const said = shapeRefusal(e)
          const declined = isUserRejection(e)
          // a stop refusal, the user's own no, or a transaction already sent is final; anything
          // else (a simulation refused before the wallet was asked) is most likely a lagging read
          if (said || declined || broadcast || blind) throw new Error(`Deposited, but the panic sell was not set${said ? `: ${said}` : declined ? ' (the signature was declined)' : e instanceof TxReplaced ? ' (its transaction was cancelled or replaced in your wallet)' : ` (${errText(e).slice(0, 80)})`} — set it from the card.`)
          step('Panic sell · the network is catching up, trying again')
          await new Promise((r) => setTimeout(r, 1500))
        }
      }
      setPanicPctX(null)   // a typed percentage goes with the price it gave, or it would write the price again
      setPanicPrice('')   // the box stays as the user left it (persisted); the next form re-prices it
    }
    readsPaid.current = false
    onDone()
  }) }

  /** A curve, a bid-ask or a limit order: approvals, then one depositShape. The
   *  mint at today's price decides the real split; what the shape cannot hold
   *  comes straight back in the same transaction. */
  const submitShape = () => { if (nudge()) return; return run('Depositing', async (step) => {
    // the button is off while a typed stop cannot be set; should a press get here all the same, nothing is sent
    // (the owner's approved wording, 2026-12-26)
    if (stopHeld) throw new Error(`The stop is typed but not set. ${(stopWhy ?? 'Enter the stop as a price').replace(/\.$/, '')}. Fix it or clear its price, then place the order again. Nothing was sent.`)
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 1200)
    await refuseEarly(VAULT2!)
    await payReads(step)
    await wrapIfNeeded()
    for (const [amt, tok] of [[a0, vp.token0], [a1, vp.token1]] as const) {
      if (amt <= 0n) continue
      const allowance = await client.readContract({
        address: tok.addr, abi: ERC20_ABI, functionName: 'allowance', args: [account, VAULT2!],
      }) as bigint
      if (allowance < amt) {
        step(`Approve ${tok.symbol} for the deposit · confirm in your wallet`)
        await sendTx({ address: tok.addr, abi: ERC20_ABI, functionName: 'approve', args: [VAULT2!, amt] },
                     { from: account, onSent: () => step('Approval sent · waiting for it to confirm') })
      }
    }
    await refuseIfPriceOff(vp, depositGapPct, 'the deposit')
    step('Deposit · confirm in your wallet')
    const expiry = shape === STRATEGY_LIMIT && expiryH !== ''
      ? BigInt(Math.floor(Date.now() / 1000) + Math.round(Number(expiryH) * 3600)) : 0n
    const params = {
      poolId: vp.poolId, strategy: shape, amount0Desired: a0, amount1Desired: a1,
      widthSpacings, shells: shape === STRATEGY_CURVE ? shells : 0, side: contractSell ? 1 : 0,
      rebalanceDelay: BigInt(delay), autoSnuggle: auto, autoCompound: false,
      closeOnFill: shape === STRATEGY_LIMIT ? closeOnFill : false, expiry, deadline, ref,
    }
    await sendTx({
      address: VAULT2!, abi: VAULT2_WRITE_ABI, functionName: 'depositShape',
      // choosing fees on a gauged pool takes the overload with the trailing flag; a stop
      // takes the overload that carries it (with the flag, whichever way it is set)
      args: (stopOn ? [params, !(vp.gauged && !stake), stopTick, stopSlipBps]
        : vp.gauged && !stake ? [params, false] : [params]) as never,
    }, { from: account, onSent: () => step('Deposit sent · waiting for it to confirm') }).catch((e) => { const said = shapeRefusal(e) ?? depositRefusal(e, 'Try again in a moment.'); throw said ? new Error(said) : e })
    readsPaid.current = false
    setV0(''); setV1(''); setStopPrice(''); onDone()
  }) }

  const balRow = (tok: { symbol: string; decimals: number }, bal: bigint | undefined, set: (s: string) => void, off = false, side: 0 | 1 = 0) => {
    const other = side === 0 ? vp.token1 : vp.token0
    const otherAmt = side === 0 ? a1 : a0
    // the WETH side, paying with ETH: the wallet's ETH counts, and max takes both
    const plusEth = tok === wethTok && payEthOn ? ethSpendable : 0n
    const total = bal !== undefined ? bal + plusEth : undefined
    // only when "fill both" itself would show: both sides above 0 (an unread balance reads 0; Checker on 6cec5dc)
    const maxFillsBoth = !expert && !!balancedMax && balancedMax.d0 > 0n && balancedMax.d1 > 0n
    return (
      <span className="balrow dim">
        Balance {bal !== undefined ? fmt(bal, tok.decimals, showDecs(tok.decimals)) : '…'}
        {plusEth > 0n && bal !== undefined && <> + {fmt(plusEth, 18, 4)} ETH</>}
        {/* simple mode: max fills both sides to what the band takes, as "fill both" does; a max on one
            side alone left the other side as it was, and a newcomer had to work out the match by hand
            (owner, 2026-12-05, depositing on the hooked pool) */}
        {total !== undefined && total > 0n && !off && (
          <button className="linkbtn" title={maxFillsBoth ? 'fill both sides to the most this band takes without a swap' : undefined}
                  onClick={() => maxFillsBoth ? fillBoth(side) : set(formatUnits(total, tok.decimals))}>Max</button>
        )}
        {bandNeed && !off && otherAmt > 0n && (
          <button className="linkbtn" title={`fill ${tok.symbol} to what the band needs beside the ${other.symbol} entered`}
                  onClick={() => matchFrom(side === 0 ? 1 : 0)}>Match {other.symbol}</button>
        )}
      </span>
    )
  }

  const linkStands = !!linked && (linked.a0 === undefined || v0 === linked.a0) && (linked.a1 === undefined || v1 === linked.a1)
    && (linked.w === undefined || (widthPct === widthText(linked.w) && delay === linked.d))
  return (
    <div className="depform">
      {linkStands && (
        <span className="recnote warn">Filled in from a link, in {expert ? 'expert' : 'easy'} mode. Check the pool, the band and the amounts before you sign.</span>
      )}
      <div className="formhead">
        {/* name the mode you are IN, then the switch; a bare "simple mode" link
            next to the expert form read as the current mode (user, 2026-09-07) */}
        <span className="dim">{expert ? 'Expert mode · set your own band' : 'Easy mode · recommended bands'}</span>
        <button className="linkbtn" onClick={() => onExpert(!expert)}>
          {expert ? 'Switch to easy mode' : 'Switch to expert mode'}
        </button>
      </div>
      {(
        // the tank a new position is kept from, and whether it is funded
        <span className={`depnote ${needTank ? 'warn' : 'dim'}`}>
          Opens on IBEX V2 · kept from the V2 gas tank
          {tank2 ? (tank2.active
            ? <> ({fmt(tank2.balance, 18, 4)} ETH, keeping active)</>
            : <> — {fmt(tank2.balance, 18, 4)} ETH, below its {fmt(tank2.floor, 18, 3)} ETH floor</>)
            : null}
        </span>
      )}
      {needTank && (
        <div className={`tanknudge${tankNudged ? ' flash' : ''}`}>
          <strong>The keeper cannot look after this position yet.</strong> Its gas tank holds {fmt(tank2!.balance, 18, 4)} ETH,
          below the {fmt(tank2!.floor, 18, 3)} ETH floor. Every move the keeper makes for you is paid from this tank; empty, it
          leaves the position where it is, in or out of range.
          <div className="tankact">
            <input value={tankAmt} onChange={(e) => setTankAmt(num(e.target.value))} inputMode="decimal" aria-label="ETH to add to the gas tank" />
            <button className="act primaryact" disabled={!!busy || !(Number(tankAmt) > 0)}
              onClick={() => run(`Topping up ${tankAmt} ETH`, () => sendTx({
                address: GAS_BANK2!, abi: GAS_BANK_WRITE_ABI, functionName: 'depositGas',
                args: [account], value: parseUnits(tankAmt, 18),
              })).then((ok) => { if (ok) onDone() })}>Top up the tank</button>
            {/* priced with the gas price read from the chain, by the same model as the cost lines; no figure when it could not be read */}
            <span className="dim">{priceInfo?.baseFee != null && priceInfo.baseFee > 0n && Number(tankAmt) > 0
              ? <>About {Math.max(1, Math.floor(Number(tankAmt) * 1e18 / Number(recutCostWei(recutGas(STRATEGY_SPOT, 1), priceInfo.baseFee) + recutCostWei(TRACK_GAS, priceInfo.baseFee)))).toLocaleString()} band moves at the current gas price</>
              : <>Every keeper move is paid from this tank</>}
              {tankNudged && <> · or press deposit again to open the position anyway</>}</span>
          </div>
        </div>
      )}
      {/* a link brought this browser here: say what the first deposit will record */}
      {ref !== '0x0000000000000000000000000000000000000000' && (
        <span className="dim depnote" title={ref}>
          Referral link: this deposit names {ref.slice(0, 6)}…{ref.slice(-4)} as your referrer, if this wallet has none yet — permanent, and it does not change what you earn
        </span>
      )}
      {/* the entry fee, from the vault — and never silence when the vault did not answer */}
      {fees && !fees.known && (
        <span className="dim depnote">
          The vault&apos;s fees could not be read right now — a deposit may carry a fee; reload to see it before you sign
        </span>
      )}
      {(charged(fees, 'entryBps') > 0 || charged(fees, 'exitBps') > 0) && (
        <span className="dim depnote">
          {charged(fees, 'entryBps') > 0 && <>Entry fee: {bpsPct(fees!.entryBps)}% of what this deposit takes from your wallet, the rest goes into the pool — whatever the band refunds pays nothing</>}
          {charged(fees, 'entryBps') > 0 && charged(fees, 'exitBps') > 0 && <> · </>}
          {charged(fees, 'exitBps') > 0 && <>Exit fee: {bpsPct(fees!.exitBps)}% of the principal the position pays out when it closes (earnings are not charged)</>}
        </span>
      )}
      <div className="deprow">
        {(() => {
          // a limit order takes one token: the one the contract's side puts in
          const off0 = shape === STRATEGY_LIMIT && !contractSell, off1 = shape === STRATEGY_LIMIT && contractSell
          return (
            <>
              <label>
                <span>{vp.token0.symbol}{off0 && <span className="dim"> · not for this order</span>}</span>
                <input placeholder={off0 ? '—' : '0.0'} value={v0} disabled={off0}
                  onChange={(e) => setV0(num(e.target.value))} inputMode="decimal" />
                {balRow(vp.token0, balances?.t0, setV0, off0, 0)}
              </label>
              <label>
                <span>{vp.token1.symbol}{off1 && <span className="dim"> · not for this order</span>}</span>
                <input placeholder={off1 ? '—' : '0.0'} value={v1} disabled={off1}
                  onChange={(e) => setV1(num(e.target.value))} inputMode="decimal" />
                {balRow(vp.token1, balances?.t1, setV1, off1, 1)}
              </label>
            </>
          )
        })()}
      </div>
      {balancedMax && balancedMax.d0 > 0n && balancedMax.d1 > 0n && (
        <div className="matchrow dim">
          the most both sides can place at this band without a swap:{' '}
          <em>{fmt(balancedMax.d0, vp.token0.decimals, showDecs(vp.token0.decimals))} {vp.token0.symbol}</em> +{' '}
          <em>{fmt(balancedMax.d1, vp.token1.decimals, showDecs(vp.token1.decimals))} {vp.token1.symbol}</em>
          <button className="linkbtn" onClick={() => fillBoth()}>Fill both</button>
        </div>
      )}
      {matchNote && matchNote.v0 === v0 && matchNote.v1 === v1 && <div className="wrapnote">{(zapping && matchNote.swapText) || matchNote.text}</div>}
      {wethTok && balances && balances.eth > GAS_DUST && (
        <div className="zapnote">
          <label className="check">
            <input type="checkbox" checked={payEth} onChange={(e) => setPayEth(e.target.checked)} />
            Pay with ETH
          </label>
          <span className="dim">
            {autoWrap && !wethUnjudged
              ? <>Wraps {fmt(wethGap, 18, 6)} ETH → WETH first, so the deposit has what it needs. One extra signature.</>
              : payEthOn
              ? <>Your ETH counts toward the WETH side; whatever the deposit needs beyond your WETH is wrapped first.</>
              : <>The WETH side comes from your WETH balance only.</>}
          </span>
        </div>
      )}
      {wethGap > 0n && wethTok && !autoWrap && !wethUnjudged && (
        <div className="wrapnote">
          {/* not coverable: say what the wallet holds, not the gap, which read as "0.05 more needed" over a wallet
              whose ETH counts toward it (Verify, 2026-12-15; the owner's wording). The ETH is what can be spent,
              the balance line's own figure and format: the whole balance read as more than the form would take */}
          {canWrap
            ? <>{fmt(wethGap, 18, 6)} WETH short.{' '}<button className="linkbtn" disabled={!!busy}
                onClick={() => run('Wrapping ETH', () => sendTx({
                  address: wethTok.addr, abi: ERC20_ABI, functionName: 'deposit', value: wethGap,
                }))}>Wrap from ETH</button></>
            : <>You have {fmt(wethBal, 18, 6)} WETH and {fmt(ethSpendable, 18, 4)} ETH. Lower the amount or add WETH or ETH to your wallet.</>}
        </div>
      )}
      {(a0 < 0n || a1 < 0n) && (
        <div className="wrapnote">That amount is not a number the vault can read — digits and one decimal point, like 0.25.</div>
      )}
      {widthTooWide && (
        <div className="wrapnote">
          This band ({widthPct}%) is wider than the vault allows — 240% is the
          maximum. Pick a narrower band.
        </div>
      )}
      {widthTooNarrow && (
        <div className="wrapnote">Enter a band width of {expert ? '0.01% or more.' : '0.1% or more. Expert mode takes narrower ones.'}</div>
      )}
      {!widthTooWide && !widthTooNarrow && (effWidth !== widthBps || plainWidth !== widthBps) && (
        <span className="dim recnote">
          This pool's spacing mints bands in {(vp.tickSpacing / 100).toFixed(vp.tickSpacing >= 100 ? 0 : vp.tickSpacing >= 10 ? 1 : 2)}% steps
          {effWidth !== plainWidth && <>, and a band sits centred on the price only with an odd number of them</>} —
          this deposit will use {(effWidth / 100).toFixed(effWidth % 100 === 0 ? 0 : 2)}%
          {shape === STRATEGY_SPOT && effWidth !== plainWidth && <> (one-sided: {(plainWidth / 100).toFixed(plainWidth % 100 === 0 ? 0 : 2)}%)</>}.
        </span>
      )}
      {delayBad(delay) && (
        <div className="wrapnote">The delay must be between 0 and 7 days — the vault refuses anything longer.</div>
      )}
      {plan && zapTok && zapGet && a0 > 0n && a1 > 0n && (
        <div className="zapnote">
          <label className="check">
            <input type="checkbox" checked={zapOn} onChange={(e) => setZapOn(e.target.checked)} />
            Balance for this band
          </label>
          <span className="dim">
            {zapOn
              ? <>Swaps {fmt(plan.amountIn, zapTok.decimals, showDecs(zapTok.decimals))} {zapTok.symbol}
                  {' '}→ {zapGet.symbol} first{zapVia}, so both sides fit.{zapLeast} One extra signature.</>
              : <>Your amounts don't match this band — the vault will refund what it can't use.</>}
          </span>
        </div>
      )}
      {!plan && declined && a0 > 0n && a1 > 0n && (
        <div className="zapnote"><span className="dim">{declined} The vault refunds what the band can&apos;t use.</span></div>
      )}
      {ownPending && a0 > 0n && a1 > 0n && <div className="zapnote"><span className="dim">Working out the swap…</span></div>}
      {plan?.thin && zapOn && (
        <div className="wrapnote">The price is moving against this swap. It may not go through; if so, nothing is sold.</div>
      )}
      {!expert && recs && (
        <>
          <ProfileCards recs={recs} sel={own ? null : profile}
            onSel={(k, pr) => { setOwn(false); setProfile(k); setWidthPct((pr.width_bps / 100).toString()); setDelay(pr.delay_s) }} />
          <span className="dim recnote">Band shapes from recorded pool behaviour · updated {recAge}</span>
          {/* the width is settable at the first deposit, not only on the card afterwards
              (user, 2026-09-29: a second transaction just to widen a fresh band) */}
          <div className="deprow opts">
            <label><span>Or your own width %</span>
              <input value={own ? widthPct : ''} placeholder={widthPct}
                onChange={(e) => { const v = num(e.target.value); if (v === '') { setOwn(false); setProfile(null); return } setWidthPct(v); setOwn(true); setProfile(null) }}
                inputMode="decimal" /></label>
            {own && (
              <label><span>Rebalance delay</span>
                <DelayField s={delay} onChange={(s) => setDelay(s)} /></label>
            )}
            {own && <span className="dim recnote">A plain band {widthPct}% wide around the price; pick a card to go back to a recorded shape</span>}
          </div>
          {/* the profiles are measured for a $1,000 position; keeper gas is a fixed cost per
              move, so at a small size a churny band eats itself (user, 2026-09-11: the
              "balanced" 2% band at $5/day gas on a $65 deposit). Say it here, in the
              deposit's own numbers, and point at the cheapest profile offered. */}
          {(() => {
            const pr = profile ? recs.profiles[profile] : null
            const gas = pr?.gas_usd_day
            if (!pr || gas == null || !priceInfo || priceInfo.usd1 == null || a0 < 0n || a1 < 0n) return null
            const depUsd = ((Number(a0) / 10 ** vp.token0.decimals) * priceInfo.price + Number(a1) / 10 ** vp.token1.decimals) * priceInfo.usd1
            if (!(depUsd > 0)) return null
            const share = (gas / depUsd) * 100
            if (share < 1) return null
            const cheapest = PROFILE_ORDER.map((k) => [k, recs.profiles[k]] as const)
              .filter(([k, p]) => p && k !== profile && p.gas_usd_day != null && p.gas_usd_day < gas)
              .sort((x, y) => x[1]!.gas_usd_day! - y[1]!.gas_usd_day!)[0]
            const income = (pr.fees_pct_day ?? 0) + (pr.emis_pct_day ?? 0)
            return (
              <span className="recnote warn">
                At this size, keeping the {profile} band costs about {fmtUsd(gas)} a day from your tank — {share.toFixed(share < 10 ? 1 : 0)}% of
                the deposit every day{income > 0 && <>, against a recorded income of {income.toFixed(1)}%/day</>}. Gas is the same whatever
                your size; the profiles are measured for a $1,000 position.
                {cheapest && <> The {cheapest[0]} band costs {fmtUsd(cheapest[1]!.gas_usd_day!)} a day.</>}
              </span>
            )
          })()}
        </>
      )}
      {!expert && !recs && (
        <>
          {/* no cards to pick from (a community pool gets no recommendation): the width and the delay
              are settable here, or simple mode had no band choice at all (owner, 2026-12-04) */}
          <span className="dim recnote">No recommended bands for this pool yet. The band is 2% wide with a 15-minute delay unless you set your own below.</span>
          <div className="deprow opts">
            {/* a width or a delay set in expert mode stays set on the way back here, with `own` still
                false: show what will be minted, not an empty field over a note saying 2% (Checker, 2026-12-04) */}
            <label><span>Your own width %</span>
              <input value={own || widthPct !== '2' || delay !== 900 ? widthPct : ''} placeholder="2"
                onChange={(e) => { const v = num(e.target.value); if (v === '') { setOwn(false); setWidthPct('2'); setDelay(900); return } setWidthPct(v); setOwn(true) }}
                inputMode="decimal" /></label>
            {(own || widthPct !== '2' || delay !== 900) && (
              <label><span>Rebalance delay</span>
                <DelayField s={delay} onChange={(s) => setDelay(s)} /></label>
            )}
          </div>
        </>
      )}
      {expert && (
        <>
          {vp.observed ? (
            // wording for observed pools, approved by the owner 2026-12-07
            <p className="dim">This pool takes plain bands only: no curve, bid-ask or limit order. Its price comes from its
              own trading, and after a fast move it has none for a while, so an order could not be closed at its price.</p>
          ) : (
            <div className="shapes">
              {[STRATEGY_SPOT, STRATEGY_CURVE, STRATEGY_BIDASK, STRATEGY_LIMIT].map((st) => (
                <button key={st} type="button" className={`profile shape ${shape === st ? 'sel' : ''}`}
                  onClick={() => { setShape(st); if (st === STRATEGY_LIMIT) { if (contractSell) setV1(''); else setV0('') } }}>
                  <ShapeGlyph strategy={st} shells={shells} sell={sell} />
                  <span className="pname">{shapeName(st)}</span>
                  <span className="dim pmeta">{SHAPE_BLURB[st]}</span>
                </button>
              ))}
            </div>
          )}
          <div className="deprow opts">
            <label><span>{shape === STRATEGY_CURVE && shells > 1 ? 'Core width %' : shape === STRATEGY_BIDASK ? 'Flank width %' : shape === STRATEGY_LIMIT ? 'Order width %' : 'Width %'}</span>
              <input value={widthPct} onChange={(e) => { setWidthPct(num(e.target.value)); setProfile(null) }} inputMode="decimal" /></label>
            {shape !== STRATEGY_LIMIT && (
              <label><span>Rebalance delay</span>
                <DelayField s={delay} onChange={(s) => { setDelay(s); setProfile(null) }} /></label>
            )}
            {shape === STRATEGY_CURVE && (
              <label><span>Shells</span>
                <select value={shells} onChange={(e) => setShells(Number(e.target.value))}>
                  {Array.from({ length: MAX_CURVE_RANGES }, (_, i) => i + 1).map((k) => (
                    <option key={k} value={k}>{k} · {CURVE_WEIGHTS[k].map((w) => w / 100).join(' / ')}%</option>
                  ))}
                </select></label>
            )}
            {shape === STRATEGY_LIMIT && (
              <>
                <label><span>Side</span>
                  <select value={sell ? 'sell' : 'buy'} onChange={(e) => { const sl = e.target.value === 'sell'; setSell(sl); if (sl !== inv) setV1(''); else setV0('') }}>
                    <option value="sell">sell {base.symbol} · above the price</option>
                    <option value="buy">buy {base.symbol} with {quote.symbol} · below</option>
                  </select></label>
                <label><span>Expires in (hours)</span>
                  <input value={expiryH} placeholder="never" onChange={(e) => setExpiryH(num(e.target.value))} inputMode="decimal" /></label>
                <label className="check"><input type="checkbox" checked={closeOnFill} onChange={(e) => setCloseOnFill(e.target.checked)} /> settle to my wallet when filled</label>
                {sell && stopsHere && (
                  <>
                    <label title={`If the price falls to this instead of rising into the order, the keeper closes the order and sells your ${base.symbol} back to ${quote.symbol} (paid from your V2 gas tank). It waits until ${stopPrices(vp)} ${vp.venue === 'v4' ? 'are all' : 'are both'} below the stop, and never sells for less than the allowance under the fair price — if the pool cannot absorb the sale within it, the order stays and the keeper tries again each cycle.${stopFeeNote(fees)}`}>
                      <span>Stop: sell back to {quote.symbol} if the price falls to</span>
                      <input value={stopPrice} placeholder="no stop" onChange={(e) => setStopPrice(e.target.value)} inputMode="decimal" /></label>
                    {stopPrice !== '' && (
                      <label><span>Allowing up to (% under the fair price)</span>
                        <input value={stopSlip} onChange={(e) => setStopSlip(num(e.target.value))} inputMode="decimal" /></label>
                    )}
                  </>
                )}
              </>
            )}
          </div>
          {/* only where the stop's boxes are: a stop left in them says nothing on a buy order, a curve or a bid-ask */}
          {stopHeld && stopWhy && <div className="wrapnote">{stopWhy}</div>}
          {curveTooWide && (
            <div className="wrapnote">
              The outermost shell ({(effWidth * 2 ** (shells - 1) / 100).toFixed(0)}%) is wider than the vault allows —
              {WIDTH_MAX_BPS / 100}% is the maximum. Narrow the core or use fewer shells.
            </div>
          )}
          {expiryBad && <div className="wrapnote">Expiry: a number of hours, up to a year — or leave it blank.</div>}
          {shape === STRATEGY_SPOT ? (
            <span className="dim recnote">
              expert: any width from one spacing ({(vp.tickSpacing / 100).toFixed(vp.tickSpacing >= 100 ? 0 : 2)}%)
              to {WIDTH_MAX_BPS / 100}%, any delay up to 7 days. The band is centred on the current
              price; deposit one token to place it entirely above or below instead.
            </span>
          ) : (
            <span className="dim recnote">
              {shape === STRATEGY_CURVE && <>{shells === 1 ? 'One band centred on the price. ' : <>{shells} nested bands centred on the price, each twice as wide as the last. The core is
                offered the largest share of your amounts ({CURVE_WEIGHTS[shells].map((w) => w / 100).join(' / ')}%). </>}Both tokens; once the price leaves {shells === 1 ? 'it' : 'the core'} the vault
                re-cuts {shells === 1 ? 'it' : 'the whole group'} around the price — centred again while it still holds enough of both, hugging the price on one side once it
                is mostly one token. </>}
              {shape === STRATEGY_BIDASK && <>A bid below the price (holds {quote.symbol}) and an ask above it (holds {base.symbol}),
                the price&apos;s own step left empty between them. Your {quote.symbol} is the bid, your {base.symbol} is the ask. Once the price
                has crossed a flank the vault holds one token, and from then on it keeps ONE flank of that token against the price, remade
                each time the price crosses it. </>}
              {shape === STRATEGY_LIMIT && <>{sell ? `Sells ${base.symbol} as the price rises through the order` : `Buys ${base.symbol} with ${quote.symbol} as the price falls through the order`}, earning
                fees on the way. Never re-centred; {closeOnFill ? 'the keeper settles it to your wallet once fully crossed' : 'cancel it to settle'}{expiryH !== '' && !expiryBad ? `, or after ${expiryH} h` : ''}. </>}
              {shape === STRATEGY_LIMIT && sell && stopsHere && (stopOn
                ? <>Stop: if the price falls to {readPrice(stopPrice).toLocaleString(undefined, { maximumFractionDigits: pricePrecision(readPrice(stopPrice)) })} instead ({stopPrices(vp)}), the keeper closes the order and sells your {base.symbol} back to {quote.symbol} — never for more than {stopSlip}% under the fair price; if the pool cannot absorb the sale within that, the order stays and the keeper tries again each cycle.{stopFeeNote(fees)} </>
                : <>The stop is optional: a price below today&apos;s at which the keeper gives up on the order and sells your {base.symbol} back to {quote.symbol} — the one case IBEX swaps, because you asked for it. </>)}
              {preview && preview.length > 0 && (
                <>
                  at today&apos;s price it mints{' '}
                  {preview.map((r, i) => <span key={i}>{i > 0 && ' · '}{span(r)}</span>)}
                  {shape === STRATEGY_LIMIT && <> — fills at {priceAt(contractSell ? preview[0].upper : preview[0].lower)}</>}
                  . the vault places it on the 5-minute average price, so an edge can sit one step off. what the shape cannot hold comes straight back.
                </>
              )}
              {!pool && ' reading the pool price…'}
            </span>
          )}
          {shape !== STRATEGY_SPOT && priceInfo?.baseFee != null && (() => {
            // the price of keeping this shape, from the rehearsal's gas figures at today's
            // basefee; a small deposit pays a real share of itself per re-cut (gate review)
            const ranges = shape === STRATEGY_CURVE ? shells : shape === STRATEGY_BIDASK ? 2 : 1
            const wei = recutCostWei(recutGas(shape, ranges), priceInfo.baseFee)
            const eth = Number(formatUnits(wei, 18))
            const usd = priceInfo.ethUsd != null ? eth * priceInfo.ethUsd : null
            const depUsd = priceInfo.usd1 != null && a0 >= 0n && a1 >= 0n
              ? ((Number(a0) / 10 ** vp.token0.decimals) * priceInfo.price + Number(a1) / 10 ** vp.token1.decimals) * priceInfo.usd1 : null
            const share = usd != null && depUsd != null && depUsd > 0 ? (usd / depUsd) * 100 : null
            const heavy = share != null && share > 1
            return (
              <span className={`recnote ${heavy ? 'warn' : 'dim'}`}>
                {shape === STRATEGY_LIMIT ? 'settling this order' : 'each re-cut of this shape'} costs about {fmtEthCost(eth)} ETH
                {usd != null && <> (≈ {fmtUsd(usd)})</>} from your gas tank at today's gas
                {share != null && <>, {share.toFixed(share < 1 ? 2 : 1)}% of this deposit</>}
                {shape !== STRATEGY_LIMIT && <>; a trending day can bring several re-cuts (up to 8 keeper moves a day), and a busy block can double the price</>}.
                {heavy && ' shapes suit larger positions: below about 1% per re-cut. consider a spot band for this size.'}
              </span>
            )
          })()}
        </>
      )}
      <div className="deprow opts">
        {shape !== STRATEGY_LIMIT && (
          <label className="check"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Auto-rebalance</label>
        )}
        {/* only a plain band compounds: on a shape the vault keeps the choice and never uses it */}
        {shape === STRATEGY_SPOT && (
          <label className="check"><input type="checkbox" checked={comp} onChange={(e) => setComp(e.target.checked)} /> Auto-compound</label>
        )}
      </div>
      {vp.gauged && (() => {   // every shape: the flag rides on depositShape too
        // the numbers behind the choice: this band's measured emissions against the swap
        // fees it would earn out of the gauge, from the same recorder window as the profiles
        const pr = recs ? (!expert && profile ? recs.profiles[profile] : recs.profiles.balanced) : null
        const em = pr?.emis_pct_day, fe = pr?.fees_if_unstaked_pct_day
        const both = em != null && fe != null
        const feesWin = both && fe > em * 1.1, emisWin = both && em > fe * 1.1
        return (
          <div className="deprow stakechoice">
            <span className="lbl">Earn</span>
            <span className="seg">
              <button type="button" className={stake ? 'on' : ''} onClick={() => setStake(true)}>UP emissions</button>
              <button type="button" className={!stake ? 'on' : ''} onClick={() => setStake(false)}>Swap fees</button>
            </span>
            <span className="recnote dim">
              {both
                ? <>For this band the recorder measured emissions ≈ <em>{em.toFixed(2)}%/day</em> and swap fees ≈ <em>{fe.toFixed(2)}%/day</em>
                    {feesWin ? ' — fees pay more here right now' : emisWin ? ' — emissions pay more here right now' : ' — about even'}. </>
                : null}
              Staked positions earn UP and hand their swap fees to the gauge&apos;s voters; unstaked ones keep the fees and earn no UP. Switchable later on the card.
            </span>
          </div>
        )
      })()}
      {shape === STRATEGY_SPOT && stopsHere && (
        <div className="deprow opts">
          {expert ? (
            <>
              <span title={`Optional. If the price falls to this, the keeper closes the band and sells everything back to ${quote.symbol} (paid from your V2 gas tank), never for more than ${STOP_DEFAULT_BPS / 100}% under the fair price.${stopFeeNote(fees)} It needs one more signature after the deposit.`}>
                Panic sell: if the price falls
              </span>
              {/* The percentage and the price are one setting (the owner, 2026-12-31): typing either writes the other.
                  A percentage that gives no price (not 1 to 90, or the pool not read yet) EMPTIES the price and stays
                  in its box: the line below says nothing is set, and the deposit is refused until it is (stopfee.ts).
                  Outside any label: a click beside one box must not land in the other. */}
              <span className="panicpct">
                <input className="pct" value={panicPctX ?? pctText(pctUnder(panicEdge, readPrice(panicPrice)))} aria-label="percent under the band" inputMode="decimal"
                  onChange={(e) => { const v = cleanPct(e.target.value), at = pctToPrice(panicEdge, v)
                    setPanicAuto(false); setPanicPctX(v === '' ? null : v); setPanicPrice(at != null ? at.toFixed(pricePrecision(at)) : '') }} />
                <span>% under the band, to</span>
                <input className="price" value={panicPrice} placeholder="no panic sell" aria-label="panic sell price" inputMode="decimal"
                  onChange={(e) => { setPanicAuto(false); setPanicPctX(null); setPanicPrice(e.target.value) }} />
              </span>
            </>
          ) : (
            <>
              <label className="check" title={`Optional. If the price falls this far under the band's lower edge, the keeper closes the band and sells everything back to ${quote.symbol} (paid from your V2 gas tank), never for more than ${STOP_DEFAULT_BPS / 100}% under the fair price.${stopFeeNote(fees)} It needs one more signature after the deposit.`}>
                <input type="checkbox" checked={panicAuto || panicPrice !== ''} onChange={(e) => { setPanicAuto(e.target.checked); if (!e.target.checked) setPanicPrice('') }} />
                <span>Panic sell if the price falls</span>
              </label>
              {/* outside the label: a click in the number must not toggle the box */}
              <span className="panicpct">
                <input value={panicPct} aria-label="percent under the band" inputMode="decimal" onChange={(e) => setPanicPct(num(e.target.value))} />
                <span>% under the band{panicPctOk && panicSuggest != null && <span className="dim"> — ≈{panicSuggest} {priceLabel(vp)}</span>}{!panicPctOk && <span className="warn"> 1 to 90</span>}</span>
              </span>
            </>
          )}
          <span className="dim recnote">
            {panicWrong ? panicWrong
              // ticked with a percentage that is not 1–90: nothing is armed, and the line says so
              : !expert && panicAuto && !panicPctOk ? <span className="warn">Enter 1 to 90 — no panic sell is set until then</span>
              : panicPctAsked && panicPrice === '' ? <span className="warn">{pctInRange(panicPctX!) ? 'The pool price has not loaded yet; wait a moment' : 'Enter 1 to 90 — no panic sell is set until then'}</span>
              // any other case in which the deposit is held (ticked and the pool not read yet): the reason the press gives
              : panicHeld ? <span className="warn">{panicAuto && !panicPctOk ? 'Enter 1 to 90 — no panic sell is set until then' : 'The pool price has not loaded yet; wait a moment'}</span>
              : panicOn ? <>Sells everything back to {quote.symbol} once {vp.venue === 'v4' ? <>the price ({stopPrices(vp)})</> : 'the price (live and its 5-minute average)'} is below {readPrice(panicPrice).toLocaleString(undefined, { maximumFractionDigits: pricePrecision(readPrice(panicPrice)) })}, within {STOP_DEFAULT_BPS / 100}% of the fair price — the one swap IBEX makes, because you asked for it. If the pool cannot absorb the sale, it waits and tries again each cycle.{stopFeeNote(fees)} One more signature after the deposit.</>
              : expert ? <>Optional: a price below the band at which the keeper gives up and sells everything back to {quote.symbol}.
                  {panicEdge != null && <> The band's lower edge is ≈{fmtShown(panicEdge)} {priceLabel(vp)} today;{' '}
                    <button type="button" className="linkish" onClick={() => { setPanicAuto(false); setPanicPctX(null); setPanicPrice(panicSuggestRaw!) }}>Use {panicSuggest}</button> ({panicPctOk ? Number(panicPct) : 10}% under it).</>}</>
              : <>Optional: if the price crashes through the band, the keeper gives up and sells everything back to {quote.symbol} instead of holding the falling token.</>}
          </span>
        </div>
      )}
      {vp.observed && <ObservedNotice vp={vp} priceCheck={priceCheck} limitPct={depositGapPct} account={account} run={run} busy={busy} onRoom={setObsRoom} />}
      {capWrong && <div className="deprow"><p className="warn">{capWrong} Nothing would be sent.</p></div>}
      {vp.observed && <ReadTankLine rt={readTank} days={readDays} setDays={editReadDays} add={readAdd} />}
      {vp.venue === 'v4' && !vp.observed && priceBlocked && priceCheck === null && (
        <div className="deprow"><p className="dim">Checking this pool&apos;s price against the pools IBEX lists…</p></div>
      )}
      {vp.observed && (panicAuto || panicPrice !== '') && (
        <div className="deprow"><p className="dim">A panic sell is not available on this pool: none is set with this deposit.</p></div>
      )}
      {vp.venue === 'v4' && (panicOn || stopOn) && (
        <div className="deprow"><StopRoom vp={vp} sell0={panicOn ? !inv : contractSell} held={{ amount0: Number(a0), amount1: Number(a1) }}
          bps={panicOn ? STOP_DEFAULT_BPS : stopSlipBps} from={account} /></div>
      )}
      {/* a community pool says its gap in its own box below: two lines with the same gap read as two gaps (Verify, 2026-12-17) */}
      {vp.venue === 'v4' && !vp.observed && priceBlocked && priceCheck !== null && !(vp.community && priceCheck.state === 'ok') && (
        <div className="deprow">
          <p className="warn">
            {priceCheck.state === 'held' ? (priceCheck.bound ? <>This pool&apos;s price is too far from the price of these tokens in the pools IBEX lists, so the vault takes no deposit here just now.</>
                : <>The vault cannot price this pool&apos;s tokens against the pools IBEX lists just now, so it takes no deposit here.</>)
              : priceCheck.state === 'none' ? <>IBEX has no pool deep enough to compare this pool&apos;s price with just now, so deposits are off here.</>
              : priceCheck.state === 'ok' ? <>This pool&apos;s price is {fmtGapLimit(Math.abs(priceCheck.gapPct))}% away from the price of these tokens in the pools IBEX lists{
                  // half the band's width is the limit here, so a wider band may take what this one does not
                  // (how far it goes is named only where the check read the pool's own cap: an IBEX pool has a tighter one than 5%)
                  !priceCheck.capHit && Math.abs(priceCheck.gapPct) < gapLimitPct(priceCheck, widestGapPct)
                    ? <>. A band this narrow takes no deposit once the gap is {fmtGapLimit(gapLimitPct(priceCheck, depositGapPct))}% or more; a wider band allows {priceCheck.capPct === undefined ? 'more' : `up to ${fmtGapLimit(gapLimitPct(priceCheck, widestGapPct))}%`}.</>
                    : <>, so deposits are off here.</>}</>
              : <>This pool&apos;s price could not be checked just now, so deposits are off here.</>}
            {' '}It is checked again every half minute.
          </p>
        </div>
      )}
      {vp.community && (
        <div className="deprow communityack">
          <p>
            <b>Community pool.</b> A user listed this pool; nobody at IBEX checked it or its tokens. A token can
            carry any name, take a tax on trades, or refuse to be transferred, which would lock your deposit in
            the pool: IBEX cannot get it out for you. Check both addresses before you deposit:{' '}
            {[vp.token0, vp.token1].map((t, i) => (
              <span key={t.addr}>{i > 0 && ' · '}{t.symbol}{' '}
                <a href={`${FACTS.scan}/token/${t.addr}`} target="_blank" rel="noreferrer">{t.addr}</a></span>
            ))}
          </p>
          {vp.lookalike && <p className="warn">One of these tokens uses the name of a token IBEX lists, from another address. It is shown with part of its address.</p>}
          <p className="warn">Proceed at your own risk.</p>
          <p className="dim">{COMMUNITY_KEEPER_NOTE}</p>
          {vp.observed ? null
            : priceCheck === null ? <p className="dim">Checking this pool&apos;s price against the market…</p>
            : priceCheck.state === 'failed' || priceCheck.state === 'held' || priceCheck.state === 'noprice' ? <p className="warn">This pool&apos;s price could not be checked against the market just now, so deposits are off. It is tried again every half minute.</p>
            : priceCheck.state === 'none' ? <p className="warn">IBEX has no other price for these tokens, so this pool&apos;s price cannot be checked against the market. A pool trades at whatever price its creator and its traders set: compare it with a price you trust before you deposit.</p>
            : priceCheck.capHit || Math.abs(priceCheck.gapPct) >= gapLimitPct(priceCheck, depositGapPct) ? <p className="warn"><b>This pool&apos;s price is {Math.abs(priceCheck.gapPct) >= 1000 ? 'more than 1,000' : Math.abs(priceCheck.gapPct) < 10 ? fmtGapLimit(Math.abs(priceCheck.gapPct)) : Math.abs(priceCheck.gapPct).toFixed(0)}% away from the market price</b> of these tokens in the pools IBEX lists. A deposit here would trade your tokens at this pool&apos;s price, so {
                !priceCheck.capHit && Math.abs(priceCheck.gapPct) < gapLimitPct(priceCheck, widestGapPct)
                  ? <>a band this narrow takes none while the gap is {fmtGapLimit(gapLimitPct(priceCheck, depositGapPct))}% or more; a wider band allows up to {fmtGapLimit(gapLimitPct(priceCheck, widestGapPct))}%.</>
                  : <>deposits are off while the gap is {fmtGapLimit(gapLimitPct(priceCheck, depositGapPct))}% or more.</>} It is checked again every half minute.</p>
            : Math.abs(priceCheck.gapPct) >= gapLimitPct(priceCheck, depositGapPct) / 2 ? <p className="warn">This pool&apos;s price is {Math.abs(priceCheck.gapPct).toFixed(1)}% away from the market price of these tokens in the pools IBEX lists.</p>
            : <p className="dim">This pool&apos;s price is within {Math.max(0.1, Math.abs(priceCheck.gapPct)).toFixed(1)}% of the market price of these tokens in the pools IBEX lists.</p>}
          <p>
            The price is checked when you deposit, not afterwards. In a small pool one trader can move the
            price and hold it there, and automatic rebalancing follows the pool&apos;s own price: your position
            can be moved to a made-up price, where that trader buys your tokens for far less than they are worth.
          </p>
          <label className="checkline">
            <input type="checkbox" checked={ack} onChange={(e) => { setAck(e.target.checked); lsSet(ackKey, e.target.checked ? '1' : '') }} />
            {' '}I checked the tokens myself and understand that IBEX did not review this pool
          </label>
        </div>
      )}
      {tooSmall && (
        <div className="wrapnote">A new position must be worth at least {MIN_NEW_POSITION_USD} dollars. This one comes to about {Math.floor(newUsd as number) === 1 ? '1 dollar' : `${Math.floor(newUsd as number)} dollars`}.</div>
      )}
      {/* the WETH side has its own line above (the wrap, or what the wallet holds) */}
      {shortTok && shortTok !== wethTok && (
        <div className="wrapnote">You have {fmt((shortTok === vp.token0 ? balances?.t0 : balances?.t1) ?? 0n, shortTok.decimals, 6)} {shortTok.symbol}. Lower the amount or add {shortTok.symbol} to your wallet.</div>
      )}
      {readsUnfunded && (
        <div className="wrapnote">The price reads need about {fmtEthCost(Number(readAdd) / 1e18)} ETH in your read tank first, and your wallet holds {fmtEthCost(Number(balances!.eth) / 1e18)} ETH. Add ETH to your wallet{readsCanLower ? ' or lower the days' : ''}.</div>
      )}
      {newUsd === null && (a0 > 0n || a1 > 0n) && (
        <div className="zapnote"><span className="dim">IBEX has no dollar price for these tokens, so it cannot check the {MIN_NEW_POSITION_USD}-dollar minimum here.</span></div>
      )}
      {shape !== STRATEGY_SPOT ? (
        <div className="deprow">
          <button className="act primaryact" disabled={bad || tooSmall || shortTok !== null || readsUnfunded || capWrong !== null || stopHeld || !!busy} onClick={submitShape}>
            {shape === STRATEGY_LIMIT ? `Place ${sell ? 'sell' : 'buy'} order` : `Deposit ${shapeName(shape).toLowerCase()}`}
          </button>
          <span className="dim depnote">
            {amountsWrong && (shape === STRATEGY_LIMIT
              ? `a ${sell ? 'sell' : 'buy'} order takes ${contractSell ? vp.token0.symbol : vp.token1.symbol} only`
              : `a ${shapeName(shape).toLowerCase()} takes both tokens`)}
          </span>
        </div>
      ) : (a0 > 0n) !== (a1 > 0n) ? (
        // One token entered: two explicit choices instead of a checkbox whose
        // meaning had to be inferred (user feedback 2026-09-02).
        <div className="deprow onesided">
          <div className="depchoice">
            {plan && (
              <button className="act primaryact" disabled={bad || tooSmall || shortTok !== null || readsUnfunded || capWrong !== null || panicHeld || !!busy} onClick={() => submit('zap')}>
                Balance &amp; deposit{panicOn ? ' + panic sell' : ''}
              </button>
            )}
            <span className="dim depnote">
              {plan
                ? plan.via || plan.own
                  ? <>Swaps {fmt(plan.amountIn, zapTok.decimals, showDecs(zapTok.decimals))} {zapTok.symbol} → {zapGet.symbol}{zapVia},
                      then deposits both sides in a centred band.{zapLeast}</>
                  : <>Swaps {fmt(plan.amountIn, zapTok.decimals, showDecs(zapTok.decimals))} {zapTok.symbol} → {zapGet.symbol} first{' '}
                      and deposits both sides in a centred band — a normal, keeper-managed position.</>
                : ownPending ? 'Working out the swap…' : declined}
            </span>
          </div>
          <div className="depchoice">
            <button className={`act ${plan ? '' : 'primaryact'}`} disabled={bad || tooSmall || shortTok !== null || readsUnfunded || capWrong !== null || panicHeld || !!busy} onClick={() => submit('single')}>
              Deposit one-sided{panicOn ? ' + panic sell' : ''}
            </button>
            <span className="dim depnote">
              {(() => {
                const tok = a0 > 0n ? vp.token0 : vp.token1
                const other = a0 > 0n ? vp.token1 : vp.token0
                // token0 is laid above the pool tick; in a pool shown the other way round
                // (quote = token0) that is below the price the user sees
                return <>Your {tok.symbol} sits just {(a0 > 0n) !== inv ? 'above' : 'below'} the price and converts
                  to {other.symbol} as the price moves into the band — a range order that earns fees while
                  it fills. Auto-rebalance stays off for this position so the fill is kept.</>
              })()}
            </span>
          </div>
        </div>
      ) : (
        <div className="deprow">
          <button className="act primaryact" disabled={bad || tooSmall || shortTok !== null || readsUnfunded || capWrong !== null || ownPending || panicHeld || !!busy} onClick={() => submit(zapping ? 'zap' : 'both')}>
            {zapping ? 'Balance & deposit' : 'Deposit both tokens'}{panicOn ? ' + panic sell' : ''}
          </button>
          <span className="dim depnote">
            {zapping && `Swaps first${zapVia}, then deposits both sides — two signatures plus approvals`}
          </span>
        </div>
      )}
      {/* the page-level lines sit under the nav, out of view when the form is
          scrolled to; a stuck 'depositing…' looked like dead buttons (user,
          2026-09-07). Repeated here, where the click happened. */}
      {busy && <div className="busy">{busy}…{/confirm|wallet/.test(busy) || !/sent|waiting/.test(busy) ? ' (the wallet may be waiting for you)' : ''}</div>}
      {status && <div className="err">{status}</div>}
    </div>
  )
}

/** Inline editor for an existing position's parameters. */
function ParamsEditor({ p, vp, run, busy, onDone }: {
  p: VaultPosition; vp: VaultPool; run: Runner; busy: string; onDone: () => void
}) {
  // a re-mint places the band around the pool's own price: held on an off-market community pool
  const [priceCheck] = usePriceCheck(vp)
  const [widthPct, setWidthPct] = useState((p.widthBps / 100).toString())
  const [delay, setDelay] = useState(p.delaySec)
  const [auto, setAuto] = useState(p.autoSnuggle)
  const [comp, setComp] = useState(p.autoCompound)
  const widthBps = Math.round(Number(widthPct) * 100)
  // what the keeper will mint: snapped to the spacing, and an odd number of
  // spacings for a centred band (spot, curve) so the re-cut is not lop-sided
  const plainWidth = snapWidth(widthBps, vp.tickSpacing)
  const effWidth = p.strategy === STRATEGY_SPOT || p.strategy === STRATEGY_CURVE
    ? centredWidth(widthBps, vp.tickSpacing, WIDTH_MAX_BPS) : plainWidth
  // a curve's outermost shell must stay under the cap too (FundsFacet InvalidShapeWidth)
  const shells = p.strategy === STRATEGY_CURVE ? Math.max(1, (p.ranges ?? []).filter((r) => r.weightBps > 0).length) : 1
  const curveTooWide = effWidth * 2 ** (shells - 1) > WIDTH_MAX_BPS
  // ...at the limit of the width being applied (half of it, between 1% and 5%)
  const limitPct = rebalanceGapLimitPct(Number.isFinite(effWidth) && effWidth > 0 ? effWidth : p.widthBps)
  const priceBlocked = priceHolds(vp, priceCheck, limitPct)
  // an observed pool's re-mint is a rebalance: held on an empty read tank, as Rebalance now is (Auditor, full sweep 5)
  const rt = useReadTank(vp.observed ? p.owner : null)
  const tankHeld = !!vp.observed && readShort(rt)
  // editing a live position is expert territory: the vault's own limits, nothing narrower
  const bad = !(widthBps >= 1 && widthBps <= WIDTH_MAX_BPS) || delayBad(delay) || curveTooWide
  return (
    <div className="deprow opts editor">
      <label><span>Width %</span>
        <input value={widthPct} onChange={(e) => setWidthPct(num(e.target.value))} inputMode="decimal" /></label>
      {!bad && effWidth !== widthBps && (
        <span className="dim">snaps to {(effWidth / 100).toFixed(effWidth % 100 === 0 ? 0 : 2)}%{effWidth !== plainWidth && <> — an odd number of spacings keeps the band centred</>}</span>
      )}
      {curveTooWide && <span className="warn">The outermost shell ({(effWidth * 2 ** (shells - 1) / 100).toFixed(0)}%) is over the {WIDTH_MAX_BPS / 100}% cap</span>}
      {delayBad(delay) && <span className="warn">Delay: 0 to 7 days</span>}
      <label><span>Delay</span>
        <DelayField s={delay} onChange={setDelay} /></label>
      <label className="check"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Auto-rebalance</label>
      {p.strategy === STRATEGY_SPOT && (
        <label className="check"><input type="checkbox" checked={comp} onChange={(e) => setComp(e.target.checked)} /> Auto-compound</label>
      )}
      <button className="act" disabled={bad || !!busy}
        onClick={() => run('Saving parameters', () => sendTx({
          ...VAULT2_TARGET, functionName: 'updateParameters',
          args: [p.id, BigInt(delay), effWidth, auto, comp],
        }).catch((e) => { if (revertName(e) === 'InvalidShapeWidth') throw new Error(remintRefusal(e)); throw e })).then((ok) => { if (ok) onDone() })}>Save</button>
      {(
        // V2's remint: save, then re-mint the band around the current price now.
        // The one thing it costs the user beyond gas is said before the click.
        <button className="act" disabled={bad || !!busy || priceBlocked || tankHeld}
          title="saves if anything changed, then re-mints the band at this width around the current price"
          onClick={() => run('Saving and applying now', async () => {
            const changed = effWidth !== p.widthBps || delay !== p.delaySec || auto !== p.autoSnuggle || comp !== p.autoCompound
            let saved = false
            if (changed) { await sendTx({ ...VAULT2_TARGET, functionName: 'updateParameters', args: [p.id, BigInt(delay), effWidth, auto, comp] }); saved = true }
            await sendTx({ ...VAULT2_TARGET, functionName: 'remint', args: [p.id] })
              .catch((e) => {
                // the save is on chain either way; say so, and that it applies at the next rebalance
                if (isUserRejection(e)) throw saved ? new Error('Settings saved (they apply at the next rebalance). You cancelled the re-mint in your wallet.') : e
                if (e instanceof TxReplaced) throw saved ? new Error(`Settings saved (they apply at the next rebalance). The re-mint: ${e.message}`) : e
                throw new Error((saved ? 'Settings saved (they apply at the next rebalance). The re-mint was refused: ' : '') + remintRefusal(e))
              })
          }).then((ok) => { if (ok) onDone() })}>Save and apply now</button>
      )}
      {priceBlocked && <span className="warn depnote">{rebalanceHeld(priceCheck, priceBlocked, limitPct)} Save alone still works.</span>}
      {tankHeld && !priceBlocked && <span className="warn depnote">{READ_SHORT} Save alone still works.</span>}
      <span className="dim depnote">
        {p.ranges
          ? `Save alone applies the ${p.strategy === STRATEGY_CURVE ? 'core' : 'flank'} width at the next rebalance (whole tick spacings${p.strategy === STRATEGY_CURVE ? ', the outermost shell under the vault\'s cap' : ''}). Save and apply now re-cuts the whole group around the current price straight away (it counts as a rebalance); what the shape cannot hold is parked in a tail range, only dust comes back to your wallet.`
          : 'Save alone applies the width at the next rebalance. Save and apply now re-mints the band straight away with the tokens the position holds — the vault never swaps, so a position holding both tokens gets a band centred on the price, and one holding a single token (out of range) gets the whole width on that token\'s side, hugging the price, out of range until it moves back through. It counts as a rebalance; the share of your tokens the new band cannot hold comes back to your wallet.'}
      </span>
    </div>
  )
}

/** The user's own no in the wallet. One press can be several transactions (a wrap, a swap, the deposit), so it says
 *  when an earlier one has already gone through. */
const cancelled = (earlier: boolean) => (earlier
  ? 'You cancelled this step in your wallet, so it was not sent. What you confirmed before it has gone through.'
  : 'You cancelled this in your wallet, so it was not sent.')

/** remint's refusals in plain words. */
function remintRefusal(e: unknown): string {
  const name = revertName(e)
  if (name === 'MinimumHoldTimeNotMet') return 'Deposited less than a minute ago — apply now opens one minute after a deposit.'
  if (name === 'TWAPSpotDivergence') return 'The price is moving too fast against its five-minute average for a safe re-mint right now. Try again in a minute or two; nothing was changed.'
  if (name === 'RebalanceWouldNotChangeRange' || name === 'RangeUnchanged') return 'The band is already where these settings would put it — nothing to apply.'
  if (name === 'NotRebalanceable') return 'A limit order is never re-cut: it fills, expires, or you cancel it.'
  if (name === 'PositionInRange') return 'The price sits inside this shape and the group holds mostly one token: a re-cut now would move it off the price it has just reached. Wait for the price to leave, or close the position.'
  if (name === 'InvalidShapeWidth') return 'A shape\'s width is whole tick spacings, at least one, and a curve\'s outermost shell must stay under the vault\'s cap.'
  if (name === 'PoolInactive') return 'This pool has been delisted, so re-mints are switched off. Withdrawals are unaffected.'
  return errText(e)
}

/** A community pool's price against the market, re-read every half minute, and whether it
 *  holds money back: unanswered, failed, or PRICE_GAP_BLOCK_PCT or more away. A curated pool
 *  is never checked and never blocked. */
function usePriceCheck(vp: VaultPool, limitPct: number = PRICE_GAP_BLOCK_PCT): [PriceCheck | null, boolean] {
  const [priceCheck, setPriceCheck] = useState<PriceCheck | null>(null)
  useEffect(() => {
    if (!priceChecked(vp)) return
    let live = true
    const read = () => fetchPriceCheck(vp).then((c) => { if (live) setPriceCheck(c) })
    read()
    const t = setInterval(read, 30_000)
    return () => { live = false; clearInterval(t) }
  }, [vp])
  return [priceCheck, priceHolds(vp, priceCheck, limitPct)]
}
/** Does the price check hold money or a rebalance back on this pool? Unanswered, failed, or
 *  `limitPct` or more from the market. On a Uniswap V4 pool also while its facade gives no
 *  average price ('held'), and while IBEX has no deep pool to compare with ('none'): there the
 *  vault places a band on the word of ONE curated pool, whatever its depth, so the page waits
 *  as the keeper does. On a community pool 'none' only warns. */
function priceHolds(vp: VaultPool, c: PriceCheck | null, limitPct: number): boolean {
  if (!priceChecked(vp)) return false
  if (c === null || c.state === 'failed' || c.state === 'held' || c.state === 'noprice') return true
  if (c.state === 'none') return vp.venue === 'v4'
  return c.capHit === true || Math.abs(c.gapPct) >= gapLimitPct(c, limitPct)
}

/** The swap before a deposit into a Uniswap V4 pool (docs/design_v4_swap_in.md): planned in each
 *  curated pool of the pair that can carry it, the band taken from the V4 pool's own tick; the
 *  one to use chosen by rule 1. [plan, why there is none]: both null when the amounts already fit. */
function planVia(via: SwapVia, bal0: bigint, bal1: bigint, spacing: number, widthBps: number): [FormPlan | null, string | null] {
  if (via.state === 'none') return [null, via.reason]
  const band = centeredRange(via.v4Tick, spacing, widthBps)
  if (!band) return [null, null]
  let why: string | null = null, fits = false
  const planned = via.candidates.flatMap((c) => {
    try {
      const plan = planTwoPool({
        bal0, bal1, v4SqrtP: via.v4SqrtP, ...band, range: (t) => centeredRange(t, spacing, widthBps), swapTick: c.tick, swapFeePips: c.feePips,
        swapLiquidity: c.liquidity, avgTick: via.avgTick, slippageBps: ZAP_SLIPPAGE_BPS,
      })
      if (plan === null) fits = true
      return plan === null ? [] : [{ ...c, plan }]
    } catch (e) {
      if (!(e instanceof SwapDeclined)) throw e
      why = e.message
      return []
    }
  })
  const chosen = chooseSwapPool(planned)
  if (!chosen) return [null, fits ? null : why]
  const { pool, tick, feePips, liquidity, isReference, plan } = chosen
  const fair = Math.pow(1.0001, via.avgTick), atFair = plan.sellToken0 ? Number(plan.amountIn) * fair : Number(plan.amountIn) / fair
  return [{ sellToken0: plan.sellToken0, amountIn: plan.amountIn, minOut: plan.minOut, underPct: Math.max(0, (1 - Number(plan.minOut) / atFair) * 100),
            via: { pool, tick, feePips, liquidity, isReference }, thin: plan.marginBps < ZAP_SLIPPAGE_BPS / 2 }, null]
}

/** The same check once more, at the moment money is about to move. The buttons rest on a reading
 *  up to half a minute old, and the wallet's prompts (wrap, approvals, swap) can take minutes: a
 *  thin public pool pushed in that time would get the band, or the swap's floor, at the pushed
 *  price, and the vault's own limit is wider than the page's (Auditor, 2026-12-04). Refuses with
 *  nothing sent. A curated pool is not checked. */
async function refuseIfPriceOff(vp: VaultPool, limitPct: number, what: string): Promise<void> {
  if (!priceChecked(vp)) return
  if (priceHolds(vp, await fetchPriceCheck(vp), limitPct)) throw new Error(
    // under 200 characters with the longest step name: the status line cuts a message there (errText)
    `This pool\u2019s price moved too far from the market price, or could not be checked. Stopped before ${what}; nothing more was sent.`)
}

/** Why an owner's own rebalance is held on a community pool, or '' when it is not: a rebalance
 *  re-places the band around the pool's own price, so while that price is far from the market
 *  the site does not send one (Checker on 8748a54). The keeper has the same limit of its own
 *  since 2026-11-30 (vaultkeeper_v2.py, _price_hold). */
function rebalanceHeld(c: PriceCheck | null, blocked: boolean, limitPct: number): string {
  if (!blocked) return ''
  if (c === null) return 'Checking this pool\u2019s price against the market…'
  const pc = (x: number) => (x >= 1000 ? 'more than 1,000' : x >= 10 || Number.isInteger(x) ? x.toFixed(0) : x >= 1 ? x.toFixed(1) : x.toFixed(2))
  if (c.state === 'held') return (c.bound ? 'This pool\u2019s price is too far from the price of these tokens in the pools IBEX lists, so the vault places no band here just now and a rebalance is off.'
    : 'The vault cannot price this pool\u2019s tokens against the pools IBEX lists just now, so it places no band here and a rebalance is off.') + ' It is checked again every half minute. Withdrawing is not affected.'
  if (c.state === 'none') return 'IBEX has no pool deep enough to compare this pool\u2019s price with just now, so a rebalance is off here. It is checked again every half minute. Withdrawing is not affected.'
  // wording for observed pools, approved by the owner 2026-12-07
  if (c.state === 'noprice') return `${observedNoPrice(c.why)}, so a rebalance is off here. Withdrawing is not affected.`
  if (c.state === 'ok' && c.observed) return `This pool\u2019s price is ${pc(Math.abs(c.gapPct))}% away from its own price over the last 15 minutes, so a rebalance is off here while the gap is ${pc(gapLimitPct(c, limitPct))}% or more. Withdrawing is not affected.`
  if (c.state === 'ok') return `This pool\u2019s price is ${pc(Math.abs(c.gapPct))}% away from the market price of these tokens in the pools IBEX lists. A rebalance would place your band around this pool\u2019s price, so ${c.capPct !== undefined && c.capPct <= limitPct ? '' : 'for a band this wide '}it is off here while the gap is ${pc(gapLimitPct(c, limitPct))}% or more. Withdrawing is not affected.`
  return 'This pool\u2019s price could not be checked against the market just now, so a rebalance is off here. It is tried again every half minute.'
}
/** The gap at which a band of this width is no longer re-placed on a community pool: half its
 *  width, the deposit limit at the most, with no lower bound. The keeper's own rule (vaultkeeper_v2.py,
 *  _gap_limit): a band placed against a price pushed by less than half its width still
 *  straddles the market price (Auditor pass 3). */
/** a gap limit as the page prints it: 5, 1.1, 0.75 */
const fmtGapLimit = (x: number) => (Number.isInteger(x) ? x.toFixed(0) : x >= 1 ? x.toFixed(1) : x.toFixed(2))
const rebalanceGapLimitPct = (widthBps: number) => Math.min(PRICE_GAP_BLOCK_PCT, Math.max(0.01, widthBps / 200))
/** The gap at which money is no longer taken into a band of this width: the deposit limit, and on
 *  EVERY Uniswap V4 pool half the band's width if that is less, as the keeper and the Rebalance
 *  button hold them (design_v4.md 5; V4 stack audit 2026-12-06: IBEX's own V4 pools were held
 *  only at 5%). A width that is not a number gets the strictest limit. */
const v4PublicGapPct = (vp: VaultPool, widthBps: number) =>
  vp.venue === 'v4' ? rebalanceGapLimitPct(Number.isFinite(widthBps) && widthBps > 0 ? widthBps : 1) : PRICE_GAP_BLOCK_PCT

/** a moment in the reader's own time zone, with the zone named (the warm-up lines gave a bare clock time) */
const whenLocal = (s: number, day = true) => new Date(s * 1000).toLocaleString(undefined,
  { ...(day ? { month: 'short', day: 'numeric' } : {}), hour: '2-digit', minute: '2-digit', timeZoneName: 'short' })
/** Why an observed pool's observer gives no price, in plain words (NoPrice's `why`). wording approved by the owner 2026-12-07;
 *  "15-minute price" is his choice of 2026-12-09: the page's header shows the pool's live price beside these lines */
const observedNoPrice = (why: number) =>
  why === 3 ? 'This pool\u2019s price is moving too fast for a 15-minute price just now'
  : why === 2 ? 'IBEX has not taken this pool\u2019s 15-minute price lately'
  : 'This pool\u2019s 15-minute price is still being measured'
/** the least a NEW position may be worth through the site (the keeper parks one under 20 dollars) */
const MIN_NEW_POSITION_USD = 25
/** owner's wording, 2026-12-08: the keeper's per-cycle budget on community pools */
const COMMUNITY_KEEPER_NOTE = 'On community pools the keeper serves a limited number of positions each minute. When many are waiting, a rebalance, a stop or a limit order can come late.'
const usd0 = (x: number) => `${Math.floor(x).toLocaleString('en-US')} dollars`

/** An observed pool's listing on the vault, read every half minute: 'never' while IBEX has registered it but not yet
 *  listed it, when nothing reads its price (Checker LOW at 7f90154); 'removed' after removePool; null until read or
 *  on a failed read. */
function usePoolListed(vp: VaultPool): PoolListing | null {
  const [listed, setListed] = useState<PoolListing | null>(null)
  useEffect(() => {
    if (!vp.observed) return
    let live = true
    const read = () => { fetchPoolListed(vp.poolId).then((r) => { if (live && r !== null) setListed(r) }) }
    read()
    const t = setInterval(read, 30_000)
    return () => { live = false; clearInterval(t) }
  }, [vp])
  return listed
}

/** an observed pool registered but not yet listed. Wording approved by the owner 2026-12-07 */
const OBSERVED_NOT_OPEN = 'Not open yet: IBEX has not listed this pool, so it takes no deposit and nothing reads its price. Both start once it is listed.'

/** The pool row's note on an observed pool. Wording approved by the owner 2026-12-07, the "not open yet" line included; "while the pool is in use" 2026-12-08 */
function ObservedRowNote({ vp }: { vp: VaultPool }) {
  const listed = usePoolListed(vp)
  return (
    <div className="communitynote">
      {listed === 'never' && <><b>{OBSERVED_NOT_OPEN}</b><br /></>}
      <b>Priced by its own trading.</b> IBEX has a price for only one of this pool&apos;s tokens. The vault
      holds this pool to its own price over the last 15 minutes, read by IBEX a few times a minute while the
      pool is in use: after a fast move it has no price for a while, and deposits, adds and rebalances wait. A
      position here may be worth at most 500 dollars when money goes in, and it takes plain bands only.
      Withdrawals are never held.
    </div>
  )
}

/** The deposit form's notice on an observed pool (the third V4 adapter; design_v4_price_observer.md, section 6):
 *  where its price comes from, whether deposits are open, the caps with the room left (the owner's decision of
 *  2026-12-07), and the request that wakes a cold pool. Wording approved by the owner 2026-12-07. */
function ObservedNotice({ vp, priceCheck, limitPct, account, run, busy, onRoom }: {
  vp: VaultPool; priceCheck: PriceCheck | null; limitPct: number; account: `0x${string}` | null; run: Runner; busy: string
  onRoom?: (r: ObservedRoom | null) => void
}) {
  const [room, setRoom] = useState<ObservedRoom | null>(null)
  const [req, setReq] = useState<{ last: number; interval: number } | null>(null)
  const [tick, setTick] = useState(0)
  const listed = usePoolListed(vp)
  useEffect(() => {
    let live = true
    const read = () => {
      fetchObservedRoom(vp).then((r) => { if (live) { setRoom(r); onRoom?.(r) } })
      fetchPriceRequest(vp).then((r) => { if (live) setReq(r) })
    }
    read()
    const t = setInterval(read, 30_000)
    return () => { live = false; clearInterval(t) }
  }, [vp, tick])
  const now = Date.now() / 1000
  const asked = req !== null && req.last > 0 && now < req.last + req.interval
  // a request on a pool nobody pays reads for buys half an hour of them (the reader's WARM_S; read tank design 11)
  const warm = asked && now < req!.last + OBSERVED_WARM_S
  // a pool with no price, unless it is moving too fast: it may simply not be read (the reader reads a pool in its
  // first day, while a position there pays for its reads, or for half an hour after a request; read tank design 12)
  const cold = listed === 'listed' && priceCheck !== null && priceCheck.state === 'noprice' && priceCheck.why !== 3
  const gap = priceCheck !== null && priceCheck.state === 'ok' ? Math.abs(priceCheck.gapPct) : null
  const limit = priceCheck !== null && priceCheck.state === 'ok' ? gapLimitPct(priceCheck, limitPct) : limitPct
  return (
    <div className="deprow communityack">
      <p>
        <b>Priced by its own trading.</b> IBEX has a price for only one of this pool&apos;s tokens, so there is no other
        market to check this pool&apos;s price against. The vault takes money here only near this pool&apos;s own price
        over the last 15 minutes, and how much a position may hold is capped.
      </p>
      {listed === 'never' ? <p className="warn">{OBSERVED_NOT_OPEN}</p>
        : listed === 'removed' ? <p className="warn">IBEX removed this pool: it takes no new deposits and the keeper no longer acts on it. You can still withdraw.</p>
        : priceCheck === null ? <p className="dim">Reading this pool&apos;s recent price…</p>
        : priceCheck.state === 'noprice' ? <p className="warn">{observedNoPrice(priceCheck.why)}, so deposits are off here.{priceCheck.why === 1 && ' It takes about seven minutes of reads.'} It is checked again every half minute.</p>
        : priceCheck.state !== 'ok' ? <p className="warn">This pool&apos;s recent price could not be read just now, so deposits are off. It is tried again every half minute.</p>
        : priceCheck.capHit || gap! >= limit ? <p className="warn"><b>This pool&apos;s price is {gap!.toFixed(1)}% away from its own price over the last 15 minutes</b>, so deposits are off while the gap is {fmtGapLimit(limit)}% or more.</p>
        : gap! >= limit / 2 ? <p className="warn">This pool&apos;s price is {gap!.toFixed(1)}% away from its own price over the last 15 minutes.</p>
        : <p className="dim">This pool&apos;s price is within {Math.max(0.1, gap!).toFixed(1)}% of its own price over the last 15 minutes.</p>}
      {cold && (
        <p>
          {warm
            ? <>Someone asked for this pool&apos;s price. IBEX reads it until {whenLocal(req!.last + OBSERVED_WARM_S, false)} (half
                an hour), and from then on while a position here pays for its reads. A price takes about eight minutes of
                reads, and the pool must be deep enough to be read.</>
            : asked && priceCheck!.state === 'noprice' && priceCheck!.reading
            // reads are arriving (a sample or a read in the last 3 minutes): the line above says so
            ? null
            : asked
            ? <>The half hour of reads after the last request is over. This pool can be asked for again
                from {whenLocal(req!.last + req!.interval)}.</>
            : <>IBEX reads a pool&apos;s price in its first day after listing and while a position there pays for its reads.
                Otherwise it reads it for half an hour after someone asks, enough to make a first deposit. Asking costs
                only gas, once a day per pool; the pool must be deep enough to be read.{' '}
                {account && V4_OBSERVED_ADAPTER && vp.v4Id
                  ? <button className="linkbtn" disabled={!!busy || req === null}
                      onClick={() => run('Asking for this pool\u2019s price', () => sendTx({
                        address: V4_OBSERVED_ADAPTER!, abi: OBSERVED_ADAPTER_ABI as unknown as Abi, functionName: 'requestPrice', args: [vp.v4Id],
                      }).catch((e) => {
                        if (revertName(e) === 'TooSoon') throw new Error('Someone already asked for this pool\u2019s price today. Nothing was sent.')
                        throw e
                      })).then(() => setTick((x) => x + 1))}>Ask for a price</button>
                  : <span className="dim">Connect a wallet to ask.</span>}</>}
        </p>
      )}
      {room === null ? <p className="dim">Reading the limits on this pool…</p>
        : <p>
            A position here may be worth at most {usd0(room.positionCap)}, and each deposit or add at least {usd0(room.minAdd)}.
            Room left: {room.poolRoom === null
              ? <>{usd0(room.globalRoom)} over every pool of this kind. The room left in this pool shows once it has a price.</>
              : <>{usd0(room.poolRoom)} in this pool, {usd0(room.globalRoom)} over every pool of this kind.</>}
          </p>}
    </div>
  )
}

function RebalanceNow({ p, vp, busy, run }: { p: VaultPosition; vp: VaultPool; busy: string; run: Runner }) {
  const limitPct = rebalanceGapLimitPct(p.widthBps)
  const [priceCheck, priceBlocked] = usePriceCheck(vp, limitPct)
  const rt = useReadTank(vp.observed ? p.owner : null)
  const held = vp.observed && readShort(rt) ? READ_SHORT : rebalanceHeld(priceCheck, priceBlocked, limitPct)
  return (
    <>
      {vp.observed && <ReadsPaid id={p.id} />}
      <button className="act" disabled={!!busy || priceBlocked || (vp.observed && readShort(rt))} title={held || undefined}
        onClick={() => run(`Rebalancing #${p.id}`, () => sendTx({
          ...VAULT2_TARGET, functionName: 'manualSnuggle', args: [p.id],
        }).catch((e) => { throw new Error(rebalanceRefusal(e)) }))}>Rebalance now</button>
      {held && (priceCheck !== null || (vp.observed && readShort(rt))) && <span className="warn depnote">{held}</span>}
    </>
  )
}

/** A public pool listed before its gauge existed earns no UP until someone tells the vault the
 *  gauge is live (ListingFacet.refreshRewardAdapter: anyone, once per pool, gas only). Shown
 *  only while the vault itself says the call would go through. */
function GaugeRefresh({ vp, canSend, connected, run, busy }: { vp: VaultPool; canSend: boolean; connected: boolean; run: Runner; busy: string }) {
  const [can, setCan] = useState(false)
  useEffect(() => {
    let live = true
    canRefreshGauge(vp.poolId).then((ok) => { if (live) setCan(ok) })
    return () => { live = false }
  }, [vp.poolId])
  if (!can) return null
  return (
    <span>
      {' '}· This pool now has a live gauge on the up. exchange, and the vault is not using it yet. Anyone can switch
      it on, once, for gas only. From then on new positions are staked in the gauge: they earn UP, and their trading
      fees go to the gauge&apos;s voters. A position that is already open is staked at its next rebalance.{' '}
      {canSend
        ? <button className="linkbtn" disabled={!!busy}
            onClick={() => run('Switching on UP emissions', () => sendTx({
              address: VAULT2!, abi: LISTING_ABI as unknown as Abi, functionName: 'refreshRewardAdapter', args: [vp.poolId],
            }).catch((e) => {
              if (revertName(e) === 'NothingToUpdate') throw new Error('Nothing to switch on: the pool already uses its gauge, or the gauge is not live.')
              if (revertName(e) === 'ListingNotOffered') throw new Error('Public listing is switched off right now, and this with it. Nothing was sent.')
              throw e
            })).then((ok) => { if (ok) { setCan(false); void loadCommunityPools(true) } })}>Switch on UP emissions</button>
        : <span className="dim">{connected ? 'Open your own dashboard with a connected wallet to switch it on.' : 'Connect a wallet to switch it on.'}</span>}
    </span>
  )
}

/** Add funds to a position that already exists, without closing it.
 *  The vault unstakes from the gauge, splits whatever rewards that releases,
 *  adds the liquidity, hands back what the band could not use, and restakes —
 *  all in one transaction. Approvals run first, in the same click. */
/** Ticks of drift the pool snapshot can hide between render and signature.
 *  Near a band edge the minority side's requirement moves ~8% per tick, so a
 *  rounding-sized overshoot silently under-adds: the pair mints less than was
 *  asked for and the majority side comes straight back. Surplus is refunded in
 *  the same transaction, so asking for too much costs nothing while asking for
 *  too little costs part of the deposit. */
const DRIFT_TICKS = 20

/** Raw amount of each token one unit of liquidity costs at price `sqrtP`.
 *  Same maths as positionAmounts, but branching on the pool's own sqrt price
 *  rather than its integer tick — see PoolState for why that distinction is
 *  load-bearing here. */
function needPerLiquidity(sqrtP: number, lower: number, upper: number) {
  const sq = (t: number) => Math.pow(1.0001, t / 2)
  const [sa, sb] = [sq(lower), sq(upper)]
  if (sqrtP <= sa) return { amount0: 1 / sa - 1 / sb, amount1: 0 }
  if (sqrtP >= sb) return { amount0: 0, amount1: sb - sa }
  return { amount0: 1 / sqrtP - 1 / sb, amount1: sqrtP - sa }
}

/** Which side cannot cover a single unit of liquidity, or null if the pair
 *  mints. Uniswap takes min(what each side buys) and floors each to an
 *  integer, so "> 0" is not the test — a few wei of dust buys a fraction of a
 *  unit, floors to zero, and reverts with no reason string. */
function shortSide(need: { amount0: number; amount1: number },
                   a0: bigint, a1: bigint, vp: VaultPool): string | null {
  const l0 = need.amount0 > 0 ? Number(a0) / need.amount0 : Infinity
  const l1 = need.amount1 > 0 ? Number(a1) / need.amount1 : Infinity
  if (Math.min(l0, l1) >= 1) return null
  return l0 <= l1 ? vp.token0.symbol : vp.token1.symbol
}

function AddFunds({ p, vp, sqrtP, account, balances, run, busy, onDone }: {
  p: VaultPosition; vp: VaultPool; sqrtP?: number; account: `0x${string}`
  balances: Balances | null; run: Runner; busy: string; onDone: () => void
}) {
  const [v0, setV0] = useState('')
  const [v1, setV1] = useState('')
  const [clamped, setClamped] = useState('')
  const [fees, rereadFees] = useFlowFees(account)
  // an observed pool takes no added funds while the read tank holds less than a day (docs/design_observed_read_tank.md 6)
  const readsShort = vp.observed && readShort(useReadTank(vp.observed ? account : null))
  const a0 = useMemo(() => { try { return parseUnits(v0 || '0', vp.token0.decimals) } catch { return -1n } }, [v0, vp])
  const a1 = useMemo(() => { try { return parseUnits(v1 || '0', vp.token1.decimals) } catch { return -1n } }, [v1, vp])

  // The band, not the depositor, sets the ratio. A side left empty while the
  // band still wants it mints zero liquidity, and Uniswap reverts with no
  // reason string at all — which is exactly how the first live add failed.
  // Decide it here rather than finding out on-chain.
  const need = useMemo(
    () => (sqrtP === undefined ? null : needPerLiquidity(sqrtP, p.tickLower, p.tickUpper)),
    [sqrtP, p.tickLower, p.tickUpper],
  )
  const short = useMemo(
    () => (!need || a0 < 0n || a1 < 0n ? null : shortSide(need, a0, a1, vp)),
    [need, a0, a1, vp],
  )
  // No price means no verdict, and the chain's verdict is the unreadable one:
  // hold the button rather than let that window through.
  // a community pool whose price has since left the market takes no more money either
  // (Auditor re-check, 2026-11-30: the gate was on the new-position form only)
  // on a public Uniswap V4 pool at half the band's width if that is less than 5%, as a deposit is
  const addGapPct = v4PublicGapPct(vp, p.widthBps)
  const [priceCheck, priceBlocked] = usePriceCheck(vp, addGapPct)
  const bad = a0 < 0n || a1 < 0n || (a0 === 0n && a1 === 0n) || !need || !!short || priceBlocked

  // "Pay with ETH", as on the new-position form (owner, 2026-12-04: a wallet holding ETH and no
  // WETH could not add to a WETH pool): the wallet's ETH, less a little for gas, counts on the
  // WETH side, and the add wraps what it needs beyond the wallet's WETH first, as one more signature
  const wethTok = hubOf(vp.token0) === 'WETH' ? vp.token0
    : hubOf(vp.token1) === 'WETH' ? vp.token1 : null
  const [payEth, setPayEth] = useState(true)
  const ethSpendable = balances && balances.eth > GAS_DUST ? balances.eth - GAS_DUST : 0n
  const payEthOn = !!wethTok && payEth && ethSpendable > 0n
  const plusEth = (tok: { symbol: string }) => (tok === wethTok && payEthOn ? ethSpendable : 0n)
  const wethAmt = wethTok === vp.token0 ? a0 : a1
  const wethBal = (wethTok === vp.token0 ? balances?.t0 : balances?.t1) ?? 0n
  const wethGap = payEthOn && wethAmt > wethBal ? wethAmt - wethBal : 0n
  // an amount above what the wallet can pay (its token, plus its ETH on the WETH side when paying
  // with ETH): said here and the button held, or the approvals go out and the add then fails with
  // a chain error (Checker's nit on 53598dd)
  // a balance the page could not read is unknown, not zero: no verdict on that side (Checker on 5eb7422)
  const over = !balances ? null
    : !balances.unread0 && a0 > balances.t0 + plusEth(vp.token0) ? { tok: vp.token0, by: a0 - balances.t0 - plusEth(vp.token0) }
    : !balances.unread1 && a1 > balances.t1 + plusEth(vp.token1) ? { tok: vp.token1, by: a1 - balances.t1 - plusEth(vp.token1) }
    : null
  // unticked, with ETH that would cover it: the line says so
  const overWrappable = !!over && over.tok === wethTok && !payEth && ethSpendable >= over.by

  /** Typing one side fills the other at the band's ratio, with a touch over so
   *  rounding cannot leave it a hair short — the surplus comes straight back.
   *  Clamped to what the wallet actually holds: a short counterpart still adds,
   *  it just adds less, and says so. */
  const enter = (side: 0 | 1) => (raw: string) => {
    ;(side === 0 ? setV0 : setV1)(raw)
    setClamped('')
    if (sqrtP === undefined || !need || !(need.amount0 > 0) || !(need.amount1 > 0)) return
    const [mineTok, otherTok] = side === 0 ? [vp.token0, vp.token1] : [vp.token1, vp.token0]
    const held = side === 0 ? balances?.t1 : balances?.t0
    const bal = held === undefined ? undefined : held + plusEth(otherTok)
    // No autofill until balances are known. Near a band edge the honest ask for
    // the vanishing side is genuinely enormous, and the clamp below is what
    // keeps it sane — without it that number reaches the field and the
    // approvals loop would put a matching allowance on-chain.
    if (bal === undefined) return
    let mine: bigint
    try { mine = parseUnits(raw || '0', mineTok.decimals) } catch { return }
    if (mine <= 0n) return

    const ratio = (n: { amount0: number; amount1: number }) =>
      side === 0 ? (Number(mine) * n.amount1) / n.amount0 : (Number(mine) * n.amount0) / n.amount1
    const fair = ratio(need)
    let exact = fair * 1.02

    // Raising the price raises what token1 costs and lowers token0's, so one
    // nudge — away from the boundary that would zero the side being solved for
    // — makes both halves of the ratio pessimistic at once.
    const sk = Math.pow(1.0001, (side === 0 ? DRIFT_TICKS : -DRIFT_TICKS) / 2)
    const [lo, hi] = [Math.pow(1.0001, p.tickLower / 2), Math.pow(1.0001, p.tickUpper / 2)]
    const drifted = ratio(needPerLiquidity(
      Math.min(Math.max(sqrtP * sk, lo * (1 + 1e-9)), hi * (1 - 1e-9)), p.tickLower, p.tickUpper))

    // Bound the headroom by what it is WORTH, not by a ratio. Near a band edge
    // the drift-sensitive side needs several times the fair amount, but that is
    // pennies; in the middle of the band the same multiple would be most of the
    // deposit again, and "max" would clamp itself short against the balance for
    // nothing. Capping the extra at a quarter of what is being deposited is
    // generous exactly where the protection is cheap. It also bounds the
    // pathological case: on a band narrower than 2 * DRIFT_TICKS the nudge hits
    // the clamp above and the raw ratio explodes, which unbounded would fill in
    // the wallet's entire balance — or, before balances load, approve it.
    const px = sqrtP * sqrtP                                   // token1 per token0
    const mineVal = side === 0 ? Number(mine) * px : Number(mine)
    const perOther = side === 0 ? 1 : px                       // token1 per raw counterpart unit
    if (Number.isFinite(drifted)) exact = Math.max(exact, Math.min(drifted, fair + (0.25 * mineVal) / perOther))
    if (!Number.isFinite(exact) || exact <= 0) return
    let want = BigInt(Math.ceil(exact))
    if (bal !== undefined && want > bal) { want = bal; setClamped(otherTok.symbol) }
    ;(side === 0 ? setV1 : setV0)(formatUnits(want, otherTok.decimals))
  }

  const submit = () => run(`Adding to #${p.id}`, async () => {
    await sameEntryFee(fees, rereadFees)
    // Re-price against the live pool. The verdict above rests on a snapshot up
    // to 20s old, and a band boundary crossed in that window puts the original
    // unreadable revert straight back.
    const slot0 = await client.readContract({
      address: vp.pool, abi: slotAbi(vp), functionName: 'slot0',
    }) as unknown as [bigint, number]
    const now = needPerLiquidity(Number(slot0[0]) / 2 ** 96, p.tickLower, p.tickUpper)
    const lacks = shortSide(now, a0, a1, vp)
    if (lacks) throw new Error(
      `The price moved — this band now needs more ${lacks} than you entered. Close and reopen Add funds to re-price.`)

    // wrap what the WETH side needs beyond the wallet's WETH, from the LIVE balances: a retry
    // after a failed add must not wrap a second time on stale numbers
    if (payEthOn && wethTok && wethAmt > 0n) {
      const live = await client.readContract({ address: wethTok.addr, abi: ERC20_ABI, functionName: 'balanceOf', args: [account] }) as bigint
      if (wethAmt > live) {
        const gap = wethAmt - live
        const eth = await client.getBalance({ address: account })
        if (eth < gap + GAS_DUST) throw new Error(`${fmt(gap, 18, 6)} WETH short and not enough ETH to wrap it — lower the amount.`)
        await sendTx({ address: wethTok.addr, abi: ERC20_ABI, functionName: 'deposit', value: gap }, { from: account })
      }
    }

    const deadline = BigInt(Math.floor(Date.now() / 1000) + 1200)
    const target = VAULT2_TARGET
    for (const [amt, tok] of [[a0, vp.token0], [a1, vp.token1]] as const) {
      if (amt <= 0n) continue
      const allowance = await client.readContract({
        address: tok.addr, abi: ERC20_ABI, functionName: 'allowance', args: [account, target.address],
      }) as bigint
      if (allowance < amt) {
        await sendTx({ address: tok.addr, abi: ERC20_ABI, functionName: 'approve', args: [target.address, amt] }, { from: account })
      }
    }
    await refuseIfPriceOff(vp, addGapPct, 'adding the funds')
    try {
      await sendTx({
        ...target, functionName: 'increaseLiquidity',
        args: [p.id, a0, a1, deadline],
      }, { from: account })
    } catch (e) {
      // Backstop for anything the checks above still let through: a bare revert
      // on this path carries no reason string, and "the contract reverted" is
      // not something a depositor can act on.
      // Only an EMPTY revert gets rewritten. viem ends that one message with
      // "reverted." and nothing else; a named or undecodable custom error reads
      // "reverted with the following reason/signature:". Matching loosely would
      // rewrite PoolInactive and TWAPDivergence — a delisted pool and a pool
      // being manipulated — into "try again in a moment", which is the opposite
      // of what either deserves.
      const said = depositRefusal(e, 'Close and reopen Add funds to re-price, then try again.')
      if (said) throw new Error(said)
      throw e
    }
    noteTopUp(p)
    setV0(''); setV1(''); setClamped(''); onDone()
  })

  const row = (tok: { symbol: string; decimals: number }, val: string,
               set: (s: string) => void, bal: bigint | undefined) => {
    // the WETH side, paying with ETH: the wallet's ETH counts, and Max takes both
    const eth = plusEth(tok)
    const total = bal !== undefined ? bal + eth : undefined
    return (
    <label>
      <span>{tok.symbol}</span>
      {/* frozen while a submit is in flight: the amounts being signed are the
          ones from click time, so the fields must not drift away from them */}
      <input placeholder="0.0" value={val} inputMode="decimal" disabled={!!busy}
        onChange={(e) => set(num(e.target.value))} />
      <span className="balrow dim">
        Balance {bal !== undefined ? fmt(bal, tok.decimals, showDecs(tok.decimals)) : '…'}
        {eth > 0n && bal !== undefined && <> + {fmt(eth, 18, 4)} ETH</>}
        {total !== undefined && total > 0n && (
          <button className="linkbtn" disabled={!!busy}
            onClick={() => set(formatUnits(total, tok.decimals))}>Max</button>
        )}
      </span>
    </label>
    )
  }

  return (
    <div className="deprow opts editor">
      {row(vp.token0, v0, enter(0), balances?.t0)}
      {row(vp.token1, v1, enter(1), balances?.t1)}
      <button className="act" disabled={bad || !!over || !!busy || readsShort} onClick={submit}>Add</button>
      <span className="dim depnote">
        {readsShort ? READ_SHORT
          : !need ? 'Reading the pool price…'
          : priceBlocked ? (priceCheck === null ? 'Checking this pool\u2019s price against the market…'
            // wording for observed pools, approved by the owner 2026-12-07
            : priceCheck.state === 'noprice' ? `${observedNoPrice(priceCheck.why)}, so adds are off here. Withdrawing is not affected.`
            : priceCheck.state === 'ok' && priceCheck.observed ? `This pool\u2019s price is ${Math.abs(priceCheck.gapPct).toFixed(1)}% away from its own price over the last 15 minutes, so adds are off while the gap is ${fmtGapLimit(gapLimitPct(priceCheck, addGapPct))}% or more. Withdrawing is not affected.`
            : priceCheck.state === 'ok' ? `This pool\u2019s price is ${Math.abs(priceCheck.gapPct) >= 1000 ? 'more than 1,000' : Math.abs(priceCheck.gapPct).toFixed(Math.abs(priceCheck.gapPct) < 10 ? 1 : 0)}% away from the market price of these tokens in the pools IBEX lists, so adds are off while the gap is ${fmtGapLimit(gapLimitPct(priceCheck, addGapPct))}% or more. Withdrawing is not affected.`
            : priceCheck.state === 'held' ? (priceCheck.bound ? 'This pool\u2019s price is too far from the price of these tokens in the pools IBEX lists, so the vault takes no adds here just now.'
              : 'The vault cannot price this pool\u2019s tokens against the pools IBEX lists just now, so it takes no adds here.') + ' It is checked again every half minute. Withdrawing is not affected.'
            : priceCheck.state === 'none' ? 'IBEX has no pool deep enough to compare this pool\u2019s price with just now, so adds are off here. It is checked again every half minute. Withdrawing is not affected.'
            : 'This pool\u2019s price could not be checked against the market just now, so adds are off. It is tried again every half minute.')
          : over ? `${fmt(over.by, over.tok.decimals, 6)} ${over.tok.symbol} more than your wallet holds — ${overWrappable ? 'tick Pay with ETH to wrap it from your ETH, or lower the amount' : 'lower the amount'}`
          : short ? `Add some ${short} too — at this price the band cannot mint without it`
          : clamped ? `Your ${clamped} balance caps this — the rest of the other side comes back`
          : 'Keeps the same band — whatever it cannot use comes straight back'}
        {fees && (!fees.known
          ? <> · the vault&apos;s fees could not be read right now: an add may carry a fee</>
          : charged(fees, 'entryBps') > 0 && <> · entry fee: {bpsPct(fees.entryBps)}% of what this add takes from your wallet</>)}
      </span>
      {wethTok && balances && balances.eth > GAS_DUST && (
        <div className="zapnote">
          <label className="check">
            <input type="checkbox" checked={payEth} disabled={!!busy} onChange={(e) => setPayEth(e.target.checked)} />
            Pay with ETH
          </label>
          <span className="dim">
            {wethGap > 0n
              ? <>Wraps {fmt(wethGap, 18, 6)} ETH → WETH first, so the add has what it needs. One extra signature.</>
              : payEthOn
              ? <>Your ETH counts toward the WETH side; whatever the add needs beyond your WETH is wrapped first.</>
              : <>The WETH side comes from your WETH balance only.</>}
          </span>
        </div>
      )}
    </div>
  )
}

/** Lifetime PnL vs simply holding the deposited tokens, at today's prices.
 *  The baseline comes from the deposit transaction's own transfers, traced
 *  back through the rebalance lineage — no server, pure event reads. */
// the cumulative counters accrue gross; the net share is read from each vault's own
// performanceFeeBps (gate 2 2026-09-17: a hardcoded 0.96 would have gone silently wrong
// after a queued fee change on either vault). No constant stands in for it: until the vault
// answers, the figures built on it are not shown, and a failed refresh keeps the last answer
// (Checker, 2026-11-25: a fallback of 0.96 understated them once the fee is 0, 1.0 overstated
// them while it is 4%, and either way the page said "net" without the chain's word).
async function fetchNetOf(): Promise<number | null> {
  try { return 1 - Number(await client.readContract({ address: VAULT2, abi: VAULT_ABI, functionName: 'performanceFeeBps' })) / 10_000 }
  catch { return null }
}

/** The deposit trace (lineage → original amounts) and the deposit valued at
 *  its own block, fetched once per position and shared by the card's real-PnL
 *  chip and the PnL panel. Pure event reads, so a result never goes stale
 *  within a session; a failed trace is remembered as null, not retried. */
interface DepositTrace { base: PnlBase | null; real: RealPnlInputs | null; /** a top-up made here is not in the history yet */ topUp?: boolean }
// keeper gas keeps accruing on a live position, so a trace is reused for ten
// minutes, not the whole session; a rebalance changes the tokenId and so the key
/** manualSnuggle's two refusals in plain words (2026-09-06). The vault only
 *  moves a band the price has left, and only to a band that differs from the
 *  current one after snapping to the pool's tick spacing — so on a coarse pool
 *  the price must clear a whole grid step before either the keeper or this
 *  button can act. Anything else passes through as viem's own text. */
/** The vault reverts a depositor can act on, in plain words; null when the
 *  error is something else (callers rethrow it). `reprice` is the caller's own
 *  hint for the empty-revert case. The name comes from the decoded cause
 *  (2026-09-06): shortMessage never carries it. */
function depositRefusal(e: unknown, reprice: string): string | null {
  const name = revertName(e)
  if (name === 'PoolInactive') return (
    'This pool has been delisted, so adds are switched off. Your position and '
    + 'withdrawals are unaffected.')
  if (name === 'TWAPDivergence') return (
    'The pool price has moved sharply away from its recent average. Adds are held '
    + 'until it settles — try again in a few minutes.')
  // a Uniswap V4 pool's facade: it gives the vault no average price while the pool is away from
  // the curated price of its tokens, or while that price cannot be read
  if (name === 'PriceOutOfBounds') return (
    'This pool\'s price is too far from the price of these tokens in the pools IBEX lists, so the '
    + 'vault takes no money here just now. Try again when the prices have come together; nothing was deposited.')
  if (name === 'PoolNotCurated' || name === 'NotPriced' || name === 'ChainTooLong') return (
    'The vault cannot price this pool\'s tokens against the pools IBEX lists just now, so it takes '
    + 'no money here. Nothing was deposited.')
  // an observed pool (the third V4 adapter). wording approved by the owner 2026-12-07
  if (name === 'NoPrice') return 'This pool has no 15-minute price just now, so the vault takes no money here. Nothing was deposited.'
  if (name === 'BelowMinimum') return 'On this pool every deposit or add must be worth at least 25 dollars. Nothing was deposited.'
  if (name === 'PositionCapExceeded') return 'On this pool a position may be worth at most 500 dollars. Lower the amount; nothing was deposited.'
  if (name === 'PoolCapExceeded') return 'This would take the pool past the 5,000 dollars the vault may hold in it. Lower the amount; nothing was deposited.'
  if (name === 'TooManyRanges') return 'This pool holds the 200 positions the vault may keep in it. Nothing was deposited.'
  if (name === 'GlobalCapExceeded') return 'This would take the vault past the 25,000 dollars it may hold in pools of this kind. Lower the amount; nothing was deposited.'
  // the NEW-position path reverts this, not PoolInactive, on a delisted pool
  if (name === 'PoolNotApproved') return (
    'This pool is not open for new positions on the vault. If it was listed, it has '
    + 'been delisted; existing positions and withdrawals are unaffected.')
  // reachable right after the zap's own swap on a thin pool: the vault mints
  // two-sided only while spot sits close to the 5-minute average
  if (name === 'TWAPSpotDivergence') return (
    'The pool price is too far from its 5-minute average for a two-sided deposit '
    + 'right now — the swap just moved it. Wait a few minutes and try again; nothing '
    + 'was deposited.')
  // the pool's observation ring is too short for the vault's 5-minute price
  // check — a pool-setup gap, fixed by raising the ring (2026-09-07: seven
  // listed pools had it, and it read as "reverted with signature 0x28658908")
  if (name === 'TWAPObservationFailed') return (
    'This pool cannot give the vault a 5-minute average price yet, so deposits are '
    + 'refused for safety. This is a pool setting, not your wallet — it is being '
    + 'raised; try again in a few minutes.')
  // Only an EMPTY revert gets rewritten. viem's shortMessage is the bare
  // 'The contract function "x" reverted.' for a DECODED error too (the name
  // lives in the cause), so the suffix test alone matched DeadlineExpired and
  // every other named error the ABI now carries — and sent the user to
  // re-price for a stale deadline (gate-2 review 2026-09-07). No name = empty.
  const m = (e as { shortMessage?: string })?.shortMessage ?? ''
  if (!name && m.endsWith('reverted.')) return `The pool moved and this band cannot mint from these amounts. ${reprice}`
  return null
}

function rebalanceRefusal(e: unknown): string {
  const name = revertName(e)
  if (name === 'PositionInRange') return 'In range — nothing to rebalance. The band only moves once the price has left it (and, for a shape, once the live price agrees with its 5-minute average).'
  if (name === 'RebalanceWouldNotChangeRange' || name === 'RangeUnchanged') return 'Nothing was sent: a rebalance would place the same band again. The position holds one token only and its band already sits against the price, so it can only follow the price one spacing step at a time, and the keeper does that on its own. To re-centre around the current price now, use Edit band, then Save and apply now.'
  if (name === 'NotRebalanceable') return 'A limit order is never re-centred: it fills, expires, or you cancel it.'
  if (name === 'TWAPSpotDivergence') return 'The price is moving too fast against its five-minute average for a safe re-cut right now. Try again in a minute or two; nothing was changed.'
  return errText(e)
}

/** what LibStopPrice and the price reference answer when a token has no curated price */
const NO_STOP_PRICE = ['NotPriced', 'PoolNotCurated', 'ChainTooLong', 'ReferenceUnread'] as const
/** The prices a stop waits for, as the page says them: the pool's own two, or on a Uniswap V4 pool its price and the
 *  curated one (the vault reads four there: docs/design_v4_stop.md, section 3) */
const stopPrices = (vp: VaultPool) => (vp.venue === 'v4'
  ? 'this pool\u2019s price, the market price and the market price\u2019s 5-minute average' : 'the live price and its 5-minute average')

/** Under a panic sell or a stop on a Uniswap V4 pool: what its hook may do to the sale, and a warning when the sale could
 *  not go through today within the allowance (docs/design_v4_stop.md, section 3, "Two markets, one floor"). `own`: the
 *  position as it stands in the pool; without it `held` is what the form would put in. Nothing here stops a signature. */
function StopRoom({ vp, sell0, bps, from, held, own }: { vp: VaultPool; sell0: boolean; bps: number; from: `0x${string}` | null
  held?: { amount0: number; amount1: number }; own?: { lower: number; upper: number; liq: number } }) {
  const [cost, setCost] = useState<number | 'noprice' | 'unread' | null>(null)
  const h0 = held?.amount0 ?? 0, h1 = held?.amount1 ?? 0, lo = own?.lower, hi = own?.upper, liq = own?.liq
  useEffect(() => {
    let live = true
    setCost(null)
    const at = lo !== undefined && hi !== undefined && liq !== undefined ? { lower: lo, upper: hi, liq } : undefined
    const read = () => stopSaleCost(vp, sell0, (sp) => {
      if (!at) return { amount0: h0, amount1: h1 }
      const n = needPerLiquidity(sp, at.lower, at.upper)
      return { amount0: n.amount0 * at.liq, amount1: n.amount1 * at.liq }
    }, from ?? zeroAddress, at).catch(() => 'unread' as const).then((c) => { if (live) setCost(c) })
    const first = setTimeout(read, 500)      // a typed amount settles first
    const again = setInterval(read, 30_000)
    return () => { live = false; clearTimeout(first); clearInterval(again) }
  }, [vp, sell0, h0, h1, lo, hi, liq, from])
  return (
    <>
      {vp.hook && <p className="dim">This pool has a hook. It can refuse this sale, and then the sale waits, or take part of it, within the allowance.</p>}
      {cost === 'noprice' ? <p className="warn">The market price of these tokens cannot be read just now. Until it can, no stop can be set here, and one that is set waits.</p>
        : cost === 'unread' ? <p className="dim">Whether this pool could take the sale today could not be read.</p>
        : cost === Infinity ? <p className="warn">This pool could not take the whole sale today: the sale would wait until it can.</p>
        : cost !== null && cost > bps ? <p className="warn">Today the sale would cost about {(cost / 100).toFixed(1)}%: the pool&apos;s fee, its distance from the market price and the size of the sale. That is more than the {bps / 100}% allowed, so it would wait.</p>
        : null}
    </>
  )
}

/** depositShape's own refusals in plain words; null for anything else. */
function shapeRefusal(e: unknown): string | null {
  const name = revertName(e)
  if (name === 'WrongSideAmounts') return 'A curve and a bid-ask take both tokens; a limit order takes one — the token the order sells, or the one it buys with.'
  if (name === 'ShapeTooWide') return 'The widest shell is wider than the vault allows — narrow the core or use fewer shells.'
  if (name === 'BadRangeCount') return 'A curve has one to four shells.'
  if (name === 'BadWidth') return 'The width must be at least one tick spacing.'
  if (name === 'BadExpiry') return 'The expiry is already in the past — set it further out, or leave it blank.'
  if (name === 'CloseOnFillOnlyForLimit') return 'Settle-on-fill and expiry apply to limit orders only.'
  if (name === 'RangeAtBoundary') return 'This shape would reach past the pool\'s price limits — narrow it.'
  if (name === 'TWAPSpotDivergence') return 'The live price sits too far from its 5-minute average for this shape to be placed safely right now (a curve\'s core must hold both). Try again in a few minutes; nothing was deposited.'
  if (name === 'NotAShape') return 'Pick a curve, a bid-ask or a limit order — a plain band goes through the normal deposit.'
  // the limit-order stop (cut 2026-10-03)
  if (name === 'StopShapeUnsupported') return 'A stop goes on a limit order or a plain band, not on a curve or bid-ask.'
  if (name === 'StopInsideOrder') return 'The stop must sit outside the band — below a sell order or a plain band when the price falls, above a buy.'
  if (name === 'StopSlippageOutOfRange') return 'The stop\'s allowance is 0.1% to 10% under the fair price.'
  if (name === 'StopNotConfigured') return 'Stops are not available on this pool\'s venue yet.'
  // a Uniswap V4 pool: the vault judges a stop by the curated pools' price, and has none for these tokens now
  if ((NO_STOP_PRICE as readonly string[]).includes(name)) return 'The vault cannot read the market price of these tokens just now, so no stop can be set here. Try again later.'
  if (name === 'StopAlreadyPast') return 'The price is already past that stop — it would sell at once. Set it further away, or sell now from your wallet.'
  return null
}

/** The name of a custom error viem decoded from the ABI. It lives in the
 *  cause (and the long message), NOT in shortMessage, which for a decoded
 *  error is only 'The contract function "x" reverted.' (verified 2026-09-06). */
function revertName(e: unknown): string {
  const c = (e as { cause?: { data?: { errorName?: string } } })?.cause
  return c?.data?.errorName
    ?? ((e as { message?: string })?.message?.match(/Error: ([A-Za-z0-9_]+)\(/)?.[1] ?? '')
}

const TRACE_TTL_MS = 10 * 60_000
const traceCache = new Map<string, { at: number; t: Promise<DepositTrace> }>()
// An add-funds reaches the served history a few minutes after it lands (the box publishes its
// index every minute or two, the relay keeps a copy a minute). Until then a trace would miss
// it and show the top-up as profit, so after one made HERE the PnL shows no figure for this long.
const TOPUP_HOLD_MS = 4 * 60_000
const topUpSubs = new Set<() => void>()
const traceKey = (p: VaultPosition) => `${p.owner.toLowerCase()}:${pk(p)}`
// kept in sessionStorage so a reload inside the hold does not bring the stale figure back
const holdUntil = (key: string): number => {
  try { return Number(sessionStorage.getItem(savedKey(`ibex.topup:${key}`))) || 0 } catch { return 0 }
}
function noteTopUp(p: VaultPosition) {
  try { sessionStorage.setItem(savedKey(`ibex.topup:${traceKey(p)}`), String(Date.now() + TOPUP_HOLD_MS)) } catch { /* no storage: the hold is skipped */ }
  traceCache.delete(traceKey(p))
  topUpSubs.forEach((f) => f())
}
function loadTrace(p: VaultPosition, vp: VaultPool): Promise<DepositTrace> {
  const key = traceKey(p)
  if (holdUntil(key) > Date.now()) return Promise.resolve({ base: null, real: null, topUp: true })
  const hit = traceCache.get(key)
  if (hit && Date.now() - hit.at < TRACE_TTL_MS) return hit.t
  const t = fetchDepositBase(p.id, p.owner, p.poolId)
    .then(async (base) => ({ base, real: base ? await fetchRealPnlInputs(base, vp, p.owner).catch(() => null) : null }))
    .catch(() => ({ base: null, real: null }))
  traceCache.set(key, { at: Date.now(), t })
  // a deposit made a minute ago is not in the box's index yet (it publishes
  // every minute): an empty trace is kept for one minute, not ten
  t.then((r) => { if (!r.base) traceCache.set(key, { at: Date.now() - TRACE_TTL_MS + 60_000, t }) })
  return t
}
function useDepositTrace(p: VaultPosition, vp: VaultPool): DepositTrace | 'loading' {
  const [t, setT] = useState<DepositTrace | 'loading'>('loading')
  // re-traced when a top-up is made here, and again when its hold ends
  const [again, setAgain] = useState(0)
  useEffect(() => {
    const f = () => setAgain((n) => n + 1)
    topUpSubs.add(f)
    return () => { topUpSubs.delete(f) }
  }, [])
  useEffect(() => {
    let dead = false
    let timer: ReturnType<typeof setTimeout> | undefined
    setT('loading')
    loadTrace(p, vp).then((r) => {
      if (dead) return
      setT(r)
      if (r.topUp) timer = setTimeout(() => setAgain((n) => n + 1), Math.max(1000, holdUntil(traceKey(p)) - Date.now() + 500))
    })
    return () => { dead = true; if (timer) clearTimeout(timer) }
  }, [p.tokenId, p.owner, vp, again])
  return t
}

/** The box's row (My positions) still describes this position: same deposits, ranges, counters and keeper gas
 *  as the site's own trace reads now (docs/design_my_positions.md 5b) */
function figCurrent(fig: OpenFigures | undefined, p: VaultPosition, t: DepositTrace): fig is OpenFigures & { usd: NonNullable<OpenFigures['usd']> } {
  return !!fig?.usd && !!t.base && !!t.real && !isStale(fig, {
    parts: t.base.parts.length, gasWei: t.real.gasWei,
    tokenIds: p.ranges ? p.ranges.map((r) => r.tokenId) : [p.tokenId],
    rewards: p.cumulativeRewards, fees0: p.cumulativeFees0, fees1: p.cumulativeFees1, rebalances: p.rebalances,
  })
}

/** One line on the card: real PnL in dollars including the UP earned, so the
 *  number that matters is visible without opening the panel. */
function RealPnlChip({ p, vp, now, usd1, rewardsUsdg, ethUsd, pendingUsd, fig, carry }: {
  p: VaultPosition; vp: VaultPool
  /** position value in token1 units at the current tick */
  now: number; usd1: number | null; rewardsUsdg: number; ethUsd: number | null
  /** the UP still pending, in dollars net of the vault's cut; null while unread */
  pendingUsd: number | null
  /** the box's row for this position (My positions), when the file has one */
  fig: OpenFigures | undefined
  /** the dashboard's link handler: a watched address goes along to My positions */
  carry: (e: React.MouseEvent) => void
}) {
  const t = useDepositTrace(p, vp)
  if (t === 'loading') return <span className="rpnl dim"> · real PnL …</span>
  if (!t.real || usd1 == null) return null
  // the My positions figure when the box's row is current: one answer for the same position on both pages
  // (owner, 2026-12-09). Otherwise the dashboard's own estimate below, as before.
  if (pendingUsd != null && figCurrent(fig, p, t)) {
    const u = fig.usd
    const res = openResult(now * usd1, pendingUsd, u)
    return (
      <span className={`rpnl ${res >= 0 ? 'ok' : 'warn'}`}
        title={`Worth now ${fmtUsd(now * usd1)} + paid out ${fmtUsd(u.paidOut)} (${UP_TOKEN === null ? 'principal, rebalance returns and fees' : 'principal, rebalance returns, fees and UP claimed'}, each in the dollars of its day)${UP_TOKEN === null ? '' : ` + UP pending ${fmtUsd(pendingUsd)}`} − put in ${fmtUsd(u.deposited)} − keeper gas ${fmtUsd(u.gas)}${u.reads > 0 ? ` − price reads ${fmtUsd(u.reads)}` : ''}. The same figure as My positions.`}>
        <span className="dim"> · </span><a href={route('/positions')} onClick={carry}>real PnL</a> {signedUsd(res)}{pctOf(res, u.deposited)}
      </span>
    )
  }
  const gasUsd = ethUsd != null ? Number(formatUnits(t.real.gasWei, 18)) * ethUsd : 0
  const pnl = now * usd1 + rewardsUsdg - t.real.depositUsd - gasUsd
  const pct = t.real.depositUsd > 0 ? (pnl / t.real.depositUsd) * 100 : 0
  return (
    <span className={`rpnl ${pnl >= 0 ? 'ok' : 'warn'}`}
      title={`Position ${fmtUsd(now * usd1)}${UP_TOKEN === null ? '' : ` + UP earned ${fmtUsd(rewardsUsdg)}`} − keeper gas ${fmtUsd(gasUsd)}, against the ${fmtUsd(t.real.depositUsd)} deposited, each deposit valued on the day it was made. Open PnL for the breakdown.`}>
      <span className="dim"> · </span>real PnL {pnl >= 0 ? '+' : '-'}{fmtUsd(Math.abs(pnl))} ({pct >= 0 ? '+' : ''}{pct.toFixed(1)}%)
      {rewardsUsdg > 0 && <span className="dim"> incl. {fmtUsd(rewardsUsdg)} UP</span>}
    </span>
  )
}

function PnlPanel({ p, vp, tick, upPrice, usd1, ethUsd, net, exitBps, fig, carry }: {
  p: VaultPosition; vp: VaultPool; tick: number; upPrice: number | null
  /** the box's row for this position (My positions): its Real PnL line uses it when current */
  fig: OpenFigures | undefined
  /** the dashboard's link handler: a watched address goes along to My positions */
  carry: (e: React.MouseEvent) => void
  /** 1 − this vault's performance fee */
  net: number
  /** dollars per token1 (see quoteUsd), null when unpriced — the panel then stays in token1 */
  usd1: number | null
  /** dollars per ETH, prices the keeper gas in the real-PnL line */
  ethUsd: number | null
  /** the exit fee this owner would pay on closing, bps; 0 when none (exempt, not charged, not read) */
  exitBps: number
}) {
  const trace = useDepositTrace(p, vp)
  const pending = p.pendingUp   // read with the position on every refresh cycle
  // how far the served history runs: the relay keeps its last good index for a
  // day, so a behind index must be said, not summed as if complete (sixth pass 2026-09-17)
  const [histAge, setHistAge] = useState<number | null>(null)
  useEffect(() => {
    let on = true
    fetchIndexStatus().then((st) => {
      const g = st?.v2?.generated
      if (on) setHistAge(typeof g === 'number' ? Math.max(0, Math.floor(Date.now() / 1000 - g)) : null)
    })
    return () => { on = false }
  }, [])

  if (trace === 'loading') return <div className="pnl dim">Tracing the deposit history…</div>
  const base = trace.base, real = trace.real
  if (trace.topUp) return <div className="pnl dim">A top-up was just made: the PnL returns once it is in the history, in a few minutes.</div>
  if (!base) return <div className="pnl dim">Couldn't trace this position's deposit.</div>
  const amt = positionHoldings(p, tick)
  if (!amt) return <div className="pnl dim">Holdings read failed — retrying…</div>

  const price = tickToPrice(tick, vp.token0.decimals, vp.token1.decimals)
  const d0 = 10 ** vp.token0.decimals, d1 = 10 ** vp.token1.decimals
  const held = (Number(base.amount0) / d0) * price + Number(base.amount1) / d1
  const now = (amt.amount0 / d0) * price + amt.amount1 / d1
  // UP emissions are income the position earned, not something that was held,
  // so they stay OUT of the holding comparison on every pool (user decision
  // 2026-09-05; before that USDG-quoted pools folded them in) and are shown as
  // their own line in USDG. That also keeps the 2026-09-01 audit rule: a USDG
  // value is never pasted into a WETH- or UP-denominated sum.
  // claimed (cumulativeRewards) plus what's still accruing unclaimed in the
  // gauge — without the pending part a staked position reads 0 UP until the
  // final withdraw claims everything at once
  const rewardsUsdg = upPrice ? Number(formatUnits(p.cumulativeRewards + pending, 18)) * upPrice * net : 0
  // fees are NOT added to the total: compounded fees already live inside the
  // position's liquidity, and the compounded-vs-paid-out split is unknowable
  // once auto-compound has been toggled — shown as an info line instead
  const feesInfo = (Number(p.cumulativeFees0) / d0) * price + Number(p.cumulativeFees1) / d1
  const diff = now - held
  const pct = held > 0 ? (diff / held) * 100 : 0
  const s1 = vp.token1.symbol
  const f1 = (v: number) => fmtN(v, vp.token1.decimals)
  // the same figures in dollars: the token1 amounts times dollars-per-token1,
  // so each dollar figure says exactly what the token1 figure beside it says
  // (skipped on a USDG-quoted pool, where the token1 figures already are dollars)
  const dollars = hubOf(vp.token1) === 'USD' ? null : usd1
  const heldUsd = dollars != null ? held * dollars : null
  const nowUsd = dollars != null ? now * dollars : null
  const diffUsd = heldUsd != null && nowUsd != null ? nowUsd - heldUsd : null
  const signed = (v: number) => `${v >= 0 ? '+' : '-'}${fmtUsd(Math.abs(v))}`
  const usd = (v: number | null) => v != null ? <span className="dim"> ≈ {fmtUsd(v)}</span> : null
  // the My positions figure when the box's row is current: one Real PnL for the position everywhere
  // (owner, 2026-12-09); the notes below then say what that figure counts
  const pendingUsd = pending === 0n ? 0 : upPrice ? Number(formatUnits(pending, 18)) * upPrice * net : null
  const boxFig = usd1 != null && pendingUsd != null && figCurrent(fig, p, trace) ? fig : null
  const feesNote = boxFig ? " aren't counted in the holding comparison above; the Real PnL counts them in paid out." : " aren't counted here."
  return (
    <div className="pnl">
      <div>
        <span className="dim">Deposited</span> {fmtN(Number(base.amount0) / d0, vp.token0.decimals)} {vp.token0.symbol} + {f1(Number(base.amount1) / d1)} {s1}
        {base.parts.length > 1 && <span className="dim"> (the opening deposit and {base.parts.length - 1} top-up{base.parts.length > 2 ? 's' : ''})</span>}
        <span className="dim"> · worth {f1(held)} {s1} if simply held</span>{usd(heldUsd)}
      </div>
      <div>
        <span className="dim">Position now</span> {f1(now)} {s1}{usd(nowUsd)}
      </div>
      <div className={diff >= 0 ? 'ok' : 'warn'}>
        {diff >= 0 ? '+' : ''}{f1(diff)} {s1} ({pct >= 0 ? '+' : ''}{pct.toFixed(2)}%) vs holding, at today's prices
        {diffUsd != null && <span className="dim"> ≈ {signed(diffUsd)}</span>}
      </div>
      {rewardsUsdg > 0 && (
        <div className="dim">
          Earned on top: ≈ {fmtUsd(rewardsUsdg)} of UP emissions {net < 1 ? 'net of fee' : '(a performance fee charged on them in the past, if any, is not deducted)'} — income, not part of the holding comparison{boxFig && <> (the Real PnL counts UP claimed at each claim&apos;s own price, and UP pending at today&apos;s)</>}
        </div>
      )}
      {(() => {
        // real PnL in dollars: today's position + UP earned − keeper gas, against
        // what the deposit was worth on the day it was made (not at today's prices)
        // the My positions figure (boxFig above); the line below it otherwise, as before
        if (boxFig && usd1 != null && pendingUsd != null) {
          const u = boxFig.usd, worth = now * usd1
          const res = openResult(worth, pendingUsd, u)
          return (
            <div className={`realpnl ${res >= 0 ? 'ok' : 'warn'}`}>
              <span className="dim">Real PnL</span> {signed(res)}{pctOf(res, u.deposited)}
              <span className="dim"> · put in {fmtUsd(u.deposited)} → worth now {fmtUsd(worth)} + paid out {fmtUsd(u.paidOut)} ({UP_TOKEN === null ? 'principal, rebalance returns and fees' : 'principal, rebalance returns, fees and UP claimed'}, each in the dollars of its day)
                {pendingUsd > 0 && <> + UP pending {fmtUsd(pendingUsd)}</>} − keeper gas {fmtUsd(u.gas)}{u.reads > 0 && <> − price reads {fmtUsd(u.reads)}</>}
                {' '}· the same figure as <a href={route('/positions')} onClick={carry}>My positions</a>
                {exitBps > 0 && <> · closing pays the {bpsPct(exitBps)}% exit fee on principal (none while the vault is paused or the pool is delisted), not deducted here</>}
              </span>
            </div>
          )
        }
        if (real === null || usd1 == null) return <div className="dim">Real PnL unavailable: the price on the deposit day could not be read{histAge !== null && histAge > 1800 ? `, or the history is ${Math.round(histAge / 60)} min behind` : ''}.</div>
        const gasUsd = ethUsd != null ? Number(formatUnits(real.gasWei, 18)) * ethUsd : null
        const value = now * usd1 + rewardsUsdg
        const pnl = value - real.depositUsd - (gasUsd ?? 0)
        const pnlPct = real.depositUsd > 0 ? (pnl / real.depositUsd) * 100 : 0
        const when = new Date(real.depositTs * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
        return (
          <div className={`realpnl ${pnl >= 0 ? 'ok' : 'warn'}`}>
            <span className="dim">Real PnL</span> {signed(pnl)} ({pnlPct >= 0 ? '+' : ''}{pnlPct.toFixed(2)}%)
            {histAge !== null && histAge > 1800 && <span className="warn"> · history {Math.round(histAge / 60)} min behind — the gas line can be low</span>}
            <span className="dim"> · {base.parts.length > 1 ? <>deposits worth {fmtUsd(real.depositUsd)}, each on its own day (the first on {when})</> : <>deposit worth {fmtUsd(real.depositUsd)} on {when}</>} → position {fmtUsd(now * usd1)}
              {rewardsUsdg > 0 && <> + UP {fmtUsd(rewardsUsdg)}</>}
              {gasUsd != null
                ? <> − keeper gas {fmtUsd(gasUsd)} <span title="every charge summed and priced at today's ETH price, not at the price on the day it was paid">(at today&apos;s ETH price)</span></>
                : <> (keeper gas {Number(formatUnits(real.gasWei, 18)).toFixed(5)} ETH, unpriced)</>}
              {exitBps > 0 && <> · closing pays the {bpsPct(exitBps)}% exit fee on principal (none while the vault is paused or the pool is delisted), not deducted here</>}
            </span>
          </div>
        )
      })()}
      {(() => {
        const ff = trace.real?.flowFees
        if (!ff) return null
        const legs = (a: bigint, b: bigint) => [a > 0n && `${fmt(a, vp.token0.decimals, 6)} ${vp.token0.symbol}`, b > 0n && `${fmt(b, vp.token1.decimals, 6)} ${vp.token1.symbol}`].filter(Boolean).join(' + ')
        const entry = legs(ff.entry0, ff.entry1), exit = legs(ff.exit0, ff.exit1)
        if (!entry && !exit) return null
        return (
          <div className="dim">
            IBEX fees paid by this position so far: {entry && <>entry {entry}</>}{entry && exit && ' · '}{exit && <>exit {exit}</>}
            {entry && <> — entry fees are part of the deposit figure above, so they are not subtracted again</>}
          </div>
        )
      })()}
      {feesInfo > 0 && (
        <div className="dim">
          Lifetime trading fees ≈ {f1(feesInfo)} {s1} — compounded into the position or paid out at claim, so not re-added above
        </div>
      )}
      {p.ranges
        ? <div className="dim">A shape's trading fees are paid to your wallet at every re-cut, never compounded: they{feesNote}</div>
        : !p.autoCompound && (
        <div className="dim">Auto-compound is off: fees paid straight to your wallet{feesNote}</div>
      )}
    </div>
  )
}

/** Dollars per one token1 of a pool, or null when neither side is a hub asset
 *  we can price (USDG = 1, WETH and UP from their live USDG pools). `price` is
 *  token1 per token0, so a hub on the token0 side prices token1 as hub / price.
 *  Null when a hub price read failed, or for the odd listed pair with no hub
 *  side at all (YARD/STONKBROKER) — either way no dollar figure is shown. */
function quoteUsd(vp: VaultPool, price: number, upPrice: number | null, ethUsd: number | null): number | null {
  // a hub by its ADDRESS: a token that merely calls itself USDG is not worth a dollar
  const hub = (t: { addr: string }) => { const h = hubOf(t); return h === 'USD' ? 1 : h === 'WETH' ? ethUsd : h === 'UP' ? upPrice : null }
  const q = hub(vp.token1)
  if (q != null) return q
  const b = hub(vp.token0)
  return b != null && price > 0 ? b / price : null
}
const fmtUsd = (v: number) => '$' + v.toLocaleString(undefined,
  { minimumFractionDigits: v < 100 ? 2 : 0, maximumFractionDigits: v < 100 ? 2 : 0 })

// sqrtP alongside the tick: the tick is a floor, so at tick === tickLower the
// price is almost always strictly INSIDE the band while a tick-based branch
// calls the band one-sided. AddFunds decides whether a mint is possible, and
// that decision has to be made on the price the pool actually holds.
interface PoolState { tick: number; sqrtP: number }

// ---------- My positions (#/positions): docs/design_my_positions.md ----------

/** One open position on the page, as the page can state it now */
type OpenState =
  | { kind: 'figure'; valueNow: number; upPending: number; fig: OpenFigures; usd: NonNullable<OpenFigures['usd']>; result: number }
  | { kind: 'counting'; valueNow: number | null; why: string }
  | { kind: 'nofig'; valueNow: number | null; why: string }

const signedUsd = (v: number) => `${v >= 0 ? '+' : '-'}${fmtUsd(Math.abs(v))}`
const pctOf = (v: number, of: number) => (of > 0 ? ` (${v >= 0 ? '+' : ''}${((v / of) * 100).toFixed(1)}%)` : '')
const dayLabel = (t: number | null) => (t ? new Date(t * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '?')

/** An open position's row: the box's sums for it (what went in, came out, gas, price reads) with the site's
 *  value now and pending UP; "counting…" whenever the box's row may not describe the position as it is now. */
/** What the chart draws for a replay: nothing unless the read is whole, in this pool, and its candles can reach it */
function replayForChart(read: ReplayRead | 'loading' | null, at: number, id: number | null | undefined, vp: VaultPool) {
  if (!read || read === 'loading' || !read.ok || id == null || read.poolId !== vp.poolId.toLowerCase()) return null
  if (!read.tf) return null
  return { key: `${id}`, bands: read.bands, at, tf: read.tf }
}

/** Under the replayed chart: the scrubber, Play, and what holds at the scrubber's time */
function ReplayBar({ id, vp, read, at, setAt }: {
  id: number; vp: VaultPool; read: ReplayRead | 'loading' | null; at: number; setAt: (t: number) => void
}) {
  const [playing, setPlaying] = useState(false)
  const ok = read && read !== 'loading' && read.ok ? read : null
  const start = ok ? ok.bands[0].from : 0, end = ok ? ok.bands[ok.bands.length - 1].to : 0
  useEffect(() => {
    if (!playing || !ok) return
    const step = Math.max(1, (end - start) / 200)   // about ten seconds from start to end
    let t = at <= start || at >= end ? start : at
    const h = setInterval(() => {
      t = Math.min(end, t + step)
      setAt(t)
      if (t >= end) setPlaying(false)
    }, 50)
    return () => clearInterval(h)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, ok, start, end])
  const close = <a href={route(`/app/${vp.poolId}`)}>close replay</a>
  if (read === 'loading' || read == null) return <div className="replaybar dim">Replay of #{id}: reading its history…</div>
  if (!read.ok) return <div className="replaybar"><span className="warn">Replay of #{id}: {read.why}.</span> {close}</div>
  if (read.poolId !== vp.poolId.toLowerCase()) return <div className="replaybar"><span className="warn">Position #{id} is not in this pool.</span> {close}</div>
  if (!read.tf) {
    return <div className="replaybar"><span className="warn">Replay of #{id}: it opened more than 180 days ago, further back than the chart's candles reach.</span> {close}</div>
  }
  const k = bandAt(read.bands, at), b = read.bands[k]
  const stamp = (t: number, year: boolean) => new Date(t * 1000).toLocaleString(undefined, { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}), hour: '2-digit', minute: '2-digit' })
  // what holds at the slider's time, and since when: the date in front is the slider's, not the re-cut's
  const holds = !b ? '' : b.manual == null ? `opened ${stamp(b.from, false)}`
    : `since ${stamp(b.from, false)}: ${b.manual ? "the owner's own re-cut" : "the keeper's re-cut"}`
  const kinds = new Set(read.bands.filter((x) => x.manual != null).map((x) => x.manual))
  const short = end - start < TF_STEP_S[read.tf]
  return (
    <div className="replaybar">
      <button className="linkbtn" onClick={() => setPlaying(!playing)}>{playing ? 'Pause' : 'Play'}</button>
      <input type="range" min={start} max={end} step={Math.max(1, Math.floor((end - start) / 1000))} value={at}
        onChange={(e) => { setPlaying(false); setAt(Number(e.target.value)) }} aria-label="replay time" />
      <span className="dim">
        Replay of #{id}{read.closed ? ' (closed)' : ''} · {stamp(at, true)} · band {k + 1} of {read.bands.length}, {holds}
        {kinds.size > 0 && <>{' · '}marks: {kinds.has(false) && <span style={{ color: '#3ddc84' }}>keeper</span>}{kinds.size > 1 && ', '}{kinds.has(true) && <span style={{ color: '#e0b341' }}>owner</span>}</>}
        {short && ' · it lived less than one candle on this chart'}
      </span>
      {' '}{close}
    </div>
  )
}

function OpenRow({ p, vp, st, upPrice, ethUsd, netOf, fig, report, carry }: {
  p: VaultPosition; vp: VaultPool; st: PoolState | undefined; upPrice: number | null; ethUsd: number | null
  netOf: number | null; fig: OpenFigures | undefined; report: (id: number, s: OpenState) => void
  carry: (e: React.MouseEvent) => void
}) {
  const trace = useDepositTrace(p, vp)
  const state: OpenState = useMemo(() => {
    if (!st) return { kind: 'counting', valueNow: null, why: 'reading the pool price' }
    const amt = positionHoldings(p, st.tick)
    const price = tickToPrice(st.tick, vp.token0.decimals, vp.token1.decimals)
    const usd1 = quoteUsd(vp, price, upPrice, ethUsd)
    // "no figure" only for a pool with no hub token at all; an unread hub price or liquidity is still counting (design 2)
    if (!hubOf(vp.token0) && !hubOf(vp.token1)) return { kind: 'nofig', valueNow: null, why: 'this pool has no dollar price' }
    if (!amt) return { kind: 'counting', valueNow: null, why: 'reading its liquidity' }
    if (usd1 == null) return { kind: 'counting', valueNow: null, why: 'reading the dollar price' }
    const valueNow = ((amt.amount0 / 10 ** vp.token0.decimals) * price + amt.amount1 / 10 ** vp.token1.decimals) * usd1
    if (netOf == null) return { kind: 'counting', valueNow, why: "reading the vault's fee" }
    if (p.pendingUp > 0n && !upPrice) return { kind: 'counting', valueNow, why: 'reading the UP price' }
    const upPending = p.pendingUp > 0n ? Number(formatUnits(p.pendingUp, 18)) * upPrice! * netOf : 0
    if (!fig) return { kind: 'counting', valueNow, why: 'not counted by IBEX yet' }
    if (!fig.usd) return { kind: 'nofig', valueNow, why: fig.why ? `no figure: ${fig.why}` : 'no figure' }
    if (trace === 'loading') return { kind: 'counting', valueNow, why: 'reading its history' }
    if (!trace.base || !trace.real) return { kind: 'counting', valueNow, why: 'its history could not be read yet' }
    const stale = isStale(fig, {
      parts: trace.base.parts.length, gasWei: trace.real.gasWei,
      tokenIds: p.ranges ? p.ranges.map((r) => r.tokenId) : [p.tokenId],
      rewards: p.cumulativeRewards, fees0: p.cumulativeFees0, fees1: p.cumulativeFees1, rebalances: p.rebalances,
    })
    if (stale) return { kind: 'counting', valueNow, why: 'changed since IBEX last counted it (about every half hour)' }
    return { kind: 'figure', valueNow, upPending, fig, usd: fig.usd, result: openResult(valueNow, upPending, fig.usd) }
  }, [p, vp, st, upPrice, ethUsd, netOf, fig, trace])
  const key = JSON.stringify(state, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { report(Number(p.id), state) }, [key])
  const u = state.kind === 'figure' ? state.usd : null
  return (
    <tr>
      <td><a href={route(`/app/${vp.poolId}`)} onClick={carry}><b>{vp.label}</b></a> <span className="dim">{VENUE_LABEL[vp.venue]}{vp.community ? ' · community' : ''}</span></td>
      <td className="dim">#{String(p.id)}{p.strategy === STRATEGY_SPOT && <> · <a href={route(`/app/${vp.poolId}/replay/${p.id}`)} onClick={carry}>replay</a></>}</td>
      <td className="dim">{dayLabel(p.depositedAt || null)}</td>
      <td>{state.valueNow != null ? fmtUsd(state.valueNow) : '—'}</td>
      <td>{u ? fmtUsd(u.deposited) : '—'}</td>
      <td>{u ? fmtUsd(u.paidOut) : '—'}</td>
      {UP_TOKEN !== null && <td>{state.kind === 'figure' ? fmtUsd(state.upPending) : '—'}</td>}
      <td>{u ? fmtUsd(u.gas) : '—'}</td>
      <td>{u ? (u.reads > 0 ? fmtUsd(u.reads) : '—') : '—'}</td>
      <td>{state.kind === 'figure'
        ? <span className={state.result >= 0 ? 'ok' : 'warn'}>{signedUsd(state.result)}{pctOf(state.result, state.usd.deposited)}</span>
        : <span className="dim" title={state.why}>{state.kind === 'counting' ? 'counting…' : state.why}</span>}</td>
    </tr>
  )
}

/** The wallet's open and closed positions, one total, a CSV (owner's four decisions, 2026-12-09). Every figure
 *  is one the box or the site already computes; the page only puts them side by side. */
function MyPositions({ addr, positions, listed, poolState, upPrice, ethUsd, netOf, loading, carry, positionsRead }: {
  addr: `0x${string}`; positions: VaultPosition[]; listed: VaultPool[]; poolState: Record<string, PoolState>
  upPrice: number | null; ethUsd: number | null; netOf: number | null; loading: boolean
  carry: (e: React.MouseEvent) => void
  /** false until this address's open positions have been read once: until then the page counts, never shows "none" */
  positionsRead: boolean
}) {
  const [acct, setAcct] = useState<Awaited<ReturnType<typeof fetchAccounting>> | 'loading'>('loading')
  const [open, setOpen] = useState<Record<number, OpenState>>({})
  useEffect(() => {
    let dead = false
    setAcct('loading'); setOpen({})
    const load = () => fetchAccounting(addr).then((r) => { if (!dead) setAcct(r) })
    load()
    const t = setInterval(load, 5 * 60_000)        // the box republishes about every half hour
    return () => { dead = true; clearInterval(t) }
  }, [addr])
  const report = useCallback((id: number, st: OpenState) => setOpen((o) => ({ ...o, [id]: st })), [])
  const byId = (id: string) => listed.find((v) => v.poolId.toLowerCase() === id.toLowerCase())
  const rows = positions.map((p) => ({ p, vp: byId(p.poolId) })).filter((x): x is { p: VaultPosition; vp: VaultPool } => !!x.vp)
    .sort((a, b) => a.vp.label.localeCompare(b.vp.label) || Number(a.p.id - b.p.id))
  // a position whose pool the page does not know: unlisted only once the community list has answered; before
  // that it may be in a community pool not read yet, and it counts
  const poolsAnswered = usePoolsAnswered()
  const unknown = positions.length - rows.length
  const unlisted = poolsAnswered ? unknown : 0
  const file = acct === 'loading' ? null : acct
  const closed = file?.closed ?? []

  // the total over every row with a figure, and everything left out of it, named
  const states = rows.map(({ p }) => open[Number(p.id)] ?? { kind: 'counting', valueNow: null, why: '' } as OpenState)
  const figs = states.filter((s): s is Extract<OpenState, { kind: 'figure' }> => s.kind === 'figure')
  const counting = states.filter((s) => s.kind === 'counting').length + (acct === 'loading' ? 1 : 0) + (positionsRead ? 0 : 1)
    + (poolsAnswered ? 0 : unknown)
  const closedFig = closed.filter((c) => c.usd)
  const noFig = states.filter((s) => s.kind === 'nofig').length + (closed.length - closedFig.length) + unlisted
  const sum = (f: (x: Extract<OpenState, { kind: 'figure' }>) => number, g: (c: ClosedPosition) => number) =>
    figs.reduce((a, x) => a + f(x), 0) + closedFig.reduce((a, c) => a + g(c), 0)
  const putIn = sum((x) => x.usd.deposited, (c) => c.usd!.deposited)
  const worth = figs.reduce((a, x) => a + x.valueNow, 0)
  const back = sum((x) => x.usd.paidOut, (c) => c.usd!.received)
  const upPend = figs.reduce((a, x) => a + x.upPending, 0)
  const gas = sum((x) => x.usd.gas, (c) => c.usd!.gas)
  const reads = sum((x) => x.usd.reads, (c) => c.usd!.reads)
  const result = sum((x) => x.result, (c) => c.usd!.result)
  const age = file?.generated != null ? Date.now() / 1000 - file.generated : null

  const download = () => {
    const out: CsvRow[] = []
    rows.forEach(({ p, vp }, i) => {
      const s = states[i]
      const u = s.kind === 'figure' ? s.usd : null
      out.push({ status: 'open', position: `#${p.id}`, pool: vp.label, venue: VENUE_LABEL[vp.venue],
        opened_utc: isoDay(p.depositedAt || null), closed_utc: null, how: null,
        put_in_usd: u?.deposited ?? null, value_now_usd: s.valueNow, paid_out_usd: u?.paidOut ?? null,
        up_pending_usd: s.kind === 'figure' ? s.upPending : null, keeper_gas_usd: u?.gas ?? null,
        price_reads_usd: u?.reads ?? null, result_usd: s.kind === 'figure' ? s.result : null,
        note: s.kind === 'figure' ? 'open: value at today\'s prices' : s.kind === 'counting' ? `counting: ${s.why}` : s.why })
    })
    for (const c of closed) {
      const vp = c.poolId ? byId(c.poolId) : undefined
      out.push({ status: 'closed', position: `#${c.id}`, pool: c.pair, venue: vp ? VENUE_LABEL[vp.venue] : null,
        opened_utc: isoDay(c.opened), closed_utc: isoDay(c.closed), how: c.how,
        put_in_usd: c.usd?.deposited ?? null, value_now_usd: null, paid_out_usd: c.usd?.received ?? null,
        up_pending_usd: null, keeper_gas_usd: c.usd?.gas ?? null, price_reads_usd: c.usd?.reads ?? null,
        result_usd: c.usd?.result ?? null, note: c.usd ? null : `no figure: ${c.why ?? 'its history could not be read or priced in full'}` })
    }
    const url = URL.createObjectURL(new Blob([toCsv(out)], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `ibex-positions-${addr.slice(0, 6).toLowerCase()}-${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  if (!positionsRead && acct === 'loading') return <div className="empty">loading…</div>
  if (positionsRead && positions.length === 0 && closed.length === 0 && acct !== 'loading') return (
    <div className="empty">No positions on this address. <a href={route('/pools')}>The pools page</a> shows every pool.</div>
  )
  return (
    <section className="mypos">
      <div className="totalusd">
        {file == null && acct !== 'loading' ? 'Open positions' : 'All positions'}
        {counting > 0
          ? <> · <span className="dim">counting…</span></>
          : <> · put in <b>{fmtUsd(putIn)}</b>{figs.length > 0 && <> · worth now {fmtUsd(worth)}</>} · paid out {fmtUsd(back)}{upPend > 0 && <> · UP pending {fmtUsd(upPend)}</>}
            {' '}· keeper gas {fmtUsd(gas)}{reads > 0 && <> · price reads {fmtUsd(reads)}</>}
            {' '}· <b><span className={result >= 0 ? 'ok' : 'warn'}>{signedUsd(result)}{pctOf(result, putIn)}</span></b></>}
        <div className="dim mynote">
          {noFig > 0 && <>{noFig} position{noFig === 1 ? '' : 's'} without a figure, left out of the total. </>}
          {!positionsRead && <>The open positions are not read yet: the total is not final. </>}
          {positionsRead && counting > 0 && <>{counting} still counting: the total is not final yet. </>}
          {acct !== 'loading' && file == null && <>The closed positions could not be read: this total is the open positions only. </>}
          {file?.generated != null && <>Closed positions as of {new Date(file.generated * 1000).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}; one closed in the last half hour may not be in either list yet. </>}
          {age != null && age >= 86_400 && <span className="warn">That list is over a day old: newer closes are not in it yet. </span>}
        </div>
      </div>

      <h3 className="myhead">Open ({positionsRead ? rows.length : '…'})</h3>
      {!positionsRead ? <div className="dim">{loading ? 'loading…' : 'Could not be read yet: retrying.'}</div> : rows.length === 0 ? <div className="dim">None.</div> : (
        <div className="mytable"><table>
          <thead><tr><th>Pool</th><th></th><th>Opened</th><th>Worth now</th><th>Put in</th><th>Paid out</th>{UP_TOKEN !== null && <th>UP pending</th>}<th>Keeper gas</th><th>Price reads</th><th>Result</th></tr></thead>
          <tbody>
            {rows.map(({ p, vp }) => (
              <OpenRow key={pk(p)} p={p} vp={vp} st={poolState[vp.pool]} upPrice={upPrice} ethUsd={ethUsd} netOf={netOf}
                fig={file?.open.get(Number(p.id))} report={report} carry={carry} />
            ))}
          </tbody>
        </table></div>
      )}
      {unlisted > 0 && <div className="dim">{unlisted} open position{unlisted === 1 ? '' : 's'} in a pool this build does not list: not shown, not in the total.</div>}

      <h3 className="myhead">Closed ({acct === 'loading' ? '…' : closed.length})</h3>
      {closed.length === 0 ? <div className="dim">{acct === 'loading' ? 'loading…' : file == null ? 'Could not be read.' : 'None.'}</div> : (
        <div className="mytable"><table>
          <thead><tr><th>Pool</th><th></th><th>Opened → closed</th><th>How</th><th>Put in</th><th>Got back</th><th>Keeper gas</th><th>Price reads</th><th>Result</th></tr></thead>
          <tbody>
            {closed.map((c) => (
              <tr key={c.id}>
                <td><b>{c.pair}</b></td>
                <td className="dim">#{c.id}{c.poolId && c.closed != null && c.rebalances != null && listed.some((x) => x.poolId.toLowerCase() === c.poolId) &&
                  <> · <a href={route(`/app/${c.poolId}/replay/${c.id}`)} onClick={carry}>replay</a></>}</td>
                <td className="dim">{dayLabel(c.opened)} → {dayLabel(c.closed)}</td>
                <td className="dim">{c.how}</td>
                <td>{c.usd ? fmtUsd(c.usd.deposited) : '—'}</td>
                <td>{c.usd ? fmtUsd(c.usd.received) : '—'}</td>
                <td>{c.usd ? fmtUsd(c.usd.gas) : '—'}</td>
                <td>{c.usd && c.usd.reads > 0 ? fmtUsd(c.usd.reads) : '—'}</td>
                <td>{c.usd
                  ? <span className={c.usd.result >= 0 ? 'ok' : 'warn'}>{signedUsd(c.usd.result)}{pctOf(c.usd.result, c.usd.deposited)}</span>
                  : <span className="dim">no figure{c.why ? `: ${c.why}` : ''}</span>}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}

      <div className="dim mynote">
        Put in = what the wallet sent to open and top up; paid out = everything a position paid to the wallet (principal at
        the close, what rebalances returned, fees, UP claimed) — each in the dollars of its own day. Open positions are
        worth now at today&apos;s pool prices, with the UP still pending; keeper gas is at the closing day&apos;s ETH price
        for closed ones and today&apos;s for open ones. Worth now is not money in hand: a close pays the exit fee and
        the swap you choose. Price reads are what an observed pool&apos;s positions pay for its price, counted as of
        the list&apos;s time.
      </div>
      <button className="act" onClick={download} disabled={acct === 'loading'}>Download CSV</button>
    </section>
  )
}

/** An address being watched read-only, handed from the dashboard to a pool's page and back: the two are separate
 *  mounts, and on a mount the connected wallet takes the address box. Set by the links between them, used once. */
let carriedAddr: string | null = null
/** that carried address came from a watch link (#/positions/<address>): the next mount does not remember it either */
let carriedIsLink = false

export default function Ibex({ onHome, focusPoolId, simulate, onBoard, view, replayId, link, watch }: {
  onHome: () => void
  /** #/positions: the wallet's open and closed positions instead of the pool cards */
  view?: 'positions'
  /** From #/app/<poolId> (the pool board): dashboard opens focused on one pool. */
  focusPoolId: string | null
  /** From #/app/<poolId>/simulate (the board's Simulator link): that pool opens with the simulator open */
  simulate: boolean
  onBoard: () => void
  /** From #/app/<poolId>/replay/<positionId>: that pool's chart replays the position (followed on change:
   *  Ibex is keyed on the pool, so the hash changing to another replay does not remount it) */
  replayId?: number | null
  /** From #/app/<poolId>/deposit?…: the hash of a filled-in link (docs/design_agent_links.md, section 4) */
  link?: string | null
  /** From #/positions/<address>: an address to show read-only, never remembered (section 3) */
  watch?: string | null
}) {
  const listed = usePools()
  const poolsSettled = usePoolsSettled()
  const focusPool = useMemo(() => focusPoolId
    ? listed.find((p) => p.poolId.toLowerCase() === focusPoolId.toLowerCase()) ?? null
    : null, [focusPoolId, listed])
  // a deep link that doesn't resolve is said out loud, not silently rerouted
  // not before the community list has been read: until then the id may be a community pool
  const unknownFocus = focusPoolId !== null && focusPool === null && poolsSettled
  // a link to a pool the vault delisted says so, instead of calling the link broken (Verify at e82f63f):
  // undefined while the vault is being asked, null when it could not be read or the link is no pool id
  const [focusListing, setFocusListing] = useState<PoolListing | null | undefined>(undefined)
  useEffect(() => {
    if (!unknownFocus || !focusPoolId) return
    if (!/^0x[0-9a-fA-F]{64}$/.test(focusPoolId)) { setFocusListing(null); return }
    let live = true
    setFocusListing(undefined)
    fetchPoolListed(focusPoolId as `0x${string}`).then((r) => { if (live) setFocusListing(r) })
    return () => { live = false }
  }, [unknownFocus, focusPoolId])
  const params = new URLSearchParams(location.search)
  const account = useAccount()
  // an address typed or pasted with a wrong upper/lower-case pattern is still that address: it is
  // rewritten in its checksum form, so the reads do not reject it (Verify, 2026-11-29: the page
  // showed "invalid" beside another wallet's gas tank and this wallet's closed positions)
  const [addr, setAddrRaw] = useState(() => normAddr(watch || carriedAddr || params.get('a') || lsGet('ibex.addr') || ''))
  /** the account that was connected when a watched address was handed to this mount (see carriedAddr) */
  const carriedFor = useRef(carriedAddr ? account : null)
  /** an address a watch link put in the box, or one carried on from such a mount (lower case): it is never
   *  written to this browser's memory. Only an address the visitor typed, or the wallet gave, is remembered */
  const unremembered = useRef<string | null>((watch || (carriedIsLink ? carriedAddr : null))?.toLowerCase() ?? null)
  /** a watch link's address stays in the box through the wallet's reconnection after a fresh load: the first
   *  account this mount sees does not take the box; a later switch of wallet, or the visitor's typing, does */
  const linkHold = useRef(!!watch)
  // typing (or the wallet) also drops an address still waiting to be carried: a click that stayed on the same
  // view never used it up, and it must not come back over what the visitor typed since (Checker, 2026-12-15)
  // An emptied box also forgets the saved address: it used to come back at the next load, which is not what somebody
  // who clears it on a shared computer expects (Verify, 2026-12-23). A half-typed address forgets nothing.
  const setAddr = (v: string) => { unremembered.current = null; linkHold.current = false; carriedAddr = null; carriedIsLink = false; if (normAddr(v) === '') lsDel('ibex.addr'); setAddrRaw(normAddr(v)) }
  // the wallet is connected in another tab (design 29.26): its address is shown here read-only when the box is
  // empty, and like a link's address it is never written to this browser's memory as the visitor's own
  const tabState = useTabState()
  const watchedAddr = tabState.watch?.addr ?? null
  useEffect(() => {
    if (!watchedAddr || account) return
    setAddrRaw((cur) => { if (cur !== '') return cur; unremembered.current = watchedAddr.toLowerCase(); return normAddr(watchedAddr) })
  }, [watchedAddr, account])
  const [positions, setPositions] = useState<VaultPosition[]>([])
  /** the address whose positions were last read successfully (lower case); the positions page counts until it is this one */
  const [posReadFor, setPosReadFor] = useState<string | null>(null)
  // F8: wallet balances for EVERY vault pool's tokens, keyed by lowercased
  // address. The forms still receive a per-pool {eth, t0, t1} view (balFor),
  // so this scales to curated pools without touching DepositForm/AddFunds.
  const [walletBal, setWalletBal] = useState<{ eth: bigint; byToken: Record<string, bigint> } | null>(null)
  const [poolState, setPoolState] = useState<Record<string, PoolState>>({})
  const [recs, setRecs] = useState<BandRecs | null>(null)
  const [upPrice, setUpPrice] = useState<number | null>(null)
  const [netOf, setNetOf] = useState<number | null>(null)
  const [ethUsd, setEthUsd] = useState<number | null>(null)
  /** the box's open-position rows for this address (My positions): the cards' real PnL uses them when current */
  const [openFigs, setOpenFigs] = useState<Map<number, OpenFigures> | null>(null)
  const [baseFee, setBaseFee] = useState<bigint | null>(null)
  const [status, setStatus] = useState('')
  const [statusAt, setStatusAt] = useState('')   // the action the status belongs to, so a card can show it in place
  const [busy, setBusy] = useState('')
  const [loading, setLoading] = useState(false)
  const [openForm, setOpenForm] = useState<string | null>(null)
  /** the recommended band the form was opened with, null when it was opened another way */
  const [formBand, setFormBand] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [adding, setAdding] = useState<string | null>(null)
  const [confirmW, setConfirmW] = useState<string | null>(null)
  // the zap out (docs/design_zap_out.md): the token a closing position ends in, by position; '' = both tokens
  const [endTok, setEndTok] = useState<Record<string, string>>({})
  // a limit order's stop, edited on its card (cut 2026-10-03): price in the shown orientation, allowance in %
  const [stopEdit, setStopEdit] = useState<{ key: string; price: string; slip: string; pct: string } | null>(null)
  // the swap fee of the pool whose stop is being edited, read when the editor opens (up. and Uniswap V3; stopfee.ts)
  const [stopFee, setStopFee] = useState<{ key: string; fee: PoolFee } | null>(null)
  const stopFeeRead = useRef(0)   // each opening of the editor is a read of its own: a late answer of an earlier one is dropped
  const [pnlOpen, setPnlOpen] = useState<string | null>(null)
  const [tank2, setTank2] = useState<{ balance: bigint; floor: bigint; active: boolean } | null>(null)
  // the deposit form's shape, drawn on the pool's chart before it is signed
  const [preview, setPreview] = useState<ShapeRange[] | null>(null)
  const [rangesOpen, setRangesOpen] = useState<string | null>(null)
  const [expert, setExpertState] = useState(lsGet('ibex.mode') === 'expert')
  const setExpert = (b: boolean) => { setExpertState(b); lsSet('ibex.mode', b ? 'expert' : 'normal') }
  // one price chart at a time (2026-09-06): the pool the user is looking at. A
  // board link opens with its pool's chart; otherwise the first pool that holds
  // a position gets it until the user picks another or closes it.
  // undefined = the user has not touched it yet (auto-pick); null = closed
  const [chartOpen, setChartOpen] = useState<string | null | undefined>(focusPool?.poolId ?? undefined)

  const valid = /^0x[a-fA-F0-9]{40}$/.test(addr)
  // the box's open rows for the cards (cached reader, five minutes; the box republishes about every half hour)
  useEffect(() => {
    setOpenFigs(null)
    if (!valid || view === 'positions') return
    let dead = false
    const load = () => fetchAccounting(addr as `0x${string}`).then((r) => { if (!dead) setOpenFigs(r ? r.open : null) })
    load()
    const t = setInterval(load, 5 * 60_000)
    return () => { dead = true; clearInterval(t) }
  }, [addr, valid, view])
  const isOwner = !!account && valid && addr.toLowerCase() === account.toLowerCase()
  // "Show my wallet": the connected account goes into the box. On a watch link's page the address also leaves the
  // link, or a reload would bring the linked address back.
  const showMine = () => { if (!account) return; setAddr(account); if (watch) location.hash = route('/positions') }
  /** on the links between the dashboard and a pool's page: a watched address goes along. Only on a plain left
   *  click: with a modifier key the link opens in another tab and this one stays where it is */
  const carry = (e: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    const linked = unremembered.current === addr.toLowerCase()
    carriedAddr = carriesOn({ connected: !!account, valid, isOwner, linked }) ? addr : null
    carriedIsLink = carriedAddr !== null && linked
  }
  // the viewed wallet's fees: the exit fee on its close buttons, and whether referrals still pay
  const [ownerFees, rereadOwnerFees] = useFlowFees(valid ? addr as `0x${string}` : null)
  const exitNote = charged(ownerFees, 'exitBps') > 0 ? ` · ${bpsPct(ownerFees!.exitBps)}% exit fee` : ''
  // the vault waives the exit fee while it is paused or the pool is delisted: asked when a close
  // is opened, per pool (true = waived, false = charged, null = the chain did not answer)
  const [exitWaived, setExitWaived] = useState<Record<string, boolean | null>>({})
  // the pool of the close that is open, so its waiver answer can be asked again while it stays open
  const [closePool, setClosePool] = useState<`0x${string}` | null>(null)
  const askExitWaived = (poolId: `0x${string}`) => {
    setClosePool(poolId)
    rereadOwnerFees().catch(() => {})   // a close opened on a stale tab reads the fee again first
    // ask afresh each time a close is opened: an earlier answer is dropped first, whoever's
    // close this is (the record is per pool), so it is never shown for another moment or wallet
    setExitWaived((m) => { const n = { ...m }; delete n[poolId]; return n })
    if (!exitNote) return   // no fee to waive: nothing to ask
    fetchExitWaived(poolId).then((w) => setExitWaived((m) => ({ ...m, [poolId]: w })))
  }
  // while a confirm stays open, ask the waiver again on the 20 s beat: an unpause in that
  // time must not leave "no exit fee" on a withdrawal the vault will charge (Auditor, 2026-11-25).
  // A failed re-ask (null) replaces the answer, so the label falls back to the hedged one.
  useEffect(() => {
    if (!confirmW || !closePool || !exitNote) return
    let on = true
    const t = setInterval(() => {
      fetchExitWaived(closePool).then((w) => { if (on) setExitWaived((m) => ({ ...m, [closePool]: w })) })
    }, 20_000)
    return () => { on = false; clearInterval(t) }
  }, [confirmW, closePool, exitNote])
  const closeNote = (poolId: `0x${string}`) => {
    if (ownerFees && !ownerFees.known) return ' · any exit fee could not be read right now'
    // the waiver matters only where a fee would be charged: with none, no reason is given
    const w = exitNote ? exitWaived[poolId] : undefined
    // the chain's own answer that the fee is waived comes first: it holds whatever the rate
    // is, and a failed fee re-read must not put a fee on a free withdrawal (Checker, 2026-11-26)
    if (w === true) return ' · no exit fee: the vault is paused or this pool is delisted'
    // otherwise the terms are the last the vault gave; a withdraw is never held back for a re-read
    const stale = ownerFees?.unconfirmed ? ' — the vault\'s fees could not be re-read just now' : ''
    if (!exitNote) return stale ? ` · no exit fee at the last reading${stale}` : ''
    return (w === false ? exitNote : `${exitNote} (none while the vault is paused or the pool is delisted)`) + stale
  }
  // The dashboard is personal (decision 2026-08-31): plain #/app shows only
  // pools where the viewed address holds positions — discovery lives on the
  // board. A board click (#/app/<poolId>) focuses one pool regardless, so a
  // first position can be opened there.
  const pools = useMemo(() => {
    if (focusPool) return [focusPool]
    const held = new Set(positions.map((p) => p.poolId.toLowerCase()))
    return listed.filter((p) => held.has(p.poolId.toLowerCase()))
  }, [focusPool, positions, listed])
  // positions whose pool this build doesn't list — the empty state must not
  // claim "no positions" about money that is in the vault
  const unlistedCount = useMemo(() => positions.filter(
    (p) => !listed.some((v) => v.poolId.toLowerCase() === p.poolId.toLowerCase())).length,
    [positions, listed])

  useEffect(() => { fetchBandRecs().then(setRecs) }, [])

  // the positions this page shows, in the order of its pool cards
  const shownPositions = useMemo(() => pools.flatMap((vp) => positions
    .filter((p) => p.poolId.toLowerCase() === vp.poolId.toLowerCase()).map((p) => ({ vp, p }))), [pools, positions])
  const severalShown = shownPositions.length > 1
  // positions in more than one pool: the dashboard is the list alone, one line per position, and each line
  // opens its pool's own page; the cards of a dozen pools under each other were no dashboard (owner, 2026-12-03)
  const listOnly = !focusPool && pools.length > 1
  /** out of range as the overview says it: read, not a limit order, not a bid-ask with one flank left */
  const isOut = ({ vp, p }: { vp: VaultPool; p: VaultPosition }) => {
    const st = poolState[vp.pool]
    if (!st || p.strategy === STRATEGY_LIMIT) return false
    if (p.strategy === STRATEGY_BIDASK && (p.ranges?.filter((r) => r.weightBps !== 0).length ?? 0) < 2) return false
    return !(st.tick >= p.tickLower && st.tick < p.tickUpper)
  }

  // dollar total across the address's positions at each pool's current price;
  // a position whose price read failed is counted as unpriced, never dropped
  const totalUsd = useMemo(() => {
    let sum = 0, priced = 0, unpriced = 0
    for (const p of positions) {
      const vp = listed.find((v) => v.poolId.toLowerCase() === p.poolId.toLowerCase())
      const st = vp ? poolState[vp.pool] : undefined
      const amt = vp && st ? positionHoldings(p, st.tick) : null
      if (!vp || !st || !amt) { unpriced++; continue }   // same guard as the card
      const price = tickToPrice(st.tick, vp.token0.decimals, vp.token1.decimals)
      const usd1 = quoteUsd(vp, price, upPrice, ethUsd)
      if (usd1 == null) { unpriced++; continue }
      sum += ((amt.amount0 / 10 ** vp.token0.decimals) * price + amt.amount1 / 10 ** vp.token1.decimals) * usd1
      priced++
    }
    return { sum, priced, unpriced }
  }, [positions, poolState, upPrice, ethUsd, listed])

  const refreshSeq = useRef(0)
  /** Audit 2026-09-01 rewrite. Phases run in dependency order and each has
   *  its own failure domain — the old single Promise.all over every listed
   *  pool meant one bad address or one 429 blanked a funded user's dashboard
   *  (the exact mechanism of the checksum outage). Only the pools actually
   *  rendered are fetched, batched through multicall, and a pool that fails
   *  degrades to one card without state, never the whole page. */
  // who wrote the status line: the 20 s background refresh may clear only its own
  // message, never a run()'s — it was wiping "Deposited, but the panic sell was not
  // set — set it from the card" within seconds (ultrareview 2026-10-04)
  const statusOwner = useRef<'refresh' | 'run' | null>(null)
  const refresh = useCallback(async () => {
    const seq = ++refreshSeq.current
    const fresh = () => seq === refreshSeq.current  // a newer refresh (e.g. post-tx) wins
    setLoading(true)
    let firstErr: unknown = null

    // 1. positions + tank — these decide what renders
    let freshPositions: VaultPosition[] = []
    if (valid) {
      try {
        const [pos, tk2] = await Promise.all([
          fetchVaultPositions(addr as `0x${string}`),
          fetchTank(addr as `0x${string}`, GAS_BANK2),
        ])
        if (fresh()) { setPositions(pos); setTank2(tk2); setPosReadFor(addr.toLowerCase()) }
        freshPositions = pos
      } catch (e) { firstErr = e }
    } else if (fresh()) {
      setPositions([]); setTank2(null); setPosReadFor(null)
    }

    // 2. pool state, only for the pools this view will actually show
    // read at this moment, not from the render that built this callback: fetchVaultPositions
    // above has just read the community list
    const active = focusPool ? [focusPool] : allPools().filter((vp) =>
      freshPositions.some((p) => p.poolId.toLowerCase() === vp.poolId.toLowerCase()))
    if (active.length > 0) {
      try {
        const res = await client.multicall({
          contracts: active.map((vp) => ({
            address: vp.pool, abi: slotAbi(vp) as never,
            functionName: 'slot0',
          })),
          allowFailure: true,
        })
        const ps: Record<string, PoolState> = {}
        res.forEach((r, i) => {
          if (r.status === 'success') {
            const s = r.result as unknown as [bigint, number]
            ps[active[i].pool] = { tick: Number(s[1]), sqrtP: Number(s[0]) / 2 ** 96 }
          }
        })
        if (fresh()) setPoolState((prev) => ({ ...prev, ...ps }))
      } catch (e) { firstErr ??= e }
    }
    fetchUpPrice().then((v) => { if (fresh()) setUpPrice(v) }).catch(() => {})
    fetchNetOf().then((v) => { if (fresh() && v != null) setNetOf(v) }).catch(() => {})
    fetchEthPrice().then((v) => { if (fresh()) setEthUsd(v) }).catch(() => {})
    client.getBlock({ blockTag: 'latest' }).then((b) => { if (fresh() && b.baseFeePerGas != null) setBaseFee(b.baseFeePerGas) }).catch(() => {})

    // 3. wallet balances, only for the tokens of rendered pools
    if (account && active.length > 0) {
      try {
        const tokenAddrs = [...new Set(active.flatMap(
          (vp) => [vp.token0.addr.toLowerCase(), vp.token1.addr.toLowerCase()]))]
        // a community token's balanceOf is somebody else's code: it is asked alone, with a gas
        // limit and a timer, so it can fail only itself (Auditor pass 2). The curated tokens share a read.
        const trusted = tokenAddrs.filter((a) => isCuratedToken(a)), untrusted = tokenAddrs.filter((a) => !isCuratedToken(a))
        const [eth, tokRes, loose] = await Promise.all([
          client.getBalance({ address: account }),
          client.multicall({
            contracts: trusted.map((a) => ({
              address: a as `0x${string}`, abi: ERC20_ABI as never,
              functionName: 'balanceOf', args: [account],
            })),
            allowFailure: true,
          }),
          Promise.all(untrusted.map((a) => readUntrusted({ address: a as `0x${string}`, abi: ERC20_ABI as never, functionName: 'balanceOf', args: [account] }))),
        ])
        const byToken: Record<string, bigint> = {}
        tokRes.forEach((r, i) => { if (r.status === 'success') byToken[trusted[i]] = r.result as bigint })
        loose.forEach((r, i) => { if (typeof r === 'bigint') byToken[untrusted[i]] = r })
        // a token whose read failed must not become a zero: the form then
        // offered to wrap ETH the wallet already held as WETH (audit
        // 2026-09-07). Merge per token: a read that succeeded updates, one
        // that failed keeps its previous figure (review 2026-09-07 — an
        // all-or-nothing update left a persistently failing token blocking
        // every balance forever).
        if (fresh()) setWalletBal((prev) => ({ eth, byToken: { ...(prev?.byToken ?? {}), ...byToken } }))
      } catch (e) { firstErr ??= e }
    } else if (!account && fresh()) setWalletBal(null)

    if (fresh()) {
      // a status that belongs to a run() is the visitor's last action speaking: a refresh neither clears it nor
      // writes its own error over it (Checker, 2026-12-15: "User rejected the request." became "HTTP request
      // failed." a second later, then nothing)
      if (statusOwner.current !== 'run') {
        if (firstErr) { setStatus(errText(firstErr)); statusOwner.current = 'refresh' }
        else { setStatus(''); statusOwner.current = null }
      }
      setLoading(false)
    }
  }, [addr, valid, account, focusPool])
  // the refresh of the LATEST render, for run(): the one run() was built with belongs to the wallet and address
  // of the click, and after a switch of account it would write that wallet's positions and balances over the
  // new one's (Checker, 2026-12-15)
  const refreshRef = useRef(refresh)
  useEffect(() => { refreshRef.current = refresh }, [refresh])

  useEffect(() => {
    // 300ms debounce: typing an address re-creates refresh per keystroke, and
    // the old effect fired a full sweep for each. Interval skips hidden tabs.
    const t = setTimeout(refresh, 300)
    const iv = setInterval(() => { if (!document.hidden) refresh() }, 20000)
    return () => { clearTimeout(t); clearInterval(iv) }
  }, [refresh])

  useEffect(() => { if (valid && isRemembered(addr, unremembered.current)) lsSet('ibex.addr', addr) }, [addr, valid])
  // a run()'s error outlives the background refresh now; a different address is a different story
  useEffect(() => { statusOwner.current = null; setStatus('') }, [addr])
  // Another address: what was read for the last one goes at once. It stayed on the page, under the new address,
  // until the new read succeeded, and for good while that read failed (the Checker, 2026-12-23).
  // refreshSeq moves on too: the new address's refresh starts a moment later, and until then a late answer for the
  // old address still counted as the newest and would fill the list again.
  useEffect(() => { refreshSeq.current++; setPositions([]); setTank2(null); setPosReadFor(null) }, [addr])
  // the connected wallet takes the address box when this page is mounted and when it connects or switches,
  // except on a mount that a link between the dashboard and a pool's page handed a watched address to: that
  // address stays until the wallet changes (Checker, 2026-12-03)
  useEffect(() => {
    carriedAddr = null; carriedIsLink = false
    const step = walletStep(account ?? null, { linkHold: linkHold.current, carriedFor: carriedFor.current })
    linkHold.current = step.linkHold; carriedFor.current = step.carriedFor as typeof carriedFor.current
    if (step.take && account) setAddr(account)
  }, [account])

  // ---- a filled-in link (docs/design_agent_links.md, section 4) ----
  // read once from the hash this mount was given; a later link for the same pool is read when it arrives
  const [linkRead, setLinkRead] = useState<DepositLink>(() => parseDepositLink(link ?? ''))
  const lastLink = useRef(link ?? null)
  useEffect(() => {
    if ((link ?? null) === lastLink.current) return
    lastLink.current = link ?? null
    if (link) setLinkRead(parseDepositLink(link))
  }, [link])
  // "curated" is decided from the built-in list alone, before the community list is read: a link never fills
  // in a community pool (a stranger's pool at a made-up price must not arrive with amounts typed in), nor the
  // observed pool (its deposit also asks for days of price reads)
  const linkPool = linkRead && linkRead !== 'bad' ? VAULT_POOLS.find((p) => p.poolId.toLowerCase() === linkRead.poolId) ?? null : null
  const linkState: 'none' | 'bad' | 'closed' | 'ready' = !linkRead ? 'none'
    : linkRead === 'bad' ? 'bad'
    : linkPool && !linkPool.observed
      ? (amountFits(linkRead.values.a0, linkPool.token0.decimals) && amountFits(linkRead.values.a1, linkPool.token1.decimals) ? 'ready' : 'bad')
    : linkPool || focusPool ? 'closed' : 'none'
  /** a link's values on their way into the form: handed to the first form that opens, which uses them up */
  const [formLink, setFormLink] = useState<LinkValues | null>(null)
  /** counts the links handed over: part of the form's key, so a link arriving over an open form rebuilds it */
  const [linkSeq, setLinkSeq] = useState(0)
  // the values wait, in this mount's memory only, until the visitor's own wallet is in the box. Then the link
  // opens the form (the one press it makes) and leaves the address bar, so a reload fills nothing again
  useEffect(() => {
    if (linkState !== 'ready' || !isOwner || !linkRead || linkRead === 'bad' || !linkPool) return
    setFormLink(linkRead.values); setLinkSeq((n) => n + 1); setFormBand(null); setOpenForm(linkPool.poolId); setLinkRead(null)
    // usedLinkHash is the address as the router knows it (no chain); route() writes it for this page's chain
    location.replace(location.pathname + location.search + route(usedLinkHash(linkPool.poolId).slice(1)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkState, isOwner])

  /** All writes funnel through here: one action at a time, errors surfaced,
   *  state refreshed after a confirmed transaction. */
  const run: Runner = async (label, fn) => {
    setBusy(label); setStatus(''); statusOwner.current = null; setStatusAt(label)
    const before = confirmedTxs()
    // the whole action is one run for the wallet module: this tab does not give its wallet to another tab inside it
    try { await inRun(async () => { await fn((l) => setBusy(l)); await refreshRef.current() }); return true }
    // a failed run may have changed the wallet on its way (the form's swap landed, the deposit was refused): the
    // balances are read again, not awaited, so what the forms compare with is not from before it (Checker, 2026-12-15)
    catch (e) { setStatus(isUserRejection(e) ? cancelled(confirmedTxs() > before) : e instanceof TxReplaced ? e.message + (confirmedTxs() > before ? ' What you confirmed before it has gone through.' : '') : e instanceof WalletMoved && confirmedTxs() > before ? MOVED_STEP_LINE : errText(e)); statusOwner.current = 'run'; void refreshRef.current().catch(() => {}); return false }
    finally { setBusy('') }
  }

  // closing the wallet's window or the QR code is an answer, not an error: nothing is said (as on the listing page).
  // A no to the network step is said: connect() gives it its own words
  const doConnect = (kind: WalletKind) => run('Connecting', () => connect(kind).catch((e) => { if (!isUserRejection(e)) throw e }))
  // a session the wallet still holds comes back without a prompt (injected: eth_accounts; WalletConnect: its stored relay session)
  useEffect(() => { restore() }, [])

  /** The per-pool balances view the forms were written against. */
  const balFor = useCallback((vp: VaultPool): Balances | null => walletBal && ({
    eth: walletBal.eth,
    t0: walletBal.byToken[vp.token0.addr.toLowerCase()] ?? 0n,
    t1: walletBal.byToken[vp.token1.addr.toLowerCase()] ?? 0n,
    unread0: walletBal.byToken[vp.token0.addr.toLowerCase()] === undefined,
    unread1: walletBal.byToken[vp.token1.addr.toLowerCase()] === undefined,
  }), [walletBal])

  const byPool = useMemo(() => {
    const m: Record<string, VaultPosition[]> = {}
    positions.forEach((p) => {
      const vp = listed.find((v) => v.poolId.toLowerCase() === p.poolId.toLowerCase())
      if (vp) (m[vp.pool] ??= []).push(p)
    })
    return m
  }, [positions, listed])

  const chartShown = chartOpen === undefined
    ? pools.find((vp) => (byPool[vp.pool] ?? []).length > 0)?.poolId ?? null
    : chartOpen
  const toggleChart = (poolId: string) => setChartOpen(chartShown === poolId ? null : poolId)
  // the simulator: one pool at a time; its bands are drawn on that pool's chart, which it opens
  const [simOpen, setSimOpen] = useState<string | null>(null)
  const [simBands, setSimBands] = useState<SimBand[] | null>(null)
  // a /simulate link opens the simulator once, when the focused pool resolves (a community pool resolves late)
  const simFromLink = useRef(simulate)
  useEffect(() => {
    if (simFromLink.current && focusPool) { simFromLink.current = false; setSimOpen(focusPool.poolId) }
  }, [focusPool])

  // a position's replay (docs/design_position_replay.md): read once per id, complete or refused
  const [replayRead, setReplayRead] = useState<ReplayRead | 'loading' | null>(null)
  const [replayAt, setReplayAt] = useState(0)
  useEffect(() => {
    if (replayId == null) { setReplayRead(null); return }
    let dead = false
    setReplayRead('loading')
    void fetchReplay(replayId).then((r) => {
      if (dead) return
      setReplayRead(r)
      if (r.ok) setReplayAt(r.bands[r.bands.length - 1].to)
    })
    return () => { dead = true }
  }, [replayId])
  const replayPool = replayId != null ? focusPool?.poolId ?? null : null

  const recAge = recs ? ago(recs.generated) : ''

  return (
    <div className="ibex">
      <nav className="anav">
        <Brand onHome={onHome} />
        <div className="venues">
          <button className="vtab" onClick={onBoard}>← All pools</button>
          {(focusPool || view === 'positions') && <a className="vtab" href={route('/app')} onClick={carry}>My dashboard</a>}
          {view !== 'positions' && <a className="vtab" href={route('/positions')} onClick={carry}>My positions</a>}
          <span className="vtab on">{view === 'positions' ? 'My positions' : focusPool?.label ?? 'My dashboard'}</span>
        </div>
        {/* the box is for looking at any address; once a wallet is connected it only
            repeats the account chip, so on a phone it makes way for the content
            (mobile pass 2026-09-10). Disconnect and it is back. */}
        <input className={`addr ${account ? 'connected' : ''}`} placeholder="your address 0x…" value={addr}
          onChange={(e) => setAddr(e.target.value.trim())} spellCheck={false} />
        {account
          ? <button className="wallet on" title="click to disconnect" onClick={() => disconnect()}>{short(account)}</button>
          : (
            <span className="walletbtns">
              {/* a browser wallet when the page has one; WalletConnect (QR on
                  desktop, a deep link on a phone) always, as the way in from a
                  plain mobile browser (2026-09-06) */}
              {hasWallet() && <button className="wallet" disabled={!!busy} onClick={() => doConnect('injected')}>Connect</button>}
              {hasWalletConnect() && (
                <button className={hasWallet() ? 'wallet alt' : 'wallet'} disabled={!!busy}
                  title="Rabby Mobile, MetaMask Mobile and other WalletConnect wallets"
                  onClick={() => doConnect('walletconnect')}>{hasWallet() ? 'WalletConnect' : 'Connect wallet'}</button>
              )}
            </span>
          )}
      </nav>

      {busy && <div className="busy">{busy}…</div>}
      {status && <div className="err">{status}</div>}
      {tabState.note && <div className="hint">{tabState.note}</div>}
      {tabState.watch && !account && (
        <div className="hint">{WATCH_LINE}{' '}
          <button className="linkbtn" disabled={!!busy} onClick={() => doConnect('walletconnect')}>{WATCH_BUTTON}</button></div>
      )}

      {view === 'positions' && valid && !isOwner && account && (
        <div className="hint">Viewing {short(addr)} read-only.{' '}
          <button className="linkbtn" onClick={showMine}>Show my wallet</button></div>
      )}
      {view === 'positions' && (valid
        ? <MyPositions addr={addr as `0x${string}`} positions={positions} listed={listed} poolState={poolState}
            upPrice={upPrice} ethUsd={ethUsd} netOf={netOf} loading={loading} carry={carry}
            positionsRead={posReadFor === addr.toLowerCase()} />
        : <div className="hint">{account
            ? <>Enter any address to see its positions read-only. <button className="linkbtn" onClick={showMine}>Show my wallet</button></>
            : 'Connect your wallet — or enter any address to see its positions read-only.'}</div>)}
      {view !== 'positions' && <>
      {valid && <TankCard tank={tank2} owner={addr as `0x${string}`} isOwner={isOwner} run={run} busy={busy}
                          bank={GAS_BANK2} label="Keeper gas" baseFee={baseFee} ethUsd={ethUsd} />}
      {valid && <ReadTankCard owner={addr as `0x${string}`} isOwner={isOwner} run={run} busy={busy}
                              show={listed.some((vp) => vp.observed && (byPool[vp.pool] ?? []).length > 0)} />}
      {valid && !referralsOff(ownerFees) && <ReferralCard owner={addr as `0x${string}`} isOwner={isOwner} />}
      {!valid && (
        <div className="hint">
          {account
            ? <>Enter any address to watch it read-only. <button className="linkbtn" onClick={showMine}>Show my wallet</button></>
            : 'Connect your wallet — or enter any address to watch it read-only.'}
        </div>
      )}
      {valid && !isOwner && account && (
        <div className="hint">Viewing {short(addr)} read-only. Actions appear on your own address.{' '}
          <button className="linkbtn" onClick={showMine}>Show my wallet</button></div>
      )}

      {linkState === 'bad' && <div className="hint">This link could not be read. Nothing was filled in.</div>}
      {linkState === 'closed' && <div className="hint">A link cannot fill in this pool. Enter your own values.</div>}
      {linkState === 'ready' && !isOwner && <div className="hint">A link has values for this pool. Connect your wallet to see them in the form.</div>}

      <div className="poollist">
        {unknownFocus && focusListing === 'removed' && (
          <div className="empty">
            This pool is no longer listed on IBEX. If you have a position in it, you can still
            withdraw it from <a href={route('/positions')} onClick={carry}>My positions</a>.
          </div>
        )}
        {unknownFocus && focusListing !== 'removed' && focusListing !== undefined && (
          <div className="empty">
            This link points at a pool this app doesn&apos;t know. It may be
            malformed or newer than this build — <a href={route('/pools')}>the pools page</a>{' '}
            lists every live pool.
          </div>
        )}
        {!unknownFocus && pools.length === 0 && (
          <div className="empty">
            {loading && positions.length === 0 ? 'loading…' :
              unlistedCount > 0 ? (
                <>
                  {unlistedCount} position{unlistedCount === 1 ? '' : 's'} on this
                  address sit{unlistedCount === 1 ? 's' : ''} in a pool this build
                  doesn&apos;t list yet — the funds are in the vault and untouched;
                  they&apos;ll appear after the next app update.
                </>
              ) : (
                <>
                  {/* said only once this address's positions were read: after a failed read it would state a guess as a fact */}
                  {!valid ? (account ? 'Enter an address. ' : 'Connect or enter an address. ') : posReadFor === addr.toLowerCase() ? 'No open positions on this address. ' : ''}
                  Pick a pool to open one —{' '}
                  <a href={route('/pools')}>the pools page</a> shows every pool&apos;s capacity
                  and band shape.
                </>
              )}
          </div>
        )}
        {!focusPool && totalUsd.priced > 1 && (
          <div className="totalusd">
            All positions ≈ <b>{fmtUsd(totalUsd.sum)}</b>
            <span className="dim"> · at current pool prices</span>
            {totalUsd.unpriced > 0 && <span className="dim"> · {totalUsd.unpriced} not priced</span>}
          </div>
        )}
        {severalShown && tank2 && !tank2.active && (
          <div className="readonlynote warn overnote">
            The V2 gas tank is below its floor: the keeper does not rebalance or settle any of these positions until it is topped up (Keeper gas · V2, above)
          </div>
        )}
        {!focusPool && shownPositions.length > 1 && (
          // one line per position, so several pools read at a glance; a line opens its pool's page
          <div className="overview">
            {/* a position the price has left comes first (a limit order and a one-flank bid-ask wait beside the price by
                design and keep their place) */}
            {[...shownPositions].sort((a, b) => Number(isOut(b)) - Number(isOut(a))).map(({ vp, p }) => {
              const st = poolState[vp.pool]
              const amt = st ? positionHoldings(p, st.tick) : null
              const price = st ? tickToPrice(st.tick, vp.token0.decimals, vp.token1.decimals) : 0
              const usd1 = st ? quoteUsd(vp, price, upPrice, ethUsd) : null
              const usd = amt && usd1 != null ? ((amt.amount0 / 10 ** vp.token0.decimals) * price + amt.amount1 / 10 ** vp.token1.decimals) * usd1 : null
              const inRange = st ? st.tick >= p.tickLower && st.tick < p.tickUpper : null
              // no in-or-out word where the card would not agree with this test: a limit order, and a bid-ask with
              // one flank left, whose band is that flank alone and which waits beside the price by design (the card
              // then says "Bid open" or "Ask open" in green; Checker, 2026-12-03)
              const neutral = p.strategy === STRATEGY_LIMIT || (p.strategy === STRATEGY_BIDASK && (p.ranges?.filter((r) => r.weightBps !== 0).length ?? 0) < 2)
              return (
                <a className="ovrow" key={pk(p)} href={route(`/app/${vp.poolId}`)} onClick={carry}>
                  <span className="ovpool"><b>{vp.label}</b> <span className="dim">{VENUE_LABEL[vp.venue]}{vp.community ? ' · community' : ''}</span></span>
                  <span className="dim">#{String(p.id)}</span>
                  <span className="usdv">{usd != null ? `≈ ${fmtUsd(usd)}` : '—'}</span>
                  <span className={inRange == null || neutral ? 'dim' : inRange ? 'ok' : 'bad'}>
                    {inRange == null ? '—' : p.strategy === STRATEGY_LIMIT ? 'Limit order' : neutral ? shapeName(p.strategy) : inRange ? 'In range' : 'Out of range'}
                  </span>
                </a>
              )
            })}
          </div>
        )}
        {(listOnly ? [] : pools).map((vp: VaultPool) => {
          const st = poolState[vp.pool]
          const mine = byPool[vp.pool] ?? []
          const price = st ? tickToPrice(st.tick, vp.token0.decimals, vp.token1.decimals) : 0
          return (
            <section className="pool" key={vp.poolId}>
              {/* an observed pool (the third V4 adapter, design_v4_price_observer.md section 6). wording approved by the owner 2026-12-07 */}
              {vp.observed && <ObservedRowNote vp={vp} />}
              {/* a hook on a pool IBEX lists: IBEX read it. On a community pool nobody at IBEX did (design 14.4, the
                  owner's decision 2 of 14.6): that notice is below, never this one */}
              {vp.hook && !vp.community && (
                <div className="communitynote">
                  <b>This pool has a hook</b>{' '}
                  (<a href={`${FACTS.scan}/address/${vp.hook}`} target="_blank" rel="noreferrer">{vp.hook.slice(0, 6)}…{vp.hook.slice(-4)}</a>):
                  a contract that sets the swap fee and runs on every trade and every deposit in this pool. Its owner,
                  not IBEX, can change its code and its fee at any time. IBEX read the code that runs today and is
                  alerted when that code changes while a position is open there; the fee income shown is what the
                  pool earned, not a promise.
                </div>
              )}
              {vp.hook && vp.community && (
                <div className="communitynote">
                  <b>This pool has a hook</b>{' '}
                  (<a href={`${FACTS.scan}/address/${vp.hook}`} target="_blank" rel="noreferrer">{vp.hook.slice(0, 6)}…{vp.hook.slice(-4)}</a>):
                  a contract somebody else wrote that runs on every trade and every deposit in this pool. Nobody at IBEX
                  has read it, and its owner may be able to change it at any time. It cannot act on withdrawals: IBEX
                  takes no hook that can. It can refuse deposits and rebalances, so a position can
                  stay out of range for a long time, and it can take the swap fees or stop trading, so a position can
                  earn nothing here. It can also make each rebalance use much more gas, up to about ten times a normal
                  one. That gas comes from your gas tank, and the keeper stops when the tank runs dry.
                </div>
              )}
              {vp.community && (
                <div className="communitynote">
                  <b>Community pool, not reviewed.</b> A user listed it; nobody at IBEX checked it or its tokens:{' '}
                  {[vp.token0, vp.token1].map((t, i) => (
                    <span key={t.addr}>{i > 0 && ' · '}{t.symbol}{' '}
                      <a href={`${FACTS.scan}/token/${t.addr}`} target="_blank" rel="noreferrer">{t.addr.slice(0, 6)}…{t.addr.slice(-4)}</a></span>
                  ))}
                  {vp.lookalike && <span className="warn"> · A token here uses the name of a token IBEX lists, from another address: it is shown with part of its address.</span>}
                  {vp.unread && <span className="warn"> · A token here would not say how many decimals it has: amounts and prices may be shown at the wrong scale, so adding funds and setting a stop are switched off. Withdrawing is not affected.</span>}
                  {vp.venue === 'up' && !vp.gauged && vp.active !== false && <GaugeRefresh vp={vp} canSend={isOwner} connected={!!account} run={run} busy={busy} />}
                  {vp.active === false && <span className="warn"> · IBEX removed this pool: it takes no new deposits and the keeper no longer acts on it. You can still withdraw.</span>}
                  <span className="warn"> · Proceed at your own risk.</span>
                  <span> · {COMMUNITY_KEEPER_NOTE}</span>
                </div>
              )}
              {account && <PendingSales vp={vp} account={account} run={run} busy={busy} status={status} statusAt={statusAt} />}
              <header className="poolhead">
                <div className="pooltitle">
                  <b>{vp.label}</b>
                  <span className="dim venuename">{VENUE_LABEL[vp.venue]}</span>
                  {vp.gauged && <span className="tag">Gauged</span>}
                  {isOwner && !(vp.community && (vp.active === false || vp.unread)) && (
                    <button className="act newpos" disabled={!!busy}
                      onClick={() => { setFormBand(null); setOpenForm(openForm === vp.poolId ? null : vp.poolId) }}>
                      {openForm === vp.poolId ? 'Close' : '+ New position'}
                    </button>
                  )}
                  {/* the simulator keeps the chart open: while it is, "Hide chart" closes both */}
                  <button className="act newpos" onClick={() => {
                    if (simOpen === vp.poolId) { setSimBands(null); setSimOpen(null); setChartOpen(null) } else toggleChart(vp.poolId)
                  }}>
                    {chartShown === vp.poolId || simOpen === vp.poolId ? 'Hide chart' : 'Chart'}
                  </button>
                  {FACTS.simulator && <button className="act newpos" onClick={() => { setSimBands(null); setSimOpen(simOpen === vp.poolId ? null : vp.poolId) }}>
                    {simOpen === vp.poolId ? 'Hide simulator' : 'Simulate'}
                  </button>}
                </div>
                <div className="poolprice">
                  {/* "Spot": the owner's word, 2026-12-09. An observed pool's form speaks of its 15-minute price beside this number */}
                  <span className="dim">Spot </span>
                  {st ? <>{shownPrice(vp, price).toLocaleString(undefined, { maximumFractionDigits: pricePrecision(shownPrice(vp, price)) })} {priceLabel(vp)}</> : '…'}
                  <span className="dim"> · spacing {vp.tickSpacing}</span>
                  {(() => {
                    const bal = recs?.pools[vp.pool]?.profiles.balanced
                    const apr = bal ? incomeApr(bal) : null
                    const g = bal?.gas_usd_day
                    return (
                      <>
                        {apr != null && (
                          <span className="dim" title={`What the recorder measured for the balanced band, annualised: ${UP_TOKEN === null ? 'swap fees' : 'UP emissions on gauged pools, swap fees on fee-lane pools'}. Before impermanent loss and gas; today's rate, not a forecast.`}>
                            {' '}· ≈{fmtApr(apr)} APR income
                          </span>
                        )}
                        {bal && netPctDay(bal) != null && (
                          <span className="dim" title={`What the balanced band netted per day over the recorded window: ${UP_TOKEN === null ? 'swap fees' : 'emissions on gauged pools, swap fees on fee-lane pools'}, minus impermanent loss with its rebalances included, against holding (the vault never swaps on a rebalance, so there is no swap cost to deduct). Keeper gas is not in it — it is the separate dollars-per-day figure — and neither are IBEX's entry and exit fees (see Docs › Fees). A short-window daily rate, not a forecast.`}>
                            {' '}· {fmtNetDay(netPctDay(bal)!)} daily return
                          </span>
                        )}
                        {g != null && (
                          <span className="dim" title={`Keeper gas at the balanced band: ${bal!.rebal_per_day.toFixed(1)} rebalances/day at today's gas price and ETH price — charged to your tank, the same whatever your size`}>
                            {' '}· ≈${g < 0.01 ? '0' : g.toFixed(g >= 10 ? 0 : 2)}/day gas
                          </span>
                        )}
                      </>
                    )
                  })()}
                </div>
                {(() => {
                  const prs = recs?.pools[vp.pool]?.profiles
                  const cap = (prs?.balanced ?? prs?.conservative ?? prs?.aggressive)?.capacity_usd
                  return cap == null ? null : (
                    <div className="dim capnote">
                      Capacity ≈ {fmtUsd(cap)}: deposit more than that and your own size starts to cut your return
                    </div>
                  )
                })()}
                {isStockPool(vp) && (
                  <div className="dim stocknote" title="The keeper has no market-hours pause. Measured on 15 days of minute telemetry (2026-09-20 to 10-04, 25 stock pools): the mean 5-minute price move is 2–15× larger during the US session than outside it (median 5×) — after hours and at weekends these pools are the calm regime, so a position is kept around the clock.">
                    Tokenized stock · the keeper works around the clock — these pools measured calmer after hours than during the US session
                  </div>
                )}
              </header>

              {(chartShown === vp.poolId || simOpen === vp.poolId || replayPool === vp.poolId) && (
                <Suspense fallback={<div className="chartwrap"><div className="bandchart" /></div>}>
                  <BandChart vp={vp} positions={mine} tick={st?.tick ?? null} preview={openForm === vp.poolId ? preview : null}
                    sim={simOpen === vp.poolId ? simBands : null}
                    replay={replayPool === vp.poolId ? replayForChart(replayRead, replayAt, replayId, vp) : null} />
                </Suspense>
              )}
              {replayPool === vp.poolId && replayId != null && (
                <ReplayBar id={replayId} vp={vp} read={replayRead} at={replayAt} setAt={setReplayAt} />
              )}
              {simOpen === vp.poolId && (
                <Suspense fallback={<div className="simbox dim">Loading the simulator…</div>}>
                  <Simulator key={vp.poolId} vp={vp} gas={recs?.pools[vp.pool]?.gas}
                    entryBps={charged(ownerFees, 'entryBps')} exitBps={charged(ownerFees, 'exitBps')} feesKnown={!!ownerFees?.known} feesLoading={ownerFees === null}
                    defaultWidthBps={recs?.pools[vp.pool]?.profiles.balanced?.width_bps} defaultDelayS={recs?.pools[vp.pool]?.profiles.balanced?.delay_s}
                    onBands={setSimBands} />
                </Suspense>
              )}

              {/* a form left open when the pool turned removed or unreadable closes with the button */}
              {isOwner && openForm === vp.poolId && account && !(vp.community && (vp.active === false || vp.unread)) && (
                <DepositForm key={`${vp.poolId}:${account}:${linkSeq}`} vp={vp} account={account} balances={balFor(vp)}
                  link={formLink} onLinkUsed={() => setFormLink(null)} startBand={formBand}
                  recs={recs?.pools[vp.pool] ?? null} recAge={recAge}
                  expert={expert} onExpert={setExpert} onPreview={setPreview} tank2={tank2}
                  priceInfo={st ? { price, usd1: quoteUsd(vp, price, upPrice, ethUsd), ethUsd, baseFee } : undefined}
                  run={run} busy={busy} status={status} onDone={() => { setOpenForm(null) }} />
              )}

              {(!isOwner || mine.length === 0) && openForm !== vp.poolId && recs?.pools[vp.pool] && (
                <div className={`teaser ${isOwner ? 'opens' : ''}`}>
                  <span className="dim">Deposit into a recommended band:</span>
                  <ProfileCards recs={recs.pools[vp.pool]} sel={null}
                    onSel={(k) => { if (isOwner && !busy) { setFormBand(k); setOpenForm(vp.poolId) } }} />
                  <span className="dim recnote">
                    Band shapes from recorded pool behaviour · updated {recAge}{!isOwner && ' · connect to deposit'}
                  </span>
                </div>
              )}

              {/* said only once this address's positions were read, as on the dashboard */}
              {mine.length === 0 && <div className="nopos">{valid && posReadFor === addr.toLowerCase() ? 'No positions in this pool' : ''}</div>}

              {mine.map((p) => {
                const amt = st ? positionHoldings(p, st.tick) : null
                const isLimit = p.strategy === STRATEGY_LIMIT
                const nowS = Math.floor(Date.now() / 1000)
                const v0 = amt ? (amt.amount0 / 10 ** vp.token0.decimals) * price : 0
                const v1 = amt ? amt.amount1 / 10 ** vp.token1.decimals : 0
                const ratio0 = v0 + v1 > 0 ? (v0 / (v0 + v1)) * 100 : 0
                const usd1 = st ? quoteUsd(vp, price, upPrice, ethUsd) : null
                const usd = amt && usd1 != null ? (v0 + v1) * usd1 : null
                return (
                  <article className="poscard" key={pk(p)}>
                    <div className="posrow">
                      <span className="pid">#{String(p.id)}</span>
                      <span className="flags">
                        {p.ranges && (
                          // the shape badge: its name and the distribution glyph, so the shape reads in a list
                          <span className="chip shapechip" title={`${shapeName(p.strategy)}: ${SHAPE_BLURB[p.strategy]}`}>
                            {shapeName(p.strategy)}{isLimit ? ` · ${!!p.sellSide !== quoteInToken0(vp) ? 'sell' : 'buy'} ${(quoteInToken0(vp) ? vp.token1 : vp.token0).symbol}` : ''}
                            <ShapeGlyph strategy={p.strategy} ranges={p.ranges} width={44} height={12} flip={quoteInToken0(vp)}
                              red={p.ranges.map((r, i, all) => {
                                // the same rules as the range list: a bid-ask's ask, a sell of the base
                                const shape = all.filter((x) => x.weightBps !== 0)
                                if (r.weightBps === 0 || !st) return false
                                if (p.strategy === STRATEGY_BIDASK) return !(shape.length === 2 ? (i === 0) !== quoteInToken0(vp) : (r.upper <= st.tick) !== quoteInToken0(vp))
                                if (isLimit) return !!p.sellSide !== quoteInToken0(vp)
                                return false
                              })} />
                          </span>
                        )}
                        {/* Spell both out. Side by side, "auto" and "compound"
                            read as the single phrase "auto compound" — they are
                            two independent settings, and the owner of the first
                            live position misread them exactly that way. These
                            match the checkbox labels that set them. */}
                        {isLimit ? null : p.autoSnuggle ? <span className="chip on">Auto-rebalance</span> : <span className="chip">Manual</span>}
                        {p.autoCompound && p.strategy === STRATEGY_SPOT && <span className="chip on">Auto-compound</span>}
                        {/* the choice can be UNKNOWN (the read failed): then no chip claims a side and
                            the stake / switch / claim-fees buttons stay hidden, so nothing here can
                            reverse a choice the app cannot see (gate 2 2026-09-17) */}
                        {vp.gauged && (
                          p.stakingEnabled === false
                            ? <span className="chip" title="the owner chose the pool's swap fees over UP emissions for this position (switchable below)">Earning swap fees</span>
                            : p.stakingEnabled === true
                              ? <span className="chip on" title="staked in the pool's gauge: earns UP emissions; its swap fees go to the gauge's voters (switchable below)">Earning UP</span>
                              : <span className="chip" title="the emissions-or-fees choice could not be read just now — the stake and switch buttons wait until it can">Staking: unknown</span>
                        )}
                        {vp.gauged && !p.staked && choiceKnown(p) && p.stakingEnabled !== false && (
                          <span className="chip warn" title="the gauge does not hold this position, so it earns no emissions — press Stake in gauge below">Not staked</span>
                        )}
                      </span>
                      <span className="dim">{p.rebalances} rebalance{p.rebalances === 1 ? '' : 's'}</span>
                    </div>
                    {st && <Range tick={st.tick} p={p} vp={vp} now={nowS} paused={tank2?.active === false} stopNote={stopFeeNote(ownerFees)} />}
                    {p.ranges && baseFee != null && (() => {
                      // the price of keeping this shape at today's gas (gate review 2026-09-09)
                      const wei = recutCostWei(recutGas(p.strategy, p.ranges.length), baseFee)
                      const eth = Number(formatUnits(wei, 18))
                      const usdC = ethUsd != null ? eth * ethUsd : null
                      const share = usdC != null && usd != null && usd > 0 ? (usdC / usd) * 100 : null
                      return (
                        <div className={`dim readonlynote ${share != null && share > 1 ? 'warn' : ''}`}>
                          {isLimit ? 'settling this order' : 'a re-cut of this shape'} costs about {fmtEthCost(eth)} ETH{usdC != null && <> (≈ {fmtUsd(usdC)})</>} from your gas tank at today's gas
                          {share != null && <>, {share.toFixed(share < 1 ? 2 : 1)}% of the position</>}
                        </div>
                      )
                    })()}
                    {tank2 && !tank2.active && !severalShown && (
                      <div className="dim readonlynote warn">
                        The V2 gas tank is below its floor: the keeper does not rebalance
                        {isLimit ? ' or settle' : ''} this position until it is topped up (Keeper gas · V2, above)
                      </div>
                    )}
                    <div className="holdings">
                      {amt && (
                        <span className="hold">
                          {fmtN(amt.amount0 / 10 ** vp.token0.decimals, vp.token0.decimals)} {vp.token0.symbol}
                          <span className="dim"> + </span>
                          {fmtN(amt.amount1 / 10 ** vp.token1.decimals, vp.token1.decimals)} {vp.token1.symbol}
                          {usd != null && (
                            <span className="usdv" title="both tokens at the pool's current price, in dollars">≈ {fmtUsd(usd)}</span>
                          )}
                          <span className="ratio" title={`${ratio0.toFixed(0)}% ${vp.token0.symbol} / ${(100 - ratio0).toFixed(0)}% ${vp.token1.symbol} by value`}>
                            <span className="r0" style={{ width: `${ratio0}%` }} />
                          </span>
                          <span className="dim">{ratio0.toFixed(0)}/{(100 - ratio0).toFixed(0)}</span>
                        </span>
                      )}
                      <span className="dim">
                        <span title="swap fees already paid out to your wallet, at claims, re-cuts and closes">
                          Fees paid out {fmt(p.cumulativeFees0, vp.token0.decimals, showDecs(vp.token0.decimals))} {vp.token0.symbol} ·{' '}
                          {fmt(p.cumulativeFees1, vp.token1.decimals, showDecs(vp.token1.decimals))} {vp.token1.symbol}
                        </span>
                        {((p.accrued0 ?? 0n) > 0n || (p.accrued1 ?? 0n) > 0n) && (
                          <span title="swap fees sitting in the position's NFT, not yet collected: they reach you, net of any fee on earnings, at a claim, a re-cut or a close">
                            {' '}· accruing {fmt(p.accrued0 ?? 0n, vp.token0.decimals, showDecs(vp.token0.decimals))} {vp.token0.symbol} · {fmt(p.accrued1 ?? 0n, vp.token1.decimals, showDecs(vp.token1.decimals))} {vp.token1.symbol}
                          </span>
                        )}
                        {p.cumulativeRewards > 0n && (
                          <span title="UP emissions already paid out to your wallet, at claims, re-cuts and closes — not a balance waiting here">
                            {' '}· paid out {fmt(p.cumulativeRewards, 18, 4)} UP
                          </span>
                        )}
                        {p.pendingUp > 0n && (
                          <span title="UP accruing in the gauge right now: it reaches you at the next claim, re-cut or close">
                            {' '}· pending {fmt(p.pendingUp, 18, 4)} UP
                          </span>
                        )}
                        {(() => {
                          // realised: UP earned so far, net of fee, annualised on the
                          // position's current value — a fact, not a model; needs an hour
                          // of age and a priced position to mean anything
                          const ageDays = (Date.now() / 1000 - p.depositedAt) / 86400
                          if (!upPrice || !usd || netOf == null || ageDays < 1 / 24) return null
                          const upUsd = Number(formatUnits(p.cumulativeRewards + p.pendingUp, 18)) * upPrice * netOf
                          if (upUsd <= 0) return null
                          const apr = (upUsd / usd) / ageDays * 365 * 100   // fmtApr takes a percentage
                          return (
                            <span title={`${fmtUsd(upUsd)} of UP ${netOf < 1 ? 'net of fee' : '(a performance fee charged in the past, if any, is not deducted)'} in ${ageDays < 2 ? `${Math.round(ageDays * 24)}h` : `${ageDays.toFixed(1)}d`}, on today's ${fmtUsd(usd)} — annualised. Emissions only; swap fees are collected at rebalances.`}>
                              {' '}· ≈{fmtApr(apr)} APR
                            </span>
                          )
                        })()}
                        {/* only where a dollar figure is possible: the trace behind it is a
                            handful of full-history log reads, not worth running for an
                            unpriceable pool */}
                        {amt && usd1 != null && netOf != null && (
                          <RealPnlChip p={p} vp={vp} now={v0 + v1} usd1={usd1} ethUsd={ethUsd}
                            rewardsUsdg={upPrice ? Number(formatUnits(p.cumulativeRewards + p.pendingUp, 18)) * upPrice * netOf : 0}
                            pendingUsd={p.pendingUp === 0n ? 0 : upPrice ? Number(formatUnits(p.pendingUp, 18)) * upPrice * netOf : null}
                            fig={openFigs?.get(Number(p.id))} carry={carry} />
                        )}
                        <ParkedNote id={p.id} />
                        {' '}
                        <button className="linkbtn" onClick={() => setPnlOpen(pnlOpen === pk(p) ? null : pk(p))}>
                          {pnlOpen === pk(p) ? 'Hide PnL' : 'PnL'}
                        </button>
                        {p.strategy === STRATEGY_SPOT && <>{' · '}<a href={route(`/app/${vp.poolId}/replay/${p.id}`)} onClick={carry}>Replay</a></>}
                        {p.ranges && (
                          <>
                            {' · '}
                            <button className="linkbtn" onClick={() => setRangesOpen(rangesOpen === pk(p) ? null : pk(p))}>
                              {rangesOpen === pk(p) ? 'Hide ranges' : `${p.ranges.length} range${p.ranges.length === 1 ? '' : 's'}`}
                            </button>
                          </>
                        )}
                      </span>
                    </div>
                    {p.depositedAt > 0 && <div className="dim opened">Position opened {since(p.depositedAt)} ago</div>}
                    {p.ranges && rangesOpen === pk(p) && st && (
                      // the group's ranges one by one: band, share of the group's value, stake
                      <div className="rangelist">
                        {p.ranges.map((r, i) => {
                          const a = r.liquidity !== undefined ? positionAmounts(r.liquidity, st.tick, r.lower, r.upper) : null
                          const val = a ? (a.amount0 / 10 ** vp.token0.decimals) * price + a.amount1 / 10 ** vp.token1.decimals : null
                          const share = val != null && v0 + v1 > 0 ? (val / (v0 + v1)) * 100 : null
                          const holds = st.tick >= r.lower && st.tick < r.upper
                          const lo = shownPrice(vp, tickToPrice(r.lower, vp.token0.decimals, vp.token1.decimals))
                          const hi = shownPrice(vp, tickToPrice(r.upper, vp.token0.decimals, vp.token1.decimals))
                          const [plo, phi] = [Math.min(lo, hi), Math.max(lo, hi)]
                          const tail = r.weightBps === 0
                          return (
                            <div key={String(r.tokenId)} className="rangerow">
                              <span className="pid">#{String(r.tokenId)}</span>
                              <span>{tail ? 'tail' : p.strategy === STRATEGY_CURVE ? (i === 0 ? 'core' : `shell ${i + 1}`) : p.strategy === STRATEGY_BIDASK
                                ? (p.ranges!.filter((x) => x.weightBps !== 0).length === 2 ? ((i === 0) !== quoteInToken0(vp) ? 'bid' : 'ask') : holds ? 'flank' : (r.upper <= st.tick) !== quoteInToken0(vp) ? 'bid' : 'ask')
                                : 'order'}</span>
                              <span className="dim">{plo.toLocaleString(undefined, { maximumFractionDigits: pricePrecision(plo) })} – {phi.toLocaleString(undefined, { maximumFractionDigits: pricePrecision(phi) })}</span>
                              <span className={holds ? 'ok' : 'dim'}>{holds ? 'Holds the price' : (st.tick < r.lower) !== quoteInToken0(vp) ? 'Above the price' : 'Below the price'}</span>
                              <span className="dim">{share != null ? `${share.toFixed(0)}% of value` : '…'}{!tail && p.strategy === STRATEGY_CURVE && ` · offered ${r.weightBps / 100}%`}</span>
                              {vp.gauged && (r.staked ? <span className="chip on">Staked</span>
                                : choiceKnown(p) && p.stakingEnabled !== false ? <span className="chip warn" title="the gauge does not hold this range, so it earns no emissions — Stake in gauge below stakes every range">Not staked</span>
                                : null)}
                              {tail && <span className="dim" title="surplus the shape could not take at the last re-cut, parked against the price on its own side; folded back in at the next rebalance">Surplus parked by a rebalance</span>}
                            </div>
                          )
                        })}
                      </div>
                    )}
                    {pnlOpen === pk(p) && st && (netOf != null
                      ? <PnlPanel p={p} vp={vp} tick={st.tick} upPrice={upPrice} usd1={usd1} ethUsd={ethUsd} net={netOf} exitBps={charged(ownerFees, 'exitBps')}
                          fig={openFigs?.get(Number(p.id))} carry={carry} />
                      : <div className="dim">Reading the vault&apos;s fee on earnings — the PnL shows once it answers</div>
                    )}
                    {isOwner && (
                      <div className="posact">
                        {vp.gauged && !p.staked && choiceKnown(p) && p.stakingEnabled !== false && (
                          <button className="act primaryact" disabled={!!busy}
                            title="the deposit-time stake did not take; this stakes the position in the pool's gauge so it earns emissions"
                            onClick={() => run(`Staking #${p.id}`, () => sendTx({
                              ...VAULT2_TARGET, functionName: 'stakePosition', args: [p.id],
                            }))}>Stake in gauge</button>
                        )}
                        {vp.gauged && p.staked && p.stakingEnabled !== false && (
                          <button className="act" disabled={!!busy}
                            onClick={() => run(`Claiming #${p.id}`, async () => {
                              const claim = { ...VAULT2_TARGET, functionName: 'claimStakingRewards', args: [p.id] } as const
                              // the call answers what it would pay, and runs at 0 too: that would only cost gas. When it
                              // cannot be read, sendTx's own simulation says what is wrong
                              const pays = await client.simulateContract({ ...claim, account: p.owner }).then((r) => r.result as bigint, () => null)
                              if (pays === 0n) throw new Error('This claim would pay nothing right now, so nothing was sent.')
                              await sendTx(claim)
                            })}>Claim rewards</button>
                        )}
                        {vp.gauged && choiceKnown(p) && (
                          <button className="act ghosted" disabled={!!busy}
                            title={p.stakingEnabled === false
                              ? 'stakes the position in the gauge: from now it earns UP emissions and its swap fees go to the voters'
                              : 'takes the position out of the gauge now (UP earned so far is paid out): from now it keeps the pool\'s swap fees and earns no UP'}
                            onClick={() => run(p.stakingEnabled === false ? `Switching #${p.id} to emissions` : `Switching #${p.id} to fees`, () => sendTx({
                              address: VAULT2!, abi: VAULT2_WRITE_ABI, functionName: 'setStaking', args: [p.id, p.stakingEnabled === false],
                            }))}>{p.stakingEnabled === false ? 'Earn UP instead' : 'Earn fees instead'}</button>
                        )}
                        {(!vp.gauged || p.stakingEnabled === false) && (
                          // fee-lane pools have no gauge, so the only way to
                          // realise fees without a rebalance or a close is
                          // the vault's harvest (gate-2 review 2026-09-07)
                          <button className="act" disabled={!!busy}
                            title="collects the trading fees this position has earned so far, net of any fee on earnings"
                            onClick={() => run(`Claiming fees #${p.id}`, () => sendTx({
                              ...VAULT2_TARGET, functionName: 'harvest', args: [p.id],
                            }).catch((e) => { if (revertName(e) === 'NoFeesToHarvest') throw new Error('No fees to claim yet.'); throw e }))}>Claim fees</button>
                        )}
                        {!isLimit && (
                          <RebalanceNow p={p} vp={vp} busy={busy} run={run} />
                        )}
                        {!isLimit && (
                          <button className="act" disabled={!!busy}
                            onClick={() => setEditing(editing === pk(p) ? null : pk(p))}>
                            {editing === pk(p) ? 'Close' : 'Edit band'}
                          </button>
                        )}
                        {!p.ranges && !vp.unread && (
                          // adds keep the band's ratio, which is a one-range idea: a shape is
                          // grown by a second position for now (FundsFacet refuses NotSpot).
                          // Not on a pool whose token would not say its decimals: a typed amount
                          // would be sent at an assumed scale (Checker on d5555e5)
                          <button className="act" disabled={!!busy}
                            onClick={() => setAdding(adding === pk(p) ? null : pk(p))}>
                            {adding === pk(p) ? 'Close' : 'Add funds'}
                          </button>
                        )}
                        {vp.unread && p.stop && (
                          // the scale of a typed price is unknown on such a pool, so a stop cannot be
                          // set or changed here; one that exists can still be taken off
                          <button className="act ghosted" disabled={!!busy}
                            onClick={() => run(`Removing the stop on #${p.id}`, () => sendTx({ ...VAULT2_TARGET, functionName: 'setStop', args: [p.id, 0, 0] }))}>Remove stop</button>
                        )}
                        {(isLimit || p.strategy === STRATEGY_SPOT) && !vp.unread && !vp.observed && (() => {
                          // a limit order's stop sells the side it holds; a spot band's "panic sell"
                          // sells everything to the quote token once the price has fallen to it
                          const spot = !isLimit
                          const word = spot ? 'panic sell' : 'stop'
                          const inv = quoteInToken0(vp)
                          const out = spot ? (inv ? vp.token0.symbol : vp.token1.symbol) : p.sellSide ? vp.token1.symbol : vp.token0.symbol
                          const shownAt = (t: number) => { const v = shownPrice(vp, tickToPrice(t, vp.token0.decimals, vp.token1.decimals)); return v.toLocaleString(undefined, { maximumFractionDigits: pricePrecision(v) }) }
                          if (stopEdit?.key !== pk(p)) return (
                            <>
                              <button className="act ghosted" disabled={!!busy}
                                title={`${p.stop ? 'Change' : 'Set'} the price below which the keeper closes this ${spot ? 'band' : 'order'} and sells what it holds to ${out}`}
                                onClick={() => {
                                  // a new panic sell opens prefilled a tenth under the band's lower edge (the
                                  // user's price orientation) — Save is then one click; a limit's stop stays blank
                                  const edgeTick = inv ? p.tickUpper + vp.tickSpacing : p.tickLower - vp.tickSpacing
                                  const edge = shownPrice(vp, tickToPrice(edgeTick, vp.token0.decimals, vp.token1.decimals)) * 0.9
                                  const prefill = spot && !p.stop && edge > 0 ? edge.toFixed(pricePrecision(edge)) : ''
                                  // a plain decimal, never the browser's own number format: "1.511,62" would be read back as 1.51
                                  const plainAt = (tk: number) => { const v = shownPrice(vp, tickToPrice(tk, vp.token0.decimals, vp.token1.decimals)); return v.toFixed(pricePrecision(v)) }
                                  const price0 = p.stop ? plainAt(p.stop.tick) : prefill
                                  setStopEdit({ key: pk(p), price: price0, slip: p.stop ? String(p.stop.slippageBps / 100) : String(STOP_DEFAULT_BPS / 100),
                                    pct: spot ? pctText(pctUnder(edge / 0.9, Number(price0))) : '' })
                                  if (vp.venue !== 'v4') {
                                    const key = pk(p), read = ++stopFeeRead.current
                                    setStopFee({ key, fee: null })
                                    // three tries, three seconds apart, before the line that says it could not be read
                                    void (async () => {
                                      let fee: PoolFee = 'unread'
                                      for (let i = 0; i < 3 && fee === 'unread' && stopFeeRead.current === read; i++) {
                                        if (i) await new Promise((r) => setTimeout(r, 3000))
                                        fee = await fetchZapPoolState(vp).then((s) => s ? s.feePips : 'unread' as const, () => 'unread' as const)
                                      }
                                      if (stopFeeRead.current === read) setStopFee({ key, fee })
                                    })()
                                  }
                                }}>{p.stop ? `Edit ${word}` : `Set ${word}`}</button>
                              {p.stop && <button className="act ghosted" disabled={!!busy}
                                onClick={() => run(`Removing the ${word} on #${p.id}`, () => sendTx({ ...VAULT2_TARGET, functionName: 'setStop', args: [p.id, 0, 0] }))}>Remove {word}</button>}
                            </>
                          )
                          const t = stopEdit.price === '' ? null : shownPriceToTick(vp, readPrice(stopEdit.price))
                          const bps = Math.round(Number(stopEdit.slip || '0') * 100)
                          // the band's lower edge as shown, a spacing to spare: what "% under the band" is counted from
                          const bandEdge = shownPrice(vp, tickToPrice(inv ? p.tickUpper + vp.tickSpacing : p.tickLower - vp.tickSpacing, vp.token0.decimals, vp.token1.decimals))
                          // a limit order: beyond the order on its far side; a band: below it in the shown
                          // orientation (which is above it in ticks when the quote is token0)
                          const beyond = t !== null && (spot ? (inv ? t > p.tickUpper : t < p.tickLower) : p.sellSide ? t < p.tickLower : t > p.tickUpper)
                          const inRange = bps >= STOP_SLIPPAGE_MIN_BPS && bps <= STOP_SLIPPAGE_MAX_BPS
                          // up. and Uniswap V3: not saved while the allowance is not more than the pool's swap fee,
                          // nor before that fee is known (stopfee.ts)
                          const feeWhy = vp.venue === 'v4' ? null : allowanceUnderFee(bps, stopFee && stopFee.key === pk(p) ? stopFee.fee : null)
                          const ok = beyond && inRange && feeWhy === null
                          // why the button is off, said next to it — a tooltip alone left the owner
                          // guessing (2026-10-03: a panic sell typed inside the band)
                          const why = ok ? null
                            : stopEdit.price === '' ? (spot && stopEdit.pct !== '' && !pctInRange(stopEdit.pct) ? 'Its percentage must be 1 to 90' : null)
                            : t === null ? (thousandsComma(stopEdit.price) ? COMMA_LINE : 'Enter a price')
                            : !beyond ? (spot
                                ? `Below the band — its lower edge is ${shownAt(inv ? p.tickUpper : p.tickLower)}`
                                : `Beyond the order on its far side from the fill — past ${shownAt(p.sellSide ? p.tickLower : p.tickUpper)}`)
                            : !inRange ? 'The allowance is 0.1% to 10%'
                            : feeWhy || null
                          return (
                            <span className="stopedit">
                              {spot ? (
                                <>
                                  <span className="dim">Sell everything to {out} if the price falls</span>
                                  {/* the percentage and the price are one setting: typing either writes the other */}
                                  <input className="pct" value={stopEdit.pct} aria-label="percent under the band" inputMode="decimal"
                                    onChange={(e) => { const v = cleanPct(e.target.value), at = pctToPrice(bandEdge, v)
                                      // a percentage that gives no price empties the price: Save is then off, never an earlier price
                                      setStopEdit({ ...stopEdit, pct: v, price: at != null ? at.toFixed(pricePrecision(at)) : '' }) }}
                                    onBlur={() => { if (stopEdit.price !== '') setStopEdit({ ...stopEdit, pct: pctText(pctUnder(bandEdge, readPrice(stopEdit.price))) }) }} />
                                  <span className="dim">% under the band, to</span>
                                </>
                              ) : <span className="dim">Sell to {out} if the price falls to</span>}
                              <input className="price" value={stopEdit.price} placeholder="price" inputMode="decimal"
                                onChange={(e) => { const v = e.target.value; setStopEdit({ ...stopEdit, price: v, pct: spot ? pctText(pctUnder(bandEdge, readPrice(v))) : '' }) }} />
                              <span className="dim">allowing</span>
                              <input value={stopEdit.slip} inputMode="decimal" onChange={(e) => setStopEdit({ ...stopEdit, slip: e.target.value })} />
                              <span className="dim">% under the fair price</span>
                              <button className="act" disabled={!!busy || !ok} title={why ?? ''}
                                onClick={() => run(`Setting the ${word} on #${p.id}`, () => sendTx({ ...VAULT2_TARGET, functionName: 'setStop', args: [p.id, t!, bps] })
                                  .catch((e) => { const said = shapeRefusal(e); throw said ? new Error(said) : e })).then(() => setStopEdit(null))}>Save {word}</button>
                              <button className="act ghosted" disabled={!!busy} onClick={() => setStopEdit(null)}>Back</button>
                              {why && <span className="dim">{why}</span>}
                              {stopFeeNote(ownerFees) && <span className="dim">{stopFeeNote(ownerFees).trim()}</span>}
                              {ok && vp.venue === 'v4' && p.liquidity !== undefined && (
                                <StopRoom vp={vp} sell0={spot ? !inv : !!p.sellSide} bps={bps} from={p.owner}
                                  own={{ lower: p.tickLower, upper: p.tickUpper, liq: Number(p.liquidity) }} />
                              )}
                            </span>
                          )
                        })()}
                        {confirmW === pk(p)
                          ? (() => {
                            const withdrawTx = (onReceipt?: (r: TransactionReceipt) => void) => sendTx({
                                ...VAULT2_TARGET, functionName: 'withdraw', args: [p.id, false],
                              }, { from: p.owner, onReceipt }).catch((e) => {
                                // the one-minute hold after a deposit (a same-block guard) is the
                                // only refusal a withdraw can hit in normal use
                                if (revertName(e) === 'MinimumHoldTimeNotMet') throw new Error('Deposited less than a minute ago — withdrawals open one minute after a deposit. Try again shortly.')
                                throw e
                              })
                            const choices = endTokenChoices(vp, isCuratedToken, hasMarketToken, !!ZAP_V4)
                            const end = choices.find((t) => t.addr.toLowerCase() === (endTok[pk(p)] ?? '').toLowerCase()) ?? null
                            const other = end && (end.addr.toLowerCase() === vp.token0.addr.toLowerCase() ? vp.token1 : vp.token0)
                            return (
                              <>
                                {/* decided text (owner, 2026-12-06) */}
                                {choices.length > 0 && (
                                  <span className="zapoutpick">
                                    <span className="dim">Receive</span>
                                    <select value={end?.addr ?? ''} disabled={!!busy} onChange={(e) => setEndTok({ ...endTok, [pk(p)]: e.target.value })}>
                                      <option value="">Both tokens</option>
                                      {choices.map((t) => <option key={t.addr} value={t.addr}>All {t.symbol}</option>)}
                                    </select>
                                    {end && other && <span className="dim">Closes the position, then sells the {other.symbol} it pays out for {end.symbol} in this pool. You sign the withdraw and then the swap. If the swap does not go through, you keep both tokens.</span>}
                                    {!end && (vp.community || vp.observed) && <span className="dim">Single-token exits here go into {choices.map((t) => t.symbol).join(' or ')} only.</span>}
                                  </span>
                                )}
                                <button className="act danger" disabled={!!busy}
                                  onClick={() => (end
                                    ? run(`Withdrawing #${p.id}`, async (step) => {
                                        // the withdraw may have landed before a refusal: refresh either way, so the closed card goes (Checker nit on 90d8c08)
                                        try { await closeIntoOne({ vp, positionId: p.id, owner: p.owner, buy: end, withdraw: withdrawTx, step }) }
                                        finally { await refreshRef.current().catch(() => {}) }
                                      })
                                    : run(`Withdrawing #${p.id}`, () => withdrawTx())).then(() => setConfirmW(null))}>{(isLimit ? 'Confirm cancel — settles what it holds to your wallet' : 'Confirm withdraw — closes position') + (end ? ` into ${end.symbol}` : '') + closeNote(vp.poolId)}</button>
                                <button className="act ghosted" disabled={!!busy} onClick={() => setConfirmW(null)}>Back</button>
                              </>
                            )
                          })()
                          : (() => {
                            // the same confirmation either way: "into one token" opens it with the pool's
                            // quote token chosen (the dropdown there still offers the other and both)
                            const open = (into: string) => { setEndTok({ ...endTok, [pk(p)]: into }); setConfirmW(pk(p)); askExitWaived(vp.poolId) }
                            const choices = isLimit ? [] : endTokenChoices(vp, isCuratedToken, hasMarketToken, !!ZAP_V4)
                            const quote = (quoteInToken0(vp) ? vp.token0 : vp.token1).addr.toLowerCase()
                            const into = choices.find((t) => t.addr.toLowerCase() === quote) ?? choices[0]
                            return (
                              <>
                                <button className="act ghosted" disabled={!!busy} onClick={() => open('')}>{isLimit ? 'Cancel order' : 'Close position'}</button>
                                {into && <button className="act ghosted" disabled={!!busy} onClick={() => open(into.addr)}>Close into one token</button>}
                              </>
                            )
                          })()}
                      </div>
                    )}
                    {/* the outcome of a card's own action, on the card: the page-level line sits at
                        the top, out of sight when the card is what is on screen (user, 2026-09-29:
                        "I clicked rebalance now, nothing happened" — the refusal was shown up there) */}
                    {isOwner && (status || busy) && statusAt.endsWith(`#${p.id}`) && (
                      <div className={status ? 'err' : 'busy'}>{status || `${busy}…`}</div>
                    )}
                    {!isOwner && (
                      // the actions live on the card but only for the owner; a watcher
                      // otherwise sees a card with no buttons and no reason (user,
                      // 2026-09-09: "edit band is not available" in read-only view)
                      <div className="dim readonlynote">Viewing read-only · connect {short(addr)} to manage this position</div>
                    )}
                    {isOwner && editing === pk(p) && (
                      <ParamsEditor p={p} vp={vp} run={run} busy={busy} onDone={() => setEditing(null)} />
                    )}
                    {isOwner && adding === pk(p) && account && (
                      <AddFunds key={`${p.tokenId}:${account}`} p={p} vp={vp} sqrtP={st?.sqrtP} account={account} balances={balFor(vp)}
                        run={run} busy={busy} onDone={() => setAdding(null)} />
                    )}
                  </article>
                )
              })}
            </section>
          )
        })}
      </div>
      </>}

      <footer className="afoot">
        <a href={`${FACTS.scan}/address/${VAULT2}`} target="_blank" rel="noreferrer">Vault</a>
        <span className="dim">{loading ? 'Refreshing…' : 'Updates every 20s'}{isOwner ? '' : ' · read-only'}</span>
        <a href={route('/docs/terms')} {...SHIPPED_LINK}>© 2026 IBEX</a>
      </footer>
    </div>
  )
}
