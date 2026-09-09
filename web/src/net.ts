// Network switch: the same app serves mainnet (default) and the testnet
// shakedown world. Build with VITE_NET=testnet to point every address,
// RPC and chain parameter at chain 46630; nothing else in the app should
// branch on network — it reads this module's exports.
import { TESTNET } from './testnet.gen'

export const IS_TESTNET = import.meta.env.VITE_NET === 'testnet'

/** WalletConnect (Reown) project id — public by design: it ships in the page
 *  and is bound to the domain allowlist in the Reown dashboard (ibex.farm;
 *  localhost is always allowed). Baked in on purpose (user, 2026-09-06): an
 *  identifier, not a secret. An env value overrides it. */
export const WC_PROJECT_ID: string = import.meta.env.VITE_WC_PROJECT_ID ?? 'd22add412ef82a7fee111dd7da9ce7b7'   // Reown project "IBEX", domain-allowlisted to ibex.farm

/** IBEX V2 (the diamond) beside V1. Null until deployed: every V2 surface in the
 *  app is hidden while these are null, so the build is inert. Set at deploy time
 *  (here, with the deploy block) or per build through VITE_VAULT2 / VITE_GAS_BANK2 /
 *  VITE_VAULT2_BLOCK for a preview against a fork. */
// static `import.meta.env.VITE_*` reads only: a dynamic `env[k]` makes Vite emit
// the WHOLE env object into the bundle, stray build-time variables included
// (review 2026-09-09)
const addr = (v: string | undefined): `0x${string}` | null =>
  v && /^0x[0-9a-fA-F]{40}$/.test(v) ? (v as `0x${string}`) : null
const V2 = {
  vault2: addr(import.meta.env.VITE_VAULT2),
  gasBank2: addr(import.meta.env.VITE_GAS_BANK2),
  // validated like the addresses: a stray comma in the env threw at module load
  // and white-paged the whole site, V1 included (gate review 2026-09-09)
  vault2DeployBlock: /^\d+$/.test(import.meta.env.VITE_VAULT2_BLOCK || '') ? BigInt(import.meta.env.VITE_VAULT2_BLOCK) : 0n,
}

export const NET = IS_TESTNET ? {
  ...V2,
  chainId: TESTNET.chainId,
  name: TESTNET.name,
  rpcs: TESTNET.rpcs as unknown as string[],
  explorer: TESTNET.explorer,
  vault: TESTNET.vault as `0x${string}`,
  gasBank: TESTNET.gasBank as `0x${string}`,
  zap: TESTNET.zap as `0x${string}` | null,
  weth: TESTNET.weth as `0x${string}`,
  usdg: TESTNET.usdg as `0x${string}`,
  uniNfpm: TESTNET.uniNfpm as `0x${string}`,
  // no up. protocol on testnet; the up-lane consts fall back to harmless
  // stand-ins (the ops page and UP pricing are mainnet-only surfaces)
  upNfpm: TESTNET.uniNfpm as `0x${string}`,
  upToken: '0x57C0E45cB534413D1C20A4240955d6bB250BB4F1' as `0x${string}`,
  uniRouter: TESTNET.router02 as `0x${string}`,
  upRouter: TESTNET.router02 as `0x${string}`,
  voter: null as `0x${string}` | null,
} : {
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
  explorer: 'https://robinhoodchain.blockscout.com',
  vault: '0xa5D95aF71BBA66b1f3B31DB657b5fA76F9c5f8Ed' as `0x${string}`,
  gasBank: '0x78F6e54Bd2bd433AC13Ac7eb55E7321a34C68Fa1' as `0x${string}`,
  zap: '0x36A1B2417a9868A601673aCF2495f6AFCFCedb9f' as `0x${string}` | null,
  weth: '0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73' as `0x${string}`,
  usdg: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168' as `0x${string}`,
  uniNfpm: '0x73991a25C818Bf1f1128dEAaB1492D45638DE0D3' as `0x${string}`,
  upNfpm: '0x07F44c47743A2f36414A82b9F558ECFCf0EEdCEf' as `0x${string}`,
  upToken: '0x57C0E45cB534413D1C20A4240955d6bB250BB4F1' as `0x${string}`,
  uniRouter: '0xCaf681a66D020601342297493863E78C959E5cb2' as `0x${string}`,
  upRouter: '0xC062b870E813fcA720f1e002c234369Ab3aB9415' as `0x${string}`,
  // up. protocol Voter — maps pool -> gauge for the pending-rewards read
  voter: '0x7F749fDD351C1Ceed82d76d7699CB631Eb8332a7' as `0x${string}` | null,
}

/** The testnet's single listed pool, consumed by vaultdata's VAULT_POOLS. */
export const TESTNET_POOL = IS_TESTNET ? {
  pool: TESTNET.pool as `0x${string}`,
  weth: TESTNET.weth as `0x${string}`,
  usdg: TESTNET.usdg as `0x${string}`,
} : null
