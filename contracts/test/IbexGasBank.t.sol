// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import "../src/IbexGasBank.sol";

contract MockVault {
    mapping(uint256 => address) public ownerOf;
    bool public shouldRevert;
    uint256 public burn = 40_000;      // gas the fake action consumes
    uint256[] private _sink;

    function set(uint256 tokenId, address o) external { ownerOf[tokenId] = o; }
    function setRevert(bool v) external { shouldRevert = v; }
    function setBurn(uint256 b) external { burn = b; }

    function positions(uint256 tokenId) external view returns (
        uint256, bytes32, address, uint24, int24, int24, bool, bool,
        uint64, uint64, uint32, uint32, uint64, uint128, uint128, uint128, uint128) {
        return (tokenId, bytes32(0), ownerOf[tokenId], 0, 0, 0, false, false,
                0, 0, 0, 0, 0, 0, 0, 0, 0);
    }

    function executeKeeperAction(uint256, uint8) external {
        require(!shouldRevert, "gate");
        uint256 g0 = gasleft();
        while (g0 - gasleft() < burn) { _sink.push(g0); }   // burn real gas
        delete _sink;
    }
}

contract IbexGasBankTest is Test {
    MockVault vault;
    IbexGasBank bank;
    address bot = address(0xB07);
    address alice = address(0xA11CE);

    function setUp() public {
        vault = new MockVault();
        bank = new IbexGasBank(address(vault), bot);
        vault.set(7, alice);
        vault.set(8, alice);               // second position, same owner
        vm.deal(alice, 1 ether);
        vm.deal(address(this), 10 ether);
        vm.fee(1 gwei);                    // basefee
        vm.txGasPrice(1 gwei);
    }

    function fund(uint256 amt) internal {
        bank.depositGas{value: amt}(alice);
    }

    function invariant_ok() internal view {
        assertGe(address(bank).balance, bank.tank(alice) + bank.keeperCredit());
    }

    function test_deposit_withdraw_roundtrip() public {
        fund(0.01 ether);
        assertEq(bank.tank(alice), 0.01 ether);
        vm.prank(alice);
        bank.withdrawGas(0.004 ether);
        assertEq(bank.tank(alice), 0.006 ether);
        assertEq(alice.balance, 1 ether + 0.004 ether);
        invariant_ok();
    }

    function test_deposit_zero_address_rejected() public {
        vm.expectRevert(IbexGasBank.ZeroAddress.selector);
        bank.depositGas{value: 1}(address(0));
    }

    function test_withdraw_over_balance_reverts() public {
        fund(0.001 ether);
        vm.prank(alice);
        vm.expectRevert();
        bank.withdrawGas(0.002 ether);
    }

    function test_charge_meters_gas_and_credits_keeper() public {
        fund(0.01 ether);
        vm.prank(bot);
        bank.executeAndCharge(7, 2);
        uint256 charged = 0.01 ether - bank.tank(alice);
        assertGt(charged, 0);
        assertEq(bank.keeperCredit(), charged);
        // the model is the action's burn plus the bank's fixed overhead; the real charge
        // sits ~40 % above it (the metering's own gas). Bound it both ways: never under the
        // model (an undercharge is the operator paying) and never half again over it
        // (ultrareview 2026-10-04: a 60 % tolerance either side passed a badly wrong charge)
        uint256 approx = (vault.burn() + bank.overheadGas()) * 1 gwei;
        assertGe(charged, approx, "charge under the burn + overhead model");
        assertLe(charged, approx * 3 / 2, "charge more than half again over the model");
        invariant_ok();
    }

    function test_only_bot() public {
        fund(0.01 ether);
        vm.expectRevert(IbexGasBank.NotBot.selector);
        bank.executeAndCharge(7, 2);
    }

    function test_price_capped_at_2x_basefee() public {
        fund(1 ether);
        vm.txGasPrice(50 gwei);
        vm.fee(1 gwei);
        vm.prank(bot);
        bank.executeAndCharge(7, 2);
        uint256 charged = 1 ether - bank.tank(alice);
        assertLt(charged, 400_000 * 2 gwei + 1);
    }

    function test_zero_basefee_uses_abs_cap() public {
        // audit F8: a 0 min-basefee chain must not disable the cap
        fund(1 ether);
        vm.fee(0);
        vm.txGasPrice(500 gwei);
        vm.prank(bot);
        bank.executeAndCharge(7, 2);
        uint256 charged = 1 ether - bank.tank(alice);
        assertLt(charged, 400_000 * bank.ABS_PRICE_CAP() + 1);
        invariant_ok();
    }

    function test_tank_too_low_refuses_before_action() public {
        fund(0.0005 ether);              // below MIN_TANK_WEI (0.001)
        vm.prank(bot);
        vm.expectRevert(IbexGasBank.TankTooLow.selector);
        bank.executeAndCharge(7, 2);
        assertEq(bank.tank(alice), 0.0005 ether);
    }

    function test_charge_clamped_to_tank_deterministic() public {
        // audit F9: force charge > tank deterministically at 1 gwei:
        // (1.2M burn + overhead + bank ops) * 1 gwei ~ 0.0013 ether > 0.001 tank
        fund(0.001 ether);
        vault.setBurn(1_200_000);
        vm.prank(bot);
        bank.executeAndCharge(7, 2);
        assertEq(bank.tank(alice), 0);
        assertEq(bank.keeperCredit(), 0.001 ether);
        invariant_ok();
    }

    function test_daily_cap_is_per_owner_across_positions() public {
        // audit F7: cap keys on the OWNER, so two positions share it and a
        // rebalance id-remap cannot reset it
        fund(10 ether);
        vm.startPrank(bot);
        uint256 cap = bank.MAX_CHARGES_PER_DAY();
        for (uint256 i = 0; i < cap; i++) {
            bank.executeAndCharge(i % 2 == 0 ? 7 : 8, 3);   // alternate ids
        }
        vm.expectRevert(IbexGasBank.DailyChargeCapReached.selector);
        bank.executeAndCharge(7, 3);
        vm.expectRevert(IbexGasBank.DailyChargeCapReached.selector);
        bank.executeAndCharge(8, 3);                        // other id: same cap
        vm.stopPrank();
        skip(1 days);
        vm.prank(bot);
        bank.executeAndCharge(7, 3);                        // next day resets
    }

    function test_nonexistent_position() public {
        vm.prank(bot);
        vm.expectRevert(IbexGasBank.PositionDoesNotExist.selector);
        bank.executeAndCharge(99, 1);
    }

    function test_vault_revert_bubbles_and_charges_nothing() public {
        fund(0.01 ether);
        vault.setRevert(true);
        vm.prank(bot);
        vm.expectRevert(bytes("gate"));
        bank.executeAndCharge(7, 2);
        assertEq(bank.tank(alice), 0.01 ether);
        assertEq(bank.keeperCredit(), 0);
    }

    function test_keeper_credit_withdraw_only_owner_and_bounded() public {
        fund(0.01 ether);
        vm.prank(bot);
        bank.executeAndCharge(7, 2);
        uint256 credit = bank.keeperCredit();
        vm.prank(alice);
        vm.expectRevert(IbexGasBank.NotOwner.selector);
        bank.withdrawKeeperCredit(alice, credit);
        address sink = address(0x51);
        bank.withdrawKeeperCredit(sink, credit);
        assertEq(sink.balance, credit);
        vm.expectRevert();
        bank.withdrawKeeperCredit(sink, 1);
    }

    function test_two_step_owner() public {
        // audit F6
        vm.prank(alice);
        vm.expectRevert(IbexGasBank.NotOwner.selector);
        bank.transferOwner(alice);
        vm.expectRevert(IbexGasBank.ZeroAddress.selector);
        bank.transferOwner(address(0));
        bank.transferOwner(alice);
        assertEq(bank.owner(), address(this));   // unchanged until accept
        vm.expectRevert(IbexGasBank.NotOwner.selector);
        bank.acceptOwner();                      // wrong caller
        vm.prank(alice);
        bank.acceptOwner();
        assertEq(bank.owner(), alice);
        assertEq(bank.pendingOwner(), address(0));
    }

    function test_reentrant_withdraw_blocked() public {
        // audit F1: a contract owner reentering withdrawGas hits the mutex
        Reenterer r = new Reenterer(bank);
        bank.depositGas{value: 0.01 ether}(address(r));
        vm.expectRevert(IbexGasBank.TransferFailed.selector);
        r.attack();
        assertEq(bank.tank(address(r)), 0.01 ether);   // nothing left the tank
    }

    function test_admin_setters_gated() public {
        vm.prank(alice);
        vm.expectRevert(IbexGasBank.NotOwner.selector);
        bank.setBot(alice);
        bank.setBot(alice);
        assertEq(bank.bot(), alice);
        vm.expectRevert(bytes("overhead>max"));
        bank.setOverheadGas(200_000);
        bank.setOverheadGas(80_000);
        assertEq(bank.overheadGas(), 80_000);
    }
}

contract Reenterer {
    IbexGasBank bank;
    constructor(IbexGasBank b) { bank = b; }
    function attack() external { bank.withdrawGas(0.005 ether); }
    receive() external payable {
        bank.withdrawGas(0.005 ether);   // reenter — must hit the mutex
    }
}
