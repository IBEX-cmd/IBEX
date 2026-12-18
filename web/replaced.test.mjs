// A transaction cancelled, replaced or sped up in the wallet (src/replaced.ts), on a made-up node. Run: `node replaced.test.mjs`. Part of `npm run build`.
import assert from 'node:assert/strict'
if (!process.features?.typescript) { console.log('replaced: SKIPPED, this Node does not read .ts files'); process.exit(0) }
const { createPublicClient, custom } = await import('viem')
const { minedReceipt, TxReplaced } = await import('./src/replaced.ts')

const ME = '0x' + '11'.repeat(20), VAULT = '0x' + '22'.repeat(20), OTHER = '0x' + '33'.repeat(20)
const SENT = '0x' + 'aa'.repeat(32), MINED = '0x' + 'bb'.repeat(32), BLOCK = '0x' + 'cc'.repeat(32)
const tx = (o) => ({ hash: SENT, from: ME, to: VAULT, value: '0x0', input: '0x1234', nonce: '0x5', gas: '0x5208', gasPrice: '0x1', type: '0x0', chainId: '0x1237', v: '0x1b', r: '0x1', s: '0x1', blockHash: null, blockNumber: null, transactionIndex: null, ...o })
/** a chain that moves ten blocks a look. SENT waits; at block 1025 `mined` takes its nonce (null: SENT itself is mined).
 *  A share `refuse` of all reads fails, `behind` makes the receipt reads blind for that many looks, `unseen`: the node
 *  never held SENT. */
const node = (mined, { status = '0x1', refuse = 0, behind = 0, unseen = false, every = 5 } = {}) => {
  const AT = 1025; let head = 1000, blind = behind
  const hex = (n) => '0x' + n.toString(16), done = { blockHash: BLOCK, blockNumber: hex(AT), transactionIndex: '0x0' }
  const receipt = (hash) => ({ transactionHash: hash, from: ME, to: VAULT, status, logs: [], logsBloom: '0x', gasUsed: '0x1', cumulativeGasUsed: '0x1', effectiveGasPrice: '0x1', type: '0x0', contractAddress: null, ...done })
  const ours = mined ? tx({ hash: MINED, ...done, ...mined }) : tx(done)
  return createPublicClient({
    pollingInterval: every,
    transport: custom({ request: async ({ method, params }) => {
      if (Math.random() < refuse) throw new Error('429')
      if (method === 'eth_blockNumber') return hex(head += 10)
      if (method === 'eth_getTransactionReceipt') return head >= AT && params[0] === ours.hash && blind-- <= 0 ? receipt(params[0]) : null
      if (method === 'eth_getTransactionByHash') return unseen ? null : tx({})
      if (method === 'eth_getTransactionCount') { if (Number(params[1]) < head - 300) throw new Error('state too old'); return Number(params[1]) >= AT ? '0x6' : '0x5' }
      if (method === 'eth_getBlockByNumber') return { number: params[0], hash: BLOCK, timestamp: '0x1', gasLimit: '0x1', gasUsed: '0x1', transactions: Number(params[0]) === AT ? [tx({ hash: '0x' + 'dd'.repeat(32), from: OTHER, ...done }), ours] : [] }
      throw new Error(`unexpected ${method}`)
    } }, { retryCount: 0 }),
  })
}
const said = async (mined, o) => minedReceipt(node(mined, o), SENT, 5000).then(() => null, (e) => e)

assert.equal((await minedReceipt(node(null), SENT, 5000)).transactionHash, SENT, 'a transaction that is mined as it is')
assert.equal((await minedReceipt(node({ gasPrice: '0x9' }), SENT, 5000)).transactionHash, MINED, 'sped up: the same call with another fee counts')
let e = await said({ to: ME, input: '0x' })
assert.ok(e instanceof TxReplaced && e.cancelled && /You cancelled/.test(e.message), 'cancelled: an empty transaction to oneself')
e = await said({ to: OTHER, input: '0x', value: '0x1' })
assert.ok(e instanceof TxReplaced && !e.cancelled && /Another transaction/.test(e.message), 'replaced by something else')
e = await said({ input: '0x9999' })
assert.ok(e instanceof TxReplaced && !e.cancelled, 'another call to the same contract is not the same transaction')
assert.equal((await minedReceipt(node({ gasPrice: '0x9' }, { status: '0x0' }), SENT, 5000)).status, 'reverted', 'sped up and reverted: the caller sees the revert')
assert.equal((await minedReceipt(node(null, { behind: 5 }), SENT, 5000)).transactionHash, SENT, 'its nonce is used by itself, the receipt only comes late: no replacement')
for (let i = 0; i < 40; i++) {
  assert.equal((await minedReceipt(node({ gasPrice: '0x9' }, { refuse: 0.3 }), SENT, 5000)).transactionHash, MINED, 'sped up, with three reads in ten refused')
  assert.ok((await said({ to: ME, input: '0x' }, { refuse: 0.3 }))?.cancelled, 'cancelled, with three reads in ten refused')
}
e = await minedReceipt(node({ to: ME, input: '0x' }, { unseen: true }), SENT, 100).catch((x) => x)
assert.equal(e.name, 'WaitForTransactionReceiptTimeoutError', 'a node that never held it: still pending, nothing claimed')
const t0 = Date.now()
await minedReceipt(node(null, { every: 4000 }), SENT, 20000)   // mined by the third look
assert.ok(Date.now() - t0 < 2000, 'the first looks come quickly, whatever the polling interval')
console.log('replaced: ALL 10 CHECKS PASSED')
process.exit(0)
