// The link endpoint (docs/design_agent_links.md, section 5). No network: linkAnswer reads nothing.
import { linkAnswer, typed, LINK_SITE } from './lib/link.js'
import { POOLS, TOKENS } from './lib/pools.js'
import handler from './api/read/link.js'
let n = 0, fails = 0
const check = (name, ok, detail = '') => { n++; if (!ok) { fails++; console.log(`FAIL  ${name} ${detail}`) } }
// up. WETH / USDG, found by what it is: a pool id written out here would be 64 hex characters in the source
const UP = POOLS.find((p) => p.venue === 'up' && TOKENS[p.token0].symbol === 'WETH' && TOKENS[p.token1].symbol === 'USDG')
const FORM = `https://ibex.farm/#/app/${UP.poolId.toLowerCase()}/deposit`
check('the test pool is up. WETH / USDG', UP && TOKENS[UP.token0].symbol === 'WETH' && TOKENS[UP.token1].symbol === 'USDG' && TOKENS[UP.token1].decimals === 6)
const base = { poolId: UP.poolId, amount0: '0', amount1: '30000000', widthBps: '300', delaySeconds: '900' }
const ok = (over = {}) => linkAnswer({ ...base, ...over })
// the SAME two query parts are read by the site's own parser in web/agentlink.test.mjs: change both together
check('one token: the link as the site reads it', ok().body.link === FORM + '?w=300&d=900&a1=30')
check('both tokens, a fraction', ok({ amount0: '10000000000000000', amount1: 20500000 }).body.link === FORM + '?w=300&d=900&a0=0.01&a1=20.5')
check('the answer is the chain id and the link, nothing else', Object.keys(ok().body).join() === 'chainId,link' && ok().status === 200)
check('a pool id in capital letters gives the same link', ok({ poolId: '0x' + UP.poolId.slice(2).toUpperCase() }).body.link === ok().body.link)
check('numbers given as JSON integers are taken as the strings are', ok({ amount1: 30000000, widthBps: 300, delaySeconds: 900 }).body.link === ok().body.link)
check('the widest band and the longest delay', ok({ widthBps: 24000, delaySeconds: 604800 }).body.link.includes('?w=24000&d=604800&'))
check('a delay of 0 is written', ok({ delaySeconds: 0 }).body.link.includes('&d=0&'))
for (const [name, over, text] of [
  ['a pool outside the list', { poolId: '0x' + '1'.repeat(64) }, 'the pool is not in this API\'s list'],
  ['both amounts 0', { amount1: '0' }, 'both amounts are 0'],
  ['width 0', { widthBps: 0 }, 'widthBps must be from 1 to 24000'],
  ['width 24001', { widthBps: 24001 }, 'widthBps must be from 1 to 24000'],
  ['delay over a week', { delaySeconds: 604801 }, 'delaySeconds must be from 0 to 604800'],
  ['an amount too long to type', { amount0: '1' + '0'.repeat(40) + '1' }, 'an amount is too long for a link'],
]) { const r = ok(over); check(`refused: ${name}`, r.status === 422 && r.body.error === text && !('link' in r.body), JSON.stringify(r)) }
// every link starts with the site, names a pool of the list in lower case, and stays inside the reader's limits
const odd = POOLS.filter((p) => {
  const r = linkAnswer({ poolId: p.poolId, amount0: '1', amount1: '123456789', widthBps: 7, delaySeconds: 0 })
  const m = /^https:\/\/ibex\.farm\/#\/app\/(0x[0-9a-f]{64})\/deposit\?([a-z0-9=&.]{1,120})$/.exec(r.body.link ?? '')
  return !m || m[1] !== p.poolId.toLowerCase()
})
check('every pool of the list gives a link the reader\'s pattern takes', POOLS.length > 0 && odd.length === 0, odd.map((p) => p.poolId).join())
check('the site is https://ibex.farm/', LINK_SITE === 'https://ibex.farm/' && ok().body.link.startsWith(LINK_SITE + '#/app/'))
check('typed: no trailing zeros, no bare dot, no leading zeros', typed(1n, 18) === '0.000000000000000001' && typed(10n ** 18n, 18) === '1' && typed(1234500n, 6) === '1.2345' && typed(5n, 0) === '5' && typed(0n, 6) === '0')
// the endpoint: POST only, exactly the five fields, never a transaction
const call = async (method, body) => {
  let status = 0, text = ''
  const res = { setHeader() {}, set statusCode(c) { status = c }, get statusCode() { return status }, end(b) { text = b } }
  await handler({ method, body, headers: {} }, res)
  return { status, json: JSON.parse(text) }
}
{
  const good = await call('POST', base)
  check('POST with the five fields: 200 and the link', good.status === 200 && good.json.link === ok().body.link)
  check('GET is refused', (await call('GET')).status === 405)
  check('an extra field is refused', (await call('POST', { ...base, address: '0x' + '1'.repeat(40) })).status === 400)
  check('a missing field is refused', (await call('POST', { poolId: base.poolId, amount0: '0', amount1: '1', widthBps: '300' })).status === 400)
  check('an amount with a dot is refused (base units only)', (await call('POST', { ...base, amount1: '30.5' })).status === 400)
  check('a refusal of the builder passes through', (await call('POST', { ...base, amount1: '0' })).status === 422)
  check('no answer carries a transaction', [good, await call('POST', { ...base, amount1: '0' })].every((r) => !/"(transactions|to|data|value)"/.test(JSON.stringify(r.json))))
}
console.log(fails ? `${fails} of ${n} checks FAILED` : `link: ALL ${n} CHECKS PASSED`)
process.exit(fails ? 1 : 0)
