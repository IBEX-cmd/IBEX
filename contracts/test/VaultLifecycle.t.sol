// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./DeployGraph.t.sol";

interface IWETHLike {
    function deposit() external payable;
}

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
        return _depositOpts(who, true, address(0));
    }

    function _depositOpts(address who, bool autoSnuggle, address ref)
        internal returns (uint256 tokenId)
    {
        _fund(who, 0.05 ether, 100e6);
        vm.startPrank(who);
        IERC20Like(WETH).approve(address(vault), type(uint256).max);
        IERC20Like(USDG).approve(address(vault), type(uint256).max);
        tokenId = vault.deposit(
            POOL_ID, 0.05 ether, 100e6,
            uint24(60),            // width: 60 ticks = 6 spacings (soak-tuned)
            0,                     // rebalanceDelay: none (keeper acts freely)
            autoSnuggle, true,     // autoCompound always on
            block.timestamp + 1800, ref);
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
        uint256 t0 = IERC20Like(UP_TOKEN).balanceOf(treasury);
        vm.prank(alice);
        uint256 earned = vault.claimStakingRewards(tokenId);
        uint256 aliceUp = IERC20Like(UP_TOKEN).balanceOf(alice);
        uint256 treasUp = IERC20Like(UP_TOKEN).balanceOf(treasury) - t0;
        assertGt(aliceUp, 0, "user got UP");
        // user keeps ~96%; allow small accrual drift between reads
        assertApproxEqRel(aliceUp, (pending * 9600) / 10000, 0.02e18, "4pct fee split");
        // drift-proof split check: the treasury's cut of what was ACTUALLY
        // claimed must be exactly 4% (the relative check above alone would
        // tolerate an effective fee up to ~5.9%)
        assertApproxEqRel(treasUp, ((aliceUp + treasUp) * 400) / 10000,
            0.001e18, "treasury got exactly 4pct of claimed");
        assertGt(earned, 0);
    }

    function test_keeper_rebalances_after_push() public {
        uint256 tokenId = _deposit(alice);
        (, int24 lower, int24 upper) = _positionTicks(tokenId);

        // bob pushes price out of range with bounded swaps
        _pushPriceBelow(lower);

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
        // no swaps happened, so the centered position still holds BOTH legs:
        // each must come back (the old gained*gainedU>1 trick passed on
        // 1 wei of a single leg — a strand-one-leg bug would have shipped)
        uint256 gainedW = IERC20Like(WETH).balanceOf(alice) - w0;
        uint256 gainedU = IERC20Like(USDG).balanceOf(alice) - u0;
        assertGt(gainedW, 0.001 ether, "WETH leg returned");
        assertGt(gainedU, 1e6, "USDG leg returned");
    }

    function test_stranger_cannot_withdraw() public {
        uint256 tokenId = _deposit(alice);
        vm.warp(block.timestamp + 1 days);
        vm.prank(bob);
        vm.expectRevert();
        vault.withdraw(tokenId, false);
    }

    function test_manual_snuggle_by_user() public {
        // the product's headline feature: user-initiated rebalance
        uint256 tokenId = _deposit(alice);
        (, int24 lower,) = _positionTicks(tokenId);
        _pushPriceBelow(lower);
        vm.warp(block.timestamp + 600);      // let TWAP catch up
        vm.prank(alice);
        vault.manualSnuggle(tokenId);
        uint256[] memory staked = ICLGaugeLike(GAUGE).stakedValues(address(rewAdapter));
        assertEq(staked.length, 1, "still exactly one staked");
        assertTrue(staked[0] != tokenId, "new NFT after manual snuggle");
        (int24 newLower,) = _positionRange(staked[0]);
        assertTrue(newLower != lower, "range moved");
    }

    function test_manual_snuggle_reverts_in_range() public {
        uint256 tokenId = _deposit(alice);
        vm.prank(alice);
        vm.expectRevert();                   // PositionInRange
        vault.manualSnuggle(tokenId);
    }

    function test_withdraw_returning_nft_to_user() public {
        uint256 tokenId = _deposit(alice);
        vm.warp(block.timestamp + 1 days);
        vm.prank(alice);
        vault.withdraw(tokenId, true);       // unstake + hand the NFT back
        assertEq(_nfpmOwnerOf(tokenId), alice, "user holds the NFT");
    }

    function test_withdraw_works_while_paused() public {
        // exit must never be blocked by an emergency pause
        uint256 tokenId = _deposit(alice);
        vm.warp(block.timestamp + 1 days);
        vm.prank(owner);
        vault.pause();
        uint256 u0 = IERC20Like(USDG).balanceOf(alice);
        vm.prank(alice);
        vault.withdraw(tokenId, false);
        assertGt(IERC20Like(USDG).balanceOf(alice) - u0, 1e6, "exit while paused");
    }

    function test_keeper_blocked_when_autosnuggle_off() public {
        // the user's opt-out promise must gate the keeper
        uint256 tokenId = _depositOpts(alice, false, address(0));
        vm.prank(keeper);
        vm.expectRevert();                   // NotAuthorized
        vault.executeKeeperAction(tokenId, 1);
    }

    function test_min_hold_blocks_instant_withdraw() public {
        uint256 tokenId = _deposit(alice);
        vm.prank(alice);
        vm.expectRevert();                   // MinimumHoldTimeNotMet (1 min)
        vault.withdraw(tokenId, false);
        vm.warp(block.timestamp + 61);
        vm.prank(alice);
        vault.withdraw(tokenId, false);      // now clears
    }

    function test_single_sided_deposit_stakes() public {
        // the natural retail entry: one token in, internal swap to range
        _fund(alice, 0, 100e6);
        vm.startPrank(alice);
        IERC20Like(USDG).approve(address(vault), type(uint256).max);
        uint256 tokenId = vault.depositSingleSided(
            POOL_ID, USDG, 100e6, uint24(60), 0, true, true,
            block.timestamp + 1800, address(0));
        vm.stopPrank();
        uint256[] memory staked = ICLGaugeLike(GAUGE).stakedValues(address(rewAdapter));
        assertEq(staked.length, 1);
        assertEq(staked[0], tokenId, "single-sided position staked");
    }

    function test_referred_claim_pays_referrer() public {
        uint256 tokenId = _depositOpts(alice, true, bob);
        vm.warp(block.timestamp + 3600);
        vm.prank(alice);
        vault.claimStakingRewards(tokenId);
        assertGt(IERC20Like(UP_TOKEN).balanceOf(bob), 0, "referrer paid");
    }

    function test_fee_helper_has_vault_allowance() public {
        // proves the V19-I-06 phantom-pool registration wired the helper's
        // transferFrom rights — without it this reverts on allowance and
        // every SM fee transfer silently strands tokens in the vault
        _fund(address(vault), 0.01 ether, 0);
        uint256 t0 = IERC20Like(WETH).balanceOf(treasury);
        vm.prank(address(sm));
        feeHelper.transferFromVault(WETH, treasury, 0.01 ether);
        assertEq(IERC20Like(WETH).balanceOf(treasury) - t0, 0.01 ether);
    }

    function _pushPriceBelow(int24 lower) internal {
        // wrap fresh WETH: borrowing push capital from the pool broke when
        // LPs drained it (live-state drift, 2026-08-22)
        // budget must exceed the loop's max spend (30 x 0.4 = 12) or the
        // failure mode is an opaque router revert, not the labeled assert
        vm.deal(bob, 14 ether);
        vm.startPrank(bob);
        IWETHLike(WETH).deposit{value: 13 ether}();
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
    }

    function _nfpmOwnerOf(uint256 tokenId) internal view returns (address) {
        (bool ok, bytes memory data) = UP_NFPM.staticcall(
            abi.encodeWithSignature("ownerOf(uint256)", tokenId));
        require(ok, "ownerOf failed");
        return abi.decode(data, (address));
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
