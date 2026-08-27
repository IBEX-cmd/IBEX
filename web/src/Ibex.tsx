import { useCallback, useEffect, useMemo, useState } from 'react'
import { formatUnits } from 'viem'
import { client, POOL_ABI, UNI_POOL_ABI } from './chain'
import {
  fetchTank, fetchVaultPositions, positionAmounts, tickToPrice,
  VAULT, VAULT_POOLS, type Venue, type VaultPool, type VaultPosition,
} from './vaultdata'
import './ibex.css'

const VENUES: { id: Venue; label: string }[] = [
  { id: 'up', label: 'up.' },
  { id: 'uni', label: 'Uniswap V3' },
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

function TankCard({ tank }: { tank: { balance: bigint; floor: bigint; active: boolean } | null }) {
  if (!tank) return null
  const bal = Number(formatUnits(tank.balance, 18))
  const floor = Number(formatUnits(tank.floor, 18))
  const pct = Math.min(100, (bal / (floor * 4)) * 100)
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
    </div>
  )
}

interface PoolState { tick: number }

export default function Ibex({ onHome }: { onHome: () => void }) {
  const params = new URLSearchParams(location.search)
  const [venue, setVenue] = useState<Venue>('up')
  const [addr, setAddr] = useState(params.get('a') || localStorage.getItem('ibex.addr') || '')
  const [positions, setPositions] = useState<VaultPosition[]>([])
  const [tank, setTank] = useState<{ balance: bigint; floor: bigint; active: boolean } | null>(null)
  const [poolState, setPoolState] = useState<Record<string, PoolState>>({})
  const [status, setStatus] = useState('')
  const [loading, setLoading] = useState(false)

  const valid = /^0x[a-fA-F0-9]{40}$/.test(addr)
  const pools = useMemo(() => VAULT_POOLS.filter((p) => p.venue === venue), [venue])

  const refresh = useCallback(async () => {
    setLoading(true)
    try {
      const ps: Record<string, PoolState> = {}
      await Promise.all(VAULT_POOLS.map(async (vp) => {
        const slot0 = await client.readContract({
          address: vp.pool, abi: vp.venue === 'uni' ? UNI_POOL_ABI : POOL_ABI, functionName: 'slot0',
        })
        ps[vp.pool] = { tick: Number((slot0 as unknown as [bigint, number])[1]) }
      }))
      setPoolState(ps)
      if (valid) {
        const [pos, tk] = await Promise.all([
          fetchVaultPositions(addr as `0x${string}`),
          fetchTank(addr as `0x${string}`),
        ])
        setPositions(pos)
        setTank(tk)
      } else {
        setPositions([])
        setTank(null)
      }
      setStatus('')
    } catch (e) {
      setStatus(String(e).slice(0, 160))
    } finally { setLoading(false) }
  }, [addr, valid])

  useEffect(() => {
    refresh()
    const t = setInterval(refresh, 20000)
    return () => clearInterval(t)
  }, [refresh])

  useEffect(() => { if (valid) localStorage.setItem('ibex.addr', addr) }, [addr, valid])

  const byPool = useMemo(() => {
    const m: Record<string, VaultPosition[]> = {}
    positions.forEach((p) => {
      const vp = VAULT_POOLS.find((v) => v.poolId.toLowerCase() === p.poolId.toLowerCase())
      if (vp) (m[vp.pool] ??= []).push(p)
    })
    return m
  }, [positions])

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
      </nav>

      {status && <div className="err">{status}</div>}

      {valid && <TankCard tank={tank} />}
      {!valid && (
        <div className="hint">
          Enter an address to see its vault positions. Read-only — nothing here
          moves funds.
        </div>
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
                </div>
              </header>

              {mine.length === 0 && <div className="nopos">{valid ? 'no positions in this pool' : ''}</div>}

              {mine.map((p) => {
                const amt = st && p.liquidity
                  ? positionAmounts(p.liquidity, st.tick, p.tickLower, p.tickUpper)
                  : null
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
                        <span>
                          {(amt.amount0 / 10 ** vp.token0.decimals).toFixed(4)} {vp.token0.symbol}
                          <span className="dim"> + </span>
                          {(amt.amount1 / 10 ** vp.token1.decimals).toFixed(2)} {vp.token1.symbol}
                        </span>
                      )}
                      <span className="dim">
                        earned {fmt(p.cumulativeFees0, vp.token0.decimals, 5)} {vp.token0.symbol} ·{' '}
                        {fmt(p.cumulativeFees1, vp.token1.decimals, 2)} {vp.token1.symbol}
                        {p.cumulativeRewards > 0n && <> · {fmt(p.cumulativeRewards, 18, 2)} UP</>}
                      </span>
                    </div>
                  </article>
                )
              })}
            </section>
          )
        })}
      </div>

      <footer className="afoot">
        <a href={`https://robinhoodchain.blockscout.com/address/${VAULT}`} target="_blank" rel="noreferrer">vault</a>
        <span className="dim">{loading ? 'refreshing…' : 'updates every 20s'} · read-only</span>
      </footer>
    </div>
  )
}
