// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "./Base.sol";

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
        // the bare-id compat index must never point at another live position (V1 semantics)
        if (s.tokenToPosition[tokenId] != 0 && s.tokenToPosition[tokenId] != id) revert TokenIdCollision();
        s.tokenToPosition[tokenId] = id;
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
        s.totalPositions--;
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
