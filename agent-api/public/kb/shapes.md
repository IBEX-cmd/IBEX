# IBEX: shapes (curve and bid-ask)

A fixed text from IBEX for programs and AI agents. Checked 2026-12-15. It explains how IBEX works; it is not advice. Live figures are in the API (https://api.ibex.farm/llms.txt), never here; that page also names the other texts.

A shape is a position made of more than one range, built and kept as a group. Beside the plain band IBEX has
two: a curve and a bid-ask. Both are in the site's expert mode.

Curve
- One to four nested ranges centred on the price, each twice as wide as the last. The core is offered
  the largest share of each token: 100, 60/40, 50/30/20 or 40/30/20/10 percent for one to four shells.
- Where the shells overlap the liquidity stacks, so the position is deepest at the price and thins outward. The
  outer shells keep earning, more thinly, through a move that would have put a narrow band out of range.
- It takes both tokens. What the shells cannot place at the price comes straight back in the same transaction.
- The shells are placed on the pool's five-minute average price. A deposit or a move is refused while the live
  price is not inside the core.
- The keeper moves the whole group once the price has left the core for the delay.

Bid-ask
- Two ranges of the same width: a bid entirely below the price, holding the quote token, and an ask entirely
  above it, holding the other token. Each holds what you give of its token: IBEX does not make the two sides
  equal. The price's own step between them is left empty, and nothing earns while the price sits there.
- When the price moves into the bid, the bid buys and earns. When it moves into the ask, the ask sells and
  earns.
- Once the price has crossed one side entirely the group holds one token. After the delay the keeper builds a
  single range of that token against the price, and from then on it is one range at a time.

What both cost, and what they cannot do
- A move unwinds and builds every range again: a three-shell curve is 4 to 5 million gas against about 1.6
  million for a band, charged to the owner's gas tank. Because that cost is the same whatever the position's
  size, it weighs far more on a small position.
- A shape never compounds: its fees are paid to the owner's wallet at every move.
- A shape does not take added funds. It is grown by opening a second position.

The API opens one with `POST /api/v1/build/shape`; on ibex.farm it is in expert mode. The positions answer shows it
with `strategy` "curve" or "bidAsk". The API also builds its withdrawal, its harvest or claim, its staking and a
change of its settings. It can carry no panic sell.
