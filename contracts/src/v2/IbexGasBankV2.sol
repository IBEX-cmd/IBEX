// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import { IbexGasBank } from "../IbexGasBank.sol";

interface IPositionOwnerView {
    function positionOwner(uint256 positionId) external view returns (address);
}

/// @title IbexGasBankV2 — the gas bank for the V2 diamond
/// @notice Identical metering and tank rules to IbexGasBank. The one difference:
///         `executeAndCharge(id, action)` names a V2 POSITION id, and the diamond's
///         `positions(uint256)` view is keyed by NFT id (it serves the StakingManager's
///         compounding path), so the owner is read through `positionOwner(positionId)`
///         instead. Reading the wrong key would charge nobody's tank or somebody
///         else's — the bank must agree with `executeKeeperAction` on what the id means.
contract IbexGasBankV2 is IbexGasBank {
    constructor(address _vault, address _bot) IbexGasBank(_vault, _bot) {}

    function _positionOwner(uint256 id) internal view override returns (address) {
        return IPositionOwnerView(address(vault)).positionOwner(id);
    }
}
