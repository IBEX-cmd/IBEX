# upkeeper contracts (Phase B)

Non-custodial vaults for Robinhood Chain CL pools. Base: Snuggle (MIT,
mirrored in ../reference/maxfi/) — per-user position isolation, keeper can
rebalance/compound only, withdrawal works with keeper dead.

## Worklist
1. Vendor + strip SnuggleVaultUpgradeable, SnuggleRebalanceLib, TickMath,
   IPositionAdapter/IRewardAdapter (drop: referral tracker, multi-DEX
   adapters we don't use, Chainlink keeper glue)
2. SlipstreamPositionAdapter.sol — port of AerodromePositionAdapter
   (../reference/maxfi/aerodrome_position_adapter/) against up.'s NFPM
   (tickSpacing-mint + sqrtPriceX96 field) — near-line-for-line
3. SlipstreamRewardAdapter.sol — port of AerodromeRewardAdapter against
   up. CLGauge (deposit/withdraw/getReward(tokenId), UP reward token)
4. Zap periphery: ETH in -> wrap/swap/mint/stake; zap-out on withdraw
5. Fee plumbing at 4% performance (Snuggle ships 15% — config change)
6. One-click withdraw: user-signed vault.withdraw(), atomic, keeper-free
7. Foundry fork tests vs live RH chain (FORK_RPC=blxrbdn), mirroring the
   Python suites' scenarios + MaxFi's V22-V40 audit checklist
8. Free ultra review -> fix -> testnet 46630 -> guarded mainnet (TVL cap)
# deps: run 'forge install foundry-rs/forge-std' after clone (lib/ untracked)
