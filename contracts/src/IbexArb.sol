// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

interface ISlipstreamRouter {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        int24 tickSpacing;
        address recipient;
        uint256 deadline;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }
    function exactInputSingle(ExactInputSingleParams calldata)
        external payable returns (uint256);
}

interface IV2Pair {
    function token0() external view returns (address);
    function getAmountOut(uint256 amountIn, address tokenIn)
        external view returns (uint256);
    function swap(uint256 amount0Out, uint256 amount1Out, address to,
                  bytes calldata data) external;
}

/// @title IbexArb — atomic triangle arbitrage executor (profit-or-revert)
/// @notice Restores UP/USDG consistency between the up. V2 pair and the
///         CL route (USDG->WETH->UP). The whole 3-leg loop runs in ONE
///         transaction and reverts unless the ending USDG balance exceeds
///         the starting balance by at least `minProfit` — there is no
///         partial-leg state, ever. Reactive-only by construction: an arb
///         can only profit from a divergence that already exists, and its
///         execution closes it.
/// @dev Float lives in the contract (USDG). Owner funds/withdraws; only
///      the bot may fire. Constant addresses are immutables set at deploy.
contract IbexArb {
    using SafeERC20 for IERC20;

    address public owner;
    address public pendingOwner;
    address public bot;

    IERC20 public immutable usdg;
    IERC20 public immutable weth;
    IERC20 public immutable up;
    ISlipstreamRouter public immutable router;
    IV2Pair public immutable v2Pair;             // UP/USDG (token0 = UP)
    int24 public immutable spacingWethUsdg;      // CL WETH/USDG tick spacing
    int24 public immutable spacingUpWeth;        // CL UP/WETH tick spacing

    event Arb(bool v2First, uint256 amountIn, uint256 amountOut, int256 profit);
    event Withdrawn(address token, address to, uint256 amount);

    error NotOwner();
    error NotBot();
    error NoProfit(uint256 amountBack, uint256 required);
    error ZeroAddress();

    constructor(address _bot, address _usdg, address _weth, address _up,
                address _router, address _v2Pair,
                int24 _spacingWethUsdg, int24 _spacingUpWeth) {
        owner = msg.sender;
        bot = _bot;
        usdg = IERC20(_usdg);
        weth = IERC20(_weth);
        up = IERC20(_up);
        router = ISlipstreamRouter(_router);
        v2Pair = IV2Pair(_v2Pair);
        spacingWethUsdg = _spacingWethUsdg;
        spacingUpWeth = _spacingUpWeth;
        // router pulls its input legs from this contract
        IERC20(_usdg).forceApprove(_router, type(uint256).max);
        IERC20(_weth).forceApprove(_router, type(uint256).max);
        IERC20(_up).forceApprove(_router, type(uint256).max);
    }

    /// @notice Run the triangle. v2First=true: USDG -(v2)-> UP -(CL)-> WETH
    ///         -(CL)-> USDG (use when UP is CHEAP on the v2 pair).
    ///         v2First=false: USDG -(CL)-> WETH -(CL)-> UP -(v2)-> USDG
    ///         (use when UP is cheap on the CL route).
    /// @param amountIn  USDG to cycle (must be <= contract float)
    /// @param minProfit revert unless ending >= starting + minProfit (wei USDG)
    function arb(bool v2First, uint256 amountIn, uint256 minProfit)
        external returns (uint256 amountBack)
    {
        if (msg.sender != bot && msg.sender != owner) revert NotBot();
        uint256 start = usdg.balanceOf(address(this));

        if (v2First) {
            uint256 upOut = _v2Swap(address(usdg), amountIn);
            uint256 wethOut = _clSwap(address(up), address(weth), spacingUpWeth, upOut);
            amountBack = _clSwap(address(weth), address(usdg), spacingWethUsdg, wethOut);
        } else {
            uint256 wethOut = _clSwap(address(usdg), address(weth), spacingWethUsdg, amountIn);
            uint256 upOut = _clSwap(address(weth), address(up), spacingUpWeth, wethOut);
            amountBack = _v2Swap(address(up), upOut);
        }

        uint256 end = usdg.balanceOf(address(this));
        if (end < start + minProfit) revert NoProfit(end, start + minProfit);
        emit Arb(v2First, amountIn, amountBack, int256(end) - int256(start));
    }

    function _v2Swap(address tokenIn, uint256 amountIn) internal returns (uint256 out) {
        out = v2Pair.getAmountOut(amountIn, tokenIn);
        IERC20(tokenIn).safeTransfer(address(v2Pair), amountIn);
        bool inIsToken0 = tokenIn == v2Pair.token0();
        (uint256 out0, uint256 out1) = inIsToken0 ? (uint256(0), out) : (out, uint256(0));
        v2Pair.swap(out0, out1, address(this), "");
    }

    function _clSwap(address tokenIn, address tokenOut, int24 spacing,
                     uint256 amountIn) internal returns (uint256) {
        return router.exactInputSingle(ISlipstreamRouter.ExactInputSingleParams({
            tokenIn: tokenIn, tokenOut: tokenOut, tickSpacing: spacing,
            recipient: address(this), deadline: block.timestamp,
            amountIn: amountIn, amountOutMinimum: 0,   // profit check is global
            sqrtPriceLimitX96: 0
        }));
    }

    // ---------- ops ----------

    function withdraw(address token, address to, uint256 amount) external {
        if (msg.sender != owner) revert NotOwner();
        IERC20(token).safeTransfer(to, amount);
        emit Withdrawn(token, to, amount);
    }

    function setBot(address _bot) external {
        if (msg.sender != owner) revert NotOwner();
        bot = _bot;
    }

    function transferOwner(address _pending) external {
        if (msg.sender != owner) revert NotOwner();
        if (_pending == address(0)) revert ZeroAddress();
        pendingOwner = _pending;
    }

    function acceptOwner() external {
        if (msg.sender != pendingOwner) revert NotOwner();
        owner = pendingOwner;
        pendingOwner = address(0);
    }
}
