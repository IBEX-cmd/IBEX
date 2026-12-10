// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "../../src/v4/UniswapV4HookAdapter.sol";
import "../../src/v2/libraries/LibSqrtPrice.sol";
import "../../src/v2/ListingInit.sol";
import "../../src/v2/facets/ListingFacet.sol";
import "../../src/v2/diamond/interfaces/IDiamondCut.sol";
import { IVaultT, IPermit2T, ShapeParamsT } from "./Adapter.t.sol";

interface IPoolManagerH {
    struct SwapParams { bool zeroForOne; int256 amountSpecified; uint160 sqrtPriceLimitX96; }
    function unlock(bytes calldata data) external returns (bytes memory);
    function swap(PoolKey memory key, SwapParams memory params, bytes calldata hookData) external returns (int256 delta);
    function sync(address currency) external;
    function settle() external payable returns (uint256);
    function take(address currency, address to, uint256 amount) external;
    function initialize(PoolKey memory key, uint160 sqrtPriceX96) external returns (int24 tick);
    function updateDynamicLPFee(PoolKey memory key, uint24 newDynamicLPFee) external;
}

interface IRefH {
    function observePair(address token0, address token1, uint32[] calldata secondsAgos) external view returns (int56[] memory);
    function pairFeeTicks(address token0, address token1) external view returns (uint256);
    function priced(address token) external view returns (bool);
}

interface IUniswapV4HookAdapterWeth { function weth() external view returns (address); }

interface IPosmH {
    function modifyLiquiditiesWithoutUnlock(bytes calldata actions, bytes[] calldata params) external payable;
}

/// pays or takes one currency of a swap's result, native ETH included
library SquareLib {
    function square(IPoolManagerH pm, address currency, int128 d) internal {
        if (d < 0) {
            uint256 owed = uint256(uint128(-d));
            if (currency == address(0)) {
                pm.settle{value: owed}();
            } else {
                pm.sync(currency);
                IERC20(currency).transfer(address(pm), owed);
                pm.settle();
            }
        } else if (d > 0) {
            pm.take(currency, address(this), uint256(uint128(d)));
        }
    }
}

/// Swaps in a V4 pool straight through the PoolManager: ERC20 pairs and pools of native ETH.
contract SwapperH {
    IPoolManagerH immutable pm;
    constructor(address _pm) { pm = IPoolManagerH(_pm); }
    receive() external payable {}

    function swap(PoolKey memory key, bool zeroForOne, uint256 amountIn) external {
        pm.unlock(abi.encode(key, zeroForOne, amountIn, LibSqrtPrice.sqrtPriceAtTick(zeroForOne ? int24(-887000) : int24(887000))));
    }

    /// sell up to `amountIn`, stopping at `limit`
    function swapTo(PoolKey memory key, bool zeroForOne, uint256 amountIn, uint160 limit) external {
        pm.unlock(abi.encode(key, zeroForOne, amountIn, limit));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        (PoolKey memory key, bool zeroForOne, uint256 amountIn, uint160 limit) = abi.decode(data, (PoolKey, bool, uint256, uint160));
        int256 delta = pm.swap(key, IPoolManagerH.SwapParams(zeroForOne, -int256(amountIn), limit), "");
        SquareLib.square(pm, key.currency0, int128(delta >> 128));
        SquareLib.square(pm, key.currency1, int128(delta));
        return "";
    }
}

/// A hook for the tests, placed at an address whose low bits give it beforeAddLiquidity and
/// afterAddLiquidity (0xC00): the two permissions the adapter's rule lets through that run inside
/// the vault's own add. What it does there is set by `mode`.
contract TestHook {
    struct MLP { int24 tickLower; int24 tickUpper; int256 liquidityDelta; bytes32 salt; }

    IPoolManagerH immutable pm;
    uint8 public mode;          // 0 nothing; 1 push before, restore after; 2 push after and leave it;
                                // 3 revert adds; 4 send ETH and token1 to `target`; 5 try to come back in
    address public target;
    uint256 public amount;
    address public vault;
    bytes32 public vaultPool;
    uint256 got0;
    bool public reentered;      // true if any call back in went through

    constructor(address _pm) { pm = IPoolManagerH(_pm); }
    receive() external payable {}

    function set(uint8 _mode, address _target, uint256 _amount) external { mode = _mode; target = _target; amount = _amount; }
    function aim(address _vault, bytes32 _pool) external { vault = _vault; vaultPool = _pool; }
    function setFee(PoolKey calldata key, uint24 fee) external { pm.updateDynamicLPFee(key, fee); }

    function beforeAddLiquidity(address, PoolKey calldata key, MLP calldata, bytes calldata) external returns (bytes4) {
        if (mode == 1) got0 = _swap(key, false, amount);
        if (mode == 3) revert("no adds today");
        if (mode == 4) {
            (bool ok, ) = target.call{value: 1 ether}("");
            require(ok, "eth not taken");
            IERC20(key.currency1).transfer(target, amount);
        }
        if (mode == 5) _comeBackIn(key);
        return this.beforeAddLiquidity.selector;
    }

    function afterAddLiquidity(address, PoolKey calldata key, MLP calldata, int256, int256, bytes calldata)
        external returns (bytes4, int256)
    {
        if (mode == 1) _swap(key, true, got0);
        if (mode == 2) _swap(key, false, amount);
        return (this.afterAddLiquidity.selector, 0);
    }

    /// sell `amountIn` of token0 (zeroForOne) or token1; returns what was bought
    function _swap(PoolKey calldata key, bool zeroForOne, uint256 amountIn) internal returns (uint256 bought) {
        uint160 limit = LibSqrtPrice.sqrtPriceAtTick(zeroForOne ? int24(-887000) : int24(887000));
        int256 delta = pm.swap(key, IPoolManagerH.SwapParams(zeroForOne, -int256(amountIn), limit), "");
        int128 d0 = int128(delta >> 128);
        int128 d1 = int128(delta);
        SquareLib.square(pm, key.currency0, d0);
        SquareLib.square(pm, key.currency1, d1);
        bought = uint256(uint128(zeroForOne ? d1 : d0));
    }

    function _comeBackIn(PoolKey calldata key) internal {
        UniswapV4HookAdapter a = UniswapV4HookAdapter(payable(target));
        // the adapter's own entry points
        try a.collect(amount, vault) { reentered = true; } catch {}
        try a.decreaseLiquidity(amount, 1, 0, 0, block.timestamp) { reentered = true; } catch {}
        try a.mint(key.currency0, key.currency1, 1, -600, 600, 1, 1, 0, 0, vault, block.timestamp) { reentered = true; } catch {}
        // the vault, with this hook's own money
        // (low-level: a token whose approve returns nothing must not be what stops the hook)
        (bool ok0, ) = (key.currency0 == address(0) ? IUniswapV4HookAdapterWeth(target).weth() : key.currency0)
            .call(abi.encodeCall(IERC20.approve, (vault, type(uint256).max)));
        (bool ok1, ) = key.currency1.call(abi.encodeCall(IERC20.approve, (vault, type(uint256).max)));
        require(ok0 && ok1, "approve failed");
        try IVaultT(vault).deposit(vaultPool, 1e16, 30e6, 1000, 0, true, true, block.timestamp, address(0)) { reentered = true; } catch {}
        // the PositionManager, to sweep what the adapter sent with its call
        bytes[] memory params = new bytes[](1);
        params[0] = abi.encode(address(0), address(this));
        try IPosmH(a.positionManager()).modifyLiquiditiesWithoutUnlock(abi.encodePacked(uint8(0x14)), params) { reentered = true; } catch {}
    }
}

/// sends its balance to an address that cannot refuse it
contract ForceEth {
    constructor(address payable to) payable { selfdestruct(to); }
}

/// Fork tests of the second V4 adapter against the live chain, the live vault, the live price
/// reference and the live Uniswap V4 contracts (design_v4_second_adapter.md, section 10).
contract V4HookAdapterTest is Test {
    uint256 constant FORK_BLOCK = 129_690_000;

    address constant VAULT = 0xB5F57050a16FA7054FDf59b241F34Ac99b713369;
    address constant POOL_MANAGER = 0x8366a39CC670B4001A1121B8F6A443A643e40951;
    address constant POSITION_MANAGER = 0x58daec3116aae6D93017bAAea7749052E8a04fA7;
    address constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    address constant REFERENCE = 0x9BcE08EEb1f9dFf339F11D88153644A3D56A516d;
    address constant FIRST_ADAPTER = 0x7f546657Fde42e78D2cCD03BfbA0144852680A0A;
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address constant WETH = 0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73;
    address constant PONS = 0x39dBED3a2bd333467115dE45665cC57F813C4571;
    // beforeAddLiquidity (bit 11) and afterAddLiquidity (bit 10)
    address constant HOOK = 0x7e57000000000000000000000000000000000c00;

    bytes32 immutable ID_ETH = keccak256("v4b:ETH/USDG:f500");
    bytes32 immutable ID_HOOKED = keccak256("v4b:test-hooked");
    bytes32 immutable ID_HOOKED_ETH = keccak256("v4b:test-hooked-eth");

    UniswapV4HookAdapter adapter;
    V4HookPoolFacade facade;        // the live ETH / USDG 0.05% pool
    SwapperH swapper;
    TestHook hook;
    address satellite;
    uint24 index;
    address user = address(0xA11CE);
    address other = address(0xB0B);

    /// the pool the owner chose as IBEX's first on this adapter (2026-12-04)
    function _ethKey() internal pure returns (PoolKey memory) {
        return PoolKey({ currency0: address(0), currency1: USDG, fee: 500, tickSpacing: 10, hooks: address(0) });
    }
    function _hookedKey() internal pure returns (PoolKey memory) {
        return PoolKey({ currency0: WETH, currency1: USDG, fee: 3000, tickSpacing: 60, hooks: HOOK });
    }
    function _hookedEthKey() internal pure returns (PoolKey memory) {
        return PoolKey({ currency0: address(0), currency1: USDG, fee: 3000, tickSpacing: 60, hooks: HOOK });
    }

    function setUp() public {
        vm.rollFork(FORK_BLOCK);
        satellite = IVaultT(VAULT).adminSatellite();
        adapter = new UniswapV4HookAdapter(POSITION_MANAGER, REFERENCE, VAULT, WETH, address(new V4HookFacadeFactory()));
        address f;
        (index, f) = adapter.register(_ethKey());
        facade = V4HookPoolFacade(f);
        vm.prank(satellite);
        IVaultT(VAULT).addPoolDirect(ID_ETH, f, WETH, USDG, index, 10, address(adapter), address(0), POSITION_MANAGER);
        swapper = new SwapperH(POOL_MANAGER);
        deployCodeTo("HookAdapter.t.sol:TestHook", abi.encode(POOL_MANAGER), HOOK);
        hook = TestHook(payable(HOOK));
        for (uint256 i; i < 2; ++i) {
            address u = i == 0 ? user : other;
            deal(WETH, u, 1_000e18);
            deal(USDG, u, 10_000_000e6);
            vm.startPrank(u);
            IERC20(WETH).approve(VAULT, type(uint256).max);
            IERC20(USDG).approve(VAULT, type(uint256).max);
            vm.stopPrank();
        }
    }

    // v4-periphery SlippageCheck: MaximumAmountExceeded(uint128,uint128)
    bytes4 constant MAXIMUM_AMOUNT_EXCEEDED = 0x31e30ad0;
    // v4-core CustomRevert: WrappedError(address,bytes4,bytes,bytes), how a hook's own revert arrives
    bytes4 constant HOOK_WRAPPED_ERROR = 0x90bfb865;
    bytes4 INIT_FAILED_OR_VENUE = ListingInit.VenueInvalid.selector;

    // ---------- helpers ----------

    function _curatedTick() internal view returns (int24) {
        uint32[] memory ago = new uint32[](2);
        ago[0] = 300;
        int56[] memory c = IRefH(REFERENCE).observePair(WETH, USDG, ago);
        return int24((c[1] - c[0]) / 300);
    }

    /// make a pool for `key` at the curated price, register it and list it in the live vault
    function _list(PoolKey memory key, bytes32 id) internal returns (uint24 idx, V4HookPoolFacade f) {
        IPoolManagerH(POOL_MANAGER).initialize(key, LibSqrtPrice.sqrtPriceAtTick(_curatedTick()));
        address fa;
        (idx, fa) = adapter.register(key);
        f = V4HookPoolFacade(fa);
        vm.prank(satellite);
        IVaultT(VAULT).addPoolDirect(id, fa, WETH, USDG, idx, key.tickSpacing, address(adapter), address(0), POSITION_MANAGER);
    }

    function _deposit(bytes32 id, address who, uint256 a0, uint256 a1) internal returns (uint256 pid, uint256 tokenId) {
        tokenId = IPositionManagerV4Min(POSITION_MANAGER).nextTokenId();
        vm.prank(who);
        pid = IVaultT(VAULT).deposit(id, a0, a1, 1000, 0, true, true, block.timestamp + 600, address(0));
        assertEq(IPositionManagerV4Min(POSITION_MANAGER).ownerOf(tokenId), VAULT, "the vault owns the V4 position");
    }

    /// nothing of anybody's is left in the adapter, and nothing can be drawn from it
    function _clean() internal view {
        assertEq(address(adapter).balance, 0, "adapter holds no ETH");
        assertEq(IERC20(WETH).balanceOf(address(adapter)), 0, "adapter holds no WETH");
        assertEq(IERC20(USDG).balanceOf(address(adapter)), 0, "adapter holds no USDG");
        assertEq(IERC20(WETH).allowance(address(adapter), PERMIT2), 0);
        assertEq(IERC20(USDG).allowance(address(adapter), PERMIT2), 0);
        (uint160 a0, , ) = IPermit2T(PERMIT2).allowance(address(adapter), WETH, POSITION_MANAGER);
        (uint160 a1, , ) = IPermit2T(PERMIT2).allowance(address(adapter), USDG, POSITION_MANAGER);
        assertEq(a0, 0, "no Permit2 allowance left on WETH");
        assertEq(a1, 0, "no Permit2 allowance left on USDG");
    }

    /// trade a pool both ways, so positions in range earn fees and the price ends near where it began
    function _churn(PoolKey memory key, uint256 usdg) internal {
        deal(USDG, address(swapper), usdg);
        swapper.swap(key, false, usdg);
        uint256 got = key.currency0 == address(0) ? address(swapper).balance : IERC20(key.currency0).balanceOf(address(swapper));
        swapper.swap(key, true, got);
    }

    /// Give the vault tokens on top of what it holds, for a call made as the vault. The vault's own
    /// standing approval to the adapter (given at listing) is what lets the adapter pull them, and
    /// it is left alone: a test that replaced it would make later deposits fail for the wrong
    /// reason (Checker, 2026-12-04).
    function _fundVault(uint256 a0, uint256 a1) internal {
        deal(WETH, VAULT, IERC20(WETH).balanceOf(VAULT) + a0);
        deal(USDG, VAULT, IERC20(USDG).balanceOf(VAULT) + a1);
        assertGe(IERC20(WETH).allowance(VAULT, address(adapter)), a0, "the vault's standing WETH approval");
        assertGe(IERC20(USDG).allowance(VAULT, address(adapter)), a1, "the vault's standing USDG approval");
    }

    function _band(int24 spacing, int24 halfWidth) internal view returns (int24 lo, int24 hi) {
        int24 t = _curatedTick();
        int24 mid = (t / spacing) * spacing;
        return (mid - halfWidth * spacing, mid + halfWidth * spacing);
    }

    // ---------- the registry ----------

    function test_register_rules() public {
        assertEq(index, 1);
        assertEq(adapter.getPool(WETH, USDG, 1), address(facade), "a pool of native ETH is the vault's WETH pool");
        assertEq(adapter.getPool(address(0), USDG, 1), address(0), "never under address 0");
        assertEq(adapter.getPool(USDG, WETH, 1), address(0));
        assertEq(adapter.getPool(WETH, USDG, 2), address(0));
        assertEq(facade.token0(), WETH);
        assertEq(facade.currency0(), address(0));
        assertEq(facade.token1(), USDG);
        assertEq(uint256(facade.fee()), 500);
        assertFalse(facade.dynamicFee());
        assertEq(uint256(int256(facade.maxOffsetTicks())), 50 + 5 + IRefH(REFERENCE).pairFeeTicks(WETH, USDG));
        emit log_named_int("bound of ETH / USDG 0.05%, ticks", facade.maxOffsetTicks());
        (, int24 spot, , , , , ) = facade.slot0();
        emit log_named_int("its price against the curated average, ticks", spot - _curatedTick());

        PoolKey memory k = _ethKey();
        vm.expectRevert(UniswapV4HookAdapter.PoolAlreadyRegistered.selector);
        adapter.register(k);

        // each of the four refused permissions alone, and all together
        uint160[5] memory bad = [uint160(1 << 9), uint160(1 << 8), uint160(1 << 1), uint160(1 << 0), uint160(0x303)];
        for (uint256 i; i < bad.length; ++i) {
            k = _ethKey(); k.hooks = address(uint160(0x1234 << 20) | bad[i] | uint160(0xC00));
            vm.expectRevert(UniswapV4HookAdapter.HookNotSupported.selector);
            adapter.register(k);
        }
        // the first adapter's kind of pool is refused here, and taken there
        k = PoolKey({ currency0: PONS, currency1: USDG, fee: 3000, tickSpacing: 60, hooks: address(0) });
        vm.expectRevert(UniswapV4HookAdapter.BelongsToFirstAdapter.selector);
        adapter.register(k);
        assertGt(uint256(UniswapV4HookAdapter(payable(FIRST_ADAPTER)).indexOf(keccak256(abi.encode(k)))), 0, "PONS / USDG lives on the first adapter");
        // native ETH against a token that sorts below WETH
        k = _ethKey(); k.currency1 = address(0x1234);
        vm.expectRevert(UniswapV4HookAdapter.NativeBelowWeth.selector);
        adapter.register(k);
        k = _ethKey(); k.currency1 = WETH;
        vm.expectRevert(UniswapV4HookAdapter.NativeBelowWeth.selector);
        adapter.register(k);
        // a fixed fee over 1%
        k = _ethKey(); k.fee = 10_001;
        vm.expectRevert(UniswapV4HookAdapter.FeeNotSupported.selector);
        adapter.register(k);
        // not sorted
        k = _hookedKey(); (k.currency0, k.currency1) = (k.currency1, k.currency0);
        vm.expectRevert(UniswapV4HookAdapter.KeyNotSorted.selector);
        adapter.register(k);
        // a token with no reference
        k = _ethKey(); k.currency1 = 0xFFfFfFffFFfffFFfFFfFFFFFffFFFffffFfFFFfF;
        assertFalse(IRefH(REFERENCE).priced(k.currency1));
        vm.expectRevert(UniswapV4HookAdapter.TokenNotPriced.selector);
        adapter.register(k);
        // a key nobody initialised
        k = _ethKey(); k.tickSpacing = 7;
        vm.expectRevert(UniswapV4HookAdapter.PoolNotInitialized.selector);
        adapter.register(k);
    }

    function test_a_dynamic_fee_pool_shows_the_fee_it_stores_and_its_bound_counts_none() public {
        PoolKey memory k = _hookedKey();
        k.fee = 0x800000;
        IPoolManagerH(POOL_MANAGER).initialize(k, LibSqrtPrice.sqrtPriceAtTick(_curatedTick()));
        hook.setFee(k, 2500);
        (, address fa) = adapter.register(k);
        V4HookPoolFacade f = V4HookPoolFacade(fa);
        assertTrue(f.dynamicFee());
        assertEq(uint256(f.fee()), 2500, "the fee the pool stored that day, not the key's flag");
        assertEq(uint256(int256(f.maxOffsetTicks())), 50 + IRefH(REFERENCE).pairFeeTicks(WETH, USDG), "no tick from a fee the hook sets");

        // a hook showing 5% at registration gets 1% and no more
        k.tickSpacing = 10;
        IPoolManagerH(POOL_MANAGER).initialize(k, LibSqrtPrice.sqrtPriceAtTick(_curatedTick()));
        hook.setFee(k, 50_000);
        (, fa) = adapter.register(k);
        assertEq(uint256(V4HookPoolFacade(fa).fee()), 10_000);
        assertEq(uint256(int256(V4HookPoolFacade(fa).maxOffsetTicks())), 50 + IRefH(REFERENCE).pairFeeTicks(WETH, USDG), "and no wider bound for it");
        // and one showing nothing gets nothing
        k.tickSpacing = 1;
        IPoolManagerH(POOL_MANAGER).initialize(k, LibSqrtPrice.sqrtPriceAtTick(_curatedTick()));
        (, fa) = adapter.register(k);
        assertEq(uint256(V4HookPoolFacade(fa).fee()), 0);
        assertEq(uint256(int256(V4HookPoolFacade(fa).maxOffsetTicks())), 50 + IRefH(REFERENCE).pairFeeTicks(WETH, USDG));
    }

    /// The chain refuses a contract over 24,576 bytes; a forge test does not. The first build of the
    /// adapter was 941 bytes over and only the launch rehearsal said so (2026-12-04).
    function test_every_contract_fits_the_chains_size_limit() public {
        assertLt(address(adapter).code.length, 24_576, "the adapter");
        assertLt(address(adapter.facadeFactory()).code.length, 24_576, "the facade factory");
        assertLt(address(facade).code.length, 24_576, "a facade");
        emit log_named_uint("adapter, bytes", address(adapter).code.length);
        emit log_named_uint("factory, bytes", address(adapter.facadeFactory()).code.length);
        vm.expectRevert(UniswapV4HookAdapter.InvalidAddress.selector);
        new UniswapV4HookAdapter(POSITION_MANAGER, REFERENCE, VAULT, WETH, address(0xdead));     // a factory with no code
    }

    function test_only_the_vault_moves_anything() public {
        vm.expectRevert(UniswapV4HookAdapter.NotAuthorized.selector);
        adapter.mint(WETH, USDG, 1, -200000, -190000, 1, 1, 0, 0, VAULT, block.timestamp);
        vm.expectRevert(UniswapV4HookAdapter.NotAuthorized.selector);
        adapter.increaseLiquidity(1, 1, 1, block.timestamp);
        vm.expectRevert(UniswapV4HookAdapter.NotAuthorized.selector);
        adapter.decreaseLiquidity(1, 1, 0, 0, block.timestamp);
        vm.expectRevert(UniswapV4HookAdapter.NotAuthorized.selector);
        adapter.collect(1, VAULT);
        vm.expectRevert(UniswapV4HookAdapter.NotAuthorized.selector);
        adapter.burn(1);
        vm.startPrank(VAULT);
        vm.expectRevert(UniswapV4HookAdapter.OnlyToVault.selector);
        adapter.mint(WETH, USDG, 1, -200000, -190000, 1, 1, 0, 0, user, block.timestamp);
        vm.expectRevert(UniswapV4HookAdapter.PoolNotRegistered.selector);
        adapter.mint(address(0), USDG, 1, -200000, -190000, 1, 1, 0, 0, VAULT, block.timestamp);
        vm.expectRevert(UniswapV4HookAdapter.PoolNotRegistered.selector);
        adapter.mint(WETH, USDG, 2, -200000, -190000, 1, 1, 0, 0, VAULT, block.timestamp);
        vm.stopPrank();
    }

    // ---------- native ETH, through the live vault ----------

    function test_native_eth_deposit_harvest_add_funds_withdraw() public {
        uint256 w0 = IERC20(WETH).balanceOf(user);
        uint256 u0 = IERC20(USDG).balanceOf(user);
        (uint256 pid, uint256 tid) = _deposit(ID_ETH, user, 2e18, 6_000e6);
        _clean();
        uint256 spentW = w0 - IERC20(WETH).balanceOf(user);
        uint256 spentU = u0 - IERC20(USDG).balanceOf(user);
        emit log_named_uint("WETH in", spentW); emit log_named_uint("USDG in", spentU);
        (address t0, address t1, uint24 fee, , , uint128 liq) = adapter.getPosition(tid);
        assertEq(t0, WETH); assertEq(t1, USDG); assertEq(fee, index); assertGt(liq, 0);

        _churn(_ethKey(), 200_000e6);
        vm.prank(user);
        IVaultT(VAULT).harvest(pid);
        _clean();
        assertEq(adapter.held0(tid), 0); assertEq(adapter.held1(tid), 0);

        vm.prank(user);
        IVaultT(VAULT).increaseLiquidity(pid, 1e18, 3_000e6, block.timestamp + 600);
        _clean();
        (, , , , , uint128 liq2) = adapter.getPosition(tid);
        assertGt(liq2, liq, "add funds added");

        vm.warp(block.timestamp + 1 hours);
        uint256 w1 = IERC20(WETH).balanceOf(user);
        uint256 u1 = IERC20(USDG).balanceOf(user);
        vm.prank(user);
        IVaultT(VAULT).withdraw(pid, false);
        _clean();
        emit log_named_uint("WETH out", IERC20(WETH).balanceOf(user) - w1);
        emit log_named_uint("USDG out", IERC20(USDG).balanceOf(user) - u1);
        assertEq(user.balance, 0, "the user is paid in WETH, never in ETH");
        // in value, all that went in came back less the two 1% fees (the churn's fees are extra)
        (uint160 sp, , , , , , ) = facade.slot0();
        uint256 px = uint256(sp) * uint256(sp) / (1 << 96);      // USDG units per WETH unit, times 2^96
        uint256 valueIn = (w0 - w1) * px / (1 << 96) + (u0 - u1);
        uint256 valueOut = (IERC20(WETH).balanceOf(user) - w1) * px / (1 << 96) + (IERC20(USDG).balanceOf(user) - u1);
        assertApproxEqRel(valueOut, valueIn * 99 / 100, 0.01e18);
    }

    function test_two_positions_never_cross_on_native_eth() public {
        (, uint256 a) = _deposit(ID_ETH, user, 2e18, 6_000e6);
        (, uint256 b) = _deposit(ID_ETH, other, 5e18, 15_000e6);
        _churn(_ethKey(), 200_000e6);
        (, , , , , uint128 liqA) = adapter.getPosition(a);
        vm.startPrank(VAULT);
        (uint256 a0, uint256 a1) = adapter.decreaseLiquidity(a, liqA, 0, 0, block.timestamp);
        assertEq(adapter.held0(a), a0); assertEq(adapter.held1(a), a1);
        assertEq(IERC20(WETH).balanceOf(address(adapter)), a0, "A's ETH is held as WETH");
        assertEq(address(adapter).balance, 0);
        uint256 v0 = IERC20(WETH).balanceOf(VAULT);
        (uint256 fb0, ) = adapter.collect(b, VAULT);
        assertEq(IERC20(WETH).balanceOf(VAULT) - v0, fb0);
        assertEq(IERC20(WETH).balanceOf(address(adapter)), a0, "B's collect took none of A's");
        vm.expectRevert(UniswapV4HookAdapter.PositionNotEmpty.selector);
        adapter.burn(a);
        adapter.collect(a, VAULT);
        adapter.burn(a);
        vm.stopPrank();
        _clean();
    }

    // ---------- ETH nobody asked for ----------

    function test_one_forced_wei_locks_nothing() public {
        (uint256 pid, ) = _deposit(ID_ETH, user, 2e18, 6_000e6);
        new ForceEth{value: 1}(payable(address(adapter)));
        assertEq(address(adapter).balance, 1);
        // a withdrawal, the call that must never be stopped
        vm.warp(block.timestamp + 1 hours);
        vm.prank(user);
        IVaultT(VAULT).withdraw(pid, false);
        _clean();
        // and with a wei forced in again, a deposit, add funds and a harvest
        new ForceEth{value: 1}(payable(address(adapter)));
        (pid, ) = _deposit(ID_ETH, user, 2e18, 6_000e6);
        _clean();
        new ForceEth{value: 1}(payable(address(adapter)));
        vm.prank(user);
        IVaultT(VAULT).increaseLiquidity(pid, 1e18, 3_000e6, block.timestamp + 600);
        new ForceEth{value: 1}(payable(address(adapter)));
        vm.prank(user);
        IVaultT(VAULT).harvest(pid);
        _clean();
    }

    function test_eth_left_in_the_position_manager_by_a_stranger() public {
        vm.deal(other, 10 ether);
        // the PositionManager refuses a plain send, so the stranger leaves it the way one can: as
        // value on a call that needs none
        vm.prank(other);
        IPositionManagerV4Min(POSITION_MANAGER).modifyLiquidities{value: 3 ether}(abi.encode(bytes(""), new bytes[](0)), block.timestamp + 600);
        assertEq(POSITION_MANAGER.balance, 3 ether);

        (uint160 sqrtP, , , , , , ) = facade.slot0();
        (int24 lo, int24 hi) = _band(10, 50);
        _fundVault(2e18, 6_000e6);
        uint256 v0 = IERC20(WETH).balanceOf(VAULT);
        uint256 v1 = IERC20(USDG).balanceOf(VAULT);
        vm.prank(VAULT);
        (uint256 tid, , uint256 used0, uint256 used1) = adapter.mint(WETH, USDG, index, lo, hi, 2e18, 6_000e6, 0, 0, VAULT, block.timestamp);
        // the figure reported is what the pool took, and the stranger's ETH came to the vault on top
        assertEq(IERC20(USDG).balanceOf(VAULT), v1 - used1);
        assertEq(IERC20(WETH).balanceOf(VAULT), v0 - used0 + 3 ether, "the surplus is the vault's, and used is not understated");
        assertEq(POSITION_MANAGER.balance, 0);
        _clean();
        sqrtP;
        // the same on an increase
        vm.prank(other);
        IPositionManagerV4Min(POSITION_MANAGER).modifyLiquidities{value: 1 ether}(abi.encode(bytes(""), new bytes[](0)), block.timestamp + 600);
        _fundVault(1e18, 3_000e6);
        v0 = IERC20(WETH).balanceOf(VAULT);
        vm.prank(VAULT);
        (, used0, ) = adapter.increaseLiquidity(tid, 1e18, 3_000e6, block.timestamp);
        assertEq(IERC20(WETH).balanceOf(VAULT), v0 - used0 + 1 ether);
        _clean();
    }

    // ---------- the rounding: an honest add never fails by a wei ----------

    function testFuzz_an_add_takes_exactly_the_figure_reported(uint256 a0, uint256 a1, int24 centre, uint24 half, bool increase) public {
        a0 = bound(a0, 0, 50e18);
        a1 = bound(a1, 0, 150_000e6);
        centre = int24(bound(int256(centre), -400, 400));      // the band's middle, in spacings from the price
        half = uint24(bound(uint256(half), 1, 300));
        int24 mid = (_curatedTick() / 10 + centre) * 10;
        int24 lo = mid - int24(half) * 10;
        int24 hi = mid + int24(half) * 10;
        uint256 tid;
        if (increase) {
            _fundVault(1e18, 3_000e6);
            vm.prank(VAULT);
            try adapter.mint(WETH, USDG, index, lo, hi, 1e18, 3_000e6, 0, 0, VAULT, block.timestamp) returns (uint256 t, uint128, uint256, uint256) {
                tid = t;
            } catch (bytes memory err) {
                assertEq(bytes4(err), UniswapV4HookAdapter.ZeroLiquidity.selector, "only a band the money cannot enter is refused");
                return;
            }
            // whatever the first mint left of its allowance is not this test's subject
        }
        _fundVault(a0, a1);
        uint256 v0 = IERC20(WETH).balanceOf(VAULT);
        uint256 v1 = IERC20(USDG).balanceOf(VAULT);
        uint256 used0; uint256 used1;
        vm.prank(VAULT);
        if (increase) {
            try adapter.increaseLiquidity(tid, a0, a1, block.timestamp) returns (uint128, uint256 x, uint256 y) { (used0, used1) = (x, y); }
            catch (bytes memory err) { _onlyNothingToAdd(err); return; }
        } else {
            try adapter.mint(WETH, USDG, index, lo, hi, a0, a1, 0, 0, VAULT, block.timestamp) returns (uint256, uint128, uint256 x, uint256 y) { (used0, used1) = (x, y); }
            catch (bytes memory err) { _onlyNothingToAdd(err); return; }
        }
        assertEq(v0 - IERC20(WETH).balanceOf(VAULT), used0, "WETH: taken == reported");
        assertEq(v1 - IERC20(USDG).balanceOf(VAULT), used1, "USDG: taken == reported");
        assertLe(used0, a0); assertLe(used1, a1);
        _clean();
    }

    function _onlyNothingToAdd(bytes memory err) internal pure {
        bytes4 s = bytes4(err);
        require(s == UniswapV4HookAdapter.ZeroLiquidity.selector || s == UniswapV4HookAdapter.ZeroAmounts.selector,
            "an honest add was refused for another reason");
    }

    // ---------- hooks ----------

    function test_a_passive_hook_pool_lives_a_full_life_through_the_vault() public {
        _list(_hookedKey(), ID_HOOKED);
        (uint256 pid, uint256 tid) = _deposit(ID_HOOKED, user, 2e18, 6_000e6);
        _clean();
        _churn(_hookedKey(), 3_000e6);
        vm.prank(user);
        IVaultT(VAULT).harvest(pid);
        vm.prank(user);
        IVaultT(VAULT).increaseLiquidity(pid, 1e18, 3_000e6, block.timestamp + 600);
        vm.warp(block.timestamp + 1 hours);
        vm.prank(user);
        IVaultT(VAULT).withdraw(pid, false);
        _clean();
        tid;
    }

    /// The Auditor's MEDIUM: a hook that trades free pushes the price before the liquidity is
    /// minted and puts it back afterwards. A re-read alone sees the old price. The add must fail
    /// on the amounts, with slack on either side.
    function test_a_hook_that_pushes_and_restores_inside_the_add() public {
        (uint24 idx, ) = _list(_hookedKey(), ID_HOOKED);
        _deposit(ID_HOOKED, other, 20e18, 60_000e6);
        deal(USDG, HOOK, 1_000_000e6);
        deal(WETH, HOOK, 300e18);
        (int24 lo, int24 hi) = _band(60, 20);
        // slack on the USDG side, then on the WETH side: the vault offers far more of one than the band needs
        for (uint256 side; side < 2; ++side) {
            (uint256 a0, uint256 a1) = side == 0 ? (uint256(1e18), uint256(60_000e6)) : (uint256(20e18), uint256(3_000e6));
            hook.set(0, address(0), 0);
            _fundVault(a0, a1);
            uint256 snap = vm.snapshotState();
            vm.prank(VAULT);
            adapter.mint(WETH, USDG, idx, lo, hi, a0, a1, 0, 0, VAULT, block.timestamp);      // honest: passes
            vm.revertToState(snap);

            hook.set(1, address(0), 5_000e6);
            vm.prank(VAULT);
            vm.expectPartialRevert(MAXIMUM_AMOUNT_EXCEEDED);
            adapter.mint(WETH, USDG, idx, lo, hi, a0, a1, 0, 0, VAULT, block.timestamp);
        }
        // through the vault too
        hook.set(1, address(0), 5_000e6);
        vm.prank(user);
        vm.expectPartialRevert(MAXIMUM_AMOUNT_EXCEEDED);
        IVaultT(VAULT).deposit(ID_HOOKED, 2e18, 6_000e6, 1000, 0, true, true, block.timestamp + 600, address(0));
    }

    /// The re-read's own case: the push is made after the liquidity is in and left standing.
    function test_a_hook_that_pushes_after_the_add_and_leaves_it() public {
        (uint24 idx, V4HookPoolFacade f) = _list(_hookedKey(), ID_HOOKED);
        _deposit(ID_HOOKED, other, 20e18, 60_000e6);
        deal(USDG, HOOK, 1_000_000e6);
        (int24 lo, int24 hi) = _band(60, 20);
        hook.set(2, address(0), 20_000e6);
        _fundVault(2e18, 6_000e6);
        vm.prank(VAULT);
        vm.expectRevert(V4HookPoolFacade.PriceOutOfBounds.selector);
        adapter.mint(WETH, USDG, idx, lo, hi, 2e18, 6_000e6, 0, 0, VAULT, block.timestamp);
        // a push that stays inside the bound is an ordinary trade: the add stands
        hook.set(2, address(0), 10e6);
        vm.prank(VAULT);
        adapter.mint(WETH, USDG, idx, lo, hi, 2e18, 6_000e6, 0, 0, VAULT, block.timestamp);
        (, int24 spot, , , , , ) = f.slot0();
        assertLe(spot - _curatedTick(), f.maxOffsetTicks());
    }

    function test_a_hook_that_refuses_adds_cannot_hold_an_exit() public {
        _list(_hookedKey(), ID_HOOKED);
        (uint256 pid, ) = _deposit(ID_HOOKED, user, 2e18, 6_000e6);
        _churn(_hookedKey(), 3_000e6);
        hook.set(3, address(0), 0);
        vm.prank(user);
        vm.expectPartialRevert(HOOK_WRAPPED_ERROR);
        IVaultT(VAULT).deposit(ID_HOOKED, 2e18, 6_000e6, 1000, 0, true, true, block.timestamp + 600, address(0));
        vm.prank(user);
        vm.expectPartialRevert(HOOK_WRAPPED_ERROR);
        IVaultT(VAULT).increaseLiquidity(pid, 1e18, 3_000e6, block.timestamp + 600);
        // the exit does not ask the hook
        vm.warp(block.timestamp + 1 hours);
        uint256 w = IERC20(WETH).balanceOf(user);
        vm.prank(user);
        IVaultT(VAULT).withdraw(pid, false);
        assertGt(IERC20(WETH).balanceOf(user), w);
        _clean();
    }

    function test_a_hook_that_sends_eth_and_tokens_to_the_adapter_mid_call() public {
        (uint24 idx, ) = _list(_hookedEthKey(), ID_HOOKED_ETH);
        vm.deal(HOOK, 5 ether);
        deal(USDG, HOOK, 1_000e6);
        hook.set(4, address(adapter), 700e6);
        (int24 lo, int24 hi) = _band(60, 20);
        _fundVault(2e18, 6_000e6);
        uint256 v0 = IERC20(WETH).balanceOf(VAULT);
        uint256 v1 = IERC20(USDG).balanceOf(VAULT);
        vm.prank(VAULT);
        (, , uint256 used0, uint256 used1) = adapter.mint(WETH, USDG, idx, lo, hi, 2e18, 6_000e6, 0, 0, VAULT, block.timestamp);
        assertEq(IERC20(WETH).balanceOf(VAULT), v0 - used0 + 1 ether, "the gift reached the vault as WETH; used is not understated");
        assertEq(IERC20(USDG).balanceOf(VAULT), v1 - used1 + 700e6);
        _clean();
    }

    function test_a_hook_cannot_come_back_in() public {
        (uint24 idx, ) = _list(_hookedEthKey(), ID_HOOKED_ETH);
        (, uint256 tid) = _deposit(ID_HOOKED_ETH, other, 5e18, 15_000e6);
        deal(WETH, HOOK, 10e18);
        deal(USDG, HOOK, 100_000e6);
        hook.aim(VAULT, ID_HOOKED_ETH);
        hook.set(5, address(adapter), tid);
        // through the vault, so its own lock is held while the hook tries
        (uint256 pid, ) = _deposit(ID_HOOKED_ETH, user, 2e18, 6_000e6);
        assertFalse(hook.reentered(), "nothing the hook tried went through");
        _clean();
        hook.set(0, address(0), 0);
        vm.warp(block.timestamp + 1 hours);
        vm.prank(user);
        IVaultT(VAULT).withdraw(pid, false);
        idx;
    }

    // ---------- strangers at the PositionManager ----------

    function test_a_stranger_at_the_position_manager() public {
        (, uint256 tid) = _deposit(ID_ETH, user, 2e18, 6_000e6);
        (, , , , , uint128 before) = adapter.getPosition(tid);
        vm.deal(other, 10 ether);
        vm.startPrank(other);
        IERC20(USDG).approve(PERMIT2, type(uint256).max);
        IPermit2Min(PERMIT2).approve(USDG, POSITION_MANAGER, type(uint160).max, uint48(block.timestamp + 600));
        bytes[] memory params = new bytes[](2);
        params[0] = abi.encode(tid, uint256(before / 10), type(uint128).max, type(uint128).max, bytes(""));
        params[1] = abi.encode(address(0), USDG);
        vm.expectRevert(abi.encodeWithSignature("NotApproved(address)", other));
        IPositionManagerV4Min(POSITION_MANAGER).modifyLiquidities{value: 5 ether}(
            abi.encode(abi.encodePacked(uint8(0x00), uint8(0x0d)), params), block.timestamp + 600);
        // a stranger's sweep finds nothing of the vault's: the adapter swept its own call
        bytes[] memory sw = new bytes[](1);
        sw[0] = abi.encode(address(0), other);
        IPositionManagerV4Min(POSITION_MANAGER).modifyLiquidities(abi.encode(abi.encodePacked(uint8(0x14)), sw), block.timestamp + 600);
        assertEq(other.balance, 10 ether, "nothing to sweep");
        vm.stopPrank();
        (, , , , , uint128 afterLiq) = adapter.getPosition(tid);
        assertEq(afterLiq, before, "the range is as it was");
    }

    // ---------- the vault's other paths, on a pool of native ETH ----------

    address constant GAS_BANK = 0x3fc7de6ae883B43543A7d73896E7EA9bBb0A9341;   // the diamond's keeper

    function _spot() internal view returns (int24 t) { (, t, , , , , ) = facade.slot0(); }

    /// trade the live ETH / USDG pool until its tick is `target`
    function _pushTo(int24 target) internal {
        if (target < _spot()) {
            vm.deal(address(swapper), 1e24);
            swapper.swapTo(_ethKey(), true, 1e24, LibSqrtPrice.sqrtPriceAtTick(target));
        } else {
            deal(USDG, address(swapper), 1e15);
            swapper.swapTo(_ethKey(), false, 1e15, LibSqrtPrice.sqrtPriceAtTick(target));
        }
    }

    function _lastRange() internal view returns (uint256 tid, int24 lower, int24 upper) {
        tid = IPositionManagerV4Min(POSITION_MANAGER).nextTokenId() - 1;
        (, , , lower, upper, ) = adapter.getPosition(tid);
    }

    /// a narrow band, then the pool pushed out of it but still inside the bound
    function _narrowBandLeftBehind(uint256 delay) internal returns (uint256 id, uint256 tid) {
        vm.prank(satellite);
        facade.setMaxOffsetTicks(250);
        tid = IPositionManagerV4Min(POSITION_MANAGER).nextTokenId();
        vm.prank(user);
        id = IVaultT(VAULT).deposit(ID_ETH, 2e18, 6_000e6, 100, delay, true, true, block.timestamp + 600, address(0));
        (, , , int24 lower, int24 upper, ) = adapter.getPosition(tid);
        int24 c = _curatedTick();
        int24 b = facade.maxOffsetTicks();
        int24 target = upper + 15 <= c + b ? upper + 15 : lower - 15;
        assertTrue(target <= c + b && target >= c - b, "the bound reaches a spacing past this band");
        _pushTo(target);
        int24 spot = _spot();
        assertTrue(spot >= upper || spot < lower, "the pool has left the band");
    }

    function _assertOneSidedAtThePrice(int24 lower, int24 upper, int24 spot) internal pure {
        bool below = upper <= spot && spot - upper < 10;
        bool above = spot < lower && lower - spot <= 10;
        assertTrue(below || above, "the new band is one-sided and touches the pool's price");
    }

    function test_keeper_tracks_and_rebalances_and_holds_past_the_bound() public {
        (uint256 id, uint256 oldTid) = _narrowBandLeftBehind(0);
        vm.startPrank(GAS_BANK);
        IVaultT(VAULT).executeKeeperAction(id, 1);
        IVaultT(VAULT).executeKeeperAction(id, 2);
        vm.stopPrank();
        _clean();
        (uint256 newTid, int24 lower, int24 upper) = _lastRange();
        assertGt(newTid, oldTid, "a new V4 position replaced the old one");
        _assertOneSidedAtThePrice(lower, upper, _spot());

        // one tick past the bound every keeper action stops with the facade's own error, unwrapped
        int24 c = _curatedTick();
        int24 b = facade.maxOffsetTicks();
        _pushTo(_spot() > c ? c + b + 1 : c - b - 1);
        vm.startPrank(GAS_BANK);
        for (uint8 action = 1; action <= 3; ++action) {
            vm.expectRevert(V4HookPoolFacade.PriceOutOfBounds.selector);
            IVaultT(VAULT).executeKeeperAction(id, action);
        }
        vm.stopPrank();
        // the exit needs no price
        vm.warp(block.timestamp + 1 hours);
        vm.prank(user);
        IVaultT(VAULT).withdraw(id, false);
        _clean();
    }

    function test_rebalance_now_and_apply_now() public {
        (uint256 id, uint256 oldTid) = _narrowBandLeftBehind(3600);
        vm.prank(user);
        IVaultT(VAULT).manualSnuggle(id);
        _clean();
        (uint256 tid2, int24 lo2, int24 up2) = _lastRange();
        assertGt(tid2, oldTid);
        _assertOneSidedAtThePrice(lo2, up2, _spot());

        vm.warp(block.timestamp + 1 hours);
        _pushTo(lo2 + 5);
        vm.prank(user);
        IVaultT(VAULT).remint(id);
        _clean();
        (uint256 tid3, int24 lower, int24 upper) = _lastRange();
        assertGt(tid3, tid2);
        int24 spot = _spot();
        assertTrue(lower <= spot && spot < upper, "re-minted round the pool's own price");
        vm.prank(user);
        IVaultT(VAULT).withdraw(id, false);
        _clean();
    }

    function test_a_curve_is_deposited_recut_and_withdrawn() public {
        uint256 first = IPositionManagerV4Min(POSITION_MANAGER).nextTokenId();
        vm.prank(user);
        uint256 id = IVaultT(VAULT).depositShape(ShapeParamsT({
            poolId: ID_ETH, strategy: 1, amount0Desired: 3e18, amount1Desired: 9_000e6, widthSpacings: 10, shells: 3,
            side: 0, rebalanceDelay: 0, autoSnuggle: true, autoCompound: true, closeOnFill: false, expiry: 0,
            deadline: block.timestamp + 600, ref: address(0) }));
        assertEq(IPositionManagerV4Min(POSITION_MANAGER).nextTokenId() - first, 3, "three V4 positions, one per shell");
        _clean();
        vm.warp(block.timestamp + 1 hours);
        _churn(_ethKey(), 200_000e6);
        vm.prank(user);
        IVaultT(VAULT).remint(id);          // the re-cut: every shell out and in again, both tokens added
        uint256 minted = IPositionManagerV4Min(POSITION_MANAGER).nextTokenId() - first;
        assertTrue(minted >= 6 && minted <= 8, "the re-cut minted the shells anew");
        _clean();
        vm.prank(user);
        IVaultT(VAULT).withdraw(id, false);
        _clean();
    }

    function test_a_limit_order_in_eth_closes_when_the_pool_crosses_it() public {
        vm.prank(satellite);
        facade.setMaxOffsetTicks(250);
        uint256 tid = IPositionManagerV4Min(POSITION_MANAGER).nextTokenId();
        vm.prank(user);
        uint256 id = IVaultT(VAULT).depositShape(ShapeParamsT({
            poolId: ID_ETH, strategy: 3, amount0Desired: 1e18, amount1Desired: 0, widthSpacings: 1, shells: 0,
            side: 1, rebalanceDelay: 0, autoSnuggle: false, autoCompound: false, closeOnFill: true, expiry: 0,
            deadline: block.timestamp + 600, ref: address(0) }));
        (, , , int24 lower, int24 upper, uint128 liq) = adapter.getPosition(tid);
        assertGt(liq, 0);
        assertGt(lower, _spot(), "a sell order sits above the price");
        _clean();
        vm.prank(GAS_BANK);
        vm.expectRevert(bytes4(keccak256("NotFilled()")));
        IVaultT(VAULT).executeKeeperAction(id, 4);
        _pushTo(upper + 1);
        uint256 u = IERC20(USDG).balanceOf(user);
        vm.prank(GAS_BANK);
        IVaultT(VAULT).executeKeeperAction(id, 4);
        assertGt(IERC20(USDG).balanceOf(user), u, "the order's proceeds reached the owner");
        assertEq(IPositionManagerV4Min(POSITION_MANAGER).getPositionLiquidity(tid), 0);
        _clean();
    }

    // ---------- the largest pool on the chain ----------

    /// ETH / USDG with a dynamic fee and the hook 0x987e...bcc0 (bits: before and after initialize,
    /// add and swap): 43% of the chain's V4 volume in the survey of 2026-12-04. Its code has NOT
    /// been read; this only shows what the fork says about a life cycle on it.
    function test_the_largest_pool_a_full_life_cycle() public {
        PoolKey memory k = PoolKey({ currency0: address(0), currency1: USDG, fee: 0x800000, tickSpacing: 1,
            hooks: address(uint160(0x00987e330f00b79864a07fe81dfac344d0078abcc0)) });
        (uint24 idx, address fa) = adapter.register(k);
        V4HookPoolFacade f = V4HookPoolFacade(fa);
        emit log_named_uint("the fee the pool stores today, pips", f.fee());
        emit log_named_int("its bound, ticks", f.maxOffsetTicks());
        (, int24 spot, , , , , ) = f.slot0();
        emit log_named_int("its price against the curated average, ticks", spot - _curatedTick());
        bytes32 id = keccak256("v4b:ETH/USDG:big");
        vm.prank(satellite);
        IVaultT(VAULT).addPoolDirect(id, fa, WETH, USDG, idx, 1, address(adapter), address(0), POSITION_MANAGER);
        (uint256 pid, ) = _deposit(id, user, 2e18, 6_000e6);
        _clean();
        // On the fork (2026-12-04) this hook's beforeSwap fails with no data after using all the gas
        // it is given. That may be the fork and not the chain: Foundry has none of this chain's
        // precompiles. So the test trades the pool only if it can, and harvests only if it traded.
        deal(USDG, address(swapper), 200_000e6);
        try swapper.swap{gas: 5_000_000}(k, false, 200_000e6) {
            swapper.swap(k, true, address(swapper).balance);
            emit log_string("a plain swap went through");
            vm.prank(user);
            IVaultT(VAULT).harvest(pid);
        } catch {
            emit log_string("a plain swap failed in the hook's beforeSwap (on the fork)");
        }
        vm.prank(user);
        IVaultT(VAULT).increaseLiquidity(pid, 1e18, 3_000e6, block.timestamp + 600);
        _clean();
        vm.warp(block.timestamp + 1 hours);
        uint256 w = IERC20(WETH).balanceOf(user);
        vm.prank(user);
        IVaultT(VAULT).withdraw(pid, false);
        assertGt(IERC20(WETH).balanceOf(user), w);
        _clean();
    }

    // ---------- opening the venue to public listing ----------

    function _openVenue(address a) internal {
        ListingInit.Venue[] memory venues = new ListingInit.Venue[](1);
        venues[0] = ListingInit.Venue({ positionAdapter: a, open: true, rewardAdapter: address(0) });
        address init = address(new ListingInit());
        vm.prank(satellite);
        IDiamondCut(VAULT).diamondCut(new IDiamondCut.FacetCut[](0), init,
            abi.encodeCall(ListingInit.init, (venues, new address[](0), type(uint256).max)));
    }

    function test_the_venue_cut_needs_an_ibex_listing_first_and_then_the_public_can_list() public {
        // an adapter no admin listing has named: the cut reverts
        UniswapV4HookAdapter fresh = new UniswapV4HookAdapter(POSITION_MANAGER, REFERENCE, VAULT, WETH, address(new V4HookFacadeFactory()));
        ListingInit.Venue[] memory venues = new ListingInit.Venue[](1);
        venues[0] = ListingInit.Venue({ positionAdapter: address(fresh), open: true, rewardAdapter: address(0) });
        address init = address(new ListingInit());
        bytes memory data = abi.encodeCall(ListingInit.init, (venues, new address[](0), type(uint256).max));
        vm.prank(satellite);
        vm.expectPartialRevert(INIT_FAILED_OR_VENUE);
        IDiamondCut(VAULT).diamondCut(new IDiamondCut.FacetCut[](0), init, data);

        // this suite's adapter has ETH / USDG listed by the satellite: the cut goes through
        _openVenue(address(adapter));

        // a stranger makes a hooked pool, registers it and lists it, paying the fee
        PoolKey memory k = _hookedEthKey();
        IPoolManagerH(POOL_MANAGER).initialize(k, LibSqrtPrice.sqrtPriceAtTick(_curatedTick()));
        ListingFacet lf = ListingFacet(VAULT);
        vm.deal(other, 1 ether);
        vm.startPrank(other);
        (uint24 idx, address fa) = adapter.register(k);
        uint256 fee = lf.listingFeeFor(other);
        bytes32 poolId = lf.listPool{value: fee}(address(adapter), USDG, WETH, idx);       // the vault's tokens, either order
        vm.expectRevert(ListingFacet.TokenRefused.selector);
        lf.listPool{value: fee}(address(adapter), USDG, address(0), idx);                  // never under address 0
        vm.stopPrank();
        assertTrue(lf.isCommunityPool(poolId));
        (address pool, address t0, address t1, uint24 f, int24 spacing, bool active, address pa, address rew) = IVaultPools(VAULT).approvedPools(poolId);
        assertEq(pool, fa); assertEq(t0, WETH); assertEq(t1, USDG); assertEq(f, idx); assertEq(spacing, 60);
        assertTrue(active); assertEq(pa, address(adapter)); assertEq(rew, address(0));
        (uint256 pid, ) = _deposit(poolId, user, 2e18, 6_000e6);
        vm.warp(block.timestamp + 1 hours);
        vm.prank(user);
        IVaultT(VAULT).withdraw(pid, false);
        _clean();
    }
}

interface IVaultPools {
    function approvedPools(bytes32 poolId) external view returns (address pool, address token0, address token1, uint24 fee,
        int24 tickSpacing, bool active, address positionAdapter, address rewardAdapter);
}
