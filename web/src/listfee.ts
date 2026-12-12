/** The listing page's fee rules (docs/design_no_fee_pools.md, Layer A; the owner's rule of 2026-12-11: a
 *  pool whose liquidity earns no fees is not listed).
 *
 *  Rule 1: the pool's swaps charge a fee: a fee above 0, or on Uniswap V4 a fee its hook sets.
 *  Rule 2: a pool with a hook has paid its liquidity before: one of its two fee growth counters is above 0.
 *
 *  This is the site's refusal only. A pool registered and listed straight on the contracts is not stopped
 *  here (the box's daily fee watch names it), and rule 2 stops a mistake, not a hostile hook.
 *
 *  Pure, with no imports, so `node listfee.test.mjs` reads it directly (as zapout.ts). */

/** decided text (owner, 2026-12-12) */
export const NO_FEE = 'This pool pays nothing to its liquidity. Such a pool cannot be listed.'
/** decided text (owner, 2026-12-12) */
export const NOT_PAID_YET = 'This pool has not paid its liquidity anything yet. It can be listed after it has traded.'

/** a Uniswap V4 key fee of this value means "set by the hook" */
export const V4_DYNAMIC_FEE = 0x800000

/** The refusal for a pool, or null when it may be listed by these two rules.
 *  `fee`: what the pool charges: `fee()` on Uniswap V3 and up., the key's fee on Uniswap V4.
 *  `v4`: the fee is a Uniswap V4 key fee, where V4_DYNAMIC_FEE is not a number but the hook's say.
 *  `growth`: the pool's two fee growth counters; needed only when `hooked`. */
export function feeRefusal(p: { fee: number; v4?: boolean; hooked?: boolean; growth?: readonly [bigint, bigint] }): string | null {
  const hookSets = p.v4 === true && p.fee === V4_DYNAMIC_FEE
  if (!hookSets && !(p.fee > 0)) return NO_FEE
  if (p.hooked) {
    // asked without the counters: the caller's mistake, and never a pass
    if (!p.growth) throw new Error('feeRefusal: a pool with a hook needs its fee growth counters')
    if (p.growth[0] === 0n && p.growth[1] === 0n) return NOT_PAID_YET
  }
  return null
}

/** The two storage slots of a Uniswap V4 pool's fee growth counters in the PoolManager, given the slot of the
 *  pool's state (keccak256(pool id, 6)): the two words after its first. */
export function feeGrowthSlots(stateSlot: bigint): [`0x${string}`, `0x${string}`] {
  const hex = (n: bigint) => `0x${(n & ((1n << 256n) - 1n)).toString(16).padStart(64, '0')}` as `0x${string}`
  return [hex(stateSlot + 1n), hex(stateSlot + 2n)]
}
