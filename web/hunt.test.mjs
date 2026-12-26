// Top fee pools (src/hunt.ts) against docs/design_hunt.md 3.1 to 3.3, and the symbol rule against the box's
// (scripts/hunt.py bare, folded, borrowed; tests/unit_hunt.py uses the same cases).
// Run: `node hunt.test.mjs` (Node 23.6+ reads the .ts directly). Part of `npm run build`. Made-up addresses only.
import assert from 'node:assert/strict'
if (!process.features?.typescript) { console.log('hunt: SKIPPED, this Node does not read .ts files'); process.exit(0) }
const { shareShown, bareSymbol, foldedSymbol, symbolAllowed, knownNames, borrowedName, parseListLink, readHuntFile, showable, rowName, HUNT_FRESH_S, HUNT_MAX_ROWS } = await import('./src/hunt.ts')

let checks = 0
const eq = (got, want, what) => { checks++; assert.deepEqual(got, want, what) }
const A = (n) => '0x' + n.toString(16).padStart(40, '0')

// the symbol rule, both ways
eq(bareSymbol('gld.'), 'GLD', 'bare strips and upper-cases')
eq(bareSymbol('$UP'), 'UP', 'bare strips a dollar sign')
eq(foldedSymbol('lBEX'), 'IBEX', 'l folds to I')
eq(foldedSymbol('1BEX'), 'IBEX', '1 folds to I')
eq(foldedSymbol('W0RLD'), 'WORID', '0 folds to O and L to I')
const known = knownNames([[A(1), 'GLD'], [A(2), 'IBEX'], [A(3), 'USDG']], ['ETH'])
for (const s of ['GLD', 'gld', 'gld.', 'G-LD', 'Gld', 'GlD', 'G1D', 'lBEX', '1BEX', 'ibex', 'USDG', 'eth', 'ETH.'])
  eq(borrowedName(s, A(99), known), true, `borrowed from another address: ${s}`)
eq(borrowedName('GLD', A(1), known), false, 'a known token at its own address is not borrowed')
eq(borrowedName('GLD', A(1).toUpperCase().replace('0X', '0x'), known), false, 'the address is compared without case')
for (const s of ['GOLD', 'NET', 'MRNA', 'CLAWDE']) eq(borrowedName(s, A(99), known), false, `not borrowed: ${s}`)
for (const s of ['GLD', 'a.b-c', 'X'.repeat(16)]) eq(symbolAllowed(s), true, `allowed: ${s}`)
for (const s of ['', 'X'.repeat(17), 'Ｇld', 'WETH ', 'A/B', '$UP', 'GLⅮ', null, 5]) eq(symbolAllowed(s), false, `refused: ${String(s)}`)

// the prefill link: a 20-byte address only
eq(parseListLink(`#/list/${A(7)}`), A(7), 'an address')
for (const h of ['#/list', '#/list/', `#/list/${A(7)}x`, `#/list/${'0x' + 'ab'.repeat(32)}`, `#/list/${A(7)}?a=1`, `#/lists/${A(7)}`, '#/list/0xZZ'])
  eq(parseListLink(h), null, `not a list link: ${h}`)

// the file
const now = 2_000_000_000
const row = (n, over = {}) => ({
  pool: A(100 + n), venue: 'uni', fee: 3000,
  tokens: [{ address: A(3), symbol: 'USDG', known: true }, { address: A(200 + n), symbol: `TOK${n}`, known: false }],
  feesDay: 100 - n, goodDays: 6, daysMeasured: 7, twoDay: false, volume24h: 40000, liquidityUsd: 90000,
  liquidityHubOnly: false, liquidityOwnPrice: false, feesShareOfLiquidity: 0.0011, depthUsd: 5000, probeDate: '2026-12-25', ...over,
})
const file = (pools, at = now - 3600) => ({ generatedAt: at, date: '2026-12-25', venues: ['up', 'uni'], pools })
const ok = readHuntFile(file([row(1), row(2)]), now)
eq(ok.state, 'ok', 'a good file')
eq(ok.rows.length, 2, 'both rows')
eq(ok.rows[0].tokens[1].symbol, 'TOK1', 'the token as the box named it')
eq(readHuntFile(file([]), now), { state: 'ok', generatedAt: now - 3600, rows: [] }, 'an empty list is a list')
eq(readHuntFile(file([row(1)], now - HUNT_FRESH_S - 1), now).state, 'stale', 'older than 36 hours')
eq(readHuntFile(file([row(1)], now - HUNT_FRESH_S), now).state, 'ok', 'exactly 36 hours')
eq(readHuntFile(file([row(1)], now + 3600), now).state, 'bad', 'from the future')
// the share of liquidity is shown only where both sides were priced
eq(shareShown(readHuntFile(file([row(1)]), now).rows[0]), 0.0011, 'both sides priced: the share is shown')
eq(shareShown(readHuntFile(file([row(1, { liquidityHubOnly: true })]), now).rows[0]), null, 'one side priced: no share')
eq(shareShown(readHuntFile(file([row(1, { feesShareOfLiquidity: null })]), now).rows[0]), null, 'an unread share stays unread')
// valued at the pool's own price: the share is shown, the row is marked; a row with both flags is the old estimate
{
  const own = readHuntFile(file([row(1, { liquidityOwnPrice: true })]), now).rows[0]
  eq([own.liquidityOwnPrice, own.liquidityHubOnly, shareShown(own)], [true, false, 0.0011], 'own price: marked, the share shown')
  const both = readHuntFile(file([row(1, { liquidityOwnPrice: true, liquidityHubOnly: true })]), now).rows[0]
  eq([both.liquidityOwnPrice, both.liquidityHubOnly, shareShown(both)], [false, true, null], 'both flags: the estimate, no share')
  const old = { ...row(1) }; delete old.liquidityOwnPrice
  eq(readHuntFile(file([old]), now).rows[0].liquidityOwnPrice, false, 'a file from before the flag: not marked')
}
// the page's chain: a file that names another chain is not shown, one that names this chain or none is
eq(readHuntFile({ ...file([row(1)]), chain: 4663 }, now, 4663).state, 'ok', "this chain's file")
eq(readHuntFile({ ...file([row(1)]), chain: 1 }, now, 4663).state, 'bad', "another chain's file")
eq(readHuntFile(file([row(1)]), now, 4663).state, 'ok', 'a file that names no chain')
for (const d of [null, 5, 'x', {}, { generatedAt: now, pools: 'x' }, { generatedAt: 'x', pools: [] }])
  eq(readHuntFile(d, now).state, 'bad', `not a file: ${JSON.stringify(d)}`)
eq(readHuntFile(file(Array.from({ length: HUNT_MAX_ROWS + 1 }, (_, i) => row(i))), now).state, 'bad', 'more than 20 rows')
eq(readHuntFile(file(Array.from({ length: HUNT_MAX_ROWS }, (_, i) => row(i))), now).state, 'ok', '20 rows')
const bads = {
  'pool not an address': { pool: '0x12' }, 'venue v4': { venue: 'v4' }, 'fee 0': { fee: 0 }, 'fee negative': { fee: -1 },
  'one token': { tokens: [{ address: A(3), symbol: 'USDG' }] },
  'a token without an address': { tokens: [{ address: 'x', symbol: 'USDG' }, { address: A(5), symbol: 'B' }] },
  'a symbol outside the alphabet': { tokens: [{ address: A(3), symbol: 'USDG' }, { address: A(5), symbol: 'Ｇld' }] },
  'the same token twice': { tokens: [{ address: A(3), symbol: 'USDG' }, { address: A(3), symbol: 'USDG' }] },
  'fees 0': { feesDay: 0 }, 'fees not a number': { feesDay: 'x' }, 'fees infinite': { feesDay: Infinity },
  'volume a string': { volume24h: '5' }, 'depth missing': { depthUsd: undefined },
}
for (const [what, over] of Object.entries(bads)) eq(readHuntFile(file([row(1), row(2, over)]), now).state, 'bad', `a bad row makes a bad file: ${what}`)
eq(readHuntFile(file([row(1), row(1)]), now).state, 'bad', 'the same pool twice')
eq(readHuntFile(file([row(1, { volume24h: null, liquidityUsd: null, feesShareOfLiquidity: null })]), now).rows[0].volume24h, null, 'unread figures may be null')

// the site's own checks
const k = knownNames([[A(3), 'USDG'], [A(1), 'GLD']])
const rs = readHuntFile(file([row(1), row(2), row(3, { tokens: [{ address: A(3), symbol: 'USDG' }, { address: A(9), symbol: 'Gld' }] })]), now).rows
eq(showable(rs, new Set(), k).map((r) => r.pool), [A(101), A(102)], 'a row with a borrowed name is not shown')
eq(showable(rs, new Set([A(101).toUpperCase().replace('0X', '0x').toLowerCase()]), k).map((r) => r.pool), [A(102)], 'a listed pool is not shown')
eq(rowName({ address: A(3), symbol: 'usdg-fake', known: false }, k), { symbol: 'USDG', own: false }, 'a known token shows the site\'s symbol')
eq(rowName({ address: A(55), symbol: 'TOK', known: true }, k), { symbol: 'TOK', own: true }, 'a token the site does not know shows its own name, marked')

// ── the page's own text (HotPools.tsx, ibex.css): what a figure's mark means, and where the footnote shows ──────
{
  const { readFileSync } = await import('node:fs')
  const page = readFileSync(new URL('./src/HotPools.tsx', import.meta.url), 'utf8')
  const css = readFileSync(new URL('./src/ibex.css', import.meta.url), 'utf8')
  const lp = readFileSync(new URL('./src/ListPool.tsx', import.meta.url), 'utf8')
  const has = (text, part, what) => { checks++; assert.ok(text.includes(part), what) }
  // the liquidity's star and its footnote: the approved sentence, shown exactly when a shown row has the star, and
  // only where the Liquidity column itself is shown
  has(page, "{fmtUsd(r.liquidityUsd)}{r.liquidityHubOnly || r.liquidityOwnPrice ? '*' : ''}", 'an estimated or own-priced liquidity carries no star')
  has(page, `      <span className="pcell pnum pwide" title={r.liquidityHubOnly ?`, 'the Liquidity figure is not hidden with its column, where its footnote is')
  has(page, `        {rows.some((r) => r.liquidityOwnPrice) && (
          <div className="pempty dim hotnote pwide">
            * IBEX has no outside price for this pool&apos;s other token: it is valued at this pool&apos;s own price.
          </div>
        )}`, "the own-price footnote, its condition or its wording changed, or it shows where the Liquidity column does not")
  // the listing form: the tick names the amount, an up. pool's line names its fee
  has(lp, "and I understand the {terms.fee > 0n ? `${fmtEth(terms.fee)} ETH ` : ''}fee is not refunded", 'the tick no longer names the fee')
  has(lp, "...(hit.venue === 'up' ? { upFee: Number(fee.result) } : {})", "the lookup no longer carries an up. pool's fee")
  has(page, `        {rows.some((r) => r.twoDay) && (
          <div className="pempty dim hotnote">
            † The newest daily reading behind this figure covers two days, counted as one day&apos;s average: one daily reading was missed.
          </div>
        )}`, "the dagger's footnote, its condition or its wording changed, or it is hidden where the dagger shows")
  has(page, "v >= 999.5e6 ? '>$1B' : v >= 999_500 ?", 'a huge liquidity is no longer printed in a bounded form')
  has(lp, "` · tick spacing ${found.key}${found.upFee != null ? ` · fee ${found.upFee / 10000}%` : ''}`", "an up. pool's line no longer names its fee")
  has(page, `        {rows.some((r) => r.liquidityHubOnly) && (
          <div className="pempty dim hotnote pwide">
            * IBEX has no price for this pool&apos;s other token: the figure is twice the side it can price, and can be
            far from the pool&apos;s real size.
          </div>
        )}`, "the footnote, its condition or its wording changed, or it shows where the Liquidity column does not")
  has(page, '<span className="pth pwide">Liquidity</span>', 'the Liquidity heading is no longer hidden with its column')
  has(css, '.pwide, .pchart, .phead > span { display: none; }', 'the rule that hides the wide columns on a phone changed')
  // the fees' own mark is not the star
  has(page, "{fmtUsd(r.feesDay)}{r.twoDay ? '†' : ''}", 'a two-day fees figure carries the star, which is the liquidity\'s')
  checks++; assert.equal(page.split("'*'").length - 1, 1, 'a second figure carries the star')
  // a phone: the two headings stay on this page, and a typed link brings its field into view
  has(css, '.prow.phead.hotrow > span:nth-child(-n+2) { display: inline; }', 'on a phone the fees figure has no heading')
  has(css, '.pempty.hotnote { padding-bottom: 0; }', 'the footnote\'s spacing rule is lost or too weak')
  has(lp, "useEffect(() => { if (linked > 0 && formShown) field.current?.scrollIntoView({ block: 'center' }) }, [linked, formShown])", 'a typed link no longer brings its field into view')
  has(lp, '<input ref={field} className="addr"', 'the field is not the one brought into view')
}
console.log(`hunt: ${checks} checks passed`)
