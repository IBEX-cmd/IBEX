import { useEffect, useState } from 'react'
import { isAddress, type Abi } from 'viem'
import './ibex.css'
import { Brand } from './ui'
import { client } from './chain'
import { connect, errText, hasWallet, hasWalletConnect, isUserRejection, restore, sendTx, useAccount } from './wallet'
import {
  communitySymbol, isCuratedToken, LISTING_ABI, PRICE_GAP_BLOCK_PCT, loadCommunityPools, VAULT2, VAULT_ABI, VAULT_POOLS, VENUE_ADAPTER, type V3Venue as Venue,
} from './vaultdata'

/** what the listing transaction used in the fork rehearsal of 2026-11-29 (8,704,807): growing the
 *  pool's observation ring to 360 slots is most of it */
const LISTING_GAS = 8_700_000n
const EXPLORER = 'https://robin.etherscan.io'
const ZERO = '0x0000000000000000000000000000000000000000'

const POOL_KEY_ABI = [
  { name: 'token0', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { name: 'token1', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { name: 'fee', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint24' }] },
  { name: 'tickSpacing', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'int24' }] },
] as const
const ADAPTER_ABI = [
  { name: 'getPool', type: 'function', stateMutability: 'view',
    inputs: [{ type: 'address' }, { type: 'address' }, { type: 'uint24' }], outputs: [{ type: 'address' }] },
] as const
const SYMBOL_ABI = [{ name: 'symbol', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] }] as const
/** listPool with the errors it can revert with, so a refusal reads as its name */
const LIST_ABI = [
  ...LISTING_ABI,
  ...['ListingNotOffered', 'PoolNotFound', 'PoolAlreadyListed', 'TokenRefused', 'WrongListingFee', 'ListingFeeNotPaid', 'ApprovalWithheld', 'EnforcedPause', 'Paused']
    .map((name) => ({ type: 'error', name, inputs: [] } as const)),
] as unknown as Abi

const VENUE_NAME: Record<Venue, string> = { up: 'up.', uni: 'Uniswap V3' }

/** A refusal in plain words. The names are ListingFacet's errors. */
function refusal(e: unknown): string {
  const t = errText(e)
  if (/ListingNotOffered/.test(t)) return 'Public listing is not open right now. Nothing was listed and no fee was taken.'
  if (/PoolAlreadyListed/.test(t)) return 'This pool is already listed, or was listed before and removed. A pool can be listed once.'
  if (/PoolNotFound/.test(t)) return 'The exchange has no pool for these tokens. Nothing was listed.'
  if (/TokenRefused/.test(t)) return 'One of the tokens is refused: it is not a token contract, or it is a contract the vault itself relies on.'
  if (/WrongListingFee/.test(t)) return 'The listing fee has changed. Reload the page and try again.'
  if (/ListingFeeNotPaid/.test(t)) return 'The fee could not be paid, so nothing was listed.'
  if (/ApprovalWithheld/.test(t)) return 'IBEX has blocked one of these tokens, so the public cannot list this pool.'
  if (/EnforcedPause|Paused/.test(t)) return 'The vault is paused. Listing is off until it is unpaused.'
  return t
}

interface Found {
  pool: `0x${string}`; venue: Venue; key: number
  token0: { addr: `0x${string}`; symbol: string }; token1: { addr: `0x${string}`; symbol: string }
}
type Look = { state: 'idle' } | { state: 'looking' } | { state: 'no'; why: string } | { state: 'found'; found: Found }

/** Look a pool address up on both venues: read its two tokens, its fee tier and its tick spacing,
 *  and ask each venue's adapter (as the vault will) whether that key gives this very pool. */
async function lookUp(pool: `0x${string}`): Promise<Look> {
  try {
    if (VAULT_POOLS.some((p) => p.pool.toLowerCase() === pool.toLowerCase())) return { state: 'no', why: 'IBEX already lists this pool: it is in the table on the pools page.' }
    const p = { address: pool, abi: POOL_KEY_ABI } as const
    const [t0, t1, fee, spacing] = await client.multicall({
      contracts: [{ ...p, functionName: 'token0' }, { ...p, functionName: 'token1' }, { ...p, functionName: 'fee' }, { ...p, functionName: 'tickSpacing' }],
      allowFailure: true,
    })
    if (t0.status !== 'success' || t1.status !== 'success' || spacing.status !== 'success') {
      return { state: 'no', why: 'This address is not a pool of the up. exchange or of Uniswap V3.' }
    }
    const a = t0.result as `0x${string}`, b = t1.result as `0x${string}`
    // the vault names a pool by the venue's own key: the fee tier on Uniswap V3, the tick spacing on up.
    const tries: { venue: Venue; key: number }[] = [{ venue: 'up', key: Number(spacing.result) }]
    if (fee.status === 'success') tries.push({ venue: 'uni', key: Number(fee.result) })
    const got = await client.multicall({
      contracts: tries.map((t) => ({ address: VENUE_ADAPTER[t.venue], abi: ADAPTER_ABI, functionName: 'getPool', args: [a, b, t.key] } as const)),
      allowFailure: true,
    })
    const hit = tries.find((_, i) => got[i].status === 'success' && String(got[i].result).toLowerCase() === pool.toLowerCase())
    if (!hit) return { state: 'no', why: 'This address is not a pool of the up. exchange or of Uniswap V3.' }
    const [open, id] = await client.multicall({
      contracts: [
        { address: VAULT2, abi: LISTING_ABI, functionName: 'listingVenue', args: [VENUE_ADAPTER[hit.venue]] },
        { address: VAULT2, abi: LISTING_ABI, functionName: 'poolIdOf', args: [VENUE_ADAPTER[hit.venue], pool] },
      ],
      allowFailure: false,
    })
    if (!open[0]) return { state: 'no', why: `Pools of ${VENUE_NAME[hit.venue]} cannot be listed by the public.` }
    const cfg = await client.readContract({ address: VAULT2, abi: VAULT_ABI, functionName: 'approvedPools', args: [id] })
    if (String(cfg[0]).toLowerCase() !== ZERO) return { state: 'no', why: 'This pool is already listed, or was listed before and removed. A pool can be listed once.' }
    const syms = await client.multicall({
      contracts: [a, b].map((t) => ({ address: t, abi: SYMBOL_ABI, functionName: 'symbol' } as const)),
      allowFailure: true,
    })
    const name = (t: `0x${string}`, i: number) => {
      const curated = VAULT_POOLS.flatMap((v) => [v.token0, v.token1]).find((k) => k.addr.toLowerCase() === t.toLowerCase())
      return curated?.symbol ?? communitySymbol(t, syms[i].status === 'success' ? syms[i].result : '').symbol
    }
    return { state: 'found', found: { pool, venue: hit.venue, key: hit.key, token0: { addr: a, symbol: name(a, 0) }, token1: { addr: b, symbol: name(b, 1) } } }
  } catch {
    return { state: 'no', why: 'The chain did not answer. Try again in a moment.' }
  }
}

const fmtEth = (wei: bigint) => {
  const v = Number(wei) / 1e18
  return v >= 0.001 ? v.toFixed(4).replace(/0+$/, '').replace(/\.$/, '') : v.toPrecision(2)
}

/** "List a pool": anyone lists a pool of the up. exchange or Uniswap V3 through ListingFacet.listPool.
 *  The page offers nothing while the vault says listing is closed. */
export default function ListPool({ onHome, onBoard, onOpen }: { onHome: () => void; onBoard: () => void; onOpen: (poolId: string) => void }) {
  const account = useAccount()
  const [terms, setTerms] = useState<{ open: boolean; fee: bigint; gasPrice: bigint | null } | null | 'failed'>(null)
  const [addr, setAddr] = useState('')
  const [look, setLook] = useState<Look>({ state: 'idle' })
  const [ack, setAck] = useState(false)
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [done, setDone] = useState<string | null>(null)

  useEffect(() => { restore() }, [])
  useEffect(() => {
    let live = true
    ;(async () => {
      try {
        const [open, fee] = await client.multicall({
          contracts: [
            { address: VAULT2, abi: LISTING_ABI, functionName: 'listingOpen' },
            { address: VAULT2, abi: LISTING_ABI, functionName: 'listingFee' },
          ],
          allowFailure: false,
        })
        const gasPrice = await client.getGasPrice().catch(() => null)
        // what THIS wallet must send, where the vault answers that; the general fee otherwise
        const mine = account
          ? await client.readContract({ address: VAULT2, abi: LISTING_ABI, functionName: 'listingFeeFor', args: [account] }).catch(() => fee)
          : fee
        if (live) setTerms({ open, fee: mine, gasPrice })
      } catch { if (live) setTerms('failed') }
    })()
    return () => { live = false }
  }, [account])
  // a pasted address is looked up at once; the answer of an address since replaced is dropped
  useEffect(() => {
    setAck(false); setErr('')
    if (!isAddress(addr)) { setLook({ state: 'idle' }); return }
    let live = true
    setLook({ state: 'looking' })
    lookUp(addr as `0x${string}`).then((l) => { if (live) setLook(l) })
    return () => { live = false }
  }, [addr])

  const found = look.state === 'found' ? look.found : null
  const list = async () => {
    if (!found || terms === null || terms === 'failed' || !terms.open) return
    setErr(''); setBusy('Confirm in your wallet')
    try {
      await sendTx({
        address: VAULT2, abi: LIST_ABI, functionName: 'listPool',
        args: [VENUE_ADAPTER[found.venue], found.token0.addr, found.token1.addr, found.key], value: terms.fee,
      }, { onSent: () => setBusy('Listing: waiting for the chain') })
      const id = await client.readContract({ address: VAULT2, abi: LISTING_ABI, functionName: 'poolIdOf', args: [VENUE_ADAPTER[found.venue], found.pool] })
      await loadCommunityPools(true)
      setDone(id)
    } catch (e) {
      if (!isUserRejection(e)) setErr(refusal(e))
    } finally { setBusy('') }
  }
  const doConnect = async (kind: 'injected' | 'walletconnect') => {
    setErr('')
    try { await connect(kind) } catch (e) { if (!isUserRejection(e)) setErr(errText(e)) }
  }

  return (
    <div className="ibex">
      <nav className="anav boardnav">
        <Brand onHome={onHome} />
        <div className="boardlinks">
          <a href="#/pools" onClick={(e) => { e.preventDefault(); onBoard() }}>← All pools</a>
          <a href="#/docs">Docs</a>
        </div>
      </nav>

      <header className="boardhead">
        <h1>List a pool</h1>
        {/* said only while the vault says listing is open: closed, it would read as an offer */}
        {terms !== null && terms !== 'failed' && terms.open && (
          <p className="dim">
            Anyone can list a pool of the up. exchange or of Uniswap V3. It appears under Community pools at once and
            anyone can deposit into it. IBEX does not review it.
          </p>
        )}
      </header>

      {terms === null ? <p className="dim listnote">Loading…</p>
        : terms === 'failed' ? <p className="warn listnote">The chain did not answer, so this page cannot say whether listing is open. Reload to try again.</p>
        : !terms.open ? <p className="listnote">Public listing is not open at the moment.</p>
        : done ? (
          <p className="ok suggestdone">
            Listed. The pool is under Community pools now.{' '}
            <button className="linkbtn" onClick={() => onOpen(done)}>Open the pool</button>
          </p>
        ) : (
          <div className="suggest">
            <ul className="listterms">
              <li><b>Fee: {fmtEth(terms.fee)} ETH</b>, paid to IBEX&apos;s treasury when the pool is listed. It is not refunded.</li>
              <li>
                <b>Gas: about {(Number(LISTING_GAS) / 1e6).toFixed(1)} million</b>
                {terms.gasPrice != null && <>, roughly {fmtEth(terms.gasPrice * LISTING_GAS)} ETH at the current gas price</>}.
                Most of it enlarges the pool&apos;s price history, which the vault needs to price deposits.
              </li>
              <li>A pool can be listed once. IBEX can remove a listed pool; a position in a removed pool can still be withdrawn.</li>
              <li>A pool created less than five minutes ago takes no deposit until it is five minutes old.</li>
              <li>Tokens with a tax on buys work. A token that taxes every transfer, or transfers between wallets, does not: deposits into its pool fail.</li>
              <li>A token that refuses to be transferred can lock depositors&apos; funds in its pool. IBEX can remove such a pool but cannot recover what is locked.</li>
              <li>The site takes no deposit into a pool whose price is {PRICE_GAP_BLOCK_PCT}% or more away from the market price of its tokens, where it has one to compare with.</li>
              <li>In a small pool one trader can move the price and hold it there. Depositors with automatic rebalancing can lose money that way; the fewer depositors a pool has, the cheaper it is to do.</li>
              <li>On the up. exchange, a pool with a live gauge earns UP emissions from the start.</li>
            </ul>
            <label>
              <span>Pool contract address</span>
              <input className="addr" value={addr} onChange={(e) => setAddr(e.target.value.trim())}
                placeholder="0x…" spellCheck={false} autoComplete="off" />
              {addr && !isAddress(addr) && <small className="warn">{/^0x[0-9a-fA-F]{64}$/.test(addr)
                ? 'This looks like a Uniswap V4 pool id. Only pools of the up. exchange and of Uniswap V3 can be listed.'
                : 'This is not a valid address.'}</small>}
              {look.state === 'looking' && <small className="dim">looking the pool up…</small>}
              {look.state === 'no' && <small className="warn">{look.why}</small>}
            </label>
            {found && (
              <div className="listfound">
                <p><b>{found.token0.symbol} / {found.token1.symbol}</b> on {VENUE_NAME[found.venue]}
                  {found.venue === 'uni' ? ` · fee ${found.key / 10000}%` : ` · tick spacing ${found.key}`}</p>
                {[found.token0, found.token1].map((t) => (
                  <p key={t.addr} className="listtok">
                    {t.symbol}{isCuratedToken(t.addr) ? '' : ': the name the token gives itself. Nobody checked it.'}{' '}
                    <a href={`${EXPLORER}/token/${t.addr}`} target="_blank" rel="noreferrer">{t.addr}</a>
                  </p>
                ))}
                <label className="checkline">
                  <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
                  {' '}These are the tokens I mean to list, and I understand the fee is not refunded
                </label>
              </div>
            )}
            {!account ? (
              <div className="listconnect">
                {hasWallet() && <button className="act primaryact" onClick={() => doConnect('injected')}>Connect</button>}
                {hasWalletConnect() && <button className="act" onClick={() => doConnect('walletconnect')}>WalletConnect</button>}
              </div>
            ) : (
              <button className="act primaryact" disabled={!found || !ack || !!busy} onClick={list}>
                {busy || `List this pool for ${fmtEth(terms.fee)} ETH`}
              </button>
            )}
            {err && <p className="err">{err}</p>}
          </div>
        )}
    </div>
  )
}
