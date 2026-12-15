# IBEX: limit orders

A fixed text from IBEX for programs and AI agents. Checked 2026-12-15. It explains how IBEX works; it is not advice. Live figures are in the API (https://api.ibex.farm/llms.txt), never here; that page also names the other texts.

A limit order is one range entirely on one side of the price: a sell above it, holding the token to be sold,
or a buy below it, holding the quote token, the one the pool's price is given in (USDG, else WETH). It is in the
site's expert mode.

- It fills as the price moves through it, a little at each step. If the price turns back before it is settled,
  it un-fills the same way.
- It earns swap fees on those trades, unless it is staked in the pool's gauge: then it earns the gauge's
  rewards instead (see `staking`). On a pool with a gauge, staked is the default.
- Width is the spread of prices the order fills across. A wider order fills over a bigger move; a narrower one
  fills nearer a single price.
- It takes one token only, and the keeper never moves it.
- Settle when filled: if the owner asked for it, the keeper closes the order and sends what it holds to the
  owner's wallet once the price is fully past it, on the live price and the five-minute average both.
- Expiry: an expiry in hours, set separately, has the keeper settle the order at that time whether it filled
  or not.
- Both are paid from the owner's gas tank, best effort. With a tank under the floor, a paused vault, a
  delisted pool, or an order set aside as too small to manage (`parked`) the keeper does not settle it, and its
  stop does not fire. Both can also wait, up to a day, once a daily ceiling has been reached (see `rebalance`)
  or after the keeper's attempts have failed. The owner can always cancel the order themselves after the first
  minute, which returns whatever it holds at that moment, filled or not.
- IBEX's exit fee comes off what a settled or cancelled order pays (see `fees`).

The stop on a sell order
- A sell order can carry a stop: a price below the current one. If the price falls to it, on the live price
  and the five-minute average both, the keeper closes the order and sells what it holds back to the quote
  token. Like the panic sell of a band (see `panic-sell`), it is an exception to "IBEX does not swap".
- The owner sets an allowance of 0.1% to 10% under the fair price. The sale never goes through for less. If
  the pool cannot take the sale within it, nothing happens and the keeper tries again every cycle.
- That sale costs the pool's fee and slippage, and the exit fee comes off what it pays.
- A stop is not available on a Uniswap V4 pool, and it cannot be set where the price already is.

The API does not place or settle a limit order today. That is done on ibex.farm, in expert mode. The API lists
such a position, builds its withdrawal, and sets, changes or removes the stop of an order that sells
(`POST /api/v1/build/stop-set` and `POST /api/v1/build/stop-clear`).
