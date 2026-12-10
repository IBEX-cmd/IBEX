// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "../interfaces/IUniswapV4.sol";
import {IPairObserver, IVaultAdminView} from "./V4PoolFacade.sol";

/// @title V4HookPoolFacade
/// @notice One Uniswap V4 pool, read through a Uniswap V3 pool's own functions. The facade of the
///         second adapter (UniswapV4HookAdapter; design_v4_second_adapter.md): V4PoolFacade with
///         three differences, all fixed at deployment.
///         - A pool of native ETH shows WETH as its token0: the vault holds WETH, and the price
///           reference is asked for the pair with WETH. `currency0` is the key's own (address 0).
///         - `fee` of a pool whose hook sets the fee is the fee the pool stored when it was
///           registered, capped at 1%, never the key's flag. It is shown only: `dynamicFee` says
///           so, and neither the adapter's bound nor the keeper counts that fee for anything.
///         - The pool may have a hook (`hooks`); which hooks are accepted is the adapter's rule.
///
/// A V4 pool is not a contract: it is an entry in the PoolManager, named by the hash of its key.
/// The vault, the keeper and the site all read a pool at an address through a handful of V3
/// functions. This contract is that address for one V4 pool (design_v4.md, section 4.1). It is
/// read-only and holds nothing.
///
/// Pool state comes from the PoolManager's storage (`extsload`), laid out as in v4-core's
/// StateLibrary. The price history does not: V4 keeps none.
///
/// What `observe` reports as the average is THIS pool's own price, held within `maxOffsetTicks` of
/// the pair's five-minute average in IBEX's curated pools (`priceReference`). The vault places bands
/// by the average and checks the spot against it, so both must describe one pool: an average taken
/// from another venue would sit a fee's width from this pool's price for long stretches, and the
/// vault would then mint out of range, refuse re-cuts and leave filled orders open (Checker on the
/// design, 2026-12-01). Inside the bound the two agree. Past it `observe` reverts
/// `PriceOutOfBounds`, so every vault path that prices anything stops whole and none acts on a
/// half-believed price: a clamped average left the keeper's rebalance placing a range the spot
/// was already inside (Checker on e6eee7b). A withdrawal reads no average and is not affected.
///
/// The bound is given at deployment and can be changed afterwards only by the vault's admin
/// satellite (a queued call there), never past `MAX_OFFSET_CEILING`: fees on the reference pools
/// change, and a bound nobody can move would mean re-registering the pool and migrating every
/// position (Auditor's design review, 2026-12-01).
contract V4HookPoolFacade {
    // v4-core StateLibrary: `mapping(PoolId => Pool.State) _pools` sits at slot 6 of the PoolManager
    uint256 internal constant POOLS_SLOT = 6;
    uint256 internal constant FEE_GROWTH_GLOBAL0_OFFSET = 1;
    uint256 internal constant FEE_GROWTH_GLOBAL1_OFFSET = 2;
    uint256 internal constant LIQUIDITY_OFFSET = 3;
    uint256 internal constant TICKS_OFFSET = 4;
    uint256 internal constant TICK_BITMAP_OFFSET = 5;

    IPoolManagerMin public immutable poolManager;
    IPairObserver public immutable priceReference;
    bytes32 public immutable poolId;
    /// what the vault holds for the key's currency0: WETH when that is native ETH
    address public immutable token0;
    address public immutable token1;
    /// the key's own currency0; address(0) for native ETH
    address public immutable currency0;
    /// the pool's fee; on a dynamic-fee pool the fee stored at registration, shown only (see the title)
    uint24 public immutable fee;
    /// true when the key carries the dynamic-fee flag: `fee` is then a reading from registration day
    bool public immutable dynamicFee;
    int24 public immutable tickSpacing;
    address public immutable hooks;
    /// the vault whose admin satellite may change the bound
    address public immutable vault;
    /// no bound may be wider than this, whoever sets it (about 2.5%)
    int24 public constant MAX_OFFSET_CEILING = 250;
    /// how far from the curated average this pool's price is still taken at its word
    int24 public maxOffsetTicks;
    /// the slot of this pool's Pool.State in the PoolManager
    bytes32 internal immutable stateSlot;

    error InvalidAddress();
    error InvalidOffset();
    error NotAdmin();
    /// the pool's price is further than maxOffsetTicks from the pair's average in the curated pools
    error PriceOutOfBounds();
    error PoolNotInitialized();

    event MaxOffsetTicksSet(int24 maxOffsetTicks);

    constructor(IPoolManagerMin _poolManager, IPairObserver _priceReference, PoolKey memory key, address _token0,
        uint24 _fee, bool _dynamicFee, int24 _maxOffsetTicks) {
        if (address(_poolManager) == address(0) || address(_priceReference) == address(0) || _token0 == address(0)) revert InvalidAddress();
        if (_maxOffsetTicks < 0 || _maxOffsetTicks > MAX_OFFSET_CEILING) revert InvalidOffset();
        maxOffsetTicks = _maxOffsetTicks;
        vault = _priceReference.vault();
        if (vault == address(0)) revert InvalidAddress();
        poolManager = _poolManager;
        priceReference = _priceReference;
        token0 = _token0;
        token1 = key.currency1;
        currency0 = key.currency0;
        fee = _fee;
        dynamicFee = _dynamicFee;
        tickSpacing = key.tickSpacing;
        hooks = key.hooks;
        bytes32 id = keccak256(abi.encode(key));
        poolId = id;
        stateSlot = keccak256(abi.encodePacked(id, POOLS_SLOT));
    }

    /// Change the bound. Only the vault's admin satellite, where every call on this contract is
    /// queued for an hour. 0 means the pool is taken at its word only at exactly the curated average.
    function setMaxOffsetTicks(int24 newMaxOffsetTicks) external {
        if (msg.sender != IVaultAdminView(vault).adminSatellite()) revert NotAdmin();
        if (newMaxOffsetTicks < 0 || newMaxOffsetTicks > MAX_OFFSET_CEILING) revert InvalidOffset();
        maxOffsetTicks = newMaxOffsetTicks;
        emit MaxOffsetTicksSet(newMaxOffsetTicks);
    }

    /// A V3 pool's slot0. Only the price and the tick are real; the oracle fields say "one
    /// observation", the protocol fee is not reported, and the pool is never locked for a reader.
    function slot0() external view returns (
        uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality,
        uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)
    {
        (sqrtPriceX96, tick) = _slot0();
        return (sqrtPriceX96, tick, 0, 1, 1, 0, true);
    }

    function _slot0() internal view returns (uint160 sqrtPriceX96, int24 tick) {
        bytes32 data = poolManager.extsload(stateSlot);
        sqrtPriceX96 = uint160(uint256(data));
        if (sqrtPriceX96 == 0) revert PoolNotInitialized();
        tick = int24(int256(uint256(data) >> 160));     // the next 24 bits, sign-extended by the cast
    }

    function liquidity() external view returns (uint128) {
        return uint128(uint256(poolManager.extsload(bytes32(uint256(stateSlot) + LIQUIDITY_OFFSET))));
    }

    function feeGrowthGlobal0X128() external view returns (uint256) {
        return uint256(poolManager.extsload(bytes32(uint256(stateSlot) + FEE_GROWTH_GLOBAL0_OFFSET)));
    }

    function feeGrowthGlobal1X128() external view returns (uint256) {
        return uint256(poolManager.extsload(bytes32(uint256(stateSlot) + FEE_GROWTH_GLOBAL1_OFFSET)));
    }

    function tickBitmap(int16 wordPosition) external view returns (uint256) {
        bytes32 mapSlot = bytes32(uint256(stateSlot) + TICK_BITMAP_OFFSET);
        return uint256(poolManager.extsload(keccak256(abi.encodePacked(int256(wordPosition), mapSlot))));
    }

    /// A V3 pool's ticks(). V4 keeps no oracle data per tick: those three fields are 0.
    function ticks(int24 tick) external view returns (
        uint128 liquidityGross, int128 liquidityNet, uint256 feeGrowthOutside0X128, uint256 feeGrowthOutside1X128,
        int56 tickCumulativeOutside, uint160 secondsPerLiquidityOutsideX128, uint32 secondsOutside, bool initialized)
    {
        bytes32 mapSlot = bytes32(uint256(stateSlot) + TICKS_OFFSET);
        uint256 slot = uint256(keccak256(abi.encodePacked(int256(tick), mapSlot)));
        uint256 first = uint256(poolManager.extsload(bytes32(slot)));
        liquidityGross = uint128(first);
        liquidityNet = int128(int256(first) >> 128);
        feeGrowthOutside0X128 = uint256(poolManager.extsload(bytes32(slot + 1)));
        feeGrowthOutside1X128 = uint256(poolManager.extsload(bytes32(slot + 2)));
        return (liquidityGross, liquidityNet, feeGrowthOutside0X128, feeGrowthOutside1X128, 0, 0, 0, liquidityGross != 0);
    }

    /// A V3 pool's observe(). The average it implies is this pool's own tick, provided that tick
    /// is within `maxOffsetTicks` of the pair's average in IBEX's curated pools over the longest
    /// window asked for; otherwise it reverts PriceOutOfBounds. It also reverts while either token
    /// has no live reference. The second array (seconds per liquidity) is not kept: all zeros.
    function observe(uint32[] calldata secondsAgos)
        external view returns (int56[] memory tickCumulatives, uint160[] memory secondsPerLiquidityCumulativeX128s)
    {
        uint256 n = secondsAgos.length;
        tickCumulatives = new int56[](n);
        secondsPerLiquidityCumulativeX128s = new uint160[](n);
        uint32 window;
        for (uint256 i; i < n; ++i) if (secondsAgos[i] > window) window = secondsAgos[i];
        if (window == 0) return (tickCumulatives, secondsPerLiquidityCumulativeX128s);

        uint32[] memory ago = new uint32[](2);
        ago[0] = window;
        int56[] memory c = priceReference.observePair(token0, token1, ago);
        int56 delta = c[1] - c[0];
        int56 curated = delta / int56(uint56(window));
        if (delta < 0 && delta % int56(uint56(window)) != 0) curated--;     // round down, as a V3 average does

        (, int24 spot) = _slot0();
        int56 t = spot;
        if (t > curated + maxOffsetTicks || t < curated - maxOffsetTicks) revert PriceOutOfBounds();
        // cumulative ticks that give exactly `t` between any two of the points asked for
        for (uint256 i; i < n; ++i) tickCumulatives[i] = -t * int56(uint56(secondsAgos[i]));
    }

    /// Nothing to grow: the history is not kept here. The vault's public listing calls this on
    /// every pool it lists.
    function increaseObservationCardinalityNext(uint16) external pure {}
}
