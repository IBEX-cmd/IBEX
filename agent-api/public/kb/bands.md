# IBEX: bands

A fixed text from IBEX for programs and AI agents. Checked 2026-12-18. It explains how IBEX works; it is not advice. Live figures are in the API (https://api.ibex.farm/llms.txt), never here; that page also names the other texts.

A position in IBEX is a band: a price floor and a price ceiling in one pool. The liquidity trades, and earns,
only while the pool's price is between the two.

- Width. `widthBps` is the band's width in hundredths of a percent of the price: 300 is 3%. Narrow bands earn
  more per unit of capital and fall out of range sooner. Wide bands earn less and survive bigger moves. There is
  no width that is right for every pool.
- Inside the band the position holds both tokens. As the price moves it sells the token that is rising for the
  one that is falling. Once the price has left the band it holds only one of the two: the one that lost value
  against the other.
- Outside the band the position earns nothing. It earns again when the price comes back, or when the band is
  moved to the price (see `rebalance`).
- A band is built on the pool's tick grid, so the band as built can be a little wider or narrower than the
  width asked for. The API's answers give the band as built.
- The settings in the pools answer (conservative, balanced, aggressive) are statistics from each pool's
  recorded behaviour, each chosen by its own rule. They are not a recommendation to anyone. `capacityUsd` beside
  each says about how many dollars that band takes before a deposit is 5% of the liquidity in range.
- Changing the width of a live position does not move it. The saved width is the instruction for the next
  time the band is built.
