// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "../interfaces/IPositionAdapter.sol";
import "../interfaces/IUniswapV3.sol";

/// @title UniswapV3PositionAdapter
/// @notice IPositionAdapter for CANONICAL Uniswap V3 pools (Robinhood Chain
/// deployment). Structural twin of AerodromePositionAdapter with the fee
/// convention INVERTED back to canonical: here the vault's PoolConfig.fee
/// field carries the REAL fee tier (100/500/3000/10000) and pools are keyed
/// by fee, not tickSpacing. Uni pools have no gauges — register them in the
/// vault with rewardAdapter = address(0); earnings are trading fees flowing
/// through harvest()/processAllEarnings.
/// @dev upkeeper's first original contract; everything else is vendored.
contract UniswapV3PositionAdapter is IPositionAdapter {
    using SafeERC20 for IERC20;

    IUniV3NFPMMin public immutable nftPositionManager;
    IUniV3FactoryMin public immutable factory;
    address public immutable vault;

    error NotAuthorized();
    error InvalidAddress();
    error InvalidTWAPInterval();
    error TWAPObservationFailed();
    error ZeroAmounts();

    modifier onlyVault() {
        if (msg.sender != vault) revert NotAuthorized();
        _;
    }

    constructor(address _positionManager, address _factory, address _vault) {
        if (_positionManager == address(0)) revert InvalidAddress();
        if (_factory == address(0)) revert InvalidAddress();
        if (_vault == address(0)) revert InvalidAddress();
        nftPositionManager = IUniV3NFPMMin(_positionManager);
        factory = IUniV3FactoryMin(_factory);
        vault = _vault;
    }

    /// @inheritdoc IPositionAdapter
    function positionManager() external view override returns (address) {
        return address(nftPositionManager);
    }

    /// @inheritdoc IPositionAdapter
    /// @dev fee is the REAL Uniswap fee tier (canonical convention)
    function getPool(
        address token0,
        address token1,
        uint24 fee
    ) external view override returns (address pool) {
        return factory.getPool(token0, token1, fee);
    }

    /// @inheritdoc IPositionAdapter
    function getTickSpacing(address pool) external view override returns (int24) {
        return IUniV3PoolMin(pool).tickSpacing();
    }

    /// @inheritdoc IPositionAdapter
    function getCurrentTick(address pool) external view override returns (int24 tick) {
        (, tick,,,,,) = IUniV3PoolMin(pool).slot0();
    }

    /// @inheritdoc IPositionAdapter
    /// @dev Identical TWAP semantics to the Aerodrome adapter (MEDIUM-02:
    /// revert on failure, never fall back to manipulable spot)
    function getTWAPTick(address pool, uint32 twapInterval) external view override returns (int24 tick) {
        if (twapInterval == 0) revert InvalidTWAPInterval();

        uint32[] memory secondsAgos = new uint32[](2);
        secondsAgos[0] = twapInterval;
        secondsAgos[1] = 0;

        try IUniV3PoolMin(pool).observe(secondsAgos) returns (
            int56[] memory tickCumulatives,
            uint160[] memory
        ) {
            int56 tickCumulativesDelta;
            int56 twapTickInt56;
            unchecked {
                tickCumulativesDelta = tickCumulatives[1] - tickCumulatives[0];
                twapTickInt56 = tickCumulativesDelta / int56(uint56(twapInterval));
            }
            if (twapTickInt56 > int56(int24(type(int24).max)) || twapTickInt56 < int56(int24(type(int24).min))) {
                revert TWAPObservationFailed();
            }
            tick = int24(twapTickInt56);
            if (tickCumulativesDelta < 0 && (tickCumulativesDelta % int56(uint56(twapInterval)) != 0)) {
                tick--;
            }
        } catch {
            revert TWAPObservationFailed();
        }
    }

    /// @inheritdoc IPositionAdapter
    function mint(
        address token0,
        address token1,
        uint24 fee, // REAL fee tier here (vs tickSpacing in the Aerodrome twin)
        int24 tickLower,
        int24 tickUpper,
        uint256 amount0Desired,
        uint256 amount1Desired,
        uint256 amount0Min,
        uint256 amount1Min,
        address recipient,
        uint256 deadline
    ) external override onlyVault returns (
        uint256 tokenId,
        uint128 liquidity,
        uint256 amount0Used,
        uint256 amount1Used
    ) {
        if (amount0Desired == 0 && amount1Desired == 0) revert ZeroAmounts();

        if (amount0Desired > 0) {
            IERC20(token0).safeTransferFrom(msg.sender, address(this), amount0Desired);
            IERC20(token0).safeIncreaseAllowance(address(nftPositionManager), amount0Desired);
        }
        if (amount1Desired > 0) {
            IERC20(token1).safeTransferFrom(msg.sender, address(this), amount1Desired);
            IERC20(token1).safeIncreaseAllowance(address(nftPositionManager), amount1Desired);
        }

        (tokenId, liquidity, amount0Used, amount1Used) = nftPositionManager.mint(
            IUniV3NFPMMin.MintParams({
                token0: token0,
                token1: token1,
                fee: fee,
                tickLower: tickLower,
                tickUpper: tickUpper,
                amount0Desired: amount0Desired,
                amount1Desired: amount1Desired,
                amount0Min: amount0Min,
                amount1Min: amount1Min,
                recipient: recipient,
                deadline: deadline
            })
        );

        if (amount0Desired > amount0Used) {
            IERC20(token0).safeTransfer(msg.sender, amount0Desired - amount0Used);
        }
        if (amount1Desired > amount1Used) {
            IERC20(token1).safeTransfer(msg.sender, amount1Desired - amount1Used);
        }

        // V15-L-02 parity: least-privilege residual allowances
        if (amount0Desired > 0) IERC20(token0).forceApprove(address(nftPositionManager), 0);
        if (amount1Desired > 0) IERC20(token1).forceApprove(address(nftPositionManager), 0);
    }

    /// @inheritdoc IPositionAdapter
    function decreaseLiquidity(
        uint256 tokenId,
        uint128 liquidity,
        uint256 amount0Min,
        uint256 amount1Min,
        uint256 deadline
    ) external override onlyVault returns (uint256 amount0, uint256 amount1) {
        (amount0, amount1) = nftPositionManager.decreaseLiquidity(
            IUniV3NFPMMin.DecreaseLiquidityParams({
                tokenId: tokenId,
                liquidity: liquidity,
                amount0Min: amount0Min,
                amount1Min: amount1Min,
                deadline: deadline
            })
        );
    }

    /// @inheritdoc IPositionAdapter
    function collect(
        uint256 tokenId,
        address recipient
    ) external override onlyVault returns (uint256 amount0, uint256 amount1) {
        (amount0, amount1) = nftPositionManager.collect(
            IUniV3NFPMMin.CollectParams({
                tokenId: tokenId,
                recipient: recipient,
                amount0Max: type(uint128).max,
                amount1Max: type(uint128).max
            })
        );
    }

    /// @inheritdoc IPositionAdapter
    function burn(uint256 tokenId) external override onlyVault {
        nftPositionManager.burn(tokenId);
    }

    /// @inheritdoc IPositionAdapter
    /// @dev fee returned is the REAL fee tier straight from positions()
    function getPosition(uint256 tokenId) external view override returns (
        address token0,
        address token1,
        uint24 fee,
        int24 tickLower,
        int24 tickUpper,
        uint128 liquidity
    ) {
        (,, token0, token1, fee, tickLower, tickUpper, liquidity,,,,) =
            nftPositionManager.positions(tokenId);
    }

    /// @inheritdoc IPositionAdapter
    /// @dev TRUE no-op per the interface doc (audit): the vault already owns
    /// canonical-Uniswap NFTs and ERC721.approve(owner) REVERTS with
    /// 'approval to current owner' — and there is no gauge to approve for.
    function approvePosition(uint256 tokenId) external view override onlyVault {
        tokenId; // silence
    }
}
