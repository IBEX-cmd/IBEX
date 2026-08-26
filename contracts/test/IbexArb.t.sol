// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import "../src/IbexArb.sol";

interface IWETH9 {
    function deposit() external payable;
}

/// Fork tests (run with --fork-url; live RH chain state):
///   1. legs execute atomically and revert as one unit when no profit exists
///   2. a manufactured v2 divergence is profitably closed by the arb
contract IbexArbTest is Test {
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address constant WETH = 0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73;
    address constant UP = 0x57C0E45cB534413D1C20A4240955d6bB250BB4F1;
    address constant ROUTER = 0xC062b870E813fcA720f1e002c234369Ab3aB9415;
    address constant V2PAIR = 0x87086329B677c94dF4dA5DFE9a8DA90C73c535bf;

    IbexArb arb;
    address bot = address(0xB07);

    function setUp() public {
        arb = new IbexArb(bot, USDG, WETH, UP, ROUTER, V2PAIR, int24(10), int24(200));
        // float: wrap ETH -> WETH -> USDG via the router (deal() slot-detection
        // is unreliable on proxied tokens; the swap path always works on fork)
        vm.deal(address(this), 2 ether);
        IWETH9(WETH).deposit{value: 1 ether}();
        IERC20(WETH).approve(ROUTER, type(uint256).max);
        uint256 usdgOut = ISlipstreamRouter(ROUTER).exactInputSingle(
            ISlipstreamRouter.ExactInputSingleParams(
                WETH, USDG, int24(10), address(this),
                block.timestamp + 600, 0.2 ether, 0, 0));
        IERC20(USDG).transfer(address(arb), usdgOut);   // ~$500 float
    }

    function test_only_bot_or_owner() public {
        vm.prank(address(0xDEAD));
        vm.expectRevert(IbexArb.NotBot.selector);
        arb.arb(true, 1e6, 0);
    }

    function test_no_profit_reverts_atomically() public {
        uint256 floatBefore = IERC20(USDG).balanceOf(address(arb));
        // balanced-ish pools: a 100 USDG cycle cannot beat ~1.33% fees +
        // demand min profit of 5 USDG on top -> must revert as one unit
        vm.prank(bot);
        vm.expectRevert();
        arb.arb(false, 100e6, 5e6);
        assertEq(IERC20(USDG).balanceOf(address(arb)), floatBefore,
                 "atomic revert must restore full float");
        assertEq(IERC20(UP).balanceOf(address(arb)), 0);
        assertEq(IERC20(WETH).balanceOf(address(arb)), 0);
    }

    function test_manufactured_divergence_is_profitable() public {
        // whale buys UP hard on the v2 pair -> UP becomes EXPENSIVE there
        // vs the CL route -> arb: buy UP via CL, sell into v2 (v2First=false)
        IWETH9(WETH).deposit{value: 0.8 ether}();
        uint256 whaleUsdg = ISlipstreamRouter(ROUTER).exactInputSingle(
            ISlipstreamRouter.ExactInputSingleParams(
                WETH, USDG, int24(10), address(this),
                block.timestamp + 600, 0.8 ether, 0, 0));   // ~$2000
        IV2Pair pair = IV2Pair(V2PAIR);
        uint256 upOut = pair.getAmountOut(whaleUsdg, USDG);
        IERC20(USDG).transfer(V2PAIR, whaleUsdg);
        // token0 = UP -> UP out is amount0Out
        pair.swap(upOut, 0, address(this), "");

        uint256 before = IERC20(USDG).balanceOf(address(arb));
        vm.prank(bot);
        arb.arb(false, 300e6, 1e6);        // demand >= 1 USDG profit on $300
        uint256 afterBal = IERC20(USDG).balanceOf(address(arb));
        assertGt(afterBal, before + 1e6, "profit realized");
        emit log_named_uint("profit (USDG 6dp)", afterBal - before);
    }

    function test_v2first_direction_profitable() public {
        // audit F7: whale SELLS UP into the pair -> UP cheap on v2 ->
        // arb buys on v2 first (v2First=true), exits via CL legs
        IWETH9(WETH).deposit{value: 0.5 ether}();
        uint256 upBought = ISlipstreamRouter(ROUTER).exactInputSingle(
            ISlipstreamRouter.ExactInputSingleParams(
                WETH, UP, int24(200), address(this),
                block.timestamp + 600, 0.5 ether, 0, 0));
        IV2Pair pair = IV2Pair(V2PAIR);
        uint256 usdgOut = pair.getAmountOut(upBought, UP);
        IERC20(UP).transfer(V2PAIR, upBought);
        pair.swap(0, usdgOut, address(this), "");   // token0=UP -> USDG is amount1

        uint256 beforeBal = IERC20(USDG).balanceOf(address(arb));
        vm.prank(bot);
        arb.arb(true, 300e6, 1e6);
        assertGt(IERC20(USDG).balanceOf(address(arb)), beforeBal + 1e6);
    }

    function test_no_loss_invariant_fuzz(bool v2First, uint96 amountRaw) public {
        // audit F7: ANY bot params with minProfit=0 either revert or end >= start
        uint256 amountIn = 1e6 + uint256(amountRaw) % 400e6;
        uint256 beforeBal = IERC20(USDG).balanceOf(address(arb));
        vm.prank(bot);
        try arb.arb(v2First, amountIn, 0) {
            assertGe(IERC20(USDG).balanceOf(address(arb)), beforeBal);
        } catch {
            assertEq(IERC20(USDG).balanceOf(address(arb)), beforeBal);
        }
        assertEq(IERC20(UP).balanceOf(address(arb)), 0);
        assertEq(IERC20(WETH).balanceOf(address(arb)), 0);
    }

    function test_two_step_owner_and_setbot() public {
        arb.setBot(address(0));                    // kill switch (F12)
        vm.prank(bot);
        vm.expectRevert(IbexArb.NotBot.selector);
        arb.arb(false, 1e6, 0);
        arb.setBot(bot);
        vm.expectRevert(IbexArb.ZeroAddress.selector);
        arb.transferOwner(address(0));
        arb.transferOwner(bot);
        assertEq(arb.owner(), address(this));
        vm.prank(bot);
        arb.acceptOwner();
        assertEq(arb.owner(), bot);
    }

    function test_withdraw_owner_only() public {
        vm.prank(bot);
        vm.expectRevert(IbexArb.NotOwner.selector);
        arb.withdraw(USDG, bot, 1);
        uint256 bal = IERC20(USDG).balanceOf(address(arb));
        uint256 mine = IERC20(USDG).balanceOf(address(this));
        arb.withdraw(USDG, address(this), bal);
        assertEq(IERC20(USDG).balanceOf(address(this)), mine + bal);
        assertEq(IERC20(USDG).balanceOf(address(arb)), 0);
    }
}
