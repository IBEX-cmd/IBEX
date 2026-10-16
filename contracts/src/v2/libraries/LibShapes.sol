// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "../../libraries/TickMath.sol";

/// @notice Pure shape math for IBEX V2: turns (current tick, tick spacing, a width in
///         spacings) into the ranges and capital weights of a curve, a bid-ask, or a
///         limit order. No storage, no calls. Every bound is a multiple of the spacing
///         and inside the pool's usable extremes, so a mint never reverts on alignment.
///
///         Vocabulary follows a bin AMM's shapes, built here from concentrated-liquidity
///         ranges:
///         - CURVE: nested ranges centred on the price, widths w, 2w, 4w… spacings, with
///           falling weights. Overlap stacks liquidity at the centre; the outer shells
///           keep the position in range through wider moves. All ranges hold both tokens.
///         - BID-ASK: two flanks with the price's own tick-space left empty between
///           them: a bid range entirely below (token1 only) and an ask range entirely
///           above (token0 only), equal weight.
///         - LIMIT: one range entirely above the price (a sell: token0 only) or entirely
///           below it (a buy: token1 only). Filled when the price crosses it whole.
library LibShapes {
    struct Range { int24 lower; int24 upper; uint16 weightBps; }
    enum Side { Buy, Sell }

    uint16 internal constant BPS = 10_000;
    uint8 internal constant MAX_CURVE_RANGES = 4;

    error BadWidth();
    error BadRangeCount();
    error RangeAtBoundary();

    /// Curve: `k` nested ranges (1..4). Range i has width w * 2^i spacings; weights are
    /// fixed tables that sum to 10_000 (k=1: 100 · k=2: 60/40 · k=3: 50/30/20 · k=4: 40/30/20/10).
    function curve(int24 tick, int24 spacing, int24 widthSpacings, uint8 k) internal pure returns (Range[] memory r) {
        if (widthSpacings < 1) revert BadWidth();
        if (k < 1 || k > MAX_CURVE_RANGES) revert BadRangeCount();
        r = new Range[](k);
        uint16[4] memory w = _curveWeights(k);
        int24 width = widthSpacings;
        for (uint8 i = 0; i < k; i++) {
            (int24 lo, int24 hi) = centred(tick, spacing, width);
            r[i] = Range(lo, hi, w[i]);
            width *= 2;
        }
    }

    /// Bid-ask: [base − w·s, base] and [base + s, base + s + w·s], equal weight, where
    /// base is the tick-space holding the price. The price's own space stays empty.
    function bidAsk(int24 tick, int24 spacing, int24 widthSpacings) internal pure returns (Range[] memory r) {
        if (widthSpacings < 1) revert BadWidth();
        int24 base = TickMath.roundDownToSpacing(tick, spacing);
        r = new Range[](2);
        (int24 bl, int24 bu) = _clamp(base - widthSpacings * spacing, base, spacing);
        (int24 al, int24 au) = _clamp(base + spacing, base + spacing + widthSpacings * spacing, spacing);
        r[0] = Range(bl, bu, BPS / 2);
        r[1] = Range(al, au, BPS - BPS / 2);
    }

    /// Limit: a sell sits entirely above the price's space, a buy entirely below it.
    function limit(int24 tick, int24 spacing, int24 widthSpacings, Side side) internal pure returns (Range[] memory r) {
        if (widthSpacings < 1) revert BadWidth();
        int24 base = TickMath.roundDownToSpacing(tick, spacing);
        r = new Range[](1);
        (int24 lo, int24 hi) = side == Side.Sell
            ? _clamp(base + spacing, base + spacing + widthSpacings * spacing, spacing)
            : _clamp(base - widthSpacings * spacing, base, spacing);
        r[0] = Range(lo, hi, BPS);
    }

    /// Curve shells snuggled against ONE side of the price, for a group whose capital has
    /// converted to a single token after a move (the V1 snuggle geometry, per shell): Sell
    /// side = token0 held, price fell below the old core, shells [base+s, base+s+w_i] above;
    /// Buy side = token1 held, price rose above, shells [base−w_i, base] below. Widths and
    /// weights as curve(); every shell shares the edge nearest the price, so liquidity stacks
    /// where the price is and thins outward exactly as the centred curve does.
    function curveOneSided(int24 tick, int24 spacing, int24 widthSpacings, uint8 k, Side side) internal pure returns (Range[] memory r) {
        if (widthSpacings < 1) revert BadWidth();
        if (k < 1 || k > MAX_CURVE_RANGES) revert BadRangeCount();
        r = new Range[](k);
        uint16[4] memory w = _curveWeights(k);
        int24 base = TickMath.roundDownToSpacing(tick, spacing);
        int24 width = widthSpacings;
        for (uint8 i = 0; i < k; i++) {
            (int24 lo, int24 hi) = side == Side.Sell
                ? _clamp(base + spacing, base + spacing + width * spacing, spacing)
                : _clamp(base - width * spacing, base, spacing);
            r[i] = Range(lo, hi, w[i]);
            width *= 2;
        }
    }

    /// A range of `n` spacings holding the price, placed like V1's centred band: (n−1)/2
    /// spaces below the price's tick-space, the rest above. Guarantees lower <= tick < upper.
    function centred(int24 tick, int24 spacing, int24 n) internal pure returns (int24 lo, int24 hi) {
        int24 base = TickMath.roundDownToSpacing(tick, spacing);
        int24 below = (n - 1) / 2;
        (lo, hi) = _clamp(base - below * spacing, base - below * spacing + n * spacing, spacing);
    }

    /// True when a range is entirely on one side of the price (fully converted or
    /// entirely unfilled): the fill test for a limit order and a flank.
    function crossed(int24 tick, Range memory r, Side side) internal pure returns (bool) {
        // a sell fills when the price rises through its whole range; a buy when it falls through it
        return side == Side.Sell ? tick >= r.upper : tick < r.lower;
    }

    function _curveWeights(uint8 k) private pure returns (uint16[4] memory w) {
        if (k == 1) w = [uint16(10_000), 0, 0, 0];
        else if (k == 2) w = [uint16(6_000), 4_000, 0, 0];
        else if (k == 3) w = [uint16(5_000), 3_000, 2_000, 0];
        else w = [uint16(4_000), 3_000, 2_000, 1_000];
    }

    function _clamp(int24 lo, int24 hi, int24 spacing) private pure returns (int24, int24) {
        int24 minUsable = (TickMath.MIN_TICK / spacing) * spacing;
        int24 maxUsable = (TickMath.MAX_TICK / spacing) * spacing;
        if (lo < minUsable) lo = minUsable;
        if (hi > maxUsable) hi = maxUsable;
        if (lo >= hi) revert RangeAtBoundary();
        return (lo, hi);
    }
}
