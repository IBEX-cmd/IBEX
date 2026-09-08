// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import "../Base.sol";
import "../../libraries/SnuggleRebalanceLib.sol";
import "../../libraries/SnuggleLogic.sol";
import "../../StakingManager.sol";

/// @notice IBEX V2 positions: deposit (two-sided and single-sided) and withdraw, on
///         the V2 model (a position is its own id and holds one or more ranges).
///         The mint, the earnings split and the frozen-leg-tolerant principal
///         collect are the SAME reviewed library calls V1 makes, reached by
///         delegatecall from the facet exactly as V1 reaches them from the proxy.
///         Spot only in this facet; shapes mint their ranges through the strategy
///         facet and land in the same storage, and this withdraw already walks
///         every range a position holds.
contract PositionFacet is Base {
    using SafeERC20 for IERC20;

    error DeadlineExpired();
    error StakingManagerNotSet();
    error ZeroDeposit();
    error ZeroLiquidityMinted();
    error TokenNotInPool();
    error MaxPositionsPerUserReached();
    error MaxTotalPositionsReached();
    error MinimumHoldTimeNotMet();
    error CannotReferSelf();

    event PositionCreated(uint256 indexed positionId, address indexed owner, bytes32 indexed poolId,
        Strategy strategy, uint256 tokenId, int24 tickLower, int24 tickUpper, uint128 liquidity, bool autoSnuggle);
    event PositionWithdrawn(uint256 indexed positionId, address indexed owner, uint256 amount0, uint256 amount1, uint256[] tokenIds);
    event ReferrerSet(address indexed user, address indexed referrer);

    // ---------- deposits ----------

    function deposit(bytes32 poolId, uint256 amount0Desired, uint256 amount1Desired, uint24 rangeWidthBps,
        uint256 rebalanceDelay, bool autoSnuggleEnabled, bool autoCompoundEnabled, uint256 deadline, address ref)
        external nonReentrant whenNotPaused returns (uint256 positionId)
    {
        return _deposit(poolId, amount0Desired, amount1Desired, rangeWidthBps, rebalanceDelay,
            autoSnuggleEnabled, autoCompoundEnabled, deadline, ref, false);
    }

    function depositSingleSided(bytes32 poolId, address token, uint256 amount, uint24 rangeWidthBps,
        uint256 rebalanceDelay, bool autoSnuggleEnabled, bool autoCompoundEnabled, uint256 deadline, address ref)
        external nonReentrant whenNotPaused returns (uint256 positionId)
    {
        PoolConfig storage pc = s.approvedPools[poolId];
        if (token != pc.token0 && token != pc.token1) revert TokenNotInPool();
        bool isToken0 = token == pc.token0;
        return _deposit(poolId, isToken0 ? amount : 0, isToken0 ? 0 : amount, rangeWidthBps, rebalanceDelay,
            autoSnuggleEnabled, autoCompoundEnabled, deadline, ref, true);
    }

    function _deposit(bytes32 poolId, uint256 amount0Desired, uint256 amount1Desired, uint24 rangeWidthBps,
        uint256 rebalanceDelay, bool autoSnuggleEnabled, bool autoCompoundEnabled, uint256 deadline, address ref,
        bool singleSided) internal returns (uint256 positionId)
    {
        if (block.timestamp > deadline) revert DeadlineExpired();
        if (s.stakingManager == address(0)) revert StakingManagerNotSet();
        PoolConfig memory pc = s.approvedPools[poolId];
        if (!pc.active) revert PoolNotApproved();
        if (amount0Desired == 0 && amount1Desired == 0) revert ZeroDeposit();
        SnuggleLogic.validateParameters(rangeWidthBps, rebalanceDelay,
            SnuggleLogic.ValidationBounds(s.minRangeWidthBps, s.maxRangeWidthBps));
        _setReferrer(msg.sender, ref);
        uint256 actual0 = _transferIn(pc.token0, amount0Desired);
        uint256 actual1 = _transferIn(pc.token1, amount1Desired);
        SnuggleRebalanceLib.MintResult memory r = SnuggleRebalanceLib.executeMint(
            SnuggleRebalanceLib.MintContext({
                pool: pc.pool, token0: pc.token0, token1: pc.token1, fee: pc.fee, tickSpacing: pc.tickSpacing,
                adapter: pc.positionAdapter, actualAmount0: actual0, actualAmount1: actual1,
                rangeWidthBps: rangeWidthBps, singleSided: singleSided,
                twapInterval: s.twapInterval, slippageBps: s.slippageBps
            }), deadline);
        if (r.liquidity == 0) revert ZeroLiquidityMinted();
        positionId = _create(poolId, Strategy.Spot, rangeWidthBps, rebalanceDelay, autoSnuggleEnabled, autoCompoundEnabled);
        _addRange(positionId, pc.positionAdapter.positionManager(), r.tokenId, r.tickLower, r.tickUpper, 10_000);
        // stake sits in the manager's try/catch, as in V1: a failed stake never fails the deposit
        StakingManager(s.stakingManager).tryStake(r.tokenId, pc.rewardAdapter, pc.positionAdapter, pc.pool);
        emit PositionCreated(positionId, msg.sender, poolId, Strategy.Spot, r.tokenId, r.tickLower, r.tickUpper, r.liquidity, autoSnuggleEnabled);
    }

    // ---------- withdraw ----------

    /// @notice Withdraw every range of a position. No pause gate, no pool-active gate:
    ///         exits never depend on the operator (V1 invariant, kept).
    function withdraw(uint256 positionId, bool returnNFT) external nonReentrant {
        Position storage pos = s.positions[positionId];
        if (pos.owner != msg.sender) revert NotPositionOwner();
        if (block.timestamp < pos.depositTimestamp + MIN_POSITION_HOLD_TIME) revert MinimumHoldTimeNotMet();
        PoolConfig memory pc = s.approvedPools[pos.poolId];
        StakingManager sm = StakingManager(s.stakingManager);
        uint256 rewards; uint256 fees0; uint256 fees1;
        uint256 total0; uint256 total1;
        uint256 n = pos.ranges.length;
        // legs 1-2 per range: unstake (rewards + any fees the adapter returns) and collect fees to the vault
        for (uint256 i = 0; i < n; i++) {
            uint256 tid = pos.ranges[i].tokenId;
            if (address(sm) != address(0)) {
                (uint256 rw, uint256 f0, uint256 f1) = sm.tryUnstake(tid, pc.rewardAdapter, pc.pool, address(this));
                rewards += rw; fees0 += f0; fees1 += f1;
            }
            (uint256 c0, uint256 c1) = pc.positionAdapter.collect(tid, address(this));
            fees0 += c0; fees1 += c1;
        }
        // leg 3: one earnings split for the whole position (performance fee, referral, remainder to owner)
        {
            uint256 rem0; uint256 rem1;
            (pos.cumulativeFees0, pos.cumulativeFees1, pos.cumulativeRewards, rem0, rem1) =
                SnuggleRebalanceLib.processAllEarnings(SnuggleRebalanceLib.EarningsContext({
                    tokenId: positionId, posOwner: msg.sender, token0: pc.token0, token1: pc.token1,
                    rewardsEarned: rewards, fees0: fees0, fees1: fees1,
                    rewardAdapter: pc.rewardAdapter, stakingManager: sm,
                    performanceFeeBps: s.performanceFeeBps, referralFeeBps: s.referralFeeBps,
                    referrerAddr: s.referrer[msg.sender], treasury: s.treasury, isExempt: s.feeExempt[msg.sender],
                    cumulativeFees0: pos.cumulativeFees0, cumulativeFees1: pos.cumulativeFees1,
                    cumulativeRewards: pos.cumulativeRewards
                }));
            total0 = rem0; total1 = rem1;
        }
        // leg 4 per range: principal straight to the owner, tolerant of a frozen leg
        uint256[] memory tokenIds = new uint256[](n);
        address[] memory managers = new address[](n);
        for (uint256 i = 0; i < n; i++) {
            uint256 tid = pos.ranges[i].tokenId;
            tokenIds[i] = tid; managers[i] = pos.ranges[i].manager;
            (,,,,, uint128 liq) = pc.positionAdapter.getPosition(tid);
            if (liq > 0) {
                pc.positionAdapter.decreaseLiquidity(tid, liq, 0, 0, block.timestamp + 1 hours);
                (uint256 a0, uint256 a1) = SnuggleRebalanceLib.collectPrincipalToOwner(pc.positionAdapter, tid, msg.sender);
                total0 += a0; total1 += a1;
            }
        }
        // storage before the NFT interactions (CEI)
        _remove(positionId, msg.sender, managers, tokenIds);
        for (uint256 i = 0; i < n; i++) {
            if (returnNFT) IERC721(managers[i]).safeTransferFrom(address(this), msg.sender, tokenIds[i]);
            else pc.positionAdapter.burn(tokenIds[i]);
        }
        emit PositionWithdrawn(positionId, msg.sender, total0, total1, tokenIds);
    }

    // ---------- views ----------

    function getPosition(uint256 positionId) external view returns (Position memory) { return s.positions[positionId]; }
    /// @notice The owner of a V2 position id (zero when there is none). The gas bank
    ///         charges by owner and must key on the same id `executeKeeperAction` takes;
    ///         `positions(uint256)` below is keyed by NFT id and is the wrong lookup for it.
    function positionOwner(uint256 positionId) external view returns (address) { return s.positions[positionId].owner; }
    function userPositions(address owner) external view returns (uint256[] memory) { return s.userPositions[owner]; }
    function userPositionCount(address owner) external view returns (uint256) { return s.userPositions[owner].length; }
    function positionOfNft(address nftManager, uint256 tokenId) external view returns (uint256) {
        return s.nftToPosition[LibAppStorage.nftKey(nftManager, tokenId)];
    }

    /// @notice The diamond receives position NFTs from the adapters (unstake hands the
    ///         NFT back) and from users returning one. Only the listed managers.
    function onERC721Received(address, address, uint256, bytes calldata) external view returns (bytes4) {
        if (!s.allowedPositionManagers[msg.sender]) revert PositionManagerNotAllowed();
        return this.onERC721Received.selector;
    }
    function nextPositionId() external view returns (uint256) { return s.nextPositionId; }

    /// @notice V1-shaped position view, NFT-keyed, for the shared StakingManager's
    ///         compounding path (it reads owner, the range's ticks and autoCompound).
    ///         Resolved through the bare-tokenId index; see AppStorage for its caveat.
    function positions(uint256 tokenId) external view returns (
        uint256, bytes32, address, uint24, int24, int24, bool, bool, uint64, uint64, uint32, uint32, uint64, uint128, uint128, uint128, uint128)
    {
        uint256 id = s.tokenToPosition[tokenId];
        Position storage p = s.positions[id];
        int24 lo; int24 hi;
        for (uint256 i = 0; i < p.ranges.length; i++) {
            if (p.ranges[i].tokenId == tokenId) { lo = p.ranges[i].lower; hi = p.ranges[i].upper; break; }
        }
        return (tokenId, p.poolId, p.owner, p.rangeWidthBps, lo, hi, p.autoSnuggle, p.autoCompound, p.rebalanceDelay,
            p.outOfRangeSince, p.totalRebalances, p.lastRebalanceTime, p.depositTimestamp,
            p.cumulativeFees0, p.cumulativeFees1, p.cumulativeRewards, 0);
    }

    // ---------- internals ----------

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
