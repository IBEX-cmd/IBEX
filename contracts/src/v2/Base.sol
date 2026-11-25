// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "./AppStorage.sol";
import { LibDiamond } from "./diamond/libraries/LibDiamond.sol";

/// @notice Shared modifiers, errors and events for every IBEX V2 facet. Declared once
///         here so every facet emits the same selectors; the web app and the keeper
///         decode them from one ABI.
abstract contract Base {
    AppStorage internal s;

    uint256 internal constant BPS = 10_000;
    uint256 internal constant MAX_PROTOCOL_FEE_BPS = 5000;   // 50%
    uint256 internal constant MAX_SLIPPAGE_BPS = 1000;       // 10%
    uint32 internal constant MIN_TWAP_INTERVAL = 5 minutes;
    uint32 internal constant MAX_TWAP_INTERVAL = 1 hours;
    uint256 internal constant MIN_POSITION_HOLD_TIME = 1 minutes;
    /// The most the entry or the exit fee can ever be, whatever storage holds: enforced where the
    /// fee is charged (PositionBase), not only where it is set.
    uint256 internal constant MAX_FLOW_FEE_BPS = 100;        // 1%

    error NotAdminSatellite();
    error NotAuthorized();
    error InvalidAddress();
    error ConfigOutOfBounds();
    error PoolAlreadyAdded();
    error PoolNotApproved();
    error PositionManagerNotAllowed();
    error Paused();
    error Reentrancy();
    error PositionDoesNotExist();
    error NotPositionOwner();
    error TokenIdCollision();       // kept for the ABI; since the gate review the bare index is first-come and never reverts
    error PositionInRange();        // the band holds the price: nothing to move (keeper, manual, and a one-sided re-cut on remint)
    error ListingInvalid();         // a listing's adapter, manager, tokens or vault binding do not fit this diamond
    error RelistChangesConfig();    // a relist under a known id must keep pool, tokens, spacing and manager
    error ManagerMismatch();        // a range's manager is not the pool's current adapter's manager (relisted to another venue)

    event PoolAdded(bytes32 indexed poolId, address indexed pool, address positionAdapter, address rewardAdapter);
    event PoolRemoved(bytes32 indexed poolId);
    event PoolRewardAdapterUpdated(bytes32 indexed poolId, address newRewardAdapter);
    event AdapterApproved(address indexed adapter, address indexed nftManager);
    event ApprovalRevoked(address indexed token, address indexed spender);
    event KeeperUpdated(address indexed keeper, bool authorized);
    event AdminSatelliteUpdated(address indexed oldSatellite, address indexed newSatellite);
    event TreasuryUpdated(address indexed oldTreasury, address indexed newTreasury);
    event StakingManagerUpdated(address indexed oldManager, address indexed newManager);
    event PerformanceFeeUpdated(uint256 oldBps, uint256 newBps);
    event ReferralFeeUpdated(uint256 oldBps, uint256 newBps);
    event TWAPIntervalUpdated(uint32 oldInterval, uint32 newInterval);
    event SlippageUpdated(uint256 oldBps, uint256 newBps);
    event RangeWidthBoundsUpdated(uint24 minBps, uint24 maxBps);
    event MaxTotalPositionsUpdated(uint256 oldMax, uint256 newMax);
    event FeeExemptUpdated(address indexed user, bool exempt);
    event ReferrerCleared(address indexed user, address indexed oldReferrer);
    event PausedSet(bool paused);
    /// The 1% on the way in (isExit false) or out (true), paid to the treasury in `token`.
    event FlowFeeCollected(uint256 indexed positionId, address indexed owner, address indexed token, bool isExit, uint256 fee);
    /// An exit's fee the treasury could not receive: left with the owner, never held back.
    event FlowFeeForgone(uint256 indexed positionId, address indexed token, uint256 amount);

    modifier onlyOwner() {
        LibDiamond.enforceIsContractOwner();
        _;
    }

    modifier onlyAdminSatellite() {
        if (msg.sender != s.adminSatellite) revert NotAdminSatellite();
        _;
    }

    /// A facet-to-facet call through the diamond's own address (the caller is the
    /// diamond); the outer facet's guards and reentrancy lock already apply.
    modifier onlySelf() {
        if (msg.sender != address(this)) revert NotAuthorized();
        _;
    }

    modifier onlyKeeper() {
        if (!s.authorizedKeepers[msg.sender]) revert NotAuthorized();
        _;
    }

    modifier whenNotPaused() {
        if (s.paused) revert Paused();
        _;
    }

    /// One guard for the whole diamond: facets share `s.reentrancy`, so a call
    /// into any facet cannot re-enter any other.
    modifier nonReentrant() {
        if (s.reentrancy == 2) revert Reentrancy();
        s.reentrancy = 2;
        _;
        s.reentrancy = 1;
    }
}
