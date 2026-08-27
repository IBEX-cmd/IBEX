// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Script.sol";
import "../src/adapters/UniswapV3PositionAdapter.sol";

/// @notice Deploys the UniswapV3PositionAdapter and approves the canonical
///         WETH/USDG fee-100 pool in the vault. Broadcast key MUST be the
///         admin satellite (checked before any transaction is sent).
///         Canonical convention: PoolConfig.fee = REAL fee tier (100),
///         tickSpacing = real spacing (1); no reward adapter (no gauge).
contract DeployUniAdapter is Script {
    address constant UNI_POOL = 0x52e65B17fB6E5BA00Ed806f37Afcd2DaA50271Ca;
    address constant UNI_NFPM = 0x73991a25C818Bf1f1128dEAaB1492D45638DE0D3;
    address constant UNI_FACTORY = 0x1f7d7550B1b028f7571E69A784071F0205FD2EfA;
    address constant WETH = 0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73;
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;

    function run() external {
        address vault = vm.envAddress("VAULT");
        uint256 pk = vm.envUint("DEPLOYER_PK");
        (, bytes memory d) = vault.staticcall(abi.encodeWithSignature("adminSatellite()"));
        require(abi.decode(d, (address)) == vm.addr(pk), "broadcaster != adminSatellite");

        vm.startBroadcast(pk);
        UniswapV3PositionAdapter a = new UniswapV3PositionAdapter(UNI_NFPM, UNI_FACTORY, vault);
        require(a.getPool(WETH, USDG, uint24(100)) == UNI_POOL, "pool/fee mismatch");
        require(a.getTickSpacing(UNI_POOL) == int24(1), "spacing mismatch");
        (bool ok, ) = vault.call(abi.encodeWithSignature(
            "addPoolDirect(bytes32,address,address,address,uint24,int24,address,address,address)",
            keccak256("uni:WETH/USDG"), UNI_POOL, WETH, USDG, uint24(100), int24(1),
            address(a), address(0), UNI_NFPM));
        require(ok, "addPoolDirect failed");
        vm.stopBroadcast();
        console.log("uniAdapter:", address(a));
    }
}
