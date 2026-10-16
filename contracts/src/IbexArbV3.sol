// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

interface ISlipRouter3 {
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

interface IUniRouter3 {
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

interface IV2PairAero {
    function token0() external view returns (address);
    function getAmountOut(uint256 amountIn, address tokenIn)
        external view returns (uint256);
    function swap(uint256 amount0Out, uint256 amount1Out, address to,
                  bytes calldata data) external;
}

interface IV2PairCanonical {
    function token0() external view returns (address);
    function getReserves() external view
        returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast);
    function swap(uint256 amount0Out, uint256 amount1Out, address to,
                  bytes calldata data) external;
}

interface IPoolManagerMin {
    struct PoolKey {
        address currency0;
        address currency1;
        uint24 fee;
        int24 tickSpacing;
        address hooks;
    }
    struct SwapParams {
        bool zeroForOne;
        int256 amountSpecified;   // negative = exact input (v4 convention)
        uint160 sqrtPriceLimitX96;
    }
    function unlock(bytes calldata data) external returns (bytes memory);
    function swap(PoolKey memory key, SwapParams memory params, bytes calldata hookData)
        external returns (int256 delta);   // BalanceDelta: amount0 in upper 128 bits
    function sync(address currency) external;
    function settle() external payable returns (uint256);
    function take(address currency, address to, uint256 amount) external;
}

interface IWETH9Min {
    function deposit() external payable;
    function withdraw(uint256) external;
}

/// @title IbexArbV3 — atomic route arbitrage across five venue kinds
/// @notice v2's calldata-route executor plus Uniswap v4 (HOOKLESS pools only,
///         native-ETH currencies bridged through WETH in-contract) and
///         canonical UniswapV2 pairs. Same invariant: the whole loop reverts
///         unless the start-token balance grows by at least minProfit — no
///         partial-leg state, ever. Same trust shape: owner funds/withdraws
///         and manages the venue allowlist; only the bot fires.
/// @dev Hooked v4 pools are rejected on-chain (hooks run arbitrary code
///      inside OUR swap; nothing calldata-supplied may reach one). The v4
///      unlock callback only executes while this contract itself holds the
///      unlock — a stray callback from anyone, including the real
///      PoolManager outside our flow, reverts.
contract IbexArbV3 {
    using SafeERC20 for IERC20;

    uint8 public constant KIND_V2 = 0;    // up. (Aerodrome-style) V2 pair, direct
    uint8 public constant KIND_SLIP = 1;  // up. Slipstream CL via router
    uint8 public constant KIND_UNI = 2;   // canonical Uni V3 via SwapRouter02
    uint8 public constant KIND_V2C = 3;   // canonical UniswapV2 pair, direct (0.3%)
    uint8 public constant KIND_V4 = 4;    // Uniswap v4 PoolManager, hookless only

    uint160 internal constant MIN_SQRT_PRICE = 4295128739;
    uint160 internal constant MAX_SQRT_PRICE =
        1461446703485210103287273052203988822378723970342;

    struct Hop {
        uint8 kind;
        address target;        // pair (V2/V2C) / router (SLIP/UNI) / PoolManager (V4)
        address tokenIn;
        address tokenOut;
        int24 spacingOrFee;    // tickSpacing (SLIP) / fee tier (UNI); unused otherwise
        bytes extra;           // V4: abi.encode(PoolKey); empty otherwise
    }

    address public owner;
    address public pendingOwner;
    address public bot;
    IWETH9Min public immutable weth;
    mapping(address => bool) public allowedTarget;

    uint256 public constant MAX_HOPS = 5;

    // v4 unlock re-entrancy scoping
    address private _unlockingPm;

    event Arb(address indexed startToken, uint256 hops, uint256 amountIn,
              uint256 amountOut, int256 profit);
    event VenueSet(address target, bool allowed);
    event Revoked(address token, address target);
    event Withdrawn(address token, address to, uint256 amount);

    error NotOwner();
    error NotBot();
    error ZeroAddress();
    error BadRoute();
    error HookedPool();
    error BadPoolKey();
    error TargetNotAllowed(address target);
    error NoProfit(uint256 amountBack, uint256 required);
    error UnexpectedCallback();
    error EthTransferFailed();

    constructor(address _bot, address _weth) {
        if (_bot == address(0) || _weth == address(0)) revert ZeroAddress();
        owner = msg.sender;
        bot = _bot;
        weth = IWETH9Min(_weth);
    }

    // WETH.withdraw and PoolManager.take pay native ETH here
    receive() external payable {}

    /// @notice Execute a swap loop. Must start and end on the same token and
    ///         chain tokenOut -> tokenIn between hops.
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
                amt = ISlipRouter3(h.target).exactInputSingle(
                    ISlipRouter3.ExactInputSingleParams({
                        tokenIn: h.tokenIn, tokenOut: h.tokenOut,
                        tickSpacing: h.spacingOrFee,
                        recipient: address(this), deadline: block.timestamp,
                        amountIn: amt, amountOutMinimum: 0,   // profit check is global
                        sqrtPriceLimitX96: 0
                    }));
            } else if (h.kind == KIND_UNI) {
                if (h.spacingOrFee <= 0) revert BadRoute();
                _ensureAllowance(h.tokenIn, h.target, amt);
                amt = IUniRouter3(h.target).exactInputSingle(
                    IUniRouter3.ExactInputSingleParams({
                        tokenIn: h.tokenIn, tokenOut: h.tokenOut,
                        fee: uint24(int24(h.spacingOrFee)),
                        recipient: address(this),
                        amountIn: amt, amountOutMinimum: 0,
                        sqrtPriceLimitX96: 0
                    }));
            } else if (h.kind == KIND_V2C) {
                amt = _v2cSwap(h, amt);
            } else if (h.kind == KIND_V4) {
                amt = _v4Swap(h, amt);
            } else {
                revert BadRoute();
            }
        }
        amountBack = amt;

        uint256 end = IERC20(startToken).balanceOf(address(this));
        if (end < start + minProfit) revert NoProfit(end, start + minProfit);
        emit Arb(startToken, n, amountIn, amountBack, int256(end) - int256(start));
    }

    // ---------- venue implementations ----------

    /// @dev Both pair kinds are quoted from the amount the pair ACTUALLY
    ///      receives, not the amount sent. Tokens that skim a percentage on
    ///      transfer (NET on this chain takes 5%) otherwise make every quote
    ///      an over-ask that the pair's own product check rejects. The
    ///      returned amount is likewise measured from our own balance, so a
    ///      skimming output token cannot overstate what the next hop has.
    function _v2Swap(Hop calldata h, uint256 amountIn) internal returns (uint256 out) {
        IV2PairAero pair = IV2PairAero(h.target);
        uint256 pairBefore = IERC20(h.tokenIn).balanceOf(h.target);
        IERC20(h.tokenIn).safeTransfer(h.target, amountIn);
        uint256 received = IERC20(h.tokenIn).balanceOf(h.target) - pairBefore;
        uint256 quoted = pair.getAmountOut(received, h.tokenIn);
        uint256 selfBefore = IERC20(h.tokenOut).balanceOf(address(this));
        (uint256 out0, uint256 out1) = h.tokenIn == pair.token0()
            ? (uint256(0), quoted) : (quoted, uint256(0));
        pair.swap(out0, out1, address(this), "");
        out = IERC20(h.tokenOut).balanceOf(address(this)) - selfBefore;
    }

    /// @dev canonical UniswapV2 x*y=k with the fixed 0.3% fee (997/1000)
    function _v2cSwap(Hop calldata h, uint256 amountIn) internal returns (uint256 out) {
        IV2PairCanonical pair = IV2PairCanonical(h.target);
        (uint112 r0, uint112 r1, ) = pair.getReserves();
        bool inIsToken0 = h.tokenIn == pair.token0();
        (uint256 rIn, uint256 rOut) = inIsToken0 ? (uint256(r0), uint256(r1))
                                                 : (uint256(r1), uint256(r0));
        uint256 pairBefore = IERC20(h.tokenIn).balanceOf(h.target);
        IERC20(h.tokenIn).safeTransfer(h.target, amountIn);
        uint256 received = IERC20(h.tokenIn).balanceOf(h.target) - pairBefore;
        uint256 aInFee = received * 997;
        uint256 quoted = (aInFee * rOut) / (rIn * 1000 + aInFee);
        uint256 selfBefore = IERC20(h.tokenOut).balanceOf(address(this));
        (uint256 out0, uint256 out1) = inIsToken0 ? (uint256(0), quoted) : (quoted, uint256(0));
        pair.swap(out0, out1, address(this), "");
        out = IERC20(h.tokenOut).balanceOf(address(this)) - selfBefore;
    }

    /// @dev Uniswap v4 single-pool exact-in swap through the PoolManager's
    ///      unlock/flash-accounting flow. Hookless pools only. A native-ETH
    ///      currency (address(0)) is bridged from/to WETH inside this hop so
    ///      routes stay ERC20-denominated end to end.
    function _v4Swap(Hop calldata h, uint256 amountIn) internal returns (uint256 out) {
        IPoolManagerMin.PoolKey memory key =
            abi.decode(h.extra, (IPoolManagerMin.PoolKey));
        if (key.hooks != address(0)) revert HookedPool();

        // resolve hop tokens to pool currencies (WETH stands in for native)
        address cIn = _asCurrency(h.tokenIn, key);
        address cOut = _asCurrency(h.tokenOut, key);
        bool zeroForOne;
        if (cIn == key.currency0 && cOut == key.currency1) zeroForOne = true;
        else if (cIn == key.currency1 && cOut == key.currency0) zeroForOne = false;
        else revert BadPoolKey();

        // Native sides are held as WETH between hops. Baseline the balance so
        // everything the pool hands back — the output leg AND any input the
        // pool did not consume on a partial fill — is rewrapped afterwards,
        // rather than accumulating as native ETH the route cannot see.
        bool nativeLeg = cIn == address(0) || cOut == address(0);
        uint256 ethBaseline = address(this).balance;
        if (cIn == address(0)) weth.withdraw(amountIn);   // pay leg in native

        _unlockingPm = h.target;
        bytes memory res = IPoolManagerMin(h.target).unlock(
            abi.encode(key, zeroForOne, amountIn));
        _unlockingPm = address(0);
        out = abi.decode(res, (uint256));

        if (nativeLeg) {
            uint256 bal = address(this).balance;
            if (bal > ethBaseline) weth.deposit{value: bal - ethBaseline}();
        }
    }

    /// @dev only reachable while OUR _v4Swap holds the unlock on that manager
    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != _unlockingPm || msg.sender == address(0))
            revert UnexpectedCallback();
        (IPoolManagerMin.PoolKey memory key, bool zeroForOne, uint256 amountIn) =
            abi.decode(data, (IPoolManagerMin.PoolKey, bool, uint256));
        IPoolManagerMin pm = IPoolManagerMin(msg.sender);

        int256 delta = pm.swap(key, IPoolManagerMin.SwapParams({
            zeroForOne: zeroForOne,
            amountSpecified: -int256(amountIn),
            sqrtPriceLimitX96: zeroForOne ? MIN_SQRT_PRICE + 1 : MAX_SQRT_PRICE - 1
        }), "");

        int128 a0 = int128(delta >> 128);
        int128 a1 = int128(delta);
        (address cIn, int128 dIn, address cOut, int128 dOut) = zeroForOne
            ? (key.currency0, a0, key.currency1, a1)
            : (key.currency1, a1, key.currency0, a0);
        if (dIn > 0 || dOut < 0) revert BadPoolKey();   // sanity: we pay in, get out

        uint256 owe = uint256(uint128(-dIn));
        if (cIn == address(0)) {
            pm.settle{value: owe}();
        } else {
            pm.sync(cIn);
            IERC20(cIn).safeTransfer(address(pm), owe);
            pm.settle();
        }
        uint256 gain = uint256(uint128(dOut));
        pm.take(cOut, address(this), gain);
        return abi.encode(gain);
    }

    function _asCurrency(address token, IPoolManagerMin.PoolKey memory key)
        internal view returns (address)
    {
        // a native-currency pool side (address(0)) is represented by WETH in
        // the route; anything else must match a pool currency exactly
        if (token == address(weth) &&
            (key.currency0 == address(0) &&
             key.currency1 != address(weth))) return address(0);
        return token;
    }

    /// @dev routers pull inputs from this contract; grant max once per
    ///      (token, router). Targets are owner-allowlisted, so max approval
    ///      never reaches an unvetted contract.
    function _ensureAllowance(address token, address spender, uint256 amt) internal {
        if (IERC20(token).allowance(address(this), spender) < amt) {
            IERC20(token).forceApprove(spender, type(uint256).max);
        }
    }

    // ---------- ops ----------

    /// @dev de-listing does NOT touch ERC20 allowances — a real kill switch
    ///      is setVenue(target, false) PLUS revoke(token, target)
    function setVenue(address target, bool allowed) external {
        if (msg.sender != owner) revert NotOwner();
        if (target == address(0)) revert ZeroAddress();
        allowedTarget[target] = allowed;
        emit VenueSet(target, allowed);
    }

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

    /// @notice Move native ETH out. receive() is open (WETH unwrap and the
    ///         pool manager both pay in native), so the balance needs an exit
    ///         that IERC20.safeTransfer cannot provide.
    function withdrawETH(address to, uint256 amount) external {
        if (msg.sender != owner) revert NotOwner();
        if (to == address(0)) revert ZeroAddress();
        (bool ok, ) = to.call{value: amount}("");
        if (!ok) revert EthTransferFailed();
        emit Withdrawn(address(0), to, amount);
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
