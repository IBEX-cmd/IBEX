// Links an agent hands to its user (src/agentlink.ts) against docs/design_agent_links.md, sections 3 and 4.
// Run: `node agentlink.test.mjs` (Node 23.6+ reads the .ts directly). Part of `npm run build`.
import assert from 'node:assert/strict'
if (!process.features?.typescript) { console.log('agentlink: SKIPPED, this Node does not read .ts files'); process.exit(0) }
const { parseDepositLink, parseWatchLink, amountFits, widthText, usedLinkHash, appViewKey, isRemembered, carriesOn, walletStep, LINK_MAX_WIDTH_BPS, LINK_MAX_DELAY_S } = await import('./src/agentlink.ts')

let checks = 0
const eq = (got, want, what) => { checks++; assert.deepEqual(got, want, what) }
const ID = '0x' + 'ab'.repeat(32)
const link = (q) => `#/app/${ID}/deposit${q}`

// not a filled-in link at all: the router's other pages
for (const h of ['', '#/', '#/pools', `#/app/${ID}`, `#/app/${ID}/simulate`, `#/app/${ID}/replay/4`, '#/positions', `#/app/${ID}/deposits?w=1&d=1`])
  eq(parseDepositLink(h), null, `not a link: ${h}`)

// good links
eq(parseDepositLink(link('?w=200&d=900&a0=0.5&a1=1500')), { poolId: ID, values: { w: 200, d: 900, a0: '0.5', a1: '1500' } }, 'all four')
eq(parseDepositLink(link('?a1=25')), { poolId: ID, values: { a1: '25' } }, 'one amount alone')
eq(parseDepositLink(link('?d=0&w=1')), { poolId: ID, values: { w: 1, d: 0 } }, 'the band alone, any order, the lowest values')
eq(parseDepositLink(link(`?w=${LINK_MAX_WIDTH_BPS}&d=${LINK_MAX_DELAY_S}`)), { poolId: ID, values: { w: LINK_MAX_WIDTH_BPS, d: LINK_MAX_DELAY_S } }, 'the highest values')
eq(parseDepositLink(`#/app/0x${'AB'.repeat(32)}/deposit?a0=1`), { poolId: ID, values: { a0: '1' } }, 'the pool id comes back in lower case')
eq(parseDepositLink(link('?a0=0&a1=0.000000000000000001')), { poolId: ID, values: { a0: '0', a1: '0.000000000000000001' } }, 'zero and 18 decimals')

// unreadable: nothing of such a link is used
const bad = [
  '', '?', '?w=200', '?d=900', '?w=200&d=900&x=1', '?w=200&d=900&w=300', '?a0=1&a0=2', '?w=0&d=900', '?w=-1&d=900',
  `?w=${LINK_MAX_WIDTH_BPS + 1}&d=900`, `?w=200&d=${LINK_MAX_DELAY_S + 1}`, '?w=2.5&d=900', '?w=0200&d=900', '?w=1e3&d=900',
  '?w=200&d=900&', '?&a0=1', '?a0=', '?a0', '?=1', '?a0=1=2', '?a0=.5', '?a0=5.', '?a0=1.2.3', '?a0=01', '?a0=-1', '?a0=1,5',
  '?a0=0x10', '?a0=1e18', '?a0=' + '9'.repeat(31), '?a0=%31', '?a0=1%26w=5', '?a0=1 ', '?a0=1&ref=0x' + '11'.repeat(20),
  '?a0=<script>alert(1)</script>', '?a0=1#x', '?A0=1', '?a0=1&a1=1&' + 'a'.repeat(200), '?addr=0x' + '11'.repeat(20),
  '?a0=1&stake=0', '?a0=1&auto=0', '?a0=1&ack=1', '?a0=1&expert=1', '?a0=١',
]
for (const q of bad) eq(parseDepositLink(link(q)), 'bad', `unreadable: ${q.slice(0, 40)}`)
eq(parseDepositLink('#/app/0x1234/deposit?a0=1'), 'bad', 'a pool id that is not 64 hex')
eq(parseDepositLink(`#/app/${ID}zz/deposit?a0=1`), 'bad', 'a pool id with other characters')

// what a readable link holds is numbers and digit strings only
const out = parseDepositLink(link('?w=200&d=900&a0=0.5&a1=1500'))
eq(typeof out.values.w, 'number', 'w is a number'); eq(typeof out.values.d, 'number', 'd is a number')
eq(/^[0-9.]+$/.test(out.values.a0) && /^[0-9.]+$/.test(out.values.a1), true, 'amounts are digits and a dot')
eq(Object.keys(out).sort(), ['poolId', 'values'], 'no address, no referrer, nothing else')

// an amount must fit the token's decimals
eq(amountFits(undefined, 6), true, 'no amount fits'); eq(amountFits('5', 0), true, 'a whole number fits 0 decimals')
eq(amountFits('1.123456', 6), true, 'exactly the decimals'); eq(amountFits('1.1234567', 6), false, 'one too many')
eq(amountFits('0.1', 0), false, 'a fraction of a token without decimals')

// the width field's text
eq(widthText(200), '2', '200 bps is 2%'); eq(widthText(15), '0.15', '15 bps'); eq(widthText(1), '0.01', '1 bps'); eq(widthText(24000), '240', 'the widest')

// a used link leaves the pool's page in the address bar
eq(usedLinkHash(ID), `#/app/${ID}`, 'the values are gone'); eq(parseDepositLink(usedLinkHash(ID)), null, 'and a reload fills nothing')

// the watch link
const A = '0x' + '1a'.repeat(20)
eq(parseWatchLink(`#/positions/${A}`), A, 'an address in the hash')
for (const h of ['#/positions', '#/positions/', `#/positions/${A}/x`, `#/positions/${A}?a=1`, `#/positions/${A.slice(0, 41)}`, `#/positions/${A}0`, '#/positions/0xzz' + '1'.repeat(38), `#/app/${A}`, `#/positions/${A.slice(2)}`])
  eq(parseWatchLink(h), null, `no address: ${h.slice(0, 40)}`)

// the view's key: a used link must not mount the page again, whatever the case of the id in the link
for (const id of [ID, '0x' + 'AB'.repeat(32), '0x' + 'aB'.repeat(32)]) {
  const h = `#/app/${id}/deposit?w=300&d=900&a0=0.5`
  eq(appViewKey(h), ID, 'the key is the pool id in lower case')
  eq(appViewKey(usedLinkHash(parseDepositLink(h).poolId)), appViewKey(h), 'using the link leaves the key unchanged')
}
eq(appViewKey('#/app'), 'all', 'the whole dashboard'); eq(appViewKey(`#/app/${ID}/simulate`), ID, 'a pool with the simulator')
eq(appViewKey(`#/app/${ID}`) === appViewKey('#/app/0x' + 'cd'.repeat(32)), false, 'another pool is another key')

// ---- the address box's rules (section 3) ----
const W = '0x' + '1a'.repeat(20), ME = '0x' + '2B'.repeat(20)
// remembered: only an address the visitor typed or the wallet gave
eq(isRemembered(W, W.toLowerCase()), false, 'a linked address is not remembered')
eq(isRemembered(W.toUpperCase().replace('0X', '0x'), W.toLowerCase()), false, 'whatever its case')
eq(isRemembered(ME, W.toLowerCase()), true, 'another address in the box is')
eq(isRemembered(W, null), true, 'a typed address (nothing linked) is')
// carried between the dashboard and a pool's page
const carry = (connected, linked, isOwner = false, valid = true) => carriesOn({ connected, valid, isOwner, linked })
eq(carry(true, false), true, 'wallet connected, a typed watched address goes along')
eq(carry(true, true), true, 'wallet connected, a linked address goes along')
eq(carry(false, true), true, 'NO wallet: a linked address still goes along (it is nowhere else)')
eq(carry(false, false), false, 'no wallet, a typed address: the next page reads the browser memory, as before')
eq(carry(true, false, true), false, 'the wallet own address is not carried'); eq(carry(true, true, false, false), false, 'an invalid box is not carried')
// the wallet and the box
const step = (account, linkHold, carriedFor) => walletStep(account, { linkHold, carriedFor })
eq(step(null, true, null), { take: false, linkHold: true, carriedFor: null }, 'a watch link, no wallet yet: keep waiting')
eq(step(ME, true, null), { take: false, linkHold: false, carriedFor: ME }, 'the first account a watch-link mount sees does not take the box')
eq(step(ME, false, ME), { take: false, linkHold: false, carriedFor: ME }, 'the same account again changes nothing')
eq(step(W, false, ME), { take: true, linkHold: false, carriedFor: null }, 'a switch to another wallet takes the box, kept for nobody')
eq(step(null, false, ME), { take: false, linkHold: false, carriedFor: null }, 'a disconnect forgets whom the address was kept for')
eq(step(ME, false, null), { take: true, linkHold: false, carriedFor: null }, 'so connecting again takes the box')
eq(step(ME, false, null).take, true, 'an ordinary mount: the wallet takes the box, as before')
// a whole fresh load from a watch link: reconnection, then a switch by hand
let s = { linkHold: true, carriedFor: null }
s = walletStep(null, s); s = walletStep(ME, s); eq(s.take, false, 'reconnection keeps the linked address')
s = walletStep(W, s); eq(s.take, true, 'a later switch gives the box to the new wallet')
s = walletStep(ME, s); eq(s.take, true, 'and switching back gives it to the first wallet again')

// the SAME two query parts are built by the agent API in agent-api/link.test.mjs: change both together
{
  const a = parseDepositLink('#/app/0x' + 'a'.repeat(64) + '/deposit?w=300&d=900&a1=30')
  const b = parseDepositLink('#/app/0x' + 'a'.repeat(64) + '/deposit?w=300&d=900&a0=0.01&a1=20.5')
  eq(a && a !== 'bad' && a.values, { w: 300, d: 900, a1: '30' }, 'the API\'s one-token link is read')
  eq(b && b !== 'bad' && b.values, { w: 300, d: 900, a0: '0.01', a1: '20.5' }, 'the API\'s two-token link is read')
}

console.log(`agentlink: ${checks} CHECKS PASSED`)
