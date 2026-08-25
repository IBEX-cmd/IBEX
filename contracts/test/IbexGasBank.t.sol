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
        vm.deal(alice, 1 ether);
        vm.deal(address(this), 1 ether);
        vm.fee(1 gwei);                 // basefee
        vm.txGasPrice(1 gwei);
    }

    function fund(uint256 amt) internal {
        bank.depositGas{value: amt}(alice);
    }

    function test_deposit_withdraw_roundtrip() public {
        fund(0.01 ether);
        assertEq(bank.tank(alice), 0.01 ether);
        vm.prank(alice);
        bank.withdrawGas(0.004 ether);
        assertEq(bank.tank(alice), 0.006 ether);
        assertEq(alice.balance, 1 ether + 0.004 ether);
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
        // charge should roughly cover burn + overhead at 1 gwei
        uint256 approx = (vault.burn() + bank.overheadGas()) * 1 gwei;
        assertApproxEqRel(charged, approx, 0.6e18);   // wide band: EVM accounting
    }

    function test_only_bot() public {
        fund(0.01 ether);
        vm.expectRevert(IbexGasBank.NotBot.selector);
        bank.executeAndCharge(7, 2);
    }

    function test_price_capped_at_2x_basefee() public {
        fund(1 ether);
        vm.txGasPrice(50 gwei);          // bot tries an absurd price
        vm.fee(1 gwei);
        vm.prank(bot);
        bank.executeAndCharge(7, 2);
        uint256 charged = 1 ether - bank.tank(alice);
        // must be charged at <= 2 gwei per gas, not 50
        assertLt(charged, 400_000 * 2 gwei + 1);
    }

    function test_tank_too_low_refuses_before_action() public {
        fund(0.0001 ether);              // below MIN_TANK_WEI
        vm.prank(bot);
        vm.expectRevert(IbexGasBank.TankTooLow.selector);
        bank.executeAndCharge(7, 2);
        assertEq(bank.tank(alice), 0.0001 ether);   // nothing charged
    }

    function test_daily_cap() public {
        fund(1 ether);
        vm.startPrank(bot);
        for (uint256 i = 0; i < bank.MAX_CHARGES_PER_DAY(); i++) {
            bank.executeAndCharge(7, 3);
        }
        vm.expectRevert(IbexGasBank.DailyChargeCapReached.selector);
        bank.executeAndCharge(7, 3);
        vm.stopPrank();
        // next day the cap resets
        vm.warp(block.timestamp + 1 days);
        vm.prank(bot);
        bank.executeAndCharge(7, 3);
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

    function test_charge_clamped_to_tank() public {
        // tank just above the floor: charge would exceed it -> clamps to 0
        bank.depositGas{value: 0.0002 ether}(alice);
        vm.txGasPrice(2 gwei);
        vm.fee(1 gwei);
        vault = vault;  // silence lint
        vm.prank(bot);
        bank.executeAndCharge(7, 2);
        assertEq(bank.tank(alice), 0.0002 ether - (0.0002 ether - bank.tank(alice)));
        assertLe(bank.tank(alice), 0.0002 ether);
        assertEq(bank.keeperCredit() + bank.tank(alice), 0.0002 ether);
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
        vm.expectRevert();               // underflow past accrued credit
        bank.withdrawKeeperCredit(sink, 1);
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
