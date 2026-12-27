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
import { chainOfHash, FACTS, savedKey } from './chainfacts'
import { prefixedStore } from './wcstore'
import { client, robinhoodChain } from './chain'
import { WC_PROJECT_ID } from './net'
import { minedReceipt, TxReplaced } from './replaced'

interface EthProvider {
  request: (a: { method: string; params?: unknown[] }) => Promise<unknown>
  on?: (event: string, cb: (payload: unknown) => void) => void
}
declare global { interface Window { ethereum?: EthProvider } }

export type WalletKind = 'injected' | 'walletconnect'
// which way the last session came in, for restore(); a chain's own, like the session itself (design 29.24)
const KIND_KEY = savedKey('ibex.wallet')

type WcProvider = EthProvider & {
  accounts: string[]; chainId: number
  connect: () => Promise<void>; disconnect: () => Promise<void>
  session?: unknown
}

let account: Address | null = null
let provider: EthProvider | null = null
let wcProvider: WcProvider | null = null
const wiredProviders = new WeakSet<object>()
const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())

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
  // a page of a chain other than the landing one keeps its session under its own names (wcstore.ts); the landing
  // chain hands in nothing, so its saved sessions are where they always were
  const own = FACTS.keyPrefix
    ? { storage: prefixedStore(new (await import('@walletconnect/keyvaluestorage')).KeyValueStorage(), FACTS.keyPrefix) }
    : {}
  const p = await EthereumProvider.init({
    ...own,
    projectId: WC_PROJECT_ID,
    // Ethereum mainnet beside our chain so a wallet that has never seen ours
    // can still form a session; ensureChain then asks it to add the chain
    optionalChains: [robinhoodChain.id, 1],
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
      if (p === wcProvider) { try { localStorage.removeItem(KIND_KEY) } catch { /* fine */ } }
    }
    emit()
  })
}

/** injected when the page has one, else WalletConnect; `kind` forces one. */
export async function connect(kind?: WalletKind): Promise<Address> {
  const k: WalletKind = kind ?? (hasWallet() ? 'injected' : 'walletconnect')
  let p: EthProvider
  let accs: string[]
  if (k === 'walletconnect') {
    if (!hasWalletConnect()) throw new Error('WalletConnect is not configured on this build.')
    const wc = await wcInit()
    // a session the browser still holds: connect() would start a new pairing
    // whose modal never opens and never rejects. Reuse it if it carries an
    // account, otherwise clear it and pair afresh.
    if (wc.session && !wc.accounts?.length) { try { await wc.disconnect() } catch { /* offline: local state is cleared anyway */ } }
    if (!wc.session) await wc.connect()   // the QR / deep-link modal; resolves once a wallet has approved
    p = wc
    accs = wc.accounts
  } else if (DEV_PK) {
    p = await devProvider()
    accs = (await p.request({ method: 'eth_accounts' })) as string[]
  } else {
    const cands = injectedProviders()
    if (!cands.length) throw new Error('No wallet extension found — install Rabby or MetaMask, or use WalletConnect.')
    if (wcProvider?.session) { try { await wcProvider.disconnect() } catch { /* fine */ } }   // one session at a time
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
  provider = p
  account = accs[0] as Address
  wire(p)
  try { localStorage.setItem(KIND_KEY, k) } catch { /* fine */ }
  emit()
  return account
}

/** On page load: pick up a session the wallet still holds, without a prompt.
 *  Injected: eth_accounts is silent. WalletConnect: the relay session is in
 *  localStorage and the provider restores it on init. */
export async function restore(): Promise<void> {
  let k: string | null = null
  try { k = localStorage.getItem(KIND_KEY) } catch { return }
  if (k === 'injected' && DEV_PK) {
    try {
      const p = await devProvider()
      provider = p; account = ((await p.request({ method: 'eth_accounts' })) as string[])[0] as Address; emit()
    } catch { /* stays disconnected */ }
  } else if (k === 'injected' && injectedProviders().length) {
    try {
      const held = await injectedWithSession()
      if (held) { provider = held.p; account = held.accs[0] as Address; wire(provider); emit() }
    } catch { /* stays disconnected */ }
  } else if (k === 'walletconnect' && hasWalletConnect()) {
    try {
      const wc = await wcInit()
      if (wc.session && wc.accounts?.length) { provider = wc; account = wc.accounts[0] as Address; wire(wc); emit() }
    } catch { /* stays disconnected */ }
  }
}

export async function disconnect() {
  const p = provider
  account = null; provider = null
  try { localStorage.removeItem(KIND_KEY) } catch { /* fine */ }
  emit()
  if (p && p === wcProvider) { try { await wcProvider!.disconnect() } catch { /* session already gone */ } }
}

/** sendTx's refusal when the wallet's account is no longer the one a run began with */
export class AccountChanged extends Error {}

/** How many transactions this page has seen confirm. A run that ends in the user's no compares it with what it
 *  was when the run began, to know whether an earlier step of the same click went through. */
let confirmed = 0
export const confirmedTxs = (): number => confirmed

/** Simulate → sign → wait for the receipt. Simulation first means a revert
 *  surfaces as a readable reason before the wallet ever pops. */
export async function sendTx(req: {
  address: Address; abi: Abi; functionName: string
  args?: readonly unknown[]; value?: bigint
}, opts?: { onSent?: (hash: `0x${string}`) => void; onReceipt?: (rcpt: TransactionReceipt) => void; blindGas?: bigint; from?: Address | null }): Promise<`0x${string}`> {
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
  await ensureChain(p)
  /* eslint-disable @typescript-eslint/no-explicit-any */
  if (opts?.blindGas) {
    // No pre-check: for a call whose simulation the public read nodes keep getting wrong right
    // after the transaction it builds on (the panic sell after a deposit, 2026-10-05). The wallet
    // signs with a fixed gas limit and the chain is the judge; a revert is reported below.
    const wcb = createWalletClient({ chain: robinhoodChain, account, transport: custom(p) })
    const h = await onPageNetwork(() => wcb.writeContract({ address: req.address, abi: req.abi, functionName: req.functionName, args: req.args, value: req.value, gas: opts.blindGas } as any), () => ensureChain(p), FACTS.name)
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
  const hash = await onPageNetwork(() => wc.writeContract({ ...(request as any), gas: (gas * 150n) / 100n }), () => ensureChain(p), FACTS.name)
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
