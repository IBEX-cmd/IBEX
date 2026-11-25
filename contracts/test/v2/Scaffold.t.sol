// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import { AdminFacet } from "../../src/v2/facets/AdminFacet.sol";
import { Base } from "../../src/v2/Base.sol";
import { OwnershipTwoStepFacet } from "../../src/v2/facets/OwnershipTwoStepFacet.sol";
import { IbexV2Init } from "../../src/v2/IbexV2Init.sol";
import { IPositionAdapter } from "../../src/interfaces/IPositionAdapter.sol";
import { IRewardAdapter } from "../../src/interfaces/IRewardAdapter.sol";
import { IDiamondLoupe } from "../../src/v2/diamond/interfaces/IDiamondLoupe.sol";
import { IDiamondCut } from "../../src/v2/diamond/interfaces/IDiamondCut.sol";
import { IERC165 as IERC165Diamond } from "../../src/v2/diamond/interfaces/IERC165.sol";
import { V2Deploy } from "./V2Deploy.sol";
import { StakingManager } from "../../src/StakingManager.sol";
import { FeeTransferHelper } from "../../src/FeeTransferHelper.sol";
import { AerodromePositionAdapter } from "../../src/adapters/AerodromePositionAdapter.sol";
import { AerodromeRewardAdapter } from "../../src/adapters/AerodromeRewardAdapter.sol";

interface IV1Pools {
    function approvedPools(bytes32) external view returns (address, address, address, uint24, int24, bool, IPositionAdapter, IRewardAdapter);
}
interface IERC721Ops { function isApprovedForAll(address, address) external view returns (bool); }
interface IERC20Allow { function allowance(address, address) external view returns (uint256); }

/// @notice IBEX V2 scaffold on the forked chain: the diamond deploys, initialises with
///         the live config, lists the live hub pool through the V1-shaped admin surface
///         (this test plays the satellite), and hands ownership over two-step the way
///         the satellite handovers do.
contract V2ScaffoldTest is Test {
    address constant V1 = 0xa5D95aF71BBA66b1f3B31DB657b5fA76F9c5f8Ed;
    address constant OPS = 0x3A038fFBcEf2DAa08cc0e7146A37D24C3FbeF39c;
    address constant KEEPER = 0x99b984C51aA3dA43D909FAe251538298Ec4cBa1b;
    address constant SM = 0xe1eb68a9203928d4Cf88aC4BE03EE894D0e6dDb8;
    address constant UP_NFPM = 0x07F44c47743A2f36414A82b9F558ECFCf0EEdCEf;
    address constant UNI_NFPM = 0x73991a25C818Bf1f1128dEAaB1492D45638DE0D3;
    address constant SAT_V6 = 0x0D82A65fB3436Cb9692D777452e102788ffA8c68;
    bytes32 constant UP_ID = keccak256("up:WETH/USDG");
    address constant UP_CL_FACTORY = 0x1ac9dB4a2608ba45D6127B1737949b51Bb54B7F3;
    address constant UP_VOTER = 0x7F749fDD351C1Ceed82d76d7699CB631Eb8332a7;
    address constant UP_TOKEN = 0x57C0E45cB534413D1C20A4240955d6bB250BB4F1;
    address v1PosAdp; address v1RewAdp;   // V1's live adapters: bound to V1, refused by the diamond

    V2Deploy.Out o;
    AdminFacet admin;   // the diamond, typed
    address pool; address t0; address t1; uint24 fee; int24 ts; address posAdp; address rewAdp;

    function setUp() public {
        address[] memory pms = new address[](2); pms[0] = UP_NFPM; pms[1] = UNI_NFPM;
        o = V2Deploy.deploy(address(this), OPS, KEEPER, address(this), SM, pms);
        admin = AdminFacet(address(o.diamond));
        IPositionAdapter pa; IRewardAdapter ra;
        (pool, t0, t1, fee, ts,, pa, ra) = IV1Pools(V1).approvedPools(UP_ID);
        require(pool != address(0), "fork: hub pool missing on V1");
        v1PosAdp = address(pa); v1RewAdp = address(ra);
        // every adapter binds to ONE vault and the listing checks it (gate review 2026-09-09):
        // the scaffold lists the live pool through adapters bound to this diamond
        address d = address(o.diamond);
        posAdp = address(new AerodromePositionAdapter(UP_NFPM, UP_CL_FACTORY, d));
        rewAdp = address(new AerodromeRewardAdapter(UP_VOTER, UP_NFPM, UP_CL_FACTORY, UP_TOKEN, d, SM, OPS));
    }

    function test_listing_refusesWhatWouldBrickExits() public {
        // V1's adapters answer to V1's vault
        vm.expectRevert(Base.ListingInvalid.selector);
        admin.addPoolDirect(UP_ID, pool, t0, t1, fee, ts, v1PosAdp, rewAdp, UP_NFPM);
        vm.expectRevert(Base.ListingInvalid.selector);
        admin.addPoolDirect(UP_ID, pool, t0, t1, fee, ts, posAdp, v1RewAdp, UP_NFPM);
        // token order, manager mismatch, zero addresses
        vm.expectRevert(Base.ListingInvalid.selector);
        admin.addPoolDirect(UP_ID, pool, t1, t0, fee, ts, posAdp, rewAdp, UP_NFPM);
        vm.expectRevert(Base.ListingInvalid.selector);
        admin.addPoolDirect(UP_ID, pool, t0, t1, fee, ts, posAdp, rewAdp, UNI_NFPM);
        vm.expectRevert(Base.InvalidAddress.selector);
        admin.addPoolDirect(UP_ID, address(0), t0, t1, fee, ts, posAdp, rewAdp, UP_NFPM);
        // a relist keeps pool, tokens, spacing and manager
        admin.addPoolDirect(UP_ID, pool, t0, t1, fee, ts, posAdp, rewAdp, UP_NFPM);
        admin.removePool(UP_ID);
        vm.expectRevert(Base.RelistChangesConfig.selector);
        admin.addPoolDirect(UP_ID, pool, t0, t1, fee, ts + 10, posAdp, rewAdp, UP_NFPM);
        vm.expectRevert(Base.RelistChangesConfig.selector);
        admin.addPoolDirect(UP_ID, address(0xBEEF), t0, t1, fee, ts, posAdp, rewAdp, UP_NFPM);
        admin.addPoolDirect(UP_ID, pool, t0, t1, fee, ts, posAdp, rewAdp, UP_NFPM);   // same config: fine
        assertEq(admin.poolIdsCount(), 1);
        // the staking manager and a reward-adapter repoint must belong to this diamond
        vm.expectRevert(Base.ListingInvalid.selector);
        admin.setStakingManager(SM);                                     // V1's
        StakingManager mine = new StakingManager(address(o.diamond));
        admin.setStakingManager(address(mine));
        assertEq(admin.stakingManager(), address(mine));
        vm.expectRevert(Base.ListingInvalid.selector);
        admin.updatePoolRewardAdapter(UP_ID, v1RewAdp);
        // the width cap cannot exceed the usable tick span (the shape paths cast to int24)
        vm.expectRevert(Base.ConfigOutOfBounds.selector);
        admin.setConfig(1, 8_388_608, type(uint256).max, 0, type(uint256).max);
        admin.setConfig(1, 1_774_544, type(uint256).max, 0, type(uint256).max);
    }

    function test_listing_grantsTheFeeHelper() public {
        // the StakingManager's fee helper pays owners' fees out of the vault by allowance:
        // granted with the listing itself, no phantom entry needed (gate review)
        StakingManager mine = new StakingManager(address(o.diamond));
        FeeTransferHelper helper = new FeeTransferHelper(address(o.diamond), address(mine), pool, UP_NFPM, ts);
        admin.setStakingManager(address(mine));
        mine.setFeeTransferHelper(address(helper));
        admin.addPoolDirect(UP_ID, pool, t0, t1, fee, ts, posAdp, rewAdp, UP_NFPM);
        assertEq(IERC20Allow(t0).allowance(address(o.diamond), address(helper)), type(uint256).max, "helper not approved for token0");
        assertEq(IERC20Allow(t1).allowance(address(o.diamond), address(helper)), type(uint256).max, "helper not approved for token1");
    }

    function test_deploy_initialisedWithLiveConfig() public view {
        assertEq(OwnershipTwoStepFacet(address(o.diamond)).owner(), address(this));
        assertEq(admin.adminSatellite(), address(this));
        assertEq(admin.treasury(), OPS);
        assertEq(admin.stakingManager(), SM);
        assertEq(admin.performanceFeeBps(), 400);
        assertEq(admin.referralFeeBps(), 100);
        assertEq(admin.twapInterval(), 300);
        assertEq(admin.slippageBps(), 50);
        assertTrue(admin.authorizedKeepers(KEEPER));
        assertTrue(admin.allowedPositionManagers(UP_NFPM) && admin.allowedPositionManagers(UNI_NFPM));
        assertFalse(admin.paused());
        assertEq(IDiamondLoupe(address(o.diamond)).facetAddresses().length, 4, "cut, loupe, ownership, admin");
        assertTrue(IERC165Diamond(address(o.diamond)).supportsInterface(type(IDiamondLoupe).interfaceId));
    }

    function test_init_cannotRunTwice() public {
        address[] memory pms = new address[](0);
        IDiamondCut.FacetCut[] memory none = new IDiamondCut.FacetCut[](0);
        vm.expectRevert(IbexV2Init.AlreadyInitialized.selector);   // LibDiamond bubbles the init's revert data
        IDiamondCut(address(o.diamond)).diamondCut(none, o.init,
            abi.encodeCall(IbexV2Init.init, (OPS, KEEPER, address(this), SM, pms)));
    }

    function test_addPool_grantsApprovals_noDuplicateIds() public {
        admin.addPoolDirect(UP_ID, pool, t0, t1, fee, ts, posAdp, rewAdp, UP_NFPM);
        (address p,,,,, bool active, IPositionAdapter pa, IRewardAdapter ra) = admin.approvedPools(UP_ID);
        assertEq(p, pool); assertTrue(active); assertEq(address(pa), posAdp); assertEq(address(ra), rewAdp);
        assertTrue(IERC721Ops(UP_NFPM).isApprovedForAll(address(o.diamond), posAdp), "position adapter not operator");
        assertTrue(IERC721Ops(UP_NFPM).isApprovedForAll(address(o.diamond), rewAdp), "reward adapter not operator");
        assertEq(IERC20Allow(t0).allowance(address(o.diamond), posAdp), type(uint256).max);
        assertEq(IERC20Allow(t1).allowance(address(o.diamond), posAdp), type(uint256).max);
        assertEq(admin.poolIdsCount(), 1);
        // active relist refused; removed then relisted re-activates without a duplicate id
        vm.expectRevert(Base.PoolAlreadyAdded.selector);
        admin.addPoolDirect(UP_ID, pool, t0, t1, fee, ts, posAdp, rewAdp, UP_NFPM);
        admin.removePool(UP_ID);
        (,,,,, active,,) = admin.approvedPools(UP_ID);
        assertFalse(active);
        admin.addPoolDirect(UP_ID, pool, t0, t1, fee, ts, posAdp, rewAdp, UP_NFPM);
        assertEq(admin.poolIdsCount(), 1, "relist appended a duplicate id");
        // the brakes land
        admin.emergencyRevokeNFTApproval(UP_NFPM, posAdp);
        assertFalse(IERC721Ops(UP_NFPM).isApprovedForAll(address(o.diamond), posAdp));
        admin.emergencyRevokeApproval(t0, posAdp);
        assertEq(IERC20Allow(t0).allowance(address(o.diamond), posAdp), 0);
    }

    function test_gates_andBounds() public {
        vm.prank(address(0xBEEF));
        vm.expectRevert(Base.NotAdminSatellite.selector);
        admin.setPerformanceFee(400);
        // the performance fee was replaced by the entry and exit fees: only 0 is accepted
        vm.expectRevert(Base.ConfigOutOfBounds.selector);
        admin.setPerformanceFee(1);
        vm.expectRevert(Base.ConfigOutOfBounds.selector);
        admin.setPerformanceFee(400);
        vm.expectRevert(Base.ConfigOutOfBounds.selector);
        admin.setPerformanceFee(5001);
        assertEq(admin.performanceFeeBps(), 400, "a refused call moved the fee");
        admin.setPerformanceFee(0);
        assertEq(admin.performanceFeeBps(), 0);
        // sentinels skip fields; bounds bite
        admin.setConfig(0, 0, type(uint256).max, 900, type(uint256).max);
        assertEq(admin.twapInterval(), 900);
        assertEq(admin.referralFeeBps(), 100, "sentinel changed the referral fee");
        vm.expectRevert(Base.ConfigOutOfBounds.selector);
        admin.setConfig(0, 0, type(uint256).max, 60, type(uint256).max);
        vm.expectRevert(Base.ConfigOutOfBounds.selector);
        admin.setConfig(0, 0, type(uint256).max, 0, 1001);
        vm.expectRevert(Base.InvalidAddress.selector);
        admin.setKeeper(address(0), true);
        admin.setKeeper(address(0xCAFE), true);
        assertTrue(admin.authorizedKeepers(address(0xCAFE)));
        // V1 sentinels: slippage 0 skips (a zero floor would make every mint revert); one of two range bounds reverts
        admin.setConfig(0, 0, type(uint256).max, 0, 0);
        assertEq(admin.slippageBps(), 50, "slippage 0 must be a skip, not a value");
        vm.expectRevert(Base.ConfigOutOfBounds.selector);
        admin.setConfig(10, 0, type(uint256).max, 0, type(uint256).max);
        vm.expectRevert(Base.InvalidAddress.selector);
        admin.setTreasury(address(0));
        vm.expectRevert(Base.InvalidAddress.selector);
        admin.setStakingManager(address(0));                 // every deposit and withdraw calls it
        admin.setFeeExempt(address(0xF00D), true); assertTrue(admin.feeExempt(address(0xF00D)));
        admin.setFeeExempt(address(0xF00D), false); assertFalse(admin.feeExempt(address(0xF00D)));
        // updatePoolRewardAdapter: unknown/inactive pool refused; active pool repoints and grants
        vm.expectRevert(Base.PoolNotApproved.selector);
        admin.updatePoolRewardAdapter(bytes32("nope"), address(0));
        admin.addPoolDirect(UP_ID, pool, t0, t1, fee, ts, posAdp, rewAdp, UP_NFPM);
        admin.updatePoolRewardAdapter(UP_ID, address(0));
        (,,,,,,, IRewardAdapter ra0) = admin.approvedPools(UP_ID);
        assertEq(address(ra0), address(0));
        admin.updatePoolRewardAdapter(UP_ID, rewAdp);
        (,,,,,,, IRewardAdapter ra1) = admin.approvedPools(UP_ID);
        assertEq(address(ra1), rewAdp);
        assertTrue(IERC721Ops(UP_NFPM).isApprovedForAll(address(o.diamond), rewAdp));
        // pause is the OWNER's brake, not the satellite's
        vm.prank(address(0xBEEF));
        vm.expectRevert();   // LibDiamond: NotContractOwner
        admin.pause();
        admin.pause();
        assertTrue(admin.paused());
        admin.unpause();
        assertFalse(admin.paused());
    }

    function test_ownership_twoStep_satelliteHandoverShape() public {
        OwnershipTwoStepFacet own = OwnershipTwoStepFacet(address(o.diamond));
        own.transferOwnership(address(0xD00D));
        own.transferOwnership(address(0));              // cancels
        assertEq(own.pendingOwner(), address(0)); assertEq(own.owner(), address(this));
        own.transferOwnership(SAT_V6);
        assertEq(own.owner(), address(this), "ownership moved before accept");
        assertEq(own.pendingOwner(), SAT_V6);
        vm.prank(address(0xBEEF));
        vm.expectRevert(OwnershipTwoStepFacet.NotPendingOwner.selector);
        own.acceptOwnership();
        vm.prank(SAT_V6);
        own.acceptOwnership();
        assertEq(own.owner(), SAT_V6);
        assertEq(own.pendingOwner(), address(0));
        // the old owner is locked out of the owner plane and the cut
        vm.expectRevert();
        admin.pause();
        IDiamondCut.FacetCut[] memory none = new IDiamondCut.FacetCut[](0);
        vm.expectRevert();
        IDiamondCut(address(o.diamond)).diamondCut(none, address(0), "");
        vm.prank(SAT_V6);
        admin.pause();
        assertTrue(admin.paused());
    }

    function test_storage_survivesAFacetCut() public {
        admin.addPoolDirect(UP_ID, pool, t0, t1, fee, ts, posAdp, rewAdp, UP_NFPM);
        admin.setPerformanceFee(0);   // the init wrote 400: 0 is the value that must survive
        // replace the admin facet with a fresh deployment of the same code: state must not move
        address fresh = address(new AdminFacet());
        IDiamondCut.FacetCut[] memory cut = new IDiamondCut.FacetCut[](1);
        bytes4[] memory one = new bytes4[](1); one[0] = V2Deploy.sel("performanceFeeBps()");
        cut[0] = IDiamondCut.FacetCut(fresh, IDiamondCut.FacetCutAction.Replace, one);
        IDiamondCut(address(o.diamond)).diamondCut(cut, address(0), "");
        assertEq(admin.performanceFeeBps(), 0);
        assertEq(admin.poolIdsCount(), 1);
        assertEq(IDiamondLoupe(address(o.diamond)).facetAddress(one[0]), fresh);
        assertEq(IDiamondLoupe(address(o.diamond)).facetAddresses().length, 5, "two AdminFacet addresses now serve the diamond");
    }
}
