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
7. DONE: fork tests 8/8 vs live RH chain (DeployGraph 3 + VaultLifecycle 5:
   deposit->stake->earn, claim pays exactly 96% (4% fee VERIFIED), keeper
   push->track->snuggle->restake, withdraw-with-keeper-dead, stranger
   rejected). Gotchas encoded in tests: Slipstream pools take tickSpacing in
   the fee field; reward ADAPTER is the gauge depositor; snuggle re-mints a
   new NFT id.
8. Free ultra review -> fix -> testnet 46630 -> guarded mainnet (TVL cap)
# deps: run 'forge install foundry-rs/forge-std' after clone (lib/ untracked)
