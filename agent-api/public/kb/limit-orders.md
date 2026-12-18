# IBEX: limit orders

A fixed text from IBEX for programs and AI agents. Checked 2026-12-18. It explains how IBEX works; it is not advice. Live figures are in the API (https://api.ibex.farm/llms.txt), never here; that page also names the other texts.

A limit order is one range entirely on one side of the price: a sell above it, holding the token to be sold,
or a buy below it, holding the quote token, the one the pool's price is given in (USDG, else WETH, else the
pool's second token). On ibex.farm it is in expert mode.

- It fills as the price moves through it, a little at each step. If the price turns back before it is settled,
  it un-fills the same way.
- It earns swap fees on those trades, unless it is staked in the pool's gauge: then it earns the gauge's
  rewards instead (see `staking`). On ibex.farm, staked is the default in a pool with a gauge; through the API
  the request says so or not.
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
  token. Like the panic sell of a band (see `panic-sell`), it is a sale the owner sets in advance.
- The owner sets an allowance of 0.1% to 10% under the fair price. The sale never goes through for less. If
  the pool cannot take the sale within it, nothing happens and the keeper tries again every cycle.
- The keeper can also hold that sale back, for an hour at most in any 24 hours, while deeper pools IBEX chose
  show a price for the same tokens that is clearly short of the stop.
- That sale costs the pool's fee and slippage, and the exit fee comes off what it pays.
- A stop cannot be set where the price already is. Through the API it must also be at least 1% below the price
  and its average, and the allowance more than the pool's swap fee.

Through the API
- `POST /api/v1/build/limit-order` builds the transactions that place one, unsigned: the approval, then the
  order. The caller names the side, the amount, the width, whether it is settled when filled, an expiry, and
  for a sell order a stop, in the same transaction.
- The caller does not name a price. The vault starts the order at the pool's first whole tick spacing past
  both the live price and the five-minute average. In a pool with wide tick spacing that can be well away from
  the price. The answer shows where it would start and how far that is.
- A narrow order can fill completely and still pay less than the price was when it was placed, because the
  entry and exit fees cost more than the range gains. A wider one fills further from the price. The answer
  gives the figure after both fees and warns when it is under the price now.
- An order with neither a settlement nor an expiry stays until its owner withdraws it. Only a stop, if it has
  one, closes it sooner.
- It must be at least 25 dollars, and the owner's gas tank must hold the minimum (see `gas-tank`).
- A withdrawal cancels an order. Its settings cannot be changed: cancel it and place a new one. Only the stop of
  an order that sells can be set, changed or removed afterwards (`POST /api/v1/build/stop-set` and
  `POST /api/v1/build/stop-clear`).
- All of this can also be done on ibex.farm, in expert mode.
