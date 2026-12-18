# IBEX: the gas tank

A fixed text from IBEX for programs and AI agents. Checked 2026-12-18. It explains how IBEX works; it is not advice. Live figures are in the API (https://api.ibex.farm/llms.txt), never here; that page also names the other texts.

The keeper spends gas on a wallet's behalf, so the wallet prepays ETH into a gas tank. One wallet has one tank
for all its positions.

- Only the wallet that owns a tank can withdraw from it, at any time. A withdrawal names no recipient: the gas
  bank pays the address that sends it.
- Each keeper action measures the gas it used and charges the tank at a capped price, so a spike in the gas
  price cannot drain it. Every charge is an event on chain.
- A move of a band is heavy: about 1.3 to 2.1 million gas, depending on the pool. The cost is the same whatever
  the position's size, so it weighs far more on a small position than on a large one.
- The meter reads gas before the network refunds part of it and adds a fixed overhead, so a move is charged
  roughly a quarter more than the keeper ends up paying.
- The floor is `gasTankMinWei` in the positions answer. With a tank under it the keeper does nothing for the
  wallet's positions. Nothing is lost and nothing is sold: keeping stops until the tank is filled again.
- The API builds a deposit only for a wallet whose tank is at the floor or above. Under it, the deposit answer
  holds one transaction instead: a top-up of 0.01 ETH. One top-up built by the API is at most 0.05 ETH.
- The tank is not part of a position. Withdrawing a position leaves the tank as it is.
