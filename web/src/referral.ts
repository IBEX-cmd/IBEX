// Referrals (2026-09-06). The vault has carried the mechanism since deploy:
// a referrer is named at a wallet's FIRST deposit (the last argument of
// deposit / depositSingleSided), set once and immutable, no self-referral,
// admin can clear it. At every fee collection the referrer is paid in kind,
// best effort, straight to their wallet, out of the protocol fee — the
// referred user's earnings are unchanged. The share is referralFeeBps of the
// position's EARNINGS, clamped to the performance fee (100 bps = a quarter of
// the 4% fee; user decision 2026-09-06, was 300 = three quarters). The app's
// job is to capture a referrer from a link, pass it on the first deposit, and
// show a referrer what came of it.
import { isAddress, getAddress, parseAbiItem } from 'viem'
import { client, logClient, UP_TOKEN } from './chain'
import { DEPOSIT_VAULT, V2_ON, VAULT, VAULT2, VAULT2_DEPLOY_BLOCK, VAULT_ABI, VAULT_DEPLOY_BLOCK, VAULT_POOLS } from './vaultdata'

const REF_KEY = 'ibex.ref'

/** Called once per page load (the router): `?ref=0x…` in the query string —
 *  before the hash, so `ibex.farm/?ref=0x…#/pools` — is remembered for this
 *  browser. A later link with a different address replaces it; the vault only
 *  honours whichever is passed on the first deposit, so this is a preference,
 *  not a record. */
export function captureRef(): void {
  try {
    const ref = new URLSearchParams(location.search).get('ref')
    if (ref && isAddress(ref)) localStorage.setItem(REF_KEY, getAddress(ref))
  } catch { /* storage unavailable: no referral, nothing else changes */ }
}

export function storedRef(): `0x${string}` | null {
  try {
    const v = localStorage.getItem(REF_KEY)
    return v && isAddress(v) ? getAddress(v) : null
  } catch { return null }
}

/** The address to pass on a deposit: the stored referrer unless it is the
 *  depositor themselves (the vault would revert CannotReferSelf) — then zero,
 *  which the vault reads as "no referrer". */
export function referrerFor(account: `0x${string}` | null | undefined): `0x${string}` {
  const ref = storedRef()
  if (!ref || !account || ref.toLowerCase() === account.toLowerCase()) return '0x0000000000000000000000000000000000000000'
  return ref
}

export const referralLink = (addr: string) => `${location.origin}/?ref=${addr}#/pools`

const REFERRER_SET = parseAbiItem('event ReferrerSet(address indexed user, address indexed referrer)')
const CREATED = parseAbiItem('event PositionCreated(uint256 indexed tokenId, address indexed owner, bytes32 indexed poolId, int24 tickLower, int24 tickUpper, uint128 liquidity, bool autoSnuggleEnabled)')
const REBALANCED = parseAbiItem('event SnuggleRebalanced(uint256 indexed oldTokenId, uint256 indexed newTokenId, address indexed owner, int24 newTickLower, int24 newTickUpper, uint256 protocolFee0, uint256 protocolFee1, bool wasManual, uint32 totalRebalances)')
// the UP (reward) leg of the fee, paid and logged by the vault's rebalance library
const FEE_COLLECTED = parseAbiItem('event PerformanceFeeCollected(uint256 indexed tokenId, address indexed token, uint256 feeAmount, uint256 treasuryAmount, uint256 referralAmount)')
// the trading-fee leg (token0/token1), paid and logged by the StakingManager —
// the whole of a Uniswap position's fee, and the larger half of a gauged one
const FEES_DISTRIBUTED = parseAbiItem('event ProtocolFeesDistributed(uint256 indexed tokenId, uint256 treasury0, uint256 treasury1, uint256 referral0, uint256 referral1)')
// V2: a position keeps its id through every re-cut, so no lineage; the diamond
// and its StakingManager log the same fee events keyed by the POSITION id
const CREATED2 = parseAbiItem('event PositionCreated(uint256 indexed positionId, address indexed owner, bytes32 indexed poolId, uint8 strategy, uint256 tokenId, int24 tickLower, int24 tickUpper, uint128 liquidity, bool autoSnuggle)')
// both emitters keep a share the referrer could NOT receive in the referral
// field and log the redirect separately — subtracted so "paid" means paid
const REF_FAILED = parseAbiItem('event ReferralPaymentFailed(address indexed referrer, address indexed token, uint256 amount)')
const REF_REDIRECTED = parseAbiItem('event ReferralPaymentRedirected(uint256 indexed tokenId, address indexed referrer, address indexed token, uint256 amount)')

export interface ReferralStats {
  /** who referred this wallet, from the vault itself (null = nobody) */
  referredBy: `0x${string}` | null
  /** the share of earnings the vault pays a referrer today, in bps, and the
   *  performance fee it comes out of */
  shareBps: number
  feeBps: number
  /** wallets whose first deposit named this wallet */
  referred: `0x${string}`[]
  /** what the vault paid this wallet as referrer, per token, all time */
  paid: { token: `0x${string}`; symbol: string; decimals: number; amount: bigint }[]
}

const TOKENS: Record<string, { symbol: string; decimals: number }> = (() => {
  const m: Record<string, { symbol: string; decimals: number }> = { [UP_TOKEN.toLowerCase()]: { symbol: 'UP', decimals: 18 } }
  for (const p of VAULT_POOLS) for (const t of [p.token0, p.token1]) m[t.addr.toLowerCase()] = { symbol: t.symbol, decimals: t.decimals }
  return m
})()

const chunk = <T,>(xs: T[], n: number) => xs.reduce<T[][]>((acc, x, i) => (i % n ? acc[acc.length - 1].push(x) : acc.push([x]), acc), [])

/** Four reads through the log relay: who referred you, who you referred,
 *  their positions (created + every rebalance successor), and the fee
 *  collections on those positions that carried a referral share. */
export async function fetchReferralStats(addr: `0x${string}`): Promise<ReferralStats> {
  const zero = '0x0000000000000000000000000000000000000000'
  // each vault keeps its own referrer record (set at the wallet's first deposit on
  // THAT vault); with V2 live the card reads both — V1's first, then the diamond's
  // (the diamond answers V1's referrer / fee views) (gate review 2026-09-09).
  // The share and fee quoted are the DEPOSIT vault's — the one a referred wallet's
  // first deposit lands on — not V1's for good (gate 2 2026-09-17)
  const [referredBy1, shareBps, feeBps, referredBy2] = await Promise.all([
    client.readContract({ address: VAULT, abi: VAULT_ABI, functionName: 'referrer', args: [addr] }) as Promise<`0x${string}`>,
    client.readContract({ address: DEPOSIT_VAULT, abi: VAULT_ABI, functionName: 'referralFeeBps' }) as Promise<bigint>,
    client.readContract({ address: DEPOSIT_VAULT, abi: VAULT_ABI, functionName: 'performanceFeeBps' }) as Promise<bigint>,
    V2_ON ? client.readContract({ address: VAULT2!, abi: VAULT_ABI, functionName: 'referrer', args: [addr] }) as Promise<`0x${string}`> : Promise.resolve(zero as `0x${string}`),
  ])
  const setLogs = await logClient.getLogs({ address: VAULT, event: REFERRER_SET, args: { referrer: addr }, fromBlock: VAULT_DEPLOY_BLOCK, toBlock: 'latest' })
  const setLogs2 = V2_ON
    ? await logClient.getLogs({ address: VAULT2!, event: REFERRER_SET, args: { referrer: addr }, fromBlock: VAULT2_DEPLOY_BLOCK, toBlock: 'latest' })
    : []
  const referred = [...new Set([...setLogs, ...setLogs2].map((l) => getAddress(l.args.user!)))]
  // payouts from both vaults: V1's positions by NFT lineage, V2's by position id
  // (the V2 legs were not totalled until 2026-09-17)
  const referredV1 = [...new Set(setLogs.map((l) => getAddress(l.args.user!)))]
  const referredV2 = [...new Set(setLogs2.map((l) => getAddress(l.args.user!)))]
  const paid1 = referredV1.length ? await paidTo(addr, referredV1) : []
  const paid2 = referredV2.length ? await paidToV2(addr, referredV2) : []
  const merged = new Map<string, ReferralStats['paid'][number]>()
  for (const p of [...paid1, ...paid2]) {
    const k = p.token.toLowerCase(), prev = merged.get(k)
    merged.set(k, prev ? { ...prev, amount: prev.amount + p.amount } : p)
  }
  const paid = [...merged.values()]
  const referredBy = referredBy1.toLowerCase() !== zero ? getAddress(referredBy1) : referredBy2.toLowerCase() !== zero ? getAddress(referredBy2) : null
  return { referredBy, shareBps: Number(shareBps), feeBps: Number(feeBps), referred, paid }
}

const POOL_TOKENS: Record<string, [`0x${string}`, `0x${string}`]> = Object.fromEntries(
  VAULT_POOLS.map((p) => [p.poolId.toLowerCase(), [p.token0.addr, p.token1.addr]]))

/** What the vault and the StakingManager actually paid `addr` as referrer for
 *  the positions of `referred`, per token: the UP leg from the vault's
 *  PerformanceFeeCollected, the trading-fee legs from the StakingManager's
 *  ProtocolFeesDistributed (attributed to the pool's token0/token1), minus the
 *  shares each logged as undeliverable. Exported for the dev-page check. */
export async function paidTo(addr: `0x${string}`, referred: `0x${string}`[]): Promise<ReferralStats['paid']> {
  const sm = await client.readContract({ address: VAULT, abi: VAULT_ABI, functionName: 'stakingManager' }) as `0x${string}`
  // every position the referred wallets ever held, with its pool: created ids
  // carry the pool; a rebalance successor inherits its predecessor's
  const poolOf = new Map<bigint, string>()
  const rebal: { block: bigint; idx: number; oldId: bigint; newId: bigint }[] = []
  for (const owners of chunk(referred, 8)) {   // the relay caps a topic list at 8
    // one query at a time: the public RPCs behind the relay throttle bursts of log queries per IP
    const created = await logClient.getLogs({ address: VAULT, event: CREATED, args: { owner: owners }, fromBlock: VAULT_DEPLOY_BLOCK, toBlock: 'latest' })
    const rebalanced = await logClient.getLogs({ address: VAULT, event: REBALANCED, args: { owner: owners }, fromBlock: VAULT_DEPLOY_BLOCK, toBlock: 'latest' })
    created.forEach((l) => poolOf.set(l.args.tokenId!, l.args.poolId!.toLowerCase()))
    rebalanced.forEach((l) => rebal.push({ block: l.blockNumber, idx: l.logIndex, oldId: l.args.oldTokenId!, newId: l.args.newTokenId! }))
  }
  rebal.sort((x, y) => (x.block === y.block ? x.idx - y.idx : x.block < y.block ? -1 : 1))
  for (const r of rebal) { const p = poolOf.get(r.oldId); if (p && !poolOf.has(r.newId)) poolOf.set(r.newId, p) }
  const ids = [...poolOf.keys()]
  if (!ids.length) return []
  const sum = new Map<string, bigint>()
  const add = (token: string, v: bigint) => { const t = token.toLowerCase(); sum.set(t, (sum.get(t) ?? 0n) + v) }
  for (const some of chunk(ids, 8)) {
    const up = await logClient.getLogs({ address: VAULT, event: FEE_COLLECTED, args: { tokenId: some }, fromBlock: VAULT_DEPLOY_BLOCK, toBlock: 'latest' })
    const fees = await logClient.getLogs({ address: sm, event: FEES_DISTRIBUTED, args: { tokenId: some }, fromBlock: VAULT_DEPLOY_BLOCK, toBlock: 'latest' })
    for (const l of up) if (l.args.referralAmount) add(l.args.token!, l.args.referralAmount)
    for (const l of fees) {
      const pid = poolOf.get(l.args.tokenId!)
      const toks = pid ? (POOL_TOKENS[pid] ?? await poolTokens(pid)) : null
      if (!toks) continue
      if (l.args.referral0) add(toks[0], l.args.referral0)
      if (l.args.referral1) add(toks[1], l.args.referral1)
    }
  }
  // shares logged as undeliverable to this referrer went to the treasury instead
  const failed = await logClient.getLogs({ address: VAULT, event: REF_FAILED, args: { referrer: addr }, fromBlock: VAULT_DEPLOY_BLOCK, toBlock: 'latest' })
  const redirected = await logClient.getLogs({ address: sm, event: REF_REDIRECTED, args: { referrer: addr }, fromBlock: VAULT_DEPLOY_BLOCK, toBlock: 'latest' })
  for (const l of [...failed, ...redirected]) if (l.args.amount) add(l.args.token!, -l.args.amount)
  const out: ReferralStats['paid'] = []
  for (const [t, amount] of sum) {
    if (amount <= 0n) continue
    const meta = TOKENS[t] ?? { symbol: `${t.slice(0, 6)}…`, decimals: 18 }
    out.push({ token: getAddress(t), symbol: meta.symbol, decimals: meta.decimals, amount })
  }
  return out
}

/** The V2 counterpart of paidTo: the referred wallets' positions from the diamond's
 *  PositionCreated (the id never changes), the UP leg from the diamond's
 *  PerformanceFeeCollected and the fee legs from V2's StakingManager, minus the
 *  shares logged as undeliverable. */
export async function paidToV2(addr: `0x${string}`, referred: `0x${string}`[]): Promise<ReferralStats['paid']> {
  if (!V2_ON) return []
  const sm = await client.readContract({ address: VAULT2!, abi: VAULT_ABI, functionName: 'stakingManager' }) as `0x${string}`
  const poolOf = new Map<bigint, string>()
  for (const owners of chunk(referred, 8)) {
    const created = await logClient.getLogs({ address: VAULT2!, event: CREATED2, args: { owner: owners }, fromBlock: VAULT2_DEPLOY_BLOCK, toBlock: 'latest' })
    created.forEach((l) => poolOf.set(l.args.positionId!, l.args.poolId!.toLowerCase()))
  }
  const ids = [...poolOf.keys()]
  if (!ids.length) return []
  const sum = new Map<string, bigint>()
  const add = (token: string, v: bigint) => { const t = token.toLowerCase(); sum.set(t, (sum.get(t) ?? 0n) + v) }
  for (const some of chunk(ids, 8)) {
    const up = await logClient.getLogs({ address: VAULT2!, event: FEE_COLLECTED, args: { tokenId: some }, fromBlock: VAULT2_DEPLOY_BLOCK, toBlock: 'latest' })
    const fees = await logClient.getLogs({ address: sm, event: FEES_DISTRIBUTED, args: { tokenId: some }, fromBlock: VAULT2_DEPLOY_BLOCK, toBlock: 'latest' })
    for (const l of up) if (l.args.referralAmount) add(l.args.token!, l.args.referralAmount)
    for (const l of fees) {
      const pid = poolOf.get(l.args.tokenId!)
      const toks = pid ? (POOL_TOKENS[pid] ?? await poolTokens(pid, VAULT2!)) : null
      if (!toks) continue
      if (l.args.referral0) add(toks[0], l.args.referral0)
      if (l.args.referral1) add(toks[1], l.args.referral1)
    }
  }
  const failed = await logClient.getLogs({ address: VAULT2!, event: REF_FAILED, args: { referrer: addr }, fromBlock: VAULT2_DEPLOY_BLOCK, toBlock: 'latest' })
  const redirected = await logClient.getLogs({ address: sm, event: REF_REDIRECTED, args: { referrer: addr }, fromBlock: VAULT2_DEPLOY_BLOCK, toBlock: 'latest' })
  for (const l of [...failed, ...redirected]) if (l.args.amount) add(l.args.token!, -l.args.amount)
  const out: ReferralStats['paid'] = []
  for (const [t, amount] of sum) {
    if (amount <= 0n) continue
    const meta = TOKENS[t] ?? { symbol: `${t.slice(0, 6)}…`, decimals: 18 }
    out.push({ token: getAddress(t), symbol: meta.symbol, decimals: meta.decimals, amount })
  }
  return out
}

/** token0/token1 of a pool the board does not list (delisted since), from the vault */
async function poolTokens(poolId: string, vault: `0x${string}` = VAULT): Promise<[`0x${string}`, `0x${string}`] | null> {
  try {
    const cfg = await client.readContract({ address: vault, abi: VAULT_ABI, functionName: 'approvedPools', args: [poolId as `0x${string}`] }) as readonly unknown[]
    const t = [cfg[1], cfg[2]] as [`0x${string}`, `0x${string}`]
    POOL_TOKENS[poolId] = t
    return t
  } catch { return null }
}
