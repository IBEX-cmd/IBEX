// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "./AppStorage.sol";

/// @notice The limit-order stop's configuration (2026-10-03), delegatecalled by the
///         diamondCut that adds the stop: the IbexZap the stop sells through and the
///         router each venue's position adapter uses. There is no admin setter — the
///         satellite admits no new instant selectors — so a change is another cut
///         (queue → 1 h → execute) with this initializer and new arguments.
contract StopInit {
    AppStorage internal s;

    error InvalidAddress();
    error BadKind();

    function init(address zap, address[] calldata positionAdapters, address[] calldata routers, uint8[] calldata kinds) external {
        if (zap == address(0)) revert InvalidAddress();
        if (positionAdapters.length != routers.length || routers.length != kinds.length) revert InvalidAddress();
        s.zap = zap;
        for (uint256 i = 0; i < positionAdapters.length; i++) {
            if (positionAdapters[i] == address(0) || routers[i] == address(0)) revert InvalidAddress();
            if (kinds[i] != 1 && kinds[i] != 2) revert BadKind();
            s.zapRoutes[positionAdapters[i]] = ZapRoute(routers[i], kinds[i]);
        }
    }
}
