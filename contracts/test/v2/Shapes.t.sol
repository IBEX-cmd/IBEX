// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import { LibShapes } from "../../src/v2/libraries/LibShapes.sol";
import { TickMath } from "../../src/libraries/TickMath.sol";

contract ShapesHarness {
    function curve(int24 t, int24 s, int24 w, uint8 k) external pure returns (LibShapes.Range[] memory) { return LibShapes.curve(t, s, w, k); }
    function bidAsk(int24 t, int24 s, int24 w) external pure returns (LibShapes.Range[] memory) { return LibShapes.bidAsk(t, s, w); }
    function limit(int24 t, int24 s, int24 w, LibShapes.Side side) external pure returns (LibShapes.Range[] memory) { return LibShapes.limit(t, s, w, side); }
    function crossed(int24 t, LibShapes.Range memory r, LibShapes.Side side) external pure returns (bool) { return LibShapes.crossed(t, r, side); }
}

/// @notice No fork: pure shape math. Alignment, containment, weights, sides, extremes,
///         negative ticks (floor division, not truncation).
contract ShapesTest is Test {
    ShapesHarness h;
    function setUp() public { h = new ShapesHarness(); }

    function _aligned(LibShapes.Range[] memory r, int24 s) internal pure {
        for (uint256 i = 0; i < r.length; i++) {
            require(r[i].lower % s == 0 && r[i].upper % s == 0, "unaligned");
            require(r[i].lower < r[i].upper, "inverted");
        }
    }
    function _sum(LibShapes.Range[] memory r) internal pure returns (uint256 t) { for (uint256 i = 0; i < r.length; i++) t += r[i].weightBps; }

    function test_curve_nestedAroundPrice_weightsSum() public view {
        int24[3] memory ticks = [int24(-93643), int24(80612), int24(-7)];
        int24[3] memory spacings = [int24(10), int24(200), int24(60)];
        for (uint256 c = 0; c < 3; c++) {
            for (uint8 k = 1; k <= 4; k++) {
                LibShapes.Range[] memory r = h.curve(ticks[c], spacings[c], 3, k);
                assertEq(r.length, k);
                _aligned(r, spacings[c]);
                assertEq(_sum(r), 10_000);
                for (uint256 i = 0; i < k; i++) {
                    assertTrue(r[i].lower <= ticks[c] && ticks[c] < r[i].upper, "price not inside every curve range");
                    if (i > 0) {
                        assertTrue(r[i].lower <= r[i - 1].lower && r[i].upper >= r[i - 1].upper, "shell does not contain the inner range");
                        assertEq(r[i].upper - r[i].lower, (r[i - 1].upper - r[i - 1].lower) * 2, "shell is not twice as wide");
                        assertTrue(r[i].weightBps <= r[i - 1].weightBps, "weights must fall outward");
                    }
                }
            }
        }
    }

    function test_bidAsk_flanksAroundEmptyCentre() public view {
        int24 t = -93643; int24 s = 10;
        LibShapes.Range[] memory r = h.bidAsk(t, s, 20);
        _aligned(r, s);
        assertEq(_sum(r), 10_000);
        int24 base = TickMath.roundDownToSpacing(t, s);
        assertEq(r[0].upper, base, "bid must end at the price's tick-space");
        assertEq(r[1].lower, base + s, "ask must start just above the price's tick-space");
        assertTrue(r[0].upper <= t, "bid entirely below the price");
        assertTrue(r[1].lower > t, "ask entirely above the price");
        assertEq(r[0].upper - r[0].lower, 20 * s); assertEq(r[1].upper - r[1].lower, 20 * s);
        // the fill tests: nothing crossed at the current price; a fall through the bid fills it; a rise through the ask fills it
        assertFalse(h.crossed(t, r[0], LibShapes.Side.Buy)); assertFalse(h.crossed(t, r[1], LibShapes.Side.Sell));
        assertTrue(h.crossed(r[0].lower - 1, r[0], LibShapes.Side.Buy));
        assertTrue(h.crossed(r[1].upper, r[1], LibShapes.Side.Sell));
        assertFalse(h.crossed(r[1].upper - 1, r[1], LibShapes.Side.Sell), "partially filled is not filled");
    }

    function test_limit_sidesAndFill() public view {
        int24 t = 80612; int24 s = 200;
        LibShapes.Range[] memory sell = h.limit(t, s, 5, LibShapes.Side.Sell);
        LibShapes.Range[] memory buy = h.limit(t, s, 5, LibShapes.Side.Buy);
        _aligned(sell, s); _aligned(buy, s);
        assertEq(sell[0].weightBps, 10_000); assertEq(buy[0].weightBps, 10_000);
        assertTrue(sell[0].lower > t, "sell must sit above the price");
        assertTrue(buy[0].upper <= t, "buy must sit at or below the price's tick-space");
        assertEq(sell[0].upper - sell[0].lower, 5 * s); assertEq(buy[0].upper - buy[0].lower, 5 * s);
        assertTrue(h.crossed(sell[0].upper + 1, sell[0], LibShapes.Side.Sell));
        assertTrue(h.crossed(buy[0].lower - 1, buy[0], LibShapes.Side.Buy));
        assertFalse(h.crossed(t, sell[0], LibShapes.Side.Sell)); assertFalse(h.crossed(t, buy[0], LibShapes.Side.Buy));
    }

    function test_negativeTicks_floorNotTruncate() public view {
        // -7 with spacing 10 must round DOWN to -10, not up to 0 (integer division truncates toward zero)
        LibShapes.Range[] memory r = h.curve(-7, 10, 1, 1);
        assertEq(r[0].lower, -10); assertEq(r[0].upper, 0);
        LibShapes.Range[] memory b = h.bidAsk(-7, 10, 2);
        assertEq(b[0].upper, -10); assertEq(b[1].lower, 0);
    }

    function test_extremes_clampAligned_orRevert() public {
        // near the top: the ask side clamps to the aligned maximum
        LibShapes.Range[] memory r = h.curve(TickMath.MAX_TICK - 5, 60, 4, 4);
        _aligned(r, 60);
        assertTrue(r[3].upper <= (TickMath.MAX_TICK / 60) * 60);
        // a sell limit at the very top has no room: refused, not a half-range
        vm.expectRevert(LibShapes.RangeAtBoundary.selector);
        h.limit(TickMath.MAX_TICK - 5, 60, 3, LibShapes.Side.Sell);
        vm.expectRevert(LibShapes.BadWidth.selector);
        h.bidAsk(0, 10, 0);
        vm.expectRevert(LibShapes.BadRangeCount.selector);
        h.curve(0, 10, 2, 5);
    }
}
