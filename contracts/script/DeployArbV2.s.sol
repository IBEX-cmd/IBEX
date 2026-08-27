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
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address constant ARB_V1 = 0x4EeC1338974310234a00d0598C8A3EA7C46EC4a1;

    function run() external {
        address bot = vm.envAddress("BOT");
        // broadcaster must own v1 or the float migration below reverts
        (, bytes memory od) = ARB_V1.staticcall(abi.encodeWithSignature("owner()"));
        require(abi.decode(od, (address)) == vm.addr(vm.envUint("DEPLOYER_PK")),
                "broadcaster != v1 owner");
        vm.startBroadcast(vm.envUint("DEPLOYER_PK"));
        IbexArbV2 arb = new IbexArbV2(bot);
        arb.setVenue(SLIP_ROUTER, true);
        arb.setVenue(UNI_ROUTER, true);
        arb.setVenue(V2_PAIR_UP_USDG, true);
        // move the whole v1 float straight into v2 — v1 is retired after this
        uint256 bal = IERC20(USDG).balanceOf(ARB_V1);
        if (bal > 0) {
            (bool ok, ) = ARB_V1.call(abi.encodeWithSignature(
                "withdraw(address,address,uint256)", USDG, address(arb), bal));
            require(ok, "float migration failed");
        }
        vm.stopBroadcast();
        console.log("ibexArbV2:", address(arb));
        console.log("migrated USDG:", bal);
    }
}
