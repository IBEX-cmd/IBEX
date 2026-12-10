// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import {IbexAdminSatellite} from "../src/IbexAdminSatellite.sol";

interface IDiamondMig {
    function owner() external view returns (address);
    function adminSatellite() external view returns (address);
    function setAdminSatellite(address s) external;
    function transferOwnership(address n) external;
    function pause() external;
    function unpause() external;
    function paused() external view returns (bool);
    function removePool(bytes32 poolId) external;
    function setFeeExempt(address user, bool exempt) external;
    function feeExempt(address u) external view returns (bool);
    function setKeeper(address keeper, bool authorized) external;
    function authorizedKeepers(address k) external view returns (bool);
    function treasury() external view returns (address);
}

interface ITwoStepOwned {
    function owner() external view returns (address);
    function pendingOwner() external view returns (address);
    function transferOwner(address p) external;
    function acceptOwner() external;
}

interface IRefMig {
    function setReference(address token, bytes32 poolId) external;
}

/// @notice The satellite v7 -> v8 migration (docs/design_satellite_v8.md, section 4) rehearsed on a fork of the
///         live chain, with every observation the Auditor asked for (section 7, re-check of 2026-12-09). Run with
///         `forge test --fork-url "$FORK_RPC" --match-path test/SatelliteV8Migration.t.sol`: setUp forks the block
///         below itself, after the observed venue opened, so v7's queue is empty there.
contract SatelliteV8MigrationTest is Test {
    uint256 constant FORK_BLOCK = 133706400;
    address constant DIAMOND = 0xB5F57050a16FA7054FDf59b241F34Ac99b713369;
    IbexAdminSatellite constant V7 = IbexAdminSatellite(0x3EF6d78158bbd6F7a2C60c5A16fBBd671430e376);
    address constant OPS = 0x3A038fFBcEf2DAa08cc0e7146A37D24C3FbeF39c;
    address constant GAS_BANK = 0x3fc7de6ae883B43543A7d73896E7EA9bBb0A9341;
    address constant ZAP = 0x36A1B2417a9868A601673aCF2495f6AFCFCedb9f;
    address constant REFERENCE = 0x9BcE08EEb1f9dFf339F11D88153644A3D56A516d;
    address constant KEEPER = 0xC30275120B1967F721803F03E6A4a6d0e27EAd92;
    address constant LISTING_SWITCH = 0x48bE1adB997f306e8820Fef64f0cF22Ce2E24616;
    address constant PONS = 0x39dBED3a2bd333467115dE45665cC57F813C4571;
    bytes32 constant PONS_USDG = keccak256("v4:PONS/USDG:f3000");

    IDiamondMig constant D = IDiamondMig(DIAMOND);
    IbexAdminSatellite v8;
    uint256 t0;

    function setUp() public {
        vm.createSelectFork(vm.envString("FORK_RPC"), FORK_BLOCK);
        assertEq(D.owner(), address(V7), "v7 owns the vault at the fork block");
        assertEq(D.adminSatellite(), address(V7));
        assertEq(ITwoStepOwned(GAS_BANK).owner(), address(V7));
        assertEq(ITwoStepOwned(ZAP).owner(), address(V7));
        assertEq(V7.owner(), OPS);
    }

    function _data() internal view returns (bytes memory a, bytes memory b, bytes memory c, bytes memory d) {
        a = abi.encodeCall(IDiamondMig.setAdminSatellite, (address(v8)));
        b = abi.encodeCall(IDiamondMig.transferOwnership, (address(v8)));
        c = abi.encodeCall(ITwoStepOwned.transferOwner, (address(v8)));
        d = abi.encodeCall(ITwoStepOwned.transferOwner, (address(v8)));
    }

    function test_migration() public {
        bytes memory accept = abi.encodeCall(ITwoStepOwned.acceptOwner, ());

        // step 1: the ops wallet deploys v8 and queues the two accepts on it straight away
        vm.startPrank(OPS);
        v8 = new IbexAdminSatellite(DIAMOND);
        assertEq(v8.owner(), OPS);
        assertEq(address(v8.vault()), DIAMOND);
        assertEq(v8.DELAY(), 24 hours);
        assertEq(V7.DELAY(), 1 hours, "v7 as deployed");
        t0 = block.timestamp;
        v8.queue(GAS_BANK, accept);
        v8.queue(ZAP, accept);

        // step 2: one batch on v7
        (bytes memory repoint, bytes memory handover, bytes memory bankTo, bytes memory zapTo) = _data();
        V7.queue(DIAMOND, repoint);
        V7.queue(DIAMOND, handover);
        V7.queue(GAS_BANK, bankTo);
        V7.queue(ZAP, zapTo);

        // step 3, an hour later: setAdminSatellite first
        vm.warp(t0 + V7.DELAY());
        vm.expectRevert(IbexAdminSatellite.TooEarly.selector);
        v8.execute(GAS_BANK, accept);                      // an early accept reverts ...
        assertEq(v8.eta(keccak256(abi.encode(GAS_BANK, accept))), t0 + 24 hours, "... and keeps its eta");

        V7.execute(DIAMOND, repoint);
        assertEq(D.adminSatellite(), address(v8));
        assertEq(D.owner(), address(V7), "v7 still owns the vault until v8 accepts");

        // the split: the admin-satellite brakes answer only to v8; pause is still v7's
        vm.expectRevert(bytes4(keccak256("NotAdminSatellite()")));
        V7.removePool(PONS_USDG);
        vm.expectRevert(bytes4(keccak256("NotAdminSatellite()")));
        V7.setFeeExempt(LISTING_SWITCH, true);
        vm.expectRevert(bytes4(keccak256("NotAdminSatellite()")));
        V7.setKeeper(KEEPER, false);
        V7.pause();
        assertTrue(D.paused(), "v7 pauses before the accept");
        V7.unpause();
        vm.expectRevert();
        v8.pause();                                        // not v8's yet
        v8.setFeeExempt(LISTING_SWITCH, true);             // v8's brakes work before the accept
        assertTrue(D.feeExempt(LISTING_SWITCH));
        v8.setFeeExempt(LISTING_SWITCH, false);
        v8.setKeeper(KEEPER, false);
        assertFalse(D.authorizedKeepers(KEEPER));
        v8.removePool(PONS_USDG);

        V7.execute(DIAMOND, handover);
        V7.execute(GAS_BANK, bankTo);
        V7.execute(ZAP, zapTo);
        assertEq(ITwoStepOwned(GAS_BANK).pendingOwner(), address(v8));
        assertEq(ITwoStepOwned(ZAP).pendingOwner(), address(v8));

        v8.acceptVaultOwnership();
        assertEq(D.owner(), address(v8));
        vm.stopPrank();

        // after the accept v7 can do nothing on the vault or the V4 admin knobs
        vm.startPrank(OPS);
        vm.expectRevert();
        V7.pause();
        vm.expectRevert(bytes4(keccak256("NotAdminSatellite()")));
        V7.removePool(PONS_USDG);
        bytes memory treasuryTo = abi.encodeCall(IbexAdminSatelliteTreasury.setTreasury, (address(0xBEEF)));
        V7.queue(DIAMOND, treasuryTo);
        vm.warp(block.timestamp + V7.DELAY());
        vm.expectRevert();
        V7.execute(DIAMOND, treasuryTo);
        vm.stopPrank();
        vm.prank(address(V7));
        vm.expectRevert(bytes4(keccak256("NotAdmin()")));
        IRefMig(REFERENCE).setReference(PONS, bytes32(0));

        // after the accept, pause is v8's too, and instant
        vm.startPrank(OPS);
        v8.pause();
        assertTrue(D.paused());
        v8.unpause();

        // step 4: the accepts mature a day after step 1, not before
        vm.warp(t0 + 24 hours - 1);
        vm.expectRevert(IbexAdminSatellite.TooEarly.selector);
        v8.execute(ZAP, accept);
        vm.warp(t0 + 24 hours);
        v8.execute(GAS_BANK, accept);
        v8.execute(ZAP, accept);
        assertEq(ITwoStepOwned(GAS_BANK).owner(), address(v8));
        assertEq(ITwoStepOwned(ZAP).owner(), address(v8));

        // and every queued call on v8 waits the full day
        bytes memory grant = abi.encodeCall(IDiamondMig.setKeeper, (KEEPER, true));
        v8.queue(DIAMOND, grant);
        uint256 q = block.timestamp;
        vm.warp(q + 24 hours - 1);
        vm.expectRevert(IbexAdminSatellite.TooEarly.selector);
        v8.execute(DIAMOND, grant);
        vm.warp(q + 24 hours);
        v8.execute(DIAMOND, grant);
        assertTrue(D.authorizedKeepers(KEEPER));
        vm.stopPrank();
    }

    function test_undoBeforeStep3() public {
        bytes memory accept = abi.encodeCall(ITwoStepOwned.acceptOwner, ());
        vm.startPrank(OPS);
        v8 = new IbexAdminSatellite(DIAMOND);
        v8.queue(GAS_BANK, accept);
        v8.queue(ZAP, accept);
        (bytes memory repoint, bytes memory handover, bytes memory bankTo, bytes memory zapTo) = _data();
        V7.queue(DIAMOND, repoint);
        V7.queue(DIAMOND, handover);
        V7.queue(GAS_BANK, bankTo);
        V7.queue(ZAP, zapTo);
        V7.cancel(DIAMOND, repoint);
        V7.cancel(DIAMOND, handover);
        V7.cancel(GAS_BANK, bankTo);
        V7.cancel(ZAP, zapTo);
        v8.cancel(GAS_BANK, accept);
        v8.cancel(ZAP, accept);
        vm.warp(block.timestamp + 2 days);
        vm.expectRevert(IbexAdminSatellite.NotQueued.selector);
        V7.execute(DIAMOND, handover);
        vm.expectRevert(IbexAdminSatellite.NotQueued.selector);
        v8.execute(GAS_BANK, accept);
        vm.stopPrank();
        assertEq(D.owner(), address(V7));
        assertEq(D.adminSatellite(), address(V7));
        assertEq(ITwoStepOwned(GAS_BANK).owner(), address(V7));
    }
}

interface IbexAdminSatelliteTreasury {
    function setTreasury(address t) external;
}
