// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import { AdminFacet } from "../../src/v2/facets/AdminFacet.sol";
import { PositionFacet } from "../../src/v2/facets/PositionFacet.sol";
import { PositionBase } from "../../src/v2/PositionBase.sol";
import { KeeperFacet } from "../../src/v2/facets/KeeperFacet.sol";
import { StrategyFacet } from "../../src/v2/facets/StrategyFacet.sol";
import { ShapeKeeperFacet } from "../../src/v2/facets/ShapeKeeperFacet.sol";
import { LibShapes } from "../../src/v2/libraries/LibShapes.sol";
import { Base } from "../../src/v2/Base.sol";
import { Position, Strategy } from "../../src/v2/AppStorage.sol";
import { StakingManager } from "../../src/StakingManager.sol";
import { FeeTransferHelper } from "../../src/FeeTransferHelper.sol";
import { AerodromePositionAdapter } from "../../src/adapters/AerodromePositionAdapter.sol";
import { AerodromeRewardAdapter } from "../../src/adapters/AerodromeRewardAdapter.sol";
import { V2Deploy } from "./V2Deploy.sol";

interface IERC20Like {
    function transfer(address, uint256) external returns (bool);
    function approve(address, uint256) external returns (bool);
    function balanceOf(address) external view returns (uint256);
}
interface ICLPoolLike { function slot0() external view returns (uint160, int24, uint16, uint16, uint16, bool); }
interface INFPMLike {
    function positions(uint256) external view returns (uint96, address, address, address, int24, int24, int24, uint128, uint256, uint256, uint128, uint128);
}

/// @notice Shapes on the fork: curve, bid-ask and limit orders minted through the strategy
///         facet, staked per range, withdrawn by the one withdraw, and refused by the spot
///         keeper paths.
contract StrategyTest is Test {
    address constant UP_NFPM = 0x07F44c47743A2f36414A82b9F558ECFCf0EEdCEf;
    address constant UP_CL_FACTORY = 0x1ac9dB4a2608ba45D6127B1737949b51Bb54B7F3;
    address constant UP_VOTER = 0x7F749fDD351C1Ceed82d76d7699CB631Eb8332a7;
    address constant UP_TOKEN = 0x57C0E45cB534413D1C20A4240955d6bB250BB4F1;
    address constant POOL = 0x16679e2ac1A798865eCf1c1639e67693ddB1C220;
    address constant WETH = 0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73;
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    bytes32 constant POOL_ID = keccak256("up:WETH/USDG");

    address treasury = makeAddr("treasury");
    address keeper = makeAddr("keeper");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    V2Deploy.Out o; address d;
    AdminFacet admin; PositionFacet pf; KeeperFacet kf; StrategyFacet sf;
    StakingManager sm; AerodromeRewardAdapter rewAdp; AerodromePositionAdapter posAdp;

    function setUp() public {
        address[] memory pms = new address[](1); pms[0] = UP_NFPM;
        o = V2Deploy.deploy(address(this), treasury, keeper, address(this), address(0), pms);
        d = address(o.diamond);
        V2Deploy.addPositionFacet(o.diamond);
        V2Deploy.addLifecycleFacets(o.diamond);
        V2Deploy.addStrategyFacet(o.diamond);
        admin = AdminFacet(d); pf = PositionFacet(d); kf = KeeperFacet(d); sf = StrategyFacet(d);
        sm = new StakingManager(d);
        posAdp = new AerodromePositionAdapter(UP_NFPM, UP_CL_FACTORY, d);
        rewAdp = new AerodromeRewardAdapter(UP_VOTER, UP_NFPM, UP_CL_FACTORY, UP_TOKEN, d, address(sm), treasury);
        FeeTransferHelper fth = new FeeTransferHelper(d, address(sm), POOL, UP_NFPM, int24(10));
        admin.setStakingManager(address(sm));
        sm.setFeeTransferHelper(address(fth));
        admin.addPoolDirect(POOL_ID, POOL, WETH, USDG, uint24(10), int24(10), address(posAdp), address(rewAdp), UP_NFPM);
        admin.addPoolDirect(keccak256("phantom:feeHelper:WETH/USDG"), POOL, WETH, USDG, uint24(10), int24(10), address(fth), address(0), UP_NFPM);
        _fund(alice, 1 ether, 3000e6);
        vm.startPrank(alice);
        IERC20Like(WETH).approve(d, type(uint256).max);
        IERC20Like(USDG).approve(d, type(uint256).max);
        vm.stopPrank();
    }

    function _fund(address who, uint256 w, uint256 u) internal {
        vm.startPrank(POOL);
        if (w > 0) IERC20Like(WETH).transfer(who, w);
        if (u > 0) IERC20Like(USDG).transfer(who, u);
        vm.stopPrank();
    }

    function _tick() internal view returns (int24 t) { (, t,,,,) = ICLPoolLike(POOL).slot0(); }

    function _params(Strategy st, uint256 a0, uint256 a1, int24 width, uint8 shells, LibShapes.Side side)
        internal view returns (StrategyFacet.ShapeParams memory p)
    {
        p = StrategyFacet.ShapeParams({
            poolId: POOL_ID, strategy: st, amount0Desired: a0, amount1Desired: a1, widthSpacings: width, shells: shells,
            side: side, rebalanceDelay: 900, autoSnuggle: true, autoCompound: true, closeOnFill: false, expiry: 0,
            deadline: block.timestamp + 600, ref: address(0)
        });
    }

    function _liq(uint256 tid) internal view returns (uint128 l) { (,,,,,,, l,,,,) = INFPMLike(UP_NFPM).positions(tid); }

    // ---- curve ----

    function test_curve_threeShells_nested_staked_withdrawable() public {
        uint256 w0 = IERC20Like(WETH).balanceOf(alice); uint256 u0 = IERC20Like(USDG).balanceOf(alice);
        vm.prank(alice);
        uint256 id = sf.depositShape(_params(Strategy.Curve, 0.3 ether, 900e6, 20, 3, LibShapes.Side.Buy));
        Position memory p = pf.getPosition(id);
        assertTrue(p.strategy == Strategy.Curve);
        assertEq(p.ranges.length, 3, "three shells");
        assertEq(p.rangeWidthBps, 200, "core width 20 spacings x 10");
        int24 t = _tick();
        uint16[3] memory w = [uint16(5000), 3000, 2000];
        for (uint256 i = 0; i < 3; i++) {
            assertTrue(p.ranges[i].lower <= t && t < p.ranges[i].upper, "every shell holds the price");
            assertEq(uint256(int256(p.ranges[i].upper - p.ranges[i].lower)), 200 << i, "widths double");
            assertEq(p.ranges[i].weightBps, w[i]);
            assertTrue(_liq(p.ranges[i].tokenId) > 0, "liquidity minted");
            assertTrue(rewAdp.isStaked(p.ranges[i].tokenId), "each range staked");
            assertEq(pf.positionOfNft(UP_NFPM, p.ranges[i].tokenId), id, "registered");
        }
        // shells nest: each wider one contains the previous
        assertTrue(p.ranges[1].lower <= p.ranges[0].lower && p.ranges[1].upper >= p.ranges[0].upper);
        assertTrue(p.ranges[2].lower <= p.ranges[1].lower && p.ranges[2].upper >= p.ranges[1].upper);
        // nothing stranded, the unused side refunded
        assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
        assertTrue(IERC20Like(WETH).balanceOf(alice) < w0 && IERC20Like(USDG).balanceOf(alice) < u0, "both sides used");
        // the compat view resolves a shell's NFT to its own ticks
        (,,,, int24 lo, int24 hi,,,,,,,,,,,) = pf.positions(p.ranges[2].tokenId);
        assertEq(lo, p.ranges[2].lower); assertEq(hi, p.ranges[2].upper);
        // the one withdraw walks every shell
        vm.warp(block.timestamp + 61);
        vm.prank(alice);
        pf.withdraw(id, false);
        assertEq(pf.userPositionCount(alice), 0);
        assertEq(pf.positionOfNft(UP_NFPM, p.ranges[0].tokenId), 0);
        assertTrue(IERC20Like(WETH).balanceOf(alice) > w0 * 99 / 100 && IERC20Like(USDG).balanceOf(alice) > u0 * 99 / 100, "principal back");
        assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
    }

    function test_curve_gates() public {
        // the widest shell must fit under the vault's width cap: core 2000 bps x 2^3 = 16000 fits, 4000 x 8 does not
        vm.prank(alice);
        vm.expectRevert(StrategyFacet.ShapeTooWide.selector);
        sf.depositShape(_params(Strategy.Curve, 0.3 ether, 900e6, 400, 4, LibShapes.Side.Buy));
        // both tokens are needed
        vm.prank(alice);
        vm.expectRevert(StrategyFacet.WrongSideAmounts.selector);
        sf.depositShape(_params(Strategy.Curve, 0.3 ether, 0, 20, 2, LibShapes.Side.Buy));
        // spot is not a shape
        vm.prank(alice);
        vm.expectRevert(StrategyFacet.NotAShape.selector);
        sf.depositShape(_params(Strategy.Spot, 0.3 ether, 900e6, 20, 1, LibShapes.Side.Buy));
        // close-on-fill and expiry belong to limit orders
        StrategyFacet.ShapeParams memory p = _params(Strategy.Curve, 0.3 ether, 900e6, 20, 2, LibShapes.Side.Buy);
        p.closeOnFill = true;
        vm.prank(alice);
        vm.expectRevert(StrategyFacet.CloseOnFillOnlyForLimit.selector);
        sf.depositShape(p);
        // a TWAP far from spot refuses the mint
        vm.mockCall(address(posAdp), abi.encodeWithSelector(posAdp.getTWAPTick.selector), abi.encode(int24(_tick() + 500)));
        vm.prank(alice);
        vm.expectRevert(StrategyFacet.TWAPSpotDivergence.selector);
        sf.depositShape(_params(Strategy.Curve, 0.3 ether, 900e6, 20, 2, LibShapes.Side.Buy));
        // a TWAP inside the divergence bound but whose core would not hold spot: refused too,
        // or every shell would mint one-sided (review 2026-09-09)
        vm.mockCall(address(posAdp), abi.encodeWithSelector(posAdp.getTWAPTick.selector), abi.encode(int24(_tick() + 80)));
        vm.prank(alice);
        vm.expectRevert(StrategyFacet.TWAPSpotDivergence.selector);
        sf.depositShape(_params(Strategy.Curve, 0.3 ether, 900e6, 5, 2, LibShapes.Side.Buy));
        vm.clearMockedCalls();
        // more shells than the library allows
        vm.prank(alice);
        vm.expectRevert(LibShapes.BadRangeCount.selector);
        sf.depositShape(_params(Strategy.Curve, 0.3 ether, 900e6, 5, 5, LibShapes.Side.Buy));
        // a dead deadline and an unlisted pool
        StrategyFacet.ShapeParams memory late = _params(Strategy.Curve, 0.3 ether, 900e6, 20, 2, LibShapes.Side.Buy);
        late.deadline = block.timestamp - 1;
        vm.prank(alice);
        vm.expectRevert(PositionBase.DeadlineExpired.selector);
        sf.depositShape(late);
        StrategyFacet.ShapeParams memory nopool = _params(Strategy.Curve, 0.3 ether, 900e6, 20, 2, LibShapes.Side.Buy);
        nopool.poolId = keccak256("no such pool");
        vm.prank(alice);
        vm.expectRevert(Base.PoolNotApproved.selector);
        sf.depositShape(nopool);
    }

    function test_curve_stakeFailure_leavesNftHeld_andWithdrawable() public {
        vm.mockCallRevert(address(rewAdp), abi.encodeWithSelector(rewAdp.stake.selector), "gauge refused");
        vm.prank(alice);
        uint256 id = sf.depositShape(_params(Strategy.Curve, 0.3 ether, 900e6, 20, 2, LibShapes.Side.Buy));
        vm.clearMockedCalls();
        Position memory p = pf.getPosition(id);
        for (uint256 i = 0; i < 2; i++) {
            assertFalse(rewAdp.isStaked(p.ranges[i].tokenId), "not staked");
            assertEq(pf.positionOfNft(UP_NFPM, p.ranges[i].tokenId), id, "still registered");
        }
        vm.warp(block.timestamp + 61);
        vm.prank(alice);
        pf.withdraw(id, false);
        assertEq(pf.userPositionCount(alice), 0);
        assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
    }

    function test_bidAsk_twapSpotStraddle_flanksNeverOverlap() public {
        // TWAP one tick above spot, across a spacing boundary when spot sits at one:
        // the bid is placed against the lower tick, the ask against the higher
        int24 spot = _tick();
        vm.mockCall(address(posAdp), abi.encodeWithSelector(posAdp.getTWAPTick.selector), abi.encode(int24(spot + 11)));
        vm.prank(alice);
        uint256 id = sf.depositShape(_params(Strategy.BidAsk, 0.3 ether, 900e6, 3, 0, LibShapes.Side.Buy));
        vm.clearMockedCalls();
        Position memory p = pf.getPosition(id);
        assertTrue(p.ranges[0].upper <= spot, "bid below spot");
        assertTrue(p.ranges[1].lower > spot + 11, "ask above the higher tick");
        assertTrue(p.ranges[1].lower >= p.ranges[0].upper + 10, "at least the price's space between them");
        // expiry is a limit-order field
        StrategyFacet.ShapeParams memory q = _params(Strategy.BidAsk, 0.3 ether, 900e6, 3, 0, LibShapes.Side.Buy);
        q.expiry = uint64(block.timestamp + 1 days);
        vm.prank(alice);
        vm.expectRevert(StrategyFacet.CloseOnFillOnlyForLimit.selector);
        sf.depositShape(q);
    }

    // ---- bid-ask ----

    function test_bidAsk_flanksOnEachSide_singleSided() public {
        vm.prank(alice);
        uint256 id = sf.depositShape(_params(Strategy.BidAsk, 0.3 ether, 900e6, 30, 0, LibShapes.Side.Buy));
        Position memory p = pf.getPosition(id);
        assertTrue(p.strategy == Strategy.BidAsk);
        assertEq(p.ranges.length, 2);
        int24 t = _tick();
        // bid entirely below the price, ask entirely above; the price's own space empty
        assertTrue(p.ranges[0].upper <= t, "bid below");
        assertTrue(p.ranges[1].lower > t, "ask above");
        assertEq(uint256(int256(p.ranges[0].upper - p.ranges[0].lower)), 300);
        assertEq(uint256(int256(p.ranges[1].upper - p.ranges[1].lower)), 300);
        assertTrue(_liq(p.ranges[0].tokenId) > 0 && _liq(p.ranges[1].tokenId) > 0);
        assertTrue(rewAdp.isStaked(p.ranges[0].tokenId) && rewAdp.isStaked(p.ranges[1].tokenId));
        // a single-sided flank takes its whole side: the wallet's USDG went to the bid, WETH to the ask
        assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
        // to within the mint's liquidity-floor rounding (a few wei on either side)
        assertApproxEqAbs(IERC20Like(USDG).balanceOf(alice), 3000e6 - 900e6, 10, "bid took the USDG");
        assertApproxEqAbs(IERC20Like(WETH).balanceOf(alice), 1 ether - 0.3 ether, 1e12, "ask took the WETH");
        vm.warp(block.timestamp + 61);
        vm.prank(alice);
        pf.withdraw(id, false);
        assertEq(pf.userPositionCount(alice), 0);
    }

    // ---- limit ----

    function test_limit_sell_above_buy_below_flags() public {
        StrategyFacet.ShapeParams memory sell = _params(Strategy.Limit, 0.3 ether, 0, 5, 0, LibShapes.Side.Sell);
        sell.closeOnFill = true; sell.expiry = uint64(block.timestamp + 1 days);
        vm.prank(alice);
        uint256 sid = sf.depositShape(sell);
        Position memory ps = pf.getPosition(sid);
        assertTrue(ps.strategy == Strategy.Limit);
        assertEq(ps.ranges.length, 1);
        assertTrue(ps.ranges[0].lower > _tick(), "sell sits above the price");
        assertEq(uint256(int256(ps.ranges[0].upper - ps.ranges[0].lower)), 50);
        assertTrue(ps.closeOnFill && ps.expiry == block.timestamp + 1 days, "flags stored");
        assertFalse(ps.autoSnuggle, "a limit order is never rebalanced");
        assertTrue(rewAdp.isStaked(ps.ranges[0].tokenId));
        // a sell took WETH only: the wallet's USDG is untouched
        assertEq(IERC20Like(USDG).balanceOf(alice), 3000e6, "no token1 pulled for a sell");
        // not yet crossed
        assertFalse(LibShapes.crossed(_tick(), LibShapes.Range(ps.ranges[0].lower, ps.ranges[0].upper, 10_000), LibShapes.Side.Sell));

        StrategyFacet.ShapeParams memory buy = _params(Strategy.Limit, 0, 500e6, 5, 0, LibShapes.Side.Buy);
        vm.prank(alice);
        uint256 bid = sf.depositShape(buy);
        Position memory pb = pf.getPosition(bid);
        assertTrue(pb.ranges[0].upper <= _tick(), "buy sits below the price");
        assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
    }

    function test_limit_gates() public {
        // a sell is token0 in only
        vm.prank(alice);
        vm.expectRevert(StrategyFacet.WrongSideAmounts.selector);
        sf.depositShape(_params(Strategy.Limit, 0.3 ether, 100e6, 5, 0, LibShapes.Side.Sell));
        vm.prank(alice);
        vm.expectRevert(StrategyFacet.WrongSideAmounts.selector);
        sf.depositShape(_params(Strategy.Limit, 0, 100e6, 5, 0, LibShapes.Side.Sell));
        // an expiry in the past
        StrategyFacet.ShapeParams memory p = _params(Strategy.Limit, 0.3 ether, 0, 5, 0, LibShapes.Side.Sell);
        p.expiry = uint64(block.timestamp);
        vm.prank(alice);
        vm.expectRevert(StrategyFacet.BadExpiry.selector);
        sf.depositShape(p);
        // paused / stranger's tokens
        admin.pause();
        vm.prank(alice);
        vm.expectRevert(Base.Paused.selector);
        sf.depositShape(_params(Strategy.Limit, 0.3 ether, 0, 5, 0, LibShapes.Side.Sell));
        admin.unpause();
    }

    // ---- the keeper paths on shapes: a limit order is never rebalanced, a bid-ask in range is held ----

    function test_keeperPaths_limitNeverRebalanced_bidAskInRangeHeld() public {
        StrategyFacet.ShapeParams memory sell = _params(Strategy.Limit, 0.3 ether, 0, 5, 0, LibShapes.Side.Sell);
        vm.prank(alice);
        uint256 lid = sf.depositShape(sell);
        uint256 t0 = block.timestamp;
        vm.warp(t0 + 61);
        vm.prank(keeper);
        vm.expectRevert(Base.NotAuthorized.selector);          // autoSnuggle is forced off on a limit order
        kf.executeKeeperAction(lid, 1);
        vm.prank(alice);
        vm.expectRevert(KeeperFacet.NotRebalanceable.selector);
        kf.manualSnuggle(lid);
        vm.prank(alice);
        vm.expectRevert(KeeperFacet.NotRebalanceable.selector);
        kf.remint(lid);
        vm.prank(keeper);
        vm.expectRevert(ShapeKeeperFacet.NotFilled.selector);        // not crossed, no expiry: nothing to close
        kf.executeKeeperAction(lid, 4);

        vm.prank(alice);
        uint256 id = sf.depositShape(_params(Strategy.BidAsk, 0.3 ether, 900e6, 30, 0, LibShapes.Side.Buy));
        vm.prank(keeper);
        vm.expectRevert(KeeperFacet.PositionInRange.selector);   // the price sits between the flanks
        kf.executeKeeperAction(id, 1);
        vm.prank(alice);
        vm.expectRevert(KeeperFacet.PositionInRange.selector);
        kf.manualSnuggle(id);
        vm.prank(keeper);
        vm.expectRevert(ShapeKeeperFacet.NotALimit.selector);
        kf.executeKeeperAction(id, 4);
        // a stranger cannot withdraw it; the owner can
        vm.prank(bob);
        vm.expectRevert(Base.NotPositionOwner.selector);
        pf.withdraw(id, false);
        // warp from the saved base: after an expectRevert'ed fork call the next
        // block.timestamp read can come back pre-warp (the same +61 twice = a no-op)
        vm.warp(t0 + 122);
        vm.prank(alice);
        pf.withdraw(id, false);
    }

}
