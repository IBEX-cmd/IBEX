import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { formatUnits, parseUnits, toEventSelector, zeroAddress } from 'viem'
import { client, POOL_ABI, UNI_POOL_ABI } from './chain'
import {
  ERC20_ABI, fetchBandRecs, fetchDepositBase, fetchTank, fetchUpPrice,
  fetchVaultPositions, fetchZapPoolState, GAS_BANK, GAS_BANK_WRITE_ABI,
  positionAmounts, tickToPrice, VAULT, VAULT_POOLS, VAULT_WRITE_ABI,
  ZAP, ZAP_ABI, ZAP_ROUTER,
  type BandProfile, type BandRecs, type PnlBase, type PoolRecs,
  type Venue, type VaultPool, type VaultPosition,
} from './vaultdata'
import { planZap } from './zap'
import { connect, disconnect, errText, sendTx, useAccount } from './wallet'
import './ibex.css'

/** Slippage floor on the zap's swap leg. 1% is loose enough to survive a
 *  block of drift on these books and tight enough to stop a sandwich. */
const ZAP_SLIPPAGE_BPS = 100

/** topic0 of ERC-20 Transfer, derived rather than pasted as a hex literal. */
const TRANSFER_TOPIC = toEventSelector('Transfer(address,address,uint256)')

const VENUES: { id: Venue; label: string }[] = [
  { id: 'up', label: 'up.' },
  { id: 'uni', label: 'Uniswap V3' },
]

const DELAYS = [
  { s: 0, label: 'no delay' }, { s: 300, label: '5 min' }, { s: 900, label: '15 min' },
  { s: 3600, label: '1 hour' }, { s: 14400, label: '4 hours' }, { s: 86400, label: '24 hours' },
]

const fmt = (v: bigint, dec: number, places = 4) =>
  Number(formatUnits(v, dec)).toLocaleString(undefined, { maximumFractionDigits: places })

const ago = (sec: number) => {
  if (!sec) return '—'
  const d = Math.floor(Date.now() / 1000) - sec
  if (d < 3600) return `${Math.floor(d / 60)}m ago`
  if (d < 86400) return `${Math.floor(d / 3600)}h ago`
  return `${Math.floor(d / 86400)}d ago`
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`

/** Range visual: the band, the live price marker, and how much room is left
 *  on each side. Out-of-range positions show which way they fell out. */
function Range({ tick, p }: { tick: number; p: VaultPosition }) {
  const w = p.tickUpper - p.tickLower
  const lo = p.tickLower - w * 0.6, hi = p.tickUpper + w * 0.6
  const pct = (t: number) => Math.min(99, Math.max(1, ((t - lo) / (hi - lo)) * 100))
  const inRange = tick >= p.tickLower && tick < p.tickUpper
  const side = tick < p.tickLower ? 'below' : 'above'
  return (
    <div className="rangewrap">
      <div className="range">
        <div className="band" style={{ left: `${pct(p.tickLower)}%`, width: `${pct(p.tickUpper) - pct(p.tickLower)}%` }} />
        <div className={`mark ${inRange ? 'in' : 'out'}`} style={{ left: `${pct(tick)}%` }} />
      </div>
      <div className="rangemeta">
        <span className={inRange ? 'ok' : 'warn'}>{inRange ? 'in range' : `out of range (${side})`}</span>
        <span className="dim">width {(p.widthBps / 100).toFixed(2)}% · delay {p.delaySec ? `${p.delaySec / 60}m` : 'none'}</span>
      </div>
    </div>
  )
}

type Runner = (label: string, fn: () => Promise<unknown>) => Promise<boolean>

function TankCard({ tank, owner, isOwner, run, busy }: {
  tank: { balance: bigint; floor: bigint; active: boolean } | null
  owner: `0x${string}`; isOwner: boolean; run: Runner; busy: string
}) {
  const [amt, setAmt] = useState('0.002')
  if (!tank) return null
  const bal = Number(formatUnits(tank.balance, 18))
  const floor = Number(formatUnits(tank.floor, 18))
  const pct = Math.min(100, (bal / (floor * 4)) * 100)
  const topUp = () => run(`topping up ${amt} ETH`, () => sendTx({
    address: GAS_BANK, abi: GAS_BANK_WRITE_ABI, functionName: 'depositGas',
    args: [owner], value: parseUnits(amt, 18),
  }))
  return (
    <div className={`tank ${tank.active ? '' : 'empty'}`}>
      <div className="tankhead">
        <span className="lbl">Keeper gas</span>
        <span className={tank.active ? 'ok' : 'bad'}>{tank.active ? 'keeping active' : 'keeping paused'}</span>
      </div>
      <div className="tankbar"><div className="fill" style={{ width: `${pct}%` }} /></div>
      <div className="tankmeta">
        <span>{bal.toFixed(5)} ETH</span>
        <span className="dim">floor {floor.toFixed(3)} · charged per action, withdraw any time</span>
      </div>
      {isOwner && (
        <div className="tankact">
          <input value={amt} onChange={(e) => setAmt(e.target.value.trim())} inputMode="decimal" />
          <button className="act" disabled={!!busy} onClick={topUp}>Top up</button>
          <button className="act ghosted" disabled={!!busy || tank.balance === 0n}
            onClick={() => run('withdrawing tank', async () => {
              const live = await fetchTank(owner)  // displayed balance can be 20s stale
              if (live.balance === 0n) throw new Error('tank already empty')
              return sendTx({
                address: GAS_BANK, abi: GAS_BANK_WRITE_ABI, functionName: 'withdrawGas', args: [live.balance],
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
  return (
    <div className="profiles">
      {PROFILE_ORDER.map((k) => {
        const pr = recs.profiles[k]
        if (!pr) return null
        const d = DELAYS.find((x) => x.s === pr.delay_s)
        return (
          <button key={k} type="button" className={`profile ${sel === k ? 'sel' : ''}`} onClick={() => onSel(k, pr)}>
            <span className="pname">{k}</span>
            <span className={`pnet ${pr.est_net_pct_day >= 0 ? 'ok' : 'warn'}`}>
              {pr.est_net_pct_day >= 0 ? '+' : ''}{pr.est_net_pct_day.toFixed(2)}%/day est.
            </span>
            <span className="dim pmeta">
              {(pr.width_bps / 100).toFixed(1)}% wide · {d ? d.label : `${pr.delay_s}s`} delay ·{' '}
              {pr.rebal_per_day.toFixed(1)} rebal/day · {pr.in_range_pct.toFixed(0)}% in range
            </span>
          </button>
        )
      })}
    </div>
  )
}

interface Balances { eth: bigint; t0: bigint; t1: bigint }

/** New-position form. Fill one side for a single-sided deposit, both for a
 *  classic centered deposit. Approvals run first, in the same click. */
function DepositForm({ vp, account, balances, recs, recAge, expert, onExpert, run, busy, onDone }: {
  vp: VaultPool; account: `0x${string}`; balances: Balances | null
  recs: PoolRecs | null; recAge: string; expert: boolean; onExpert: (b: boolean) => void
  run: Runner; busy: string; onDone: () => void
}) {
  const [v0, setV0] = useState('')
  const [v1, setV1] = useState('')
  const [widthPct, setWidthPct] = useState('2')
  const [delay, setDelay] = useState(900)
  const [auto, setAuto] = useState(true)
  const [comp, setComp] = useState(true)
  const [profile, setProfile] = useState<string | null>(null)
  const [zapOn, setZapOn] = useState(true)
  const [pool, setPool] = useState<{ tick: number; feePips: number; liquidity: number } | null>(null)

  // the zap needs the live tick to size its swap; refresh it per pool
  useEffect(() => {
    let live = true
    setPool(null)
    if (ZAP) fetchZapPoolState(vp).then((s) => { if (live) setPool(s) })
    return () => { live = false }
  }, [vp])

  // normal mode starts on the balanced recommendation
  useEffect(() => {
    if (!expert && recs?.profiles.balanced && profile === null) {
      setProfile('balanced')
      setWidthPct((recs.profiles.balanced.width_bps / 100).toString())
      setDelay(recs.profiles.balanced.delay_s)
    }
  }, [expert, recs, profile])

  const a0 = useMemo(() => { try { return parseUnits(v0 || '0', vp.token0.decimals) } catch { return -1n } }, [v0, vp])
  const a1 = useMemo(() => { try { return parseUnits(v1 || '0', vp.token1.decimals) } catch { return -1n } }, [v1, vp])
  const widthBps = Math.round(Number(widthPct) * 100)
  const bad = a0 < 0n || a1 < 0n || (a0 === 0n && a1 === 0n) || !(widthBps >= 10 && widthBps <= 24000)

  // WETH shortfall the wallet could cover by wrapping ETH (leave dust for gas)
  const isWeth = (sym: string) => sym === 'WETH'
  const wethGap = balances && isWeth(vp.token0.symbol) && a0 > balances.t0 ? a0 - balances.t0 : 0n
  const canWrap = balances && wethGap > 0n && balances.eth > wethGap + parseUnits('0.0002', 18)

  // What the band actually needs versus what was typed. Null when the amounts
  // already fit closely enough that swapping would only burn fees.
  const plan = useMemo(() => {
    if (!ZAP || !pool || bad) return null
    try {
      return planZap({
        bal0: a0, bal1: a1, tick: pool.tick, spacing: vp.tickSpacing,
        widthBps, feePips: pool.feePips, slippageBps: ZAP_SLIPPAGE_BPS,
        liquidity: pool.liquidity,
      })
    } catch { return null }
  }, [pool, a0, a1, widthBps, vp, bad])

  const zapping = zapOn && plan !== null
  const zapTok = plan?.sellToken0 ? vp.token0 : vp.token1
  const zapGet = plan?.sellToken0 ? vp.token1 : vp.token0

  /** A zap that already went through, and the deposit legs it produced. A
   *  deposit can fail after the swap has settled — a rejected signature, a
   *  paused vault — and clicking again must not sell a second time. Keyed to
   *  the inputs, so changing them starts over honestly. */
  const zapped = useRef<{ key: string; d0: bigint; d1: bigint } | null>(null)
  const planKey = `${vp.poolId}:${a0}:${a1}:${widthBps}`

  /** Sell the slice the band doesn't need, and report what came back. The zap
   *  is handed only that slice — never the whole deposit — so the approval it
   *  holds is the smallest one that does the job. */
  const runZap = async (p: NonNullable<typeof plan>, feePips: number, deadline: bigint): Promise<[bigint, bigint]> => {
    const sell = p.sellToken0 ? vp.token0 : vp.token1
    const buy = p.sellToken0 ? vp.token1 : vp.token0
    const venue = ZAP_ROUTER[vp.venue]
    const allowance = await client.readContract({
      address: sell.addr, abi: ERC20_ABI, functionName: 'allowance', args: [account, ZAP!],
    }) as bigint
    if (allowance < p.amountIn) {
      await sendTx({ address: sell.addr, abi: ERC20_ABI, functionName: 'approve', args: [ZAP!, p.amountIn] })
    }
    const hash = await sendTx({
      address: ZAP!, abi: ZAP_ABI, functionName: 'zap',
      args: [sell.addr, buy.addr, p.amountIn, p.amountIn, venue.kind, venue.addr,
             vp.venue === 'uni' ? feePips : vp.tickSpacing, p.minOut, deadline],
    })
    // Read what the swap paid out of its own receipt. A balance delta would
    // also count anything else that landed in the same window — a keeper
    // payout, another wallet of theirs — and deposit funds they never offered.
    const rcpt = await client.getTransactionReceipt({ hash })
    const got = rcpt.logs.reduce((sum, l) => (
      l.address.toLowerCase() === buy.addr.toLowerCase() &&
      l.topics[0] === TRANSFER_TOPIC &&
      l.topics[2]?.toLowerCase().endsWith(account.slice(2).toLowerCase())
        ? sum + BigInt(l.data) : sum), 0n)
    return p.sellToken0 ? [a0 - p.amountIn, a1 + got] : [a0 + got, a1 - p.amountIn]
  }

  const submit = () => run(zapping ? 'zapping' : 'depositing', async () => {
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 1200)
    let [d0, d1] = [a0, a1]
    if (zapped.current?.key === planKey) {
      // the swap already happened; this click is only retrying the deposit
      ;({ d0, d1 } = zapped.current)
    } else if (zapping && plan) {
      // Re-price against the live tick. The displayed quote can be minutes or
      // hours old, and a stale tick sets a slippage floor that is loose in
      // exactly the direction an attacker wants.
      const now = await fetchZapPoolState(vp)
      if (!now) throw new Error('could not read the pool price — try again')
      const fresh = planZap({
        bal0: a0, bal1: a1, tick: now.tick, spacing: vp.tickSpacing,
        widthBps, feePips: now.feePips, slippageBps: ZAP_SLIPPAGE_BPS,
        liquidity: now.liquidity,
      })
      if (fresh) {
        ;[d0, d1] = await runZap(fresh, now.feePips, deadline)
        zapped.current = { key: planKey, d0, d1 }
      }
    }
    for (const [amt, tok] of [[d0, vp.token0], [d1, vp.token1]] as const) {
      if (amt <= 0n) continue
      const allowance = await client.readContract({
        address: tok.addr, abi: ERC20_ABI, functionName: 'allowance', args: [account, VAULT],
      }) as bigint
      if (allowance < amt) {
        await sendTx({ address: tok.addr, abi: ERC20_ABI, functionName: 'approve', args: [VAULT, amt] })
      }
    }
    if (d0 > 0n && d1 > 0n) {
      await sendTx({
        address: VAULT, abi: VAULT_WRITE_ABI, functionName: 'deposit',
        args: [vp.poolId, d0, d1, widthBps, BigInt(delay), auto, comp, deadline, zeroAddress],
      })
    } else {
      const tok = d0 > 0n ? vp.token0 : vp.token1
      await sendTx({
        address: VAULT, abi: VAULT_WRITE_ABI, functionName: 'depositSingleSided',
        args: [vp.poolId, tok.addr, d0 > 0n ? d0 : d1, widthBps, BigInt(delay), auto, comp, deadline, zeroAddress],
      })
    }
    zapped.current = null
    setV0(''); setV1(''); onDone()
  })

  const balRow = (tok: { symbol: string; decimals: number }, bal: bigint | undefined, set: (s: string) => void) => (
    <span className="balrow dim">
      balance {bal !== undefined ? fmt(bal, tok.decimals, tok.decimals === 6 ? 2 : 5) : '…'}
      {bal !== undefined && bal > 0n && (
        <button className="linkbtn" onClick={() => set(formatUnits(bal, tok.decimals))}>max</button>
      )}
    </span>
  )

  return (
    <div className="depform">
      <div className="formhead">
        <span className="dim">{expert ? 'set your own band' : 'recommended bands'}</span>
        <button className="linkbtn" onClick={() => onExpert(!expert)}>
          {expert ? 'simple mode' : 'expert mode'}
        </button>
      </div>
      <div className="deprow">
        <label>
          <span>{vp.token0.symbol}</span>
          <input placeholder="0.0" value={v0} onChange={(e) => setV0(e.target.value.trim())} inputMode="decimal" />
          {balRow(vp.token0, balances?.t0, setV0)}
        </label>
        <label>
          <span>{vp.token1.symbol}</span>
          <input placeholder="0.0" value={v1} onChange={(e) => setV1(e.target.value.trim())} inputMode="decimal" />
          {balRow(vp.token1, balances?.t1, setV1)}
        </label>
      </div>
      {wethGap > 0n && (
        <div className="wrapnote">
          {fmt(wethGap, 18, 6)} WETH short.{' '}
          {canWrap
            ? <button className="linkbtn" disabled={!!busy}
                onClick={() => run('wrapping ETH', () => sendTx({
                  address: vp.token0.addr, abi: ERC20_ABI, functionName: 'deposit', value: wethGap,
                }))}>wrap from ETH</button>
            : <span className="dim">not enough ETH to wrap.</span>}
        </div>
      )}
      {plan && zapTok && zapGet && (
        <div className="zapnote">
          <label className="check">
            <input type="checkbox" checked={zapOn} onChange={(e) => setZapOn(e.target.checked)} />
            balance for this band
          </label>
          <span className="dim">
            {zapOn
              ? <>swaps {fmt(plan.amountIn, zapTok.decimals, zapTok.decimals === 6 ? 2 : 5)} {zapTok.symbol}
                  {' '}→ {zapGet.symbol} first, so both sides fit. one extra signature.</>
              : <>your amounts don't match this band — the vault will refund what it can't use.</>}
          </span>
        </div>
      )}
      {!expert && recs && (
        <>
          <ProfileCards recs={recs} sel={profile}
            onSel={(k, pr) => { setProfile(k); setWidthPct((pr.width_bps / 100).toString()); setDelay(pr.delay_s) }} />
          <span className="dim recnote">estimates from recorded pool data · updated {recAge}</span>
        </>
      )}
      {!expert && !recs && (
        <span className="dim recnote">no recommendation data for this pool yet — using 2% / 15 min defaults.</span>
      )}
      {expert && (
        <div className="deprow opts">
          <label><span>width %</span>
            <input value={widthPct} onChange={(e) => { setWidthPct(e.target.value.trim()); setProfile(null) }} inputMode="decimal" /></label>
          <label><span>rebalance delay</span>
            <select value={delay} onChange={(e) => { setDelay(Number(e.target.value)); setProfile(null) }}>
              {DELAYS.map((d) => <option key={d.s} value={d.s}>{d.label}</option>)}
            </select></label>
        </div>
      )}
      <div className="deprow opts">
        <label className="check"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> auto-rebalance</label>
        <label className="check"><input type="checkbox" checked={comp} onChange={(e) => setComp(e.target.checked)} /> auto-compound</label>
      </div>
      <div className="deprow">
        <button className="act primaryact" disabled={bad || !!busy} onClick={submit}>
          {zapping ? 'Balance & deposit' : a0 > 0n && a1 > 0n ? 'Deposit both tokens' : 'Deposit single-sided'}
        </button>
        <span className="dim depnote">
          {zapping
            ? 'swaps first, then deposits both sides — two signatures plus approvals'
            : ((a0 > 0n && a1 === 0n) || (a1 > 0n && a0 === 0n)) && 'one token only — the vault places it as a single-sided band'}
        </span>
      </div>
    </div>
  )
}

/** Inline editor for an existing position's parameters. */
function ParamsEditor({ p, run, busy, onDone }: {
  p: VaultPosition; run: Runner; busy: string; onDone: () => void
}) {
  const [widthPct, setWidthPct] = useState((p.widthBps / 100).toString())
  const [delay, setDelay] = useState(p.delaySec)
  const [auto, setAuto] = useState(p.autoSnuggle)
  const [comp, setComp] = useState(p.autoCompound)
  const widthBps = Math.round(Number(widthPct) * 100)
  const bad = !(widthBps >= 10 && widthBps <= 24000)
  return (
    <div className="deprow opts editor">
      <label><span>width %</span>
        <input value={widthPct} onChange={(e) => setWidthPct(e.target.value.trim())} inputMode="decimal" /></label>
      <label><span>delay</span>
        <select value={delay} onChange={(e) => setDelay(Number(e.target.value))}>
          {DELAYS.map((d) => <option key={d.s} value={d.s}>{d.label}</option>)}
        </select></label>
      <label className="check"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> auto-rebalance</label>
      <label className="check"><input type="checkbox" checked={comp} onChange={(e) => setComp(e.target.checked)} /> auto-compound</label>
      <button className="act" disabled={bad || !!busy}
        onClick={() => run('saving parameters', () => sendTx({
          address: VAULT, abi: VAULT_WRITE_ABI, functionName: 'updateParameters',
          args: [p.tokenId, BigInt(delay), widthBps, auto, comp],
        })).then((ok) => { if (ok) onDone() })}>Save</button>
    </div>
  )
}

/** Add funds to a position that already exists, without closing it.
 *  The vault unstakes from the gauge, splits whatever rewards that releases,
 *  adds the liquidity, hands back what the band could not use, and restakes —
 *  all in one transaction. Approvals run first, in the same click. */
function AddFunds({ p, vp, account, balances, run, busy, onDone }: {
  p: VaultPosition; vp: VaultPool; account: `0x${string}`
  balances: Balances | null; run: Runner; busy: string; onDone: () => void
}) {
  const [v0, setV0] = useState('')
  const [v1, setV1] = useState('')
  const a0 = useMemo(() => { try { return parseUnits(v0 || '0', vp.token0.decimals) } catch { return -1n } }, [v0, vp])
  const a1 = useMemo(() => { try { return parseUnits(v1 || '0', vp.token1.decimals) } catch { return -1n } }, [v1, vp])
  const bad = a0 < 0n || a1 < 0n || (a0 === 0n && a1 === 0n)

  const submit = () => run(`adding to #${p.tokenId}`, async () => {
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 1200)
    for (const [amt, tok] of [[a0, vp.token0], [a1, vp.token1]] as const) {
      if (amt <= 0n) continue
      const allowance = await client.readContract({
        address: tok.addr, abi: ERC20_ABI, functionName: 'allowance', args: [account, VAULT],
      }) as bigint
      if (allowance < amt) {
        await sendTx({ address: tok.addr, abi: ERC20_ABI, functionName: 'approve', args: [VAULT, amt] })
      }
    }
    await sendTx({
      address: VAULT, abi: VAULT_WRITE_ABI, functionName: 'increaseLiquidity',
      args: [p.tokenId, a0, a1, deadline],
    })
    setV0(''); setV1(''); onDone()
  })

  const row = (tok: { symbol: string; decimals: number }, val: string,
               set: (s: string) => void, bal: bigint | undefined) => (
    <label>
      <span>{tok.symbol}</span>
      <input placeholder="0.0" value={val} inputMode="decimal"
        onChange={(e) => set(e.target.value.trim())} />
      <span className="balrow dim">
        balance {bal !== undefined ? fmt(bal, tok.decimals, tok.decimals === 6 ? 2 : 5) : '…'}
        {bal !== undefined && bal > 0n && (
          <button className="linkbtn" onClick={() => set(formatUnits(bal, tok.decimals))}>max</button>
        )}
      </span>
    </label>
  )

  return (
    <div className="deprow opts editor">
      {row(vp.token0, v0, setV0, balances?.t0)}
      {row(vp.token1, v1, setV1, balances?.t1)}
      <button className="act" disabled={bad || !!busy} onClick={submit}>Add</button>
      <span className="dim depnote">
        keeps the same band — whatever it cannot use comes straight back
      </span>
    </div>
  )
}

/** Lifetime PnL vs simply holding the deposited tokens, at today's prices.
 *  The baseline comes from the deposit transaction's own transfers, traced
 *  back through the rebalance lineage — no server, pure event reads. */
function PnlPanel({ p, vp, tick, upPrice }: {
  p: VaultPosition; vp: VaultPool; tick: number; upPrice: number | null
}) {
  const [state, setState] = useState<'loading' | 'error' | 'done'>('loading')
  const [base, setBase] = useState<PnlBase | null>(null)
  useEffect(() => {
    let dead = false
    fetchDepositBase(p.tokenId, p.owner, p.poolId)
      .then((b) => { if (!dead) { setBase(b); setState(b ? 'done' : 'error') } })
      .catch(() => { if (!dead) setState('error') })
    return () => { dead = true }
  }, [p.tokenId, p.owner])

  if (state === 'loading') return <div className="pnl dim">tracing the deposit history…</div>
  if (state === 'error' || !base) return <div className="pnl dim">couldn't trace this position's deposit.</div>
  if (p.liquidity === undefined) return <div className="pnl dim">holdings read failed — retrying…</div>

  const NET = 0.96 // 4% performance fee: the cumulative counters accrue gross
  const price = tickToPrice(tick, vp.token0.decimals, vp.token1.decimals)
  const d0 = 10 ** vp.token0.decimals, d1 = 10 ** vp.token1.decimals
  const amt = positionAmounts(p.liquidity, tick, p.tickLower, p.tickUpper)
  const held = (Number(base.amount0) / d0) * price + Number(base.amount1) / d1
  const now = (amt.amount0 / d0) * price + amt.amount1 / d1
  const rewards = upPrice ? Number(formatUnits(p.cumulativeRewards, 18)) * upPrice * NET : 0
  // fees are NOT added to the total: compounded fees already live inside the
  // position's liquidity, and the compounded-vs-paid-out split is unknowable
  // once auto-compound has been toggled — shown as an info line instead
  const feesInfo = (Number(p.cumulativeFees0) / d0) * price + Number(p.cumulativeFees1) / d1
  const total = now + rewards
  const diff = total - held
  const pct = held > 0 ? (diff / held) * 100 : 0
  const s1 = vp.token1.symbol
  return (
    <div className="pnl">
      <div>
        <span className="dim">deposited</span> {(Number(base.amount0) / d0).toFixed(4)} {vp.token0.symbol} + {(Number(base.amount1) / d1).toFixed(2)} {s1}
        <span className="dim"> · worth {held.toFixed(2)} {s1} if simply held</span>
      </div>
      <div>
        <span className="dim">position now</span> {now.toFixed(2)} {s1}
        {rewards > 0 && <><span className="dim"> · UP earned ≈</span> {rewards.toFixed(2)} {s1} <span className="dim">net of fee</span></>}
      </div>
      <div className={diff >= 0 ? 'ok' : 'warn'}>
        {diff >= 0 ? '+' : ''}{diff.toFixed(2)} {s1} ({pct >= 0 ? '+' : ''}{pct.toFixed(2)}%) vs holding, at today's prices
      </div>
      {feesInfo > 0 && (
        <div className="dim">
          lifetime trading fees ≈ {feesInfo.toFixed(2)} {s1} — compounded into the position or paid out at claim, so not re-added above
        </div>
      )}
      {!p.autoCompound && (
        <div className="dim">auto-compound is off: fees paid straight to your wallet aren't counted here.</div>
      )}
    </div>
  )
}

interface PoolState { tick: number }

export default function Ibex({ onHome }: { onHome: () => void }) {
  const params = new URLSearchParams(location.search)
  const account = useAccount()
  const [venue, setVenue] = useState<Venue>('up')
  const [addr, setAddr] = useState(params.get('a') || localStorage.getItem('ibex.addr') || '')
  const [positions, setPositions] = useState<VaultPosition[]>([])
  const [tank, setTank] = useState<{ balance: bigint; floor: bigint; active: boolean } | null>(null)
  const [balances, setBalances] = useState<Balances | null>(null)
  const [poolState, setPoolState] = useState<Record<string, PoolState>>({})
  const [recs, setRecs] = useState<BandRecs | null>(null)
  const [upPrice, setUpPrice] = useState<number | null>(null)
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState('')
  const [loading, setLoading] = useState(false)
  const [openForm, setOpenForm] = useState<string | null>(null)
  const [editing, setEditing] = useState<bigint | null>(null)
  const [adding, setAdding] = useState<bigint | null>(null)
  const [confirmW, setConfirmW] = useState<bigint | null>(null)
  const [pnlOpen, setPnlOpen] = useState<bigint | null>(null)
  const [expert, setExpertState] = useState(localStorage.getItem('ibex.mode') === 'expert')
  const setExpert = (b: boolean) => { setExpertState(b); localStorage.setItem('ibex.mode', b ? 'expert' : 'normal') }

  const valid = /^0x[a-fA-F0-9]{40}$/.test(addr)
  const isOwner = !!account && valid && addr.toLowerCase() === account.toLowerCase()
  const pools = useMemo(() => VAULT_POOLS.filter((p) => p.venue === venue), [venue])

  useEffect(() => { fetchBandRecs().then(setRecs) }, [])

  const refreshSeq = useRef(0)
  const refresh = useCallback(async () => {
    const seq = ++refreshSeq.current
    const fresh = () => seq === refreshSeq.current  // a newer refresh (e.g. post-tx) wins
    setLoading(true)
    try {
      const ps: Record<string, PoolState> = {}
      await Promise.all(VAULT_POOLS.map(async (vp) => {
        const slot0 = await client.readContract({
          address: vp.pool, abi: vp.venue === 'uni' ? UNI_POOL_ABI : POOL_ABI, functionName: 'slot0',
        })
        ps[vp.pool] = { tick: Number((slot0 as unknown as [bigint, number])[1]) }
      }))
      if (fresh()) setPoolState(ps)
      fetchUpPrice().then((v) => { if (fresh()) setUpPrice(v) }).catch(() => {})
      if (valid) {
        const [pos, tk] = await Promise.all([
          fetchVaultPositions(addr as `0x${string}`),
          fetchTank(addr as `0x${string}`),
        ])
        if (fresh()) { setPositions(pos); setTank(tk) }
      } else if (fresh()) {
        setPositions([]); setTank(null)
      }
      if (account) {
        const vp = VAULT_POOLS[0]
        const [eth, t0, t1] = await Promise.all([
          client.getBalance({ address: account }),
          client.readContract({ address: vp.token0.addr, abi: ERC20_ABI, functionName: 'balanceOf', args: [account] }) as Promise<bigint>,
          client.readContract({ address: vp.token1.addr, abi: ERC20_ABI, functionName: 'balanceOf', args: [account] }) as Promise<bigint>,
        ])
        if (fresh()) setBalances({ eth, t0, t1 })
      } else if (fresh()) setBalances(null)
      if (fresh()) setStatus('')
    } catch (e) {
      if (fresh()) setStatus(errText(e))
    } finally { if (fresh()) setLoading(false) }
  }, [addr, valid, account])

  useEffect(() => {
    refresh()
    const t = setInterval(refresh, 20000)
    return () => clearInterval(t)
  }, [refresh])

  useEffect(() => { if (valid) localStorage.setItem('ibex.addr', addr) }, [addr, valid])
  useEffect(() => { if (account) setAddr(account) }, [account])

  /** All writes funnel through here: one action at a time, errors surfaced,
   *  state refreshed after a confirmed transaction. */
  const run: Runner = async (label, fn) => {
    setBusy(label); setStatus('')
    try { await fn(); await refresh(); return true }
    catch (e) { setStatus(errText(e)); return false }
    finally { setBusy('') }
  }

  const doConnect = () => run('connecting', () => connect())

  const byPool = useMemo(() => {
    const m: Record<string, VaultPosition[]> = {}
    positions.forEach((p) => {
      const vp = VAULT_POOLS.find((v) => v.poolId.toLowerCase() === p.poolId.toLowerCase())
      if (vp) (m[vp.pool] ??= []).push(p)
    })
    return m
  }, [positions])

  const recAge = recs ? ago(recs.generated) : ''

  return (
    <div className="ibex">
      <nav className="anav">
        <button className="homelink" onClick={onHome}>← IBEX</button>
        <div className="venues">
          {VENUES.map((v) => (
            <button key={v.id} className={`vtab ${venue === v.id ? 'on' : ''}`} onClick={() => setVenue(v.id)}>
              {v.label}
            </button>
          ))}
        </div>
        <input className="addr" placeholder="your address 0x…" value={addr}
          onChange={(e) => setAddr(e.target.value.trim())} spellCheck={false} />
        {account
          ? <button className="wallet on" title="click to disconnect" onClick={() => disconnect()}>{short(account)}</button>
          : <button className="wallet" disabled={!!busy} onClick={doConnect}>Connect</button>}
      </nav>

      {busy && <div className="busy">{busy}…</div>}
      {status && <div className="err">{status}</div>}

      {valid && <TankCard tank={tank} owner={addr as `0x${string}`} isOwner={isOwner} run={run} busy={busy} />}
      {!valid && (
        <div className="hint">
          Connect your wallet — or enter any address to watch it read-only.
        </div>
      )}
      {valid && !isOwner && account && (
        <div className="hint">Viewing {short(addr)} read-only. Actions appear on your own address.</div>
      )}

      <div className="poollist">
        {pools.length === 0 && (
          <div className="empty">No {VENUES.find((v) => v.id === venue)?.label} pools approved in the vault yet.</div>
        )}
        {pools.map((vp: VaultPool) => {
          const st = poolState[vp.pool]
          const mine = byPool[vp.pool] ?? []
          const price = st ? tickToPrice(st.tick, vp.token0.decimals, vp.token1.decimals) : 0
          return (
            <section className="pool" key={vp.poolId}>
              <header className="poolhead">
                <div>
                  <b>{vp.label}</b>
                  {vp.gauged && <span className="tag">gauged</span>}
                </div>
                <div className="poolprice">
                  {st ? <>{price.toLocaleString(undefined, { maximumFractionDigits: 2 })} {vp.token1.symbol} / {vp.token0.symbol}</> : '…'}
                  <span className="dim"> · spacing {vp.tickSpacing}</span>
                  {isOwner && (
                    <button className="act newpos" disabled={!!busy}
                      onClick={() => setOpenForm(openForm === vp.poolId ? null : vp.poolId)}>
                      {openForm === vp.poolId ? 'close' : '+ new position'}
                    </button>
                  )}
                </div>
              </header>

              {isOwner && openForm === vp.poolId && account && (
                <DepositForm vp={vp} account={account} balances={balances}
                  recs={recs?.pools[vp.pool] ?? null} recAge={recAge}
                  expert={expert} onExpert={setExpert}
                  run={run} busy={busy} onDone={() => setOpenForm(null)} />
              )}

              {(!isOwner || mine.length === 0) && openForm !== vp.poolId && recs?.pools[vp.pool] && (
                <div className="teaser">
                  <span className="dim">deposit into a recommended band:</span>
                  <ProfileCards recs={recs.pools[vp.pool]} sel={null} onSel={() => {}} />
                  <span className="dim recnote">
                    estimates from recorded pool data · updated {recAge}{!isOwner && ' · connect to deposit'}
                  </span>
                </div>
              )}

              {mine.length === 0 && <div className="nopos">{valid ? 'no positions in this pool' : ''}</div>}

              {mine.map((p) => {
                const amt = st && p.liquidity
                  ? positionAmounts(p.liquidity, st.tick, p.tickLower, p.tickUpper)
                  : null
                const v0 = amt ? (amt.amount0 / 10 ** vp.token0.decimals) * price : 0
                const v1 = amt ? amt.amount1 / 10 ** vp.token1.decimals : 0
                const ratio0 = v0 + v1 > 0 ? (v0 / (v0 + v1)) * 100 : 0
                return (
                  <article className="poscard" key={String(p.tokenId)}>
                    <div className="posrow">
                      <span className="pid">#{String(p.tokenId)}</span>
                      <span className="flags">
                        {p.autoSnuggle ? <span className="chip on">auto</span> : <span className="chip">manual</span>}
                        {p.autoCompound && <span className="chip on">compound</span>}
                      </span>
                      <span className="dim">{p.rebalances} rebalance{p.rebalances === 1 ? '' : 's'} · opened {ago(p.depositedAt)}</span>
                    </div>
                    {st && <Range tick={st.tick} p={p} />}
                    <div className="holdings">
                      {amt && (
                        <span className="hold">
                          {(amt.amount0 / 10 ** vp.token0.decimals).toFixed(4)} {vp.token0.symbol}
                          <span className="dim"> + </span>
                          {(amt.amount1 / 10 ** vp.token1.decimals).toFixed(2)} {vp.token1.symbol}
                          <span className="ratio" title={`${ratio0.toFixed(0)}% ${vp.token0.symbol} / ${(100 - ratio0).toFixed(0)}% ${vp.token1.symbol} by value`}>
                            <span className="r0" style={{ width: `${ratio0}%` }} />
                          </span>
                          <span className="dim">{ratio0.toFixed(0)}/{(100 - ratio0).toFixed(0)}</span>
                        </span>
                      )}
                      <span className="dim">
                        earned {fmt(p.cumulativeFees0, vp.token0.decimals, 5)} {vp.token0.symbol} ·{' '}
                        {fmt(p.cumulativeFees1, vp.token1.decimals, 2)} {vp.token1.symbol}
                        {p.cumulativeRewards > 0n && <> · {fmt(p.cumulativeRewards, 18, 2)} UP</>}
                        <button className="linkbtn" onClick={() => setPnlOpen(pnlOpen === p.tokenId ? null : p.tokenId)}>
                          {pnlOpen === p.tokenId ? 'hide PnL' : 'PnL'}
                        </button>
                      </span>
                    </div>
                    {pnlOpen === p.tokenId && st && (
                      <PnlPanel p={p} vp={vp} tick={st.tick} upPrice={upPrice} />
                    )}
                    {isOwner && (
                      <div className="posact">
                        {vp.gauged && (
                          <button className="act" disabled={!!busy}
                            onClick={() => run(`claiming #${p.tokenId}`, () => sendTx({
                              address: VAULT, abi: VAULT_WRITE_ABI, functionName: 'claimStakingRewards', args: [p.tokenId],
                            }))}>Claim rewards</button>
                        )}
                        <button className="act" disabled={!!busy}
                          onClick={() => run(`rebalancing #${p.tokenId}`, () => sendTx({
                            address: VAULT, abi: VAULT_WRITE_ABI, functionName: 'manualSnuggle', args: [p.tokenId],
                          }))}>Rebalance now</button>
                        <button className="act" disabled={!!busy}
                          onClick={() => setEditing(editing === p.tokenId ? null : p.tokenId)}>
                          {editing === p.tokenId ? 'close' : 'Edit band'}
                        </button>
                        <button className="act" disabled={!!busy}
                          onClick={() => setAdding(adding === p.tokenId ? null : p.tokenId)}>
                          {adding === p.tokenId ? 'close' : 'Add funds'}
                        </button>
                        {confirmW === p.tokenId
                          ? <button className="act danger" disabled={!!busy}
                              onClick={() => run(`withdrawing #${p.tokenId}`, () => sendTx({
                                address: VAULT, abi: VAULT_WRITE_ABI, functionName: 'withdraw', args: [p.tokenId, false],
                              })).then(() => setConfirmW(null))}>Confirm withdraw — closes position</button>
                          : <button className="act ghosted" disabled={!!busy}
                              onClick={() => setConfirmW(p.tokenId)}>Close position</button>}
                      </div>
                    )}
                    {isOwner && editing === p.tokenId && (
                      <ParamsEditor p={p} run={run} busy={busy} onDone={() => setEditing(null)} />
                    )}
                    {isOwner && adding === p.tokenId && account && (
                      <AddFunds p={p} vp={vp} account={account} balances={balances}
                        run={run} busy={busy} onDone={() => setAdding(null)} />
                    )}
                  </article>
                )
              })}
            </section>
          )
        })}
      </div>

      <footer className="afoot">
        <a href={`https://robinhoodchain.blockscout.com/address/${VAULT}`} target="_blank" rel="noreferrer">vault</a>
        <span className="dim">{loading ? 'refreshing…' : 'updates every 20s'}{isOwner ? '' : ' · read-only'}</span>
      </footer>
    </div>
  )
}
