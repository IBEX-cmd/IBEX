// The panic sell's percentage and price, each from the other (src/stopfee.ts): pure, read directly.
import assert from 'node:assert/strict'
import { cleanPct, COMMA_LINE, pctInRange, plainPrice, pctToPrice, pctUnder, priceUnder, pctText, readPrice, thousandsComma } from './src/stopfee.ts'

assert.equal(pctText(pctUnder(100, 90)), '10')
assert.equal(pctText(pctUnder(31.0896, 30.1543)), '3')
assert.equal(pctText(pctUnder(1540.77, 1511.62)), '1.9')
assert.equal(priceUnder(100, 10), 90)
assert.ok(Math.abs(priceUnder(1540.77, 1.9) - 1511.49537) < 1e-6)
// each way and back
for (const [edge, pct] of [[100, 10], [0.00001234, 37.5], [31.2, 1], [65000, 89.9]]) {
  assert.ok(Math.abs(pctUnder(edge, priceUnder(edge, pct)) - pct) < 1e-9)
}
// nothing to say: no edge, a price at or above the band's edge, nonsense
assert.equal(pctUnder(null, 5), null)
assert.equal(pctUnder(0, 5), null)
assert.equal(pctUnder(100, 0), null)
assert.equal(pctUnder(100, NaN), null)
assert.equal(pctText(pctUnder(100, 100)), '')
assert.equal(pctText(pctUnder(100, 120)), '')
assert.equal(pctText(null), '')
assert.equal(pctText(0.04), '')        // rounds to nothing: not written as 0
assert.equal(pctText(0.05), '0.1')
assert.equal(priceUnder(100, 0), null)
assert.equal(priceUnder(100, 100), null)
assert.equal(priceUnder(100, -3), null)
assert.equal(priceUnder(null, 10), null)
assert.equal(pctText(99.96), '')      // never written as 100
// the percentage box: what is typed, and the price it gives (null = the caller EMPTIES the price)
assert.equal(cleanPct(' 10% '), '10')
assert.equal(cleanPct('10,5'), '10.5')
assert.equal(cleanPct('abc'), '')
assert.equal(pctToPrice(100, cleanPct('10%')), 90)
assert.ok(Math.abs(pctToPrice(100, cleanPct('10,5')) - 89.5) < 1e-9)
assert.equal(cleanPct('1e2x'), '12')     // the box itself shows what is kept, so nothing is hidden
for (const bad of ['', '0', '0.5', '90.1', '100', '105', '.', '1.2.3']) assert.equal(pctToPrice(100, cleanPct(bad)), null, bad)
assert.equal(pctToPrice(null, '10'), null)   // the pool not read yet: no price, and the form says nothing is set
assert.equal(pctToPrice(0, '10'), null)
assert.equal(pctInRange('10'), true)         // ... and the refusal then says "not loaded yet", not "1 to 90"
assert.equal(pctInRange('100'), false)
assert.equal(pctInRange(''), false)
assert.equal(pctToPrice(100, '1'), 99)
assert.ok(Math.abs(pctToPrice(100, '90') - 10) < 1e-9)

// a typed price: a decimal comma is read, a thousands comma is never guessed at (it stays, is no number, is refused)
assert.equal(plainPrice(' 0,05 '), '0.05')
assert.equal(plainPrice('1511.62'), '1511.62')
assert.equal(plainPrice('1,5'), '1.5')
assert.equal(plainPrice('31,12'), '31.12')
assert.equal(plainPrice('0,0000007843'), '0.0000007843')
for (const amb of ['1,500', '1,511.62', '12,345', '1,000,000', '0,123']) {
  assert.equal(plainPrice(amb), amb, amb)
  assert.ok(Number.isNaN(Number(plainPrice(amb))), `${amb} would be read as a number`)
}
assert.equal(plainPrice('1,5000'), '1.5000')    // four digits after it: a decimal comma

// The forms' own rule, held in their source: a percentage that gives no price empties the price, in both forms,
// and the deposit refuses a percentage that was asked for and set nothing.
import { readFileSync } from 'node:fs'
const ib = readFileSync(new URL('./src/Ibex.tsx', import.meta.url), 'utf8')
assert.ok(ib.includes("setPanicPctX(v === '' ? null : v); setPanicPrice(at != null ? at.toFixed(pricePrecision(at)) : '')"), 'the deposit form keeps an earlier price beside a percentage that gave none')
assert.ok(ib.includes("setStopEdit({ ...stopEdit, pct: v, price: at != null ? at.toFixed(pricePrecision(at)) : '' })"), 'the card keeps an earlier price beside a percentage that gave none')
assert.ok(ib.includes("(panicAuto || panicPrice !== '' || panicPctAsked) && !panicOn"), 'a deposit goes through with a percentage typed and no panic sell set')
assert.ok(ib.includes("const t = stopEdit.price === '' ? null : shownPriceToTick(vp, readPrice(stopEdit.price))"), 'the card reads its price box in another number format')
assert.ok(!/stopEdit\.price\.replace\(\/,\/g/.test(ib) && !ib.includes('price: p.stop ? shownAt('), 'the card fills or reads its price box in the browser\'s own number format')
// The box keeps the text as typed and is read only through readPrice. TYPED KEY BY KEY, as a person does: a box that
// rewrote the text at each key turned "1," into "1." and read 1,500 as 1.5 (the Checker's LOW at f8c7fd1).
const typed = (text) => { let box = ''; for (const ch of text) box = box + ch; return readPrice(box) }   // the box stores what is typed
for (const [text, want] of [['1,500', NaN], ['12,345', NaN], ['1,511.62', NaN], ['1,000,000', NaN], ['0,05', 0.05], ['1,5', 1.5], ['31,12', 31.12], ['1511.62', 1511.62], ['', NaN], ['abc', NaN], ['1.2.3', NaN]])
  assert.ok(Object.is(typed(text), want), `${text} typed is read as ${typed(text)}`)
// and every prefix on the way to 1,500 is either no number or the number those keys spell: never a stale 1.5 at the end
assert.deepEqual(['1', '1,', '1,5', '1,50', '1,500'].map((b) => readPrice(b)), [1, 1, 1.5, 1.5, NaN])
// in the source: no price box rewrites its text, and nothing reads one except through readPrice
assert.ok(ib.includes('onChange={(e) => setStopPrice(e.target.value)}') && ib.includes('setPanicPctX(null); setPanicPrice(e.target.value) }}') && ib.includes('const v = e.target.value; setStopEdit({ ...stopEdit, price: v,'), 'a price box rewrites what is typed')
assert.ok(!/Number\((panicPrice|stopPrice|stopEdit\.price)\)/.test(ib), 'a price box is read as a number without readPrice')
assert.ok(!/set(Stop|Panic)Price\((num|plainPrice)\(/.test(ib))
assert.equal(ib.split('shownPriceToTick(vp, readPrice(').length - 1, 3, 'a tick is taken from a price box another way')
const css = readFileSync(new URL('./src/ibex.css', import.meta.url), 'utf8')
assert.ok(css.includes('.stopedit input.price { width: 11em; }') && !css.includes('.stopedit input:first-of-type'), 'the card\'s price box is no longer the wide one')
// A thousands comma has its own line (the owner's approved sentence), in all three price boxes
assert.equal(COMMA_LINE, 'Write the price without a thousands comma, for example 1500.')
for (const t of ['1,500', ' 12,345 ', '1,511.62']) assert.ok(thousandsComma(t), t)
for (const t of ['0,05', '1,5', '1500', '1,5000', '', 'abc']) assert.ok(!thousandsComma(t), t)
assert.equal(ib.split('thousandsComma(').length - 1, 3, 'a price box says something else about a thousands comma')
assert.ok(ib.includes("(thousandsComma(stopPrice) ? COMMA_LINE : 'Enter the stop as a price')") && ib.includes("(thousandsComma(panicPrice) ? COMMA_LINE : 'Enter the panic sell as a price')") && ib.includes("(thousandsComma(stopEdit.price) ? COMMA_LINE : 'Enter a price')"))

// Expert form: a typed percentage stands and the price follows it (Verify, 2026-12-31: 3% typed, the band widened,
// the price stayed and the form showed 0.1%). The handlers, as the form has them, run on a moving band edge:
{
  let pctX = null, price = ''
  const follow = (edge) => { if (pctX == null) return; const at = pctToPrice(edge, pctX); const want = at != null ? at.toFixed(2) : ''; if (want !== price) price = want }
  const typePct = (edge, v0) => { const v = cleanPct(v0), at = pctToPrice(edge, v); pctX = v === '' ? null : v; price = at != null ? at.toFixed(2) : '' }
  const typePrice = (v) => { pctX = null; price = v }
  const shown = (edge) => pctX ?? pctText(pctUnder(edge, readPrice(price)))
  typePct(1500, '3'); assert.equal(price, '1455.00')
  follow(1400); assert.equal(price, '1358.00', 'the band widened: the price follows the percentage'); assert.equal(shown(1400), '3')
  follow(null); assert.equal(price, '', 'no band edge: no price, and the buttons are off'); follow(1600); assert.equal(price, '1552.00', 'and it comes back with the edge')
  typePct(1600, '95'); assert.equal(price, ''); follow(1500); assert.equal(price, '', 'a percentage outside 1 to 90 never gives a price')
  typePrice('1400'); follow(1300); assert.equal(price, '1400', 'a typed price stands when the band moves'); assert.notEqual(shown(1500), '3')
  typePct(1500, ''); assert.equal(pctX, null); assert.equal(price, '', 'a cleared percentage takes the price with it')
}
// in the source: the effect that follows, no blur that drops the typed percentage, and the percentage cleared with the
// price after a deposit (or the effect would write the price again)
assert.ok(ib.includes("    if (!expert || panicPctX == null) return\n    const at = pctToPrice(panicEdge, panicPctX), want = at != null ? at.toFixed(pricePrecision(at)) : ''\n    if (want !== panicPrice) setPanicPrice(want)\n  }, [expert, panicPctX, panicPrice, panicEdge])"), 'the price no longer follows a typed percentage')
assert.ok(!ib.includes("onBlur={() => { if (panicPrice !== '') setPanicPctX(null) }}"), "the expert form drops a typed percentage when its box loses focus")
assert.ok(ib.includes("      setPanicPctX(null)   // a typed percentage goes with the price it gave, or it would write the price again\n      setPanicPrice('')"))
// every other writer of the price takes the typed percentage away first
assert.ok(ib.includes("onChange={(e) => { setPanicAuto(false); setPanicPctX(null); setPanicPrice(e.target.value) }}") && ib.includes("onClick={() => { setPanicAuto(false); setPanicPctX(null); setPanicPrice(panicSuggestRaw!) }}") && ib.includes("if (panicAuto) { setPanicPctX(null);"))

// A panic sell asked for but not set: one name, the refusal at the press and all three deposit buttons
assert.ok(ib.includes("const panicHeld = stopsHere && shape === STRATEGY_SPOT && (panicAuto || panicPrice !== '' || panicPctAsked) && !panicOn\n"))
assert.ok(ib.includes('    if (panicHeld) {\n      throw new Error(`The panic sell is ticked but not set.'))
assert.equal(ib.split('|| panicHeld || !!busy} onClick={() => submit(').length - 1, 3, 'a deposit button stays on while a panic sell is asked for but not set')
assert.equal(ib.split('onClick={() => submit(').length - 1, 3, 'a deposit button the panic sell does not hold')
// whenever the buttons are held the line under the form says why (the Checker's LOW at 52805c7): every branch of that
// line above "panicOn" covers a held case, the last of them catching what the others leave; and expert mode, which
// has no tick box, drops an easy-mode tick whose percentage sets nothing
{
  const at = ib.indexOf('<span className="dim recnote">\n            {panicWrong ? panicWrong'), end = ib.indexOf(': panicOn ? <>Sells everything back to', at)
  assert.ok(at > 0 && end > at)
  assert.ok(ib.slice(at, end).includes(": panicHeld ? <span className=\"warn\">{panicAuto && !panicPctOk ? 'Enter 1 to 90 — no panic sell is set until then' : 'The pool price has not loaded yet; wait a moment'}</span>\n"), 'a held deposit with no reason under the form')
  assert.ok(ib.includes('useEffect(() => { if (expert && panicAuto && !panicPctOk) setPanicAuto(false) }, [expert, panicAuto, panicPctOk])'))
}

console.log('stoppct: ok')
