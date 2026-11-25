// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "./AppStorage.sol";

/// @notice The entry and exit fees' configuration (2026-11), delegatecalled by the
///         diamondCut that brings the fee code in: it sets the two rates and, in the same
///         transaction, zeroes the performance fee they replace — so no block has both
///         fees or neither. There is no setter (the satellite admits no new selectors):
///         a later change is another cut (queue → 1 h → execute) with this initializer.
///         The cap here is a courtesy; the one that binds is where the fee is charged
///         (Base.MAX_FLOW_FEE_BPS, read through a clamp), which no initializer can lift.
contract FlowFeeInit {
    AppStorage internal s;

    uint16 internal constant MAX_FLOW_FEE_BPS = 100;   // = Base.MAX_FLOW_FEE_BPS

    error FeeTooHigh();

    event PerformanceFeeUpdated(uint256 oldBps, uint256 newBps);   // = Base's
    event FlowFeesSet(uint16 entryFeeBps, uint16 exitFeeBps);

    function init(uint16 entryFeeBps, uint16 exitFeeBps) external {
        if (entryFeeBps > MAX_FLOW_FEE_BPS || exitFeeBps > MAX_FLOW_FEE_BPS) revert FeeTooHigh();
        emit PerformanceFeeUpdated(s.performanceFeeBps, 0);
        s.performanceFeeBps = 0;
        s.entryFeeBps = entryFeeBps;
        s.exitFeeBps = exitFeeBps;
        emit FlowFeesSet(entryFeeBps, exitFeeBps);
    }
}
