import './docs.css'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { client } from './chain'
import { fetchFlowFees, fetchListingState, fetchV4HookListingOpen, fetchV4ListingOpen, fetchV4ObservedListingState, READ_TANK, V4_OBSERVED_ADAPTER, ZAP_V4, type FlowFees } from './vaultdata'
import Wordmark from './Wordmark'
import { CHAIN_FACTS, FACTS, footChains, route } from './chainfacts'

const VAULT = '0xa5D95aF71BBA66b1f3B31DB657b5fA76F9c5f8Ed'
const GAS_BANK = '0x78F6e54Bd2bd433AC13Ac7eb55E7321a34C68Fa1'
const ZAP = '0x36A1B2417a9868A601673aCF2495f6AFCFCedb9f'
const V4_ADAPTER = '0x7f546657Fde42e78D2cCD03BfbA0144852680A0A'
const V4_PRICE_REF = '0x9BcE08EEb1f9dFf339F11D88153644A3D56A516d'
const V4_HOOK_ADAPTER = '0x2b45EeeF68B1c0D78321733d5321384fBe1776F2'
const V4_HOOK_FACTORY = '0xeA6270a0e8bb99F665486f27c6De8C26a32b034B'
// the third V4 adapter's caps and observer (the second build, live since 2026-12-08)
const V4_OBSERVED_CAPS = '0xDEf12EFa8cBA18657114068B80B0E6f569DE797B'
const V4_OBSERVER = '0xD3e2963E199f8332F48c4c6CF644bD3DfCCaC774'
const ADMIN = '0x0D82A65fB3436Cb9692D777452e102788ffA8c68'   // IbexAdminSatellite v6 (2026-09-07)
// V1's three (VAULT, GAS_BANK, ADMIN) are listed as closed since 2026-11-25. IBEX V2
// (2026-09-09): the diamond holds every position, meters through its own gas bank and
// is owned by satellite v8 (v7 until 2026-12-09).
const VAULT2 = '0xb5f57050a16fa7054fdf59b241f34ac99b713369'
const GAS_BANK2 = '0x3fc7de6ae883b43543a7d73896e7ea9bbb0a9341'
const ADMIN2 = '0xBA69Bec9653abFF0b3b9a458262B9dfc2934dfe3'   // IbexAdminSatellite v8 (owns the diamond since 2026-12-09, the gas bank and the zap since 2026-12-10)
const V8_SINCE = 'December 9, 2026'
const scan2 = (a: string) => `${FACTS.scan}/address/${a}`
// IBEX on Base: the Docs' second contracts table, fixed text like the first (the owner's decision of 2026-12-29: published,
// linked to Blockscout). Written by script from the launch's record and the box's chain table, never by hand.
const BASE_VAULT = '0x5403872825b44769484dBf34B32B92784d74f8D9'
const BASE_ADMIN = '0x05F539F1772D254f9f4ea0fce05723E44f51773F'
const BASE_GAS_BANK = '0x6B394d5c87D31512f810cD66799CfD07092ed57b'
const BASE_UNI_ADAPTER = '0x3A26c72Ff8e2AF53C1E77120FC405B39e7b111AB'
const BASE_V4_ADAPTER = '0xcc7D1906aEFA12E9E39C30963d706F2007fEd179'
const BASE_V4_HOOK_ADAPTER = '0x7139062dfE1d3B830512A12ab5F3253760593338'
const BASE_ZAP = '0x8A44ad74f689c611f5C67FeEF85700eCDD2c42Fa'
const BASE_ZAP_V4 = '0x0eE71a7A6F4bE53B502F1Ac6D5Eb32e700FC50A9'
const BASE_PRICE_REF = '0xf8B83F4B237fC035248DAE86f7C2acF9cb48c752'
// its links go to that chain's own explorer, from its facts; with no such chain in the table the list is not drawn
const BASE_SCAN = Object.values(CHAIN_FACTS).find((f) => f.name === 'Base')?.scan
const scanBase = (a: string) => `${BASE_SCAN}/address/${a}`

// The vault's code, read live from the diamond's loupe each time the page opens. The loupe lists
// facet ADDRESSES only, so one function each facet is known to serve names it (facetAddress), and
// any facet the page does not know (a later cut) is listed too. A static list would go stale after
// every cut (Auditor 2026-11-25: "read the source" reached only the Diamond shell).
const FACET_ROLES: [label: string, selector: `0x${string}`, name: string][] = [
  ['Deposits and withdrawals', '0x38d07436', 'PositionFacet'],                       // withdraw(uint256,bool)
  ['Adding funds and position settings', '0xe78a432f', 'FundsFacet'],                // increaseLiquidity(...)
  ['Staking, claims and harvests', '0xddc63262', 'RewardsFacet'],                    // harvest(uint256)
  ['Shapes, limit orders and stops', '0x40442617', 'StrategyFacet'],                 // setStop(uint256,int24,uint16)
  ['Keeper rebalances', '0x71dfe00d', 'KeeperFacet'],                                // executeKeeperAction(uint256,uint8)
  ['Keeper re-cuts, limit closes and stop sells', '0x7bcaa485', 'ShapeKeeperFacet'], // stopPosition(uint256)
  ['Pools, fees and brakes (admin timelock only)', '0x70897b23', 'AdminFacet'],      // setPerformanceFee(uint256)
  ['Pool listings and reward contracts (admin timelock); stake notes (anyone)', '0xc84bb287', 'AdminFacet'], // noteStake(uint256,uint256,address): its own facet after the cut, no row before it
  ['Code upgrades (admin timelock, a day of notice)', '0x1f931c1c', 'DiamondCutFacet'], // diamondCut(...)
  ['This list of facets', '0x7a0ed627', 'DiamondLoupeFacet'],                        // facets()
  ['Ownership', '0x79ba5097', 'OwnershipTwoStepFacet'],                              // acceptOwnership()
  ['Public pool listing', '0x7b48c99b', 'ListingFacet'],                             // listPool(address,address,address,uint24)
]
const LOUPE_ABI = [
  { name: 'facetAddress', type: 'function', stateMutability: 'view', inputs: [{ type: 'bytes4' }], outputs: [{ type: 'address' }] },
  { name: 'facetAddresses', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'address[]' }] },
] as const
const ZERO = '0x0000000000000000000000000000000000000000'
type FacetRow = { label: string; name: string; addr: string }

/** The vault's fees as it charges them now (fetchFlowFees: read from the vault, never a constant).
 *  The page carries both sets of terms because the switch happens on chain, at the moment a
 *  queued upgrade executes: whichever the vault answers is the one shown. */
function useVaultFees(): FlowFees | null {
  const [f, setF] = useState<FlowFees | null>(null)
  // re-read every 20 s (a page left open across a fee change must not keep the old terms);
  // a failed re-read keeps the last real answer
  useEffect(() => {
    let on = true
    const go = () => { fetchFlowFees(null).then((v) => { if (on) setF((was) => (v.known || !was ? v : was)) }) }
    go()
    const t = setInterval(go, 20_000)
    return () => { on = false; clearInterval(t) }
  }, [])
  return f
}
const pct = (bps: number) => (bps / 100).toFixed(bps % 100 ? 2 : 0)

function FeeTerms() {
  const f = useVaultFees()
  if (!f) return <p className="dim">Reading the vault&apos;s fees…</p>
  if (!f.known) return <p className="dim">The vault&apos;s fees could not be read right now, so none are stated here. Reload to try again.</p>
  if (f.entryBps === 0 && f.exitBps === 0 && f.perfBps > 0) return (
    <>
      <p>
        A <strong>{pct(f.perfBps)}% performance fee</strong> on earnings only — trading fees
        and emissions — never on principal. No deposit fee, no withdrawal fee,
        no management fee, nothing charged for claiming.
      </p>
      <p>
        <strong>When it is taken.</strong> Only at the moment earnings are
        collected, and from those earnings: when the keeper moves a band or
        re-cuts a shape, when you claim rewards, when you add funds to a band,
        and when a position is closed, withdrawn or a limit order is settled.
        Nothing is charged by the day or the month, and nothing is charged
        while fees and emissions sit uncollected in the pool or the gauge —
        which is also why the card&apos;s earned figure moves in steps. With
        compounding on, the fee comes off before the rest is folded back in. A
        quarter of it goes to your referrer if you have one; the rest to the
        treasury.
      </p>
    </>
  )
  return (
    <>
      <p>
        <strong>{pct(f.entryBps)}% on the way in, {pct(f.exitBps)}% on the way out.</strong>{' '}
        What your position earns in between — trading fees and emissions — is
        yours in full{f.perfBps > 0 ? <>, less a {pct(f.perfBps)}% performance fee on those earnings</> : <>: there is no performance fee</>}.
        No management fee, and nothing charged for claiming.
      </p>
      <p>
        <strong>The entry fee.</strong> When you deposit or add funds, {pct(f.entryBps)}% of
        what the deposit takes from your wallet is the fee and the rest goes
        into the pool. Whatever the band cannot use comes straight back to you
        and pays nothing. A deposit whose fee cannot be paid does not go
        through at all.
      </p>
      <p>
        <strong>The exit fee.</strong> When your position pays out — your own
        withdrawal, a limit order settling on fill or expiry, or a stop-loss
        sale — {pct(f.exitBps)}% of the principal it pays is taken first, and the rest goes to
        your wallet. For a stop-loss sale that is {pct(f.exitBps)}% of what the sale
        produced, after the slippage allowance you set. Earnings paid at the
        same moment are not charged.
      </p>
      <p>
        <strong>Moving a band is free.</strong> A rebalance pays neither fee:
        the funds stay in the pool. The one exception is what a re-mint cannot
        put back: if you re-centre a band yourself and part of it returns to
        your wallet, that part has left the pool and pays the exit fee (anything
        in it that came from compounded earnings does not). The same applies to
        the small remainder a curve or bid-ask re-cut hands back.
      </p>
      <p>
        <strong>No exit fee in an incident.</strong> While the vault is paused,
        or after your pool has been delisted, withdrawing is free.
      </p>
      <p>
        <strong>The limit.</strong> The contract cannot charge more than 1% on
        either side, whatever its settings say; the rates can only be changed
        through the 24-hour timelock. The fees go to the treasury.
      </p>
    </>
  )
}

function ReferralTerms() {
  const f = useVaultFees()
  if (!f) return <p className="dim">Reading the vault&apos;s fees…</p>
  // the terms below state a fee and a share: never without the vault's own answer
  if (!f.known) return <p className="dim">The vault&apos;s fees could not be read right now, so the referral terms are not stated here. Reload to try again.</p>
  if (f.perfBps === 0) return (
    <p>
      Referral rewards were paid out of the performance fee. The vault no
      longer charges one, so referrals pay nothing and the app has stopped
      offering referral links. A wallet that arrives through an existing
      link and has no referrer yet is still recorded as referred when it
      deposits, and the deposit form says so; the record has no effect on
      what anyone pays or earns.
    </p>
  )
  return (
    <>
      <p>
        Your dashboard carries a referral link of the form{' '}
        <code>ibex.farm/?ref=0x…</code>. A wallet with no referrer yet that
        opens IBEX through it and then deposits names you as its referrer. The
        vault records that once, at that deposit, and it cannot be changed
        afterwards, by you or by them; a wallet cannot refer itself, and the
        admin can clear a referrer to correct a mistake.
      </p>
      <p>
        From then on, whenever the vault collects the performance fee on one
        of their positions, it pays a share to your wallet at the same moment,
        in the same token, out of the protocol&apos;s fee. The share is 1% of
        the position&apos;s earnings, a quarter of the 4% fee, so the referred
        wallet earns exactly what it would have earned without a referrer. The
        payment is best effort: if your wallet cannot receive that token, the
        share goes to the treasury instead and nothing else is affected.
      </p>
      <p>
        The dashboard shows what the vault has recorded: who referred a wallet,
        how many wallets it referred, and what it has been paid, per token.
        The only thing held outside the chain is the address from the last
        referral link a browser opened, kept in that browser and passed along
        with its deposits; a newer link replaces an older one.
      </p>
    </>
  )
}

/** Said only while the vault itself answers that public listing is closed: the section below
 *  describes listing as it works when open. */
function ListingClosedNote() {
  const [open, setOpen] = useState<boolean | null>(null)
  useEffect(() => { fetchListingState().then(setOpen) }, [])
  return open === false ? <p><strong>Public listing is not open yet.</strong> This page describes how it works once it is.</p> : null
}

/** The two texts about who may list a Uniswap V4 pool. The page carries both because the switch
 *  happens on chain, when the vault opens that exchange to public listing; until it answers yes
 *  the page says what was true before. */
function useV4Listing(): boolean {
  const [open, setOpen] = useState(false)
  useEffect(() => { let on = true; fetchV4ListingOpen().then((y) => { if (on) setOpen(y) }); return () => { on = false } }, [])
  return open
}
function CommunityVenues() {
  return useV4Listing()
    ? <>anyone can list a pool of the up. exchange, of Uniswap V3 or of Uniswap V4, for a
      small fee in ETH that the listing page shows. It appears in its own section of the pools
      page straight away, and anyone can deposit into it.</>
    : <>anyone can list a pool of the up. exchange or of Uniswap V3, for a
      small fee in ETH that the listing page shows. It appears in its own section of the pools
      page straight away, and anyone can deposit into it. Uniswap V4 pools are listed by
      IBEX only.</>
}
/** The same for the second V4 adapter (hooks, native ETH, a fee the hook sets): its text shows only once
 *  the vault answers that its venue is open too (design_v4_second_adapter.md 14.5). */
function useV4HookListing(): boolean {
  const [open, setOpen] = useState(false)
  useEffect(() => { let on = true; fetchV4HookListingOpen().then((y) => { if (on) setOpen(y) }); return () => { on = false } }, [])
  return open
}
function useV4ObservedListing(): boolean {
  const [open, setOpen] = useState(false)
  useEffect(() => { let on = true; fetchV4ObservedListingState().then((y) => { if (on) setOpen(y === true) }); return () => { on = false } }, [])
  return open
}
function V4ListingConditions() {
  const open = useV4Listing()
  const hooks = useV4HookListing()
  const observed = useV4ObservedListing()
  // decided text (owner, 2026-12-05; design 14.5): the text once the second adapter's venue is open
  if (open && hooks) return (
    <p>
      <strong>A Uniswap V4 pool has more conditions:</strong> a fixed fee of 1% or less, or a fee
      its hook sets, and two tokens that IBEX already has a price for from the pools it chose
      itself.{' '}
      {/* decided text (owner, 2026-12-12): docs/design_no_fee_pools.md, the listing page's fee rules */}
      A pool whose swaps charge no fee cannot be listed here, and a pool with a hook only after it
      has traded and paid its liquidity.{observed && <> A pool with only one such token can be listed too: it is held to its own
      recent price, and how much it may hold is capped (see &ldquo;Uniswap V4 pools priced by their
      own trading&rdquo; in <Jump to="pools">The pools</Jump>).</>} A pool that trades ETH itself rather than WETH can be listed: IBEX holds that side
      as WETH, so deposits and withdrawals there are in WETH. One whose other token sorts below
      WETH by address cannot. A pool can have a <strong>hook</strong>, a contract somebody else
      wrote that runs on every trade and every deposit in the pool, unless the hook can act on
      withdrawals or take a cut of a deposit: those are refused. Nobody at IBEX reads a hook
      before it is listed, and its owner may be able to change it at any time. A hook can refuse
      deposits and rebalances, so a position can stay out of range for a long time, and it can
      take the swap fees or stop trading, so a position can earn nothing; it can refuse the sale of a stop or a
      panic sell, which then waits, or take part of it, within your allowance; it can make each rebalance
      use much more gas, up to about ten times a normal one, paid from your gas tank; a fee the hook sets has
      no ceiling. The pool&apos;s page says when a pool has a hook. Listing one takes
      two transactions: the first registers the pool with IBEX, the second lists it. The swap before a deposit runs in the pool itself; if
      that would move its price too far or cost too much, it runs in an up. or Uniswap V3 pool
      of the same two tokens, if IBEX lists one that is deep enough. The price
      limits are tighter there too: the app takes no deposit, and the keeper moves no band, while
      the pool&apos;s price is further from the market than half the band&apos;s width or than the
      pool&apos;s own limit, whichever is less. That limit depends on the fees of the pools
      involved: about 1% for a pool with a low fee, about 2% for a pool with a 1% fee, and never
      more than about 2.5%. A fee the hook sets counts as nothing in it, so on such a pool the
      limit is lower, about half a percent plus the fees of the pools it is compared with. If the
      market price cannot be read at all, the app and the keeper both wait.
    </p>
  )
  return open ? (
    <p>
      <strong>A Uniswap V4 pool has more conditions:</strong> it must have no hook, a fixed fee
      of 1% or less, and two tokens that IBEX already has a price for from the pools it chose
      itself; a pool that holds ETH itself rather than WETH cannot be listed.{' '}
      {/* decided text (owner, 2026-12-12), its first half: no hook is listed in this state */}
      A pool whose swaps charge no fee cannot be listed here. Listing one takes
      two transactions: the first registers the pool with IBEX, the second lists it. The swap before a deposit runs in the pool itself; if
      that would move its price too far or cost too much, it runs in an up. or Uniswap V3 pool
      of the same two tokens, if IBEX lists one that is deep enough. The price
      limits are tighter there too: the app takes no deposit, and the keeper moves no band, while
      the pool&apos;s price is further from the market than half the band&apos;s width or than the
      pool&apos;s own limit, whichever is less. That limit depends on the fees of the pools
      involved: about 1% for a pool with a low fee, about 2% for a pool with a 1% fee, and never
      more than about 2.5%. If the market price cannot be read at all, the app and the keeper both wait.
    </p>
  ) : null
}

function VaultCode() {
  const [rows, setRows] = useState<FacetRow[] | 'error' | null>(null)
  useEffect(() => {
    let on = true
    ;(async () => {
      try {
        const diamond = VAULT2 as `0x${string}`
        const res = await client.multicall({
          contracts: [
            ...FACET_ROLES.map(([, sel]) => ({ address: diamond, abi: LOUPE_ABI, functionName: 'facetAddress', args: [sel] } as const)),
            { address: diamond, abi: LOUPE_ABI, functionName: 'facetAddresses' } as const,
          ],
          allowFailure: false,
        })
        const all = res[res.length - 1] as readonly string[]
        const named: FacetRow[] = []
        FACET_ROLES.forEach(([label, , name], i) => {
          const addr = res[i] as string
          if (addr.toLowerCase() === ZERO) return                 // a function a later cut removed
          const same = named.find((r) => r.addr.toLowerCase() === addr.toLowerCase())
          if (same) { same.label += ' · ' + label; same.name += ' · ' + name } // facets merged by a later cut
          else named.push({ label, name, addr })
        })
        const known = new Set(named.map((r) => r.addr.toLowerCase()))
        const other = all.filter((a) => !known.has(a.toLowerCase())).map((a) => ({ label: 'Other facet', name: '', addr: a }))
        if (on) setRows([...named, ...other])
      } catch {
        if (on) setRows('error')
      }
    })()
    return () => { on = false }
  }, [])
  return (
    <>
      <p className="dsmall">
        The vault is a diamond: the address above holds every position and its
        storage, while its code lives in separate facets. This list is read from
        the vault itself each time the page opens, so it is always current.
      </p>
      {rows === null && <p className="dsmall">Reading the facets from the vault&hellip;</p>}
      {rows === 'error' && (
        <p className="dsmall">
          The facet list could not be read from the chain just now. Reload the
          page to try again.
        </p>
      )}
      {Array.isArray(rows) && (
        <ul className="dlinks">
          {rows.map((r) => (
            <li key={r.addr}>
              <a href={scan2(r.addr)} target="_blank" rel="noreferrer">{r.label}</a>
              <code>{r.addr}</code>
              {r.name && <span className="dsmall">{r.name}</span>}
            </li>
          ))}
        </ul>
      )}
    </>
  )
}

const CL_PRIMER = 'https://developers.uniswap.org/docs/get-started/concepts/'
  + 'liquidity-providers/concentrated-liquidity'

/** The sections, grouped for the sidebar, in reading order. The ids are the h2 ids below and the
 *  page's addresses: '#/docs/<id>' shows that section (one at a time since 2026-11-29). */
const GROUPS: [string, [string, string][]][] = [
  ['Start here', [['start', 'Start here'], ['what', 'What IBEX does'], ['base', 'IBEX on Base']]],
  ['Concepts', [['mm', 'Liquidity is market making'], ['bands', 'Bands and width'], ['snuggle', 'Not a rebalancer'], ['emissions', 'Emissions']]],
  ['Pools', [['pools', 'The pools'], ['community', 'Community pools'], ['hot', 'Hot pools']]],
  ['Using IBEX', [['deposit', 'Ways to get in'], ['guide', 'Using IBEX'], ['keeping', 'Keeping'], ['compound', 'Compounding and claiming'], ['shapes', 'Shapes (V2)'], ['agents', 'For AI agents']]],
  ['Costs', [['gas', 'Gas'], ['fees', 'Fees'], ['referrals', 'Referrals']]],
  ['Safety', [['risk', 'What it does not protect you from'], ['custody', 'Custody'], ['contracts', 'Contracts'], ['audit', 'Security review']]],
  ['Legal', [['disclaimer', 'Disclaimer'], ['terms', 'Terms and licence']]],
]
const SECTIONS: [string, string][] = GROUPS.flatMap(([, list]) => list)
const LABEL = new Map(SECTIONS)
const go = (id: string) => { location.hash = route(`/docs/${id}`) }

type Hit = { sec: string; el: HTMLElement; before: string; match: string; after: string }
/** Every place the words appear, across all sections: the hidden ones are in the page too, so
 *  their text can be read straight from it. At most 20, in page order. */
function searchDocs(q: string): Hit[] {
  const s = q.trim().toLowerCase().replace(/\s+/g, ' ')   // the text is searched with its spaces collapsed too
  if (s.length < 2) return []
  const out: Hit[] = []
  for (const sec of document.querySelectorAll<HTMLElement>('.dbody section[data-sec]')) {
    for (const el of sec.querySelectorAll<HTMLElement>('h1, h2, h3, p, li, td, figcaption')) {
      // a list item or cell that holds paragraphs is found through them, not twice
      if (el.matches('li, td') && el.querySelector('p, li')) continue
      const t = (el.textContent ?? '').replace(/\s+/g, ' ')
      const at = t.toLowerCase().indexOf(s)
      if (at < 0) continue
      const from = Math.max(0, at - 40)
      out.push({ sec: sec.dataset.sec!, el, before: (from ? '…' : '') + t.slice(from, at), match: t.slice(at, at + s.length), after: t.slice(at + s.length, at + s.length + 60) + (at + s.length + 60 < t.length ? '…' : '') })
      if (out.length >= 20) return out
    }
  }
  return out
}

/** The sidebar: a search box and the sections in groups, the open one lit. On a narrow screen
 *  the list folds under a button above the text. */
function Toc({ active }: { active: string }) {
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const hits = useMemo(() => searchDocs(q), [q])
  const show = (h: Hit) => {
    go(h.sec)
    setOpen(false)
    // after the section has been shown (and the page put back to its top)
    setTimeout(() => {
      h.el.scrollIntoView({ block: 'center' })
      h.el.classList.add('dfound')
      setTimeout(() => h.el.classList.remove('dfound'), 2500)
    }, 80)
  }
  return (
    <nav className={`dtoc${open ? ' open' : ''}`} aria-label="Sections">
      <input className="dsearch" type="search" placeholder="Search the docs" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search the docs" />
      {q.trim().length >= 2 ? (
        <div className="dhits">
          {hits.length === 0 && <span className="dnone">Nothing found for &ldquo;{q.trim()}&rdquo;</span>}
          {hits.map((h, i) => (
            <button key={i} onClick={() => show(h)}>
              <b>{LABEL.get(h.sec)}</b>
              <span>{h.before}<mark>{h.match}</mark>{h.after}</span>
            </button>
          ))}
          {hits.length === 20 && <span className="dnone">Showing the first 20 places</span>}
        </div>
      ) : (
        <>
          <button className="dtocbtn" onClick={() => setOpen(!open)} aria-expanded={open}>{LABEL.get(active)} <span>{open ? 'Hide contents' : 'Contents'}</span></button>
          <div className="dtoclist">
            {GROUPS.map(([group, list]) => (
              <div key={group} className="dgroup">
                <span>{group}</span>
                {list.map(([id, label]) => (
                  <a key={id} href={route(`/docs/${id}`)} className={active === id ? 'on' : ''} aria-current={active === id ? 'page' : undefined} onClick={() => setOpen(false)}>{label}</a>
                ))}
              </div>
            ))}
          </div>
        </>
      )}
    </nav>
  )
}

/** One section of the page; only the open one is shown, the rest stay in the page for the search. */
function Sec({ id, active, children }: { id: string, active: string, children: ReactNode }) {
  return <section data-sec={id} hidden={active !== id}>{children}</section>
}

/** A cross-reference to another section: its own address, which the hash router hands back to
 *  this page as the section to show. */
function Jump({ to, children }: { to: string, children: ReactNode }) {
  return <a href={route(`/docs/${to}`)}>{children}</a>
}

// figure colours = the product tokens (design-system.md §1.3): text, dim,
// hairline, the lime accent, the band fill the app's range bar uses
// axes and drop lines must read on the dark ground, so they sit a step above the
// page hairline (#1e2b25) rather than on it
const INK = '#e8efe9', DIM = '#8b9a92', LINE = '#4d5a54'
const GREEN = '#B9F511', GREENFILL = '#1f7a4c8c', GREY = '#3a4640'
// the page ground, for the outline that separates a marker from what it sits on
const GROUND = '#0b0f0d'
// the second token needs a colour of its own: against a single green, an empty
// bar reads as "you hold nothing" rather than "you hold all of the other one"
const SLATE = '#8fa0a8'

/** What a band is, and what you are holding at each price. Everything else on
 *  this page depends on the reader getting this one picture. */
function FigBand() {
  // [x, fraction held as WETH, state]. Each column is a FULL bar split between
  // two tokens — one colour and an absence would read as "empty", which is the
  // opposite of what holding 100% of the other token means.
  const cols: [number, number, string][] = [[120, 1, 'below the band'],
                                            [360, 0.45, 'inside the band'],
                                            [600, 0, 'above the band']]
  const H = 70, TOP = 34
  return (
    <figure className="fig">
      <svg viewBox="0 0 720 272" role="img"
           aria-label="A price band: below it you hold only WETH, inside it both tokens, above it only USDG. Only inside the band do you earn fees.">
        {/* legend */}
        <rect x={0} y={5} width={9} height={9} rx={2} fill={GREEN} opacity={0.85} />
        <text x={14} y={14} fontSize="14" fill={DIM}>WETH</text>
        <rect x={64} y={5} width={9} height={9} rx={2} fill={SLATE} />
        <text x={78} y={14} fontSize="14" fill={DIM}>USDG</text>

        {/* what you hold at each price */}
        {cols.map(([x, f]) => (
          <g key={x}>
            <rect x={x - 26} y={TOP} width={52} height={H} rx={4} fill={SLATE} />
            {f > 0 && (
              <path d={`M${x - 26} ${TOP + H * (1 - f)} h52 v${H * f - 4} a4 4 0 0 1 -4 4 h-44 a4 4 0 0 1 -4 -4 z`}
                    fill={GREEN} opacity={0.85} />
            )}
            {f > 0 && f < 1 && (
              <line x1={x - 26} y1={TOP + H * (1 - f)} x2={x + 26} y2={TOP + H * (1 - f)}
                    stroke={GROUND} strokeWidth={1.5} />
            )}
          </g>
        ))}
        <text x={120} y={120} fontSize="14" fill={DIM} textAnchor="middle">all WETH</text>
        <text x={360} y={120} fontSize="14" fill={DIM} textAnchor="middle">both</text>
        <text x={600} y={120} fontSize="14" fill={DIM} textAnchor="middle">all USDG</text>

        {/* the band — labelled above it, so nothing sits on the price line */}
        <text x={360} y={148} fontSize="14" fill={GREEN} textAnchor="middle" fontWeight="600">
          your liquidity sits here
        </text>
        <rect x={240} y={158} width={240} height={30} fill={GREENFILL} stroke={GREEN} strokeWidth={1} rx={3} />
        <line x1={40} y1={173} x2={660} y2={173} stroke={LINE} strokeWidth={1} />
        <path d="M660 173 l-7 -4 v8 z" fill={LINE} />
        <text x={666} y={178} fontSize="14" fill={DIM}>price</text>
        <line x1={240} y1={152} x2={240} y2={194} stroke={GREEN} strokeWidth={1.5} />
        <line x1={480} y1={152} x2={480} y2={194} stroke={GREEN} strokeWidth={1.5} />
        <text x={240} y={208} fontSize="14" fill={DIM} textAnchor="middle">lower</text>
        <text x={480} y={208} fontSize="14" fill={DIM} textAnchor="middle">upper</text>

        {/* markers last, so the dot is never buried under a label */}
        {cols.map(([x, , label]) => (
          <g key={label}>
            <line x1={x} y1={TOP + H + 8} x2={x} y2={158} stroke={GREY} strokeDasharray="3 3" />
            <circle cx={x} cy={173} r={4.5} fill={x === 360 ? GREEN : INK}
                    stroke={GROUND} strokeWidth={1.5} />
            <text x={x} y={238} fontSize="14" fill={x === 360 ? INK : DIM} textAnchor="middle"
                  fontWeight={x === 360 ? 600 : 400}>{label}</text>
            <text x={x} y={256} fontSize="14" fill={x === 360 ? GREEN : DIM} textAnchor="middle">
              {x === 360 ? 'earning fees' : 'earning nothing'}
            </text>
          </g>
        ))}
      </svg>
      <figcaption className="figcap">
        A band is a price floor and ceiling. Inside it you hold both tokens and
        every trade that passes through pays you. Outside it you hold one token
        — whichever the market moved away from — and earn nothing until price
        comes back or the band is moved.
      </figcaption>
    </figure>
  )
}

/** Why concentration is worth the trouble: same money, far more depth where
 *  trading actually happens. */
function FigConcentration() {
  // Both shapes are 8,280 square units — 690x12 and 138x60 — because the
  // figure claims the capital is the same, so the areas have to be. Same
  // colour too: it is the same money, only reshaped. The band gets what the
  // band figure above has — edges on the price line, and the price inside.
  const LO = 276, HI = 414, MID = 345
  return (
    <figure className="fig">
      <svg viewBox="0 0 720 250" role="img"
           aria-label="The same capital spread across all prices is shallow everywhere; concentrated into a band between a lower and an upper price it is five times deeper where price actually trades.">
        <text x={0} y={12} fontSize="14" fill={DIM}>the same money, spread across every price</text>
        {/* stops where the arrowhead starts, so the axis arrow reads the same as the band figure's */}
        <rect x={0} y={27} width={650} height={12} fill={GREEN} opacity={0.35} rx={2} />
        <line x1={0} y1={42} x2={660} y2={42} stroke={LINE} />
        <path d="M660 42 l-7 -4 v8 z" fill={LINE} />
        <text x={666} y={47} fontSize="14" fill={DIM}>price</text>
        <text x={345} y={62} fontSize="14" fill={DIM} textAnchor="middle">
          almost all of it sits at prices that never trade
        </text>

        <text x={0} y={104} fontSize="14" fill={DIM}>the same money, concentrated into a band</text>
        <rect x={LO} y={122} width={HI - LO} height={60} fill={GREEN} opacity={0.85} rx={2} />
        <line x1={0} y1={182} x2={660} y2={182} stroke={LINE} />
        <path d="M660 182 l-7 -4 v8 z" fill={LINE} />
        <text x={666} y={187} fontSize="14" fill={DIM}>price</text>
        {/* the band's edges, drawn through the axis so they read as bounds */}
        <line x1={LO} y1={116} x2={LO} y2={200} stroke={GREEN} strokeWidth={1.5} />
        <line x1={HI} y1={116} x2={HI} y2={200} stroke={GREEN} strokeWidth={1.5} />
        <text x={LO} y={216} fontSize="14" fill={DIM} textAnchor="middle">lower</text>
        <text x={HI} y={216} fontSize="14" fill={DIM} textAnchor="middle">upper</text>
        {/* where price is: inside the band, so this liquidity is the one earning */}
        <circle cx={MID} cy={182} r={4.5} fill={GREEN} stroke={GROUND} strokeWidth={1.5} />
        <text x={MID} y={240} fontSize="14" fill={GREEN} textAnchor="middle" fontWeight="600">
          five times deeper, where price actually is
        </text>
      </svg>
      <figcaption className="figcap">
        Both shapes hold the same amount of capital. Concentrating it between a
        lower and an upper price multiplies the fees it earns while price stays
        inside — and earns nothing at all once price leaves. That is the whole
        trade-off, and it is why width is the decision that matters.
      </figcaption>
    </figure>
  )
}

// shape figures: one drawing grammar for all four. A range holding both tokens is
// the band fill; a range that holds one token takes that token's colour (WETH
// above the price, USDG below it, as in the band figure). Height is depth.
const AXIS = (x0: number, x1: number, y: number) => (
  <>
    <line x1={x0} y1={y} x2={x1} y2={y} stroke={LINE} />
    <path d={`M${x1} ${y} l-7 -4 v8 z`} fill={LINE} />
  </>
)
const PRICE = (x: number, y: number, label = 'price') => (
  <>
    <circle cx={x} cy={y} r={4.5} fill={GREEN} stroke={GROUND} strokeWidth={1.5} />
    <text x={x} y={y + 20} fontSize="13" fill={DIM} textAnchor="middle">{label}</text>
  </>
)
type Kind = 'both' | 'weth' | 'usdg' | 'tail'
const RANGE = (x0: number, x1: number, y: number, h: number, kind: Kind, key?: string | number) => (
  kind === 'both'
    ? <rect key={key} x={x0} y={y - h} width={x1 - x0} height={h} fill={GREENFILL} stroke={GREEN} strokeWidth={1} rx={2} />
    : kind === 'tail'
      ? <rect key={key} x={x0} y={y - h} width={x1 - x0} height={h} fill="none" stroke={GREEN} strokeWidth={1} strokeDasharray="3 3" rx={2} opacity={0.7} />
      : <rect key={key} x={x0} y={y - h} width={x1 - x0} height={h} fill={kind === 'weth' ? GREEN : SLATE} opacity={0.85} rx={2} />
)

/** The four shapes at the moment they are minted, price in the middle of each. */
function FigShapes() {
  // a 3-shell curve with a core of width w: the depth at each level is the sum of
  // the weights of the shells holding it, divided by their widths — 50/1 + 30/2 + 20/4
  // at the core, 30/2 + 20/4 in the next ring, 20/4 outside: 70 : 20 : 5
  const W = 340, AX = 112, P = W / 2
  const panel = (i: number, title: string, body: ReactNode, note: string) => {
    const x = (i % 2) * 380, y = 48 + Math.floor(i / 2) * 192
    return (
      <g transform={`translate(${x} ${y})`}>
        <text x={0} y={0} fontSize="14" fill={INK} fontWeight="600">{title}</text>
        {body}
        {AXIS(0, W - 20, AX)}
        {PRICE(P, AX)}
        <text x={0} y={AX + 40} fontSize="13" fill={DIM}>{note}</text>
      </g>
    )
  }
  return (
    <figure className="fig">
      <svg viewBox="0 0 720 428" role="img"
           aria-label="The four shapes: a spot band is one range around the price; a curve stacks nested ranges so depth is greatest at the centre; a bid-ask is a bid below and an ask above with the price's own step empty; a limit order is one range on one side of the price.">
        <rect x={0} y={5} width={9} height={9} rx={2} fill={GREENFILL} stroke={GREEN} />
        <text x={14} y={14} fontSize="13" fill={DIM}>holds both tokens</text>
        <rect x={134} y={5} width={9} height={9} rx={2} fill={GREEN} opacity={0.85} />
        <text x={148} y={14} fontSize="13" fill={DIM}>holds WETH</text>
        <rect x={232} y={5} width={9} height={9} rx={2} fill={SLATE} />
        <text x={246} y={14} fontSize="13" fill={DIM}>holds USDG</text>
        <text x={720} y={14} fontSize="13" fill={DIM} textAnchor="end">height = depth at that price</text>

        {panel(0, 'Spot band', RANGE(P - 60, P + 60, AX, 60, 'both'),
               'one range around the price, moved when it leaves')}
        {panel(1, 'Curve (3 shells)', <>
          {RANGE(P - 80, P + 80, AX, 6, 'both', 'a')}
          {RANGE(P - 40, P + 40, AX, 21, 'both', 'b')}
          {RANGE(P - 20, P + 20, AX, 72, 'both', 'c')}
        </>, 'widths w, 2w, 4w; the core is offered half')}
        {panel(2, 'Bid-ask', <>
          {RANGE(P - 90, P - 10, AX, 50, 'usdg', 'bid')}
          {RANGE(P + 10, P + 90, AX, 50, 'weth', 'ask')}
          <text x={P - 50} y={AX - 58} fontSize="13" fill={DIM} textAnchor="middle">bid</text>
          <text x={P + 50} y={AX - 58} fontSize="13" fill={DIM} textAnchor="middle">ask</text>
        </>, "a bid below, an ask above; the price's step empty")}
        {panel(3, 'Limit order (sell)', <>
          {RANGE(P + 10, P + 90, AX, 50, 'weth', 'o')}
          <text x={P + 50} y={AX - 58} fontSize="13" fill={DIM} textAnchor="middle">sells WETH as price rises</text>
        </>, 'one side of the price; fills as the price crosses it')}
      </svg>
      <figcaption className="figcap">
        What each shape mints, with the price where it was at the deposit. A spot
        band and a curve hold both tokens and earn while the price is inside them.
        A bid-ask and a limit order are made of single-token ranges that sit beside
        the price and only start earning once it moves into them.
      </figcaption>
    </figure>
  )
}

/** How a curve is kept: the group is re-cut as a whole once the price leaves the
 *  core, centred while it still holds both tokens, hugging the price on one side
 *  once it is nearly all one token. */
function FigCurveRecut() {
  const AX = 122, W = 200
  const panel = (i: number, title: string, body: ReactNode, price: number, note: string[]) => (
    <g transform={`translate(${i * 250} 30)`}>
      <text x={0} y={0} fontSize="14" fill={INK} fontWeight="600">{title}</text>
      {body}
      {AXIS(0, W, AX)}
      {PRICE(price, AX)}
      {note.map((t, k) => <text key={k} x={0} y={AX + 44 + k * 18} fontSize="13" fill={DIM}>{t}</text>)}
    </g>
  )
  const C = 100, R = 130
  return (
    <figure className="fig">
      <svg viewBox="0 0 720 240" role="img"
           aria-label="A curve minted centred on the price; the price rises out of the core and the group is now mostly USDG; the keeper re-cuts every shell to sit just below the price, sharing its top edge, and parks the little WETH left in a tail just above it.">
        {panel(0, '1. minted centred', <>
          {RANGE(C - 80, C + 80, AX, 6, 'both', 'a')}
          {RANGE(C - 40, C + 40, AX, 21, 'both', 'b')}
          {RANGE(C - 20, C + 20, AX, 72, 'both', 'c')}
        </>, C, ['both tokens, price in the core:', 'every shell is earning'])}
        {panel(1, '2. price leaves the core', <>
          {RANGE(C - 80, C + 80, AX, 6, 'both', 'a')}
          {RANGE(C - 40, C + 40, AX, 21, 'both', 'b')}
          {RANGE(C - 20, C + 20, AX, 72, 'usdg', 'c')}
        </>, C + 30, ['the core sold its WETH on the way up;', 'the outer shells still earn, thinly'])}
        {panel(2, '3. re-cut against the price', <>
          {RANGE(R - 160, R, AX, 6, 'usdg', 'a')}
          {RANGE(R - 80, R, AX, 21, 'usdg', 'b')}
          {RANGE(R - 40, R, AX, 72, 'usdg', 'c')}
          {RANGE(R + 4, R + 40, AX, 14, 'tail', 't')}
          <text x={R + 22} y={AX - 20} fontSize="12" fill={DIM} textAnchor="middle">tail</text>
        </>, R, ['shells hug the price from below;', 'the WETH left over waits in a tail'])}
      </svg>
      <figcaption className="figcap">
        A curve is judged by its core. While the price is inside it nothing moves. Once
        the price has been outside the core for the delay, the whole group is unwound
        and minted again: centred on the five-minute average price while the smaller
        token is still at least a tenth of the group, otherwise stacked against the
        price on the side of the token it holds, deepest nearest the price. IBEX never
        swaps, so whatever the shells cannot take waits in a tail range against the
        price and is folded back in at the next re-cut. Only dust comes back to your
        wallet.
      </figcaption>
    </figure>
  )
}

/** A limit order is a band that starts empty of the price and is never moved. */
function FigLimit() {
  const cols: [number, number, string, string][] = [
    [120, 1, 'below the order', 'holding WETH, waiting'],
    [360, 0.5, 'inside the order', 'selling, earning fees'],
    [600, 0, 'through the order', 'filled: all USDG'],
  ]
  const H = 70, TOP = 30
  return (
    <figure className="fig">
      <svg viewBox="0 0 720 262" role="img"
           aria-label="A sell limit order: below it you still hold WETH and earn nothing; as the price moves through it the order sells WETH for USDG and earns fees; once the price is past it the order is filled and holds only USDG.">
        {cols.map(([x, f]) => (
          <g key={x}>
            <rect x={x - 26} y={TOP} width={52} height={H} rx={4} fill={SLATE} />
            {f > 0 && (
              <path d={`M${x - 26} ${TOP + H * (1 - f)} h52 v${H * f - 4} a4 4 0 0 1 -4 4 h-44 a4 4 0 0 1 -4 -4 z`}
                    fill={GREEN} opacity={0.85} />
            )}
            {f > 0 && f < 1 && (
              <line x1={x - 26} y1={TOP + H * (1 - f)} x2={x + 26} y2={TOP + H * (1 - f)} stroke={GROUND} strokeWidth={1.5} />
            )}
          </g>
        ))}
        <text x={360} y={144} fontSize="14" fill={GREEN} textAnchor="middle" fontWeight="600">the sell order</text>
        <rect x={240} y={154} width={240} height={30} fill={GREEN} opacity={0.5} rx={3} />
        {AXIS(40, 660, 169)}
        <text x={666} y={174} fontSize="14" fill={DIM}>price</text>
        <line x1={240} y1={148} x2={240} y2={190} stroke={GREEN} strokeWidth={1.5} />
        <line x1={480} y1={148} x2={480} y2={190} stroke={GREEN} strokeWidth={1.5} />
        <text x={240} y={204} fontSize="14" fill={DIM} textAnchor="middle">from</text>
        <text x={480} y={204} fontSize="14" fill={DIM} textAnchor="middle">to</text>
        {cols.map(([x, , label, state]) => (
          <g key={label}>
            <line x1={x} y1={TOP + H + 8} x2={x} y2={154} stroke={GREY} strokeDasharray="3 3" />
            <circle cx={x} cy={169} r={4.5} fill={x === 360 ? GREEN : INK} stroke={GROUND} strokeWidth={1.5} />
            <text x={x} y={232} fontSize="14" fill={x === 360 ? INK : DIM} textAnchor="middle" fontWeight={x === 360 ? 600 : 400}>{label}</text>
            <text x={x} y={250} fontSize="14" fill={x === 360 ? GREEN : DIM} textAnchor="middle">{state}</text>
          </g>
        ))}
      </svg>
      <figcaption className="figcap">
        A sell order placed above the price. It holds WETH until the price reaches it,
        sells a little more of it at every step through the order and is paid fees for
        each of those trades, and holds only USDG once the price is past it. A buy
        order below the price is the mirror image, in USDG. The order is never moved:
        it fills, expires, or is cancelled.
      </figcaption>
    </figure>
  )
}

export default function Docs({ onHome, scrollTo = null }: {
  onHome: () => void
  /** From '#/docs/<sectionId>': the section to show. */
  scrollTo?: string | null
}) {
  // the address names the section; anything else (or nothing) is the first one
  const active = scrollTo && LABEL.has(scrollTo) ? scrollTo : SECTIONS[0][0]
  useEffect(() => { window.scrollTo(0, 0) }, [active])
  const at = SECTIONS.findIndex(([id]) => id === active)
  const prev = SECTIONS[at - 1], next = SECTIONS[at + 1]
  return (
    <div className="docs">
      <header className="dnav">
        <a className="dtoplink" href={route('/academy')}>Video Academy</a>
        {/* the name in the middle is the way home (the i-mark beside it was removed, owner 2026-12-09) */}
        <button className="dbrand" onClick={onHome} aria-label="IBEX — home">
          <Wordmark className="dword" />
        </button>
        <a className="dlaunch" href={route('/pools')}>Launch App →</a>
      </header>

      <div className="dlayout">
      <Toc active={active} />
      <main className="dbody">
        <Sec id="start" active={active}>
        <h1>How IBEX works</h1>
        <p className="dlede">
          Everything below describes what the contracts actually do today.
          Where something is planned rather than built, it says so.
        </p>

        <h2 id="start">Start here</h2>
        <p>
          IBEX puts your liquidity in a price band on Robinhood Chain or on Base, and a keeper moves the band
          when the price leaves it. The position stays yours; you can withdraw at any time.
        </p>
        <p>
          <strong>1. Look first.</strong> Open <a href={route('/pools')}>the pools page</a>. <i>Daily return</i> is
          what a $1,000 balanced band netted per day over the recorded days, against simply holding the
          two tokens. <i>Capacity</i> is the amount you can deposit before your own size starts to cut your return.
        </p>
        <p>
          <strong>2. Try it on the past.</strong> On Robinhood Chain, open a pool and press <i>Simulate</i>.
          Pick a period, a band width and an amount, and see what that band would have done, with keeper
          gas and IBEX&apos;s fees taken off. The past is not a forecast.
        </p>
        <p>
          <strong>3. Connect and fill the gas tank.</strong> The keeper spends gas on your behalf from a
          tank you fund; 0.002 ETH is a sensible start for a band. It is yours and you can withdraw it.
          More in <Jump to="gas">Gas</Jump>.
        </p>
        <p>
          <strong>4. Pick a band and deposit.</strong> Pick one of the profiles offered (up to three:
          conservative, balanced, aggressive): wider and slower, or narrower and faster. Bring both tokens or just one; the app offers to swap the
          difference. Expect two or three wallet prompts. More in <Jump to="guide">Using IBEX</Jump> and{' '}
          <Jump to="deposit">Ways to get in</Jump>.
        </p>
        <p>
          <strong>5. Watch it.</strong> Your dashboard shows the band, the price, what the position holds
          and what it has earned. <i>PnL</i> compares it with having held the two tokens, which is the
          number that matters.
        </p>
        <p>
          Before you put money in, read <Jump to="risk">What this does not protect you from</Jump> and{' '}
          <Jump to="fees">Fees</Jump>.
        </p>
        </Sec>
        <Sec id="what" active={active}>
        <h2 id="what">What IBEX does</h2>
        <p>
          IBEX runs concentrated liquidity positions on Robinhood Chain and on Base so you
          do not have to babysit them. You choose a pool and a price band, and a
          keeper moves that band as the market moves, so your capital keeps
          working instead of drifting out of range and sitting idle. The
          position stays yours throughout: the vault contract holds it (or,
          while it earns emissions, keeps it staked in the pool&apos;s gauge, from
          where only the vault can take it back), records it under your address,
          and pays it out only to you.
        </p>

        </Sec>
        <Sec id="base" active={active}>
        <h2 id="base">IBEX on Base</h2>
        {/* the owner's approved wording (2026-12-29, the list's A3): a change to it needs his approval again */}
        <p>
          IBEX on Base is a deployment of its own: its own vault, its own keeper and its own admin
          contract. Nothing on chain is shared with Robinhood Chain, and a position on one chain is not
          seen or moved from the other.
        </p>
        <p>
          The terms are the same on both: a 1% entry fee, a 1% exit fee, no performance fee, and a
          24-hour delay on every change that grants or moves funds.
        </p>
        <p>
          What is different on Base: the pools are on Uniswap V3 and Uniswap V4. There is no up., no
          gauge and no UP, so every pool on Base earns swap fees. There is no Hot pools list and no
          Simulator on Base yet, and listing a pool yourself is not open there yet.
        </p>
        <p>
          The link beside the logo opens the other chain&apos;s pages in a new tab. Your wallet must be on
          the chain of the page you are using: the site asks it to switch.
        </p>
        <p>
          The rest of these Docs hold for both chains, with these exceptions, which are about Robinhood
          Chain only: up., gauges and UP; listing a pool yourself and community pools, with their caps
          and the charge for price reads; the Hot pools list and the Simulator; the stock tokens
          described there, which are Robinhood&apos;s; and the API for AI agents.
        </p>
        </Sec>
        <Sec id="mm" active={active}>
        <h2 id="mm">Providing liquidity is market making</h2>
        <p>
          It helps to be clear about what you are actually doing, because the
          word "yield" hides it. When you provide liquidity to a pool, you are
          making a market: you post an offer to buy the falling asset and sell
          the rising one, continuously, at every price inside your band. Traders
          take the other side, and you are paid a fee on each trade that touches
          your liquidity.
        </p>
        <p>
          You are not lending, and there is no borrower paying you interest. Your
          income is the spread you collect from flow passing through your band —
          exactly like a market maker on any exchange — plus whatever emissions
          the pool's gauge distributes.
        </p>
        <p>
          The concentrated part is the modern refinement. Older pools spread your
          capital across every price from zero to infinity, most of which never
          trades. A concentrated pool lets you place all of it in a narrow band
          around the current price, so the same money backs far more volume and
          earns far more fees. Halve the width and you roughly double the fee
          rate on that capital.
        </p>
        <p>
          The catch is symmetric: liquidity only earns while price is inside the
          band. Outside it you earn nothing and hold one token — whichever side
          the market ran away from. That is the trade concentration makes, and
          it is why the band is the only decision that really matters.
        </p>
        <FigConcentration />
        <h3>The mechanism, in brief</h3>
        <p>
          Uniswap's own primer on concentrated liquidity is the clearest
          description of the machinery IBEX runs on, and it applies here
          unchanged. The short version of what it says:
        </p>
        <p>
          <strong>Positions replace the flat curve.</strong> Earlier pools
          spread every deposit evenly across all prices from zero to infinity,
          so most of the capital sat where trading never happened — in a
          stablecoin pair, a fraction of a percent of the pool did nearly all
          the work. Concentrated liquidity lets a provider choose a price
          interval instead. Capital placed inside that interval is a{' '}
          <em>position</em>; traders get deeper liquidity around the current
          price, and the provider earns more fees from the same money. One
          wallet may hold many positions in one pool, each with its own band.
        </p>
        <p>
          <strong>Liquidity is only "active" while price is inside the band.</strong>{' '}
          As price moves through a position, the pool sells the provider the
          asset that is falling and takes the one that is rising, until at the
          band's edge the position holds a single asset and stops earning.
          It earns again the moment price re-enters. Because providers are
          rewarded for keeping liquidity both concentrated and in range, the
          market as a whole ends up deciding where liquidity should sit.
        </p>
        <p>
          <strong>Ticks are the grid.</strong> Price space is divided into
          ticks, each one a 0.01% step, and a position's edges must land on
          them. Swaps consume the liquidity inside the current tick interval,
          then cross into the next and wake whatever positions begin there —
          which is why crossing a tick costs a little more gas. Each fee tier
          allows a different tick spacing: low-fee pools can place ticks
          close together for finer control, high-fee pools space them wider.
          IBEX's "spacing" on every pool's dashboard is exactly this number.
        </p>
        <p className="dsmall">
          Read the original:{' '}
          <a href={CL_PRIMER} target="_blank" rel="noreferrer">
            Concentrated Liquidity — Uniswap developer docs
          </a>.
        </p>

        </Sec>
        <Sec id="bands" active={active}>
        <h2 id="bands">Bands, and why width is the whole decision</h2>
        <p>
          A band is just a price floor and ceiling. Narrow bands earn more per
          unit of capital and fall out of range sooner. Wide bands earn less and
          survive bigger moves. There is no width that is right for every pool;
          it depends on how that pool actually behaves.
        </p>
        <FigBand />
        <p>
          IBEX recommends widths from recorded behaviour rather than intuition.
          A recorder polls every pool continuously; a model then replays how a
          position of a given width would have fared under the keeper's own
          rebalancing rules — fees earned, emissions, rebalance costs, time spent
          in range — and picks a width for each of three profiles: conservative,
          balanced and aggressive. What the app shows you is the shape those
          produce: width, delay, how often the band would have moved, and how
          much of the time it stayed in range.
        </p>
        <p>
          <strong>The APR figure is income, not return.</strong> Each pool row
          shows an annualised percentage: the swap fees and UP emissions the
          recorder measured for the balanced band over the recorded window,
          expressed per year. Emissions are measured exactly, from the
          gauge&apos;s rate and the share of staked liquidity a deposit of that
          size would hold. Fees are an estimate, from the pool&apos;s fee growth
          and the band&apos;s share of the in-range book. Two things are left
          out on purpose. It is before impermanent loss, which on a trending
          pair can exceed the whole figure — our own positions have earned
          four-digit rates and still finished behind holding. And it is
          today&apos;s rate: these pools are young and thin, the rates move
          daily, and nothing about them is promised for a year. Read it as
          &quot;what this band is earning right now, gross&quot;, refreshed with
          the band file, and read the capacity beside it before the rate.
        </p>
        <p>
          <strong>Why it is far below the venue&apos;s &ldquo;max APR&rdquo;.</strong> up.&apos;s pool
          page shows figures in the tens of thousands of percent. That number is the gauge&apos;s
          reward rate divided by the smallest position that could capture it: one tick step wide,
          0.1% on a spacing-10 pool. Liquidity packed that tightly is enormous per dollar, so the
          per-dollar rate is astronomical, and it counts only the moments the price sits inside
          that sliver, with no impermanent loss and no re-cuts. It is a best-case instant, not a
          return. The figure here is what a $1,000 band at the shown width earned over the recorded
          days with the real keeper rules, time out of range and re-cuts included. On SPCX/USDG the
          venue showed 67,158% while the recorder measured 0.7% a day for a 1%-wide band and 0.25% for
          a 3%-wide one, net of impermanent loss. Both are honest; only one is what stays in your wallet.
        </p>
        <p>
          <strong>Check it yourself.</strong> Emissions are paid per unit of liquidity at the price,
          and a band <em>N</em> tick steps wide puts 1/<em>N</em> as much there per dollar — so the
          rate falls in proportion to the width. Multiply a pool&apos;s APR on the pools page by its band&apos;s width
          in tick steps and you land near the venue&apos;s maximum: on 5 October 2026 UP/STONKBROKER
          showed 885% here for a band 11 steps wide (22%), and 885 × 11 ≈ 9,700% against the
          venue&apos;s 10,088%. The rest of the gap is their snapshot against our several days, and
          the time a real band spends out of range.
        </p>
        <p>
          <strong>Daily return is the figure the order is built on.</strong> Each
          pool row also shows, as <i>Daily return</i>, what the balanced band netted per day over the
          recorded window, averaged over about a day of updates so it does not
          jump from one update to the next: emissions on gauged pools, trading fees on fee-lane
          pools, minus impermanent loss with the
          band&apos;s own rebalances included, measured against simply holding
          the two tokens. There is no swap cost to deduct: the vault never
          swaps on a rebalance, it re-mints the band single-sided against the
          price. It is a daily rate on purpose. A few days of impermanent
          loss say nothing about a year, so it is never annualised, and a
          negative number means the band finished behind holding over that
          window, which happens. Keeper gas is not in it: that is a fixed cost
          per rebalance, the same whatever your size, and sits on the
          pool&apos;s dashboard as dollars per day. IBEX&apos;s entry and exit fees are not in
          it either: each is charged once, on the way in and on the way out
          (see <Jump to="fees">Fees</Jump>).
        </p>
        <p>
          If you would rather set width yourself, expert mode exposes the raw
          inputs and gets out of the way.
        </p>
        <p>
          <strong>Editing a live position&apos;s width does not move it.</strong>
          The band you hold is a minted range with fixed edges; the width you
          save is the instruction for the next re-mint. Moving liquidity means
          collecting, burning, minting and restaking, which costs gas and settles
          whatever the position has earned so far, so the vault never
          does it as a side effect of a settings change. The card shows both
          numbers when they differ: the band as minted, and the width the next
          rebalance will use. To reshape it now, &ldquo;Save and apply now&rdquo;
          re-mints the band around the current price in one go.
        </p>

        </Sec>
        <Sec id="snuggle" active={active}>
        <h2 id="snuggle">Not a rebalancer</h2>
        <p>
          Most liquidity managers rebalance. When price leaves the band they
          withdraw the position, swap roughly half of what came out so the two
          tokens are back in balance, and mint a new band centred on the new
          price. It sounds tidy. It is also where most of the money goes.
        </p>
        <p>
          Think about what the position holds at that moment. Price has just
          fallen through the band, so the position spent the whole way down
          buying the falling token, and now it holds nothing else. A rebalancer
          sells half of that, at the bottom, to buy back the token it sold on
          the way down. That swap turns a loss that existed only on paper into
          one that is booked for good, and it pays the pool&apos;s fee, the
          slippage and the sandwich bots for the privilege. Then it centres a
          fresh band on the new price and waits to do the same thing again.
          Every rebalance does this. Rebalancing more often just does it more
          often.
        </p>
        <p>
          <strong>IBEX never swaps to move a band.</strong> When price leaves the band,
          the vault withdraws what the position holds and re-mints all of it as
          a single-sided band sitting right against the current price, on the
          side where that token is useful: below the price if it holds the
          quote token, above it if it holds the other one. Nothing is sold and
          nothing is bought. The tokens that came out are the tokens that go
          back in, less a little dust returned to your wallet. Three things
          follow.
        </p>
        <p>
          <strong>The loss stays unrealised.</strong> After a fall you still
          hold every unit the market sold you on the way down. The new band is
          a standing offer to sell it back as price recovers, one tick at a
          time, at prices above where you sit now. If price does come back, the
          pool unwinds the position for you in the good direction and pays you
          fees while it does it. That is the mean-reversion bet concentrated
          liquidity has always been. The difference is that nobody cashes it
          out at the bottom on your behalf.
        </p>
        <p>
          <strong>A move costs gas, and only gas.</strong> Withdraw, mint,
          stake: a few contract calls, charged to your tank at a capped price.
          No fee to the pool, no slippage, nothing for a bot to front-run.
        </p>
        <p>
          <strong>The trade-off is honest.</strong> A snuggled band earns
          nothing until price touches it again. A rebalanced band earns
          immediately, because it straddles the price, but it bought that with
          a swap at the worst possible moment. When a pair trades around a
          level, snuggling wins clearly. When a pair trends hard in one
          direction both lose against simply holding, and the snuggle at least
          does not sell into the trend on the way.
        </p>
        <p>
          The name comes from where the band goes: it snuggles up against the
          price. The mechanism, and the vault it lives in, come from{' '}
          <a href="https://snuggle.fi" target="_blank" rel="noreferrer">Snuggle</a>,
          whose open-source vault IBEX forks, stripped down and rebuilt for
          Robinhood Chain and its up. gauges. We did not invent it, and would
          rather say so than pretend otherwise.
        </p>

        </Sec>
        <Sec id="pools" active={active}>
        <h2 id="pools">The pools</h2>
        <p>
          The pools page has a tab for each exchange, and the difference between
          them is not cosmetic — it decides where your income comes from.
        </p>
        <p>
          <strong>up.</strong> is a native exchange on Robinhood Chain. Its pools can
          have a <em>gauge</em> attached, and liquidity staked in that gauge is
          paid UP emissions instead of swap fees: a staked position&apos;s swap fees
          go to the gauge&apos;s voters. Pools with one are
          marked <span className="chip-ish">GAUGED</span> in the app. IBEX stakes
          your position for you at deposit and re-stakes it after every
          rebalance, so you earn the emissions without doing anything, and you
          can switch a position to swap fees instead at any time.
        </p>
        <p>
          <strong>Uniswap V3</strong> pools on the same chain have no gauge and
          no emissions. Swap fees are their entire income. That makes them a
          cleaner instrument — what you earn is exactly what traders paid you —
          but it also removes the subsidy that makes a difficult pair bearable.
        </p>
        <p>
          <strong>Uniswap V4</strong> pools earn swap fees only, like Uniswap V3: no gauge and
          no emissions. Two things are different. The zap swaps in the V4 pool itself; if
          that would move its price too far or cost too much, it swaps in an up. or Uniswap V3 pool of
          the same two tokens, if IBEX lists one that is deep enough. If neither will do, you
          bring both tokens yourself, and anything the band cannot use comes back in the same transaction. And the vault compares a V4
          pool&apos;s price with the price of the same tokens in the other pools IBEX lists:
          while the two are too far apart it takes no deposit and no added funds there, no
          rebalance goes through (the keeper&apos;s or your own <i>Rebalance now</i>), and a
          filled order is not closed until the prices agree again, so it can un-fill in the
          meantime. A stop or a panic sell waits for the price of those other pools as well as the V4
          pool&apos;s own, and its sale runs in the V4 pool. Your own withdrawal, and cancelling an order, are never held. One V4 pool
          IBEX lists has a hook, WETH / USDG with the fee set by the hook: its owner, not IBEX,
          can change the hook&apos;s code and fee at any time. The others have none.
        </p>
        {/* the third V4 adapter (design_v4_price_observer.md): shown only once it is deployed. wording approved by the owner 2026-12-07 */}
        {V4_OBSERVED_ADAPTER && (
          <p>
            <strong>Uniswap V4 pools priced by their own trading.</strong> Some V4 pools hold a token IBEX has no
            price for from the pools it chose, beside one it has. There is no other market to check such a
            pool&apos;s price against, so the vault holds it to its own recent price: IBEX reads the pool a few times
            a minute at moments nobody knows beforehand, and the middle of the last 15 minutes of reads is the price
            the pool is held to. A deposit, added funds or a rebalance goes through only near that price. After a
            fast move there is no price for a while (about 10 to 15 minutes), and they wait. A pool is read
            in its first day after listing, if it is deep enough. After that it is read while a position in it pays for its reads, and a pool nobody pays reads for is not read. Anyone can ask for such a pool&apos;s price on its page once a day, for gas: IBEX then reads
            it for half an hour, enough to make a first deposit.
            The depositors pay for these reads: about 0.0013 ETH a day for a pool, split equally between its
            positions that are paying for reads, and taken from each owner&apos;s read tank. A position&apos;s share is set when it is
            charged, from the positions paying at that moment, so the first position in a pool pays the whole day&apos;s rate
            and a later one pays less. Each position is charged once a day, so the first one&apos;s share drops at its next
            charge once others have joined. The read tank is ETH you pay in when
            you deposit, in a transaction of its own before the deposit (the form shows the amount), and can take back on the Dashboard at any time. While your read tank is empty IBEX
            does not rebalance your position there and takes no added money for it; you can always withdraw.
            Positions there are capped: one may be worth at most 500 dollars when money goes in (each deposit or
            add at least 25), a pool holds at most 5,000, and all such pools together at most 25,000; the deposit
            form shows the room left. These pools take plain bands only: no curve, bid-ask or limit order, because
            after the move that fills an order there is no price to close it at. For the same reason a band there
            cannot carry a panic sell. Your withdrawal is never held.
            This protects less than a pool IBEX can price: in a small pool, someone with enough money can hold the
            price where they want it for 15 minutes, and the vault follows. The caps limit what that can cost.
          </p>
        )}
        <p>
          <strong>Depth is the thing to look at, and it is not the same as
          yield.</strong> A pool's book can be so thin that a modest deposit
          becomes most of the liquidity in range. When that happens the fee
          history you are relying on was earned by a book your own money is
          about to replace, so it stops predicting anything — and you cannot
          leave without moving the price against yourself on the way out. The
          capacity figure marks an earlier point: how much you can deposit before your own
          size starts to cut your return. It varies
          by orders of magnitude between pools that look similar. The headline
          rule: <em>a pool is not good or bad, it is good up to a size.</em>
        </p>
        <p>
          In practice the two lanes tend to trade off against each other. The
          gauged pools where emissions actually pay are often shallow enough to
          fill up quickly; the deepest pools tend to be the ones where fees
          alone barely cover impermanent loss. There is no pool that is simply
          the best one.
        </p>

        </Sec>
        <Sec id="community" active={active}>
        <h2 id="community">Community pools</h2>
        <ListingClosedNote />
        <p>
          The pools in the main table were chosen by IBEX. A <strong>community pool</strong> was
          listed by a user: <CommunityVenues />
        </p>
        <p>
          <strong>What the vault checks when a pool is listed:</strong> that the pool really is a
          pool of that exchange, that both tokens are contracts and not contracts the vault itself
          relies on, and that the pool was never listed before. That is all.
        </p>
        <V4ListingConditions />
        <p>
          <strong>What nobody checks:</strong> the tokens and the pool. Not the tokens&apos; code,
          their supply, who can mint them or whether they can be sold; not how deep the pool is,
          and not its price. A pool trades at whatever price its creator and its traders set, and
          a deposit trades at that price. Where IBEX lists the same tokens itself, the app compares
          the two prices and takes no deposit into a community pool that is 5% or more away;
          where it has nothing to compare with, it says so and the check is yours. It compares only
          with a pool of its own that is deep enough to be hard to move, so a token that trades only
          in thin pools has nothing to compare with. That check is made
          when money goes in, not afterwards. In a small pool one trader can move the price and
          hold it there, and automatic rebalancing follows the pool&apos;s own price: a position can be
          moved to a made-up price, where that trader buys its tokens for far less than they are worth. The fewer
          other depositors a pool has, the cheaper that is to do. A token can carry any
          name, including the name of a well-known token, so the app shows each
          token&apos;s address, shows a token that copies a listed name with part of its address
          (WETH·62b2, not WETH), and asks you to confirm you checked the tokens before your first
          deposit into a community pool. Figures such as capacity and daily return appear only once the
          pool has recorded history, and dollar values may be missing for a token the app cannot
          price.
        </p>
        <p>
          <strong>What stays the same:</strong> the vault, the fees and your rights. A position
          in a community pool is held exactly like any other, and the vault never refuses a
          withdrawal: not after the pool has been removed, not while the vault is paused.
        </p>
        <p>
          <strong>What can still lock your money: the token.</strong> A withdrawal pays you in
          the pool&apos;s two tokens. If one of them refuses every transfer, the withdrawal
          fails, and neither you nor IBEX can override the token. If it refuses only the transfer
          to your wallet, for example a token that blocks your address, the withdrawal goes
          through and the position closes: you receive the other token, and the refused amount
          stays in the vault. No one else can take it. IBEX can send it to you only through a
          contract change that waits 24 hours, and only once the token accepts the transfer.
          This is the main risk of a pool nobody reviewed.
        </p>
        <p>
          <strong>The keeper is stricter.</strong> It works community pools too, but when an
          action on one fails on chain it stops working that pool for some hours, and longer
          each time it fails again. There is also a daily limit across all community pools
          together: once actions on them have failed ten times within a day, the keeper does
          nothing more on any community pool, stops apart, until that day has passed. So trouble
          in other people&apos;s pools can pause the keeping of yours. A stop or panic sell is still attempted. So a token that
          misbehaves can leave a position unattended: rebalances and compounding stop. Your
          withdrawal does not depend on the keeper.
        </p>
        <p>
          <strong>The keeper checks the price too.</strong> Where there is a price to compare with,
          it does not move a band while the pool&apos;s price is further from the market than half
          the band&apos;s width (5% at the most). A narrow band therefore waits more often. The position waits where it is,
          in or out of range, until the price comes back. A stop or a panic sell is not held by this limit; the keeper can hold one
          back for an hour at most in any 24 hours, as <Jump to="shapes">Shapes</Jump> explains. Where
          there is nothing to compare with, the keeper follows the pool&apos;s own price.
        </p>
        <p>
          <strong>IBEX can remove a community pool</strong> at once, without notice. A removed
          pool takes no new deposits and the keeper no longer acts on it, stops included; open
          positions can be withdrawn, with no exit fee. A removed pool cannot be listed again.
        </p>
        <p>
          <strong>Taxed tokens.</strong> A token that takes a tax on buys works. A token that
          taxes every transfer, or transfers between wallets, does not: deposits into its pool
          fail.
        </p>
        </Sec>
        <Sec id="hot" active={active}>
        <h2 id="hot">Hot pools</h2>
        {/* the owner's approved wording (2026-12-19): a change to it needs his approval again */}
        <p>
          The pool board&apos;s &quot;Hot pools&quot; tab lists up to 20 pools on the up. exchange and
          Uniswap V3 that are not on IBEX yet. They are ranked by the fees they paid their liquidity
          providers: the middle figure of the last seven days, measured by IBEX from each pool once a
          day. A pool needs 15 dollars or more on at least five of those days. The volume shown is
          DexScreener&apos;s figure for the last 24 hours.
        </p>
        <p>
          These are past figures for all of a pool&apos;s liquidity, not a forecast of what a position
          will earn. IBEX has checked nothing about the tokens, and a token can carry any name, so
          check its address. &quot;List this pool&quot; opens the listing page with the address filled
          in; a pool listed from there becomes a community pool, at your own risk.
        </p>
        </Sec>
        <Sec id="emissions" active={active}>
        <h2 id="emissions">Emissions</h2>
        <p>
          UP is the native token of up., the exchange, and its incentive
          currency. Pools up. wants liquidity in are given a gauge, and that
          gauge receives UP to hand out to whoever has staked liquidity in it.
          It is a subsidy: the exchange is paying you to make its markets
          deeper.
        </p>
        <p>
          Four things follow from how it works, and they matter more than the
          headline rate.
        </p>
        <p>
          <strong>Your share is relative.</strong> A gauge distributes its UP
          across all staked liquidity in proportion to size. The rate you see is
          the pool's, not yours — as more liquidity stakes, the same emissions
          are divided further, and your share falls without anything about your
          position changing.
        </p>
        <p>
          <strong>The rate resets.</strong> Emissions are set per period rather
          than fixed forever. A rate that looks generous today can be cut at the
          next epoch, and a gauge can stop emitting altogether.
        </p>
        <p>
          <strong>They are paid in UP, so they are a bet on UP.</strong>{' '}
          Emissions are worth whatever UP is worth when you sell them. A large
          number of tokens from a falling one is not yield. If you intend to
          keep them, understand that you are choosing to hold UP; if you do not,
          the value is whatever the market gives you on the way out.
        </p>
        <p>
          <strong>They are not free of the trade underneath.</strong> Emissions
          are added on top of a liquidity position that has its own profit and
          loss. Our own UP/WETH positions earned emissions the whole time and
          still finished well behind simply holding, because the impermanent
          loss on a strongly trending pair was larger. Emissions can offset that
          trade. They do not replace it.
        </p>
        <p>
          The vault collects emissions as part of ordinary keeping, at each
          rebalance and whenever you claim. They are paid to your wallet in UP,
          net of any fee on earnings (see <Jump to="fees">Fees</Jump>), whatever your
          auto-compound setting: emissions are handled apart from trading fees and are
          never re-added as liquidity. Auto-compound acts on trading fees, on the same
          terms.
        </p>

        </Sec>
        <Sec id="deposit" active={active}>
        <h2 id="deposit">Ways to get in</h2>
        <p>
          <strong>Both tokens.</strong> The ordinary case. You supply both sides
          and the position is placed centred on the current price. Whatever the
          band's ratio does not consume is returned to you in the same
          transaction. Bands are built from the pool's price steps, and only a
          band an odd number of steps wide can hold the price in its middle
          step, so where a step is a twentieth of the band or more the form
          rounds your width to an odd count and says so.
        </p>
        <p>
          <strong>One token — single-sided.</strong> You can deposit just one
          side. The band is then placed entirely above or below the current
          price, depending on which token you brought, and it holds only that
          token to start with. This behaves like a resting limit order that earns
          while it waits: as price moves into your band, your token is sold into
          the other one, gradually, at progressively better prices, and you
          collect fees on every trade that does it. If price never reaches you,
          nothing is converted and what you withdraw is still the token you
          brought.
        </p>
        <p>
          It is a genuinely useful primitive. Want to accumulate WETH with USDG
          below the market? Deposit USDG single-sided under the price. You are
          paid to wait, instead of paying for the privilege.
        </p>
        <p>
          <strong>How to place one.</strong> On the deposit screen, enter an
          amount in <em>one</em> token only and leave the other at zero — put in
          the token you want to <em>spend</em>: WETH or USDG to buy the coin, the
          coin itself to sell it. Two buttons appear. <em>Balance &amp; deposit</em>{' '}
          swaps half straight away and builds an ordinary centred position;{' '}
          <em>Deposit one-sided</em> places your token as a range order. The
          vault works out which side of the price the band belongs on from the
          token you brought, and the app tells you which before you sign.
          Auto-rebalance is kept off for a one-sided position: the keeper does
          not know a band is meant as an order, and once price has passed
          through it — your token fully converted, the band now behind the
          price — it would otherwise re-centre the band and swap part of your
          fill back. Close the position to take the proceeds; leave it and,
          should price return, it converts back the other way, which is
          sometimes exactly what you want.
        </p>
        <p>
          <strong>Pay with ETH.</strong> If a pool wants WETH and you hold native
          ETH, the deposit screen counts that ETH toward the WETH side: the balance
          line and <em>max</em> include it, and whatever the deposit needs beyond
          the WETH you hold is wrapped first, as one extra signature, then the
          deposit runs. A little ETH is always kept back for gas. It is on by
          default whenever the wallet holds ETH; untick <em>pay with ETH</em> and
          the WETH side comes from your WETH balance only, with a manual wrap
          offered when it falls short.
        </p>
        <p>
          <strong>Zap.</strong> If what you hold does not match what the band
          needs, the app offers to sell the difference for you first. It works
          out the exact split the band requires, sells that slice on the pool's
          own router, and hands both sides straight back to your wallet — then
          the deposit runs as normal. It costs one extra signature. On a Uniswap V4
          pool the swap runs in that pool itself, with Uniswap&apos;s own quote. If it would move that
          pool&apos;s price too far or cost too much, it runs in an up. or Uniswap V3 pool of the same two
          tokens that IBEX lists, if one is deep enough. The form names the pool and the least the swap pays.
        </p>
        <p>
          Two things about it are worth knowing. It is a separate contract that
          never touches the vault, and it is handed <em>only</em> the slice
          being sold, never your whole deposit — so the approval you grant is
          the smallest one that does the job. And it must end every call
          holding nothing: it sweeps both tokens back to you and reverts if so
          much as a wei stays behind. It also refuses to sell for less than a
          floor you set, so a bad price makes the swap fail rather than fill.
        </p>

        </Sec>
        <Sec id="guide" active={active}>
        <h2 id="guide">Using IBEX</h2>
        <p>
          The app is two screens: <a href={route('/pools')}>the pools page</a>, where you
          pick a pool, and your dashboard, which opens on the pool you picked
          and shows your positions. You can look before you commit: paste any
          address into the dashboard&apos;s box and it fills in read-only,
          including someone else&apos;s positions. Nothing asks for a signature
          until you deposit.
        </p>
        <p>
          A third page, <a href={route('/positions')}><strong>My positions</strong></a>, lists every position of an
          address, open and closed: what went in, what came back, keeper gas and the result, with one total
          and a CSV download.
        </p>

        <h3>Opening a position</h3>
        <p>
          <strong>1. Connect, and fill the gas tank.</strong> Two ways to
          connect: a browser wallet such as Rabby or MetaMask, or WalletConnect,
          which shows a QR code on a desktop and opens your wallet app on a
          phone, for Rabby Mobile, MetaMask Mobile and the rest. IBEX never
          holds a key either way; your wallet signs every transaction. The keeper spends
          gas on your behalf and stops working if the tank runs dry, so put
          something in before you deposit — 0.002 ETH is a sensible start for a
          band, 0.01 ETH for a V2 shape (one re-cut of a curve is 4–5 million gas;
          the app shows what that costs at the current gas price). It is yours; withdraw it whenever you like.
        </p>
        <p>
          <strong>2. Pick a pool.</strong> Read <Jump to="pools">The pools</Jump>{' '}
          first. The choice of pool matters more than any setting on it. At the top of a pool&apos;s page,{' '}
          <strong>Spot</strong> is the pool&apos;s price right now, as its last trade left it.
        </p>
        <p>
          <strong>3. Pick a band.</strong> Three profiles are offered —
          conservative, balanced, aggressive — differing in width and in how
          long price must sit outside the band before the keeper moves it. Wider
          and slower means fewer rebalances and less realised loss; narrower and
          faster means more fees and more churn. Each is the best-earning width
          the recorded history found under its own rule: <em>aggressive</em> is
          any width, moved after 5 minutes; <em>balanced</em> must have moved at
          most three times a day and been in range at least half the time, moved
          after 15 minutes; <em>conservative</em> at most twice a day and never
          narrower than twenty spacings, moved after an hour. A pool where no
          width meets a rule simply does not offer that profile. The figures are
          measured for a $1,000 position, and keeper gas is the same whatever
          your size, so the form says when a profile would cost a real share of
          a smaller deposit every day. If you would rather set the numbers
          yourself, expert mode does that.
        </p>
        <p>
          <strong>4. Deposit.</strong> Enter one token or both — see{' '}
          <Jump to="deposit">Ways to get in</Jump>. Approvals and the deposit are
          separate signatures, so expect two or three wallet prompts rather than
          one. Anything the band cannot use comes back in the same transaction.
        </p>
        <p>
          <strong>5. Optional: a panic sell.</strong> On a plain band the form offers{' '}
          <i>Panic sell if the price falls</i> (in expert mode, with a price of your own; not on a
          pool priced by its own trading). If the
          price drops that far below your band, the keeper closes the position and sells what it
          holds back to the quote token. That sale is a swap and an exit: it costs the pool fee and
          slippage, the exit fee comes off what it pays you (see <Jump to="fees">Fees</Jump>), and
          the keeper&apos;s gas comes from your gas tank. On a thin pool it may have to wait. How it
          works and what it guarantees is under <i>Panic sell</i> in <Jump to="shapes">Shapes</Jump>.
        </p>

        <h3>Reading the position card</h3>
        <p>
          The badges say how the position is configured.{' '}
          <span className="chip-ish">Auto-rebalance</span> means the keeper
          moves the band for you; without it the card says{' '}
          <span className="chip-ish">Manual</span> and the band stays where you
          put it.{' '}
          <span className="chip-ish">Auto-compound</span> means trading fees
          are folded back in at each rebalance rather than paid out; emissions
          are paid out in UP either way. They are two independent settings.
        </p>
        <p>
          The bar underneath is your band, with a marker for the current price.
          Green and <em>in range</em> means you are earning. Out of range means
          you are not, and are holding whichever token the market moved away
          from — the position is not broken, it is waiting or due a rebalance.
        </p>
        <p>
          The pool&apos;s <span className="chip-ish">Chart</span> button shows the
          same thing over time: price candles with your band shaded across them
          and the live pool price on top, so you can see where the price sits
          inside the band and how it got there. The candles come from
          GeckoTerminal; the band edges and the price come from the chain, the
          same numbers the bar uses. One chart is open at a time — the pool you
          are looking at.
        </p>
        <p>
          Below that is what the position currently holds. Watching those two
          numbers change is the clearest picture of what liquidity provision
          actually does: as price falls you will hold more of the falling token
          and less of the stable one, because the pool has been buying it from
          traders on your behalf the whole way down.
        </p>
        <p>
          Here is that happening to a real position of ours, in range the whole
          time, over about ten hours in which ETH fell 3.4%:
        </p>
        <table className="dtable">
          <thead>
            <tr><th>ETH price</th><th>WETH held</th><th>USDG held</th><th>mix</th></tr>
          </thead>
          <tbody>
            <tr><td className="num">2,498</td><td className="num">0.0027</td><td className="num">53.56</td><td className="num">11 / 89</td></tr>
            <tr><td className="num">2,413</td><td className="num">0.0197</td><td className="num">11.84</td><td className="num">80 / 20</td></tr>
          </tbody>
        </table>
        <p>
          Nothing malfunctioned. The band did exactly what it exists to do — it
          bought ETH on the way down, which is the service a market maker
          provides and the reason traders paid us fees for it. Whether that was
          a good trade depends entirely on what ETH does next, and that part is
          not something automation has any opinion about.
        </p>
        <p>
          <strong>earned</strong> is what has been collected so far. Two things
          about it surprise people. It is small — a young position may show a
          few cents, and that is real, not a bug. And it moves in steps rather
          than continuously, because fees are only booked when the vault
          actually collects them, at a rebalance, an add, or a claim. Between
          those moments the fees exist inside the pool but have not been counted
          yet.
        </p>
        <p>
          <strong>PnL</strong> opens the number that actually matters: what the
          position is worth now against what the same two tokens would have been
          worth if you had simply held them. That comparison, not the earned
          line, is whether providing liquidity was the right call.
        </p>

        <h3>Managing it</h3>
        <p>
          <strong>Edit band</strong> changes width, delay, and the two auto
          flags on a live position. You do not have to withdraw to change your
          mind.
        </p>
        <p>
          <strong>Add funds</strong> puts more money into a single-band position you
          already have, keeping the same band (a V2 shape is grown by opening a second
          position). Type an amount into one side and
          the other fills itself in at the ratio the band needs — which is worth
          understanding, because it catches people out. A band whose price sits
          inside it needs <em>both</em> tokens: liquidity is minted from the
          smaller of what each side can buy, so one side left empty mints
          nothing at all and the transaction fails. Only when price has moved
          past one edge of your band does a single token suffice. The form
          works this out for you, fills in the counterpart, and refuses to
          submit a combination that cannot mint. Whatever the band cannot use is
          returned in the same transaction.
        </p>
        <p>
          <strong>Rebalance now</strong> moves the band immediately instead
          of waiting for the delay. <strong>Claim rewards</strong> pays out
          accrued emissions on a gauged pool, whatever the compounding setting.{' '}
          <strong>Close position</strong> withdraws everything, unstakes,
          collects what is owed and returns both tokens to your wallet, less the exit fee
          (see <Jump to="fees">Fees</Jump>).{' '}
          {/* decided text (owner, 2026-12-06): the zap out, docs/design_zap_out.md */}
          When you close a position, you can take it all in one token: the
          app withdraws, then sells the other token in the same pool, in a swap you sign. IBEX takes no
          fee on that swap.
        </p>
        <p>
          <strong>Set panic sell</strong> adds a panic sell to a band you already have; once
          one is set, the card shows its price and lets you edit or remove it. See <i>Panic sell</i> in{' '}
          <Jump to="shapes">Shapes</Jump>.
        </p>
        <p>
          One habit worth having: there is no notice period,
          and the only lock is one minute after a deposit (a guard against
          same-block games). If a pair starts trending hard in one direction, closing is a
          legitimate and often correct response — see{' '}
          <Jump to="risk">what this does not protect you from</Jump>.
        </p>

        </Sec>
        <Sec id="keeping" active={active}>
        <h2 id="keeping">Keeping</h2>
        <p>
          When price leaves your band, the vault moves the band to sit against
          the new price — without swapping, see{' '}
          <Jump to="snuggle">Not a rebalancer</Jump>. Three things govern that:
        </p>
        <p>
          <strong>It reads a time-weighted average, not spot.</strong> The
          decision is made against a TWAP taken on-chain, so a single wick or a
          momentary manipulation does not move your position. A two-sided
          deposit is also refused if spot and TWAP disagree too much, which is a
          cheap defence against being placed into a distorted market; a
          single-sided deposit takes the more conservative of the two prices
          instead.
        </p>
        <p>
          <strong>You can make it wait.</strong> A delay means price must stay
          outside the band for that long before the keeper acts. Zero is
          responsive and moves more often, which costs gas; an hour rides out
          noise and spends more time out of range. This is a real trade-off and yours to
          set.
        </p>
        <p>
          <strong>There is a ceiling on activity.</strong> The keeper moves a
          position at most 8 times a day, and the gas meter charges a wallet
          for at most 24 keeper actions a day across all of its positions,
          tracking calls included. So a violent market cannot grind a band away
          in fees. A V2 shape is dearer per move (see Shapes below), so the same
          caps bound it at a higher figure — the form shows the price before you
          sign. When either cap is hit, keeping pauses until the next day.
        </p>
        <p>
          You can also rebalance by hand whenever you like, and you can change
          width, delay, auto-rebalance and auto-compound on a live position
          without withdrawing.
        </p>

        </Sec>
        <Sec id="compound" active={active}>
        <h2 id="compound">Compounding and claiming</h2>
        <p>
          What a position earns depends on its lane. On a pool with a gauge the
          vault stakes the position and it earns UP emissions; while staked it
          does not collect the pool&apos;s trading fees, because on this
          exchange a staked position&apos;s share of fees goes to the gauge
          instead. On a fee-lane pool, with no gauge, trading fees accrue to
          the position. With auto-compound on, the fees collected at each rebalance
          in the token the new band is minted with are folded back in, net of
          any fee on earnings, so the position grows itself; the fees in the
          other token are paid to your wallet at that same rebalance, since a
          single-sided band cannot hold them. Nothing compounds between
          rebalances, and the card&apos;s <i>earned</i> figures are what has
          been collected so far. Emissions
          are paid out in UP at each rebalance and whenever you claim,
          whichever way the setting is. With auto-compound off, the fees are
          paid out too, and you claim whenever you want — as often as you like,
          at no charge beyond gas.
        </p>
        <p>
          Worth knowing: compounding into a position that is losing to
          impermanent loss adds to the losing side. Compounding is not a
          guarantee of growth, only of reinvestment.
        </p>

        </Sec>
        <Sec id="shapes" active={active}>
        <h2 id="shapes">Shapes (IBEX V2)</h2>
        <p>
          IBEX V2 (deployed 2026-09-09) holds every position; the first version, V1,
          is closed (see Contracts). A shape is a position made of more than one
          range, minted and kept as a group.
          V2 offers three of them beside the plain band, under expert mode: a curve, a
          bid-ask and a limit order. This section is what each one is, what it is for,
          and how to set it up.
        </p>
        <FigShapes />
        <p>
          All four are built from the same thing: ranges of whole tick spacings
          placed against the price at the moment you deposit. The width you set is
          the width of the band, the curve&apos;s core, a bid-ask&apos;s flank or the
          order, and it snaps to the pool&apos;s spacing exactly as a band&apos;s does.
          The form draws the ranges over the pool&apos;s price before you sign, and
          the card shows the same glyph afterwards, with each range coloured by what
          it holds.
        </p>

        <h3>Spot band</h3>
        <p>
          <strong>What it is.</strong> One range with the price inside it — the
          position every section above describes, and the default.
        </p>
        <p>
          <strong>What it is for.</strong> A pair that ranges. It is the cheapest
          shape to keep, the only one that compounds its fees, and the only one
          that takes <strong>Add funds</strong>. Below a few hundred dollars it is
          the right instrument whatever you expect the price to do, because a
          group re-cut costs the same however small the group.
        </p>
        <p>
          <strong>How.</strong> Pick a profile, or set width and delay in expert
          mode. See <Jump to="bands">Bands and width</Jump>.
        </p>

        <h3>Curve</h3>
        <p>
          <strong>What it is.</strong> One to four nested ranges centred on the
          price, each twice as wide as the last, with a fixed share of each token
          offered to each: the core is offered the largest share (100, 60/40,
          50/30/20 or 40/30/20/10 percent for one to four shells). Where the shells overlap the
          liquidity stacks, so the position is deepest at the price and thins
          outward — a band with soft edges.
        </p>
        <p>
          <strong>What it is for.</strong> A pair you expect to stay near where it
          is, but not to stay put. A narrow band earns the most while the price is
          inside it and nothing the moment it leaves; a curve keeps most of the
          money working at the centre while the outer shells keep it earning, more
          thinly, through a move that would have put a band out of range. It suits
          a larger position that can carry the cost of a re-cut.
        </p>
        <p>
          <strong>How.</strong> Expert mode, choose Curve, set the core width and
          the number of shells. The outermost shell is the core times two to the
          power of shells less one, and must fit under the vault&apos;s width cap;
          the form says when it does not. A curve takes both tokens; the form does
          not balance them for you, and what the shells cannot place at the price
          comes straight back in the same transaction. The shells are placed on the
          pool&apos;s five-minute average price, and a deposit or a re-cut is refused
          while the spot price is not inside that core — try again a few minutes
          later. Auto-rebalance and the delay work as for a band, judged on the core:
        </p>
        <FigCurveRecut />

        <h3>Bid-ask</h3>
        <p>
          <strong>What it is.</strong> Two ranges: a bid entirely
          below the price, holding USDG, and an ask entirely above it, holding WETH,
          with the price&apos;s own step left empty between them. Each side holds what you
          give of its token: the form does not make the two equal. Nothing earns while
          the price sits in that step. When it moves into the bid, the bid buys WETH
          and earns; when it moves into the ask, the ask sells WETH and earns.
        </p>
        <p>
          <strong>What it is for.</strong> A price you expect to break out of a
          quiet spell without knowing which way, when you would rather be paid to
          take the other side of that move than to guess it. It buys low or sells
          high, whichever comes, and earns fees on the way. It is not for a
          pair that keeps trading in the same step, where it earns nothing at all.
        </p>
        <p>
          <strong>How.</strong> Expert mode, choose Bid-ask, set the flank width.
          It takes both tokens, and the amounts you enter are the sizes of the two
          flanks: all of your USDG goes into the bid, all of your WETH into the ask,
          so enter them at the balance you want. Once the price has crossed a flank
          entirely the group holds one token, and after the delay the keeper unwinds
          it and mints a single flank of that token against the price: a bid just
          below it when the ask was crossed, an ask just above it when the bid was.
          From then on it is one flank at a time, remade against the price each time
          the price has crossed it for the delay — so the shape does sell on the way
          up and buy on the way down, but never holds both flanks again unless a
          re-cut finds it holding at least a hundredth of each token.
        </p>

        <h3>Limit order</h3>
        <p>
          <strong>What it is.</strong> One range entirely on one side of the price:
          a sell above it, holding WETH, or a buy below it, holding USDG. It fills as
          the price moves through it, a little at each step, and earns swap fees on
          those trades, unless it is staked in the pool&apos;s gauge: then it earns the
          gauge&apos;s rewards instead. It is never re-cut.
        </p>
        <FigLimit />
        <p>
          <strong>What it is for.</strong> A take-profit or a buy-the-dip that earns
          while it fills: a sell placed at the price you would have
          sold at anyway, a buy placed where you wanted to buy. Width is the spread
          of prices the order fills across; a wider order fills over a bigger move
          and earns for longer, a narrower one fills nearer a single price.
        </p>
        <p>
          <strong>How.</strong> Expert mode, choose Limit, pick sell or buy and the
          width; the form takes one token only. Tick <em>settle to my wallet when
          filled</em> and the keeper closes the order and sends what it holds to your
          wallet once the price is fully past it (on the spot price and the five-minute
          average both). An expiry in hours, set separately, has the keeper settle it
          at that time whether it filled or not. Both are paid from your V2 gas tank,
          best effort. With an empty tank, a paused vault or a delisted pool you settle
          it yourself with <strong>Cancel</strong>, which works at any time after the
          first minute and returns whatever the order holds at that moment, filled or not.
        </p>
        <p>
          <strong>The stop — a sale you set in advance.</strong> A
          sell order can carry a stop: a price below the current one. If the price
          falls to it, both live and on the five-minute average, the keeper closes the
          order and sells what it holds back to the quote token through the same swap
          the zap uses, in one transaction, paid from your V2 gas tank. That sale is a
          swap, with the pool fee and the slippage a swap costs, and it happens only on
          that order because you asked for it in advance. You set the stop with the order or later from the
          card, with an allowance of 0.1% to 10% under the fair price (the five-minute
          average, or the live price when that pays more): the sale never goes
          through for less. The exit fee then comes off what the sale pays you
          (see <Jump to="fees">Fees</Jump>). If the pool cannot absorb the sale within your allowance,
          nothing happens and the keeper tries again every cycle; the card keeps
          showing the stop, and you can widen the allowance or cancel. A stop cannot
          be set where the price already is.
        </p>
        <p>
          On every pool, the keeper can also hold a stop or a panic sell back, for an hour at most in
          any 24 hours, while deeper pools IBEX chose show a price for the same tokens that is clearly
          short of it. That is there for a push of one pool&apos;s price; it is a help, not a guarantee.
        </p>
        <p>
          <strong>On a Uniswap V4 pool</strong> a stop, or a panic sell, waits for more: the V4
          pool&apos;s own price, and the price of the same two tokens in the pools IBEX chose, live
          and on its five-minute average, must all be past it. The sale runs in the V4 pool, and the
          allowance counts from whichever of those prices pays you most. The two markets can stand
          a little apart for a long time, so a small allowance may never sell; the app warns
          when it can see that the sale could not go through today. If IBEX has no price for one of the tokens, the
          stop waits until it has one again.
        </p>
        <h3>Panic sell</h3>
        <p>
          <strong>What it is.</strong> A plain band can carry the same stop as a limit order, in
          both modes: a price below the band at which the keeper closes the position
          and sells everything back to the quote token, with a 3% allowance
          you can change from the card (0.1% to 10%).
          Below the band a position holds only the other token, so "everything" is
          exactly what it holds. Set it with the deposit (one more signature) or later
          from the card; remove it from the card. In easy mode it is a checkbox and a
          percentage: the app puts the price that far under the band's lower edge (a tenth
          by default, 1 to 90); expert mode takes any price below the band. The same rules apply: it waits for
          the live price and its five-minute average, it never sells for more than the
          allowance under the fair price, and on a pool too thin to absorb the sale it
          waits and tries again. As with any stop, the exit fee then comes off what
          the sale pays you.
        </p>

        <h3>Choosing</h3>
        <table className="dtable">
          <thead>
            <tr><th>shape</th><th>takes</th><th>the keeper</th><th>compounds · add funds</th><th>use it when</th></tr>
          </thead>
          <tbody>
            <tr><td>Spot band</td><td>both tokens</td><td>re-centres it after the delay</td><td>yes · yes</td><td>the pair ranges; the position is small</td></tr>
            <tr><td>Curve</td><td>both tokens</td><td>re-cuts the whole group once the price leaves the core</td><td>no · no</td><td>near here, but not still; the position can carry a re-cut</td></tr>
            <tr><td>Bid-ask</td><td>both tokens</td><td>after a full cross, mints one flank of the token it holds against the price</td><td>no · no</td><td>a break is coming and you will take either side of it</td></tr>
            <tr><td>Limit</td><td>one token</td><td>never moves it; settles it when filled (if asked) or expired</td><td>no · no</td><td>you would sell here, or buy there, anyway</td></tr>
          </tbody>
        </table>
        <p>
          <strong>What shapes cost.</strong> A re-cut unwinds and re-mints every range:
          a three-shell curve is 4–5 million gas against a band&apos;s 1.6,
          charged to your V2 gas tank at the gas price of the moment.
          The form and the card show the figure, and a warning when one move would
          cost more than 1% of the position. A group re-cut never compounds: fees are
          paid to your wallet at every re-cut. A shape is grown by opening a second
          position; Add funds is for bands only.
        </p>

        </Sec>
        {/* decided text (owner, 2026-12-13): the agent API, announced the same day. The rate, the list of what it
            covers and the two addresses are fixed text: change the API and this changes with it. */}
        <Sec id="agents" active={active}>
        <h2 id="agents">For AI agents</h2>
        <p>
          IBEX has an API for programs and AI agents at <code>api.ibex.farm</code>. It does two things.
          It <strong>reads</strong>: the pools IBEX chose, how deep each one is, and a wallet&apos;s
          positions, with a dollar value where one can be read. And it <strong>builds transactions</strong>: deposit, add funds,
          withdraw, change settings, set a panic sell, place a limit order, open a curve or a bid-ask, staking, harvest, claim, and the gas tank. It can also give an agent a link to
          this site&apos;s own deposit form, already filled in, for a person to check and sign themselves.
        </p>
        <p>
          AI apps that take custom connectors, such as ChatGPT, can connect to IBEX directly: add{' '}
          <code>https://api.ibex.farm/api/read/mcp</code> as an MCP server, with no sign-in. That connection
          only reads, and makes links to this site&apos;s own deposit form. It cannot build, sign or send a
          transaction.
        </p>
        <p>
          It also has short fixed texts that explain how IBEX works, for an agent to read before it answers a
          person.
        </p>
        <p>
          <strong>It never signs and never sends.</strong> Every transaction comes back unsigned, with
          the checks that were run and, once it can be run, a simulation. The wallet that holds the funds signs it, or nothing
          happens. The API holds no key and has no field that could take one: anything that asks for a
          private key or a seed phrase in IBEX&apos;s name is not IBEX.
        </p>
        <p>
          <strong>What it covers today:</strong> the pools IBEX chose on up. and Uniswap V3, as plain
          band positions, with a panic sell, limit orders, the curve and bid-ask shapes, and the sale that turns
          a closed position into one token. Not yet:
          Uniswap V4 pools, community pools, and the swap before a deposit. The vault,
          the fees and the gas tank are the same as on this site.
        </p>
        <p>
          <strong>It gives data, not advice.</strong> It does not rank pools. It does pass on the band
          settings IBEX computes for each pool from its recent history, the same ones this site suggests:
          they are settings to consider, not advice, and they promise nothing. An agent
          acts with the wallet its user gives it, and IBEX cannot undo what an agent signs. Withdrawing
          never depends on the API: the guide lists the vault&apos;s own calls.
        </p>
        <p>
          The guide for agents is at{' '}
          <a href="https://api.ibex.farm/llms.txt" target="_blank" rel="noreferrer">api.ibex.farm/llms.txt</a>,
          the OpenAPI file at{' '}
          <a href="https://api.ibex.farm/openapi.json" target="_blank" rel="noreferrer">api.ibex.farm/openapi.json</a>,
          and the source is in the{' '}
          <a href="https://github.com/IBEX-cmd/IBEX" target="_blank" rel="noreferrer">public repository</a>.
          One IP address can make 30 requests a minute.
        </p>

        </Sec>
        <Sec id="gas" active={active}>
        <h2 id="gas">Gas</h2>
        <p>
          The keeper spends gas on your behalf, so you prepay a small amount into
          a tank that only you can withdraw from. Each
          action measures the gas it actually consumed and charges your tank at a
          capped price — the cap means a gas spike cannot drain you. Every charge
          is an on-chain event you can audit.
        </p>
        <p>
          <strong>What it costs, in numbers.</strong> A rebalance is heavy:
          it unstakes, withdraws, re-mints and re-stakes the position, and on
          this chain that meters between about 1.3 and 2.1 million gas
          depending on the pool — wider tick spacings and gauge rewards cost
          more. The tracking calls around it are small, about 190 thousand
          each. The price per unit floats with how busy the chain is: normally
          a third of a gwei, three times that during a frenzy. So one
          rebalance runs from under a dollar to several dollars, and a busy
          pool at a tight band can rebalance many times a day. Because the
          cost is fixed per action, it weighs far more on a small position
          than a large one. Each pool&apos;s dashboard shows the estimate for
          its balanced band at today&apos;s prices, the profile cards show it
          per band, and the conservative profile,
          which rebalances at most a couple of times a day, is the setting
          that keeps gas below income for small deposits.
        </p>
        <p>
          One detail worth knowing: the meter reads gas before the network
          refunds part of it at the end of the transaction, and adds a fixed
          overhead, so a rebalance is charged roughly a quarter more than the
          keeper ends up paying. The difference accumulates as keeper credit.
          We state it here rather than hide it in the contract.
        </p>
        <p>
          If the tank falls below its floor, keeping pauses for your positions.
          Nothing is lost and nothing is liquidated; it simply stops rebalancing
          until you refill. The app shows the balance and the state.
        </p>

        </Sec>
        <Sec id="fees" active={active}>
        <h2 id="fees">Fees</h2>
        <FeeTerms />
        <p>
          <strong>Emissions or fees.</strong> On a gauged up. pool a staked position earns UP
          emissions and hands its swap fees to the gauge&apos;s voters; an unstaked one keeps the
          swap fees and earns no UP. Since September 2026 every V2 position on such a pool carries
          that choice: it is set on the deposit form (emissions by default) and switchable on the
          position card at any time. The form shows both sides in the recorder&apos;s own numbers for
          the band you picked, so the choice is a comparison, not a guess. Switching to fees takes
          the position out of the gauge at once and pays the UP earned so far; switching back
          stakes it again. Either way the keeper keeps the band the same, and what IBEX
          charges does not depend on which income the position earns.
        </p>
        <p>
          A band move does not swap, so it pays no fee to the pool — see{' '}
          <Jump to="snuggle">Not a rebalancer</Jump>. Its only cost is the gas
          charged to your tank.
        </p>

        </Sec>
        <Sec id="referrals" active={active}>
        <h2 id="referrals">Referrals</h2>
        <ReferralTerms />

        </Sec>
        <Sec id="risk" active={active}>
        <h2 id="risk">What this does not protect you from</h2>
        <p>
          Concentrated liquidity is a trade, not a savings account, and it can
          lose to simply holding the two tokens. Automation changes how well the
          trade is executed; it does not change what the trade is.
        </p>
        <div className="callout">
          <p>
            We ran two positions of our own on the UP/WETH pool for eight and ten
            days. UP appreciated 1.83× against WETH over that period. A
            concentrated position mechanically sells whatever is rising, so our
            UP holdings fell from 771 to 102 and from 1,790 to 257 while the WETH
            side barely grew. Across 142 rebalances both positions finished
            roughly <strong>51% below simply holding</strong> the tokens we
            started with, and the emissions we earned did not close the gap.
          </p>
        </div>
        <p>
          That is impermanent loss on a strongly trending pair. Snuggling does
          not sell into the trend — see <Jump to="snuggle">Not a rebalancer</Jump>{' '}
          — but each new band still sells through as the move continues, so a
          narrower band hands over the rising token sooner. No manager can
          repeal this. What automation can do is keep you in
          range while a pair trades around a level, and widen your band when a
          trend starts so that less of the move is realised.
        </p>
        <p>
          The honest guidance: concentrated liquidity suits pairs that oscillate
          and generate fees. It suits a strong directional move badly. If you
          expect one token to run, hold it — do not provide liquidity with it.
          {/* decided text (owner, 2026-12-10) */}
          {' '}Pairing a token with a stablecoin such as USDG does not remove
          this: the band still sells the token as it rises, and the gap to
          holding grows with how far the token moves against the dollar. What it
          does remove is a second source of trouble: a stablecoin does not
          trend, so only one side of the pair can move away from the other, and
          the part the band sells becomes dollars that keep their value as long
          as USDG holds its peg, not a second volatile token that can fall on
          its own.
        </p>
        <p>
          <strong>Tokenized stocks are a special case.</strong> NVDA, TSLA, SPY
          and the other stock tokens on the pools page are Robinhood&apos;s own:
          tokenised debt securities issued by Robinhood Assets (Jersey)
          Limited, each backed one to one by a share held at a US custodian.
          What you hold is a claim on that issuer, not the share — no vote, no
          shareholder rights, and dividends arrive as a multiplier on the token
          rather than as cash. Every stock token we list is checked against the
          issuer&apos;s contract before listing; there are no look-alikes among the
          pools IBEX lists. A community pool is different: nobody checks its tokens, and one
          can carry a stock&apos;s name (see <Jump to="community">Community pools</Jump>). Two clocks matter. The share trades in US hours. The
          token&apos;s primary market — the single authorised participant that
          mints and redeems — and its on-chain Chainlink price feed both run on
          Robinhood&apos;s 24-hour market: Sunday 20:00 to Friday 20:00 New York
          time, closed on US market holidays. Inside that window fresh supply
          arrives around the clock and the reference price moves with it.
          Outside it, from Friday evening to Sunday evening and across
          holidays, nothing is minted or redeemed and the feed stands still:
          the pool price is the only price there is, and a band moved then is
          built on whatever the pool alone says. We measured our listed stock
          pools minute by minute and, so far, that window is the calm one:
          weekend volatility is a third to a fifth of the session&apos;s,
          liquidity is deeper, and prices drift with the news rather than snap
          back at the open. So the keeper keeps them around the clock like any
          other pool, and we re-measure after every long weekend. What the data
          did show a squeeze on was a stock token with a meme crowd trading
          against it, which we have not listed. Hence the rule: a stock token
          is only ever listed against a hub asset, never as the other side of
          a meme pool.
        </p>
        <p>
          Other things that can go wrong: a smart contract can have bugs, ours
          included; a pool's gauge can stop emitting; a token can behave
          unexpectedly, including taking a cut of every transfer; and a keeper
          that runs out of gas stops keeping.
        </p>

        </Sec>
        <Sec id="custody" active={active}>
        <h2 id="custody">Custody</h2>
        {/* decided text (owner, 2026-12-10): the vault holds the positions, the user holds a claim on them */}
        <p>
          The vault contract holds every position. The liquidity itself (the
          pool&apos;s position NFT, or the vault&apos;s position in a Uniswap V4
          pool) sits in the vault, or, while it earns emissions, in the
          pool&apos;s gauge, staked for the vault, which alone can take it back.
          The vault records which address each
          position belongs to. What you hold is that claim: only the address
          that opened a position can withdraw it, and the vault pays out only to
          that address.
        </p>
        <p>
          Positions belong to the address that opened them. The keeper is
          authorised to rebalance and to claim — nothing more. It cannot
          withdraw, cannot send funds anywhere else, and cannot be redirected.
          You can withdraw your whole position at any time without asking anyone, and the gas
          tank is withdrawable on the same terms.
        </p>
        <p>
          <strong>IBEX is software, not an adviser.</strong> It runs the rules
          you set on positions you own. The band
          figures it shows are statistics from recorded pool behaviour, not a
          recommendation to anyone in particular, and nothing on this site is
          an offer of anything to anyone anywhere. Whether to provide liquidity,
          in which pool, at what width and for how long is your decision. If a
          version of IBEX ever makes those decisions for you and charges for
          it, it will say so plainly and it will not appear before we have
          taken proper advice on how it may be offered.
        </p>

        </Sec>
        <Sec id="contracts" active={active}>
        <h2 id="contracts">Contracts</h2>
        <h3>Robinhood Chain</h3>
        <ul className="dlinks">
          <li><a href={scan2(VAULT2)} target="_blank" rel="noreferrer">Vault (IBEX V2)</a>
            <code>{VAULT2}</code>
            <span className="dsmall">holds every position; deposits go here</span></li>
          <li><a href={scan2(GAS_BANK2)} target="_blank" rel="noreferrer">Gas meter</a>
            <code>{GAS_BANK2}</code></li>
          <li><a href={scan2(ZAP)} target="_blank" rel="noreferrer">Zap</a>
            <code>{ZAP}</code></li>
          {ZAP_V4 && (
            <li><a href={scan2(ZAP_V4)} target="_blank" rel="noreferrer">Zap for Uniswap V4</a>
              <code>{ZAP_V4}</code>
              <span className="dsmall">one swap in the V4 pool you are in; it keeps nothing and has no owner</span></li>
          )}
          <li><a href={scan2(V4_ADAPTER)} target="_blank" rel="noreferrer">Uniswap V4 adapter</a>
            <code>{V4_ADAPTER}</code>
            <span className="dsmall">places and removes the vault&apos;s liquidity in Uniswap V4 pools</span></li>
          {/* decided text (owner, 2026-12-06; V4 stack audit, 2026-12-06: the second adapter and its factory were never listed) */}
          <li><a href={scan2(V4_HOOK_ADAPTER)} target="_blank" rel="noreferrer">Uniswap V4 adapter for hooks and ETH</a>
            <code>{V4_HOOK_ADAPTER}</code>
            <span className="dsmall">the vault&apos;s liquidity in V4 pools with a hook, ETH or a hook-set fee</span></li>
          <li><a href={scan2(V4_HOOK_FACTORY)} target="_blank" rel="noreferrer">Uniswap V4 facade factory</a>
            <code>{V4_HOOK_FACTORY}</code>
            <span className="dsmall">makes the contracts IBEX reads V4 prices through</span></li>
          <li><a href={scan2(V4_PRICE_REF)} target="_blank" rel="noreferrer">Uniswap V4 price reference</a>
            <code>{V4_PRICE_REF}</code>
            <span className="dsmall">the listed pools a V4 pool&apos;s price is compared with; a change is queued for a day</span></li>
          {/* Auditor, full sweep 5: the observed venue's contracts were missing, the read tank among them */}
          {V4_OBSERVED_ADAPTER && <>
            <li><a href={scan2(V4_OBSERVED_ADAPTER)} target="_blank" rel="noreferrer">Uniswap V4 adapter for pools priced by their own trading</a>
              <code>{V4_OBSERVED_ADAPTER}</code>
              <span className="dsmall">the vault&apos;s liquidity in V4 pools with one token IBEX has a price for</span></li>
            <li><a href={scan2(V4_OBSERVED_CAPS)} target="_blank" rel="noreferrer">Their caps</a>
              <code>{V4_OBSERVED_CAPS}</code>
              <span className="dsmall">the most a position, a pool and all such pools may hold</span></li>
            <li><a href={scan2(V4_OBSERVER)} target="_blank" rel="noreferrer">Price observer</a>
              <code>{V4_OBSERVER}</code>
              <span className="dsmall">keeps the reads IBEX takes of those pools&apos; prices</span></li>
          </>}
          {READ_TANK && (
            <li><a href={scan2(READ_TANK)} target="_blank" rel="noreferrer">Read tank</a>
              <code>{READ_TANK}</code>
              <span className="dsmall">holds the ETH you pay in for those reads; what is not used can be taken back</span></li>
          )}
          <li><a href={scan2(ADMIN2)} target="_blank" rel="noreferrer">Admin timelock</a>
            <code>{ADMIN2}</code>
            <span className="dsmall">owns and administers the vault; approval-granting calls queue for 24 hours before they can run</span></li>
        </ul>
        <VaultCode />
        <p className="dsmall">
          The first version, IBEX V1, closed on 25 November 2026: it is paused, holds no
          positions and has no keeper; withdrawals from it stay open. Its vault{' '}
          <a href={scan2(VAULT)} target="_blank" rel="noreferrer"><code>{VAULT}</code></a>, gas
          meter{' '}
          <a href={scan2(GAS_BANK)} target="_blank" rel="noreferrer"><code>{GAS_BANK}</code></a>{' '}
          and admin timelock{' '}
          <a href={scan2(ADMIN)} target="_blank" rel="noreferrer"><code>{ADMIN}</code></a>.
        </p>
        <p className="dsmall">
          Robinhood Chain is chain 4663 and Base is chain 8453. Read the source on the explorer before you deposit.
        </p>
        <p>
          The admin timelock is the only thing that can change the vault. It
          owns the vault and the upgrade path, and every change that could
          touch your position — a new keeper, a treasury or code
          change, a pool IBEX lists — has to be queued there and sits in public view for 24 hours
          before it can run. Anyone watching the contract sees it coming. A community pool is
          the exception: anyone can list one at once, and a new pool cannot touch a position
          in another pool. The
          instant admin powers are the brakes — pause, removing a pool,
          revoking a keeper, revoking a token allowance — and four small
          knobs: position caps, fee exemptions, clearing a referrer, and opening or closing
          public listing. None
          of them can stop a withdrawal, and none of them can move funds.
          Pausing, or removing a pool, does pause the keeper&apos;s automatic
          stop-loss sells until it is undone; your own withdrawal is never
          paused. The zap that stop-loss sells route through on up. and Uniswap V3 is owned by the
          timelock too, since 29 November 2026: changing its routes takes the
          same day. The one they route through on Uniswap V4 has no owner and no settings. The
          fee rates and the tuning
          settings — allowed band widths, the price-check and slippage bounds
          — are queued too, so a fee change gets the same day of notice as
          everything else. The September 2026 review found one brake that
          could block exits, pulling a position adapter&apos;s approval, and
          the timelock was replaced the same day with a version that queues
          that call like any other change, then again that night to queue the
          fee and tuning knobs. So the day of notice is also a day in which
          you can leave. One exception: if a farm&apos;s gauge stops releasing staked
          positions, getting a staked position out goes through the timelock, so it
          takes at least a day, and longer if the gauge itself will not let go. Since {V8_SINCE} the timelock is version 8, whose only
          change is a delay of 24 hours instead of one.
        </p>
        {BASE_SCAN && (<>
        <h3>Base</h3>
        <ul className="dlinks">
          <li><a href={scanBase(BASE_VAULT)} target="_blank" rel="noreferrer">Vault</a>
            <code>{BASE_VAULT}</code></li>
          <li><a href={scanBase(BASE_ADMIN)} target="_blank" rel="noreferrer">Admin timelock</a>
            <code>{BASE_ADMIN}</code></li>
          <li><a href={scanBase(BASE_GAS_BANK)} target="_blank" rel="noreferrer">Gas meter</a>
            <code>{BASE_GAS_BANK}</code></li>
          <li><a href={scanBase(BASE_UNI_ADAPTER)} target="_blank" rel="noreferrer">Uniswap V3 adapter</a>
            <code>{BASE_UNI_ADAPTER}</code></li>
          <li><a href={scanBase(BASE_V4_ADAPTER)} target="_blank" rel="noreferrer">Uniswap V4 adapter</a>
            <code>{BASE_V4_ADAPTER}</code></li>
          <li><a href={scanBase(BASE_V4_HOOK_ADAPTER)} target="_blank" rel="noreferrer">Uniswap V4 adapter for hooks and ETH</a>
            <code>{BASE_V4_HOOK_ADAPTER}</code></li>
          <li><a href={scanBase(BASE_ZAP)} target="_blank" rel="noreferrer">Zap</a>
            <code>{BASE_ZAP}</code></li>
          <li><a href={scanBase(BASE_ZAP_V4)} target="_blank" rel="noreferrer">Zap for Uniswap V4</a>
            <code>{BASE_ZAP_V4}</code></li>
          <li><a href={scanBase(BASE_PRICE_REF)} target="_blank" rel="noreferrer">Uniswap V4 price reference</a>
            <code>{BASE_PRICE_REF}</code></li>
        </ul>
        </>)}

        </Sec>
        <Sec id="audit" active={active}>
        <h2 id="audit">Security review</h2>
        <p>
          Before the public open, the whole codebase — contracts, keeper, scout,
          web app, log relay — went through a full review on 7 September 2026:
          five independent passes, one per area, each reporting only defects
          with a concrete failure scenario, then a sixth pass over the fixes.
          No critical finding in any area. Eight high-severity findings, none in
          the contracts, all fixed and deployed the same day; every medium
          outside the contracts likewise.
        </p>
        <p>
          The contracts came back with two mediums and eight lows, none of which
          puts principal at risk from outside the admin key, and each of which
          needs a redeploy or a timelock change rather than a hotfix. They are
          recorded with their mitigations rather than papered over. The one that
          mattered most, an instant brake that could block exits for the notice
          hour, is closed: the timelock contract was replaced the same evening.
          The emergency-unstake path that could strand a position if the gauge
          refuses is fixed in a new adapter. On V1 the sixteen gauged pools
          listed before the fix kept the old adapter and a runbook guard, because
          moving a live position between adapters is what would strand it; every
          IBEX V2 pool uses the fixed adapter, and V1 is now closed. A handful of
          liveness edges remain. The full write-up, including what was checked and
          found sound and the short list left open, is{' '}
          <a href="/final_audit_2026-09-07.md" target="_blank" rel="noreferrer">
            final_audit_2026-09-07.md
          </a>{' '}
          (the same file is docs/final_audit_2026-09-07.md in the repository).
        </p>
        <p>
          The second review, the one the launch gate asks for again before any
          app-store build, ran the same evening over the code as it stood
          after the first batch, timelock v5 and adapter v2 included. No
          critical or high finding in the contracts, which now match the
          repository build byte for byte; the two highs it did find were in
          the numbers you see, not in the vault: the yield model had been
          crediting trading fees to positions that are staked in a gauge,
          which on this exchange earn emissions instead, so gauged pools&apos;
          net figures were overstated; and the recommender was on course to
          run out of memory on its box within a week. Both are fixed, with the
          rest of that pass&apos;s findings, in{' '}
          <a href="/final_audit_2026-09-07_gate2.md" target="_blank" rel="noreferrer">
            final_audit_2026-09-07_gate2.md
          </a>. Three contract lows from it wait on a decision and are recorded
          there with their mitigations.
        </p>
        <p>
          The third review ran on 17 September 2026, over IBEX V2 as deployed:
          the diamond, shapes, the emissions-or-fees choice and its two cuts,
          the dashboard&apos;s own history index and the relay&apos;s rate limit.
          Same shape: five independent passes, then a sixth over the fixes,
          which caught three fixes that fell short before they shipped. No
          critical finding. One medium in the contracts: emissions earned
          before an admin repoints a pool&apos;s reward adapter to none would be
          swept into the vault and never paid, which needs a facet change and
          is queued for the next cut; until then the runbook forbids that
          repoint. Everything else of weight is fixed and deployed with this
          page, including a dashboard bug that read the emissions-or-fees flag
          from the wrong contract description and would have shown a fees-mode
          position as broken, with a repair button that reversed the choice.
          The write-up is{' '}
          <a href="/final_audit_2026-09-17.md" target="_blank" rel="noreferrer">
            final_audit_2026-09-17.md
          </a>.
        </p>

        </Sec>
        <Sec id="disclaimer" active={active}>
        <h2 id="disclaimer">Disclaimer</h2>
        <p>
          <strong>Nothing here is advice.</strong> This site and the IBEX
          software describe and operate a tool. Nothing on it is investment,
          financial, legal or tax advice, an offer to sell or a solicitation to
          buy any asset, or a recommendation to anyone in particular. The
          figures shown — capacity, band shapes, APR, PnL — are statistics
          computed from recorded on-chain behaviour and from prices at the
          moment they are read. They describe the past and the present, not
          the future, and they can be wrong.
        </p>
        <p>
          <strong>You can lose everything you deposit.</strong> Providing
          concentrated liquidity carries impermanent loss, which on a trending
          pair can exceed all income; the tokens themselves can fall to zero;
          gauge emissions can be cut or stop; a pool can become too thin to
          exit at a fair price. IBEX cannot prevent any of this — see{' '}
          <Jump to="risk">What it does not protect you from</Jump>.
        </p>
        <p>
          <strong>The software is provided as is.</strong> IBEX is a set of
          smart contracts and a keeper. Smart contracts can contain bugs, ours
          included, and audits reduce that risk without removing it. IBEX also
          depends on systems it does not control: the chain it runs on (Robinhood Chain or Base) and its RPC
          nodes, the up. and Uniswap contracts, the gauges, the tokenized-stock
          issuers, price feeds and the internet. Any of them can fail, pause,
          change or be attacked, and the keeper can stop keeping when its tank
          is empty or the chain is unreachable. No warranty of any kind is
          given, and to the fullest extent the law allows, the people who
          build and run IBEX accept no liability for any loss arising from its
          use.
        </p>
        <p>
          <strong>You are responsible for your own decisions and your own
          compliance.</strong> Your positions sit in the vault contract under
          your address, and IBEX never decides for you: what to deposit, in which pool, at what width and
          for how long is your choice, made with your own keys. It is your
          responsibility to determine whether using IBEX is lawful for you
          where you are, and it must not be used where that is prohibited.
          These pages change as the software does; the contracts on chain,
          not this text, are what binds.
        </p>

        </Sec>
        <Sec id="terms" active={active}>
        <h2 id="terms">Terms and licence</h2>
        <p>
          <strong>Using the contracts is permissionless.</strong> Anyone may
          call the IBEX contracts on chain, with any software, on the terms
          the contracts themselves enforce. Using this site means accepting
          the <Jump to="disclaimer">disclaimer</Jump> above.
        </p>
        <p>
          <strong>The code is licensed, not free for the taking.</strong>{' '}
          Contracts deployed before 16 October 2026 were published under the
          MIT licence and stay that way. Everything deployed or published from
          that date on — contracts, keeper, this interface and these pages —
          is licensed under the Business Source License 1.1: you may read,
          copy and modify it for non-production use, and it turns into the MIT
          licence on 16 October 2030. Running a copy of it as a product before
          then needs a licence from us.
        </p>
        <p>
          <strong>The name is ours.</strong> IBEX, the ibex mark and the look
          of this site identify this project. No licence to them is given;
          please do not present another product under them.
        </p>
        <p>
          © 2026 IBEX. All rights reserved except as stated above.
        </p>
        </Sec>
        <nav className="dpn" aria-label="Previous and next section">
          {prev ? <a href={route(`/docs/${prev[0]}`)}>← {prev[1]}</a> : <span />}
          {next ? <a href={route(`/docs/${next[0]}`)}>{next[1]} →</a> : <span />}
        </nav>
      </main>

      </div>
      <footer className="dfoot">
        <button className="dback" onClick={onHome}>← IBEX</button>
        <span>
          © 2026 IBEX · {footChains()} ·{' '}
          <a href="https://github.com/IBEX-cmd/IBEX" target="_blank" rel="noreferrer">GitHub</a>
        </span>
      </footer>
    </div>
  )
}
