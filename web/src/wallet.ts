// Injected-wallet connect + transaction pipeline for the IBEX app.
// viem only — the wallet the user already has (Rabby/MetaMask/etc) signs;
// nothing here ever holds a key.
import { useSyncExternalStore } from 'react'
import { createWalletClient, custom, type Abi, type Address } from 'viem'
import { client, robinhoodChain } from './chain'

interface EthProvider {
  request: (a: { method: string; params?: unknown[] }) => Promise<unknown>
  on?: (event: string, cb: (payload: unknown) => void) => void
}
declare global { interface Window { ethereum?: EthProvider } }

let account: Address | null = null
const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())

export function useAccount(): Address | null {
  return useSyncExternalStore(
    (cb) => { subs.add(cb); return () => { subs.delete(cb) } },
    () => account,
  )
}

export const hasWallet = () => typeof window !== 'undefined' && !!window.ethereum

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

let wired = false
export async function connect(): Promise<Address> {
  const p = window.ethereum
  if (!p) throw new Error('No wallet extension found — install Rabby or MetaMask first.')
  const accs = (await p.request({ method: 'eth_requestAccounts' })) as string[]
  if (!accs?.length) throw new Error('Wallet returned no accounts.')
  await ensureChain(p)
  account = accs[0] as Address
  if (!wired && p.on) {
    p.on('accountsChanged', (a) => { account = ((a as string[])[0] as Address | undefined) ?? null; emit() })
    p.on('chainChanged', () => emit())
    wired = true
  }
  emit()
  return account
}

export function disconnect() { account = null; emit() }

/** Simulate → sign → wait for the receipt. Simulation first means a revert
 *  surfaces as a readable reason before the wallet ever pops. */
export async function sendTx(req: {
  address: Address; abi: Abi; functionName: string
  args?: readonly unknown[]; value?: bigint
}): Promise<`0x${string}`> {
  const p = window.ethereum
  if (!p || !account) throw new Error('Connect your wallet first.')
  await ensureChain(p)
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const { request } = await client.simulateContract({ ...req, account } as any)
  const wc = createWalletClient({ chain: robinhoodChain, account, transport: custom(p) })
  // Send with headroom above the estimate. The vault stakes a new position in a
  // gauge inside `try {gas: 1_000_000}`, and EIP-150 forwards only 63/64 of the
  // gas remaining at that point — so a limit set exactly to the estimate leaves
  // fractionally too little, the stake runs out of gas, and the catch swallows
  // it. The deposit then succeeds while silently earning no emissions, which is
  // how the first live position ended up unstaked. Unused gas is refunded, so
  // the headroom costs nothing.
  const gas = await client.estimateContractGas({ ...req, account } as any)
  const hash = await wc.writeContract({ ...(request as any), gas: (gas * 130n) / 100n })
  const rcpt = await client.waitForTransactionReceipt({ hash, timeout: 180_000 })
  if (rcpt.status !== 'success') throw new Error(`Transaction reverted on-chain (${hash.slice(0, 10)}…)`)
  return hash
}

export const errText = (e: unknown): string => {
  const any = e as { shortMessage?: string; message?: string }
  return (any?.shortMessage || any?.message || String(e)).slice(0, 200)
}
