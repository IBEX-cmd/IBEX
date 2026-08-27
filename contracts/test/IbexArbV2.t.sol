// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import "../src/IbexArbV2.sol";

interface IERC20Min {
    function balanceOf(address) external view returns (uint256);
    function transfer(address, uint256) external returns (bool);
    function approve(address, uint256) external returns (bool);
}

interface IUniRouterSwap {
    struct ExactInputSingleParams {
        address tokenIn; address tokenOut; uint24 fee; address recipient;
        uint256 amountIn; uint256 amountOutMinimum; uint160 sqrtPriceLimitX96;
    }
    function exactInputSingle(ExactInputSingleParams calldata) external payable returns (uint256);
}

/// @notice Fork suite for the generalized route executor. Runs against live
///         mainnet pools: the up. WETH/USDG CL pool, the canonical Uni V3
///         WETH/USDG fee-100 pool, and the up. UP/USDG V2 pair.
contract IbexArbV2Test is Test {
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address constant WETH = 0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73;
    address constant UP = 0x57C0E45cB534413D1C20A4240955d6bB250BB4F1;
    address constant SLIP_ROUTER = 0xC062b870E813fcA720f1e002c234369Ab3aB9415;
    address constant UNI_ROUTER = 0xCaf681a66D020601342297493863E78C959E5cb2;
    address constant V2_PAIR = 0x87086329B677c94dF4dA5DFE9a8DA90C73c535bf;   // UP/USDG
    address constant UNI_POOL = 0x52e65B17fB6E5BA00Ed806f37Afcd2DaA50271Ca;  // WETH/USDG f100

    IbexArbV2 arb;
    address bot = makeAddr("bot");
    address rando = makeAddr("rando");

    function setUp() public {
        arb = new IbexArbV2(bot);
        arb.setVenue(SLIP_ROUTER, true);
        arb.setVenue(UNI_ROUTER, true);
        arb.setVenue(V2_PAIR, true);
        // float: pull USDG from the deep uni pool's reserves
        vm.prank(UNI_POOL);
        IERC20Min(USDG).transfer(address(arb), 500e6);
    }

    // up. CL -> uni CL loop on WETH/USDG (the calibrated cross-venue shape)
    function _crossVenueRoute() internal pure returns (IbexArbV2.Hop[] memory r) {
        r = new IbexArbV2.Hop[](2);
        r[0] = IbexArbV2.Hop(1, SLIP_ROUTER, USDG, WETH, int24(10));   // up. ts10
        r[1] = IbexArbV2.Hop(2, UNI_ROUTER, WETH, USDG, int24(100));   // uni fee-100
    }

    // v1's triangle expressed as a v2 route: USDG -v2-> UP -CL-> WETH -CL-> USDG
    function _triangleRoute() internal pure returns (IbexArbV2.Hop[] memory r) {
        r = new IbexArbV2.Hop[](3);
        r[0] = IbexArbV2.Hop(0, V2_PAIR, USDG, UP, int24(0));
        r[1] = IbexArbV2.Hop(1, SLIP_ROUTER, UP, WETH, int24(200));
        r[2] = IbexArbV2.Hop(1, SLIP_ROUTER, WETH, USDG, int24(10));
    }

    /// v1 invariant carried forward: no token other than the start token
    /// may ever be left in (or drained from) the contract by a route.
    function _assertNoResidue() internal view {
        assertEq(IERC20Min(WETH).balanceOf(address(arb)), 0, "WETH residue");
        assertEq(IERC20Min(UP).balanceOf(address(arb)), 0, "UP residue");
    }

    function test_bot_gate() public {
        vm.prank(rando);
        vm.expectRevert(IbexArbV2.NotBot.selector);
        arb.arb(_crossVenueRoute(), 100e6, 0);
    }

    function test_route_must_loop() public {
        IbexArbV2.Hop[] memory r = _crossVenueRoute();
        r[1].tokenOut = WETH; // no longer ends on start token
        vm.prank(bot);
        vm.expectRevert(IbexArbV2.BadRoute.selector);
        arb.arb(r, 100e6, 0);
    }

    function test_route_must_chain() public {
        IbexArbV2.Hop[] memory r = _triangleRoute();
        r[1].tokenIn = USDG; // breaks UP -> chain
        vm.prank(bot);
        vm.expectRevert(IbexArbV2.BadRoute.selector);
        arb.arb(r, 100e6, 0);
    }

    function test_unlisted_venue_reverts() public {
        arb.setVenue(UNI_ROUTER, false);
        vm.prank(bot);
        vm.expectRevert(abi.encodeWithSelector(
            IbexArbV2.TargetNotAllowed.selector, UNI_ROUTER));
        arb.arb(_crossVenueRoute(), 100e6, 0);
    }

    function test_uni_fee_must_be_positive() public {
        IbexArbV2.Hop[] memory r = _crossVenueRoute();
        r[1].spacingOrFee = -100;
        vm.prank(bot);
        vm.expectRevert(IbexArbV2.BadRoute.selector);
        arb.arb(r, 100e6, 0);
    }

    /// On live balanced pools a fee-paying loop cannot profit — the global
    /// invariant must revert the whole transaction and leave the float
    /// untouched (atomicity: no partial-leg state).
    function test_balanced_pools_revert_no_partial_state() public {
        uint256 before = IERC20Min(USDG).balanceOf(address(arb));
        vm.prank(bot);
        try arb.arb(_crossVenueRoute(), 100e6, 0) {
            // acceptable only if the live books really are dislocated right now
        } catch {}
        assertEq(IERC20Min(USDG).balanceOf(address(arb)), before, "float changed on revert path");
        _assertNoResidue();
    }

    /// Manufacture a real dislocation (whale-buy WETH on the uni pool so WETH
    /// is expensive there), then the cross-venue loop must clear a profit.
    function test_dislocated_pools_profit() public {
        vm.startPrank(UNI_POOL);
        IERC20Min(USDG).transfer(rando, 300_000e6);
        vm.stopPrank();
        vm.startPrank(rando);
        IERC20Min(USDG).approve(UNI_ROUTER, type(uint256).max);
        IUniRouterSwap(UNI_ROUTER).exactInputSingle(IUniRouterSwap.ExactInputSingleParams({
            tokenIn: USDG, tokenOut: WETH, fee: 100, recipient: rando,
            amountIn: 300_000e6, amountOutMinimum: 0, sqrtPriceLimitX96: 0
        }));
        vm.stopPrank();

        uint256 before = IERC20Min(USDG).balanceOf(address(arb));
        vm.prank(bot);
        uint256 back = arb.arb(_crossVenueRoute(), 100e6, 1);
        uint256 after_ = IERC20Min(USDG).balanceOf(address(arb));
        assertGt(after_, before, "no profit booked");
        assertGt(back, 100e6, "loop did not grow the input");
        _assertNoResidue();
    }

    /// The v1 triangle expressed as calldata — proves one deployment covers
    /// the old lane too. Either it reverts (books consistent) or it profits.
    function test_triangle_route_invariant() public {
        uint256 before = IERC20Min(USDG).balanceOf(address(arb));
        vm.prank(bot);
        try arb.arb(_triangleRoute(), 50e6, 0) {} catch {}
        assertGe(IERC20Min(USDG).balanceOf(address(arb)), before, "float shrank");
        _assertNoResidue();
    }

    /// No-loss invariant, fuzzed: whatever the amount, the float can never
    /// end lower than it started (minProfit 0 = end >= start or revert).
    function test_no_loss_invariant_fuzz(uint96 amountIn) public {
        amountIn = uint96(bound(amountIn, 1e6, 400e6));
        uint256 before = IERC20Min(USDG).balanceOf(address(arb));
        vm.prank(bot);
        try arb.arb(_crossVenueRoute(), amountIn, 0) {} catch {}
        assertGe(IERC20Min(USDG).balanceOf(address(arb)), before);
        _assertNoResidue();
    }

    function test_withdraw_owner_only() public {
        vm.prank(rando);
        vm.expectRevert(IbexArbV2.NotOwner.selector);
        arb.withdraw(USDG, rando, 1);
        arb.withdraw(USDG, address(this), 100e6); // owner path
        assertEq(IERC20Min(USDG).balanceOf(address(this)), 100e6);
    }

    /// setVenue(false) alone must not be mistaken for revocation — revoke()
    /// is the piece that actually zeroes the allowance.
    function test_revoke_zeroes_allowance() public {
        // put the contract in the post-trade state directly: a reverting arb
        // rolls its own _ensureAllowance back, so grant as the contract
        vm.prank(address(arb));
        IERC20(USDG).approve(SLIP_ROUTER, type(uint256).max);
        assertGt(IERC20(USDG).allowance(address(arb), SLIP_ROUTER), 0);
        arb.setVenue(SLIP_ROUTER, false);
        assertGt(IERC20(USDG).allowance(address(arb), SLIP_ROUTER), 0, "de-list alone should NOT revoke");
        arb.revoke(USDG, SLIP_ROUTER);
        assertEq(IERC20(USDG).allowance(address(arb), SLIP_ROUTER), 0);
        vm.prank(rando);
        vm.expectRevert(IbexArbV2.NotOwner.selector);
        arb.revoke(USDG, SLIP_ROUTER);
    }

    function test_venue_owner_only() public {
        vm.prank(rando);
        vm.expectRevert(IbexArbV2.NotOwner.selector);
        arb.setVenue(rando, true);
    }
}
