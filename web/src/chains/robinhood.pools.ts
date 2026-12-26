// Robinhood Chain's curated pools and its stock tokens: the list the vault's owner approved, row for row as it stood in
// vaultdata.ts until 2026-12-26. The page's list is chosen by its chain in vaultdata.ts (VAULT_POOLS), through
// chains/pools.ts. NET is the page's chain, which is this chain whenever this list is the one in use.
import { NET } from '../net'
import { pid, v4PoolId, type Venue, type VaultPool } from '../pooltools'

const WETH = NET.weth, USDG = NET.dollarToken
const V4_OBSERVED_ADAPTER = NET.v4ObservedAdapter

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
const FRONG = '0x6245e67affA44a23077f0Ea7f981a8DC743a0c47' as const
const RVH = '0x96765066f6a040a21EB027167D2315B707c82633' as const   // Ravenhood (user-added 2026-09-02)
const AMC = '0x05a3d1Cd21d0C88145E82600E62e7E496e0F222B' as const   // AMC Entertainment • Robinhood Token (observed pool, 2026-12-07)
const ANT = '0xbbB6c29bCc3a1028A2B54310DF73F4F7A3bcB373' as const   // Anthropic, PBC Class A Common Stock • Robinhood Token (curated 2026-12-19)
const CRCL = '0xdF0992E440dD0be65BD8439b609d6D4366bf1CB5' as const  // Circle Internet Group • Robinhood Token (curated 2026-12-19)
const BE = '0x822CC93fFD030293E9842c30BBD678F530701867' as const    // Bloom Energy • Robinhood Token (curated 2026-12-19)
const AUSD = '0x4f11d7603D1B0D0f021Db552D8A6d88d7fa38ecf' as const  // Arrow USD, 18 decimals (user-added 2026-09-02)
const STRIKE = '0x5aeD379A72BD2533371d153135c47d5EB61BaBc8' as const  // Strike (OAKToken, fixed supply; scout candidate, user-added 2026-09-03)
const DJT = '0x1D11f0496982706C5e14A514D4E79F2e6BdE4516' as const
// three more Robinhood stock tokens (official beacon, verified 2026-09-12), V2 listings
const QQQ = '0xD5f3879160bc7c32ebb4dC785F8a4F505888de68' as const
const TTWO = '0x5e81213613b6B86EaB4c6c50d718d34359459786' as const
const IBM = '0x980dcf6766FA79f5Cf0c4AAdb3ab477ff15a9619' as const
// the up. stock lanes of 2026-09-12 bring three tokens the vault had not held (official beacon, LP probe clean)
const GLD = '0xC9a981FEE1F9DEc688bb123ccDeCc63D0deBFC4e' as const
const HIMS = '0xCceE82fE024c36fA15E1005edE3E9e4787e23D09' as const
const DELTA = '0xe8ffd7e24187F72afB08d75B1bb13088A989a791' as const
const INJOH = '0x2cC0FAC44B8252f6B10208B091aFf2c94B4da77D' as const
const VIRTUAL = '0xc6911796042b15d7Fa4F6CDe69e245DdCd3d9c31' as const
const COIN = '0x6330D8C3178a418788dF01a47479c0ce7CCF450b' as const
const INTC = '0xc72b96e0E48ecd4DC75E1e45396e26300BC39681' as const    // Trump Media wrapper (scout candidate, listed 2026-09-04)
const RBLX = '0xF0C4BF4C582cb3836e98394b1d4e7B7281101bE8' as const   // Roblox wrapper (scout candidate, listed 2026-09-04)
const CHUMP = '0x0E0d2C89a5a019FE1cF762e5e33187631DACC21B' as const  // Chump Coin (vetted + listed 2026-09-09, claude-mem #14685)
const ORBIO = '0xAa07A0e9209e16aC99708C3EC70159c6eF3128A3' as const   // Pons launcher token, fixed supply, no owner (user-added 2026-09-27)
const WALLET = '0x0339f5459FC690aC85F1782e15782A151b4A9E1b' as const   // launcher token (LaunchToken), fixed supply, no owner, launch caps long expired (user-added 2026-10-01)
const BUN = '0x07EBB29a38Fbcb41563817e5E19f2ceC619C90D2' as const   // Bundle Cat: Pons V2 launcher token, fixed supply, no owner, no tax (user-added 2026-10-02)
const MANCER = '0xc72F232a6869e6CF34dC06129AfFD07F8a2a246A' as const   // Clutch collection token: fixed supply, no owner, no fees (user-added 2026-10-03)
const MOO = '0xD9dB30BB0D2b8d2eae3826A1372117E058791e18' as const      // Memory cow Moo: Doppler launch token, fixed supply, balance limit off (user-added 2026-10-03)

/** Pools the vault has approved. poolId = keccak256 of the label used at
 *  addPoolDirect; the phantom fee-helper entry is deliberately excluded. */
export const ROBINHOOD_POOLS: VaultPool[] = [
  {
    poolId: pid('up:WETH/USDG'),
    label: 'WETH / USDG', venue: 'up',
    pool: '0x16679e2ac1A798865eCf1c1639e67693ddB1C220',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 10, gauged: true,
  },
  // Stable pair; gauge exists but pays nothing until its first epoch (listed
  // with the reward adapter attached so positions are staked from day one)
  {
    poolId: pid('up:aUSD/USDG:ts10'),
    label: 'aUSD / USDG', venue: 'up',
    pool: '0x29e3F3d9891cAcF213361Bcbcb7728970D53BaA8',
    token0: { symbol: 'aUSD', decimals: 18, addr: AUSD }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 10, gauged: true,
  },
  // User-added 2026-09-07 (vetted: both tokens already listed elsewhere; fork
  // LP probe 100% back; gauge alive; cardinality raised to 360 the same day)
  {
    poolId: pid('up:WETH/cbBTC:ts10'),
    label: 'WETH / cbBTC', venue: 'up',
    pool: '0xCA56c414FBd2ecB49Be6AFf2B53cf1694876AE05',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'cbBTC', decimals: 8, addr: CBBTC },
    tickSpacing: 10, gauged: true,
  },
  // Scout candidate 2026-09-03: emissions-driven (fees ~$10/d, UP ~$750/d
  // pool-wide), capacity ~$2.6k. Token vetted: plain fixed-supply ERC-20,
  // no owner/tax/pause; pool carries 3000 observation slots.
  {
    poolId: pid('up:STRIKE/USDG:ts2000'),
    label: 'STRIKE / USDG', venue: 'up',
    pool: '0x97Cf6A6271FF5CabdF3A6698E218a47Fb65a15d7',
    token0: { symbol: 'STRIKE', decimals: 18, addr: STRIKE }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 2000, gauged: true,
  },
  // Curated 2026-08-31 (scored over 13 days of telemetry; capacity-ranked).
  // poolId = keccak256("up:<T0>/<T1>:ts<N>") — the ts suffix keeps ids unique
  // across same-pair pools with different spacings (e.g. CASHCAT/WETH ts60).
  {
    poolId: pid('up:CASHCAT/WETH:ts200'),
    label: 'CASHCAT / WETH', venue: 'up',
    pool: '0x4E8649Be40aE67EBbcff99C291B92eE03015917b',
    token0: { symbol: 'CASHCAT', decimals: 18, addr: CASHCAT }, token1: { symbol: 'WETH', decimals: 18, addr: WETH },
    tickSpacing: 200, gauged: true,
  },
  {
    poolId: pid('up:WETH/YARD:ts2000'),
    label: 'WETH / YARD', venue: 'up',
    pool: '0xEbc250ae14467403029D4943CA4ad4B53B511f34',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'YARD', decimals: 18, addr: YARD },
    tickSpacing: 2000, gauged: true,
  },
  {
    poolId: pid('up:YARD/STONKBROKER:ts2000'),
    label: 'YARD / STONKBROKER', venue: 'up',
    pool: '0x1BD5b5315e5350836bd033eF8C0679E5840E5740',
    token0: { symbol: 'YARD', decimals: 18, addr: YARD }, token1: { symbol: 'STONKBROKER', decimals: 18, addr: STONKBROKER },
    tickSpacing: 2000, gauged: true,
  },
  {
    poolId: pid('up:USDG/GME:ts2000'),
    label: 'USDG / GME', venue: 'up',
    pool: '0x5C4cA790d5944e0D5Eb46456FD1B700bf6040849',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'GME', decimals: 18, addr: GME },
    tickSpacing: 2000, gauged: true,
  },
  {
    poolId: pid('up:UP/STONKBROKER:ts200'),
    label: 'UP / STONKBROKER', venue: 'up',
    pool: '0x73eF7245B40392ae8710dFB5398f270b07E20d1D',
    token0: { symbol: 'UP', decimals: 18, addr: UP }, token1: { symbol: 'STONKBROKER', decimals: 18, addr: STONKBROKER },
    tickSpacing: 200, gauged: true,
  },
  {
    poolId: pid('up:WETH/UP:ts200'),
    label: 'WETH / UP', venue: 'up',
    pool: '0x23D641FeCcD207E8794c593e8240444A0674C4Ba',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'UP', decimals: 18, addr: UP },
    tickSpacing: 200, gauged: true,
  },
  // Manual listings 2026-08-31 (user-picked; thin and/or trending — the
  // capacity headline carries the honesty)
  {
    poolId: pid('up:WETH/PONS:ts200'),
    label: 'WETH / PONS', venue: 'up',
    pool: '0x25C93DaC3A72E48E67314709f058CCf56C0Cf43a',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'PONS', decimals: 18, addr: PONS },
    tickSpacing: 200, gauged: true,
  },
  {
    poolId: pid('up:PONS/USDG:ts60'),
    label: 'PONS / USDG', venue: 'up',
    pool: '0x2F393B60eF0CFAf669af63284e5592DC3a657B73',
    token0: { symbol: 'PONS', decimals: 18, addr: PONS }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 60, gauged: true,
  },
  {
    poolId: pid('up:WETH/TENDIES:ts200'),
    label: 'WETH / TENDIES', venue: 'up',
    pool: '0xD53a623c17A5853838FA140cE5706eA008565dA8',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'TENDIES', decimals: 18, addr: TENDIES },
    tickSpacing: 200, gauged: true,
  },
  {
    poolId: pid('up:WETH/AI:ts200'),
    label: 'WETH / AI', venue: 'up',
    pool: '0x1e49a549e9FbbC09e95f7126dCe2071511868aDe',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'AI', decimals: 18, addr: AI },
    tickSpacing: 200, gauged: true,
  },
  {
    poolId: pid('up:WETH/DELTA:ts200'),
    label: 'WETH / DELTA', venue: 'up',
    pool: '0x98EE4aA349D837961abEde0Ed2aA121F161668b6',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'DELTA', decimals: 18, addr: DELTA },
    tickSpacing: 200, gauged: true,
  },
  // Listed 2026-09-27 on V2 only: a $4k gauged book under $77k/day of volume (373 UP/day);
  // our deposit is most of it — a lane to watch, not to size up.
  {
    poolId: pid('up:USDG/ORBIO:ts100'),
    label: 'USDG / ORBIO', venue: 'up',
    pool: '0xcF357BA92Ad61D4F3A9E865D859C8492344B6266',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'ORBIO', decimals: 18, addr: ORBIO },
    tickSpacing: 100, gauged: true,
  },
  // Listed 2026-10-02 on V2 only: a $3.3k gauged book under ~$40k/day of volume (317 UP/day);
  // any deposit is most of the pool — a lane to watch, not to size up.
  {
    poolId: pid('up:BUN/USDG:ts200'),
    label: 'BUN / USDG', venue: 'up',
    pool: '0x38951689db00942D82f85d04F70988bfbB5f67D8',
    token0: { symbol: 'BUN', decimals: 18, addr: BUN }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 200, gauged: true,
  },
  // Listed 2026-09-10 on V2 only (satellite v7 queue → execute, reward adapter V2);
  // ~1.9 WETH deep, gauge live at ~94 UP/day: a small pool, and the card says so.
  {
    poolId: pid('up:WETH/FRONG:ts200'),
    label: 'WETH / FRONG', venue: 'up',
    pool: '0x9334BbCBE77C0883d704f71Db35CCF636639334c',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'FRONG', decimals: 18, addr: FRONG },
    tickSpacing: 200, gauged: true,
  },
  // Listed 2026-09-12 on V2 only: the fourth STONKBROKER pool, USDG-quoted on the 60
  // spacing; gauge live, the scout's best gauged net over the recorded week.
  {
    poolId: pid('up:USDG/STONKBROKER:ts60'),
    label: 'USDG / STONKBROKER', venue: 'up',
    pool: '0x3319CaF98A5C6C947Cb7e6eC6D45d0a8CA090668',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'STONKBROKER', decimals: 18, addr: STONKBROKER },
    tickSpacing: 60, gauged: true,
  },
  // 2026-09-12, V2 only: the up. stock lanes — every gauged Robinhood-stock pool on up. with
  // $25k+ of book (AAPL $339k down to INTC $25k), all paying UP; the first stock pools with
  // emissions rather than fees. Rings raised to 360 where needed, probes clean.
  {
    poolId: pid('up:USDG/AAPL:ts60'),
    label: 'USDG / AAPL', venue: 'up',
    pool: '0x19D55ABa3E5d2C389B7011c634725136dFDcaE33',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'AAPL', decimals: 18, addr: AAPL },
    tickSpacing: 60, gauged: true,
  },
  {
    poolId: pid('up:USDG/GLD:ts10'),
    label: 'USDG / GLD', venue: 'up',
    pool: '0xc9dc17b3fa4d12022E980B1e8Ed118d29c58F2a8',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'GLD', decimals: 18, addr: GLD },
    tickSpacing: 10, gauged: true,
  },
  {
    poolId: pid('up:SPCX/USDG:ts10'),
    label: 'SPCX / USDG', venue: 'up',
    pool: '0x9d590437ABaAe12cf9fE0627cAF4CFd633152599',
    token0: { symbol: 'SPCX', decimals: 18, addr: SPCX }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 10, gauged: true,
  },
  {
    poolId: pid('up:USDG/COIN:ts60'),
    label: 'USDG / COIN', venue: 'up',
    pool: '0xF13a2d87E13904E0B38270686D5953A7D8207b91',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'COIN', decimals: 18, addr: COIN },
    tickSpacing: 60, gauged: true,
  },
  {
    poolId: pid('up:USDG/NVDA:ts60'),
    label: 'USDG / NVDA', venue: 'up',
    pool: '0x18A5aF4E442F8be68968Cc1f00D537F8af2D12Cd',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'NVDA', decimals: 18, addr: NVDA },
    tickSpacing: 60, gauged: true,
  },
  {
    poolId: pid('up:USDG/INTC:ts60'),
    label: 'USDG / INTC', venue: 'up',
    pool: '0x6290Be6e6913708866E6f17eaf3F4FCC7d3fdF67',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'INTC', decimals: 18, addr: INTC },
    tickSpacing: 60, gauged: true,
  },
  // Uni lane carries the fee tier in the label: WETH/USDG lists at two tiers,
  // and the tier is real information on every card.
  {
    poolId: pid('uni:WETH/USDG'),
    label: 'WETH / USDG · 0.01%', venue: 'uni',
    pool: '0x52e65B17fB6E5BA00Ed806f37Afcd2DaA50271Ca',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 1, gauged: false,
  },
  // Curated 2026-08-31 (uni telemetry is young — capacity-ranked, one tier
  // per pair). poolId = keccak256("uni:<T0>/<T1>:f<fee>").
  {
    poolId: pid('uni:WETH/USDG:f500'),
    label: 'WETH / USDG · 0.05%', venue: 'uni',
    pool: '0x69BfaF19C9f377BB306a89aEd9F6B07e2c1a8d9a',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 10, gauged: false,
  },
  // Scout candidates 2026-09-04: deep books with real arbitrage flow against
  // the underlying stocks (DJT $2.8M/24h on $540k, RBLX $5.5M on $950k).
  {
    poolId: pid('uni:DJT/USDG:f10000'),
    label: 'DJT / USDG · 1%', venue: 'uni',
    pool: '0x31a89afd92F9397465649AD03226c52292fc1ae5',
    token0: { symbol: 'DJT', decimals: 18, addr: DJT }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 200, gauged: false,
  },
  // 2026-09-09: 40-day-old meme with 10.9k holders and no whale, $1.16M book, token
  // source verified with every owner power gone (the max-wallet cap is off for
  // good), LP probe clean. Fee lane on the 1% tier — volatile, IL is the risk.
  {
    poolId: pid('uni:WETH/CHUMP:f10000'),
    label: 'WETH / CHUMP · 1%', venue: 'uni',
    pool: '0x714442e9A611f8561A7dF108D6d925132937cFb8',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'CHUMP', decimals: 18, addr: CHUMP },
    tickSpacing: 200, gauged: false,
  },
  {
    poolId: pid('uni:USDG/RBLX:f3000'),
    label: 'USDG / RBLX · 0.3%', venue: 'uni',
    pool: '0x1BDB8e3A79Cb1a7F228808739311E23098D33d43',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'RBLX', decimals: 18, addr: RBLX },
    tickSpacing: 60, gauged: false,
  },
  // 2026-09-12, V2 only: three more stock lanes from the scout's top net-yield rows —
  // QQQ for capacity ($34k, 94% in range), TTWO and IBM for yield (0.8–0.9%/day net).
  // Tokens are Robinhood's own (official beacon), so they are in the keeper's stock set.
  {
    poolId: pid('uni:USDG/QQQ:f500'),
    label: 'USDG / QQQ · 0.05%', venue: 'uni',
    pool: '0xD60A5d14dB690B7Afad71F76B108071D7175597d',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'QQQ', decimals: 18, addr: QQQ },
    tickSpacing: 10, gauged: false,
  },
  {
    poolId: pid('uni:TTWO/USDG:f3000'),
    label: 'TTWO / USDG · 0.3%', venue: 'uni',
    pool: '0xD9Ab4b7fAe6DC2f7020134Ec744A8F53Ef3E5E24',
    token0: { symbol: 'TTWO', decimals: 18, addr: TTWO }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: pid('uni:USDG/IBM:f3000'),
    label: 'USDG / IBM · 0.3%', venue: 'uni',
    pool: '0x8cD848ce18b829C5c769AFf27164078bB52e0E97',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'IBM', decimals: 18, addr: IBM },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: pid('uni:USDG/HIMS:f3000'),
    label: 'USDG / HIMS · 0.3%', venue: 'uni',
    pool: '0xC8C90d3a1c1a24967E773ac2aD0d456BA3E31F64',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'HIMS', decimals: 18, addr: HIMS },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: pid('uni:USDG/GLD:f3000'),
    label: 'USDG / GLD · 0.3%', venue: 'uni',
    pool: '0x7A6A053eCCf1446A2633E05aA6D40D09381997ec',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'GLD', decimals: 18, addr: GLD },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: pid('uni:WETH/DELTA:f10000'),
    label: 'WETH / DELTA · 1%', venue: 'uni',
    pool: '0xD64FbdA67E1015dF43Fa5e49F02cA844729E5F94',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'DELTA', decimals: 18, addr: DELTA },
    tickSpacing: 200, gauged: false,
  },
  {
    poolId: pid('uni:WETH/INJOH:f10000'),
    label: 'WETH / INJOH · 1%', venue: 'uni',
    pool: '0xB09fa4f04032b9d9e690ac4a1d29523b5f9A72DC',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'INJOH', decimals: 18, addr: INJOH },
    tickSpacing: 200, gauged: false,
  },
  {
    poolId: pid('uni:WETH/VIRTUAL:f3000'),
    label: 'WETH / VIRTUAL · 0.3%', venue: 'uni',
    pool: '0x7a11bC7f32AEA2f81E83DA399C70315d9662869C',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'VIRTUAL', decimals: 18, addr: VIRTUAL },
    tickSpacing: 60, gauged: false,
  },
  // Listed 2026-09-27 on V2 only: ORBIO's Uni V3 lane, $104k book, ~$95k/day of volume on the 1% tier.
  {
    poolId: pid('uni:USDG/ORBIO:f10000'),
    label: 'USDG / ORBIO · 1%', venue: 'uni',
    pool: '0x75Ee717303F5212CC1bE3C52ea21f7128954902e',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'ORBIO', decimals: 18, addr: ORBIO },
    tickSpacing: 200, gauged: false,
  },
  // Listed 2026-10-01 on V2 only: WALLET's main pool, $2.2M book, ~$1.8M/day of volume on the 1% tier.
  {
    poolId: pid('uni:WALLET/WETH:f10000'),
    label: 'WALLET / WETH · 1%', venue: 'uni',
    pool: '0x9501A20Bedb8beA0798FE5D4c411f5e270965D49',
    token0: { symbol: 'WALLET', decimals: 18, addr: WALLET }, token1: { symbol: 'WETH', decimals: 18, addr: WETH },
    tickSpacing: 200, gauged: false,
  },
  // Listed 2026-10-02 on V2 only: BUN's main pool, $290k book, ~$535k/day of volume on the 1% tier.
  {
    poolId: pid('uni:BUN/WETH:f10000'),
    label: 'BUN / WETH · 1%', venue: 'uni',
    pool: '0x4F22b1A543711903604d5E84333A9FdD4A63166d',
    token0: { symbol: 'BUN', decimals: 18, addr: BUN }, token1: { symbol: 'WETH', decimals: 18, addr: WETH },
    tickSpacing: 200, gauged: false,
  },
  // Listed 2026-10-03 on V2 only: each token's main pool on the 1% tier (MANCER $472k book /
  // ~$102k a day, MOO $80k / ~$421k; SHROOM's was removed as dead, owner, 2026-12-17).
  {
    poolId: pid('uni:WETH/MANCER:f10000'),
    label: 'WETH / MANCER · 1%', venue: 'uni',
    pool: '0x543127d6a1932689fAaCc1Afad4A81146d9ccF54',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'MANCER', decimals: 18, addr: MANCER },
    tickSpacing: 200, gauged: false,
  },
  {
    poolId: pid('uni:WETH/MOO:f10000'),
    label: 'WETH / MOO · 1%', venue: 'uni',
    pool: '0x9036A9406DAC1c252C364D037f489E5F0A752F54',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'MOO', decimals: 18, addr: MOO },
    tickSpacing: 200, gauged: false,
  },
  {
    poolId: pid('uni:USDG/NVDA:f500'),
    label: 'USDG / NVDA · 0.05%', venue: 'uni',
    pool: '0xd4EB21209C4D6093f80B5b84f5C45cc093EA14a3',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'NVDA', decimals: 18, addr: NVDA },
    tickSpacing: 10, gauged: false,
  },
  {
    poolId: pid('uni:USDG/USO:f3000'),
    label: 'USDG / USO · 0.3%', venue: 'uni',
    pool: '0x02175608F1b5E6b5ed221cCFdC7Be197D111D915',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'USO', decimals: 18, addr: USO },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: pid('uni:SPCX/USDG:f3000'),
    label: 'SPCX / USDG · 0.3%', venue: 'uni',
    pool: '0xEb07d9587eFD1778dFb9c385Ec43EF6d5F9fE401',
    token0: { symbol: 'SPCX', decimals: 18, addr: SPCX }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: pid('uni:USDG/AAPL:f3000'),
    label: 'USDG / AAPL · 0.3%', venue: 'uni',
    pool: '0x783C9bbB765047CFdD2b84b92b2Ca9F11D34b7Ed',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'AAPL', decimals: 18, addr: AAPL },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: pid('uni:USDG/MSFT:f3000'),
    label: 'USDG / MSFT · 0.3%', venue: 'uni',
    pool: '0xeb60bCD1D920ad6E102690CCFC6fB488899E1510',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'MSFT', decimals: 18, addr: MSFT },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: pid('uni:SPY/USDG:f3000'),
    label: 'SPY / USDG · 0.3%', venue: 'uni',
    pool: '0xA43b424Bc609495AED4BCD88d654934b510B0aD9',
    token0: { symbol: 'SPY', decimals: 18, addr: SPY }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: pid('uni:TSLA/USDG:f3000'),
    label: 'TSLA / USDG · 0.3%', venue: 'uni',
    pool: '0xf4ACdAEEB7022862A763C9B1B885e11191c889E3',
    token0: { symbol: 'TSLA', decimals: 18, addr: TSLA }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: pid('uni:GOOGL/USDG:f500'),
    label: 'GOOGL / USDG · 0.05%', venue: 'uni',
    pool: '0x34D0dC122CF9A8Eb296fC5e0D3A233625D7d19b7',
    token0: { symbol: 'GOOGL', decimals: 18, addr: GOOGL }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 10, gauged: false,
  },
  // Listed by IBEX as curated pools on 2026-12-19 (queued 2026-12-18 through satellite v8, scripts/list_curated_pools.sh)
  {
    poolId: pid('uni:USDG/ANT:f500'),
    label: 'USDG / ANT · 0.05%', venue: 'uni',
    pool: '0x75aE79FD767A7cC410AB4EED13f8d3498e878d6A',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'ANT', decimals: 18, addr: ANT },
    tickSpacing: 10, gauged: false,
  },
  {
    poolId: pid('uni:USDG/ANT:f3000'),
    label: 'USDG / ANT · 0.3%', venue: 'uni',
    pool: '0x0Ff3e9A6114a1C1E7a6490a5d9bc250990046400',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'ANT', decimals: 18, addr: ANT },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: pid('uni:USDG/CRCL:f3000'),
    label: 'USDG / CRCL · 0.3%', venue: 'uni',
    pool: '0x654E4143e82a5824445Ade0824351C2A9ACD95a8',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'CRCL', decimals: 18, addr: CRCL },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: pid('uni:AMC/USDG:f3000'),
    label: 'AMC / USDG · 0.3%', venue: 'uni',
    pool: '0xaA34feA710a1A737840329051D81D3B0B7C564d5',
    token0: { symbol: 'AMC', decimals: 18, addr: AMC }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: pid('uni:USDG/BE:f3000'),
    label: 'USDG / BE · 0.3%', venue: 'uni',
    pool: '0x1baD145C8F06444E0dF81c28257cd20231Bd1f16',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'BE', decimals: 18, addr: BE },
    tickSpacing: 60, gauged: false,
  },
  // The BTC card (user call 2026-08-31: small book today, bet is it grows —
  // the deep cbBTC/USDG liquidity is on Uniswap V4, which needs its own
  // adapter before the vault can touch it)
  {
    poolId: pid('uni:WETH/cbBTC:f3000'),
    label: 'WETH / cbBTC · 0.3%', venue: 'uni',
    pool: '0xD30e44aaE604B42a63f6F9A8109FD0408F35b9fb',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'cbBTC', decimals: 8, addr: CBBTC },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: pid('uni:USDG/cbBTC:f500'),
    label: 'USDG / cbBTC · 0.05%', venue: 'uni',
    pool: '0x9664D869540E9D0a76f12C6623946C6D5d201e09',
    token0: { symbol: 'USDG', decimals: 6, addr: USDG }, token1: { symbol: 'cbBTC', decimals: 8, addr: CBBTC },
    tickSpacing: 10, gauged: false,
  },
  // Memes (user-picked; freshly added to the recorder, so capacity/band data
  // arrives over the coming days — cards show em dashes until then)
  {
    poolId: pid('uni:WETH/IF:f10000'),
    label: 'WETH / IF · 1%', venue: 'uni',
    pool: '0x39A200271525E9641e799127bdAB299DAeF21953',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'IF', decimals: 18, addr: IF },
    tickSpacing: 200, gauged: false,
  },
  {
    poolId: pid('uni:WETH/AI:f10000'),
    label: 'WETH / AI · 1%', venue: 'uni',
    pool: '0xc4a21f9d6485FC5893DD4A491B320a83DAF4Da1D',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'AI', decimals: 18, addr: AI },
    tickSpacing: 200, gauged: false,
  },
  {
    poolId: pid('uni:WETH/JUGGERNAUT:f10000'),
    label: 'WETH / JUGGERNAUT · 1%', venue: 'uni',
    pool: '0x588b0785f50063260003B7790C42f1eF74902746',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'JUGGERNAUT', decimals: 18, addr: JUGGERNAUT },
    tickSpacing: 200, gauged: false,
  },
  {
    poolId: pid('uni:WETH/PONS:f3000'),
    label: 'WETH / PONS · 0.3%', venue: 'uni',
    pool: '0xEd50bDeeA8aDC232f159486192a4157281D722ff',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'PONS', decimals: 18, addr: PONS },
    tickSpacing: 60, gauged: false,
  },
  {
    poolId: pid('uni:CASHCAT/WETH:f10000'),
    label: 'CASHCAT / WETH · 1%', venue: 'uni',
    pool: '0xA70fc67C9F69da90B63a0e4C05D229954574E313',
    token0: { symbol: 'CASHCAT', decimals: 18, addr: CASHCAT }, token1: { symbol: 'WETH', decimals: 18, addr: WETH },
    tickSpacing: 200, gauged: false,
  },
  {
    poolId: pid('uni:WETH/RVH:f10000'),
    label: 'WETH / RVH · 1%', venue: 'uni',
    pool: '0xfBd1b5e73760B59b65c63Cf8214BFd96EB4f4870',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'RVH', decimals: 18, addr: RVH },
    tickSpacing: 200, gauged: false,
  },
  // Uniswap V4, the first pool (listed 2026-12-02). `pool` is IBEX's facade for it, which answers the V3
  // views; `v4Id` is the pool's id at the PoolManager, which the chart links use.
  {
    poolId: pid('v4:PONS/USDG:f3000'),
    label: 'PONS / USDG · 0.3%', venue: 'v4',
    pool: '0x3D5c32bC2181408bdDADE6d4e256f159062363B3',
    token0: { symbol: 'PONS', decimals: 18, addr: PONS }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 60, gauged: false, v4Id: v4PoolId(PONS, USDG, 3000, 60),
  },
  // Uniswap V4, the first pool of the second adapter (listed 2026-12-04): ETH / USDG 0.05%, no hook. In the
  // pool's key the first currency is native ETH (the zero address), which is what `v4Id` is made from; the
  // vault holds WETH for it, so the page's token0 is WETH and a deposit or a payout is in WETH, never ETH.
  {
    poolId: pid('v4b:ETH/USDG:f500'),
    label: 'WETH / USDG · 0.05%', venue: 'v4',
    pool: '0x87Ec2c1B878c06855b65ED2F012260BEC5D0A06b',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 10, gauged: false, v4Id: v4PoolId('0x0000000000000000000000000000000000000000', USDG, 500, 10),
  },
  // Uniswap V4, the second adapter's second pool (listed 2026-12-05): ETH / USDG with a hook that sets the swap
  // fee (0x800000 in the key: the dynamic-fee flag) and a tick spacing of 1. The hook is a proxy whose owner can
  // change its code and fee settings at any time (docs/design_v4_second_adapter.md 14.8); the keeper watches it.
  {
    poolId: pid('v4b:ETH/USDG:dyn:987e'),
    label: 'WETH / USDG · hook fee', venue: 'v4',
    pool: '0x7E52Aa7F9dFf2D1a17A2baD44C2C162bACc98e30',
    token0: { symbol: 'WETH', decimals: 18, addr: WETH }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 1, gauged: false, hook: '0x987E330F00B79864a07FE81dFaC344D0078ABCC0',
    v4Id: v4PoolId('0x0000000000000000000000000000000000000000', USDG, 0x800000, 1, '0x987E330F00B79864a07FE81dFaC344D0078ABCC0'),
  },
  // Uniswap V4, the third adapter's first pool (owner's choice of 2026-12-07): AMC / USDG 0.1%, no hook, listed by
  // IBEX with addPoolDirect, so it is a curated pool and NOT read by loadCommunityPools. AMC is the AMC Entertainment
  // Robinhood token (0x05a3…222b), which IBEX's price reference does not price: the pool is held to its own recent
  // price (`observed`: the observer's median, the caps). Shown only once net.ts names its facade, observer and index.
  ...(NET.v4ObservedAmc && V4_OBSERVED_ADAPTER ? [{
    poolId: pid('v4o2:AMC/USDG:f1000'),
    label: 'AMC / USDG · 0.1%', venue: 'v4' as Venue,
    pool: NET.v4ObservedAmc.facade,
    token0: { symbol: 'AMC', decimals: 18, addr: AMC }, token1: { symbol: 'USDG', decimals: 6, addr: USDG },
    tickSpacing: 10, gauged: false, v4Id: v4PoolId(AMC, USDG, 1000, 10),
    observed: { observer: NET.v4ObservedAmc.observer, index: NET.v4ObservedAmc.index },
  }] : []),
]

/** Robinhood's tokenized stocks and ETFs among the listed tokens (see isStockPool in vaultdata.ts) */
export const ROBINHOOD_STOCKS: readonly string[] = [NVDA, USO, SPCX, AAPL, MSFT, SPY, TSLA, GOOGL, DJT, RBLX, QQQ, TTWO, IBM, GLD, COIN, INTC, HIMS, AMC, ANT, CRCL, BE]
