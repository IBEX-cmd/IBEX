// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import {ObservedReadTank} from "../../src/v4/ObservedReadTank.sol";
import {Position, RangeSlot} from "../../src/v2/AppStorage.sol";

contract MockVault {
    address public adminSatellite;
    address public treasury;
    bool public paused;
    mapping(uint256 => Position) internal _pos;
    struct Listing { address pool; bool active; address adapter; }
    mapping(bytes32 => Listing) public listings;

    constructor(address admin, address t) { adminSatellite = admin; treasury = t; }
    function setPaused(bool v) external { paused = v; }
    function setTreasury(address t) external { treasury = t; }
    function setPosition(uint256 id, address owner, bytes32 poolId) external {
        _pos[id].owner = owner;
        _pos[id].poolId = poolId;
    }
    function closePosition(uint256 id) external { delete _pos[id]; }
    function setListing(bytes32 poolId, address pool, bool active, address adapter) external {
        listings[poolId] = Listing(pool, active, adapter);
    }
    function getPosition(uint256 id) external view returns (Position memory) { return _pos[id]; }
    function approvedPools(bytes32 poolId) external view returns (
        address, address, address, uint24, int24, bool, address, address) {
        Listing memory l = listings[poolId];
        return (l.pool, address(1), address(2), 1, 10, l.active, l.adapter, address(0));
    }
}

contract MockObserver {
    address public reader;
    mapping(bytes32 => bool) public priced;
    error NoPrice(uint8 why);
    function setReader(address r) external { reader = r; }
    function setPriced(bytes32 id, bool v) external { priced[id] = v; }
    function median(bytes32 id) external view returns (int24) {
        if (!priced[id]) revert NoPrice(1);
        return -264544;
    }
}

contract MockFacade {
    bytes32 public poolId;
    constructor(bytes32 id) { poolId = id; }
}

contract RejectingTreasury {
    receive() external payable { revert("no"); }
}

contract GreedyTreasury {
    uint256 public sink;
    receive() external payable { for (uint256 i; i < 1000; ++i) sink += i; }
}

/// Re-enters withdraw from its receive hook.
contract ReentrantOwner {
    ObservedReadTank public tank;
    constructor(ObservedReadTank t) { tank = t; }
    function fund() external payable { tank.depositFor{value: msg.value}(address(this)); }
    function pull(uint256 a) external { tank.withdraw(a); }
    receive() external payable { if (address(tank).balance > 0) tank.withdraw(1); }
}

contract ObservedReadTankTest is Test {
    MockVault vault;
    MockObserver observer;
    ObservedReadTank tank;
    MockFacade facade;

    address admin = address(0xA11CE);
    address treasury = address(0x7EA5);
    address reader = address(0x4EAD);
    address adapter = address(0xADA);
    address alice = address(0xA1);
    address bob = address(0xB0B);
    bytes32 constant LISTING = keccak256("v4o:AMC/USDG:f1000");
    bytes32 constant V4ID = keccak256("the V4 pool id");
    uint256 constant RATE = 0.0013 ether;

    function setUp() public {
        vm.warp(1_800_000_000);
        vault = new MockVault(admin, treasury);
        observer = new MockObserver();
        observer.setReader(reader);
        facade = new MockFacade(V4ID);
        tank = new ObservedReadTank(address(vault), address(observer), adapter);
        vault.setListing(LISTING, address(facade), true, adapter);
        observer.setPriced(V4ID, true);
        vault.setPosition(1, alice, LISTING);
        vault.setPosition(2, bob, LISTING);
        vm.prank(admin);
        tank.setPoolRate(RATE);
        vm.deal(alice, 1 ether);
        vm.prank(alice);
        tank.depositFor{value: 0.01 ether}(alice);
    }

    // ---------- deposit and withdraw ----------

    function test_deposit_for_anyone_and_withdraw_own() public {
        vm.deal(bob, 1 ether);
        vm.prank(bob);
        tank.depositFor{value: 0.002 ether}(alice);
        assertEq(tank.tank(alice), 0.012 ether);
        uint256 before = alice.balance;
        vm.prank(alice);
        tank.withdraw(0.005 ether);
        assertEq(tank.tank(alice), 0.007 ether);
        assertEq(alice.balance, before + 0.005 ether);
    }

    function test_deposit_to_zero_reverts() public {
        vm.expectRevert(ObservedReadTank.ZeroAddress.selector);
        tank.depositFor{value: 1}(address(0));
    }

    function test_withdraw_more_than_tank_reverts() public {
        vm.prank(bob);
        vm.expectRevert();
        tank.withdraw(1);
    }

    function test_withdraw_reentry_refused() public {
        ReentrantOwner r = new ReentrantOwner(tank);
        r.fund{value: 0.001 ether}();
        vm.expectRevert(ObservedReadTank.TransferFailed.selector);   // the inner Reentrancy fails the send
        r.pull(0.0005 ether);
    }

    // ---------- settle: who, and the share ----------

    function test_settle_charges_share_and_pays_treasury() public {
        vm.prank(reader);
        tank.settle(1, 2);
        assertEq(tank.tank(alice), 0.01 ether - RATE / 2);
        assertEq(treasury.balance, RATE / 2);
        assertEq(tank.paidUntil(1), block.timestamp + 1 days);
    }

    function test_settle_only_reader() public {
        vm.prank(alice);
        vm.expectRevert(ObservedReadTank.NotReader.selector);
        tank.settle(1, 1);
    }

    function test_settle_refused_with_no_reader() public {
        observer.setReader(address(0));
        vm.prank(address(0));
        vm.expectRevert(ObservedReadTank.NotReader.selector);
        tank.settle(1, 1);
    }

    function test_settle_zero_shares_refused() public {
        vm.prank(reader);
        vm.expectRevert(ObservedReadTank.NoShares.selector);
        tank.settle(1, 0);
    }

    function test_stolen_key_charges_at_most_pool_rate_a_day() public {
        vm.startPrank(reader);
        tank.settle(1, 1);
        vm.expectRevert(ObservedReadTank.PaidAhead.selector);
        tank.settle(1, 1);
        vm.stopPrank();
        assertEq(tank.tank(alice), 0.01 ether - RATE);
        assertEq(treasury.balance, RATE);   // never the reader's wallet
        assertEq(reader.balance, 0);
    }

    // ---------- settle: only positions that get reads ----------

    function test_closed_position_not_charged() public {
        vault.closePosition(1);
        vm.prank(reader);
        vm.expectRevert(ObservedReadTank.PositionClosed.selector);
        tank.settle(1, 1);
    }

    function test_other_adapter_not_charged() public {
        vault.setListing(LISTING, address(facade), true, address(0xBAD));
        vm.prank(reader);
        vm.expectRevert(ObservedReadTank.NotObservedPool.selector);
        tank.settle(1, 1);
    }

    function test_removed_pool_not_charged() public {
        vault.setListing(LISTING, address(facade), false, adapter);   // removePool clears only active
        vm.prank(reader);
        vm.expectRevert(ObservedReadTank.PoolInactive.selector);
        tank.settle(1, 1);
    }

    function test_paused_vault_not_charged() public {
        vault.setPaused(true);
        vm.prank(reader);
        vm.expectRevert(ObservedReadTank.VaultPaused.selector);
        tank.settle(1, 1);
    }

    function test_unread_pool_not_charged() public {
        observer.setPriced(V4ID, false);
        vm.prank(reader);
        vm.expectRevert(ObservedReadTank.NotRead.selector);
        tank.settle(1, 1);
    }

    function test_median_read_by_v4_id_not_listing_id() public {
        observer.setPriced(V4ID, false);
        observer.setPriced(LISTING, true);    // a median under the LISTING id must not count
        vm.prank(reader);
        vm.expectRevert(ObservedReadTank.NotRead.selector);
        tank.settle(1, 1);
    }

    function test_facade_without_pool_id_is_not_read() public {
        vault.setListing(LISTING, address(observer), true, adapter);   // a "facade" with no poolId()
        vm.prank(reader);
        vm.expectRevert(ObservedReadTank.NotRead.selector);
        tank.settle(1, 1);
    }

    function test_free_pool_not_charged() public {
        vm.prank(admin);
        tank.setFreePool(LISTING, true);
        vm.prank(reader);
        vm.expectRevert(ObservedReadTank.FreePool.selector);
        tank.settle(1, 1);
    }

    function test_low_tank_not_charged() public {
        vm.prank(reader);
        vm.expectRevert(ObservedReadTank.TankTooLow.selector);
        tank.settle(2, 1);                      // bob has no read tank
        assertEq(tank.paidUntil(2), 0);
    }

    // ---------- settle: timing ----------

    function test_settle_again_within_the_hour_before_expiry() public {
        vm.startPrank(reader);
        tank.settle(1, 1);
        uint256 first = tank.paidUntil(1);
        vm.warp(first - 1 hours);
        tank.settle(1, 1);
        vm.stopPrank();
        assertEq(tank.paidUntil(1), first + 1 days);   // extends from the paid time, not from now
    }

    function test_lapsed_position_restarts_from_now() public {
        vm.startPrank(reader);
        tank.settle(1, 1);
        vm.warp(block.timestamp + 3 days);
        tank.settle(1, 1);
        vm.stopPrank();
        assertEq(tank.paidUntil(1), block.timestamp + 1 days);
    }

    function test_rate_zero_marks_paid_without_charge() public {
        vm.prank(admin);
        tank.setPoolRate(0);
        vm.prank(reader);
        tank.settle(2, 1);                      // bob, empty tank, nothing to pay
        assertEq(tank.paidUntil(2), block.timestamp + 1 days);
        assertEq(treasury.balance, 0);
    }

    // ---------- the treasury ----------

    function test_rejecting_treasury_reverts_whole_settle() public {
        vault.setTreasury(address(new RejectingTreasury()));
        vm.prank(reader);
        vm.expectRevert(ObservedReadTank.TransferFailed.selector);
        tank.settle(1, 1);
        assertEq(tank.tank(alice), 0.01 ether);
        assertEq(tank.paidUntil(1), 0);
    }

    function test_treasury_send_gas_is_bounded() public {
        vault.setTreasury(address(new GreedyTreasury()));
        vm.prank(reader);
        vm.expectRevert(ObservedReadTank.TransferFailed.selector);
        tank.settle(1, 1);
    }

    // ---------- admin ----------

    function test_rate_only_admin_and_capped() public {
        vm.prank(alice);
        vm.expectRevert(ObservedReadTank.NotAdmin.selector);
        tank.setPoolRate(1);
        uint256 max = tank.MAX_POOL_RATE();
        vm.startPrank(admin);
        vm.expectRevert(ObservedReadTank.RateTooHigh.selector);
        tank.setPoolRate(max + 1);
        tank.setPoolRate(max);
        vm.stopPrank();
        assertEq(tank.poolRate(), 0.003 ether);
    }

    function test_free_pool_only_admin() public {
        vm.prank(reader);
        vm.expectRevert(ObservedReadTank.NotAdmin.selector);
        tank.setFreePool(LISTING, true);
    }

    function test_constructor_refuses_zero() public {
        vm.expectRevert(ObservedReadTank.ZeroAddress.selector);
        new ObservedReadTank(address(0), address(observer), adapter);
    }
}
