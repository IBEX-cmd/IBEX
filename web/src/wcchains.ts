// One WalletConnect session for every chain the site shows (design 29.25): what a page offers a wallet, and what a
// saved session holds for a page's chain. Pure functions; wallet.ts is their only caller.

/** the chains the switch shows besides the page's own, by chain id */
export const otherShown = (table: Record<number, { id: number; inSwitch: boolean }>, here: number): number[] =>
  Object.values(table).filter((f) => f.id !== here && f.inSwitch).map((f) => f.id).sort((a, b) => a - b)

/** What a page offers a wallet: its own chain first, then the other shown chains, then Ethereum mainnet (so a wallet
 *  that has never seen ours can still form a session). With one chain shown: the page's chain and 1, as always. */
export const offeredChains = (page: number, others: number[]): [number, ...number[]] => [page, ...[...new Set([...others, 1])].filter((id) => id !== page)]

/** The session's accounts on one chain, in the session's own order, without repeats. Read from the SESSION, never
 *  from the provider's own list: that one is filtered by the chain the provider last stood on, and that chain is
 *  saved under one name for every tab, so it may be another page's. */
export const sessionAccounts = (session: unknown, chain: number): string[] => {
  const ns = (session as { namespaces?: unknown } | null | undefined)?.namespaces
  if (!ns || typeof ns !== 'object') return []
  const pre = `eip155:${chain}:`
  const out: string[] = []
  for (const [k, v] of Object.entries(ns as Record<string, { accounts?: unknown } | null>)) {
    if (k !== 'eip155' && !k.startsWith('eip155:')) continue
    const accs = Array.isArray(v?.accounts) ? v.accounts : []
    for (const a of accs) {
      if (typeof a !== 'string' || !a.startsWith(pre)) continue
      const addr = a.slice(pre.length)
      if (/^0x[0-9a-fA-F]{40}$/.test(addr) && !out.some((x) => x.toLowerCase() === addr.toLowerCase())) out.push(addr)
    }
  }
  return out
}

/** The account a page takes when the wallet names one (an account change). The wallet's pick stands: the visitor
 *  chose it. Only a pick the session lists for ANOTHER chain and not for the page's (the wallet moved to a chain
 *  where it has another address) gives way to the session's first account for the page's chain. */
export const pageAccount = (session: unknown, chain: number, pick: string): string => {
  const mine = sessionAccounts(session, chain)
  const same = (x: string) => x.toLowerCase() === pick.toLowerCase()
  if (!mine.length || mine.some(same)) return pick
  const ns = (session as { namespaces?: unknown } | null | undefined)?.namespaces
  const all: unknown[] = ns && typeof ns === 'object' ? Object.values(ns as Record<string, { accounts?: unknown } | null>).flatMap((v) => Array.isArray(v?.accounts) ? v.accounts : []) : []
  const elsewhere = all.some((a) => typeof a === 'string' && a.startsWith('eip155:') && same(a.split(':')[2] ?? ''))
  return elsewhere ? mine[0] : pick
}
