// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "../Base.sol";
import "../../libraries/SnuggleRebalanceLib.sol";
import "../../libraries/TickMath.sol";
import "../../StakingManager.sol";

/// @notice The keeper's plane and the owner's manual rebalance, on the V2 model.
///         Actions are V1's: 1 = start tracking out-of-range, 2 = rebalance after the
///         delay, 3 = reset tracking once back in range. The rebalance itself is the
///         same library call as V1; the difference is bookkeeping — the position id
///         is stable, so the range's NFT is swapped in place and nothing is re-keyed.
///         Spot positions only in this facet; shape groups rebalance through the
///         strategy facet.
contract KeeperFacet is Base {
    uint64 internal constant MIN_OOR_TRACKING_INTERVAL = 5 minutes;

    error PositionInRange();
    error AlreadyTracking();
    error OutOfRangeNotTracked();
    error DelayNotMet();
    error StillOutOfRange();
    error TooSoonToResetTracking();
    error InvalidActionType();
    error PoolInactive();
    error NotSpot();

    event OutOfRangeStatusUpdated(uint256 indexed positionId, bool outOfRange, uint256 since);
    event SnuggleRebalanced(uint256 indexed positionId, address indexed owner, uint256 oldTokenId, uint256 newTokenId,
        int24 newTickLower, int24 newTickUpper, uint256 protocolFee0, uint256 protocolFee1, bool wasManual, uint32 totalRebalances);

    function executeKeeperAction(uint256 positionId, uint8 actionType) external nonReentrant whenNotPaused onlyKeeper {
        Position storage pos = s.positions[positionId];
        if (pos.owner == address(0)) revert PositionDoesNotExist();
        if (!pos.autoSnuggle) revert NotAuthorized();
        PoolConfig memory pc = s.approvedPools[pos.poolId];
        // removePool is the per-pool kill switch: no keeping on a removed pool (V1 lib gate, kept)
        if (!pc.active) revert PoolInactive();
        if (pos.strategy != Strategy.Spot) revert NotSpot();
        RangeSlot storage r = pos.ranges[0];
        int24 tick = pc.positionAdapter.getTWAPTick(pc.pool, s.twapInterval);
        bool oor = tick < r.lower || tick >= r.upper;
        if (actionType == 1) {
            if (!oor) revert PositionInRange();
            if (pos.outOfRangeSince != 0) revert AlreadyTracking();
            pos.outOfRangeSince = uint64(block.timestamp);
            emit OutOfRangeStatusUpdated(positionId, true, block.timestamp);
        } else if (actionType == 2) {
            if (!oor) revert PositionInRange();
            if (pos.outOfRangeSince == 0) revert OutOfRangeNotTracked();
            if (block.timestamp < pos.outOfRangeSince + pos.rebalanceDelay) revert DelayNotMet();
            _rebalance(positionId, pos, pc, false);
        } else if (actionType == 3) {
            if (oor) revert StillOutOfRange();
            if (pos.outOfRangeSince > 0 && block.timestamp < pos.outOfRangeSince + MIN_OOR_TRACKING_INTERVAL) revert TooSoonToResetTracking();
            pos.outOfRangeSince = 0;
            emit OutOfRangeStatusUpdated(positionId, false, 0);
        } else {
            revert InvalidActionType();
        }
    }

    /// @notice The owner's own rebalance. Pool must be active (the kill switch covers
    ///         the owner too) and the position out of range by the TWAP.
    function manualSnuggle(uint256 positionId) external nonReentrant whenNotPaused {
        Position storage pos = s.positions[positionId];
        if (pos.owner != msg.sender) revert NotPositionOwner();
        PoolConfig memory pc = s.approvedPools[pos.poolId];
        if (!pc.active) revert PoolInactive();
        if (pos.strategy != Strategy.Spot) revert NotSpot();
        RangeSlot storage r = pos.ranges[0];
        int24 tick = pc.positionAdapter.getTWAPTick(pc.pool, s.twapInterval);
        if (!(tick < r.lower || tick >= r.upper)) revert PositionInRange();
        _rebalance(positionId, pos, pc, true);
    }

    function _rebalance(uint256 positionId, Position storage pos, PoolConfig memory pc, bool isManual) internal {
        RangeSlot storage r = pos.ranges[0];
        uint256 oldTid = r.tokenId;
        StakingManager sm = StakingManager(s.stakingManager);
        uint256 rewards; uint256 uf0; uint256 uf1;
        if (address(sm) != address(0)) (rewards, uf0, uf1) = sm.tryUnstake(oldTid, pc.rewardAdapter, pc.pool, address(this));
        SnuggleRebalanceLib.RebalanceResult memory res = SnuggleRebalanceLib.executeRebalance(
            SnuggleRebalanceLib.RebalanceContext({
                posOwner: pos.owner, poolId: pos.poolId, rangeWidthBps: pos.rangeWidthBps,
                currentTickLower: r.lower, currentTickUpper: r.upper, autoCompoundEnabled: pos.autoCompound,
                totalRebalances: pos.totalRebalances,
                cumulativeFees0: pos.cumulativeFees0, cumulativeFees1: pos.cumulativeFees1, cumulativeRewards: pos.cumulativeRewards,
                pool: pc.pool, token0: pc.token0, token1: pc.token1, fee: pc.fee, tickSpacing: pc.tickSpacing,
                adapter: pc.positionAdapter, rewardAdapter: pc.rewardAdapter,
                twapInterval: s.twapInterval, slippageBps: s.slippageBps,
                performanceFeeBps: s.performanceFeeBps, referralFeeBps: s.referralFeeBps,
                treasury: s.treasury, stakingManager: sm, isExempt: s.feeExempt[pos.owner],
                referrerAddr: s.referrer[pos.owner],
                rewardsEarned: rewards, unstakeFees0: uf0, unstakeFees1: uf1
            }), oldTid, isManual);
        pos.cumulativeFees0 = res.updatedCumulativeFees0;
        pos.cumulativeFees1 = res.updatedCumulativeFees1;
        pos.cumulativeRewards = res.updatedCumulativeRewards;
        if (res.skipped) return;   // the library re-staked the old NFT and journaled why
        if (address(sm) != address(0)) sm.tryStake(res.newTokenId, pc.rewardAdapter, pc.positionAdapter, pc.pool);
        // the range swaps its NFT in place; the position id does not change. The old key
        // goes under the manager the range was minted on, the new one under the manager
        // the pool's adapter mints on today (they differ only after a relist to another venue)
        address newMgr = pc.positionAdapter.positionManager();
        delete s.nftToPosition[LibAppStorage.nftKey(r.manager, oldTid)];
        if (s.tokenToPosition[oldTid] == positionId) delete s.tokenToPosition[oldTid];
        s.nftToPosition[LibAppStorage.nftKey(newMgr, res.newTokenId)] = positionId;
        if (s.tokenToPosition[res.newTokenId] != 0 && s.tokenToPosition[res.newTokenId] != positionId) revert TokenIdCollision();
        s.tokenToPosition[res.newTokenId] = positionId;
        r.tokenId = res.newTokenId; r.lower = res.newTickLower; r.upper = res.newTickUpper; r.manager = newMgr;
        pos.outOfRangeSince = 0;
        pos.totalRebalances += 1;
        pos.lastRebalanceTime = uint32(block.timestamp);
        emit SnuggleRebalanced(positionId, pos.owner, oldTid, res.newTokenId, res.newTickLower, res.newTickUpper,
            res.perfFee0, res.perfFee1, isManual, pos.totalRebalances);
    }
}
