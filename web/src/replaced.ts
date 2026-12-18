// A transaction the user cancelled or replaced in the wallet while it waited: another one took its nonce, and its own
// hash never confirms. Only the same call sent again with another fee ("speed up") is the user's transaction.
import { WaitForTransactionReceiptTimeoutError, type PublicClient, type Transaction, type TransactionReceipt } from 'viem'

export class TxReplaced extends Error {
  cancelled: boolean
  constructor(cancelled: boolean) {
    super(cancelled
      ? 'You cancelled this transaction in your wallet after it was sent, so it did not happen.'
      : 'Another transaction from your wallet took the place of this one, so it did not happen. Look in your wallet before you try again.')
    this.cancelled = cancelled
  }
}

type Node = Pick<PublicClient, 'getTransactionReceipt' | 'getTransaction' | 'getTransactionCount' | 'getBlockNumber' | 'getBlock' | 'pollingInterval'>

/** The receipt of `hash`, or of the same call sent again with another fee. Throws TxReplaced for anything else, and
 *  viem's timeout error after `timeout` ms. Not viem's own wait: that one reads every block since its last look, about
 *  forty on this chain, and ends for good when one of them is refused. Here a read that fails says nothing and is asked
 *  again at the next look. */
export async function minedReceipt(client: Node, hash: `0x${string}`, timeout: number): Promise<TransactionReceipt> {
  const until = Date.now() + timeout
  let want = hash, sent: Transaction | undefined
  // a block at which the sent transaction's nonce was still free, and one at which it was used: what is learnt stays
  let before: bigint | undefined, after: bigint | undefined
  for (let pause = 250; ; pause *= 2) {   // a send confirms here in well under a second: quick looks first, then the client's own pace
    const r = await client.getTransactionReceipt({ hash: want }).catch(() => undefined)
    if (r) return r
    try {
      sent ??= await client.getTransaction({ hash })
      const { from, to, input, value, nonce } = sent
      const free = async (n: bigint) => await client.getTransactionCount({ address: from, blockNumber: n }) <= nonce
      const learn = async (n: bigint) => { if (await free(n)) before = before && before > n ? before : n; else after = n }
      if (!after) await learn(await client.getBlockNumber({ cacheTime: 0 }))
      if (after && want === hash) {
        // the nonce is used: find the block that used it, and what it was used for
        before ??= after > 600n ? after - 600n : 0n   // used at the first look already: within the last minute, or never found
        while (after - before > 1n) await learn((before + after) / 2n)
        const t = (await client.getBlock({ blockNumber: after, includeTransactions: true })).transactions
          .find((x) => x.nonce === nonce && x.from.toLowerCase() === from.toLowerCase())
        if (t && t.hash !== hash) {
          if (t.to !== to || t.input !== input || t.value !== value) throw new TxReplaced(t.to === t.from && t.value === 0n)
          want = t.hash
          continue
        }
      }
    } catch (e) { if (e instanceof TxReplaced) throw e }
    if (Date.now() >= until) throw new WaitForTransactionReceiptTimeoutError({ hash })
    await new Promise((ok) => setTimeout(ok, Math.min(pause, client.pollingInterval)))
  }
}
