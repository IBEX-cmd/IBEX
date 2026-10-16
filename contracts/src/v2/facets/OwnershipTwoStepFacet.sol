// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import { LibDiamond } from "../diamond/libraries/LibDiamond.sol";
import { IERC173 } from "../diamond/interfaces/IERC173.sol";

/// @notice Two-step ownership for the diamond, with the same names the admin
///         satellite already speaks to the V1 vault (transferOwnership /
///         acceptOwnership / owner / pendingOwner), so the v3->v4->v5->v6 handover
///         sequence works on the diamond unchanged. The reference OwnershipFacet is
///         one-step and is not installed.
contract OwnershipTwoStepFacet is IERC173 {
    bytes32 constant PENDING_SLOT = keccak256("ibex.v2.ownership.pending");

    error NotPendingOwner();

    event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner);

    function _pending() internal pure returns (address[1] storage p) {
        bytes32 slot = PENDING_SLOT;
        assembly { p.slot := slot }
    }

    function transferOwnership(address _newOwner) external override {
        LibDiamond.enforceIsContractOwner();
        _pending()[0] = _newOwner;
        emit OwnershipTransferStarted(LibDiamond.contractOwner(), _newOwner);
    }

    function acceptOwnership() external {
        if (msg.sender != _pending()[0]) revert NotPendingOwner();
        delete _pending()[0];
        LibDiamond.setContractOwner(msg.sender);
    }

    function owner() external view override returns (address) { return LibDiamond.contractOwner(); }
    function pendingOwner() external view returns (address) { return _pending()[0]; }
}
