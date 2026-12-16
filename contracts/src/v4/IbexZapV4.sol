// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "../interfaces/IUniswapV4.sol";

/// The PoolManager's own calls for one swap.
interface IPoolManagerZap {
    struct SwapParams { bool zeroForOne; int256 amountSpecified; uint160 sqrtPriceLimitX96; }
    function unlock(bytes calldata data) external returns (bytes memory);
    function swap(PoolKey memory key, SwapParams memory params, bytes calldata hookData) external returns (int256 delta);
    function sync(address currency) external;
    function settle() external payable returns (uint256);
    function take(address currency, address to, uint256 amount) external;
}

interface IWETHZap {
    function deposit() external payable;
    function withdraw(uint256 amount) external;
}

/// @title IbexZapV4: one swap in one Uniswap V4 pool, for the caller, everything handed back
/// @notice Takes `amountIn` of one token of a V4 pool, swaps `swapAmount` of it in that pool, and pays the caller what was
///         bought and what was not sold, in one transaction. No owner, no setting, no fee, nothing kept.
/// @dev Design: docs/design_v4_zap.md. WETH stands for a pool's native ETH on the caller's side. The pool is the caller's
///      choice, as in any router: a hostile one can cost the caller at most `swapAmount` for `minOut`, and nobody else
///      anything, because between calls this contract holds no balance of anybody's and no allowance but the caller's own.
///      Only the CHANGE in its balances is paid out, so a token somebody sent here is never handed to the next caller.
contract IbexZapV4 {
    using SafeERC20 for IERC20;

    IPoolManagerZap public immutable poolManager;
    address public immutable weth;

    /// the ends of the price scale, one step inside, as the PoolManager wants them for "no limit"
    uint160 private constant LOWEST = 4295128740;
    uint160 private constant HIGHEST = 1461446703485210103287273052203988822378723970341;

    /// the caller while a swap runs, zero otherwise: the lock, and the answer to a hook that asks who is swapping
    address private _caller;

    event Zapped(address indexed user, bytes32 indexed poolId, address tokenIn, uint256 received, uint256 swapped, uint256 gotOut);

    error Expired();
    error NothingIn();
    error BadSwapAmount();
    error BadKey();
    error ShortArrival(uint256 arrived, uint256 wanted);
    error PartialFill(uint256 spent, uint256 wanted);
    error BadDelta();
    error Undersold(uint256 got, uint256 wanted);
    error BalanceFell(address token);
    error Reentrancy();
    error NotPoolManager();
    error NoEthHere();

    constructor(address _poolManager, address _weth) {
        if (_poolManager.code.length == 0 || _weth.code.length == 0) revert BadKey();
        poolManager = IPoolManagerZap(_poolManager);
        weth = _weth;
    }

    /// ETH comes from WETH (to pay a pool) and from the PoolManager (a pool paying out), and from nobody else.
    receive() external payable {
        if (msg.sender != weth && msg.sender != address(poolManager)) revert NoEthHere();
    }

    /// @notice Who is swapping, for a hook that asks its caller; zero when nothing is running.
    function msgSender() external view returns (address) {
        return _caller;
    }

    /// @notice Swap part of what you hold in one V4 pool and get both sides back.
    /// @param key the pool; its native ETH, if it has any, is WETH on your side
    /// @param zeroForOne true to sell currency0
    /// @param swapAmount how much of `amountIn` to sell: all of it or nothing is sold
    /// @param minOut the least the swap must bring in
    /// @param sqrtPriceLimitX96 the price the swap may not pass, 0 for none; reached, nothing is sold
    /// @return keptIn what was handed back unsold
    /// @return gotOut what the swap brought in, measured here like `minOut`: a token that keeps a cut of a transfer then
    ///         pays you less, so a contract that books the amount measures its own balance
    function zap(
        PoolKey calldata key,
        bool zeroForOne,
        uint256 amountIn,
        uint256 swapAmount,
        uint256 minOut,
        uint160 sqrtPriceLimitX96,
        uint256 deadline
    ) external returns (uint256 keptIn, uint256 gotOut) {
        if (_caller != address(0)) revert Reentrancy();
        _caller = msg.sender;

        if (block.timestamp > deadline) revert Expired();
        if (amountIn == 0) revert NothingIn();
        if (swapAmount == 0 || swapAmount > amountIn || swapAmount > uint256(uint128(type(int128).max))) revert BadSwapAmount();
        if (key.currency0 >= key.currency1 || (key.currency0 == address(0) && key.currency1 == weth)) revert BadKey();

        IERC20 tokenIn = IERC20(_held(zeroForOne ? key.currency0 : key.currency1));
        IERC20 tokenOut = IERC20(_held(zeroForOne ? key.currency1 : key.currency0));
        uint256 beforeIn = tokenIn.balanceOf(address(this));
        uint256 beforeOut = tokenOut.balanceOf(address(this));

        // what ARRIVED counts: a token that keeps a cut of a transfer could not be paid to the PoolManager either
        tokenIn.safeTransferFrom(msg.sender, address(this), amountIn);
        uint256 received = _since(tokenIn, beforeIn);
        if (received < swapAmount) revert ShortArrival(received, swapAmount);

        poolManager.unlock(abi.encode(key, zeroForOne, swapAmount, sqrtPriceLimitX96));

        gotOut = _since(tokenOut, beforeOut);
        if (gotOut < minOut) revert Undersold(gotOut, minOut);
        keptIn = _since(tokenIn, beforeIn);
        if (keptIn > 0) tokenIn.safeTransfer(msg.sender, keptIn);
        if (gotOut > 0) tokenOut.safeTransfer(msg.sender, gotOut);

        emit Zapped(msg.sender, keccak256(abi.encode(key)), address(tokenIn), received, swapAmount, gotOut);
        _caller = address(0);
    }

    /// @dev Called back by the PoolManager inside `unlock`, and only during this contract's own call to it.
    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(poolManager) || _caller == address(0)) revert NotPoolManager();
        (PoolKey memory key, bool zeroForOne, uint256 swapAmount, uint160 limit) = abi.decode(data, (PoolKey, bool, uint256, uint160));
        if (limit == 0) limit = zeroForOne ? LOWEST : HIGHEST;

        // an exact input is a negative amount; what a hook took or gave is in the returned delta already
        int256 delta = poolManager.swap(key, IPoolManagerZap.SwapParams(zeroForOne, -int256(swapAmount), limit), "");
        int256 d0 = int128(delta >> 128);
        int256 d1 = int128(delta);
        (int256 dIn, int256 dOut) = zeroForOne ? (d0, d1) : (d1, d0);
        if (dIn <= 0 && uint256(-dIn) < swapAmount) revert PartialFill(uint256(-dIn), swapAmount);
        if (dIn != -int256(swapAmount) || dOut < 0) revert BadDelta();

        (address cIn, address cOut) = zeroForOne ? (key.currency0, key.currency1) : (key.currency1, key.currency0);
        if (cIn == address(0)) {
            IWETHZap(weth).withdraw(swapAmount);
            // native ETH too: a hook can leave a token synced, and the PoolManager then refuses a payment in ETH
            poolManager.sync(address(0));
            poolManager.settle{value: swapAmount}();
        } else {
            poolManager.sync(cIn);
            IERC20(cIn).safeTransfer(address(poolManager), swapAmount);
            poolManager.settle();
        }
        if (dOut > 0) {
            uint256 out = uint256(dOut);
            poolManager.take(cOut, address(this), out);
            if (cOut == address(0)) IWETHZap(weth).deposit{value: out}();
        }
        return "";
    }

    function _held(address currency) private view returns (address) {
        return currency == address(0) ? weth : currency;
    }

    function _since(IERC20 token, uint256 before) private view returns (uint256) {
        uint256 now_ = token.balanceOf(address(this));
        if (now_ < before) revert BalanceFell(address(token));
        return now_ - before;
    }
}
