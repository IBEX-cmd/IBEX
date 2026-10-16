// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

interface ISlipRouter {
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

interface IUniRouter02 {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }
    // SwapRouter02: NO deadline field
    function exactInputSingle(ExactInputSingleParams calldata)
        external payable returns (uint256);
}

interface IV2PairLike {
    function token0() external view returns (address);
    function getAmountOut(uint256 amountIn, address tokenIn)
        external view returns (uint256);
    function swap(uint256 amount0Out, uint256 amount1Out, address to,
                  bytes calldata data) external;
}

/// @title IbexArbV2 — generalized atomic route arbitrage (profit-or-revert)
/// @notice Executes an arbitrary swap loop across the chain's venues —
///         up. Slipstream CL, canonical Uniswap V3, and up. V2 pairs — in
///         ONE transaction that reverts unless the loop returns at least
///         `minProfit` more of the start token than it consumed. There is
///         never partial-leg state. Soak data (Aug 26–27) drove the design:
///         the live edges are cross-venue CL<->CL lanes v1 cannot express.
/// @dev Same trust shape as v1: owner funds/withdraws, only bot fires.
///      Routes are calldata, so one deployment covers every current and
///      future lane — but every hop target must be on the owner-approved
///      venue allowlist, so a compromised bot key cannot route the float
///      into an attacker contract.
contract IbexArbV2 {
    using SafeERC20 for IERC20;

    // hop kinds
    uint8 public constant KIND_V2 = 0;    // up. V2 pair, direct pair swap
    uint8 public constant KIND_SLIP = 1;  // up. Slipstream CL via router
    uint8 public constant KIND_UNI = 2;   // canonical Uni V3 via SwapRouter02

    struct Hop {
        uint8 kind;
        address target;        // pair (KIND_V2) or router (KIND_SLIP/UNI)
        address tokenIn;
        address tokenOut;
        int24 spacingOrFee;    // tickSpacing (SLIP) / fee tier (UNI); unused for V2
    }

    address public owner;
    address public pendingOwner;
    address public bot;
    mapping(address => bool) public allowedTarget;

    uint256 public constant MAX_HOPS = 5;

    event Arb(address indexed startToken, uint256 hops, uint256 amountIn,
              uint256 amountOut, int256 profit);
    event VenueSet(address target, bool allowed);
    event Revoked(address token, address target);
    event Withdrawn(address token, address to, uint256 amount);

    error NotOwner();
    error NotBot();
    error ZeroAddress();
    error BadRoute();
    error TargetNotAllowed(address target);
    error NoProfit(uint256 amountBack, uint256 required);

    constructor(address _bot) {
        if (_bot == address(0)) revert ZeroAddress();
        owner = msg.sender;
        bot = _bot;
    }

    /// @notice Execute a swap loop. The route must start and end on the
    ///         same token and chain tokenOut -> tokenIn between hops.
    /// @param route    the hops, in order
    /// @param amountIn start-token amount to cycle (<= contract float)
    /// @param minProfit revert unless ending balance >= starting + minProfit
    function arb(Hop[] calldata route, uint256 amountIn, uint256 minProfit)
        external returns (uint256 amountBack)
    {
        if (msg.sender != bot && msg.sender != owner) revert NotBot();
        uint256 n = route.length;
        if (n < 2 || n > MAX_HOPS) revert BadRoute();
        address startToken = route[0].tokenIn;
        if (route[n - 1].tokenOut != startToken) revert BadRoute();

        uint256 start = IERC20(startToken).balanceOf(address(this));

        uint256 amt = amountIn;
        for (uint256 i; i < n; i++) {
            Hop calldata h = route[i];
            if (i > 0 && h.tokenIn != route[i - 1].tokenOut) revert BadRoute();
            if (!allowedTarget[h.target]) revert TargetNotAllowed(h.target);
            if (h.kind == KIND_V2) {
                amt = _v2Swap(h, amt);
            } else if (h.kind == KIND_SLIP) {
                _ensureAllowance(h.tokenIn, h.target, amt);
                amt = ISlipRouter(h.target).exactInputSingle(
                    ISlipRouter.ExactInputSingleParams({
                        tokenIn: h.tokenIn, tokenOut: h.tokenOut,
                        tickSpacing: h.spacingOrFee,
                        recipient: address(this), deadline: block.timestamp,
                        amountIn: amt, amountOutMinimum: 0,   // profit check is global
                        sqrtPriceLimitX96: 0
                    }));
            } else if (h.kind == KIND_UNI) {
                if (h.spacingOrFee <= 0) revert BadRoute();
                _ensureAllowance(h.tokenIn, h.target, amt);
                amt = IUniRouter02(h.target).exactInputSingle(
                    IUniRouter02.ExactInputSingleParams({
                        tokenIn: h.tokenIn, tokenOut: h.tokenOut,
                        fee: uint24(int24(h.spacingOrFee)),
                        recipient: address(this),
                        amountIn: amt, amountOutMinimum: 0,
                        sqrtPriceLimitX96: 0
                    }));
            } else {
                revert BadRoute();
            }
        }
        amountBack = amt;

        uint256 end = IERC20(startToken).balanceOf(address(this));
        if (end < start + minProfit) revert NoProfit(end, start + minProfit);
        emit Arb(startToken, n, amountIn, amountBack, int256(end) - int256(start));
    }

    function _v2Swap(Hop calldata h, uint256 amountIn) internal returns (uint256 out) {
        IV2PairLike pair = IV2PairLike(h.target);
        out = pair.getAmountOut(amountIn, h.tokenIn);
        IERC20(h.tokenIn).safeTransfer(h.target, amountIn);
        (uint256 out0, uint256 out1) = h.tokenIn == pair.token0()
            ? (uint256(0), out) : (out, uint256(0));
        pair.swap(out0, out1, address(this), "");
    }

    /// @dev Routers pull inputs from this contract; grant max once per
    ///      (token, router) so new lanes need no ops step. Targets are
    ///      owner-allowlisted, so max approval never reaches an unvetted
    ///      contract.
    function _ensureAllowance(address token, address spender, uint256 amt) internal {
        if (IERC20(token).allowance(address(this), spender) < amt) {
            IERC20(token).forceApprove(spender, type(uint256).max);
        }
    }

    // ---------- ops ----------

    /// @dev De-listing a venue does NOT touch ERC20 allowances previously
    ///      granted by _ensureAllowance — a real kill switch is
    ///      setVenue(target, false) PLUS revoke(token, target) for every
    ///      token that ever routed through it.
    function setVenue(address target, bool allowed) external {
        if (msg.sender != owner) revert NotOwner();
        if (target == address(0)) revert ZeroAddress();
        allowedTarget[target] = allowed;
        emit VenueSet(target, allowed);
    }

    /// @notice Zero out a venue's allowance for one token. Pairs with
    ///         setVenue(false) to fully sever a compromised venue.
    function revoke(address token, address target) external {
        if (msg.sender != owner) revert NotOwner();
        IERC20(token).forceApprove(target, 0);
        emit Revoked(token, target);
    }

    function withdraw(address token, address to, uint256 amount) external {
        if (msg.sender != owner) revert NotOwner();
        IERC20(token).safeTransfer(to, amount);
        emit Withdrawn(token, to, amount);
    }

    function setBot(address _bot) external {
        if (msg.sender != owner) revert NotOwner();
        if (_bot == address(0)) revert ZeroAddress();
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
