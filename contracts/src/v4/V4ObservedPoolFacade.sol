// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "../interfaces/IUniswapV4.sol";
import {IVaultAdminView} from "./V4PoolFacade.sol";

/// what the facade and the adapter ask of V4PoolObserver
interface IPoolObserverMin {
    function median(bytes32 poolId) external view returns (int24);
    function vault() external view returns (address);
}

/// @title V4ObservedPoolFacade
/// @notice One Uniswap V4 pool that IBEX cannot price from its curated pools, read through a
///         Uniswap V3 pool's own functions. The facade of the third V4 adapter
///         (UniswapV4ObservedAdapter; docs/design_v4_price_observer.md, section 5): the second
///         adapter's facade (V4HookPoolFacade) with ONE change. In `observe`, the pool's price is
///         compared with the MEDIAN of its own recent price as V4PoolObserver keeps it, instead of
///         the pair's average in IBEX's curated pools: one of this pool's tokens has no curated pool.
///
/// What `observe` reports as the average is still THIS pool's own price, held within
/// `maxOffsetTicks` of that median; past it, or while the observer has no price, it reverts
/// (PriceOutOfBounds, or the observer's NoPrice), so every vault path that prices anything stops
/// whole. A withdrawal reads no average and is not affected. The median is only the gate (Auditor,
/// question 5 at 84a39e6).
///
/// The bound is given at registration (OBSERVED_BOUND in the adapter) and can be changed
/// afterwards only by the vault's admin satellite (a queued call there), never past
/// MAX_OFFSET_CEILING. It is not sized from the curated pools' fees: the median is this pool's own
/// price, and the unpriced token has no curated pool (design section 5, Auditor LOW 1).
///
/// `priceReference` names IBEX's curated price reference, which the adapter values the priced
/// token through for the caps; it never prices this pool. Answering it also makes the reference
/// refuse this facade as a reference pool (CuratedPriceReference.setReference) and lets the keeper
/// see a V4 pool.
///
/// Native ETH shows as WETH (token0), `fee` of a pool whose hook sets the fee is the fee stored at
/// registration (shown only), and the pool may have a hook: as on the second adapter's facade.
/// Read-only; holds nothing.
contract V4ObservedPoolFacade {
    // v4-core StateLibrary: `mapping(PoolId => Pool.State) _pools` sits at slot 6 of the PoolManager
    uint256 internal constant POOLS_SLOT = 6;
    uint256 internal constant FEE_GROWTH_GLOBAL0_OFFSET = 1;
    uint256 internal constant FEE_GROWTH_GLOBAL1_OFFSET = 2;
    uint256 internal constant LIQUIDITY_OFFSET = 3;
    uint256 internal constant TICKS_OFFSET = 4;
    uint256 internal constant TICK_BITMAP_OFFSET = 5;

    IPoolManagerMin public immutable poolManager;
    /// the price history this pool is held to
    IPoolObserverMin public immutable observer;
    /// IBEX's curated price reference: the priced token's dollar level for the caps, nothing else
    address public immutable priceReference;
    bytes32 public immutable poolId;
    /// what the vault holds for the key's currency0: WETH when that is native ETH
    address public immutable token0;
    address public immutable token1;
    /// the key's own currency0; address(0) for native ETH
    address public immutable currency0;
    /// the pool's fee; on a dynamic-fee pool the fee stored at registration, shown only
    uint24 public immutable fee;
    /// true when the key carries the dynamic-fee flag: `fee` is then a reading from registration day
    bool public immutable dynamicFee;
    int24 public immutable tickSpacing;
    address public immutable hooks;
    /// the vault whose admin satellite may change the bound
    address public immutable vault;
    /// no bound may be wider than this, whoever sets it (about 2.5%)
    int24 public constant MAX_OFFSET_CEILING = 250;
    /// how far from the observer's median this pool's price is still taken at its word
    int24 public maxOffsetTicks;
    /// the slot of this pool's Pool.State in the PoolManager
    bytes32 internal immutable stateSlot;

    error InvalidAddress();
    error InvalidOffset();
    error NotAdmin();
    /// the pool's price is further than maxOffsetTicks from the observer's median
    error PriceOutOfBounds();
    error PoolNotInitialized();
    /// observe() was asked for no window (every secondsAgo 0, or none): nothing to check, nothing answered
    error ZeroWindow();

    event MaxOffsetTicksSet(int24 maxOffsetTicks);

    constructor(IPoolManagerMin _poolManager, IPoolObserverMin _observer, address _priceReference, PoolKey memory key,
        address _token0, uint24 _fee, bool _dynamicFee, int24 _maxOffsetTicks) {
        if (address(_poolManager) == address(0) || address(_observer) == address(0) || _priceReference == address(0)
            || _token0 == address(0)) revert InvalidAddress();
        if (_maxOffsetTicks < 0 || _maxOffsetTicks > MAX_OFFSET_CEILING) revert InvalidOffset();
        maxOffsetTicks = _maxOffsetTicks;
        vault = _observer.vault();
        if (vault == address(0)) revert InvalidAddress();
        poolManager = _poolManager;
        observer = _observer;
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
    /// queued for an hour. 0 means the pool is taken at its word only at exactly the median.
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
    /// is within `maxOffsetTicks` of the observer's median; otherwise it reverts PriceOutOfBounds.
    /// It also reverts (NoPrice) while the observer has no price, and (ZeroWindow) when asked for
    /// no window at all: it never answers without that check (V4 stack audit, 2026-12-06; the
    /// vault never asks for none, getTWAPTick refuses an interval of 0). The median does not
    /// depend on the window asked for: it is the observer's own (V4PoolObserver.WINDOW). The
    /// second array (seconds per liquidity) is not kept: all zeros.
    function observe(uint32[] calldata secondsAgos)
        external view returns (int56[] memory tickCumulatives, uint160[] memory secondsPerLiquidityCumulativeX128s)
    {
        uint256 n = secondsAgos.length;
        tickCumulatives = new int56[](n);
        secondsPerLiquidityCumulativeX128s = new uint160[](n);
        uint32 window;
        for (uint256 i; i < n; ++i) if (secondsAgos[i] > window) window = secondsAgos[i];
        if (window == 0) revert ZeroWindow();

        int56 med = observer.median(poolId);
        (, int24 spot) = _slot0();
        int56 t = spot;
        if (t > med + maxOffsetTicks || t < med - maxOffsetTicks) revert PriceOutOfBounds();
        // cumulative ticks that give exactly `t` between any two of the points asked for
        for (uint256 i; i < n; ++i) tickCumulatives[i] = -t * int56(uint56(secondsAgos[i]));
    }

    /// Nothing to grow: the history is not kept here. The vault's public listing calls this on
    /// every pool it lists.
    function increaseObservationCardinalityNext(uint16) external pure {}
}
