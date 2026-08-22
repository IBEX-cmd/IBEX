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

        // 4. full wiring IN the broadcast (audit: console-only runbooks get
        // missed; a skipped setPerformanceFee silently charges the 15%
        // initialize default, a skipped setFeeTransferHelper leaves a
        // codeless address(0) whose failure ESCAPES the SM's try/catch and
        // bricks fee-bearing withdrawals). The broadcast key MUST be OWNER:
        // every call below is owner- or satellite-gated (satellite = owner
        // in v1) and reverts loudly otherwise. sm.setFeeTransferHelper is
        // gated on vault.owner(), NOT the satellite.
        vault.setAdminSatellite(owner);
        vault.setStakingManager(address(sm));
        sm.setFeeTransferHelper(address(feeHelper));
        vault.setPerformanceFee(400);            // the 4% decision

        // gauge must exist and be alive, or deposits silently sit unstaked
        // earning zero emissions (StakingManager.tryStake soft-fails)
        rewAdapter.validatePool(POOL_WETH_USDG);
        // audit: addPoolDirect stores pool/fee/tickSpacing with ZERO
        // cross-validation, and the Slipstream ts-in-fee convention makes
        // fat-fingering it easy. Bind them here: the adapter must resolve
        // this exact pool from (tokens, fee-field) and agree on spacing.
        require(posAdapter.getPool(WETH, USDG, uint24(10)) == POOL_WETH_USDG,
            "pool/fee mismatch");
        require(posAdapter.getTickSpacing(POOL_WETH_USDG) == int24(10),
            "tickSpacing mismatch");
        vault.addPoolDirect(
            keccak256("up:WETH/USDG"), POOL_WETH_USDG, WETH, USDG,
            uint24(10), int24(10), address(posAdapter), address(rewAdapter), UP_NFPM);

        // V19-I-06 phantom pool: addPoolDirect is the ONLY path that grants
        // the vault's ERC20 allowances, and the FeeTransferHelper needs them
        // to move trading-fee performance/referral/compound legs out of the
        // vault. Without this, every such transfer silently no-ops (try/
        // catch) and the tokens strand in the vault, which has no rescue.
        // Every future pool with NEW tokens needs its own phantom entry.
        vault.addPoolDirect(
            keccak256("phantom:feeHelper:WETH/USDG"), POOL_WETH_USDG, WETH, USDG,
            uint24(10), int24(10), address(feeHelper), address(0), UP_NFPM);

        vm.stopBroadcast();

        console.log("vault (proxy):", address(vault));
        console.log("vault impl:", address(impl));
        console.log("stakingManager:", address(sm));
        console.log("feeHelper:", address(feeHelper));
        console.log("positionAdapter:", address(posAdapter));
        console.log("rewardAdapter:", address(rewAdapter));
    }
}
