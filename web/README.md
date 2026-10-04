# IBEX web

The IBEX app (React + Vite + viem): the pool board, the dashboard with the deposit
form and position cards, the docs and the landing page, served from Vercel at
ibex.farm. It talks to Robinhood Chain from the browser (injected wallets and
WalletConnect) and to two small Vercel functions in `api/`: `rpc.js`, a same-origin
relay for log queries that serves the box's published event index first, and
`suggest.js`, the "suggest a pool" form's store. Band recommendations come from a
public Blob file the box republishes.

Dev: `npm run dev` (`.env.local` holds the Vite vars, see `src/net.ts`).
Check: `npx tsc -b` (never bare `tsc --noEmit`: the solution-style tsconfig checks
nothing). Build: `npm run build` (runs `api/rpc.test.mjs`, then tsc, then vite).
`#/ops` is the operator's read-only view of the retired engine wallets.
