// The wallet's network at the moment of a send. No import but viem: the build's test
// runs these as they are.
import { BaseError, ChainMismatchError } from 'viem'

/** sendTx's refusal when the wallet is on another network at the moment of a send, and stays there */
export class WrongNetwork extends Error {}
/** viem's own refusal: it reads the wallet's chain right before a send and refuses when it is not the page's.
 *  Nothing has been asked of the wallet at that point, so nothing was sent. */
export const isChainMismatch = (e: unknown): boolean =>
  e instanceof BaseError && e.walk((x) => x instanceof ChainMismatchError) instanceof ChainMismatchError
/** One send, and the case of a wallet that left the page's network between the switch and the send (another tab
 *  of the site, or the wallet itself): ask for the switch once more and send again; a second refusal, or a switch
 *  that is not made, ends in plain words. Any other failure passes through as it is. */
export async function onPageNetwork<T>(send: () => Promise<T>, switchBack: () => Promise<void>, network: string): Promise<T> {
  try { return await send() } catch (e) {
    if (!isChainMismatch(e)) throw e
    const stopped = new WrongNetwork(`Your wallet is on another network, so this stopped. Nothing more was sent. Switch it to ${network} and try again.`)
    try { await switchBack() } catch { throw stopped }
    try { return await send() } catch (e2) { throw isChainMismatch(e2) ? stopped : e2 }
  }
}
