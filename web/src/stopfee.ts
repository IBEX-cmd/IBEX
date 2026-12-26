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
