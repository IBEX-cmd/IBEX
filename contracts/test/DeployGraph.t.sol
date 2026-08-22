// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import "../src/SnuggleVaultUpgradeable.sol";
import "../src/StakingManager.sol";
import "../src/FeeTransferHelper.sol";
import "../src/adapters/AerodromePositionAdapter.sol";
import "../src/adapters/AerodromeRewardAdapter.sol";
import "@openzeppelin/contracts/proxy/transparent/TransparentUpgradeableProxy.sol";
import "../src/FeeTransferHelper.sol";

/// @notice Fork test: the full audited stack deploys, wires, and accepts the
/// launch pool on live Robinhood Chain state.
/// Run: FORK_RPC=https://robinhood.rpc.blxrbdn.com forge test --fork-url $FORK_RPC -vv
contract DeployGraphTest is Test {
    address constant UP_NFPM = 0x07F44c47743A2f36414A82b9F558ECFCf0EEdCEf;
    address constant UP_CL_FACTORY = 0x1ac9dB4a2608ba45D6127B1737949b51Bb54B7F3;
    address constant UP_VOTER = 0x7F749fDD351C1Ceed82d76d7699CB631Eb8332a7;
    address constant UP_TOKEN = 0x57C0E45cB534413D1C20A4240955d6bB250BB4F1;
    address constant POOL = 0x16679e2ac1A798865eCf1c1639e67693ddB1C220;
    address constant WETH = 0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73;
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;

    address owner = makeAddr("owner");
    address treasury = makeAddr("treasury");
    address keeper = makeAddr("keeper");

    SnuggleVaultUpgradeable vault;
    StakingManager sm;
    FeeTransferHelper feeHelper;
    AerodromePositionAdapter posAdapter;
    AerodromeRewardAdapter rewAdapter;

    address proxyAdmin = makeAddr("proxyAdmin");

    function setUp() public virtual {
        SnuggleVaultUpgradeable impl = new SnuggleVaultUpgradeable();
        TransparentUpgradeableProxy proxy = new TransparentUpgradeableProxy(
            address(impl), proxyAdmin,
            abi.encodeCall(SnuggleVaultUpgradeable.initialize,
                (UP_NFPM, UP_CL_FACTORY, treasury, keeper, owner)));
        vault = SnuggleVaultUpgradeable(payable(address(proxy)));
        sm = new StakingManager(address(vault));
        posAdapter = new AerodromePositionAdapter(UP_NFPM, UP_CL_FACTORY, address(vault));
        rewAdapter = new AerodromeRewardAdapter(
            UP_VOTER, UP_NFPM, UP_CL_FACTORY, UP_TOKEN,
            address(vault), address(sm), treasury);

        feeHelper = new FeeTransferHelper(
            address(vault), address(sm), POOL, UP_NFPM, int24(10));

        vm.startPrank(owner);
        vault.setAdminSatellite(owner);          // owner acts as satellite (v1)
        vault.setStakingManager(address(sm));
        // (rewAdapter's stakingManager is set by its constructor arg — no
        // separate wiring call exists; keep test wiring identical to script)
        sm.setFeeTransferHelper(address(feeHelper));
        vault.setPerformanceFee(400);            // the 4% decision
        // gauge liveness gate, same as the deploy script
        rewAdapter.validatePool(POOL);
        // registration cross-validation, same as the deploy script (audit)
        require(posAdapter.getPool(WETH, USDG, uint24(10)) == POOL, "pool/fee mismatch");
        require(posAdapter.getTickSpacing(POOL) == int24(10), "ts mismatch");
        // Slipstream semantics: the adapter forwards `fee` into
        // MintParams.tickSpacing (Slipstream pools are keyed by spacing, not
        // fee) — so fee MUST carry the tick spacing here. MaxFi's own
        // convention for Aerodrome pools.
        vault.addPoolDirect(
            keccak256("up:WETH/USDG"), POOL, WETH, USDG,
            uint24(10), int24(10), address(posAdapter), address(rewAdapter), UP_NFPM);
        // V19-I-06 phantom pool: grants the vault's WETH/USDG allowances to
        // the FeeTransferHelper (addPoolDirect is the only approval path);
        // without it every SM fee transfer silently strands tokens in the
        // vault. Mirrors Deploy.s.sol exactly.
        vault.addPoolDirect(
            keccak256("phantom:feeHelper:WETH/USDG"), POOL, WETH, USDG,
            uint24(10), int24(10), address(feeHelper), address(0), UP_NFPM);
        vm.stopPrank();
    }

    function test_wiring() public view {
        assertEq(vault.performanceFeeBps(), 400, "fee must be 4%");
        assertEq(vault.owner(), owner);
    }

    function test_adapter_reads_live_pool() public view {
        // adapter must read live chain state through up.'s contracts
        int24 tick = posAdapter.getCurrentTick(POOL);
        assertTrue(tick < 0, "WETH/USDG tick is negative territory");
        assertEq(posAdapter.getTickSpacing(POOL), int24(10));
        int24 twap = posAdapter.getTWAPTick(POOL, 300);
        assertTrue(twap != 0, "TWAP readable");
    }

    function test_reward_adapter_finds_gauge() public view {
        // reward adapter must resolve the pool's gauge via up.'s Voter
        (bool exists, bool alive) = rewAdapter.getGaugeStatus(POOL);
        assertTrue(exists, "gauge exists via Voter");
        assertTrue(alive, "gauge alive");
    }
}
