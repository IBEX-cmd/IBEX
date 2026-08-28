// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Script.sol";
import "../src/IbexArbV3.sol";

/// @notice Deploys IbexArbV3, approves the five live venues, and migrates the
///         float from v2. Broadcaster must own v2. NOT RUN YET — staged for
///         after the audit pass.
contract DeployArbV3 is Script {
    address constant SLIP_ROUTER = 0xC062b870E813fcA720f1e002c234369Ab3aB9415;
    address constant UNI_ROUTER = 0xCaf681a66D020601342297493863E78C959E5cb2;
    address constant V2_PAIR = 0x87086329B677c94dF4dA5DFE9a8DA90C73c535bf;
    address constant V2C_PAIR = 0x59F95461E68e0c77605299791E1449f175165B54;
    address constant POOL_MANAGER = 0x8366a39CC670B4001A1121B8F6A443A643e40951;
    address constant WETH = 0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73;
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address constant ARB_V2 = 0x7D46622bC6B633d139Def00A867d374F63A33f19;

    function run() external {
        address bot = vm.envAddress("BOT");
        uint256 pk = vm.envUint("DEPLOYER_PK");
        (, bytes memory od) = ARB_V2.staticcall(abi.encodeWithSignature("owner()"));
        require(abi.decode(od, (address)) == vm.addr(pk), "broadcaster != v2 owner");

        vm.startBroadcast(pk);
        IbexArbV3 arb = new IbexArbV3(bot, WETH);
        arb.setVenue(SLIP_ROUTER, true);
        arb.setVenue(UNI_ROUTER, true);
        arb.setVenue(V2_PAIR, true);
        arb.setVenue(V2C_PAIR, true);
        arb.setVenue(POOL_MANAGER, true);
        // Shakedown sizing: v4 execution has never run outside a fork, so
        // seed only a probe and leave the rest of the float in v2, which
        // stays deployed and armed. Migrate the remainder by hand once a v4
        // lane has fired for real and the numbers check out.
        uint256 seed = 50e6;
        uint256 bal = IERC20(USDG).balanceOf(ARB_V2);
        if (bal < seed) seed = bal;
        if (seed > 0) {
            (bool ok, ) = ARB_V2.call(abi.encodeWithSignature(
                "withdraw(address,address,uint256)", USDG, address(arb), seed));
            require(ok, "float seed failed");
        }
        vm.stopBroadcast();
        console.log("ibexArbV3:", address(arb));
        console.log("seeded USDG:", seed);
        console.log("left in v2:", bal - seed);
    }
}
