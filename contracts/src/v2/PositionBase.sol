// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "../libraries/SnuggleRebalanceLib.sol";

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "./Base.sol";
import "../StakingManager.sol";

/// @notice What every facet that creates or destroys a position shares: the record,
///         the range registry (manager-qualified key plus the bare-id compat index),
///         the per-user index, token pull-in and referral capture. PositionFacet
///         (spot) and StrategyFacet (shapes) inherit it, so a curve's ranges land in
///         exactly the storage a spot deposit's range lands in, and one withdraw
///         serves both.
abstract contract PositionBase is Base {
    using SafeERC20 for IERC20;

    error DeadlineExpired();
    error StakingManagerNotSet();
    error ZeroDeposit();
    error ZeroLiquidityMinted();
    error MaxPositionsPerUserReached();
    error MaxTotalPositionsReached();
    error MinimumHoldTimeNotMet();
    error CannotReferSelf();
    error RangeUnchanged();     // the re-mint would reproduce the ranges already held: nothing to pay for

    /// The same event, from either facet, for the first (or only) range: the keeper
    /// and the app index positions on it.
    event PositionCreated(uint256 indexed positionId, address indexed owner, bytes32 indexed poolId,
        Strategy strategy, uint256 tokenId, int24 tickLower, int24 tickUpper, uint128 liquidity, bool autoSnuggle);
    event ReferrerSet(address indexed user, address indexed referrer);
    /// From withdraw (the owner) and from a limit order's close (the keeper, paying the owner).
    event PositionWithdrawn(uint256 indexed positionId, address indexed owner, uint256 amount0, uint256 amount1, uint256[] tokenIds);

    function _create(bytes32 poolId, Strategy strategy, uint24 rangeWidthBps, uint256 rebalanceDelay,
        bool autoSnuggle, bool autoCompound) internal returns (uint256 id)
    {
        if (s.userPositions[msg.sender].length >= s.maxPositionsPerUser) revert MaxPositionsPerUserReached();
        if (s.totalPositions >= s.maxTotalPositions) revert MaxTotalPositionsReached();
        id = s.nextPositionId++;
        Position storage p = s.positions[id];
        p.owner = msg.sender; p.poolId = poolId; p.strategy = strategy;
        p.rangeWidthBps = rangeWidthBps; p.rebalanceDelay = uint64(rebalanceDelay);
        p.autoSnuggle = autoSnuggle; p.autoCompound = autoCompound;
        p.depositTimestamp = uint64(block.timestamp);
        s.positionIndexInUser[id] = s.userPositions[msg.sender].length;
        s.userPositions[msg.sender].push(id);
        s.totalPositions++;
    }

    function _addRange(uint256 id, address nftManager, uint256 tokenId, int24 lower, int24 upper, uint16 weightBps) internal {
        s.positions[id].ranges.push(RangeSlot({ tokenId: tokenId, lower: lower, upper: upper, weightBps: weightBps, manager: nftManager }));
        s.nftToPosition[LibAppStorage.nftKey(nftManager, tokenId)] = id;
        // the bare-id compat index is first-come: two managers CAN mint the same id (their
        // counters are independent), and refusing the mint blocked every deposit and
        // rebalance on the trailing venue until its counter moved on — griefable for the
        // cost of a few dust deposits (gate review 2026-09-09). The vault's own logic keys
        // on nftToPosition; the compat view resolves through activePosition first.
        if (s.tokenToPosition[tokenId] == 0) s.tokenToPosition[tokenId] = id;
    }

    // ---------- stake bookkeeping: a range remembers the adapter that holds it ----------

    /// The reward adapter a range is staked through, else the pool's current one.
    function _stakedVia(PoolConfig memory pc, address manager, uint256 tokenId) internal view returns (IRewardAdapter) {
        address via = s.stakedVia[LibAppStorage.nftKey(manager, tokenId)];
        return via != address(0) ? IRewardAdapter(via) : pc.rewardAdapter;
    }

    /// The adapter a position's emissions are split through: the one noted as holding
    /// any of its ranges, else the pool's. Read BEFORE the unstake that clears the note.
    /// Gate 2 M-1 (2026-09-17): splitting through the pool's CURRENT adapter after a
    /// repoint to none (or to another reward token) left the UP an old adapter had just
    /// swept into the diamond unpaid, with no rescue.
    function _rewardsVia(PoolConfig memory pc, Position storage pos) internal view returns (IRewardAdapter) {
        for (uint256 i = 0; i < pos.ranges.length; i++) {
            address via = s.stakedVia[LibAppStorage.nftKey(pos.ranges[i].manager, pos.ranges[i].tokenId)];
            if (via != address(0)) return IRewardAdapter(via);
        }
        return pc.rewardAdapter;
    }

    /// One earnings split for a position (performance fee, referral, remainder to the
    /// owner) through `via`; writes the cumulative counters, returns the owner's fee legs.
    function _splitEarnings(uint256 positionId, Position storage pos, PoolConfig memory pc, IRewardAdapter via,
                            uint256 rewards, uint256 fees0, uint256 fees1) internal returns (uint256 rem0, uint256 rem1)
    {
        address owner = pos.owner;
        (pos.cumulativeFees0, pos.cumulativeFees1, pos.cumulativeRewards, rem0, rem1) =
            SnuggleRebalanceLib.processAllEarnings(SnuggleRebalanceLib.EarningsContext({
                tokenId: positionId, posOwner: owner, token0: pc.token0, token1: pc.token1,
                rewardsEarned: rewards, fees0: fees0, fees1: fees1,
                rewardAdapter: via, stakingManager: StakingManager(s.stakingManager),
                performanceFeeBps: s.performanceFeeBps, referralFeeBps: s.referralFeeBps,
                referrerAddr: s.referrer[owner], treasury: s.treasury, isExempt: s.feeExempt[owner],
                cumulativeFees0: pos.cumulativeFees0, cumulativeFees1: pos.cumulativeFees1, cumulativeRewards: pos.cumulativeRewards
            }));
    }

    /// Record which adapter holds the range after a stake attempt (none if it failed).
    function _noteStake(PoolConfig memory pc, address manager, uint256 tokenId) internal {
        bytes32 k = LibAppStorage.nftKey(manager, tokenId);
        if (address(pc.rewardAdapter) != address(0) && pc.rewardAdapter.isStaked(tokenId)) s.stakedVia[k] = address(pc.rewardAdapter);
        else delete s.stakedVia[k];
    }

    /// The position's own choice: a range of a position that opted out of emissions is
    /// never staked, on deposit, re-cut or re-mint (the fee-lane path the vault already has).
    function _stakeFor(uint256 positionId, PoolConfig memory pc, address manager, uint256 tokenId) internal {
        if (s.positions[positionId].noStake) return;
        _stake(pc, manager, tokenId);
    }

    /// The manager's try-stake (a failed stake never fails the caller, as in V1), noted.
    function _stake(PoolConfig memory pc, address manager, uint256 tokenId) internal {
        if (s.stakingManager == address(0)) return;
        StakingManager(s.stakingManager).tryStake(tokenId, pc.rewardAdapter, pc.positionAdapter, pc.pool);
        _noteStake(pc, manager, tokenId);
    }

    /// Unstake through the adapter that holds the range (a repointed pool still exits),
    /// returning what the manager collected on the way out; the note is cleared.
    function _unstake(PoolConfig memory pc, address manager, uint256 tokenId) internal returns (uint256 rw, uint256 f0, uint256 f1) {
        if (s.stakingManager == address(0)) return (0, 0, 0);
        IRewardAdapter via = _stakedVia(pc, manager, tokenId);
        (rw, f0, f1) = StakingManager(s.stakingManager).tryUnstake(tokenId, via, pc.pool, address(this));
        // the manager swallows a failing gauge: forget the holder only once the range is
        // really out, or one hiccup would re-open the repoint trap (confirmation pass)
        if (address(via) == address(0) || !via.isStaked(tokenId)) delete s.stakedVia[LibAppStorage.nftKey(manager, tokenId)];
    }

    /// True when the range is in a gauge (the one that holds it, or the pool's).
    function _isStaked(PoolConfig memory pc, address manager, uint256 tokenId) internal view returns (bool) {
        IRewardAdapter via = _stakedVia(pc, manager, tokenId);
        return address(via) != address(0) && via.isStaked(tokenId);
    }

    function _remove(uint256 id, address owner, address[] memory managers, uint256[] memory tokenIds) internal {
        uint256[] storage list = s.userPositions[owner];
        uint256 idx = s.positionIndexInUser[id];
        uint256 last = list.length - 1;
        if (idx != last) { uint256 moved = list[last]; list[idx] = moved; s.positionIndexInUser[moved] = idx; }
        list.pop();
        delete s.positionIndexInUser[id];
        for (uint256 i = 0; i < tokenIds.length; i++) {
            delete s.nftToPosition[LibAppStorage.nftKey(managers[i], tokenIds[i])];
            if (s.tokenToPosition[tokenIds[i]] == id) delete s.tokenToPosition[tokenIds[i]];
        }
        delete s.positions[id];
        delete s.stops[id];
        s.totalPositions--;
    }

    // ---------- the entry and exit fees ----------

    /// Collect a range's owed tokens to the diamond and return what ARRIVED: the balance
    /// delta around this one call, never the collect's own figures (a token that takes a
    /// cut in transfer would otherwise be paid out from other positions' residuals) and
    /// never a whole balance (the diamond holds residuals).
    function _collectHere(PoolConfig memory pc, uint256 tokenId) internal returns (uint256 got0, uint256 got1) {
        uint256 b0 = IERC20(pc.token0).balanceOf(address(this));
        uint256 b1 = IERC20(pc.token1).balanceOf(address(this));
        pc.positionAdapter.collect(tokenId, address(this));
        got0 = IERC20(pc.token0).balanceOf(address(this)) - b0;
        got1 = IERC20(pc.token1).balanceOf(address(this)) - b1;
    }

    /// The exit fee on `amount` of principal on its way to `owner`: paid to the treasury, the
    /// rest returned for the caller to pay out. Nothing is charged to a fee-exempt owner, nor
    /// while the vault is paused or the position's pool is not active (an exit the operator
    /// caused). The treasury leg never reverts: a fee it cannot receive stays with the owner
    /// (FlowFeeForgone), so no exit depends on it. EVERY caller pays the owner AFTER this
    /// call — a caller that starved the fee leg of gas starves its own payout too.
    function _exitFee(uint256 positionId, address owner, bool poolActive, address token, uint256 amount)
        internal returns (uint256 net)
    {
        net = amount;
        if (amount == 0 || s.feeExempt[owner] || s.paused || !poolActive) return net;
        uint256 bps = s.exitFeeBps;
        if (bps > MAX_FLOW_FEE_BPS) bps = MAX_FLOW_FEE_BPS;
        uint256 fee = amount * bps / BPS;
        if (fee == 0) return net;
        if (_tryTransfer(token, s.treasury, fee)) {
            net = amount - fee;
            emit FlowFeeCollected(positionId, owner, token, true, fee);
        } else {
            emit FlowFeeForgone(positionId, token, fee);
        }
    }

    /// The entry fee's rate for `owner`, clamped (0 when exempt).
    function _entryBps(address owner) internal view returns (uint256 bps) {
        if (s.feeExempt[owner]) return 0;
        bps = s.entryFeeBps;
        if (bps > MAX_FLOW_FEE_BPS) bps = MAX_FLOW_FEE_BPS;
    }

    /// What to hold back from `actual` before offering the rest to a mint.
    function _entryReserve(uint256 actual, uint256 bps) internal pure returns (uint256) {
        return actual * bps / BPS;
    }

    /// The entry fee on what the pool actually took: 1% of `used + fee`, never more than
    /// `cap` — what the caller still holds of the depositor's tokens after the mint (both
    /// divisions floor, so the unclamped figure can pass the reserve by a wei when the mint
    /// takes the whole offer). The caller refunds `cap - fee`. STRICT: a deposit whose fee
    /// cannot be paid reverts and the depositor keeps everything.
    function _entryFee(uint256 positionId, address owner, address token, uint256 used, uint256 cap, uint256 bps)
        internal returns (uint256 fee)
    {
        if (bps == 0 || used == 0) return 0;
        fee = used * bps / (BPS - bps);
        if (fee > cap) fee = cap;
        if (fee == 0) return 0;
        IERC20(token).safeTransfer(s.treasury, fee);
        emit FlowFeeCollected(positionId, owner, token, false, fee);
    }

    /// A transfer that never reverts (SnuggleRebalanceLib._tryTransfer, V35-01 decoding).
    function _tryTransfer(address token, address to, uint256 amount) internal returns (bool) {
        (bool ok, bytes memory data) = token.call(abi.encodeWithSelector(IERC20.transfer.selector, to, amount));
        return ok && (data.length == 0 || (data.length >= 32 && abi.decode(data, (uint256)) != 0));
    }

    function _transferIn(address token, uint256 amount) internal returns (uint256 actual) {
        if (amount == 0) return 0;
        uint256 before = IERC20(token).balanceOf(address(this));
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        actual = IERC20(token).balanceOf(address(this)) - before;
    }

    function _setReferrer(address user, address ref) internal {
        if (ref == address(0) || s.referrer[user] != address(0)) return;
        if (ref == user) revert CannotReferSelf();
        s.referrer[user] = ref;
        emit ReferrerSet(user, ref);
    }
}
