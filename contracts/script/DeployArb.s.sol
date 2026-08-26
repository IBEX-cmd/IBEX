// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Script.sol";
import "../src/IbexArb.sol";

/// @notice Deploys the IbexArb triangle executor. BOT must be a DEDICATED
///         wallet (never the vaultkeeper wallet — two processes sharing a
///         nonce trips the untracked-in-flight guard constantly).
///         Deployer becomes owner; fund the float with a plain USDG
///         transfer to the contract afterwards.
contract DeployArb is Script {
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address constant WETH = 0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73;
    address constant UP = 0x57C0E45cB534413D1C20A4240955d6bB250BB4F1;
    address constant ROUTER = 0xC062b870E813fcA720f1e002c234369Ab3aB9415;
    address constant V2PAIR = 0x87086329B677c94dF4dA5DFE9a8DA90C73c535bf;

    function run() external {
        address bot = vm.envAddress("BOT");
        vm.startBroadcast();
        IbexArb arb = new IbexArb(bot, USDG, WETH, UP, ROUTER, V2PAIR,
                                  int24(10), int24(200));
        vm.stopBroadcast();
        console.log("ibexArb:", address(arb));
    }
}
