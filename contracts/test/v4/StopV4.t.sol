// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "../../src/v2/facets/ShapeKeeperFacet.sol";
import "../../src/v2/facets/StrategyFacet.sol";
import "../../src/v2/facets/ListingFacet.sol";
import "../../src/v2/StopInit.sol";
import "../../src/v2/diamond/interfaces/IDiamondCut.sol";
import { IVaultT, ShapeParamsT } from "./Adapter.t.sol";
import { SwapperH, IPoolManagerH, IVaultPools } from "./HookAdapter.t.sol";
import { MockArbSys } from "./Observer.t.sol";
import { SwapHook, LpZ } from "./IbexZapV4.t.sol";
import { IPositionManagerV4Min } from "../../src/v4/UniswapV4HookAdapter.sol";
import { PoolKey } from "../../src/interfaces/IUniswapV4.sol";

interface ILoupeS {
    function facetAddress(bytes4 selector) external view returns (address);
    function facetFunctionSelectors(address facet) external view returns (bytes4[] memory);
}
interface IRefS {
    function references(address token) external view returns (bytes32, address, address, bool);
    function observePair(address a, address b, uint32[] calldata ago) external view returns (int56[] memory);
    function setReference(address token, bytes32 poolId) external;
}
interface IVaultAdminS { function treasury() external view returns (address); }
interface IV4AdapterS {
    function register(PoolKey calldata key) external returns (uint24 index, address facade);
    function positionManager() external view returns (address);
}
interface IV3PoolS {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function swap(address to, bool zeroForOne, int256 amount, uint160 limit, bytes calldata data) external returns (int256, int256);
}

/// Moves an up. or Uniswap V3 pool to a tick, paying with whatever it was dealt.
contract V3Mover {
    function to(address pool, bool down, uint160 limit) external {
        IV3PoolS(pool).swap(address(this), down, int256(1e40), limit, "");
    }
    function uniswapV3SwapCallback(int256 d0, int256 d1, bytes calldata) external {
        if (d0 > 0) IERC20(IV3PoolS(msg.sender).token0()).transfer(msg.sender, uint256(d0));
        if (d1 > 0) IERC20(IV3PoolS(msg.sender).token1()).transfer(msg.sender, uint256(d1));
    }
}

/// hands back the two ends LibStopPrice finds, so they can be compared with figures worked out here
contract EndsHarness {
    function ends(uint8 kind, address adapter, address pool, address t0, address t1, uint32 interval) external view returns (int24, int24) {
        return LibStopPrice.ends(kind, IPositionAdapter(adapter), pool, t0, t1, interval);
    }
}

/// The panic sell on Uniswap V4 and the listing rule (docs/design_v4_stop.md), against the live vault, its live V4
/// pools, the live price reference and the live IbexZapV4, after the cut this suite makes the way the launch will.
contract StopV4Test is Test {
    uint256 constant FORK_BLOCK = 139_470_000;

    address constant VAULT = 0xB5F57050a16FA7054FDf59b241F34Ac99b713369;
    address constant GAS_BANK = 0x3fc7de6ae883B43543A7d73896E7EA9bBb0A9341;
    address constant POOL_MANAGER = 0x8366a39CC670B4001A1121B8F6A443A643e40951;
    address constant POSM = 0x58daec3116aae6D93017bAAea7749052E8a04fA7;
    address constant REFERENCE = 0x9BcE08EEb1f9dFf339F11D88153644A3D56A516d;
    address constant ADAPTER1 = 0x7f546657Fde42e78D2cCD03BfbA0144852680A0A;
    address constant ADAPTER2 = 0x2b45EeeF68B1c0D78321733d5321384fBe1776F2;
    address constant ADAPTER3 = 0xef4617CC34eDbb74023906fDD285cF9fef34c001;
    address constant ZAP = 0x36A1B2417a9868A601673aCF2495f6AFCFCedb9f;
    address constant ZAP_V4 = 0x4CDE7005966f9988C021DAD2e591Ba94c7D11345;
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address constant WETH = 0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73;
    address constant PONS = 0x39dBED3a2bd333467115dE45665cC57F813C4571;
    address constant REAL_HOOK = 0x987E330F00B79864a07FE81dFaC344D0078ABCC0;
    // before and after swap, each with a delta of its own (bits 7, 6, 3, 2)
    address constant HOOK = 0x7E570000000000000000000000000000000000cC;

    bytes32 constant ID_PONS = keccak256("v4:PONS/USDG:f3000");
    bytes32 constant ID_ETH = keccak256("v4b:ETH/USDG:f500");
    bytes32 constant ID_HOOKED = keccak256("v4b:ETH/USDG:dyn:987e");
    bytes32 constant ID_AMC = keccak256("v4o2:AMC/USDG:f1000");

    bytes4 constant NOT_REACHED = bytes4(keccak256("StopNotReached()"));
    bytes4 constant NOT_CONFIGURED = bytes4(keccak256("StopNotConfigured()"));
    bytes4 constant ALREADY_PAST = bytes4(keccak256("StopAlreadyPast()"));
    bytes4 constant NOT_CURATED = bytes4(keccak256("PoolNotCurated()"));
    bytes4 constant UNDERSOLD = bytes4(keccak256("Undersold(uint256,uint256)"));

    event PositionStopped(uint256 indexed positionId, address indexed owner, address tokenSold, uint256 sold, uint256 got, uint256 kept, uint256 other);

    SwapperH swapper;
    V3Mover mover;
    EndsHarness harness;
    address satellite;
    address user = address(0xA11CE);

    function setUp() public {
        vm.rollFork(FORK_BLOCK);
        vm.etch(address(0x64), address(new MockArbSys()).code);   // the live hook reads the chain's block there
        MockArbSys(address(0x64)).set(FORK_BLOCK);
        satellite = IVaultT(VAULT).adminSatellite();
        swapper = new SwapperH(POOL_MANAGER);
        mover = new V3Mover();
        harness = new EndsHarness();
        address[3] memory t = [WETH, USDG, PONS];
        for (uint256 i; i < 3; ++i) {
            deal(t[i], user, t[i] == USDG ? 10_000_000e6 : 1_000_000e18);
            vm.prank(user);
            IERC20(t[i]).approve(VAULT, type(uint256).max);
        }
        _cut();
    }

    function _swapFacet(bytes4 probe, address to) internal view returns (IDiamondCut.FacetCut memory) {
        address old = ILoupeS(VAULT).facetAddress(probe);
        return IDiamondCut.FacetCut(to, IDiamondCut.FacetCutAction.Replace, ILoupeS(VAULT).facetFunctionSelectors(old));
    }
    function _cut() internal {
        IDiamondCut.FacetCut[] memory cut = new IDiamondCut.FacetCut[](3);
        cut[0] = _swapFacet(ShapeKeeperFacet.stopPosition.selector, address(new ShapeKeeperFacet()));
        cut[1] = _swapFacet(StrategyFacet.setStop.selector, address(new StrategyFacet()));
        cut[2] = _swapFacet(ListingFacet.listPool.selector, address(new ListingFacet()));
        address[] memory adapters = new address[](2); adapters[0] = ADAPTER1; adapters[1] = ADAPTER2;
        address[] memory routers = new address[](2); routers[0] = ZAP_V4; routers[1] = ZAP_V4;
        uint8[] memory kinds = new uint8[](2); kinds[0] = 3; kinds[1] = 3;
        address init = address(new StopInit());
        vm.prank(satellite);
        IDiamondCut(VAULT).diamondCut(cut, init, abi.encodeCall(StopInit.init, (ZAP, adapters, routers, kinds)));
    }

    // ---------- helpers ----------

    function _ethKey() internal pure returns (PoolKey memory) { return PoolKey(address(0), USDG, 500, 10, address(0)); }
    function _ponsKey() internal pure returns (PoolKey memory) { return PoolKey(PONS, USDG, 3000, 60, address(0)); }
    function _hookKey() internal pure returns (PoolKey memory) { return PoolKey(address(0), USDG, 0x800000, 1, REAL_HOOK); }

    function _pool(bytes32 id) internal view returns (address pool, address t0, address t1, address adapter, int24 spacing) {
        uint24 fee; bool active;
        (pool, t0, t1, fee, spacing, active, adapter, ) = IVaultPools(VAULT).approvedPools(id);
    }
    function _tick(address pool) internal view returns (int24 t) {
        (bool ok, bytes memory r) = pool.staticcall(abi.encodeWithSignature("slot0()"));
        require(ok);
        (, t) = abi.decode(r, (uint160, int24));
    }
    function _refPool(address token) internal view returns (address p) { (, p, , ) = IRefS(REFERENCE).references(token); }
    function _useUniWeth() internal { vm.prank(satellite); IRefS(REFERENCE).setReference(WETH, keccak256("uni:WETH/USDG")); }

    /// move the pool WETH is priced from to `target` (WETH is its token0, like the V4 pools')
    function _refTo(int24 target) internal {
        address p = _refPool(WETH);
        bool down = target < _tick(p);
        deal(WETH, address(mover), 1e27); deal(USDG, address(mover), 1e18);
        mover.to(p, down, LibSqrtPrice.sqrtPriceAtTick(target));
        assertApproxEqAbs(_tick(p), target, 1, "the reference pool went where it was sent");
    }
    function _v4To(PoolKey memory key, bytes32 id, int24 target) internal {
        (address f, , , , ) = _pool(id);
        bool down = target < _tick(f);
        if (key.currency0 == address(0)) vm.deal(address(swapper), 1e27); else deal(key.currency0, address(swapper), 1e30);
        deal(USDG, address(swapper), 1e18);
        // in steps: a hook may work through the whole amount it is told (the live one of ETH / USDG does)
        for (uint256 i; i < 400 && (down ? _tick(f) > target : _tick(f) < target); ++i) {
            swapper.swapTo(key, down, down ? (key.currency0 == PONS ? 1e26 : 100e18) : 300_000e6, LibSqrtPrice.sqrtPriceAtTick(target));
        }
        assertApproxEqAbs(_tick(f), target, 1, "the V4 pool went where it was sent");
    }
    /// a crash in a pool people still make a market in: liquidity 5,000 ticks either side of the price
    function _deepen(PoolKey memory key, bytes32 id, int256 liquidity) internal {
        LpZ lp = new LpZ(POOL_MANAGER);
        if (key.currency0 == address(0)) vm.deal(address(lp), 1e27); else deal(key.currency0, address(lp), 1e30);
        deal(USDG, address(lp), 1e18);
        int24 mid = _tick(_poolOf(id)) / key.tickSpacing * key.tickSpacing;
        int24 half = 5_000 / key.tickSpacing * key.tickSpacing;
        lp.add(key, mid - half, mid + half, liquidity);
    }
    function _wait(uint256 s) internal {
        vm.warp(block.timestamp + s);
        MockArbSys(address(0x64)).set(MockArbSys(address(0x64)).arbBlockNumber() + 10 * s);
    }

    function _open(bytes32 id, uint256 a0, uint256 a1) internal returns (uint256 pid, int24 lower, int24 upper) {
        uint256 tid = IPositionManagerV4Min(POSM).nextTokenId();
        vm.prank(user);
        pid = IVaultT(VAULT).deposit(id, a0, a1, 1000, 0, true, true, block.timestamp + 600, address(0));
        (, , , address a, ) = _pool(id);
        (, , , lower, upper, ) = IPositionAdapter(a).getPosition(tid);
    }
    function _order(bytes32 id, bool sell, uint256 amount, int24 width) internal returns (uint256 pid, int24 lower, int24 upper) {
        uint256 tid = IPositionManagerV4Min(POSM).nextTokenId();
        vm.prank(user);
        pid = IVaultT(VAULT).depositShape(ShapeParamsT({ poolId: id, strategy: 3, amount0Desired: sell ? amount : 0,
            amount1Desired: sell ? 0 : amount, widthSpacings: width, shells: 0, side: sell ? 1 : 2, rebalanceDelay: 0,
            autoSnuggle: false, autoCompound: false, closeOnFill: true, expiry: 0, deadline: block.timestamp + 600, ref: address(0) }));
        (, , , address a, ) = _pool(id);
        (, , , lower, upper, ) = IPositionAdapter(a).getPosition(tid);
    }
    function _setStop(uint256 pid, int24 tick, uint16 bps) internal { vm.prank(user); StrategyFacet(VAULT).setStop(pid, tick, bps); }
    function _fire(uint256 pid) internal { vm.prank(GAS_BANK); IVaultT(VAULT).executeKeeperAction(pid, 5); }
    function _refuses(uint256 pid, bytes4 err) internal {
        vm.prank(GAS_BANK);
        vm.expectPartialRevert(err);
        IVaultT(VAULT).executeKeeperAction(pid, 5);
    }
    function _worth(int24 tick, uint256 amount0) internal pure returns (uint256) {
        uint256 q = LibSqrtPrice.sqrtPriceAtTick(tick);
        return LibMulDiv.mulDiv(LibMulDiv.mulDiv(amount0, q, 2 ** 96), q, 2 ** 96);
    }

    struct Bal { uint256 v0; uint256 v1; uint256 u0; uint256 u1; }
    function _bal(address t0, address t1) internal view returns (Bal memory b) {
        b = Bal(IERC20(t0).balanceOf(VAULT), IERC20(t1).balanceOf(VAULT), IERC20(t0).balanceOf(user), IERC20(t1).balanceOf(user));
    }
    /// fires the stop and checks that the vault's own balances are what they were and nothing is left anywhere
    function _fireClean(uint256 pid, address t0, address t1) internal returns (uint256 got0, uint256 got1) {
        Bal memory b = _bal(t0, t1);
        _fire(pid);
        Bal memory a = _bal(t0, t1);
        assertEq(a.v0, b.v0, "vault token0"); assertEq(a.v1, b.v1, "vault token1");
        assertEq(IERC20(t0).balanceOf(ZAP_V4), 0); assertEq(IERC20(t1).balanceOf(ZAP_V4), 0);
        assertEq(IERC20(t0).allowance(VAULT, ZAP_V4), 0); assertEq(IERC20(t1).allowance(VAULT, ZAP_V4), 0);
        assertEq(StrategyFacet(VAULT).getStop(pid).slippageBps, 0, "the stop went with the position");
        return (a.u0 - b.u0, a.u1 - b.u1);
    }

    /// the same, and the whole principal was sold: what the owner also gets of the sold token is swap fees
    function _fireAll(uint256 pid, address t0, address t1, address sold) internal returns (uint256 amount, uint256 got, uint256 paid) {
        vm.recordLogs();
        (uint256 got0, uint256 got1) = _fireClean(pid, t0, t1);
        uint256 kept; uint256 rest;
        (amount, got, kept, rest) = _stopped(vm.getRecordedLogs(), pid, sold);
        assertGt(amount, 0); assertEq(kept, 0, "nothing unsold"); assertEq(rest, 0, "one-sided when it fired");
        paid = sold == t0 ? got1 : got0;
        assertGe(paid, got * 99 / 100, "the proceeds less the exit fee, and swap fees");
        assertLt(sold == t0 ? got0 : got1, amount / 20, "only swap fees in the sold token");
    }

    // ---------- the prices ----------

    /// the two ends against the four prices worked out here, on every live V4 pool, before and after WETH's
    /// reference moves: before it, PONS is walked through a Uniswap V3 pool AND an up. pool
    function test_prices_are_the_four_of_the_design() public {
        for (uint256 round; round < 2; ++round) {
            if (round == 1) _useUniWeth();
            (bool ok, bytes memory r) = _refPool(WETH).staticcall(abi.encodeWithSignature("slot0()"));
            assertTrue(ok); assertEq(r.length, round == 0 ? 192 : 224, "six words on up., seven on Uniswap V3");
            _checkEnds(ID_ETH, _tick(_refPool(WETH)));
            _checkEnds(ID_HOOKED, _tick(_refPool(WETH)));
            (, , address hub, bool is0) = IRefS(REFERENCE).references(PONS);
            assertEq(hub, WETH);
            int24 t = _tick(_refPool(PONS));
            _checkEnds(ID_PONS, (is0 ? t : -t) + _tick(_refPool(WETH)));
        }
    }
    function _checkEnds(bytes32 id, int24 nowTick) internal view {
        (address pool, address t0, address t1, address a, ) = _pool(id);
        uint32[] memory ago = new uint32[](3); ago[0] = 300; ago[1] = 1;
        int56[] memory c = IRefS(REFERENCE).observePair(t0, t1, ago);
        int56 sum = c[2] - c[0];
        int24[4] memory p = [int24(sum / 300 - (sum < 0 && sum % 300 != 0 ? int56(1) : int56(0))), int24(c[2] - c[1]), nowTick, _tick(pool)];
        int24 lo = p[0]; int24 hi = p[0];
        for (uint256 i = 1; i < 4; ++i) { if (p[i] < lo) lo = p[i]; if (p[i] > hi) hi = p[i]; }
        (int24 low, int24 high) = harness.ends(3, a, pool, t0, t1, 300);
        assertEq(low, lo); assertEq(high, hi);
    }

    // ---------- it fires when everything fell, and only then ----------

    function test_eth_pool_crash_sells_everything() public { _crash(ID_ETH, _ethKey(), 5e18, 10_000e6); }
    function test_eth_pool_crash_after_the_reference_moved() public { _useUniWeth(); _crash(ID_ETH, _ethKey(), 5e18, 10_000e6); }
    function test_hooked_pool_crash_sells_everything() public { _useUniWeth(); _crash(ID_HOOKED, _hookKey(), 1e18, 2_000e6); }

    function _crash(bytes32 id, PoolKey memory key, uint256 a0, uint256 a1) internal {
        _deepen(key, id, 2e17);
        (uint256 pid, int24 lower, ) = _open(id, a0, a1);
        (address pool, , , address a, ) = _pool(id);
        int24 stop = lower - 100;
        _setStop(pid, stop, 1000);
        _refuses(pid, NOT_REACHED);
        int24 low = stop - 60;
        // the V4 pool first, alone: not enough
        _v4To(key, id, low);
        _refuses(pid, NOT_REACHED);
        // the curated pool in the same second, then for a second: still the average
        _refTo(low);
        _refuses(pid, NOT_REACHED);
        _wait(1);
        _refuses(pid, NOT_REACHED);
        // the average follows
        _wait(300);
        (int24 lo, int24 hi) = harness.ends(3, a, pool, WETH, USDG, 300);
        assertLe(hi, stop); assertApproxEqAbs(lo, low, 2);
        _fireAll(pid, WETH, USDG, WETH);
    }

    /// what the owner gets, to the unit: the sale's own event, the floor, the exit fee
    function test_the_floor_and_the_figures() public {
        _useUniWeth();
        _deepen(_ethKey(), ID_ETH, 1e18);
        (uint256 pid, int24 lower, ) = _open(ID_ETH, 5e18, 10_000e6);
        _setStop(pid, lower - 10, 500);
        _v4To(_ethKey(), ID_ETH, lower - 100);
        _refTo(lower - 100);
        _wait(301);
        (address pool, , , address a, ) = _pool(ID_ETH);
        (, int24 hi) = harness.ends(3, a, pool, WETH, USDG, 300);
        address treasury = IVaultAdminS(VAULT).treasury();
        uint256 t = IERC20(USDG).balanceOf(treasury);
        (uint256 sold, uint256 got, ) = _fireAll(pid, WETH, USDG, WETH);
        assertGe(got, _worth(hi, sold) * 9_500 / 10_000, "at least the floor");
        assertEq(IERC20(USDG).balanceOf(treasury) - t, got / 100, "the exit fee, on the proceeds");
    }
    function _stopped(Vm.Log[] memory logs, uint256 pid, address tokenSold) internal view returns (uint256, uint256, uint256, uint256) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != VAULT || logs[i].topics[0] != PositionStopped.selector) continue;
            assertEq(uint256(logs[i].topics[1]), pid);
            (address token, uint256 sold, uint256 got, uint256 kept, uint256 rest) =
                abi.decode(logs[i].data, (address, uint256, uint256, uint256, uint256));
            assertEq(token, tokenSold);
            return (sold, got, kept, rest);
        }
        revert("no PositionStopped");
    }

    /// the Auditor's two pushes: let go before the sale, or made only for it
    function test_a_bent_average_is_not_enough() public {
        _useUniWeth();
        _deepen(_ethKey(), ID_ETH, 1e18);
        (uint256 pid, int24 lower, ) = _open(ID_ETH, 5e18, 10_000e6);
        int24 rest = _tick(_refPool(WETH));
        int24 stop = lower - 10;
        _setStop(pid, stop, 1000);
        // both held down long enough, then the curated pool is bought back in the very second of the sale
        _refTo(stop - 50);
        _v4To(_ethKey(), ID_ETH, stop - 50);
        _wait(301);
        uint256 snap = vm.snapshotState();
        _refTo(rest);
        _refuses(pid, NOT_REACHED);
        // or bought back, and pushed down again only for the sale: the last full second shows it
        _wait(1);
        _refTo(stop - 50);
        _refuses(pid, NOT_REACHED);
        // or the V4 pool alone is back
        vm.revertToState(snap);
        _v4To(_ethKey(), ID_ETH, rest);
        _refuses(pid, NOT_REACHED);
        // with everything still down it fires: nothing else was in the way
        vm.revertToState(snap);
        _fireClean(pid, WETH, USDG);
    }

    function test_above_the_band_it_sells_the_dollars() public {
        _useUniWeth();
        _deepen(_ethKey(), ID_ETH, 1e18);
        (uint256 pid, , int24 upper) = _open(ID_ETH, 5e18, 10_000e6);
        int24 stop = upper + 10;
        _setStop(pid, stop, 1000);
        _v4To(_ethKey(), ID_ETH, stop + 50);
        _refuses(pid, NOT_REACHED);
        _refTo(stop + 50);
        _wait(301);
        _fireAll(pid, WETH, USDG, USDG);
    }

    /// the first adapter, a token priced through two pools
    function test_pons_crash_on_the_first_adapter() public {
        _deepen(_ponsKey(), ID_PONS, 1e20);
        (uint256 pid, int24 lower, ) = _open(ID_PONS, 100_000e18, 500e6);
        int24 stop = lower - 60;
        _setStop(pid, stop, 1000);
        int24 gone = stop - 200 - _tick(_poolOf(ID_PONS));
        _v4To(_ponsKey(), ID_PONS, stop - 200);
        // WETH falls by as much, and PONS with it, through its WETH pool
        _refTo(_tick(_refPool(WETH)) + gone - 150);
        _refuses(pid, NOT_REACHED);
        _wait(301);
        _fireAll(pid, PONS, USDG, PONS);
    }
    function _poolOf(bytes32 id) internal view returns (address p) { (p, , , , ) = _pool(id); }

    function test_a_sell_orders_stop() public {
        _useUniWeth();
        _deepen(_ethKey(), ID_ETH, 1e18);
        (uint256 pid, int24 lower, ) = _order(ID_ETH, true, 3e18, 20);
        vm.prank(user);
        vm.expectRevert(bytes4(keccak256("StopInsideOrder()")));
        StrategyFacet(VAULT).setStop(pid, lower, 500);
        int24 stop = lower - 300;
        _setStop(pid, stop, 1000);
        _v4To(_ethKey(), ID_ETH, stop - 20);
        _refTo(stop - 20);
        _wait(301);
        _fireAll(pid, WETH, USDG, WETH);
    }

    // ---------- what the pool cannot pay, and who may say no ----------

    /// the V4 pool far under the curated pools: nothing is sold under the floor, and the position is untouched
    function test_undersold_undoes_everything() public {
        _useUniWeth();
        (uint256 pid, int24 lower, ) = _open(ID_ETH, 5e18, 10_000e6);
        int24 stop = lower - 10;
        _setStop(pid, stop, 100);
        _refTo(stop - 20);
        _v4To(_ethKey(), ID_ETH, stop - 400);
        _wait(301);
        Bal memory b = _bal(WETH, USDG);
        _refuses(pid, UNDERSOLD);
        Bal memory c = _bal(WETH, USDG);
        assertEq(keccak256(abi.encode(b)), keccak256(abi.encode(c)));
        assertEq(StrategyFacet(VAULT).getStop(pid).slippageBps, 100);
        // the allowance can be widened on the stop already passed, and the owner can always leave
        _setStop(pid, stop, 1000);
        vm.prank(user);
        IVaultT(VAULT).withdraw(pid, false);
    }

    function test_set_rules() public {
        (uint256 pid, int24 lower, int24 upper) = _open(ID_ETH, 5e18, 10_000e6);
        vm.startPrank(user);
        vm.expectRevert(bytes4(keccak256("StopInsideOrder()")));
        StrategyFacet(VAULT).setStop(pid, (lower + upper) / 2, 300);
        vm.expectRevert(bytes4(keccak256("StopSlippageOutOfRange()")));
        StrategyFacet(VAULT).setStop(pid, lower - 10, 1001);
        vm.stopPrank();
        // any one of the four past it: refused
        uint256 snap = vm.snapshotState();
        _v4To(_ethKey(), ID_ETH, lower - 20);
        vm.prank(user); vm.expectRevert(ALREADY_PAST); StrategyFacet(VAULT).setStop(pid, lower - 10, 300);
        vm.revertToState(snap);
        _refTo(lower - 20);
        vm.prank(user); vm.expectRevert(ALREADY_PAST); StrategyFacet(VAULT).setStop(pid, lower - 10, 300);
        vm.revertToState(snap);
        // set with the pool past its facade's bound, where the facade gives no average
        _v4To(_ethKey(), ID_ETH, lower - 20);
        (address pool, , , address a, ) = _pool(ID_ETH);
        vm.expectRevert(); IPositionAdapter(a).getTWAPTick(pool, 300);
        _setStop(pid, lower - 500, 300);
        // and taken off
        _setStop(pid, 0, 0);
        assertEq(StrategyFacet(VAULT).getStop(pid).slippageBps, 0);
    }

    function test_the_third_adapter_has_no_route() public {
        assertEq(StrategyFacet(VAULT).zapRoute(ADAPTER3).router, address(0));
        assertEq(StrategyFacet(VAULT).zapRoute(ADAPTER1).kind, 3); assertEq(StrategyFacet(VAULT).zapRoute(ADAPTER2).router, ZAP_V4);
        assertEq(StrategyFacet(VAULT).stopConfig(), ZAP, "the zap of the other venues is the one it was");
        (, , , address a, ) = _pool(ID_AMC);
        assertEq(a, ADAPTER3);
        address[] memory ad = new address[](1); ad[0] = ADAPTER3;
        address init = address(new StopInit());
        uint8[] memory kinds = new uint8[](1);
        for (uint8 k = 0; k < 5; k += 4) {               // 0 and 4 are no kinds
            kinds[0] = k;
            vm.prank(satellite);
            vm.expectRevert(StopInit.BadKind.selector);
            IDiamondCut(VAULT).diamondCut(new IDiamondCut.FacetCut[](0), init, abi.encodeCall(StopInit.init, (ZAP, ad, ad, kinds)));
        }
    }

    function test_a_reference_lost_silences_the_stop_and_nothing_else() public {
        _useUniWeth();
        (uint256 pid, int24 lower, ) = _open(ID_ETH, 5e18, 10_000e6);
        (uint256 pid2, , ) = _open(ID_ETH, 5e18, 10_000e6);
        _setStop(pid, lower - 10, 1000);
        _setStop(pid2, lower - 10, 1000);
        _v4To(_ethKey(), ID_ETH, lower - 60);
        _refTo(lower - 60);
        _wait(301);
        vm.prank(satellite);
        IVaultT(VAULT).removePool(keccak256("uni:WETH/USDG"));
        _refuses(pid, NOT_CURATED);
        vm.prank(user); vm.expectRevert(NOT_CURATED); StrategyFacet(VAULT).setStop(pid, lower - 100, 300);
        _setStop(pid2, 0, 0);
        vm.prank(user); IVaultT(VAULT).withdraw(pid, false);
        vm.prank(user); IVaultT(VAULT).withdraw(pid2, false);
    }

    // ---------- a stranger's hook in the sale ----------

    /// a hooked pool of this suite's own: liquidity from a vault position, fees paid by a trade
    function _hooked(bool listed) internal returns (PoolKey memory key, uint24 idx, bytes32 id, SwapHook hook) {
        deployCodeTo("IbexZapV4.t.sol:SwapHook", abi.encode(POOL_MANAGER), HOOK);
        hook = SwapHook(payable(HOOK));
        key = PoolKey(WETH, USDG, 3000, 60, HOOK);
        IPoolManagerH(POOL_MANAGER).initialize(key, LibSqrtPrice.sqrtPriceAtTick(_tick(_refPool(WETH))));
        address f;
        (idx, f) = IV4AdapterS(ADAPTER2).register(key);
        id = keccak256("test:hooked");
        if (listed) {
            vm.prank(satellite);
            IVaultT(VAULT).addPoolDirect(id, f, WETH, USDG, idx, 60, ADAPTER2, address(0), POSM);
        }
    }

    function test_a_hook_in_the_sale_can_refuse_it_or_take_a_cut_but_nothing_else() public {
        _useUniWeth();
        (PoolKey memory key, , bytes32 id, SwapHook hook) = _hooked(true);
        _deepen(key, id, 1e18);
        (uint256 pid, int24 lower, ) = _open(id, 1e18, 3_000e6);
        _setStop(pid, lower - 10, 500);
        _v4To(key, id, lower - 60);
        _refTo(lower - 60);
        _wait(301);
        deal(WETH, HOOK, 100e18); deal(USDG, HOOK, 1_000_000e6); vm.deal(HOOK, 10 ether);
        uint256 snap = vm.snapshotState();
        // refuses: the sale is undone, the owner can leave
        hook.set(8, 0, WETH);
        vm.prank(GAS_BANK); vm.expectRevert(); IVaultT(VAULT).executeKeeperAction(pid, 5);
        vm.prank(user); IVaultT(VAULT).withdraw(pid, false);
        vm.revertToState(snap);
        // takes more of the output than the allowance: undone
        hook.set(3, 1_000e6, WETH);
        _refuses(pid, UNDERSOLD);
        vm.revertToState(snap);
        // takes a little, comes back into the zap, leaves a token synced, sends tokens in: the vault's books stay right
        for (uint8 mode = 0; mode < 10; ++mode) {
            if (mode == 1 || mode == 2 || mode == 8) continue;   // 1 and 2 change what is taken of the input: below
            hook.set(mode, mode == 9 ? 10_000 : 1e6, WETH);
            if (mode == 7) _fireClean(pid, WETH, USDG);          // what it sends into the zap goes to the owner as unsold
            else _fireAll(pid, WETH, USDG, WETH);
            vm.revertToState(snap);
        }
        // a hook that meddles with the input: either the zap refuses the whole sale or the books are right
        for (uint8 mode = 1; mode < 3; ++mode) {
            hook.set(mode, 1e15, WETH);
            Bal memory b = _bal(WETH, USDG);
            vm.prank(GAS_BANK);
            try IVaultT(VAULT).executeKeeperAction(pid, 5) {} catch {}
            assertEq(IERC20(WETH).balanceOf(VAULT), b.v0); assertEq(IERC20(USDG).balanceOf(VAULT), b.v1);
            vm.revertToState(snap);
        }
    }

    // ---------- no listing for a pool that pays nothing ----------

    function _listBy(address adapter, address a, address b, uint24 fee) internal returns (bytes32) {
        uint256 f = ListingFacet(VAULT).listingFeeFor(user);
        vm.deal(user, 1 ether);
        vm.prank(user);
        return ListingFacet(VAULT).listPool{value: f}(adapter, a, b, fee);
    }
    function _listRefused(uint24 idx, bytes4 err) internal {
        uint256 f = ListingFacet(VAULT).listingFeeFor(user);
        vm.deal(user, 1 ether);
        vm.prank(user);
        vm.expectRevert(err);
        ListingFacet(VAULT).listPool{value: f}(ADAPTER2, WETH, USDG, idx);
    }

    function test_listing_needs_a_fee() public {
        PoolKey memory k = PoolKey(address(0), USDG, 0, 60, address(0));
        IPoolManagerH(POOL_MANAGER).initialize(k, LibSqrtPrice.sqrtPriceAtTick(_tick(_refPool(WETH))));
        (uint24 idx, ) = IV4AdapterS(ADAPTER2).register(k);
        _listRefused(idx, ListingFacet.PoolPaysNoFee.selector);
        // one hundredth of a percent of a percent is a fee
        k.fee = 1;
        IPoolManagerH(POOL_MANAGER).initialize(k, LibSqrtPrice.sqrtPriceAtTick(_tick(_refPool(WETH))));
        (idx, ) = IV4AdapterS(ADAPTER2).register(k);
        assertTrue(ListingFacet(VAULT).isCommunityPool(_listBy(ADAPTER2, WETH, USDG, idx)));
    }

    /// a pool whose hook sets the fee stores none of its own: that is not "no fee", and the hook must still have paid
    function test_listing_a_fee_the_hook_sets_is_a_fee() public {
        deployCodeTo("IbexZapV4.t.sol:SwapHook", abi.encode(POOL_MANAGER), HOOK);
        PoolKey memory k = PoolKey(WETH, USDG, 0x800000, 60, HOOK);
        IPoolManagerH(POOL_MANAGER).initialize(k, LibSqrtPrice.sqrtPriceAtTick(_tick(_refPool(WETH))));
        (uint24 idx, address f) = IV4AdapterS(ADAPTER2).register(k);
        assertEq(IPoolFees(f).fee(), 0);
        _listRefused(idx, ListingFacet.PoolHasPaidNothing.selector);
        vm.mockCall(f, abi.encodeWithSignature("feeGrowthGlobal0X128()"), abi.encode(uint256(1)));
        assertTrue(ListingFacet(VAULT).isCommunityPool(_listBy(ADAPTER2, WETH, USDG, idx)));
    }

    function test_listing_a_hooked_pool_needs_a_paid_fee() public {
        (PoolKey memory key, uint24 idx, , ) = _hooked(false);
        _listRefused(idx, ListingFacet.PoolHasPaidNothing.selector);
        // either counter is enough (the counters themselves are the facade's, and have their own tests)
        uint256 snap = vm.snapshotState();
        string[2] memory counters = ["feeGrowthGlobal0X128()", "feeGrowthGlobal1X128()"];
        for (uint256 i; i < 2; ++i) {
            vm.mockCall(_facade(idx), abi.encodeWithSignature(counters[i]), abi.encode(uint256(1)));
            assertTrue(ListingFacet(VAULT).isCommunityPool(_listBy(ADAPTER2, WETH, USDG, idx)));
            vm.clearMockedCalls();
            vm.revertToState(snap);
        }
        assertEq(key.hooks, HOOK);
    }
    function _facade(uint24 idx) internal view returns (address f) {
        (bool ok, bytes memory r) = ADAPTER2.staticcall(abi.encodeWithSignature("facades(uint24)", idx));
        require(ok);
        f = abi.decode(r, (address));
    }
}
