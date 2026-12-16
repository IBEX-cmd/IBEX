// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import "../../src/v4/IbexZapV4.sol";
import "../../src/v2/libraries/LibSqrtPrice.sol";
import { MockArbSys } from "./Observer.t.sol";
import { TaxedToken } from "./TaxedToken.t.sol";

interface IQuoterZ {
    struct Params { PoolKey poolKey; bool zeroForOne; uint128 exactAmount; bytes hookData; }
    function quoteExactInputSingle(Params memory params) external returns (uint256 amountOut, uint256 gasEstimate);
    function poolManager() external view returns (address);
}

interface IPoolManagerZ is IPoolManagerZap {
    struct MLP { int24 tickLower; int24 tickUpper; int256 liquidityDelta; bytes32 salt; }
    function initialize(PoolKey memory key, uint160 sqrtPriceX96) external returns (int24 tick);
    function modifyLiquidity(PoolKey memory key, MLP memory params, bytes calldata hookData) external returns (int256, int256);
    function extsload(bytes32 slot) external view returns (bytes32);
}

/// puts liquidity into a pool, straight through the PoolManager
contract LpZ {
    IPoolManagerZ immutable pm;
    constructor(address _pm) { pm = IPoolManagerZ(_pm); }
    receive() external payable {}
    function add(PoolKey memory key, int24 lower, int24 upper, int256 liquidity) external {
        pm.unlock(abi.encode(key, lower, upper, liquidity));
    }
    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        (PoolKey memory key, int24 lower, int24 upper, int256 liquidity) = abi.decode(data, (PoolKey, int24, int24, int256));
        (int256 delta, ) = pm.modifyLiquidity(key, IPoolManagerZ.MLP(lower, upper, liquidity, 0), "");
        _pay(key.currency0, int128(delta >> 128));
        _pay(key.currency1, int128(delta));
        return "";
    }
    function _pay(address c, int128 d) internal {
        if (d >= 0) return;
        uint256 owed = uint256(uint128(-d));
        pm.sync(c);
        if (c == address(0)) { pm.settle{value: owed}(); return; }
        IERC20(c).transfer(address(pm), owed);
        pm.settle();
    }
}

/// A hook that may do anything the four swap permissions allow (0xCC in its address): what it does is set by `mode`.
contract SwapHook {
    IPoolManagerZ immutable pm;
    uint8 public mode;      // 0 nothing; 1 takes `amount` of the input; 2 pays `amount` of the input itself;
                            // 3 takes `amount` of the output; 4 comes back into the zap; 5 asks who is swapping;
                            // 6 leaves USDG synced; 7 sends the zap tokens and ETH; 8 reverts; 9 a fee of `amount`
    uint256 public amount;
    address public weth;
    address public seen;
    bool public cameBack;

    constructor(address _pm) { pm = IPoolManagerZ(_pm); }
    receive() external payable {}
    function set(uint8 _mode, uint256 _amount, address _weth) external { mode = _mode; amount = _amount; weth = _weth; }

    function beforeSwap(address sender, PoolKey calldata key, IPoolManagerZap.SwapParams calldata p, bytes calldata)
        external returns (bytes4, int256, uint24)
    {
        address cIn = p.zeroForOne ? key.currency0 : key.currency1;
        int256 delta;
        uint24 fee;
        if (mode == 1) { pm.take(cIn, address(this), amount); delta = int256(amount) << 128; }
        if (mode == 2) {
            pm.sync(cIn);
            if (cIn == address(0)) pm.settle{value: amount}();
            else { IERC20(cIn).transfer(address(pm), amount); pm.settle(); }
            delta = -int256(amount) << 128;
        }
        if (mode == 4) _comeBack(sender, key, p.zeroForOne);
        if (mode == 5) seen = IbexZapV4(payable(sender)).msgSender();
        if (mode == 8) revert("not today");
        if (mode == 9) fee = uint24(amount) | 0x400000;
        return (this.beforeSwap.selector, delta, fee);
    }

    function afterSwap(address sender, PoolKey calldata key, IPoolManagerZap.SwapParams calldata p, int256, bytes calldata)
        external returns (bytes4, int128)
    {
        int128 took;
        if (mode == 3) { pm.take(p.zeroForOne ? key.currency1 : key.currency0, address(this), amount); took = int128(int256(amount)); }
        if (mode == 4) _comeBack(sender, key, p.zeroForOne);
        if (mode == 6) pm.sync(key.currency1);
        if (mode == 7) {
            IERC20(weth).transfer(sender, amount);
            IERC20(key.currency1).transfer(sender, amount);
            new ForceEthZ{value: 1 ether}(payable(sender));
        }
        return (this.afterSwap.selector, took);
    }

    function _comeBack(address sender, PoolKey calldata key, bool zeroForOne) internal {
        IbexZapV4 z = IbexZapV4(payable(sender));
        IERC20(weth).approve(sender, type(uint256).max);
        IERC20(key.currency1).approve(sender, type(uint256).max);
        try z.zap(key, zeroForOne, 1000, 1000, 0, 0, block.timestamp) { cameBack = true; } catch {}
        try z.unlockCallback(abi.encode(key, zeroForOne, uint256(1000), uint160(0))) { cameBack = true; } catch {}
        (bool ok, ) = sender.call{value: 1}("");
        if (ok) cameBack = true;
    }
}

contract ForceEthZ { constructor(address payable to) payable { selfdestruct(to); } }

/// A token that calls back into the zap on every transfer, where no hook and no PoolManager lock is in the way.
contract CallingToken {
    uint8 public constant decimals = 18;
    uint256 public totalSupply = 1e30;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    address public target;
    bytes public data;
    uint256 public tries;
    bool public cameBack;
    bytes4 public answer;
    constructor() { balanceOf[msg.sender] = 1e30; }
    function aim(address _target, bytes calldata _data) external { target = _target; data = _data; }
    function approve(address s, uint256 v) external returns (bool) { allowance[msg.sender][s] = v; return true; }
    function transfer(address to, uint256 v) external returns (bool) { _move(msg.sender, to, v); return true; }
    function transferFrom(address from, address to, uint256 v) external returns (bool) {
        allowance[from][msg.sender] -= v;
        _move(from, to, v);
        return true;
    }
    function _move(address from, address to, uint256 v) internal {
        balanceOf[from] -= v;
        balanceOf[to] += v;
        if (target == address(0)) return;
        tries++;
        (bool ok, bytes memory why) = target.call(data);
        if (ok) cameBack = true; else answer = bytes4(why);
    }
}

/// Fork tests of V4's own zap against the live pools, the live PoolManager and Uniswap's live quoter
/// (docs/design_v4_zap.md, section 5).
contract IbexZapV4Test is Test {
    uint256 constant FORK_BLOCK = 139_283_000;

    address constant POOL_MANAGER = 0x8366a39CC670B4001A1121B8F6A443A643e40951;
    address constant QUOTER = 0x8Dc178eFB8111BB0973Dd9d722ebeFF267c98F94;
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address constant WETH = 0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73;
    address constant DIAMOND = 0xB5F57050a16FA7054FDf59b241F34Ac99b713369;
    // beforeSwap, afterSwap and both of their return deltas
    address constant HOOK = 0x7E570000000000000000000000000000000000cC;

    IPoolManagerZ constant pm = IPoolManagerZ(POOL_MANAGER);
    IbexZapV4 zap;
    SwapHook hook;
    LpZ lp;
    address user = address(0xA11CE);

    event Zapped(address indexed user, bytes32 indexed poolId, address tokenIn, uint256 received, uint256 swapped, uint256 gotOut);

    function setUp() public {
        vm.rollFork(FORK_BLOCK);
        // the ETH / USDG hook reads this chain's ArbSys, which Foundry does not have
        vm.etch(address(0x64), address(new MockArbSys()).code);
        MockArbSys(address(0x64)).set(FORK_BLOCK);
        zap = new IbexZapV4(POOL_MANAGER, WETH);
        deployCodeTo("IbexZapV4.t.sol:SwapHook", abi.encode(POOL_MANAGER), HOOK);
        hook = SwapHook(payable(HOOK));
        lp = new LpZ(POOL_MANAGER);
        deal(USDG, user, 1_000_000e6);
        vm.deal(user, 1_000 ether);
        vm.prank(user);
        IWETHZap(WETH).deposit{value: 900 ether}();
        _approve(user, USDG);
        _approve(user, WETH);
    }

    // ---------------------------------------------------------------- helpers

    function _approve(address who, address token) internal { vm.prank(who); IERC20(token).approve(address(zap), type(uint256).max); }
    function _bal(address t, address a) internal view returns (uint256) { return IERC20(t).balanceOf(a); }
    function _held(address c) internal pure returns (address) { return c == address(0) ? WETH : c; }

    /// the six live pools: plain, plain community, native, native with a hook, community with a hook, observed
    function _live(uint256 i) internal pure returns (PoolKey memory) {
        if (i == 0) return PoolKey(0x39dBED3a2bd333467115dE45665cC57F813C4571, USDG, 3000, 60, address(0));            // PONS
        if (i == 1) return PoolKey(0x117cc2133c37B721F49dE2A7a74833232B3B4C0C, USDG, 500, 5, address(0));              // SPY
        if (i == 2) return PoolKey(address(0), USDG, 500, 10, address(0));
        if (i == 3) return PoolKey(address(0), USDG, 0x800000, 1, 0x987E330F00B79864a07FE81dFaC344D0078ABCC0);
        if (i == 4) return PoolKey(0x322F0929c4625eD5bAd873c95208D54E1c003b2d, USDG, 0x800000, 10, 0x67D86050d22D574Df046F3D90F722045F714e080); // TSLA
        return PoolKey(0x05a3d1Cd21d0C88145E82600E62e7E496e0F222B, USDG, 1000, 10, address(0));                        // AMC
    }

    function _sqrt(PoolKey memory key) internal view returns (uint160) {
        return uint160(uint256(pm.extsload(keccak256(abi.encode(keccak256(abi.encode(key)), uint256(6))))));
    }

    function _quote(PoolKey memory key, bool zeroForOne, uint256 amount) internal returns (uint256 out) {
        vm.prank(user);
        (out, ) = IQuoterZ(QUOTER).quoteExactInputSingle(IQuoterZ.Params(key, zeroForOne, uint128(amount), ""));
    }

    function _zap(PoolKey memory key, bool zeroForOne, uint256 amountIn, uint256 swapAmount, uint256 minOut) internal returns (uint256, uint256) {
        vm.prank(user);
        return zap.zap(key, zeroForOne, amountIn, swapAmount, minOut, 0, block.timestamp);
    }

    /// a pool of the test's own at the live price, with liquidity over a wide range
    function _own(address currency0, uint24 fee) internal returns (PoolKey memory key) {
        key = PoolKey(currency0, USDG, fee, 60, HOOK);
        pm.initialize(key, _sqrt(_live(2)));
        vm.deal(address(lp), 200 ether);
        deal(USDG, address(lp), 1_000_000e6);
        if (currency0 != address(0)) { vm.prank(user); IERC20(WETH).transfer(address(lp), 100 ether); }
        int24 tick = LibSqrtPriceTick.at(_sqrt(key)) / 60 * 60;
        lp.add(key, tick - 6000, tick + 6000, 1e16);
        // what the hook spends of its own in some modes
        vm.deal(HOOK, 100 ether);
        deal(USDG, HOOK, 1_000_000e6);
        vm.prank(user);
        IERC20(WETH).transfer(HOOK, 10 ether);
    }

    function _nothingLeft(PoolKey memory key) internal view {
        assertEq(_bal(_held(key.currency0), address(zap)), 0, "token0 left in the zap");
        assertEq(_bal(key.currency1, address(zap)), 0, "token1 left in the zap");
        assertEq(address(zap).balance, 0, "ETH left in the zap");
        assertEq(zap.msgSender(), address(0), "still locked");
    }

    // ---------------------------------------------------------------- the live pools

    /// Both directions on every kind of pool IBEX has: the fill is the quoter's figure, the rest comes back, nothing stays.
    function test_livePools_bothWays_fillIsTheQuote() public {
        assertEq(IQuoterZ(QUOTER).poolManager(), POOL_MANAGER);
        for (uint256 i; i < 6; ++i) {
            PoolKey memory key = _live(i);
            address t0 = _held(key.currency0);
            _approve(user, t0);
            uint256 q = _quote(key, false, 20e6);
            uint256 b0 = _bal(t0, user);
            uint256 b1 = _bal(USDG, user);
            vm.expectEmit(address(zap));
            emit Zapped(user, keccak256(abi.encode(key)), USDG, 30e6, 20e6, q);
            (uint256 kept, uint256 got) = _zap(key, false, 30e6, 20e6, q);
            assertEq(got, q, "bought the quote");
            assertEq(kept, 10e6, "the unsold part came back");
            assertEq(_bal(t0, user) - b0, q);
            assertEq(b1 - _bal(USDG, user), 20e6);
            _nothingLeft(key);

            q = _quote(key, true, got);
            b0 = _bal(t0, user);
            b1 = _bal(USDG, user);
            (kept, got) = _zap(key, true, got, got, q);
            assertEq(kept, 0);
            assertEq(got, q, "sold at the quote");
            assertEq(_bal(USDG, user) - b1, q);
            _nothingLeft(key);
        }
    }

    function test_undersold_everythingUndone() public {
        PoolKey memory key = _live(0);
        uint256 q = _quote(key, false, 100e6);
        uint256 b = _bal(USDG, user);
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(IbexZapV4.Undersold.selector, q, q + 1));
        zap.zap(key, false, 100e6, 100e6, q + 1, 0, block.timestamp);
        assertEq(_bal(USDG, user), b);
        _nothingLeft(key);
    }

    /// The price limit: reached, nothing at all is sold; not reached, it changes nothing.
    function test_priceLimit() public {
        PoolKey memory key = _live(2);
        uint160 now_ = _sqrt(key);
        // selling currency1 pushes the price up
        uint160 near = uint160(uint256(now_) * 100_001 / 100_000);
        uint256 b = _bal(USDG, user);
        vm.prank(user);
        vm.expectPartialRevert(IbexZapV4.PartialFill.selector);
        zap.zap(key, false, 1_000e6, 1_000e6, 0, near, block.timestamp);
        assertEq(_bal(USDG, user), b);
        assertEq(_sqrt(key), now_, "the pool did not move");
        uint256 q = _quote(key, false, 1e6);
        vm.prank(user);
        (, uint256 got) = zap.zap(key, false, 1e6, 1e6, q, uint160(uint256(now_) * 101 / 100), block.timestamp);
        assertEq(got, q);
    }

    /// A pool that runs dry sells nothing either.
    function test_poolRunsDry() public {
        PoolKey memory key = _own(WETH, 3000);
        deal(USDG, user, 1e15);
        vm.prank(user);
        vm.expectPartialRevert(IbexZapV4.PartialFill.selector);
        zap.zap(key, false, 1e15, 1e15, 0, 0, block.timestamp);
        assertEq(_bal(USDG, user), 1e15);
    }

    // ---------------------------------------------------------------- what is refused at the door

    function test_refusals() public {
        vm.expectRevert(IbexZapV4.BadKey.selector);
        new IbexZapV4(address(0xdead), WETH);
        vm.expectRevert(IbexZapV4.BadKey.selector);
        new IbexZapV4(POOL_MANAGER, address(0xdead));
        PoolKey memory key = _live(2);
        vm.startPrank(user);
        vm.expectRevert(IbexZapV4.Expired.selector);
        zap.zap(key, false, 1e6, 1e6, 0, 0, block.timestamp - 1);
        vm.expectRevert(IbexZapV4.NothingIn.selector);
        zap.zap(key, false, 0, 0, 0, 0, block.timestamp);
        vm.expectRevert(IbexZapV4.BadSwapAmount.selector);
        zap.zap(key, false, 1e6, 0, 0, 0, block.timestamp);
        vm.expectRevert(IbexZapV4.BadSwapAmount.selector);
        zap.zap(key, false, 1e6, 1e6 + 1, 0, 0, block.timestamp);
        vm.expectRevert(IbexZapV4.BadSwapAmount.selector);
        zap.zap(key, false, type(uint256).max, uint256(uint128(type(int128).max)) + 1, 0, 0, block.timestamp);
        // native ETH against WETH, unsorted, the same token twice
        vm.expectRevert(IbexZapV4.BadKey.selector);
        zap.zap(PoolKey(address(0), WETH, 500, 10, address(0)), false, 1e6, 1e6, 0, 0, block.timestamp);
        vm.expectRevert(IbexZapV4.BadKey.selector);
        zap.zap(PoolKey(USDG, WETH, 500, 10, address(0)), false, 1e6, 1e6, 0, 0, block.timestamp);
        vm.expectRevert(IbexZapV4.BadKey.selector);
        zap.zap(PoolKey(USDG, USDG, 500, 10, address(0)), false, 1e6, 1e6, 0, 0, block.timestamp);
        // a pool that does not exist
        vm.expectRevert();
        zap.zap(PoolKey(WETH, USDG, 1234, 7, address(0)), false, 1e6, 1e6, 0, 0, block.timestamp);
        // the callback from a stranger, and from the PoolManager outside a call; ETH from a stranger
        vm.expectRevert(IbexZapV4.NotPoolManager.selector);
        zap.unlockCallback(abi.encode(key, false, uint256(1e6), uint160(0)));
        vm.expectRevert(IbexZapV4.NoEthHere.selector);
        payable(address(zap)).transfer(1);
        vm.stopPrank();
        vm.prank(POOL_MANAGER);
        vm.expectRevert(IbexZapV4.NotPoolManager.selector);
        zap.unlockCallback(abi.encode(key, false, uint256(1e6), uint160(0)));
    }

    /// Tokens and ETH somebody left here are nobody's: the next caller gets none of them and loses none to them.
    function test_strayBalances_untouched() public {
        vm.prank(user); IERC20(WETH).transfer(address(zap), 3 ether);
        vm.prank(user); IERC20(USDG).transfer(address(zap), 777e6);
        new ForceEthZ{value: 2 ether}(payable(address(zap)));
        PoolKey memory key = _live(2);
        for (uint256 d; d < 2; ++d) {
            bool sell0 = d == 1;
            uint256 amount = sell0 ? 0.01 ether : 25e6;
            uint256 q = _quote(key, sell0, amount);
            (uint256 kept, uint256 got) = _zap(key, sell0, 2 * amount, amount, q);
            assertEq(kept, amount);
            assertEq(got, q);
            assertEq(_bal(WETH, address(zap)), 3 ether);
            assertEq(_bal(USDG, address(zap)), 777e6);
            assertEq(address(zap).balance, 2 ether);
        }
    }

    /// The vault can be the caller (the planned V4 panic sell): nothing here asks for a wallet.
    function test_contractCaller() public {
        PoolKey memory key = _live(0);
        uint256 have = _bal(USDG, DIAMOND);
        deal(USDG, DIAMOND, have + 50e6);
        uint256 q = _quote(key, false, 50e6);
        vm.startPrank(DIAMOND);
        IERC20(USDG).approve(address(zap), 50e6);
        (, uint256 got) = zap.zap(key, false, 50e6, 50e6, q, 0, block.timestamp);
        vm.stopPrank();
        assertEq(got, q);
        assertEq(_bal(USDG, DIAMOND), have);
        assertEq(IERC20(USDG).allowance(DIAMOND, address(zap)), 0);
    }

    // ---------------------------------------------------------------- a token with a transfer cut

    function test_taxedToken_refused() public {
        TaxedToken tax = new TaxedToken();
        bool first = address(tax) < USDG;
        PoolKey memory key = first ? PoolKey(address(tax), USDG, 3000, 60, address(0)) : PoolKey(USDG, address(tax), 3000, 60, address(0));
        pm.initialize(key, LibSqrtPrice.sqrtPriceAtTick(0));
        deal(USDG, address(lp), 1_000e6);
        tax.transfer(address(lp), 1e20);
        lp.add(key, -600, 600, 1e9);
        tax.transfer(user, 1e20);
        tax.setTax(300);
        _approve(user, address(tax));
        vm.startPrank(user);
        vm.expectRevert(abi.encodeWithSelector(IbexZapV4.ShortArrival.selector, 970_000, 1_000_000));
        zap.zap(key, first, 1e6, 1e6, 0, 0, block.timestamp);
        // enough arrives, but the PoolManager is then paid short: it refuses, and everything is undone
        uint256 b = tax.balanceOf(user);
        vm.expectRevert();
        zap.zap(key, first, 2e6, 1e6, 0, 0, block.timestamp);
        vm.stopPrank();
        assertEq(tax.balanceOf(user), b);
    }

    // ---------------------------------------------------------------- a hook that does its worst

    function test_hook_takesOrPaysPartOfTheInput() public {
        for (uint256 n; n < 2; ++n) {
            PoolKey memory key = _own(n == 0 ? address(0) : WETH, 3000);
            for (uint8 mode = 1; mode <= 2; ++mode) {
                hook.set(mode, 3e6, WETH);
                uint256 q = _quote(key, false, 100e6);
                uint256 b = _bal(USDG, user);
                (, uint256 got) = _zap(key, false, 100e6, 100e6, q);
                assertEq(got, q);
                assertEq(b - _bal(USDG, user), 100e6, "the caller paid what he said");
                hook.set(mode, 0.003 ether, WETH);
                q = _quote(key, true, 0.1 ether);
                b = _bal(WETH, user);
                (, got) = _zap(key, true, 0.1 ether, 0.1 ether, q);
                assertEq(got, q);
                assertEq(b - _bal(WETH, user), 0.1 ether);
                _nothingLeft(key);
            }
        }
    }

    /// A cut of the output is held by `minOut`; a cut larger than the output is refused outright.
    function test_hook_takesTheOutput() public {
        PoolKey memory key = _own(address(0), 3000);
        hook.set(0, 0, WETH);
        uint256 fair = _quote(key, true, 1 ether);
        hook.set(3, fair / 50, WETH);
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(IbexZapV4.Undersold.selector, fair - fair / 50, fair * 99 / 100));
        zap.zap(key, true, 1 ether, 1 ether, fair * 99 / 100, 0, block.timestamp);
        hook.set(3, fair + 1, WETH);
        vm.prank(user);
        vm.expectRevert(IbexZapV4.BadDelta.selector);
        zap.zap(key, true, 1 ether, 1 ether, 0, 0, block.timestamp);
        _nothingLeft(key);
    }

    /// The hook raises its fee after the quote: the floor holds.
    function test_hook_raisesTheFeeAfterTheQuote() public {
        PoolKey memory key = _own(WETH, 0x800000);
        hook.set(9, 500, WETH);
        uint256 q = _quote(key, false, 100e6);
        hook.set(9, 50_000, WETH);
        vm.prank(user);
        vm.expectPartialRevert(IbexZapV4.Undersold.selector);
        zap.zap(key, false, 100e6, 100e6, q * 99 / 100, 0, block.timestamp);
    }

    function test_hook_cannotComeBackIn() public {
        PoolKey memory key = _own(address(0), 3000);
        hook.set(0, 0, WETH);
        uint256 q = _quote(key, true, 0.1 ether);
        hook.set(4, 0, WETH);
        (uint256 kept, uint256 got) = _zap(key, true, 0.2 ether, 0.1 ether, q);
        assertEq(kept, 0.1 ether);
        assertEq(got, q);
        assertFalse(hook.cameBack(), "a way back in");
        _nothingLeft(key);
    }

    /// The hook learns the same caller from the quoter and from us, and nobody once the call is over.
    function test_hook_asksWhoIsSwapping() public {
        PoolKey memory key = _own(WETH, 3000);
        hook.set(5, 0, WETH);
        _zap(key, false, 1e6, 1e6, 0);
        assertEq(hook.seen(), user);
        assertEq(zap.msgSender(), address(0));
    }

    /// A token left synced by the hook does not stop the payment, in ETH or in a token.
    function test_hook_leavesATokenSynced() public {
        for (uint256 n; n < 2; ++n) {
            PoolKey memory key = _own(n == 0 ? address(0) : WETH, 3000);
            hook.set(6, 0, WETH);
            (, uint256 got) = _zap(key, true, 0.1 ether, 0.1 ether, 1);
            assertGt(got, 0);
            (, got) = _zap(key, false, 100e6, 100e6, 1);
            assertGt(got, 0);
            _nothingLeft(key);
        }
    }

    /// What a hook sends here mid-swap goes to the caller; ETH forced in stays, and does not stop the next call.
    function test_hook_sendsTokensIn() public {
        PoolKey memory key = _own(address(0), 3000);
        hook.set(0, 0, WETH);
        uint256 q = _quote(key, false, 100e6);
        hook.set(7, 5e6, WETH);
        (uint256 kept, uint256 got) = _zap(key, false, 100e6, 100e6, q);
        assertEq(kept, 5e6);
        assertEq(got, q + 5e6);
        assertEq(address(zap).balance, 1 ether);
        hook.set(0, 0, WETH);
        _zap(key, true, 0.1 ether, 0.1 ether, 1);
        assertEq(address(zap).balance, 1 ether);
    }

    /// A token that calls back on every transfer, with a swap of its own that would go through: the lock refuses it.
    function test_token_cannotComeBackIn() public {
        CallingToken t = new CallingToken();
        bool first = address(t) < USDG;
        PoolKey memory key = first ? PoolKey(address(t), USDG, 3000, 60, address(0)) : PoolKey(USDG, address(t), 3000, 60, address(0));
        pm.initialize(key, LibSqrtPrice.sqrtPriceAtTick(0));
        deal(USDG, address(lp), 1_000e6);
        t.transfer(address(lp), 1e20);
        lp.add(key, -600, 600, 1e9);
        t.transfer(user, 1e20);
        _approve(user, address(t));
        deal(USDG, address(t), 100e6);
        vm.prank(address(t));
        IERC20(USDG).approve(address(zap), type(uint256).max);
        bytes memory again = abi.encodeCall(zap.zap, (_live(2), false, 1e6, 1e6, 0, 0, block.timestamp));
        // on its own the same call works, so a refusal below is the lock's
        vm.prank(address(t));
        (bool ok, ) = address(zap).call(again);
        assertTrue(ok);

        uint256 q = _quote(key, first, 1e6);
        t.aim(address(zap), again);
        (uint256 kept, uint256 got) = _zap(key, first, 3e6, 1e6, q);
        assertEq(kept, 2e6);
        assertEq(got, q);
        assertEq(t.tries(), 3, "pulled, paid to the pool, handed back");
        assertFalse(t.cameBack(), "a way back in");
        assertEq(t.answer(), IbexZapV4.Reentrancy.selector);
        assertEq(t.balanceOf(address(zap)), 0);
        _nothingLeft(key);
    }

    function test_hook_refuses() public {
        PoolKey memory key = _own(WETH, 3000);
        hook.set(8, 0, WETH);
        uint256 b = _bal(USDG, user);
        vm.prank(user);
        vm.expectRevert();
        zap.zap(key, false, 1e6, 1e6, 0, 0, block.timestamp);
        assertEq(_bal(USDG, user), b);
        _nothingLeft(key);
    }

    /// Whatever the pool, the side, the sizes and the hook: the zap ends with what it had, and the caller has paid
    /// at most `amountIn` and been paid at least `minOut`, or nothing has happened.
    function testFuzz_nothingStays(uint256 amount, uint256 part, uint256 cut, uint8 mode, bool sell0, bool native) public {
        PoolKey memory key = _own(native ? address(0) : WETH, 3000);
        vm.prank(user); IERC20(WETH).transfer(address(zap), 1 ether);
        vm.prank(user); IERC20(USDG).transfer(address(zap), 1e6);
        amount = sell0 ? bound(amount, 1, 50 ether) : bound(amount, 1, 100_000e6);
        part = bound(part, 1, amount);
        hook.set(uint8(bound(mode, 0, 6)), bound(cut, 0, part * 2), WETH);
        address tIn = sell0 ? WETH : USDG;
        address tOut = sell0 ? USDG : WETH;
        uint256 bIn = _bal(tIn, user);
        uint256 bOut = _bal(tOut, user);
        vm.prank(user);
        try zap.zap(key, sell0, amount, part, 1, 0, block.timestamp) returns (uint256 kept, uint256 got) {
            assertEq(kept, amount - part);
            assertEq(bIn - _bal(tIn, user), part);
            assertEq(_bal(tOut, user) - bOut, got);
            assertGe(got, 1);
        } catch {
            assertEq(_bal(tIn, user), bIn);
            assertEq(_bal(tOut, user), bOut);
        }
        assertEq(_bal(WETH, address(zap)), 1 ether);
        assertEq(_bal(USDG, address(zap)), 1e6);
        assertEq(address(zap).balance, 0);
        assertFalse(hook.cameBack());
        assertEq(zap.msgSender(), address(0));
    }
}

/// the tick of a price, by bisection: only the tests need it
library LibSqrtPriceTick {
    function at(uint160 sqrtP) internal pure returns (int24) {
        int24 lo = -887200;
        int24 hi = 887200;
        while (hi - lo > 1) {
            int24 mid = (lo + hi) / 2;
            if (LibSqrtPrice.sqrtPriceAtTick(mid) <= sqrtP) lo = mid; else hi = mid;
        }
        return lo;
    }
}
