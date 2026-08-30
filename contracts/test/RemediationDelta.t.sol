// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./DeployGraph.t.sol";
import "../src/libraries/SnuggleRebalanceLib.sol";
import "../src/interfaces/IRewardAdapter.sol";

interface IERC20R {
    function balanceOf(address) external view returns (uint256);
    function approve(address, uint256) external returns (bool);
    function transfer(address, uint256) external returns (bool);
}

/// @notice Audit of the ccc2952..80ac0e1 remediation delta ONLY:
///         1. removePool must NOT trap funds (withdraw / harvest / claim still work),
///         2. executeStake's owner-or-admin gate: admin path works, stranger and
///            the vault itself are refused (proves msg.sender survives the
///            delegatecall as the ORIGINAL caller, not the vault),
///         3. pause: stakePosition blocked, withdraw NOT blocked,
///         4. the documented admin-stake grief on a pending harvest is exactly
///            as documented — recoverable via claimStakingRewards, never trapping.
contract RemediationDeltaTest is DeployGraphTest {
    bytes32 constant POOL_ID = keccak256("up:WETH/USDG");

    address alice = makeAddr("alice_delta");
    address mallory = makeAddr("mallory_delta");
    address satellite = makeAddr("satellite_delta"); // a DISTINCT admin, not the owner

    function _fund(address who, uint256 wethAmt, uint256 usdgAmt) internal {
        vm.startPrank(POOL);
        if (wethAmt > 0) IERC20R(WETH).transfer(who, wethAmt);
        if (usdgAmt > 0) IERC20R(USDG).transfer(who, usdgAmt);
        vm.stopPrank();
    }

    function _depositStaked(address who) internal returns (uint256 tokenId) {
        _fund(who, 0.05 ether, 100e6);
        vm.startPrank(who);
        IERC20R(WETH).approve(address(vault), type(uint256).max);
        IERC20R(USDG).approve(address(vault), type(uint256).max);
        tokenId = vault.deposit(
            POOL_ID, 0.05 ether, 100e6, uint24(60), 0, true, true,
            block.timestamp + 1800, address(0));
        vm.stopPrank();
        assertTrue(rewAdapter.isStaked(tokenId), "precondition: staked");
    }

    function _depositUnstaked(address who) internal returns (uint256 tokenId) {
        _fund(who, 0.05 ether, 100e6);
        vm.startPrank(who);
        IERC20R(WETH).approve(address(vault), type(uint256).max);
        IERC20R(USDG).approve(address(vault), type(uint256).max);
        vm.stopPrank();
        vm.mockCallRevert(
            address(rewAdapter),
            abi.encodeWithSelector(IRewardAdapter.stake.selector),
            "gauge boom");
        vm.prank(who);
        tokenId = vault.deposit(
            POOL_ID, 0.05 ether, 100e6, uint24(60), 0, true, true,
            block.timestamp + 1800, address(0));
        vm.clearMockedCalls();
        assertFalse(rewAdapter.isStaked(tokenId), "precondition: unstaked");
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 1a. THE FIX MUST NOT TRAP FUNDS. After removePool, the owner of a STAKED
    // position must still get every token out via withdraw (unstake included).
    // MUTATION: adding `if (!poolConfig.active) revert` to withdraw() flips this.
    // ─────────────────────────────────────────────────────────────────────────
    function test_withdraw_still_works_after_removePool() public {
        uint256 tokenId = _depositStaked(alice);
        vm.prank(owner);
        vault.removePool(POOL_ID);

        vm.warp(block.timestamp + 120); // clear MIN_POSITION_HOLD_TIME
        uint256 w0 = IERC20R(WETH).balanceOf(alice);
        uint256 u0 = IERC20R(USDG).balanceOf(alice);
        vm.prank(alice);
        vault.withdraw(tokenId, false);
        assertGt(IERC20R(WETH).balanceOf(alice) + IERC20R(USDG).balanceOf(alice),
                 w0 + u0, "delisting trapped principal");
        // and the record is gone
        (, , address posOwner,,,,,,,,,,,,,,) = vault.positions(tokenId);
        assertEq(posOwner, address(0), "position not cleared");
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 1b. After removePool, claimStakingRewards (the staked position's earnings
    // exit) must still run — it must not be blocked by any new active gate.
    // harvest on an UNSTAKED delisted position must still reach its ordinary
    // NoFeesToHarvest (i.e. it got PAST any pool gate), never PoolInactive.
    // ─────────────────────────────────────────────────────────────────────────
    function test_earnings_exits_still_work_after_removePool() public {
        uint256 staked = _depositStaked(alice);
        uint256 unstaked = _depositUnstaked(mallory);
        vm.prank(owner);
        vault.removePool(POOL_ID);

        // staked path: claim runs (zero rewards this block is fine — the point
        // is it does NOT revert PoolInactive/PoolNotApproved)
        vm.prank(alice);
        vault.claimStakingRewards(staked);

        // unstaked path: harvest reaches its own no-fees check, not a pool gate
        vm.prank(mallory);
        vm.expectRevert(SnuggleVaultUpgradeable.NoFeesToHarvest.selector);
        vault.harvest(unstaked);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 2a. The admin path: a DISTINCT satellite address (not the vault owner, not
    // the position owner) may repair a user's unstaked position. A stranger may
    // not. The VAULT ITSELF may not — which PROVES msg.sender inside the
    // delegatecalled library is the original external caller, not the vault:
    // if the lib ran under CALL semantics every caller would appear as the
    // vault and the alice/satellite successes below would be impossible while
    // the vault-prank case succeeded.
    // MUTATION: dropping `&& msg.sender != admin` from the gate flips the
    // satellite leg; widening the gate to anyone flips the mallory leg.
    // ─────────────────────────────────────────────────────────────────────────
    function test_admin_gate_semantics_through_delegatecall() public {
        vm.prank(owner);
        vault.setAdminSatellite(satellite);

        uint256 tokenId = _depositUnstaked(alice);

        // stranger: refused
        vm.prank(mallory);
        vm.expectRevert(SnuggleRebalanceLib.NotOwner.selector);
        vault.stakePosition(tokenId);

        // the vault itself as msg.sender: refused (delegatecall does not make
        // the vault the caller, and the vault is not the admin)
        vm.prank(address(vault));
        vm.expectRevert(SnuggleRebalanceLib.NotOwner.selector);
        vault.stakePosition(tokenId);

        // the OLD admin (owner, before the satellite change): refused —
        // changing adminSatellite really narrows/moves the gate
        vm.prank(owner);
        vm.expectRevert(SnuggleRebalanceLib.NotOwner.selector);
        vault.stakePosition(tokenId);

        // the current satellite: allowed, and the stake actually takes
        vm.prank(satellite);
        vault.stakePosition(tokenId);
        assertTrue(rewAdapter.isStaked(tokenId), "admin repair did not stake");

        // alice is untouched as owner and can exit in full afterwards
        vm.warp(block.timestamp + 120);
        uint256 w0 = IERC20R(WETH).balanceOf(alice);
        vm.prank(alice);
        vault.withdraw(tokenId, false);
        assertGt(IERC20R(WETH).balanceOf(alice), w0, "owner lost exit after admin stake");
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 2b. The documented grief, quantified: the admin staking a user's position
    // flips that user's pending harvest() into UseClaimStakingRewards — but the
    // user recovers everything via claimStakingRewards. Recoverable, no funds
    // stuck, exactly the tradeoff the code comment claims.
    // ─────────────────────────────────────────────────────────────────────────
    function test_admin_stake_grief_is_recoverable() public {
        vm.prank(owner);
        vault.setAdminSatellite(satellite);
        uint256 tokenId = _depositUnstaked(alice);

        // admin stakes it out from under alice's pending harvest
        vm.prank(satellite);
        vault.stakePosition(tokenId);

        vm.prank(alice);
        vm.expectRevert(SnuggleVaultUpgradeable.UseClaimStakingRewards.selector);
        vault.harvest(tokenId);

        // the escape hatch works
        vm.prank(alice);
        vault.claimStakingRewards(tokenId);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 3. Pause: stakePosition is blocked (the delta) but withdraw is NOT —
    // pausing an incident must never lock user exits.
    // MUTATION: whenNotPaused on withdraw flips the second leg.
    // ─────────────────────────────────────────────────────────────────────────
    function test_pause_blocks_stake_but_never_withdraw() public {
        uint256 tokenId = _depositUnstaked(alice);
        vm.prank(owner);
        vault.pause();

        vm.prank(alice);
        vm.expectRevert("Pausable: paused");
        vault.stakePosition(tokenId);

        vm.warp(block.timestamp + 120);
        uint256 w0 = IERC20R(WETH).balanceOf(alice);
        vm.prank(alice);
        vault.withdraw(tokenId, false);
        assertGt(IERC20R(WETH).balanceOf(alice), w0, "pause locked user exit");
    }

    // ─────────────────────────────────────────────────────────────────────────
    // 4. OBSERVATION (documents a bypass, does not fail): the vault's pause and
    // PoolInactive gates on stakePosition are NOT authoritative — the separately
    // deployed StakingManager.stakePosition (owner-gated, active-gated, but NOT
    // pause-gated) can still stake while the vault is paused, because the
    // reward adapter authorizes the StakingManager directly.
    // ─────────────────────────────────────────────────────────────────────────
    function test_observation_sm_stakePosition_bypasses_vault_pause() public {
        uint256 tokenId = _depositUnstaked(alice);
        vm.prank(owner);
        vault.pause();

        vm.prank(alice);
        sm.stakePosition(tokenId); // no pause check in StakingManager
        assertTrue(rewAdapter.isStaked(tokenId),
            "SM path staked during vault pause (documented bypass)");
    }
}
