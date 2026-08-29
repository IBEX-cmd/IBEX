// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import "../src/IbexZap.sol";

interface IERC20Z {
    function balanceOf(address) external view returns (uint256);
    function transfer(address, uint256) external returns (bool);
    function transferFrom(address, address, uint256) external returns (bool);
    function approve(address, uint256) external returns (bool);
    function allowance(address, address) external view returns (uint256);
}

/// @notice A router that pockets everything it is allowed to take and delivers
///         nothing. Stands in for a venue that is later compromised or
///         upgraded — the case the zap's own spend/output bounds exist for.
contract ThiefRouter {
    address public immutable loot;
    constructor(address _loot) { loot = _loot; }
    function exactInputSingle(ISlipRouterZ.ExactInputSingleParams calldata p)
        external returns (uint256)
    {
        uint256 grab = IERC20Z(p.tokenIn).allowance(msg.sender, address(this));
        IERC20Z(p.tokenIn).transferFrom(msg.sender, loot, grab);
        return 0;
    }
}

/// @notice A router that delivers far less than asked, to prove the output
///         floor is enforced by the zap and not merely by the venue.
contract StingyRouter {
    function exactInputSingle(ISlipRouterZ.ExactInputSingleParams calldata p)
        external returns (uint256)
    {
        IERC20Z(p.tokenIn).transferFrom(msg.sender, address(this), p.amountIn);
        IERC20Z(p.tokenOut).transfer(p.recipient, 1);   // one wei, whatever was asked
        return 1;
    }
}

/// @notice Fork suite for the zap. Every test asserts on real balance deltas
///         against live pools, and the happy path is pinned to an independent
///         reference swap — so a contract that skimmed a slice of every user's
///         output would fail here rather than passing on `> 0`.
contract IbexZapTest is Test {
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address constant WETH = 0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73;
    address constant SLIP_ROUTER = 0xC062b870E813fcA720f1e002c234369Ab3aB9415;
    address constant UNI_ROUTER = 0xCaf681a66D020601342297493863E78C959E5cb2;
    address constant UNI_POOL = 0x52e65B17fB6E5BA00Ed806f37Afcd2DaA50271Ca;

    IbexZap zap;
    uint8 KSLIP;
    uint8 KUNI;
    uint256 DL;
    address user = makeAddr("user");
    address rando = makeAddr("rando");

    function setUp() public {
        zap = new IbexZap();
        KSLIP = zap.KIND_SLIP();
        KUNI = zap.KIND_UNI();
        DL = block.timestamp + 600;
        zap.setRouter(SLIP_ROUTER, true);
        zap.setRouter(UNI_ROUTER, true);
        vm.prank(UNI_POOL);
        IERC20Z(USDG).transfer(user, 1_000e6);
        vm.prank(user);
        IERC20Z(USDG).approve(address(zap), type(uint256).max);
    }

    function _zap(uint256 amountIn, uint256 swapAmount, uint256 minOut)
        internal returns (uint256 keptIn, uint256 gotOut)
    {
        vm.prank(user);
        return zap.zap(USDG, WETH, amountIn, swapAmount, KSLIP,
                       SLIP_ROUTER, int24(10), minOut, DL);
    }

    /// What the same sell would fetch going straight to the router, measured on
    /// a throwaway fork state so it cannot move the price for the real test.
    function _referenceOut(uint256 sell) internal returns (uint256 out) {
        uint256 snap = vm.snapshotState();
        vm.startPrank(user);
        IERC20Z(USDG).approve(SLIP_ROUTER, sell);
        out = ISlipRouterZ(SLIP_ROUTER).exactInputSingle(
            ISlipRouterZ.ExactInputSingleParams({
                tokenIn: USDG, tokenOut: WETH, tickSpacing: int24(10),
                recipient: user, deadline: DL, amountIn: sell,
                amountOutMinimum: 0, sqrtPriceLimitX96: 0
            }));
        vm.stopPrank();
        vm.revertToState(snap);
    }

    // ---- the money path ----

    /// The strong form: the user must receive what the venue actually pays,
    /// not merely something. A contract skimming any material share fails here.
    function test_user_receives_the_full_swap_output() public {
        uint256 expected = _referenceOut(200e6);
        assertGt(expected, 0, "reference swap produced nothing - bad fixture");

        uint256 usdgBefore = IERC20Z(USDG).balanceOf(user);
        uint256 wethBefore = IERC20Z(WETH).balanceOf(user);
        (uint256 keptIn, uint256 gotOut) = _zap(400e6, 200e6, 0);

        uint256 wethGained = IERC20Z(WETH).balanceOf(user) - wethBefore;
        assertApproxEqRel(wethGained, expected, 0.005e18, "user shorted vs a direct swap");
        assertEq(usdgBefore - IERC20Z(USDG).balanceOf(user), 200e6,
                 "only the swapped portion should be consumed");
        // reported values must match what actually moved
        assertEq(keptIn, 200e6, "keptIn misreported");
        assertEq(gotOut, wethGained, "gotOut misreported");
    }

    function test_contract_holds_nothing_after_zap() public {
        _zap(400e6, 200e6, 0);
        assertEq(IERC20Z(USDG).balanceOf(address(zap)), 0, "USDG stuck in zap");
        assertEq(IERC20Z(WETH).balanceOf(address(zap)), 0, "WETH stuck in zap");
    }

    function test_no_allowance_survives_a_zap() public {
        _zap(400e6, 200e6, 0);
        assertEq(IERC20Z(USDG).allowance(address(zap), SLIP_ROUTER), 0,
                 "standing allowance left to a router");
    }

    function test_zero_swap_is_a_passthrough() public {
        uint256 before = IERC20Z(USDG).balanceOf(user);
        (uint256 keptIn, uint256 gotOut) = _zap(400e6, 0, 0);
        assertEq(IERC20Z(USDG).balanceOf(user), before, "no-op zap must cost nothing");
        assertEq(keptIn, 400e6, "keptIn should be the whole input");
        assertEq(gotOut, 0, "nothing was swapped");
    }

    function test_uni_venue_pays_out_and_keeps_nothing() public {
        uint256 wethBefore = IERC20Z(WETH).balanceOf(user);
        vm.prank(user);
        (, uint256 gotOut) = zap.zap(USDG, WETH, 400e6, 200e6, KUNI,
                                     UNI_ROUTER, int24(100), 0, DL);
        assertEq(IERC20Z(WETH).balanceOf(user) - wethBefore, gotOut,
                 "uni lane output did not reach the user");
        assertGt(gotOut, 0, "uni lane produced no output");
        assertEq(IERC20Z(WETH).balanceOf(address(zap)), 0, "WETH stuck in zap");
        assertEq(IERC20Z(USDG).balanceOf(address(zap)), 0, "USDG stuck in zap");
    }

    // ---- the zap's own bounds, proven against misbehaving venues ----

    /// A venue that drains its whole allowance must not be able to take more
    /// than the slice it was given — and here it is given the entire input.
    function test_thief_router_cannot_take_more_than_the_swap_slice() public {
        ThiefRouter thief = new ThiefRouter(rando);
        zap.setRouter(address(thief), true);
        uint256 before = IERC20Z(USDG).balanceOf(user);

        vm.prank(user);
        vm.expectRevert();   // nothing delivered: the output floor is breached
        zap.zap(USDG, WETH, 400e6, 200e6, KSLIP, address(thief), int24(10), 1, DL);

        assertEq(IERC20Z(USDG).balanceOf(user), before, "user lost funds to a bad venue");
        assertEq(IERC20Z(USDG).balanceOf(rando), 0, "thief kept loot");
    }

    /// With no output floor set, a thieving venue still may not reach past the
    /// slice: the rest of the deposit never leaves the user's wallet.
    function test_thief_router_is_bounded_even_with_no_floor() public {
        ThiefRouter thief = new ThiefRouter(rando);
        zap.setRouter(address(thief), true);
        uint256 before = IERC20Z(USDG).balanceOf(user);

        vm.prank(user);
        zap.zap(USDG, WETH, 400e6, 200e6, KSLIP, address(thief), int24(10), 0, DL);

        // it took the slice it was approved for, and not one unit more
        assertEq(before - IERC20Z(USDG).balanceOf(user), 200e6, "loss exceeded the swap slice");
        assertEq(IERC20Z(USDG).balanceOf(rando), 200e6);
    }

    function test_output_floor_is_enforced_by_the_zap_not_the_router() public {
        StingyRouter stingy = new StingyRouter();
        zap.setRouter(address(stingy), true);
        vm.prank(UNI_POOL);
        IERC20Z(USDG).transfer(address(this), 1);       // seed the stingy payout
        vm.prank(UNI_POOL);
        IERC20Z(WETH).transfer(address(stingy), 10);

        uint256 before = IERC20Z(USDG).balanceOf(user);
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(IbexZap.Undersold.selector, 1, 1 ether));
        zap.zap(USDG, WETH, 400e6, 200e6, KSLIP, address(stingy), int24(10), 1 ether, DL);
        assertEq(IERC20Z(USDG).balanceOf(user), before, "failed zap must not cost the user");
    }

    // ---- slippage, on BOTH lanes ----

    function test_slippage_floor_aborts_and_refunds_slip_lane() public {
        uint256 before = IERC20Z(USDG).balanceOf(user);
        vm.prank(user);
        vm.expectRevert();
        zap.zap(USDG, WETH, 400e6, 200e6, KSLIP, SLIP_ROUTER, int24(10), 100 ether, DL);
        assertEq(IERC20Z(USDG).balanceOf(user), before, "failed zap must not cost the user");
    }

    function test_slippage_floor_aborts_and_refunds_uni_lane() public {
        uint256 before = IERC20Z(USDG).balanceOf(user);
        vm.prank(user);
        vm.expectRevert();
        zap.zap(USDG, WETH, 400e6, 200e6, KUNI, UNI_ROUTER, int24(100), 100 ether, DL);
        assertEq(IERC20Z(USDG).balanceOf(user), before, "failed zap must not cost the user");
    }

    // ---- guards ----

    function test_reverts_on_unlisted_router() public {
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(IbexZap.RouterNotAllowed.selector, rando));
        zap.zap(USDG, WETH, 400e6, 200e6, KSLIP, rando, int24(10), 0, DL);
    }

    function test_reverts_when_swap_exceeds_input() public {
        vm.prank(user);
        vm.expectRevert(IbexZap.SwapTooLarge.selector);
        zap.zap(USDG, WETH, 100e6, 200e6, KSLIP, SLIP_ROUTER, int24(10), 0, DL);
    }

    function test_reverts_on_zero_input() public {
        vm.prank(user);
        vm.expectRevert(IbexZap.NothingIn.selector);
        zap.zap(USDG, WETH, 0, 0, KSLIP, SLIP_ROUTER, int24(10), 0, DL);
    }

    function test_reverts_on_unknown_kind() public {
        vm.prank(user);
        vm.expectRevert(IbexZap.BadKind.selector);
        zap.zap(USDG, WETH, 400e6, 200e6, 99, SLIP_ROUTER, int24(10), 0, DL);
    }

    function test_reverts_on_nonpositive_uni_fee() public {
        vm.prank(user);
        vm.expectRevert(IbexZap.BadKind.selector);
        zap.zap(USDG, WETH, 400e6, 200e6, KUNI, UNI_ROUTER, int24(0), 0, DL);
    }

    /// A zap left sitting in the mempool must not execute at a stale price.
    function test_reverts_past_deadline() public {
        uint256 before = IERC20Z(USDG).balanceOf(user);
        vm.warp(DL + 1);
        vm.prank(user);
        vm.expectRevert(IbexZap.Expired.selector);
        zap.zap(USDG, WETH, 400e6, 200e6, KSLIP, SLIP_ROUTER, int24(10), 0, DL);
        assertEq(IERC20Z(USDG).balanceOf(user), before);
    }

    // ---- ops surface ----

    function test_only_owner_sets_routers() public {
        vm.prank(rando);
        vm.expectRevert(IbexZap.NotOwner.selector);
        zap.setRouter(rando, true);
    }

    function test_only_owner_sweeps_dust() public {
        vm.prank(rando);
        vm.expectRevert(IbexZap.NotOwner.selector);
        zap.sweepDust(USDG, rando);
    }

    function test_sweep_recovers_stray_tokens() public {
        vm.prank(UNI_POOL);
        IERC20Z(USDG).transfer(address(zap), 5e6);
        zap.sweepDust(USDG, rando);
        assertEq(IERC20Z(USDG).balanceOf(rando), 5e6, "dust not recovered");
        assertEq(IERC20Z(USDG).balanceOf(address(zap)), 0);
    }

    function test_ownership_handover_is_two_step() public {
        zap.transferOwner(rando);
        assertEq(zap.owner(), address(this), "owner must not change on nomination");
        vm.prank(rando);
        zap.acceptOwner();
        assertEq(zap.owner(), rando, "handover did not complete");
    }

    /// Without this, anyone could accept an empty nomination and burn the
    /// ownership to address(0), bricking the router allowlist forever.
    function test_nobody_can_accept_an_empty_nomination() public {
        vm.prank(rando);
        vm.expectRevert(IbexZap.NotOwner.selector);
        zap.acceptOwner();
        assertEq(zap.owner(), address(this), "ownership escaped");
    }

    function test_non_nominee_cannot_accept() public {
        zap.transferOwner(rando);
        vm.prank(makeAddr("interloper"));
        vm.expectRevert(IbexZap.NotOwner.selector);
        zap.acceptOwner();
        assertEq(zap.owner(), address(this), "ownership escaped");
    }

    function test_only_owner_nominates() public {
        vm.prank(rando);
        vm.expectRevert(IbexZap.NotOwner.selector);
        zap.transferOwner(rando);
    }
}
