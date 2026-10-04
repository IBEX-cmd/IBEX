import { useCallback, useEffect, useState } from 'react'
import { formatUnits } from 'viem'
import {
  client, ERC20_ABI, GAUGE_ABI, MANAGED_POOLS, NFPM_ABI, POOL_ABI, UNI_NFPM,
  UNI_POOL_ABI, UP_NFPM, UP_TOKEN, USDG, WETH, type ManagedPool,
} from './chain'
import { lsGet, lsSet } from './Ibex'
import './App.css'

interface Position { tokenId: bigint; tickLower: number; tickUpper: number; liquidity: bigint; staked: boolean; earned?: bigint }
interface PoolView { mp: ManagedPool; tick: number; spacing: number; positions: Position[] }
interface WalletView { eth: bigint; weth: bigint; usdg: bigint; up: bigint }

// token addresses per pool for the owned-NFT pair filter
const YARD = '0xE3FA12dA7fa026B21817f16622E8AE48fA785166'
const NVDA = '0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC'
const AAPL = '0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9'
const STONK = '0xe934e36A439C94017B64a3FecE66AF12099aBF50'
const CASHCAT = '0x020bfC650A365f8BB26819deAAbF3E21291018b4'
const POOL_TOKENS: Record<string, [string, string]> = {
  '0x16679e2ac1A798865eCf1c1639e67693ddB1C220': [WETH.toLowerCase(), USDG.toLowerCase()],
  '0x23D641FeCcD207E8794c593e8240444A0674C4Ba': [WETH.toLowerCase(), UP_TOKEN.toLowerCase()],
  '0xEbc250ae14467403029D4943CA4ad4B53B511f34': [WETH.toLowerCase(), YARD.toLowerCase()],
  '0x18A5aF4E442F8be68968Cc1f00D537F8af2D12Cd': [USDG.toLowerCase(), NVDA.toLowerCase()],
  '0x19D55ABa3E5d2C389B7011c634725136dFDcaE33': [USDG.toLowerCase(), AAPL.toLowerCase()],
  '0xB11ba9a4d345434c25d625C076f23Ad14abC6B3c': [WETH.toLowerCase(), STONK.toLowerCase()],
  '0x52e65B17fB6E5BA00Ed806f37Afcd2DaA50271Ca': [WETH.toLowerCase(), USDG.toLowerCase()],
  '0xA70fc67C9F69da90B63a0e4C05D229954574E313': [CASHCAT.toLowerCase(), WETH.toLowerCase()],
}

const tickToPrice = (tick: number, dec0: number, dec1: number) =>
  Math.pow(1.0001, tick) * Math.pow(10, dec0 - dec1)

const MAX_OWNED = 25  // cap enumeration; a keeper wallet holds few NFTs

async function fetchPool(mp: ManagedPool, wallet?: `0x${string}`): Promise<PoolView> {
  const abi = mp.venue === 'univ3' ? UNI_POOL_ABI : POOL_ABI
  const [slot0, spacing] = await client.multicall({
    contracts: [
      { address: mp.pool, abi, functionName: 'slot0' },
      { address: mp.pool, abi, functionName: 'tickSpacing' },
    ],
    allowFailure: false,
  })
  const tick = Number((slot0 as unknown as [bigint, number])[1])
  const positions: Position[] = []
  if (wallet) {
    const nfpm = mp.venue === 'slipstream' ? UP_NFPM : UNI_NFPM
    if (mp.venue === 'slipstream' && mp.gauge) {
      const staked = (await client.readContract({ address: mp.gauge, abi: GAUGE_ABI, functionName: 'stakedValues', args: [wallet] })) as bigint[]
      if (staked.length) {
        const rows = await client.multicall({
          contracts: staked.flatMap((id) => [
            { address: nfpm, abi: NFPM_ABI, functionName: 'positions', args: [id] } as const,
            { address: mp.gauge!, abi: GAUGE_ABI, functionName: 'earned', args: [wallet, id] } as const,
          ]),
          allowFailure: false,
        })
        staked.forEach((id, i) => {
          const p = rows[i * 2] as readonly unknown[]
          positions.push({ tokenId: id, tickLower: Number(p[5]), tickUpper: Number(p[6]), liquidity: p[7] as bigint, staked: true, earned: rows[i * 2 + 1] as bigint })
        })
      }
    }
    const n = (await client.readContract({ address: nfpm, abi: NFPM_ABI, functionName: 'balanceOf', args: [wallet] })) as bigint
    const count = Number(n > BigInt(MAX_OWNED) ? BigInt(MAX_OWNED) : n)
    if (count > 0) {
      const ids = (await client.multicall({
        contracts: Array.from({ length: count }, (_, i) => ({
          address: nfpm, abi: NFPM_ABI, functionName: 'tokenOfOwnerByIndex', args: [wallet, BigInt(i)] } as const)),
        allowFailure: false,
      })) as bigint[]
      const rows = await client.multicall({
        contracts: ids.map((id) => ({ address: nfpm, abi: NFPM_ABI, functionName: 'positions', args: [id] } as const)),
        allowFailure: false,
      })
      ids.forEach((id, i) => {
        const p = rows[i] as readonly unknown[]
        const pair = new Set([String(p[2]).toLowerCase(), String(p[3]).toLowerCase()])
        // exact pool identity: this pool's pair AND positions()[4] key
        if (pair.has(POOL_TOKENS[mp.pool][0]) && pair.has(POOL_TOKENS[mp.pool][1]) && Number(p[4]) === mp.key)
          positions.push({ tokenId: id, tickLower: Number(p[5]), tickUpper: Number(p[6]), liquidity: p[7] as bigint, staked: false })
      })
    }
  }
  return { mp, tick, spacing: Number(spacing), positions }
}

function RangeBar({ tick, pos }: { tick: number; pos: Position }) {
  const w = pos.tickUpper - pos.tickLower
  const lo = pos.tickLower - w, hi = pos.tickUpper + w   // view window: 3x range width
  const pct = (t: number) => Math.min(98, Math.max(2, ((t - lo) / (hi - lo)) * 100))
  const inRange = tick >= pos.tickLower && tick < pos.tickUpper
  return (
    <div className="rangebar">
      <div className="band" style={{ left: `${pct(pos.tickLower)}%`, width: `${pct(pos.tickUpper) - pct(pos.tickLower)}%` }} />
      <div className={`marker ${inRange ? 'in' : 'out'}`} style={{ left: `${pct(tick)}%` }} />
    </div>
  )
}

export default function App() {
  const params = new URLSearchParams(location.search)
  const SOAK_WALLET = '0x0000000000000000000000000000000000000000'
  // || not ??: an empty string in storage (poisoned by an old build, or a
  // cleared input) must fall through to the default, not shadow it
  const [wallet, setWallet] = useState<string>(params.get('wallet') || lsGet('wallet') || SOAK_WALLET)
  const [pools, setPools] = useState<PoolView[]>([])
  const [wv, setWv] = useState<WalletView | null>(null)
  const [updated, setUpdated] = useState<string>('')
  const [err, setErr] = useState<string>('')

  const refresh = useCallback(async () => {
    try {
      const w = /^0x[a-fA-F0-9]{40}$/.test(wallet) ? (wallet as `0x${string}`) : undefined
      const pv = await Promise.all(MANAGED_POOLS.map((mp) => fetchPool(mp, mp.wallet ?? w)))
      setPools(pv)
      if (w) {
        const [eth, weth, usdg, up] = await Promise.all([
          client.getBalance({ address: w }),
          client.readContract({ address: WETH, abi: ERC20_ABI, functionName: 'balanceOf', args: [w] }),
          client.readContract({ address: USDG, abi: ERC20_ABI, functionName: 'balanceOf', args: [w] }),
          client.readContract({ address: UP_TOKEN, abi: ERC20_ABI, functionName: 'balanceOf', args: [w] }),
        ])
        setWv({ eth, weth: weth as bigint, usdg: usdg as bigint, up: up as bigint })
      } else setWv(null)
      setUpdated(new Date().toLocaleTimeString())
      setErr('')
    } catch (e) { setErr(String(e).slice(0, 140)) }
  }, [wallet])

  useEffect(() => {
    refresh()
    const t = setInterval(refresh, 15000)
    return () => clearInterval(t)
  }, [refresh])

  useEffect(() => {
    // persist only deliberate non-empty edits; a shared ?wallet= link must
    // not clobber the saved wallet, and '' must not shadow the default.
    // guarded: a browser that throws on storage landed this page on the
    // Boundary (gate 2 2026-09-17)
    if (wallet && !params.get('wallet')) lsSet('wallet', wallet)
  }, [wallet])

  return (
    <div className="app">
      <header>
        <h1>IBEX</h1>
        <span className="sub">concentrated liquidity, kept in range — Robinhood Chain</span>
        <input placeholder="bot wallet 0x…" value={wallet} onChange={(e) => setWallet(e.target.value.trim())} />
      </header>
      {err && <div className="error">{err}</div>}
      {wv && (
        <div className="walletcard">
          <span>Ξ {Number(formatUnits(wv.eth, 18)).toFixed(4)}</span>
          <span>WETH {Number(formatUnits(wv.weth, 18)).toFixed(4)}</span>
          <span>USDG {Number(formatUnits(wv.usdg, 6)).toFixed(2)}</span>
          <span>UP {Number(formatUnits(wv.up, 18)).toFixed(2)}</span>
        </div>
      )}
      <div className="pools">
        {pools.map((pv) => {
          const { mp } = pv
          const price = tickToPrice(pv.tick, mp.token0.decimals, mp.token1.decimals)
          return (
            <div className="poolcard" key={`${mp.pool}-${mp.wallet}`}>   {/* three engine entries share one pool (ultrareview 2026-10-04) */}
              <div className="poolhead">
                <b>{mp.label}</b>
                <span className="venue">{mp.venue}</span>
                <span className="price">{mp.token1.symbol} {price.toFixed(2)} / {mp.token0.symbol}</span>
                <span className="tick">tick {pv.tick} · spacing {pv.spacing}</span>
              </div>
              {pv.positions.length === 0 && <div className="nopos">no positions {wallet ? '' : '(set wallet above)'}</div>}
              {pv.positions.map((p) => (
                <div className="pos" key={String(p.tokenId)}>
                  <div className="posmeta">
                    <span>#{String(p.tokenId)}</span>
                    <span className={p.staked ? 'staked' : 'unstaked'}>{p.staked ? 'staked' : 'unstaked'}</span>
                    <span>[{p.tickLower}, {p.tickUpper})</span>
                    {p.earned !== undefined && <span className="earned">earned {Number(formatUnits(p.earned, 18)).toFixed(2)} UP</span>}
                  </div>
                  <RangeBar tick={pv.tick} pos={p} />
                </div>
              ))}
            </div>
          )
        })}
      </div>
      <footer>updated {updated || '…'} · refresh 15s · chain 4663</footer>
    </div>
  )
}
