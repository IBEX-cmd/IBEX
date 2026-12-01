// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "../PositionBase.sol";
import "../../libraries/SnuggleRebalanceLib.sol";
import "../../libraries/SnuggleLogic.sol";
import "../../StakingManager.sol";

interface INFPMIncreaseV2 {
    struct IncreaseLiquidityParams { uint256 tokenId; uint256 amount0Desired; uint256 amount1Desired; uint256 amount0Min; uint256 amount1Min; uint256 deadline; }
    function increaseLiquidity(IncreaseLiquidityParams calldata) external payable returns (uint128, uint256, uint256);
}

/// A venue whose position manager has no V3-style increaseLiquidity (Uniswap V4) adds funds through
/// its position adapter instead. An adapter says so itself; the up. and Uniswap V3 adapters have no
/// such function, which reads as "no".
interface IIncreaseAdapter {
    function handlesIncrease() external view returns (bool);
    function increaseLiquidity(uint256 tokenId, uint256 amount0Desired, uint256 amount1Desired, uint256 deadline)
        external returns (uint128 liquidity, uint256 used0, uint256 used1);
}

/// @notice Add funds to a live position and change its parameters — V1's
///         increaseLiquidity and updateParameters on the V2 model. Adding funds is
///         spot-only here (one range); a shape adds through the strategy facet so the
///         weights hold.
contract FundsFacet is PositionBase {
    using SafeERC20 for IERC20;

    int24 internal constant MAX_TWAP_SPOT_DIVERGENCE_TICKS = 1000;

    error Expired();
    error PoolInactive();
    error TWAPDivergence();
    error RestakeFailed();
    error NoRewardAdapterForRestake();   // the range sits in a gauge the pool no longer names: add funds after the repoint
    error NotSpot();
    error InvalidShapeWidth();   // a shape's width edit: whole spacings, at least one, curve under the cap

    event LiquidityIncreased(uint256 indexed positionId, address indexed owner, uint128 liquidity, uint256 used0, uint256 used1);
    event ParametersUpdated(uint256 indexed positionId, uint256 rebalanceDelay, uint24 rangeWidthBps, bool autoSnuggle, bool autoCompound);

    function increaseLiquidity(uint256 positionId, uint256 amount0Desired, uint256 amount1Desired, uint256 deadline)
        external nonReentrant whenNotPaused returns (uint128 liquidity)
    {
        Position storage pos = s.positions[positionId];
        if (pos.owner != msg.sender) revert NotPositionOwner();
        if (block.timestamp > deadline) revert Expired();
        PoolConfig memory pc = s.approvedPools[pos.poolId];
        if (!pc.active) revert PoolInactive();
        if (pos.strategy != Strategy.Spot) revert NotSpot();
        {
            int24 twapTick = pc.positionAdapter.getTWAPTick(pc.pool, s.twapInterval);
            int24 spotTick = pc.positionAdapter.getCurrentTick(pc.pool);
            int24 div = twapTick > spotTick ? twapTick - spotTick : spotTick - twapTick;
            int24 maxDiv = pc.tickSpacing * 10;
            if (maxDiv > MAX_TWAP_SPOT_DIVERGENCE_TICKS) maxDiv = MAX_TWAP_SPOT_DIVERGENCE_TICKS;
            if (div > maxDiv) revert TWAPDivergence();
        }
        uint256 tid = pos.ranges[0].tokenId;
        address nfpm = pc.positionAdapter.positionManager();
        // the NFPM's increaseLiquidity has no owner check: never add funds to an id on a manager
        // other than the one this range was minted on (a relist to another venue)
        if (pos.ranges[0].manager != nfpm) revert ManagerMismatch();
        StakingManager sm = StakingManager(s.stakingManager);
        bool wasStaked = _isStaked(pc, nfpm, tid);
        // staked through an adapter the pool no longer names, and nowhere to restake: wait
        // for the repoint rather than leave the range unstaked (confirmation pass)
        if (wasStaked && address(pc.rewardAdapter) == address(0)) revert NoRewardAdapterForRestake();
        IRewardAdapter via = _stakedVia(pc, nfpm, tid);   // before the unstake clears the note (gate 2 M-1)
        uint256 earned; uint256 f0; uint256 f1;
        if (wasStaked) (earned, f0, f1) = _unstake(pc, nfpm, tid);
        (pos.cumulativeFees0, pos.cumulativeFees1, pos.cumulativeRewards,,) =
            SnuggleRebalanceLib.processAllEarnings(SnuggleRebalanceLib.EarningsContext({
                tokenId: positionId, posOwner: msg.sender, token0: pc.token0, token1: pc.token1,
                rewardsEarned: earned, fees0: f0, fees1: f1,
                rewardAdapter: via, stakingManager: sm,
                performanceFeeBps: s.performanceFeeBps, referralFeeBps: s.referralFeeBps,
                referrerAddr: s.referrer[msg.sender], treasury: s.treasury, isExempt: s.feeExempt[msg.sender],
                cumulativeFees0: pos.cumulativeFees0, cumulativeFees1: pos.cumulativeFees1, cumulativeRewards: pos.cumulativeRewards
            }));
        uint256 have0 = _pullExact(pc.token0, amount0Desired);
        uint256 have1 = _pullExact(pc.token1, amount1Desired);
        // adding funds is an entry: the rate's share of each token is held back from the
        // offer, the fee is taken on what the range actually took, the rest goes back
        uint256 bps = _entryBps(msg.sender);
        uint256 offer0 = have0 - _entryReserve(have0, bps);
        uint256 offer1 = have1 - _entryReserve(have1, bps);
        uint256 used0; uint256 used1;
        if (_viaAdapter(address(pc.positionAdapter))) {
            // the adapter pulls what it uses under the allowance every listed adapter has from the
            // listing, as for a mint, and reports what the range took
            (liquidity, used0, used1) = IIncreaseAdapter(address(pc.positionAdapter)).increaseLiquidity(tid, offer0, offer1, deadline);
        } else {
            if (offer0 > 0) IERC20(pc.token0).forceApprove(nfpm, offer0);
            if (offer1 > 0) IERC20(pc.token1).forceApprove(nfpm, offer1);
            (liquidity, used0, used1) = INFPMIncreaseV2(nfpm).increaseLiquidity(INFPMIncreaseV2.IncreaseLiquidityParams({
                tokenId: tid, amount0Desired: offer0, amount1Desired: offer1, amount0Min: 0, amount1Min: 0, deadline: deadline }));
            if (offer0 > 0) IERC20(pc.token0).forceApprove(nfpm, 0);
            if (offer1 > 0) IERC20(pc.token1).forceApprove(nfpm, 0);
        }
        have0 -= used0; have1 -= used1;
        have0 -= _entryFee(positionId, msg.sender, pc.token0, used0, have0, bps);
        have1 -= _entryFee(positionId, msg.sender, pc.token1, used1, have1, bps);
        if (have0 > 0) IERC20(pc.token0).safeTransfer(msg.sender, have0);
        if (have1 > 0) IERC20(pc.token1).safeTransfer(msg.sender, have1);
        if (wasStaked) {
            sm.tryStake(tid, pc.rewardAdapter, pc.positionAdapter, pc.pool);
            if (!pc.rewardAdapter.isStaked(tid)) revert RestakeFailed();
            _noteStake(pc, nfpm, tid);
        }
        emit LiquidityIncreased(positionId, msg.sender, liquidity, used0, used1);
    }

    /// Whether this venue adds funds through its adapter. Anything but a clean `true` is "no".
    function _viaAdapter(address adapter) internal view returns (bool) {
        (bool ok, bytes memory out) = adapter.staticcall(abi.encodeCall(IIncreaseAdapter.handlesIncrease, ()));
        return ok && out.length == 32 && abi.decode(out, (uint256)) == 1;
    }

    function updateParameters(uint256 positionId, uint256 newRebalanceDelay, uint24 newRangeWidthBps, bool newAutoSnuggle, bool newAutoCompound)
        external nonReentrant
    {
        Position storage pos = s.positions[positionId];
        if (pos.owner != msg.sender) revert NotPositionOwner();
        SnuggleLogic.validateParameters(newRangeWidthBps, newRebalanceDelay,
            SnuggleLogic.ValidationBounds(s.minRangeWidthBps, s.maxRangeWidthBps));
        if (pos.strategy != Strategy.Spot) {
            // a shape's width is whole spacings (the re-mint divides by the spacing: a
            // width under one spacing would floor to 0 and revert every keeper action),
            // and a curve's widest shell must stay under the vault's cap — the deposit rules
            int24 spacing = s.approvedPools[pos.poolId].tickSpacing;
            if (newRangeWidthBps < uint24(spacing) || newRangeWidthBps % uint24(spacing) != 0) revert InvalidShapeWidth();
            if (pos.strategy == Strategy.Curve) {
                uint256 shells;
                for (uint256 i = 0; i < pos.ranges.length; i++) if (pos.ranges[i].weightBps != 0) shells++;
                if (uint256(newRangeWidthBps) << (shells - 1) > s.maxRangeWidthBps) revert InvalidShapeWidth();
            }
        }
        pos.rebalanceDelay = uint64(newRebalanceDelay);
        pos.rangeWidthBps = newRangeWidthBps;
        // a limit order is never re-centred: the flag stays off however it is edited
        pos.autoSnuggle = pos.strategy == Strategy.Limit ? false : newAutoSnuggle;
        pos.autoCompound = newAutoCompound;
        if (!newAutoSnuggle) pos.outOfRangeSince = 0;
        emit ParametersUpdated(positionId, newRebalanceDelay, newRangeWidthBps, newAutoSnuggle, newAutoCompound);
    }

    function _pullExact(address token, uint256 amount) internal returns (uint256 got) {
        if (amount == 0) return 0;
        uint256 before = IERC20(token).balanceOf(address(this));
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        got = IERC20(token).balanceOf(address(this)) - before;
    }
}
