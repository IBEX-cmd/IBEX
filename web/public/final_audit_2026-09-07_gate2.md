# IBEX — second launch-gate review, 2026-09-07 (evening)

The launch gate in `product_plan.md` asks for a full review before the public open and
again before any app-store build. This is the second, run the same evening as the first,
over the code as it stood after the first batch, admin satellite v5 and reward adapter v2
included. Same shape: five independent reviewers in parallel, one per area, each reporting
only defects with a concrete failure scenario, then a sixth pass over the fix batch. The
vault was live throughout; nothing here required a pause.

## Summary

| Area | High | Medium | Low | Fixed in this batch |
|---|---|---|---|---|
| Contracts | 0 | 0 | 3 | 0 (documented; three v6 candidates and one upgrade candidate for decision) |
| Keeper and RPC | 0 | 1 | 6 | all |
| Web app | 0 | 4 | 8 | all (one as a docs correction) |
| Relay and infra | 0 | 1 | 6 | all in code; one box reboot and one ssh alias left to the operator |
| Data pipeline | 2 | 3 | 3 | all |

No critical finding. Every live contract's runtime bytecode was compared with the repository
build and matches byte for byte outside immutables; adapter v1 matches the pre-change source.

## The two highs

**The yield model credited swap fees to staked positions.** On this exchange a position
staked in a gauge earns emissions instead of swap fees: its share of fees goes to the gauge,
the pool's fee-growth counter only moves for the unstaked slice, and the adapter's own collect
returns zero while staked. The recorder's telemetry shows it directly: hundreds of tick-moving
intervals with staked liquidity equal to total liquidity and no fee growth. The model applied
the fee term to every pool, so on the sixteen gauged pools roughly forty percent of the gross
income shown was income the position cannot receive, and thirty-one profiles were net-positive
only because of it. Fixed: the fee term applies to fee-lane pools only; the served file is
regenerated; the docs, the board's pick label and the dashboard's window text now say what
each lane earns.

**The recommender loaded the whole telemetry history.** Parsed into memory it had reached
one gigabyte on a box with under two gigabytes and no swap, growing fifty megabytes a day: an
out-of-memory kill within about a week, after which the served file would have aged silently.
Fixed: a bounded window, which is also a better answer (a recent rate rather than a
lifetime average). The first run with seven days still peaked at 1 GB because the daily files
have grown with the pool count, so the window is five days; memory scales with pools times
days and the unit's peak is worth watching as the scout keeps listing.

## Fixed in this batch

**Keeper.** A web3 sentinel string for a missing revert-data field read as a selector and
would have struck a healthy position three times into an hour's mute; only hex is data now.
Two more response-shape exceptions are classed as transport, never a strike. A nonce gap
after a dropped transaction used to wedge the keeper permanently, across restarts; once every
escalation is exhausted the gap is detected, the record forgotten and the next send refills
it (a low count before that point is treated as node lag, and the record kept). A refused
bump now persists the attempted transaction so the next escalation compounds instead of
re-signing the same fees. A nonce consumed without a visible receipt is journaled as such,
not as mined. An hourly runway check journals a low keeper balance before the first refused
send. A full disk is the keeper's fault, not the position's. The redaction list covers a
second token-bearing endpoint the box already holds.

**Web app.** The first batch's "name every revert" change had inverted the empty-revert
detector, so a decoded error such as an expired deadline was told to re-price; the rewrite
now applies only when no name decoded, and every other error message carries the decoded
name. A retired injected wallet could overwrite the live account while WalletConnect held the
session; account events are scoped to the live provider. A balance-and-deposit whose live
re-quote could not size a swap fell through to a single-sided range order with auto-rebalance
on; it now refuses and asks for a re-quote. A receipt-wait timeout on the swap could leave
the form with pre-swap amounts; the wallet layer keeps polling for the receipt instead of
throwing. Deposit and add-funds forms are keyed on the account. The zap's own errors are named,
and its slippage refusal explained. Fee-lane pools gained a "Claim fees" action the docs had
promised. A malformed profile in a published recommendation file no longer blanks a pool's
page, and a render error anywhere shows a message instead of a white page. Docs corrections:
the instant tuning knobs and the fee ceiling are stated; the review counts and the adapter
status are current; the spot-versus-average refusal is described for the deposit kind it
applies to; the gas tank wording is exact.

**Relay and infra.** The log relay bounded what could be asked but not how much: the two
universal DEX events could be asked of any address over the whole chain, billed to the paid
key, and the per-address throttle multiplied by instance count. Price-window queries now need
a numeric range within the dashboard's widest window, every other event may only be asked of
the three contracts that emit it, and an instance-wide budget caps cost by instance count. A
validator test runs before every build so a loosened allowlist cannot ship. The deploy script
installs dependencies before it replaces code, so a dependency failure aborts with the old
tree intact. The daily disk watch prints its measurement before it needs the alert token.
Three scripts that targeted retired machines are deleted; two docstrings pointed at a retired
host.

**Data pipeline.** Besides the two highs: a pool needs a day of samples before it gets a
card, the same bar the scout applies before proposing one; a run whose newest sample is over
three hours old fails instead of restamping old numbers as fresh; the recommendation file is
written atomically for its two unguarded readers; the recorder falls back to the last saved
pool set when discovery fails at startup instead of crash-looping into a telemetry blackout;
the replay scorer applies the same live-sample guard as the recommender; the scout marks a fee
figure it could not volume-check as unverified.

## Contract findings, open, with mitigations

All low. They are recorded here and in the deployment runbook's standing cautions.

- **`removePool` does not stop rebalances on the removed pool on chain.** The keeper holds
  positions of an inactive pool within its hourly cache refresh, so the exposure is that
  window plus a user's own manual rebalance. Pair `removePool` with `pause()` for a hostile
  pool. Contract fix for the next vault upgrade, after deciding whether positions on a removed
  pool should keep auto-rebalancing.
- **A re-listing under an existing id overwrites the adapters unchecked.** Re-adding a v1 pool
  with adapter v2 would strand its staked positions. Rule: a relist names the original
  adapters; the "v2 for new listings" rule is for new ids. Satellite v6 candidate: refuse a
  relist that changes the pool or either adapter.
- **The instant token-allowance revoke aimed at the fee-transfer helper forfeits users'
  fees.** Never use it against the helper. Satellite v6 candidate: queue that pair.
- Also for v6, from the web review: queue the performance-fee and config setters, so a fee
  change gets the same hour of notice as everything else.

## Follow-up, the same night: the contract lows, closed

All three contract lows and the vault-side candidate were decided and shipped the same
night, each reviewed independently before deployment and verified on chain byte for byte
against the build.

- **Admin satellite v6** at `0x0D82A65fB3436Cb9692D777452e102788ffA8c68` (block 57111251), handover from v5 by the same three-call
  sequence. A re-listing under a known id must keep the pool and both adapters, with the
  gauge-liveness probe applied only to a new reward adapter so a removed pool whose gauge died
  stays re-listable. The token-allowance revoke aimed at the fee-transfer helper is queue-only;
  other spenders stay instant. The performance fee and the tuning settings are queued, so a fee
  change gets the hour of notice. 23 fork tests, five new.
- **Vault implementation** at `0xd9251709415ef508c17b6151b06fbdc8Dd3Bb212` linked to a new rebalance library at `0x492880185A571E0D11272B85dfcF37542fC752CD`, upgraded
  through the v6 queue. `removePool` now stops the keeper's and the owner's own rebalances on the
  pool as well as deposits; withdrawals are untouched. The manual rebalance gate moved into the
  library, which freed 212 bytes in a vault that was 12 bytes from its size limit. Storage layout
  unchanged, all 14 fork suites green (135 tests), the keeper treats the new revert as a benign
  hold. Decision recorded with it: a pool is retired quietly by hiding it in the app, not by
  removing it, since removal now stops keeping.
- The box was rebooted onto the pending kernel with both services back, and the retired
  host's ssh alias is gone from the operator's machine.

## Left to the operator

- Both items (the pending kernel reboot and the retired ssh alias) were done the same night;
  see the follow-up above.

## The review of the fixes

The sixth pass, over the fix batch, found six lows and no wrong fix: three places where
the board and dashboard text still credited swap fees to gauged pools, one path in the
wallet layer that still reported a consumed nonce as mined, a first-phase deploy step that
would fail on a fresh box with no tree yet, and three docs phrasings (a pool count that
should have said "gauged", a manuscript sentence behind the served docs on the adapter
status, and "delays" listed among the instant knobs when delay bounds are constants). All
six were folded and the batch rebuilt and retested before deployment.

## Method note

As before: each reviewer worked from the source and the live addresses, with live reads
where a claim could be verified on chain or on the box, and reported only defects with a
concrete failure scenario and a minimal fix. The fix batch was reviewed by a sixth pass
before deployment. The next review is due when the code changes materially, and in any
case before a store submission.
