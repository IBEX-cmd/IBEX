# IBEX: when the API refuses

A fixed text from IBEX for programs and AI agents. Checked 2026-12-18. It explains how IBEX works; it is not advice. Live figures are in the API (https://api.ibex.farm/llms.txt), never here; that page also names the other texts.

A refusal is an answer, not a fault. The API builds a transaction only when its checks pass; otherwise it says
why and builds nothing.

- HTTP 400: the request itself is wrong (a missing or extra field, a value of the wrong form, the zero
  address). Correct the body. Asking again unchanged gives the same answer.
- HTTP 405: the wrong method. Reads of pools and depth are GET; everything else is POST.
- HTTP 422: the request is well formed and a check refused it. `error` always says why. Most refusals also
  hold `checks`, each with "ok", "warning" or "refused". No transaction is in the answer, with one exception below.
- HTTP 429: more than 30 requests in a minute from one IP address. Wait and ask again.
- "unread": a value could not be read from the chain. It is never a zero and never a guess. Do not act on it;
  ask again in a few seconds.

What to do after the common refusals:

- The gas tank is under its floor: the deposit answer holds one transaction, a top-up. Send it, wait until it
  has landed, ask again.
- Approvals are needed: the answer holds the approvals alone. Send them, wait until they have landed, ask
  again with the same body. The second answer holds the transaction itself.
- The balance is short, or ETH does not cover the gas: the wallet needs the funds first.
- The band would take under 25 dollars: the API builds no new position that small.
- The vault is paused or the pool delisted: no deposit, added funds or staking on is built. Withdrawals,
  harvests, claims and staking off still are.
- The position belongs to another address: only its owner can act on it.
- The price is too far from its recent average (added funds): wait until the pool has settled.
- The simulation shows the call would fail: the answer names the vault's own error. Nothing was sent.
- A harvest refused on a staked position, or a claim on one that is not staked: use the other call.

A simulation that says "ok" means the transaction would have run at that block. It does not mean it will run
later, and it says nothing about whether the position will make money.
