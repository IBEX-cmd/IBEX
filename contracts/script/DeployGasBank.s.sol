// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Script.sol";
import "../src/IbexGasBank.sol";

/// @notice Deploys the IbexGasBank and authorizes it as a vault keeper.
///         Broadcast key MUST be the vault owner (setKeeper is satellite-
///         gated and satellite == owner in v1). The BOT address is the
///         keeper hot wallet that will route actions through the bank.
contract DeployGasBank is Script {
    function run() external {
        address vault = vm.envAddress("VAULT");
        address bot = vm.envAddress("BOT");
        vm.startBroadcast();
        IbexGasBank bank = new IbexGasBank(vault, bot);
        // authorize the bank; the bot's own direct authorization stays as a
        // fallback during the transition and is revoked once bank-routing
        // has soaked (transparency page states the target end-state)
        (bool ok, ) = vault.call(abi.encodeWithSignature(
            "setKeeper(address,bool)", address(bank), true));
        require(ok, "setKeeper failed");
        vm.stopBroadcast();
        console.log("gasBank:", address(bank));
    }
}
