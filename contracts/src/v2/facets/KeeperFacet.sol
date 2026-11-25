// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "../PositionBase.sol";
import "./ShapeKeeperFacet.sol";
import "../../libraries/SnuggleRebalanceLib.sol";
import "../../StakingManager.sol";

/// @notice The keeper's plane and the owner's manual rebalance, on the V2 model — for
///         every shape. One entry point (`executeKeeperAction`), because the gas bank
///         meters exactly that call; the position's strategy decides what it does:
///         - spot: V1's actions 1 / 2 / 3 on the one range, the same library snuggle;
///         - curve and bid-ask: the same 1 / 2 / 3 on the GROUP's band (the core for a
///           curve, the two flanks' union for a bid-ask); a rebalance re-mints the whole
///           group at today's price on whatever the group holds — centred when both
///           tokens are worth holding and spot sits in the new core, otherwise snuggled
///           against the price on the held token's side, shell by shell; capital the
///           shape cannot take rides in a tail range against the price (nothing but
///           dust ever leaves the vault on a keeper action); a group whose re-mint
///           would reproduce the ranges it holds is refused (RangeUnchanged), so a
///           snuggled group is not re-minted in place every cycle;
///         - limit: action 4 only — close on fill (the range fully crossed by TWAP and
///           spot, and the owner asked for it) or after expiry, paying the OWNER.
///         The position id is stable throughout; ranges swap their NFTs in place.
///         The group re-mint and the limit close live in ShapeKeeperFacet (code size:
///         together they pass the 24 KB facet limit) and are reached by a self-call,
///         gated on the diamond being the caller, inside this facet's reentrancy guard.
contract KeeperFacet is PositionBase {
    using SafeERC20 for IERC20;

    uint64 internal constant MIN_OOR_TRACKING_INTERVAL = 5 minutes;

    error AlreadyTracking();
    error OutOfRangeNotTracked();
    error DelayNotMet();
    error StillOutOfRange();
    error TooSoonToResetTracking();
    error InvalidActionType();
    error PoolInactive();
    error NotRebalanceable();   // a limit order is never re-centred; it fills or expires

    event OutOfRangeStatusUpdated(uint256 indexed positionId, bool outOfRange, uint256 since);
    event SnuggleRebalanced(uint256 indexed positionId, address indexed owner, uint256 oldTokenId, uint256 newTokenId,
        int24 newTickLower, int24 newTickUpper, uint256 protocolFee0, uint256 protocolFee1, bool wasManual, uint32 totalRebalances);

    function executeKeeperAction(uint256 positionId, uint8 actionType) external nonReentrant whenNotPaused onlyKeeper {
        Position storage pos = s.positions[positionId];
        if (pos.owner == address(0)) revert PositionDoesNotExist();
        PoolConfig memory pc = s.approvedPools[pos.poolId];
        // removePool is the per-pool kill switch: no keeping on a removed pool (V1 lib gate, kept)
        if (!pc.active) revert PoolInactive();
        if (actionType == 4) { IShapeKeeper(address(this)).closeLimit(positionId); return; }
        if (actionType == 5) { IShapeKeeper(address(this)).stopPosition(positionId); return; }
        if (!pos.autoSnuggle) revert NotAuthorized();
        if (pos.strategy == Strategy.Limit) revert NotRebalanceable();
        (int24 lo, int24 hi) = _band(pos);
        int24 tick = pc.positionAdapter.getTWAPTick(pc.pool, s.twapInterval);
        bool oor = tick < lo || tick >= hi;
        if (actionType == 1) {
            if (!oor) revert PositionInRange();
            if (pos.outOfRangeSince != 0) revert AlreadyTracking();
            // a snuggled group sits out of its band by construction; tracking it only
            // makes sense when the re-mint would move something (free to ask: a view)
            if (pos.strategy != Strategy.Spot && IShapeKeeper(address(this)).groupUnchanged(positionId)) revert RangeUnchanged();
            pos.outOfRangeSince = uint64(block.timestamp);
            emit OutOfRangeStatusUpdated(positionId, true, block.timestamp);
        } else if (actionType == 2) {
            if (!oor) revert PositionInRange();
            if (pos.outOfRangeSince == 0) revert OutOfRangeNotTracked();
            if (block.timestamp < pos.outOfRangeSince + pos.rebalanceDelay) revert DelayNotMet();
            if (pos.strategy == Strategy.Spot) _rebalance(positionId, pos, pc, false, false);
            else {
                // the spot library skips while SPOT is back inside the band (the TWAP lags
                // a move); the group path refuses the same way, or a re-mint would yank
                // the shells off a price that had just reached them (third review)
                _spotOutside(pc, lo, hi);
                IShapeKeeper(address(this)).rebalanceGroup(positionId, false);
            }
        } else if (actionType == 3) {
            // a tracked group whose re-mint would change nothing (the price bounced back
            // before the delay) may drop its tracking, or the next move skips the delay
            if (oor && (pos.strategy == Strategy.Spot || !IShapeKeeper(address(this)).groupUnchanged(positionId))) revert StillOutOfRange();
            if (pos.outOfRangeSince > 0 && block.timestamp < pos.outOfRangeSince + MIN_OOR_TRACKING_INTERVAL) revert TooSoonToResetTracking();
            pos.outOfRangeSince = 0;
            emit OutOfRangeStatusUpdated(positionId, false, 0);
        } else {
            revert InvalidActionType();
        }
    }

    /// @notice The owner's own rebalance. Pool must be active (the kill switch covers
    ///         the owner too) and the band out of range by the TWAP.
    function manualSnuggle(uint256 positionId) external nonReentrant whenNotPaused {
        Position storage pos = s.positions[positionId];
        if (pos.owner != msg.sender) revert NotPositionOwner();
        PoolConfig memory pc = s.approvedPools[pos.poolId];
        if (!pc.active) revert PoolInactive();
        if (pos.strategy == Strategy.Limit) revert NotRebalanceable();
        (int24 lo, int24 hi) = _band(pos);
        int24 tick = pc.positionAdapter.getTWAPTick(pc.pool, s.twapInterval);
        if (!(tick < lo || tick >= hi)) revert PositionInRange();
        if (pos.strategy == Strategy.Spot) _rebalance(positionId, pos, pc, true, false);
        else { _spotOutside(pc, lo, hi); IShapeKeeper(address(this)).rebalanceGroup(positionId, true); }
    }

    function _spotOutside(PoolConfig memory pc, int24 lo, int24 hi) internal view {
        int24 spot = pc.positionAdapter.getCurrentTick(pc.pool);
        if (!(spot < lo || spot >= hi)) revert PositionInRange();
    }

    /// @notice "Apply my settings now": the owner re-mints the position at its configured
    ///         width around the current price, whatever the range state. Spot in range is
    ///         a centred two-sided re-mint (the unused side comes back to the owner); spot
    ///         out of range is the manual snuggle; a shape is re-minted as a group. Same
    ///         fees, same gauge round trip, same TWAP bound; the owner pays the gas and it
    ///         counts as a rebalance (decided 2026-09-08: a width edit alone never moves
    ///         liquidity).
    function remint(uint256 positionId) external nonReentrant whenNotPaused {
        Position storage pos = s.positions[positionId];
        if (pos.owner != msg.sender) revert NotPositionOwner();
        PoolConfig memory pc = s.approvedPools[pos.poolId];
        if (!pc.active) revert PoolInactive();
        if (pos.strategy == Strategy.Limit) revert NotRebalanceable();
        // the deposit's same-block hold applies here too: deposit → width 1 → remint in
        // one block would hand most of the principal straight back (review 2026-09-09)
        if (block.timestamp < pos.depositTimestamp + MIN_POSITION_HOLD_TIME) revert MinimumHoldTimeNotMet();
        if (pos.strategy != Strategy.Spot) { IShapeKeeper(address(this)).rebalanceGroup(positionId, true); return; }
        RangeSlot storage r = pos.ranges[0];
        int24 tick = pc.positionAdapter.getTWAPTick(pc.pool, s.twapInterval);
        int24 spot = pc.positionAdapter.getCurrentTick(pc.pool);
        // centred whenever EITHER tick is inside the band: the snuggle path refuses a
        // spot-in position and the centred path bounds the TWAP/spot pair itself, so
        // a TWAP-out / spot-in moment must not turn "apply now" into a revert
        bool centred = !(tick < r.lower || tick >= r.upper) || !(spot < r.lower || spot >= r.upper);
        _rebalance(positionId, pos, pc, true, centred);
    }

    /// The band the keeper watches: the one range (spot), the core (curve), or the
    /// flanks' union (bid-ask: [bid.lower, ask.upper), or the one flank left). Tail
    /// ranges (weight 0) are surplus parked against the price, never the band.
    function _band(Position storage pos) internal view returns (int24 lo, int24 hi) {
        lo = pos.ranges[0].lower; hi = pos.ranges[0].upper;
        if (pos.strategy == Strategy.BidAsk) {
            for (uint256 i = pos.ranges.length; i > 0; i--) {
                if (pos.ranges[i - 1].weightBps != 0) { hi = pos.ranges[i - 1].upper; break; }
            }
        }
    }

    // ---------- spot: V1's snuggle on one range ----------

    /// @param centred in-range re-mint on the deposit geometry (remint) rather than the snuggle
    function _rebalance(uint256 positionId, Position storage pos, PoolConfig memory pc, bool isManual, bool centred) internal {
        RangeSlot storage r = pos.ranges[0];
        uint256 oldTid = r.tokenId;
        StakingManager sm = StakingManager(s.stakingManager);
        IRewardAdapter via = _stakedVia(pc, r.manager, oldTid);   // before the unstake clears the note
        (uint256 rewards, uint256 uf0, uint256 uf1) = _unstake(pc, r.manager, oldTid);
        // rewards that came out of an adapter the pool no longer names are split here,
        // through that adapter, before the library runs with the pool's own (gate 2 M-1:
        // the library splits through ctx.rewardAdapter and skips the branch on none)
        if (rewards > 0 && address(via) != address(pc.rewardAdapter)) {
            (,, pos.cumulativeRewards,,) = SnuggleRebalanceLib.processAllEarnings(SnuggleRebalanceLib.EarningsContext({
                tokenId: positionId, posOwner: pos.owner, token0: pc.token0, token1: pc.token1,
                rewardsEarned: rewards, fees0: 0, fees1: 0,
                rewardAdapter: via, stakingManager: sm,
                performanceFeeBps: s.performanceFeeBps, referralFeeBps: s.referralFeeBps,
                referrerAddr: s.referrer[pos.owner], treasury: s.treasury, isExempt: s.feeExempt[pos.owner],
                cumulativeFees0: pos.cumulativeFees0, cumulativeFees1: pos.cumulativeFees1, cumulativeRewards: pos.cumulativeRewards
            }));
            rewards = 0;
        }
        // the library's compounding read asks the StakingManager, which asks this diamond
        // for positions(oldTid) by bare id: name the position so the answer is this one
        s.activePosition = positionId;
        SnuggleRebalanceLib.RebalanceContext memory ctx = SnuggleRebalanceLib.RebalanceContext({
                posOwner: pos.owner, poolId: pos.poolId, rangeWidthBps: pos.rangeWidthBps,
                currentTickLower: r.lower, currentTickUpper: r.upper, autoCompoundEnabled: pos.autoCompound,
                totalRebalances: pos.totalRebalances,
                cumulativeFees0: pos.cumulativeFees0, cumulativeFees1: pos.cumulativeFees1, cumulativeRewards: pos.cumulativeRewards,
                pool: pc.pool, token0: pc.token0, token1: pc.token1, fee: pc.fee, tickSpacing: pc.tickSpacing,
                // an opted-out position hands the library no reward adapter: a skipped re-cut
                // must not re-stake the old NFT (there are no rewards to split either way)
                adapter: pc.positionAdapter, rewardAdapter: pos.noStake && rewards == 0 ? IRewardAdapter(address(0)) : pc.rewardAdapter,
                twapInterval: s.twapInterval, slippageBps: s.slippageBps,
                performanceFeeBps: s.performanceFeeBps, referralFeeBps: s.referralFeeBps,
                treasury: s.treasury, stakingManager: sm, isExempt: s.feeExempt[pos.owner],
                referrerAddr: s.referrer[pos.owner],
                rewardsEarned: rewards, unstakeFees0: uf0, unstakeFees1: uf1
            });
        SnuggleRebalanceLib.RebalanceResult memory res = centred
            ? SnuggleRebalanceLib.executeRemint(ctx, oldTid)
            : SnuggleRebalanceLib.executeRebalance(ctx, oldTid, isManual);
        s.activePosition = 0;
        pos.cumulativeFees0 = res.updatedCumulativeFees0;
        pos.cumulativeFees1 = res.updatedCumulativeFees1;
        pos.cumulativeRewards = res.updatedCumulativeRewards;
        if (res.skipped) { _noteStake(pc, r.manager, oldTid); return; }   // the library re-staked the old NFT and journaled why
        // the range swaps its NFT in place; the position id does not change. The old key
        // goes under the manager the range was minted on, the new one under the manager
        // the pool's adapter mints on today (they differ only after a relist to another venue)
        address newMgr = pc.positionAdapter.positionManager();
        _stakeFor(positionId, pc, newMgr, res.newTokenId);
        delete s.nftToPosition[LibAppStorage.nftKey(r.manager, oldTid)];
        if (s.tokenToPosition[oldTid] == positionId) delete s.tokenToPosition[oldTid];
        s.nftToPosition[LibAppStorage.nftKey(newMgr, res.newTokenId)] = positionId;
        if (s.tokenToPosition[res.newTokenId] == 0) s.tokenToPosition[res.newTokenId] = positionId;   // first-come, see _addRange
        r.tokenId = res.newTokenId; r.lower = res.newTickLower; r.upper = res.newTickUpper; r.manager = newMgr;
        pos.outOfRangeSince = 0;
        pos.totalRebalances += 1;
        pos.lastRebalanceTime = uint32(block.timestamp);
        // a re-mint's leftover (the library reports it and leaves it here; a snuggle's
        // dust it still pays itself): storage is settled, now the fee and the owner
        _payLeftover(positionId, pos.owner, pc.active, pc.token0, res.leftover0, res.compounded0);
        _payLeftover(positionId, pos.owner, pc.active, pc.token1, res.leftover1, res.compounded1);
        emit SnuggleRebalanced(positionId, pos.owner, oldTid, res.newTokenId, res.newTickLower, res.newTickUpper,
            res.perfFee0, res.perfFee1, isManual, pos.totalRebalances);
    }

    /// What a centred re-mint could not put back in the band, on its way to the owner's
    /// wallet. The part the re-mint added from fees is earnings and leaves free (the leftover
    /// counts as earnings first); the rest is principal leaving the pool and pays the exit
    /// fee. STRICT: this can be principal, so a frozen owner reverts the remint.
    function _payLeftover(uint256 positionId, address owner, bool poolActive, address token, uint256 left, uint256 compounded) internal {
        if (left == 0) return;
        uint256 free = left < compounded ? left : compounded;
        IERC20(token).safeTransfer(owner, free + _exitFee(positionId, owner, poolActive, token, left - free));
    }
}
