# IBEX: what IBEX does not protect against

A fixed text from IBEX for programs and AI agents. Checked 2026-12-18. It explains how IBEX works; it is not advice. Live figures are in the API (https://api.ibex.farm/llms.txt), never here; that page also names the other texts.

- Concentrated liquidity is a trade, not a savings account. It can lose to simply holding the two tokens.
  Automation changes how well the trade is executed; it does not change what the trade is.
- A band sells whatever is rising. On a pair that trends hard in one direction the position ends up behind
  holding, and the fees and rewards earned may not close the gap. IBEX's own two positions on one such pair,
  UP/WETH, finished roughly 51% below holding.
- Pairing a token with a stablecoin does not remove this: the band still sells the token as it rises.
- Concentrated liquidity suits pairs that trade around a level. It suits a strong move in one direction badly.
- A band that the price has left earns nothing until the price returns.
- Past figures are not a forecast. The pools are young and thin, and their rates move daily.
- A smart contract can have bugs, IBEX's included.
- A pool's gauge can stop paying rewards.
- A token can behave unexpectedly: its issuer can pause it, and it can take a cut of every transfer.
- A keeper whose gas tank has run dry stops keeping.
- A panic sell is not a guarantee. On a thin pool it can wait, and it is a sale, usually at a loss.
- The stock tokens in the pools are claims on their issuer, not the shares themselves.
- IBEX is software, not an adviser. It runs the rules its user sets on positions the user owns. Whether to
  provide liquidity, in which pool, at what width and for how long is the user's decision.
