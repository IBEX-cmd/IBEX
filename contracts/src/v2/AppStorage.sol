// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "../libraries/SnuggleTypes.sol";   // PoolConfig, shared with V1 so the satellite's views are identical

/// @notice IBEX V2 — the one storage struct every facet reads (AppStorage pattern,
///         slot 0 of the diamond). Facets hold no state of their own; LibDiamond's
///         own bookkeeping sits at its hashed slot. Append-only from the first deploy:
///         a field is never removed, reordered or retyped, only added at the end of
///         its struct.
enum Strategy { Spot, Curve, BidAsk, Limit }

/// One range of a position: its NFT and its band. A spot position has one; a
/// curve or bid-ask position has several; a limit order has one.
/// FROZEN at two slots: elements sit contiguously inside `Position.ranges`, so a
/// field appended here would shift every later element of every existing
/// position. New per-range data goes in a parallel mapping keyed by nftKey.
struct RangeSlot {
    uint256 tokenId;
    int24 lower;
    int24 upper;
    uint16 weightBps;       // TARGET share of the position's capital (sum = 10_000): the mint at spot decides
                            // the real split; a bid-ask's flanks are 50/50 across DIFFERENT tokens
                            // (bid = token1, ask = token0). Never split capital by it in a group rebalance
                            // without re-deriving the real amounts (review 2026-09-09).
    address manager;        // the position manager this NFT lives on: the registry key uses THIS, never the pool's current adapter (V2 review)
}

/// A V2 position is keyed by its OWN id, never by an NFT id: rebalances mint new
/// NFTs, and V1's tokenId keying is what made lineage tracking a chore.
struct Position {
    address owner;
    bytes32 poolId;
    Strategy strategy;
    uint24 rangeWidthBps;
    uint64 rebalanceDelay;
    bool autoSnuggle;
    bool autoCompound;
    bool closeOnFill;       // limit orders: withdraw to the owner once fully crossed
    uint64 expiry;          // limit orders: 0 = none
    uint64 outOfRangeSince;
    uint64 depositTimestamp;
    uint32 totalRebalances;
    uint32 lastRebalanceTime;
    uint128 cumulativeFees0;
    uint128 cumulativeFees1;
    uint128 cumulativeRewards;
    bool sellSide;          // limit orders: true = a sell (above the price, token0 in), false = a buy
    RangeSlot[] ranges;
    bool noStake;           // 2026-09-16: the owner chose swap fees over emissions — no range of this
                            // position is put in a gauge (default false = staked, as every position
                            // minted before the flag existed; appended, positions live in a mapping)
}

/// A stop on a limit order (2026-10-03) or a spot band (the "panic sell", cut #5): once
/// BOTH the TWAP and spot (on Uniswap V4 all four prices of LibStopPrice) are past `tick` — below it when the stop guards token0, above it
/// when it guards token1, i.e. the price moving against what the position holds — the
/// keeper closes the position and sells what it holds of that token to the pair's other
/// token, accepting at most `slippageBps` under the fair price. Parallel mapping by
/// position id: the Position struct is left as it is. `slippageBps` 0 = no stop.
/// `sellToken0` is fixed when the stop is set, from which side of the band it sits on.
struct Stop {
    int24 tick;
    uint16 slippageBps;
    bool sellToken0;
}

/// How the stop's sale is routed for a venue, keyed by the pool's position adapter:
/// IbexZap's `kind` (1 = Slipstream, 2 = Uniswap SwapRouter02) and the router it may use;
/// 3 = Uniswap V4, where `router` is IbexZapV4 itself and the IbexZap is not used.
struct ZapRoute {
    address router;
    uint8 kind;
}

/// A venue the public may list pools on, keyed by its position adapter. `rewardAdapter` is the
/// venue's one reward adapter (0 = the venue has no gauges); a listing gets it only if the pool
/// has a live gauge at that moment.
struct ListingVenue {
    bool open;
    address rewardAdapter;
}

struct AppStorage {
    // ---- access and lifecycle ----
    address adminSatellite;
    bool paused;
    uint256 reentrancy;                                  // 1 = free, 2 = entered
    mapping(address => bool) authorizedKeepers;
    mapping(address => bool) allowedPositionManagers;
    // ---- economics (V1 semantics, same bounds) ----
    address treasury;
    address stakingManager;
    uint256 performanceFeeBps;
    uint256 referralFeeBps;
    uint32 twapInterval;
    uint256 slippageBps;
    uint24 minRangeWidthBps;
    uint24 maxRangeWidthBps;
    uint256 maxPositionsPerUser;
    uint256 maxTotalPositions;
    uint256 totalPositions;
    mapping(address => bool) feeExempt;
    mapping(address => address) referrer;
    // ---- pools ----
    mapping(bytes32 => PoolConfig) approvedPools;
    bytes32[] poolIds;                                   // one entry per id, ever (a relist re-activates, never appends)
    // ---- positions ----
    uint256 nextPositionId;                              // starts at 1; 0 = "no position"
    mapping(uint256 => Position) positions;
    mapping(bytes32 => uint256) nftToPosition;           // LibAppStorage.nftKey(manager, tokenId) -> position id; written on mint, moved on rebalance, deleted on withdraw — the rescue guard is only as good as this discipline
    mapping(address => uint256[]) userPositions;
    mapping(uint256 => uint256) positionIndexInUser;    // position id -> index in its owner's list (swap-and-pop removal)
    // Compatibility index for the shared StakingManager, which asks the vault for
    // `positions(tokenId)` (V1 shape, NFT-keyed) on the compounding path. Keyed by
    // bare token id like V1, so it carries V1's caveat: two managers minting the
    // same id at the same time collide (the manager-qualified nftToPosition above
    // is the one the vault's own logic uses).
    mapping(uint256 => uint256) tokenToPosition;
    // Gate review 2026-09-09: the bare index is FIRST-COME (a colliding id keeps the
    // earlier entry, a mint never reverts on it); while the diamond acts on a position it
    // names it here, and the compat view answers from that context first — so the
    // StakingManager's compounding read during a spot rebalance resolves the right
    // position whatever the bare index says. Cleared before the call returns.
    uint256 activePosition;
    // The reward adapter each range is staked THROUGH, by nftKey: a repoint of the pool's
    // reward adapter must never lose a staked NFT (V1's standing trap), so every unstake
    // asks the adapter that holds the range, not the pool's current one.
    mapping(bytes32 => address) stakedVia;
    // ---- limit-order stops (2026-10-03; appended) ----
    mapping(uint256 => Stop) stops;                     // position id -> its stop, if any
    address zap;                                         // IbexZap: the stateless swapper the stop sells through
    mapping(address => ZapRoute) zapRoutes;              // position adapter -> router and kind
    // ---- entry / exit fees (2026-11; appended). Written only by a cut's init (satellite v7 can
    // queue no new setter); every read goes through Base's clamp, so no init can charge above the cap.
    uint16 entryFeeBps;                                  // of what a deposit or add-funds puts into the pool
    uint16 exitFeeBps;                                   // of the principal an exit pays out
    // ---- public listing (2026-11; appended). The venues, the refused addresses and the fee are
    // written only by a cut's init; listPool writes the rest.
    mapping(address => ListingVenue) listingVenues;      // position adapter -> may the public list its venue's pools, and with which reward adapter
    mapping(address => bool) refusedToken;               // protocol and venue contracts that must never be listed as a pool's token
    mapping(bytes32 => bool) communityPool;              // pool id -> listed by the public (listPool), not by the admin
    bytes32[] communityPoolIds;                          // one entry per public listing, ever
    uint256 listingFeeWei;                               // paid to the treasury with a public listing
    mapping(address => mapping(address => bool)) approvalRevoked;   // token -> spender: the admin revoked this ERC-20 allowance (emergencyRevokeApproval); only an admin listing grants it again, never a public one
    mapping(bytes32 => bool) rewardAdapterGiven;         // a public pool that has ever had a reward adapter: refreshRewardAdapter gives one once, so an admin's later removal stands
}

library LibAppStorage {
    function s() internal pure returns (AppStorage storage st) {
        assembly { st.slot := 0 }
    }
    /// The ONE key for the NFT registry. Token ids collide across position managers.
    function nftKey(address positionManager, uint256 tokenId) internal pure returns (bytes32) {
        return keccak256(abi.encode(positionManager, tokenId));
    }
}
