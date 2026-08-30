// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./DeployGraph.t.sol";
import "../src/libraries/SnuggleRebalanceLib.sol";
import "../src/interfaces/IRewardAdapter.sol";
import "../src/interfaces/IPositionAdapter.sol";

interface IERC20J {
    function balanceOf(address) external view returns (uint256);
    function approve(address, uint256) external returns (bool);
    function transfer(address, uint256) external returns (bool);
}

/// @notice Adversarial pre-deploy audit of the PRODUCTION increaseLiquidity() and
///         stakePosition() (the real proxy impl, not a test subclass). Every test
///         is mutation-checked: the comment above each asserts what breaks it.
contract IncreaseStakeAuditTest is DeployGraphTest {
    address constant GAUGE = 0xC39791dF403a77E8Fb0f614d60eD96f790b69343;
    bytes32 constant POOL_ID = keccak256("up:WETH/USDG");

    address alice = makeAddr("alice_aud");
    address bob   = makeAddr("bob_aud");   // the attacker / griefer

    function _fund(address who, uint256 wethAmt, uint256 usdgAmt) internal {
        vm.startPrank(POOL);
        if (wethAmt > 0) IERC20J(WETH).transfer(who, wethAmt);
        if (usdgAmt > 0) IERC20J(USDG).transfer(who, usdgAmt);
        vm.stopPrank();
    }

    function _approve(address who) internal {
        vm.startPrank(who);
        IERC20J(WETH).approve(address(vault), type(uint256).max);
        IERC20J(USDG).approve(address(vault), type(uint256).max);
        vm.stopPrank();
    }

    // A normally-staked position (deposit auto-stakes).
    function _depositStaked(address who) internal returns (uint256 tokenId) {
        _fund(who, 0.05 ether, 100e6);
        _approve(who);
        vm.prank(who);
        tokenId = vault.deposit(
            POOL_ID, 0.05 ether, 100e6,
            uint24(60), 0, true, true,
            block.timestamp + 1800, address(0));
        assertTrue(rewAdapter.isStaked(tokenId), "precondition: staked");
    }

    // A position whose gauge-stake FAILED at deposit time -> left UNSTAKED, NFT in
    // vault, positions[] record present. This is exactly the state stakePosition
    // exists to repair.
    function _depositUnstaked(address who) internal returns (uint256 tokenId) {
        _fund(who, 0.05 ether, 100e6);
        _approve(who);
        vm.mockCallRevert(
            address(rewAdapter),
            abi.encodeWithSelector(IRewardAdapter.stake.selector),
            "gauge boom");
        vm.prank(who);
        tokenId = vault.deposit(
            POOL_ID, 0.05 ether, 100e6,
            uint24(60), 0, true, true,
            block.timestamp + 1800, address(0));
        vm.clearMockedCalls();
        assertFalse(rewAdapter.isStaked(tokenId), "precondition: unstaked");
    }

    // ─────────────────────────────────────────────────────────────────────────
    // DEADLINE lives in the LIBRARY now. Verify the production wrapper cannot be
    // reached in a way that bypasses it: a past deadline reverts Expired.
    // MUTATION: a future deadline does NOT revert Expired (it proceeds to add).
    // ─────────────────────────────────────────────────────────────────────────
    function test_deadline_enforced_in_library() public {
        uint256 tokenId = _depositStaked(alice);
        _fund(alice, 0.02 ether, 40e6);
        vm.prank(alice);
        vm.expectRevert(SnuggleRebalanceLib.Expired.selector);
        vault.increaseLiquidity(tokenId, 0.02 ether, 40e6, block.timestamp - 1);

        // MUTATION side: a valid deadline gets past the Expired check (proves the
        // revert above is the deadline gate, not something incidental).
        vm.prank(alice);
        uint128 liq = vault.increaseLiquidity(tokenId, 0.02 ether, 40e6, block.timestamp + 600);
        assertGt(liq, 0, "valid-deadline add should proceed");
    }

    // ─────────────────────────────────────────────────────────────────────────
    // H-1 re-verify on the PRODUCTION wrapper: a non-owner cannot increase someone
    // else's position (owner != funder -> NotOwner), so no path conflates them.
    // MUTATION: the owner CAN (owner == funder).
    // ─────────────────────────────────────────────────────────────────────────
    function test_only_owner_can_increase() public {
        uint256 tokenId = _depositStaked(alice);
        _fund(bob, 0.02 ether, 40e6);
        _approve(bob);
        vm.prank(bob);
        vm.expectRevert(SnuggleRebalanceLib.NotOwner.selector);
        vault.increaseLiquidity(tokenId, 0.02 ether, 40e6, block.timestamp + 600);

        // owner path works
        _fund(alice, 0.02 ether, 40e6);
        vm.prank(alice);
        uint128 liq = vault.increaseLiquidity(tokenId, 0.02 ether, 40e6, block.timestamp + 600);
        assertGt(liq, 0, "owner add should proceed");
    }

    // ─────────────────────────────────────────────────────────────────────────
    // M-2 SCRUTINY. The only MEV protection on the zero-min add is the TWAP/spot
    // divergence guard. Prove it is ACTIVE and characterise its true width on the
    // launch pool: tickSpacing=10 -> maxDiv = 10*10 = 100 ticks ~= 1.0% (NOT the
    // 10.5% cap). Spot pushed 1 tick beyond the window reverts; inside it proceeds.
    // MUTATION: at div = 0 the guard does NOT fire (the add executes).
    // ─────────────────────────────────────────────────────────────────────────
    function test_divergence_guard_active_and_tight() public {
        uint256 tokenId = _depositStaked(alice);
        _fund(alice, 0.02 ether, 40e6);

        int24 twap = posAdapter.getTWAPTick(POOL, vault.twapInterval());
        int24 maxDiv = 100; // tickSpacing(10) * 10, below the 1000 cap

        // spot one tick OUTSIDE the window -> revert
        vm.mockCall(
            address(posAdapter),
            abi.encodeWithSelector(IPositionAdapter.getCurrentTick.selector, POOL),
            abi.encode(int24(twap + maxDiv + 1)));
        vm.prank(alice);
        vm.expectRevert(SnuggleRebalanceLib.TWAPDivergence.selector);
        vault.increaseLiquidity(tokenId, 0.02 ether, 40e6, block.timestamp + 600);
        vm.clearMockedCalls();

        // MUTATION side: spot == twap (div 0) -> guard passes, real add executes.
        vm.mockCall(
            address(posAdapter),
            abi.encodeWithSelector(IPositionAdapter.getCurrentTick.selector, POOL),
            abi.encode(int24(twap)));
        vm.prank(alice);
        uint128 liq = vault.increaseLiquidity(tokenId, 0.02 ether, 40e6, block.timestamp + 600);
        vm.clearMockedCalls();
        assertGt(liq, 0, "in-window add must proceed");
    }

    // ─────────────────────────────────────────────────────────────────────────
    // stakePosition IS open to anyone. Prove a third party (bob) can stake ALICE's
    // unstaked position, and that alice is not harmed: she stays owner and can
    // still fully withdraw. (Attacks the "only benefits the owner" premise on the
    // benign axis — funds are safe.)
    // MUTATION: if executeStake did not actually stake, isStaked would stay false.
    // ─────────────────────────────────────────────────────────────────────────
    function test_only_owner_may_stake_and_ownership_survives() public {
        uint256 tokenId = _depositUnstaked(alice);

        // FIXED: owner-only, matching StakingManager.stakePosition's V17-L-01
        // gate. Leaving it open let a stranger flip a harvestable position into
        // the "must use claimStakingRewards" branch and revert the owner's tx.
        vm.prank(bob);                       // NOT the owner
        vm.expectRevert(SnuggleRebalanceLib.NotOwner.selector);
        vault.stakePosition(tokenId);

        vm.prank(alice);                     // the owner may
        vault.stakePosition(tokenId);
        assertTrue(rewAdapter.isStaked(tokenId), "owner's stake should have taken");

        // alice still owns it and can exit in full (only the owner may withdraw,
        // so a successful alice withdraw proves ownership was untouched).
        uint256 w0 = IERC20J(WETH).balanceOf(alice);
        uint256 u0 = IERC20J(USDG).balanceOf(alice);
        vm.warp(block.timestamp + 120);   // clear MIN_POSITION_HOLD_TIME
        vm.prank(alice);
        vault.withdraw(tokenId, false);
        assertGt(IERC20J(WETH).balanceOf(alice) + IERC20J(USDG).balanceOf(alice),
                 w0 + u0, "alice must recover her principal");
    }

    // ─────────────────────────────────────────────────────────────────────────
    // stakePosition GRIEF: harvest() reverts on a staked position (V16-I-01). An
    // unstaked position is harvestable; a third party's stake flips it into the
    // "must use claimStakingRewards" branch, reverting the owner's pending
    // harvest(). Concrete falsification of "staking only ever benefits the owner":
    // it can revert an owner tx and force a different call. Recoverable -> Low.
    // MUTATION: without bob's stake, harvest() passes the staked-guard (it reverts
    // later on NoFeesToHarvest, a DIFFERENT reason) rather than UseClaimStakingRewards.
    // ─────────────────────────────────────────────────────────────────────────
    /// FIXED: the grief below is now impossible — stakePosition is owner-only.
    function test_stake_grief_on_owner_harvest_is_refused() public {
        uint256 tokenId = _depositUnstaked(alice);

        // Before the grief: harvest passes the staked-guard (fails on no fees).
        vm.prank(alice);
        vm.expectRevert(SnuggleVaultUpgradeable.NoFeesToHarvest.selector);
        vault.harvest(tokenId);

        // FIXED: the griefer is refused, so alice's pending harvest keeps
        // working. Staking someone else's position looked harmless — it only
        // adds emissions — but harvest() reverts on a staked position, so a
        // stranger could flip an owner's tx into a different failure at will.
        vm.prank(bob);
        vm.expectRevert(SnuggleRebalanceLib.NotOwner.selector);
        vault.stakePosition(tokenId);

        // the SAME harvest still reaches the SAME revert as before the attempt
        vm.prank(alice);
        vm.expectRevert(SnuggleVaultUpgradeable.NoFeesToHarvest.selector);
        vault.harvest(tokenId);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // stakePosition guards: cannot double-stake, cannot target a non-position.
    // ─────────────────────────────────────────────────────────────────────────
    function test_stake_guards() public {
        uint256 tokenId = _depositStaked(alice);   // already staked
        // a stranger is turned away before any other check
        vm.prank(bob);
        vm.expectRevert(SnuggleRebalanceLib.NotOwner.selector);
        vault.stakePosition(tokenId);
        // the owner gets the real reason
        vm.prank(alice);
        vm.expectRevert(SnuggleRebalanceLib.AlreadyInGauge.selector);
        vault.stakePosition(tokenId);

        vm.prank(bob);
        vm.expectRevert(SnuggleRebalanceLib.NoSuchPosition.selector);
        vault.stakePosition(999999);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // OBSERVATION: stakePosition carries NO whenNotPaused. It still executes while
    // the vault is paused, unlike deposit/increaseLiquidity. Documents the gap.
    // MUTATION: if the wrapper had whenNotPaused this call would revert.
    // ─────────────────────────────────────────────────────────────────────────
    function test_stake_respects_the_pause() public {
        uint256 tokenId = _depositUnstaked(alice);
        vm.prank(owner);
        vault.pause();
        // FIXED: stakePosition now carries whenNotPaused, like the rest of the
        // state-changing surface. It touches gauge state; the pause should reach it.
        vm.prank(alice);
        vm.expectRevert("Pausable: paused");
        vault.stakePosition(tokenId);
        assertFalse(rewAdapter.isStaked(tokenId), "nothing should have staked under pause");
    }

    // ─────────────────────────────────────────────────────────────────────────
    // FINDING: removePool() sets active=false and deposit() honours it
    // (PoolNotApproved), but increaseLiquidity() and stakePosition() DON'T check
    // active. A delisted pool (e.g. compromised adapter / deprecated gauge) still
    // accepts adds and re-stakes. Prove both run after removePool while deposit
    // is blocked.
    // MUTATION: an `if (!pc.active) revert` in either path would flip these.
    // ─────────────────────────────────────────────────────────────────────────
    function test_increase_and_stake_honour_pool_delisting() public {
        uint256 staked = _depositStaked(alice);
        uint256 unstaked = _depositUnstaked(bob);

        // admin delists the pool
        vm.prank(owner);
        vault.removePool(POOL_ID);

        // deposit is correctly blocked
        _fund(alice, 0.01 ether, 20e6);
        vm.prank(alice);
        vm.expectRevert(SnuggleVaultUpgradeable.PoolNotApproved.selector);
        vault.deposit(POOL_ID, 0.01 ether, 20e6, uint24(60), 0, true, true,
            block.timestamp + 600, address(0));

        // FIXED: both new paths honour the kill switch too. A pool delisted
        // because its adapter is compromised must not keep taking fresh money,
        // and must not keep re-staking into its gauge.
        _fund(alice, 0.02 ether, 40e6);
        vm.prank(alice);
        vm.expectRevert(SnuggleRebalanceLib.PoolInactive.selector);
        vault.increaseLiquidity(staked, 0.02 ether, 40e6, block.timestamp + 600);

        vm.prank(bob);
        vm.expectRevert(SnuggleRebalanceLib.PoolInactive.selector);
        vault.stakePosition(unstaked);
        assertFalse(rewAdapter.isStaked(unstaked), "nothing should have staked into a delisted pool");
    }
}
