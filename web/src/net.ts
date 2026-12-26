// Network switch: the same app serves mainnet (default) and the testnet
// shakedown world. Build with VITE_NET=testnet to point every address,
// RPC and chain parameter at chain 46630; nothing else in the app should
// branch on network — it reads this module's exports.
import { TESTNET } from './testnet.gen'
import { FACTS } from './chainfacts'
import { MORE_NET } from './chains/nets'

export const IS_TESTNET = import.meta.env.VITE_NET === 'testnet'

/** WalletConnect (Reown) project id — public by design: it ships in the page
 *  and is bound to the domain allowlist in the Reown dashboard (ibex.farm;
 *  localhost is always allowed). Baked in on purpose (user, 2026-09-06): an
 *  identifier, not a secret. An env value overrides it. */
export const WC_PROJECT_ID: string = import.meta.env.VITE_WC_PROJECT_ID ?? 'd22add412ef82a7fee111dd7da9ce7b7'   // Reown project "IBEX", domain-allowlisted to ibex.farm

/** IBEX V2 (the diamond): the product's only vault since V1 was closed out (paused, swept
 *  and its keeper revoked 2026-11-25). Mainnet's addresses are BUILT IN: until then they
 *  came only from VITE_VAULT2 / VITE_GAS_BANK2 / VITE_VAULT2_BLOCK, and a build missing one
 *  silently sent every deposit to V1 (Auditor 2026-11-25). Those variables now override
 *  only in a dev or fork build (a rehearsal against a fork); a production mainnet build
 *  ignores them. The testnet has no built-in V2: vite.config.ts fails that build without them. */
const MAINNET_V2 = {
  vault2: '0xb5f57050a16fa7054fdf59b241f34ac99b713369' as `0x${string}`,
  gasBank2: '0x3fc7de6ae883b43543a7d73896e7ea9bbb0a9341' as `0x${string}`,
  vault2DeployBlock: 58689789n,
}
// static `import.meta.env.VITE_*` reads only: a dynamic `env[k]` makes Vite emit
// the WHOLE env object into the bundle, stray build-time variables included
// (review 2026-09-09)
const addr = (v: string | undefined): `0x${string}` | null =>
  v && /^0x[0-9a-fA-F]{40}$/.test(v) ? (v as `0x${string}`) : null
const envV2 = {
  vault2: addr(import.meta.env.VITE_VAULT2),
  gasBank2: addr(import.meta.env.VITE_GAS_BANK2),
  // validated like the addresses: a stray comma in the env threw at module load
  // and white-paged the whole site (gate review 2026-09-09)
  vault2DeployBlock: /^\d+$/.test(import.meta.env.VITE_VAULT2_BLOCK || '') ? BigInt(import.meta.env.VITE_VAULT2_BLOCK) : 0n,
}
const devOverride = import.meta.env.DEV && envV2.vault2 !== null && envV2.gasBank2 !== null && envV2.vault2DeployBlock > 0n
const V2 = IS_TESTNET
  // the testnet build is refused without all three (vite.config.ts), so these are set
  ? { vault2: envV2.vault2!, gasBank2: envV2.gasBank2!, vault2DeployBlock: envV2.vault2DeployBlock }
  : devOverride ? { vault2: envV2.vault2!, gasBank2: envV2.gasBank2!, vault2DeployBlock: envV2.vault2DeployBlock } : MAINNET_V2

/** A curated observed pool's addresses (the third V4 adapter): its facade, the observer, its registry index. */
export type ObservedEntry = { facade: `0x${string}`; observer: `0x${string}`; index: number }

const TESTNET_NET = {
  ...V2,
  chainId: TESTNET.chainId,
  name: TESTNET.name,
  rpcs: TESTNET.rpcs as unknown as string[],
  // the same nodes for logs, publicnode last (it refuses every log query)
  logRpcs: [...(TESTNET.rpcs as unknown as string[])].sort((a, b) => +a.includes('publicnode') - +b.includes('publicnode')),
  explorer: TESTNET.explorer,
  explorerName: 'Blockscout' as string,
  zap: TESTNET.zap as `0x${string}` | null,
  zapV4: null as `0x${string}` | null,
  v4Quoter: null as `0x${string}` | null,
  weth: TESTNET.weth as `0x${string}`,
  // the chain's dollar token: what a dollar figure is counted in, and the quote of its dollar pools
  dollarToken: TESTNET.usdg as `0x${string}`,
  dollarSymbol: 'USDG' as string,
  dollarDecimals: 6 as number,
  uniNfpm: TESTNET.uniNfpm as `0x${string}`,
  // no up. protocol on testnet; the up-lane consts fall back to harmless
  // stand-ins (the ops page and UP pricing are mainnet-only surfaces)
  upNfpm: TESTNET.uniNfpm as `0x${string}` | null,
  upToken: '0x57C0E45cB534413D1C20A4240955d6bB250BB4F1' as `0x${string}` | null,
  ibexToken: null as `0x${string}` | null,
  uniRouter: TESTNET.router02 as `0x${string}`,
  upRouter: TESTNET.router02 as `0x${string}` | null,
  voter: null as `0x${string}` | null,
  // mainnet's, as before these moved here: the testnet lists no public pool and prices nothing in UP
  upAdapter: '0x42e6f1C48e3581998609E368CC4CF2e62c72558f' as `0x${string}` | null,
  uniAdapter: '0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1' as `0x${string}`,
  upUsdgV2: '0x87086329B677c94dF4dA5DFE9a8DA90C73c535bf' as `0x${string}` | null,
  v4Posm: null as `0x${string}` | null,
  v4Adapter: null as `0x${string}` | null,
  v4HookAdapter: null as `0x${string}` | null,
  v4ObservedAdapter: null as `0x${string}` | null,
  v4ObservedAmc: null as ObservedEntry | null,
  readTank: null as `0x${string}` | null,
}

const ROBINHOOD = {
  ...V2,
  chainId: 4663,
  name: 'Robinhood Chain',
  // publicnode first (2026-09-05): reverts never fall through, and the official
  // RPC intermittently strips revert data, which the deposit form needs to name
  // PoolInactive / TWAPDivergence. A rate-limit hit falls through to official.
  // Dev only: VITE_RPC points the whole app at a local anvil fork for rehearsals
  // (`vite --mode fork` reads web/.env.fork); a production build never reads it.
  rpcs: import.meta.env.DEV && import.meta.env.VITE_RPC
    ? [String(import.meta.env.VITE_RPC)]
    : ['https://robinhood-rpc.publicnode.com', 'https://rpc.mainnet.chain.robinhood.com'],
  // The same nodes in the order LOG queries take them: publicnode LAST. It answers every eth_getLogs, any range,
  // with 403 "archive requests require a personal token" (measured 2026-09-05), so in front it cost each history
  // load a wasted round trip before the official RPC was reached. State reads and reverts keep the order above.
  logRpcs: import.meta.env.DEV && import.meta.env.VITE_RPC
    ? [String(import.meta.env.VITE_RPC)]
    : ['https://rpc.mainnet.chain.robinhood.com', 'https://robinhood-rpc.publicnode.com'],
  explorer: 'https://robinhoodchain.blockscout.com',
  // the explorer's name in the chain's definition (chain.ts). Nothing shows it today: a wallet that adds the
  // chain is sent the explorer's address alone (wallet.ts)
  explorerName: 'Blockscout' as string,
  zap: '0x36A1B2417a9868A601673aCF2495f6AFCFCedb9f' as `0x${string}` | null,
  // V4's own zap (docs/design_v4_zap.md, deployed 2026-12-16): one swap in the one Uniswap V4 pool it is given; no owner.
  // And Uniswap's own quoter, which runs that swap with the pool's hook and undoes it
  zapV4: '0x4CDE7005966f9988C021DAD2e591Ba94c7D11345' as `0x${string}` | null,
  v4Quoter: '0x8Dc178eFB8111BB0973Dd9d722ebeFF267c98F94' as `0x${string}` | null,
  weth: '0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73' as `0x${string}`,
  dollarToken: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168' as `0x${string}`,
  dollarSymbol: 'USDG' as string,
  dollarDecimals: 6 as number,
  uniNfpm: '0x73991a25C818Bf1f1128dEAaB1492D45638DE0D3' as `0x${string}`,
  upNfpm: '0x07F44c47743A2f36414A82b9F558ECFCf0EEdCEf' as `0x${string}` | null,
  upToken: '0x57C0E45cB534413D1C20A4240955d6bB250BB4F1' as `0x${string}` | null,
  // the project's own token on this chain (in a community pool only, so on no curated list); null where there is none
  ibexToken: '0xcc802555c727f5a259509ea865e65585b5131547' as `0x${string}` | null,
  uniRouter: '0xCaf681a66D020601342297493863E78C959E5cb2' as `0x${string}`,
  upRouter: '0xC062b870E813fcA720f1e002c234369Ab3aB9415' as `0x${string}` | null,
  // up. protocol Voter — maps pool -> gauge for the pending-rewards read
  voter: '0x7F749fDD351C1Ceed82d76d7699CB631Eb8332a7' as `0x${string}` | null,
  // the venues' position adapters: the address a public listing names, and how a community pool's venue is told
  upAdapter: '0x42e6f1C48e3581998609E368CC4CF2e62c72558f' as `0x${string}` | null,
  uniAdapter: '0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1' as `0x${string}`,
  // the up. V2 pair UP / USDG, which prices UP
  upUsdgV2: '0x87086329B677c94dF4dA5DFE9a8DA90C73c535bf' as `0x${string}` | null,
  // Uniswap V4: the PositionManager. The V4 paths of the app run only for a pool entry of venue 'v4' (vaultdata.ts)
  v4Posm: '0x58daec3116aae6D93017bAAea7749052E8a04fA7' as `0x${string}` | null,
  // IBEX's position adapter for Uniswap V4: the venue a public V4 listing names, and how a community pool is told to be a V4 pool
  v4Adapter: '0x7f546657Fde42e78D2cCD03BfbA0144852680A0A' as `0x${string}` | null,
  // IBEX's second Uniswap V4 adapter (2026-12-04): pools with a hook, native ETH or a fee the hook sets. A public
  // listing names it only once the vault says its venue is open; a community pool on it is told by this address
  v4HookAdapter: '0x2b45EeeF68B1c0D78321733d5321384fBe1776F2' as `0x${string}` | null,
  // IBEX's third Uniswap V4 adapter (docs/design_v4_price_observer.md): pools with ONE token IBEX can price, held to
  // their own recent price (the observer's median) and capped. The SECOND build (docs/design_observed_adapter_v2.md),
  // deployed 2026-12-08; the first, 0xaFbA…06Cb of 2026-12-07, is retired and holds nothing
  v4ObservedAdapter: '0xef4617CC34eDbb74023906fDD285cF9fef34c001' as `0x${string}` | null,
  // IBEX's own first observed pool, AMC / USDG 0.1% (the owner's choice of 2026-12-07; listed by addPoolDirect, so it
  // is a curated pool, not a community one): its facade, the observer, and the adapter's registry index for it, all
  // registered on the second build 2026-12-08 (block 133391168, registry index 1); it takes deposits only once its
  // listing executes
  v4ObservedAmc: { facade: '0xED77258e7D1dcAe705DbEf837dB764dEbE95CC44', observer: '0xD3e2963E199f8332F48c4c6CF644bD3DfCCaC774', index: 1 } as ObservedEntry | null,
  // the read tank of observed pools (docs/design_observed_read_tank.md): each user pays for his own price reads.
  // null = the site shows nothing of it and asks for nothing. The second build's tank, deployed 2026-12-08
  // (ObservedReadTank; it names the second adapter). The first, 0xc37A…b165, held nothing when it was left
  readTank: '0x0EFA7567f6614184BA115631a5E7E577E658349D' as `0x${string}` | null,
}

/** One entry per chain, by chain id, beside the chain's facts in chainfacts.ts. `NET` is the entry of the page's
 *  chain, chosen once as the modules load (FACTS, from the address the page was loaded at): every module reads
 *  `NET` and builds its constants once, so a page holds one chain's addresses from load to unload. */
/** What an entry holds: every chain's has Robinhood Chain's fields, each with a value of its own. */
export type NetEntry = typeof ROBINHOOD
export const CHAINS: Record<number, NetEntry> = { 4663: ROBINHOOD, ...MORE_NET }

export const NET = IS_TESTNET ? TESTNET_NET : CHAINS[FACTS.id]

/** The testnet's single listed pool, consumed by vaultdata's VAULT_POOLS. */
export const TESTNET_POOL = IS_TESTNET ? {
  pool: TESTNET.pool as `0x${string}`,
  weth: TESTNET.weth as `0x${string}`,
  usdg: TESTNET.usdg as `0x${string}`,
} : null
