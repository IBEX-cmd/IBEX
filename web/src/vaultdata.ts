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
// Uni-lane tokenized stocks + commodities (2026-08-31 listing)
const NVDA = '0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC' as const
const USO = '0xa30FA36Db767ad9eD3f7a60fC79526fB4d56D344' as const
const SPCX = '0x4a0E65A3EcceC6dBe60AE065F2e7bb85Fae35eEa' as const
const AAPL = '0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9' as const
const MSFT = '0xe93237C50D904957Cf27E7B1133b510C669c2e74' as const
// Uni-lane stock boutiques (small honest books; capacity says so on the card)
const SPY = '0x117cc2133c37B721F49dE2A7a74833232B3B4C0C' as const
const TSLA = '0x322F0929c4625eD5bAd873c95208D54E1c003b2d' as const
const GOOGL = '0x2e0847E8910a9732eB3fb1bb4b70a580ADAD4FE3' as const
const CBBTC = '0xCEC185eB182c47d1bA1EFc84e6959e18cd620Be4' as const
// Uni-lane memes (user-picked 2026-08-31; young pools, no telemetry yet)
const IF = '0x232CDFc415D10b673845D83Dc02ba2eaBe7e30d1' as const
const JUGGERNAUT = '0xD7321801CAae694090694Ff55A9323139F043B88' as const
const POOLS_T = '0x385b36Ff682Ab4C76E7c37A66b96aABC466471d5' as const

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
  // Uni lane carries the fee tier in the label: WETH/USDG lists at two tiers,
  // and the tier is real information on every card.
  {
    poolId: '0x49d4d745c7d4cb9bcaf7fa25e543043e1a723ca874f7ce5cf6dd514decc02b1e',
    label: 'WETH / USDG · 0.01%', venue: 'uni',
    pool: '0x52e65B17fB6E5BA00Ed806f37Afcd2DaA50271Ca',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 1, gauged: false,
  },
  // Curated 2026-08-31 (uni telemetry is young — capacity-ranked, one tier
  // per pair). poolId = keccak256("uni:<T0>/<T1>:f<fee>").
  {
    poolId: '0xb67e6ff9f7a475367516518ab0e1576ef6b119990d3abdebc7bb015450551085',
    label: 'WETH / USDG · 0.05%', venue: 'uni',
    pool: '0x69BfaF19C9f377BB306a89aEd9F6B07e2c1a8d9a',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 10, gauged: false,
  },
  {
    poolId: '0x9030653ec7e84c47377ada3b8cdb8619382594b2ac76f73b25fc403750474f64',
    label: 'USDG / NVDA · 0.05%', venue: 'uni',
    pool: '0xd4EB21209C4D6093f80B5b84f5C45cc093EA14a3',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'NVDA', decimals: 18, addr: NVDA },
    tickSpacing: 10, gauged: false,
  },
  {
    poolId: '0x0f219e2f85df401a5ed5a84eb12bbb16e06656b2c1cf00f5fdd19cd9efbbd51f',
    label: 'USDG / USO · 0.3%', venue: 'uni',
    pool: '0x02175608F1b5E6b5ed221cCFdC7Be197D111D915',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'USO', decimals: 18, addr: USO },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: '0x68c428fbb45d77f745003101f9e505d50288eec246dede22b6fbc0878afc5bb3',
    label: 'SPCX / USDG · 0.3%', venue: 'uni',
    pool: '0xEb07d9587eFD1778dFb9c385Ec43EF6d5F9fE401',
    token0: { symbol: 'SPCX', decimals: 18, addr: SPCX }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: '0x649685534ef3e7fdd7f458a75f4e7148246a5195b5272ea5910d3abf4e6fb426',
    label: 'USDG / AAPL · 0.3%', venue: 'uni',
    pool: '0x783C9bbB765047CFdD2b84b92b2Ca9F11D34b7Ed',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'AAPL', decimals: 18, addr: AAPL },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: '0x58fbed2960ab0ba84749ccca5d74cfad224ae213dc3f80e5a2c48ab4e9c0c1c2',
    label: 'USDG / MSFT · 0.3%', venue: 'uni',
    pool: '0xeb60bCD1D920ad6E102690CCFC6fB488899E1510',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'MSFT', decimals: 18, addr: MSFT },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: '0xc2fde21a1ed60e44ac43da19d437e8d00387fd82632e2047b137e2001837d2ed',
    label: 'SPY / USDG · 0.3%', venue: 'uni',
    pool: '0xA43b424Bc609495AED4BCD88d654934b510B0aD9',
    token0: { symbol: 'SPY', decimals: 18, addr: SPY }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: '0x71e435df951f16c1de34e41c85e108edafe7011e7144f35dfc13fcfb5a887871',
    label: 'TSLA / USDG · 0.3%', venue: 'uni',
    pool: '0xf4ACdAEEB7022862A763C9B1B885e11191c889E3',
    token0: { symbol: 'TSLA', decimals: 18, addr: TSLA }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: '0x59a9cb264b32716e172d1a8ae8632490d10252fe8fd2c7170aa4b4b28dd4cfa6',
    label: 'GOOGL / USDG · 0.05%', venue: 'uni',
    pool: '0x34D0dC122CF9A8Eb296fC5e0D3A233625D7d19b7',
    token0: { symbol: 'GOOGL', decimals: 18, addr: GOOGL }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 10, gauged: false,
  },
  // The BTC card (user call 2026-08-31: small book today, bet is it grows —
  // the deep cbBTC/USDG liquidity is on Uniswap V4, which needs its own
  // adapter before the vault can touch it)
  {
    poolId: '0xda89bf09963ac4ae18e28527bfcba1011d5b47f873b418272cc8149ac515810d',
    label: 'WETH / cbBTC · 0.3%', venue: 'uni',
    pool: '0xD30e44aaE604B42a63f6F9A8109FD0408F35b9fb',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'cbBTC', decimals: 8, addr: CBBTC },
    tickSpacing: 60, gauged: false,
  },
  // Memes (user-picked; freshly added to the recorder, so capacity/band data
  // arrives over the coming days — cards show em dashes until then)
  {
    poolId: '0xf974084e5e415d8642595760eb541d95d6def4e356ff7a7812af89a480e3be3a',
    label: 'WETH / IF · 1%', venue: 'uni',
    pool: '0x39A200271525E9641e799127bdAB299DAeF21953',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'IF', decimals: 18, addr: IF },
    tickSpacing: 200, gauged: false,
  },
  {
    poolId: '0x1ac174ea9ba3a8f6b713db69084a84b314ac93981db192282075c6033d130657',
    label: 'WETH / AI · 1%', venue: 'uni',
    pool: '0xc4a21f9d6485FC5893DD4A491B320a83DAF4Da1D',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'AI', decimals: 18, addr: AI },
    tickSpacing: 200, gauged: false,
  },
  {
    poolId: '0xfeb0ec1aba023518ff19ad0e66b7e25fa981954e2681a5b233134c0e6443e72e',
    label: 'WETH / JUGGERNAUT · 1%', venue: 'uni',
    pool: '0x588b0785f50063260003B7790C42f1eF74902746',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'JUGGERNAUT', decimals: 18, addr: JUGGERNAUT },
    tickSpacing: 200, gauged: false,
  },
  {
    poolId: '0xd34fd0c6999b66b245bf52b3e1c8762e4e8c207e8b97330e581573e047ac657b',
    label: 'WETH / POOLS · 1%', venue: 'uni',
    pool: '0x18C346687DE02eE8814364148F0825EB7f674D44',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'POOLS', decimals: 18, addr: POOLS_T },
    tickSpacing: 200, gauged: false,
  },
  {
    poolId: '0xe1d3afd309bcacef10558527f03403b917194338ec22c96379306ea960580ac5',
    label: 'WETH / PONS · 0.3%', venue: 'uni',
    pool: '0xEd50bDeeA8aDC232f159486192a4157281D722ff',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'PONS', decimals: 18, addr: PONS },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: '0x98f692f175b22c089e549efaddcc38251e11a211bf9820ee194ef32c38521535',
    label: 'CASHCAT / WETH · 1%', venue: 'uni',
    pool: '0xA70fc67C9F69da90B63a0e4C05D229954574E313',
    token0: { symbol: 'CASHCAT', decimals: 18, addr: CASHCAT }, token1: { symbol: 'WETH', decimals: 18, addr: WETH },
    tickSpacing: 200, gauged: false,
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
