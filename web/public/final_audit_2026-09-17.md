# IBEX — whole-codebase security review, 2026-09-17

The launch gate in `product_plan.md` asks for a full review of the whole codebase before the
public open and again before any app-store submission, every finding fixed, the result
published. The two passes of 7 September covered V1 and the code as it stood that evening.
Since then IBEX V2 went live (the diamond, shapes, two facet cuts for the emissions-or-fees
choice), the dashboard's history moved to our own log index, and the relay gained an edge rate
limit. This is the review of that code: five independent reviewers in parallel, one per area,
each reporting only defects with a concrete failure scenario, then a sixth pass over the fix
batch. The vault was live throughout; nothing here required a pause.

## Scope

| Area | What was read and run |
|---|---|
| Contracts | everything under `contracts/src` (V1 vault and libraries, admin satellite, adapters, staking manager, fee helper, zap, gas banks, arb contracts) and `contracts/src/v2` (the diamond core, AppStorage, PositionBase, all eight facets, LibShapes), every deploy and cut script, all 26 test files; `forge build` and the seven V2 fork suites at the pinned block (91 tests, green); two fork tests written in a scratch project to prove the two findings that needed proof |
| Keeper and RPC layer | `up_keeper/vaultkeeper.py`, `vaultkeeper_v2.py`, `wallet.py`, `common.py`, `discovery.py`, `tg.py`, `feedlogs.py`, the units and deploy scripts, both keeper unit suites (141 checks, green), cross-checked against the installed web3 sources; read-only checks on the box (deployed modules byte-identical, env permissions, journals, unit limits) |
| Web app | every file under `web/src`, built, type-checked and linted; live reads of both vaults' fee parameters, the staking flag of live positions and the active flag of all 54 listed pools; the deployed bundles fetched and compared with the source |
| Log relay and infra | `web/api/rpc.js` and its tests (23, green), `scripts/log_index.py`, every deploy script and unit, the fork and probe scripts, the secrets doctrine; five harmless requests to the live relay; read-only checks on the box, including one `eth_getLogs` past head against the archive provider to settle whether a lagging node truncates or refuses (it refuses) |
| Data pipeline | recorder, discovery, yield model and report, band recommender, pool scout, shadow manager and its replay, the price side of the log index, the retired stock scripts (confirmed disabled); the served recommendation file checked pool by pool against the rules that produce it; the chain's block rate measured from the recorder's own samples |

Not covered: the Vercel platform configuration outside the repository (the firewall rule is
verified by behaviour, not by reading it), and phone wallet flows on a device.

## Summary

No critical finding in any area. By severity, before fixes:

| Area | High | Medium | Low | Fixed in code today |
|---|---|---|---|---|
| Contracts | 0 | 1 | 5 | 0 (need a cut; see below) |
| Keeper and RPC | 1 | 4 | 11 | all but three lows |
| Web app | 1 | 2 | 5 | all |
| Relay and infra | 1 | 3 | 8 | all but the housekeeping low |
| Data pipeline | 0 | 3 | 8 | all but one low |

Every high and every medium outside the contracts is fixed in the same batch as this page.
The contract medium needed a facet cut through the timelock; it was cut the same morning
(see the finding for the dates), so nothing of medium weight remains open.

## Contract findings (open, with mitigations)

**Medium — emissions earned before a reward-adapter repoint are stranded.** V2 fixed V1's
repoint trap for the NFT itself: each range remembers the adapter that holds it, so unstake
and claim still reach the gauge after the pool's adapter changes. But every place that splits
the rewards those calls sweep into the diamond names the pool's *current* adapter, and the
shared library skips the whole reward branch when that adapter is zero. So after the runbook's
own dead-gauge step, `updatePoolRewardAdapter(id, 0)`, a claim succeeds, reports the UP earned,
and pays nothing; the UP sits in the diamond, which has no rescue for it. Reproduced on a fork:
a six-hour stake earned 6.987 UP, the repoint to none ran, the claim returned that figure and
delivered zero. A repoint to an adapter with a different reward token does the same.
Mitigation in force: the runbook now forbids a repoint to none, or across reward tokens, on a
pool with staked V2 ranges; a dead gauge is handled by a faithful relist under the same id,
which the satellite allows. Fix, built and cut on 17 September (diamondCut #3, executed 10:50 UTC): the holding adapter is
resolved before the unstake and the split goes through it, and the fees-mode switch splits the
same way instead of refusing. Five facets replaced; five new fork tests; reviewed independently.

**Low.** The shared staking manager's public stake function can put a range into the gauge
behind the diamond's back, ignoring the owner's fees choice and leaving no note of which
adapter holds it; harmless until a repoint, after which that range's exit reverts until the
admin repoints back (owner-triggered, admin-recoverable; runbook check added). Keeper-triggered
two-sided mints now exist for shapes and mint with zero minimums, so the TWAP-to-spot window
recorded at gate 1 now also applies to a re-cut, not only a deposit; same bound, wider trigger.
Rotating the staking manager grants the new fee helper no allowances, so owner and treasury fee
legs would be forgone silently until every pool is relisted (runbook rule). Fee-on-transfer
tokens make every re-cut revert while withdrawals keep working (listing rule: none on V2). A
group re-cut costs roughly ten times a band re-centre, so a zero delay on a thin pool can spend
an owner's tank at the daily cap; the defaults for shapes should not offer zero.

What was checked and found sound: principal custody on every path, withdraw liveness under
pause, delisting, repoint and a revoked token allowance, the fees-or-emissions flag at every
stake and unstake site, fee and referral arithmetic, storage layout across the facets, the
selector sets of both cuts against every facet's surface, reentrancy through the shared guard,
the shape geometry and its clamps, the gas bank's charge bounds, and the binding of every
adapter to the diamond.

## Fixed today

**Web app.** The reader of V2 positions asked the wrong ABI for the emissions-or-fees flag, so
the read always failed and the fallback reported every position as staked: a position whose
owner had chosen swap fees would have shown as "not staked" with a prominent repair button that
quietly reversed the choice, and its fee figure and claim button would never appear. The flag
is read from the right ABI, a failed read now shows as unknown and hides every action that
depends on it, and the build fails if the entry ever leaves the ABI again. The balance-swap
floor was derived from the modelled post-swap price, so on a thin pool the real tolerance was
the 1 percent on screen plus part of the swap's own impact; the floor now sits 1 percent under
the expected fill and a swap that would move the price more than 3 percent is declined with
the reason. The 4 percent fee was hardcoded in the earnings line and read from V1 only in the
referral card; both read the live figure per vault. Every optional number in the band file is
validated, so a malformed publish cannot blank the dashboard. A paused vault or an inactive
pool is refused before any approval is signed. The referrer is captured once per form, not
re-read at submit. The ops page uses the guarded storage helpers. The docs' contract list names
the V2 diamond, its gas bank and its timelock.

**Relay and infra.** The function behind `/api/rpc` also answered on `/api/rpc/` and
`/api/rpc.js`, which the edge rate limit's exact-path rule does not cover; the handler now
refuses every alias itself, and the firewall rule is to be widened to match. A stale or
unreachable index used to drop the dashboard's history to the upstream, which cannot answer
those queries at all; the relay now serves the last good index for a day, keeps its in-memory
copy through a transient Blob failure, validates every entry at load, and tells the client the
block the history runs to. The log index published 160 price files in one blocking pass that
could hold the event index for minutes; it now publishes a dozen per cycle. Its saves fsync
before the rename, it waits 200 blocks behind head instead of 5 (the provider's replicas
disagree by more), and it prunes the price series by time rather than by a block count that
assumed a quarter of the real block rate and kept twelve of the thirty days it claimed. The
deploy script waits out the first restart window and fails on any unit that died or restarted.
The daily watch on the box now also reports a published index older than 30 minutes.

**Data pipeline.** The recommender's sweep used even step counts on three of its seven rungs,
which the deposit form (since 16 September) bumps to the next odd count, so a card's figures
described a band 5 to 14 percent narrower than the one deposited; the sweep is odd-only, and
the model's placement of the first band now mirrors the vault's exactly (it had followed the
retired engine). The conservative profile equalled balanced on 40 pools and was narrower on
one, because the rule only applied when a wider rung existed and inverted on a negative best;
the sweep reaches wider rungs on fine spacings, the profile is omitted rather than duplicated
when nothing wider qualifies, the negative case compares correctly, and the run refuses to
publish a file that violates the ordering. The fee-cap count the model keeps is now emitted per
profile, a fees-if-unstaked figure measured on a fully staked pool is flagged as not measurable,
a pool whose telemetry went quiet gets no card, a syntactically broken candidates file costs
only the candidates instead of all telemetry, a failed pool-type sub-call aborts the discovery
pass instead of mistyping the pool, and the replay and report loaders no longer read the whole
history on the 1.9 GB box.

**Keeper.** A reset of the keeper's state file, or a long outage of the one provider that
serves event logs, used to send the keeper into an unbounded backfill of 500-block chunks,
three log calls each, before it stepped a single position: hours during which nothing was
kept and nothing said so. The three calls are one call now, the work is bounded per cycle,
positions are stepped on the partial index, and a backfill more than an hour behind is
journaled and alerted. The alert stamp was consumed before the send, so a Telegram timeout
muted that state for a day; it is stamped on success, and a failed send retries in ten
minutes. A dead log path never alerted; it does, once a day. Transaction fees were left to
the library's defaults, which have no ceiling and a 1 gwei floor on the tip when the fee
query fails; fees are explicit now, the tip is capped, and a base fee above 5 gwei holds
every send with a journal line instead of a strike. A "transaction already known" answer
from a second endpoint was treated as a failed broadcast, which could untrack a real
transaction; those answers count as sent and the receipt is awaited. The bump path persists
before it broadcasts, "gas required exceeds allowance" counts as out of gas, receipt polling
runs once a second instead of ten times, contract reverts are not retried as if they were
transport errors, and the V2 keeper checks the position struct's layout at boot and refuses
to run if the fields it reads by index have moved. Liveness: the keepers now report to
systemd's watchdog each cycle, a hang is restarted, and five failed starts in ten minutes stop
the unit and send one Telegram line. Three tests that passed for the wrong reason were
rewritten, and the wallet's send path has a unit test for the first time.

## Not fixed, recorded

- ~~Tracking-only keeper charges at zero rebalances are not in the recommender's gas figure.~~
  Closed 17 September: the model counts exits and the recommender prices an exit that comes
  back on its own as two tracking calls.
- ~~The strike mute is flat at an hour and not persisted.~~ Closed 17 September: the mute
  doubles per episode up to a day, the episode count is persisted, and the third episode sends
  one Telegram line a day; a clean step resets it.
- ~~Twelve retired engine and node units remain under `deploy/`.~~ Removed 17 September, with the
  bootstrap note that still pointed at a deleted deploy script.
- ~~Docs still describe the shadow manager's cadence as 30 minutes.~~ Corrected.
- Each deploy now appends its git revision and time to `deploy_rev.txt` on the box (keeper L11).
- The relay's price-window queries still travel to a provider capped at 500 blocks; the
  400-block window fits, wider ones do not. Known since 11 September.

## The review of the fixes

The sixth pass, over the fix batch itself, found three of the fixes short of their finding
before they shipped. The log index's new publish timeout had been passed as the file's CDN
cache age instead, so the timeout was unchanged and price files were cached for 20 seconds
rather than five minutes. The daily check of the published index read the CDN copy's
last-modified header, which is the edge's fetch time and not the upload time, so it would have
alarmed on a fresh index after an idle night and stayed quiet on a dead one; it now judges on
the box, from the service's own publish lines. And serving the last good index for a day is
right only if the client can say the history is behind; the relay now exposes how far the
served history runs and the real-PnL line says so when it is more than half an hour behind.
It also measured that the Blob CDN, after an idle spell, answers the first request with a copy
well past its cache age, so the relay fetches an old-looking file once more before trusting
it. Two lows in the batch were corrected too: "replacement transaction underpriced" had been
treated as our own transaction in flight when it means another holds the nonce, and the
migration of the price series to time-based pruning would have kept 42 days rather than 30
for a month. All of it was corrected, rebuilt and retested before deployment. That is the
reason the fixes are reviewed and not just written.

## Explorer verification

Robinhood Chain is covered by Etherscan since 14 September. Every live V2 contract was
submitted there with the standard JSON of the repository build; all 19 are source-verified
as of the morning of 17 September (Etherscan's indexer lagged on two for a night).
Blockscout keeps the earlier verifications. The V1 set followed on 17 September: all 13 submitted are verified,
three of them (the vault implementation, its library and timelock v6) and the gas bank from the
build of 7 September, whose sources moved afterwards. The retired v1 reward adapter (from the deploy-day
build) and the two OpenZeppelin proxy contracts followed on 18 September, so every contract
IBEX has ever put on this chain is source-verified there.
