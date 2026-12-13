// lib/abi.js against encodings made by Foundry's cast (fixtures.js). No chain, no network: part of npm run build.
import { encodeAggregate3, decodeAggregate3, word, wordAt, addressAt, intAt, boolAt, isHex, isAddress, AGGREGATE3 } from './lib/abi.js'
import { ENC2, ENC1_EMPTY, DEC3, DEC0 } from './fixtures.js'
import { DIAMOND, GAS_BANK } from './lib/addresses.js'

let n = 0, fails = 0
const check = (name, ok, detail = '') => { n++; if (!ok) { fails++; console.log(`FAIL  ${name} ${detail}`) } }
const throws = (name, f) => { try { f(); check(name, false, '(no error)') } catch { check(name, true) } }

const KEEPER = '0xC30275120B1967F721803F03E6A4a6d0e27EAd92'
const balanceOf = '0x70a08231' + KEEPER.slice(2).toLowerCase().padStart(64, '0')
check('two calls encode as cast does', encodeAggregate3([{ to: DIAMOND, data: '0x8da5cb5b' }, { to: GAS_BANK, data: balanceOf }]) === ENC2)
check('a call with empty data encodes as cast does', encodeAggregate3([{ to: DIAMOND, data: '0x' }]) === ENC1_EMPTY)
check('no call encodes as the empty array', encodeAggregate3([]) === AGGREGATE3 + word(0x20) + word(0))
throws('a target that is not an address is refused', () => encodeAggregate3([{ to: '0x1234', data: '0x' }]))
throws('data of an odd length is refused', () => encodeAggregate3([{ to: DIAMOND, data: '0x123' }]))
throws('data that is not hex is refused', () => encodeAggregate3([{ to: DIAMOND, data: 'owner()' }]))

const three = decodeAggregate3(DEC3, 3)
check('three answers decode', three.length === 3)
check('the first is a success with its 32 bytes', three[0].success && three[0].data.length === 66 && addressAt(three[0].data, 0) === '0xba69bec9653abff0b3b9a458262b9dfc2934dfe3')
check('the second is a failure with no data', !three[1].success && three[1].data === '0x')
check('the third keeps its seven bytes, unpadded', three[2].success && three[2].data === '0x08c379a0aabbcc')
check('the empty array decodes', decodeAggregate3(DEC0, 0).length === 0)
throws('asking for another count than was answered is refused', () => decodeAggregate3(DEC3, 2))
throws('a cut answer is refused', () => decodeAggregate3(DEC3.slice(0, DEC3.length - 64), 3))
throws('an answer cut inside the last data is refused', () => decodeAggregate3(DEC3.slice(0, DEC3.length - 2 * 32 - 2), 3))
throws('an empty answer is refused', () => decodeAggregate3('0x', 0))
throws('a success flag of 2 is refused', () => decodeAggregate3(DEC3.replace(word(0x140) + word(1), word(0x140) + word(2)), 3))
throws('an offset past the answer is refused', () => decodeAggregate3(DEC3.replace(word(0x60) + word(0xe0), word(0x60) + word(0xffffff)), 3))
throws('text is refused', () => decodeAggregate3('<html>', 0))
throws('two items pointing at the same place are refused', () => decodeAggregate3(DEC3.replace(word(0x60) + word(0xe0), word(0x60) + word(0x60)), 3))
throws('an answer cut by one byte of padding is refused', () => decodeAggregate3(DEC3.slice(0, DEC3.length - 2), 3))
throws('an answer with a word too many is refused', () => decodeAggregate3(DEC3 + word(0), 3))
throws('the empty array with something after it is refused', () => decodeAggregate3(DEC0 + word(0), 0))

const d = '0x' + word(7) + word((1n << 256n) - 60n) + word(1) + word(2)
check('wordAt', wordAt(d, 0) === 7n && wordAt(d, 3) === 2n)
check('intAt reads a negative number', intAt(d, 1) === -60n && intAt(d, 0) === 7n)
check('boolAt', boolAt(d, 2) === true && boolAt('0x' + word(0), 0) === false)
throws('boolAt refuses 2', () => boolAt(d, 3))
throws('wordAt refuses a word past the end', () => wordAt(d, 4))
throws('addressAt refuses a word with high bits', () => addressAt(d, 1))
throws('word refuses a negative number', () => word(-1))
throws('word refuses 2^256', () => word(1n << 256n))
check('isHex and isAddress', isHex('0x') && isHex('0xab') && !isHex('0xa') && !isHex('ab') && isAddress(DIAMOND) && !isAddress(DIAMOND + '00'))
console.log(fails ? `${fails} of ${n} checks FAILED` : `ALL ${n} CHECKS PASSED`)
process.exit(fails ? 1 : 0)
