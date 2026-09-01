// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Script.sol";
import "../src/SnuggleVaultUpgradeable.sol";
import "../src/StakingManager.sol";
import "../src/FeeTransferHelper.sol";
import "../src/IbexAdminSatellite.sol";
import "../src/IbexGasBank.sol";
import "../src/IbexZap.sol";
import "../src/adapters/UniswapV3PositionAdapter.sol";
import "../src/testnet/TestTokens.sol";
import "@openzeppelin/contracts/proxy/transparent/TransparentUpgradeableProxy.sol";

interface IUniFactoryT {
    function createPool(address, address, uint24) external returns (address);
}
interface IUniPoolT {
    function initialize(uint160 sqrtPriceX96) external;
    function slot0() external view returns (uint160, int24, uint16, uint16, uint16, uint8, bool);
    function increaseObservationCardinalityNext(uint16) external;
}
interface INFPMT {
    struct MintParams {
        address token0; address token1; uint24 fee;
        int24 tickLower; int24 tickUpper;
        uint256 amount0Desired; uint256 amount1Desired;
        uint256 amount0Min; uint256 amount1Min;
        address recipient; uint256 deadline;
    }
    function mint(MintParams calldata) external payable
        returns (uint256, uint128, uint256, uint256);
}

/// @notice TESTNET SHAKEDOWN WORLD (chain 46630). The testnet is bare, so this
///         deploys everything: mock WETH/USDG, the canonical Uniswap V3 stack
///         from the official npm artifacts (creation bytecode — sidesteps the
///         0.7.6 solc mismatch), a seeded fee-500 pool, and the full IBEX
///         graph wired exactly like production, ending in the same admin
///         topology mainnet runs: vault owned by the timelocked satellite.
///         Pool registration happens BEFORE the satellite switch — the same
///         order production's history took — so nothing waits an hour.
contract DeployTestnetWorld is Script {
    uint256 constant SEED_WETH = 50 ether;              // minted, not bridged
    uint256 constant SEED_USDG = 220_000e6;             // ~4400 USDG/WETH
    int24 constant SEED_HALF_RANGE = 5000;              // ticks each side

    function run() external {
        address owner = vm.envAddress("OWNER");
        address treasury = vm.envAddress("TREASURY");
        address keeper = vm.envAddress("KEEPER");
        address proxyAdmin = vm.envAddress("PROXY_ADMIN");
        vm.startBroadcast();

        // ---- 1. tokens ----
        TestWETH weth = new TestWETH();
        TestToken usdg = new TestToken("USD (test)", "USDG", 6);

        // ---- 2. Uniswap V3 stack from official artifacts ----
        address factory = _deployCode("testnet-artifacts/factory.json", "");
        address nfpm = _deployCode("testnet-artifacts/nfpm.json",
            abi.encode(factory, address(weth), address(0))); // descriptor unused
        address router = _deployCode("testnet-artifacts/router02.json",
            abi.encode(address(0), factory, nfpm, address(weth)));

        // ---- 3. pool: WETH/USDG fee 500 (ts10), initialized ~4400, seeded ----
        (address t0, address t1) = address(weth) < address(usdg)
            ? (address(weth), address(usdg)) : (address(usdg), address(weth));
        address pool = IUniFactoryT(factory).createPool(t0, t1, 500);
        (uint256 a0, uint256 a1) = t0 == address(weth)
            ? (uint256(1e18), uint256(4400e6)) : (uint256(4400e6), uint256(1e18));
        IUniPoolT(pool).initialize(uint160(_sqrt((a1 << 192) / a0)));
        // fresh pools store 1 observation; the vault's 300s TWAP check needs
        // real history, so grow the ring buffer up front (shakedown finding)
        IUniPoolT(pool).increaseObservationCardinalityNext(300);

        weth.mint(owner, SEED_WETH);
        usdg.mint(owner, SEED_USDG);
        weth.approve(nfpm, type(uint256).max);
        usdg.approve(nfpm, type(uint256).max);
        (, int24 tick,,,,,) = IUniPoolT(pool).slot0();
        int24 lower = ((tick - SEED_HALF_RANGE) / 10) * 10;
        int24 upper = ((tick + SEED_HALF_RANGE) / 10) * 10;
        (uint256 s0, uint256 s1) = t0 == address(weth)
            ? (SEED_WETH, SEED_USDG) : (SEED_USDG, SEED_WETH);
        INFPMT(nfpm).mint(INFPMT.MintParams(
            t0, t1, 500, lower, upper, s0, s1, 0, 0, owner, block.timestamp + 600));

        // ---- 4. IBEX graph (uni lane; gauges don't exist on testnet) ----
        SnuggleVaultUpgradeable impl = new SnuggleVaultUpgradeable();
        TransparentUpgradeableProxy proxy = new TransparentUpgradeableProxy(
            address(impl), proxyAdmin,
            abi.encodeCall(SnuggleVaultUpgradeable.initialize,
                (nfpm, factory, treasury, keeper, owner)));
        SnuggleVaultUpgradeable vault = SnuggleVaultUpgradeable(payable(address(proxy)));

        StakingManager sm = new StakingManager(address(vault));
        FeeTransferHelper feeHelper = new FeeTransferHelper(
            address(vault), address(sm), pool, nfpm, int24(10));
        UniswapV3PositionAdapter posAdapter =
            new UniswapV3PositionAdapter(nfpm, factory, address(vault));

        vault.setAdminSatellite(owner);   // v1 pattern for in-broadcast wiring
        vault.setStakingManager(address(sm));
        sm.setFeeTransferHelper(address(feeHelper));
        vault.setPerformanceFee(400);

        require(posAdapter.getPool(t0, t1, uint24(500)) == pool, "pool/fee mismatch");
        require(posAdapter.getTickSpacing(pool) == int24(10), "tickSpacing mismatch");
        vault.addPoolDirect(keccak256("uni:WETH/USDG:f500"), pool, t0, t1,
            uint24(500), int24(10), address(posAdapter), address(0), nfpm);
        vault.addPoolDirect(keccak256("phantom:feeHelper:WETH/USDG"), pool, t0, t1,
            uint24(500), int24(10), address(feeHelper), address(0), nfpm);

        // ---- 5. gas bank + zap ----
        IbexGasBank bank = new IbexGasBank(address(vault), keeper);
        vault.setKeeper(address(bank), true);
        IbexZap zap = new IbexZap();
        zap.setRouter(router, true);

        // ---- 6. production admin topology: timelocked satellite owns vault ----
        IbexAdminSatellite sat = new IbexAdminSatellite(address(vault));
        vault.setAdminSatellite(address(sat));
        vault.transferOwnership(address(sat));
        sat.acceptVaultOwnership();

        vm.stopBroadcast();

        string memory out = string.concat(
            '{"chainId":46630',
            ',"weth":"', vm.toString(address(weth)),
            '","usdg":"', vm.toString(address(usdg)),
            '","uniFactory":"', vm.toString(factory),
            '","uniNfpm":"', vm.toString(nfpm),
            '","router02":"', vm.toString(router),
            '","pool":"', vm.toString(pool),
            '","vault":"', vm.toString(address(vault)),
            '","vaultImpl":"', vm.toString(address(impl)),
            '","stakingManager":"', vm.toString(address(sm)),
            '","feeHelper":"', vm.toString(address(feeHelper)),
            '","positionAdapter":"', vm.toString(address(posAdapter)),
            '","gasBank":"', vm.toString(address(bank)),
            '","zap":"', vm.toString(address(zap)),
            '","satellite":"', vm.toString(address(sat)), '"}');
        vm.writeFile("testnet-artifacts/deployment.json", out);
        console.log(out);
    }

    function _deployCode(string memory path, bytes memory args) internal returns (address a) {
        bytes memory code = abi.encodePacked(vm.getCode(path), args);
        assembly { a := create(0, add(code, 0x20), mload(code)) }
        require(a != address(0), string.concat("create failed: ", path));
    }

    function _sqrt(uint256 x) internal pure returns (uint256 y) {
        if (x == 0) return 0;
        uint256 z = (x + 1) / 2;
        y = x;
        while (z < y) { y = z; z = (x / z + z) / 2; }
    }
}
