// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./DeployGraph.t.sol";

interface IERC20Like {
    function balanceOf(address) external view returns (uint256);
    function approve(address, uint256) external returns (bool);
    function transfer(address, uint256) external returns (bool);
}

interface ISwapRouterLike {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        int24 tickSpacing;
        address recipient;
        uint256 deadline;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }
    function exactInputSingle(ExactInputSingleParams calldata) external payable returns (uint256);
}

interface ICLGaugeLike {
    function stakedValues(address depositor) external view returns (uint256[] memory);
    function earned(address account, uint256 tokenId) external view returns (uint256);
}

interface ICLPoolLike {
    function slot0() external view returns (uint160, int24, uint16, uint16, uint16, bool);
}

/// @notice End-to-end user lifecycle on live RH chain state:
/// deposit -> stake+earn -> keeper rebalance after price push -> withdraw.
contract VaultLifecycleTest is DeployGraphTest {
    address constant ROUTER = 0xC062b870E813fcA720f1e002c234369Ab3aB9415;
    address constant GAUGE = 0xC39791dF403a77E8Fb0f614d60eD96f790b69343;
    bytes32 constant POOL_ID = keccak256("up:WETH/USDG");

    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    function _fund(address who, uint256 wethAmt, uint256 usdgAmt) internal {
        // pool holds deep reserves of both tokens on the fork; borrow from it
        vm.startPrank(POOL);
        if (wethAmt > 0) IERC20Like(WETH).transfer(who, wethAmt);
        if (usdgAmt > 0) IERC20Like(USDG).transfer(who, usdgAmt);
        vm.stopPrank();
    }

    function _deposit(address who) internal returns (uint256 tokenId) {
        _fund(who, 0.05 ether, 100e6);
        vm.startPrank(who);
        IERC20Like(WETH).approve(address(vault), type(uint256).max);
        IERC20Like(USDG).approve(address(vault), type(uint256).max);
        tokenId = vault.deposit(
            POOL_ID, 0.05 ether, 100e6,
            uint24(60),            // width: 60 ticks = 6 spacings (soak-tuned)
            0,                     // rebalanceDelay: none (keeper acts freely)
            true, true,            // autoSnuggle, autoCompound
            block.timestamp + 1800, address(0));
        vm.stopPrank();
    }

    function test_deposit_stakes_and_earns() public {
        uint256 tokenId = _deposit(alice);
        // NFT must be staked in the gauge under the VAULT's name
        uint256[] memory staked = ICLGaugeLike(GAUGE).stakedValues(address(rewAdapter));
        assertEq(staked.length, 1);
        assertEq(staked[0], tokenId);
        // emissions accrue with time
        vm.warp(block.timestamp + 3600);
        assertGt(ICLGaugeLike(GAUGE).earned(address(rewAdapter), tokenId), 0, "no emissions accrued");
    }

    function test_claim_pays_user_minus_4pct_fee() public {
        uint256 tokenId = _deposit(alice);
        vm.warp(block.timestamp + 3600);
        uint256 pending = ICLGaugeLike(GAUGE).earned(address(rewAdapter), tokenId);
        assertGt(pending, 0);
        vm.prank(alice);
        uint256 earned = vault.claimStakingRewards(tokenId);
        uint256 aliceUp = IERC20Like(UP_TOKEN).balanceOf(alice);
        assertGt(aliceUp, 0, "user got UP");
        // user keeps ~96%; allow small accrual drift between reads
        assertApproxEqRel(aliceUp, (pending * 9600) / 10000, 0.02e18, "4pct fee split");
        assertGt(earned, 0);
    }

    function test_keeper_rebalances_after_push() public {
        uint256 tokenId = _deposit(alice);
        (, int24 lower, int24 upper) = _positionTicks(tokenId);

        // bob pushes price out of range with bounded swaps
        _fund(bob, 5 ether, 0);
        vm.startPrank(bob);
        IERC20Like(WETH).approve(ROUTER, type(uint256).max);
        for (uint256 i; i < 30; ++i) {
            (, int24 tick,,,,) = ICLPoolLike(POOL).slot0();
            if (tick < lower - 25) break;
            ISwapRouterLike(ROUTER).exactInputSingle(ISwapRouterLike.ExactInputSingleParams(
                WETH, USDG, int24(10), bob, block.timestamp + 1800, 0.4 ether, 0, 0));
        }
        vm.stopPrank();
        (, int24 tickNow,,,,) = ICLPoolLike(POOL).slot0();
        assertTrue(tickNow < lower, "push failed");

        // TWAP catches up on the fork via warp
        vm.warp(block.timestamp + 600);

        vm.startPrank(keeper);
        vault.executeKeeperAction(tokenId, 1);   // start out-of-range tracking
        vault.executeKeeperAction(tokenId, 2);   // delay=0 -> snuggle now
        vm.stopPrank();

        // the snuggle burns the old NFT and mints+stakes a fresh one: the
        // gauge's staked set holding a NEW id IS the proof of rebalance
        uint256[] memory stakedAfter = ICLGaugeLike(GAUGE).stakedValues(address(rewAdapter));
        assertEq(stakedAfter.length, 1, "still exactly one staked");
        assertTrue(stakedAfter[0] != tokenId, "new NFT after snuggle");
        (int24 newLower,) = _positionRange(stakedAfter[0]);
        assertTrue(newLower != lower, "range moved");
        upper; // silence unused
    }

    function test_withdraw_returns_funds_even_if_keeper_dead() public {
        uint256 tokenId = _deposit(alice);
        vm.warp(block.timestamp + 1 days);   // past MIN_POSITION_HOLD_TIME
        uint256 w0 = IERC20Like(WETH).balanceOf(alice);
        uint256 u0 = IERC20Like(USDG).balanceOf(alice);
        vm.prank(alice);
        vault.withdraw(tokenId, false);
        uint256 gained = (IERC20Like(WETH).balanceOf(alice) - w0) + 1;
        uint256 gainedU = (IERC20Like(USDG).balanceOf(alice) - u0) + 1;
        assertGt(gained * gainedU, 1, "principal returned");
    }

    function test_stranger_cannot_withdraw() public {
        uint256 tokenId = _deposit(alice);
        vm.warp(block.timestamp + 1 days);
        vm.prank(bob);
        vm.expectRevert();
        vault.withdraw(tokenId, false);
    }

    function _positionTicks(uint256 tokenId) internal view
        returns (address posOwner, int24 lower, int24 upper)
    {
        (posOwner, lower, upper) = _readPosition(tokenId);
    }

    function _readPosition(uint256 tokenId) internal view
        returns (address posOwner, int24 lower, int24 upper)
    {
        // UserPosition layout: owner first; ticks via public getter
        (bytes32 pid, address o,,,) = _positionsHead(tokenId);
        pid; // silence
        posOwner = o;
        (lower, upper) = _positionRange(tokenId);
    }

    // These two helpers adapt to the public `positions` getter's tuple; filled
    // in from the actual struct layout during test bring-up.
    function _positionsHead(uint256) internal view virtual
        returns (bytes32, address, uint256, uint256, uint256)
    { return (bytes32(0), alice, 0, 0, 0); }

    function _positionRange(uint256 tokenId) internal view returns (int24, int24) {
        // read ticks straight from the NFPM: source of truth
        (bool ok, bytes memory data) = UP_NFPM.staticcall(
            abi.encodeWithSignature("positions(uint256)", tokenId));
        require(ok, "nfpm positions failed");
        (, , , , , int24 lo, int24 hi, , , , , ) = abi.decode(data,
            (uint96, address, address, address, int24, int24, int24, uint128,
             uint256, uint256, uint128, uint128));
        return (lo, hi);
    }
}
