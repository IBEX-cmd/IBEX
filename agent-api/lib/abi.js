// The little ABI work the read part needs, written out by hand so the API has no dependency at all: words,
// and Multicall3's aggregate3 in and out. abi.test.mjs holds each against encodings made by Foundry's cast.
// Everything here THROWS on input it does not fully understand: a caller turns that into "unread".
const HEX = /^0x([0-9a-fA-F]{2})*$/
const ADDR = /^0x[0-9a-fA-F]{40}$/
export const AGGREGATE3 = '0x82ad56cb'   // aggregate3((address,bool,bytes)[])

export const isHex = (h) => typeof h === 'string' && HEX.test(h)
export const isAddress = (a) => typeof a === 'string' && ADDR.test(a)

/** One 32-byte word, as 64 hex characters, of a whole number from 0 to 2^256 - 1. */
export function word(n) {
  const v = BigInt(n)
  if (v < 0n || v >= 1n << 256n) throw new Error('word out of range')
  return v.toString(16).padStart(64, '0')
}

/** The calldata of aggregate3 over calls of {to, data}, every one with allowFailure = true. */
export function encodeAggregate3(calls) {
  const parts = calls.map(({ to, data }) => {
    if (!isAddress(to) || !isHex(data)) throw new Error('bad call')
    const body = data.slice(2)
    return to.slice(2).toLowerCase().padStart(64, '0') + word(1) + word(0x60) + word(body.length / 2) + body.padEnd(Math.ceil(body.length / 64) * 64, '0')
  })
  let at = calls.length * 32
  const offsets = parts.map((p) => { const o = word(at); at += p.length / 2; return o })
  return AGGREGATE3 + word(0x20) + word(calls.length) + offsets.join('') + parts.join('')
}

/** aggregate3's answer, (bool success, bytes returnData)[], as [{success, data}]; `n` is how many were asked. */
export function decodeAggregate3(hex, n) {
  if (!isHex(hex)) throw new Error('not hex')
  const b = hex.slice(2)
  const num = (byte) => {
    const w = b.slice(byte * 2, byte * 2 + 64)
    if (w.length !== 64) throw new Error('short answer')
    const v = BigInt('0x' + w)
    if (v > BigInt(b.length)) throw new Error('number past the answer')
    return Number(v)
  }
  if (num(0) !== 0x20 || num(0x20) !== n) throw new Error('not the array that was asked for')
  const base = 0x40
  const out = []
  // only the one layout an honest Multicall3 gives: the items one after another, in order, and nothing after
  let next = n * 32
  for (let i = 0; i < n; i++) {
    if (num(base + i * 32) !== next) throw new Error('unexpected layout')
    const el = base + next
    const flag = num(el)
    if (flag !== 0 && flag !== 1) throw new Error('success is not a boolean')
    if (num(el + 32) !== 0x40) throw new Error('unexpected layout')
    const len = num(el + 64)
    const data = b.slice((el + 96) * 2, (el + 96 + len) * 2)
    if (data.length !== len * 2) throw new Error('short data')
    out.push({ success: flag === 1, data: '0x' + data })
    next += 96 + Math.ceil(len / 32) * 32
  }
  if (b.length !== (base + next) * 2) throw new Error('unexpected length')
  return out
}

/** The i-th 32-byte word of returned data as a BigInt; throws when the data is shorter. */
export function wordAt(data, i) {
  if (!isHex(data)) throw new Error('not hex')
  const w = data.slice(2 + i * 64, 2 + (i + 1) * 64)
  if (w.length !== 64) throw new Error('short data')
  return BigInt('0x' + w)
}

/** A word that must be an address (its top 12 bytes zero), lower case. */
export function addressAt(data, i) {
  const v = wordAt(data, i)
  if (v >> 160n) throw new Error('not an address')
  return '0x' + v.toString(16).padStart(40, '0')
}

/** A word read as a signed 256-bit number. */
export function intAt(data, i) {
  const v = wordAt(data, i)
  return v >> 255n ? v - (1n << 256n) : v
}

/** A word that must be 0 or 1. */
export function boolAt(data, i) {
  const v = wordAt(data, i)
  if (v > 1n) throw new Error('not a boolean')
  return v === 1n
}

/** A returned uint256[] as BigInts; throws unless the data is exactly that array, of at most `max` items. */
export function uintArray(data, max) {
  if (wordAt(data, 0) !== 0x20n) throw new Error('unexpected layout')
  const n = wordAt(data, 1)
  if (n > BigInt(max)) throw new Error('too long')
  if (data.length !== 2 + (2 + Number(n)) * 64) throw new Error('unexpected length')
  return Array.from({ length: Number(n) }, (_, i) => wordAt(data, 2 + i))
}
