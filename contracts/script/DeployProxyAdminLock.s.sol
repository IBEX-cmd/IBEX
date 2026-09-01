// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Script.sol";
import "@openzeppelin/contracts/proxy/transparent/ProxyAdmin.sol";

/// @notice Puts the vault proxy's upgrade power behind the AdminSatellite's
///         1h timelock. Deploys an OZ v4.9 ProxyAdmin owned by the satellite,
///         then hands the proxy's admin slot to it — after this the raw
///         proxy-admin EOA has no power left and its key can be retired.
///         Upgrades then go: satellite.queue(proxyAdmin, upgrade calldata)
///         -> 1h public, cancellable wait -> satellite.execute.
///
///         The satellite must NOT be made the proxy admin directly: in a
///         transparent proxy, calls from the admin never reach the vault
///         logic, which would brick every satellite-driven vault admin op.
///         The ProxyAdmin middle contract exists to prevent exactly that.
///
/// Broadcast with the CURRENT proxy-admin key (PROXY_ADMIN_PK) — only that
/// key can call changeAdmin. env: VAULT, SATELLITE.
contract DeployProxyAdminLock is Script {
    /// ERC-1967 admin slot: bytes32(uint256(keccak256("eip1967.proxy.admin")) - 1)
    bytes32 constant ADMIN_SLOT =
        0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103;

    function run() external {
        address vault = vm.envAddress("VAULT");
        address satellite = vm.envAddress("SATELLITE");
        require(vault.code.length > 0 && satellite.code.length > 0, "bad addr");

        vm.startBroadcast();
        ProxyAdmin pa = new ProxyAdmin();          // owner = broadcaster
        pa.transferOwnership(satellite);
        ITransparentUpgradeableProxy(vault).changeAdmin(address(pa));
        vm.stopBroadcast();

        require(pa.owner() == satellite, "ProxyAdmin owner != satellite");
        require(address(uint160(uint256(vm.load(vault, ADMIN_SLOT)))) == address(pa),
            "admin slot not moved");
        console2.log("ProxyAdmin deployed + armed:", address(pa));
    }
}
