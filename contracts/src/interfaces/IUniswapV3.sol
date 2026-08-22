// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Minimal canonical Uniswap V3 interfaces for UniswapV3PositionAdapter.
/// Mirrors the style of IAerodrome.sol; only what the adapter consumes.

interface IUniV3FactoryMin {
    function getPool(address tokenA, address tokenB, uint24 fee) external view returns (address pool);
}

interface IUniV3PoolMin {
    /// @dev Uni V3 slot0 has SEVEN fields (feeProtocol uint8 before unlocked) —
    /// one more than Slipstream's six. Do not reuse the Slipstream tuple.
    function slot0() external view returns (
        uint160 sqrtPriceX96,
        int24 tick,
        uint16 observationIndex,
        uint16 observationCardinality,
        uint16 observationCardinalityNext,
        uint8 feeProtocol,
        bool unlocked
    );
    function tickSpacing() external view returns (int24);
    function fee() external view returns (uint24);
    function observe(uint32[] calldata secondsAgos) external view returns (
        int56[] memory tickCumulatives,
        uint160[] memory secondsPerLiquidityCumulativeX128s
    );
}

interface IUniV3NFPMMin {
    struct MintParams {
        address token0;
        address token1;
        uint24 fee;          // REAL fee tier — canonical Uni V3 keys pools by fee
        int24 tickLower;
        int24 tickUpper;
        uint256 amount0Desired;
        uint256 amount1Desired;
        uint256 amount0Min;
        uint256 amount1Min;
        address recipient;
        uint256 deadline;    // NOTE: no sqrtPriceX96 field (Slipstream-only)
    }

    struct DecreaseLiquidityParams {
        uint256 tokenId;
        uint128 liquidity;
        uint256 amount0Min;
        uint256 amount1Min;
        uint256 deadline;
    }

    struct CollectParams {
        uint256 tokenId;
        address recipient;
        uint128 amount0Max;
        uint128 amount1Max;
    }

    function mint(MintParams calldata params) external payable returns (
        uint256 tokenId,
        uint128 liquidity,
        uint256 amount0,
        uint256 amount1
    );
    function decreaseLiquidity(DecreaseLiquidityParams calldata params)
        external payable returns (uint256 amount0, uint256 amount1);
    function collect(CollectParams calldata params)
        external payable returns (uint256 amount0, uint256 amount1);
    function burn(uint256 tokenId) external payable;
    function positions(uint256 tokenId) external view returns (
        uint96 nonce,
        address operator,
        address token0,
        address token1,
        uint24 fee,
        int24 tickLower,
        int24 tickUpper,
        uint128 liquidity,
        uint256 feeGrowthInside0LastX128,
        uint256 feeGrowthInside1LastX128,
        uint128 tokensOwed0,
        uint128 tokensOwed1
    );
    function approve(address to, uint256 tokenId) external;
}
