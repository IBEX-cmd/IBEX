// Links an agent hands to its user (docs/design_agent_links.md). Pure functions: the router and the dashboard
// call them, and agentlink.test.mjs holds them to the note. A link carries what a visitor could type by hand
// and nothing else. Everything read here is in the hash, so none of it reaches a server.

/** What a filled-in link types into a pool's deposit form. `w` (the band's width, basis points) and `d` (the
 *  delay, seconds) come together or not at all; `a0` and `a1` are amounts as a visitor types them. */
export type LinkValues = { w?: number; d?: number; a0?: string; a1?: string }

/** `null`: the hash is not a filled-in link. `'bad'`: it is one, and it could not be read (nothing of it is
 *  ever used). Otherwise the pool it names (lower case) and its values. */
export type DepositLink = { poolId: string; values: LinkValues } | 'bad' | null

const WHOLE = /^(0|[1-9][0-9]{0,6})$/
/** an amount as typed: digits, at most one dot with digits on both sides, at most 30 characters */
const AMOUNT = /^(0|[1-9][0-9]*)(\.[0-9]+)?$/
export const LINK_MAX_WIDTH_BPS = 24_000
export const LINK_MAX_DELAY_S = 7 * 86_400

/** `#/app/<poolId>/deposit?w=<bps>&d=<seconds>&a0=<amount>&a1=<amount>`. Any other key, a repeated key, an
 *  encoded character or one value outside its pattern makes the whole link unreadable: never a part of it. */
export function parseDepositLink(hash: string): DepositLink {
  const m = /^#\/app\/([^/?#]+)\/deposit(?:\?(.*))?$/.exec(hash)
  if (!m) return null
  const poolId = m[1]
  if (!/^0x[0-9a-fA-F]{64}$/.test(poolId)) return 'bad'
  const query = m[2] ?? ''
  if (query === '' || query.length > 120 || !/^[a-z0-9=&.]+$/.test(query)) return 'bad'
  const seen = new Map<string, string>()
  for (const part of query.split('&')) {
    const eq = part.indexOf('=')
    if (eq < 1 || part.indexOf('=', eq + 1) !== -1) return 'bad'
    const key = part.slice(0, eq)
    if (!['w', 'd', 'a0', 'a1'].includes(key) || seen.has(key)) return 'bad'
    seen.set(key, part.slice(eq + 1))
  }
  const values: LinkValues = {}
  if (seen.has('w') !== seen.has('d')) return 'bad'
  if (seen.has('w')) {
    const w = seen.get('w')!, d = seen.get('d')!
    if (!WHOLE.test(w) || !WHOLE.test(d)) return 'bad'
    if (Number(w) < 1 || Number(w) > LINK_MAX_WIDTH_BPS || Number(d) > LINK_MAX_DELAY_S) return 'bad'
    values.w = Number(w); values.d = Number(d)
  }
  for (const key of ['a0', 'a1'] as const) {
    if (!seen.has(key)) continue
    const a = seen.get(key)!
    if (a.length > 30 || !AMOUNT.test(a)) return 'bad'
    values[key] = a
  }
  return { poolId: poolId.toLowerCase(), values }
}

/** Does a link's amount fit a token of that many decimals? (The form would refuse it; a link that cannot be
 *  typed whole is unreadable instead.) */
export function amountFits(amount: string | undefined, decimals: number): boolean {
  if (amount === undefined) return true
  const dot = amount.indexOf('.')
  return dot === -1 || amount.length - dot - 1 <= decimals
}

/** The width field's text for a width in basis points: what a visitor types as a percentage. */
export const widthText = (bps: number): string => (bps / 100).toString()

/** The hash a used link leaves, as the router knows it (the page's chain is added by the one caller, through
 *  route()): the pool's page, the values gone. */
export const usedLinkHash = (poolId: string): string => `#/app/${poolId}`

/** `#/positions/<address>`: My positions for one address, read-only. Null for any other hash, and for an
 *  address that is not 0x and 40 hex. The address is not remembered by the page (the caller's part). */
export function parseWatchLink(hash: string): string | null {
  const m = /^#\/positions\/(0x[0-9a-fA-F]{40})$/.exec(hash)
  return m ? m[1] : null
}

/** The key of the dashboard's view for a hash under #/app: the pool it names, in lower case, or 'all'. A used
 *  link writes the pool's id back in lower case (usedLinkHash); were the key the id as typed, a link with
 *  capital letters in its id would mount the page again and lose the form it had just filled (Checker,
 *  2026-12-15). */
export function appViewKey(hash: string): string {
  return /^#\/app\/([^/?#]+)/.exec(hash)?.[1].toLowerCase() ?? 'all'
}

// ---- the address box's rules (docs/design_agent_links.md, section 3), as pure functions with a table test ----

/** Is the box's address written to this browser's memory? Never one a watch link put there (`unremembered`,
 *  lower case, also on the mount it was carried to): only an address the visitor typed or the wallet gave. */
export const isRemembered = (addr: string, unremembered: string | null): boolean => addr.toLowerCase() !== unremembered

/** Does a click from the dashboard to a pool's page (or back) take the watched address along? A watched address
 *  that is not the connected wallet's goes along; with no wallet connected only a linked one does, because a
 *  typed one is in the browser's memory and a linked one is nowhere else. */
export const carriesOn = (s: { connected: boolean; valid: boolean; isOwner: boolean; linked: boolean }): boolean =>
  (s.connected || s.linked) && s.valid && !s.isOwner

/** What the connected account does to the box when it changes. `linkHold`: this mount was opened by a watch link
 *  and has not seen an account yet. `carriedFor`: the account the box's address is being kept for. `take`: the
 *  account goes into the box. A watch link's address stays through the first account this mount sees (the
 *  wallet's reconnection after a fresh load); a later switch of wallet takes the box. */
export function walletStep(account: string | null, s: { linkHold: boolean; carriedFor: string | null }): { take: boolean; linkHold: boolean; carriedFor: string | null } {
  if (!account) return { take: false, linkHold: s.linkHold, carriedFor: s.linkHold ? s.carriedFor : null }
  if (s.linkHold) return { take: false, linkHold: false, carriedFor: account }
  if (account === s.carriedFor) return { take: false, linkHold: false, carriedFor: s.carriedFor }
  // the box is the account's now and kept for nobody: switching back to an earlier wallet takes it again
  return { take: true, linkHold: false, carriedFor: null }
}
