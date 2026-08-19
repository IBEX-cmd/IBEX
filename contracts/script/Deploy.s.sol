// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Script.sol";
import "../src/SnuggleVaultUpgradeable.sol";
import "../src/StakingManager.sol";
import "../src/FeeTransferHelper.sol";
import "../src/adapters/AerodromePositionAdapter.sol";
import "../src/adapters/AerodromeRewardAdapter.sol";
import "@openzeppelin/contracts/proxy/transparent/TransparentUpgradeableProxy.sol";

/// @notice upkeeper deployment on Robinhood Chain (4663).
/// All contracts are audited Snuggle bytecode; only the constructor
/// arguments are ours. Vault runs behind a TransparentUpgradeableProxy
/// (impl blocks direct initialization), matching the audited production
/// deployment pattern; proxy sources vendored from the verified RH-chain
/// deployment.
contract Deploy is Script {
    // ---- up. protocol addresses (verified on-chain this session) ----
    address constant UP_NFPM = 0x07F44c47743A2f36414A82b9F558ECFCf0EEdCEf;
    address constant UP_CL_FACTORY = 0x1ac9dB4a2608ba45D6127B1737949b51Bb54B7F3;
    address constant UP_VOTER = 0x7F749fDD351C1Ceed82d76d7699CB631Eb8332a7;
    address constant UP_TOKEN = 0x57C0E45cB534413D1C20A4240955d6bB250BB4F1;

    // ---- launch pool: up. WETH/USDG ts10 (the soak-proven lane) ----
    address constant POOL_WETH_USDG = 0x16679e2ac1A798865eCf1c1639e67693ddB1C220;
    address constant WETH = 0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73;
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;

    function run() external {
        address owner = vm.envAddress("OWNER");
        address treasury = vm.envAddress("TREASURY");
        address keeper = vm.envAddress("KEEPER");
        vm.startBroadcast();

        // 1. vault implementation + transparent proxy (same pattern as the
        // audited production deployment; impl blocks direct initialization)
        SnuggleVaultUpgradeable impl = new SnuggleVaultUpgradeable();
        address proxyAdmin = vm.envAddress("PROXY_ADMIN");
        TransparentUpgradeableProxy proxy = new TransparentUpgradeableProxy(
            address(impl), proxyAdmin,
            abi.encodeCall(SnuggleVaultUpgradeable.initialize,
                (UP_NFPM, UP_CL_FACTORY, treasury, keeper, owner)));
        SnuggleVaultUpgradeable vault = SnuggleVaultUpgradeable(payable(address(proxy)));

        // 2. staking manager + fee helper
        StakingManager sm = new StakingManager(address(vault));
        FeeTransferHelper feeHelper = new FeeTransferHelper(
            address(vault), address(sm), POOL_WETH_USDG, UP_NFPM, int24(10));

        // 3. adapters — audited Aerodrome bytecode, up. addresses
        AerodromePositionAdapter posAdapter =
            new AerodromePositionAdapter(UP_NFPM, UP_CL_FACTORY, address(vault));
        AerodromeRewardAdapter rewAdapter = new AerodromeRewardAdapter(
            UP_VOTER, UP_NFPM, UP_CL_FACTORY, UP_TOKEN,
            address(vault), address(sm), treasury);

        vm.stopBroadcast();

        console.log("vault (proxy):", address(vault));
        console.log("vault impl:", address(impl));
        console.log("stakingManager:", address(sm));
        console.log("feeHelper:", address(feeHelper));
        console.log("positionAdapter:", address(posAdapter));
        console.log("rewardAdapter:", address(rewAdapter));
        console.log("NEXT (as owner): setAdminSatellite(owner); then as satellite:");
        console.log("  setStakingManager, setPerformanceFee(400), addPoolDirect(WETH/USDG)");
        console.log("  sm.setFeeTransferHelper(feeHelper)");
    }
}
