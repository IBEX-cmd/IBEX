# IBEX: the panic sell

A fixed text from IBEX for programs and AI agents. Checked 2026-12-18. It explains how IBEX works; it is not advice. Live figures are in the API (https://api.ibex.farm/llms.txt), never here; that page also names the other texts.

A plain band can carry a panic sell: a price below the band at which the keeper closes the position and sells
what it holds back to the quote token, the one the pool's price is given in (USDG, else WETH, else the pool's
second token). IBEX does not swap when it moves a band; this sale, and the stop on a sell order (see
`limit-orders`), are the exceptions.

- Below its band a position holds only one token, the one that fell. The panic sell sells all of it for the
  pool's quote token and pays the owner. The position is closed.
- It waits for both prices: the pool's live price and its five-minute average must both have fallen to the
  panic price.
- The keeper can also hold the sale back, for an hour at most in any 24 hours, while deeper pools IBEX chose
  show a price for the same tokens that is clearly short of the panic price.
- It never sells for less than its allowance under the fair price. The allowance can be 0.1% to 10%. On
  ibex.farm it is 3% unless the owner changed it; through the API the request names it. `stop` in the positions
  answer shows it. The fair price is the five-minute average, or the live price when that pays more.
- On a pool that cannot take the sale within the allowance, nothing happens and the keeper tries again. The
  panic sell stays set. It is not a guarantee of a price or of a time.
- Its price stays where the owner set it. When the keeper moves the band, the panic price does not move along.
- It does not depend on auto-rebalance: with auto-rebalance off, a panic sell that is set still fires.
- It is a swap and an exit. It costs the pool's fee and slippage, IBEX's exit fee comes off what the sale pays
  (see `fees`), and the keeper's gas comes from the owner's gas tank (see `gas-tank`).
- The keeper does not carry it out while the vault is paused, after the pool is delisted, with a gas tank
  under the floor, or while the position is set aside as too small to manage (`parked`). It can also wait, up to
  a day, once a daily ceiling has been reached (see `rebalance`) or after the keeper's attempts have failed. The
  owner can always withdraw the position themselves (see `withdraw`).
- It is set with the deposit, or later, and can be changed or removed at any time. It cannot be set where the
  price already is. Through the API it must also be at least 1% below the price and its average, and the
  allowance more than the pool's swap fee.
- The API has no Uniswap V4 pools. On ibex.farm a band there can carry a panic sell too, except in a pool priced
  by its own trading; it waits for more prices than the two above.
- The API builds the transaction that sets or changes one (`POST /api/v1/build/stop-set`) and the one that
  removes it (`POST /api/v1/build/stop-clear`). It can also be done on ibex.farm. The API cannot set one in the
  same transaction as a deposit: it is a second transaction, and until that has landed the position has none.
