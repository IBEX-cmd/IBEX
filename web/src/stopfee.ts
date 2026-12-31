/** A stop's allowance against the pool's swap fee, on the up. exchange and Uniswap V3 (the Auditor's LOW of
 *  2026-12-26). The vault's least for a stop's sale is the amount's worth less the allowance, and the sale pays the
 *  pool's swap fee: an allowance that is not MORE than that fee can never be met, so such a stop never fires. The
 *  vault takes it all the same (0.1% to 10%), and the site said nothing; the agent API has refused it from its
 *  first day (agent-api/lib/stop_build.js). On Uniswap V4 the form's own box says what a sale would cost today,
 *  Uniswap's part included, so this rule is not used there.
 *
 *  Pure, with no imports, so the build's test reads it directly (as listfee.ts). */

/** the pool's swap fee as the page knows it: hundredths of a bip, 'unread' when its read failed, null while it loads */
export type PoolFee = number | 'unread' | null

/** the owner's approved wording (2026-12-26): a change to it needs his approval again */
export const feeUnreadText = "The pool's swap fee could not be read just now. Try again in a minute."   // on the card: press Back, then open it again
export const underFeeText = (feePips: number): string =>
  `The allowance must be more than the pool's swap fee (${feePips / 10_000}%), or the sale could never go through.`

/** Why this allowance cannot be saved, or null when it can. '' = the fee is still loading: nothing to say yet,
 *  and nothing is saved until it is known. */
export function allowanceUnderFee(bps: number, fee: PoolFee): string | null {
  if (fee === null) return ''
  if (fee === 'unread' || !Number.isFinite(fee) || fee < 0) return feeUnreadText
  return bps * 100 <= fee ? underFeeText(fee) : null
}

/** A panic sell as a percentage under the band and as a price, each from the other (the owner, 2026-12-31: the
 *  expert form and the card gave the price alone). `edge` is the band's lower edge as the page shows prices, with
 *  one tick spacing to spare, the same edge the easy form's "% under the band" has always been counted from. */
export function pctUnder(edge: number | null, price: number): number | null {
  if (edge == null || !Number.isFinite(edge) || edge <= 0 || !Number.isFinite(price) || price <= 0) return null
  return (1 - price / edge) * 100
}
export function priceUnder(edge: number | null, pct: number): number | null {
  if (edge == null || !Number.isFinite(edge) || edge <= 0 || !Number.isFinite(pct) || pct <= 0 || pct >= 100) return null
  return edge * (1 - pct / 100)
}
/** the percentage as the page writes it: one decimal, none when it is whole; '' when there is nothing to say
 *  (no edge, or a price that is not under the band) */
export function pctText(pct: number | null): string {
  if (pct == null || !Number.isFinite(pct) || pct <= 0 || pct >= 100) return ''
  const r = Math.round(pct * 10) / 10
  return r <= 0 || r >= 100 ? '' : String(r)
}
/** what the percentage box is taken as: digits and a point; a comma is read as a point, a % sign and spaces go */
export const cleanPct = (s: string): string => s.trim().replace(',', '.').replace(/[^0-9.]/g, '')
/** the price a typed percentage gives: 1 to 90 only (easy mode's rule), and only with the band's edge known.
 *  null otherwise, and the caller then EMPTIES the price: a percentage that gave nothing must never leave an
 *  earlier price armed beside it (the Checker's LOW, 2026-12-31). */
export function pctToPrice(edge: number | null, typed: string): number | null {
  const n = Number(typed)
  if (typed === '' || !Number.isFinite(n) || n < 1 || n > 90) return null
  return priceUnder(edge, n)
}
/** whether a typed percentage is one the form can use at all (so that "not loaded yet" and "out of range" differ) */
export const pctInRange = (typed: string): boolean => { const n = Number(typed); return typed !== '' && Number.isFinite(n) && n >= 1 && n <= 90 }

/** A typed price as the forms keep it. A comma is read as a decimal point ("0,05"), EXCEPT a comma followed by
 *  exactly three digits ("1,500", "1,511.62"): that is how the page itself writes a thousands separator, so it is
 *  not guessed at. Such text is kept as typed, is not a number, and the form refuses it (the Checker's LOW,
 *  2026-12-31: "1,500" read as 1.5 would sign a stop that is in effect none). */
export const plainPrice = (s: string): string => {
  const t = s.trim()
  return thousandsComma(t) ? t : t.replace(',', '.')
}
/** A price typed with the page's own thousands comma (a comma followed by exactly three digits): not a number here. */
export const thousandsComma = (s: string): boolean => /,\d{3}(?!\d)/.test(s.trim())
/** What a price box says when it holds one (the owner's approved sentence, 2026-12-31): "Enter … as a price" did
 *  not say that the comma was the trouble. */
export const COMMA_LINE = 'Write the price without a thousands comma, for example 1500.'
/** The number a price box holds. The box keeps the text AS TYPED (a box that rewrote "1," to "1." at each key
 *  lost the comma before the three digits came, and read 1,500 as 1.5: the Checker's LOW, 2026-12-31), and every
 *  use of it as a number goes through here: the tick, the percentage beside it, the price written under the form.
 *  NaN for an empty box, for a thousands comma and for anything that is not a number. */
export const readPrice = (s: string): number => { const t = plainPrice(s); return t === '' ? NaN : Number(t) }
