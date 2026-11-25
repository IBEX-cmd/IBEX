// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import "../PositionBase.sol";
import "../../libraries/SnuggleRebalanceLib.sol";
import "../../libraries/SnuggleLogic.sol";
import "../../StakingManager.sol";

/// @notice IBEX V2 positions: deposit (two-sided and single-sided) and withdraw, on
///         the V2 model (a position is its own id and holds one or more ranges).
///         The mint, the earnings split and the frozen-leg-tolerant principal
///         collect are the SAME reviewed library calls V1 makes, reached by
///         delegatecall from the facet exactly as V1 reaches them from the proxy.
///         Spot only in this facet; shapes mint their ranges through the strategy
///         facet and land in the same storage (PositionBase), and this withdraw
///         already walks every range a position holds.
contract PositionFacet is PositionBase {
    using SafeERC20 for IERC20;

    error TokenNotInPool();


    // ---------- deposits ----------

    function deposit(bytes32 poolId, uint256 amount0Desired, uint256 amount1Desired, uint24 rangeWidthBps,
        uint256 rebalanceDelay, bool autoSnuggleEnabled, bool autoCompoundEnabled, uint256 deadline, address ref)
        external nonReentrant whenNotPaused returns (uint256 positionId)
    {
        return _deposit(poolId, amount0Desired, amount1Desired, rangeWidthBps, rebalanceDelay,
            autoSnuggleEnabled, autoCompoundEnabled, deadline, ref, false, true);
    }

    /// @notice The same deposit with the emissions choice: `stake` false keeps every range of the
    ///         position out of the gauge, so it earns the pool's swap fees instead of UP (a staked
    ///         position's fees go to the gauge's voters). Switchable later with setStaking.
    function deposit(bytes32 poolId, uint256 amount0Desired, uint256 amount1Desired, uint24 rangeWidthBps,
        uint256 rebalanceDelay, bool autoSnuggleEnabled, bool autoCompoundEnabled, uint256 deadline, address ref, bool stake)
        external nonReentrant whenNotPaused returns (uint256 positionId)
    {
        return _deposit(poolId, amount0Desired, amount1Desired, rangeWidthBps, rebalanceDelay,
            autoSnuggleEnabled, autoCompoundEnabled, deadline, ref, false, stake);
    }

    function depositSingleSided(bytes32 poolId, address token, uint256 amount, uint24 rangeWidthBps,
        uint256 rebalanceDelay, bool autoSnuggleEnabled, bool autoCompoundEnabled, uint256 deadline, address ref)
        external nonReentrant whenNotPaused returns (uint256 positionId)
    {
        PoolConfig storage pc = s.approvedPools[poolId];
        if (token != pc.token0 && token != pc.token1) revert TokenNotInPool();
        bool isToken0 = token == pc.token0;
        return _deposit(poolId, isToken0 ? amount : 0, isToken0 ? 0 : amount, rangeWidthBps, rebalanceDelay,
            autoSnuggleEnabled, autoCompoundEnabled, deadline, ref, true, true);
    }

    /// @notice The one-token deposit with the emissions choice (see deposit's `stake`).
    function depositSingleSided(bytes32 poolId, address token, uint256 amount, uint24 rangeWidthBps,
        uint256 rebalanceDelay, bool autoSnuggleEnabled, bool autoCompoundEnabled, uint256 deadline, address ref, bool stake)
        external nonReentrant whenNotPaused returns (uint256 positionId)
    {
        PoolConfig storage pc = s.approvedPools[poolId];
        if (token != pc.token0 && token != pc.token1) revert TokenNotInPool();
        bool isToken0 = token == pc.token0;
        return _deposit(poolId, isToken0 ? amount : 0, isToken0 ? 0 : amount, rangeWidthBps, rebalanceDelay,
            autoSnuggleEnabled, autoCompoundEnabled, deadline, ref, true, stake);
    }

    function _deposit(bytes32 poolId, uint256 amount0Desired, uint256 amount1Desired, uint24 rangeWidthBps,
        uint256 rebalanceDelay, bool autoSnuggleEnabled, bool autoCompoundEnabled, uint256 deadline, address ref,
        bool singleSided, bool stake) internal returns (uint256 positionId)
    {
        if (block.timestamp > deadline) revert DeadlineExpired();
        if (s.stakingManager == address(0)) revert StakingManagerNotSet();
        PoolConfig memory pc = s.approvedPools[poolId];
        if (!pc.active) revert PoolNotApproved();
        if (amount0Desired == 0 && amount1Desired == 0) revert ZeroDeposit();
        SnuggleLogic.validateParameters(rangeWidthBps, rebalanceDelay,
            SnuggleLogic.ValidationBounds(s.minRangeWidthBps, s.maxRangeWidthBps));
        _setReferrer(msg.sender, ref);
        // the entry fee: hold back the rate's share of each token, offer the rest to the mint
        // (the library refunds what the mint leaves of the OFFER), then take the fee on what
        // the pool actually took out of the held-back part and hand the rest of it back
        uint256 bps = _entryBps(msg.sender);
        uint256 held0 = _transferIn(pc.token0, amount0Desired);
        uint256 held1 = _transferIn(pc.token1, amount1Desired);
        uint256 offer0 = held0 - _entryReserve(held0, bps);
        uint256 offer1 = held1 - _entryReserve(held1, bps);
        held0 -= offer0; held1 -= offer1;
        SnuggleRebalanceLib.MintResult memory r = SnuggleRebalanceLib.executeMint(
            SnuggleRebalanceLib.MintContext({
                pool: pc.pool, token0: pc.token0, token1: pc.token1, fee: pc.fee, tickSpacing: pc.tickSpacing,
                adapter: pc.positionAdapter, actualAmount0: offer0, actualAmount1: offer1,
                rangeWidthBps: rangeWidthBps, singleSided: singleSided,
                twapInterval: s.twapInterval, slippageBps: s.slippageBps
            }), deadline);
        if (r.liquidity == 0) revert ZeroLiquidityMinted();
        positionId = _create(poolId, Strategy.Spot, rangeWidthBps, rebalanceDelay, autoSnuggleEnabled, autoCompoundEnabled);
        if (!stake) s.positions[positionId].noStake = true;
        address mgr = pc.positionAdapter.positionManager();
        _addRange(positionId, mgr, r.tokenId, r.tickLower, r.tickUpper, 10_000);
        // stake sits in the manager's try/catch, as in V1: a failed stake never fails the deposit
        _stakeFor(positionId, pc, mgr, r.tokenId);
        held0 -= _entryFee(positionId, msg.sender, pc.token0, r.amount0Used, held0, bps);
        held1 -= _entryFee(positionId, msg.sender, pc.token1, r.amount1Used, held1, bps);
        if (held0 > 0) IERC20(pc.token0).safeTransfer(msg.sender, held0);
        if (held1 > 0) IERC20(pc.token1).safeTransfer(msg.sender, held1);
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
        uint256 rewards; uint256 fees0; uint256 fees1;
        uint256 total0; uint256 total1;
        uint256 n = pos.ranges.length;
        IRewardAdapter via = _rewardsVia(pc, pos);   // before the unstakes clear the notes (gate 2 M-1)
        // legs 1-2 per range: unstake (rewards + any fees the adapter returns) and collect fees to the vault
        for (uint256 i = 0; i < n; i++) {
            uint256 tid = pos.ranges[i].tokenId;
            (uint256 rw, uint256 f0, uint256 f1) = _unstake(pc, pos.ranges[i].manager, tid);
            rewards += rw; fees0 += f0; fees1 += f1;
            (uint256 c0, uint256 c1) = pc.positionAdapter.collect(tid, address(this));
            fees0 += c0; fees1 += c1;
        }
        // leg 3: one earnings split for the whole position (performance fee, referral, remainder to owner)
        (total0, total1) = _splitEarnings(positionId, pos, pc, via, rewards, fees0, fees1);
        // leg 4 per range: the principal comes here (each amount is what that one collect
        // delivered, see _collectHere), then leg 5 pays it out
        uint256[] memory tokenIds = new uint256[](n);
        address[] memory managers = new address[](n);
        uint256 p0; uint256 p1;
        for (uint256 i = 0; i < n; i++) {
            uint256 tid = pos.ranges[i].tokenId;
            tokenIds[i] = tid; managers[i] = pos.ranges[i].manager;
            (,,,,, uint128 liq) = pc.positionAdapter.getPosition(tid);
            if (liq > 0) {
                pc.positionAdapter.decreaseLiquidity(tid, liq, 0, 0, block.timestamp + 1 hours);
                (uint256 a0, uint256 a1) = _collectHere(pc, tid);
                p0 += a0; p1 += a1;
            }
        }
        // leg 5: the exit fee (none for an exempt owner, a paused vault or a removed pool), then
        // the owner — each token on its own and tolerant of a frozen leg, so one blocked token
        // never traps the other (what collectPrincipalToOwner's fallback did; the skipped
        // amount is logged under the POSITION id here)
        total0 += _payPrincipal(positionId, pc.active, pc.token0, p0);
        total1 += _payPrincipal(positionId, pc.active, pc.token1, p1);
        // storage before the NFT interactions (CEI)
        _remove(positionId, msg.sender, managers, tokenIds);
        for (uint256 i = 0; i < n; i++) {
            if (returnNFT) IERC721(managers[i]).safeTransferFrom(address(this), msg.sender, tokenIds[i]);
            else pc.positionAdapter.burn(tokenIds[i]);
        }
        emit PositionWithdrawn(positionId, msg.sender, total0, total1, tokenIds);
    }

    function _payPrincipal(uint256 positionId, bool poolActive, address token, uint256 amount) internal returns (uint256 net) {
        net = _exitFee(positionId, msg.sender, poolActive, token, amount);
        if (net > 0 && !_tryTransfer(token, msg.sender, net)) {
            emit SnuggleRebalanceLib.PrincipalRemainderSkipped(positionId, token, net);
            net = 0;
        }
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
        // the position the diamond is acting on first (a spot rebalance's compounding read
        // arrives from the StakingManager mid-call), the bare first-come index otherwise
        uint256 id = s.activePosition;
        if (id != 0 && !_holdsToken(id, tokenId)) id = 0;
        if (id == 0) id = s.tokenToPosition[tokenId];
        Position storage p = s.positions[id];
        int24 lo; int24 hi;
        for (uint256 i = 0; i < p.ranges.length; i++) {
            if (p.ranges[i].tokenId == tokenId) { lo = p.ranges[i].lower; hi = p.ranges[i].upper; break; }
        }
        return (tokenId, p.poolId, p.owner, p.rangeWidthBps, lo, hi, p.autoSnuggle, p.autoCompound, p.rebalanceDelay,
            p.outOfRangeSince, p.totalRebalances, p.lastRebalanceTime, p.depositTimestamp,
            p.cumulativeFees0, p.cumulativeFees1, p.cumulativeRewards, 0);
    }

    function _holdsToken(uint256 id, uint256 tokenId) internal view returns (bool) {
        RangeSlot[] storage r = s.positions[id].ranges;
        for (uint256 i = 0; i < r.length; i++) if (r[i].tokenId == tokenId) return true;
        return false;
    }
}
