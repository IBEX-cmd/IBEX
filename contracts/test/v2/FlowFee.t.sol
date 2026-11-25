// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./Group.t.sol";
import { FlowFeeInit } from "../../src/v2/FlowFeeInit.sol";
import { AppStorage } from "../../src/v2/AppStorage.sol";

/// A later cut's init is arbitrary code: this one writes rates far above the cap, with no check.
contract RawFeeInit {
    AppStorage internal s;
    function init(uint16 e, uint16 x) external { s.entryFeeBps = e; s.exitFeeBps = x; }
}

/// @notice The entry and exit fees (1% in / 1% out) on live state. Inherits GroupTest for its
///         fixture and price helpers (the stop's zap, the pushes); its own tests run again
///         under this contract with the rates at 0, which is the "nothing changed" check.
contract FlowFeeTest is GroupTest {
    bytes32 constant TRANSFER = keccak256("Transfer(address,address,uint256)");
    event FlowFeeForgone(uint256 indexed positionId, address indexed token, uint256 amount);

    function _feesOn(uint16 e, uint16 x) internal {
        IDiamondCut(d).diamondCut(new IDiamondCut.FacetCut[](0), address(new FlowFeeInit()), abi.encodeCall(FlowFeeInit.init, (e, x)));
    }
    function _bal(address t, address who) internal view returns (uint256) { return IERC20Like(t).balanceOf(who); }
    function _clean() internal view {
        assertEq(_bal(WETH, d), 0, "WETH left in the diamond"); assertEq(_bal(USDG, d), 0, "USDG left in the diamond");
    }
    /// `fee` is 1% of `fee + rest`, to the wei the two floor divisions allow.
    function _onePct(uint256 fee, uint256 rest, string memory what) internal pure {
        assertApproxEqAbs(fee, (fee + rest) / 100, 1, what);
    }
    /// In the recorded logs, the first `token` transfer to the treasury comes before the first to `who`.
    function _treasuryFirst(Vm.Log[] memory logs, address token, address who) internal view {
        uint256 it = type(uint256).max; uint256 iw = type(uint256).max;
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].emitter != token || logs[i].topics.length != 3 || logs[i].topics[0] != TRANSFER) continue;
            address to = address(uint160(uint256(logs[i].topics[2])));
            if (to == treasury && it == type(uint256).max) it = i;
            if (to == who && iw == type(uint256).max) iw = i;
        }
        assertTrue(it != type(uint256).max, "no treasury leg");
        assertTrue(iw != type(uint256).max, "no owner leg");
        assertTrue(it < iw, "the owner was paid before the fee leg");
    }

    // ---------- the init, the cap, the performance fee ----------

    function test_fee_init_setsRates_zeroesThePerformanceFee_inOneCall() public {
        assertEq(admin.entryFeeBps(), 0); assertEq(admin.exitFeeBps(), 0); assertEq(admin.performanceFeeBps(), 400);
        address init = address(new FlowFeeInit());
        vm.expectRevert(FlowFeeInit.FeeTooHigh.selector);
        IDiamondCut(d).diamondCut(new IDiamondCut.FacetCut[](0), init, abi.encodeCall(FlowFeeInit.init, (101, 100)));
        vm.expectRevert(FlowFeeInit.FeeTooHigh.selector);
        IDiamondCut(d).diamondCut(new IDiamondCut.FacetCut[](0), init, abi.encodeCall(FlowFeeInit.init, (100, 101)));
        assertEq(admin.performanceFeeBps(), 400, "a refused init moved the fee");
        _feesOn(100, 100);
        assertEq(admin.entryFeeBps(), 100); assertEq(admin.exitFeeBps(), 100);
        assertEq(admin.performanceFeeBps(), 0, "the performance fee is gone in the same call");
        vm.expectRevert(Base.ConfigOutOfBounds.selector);
        admin.setPerformanceFee(400);
    }

    function test_fee_cap_holdsAgainstAnInitThatWritesAnything() public {
        IDiamondCut(d).diamondCut(new IDiamondCut.FacetCut[](0), address(new RawFeeInit()), abi.encodeCall(RawFeeInit.init, (65535, 65535)));
        assertEq(admin.entryFeeBps(), 100, "the view shows what is charged"); assertEq(admin.exitFeeBps(), 100);
        uint256 w0 = _bal(WETH, alice); uint256 u0 = _bal(USDG, alice);
        uint256 id = _spot(0.1 ether, 300e6, 400);
        _onePct(_bal(WETH, treasury), w0 - _bal(WETH, alice) - _bal(WETH, treasury), "entry WETH above the cap");
        _onePct(_bal(USDG, treasury), u0 - _bal(USDG, alice) - _bal(USDG, treasury), "entry USDG above the cap");
        skip(61);
        uint256 tw = _bal(WETH, treasury); uint256 tu = _bal(USDG, treasury);
        w0 = _bal(WETH, alice); u0 = _bal(USDG, alice);
        vm.prank(alice);
        pf.withdraw(id, false);   // 65535 bps uncapped would underflow and trap the position
        _onePct(_bal(WETH, treasury) - tw, _bal(WETH, alice) - w0, "exit WETH above the cap");
        _onePct(_bal(USDG, treasury) - tu, _bal(USDG, alice) - u0, "exit USDG above the cap");
        _clean();
    }

    // ---------- entry ----------

    function test_fee_entry_spot_onePercentOfWhatWentIn_restRefunded() public {
        _feesOn(100, 100);
        uint256 w0 = _bal(WETH, alice); uint256 u0 = _bal(USDG, alice);
        _spot(0.1 ether, 300e6, 400);
        uint256 fw = _bal(WETH, treasury); uint256 fu = _bal(USDG, treasury);
        assertTrue(fw > 0 && fu > 0, "both tokens paid");
        // what left alice = what the pool took + the fee; the fee is 1% of that
        _onePct(fw, w0 - _bal(WETH, alice) - fw, "WETH");
        _onePct(fu, u0 - _bal(USDG, alice) - fu, "USDG");
        _clean();
    }

    function test_fee_entry_exemptPaysNothing_inOrOut() public {
        _feesOn(100, 100);
        admin.setFeeExempt(alice, true);
        uint256 id = _spot(0.1 ether, 300e6, 400);
        skip(61);
        vm.prank(alice);
        pf.withdraw(id, false);
        assertEq(_bal(WETH, treasury), 0); assertEq(_bal(USDG, treasury), 0);
        _clean();
    }

    /// The Checker's and the Auditor's case: an amount ending in ..99 whose whole offer the
    /// mint takes made the unclamped fee one wei more than what was held back.
    function test_fee_entry_amountsEndingIn99_neverRevert() public {
        _feesOn(100, 100);
        uint256[4] memory tails = [uint256(99), 98, 1, 0];
        for (uint256 i; i < 4; i++) {
            uint256 amt = 100e6 + tails[i];
            uint256 u0 = _bal(USDG, alice); uint256 t0 = _bal(USDG, treasury);
            StrategyFacet.ShapeParams memory buy = _params(Strategy.Limit, 0, amt, 5, 0, LibShapes.Side.Buy);
            vm.prank(alice);
            sf.depositShape(buy);                                         // a one-token order: the mint takes the whole offer
            uint256 fee = _bal(USDG, treasury) - t0;
            _onePct(fee, u0 - _bal(USDG, alice) - fee, "limit order");
            uint256 w0 = _bal(WETH, alice); uint256 tw = _bal(WETH, treasury);
            vm.prank(alice);
            pf.depositSingleSided(POOL_ID, WETH, 0.01 ether + tails[i], 200, 0, true, true, block.timestamp + 600, address(0));
            fee = _bal(WETH, treasury) - tw;
            _onePct(fee, w0 - _bal(WETH, alice) - fee, "single-sided");
            _clean();
        }
    }

    function test_fee_entry_addFunds_pays() public {
        _feesOn(100, 100);
        uint256 id = _spot(0.1 ether, 300e6, 400);
        uint256 w0 = _bal(WETH, alice); uint256 u0 = _bal(USDG, alice);
        uint256 tw = _bal(WETH, treasury); uint256 tu = _bal(USDG, treasury);
        vm.prank(alice);
        FundsFacet(d).increaseLiquidity(id, 0.05 ether, 150e6, block.timestamp + 600);
        uint256 fw = _bal(WETH, treasury) - tw; uint256 fu = _bal(USDG, treasury) - tu;
        assertTrue(fw > 0 && fu > 0, "the top-up paid in both tokens");
        _onePct(fw, w0 - _bal(WETH, alice) - fw, "WETH");
        _onePct(fu, u0 - _bal(USDG, alice) - fu, "USDG");
        _clean();
    }

    function test_fee_entry_strict_aFeeThatCannotBePaidRevertsTheDeposit() public {
        _feesOn(100, 100);
        uint256 w0 = _bal(WETH, alice); uint256 u0 = _bal(USDG, alice);
        vm.mockCallRevert(USDG, abi.encodeWithSelector(IERC20Like.transfer.selector, treasury), "frozen");
        vm.prank(alice);
        vm.expectRevert();
        pf.deposit(POOL_ID, 0.1 ether, 300e6, 400, 0, true, true, block.timestamp + 600, address(0));
        vm.clearMockedCalls();
        assertEq(_bal(WETH, alice), w0); assertEq(_bal(USDG, alice), u0);
        assertEq(pf.userPositionCount(alice), 0);
    }

    // ---------- exit: the owner's withdraw ----------

    function test_fee_exit_withdraw_onePercent_treasuryPaidFirst() public {
        _feesOn(100, 100);
        uint256 id = _spot(0.1 ether, 300e6, 400);
        skip(61);
        uint256 w0 = _bal(WETH, alice); uint256 u0 = _bal(USDG, alice);
        uint256 tw = _bal(WETH, treasury); uint256 tu = _bal(USDG, treasury);
        vm.recordLogs();
        vm.prank(alice);
        pf.withdraw(id, false);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        _onePct(_bal(WETH, treasury) - tw, _bal(WETH, alice) - w0, "WETH");
        _onePct(_bal(USDG, treasury) - tu, _bal(USDG, alice) - u0, "USDG");
        _treasuryFirst(logs, WETH, alice); _treasuryFirst(logs, USDG, alice);
        assertEq(pf.userPositionCount(alice), 0);
        _clean();
    }

    function test_fee_exit_waivedWhilePaused_andOnARemovedPool() public {
        _feesOn(100, 100);
        uint256 a = _spot(0.1 ether, 300e6, 400);
        uint256 b = _spot(0.1 ether, 300e6, 400);
        skip(61);
        uint256 tw = _bal(WETH, treasury); uint256 tu = _bal(USDG, treasury);
        admin.pause();
        vm.prank(alice);
        pf.withdraw(a, false);
        admin.unpause();
        admin.removePool(POOL_ID);
        vm.prank(alice);
        pf.withdraw(b, false);
        assertEq(_bal(WETH, treasury), tw, "an incident exit paid WETH"); assertEq(_bal(USDG, treasury), tu, "an incident exit paid USDG");
        _clean();
    }

    function test_fee_exit_treasuryCannotReceive_ownerGetsItAll_withdrawNeverBlocked() public {
        _feesOn(100, 100);
        uint256 id = _spot(0.1 ether, 300e6, 400);
        skip(61);
        uint256 u0 = _bal(USDG, alice); uint256 tu = _bal(USDG, treasury); uint256 tw = _bal(WETH, treasury);
        vm.mockCallRevert(USDG, abi.encodeWithSelector(IERC20Like.transfer.selector, treasury), "frozen");
        vm.expectEmit(true, true, false, false, d);
        emit FlowFeeForgone(id, USDG, 0);
        vm.prank(alice);
        pf.withdraw(id, false);
        vm.clearMockedCalls();
        assertEq(_bal(USDG, treasury), tu, "the frozen leg paid");
        assertTrue(_bal(WETH, treasury) > tw, "the other token's fee still paid");
        assertTrue(_bal(USDG, alice) > u0, "the owner got the USDG, fee included");
        _clean();
    }

    // ---------- exit: the keeper's closes ----------

    function test_fee_exit_limitClose_onExpiry_onePercent() public {
        _feesOn(100, 100);
        StrategyFacet.ShapeParams memory buy = _params(Strategy.Limit, 0, 500e6, 5, 0, LibShapes.Side.Buy);
        buy.expiry = uint64(block.timestamp + 100);
        vm.prank(alice);
        uint256 id = sf.depositShape(buy);
        skip(200);
        uint256 u0 = _bal(USDG, alice); uint256 tu = _bal(USDG, treasury);
        vm.recordLogs();
        vm.prank(keeper);
        kf.executeKeeperAction(id, 4);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 fee = _bal(USDG, treasury) - tu;
        assertTrue(fee > 4.8e6, "about 1% of the ~495 USDG the order held");
        _onePct(fee, _bal(USDG, alice) - u0, "USDG");
        _treasuryFirst(logs, USDG, alice);
        assertEq(pf.userPositionCount(alice), 0);
        _clean();
    }

    function test_fee_exit_panicSell_onePercentOfTheProceeds() public {
        IbexZap zap = _configureStop();
        _feesOn(100, 100);
        uint256 id = _spot(0.1 ether, 300e6, 400);
        int24 stopTick = pf.getPosition(id).ranges[0].lower - 300;
        vm.prank(alice);
        sf.setStop(id, stopTick, 300);
        _pushBelow(stopTick);
        skip(600);
        uint256 u0 = _bal(USDG, alice); uint256 w0 = _bal(WETH, alice);
        uint256 tu = _bal(USDG, treasury); uint256 tw = _bal(WETH, treasury);
        vm.recordLogs();
        vm.prank(keeper);
        kf.executeKeeperAction(id, 5);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(pf.positionOwner(id), address(0), "closed");
        assertEq(_bal(WETH, alice), w0, "every WETH was sold"); assertEq(_bal(WETH, treasury), tw, "no WETH came out, none to charge");
        uint256 fee = _bal(USDG, treasury) - tu;
        assertTrue(fee > 0, "the proceeds paid");
        _onePct(fee, _bal(USDG, alice) - u0, "USDG");
        _treasuryFirst(logs, USDG, alice);
        _clean();
        assertEq(_bal(WETH, address(zap)), 0); assertEq(_bal(USDG, address(zap)), 0);
    }

    // ---------- exit: a re-mint's leftover ----------

    function test_fee_exit_remintLeftover_pays_theReMintItselfIsFree() public {
        _feesOn(100, 100);
        uint256 id = _spot(0.1 ether, 300e6, 400);
        Position memory p = pf.getPosition(id);
        // the price falls inside the band: the range now holds more WETH than a band centred
        // on the new price can pair, so the re-mint hands the surplus back
        _nudgeBelow(p.ranges[0].lower + 60);
        skip(600);
        require(_tick() >= p.ranges[0].lower, "fixture: left the band");
        uint256 w0 = _bal(WETH, alice); uint256 u0 = _bal(USDG, alice);
        uint256 tw = _bal(WETH, treasury); uint256 tu = _bal(USDG, treasury);
        vm.prank(alice);
        kf.remint(id);
        uint256 backW = _bal(WETH, alice) - w0; uint256 backU = _bal(USDG, alice) - u0;
        assertTrue(backW + backU > 0, "fixture: no leftover came back");
        if (backW > 0) _onePct(_bal(WETH, treasury) - tw, backW, "WETH leftover");
        else assertEq(_bal(WETH, treasury), tw);
        if (backU > 0) _onePct(_bal(USDG, treasury) - tu, backU, "USDG leftover");
        else assertEq(_bal(USDG, treasury), tu);
        assertEq(pf.positionOwner(id), alice, "still open");
        _clean();
    }

    // ---------- the paths the Auditor's final read found untested ----------

    function test_fee_entry_shapes_curveAndBidAsk_pay() public {
        _feesOn(100, 100);
        for (uint256 k; k < 2; k++) {
            uint256 w0 = _bal(WETH, alice); uint256 u0 = _bal(USDG, alice);
            uint256 tw = _bal(WETH, treasury); uint256 tu = _bal(USDG, treasury);
            vm.prank(alice);
            if (k == 0) sf.depositShape(_params(Strategy.Curve, 0.1 ether, 300e6, 20, 3, LibShapes.Side.Buy));
            else sf.depositShape(_params(Strategy.BidAsk, 0.1 ether, 300e6, 5, 0, LibShapes.Side.Buy));
            uint256 fw = _bal(WETH, treasury) - tw; uint256 fu = _bal(USDG, treasury) - tu;
            assertTrue(fw > 0 && fu > 0, "a shape paid in both tokens");
            _onePct(fw, w0 - _bal(WETH, alice) - fw, "WETH");
            _onePct(fu, u0 - _bal(USDG, alice) - fu, "USDG");
            _clean();
        }
    }

    function test_fee_exit_limitClose_onFill_onePercentOfWhatTheSellProduced() public {
        _feesOn(100, 100);
        StrategyFacet.ShapeParams memory sell = _params(Strategy.Limit, 0.3 ether, 0, 5, 0, LibShapes.Side.Sell);
        sell.closeOnFill = true;
        vm.prank(alice);
        uint256 id = sf.depositShape(sell);
        _pushAbove(pf.getPosition(id).ranges[0].upper);
        skip(600);
        uint256 u0 = _bal(USDG, alice); uint256 w0 = _bal(WETH, alice);
        uint256 tu = _bal(USDG, treasury); uint256 tw = _bal(WETH, treasury);
        vm.recordLogs();
        vm.prank(keeper);
        kf.executeKeeperAction(id, 4);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(pf.positionOwner(id), address(0), "closed");
        assertEq(_bal(WETH, alice), w0, "fully filled: no WETH back"); assertEq(_bal(WETH, treasury), tw);
        uint256 fee = _bal(USDG, treasury) - tu;
        assertTrue(fee > 0, "the fill paid");
        _onePct(fee, _bal(USDG, alice) - u0, "USDG");
        _treasuryFirst(logs, USDG, alice);
        _clean();
    }

    function test_fee_exit_groupRebalanceDust_pays() public {
        _feesOn(100, 100);
        vm.prank(alice);
        uint256 id = sf.depositShape(_params(Strategy.Curve, 0.3 ether, 900e6, 20, 2, LibShapes.Side.Buy));
        Position memory p0 = pf.getPosition(id);
        // GroupTest's dust fixture: a sliver of USDG under 1% of the group is refunded, not tailed
        _nudgeBelow(p0.ranges[1].lower + 6);
        vm.warp(block.timestamp + 600);
        uint256 u0 = _bal(USDG, alice); uint256 tu = _bal(USDG, treasury);
        vm.startPrank(keeper);
        kf.executeKeeperAction(id, 1);
        kf.executeKeeperAction(id, 2);
        vm.stopPrank();
        uint256 back = _bal(USDG, alice) - u0;
        require(back > 0, "fixture: no dust came back");
        _onePct(_bal(USDG, treasury) - tu, back, "the dust's exit fee");
        assertEq(pf.positionOwner(id), alice, "still open");
        _clean();
    }

    /// Earnings stay free in a re-mint's leftover. The one moment a centred re-mint compounds:
    /// the range is out of the gauge (so it earns swap fees), auto-compound is on, and the
    /// TWAP sits outside the band while spot is inside — remint takes the centred path on
    /// spot, the compounding keys on the TWAP. What the new band cannot hold comes back to
    /// the wallet; the part of it the re-mint added from fees must not pay the exit fee.
    function test_fee_exit_remintLeftover_compoundedEarningsLeaveFree() public {
        _feesOn(100, 100);
        vm.prank(alice);
        uint256 id = pf.deposit(POOL_ID, 0.1 ether, 300e6, 400, 0, true, true, block.timestamp + 600, address(0), false);
        Position memory p = pf.getPosition(id);
        require(!rewAdp.isStaked(p.ranges[0].tokenId), "fixture: the range got staked");
        // sell WETH through the band down to just above its floor: the range earns WETH swap
        // fees on the way and ends up holding mostly WETH
        _nudgeBelow(p.ranges[0].lower + 40);
        int24 spot = _tick();
        require(spot >= p.ranges[0].lower, "fixture: the price left the band");
        skip(61);
        // the TWAP still below the band (30-60 ticks under spot: inside the divergence bound)
        vm.mockCall(address(posAdp), abi.encodeWithSelector(posAdp.getTWAPTick.selector), abi.encode(int24(p.ranges[0].lower - 20)));
        uint256 w0 = _bal(WETH, alice); uint256 tw = _bal(WETH, treasury);
        vm.recordLogs();
        vm.prank(alice);
        kf.remint(id);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        vm.clearMockedCalls();
        // what the re-mint compounded, from the StakingManager's own event
        uint256 compounded0;
        bytes32 topic = keccak256("FeesCompounded(uint256,address,uint256,uint256)");
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].emitter == address(sm) && logs[i].topics[0] == topic) (compounded0,) = abi.decode(logs[i].data, (uint256, uint256));
        }
        require(compounded0 > 1000, "fixture: no WETH fees were compounded");
        uint256 fee = _bal(WETH, treasury) - tw;
        uint256 leftover = _bal(WETH, alice) - w0 + fee;     // what the band could not hold, before the fee
        require(leftover > compounded0, "fixture: the leftover is all earnings");
        // 1% of the PRINCIPAL part only; charging the whole leftover would be compounded0/100 more
        assertApproxEqAbs(fee, (leftover - compounded0) / 100, 1, "the fee is not 1% of the principal part");
        assertTrue(fee + 5 < leftover / 100, "fixture: cannot tell the two bases apart");
        assertEq(pf.positionOwner(id), alice, "still open");
        _clean();
    }
}
