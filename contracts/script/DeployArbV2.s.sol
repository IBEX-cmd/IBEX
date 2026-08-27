// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Script.sol";
import "../src/IbexArbV2.sol";

/// @notice Deploys IbexArbV2 and allowlists the three live venues in the
///         same broadcast. BOT must be the DEDICATED arb wallet (never the
///         vaultkeeper wallet). Deployer becomes owner; fund the float with
///         a plain USDG transfer afterwards. NOT YET DEPLOYED — staged for
///         after the ultra review.
contract DeployArbV2 is Script {
    address constant SLIP_ROUTER = 0xC062b870E813fcA720f1e002c234369Ab3aB9415;
    address constant UNI_ROUTER = 0xCaf681a66D020601342297493863E78C959E5cb2;
    address constant V2_PAIR_UP_USDG = 0x87086329B677c94dF4dA5DFE9a8DA90C73c535bf;

    function run() external {
        address bot = vm.envAddress("BOT");
        vm.startBroadcast();
        IbexArbV2 arb = new IbexArbV2(bot);
        arb.setVenue(SLIP_ROUTER, true);
        arb.setVenue(UNI_ROUTER, true);
        arb.setVenue(V2_PAIR_UP_USDG, true);
        vm.stopBroadcast();
        console.log("ibexArbV2:", address(arb));
    }
}
