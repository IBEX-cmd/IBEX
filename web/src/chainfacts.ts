// What differs per chain and is NOT in net.ts's NET: the outward links and data hosts of the pages. No imports, so the landing page and the tests can read it
// without the app. One entry per chain; a page is of one chain from load to unload, and FACTS is that
// chain's entry. Only Robinhood Chain is configured: chainfacts.test.mjs fails on any of these written
// anywhere else in web/src or web/api.
export type ChainFacts = {
  /** the chain id, as the footers show it */
  id: number
  name: string
  /** the verified-source explorer (Etherscan's), no trailing slash */
  scan: string
  /** DexScreener's page for the chain, no trailing slash */
  dexscreener: string
  /** GeckoTerminal's name for the chain, in its API and its page addresses */
  gecko: string
  /** the box's published files (Vercel Blob), with the trailing slash */
  blob: string
  /** search windows, in blocks, for "the last trade at or before a block": from a few seconds to about a day */
  lookbackBlocks: number[]
  /** a price sample of the box's index older than this many blocks (about ten minutes) is stale */
  indexStaleBlocks: number
  /** what the chain's pages put before every route: '' for Robinhood Chain, whose addresses stay as they are for good */
  routePrefix: string
  /** put before the name of every key the site saves in the browser whose value belongs to one chain */
  keyPrefix: string
  /** ETH a wallet keeps back for gas when the site offers to use "all" of it */
  gasKeptEth: string
  /** the files shipped with the site itself (the token icons' list, the bundled band recommendations) are this
   *  chain's: they are one chain's, and a page of any other chain reads neither */
  bundled: boolean
}

const ROBINHOOD: ChainFacts = {
  id: 4663,
  name: 'Robinhood Chain',
  scan: 'https://robin.etherscan.io',
  dexscreener: 'https://dexscreener.com/robinhood',
  gecko: 'robinhood',
  blob: 'https://byeqiotui2qlazma.public.blob.vercel-storage.com/',
  // at about 10 blocks a second
  lookbackBlocks: [400, 2_000, 20_000, 200_000, 900_000],
  indexStaleBlocks: 6000,
  routePrefix: '',
  keyPrefix: '',
  gasKeptEth: '0.0003',
  bundled: true,
}

export const CHAIN_FACTS: Record<number, ChainFacts> = { 4663: ROBINHOOD }

/** The chain an address-bar hash names: the ONE reader. The page asks it when it loads, the router at every
 *  change of the address, and sendTx before every send. */
export const chainOfHash = (hash: string): number => {
  for (const f of Object.values(CHAIN_FACTS)) if (f.routePrefix && hash.startsWith(`#${f.routePrefix}/`)) return f.id
  return ROBINHOOD.id   // an address that names no chain is Robinhood Chain's, for good
}

/** The page's chain: chosen ONCE, from the address the page was loaded with, and never changed after. A page is
 *  of one chain from load to unload; an address that names another chain is answered by a reload (main.tsx). */
export const FACTS: ChainFacts = CHAIN_FACTS[chainOfHash(typeof location === 'undefined' ? '' : location.hash)]

/** Every address inside the site is written by this, so a page's links stay on the page's chain:
 *  route('/pools') is '#/pools' on Robinhood Chain. chainfacts.test.mjs fails on a route written any other way. */
export const route = (path: string): string => `#${FACTS.routePrefix}${path}`

/** A hash without a chain's prefix, as the router and the link readers know it: with prefix '/x', '#/x/pools'
 *  is '#/pools'. Robinhood Chain's prefix is '', so its addresses come back as they are. */
export const stripPrefix = (hash: string, prefix: string): string =>
  prefix && hash.startsWith(`#${prefix}/`) ? `#${hash.slice(1 + prefix.length)}` : hash

/** The address bar as the page's router reads it: the page's own prefix taken off. */
export const pathOf = (hash: string): string => stripPrefix(hash, FACTS.routePrefix)

/** The name a value is saved under in the browser, when the value belongs to one chain (a waiting sale, a
 *  community pool's tick, a token's decimals): savedKey('ibex.zapout') is 'ibex.zapout' on Robinhood Chain. */
export const savedKey = (name: string): string => `${FACTS.keyPrefix}${name}`

/** The relay's address for a chain: bare for the chain a visitor lands on, as it always was; any other chain
 *  names itself, and the relay refuses a chain it does not serve (web/api/rpc.js). */
export const relayPathOf = (f: ChainFacts, status = false): string => {
  const q = [status ? 'status=1' : '', f.routePrefix ? `chain=${f.id}` : ''].filter(Boolean).join('&')
  return `/api/rpc${q ? `?${q}` : ''}`
}
export const relayPath = (status = false): string => relayPathOf(FACTS, status)
