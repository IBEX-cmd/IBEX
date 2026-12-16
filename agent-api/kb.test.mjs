// The knowledge base (public/kb/*.md; docs/design_mcp_server.md section 7): fixed texts, the owner's approved
// wording. This holds them to their list, to the module the MCP function serves, and every figure they state to
// the code's own constant or to the guide. A change to the terms fails npm run build until the text follows (and
// a changed text needs the owner's approval again). What only the Mac can see (the contracts, the site's Docs)
// is held by crosscheck.mjs.
import { readFileSync, readdirSync } from 'node:fs'
import { KB_NAMES } from './lib/mcp.js'
import { KB } from './lib/kb_text.js'
import { MIN_NEW_POSITION_USD, TOP_UP_WEI } from './lib/deposit_build.js'
import { MAX_TOP_UP_WEI } from './lib/build.js'

let n = 0, fails = 0
const check = (name, ok, detail = '') => { n++; if (!ok) { fails++; console.log(`FAIL  ${name} ${detail}`) } }
const here = (p) => new URL(p, import.meta.url)
const guide = readFileSync(here('public/llms.txt'), 'utf8').replace(/\s+/g, ' ')
const flat = (name) => KB[name].replace(/\s+/g, ' ')
const eth = (wei) => { const s = (Number(wei) / 1e18).toString(); return s + ' ETH' }

check('public/kb holds exactly the listed texts, nothing else', readdirSync(here('public/kb/'), { recursive: true }).map(String).sort().join() === KB_NAMES.map((x) => x + '.md').sort().join())
check('the module holds exactly the listed texts', Object.keys(KB).sort().join() === [...KB_NAMES].sort().join(), 'run: node agent-api/tools/gen_guide.mjs --write')
check('a name is lower-case letters and hyphens, each once', KB_NAMES.every((x) => /^[a-z]+(-[a-z]+)*$/.test(x)) && new Set(KB_NAMES).size === KB_NAMES.length)

const HEAD = /^A fixed text from IBEX for programs and AI agents\. Checked (\d{4}-\d{2}-\d{2})\. It explains how IBEX works; it is not advice\. Live figures are in the API \(https:\/\/api\.ibex\.farm\/llms\.txt\), never here; that page also names the other texts\.$/
for (const name of KB_NAMES) {
  const text = KB[name] ?? '', lines = text.split('\n')
  check(`${name}: the module is the file`, text === readFileSync(here(`public/kb/${name}.md`), 'utf8'), 'run: node agent-api/tools/gen_guide.mjs --write')
  check(`${name}: a title, a blank line, the fixed opening with a real date, a blank line`, /^# IBEX: [a-z][^\n]{3,60}$/.test(lines[0]) && lines[1] === '' && HEAD.test(lines[2]) && !Number.isNaN(Date.parse(lines[2].match(HEAD)?.[1] ?? 'x')) && lines[3] === '')
  check(`${name}: plain ASCII, no tab, ends with one line break, no line over 115`, /^[\x20-\x7e\n]+$/.test(text) && text.endsWith('\n') && !text.endsWith('\n\n') && lines.every((l, i) => i === 2 || l.length <= 115))
  check(`${name}: under 6,000 bytes`, text.length < 6000, String(text.length))
  check(`${name}: no address, no link but the guide's`, !/0x[0-9a-fA-F]{6}/.test(text) && (text.match(/https?:\/\/\S+/g) ?? []).every((u) => u === 'https://api.ibex.farm/llms.txt),'))
  check(`${name}: every text it points to is in the list`, [...text.matchAll(/\(see `([a-z-]+)`\)/g)].every((m) => KB_NAMES.includes(m[1]) && m[1] !== name))
  // rule 10 of design_agent_api.md and section 7 here: it explains, it does not advise or promise a return
  check(`${name}: no wording of a return or of advice`, !/\b(APR|APY|yield|profit|recommended|we recommend|you should|best pool|guaranteed)\b/i.test(text))
  check(`${name}: nothing about community pools, and Uniswap V4 only to say what it lacks`, !/community/i.test(text) && [...text.matchAll(/[^.\n]*V4[^.\n]*\./g)].every((m) => /has no panic sell|not available on a Uniswap V4 pool/.test(m[0])))
}
check('every text carries the same date', new Set(KB_NAMES.map((x) => KB[x].split('\n')[2].match(HEAD)?.[1])).size === 1)

// ---- figures against the code and the guide
check('fees: 1% in and 1% out, as the guide says', flat('fees').includes('Entry fee: 1% of what a deposit') && flat('fees').includes('Exit fee: 1% of the principal') && guide.includes('an exit fee of 1% on the principal a withdrawal pays') && guide.includes('an entry fee of 1% on what a deposit takes'))
check('fees and withdraw: no exit fee while paused or delisted, as the guide says', flat('fees').includes('No exit fee is charged while the vault is paused, or on a pool IBEX has delisted') && guide.includes('It charges no exit fee while the vault is paused, or on a pool it has delisted'))
check('refusals: the floor of a new position is the builder\'s', flat('refusals').includes(`The band would take under ${MIN_NEW_POSITION_USD} dollars`) && guide.includes(`under ${MIN_NEW_POSITION_USD} dollars`))
check('gas-tank: the top-up is the builder\'s, and its ceiling', flat('gas-tank').includes(`a top-up of ${eth(TOP_UP_WEI)}`) && flat('gas-tank').includes(`at most ${eth(MAX_TOP_UP_WEI)}`) && eth(TOP_UP_WEI) === '0.01 ETH' && eth(MAX_TOP_UP_WEI) === '0.05 ETH')
check('refusals: the rate limit is the guide\'s', flat('refusals').includes('more than 30 requests in a minute from one IP address') && guide.includes('At most 30 requests a minute from one IP address'))
check('withdraw: the first minute, and the direct call, are the guide\'s', flat('withdraw').includes('in the first minute after the deposit') && guide.includes('in the first minute after the deposit') && flat('withdraw').includes('`withdraw(uint256 positionId, bool returnNFT)` with `returnNFT` false') && guide.includes('withdraw(uint256 positionId, bool returnNFT)'))
check('rebalance: 24 charged actions a day, as the guide says', flat('rebalance').includes('at most 24 keeper actions a day') && guide.includes('up to 24 a day'))
check('refusals: the three check words and the three HTTP refusals are the guide\'s', ['"ok"', '"warning"', '"refused"', 'HTTP 400', 'HTTP 422', 'HTTP 429'].every((w) => flat('refusals').includes(w) && guide.includes(w)))
check('withdraw and bands: a stuck gauge is at least a day, capacity is 5%, as the guide says', flat('withdraw').includes('waits at least a day for IBEX to take it out') && guide.includes('waits at least a day for IBEX to take it out') && flat('bands').includes('before a deposit is 5% of the liquidity in range') && guide.includes('before your deposit is 5% of the liquidity in range'))
// every field a text names in backticks is one the guide names
const FIELDS = { bands: ['widthBps', 'capacityUsd'], rebalance: ['delaySeconds', 'parked'], 'gas-tank': ['gasTankMinWei'], fees: ['vault.entryFeeBps', 'vault.exitFeeBps'], refusals: ['error', 'checks'], 'panic-sell': ['stop', 'parked', 'POST /api/v1/build/stop-set', 'POST /api/v1/build/stop-clear'], shapes: ['strategy', 'POST /api/v1/build/shape'], 'limit-orders': ['parked', 'POST /api/v1/build/limit-order', 'POST /api/v1/build/stop-set', 'POST /api/v1/build/stop-clear'] }
for (const [name, fields] of Object.entries(FIELDS)) for (const f of fields) check(`${name}: \`${f}\` is a field the guide names`, KB[name].includes('`' + f + '`') && guide.includes(f.split('.').pop()))
const named = new Set(Object.values(FIELDS).flat().concat(KB_NAMES, ['withdraw(uint256 positionId, bool returnNFT)', 'returnNFT']))
check('no other backticked word in any text', KB_NAMES.every((x) => [...KB[x].matchAll(/`([^`]+)`/g)].every((m) => named.has(m[1]))), KB_NAMES.flatMap((x) => [...KB[x].matchAll(/`([^`]+)`/g)].map((m) => m[1]).filter((w) => !named.has(w))).join())
check('shapes: no split of the money is promised', !/share of the money|equal money/.test(flat('shapes')) && flat('shapes').includes('IBEX does not make the two sides equal'))
check('shapes: the API opens one and looks after it, the site too, and no panic sell', flat('shapes').includes('on ibex.farm it is in expert mode') && flat('shapes').includes('its withdrawal, its harvest or claim, its staking and a change of its settings. It can carry no panic sell.') && guide.includes('`add-funds` and `stop-set` do not take one.'))

check('panic-sell: the API sets and removes one, and never with the deposit', flat('panic-sell').includes('It can also be done on ibex.farm. The API cannot set one in the same transaction as a deposit'))

check('limit-orders: the API places one, the caller names no price, and one that nothing settles stays', flat('limit-orders').includes('builds the transactions that place one, unsigned') && flat('limit-orders').includes('The caller does not name a price. The vault starts the order at the pool\'s first whole tick spacing past both') && flat('limit-orders').includes('stays until its owner withdraws it. Only a stop, if it has one, closes it sooner.') && flat('limit-orders').includes('can also be done on ibex.farm'))
console.log(fails ? `kb: ${fails} of ${n} checks FAILED` : `kb: ALL ${n} CHECKS PASSED`)
process.exit(fails ? 1 : 0)
