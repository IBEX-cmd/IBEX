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
4. Zap periphery: ETH in -> wrap/swap/mint/stake; zap-out on withdraw
5. Fee plumbing at 4% performance (Snuggle ships 15% — config change)
6. One-click withdraw: user-signed vault.withdraw(), atomic, keeper-free
7. Foundry fork tests vs live RH chain (FORK_RPC=blxrbdn), mirroring the
   Python suites' scenarios + MaxFi's V22-V40 audit checklist
8. Free ultra review -> fix -> testnet 46630 -> guarded mainnet (TVL cap)
# deps: run 'forge install foundry-rs/forge-std' after clone (lib/ untracked)
