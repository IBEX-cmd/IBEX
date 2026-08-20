# upkeeper contracts (Phase B)

Non-custodial vaults for Robinhood Chain CL pools. Base: Snuggle (MIT,
mirrored in ../reference/maxfi/) — per-user position isolation, keeper can
rebalance/compound only, withdrawal works with keeper dead.

## Key finding (2026-08-20)
up. IS a Slipstream fork and MaxFi's Aerodrome adapters target Slipstream —
interfaces match up.'s deployed ABIs byte-for-byte (MintParams w/
tickSpacing+sqrtPriceX96; gauge deposit/withdraw/getReward(tokenId)).
=> Adapters deploy UNCHANGED with up. addresses (NFPM 0x07F44c…, CL factory
0x1ac9dB…, Voter 0x7F749f…, UP as reward token). Fee = setPerformanceFee(400)
call. The ONLY new Solidity: the Zap periphery. Everything else ships as
audited bytecode with our constructor args. Full stack compiles: solc 0.8.33
via-IR (matches their production build).

## Worklist
1. Vendor + strip SnuggleVaultUpgradeable, SnuggleRebalanceLib, TickMath,
   IPositionAdapter/IRewardAdapter (drop: referral tracker, multi-DEX
   adapters we don't use, Chainlink keeper glue)
2. ~~SlipstreamPositionAdapter~~ DONE: AerodromePositionAdapter deploys as-is (interface identical)
3. ~~SlipstreamRewardAdapter~~ DONE: AerodromeRewardAdapter deploys as-is (UP in the reward-token slot)
4. ~~Zap contract~~ CANCELLED for v1: vault binds owner to msg.sender (no
   depositFor), and a zap contract would custody positions. Instead the
   ETH-in flow is FRONTEND-ORCHESTRATED (router accepts native ETH; swap ->
   approve -> deposit, wallet-batched). Zero new Solidity shipped. Zap+
   depositFor = v2 candidate, reviewed together.
5. Fee plumbing at 4% performance (Snuggle ships 15% — config change)
6. One-click withdraw: user-signed vault.withdraw(), atomic, keeper-free
7. DONE: fork tests 20/20 vs live RH chain (DeployGraph 3 + VaultLifecycle 14
   + shared 3: deposit->stake->earn, claim 4% split treasury-verified, keeper
   push->track->snuggle->restake, manualSnuggle (+in-range revert),
   single-sided deposit, referred claim, withdraw variants (keeper-dead /
   returnNFT / while-paused / min-hold), keeper blocked on autoSnuggle-off,
   feeHelper allowance). Gotchas encoded in tests: Slipstream pools take
   tickSpacing in the fee field (fee MUST equal tickSpacing in addPoolDirect);
   reward ADAPTER is the gauge depositor; snuggle re-mints a new NFT id.
8. Fable audit round DONE (2026-08-20). Runbook rules it produced, now
   encoded in Deploy.s.sol (all wiring runs IN the broadcast, key = OWNER):
   - V19-I-06 PHANTOM POOL: FeeTransferHelper only gets the vault's ERC20
     allowance by being registered as positionAdapter of a phantom pool via
     addPoolDirect. Skipping it silently strands trading-fee performance/
     referral/compound legs in the vault (all try/catch'd, no rescue fn).
     EVERY future pool with new tokens needs its own phantom entry.
   - rewAdapter.validatePool(pool) before every real addPoolDirect (dead
     gauge = deposits sit unstaked earning zero, silently).
   - performanceFeeBps initializes at 1500; the 400 setter is part of the
     same broadcast so no 15% window exists.
   - ReferralTracker is NOT deployed (referral accounting = events only:
     ReferralPaid/ReferralPaymentRedirected). Deploying it later needs BOTH
     sm.setReferralTracker(t) and t.setEarningsRecorder(sm).
   - UI notes: rangeWidthBps is raw TICKS (floored to a spacing multiple,
     min 1 spacing; placement is asymmetric for even spacing counts — show
     the post-rounding range); withdraw locked 60s after deposit; frontend
     must call claimStakingRewards, never harvest() (reverts for staked
     positions, i.e. all of ours); PoolAdded.fee is a tickSpacing, not a
     fee tier; before adding any pool check its observation cardinality
     (fresh pool = cardinality 1 = every TWAP call reverts).
9. Free ultra review -> fix -> testnet 46630 -> guarded mainnet (TVL cap)
# deps: run 'forge install foundry-rs/forge-std' after clone (lib/ untracked)
