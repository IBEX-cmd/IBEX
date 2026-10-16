// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

interface ISlipRouterZ {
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

interface IUniRouterZ {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }
    // SwapRouter02: no deadline field
    function exactInputSingle(ExactInputSingleParams calldata)
        external payable returns (uint256);
}

/// @title IbexZap — split one token into the pair a band needs
/// @notice Takes the token you actually hold, swaps the portion required to
///         match a target band's ratio, and hands both sides straight back to
///         you. The vault deposit is a separate call, so this contract is never
///         a step in anyone's custody: it holds your funds for the length of one
///         transaction and ends every call with a zero balance.
/// @dev The ratio itself is computed off-chain and passed in as `swapAmount`.
///      That is deliberate — the arithmetic needs no trust (getting it wrong
///      only leaves the vault refunding more leftovers), so putting it on-chain
///      would add bytecode and audit surface to protect nothing. What IS
///      enforced here is the part that matters, and it is enforced in this
///      contract rather than delegated to the router: the swap may spend no
///      more than `swapAmount`, must return at least `minOut`, may only route
///      through an owner-curated venue, and must leave nothing behind. The
///      router is therefore trusted with at most one slice for one swap — a
///      compromised venue cannot reach the rest of the caller's funds.
contract IbexZap {
    using SafeERC20 for IERC20;

    uint8 public constant KIND_SLIP = 1;   // up. Slipstream router
    uint8 public constant KIND_UNI = 2;    // canonical Uniswap V3 SwapRouter02

    address public owner;
    address public pendingOwner;
    mapping(address => bool) public allowedRouter;
    uint256 private _lock = 1; // reentrancy mutex (same pattern as IbexGasBank)

    event Zapped(address indexed user, address tokenIn, uint256 amountIn,
                 uint256 swapped, uint256 received);
    event RouterSet(address router, bool allowed);
    event Swept(address token, address to, uint256 amount);

    error NotOwner();
    error ZeroAddress();
    error BadKind();
    error NothingIn();
    error SwapTooLarge();
    error RouterNotAllowed(address router);
    error Residue(address token, uint256 amount);
    error Expired();
    error Overspent(uint256 spent, uint256 allowed);
    error Undersold(uint256 got, uint256 wanted);
    error Reentrancy();

    /// The sweeps hand back the contract's ENTIRE balance of each token, which
    /// is only correct while one zap runs at a time. A tokenIn with a transfer
    /// hook could otherwise reenter mid-transfer and sweep the outer caller's
    /// in-flight funds to itself. No such token is routed today; this closes
    /// the class.
    modifier nonReentrant() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor() {
        owner = msg.sender;
    }

    /// @notice Swap part of `tokenIn` into `tokenOut` and return both to you.
    /// @param swapAmount how much of amountIn to sell — computed off-chain from
    ///        the band's ratio; the rest is returned untouched
    /// @param minOut floor on what the swap must produce, your slippage control
    function zap(
        address tokenIn,
        address tokenOut,
        uint256 amountIn,
        uint256 swapAmount,
        uint8 kind,
        address router,
        int24 spacingOrFee,
        uint256 minOut,
        uint256 deadline
    ) external nonReentrant returns (uint256 keptIn, uint256 gotOut) {
        if (amountIn == 0) revert NothingIn();
        if (swapAmount > amountIn) revert SwapTooLarge();
        if (block.timestamp > deadline) revert Expired();
        if (!allowedRouter[router]) revert RouterNotAllowed(router);

        // Fee-on-transfer tokens exist on this chain, so trust the balance
        // delta rather than the requested amount.
        uint256 beforeIn = IERC20(tokenIn).balanceOf(address(this));
        IERC20(tokenIn).safeTransferFrom(msg.sender, address(this), amountIn);
        uint256 received = IERC20(tokenIn).balanceOf(address(this)) - beforeIn;
        if (received < swapAmount) swapAmount = received;   // FOT shortfall

        if (swapAmount > 0) {
            // Approve exactly this swap, never an open-ended allowance, and
            // measure what the router actually did rather than trusting its
            // return value. Between calls the standing allowance is zero.
            IERC20(tokenIn).forceApprove(router, swapAmount);
            uint256 inBefore = IERC20(tokenIn).balanceOf(address(this));
            uint256 outBefore = IERC20(tokenOut).balanceOf(address(this));
            if (kind == KIND_SLIP) {
                ISlipRouterZ(router).exactInputSingle(
                    ISlipRouterZ.ExactInputSingleParams({
                        tokenIn: tokenIn, tokenOut: tokenOut,
                        tickSpacing: spacingOrFee, recipient: address(this),
                        deadline: deadline, amountIn: swapAmount,
                        amountOutMinimum: minOut, sqrtPriceLimitX96: 0
                    }));
            } else if (kind == KIND_UNI) {
                if (spacingOrFee <= 0) revert BadKind();
                IUniRouterZ(router).exactInputSingle(
                    IUniRouterZ.ExactInputSingleParams({
                        tokenIn: tokenIn, tokenOut: tokenOut,
                        fee: uint24(int24(spacingOrFee)), recipient: address(this),
                        amountIn: swapAmount, amountOutMinimum: minOut,
                        sqrtPriceLimitX96: 0
                    }));
            } else {
                revert BadKind();
            }
            // Only the measured deltas are trusted; the router's own return
            // value is discarded. `spent` cannot exceed the exact approval
            // above for a well-behaved token — the check is belt and braces.
            uint256 spent = inBefore - IERC20(tokenIn).balanceOf(address(this));
            gotOut = IERC20(tokenOut).balanceOf(address(this)) - outBefore;
            if (spent > swapAmount) revert Overspent(spent, swapAmount);
            if (gotOut < minOut) revert Undersold(gotOut, minOut);
            IERC20(tokenIn).forceApprove(router, 0);
        }

        // Hand everything back and prove nothing stayed behind. These sweeps
        // are the contract's whole safety story: it must end each call empty.
        keptIn = _sweep(tokenIn, msg.sender);
        _sweep(tokenOut, msg.sender);

        emit Zapped(msg.sender, tokenIn, received, swapAmount, gotOut);
    }

    function _sweep(address token, address to) internal returns (uint256 amount) {
        amount = IERC20(token).balanceOf(address(this));
        if (amount > 0) IERC20(token).safeTransfer(to, amount);
        uint256 left = IERC20(token).balanceOf(address(this));
        if (left != 0) revert Residue(token, left);
    }

    // ---------- ops ----------

    function setRouter(address router, bool allowed) external {
        if (msg.sender != owner) revert NotOwner();
        if (router == address(0)) revert ZeroAddress();
        allowedRouter[router] = allowed;
        emit RouterSet(router, allowed);
    }

    /// @notice Recover dust. The contract ends every zap empty, so anything
    ///         here is a stray transfer, never a user's in-flight funds.
    function sweepDust(address token, address to) external {
        if (msg.sender != owner) revert NotOwner();
        if (to == address(0)) revert ZeroAddress();
        uint256 amount = IERC20(token).balanceOf(address(this));
        if (amount > 0) IERC20(token).safeTransfer(to, amount);
        emit Swept(token, to, amount);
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
