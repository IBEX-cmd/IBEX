// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "../PositionBase.sol";
import "../../libraries/SnuggleRebalanceLib.sol";
import "../../StakingManager.sol";

/// @notice Stake repair, emissions claim and fee-lane harvest for V2 positions —
///         V1's three functions on the V2 model. Each walks every range of the
///         position; a spot position has one.
contract RewardsFacet is PositionBase {
    error NoRewardAdapter();
    error NotStaked();
    error NoGauge();
    error AlreadyInGauge();
    error RestakeFailed();
    error UseClaimStakingRewards();
    error NoFeesToHarvest();
    error UnstakeFailed();

    event PositionStakedManually(uint256 indexed positionId, address indexed by);
    /// The owner chose emissions (stake = true) or swap fees (false) for every range, now and on every re-cut.
    event StakingChanged(uint256 indexed positionId, bool stake);
    /// The library already emits StakingRewardsClaimed / FeesHarvested / PerformanceFeeCollected
    /// with the amounts; this is the facet-level receipt, distinct by name and signature.
    event EmissionsClaimed(uint256 indexed positionId, address indexed owner, uint256 earned);

    /// @notice Put every unstaked range of a position into its gauge. The owner, or
    ///         the operator (admin satellite) on their behalf — never a stranger
    ///         (V1 V17-L-01: staking flips harvest's failure mode for the owner).
    function stakePosition(uint256 positionId) external nonReentrant whenNotPaused {
        Position storage pos = s.positions[positionId];
        if (pos.owner == address(0)) revert PositionDoesNotExist();
        if (pos.owner != msg.sender && msg.sender != s.adminSatellite) revert NotPositionOwner();
        PoolConfig memory pc = s.approvedPools[pos.poolId];
        if (!pc.active) revert PoolNotApproved();
        if (address(pc.rewardAdapter) == address(0)) revert NoGauge();
        // the operator's repair never overrides an owner who chose fees (review 2026-09-16)
        if (msg.sender != pos.owner && pos.noStake) revert NotPositionOwner();
        pos.noStake = false;   // an explicit stake is the emissions choice, for every re-cut to come
        StakingManager sm = StakingManager(s.stakingManager);
        bool any;
        for (uint256 i = 0; i < pos.ranges.length; i++) {
            uint256 tid = pos.ranges[i].tokenId;
            address mgr = pos.ranges[i].manager;
            if (_isStaked(pc, mgr, tid)) continue;
            any = true;
            sm.tryStake(tid, pc.rewardAdapter, pc.positionAdapter, pc.pool);
            if (!pc.rewardAdapter.isStaked(tid)) revert RestakeFailed();
            _noteStake(pc, mgr, tid);
        }
        if (!any) revert AlreadyInGauge();
        emit PositionStakedManually(positionId, msg.sender);
    }

    /// @notice The emissions-or-fees choice for a live position. `stake` false takes every
    ///         range out of its gauge now (emissions earned so far are split and paid as on a
    ///         claim) and keeps them out on every re-cut; `stake` true is stakePosition plus the
    ///         choice remembered. Owner only. On a pool without a gauge only `false` is meaningful.
    function setStaking(uint256 positionId, bool stake) external nonReentrant {
        Position storage pos = s.positions[positionId];
        if (pos.owner != msg.sender) revert NotPositionOwner();
        PoolConfig memory pc = s.approvedPools[pos.poolId];
        if (stake) {
            if (s.paused) revert Paused();          // staking is an entry; the exit below never pauses
            if (!pc.active) revert PoolNotApproved();
            if (address(pc.rewardAdapter) == address(0)) revert NoGauge();
            pos.noStake = false;
            StakingManager sm = StakingManager(s.stakingManager);
            for (uint256 i = 0; i < pos.ranges.length; i++) {
                uint256 tid = pos.ranges[i].tokenId;
                address mgr = pos.ranges[i].manager;
                if (_isStaked(pc, mgr, tid)) continue;
                sm.tryStake(tid, pc.rewardAdapter, pc.positionAdapter, pc.pool);
                if (!pc.rewardAdapter.isStaked(tid)) revert RestakeFailed();
                _noteStake(pc, mgr, tid);
            }
        } else {
            pos.noStake = true;
            IRewardAdapter via = _rewardsVia(pc, pos);   // before the unstakes clear the notes (gate 2 M-1)
            uint256 earned; uint256 fees0; uint256 fees1;
            for (uint256 i = 0; i < pos.ranges.length; i++) {
                uint256 tid = pos.ranges[i].tokenId;
                (uint256 e, uint256 f0, uint256 f1) = _unstake(pc, pos.ranges[i].manager, tid);
                earned += e; fees0 += f0; fees1 += f1;
                // the manager swallows a refusing gauge: the choice is only recorded once every
                // range is really out, or a later re-cut would claim rewards it cannot route (review)
                if (_isStaked(pc, pos.ranges[i].manager, tid)) revert UnstakeFailed();
            }
            // rewards came out of the gauge that held the ranges: split through that adapter,
            // whatever the pool names today (gate 2 M-1: this used to revert NoGauge after a
            // repoint to none, locking the owner into the emissions side)
            if (earned > 0 || fees0 > 0 || fees1 > 0) {
                (pos.cumulativeFees0, pos.cumulativeFees1, pos.cumulativeRewards,,) = _split(pos, positionId, pc, via, earned, fees0, fees1);
            }
        }
        emit StakingChanged(positionId, stake);
    }

    /// @notice False when the owner chose swap fees over emissions for this position.
    function stakingEnabled(uint256 positionId) external view returns (bool) {
        return !s.positions[positionId].noStake;
    }

    /// @notice Claim gauge emissions on every staked range; the split (performance
    ///         fee, referral, remainder to owner) is the same library call as V1.
    function claimStakingRewards(uint256 positionId) external nonReentrant returns (uint256 earned) {
        Position storage pos = s.positions[positionId];
        if (pos.owner != msg.sender) revert NotPositionOwner();
        PoolConfig memory pc = s.approvedPools[pos.poolId];
        // a range staked through a since-repointed adapter still claims through it
        uint256 fees0; uint256 fees1; bool anyStaked;
        IRewardAdapter splitVia = pc.rewardAdapter;
        for (uint256 i = 0; i < pos.ranges.length; i++) {
            uint256 tid = pos.ranges[i].tokenId;
            IRewardAdapter via = _stakedVia(pc, pos.ranges[i].manager, tid);
            if (address(via) == address(0) || !via.isStaked(tid)) continue;
            if (!anyStaked) splitVia = via;   // the split names the adapter that paid (gate 2 M-1)
            anyStaked = true;
            (uint256 e, uint256 f0, uint256 f1) = via.claimRewards(tid, address(this));
            earned += e; fees0 += f0; fees1 += f1;
        }
        if (!anyStaked) {
            if (address(pc.rewardAdapter) == address(0)) revert NoRewardAdapter();
            revert NotStaked();
        }
        (pos.cumulativeFees0, pos.cumulativeFees1, pos.cumulativeRewards,,) = _split(pos, positionId, pc, splitVia, earned, fees0, fees1);
        emit EmissionsClaimed(positionId, msg.sender, earned);
    }

    /// @notice Fee-lane pools (no gauge): collect trading fees, performance fee applied.
    ///         A staked range cannot collect on this exchange; use the claim instead.
    function harvest(uint256 positionId) external nonReentrant {
        Position storage pos = s.positions[positionId];
        if (pos.owner != msg.sender) revert NotPositionOwner();
        PoolConfig memory pc = s.approvedPools[pos.poolId];
        uint256 fees0; uint256 fees1;
        for (uint256 i = 0; i < pos.ranges.length; i++) {
            uint256 tid = pos.ranges[i].tokenId;
            if (_isStaked(pc, pos.ranges[i].manager, tid)) revert UseClaimStakingRewards();
            (uint256 f0, uint256 f1) = pc.positionAdapter.collect(tid, address(this));
            fees0 += f0; fees1 += f1;
        }
        if (fees0 == 0 && fees1 == 0) revert NoFeesToHarvest();
        (pos.cumulativeFees0, pos.cumulativeFees1,,,) = _split(pos, positionId, pc, pc.rewardAdapter, 0, fees0, fees1);   // the library emits FeesHarvested
    }

    function _split(Position storage pos, uint256 positionId, PoolConfig memory pc, IRewardAdapter via, uint256 rewards, uint256 fees0, uint256 fees1)
        internal returns (uint128, uint128, uint128, uint256, uint256)
    {
        return SnuggleRebalanceLib.processAllEarnings(SnuggleRebalanceLib.EarningsContext({
            tokenId: positionId, posOwner: pos.owner, token0: pc.token0, token1: pc.token1,
            rewardsEarned: rewards, fees0: fees0, fees1: fees1,
            rewardAdapter: via, stakingManager: StakingManager(s.stakingManager),
            performanceFeeBps: s.performanceFeeBps, referralFeeBps: s.referralFeeBps,
            referrerAddr: s.referrer[pos.owner], treasury: s.treasury, isExempt: s.feeExempt[pos.owner],
            cumulativeFees0: pos.cumulativeFees0, cumulativeFees1: pos.cumulativeFees1, cumulativeRewards: pos.cumulativeRewards
        }));
    }
}
