// The agent API's addresses and pool list against the site's (docs/design_agent_api.md, section 6: "one test,
// run on the Mac and by the Checker"). The API imports nothing from web/: this reads the site's two files as
// TEXT. Not part of npm run build: Vercel builds this project from agent-api/ alone.
//   node agent-api/crosscheck.mjs      (from the repository's root; needs Foundry's cast for the pool ids)
import { readFileSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { POOLS, TOKENS } from './lib/pools.js'
import { DIAMOND, GAS_BANK, OUT_OF_SCOPE, ZAP, ZAP_ROUTERS } from './lib/addresses.js'

const root = new URL('../web/src/', import.meta.url)
const net = readFileSync(new URL('net.ts', root), 'utf8'), vd = readFileSync(new URL('vaultdata.ts', root), 'utf8')
  // the site's pool list is the chain's own file since 2026-12-26: read after vaultdata.ts, so every check below sees both
  + '\n' + readFileSync(new URL('chains/robinhood.pools.ts', root), 'utf8')
let n = 0, fails = 0
const check = (name, ok, detail = '') => { n++; if (!ok) { fails++; console.log(`FAIL  ${name} ${detail}`) } }
const low = (a) => a.toLowerCase()
const one = (re, text, what) => { const m = text.match(re); if (!m) throw new Error(`the site's file no longer has ${what}`); return m[1] }

check('the vault is the site\'s', low(DIAMOND) === low(one(/MAINNET_V2 = \{\s*vault2: '(0x[0-9a-fA-F]{40})'/, net, 'MAINNET_V2.vault2')))
check('the gas bank is the site\'s', low(GAS_BANK) === low(one(/gasBank2: '(0x[0-9a-fA-F]{40})' as/, net, 'MAINNET_V2.gasBank2')))
// every address this API can put in a `to` is in checksum spelling (EIP-55), by cast's own: the vault, the gas
// bank and each token of the list
{
  const { execFileSync: run } = await import('node:child_process')
  const { TOKENS } = await import('./lib/pools.js')
  const odd = [DIAMOND, GAS_BANK, ZAP, ...Object.keys(TOKENS)].filter((a) => run('cast', ['to-check-sum-address', a.toLowerCase()], { encoding: 'utf8' }).trim() !== a)
  check('the vault, the gas bank, the zap and every token are in checksum spelling', odd.length === 0, odd.join())
}
for (const k of ['v4Adapter', 'v4HookAdapter', 'v4ObservedAdapter']) {
  const a = one(new RegExp(`${k}: '(0x[0-9a-fA-F]{40})'`), net, k)
  check(`the site's ${k} is listed as out of scope`, OUT_OF_SCOPE.map(low).includes(low(a)), a)
}
// every curated entry of the site that carries its pool as a literal: venue, then pool, on following lines
const site = [...vd.matchAll(/venue: '(\w+)',?[^\n]*\n\s*pool: '(0x[0-9a-fA-F]{40})'/g)].map((m) => ({ venue: m[1], pool: low(m[2]) }))
check('the site\'s list was found', site.length >= 60, String(site.length))
const mine = new Map(POOLS.map((p) => [low(p.pool), p.venue]))
const siteIn = site.filter((s) => s.venue === 'up' || s.venue === 'uni')
for (const s of siteIn) check('a site up. or V3 pool is in the API\'s list with the same venue', mine.get(s.pool) === s.venue, s.pool)
for (const [pool, venue] of mine) check('an API pool is one of the site\'s, same venue', siteIn.some((s) => s.pool === pool && s.venue === venue), pool)
for (const s of site.filter((s) => s.venue !== 'up' && s.venue !== 'uni')) check(`a site ${s.venue} pool is NOT in the API's list`, !mine.has(s.pool), s.pool)
check('the same number of up. and V3 pools', siteIn.length === POOLS.length, `${siteIn.length} vs ${POOLS.length}`)

// each pool in full: its two tokens (address, symbol, decimals), its tick spacing, whether it has a gauge,
// and its id, which the site computes from a label and the API carries as read from the vault
const consts = Object.fromEntries([...vd.matchAll(/^const (\w+) = '(0x[0-9a-fA-F]{40})'/gm)].map((m) => [m[1], m[2]]))
consts.WETH = one(/\n  weth: '(0x[0-9a-fA-F]{40})' as/, net, 'the mainnet weth')
consts.USDG = one(/\n  dollarToken: '(0x[0-9a-fA-F]{40})' as/, net, 'the mainnet dollar token')
const FULL = /poolId: pid\('([^']+)'\),\s*\n\s*label: [^\n]*venue: '(\w+)',?[^\n]*\n\s*pool: '(0x[0-9a-fA-F]{40})',\s*\n\s*token0: \{ symbol: '([^']+)', decimals: (\d+), addr: (\w+) \}, token1: \{ symbol: '([^']+)', decimals: (\d+), addr: (\w+) \},\s*\n\s*tickSpacing: (\d+), gauged: (true|false)/g
const full = new Map([...vd.matchAll(FULL)].map((m) => [low(m[3]), m]))
// keccak256 of a label, by Foundry's cast (on the Mac; a missing cast stops this script, it does not skip the check)
const hashOf = (label) => execFileSync('cast', ['keccak', label], { encoding: 'utf8' }).trim()
for (const p of POOLS) {
  const m = full.get(low(p.pool))
  check('the site\'s entry was read in full', !!m, p.pool)
  if (!m) continue
  const [, label, , , s0, d0, c0, s1, d1, c1, spacing, gauged] = m
  check('token0 is the site\'s', !!consts[c0] && low(consts[c0]) === low(p.token0), `${p.pool} ${c0}`)
  check('token1 is the site\'s', !!consts[c1] && low(consts[c1]) === low(p.token1), `${p.pool} ${c1}`)
  check('token0\'s symbol and decimals are the site\'s', TOKENS[p.token0].symbol === s0 && TOKENS[p.token0].decimals === Number(d0), `${p.pool} ${s0}`)
  check('token1\'s symbol and decimals are the site\'s', TOKENS[p.token1].symbol === s1 && TOKENS[p.token1].decimals === Number(d1), `${p.pool} ${s1}`)
  check('the tick spacing is the site\'s', p.tickSpacing === Number(spacing), p.pool)
  check('a gauge on the site is a reward adapter here, and no gauge is none', (p.rewardAdapter !== null) === (gauged === 'true'), p.pool)
  check('the pool id is the hash of the site\'s label', p.poolId === hashOf(label), `${p.pool} ${label}`)
}

// the selectors the read part sends, each against cast's own hash of its signature
const { SELECTORS } = await import('./lib/pools_read.js')
const SIGS = { paused: 'paused()', entryFeeBps: 'entryFeeBps()', exitFeeBps: 'exitFeeBps()', approvedPools: 'approvedPools(bytes32)', fee: 'fee()', slot0: 'slot0()', liquidity: 'liquidity()' }
check('every selector has its signature here', Object.keys(SELECTORS).sort().join() === Object.keys(SIGS).sort().join())
for (const [k, sig] of Object.entries(SIGS)) check(`the selector of ${sig}`, SELECTORS[k] === execFileSync('cast', ['sig', sig], { encoding: 'utf8' }).trim())

// the positions read: its selectors against cast, and each venue's position manager against the site
const pr = await import('./lib/positions_read.js')
const PSIGS = { userPositions: 'userPositions(address)', tank: 'tank(address)', minTank: 'MIN_TANK_WEI()', getPosition: 'getPosition(uint256)', stakingEnabled: 'stakingEnabled(uint256)',
  getStop: 'getStop(uint256)', positions: 'positions(uint256)', slot0: 'slot0()', observe: 'observe(uint32[])' }
check('every positions selector has its signature here', Object.keys(pr.SELECTORS).sort().join() === Object.keys(PSIGS).sort().join())
for (const [k, sig] of Object.entries(PSIGS)) check(`the selector of ${sig}`, pr.SELECTORS[k] === execFileSync('cast', ['sig', sig], { encoding: 'utf8' }).trim())
{
  const d = await import('./lib/depth.js')
  const SIGS = { slot0: 'slot0()', liquidity: 'liquidity()', observe: 'observe(uint32[])', tickBitmap: 'tickBitmap(int16)', ticks: 'ticks(int24)' }
  check('every depth selector has its signature here', Object.keys(d.SELECTORS).sort().join() === Object.keys(SIGS).sort().join())
  for (const [k, sig] of Object.entries(SIGS)) check(`depth: the selector of ${sig}`, d.SELECTORS[k] === execFileSync('cast', ['sig', sig], { encoding: 'utf8' }).trim())
}
const { POSITION_MANAGERS } = await import('./lib/addresses.js')
for (const [venue, name] of [['up', 'upNfpm'], ['uni', 'uniNfpm']]) {
  const m = net.match(new RegExp(name + ":\\s*'(0x[0-9a-fA-F]{40})'"))
  check(`the ${venue} position manager is the site's ${name}`, !!m && m[1] === POSITION_MANAGERS[venue])
}
check('exactly the two venues have a manager', Object.keys(POSITION_MANAGERS).sort().join() === 'uni,up')
// the builders: each selector against cast's own hash, and whole encodings against cast's calldata
{
  const b = await import('./lib/build.js')
  const BSIGS = { approve: 'approve(address,uint256)', deposit: 'deposit(bytes32,uint256,uint256,uint24,uint256,bool,bool,uint256,address,bool)',
    depositOne: 'depositSingleSided(bytes32,address,uint256,uint24,uint256,bool,bool,uint256,address,bool)', withdraw: 'withdraw(uint256,bool)', topUp: 'depositGas(address)', addFunds: 'increaseLiquidity(uint256,uint256,uint256,uint256)', tankWithdraw: 'withdrawGas(uint256)',
    updateParams: 'updateParameters(uint256,uint256,uint24,bool,bool)', setStaking: 'setStaking(uint256,bool)',
    harvest: 'harvest(uint256)', claim: 'claimStakingRewards(uint256)', zap: 'zap(address,address,uint256,uint256,uint8,address,int24,uint256,uint256)', setStop: 'setStop(uint256,int24,uint16)',
    depositShape: 'depositShape((bytes32,uint8,uint256,uint256,int24,uint8,uint8,uint256,bool,bool,bool,uint64,uint256,address),bool,int24,uint16)' }
  check('every builder selector has its signature here', Object.keys(b.SELECTORS).sort().join() === Object.keys(BSIGS).sort().join())
  for (const [k, sig] of Object.entries(BSIGS)) check(`the selector of ${sig}`, b.SELECTORS[k] === execFileSync('cast', ['sig', sig], { encoding: 'utf8' }).trim())
  const cd = (sig, ...args) => execFileSync('cast', ['calldata', sig, ...args.map(String)], { encoding: 'utf8' }).trim()
  const ZERO = '0x' + '0'.repeat(40), BIG = (2n ** 256n - 1n).toString()
  for (const [i, p] of [POOLS[0], POOLS[17], POOLS[POOLS.length - 1]].entries()) {
    const s = { widthBps: [1, 750, 24000][i], delaySeconds: [0, 900, 604800][i], autoRebalance: i !== 1, autoCompound: i === 1, deadline: 1797000600 + i, stake: i !== 2 }
    const a0 = ['1', '25000000', BIG][i], a1 = [BIG, '7', '123456789012345678901'][i]
    check(`deposit into ${p.pool} equals cast's calldata`, b.depositTx({ poolId: p.poolId, amount0: a0, amount1: a1, ...s }).data
      === cd(BSIGS.deposit, p.poolId, a0, a1, s.widthBps, s.delaySeconds, s.autoRebalance, s.autoCompound, s.deadline, ZERO, s.stake))
    const tok = i % 2 ? p.token0 : p.token1
    check(`one-token deposit into ${p.pool} equals cast's calldata`, b.depositOneTx({ poolId: p.poolId, token: tok, amount: a0, ...s }).data
      === cd(BSIGS.depositOne, p.poolId, tok, a0, s.widthBps, s.delaySeconds, false, s.autoCompound, s.deadline, ZERO, s.stake))
    const amt = a1 === BIG ? '5' : a1
    check(`approve on ${p.token0} equals cast's calldata`, b.approveTx(p.token0, amt).data === cd(BSIGS.approve, DIAMOND, amt))
  }
  check("added funds equal cast's calldata, on the vault", b.addFundsTx({ positionId: '53', amount0: '7', amount1: BIG, deadline: 1797001500 }).data === cd(BSIGS.addFunds, '53', '7', BIG, '1797001500') && b.addFundsTx({ positionId: 1, amount0: 0, amount1: 1, deadline: 9 }).to === DIAMOND)
  check("a tank withdrawal equals cast's calldata, on the gas bank", b.tankWithdrawTx(BIG).data === cd(BSIGS.tankWithdraw, BIG) && b.tankWithdrawTx(1).to === GAS_BANK)
  {
    const f = await import('./lib/funds_build.js'), tk = await import('./lib/tank_build.js')
    const SIGS = { getPosition: 'getPosition(uint256)', paused: 'paused()', entryFeeBps: 'entryFeeBps()', approvedPools: 'approvedPools(bytes32)', tank: 'tank(address)', minTank: 'MIN_TANK_WEI()',
      getEthBalance: 'getEthBalance(address)', slot0: 'slot0()', balanceOf: 'balanceOf(address)', allowance: 'allowance(address,address)',
      twapInterval: 'twapInterval()', observe: 'observe(uint32[])' }
    check('every add-funds and tank selector has its signature here', Object.keys(f.SELECTORS).sort().join() === Object.keys(SIGS).sort().join() && Object.keys(tk.SELECTORS).every((k) => k in SIGS))
    for (const [k, sig] of Object.entries(SIGS)) check(`add funds and tank: the selector of ${sig}`, f.SELECTORS[k] === execFileSync('cast', ['sig', sig], { encoding: 'utf8' }).trim() && (!(k in tk.SELECTORS) || tk.SELECTORS[k] === f.SELECTORS[k]))
  }
  check("a change of settings equals cast's calldata (the delay before the width), on the vault", b.updateParametersTx({ positionId: '53', widthBps: 1200, delaySeconds: 300, autoRebalance: true, autoCompound: false }).data === cd(BSIGS.updateParams, '53', '300', '1200', 'true', 'false')
    && b.updateParametersTx({ positionId: 1, widthBps: 5, delaySeconds: 0, autoRebalance: false, autoCompound: true }).to === DIAMOND)
  check("a change of staking equals cast's calldata, on the vault", b.setStakingTx({ positionId: BIG, stake: true }).data === cd(BSIGS.setStaking, BIG, 'true') && b.setStakingTx({ positionId: 7, stake: false }).data === cd(BSIGS.setStaking, '7', 'false'))
  {
    const st = await import('./lib/settings_build.js')
    const SIGS = { getPosition: 'getPosition(uint256)', paused: 'paused()', approvedPools: 'approvedPools(bytes32)', stakingEnabled: 'stakingEnabled(uint256)', isStaked: 'isStaked(uint256)',
      tank: 'tank(address)', minTank: 'MIN_TANK_WEI()', getEthBalance: 'getEthBalance(address)' }
    check('every settings and staking selector has its signature here', Object.keys(st.SELECTORS).sort().join() === Object.keys(SIGS).sort().join())
    for (const [k, sig] of Object.entries(SIGS)) check(`settings and staking: the selector of ${sig}`, st.SELECTORS[k] === execFileSync('cast', ['sig', sig], { encoding: 'utf8' }).trim())
  }
  check("a harvest and a claim equal cast's calldata, on the vault", b.harvestTx('53').data === cd(BSIGS.harvest, '53') && b.claimTx(BIG).data === cd(BSIGS.claim, BIG) && b.harvestTx(1).to === DIAMOND && b.claimTx(1).to === DIAMOND)
  {
    const e = await import('./lib/earnings_build.js')
    const SIGS = { getPosition: 'getPosition(uint256)', getEthBalance: 'getEthBalance(address)', isStaked: 'isStaked(uint256)', pendingRewards: 'pendingRewards(uint256)', rewardToken: 'rewardToken()' }
    check('every harvest and claim selector has its signature here', Object.keys(e.SELECTORS).sort().join() === Object.keys(SIGS).sort().join())
    for (const [k, sig] of Object.entries(SIGS)) check(`harvest and claim: the selector of ${sig}`, e.SELECTORS[k] === execFileSync('cast', ['sig', sig], { encoding: 'utf8' }).trim())
  }
  check("a top-up equals cast's calldata, on the gas bank", b.topUpTx(DIAMOND, '5').data === cd(BSIGS.topUp, DIAMOND) && b.topUpTx(DIAMOND, '5').to === GAS_BANK)
  const dep = await import('./lib/deposit_build.js'), price = await import('./lib/price.js')
  const DSIGS = { paused: 'paused()', entryFeeBps: 'entryFeeBps()', approvedPools: 'approvedPools(bytes32)', tank: 'tank(address)', minTank: 'MIN_TANK_WEI()', balanceOf: 'balanceOf(address)',
    allowance: 'allowance(address,address)', getEthBalance: 'getEthBalance(address)', slot0: 'slot0()', twapInterval: 'twapInterval()', observe: 'observe(uint32[])' }
  check('every deposit-build selector has its signature here', Object.keys(dep.SELECTORS).sort().join() === Object.keys(DSIGS).sort().join())
  for (const [k, sig] of Object.entries(DSIGS)) check(`the selector of ${sig}`, dep.SELECTORS[k] === execFileSync('cast', ['sig', sig], { encoding: 'utf8' }).trim())
  {
    // the average tick the deposit build computes equals the adapter's own getTWAPTick, live, on one pool of each venue
    const { averageTick } = await import('./lib/ticks.js')
    const R = 'https://robinhood-rpc.publicnode.com', call = (...a) => execFileSync('cast', ['call', ...a, '--rpc-url', R], { encoding: 'utf8' }).trim()
    check('the vault averages over 300 seconds, as the build assumes', call(DIAMOND, 'twapInterval()(uint32)') === String(dep.TWAP_S))
    for (const p of [POOLS.find((x) => x.venue === 'up'), POOLS.find((x) => x.venue !== 'up')]) {
      const block = execFileSync('cast', ['block-number', '--rpc-url', R], { encoding: 'utf8' }).trim()
      const cum = call(p.pool, 'observe(uint32[])(int56[],uint160[])', '[300,0]', '--block', block).split('\n')[0].replace(/[\[\]\s]|e\d+/g, '').split(',').map((x) => BigInt(x.match(/-?\d+/)[0]))
      const theirs = Number(call(p.positionAdapter, 'getTWAPTick(address,uint32)(int24)', p.pool, '300', '--block', block).split(' ')[0])
      check(`the average tick equals the ${p.venue} adapter's getTWAPTick at one block`, averageTick(cum[0], cum[1], 300) === theirs, `${averageTick(cum[0], cum[1], 300)} ${theirs}`)
    }
  }
  check('the price reads are slot0() and liquidity()', price.SLOT0 === execFileSync('cast', ['sig', 'slot0()'], { encoding: 'utf8' }).trim() && price.LIQUIDITY === execFileSync('cast', ['sig', 'liquidity()'], { encoding: 'utf8' }).trim())
  for (const id of ['1', '53', BIG]) check(`withdraw ${id.slice(0, 8)} equals cast's calldata`, b.withdrawTx(id).data === cd(BSIGS.withdraw, id, false))
}
// the withdraw build: its selectors and every error name of the table against cast
{
  const w = await import('./lib/withdraw_build.js'), { ERRORS } = await import('./lib/errors.js')
  const WSIGS = { getPosition: 'getPosition(uint256)', paused: 'paused()', exitFeeBps: 'exitFeeBps()', approvedPools: 'approvedPools(bytes32)', slot0: 'slot0()',
    positions: 'positions(uint256)', getEthBalance: 'getEthBalance(address)' }
  check('every withdraw-build selector has its signature here', Object.keys(w.SELECTORS).sort().join() === Object.keys(WSIGS).sort().join())
  for (const [k, sig] of Object.entries(WSIGS)) check(`the selector of ${sig}`, w.SELECTORS[k] === execFileSync('cast', ['sig', sig], { encoding: 'utf8' }).trim())
  let wrong = 0
  for (const [sel, sig] of Object.entries(ERRORS)) if (execFileSync('cast', ['sig', sig], { encoding: 'utf8' }).trim() !== sel) wrong++
  check(`all ${Object.keys(ERRORS).length} error names hash to their selectors`, wrong === 0 && Object.keys(ERRORS).length >= 80, String(wrong))
}
// the sale after a withdrawal: the zap, the routers and their kinds are the site's, its selectors and topics are
// cast's, its calldata too, and the planner answers as the site's own planSellAll over a grid
{
  const z = await import('./lib/zap_build.js'), b = await import('./lib/build.js')
  check('the zap is the site\'s', low(ZAP) === low(one(/dollarToken: [^]*?\n  zap: '(0x[0-9a-fA-F]{40})' as/, net, 'the mainnet zap')))
  for (const [v, k] of [['up', 'upRouter'], ['uni', 'uniRouter']]) {
    check(`the ${v} router is the site's`, low(ZAP_ROUTERS[v].router) === low(one(new RegExp(`  ${k}: '(0x[0-9a-fA-F]{40})' as`), net, k)))
    check(`the ${v} router's kind is the site's`, vd.includes(v === 'up' ? "up: { addr: NET.upRouter, kind: IS_TESTNET ? 2 : 1 }" : "uni: { addr: NET.uniRouter, kind: 2 }") && ZAP_ROUTERS[v].kind === (v === 'up' ? 1 : 2))
  }
  const SIGS = { balanceOf: 'balanceOf(address)', allowance: 'allowance(address,address)', getEthBalance: 'getEthBalance(address)', slot0: 'slot0()', twapInterval: 'twapInterval()', observe: 'observe(uint32[])', fee: 'fee()', liquidity: 'liquidity()', allowedRouter: 'allowedRouter(address)' }
  const cast = (...a) => execFileSync('cast', a, { encoding: 'utf8' }).trim()
  check('every sale-build selector has its signature here', Object.keys(z.SELECTORS).sort().join() === Object.keys(SIGS).sort().join())
  for (const [k, sig] of Object.entries(SIGS)) check(`the sale build's selector of ${sig}`, z.SELECTORS[k] === cast('sig', sig))
  const TOPICS = { transfer: 'Transfer(address,address,uint256)', burn: 'Burn(address,int24,int24,uint128,uint256,uint256)', withdrawn: 'PositionWithdrawn(uint256,address,uint256,uint256,uint256[])' }
  check('three topics', Object.keys(z.TOPICS).sort().join() === Object.keys(TOPICS).sort().join())
  for (const [k, sig] of Object.entries(TOPICS)) check(`the topic of ${sig}`, z.TOPICS[k] === cast('keccak', sig))
  for (const p of [POOLS.find((x) => x.venue === 'up'), POOLS.find((x) => x.venue === 'uni')]) {
    const r = ZAP_ROUTERS[p.venue]
    check(`a sale on ${p.venue} equals cast's calldata`, b.zapTx({ poolId: p.poolId, token: p.token1, amount: 12345678901234567890n, minOut: 987654321n, deadline: 1797000600 }).data
      === cast('calldata', 'zap(address,address,uint256,uint256,uint8,address,int24,uint256,uint256)', p.token1, p.token0, '12345678901234567890', '12345678901234567890', String(r.kind), r.router, String(p.venue === 'uni' ? p.uniFee : p.tickSpacing), '987654321', '1797000600'))
    check(`an approval to the zap on ${p.venue} equals cast's`, b.zapApproveTx(p.token0, 55n).data === cast('calldata', 'approve(address,uint256)', ZAP, '55'))
  }
  const { stripTypeScriptTypes } = await import('node:module')
  const site = await import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(readFileSync(new URL('zapout.ts', root), 'utf8'), { mode: 'transform' })))
  const flow = readFileSync(new URL('ZapOutFlow.tsx', root), 'utf8')
  check('the site sells at the same slippage, within the same limits and for the same day', /const SLIPPAGE_BPS = 100\b/.test(flow) && z.SLIPPAGE_BPS === 100 && site.ZAP_OUT_AVG_LIMIT_TICKS === z.AVG_LIMIT_TICKS && site.ZAP_OUT_MAX_IMPACT_BPS === z.MAX_IMPACT_BPS && z.MAX_AGE_S === 86_400)
  let same = 0, sold = 0, kept = 0
  for (const tick of [-276_324, -196_001, -60, 0, 59, 196_500, 400_000]) for (const d of [-101, -100, -37, 0, 1, 100, 101]) for (const feePips of [88, 500, 3000, 10_000]) for (const liquidity of [0, 1e9, 3.3e15, 7.7e20]) for (const amountIn of [0n, 1n, 29_900_000n, 10n ** 16n, 123_456_789n * 10n ** 12n]) for (const sellToken0 of [true, false]) {
    const a = { amountIn, sellToken0, tick, avgTick: tick + d, feePips, liquidity }, mine = z.planSale(a)
    let theirs; try { theirs = site.planSellAll({ ...a, slippageBps: 100 }) } catch (e) { if (!(e instanceof site.SellDeclined)) throw e; theirs = null }
    if (theirs === null ? !!mine.declined : mine.minOut === theirs.minOut && mine.expectedOut === theirs.expectedOut) same++
    else if (same + 1 > 0 && fails < 5) check('the planner equals the site\'s', false, JSON.stringify({ ...a, amountIn: String(amountIn) }))
    if (theirs) sold++; else kept++
  }
  check('the planner equals the site\'s over the whole grid, and the grid has sales and refusals', same === 7 * 7 * 4 * 4 * 5 * 2 && sold > 500 && kept > 500, `${same} ${sold} ${kept}`)
}
// the stop build: its selectors against cast, its calldata, the vault's limits, and which way round a pool reads
// against the site's own rule (quoteInToken0, whose body must still be the one this was written from)
{
  const t = await import('./lib/stop_build.js'), o = await import('./lib/orient.js'), b = await import('./lib/build.js')
  const SIGS = { getPosition: 'getPosition(uint256)', getStop: 'getStop(uint256)', paused: 'paused()', exitFeeBps: 'exitFeeBps()', approvedPools: 'approvedPools(bytes32)', stopConfig: 'stopConfig()', zapRoute: 'zapRoute(address)',
    tank: 'tank(address)', minTank: 'MIN_TANK_WEI()', getEthBalance: 'getEthBalance(address)', slot0: 'slot0()', observe: 'observe(uint32[])', fee: 'fee()', liquidity: 'liquidity()', positions: 'positions(uint256)', tickBitmap: 'tickBitmap(int16)', ticks: 'ticks(int24)' }
  check('every stop selector has its signature here', Object.keys(t.SELECTORS).sort().join() === Object.keys(SIGS).sort().join())
  for (const [k, sig] of Object.entries(SIGS)) check(`stop: the selector of ${sig}`, t.SELECTORS[k] === execFileSync('cast', ['sig', sig], { encoding: 'utf8' }).trim())
  for (const [id, tick, bps] of [['53', -201000, 300], ['1', 887272, 1000], ['7', 0, 10]]) check(`setStop ${tick} equals cast's calldata`, b.setStopTx({ positionId: id, stopTick: tick, slippageBps: bps }).data === execFileSync('cast', ['calldata', '--', 'setStop(uint256,int24,uint16)', id, String(tick), String(bps)], { encoding: 'utf8' }).trim())
  check('clearing equals cast\'s calldata', b.clearStopTx('53').data === execFileSync('cast', ['calldata', 'setStop(uint256,int24,uint16)', '53', '0', '0'], { encoding: 'utf8' }).trim())
  check('the allowance\'s limits are the site\'s', b.MIN_STOP_BPS === Number(one(/STOP_SLIPPAGE_MIN_BPS = (\d+)/, vd, 'the least allowance')) && b.MAX_STOP_BPS === Number(one(/STOP_SLIPPAGE_MAX_BPS = (\d+)/, vd, 'the most allowance')))
  check('the site\'s rule for the quote token is the one this was written from', vd.includes("const QUOTE_RANK: Record<string, number> = { USD: 2, WETH: 1 }") && vd.includes("a === DOLLAR.toLowerCase() ? 'USD'") && low(consts.USDG) === low('0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168') && vd.includes("const quoteRank = (t: { addr: string }) => QUOTE_RANK[hubOf(t) ?? ''] ?? 0")
    && vd.includes('export const quoteInToken0 = (vp: VaultPool): boolean => quoteRank(vp.token0) > quoteRank(vp.token1)'))
  const rank = (a) => (low(a) === low(consts.USDG) ? 2 : low(a) === low(consts.WETH) ? 1 : 0)
  const wrong = POOLS.filter((p) => o.quoteIs0(p) !== rank(p.token0) > rank(p.token1))
  check('every pool reads the same way round as on the site', wrong.length === 0 && POOLS.some(o.quoteIs0) && !POOLS.every(o.quoteIs0), wrong.map((p) => p.pool).join())
}
// the limit order build: its selectors and calldata against cast, the order's range against the vault's own lines
// and the site's, the width rounding against the site's
{
  const t = await import('./lib/limit_build.js'), b = await import('./lib/build.js'), { orderRange } = await import('./lib/ticks.js')
  const SIGS = { paused: 'paused()', entryFeeBps: 'entryFeeBps()', exitFeeBps: 'exitFeeBps()', approvedPools: 'approvedPools(bytes32)', tank: 'tank(address)', minTank: 'MIN_TANK_WEI()', balanceOf: 'balanceOf(address)', allowance: 'allowance(address,address)', getEthBalance: 'getEthBalance(address)',
    slot0: 'slot0()', twapInterval: 'twapInterval()', observe: 'observe(uint32[])', stopConfig: 'stopConfig()', zapRoute: 'zapRoute(address)', fee: 'fee()', liquidity: 'liquidity()' }
  check('every order selector has its signature here', Object.keys(t.SELECTORS).sort().join() === Object.keys(SIGS).sort().join())
  for (const [k, sig] of Object.entries(SIGS)) check(`order: the selector of ${sig}`, t.SELECTORS[k] === execFileSync('cast', ['sig', sig], { encoding: 'utf8' }).trim())
  const SHAPE = 'depositShape((bytes32,uint8,uint256,uint256,int24,uint8,uint8,uint256,bool,bool,bool,uint64,uint256,address),bool,int24,uint16)', Z = '0x' + '0'.repeat(40), P = POOLS[0]
  for (const [zero, tick, bps, expiry, stake] of [[true, 0, 0, 0, false], [false, 0, 0, 1_797_009_000, true], [true, -230000, 300, 1_797_009_000, false]]) {
    const o = await import('./lib/orient.js'); if (tick && o.quoteIs0(P) === zero) continue
    const mine = b.limitOrderTx({ poolId: P.poolId, token: zero ? P.token0 : P.token1, amount: 123456789n, widthSpacings: 3, closeOnFill: stake, expiry, deadline: 1_797_000_600, stake, stopTick: tick, stopSlippageBps: bps }).data
    check(`depositShape equals cast's calldata (${[zero, tick, expiry]})`, mine === execFileSync('cast', ['calldata', '--', SHAPE, `(${P.poolId},3,${zero ? 123456789 : 0},${zero ? 0 : 123456789},3,0,${zero ? 1 : 0},0,false,false,${stake},${expiry},1797000600,${Z})`, String(stake), String(tick), String(bps)], { encoding: 'utf8' }).trim())
  }
  const here2 = (p) => new URL('../' + p, import.meta.url)
  const shapes = readFileSync(here2('web/src/shapes.tsx'), 'utf8'), lib = readFileSync(here2('contracts/src/v2/libraries/LibShapes.sol'), 'utf8'), form = readFileSync(here2('web/src/Ibex.tsx'), 'utf8')
  const sq = (x) => x.replace(/\s+/g, ' ')
  check('the vault lays an order as this API says', sq(lib).includes('? _clamp(base + spacing, base + spacing + widthSpacings * spacing, spacing) : _clamp(base - widthSpacings * spacing, base, spacing);') && sq(lib).includes('int24 base = TickMath.roundDownToSpacing(tick, spacing); r = new Range[](1);'))
  check('so does the site', sq(shapes).includes('? clamp(base + spacing, base + spacing + widthSpacings * spacing, spacing) : clamp(base - widthSpacings * spacing, base, spacing)') && orderRange(-201003, 10, 3, true).join() === '-201000,-200970' && orderRange(-201003, 10, 3, false).join() === '-201040,-201010')
  check('the width is rounded as on the site', form.includes('const widthSpacings = Math.max(1, Math.round(effWidth / vp.tickSpacing))') && readFileSync(new URL('./lib/limit_build.js', import.meta.url), 'utf8').includes('Math.max(1, Math.round(widthBps / pool.tickSpacing))'))
  check('an expiry of a year at most, as on the site', form.includes('Number(expiryH) <= 24 * 365') && t.MAX_EXPIRY_S === 365 * 86_400)
}
// the curve and bid-ask build: its calldata against cast, its ranges and its split against the vault's own lines and
// the site's, the gas of a move against the site's
{
  const t = await import('./lib/shape_build.js'), b = await import('./lib/build.js'), k = await import('./lib/ticks.js')
  const SIGS = { paused: 'paused()', entryFeeBps: 'entryFeeBps()', exitFeeBps: 'exitFeeBps()', approvedPools: 'approvedPools(bytes32)', tank: 'tank(address)', minTank: 'MIN_TANK_WEI()', balanceOf: 'balanceOf(address)', allowance: 'allowance(address,address)', getEthBalance: 'getEthBalance(address)',
    slot0: 'slot0()', twapInterval: 'twapInterval()', observe: 'observe(uint32[])' }
  check('every shape selector has its signature here', Object.keys(t.SELECTORS).sort().join() === Object.keys(SIGS).sort().join())
  for (const [x, sig] of Object.entries(SIGS)) check(`shape: the selector of ${sig}`, t.SELECTORS[x] === execFileSync('cast', ['sig', sig], { encoding: 'utf8' }).trim())
  const SHAPE = 'depositShape((bytes32,uint8,uint256,uint256,int24,uint8,uint8,uint256,bool,bool,bool,uint64,uint256,address),bool,int24,uint16)', Z = '0x' + '0'.repeat(40), P = POOLS[0]
  for (const [shape, shells, delay, reb, stake] of [['curve', 1, 0, false, true], ['curve', 4, 604800, true, false], ['bidAsk', 0, 900, true, true]]) {
    const mine = b.shapeTx({ poolId: P.poolId, shape, amount0: 123456789n, amount1: 987654321n, widthSpacings: 3, shells, delaySeconds: delay, autoRebalance: reb, deadline: 1_797_000_600, stake }).data
    check(`depositShape equals cast's calldata (${shape} ${shells})`, mine === execFileSync('cast', ['calldata', '--', SHAPE, `(${P.poolId},${shape === 'curve' ? 1 : 2},123456789,987654321,3,${shells},0,${delay},${reb},false,false,0,1797000600,${Z})`, String(stake), '0', '0'], { encoding: 'utf8' }).trim())
  }
  const sq = (x) => x.replace(/\s+/g, ' '), here2 = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8')
  const lib = sq(here2('contracts/src/v2/libraries/LibShapes.sol')), strat = sq(here2('contracts/src/v2/facets/StrategyFacet.sol')), shapes = here2('web/src/shapes.tsx'), funds = sq(here2('contracts/src/v2/facets/FundsFacet.sol'))
  const weights = [...lib.slice(lib.indexOf('function _curveWeights')).matchAll(/w = \[uint16\(([\d_]+)\), ([\d_]+), ([\d_]+), ([\d_]+)\]/g)].map((m) => m.slice(1).map((v) => Number(v.replace(/_/g, ''))).filter((v) => v))
  check('the weights of a curve are the vault\'s', weights.length === 4 && weights.every((w) => k.CURVE_WEIGHTS[w.length].join() === w.join()), JSON.stringify(weights))
  check('a curve\'s shells double, centred as a band', lib.includes('(int24 lo, int24 hi) = centred(tick, spacing, width); r[i] = Range(lo, hi, w[i]); width *= 2;') && lib.includes('int24 below = (n - 1) / 2; (lo, hi) = _clamp(base - below * spacing, base - below * spacing + n * spacing, spacing);'))
  check('a curve lies around the average and needs the live price in its core', strat.includes('r = LibShapes.curve(twap, pc.tickSpacing, p.widthSpacings, p.shells);') && strat.includes('if (spot < r[0].lower || spot >= r[0].upper) revert TWAPSpotDivergence();'))
  check('a bid-ask\'s two ranges', strat.includes('r[0] = LibShapes.limit(dn, pc.tickSpacing, p.widthSpacings, LibShapes.Side.Buy)[0]; r[1] = LibShapes.limit(up, pc.tickSpacing, p.widthSpacings, LibShapes.Side.Sell)[0];'))
  check('the split of the amounts', strat.includes('a0 = i + 1 == n ? rem0 : actual0 * r.weightBps / LibShapes.BPS; a1 = i + 1 == n ? rem1 : actual1 * r.weightBps / LibShapes.BPS;') && strat.includes('if (i == 0) a1 = actual1; else a0 = actual0;') && strat.includes('if (liq == 0) revert ZeroLiquidityMinted();'))
  check('the vault\'s cap on the widest shell, at a deposit and at a change of settings', strat.includes('if (uint256(coreBps) << (p.shells - 1) > s.maxRangeWidthBps) revert ShapeTooWide();') && funds.includes('if (pos.ranges[i].weightBps != 0) shells++; if (uint256(newRangeWidthBps) << (shells - 1) > s.maxRangeWidthBps) revert InvalidShapeWidth();') && funds.includes('newRangeWidthBps % uint24(spacing) != 0) revert InvalidShapeWidth();'))
  // the site's own functions, run on the same inputs
  const { stripTypeScriptTypes } = await import('node:module')
  const site = await import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(shapes.slice(shapes.indexOf('export interface ShapeRange'), shapes.indexOf('/** What the deposit form')))))
  const flat = (r) => r.map((x) => [x.tickLower ?? x.lower, x.tickUpper ?? x.upper, x.weightBps].join()).join(' ')
  let seen = 0, wrong = ''
  for (const p of POOLS) for (const tick of [-201001, -1, 0, 94013]) for (const w of [1, 2, 5, 20]) {
    for (const n of [1, 2, 3, 4]) { seen++; if (flat(k.shapeRanges('curve', tick, tick, p.tickSpacing, w, n)) !== flat(site.curveRanges(tick, p.tickSpacing, w, n))) wrong ||= `curve ${[p.tickSpacing, tick, w, n]}` }
    seen++; if (flat(k.shapeRanges('bidAsk', tick, tick, p.tickSpacing, w, 0)) !== flat(site.bidAskRanges(tick, p.tickSpacing, w))) wrong ||= `bid-ask ${[p.tickSpacing, tick, w]}`
  }
  check('every range equals what the site\'s own code draws, in every pool\'s spacing', seen === POOLS.length * 80 && !wrong, wrong)
  const recut = sq(shapes.slice(shapes.indexOf('export function recutGas'), shapes.indexOf('export function recutCostWei') + 400))
  check('the gas of a move and what the bank adds are the site\'s', recut.includes('return 250_000 + 1_300_000 * Math.max(1, ranges)') && recut.includes('BigInt(gas + 60_000) * price') && t.moveGas(3) === 4_150_000 && t.BANK_OVERHEAD_GAS === 60_000, recut.slice(0, 500))
}
// --- the four values of a closed position's `how` are the ones the box's job can write (scripts/closed_positions.py)
{
  const { HOWS } = await import('./lib/positions_read.js')
  // The public repository holds agent-api/ with no scripts/ folder beside it: only then is the check skipped,
  // and it says so. Where the folder exists the script must be readable: a moved or renamed script fails here.
  if (!existsSync(new URL('../scripts/', import.meta.url))) console.log('skipped: the `how` check (no scripts/ folder beside agent-api/ in this copy)')
  else {
  const py = readFileSync(new URL('../scripts/closed_positions.py', import.meta.url), 'utf8')
  const written = new Set()
  for (const line of py.split('\n')) {
    if (/\["how"\]\s*=/.test(line)) for (const m of line.split('=').slice(1).join('=').replace(/\["[^"]*"\]/g, '').matchAll(/"([^"]+)"/g)) written.add(m[1])   // quoted values; keys in brackets taken out first
    const d = /\.get\("how",\s*"([^"]+)"\)/.exec(line)
    if (d) written.add(d[1])
  }
  check('the API accepts exactly the `how` values the box writes', [...written].sort().join() === [...HOWS].sort().join() && written.size === 4, [...written].join())
  }
}

// The knowledge base's figures against the site and the contracts (kb.test.mjs holds the rest inside agent-api/).
{
  const { KB } = await import('./lib/kb_text.js')
  const kb = (name) => KB[name].replace(/\s+/g, ' ')
  const docs = readFileSync(new URL('Docs.tsx', root), 'utf8').replace(/&apos;/g, "'").replace(/\s+/g, ' ')
  const shapes = readFileSync(new URL('shapes.tsx', root), 'utf8')
  const sol = (f) => readFileSync(new URL('../contracts/src/v2/' + f, import.meta.url), 'utf8')
  check('kb: the one-minute lock is the vault\'s', /MIN_POSITION_HOLD_TIME = 1 minutes;/.test(sol('Base.sol')) && kb('withdraw').includes('in the first minute after the deposit') && kb('limit-orders').includes('after the first minute'))
  check('kb: a panic sell\'s 3% is the site\'s', one(/export const STOP_DEFAULT_BPS = (\d+)/, vd, 'STOP_DEFAULT_BPS') === '300' && kb('panic-sell').includes('The allowance can be 0.1% to 10%. On ibex.farm it is 3% unless the owner changed it;'))
  const strat = sol('facets/StrategyFacet.sol')
  check('kb: a stop\'s allowance of 0.1% to 10% is the vault\'s', /MIN_STOP_SLIPPAGE_BPS = 10;/.test(strat) && /MAX_STOP_SLIPPAGE_BPS = 1000;/.test(strat) && kb('limit-orders').includes('an allowance of 0.1% to 10% under the fair price'))
  const w = one(/CURVE_WEIGHTS: Record<number, number\[\]> = \{\s*([^}]+)\}/, shapes, 'CURVE_WEIGHTS').replace(/[\s_]/g, '')
  check('kb: a curve\'s shares and its four shells are the site\'s', w === '1:[10000],2:[6000,4000],3:[5000,3000,2000],4:[4000,3000,2000,1000],' && /MAX_CURVE_RANGES = 4\b/.test(shapes) && kb('shapes').includes('One to four nested ranges') && kb('shapes').includes('100, 60/40, 50/30/20 or 40/30/20/10 percent'), w)
  check('kb: 8 moves and 24 charged actions a day are the Docs\'', docs.includes('position at most 8 times a day') && docs.includes('for at most 24 keeper actions a day') && kb('rebalance').includes('moves one position at most 8 times a day') && kb('rebalance').includes('at most 24 keeper actions a day'))
  check('kb: the gas of a move is the Docs\'', docs.includes('between about 1.3 and 2.1 million gas') && kb('gas-tank').includes('about 1.3 to 2.1 million gas') && docs.includes("4–5 million gas against a band's 1.6") && kb('shapes').includes('4 to 5 million gas against about 1.6 million for a band'))
  check('kb: the quarter more and the five-minute average are the Docs\'', docs.includes('charged roughly a quarter more than the') && kb('gas-tank').includes('roughly a quarter more than the keeper') && docs.includes('the live price and its five-minute average') && ['panic-sell', 'shapes', 'limit-orders'].every((x) => kb(x).includes('five-minute average')) && docs.includes('a three-shell curve is 4') && kb('shapes').includes('a three-shell curve is 4'))
  check('kb: the 51% is the Docs\'', docs.includes('51% below simply holding') && kb('risks').includes('roughly 51% below holding'))
}

console.log(fails ? `${fails} of ${n} checks FAILED` : `ALL ${n} CHECKS PASSED`)
process.exit(fails ? 1 : 0)
