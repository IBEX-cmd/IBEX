# IBEX: what happens when the price leaves the band

A fixed text from IBEX for programs and AI agents. Checked 2026-12-18. It explains how IBEX works; it is not advice. Live figures are in the API (https://api.ibex.farm/llms.txt), never here; that page also names the other texts.

IBEX's keeper is a program that watches every position. When the price leaves a band, it moves the band to sit
against the new price.

- IBEX does not swap on a move. The vault takes out what the position holds and builds all of it again as a
  one-sided band right against the current price. Nothing is sold and nothing is bought. A move costs gas, and
  only gas: no fee to the pool and no slippage. The exceptions to "no swap" are sales the owner sets in advance:
  a panic sell (see `panic-sell`) and the stop on a sell order (see `limit-orders`).
- The trade-off: a band moved this way earns nothing until the price touches it again.
- The keeper decides on a time-weighted average of the pool's price read on chain, not on the price of one
  moment.
- `delaySeconds` makes it wait: the price must stay outside the band that long before the keeper acts. Zero
  moves more often and costs more gas. A longer delay rides out noise and spends more time out of range.
- There is a ceiling. The keeper moves one position at most 8 times a day, and a wallet's gas tank is charged
  for at most 24 keeper actions a day across all its positions. When either is reached, keeping pauses for up
  to a day, and a panic sell, a stop or the settling of an order can wait with it.
- With auto-rebalance off the keeper does not move the position. A panic sell that is set still fires.
- The keeper does nothing for a position while any of these holds: its owner's gas tank is under the floor (see
  `gas-tank`); the keeper has set it aside as too small to manage (`parked` in the positions answer); the vault
  is paused; the pool is delisted. The position stays where it is and can be withdrawn.
- Fees a position has earned are collected at each move. With auto-compound on, the fees in the token the new
  band is built with go back into the position; the fees in the other token are paid to the owner's wallet.
- The owner can change width, delay, auto-rebalance and auto-compound on a live position without withdrawing.
