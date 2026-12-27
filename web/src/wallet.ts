// Wallet connect + transaction pipeline for the IBEX app.
// viem only — the wallet the user already has signs; nothing here ever holds
// a key. Two ways in (2026-09-06):
//   injected      — a browser extension (Rabby, MetaMask) or a wallet's own
//                   in-app browser, which put a provider on window.ethereum
//   walletconnect — WalletConnect v2 (Reown): a QR code on desktop, a deep
//                   link on a phone, into Rabby Mobile, MetaMask Mobile and
//                   the rest. The only way in from a plain mobile browser or a
//                   store-wrapped build, where nothing is injected.
// Whichever connected is `provider`; sendTx never looks at window.ethereum
// directly again.
import { useSyncExternalStore } from 'react'
import { createWalletClient, custom, type Abi, type Address, type TransactionReceipt } from 'viem'
import { onPageNetwork } from './network'
import { CHAIN_FACTS, chainOfHash, FACTS } from './chainfacts'
import { offeredChains, otherShown, pageAccount, sessionAccounts } from './wcchains'
import { browserEnv, makeTab, type Busy } from './wctab'
import { client, robinhoodChain } from './chain'
import { WC_PROJECT_ID } from './net'
import { minedReceipt, TxReplaced } from './replaced'

interface EthProvider {
  request: (a: { method: string; params?: unknown[] }) => Promise<unknown>
  on?: (event: string, cb: (payload: unknown) => void) => void
}
declare global { interface Window { ethereum?: EthProvider } }

export type WalletKind = 'injected' | 'walletconnect'
// which way the last session came in, for restore(). One name for every chain's pages: a wallet is one wallet, and
// a WalletConnect session is one session that carries every shown chain (design 29.25)
const KIND_KEY = 'ibex.wallet'
// the WalletConnect account, for a tab that may only watch it (design 29.26): written by the tab that holds the
// client, read by the others. Display only: a tab that takes the wallet over reads its account from the session.
const ADDR_KEY = 'ibex.wallet.addr'
// this tab gave the wallet to another tab and reloaded: it does not ask for it back until it is shown again
const GAVE_KEY = 'ibex.wc.gave'
const lsSet = (k: string, v: string) => { try { localStorage.setItem(k, v) } catch { /* fine */ } }
const lsDel = (k: string) => { try { localStorage.removeItem(k) } catch { /* fine */ } }
const lsGet = (k: string): string | null => { try { return localStorage.getItem(k) } catch { return null } }
// The mark is for ONE reload: it is read and removed when the page starts, and kept in memory until this tab is
// shown again or its button is pressed. A later reload of the same tab finds no mark and asks as any tab does.
let gave = ((): boolean => {
  try { const g = sessionStorage.getItem(GAVE_KEY) === '1'; sessionStorage.removeItem(GAVE_KEY); return g } catch { return false }
})()
const gaveMark = (on?: boolean): boolean => {
  if (on === true) { try { sessionStorage.setItem(GAVE_KEY, '1') } catch { /* fine */ } }
  if (on === false) gave = false
  return gave
}

// Wording, design 29.26: the owner's approved text (2026-12-27), every line below, MOVED_STEP_LINE and RUN_LINE
// included. A change needs his approval again.
/** over a watching tab's read-only address, with the button */
export const WATCH_LINE = 'Your wallet is connected in another tab of IBEX.'
export const WATCH_BUTTON = 'Use it here'
const BUSY_LINE = "The other tab is waiting for your wallet's answer. Finish or reject it there, or close that tab. Then press again."
const PAIRING_LINE = 'The other tab is showing a QR code to connect a wallet. Finish or close it there first. Then press again.'
const FORCED_LINE = "Another IBEX tab did not answer. If your wallet's answers do not arrive here, close the other tab."
const TAKEN_LINE = "Your wallet was moved to another IBEX tab. If you were waiting for the wallet here, its answer may not arrive: check your wallet's history before sending again."
const MOVED_LINE = 'Your wallet is now connected in another tab of IBEX, so nothing was sent from here.'
/** the same, between two steps of one press, when an earlier step went through */
export const MOVED_STEP_LINE = 'Your wallet is now connected in another tab of IBEX, so this step was not sent. What you confirmed before it has gone through.'
const RUN_LINE = 'The other tab is in the middle of an action. Let it finish there, then press again.'
/** a send or a connect refused in a tab that gave its WalletConnect wallet to another tab */
export class WalletMoved extends Error {}
/** connect()'s refusal while another tab is in the middle of something with the wallet */
export class TabBusy extends Error {}

type WcProvider = EthProvider & {
  accounts: string[]; chainId: number
  connect: () => Promise<void>; disconnect: () => Promise<void>
  session?: unknown
  /** the client under the provider: its setDefaultChain sets the chain in this page and cannot reach the wallet */
  signer?: { setDefaultChain?: (chain: string) => void }
}

let account: Address | null = null
let provider: EthProvider | null = null
let wcProvider: WcProvider | null = null
const wiredProviders = new WeakSet<object>()
const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())

/** What a tab that is not the holder shows. `watch`: the wallet is connected in another tab (its address, when the
 *  holder has written one). `note`: one line about a hand-over that did not go the ordinary way. */
export interface TabState { watch: { addr: Address | null } | null; note: string | null }
let tabState: TabState = { watch: null, note: null }
const setTab = (next: Partial<TabState>) => { tabState = { ...tabState, ...next }; emit() }
export function useTabState(): TabState {
  return useSyncExternalStore((cb) => { subs.add(cb); return () => { subs.delete(cb) } }, () => tabState)
}
const watchedAddr = (): Address | null => { const a = lsGet(ADDR_KEY); return a && /^0x[0-9a-fA-F]{40}$/.test(a) ? a as Address : null }

// what a tab is in the middle of: a hand-over never reloads it then (design 29.26, "busy")
let asking = 0       // requests with the wallet, a connect through a browser wallet included
let pairing = 0      // the WalletConnect window to connect a wallet
let sending = 0      // sendTx calls not yet ended, the wait for the receipt included
let runs = 0         // a page's actions in progress: one press can be several transactions, and it ends when the page has said its result
let reloadWhenIdle = false
let lastEndAt = 0   // when a send or an action last ended in this tab: its result gets eight seconds on screen before a reload
let reloadTimer: ReturnType<typeof setTimeout> | null = null
let lastSendAt = 0   // when a send last ended in this tab
let bare = false     // this tab had no wallet when it let go: only a send's result is worth the wait
const reloadIfIdle = () => {
  if (!reloadWhenIdle || runs !== 0 || sending !== 0 || asking !== 0 || pairing !== 0 || typeof location === 'undefined') return
  const left = (bare ? lastSendAt : lastEndAt) + 8000 - Date.now()
  if (left <= 0) { location.reload(); return }
  // the wait ends in another look, never in the reload itself: a new action may have begun in the meantime
  if (reloadTimer === null) reloadTimer = setTimeout(() => { reloadTimer = null; reloadIfIdle() }, left)
}
const busyNow = (): Busy | null => pairing > 0 ? 'pairing' : asking > 0 ? 'wallet' : runs > 0 ? 'run' : null
/** A page's whole action, from the press to its result on screen: the tab does not give the wallet away inside
 *  it, between two of its transactions either (a swap landed and the deposit still to send; a deposit confirmed
 *  and its panic sell still to set), and does not reload over it. */
export async function inRun<T>(f: () => Promise<T>): Promise<T> {
  runs++
  try { return await f() } finally { runs--; lastEndAt = Date.now(); reloadIfIdle() }
}

/** This tab stops being the one that holds the WalletConnect client: nothing calls the client again (any call would
 *  reopen its connection), its connection is closed, and the page reloads as soon as nothing is in progress. */
async function letGo(): Promise<void> {
  const wc = wcProvider
  wcSpent = true
  // a tab that kept the lock but now uses a browser wallet (it opened the WalletConnect window and closed it, or
  // disconnected WalletConnect and connected an extension) keeps that wallet: only its unused client goes
  if (!provider || provider === wc) {
    const had = provider !== null
    account = null; provider = null
    moved = true
    // a tab that had no wallet refuses nothing for long: it reloads as soon as nothing is in progress, unless a
    // send ended here in the last eight seconds (it may have sent, shown its result and disconnected)
    if (had) setTab({ note: WATCH_LINE }); else bare = true
  }
  emit()
  try {
    const relayer = (wc as unknown as { signer?: { client?: { core?: { relayer?: { transportClose?: () => Promise<void> } } } } } | null)?.signer?.client?.core?.relayer
    await relayer?.transportClose?.()
  } catch { /* the reload closes it */ }
}
/** The wallet a tab has is the one picked LAST (Checker, 2026-12-27). Every Connect press takes a number; `settled`
 *  is the number of the press that last SET the wallet, or of the last Disconnect. A Connect that ends in a refusal
 *  settles nothing, so it cancels nothing: an earlier Connect still waiting for its answer goes on. A Connect whose
 *  answer comes after a LATER press has settled sets nothing. A restore at page load, or a client still loading,
 *  sets nothing once anything has settled since it began. */
let presses = 0
let settled = 0
let moved = false     // this tab gave its WalletConnect wallet away: nothing is sent from it any more
let wcSpent = false   // this tab's WalletConnect client is closed for good: a new one needs the reload
const tab = makeTab(browserEnv(), {
  busy: busyNow,
  give: letGo,
  gone: (forced) => {
    gaveMark(true)
    // the line is for a tab that lost its wallet in the middle of a send; a tab on a browser wallet lost nothing
    if (forced) { const lost = sending > 0 && provider !== null && provider === wcProvider; void letGo(); if (lost) setTab({ note: TAKEN_LINE }) }
    reloadWhenIdle = true
    reloadIfIdle()
  },
})

/** EIP-6963: every injected wallet announces itself; window.ethereum is only
 *  whichever extension won the race for it. With two extensions installed the
 *  page used to ask the wrong one — a session MetaMask held went unseen on
 *  load, and Connect waited on a prompt the other extension never showed
 *  (user, 2026-09-10: "the page shows me as disconnected, but I am connected"). */
interface Announced { info: { uuid: string; name: string; rdns: string }; provider: EthProvider }
const announced: Announced[] = []
if (typeof window !== 'undefined') {
  window.addEventListener('eip6963:announceProvider', (e) => {
    const d = (e as CustomEvent<Announced>).detail
    if (d?.provider && !announced.some((a) => a.info.uuid === d.info.uuid)) announced.push(d)
  })
  window.dispatchEvent(new Event('eip6963:requestProvider'))
}
/** every injected provider the page can see, announced ones first */
const injectedProviders = (): EthProvider[] => {
  const out: EthProvider[] = announced.map((a) => a.provider)
  if (window.ethereum && !out.includes(window.ethereum)) out.push(window.ethereum)
  return out
}
const withTimeout = <T,>(p: Promise<T>, ms: number, msg: string): Promise<T> =>
  new Promise<T>((res, rej) => {
    const t = setTimeout(() => rej(new Error(msg)), ms)
    p.then((v) => { clearTimeout(t); res(v) }, (e) => { clearTimeout(t); rej(e) })
  })
/** The injected wallet that already holds a session for this site (eth_accounts
 *  is silent), else null. Asked in turn, a few seconds each. */
async function injectedWithSession(): Promise<{ p: EthProvider; accs: string[] } | null> {
  for (const p of injectedProviders()) {
    try {
      const accs = (await withTimeout(p.request({ method: 'eth_accounts' }), 3000, 'no answer')) as string[]
      if (accs?.length) return { p, accs }
    } catch { /* this one is asleep or has no session: try the next */ }
  }
  return null
}

export function useAccount(): Address | null {
  return useSyncExternalStore(
    (cb) => { subs.add(cb); return () => { subs.delete(cb) } },
    () => account,
  )
}

/** Dev-only local signer for fork rehearsals: with `vite --mode fork` and
 *  VITE_DEV_PK set (an anvil test key, never a real one) the app "connects" to
 *  an in-page provider that signs with that key against VITE_RPC. Guarded on
 *  import.meta.env.DEV, so a production bundle contains no signer path. */
const DEV_PK: string | null = import.meta.env.DEV && import.meta.env.VITE_DEV_PK ? String(import.meta.env.VITE_DEV_PK) : null
let devProviderP: Promise<EthProvider> | null = null
function devProvider(): Promise<EthProvider> {
  if (!devProviderP) devProviderP = (async () => {
    const { privateKeyToAccount } = await import('viem/accounts')
    const { http } = await import('viem')
    const acct = privateKeyToAccount(DEV_PK as `0x${string}`)
    const rpc = import.meta.env.VITE_RPC ? String(import.meta.env.VITE_RPC) : robinhoodChain.rpcUrls.default.http[0]
    const wc = createWalletClient({ account: acct, chain: robinhoodChain, transport: http(rpc) })
    const big = (v: unknown) => v === undefined || v === null ? undefined : BigInt(v as string)
    const p: EthProvider = {
      request: async ({ method, params }) => {
        if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [acct.address]
        if (method === 'eth_chainId') return `0x${robinhoodChain.id.toString(16)}`
        if (method === 'wallet_switchEthereumChain' || method === 'wallet_addEthereumChain') return null
        if (method === 'eth_sendTransaction') {
          const t = (params as Record<string, string>[])[0]
          return wc.sendTransaction({ to: t.to as Address, data: t.data as `0x${string}`, value: big(t.value), gas: big(t.gas) })
        }
        /* eslint-disable @typescript-eslint/no-explicit-any */
        return (client.request as any)({ method, params })
      },
    }
    return p
  })().catch((e) => { devProviderP = null; throw e })
  return devProviderP
}

export const hasWallet = () => DEV_PK !== null || (typeof window !== 'undefined' && (!!window.ethereum || announced.length > 0))
export const hasWalletConnect = () => WC_PROJECT_ID.length > 0

async function ensureChain(p: EthProvider) {
  const chainId = `0x${robinhoodChain.id.toString(16)}`
  try {
    await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId }] })
  } catch {
    // wallet doesn't know the chain yet (EIP-3085) — offer to add it
    await p.request({
      method: 'wallet_addEthereumChain',
      params: [{
        chainId,
        chainName: robinhoodChain.name,
        nativeCurrency: robinhoodChain.nativeCurrency,
        rpcUrls: [...robinhoodChain.rpcUrls.default.http],
        blockExplorerUrls: [robinhoodChain.blockExplorers.default.url],
      }],
    })
  }
}

/** The WalletConnect provider is ~1 MB of modal and relay code, so it is
 *  fetched only when someone asks for it (or a saved session needs it). */
let wcInitP: Promise<WcProvider> | null = null
function wcInit(): Promise<WcProvider> {
  // memoised as a promise, not a value: restore() on load and a tap on the
  // button can overlap, and two inits would open two relay clients over the
  // same storage
  if (!wcInitP) wcInitP = wcInitOnce().catch((e) => { wcInitP = null; throw e })
  return wcInitP
}
async function wcInitOnce(): Promise<WcProvider> {
  const { EthereumProvider } = await import('@walletconnect/ethereum-provider')
  // ONE session for every chain's pages, in WalletConnect's own store under its own names (design 29.25): a wallet
  // keeps one session per site, so a page offers every chain the switch shows and each page uses its own
  const others = otherShown(CHAIN_FACTS, FACTS.id)
  const p = await EthereumProvider.init({
    projectId: WC_PROJECT_ID,
    // Ethereum mainnet beside our chains so a wallet that has never seen ours
    // can still form a session; ensureChain then asks it to add the chain
    optionalChains: offeredChains(robinhoodChain.id, others),
    // a node for the page's own chain alone: a page holds one chain's addresses and reads nowhere else
    rpcMap: { [robinhoodChain.id]: robinhoodChain.rpcUrls.default.http[0] },
    showQrModal: true,
    qrModalOptions: { themeMode: 'dark' },
    metadata: {
      name: 'IBEX', description: `Concentrated liquidity on ${FACTS.name}, kept for you.`,
      url: location.origin, icons: [`${location.origin}/favicon.svg`],
    },
  })
  wcProvider = p as unknown as WcProvider
  return wcProvider
}

function wire(p: EthProvider) {
  if (!p.on || wiredProviders.has(p)) return
  wiredProviders.add(p)
  p.on('accountsChanged', (a) => {
    // a wired-but-retired provider (injected, after the user moved to
    // WalletConnect) must not overwrite the live account: the dashboard
    // would show its address as owner and sign through the other wallet
    // (gate-2 review 2026-09-07)
    if (provider !== p) return
    account = ((a as string[])[0] as Address | undefined) ?? null
    // the wallet's pick stands. WalletConnect lists the accounts of the chain the WALLET stands on, though: a pick
    // the session lists for another chain and not for this page's gives way to the session's account for the page's
    if (account && p === wcProvider) account = pageAccount(wcProvider.session, robinhoodChain.id, account) as Address
    if (p === wcProvider) { if (account) lsSet(ADDR_KEY, account); else lsDel(ADDR_KEY) }
    if (!account) provider = null
    emit()
  })
  p.on('chainChanged', () => emit())
  p.on('disconnect', () => {
    // injected wallets fire this for RPC connectivity loss too, not only a
    // user disconnect: drop the live account but keep the saved kind, so a
    // reload restores silently once the wallet is back (audit 2026-09-07).
    // A WalletConnect disconnect is the real thing and forgets the session.
    if (provider === p) {
      account = null; provider = null
      if (p === wcProvider) { lsDel(KIND_KEY); lsDel(ADDR_KEY) }
    }
    emit()
  })
}

/** injected when the page has one, else WalletConnect; `kind` forces one. */
export async function connect(kind?: WalletKind): Promise<Address> {
  const k: WalletKind = kind ?? (hasWallet() ? 'injected' : 'walletconnect')
  if (moved || (wcSpent && k === 'walletconnect')) throw new WalletMoved(MOVED_LINE)
  // the window to connect a wallet counts as "pairing" until a wallet has approved; what follows (the network
  // prompt) is a request with the wallet like any other
  const pick = ++presses
  const c = { pairing: k === 'walletconnect' }
  if (c.pairing) pairing++; else asking++
  const paired = () => { if (c.pairing) { c.pairing = false; pairing--; asking++ } }
  try { return await connectOnce(k, paired, pick) } finally { if (c.pairing) pairing--; else asking--; reloadIfIdle() }
}
async function connectOnce(k: WalletKind, paired: () => void, pick: number): Promise<Address> {
  let p: EthProvider
  let accs: string[]
  let forced = false
  if (k === 'walletconnect') {
    if (!hasWalletConnect()) throw new Error('WalletConnect is not configured on this build.')
    // one tab at a time holds the client (design 29.26): the tab that holds it is asked first, and gives it up
    // unless it is in the middle of something with the wallet
    const t = await tab.take()
    if (t.r === 'wallet') throw new TabBusy(BUSY_LINE)
    if (t.r === 'pairing') throw new TabBusy(PAIRING_LINE)
    if (t.r === 'run') throw new TabBusy(RUN_LINE)
    forced = t.forced
    gaveMark(false)
    const wc = await wcInit()
    // a session the browser still holds: connect() would start a new pairing
    // whose modal never opens and never rejects. Reuse it if it carries an
    // account for THIS page's chain, otherwise clear it and pair afresh. Where the browser has the lock this tab is
    // the only one with a client (design 29.26), so ending a session here takes it from no other tab's hands. Where
    // it has none (t.r 'off') every tab has a client: a session that serves another shown chain may be in use in
    // another tab, and is NOT ended; the wallet is asked to add this page's chain to it instead (ensureChain below).
    const inUse = t.r === 'off' && otherShown(CHAIN_FACTS, FACTS.id).some((id) => sessionAccounts(wc.session, id).length)
    if (wc.session && !inUse && !sessionAccounts(wc.session, robinhoodChain.id).length) {
      // if the provider's disconnect throws, its own reset is not run and the session stays: no pairing starts
      // below, and the wallet is asked to add this page's chain to that session (ensureChain)
      try { await wc.disconnect() } catch { /* the session may stay: see above */ }
      lsDel(ADDR_KEY)
      // the session is ended: the saved way in goes NOW, not after the pairing, so that a tab closed with its QR
      // window open leaves no other tab saying the wallet is connected in another tab
      if (!wc.session && lsGet(KIND_KEY) === 'walletconnect') lsDel(KIND_KEY)
    }
    try {
      // the QR / deep-link modal; resolves once a wallet has approved
      if (!wc.session) await wc.connect()
    } finally {
      // the window was closed, or the pairing failed, and no session is left (an old one was ended above, or was
      // gone already): a saved WalletConnect way in is now false. It goes, so that the other tabs stop saying the
      // wallet is connected in another tab (they hear the storage event), and so does this tab's own watching
      // line, which no event reaches and which goes whatever is saved (this tab holds the lock: it watches nobody).
      // Only while this tab HOLDS the lock at this moment, so is the one client: without a lock another tab's client
      // may hold a session this one has not seen, and a tab whose lock was taken by force while its window was open
      // (it was suspended) would remove the names the taking tab has just saved (Checker, 2026-12-27).
      if (!wc.session && tab.holding()) {
        if (lsGet(KIND_KEY) === 'walletconnect') { lsDel(KIND_KEY); lsDel(ADDR_KEY) }
        setTab({ watch: null })
      }
    }
    paired()
    p = wc
    // the session's accounts for this page's chain; a wallet that approved none for it yet is asked to add the
    // chain below (ensureChain), with the accounts it did give
    const mine = sessionAccounts(wc.session, robinhoodChain.id)
    accs = mine.length ? mine : wc.accounts
  } else if (DEV_PK) {
    p = await devProvider()
    accs = (await p.request({ method: 'eth_accounts' })) as string[]
  } else {
    const cands = injectedProviders()
    if (!cands.length) throw new Error('No wallet extension found — install Rabby or MetaMask, or use WalletConnect.')
    if (wcProvider?.session) { try { await wcProvider.disconnect() } catch { /* fine */ } }   // one session at a time
    lsDel(ADDR_KEY)
    // a wallet that already holds a session for this site needs no prompt
    const held = await injectedWithSession()
    if (held) { p = held.p; accs = held.accs }
    else {
      p = cands[0]
      accs = (await withTimeout(p.request({ method: 'eth_requestAccounts' }), 45_000,
        'The wallet did not answer in 45 s. Open its window for a pending prompt; if more than one wallet extension is installed, one of them may be holding the page — disable the others, or use WalletConnect.')) as string[]
    }
  }
  if (!accs?.length) throw new Error('Wallet returned no accounts.')
  try {
    await ensureChain(p)
  } catch (e) {
    const m = String((e as { message?: string })?.message ?? e)
    if (isUserRejection(e) || /not approved|does not support|chainId: eip155/i.test(m)) {
      throw new Error(`Your wallet did not approve ${FACTS.name} (id ${FACTS.id}). Add the chain in the wallet, then connect again.`)
    }
    throw e
  }
  // a later Connect has set the wallet, or the visitor disconnected, while this one waited: it stands, this sets nothing
  if (pick < settled) return accs[0] as Address
  settled = pick
  provider = p
  account = accs[0] as Address
  wire(p)
  lsSet(KIND_KEY, k)
  if (k === 'walletconnect') lsSet(ADDR_KEY, account); else lsDel(ADDR_KEY)
  setTab({ watch: null, note: forced ? FORCED_LINE : null })
  return account
}

/** On page load: pick up a session the wallet still holds, without a prompt.
 *  Injected: eth_accounts is silent. WalletConnect: the relay session is in
 *  localStorage and the provider restores it on init. */
export async function restore(): Promise<void> {
  watchTabs()
  // both pages call this when they open. A tab that already has a wallet keeps it: the saved way in is one name
  // for every tab, and another tab may have connected another kind of wallet since (Checker, 2026-12-27)
  if (provider) return
  const was = settled
  /** no Connect has set a wallet and no Disconnect was pressed since this began, and nothing else set one */
  const still = () => was === settled && !provider
  let k: string | null = null
  try { k = localStorage.getItem(KIND_KEY) } catch { return }
  if (k === 'injected' && DEV_PK) {
    try {
      const p = await devProvider()
      const a = ((await p.request({ method: 'eth_accounts' })) as string[])[0] as Address
      if (still()) { provider = p; account = a; emit() }
    } catch { /* stays disconnected */ }
  } else if (k === 'injected' && injectedProviders().length) {
    try {
      const held = await injectedWithSession()
      if (held && still()) { provider = held.p; account = held.accs[0] as Address; wire(provider); emit() }
    } catch { /* stays disconnected */ }
  } else if (k === 'walletconnect' && hasWalletConnect()) {
    await resume(true)
    // the page this one replaced may not have let go yet
    for (const ms of [300, 1500]) setTimeout(() => { void resume(true) }, ms)
  }
}

/** A saved WalletConnect session, and this tab without the client: take the lock if it is free and the page is
 *  shown, and restore; otherwise watch. Never waits for another tab and never takes by force. `atLoad`: a tab that
 *  gave the wallet away does not ask again at its own reload. */
let resuming = false
async function resume(atLoad: boolean): Promise<void> {
  if (lsGet(KIND_KEY) !== 'walletconnect' || !hasWalletConnect()) { if (tabState.watch) setTab({ watch: null }); return }
  // not during this tab's own pairing either: the page is shown again after the wallet app, and no session exists yet
  if (resuming || moved || wcSpent || provider || pairing > 0) return
  const shown = typeof document === 'undefined' || document.visibilityState === 'visible'
  resuming = true
  const was = settled
  try {
    // a hidden tab asks nothing and says nothing: whether another tab holds the wallet is found out when it is shown
    if (tab.on && !shown) return
    const h = tab.on && atLoad && gaveMark() ? 'elsewhere' : await tab.ask()
    if (h === 'elsewhere') { setTab({ watch: { addr: watchedAddr() } }); return }
    gaveMark(false)
    const wc = await wcInit()
    // the client took its time to load: a Connect or Disconnect pressed meanwhile stands, and this sets nothing
    if (was !== settled || provider) return
    const mine = sessionAccounts(wc.session, robinhoodChain.id)
    if (mine.length) {
      // the chain the provider stands on is saved under one name for every tab and may be another page's: this
      // page's is set in the page, which cannot reach the wallet (never a switch request at load), before the
      // account is taken
      if (wc.chainId !== robinhoodChain.id) wc.signer?.setDefaultChain?.(`eip155:${robinhoodChain.id}`)
      provider = wc; account = mine[0] as Address; wire(wc)
      lsSet(ADDR_KEY, account)
    } else if (h === 'held' && !otherShown(CHAIN_FACTS, FACTS.id).some((id) => sessionAccounts(wc.session, id).length)) {
      // the saved session is gone (ended while no tab was open), or serves no chain the site shows: say so to the
      // other tabs, or they would show the watching line for a wallet that is connected nowhere. A session that
      // serves another shown chain stays: this page shows no wallet, and that chain's pages restore it.
      lsDel(KIND_KEY); lsDel(ADDR_KEY)
    }
    setTab({ watch: null })
  } catch { /* stays disconnected */ } finally { resuming = false }
}
let watchingTabs = false
function watchTabs() {
  if (watchingTabs || typeof window === 'undefined') return
  watchingTabs = true
  // shown again after having been hidden: the mark of a tab that gave is used up, and a free lock is taken
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { gaveMark(false); void resume(false) } })
  // a page brought back from the browser's page cache has an old client or an old picture: start again
  window.addEventListener('pageshow', (e) => { if (e.persisted && (tab.holding() || tabState.watch)) location.reload() })
  // the holder disconnected, or its account changed
  window.addEventListener('storage', (e) => {
    if (e.key !== KIND_KEY && e.key !== ADDR_KEY) return
    if (tabState.watch && lsGet(KIND_KEY) === 'walletconnect') setTab({ watch: { addr: watchedAddr() } })
    else if (tab.on) void resume(false)   // another tab connected or disconnected: watch it, or stop watching
  })
}

export async function disconnect() {
  settled = ++presses
  const p = provider
  account = null; provider = null
  if (p && p === wcProvider) lsDel(ADDR_KEY)
  lsDel(KIND_KEY)
  setTab({ note: null })
  if (p && p === wcProvider) { try { await wcProvider!.disconnect() } catch { /* session already gone */ } }
}

/** sendTx's refusal when the wallet's account is no longer the one a run began with */
export class AccountChanged extends Error {}

/** How many transactions this page has seen confirm. A run that ends in the user's no compares it with what it
 *  was when the run began, to know whether an earlier step of the same click went through. */
let confirmed = 0
export const confirmedTxs = (): number => confirmed

/** a request that is with the wallet: until its answer this tab is busy and does not give the wallet away */
async function withWallet<T>(f: () => Promise<T>): Promise<T> {
  if (moved) throw new WalletMoved(MOVED_LINE)
  asking++
  try { return await f() } finally { asking-- }
}

/** Simulate → sign → wait for the receipt. Simulation first means a revert
 *  surfaces as a readable reason before the wallet ever pops. */
export async function sendTx(req: {
  address: Address; abi: Abi; functionName: string
  args?: readonly unknown[]; value?: bigint
}, opts?: { onSent?: (hash: `0x${string}`) => void; onReceipt?: (rcpt: TransactionReceipt) => void; blindGas?: bigint; from?: Address | null }): Promise<`0x${string}`> {
  if (moved) throw new WalletMoved(MOVED_LINE)
  // the tab is busy from here until the wallet has answered (a hash, or a refusal): the reads before the wallet
  // request are part of the send, and a tab that gave the wallet away in between would still send through its old
  // provider and reopen its closed connection (Auditor, 2026-12-27)
  sending++; asking++
  let open = true
  const answered = () => { if (open) { open = false; asking-- } }
  try { return await sendOnce(req, opts, answered) } finally { answered(); sending--; lastEndAt = lastSendAt = Date.now(); reloadIfIdle() }
}
async function sendOnce(req: {
  address: Address; abi: Abi; functionName: string
  args?: readonly unknown[]; value?: bigint
}, opts: { onSent?: (hash: `0x${string}`) => void; onReceipt?: (rcpt: TransactionReceipt) => void; blindGas?: bigint; from?: Address | null } | undefined, answered: () => void): Promise<`0x${string}`> {
  const p = provider
  if (!p || !account) throw new Error('Connect your wallet first.')
  // `from` is the account a run of several transactions began with (a deposit: wrap, approvals,
  // swap, deposit). The wallet signs with whichever account is selected NOW, so an account switched
  // between two steps would sign the rest while the page still counts for the first (a swap's
  // proceeds read for the wrong address; Auditor, 2026-12-04). Stop instead.
  if (opts?.from && opts.from.toLowerCase() !== account.toLowerCase()) throw new AccountChanged(
    'Your wallet account changed, so this stopped. Nothing more was sent. Start again with the account you want.')
  // a page is of one chain from load to unload; an address bar that names another chain means the page and its
  // address disagree, and nothing is sent (it cannot happen while one chain is configured)
  if (typeof location !== 'undefined' && chainOfHash(location.hash) !== FACTS.id) throw new Error(
    'This page and its address name different chains, so nothing was sent. Reload the page and try again.')
  await withWallet(() => ensureChain(p))
  /* eslint-disable @typescript-eslint/no-explicit-any */
  if (opts?.blindGas) {
    // No pre-check: for a call whose simulation the public read nodes keep getting wrong right
    // after the transaction it builds on (the panic sell after a deposit, 2026-10-05). The wallet
    // signs with a fixed gas limit and the chain is the judge; a revert is reported below.
    const wcb = createWalletClient({ chain: robinhoodChain, account, transport: custom(p) })
    const h = await withWallet(() => onPageNetwork(() => wcb.writeContract({ address: req.address, abi: req.abi, functionName: req.functionName, args: req.args, value: req.value, gas: opts.blindGas } as any), () => ensureChain(p), FACTS.name))
    answered()
    opts?.onSent?.(h)
    const r = await minedReceipt(client, h, 180_000)
    if (r.status !== 'success') throw new Error(`Transaction reverted on-chain (${h.slice(0, 10)}…)`)
    confirmed++
    opts?.onReceipt?.(r)
    return h
  }
  // One more look before believing a refusal: a call that builds on a transaction confirmed a
  // moment ago (approve → deposit, deposit → setStop) can be simulated by a node still a block
  // behind and revert for a state that is already there (the lost panic sells of 2026-10-05).
  const simulate = () => client.simulateContract({ ...req, account } as any)
  const { request } = await simulate().catch(async () => { await new Promise((r) => setTimeout(r, 1200)); return simulate() })
  const wc = createWalletClient({ chain: robinhoodChain, account, transport: custom(p) })
  // Send with headroom above the estimate. The vault stakes a new position in a
  // gauge inside `try {gas: 1_000_000}`, and EIP-150 forwards only 63/64 of the
  // gas remaining at that point — so a limit set exactly to the estimate leaves
  // fractionally too little, the stake runs out of gas, and the catch swallows
  // it. The deposit then succeeds while silently earning no emissions, which is
  // how the first live position ended up unstaked. Unused gas is refunded, so
  // the headroom costs nothing. 1.5 times, not 1.3: taking a position out of its gauge has needed 1.4 times an
  // estimate made while the gauge owed it nothing (measured on a fork, 2026-12-16).
  const gas = await client.estimateContractGas({ ...req, account } as any)
  const hash = await withWallet(() => onPageNetwork(() => wc.writeContract({ ...(request as any), gas: (gas * 150n) / 100n }), () => ensureChain(p), FACTS.name))
  answered()
  opts?.onSent?.(hash)   // signed and sent: the caller can say it is now waiting on the chain, not the wallet
  // slow inclusion is not failure: thirteen minutes, so a caller (the zap) never re-plans from pre-swap amounts for a
  // swap that mined (gate-2 review 2026-09-07)
  const rcpt = await minedReceipt(client, hash, 780_000).catch((e) => {
    if (e instanceof TxReplaced) throw e
    throw new Error(`Transaction ${hash.slice(0, 10)}… is still pending after 13 minutes — check your wallet before retrying.`)
  })
  if (rcpt.status !== 'success') throw new Error(`Transaction reverted on-chain (${hash.slice(0, 10)}…)`)
  confirmed++
  // the receipt in hand goes to the caller: asking the network for it again can land on a node
  // that has not seen the block yet (the panic sell's position id was read that way, 2026-10-05)
  opts?.onReceipt?.(rcpt)
  return hash
}

/** The user's own no in the wallet (EIP-1193 4001; WalletConnect 5000), found by code along the
 *  cause chain — never by the words of the message, which an RPC error can share. */
export const isUserRejection = (e: unknown): boolean => {
  for (let x = e as { code?: number; name?: string; message?: string; cause?: unknown } | undefined, i = 0; x && i < 8; x = x.cause as typeof x, i++) {
    if (x.code === 4001 || x.code === 5000 || x.name === 'UserRejectedRequestError') return true
    // wallets that decline under another code still say so in these words (never an RPC's phrasing); the last
    // is WalletConnect's own, when its QR window is closed before a wallet has answered
    if (/user (rejected|denied)|rejected the request|^connection request reset/i.test(x.message ?? '')) return true
  }
  return false
}

export const errText = (e: unknown): string => {
  const any = e as { shortMessage?: string; message?: string; cause?: { data?: { errorName?: string } } }
  const short = (any?.shortMessage || any?.message || String(e)).slice(0, 200)
  // a decoded custom error keeps its name only in the cause; shortMessage is
  // the bare 'The contract function "x" reverted.' (gate-2 review 2026-09-07)
  const n = any?.cause?.data?.errorName
  return n && !short.includes(n) ? `${short} (${n})` : short
}
