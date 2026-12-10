// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

/// @notice The parts of Uniswap V4 that IBEX calls, and nothing more.

/// A pool's identity in the PoolManager. Its id is keccak256 of this struct's five words.
struct PoolKey {
    address currency0;
    address currency1;
    uint24 fee;
    int24 tickSpacing;
    address hooks;
}

interface IPoolManagerMin {
    /// A word of the PoolManager's own storage. Pool state has no getters; it is read this way.
    function extsload(bytes32 slot) external view returns (bytes32);
}

interface IPositionManagerV4Min {
    /// `unlockData` is abi.encode(bytes actions, bytes[] params): one byte and one params blob per action.
    function modifyLiquidities(bytes calldata unlockData, uint256 deadline) external payable;
    function nextTokenId() external view returns (uint256);
    /// `info` packs the pool id's upper 200 bits, tickUpper (bits 32-55), tickLower (bits 8-31) and a flag.
    function getPoolAndPositionInfo(uint256 tokenId) external view returns (PoolKey memory poolKey, uint256 info);
    function getPositionLiquidity(uint256 tokenId) external view returns (uint128 liquidity);
    function ownerOf(uint256 tokenId) external view returns (address);
    function poolManager() external view returns (address);
    function permit2() external view returns (address);
}

interface IPermit2Min {
    function approve(address token, address spender, uint160 amount, uint48 expiration) external;
}
