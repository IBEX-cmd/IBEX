# IBEX: leaving

A fixed text from IBEX for programs and AI agents. Checked 2026-12-18. It explains how IBEX works; it is not advice. Live figures are in the API (https://api.ibex.farm/llms.txt), never here; that page also names the other texts.

Only the address that opened a position can withdraw it, and the vault pays out only to that address. There is
no notice period.

- The one lock: the vault refuses a withdrawal in the first minute after the deposit.
- A withdrawal closes the whole position. It pays what the band holds at that moment, in the pool's two tokens
  or in one of them when the price is outside the band, less the exit fee (see `fees`), plus fees and rewards
  not yet collected.
- There is no minimum payout and no deadline on chain. The API's forecast is an estimate at one block, not a
  floor.
- Leaving never depends on the API. The owner can always call the vault directly:
  `withdraw(uint256 positionId, bool returnNFT)` with `returnNFT` false, sent from the position's owner. The
  vault's address is in the guide.
- A pause does not stop a withdrawal.
- Two things outside the vault can make one fail. A token that its issuer has paused makes it fail until the
  token is unpaused. A staked position whose gauge will not release it waits at least a day for IBEX to take
  it out, and longer if the gauge itself will not let go.
- After every withdrawal, compare the wallet's token balances with what was expected. If a token refuses the
  transfer to the owner at that moment, the withdrawal still succeeds and that token stays in the vault.
- The gas tank is separate and is withdrawn by its own call.
