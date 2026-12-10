// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "../interfaces/IPositionAdapter.sol";
import "../interfaces/IUniswapV4.sol";
import "../v2/libraries/LibSqrtPrice.sol";
import "../v2/libraries/LibMulDiv.sol";
import "./V4ObservedFacadeFactory.sol";
import "./V4ObservedCaps.sol";
import {IPriceReferenceMin, IV3PoolShape} from "./UniswapV4PositionAdapter.sol";
import {IWETHMin, IPositionManagerWeth} from "./UniswapV4HookAdapter.sol";

/// @title UniswapV4ObservedAdapter
/// @notice IPositionAdapter for the Uniswap V4 pools where IBEX prices exactly ONE of the two
///         tokens (docs/design_v4_price_observer.md, section 5). The second adapter's code
///         (UniswapV4HookAdapter: hooks by the four-permission rule, native ETH held as WETH, a fee
///         the hook sets, every add bound to the price read before it and re-read after it), with
///         these changes:
///
/// PRICE. A pool's facade (V4ObservedPoolFacade) holds the pool's price within OBSERVED_BOUND of
/// the median of its own recent price as V4PoolObserver keeps it, instead of the curated average:
/// the unpriced token has none. The re-read after every add is against that median. This adapter
/// never pokes the observer (Auditor MEDIUM 1 at 84a39e6).
///
/// SCOPE. `register` takes a pool only when the price reference prices exactly one of its tokens:
/// a pool where both are priced belongs on the first two adapters, and one where neither is has
/// nothing to measure a cap in (owner decision 3).
///
/// CAPS. Each add of new money has a floor, and a position's whole value, a pool's and the total
/// that went in over all these pools are limited (design section 5). The records and the checks
/// live in V4ObservedCaps (`caps`), which this contract creates and is the only writer of: every
/// add is booked there and checked when it brings new money, every decrease and every collect is
/// noted there, with what it took out of the pool and what it paid. See that contract.
///
/// ETH. Native ETH is taken only from WETH, the PoolManager and the PositionManager, and only the
/// ETH that one of this contract's own calls brings in is wrapped and counted (Checker MEDIUM 2 at
/// 94d9507): ETH forced in some other way stays here as ETH, owned by nobody, counted nowhere.
///
/// `requestPrice` lets anyone ask, at most once a day per pool, for a cold pool to be read again.
///
/// The four calls a withdrawal makes (`getPosition`, `decreaseLiquidity`, `collect`, `burn`) never
/// call the facade, the observer, the price reference or the hook: no missing price can hold an
/// exit. They do call WETH (`deposit`) on a pool of native ETH, and the caps contract's `unbook`
/// and `paid`, which read no price and cannot revert.
contract UniswapV4ObservedAdapter is IPositionAdapter {
    using SafeERC20 for IERC20;

    // v4-periphery Actions
    uint8 internal constant INCREASE_LIQUIDITY = 0x00;
    uint8 internal constant DECREASE_LIQUIDITY = 0x01;
    uint8 internal constant MINT_POSITION = 0x02;
    uint8 internal constant BURN_POSITION = 0x03;
    uint8 internal constant SETTLE_PAIR = 0x0d;
    uint8 internal constant TAKE_PAIR = 0x11;
    uint8 internal constant SWEEP = 0x14;

    // v4-core: the fee value that marks a pool whose hook sets the fee
    uint24 internal constant DYNAMIC_FEE_FLAG = 0x800000;
    // v4-core StateLibrary: `mapping(PoolId => Pool.State) _pools` sits at slot 6 of the PoolManager
    uint256 internal constant POOLS_SLOT = 6;

    /// a hook with any of these permissions is refused: beforeRemoveLiquidity (bit 9),
    /// afterRemoveLiquidity (8), afterAddLiquidityReturnDelta (1), afterRemoveLiquidityReturnDelta (0)
    uint160 public constant REFUSED_HOOK_BITS = 0x303;                 // owner 2026-12-07
    /// the window of the bounded average the price is read through after every add
    uint32 public constant PRICE_WINDOW = 5 minutes;
    /// no V4 pool with a FIXED swap fee above 1% is registered. A fee the hook sets is not limited:
    /// this only caps the fee the facade shows (`fee`, read at registration, shown only). No fee,
    /// fixed or set by the hook, counts in the bound: every facade starts at OBSERVED_BOUND.
    uint24 public constant MAX_POOL_FEE = 10_000;
    /// every facade's bound at registration, in ticks of the observer's median
    int24 public constant OBSERVED_BOUND = 100;                       // owner 2026-12-07
    /// a pool's `requestPrice` is taken at most once in this long
    uint256 public constant REQUEST_INTERVAL = 1 days;

    IPositionManagerV4Min public immutable v4PositionManager;
    IPoolManagerMin public immutable poolManager;
    IPermit2Min public immutable permit2;
    IPriceReferenceMin public immutable priceReference;
    address public immutable vault;
    /// the token the vault holds for native ETH
    address public immutable weth;
    /// the price history every facade here is held to
    IPoolObserverMin public immutable observer;
    /// deploys a pool's facade
    V4ObservedFacadeFactory public immutable facadeFactory;
    /// the size limits, created here
    V4ObservedCaps public immutable caps;

    /// index (the vault's `fee` slot) -> the registered pool; index 0 is never used
    mapping(uint24 => PoolKey) public keys;
    mapping(uint24 => address) public facades;
    /// index -> the vault's token0 for that pool: the key's currency0, or WETH for native ETH
    mapping(uint24 => address) public token0Of;
    /// V4 pool id -> index
    mapping(bytes32 => uint24) public indexOf;
    uint24 public poolCount;
    /// V4 pool id -> the time of the last requestPrice
    mapping(bytes32 => uint256) public lastPriceRequest;

    /// tokens taken out of the pool for a position and not yet sent to the vault
    mapping(uint256 => uint256) public held0;
    mapping(uint256 => uint256) public held1;

    event PoolRegistered(uint24 indexed index, bytes32 indexed poolId, address facade, bool pricedIs0);
    event PriceRequested(bytes32 indexed poolId, address indexed by);

    error NotAuthorized();
    error InvalidAddress();
    error InvalidTWAPInterval();
    error TWAPOutOfRange();
    error ZeroAmounts();
    error ZeroLiquidity();
    error PoolNotRegistered();
    error PoolAlreadyRegistered();
    error PoolNotInitialized();
    error HookNotSupported();       // the hook has one of the four refused permissions
    error NativeBelowWeth();        // native ETH against a token that sorts below WETH
    error FeeNotSupported();        // a fixed fee above MAX_POOL_FEE
    error KeyNotSorted();
    error BothTokensPriced();       // the first two adapters' pool
    error NoTokenPriced();          // nothing to measure a cap in
    error OnlyToVault();
    error MinimumNotMet();
    error AmountTooLarge();
    error PositionNotEmpty();
    error MintWentElsewhere();
    error TookMoreThanOffered();   // the funding moved more of a token out of here than was pulled for it
    error NeedExceedsOffer();      // the liquidity worked out needs more than arrived (rounding; never seen)
    error LiquidityMismatch();     // the position did not gain exactly the liquidity asked for
    error TooSoon();               // requestPrice within REQUEST_INTERVAL of the last one

    modifier onlyVault() {
        if (msg.sender != vault) revert NotAuthorized();
        _;
    }

    constructor(address _positionManager, address _priceReference, address _vault, address _weth, address _observer,
        address _facadeFactory)
    {
        if (_positionManager == address(0) || _priceReference == address(0) || _vault == address(0) || _weth == address(0)
            || _observer == address(0) || _facadeFactory.code.length == 0) revert InvalidAddress();
        facadeFactory = V4ObservedFacadeFactory(_facadeFactory);
        v4PositionManager = IPositionManagerV4Min(_positionManager);
        poolManager = IPoolManagerMin(IPositionManagerV4Min(_positionManager).poolManager());
        permit2 = IPermit2Min(IPositionManagerV4Min(_positionManager).permit2());
        priceReference = IPriceReferenceMin(_priceReference);
        observer = IPoolObserverMin(_observer);
        vault = _vault;
        weth = _weth;
        // the wrapper the PositionManager itself knows: the two must be one token
        if (IPositionManagerWeth(_positionManager).WETH9() != _weth) revert InvalidAddress();
        if (address(poolManager) == address(0) || address(permit2) == address(0)) revert InvalidAddress();
        // the reference and the observer must answer to the same vault's satellite as this adapter's pools
        if (IPriceReferenceMin(_priceReference).vault() != _vault || IPoolObserverMin(_observer).vault() != _vault) {
            revert InvalidAddress();
        }
        caps = new V4ObservedCaps(_observer, _priceReference);
    }

    /// ETH arrives from WETH (an unwrap), the PoolManager (a take) and the PositionManager (a
    /// sweep), and from nobody else. ETH that reaches this contract anyway (forced in, or a take or
    /// sweep somebody else sends here) is never wrapped and never counted: see _wrapSince. No call
    /// requires this contract's ETH balance to be nothing.
    receive() external payable {
        if (msg.sender != weth && msg.sender != address(poolManager) && msg.sender != address(v4PositionManager)) {
            revert NotAuthorized();
        }
    }

    // ---------- the registry ----------

    /// Make a V4 pool usable by the vault. Open to anyone, and it takes nothing but the key. The
    /// price reference must price exactly one of the pool's two tokens, as it stands in this block.
    /// The facade's bound is OBSERVED_BOUND (the satellite can change it). Registering lists
    /// nothing: a pool reaches the vault only through the vault's own listing.
    function register(PoolKey calldata key) external returns (uint24 index, address facade) {
        if (uint160(key.hooks) & REFUSED_HOOK_BITS != 0) revert HookNotSupported();
        bool native = key.currency0 == address(0);
        bool dynamicFee = key.fee == DYNAMIC_FEE_FLAG;
        if (key.currency0 >= key.currency1) revert KeyNotSorted();
        // the vault sorts its two tokens by address; ETH sorts first in the key, so WETH must too
        if (native && weth >= key.currency1) revert NativeBelowWeth();
        if (!dynamicFee && key.fee > MAX_POOL_FEE) revert FeeNotSupported();
        address token0 = native ? weth : key.currency0;
        bool p0 = priceReference.priced(token0);
        bool p1 = priceReference.priced(key.currency1);
        if (p0 && p1) revert BothTokensPriced();
        if (!p0 && !p1) revert NoTokenPriced();
        bytes32 id = keccak256(abi.encode(key));
        if (indexOf[id] != 0) revert PoolAlreadyRegistered();
        uint256 slot0 = uint256(poolManager.extsload(keccak256(abi.encodePacked(id, POOLS_SLOT))));
        if (uint160(slot0) == 0) revert PoolNotInitialized();

        uint24 fee = key.fee;
        if (dynamicFee) {
            // Slot0: sqrtPriceX96 (160 bits), tick (24), protocolFee (24), lpFee (24)
            fee = uint24(slot0 >> 208);
            if (fee > MAX_POOL_FEE) fee = MAX_POOL_FEE;
        }
        facade = facadeFactory.create(poolManager, observer, address(priceReference), key, token0, fee, dynamicFee,
            OBSERVED_BOUND);

        index = ++poolCount;
        keys[index] = key;
        facades[index] = facade;
        token0Of[index] = token0;
        indexOf[id] = index;
        caps.addPool(index, id, facade, p0 ? token0 : key.currency1, p0);
        emit PoolRegistered(index, id, facade, p0);
    }

    /// How a pool that has gone cold asks the keeper to read it again (design section 6). Open to
    /// anyone, at most once per pool per REQUEST_INTERVAL; it only emits an event.
    function requestPrice(bytes32 poolId) external {
        if (indexOf[poolId] == 0) revert PoolNotRegistered();
        if (block.timestamp < lastPriceRequest[poolId] + REQUEST_INTERVAL) revert TooSoon();
        lastPriceRequest[poolId] = block.timestamp;
        emit PriceRequested(poolId, msg.sender);
    }

    /// @inheritdoc IPositionAdapter
    /// @dev `fee` is the registry index. A facade is returned only for exactly the tokens its key
    ///      holds: the public listing derives a pool from (tokens, fee) and must not be handed
    ///      another pair's pool.
    function getPool(address token0, address token1, uint24 fee) external view override returns (address pool) {
        if (token0Of[fee] != token0 || keys[fee].currency1 != token1) return address(0);
        return facades[fee];
    }

    // ---------- reading a pool (through its facade) ----------

    /// @inheritdoc IPositionAdapter
    function positionManager() external view override returns (address) {
        return address(v4PositionManager);
    }

    /// @inheritdoc IPositionAdapter
    function getTickSpacing(address pool) external view override returns (int24) {
        return IV3PoolShape(pool).tickSpacing();
    }

    /// @inheritdoc IPositionAdapter
    function getCurrentTick(address pool) external view override returns (int24 tick) {
        (, tick,,,,,) = IV3PoolShape(pool).slot0();
    }

    /// @inheritdoc IPositionAdapter
    /// @dev NOT wrapped in a try: the facade's and the observer's own errors (PriceOutOfBounds,
    ///      NoPrice) must reach the keeper as they are, so that it holds instead of striking.
    function getTWAPTick(address pool, uint32 twapInterval) external view override returns (int24 tick) {
        if (twapInterval == 0) revert InvalidTWAPInterval();
        uint32[] memory secondsAgos = new uint32[](2);
        secondsAgos[0] = twapInterval;
        (int56[] memory cum, ) = IV3PoolShape(pool).observe(secondsAgos);
        int56 delta = cum[1] - cum[0];
        int56 t = delta / int56(uint56(twapInterval));
        if (delta < 0 && (delta % int56(uint56(twapInterval)) != 0)) t--;
        if (t > int56(type(int24).max) || t < int56(type(int24).min)) revert TWAPOutOfRange();
        tick = int24(t);
    }

    // ---------- positions ----------

    /// @inheritdoc IPositionAdapter
    /// @dev `fee` is the registry index. The liquidity is worked out here from what actually
    ///      arrived from the vault and the pool's price in this block; what the pool did not
    ///      take goes back to the vault. For a pool of native ETH `token0` is WETH. Then the add is
    ///      booked with the caps, which revert when it brings new money past one of them.
    function mint(
        address token0, address token1, uint24 fee, int24 tickLower, int24 tickUpper,
        uint256 amount0Desired, uint256 amount1Desired, uint256 amount0Min, uint256 amount1Min,
        address recipient, uint256 deadline
    ) external override onlyVault returns (uint256 tokenId, uint128 liquidity, uint256 amount0Used, uint256 amount1Used) {
        PoolKey memory key = keys[fee];
        if (key.currency1 == address(0) || token0Of[fee] != token0 || key.currency1 != token1) revert PoolNotRegistered();
        if (recipient != vault) revert OnlyToVault();
        tokenId = v4PositionManager.nextTokenId();
        (liquidity, amount0Used, amount1Used) = _fund(key, fee, 0, tickLower, tickUpper, amount0Desired, amount1Desired, deadline);
        // The id was read before this contract called the pool's tokens, and the unpriced one is anybody's
        // code: it can mint a position of its own to the vault while it is pulled, or while the
        // PositionManager settles. So the id must be this call's ONE mint (the counter moved by exactly
        // one) and a position of this pool and these ticks (audit sweep 1, 2026-12-08: the owner and the
        // liquidity alone let the vault record a position of another pool).
        if (v4PositionManager.nextTokenId() != tokenId + 1) revert MintWentElsewhere();
        _requireMinted(tokenId, key, tickLower, tickUpper);
        if (v4PositionManager.ownerOf(tokenId) != recipient) revert MintWentElsewhere();
        if (v4PositionManager.getPositionLiquidity(tokenId) != liquidity) revert LiquidityMismatch();
        if (amount0Used < amount0Min || amount1Used < amount1Min) revert MinimumNotMet();
        caps.book(fee, tokenId, tickLower, tickUpper, liquidity, amount0Used, amount1Used, true);
    }

    function _requireMinted(uint256 tokenId, PoolKey memory key, int24 tickLower, int24 tickUpper) internal view {
        (PoolKey memory got, uint256 info) = v4PositionManager.getPoolAndPositionInfo(tokenId);
        if (keccak256(abi.encode(got)) != keccak256(abi.encode(key)) || int24(uint24(info >> 8)) != tickLower
            || int24(uint24(info >> 32)) != tickUpper) revert MintWentElsewhere();
    }

    /// The vault's Add funds asks this before it calls increaseLiquidity here (FundsFacet): the V4
    /// PositionManager has no V3-style increase for the vault to call itself.
    function handlesIncrease() external pure returns (bool) {
        return true;
    }

    /// Add to a position of a registered pool, as on the second adapter (the fees still in the
    /// pool are first taken into the position's record), then book it with the caps: added funds
    /// are always new money.
    function increaseLiquidity(uint256 tokenId, uint256 amount0Desired, uint256 amount1Desired, uint256 deadline)
        external onlyVault returns (uint128 liquidity, uint256 used0, uint256 used1)
    {
        (PoolKey memory key, uint256 info) = v4PositionManager.getPoolAndPositionInfo(tokenId);
        uint24 index = indexOf[keccak256(abi.encode(key))];
        if (index == 0) revert PoolNotRegistered();
        if (v4PositionManager.getPositionLiquidity(tokenId) > 0) _takeFromPool(tokenId, 0, 0, 0, deadline);
        int24 lower = int24(uint24(info >> 8));
        int24 upper = int24(uint24(info >> 32));
        (liquidity, used0, used1) = _fund(key, index, tokenId, lower, upper, amount0Desired, amount1Desired, deadline);
        caps.book(index, tokenId, lower, upper, liquidity, used0, used1, false);
    }

    /// Pull the two amounts from the vault, turn what arrived into liquidity at the pool's price in
    /// this block, and put it into a new position (`tokenId` 0) or an existing one. Returns what the
    /// liquidity needs at that price: the PositionManager is offered exactly that and no more, so
    /// the pool takes exactly that or the call reverts. All the rest of what was pulled goes back to
    /// the vault, with anything else that reached this contract during the call, and nothing this
    /// contract held before it.
    function _fund(PoolKey memory key, uint24 index, uint256 tokenId, int24 tickLower, int24 tickUpper,
        uint256 amount0Desired, uint256 amount1Desired, uint256 deadline)
        internal returns (uint128 liquidity, uint256 used0, uint256 used1)
    {
        address token0 = key.currency0 == address(0) ? weth : key.currency0;
        uint256[2] memory pre = [IERC20(token0).balanceOf(address(this)), IERC20(key.currency1).balanceOf(address(this))];
        (liquidity, used0, used1) = _plan(key, tickLower, tickUpper, _pull(token0, amount0Desired), _pull(key.currency1, amount1Desired));

        uint128 liquidityBefore = tokenId == 0 ? 0 : v4PositionManager.getPositionLiquidity(tokenId);
        _add(key, tokenId, tickLower, tickUpper, liquidity, used0, used1, deadline);
        // a mint's own check is in mint(), which knows the new id
        if (tokenId != 0 && v4PositionManager.getPositionLiquidity(tokenId) != liquidityBefore + liquidity) revert LiquidityMismatch();
        // a push the hook left standing: the pool is now outside its bound of the observer's median
        _requireInBound(facades[index]);
        _returnRest(token0, pre[0]);
        _returnRest(key.currency1, pre[1]);
    }

    /// Send the vault everything of `token` that is here beyond what was here before the pull.
    function _returnRest(address token, uint256 pre) internal {
        uint256 post = IERC20(token).balanceOf(address(this));
        // less here than before the pull would be other positions' tokens: refused whole
        if (post < pre) revert TookMoreThanOffered();
        if (post > pre) IERC20(token).safeTransfer(vault, post - pre);
    }

    /// The liquidity that what arrived pays for at the pool's price in this block, and what the
    /// pool takes for it at that same price. The price is read from the PoolManager itself, once.
    function _plan(PoolKey memory key, int24 tickLower, int24 tickUpper, uint256 got0, uint256 got1)
        internal view returns (uint128 liquidity, uint256 need0, uint256 need1)
    {
        if (got0 == 0 && got1 == 0) revert ZeroAmounts();
        if (got0 > type(uint128).max || got1 > type(uint128).max) revert AmountTooLarge();
        (uint160 sqrtPriceX96, int24 tick) = _slot0(key);
        liquidity = _liquidityForAmounts(sqrtPriceX96, LibSqrtPrice.sqrtPriceAtTick(tickLower),
            LibSqrtPrice.sqrtPriceAtTick(tickUpper), got0, got1);
        if (liquidity == 0) revert ZeroLiquidity();
        (need0, need1) = _amountsForLiquidity(sqrtPriceX96, tick, tickLower, tickUpper, liquidity);
        if (need0 > got0 || need1 > got1) revert NeedExceedsOffer();
    }

    /// The one call that adds: mint or increase, with `max0` and `max1` as the most the pool may
    /// take, then settle, and for native ETH a sweep of the PositionManager back to here. Exactly
    /// `max0` and `max1` are made available (unwrapped, or allowed through Permit2 for this block),
    /// and afterwards the allowances are cleared and the ETH that came back is wrapped.
    function _add(PoolKey memory key, uint256 tokenId, int24 tickLower, int24 tickUpper, uint128 liquidity,
        uint256 max0, uint256 max1, uint256 deadline) internal
    {
        bool native = key.currency0 == address(0);
        uint256 eth = address(this).balance;
        if (native) {
            if (max0 > 0) IWETHMin(weth).withdraw(max0);
        } else {
            _allow(key.currency0, max0);
        }
        _allow(key.currency1, max1);
        bytes[] memory params = new bytes[](native ? 3 : 2);
        bool isMint = tokenId == 0;
        params[0] = isMint
            ? abi.encode(key, tickLower, tickUpper, uint256(liquidity), uint128(max0), uint128(max1), vault, bytes(""))
            : abi.encode(tokenId, uint256(liquidity), uint128(max0), uint128(max1), bytes(""));
        params[1] = abi.encode(key.currency0, key.currency1);
        uint8 first = isMint ? MINT_POSITION : INCREASE_LIQUIDITY;
        if (native) {
            // ETH sent beyond the debt stays in the PositionManager for the next caller: sweep it home
            params[2] = abi.encode(address(0), address(this));
            v4PositionManager.modifyLiquidities{value: max0}(
                abi.encode(abi.encodePacked(first, SETTLE_PAIR, SWEEP), params), deadline);
        } else {
            v4PositionManager.modifyLiquidities(abi.encode(abi.encodePacked(first, SETTLE_PAIR), params), deadline);
            _disallow(key.currency0);
        }
        _disallow(key.currency1);
        if (native) _wrapSince(eth);
    }

    /// @inheritdoc IPositionAdapter
    /// @dev The tokens (principal, and the fees V4 pays out with any change) come here and are
    ///      recorded for this position; `collect` sends them on. Returns what arrived.
    function decreaseLiquidity(uint256 tokenId, uint128 liquidity, uint256 amount0Min, uint256 amount1Min, uint256 deadline)
        external override onlyVault returns (uint256 amount0, uint256 amount1)
    {
        if (amount0Min > type(uint128).max || amount1Min > type(uint128).max) revert AmountTooLarge();
        (amount0, amount1) = _takeFromPool(tokenId, liquidity, uint128(amount0Min), uint128(amount1Min), deadline);
    }

    /// @inheritdoc IPositionAdapter
    /// @dev Pulls the fees still in the pool (a decrease by nothing; skipped on an empty position,
    ///      which V4 refuses to touch and which has none), then sends everything recorded for this
    ///      position to the vault, and only to the vault, and tells the caps what it paid (no price
    ///      is read).
    function collect(uint256 tokenId, address recipient) external override onlyVault returns (uint256 amount0, uint256 amount1) {
        if (recipient != vault) revert OnlyToVault();
        (PoolKey memory key, ) = v4PositionManager.getPoolAndPositionInfo(tokenId);
        if (v4PositionManager.getPositionLiquidity(tokenId) > 0) _takeFromPool(tokenId, 0, 0, 0, block.timestamp);
        amount0 = held0[tokenId];
        amount1 = held1[tokenId];
        held0[tokenId] = 0;
        held1[tokenId] = 0;
        if (amount0 > 0 || amount1 > 0) caps.paid(tokenId, amount0, amount1);
        if (amount0 > 0) IERC20(key.currency0 == address(0) ? weth : key.currency0).safeTransfer(vault, amount0);
        if (amount1 > 0) IERC20(key.currency1).safeTransfer(vault, amount1);
    }

    /// @inheritdoc IPositionAdapter
    /// @dev Only an empty position with nothing held for it: V4's own burn would otherwise pull
    ///      the liquidity out and leave the tokens with nobody.
    function burn(uint256 tokenId) external override onlyVault {
        if (v4PositionManager.getPositionLiquidity(tokenId) != 0 || held0[tokenId] != 0 || held1[tokenId] != 0) revert PositionNotEmpty();
        bytes[] memory params = new bytes[](1);
        params[0] = abi.encode(tokenId, uint128(0), uint128(0), bytes(""));
        v4PositionManager.modifyLiquidities(abi.encode(abi.encodePacked(BURN_POSITION), params), block.timestamp);
    }

    /// @inheritdoc IPositionAdapter
    /// @dev `fee` is the registry index. A position in a pool that was never registered here is
    ///      not reported at all (the lookup is this contract's own storage: it cannot fail for a
    ///      position the vault minted through this adapter, whose pool stays registered for good).
    function getPosition(uint256 tokenId) external view override returns (
        address token0, address token1, uint24 fee, int24 tickLower, int24 tickUpper, uint128 liquidity)
    {
        (PoolKey memory key, uint256 info) = v4PositionManager.getPoolAndPositionInfo(tokenId);
        fee = indexOf[keccak256(abi.encode(key))];
        if (fee == 0) revert PoolNotRegistered();
        token0 = key.currency0 == address(0) ? weth : key.currency0;
        token1 = key.currency1;
        tickLower = int24(uint24(info >> 8));
        tickUpper = int24(uint24(info >> 32));
        liquidity = v4PositionManager.getPositionLiquidity(tokenId);
    }

    /// @inheritdoc IPositionAdapter
    /// @dev Nothing to do: the vault owns the NFT and approves this adapter for all of them at listing.
    function approvePosition(uint256 tokenId) external view override onlyVault {
        tokenId;
    }

    // ---------- internals ----------

    /// Decrease `tokenId` by `liquidity` (0 = only the fees), take both tokens here and record
    /// what this contract's balance grew by under the position. The ETH this call brings in is
    /// wrapped, and no other. A decrease of liquidity is noted with the caps, with what it brought
    /// in (no price read).
    function _takeFromPool(uint256 tokenId, uint128 liquidity, uint128 amount0Min, uint128 amount1Min, uint256 deadline)
        internal returns (uint256 got0, uint256 got1)
    {
        (PoolKey memory key, ) = v4PositionManager.getPoolAndPositionInfo(tokenId);
        bool native = key.currency0 == address(0);
        address token0 = native ? weth : key.currency0;
        uint256 b0 = IERC20(token0).balanceOf(address(this));
        uint256 b1 = IERC20(key.currency1).balanceOf(address(this));
        uint256 eth = address(this).balance;
        bytes[] memory params = new bytes[](2);
        params[0] = abi.encode(tokenId, uint256(liquidity), amount0Min, amount1Min, bytes(""));
        params[1] = abi.encode(key.currency0, key.currency1, address(this));
        v4PositionManager.modifyLiquidities(abi.encode(abi.encodePacked(DECREASE_LIQUIDITY, TAKE_PAIR), params), deadline);
        if (native) _wrapSince(eth);
        got0 = IERC20(token0).balanceOf(address(this)) - b0;
        got1 = IERC20(key.currency1).balanceOf(address(this)) - b1;
        held0[tokenId] += got0;
        held1[tokenId] += got1;
        if (liquidity > 0) caps.unbook(indexOf[keccak256(abi.encode(key))], tokenId, liquidity, got0, got1);
    }

    /// Wrap the ETH that arrived since this contract held `before`: only what this contract's own
    /// call brought in, never ETH that was here already. Never a condition, only a sweep.
    function _wrapSince(uint256 before) internal {
        uint256 eth = address(this).balance - before;
        if (eth > 0) IWETHMin(weth).deposit{value: eth}();
    }

    /// The pool's price and tick, from the PoolManager's storage.
    function _slot0(PoolKey memory key) internal view returns (uint160 sqrtPriceX96, int24 tick) {
        uint256 data = uint256(poolManager.extsload(keccak256(abi.encodePacked(keccak256(abi.encode(key)), POOLS_SLOT))));
        sqrtPriceX96 = uint160(data);
        if (sqrtPriceX96 == 0) revert PoolNotInitialized();
        tick = int24(int256(data >> 160));
    }

    /// Reverts with the facade's own error (PriceOutOfBounds) or the observer's (NoPrice) unless
    /// the pool's price is within the facade's bound of the observer's median.
    function _requireInBound(address facade) internal view {
        uint32[] memory secondsAgos = new uint32[](2);
        secondsAgos[0] = PRICE_WINDOW;
        IV3PoolShape(facade).observe(secondsAgos);
    }

    /// What the pool takes for `liquidity` in [tickLower, tickUpper) at this price: v4-core's
    /// Pool.modifyLiquidity and SqrtPriceMath, rounded up as they round for an add.
    function _amountsForLiquidity(uint160 sqrtP, int24 tick, int24 tickLower, int24 tickUpper, uint128 liquidity)
        internal pure returns (uint256 amount0, uint256 amount1)
    {
        uint160 sqrtA = LibSqrtPrice.sqrtPriceAtTick(tickLower);
        uint160 sqrtB = LibSqrtPrice.sqrtPriceAtTick(tickUpper);
        if (tick < tickLower) {
            amount0 = _amount0Up(sqrtA, sqrtB, liquidity);
        } else if (tick < tickUpper) {
            amount0 = _amount0Up(sqrtP, sqrtB, liquidity);
            amount1 = _amount1Up(sqrtA, sqrtP, liquidity);
        } else {
            amount1 = _amount1Up(sqrtA, sqrtB, liquidity);
        }
    }

    /// SqrtPriceMath.getAmount0Delta, roundUp: ceil(ceil(L * 2^96 * (sqrtB - sqrtA) / sqrtB) / sqrtA)
    function _amount0Up(uint160 sqrtA, uint160 sqrtB, uint128 liquidity) private pure returns (uint256) {
        if (sqrtA > sqrtB) (sqrtA, sqrtB) = (sqrtB, sqrtA);
        uint256 x = _mulDivUp(uint256(liquidity) << 96, sqrtB - sqrtA, sqrtB);
        return x / sqrtA + (x % sqrtA == 0 ? 0 : 1);
    }

    /// SqrtPriceMath.getAmount1Delta, roundUp: ceil(L * (sqrtB - sqrtA) / 2^96)
    function _amount1Up(uint160 sqrtA, uint160 sqrtB, uint128 liquidity) private pure returns (uint256) {
        if (sqrtA > sqrtB) (sqrtA, sqrtB) = (sqrtB, sqrtA);
        return _mulDivUp(liquidity, sqrtB - sqrtA, 1 << 96);
    }

    function _mulDivUp(uint256 x, uint256 y, uint256 d) private pure returns (uint256 r) {
        r = LibMulDiv.mulDiv(x, y, d);
        if (mulmod(x, y, d) != 0) r += 1;
    }

    function _pull(address token, uint256 amount) internal returns (uint256 got) {
        if (amount == 0) return 0;
        uint256 b = IERC20(token).balanceOf(address(this));
        IERC20(token).safeTransferFrom(vault, address(this), amount);
        got = IERC20(token).balanceOf(address(this)) - b;
    }

    /// Let the PositionManager draw exactly `amount` through Permit2, in this block only.
    function _allow(address token, uint256 amount) internal {
        if (amount == 0) return;
        IERC20(token).forceApprove(address(permit2), amount);
        permit2.approve(token, address(v4PositionManager), uint160(amount), uint48(block.timestamp));
    }

    function _disallow(address token) internal {
        IERC20(token).forceApprove(address(permit2), 0);
        permit2.approve(token, address(v4PositionManager), 0, uint48(block.timestamp));
    }

    /// Uniswap's LiquidityAmounts.getLiquidityForAmounts: the most liquidity the two amounts pay
    /// for in [sqrtA, sqrtB] at price sqrtP, rounded down, so the pool never asks for more.
    function _liquidityForAmounts(uint160 sqrtP, uint160 sqrtA, uint160 sqrtB, uint256 amount0, uint256 amount1)
        internal pure returns (uint128)
    {
        if (sqrtA > sqrtB) (sqrtA, sqrtB) = (sqrtB, sqrtA);
        uint256 l;
        if (sqrtP <= sqrtA) {
            l = _liquidity0(sqrtA, sqrtB, amount0);
        } else if (sqrtP < sqrtB) {
            uint256 l0 = _liquidity0(sqrtP, sqrtB, amount0);
            uint256 l1 = _liquidity1(sqrtA, sqrtP, amount1);
            l = l0 < l1 ? l0 : l1;
        } else {
            l = _liquidity1(sqrtA, sqrtB, amount1);
        }
        if (l > type(uint128).max) revert AmountTooLarge();
        return uint128(l);
    }

    function _liquidity0(uint160 sqrtA, uint160 sqrtB, uint256 amount0) private pure returns (uint256) {
        uint256 intermediate = LibMulDiv.mulDiv(sqrtA, sqrtB, 1 << 96);
        return LibMulDiv.mulDiv(amount0, intermediate, sqrtB - sqrtA);
    }

    function _liquidity1(uint160 sqrtA, uint160 sqrtB, uint256 amount1) private pure returns (uint256) {
        return LibMulDiv.mulDiv(amount1, 1 << 96, sqrtB - sqrtA);
    }
}
