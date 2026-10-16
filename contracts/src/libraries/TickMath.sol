// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

/// @title TickMath
/// @notice Library for tick calculations in concentrated liquidity
/// @dev Extracted from SnuggleVault to reduce contract size
library TickMath {
    int24 public constant MIN_TICK = -887272;
    int24 public constant MAX_TICK = 887272;

    /// @dev INT-18 (Valves internal V31): full usable tick span (MAX_TICK - MIN_TICK = 1,774,544).
    ///      A rangeWidthBps wider than this is nonsensical (wider than the entire price range) and —
    ///      because rangeWidthBps is uint24 (max ~16.7M) while int24's positive max is ~8.39M — a value
    ///      above ~8.39M would sign-wrap NEGATIVE on the cast in _roundWidth and silently collapse to a
    ///      1-tick range. _roundWidth clamps to this span so the cast is always safe and positive.
    int24 internal constant MAX_WIDTH_TICKS = MAX_TICK - MIN_TICK;

    /// @dev L-10 (Valves): range bounds ended up inverted (tickLower >= tickUpper). Only
    ///      reachable when a range is placed hard against the MIN/MAX tick limits.
    error InvalidRangeAtBoundary();

    /// @dev Round tick down to nearest spacing
    function roundDownToSpacing(
        int24 tick,
        int24 tickSpacing
    ) internal pure returns (int24) {
        int24 compressed = tick / tickSpacing;
        if (tick < 0 && tick % tickSpacing != 0) compressed--;
        return compressed * tickSpacing;
    }

    /// @dev Round tick up to nearest spacing
    function roundUpToSpacing(
        int24 tick,
        int24 tickSpacing
    ) internal pure returns (int24) {
        int24 compressed = tick / tickSpacing;
        if (tick > 0 && tick % tickSpacing != 0) compressed++;
        return compressed * tickSpacing;
    }

    /// @dev Round tick to nearest spacing
    function roundToNearestSpacing(
        int24 tick,
        int24 tickSpacing
    ) internal pure returns (int24) {
        int24 compressed = tick / tickSpacing;
        int24 remainder = tick % tickSpacing;
        if (remainder > tickSpacing / 2) compressed++;
        if (remainder < -tickSpacing / 2) compressed--;
        return compressed * tickSpacing;
    }

    /// @dev Calculate a centered tick range that brackets the current price.
    /// @notice M-03 (Valves) fix. Anchors on the tick-space that CONTAINS the current price and
    ///         lays the full width across it, so the position is two-sided / in-range for ANY
    ///         width — including a single tick-space (k=1, e.g. a 0.01% stable range or a 2%/22%
    ///         range on a coarse-tickSpacing pool). Span equals roundedWidth exactly.
    ///         The old symmetric-halving math centered on the NEAREST boundary and halved with a
    ///         floor: a single-tick width collapsed to a one-sided out-of-range strip, and odd
    ///         widths came out one tick-space short. This version cannot do either.
    function calculateCenteredRange(
        int24 currentTick,
        int24 tickSpacing,
        uint24 rangeWidthBps
    ) internal pure returns (int24 tickLower, int24 tickUpper) {
        int24 roundedWidth = _roundWidth(rangeWidthBps, tickSpacing); // k * tickSpacing, k >= 1
        int24 base = roundDownToSpacing(currentTick, tickSpacing);    // tick-space holding the price
        // Put (k-1)/2 tick-spaces below the price's bracket, then lay the full width upward.
        // Guarantees tickLower <= currentTick < tickUpper (in range) for every k >= 1.
        int24 spacesBelow = ((roundedWidth / tickSpacing) - 1) / 2;
        tickLower = base - spacesBelow * tickSpacing;
        tickUpper = tickLower + roundedWidth;

        // V35-05: clamp to the tickSpacing-ALIGNED usable extremes, not raw MIN/MAX_TICK. Raw MIN/MAX_TICK
        // are not multiples of most tickSpacings, so a wide range clamped to them would pass the checks
        // here yet revert opaquely at pool.mint (unaligned ticks). (MIN_TICK/tickSpacing)*tickSpacing is
        // the smallest aligned tick >= MIN_TICK (truncation toward zero); likewise for the max.
        int24 minUsable = (MIN_TICK / tickSpacing) * tickSpacing;
        int24 maxUsable = (MAX_TICK / tickSpacing) * tickSpacing;
        if (tickLower < minUsable) tickLower = minUsable;
        if (tickUpper > maxUsable) tickUpper = maxUsable;
        // L-10 (Valves): guard against inverted bounds after clamping at the tick extremes.
        if (tickLower >= tickUpper) revert InvalidRangeAtBoundary();
    }

    /// @dev Calculate snuggle range based on which token we're holding
    /// @notice Minimum range width is 1 tick spacing (single-tick-space range)
    function calculateSnuggleRange(
        int24 currentTick,
        int24 tickSpacing,
        uint24 rangeWidthBps,
        uint256 amount0,
        uint256 amount1
    ) internal pure returns (int24 tickLower, int24 tickUpper) {
        return _buildDirectionalRange(
            currentTick, tickSpacing, _roundWidth(rangeWidthBps, tickSpacing), amount0 > amount1
        );
    }

    /// @dev Predict snuggle range without needing actual token amounts
    /// @notice Minimum range width is 1 tick spacing (single-tick-space range)
    function predictSnuggleRange(
        int24 currentTick,
        int24 tickSpacing,
        uint24 rangeWidthBps,
        int24 positionTickLower,
        int24 positionTickUpper // unused but kept for interface compatibility
    ) internal pure returns (int24 tickLower, int24 tickUpper) {
        // Below lower = token0 dominant; at/above upper or in range = token1
        return _buildDirectionalRange(
            currentTick,
            tickSpacing,
            _roundWidth(rangeWidthBps, tickSpacing),
            currentTick < positionTickLower
        );
    }

    /// @dev Check if a rebalance would actually change the position's tick range
    function wouldSnuggleChangeRange(
        int24 currentTick,
        int24 tickSpacing,
        uint24 rangeWidthBps,
        int24 positionTickLower,
        int24 positionTickUpper
    ) internal pure returns (bool) {
        (int24 newTickLower, int24 newTickUpper) = predictSnuggleRange(
            currentTick,
            tickSpacing,
            rangeWidthBps,
            positionTickLower,
            positionTickUpper
        );
        return (newTickLower != positionTickLower || newTickUpper != positionTickUpper);
    }

    /// @dev Shared width rounding: clamp to minimum 1 tick spacing
    function _roundWidth(uint24 rangeWidthBps, int24 tickSpacing) private pure returns (int24) {
        // INT-18: clamp to the full usable span BEFORE the int24 cast, so an oversized uint24 can't
        // sign-wrap negative and silently collapse to a 1-tick range. With maxRangeWidthBps bounded
        // upstream (setConfig, INT-11) this is unreachable in production, but the library is correct in
        // isolation regardless.
        int24 totalWidthTicks = rangeWidthBps > uint24(MAX_WIDTH_TICKS)
            ? MAX_WIDTH_TICKS
            : int24(uint24(rangeWidthBps));
        int24 roundedWidth = (totalWidthTicks / tickSpacing) * tickSpacing;
        if (roundedWidth < tickSpacing) roundedWidth = tickSpacing;
        return roundedWidth;
    }

    /// @dev Shared directional range builder for snuggle/predict
    function _buildDirectionalRange(
        int24 currentTick,
        int24 tickSpacing,
        int24 roundedWidth,
        bool isToken0
    ) private pure returns (int24 tickLower, int24 tickUpper) {
        if (isToken0) {
            // Token0 dominant - position should be ABOVE current tick
            tickLower = roundUpToSpacing(currentTick, tickSpacing);
            if (tickLower <= currentTick) {
                tickLower += tickSpacing;
            }
            tickUpper = tickLower + roundedWidth;
        } else {
            // Token1 dominant - position should be BELOW current tick
            tickUpper = roundDownToSpacing(currentTick, tickSpacing);
            if (tickUpper >= currentTick) {
                tickUpper -= tickSpacing;
            }
            tickLower = tickUpper - roundedWidth;
        }

        // V35-05: clamp to the tickSpacing-aligned usable extremes (raw MIN/MAX_TICK are unaligned and
        // would revert opaquely at pool.mint). See calculateCenteredRange for the derivation.
        int24 minUsable = (MIN_TICK / tickSpacing) * tickSpacing;
        int24 maxUsable = (MAX_TICK / tickSpacing) * tickSpacing;
        if (tickLower < minUsable) tickLower = minUsable;
        if (tickUpper > maxUsable) tickUpper = maxUsable;
        // L-10 (Valves): a width placed hard against the tick limit can clamp to inverted
        // bounds (e.g. tickLower rounded above MAX_TICK while tickUpper is clamped down). Reject
        // it here with a named error instead of letting pool.mint revert with an opaque 'TLU'.
        if (tickLower >= tickUpper) revert InvalidRangeAtBoundary();
    }
}
