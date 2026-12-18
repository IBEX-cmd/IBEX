# IBEX: emissions or swap fees

A fixed text from IBEX for programs and AI agents. Checked 2026-12-18. It explains how IBEX works; it is not advice. Live figures are in the API (https://api.ibex.farm/llms.txt), never here; that page also names the other texts.

Some pools on up. have a gauge. In such a pool a position earns one of two things, and its owner chooses which.

- Staked (the default on a pool with a gauge): the vault puts the position in the gauge. It earns the gauge's
  rewards, paid in the gauge's reward token, and does not collect the pool's swap fees.
- Not staked: the position keeps the pool's swap fees and earns none of the gauge's rewards.
- A pool with no gauge has only swap fees.
- The choice is made at the deposit and can be switched at any time. Switching staking off takes the position
  out of the gauge at once and pays the rewards earned so far. Switching it on stakes it again.
- Two calls collect earnings without closing the position. A claim pays the gauge's rewards of a staked
  position. A harvest pays the swap fees of one that is not staked. Each is refused for the other kind.
- Neither waits on a pause, and neither costs anything beyond gas.
- A staked position's exit can wait on the gauge: if the gauge will not release it, the withdrawal waits (see
  `withdraw`).
- A gauge can stop paying rewards. What a gauge pays today says nothing about tomorrow.
