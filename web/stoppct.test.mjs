// The panic sell's percentage and price, each from the other (src/stopfee.ts): pure, read directly.
import assert from 'node:assert/strict'
import { cleanPct, pctInRange, plainPrice, pctToPrice, pctUnder, priceUnder, pctText, readPrice } from './src/stopfee.ts'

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
console.log('stoppct: ok')
