// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import { DeployV2Lib, IV1VaultView, ISMHelperView } from "../../script/DeployV2Lib.sol";
import { AdminFacet } from "../../src/v2/facets/AdminFacet.sol";
import { PositionFacet } from "../../src/v2/facets/PositionFacet.sol";
import { OwnershipTwoStepFacet } from "../../src/v2/facets/OwnershipTwoStepFacet.sol";
import { IbexGasBankV2 } from "../../src/v2/IbexGasBankV2.sol";
import { IbexAdminSatellite } from "../../src/IbexAdminSatellite.sol";
import { StakingManager } from "../../src/StakingManager.sol";
import { IDiamondCut } from "../../src/v2/diamond/interfaces/IDiamondCut.sol";
import { LibDiamond } from "../../src/v2/diamond/libraries/LibDiamond.sol";
import { IPositionAdapter } from "../../src/interfaces/IPositionAdapter.sol";
import { IRewardAdapter } from "../../src/interfaces/IRewardAdapter.sol";
import { Position } from "../../src/v2/AppStorage.sol";

interface IERC20Like {
    function transfer(address, uint256) external returns (bool);
    function approve(address, uint256) external returns (bool);
    function balanceOf(address) external view returns (uint256);
}
interface IERC721Like { function ownerOf(uint256) external view returns (address); }

/// A facet that did not exist at deploy time: what a queued upgrade adds.
contract PingFacet { function ping() external pure returns (uint256) { return 42; } }
interface IPing { function ping() external pure returns (uint256); }

/// @notice Fork rehearsal of script/DeployV2.s.sol: the same library, the live V1 vault
///         as the source of listings, and the result exercised end to end.
interface IERC20Allow { function allowance(address, address) external view returns (uint256); }

contract DeployV2Test is Test {
    address constant V1 = 0xa5D95aF71BBA66b1f3B31DB657b5fA76F9c5f8Ed;
    address constant UP_NFPM = 0x07F44c47743A2f36414A82b9F558ECFCf0EEdCEf;
    address constant UP_CL_FACTORY = 0x1ac9dB4a2608ba45D6127B1737949b51Bb54B7F3;
    address constant UP_VOTER = 0x7F749fDD351C1Ceed82d76d7699CB631Eb8332a7;
    address constant UP_TOKEN = 0x57C0E45cB534413D1C20A4240955d6bB250BB4F1;
    address constant UNI_NFPM = 0x73991a25C818Bf1f1128dEAaB1492D45638DE0D3;
    address constant UNI_FACTORY = 0x1f7d7550B1b028f7571E69A784071F0205FD2EfA;
    address constant POOL = 0x16679e2ac1A798865eCf1c1639e67693ddB1C220;      // up:WETH/USDG ts10
    address constant WETH = 0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73;
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address constant GAUGE = 0xC39791dF403a77E8Fb0f614d60eD96f790b69343;
    bytes32 constant POOL_ID = keccak256("up:WETH/USDG");
    address constant KEEPER = 0x99b984C51aA3dA43D909FAe251538298Ec4cBa1b;
    address constant TREASURY = 0x3A038fFBcEf2DAa08cc0e7146A37D24C3FbeF39c;

    DeployV2Lib.World w;
    address alice = makeAddr("alice");

    function venues() internal pure returns (DeployV2Lib.Venues memory v) {
        v = DeployV2Lib.Venues({
            upNfpm: UP_NFPM, upFactory: UP_CL_FACTORY, upVoter: UP_VOTER, upToken: UP_TOKEN,
            uniNfpm: UNI_NFPM, uniFactory: UNI_FACTORY, refPool: POOL, refSpacing: int24(10)
        });
    }

    function setUp() public {
        w = DeployV2Lib.build(address(this), V1, TREASURY, KEEPER, venues());
    }

    // ---- topology ----

    function test_handover_satelliteOwnsAndAdministers() public view {
        assertEq(OwnershipTwoStepFacet(w.diamond).owner(), w.satellite, "owner");
        assertEq(OwnershipTwoStepFacet(w.diamond).pendingOwner(), address(0), "pending cleared");
        assertEq(AdminFacet(w.diamond).adminSatellite(), w.satellite, "admin satellite");
        assertEq(IbexAdminSatellite(w.satellite).owner(), address(this), "satellite owner = deployer");
        assertEq(address(IbexAdminSatellite(w.satellite).vault()), w.diamond, "satellite bound to the diamond");
    }

    function test_graph_isBoundToTheDiamond() public view {
        assertEq(AdminFacet(w.diamond).stakingManager(), w.stakingManager);
        assertEq(address(StakingManager(w.stakingManager).feeTransferHelper()), w.feeHelper);
        assertEq(ISMHelperView(w.stakingManager).feeTransferHelper(), w.feeHelper);
        assertEq(AdminFacet(w.diamond).treasury(), TREASURY);
        assertTrue(AdminFacet(w.diamond).authorizedKeepers(KEEPER), "bot authorised");
        assertTrue(AdminFacet(w.diamond).authorizedKeepers(w.gasBank), "bank authorised");
        assertEq(IbexGasBankV2(w.gasBank).bot(), KEEPER);
        assertEq(address(IbexGasBankV2(w.gasBank).vault()), w.diamond);
        assertTrue(AdminFacet(w.diamond).allowedPositionManagers(UP_NFPM));
        assertTrue(AdminFacet(w.diamond).allowedPositionManagers(UNI_NFPM));
        // none of V1's contracts leaked in
        assertTrue(w.stakingManager != IV1VaultView(V1).stakingManager());
    }

    function test_deployerHoldsNothingAfterHandover() public {
        // the deployer was the admin satellite and the owner during the build; both gone
        vm.expectRevert();
        AdminFacet(w.diamond).setKeeper(address(0xBEEF), true);
        vm.expectRevert();
        AdminFacet(w.diamond).pause();
        // and the satellite's instant pause works
        IbexAdminSatellite(w.satellite).pause();
        assertTrue(AdminFacet(w.diamond).paused());
        IbexAdminSatellite(w.satellite).unpause();
    }

    // ---- listings ----

    struct V1Entry { address pool; address t0; address t1; uint24 fee; int24 sp; bool active; address pa; address ra; }

    function _v1(bytes32 id) internal view returns (V1Entry memory e) {
        (e.pool, e.t0, e.t1, e.fee, e.sp, e.active, e.pa, e.ra) = IV1VaultView(V1).approvedPools(id);
    }

    /// True when the V1 entry should have been ported; asserts the V2 entry matches it.
    function _checkPorted(bytes32 id, address v1Helper) internal returns (bool) {
        V1Entry memory e = _v1(id);
        if (!e.active) return false;
        if (e.pa == v1Helper) {
            // V1's phantom fee-helper entries are not ported: V2 grants the helper per listing
            (,,,,, bool ph,,) = AdminFacet(w.diamond).approvedPools(id);
            assertFalse(ph, "phantom entry must not be ported");
            return false;
        }
        address mgr = IPositionAdapter(e.pa).positionManager();
        if (mgr != UP_NFPM && mgr != UNI_NFPM) return false;
        (address pool2, address t02, address t12, uint24 fee2, int24 sp2, bool active2, IPositionAdapter pa2, IRewardAdapter ra2)
            = AdminFacet(w.diamond).approvedPools(id);
        assertEq(pool2, e.pool, "pool"); assertEq(t02, e.t0, "token0"); assertEq(t12, e.t1, "token1");
        assertEq(fee2, e.fee, "fee"); assertEq(sp2, e.sp, "spacing"); assertTrue(active2, "active");
        if (mgr == UP_NFPM) assertEq(address(pa2), w.posAdapter, "up adapter");
        else assertEq(address(pa2), w.uniAdapter, "uni adapter");
        // the fee helper's allowance comes with the listing, for both tokens
        assertEq(IERC20Allow(e.t0).allowance(w.diamond, w.feeHelper), type(uint256).max, "helper allowance token0");
        assertEq(IERC20Allow(e.t1).allowance(w.diamond, w.feeHelper), type(uint256).max, "helper allowance token1");
        if (e.ra == address(0)) assertEq(address(ra2), address(0), "no reward adapter");
        else {
            // exactly what the port decides: V2's adapter iff its gauge probe passes today
            bool alive;
            try IRewardAdapter(w.rewAdapter).validatePool(e.pool) { alive = true; } catch {}
            assertEq(address(ra2), alive ? w.rewAdapter : address(0), "reward adapter follows the gauge probe");
            if (!alive) dropped++;
        }
        return true;
    }
    uint256 dropped;

    function test_portsEveryLiveV1Pool_underTheSameId() public {
        IV1VaultView old = IV1VaultView(V1);
        address v1Helper = ISMHelperView(old.stakingManager()).feeTransferHelper();
        uint256 n = old.poolIdsCount();
        uint256 expected;
        for (uint256 i = 0; i < n; i++) {
            if (_checkPorted(old.poolIds(i), v1Helper)) expected++;
        }
        assertTrue(expected > 0, "fixture: V1 has live pools at the fork block");
        assertEq(w.ported, expected, "ported count");
        assertEq(w.ported + w.skipped, n, "every V1 id was considered");
        assertEq(w.rewardDropped, dropped, "reward-adapter drops counted");
        assertEq(AdminFacet(w.diamond).poolIdsCount(), w.ported);
    }

    function test_port_toleratesARelistedId() public {
        // V1 pushes an id again on relist; a second copy must be skipped, not revert
        bytes32 id = POOL_ID;
        vm.expectRevert();  // the diamond itself refuses a duplicate from the satellite path
        vm.prank(w.satellite);
        AdminFacet(w.diamond).addPoolDirect(id, POOL, WETH, USDG, uint24(10), int24(10), w.posAdapter, w.rewAdapter, UP_NFPM);
        // the port's own guard: an id already active on V2 counts as skipped
        (,,,,, bool already,,) = AdminFacet(w.diamond).approvedPools(id);
        assertTrue(already);
    }

    function test_depositOnPortedPool_stakesInGauge() public {
        vm.startPrank(POOL);
        IERC20Like(WETH).transfer(alice, 0.05 ether);
        IERC20Like(USDG).transfer(alice, 150e6);
        vm.stopPrank();
        vm.startPrank(alice);
        IERC20Like(WETH).approve(w.diamond, type(uint256).max);
        IERC20Like(USDG).approve(w.diamond, type(uint256).max);
        uint256 id = PositionFacet(w.diamond).deposit(POOL_ID, 0.05 ether, 150e6, 200, 900, true, true, block.timestamp + 600, address(0));
        vm.stopPrank();
        Position memory p = PositionFacet(w.diamond).getPosition(id);
        assertEq(p.owner, alice);
        assertEq(PositionFacet(w.diamond).positionOwner(id), alice);
        assertEq(IERC721Like(UP_NFPM).ownerOf(p.ranges[0].tokenId), GAUGE, "staked through V2's own adapter");
        assertTrue(IRewardAdapter(w.rewAdapter).isStaked(p.ranges[0].tokenId));
    }

    // ---- the bank keys on the position id ----

    function test_bank_chargesByPositionId() public {
        vm.startPrank(POOL);
        IERC20Like(WETH).transfer(alice, 0.05 ether);
        IERC20Like(USDG).transfer(alice, 150e6);
        vm.stopPrank();
        vm.startPrank(alice);
        IERC20Like(WETH).approve(w.diamond, type(uint256).max);
        IERC20Like(USDG).approve(w.diamond, type(uint256).max);
        uint256 id = PositionFacet(w.diamond).deposit(POOL_ID, 0.05 ether, 150e6, 200, 900, true, true, block.timestamp + 600, address(0));
        vm.stopPrank();
        IbexGasBankV2 bank = IbexGasBankV2(w.gasBank);
        vm.deal(alice, 1 ether);
        vm.prank(alice);
        bank.depositGas{value: 0.01 ether}(alice);
        // the owner lookup resolves the POSITION id (the NFT id is a different number):
        // the bank gets past its own checks and the vault's gate is what answers
        uint256 nftId = PositionFacet(w.diamond).getPosition(id).ranges[0].tokenId;
        assertTrue(nftId != id, "fixture: nft id and position id differ");
        vm.prank(KEEPER);
        vm.expectRevert(abi.encodeWithSignature("PositionInRange()"));
        bank.executeAndCharge(id, 1);
        // an NFT id that is not a position id is refused before any tank is touched
        vm.prank(KEEPER);
        vm.expectRevert(abi.encodeWithSignature("PositionDoesNotExist()"));
        bank.executeAndCharge(nftId, 1);
        assertEq(bank.tank(alice), 0.01 ether, "nothing charged");
    }

    // ---- upgrades go through the queue ----

    function _pingCut() internal returns (bytes memory data) {
        bytes4[] memory sels = new bytes4[](1);
        sels[0] = IPing.ping.selector;
        IDiamondCut.FacetCut[] memory cut = new IDiamondCut.FacetCut[](1);
        cut[0] = IDiamondCut.FacetCut(address(new PingFacet()), IDiamondCut.FacetCutAction.Add, sels);
        data = abi.encodeCall(IDiamondCut.diamondCut, (cut, address(0), ""));
    }

    function test_diamondCut_onlyThroughTheTimelock() public {
        bytes memory data = _pingCut();
        // the deployer cannot cut directly any more
        (bool ok,) = w.diamond.call(data);
        assertFalse(ok, "direct cut from the old owner must fail");
        IbexAdminSatellite sat = IbexAdminSatellite(w.satellite);
        sat.queue(w.diamond, data);
        vm.expectRevert(IbexAdminSatellite.TooEarly.selector);
        sat.execute(w.diamond, data);
        vm.warp(block.timestamp + 1 hours + 1);
        sat.execute(w.diamond, data);
        assertEq(IPing(w.diamond).ping(), 42, "the queued facet is live");
    }
}
