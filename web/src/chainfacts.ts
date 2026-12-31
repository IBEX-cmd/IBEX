// What differs per chain and is NOT in net.ts's NET: the outward links and data hosts of the pages. It imports only the list of
// further chains (chains/index.ts, which imports nothing but a type), so the landing page and the tests can read it
// without the app. One entry per chain; a page is of one chain from load to unload, and FACTS is that
// chain's entry. Only Robinhood Chain is configured: chainfacts.test.mjs fails on any of these written
// anywhere else in web/src or web/api.
import { MORE_FACTS } from './chains/index.ts'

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
  /** the files shipped with the site itself (the token icons' list, the bundled band recommendations, and the Docs
   *  and the Video Academy with every contract address they name) are this chain's: they are one chain's, and a
   *  page of any other chain reads none of them */
  bundled: boolean
  /** the box publishes a list of top fee pools for this chain: without one the board draws no "Hot pools" tab */
  hotPools: boolean
  /** the box publishes price histories for this chain: without them no Simulator link and no Simulate button */
  simulator: boolean
  /** pages of the OTHER chains show a link to this chain beside the logo. False: its pages answer at their address
   *  and nothing leads there. The landing chain's is true: every other chain's page leads back to it. */
  inSwitch: boolean
  /** the accent colours of the app's views on this chain's pages, by the names of COLOUR_VARS. Empty: the style
   *  sheets' own colours, which is Robinhood Chain's look. The Docs, the Academy and the landing page take none. */
  colours: Readonly<Partial<Record<ColourName, string>>>
  /** the deposit form's preview on the price chart: its colour, and the word the line under the chart calls it by.
   *  It must stand apart from the chain's band colour. */
  preview: { colour: string; word: string }
  /** the label beside the logo on this chain's app pages, with its ground and its text colour; null: none, which
   *  is the chain a visitor lands on. Drawn only where NO other chain is shown: where one is, the bar draws the
   *  chains' chips instead, so with two chains in the switch no page draws a badge. */
  badge: { text: string; colour: string; onColour: string } | null
  /** the chain's own published mark, a file of this site under public/chainmarks/, drawn unchanged beside the
   *  chain's name in the bar; null: the name alone. */
  mark: string | null
}

/** The colours a chain may set, and the style variable each one is. `fill` is a button, a bar or an outline, `onFill`
 *  the text on it; `accent` is text. The ONE place these variable names are written outside a read in a style sheet. */
export const COLOUR_VARS = {
  accent: '--ib-green', accentDim: '--ib-green-dim', fill: '--ib-fill', onFill: '--ib-on-fill', bandEdge: '--ib-band-edge', selBg: '--ib-sel-bg',
  // the dot of the logo in the app's bar; the wordmark of the landing page, the Docs and the Academy keeps its own
  dot: '--ib-dot',
} as const
export type ColourName = keyof typeof COLOUR_VARS

/** The style rule that gives a chain's pages their colours, or '' when the chain sets none. It names the app's
 *  views only (.ibex). A name that is not on the list, or a value that is not a plain hex colour, is refused. */
export const coloursCss = (f: Pick<ChainFacts, 'colours'>): string => {
  const out: string[] = []
  for (const [name, value] of Object.entries(f.colours)) {
    const v = (COLOUR_VARS as Record<string, string | undefined>)[name]
    if (!v || !Object.prototype.hasOwnProperty.call(COLOUR_VARS, name)) throw new Error(`not a colour a chain may set: ${name}`)
    if (typeof value !== 'string' || !/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(value)) throw new Error(`not a hex colour for ${name}`)
    out.push(`${v}:${value}`)
  }
  return out.length ? `.ibex{${out.join(';')}}` : ''
}

/** The price chart is drawn on a canvas and reads no style sheet, so its band colours come from here (the fill, or the accent where a chain sets no fill, as the style sheet does): the shaded
 *  band a position holds, the band's edge lines and tags, and the "now" line. With no colours set they are the
 *  chart's own greens, as they always were. The candles, a bid and an ask, and a limit order's sides are NOT a
 *  chain's: green and red mean up and down, buy and sell, on every chain. */
export const chartColours = (f: Pick<ChainFacts, 'colours' | 'preview'>): { band: string; bandDim: string; bandRgb: string; preview: string; previewRgb: string; previewWord: string } => {
  const band = f.colours.fill ?? f.colours.accent ?? '#3ddc84', bandDim = f.colours.accentDim ?? '#1f7a4c'
  const preview = f.preview.colour
  if (![band, bandDim, preview].every((c) => /^#[0-9a-fA-F]{6}$/.test(c))) throw new Error('the chart needs six-digit hex colours')
  if (!/^[a-z]+( [a-z]+)?$/.test(f.preview.word)) throw new Error('the preview is called by a plain word')
  const rgb = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)).join(',')
  return { band, bandDim, bandRgb: rgb(band), preview, previewRgb: rgb(preview), previewWord: f.preview.word }
}

/** A chain's badge as the bar draws it, or null. The text is a short plain name and both colours are six-digit hex:
 *  anything else is refused, so an entry cannot put markup or a style of its own into the bar. */
export const badgeOf = (f: Pick<ChainFacts, 'badge'>): { text: string; colour: string; onColour: string } | null => {
  const b = f.badge
  if (b === null) return null
  if (typeof b.text !== 'string' || !/^[A-Za-z][A-Za-z ]{1,19}$/.test(b.text)) throw new Error('a badge is a short plain name')
  if (![b.colour, b.onColour].every((c) => typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c))) throw new Error('a badge needs six-digit hex colours')
  return { text: b.text, colour: b.colour, onColour: b.onColour }
}

/** A chain's mark as the bar draws it, or null: a file of this site's own chainmarks folder and nothing else. */
export const markOf = (f: Pick<ChainFacts, 'mark'>): string | null => {
  if (f.mark === null) return null
  if (typeof f.mark !== 'string' || !/^\/chainmarks\/[a-z0-9-]+\.(svg|jpg|png)$/.test(f.mark)) throw new Error('a mark is a file under /chainmarks/')
  return f.mark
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
  hotPools: true,
  simulator: true,
  inSwitch: true,
  colours: {},
  preview: { colour: '#5aa0ff', word: 'blue' },
  badge: null,
  mark: '/chainmarks/robinhood-chain.jpg',
}

export const CHAIN_FACTS: Record<number, ChainFacts> = { 4663: ROBINHOOD, ...MORE_FACTS }

/** The chain an address-bar hash names: the ONE reader. The page asks it when it loads, the router at every
 *  change of the address, and sendTx before every send. */
export const chainOfHash = (hash: string): number => chainOfHashIn(hash, CHAIN_FACTS, ROBINHOOD.id)

/** Does this hash carry this chain's prefix: the prefix and then a slash, a question mark, or nothing more. So
 *  '#/x', '#/x/' and '#/x/pools' are prefix '/x', and '#/xy/pools' is not. */
const hasPrefix = (hash: string, prefix: string): boolean =>
  !!prefix && hash.startsWith(`#${prefix}`) && ['', '/', '?'].includes(hash.charAt(1 + prefix.length))

/** chainOfHash over any table of chains (the test runs it with more than one): the chain whose prefix the hash
 *  carries; an address that names no chain is the landing chain's, for good. */
export const chainOfHashIn = (hash: string, table: Record<number, { id: number; routePrefix: string }>, landing: number): number => {
  for (const f of Object.values(table)) if (hasPrefix(hash, f.routePrefix)) return f.id
  return landing
}

/** The page's chain: chosen ONCE, from the address the page was loaded with, and never changed after. A page is
 *  of one chain from load to unload; an address that names another chain is answered by a reload (main.tsx). */
export const FACTS: ChainFacts = CHAIN_FACTS[chainOfHash(typeof location === 'undefined' ? '' : location.hash)]

/** Every address inside the site is written by this, so a page's links stay on the page's chain:
 *  route('/pools') is '#/pools' on Robinhood Chain. chainfacts.test.mjs fails on a route written any other way. */
export const route = (path: string): string => routeIn(CHAIN_FACTS, FACTS, path)

/** The ONE other way a route is written: an address on ANOTHER chain's pages, for the link beside the logo and for
 *  the Docs (below). */
const routeOn = (f: Pick<ChainFacts, 'routePrefix'>, path: string): string => `#${f.routePrefix}${path}`

/** route(), with the table and the page's chain handed in. The Docs and the Video Academy are shipped with the
 *  site and describe ONE chain, the one whose entry says `bundled`: its fees, its venues, its contracts' addresses.
 *  On a page of any other chain a link to them opens that chain's Docs, never a copy under the page's own prefix,
 *  where those addresses would read as the page's chain's (the Checker, 2026-12-29: a vault address with no code
 *  there, linked to that chain's explorer). Every other route stays on the page's chain. */
export const routeIn = (table: Record<number, Pick<ChainFacts, 'routePrefix' | 'bundled'>>, here: Pick<ChainFacts, 'routePrefix' | 'bundled'>, path: string): string => {
  const shipped = here.bundled || !isShippedPath(path) ? here : Object.values(table).find((f) => f.bundled) ?? here
  return routeOn(shipped, path)
}
/** The pages that are one chain's, by the SAME rule the router chooses them with (main.tsx: an address that starts
 *  with '#/docs' or '#/academy', whatever follows: a section, '?…', '#…'). A narrower rule here left
 *  '#/<prefix>/docs?x' drawn under another chain's prefix (the Checker, 2026-12-29). */
export const SHIPPED_PAGES = ['/docs', '/academy'] as const
export const isShippedPath = (path: string): boolean => SHIPPED_PAGES.some((p) => path.startsWith(p))
/** Spread into every link to those pages outside them: on a page of another chain the link opens a new tab, as the
 *  link beside the logo does. In the same tab the address would name another chain and the page would be loaded
 *  again, ending whatever it was in the middle of (a deposit waiting for its panic sell's signature). On the chain
 *  the pages are of it adds nothing. */
export const SHIPPED_LINK: { target?: '_blank'; rel?: 'noreferrer' } = FACTS.bundled ? {} : { target: '_blank', rel: 'noreferrer' }

/** The links beside the logo: one for every other chain of the table that is shown, by name. Each opens that
 *  chain's pool board; from My positions it opens My positions there, for the same address when the page shows one
 *  (an address is the same on every chain; a pool or a position number is not). `hash` is the page's address. */
export const switchLinksIn = (table: Record<number, Pick<ChainFacts, 'id' | 'name' | 'routePrefix' | 'inSwitch'>>, here: Pick<ChainFacts, 'id' | 'routePrefix'>, hash: string): { id: number; name: string; href: string }[] => {
  const m = /^\/positions(\/0x[0-9a-fA-F]{40})?$/.exec(stripPrefix(hash, here.routePrefix).split('?')[0].slice(1))
  const path = m ? `/positions${m[1] ?? ''}` : '/pools'
  return Object.values(table).filter((f) => f.id !== here.id && f.inSwitch).map((f) => ({ id: f.id, name: f.name, href: routeOn(f, path) }))
}
export const switchLinks = (hash: string) => switchLinksIn(CHAIN_FACTS, FACTS, hash)
/** What the footers of the landing page, the Docs and the Video Academy say after the year: both chains' names while
 *  another chain is in the switch (the owner's approved words), and this chain's id as before otherwise. */
export const footChains = (): string => (switchLinks('/pools').length > 0 ? 'Robinhood Chain and Base' : `Chain ${FACTS.id}`)
/** The mark of a chain of the table, by its id; null where the chain has none or is not in the table. */
export const markOfId = (id: number): string | null => (CHAIN_FACTS[id] ? markOf(CHAIN_FACTS[id]) : null)

/** A hash without a chain's prefix, as the router and the link readers know it: with prefix '/x', '#/x/pools'
 *  is '#/pools', and the prefix alone ('#/x') is that chain's first page, '#/'. Robinhood Chain's prefix is '', so
 *  its addresses come back as they are. */
export const stripPrefix = (hash: string, prefix: string): string => {
  if (!hasPrefix(hash, prefix)) return hash
  const rest = hash.slice(1 + prefix.length)
  return rest.startsWith('/') ? `#${rest}` : `#/${rest}`
}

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
