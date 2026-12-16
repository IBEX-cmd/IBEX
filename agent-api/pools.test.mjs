// The built-in pool list has the SHAPE the design allows (docs/design_agent_api.md, section 3), and holds none
// of the addresses known to be out of scope. No chain, no network: this runs in Vercel's build (npm run build)
// and fails it. It is NOT a proof of the list's contents: an entry of the right shape with a pool nobody
// banned passes it (Checker, 2026-12-13). The contents are proven on the Mac, before every push that touches
// this folder: tools/gen_pools.py --check (the list equals the vault's records) and crosscheck.mjs (it agrees
// with the site, pool by pool).
import { POOLS, TOKENS } from './lib/pools.js'
import { POSITION_ADAPTERS, REWARD_ADAPTER, OUT_OF_SCOPE, DIAMOND, GAS_BANK } from './lib/addresses.js'

let n = 0, fails = 0
const check = (name, ok, detail = '') => { n++; if (!ok) { fails++; console.log(`FAIL  ${name} ${detail}`) } }
const ADDR = /^0x[0-9a-fA-F]{40}$/, ID = /^0x[0-9a-f]{64}$/
const low = (a) => a.toLowerCase()

check('the list is not empty', POOLS.length > 0)
check('nothing out of scope is listed twice', new Set(OUT_OF_SCOPE.map(low)).size === OUT_OF_SCOPE.length)
check('pool ids are unique', new Set(POOLS.map((p) => p.poolId)).size === POOLS.length)
check('pool addresses are unique', new Set(POOLS.map((p) => low(p.pool))).size === POOLS.length)
const banned = new Set([...OUT_OF_SCOPE, DIAMOND, GAS_BANK].map(low))
const KEYS = 'pool,poolId,positionAdapter,rewardAdapter,tickSpacing,token0,token1,uniFee,venue'
for (const p of POOLS) {
  const at = p.poolId
  check('an entry has exactly the nine fields', Object.keys(p).sort().join(',') === KEYS, at)
  check('pool id is 32 bytes of lower-case hex', ID.test(p.poolId), at)
  check('a Uniswap pool names its fee, an up. pool none', p.venue === 'uni' ? Number.isInteger(p.uniFee) && p.uniFee > 0 && p.uniFee <= 10_000 : p.uniFee === null, at)
  check('venue is up or uni', p.venue === 'up' || p.venue === 'uni', at)
  check("the position adapter is its venue's", p.positionAdapter === POSITION_ADAPTERS[p.venue], at)
  for (const k of ['pool', 'token0', 'token1']) check(`${k} is an address`, ADDR.test(p[k]), at)
  check('the reward adapter is the one reward adapter, or null', p.rewardAdapter === null || p.rewardAdapter === REWARD_ADAPTER, at)
  check('token0 sorts below token1', low(p.token0) < low(p.token1), at)
  check('both tokens are in TOKENS', !!TOKENS[p.token0] && !!TOKENS[p.token1], at)
  check('tick spacing is a positive whole number', Number.isInteger(p.tickSpacing) && p.tickSpacing > 0, at)
  for (const k of ['pool', 'token0', 'token1', 'positionAdapter', 'rewardAdapter'])
    check(`${k} is nothing out of scope`, p[k] === null || !banned.has(low(p[k])), at)
}
const used = new Set(POOLS.flatMap((p) => [p.token0, p.token1]))
for (const [a, t] of Object.entries(TOKENS)) {
  check('a token is nothing out of scope', !banned.has(low(a)), a)
  check('a token key is an address', ADDR.test(a), a)
  check('a token belongs to a pool of the list', used.has(a), a)
  check('decimals are 0 to 36', Number.isInteger(t.decimals) && t.decimals >= 0 && t.decimals <= 36, a)
  check('a symbol is short plain text', typeof t.symbol === 'string' && /^[A-Za-z0-9._+$-]{1,16}$/.test(t.symbol), a)
}
console.log(fails ? `${fails} of ${n} checks FAILED` : `ALL ${n} CHECKS PASSED`)
process.exit(fails ? 1 : 0)
