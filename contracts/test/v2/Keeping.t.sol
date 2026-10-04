// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import { AdminFacet } from "../../src/v2/facets/AdminFacet.sol";
import { PositionFacet } from "../../src/v2/facets/PositionFacet.sol";
import { RewardsFacet } from "../../src/v2/facets/RewardsFacet.sol";
import { KeeperFacet } from "../../src/v2/facets/KeeperFacet.sol";
import { PositionBase } from "../../src/v2/PositionBase.sol";
import { FundsFacet } from "../../src/v2/facets/FundsFacet.sol";
import { Base } from "../../src/v2/Base.sol";
import { Position } from "../../src/v2/AppStorage.sol";
import { StakingManager } from "../../src/StakingManager.sol";
import { FeeTransferHelper } from "../../src/FeeTransferHelper.sol";
import { AerodromePositionAdapter } from "../../src/adapters/AerodromePositionAdapter.sol";
import { AerodromeRewardAdapter } from "../../src/adapters/AerodromeRewardAdapter.sol";
import { SnuggleRebalanceLib } from "../../src/libraries/SnuggleRebalanceLib.sol";
import { V2Deploy } from "./V2Deploy.sol";
import { IDiamondCut } from "../../src/v2/diamond/interfaces/IDiamondCut.sol";

interface IERC20Like { function balanceOf(address) external view returns (uint256); function transfer(address, uint256) external returns (bool); function approve(address, uint256) external returns (bool); }
interface IWETHLike { function deposit() external payable; }
interface ISwapRouterLike {
    struct ExactInputSingleParams { address tokenIn; address tokenOut; int24 tickSpacing; address recipient; uint256 deadline; uint256 amountIn; uint256 amountOutMinimum; uint160 sqrtPriceLimitX96; }
    function exactInputSingle(ExactInputSingleParams calldata) external payable returns (uint256);
}
interface ICLGaugeLike { function stakedValues(address) external view returns (uint256[] memory); function earned(address, uint256) external view returns (uint256); }
interface ICLPoolLike { function slot0() external view returns (uint160, int24, uint16, uint16, uint16, bool); }

/// @notice V2 keeping on live state: keeper actions 1-2-3, the rebalance swapping the
///         range's NFT in place under a stable position id, the claim's 4% split, the
///         stake repair gate, add-funds with the gauge round trip, parameter updates.
contract V2KeepingTest is Test {
    address constant UP_NFPM = 0x07F44c47743A2f36414A82b9F558ECFCf0EEdCEf;
    address constant UP_CL_FACTORY = 0x1ac9dB4a2608ba45D6127B1737949b51Bb54B7F3;
    address constant UP_VOTER = 0x7F749fDD351C1Ceed82d76d7699CB631Eb8332a7;
    address constant UP_TOKEN = 0x57C0E45cB534413D1C20A4240955d6bB250BB4F1;
    address constant POOL = 0x16679e2ac1A798865eCf1c1639e67693ddB1C220;
    address constant WETH = 0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73;
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address constant GAUGE = 0xC39791dF403a77E8Fb0f614d60eD96f790b69343;
    address constant ROUTER = 0xC062b870E813fcA720f1e002c234369Ab3aB9415;
    bytes32 constant POOL_ID = keccak256("up:WETH/USDG");

    address treasury = makeAddr("treasury");
    address keeper = makeAddr("keeper");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    V2Deploy.Out o; address d;
    AdminFacet admin; PositionFacet pf; RewardsFacet rf; KeeperFacet kf; FundsFacet ff;
    StakingManager sm; AerodromeRewardAdapter rewAdp; AerodromePositionAdapter posAdp;

    function setUp() public {
        address[] memory pms = new address[](1); pms[0] = UP_NFPM;
        o = V2Deploy.deploy(address(this), treasury, keeper, address(this), address(0), pms);
        d = address(o.diamond);
        V2Deploy.addPositionFacet(o.diamond);
        V2Deploy.addLifecycleFacets(o.diamond);
        admin = AdminFacet(d); pf = PositionFacet(d); rf = RewardsFacet(d); kf = KeeperFacet(d); ff = FundsFacet(d);
        sm = new StakingManager(d);
        posAdp = new AerodromePositionAdapter(UP_NFPM, UP_CL_FACTORY, d);
        rewAdp = new AerodromeRewardAdapter(UP_VOTER, UP_NFPM, UP_CL_FACTORY, UP_TOKEN, d, address(sm), treasury);
        FeeTransferHelper fth = new FeeTransferHelper(d, address(sm), POOL, UP_NFPM, int24(10));
        admin.setStakingManager(address(sm));
        sm.setFeeTransferHelper(address(fth));
        admin.addPoolDirect(POOL_ID, POOL, WETH, USDG, uint24(10), int24(10), address(posAdp), address(rewAdp), UP_NFPM);
        admin.addPoolDirect(keccak256("phantom:feeHelper:WETH/USDG"), POOL, WETH, USDG, uint24(10), int24(10), address(fth), address(0), UP_NFPM);
    }

    function _fund(address who, uint256 w, uint256 u) internal {
        vm.startPrank(POOL);
        if (w > 0) IERC20Like(WETH).transfer(who, w);
        if (u > 0) IERC20Like(USDG).transfer(who, u);
        vm.stopPrank();
    }
    function _deposit(address who, uint256 delay, bool autoSnuggle, address ref) internal returns (uint256 id) {
        _fund(who, 0.05 ether, 150e6);
        vm.startPrank(who);
        IERC20Like(WETH).approve(d, type(uint256).max);
        IERC20Like(USDG).approve(d, type(uint256).max);
        id = pf.deposit(POOL_ID, 0.05 ether, 150e6, 200, delay, autoSnuggle, true, block.timestamp + 600, ref);
        vm.stopPrank();
    }
    function _pushPriceBelow(int24 lower) internal {
        vm.deal(bob, 14 ether);
        vm.startPrank(bob);
        IWETHLike(WETH).deposit{value: 13 ether}();
        IERC20Like(WETH).approve(ROUTER, type(uint256).max);
        for (uint256 i; i < 30; ++i) {
            (, int24 tick,,,,) = ICLPoolLike(POOL).slot0();
            if (tick < lower - 25) break;
            ISwapRouterLike(ROUTER).exactInputSingle(ISwapRouterLike.ExactInputSingleParams(
                WETH, USDG, int24(10), bob, block.timestamp + 1800, 0.4 ether, 0, 0));
        }
        vm.stopPrank();
        (, int24 t,,,,) = ICLPoolLike(POOL).slot0();
        require(t < lower, "push did not leave the range");
    }

    function test_keeper_actions_andRebalance_swapNftInPlace() public {
        uint256 id = _deposit(alice, 0, true, address(0));
        Position memory p0 = pf.getPosition(id);
        uint256 oldTid = p0.ranges[0].tokenId;
        // gates: stranger, wrong action, in range
        vm.prank(bob);
        vm.expectRevert(Base.NotAuthorized.selector);
        kf.executeKeeperAction(id, 1);
        vm.prank(keeper);
        vm.expectRevert(Base.PositionInRange.selector);
        kf.executeKeeperAction(id, 1);
        vm.prank(keeper);
        vm.expectRevert(KeeperFacet.InvalidActionType.selector);
        kf.executeKeeperAction(id, 9);
        // out of range: 1 then 2 (delay 0)
        _pushPriceBelow(p0.ranges[0].lower);
        vm.warp(block.timestamp + 600);
        vm.startPrank(keeper);
        kf.executeKeeperAction(id, 1);
        vm.expectRevert(KeeperFacet.AlreadyTracking.selector);
        kf.executeKeeperAction(id, 1);
        kf.executeKeeperAction(id, 2);
        vm.stopPrank();
        Position memory p1 = pf.getPosition(id);
        assertEq(p1.owner, alice, "position id survived the rebalance");
        assertEq(p1.ranges.length, 1);
        assertTrue(p1.ranges[0].tokenId != oldTid, "NFT swapped");
        assertTrue(p1.ranges[0].lower != p0.ranges[0].lower, "range moved");
        assertEq(p1.totalRebalances, 1);
        assertEq(p1.outOfRangeSince, 0);
        assertEq(pf.positionOfNft(UP_NFPM, oldTid), 0, "old NFT still in the registry");
        assertEq(pf.positionOfNft(UP_NFPM, p1.ranges[0].tokenId), id, "new NFT not registered");
        uint256[] memory staked = ICLGaugeLike(GAUGE).stakedValues(address(rewAdp));
        assertEq(staked.length, 1); assertEq(staked[0], p1.ranges[0].tokenId, "new NFT not staked");
        assertEq(pf.userPositionCount(alice), 1);
        // withdraw still works on the new NFT
        vm.warp(block.timestamp + 61);
        vm.prank(alice);
        pf.withdraw(id, false);
        assertEq(pf.userPositionCount(alice), 0);
    }

    function test_keeper_gates_paused_removedPool_autoOff_delay() public {
        uint256 id = _deposit(alice, 900, true, address(0));
        Position memory p = pf.getPosition(id);
        _pushPriceBelow(p.ranges[0].lower);
        vm.warp(block.timestamp + 600);
        vm.prank(keeper);
        kf.executeKeeperAction(id, 1);
        vm.prank(keeper);
        vm.expectRevert(KeeperFacet.DelayNotMet.selector);
        kf.executeKeeperAction(id, 2);
        admin.pause();
        vm.prank(keeper);
        vm.expectRevert(Base.Paused.selector);
        kf.executeKeeperAction(id, 2);
        admin.unpause();
        admin.removePool(POOL_ID);
        vm.prank(keeper);
        vm.expectRevert(KeeperFacet.PoolInactive.selector);
        kf.executeKeeperAction(id, 2);
        vm.prank(alice);
        vm.expectRevert(KeeperFacet.PoolInactive.selector);
        kf.manualSnuggle(id);
        admin.addPoolDirect(POOL_ID, POOL, WETH, USDG, uint24(10), int24(10), address(posAdp), address(rewAdp), UP_NFPM);
        vm.prank(alice);
        ff.updateParameters(id, 0, 200, false, true);       // auto off clears tracking and blocks the keeper
        assertEq(pf.getPosition(id).outOfRangeSince, 0);
        vm.prank(keeper);
        vm.expectRevert(Base.NotAuthorized.selector);
        kf.executeKeeperAction(id, 2);
        // the owner's own rebalance still works
        vm.prank(alice);
        kf.manualSnuggle(id);
        assertEq(pf.getPosition(id).totalRebalances, 1);
    }

    function test_withdraw_afterRealSwaps_splitsFees_treasuryAndReferrer() public {
        uint256 id = _deposit(alice, 0, false, bob);           // auto-rebalance off: stays put while bob trades through it
        Position memory p = pf.getPosition(id);
        // trade both ways through the pool so the in-range position earns fees without leaving its band
        vm.deal(bob, 4 ether);
        vm.startPrank(bob);
        IWETHLike(WETH).deposit{value: 3 ether}();
        IERC20Like(WETH).approve(ROUTER, type(uint256).max);
        IERC20Like(USDG).approve(ROUTER, type(uint256).max);
        for (uint256 i; i < 4; ++i) {
            uint256 got = ISwapRouterLike(ROUTER).exactInputSingle(ISwapRouterLike.ExactInputSingleParams(WETH, USDG, int24(10), bob, block.timestamp + 1800, 0.3 ether, 0, 0));
            ISwapRouterLike(ROUTER).exactInputSingle(ISwapRouterLike.ExactInputSingleParams(USDG, WETH, int24(10), bob, block.timestamp + 1800, got, 0, 0));
        }
        vm.stopPrank();
        (, int24 tick,,,,) = ICLPoolLike(POOL).slot0();
        require(tick >= p.ranges[0].lower && tick < p.ranges[0].upper, "fixture: price left the band");
        vm.warp(block.timestamp + 3600);
        // a staked Slipstream position earns emissions, not swap fees: the fee legs at withdraw come from the
        // unstake collect (0 on this exchange) — so the split we can prove here is on the REWARD leg
        uint256 t0 = IERC20Like(UP_TOKEN).balanceOf(treasury); uint256 b0 = IERC20Like(UP_TOKEN).balanceOf(bob);
        vm.prank(alice);
        pf.withdraw(id, false);
        uint256 aliceUp = IERC20Like(UP_TOKEN).balanceOf(alice);
        uint256 treasUp = IERC20Like(UP_TOKEN).balanceOf(treasury) - t0;
        uint256 refUp = IERC20Like(UP_TOKEN).balanceOf(bob) - b0;
        assertGt(aliceUp, 0, "owner got no UP at withdraw");
        uint256 total = aliceUp + treasUp + refUp;
        assertApproxEqRel(treasUp + refUp, (total * 400) / 10000, 0.001e18, "4% of rewards at withdraw");
        assertApproxEqRel(refUp, (total * 100) / 10000, 0.001e18, "referrer's 1%");
        assertEq(IERC20Like(UP_TOKEN).balanceOf(d), 0); assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
    }

    function test_rebalance_compoundingPath_reachesStakingManager() public {
        // autoCompound ON and swap fees present at rebalance time -> the library asks the StakingManager to
        // compound, and the manager reads the V1-shaped positions(tokenId) view from the diamond
        uint256 id = _deposit(alice, 0, true, address(0));
        Position memory p = pf.getPosition(id);
        _pushPriceBelow(p.ranges[0].lower);
        vm.warp(block.timestamp + 600);
        vm.recordLogs();
        vm.startPrank(keeper);
        kf.executeKeeperAction(id, 1);
        kf.executeKeeperAction(id, 2);
        vm.stopPrank();
        // the compat view resolves the NEW NFT to the same position
        (, bytes32 poolId, address owner,, int24 lo, int24 hi,, bool comp,,,,,,,,,) = pf.positions(pf.getPosition(id).ranges[0].tokenId);
        assertEq(owner, alice); assertEq(poolId, POOL_ID); assertTrue(comp); assertTrue(lo < hi);
        assertEq(pf.getPosition(id).totalRebalances, 1);
    }

    function test_hostileReceiver_cannotReenter() public {
        Hostile h = new Hostile(pf, kf);
        _fund(address(h), 0.05 ether, 150e6);
        uint256 id = h.enter(POOL_ID, WETH, USDG, d);
        vm.warp(block.timestamp + 61);
        h.leave(id);                                            // withdraw(id, true): the hook fires on the NFT return
        assertTrue(h.withdrawRefused(), "re-entered withdraw did not hit the reentrancy guard");
        assertTrue(h.snuggleRefused(), "re-entered manualSnuggle did not hit the reentrancy guard");
        assertEq(pf.getPosition(id).owner, address(0));
    }

    /// A position that the gauge refused at deposit time: unstaked, so it EARNS swap fees.
    function _depositUnstaked(address who, bool comp) internal returns (uint256 id) {
        vm.mockCallRevert(address(rewAdp), abi.encodeWithSelector(rewAdp.stakeInGauge.selector), "gauge refused");
        vm.mockCallRevert(address(rewAdp), abi.encodeWithSelector(rewAdp.stake.selector), "gauge refused");
        _fund(who, 0.05 ether, 150e6);
        vm.startPrank(who);
        IERC20Like(WETH).approve(d, type(uint256).max);
        IERC20Like(USDG).approve(d, type(uint256).max);
        id = pf.deposit(POOL_ID, 0.05 ether, 150e6, 200, 0, true, comp, block.timestamp + 600, address(0));
        vm.stopPrank();
        vm.clearMockedCalls();
        require(!rewAdp.isStaked(pf.getPosition(id).ranges[0].tokenId), "fixture: still got staked");
    }

    function _tradeThrough() internal {
        vm.deal(bob, 4 ether);
        vm.startPrank(bob);
        IWETHLike(WETH).deposit{value: 3 ether}();
        IERC20Like(WETH).approve(ROUTER, type(uint256).max);
        IERC20Like(USDG).approve(ROUTER, type(uint256).max);
        for (uint256 i; i < 4; ++i) {
            uint256 got = ISwapRouterLike(ROUTER).exactInputSingle(ISwapRouterLike.ExactInputSingleParams(WETH, USDG, int24(10), bob, block.timestamp + 1800, 0.3 ether, 0, 0));
            ISwapRouterLike(ROUTER).exactInputSingle(ISwapRouterLike.ExactInputSingleParams(USDG, WETH, int24(10), bob, block.timestamp + 1800, got, 0, 0));
        }
        vm.stopPrank();
    }

    function test_rebalance_withRealFees_compoundOff_paysOwner() public {
        uint256 id = _depositUnstaked(alice, false);
        _tradeThrough();                                   // fees accrue to the unstaked, in-range position
        Position memory p = pf.getPosition(id);
        _pushPriceBelow(p.ranges[0].lower);
        vm.warp(block.timestamp + 600);
        uint256 w0 = IERC20Like(WETH).balanceOf(alice); uint256 u0 = IERC20Like(USDG).balanceOf(alice);
        uint256 tw0 = IERC20Like(WETH).balanceOf(treasury); uint256 tu0 = IERC20Like(USDG).balanceOf(treasury);
        vm.startPrank(keeper);
        kf.executeKeeperAction(id, 1);
        kf.executeKeeperAction(id, 2);                     // reaches StakingManager.processFeesForCompounding -> diamond.positions(tokenId)
        vm.stopPrank();
        assertEq(pf.getPosition(id).totalRebalances, 1);
        bool ownerPaid = IERC20Like(WETH).balanceOf(alice) > w0 || IERC20Like(USDG).balanceOf(alice) > u0;
        bool treasuryPaid = IERC20Like(WETH).balanceOf(treasury) > tw0 || IERC20Like(USDG).balanceOf(treasury) > tu0;
        assertTrue(ownerPaid, "compound off: the fee remainder must reach the owner at the rebalance");
        assertTrue(treasuryPaid, "the 4% must reach the treasury");
        assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
    }

    function test_rebalance_withRealFees_compoundOn_keepsInSideLeg() public {
        uint256 id = _depositUnstaked(alice, true);
        _tradeThrough();
        Position memory p = pf.getPosition(id);
        _pushPriceBelow(p.ranges[0].lower);
        vm.warp(block.timestamp + 600);
        uint256 tw0 = IERC20Like(WETH).balanceOf(treasury); uint256 tu0 = IERC20Like(USDG).balanceOf(treasury);
        vm.startPrank(keeper);
        kf.executeKeeperAction(id, 1);
        kf.executeKeeperAction(id, 2);
        vm.stopPrank();
        Position memory q = pf.getPosition(id);
        assertEq(q.totalRebalances, 1);
        assertTrue(q.cumulativeFees0 > 0 || q.cumulativeFees1 > 0, "fees were not accounted");
        assertTrue(IERC20Like(WETH).balanceOf(treasury) > tw0 || IERC20Like(USDG).balanceOf(treasury) > tu0, "4% to the treasury");
        assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
    }

    function test_rebalance_skipped_whenSpotBackInRange() public {
        uint256 id = _deposit(alice, 0, true, address(0));
        Position memory p = pf.getPosition(id);
        uint256 tid = p.ranges[0].tokenId;
        _pushPriceBelow(p.ranges[0].lower);
        vm.warp(block.timestamp + 600);                    // TWAP now out of range
        vm.prank(keeper);
        kf.executeKeeperAction(id, 1);
        // bob buys back into the band in the same block: spot in range, TWAP still out -> the library skips
        vm.startPrank(bob);
        IERC20Like(USDG).approve(ROUTER, type(uint256).max);
        for (uint256 i; i < 30; ++i) {
            (, int24 tick,,,,) = ICLPoolLike(POOL).slot0();
            if (tick >= p.ranges[0].lower) break;
            uint256 bal = IERC20Like(USDG).balanceOf(bob);
            ISwapRouterLike(ROUTER).exactInputSingle(ISwapRouterLike.ExactInputSingleParams(USDG, WETH, int24(10), bob, block.timestamp + 1800, bal / 4, 0, 0));
        }
        vm.stopPrank();
        (, int24 t2,,,,) = ICLPoolLike(POOL).slot0();
        require(t2 >= p.ranges[0].lower && t2 < p.ranges[0].upper, "fixture: could not bring spot back");
        vm.prank(keeper);
        kf.executeKeeperAction(id, 2);
        Position memory q = pf.getPosition(id);
        assertEq(q.ranges[0].tokenId, tid, "skip must keep the NFT");
        assertEq(q.totalRebalances, 0);
        assertTrue(q.outOfRangeSince != 0, "skip leaves tracking on; action 3 clears it");
        assertTrue(rewAdp.isStaked(tid), "skip must re-stake the old NFT");
    }

    function test_stakeRepair_onUnstakedPosition_andRestakeFailed() public {
        uint256 id = _depositUnstaked(alice, true);
        uint256 tid = pf.getPosition(id).ranges[0].tokenId;
        // gauge still refusing: the repair reports it instead of pretending
        vm.mockCallRevert(address(rewAdp), abi.encodeWithSelector(rewAdp.stake.selector), "gauge refused");   // the manager calls stake(tokenId)
        vm.prank(alice);
        vm.expectRevert(RewardsFacet.RestakeFailed.selector);
        rf.stakePosition(id);
        vm.clearMockedCalls();
        vm.prank(alice);
        rf.stakePosition(id);
        assertTrue(rewAdp.isStaked(tid));
    }

    function test_tokenIdCollision_firstCome_contextResolvesTheRebalance() public {
        uint256 id = _deposit(alice, 0, true, address(0));
        uint256 tid = pf.getPosition(id).ranges[0].tokenId;
        // the next mint on this manager gets tid+1; pre-occupy its bare-id index slot as if another
        // manager's NFT with that id were held (find the slot through the compat view's read)
        vm.record();
        pf.positions(tid + 1);
        (bytes32[] memory reads,) = vm.accesses(d);
        bytes32 slot;
        for (uint256 S = 0; S < 64 && slot == 0; S++) {
            bytes32 cand = keccak256(abi.encode(uint256(tid + 1), S));
            for (uint256 i = 0; i < reads.length; i++) if (reads[i] == cand) { slot = cand; break; }
        }
        require(slot != 0, "fixture: tokenToPosition slot not found");
        vm.store(d, slot, bytes32(uint256(777)));
        // the mint goes through (gate review: refusing it blocked the whole venue and was
        // griefable); the bare index keeps its earlier entry, the manager-keyed one is right
        uint256 idB = _deposit(bob, 0, true, address(0));
        uint256 tidB = pf.getPosition(idB).ranges[0].tokenId;
        assertEq(tidB, tid + 1, "fixture: not the colliding id");
        assertEq(pf.positionOfNft(UP_NFPM, tidB), idB, "manager-keyed registry");
        (, , address bareOwner,,,,,,,,,,,,,,) = pf.positions(tidB);
        assertEq(bareOwner, address(0), "outside a diamond call the bare index still says 777 (no such position)");
        // ...and a keeper rebalance of bob's position, whose compounding read goes through the
        // StakingManager and back into positions(tidB), resolves bob's position by context
        Position memory p0 = pf.getPosition(idB);
        _pushPriceBelow(p0.ranges[0].lower);
        vm.warp(block.timestamp + 600);
        vm.startPrank(keeper);
        kf.executeKeeperAction(idB, 1);
        kf.executeKeeperAction(idB, 2);
        vm.stopPrank();
        Position memory p1 = pf.getPosition(idB);
        assertEq(p1.totalRebalances, 1);
        assertEq(p1.owner, bob);
        assertEq(pf.positionOfNft(UP_NFPM, p1.ranges[0].tokenId), idB);
        assertTrue(rewAdp.isStaked(p1.ranges[0].tokenId), "restaked");
    }

    function test_repointRewardAdapter_keepsExits() public {
        uint256 id = _deposit(alice, 0, true, address(0));
        uint256 tid = pf.getPosition(id).ranges[0].tokenId;
        assertTrue(rewAdp.isStaked(tid));
        // the pool's reward adapter is repointed while alice's range sits in the old gauge:
        // V1's standing trap ("repointing bricks exits"); V2 remembers the adapter that holds
        // each range and exits through it (gate review)
        AerodromeRewardAdapter fresh = new AerodromeRewardAdapter(UP_VOTER, UP_NFPM, UP_CL_FACTORY, UP_TOKEN, d, address(sm), treasury);
        admin.updatePoolRewardAdapter(POOL_ID, address(fresh));
        assertFalse(fresh.isStaked(tid));
        uint256 t0 = block.timestamp;
        vm.warp(t0 + 6 hours);
        uint256 up0 = IERC20Like(UP_TOKEN).balanceOf(alice);
        vm.prank(alice);
        uint256 earned = rf.claimStakingRewards(id);      // still finds the gauge through the old adapter
        // gate 2 M-1: the UP is paid (a same-token repoint is a control; the repoint to none below is the regression check)
        assertGt(earned, 0, "emissions accrued");
        assertApproxEqRel(IERC20Like(UP_TOKEN).balanceOf(alice) - up0, earned * 9600 / 10000, 0.001e18, "owner keeps 96% after a repoint");
        assertEq(IERC20Like(UP_TOKEN).balanceOf(d), 0, "no UP left in the diamond");
        uint256 w0 = IERC20Like(WETH).balanceOf(alice);
        vm.prank(alice);
        pf.withdraw(id, false);
        assertTrue(IERC20Like(WETH).balanceOf(alice) > w0, "principal back");
        assertEq(pf.userPositionCount(alice), 0);
        // and with the adapter cleared altogether: exit works AND the UP is paid
        uint256 id2 = _deposit(bob, 0, true, address(0));
        vm.warp(t0 + 12 hours);
        admin.updatePoolRewardAdapter(POOL_ID, address(0));
        uint256 upb = IERC20Like(UP_TOKEN).balanceOf(bob);
        vm.prank(bob);
        pf.withdraw(id2, false);
        assertEq(pf.userPositionCount(bob), 0);
        assertGt(IERC20Like(UP_TOKEN).balanceOf(bob) - upb, 0, "withdraw after a repoint to none pays the UP");
        assertEq(IERC20Like(UP_TOKEN).balanceOf(d), 0, "no UP stranded in the diamond");
    }

    // ---------- gate 2 M-1 (2026-09-17): emissions split through the adapter that paid them ----------

    function _repointedToNone(address who) internal returns (uint256 id, uint256 pending) {
        id = _deposit(who, 0, true, address(0));
        uint256 tid = pf.getPosition(id).ranges[0].tokenId;
        vm.warp(block.timestamp + 6 hours);
        pending = ICLGaugeLike(GAUGE).earned(address(rewAdp), tid);
        assertGt(pending, 0, "fixture: no emissions accrued");
        admin.updatePoolRewardAdapter(POOL_ID, address(0));   // the dead-gauge runbook step
    }

    function test_repointToNone_claimPaysOwner() public {
        (uint256 id,) = _repointedToNone(alice);
        uint256 a0 = IERC20Like(UP_TOKEN).balanceOf(alice); uint256 t0 = IERC20Like(UP_TOKEN).balanceOf(treasury);
        vm.prank(alice);
        uint256 earned = rf.claimStakingRewards(id);
        assertGt(earned, 0);
        assertApproxEqRel(IERC20Like(UP_TOKEN).balanceOf(alice) - a0, earned * 9600 / 10000, 0.001e18, "owner keeps 96%");
        assertGt(IERC20Like(UP_TOKEN).balanceOf(treasury) - t0, 0, "treasury took its fee");
        assertEq(IERC20Like(UP_TOKEN).balanceOf(d), 0, "nothing stranded");
        assertEq(pf.getPosition(id).cumulativeRewards, earned, "cumulativeRewards counted");
    }

    function test_repointToNone_setStakingFalsePaysOwner_andOptsOut() public {
        (uint256 id,) = _repointedToNone(alice);
        uint256 tid = pf.getPosition(id).ranges[0].tokenId;
        uint256 a0 = IERC20Like(UP_TOKEN).balanceOf(alice);
        vm.prank(alice);
        rf.setStaking(id, false);                          // used to revert NoGauge here
        assertFalse(rf.stakingEnabled(id));
        assertFalse(rewAdp.isStaked(tid), "out of the old gauge");
        assertGt(IERC20Like(UP_TOKEN).balanceOf(alice) - a0, 0, "the UP earned so far is paid");
        assertEq(IERC20Like(UP_TOKEN).balanceOf(d), 0, "nothing stranded");
    }

    function test_repointToNone_keeperRecutPaysOwner() public {
        (uint256 id,) = _repointedToNone(alice);
        Position memory p = pf.getPosition(id);
        uint256 a0 = IERC20Like(UP_TOKEN).balanceOf(alice);
        _pushPriceBelow(p.ranges[0].lower);
        vm.warp(block.timestamp + 600);
        vm.startPrank(keeper);
        kf.executeKeeperAction(id, 1);
        kf.executeKeeperAction(id, 2);
        vm.stopPrank();
        Position memory q = pf.getPosition(id);
        assertTrue(q.ranges[0].tokenId != p.ranges[0].tokenId, "re-cut minted a new NFT");
        assertFalse(rewAdp.isStaked(q.ranges[0].tokenId), "no gauge to stake into now");
        assertGt(IERC20Like(UP_TOKEN).balanceOf(alice) - a0, 0, "the re-cut paid the UP through the old adapter");
        assertEq(IERC20Like(UP_TOKEN).balanceOf(d), 0, "nothing stranded");
        assertGt(q.cumulativeRewards, 0);
        // and the position still exits
        vm.prank(alice);
        pf.withdraw(id, false);
        assertEq(pf.userPositionCount(alice), 0);
    }

    function test_replaceCut_keepsPositions() public {
        // rollback proof: a facet replaced under a live position leaves it intact and exitable
        uint256 id = _deposit(alice, 0, true, address(0));
        bytes4[] memory sels = new bytes4[](2);
        sels[0] = V2Deploy.sel("withdraw(uint256,bool)"); sels[1] = V2Deploy.sel("getPosition(uint256)");
        IDiamondCut.FacetCut[] memory cut = new IDiamondCut.FacetCut[](1);
        cut[0] = IDiamondCut.FacetCut(address(new PositionFacet()), IDiamondCut.FacetCutAction.Replace, sels);
        IDiamondCut(d).diamondCut(cut, address(0), "");
        assertEq(pf.getPosition(id).owner, alice);
        vm.warp(block.timestamp + 61);
        vm.prank(alice);
        pf.withdraw(id, false);
        assertEq(pf.userPositionCount(alice), 0);
    }

    function test_manualSnuggle_inRange_reverts() public {
        uint256 id = _deposit(alice, 0, true, address(0));
        vm.prank(alice);
        vm.expectRevert(Base.PositionInRange.selector);
        kf.manualSnuggle(id);
        vm.prank(bob);
        vm.expectRevert(Base.NotPositionOwner.selector);
        kf.manualSnuggle(id);
    }

    // ---- remint: "apply my width now" (decided 2026-09-08) ----

    function test_remint_inRange_appliesTheEditedWidth_centred() public {
        uint256 id = _deposit(alice, 0, true, address(0));
        Position memory p0 = pf.getPosition(id);
        uint256 oldTid = p0.ranges[0].tokenId;
        assertEq(uint256(int256(p0.ranges[0].upper - p0.ranges[0].lower)), 200, "fixture: 200-tick band");
        // the edit alone moves nothing (V1 semantics kept)
        vm.prank(alice);
        ff.updateParameters(id, 0, 100, true, true);
        Position memory p1 = pf.getPosition(id);
        assertEq(p1.rangeWidthBps, 100);
        assertEq(p1.ranges[0].tokenId, oldTid, "an edit must not move liquidity");
        // gates
        vm.prank(bob);
        vm.expectRevert(Base.NotPositionOwner.selector);
        kf.remint(id);
        vm.prank(alice);
        vm.expectRevert(PositionBase.MinimumHoldTimeNotMet.selector);   // the deposit's one-minute hold
        kf.remint(id);
        vm.warp(block.timestamp + 61);
        admin.pause();
        vm.prank(alice);
        vm.expectRevert();
        kf.remint(id);
        admin.unpause();
        // the re-mint
        uint256 w0 = IERC20Like(WETH).balanceOf(alice); uint256 u0 = IERC20Like(USDG).balanceOf(alice);
        vm.prank(alice);
        kf.remint(id);
        Position memory p2 = pf.getPosition(id);
        (, int24 tick,,,,) = ICLPoolLike(POOL).slot0();
        assertTrue(p2.ranges[0].tokenId != oldTid, "NFT swapped");
        assertEq(uint256(int256(p2.ranges[0].upper - p2.ranges[0].lower)), 100, "new band is the edited width");
        assertTrue(p2.ranges[0].lower <= tick && tick < p2.ranges[0].upper, "centred on the price");
        assertEq(p2.totalRebalances, 1, "counts as a rebalance");
        assertEq(pf.positionOfNft(UP_NFPM, oldTid), 0, "old NFT unregistered");
        assertEq(pf.positionOfNft(UP_NFPM, p2.ranges[0].tokenId), id, "new NFT registered");
        assertTrue(rewAdp.isStaked(p2.ranges[0].tokenId), "new NFT staked");
        // the side the narrower band could not hold came back to the owner (a narrower
        // centred band wants a different ratio, so one side is always left over), nothing
        // stranded, and the new NFT holds both tokens (two-sided, not a snuggle)
        uint256 refund = (IERC20Like(WETH).balanceOf(alice) - w0) + (IERC20Like(USDG).balanceOf(alice) - u0);
        assertTrue(refund > 0, "no refund: the mint used both sides exactly, which a width change cannot do");
        assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
        (,,,,, uint128 liq) = posAdp.getPosition(p2.ranges[0].tokenId);
        assertTrue(liq > 0, "liquidity minted");
        // withdraw still works afterwards
        vm.warp(block.timestamp + 61);
        vm.prank(alice);
        pf.withdraw(id, false);
        assertEq(pf.userPositionCount(alice), 0);
    }

    function test_remint_outOfRange_isTheSnuggle() public {
        uint256 id = _deposit(alice, 0, true, address(0));
        Position memory p0 = pf.getPosition(id);
        _pushPriceBelow(p0.ranges[0].lower);
        vm.warp(block.timestamp + 600);
        vm.prank(alice);
        kf.remint(id);
        Position memory p1 = pf.getPosition(id);
        assertTrue(p1.ranges[0].tokenId != p0.ranges[0].tokenId, "NFT swapped");
        // the snuggle parks the band against the price at the configured width
        assertTrue(p1.ranges[0].lower < p0.ranges[0].lower, "band moved down to the price");
        assertEq(uint256(int256(p1.ranges[0].upper - p1.ranges[0].lower)), 200, "configured width kept");
        assertEq(p1.totalRebalances, 1);
    }

    function test_remint_refusesSpotOutsideTheNewBand() public {
        uint256 id = _deposit(alice, 0, true, address(0));
        vm.warp(block.timestamp + 61);
        vm.prank(alice);
        ff.updateParameters(id, 0, 100, true, true);        // ±50 ticks around the TWAP
        (, int24 spot,,,,) = ICLPoolLike(POOL).slot0();
        // a TWAP 80 ticks away passes the divergence bound (10 x spacing) but the pool
        // would mint at spot, outside the centred band: refused, nothing moves
        vm.mockCall(address(posAdp), abi.encodeWithSelector(posAdp.getTWAPTick.selector), abi.encode(int24(spot + 80)));
        uint256 tid = pf.getPosition(id).ranges[0].tokenId;
        vm.prank(alice);
        vm.expectRevert(SnuggleRebalanceLib.TWAPSpotDivergence.selector);
        kf.remint(id);
        vm.clearMockedCalls();
        assertEq(pf.getPosition(id).ranges[0].tokenId, tid, "nothing moved");
    }

    function test_remint_unstakedPosition_restakes() public {
        uint256 id = _depositUnstaked(alice, true);
        vm.clearMockedCalls();
        vm.warp(block.timestamp + 61);
        vm.prank(alice);
        kf.remint(id);
        uint256 tid = pf.getPosition(id).ranges[0].tokenId;
        assertTrue(rewAdp.isStaked(tid), "remint restakes a position that was earning fees unstaked");
    }

    function test_remint_gates_removedPool() public {
        uint256 id = _deposit(alice, 0, true, address(0));
        admin.removePool(POOL_ID);
        vm.prank(alice);
        vm.expectRevert(KeeperFacet.PoolInactive.selector);
        kf.remint(id);
    }

    function test_claim_pays_user_minus_4pct_andReferrer() public {
        uint256 id = _deposit(alice, 0, true, bob);
        uint256 tid = pf.getPosition(id).ranges[0].tokenId;
        vm.warp(block.timestamp + 3600);
        uint256 pending = ICLGaugeLike(GAUGE).earned(address(rewAdp), tid);
        assertGt(pending, 0);
        uint256 t0 = IERC20Like(UP_TOKEN).balanceOf(treasury); uint256 b0 = IERC20Like(UP_TOKEN).balanceOf(bob);
        vm.prank(alice);
        uint256 earned = rf.claimStakingRewards(id);
        uint256 aliceUp = IERC20Like(UP_TOKEN).balanceOf(alice);
        uint256 treasUp = IERC20Like(UP_TOKEN).balanceOf(treasury) - t0;
        uint256 refUp = IERC20Like(UP_TOKEN).balanceOf(bob) - b0;
        assertGt(aliceUp, 0); assertGt(earned, 0);
        assertApproxEqRel(aliceUp, (earned * 9600) / 10000, 0.001e18, "user keeps 96%");
        // fee = 4% of earned, of which the referral share (1% of earnings) goes to the referrer
        assertApproxEqRel(treasUp + refUp, (earned * 400) / 10000, 0.001e18, "fee is 4%");
        assertApproxEqRel(refUp, (earned * 100) / 10000, 0.001e18, "referrer gets the 1% share");
        assertEq(pf.getPosition(id).cumulativeRewards, uint128(earned));
        // harvest is the wrong tool for a staked position; unstaked-only ranges use it
        vm.prank(alice);
        vm.expectRevert(RewardsFacet.UseClaimStakingRewards.selector);
        rf.harvest(id);
    }

    function test_stakeRepair_gates() public {
        uint256 id = _deposit(alice, 0, true, address(0));
        vm.prank(bob);
        vm.expectRevert(Base.NotPositionOwner.selector);
        rf.stakePosition(id);
        vm.prank(alice);
        vm.expectRevert(RewardsFacet.AlreadyInGauge.selector);
        rf.stakePosition(id);
        // the operator (admin satellite = this) reaches the same gate, so it may repair on the owner's behalf
        vm.expectRevert(RewardsFacet.AlreadyInGauge.selector);
        rf.stakePosition(id);
        vm.expectRevert(Base.PositionDoesNotExist.selector);
        rf.stakePosition(999);
    }

    function test_increaseLiquidity_roundTripsGauge_andRefunds() public {
        uint256 id = _deposit(alice, 0, true, address(0));
        uint256 tid = pf.getPosition(id).ranges[0].tokenId;
        _fund(alice, 0.02 ether, 60e6);
        uint256 w0 = IERC20Like(WETH).balanceOf(alice); uint256 u0 = IERC20Like(USDG).balanceOf(alice);
        vm.prank(bob);
        vm.expectRevert(Base.NotPositionOwner.selector);
        ff.increaseLiquidity(id, 0.02 ether, 60e6, block.timestamp + 600);
        vm.prank(alice);
        uint128 liq = ff.increaseLiquidity(id, 0.02 ether, 60e6, block.timestamp + 600);
        assertGt(liq, 0);
        assertTrue(rewAdp.isStaked(tid), "not re-staked after the add");
        assertTrue(IERC20Like(WETH).balanceOf(alice) < w0 || IERC20Like(USDG).balanceOf(alice) < u0, "nothing was pulled");
        assertEq(IERC20Like(WETH).balanceOf(d), 0); assertEq(IERC20Like(USDG).balanceOf(d), 0);
        vm.prank(alice);
        vm.expectRevert(FundsFacet.Expired.selector);
        ff.increaseLiquidity(id, 1, 1, block.timestamp - 1);
    }

    // ---------- the emissions-or-fees choice (2026-09-16) ----------

    function _depositChoosingFees(address who) internal returns (uint256 id) {
        _fund(who, 0.05 ether, 150e6);
        vm.startPrank(who);
        IERC20Like(WETH).approve(d, type(uint256).max);
        IERC20Like(USDG).approve(d, type(uint256).max);
        id = pf.deposit(POOL_ID, 0.05 ether, 150e6, 200, 0, true, false, block.timestamp + 600, address(0), false);
        vm.stopPrank();
    }

    function test_choice_feesAtDeposit_staysUnstakedThroughRecut_andHarvests() public {
        uint256 id = _depositChoosingFees(alice);
        uint256 tid = pf.getPosition(id).ranges[0].tokenId;
        assertFalse(rewAdp.isStaked(tid), "chose fees: must not be in the gauge");
        assertFalse(rf.stakingEnabled(id));
        assertEq(ICLGaugeLike(GAUGE).stakedValues(address(rewAdp)).length, 0, "nothing of ours in the gauge");
        _tradeThrough();
        uint256 u0 = IERC20Like(USDG).balanceOf(alice); uint256 w0 = IERC20Like(WETH).balanceOf(alice);
        vm.prank(alice);
        rf.harvest(id);                                    // the fee-lane path, on a gauged pool by choice
        assertTrue(IERC20Like(USDG).balanceOf(alice) > u0 || IERC20Like(WETH).balanceOf(alice) > w0, "harvest paid the owner");
        // a keeper re-cut keeps the choice
        Position memory p = pf.getPosition(id);
        _pushPriceBelow(p.ranges[0].lower);
        vm.warp(block.timestamp + 600);
        vm.startPrank(keeper);
        kf.executeKeeperAction(id, 1);
        kf.executeKeeperAction(id, 2);
        vm.stopPrank();
        uint256 tid2 = pf.getPosition(id).ranges[0].tokenId;
        assertTrue(tid2 != tid, "re-cut minted a new NFT");
        assertFalse(rewAdp.isStaked(tid2), "the new NFT must stay out of the gauge");
        assertFalse(rf.stakingEnabled(id));
        // add funds keeps it out too
        _fund(alice, 0.02 ether, 60e6);
        vm.prank(alice);
        ff.increaseLiquidity(id, 0.02 ether, 60e6, block.timestamp + 600);
        assertFalse(rewAdp.isStaked(tid2), "add funds must not stake an opted-out position");
        // and withdraw still works
        vm.warp(block.timestamp + 61);
        vm.prank(alice);
        pf.withdraw(id, false);
        assertEq(pf.userPositionCount(alice), 0);
    }

    function test_choice_singleSidedChoosingFees_staysOutOfGauge() public {
        _fund(alice, 0, 300e6);
        vm.startPrank(alice);
        IERC20Like(USDG).approve(d, type(uint256).max);
        uint256 id = pf.depositSingleSided(POOL_ID, USDG, 300e6, 200, 900, false, true, block.timestamp + 600, address(0), false);
        vm.stopPrank();
        uint256 tid = pf.getPosition(id).ranges[0].tokenId;
        assertFalse(rewAdp.isStaked(tid), "chose fees: must not be in the gauge");
        assertFalse(rf.stakingEnabled(id));
        // and the plain one-token call still stakes
        _fund(alice, 0, 300e6);
        vm.prank(alice);
        uint256 id2 = pf.depositSingleSided(POOL_ID, USDG, 300e6, 200, 900, false, true, block.timestamp + 600, address(0));
        assertTrue(rewAdp.isStaked(pf.getPosition(id2).ranges[0].tokenId), "default stakes");
        assertTrue(rf.stakingEnabled(id2));
    }

    function test_choice_setStakingFalse_leavesGauge_thenTrue_returns() public {
        uint256 id = _deposit(alice, 0, true, address(0));
        uint256 tid = pf.getPosition(id).ranges[0].tokenId;
        assertTrue(rewAdp.isStaked(tid), "default deposit stakes");
        assertTrue(rf.stakingEnabled(id));
        vm.warp(block.timestamp + 3600);                   // emissions accrue in the gauge
        vm.prank(bob);
        vm.expectRevert(Base.NotPositionOwner.selector);
        rf.setStaking(id, false);
        vm.prank(alice);
        rf.setStaking(id, false);
        assertFalse(rewAdp.isStaked(tid), "setStaking(false) must unstake now");
        assertFalse(rf.stakingEnabled(id));
        assertEq(ICLGaugeLike(GAUGE).stakedValues(address(rewAdp)).length, 0);
        // a re-cut after the switch stays out
        Position memory p = pf.getPosition(id);
        _pushPriceBelow(p.ranges[0].lower);
        vm.warp(block.timestamp + 600);
        vm.startPrank(keeper);
        kf.executeKeeperAction(id, 1);
        kf.executeKeeperAction(id, 2);
        vm.stopPrank();
        uint256 tid2 = pf.getPosition(id).ranges[0].tokenId;
        assertFalse(rewAdp.isStaked(tid2), "re-cut after opting out must stay unstaked");
        // back in
        vm.prank(alice);
        rf.setStaking(id, true);
        assertTrue(rewAdp.isStaked(tid2), "setStaking(true) must stake now");
        assertTrue(rf.stakingEnabled(id));
        vm.prank(alice);
        vm.expectRevert(RewardsFacet.AlreadyInGauge.selector);
        rf.stakePosition(id);
    }

    function test_choice_stakePosition_isTheEmissionsChoice() public {
        uint256 id = _depositChoosingFees(alice);
        assertFalse(rf.stakingEnabled(id));
        vm.prank(alice);
        rf.stakePosition(id);
        assertTrue(rf.stakingEnabled(id), "an explicit stake opts back in");
        assertTrue(rewAdp.isStaked(pf.getPosition(id).ranges[0].tokenId));
    }

    function test_choice_skippedRecut_doesNotRestake() public {
        uint256 id = _depositChoosingFees(alice);
        Position memory p = pf.getPosition(id);
        uint256 tid = p.ranges[0].tokenId;
        _pushPriceBelow(p.ranges[0].lower);
        vm.warp(block.timestamp + 600);                    // TWAP out of range
        vm.prank(keeper);
        kf.executeKeeperAction(id, 1);
        // bob buys back into the band: spot in range, TWAP still out -> the library skips the re-cut
        vm.startPrank(bob);
        IERC20Like(USDG).approve(ROUTER, type(uint256).max);
        for (uint256 i; i < 30; ++i) {
            (, int24 tick,,,,) = ICLPoolLike(POOL).slot0();
            if (tick >= p.ranges[0].lower) break;
            uint256 bal = IERC20Like(USDG).balanceOf(bob);
            ISwapRouterLike(ROUTER).exactInputSingle(ISwapRouterLike.ExactInputSingleParams(USDG, WETH, int24(10), bob, block.timestamp + 1800, bal / 4, 0, 0));
        }
        vm.stopPrank();
        (, int24 t2,,,,) = ICLPoolLike(POOL).slot0();
        require(t2 >= p.ranges[0].lower && t2 < p.ranges[0].upper, "fixture: could not bring spot back");
        vm.prank(keeper);
        kf.executeKeeperAction(id, 2);
        Position memory q = pf.getPosition(id);
        assertEq(q.ranges[0].tokenId, tid, "skip must keep the NFT");
        assertEq(q.totalRebalances, 0);
        assertFalse(rewAdp.isStaked(tid), "a skipped re-cut must NOT re-stake an opted-out position");
        assertEq(ICLGaugeLike(GAUGE).stakedValues(address(rewAdp)).length, 0);
    }

    function test_choice_setStakingFalse_paysAccruedUp_thenHarvests_andClaimReverts() public {
        uint256 id = _deposit(alice, 0, true, address(0));
        vm.warp(block.timestamp + 6 hours);                // UP accrues in the gauge
        uint256 up0 = IERC20Like(UP_TOKEN).balanceOf(alice);
        vm.prank(alice);
        rf.setStaking(id, false);
        assertTrue(IERC20Like(UP_TOKEN).balanceOf(alice) > up0, "the UP earned before the switch must reach the owner");
        assertTrue(pf.getPosition(id).cumulativeRewards > 0);
        _tradeThrough();
        uint256 u0 = IERC20Like(USDG).balanceOf(alice); uint256 w0 = IERC20Like(WETH).balanceOf(alice);
        vm.prank(alice);
        rf.harvest(id);
        assertTrue(IERC20Like(USDG).balanceOf(alice) > u0 || IERC20Like(WETH).balanceOf(alice) > w0, "fees now go to the owner");
        vm.prank(alice);
        vm.expectRevert(RewardsFacet.NotStaked.selector);
        rf.claimStakingRewards(id);
    }

    function test_choice_setStakingFalse_refusingGauge_reverts() public {
        uint256 id = _deposit(alice, 0, true, address(0));
        vm.mockCallRevert(address(rewAdp), abi.encodeWithSelector(rewAdp.unstake.selector), "gauge refused");
        vm.prank(alice);
        vm.expectRevert(RewardsFacet.UnstakeFailed.selector);
        rf.setStaking(id, false);
        vm.clearMockedCalls();
        assertTrue(rf.stakingEnabled(id), "the choice is not recorded while a range is still in the gauge");
        assertTrue(rewAdp.isStaked(pf.getPosition(id).ranges[0].tokenId));
    }


}


/// A position owner whose ERC721 hook tries to re-enter the diamond during its own withdraw.
contract Hostile {
    PositionFacet immutable pf; KeeperFacet immutable kf;
    // one flag per re-entered function: a guard dropped from only one of them must still fail
    // the test (ultrareview 2026-10-04)
    uint256 public id; bool public withdrawRefused; bool public snuggleRefused;
    constructor(PositionFacet _pf, KeeperFacet _kf) { pf = _pf; kf = _kf; }
    function enter(bytes32 poolId, address weth, address usdg, address d) external returns (uint256) {
        IERC20Like(weth).approve(d, type(uint256).max); IERC20Like(usdg).approve(d, type(uint256).max);
        id = pf.deposit(poolId, 0.05 ether, 150e6, 200, 0, true, true, block.timestamp + 600, address(0));
        return id;
    }
    function leave(uint256 _id) external { pf.withdraw(_id, true); }
    function onERC721Received(address, address, uint256, bytes calldata) external returns (bytes4) {
        // the position is already deleted; any mutator must be refused by the shared guard
        try pf.withdraw(id, false) { } catch (bytes memory r) { if (bytes4(r) == Base.Reentrancy.selector) withdrawRefused = true; }
        try kf.manualSnuggle(id) { } catch (bytes memory r) { if (bytes4(r) == Base.Reentrancy.selector) snuggleRefused = true; }
        return this.onERC721Received.selector;
    }
}
