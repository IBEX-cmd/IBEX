// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Script.sol";
import "../src/IbexZap.sol";

/// @notice Deploys IbexZap and allowlists the two swap venues the app routes
///         through. The zap never holds funds between transactions and is not
///         wired into the vault, so this touches no live position — but the
///         allowlist is the contract's only defence against a malicious
///         router, so both entries are asserted after being set.
contract DeployZap is Script {
    address constant SLIP_ROUTER = 0xC062b870E813fcA720f1e002c234369Ab3aB9415;
    address constant UNI_ROUTER = 0xCaf681a66D020601342297493863E78C959E5cb2;

    function run() external {
        uint256 pk = vm.envUint("DEPLOYER_PK");
        vm.startBroadcast(pk);
        IbexZap zap = new IbexZap();
        zap.setRouter(SLIP_ROUTER, true);
        zap.setRouter(UNI_ROUTER, true);
        vm.stopBroadcast();

        require(zap.allowedRouter(SLIP_ROUTER), "slip router not listed");
        require(zap.allowedRouter(UNI_ROUTER), "uni router not listed");
        require(zap.owner() == vm.addr(pk), "unexpected owner");
        console.log("IbexZap:", address(zap));
        console.log("owner:  ", zap.owner());
    }
}
