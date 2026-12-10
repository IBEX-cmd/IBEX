// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "../interfaces/IPositionAdapter.sol";
import "../interfaces/IUniswapV4.sol";
import "../v2/libraries/LibSqrtPrice.sol";
import "../v2/libraries/LibMulDiv.sol";
import "./V4PoolFacade.sol";

interface IPriceReferenceMin {
    function vault() external view returns (address);
    function priced(address token) external view returns (bool);
    function pairFeeTicks(address token0, address token1) external view returns (uint256);
}

interface IV3PoolShape {
    function slot0() external view returns (uint160 sqrtPriceX96, int24 tick, uint16, uint16, uint16, uint8, bool);
    function tickSpacing() external view returns (int24);
    function observe(uint32[] calldata secondsAgos) external view returns (int56[] memory, uint160[] memory);
}

/// @title UniswapV4PositionAdapter
/// @notice IPositionAdapter for Uniswap V4 pools with no hook and two ERC20 tokens
///         (design_v4.md). The vault is its only caller for anything that moves a token.
///
/// A V4 pool is not a contract, so each supported pool is REGISTERED here: the adapter deploys a
/// V4PoolFacade for it (the address the vault stores as the pool) and gives it an index. The index
/// travels in the vault's `fee` slot, which the vault never interprets.
///
/// V4 pays principal and fees out in one step where the vault expects V3's two (decrease, then
/// collect). The adapter keeps the vault's order: a decrease takes the tokens out of the pool and
/// HOLDS them for that position; `collect` adds any fees still in the pool and sends what is held
/// to the vault. What is held is recorded per position as what this contract's own balance grew
/// by, never as the figure the PoolManager reported, and a position is paid only from its own
/// record (the Auditor's design review, 2026-12-01).
///
/// The four calls a withdrawal makes (`getPosition`, `decreaseLiquidity`, `collect`, `burn`) take
/// the pool's key from the PositionManager by token id and never call the facade or the price
/// reference: no failure there can hold an exit.
contract UniswapV4PositionAdapter is IPositionAdapter {
    using SafeERC20 for IERC20;

    // v4-periphery Actions
    uint8 internal constant INCREASE_LIQUIDITY = 0x00;
    uint8 internal constant DECREASE_LIQUIDITY = 0x01;
    uint8 internal constant MINT_POSITION = 0x02;
    uint8 internal constant BURN_POSITION = 0x03;
    uint8 internal constant SETTLE_PAIR = 0x0d;
    uint8 internal constant TAKE_PAIR = 0x11;

    // v4-core: the fee value that marks a pool whose hook sets the fee
    uint24 internal constant DYNAMIC_FEE_FLAG = 0x800000;
    // v4-core StateLibrary: `mapping(PoolId => Pool.State) _pools` sits at slot 6 of the PoolManager
    uint256 internal constant POOLS_SLOT = 6;

    /// no V4 pool with a swap fee above 1% is registered
    uint24 public constant MAX_POOL_FEE = 10_000;
    /// what a facade's bound starts from, in ticks, before the fees are added (design_v4.md, 5)
    uint256 public constant BASE_OFFSET_TICKS = 50;
    /// no bound is wider than this; V4PoolFacade.MAX_OFFSET_CEILING, repeated here
    uint256 public constant MAX_OFFSET_TICKS = 250;

    IPositionManagerV4Min public immutable v4PositionManager;
    IPoolManagerMin public immutable poolManager;
    IPermit2Min public immutable permit2;
    IPriceReferenceMin public immutable priceReference;
    address public immutable vault;

    /// index (the vault's `fee` slot) -> the registered pool; index 0 is never used
    mapping(uint24 => PoolKey) public keys;
    mapping(uint24 => address) public facades;
    /// V4 pool id -> index
    mapping(bytes32 => uint24) public indexOf;
    uint24 public poolCount;

    /// tokens taken out of the pool for a position and not yet sent to the vault
    mapping(uint256 => uint256) public held0;
    mapping(uint256 => uint256) public held1;

    event PoolRegistered(uint24 indexed index, bytes32 indexed poolId, address facade, int24 maxOffsetTicks);

    error NotAuthorized();
    error InvalidAddress();
    error InvalidTWAPInterval();
    error TWAPOutOfRange();
    error ZeroAmounts();
    error ZeroLiquidity();
    error PoolNotRegistered();
    error PoolAlreadyRegistered();
    error PoolNotInitialized();
    error HookNotSupported();
    error NativeCurrencyNotSupported();
    error FeeNotSupported();        // a dynamic fee, or a fee above MAX_POOL_FEE
    error KeyNotSorted();
    error TokenNotPriced();
    error OnlyToVault();
    error MinimumNotMet();
    error AmountTooLarge();
    error PositionNotEmpty();
    error MintWentElsewhere();
    error TookMoreThanOffered();   // the funding moved more of a token out of here than was pulled for it

    modifier onlyVault() {
        if (msg.sender != vault) revert NotAuthorized();
        _;
    }

    constructor(address _positionManager, address _priceReference, address _vault) {
        if (_positionManager == address(0) || _priceReference == address(0) || _vault == address(0)) revert InvalidAddress();
        v4PositionManager = IPositionManagerV4Min(_positionManager);
        poolManager = IPoolManagerMin(IPositionManagerV4Min(_positionManager).poolManager());
        permit2 = IPermit2Min(IPositionManagerV4Min(_positionManager).permit2());
        priceReference = IPriceReferenceMin(_priceReference);
        vault = _vault;
        if (address(poolManager) == address(0) || address(permit2) == address(0)) revert InvalidAddress();
        // the reference must answer to the same vault's satellite as this adapter's pools
        if (IPriceReferenceMin(_priceReference).vault() != _vault) revert InvalidAddress();
    }

    // ---------- the registry ----------

    /// Make a V4 pool usable by the vault. Open to anyone, and it takes nothing but the key: the
    /// bound of the pool's facade is worked out here, from the pool's fee and the reference pools'
    /// fees as they stand in this block (the satellite can correct it; design_v4.md, section 5).
    /// Registering lists nothing: a pool reaches the vault only through the vault's own listing.
    function register(PoolKey calldata key) external returns (uint24 index, address facade) {
        if (key.hooks != address(0)) revert HookNotSupported();
        if (key.currency0 == address(0)) revert NativeCurrencyNotSupported();
        if (key.currency0 >= key.currency1) revert KeyNotSorted();
        if (key.fee == DYNAMIC_FEE_FLAG || key.fee > MAX_POOL_FEE) revert FeeNotSupported();
        if (!priceReference.priced(key.currency0) || !priceReference.priced(key.currency1)) revert TokenNotPriced();
        bytes32 id = keccak256(abi.encode(key));
        if (indexOf[id] != 0) revert PoolAlreadyRegistered();
        if (uint160(uint256(poolManager.extsload(keccak256(abi.encodePacked(id, POOLS_SLOT))))) == 0) revert PoolNotInitialized();

        uint256 bound = BASE_OFFSET_TICKS + (uint256(key.fee) + 99) / 100
            + priceReference.pairFeeTicks(key.currency0, key.currency1);
        // a pair whose fees add up past the ceiling gets the ceiling (the facade enforces the same number)
        int24 maxOffsetTicks = int24(int256(bound > MAX_OFFSET_TICKS ? MAX_OFFSET_TICKS : bound));
        V4PoolFacade f = new V4PoolFacade(poolManager, IPairObserver(address(priceReference)), key, maxOffsetTicks);

        index = ++poolCount;
        keys[index] = key;
        facades[index] = address(f);
        indexOf[id] = index;
        facade = address(f);
        emit PoolRegistered(index, id, facade, maxOffsetTicks);
    }

    /// @inheritdoc IPositionAdapter
    /// @dev `fee` is the registry index. A facade is returned only for exactly the tokens its key
    ///      holds: the public listing derives a pool from (tokens, fee) and must not be handed
    ///      another pair's pool.
    function getPool(address token0, address token1, uint24 fee) external view override returns (address pool) {
        PoolKey storage key = keys[fee];
        if (key.currency0 != token0 || key.currency1 != token1) return address(0);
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
    /// @dev NOT wrapped in a try, unlike the V3 adapters: the facade's and the reference's own
    ///      errors (PriceOutOfBounds, PoolNotCurated, NotPriced, ChainTooLong) must reach the
    ///      keeper as they are, so that it holds instead of striking (design_v4.md, section 5).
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
    ///      take goes back to the vault. A token that takes a cut on transfer cannot be minted
    ///      with: the PoolManager's own settlement comes up short and the call reverts.
    function mint(
        address token0, address token1, uint24 fee, int24 tickLower, int24 tickUpper,
        uint256 amount0Desired, uint256 amount1Desired, uint256 amount0Min, uint256 amount1Min,
        address recipient, uint256 deadline
    ) external override onlyVault returns (uint256 tokenId, uint128 liquidity, uint256 amount0Used, uint256 amount1Used) {
        PoolKey memory key = keys[fee];
        if (key.currency1 == address(0) || key.currency0 != token0 || key.currency1 != token1) revert PoolNotRegistered();
        if (recipient != vault) revert OnlyToVault();
        tokenId = v4PositionManager.nextTokenId();
        (liquidity, amount0Used, amount1Used) = _fund(key, fee, 0, tickLower, tickUpper, amount0Desired, amount1Desired, deadline);
        if (v4PositionManager.ownerOf(tokenId) != recipient) revert MintWentElsewhere();
        if (amount0Used < amount0Min || amount1Used < amount1Min) revert MinimumNotMet();
    }

    /// The vault's Add funds asks this before it calls increaseLiquidity here (FundsFacet): the V4
    /// PositionManager has no V3-style increase for the vault to call itself.
    function handlesIncrease() external pure returns (bool) {
        return true;
    }

    /// Add to a position of a registered pool. The fees still in the pool are first taken into
    /// the position's record (V4 would otherwise net them against what is paid in, and they would
    /// never reach the vault's fee accounting); the next collect delivers them, as on V3, where an
    /// increase leaves the fees owed. Returns what the range took; the rest went back to the vault.
    function increaseLiquidity(uint256 tokenId, uint256 amount0Desired, uint256 amount1Desired, uint256 deadline)
        external onlyVault returns (uint128 liquidity, uint256 used0, uint256 used1)
    {
        (PoolKey memory key, uint256 info) = v4PositionManager.getPoolAndPositionInfo(tokenId);
        uint24 index = indexOf[keccak256(abi.encode(key))];
        if (index == 0) revert PoolNotRegistered();
        if (v4PositionManager.getPositionLiquidity(tokenId) > 0) _takeFromPool(tokenId, 0, 0, 0, deadline);
        (liquidity, used0, used1) = _fund(key, index, tokenId, int24(uint24(info >> 8)), int24(uint24(info >> 32)),
            amount0Desired, amount1Desired, deadline);
    }

    /// Pull the two amounts from the vault, turn what arrived into liquidity at the pool's price in
    /// this block, and put it into a new position (`tokenId` 0) or an existing one. What the pool
    /// did not take goes back to the vault: what was pulled for this call, and nothing else this
    /// contract may hold.
    function _fund(PoolKey memory key, uint24 index, uint256 tokenId, int24 tickLower, int24 tickUpper,
        uint256 amount0Desired, uint256 amount1Desired, uint256 deadline)
        internal returns (uint128 liquidity, uint256 used0, uint256 used1)
    {
        address token0 = key.currency0;
        address token1 = key.currency1;
        uint256 got0 = _pull(token0, amount0Desired);
        uint256 got1 = _pull(token1, amount1Desired);
        if (got0 == 0 && got1 == 0) revert ZeroAmounts();
        if (got0 > type(uint128).max || got1 > type(uint128).max) revert AmountTooLarge();

        (uint160 sqrtPriceX96,,,,,,) = IV3PoolShape(facades[index]).slot0();
        liquidity = _liquidityForAmounts(sqrtPriceX96, LibSqrtPrice.sqrtPriceAtTick(tickLower),
            LibSqrtPrice.sqrtPriceAtTick(tickUpper), got0, got1);
        if (liquidity == 0) revert ZeroLiquidity();

        uint256 b0 = IERC20(token0).balanceOf(address(this));
        uint256 b1 = IERC20(token1).balanceOf(address(this));
        _allow(token0, got0);
        _allow(token1, got1);
        {
            bytes[] memory params = new bytes[](2);
            params[0] = tokenId == 0
                ? abi.encode(key, tickLower, tickUpper, uint256(liquidity), uint128(got0), uint128(got1), vault, bytes(""))
                : abi.encode(tokenId, uint256(liquidity), uint128(got0), uint128(got1), bytes(""));
            params[1] = abi.encode(token0, token1);
            v4PositionManager.modifyLiquidities(
                abi.encode(abi.encodePacked(tokenId == 0 ? MINT_POSITION : INCREASE_LIQUIDITY, SETTLE_PAIR), params), deadline);
        }
        _disallow(token0);
        _disallow(token1);

        used0 = b0 - IERC20(token0).balanceOf(address(this));
        used1 = b1 - IERC20(token1).balanceOf(address(this));
        // more gone than was pulled for this call would be other positions' tokens (a token that
        // debits its sender more than it moves): refused whole (Auditor, 2026-12-02)
        if (used0 > got0 || used1 > got1) revert TookMoreThanOffered();
        if (got0 > used0) IERC20(token0).safeTransfer(vault, got0 - used0);
        if (got1 > used1) IERC20(token1).safeTransfer(vault, got1 - used1);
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
    ///      position to the vault, and only to the vault.
    function collect(uint256 tokenId, address recipient) external override onlyVault returns (uint256 amount0, uint256 amount1) {
        if (recipient != vault) revert OnlyToVault();
        (PoolKey memory key, ) = v4PositionManager.getPoolAndPositionInfo(tokenId);
        if (v4PositionManager.getPositionLiquidity(tokenId) > 0) _takeFromPool(tokenId, 0, 0, 0, block.timestamp);
        amount0 = held0[tokenId];
        amount1 = held1[tokenId];
        held0[tokenId] = 0;
        held1[tokenId] = 0;
        if (amount0 > 0) IERC20(key.currency0).safeTransfer(vault, amount0);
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
        token0 = key.currency0;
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
    /// what this contract's balance grew by under the position.
    function _takeFromPool(uint256 tokenId, uint128 liquidity, uint128 amount0Min, uint128 amount1Min, uint256 deadline)
        internal returns (uint256 got0, uint256 got1)
    {
        (PoolKey memory key, ) = v4PositionManager.getPoolAndPositionInfo(tokenId);
        uint256 b0 = IERC20(key.currency0).balanceOf(address(this));
        uint256 b1 = IERC20(key.currency1).balanceOf(address(this));
        bytes[] memory params = new bytes[](2);
        params[0] = abi.encode(tokenId, uint256(liquidity), amount0Min, amount1Min, bytes(""));
        params[1] = abi.encode(key.currency0, key.currency1, address(this));
        v4PositionManager.modifyLiquidities(abi.encode(abi.encodePacked(DECREASE_LIQUIDITY, TAKE_PAIR), params), deadline);
        got0 = IERC20(key.currency0).balanceOf(address(this)) - b0;
        got1 = IERC20(key.currency1).balanceOf(address(this)) - b1;
        held0[tokenId] += got0;
        held1[tokenId] += got1;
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
