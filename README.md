# IBEX

IBEX runs concentrated-liquidity positions on Robinhood Chain (chain id 4663): you choose a pool and a
price band, and a keeper moves the band when the price leaves it. Positions stay with the wallet that
opened them. The app is at [ibex.farm](https://ibex.farm); its Docs page explains the product, the fees
and the risks.

This repository holds the smart contracts, the web app and the agent API.

## Layout

- `contracts/` — the vault (a diamond, `src/v2/`), its timelocked admin satellite, the venue adapters, the
  zap and the gas bank, with their Foundry tests and deployment scripts. `src/v4/` is the Uniswap V4 side:
  the three position adapters (plain pools; pools with a hook, native ETH or a fee the hook sets; pools with
  one priced token), the pool facades and their factories, the curated price reference, the price observer,
  its caps and its read tank, and `IbexZapV4`, the swap in one V4 pool. `src/` outside `v2/` and `v4/` is the first version, which is closed.
- `web/` — the app served at ibex.farm (React, Vite, viem), and two small serverless functions in `web/api/`.
- `agent-api/` — the API for programs and AI agents served at api.ibex.farm. It reads the vault's pools and a
  wallet's positions and builds unsigned transactions (deposit, add funds, withdraw, settings, staking,
  harvest, claim, gas tank, a panic sell, limit orders, curves and bid-ask shapes, the sale into one token
  after a withdrawal). It holds no key and sends nothing. The guide it serves is
  [`agent-api/public/llms.txt`](agent-api/public/llms.txt); `npm run build` in `agent-api/` runs its tests.
  Two of the scripts in `agent-api/tools/` (`gen_pools.py`, `depth_check.py`) compare it with the keeper,
  which is not in this repository, and do not run here.

## Deployed contracts (Robinhood Chain)

| Contract | Address |
|---|---|
| Vault (diamond) | `0xb5f57050a16fa7054fdf59b241f34ac99b713369` |
| Admin satellite (owner of the vault, 24 hour timelock) | `0xba69bec9653abff0b3b9a458262b9dfc2934dfe3` |
| Gas bank | `0x3fc7de6ae883b43543a7d73896e7ea9bbb0a9341` |
| Zap | `0x36A1B2417a9868A601673aCF2495f6AFCFCedb9f` |
| Zap for Uniswap V4 pools (`IbexZapV4`, no owner) | `0x4CDE7005966f9988C021DAD2e591Ba94c7D11345` |

Every facet is source-verified on robin.etherscan.io; the app's Contracts page lists them.

## Build and test

Contracts (Foundry, solc 0.8.33, via-IR):

    cd contracts
    forge install foundry-rs/forge-std --no-git
    forge build
    forge test --fork-url <an archive RPC for chain 4663>

Most tests run against a fork of the chain at the block pinned in `foundry.toml`, so they need an archive
RPC endpoint. Four fork tests of the first version are not published here; a comment in
`src/IbexAdminSatellite.sol`, which is kept exactly as verified on chain, still names one of them
(`AdminSatellite.t.sol`).

Web:

    cd web
    npm ci
    npm run build        # runs the unit tests, the type check and the bundle

## Security

Please report a vulnerability privately, through the contacts on ibex.farm, before disclosing it.

## Licence

Business Source License 1.1; see `LICENSE`.
