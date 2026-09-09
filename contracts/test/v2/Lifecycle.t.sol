// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import { AdminFacet } from "../../src/v2/facets/AdminFacet.sol";
import { PositionFacet } from "../../src/v2/facets/PositionFacet.sol";
import { PositionBase } from "../../src/v2/PositionBase.sol";
import { Base } from "../../src/v2/Base.sol";
import { Position, Strategy } from "../../src/v2/AppStorage.sol";
import { StakingManager } from "../../src/StakingManager.sol";
import { FeeTransferHelper } from "../../src/FeeTransferHelper.sol";
import { AerodromePositionAdapter } from "../../src/adapters/AerodromePositionAdapter.sol";
import { AerodromeRewardAdapter } from "../../src/adapters/AerodromeRewardAdapter.sol";
import { V2Deploy } from "./V2Deploy.sol";

interface IERC20Like {
    function balanceOf(address) external view returns (uint256);
    function transfer(address, uint256) external returns (bool);
    function approve(address, uint256) external returns (bool);
}
interface IERC721Like { function ownerOf(uint256) external view returns (address); }
interface IERC721Safe { function safeTransferFrom(address, address, uint256) external; }

/// @notice V2 on live chain state: the diamond with its OWN staking manager, adapters
///         and fee helper (all three bind to the vault by immutable, so V2 gets fresh
///         instances of the same code), deposit -> stake -> withdraw on the hub pool.
contract V2LifecycleTest is Test {
    address constant UP_NFPM = 0x07F44c47743A2f36414A82b9F558ECFCf0EEdCEf;
    address constant UP_CL_FACTORY = 0x1ac9dB4a2608ba45D6127B1737949b51Bb54B7F3;
    address constant UP_VOTER = 0x7F749fDD351C1Ceed82d76d7699CB631Eb8332a7;
    address constant UP_TOKEN = 0x57C0E45cB534413D1C20A4240955d6bB250BB4F1;
    address constant POOL = 0x16679e2ac1A798865eCf1c1639e67693ddB1C220;
    address constant WETH = 0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73;
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address constant GAUGE = 0xC39791dF403a77E8Fb0f614d60eD96f790b69343;
    bytes32 constant POOL_ID = keccak256("up:WETH/USDG");
    address constant KEEPER = 0x99b984C51aA3dA43D909FAe251538298Ec4cBa1b;

    address treasury = makeAddr("treasury");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    V2Deploy.Out o;
    AdminFacet admin; PositionFacet pf;
    StakingManager sm; FeeTransferHelper fth; AerodromePositionAdapter posAdp; AerodromeRewardAdapter rewAdp;

    function setUp() public {
        address[] memory pms = new address[](1); pms[0] = UP_NFPM;
        o = V2Deploy.deploy(address(this), treasury, KEEPER, address(this), address(0), pms);
        address d = address(o.diamond);
        admin = AdminFacet(d);
        V2Deploy.addPositionFacet(o.diamond);
        pf = PositionFacet(d);
        // V2's own graph, bound to the diamond
        sm = new StakingManager(d);
        posAdp = new AerodromePositionAdapter(UP_NFPM, UP_CL_FACTORY, d);
        rewAdp = new AerodromeRewardAdapter(UP_VOTER, UP_NFPM, UP_CL_FACTORY, UP_TOKEN, d, address(sm), treasury);
        fth = new FeeTransferHelper(d, address(sm), POOL, UP_NFPM, int24(10));
        admin.setStakingManager(address(sm));
        sm.setFeeTransferHelper(address(fth));        // gated on vault.owner() == this
        rewAdp.validatePool(POOL);
        admin.addPoolDirect(POOL_ID, POOL, WETH, USDG, uint24(10), int24(10), address(posAdp), address(rewAdp), UP_NFPM);
        admin.addPoolDirect(keccak256("phantom:feeHelper:WETH/USDG"), POOL, WETH, USDG, uint24(10), int24(10), address(fth), address(0), UP_NFPM);
    }

    function _fund(address who, uint256 w, uint256 u) internal {
        vm.startPrank(POOL);
        if (w > 0) IERC20Like(WETH).transfer(who, w);
        if (u > 0) IERC20Like(USDG).transfer(who, u);
        vm.stopPrank();
    }

    function _deposit(address who, bool autoSnuggle, address ref) internal returns (uint256 id) {
        _fund(who, 0.05 ether, 150e6);
        vm.startPrank(who);
        IERC20Like(WETH).approve(address(o.diamond), type(uint256).max);
        IERC20Like(USDG).approve(address(o.diamond), type(uint256).max);
        id = pf.deposit(POOL_ID, 0.05 ether, 150e6, 200, 900, autoSnuggle, true, block.timestamp + 600, ref);
        vm.stopPrank();
    }

    function test_deposit_creates_v2Position_andStakes() public {
        uint256 id = _deposit(alice, true, address(0));
        assertEq(id, 1);
        Position memory p = pf.getPosition(id);
        assertEq(p.owner, alice);
        assertEq(p.poolId, POOL_ID);
        assertTrue(p.strategy == Strategy.Spot);
        assertEq(p.ranges.length, 1);
        assertEq(p.ranges[0].weightBps, 10_000);
        assertTrue(p.ranges[0].lower < p.ranges[0].upper);
        uint256 tid = p.ranges[0].tokenId;
        assertTrue(tid != 0);
        assertEq(pf.positionOfNft(UP_NFPM, tid), id);
        assertEq(pf.userPositionCount(alice), 1);
        assertEq(admin.totalPositions(), 1);
        assertTrue(rewAdp.isStaked(tid), "deposit did not stake");
        assertEq(IERC721Like(UP_NFPM).ownerOf(tid), GAUGE, "gauge does not hold the NFT");
        // leftovers refunded, none stranded in the diamond
        assertEq(IERC20Like(WETH).balanceOf(address(o.diamond)), 0);
        assertEq(IERC20Like(USDG).balanceOf(address(o.diamond)), 0);
    }

    function test_withdraw_returnsFunds_evenPaused_andCleansRegistry() public {
        uint256 id = _deposit(alice, true, address(0));
        uint256 tid = pf.getPosition(id).ranges[0].tokenId;
        vm.warp(block.timestamp + 3600);
        admin.pause();                                   // exits never depend on the operator
        uint256 w0 = IERC20Like(WETH).balanceOf(alice); uint256 u0 = IERC20Like(USDG).balanceOf(alice);
        vm.prank(alice);
        pf.withdraw(id, false);
        assertTrue(IERC20Like(WETH).balanceOf(alice) > w0 || IERC20Like(USDG).balanceOf(alice) > u0, "nothing came back");
        assertEq(pf.userPositionCount(alice), 0);
        assertEq(pf.getPosition(id).owner, address(0));
        assertEq(pf.positionOfNft(UP_NFPM, tid), 0);
        assertEq(admin.totalPositions(), 0);
        assertFalse(rewAdp.isStaked(tid));
        assertEq(IERC20Like(WETH).balanceOf(address(o.diamond)), 0);
        assertEq(IERC20Like(USDG).balanceOf(address(o.diamond)), 0);
    }

    function test_withdraw_returningNft() public {
        uint256 id = _deposit(alice, true, address(0));
        uint256 tid = pf.getPosition(id).ranges[0].tokenId;
        vm.warp(block.timestamp + 61);
        vm.prank(alice);
        pf.withdraw(id, true);
        assertEq(IERC721Like(UP_NFPM).ownerOf(tid), alice);
    }

    function test_guards() public {
        uint256 id = _deposit(alice, true, address(0));
        vm.prank(bob);
        vm.expectRevert(Base.NotPositionOwner.selector);
        pf.withdraw(id, false);
        vm.prank(alice);
        vm.expectRevert(PositionBase.MinimumHoldTimeNotMet.selector);
        pf.withdraw(id, false);
        // deposits stop under pause and on a removed pool; the deadline bites
        admin.pause();
        _fund(bob, 0.05 ether, 150e6);
        vm.startPrank(bob);
        IERC20Like(WETH).approve(address(o.diamond), type(uint256).max);
        IERC20Like(USDG).approve(address(o.diamond), type(uint256).max);
        vm.expectRevert(Base.Paused.selector);
        pf.deposit(POOL_ID, 0.05 ether, 150e6, 200, 900, true, true, block.timestamp + 600, address(0));
        vm.stopPrank();
        admin.unpause();
        admin.removePool(POOL_ID);
        vm.prank(bob);
        vm.expectRevert(Base.PoolNotApproved.selector);
        pf.deposit(POOL_ID, 0.05 ether, 150e6, 200, 900, true, true, block.timestamp + 600, address(0));
        admin.addPoolDirect(POOL_ID, POOL, WETH, USDG, uint24(10), int24(10), address(posAdp), address(rewAdp), UP_NFPM);
        vm.prank(bob);
        vm.expectRevert(PositionBase.DeadlineExpired.selector);
        pf.deposit(POOL_ID, 0.05 ether, 150e6, 200, 900, true, true, block.timestamp - 1, address(0));
        vm.prank(bob);
        vm.expectRevert(PositionBase.CannotReferSelf.selector);
        pf.deposit(POOL_ID, 0.05 ether, 150e6, 200, 900, true, true, block.timestamp + 600, bob);
    }

    function test_singleSided_deposit_andReferrer() public {
        _fund(alice, 0, 300e6);
        vm.startPrank(alice);
        IERC20Like(USDG).approve(address(o.diamond), type(uint256).max);
        uint256 id = pf.depositSingleSided(POOL_ID, USDG, 300e6, 200, 900, true, true, block.timestamp + 600, bob);
        vm.stopPrank();
        Position memory p = pf.getPosition(id);
        assertEq(p.ranges.length, 1);
        assertTrue(rewAdp.isStaked(p.ranges[0].tokenId));
        assertEq(admin.referrer(alice), bob);
        vm.prank(alice);
        vm.expectRevert(PositionFacet.TokenNotInPool.selector);
        pf.depositSingleSided(POOL_ID, UP_TOKEN, 1e18, 200, 900, true, true, block.timestamp + 600, address(0));
    }

    function test_twoUsers_swapAndPopRemoval() public {
        uint256 a1 = _deposit(alice, true, address(0));
        uint256 a2 = _deposit(alice, false, address(0));
        uint256 b1 = _deposit(bob, true, address(0));
        assertEq(pf.userPositionCount(alice), 2);
        vm.warp(block.timestamp + 61);
        vm.prank(alice);
        pf.withdraw(a1, false);                          // removes the FIRST of two: swap-and-pop path
        uint256[] memory rest = pf.userPositions(alice);
        assertEq(rest.length, 1); assertEq(rest[0], a2);
        assertEq(pf.getPosition(a2).owner, alice);
        assertEq(pf.getPosition(b1).owner, bob);
        assertEq(admin.totalPositions(), 2);
        // the second position still withdraws cleanly after the swap
        vm.prank(alice);
        pf.withdraw(a2, false);
        assertEq(pf.userPositionCount(alice), 0);
    }

    function test_rescueERC721_refusesRegisteredNft_rescuesOrphan() public {
        uint256 id = _deposit(alice, true, address(0));
        uint256 tid = pf.getPosition(id).ranges[0].tokenId;
        vm.expectRevert(Base.NotAuthorized.selector);
        admin.rescueERC721(UP_NFPM, tid, address(this));
        // an NFT handed to the diamond outside a deposit is an orphan: receiver accepts a listed manager, rescue returns it
        vm.warp(block.timestamp + 61);
        vm.prank(alice);
        pf.withdraw(id, true);
        vm.prank(alice);
        IERC721Safe(UP_NFPM).safeTransferFrom(alice, address(o.diamond), tid);
        assertEq(IERC721Like(UP_NFPM).ownerOf(tid), address(o.diamond));
        admin.rescueERC721(UP_NFPM, tid, alice);
        assertEq(IERC721Like(UP_NFPM).ownerOf(tid), alice);
    }

    function test_receiver_refusesUnlistedManager() public {
        vm.prank(address(0xBAD1));
        vm.expectRevert(Base.PositionManagerNotAllowed.selector);
        pf.onERC721Received(address(0), address(0), 1, "");
    }
}
