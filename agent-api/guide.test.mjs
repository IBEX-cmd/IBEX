// The agent guide against the code: public/llms.txt and public/openapi.json name exactly the endpoints under
// api/, every field the two answers have, and the API's own addresses. No network: part of npm run build.
import { readFileSync, readdirSync } from 'node:fs'
import { poolsAnswer } from './lib/pools_read.js'
import { positionsAnswer } from './lib/positions_read.js'
import { DIAMOND, CHAIN_ID } from './lib/addresses.js'
import { withdrawAnswer } from './lib/withdraw_build.js'
import { DEPOSIT_NOTES } from './lib/deposit_build.js'
import { ADD_NOTES } from './lib/funds_build.js'
import { TANK_NOTES } from './lib/tank_build.js'
import { SETTINGS_NOTES, STAKING_NOTES } from './lib/settings_build.js'
import { HARVEST_NOTES, CLAIM_NOTES } from './lib/earnings_build.js'
import { STOP_NOTES, CLEAR_NOTES, PRICE_MARGIN_TICKS, WARN_EDGE_TICKS, WARN_PRICE_TICKS, WARN_BPS, WARN_OVER_FEE_BPS } from './lib/stop_build.js'
import { MIN_STOP_BPS, MAX_STOP_BPS } from './lib/build.js'
let n = 0, fails = 0
const check = (name, ok, detail = '') => { n++; if (!ok) { fails++; console.log(`FAIL  ${name} ${detail}`) } }
const here = (p) => new URL(p, import.meta.url)
const guide = readFileSync(here('public/llms.txt'), 'utf8'), api = JSON.parse(readFileSync(here('public/openapi.json'), 'utf8'))
const files = readdirSync(here('api/v1/'), { recursive: true }).map(String).filter((f) => f.endsWith('.js')).map((f) => '/api/v1/' + f.slice(0, -3).split('\\').join('/')).sort()
// /api/read/link is the one endpoint that exists under /api/read alone
check('the OpenAPI file names exactly the endpoints under api/', Object.keys(api.paths).sort().join() === [...files, '/api/read/link'].sort().join(), Object.keys(api.paths).join())
const GETS = ['/api/v1/pools', '/api/v1/depth']
check('pools and depth are GET only, positions is POST only', GETS.every((g) => Object.keys(api.paths[g]).join() === 'get') && Object.keys(api.paths['/api/v1/positions']).join() === 'post')
for (const f of files) check(`the guide describes ${f}`, guide.includes(`## ${GETS.includes(f) ? 'GET' : 'POST'} ${f}\n`))
check('the guide and the OpenAPI file give one address for the API, api.ibex.farm', api.servers.length === 1 && api.servers[0].url === 'https://api.ibex.farm' && guide.split(api.servers[0].url + '/api/').length === 7 && !(guide + JSON.stringify(api)).includes('vercel.app'))
check('the vault\'s address in the guide is the API\'s own', guide.split(DIAMOND).length === 3 && guide.includes(`chain id ${CHAIN_ID}`))
check('the guide says IBEX never asks for a key', guide.includes('never asks for a private key, a seed phrase or a signature of a message'))
check('the guide says whose limit the 30 a minute is, and the two exceptions the vault has', guide.includes('from one IP address') && guide.includes("The vault's own rules refuse a withdrawal only in the first minute after the deposit") && guide.includes('A token that its issuer has paused makes it fail until the token is unpaused') && guide.includes('whose gauge will not release it waits at least a day for IBEX to take it out, and longer if the gauge\nitself will not let go') && guide.includes('After every withdrawal, compare your token balances') && guide.includes('An answer is that one endpoint\'s word') && guide.includes('no exit fee while the vault is paused, or on a pool it has delisted') && Math.max(...guide.split('\n').map((l) => l.length)) <= 120)
check('the guide prints the raw withdraw call', guide.includes('withdraw(uint256 positionId, bool returnNFT)'))
check('neither file holds a long hex or markup', !/0x[0-9a-fA-F]{64}/.test(guide + JSON.stringify(api)) && !/<script|<html/i.test(guide))
// every field of a real answer is in the OpenAPI schema and in the guide
const stub = { now: () => 0, readAt: async () => ({ status: 'unread', reasons: [] }), readStages: async () => ({ status: 'unread', reasons: [] }), readFile: async () => ({ status: 'unread', reason: 'x' }) }
const pools = await poolsAnswer(stub), positions = await positionsAnswer('0x' + '1'.repeat(40), stub)
const schemaOf = (path, m) => api.paths[path][m].responses['200'].content['application/json'].schema
const P = schemaOf('/api/v1/pools', 'get'), Q = schemaOf('/api/v1/positions', 'post')
check('the pools answer\'s parts are the schema\'s', Object.keys(pools).sort().join() === Object.keys(P.properties).sort().join())
check('a pool\'s fields are the schema\'s', Object.keys(pools.pools[0]).sort().join() === Object.keys(P.properties.pools.items.properties).sort().join())
check('the positions answer\'s parts are the schema\'s', Object.keys(positions).sort().join() === Object.keys(Q.properties).sort().join())
for (const k of [...Object.keys(pools), ...Object.keys(pools.vault), ...Object.keys(pools.pools[0]), ...Object.keys(positions)].filter((k) => k !== 'chainId'))
  check(`the guide names the field ${k}`, guide.includes('`' + k + '`') || guide.includes('`' + k + '`:'), k)
const posFields = Object.keys(Q.properties.positions.oneOf[0].items.properties)
for (const k of posFields) check(`the guide names the position field ${k}`, guide.includes('`' + k + '`'), k)
{
  const R = P.properties.pools.items.properties.recommendation.oneOf[0].properties
  check('each setting has its width, delay and capacity in the schema, and the guide names the capacity', Object.keys(R).join() === 'conservative,balanced,aggressive' && Object.values(R).every((s) => s.required.join() === 'widthBps,delaySeconds,capacityUsd' && Object.keys(s.properties).join() === s.required.join()) && guide.includes('`{widthBps, delaySeconds, capacityUsd}`') && guide.includes('- `capacityUsd`: '))
  check('the OpenAPI file says that it builds unsigned transactions and never signs', api.info.description.includes('It also builds unsigned transactions. It never signs and never sends') && !api.info.description.includes('builds no transaction'))
  check('the guide describes money and parkedList at the top level', guide.includes('- `money` and `parkedList` at the top level: `{status, generated}`'))
}
// the build answer: its parts are the schema's and the guide's, and the guide prints the table's row for it
{
  const w = (await withdrawAnswer({ address: '0x' + '1'.repeat(40), positionId: '53' }, { readAndSimulate: async () => ({ status: 'unread', reasons: [] }) })).body
  const B = schemaOf('/api/v1/build/withdraw', 'post')
  check('the withdraw build answer\'s parts are the schema\'s', Object.keys(w).sort().join() === Object.keys(B.properties).sort().join())
  for (const k of [...Object.keys(w), ...Object.keys(B.properties.summary.properties).filter((k) => !/^token|^pool$/.test(k)), ...Object.keys(B.properties.gas.oneOf[0].properties)].filter((k) => k !== 'chainId' && k !== 'address'))
    check(`the guide names the build field ${k}`, guide.includes('`' + k + '`'), k)
  check('the build body allows its two fields and nothing else', api.paths['/api/v1/build/withdraw'].post.requestBody.content['application/json'].schema.additionalProperties === false)
  check('the guide prints the table\'s row for a withdrawal, the three words and the two refusals', guide.includes('| withdraw | the vault | "0" | `withdraw(positionId, false)`')
    && ['"ok"', '"reverted": it would have failed', '"unread"', 'null when the node gave no\n  reason'].every((x) => guide.includes(x)) && guide.includes('belongs to another\n  address') && guide.includes('no such position, or already closed'))
  check('the guide says the API never signs or sends', guide.replace(/\s+/g, ' ').includes('It never signs and never sends') && guide.includes('signs nothing, sends nothing'))
}
// the deposit build: the schema's summary is named in the guide, the table's rows are printed, the notes are the code's
{
  const D = schemaOf('/api/v1/build/deposit', 'post')
  for (const k of ['entryFeeBps', 'entryFeeMax0', 'entryFeeMax1', 'deadline', 'notes', 'amount0', 'amount1', 'widthBps', 'delaySeconds', 'autoRebalance', 'autoCompound', 'stake', 'poolId', 'address'])
    check(`the guide names the deposit field ${k}`, guide.includes('`' + k + '`') && (k in D.properties.summary.properties || k === 'address'), k)
  check('the deposit body allows its nine fields and nothing else', api.paths['/api/v1/build/deposit'].post.requestBody.content['application/json'].schema.additionalProperties === false
    && api.paths['/api/v1/build/deposit'].post.requestBody.content['application/json'].schema.required.length === 9)
  check('the guide prints the table\'s rows for a deposit, an approval and a top-up', ['| deposit | the vault | "0" |', '| approve | a token of that pool | "0" |', '| top-up | the gas bank | at most 0.05 ETH |'].every((x) => guide.includes(x)))
  const flat = guide.replace(/\s+/g, ' ')
  for (const [k, text] of Object.entries(DEPOSIT_NOTES).filter(([k]) => !['keeper', 'forecast', 'staking', 'afterStake'].includes(k))) check(`the guide carries the answer's note "${k}" word for word`, flat.includes(text))
  check('the guide says a first deposit is two round trips, and when a deposit is refused', flat.includes('A first deposit is two round trips') && flat.includes('whenever a check fails or could not be read') && flat.includes('under 25 dollars') && flat.includes('wait until they have landed') && flat.includes('the answer names the failure'))
  check('the guide says what is kept and what never is', flat.includes('A refusal, a top-up and an answer with approvals are never kept'))
  for (const k of ['band', 'takes0', 'takes1']) check(`the guide names the deposit field ${k}`, guide.includes('`' + k + '`') && k in D.properties.summary.properties)
}
// the sale after a withdrawal: the table's two rows, the zap named once with its address, the notes word for word, the body
// and the fields of a real answer
{
  const { ZAP_NOTES, AVG_LIMIT_TICKS, MAX_IMPACT_BPS, SLIPPAGE_BPS, MAX_AGE_S } = await import('./lib/zap_build.js'), { ZAP } = await import('./lib/addresses.js'), EP = '/api/v1/build/zap-out'
  const flat = guide.replace(/\s+/g, ' '), b = api.paths[EP].post.requestBody.content['application/json'].schema
  check('the guide prints the table\'s rows for a sale and its approval', ['| sale | IBEX\'s zap | "0" | `zap(...)`', '| approve for a sale | that token | "0" | `approve(the zap, amount)`'].every((x) => guide.includes(x)))
  check('the guide names the zap\'s address once, and the API\'s own', guide.split(ZAP).length === 2)
  for (const [k, text] of Object.entries(ZAP_NOTES)) check(`the guide carries the sale's note "${k}" word for word`, flat.includes(text))
  check('the sale body: its three fields and nothing else', b.additionalProperties === false && b.required.join() === 'address,withdrawTx,into' && Object.keys(b.properties).join() === b.required.join())
  check('the guide gives the code\'s limits', flat.includes(`more than ${AVG_LIMIT_TICKS / 100}% from its five-minute average`) && flat.includes(`move the pool's price more than ${MAX_IMPACT_BPS / 100}%`) && flat.includes(`${SLIPPAGE_BPS / 100}% under the better of the fill`) && flat.includes(`more than ${MAX_AGE_S / 3600} hours old`))
  check('the guide no longer says that this API swaps nothing', !guide.includes('swaps nothing') && flat.includes('this API wraps no ETH. The only swap it builds is the sale after a withdrawal.'))
  const s = schemaOf(EP, 'post').properties.summary.properties, code = readFileSync(here('lib/zap_build.js'), 'utf8').match(/const summary = \{[\s\S]*?ZAP_NOTES\.once\] \}/)[0]
  for (const k of Object.keys(s)) check(`the sale's answer and the guide have the field ${k}`, new RegExp(`\\b${k}\\b`).test(code) && (['poolId', 'pool', 'notes', 'positionId'].includes(k) || guide.includes('`' + k + '`')), k)
}
// add funds and the gas tank: the table's rows, the notes word for word, the bodies
{
  const flat = guide.replace(/\s+/g, ' ')
  check('the guide prints the table\'s rows for added funds and a tank withdrawal', ['| add funds | the vault | "0" |', '| tank withdrawal | the gas bank | "0" |'].every((x) => guide.includes(x)))
  for (const [k, text] of [...Object.entries(ADD_NOTES), ...Object.entries(TANK_NOTES)]) check(`the guide carries the note "${k}" word for word`, flat.includes(text))
  const body = (p) => api.paths[p].post.requestBody.content['application/json'].schema
  check('the add-funds body allows its four fields and nothing else', body('/api/v1/build/add-funds').additionalProperties === false && body('/api/v1/build/add-funds').required.join() === 'address,positionId,amount0,amount1')
  for (const p of ['/api/v1/build/tank-top-up', '/api/v1/build/tank-withdraw']) check(`${p}: its two fields and nothing else`, body(p).additionalProperties === false && body(p).required.join() === 'address,amountWei' && guide.includes('`amountWei`'))
  check('the guide says when added funds are refused, that there is no minimum, and that the tank answers are never kept', flat.includes('There is no minimum amount') && flat.includes('A gas tank under the minimum is a warning here, not a refusal') && flat.includes('Neither tank answer is ever kept'))
  for (const k of ['tankWei', 'tankAfterWei']) check(`the guide names the tank field ${k}`, guide.includes('`' + k + '`'))
}
// update parameters and staking: the table's rows, the notes word for word, the bodies
{
  const flat = guide.replace(/\s+/g, ' ')
  check('the guide prints the table\'s rows for settings and staking', ['| settings | the vault | "0" | `updateParameters(positionId, delay, width, autoRebalance, autoCompound)`', '| staking | the vault | "0" | `setStaking(positionId, stake)`'].every((x) => guide.includes(x)))
  for (const [k, text] of [...Object.entries(SETTINGS_NOTES), ...Object.entries(STAKING_NOTES)]) check(`the guide carries the note "${k}" word for word`, flat.includes(text))
  const body = (p) => api.paths[p].post.requestBody.content['application/json'].schema
  check('the settings body allows its six fields and nothing else', body('/api/v1/build/update-parameters').additionalProperties === false && body('/api/v1/build/update-parameters').required.join() === 'address,positionId,widthBps,delaySeconds,autoRebalance,autoCompound')
  check('the staking body allows its three fields and nothing else', body('/api/v1/build/staking').additionalProperties === false && body('/api/v1/build/staking').required.join() === 'address,positionId,stake')
  check('the guide says staking off is the way out and is built while the vault is paused', flat.includes('Staking off is the way out of a gauge') && flat.includes('it is built while the vault is paused or the pool delisted'))
  check('the guide says the same settings again are refused', flat.includes('when the four settings are the position\'s already'))
  for (const k of ['stakingSetBefore', 'inGaugeBefore', 'before', 'after']) check(`the guide names the field ${k}`, guide.includes('`' + k + '`'))
}
// harvest and claim: the table's rows, the notes word for word, the bodies
{
  const flat = guide.replace(/\s+/g, ' ')
  check('the guide prints the table\'s rows for a harvest and a claim', ['| harvest | the vault | "0" | `harvest(positionId)`', '| claim | the vault | "0" | `claimStakingRewards(positionId)`'].every((x) => guide.includes(x)))
  for (const [k, text] of [...Object.entries(HARVEST_NOTES), ...Object.entries(CLAIM_NOTES)]) check(`the guide carries the note "${k}" word for word`, flat.includes(text))
  for (const p of ['/api/v1/build/harvest', '/api/v1/build/claim']) { const b = api.paths[p].post.requestBody.content['application/json'].schema
    check(`${p}: its two fields and nothing else`, b.additionalProperties === false && b.required.join() === 'address,positionId' && Object.keys(b.properties).sort().join() === 'address,positionId') }
  check('the guide says how an agent learns there is nothing to harvest, and that neither waits on a pause', guide.includes('`NoFeesToHarvest()`') && flat.includes('when the gauge that holds it reports nothing earned yet') && flat.includes('when the simulated claim pays nothing') && api.paths['/api/v1/build/claim'].post.responses['422'].description.includes('the simulated claim pays nothing') && guide.includes('`NotStaked()`, or `NoRewardAdapter()` in a pool without a gauge') && flat.includes('the vault lets both through while it is paused') && flat.includes('neither depends on this API: the calls are `harvest(positionId)` and `claimStakingRewards(positionId)` on the vault'))
  for (const k of ['inGauge', 'pendingRewards', 'rewardToken']) check(`the guide names the field ${k}`, guide.includes('`' + k + '`'))
}
check('the guide says to send more gas than the estimate, and so does every build answer\'s schema', guide.replace(/\s+/g, ' ').includes('Send about half as much gas again as `estimate` (1.5 times it)') && !/30% more|1\.3 times/.test(guide + JSON.stringify(api)) && guide.replace(/\s+/g, ' ').includes('has needed 40% more once the gauge owed it rewards') && guide.replace(/\s+/g, ' ').includes('If more than a minute has passed since the answer, build again before you send') && guide.replace(/\s+/g, ' ').includes('hold 1.5 times `needWei` to be sure') && Object.entries(api.paths).filter(([k]) => k.includes('/build/')).every(([, v]) => JSON.stringify(v.post.responses['200']).includes('Send about half as much again.')))
{
  const front = readFileSync(here('public/index.html'), 'utf8').replace(/\s+/g, ' ')
  check('the front page names the panic sell, limit orders and the two shapes as covered', front.includes('set a panic sell, place a limit order, open a curve or a bid-ask, staking') && front.includes('as plain band positions, with a panic sell, limit orders, and the curve and bid-ask shapes. Not yet: Uniswap V4 pools, community pools, and zaps.'))
}
// the stop: the table's row, the notes word for word, the bodies, and the fields of a real answer
{
  const flat = guide.replace(/\s+/g, ' '), body = (p) => api.paths[p].post.requestBody.content['application/json'].schema
  check('the guide prints the table\'s row for a stop', guide.includes('| stop | the vault | "0" | `setStop(positionId, stopTick, slippageBps)`'))
  for (const [k, text] of [...Object.entries(STOP_NOTES), ...Object.entries(CLEAR_NOTES)]) check(`the guide carries the note "${k}" word for word`, flat.includes(text))
  check('the stop-set body allows its four fields and nothing else', body('/api/v1/build/stop-set').additionalProperties === false && body('/api/v1/build/stop-set').required.join() === 'address,positionId,stopTick,slippageBps')
  check('the stop-clear body allows its two fields and nothing else', body('/api/v1/build/stop-clear').additionalProperties === false && body('/api/v1/build/stop-clear').required.join() === 'address,positionId')
  check('the guide tells a rising stop by the token it sells, not by a sign', flat.includes('`sells` then names the quote token. Do not read the direction from the two percentages.') && !flat.includes('percentages are then negative'))
  check('the guide gives the allowance\'s limits', flat.includes(`(the allowance, ${MIN_STOP_BPS} to ${MAX_STOP_BPS})`))
  check('the guide gives the margin, the warnings\' lines and says which way is down', flat.includes(`at least 1% (${PRICE_MARGIN_TICKS} ticks) above the stop`) && flat.includes(`less than ${WARN_PRICE_TICKS / 100}% below the price or less than ${WARN_EDGE_TICKS / 100}% below the band`)
    && flat.includes(`an allowance over ${WARN_BPS / 100}%, or less than ${WARN_OVER_FEE_BPS / 100}% over the pool's fee`) && flat.includes('a lower price is a HIGHER tick'))
  const s = schemaOf('/api/v1/build/stop-set', 'post').properties.summary.properties
  const code = readFileSync(here('lib/stop_build.js'), 'utf8').match(/summary: \{ poolId: pool\.poolId[\s\S]*?, notes \},/)[0]
  for (const k of Object.keys(s)) check(`the stop answer and the guide have the field ${k}`, new RegExp(`\\b${k}\\b`).test(code) && (['poolId', 'pool'].includes(k) || guide.includes('`' + k + '`')), k)
}
// the limit order: the table's row, the notes word for word, the body, and the fields of a real answer
{
  const { ORDER_NOTES, MIN_EXPIRY_S, MAX_EXPIRY_S } = await import('./lib/limit_build.js'), EP = '/api/v1/build/limit-order'
  const flat = guide.replace(/\s+/g, ' '), b = api.paths[EP].post.requestBody.content['application/json'].schema
  check('the guide prints the table\'s row for an order', guide.includes('| limit order | the vault | "0" | `depositShape(...)`'))
  for (const [k, text] of Object.entries(ORDER_NOTES)) check(`the guide carries the order's note "${k}" word for word`, flat.includes(text))
  const F = (await import('node:fs')).readFileSync(here('api/v1/build/limit-order.js'), 'utf8')
  check('the order body: eight fields, two more that come together, nothing else', b.additionalProperties === false && b.required.join() === 'address,poolId,side,amount,widthBps,closeOnFill,expirySeconds,stake' && Object.keys(b.properties).join() === b.required.join() + ',stopTick,stopSlippageBps' && b.dependentRequired.stopTick.join() === 'stopSlippageBps' && b.dependentRequired.stopSlippageBps.join() === 'stopTick' && Object.keys(b.properties).every((k) => F.includes(k)))
  check('the guide gives the expiry\'s limits', flat.includes(`(0 for none, else ${MIN_EXPIRY_S} to ${MAX_EXPIRY_S}, counted from the block's time)`) && b.properties.expirySeconds.oneOf[0].maximum === MAX_EXPIRY_S)
  check('the guide says a narrow order can pay less than the price now, by the arithmetic of the two fees', flat.includes('any width under about 400 (4%)') && 0.99 * 0.99 * 1.0001 ** 190 < 1 && 0.99 * 0.99 * 1.0001 ** 205 > 1)
  check('the guide says the price is not chosen, and what becomes of an order nobody settles', flat.includes('You do not choose the price. The vault starts the range at the first whole tick spacing past both the pool\'s price and its five-minute average') && 1.0001 ** 2000 > 1.2 && /eight fields/.test(api.paths[EP].post.responses['400'].description) && flat.includes('an order with `closeOnFill` false and `expirySeconds` 0, which nothing settles when it fills'))
  const s = schemaOf(EP, 'post').properties.summary.properties, code = readFileSync(here('lib/limit_build.js'), 'utf8').match(/summary: \{ forecast[\s\S]*?, notes \},/)[0]
  for (const k of Object.keys(s)) check(`the order's answer and the guide have the field ${k}`, new RegExp(`\\b${k}\\b`).test(code) && (['forecast', 'poolId', 'pool'].includes(k) || guide.includes('`' + k + '`')), k)
}
check('no refusal of a build that takes a shape says it takes only a band or an order', ['harvest', 'claim', 'staking'].every((p) => !/plain band|limit order/.test(api.paths['/api/v1/build/' + p].post.responses['422'].description)) && /plain band, curve or bid-ask/.test(api.paths['/api/v1/build/update-parameters'].post.responses['422'].description))
// a curve and a bid-ask: the table's row, the notes word for word, the body, and the fields of a real answer
{
  const { SHAPE_NOTES } = await import('./lib/shape_build.js'), { SHAPE_SETTINGS_NOTES } = await import('./lib/settings_build.js'), { CURVE_WEIGHTS } = await import('./lib/ticks.js'), { MAX_WIDTH_BPS } = await import('./lib/build.js'), EP = '/api/v1/build/shape'
  const flat = guide.replace(/\s+/g, ' '), b = api.paths[EP].post.requestBody.content['application/json'].schema
  check('the guide prints the table\'s row for a shape', guide.includes('| curve or bid-ask | the vault | "0" | `depositShape(...)`'))
  for (const [k, text] of [...Object.entries(SHAPE_NOTES), ...Object.entries(SHAPE_SETTINGS_NOTES)]) check(`the guide carries the shape's note "${k}" word for word`, flat.includes(text))
  const F = readFileSync(here('api/v1/build/shape.js'), 'utf8')
  check('the shape body: nine fields and shells, nothing else', b.additionalProperties === false && b.required.join() === 'address,poolId,shape,amount0,amount1,widthBps,delaySeconds,autoRebalance,stake' && Object.keys(b.properties).sort().join() === [...b.required, 'shells'].sort().join() && Object.keys(b.properties).every((k) => F.includes(k + ':')) && /nine fields/.test(api.paths[EP].post.responses['400'].description) && flat.includes('exactly these nine fields') && flat.includes('For a curve a tenth: `shells`, from 1 to 4'))
  check('the guide\'s widest core of a curve of four is the arithmetic', flat.includes(`so a curve of 4 can have a core of ${MAX_WIDTH_BPS / 8} at most`) && flat.includes(`must be at most ${MAX_WIDTH_BPS}`) && Object.keys(CURVE_WEIGHTS).length === 4)
  const s = schemaOf(EP, 'post').properties.summary.properties, code = readFileSync(here('lib/shape_build.js'), 'utf8').match(/summary: \{ forecast[\s\S]*?, notes \},/)[0]
  for (const k of Object.keys(s)) check(`the shape's answer and the guide have the field ${k}`, new RegExp(`\\b${k}\\b`).test(code) && (['forecast', 'poolId', 'pool'].includes(k) || guide.includes('`' + k + '`')), k)
  check('the 25 dollars, 0.01 ETH and 1% are the code\'s', flat.includes('the ranges together would take under 25 dollars') && flat.includes('would cost more than 1% of the position at this block\'s gas fee; a gas tank under 0.01 ETH'))
  check('a range\'s share is in the positions schema and the guide', Q.properties.positions.oneOf[0].items.properties.ranges.oneOf[0].items.properties.weightBps !== undefined && flat.includes('`weightBps` is the vault\'s own setting for a range, not what the range holds') && flat.includes('A new bid-ask always has 5000 and 5000, whatever each side was given') && !/share of the money|equal money/.test(guide + JSON.stringify(api)))
}
check('the guide and every build body say the zero address is refused', guide.includes('The zero address is refused (HTTP\n400).') && Object.entries(api.paths).filter(([k]) => k.includes('/build/')).every(([, v]) => /zero address is refused/.test(v.post.requestBody.content['application/json'].schema.properties.address.description)))
check('the request body allows the address and nothing else', api.paths['/api/v1/positions'].post.requestBody.content['application/json'].schema.additionalProperties === false)
{
  // depth and the dollar value: the figures the code serves, and what they are not
  const d = await import('./lib/depth.js')
  const flat = guide.replace(/\s+/g, ' ')
  const D = api.paths['/api/v1/depth'].get.responses['200'].content['application/json'].schema
  check('the depth schema names the answer\'s parts and its three constants', D.required.join() === 'chainId,chain,moveTicks,averageSeconds,minPriceDepthUsd,tokens,pools' && D.properties.moveTicks.const === d.MOVE_TICKS && D.properties.averageSeconds.const === d.WINDOW_S && D.properties.minPriceDepthUsd.const === Number(d.MIN_REF_USD))
  check('the guide gives the same three figures and the drift limit', guide.includes(`\`moveTicks\`: ${d.MOVE_TICKS}, a price move of 5%`) && guide.includes(`\`averageSeconds\`: ${d.WINDOW_S}`) && guide.includes(`\`minPriceDepthUsd\`: ${d.MIN_REF_USD}`) && flat.includes(`more than ${d.DRIFT_TICKS} ticks (about 2%) from its own average`) && flat.includes('at least 1,000 dollars to move 5%'))
  check('the three reasons are the code\'s', D.properties.pools.items.properties.reason.enum.every((r) => guide.includes(`"${r}"`)) && D.properties.pools.items.properties.reason.enum.join() === 'pool unread,price unread,no price')
  check('the guide names the hubs in the code\'s order', flat.includes('its deepest pool with USDG, WETH or UP') && flat.includes('WETH itself is priced only through USDG, and UP only through USDG or WETH.') && d.listHubs().length === 3)
  check('the guide says what depth is not', flat.includes('These figures are data, not a valuation: do not trade, lend or settle on them.') && flat.includes('can be withdrawn in the next block') && flat.includes('Liquidity lent for one block can also decide which pool a token is priced through.') && flat.includes('Nothing here ranks pools, and no build of this API reads these figures.') && guide.includes(`kept for up to a minute`) && d.KEEP_MS === 60_000)
  check('valueUsd and prices are in the positions schema and the guide', Q.required.includes('prices') && Q.properties.positions.oneOf[0].items.properties.valueUsd !== undefined && guide.includes('`valueUsd` on such a position') && flat.includes('is not IBEX\'s bookkeeping (`money` is) and not what a withdrawal would pay') && flat.includes('more than 200 ticks from its own five-minute average'))
  check('the guide does not tie valueUsd to the keeper\'s line', !/valueUsd[^.]*20 dollars/.test(flat))
}
{
  // the bare address is a static front page (owner, 2026-12-14); nothing is redirected or rewritten
  const v = JSON.parse(readFileSync(here('vercel.json'), 'utf8'))
  check('vercel.json: no redirect, rewrite, route or header', v.redirects === undefined && v.rewrites === undefined && v.routes === undefined && v.headers === undefined)
  check('vercel.json: the functions keep their 30-second limit', JSON.stringify(v.functions) === JSON.stringify({ 'api/**/*.js': { maxDuration: 30 } }) && Object.keys(v).join() === 'functions')
  // the front page: static, no script, nothing loaded from elsewhere, links to the guide, the OpenAPI file, the Docs and the source
  const front = readFileSync(here('public/index.html'), 'utf8')
  const hrefs = [...front.matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1])
  check('front page: no script, no frame, no form, no inline handler', !/<script|<iframe|<form|<object|<embed|\son[a-z]+=/i.test(front))
  check('front page: every link is our own', hrefs.every((h) => h.startsWith('/') || h.startsWith('https://ibex.farm') || h.startsWith('https://github.com/IBEX-cmd/IBEX')))
  check('front page: nothing is loaded from another host', !/@import|url\(|<link[^>]+href="https?:/i.test(front))
  check('front page: links the guide, the OpenAPI file, the Docs and the source', ['/llms.txt', '/openapi.json', 'https://ibex.farm/#/docs/agents', 'https://github.com/IBEX-cmd/IBEX/tree/main/agent-api'].every((h) => hrefs.includes(h)))
  check('front page: states the rate and that it never signs', front.includes('One IP address can make 30 requests a minute.') && front.includes('It never signs and never sends.') && front.includes('holds no key'))
}
// /api/read: the address for a reseller. The three read endpoints, each the very function of /api/v1, and the
// link endpoint, which answers a link to ibex.farm and never a transaction. Nothing else.
check('api/ holds v1 and read, nothing else', readdirSync(here('api/')).sort().join() === 'read,v1')
// mcp.js is the MCP server: read-only too, held by mcp.test.mjs (it imports no builder). It is JSON-RPC, not an
// endpoint of the OpenAPI file.
check('/api/read holds exactly pools, positions, depth, link and mcp, no folder', readdirSync(here('api/read/'), { recursive: true }).map(String).sort().join() === 'depth.js,link.js,mcp.js,pools.js,positions.js')
check('the OpenAPI file does not name the MCP address', !JSON.stringify(api).includes('/api/read/mcp'))
for (const f of ['pools', 'positions', 'depth']) {
  const r = (await import(`./api/read/${f}.js`)).default, v = (await import(`./api/v1/${f}.js`)).default
  check(`/api/read/${f} is the function of /api/v1/${f}`, typeof r === 'function' && r === v)
}
{
  // the link endpoint imports no builder and no chain reader, and the guide carries the owner's paragraph
  const src = readFileSync(here('api/read/link.js'), 'utf8') + readFileSync(here('lib/link.js'), 'utf8')
  const imports = [...src.matchAll(/from '([^']+)'/g)].map((m) => m[1].split('/').pop()).sort().join()
  check('/api/read/link imports the handler, the pool list and the chain id, nothing else', imports === 'addresses.js,handler.js,link.js,pools.js', imports)
  const L = api.paths['/api/read/link']
  check('the OpenAPI file: link is POST only, five fields and no other', Object.keys(L).join() === 'post' && L.post.requestBody.content['application/json'].schema.additionalProperties === false
    && L.post.requestBody.content['application/json'].schema.required.join() === 'poolId,amount0,amount1,widthBps,delaySeconds')
  check('the OpenAPI file: the link answer is the chain id and the link', Object.keys(L.post.responses['200'].content['application/json'].schema.properties).join() === 'chainId,link')
  const flat = guide.replace(/\s+/g, ' ')
  check('the guide carries the owner\'s paragraph on links', flat.includes('give them a link to IBEX\'s own form: ask `POST /api/read/link` for it') && flat.includes('It only types: the person sees the normal form, with every check, and signs in their own wallet.')
    && flat.includes('A link from IBEX starts with `https://ibex.farm/`; one that does not is not ours.') && flat.includes('`https://ibex.farm/#/positions/<address>`'))
}
check('the guide says the link answer is not a chain read', guide.includes('- Every answer except the link is read from the chain at one block and says which:'))
{
  // the MCP server, named in public since 2026-12-15 (the owner's approved wording, three texts)
  const flatGuide = guide.replace(/\s+/g, ' '), front = readFileSync(here('public/index.html'), 'utf8').replace(/\s+/g, ' ')
  // the knowledge base, named in the owner's text (2026-12-15); the names are the server's own list
  const { KB_NAMES } = await import('./lib/mcp.js')
  check('the guide\'s knowledge base section is the owner\'s text, with the server\'s names', flatGuide.includes('## Knowledge base Eleven fixed texts explain how IBEX works: ' + KB_NAMES.map((x) => '`' + x + '`').join(', ') + '. Each is at `https://api.ibex.farm/kb/<name>.md`, and over MCP as the resource `ibex://kb/<name>`. They explain; they are not advice. They hold no live figure: read those from the endpoints above. ## What this API is not') && KB_NAMES.length === 11)
  check('the front page says the texts exist, in the owner\'s sentence', front.includes('<p> It also has short fixed texts that explain how IBEX works, for an agent to read before it answers a person. </p>'))
  check('the guide\'s MCP section is the owner\'s text', flatGuide.includes('## MCP `POST https://api.ibex.farm/api/read/mcp` is an MCP server (Streamable HTTP, JSON answers, no sign-in, no session). It is read-only. Tools: `ibex_pools`, `ibex_depth`, `ibex_positions`, `ibex_deposit_link`. Resource: this guide, as `ibex://guide`. It never builds a transaction: to act, a person opens the link and signs on ibex.farm, or a program uses the build endpoints above. ## Knowledge base'))
  check('the front page names the MCP address in the owner\'s text, and does not link it', front.includes('AI apps that take custom connectors, such as ChatGPT, can connect to IBEX directly: add <code>https://api.ibex.farm/api/read/mcp</code> as an MCP server, with no sign-in. That connection only reads, and makes links to ibex.farm&apos;s own deposit form. It cannot build, sign or send a transaction.') && !front.includes('href="/api/read/mcp') && !front.includes('href="https://api.ibex.farm/api/read/mcp'))
  const { TOOLS } = await import('./lib/mcp.js')
  check('the guide names exactly the tools the server has', TOOLS.map((x) => '`' + x.name + '`').join(', ') === '`ibex_pools`, `ibex_depth`, `ibex_positions`, `ibex_deposit_link`')
}
check('the front page says the API can give a link to the site\'s own form', readFileSync(here('public/index.html'), 'utf8').replace(/\s+/g, ' ').includes('It can also give an agent a link to ibex.farm&apos;s own deposit form, already filled in, for a person to check and sign themselves.'))
console.log(fails ? `${fails} of ${n} checks FAILED` : `ALL ${n} CHECKS PASSED`)
process.exit(fails ? 1 : 0)
