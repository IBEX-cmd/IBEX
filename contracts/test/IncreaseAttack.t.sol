// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./DeployGraph.t.sol";
import "../src/libraries/SnuggleRebalanceLib.sol";
import "../src/interfaces/IRewardAdapter.sol";

interface IERC20I {
    function balanceOf(address) external view returns (uint256);
    function approve(address, uint256) external returns (bool);
    function transfer(address, uint256) external returns (bool);
}

interface ITransparentProxy {
    function upgradeTo(address) external;
}

interface IGauge2 {
    function earned(address account, uint256 tokenId) external view returns (uint256);
    function stakedValues(address depositor) external view returns (uint256[] memory);
}

/// @dev Test-only vault impl that exposes executeIncrease via two wrappers:
///      - increaseLiquidity: the FAITHFUL production wrapper (depositor = owner, owner-gated).
///      - increaseLiquidityAs: a DELIBERATELY-WRONG wrapper that forwards an arbitrary
///        `depositor`, used only to characterize what the library trusts.
contract SnuggleVaultIncreaseTest is SnuggleVaultUpgradeable {
    function increaseLiquidity(
        uint256 tokenId, uint256 a0, uint256 a1, uint256 min0, uint256 min1, uint256 deadline
    ) external nonReentrant whenNotPaused returns (uint128 liq, uint256 used0, uint256 used1) {
        UserPosition storage pos = positions[tokenId];
        if (pos.owner != msg.sender) revert NotPositionOwner();
        PoolConfig storage pc = approvedPools[pos.poolId];
        return SnuggleRebalanceLib.executeIncrease(
            pos, pc,
            SnuggleRebalanceLib.IncreaseParams(tokenId, a0, a1, twapInterval, deadline),
            SnuggleRebalanceLib.FeeConfig(
                stakingManager, performanceFeeBps, referralFeeBps,
                referrer[msg.sender], treasury, feeExempt[msg.sender]),
            msg.sender, pos.owner
        );
    }

    function increaseLiquidityAs(
        uint256 tokenId, address depositor,
        uint256 a0, uint256 a1, uint256 min0, uint256 min1, uint256 deadline
    ) external nonReentrant returns (uint128 liq, uint256 used0, uint256 used1) {
        UserPosition storage pos = positions[tokenId];
        PoolConfig storage pc = approvedPools[pos.poolId];
        return SnuggleRebalanceLib.executeIncrease(
            pos, pc,
            SnuggleRebalanceLib.IncreaseParams(tokenId, a0, a1, twapInterval, deadline),
            SnuggleRebalanceLib.FeeConfig(
                stakingManager, performanceFeeBps, referralFeeBps,
                referrer[depositor], treasury, feeExempt[depositor]),
            depositor, pos.owner
        );
    }
}

contract IncreaseAttackTest is DeployGraphTest {
    address constant GAUGE = 0xC39791dF403a77E8Fb0f614d60eD96f790b69343;
    bytes32 constant POOL_ID = keccak256("up:WETH/USDG");

    address alice = makeAddr("alice_inc");
    address bob = makeAddr("bob_inc");

    SnuggleVaultIncreaseTest vinc;

    function setUp() public override {
        super.setUp();
        // Upgrade the proxy in place to the test impl that exposes the increase wrapper.
        // Storage layout is identical (pure subclass), library is linked the same way.
        SnuggleVaultIncreaseTest newImpl = new SnuggleVaultIncreaseTest();
        vm.prank(proxyAdmin);
        ITransparentProxy(address(vault)).upgradeTo(address(newImpl));
        vinc = SnuggleVaultIncreaseTest(payable(address(vault)));
    }

    function _fund(address who, uint256 wethAmt, uint256 usdgAmt) internal {
        vm.startPrank(POOL);
        if (wethAmt > 0) IERC20I(WETH).transfer(who, wethAmt);
        if (usdgAmt > 0) IERC20I(USDG).transfer(who, usdgAmt);
        vm.stopPrank();
    }

    function _deposit(address who) internal returns (uint256 tokenId) {
        _fund(who, 0.05 ether, 100e6);
        vm.startPrank(who);
        IERC20I(WETH).approve(address(vault), type(uint256).max);
        IERC20I(USDG).approve(address(vault), type(uint256).max);
        tokenId = vault.deposit(
            POOL_ID, 0.05 ether, 100e6,
            uint24(60), 0, true, true,
            block.timestamp + 1800, address(0));
        vm.stopPrank();
    }

    // ─────────────────────────────────────────────────────────────────────────
    // #1 FEE AVOIDANCE — a normal increase DOES charge the performance fee on the
    //    swept staking rewards. It is NOT a fee-free harvest.
    // ─────────────────────────────────────────────────────────────────────────
    function test_increase_charges_perf_fee_on_rewards() public {
        uint256 tokenId = _deposit(alice);
        vm.warp(block.timestamp + 3600);
        uint256 pending = IGauge2(GAUGE).earned(address(rewAdapter), tokenId);
        assertGt(pending, 0, "no emissions accrued");

        uint256 tTreas0 = IERC20I(UP_TOKEN).balanceOf(treasury);
        uint256 aUp0 = IERC20I(UP_TOKEN).balanceOf(alice);

        _fund(alice, 0.02 ether, 40e6);
        vm.startPrank(alice);
        (uint128 liq,,) = vinc.increaseLiquidity(tokenId, 0.02 ether, 40e6, 0, 0, block.timestamp + 600);
        vm.stopPrank();

        assertGt(liq, 0, "no liquidity added");
        uint256 treasGot = IERC20I(UP_TOKEN).balanceOf(treasury) - tTreas0;
        uint256 aliceGot = IERC20I(UP_TOKEN).balanceOf(alice) - aUp0;
        // fee WAS taken: treasury received ~4% of the realized rewards
        assertGt(treasGot, 0, "perf fee NOT charged on increase -> fee-free harvest");
        assertApproxEqRel(treasGot, ((aliceGot + treasGot) * 400) / 10000, 0.02e18, "not ~4pct");
        // position is re-staked afterwards
        assertTrue(rewAdapter.isStaked(tokenId), "position not re-staked");
    }

    // ─────────────────────────────────────────────────────────────────────────
    // #1b ZERO-AMOUNT call: cannot be used to harvest fee-free. It reverts wholesale
    //     (increaseLiquidity(0,0) -> 0 liquidity -> pool.mint requires amount>0), so the
    //     unstake+fee are rolled back. No state change, no harvest.
    // ─────────────────────────────────────────────────────────────────────────
    function test_zero_amount_increase_reverts() public {
        uint256 tokenId = _deposit(alice);
        vm.warp(block.timestamp + 3600);
        vm.prank(alice);
        vm.expectRevert();
        vinc.increaseLiquidity(tokenId, 0, 0, 0, 0, block.timestamp + 600);
        // still staked, untouched
        assertTrue(rewAdapter.isStaked(tokenId), "zero-call mutated stake state");
    }

    // ─────────────────────────────────────────────────────────────────────────
    // #3 RESTAKE FAILURE is SILENTLY TOLERATED. If the gauge re-stake reverts, the
    //    library swallows it (tryStake try/catch) and RETURNS SUCCESS, leaving the
    //    position unstaked and no longer earning emissions — the exact known bug.
    // ─────────────────────────────────────────────────────────────────────────
    function test_restake_failure_reverts_instead_of_silently_unstaking() public {
        uint256 tokenId = _deposit(alice);
        vm.warp(block.timestamp + 3600);
        assertTrue(rewAdapter.isStaked(tokenId), "precondition: staked");

        // Make the re-stake fail (as a flaky gauge would). The FIRST stake call in this
        // tx is the re-stake at the end of executeIncrease.
        vm.mockCallRevert(
            address(rewAdapter),
            abi.encodeWithSelector(IRewardAdapter.stake.selector),
            "gauge boom");

        _fund(alice, 0.02 ether, 40e6);
        vm.startPrank(alice);
        // FIXED (M-1): tryStake swallows failures, so executeIncrease now
        // checks the position actually went back into the gauge and reverts if
        // it did not. Adding funds must never silently stop a position
        // earning — that is the failure that already cost a live position.
        vm.expectRevert(SnuggleRebalanceLib.RestakeFailed.selector);
        vinc.increaseLiquidity(tokenId, 0.02 ether, 40e6, 0, 0, block.timestamp + 600);
        vm.stopPrank();
        vm.clearMockedCalls();

        // and because it reverted, nothing moved: still staked, as it began
        assertTrue(rewAdapter.isStaked(tokenId), "position should be untouched after the revert");
    }

    // ─────────────────────────────────────────────────────────────────────────
    // #ACCOUNTING / TRUST — the library pays swept earnings to `depositor`, not to
    //    pos.owner. A wrapper that lets depositor != owner (e.g. a "top up a friend's
    //    position" feature) lets the caller STEAL the owner's pending staking rewards.
    // ─────────────────────────────────────────────────────────────────────────
    function test_third_party_cannot_fund_and_take_owner_rewards() public {
        uint256 tokenId = _deposit(alice);       // alice owns it
        vm.warp(block.timestamp + 3600);
        uint256 pending = IGauge2(GAUGE).earned(address(rewAdapter), tokenId);
        assertGt(pending, 0);

        uint256 bobUp0 = IERC20I(UP_TOKEN).balanceOf(bob);
        uint256 aliceUp0 = IERC20I(UP_TOKEN).balanceOf(alice);

        // bob tops up alice's position, naming HIMSELF as depositor.
        _fund(bob, 0.02 ether, 40e6);
        vm.startPrank(bob);
        IERC20I(WETH).approve(address(vault), type(uint256).max);
        IERC20I(USDG).approve(address(vault), type(uint256).max);
        vm.expectRevert(SnuggleRebalanceLib.NotOwner.selector);
        vinc.increaseLiquidityAs(tokenId, bob, 0.02 ether, 40e6, 0, 0, block.timestamp + 600);
        vm.stopPrank();

        // FIXED (H-1), two ways. Policy: only the owner may fund their own
        // position, so bob's attempt is refused outright. Structure: funder and
        // owner are separate parameters, so if that policy is ever relaxed to
        // allow topping up a friend's position, the earnings still follow the
        // owner rather than whoever paid. The policy check is what this asserts;
        // the separation is what makes relaxing it safe.
        assertEq(IERC20I(UP_TOKEN).balanceOf(bob) - bobUp0, 0, "funder must gain nothing");
        assertEq(IERC20I(UP_TOKEN).balanceOf(alice) - aliceUp0, 0, "nothing should have moved at all");
    }
}
