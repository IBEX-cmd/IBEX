// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "../PositionBase.sol";
import "../libraries/LibShapes.sol";
import "../libraries/LibStopPrice.sol";
import "../../libraries/SnuggleLogic.sol";
import "../../StakingManager.sol";

/// @notice Shaped positions for IBEX V2: curve, bid-ask and limit orders, built from
///         several ranges on the pool's own position manager (leg D, expert mode).
///         Every range is a real NFT, staked in the gauge on its own through the same
///         StakingManager path a spot deposit uses, registered in the same storage,
///         and withdrawn by PositionFacet.withdraw, which already walks every range.
///
///         Placement:
///         - curve: nested ranges centred on the 5-minute TWAP (both tokens), with the
///           deposit path's TWAP/spot divergence bound as the MEV limit;
///         - bid-ask and limit: single-sided ranges that must sit entirely on one side
///           of the price. They are placed against the CONSERVATIVE of TWAP and spot —
///           a sell/ask above the higher of the two, a buy/bid below the lower — so a
///           flank can never straddle the live price and mint two-sided by accident.
///         Rebalancing a shape and closing a filled limit order are the keeper facet's
///         group actions (next slice); until then shapes are held, and withdraw works.
contract StrategyFacet is PositionBase {
    using SafeERC20 for IERC20;

    int24 internal constant MAX_TWAP_SPOT_DIVERGENCE_TICKS = 1000;   // = SnuggleRebalanceLib's

    error TWAPSpotDivergence();
    error NotAShape();
    error WrongSideAmounts();
    error BadExpiry();
    error CloseOnFillOnlyForLimit();
    error ShapeTooWide();
    error StopShapeUnsupported();   // a stop goes on a limit order or a spot band, not a curve or bid-ask
    error StopInsideOrder();     // a sell's stop must sit below the order, a buy's above it
    error StopSlippageOutOfRange();
    error StopNotConfigured();   // no zap, or no route for this pool's venue: a stop here could never fire
    error StopAlreadyPast();     // the price (TWAP or spot) is already past it: it would sell on the next cycle

    /// Widest slippage a stop may allow under the fair price: 10 % — it is also the most a
    /// keeper that chose its block badly (or dishonestly) could cost the order, so it stays
    /// small. The floor is 0.1 % (a pool fee alone is 0.05-1 %, so a tighter stop would never
    /// execute).
    uint16 internal constant MAX_STOP_SLIPPAGE_BPS = 1000;   // the web mirrors both bounds
    uint16 internal constant MIN_STOP_SLIPPAGE_BPS = 10;

    event StopSet(uint256 indexed positionId, int24 tick, uint16 slippageBps);

    struct ShapeParams {
        bytes32 poolId;
        Strategy strategy;        // Curve, BidAsk or Limit
        uint256 amount0Desired;
        uint256 amount1Desired;
        int24 widthSpacings;      // core width (curve) / flank width (bid-ask) / order width (limit), in tick spacings
        uint8 shells;             // curve only: 1..4 nested ranges
        LibShapes.Side side;      // limit only: Buy (below, token1 in) or Sell (above, token0 in)
        uint256 rebalanceDelay;
        bool autoSnuggle;         // curve / bid-ask: keeper may re-centre (group action); limit: ignored, never
        bool autoCompound;
        bool closeOnFill;         // limit only: keeper withdraws the converted token to the owner once crossed
        uint64 expiry;            // limit only: 0 = none; keeper withdraws to the owner after it
        uint256 deadline;
        address ref;
    }

    /// `used0` / `used1` are what the ranges actually took; the weights are targets, the
    /// mint at spot decides the real split and the rest went back to the owner.
    event ShapeCreated(uint256 indexed positionId, address indexed owner, bytes32 indexed poolId, Strategy strategy,
        int24 widthSpacings, uint8 shells, LibShapes.Side side, bool closeOnFill, uint64 expiry, uint256[] tokenIds,
        uint256 used0, uint256 used1);

    function depositShape(ShapeParams calldata p) external nonReentrant whenNotPaused returns (uint256 positionId) {
        return _depositShape(p, true);
    }

    /// @notice The same with the emissions choice: `stake` false keeps every range out of the
    ///         gauge, so the shape earns swap fees instead of UP (PositionFacet.deposit's flag).
    function depositShape(ShapeParams calldata p, bool stake) external nonReentrant whenNotPaused returns (uint256 positionId) {
        return _depositShape(p, stake);
    }

    /// @notice A limit order with its stop in the same signature (2026-10-03). `stopSlippageBps`
    ///         0 places the order without one.
    function depositShape(ShapeParams calldata p, bool stake, int24 stopTick, uint16 stopSlippageBps)
        external nonReentrant whenNotPaused returns (uint256 positionId)
    {
        positionId = _depositShape(p, stake);
        if (stopSlippageBps != 0) _setStop(positionId, stopTick, stopSlippageBps);
    }

    /// @notice Set, move or clear (slippageBps 0) the stop on your limit order or spot band. Past
    ///         the stop tick — on both the TWAP and spot; on a Uniswap V4 pool on all four of the
    ///         curated average, its last full second, the curated price now and the pool's own price
    ///         now (LibStopPrice) — the keeper closes the position and
    ///         sells what it holds of the token the stop guards to the pair's other token,
    ///         accepting at most `slippageBps` under the fair price; it keeps trying each cycle
    ///         while the pool cannot absorb the sale within that bound. The position itself is
    ///         untouched by this call. Which token the stop guards follows from its side: below
    ///         the band it guards token0 (the price of token0 falling), above it token1.
    function setStop(uint256 positionId, int24 stopTick, uint16 slippageBps) external nonReentrant {
        Position storage pos = s.positions[positionId];
        if (pos.owner != msg.sender) revert NotPositionOwner();
        if (slippageBps == 0) {
            delete s.stops[positionId];
            emit StopSet(positionId, 0, 0);
            return;
        }
        _setStop(positionId, stopTick, slippageBps);
    }

    /// A withdrawn order's stop entry can outlive it on facets built before the stop
    /// existed (PositionFacet.withdraw): the view masks it, ids are never reused.
    function getStop(uint256 positionId) external view returns (Stop memory st) {
        Position storage pos = s.positions[positionId];
        if (pos.owner == address(0)) return st;
        st = s.stops[positionId];
        // a limit order's stop guards the side the order holds, always (an entry written
        // before the side was stored reads false): the order is the record, not the bit
        if (st.slippageBps != 0 && pos.strategy == Strategy.Limit) st.sellToken0 = pos.sellSide;
    }
    function stopConfig() external view returns (address zap) { return s.zap; }
    function zapRoute(address positionAdapter) external view returns (ZapRoute memory) { return s.zapRoutes[positionAdapter]; }

    function _setStop(uint256 positionId, int24 stopTick, uint16 slippageBps) internal {
        Position storage pos = s.positions[positionId];
        if (pos.strategy != Strategy.Limit && pos.strategy != Strategy.Spot) revert StopShapeUnsupported();
        if (slippageBps < MIN_STOP_SLIPPAGE_BPS || slippageBps > MAX_STOP_SLIPPAGE_BPS) revert StopSlippageOutOfRange();
        RangeSlot storage rs = pos.ranges[0];
        // Changing only the allowance on the stop already set keeps everything else about it —
        // its side above all (a band re-cut by the owner meanwhile may sit on the other side of
        // the tick now, and the price is likely past it): that edit is the owner's remedy when a
        // fired stop cannot meet its bound, and it must not be refused or flip the sale's direction
        Stop memory was = s.stops[positionId];
        bool sameTick = was.slippageBps != 0 && was.tick == stopTick;
        // a limit order's stop guards the side the order holds, always; a band's guards the side
        // the stop sits on: below the band token0 (the price of token0 fell through it), above it
        // token1 — fixed when set, so a re-cut cannot move it
        bool sellToken0 = pos.strategy == Strategy.Limit ? pos.sellSide : sameTick ? was.sellToken0 : stopTick < rs.lower;
        if (!sameTick) {
            // strictly outside the band, on the far side from a limit order's fill
            bool inside = pos.strategy == Strategy.Limit
                ? (pos.sellSide ? stopTick >= rs.lower : stopTick <= rs.upper)
                : (stopTick >= rs.lower && stopTick <= rs.upper);
            if (inside) revert StopInsideOrder();
        }
        // refuse a stop that could never fire: the keeper's stopPosition needs both the zap and a route
        PoolConfig memory pc = s.approvedPools[pos.poolId];
        ZapRoute memory zr = s.zapRoutes[address(pc.positionAdapter)];
        if (s.zap == address(0) || zr.router == address(0)) revert StopNotConfigured();
        // and a NEW or MOVED stop that any of the prices it is judged by is already past: it would
        // sell at market next cycle
        if (!sameTick) {
            (int24 low, int24 high) = LibStopPrice.ends(zr.kind, pc.positionAdapter, pc.pool, pc.token0, pc.token1, s.twapInterval);
            if (sellToken0 ? low <= stopTick : high >= stopTick) revert StopAlreadyPast();
        }
        s.stops[positionId] = Stop(stopTick, slippageBps, sellToken0);
        emit StopSet(positionId, stopTick, slippageBps);
    }

    function _depositShape(ShapeParams calldata p, bool stake) internal returns (uint256 positionId) {
        if (block.timestamp > p.deadline) revert DeadlineExpired();
        if (s.stakingManager == address(0)) revert StakingManagerNotSet();
        PoolConfig memory pc = s.approvedPools[p.poolId];
        if (!pc.active) revert PoolNotApproved();
        if (p.strategy == Strategy.Spot) revert NotAShape();
        _checkAmounts(p);
        if (p.strategy != Strategy.Limit && (p.closeOnFill || p.expiry != 0)) revert CloseOnFillOnlyForLimit();
        if (p.expiry != 0 && p.expiry <= block.timestamp) revert BadExpiry();

        // the core width goes through the same validation as a spot band; a curve's widest
        // shell (core × 2^(shells−1)) must also fit under the vault's width cap
        uint24 coreBps = _widthBps(p.widthSpacings, pc.tickSpacing);
        SnuggleLogic.validateParameters(coreBps, p.rebalanceDelay, SnuggleLogic.ValidationBounds(s.minRangeWidthBps, s.maxRangeWidthBps));
        if (p.strategy == Strategy.Curve && p.shells > 1) {
            if (p.shells > LibShapes.MAX_CURVE_RANGES) revert LibShapes.BadRangeCount();
            if (uint256(coreBps) << (p.shells - 1) > s.maxRangeWidthBps) revert ShapeTooWide();
        }
        _setReferrer(msg.sender, p.ref);

        LibShapes.Range[] memory ranges = _ranges(p, pc);
        uint256 actual0 = _transferIn(pc.token0, p.amount0Desired);
        uint256 actual1 = _transferIn(pc.token1, p.amount1Desired);

        positionId = _create(p.poolId, p.strategy, coreBps, p.rebalanceDelay,
            p.strategy == Strategy.Limit ? false : p.autoSnuggle, p.autoCompound);
        Position storage pos = s.positions[positionId];
        pos.closeOnFill = p.closeOnFill;
        pos.expiry = p.expiry;
        pos.sellSide = p.strategy == Strategy.Limit && p.side == LibShapes.Side.Sell;
        if (!stake) pos.noStake = true;    // before the mints: _stakeFor reads it per range

        // the entry fee: the rate's share of each token is held back from the mints, the fee is
        // taken on what the ranges actually took, and everything else goes straight back
        uint256 bps = _entryBps(msg.sender);
        (uint256 used0, uint256 used1, uint256[] memory tokenIds) = _mintAll(positionId, p, pc, ranges,
            actual0 - _entryReserve(actual0, bps), actual1 - _entryReserve(actual1, bps));
        actual0 -= used0; actual1 -= used1;
        actual0 -= _entryFee(positionId, msg.sender, pc.token0, used0, actual0, bps);
        actual1 -= _entryFee(positionId, msg.sender, pc.token1, used1, actual1, bps);
        if (actual0 > 0) IERC20(pc.token0).safeTransfer(msg.sender, actual0);
        if (actual1 > 0) IERC20(pc.token1).safeTransfer(msg.sender, actual1);

        emit ShapeCreated(positionId, msg.sender, p.poolId, p.strategy, p.widthSpacings, p.shells, p.side,
            p.closeOnFill, p.expiry, tokenIds, used0, used1);
    }

    // ---------- internals ----------

    function _checkAmounts(ShapeParams calldata p) internal pure {
        if (p.strategy == Strategy.Limit) {
            // a sell is token0 in, a buy token1 in; the other side must be zero, or it
            // would be pulled in and handed straight back
            bool ok = p.side == LibShapes.Side.Sell
                ? (p.amount0Desired > 0 && p.amount1Desired == 0)
                : (p.amount1Desired > 0 && p.amount0Desired == 0);
            if (!ok) revert WrongSideAmounts();
        } else {
            // curve and bid-ask hold both sides: each flank / shell needs its token
            if (p.amount0Desired == 0 || p.amount1Desired == 0) revert WrongSideAmounts();
        }
    }

    function _widthBps(int24 widthSpacings, int24 spacing) internal pure returns (uint24) {
        if (widthSpacings < 1) revert LibShapes.BadWidth();
        uint256 w = uint256(int256(widthSpacings)) * uint256(int256(spacing));
        if (w > type(uint24).max) revert ShapeTooWide();
        return uint24(w);
    }

    /// The ranges of the shape at today's price, on the placement rules above.
    function _ranges(ShapeParams calldata p, PoolConfig memory pc) internal view returns (LibShapes.Range[] memory r) {
        int24 twap = pc.positionAdapter.getTWAPTick(pc.pool, s.twapInterval);
        int24 spot = pc.positionAdapter.getCurrentTick(pc.pool);
        {
            int24 div = twap > spot ? twap - spot : spot - twap;
            int24 maxDiv = pc.tickSpacing * 10;
            if (maxDiv > MAX_TWAP_SPOT_DIVERGENCE_TICKS) maxDiv = MAX_TWAP_SPOT_DIVERGENCE_TICKS;
            if (div > maxDiv) revert TWAPSpotDivergence();
        }
        int24 up = twap > spot ? twap : spot;
        int24 dn = twap < spot ? twap : spot;
        if (p.strategy == Strategy.Curve) {
            r = LibShapes.curve(twap, pc.tickSpacing, p.widthSpacings, p.shells);
            // the shells are centred on the TWAP but the pool mints at SPOT: a core that
            // does not hold spot would mint every shell one-sided and hand the other token
            // straight back — a one-token stack labelled "curve" (review 2026-09-09; the
            // same gate remint applies)
            if (spot < r[0].lower || spot >= r[0].upper) revert TWAPSpotDivergence();
        } else if (p.strategy == Strategy.BidAsk) {
            // each flank against the conservative tick for its side, equal weight
            r = new LibShapes.Range[](2);
            r[0] = LibShapes.limit(dn, pc.tickSpacing, p.widthSpacings, LibShapes.Side.Buy)[0];
            r[1] = LibShapes.limit(up, pc.tickSpacing, p.widthSpacings, LibShapes.Side.Sell)[0];
            r[0].weightBps = LibShapes.BPS / 2;
            r[1].weightBps = LibShapes.BPS - LibShapes.BPS / 2;
        } else {
            r = LibShapes.limit(p.side == LibShapes.Side.Sell ? up : dn, pc.tickSpacing, p.widthSpacings, p.side);
        }
    }

    /// Mint every range with its share of the deposit, register it, stake it.
    function _mintAll(uint256 positionId, ShapeParams calldata p, PoolConfig memory pc, LibShapes.Range[] memory ranges,
        uint256 actual0, uint256 actual1) internal returns (uint256 used0, uint256 used1, uint256[] memory tokenIds)
    {
        uint256 n = ranges.length;
        tokenIds = new uint256[](n);
        address mgr = pc.positionAdapter.positionManager();
        uint256 rem0 = actual0; uint256 rem1 = actual1;
        for (uint256 i = 0; i < n; i++) {
            LibShapes.Range memory r = ranges[i];
            uint256 a0; uint256 a1;
            if (p.strategy == Strategy.Curve) {
                // the last shell takes what rounding left over, so nothing is stranded by the split
                a0 = i + 1 == n ? rem0 : actual0 * r.weightBps / LibShapes.BPS;
                a1 = i + 1 == n ? rem1 : actual1 * r.weightBps / LibShapes.BPS;
            } else if (p.strategy == Strategy.BidAsk) {
                if (i == 0) a1 = actual1; else a0 = actual0;   // bid holds token1, ask holds token0
            } else {
                if (p.side == LibShapes.Side.Sell) a0 = actual0; else a1 = actual1;
            }
            // amountMin 0 as on every deposit (INT-07): the ratio is only approximate for a
            // two-sided shell and irrelevant for a single-sided flank; the TWAP/spot bound
            // in _ranges is the MEV limit
            (uint256 tid, uint128 liq, uint256 u0, uint256 u1) = pc.positionAdapter.mint(
                pc.token0, pc.token1, pc.fee, r.lower, r.upper, a0, a1, 0, 0, address(this), p.deadline);
            if (liq == 0) revert ZeroLiquidityMinted();
            rem0 -= u0; rem1 -= u1; used0 += u0; used1 += u1;
            _addRange(positionId, mgr, tid, r.lower, r.upper, r.weightBps);
            tokenIds[i] = tid;
            // a failed stake never fails the deposit (the manager's try/catch, as in V1)
            _stakeFor(positionId, pc, mgr, tid);
            if (i == 0) emit PositionCreated(positionId, msg.sender, p.poolId, p.strategy, tid, r.lower, r.upper, liq,
                p.strategy == Strategy.Limit ? false : p.autoSnuggle);
        }
    }
}
