// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import "../Base.sol";
import "../../StakingManager.sol";
import "../../interfaces/IPositionAdapter.sol";
import "../../interfaces/IRewardAdapter.sol";

interface IObservationRing { function increaseObservationCardinalityNext(uint16 next) external; }
interface IPoolFees {
    function fee() external view returns (uint24);
    function feeGrowthGlobal0X128() external view returns (uint256);
    function feeGrowthGlobal1X128() external view returns (uint256);
}

/// @notice Public listing (2026-11): anyone can list a pool of a venue the admin has opened,
///         with no timelock, for a fee paid to the treasury. The caller chooses only the two
///         tokens and the fee tier; everything else is read from the venue or fixed by the
///         admin:
///         - the position adapter must be one the admin opened (ListingInit), so custody,
///           the position manager and the stop's router are the ones curated pools use;
///         - the pool is the one the venue's own factory returns for (token0, token1, fee),
///           so every price the vault reads for it comes from the real pool;
///         - the pool id is derived here and a pool can be listed once, ever: not again
///           after the admin removes it, and never if the admin has listed it (under any id,
///           before or after this facet arrived, removed or not);
///         - neither token may be a contract the vault trusts in another role.
///         A listed pool is flagged `communityPool`. The admin's `removePool` is its kill
///         switch as for any pool: deposits and keeper actions stop, exits never do.
///         The brake on listing itself is instant too: `setFeeExempt(LISTING_SWITCH, true)`
///         through the satellite refuses every new listing until it is set back to false
///         (the satellite admits no new selectors, so the switch rides on a setter it has;
///         the address is nobody's wallet). Closing a venue for good is a queued cut with
///         ListingInit.
contract ListingFacet is Base {
    using SafeERC20 for IERC20;

    /// Ceiling on the listing fee, where it is charged: no initializer can ask for more.
    uint256 internal constant MAX_LISTING_FEE = 0.05 ether;
    /// The observation ring a listed pool is grown to (the runbook's floor for an admin listing).
    uint16 internal constant OBSERVATION_RING = 360;
    /// While this address is marked fee-exempt, public listing is closed (see the contract notice).
    address public constant LISTING_SWITCH = address(uint160(uint256(keccak256("ibex.listing.closed"))));

    error ListingNotOffered();     // the venue is not open to public listing, or listing is switched off
    error NothingToUpdate();       // refreshRewardAdapter: not a public pool, removed, has or has had one, or no live gauge the vault can stake to
    error PoolNotFound();          // the venue has no pool for these tokens and fee
    error PoolAlreadyListed();     // listed before, by the admin or the public (a removed pool stays listed)
    error TokenRefused();          // not a contract, or a contract the vault trusts in another role
    error WrongListingFee();       // msg.value is not the listing fee
    error ListingFeeNotPaid();     // the treasury refused the fee
    error ApprovalWithheld();      // the admin revoked this token's allowance to the adapter or the fee helper: only an admin listing restores it

    error PoolPaysNoFee();         // its swaps charge nothing, and no hook sets the fee
    error PoolHasPaidNothing();    // it has a hook, and its liquidity has never earned a fee

    event CommunityPoolListed(bytes32 indexed poolId, address indexed pool, address indexed lister,
        address token0, address token1, uint24 fee, int24 tickSpacing, address positionAdapter, address rewardAdapter);

    /// @param positionAdapter the venue, by its position adapter (see `listingVenue`)
    /// @param tokenA,tokenB   the pair, in either order
    /// @param fee             the venue's pool key: the fee tier on Uniswap V3, the tick spacing on up.
    function listPool(address positionAdapter, address tokenA, address tokenB, uint24 fee)
        external payable nonReentrant whenNotPaused returns (bytes32 poolId)
    {
        ListingVenue memory venue = s.listingVenues[positionAdapter];
        if (!venue.open || s.feeExempt[LISTING_SWITCH]) revert ListingNotOffered();
        if (msg.value != listingFeeFor(msg.sender)) revert WrongListingFee();
        if (tokenA == tokenB) revert TokenRefused();
        (address token0, address token1) = tokenA < tokenB ? (tokenA, tokenB) : (tokenB, tokenA);

        IPositionAdapter pa = IPositionAdapter(positionAdapter);
        address nftManager = pa.positionManager();
        if (!s.allowedPositionManagers[nftManager]) revert ListingNotOffered();   // ListingInit checked it; nothing unsets it
        _refuse(token0, positionAdapter, nftManager, venue.rewardAdapter);
        _refuse(token1, positionAdapter, nftManager, venue.rewardAdapter);

        address pool = pa.getPool(token0, token1, fee);
        if (pool == address(0)) revert PoolNotFound();
        // once, ever: the public's own listings by the derived id (a removed one keeps its record)...
        poolId = poolIdOf(positionAdapter, pool);
        if (s.approvedPools[poolId].pool != address(0)) revert PoolAlreadyListed();
        // ...and the admin's by walking its list, removed entries included. Read from the list itself,
        // so it holds for pools the admin listed before this facet and whatever AdminFacet is in place.
        {
            uint256 n = s.poolIds.length;
            for (uint256 i; i < n; ++i) if (s.approvedPools[s.poolIds[i]].pool == pool) revert PoolAlreadyListed();
        }
        _requireFees(pool);
        int24 tickSpacing = pa.getTickSpacing(pool);
        // The vault prices every action off the pool's five-minute average, and a pool keeps only as
        // much price history as its observation ring holds: with the ring of 1 a pool is born with,
        // any swap wipes the history and every deposit, rebalance and stop reverts. Grow it here, at
        // the lister's gas (the same step the admin takes by hand before a listing; a no-op on a
        // ring already this large).
        IObservationRing(pool).increaseObservationCardinalityNext(OBSERVATION_RING);

        address rewardAdapter = _liveRewardAdapter(venue.rewardAdapter, nftManager, pool);
        if (rewardAdapter != address(0)) s.rewardAdapterGiven[poolId] = true;

        s.communityPool[poolId] = true;
        s.communityPoolIds.push(poolId);
        s.approvedPools[poolId] = PoolConfig({
            pool: pool, token0: token0, token1: token1, fee: fee, tickSpacing: tickSpacing, active: true,
            positionAdapter: pa, rewardAdapter: IRewardAdapter(rewardAdapter)
        });

        // the same ERC-20 grants an admin listing makes for the two tokens. No NFT operator right is
        // ever granted here: the adapter's was checked by ListingInit, the reward adapter's is checked
        // in _liveRewardAdapter, and an admin revoke of either stands until the admin undoes it.
        // an allowance the admin revoked (emergencyRevokeApproval) is a brake: a listing that would
        // set it back to max is refused whole
        if (s.approvalRevoked[token0][positionAdapter] || s.approvalRevoked[token1][positionAdapter]) revert ApprovalWithheld();
        IERC20(token0).forceApprove(positionAdapter, type(uint256).max);
        IERC20(token1).forceApprove(positionAdapter, type(uint256).max);
        if (s.stakingManager != address(0)) {
            address helper = address(StakingManager(s.stakingManager).feeTransferHelper());
            if (helper != address(0)) {
                if (s.approvalRevoked[token0][helper] || s.approvalRevoked[token1][helper]) revert ApprovalWithheld();
                IERC20(token0).forceApprove(helper, type(uint256).max);
                IERC20(token1).forceApprove(helper, type(uint256).max);
            }
        }

        emit PoolAdded(poolId, pool, positionAdapter, rewardAdapter);
        emit CommunityPoolListed(poolId, pool, msg.sender, token0, token1, fee, tickSpacing, positionAdapter, rewardAdapter);

        if (msg.value != 0) {
            (bool ok, ) = s.treasury.call{ value: msg.value }("");
            if (!ok) revert ListingFeeNotPaid();
        }
    }

    /// A token must be a contract, and not one the vault trusts in another role: a position
    /// manager answers ERC-20's approve / transferFrom / balanceOf selectors with NFT meanings,
    /// and the vault's adapters hold operator rights over every NFT it owns.
    function _refuse(address token, address positionAdapter, address nftManager, address venueRewardAdapter) internal view {
        if (token.code.length == 0 || s.refusedToken[token] || token == address(this) || token == positionAdapter
            || token == nftManager || token == venueRewardAdapter || token == s.adminSatellite || token == s.treasury
            || token == s.stakingManager || token == s.zap || token == s.zapRoutes[positionAdapter].router
            || s.allowedPositionManagers[token] || s.listingVenues[token].open) revert TokenRefused();
    }

    /// A pool whose liquidity earns no fees is not listed (docs/design_no_fee_pools.md): its swaps must
    /// charge one, or its hook set one, and a pool with a hook must have paid its liquidity once. It
    /// stops a mistake, not a hostile hook: a dust fee passes. The admin's addPoolDirect is not held to it.
    function _requireFees(address pool) internal view {
        if (IPoolFees(pool).fee() == 0 && _word(pool, "dynamicFee()") != 1) revert PoolPaysNoFee();
        if (_word(pool, "hooks()") != 0 && IPoolFees(pool).feeGrowthGlobal0X128() == 0
            && IPoolFees(pool).feeGrowthGlobal1X128() == 0) revert PoolHasPaidNothing();
    }

    /// The pool's answer to a question only a V4 facade knows; 0 from a pool that does not.
    function _word(address pool, string memory signature) internal view returns (uint256) {
        (bool ok, bytes memory answer) = pool.staticcall(abi.encodeWithSignature(signature));
        return ok && answer.length == 32 ? abi.decode(answer, (uint256)) : 0;
    }

    /// The venue's reward adapter, if the pool has a live gauge right now AND the vault has already
    /// given that adapter operator rights over the venue's manager; otherwise none. Nothing here
    /// grants those rights: after an admin revoke (emergencyRevokeNFTApproval) public pools simply
    /// get no reward adapter until the admin restores them through its own queue.
    function _liveRewardAdapter(address venueRewardAdapter, address nftManager, address pool) internal view returns (address) {
        if (venueRewardAdapter == address(0) || !IERC721(nftManager).isApprovedForAll(address(this), venueRewardAdapter)) return address(0);
        try IRewardAdapter(venueRewardAdapter).validatePool(pool) { return venueRewardAdapter; } catch { return address(0); }
    }

    /// @notice A public pool listed before its gauge existed gets the venue's reward adapter once the
    ///         gauge is live. Anyone may call it, while listing is open. Once per pool, and only for
    ///         a pool whose reward adapter nobody has set before: not this facet, and not the
    ///         admin (AdminFacet.updatePoolRewardAdapter marks the pool too, so the cut that brings
    ///         this facet in must also bring that AdminFacet). An admin's removal stands.
    function refreshRewardAdapter(bytes32 poolId) external nonReentrant whenNotPaused {
        PoolConfig storage pc = s.approvedPools[poolId];
        if (s.feeExempt[LISTING_SWITCH]) revert ListingNotOffered();
        if (!s.communityPool[poolId] || !pc.active || address(pc.rewardAdapter) != address(0) || s.rewardAdapterGiven[poolId]) revert NothingToUpdate();
        address ra = _liveRewardAdapter(s.listingVenues[address(pc.positionAdapter)].rewardAdapter, pc.positionAdapter.positionManager(), pc.pool);
        if (ra == address(0)) revert NothingToUpdate();
        s.rewardAdapterGiven[poolId] = true;
        pc.rewardAdapter = IRewardAdapter(ra);
        emit PoolRewardAdapterUpdated(poolId, ra);
    }

    // ---------- views ----------

    /// The id a public listing of `pool` on this venue gets (whether or not it is listed).
    function poolIdOf(address positionAdapter, address pool) public pure returns (bytes32) {
        return keccak256(abi.encode("ibex.community", positionAdapter, pool));
    }
    /// The fee a listing must send, as charged (the stored figure under the cap).
    function listingFee() public view returns (uint256) {
        uint256 f = s.listingFeeWei;
        return f > MAX_LISTING_FEE ? MAX_LISTING_FEE : f;
    }
    /// The fee `lister` must send: nothing for a wallet the admin has exempted from the vault's
    /// fees, the listing fee for everyone else. A listing checks its value against this.
    function listingFeeFor(address lister) public view returns (uint256) {
        return s.feeExempt[lister] ? 0 : listingFee();
    }
    function listingVenue(address positionAdapter) external view returns (bool open, address rewardAdapter) {
        ListingVenue memory v = s.listingVenues[positionAdapter];
        return (v.open, v.rewardAdapter);
    }
    function isCommunityPool(bytes32 poolId) external view returns (bool) { return s.communityPool[poolId]; }
    function communityPoolIds(uint256 i) external view returns (bytes32) { return s.communityPoolIds[i]; }
    function communityPoolIdsCount() external view returns (uint256) { return s.communityPoolIds.length; }
    function listingOpen() external view returns (bool) { return !s.feeExempt[LISTING_SWITCH] && !s.paused; }
}
