// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "../../src/v4/UniswapV4PositionAdapter.sol";
import "../../src/v4/CuratedPriceReference.sol";
import "../../src/v2/libraries/LibSqrtPrice.sol";
import "../../src/v2/facets/FundsFacet.sol";

interface ILoupeT { function facetAddress(bytes4 selector) external view returns (address); }

interface IVaultT {
    function adminSatellite() external view returns (address);
    function addPoolDirect(bytes32 poolId, address pool, address token0, address token1, uint24 fee, int24 tickSpacing,
        address positionAdapter, address rewardAdapter, address nftManager) external;
    function removePool(bytes32 poolId) external;
    function pause() external;
    function deposit(bytes32 poolId, uint256 amount0Desired, uint256 amount1Desired, uint24 rangeWidthBps,
        uint256 rebalanceDelay, bool autoSnuggleEnabled, bool autoCompoundEnabled, uint256 deadline, address ref)
        external returns (uint256 positionId);
    function withdraw(uint256 positionId, bool returnNFT) external;
    function harvest(uint256 positionId) external;
    function deposit(bytes32 poolId, uint256 amount0Desired, uint256 amount1Desired, uint24 rangeWidthBps,
        uint256 rebalanceDelay, bool autoSnuggleEnabled, bool autoCompoundEnabled, uint256 deadline, address ref, bool stake)
        external returns (uint256 positionId);
    function executeKeeperAction(uint256 positionId, uint8 actionType) external;
    function manualSnuggle(uint256 positionId) external;
    function remint(uint256 positionId) external;
    function increaseLiquidity(uint256 positionId, uint256 amount0Desired, uint256 amount1Desired, uint256 deadline) external;
    function depositShape(ShapeParamsT calldata p) external returns (uint256 positionId);
    function positions(uint256 tokenId) external view returns (address owner, bytes32 poolId, uint256 a, uint256 b, uint256 c, bool d, bool e);
}

struct ShapeParamsT {
    bytes32 poolId; uint8 strategy; uint256 amount0Desired; uint256 amount1Desired; int24 widthSpacings; uint8 shells;
    uint8 side; uint256 rebalanceDelay; bool autoSnuggle; bool autoCompound; bool closeOnFill; uint64 expiry;
    uint256 deadline; address ref;
}

interface IPermit2T {
    function allowance(address owner, address token, address spender) external view returns (uint160, uint48, uint48);
}

interface IPoolManagerT {
    struct SwapParams { bool zeroForOne; int256 amountSpecified; uint160 sqrtPriceLimitX96; }
    function unlock(bytes calldata data) external returns (bytes memory);
    function swap(PoolKey memory key, SwapParams memory params, bytes calldata hookData) external returns (int256 delta);
    function sync(address currency) external;
    function settle() external payable returns (uint256);
    function take(address currency, address to, uint256 amount) external;
}

/// Swaps in a V4 pool straight through the PoolManager, to move the price and earn the pool fees.
contract V4Swapper {
    IPoolManagerT immutable pm;
    constructor(address _pm) { pm = IPoolManagerT(_pm); }

    /// sell `amountIn` of token0 (zeroForOne) or token1, down or up to `limit`
    function swap(PoolKey memory key, bool zeroForOne, uint256 amountIn, uint160 limit) external {
        pm.unlock(abi.encode(key, zeroForOne, amountIn, limit));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        (PoolKey memory key, bool zeroForOne, uint256 amountIn, uint160 limit) = abi.decode(data, (PoolKey, bool, uint256, uint160));
        int256 delta = pm.swap(key, IPoolManagerT.SwapParams(zeroForOne, -int256(amountIn), limit), "");
        int128 d0 = int128(delta >> 128);
        int128 d1 = int128(delta);
        _square(key.currency0, d0);
        _square(key.currency1, d1);
        return "";
    }

    function _square(address token, int128 d) internal {
        if (d < 0) {
            pm.sync(token);
            IERC20(token).transfer(address(pm), uint256(uint128(-d)));
            pm.settle();
        } else if (d > 0) {
            pm.take(token, address(this), uint256(uint128(d)));
        }
    }
}

/// Fork tests of the V4 position adapter against the live chain and the live vault: the pool is
/// listed in the real diamond by its satellite, and deposits and withdrawals go through the vault.
contract V4AdapterTest is Test {
    uint256 constant FORK_BLOCK = 127_300_000;

    address constant VAULT = 0xB5F57050a16FA7054FDf59b241F34Ac99b713369;
    address constant POOL_MANAGER = 0x8366a39CC670B4001A1121B8F6A443A643e40951;
    address constant POSITION_MANAGER = 0x58daec3116aae6D93017bAAea7749052E8a04fA7;
    address constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address constant WETH = 0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73;
    address constant PONS = 0x39dBED3a2bd333467115dE45665cC57F813C4571;

    bytes32 immutable ID_PONS_USDG = keccak256("up:PONS/USDG:ts60");
    // PONS's reference, as the owner chose on 2026-12-01: the deepest curated pool, the Uniswap V3
    // WETH/PONS 0.3% pool, with WETH priced through the up. WETH/USDG pool (two hops)
    bytes32 immutable ID_WETH_PONS = keccak256("uni:WETH/PONS:f3000");
    bytes32 immutable ID_WETH_USDG = keccak256("up:WETH/USDG");
    bytes32 immutable V4_ID = keccak256("v4:PONS/USDG");

    CuratedPriceReference ref;
    UniswapV4PositionAdapter adapter;
    V4PoolFacade facade;
    V4Swapper swapper;
    address satellite;
    uint24 index;
    address user = address(0xA11CE);
    address other = address(0xB0B);

    function _key() internal pure returns (PoolKey memory) {
        return PoolKey({ currency0: PONS, currency1: USDG, fee: 3000, tickSpacing: 60, hooks: address(0) });
    }

    function setUp() public {
        vm.rollFork(FORK_BLOCK);
        satellite = IVaultT(VAULT).adminSatellite();
        ref = new CuratedPriceReference(VAULT, USDG);
        vm.startPrank(satellite);
        ref.setReference(WETH, ID_WETH_USDG);
        ref.setReference(PONS, ID_WETH_PONS);
        vm.stopPrank();
        adapter = new UniswapV4PositionAdapter(POSITION_MANAGER, address(ref), VAULT);
        address f;
        (index, f) = adapter.register(_key());
        facade = V4PoolFacade(f);
        vm.prank(satellite);
        IVaultT(VAULT).addPoolDirect(V4_ID, f, PONS, USDG, index, 60, address(adapter), address(0), POSITION_MANAGER);
        swapper = new V4Swapper(POOL_MANAGER);
        for (uint256 i; i < 2; ++i) {
            address u = i == 0 ? user : other;
            deal(PONS, u, 1_000_000e18);
            deal(USDG, u, 1_000_000e6);
            vm.startPrank(u);
            IERC20(PONS).approve(VAULT, type(uint256).max);
            IERC20(USDG).approve(VAULT, type(uint256).max);
            vm.stopPrank();
        }
    }

    function _clean() internal view {
        assertEq(IERC20(PONS).balanceOf(address(adapter)), 0, "adapter holds no PONS");
        assertEq(IERC20(USDG).balanceOf(address(adapter)), 0, "adapter holds no USDG");
        assertEq(IERC20(PONS).allowance(address(adapter), PERMIT2), 0);
        assertEq(IERC20(USDG).allowance(address(adapter), PERMIT2), 0);
        (uint160 a0, , ) = IPermit2T(PERMIT2).allowance(address(adapter), PONS, POSITION_MANAGER);
        (uint160 a1, , ) = IPermit2T(PERMIT2).allowance(address(adapter), USDG, POSITION_MANAGER);
        assertEq(a0, 0, "no Permit2 allowance left on PONS");
        assertEq(a1, 0, "no Permit2 allowance left on USDG");
    }

    function test_register() public {
        assertEq(index, 1);
        assertEq(adapter.getPool(PONS, USDG, 1), address(facade));
        assertEq(adapter.getPool(USDG, PONS, 1), address(0), "the tokens must be the key's, in its order");
        assertEq(adapter.getPool(PONS, WETH, 1), address(0), "another pair is not handed this pool");
        assertEq(adapter.getPool(PONS, USDG, 2), address(0));
        assertEq(adapter.getPool(address(0), address(0), 0), address(0), "index 0 is nobody's pool");
        // 50 + the pool's 0.3% + the reference pool's fee, as the reference reports it
        assertEq(uint256(int256(facade.maxOffsetTicks())), 50 + 30 + ref.pairFeeTicks(PONS, USDG));
        emit log_named_int("the bound PONS/USDG on V4 is born with, in ticks", facade.maxOffsetTicks());
        emit log_named_int("the V4 pool's price against the two-hop curated average, in ticks", _spot() - _curated());
        assertEq(adapter.positionManager(), POSITION_MANAGER);

        PoolKey memory k = _key();
        vm.expectRevert(UniswapV4PositionAdapter.PoolAlreadyRegistered.selector);
        adapter.register(k);
        k.hooks = address(0x1234);
        vm.expectRevert(UniswapV4PositionAdapter.HookNotSupported.selector);
        adapter.register(k);
        k = _key(); k.fee = 0x800000;
        vm.expectRevert(UniswapV4PositionAdapter.FeeNotSupported.selector);
        adapter.register(k);
        k = _key(); k.fee = 10_001;
        vm.expectRevert(UniswapV4PositionAdapter.FeeNotSupported.selector);
        adapter.register(k);
        k = _key(); k.currency0 = address(0);
        vm.expectRevert(UniswapV4PositionAdapter.NativeCurrencyNotSupported.selector);
        adapter.register(k);
        k = _key(); (k.currency0, k.currency1) = (k.currency1, k.currency0);
        vm.expectRevert(UniswapV4PositionAdapter.KeyNotSorted.selector);
        adapter.register(k);
        k = _key(); k.currency0 = 0x57C0E45cB534413D1C20A4240955d6bB250BB4F1;      // UP sorts below USDG and has no reference here
        vm.expectRevert(UniswapV4PositionAdapter.TokenNotPriced.selector);
        adapter.register(k);
        k = _key(); k.tickSpacing = 7;       // a key nobody initialised
        vm.expectRevert(UniswapV4PositionAdapter.PoolNotInitialized.selector);
        adapter.register(k);
    }

    function test_only_the_vault_moves_anything() public {
        vm.expectRevert(UniswapV4PositionAdapter.NotAuthorized.selector);
        adapter.mint(PONS, USDG, 1, -300000, -290000, 1, 1, 0, 0, VAULT, block.timestamp);
        vm.expectRevert(UniswapV4PositionAdapter.NotAuthorized.selector);
        adapter.decreaseLiquidity(1, 1, 0, 0, block.timestamp);
        vm.expectRevert(UniswapV4PositionAdapter.NotAuthorized.selector);
        adapter.collect(1, VAULT);
        vm.expectRevert(UniswapV4PositionAdapter.NotAuthorized.selector);
        adapter.burn(1);
        vm.startPrank(VAULT);
        vm.expectRevert(UniswapV4PositionAdapter.OnlyToVault.selector);
        adapter.mint(PONS, USDG, 1, -300000, -290000, 1, 1, 0, 0, user, block.timestamp);
        vm.expectRevert(UniswapV4PositionAdapter.PoolNotRegistered.selector);
        adapter.mint(PONS, WETH, 1, -300000, -290000, 1, 1, 0, 0, VAULT, block.timestamp);
        vm.expectRevert(UniswapV4PositionAdapter.PoolNotRegistered.selector);
        adapter.mint(PONS, USDG, 2, -300000, -290000, 1, 1, 0, 0, VAULT, block.timestamp);
        vm.expectRevert(UniswapV4PositionAdapter.OnlyToVault.selector);
        adapter.collect(1, user);
        vm.stopPrank();
        // a position of the live PositionManager in a pool that is not registered here is not reported
        vm.expectRevert(UniswapV4PositionAdapter.PoolNotRegistered.selector);
        adapter.getPosition(1);
    }

    function test_deposit_and_withdraw_through_the_vault() public {
        uint256 p0 = IERC20(PONS).balanceOf(user);
        uint256 u0 = IERC20(USDG).balanceOf(user);
        vm.prank(user);
        uint256 id = IVaultT(VAULT).deposit(V4_ID, 10_000e18, 500e6, 1000, 0, true, true, block.timestamp + 600, address(0));
        _clean();
        uint256 spentP = p0 - IERC20(PONS).balanceOf(user);
        uint256 spentU = u0 - IERC20(USDG).balanceOf(user);
        assertGt(spentP + spentU, 0);
        emit log_named_uint("PONS in", spentP); emit log_named_uint("USDG in", spentU);

        vm.warp(block.timestamp + 1 days);
        vm.prank(user);
        IVaultT(VAULT).withdraw(id, false);
        _clean();
        uint256 backP = IERC20(PONS).balanceOf(user) - (p0 - spentP);
        uint256 backU = IERC20(USDG).balanceOf(user) - (u0 - spentU);
        emit log_named_uint("PONS out", backP); emit log_named_uint("USDG out", backU);
        // the 1% entry fee and the 1% exit fee, and nothing else, are missing
        assertApproxEqRel(backP, spentP * 99 / 100 * 99 / 100, 0.002e18);
        assertApproxEqRel(backU, spentU * 99 / 100 * 99 / 100, 0.002e18);
    }

    function _deposit(address who, uint256 a0, uint256 a1) internal returns (uint256 id, uint256 tokenId) {
        tokenId = IPositionManagerV4Min(POSITION_MANAGER).nextTokenId();
        vm.prank(who);
        id = IVaultT(VAULT).deposit(V4_ID, a0, a1, 1000, 0, true, true, block.timestamp + 600, address(0));
        assertEq(IPositionManagerV4Min(POSITION_MANAGER).ownerOf(tokenId), VAULT, "the vault owns the V4 position");
    }

    /// trade the V4 pool both ways, so positions in range earn fees and the price ends near where it began
    function _churn(uint256 usdg) internal {
        deal(USDG, address(swapper), usdg);
        swapper.swap(_key(), false, usdg, LibSqrtPrice.sqrtPriceAtTick(887000));
        swapper.swap(_key(), true, IERC20(PONS).balanceOf(address(swapper)), LibSqrtPrice.sqrtPriceAtTick(-887000));
    }

    /// What a stranger can do to a range the vault holds, at Uniswap's PositionManager as deployed
    /// on this chain: nothing. An increase, a decrease and a collect each need the NFT owner's
    /// approval. The vault gives it to the pool's position adapter, which acts for the vault alone,
    /// and to a reward adapter if the pool has one: a V4 pool is listed with none. (So no liquidity
    /// reaches such a pool's range outside the vault's own log: scripts/closed_positions.py relies
    /// on it, and gives no figure for a V4 pool that has a reward adapter.)
    function test_a_stranger_at_the_position_manager() public {
        (, uint256 tid) = _deposit(user, 10_000e18, 500e6);
        (, , , , , uint128 before) = adapter.getPosition(tid);
        vm.startPrank(other);
        IERC20(PONS).approve(PERMIT2, type(uint256).max);
        IERC20(USDG).approve(PERMIT2, type(uint256).max);
        IPermit2Min(PERMIT2).approve(PONS, POSITION_MANAGER, type(uint160).max, uint48(block.timestamp + 600));
        IPermit2Min(PERMIT2).approve(USDG, POSITION_MANAGER, type(uint160).max, uint48(block.timestamp + 600));
        bytes[] memory params = new bytes[](2);
        params[1] = abi.encode(PONS, USDG);
        // an increase
        params[0] = abi.encode(tid, uint256(before / 10), type(uint128).max, type(uint128).max, bytes(""));
        vm.expectRevert(abi.encodeWithSignature("NotApproved(address)", other));
        IPositionManagerV4Min(POSITION_MANAGER).modifyLiquidities(
            abi.encode(abi.encodePacked(uint8(0x00), uint8(0x0d)), params), block.timestamp + 600);
        // a decrease, and a collect (a decrease of nothing), both paid to the stranger
        params[1] = abi.encode(PONS, USDG, other);
        for (uint256 k; k < 2; ++k) {
            params[0] = abi.encode(tid, k == 0 ? uint256(before / 10) : uint256(0), uint128(0), uint128(0), bytes(""));
            vm.expectRevert();
            IPositionManagerV4Min(POSITION_MANAGER).modifyLiquidities(
                abi.encode(abi.encodePacked(uint8(0x01), uint8(0x11)), params), block.timestamp + 600);
        }
        vm.stopPrank();
        (, , , , , uint128 afterLiq) = adapter.getPosition(tid);
        assertEq(afterLiq, before, "the range is as it was");
    }

    function test_harvest_pays_the_pools_fees() public {
        (uint256 id, uint256 tid) = _deposit(user, 10_000e18, 500e6);
        _churn(2_000e6);
        uint256 p = IERC20(PONS).balanceOf(user);
        uint256 u = IERC20(USDG).balanceOf(user);
        vm.prank(user);
        IVaultT(VAULT).harvest(id);
        _clean();
        assertEq(adapter.held0(tid), 0); assertEq(adapter.held1(tid), 0);
        // auto-compound is on: the fees went back into the position or to the owner, never stayed here
        (, , , , , uint128 liq) = adapter.getPosition(tid);
        assertGt(liq, 0);
        emit log_named_uint("PONS to owner", IERC20(PONS).balanceOf(user) - p);
        emit log_named_uint("USDG to owner", IERC20(USDG).balanceOf(user) - u);
        vm.warp(block.timestamp + 1 hours);
        vm.prank(user);
        IVaultT(VAULT).withdraw(id, false);
        _clean();
    }

    function test_two_positions_never_cross() public {
        (, uint256 a) = _deposit(user, 10_000e18, 500e6);
        (, uint256 b) = _deposit(other, 40_000e18, 2_000e6);
        _churn(2_000e6);
        (, , , , , uint128 liqA) = adapter.getPosition(a);
        (, , , , , uint128 liqB) = adapter.getPosition(b);

        // the vault's own sequence, by hand: A's principal is held for A alone
        vm.startPrank(VAULT);
        (uint256 a0, uint256 a1) = adapter.decreaseLiquidity(a, liqA, 0, 0, block.timestamp);
        assertEq(adapter.held0(a), a0); assertEq(adapter.held1(a), a1);
        assertEq(adapter.held0(b), 0); assertEq(adapter.held1(b), 0);
        assertEq(IERC20(PONS).balanceOf(address(adapter)), a0, "what is held is what arrived");
        assertEq(IERC20(USDG).balanceOf(address(adapter)), a1);

        // B collects while A's tokens sit here: B gets its own fees and not a unit of A's
        uint256 v0 = IERC20(PONS).balanceOf(VAULT);
        uint256 v1 = IERC20(USDG).balanceOf(VAULT);
        (uint256 fb0, uint256 fb1) = adapter.collect(b, VAULT);
        assertEq(IERC20(PONS).balanceOf(VAULT) - v0, fb0); assertEq(IERC20(USDG).balanceOf(VAULT) - v1, fb1);
        assertEq(adapter.held0(a), a0, "A's record is untouched by B's collect");
        assertEq(IERC20(PONS).balanceOf(address(adapter)), a0);
        assertEq(IERC20(USDG).balanceOf(address(adapter)), a1);
        assertLt(fb0, a0); assertLt(fb1, a1);       // B is four times A, yet took less than A's principal: only fees

        // a burn is refused while anything is held or any liquidity is left
        vm.expectRevert(UniswapV4PositionAdapter.PositionNotEmpty.selector);
        adapter.burn(a);
        vm.expectRevert(UniswapV4PositionAdapter.PositionNotEmpty.selector);
        adapter.burn(b);

        (uint256 c0, uint256 c1) = adapter.collect(a, VAULT);
        assertEq(c0, a0); assertEq(c1, a1);
        (uint256 again0, uint256 again1) = adapter.collect(a, VAULT);
        assertEq(again0 + again1, 0, "a second collect of an empty position pays nothing");
        adapter.burn(a);
        vm.stopPrank();
        _clean();
        (, , , , , uint128 liqBAfter) = adapter.getPosition(b);
        assertEq(liqBAfter, liqB, "B's liquidity was never touched");
    }

    function _breakThePrice() internal {
        vm.prank(satellite);
        ref.setReference(PONS, bytes32(0));
        uint32[] memory ago = new uint32[](2);
        ago[0] = 300;
        vm.expectRevert(CuratedPriceReference.NotPriced.selector);
        facade.observe(ago);
    }

    function test_withdraw_needs_no_price() public {
        (uint256 id, ) = _deposit(user, 10_000e18, 500e6);
        (uint256 id2, ) = _deposit(user, 10_000e18, 500e6);
        (uint256 id3, uint256 tid3) = _deposit(user, 10_000e18, 500e6);
        vm.warp(block.timestamp + 1 hours);
        _breakThePrice();

        // no deposit while there is no price...
        vm.prank(user);
        vm.expectRevert(CuratedPriceReference.NotPriced.selector);
        IVaultT(VAULT).deposit(V4_ID, 10_000e18, 500e6, 1000, 0, true, true, block.timestamp + 600, address(0));
        // ...but every exit works: with the reference cleared,
        uint256 p = IERC20(PONS).balanceOf(user);
        vm.prank(user);
        IVaultT(VAULT).withdraw(id, false);
        assertGt(IERC20(PONS).balanceOf(user), p);
        // with the pool removed and the vault paused as well,
        vm.startPrank(satellite);
        IVaultT(VAULT).removePool(V4_ID);
        IVaultT(VAULT).pause();
        vm.stopPrank();
        p = IERC20(PONS).balanceOf(user);
        vm.prank(user);
        IVaultT(VAULT).withdraw(id2, false);
        assertGt(IERC20(PONS).balanceOf(user), p);
        // and with the NFT handed back: it is the owner's, empty, and the PositionManager lets them burn it
        vm.prank(user);
        IVaultT(VAULT).withdraw(id3, true);
        assertEq(IPositionManagerV4Min(POSITION_MANAGER).ownerOf(tid3), user);
        assertEq(IPositionManagerV4Min(POSITION_MANAGER).getPositionLiquidity(tid3), 0);
        bytes[] memory params = new bytes[](1);
        params[0] = abi.encode(tid3, uint128(0), uint128(0), bytes(""));
        vm.prank(user);
        IPositionManagerV4Min(POSITION_MANAGER).modifyLiquidities(abi.encode(abi.encodePacked(uint8(0x03)), params), block.timestamp);
        _clean();
    }

    function test_deposit_at_the_bound_and_past_it() public {
        uint32[] memory ago = new uint32[](2);
        ago[0] = 300;
        int56[] memory c = ref.observePair(PONS, USDG, ago);
        int24 curated = int24((c[1] - c[0]) / 300);
        if ((c[1] - c[0]) < 0 && (c[1] - c[0]) % 300 != 0) curated--;
        int24 bound = facade.maxOffsetTicks();

        // someone pushes the V4 pool to the last tick inside the bound, in this same block
        deal(USDG, address(swapper), 5_000_000e6);
        swapper.swap(_key(), false, 5_000_000e6, LibSqrtPrice.sqrtPriceAtTick(curated + bound));
        (, int24 spot, , , , , ) = facade.slot0();
        assertEq(spot, curated + bound, "the pool sits exactly at the bound");
        (, uint256 tid) = _deposit(user, 10_000e18, 500e6);
        (, , , int24 lower, int24 upper, ) = adapter.getPosition(tid);
        assertTrue(lower <= spot && spot < upper, "the band is placed round the pool's own price");
        _clean();

        // one tick further and nothing is priced: no deposit
        swapper.swap(_key(), false, 5_000_000e6, LibSqrtPrice.sqrtPriceAtTick(curated + bound + 1));
        (, spot, , , , , ) = facade.slot0();
        assertEq(spot, curated + bound + 1);
        vm.prank(user);
        vm.expectRevert(V4PoolFacade.PriceOutOfBounds.selector);
        IVaultT(VAULT).deposit(V4_ID, 10_000e18, 500e6, 1000, 0, true, true, block.timestamp + 600, address(0));
        _clean();
    }

    /// forge-config: default.fuzz.runs = 16
    function testFuzz_adapter_is_empty_after_every_entry(uint256 a0, uint256 a1, uint24 width, bool oneSided) public {
        a0 = bound(a0, 1e18, 500_000e18);
        a1 = bound(a1, 1e6, 500_000e6);
        width = uint24(bound(width, 200, 5000));
        if (oneSided) a1 = 0;
        vm.prank(user);
        try IVaultT(VAULT).deposit(V4_ID, a0, a1, width, 0, true, true, block.timestamp + 600, address(0)) returns (uint256 id) {
            _clean();
            _churn(500e6);
            vm.prank(user);
            IVaultT(VAULT).harvest(id);
            _clean();
            vm.warp(block.timestamp + 1 hours);
            vm.prank(user);
            IVaultT(VAULT).withdraw(id, false);
        } catch {}
        _clean();
    }

    // ---------- the vault's other paths, on a V4 pool ----------

    address constant GAS_BANK = 0x3fc7de6ae883B43543A7d73896E7EA9bBb0A9341;   // the diamond's keeper

    function _curated() internal view returns (int24 t) {
        uint32[] memory ago = new uint32[](2);
        ago[0] = 300;
        int56[] memory c = ref.observePair(PONS, USDG, ago);
        t = int24((c[1] - c[0]) / 300);
        if ((c[1] - c[0]) < 0 && (c[1] - c[0]) % 300 != 0) t--;
    }

    function _spot() internal view returns (int24 t) { (, t, , , , , ) = facade.slot0(); }

    /// trade the V4 pool until its tick is `target`
    function _pushTo(int24 target) internal {
        bool down = target < _spot();
        if (down) { deal(PONS, address(swapper), 1e30); swapper.swap(_key(), true, 1e30, LibSqrtPrice.sqrtPriceAtTick(target)); }
        else { deal(USDG, address(swapper), 1e15); swapper.swap(_key(), false, 1e15, LibSqrtPrice.sqrtPriceAtTick(target)); }
    }

    /// a narrow band, then the pool pushed out of it but still inside the bound
    function _narrowBandLeftBehind(uint256 delay) internal returns (uint256 id, uint256 tid) {
        // the widest bound the facade allows: room to leave a band by more than one tick spacing,
        // or the rebalance would land on the range it left
        vm.prank(satellite);
        facade.setMaxOffsetTicks(250);
        tid = IPositionManagerV4Min(POSITION_MANAGER).nextTokenId();
        vm.prank(user);
        id = IVaultT(VAULT).deposit(V4_ID, 10_000e18, 500e6, 100, delay, true, true, block.timestamp + 600, address(0));
        (, , , int24 lower, int24 upper, ) = adapter.getPosition(tid);
        int24 c = _curated();
        int24 b = facade.maxOffsetTicks();
        int24 target = upper + 65 <= c + b ? upper + 65 : lower - 65;
        assertTrue(target <= c + b && target >= c - b, "the bound reaches a spacing past this band");
        _pushTo(target);
        int24 spot = _spot();
        assertTrue(spot >= upper || spot < lower, "the pool has left the band");
    }

    /// a rebalanced band lies wholly on one side of the pool's price and within one spacing of it
    function _assertOneSidedAtThePrice(int24 lower, int24 upper, int24 spot) internal pure {
        bool below = upper <= spot && spot - upper < 60;
        bool above = spot < lower && lower - spot <= 60;
        assertTrue(below || above, "the new band is one-sided and touches the pool's price");
    }

    function _rangeOf(uint256 id) internal view returns (uint256 tid, int24 lower, int24 upper) {
        tid = IPositionManagerV4Min(POSITION_MANAGER).nextTokenId() - 1;
        (, , , lower, upper, ) = adapter.getPosition(tid);
        id;
    }

    function test_keeper_tracks_and_rebalances_and_holds_past_the_bound() public {
        (uint256 id, uint256 oldTid) = _narrowBandLeftBehind(0);
        vm.startPrank(GAS_BANK);
        IVaultT(VAULT).executeKeeperAction(id, 1);
        IVaultT(VAULT).executeKeeperAction(id, 2);
        vm.stopPrank();
        _clean();
        (uint256 newTid, int24 lower, int24 upper) = _rangeOf(id);
        assertGt(newTid, oldTid, "a new V4 position replaced the old one");
        assertEq(IPositionManagerV4Min(POSITION_MANAGER).ownerOf(newTid), VAULT);
        int24 spot = _spot();
        emit log_named_int("spot", spot); emit log_named_int("new lower", lower); emit log_named_int("new upper", upper);
        _assertOneSidedAtThePrice(lower, upper, spot);

        // one tick past the bound every keeper action stops with the facade's own error, unwrapped
        int24 c = _curated();
        int24 b = facade.maxOffsetTicks();
        _pushTo(spot > c ? c + b + 1 : c - b - 1);
        vm.startPrank(GAS_BANK);
        for (uint8 action = 1; action <= 3; ++action) {
            vm.expectRevert(V4PoolFacade.PriceOutOfBounds.selector);
            IVaultT(VAULT).executeKeeperAction(id, action);
        }
        vm.stopPrank();
        // and with no reference, the reference's
        _pushTo(c);
        vm.prank(satellite);
        ref.setReference(PONS, bytes32(0));
        vm.prank(GAS_BANK);
        vm.expectRevert(CuratedPriceReference.NotPriced.selector);
        IVaultT(VAULT).executeKeeperAction(id, 1);
        vm.prank(satellite);
        IVaultT(VAULT).removePool(ID_PONS_USDG);
        _clean();
    }

    function test_a_removed_reference_pool_reaches_the_keeper_as_PoolNotCurated() public {
        (uint256 id, ) = _deposit(user, 10_000e18, 500e6);
        vm.prank(satellite);
        IVaultT(VAULT).removePool(ID_WETH_PONS);
        vm.prank(GAS_BANK);
        vm.expectRevert(CuratedPriceReference.PoolNotCurated.selector);
        IVaultT(VAULT).executeKeeperAction(id, 1);
        vm.warp(block.timestamp + 1 hours);
        vm.prank(user);
        IVaultT(VAULT).withdraw(id, false);     // the exit is untouched
        _clean();
    }

    function test_rebalance_now_and_apply_now() public {
        (uint256 id, uint256 oldTid) = _narrowBandLeftBehind(3600);
        vm.prank(user);
        IVaultT(VAULT).manualSnuggle(id);
        _clean();
        (uint256 tid2, int24 lo2, int24 up2) = _rangeOf(id);
        assertGt(tid2, oldTid);
        _assertOneSidedAtThePrice(lo2, up2, _spot());

        // "Save and apply now" with the price back inside the band: a re-mint centred on the pool's price
        vm.warp(block.timestamp + 1 hours);
        { (, int24 lo, ) = _rangeOf(id); _pushTo(lo + 30); }
        vm.prank(user);
        IVaultT(VAULT).remint(id);
        _clean();
        (uint256 tid3, int24 lower, int24 upper) = _rangeOf(id);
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
            poolId: V4_ID, strategy: 1, amount0Desired: 20_000e18, amount1Desired: 1_000e6, widthSpacings: 2, shells: 3,
            side: 0, rebalanceDelay: 0, autoSnuggle: true, autoCompound: true, closeOnFill: false, expiry: 0,
            deadline: block.timestamp + 600, ref: address(0) }));
        assertEq(IPositionManagerV4Min(POSITION_MANAGER).nextTokenId() - first, 3, "three V4 positions, one per shell");
        _clean();
        vm.warp(block.timestamp + 1 hours);
        _churn(2_000e6);
        emit log_named_uint("positions minted before the re-cut", IPositionManagerV4Min(POSITION_MANAGER).nextTokenId() - first);
        vm.prank(user);
        IVaultT(VAULT).remint(id);          // the re-cut: every shell out and in again
        emit log_named_uint("positions minted after the re-cut", IPositionManagerV4Min(POSITION_MANAGER).nextTokenId() - first);
        // three shells again, and up to two tails for what the shells could not take
        uint256 minted = IPositionManagerV4Min(POSITION_MANAGER).nextTokenId() - first;
        assertTrue(minted >= 6 && minted <= 8, "the re-cut minted the shells anew");
        _clean();
        vm.prank(user);
        IVaultT(VAULT).withdraw(id, false);
        _clean();
    }

    function test_a_limit_order_closes_when_the_pool_crosses_it() public {
        // room for the pool to cross a 60-tick order without leaving the bound
        vm.prank(satellite);
        facade.setMaxOffsetTicks(250);
        uint256 tid = IPositionManagerV4Min(POSITION_MANAGER).nextTokenId();
        vm.prank(user);
        uint256 id = IVaultT(VAULT).depositShape(ShapeParamsT({
            poolId: V4_ID, strategy: 3, amount0Desired: 10_000e18, amount1Desired: 0, widthSpacings: 1, shells: 0,
            side: 1, rebalanceDelay: 0, autoSnuggle: false, autoCompound: false, closeOnFill: true, expiry: 0,
            deadline: block.timestamp + 600, ref: address(0) }));
        (, , , int24 lower, int24 upper, uint128 liq) = adapter.getPosition(tid);
        assertGt(liq, 0);
        assertGt(lower, _spot(), "a sell order sits above the price");
        _clean();

        // not crossed yet: the keeper's close is refused
        vm.prank(GAS_BANK);
        vm.expectRevert(bytes4(keccak256("NotFilled()")));
        IVaultT(VAULT).executeKeeperAction(id, 4);

        _pushTo(upper + 1);
        uint256 u = IERC20(USDG).balanceOf(user);
        vm.prank(GAS_BANK);
        IVaultT(VAULT).executeKeeperAction(id, 4);
        assertGt(IERC20(USDG).balanceOf(user), u, "the order's proceeds reached the owner");
        (, , , , , uint128 after_) = _positionOrZero(tid);
        assertEq(after_, 0);
        _clean();
    }

    function _positionOrZero(uint256 tid) internal view returns (address, address, uint24, int24, int24, uint128 liq) {
        liq = IPositionManagerV4Min(POSITION_MANAGER).getPositionLiquidity(tid);
        return (address(0), address(0), 0, 0, 0, liq);
    }

    /// the diamond with the FundsFacet of the planned upgrade: its code put where the live facet sits
    function _upgradeFundsFacet() internal {
        address live = ILoupeT(VAULT).facetAddress(IVaultT.increaseLiquidity.selector);
        assertTrue(live != address(0));
        vm.etch(live, address(new FundsFacet()).code);
    }

    function test_add_funds_through_the_adapter_after_the_upgrade() public {
        (uint256 id, uint256 tid) = _deposit(user, 10_000e18, 500e6);
        _churn(2_000e6);                                   // fees are waiting in the pool
        _upgradeFundsFacet();
        assertTrue(adapter.handlesIncrease());
        (, , , , , uint128 liq) = adapter.getPosition(tid);
        uint256 p = IERC20(PONS).balanceOf(user);
        uint256 u = IERC20(USDG).balanceOf(user);
        vm.prank(user);
        IVaultT(VAULT).increaseLiquidity(id, 5_000e18, 250e6, block.timestamp + 600);
        (, , , , , uint128 liq2) = adapter.getPosition(tid);
        assertGt(liq2, liq, "the same V4 position grew");
        uint256 spentP = p - IERC20(PONS).balanceOf(user);
        uint256 spentU = u - IERC20(USDG).balanceOf(user);
        assertTrue(spentP > 0 && spentU > 0 && spentP <= 5_000e18 && spentU <= 250e6, "the owner paid, and no more than offered");
        // roughly half the first deposit's liquidity for half its USDG (less the entry fee on both)
        assertApproxEqRel(uint256(liq2 - liq), uint256(liq) / 2, 0.05e18);
        // the fees that were in the pool were not netted against the payment: they are held for the
        // position, and they are all the adapter holds
        uint256 h0 = adapter.held0(tid);
        uint256 h1 = adapter.held1(tid);
        assertGt(h0 + h1, 0, "the pool's fees were taken into the position's record");
        assertEq(IERC20(PONS).balanceOf(address(adapter)), h0);
        assertEq(IERC20(USDG).balanceOf(address(adapter)), h1);
        // the next harvest delivers them
        vm.prank(user);
        IVaultT(VAULT).harvest(id);
        _clean();
        assertEq(adapter.held0(tid), 0); assertEq(adapter.held1(tid), 0);
        vm.warp(block.timestamp + 1 hours);
        vm.prank(user);
        IVaultT(VAULT).withdraw(id, false);
        _clean();
    }

    function test_add_funds_on_an_up_pool_is_unchanged_by_the_upgrade() public {
        // a curated up. pool: its adapter has no handlesIncrease, so the vault calls the position manager as before
        vm.prank(user);
        uint256 id = IVaultT(VAULT).deposit(ID_PONS_USDG, 10_000e18, 500e6, 1000, 0, true, true, block.timestamp + 600, address(0), false);
        _upgradeFundsFacet();
        uint256 p = IERC20(PONS).balanceOf(user);
        vm.prank(user);
        IVaultT(VAULT).increaseLiquidity(id, 5_000e18, 250e6, block.timestamp + 600);
        assertLt(IERC20(PONS).balanceOf(user), p);
    }

    function test_increase_is_the_vaults_alone_and_only_on_a_registered_pool() public {
        vm.expectRevert(UniswapV4PositionAdapter.NotAuthorized.selector);
        adapter.increaseLiquidity(1, 1, 1, block.timestamp);
        vm.prank(VAULT);
        vm.expectRevert(UniswapV4PositionAdapter.PoolNotRegistered.selector);
        adapter.increaseLiquidity(1, 1, 1, block.timestamp);     // the live PositionManager's token 1: not our pool
    }

    function test_before_the_upgrade_add_funds_is_refused_whole_on_a_V4_position() public {
        (uint256 id, uint256 tid) = _deposit(user, 10_000e18, 500e6);
        uint256 p = IERC20(PONS).balanceOf(user);
        uint256 u = IERC20(USDG).balanceOf(user);
        (, , , , , uint128 liq) = adapter.getPosition(tid);
        vm.prank(user);
        vm.expectRevert();
        IVaultT(VAULT).increaseLiquidity(id, 1_000e18, 50e6, block.timestamp + 600);
        assertEq(IERC20(PONS).balanceOf(user), p, "nothing was taken");
        assertEq(IERC20(USDG).balanceOf(user), u);
        (, , , , , uint128 liq2) = adapter.getPosition(tid);
        assertEq(liq2, liq);
        _clean();
    }
}
