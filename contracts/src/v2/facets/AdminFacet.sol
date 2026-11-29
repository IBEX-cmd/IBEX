// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "../../libraries/TickMath.sol";
import "../../StakingManager.sol";

/// Every adapter, helper and manager IBEX deploys binds to ONE vault.
interface IVaultBound { function vault() external view returns (address); }
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import "../Base.sol";
import "../../interfaces/IPositionAdapter.sol";
import "../../interfaces/IRewardAdapter.sol";

/// @notice IBEX V2 admin plane — V1's admin surface, same names, same guards, same
///         satellite gating, so the live IbexAdminSatellite drives the diamond
///         unchanged. Two V2 differences: a relist never appends a duplicate pool id,
///         and every ERC-20 approval goes through OpenZeppelin's forceApprove (the
///         facet has room for it; V1 needed a delegatecalled library).
contract AdminFacet is Base {
    using SafeERC20 for IERC20;

    // ---------- pools (satellite) ----------

    function addPoolDirect(
        bytes32 poolId, address pool, address token0, address token1, uint24 fee, int24 tickSpacing,
        address positionAdapter, address rewardAdapter, address nftManager
    ) external onlyAdminSatellite {
        PoolConfig storage pc = s.approvedPools[poolId];
        if (pc.active) revert PoolAlreadyAdded();
        bool fresh = pc.pool == address(0);
        // the facet's own guards (gate review 2026-09-09): the satellite validates too, but a
        // thinner satellite one day must not be able to list a pool that bricks exits
        if (pool == address(0) || token0 == address(0) || token1 == address(0) || positionAdapter == address(0) || nftManager == address(0)) revert InvalidAddress();
        if (token0 >= token1) revert ListingInvalid();
        if (IPositionAdapter(positionAdapter).positionManager() != nftManager) revert ListingInvalid();
        if (IVaultBound(positionAdapter).vault() != address(this)) revert ListingInvalid();
        if (rewardAdapter != address(0) && IVaultBound(rewardAdapter).vault() != address(this)) revert ListingInvalid();
        if (!fresh) {
            // a relist keeps pool, tokens, spacing and the manager its live ranges sit on:
            // withdraw and the group unwind walk every range through the pool's CURRENT
            // adapter, so a relist onto another venue would brick every exit in the pool
            if (pool != pc.pool || token0 != pc.token0 || token1 != pc.token1 || tickSpacing != pc.tickSpacing
                || pc.positionAdapter.positionManager() != nftManager) revert RelistChangesConfig();
        }
        s.approvedPools[poolId] = PoolConfig({
            pool: pool, token0: token0, token1: token1, fee: fee, tickSpacing: tickSpacing, active: true,
            positionAdapter: IPositionAdapter(positionAdapter), rewardAdapter: IRewardAdapter(rewardAdapter)
        });
        if (fresh) s.poolIds.push(poolId);
        IERC721(nftManager).setApprovalForAll(positionAdapter, true);
        IERC20(token0).forceApprove(positionAdapter, type(uint256).max);
        IERC20(token1).forceApprove(positionAdapter, type(uint256).max);
        s.approvalRevoked[token0][positionAdapter] = false;
        s.approvalRevoked[token1][positionAdapter] = false;
        // the StakingManager's fee helper pays owners' trading fees out of this vault by
        // allowance; V1 granted it through "phantom" listings per token pair, and a pool
        // whose tokens lacked one stranded its owners' fees silently (gate review). Grant
        // it with the listing itself; addPool is timelocked, so the notice is the same.
        if (s.stakingManager != address(0)) {
            address helper = address(StakingManager(s.stakingManager).feeTransferHelper());
            if (helper != address(0)) {
                IERC20(token0).forceApprove(helper, type(uint256).max);
                IERC20(token1).forceApprove(helper, type(uint256).max);
                s.approvalRevoked[token0][helper] = false;
                s.approvalRevoked[token1][helper] = false;
            }
        }
        s.allowedPositionManagers[nftManager] = true;
        if (rewardAdapter != address(0)) {
            IERC721(nftManager).setApprovalForAll(rewardAdapter, true);
            emit AdapterApproved(rewardAdapter, nftManager);
        }
        emit AdapterApproved(positionAdapter, nftManager);
        emit PoolAdded(poolId, pool, positionAdapter, rewardAdapter);
    }

    /// @notice The per-pool kill switch: deposits, adds, repairs AND rebalances stop;
    ///         withdrawals never do.
    function removePool(bytes32 poolId) external onlyAdminSatellite {
        s.approvedPools[poolId].active = false;
        emit PoolRemoved(poolId);
    }

    /// @dev Never repoint a pool that has live positions staked in the old adapter
    ///      (V1 standing caution): the new adapter does not know them.
    function updatePoolRewardAdapter(bytes32 poolId, address newRewardAdapter) external onlyAdminSatellite {
        PoolConfig storage pc = s.approvedPools[poolId];
        if (!pc.active) revert PoolNotApproved();
        // ranges already staked keep exiting through the adapter that holds them
        // (PositionBase.stakedVia); a repoint only changes where NEW stakes go
        if (newRewardAdapter != address(0)) {
            if (IVaultBound(newRewardAdapter).vault() != address(this)) revert ListingInvalid();
            address nftManager = pc.positionAdapter.positionManager();
            IERC721(nftManager).setApprovalForAll(newRewardAdapter, true);
            emit AdapterApproved(newRewardAdapter, nftManager);
        }
        pc.rewardAdapter = IRewardAdapter(newRewardAdapter);
        // once the admin has set a pool's reward adapter either way, the public's refreshRewardAdapter
        // is closed for it: a removal made here cannot be undone from there
        s.rewardAdapterGiven[poolId] = true;
        emit PoolRewardAdapterUpdated(poolId, newRewardAdapter);
    }

    // ---------- config (satellite) ----------

    /// The performance fee was replaced by the entry and exit fees (2026-11): only 0 is
    /// accepted, so bringing one back takes a new facet through the timelock, not a setting.
    function setPerformanceFee(uint256 newFeeBps) external onlyAdminSatellite {
        if (newFeeBps != 0) revert ConfigOutOfBounds();
        emit PerformanceFeeUpdated(s.performanceFeeBps, newFeeBps);
        s.performanceFeeBps = newFeeBps;
    }

    /// @dev V1 semantics: 0 / max sentinels skip a field.
    function setConfig(uint24 rangeMin, uint24 rangeMax, uint256 newReferralFeeBps,
        uint32 newTwapInterval, uint256 newSlippageBps) external onlyAdminSatellite {
        if (rangeMin != 0 || rangeMax != 0) {
            // above the usable tick span the shape paths' int24 cast wraps (gate review)
            if (rangeMin == 0 || rangeMax == 0 || rangeMin > rangeMax || rangeMax > uint24(TickMath.MAX_WIDTH_TICKS)) revert ConfigOutOfBounds();
            s.minRangeWidthBps = rangeMin; s.maxRangeWidthBps = rangeMax;
            emit RangeWidthBoundsUpdated(rangeMin, rangeMax);
        }
        if (newReferralFeeBps != type(uint256).max) {
            if (newReferralFeeBps > MAX_PROTOCOL_FEE_BPS) revert ConfigOutOfBounds();
            emit ReferralFeeUpdated(s.referralFeeBps, newReferralFeeBps);
            s.referralFeeBps = newReferralFeeBps;
        }
        if (newTwapInterval != 0) {
            if (newTwapInterval < MIN_TWAP_INTERVAL || newTwapInterval > MAX_TWAP_INTERVAL) revert ConfigOutOfBounds();
            emit TWAPIntervalUpdated(s.twapInterval, newTwapInterval);
            s.twapInterval = newTwapInterval;
        }
        if (newSlippageBps != type(uint256).max && newSlippageBps != 0) {   // V1: 0 and max both skip
            if (newSlippageBps > MAX_SLIPPAGE_BPS) revert ConfigOutOfBounds();
            emit SlippageUpdated(s.slippageBps, newSlippageBps);
            s.slippageBps = newSlippageBps;
        }
    }

    function setMaxTotalPositions(uint256 newMax) external onlyAdminSatellite {
        emit MaxTotalPositionsUpdated(s.maxTotalPositions, newMax);
        s.maxTotalPositions = newMax;
    }

    function setTreasury(address newTreasury) external onlyAdminSatellite {
        if (newTreasury == address(0)) revert InvalidAddress();
        emit TreasuryUpdated(s.treasury, newTreasury);
        s.treasury = newTreasury;
    }

    function setStakingManager(address newManager) external onlyAdminSatellite {
        // every deposit and withdraw calls it: never zero, never another vault's (V1's
        // manager has the same ABI and the same satellite ABI — one queued typo bricked
        // every exit for an hour in the gate review's scenario)
        if (newManager == address(0)) revert InvalidAddress();
        if (IVaultBound(newManager).vault() != address(this)) revert ListingInvalid();
        emit StakingManagerUpdated(s.stakingManager, newManager);
        s.stakingManager = newManager;
    }

    function setKeeper(address keeper, bool authorized) external onlyAdminSatellite {
        if (keeper == address(0)) revert InvalidAddress();
        s.authorizedKeepers[keeper] = authorized;
        emit KeeperUpdated(keeper, authorized);
    }

    function setFeeExempt(address user, bool exempt) external onlyAdminSatellite {
        s.feeExempt[user] = exempt;
        emit FeeExemptUpdated(user, exempt);
    }

    function clearReferrer(address user) external onlyAdminSatellite {
        address old = s.referrer[user];
        delete s.referrer[user];
        emit ReferrerCleared(user, old);
    }

    // ---------- brakes ----------

    function pause() external onlyOwner { s.paused = true; emit PausedSet(true); }
    function unpause() external onlyOwner { s.paused = false; emit PausedSet(false); }

    function emergencyRevokeApproval(address token, address spender) external onlyAdminSatellite {
        IERC20(token).forceApprove(spender, 0);
        // remembered, so a public listing cannot grant it back (ListingFacet); an admin listing can
        s.approvalRevoked[token][spender] = true;
        emit ApprovalRevoked(token, spender);
    }

    function emergencyRevokeNFTApproval(address nftManager, address operator) external onlyAdminSatellite {
        IERC721(nftManager).setApprovalForAll(operator, false);
        emit ApprovalRevoked(nftManager, operator);
    }

    /// @dev A live position's NFT is never rescuable: the registry says whose it is.
    function rescueERC721(address nftContract, uint256 tokenId, address to) external onlyAdminSatellite {
        if (to == address(0)) revert InvalidAddress();
        if (s.nftToPosition[LibAppStorage.nftKey(nftContract, tokenId)] != 0) revert NotAuthorized();
        IERC721(nftContract).safeTransferFrom(address(this), to, tokenId);
    }

    // ---------- owner plane ----------

    function setAdminSatellite(address newSatellite) external onlyOwner {
        if (newSatellite == address(0)) revert InvalidAddress();
        emit AdminSatelliteUpdated(s.adminSatellite, newSatellite);
        s.adminSatellite = newSatellite;
    }

    // ---------- views (V1-compatible shapes) ----------

    function approvedPools(bytes32 poolId) external view returns (
        address pool, address token0, address token1, uint24 fee, int24 tickSpacing, bool active,
        IPositionAdapter positionAdapter, IRewardAdapter rewardAdapter)
    {
        PoolConfig storage pc = s.approvedPools[poolId];
        return (pc.pool, pc.token0, pc.token1, pc.fee, pc.tickSpacing, pc.active, pc.positionAdapter, pc.rewardAdapter);
    }
    function poolIds(uint256 i) external view returns (bytes32) { return s.poolIds[i]; }
    function poolIdsCount() external view returns (uint256) { return s.poolIds.length; }
    function adminSatellite() external view returns (address) { return s.adminSatellite; }
    function treasury() external view returns (address) { return s.treasury; }
    function stakingManager() external view returns (address) { return s.stakingManager; }
    function performanceFeeBps() external view returns (uint256) { return s.performanceFeeBps; }
    function referralFeeBps() external view returns (uint256) { return s.referralFeeBps; }
    /// The entry and exit fees as CHARGED (clamped to the cap, whatever storage holds).
    function entryFeeBps() external view returns (uint256) { return s.entryFeeBps > MAX_FLOW_FEE_BPS ? MAX_FLOW_FEE_BPS : s.entryFeeBps; }
    function exitFeeBps() external view returns (uint256) { return s.exitFeeBps > MAX_FLOW_FEE_BPS ? MAX_FLOW_FEE_BPS : s.exitFeeBps; }
    function twapInterval() external view returns (uint32) { return s.twapInterval; }
    function slippageBps() external view returns (uint256) { return s.slippageBps; }
    function rangeWidthBounds() external view returns (uint24, uint24) { return (s.minRangeWidthBps, s.maxRangeWidthBps); }
    function maxTotalPositions() external view returns (uint256) { return s.maxTotalPositions; }
    function totalPositions() external view returns (uint256) { return s.totalPositions; }
    function paused() external view returns (bool) { return s.paused; }
    function authorizedKeepers(address k) external view returns (bool) { return s.authorizedKeepers[k]; }
    function allowedPositionManagers(address m) external view returns (bool) { return s.allowedPositionManagers[m]; }
    function feeExempt(address u) external view returns (bool) { return s.feeExempt[u]; }
    function referrer(address u) external view returns (address) { return s.referrer[u]; }
}
