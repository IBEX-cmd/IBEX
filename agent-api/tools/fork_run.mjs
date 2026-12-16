// Rule 8 of docs/design_agent_api.md, section 5: each builder against a local fork of the chain. It builds
// through the same library the endpoint uses, SENDS the transactions from the wallet they were built for
// (impersonated on the fork) and asserts the vault's state after. A local gate, on the Mac, never in Vercel's
// build: it needs anvil and FORK_RPC (never printed). Its command and exit code go into the commit message.
//   FORK_RPC=… node agent-api/tools/fork_run.mjs      (from the repository's root)
import { spawn, execFileSync } from 'node:child_process'
import { readAndSimulate, readTxAndSimulate } from '../lib/rpc.js'
import { zapOutAnswer } from '../lib/zap_build.js'
import { withdrawAnswer } from '../lib/withdraw_build.js'
import { depositAnswer, TOP_UP_WEI } from '../lib/deposit_build.js'
import { addFundsAnswer } from '../lib/funds_build.js'
import { tankTopUpAnswer, tankWithdrawAnswer } from '../lib/tank_build.js'
import { updateParametersAnswer, stakingAnswer } from '../lib/settings_build.js'
import { harvestAnswer, claimAnswer } from '../lib/earnings_build.js'
import { stopSetAnswer, stopClearAnswer } from '../lib/stop_build.js'
import { limitOrderAnswer } from '../lib/limit_build.js'
import { shapeAnswer } from '../lib/shape_build.js'
import { quoteIs0, roles } from '../lib/orient.js'
import { sqrtRatioAtTick } from '../lib/ticks.js'
import { decodePosition, decodeStop } from '../lib/positions_read.js'
import { responseShape, shapeOf } from '../lib/build.js'
import { DIAMOND, GAS_BANK, ZAP, ZAP_ROUTERS } from '../lib/addresses.js'
import { POOLS, TOKENS } from '../lib/pools.js'

const FORK = process.env.FORK_RPC
if (!FORK) { console.log('FORK_RPC is not set'); process.exit(2) }
const PORT = 8598, L = `http://127.0.0.1:${PORT}`
const cast = (...a) => execFileSync('cast', [...a, '--rpc-url', L], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const rpc = (m, ...p) => execFileSync('cast', ['rpc', m, ...p, '--rpc-url', L], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
let n = 0, bad = 0
const check = (what, ok, more = '') => { n++; if (!ok) bad++; console.log(ok ? 'ok   ' : 'FAIL ', what, more) }
// the port must be free: another session's fork on it would be judged in place of ours (Checker, 2026-12-13)
try { cast('block-number'); console.log(`port ${PORT} already answers: another fork is running there. Nothing was run.`); process.exit(2) } catch {}
const anvil = spawn('anvil', ['--fork-url', FORK, '--port', String(PORT), '--silent'], { stdio: 'ignore' })
const stop = () => { try { anvil.kill() } catch {} }
process.on('exit', stop)
try {
  for (let i = 0; ; i++) { try { cast('block-number'); break } catch { if (i > 60) throw new Error('anvil did not start'); await new Promise((r) => setTimeout(r, 500)) } }
  // a block with the clock's own time, so the head is fresh for the reader
  const fresh = () => { rpc('evm_setNextBlockTimestamp', String(Math.floor(Date.now() / 1000))); for (let i = 0; ; i++) { try { rpc('evm_mine'); break } catch (e) { if (i > 2) throw e } } }   // a mine can wait on the fork's source past cast's own limit
  const here = { endpoints: [{ name: 'fork', url: L, windowS: 30 }] }
  const read = (stages, sims) => readAndSimulate(stages, sims, here)
  const bal = (token, who) => BigInt(cast('call', token, 'balanceOf(address)(uint256)', who).split(' ')[0])
  // 1.5 times the estimate, as the guide tells an agent: exactly the estimate can starve the gauge's call (Auditor),
  // and 1.3 times fell short of an unstake whose gauge began to owe rewards after the estimate (2026-12-15)
  const gasFor = (who, tx) => (BigInt(cast('estimate', tx.to, tx.data, '--value', tx.value, '--from', who)) * 3n / 2n).toString()
  const send2 = (who, tx) => JSON.parse(execFileSync('cast', ['send', tx.to, tx.data, '--gas-limit', gasFor(who, tx), '--value', tx.value, '--from', who, '--unlocked', '--json', '--rpc-url', L], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))
  const send = (who, tx) => JSON.parse(execFileSync('cast', ['send', tx.to, tx.data, '--gas-limit', gasFor(who, tx), '--from', who, '--unlocked', '--json', '--rpc-url', L], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))

  // --- the sale after a withdrawal (docs/design_agent_zap_out.md): four positions, an up. and a Uniswap V3 pool, each
  // closed into each of its tokens through the API alone
  {
    const sym = (a) => TOKENS[a].symbol, rdTx = (ask, stages, sims) => readTxAndSimulate(ask, stages, sims, here), quiet = { stdio: 'ignore' }
    const deepest = (venue) => POOLS.filter((p) => p.venue === venue && sym(p.token0) === 'WETH' && sym(p.token1) === 'USDG').map((p) => ({ p, liq: BigInt(cast('call', p.pool, 'liquidity()(uint128)').split(' ')[0]) })).sort((a, b) => (a.liq < b.liq ? 1 : -1))[0].p
    const again = async (f) => { let a = await f(); for (let i = 0; i < 4; i++) { fresh(); a = await f(); if (!/chain could not be read|could not be simulated/.test(a.body.error ?? '')) break } return a }
    const cases = []
    for (const [k, P] of [deepest('up'), deepest('uni')].entries()) for (const [j, into] of [P.token1, P.token0].entries()) {
      const ME = '0x00000000000000000000000000000000000a7' + (10 * (k + 1) + j) + '0'
      for (const x of [ME, P.pool]) { rpc('anvil_impersonateAccount', x); rpc('anvil_setBalance', x, '0x21E19E0C9BAB2400000') }
      const sq = BigInt(cast('call', P.pool, 'slot0()(uint160)').split(' ')[0].split('\n')[0]), A0 = 3n * 10n ** 16n, A1 = (A0 * sq * sq) >> 192n
      // twice what is offered: the wallet holds both tokens besides, and none of that may be sold
      for (const [t, v] of [[P.token0, A0], [P.token1, A1]]) execFileSync('cast', ['send', t, 'transfer(address,uint256)', ME, (v * 2n).toString(), '--from', P.pool, '--unlocked', '--rpc-url', L], quiet)
      const body = { address: ME, poolId: P.poolId, amount0: A0.toString(), amount1: A1.toString(), widthBps: 1000, delaySeconds: 900, autoRebalance: true, autoCompound: false, stake: false }
      let d
      for (let i = 0; i < 20; i++) {
        d = await again(() => depositAnswer(body, { readAndSimulate: read }))
        if (d.body.transactions?.length && (d.status === 422 || d.body.transactions.length > 1)) { for (const t of d.status === 422 ? d.body.transactions : d.body.transactions.slice(0, -1)) send2(ME, t); continue }
        if (d.status === 200 || d.body.simulation?.error !== 'TWAPSpotDivergence()') break
        console.log('      the price is away from its average: waiting 30 s'); await new Promise((r) => setTimeout(r, 30_000))
      }
      if (d.status !== 200) throw new Error('the deposit for the sale was refused: ' + d.body.error)
      const id = Number(cast('call', DIAMOND, 'nextPositionId()(uint256)')); send2(ME, d.body.transactions[0])
      cases.push({ P, into, ME, id, sell: into === P.token1 ? P.token0 : P.token1, what: `${P.venue}, into ${sym(into)}` })
    }
    console.log('      a position cannot be closed in its first minute: waiting a real one'); await new Promise((r) => setTimeout(r, 62_000))
    for (const [k, c] of cases.entries()) {
      const { P, ME, sell, into, what } = c, before = bal(sell, ME)
      fresh(); const w = await again(() => withdrawAnswer({ address: ME, positionId: String(c.id) }, { readAndSimulate: read }))
      const hash = send2(ME, w.body.transactions[0]).transactionHash, paid = bal(sell, ME) - before, nonce = Number(cast('nonce', ME))
      const ask = (o = {}) => again(() => zapOutAnswer({ address: ME, withdrawTx: hash, into, ...o }, { readTxAndSimulate: rdTx }))
      let a = await ask()
      if (a.status !== 200) throw new Error(`${what}: the approval was refused: ` + JSON.stringify(a.body))
      const ap = a.body.transactions[0]
      check(`${what}: first the approval alone, of what the withdrawal's event says it paid, with its nonce`, a.body.transactions.length === 1 && shapeOf(ap).spender === ZAP && shapeOf(ap).amount <= paid && shapeOf(ap).amount > paid * 99n / 100n && a.body.summary.nonce === nonce && a.body.simulation.status === 'ok', `${shapeOf(ap).amount} of ${paid}, nonce ${a.body.summary.nonce}`)
      check('into a token of another pool: refused', (await ask({ into: POOLS.map((p) => p.token1).find((t) => t !== P.token0 && t !== P.token1) })).status === 422)
      check('another wallet with this hash: refused', /not a withdrawal your address sent/.test((await ask({ address: '0x000000000000000000000000000000000000dEaD' })).body.error))
      if (k === 1) {
        // something else is sent first, under a larger old allowance: no approval is built any more
        execFileSync('cast', ['send', sell, 'approve(address,uint256)', ZAP, (shapeOf(ap).amount * 2n).toString(), '--from', ME, '--unlocked', '--rpc-url', L], quiet)
        a = await ask(); check(`${what}: another transaction was sent first: refused, with that reason`, a.status === 422 && /this very sale/.test(a.body.error) && a.body.transactions === undefined, a.body.error)
        send2(ME, ap)   // the wallet sets the exact allowance itself: the sale is then built
      }
      const sendAp = () => execFileSync('cast', ['send', ap.to, ap.data, '--nonce', String(a.body.summary.nonce), '--from', ME, '--unlocked', '--json', '--rpc-url', L], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
      if (k !== 1) check('the approval succeeded with the nonce named', JSON.parse(sendAp()).status === '0x1' && BigInt(cast('call', sell, 'allowance(address,address)(uint256)', ME, ZAP).split(' ')[0]) === shapeOf(ap).amount)
      const late = ap; const copy = () => { try { execFileSync('cast', ['send', late.to, late.data, '--nonce', String(nonce), '--from', ME, '--unlocked', '--rpc-url', L], { stdio: 'ignore', timeout: 8000 }); return true } catch { return false } }
      if (k === 0) execFileSync('cast', ['send', sell, 'transfer(address,uint256)', ZAP, '1', '--from', ME, '--unlocked', '--rpc-url', L], quiet)   // 1 wei left at the zap must block nothing
      if (k === 3) {
        // the tokens moved away, then back
        const all = bal(sell, ME), move = (from, to, v) => execFileSync('cast', ['send', sell, 'transfer(address,uint256)', to, v.toString(), '--from', from, '--unlocked', '--rpc-url', L], quiet)
        move(ME, P.pool, all); a = await ask(); check(`${what}: the tokens are gone: refused`, a.status === 422 && /no longer hold/.test(a.body.error) && a.body.transactions === undefined, a.body.error); move(P.pool, ME, all)
      }
      a = await ask()
      if (a.status !== 200) throw new Error(`${what}: the sale was refused: ` + JSON.stringify(a.body))
      const t = a.body.transactions[0], s = shapeOf(t), b = [bal(sell, ME), bal(into, ME)]
      check(`${what}: then the sale alone, of exactly that amount, simulation ok`, a.body.transactions.length === 1 && s.call === 'zap' && s.amount === shapeOf(ap).amount && a.body.simulation.status === 'ok' && a.body.summary.step === 'sale')
      if (k === 3) {
        // the same sale is refused while the pool is pushed past 1% of its average
        const r = ZAP_ROUTERS[P.venue].router, push = 3000n * 10n ** 18n, pool = P.pool, spot = Number(cast('call', pool, 'slot0()(uint160,int24)').split('\n')[1].split(' ')[0]), target = sqrtRatioAtTick(spot - 130)
        const whale = '0x00000000000000000000000000000000000a7990'; rpc('anvil_impersonateAccount', whale); rpc('anvil_setBalance', whale, '0x21E19E0C9BAB2400000')
        execFileSync('cast', ['send', P.token0, 'deposit()', '--value', push.toString(), '--from', whale, '--unlocked', '--rpc-url', L], quiet)
        execFileSync('cast', ['send', P.token0, 'approve(address,uint256)', r, push.toString(), '--from', whale, '--unlocked', '--rpc-url', L], quiet)
        execFileSync('cast', ['send', r, 'exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))', `(${P.token0},${P.token1},${P.uniFee},${whale},${push},0,${target})`, '--gas-limit', '12000000', '--from', whale, '--unlocked', '--rpc-url', L], quiet)
        a = await ask(); check(`${what}: the pool pushed 130 ticks: refused`, a.status === 422 && /more than 1% from its/.test(a.body.error) && a.body.transactions === undefined, a.body.error)
        // the sale built before the push: its own minimum holds or stops it, never a worse fill
        let rc = null; try { rc = send2(ME, t) } catch { /* refused at the estimate */ }
        check('the sale built before the push pays its minimum or sells nothing', rc?.status === '0x1' ? bal(into, ME) - b[1] >= s.minOut : bal(sell, ME) === b[0] && bal(into, ME) === b[1], rc ? `${bal(into, ME) - b[1]} of ${s.minOut}` : 'it would have failed')
        continue
      }
      const rc = send2(ME, t), got = bal(into, ME) - b[1]
      check(`${what}: sold exactly the amount, what arrived is the forecast and at least the minimum, within the gas estimate`, rc.status === '0x1' && b[0] - bal(sell, ME) === s.amount - (k === 0 ? 1n : 0n) && got === BigInt(a.body.summary.expectedOut) && got >= s.minOut && BigInt(rc.gasUsed) <= BigInt(a.body.gas.estimate), `sold ${b[0] - bal(sell, ME)}, got ${got}, minimum ${s.minOut}, gas ${BigInt(rc.gasUsed)} of ${a.body.gas.estimate}`)
      check('a late copy of the approval cannot land: its nonce is used', copy() === false && BigInt(cast('call', sell, 'allowance(address,address)(uint256)', ME, ZAP).split(' ')[0]) === 0n)
      let second = true; try { send2(ME, t) } catch { second = false }
      check('a second copy of the sale fails', second === false)
      a = await ask(); check(`${what}: asked again after the sale: refused, nothing to send`, a.status === 422 && /this very sale/.test(a.body.error) && a.body.transactions === undefined, a.body.error)
    }
  }

  // --- withdraw: the first open position found from the newest down (all of them: they are few), owned by a wallet, in a pool of the list
  const next = Number(cast('call', DIAMOND, 'nextPositionId()(uint256)'))
  let done = false
  for (let id = next - 1; id > 0 && !done; id--) {
    const owner = '0x' + cast('call', DIAMOND, 'getPosition(uint256)', String(id)).slice(2 + 64 + 24, 2 + 128)
    if (/^0x0{40}$/.test(owner)) continue
    fresh()
    // asked twice: the first answer only makes anvil fetch the state it needs from the fork's source, which can
    // take longer than the reader waits; the second is the one that is judged
    await withdrawAnswer({ address: owner, positionId: String(id) }, { readAndSimulate: read })
    fresh()
    let a = await withdrawAnswer({ address: owner, positionId: String(id) }, { readAndSimulate: read })
    if (a.status !== 200 || a.body.summary.forecast !== 'estimate') continue
    done = true
    const b = a.body, s = b.summary
    console.log(`withdraw of position ${id}, pool ${s.pool}`)
    check('the response is inside the table', responseShape(b.transactions).length === 1)
    check('the simulation says ok', b.simulation.status === 'ok', JSON.stringify(b.simulation))
    check('the gas was estimated', b.gas !== 'unread' && BigInt(b.gas.estimate) > 100000n)
    const stranger = await withdrawAnswer({ address: '0x000000000000000000000000000000000000dEaD', positionId: String(id) }, { readAndSimulate: read })
    check('a stranger is refused', stranger.status === 422 && stranger.body.error === 'the position belongs to another address')
    rpc('anvil_impersonateAccount', owner); rpc('anvil_setBalance', owner, '0x56BC75E2D63100000')
    const before = [bal(s.token0.address, owner), bal(s.token1.address, owner)]
    const receipt = send(owner, b.transactions[0])
    check('the transaction succeeded', receipt.status === '0x1')
    check('the gas used is within the estimate', BigInt(receipt.gasUsed) <= BigInt(b.gas.estimate), `${BigInt(receipt.gasUsed)} of ${b.gas.estimate}`)
    const got = [bal(s.token0.address, owner) - before[0], bal(s.token1.address, owner) - before[1]]
    // the payout is the forecast, plus whatever fees were waiting; the price did not move on the fork. The room for the
    // fees is 5% of what the WHOLE position is worth, in each token: an order holds one token and earns fees in both
    const sq = BigInt(cast('call', s.pool, 'slot0()(uint160)').split(' ')[0].split('\n')[0]), P0 = BigInt(s.principal0), P1 = BigInt(s.principal1)
    const whole = [P0 + (P1 << 192n) / (sq * sq), P1 + ((P0 * sq * sq) >> 192n)]
    for (const k of [0, 1]) {
      const want = BigInt(s[`payout${k}`]), cap = [P0, P1][k] + whole[k] / 20n + 10n
      check(`token${k}: paid at least the forecast and no more than the principal plus 5% of the position`, got[k] >= want - 10n && got[k] <= cap, `forecast ${want}, paid ${got[k]}`)
    }
    const after = '0x' + cast('call', DIAMOND, 'getPosition(uint256)', String(id)).slice(2 + 64 + 24, 2 + 128)
    check('the position is closed: it has no owner', /^0x0{40}$/.test(after))
    fresh()
    a = await withdrawAnswer({ address: owner, positionId: String(id) }, { readAndSimulate: read })
    check('a second build for it is refused: no such position, or already closed', a.status === 422 && a.body.error === 'no such position, or already closed')
  }
  check('an open position in a pool of the list was found to test with', done)

  // --- deposit: a fresh wallet, the deepest WETH / USDG pool of the list; top-up, approvals, deposit, then out
  {
    const sym = (a) => TOKENS[a].symbol
    const P = POOLS.filter((p) => sym(p.token0) === 'WETH' && sym(p.token1) === 'USDG').map((p) => ({ p, liq: BigInt(cast('call', p.pool, 'liquidity()(uint128)').split(' ')[0]) })).sort((a, b) => (a.liq < b.liq ? 1 : -1))[0].p
    const ME = '0x00000000000000000000000000000000000a6e47'
    console.log(`deposit into ${P.pool} (${P.venue}) from a fresh wallet`)
    rpc('anvil_setBalance', ME, '0xDE0B6B3A7640000'); rpc('anvil_impersonateAccount', ME)
    // the pool itself holds both tokens: it hands the test wallet 0.05 WETH and 200 USDG
    rpc('anvil_impersonateAccount', P.pool); rpc('anvil_setBalance', P.pool, '0xDE0B6B3A7640000')
    const A0 = 5n * 10n ** 16n, A1 = 200n * 10n ** 6n
    execFileSync('cast', ['send', P.token0, 'transfer(address,uint256)', ME, (2n * A0).toString(), '--from', P.pool, '--unlocked', '--rpc-url', L], { stdio: 'ignore' })
    execFileSync('cast', ['send', P.token1, 'transfer(address,uint256)', ME, (2n * A1).toString(), '--from', P.pool, '--unlocked', '--rpc-url', L], { stdio: 'ignore' })
    const body = { address: ME, poolId: P.poolId, amount0: A0.toString(), amount1: A1.toString(), widthBps: 1000, delaySeconds: 900, autoRebalance: true, autoCompound: false, stake: false }
    const build = async (b = body) => { await depositAnswer(b, { readAndSimulate: read }); fresh(); return depositAnswer(b, { readAndSimulate: read }) }
    const tank = () => BigInt(cast('call', GAS_BANK, 'tank(address)(uint256)', ME).split(' ')[0])
    const posOf = (id) => decodePosition(cast('call', DIAMOND, 'getPosition(uint256)', String(id)))
    fresh()
    let a = await build()
    check('an empty gas tank: refused, with the top-up and nothing else', a.status === 422 && a.body.transactions.length === 1 && shapeOf(a.body.transactions[0]).call === 'topUp' && shapeOf(a.body.transactions[0]).owner === ME, JSON.stringify(a.body).slice(0, 300))
    check('the top-up succeeded', send2(ME, a.body.transactions[0]).status === '0x1')
    check('the tank holds the top-up', tank() === TOP_UP_WEI)
    a = await build()
    check('then: two approvals and the deposit; the simulation waits for the approvals', a.status === 200 && a.body.transactions.length === 3 && a.body.simulation.status === 'unread', JSON.stringify(a.body).slice(0, 400))
    responseShape(a.body.transactions, ME)
    for (const t of a.body.transactions.slice(0, 2)) check(`an approval of exactly ${shapeOf(t).amount} succeeded`, send2(ME, t).status === '0x1')
    a = await build()
    // The vault refuses a two-token deposit while the pool's price is more than ten tick spacings from its
    // five-minute average, and on this pool that is ten ticks: the market of that minute, not a fault (Checker,
    // 2026-12-13). Nothing trades on the fork, so the average reaches the price within five real minutes: wait.
    for (let i = 0; i < 12 && a.status === 422 && a.body.simulation?.error === 'TWAPSpotDivergence()'; i++) {
      console.log('      the pool\'s price is away from its average (TWAPSpotDivergence, named by the build): waiting 30 s')
      await new Promise((r) => setTimeout(r, 30_000)); a = await build()
    }
    if (a.status !== 200) throw new Error('the deposit build was refused: ' + a.body.error)
    // a simulation the local fork did not answer in time says "unread": ask again, twice at most (an unread that
    // stays is still a FAIL below)
    for (let i = 0; i < 2 && a.status === 200 && a.body.simulation.status === 'unread' && a.body.transactions.length === 1; i++) a = await build()
    check('asked again: the deposit alone, and its simulation says ok', a.status === 200 && a.body.transactions.length === 1 && a.body.simulation.status === 'ok', JSON.stringify(a.body.simulation) + JSON.stringify(a.body.checks))
    const forecast = a.body.summary
    const nextBefore = Number(cast('call', DIAMOND, 'nextPositionId()(uint256)'))
    const before = [bal(P.token0, ME), bal(P.token1, ME)]
    const receipt = send2(ME, a.body.transactions[0])
    check('the deposit succeeded, within the gas estimate', receipt.status === '0x1' && BigInt(receipt.gasUsed) <= BigInt(a.body.gas.estimate), `${BigInt(receipt.gasUsed)} of ${a.body.gas.estimate}`)
    const pos = posOf(nextBefore)
    check('the new position: the caller owns it, in that pool, with the settings asked', pos.owner === ME && pos.poolId === P.poolId && pos.widthBps === 1000 && pos.delaySeconds === 900 && pos.autoRebalance === true && pos.autoCompound === false && pos.ranges.length === 1)
    const took = [before[0] - bal(P.token0, ME), before[1] - bal(P.token1, ME)]
    const fc = [BigInt(forecast.takes0), BigInt(forecast.takes1)]
    check('the forecast of what the band takes is within 2% of what the vault took, both tokens', [0, 1].every((i) => { const d = took[i] > fc[i] ? took[i] - fc[i] : fc[i] - took[i]; return d * 50n <= took[i] }), `forecast ${fc} took ${took}`)
    check('the vault took no more than the amounts, and something of both', took[0] > 0n && took[0] <= A0 && took[1] > 0n && took[1] <= A1, `took ${took}`)
    check('nothing is left of the allowances the deposit used up, or only what it gave back', [P.token0, P.token1].every((tk) => BigInt(cast('call', tk, 'allowance(address,address)(uint256)', ME, DIAMOND).split(' ')[0]) === 0n))
    check('the staking choice: off', cast('call', DIAMOND, 'stakingEnabled(uint256)(bool)', String(nextBefore)) === 'false')
    // add funds to that position: approvals, then the call; the band takes what it forecast
    const added = [0n, 0n]
    {
      const F0 = 10n ** 16n, F1 = 20n * 10n ** 6n
      const fb = { address: ME, positionId: String(nextBefore), amount0: F0.toString(), amount1: F1.toString() }
      const ask = async () => { await addFundsAnswer(fb, { readAndSimulate: read }); fresh(); return addFundsAnswer(fb, { readAndSimulate: read }) }
      let f = await ask()
      check('add funds: two exact approvals and the call; the simulation waits', f.status === 200 && f.body.transactions.length === 3 && f.body.simulation.status === 'unread', JSON.stringify(f.body).slice(0, 300))
      if (f.status !== 200) throw new Error('the add-funds build was refused: ' + f.body.error)
      responseShape(f.body.transactions, ME, P.poolId)
      for (const t of f.body.transactions.slice(0, 2)) check(`an approval of exactly ${shapeOf(t).amount} succeeded`, send2(ME, t).status === '0x1')
      f = await ask()
      check('asked again: the call alone, and its simulation says ok', f.status === 200 && f.body.transactions.length === 1 && f.body.simulation.status === 'ok', JSON.stringify(f.body.simulation ?? f.body.error))
      if (f.status !== 200) throw new Error('the add-funds build was refused: ' + f.body.error)
      const liq = () => posOf(nextBefore).ranges[0]
      const b0 = [bal(P.token0, ME), bal(P.token1, ME)], r0 = liq()
      const rc = send2(ME, f.body.transactions[0])
      check('the added funds went in, within the gas estimate', rc.status === '0x1' && BigInt(rc.gasUsed) <= BigInt(f.body.gas.estimate), `${BigInt(rc.gasUsed)} of ${f.body.gas.estimate}`)
      const took2 = [b0[0] - bal(P.token0, ME), b0[1] - bal(P.token1, ME)], fc2 = [BigInt(f.body.summary.takes0), BigInt(f.body.summary.takes1)]
      added[0] = took2[0]; added[1] = took2[1]
      check('the vault took no more than the amounts', took2[0] <= F0 && took2[1] <= F1 && took2[0] + took2[1] > 0n, `took ${took2}`)
      check('the forecast of what the band takes is within 2% of what the vault took', [0, 1].every((i) => { const d = took2[i] > fc2[i] ? took2[i] - fc2[i] : fc2[i] - took2[i]; return d * 50n <= took2[i] + 50n }), `forecast ${fc2} took ${took2}`)
      check('the position is still the caller\'s, on the same band', posOf(nextBefore).owner === ME && liq().tickLower === r0.tickLower && liq().tickUpper === r0.tickUpper && f.body.summary.band.tickLower === r0.tickLower)
      check('nothing is left of the allowances', [P.token0, P.token1].every((tk) => BigInt(cast('call', tk, 'allowance(address,address)(uint256)', ME, DIAMOND).split(' ')[0]) === 0n))
      const str = await addFundsAnswer({ ...fb, address: '0x000000000000000000000000000000000000dEaD' }, { readAndSimulate: read })
      check('a stranger adding to it: refused, no transaction', str.status === 422 && str.body.transactions === undefined && /another address/.test(str.body.error), str.body.error)
    }
    // one token: a range order, auto-rebalance off whatever was asked
    a = await build({ ...body, amount0: '0', amount1: A1.toString() })
    check('one token: one approval and the deposit', a.status === 200 && a.body.transactions.length === 2 && shapeOf(a.body.transactions[1]).call === 'depositOne' && a.body.summary.autoRebalance === false, JSON.stringify(a.body).slice(0, 300))
    send2(ME, a.body.transactions[0])
    a = await build({ ...body, amount0: '0', amount1: A1.toString() })
    check('one token, asked again: simulation ok', a.status === 200 && a.body.transactions.length === 1 && a.body.simulation.status === 'ok', JSON.stringify(a.body.simulation))
    if (a.status !== 200) throw new Error('the one-token deposit build was refused: ' + a.body.error)
    check('the one-token deposit succeeded', send2(ME, a.body.transactions[0]).status === '0x1')
    const pos2 = posOf(nextBefore + 1)
    check('its position: the caller\'s, auto-rebalance off', pos2.owner === ME && pos2.autoRebalance === false)
    // the guards on real state
    a = await build({ ...body, amount0: (10n ** 30n).toString() })
    check('more than the wallet holds: refused, no transaction', a.status === 422 && a.body.transactions === undefined && /short/.test(a.body.error), a.body.error)
    a = await build({ ...body, amount0: '1000', amount1: '1000' })
    check('under 25 dollars: refused', a.status === 422 && /25 dollars/.test(a.body.error), a.body.error)
    // the settings of the first position: all four written, read back from the vault; the same again is refused
    {
      const rd = { readAndSimulate: read }, id = String(nextBefore), want = { widthBps: 1500, delaySeconds: 600, autoRebalance: true, autoCompound: true }
      const ask = async (b) => { await updateParametersAnswer(b, rd); fresh(); return updateParametersAnswer(b, rd) }
      fresh(); let u = await ask({ address: ME, positionId: id, ...want })
      check('update parameters: one transaction, simulation ok, before and after', u.status === 200 && responseShape(u.body.transactions, ME)[0].call === 'updateParams' && u.body.simulation.status === 'ok'
        && u.body.summary.before.widthBps === 1000 && u.body.summary.before.delaySeconds === 900 && u.body.summary.after.widthBps === 1500, JSON.stringify(u.body).slice(0, 300))
      const rc = send2(ME, u.body.transactions[0]), p = posOf(nextBefore)
      check('the vault holds the four settings asked, within the gas estimate', rc.status === '0x1' && BigInt(rc.gasUsed) <= BigInt(u.body.gas.estimate) && p.widthBps === 1500 && p.delaySeconds === 600 && p.autoRebalance === true && p.autoCompound === true, `${p.widthBps} ${p.delaySeconds} ${p.autoRebalance} ${p.autoCompound}`)
      check('its band did not move', p.ranges[0].tickLower === pos.ranges[0].tickLower && p.ranges[0].tickUpper === pos.ranges[0].tickUpper)
      fresh(); u = await ask({ address: ME, positionId: id, ...want })
      check('the same settings again: refused, nothing to send', u.status === 422 && u.body.transactions === undefined && /already/.test(u.body.error), u.body.error)
      fresh(); u = await ask({ address: '0x000000000000000000000000000000000000dEaD', positionId: id, ...want, widthBps: 900 })
      check('a stranger\'s change of settings: refused', u.status === 422 && u.body.error === 'the position belongs to another address', u.body.error)
      if (!P.rewardAdapter) { fresh(); u = await stakingAnswer({ address: ME, positionId: id, stake: true }, rd); check('staking in a pool without a gauge: refused', u.status === 422 && /no gauge/.test(u.body.error), u.body.error) }
    }
    // staking: a deposit with staking on into the gauged WETH / USDG pool, then out of the gauge and in again
    let gauged = null
    {
      const rd = { readAndSimulate: read }
      const GP = POOLS.find((p) => p.rewardAdapter && sym(p.token0) === 'WETH' && sym(p.token1) === 'USDG')
      const gbody = { address: ME, poolId: GP.poolId, amount0: (15n * 10n ** 15n).toString(), amount1: (60n * 10n ** 6n).toString(), widthBps: 1000, delaySeconds: 900, autoRebalance: true, autoCompound: false, stake: true }
      let d = await build(gbody)
      if (d.status === 200 && d.body.transactions.length > 1) { for (const t of d.body.transactions.slice(0, -1)) send2(ME, t); d = await build(gbody) }
      for (let i = 0; i < 12 && d.status === 422 && d.body.simulation?.error === 'TWAPSpotDivergence()'; i++) { console.log('      the gauged pool\'s price is away from its average: waiting 30 s'); await new Promise((r) => setTimeout(r, 30_000)); d = await build(gbody) }
      for (let i = 0; i < 2 && d.status === 200 && d.body.simulation.status === 'unread' && d.body.transactions.length === 1; i++) d = await build(gbody)
      if (d.status !== 200 || d.body.transactions.length !== 1) throw new Error('the deposit into the gauged pool was not built: ' + (d.body.error ?? 'approvals again'))
      const gid = Number(cast('call', DIAMOND, 'nextPositionId()(uint256)'))
      check(`a deposit with staking on into the gauged pool ${GP.pool} succeeded`, send2(ME, d.body.transactions[0]).status === '0x1' && posOf(gid).owner === ME)
      const tid = posOf(gid).ranges[0].tokenId.toString()
      const inGauge = () => cast('call', GP.rewardAdapter, 'isStaked(uint256)(bool)', tid) === 'true'
      const chosen = () => cast('call', DIAMOND, 'stakingEnabled(uint256)(bool)', String(gid)) === 'true'
      const ask = async (stake, who = ME) => { const b = { address: who, positionId: String(gid), stake }; await stakingAnswer(b, rd); fresh(); return stakingAnswer(b, rd) }
      let k
      if (!inGauge()) {
        // the deposit's own stake did not take on the fork: the build offers it again
        fresh(); k = await ask(true)
        check('set on but not in the gauge: staking on is built, simulation ok', k.status === 200 && k.body.simulation.status === 'ok' && k.body.summary.inGaugeBefore === false, JSON.stringify(k.body).slice(0, 300))
        send2(ME, k.body.transactions[0])
      }
      // still the block that put it in: the gauge owes nothing yet, and an estimate made now counts no rewards
      const owed = () => cast('call', GP.rewardAdapter, 'pendingRewards(uint256)(uint256)', tid).split(' ')[0], owedFirst = owed()
      const offData = execFileSync('cast', ['calldata', 'setStaking(uint256,bool)', String(gid), 'false'], { encoding: 'utf8' }).trim()
      const bareGas = BigInt(JSON.parse(rpc('eth_estimateGas', JSON.stringify({ from: ME, to: DIAMOND, data: offData }), 'latest')))
      check('the position is in the gauge, and set to be', inGauge() && chosen())
      fresh(); k = await ask(true)
      check('staking on when it is staked already: refused', k.status === 422 && /already/.test(k.body.error), k.body.error)
      fresh(); k = await ask(false, '0x000000000000000000000000000000000000dEaD')
      check('a stranger\'s staking off: refused', k.status === 422 && k.body.error === 'the position belongs to another address', k.body.error)
      fresh(); k = await ask(false)
      check('staking off: one transaction, simulation ok', k.status === 200 && responseShape(k.body.transactions, ME)[0].call === 'setStaking' && k.body.simulation.status === 'ok' && k.body.summary.inGaugeBefore === true, JSON.stringify(k.body).slice(0, 300))
      // the worst case on purpose: 1.5 times the estimate that counted no rewards, once the gauge owes some.
      // Real seconds, not a jump: the sections after this one need the fork's clock to stay the machine's
      await new Promise((r) => setTimeout(r, 20_000)); fresh()
      const offGas = bareGas * 3n / 2n, owedNow = owed()
      let rc = JSON.parse(cast('send', k.body.transactions[0].to, k.body.transactions[0].data, '--gas-limit', offGas.toString(), '--from', ME, '--unlocked', '--json'))
      check('it left the gauge and the choice is off, with 1.5 times an estimate that counted no rewards', owedFirst === '0' && owedNow !== '0' && bareGas < BigInt(k.body.gas.estimate) && k.body.transactions[0].data === offData && rc.status === '0x1' && !inGauge() && !chosen(), `status ${rc.status}, in gauge ${inGauge()}, chosen ${chosen()}; ${BigInt(rc.gasUsed)} of ${k.body.gas.estimate}, without rewards ${bareGas}, sent ${offGas}`)
      fresh(); k = await ask(false)
      check('staking off again: refused, nothing to send', k.status === 422 && /already/.test(k.body.error), k.body.error)
      fresh(); k = await ask(true)
      check('staking on: one transaction, simulation ok', k.status === 200 && shapeOf(k.body.transactions[0]).stake === true && k.body.simulation.status === 'ok', JSON.stringify(k.body).slice(0, 300))
      rc = send2(ME, k.body.transactions[0])
      check('it is in the gauge again and the choice is on, within the gas estimate', rc.status === '0x1' && BigInt(rc.gasUsed) <= BigInt(k.body.gas.estimate) && inGauge() && chosen(), `${BigInt(rc.gasUsed)} of ${k.body.gas.estimate}`)
      gauged = { gid, tid, GP }
    }
    // harvest: nothing to collect on a position nobody has traded through; then a swap through its pool on the
    // vault's own Uniswap router, and the fees it left are collected
    {
      const rd = { readAndSimulate: read }, id = String(nextBefore), DEAD = '0x000000000000000000000000000000000000dEaD'
      const ask = async (f, b) => { await f(b, rd); fresh(); return f(b, rd) }
      fresh(); let h = await ask(harvestAnswer, { address: ME, positionId: id })
      check('harvest with no fees earned: refused by the vault\'s own name', h.status === 422 && h.body.simulation?.error === 'NoFeesToHarvest()' && h.body.transactions === undefined, h.body.error)
      const router = cast('call', DIAMOND, 'zapRoute(address)(address,uint8)', P.positionAdapter).split('\n')[0].trim(), poolFee = cast('call', P.pool, 'fee()(uint24)').split(' ')[0]
      const swapIn = 2n * 10n ** 16n
      execFileSync('cast', ['send', P.token0, 'approve(address,uint256)', router, swapIn.toString(), '--from', ME, '--unlocked', '--rpc-url', L], { stdio: 'ignore' })
      execFileSync('cast', ['send', router, 'exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))', `(${P.token0},${P.token1},${poolFee},${ME},${swapIn},0,0)`, '--from', ME, '--unlocked', '--rpc-url', L], { stdio: 'ignore' })
      fresh(); h = await ask(harvestAnswer, { address: ME, positionId: id })
      check('after a swap through the pool: harvest is one transaction, simulation ok', h.status === 200 && responseShape(h.body.transactions, ME)[0].call === 'harvest' && h.body.simulation.status === 'ok' && h.body.summary.inGauge !== true, JSON.stringify(h.body).slice(0, 300))
      if (h.status !== 200) throw new Error('the harvest build was refused: ' + h.body.error)
      const b0 = [bal(P.token0, ME), bal(P.token1, ME)], before = posOf(nextBefore)
      const rc = send2(ME, h.body.transactions[0])
      const got = [bal(P.token0, ME) - b0[0], bal(P.token1, ME) - b0[1]], after = posOf(nextBefore)
      check('the harvest paid the swap\'s fee token to the caller and nothing was taken, within the gas estimate', rc.status === '0x1' && BigInt(rc.gasUsed) <= BigInt(h.body.gas.estimate) && got[0] > 0n && got[1] >= 0n, `paid ${got}; ${BigInt(rc.gasUsed)} of ${h.body.gas.estimate}`)
      check('the band is where it was', after.ranges[0].tickLower === before.ranges[0].tickLower && after.ranges[0].tickUpper === before.ranges[0].tickUpper && after.ranges[0].tokenId === before.ranges[0].tokenId)
      fresh(); h = await ask(harvestAnswer, { address: ME, positionId: id })
      check('harvest again: refused, nothing left to collect', h.status === 422 && h.body.simulation?.error === 'NoFeesToHarvest()', h.body.error)
      fresh(); h = await ask(harvestAnswer, { address: DEAD, positionId: id })
      check('a stranger\'s harvest: refused', h.status === 422 && h.body.error === 'the position belongs to another address', h.body.error)
      fresh(); h = await ask(claimAnswer, { address: ME, positionId: id })
      check('a claim for a position that is in no gauge: refused by the vault\'s own name', h.status === 422 && h.body.transactions === undefined && /NoRewardAdapter|NotStaked|not in a gauge/.test(h.body.error), h.body.error)
      // the staked position: its fees are the gauge's, and its rewards are claimed
      const g = String(gauged.gid)
      fresh(); h = await ask(harvestAnswer, { address: ME, positionId: g })
      check('harvest for the position in its gauge: refused, pointed to the claim', h.status === 422 && /claim/.test(h.body.error) && h.body.transactions === undefined, h.body.error)
      fresh(); h = await ask(claimAnswer, { address: DEAD, positionId: g })
      check('a stranger\'s claim: refused', h.status === 422 && h.body.error === 'the position belongs to another address', h.body.error)
      const pending = () => BigInt(cast('call', gauged.GP.rewardAdapter, 'pendingRewards(uint256)(uint256)', gauged.tid).split(' ')[0])
      for (let i = 0; i < 6 && pending() === 0n; i++) { await new Promise((r) => setTimeout(r, 5000)); fresh() }
      fresh(); h = await ask(claimAnswer, { address: ME, positionId: g })
      if (pending() === 0n) {
        // a run that did not send a paying claim is not a pass (Checker, 2026-12-13)
        check('NOT RUN: the gauge reports nothing earned for the fork\'s staked position after 30 s, so a claim that pays was not sent', false)
        check('claim with nothing earned: refused, nothing to send', h.status === 422 && /nothing to claim/.test(h.body.error), h.body.error)
      } else {
        check('claim for the staked position: one transaction, simulation ok, the gauge\'s figure as forecast', h.status === 200 && responseShape(h.body.transactions, ME)[0].call === 'claim' && h.body.simulation.status === 'ok' && BigInt(h.body.summary.pendingRewards) > 0n, JSON.stringify(h.body).slice(0, 300))
        if (h.status !== 200) throw new Error('the claim build was refused: ' + h.body.error)
        const rt = cast('call', gauged.GP.rewardAdapter, 'rewardToken()(address)')
        check('the reward token named is the gauge\'s', h.body.summary.rewardToken === rt.toLowerCase())
        const r0 = bal(rt, ME), rc2 = send2(ME, h.body.transactions[0]), paid = bal(rt, ME) - r0
        check('the claim paid at least the forecast in the reward token, within the gas estimate', rc2.status === '0x1' && BigInt(rc2.gasUsed) <= BigInt(h.body.gas.estimate) && paid >= BigInt(h.body.summary.pendingRewards), `forecast ${h.body.summary.pendingRewards} paid ${paid}; ${BigInt(rc2.gasUsed)} of ${h.body.gas.estimate}`)
        check('the position is still in its gauge', cast('call', gauged.GP.rewardAdapter, 'isStaked(uint256)(bool)', gauged.tid) === 'true')
      }
    }
    // and out again through the withdraw build, a minute later
    fresh()
    const early = await withdrawAnswer({ address: ME, positionId: String(nextBefore + 1) }, { readAndSimulate: read })
    check('a withdrawal in the first minute: built, and the simulation names the vault\'s refusal', early.status === 200 && early.body.simulation.status === 'reverted' && early.body.simulation.error === 'MinimumHoldTimeNotMet()', JSON.stringify(early.body.simulation))
    // the fork's clock is the wall clock (the reader refuses a head from the future), so the minute is waited out
    await new Promise((r) => setTimeout(r, 62_000)); fresh()
    await withdrawAnswer({ address: ME, positionId: String(nextBefore) }, { readAndSimulate: read }); fresh()
    const w = await withdrawAnswer({ address: ME, positionId: String(nextBefore) }, { readAndSimulate: read })
    check('the withdraw build for the new position: simulation ok', w.status === 200 && w.body.simulation.status === 'ok', JSON.stringify(w.body.simulation))
    const b4 = [bal(P.token0, ME), bal(P.token1, ME)]
    check('the withdrawal succeeded', send2(ME, w.body.transactions[0]).status === '0x1')
    const back = [bal(P.token0, ME) - b4[0], bal(P.token1, ME) - b4[1]]
    check('it paid the forecast', back[0] >= BigInt(w.body.summary.payout0) - 10n && back[1] >= BigInt(w.body.summary.payout1) - 10n, `forecast ${w.body.summary.payout0}, ${w.body.summary.payout1}; paid ${back}`)
    check('both fees were charged: less came back than went in, the added funds counted', back[0] < took[0] + added[0] || back[1] < took[1] + added[1], `back ${back}, in ${[took[0] + added[0], took[1] + added[1]]}`)
    // the gas tank: a top-up of 0.002 ETH, then everything out
    {
      const rd = { readAndSimulate: read }, T = 2n * 10n ** 15n, t0 = tank()
      fresh(); let g = await tankTopUpAnswer({ address: ME, amountWei: T.toString() }, rd)
      check('tank top-up: one transaction into the caller\'s own tank, simulation ok', g.status === 200 && responseShape(g.body.transactions, ME)[0].call === 'topUp' && g.body.simulation.status === 'ok', JSON.stringify(g.body).slice(0, 300))
      check('the top-up succeeded and the tank grew by exactly it', send2(ME, g.body.transactions[0]).status === '0x1' && tank() === t0 + T && g.body.summary.tankAfterWei === (t0 + T).toString())
      fresh(); g = await tankWithdrawAnswer({ address: ME, amountWei: (t0 + T + 1n).toString() }, rd)
      check('more than the tank holds: refused, no transaction', g.status === 422 && g.body.transactions === undefined, g.body.error)
      fresh(); g = await tankWithdrawAnswer({ address: ME, amountWei: (t0 + T).toString() }, rd)
      check('the whole tank: one transaction, simulation ok, and the answer says what it costs', g.status === 200 && responseShape(g.body.transactions, ME)[0].call === 'tankWithdraw' && g.body.simulation.status === 'ok' && g.body.summary.notes.length === 2, JSON.stringify(g.body).slice(0, 300))
      const e0 = BigInt(cast('balance', ME))
      const rc = send2(ME, g.body.transactions[0])
      const paid = BigInt(cast('balance', ME)) - e0
      check('the withdrawal succeeded: the tank is empty and the ETH came to the caller', rc.status === '0x1' && tank() === 0n && paid > t0 + T - 10n ** 15n && paid <= t0 + T, `paid ${paid} of ${t0 + T}`)
    }
  }
  // --- an order in a gauge: placed staked in the gauged WETH / USDG pool, taken out, put back, and its rewards
  // claimed once the pool's price is inside it
  {
    const sym = (a) => TOKENS[a].symbol, WHO = '0x00000000000000000000000000000000000a6f60', rd = { readAndSimulate: read }
    const GP = POOLS.find((p) => p.rewardAdapter && sym(p.token0) === 'WETH' && sym(p.token1) === 'USDG'), { base, quote } = roles(GP)
    const ask = async (f, b) => { let a = await f(b, rd); for (let i = 0; i < 4; i++) { fresh(); a = await f(b, rd); if (!/chain could not be read/.test(a.body.error ?? '')) break } return a }
    for (const x of [WHO, GP.pool]) { rpc('anvil_impersonateAccount', x); rpc('anvil_setBalance', x, '0x8AC7230489E80000') }
    const A = 60n * 10n ** 6n, push = 5000n * 10n ** 18n     // WETH to sell: wrapped from ETH the fork hands out, so the pool's depth does not limit it
    execFileSync('cast', ['send', quote, 'transfer(address,uint256)', WHO, A.toString(), '--from', GP.pool, '--unlocked', '--rpc-url', L], { stdio: 'ignore' })
    rpc('anvil_setBalance', WHO, '0x' + (push + 10n ** 19n).toString(16))
    execFileSync('cast', ['send', base, 'deposit()', '--value', push.toString(), '--from', WHO, '--unlocked', '--rpc-url', L], { stdio: 'ignore' })
    let a
    for (let i = 0; i < 20; i++) {
      a = await ask(limitOrderAnswer, { address: WHO, poolId: GP.poolId, side: 'buy', amount: A.toString(), widthBps: '200', closeOnFill: false, expirySeconds: '0', stake: true })
      if (a.body.transactions?.length && (a.status === 422 || a.body.transactions.length > 1)) { for (const t of a.status === 422 ? a.body.transactions : a.body.transactions.slice(0, -1)) send2(WHO, t); continue }
      if (a.status === 200 || !/too far from its recent average/.test(a.body.error)) break
      console.log('      the gauged pool\'s price is away from its average: waiting 30 s'); await new Promise((x) => setTimeout(x, 30_000))
    }
    if (a.status !== 200) throw new Error('the staked order was refused: ' + a.body.error)
    const id = String(cast('call', DIAMOND, 'nextPositionId()(uint256)')).split(' ')[0], o = a.body.summary.order
    const rc = send2(WHO, a.body.transactions[0]), tid = String(decodePosition(cast('call', DIAMOND, 'getPosition(uint256)', id)).ranges[0].tokenId), inGauge = () => cast('call', GP.rewardAdapter, 'isStaked(uint256)(bool)', tid) === 'true'
    check('an order placed with staking on is in the gauge, and the answer warned that nothing settles it', rc.status === '0x1' && inGauge() && a.body.checks.find((c) => c.check === 'settlement').result === 'warning')
    let k = await ask(stakingAnswer, { address: WHO, positionId: id, stake: false })
    check('staking off takes an order out of the gauge', k.status === 200 && k.body.simulation.status === 'ok' && send2(WHO, k.body.transactions[0]).status === '0x1' && !inGauge(), k.body.error)
    k = await ask(stakingAnswer, { address: WHO, positionId: id, stake: true })
    check('staking on puts it back', k.status === 200 && k.body.simulation.status === 'ok' && send2(WHO, k.body.transactions[0]).status === '0x1' && inGauge(), k.body.error)
    k = await ask(updateParametersAnswer, { address: WHO, positionId: id, widthBps: '500', delaySeconds: '900', autoRebalance: false, autoCompound: false })
    check('its settings: refused, with the way out', k.status === 422 && /withdraw it and place a new one/.test(k.body.error) && k.body.transactions === undefined, k.body.error)
    // the price into the middle of the order, through the venue's own router
    const router = cast('call', DIAMOND, 'zapRoute(address)(address,uint8)', GP.positionAdapter).split('\n')[0].trim(), mid = Math.round((o.tickLower + o.tickUpper) / 2)
    execFileSync('cast', ['send', base, 'approve(address,uint256)', router, push.toString(), '--from', WHO, '--unlocked', '--rpc-url', L], { stdio: 'ignore' })
    execFileSync('cast', ['send', router, 'exactInputSingle((address,address,int24,address,uint256,uint256,uint256,uint160))', `(${base},${quote},${GP.tickSpacing},${WHO},9999999999,${push},0,${sqrtRatioAtTick(mid)})`, '--gas-limit', '8000000', '--from', WHO, '--unlocked', '--rpc-url', L], { stdio: 'ignore' })
    const spot = Number(cast('call', GP.pool, 'slot0()(uint160,int24)').split('\n')[1].split(' ')[0]), pending = () => BigInt(cast('call', GP.rewardAdapter, 'pendingRewards(uint256)(uint256)', tid).split(' ')[0])
    check('the pool\'s price is inside the order', spot > o.tickLower && spot < o.tickUpper, `${spot} in ${o.tickLower}..${o.tickUpper}`)
    for (let i = 0; i < 12 && pending() === 0n; i++) { await new Promise((r) => setTimeout(r, 5000)); fresh() }
    const c = await ask(claimAnswer, { address: WHO, positionId: id }), rt = cast('call', GP.rewardAdapter, 'rewardToken()(address)'), r0 = bal(rt, WHO)
    check('the order\'s rewards: one claim, simulation ok, paid at least the forecast, and it stays in the gauge', c.status === 200 && c.body.simulation.status === 'ok' && send2(WHO, c.body.transactions[0]).status === '0x1' && bal(rt, WHO) - r0 >= BigInt(c.body.summary.pendingRewards) && bal(rt, WHO) > r0 && inGauge(), c.body.error ?? `forecast ${c.body.summary.pendingRewards}`)
  }
  // --- stops: a pool whose quote is token1 and one whose quote is token0. Each position is opened and given its
  // stop through the builders, the pool's price is pushed past it, and the keeper's own wallet fires it through
  // the gas bank: the balances say which token was sold. The fork's clock is moved last: the reader refuses a
  // head from the future, so every build comes before it.
  {
    const sym = (a) => TOKENS[a].symbol, KEEPER = cast('call', GAS_BANK, 'bot()(address)'), DEAD = '0x000000000000000000000000000000000000dEaD'
    const deepest = (a, b) => POOLS.filter((p) => p.venue === 'uni' && sym(p.token0) === a && sym(p.token1) === b).map((p) => ({ p, liq: BigInt(cast('call', p.pool, 'liquidity()(uint128)').split(' ')[0]) })).sort((x, y) => (x.liq < y.liq ? 1 : -1))[0].p
    const noFile = async () => ({ status: 'unread', reason: 'fork' })
    const rd = { readAndSimulate: read, readFile: noFile }
    // the fork fetches state it has not seen yet from its source, slower than the reader waits: asked again while
    // the answer is that the chain could not be read, three times at most
    const twice = async (f, b) => { let a = await f(b, rd); for (let i = 0; i < 4; i++) { fresh(); a = await f(b, rd); if (!/chain could not be read/.test(a.body.error ?? '')) break } return a }
    const ready = [], orders = []
    for (const [k, P] of [deepest('WETH', 'USDG'), deepest('WETH', 'PONS')].entries()) {
      const ME = '0x00000000000000000000000000000000000a6e' + (50 + k), { base, quote } = roles(P), inv = quoteIs0(P)
      console.log(`stop in ${sym(P.token0)} / ${sym(P.token1)} ${P.pool}: the quote is token${inv ? 0 : 1}`)
      check('this pool is the orientation it stands for', inv === (k === 1))
      for (const a of [ME, P.pool]) { rpc('anvil_impersonateAccount', a); rpc('anvil_setBalance', a, '0x8AC7230489E80000') }
      // --- limit orders (docs/design_agent_expert.md, section 5), in the same pool from another wallet: a sell with a
      // stop, a buy settled when filled, and a sell with an hour's expiry. The push below fills the buy and passes the
      // sell's stop; the clock, moved last, lets the keeper settle all three.
      {
        const WHO = '0x00000000000000000000000000000000000a6f' + (50 + k), tickNow = () => Number(cast('call', P.pool, 'slot0()(uint160,int24)').split('\n')[1].split(' ')[0])
        rpc('anvil_impersonateAccount', WHO); rpc('anvil_setBalance', WHO, '0x8AC7230489E80000')
        const sq0 = BigInt(cast('call', P.pool, 'slot0()(uint160)').split(' ')[0].split('\n')[0]), W0 = 3n * 10n ** 16n, worth = (W0 * sq0 * sq0) >> 192n, size = { [P.token0]: W0, [P.token1]: worth }
        for (const t of [P.token0, P.token1]) execFileSync('cast', ['send', t, 'transfer(address,uint256)', WHO, (size[t] * 3n).toString(), '--from', P.pool, '--unlocked', '--rpc-url', L], { stdio: 'ignore' })
        for (const [what, o] of [['a sell with its stop', { side: 'sell', closeOnFill: true, expirySeconds: '0', stopTick: inv ? tickNow() + 200 : tickNow() - 200, stopSlippageBps: '500' }], ['a buy settled when filled', { side: 'buy', closeOnFill: true, expirySeconds: '0' }], ['a sell that expires', { side: 'sell', closeOnFill: false, expirySeconds: '3600' }]]) {
          const held = o.side === 'sell' ? base : quote, body = { address: WHO, poolId: P.poolId, amount: size[held].toString(), widthBps: '120', stake: false, ...o }
          let a
          for (let i = 0; i < 20; i++) {
            fresh(); a = await twice(limitOrderAnswer, body)
            if (a.body.transactions?.length && (a.status === 422 || a.body.transactions.length > 1)) { for (const t of a.status === 422 ? a.body.transactions : a.body.transactions.slice(0, -1)) send2(WHO, t); continue }
            if (a.status === 200 || !/too far from its recent average/.test(a.body.error)) break
            console.log('      the price is away from its average: waiting 30 s'); await new Promise((x) => setTimeout(x, 30_000))
          }
          if (a.status !== 200) throw new Error(`${what} was refused: ` + a.body.error)
          const id = Number(cast('call', DIAMOND, 'nextPositionId()(uint256)')), sum = a.body.summary, b0 = bal(held, WHO), other = held === base ? quote : base, o0 = bal(other, WHO)
          check(`${what}: one transaction, simulation ok`, responseShape(a.body.transactions, WHO)[0].call === 'limitOrder' && a.body.simulation.status === 'ok', JSON.stringify(a.body.simulation))
          const rc = send2(WHO, a.body.transactions[0]), pos = decodePosition(cast('call', DIAMOND, 'getPosition(uint256)', String(id))), g = pos.ranges[0], st = decodeStop(cast('call', DIAMOND, 'getStop(uint256)', String(id)))
          check('the vault holds that order: its owner, its range to the tick, its settlement', rc.status === '0x1' && BigInt(rc.gasUsed) <= BigInt(a.body.gas.estimate) && pos.owner === WHO && pos.strategy === 'limit' && pos.ranges.length === 1 && g.tickLower === sum.order.tickLower && g.tickUpper === sum.order.tickUpper && pos.closeOnFill === o.closeOnFill && (o.expirySeconds === '0' ? pos.expiry === 0 : pos.expiry === sum.expiry) && !pos.autoRebalance && pos.sellSide === (held === P.token0), JSON.stringify({ g: [g.tickLower, g.tickUpper], f: sum.order }))
          const paid = b0 - bal(held, WHO)
          check('it took the offered token alone, no more than offered', paid <= size[held] && paid > size[held] * 999n / 1000n && bal(other, WHO) === o0, `${paid} of ${size[held]}`)
          check('the stop as asked, or none', o.stopTick === undefined ? st === null : st.tick === o.stopTick && st.slippageBps === 500 && st.sellToken0 === (base === P.token0), JSON.stringify(st))
          orders.push({ what, id, WHO, P, held, other, sum, code: o.stopTick === undefined ? '4' : '5', late: o.expirySeconds !== '0' })
        }
        fresh(); const wrong = await twice(limitOrderAnswer, { address: WHO, poolId: P.poolId, side: 'sell', amount: size[base].toString(), widthBps: '120', stake: false, closeOnFill: true, expirySeconds: '0', stopTick: inv ? tickNow() - 900 : tickNow() + 900, stopSlippageBps: '300' })
        check('a stop on the wrong side of an order: refused, nothing to send', wrong.status === 422 && /below the order/.test(wrong.body.error) && wrong.body.transactions === undefined, wrong.body.error)
      }
      // about 0.03 WETH's worth of each token, by the pool's own price
      const sq = BigInt(cast('call', P.pool, 'slot0()(uint160)').split(' ')[0].split('\n')[0]), A0 = 3n * 10n ** 16n, A1 = (A0 * sq * sq) >> 192n
      const push = bal(base, P.pool) * 6n / 10n
      for (const [t, v] of [[P.token0, A0], [P.token1, A1], [base, push]]) execFileSync('cast', ['send', t, 'transfer(address,uint256)', ME, v.toString(), '--from', P.pool, '--unlocked', '--rpc-url', L], { stdio: 'ignore' })
      const body = { address: ME, poolId: P.poolId, amount0: A0.toString(), amount1: A1.toString(), widthBps: Math.max(400, 4 * P.tickSpacing), delaySeconds: 900, autoRebalance: true, autoCompound: false, stake: false }
      fresh(); let d
      for (let i = 0; i < 20; i++) {
        d = await twice(depositAnswer, body)
        if (d.body.transactions?.length && (d.status === 422 || d.body.transactions.length > 1)) { for (const t of d.status === 422 ? d.body.transactions : d.body.transactions.slice(0, -1)) send2(ME, t); continue }
        if (d.status === 200) break
        if (d.body.simulation?.error !== 'TWAPSpotDivergence()') break
        console.log('      the price is away from its average: waiting 30 s'); await new Promise((r) => setTimeout(r, 30_000))
      }
      if (d.status !== 200) throw new Error('the deposit for the stop was refused: ' + d.body.error)
      const id = Number(cast('call', DIAMOND, 'nextPositionId()(uint256)'))
      check('the position is open', send2(ME, d.body.transactions[0]).status === '0x1' && decodePosition(cast('call', DIAMOND, 'getPosition(uint256)', String(id))).owner === ME)
      const r = decodePosition(cast('call', DIAMOND, 'getPosition(uint256)', String(id))).ranges[0], below = (t) => (inv ? r.tickUpper + t : r.tickLower - t), above = (t) => (inv ? r.tickLower - t : r.tickUpper + t)
      const stopOf = () => decodeStop(cast('call', DIAMOND, 'getStop(uint256)', String(id)))
      const set = (o) => twice(stopSetAnswer, { address: ME, positionId: String(id), stopTick: below(150), slippageBps: 300, ...o })
      // the vault itself takes a stop on the wrong side; the builder must not
      const raw = execFileSync('cast', ['calldata', '--', 'setStop(uint256,int24,uint16)', String(id), String(above(150)), '300'], { encoding: 'utf8' }).trim()
      let vaultTakes = true; try { cast('call', DIAMOND, raw, '--from', ME) } catch { vaultTakes = false }
      fresh(); let s = await set({ stopTick: above(150) })
      check('a stop on the wrong side: the vault would take it, the builder refuses it', vaultTakes && s.status === 422 && /below the position/.test(s.body.error) && s.body.transactions === undefined, `${vaultTakes} ${s.body.error}`)
      fresh(); s = await set({ stopTick: 0 })
      check('stopTick 0 on a band with no stop: refused', s.status === 422 && s.body.transactions === undefined, s.body.error)
      fresh(); s = await set({ address: DEAD })
      check('a stranger\'s stop: refused', s.status === 422 && /another address/.test(s.body.error), s.body.error)
      fresh(); s = await set({})
      if (s.status !== 200) throw new Error('the stop was refused: ' + s.body.error)
      check('the stop: one transaction, simulation ok, it sells the base token', responseShape(s.body.transactions, ME)[0].call === 'setStop' && s.body.simulation.status === 'ok' && s.body.summary.sells.address === base && s.body.summary.receives.address === quote, JSON.stringify(s.body).slice(0, 300))
      check('the depth was read', !/could not be read/.test(s.body.checks.find((c) => c.check === 'depth').detail), JSON.stringify(s.body.checks.find((c) => c.check === 'depth')))
      let rc = send2(ME, s.body.transactions[0])
      check('the vault holds that stop, selling the same token, within the gas estimate', rc.status === '0x1' && BigInt(rc.gasUsed) <= BigInt(s.body.gas.estimate) && stopOf().tick === below(150) && stopOf().slippageBps === 300 && (stopOf().sellToken0 ? P.token0 : P.token1) === base)
      fresh(); let c = await twice(stopClearAnswer, { address: ME, positionId: String(id) })
      check('taken off: one transaction, simulation ok, with what it was', c.status === 200 && c.body.simulation.status === 'ok' && c.body.summary.before.stopTick === below(150), JSON.stringify(c.body).slice(0, 300))
      check('the vault holds none', send2(ME, c.body.transactions[0]).status === '0x1' && stopOf() === null)
      fresh(); c = await twice(stopClearAnswer, { address: ME, positionId: String(id) })
      check('taken off again: refused', c.status === 422 && /no stop/.test(c.body.error), c.body.error)
      fresh(); s = await set({}); send2(ME, s.body.transactions[0])
      // push the price 60 ticks past the stop, selling the base token through the venue's router
      const router = cast('call', DIAMOND, 'zapRoute(address)(address,uint8)', P.positionAdapter).split('\n')[0].trim(), fee = cast('call', P.pool, 'fee()(uint24)').split(' ')[0]
      const spot = () => Number(cast('call', P.pool, 'slot0()(uint160,int24)').split('\n')[1].split(' ')[0])
      execFileSync('cast', ['send', base, 'approve(address,uint256)', router, push.toString(), '--from', ME, '--unlocked', '--rpc-url', L], { stdio: 'ignore' })
      execFileSync('cast', ['send', router, 'exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))', `(${base},${quote},${fee},${ME},${push},0,${sqrtRatioAtTick(below(210))})`, '--from', ME, '--unlocked', '--rpc-url', L], { stdio: 'ignore' })
      check('the price is past the stop', inv ? spot() >= below(150) : spot() <= below(150), `${spot()} against ${below(150)}`)
      {
        // the push went through the whole buy order: the swap fees it earned are collected, and it stays as it is
        const buy = orders.find((x) => x.P === P && x.sum.side === 'buy'), h = await twice(harvestAnswer, { address: buy.WHO, positionId: String(buy.id) }), b1 = [bal(P.token0, buy.WHO), bal(P.token1, buy.WHO)]
        const paid = () => [bal(P.token0, buy.WHO) - b1[0], bal(P.token1, buy.WHO) - b1[1]]
        check('the filled order\'s swap fees: one harvest, simulation ok, paid, and the order is still open', h.status === 200 && h.body.simulation.status === 'ok' && send2(buy.WHO, h.body.transactions[0]).status === '0x1' && paid().every((x) => x >= 0n) && paid().some((x) => x > 0n) && decodePosition(cast('call', DIAMOND, 'getPosition(uint256)', String(buy.id))).owner === buy.WHO, h.body.error ?? `paid ${paid()}`)
      }
      fresh(); s = await set({ slippageBps: 400 })
      check('the same tick with a wider allowance is built while the price is past it, and still sells the base token', s.status === 200 && s.body.simulation.status === 'ok' && s.body.summary.sells.address === base, JSON.stringify(s.body).slice(0, 300))
      if (s.status === 200) check('the vault holds the wider allowance', send2(ME, s.body.transactions[0]).status === '0x1' && stopOf().slippageBps === 400 && stopOf().tick === below(150))
      fresh(); const moved = await set({ stopTick: below(151) })
      check('a new tick the price is past: refused', moved.status === 422 && /at least 1%/.test(moved.body.error), moved.body.error)
      ready.push({ P, ME, id, base, quote, s })
    }
    // the average follows the price in five minutes: the clock is moved past it
    rpc('evm_increaseTime', '400'); rpc('evm_mine')
    rpc('anvil_impersonateAccount', KEEPER); rpc('anvil_setBalance', KEEPER, '0x8AC7230489E80000')
    for (const { P, ME, id, base, quote, s } of ready) {
      const b = bal(base, ME), q = bal(quote, ME)
      const rc = JSON.parse(execFileSync('cast', ['send', GAS_BANK, 'executeAndCharge(uint256,uint8)', String(id), '5', '--from', KEEPER, '--unlocked', '--json', '--rpc-url', L], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))
      const gotB = bal(base, ME) - b, gotQ = bal(quote, ME) - q, least = BigInt(s.body.summary.ifItSellsAt.receivesAtLeast)
      // the vault's own record of the sale: the token it sold, how much, what it got and what it could not sell (any
      // base token the owner received on top is swap fees the position had earned, paid in the same transaction)
      const topic = execFileSync('cast', ['keccak', 'PositionStopped(uint256,address,address,uint256,uint256,uint256,uint256)'], { encoding: 'utf8' }).trim()
      const ev = rc.logs.find((l) => l.topics[0] === topic), w = ev ? ev.data.slice(2).match(/.{64}/g).map((x) => BigInt('0x' + x)) : [], tokenIn = w.length ? '0x' + w[0].toString(16).padStart(40, '0') : null
      const all = BigInt(s.body.summary.ifItSellsAt.amountSold)
      check(`${sym(P.token0)} / ${sym(P.token1)}: the keeper fired it: the base token was sold whole, the amount the answer gave, and the owner was paid in ${sym(quote)}`, rc.status === '0x1' && tokenIn === base.toLowerCase() && w.length === 5 && w[1] - all <= 1n && all - w[1] <= 1n && w[3] === 0n && gotQ > 0n, `sold ${w[1]} of ${all}, left ${w[3]}; paid ${gotQ} ${sym(quote)} and ${gotB} ${sym(base)} of fees`)
      check('it paid at least the figure the answer gave', gotQ >= least, `paid ${gotQ}, least ${least}`)
      check('the position is closed', /^0x0{40}$/.test(decodePosition(cast('call', DIAMOND, 'getPosition(uint256)', String(id))).owner))
    }
    // the orders: the filled buy and the passed stop now, the expired one an hour later
    for (const late of [false, true]) {
      if (late) { rpc('evm_increaseTime', '3700'); rpc('evm_mine') }
      for (const { what, id, WHO, P, held, other, sum, code } of orders.filter((x) => x.late === late)) {
        const act = execFileSync('cast', ['calldata', 'executeAndCharge(uint256,uint8)', String(id), code], { encoding: 'utf8' }).trim(), est = Number(cast('estimate', GAS_BANK, act, '--from', KEEPER))
        // the live keeper sends 1.3 times its estimate (up_keeper/wallet.py); with exactly the estimate the close of the
        // WETH / PONS buy failed in two runs of 2026-12-15 and passed with the margin. TIGHT_GAS=1 shows it again.
        const tight = process.env.TIGHT_GAS ? est : Math.ceil(est * 1.3)
        const h = bal(held, WHO), t = bal(other, WHO), rc = JSON.parse(execFileSync('cast', ['send', GAS_BANK, act, '--gas-limit', String(tight), '--from', KEEPER, '--unlocked', '--json', '--rpc-url', L], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }))
        console.log(`      ${what}: status ${rc.status}, gas ${BigInt(rc.gasUsed)} of ${tight}, estimate ${est}`)
        const gotH = bal(held, WHO) - h, gotT = bal(other, WHO) - t, net = (v) => v - (v * BigInt(sum.exitFeeBps)) / 10_000n
        const closed = rc.status === '0x1' && /^0x0{40}$/.test(decodePosition(cast('call', DIAMOND, 'getPosition(uint256)', String(id))).owner), name = `${sym(P.token0)} / ${sym(P.token1)}, ${what}: the keeper closed it and paid the owner`
        // filled: everything became the other token, the forecast less the exit fee (swap fees earned come on top)
        if (code === '4' && !late) check(`${name} what the answer forecast`, closed && gotH < 10n ** 12n && gotT >= net(BigInt(sum.order.holdsWhenFilled)) * 999n / 1000n && gotT <= BigInt(sum.order.holdsWhenFilled) * 102n / 100n, `forecast ${sum.order.holdsWhenFilled}, paid ${gotT}, and ${gotH} of the other`)
        if (code === '4' && !late) {
          // what was paid, at the live price of the answer, against its own figure after both fees
          const dec = (t, v) => Number(v) / 10 ** TOKENS[t].decimals, pct = (100 * dec(other, gotT) * Number(sum.live.quotePerBase)) / dec(held, sum.amount)
          check(`${name}, as a percent of the price then: the figure the answer gave`, sum.side === 'buy' && Math.abs(pct - sum.order.filledPercentOfPrice) < 0.1, `paid ${pct.toFixed(2)}%, answer ${sum.order.filledPercentOfPrice}%`)
        } else if (code === '5') check(`${name} in the quote token`, closed && gotT > 0n, `sold for ${gotT}, and ${gotH} back`)
        else check(`${name} what it held`, closed && gotH >= net(BigInt(sum.order.holdsAtStart)) * 999n / 1000n, `held ${sum.order.holdsAtStart}, paid ${gotH} and ${gotT} of the other`)
      }
    }
  }
  // --- a curve of each number of shells and a bid-ask, in a pool whose quote is token1 (with a gauge) and one whose
  // quote is token0. Opened through the builder; every range and every mint is held to the answer's forecast. Last,
  // because the clock has been moved: the reader is given the fork's own time.
  {
    const sym = (a) => TOKENS[a].symbol, KEEPER = cast('call', GAS_BANK, 'bot()(address)')
    const headTs = () => Number(execFileSync('cast', ['block', 'latest', '-f', 'timestamp', '--rpc-url', L], { encoding: 'utf8' }).trim())
    let offMs = 0
    const tick2 = () => { rpc('evm_mine'); offMs = headTs() * 1000 - Date.now() }
    const rd = { readAndSimulate: (s, m) => readAndSimulate(s, m, { ...here, now: () => Date.now() + offMs }), readFile: async () => ({ status: 'unread', reason: 'fork' }) }
    const ask = async (f, b) => { let a; for (let i = 0; i < 8; i++) { tick2(); a = await f(b, rd); if (!/chain could not be read|gas could not be estimated/.test(a.body.error ?? '') && !(a.body.simulation?.status === 'unread' && !a.body.simulation.note)) break } return a }   // a simulation or an estimate on cold state can take longer than the reader waits
    const pos = (id) => decodePosition(cast('call', DIAMOND, 'getPosition(uint256)', String(id)))
    const INC = execFileSync('cast', ['keccak', 'IncreaseLiquidity(uint256,uint128,uint256,uint256)'], { encoding: 'utf8' }).trim()
    const near = (a, b) => { const d = a > b ? a - b : b - a; return d <= 2n + b / 1_000_000n }
    const G1 = POOLS.find((p) => p.rewardAdapter && sym(p.token0) === 'WETH' && sym(p.token1) === 'USDG')
    const Q0 = POOLS.filter((p) => p.venue === 'uni' && sym(p.token0) === 'WETH' && sym(p.token1) === 'PONS').map((p) => ({ p, liq: BigInt(cast('call', p.pool, 'liquidity()(uint128)').split(' ')[0]) })).sort((x, y) => (x.liq < y.liq ? 1 : -1))[0].p
    for (const [k, P] of [G1, Q0].entries()) {
      const WHO = '0x00000000000000000000000000000000000a70' + (50 + k), inv = quoteIs0(P), sp = P.tickSpacing
      console.log(`shapes in ${sym(P.token0)} / ${sym(P.token1)} ${P.pool}: the quote is token${inv ? 0 : 1}, spacing ${sp}`)
      check('this pool is the orientation it stands for', inv === (k === 1))
      for (const a of [WHO, P.pool, KEEPER]) { rpc('anvil_impersonateAccount', a); rpc('anvil_setBalance', a, '0x21E19E0C9BAB2400000') }
      const sq = BigInt(cast('call', P.pool, 'slot0()(uint160)').split(' ')[0].split('\n')[0]), A0 = 3n * 10n ** 16n, A1 = (A0 * sq * sq) >> 192n
      execFileSync('cast', ['send', P.token0, 'deposit()', '--value', (A0 * 12n).toString(), '--from', WHO, '--unlocked', '--rpc-url', L], { stdio: 'ignore' })
      execFileSync('cast', ['send', P.token1, 'transfer(address,uint256)', WHO, (A1 * 8n).toString(), '--from', P.pool, '--unlocked', '--rpc-url', L], { stdio: 'ignore' })
      const open = async (o) => {
        const body = { address: WHO, poolId: P.poolId, amount0: A0.toString(), amount1: A1.toString(), delaySeconds: '3', autoRebalance: true, stake: !!P.rewardAdapter, ...o }
        let a
        for (let i = 0; i < 5; i++) {
          a = await ask(shapeAnswer, body)
          if (a.body.transactions?.length && (a.status === 422 || a.body.transactions.length > 1)) { for (const t of a.status === 422 ? a.body.transactions : a.body.transactions.slice(0, -1)) send2(WHO, t); continue }
          break
        }
        if (a.status !== 200) throw new Error(`${o.shape} ${o.shells ?? ''} was refused: ${a.body.error}`)
        const name = `${o.shape}${o.shells ? ' of ' + o.shells : ''}`, id = Number(cast('call', DIAMOND, 'nextPositionId()(uint256)')), b = [bal(P.token0, WHO), bal(P.token1, WHO)], s = a.body.summary
        check(`${name}: one transaction, simulation ok`, responseShape(a.body.transactions, WHO).length === 1 && a.body.simulation.status === 'ok', JSON.stringify(a.body.simulation))
        const rc = send2(WHO, a.body.transactions[0]), p = pos(id)
        check(`${name}: the vault holds it as asked`, rc.status === '0x1' && p.owner === WHO && p.strategy === o.shape && p.widthBps === s.widthBps && p.autoRebalance && !p.autoCompound && p.delaySeconds === 3)
        check(`${name}: every range to the tick, and its share`, p.ranges.length === s.ranges.length && p.ranges.every((r, i) => r.tickLower === s.ranges[i].tickLower && r.tickUpper === s.ranges[i].tickUpper && r.weightBps === s.ranges[i].weightBps), JSON.stringify(p.ranges.map((r) => [r.tickLower, r.tickUpper, r.weightBps])))
        // what each mint took, from the position manager's own events, beside the forecast of each range
        const took = p.ranges.map((r) => { const l = rc.logs.find((x) => x.topics[0] === INC && BigInt(x.topics[1]) === BigInt(r.tokenId)), w = l.data.slice(2).match(/.{64}/g).map((x) => BigInt('0x' + x)); return [w[1], w[2]] })
        check(`${name}: every mint took what the answer said`, took.every((t, i) => near(t[0], BigInt(s.ranges[i].takes0)) && near(t[1], BigInt(s.ranges[i].takes1))), `${took.map((t) => t.join('/')).join(' ')} against ${s.ranges.map((r) => r.takes0 + '/' + r.takes1).join(' ')}`)
        const paid = [b[0] - bal(P.token0, WHO), b[1] - bal(P.token1, WHO)], cost = (i) => { const u = took.reduce((x, t) => x + t[i], 0n); return u + (u * BigInt(s.entryFeeBps)) / (10_000n - BigInt(s.entryFeeBps)) }
        check(`${name}: the wallet paid what they took and the entry fee on it, never over the amounts offered`, [0, 1].every((i) => near(paid[i], cost(i)) && paid[i] <= [A0, A1][i]), `${paid} against ${cost(0)},${cost(1)}`)
        check(`${name}: within the gas estimate`, BigInt(rc.gasUsed) <= BigInt(a.body.gas.estimate), `${BigInt(rc.gasUsed)} of ${a.body.gas.estimate}`)
        return { id, s, name }
      }
      const widest = (shells) => String(Math.max(1, Math.min(8, Math.floor(24000 / 2 ** (shells - 1) / sp))) * sp)
      const all = []
      for (const shells of [1, 2, 3, 4]) all.push(await open({ shape: 'curve', shells: String(shells), widthBps: widest(shells) }))
      all.push(await open({ shape: 'bidAsk', widthBps: widest(2) }))
      const bidAsk = all.at(-1), one = (n, what) => what === 'bid' ? (inv ? 1 : 0) : (inv ? 0 : 1)
      check('the bid holds the quote token and the ask the base token', BigInt(bidAsk.s.ranges[one(0, 'bid')][inv ? 'takes0' : 'takes1']) > 0n && bidAsk.s.ranges[one(0, 'bid')].part === 'bid' && BigInt(bidAsk.s.ranges[one(0, 'ask')][inv ? 'takes1' : 'takes0']) > 0n && bidAsk.s.ranges[one(0, 'ask')].part === 'ask')
      const curve = all[2], other = '0x000000000000000000000000000000000000dEaD'
      const staked = (id) => pos(id).ranges.map((r) => cast('call', P.rewardAdapter, 'isStaked(uint256)(bool)', String(r.tokenId)) === 'true')
      if (P.rewardAdapter) {
        check('opened with staking on: every range of each is in the gauge', all.every((x) => staked(x.id).every(Boolean)))
        let a = await ask(stakingAnswer, { address: WHO, positionId: String(curve.id), stake: true })
        check('staking on again: refused, nothing to do', a.status === 422 && /already/.test(a.body.error), a.body.error)
        a = await ask(harvestAnswer, { address: WHO, positionId: String(curve.id) })
        check('a harvest of a staked curve: pointed to the claim', a.status === 422 && /collected with a claim/.test(a.body.error), a.body.error)
        // rewards: the core is in range, the gauge pays with time
        rpc('evm_increaseTime', '120'); a = await ask(claimAnswer, { address: WHO, positionId: String(curve.id) })
        const rt = cast('call', P.rewardAdapter, 'rewardToken()(address)'), r0 = bal(rt, WHO)
        check('a claim of every range: simulation ok, paid at least the sum the answer gave', a.status === 200 && a.body.simulation.status === 'ok' && a.body.summary.inGauge === true && BigInt(a.body.summary.pendingRewards) > 0n && send2(WHO, a.body.transactions[0]).status === '0x1' && bal(rt, WHO) - r0 >= BigInt(a.body.summary.pendingRewards), a.body.error ?? `forecast ${a.body.summary.pendingRewards}, paid ${bal(rt, WHO) - r0}`)
        // one range taken out of the gauge behind the vault's back: neither all nor none
        rpc('anvil_impersonateAccount', DIAMOND); rpc('anvil_setBalance', DIAMOND, '0x8AC7230489E80000')
        // not at the bare estimate, which can starve the gauge's call, and its outcome is read
        const unstakeOne = (tokenId) => { const r = JSON.parse(execFileSync('cast', ['send', P.rewardAdapter, 'unstake(uint256)', String(tokenId), '--gas-limit', '3000000', '--from', DIAMOND, '--unlocked', '--json', '--rpc-url', L], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })); if (r.status !== '0x1') throw new Error('the test could not take a range out of the gauge') }
        unstakeOne(pos(curve.id).ranges[1].tokenId)
        check('the second shell is out of the gauge, the others in', staked(curve.id).join() === 'true,false,true', staked(curve.id).join())
        a = await ask(harvestAnswer, { address: WHO, positionId: String(curve.id) })
        check('a harvest then: refused, the way out named', a.status === 422 && /staking on again, or off/.test(a.body.error), a.body.error)
        rpc('evm_increaseTime', '60'); a = await ask(claimAnswer, { address: WHO, positionId: String(curve.id) })
        const r1 = bal(rt, WHO)
        check('a claim then: what the two others earned', a.status === 200 && a.body.summary.inGauge === 'part' && a.body.simulation.status === 'ok' && send2(WHO, a.body.transactions[0]).status === '0x1' && bal(rt, WHO) - r1 >= BigInt(a.body.summary.pendingRewards) && bal(rt, WHO) > r1, a.body.error)
        a = await ask(stakingAnswer, { address: WHO, positionId: String(curve.id), stake: true })
        check('staking on puts the missing range back', a.status === 200 && a.body.summary.inGaugeBefore === 'part' && a.body.simulation.status === 'ok' && send2(WHO, a.body.transactions[0]).status === '0x1' && staked(curve.id).every(Boolean), a.body.error)
        // one side of a bid-ask in the gauge: neither side holds the price, so nothing is ever owed and no earlier gauge
        // holds the other. The vault's claim runs and pays nothing: no transaction (Auditor, 2026-12-16)
        unstakeOne(pos(bidAsk.id).ranges[0].tokenId)
        a = await ask(claimAnswer, { address: WHO, positionId: String(bidAsk.id) })
        check('a claim that runs and pays nothing: refused, no transaction', staked(bidAsk.id).join() === 'false,true' && a.status === 422 && /pay nothing/.test(a.body.error) && a.body.simulation.status === 'ok' && a.body.transactions === undefined, a.body.error)
        a = await ask(stakingAnswer, { address: WHO, positionId: String(bidAsk.id), stake: true })
        check('staking on puts that side back', a.status === 200 && send2(WHO, a.body.transactions[0]).status === '0x1' && staked(bidAsk.id).every(Boolean), a.body.error)
        a = await ask(stakingAnswer, { address: WHO, positionId: String(bidAsk.id), stake: false })
        check('staking off takes both sides of a bid-ask out', a.status === 200 && a.body.simulation.status === 'ok' && send2(WHO, a.body.transactions[0]).status === '0x1' && staked(bidAsk.id).every((x) => !x), a.body.error)
      }
      // settings: the vault's own rules for a shape, refused here before it would refuse them
      const upd = (id, o) => ask(updateParametersAnswer, { address: WHO, positionId: String(id), widthBps: widest(4), delaySeconds: '0', autoRebalance: true, autoCompound: false, ...o })
      for (const [what, o] of [['a width that is not whole spacings', { widthBps: String(sp + 1) }], ['a curve over the cap', { widthBps: String((Math.floor(24000 / 4 / sp) + 1) * sp) }]]) {
        const raw = execFileSync('cast', ['calldata', 'updateParameters(uint256,uint256,uint24,bool,bool)', String(curve.id), '0', o.widthBps, 'true', 'false'], { encoding: 'utf8' }).trim()
        let takes = true; try { cast('call', DIAMOND, raw, '--from', WHO) } catch { takes = false }
        const a = await upd(curve.id, o); check(`${what}: the vault refuses it and so does the builder, before`, !takes && a.status === 422 && a.body.transactions === undefined && a.body.simulation === undefined, a.body.error)
      }
      for (const x of [curve, bidAsk]) { const w = String(Number(widest(3)) > sp ? Number(widest(3)) - sp : sp * 2), a = await upd(x.id, { widthBps: w, delaySeconds: '1' }); check(`${x.name}: new settings written, the ranges where they were`, a.status === 200 && a.body.simulation.status === 'ok' && send2(WHO, a.body.transactions[0]).status === '0x1' && pos(x.id).widthBps === Number(w) && pos(x.id).ranges[0].tickLower === x.s.ranges[0].tickLower, a.body.error) }
      check('a stranger\'s: refused', /another address/.test((await ask(updateParametersAnswer, { address: other, positionId: String(curve.id), widthBps: widest(4), delaySeconds: '0', autoRebalance: true, autoCompound: false })).body.error))
      // the keeper moves each group: the price is pushed past every core and the bid-ask's side, on both averages
      const router = cast('call', DIAMOND, 'zapRoute(address)(address,uint8)', P.positionAdapter).split('\n')[0].trim(), sell = P.token0, push = 5000n * 10n ** 18n
      const target = Math.min(...all.flatMap((x) => [pos(x.id).ranges[0].tickLower])) - 3 * sp
      execFileSync('cast', ['send', sell, 'deposit()', '--value', push.toString(), '--from', WHO, '--unlocked', '--rpc-url', L], { stdio: 'ignore' })
      execFileSync('cast', ['send', sell, 'approve(address,uint256)', router, push.toString(), '--from', WHO, '--unlocked', '--rpc-url', L], { stdio: 'ignore' })
      const isUp = P.venue === 'up', f = isUp ? sp : cast('call', P.pool, 'fee()(uint24)').split(' ')[0]
      execFileSync('cast', isUp ? ['send', router, 'exactInputSingle((address,address,int24,address,uint256,uint256,uint256,uint160))', `(${P.token0},${P.token1},${f},${WHO},9999999999,${push},0,${sqrtRatioAtTick(target)})`, '--gas-limit', '12000000', '--from', WHO, '--unlocked', '--rpc-url', L]
        : ['send', router, 'exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))', `(${P.token0},${P.token1},${f},${WHO},${push},0,${sqrtRatioAtTick(target)})`, '--gas-limit', '12000000', '--from', WHO, '--unlocked', '--rpc-url', L], { stdio: 'ignore' })
      const spot = Number(cast('call', P.pool, 'slot0()(uint160,int24)').split('\n')[1].split(' ')[0])
      check('the price is past every core and the whole side', all.every((x) => spot < pos(x.id).ranges[0].tickLower), `${spot}`)
      rpc('evm_increaseTime', '400'); rpc('evm_mine')
      for (const x of all) {
        const act = (code) => { const d = execFileSync('cast', ['calldata', 'executeAndCharge(uint256,uint8)', String(x.id), code], { encoding: 'utf8' }).trim(), lim = Math.ceil(Number(cast('estimate', GAS_BANK, d, '--from', KEEPER)) * 1.3); return JSON.parse(execFileSync('cast', ['send', GAS_BANK, d, '--gas-limit', String(lim), '--from', KEEPER, '--unlocked', '--json', '--rpc-url', L], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })) }
        const t1 = act('1'); rpc('evm_increaseTime', '5'); rpc('evm_mine')
        const t2 = act('2'), p = pos(x.id), used = Number(BigInt(t2.gasUsed))
        check(`${x.name}: the keeper moved it, and it is still the owner's`, t1.status === '0x1' && t2.status === '0x1' && p.owner === WHO && p.rebalances === 1 && p.ranges.length >= 1 && p.ranges.length <= 6, JSON.stringify(p.ranges.map((r) => [r.tickLower, r.tickUpper, r.weightBps])))
        check(`${x.name}: the move's gas is near the figure of the answer, never far over it`, used <= x.s.move.gas * 1.35, `${used} against ${x.s.move.gas}`)
        // after a move the group may have fewer ranges, or one for what it could not hold: the other builds still read it
        if (P.rewardAdapter && x !== bidAsk) { const a = await ask(stakingAnswer, { address: WHO, positionId: String(x.id), stake: false }); check(`${x.name}, moved: staking off takes every range out`, a.status === 200 && a.body.simulation.status === 'ok' && send2(WHO, a.body.transactions[0]).status === '0x1' && staked(x.id).every((y) => !y), a.body.error) }
        let a = await upd(x.id, { widthBps: widest(4) === String(p.widthBps) ? String(sp) : widest(4), delaySeconds: '900' })
        check(`${x.name}, moved: new settings still take`, a.status === 200 && a.body.simulation.status === 'ok' && send2(WHO, a.body.transactions[0]).status === '0x1' && pos(x.id).delaySeconds === 900, a.body.error)
        rpc('evm_increaseTime', '61')
        a = await ask(withdrawAnswer, { address: WHO, positionId: String(x.id) }); const b = [bal(P.token0, WHO), bal(P.token1, WHO)]
        const rc = a.status === 200 ? send2(WHO, a.body.transactions[0]) : {}, got = [bal(P.token0, WHO) - b[0], bal(P.token1, WHO) - b[1]]
        check(`${x.name}, moved: withdrawn whole, what the answer forecast after the fee, or more`, rc.status === '0x1' && /^0x0{40}$/.test(pos(x.id).owner) && a.body.simulation.status === 'ok' && [0, 1].every((i) => got[i] + 2n + got[i] / 1_000_000n >= BigInt(a.body.summary[`payout${i}`])) && got.some((v) => v > 0n), a.body.error ?? `${got} against ${a.body.summary.payout0},${a.body.summary.payout1}`)
      }
    }
  }
} catch (e) { bad++; console.log('FAIL  the run itself:', String(e && e.message).replace(/https?:\/\/\S+/g, '<url>')) }
stop()
console.log(bad ? `${bad} of ${n} checks FAILED` : `ALL ${n} CHECKS PASSED`)
process.exit(bad ? 1 : 0)
