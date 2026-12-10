// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import {ObservedReadTank} from "../../src/v4/ObservedReadTank.sol";

/// The tank against the LIVE diamond, observer and AMC / USDG listing (needs FORK_RPC; setUp fails without it, like the
/// other fork suites): the interfaces decode the real views, settle refuses a real open position outside observed
/// pools, and the AMC listing reads as observed with a median. No observed position exists at FORK_BLOCK, so no
/// charge on a real position is tested here (the unit suite covers charging).
contract ObservedReadTankForkTest is Test {
    address constant DIAMOND = 0xB5F57050a16FA7054FDf59b241F34Ac99b713369;
    address constant OBSERVER = 0xD3e2963E199f8332F48c4c6CF644bD3DfCCaC774;
    address constant ADAPTER = 0xaFbAb73f7faDdD5221629Ed89283C6E99b9F06Cb;
    bytes32 constant AMC_LISTING = keccak256("v4o:AMC/USDG:f1000");
    uint256 constant FORK_BLOCK = 132460000;    // after the AMC median existed (2026-12-07 ~18:22 UTC)

    ObservedReadTank tank;

    function setUp() public {
        vm.createSelectFork(vm.envString("FORK_RPC"), FORK_BLOCK);
        tank = new ObservedReadTank(DIAMOND, OBSERVER, ADAPTER);
        address admin = IForkAdmin(DIAMOND).adminSatellite();
        vm.prank(admin);
        tank.setPoolRate(0.0013 ether);
    }

    function test_live_views_decode_and_settle_refuses_non_observed() public {
        address reader = IForkReader(OBSERVER).reader();
        assertTrue(reader != address(0));
        // position 1 exists on the diamond and is not in an observed pool
        uint256 id = _firstOpenPosition();
        address owner = IForkPos(DIAMOND).positionOwner(id);
        vm.deal(owner, 1 ether);
        vm.prank(owner);
        tank.depositFor{value: 0.01 ether}(owner);
        vm.prank(reader);
        vm.expectRevert(ObservedReadTank.NotObservedPool.selector);
        tank.settle(id, 1);
    }

    function test_live_amc_listing_reads_as_observed_and_read() public {
        (address pool, , , , , bool active, address pa, ) = IForkPools(DIAMOND).approvedPools(AMC_LISTING);
        assertEq(pa, ADAPTER);
        assertTrue(active);
        bytes32 v4id = IForkFacade(pool).poolId();
        // the V4 pool id of AMC / USDG 0.1% (no hook): keccak of its pool key
        assertEq(v4id, keccak256(abi.encode(
            address(0x05a3d1Cd21d0C88145E82600E62e7E496e0F222B), address(0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168),
            uint24(1000), int24(10), address(0))));
        IForkReader(OBSERVER).median(v4id);    // answers at this block
    }

    function _firstOpenPosition() internal view returns (uint256) {
        uint256 n = IForkPos(DIAMOND).nextPositionId();
        for (uint256 i = 1; i < n; ++i) if (IForkPos(DIAMOND).positionOwner(i) != address(0)) return i;
        revert("no open position");
    }
}

interface IForkAdmin { function adminSatellite() external view returns (address); }
interface IForkReader { function reader() external view returns (address); function median(bytes32) external view returns (int24); }
interface IForkPos { function positionOwner(uint256) external view returns (address); function nextPositionId() external view returns (uint256); }
interface IForkFacade { function poolId() external view returns (bytes32); }
interface IForkPools {
    function approvedPools(bytes32) external view returns (address, address, address, uint24, int24, bool, address, address);
}
