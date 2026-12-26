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
import { allPools, loadCommunityPools, VAULT2, VAULT2_DEPLOY_BLOCK, VAULT_ABI, VAULT_POOLS } from './vaultdata'
import { route } from './chainfacts'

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

export const referralLink = (addr: string) => `${location.origin}/?ref=${addr}${route('/pools')}`

const REFERRER_SET = parseAbiItem('event ReferrerSet(address indexed user, address indexed referrer)')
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
  const m: Record<string, { symbol: string; decimals: number }> = UP_TOKEN ? { [UP_TOKEN.toLowerCase()]: { symbol: 'UP', decimals: 18 } } : {}
  for (const p of VAULT_POOLS) for (const t of [p.token0, p.token1]) m[t.addr.toLowerCase()] = { symbol: t.symbol, decimals: t.decimals }
  return m
})()

const chunk = <T,>(xs: T[], n: number) => xs.reduce<T[][]>((acc, x, i) => (i % n ? acc[acc.length - 1].push(x) : acc.push([x]), acc), [])

/** Four reads through the log relay: who referred you, who you referred,
 *  their positions (created + every rebalance successor), and the fee
 *  collections on those positions that carried a referral share. */
export async function fetchReferralStats(addr: `0x${string}`): Promise<ReferralStats> {
  const zero = '0x0000000000000000000000000000000000000000'
  // the diamond keeps the referrer record (set at a wallet's first deposit) and answers
  // the same referrer / fee views V1 did; V1 is closed out (2026-11-25), and until then
  // its record won over V2's, so a V1 referral named the wrong referrer (Auditor)
  const [referredByV2, shareBps, feeBps] = await Promise.all([
    client.readContract({ address: VAULT2, abi: VAULT_ABI, functionName: 'referrer', args: [addr] }) as Promise<`0x${string}`>,
    client.readContract({ address: VAULT2, abi: VAULT_ABI, functionName: 'referralFeeBps' }) as Promise<bigint>,
    client.readContract({ address: VAULT2, abi: VAULT_ABI, functionName: 'performanceFeeBps' }) as Promise<bigint>,
  ])
  const setLogs = await retry(() => logClient.getLogs({ address: VAULT2, event: REFERRER_SET, args: { referrer: addr }, fromBlock: VAULT2_DEPLOY_BLOCK, toBlock: 'latest' }))
  const referred = [...new Set(setLogs.map((l) => getAddress(l.args.user!)))]
  const paid = referred.length ? await paidToV2(addr, referred) : []
  const referredBy = referredByV2.toLowerCase() !== zero ? getAddress(referredByV2) : null
  return { referredBy, shareBps: Number(shareBps), feeBps: Number(feeBps), referred, paid }
}

/** One retry after a pause: the public RPCs behind the relay throttle bursts of log
 *  queries per IP (BandChart.fetchCandles does the same), and one refused call used to
 *  fail the whole referral card with no partial data (ultrareview 2026-10-04). */
async function retry<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn() } catch { await new Promise((r) => setTimeout(r, 1500)); return fn() }
}

const POOL_TOKENS: Record<string, [`0x${string}`, `0x${string}`]> = Object.fromEntries(
  VAULT_POOLS.map((p) => [p.poolId.toLowerCase(), [p.token0.addr, p.token1.addr]]))

/** The sum both vaults share once their positions and pools are known (ultrareview
 *  2026-10-04: the two copies differed only in vault, StakingManager and deploy block):
 *  the UP leg from PerformanceFeeCollected, the fee legs from ProtocolFeesDistributed
 *  attributed to the pool's tokens, minus the shares logged as undeliverable. */
async function paidFrom(vault: `0x${string}`, sm: `0x${string}`, fromBlock: bigint, poolOf: Map<bigint, string>, addr: `0x${string}`): Promise<ReferralStats['paid']> {
  const ids = [...poolOf.keys()]
  if (!ids.length) return []
  const sum = new Map<string, bigint>()
  const add = (token: string, v: bigint) => { const t = token.toLowerCase(); sum.set(t, (sum.get(t) ?? 0n) + v) }
  for (const some of chunk(ids, 8)) {
    const up = await retry(() => logClient.getLogs({ address: vault, event: FEE_COLLECTED, args: { tokenId: some }, fromBlock, toBlock: 'latest' }))
    const fees = await retry(() => logClient.getLogs({ address: sm, event: FEES_DISTRIBUTED, args: { tokenId: some }, fromBlock, toBlock: 'latest' }))
    for (const l of up) if (l.args.referralAmount) add(l.args.token!, l.args.referralAmount)
    for (const l of fees) {
      const pid = poolOf.get(l.args.tokenId!)
      const toks = pid ? (POOL_TOKENS[pid] ?? await poolTokens(pid, vault)) : null
      if (!toks) continue
      if (l.args.referral0) add(toks[0], l.args.referral0)
      if (l.args.referral1) add(toks[1], l.args.referral1)
    }
  }
  // shares logged as undeliverable to this referrer went to the treasury instead
  const failed = await retry(() => logClient.getLogs({ address: vault, event: REF_FAILED, args: { referrer: addr }, fromBlock, toBlock: 'latest' }))
  const redirected = await retry(() => logClient.getLogs({ address: sm, event: REF_REDIRECTED, args: { referrer: addr }, fromBlock, toBlock: 'latest' }))
  for (const l of [...failed, ...redirected]) if (l.args.amount) add(l.args.token!, -l.args.amount)
  const out: ReferralStats['paid'] = []
  // a community pool's tokens are known only from the chain: their real decimals, not a guess of 18
  await loadCommunityPools()
  const community = new Map(allPools().filter((p) => p.community).flatMap((p) => [p.token0, p.token1])
    .map((k) => [k.addr.toLowerCase(), { symbol: k.symbol, decimals: k.decimals }] as const))
  for (const [t, amount] of sum) {
    if (amount <= 0n) continue
    const meta = TOKENS[t] ?? community.get(t) ?? { symbol: `${t.slice(0, 6)}…`, decimals: 18 }
    out.push({ token: getAddress(t), symbol: meta.symbol, decimals: meta.decimals, amount })
  }
  return out
}

/** What `addr` was actually paid as referrer for the positions of `referred`, per token:
 *  their positions from the diamond's PositionCreated (the id never changes), the UP leg from the diamond's
 *  PerformanceFeeCollected and the fee legs from V2's StakingManager, minus the
 *  shares logged as undeliverable. */
export async function paidToV2(addr: `0x${string}`, referred: `0x${string}`[]): Promise<ReferralStats['paid']> {
  const sm = await client.readContract({ address: VAULT2, abi: VAULT_ABI, functionName: 'stakingManager' }) as `0x${string}`
  const poolOf = new Map<bigint, string>()
  for (const owners of chunk(referred, 8)) {
    const created = await retry(() => logClient.getLogs({ address: VAULT2, event: CREATED2, args: { owner: owners }, fromBlock: VAULT2_DEPLOY_BLOCK, toBlock: 'latest' }))
    created.forEach((l) => poolOf.set(l.args.positionId!, l.args.poolId!.toLowerCase()))
  }
  return paidFrom(VAULT2, sm, VAULT2_DEPLOY_BLOCK, poolOf, addr)
}

/** token0/token1 of a pool the board does not list (delisted since), from the vault */
async function poolTokens(poolId: string, vault: `0x${string}` = VAULT2): Promise<[`0x${string}`, `0x${string}`] | null> {
  try {
    const cfg = await client.readContract({ address: vault, abi: VAULT_ABI, functionName: 'approvedPools', args: [poolId as `0x${string}`] }) as readonly unknown[]
    const t = [cfg[1], cfg[2]] as [`0x${string}`, `0x${string}`]
    POOL_TOKENS[poolId] = t
    return t
  } catch { return null }
}
