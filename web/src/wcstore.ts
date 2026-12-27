// WalletConnect's saved session for a page of a chain OTHER than the landing one (design 29.24).
//
// WalletConnect keeps a session in the browser under names of its own that carry no chain, so a page of a second
// chain would restore the session a page of the first one made: a session that was never offered the second chain.
// Neither of the package's own options keeps two apart in a browser (its storage has one fixed database, and its
// name prefix leaves several names bare). So such a page hands WalletConnect THIS store: the package's own store
// with the chain's key prefix put before every name. It sees and removes only names with that prefix.
// The landing chain is handed nothing: its names, and everybody's saved session there, stay as they are.

/** the storage WalletConnect asks for (@walletconnect/keyvaluestorage's IKeyValueStorage) */
export interface WcStore {
  getKeys(): Promise<string[]>
  getEntries<T = unknown>(): Promise<[string, T][]>
  getItem<T = unknown>(key: string): Promise<T | undefined>
  setItem<T = unknown>(key: string, value: T): Promise<void>
  removeItem(key: string): Promise<void>
}

/** `inner` with `prefix` before every name. The prefix is a chain's key prefix (letters or digits and a dot):
 *  an empty one would be the landing chain's own names, and is refused. */
export function prefixedStore(inner: WcStore, prefix: string): WcStore {
  if (!/^[a-z0-9]+\.$/.test(prefix)) throw new Error('a store of its own needs a chain key prefix')
  const mine = (k: string) => k.startsWith(prefix)
  return {
    getKeys: async () => (await inner.getKeys()).filter(mine).map((k) => k.slice(prefix.length)),
    getEntries: async <T,>() => (await inner.getEntries<T>()).filter(([k]) => mine(k)).map(([k, v]) => [k.slice(prefix.length), v] as [string, T]),
    getItem: <T,>(k: string) => inner.getItem<T>(prefix + k),
    setItem: <T,>(k: string, v: T) => inner.setItem<T>(prefix + k, v),
    removeItem: (k: string) => inner.removeItem(prefix + k),
  }
}
