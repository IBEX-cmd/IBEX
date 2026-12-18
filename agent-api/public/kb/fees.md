# IBEX: what IBEX charges

A fixed text from IBEX for programs and AI agents. Checked 2026-12-18. It explains how IBEX works; it is not advice. Live figures are in the API (https://api.ibex.farm/llms.txt), never here; that page also names the other texts.

- Entry fee: 1% of what a deposit, or added funds, takes from the wallet. Whatever the band cannot use comes
  straight back and pays nothing.
- Exit fee: 1% of the principal a position pays out when it closes.
- No exit fee is charged while the vault is paused, or on a pool IBEX has delisted.
- No fee on what a position earns in between: swap fees and rewards are the owner's in full. No management
  fee, and nothing for claiming.
- The live rates are `vault.entryFeeBps` and `vault.exitFeeBps` in the pools answer, in basis points (100 is
  1%). Read them there before you count on them.
- Not IBEX's: the keeper's gas, paid from the owner's gas tank (see `gas-tank`), and the network's gas for the
  owner's own transactions.
- The API itself is free.
