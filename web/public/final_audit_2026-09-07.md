# IBEX — whole-codebase security review, 2026-09-07

The launch gate in `product_plan.md` asks for a full review of the whole codebase before
the public open and again before any app-store submission, every finding fixed, and the
result published. This is the first of the two. It was run as five independent reviews in
parallel, one per area, each by a reviewer that had not written the code, followed by a
sixth review of the fix batch. The vault was live throughout; nothing here required a
pause.

## Scope

| Area | What was read |
|---|---|
| Contracts | everything under `contracts/src` (vault, admin satellite, adapters, staking manager, fee helper, zap, gas bank, arb contracts, libraries, interfaces) and the 18 test files; storage layout diffed across the three deployed implementations |
| Keeper and RPC layer | `up_keeper/vaultkeeper.py`, `wallet.py`, `common.py`, `discovery.py`, the deploy script and systemd units, the two keeper test suites |
| Web app | every file under `web/src` (dashboard, board, docs, chart, wallet, chain and data layers), built and lint-checked, with live vault reads to verify the numbers the docs quote |
| Log relay and infra | `web/api/rpc.js`, the Vite config, every deploy script and unit, the fork and probe scripts, the secrets doctrine in `CLAUDE.md` |
| Data pipeline | recorder, discovery, yield model, band recommender, pool scout, shadow manager, cross-checked against the served recommendation file and local telemetry |

Not covered: a Foundry fork run of the contract suites (they need a pinned archive fork
and were reasoned from source and existing tests), and the Vercel platform configuration
outside the repo.

## Summary

No critical finding in any area. By severity, before fixes:

| Area | High | Medium | Low | Fixed in code today |
|---|---|---|---|---|
| Contracts | 0 | 2 | 8 | 0 (need deploys; see below) |
| Keeper and RPC | 2 | 3 | 3 | all except one doc nit |
| Web app | 2 | 3 | 8 | 11 of 13 |
| Relay and infra | 2 | 4 | 6 | all |
| Data pipeline | 2 | 2 | 3 | all except the pricing-seed note |

Every high and every medium outside the contracts is fixed in the same batch as this
page. The contract findings are medium and low, do not put principal at risk from outside
the admin key, and each needs a redeploy or a satellite change, so they are recorded here
with their mitigations and left for a deliberate decision.

## Contract findings (open, with mitigations)

**Medium — the 1-hour notice does not guarantee exit.** `emergencyRevokeNFTApproval` on
the satellite is instant. Revoking the position adapter's operator approval makes every
`withdraw` on that adapter's pools revert, because the adapter's `decreaseLiquidity` and
`collect` are operator-gated. A hostile or compromised admin key could therefore block
exits for the hour a queued malicious `addPoolDirect` takes to mature. `pause()` was
built correctly to leave withdrawals alone; this revoke was not. Mitigation candidates:
queue-gate that revoke when the target is an active pool's registered adapter, or give
the vault an adapter-independent exit path. Until one ships, custody of the admin key is
the exit guarantee, and the docs now say so.

**Medium — the emergency-unstake path can strand a position.** The reward adapter's
`emergencyUnstake` forgets the stake before it knows the gauge released the NFT. If the
gauge's `withdraw` reverts, the NFT stays in the gauge with the adapter believing it is
unstaked; every later route reverts. The adapter is immutable, so the fix is procedural
for now: the runbook requires a simulated `gauge.withdraw` from the adapter's address
before the real call. The contract fix (delete after `ownerOf == vault`, plus an owner
rescue) goes into the next adapter deployment.

**Low.** Adding funds after a silently failed unstake can put principal into an NFT the
gauge still owns; repointing a pool's reward adapter while it has live positions bricks
their exits until it is pointed back (now a documented rule: list a new pool id instead);
the satellite's pool validation accepts a swapped token pair, which lands as a dead entry
rather than a loss (listing rule updated); `setConfig` has no range-bound check;
two-sided deposits rely on the TWAP-to-spot gap alone, which is up to 10.5 percent on
the coarsest pools (a sandwich window on thin meme pools, a few percent of one leg);
the operator's stake-repair path is unreachable through the current satellite, so only
the user can repair a failed deposit-time stake (the app now shows that state and offers
the repair); position ids are keyed without the position manager, so an id collision
across the two venues blocks a rebalance until the colliding position withdraws.

What was checked and found sound: reentrancy guards on every entry, fund attribution by
computed amounts rather than vault balances, fee and referral arithmetic, the slippage and
TWAP guards on single-sided mints and rebalances, withdraw liveness under pause, the
keeper's scope, the satellite's selector whitelist and re-validation at execute, storage
layout across all three deployed implementations, the gas bank's charge bounds, and the
zap's exact-approval and residue rules.

## Fixed today

**Keeper.** The cancel transaction that replaces a wedged nonce used a hard-coded 21,000
gas, which an Orbit chain refuses, so the escape hatch could never fire and a refused
retry never counted toward giving up; both fixed. A failure to read the event log used to
abort the whole cycle before any position was stepped, so an outage on the archive path
silently stopped all keeping while the transaction path was healthy; indexing now fails
on its own and positions are still stepped. Web3's built-in five-fold retry held a dead
endpoint for over a minute before the failover could rotate; disabled. A boot-time blip
used to pin the process to its last-resort endpoint for its whole life; the configured
order is kept. The backfill cursor is saved per chunk. Two transport-class exceptions
that could strike and mute a healthy position are now classified as transport.

**Web app.** The balance-swap quote read the fee from the vault's pool record, which for
up. pools holds the tick spacing, so on every pool with a fee of 0.75 percent or more the
slippage floor sat above any real fill and the swap reverted; the quote now reads the
pool's own fee. A transport failure while listing positions read as "no positions" and
blanked the dashboard; only a real revert ends the list now. The expert-mode delay field
could show one value and submit another after the recommendation seeded the form; it
follows the seed. A failed balance read showed zeros and offered to wrap ETH the wallet
did not need; failed reads keep the previous figures. After a balance swap the form now
holds the post-swap amounts, so a retry never sells twice. A position whose gauge stake
failed at deposit time was indistinguishable from a healthy one; it now carries a "not
staked" chip and a one-click repair. Eleven more vault reverts a user can reach are named
in plain words. Storage access cannot blank the page. A wallet's transient disconnect no
longer forgets the session. Three docs claims were corrected: the daily activity cap is
per position and per wallet, claiming works regardless of compounding, and withdrawals
have a one-minute hold after a deposit.

**Relay and infra.** The public log relay accepted any address, any event and any block
range against a paid archive key; it now accepts only the ten events the dashboard asks
for, from the vault's neighbourhood on the chain, with an upstream timeout, a body cap,
and a clean error instead of a platform failure. The deploy script never restarted the
running services, so a deploy could leave old code running until a crash; it now installs
every unit, enables the keeper, and restarts both long-running services. A stale soak
script defaulted to the wrong box; it now refuses to run without an explicit target and
refuses that box. Secrets that reached process argument lists through curl and the pool
scout now travel on stdin or in-process. One-shot units carry timeouts. The recorder unit
lost its reference to a retired local node.

**Data pipeline.** Zero-liquidity samples, where a pool sits at a bound tick that is not
a price, were simulated as prices and produced absurd net figures for a dead pool; such
samples are dropped, and a pool that is empty now is never recommended. Gauge emissions
were credited from the last reward rate after the reward period had ended; they are now
clipped at the period's end in both the model and the scout. The "conservative" profile
could fall back to a band that rebalanced six times a day; the fallback is limited to the
case it was meant for. Each pool's recommendation now carries its own sample span, and the
scout promotes a pool only on a day of samples. Emissions in the served file now come from
the fixed model on its next scheduled run.

## Not fixed, recorded

- The zap re-centres its planned band on the post-swap spot while the vault centres on the
  5-minute average; the excess is refunded, so it costs fees on the over-sold slice, not
  principal. Low.
- Position lineage reads are keyed by token id alone across the two position managers; an
  id collision can hide a real-PnL trace. Low.
- The real-PnL trace spends ten to fifteen log queries per position; a wallet with many
  positions can exhaust the relay's per-minute budget on one load. Low.
- The testnet build's docs page shows mainnet addresses. Low.
- The pricing graph seeds from the first pool in discovery order rather than the deepest;
  checked benign today. Low.
- Anvil forks carry the archive key in their argument list; anvil has no header-from-file
  option. Documented exception on a single-user box.
- The board's 4 percent performance fee is not deducted from the net figure. Documented.

## The review of the fixes

The sixth pass, over the fix batch itself, found three of the fixes to be no-ops or
wrong before they shipped: the two web fixes that distinguish a network failure from a
contract revert had tested the wrong layer, because the client library wraps both in
the same error class, and the scout's new freshness check read a dictionary that did
not carry the fields. It also found that counting a network outage as a refused
transaction could wedge the keeper. All four were corrected, and the batch was rebuilt
and retested, before deployment. That is the reason the fixes are reviewed and not
just written.

## Follow-up, 2026-09-07 evening: the contract fixes, written and tested

The two medium contract findings and two of the lows now have code, reviewed by a seventh
independent pass and covered by tests. None of it is live yet; this section says exactly what
is, so the page stays true while the deployments wait for their timelocks.

- **Admin satellite v5** (`contracts/src/IbexAdminSatellite.sol`): the NFT-approval revoke has
  no instant path any more and queues like the grants it undoes, so no single instant call can
  block withdrawals; a listing with the token pair swapped is refused at execute; and the
  operator's stake repair reaches the vault through a passthrough. The satellite fork suite
  runs 18 tests, three of them new, all green. Status: **live.** v5 is
  `0x337f6b624EE166827f3BFe5c472171483E9eD2D9` (deploy block 57003156); the handover from v4 ran the same
  evening by the sequence that moved v3 to v4 on Sep 3 (three queued calls, one hour, execute,
  accept). The vault, its admin plane and the upgrade path are owned by v5. The first medium
  finding above is therefore closed: no instant admin call can block a withdrawal.
- **Aerodrome reward adapter** (`contracts/src/adapters/AerodromeRewardAdapter.sol`): the
  emergency unstake keeps its stake record until the vault actually holds the NFT, so a gauge
  that refuses to release leaves a retryable state instead of a stranded one; a vault-owner
  rescue returns an NFT that left the gauge but did not reach the vault; and the emergency
  paths admit the vault owner directly. That last change came out of the review of the fix:
  the existing runbook reached the emergency path by repointing the adapter's staking manager
  to an EOA for two queued hours, and during that window every staked withdraw on the adapter
  reverted. A second review pass over the final source added one hardening (a re-run of the
  emergency call resumes from wherever the NFT is) and four tests; eleven mock-based tests cover
  every branch. Status: **deployed** as adapter v2 at `0x8CdbBA7131b6ef562f4B1A2c1149858154C02947`
  (block 57065239, bytecode verified against the build) and named in every gauged listing from
  now on. The adapter is immutable and repointing live positions to a new one bricks their
  exits, so the sixteen entries listed before today stay on v1, whose runbook names the
  exit-blocking window and keeps it as short as the queue allows.
- **Documented, not coded:** ten of the older phantom fee-helper entries carry their token pair
  in name order rather than address order. Harmless (they hold only token allowances), but a
  re-listing of one must sort the arguments under v5. The listing runbook says so.

## Method note

Each reviewer worked from the source and the deployed addresses, with live reads where a
claim could be verified on chain, and reported only defects with a concrete failure
scenario and a minimal fix; style and hypothetical scale were out of scope. The fix batch
was then reviewed the same way before it was deployed. The next review of this kind is
due before the store submission, on whatever the code looks like then.
