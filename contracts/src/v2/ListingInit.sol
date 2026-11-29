// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "./AppStorage.sol";
import "../interfaces/IPositionAdapter.sol";

interface IVaultBoundL { function vault() external view returns (address); }
interface IERC721Min { function isApprovedForAll(address owner, address operator) external view returns (bool); }

/// @notice Configures public listing (ListingFacet.listPool), delegatecalled by the diamondCut
///         that brings the facet in. There is no setter (the satellite admits no new
///         selectors): opening or closing a venue, or changing the fee, is another cut
///         (queue -> 1 h -> execute) with this initializer. Running it again is safe: it
///         sets the venues it is given (`open = false` closes one), adds to the refused
///         list, and sets the fee unless it is given KEEP_FEE.
contract ListingInit {
    AppStorage internal s;

    uint256 internal constant MAX_LISTING_FEE = 0.05 ether;   // = ListingFacet.MAX_LISTING_FEE
    uint256 public constant KEEP_FEE = type(uint256).max;

    error ListingFeeTooHigh();
    error VenueInvalid();

    event ListingVenueSet(address indexed positionAdapter, bool open, address rewardAdapter);
    event ListingFeeSet(uint256 feeWei);

    struct Venue { address positionAdapter; bool open; address rewardAdapter; }

    /// @param venues  the position adapters the public may list on, each with its venue's reward adapter (or 0)
    /// @param refused contracts that must never be accepted as a pool's token (both venues' position
    ///                managers, adapters, routers, the zap, the gas bank, the staking manager and its helper...)
    function init(Venue[] calldata venues, address[] calldata refused, uint256 feeWei) external {
        // KEEP_FEE leaves the fee as it is: a run that only opens or closes a venue must not have to restate it
        if (feeWei != KEEP_FEE && feeWei > MAX_LISTING_FEE) revert ListingFeeTooHigh();
        for (uint256 i; i < venues.length; ++i) {
            Venue calldata v = venues[i];
            if (v.open) {
                // an adapter bound to this vault, on a position manager the vault already works with:
                // listPool grants no NFT operator right the admin has not granted before
                if (IVaultBoundL(v.positionAdapter).vault() != address(this)) revert VenueInvalid();
                address nftManager = IPositionAdapter(v.positionAdapter).positionManager();
                if (!s.allowedPositionManagers[nftManager]) revert VenueInvalid();
                // listPool grants the adapter nothing over the vault's NFTs: an adapter no admin listing has
                // named could mint for a public pool and then be unable to take the liquidity out again
                if (!IERC721Min(nftManager).isApprovedForAll(address(this), v.positionAdapter)) revert VenueInvalid();
                if (v.rewardAdapter != address(0) && IVaultBoundL(v.rewardAdapter).vault() != address(this)) revert VenueInvalid();
            }
            s.listingVenues[v.positionAdapter] = ListingVenue({ open: v.open, rewardAdapter: v.open ? v.rewardAdapter : address(0) });
            emit ListingVenueSet(v.positionAdapter, v.open, v.open ? v.rewardAdapter : address(0));
        }
        for (uint256 i; i < refused.length; ++i) s.refusedToken[refused[i]] = true;
        if (feeWei != KEEP_FEE) {
            s.listingFeeWei = feeWei;
            emit ListingFeeSet(feeWei);
        }
    }
}
