// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Script.sol";
import "@openzeppelin/contracts/proxy/transparent/ProxyAdmin.sol";
import "../src/SnuggleVaultUpgradeable.sol";

/// @notice The upgrade path now that the proxy admin sits behind the
///         satellite's 1h timelock: deploy a fresh implementation and queue
///         ProxyAdmin.upgrade on the satellite. One hour later (public,
///         cancellable) the operator executes:
///           cast send $SATELLITE 'execute(address,bytes)' $PROXY_ADMIN $DATA
///         or cancels the same way with 'cancel(address,bytes)'.
///
/// Broadcast with the satellite owner's key (DEPLOYER_PK / ops EOA).
/// env: VAULT, SATELLITE, PROXY_ADMIN_ADDR.
contract QueueVaultUpgrade is Script {
    function run() external {
        address vault = vm.envAddress("VAULT");
        IbexAdminSatellite sat = IbexAdminSatellite(vm.envAddress("SATELLITE"));
        address pa = vm.envAddress("PROXY_ADMIN_ADDR");
        require(ProxyAdmin(pa).owner() == address(sat), "pa not satellite-owned");

        vm.startBroadcast();
        SnuggleVaultUpgradeable impl = new SnuggleVaultUpgradeable();
        bytes memory data = abi.encodeCall(
            ProxyAdmin.upgrade, (ITransparentUpgradeableProxy(vault), address(impl)));
        sat.queue(pa, data);
        vm.stopBroadcast();

        console2.log("new implementation:", address(impl));
        console2.log("queued on satellite; execute after the 1h delay with:");
        console2.log("  target:", pa);
        console2.logBytes(data);
    }
}

interface IbexAdminSatellite {
    function queue(address target, bytes calldata data) external returns (bytes32);
}
