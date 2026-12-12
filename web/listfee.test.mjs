// The listing page's fee rules (src/listfee.ts) against docs/design_no_fee_pools.md section 4.
// Run: `node listfee.test.mjs` (Node 23.6+ reads the .ts directly). Part of `npm run build`.
import assert from 'node:assert/strict'
if (!process.features?.typescript) { console.log('listfee: SKIPPED, this Node does not read .ts files'); process.exit(0) }
const { feeRefusal, feeGrowthSlots, NO_FEE, NOT_PAID_YET, V4_DYNAMIC_FEE } = await import('./src/listfee.ts')

let checks = 0
const eq = (got, want, what) => { checks++; assert.equal(got, want, what) }

// rule 1 on Uniswap V3 and up.: the pool's own fee()
eq(feeRefusal({ fee: 3000 }), null, 'a V3 or up. pool with a fee may be listed')
eq(feeRefusal({ fee: 0 }), NO_FEE, 'a V3 or up. pool whose fee reads 0 is refused')
eq(feeRefusal({ fee: V4_DYNAMIC_FEE }), null, 'off V4 the dynamic flag is only a large number, and no pool reads it')
eq(feeRefusal({ fee: NaN }), NO_FEE, 'a fee that is not a number is never a pass')

// rule 1 on Uniswap V4: the key's fee
eq(feeRefusal({ fee: 500, v4: true }), null, 'a V4 pool with a fixed fee and no hook may be listed')
eq(feeRefusal({ fee: 0, v4: true }), NO_FEE, 'a V4 pool with a fixed fee of 0 is refused')
eq(feeRefusal({ fee: 0, v4: true, hooked: true, growth: [5n, 0n] }), NO_FEE, 'a fixed fee of 0 is refused with a hook too, whatever was paid')

// rule 2: any hook, whatever the fee
eq(feeRefusal({ fee: V4_DYNAMIC_FEE, v4: true, hooked: true, growth: [0n, 0n] }), NOT_PAID_YET, 'a hook-set fee that has paid nothing yet is refused')
eq(feeRefusal({ fee: V4_DYNAMIC_FEE, v4: true, hooked: true, growth: [0n, 1n] }), null, 'a hook-set fee that has paid once may be listed')
eq(feeRefusal({ fee: 3000, v4: true, hooked: true, growth: [0n, 0n] }), NOT_PAID_YET, 'a fixed fee with a hook is asked rule 2 as well')
eq(feeRefusal({ fee: 3000, v4: true, hooked: true, growth: [7n, 0n] }), null, 'a fixed fee with a hook that has paid may be listed')
eq(feeRefusal({ fee: V4_DYNAMIC_FEE, v4: true, growth: [0n, 0n] }), null, 'a hook-set fee on a key with no hook is not asked rule 2')
checks++; assert.throws(() => feeRefusal({ fee: V4_DYNAMIC_FEE, v4: true, hooked: true }), /needs its fee growth counters/, 'a hooked pool without its counters is an error, never a pass')

// the counters' slots: the two words after the pool's state slot
const s = feeGrowthSlots(0x10n)
eq(s[0], '0x' + '0'.repeat(62) + '11', 'the first counter is the word after the state slot')
eq(s[1], '0x' + '0'.repeat(62) + '12', 'the second counter is the word after that')
eq(feeGrowthSlots((1n << 256n) - 1n)[0], '0x' + '0'.repeat(64), 'a slot at the top of the range wraps, as storage does')

console.log(`listfee: ${checks} checks passed`)
