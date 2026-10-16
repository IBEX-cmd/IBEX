// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "../interfaces/IPositionAdapter.sol";
import "../interfaces/IRewardAdapter.sol";

// EIP-170: file-level shared structs so SnuggleRebalanceLib (delegatecalled) can take the vault's
// storage/memory structs as parameters without a circular vault<->lib import. Moved verbatim from
// SnuggleVaultUpgradeable — declaration site does not affect storage layout (field order does) or
// the ABI tuples of the public `approvedPools`/`positions` getters. DO NOT reorder fields.

/// @notice Configuration for an approved pool
struct PoolConfig {
    address pool;
    address token0;
    address token1;
    uint24 fee;
    int24 tickSpacing;
    bool active;
    IPositionAdapter positionAdapter;   // DEX-specific position adapter
    IRewardAdapter rewardAdapter;        // Optional staking adapter (address(0) if none)
}

/// @notice User's position data (G-1: Packed to 6 storage slots)
struct UserPosition {
    // Slot 1: 32 bytes
    uint256 tokenId;
    // Slot 2: 32 bytes
    bytes32 poolId;
    // Slot 3: 31 bytes (packed)
    address owner;              // 20 bytes
    uint24 rangeWidthBps;       // 3 bytes
    int24 currentTickLower;     // 3 bytes
    int24 currentTickUpper;     // 3 bytes
    bool autoSnuggleEnabled;    // 1 byte
    bool autoCompoundEnabled;   // 1 byte - compound matching-token fees during snuggle
    // Slot 4: 32 bytes (packed) - FULL
    uint64 rebalanceDelay;      // 8 bytes (max ~584 years)
    uint64 outOfRangeSince;     // 8 bytes (timestamp)
    uint32 totalRebalances;     // 4 bytes (max 4B rebalances)
    uint32 lastRebalanceTime;   // 4 bytes (timestamp, good until 2106)
    uint64 depositTimestamp;    // 8 bytes (timestamp)
    // Slot 5: 32 bytes - Cumulative trading fees (for APR calculation)
    uint128 cumulativeFees0;    // 16 bytes (token0 fees earned lifetime)
    uint128 cumulativeFees1;    // 16 bytes (token1 fees earned lifetime)
    // Slot 6: 32 bytes - Cumulative staking rewards (AERO/CAKE/etc)
    uint128 cumulativeRewards;  // 16 bytes (reward token earned lifetime)
    uint128 __reserved;         // 16 bytes (future use)
}
