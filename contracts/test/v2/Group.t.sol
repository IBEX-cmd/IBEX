// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import { AdminFacet } from "../../src/v2/facets/AdminFacet.sol";
import { PositionFacet } from "../../src/v2/facets/PositionFacet.sol";
import { PositionBase } from "../../src/v2/PositionBase.sol";
import { KeeperFacet } from "../../src/v2/facets/KeeperFacet.sol";
import { ShapeKeeperFacet, IShapeKeeper } from "../../src/v2/facets/ShapeKeeperFacet.sol";
import { StrategyFacet } from "../../src/v2/facets/StrategyFacet.sol";
import { FundsFacet } from "../../src/v2/facets/FundsFacet.sol";
import { RewardsFacet } from "../../src/v2/facets/RewardsFacet.sol";
import { LibShapes } from "../../src/v2/libraries/LibShapes.sol";
import { Base } from "../../src/v2/Base.sol";
import { Position, Strategy, Stop, ZapRoute } from "../../src/v2/AppStorage.sol";
import { IbexZap } from "../../src/IbexZap.sol";
import { StopInit } from "../../src/v2/StopInit.sol";
import { IDiamondCut } from "../../src/v2/diamond/interfaces/IDiamondCut.sol";
import { LibSqrtPrice } from "../../src/v2/libraries/LibSqrtPrice.sol";
import { StakingManager } from "../../src/StakingManager.sol";
import { FeeTransferHelper } from "../../src/FeeTransferHelper.sol";
import { AerodromePositionAdapter } from "../../src/adapters/AerodromePositionAdapter.sol";
import { AerodromeRewardAdapter } from "../../src/adapters/AerodromeRewardAdapter.sol";
import { UniswapV3PositionAdapter } from "../../src/adapters/UniswapV3PositionAdapter.sol";
import { V2Deploy } from "./V2Deploy.sol";

interface IERC20Like { function balanceOf(address) external view returns (uint256); function transfer(address, uint256) external returns (bool); function approve(address, uint256) external returns (bool); }
interface IWETHLike { function deposit() external payable; }
interface ISwapRouterLike {
    struct ExactInputSingleParams { address tokenIn; address tokenOut; int24 tickSpacing; address recipient; uint256 deadline; uint256 amountIn; uint256 amountOutMinimum; uint160 sqrtPriceLimitX96; }
    function exactInputSingle(ExactInputSingleParams calldata) external payable returns (uint256);
}
interface ICLPoolLike { function slot0() external view returns (uint160, int24, uint16, uint16, uint16, bool); }
interface IUniPoolLike { function slot0() external view returns (uint160, int24, uint16, uint16, uint16, uint8, bool); }
interface ISwapRouter02Like {
    struct ExactInputSingleParams { address tokenIn; address tokenOut; uint24 fee; address recipient; uint256 amountIn; uint256 amountOutMinimum; uint160 sqrtPriceLimitX96; }
    function exactInputSingle(ExactInputSingleParams calldata) external payable returns (uint256);
}

/// @notice Slice 2 on live state: the keeper re-mints a curve and a bid-ask as a group
///         once their band is left, closes a limit order on fill or expiry to the owner,
///         and the owner's manual paths do the same; the shape facet answers only the
///         diamond itself.
contract GroupTest is Test {
    address constant UP_NFPM = 0x07F44c47743A2f36414A82b9F558ECFCf0EEdCEf;
    address constant UP_CL_FACTORY = 0x1ac9dB4a2608ba45D6127B1737949b51Bb54B7F3;
    address constant UP_VOTER = 0x7F749fDD351C1Ceed82d76d7699CB631Eb8332a7;
    address constant UP_TOKEN = 0x57C0E45cB534413D1C20A4240955d6bB250BB4F1;
    address constant POOL = 0x16679e2ac1A798865eCf1c1639e67693ddB1C220;
    address constant WETH = 0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73;
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address constant ROUTER = 0xC062b870E813fcA720f1e002c234369Ab3aB9415;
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
        vm.startPrank(POOL);
        IERC20Like(WETH).transfer(alice, 1 ether);
        IERC20Like(USDG).transfer(alice, 3000e6);
        vm.stopPrank();
        vm.startPrank(alice);
        IERC20Like(WETH).approve(d, type(uint256).max);
        IERC20Like(USDG).approve(d, type(uint256).max);
        vm.stopPrank();
    }

    function _tick() internal view returns (int24 t) { (, t,,,,) = ICLPoolLike(POOL).slot0(); }

    function _params(Strategy st, uint256 a0, uint256 a1, int24 width, uint8 shells, LibShapes.Side side)
        internal view returns (StrategyFacet.ShapeParams memory p)
    {
        p = StrategyFacet.ShapeParams({
            poolId: POOL_ID, strategy: st, amount0Desired: a0, amount1Desired: a1, widthSpacings: width, shells: shells,
            side: side, rebalanceDelay: 0, autoSnuggle: true, autoCompound: true, closeOnFill: false, expiry: 0,
            deadline: block.timestamp + 600, ref: address(0)
        });
    }

    function _pushBelow(int24 target) internal {
        vm.deal(bob, 40 ether);
        vm.startPrank(bob);
        IWETHLike(WETH).deposit{value: 39 ether}();
        IERC20Like(WETH).approve(ROUTER, type(uint256).max);
        for (uint256 i; i < 40; ++i) {
            if (_tick() < target - 25) break;
            ISwapRouterLike(ROUTER).exactInputSingle(ISwapRouterLike.ExactInputSingleParams(WETH, USDG, int24(10), bob, block.timestamp + 1800, 0.9 ether, 0, 0));
        }
        vm.stopPrank();
        require(_tick() < target, "push below failed");
    }

    function _pushAbove(int24 target) internal {
        vm.prank(POOL);
        IERC20Like(USDG).transfer(bob, 20_000e6);
        vm.startPrank(bob);
        IERC20Like(USDG).approve(ROUTER, type(uint256).max);
        for (uint256 i; i < 60; ++i) {
            if (_tick() > target + 25) break;
            ISwapRouterLike(ROUTER).exactInputSingle(ISwapRouterLike.ExactInputSingleParams(USDG, WETH, int24(10), bob, block.timestamp + 1800, 300e6, 0, 0));
        }
        vm.stopPrank();
        require(_tick() > target, "push above failed");
    }

    /// Small swaps, stop the moment the target is crossed (no overshoot margin).
    function _nudgeBelow(int24 target) internal {
        vm.deal(bob, 40 ether);
        vm.startPrank(bob);
        IWETHLike(WETH).deposit{value: 39 ether}();
        IERC20Like(WETH).approve(ROUTER, type(uint256).max);
        for (uint256 i; i < 200; ++i) {
            if (_tick() < target) break;
            ISwapRouterLike(ROUTER).exactInputSingle(ISwapRouterLike.ExactInputSingleParams(WETH, USDG, int24(10), bob, block.timestamp + 1800, 0.15 ether, 0, 0));
        }
        vm.stopPrank();
        require(_tick() < target, "nudge below failed");
    }

    function _nudgeAbove(int24 target) internal {
        // the pool's USDG is what a prior push-down left in it (selling WETH in takes USDG
        // out), and bob already holds the USDG those swaps paid him: top up modestly
        uint256 top = IERC20Like(USDG).balanceOf(POOL) / 4;
        if (top > 5_000e6) top = 5_000e6;
        vm.prank(POOL);
        IERC20Like(USDG).transfer(bob, top);
        vm.startPrank(bob);
        IERC20Like(USDG).approve(ROUTER, type(uint256).max);
        for (uint256 i; i < 300; ++i) {
            if (_tick() > target) break;
            ISwapRouterLike(ROUTER).exactInputSingle(ISwapRouterLike.ExactInputSingleParams(USDG, WETH, int24(10), bob, block.timestamp + 1800, 50e6, 0, 0));
        }
        vm.stopPrank();
        require(_tick() > target, "nudge above failed");
    }

    function _shells(Position memory p) internal pure returns (uint256 n) { for (uint256 i; i < p.ranges.length; i++) if (p.ranges[i].weightBps != 0) n++; }

    // ---- curve: keeper 1 -> 2 re-mints the shells against the price on the held side ----

    function test_curve_keeperRebalance_afterPriceLeftCore() public {
        vm.prank(alice);
        uint256 id = sf.depositShape(_params(Strategy.Curve, 0.3 ether, 900e6, 20, 2, LibShapes.Side.Buy));
        Position memory p0 = pf.getPosition(id);
        // below the OUTERMOST shell: the whole group converts to WETH, so the re-mint
        // snuggles every shell above the price (a partial exit keeps both tokens and
        // re-centres instead — the next test)
        _pushBelow(p0.ranges[1].lower);
        uint256 t0 = block.timestamp;
        vm.warp(t0 + 600);
        vm.startPrank(keeper);
        kf.executeKeeperAction(id, 1);
        kf.executeKeeperAction(id, 2);
        vm.stopPrank();
        Position memory p1 = pf.getPosition(id);
        int24 t = _tick();
        assertEq(p1.ranges.length, 2, "two shells again");
        assertEq(p1.totalRebalances, 1);
        assertEq(p1.outOfRangeSince, 0);
        for (uint256 i = 0; i < 2; i++) {
            // the price fell out below, the group holds WETH: shells snuggled ABOVE the price
            assertTrue(p1.ranges[i].lower > t, "shell above the price");
            assertTrue(p1.ranges[i].tokenId != p0.ranges[i].tokenId, "new NFT");
            assertTrue(rewAdp.isStaked(p1.ranges[i].tokenId), "staked");
            assertEq(pf.positionOfNft(UP_NFPM, p1.ranges[i].tokenId), id, "registered");
            assertEq(pf.positionOfNft(UP_NFPM, p0.ranges[i].tokenId), 0, "old unregistered");
        }
        assertEq(p1.ranges[0].lower, p1.ranges[1].lower, "shells share the edge nearest the price");
        assertEq(uint256(int256(p1.ranges[1].upper - p1.ranges[1].lower)), 2 * uint256(int256(p1.ranges[0].upper - p1.ranges[0].lower)), "widths double");
        assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
        // the snuggled group sits out of its band by construction: the next cycle must
        // NOT re-mint it in place (review: a paid loop otherwise) — keeper, owner, remint
        vm.warp(t0 + 1200);
        vm.prank(keeper);
        vm.expectRevert(PositionBase.RangeUnchanged.selector);
        kf.executeKeeperAction(id, 1);
        vm.prank(alice);
        vm.expectRevert(PositionBase.RangeUnchanged.selector);
        kf.manualSnuggle(id);
        vm.prank(alice);
        vm.expectRevert(PositionBase.RangeUnchanged.selector);
        kf.remint(id);
        // the price moves a spacing further away: the shells follow it down (warps from
        // the saved base: after an expectRevert'ed fork call the next block.timestamp
        // read can come back pre-warp)
        _pushBelow(t - 10);
        vm.warp(t0 + 1800);
        vm.startPrank(keeper);
        kf.executeKeeperAction(id, 1);
        kf.executeKeeperAction(id, 2);
        vm.stopPrank();
        Position memory p2 = pf.getPosition(id);
        assertEq(p2.totalRebalances, 2);
        assertTrue(p2.ranges[0].lower < p1.ranges[0].lower, "shells followed the price down");
        assertTrue(p2.ranges[0].lower > _tick(), "still above it");
        // withdraw still walks the new group
        vm.prank(alice);
        pf.withdraw(id, false);
        assertEq(pf.userPositionCount(alice), 0);
    }

    function test_curve_keeperRebalance_partialExit_recentres_surplusInTail() public {
        vm.prank(alice);
        uint256 id = sf.depositShape(_params(Strategy.Curve, 0.3 ether, 900e6, 20, 3, LibShapes.Side.Buy));
        Position memory p0 = pf.getPosition(id);
        uint256 w0 = IERC20Like(WETH).balanceOf(alice); uint256 u0 = IERC20Like(USDG).balanceOf(alice);
        // just below the core: the outer shells still hold a real share of USDG (>10 %
        // of the group), so the group is re-centred; the WETH the centred shells cannot
        // take (the price fell, WETH accumulated) rides in a tail above the price
        _nudgeBelow(p0.ranges[0].lower);
        vm.warp(block.timestamp + 600);
        vm.startPrank(keeper);
        kf.executeKeeperAction(id, 1);
        kf.executeKeeperAction(id, 2);
        vm.stopPrank();
        Position memory p1 = pf.getPosition(id);
        int24 t = _tick();
        assertEq(p1.totalRebalances, 1);
        assertEq(_shells(p1), 3, "three shells again");
        for (uint256 i = 0; i < 3; i++) assertTrue(p1.ranges[i].lower <= t && t < p1.ranges[i].upper, "re-centred on the price");
        assertEq(p1.ranges.length, 4, "one tail");
        assertEq(p1.ranges[3].weightBps, 0, "the tail carries no shape weight");
        assertTrue(p1.ranges[3].lower > t, "the WETH surplus sits above the price");
        assertTrue(rewAdp.isStaked(p1.ranges[3].tokenId), "tail staked");
        // nothing but dust (and the fees earned) came back to the owner
        // dust is < 1 % of the group's value per token; the rest of the headroom is fees earned
        assertTrue(IERC20Like(WETH).balanceOf(alice) - w0 < 0.3 ether * 15 / 1000, "no WETH principal refunded");
        assertTrue(IERC20Like(USDG).balanceOf(alice) - u0 < 900e6 * 15 / 1000, "no USDG principal refunded");
        assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
        // withdraw walks shells and tail alike
        vm.prank(alice);
        pf.withdraw(id, false);
        assertEq(pf.userPositionCount(alice), 0);
        assertTrue(IERC20Like(WETH).balanceOf(alice) > w0 + 0.2 ether, "the WETH came back on withdraw");
    }

    function test_curve_oneSided_spotBackInsideShells_refused_untilTwapAgrees() public {
        vm.prank(alice);
        uint256 id = sf.depositShape(_params(Strategy.Curve, 0.3 ether, 900e6, 20, 2, LibShapes.Side.Buy));
        Position memory p0 = pf.getPosition(id);
        _pushBelow(p0.ranges[1].lower);
        uint256 t0 = block.timestamp;
        vm.warp(t0 + 600);
        vm.startPrank(keeper);
        kf.executeKeeperAction(id, 1);
        kf.executeKeeperAction(id, 2);
        vm.stopPrank();
        Position memory p1 = pf.getPosition(id);
        // the price climbs back into the innermost shell while the TWAP still says "below":
        // the plan is no longer "unchanged" (a shell holds spot), so tracking may start,
        // but the re-mint itself must NOT run — it would push the shells above the price
        // that had just reached them (V1's spot-in-range skip, mirrored)
        _nudgeAbove(p1.ranges[0].lower);
        require(_tick() < p1.ranges[0].upper, "fixture: overshot the shell");
        vm.prank(keeper);
        kf.executeKeeperAction(id, 1);
        vm.prank(keeper);
        vm.expectRevert(Base.PositionInRange.selector);
        kf.executeKeeperAction(id, 2);
        vm.prank(alice);
        vm.expectRevert(Base.PositionInRange.selector);
        kf.manualSnuggle(id);
        assertEq(pf.getPosition(id).totalRebalances, 1, "nothing re-minted");
        // once the TWAP agrees the group is simply in range: tracking resets
        vm.warp(t0 + 1200);
        vm.prank(keeper);
        kf.executeKeeperAction(id, 3);
        assertEq(pf.getPosition(id).outOfRangeSince, 0);
    }

    function test_curve_oneSided_priceBouncedBack_trackingResets() public {
        vm.prank(alice);
        uint256 id = sf.depositShape(_params(Strategy.Curve, 0.3 ether, 900e6, 20, 2, LibShapes.Side.Buy));
        Position memory p0 = pf.getPosition(id);
        _pushBelow(p0.ranges[1].lower);
        uint256 t0 = block.timestamp;
        vm.warp(t0 + 600);
        vm.startPrank(keeper);
        kf.executeKeeperAction(id, 1);
        kf.executeKeeperAction(id, 2);
        vm.stopPrank();
        Position memory p1 = pf.getPosition(id);
        int24 base = p1.ranges[0].lower - 10;          // the shells sit one spacing above the price's space
        // the price drops a spacing (the plan moves: tracking starts) and comes straight back
        _pushBelow(base - 10);
        vm.warp(t0 + 1200);
        vm.prank(keeper);
        kf.executeKeeperAction(id, 1);
        assertTrue(pf.getPosition(id).outOfRangeSince != 0, "tracked");
        _nudgeAbove(base);
        require(_tick() < base + 10, "fixture: overshot the price's old space");
        vm.warp(t0 + 1800);
        // the re-mint would land where the shells already are: refused, and the stale
        // tracking may be dropped so the next real move does not skip the delay
        vm.prank(keeper);
        vm.expectRevert(PositionBase.RangeUnchanged.selector);
        kf.executeKeeperAction(id, 2);
        vm.prank(keeper);
        kf.executeKeeperAction(id, 3);
        assertEq(pf.getPosition(id).outOfRangeSince, 0, "tracking dropped");
        assertEq(pf.getPosition(id).totalRebalances, 1);
    }

    function test_curve_tailedGroup_secondRebalance_walksShellsAndTail() public {
        vm.prank(alice);
        uint256 id = sf.depositShape(_params(Strategy.Curve, 0.3 ether, 900e6, 20, 3, LibShapes.Side.Buy));
        Position memory p0 = pf.getPosition(id);
        _nudgeBelow(p0.ranges[0].lower);
        uint256 t0 = block.timestamp;
        vm.warp(t0 + 600);
        vm.startPrank(keeper);
        kf.executeKeeperAction(id, 1);
        kf.executeKeeperAction(id, 2);
        vm.stopPrank();
        Position memory p1 = pf.getPosition(id);
        assertEq(p1.ranges.length, 4, "fixture: centred shells plus a WETH tail");
        uint256 tailId = p1.ranges[3].tokenId;
        // the price leaves the new core downward: shells and tail are unwound together and
        // the group is cut again on everything it holds
        _pushBelow(p1.ranges[0].lower);
        vm.warp(t0 + 1200);
        vm.startPrank(keeper);
        kf.executeKeeperAction(id, 1);
        kf.executeKeeperAction(id, 2);
        vm.stopPrank();
        Position memory p2 = pf.getPosition(id);
        int24 t = _tick();
        assertEq(p2.totalRebalances, 2);
        assertEq(_shells(p2), 3, "three shells again");
        assertEq(pf.positionOfNft(UP_NFPM, tailId), 0, "the old tail is gone");
        bool centred = p2.ranges[0].lower <= t && t < p2.ranges[0].upper;
        for (uint256 i = 0; i < p2.ranges.length; i++) {
            if (p2.ranges[i].weightBps != 0) {
                if (centred) assertTrue(p2.ranges[i].lower <= t && t < p2.ranges[i].upper, "every shell holds the price");
                else assertTrue(p2.ranges[i].lower > t, "every shell above the price");
            } else {
                assertTrue(p2.ranges[i].lower > t || p2.ranges[i].upper <= t, "a tail never holds the price");
            }
            assertTrue(rewAdp.isStaked(p2.ranges[i].tokenId));
            assertEq(pf.positionOfNft(UP_NFPM, p2.ranges[i].tokenId), id);
        }
        assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
        vm.prank(alice);
        pf.withdraw(id, false);
        assertEq(pf.userPositionCount(alice), 0);
    }

    function test_remint_oneSidedGroup_spotInsideShell_refused() public {
        vm.prank(alice);
        uint256 id = sf.depositShape(_params(Strategy.Curve, 0.3 ether, 900e6, 20, 2, LibShapes.Side.Buy));
        Position memory p0 = pf.getPosition(id);
        _pushBelow(p0.ranges[1].lower);
        uint256 t0 = block.timestamp;
        vm.warp(t0 + 600);
        vm.startPrank(keeper);
        kf.executeKeeperAction(id, 1);
        kf.executeKeeperAction(id, 2);
        vm.stopPrank();
        Position memory p1 = pf.getPosition(id);
        _nudgeAbove(p1.ranges[0].lower);      // the price climbs into the innermost shell
        require(_tick() < p1.ranges[0].upper, "fixture: overshot the shell");
        // "apply now" would re-cut one-sided from the conservative tick and push the shells
        // off the price that had just reached them: refused (gate review)
        vm.prank(alice);
        vm.expectRevert(Base.PositionInRange.selector);
        kf.remint(id);
        assertEq(pf.getPosition(id).totalRebalances, 1);
    }

    function test_curve_minorityUnderOnePct_refunded_noTail() public {
        vm.prank(alice);
        uint256 id = sf.depositShape(_params(Strategy.Curve, 0.3 ether, 900e6, 20, 2, LibShapes.Side.Buy));
        Position memory p0 = pf.getPosition(id);
        uint256 u0 = IERC20Like(USDG).balanceOf(alice);
        // a few ticks above the outer shell's floor: the sliver of USDG left is under 1 % of
        // the group, and dust is refunded rather than parked in a tail
        _nudgeBelow(p0.ranges[1].lower + 6);
        uint256 t0 = block.timestamp;
        vm.warp(t0 + 600);
        vm.startPrank(keeper);
        kf.executeKeeperAction(id, 1);
        kf.executeKeeperAction(id, 2);
        vm.stopPrank();
        Position memory p1 = pf.getPosition(id);
        int24 t = _tick();
        assertEq(p1.ranges.length, 2, "no tail for dust");
        for (uint256 i = 0; i < 2; i++) assertTrue(p1.ranges[i].lower > t, "shells above the price");
        uint256 refunded = IERC20Like(USDG).balanceOf(alice) - u0;
        assertTrue(refunded < 900e6 / 100, "at most 1 % of the deposit came back");
        assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
    }

    function test_curve_remintAtCoreEdge_tailsBookkeeping() public {
        // the centred re-cut's leftovers: whatever the shells cannot take is parked in tails
        // (up to one per token); every tail is one-sided on its own side, registered, staked,
        // and withdraw walks them all
        vm.prank(alice);
        uint256 id = sf.depositShape(_params(Strategy.Curve, 0.3 ether, 900e6, 20, 3, LibShapes.Side.Buy));
        Position memory p0 = pf.getPosition(id);
        _nudgeBelow(p0.ranges[0].lower + 12);     // low inside the core: the shells hold mostly WETH
        require(_tick() >= p0.ranges[0].lower, "fixture: left the core");
        vm.warp(block.timestamp + 61);
        vm.prank(alice);
        kf.remint(id);
        Position memory p1 = pf.getPosition(id);
        int24 t = _tick();
        assertEq(_shells(p1), 3);
        uint256 tails;
        for (uint256 i = 0; i < p1.ranges.length; i++) {
            if (p1.ranges[i].weightBps == 0) {
                tails++;
                assertTrue(p1.ranges[i].lower > t || p1.ranges[i].upper <= t, "a tail never holds the price");
            }
            assertTrue(rewAdp.isStaked(p1.ranges[i].tokenId));
            assertEq(pf.positionOfNft(UP_NFPM, p1.ranges[i].tokenId), id);
        }
        assertTrue(tails >= 1 && tails <= 2, "one or two tails");
        assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
        vm.prank(alice);
        pf.withdraw(id, false);
        assertEq(pf.userPositionCount(alice), 0);
    }

    function test_group_recutWithRealFees_paysOwnerTreasuryReferrer_compoundOn() public {
        address carol = makeAddr("carol");
        // a gauge-less listing of the same pool: a staked range earns emissions instead of
        // swap fees on this exchange (gate-2 review), so the fee split needs unstaked ranges
        bytes32 feeLane = keccak256("up:WETH/USDG:feelane");
        admin.addPoolDirect(feeLane, POOL, WETH, USDG, uint24(10), int24(10), address(posAdp), address(0), UP_NFPM);
        StrategyFacet.ShapeParams memory p = _params(Strategy.Curve, 0.3 ether, 900e6, 20, 3, LibShapes.Side.Buy);
        p.poolId = feeLane;
        p.ref = carol;   // autoCompound is on in _params: a group re-cut pays out regardless
        vm.prank(alice);
        uint256 id = sf.depositShape(p);
        Position memory p0 = pf.getPosition(id);
        uint256 aU = IERC20Like(USDG).balanceOf(alice); uint256 aW = IERC20Like(WETH).balanceOf(alice);
        uint256 tU = IERC20Like(USDG).balanceOf(treasury); uint256 tW = IERC20Like(WETH).balanceOf(treasury);
        uint256 cU = IERC20Like(USDG).balanceOf(carol); uint256 cW = IERC20Like(WETH).balanceOf(carol);
        // bob trades through the shells (fees accrue to them), then the price leaves the outer shell
        _pushBelow(p0.ranges[2].lower);
        vm.warp(block.timestamp + 600);
        vm.startPrank(keeper);
        kf.executeKeeperAction(id, 1);
        kf.executeKeeperAction(id, 2);
        vm.stopPrank();
        // the pool takes its fee from the token swapped IN: bob sold WETH, so the fees are WETH.
        // The 4 % performance fee splits 3 % treasury / 1 % referrer, the owner takes the
        // rest — nothing compounds on a group re-cut, compound on or not
        uint256 dT = IERC20Like(WETH).balanceOf(treasury) - tW;
        uint256 dC = IERC20Like(WETH).balanceOf(carol) - cW;
        uint256 dA = IERC20Like(WETH).balanceOf(alice) - aW;
        assertTrue(dT > 0, "treasury got its share of the fees");
        assertTrue(dC > 0, "the referrer got its share");
        assertTrue(dA > 0, "the owner got the rest, compound on or not");
        assertApproxEqRel(dT, dC * 3, 0.02e18, "treasury : referrer = 3 : 1");
        assertApproxEqRel(dA, (dT + dC) * 24, 0.05e18, "owner 96 % of the fees (a full exit leaves no refund)");
        assertEq((IERC20Like(USDG).balanceOf(treasury) - tU) + (IERC20Like(USDG).balanceOf(carol) - cU), 0, "no USDG fees this way round");
        assertTrue(IERC20Like(USDG).balanceOf(alice) - aU < 900e6 / 100, "no USDG principal refunded");
        assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
    }

    function test_removePool_liveCurve_keepingStops_withdrawWorks() public {
        vm.prank(alice);
        uint256 id = sf.depositShape(_params(Strategy.Curve, 0.3 ether, 900e6, 20, 2, LibShapes.Side.Buy));
        Position memory p0 = pf.getPosition(id);
        _pushBelow(p0.ranges[1].lower);
        vm.warp(block.timestamp + 600);
        admin.removePool(POOL_ID);
        vm.prank(keeper);
        vm.expectRevert(KeeperFacet.PoolInactive.selector);
        kf.executeKeeperAction(id, 1);
        vm.prank(alice);
        vm.expectRevert(KeeperFacet.PoolInactive.selector);
        kf.manualSnuggle(id);
        vm.prank(alice);
        vm.expectRevert(KeeperFacet.PoolInactive.selector);
        kf.remint(id);
        vm.prank(alice);
        pf.withdraw(id, false);
        assertEq(pf.userPositionCount(alice), 0);
        assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
    }

    function test_paused_limitClose_refused_withdrawWorks() public {
        StrategyFacet.ShapeParams memory sell = _params(Strategy.Limit, 0.3 ether, 0, 5, 0, LibShapes.Side.Sell);
        sell.closeOnFill = true;
        vm.prank(alice);
        uint256 id = sf.depositShape(sell);
        _pushAbove(pf.getPosition(id).ranges[0].upper);
        vm.warp(block.timestamp + 600);
        admin.pause();
        vm.prank(keeper);
        vm.expectRevert(Base.Paused.selector);
        kf.executeKeeperAction(id, 4);
        // the owner is never dependent on the keeper or the pause
        uint256 u0 = IERC20Like(USDG).balanceOf(alice);
        vm.prank(alice);
        pf.withdraw(id, false);
        assertTrue(IERC20Like(USDG).balanceOf(alice) > u0, "the filled order settled on cancel");
        assertEq(pf.userPositionCount(alice), 0);
    }

    function test_updateParameters_limit_neverAutoRebalances() public {
        vm.prank(alice);
        uint256 id = sf.depositShape(_params(Strategy.Limit, 0.3 ether, 0, 5, 0, LibShapes.Side.Sell));
        assertFalse(pf.getPosition(id).autoSnuggle);
        vm.prank(alice);
        FundsFacet(d).updateParameters(id, 0, 50, true, true);
        assertFalse(pf.getPosition(id).autoSnuggle, "a limit order's flag stays off however it is edited");
    }

    function test_curve_fourShells_recutGas_underThePreflightCap() public {
        vm.prank(alice);
        uint256 id = sf.depositShape(_params(Strategy.Curve, 0.3 ether, 900e6, 20, 4, LibShapes.Side.Buy));
        Position memory p0 = pf.getPosition(id);
        _nudgeBelow(p0.ranges[0].lower - 30);     // out of the core, inside the shells: centred re-cut with a tail
        vm.warp(block.timestamp + 600);
        vm.prank(keeper);
        kf.executeKeeperAction(id, 1);
        uint256 g = gasleft();
        vm.prank(keeper);
        kf.executeKeeperAction(id, 2);
        g -= gasleft();
        Position memory p1 = pf.getPosition(id);
        assertEq(_shells(p1), 4);
        assertLt(g, 20_000_000, "a four-shell re-cut with a tail must fit the keeper's 20M estimate cap");
        emit log_named_uint("gas: four-shell curve re-cut (with tail)", g);
    }

    function test_curve_keeperRebalance_smallMinority_goesOneSided_minorityInTail() public {
        vm.prank(alice);
        uint256 id = sf.depositShape(_params(Strategy.Curve, 0.3 ether, 900e6, 20, 2, LibShapes.Side.Buy));
        Position memory p0 = pf.getPosition(id);
        // well below the core but low inside the outer shell: a few percent of USDG is
        // left — not "both tokens" (a centred shell fed that would mint ~nothing and
        // revert), so the shells go one-sided on the WETH side and the USDG rides in a
        // tail below the price
        _nudgeBelow(p0.ranges[0].lower - 60);
        require(_tick() > p0.ranges[1].lower, "fixture: fell out of the outer shell");
        uint256 t0 = block.timestamp;
        vm.warp(t0 + 600);
        vm.startPrank(keeper);
        kf.executeKeeperAction(id, 1);
        kf.executeKeeperAction(id, 2);
        vm.stopPrank();
        Position memory p1 = pf.getPosition(id);
        int24 t = _tick();
        assertEq(p1.totalRebalances, 1);
        assertEq(_shells(p1), 2);
        for (uint256 i = 0; i < 2; i++) assertTrue(p1.ranges[i].lower > t, "shells above the price");
        assertEq(p1.ranges.length, 3, "shells plus the minority's tail");
        assertEq(p1.ranges[2].weightBps, 0);
        assertTrue(p1.ranges[2].upper <= t, "the USDG minority sits below the price");
        assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
        // shells above, tail below: nothing holds the price, and nothing may be re-minted
        // in place next cycle either (second review: the tail must be part of the plan)
        vm.warp(t0 + 1200);
        vm.prank(keeper);
        vm.expectRevert(PositionBase.RangeUnchanged.selector);
        kf.executeKeeperAction(id, 1);
        vm.prank(alice);
        vm.expectRevert(PositionBase.RangeUnchanged.selector);
        kf.remint(id);
    }

    function test_updateParameters_shapeWidth_wholeSpacingsUnderTheCap() public {
        vm.prank(alice);
        uint256 id = sf.depositShape(_params(Strategy.Curve, 0.3 ether, 900e6, 20, 2, LibShapes.Side.Buy));
        FundsFacet ff = FundsFacet(d);
        vm.startPrank(alice);
        vm.expectRevert(FundsFacet.InvalidShapeWidth.selector);
        ff.updateParameters(id, 0, 5, true, true);            // under one spacing: w would floor to 0
        vm.expectRevert(FundsFacet.InvalidShapeWidth.selector);
        ff.updateParameters(id, 0, 205, true, true);          // not whole spacings
        (, uint24 maxW) = admin.rangeWidthBounds();
        vm.expectRevert(FundsFacet.InvalidShapeWidth.selector);
        ff.updateParameters(id, 0, uint24((maxW / 2 / 10 + 1) * 10), true, true);   // outer shell over the cap
        ff.updateParameters(id, 0, 300, true, true);          // 30 spacings: fine
        vm.stopPrank();
        assertEq(pf.getPosition(id).rangeWidthBps, 300);
    }

    // ---- bid-ask: a filled bid leaves one flank ----

    function test_bidAsk_keeperRebalance_afterBidFilled() public {
        vm.prank(alice);
        uint256 id = sf.depositShape(_params(Strategy.BidAsk, 0.3 ether, 900e6, 30, 0, LibShapes.Side.Buy));
        Position memory p0 = pf.getPosition(id);
        _pushBelow(p0.ranges[0].lower);          // through the whole bid
        vm.warp(block.timestamp + 600);
        vm.startPrank(keeper);
        kf.executeKeeperAction(id, 1);
        kf.executeKeeperAction(id, 2);
        vm.stopPrank();
        Position memory p1 = pf.getPosition(id);
        assertEq(p1.ranges.length, 1, "only the ask is left: the bid converted to WETH");
        assertTrue(p1.ranges[0].lower > _tick(), "the one flank sits above the price");
        assertEq(p1.ranges[0].weightBps, 10_000);
        assertTrue(rewAdp.isStaked(p1.ranges[0].tokenId));
        assertEq(p1.totalRebalances, 1);
        assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
    }

    // ---- limit: close on fill, close on expiry ----

    function test_limit_sell_closesOnFill_toOwner() public {
        StrategyFacet.ShapeParams memory sell = _params(Strategy.Limit, 0.3 ether, 0, 5, 0, LibShapes.Side.Sell);
        sell.closeOnFill = true;
        vm.prank(alice);
        uint256 id = sf.depositShape(sell);
        Position memory p = pf.getPosition(id);
        uint256 u0 = IERC20Like(USDG).balanceOf(alice); uint256 w0 = IERC20Like(WETH).balanceOf(alice);
        vm.prank(keeper);
        vm.expectRevert(ShapeKeeperFacet.NotFilled.selector);
        kf.executeKeeperAction(id, 4);
        _pushAbove(p.ranges[0].upper);            // the price rises through the whole order
        vm.warp(block.timestamp + 600);
        vm.prank(bob);
        vm.expectRevert(Base.NotAuthorized.selector);   // keeper only
        kf.executeKeeperAction(id, 4);
        vm.prank(keeper);
        kf.executeKeeperAction(id, 4);
        assertEq(pf.userPositionCount(alice), 0, "closed");
        assertEq(pf.positionOwner(id), address(0));
        assertTrue(IERC20Like(USDG).balanceOf(alice) > u0, "the owner received the USDG the sell produced");
        assertEq(IERC20Like(WETH).balanceOf(alice), w0, "no WETH came back: fully filled");
        assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
    }

    function test_limit_buy_closesOnExpiry_unfilled_toOwner() public {
        StrategyFacet.ShapeParams memory buy = _params(Strategy.Limit, 0, 500e6, 5, 0, LibShapes.Side.Buy);
        buy.expiry = uint64(block.timestamp + 100);
        vm.prank(alice);
        uint256 id = sf.depositShape(buy);
        uint256 u0 = IERC20Like(USDG).balanceOf(alice);
        vm.prank(keeper);
        vm.expectRevert(ShapeKeeperFacet.NotFilled.selector);   // unfilled and not yet expired
        kf.executeKeeperAction(id, 4);
        vm.warp(block.timestamp + 200);
        vm.prank(keeper);
        kf.executeKeeperAction(id, 4);
        assertEq(pf.userPositionCount(alice), 0);
        assertApproxEqAbs(IERC20Like(USDG).balanceOf(alice), u0 + 500e6, 10, "the unfilled buy came back as USDG");
        assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
    }

    function test_limit_sell_partialFill_closesOnExpiry_bothTokensToOwner() public {
        StrategyFacet.ShapeParams memory sell = _params(Strategy.Limit, 0.3 ether, 0, 5, 0, LibShapes.Side.Sell);
        sell.expiry = uint64(block.timestamp + 1000);
        vm.prank(alice);
        uint256 id = sf.depositShape(sell);
        Position memory p = pf.getPosition(id);
        uint256 u0 = IERC20Like(USDG).balanceOf(alice); uint256 w0 = IERC20Like(WETH).balanceOf(alice);
        _nudgeAbove(p.ranges[0].lower + 20);     // into the order, not through it
        require(_tick() < p.ranges[0].upper, "fixture: overshot the order");
        vm.warp(block.timestamp + 1200);
        vm.prank(keeper);
        kf.executeKeeperAction(id, 4);
        assertEq(pf.userPositionCount(alice), 0);
        assertTrue(IERC20Like(USDG).balanceOf(alice) > u0, "the filled part came back as USDG");
        assertTrue(IERC20Like(WETH).balanceOf(alice) > w0, "the unfilled part came back as WETH");
        assertTrue(IERC20Like(WETH).balanceOf(alice) < w0 + 0.3 ether, "...and not all of it");
        assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
    }

    // ---- the owner's paths ----

    function test_remint_curveInRange_recentres_bothTokens() public {
        vm.prank(alice);
        uint256 id = sf.depositShape(_params(Strategy.Curve, 0.3 ether, 900e6, 20, 2, LibShapes.Side.Buy));
        Position memory p0 = pf.getPosition(id);
        vm.prank(alice);
        vm.expectRevert(PositionBase.MinimumHoldTimeNotMet.selector);
        kf.remint(id);
        vm.warp(block.timestamp + 61);
        vm.prank(alice);
        kf.remint(id);
        Position memory p1 = pf.getPosition(id);
        int24 t = _tick();
        assertEq(p1.ranges.length, 2);
        assertEq(p1.totalRebalances, 1);
        for (uint256 i = 0; i < 2; i++) {
            assertTrue(p1.ranges[i].lower <= t && t < p1.ranges[i].upper, "re-centred on the price");
            assertTrue(p1.ranges[i].tokenId != p0.ranges[i].tokenId);
            assertTrue(rewAdp.isStaked(p1.ranges[i].tokenId));
        }
        assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
    }

    function test_remint_bidAsk_bothFlanksAroundThePrice() public {
        vm.prank(alice);
        uint256 id = sf.depositShape(_params(Strategy.BidAsk, 0.3 ether, 900e6, 30, 0, LibShapes.Side.Buy));
        Position memory p0 = pf.getPosition(id);
        vm.warp(block.timestamp + 61);
        vm.prank(alice);
        kf.remint(id);
        Position memory p1 = pf.getPosition(id);
        int24 t = _tick();
        assertEq(p1.ranges.length, 2, "two flanks");
        assertEq(p1.totalRebalances, 1);
        assertTrue(p1.ranges[0].upper <= t, "bid below the price");
        assertTrue(p1.ranges[1].lower > t, "ask above the price");
        assertEq(uint256(p1.ranges[0].weightBps) + p1.ranges[1].weightBps, 10_000);
        assertTrue(p1.ranges[0].tokenId != p0.ranges[0].tokenId && p1.ranges[1].tokenId != p0.ranges[1].tokenId);
        assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
    }

    function test_manualSnuggle_curveOutOfRange_byOwner() public {
        vm.prank(alice);
        uint256 id = sf.depositShape(_params(Strategy.Curve, 0.3 ether, 900e6, 20, 2, LibShapes.Side.Buy));
        Position memory p0 = pf.getPosition(id);
        _pushBelow(p0.ranges[1].lower);
        vm.warp(block.timestamp + 600);
        vm.prank(alice);
        kf.manualSnuggle(id);
        Position memory p1 = pf.getPosition(id);
        assertEq(p1.totalRebalances, 1);
        assertTrue(p1.ranges[0].lower > _tick(), "snuggled above the price");
    }

    // ---- the shape facet answers only the diamond ----

    function test_shapeKeeper_onlySelf() public {
        vm.prank(alice);
        uint256 id = sf.depositShape(_params(Strategy.Curve, 0.3 ether, 900e6, 20, 2, LibShapes.Side.Buy));
        vm.prank(keeper);
        vm.expectRevert(Base.NotAuthorized.selector);
        IShapeKeeper(d).rebalanceGroup(id, false);
        vm.prank(alice);
        vm.expectRevert(Base.NotAuthorized.selector);
        IShapeKeeper(d).closeLimit(id);
    }

    // ---------- gate 2 M-1 (2026-09-17): a group re-cut after a repoint to none pays the UP ----------

    function test_repointToNone_groupRecutPaysOwner() public {
        vm.prank(alice);
        uint256 id = sf.depositShape(_params(Strategy.Curve, 0.3 ether, 900e6, 20, 2, LibShapes.Side.Buy));
        Position memory p0 = pf.getPosition(id);
        vm.warp(block.timestamp + 6 hours);
        admin.updatePoolRewardAdapter(POOL_ID, address(0));
        uint256 a0 = IERC20Like(UP_TOKEN).balanceOf(alice);
        _pushBelow(p0.ranges[1].lower);
        vm.warp(block.timestamp + 600);
        vm.startPrank(keeper);
        kf.executeKeeperAction(id, 1);
        kf.executeKeeperAction(id, 2);
        vm.stopPrank();
        Position memory p1 = pf.getPosition(id);
        assertEq(p1.totalRebalances, 1);
        assertGt(IERC20Like(UP_TOKEN).balanceOf(alice) - a0, 0, "the re-cut paid the UP through the old adapter");
        assertEq(IERC20Like(UP_TOKEN).balanceOf(d), 0, "nothing stranded");
        for (uint256 i = 0; i < 2; i++) assertFalse(rewAdp.isStaked(p1.ranges[i].tokenId), "no gauge to stake into now");
    }

    // ---------- the emissions-or-fees choice on a shape (2026-09-16) ----------

    function test_choice_shapeChoosingFees_staysOutOfGauge_thenSetStakingTrue_stakesEveryShell() public {
        RewardsFacet rf = RewardsFacet(d);
        vm.prank(alice);
        uint256 id = sf.depositShape(_params(Strategy.Curve, 0.3 ether, 900e6, 20, 3, LibShapes.Side.Buy), false);
        Position memory p1 = pf.getPosition(id);
        assertEq(p1.ranges.length, 3);
        assertFalse(rf.stakingEnabled(id), "chose fees");
        for (uint256 i = 0; i < 3; i++) assertFalse(rewAdp.isStaked(p1.ranges[i].tokenId), "a shell landed in the gauge");
        // the plain overload still stakes by default
        vm.prank(alice);
        uint256 id2 = sf.depositShape(_params(Strategy.Curve, 0.3 ether, 900e6, 20, 2, LibShapes.Side.Buy));
        Position memory p2 = pf.getPosition(id2);
        for (uint256 i = 0; i < 2; i++) assertTrue(rewAdp.isStaked(p2.ranges[i].tokenId), "default deposit stakes");
        assertTrue(rf.stakingEnabled(id2));
        // the switch works on a shape: every shell goes into the gauge
        vm.prank(alice);
        rf.setStaking(id, true);
        assertTrue(rf.stakingEnabled(id));
        p1 = pf.getPosition(id);
        for (uint256 i = 0; i < 3; i++) assertTrue(rewAdp.isStaked(p1.ranges[i].tokenId), "setStaking(true) missed a shell");
    }

    function test_choice_shapeChoosingFees_recutStaysUnstaked() public {
        RewardsFacet rf = RewardsFacet(d);
        vm.prank(alice);
        uint256 id = sf.depositShape(_params(Strategy.Curve, 0.3 ether, 900e6, 20, 2, LibShapes.Side.Buy), false);
        Position memory p0 = pf.getPosition(id);
        _pushBelow(p0.ranges[1].lower);
        vm.warp(block.timestamp + 600);
        vm.startPrank(keeper);
        kf.executeKeeperAction(id, 1);
        kf.executeKeeperAction(id, 2);
        vm.stopPrank();
        Position memory p1 = pf.getPosition(id);
        assertEq(p1.totalRebalances, 1);
        assertFalse(rf.stakingEnabled(id), "the re-cut keeps the choice");
        for (uint256 i = 0; i < 2; i++) {
            assertTrue(p1.ranges[i].tokenId != p0.ranges[i].tokenId, "new NFT");
            assertFalse(rewAdp.isStaked(p1.ranges[i].tokenId), "a re-minted shell landed in the gauge");
        }
    }

    function test_choice_limitChoosingFees_neverStaked_closesOnFill() public {
        StrategyFacet.ShapeParams memory sell = _params(Strategy.Limit, 0.3 ether, 0, 5, 0, LibShapes.Side.Sell);
        sell.closeOnFill = true;
        vm.prank(alice);
        uint256 lid = sf.depositShape(sell, false);
        Position memory lp = pf.getPosition(lid);
        assertFalse(rewAdp.isStaked(lp.ranges[0].tokenId));
        uint256 u0 = IERC20Like(USDG).balanceOf(alice);
        _pushAbove(lp.ranges[0].upper);
        vm.warp(block.timestamp + 600);
        vm.prank(keeper);
        kf.executeKeeperAction(lid, 4);
        assertEq(pf.positionOwner(lid), address(0), "closed");
        assertTrue(IERC20Like(USDG).balanceOf(alice) > u0, "the owner received the USDG the sell produced");
        assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
    }

    // ---------- the limit-order stop (2026-10-03) ----------

    // the Uniswap V3 venue, as listed live: the REAL fee tier in the fee field, SwapRouter02, kind 2
    address constant UNI_POOL = 0x52e65B17fB6E5BA00Ed806f37Afcd2DaA50271Ca;   // WETH/USDG fee=100, spacing 1
    address constant UNI_NFPM2 = 0x73991a25C818Bf1f1128dEAaB1492D45638DE0D3;
    address constant UNI_FACTORY = 0x1f7d7550B1b028f7571E69A784071F0205FD2EfA;
    address constant ROUTER02 = 0xCaf681a66D020601342297493863E78C959E5cb2;
    bytes32 constant UNI_POOL_ID = keccak256("uni:WETH/USDG:f100");
    UniswapV3PositionAdapter uniAdp;

    /// The cut's init as it will run live: a fresh IbexZap allowed on both routers, the
    /// Slipstream route (kind 1) for the up. adapter and SwapRouter02 (kind 2) for Uniswap's.
    function _configureStop() internal returns (IbexZap zap) {
        if (address(uniAdp) == address(0)) {
            uniAdp = new UniswapV3PositionAdapter(UNI_NFPM2, UNI_FACTORY, d);
            admin.addPoolDirect(UNI_POOL_ID, UNI_POOL, WETH, USDG, uint24(100), int24(1), address(uniAdp), address(0), UNI_NFPM2);
        }
        zap = new IbexZap();
        zap.setRouter(ROUTER, true);
        zap.setRouter(ROUTER02, true);
        address[] memory adps = new address[](2); adps[0] = address(posAdp); adps[1] = address(uniAdp);
        address[] memory routers = new address[](2); routers[0] = ROUTER; routers[1] = ROUTER02;
        uint8[] memory kinds = new uint8[](2); kinds[0] = 1; kinds[1] = 2;
        IDiamondCut(d).diamondCut(new IDiamondCut.FacetCut[](0), address(new StopInit()),
            abi.encodeCall(StopInit.init, (address(zap), adps, routers, kinds)));
        assertEq(sf.stopConfig(), address(zap));
        assertEq(sf.zapRoute(address(posAdp)).router, ROUTER);
        assertEq(sf.zapRoute(address(uniAdp)).kind, 2);
    }

    function _uniTick() internal view returns (int24 t) { (, t,,,,,) = IUniPoolLike(UNI_POOL).slot0(); }

    /// WETH into the Uniswap pool until its tick is under `target`.
    function _pushUniBelow(int24 target) internal {
        vm.deal(bob, 400 ether);
        vm.startPrank(bob);
        IWETHLike(WETH).deposit{value: 399 ether}();
        IERC20Like(WETH).approve(ROUTER02, type(uint256).max);
        for (uint256 i; i < 80; ++i) {
            if (_uniTick() < target - 5) break;
            ISwapRouter02Like(ROUTER02).exactInputSingle(ISwapRouter02Like.ExactInputSingleParams(WETH, USDG, 100, bob, 4 ether, 0, 0));
        }
        vm.stopPrank();
        require(_uniTick() < target, "uni push below failed");
    }

    /// The Uniswap venue end to end: kind 2, the fee tier as spacingOrFee, no gauge (fee lane).
    function test_stop_uniswapVenue_kind2_sellsToUSDG() public {
        IbexZap zap = _configureStop();
        StrategyFacet.ShapeParams memory sell = _params(Strategy.Limit, 0.3 ether, 0, 5, 0, LibShapes.Side.Sell);
        sell.poolId = UNI_POOL_ID;
        int24 stopTick = _uniTick() - 30;
        vm.prank(alice);
        uint256 id = sf.depositShape(sell, true, stopTick, 300);
        uint256 u0 = IERC20Like(USDG).balanceOf(alice); uint256 w0 = IERC20Like(WETH).balanceOf(alice);
        _pushUniBelow(stopTick);
        vm.warp(block.timestamp + 600);
        vm.prank(keeper);
        kf.executeKeeperAction(id, 5);
        assertEq(pf.positionOwner(id), address(0), "closed");
        assertEq(IERC20Like(WETH).balanceOf(alice), w0, "the WETH was sold on Uniswap");
        assertTrue(IERC20Like(USDG).balanceOf(alice) > u0, "...for USDG");
        assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
        assertEq(IERC20Like(WETH).balanceOf(address(zap)), 0); assertEq(IERC20Like(USDG).balanceOf(address(zap)), 0);
    }

    function test_stop_set_rules() public {
        StrategyFacet.ShapeParams memory sell = _params(Strategy.Limit, 0.3 ether, 0, 5, 0, LibShapes.Side.Sell);
        vm.prank(alice);
        uint256 id = sf.depositShape(sell);
        Position memory p = pf.getPosition(id);
        int24 lower = p.ranges[0].lower;
        // before the cut's init there is no route: a stop that could never fire is refused
        vm.prank(alice);
        vm.expectRevert(StrategyFacet.StopNotConfigured.selector);
        sf.setStop(id, lower - 100, 300);
        _configureStop();
        // only the owner, only a limit, only a sane slippage, only beyond the order
        vm.prank(bob);
        vm.expectRevert(Base.NotPositionOwner.selector);
        sf.setStop(id, lower - 100, 300);
        vm.prank(alice);
        uint256 curve = sf.depositShape(_params(Strategy.Curve, 0.3 ether, 900e6, 20, 2, LibShapes.Side.Buy));
        vm.prank(alice);
        vm.expectRevert(StrategyFacet.StopShapeUnsupported.selector);
        sf.setStop(curve, lower - 100, 300);
        vm.startPrank(alice);
        vm.expectRevert(StrategyFacet.StopSlippageOutOfRange.selector);
        sf.setStop(id, lower - 100, 9);
        vm.expectRevert(StrategyFacet.StopSlippageOutOfRange.selector);
        sf.setStop(id, lower - 100, 1001);
        vm.expectRevert(StrategyFacet.StopInsideOrder.selector);
        sf.setStop(id, lower, 300);                 // at the order's edge
        vm.expectRevert(StrategyFacet.StopInsideOrder.selector);
        sf.setStop(id, p.ranges[0].upper + 50, 300); // on the fill side
        // a stop the price is already past (one tick under the order, spot sits there): refused
        vm.expectRevert(StrategyFacet.StopAlreadyPast.selector);
        sf.setStop(id, lower - 1, 300);
        sf.setStop(id, lower - 100, 300);
        Stop memory st = sf.getStop(id);
        assertEq(st.tick, lower - 100); assertEq(st.slippageBps, 300);
        sf.setStop(id, lower - 200, 500);            // moved
        assertEq(sf.getStop(id).tick, lower - 200);
        sf.setStop(id, 0, 0);                        // cleared
        assertEq(sf.getStop(id).slippageBps, 0);
        // set in the deposit's own signature; a buy's stop must sit ABOVE the order
        StrategyFacet.ShapeParams memory buy = _params(Strategy.Limit, 0, 500e6, 5, 0, LibShapes.Side.Buy);
        int24 t = _tick();   // read first: expectRevert binds to the next external call, slot0 included
        vm.expectRevert(StrategyFacet.StopInsideOrder.selector);
        sf.depositShape(buy, true, t - 500, 300);
        uint256 bid = sf.depositShape(buy, true, t + 300, 300);
        assertEq(sf.getStop(bid).tick, t + 300);
        // the stop dies with the position
        vm.warp(block.timestamp + 61);
        pf.withdraw(bid, false);
        assertEq(sf.getStop(bid).slippageBps, 0);
        vm.stopPrank();
    }

    function test_stop_sell_firesBelow_sellsToUSDG() public {
        IbexZap zap = _configureStop();
        StrategyFacet.ShapeParams memory sell = _params(Strategy.Limit, 0.3 ether, 0, 5, 0, LibShapes.Side.Sell);
        int24 stopTick = _tick() - 300;   // ~3 % below the price
        vm.prank(alice);
        uint256 id = sf.depositShape(sell, true, stopTick, 300);
        uint256 u0 = IERC20Like(USDG).balanceOf(alice); uint256 w0 = IERC20Like(WETH).balanceOf(alice);
        // not reached: the keeper is refused, and so is anyone else
        vm.prank(keeper);
        vm.expectRevert(ShapeKeeperFacet.StopNotReached.selector);
        kf.executeKeeperAction(id, 5);
        _pushBelow(stopTick);
        vm.warp(block.timestamp + 600);   // the TWAP catches up
        vm.prank(bob);
        vm.expectRevert(Base.NotAuthorized.selector);
        kf.executeKeeperAction(id, 5);
        int24 twap = posAdp.getTWAPTick(POOL, admin.twapInterval());
        require(twap <= stopTick, "fixture: TWAP not past the stop");
        vm.prank(keeper);
        kf.executeKeeperAction(id, 5);
        assertEq(pf.userPositionCount(alice), 0, "closed");
        assertEq(pf.positionOwner(id), address(0));
        assertEq(sf.getStop(id).slippageBps, 0, "stop cleared");
        assertEq(IERC20Like(WETH).balanceOf(alice), w0, "the WETH was sold, none came back");
        uint256 got = IERC20Like(USDG).balanceOf(alice) - u0;
        // at least the TWAP worth of 0.3 WETH less the 3 % allowance (the order sat untouched above the price)
        uint256 sqrtP = LibSqrtPrice.sqrtPriceAtTick(twap);
        uint256 worth = (0.3 ether * sqrtP / 2 ** 96) * sqrtP / 2 ** 96;
        assertTrue(got >= worth * 9700 / 10_000, "below the slippage bound");
        assertTrue(got <= worth, "more than the TWAP worth: not a sale");
        assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
        assertEq(IERC20Like(WETH).balanceOf(address(zap)), 0); assertEq(IERC20Like(USDG).balanceOf(address(zap)), 0);
    }

    /// The realistic case: the order was touched (fees accrued, part of it filled) before the
    /// price dumped through the stop. The fee pass pays the owner inside the earnings library;
    /// the sale must only pull the principal (audit 2026-10-03).
    function test_stop_sell_partiallyFilled_sellsTheRest() public {
        _configureStop();
        StrategyFacet.ShapeParams memory sell = _params(Strategy.Limit, 0.3 ether, 0, 5, 0, LibShapes.Side.Sell);
        int24 stopTick = _tick() - 300;
        vm.prank(alice);
        uint256 id = sf.depositShape(sell, true, stopTick, 300);
        Position memory p = pf.getPosition(id);
        _nudgeAbove(p.ranges[0].lower + 20);     // into the order: part of the WETH becomes USDG, fees accrue
        require(_tick() < p.ranges[0].upper, "fixture: overshot the order");
        _pushBelow(stopTick);                    // then the dump
        vm.warp(block.timestamp + 600);
        vm.prank(alice);
        uint256 curve = sf.depositShape(_params(Strategy.Curve, 0.1 ether, 300e6, 20, 1, LibShapes.Side.Buy));
        vm.prank(keeper);
        vm.expectRevert(ShapeKeeperFacet.StopShapeUnsupported.selector);   // action 5 is for limits and spot bands only
        kf.executeKeeperAction(curve, 5);
        uint256 u0 = IERC20Like(USDG).balanceOf(alice); uint256 w0 = IERC20Like(WETH).balanceOf(alice);
        vm.prank(keeper);
        kf.executeKeeperAction(id, 5);
        assertEq(pf.positionOwner(id), address(0), "closed");
        assertEq(IERC20Like(WETH).balanceOf(alice), w0, "the unfilled WETH was sold, none came back");
        assertTrue(IERC20Like(USDG).balanceOf(alice) > u0, "the filled part, the fees and the sale all arrived as USDG");
        assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
    }

    function test_stop_buy_firesAbove_sellsToWETH() public {
        _configureStop();
        StrategyFacet.ShapeParams memory buy = _params(Strategy.Limit, 0, 500e6, 5, 0, LibShapes.Side.Buy);
        int24 stopTick = _tick() + 60;   // as far as the fixture's pushes reach (~0.6 % up)
        vm.prank(alice);
        uint256 id = sf.depositShape(buy, true, stopTick, 300);
        uint256 u0 = IERC20Like(USDG).balanceOf(alice); uint256 w0 = IERC20Like(WETH).balanceOf(alice);
        _pushAbove(stopTick);
        vm.warp(block.timestamp + 600);
        vm.prank(keeper);
        kf.executeKeeperAction(id, 5);
        assertEq(pf.positionOwner(id), address(0));
        assertEq(IERC20Like(USDG).balanceOf(alice), u0, "the USDG was sold");
        assertTrue(IERC20Like(WETH).balanceOf(alice) > w0, "...for WETH");
        assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
    }

    function test_stop_tightSlippage_revertsAtomically() public {
        _configureStop();
        StrategyFacet.ShapeParams memory sell = _params(Strategy.Limit, 0.3 ether, 0, 5, 0, LibShapes.Side.Sell);
        int24 stopTick = _tick() - 300;
        vm.prank(alice);
        uint256 id = sf.depositShape(sell, true, stopTick, 10);   // 0.1 %: under the pool's own fee once impact is added
        _pushBelow(stopTick);
        vm.warp(block.timestamp + 600);
        // the sale cannot meet the bound: the router's own "Too little received" bubbles up
        // through the zap and the diamond, and nothing changed
        vm.prank(keeper);
        vm.expectRevert(bytes("Too little received"));
        kf.executeKeeperAction(id, 5);
        assertEq(pf.positionOwner(id), alice, "the order is untouched");
        assertEq(sf.getStop(id).slippageBps, 10);
        // the owner widens the allowance (same tick: allowed although the price is past it;
        // moving the stop would not be); the next cycle sells
        vm.prank(alice);
        vm.expectRevert(StrategyFacet.StopAlreadyPast.selector);
        sf.setStop(id, stopTick + 10, 300);
        vm.prank(alice);
        sf.setStop(id, stopTick, 300);
        vm.prank(keeper);
        kf.executeKeeperAction(id, 5);
        assertEq(pf.positionOwner(id), address(0));
        // an order without a stop is never stopped
        vm.prank(alice);
        uint256 plain = sf.depositShape(sell);
        vm.prank(keeper);
        vm.expectRevert(ShapeKeeperFacet.NoStop.selector);
        kf.executeKeeperAction(plain, 5);
    }

    function test_sqrtPriceAtTick_matchesThePool() public view {
        (uint160 sqrtP, int24 t,,,,) = ICLPoolLike(POOL).slot0();
        assertTrue(LibSqrtPrice.sqrtPriceAtTick(t) <= sqrtP && sqrtP < LibSqrtPrice.sqrtPriceAtTick(t + 1), "live pool");
        assertEq(LibSqrtPrice.sqrtPriceAtTick(0), 2 ** 96);
        assertEq(LibSqrtPrice.sqrtPriceAtTick(-887272), 4295128739);
        assertEq(LibSqrtPrice.sqrtPriceAtTick(887272), 1461446703485210103287273052203988822378723970342);
        assertEq(LibSqrtPrice.sqrtPriceAtTick(1), 79232123823359799118286999568);
        assertEq(LibSqrtPrice.sqrtPriceAtTick(-1), 79224201403219477170569942574);
    }

    // ---------- the panic sell: the same stop on a spot band (cut #5) ----------

    function _spot(uint256 w, uint256 u, uint24 widthBps) internal returns (uint256 id) {
        vm.prank(alice);
        id = pf.deposit(POOL_ID, w, u, widthBps, 0, true, true, block.timestamp + 600, address(0));
    }

    function test_stop_spot_rules_andDirection() public {
        _configureStop();
        uint256 id = _spot(0.1 ether, 300e6, 400);
        Position memory p = pf.getPosition(id);
        int24 lo = p.ranges[0].lower; int24 hi = p.ranges[0].upper;
        vm.startPrank(alice);
        vm.expectRevert(StrategyFacet.StopInsideOrder.selector);
        sf.setStop(id, lo, 300);                       // on the band's edge: inside
        vm.expectRevert(StrategyFacet.StopInsideOrder.selector);
        sf.setStop(id, (lo + hi) / 2, 300);
        sf.setStop(id, lo - 300, 300);                 // below the band: guards WETH (token0)
        assertTrue(sf.getStop(id).sellToken0);
        sf.setStop(id, hi + 300, 300);                 // above it: guards USDG (token1)
        assertFalse(sf.getStop(id).sellToken0);
        // a curve carries no stop
        uint256 curve = sf.depositShape(_params(Strategy.Curve, 0.1 ether, 300e6, 20, 2, LibShapes.Side.Buy));
        vm.expectRevert(StrategyFacet.StopShapeUnsupported.selector);
        sf.setStop(curve, lo - 300, 300);
        vm.stopPrank();
        vm.prank(keeper);
        vm.expectRevert(ShapeKeeperFacet.StopShapeUnsupported.selector);
        kf.executeKeeperAction(curve, 5);
    }

    function test_stop_spot_panicSell_sellsEverythingToUSDG() public {
        IbexZap zap = _configureStop();
        uint256 id = _spot(0.1 ether, 300e6, 400);
        Position memory p = pf.getPosition(id);
        int24 stopTick = p.ranges[0].lower - 300;
        vm.prank(alice);
        sf.setStop(id, stopTick, 300);
        uint256 u0 = IERC20Like(USDG).balanceOf(alice); uint256 w0 = IERC20Like(WETH).balanceOf(alice);
        // in range: not reached
        vm.prank(keeper);
        vm.expectRevert(ShapeKeeperFacet.StopNotReached.selector);
        kf.executeKeeperAction(id, 5);
        _pushBelow(stopTick);                          // through the band and past the stop: the band is all WETH now
        vm.warp(block.timestamp + 600);
        vm.prank(keeper);
        kf.executeKeeperAction(id, 5);
        assertEq(pf.positionOwner(id), address(0), "closed");
        assertEq(sf.getStop(id).slippageBps, 0);
        assertEq(IERC20Like(WETH).balanceOf(alice), w0, "every WETH the band held was sold");
        assertTrue(IERC20Like(USDG).balanceOf(alice) > u0, "...for USDG");
        assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
        assertEq(IERC20Like(WETH).balanceOf(address(zap)), 0); assertEq(IERC20Like(USDG).balanceOf(address(zap)), 0);
    }

    function test_stop_spot_aboveBand_sellsUSDGToWETH() public {
        _configureStop();
        uint256 id = _spot(0.1 ether, 300e6, 100);   // a 1 % band, so the fixture's pushes reach past it
        Position memory p = pf.getPosition(id);
        int24 stopTick = p.ranges[0].upper + 10;
        vm.prank(alice);
        sf.setStop(id, stopTick, 300);
        uint256 u0 = IERC20Like(USDG).balanceOf(alice); uint256 w0 = IERC20Like(WETH).balanceOf(alice);
        _pushAbove(stopTick);
        vm.warp(block.timestamp + 600);
        vm.prank(keeper);
        kf.executeKeeperAction(id, 5);
        assertEq(pf.positionOwner(id), address(0));
        assertEq(IERC20Like(USDG).balanceOf(alice), u0, "every USDG the band held was sold");
        assertTrue(IERC20Like(WETH).balanceOf(alice) > w0, "...for WETH");
        assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
    }

    /// The keeper re-cuts the band on the way down (snuggle); the stop stays where it was set
    /// and fires on the re-cut band, which holds only WETH by then.
    function test_stop_spot_survivesARebalance() public {
        _configureStop();
        uint256 id = _spot(0.1 ether, 300e6, 400);
        Position memory p = pf.getPosition(id);
        int24 stopTick = p.ranges[0].lower - 200;
        vm.prank(alice);
        sf.setStop(id, stopTick, 300);
        _nudgeBelow(p.ranges[0].lower - 30);           // out of the band, not yet at the stop (the pool's USDG is finite at the pinned block)
        vm.warp(block.timestamp + 600);
        vm.startPrank(keeper);
        kf.executeKeeperAction(id, 1);
        kf.executeKeeperAction(id, 2);                 // the snuggle: a new NFT, same position id
        vm.stopPrank();
        Position memory q = pf.getPosition(id);
        assertTrue(q.ranges[0].tokenId != p.ranges[0].tokenId, "re-cut");
        assertEq(sf.getStop(id).tick, stopTick, "the stop rides along");
        _nudgeBelow(stopTick - 5);
        // the pool writes one observation per block, with the pre-swap tick: a second block of
        // swaps past the stop gives the TWAP an observation on the far side of it
        vm.warp(block.timestamp + 300);
        _nudgeBelow(stopTick - 60);
        vm.warp(block.timestamp + 600);
        uint256 w0 = IERC20Like(WETH).balanceOf(alice);
        vm.prank(keeper);
        kf.executeKeeperAction(id, 5);
        assertEq(pf.positionOwner(id), address(0));
        assertEq(IERC20Like(WETH).balanceOf(alice), w0, "sold to USDG after the re-cut");
        assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
    }

    /// Audit of cut #5: an allowance-only edit after the owner re-cut the band across the stop
    /// keeps the stop's side (the band may sit below the stop by then, and the price past it).
    function test_stop_spot_allowanceEditAfterRecut_keepsTheSide() public {
        _configureStop();
        uint256 id = _spot(0.1 ether, 300e6, 400);
        Position memory p = pf.getPosition(id);
        int24 stopTick = p.ranges[0].lower - 100;
        vm.prank(alice);
        sf.setStop(id, stopTick, 30);
        _nudgeBelow(stopTick - 20);
        vm.warp(block.timestamp + 300);
        _nudgeBelow(stopTick - 60);
        vm.warp(block.timestamp + 600);
        // past the stop, the keeper has not sold yet (say the sale could not meet the bound);
        // the owner re-cuts the band against the price: the new band now straddles the stop tick
        vm.prank(alice);
        kf.manualSnuggle(id);
        Position memory q = pf.getPosition(id);
        assertTrue(q.ranges[0].lower < stopTick && stopTick < q.ranges[0].upper, "fixture: the re-cut band straddles the stop");
        // the remedy: widen the allowance on the same tick — allowed, side kept
        vm.prank(alice);
        sf.setStop(id, stopTick, 300);
        assertTrue(sf.getStop(id).sellToken0, "still guards WETH");
        // moving the stop is still refused (here: into the re-cut band)
        vm.prank(alice);
        vm.expectRevert(StrategyFacet.StopInsideOrder.selector);
        sf.setStop(id, stopTick + 10, 300);
        uint256 w0 = IERC20Like(WETH).balanceOf(alice); uint256 u0 = IERC20Like(USDG).balanceOf(alice);
        vm.prank(keeper);
        kf.executeKeeperAction(id, 5);
        assertEq(IERC20Like(WETH).balanceOf(alice), w0, "sold the WETH, as instructed");
        assertTrue(IERC20Like(USDG).balanceOf(alice) > u0);
    }

    /// Audit of cut #5: a stop entry written under cut #4's two-field layout reads the side
    /// bit as false; a sell limit order's stop must still guard the WETH it holds.
    function test_stop_limit_legacyEntry_readsTheOrdersSide() public {
        _configureStop();
        StrategyFacet.ShapeParams memory sell = _params(Strategy.Limit, 0.3 ether, 0, 5, 0, LibShapes.Side.Sell);
        vm.prank(alice);
        uint256 id = sf.depositShape(sell);
        int24 stopTick = _tick() - 300;
        // the entry as cut #4 wrote it: tick | slippage << 24, no side byte (slot 26 = s.stops)
        bytes32 slot = keccak256(abi.encode(id, uint256(26)));
        vm.store(d, slot, bytes32(uint256(uint24(stopTick)) | (uint256(300) << 24)));
        assertTrue(sf.getStop(id).sellToken0, "a sell order's stop guards token0 whatever the stored bit");
        _pushBelow(stopTick);
        vm.warp(block.timestamp + 600);
        uint256 w0 = IERC20Like(WETH).balanceOf(alice);
        vm.prank(keeper);
        kf.executeKeeperAction(id, 5);
        assertEq(pf.positionOwner(id), address(0));
        assertEq(IERC20Like(WETH).balanceOf(alice), w0, "the WETH was sold, not bought");
    }
}
