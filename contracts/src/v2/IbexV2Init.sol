// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "./AppStorage.sol";
import { LibDiamond } from "./diamond/libraries/LibDiamond.sol";
import { IDiamondCut } from "./diamond/interfaces/IDiamondCut.sol";
import { IDiamondLoupe } from "./diamond/interfaces/IDiamondLoupe.sol";
import { IERC165 } from "./diamond/interfaces/IERC165.sol";
import { IERC173 } from "./diamond/interfaces/IERC173.sol";

/// @notice One-shot initializer, delegatecalled by the first diamondCut. Defaults
///         are the LIVE V1 config (fee 4%, referral 1%, TWAP 5 min, slippage 0.5%),
///         not V1's deploy-time defaults.
contract IbexV2Init {
    AppStorage internal s;

    error AlreadyInitialized();
    error InvalidAddress();

    function init(address treasury, address keeper, address adminSatellite, address stakingManager,
                  address[] calldata positionManagers) external {
        if (s.nextPositionId != 0) revert AlreadyInitialized();
        if (treasury == address(0) || adminSatellite == address(0)) revert InvalidAddress();
        LibDiamond.DiamondStorage storage ds = LibDiamond.diamondStorage();
        ds.supportedInterfaces[type(IERC165).interfaceId] = true;
        ds.supportedInterfaces[type(IDiamondCut).interfaceId] = true;
        ds.supportedInterfaces[type(IDiamondLoupe).interfaceId] = true;
        ds.supportedInterfaces[type(IERC173).interfaceId] = true;

        s.nextPositionId = 1;
        s.reentrancy = 1;
        s.treasury = treasury;
        s.adminSatellite = adminSatellite;
        s.stakingManager = stakingManager;
        s.performanceFeeBps = 400;
        s.referralFeeBps = 100;
        s.twapInterval = 5 minutes;
        s.slippageBps = 50;
        s.minRangeWidthBps = 1;
        s.maxRangeWidthBps = 24000;
        s.maxPositionsPerUser = 500;
        s.maxTotalPositions = 1_000_000;
        for (uint256 i = 0; i < positionManagers.length; i++) s.allowedPositionManagers[positionManagers[i]] = true;
        if (keeper != address(0)) s.authorizedKeepers[keeper] = true;
    }
}
