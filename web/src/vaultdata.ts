// IBEX product layer — vault-side config, ABIs and read helpers.
// The ops dashboard (App.tsx) reads engine data; this reads the product:
// user positions inside the vault, their gas tank, and pool metadata.
import { client, POOL_ABI, UNI_NFPM, UNI_POOL_ABI, UP_NFPM, WETH, USDG } from './chain'

export const VAULT = '0xa5D95aF71BBA66b1f3B31DB657b5fA76F9c5f8Ed' as const
export const GAS_BANK = '0x78F6e54Bd2bd433AC13Ac7eb55E7321a34C68Fa1' as const

export const VAULT_ABI = [
  { name: 'positions', type: 'function', stateMutability: 'view', inputs: [{ type: 'uint256' }],
    outputs: [
      { name: 'tokenId', type: 'uint256' }, { name: 'poolId', type: 'bytes32' },
      { name: 'owner', type: 'address' }, { name: 'rangeWidthBps', type: 'uint24' },
      { name: 'currentTickLower', type: 'int24' }, { name: 'currentTickUpper', type: 'int24' },
      { name: 'autoSnuggleEnabled', type: 'bool' }, { name: 'autoCompoundEnabled', type: 'bool' },
      { name: 'rebalanceDelay', type: 'uint64' }, { name: 'outOfRangeSince', type: 'uint64' },
      { name: 'totalRebalances', type: 'uint32' }, { name: 'lastRebalanceTime', type: 'uint32' },
      { name: 'depositTimestamp', type: 'uint64' }, { name: 'cumulativeFees0', type: 'uint128' },
      { name: 'cumulativeFees1', type: 'uint128' }, { name: 'cumulativeRewards', type: 'uint128' },
      { name: 'reserved', type: 'uint128' }] },
  { name: 'userPositions', type: 'function', stateMutability: 'view',
    inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'uint256' }] },
  { name: 'approvedPools', type: 'function', stateMutability: 'view', inputs: [{ type: 'bytes32' }],
    outputs: [
      { name: 'pool', type: 'address' }, { name: 'token0', type: 'address' },
      { name: 'token1', type: 'address' }, { name: 'fee', type: 'uint24' },
      { name: 'tickSpacing', type: 'int24' }, { name: 'active', type: 'bool' },
      { name: 'positionAdapter', type: 'address' }, { name: 'rewardAdapter', type: 'address' }] },
  { name: 'performanceFeeBps', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  { name: 'twapInterval', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint32' }] },
  { name: 'paused', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'bool' }] },
] as const

export const GAS_BANK_ABI = [
  { name: 'tank', type: 'function', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
  { name: 'MIN_TANK_WEI', type: 'function', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
] as const

export const NFPM_MIN_ABI = [
  { name: 'positions', type: 'function', stateMutability: 'view', inputs: [{ type: 'uint256' }],
    outputs: [{ type: 'uint96' }, { type: 'address' }, { type: 'address' }, { type: 'address' }, { type: 'int24' },
              { type: 'int24' }, { type: 'int24' }, { type: 'uint128' }, { type: 'uint256' }, { type: 'uint256' },
              { type: 'uint128' }, { type: 'uint128' }] },
] as const

/** Venue tabs (UI decision 2026-08-25: up. and Uni V3 never share a list). */
export type Venue = 'up' | 'uni'

export interface VaultPool {
  poolId: `0x${string}`
  label: string
  venue: Venue
  pool: `0x${string}`
  token0: { symbol: string; decimals: number; addr: `0x${string}` }
  token1: { symbol: string; decimals: number; addr: `0x${string}` }
  tickSpacing: number
  gauged: boolean
}

// Curated-pool tokens (2026-08-31 listing; all 18 decimals except USDG's 6)
const CASHCAT = '0x020bfC650A365f8BB26819deAAbF3E21291018b4' as const
const YARD = '0xE3FA12dA7fa026B21817f16622E8AE48fA785166' as const
const STONKBROKER = '0xe934e36A439C94017B64a3FecE66AF12099aBF50' as const
const GME = '0xc2362AfF2A2a4CC1f48cF3Dab2C4e2605eb94BA3' as const
const UP = '0x57C0E45cB534413D1C20A4240955d6bB250BB4F1' as const
const PONS = '0x39dBED3a2bd333467115dE45665cC57F813C4571' as const
const TENDIES = '0x45242320DBB855EeA8Fd36804C6487E10E97FCF9' as const
const AI = '0x2E8c31162b855A2ffa90F6F8634643Ad6F111e18' as const

/** Pools the vault has approved. poolId = keccak256 of the label used at
 *  addPoolDirect; the phantom fee-helper entry is deliberately excluded. */
export const VAULT_POOLS: VaultPool[] = [
  {
    poolId: '0xdce03f94469e94648eed91bce874f1027da27547c68df4522868f00a87405744',
    label: 'WETH / USDG', venue: 'up',
    pool: '0x16679e2ac1A798865eCf1c1639e67693ddB1C220',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 10, gauged: true,
  },
  // Curated 2026-08-31 (scored over 13 days of telemetry; capacity-ranked).
  // poolId = keccak256("up:<T0>/<T1>:ts<N>") — the ts suffix keeps ids unique
  // across same-pair pools with different spacings (e.g. CASHCAT/WETH ts60).
  {
    poolId: '0x3cbc03f06ce84be2ffca6dc1272dab8afbb03ecc2fa56613374e277319cb1783',
    label: 'CASHCAT / WETH', venue: 'up',
    pool: '0x4E8649Be40aE67EBbcff99C291B92eE03015917b',
    token0: { symbol: 'CASHCAT', decimals: 18, addr: CASHCAT }, token1: { symbol: 'WETH', decimals: 18, addr: WETH },
    tickSpacing: 200, gauged: true,
  },
  {
    poolId: '0x05116b38f0efd3e6287840df9445aa0223645e387606d9a70f20d2c073f579bf',
    label: 'WETH / YARD', venue: 'up',
    pool: '0xEbc250ae14467403029D4943CA4ad4B53B511f34',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'YARD', decimals: 18, addr: YARD },
    tickSpacing: 2000, gauged: true,
  },
  {
    poolId: '0xf68f5b39485eec214ae0fc246a183d9f15eb841ca1a0977fcabf5f3a4fa22071',
    label: 'YARD / STONKBROKER', venue: 'up',
    pool: '0x1BD5b5315e5350836bd033eF8C0679E5840E5740',
    token0: { symbol: 'YARD', decimals: 18, addr: YARD }, token1: { symbol: 'STONKBROKER', decimals: 18, addr: STONKBROKER },
    tickSpacing: 2000, gauged: true,
  },
  {
    poolId: '0x414e0011544e74768f0c40d6114f5a8953068c20fca10c8ce896aa75406752cd',
    label: 'USDG / GME', venue: 'up',
    pool: '0x5C4cA790d5944e0D5Eb46456FD1B700bf6040849',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'GME', decimals: 18, addr: GME },
    tickSpacing: 2000, gauged: true,
  },
  {
    poolId: '0x9535983d469bbc523fc2514dce36f05c504ff2166f03b1b3093e91a984fb3b3f',
    label: 'UP / STONKBROKER', venue: 'up',
    pool: '0x73eF7245B40392ae8710dFB5398f270b07E20d1D',
    token0: { symbol: 'UP', decimals: 18, addr: UP }, token1: { symbol: 'STONKBROKER', decimals: 18, addr: STONKBROKER },
    tickSpacing: 200, gauged: true,
  },
  {
    poolId: '0xa1189dcebd227cd2b23512acb49ab5c97f6bf576b53bb315de85ce3313860643',
    label: 'WETH / UP', venue: 'up',
    pool: '0x23D641FeCcD207E8794c593e8240444A0674C4Ba',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'UP', decimals: 18, addr: UP },
    tickSpacing: 200, gauged: true,
  },
  // Manual listings 2026-08-31 (user-picked; thin and/or trending — the
  // capacity headline carries the honesty)
  {
    poolId: '0xec28fdf2f654f9fe3111a97a08bdeb8297f451da2009161caca4e1d403f53566',
    label: 'WETH / STONKBROKER', venue: 'up',
    pool: '0xB11ba9a4d345434c25d625C076f23Ad14abC6B3c',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'STONKBROKER', decimals: 18, addr: STONKBROKER },
    tickSpacing: 200, gauged: true,
  },
  {
    poolId: '0xc93c49d8dcf13305616879bb0908af638cf7264ebc92e7c1bb1fe5863376b743',
    label: 'WETH / PONS', venue: 'up',
    pool: '0x25C93DaC3A72E48E67314709f058CCf56C0Cf43a',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'PONS', decimals: 18, addr: PONS },
    tickSpacing: 200, gauged: true,
  },
  {
    poolId: '0xf98e11b9e2f8565840a34fa74f4cab6fa68ea562172135e0a52677f7b8558d1d',
    label: 'PONS / USDG', venue: 'up',
    pool: '0x2F393B60eF0CFAf669af63284e5592DC3a657B73',
    token0: { symbol: 'PONS', decimals: 18, addr: PONS }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 60, gauged: true,
  },
  {
    poolId: '0x54eafae2af35f44f7ab6265043861c22ca9ac341a8e0962c74d02bc6154eb8b4',
    label: 'WETH / TENDIES', venue: 'up',
    pool: '0xD53a623c17A5853838FA140cE5706eA008565dA8',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'TENDIES', decimals: 18, addr: TENDIES },
    tickSpacing: 200, gauged: true,
  },
  {
    poolId: '0xee164f95d8baf9949771afd68ea1b69a3fc32f482661fba6a2d2ea94d440162d',
    label: 'WETH / AI', venue: 'up',
    pool: '0x1e49a549e9FbbC09e95f7126dCe2071511868aDe',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'AI', decimals: 18, addr: AI },
    tickSpacing: 200, gauged: true,
  },
  {
    poolId: '0x49d4d745c7d4cb9bcaf7fa25e543043e1a723ca874f7ce5cf6dd514decc02b1e',
    label: 'WETH / USDG', venue: 'uni',
    pool: '0x52e65B17fB6E5BA00Ed806f37Afcd2DaA50271Ca',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 1, gauged: false,
  },
]

export interface VaultPosition {
  tokenId: bigint
  poolId: `0x${string}`
  owner: `0x${string}`
  widthBps: number
  tickLower: number
  tickUpper: number
  autoSnuggle: boolean
  autoCompound: boolean
  delaySec: number
  outOfRangeSince: number
  rebalances: number
  depositedAt: number
  cumulativeFees0: bigint
  cumulativeFees1: bigint
  cumulativeRewards: bigint
  liquidity?: bigint
}

/** All vault positions owned by `who`, newest first. Enumerates the vault's
 *  own per-user index, so it never depends on NFT custody (positions live in
 *  the gauge while staked). Enumeration runs in multicall chunks: a failed
 *  slot is the index's out-of-bounds revert (the end), while a transport
 *  failure throws to the caller — a flaky RPC must never masquerade as an
 *  empty account. Cap matches the vault's own 500-per-user limit. */
export async function fetchVaultPositions(who: `0x${string}`): Promise<VaultPosition[]> {
  const ids: bigint[] = []
  const CHUNK = 50
  for (let base = 0; base < 500; base += CHUNK) {
    const chunk = await client.multicall({
      contracts: Array.from({ length: CHUNK }, (_, j) => ({
        address: VAULT, abi: VAULT_ABI, functionName: 'userPositions', args: [who, BigInt(base + j)],
      } as const)),
      allowFailure: true,
    })
    let ended = false
    for (const c of chunk) {
      if (c.status !== 'success') { ended = true; break }
      ids.push(c.result as bigint)
    }
    if (ended) break
  }
  if (!ids.length) return []
  const rows = await client.multicall({
    contracts: ids.map((id) => ({ address: VAULT, abi: VAULT_ABI, functionName: 'positions', args: [id] } as const)),
    allowFailure: false,
  })
  // tokenIds are per-NFPM: a uni-venue position's id must be resolved on the
  // Uni NFPM (ids collide across managers — reading the wrong one returns a
  // STRANGER's liquidity, not an error)
  const liq = await client.multicall({
    contracts: rows.map((r, i) => {
      const poolId = ((r as readonly unknown[])[1] as string).toLowerCase()
      const vp = VAULT_POOLS.find((v) => v.poolId.toLowerCase() === poolId)
      return { address: vp?.venue === 'uni' ? UNI_NFPM : UP_NFPM,
               abi: NFPM_MIN_ABI, functionName: 'positions', args: [ids[i]] } as const
    }),
    allowFailure: true,
  })
  return rows.map((r, i) => {
    const p = r as readonly unknown[]
    const l = liq[i]
    return {
      tokenId: p[0] as bigint, poolId: p[1] as `0x${string}`, owner: p[2] as `0x${string}`,
      widthBps: Number(p[3]), tickLower: Number(p[4]), tickUpper: Number(p[5]),
      autoSnuggle: p[6] as boolean, autoCompound: p[7] as boolean,
      delaySec: Number(p[8]), outOfRangeSince: Number(p[9]), rebalances: Number(p[10]),
      depositedAt: Number(p[12]),
      cumulativeFees0: p[13] as bigint, cumulativeFees1: p[14] as bigint,
      cumulativeRewards: p[15] as bigint,
      liquidity: l.status === 'success' ? ((l.result as readonly unknown[])[7] as bigint) : undefined,
    }
  }).reverse()
}

/** Gas tank state for a user: balance, floor, and whether keeping is paused. */
export async function fetchTank(who: `0x${string}`) {
  const [bal, floor] = await client.multicall({
    contracts: [
      { address: GAS_BANK, abi: GAS_BANK_ABI, functionName: 'tank', args: [who] },
      { address: GAS_BANK, abi: GAS_BANK_ABI, functionName: 'MIN_TANK_WEI' },
    ],
    allowFailure: false,
  })
  return { balance: bal as bigint, floor: floor as bigint, active: (bal as bigint) >= (floor as bigint) }
}

/** Amounts a position currently holds, from liquidity and the range.
 *  Mirrors up_keeper/tickmath.position_amounts. */
export function positionAmounts(liquidity: bigint, tick: number, lower: number, upper: number) {
  const L = Number(liquidity)
  const sq = (t: number) => Math.pow(1.0001, t / 2)
  const [sp, sa, sb] = [sq(tick), sq(lower), sq(upper)]
  if (tick < lower) return { amount0: L * (1 / sa - 1 / sb), amount1: 0 }
  if (tick >= upper) return { amount0: 0, amount1: L * (sb - sa) }
  return { amount0: L * (1 / sp - 1 / sb), amount1: L * (sp - sa) }
}

export const tickToPrice = (tick: number, dec0: number, dec1: number) =>
  Math.pow(1.0001, tick) * Math.pow(10, dec0 - dec1)

// ── write-side ABIs ──────────────────────────────────────────────────────────

export const VAULT_WRITE_ABI = [
  { name: 'deposit', type: 'function', stateMutability: 'nonpayable',
    inputs: [{ type: 'bytes32' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint24' },
             { type: 'uint256' }, { type: 'bool' }, { type: 'bool' }, { type: 'uint256' }, { type: 'address' }],
    outputs: [{ type: 'uint256' }] },
  { name: 'depositSingleSided', type: 'function', stateMutability: 'nonpayable',
    inputs: [{ type: 'bytes32' }, { type: 'address' }, { type: 'uint256' }, { type: 'uint24' },
             { type: 'uint256' }, { type: 'bool' }, { type: 'bool' }, { type: 'uint256' }, { type: 'address' }],
    outputs: [{ type: 'uint256' }] },
  { name: 'withdraw', type: 'function', stateMutability: 'nonpayable',
    inputs: [{ type: 'uint256' }, { type: 'bool' }], outputs: [] },
  // added by the 2026-08-30 upgrade
  { name: 'increaseLiquidity', type: 'function', stateMutability: 'nonpayable',
    inputs: [{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }],
    outputs: [{ type: 'uint128' }] },
  { name: 'stakePosition', type: 'function', stateMutability: 'nonpayable',
    inputs: [{ type: 'uint256' }], outputs: [] },
  { name: 'claimStakingRewards', type: 'function', stateMutability: 'nonpayable',
    inputs: [{ type: 'uint256' }], outputs: [{ type: 'uint256' }] },
  { name: 'updateParameters', type: 'function', stateMutability: 'nonpayable',
    inputs: [{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint24' }, { type: 'bool' }, { type: 'bool' }],
    outputs: [] },
  { name: 'manualSnuggle', type: 'function', stateMutability: 'nonpayable',
    inputs: [{ type: 'uint256' }], outputs: [] },
  // The library's custom errors, so a revert reaches the user by name instead
  // of as a bare 4-byte signature. Without these viem cannot decode them, and
  // "PoolInactive" — a delisted pool — is not something to leave looking like a
  // transient failure.
  ...(['RestakeFailed', 'NotOwner', 'Expired', 'NoGauge', 'PoolInactive',
       'TWAPDivergence', 'NoSuchPosition', 'AlreadyInGauge'] as const)
    // `as const` must sit INSIDE the callback: the outer one cannot reach
    // through .map(), so `type` widens to string and fails abitype's Abi union.
    .map((name) => ({ name, type: 'error', inputs: [] } as const)),
] as const

export const GAS_BANK_WRITE_ABI = [
  { name: 'depositGas', type: 'function', stateMutability: 'payable',
    inputs: [{ type: 'address' }], outputs: [] },
  { name: 'withdrawGas', type: 'function', stateMutability: 'nonpayable',
    inputs: [{ type: 'uint256' }], outputs: [] },
] as const

export const ERC20_ABI = [
  { name: 'balanceOf', type: 'function', stateMutability: 'view',
    inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
  { name: 'allowance', type: 'function', stateMutability: 'view',
    inputs: [{ type: 'address' }, { type: 'address' }], outputs: [{ type: 'uint256' }] },
  { name: 'approve', type: 'function', stateMutability: 'nonpayable',
    inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'bool' }] },
  // WETH-only: wrap native ETH
  { name: 'deposit', type: 'function', stateMutability: 'payable', inputs: [], outputs: [] },
] as const

// ── PnL + recommendations ────────────────────────────────────────────────────

export const VAULT_DEPLOY_BLOCK = 44108035n
export const UP_USDG_V2 = '0x87086329B677c94dF4dA5DFE9a8DA90C73c535bf' as const

const V2_PAIR_ABI = [
  { name: 'getReserves', type: 'function', stateMutability: 'view', inputs: [],
    outputs: [{ type: 'uint112' }, { type: 'uint112' }, { type: 'uint32' }] },
] as const

/** USDG per UP, from the live UP/USDG V2 pair (UP = token0). */
export async function fetchUpPrice(): Promise<number | null> {
  const [r0, r1] = await client.readContract({
    address: UP_USDG_V2, abi: V2_PAIR_ABI, functionName: 'getReserves',
  }) as unknown as [bigint, bigint, number]
  if (r0 === 0n || r1 === 0n) return null
  return (Number(r1) / 1e6) / (Number(r0) / 1e18)
}

const REBALANCED_EVT = {
  name: 'SnuggleRebalanced', type: 'event',
  inputs: [
    { name: 'oldTokenId', type: 'uint256', indexed: true },
    { name: 'newTokenId', type: 'uint256', indexed: true },
    { name: 'owner', type: 'address', indexed: true },
    { name: 'newTickLower', type: 'int24' }, { name: 'newTickUpper', type: 'int24' },
    { name: 'protocolFee0', type: 'uint256' }, { name: 'protocolFee1', type: 'uint256' },
    { name: 'wasManual', type: 'bool' }, { name: 'totalRebalances', type: 'uint32' },
  ],
} as const

const CREATED_EVT = {
  name: 'PositionCreated', type: 'event',
  inputs: [
    { name: 'tokenId', type: 'uint256', indexed: true },
    { name: 'owner', type: 'address', indexed: true },
    { name: 'poolId', type: 'bytes32', indexed: true },
    { name: 'tickLower', type: 'int24' }, { name: 'tickUpper', type: 'int24' },
    { name: 'liquidity', type: 'uint128' }, { name: 'autoSnuggleEnabled', type: 'bool' },
  ],
} as const

const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'

export interface PnlBase {
  amount0: bigint; amount1: bigint
  rootId: bigint; txHash: `0x${string}`; poolId: `0x${string}`
}

/** Trace a live tokenId back through its rebalance lineage to the original
 *  deposit, then read the exact deposited amounts from that transaction's
 *  owner→vault ERC20 transfers. Pure event reads — works for any viewer. */
const CREATED_TOPIC = '0x122df793e932991c659ba0d9c044844fa40f9e9d8ef31c49a72f20eaf0731064'

export async function fetchDepositBase(
  tokenId: bigint, owner: `0x${string}`, expectPoolId?: `0x${string}`,
): Promise<PnlBase | null> {
  const rebals = await client.getLogs({
    address: VAULT, event: REBALANCED_EVT, args: { owner },
    fromBlock: VAULT_DEPLOY_BLOCK, toBlock: 'latest',
  })
  const oldByNew = new Map<bigint, bigint>()
  for (const l of rebals) {
    if (l.args.newTokenId !== undefined && l.args.oldTokenId !== undefined)
      oldByNew.set(l.args.newTokenId, l.args.oldTokenId)
  }
  let root = tokenId
  for (let i = 0; i < 100000 && oldByNew.has(root); i++) root = oldByNew.get(root)!

  const created = await client.getLogs({
    address: VAULT, event: CREATED_EVT, args: { tokenId: root },
    fromBlock: VAULT_DEPLOY_BLOCK, toBlock: 'latest',
  })
  if (!created.length) return null
  const poolId = created[0].args.poolId as `0x${string}`
  // lineage-poisoning guard: tokenIds are per-NFPM and can collide across
  // venues, so a walk can jump chains — a root in a different pool than the
  // queried position means the trace is wrong, not the deposit
  if (expectPoolId && poolId.toLowerCase() !== expectPoolId.toLowerCase()) return null
  const vp = VAULT_POOLS.find((v) => v.poolId.toLowerCase() === poolId.toLowerCase())
  if (!vp) return null

  const rcpt = await client.getTransactionReceipt({ hash: created[0].transactionHash })
  // a batched tx minting several positions makes per-position attribution of
  // the transfers impossible — better no baseline than a shared one
  let creates = 0
  for (const l of rcpt.logs) {
    if (l.address.toLowerCase() === VAULT.toLowerCase() && l.topics[0] === CREATED_TOPIC) creates++
  }
  if (creates !== 1) return null

  // deposit baseline = owner->vault transfers NET of same-tx vault->owner
  // refunds (the vault returns whatever the band's ratio didn't consume)
  let amount0 = 0n, amount1 = 0n
  for (const l of rcpt.logs) {
    if (l.topics[0] !== TRANSFER_TOPIC || l.topics.length !== 3) continue
    const from = `0x${l.topics[1]!.slice(26)}`.toLowerCase()
    const to = `0x${l.topics[2]!.slice(26)}`.toLowerCase()
    const amt = BigInt(l.data)
    let sign = 0n
    if (from === owner.toLowerCase() && to === VAULT.toLowerCase()) sign = 1n
    else if (from === VAULT.toLowerCase() && to === owner.toLowerCase()) sign = -1n
    else continue
    if (l.address.toLowerCase() === vp.token0.addr.toLowerCase()) amount0 += sign * amt
    else if (l.address.toLowerCase() === vp.token1.addr.toLowerCase()) amount1 += sign * amt
  }
  if (amount0 < 0n || amount1 < 0n) return null
  return { amount0, amount1, rootId: root, txHash: created[0].transactionHash, poolId }
}

export interface BandProfile {
  width_bps: number; delay_s: number
  est_net_pct_day: number; rebal_per_day: number; in_range_pct: number
  // present since the capacity model (2026-08-30); optional for older files
  capacity_usd?: number; book_share_pct?: number
}
export interface PoolRecs { name: string; tick_spacing: number; profiles: Record<string, BandProfile> }
export interface BandRecs {
  generated: number; samples: number; window_h: number; size_usd: number
  pools: Record<string, PoolRecs>
}

/** Band recommendations computed from recorded pool behaviour (regenerated
 *  every 6h on the keeper box; bundled copy refreshed at deploy time). */
export async function fetchBandRecs(): Promise<BandRecs | null> {
  try {
    const r = await fetch('/band_recommendations.json')
    return r.ok ? await r.json() as BandRecs : null
  } catch { return null }
}

// ── zap ──────────────────────────────────────────────────────────────────────

/** IbexZap, deployed 2026-08-30. Set to null to hide the zap from the deposit
 *  form without touching anything else. */
export const ZAP: `0x${string}` | null = '0x36A1B2417a9868A601673aCF2495f6AFCFCedb9f'

/** Swap venue the zap routes through, per pool venue. */
export const ZAP_ROUTER: Record<Venue, { addr: `0x${string}`; kind: number }> = {
  up: { addr: '0xC062b870E813fcA720f1e002c234369Ab3aB9415', kind: 1 },
  uni: { addr: '0xCaf681a66D020601342297493863E78C959E5cb2', kind: 2 },
}

export const ZAP_ABI = [
  { name: 'zap', type: 'function', stateMutability: 'nonpayable',
    inputs: [
      { name: 'tokenIn', type: 'address' }, { name: 'tokenOut', type: 'address' },
      { name: 'amountIn', type: 'uint256' }, { name: 'swapAmount', type: 'uint256' },
      { name: 'kind', type: 'uint8' }, { name: 'router', type: 'address' },
      { name: 'spacingOrFee', type: 'int24' }, { name: 'minOut', type: 'uint256' },
      { name: 'deadline', type: 'uint256' }],
    outputs: [{ type: 'uint256' }, { type: 'uint256' }] },
] as const

/** Live tick and pool fee — what the zap needs to size the swap. The fee comes
 *  from the vault's own pool record rather than the pool, so the number we
 *  quote with is the one the vault considers authoritative. */
export async function fetchZapPoolState(
  vp: VaultPool,
): Promise<{ tick: number; feePips: number; liquidity: number } | null> {
  try {
    // active liquidity comes along so the zap can account for the price its own
    // swap moves; without it the quote assumes an infinitely deep pool
    const [slot0, cfg, liq] = await client.multicall({
      contracts: [
        { address: vp.pool, abi: vp.venue === 'uni' ? UNI_POOL_ABI : POOL_ABI, functionName: 'slot0' },
        { address: VAULT, abi: VAULT_ABI, functionName: 'approvedPools', args: [vp.poolId] },
        { address: vp.pool, abi: POOL_LIQ_ABI, functionName: 'liquidity' },
      ],
      allowFailure: false,
    })
    return {
      tick: Number((slot0 as readonly unknown[])[1]),
      feePips: Number((cfg as readonly unknown[])[3]),
      liquidity: Number(liq as bigint),
    }
  } catch { return null }
}

const POOL_LIQ_ABI = [
  { name: 'liquidity', type: 'function', stateMutability: 'view',
    inputs: [], outputs: [{ type: 'uint128' }] },
] as const
