// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import "../../src/v4/UniswapV4ObservedAdapter.sol";
import "../../src/v4/V4PoolObserver.sol";
import { IVaultT, IPermit2T, ShapeParamsT } from "./Adapter.t.sol";
import { IPoolManagerH, SwapperH, TestHook, SquareLib } from "./HookAdapter.t.sol";
import { MockArbSys, MockVault, MockGasBank } from "./Observer.t.sol";

/// a plain ERC20 that IBEX's price reference does not price
contract TestToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    uint256 public totalSupply;
    uint8 public constant decimals = 18;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    function approve(address spender, uint256 value) external returns (bool) {
        allowance[msg.sender][spender] = value;
        emit Approval(msg.sender, spender, value);
        return true;
    }

    function transfer(address to, uint256 value) external returns (bool) {
        _move(msg.sender, to, value);
        return true;
    }

    function transferFrom(address from, address to, uint256 value) external returns (bool) {
        uint256 a = allowance[from][msg.sender];
        if (a != type(uint256).max) {
            require(a >= value, "allowance");
            allowance[from][msg.sender] = a - value;
        }
        _move(from, to, value);
        return true;
    }

    function _move(address from, address to, uint256 value) internal {
        require(balanceOf[from] >= value, "balance");
        balanceOf[from] -= value;
        balanceOf[to] += value;
        emit Transfer(from, to, value);
    }
}

interface IPoolManagerL {
    struct ModifyLiquidityParams { int24 tickLower; int24 tickUpper; int256 liquidityDelta; bytes32 salt; }
    function unlock(bytes calldata data) external returns (bytes memory);
    function modifyLiquidity(PoolKey memory key, ModifyLiquidityParams memory params, bytes calldata hookData)
        external returns (int256 callerDelta, int256 feesAccrued);
}

/// somebody else's liquidity in a test pool, added straight through the PoolManager
contract OutsideLP {
    IPoolManagerL immutable pm;
    constructor(address _pm) { pm = IPoolManagerL(_pm); }
    receive() external payable {}

    function add(PoolKey memory key, int24 lower, int24 upper, int256 liquidity) external {
        pm.unlock(abi.encode(key, lower, upper, liquidity));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        (PoolKey memory key, int24 lower, int24 upper, int256 liquidity) = abi.decode(data, (PoolKey, int24, int24, int256));
        (int256 delta, ) = pm.modifyLiquidity(key, IPoolManagerL.ModifyLiquidityParams(lower, upper, liquidity, bytes32(0)), "");
        SquareLib.square(IPoolManagerH(address(pm)), key.currency0, int128(delta >> 128));
        SquareLib.square(IPoolManagerH(address(pm)), key.currency1, int128(delta));
        return "";
    }
}

/// pokeMany's signature with an empty body: what a call with that calldata costs before any work
contract GasProbe {
    function pokeMany(bytes32[] calldata) external {}
}

/// writes a transient word in one call and reads it in the next: 0 when each call is a transaction
contract TransientProbe {
    function set() external { assembly { tstore(0, 1) } }
    function get() external view returns (uint256 v) { assembly { v := tload(0) } }
}

interface IVaultO {
    function depositSingleSided(bytes32 poolId, address token, uint256 amount, uint24 rangeWidthBps,
        uint256 rebalanceDelay, bool autoSnuggleEnabled, bool autoCompoundEnabled, uint256 deadline, address ref)
        external returns (uint256 positionId);
    function setFeeExempt(address user, bool exempt) external;
    function authorizedKeepers(address keeper) external view returns (bool);
}

/// the V2 gas bank's bot setting (IbexGasBank)
interface IGasBankT {
    function owner() external view returns (address);
    function bot() external view returns (address);
    function setBot(address bot) external;
}

/// the V4 PositionManager's operator rights (ERC-721)
interface IOperatorsT {
    function isApprovedForAll(address owner, address operator) external view returns (bool);
}

/// A wallet that is a contract: several vault calls in one transaction, the moves the caps must
/// tell apart (Checker findings 1, 2 and 7 at 94d9507, and the known limit the merge test shows).
contract Batcher {
    function approve(address token, address spender) external {
        IERC20(token).approve(spender, type(uint256).max);
    }

    function deposit(address vault, bytes32 vid, uint256 a0, uint256 a1) external returns (uint256) {
        return IVaultT(vault).deposit(vid, a0, a1, 1000, 0, true, true, block.timestamp + 600, address(0));
    }

    function withdrawTwoAndDepositOnce(address vault, uint256 a, uint256 b, bytes32 vid, address t0, address t1)
        external returns (uint256)
    {
        uint256 b0 = IERC20(t0).balanceOf(address(this));
        uint256 b1 = IERC20(t1).balanceOf(address(this));
        IVaultT(vault).withdraw(a, false);
        IVaultT(vault).withdraw(b, false);
        uint256 got0 = IERC20(t0).balanceOf(address(this)) - b0;
        uint256 got1 = IERC20(t1).balanceOf(address(this)) - b1;
        return IVaultT(vault).deposit(vid, got0, got1, 1000, 0, true, true, block.timestamp + 600, address(0));
    }

    /// harvest a position's fees, then deposit `amount` of `token` alone
    function harvestThenDeposit(address vault, uint256 pid, bytes32 vid, address token, uint256 amount)
        external returns (uint256)
    {
        IVaultT(vault).harvest(pid);
        return IVaultO(vault).depositSingleSided(vid, token, amount, 1000, 0, true, true, block.timestamp + 600, address(0));
    }

    /// withdraw a position, then deposit what it paid as `pieces` positions
    function withdrawThenSplit(address vault, uint256 pid, bytes32 vid, address t0, address t1, uint256 pieces) external {
        uint256 b0 = IERC20(t0).balanceOf(address(this));
        uint256 b1 = IERC20(t1).balanceOf(address(this));
        IVaultT(vault).withdraw(pid, false);
        uint256 each0 = (IERC20(t0).balanceOf(address(this)) - b0) / pieces;
        uint256 each1 = (IERC20(t1).balanceOf(address(this)) - b1) / pieces;
        for (uint256 i; i < pieces; ++i) {
            IVaultT(vault).deposit(vid, each0, each1, 1000, 0, true, true, block.timestamp + 600, address(0));
        }
    }

    /// withdraw one position, then add what it paid to another
    function withdrawThenAdd(address vault, uint256 from, uint256 to, address t0, address t1) external {
        uint256 b0 = IERC20(t0).balanceOf(address(this));
        uint256 b1 = IERC20(t1).balanceOf(address(this));
        IVaultT(vault).withdraw(from, false);
        IVaultT(vault).increaseLiquidity(to, IERC20(t0).balanceOf(address(this)) - b0,
            IERC20(t1).balanceOf(address(this)) - b1, block.timestamp + 600);
    }

    /// two deposits in one transaction: two positions, as two users' operations in one bundle
    function depositTwo(address vault, bytes32 vid, uint256 a0, uint256 a1, uint256 b0, uint256 b1) external {
        IVaultT(vault).deposit(vid, a0, a1, 1000, 0, true, true, block.timestamp + 600, address(0));
        IVaultT(vault).deposit(vid, b0, b1, 1000, 0, true, true, block.timestamp + 600, address(0));
    }

    /// deposit, then add funds to that same position
    function depositThenAdd(address vault, bytes32 vid, uint256 a0, uint256 a1, uint256 b0, uint256 b1)
        external returns (uint256 pid)
    {
        pid = IVaultT(vault).deposit(vid, a0, a1, 1000, 0, true, true, block.timestamp + 600, address(0));
        IVaultT(vault).increaseLiquidity(pid, b0, b1, block.timestamp + 600);
    }
}

/// Fork tests of the third V4 adapter (UniswapV4ObservedAdapter), its facades, its caps and the
/// price observer, against the live chain, the live vault, the live price reference and the live
/// Uniswap V4 contracts (docs/design_v4_price_observer.md, section 9 step 3). The unpriced tokens
/// are test tokens placed at chosen addresses; the reader's rounds are simulated with the clock and
/// a mock of this chain's ArbSys (Foundry has none of its precompiles).
///
/// ISOLATED: every call the test makes is a transaction of its own. The caps tell new money from a
/// rebalance by what the adapter paid out in the same TRANSACTION (transient storage), and a forge
/// test is otherwise one transaction from end to end: every deposit after the first would count
/// together as one position. Isolation also makes each round's gas that of a transaction of its own.
/// forge-config: default.isolate = true
contract V4ObservedAdapterTest is Test {
    uint256 constant FORK_BLOCK = 129_690_000;

    address constant VAULT = 0xB5F57050a16FA7054FDf59b241F34Ac99b713369;
    address constant POOL_MANAGER = 0x8366a39CC670B4001A1121B8F6A443A643e40951;
    address constant POSITION_MANAGER = 0x58daec3116aae6D93017bAAea7749052E8a04fA7;
    address constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    address constant REFERENCE = 0x9BcE08EEb1f9dFf339F11D88153644A3D56A516d;
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address constant WETH = 0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73;
    address constant PONS = 0x39dBED3a2bd333467115dE45665cC57F813C4571;
    address constant GAS_BANK = 0x3fc7de6ae883B43543A7d73896E7EA9bBb0A9341;   // the diamond's keeper
    address constant FIRST_V4_ADAPTER = 0x7f546657Fde42e78D2cCD03BfbA0144852680A0A;
    // beforeAddLiquidity (bit 11) and afterAddLiquidity (bit 10)
    address constant HOOK = 0x7e57000000000000000000000000000000000c00;
    // two tokens nobody prices: UNP sorts above USDG and WETH, LOW below both
    address constant UNP = address(uint160(0xA0) << 152 | uint160(0xA1));
    address constant LOW = address(uint160(0xA10001));

    // the pools' starting ticks, mid-spacing: UNP and LOW at about 1.99 dollars
    int24 constant T_U = 269_430;       // USDG / UNP (UNP units per USDG unit)
    int24 constant T_L = -269_430;      // LOW / USDG (USDG units per LOW unit)
    // outside liquidity: about 100,000 dollars a side over +-100 spacings
    int256 constant L_DOLLAR = 2.7e17;
    int256 constant L_WETH = 4.9e21;

    bytes32 constant ID_U = keccak256("v4o:test-USDG/UNP");
    bytes32 constant ID_L = keccak256("v4o:test-LOW/USDG");
    bytes32 constant ID_W = keccak256("v4o:test-WETH/UNP");
    bytes32 constant ID_ETH = keccak256("v4o:test-ETH/UNP");
    bytes32 constant ID_HOOKED = keccak256("v4o:test-hooked");

    // v4-periphery SlippageCheck: MaximumAmountExceeded(uint128,uint128)
    bytes4 constant MAXIMUM_AMOUNT_EXCEEDED = 0x31e30ad0;

    UniswapV4ObservedAdapter adapter;
    V4ObservedCaps caps;
    V4PoolObserver observer;
    MockArbSys arb = MockArbSys(address(0x64));
    OutsideLP lp;
    SwapperH swapper;
    address satellite;
    address reader = address(0x5EAD);
    address user = address(0xA11CE);
    address other = address(0xB0B);
    /// the pools the reader reads
    bytes32[] watched;

    function setUp() public {
        // isolated or not, seen the way the caps see it: transient storage gone between two calls
        TransientProbe probe = new TransientProbe();
        probe.set();
        assertEq(probe.get(), 0, "this suite runs isolated: see the note above the contract");
        vm.rollFork(FORK_BLOCK);
        vm.etch(address(0x64), address(new MockArbSys()).code);
        arb.set(130_000_000);
        satellite = IVaultT(VAULT).adminSatellite();
        observer = new V4PoolObserver(VAULT, POOL_MANAGER, GAS_BANK);
        vm.prank(satellite);
        observer.setReader(reader);
        adapter = new UniswapV4ObservedAdapter(POSITION_MANAGER, REFERENCE, VAULT, WETH, address(observer),
            address(new V4ObservedFacadeFactory()));
        caps = adapter.caps();
        deployCodeTo("ObservedAdapter.t.sol:TestToken", UNP);
        deployCodeTo("ObservedAdapter.t.sol:TestToken", LOW);
        lp = new OutsideLP(POOL_MANAGER);
        swapper = new SwapperH(POOL_MANAGER);
        deal(USDG, address(lp), 100_000_000e6);
        deal(WETH, address(lp), 10_000e18);
        vm.deal(address(lp), 10_000 ether);
        deal(UNP, address(lp), 1e30);
        deal(LOW, address(lp), 1e30);
        address[2] memory us = [user, other];
        for (uint256 i; i < 2; ++i) {
            deal(USDG, us[i], 10_000_000e6);
            deal(WETH, us[i], 1_000e18);
            deal(UNP, us[i], 1e27);
            deal(LOW, us[i], 1e27);
            vm.startPrank(us[i]);
            IERC20(USDG).approve(VAULT, type(uint256).max);
            IERC20(WETH).approve(VAULT, type(uint256).max);
            IERC20(UNP).approve(VAULT, type(uint256).max);
            IERC20(LOW).approve(VAULT, type(uint256).max);
            vm.stopPrank();
        }
    }

    // ---------- helpers ----------

    function _key(address a, address b, uint24 fee, int24 spacing, address hooks) internal pure returns (PoolKey memory) {
        return PoolKey({ currency0: a, currency1: b, fee: fee, tickSpacing: spacing, hooks: hooks });
    }
    function _uKey() internal pure returns (PoolKey memory) { return _key(USDG, UNP, 3000, 60, address(0)); }
    function _lKey() internal pure returns (PoolKey memory) { return _key(LOW, USDG, 3000, 60, address(0)); }
    function _wKey() internal pure returns (PoolKey memory) { return _key(WETH, UNP, 3000, 60, address(0)); }
    function _ethKey() internal pure returns (PoolKey memory) { return _key(address(0), UNP, 3000, 60, address(0)); }
    function _hookedKey() internal pure returns (PoolKey memory) { return _key(USDG, UNP, 3000, 60, HOOK); }
    function _id(PoolKey memory key) internal pure returns (bytes32) { return keccak256(abi.encode(key)); }

    /// WETH's tick in IBEX's curated pools (USDG units per WETH unit)
    function _wethTick() internal view returns (int24) {
        uint32[] memory ago = new uint32[](2);
        ago[0] = 300;
        int56[] memory c = IPriceLevel(REFERENCE).observePair(WETH, USDG, ago);
        return int24((c[1] - c[0]) / 300);
    }

    /// `amount` of a pool's token0 in its token1 at `tick`
    function _atTick(uint256 amount, int24 tick) internal pure returns (uint256) {
        uint160 s = LibSqrtPrice.sqrtPriceAtTick(tick);
        return LibMulDiv.mulDiv(amount, LibMulDiv.mulDiv(s, s, 1 << 64), 1 << 128);
    }

    /// `amount` of a pool's token1 in its token0 at `tick`
    function _atTickInverse(uint256 amount, int24 tick) internal pure returns (uint256) {
        uint160 s = LibSqrtPrice.sqrtPriceAtTick(tick);
        return LibMulDiv.mulDiv(amount, 1 << 128, LibMulDiv.mulDiv(s, s, 1 << 64));
    }

    /// initialise a pool at `tick` and give it somebody else's liquidity over +-100 spacings
    function _open(PoolKey memory key, int24 tick, int256 liquidity) internal returns (bytes32 id) {
        IPoolManagerH(POOL_MANAGER).initialize(key, LibSqrtPrice.sqrtPriceAtTick(tick));
        int24 s = key.tickSpacing;
        int24 mid = (tick / s) * s;
        lp.add(key, mid - 100 * s, mid + 100 * s, liquidity);
        id = _id(key);
    }

    /// open a pool, register it on the adapter, list it in the live vault and have the reader read it
    function _list(PoolKey memory key, int24 tick, int256 liquidity, bytes32 vid)
        internal returns (uint24 idx, V4ObservedPoolFacade f)
    {
        bytes32 id = _open(key, tick, liquidity);
        address fa;
        (idx, fa) = adapter.register(key);
        f = V4ObservedPoolFacade(fa);
        address t0 = key.currency0 == address(0) ? WETH : key.currency0;
        vm.prank(satellite);
        IVaultT(VAULT).addPoolDirect(vid, fa, t0, key.currency1, idx, key.tickSpacing, address(adapter), address(0), POSITION_MANAGER);
        watched.push(id);
    }

    /// let `dt` seconds pass, at ten of this chain's blocks a second
    function _pass(uint256 dt) internal {
        vm.warp(vm.getBlockTimestamp() + dt);
        arb.set(arb.n() + dt * 10);
    }

    /// the reader's honest rounds: one pokeMany of every watched pool, then 20 seconds
    function _rounds(uint256 n) internal {
        for (uint256 i; i < n; ++i) {
            vm.prank(reader);
            observer.pokeMany(watched);
            _pass(20);
        }
    }

    /// nine minutes of rounds: nine samples, a price for every watched pool
    function _warm() internal {
        _rounds(27);
    }

    function _deposit(bytes32 vid, address who, uint256 a0, uint256 a1, uint24 width) internal returns (uint256 pid, uint256 tid) {
        tid = IPositionManagerV4Min(POSITION_MANAGER).nextTokenId();
        vm.prank(who);
        pid = IVaultT(VAULT).deposit(vid, a0, a1, width, 0, true, true, vm.getBlockTimestamp() + 600, address(0));
        assertEq(IPositionManagerV4Min(POSITION_MANAGER).ownerOf(tid), VAULT, "the vault owns the V4 position");
    }

    function _spot(V4ObservedPoolFacade f) internal view returns (int24 t) {
        (, t, , , , , ) = f.slot0();
    }

    /// trade an ERC20 pool until its tick is `target`
    function _pushTo(PoolKey memory key, V4ObservedPoolFacade f, int24 target) internal {
        bool zeroForOne = target < _spot(f);
        address tokenIn = zeroForOne ? key.currency0 : key.currency1;
        uint256 amount = tokenIn == USDG ? 1e15 : 1e30;
        deal(tokenIn, address(swapper), amount);
        swapper.swapTo(key, zeroForOne, amount, LibSqrtPrice.sqrtPriceAtTick(target));
        assertEq(_spot(f), target, "pushed to the tick asked for");
    }

    /// a wallet that is a contract, funded, its tokens approved to the vault
    function _batcher() internal returns (Batcher bat) {
        bat = new Batcher();
        deal(USDG, address(bat), 100_000e6);
        deal(UNP, address(bat), 100_000e18);
        deal(WETH, address(bat), 100e18);
        bat.approve(USDG, VAULT);
        bat.approve(UNP, VAULT);
        bat.approve(WETH, VAULT);
    }

    /// nothing of anybody's is left in the adapter, and nothing can be drawn from it
    function _clean() internal view {
        assertEq(address(adapter).balance, 0, "adapter holds no ETH");
        address[4] memory ts = [USDG, UNP, WETH, LOW];
        for (uint256 i; i < 4; ++i) {
            assertEq(IERC20(ts[i]).balanceOf(address(adapter)), 0, "adapter holds no tokens");
            assertEq(IERC20(ts[i]).allowance(address(adapter), PERMIT2), 0, "no allowance left");
            (uint160 a, , ) = IPermit2T(PERMIT2).allowance(address(adapter), ts[i], POSITION_MANAGER);
            assertEq(a, 0, "no Permit2 allowance left");
        }
    }

    // ---------- the registry ----------

    function test_register_rules() public {
        (uint24 iu, V4ObservedPoolFacade fu) = _list(_uKey(), T_U, L_DOLLAR, ID_U);
        assertEq(iu, 1);
        assertEq(adapter.getPool(USDG, UNP, iu), address(fu));
        assertEq(adapter.getPool(UNP, USDG, iu), address(0));
        assertEq(adapter.getPool(USDG, UNP, 2), address(0));
        assertEq(fu.token0(), USDG);
        assertEq(fu.token1(), UNP);
        assertEq(address(fu.observer()), address(observer));
        assertEq(fu.priceReference(), REFERENCE);
        assertEq(fu.vault(), VAULT);
        assertEq(fu.maxOffsetTicks(), adapter.OBSERVED_BOUND());
        (bytes32 cid, address priced, bool p0, bool released, , address cfa) = caps.pools(iu);
        assertEq(cid, _id(_uKey()));
        assertEq(priced, USDG);
        assertTrue(p0);
        assertFalse(released);
        assertEq(cfa, address(fu), "the caps know the pool's facade");
        assertEq(caps.vault(), VAULT);
        // the unpriced token sorting first: the priced one is token1
        (uint24 il, ) = _list(_lKey(), T_L, L_DOLLAR, ID_L);
        (, priced, p0, , , ) = caps.pools(il);
        assertEq(priced, USDG);
        assertFalse(p0);
        // native ETH: the vault's token0 is WETH, and WETH is what is priced
        (uint24 ie, V4ObservedPoolFacade fe) = _list(_ethKey(), _wethTick() + T_U, L_WETH, ID_ETH);
        assertEq(fe.token0(), WETH);
        assertEq(fe.currency0(), address(0));
        assertEq(adapter.getPool(WETH, UNP, ie), address(fe));
        assertEq(adapter.getPool(address(0), UNP, ie), address(0), "never under address 0");
        (, priced, p0, , , ) = caps.pools(ie);
        assertEq(priced, WETH);
        assertTrue(p0);

        PoolKey memory k = _uKey();
        vm.expectRevert(UniswapV4ObservedAdapter.PoolAlreadyRegistered.selector);
        adapter.register(k);
        // both tokens priced: a pool for the first two adapters
        k = _key(PONS, USDG, 3000, 60, address(0));
        vm.expectRevert(UniswapV4ObservedAdapter.BothTokensPriced.selector);
        adapter.register(k);
        // neither priced: nothing to measure a cap in
        k = _key(LOW, UNP, 3000, 60, address(0));
        vm.expectRevert(UniswapV4ObservedAdapter.NoTokenPriced.selector);
        adapter.register(k);
        // each of the four refused hook permissions alone, and all together
        uint160[5] memory bad = [uint160(1 << 9), uint160(1 << 8), uint160(1 << 1), uint160(1 << 0), uint160(0x303)];
        for (uint256 i; i < bad.length; ++i) {
            k = _uKey();
            k.hooks = address(uint160(0x1234 << 20) | bad[i] | uint160(0xC00));
            vm.expectRevert(UniswapV4ObservedAdapter.HookNotSupported.selector);
            adapter.register(k);
        }
        // native ETH against a token that sorts below WETH
        k = _key(address(0), LOW, 3000, 60, address(0));
        vm.expectRevert(UniswapV4ObservedAdapter.NativeBelowWeth.selector);
        adapter.register(k);
        // a fixed fee over 1%
        k = _uKey();
        k.fee = 10_001;
        vm.expectRevert(UniswapV4ObservedAdapter.FeeNotSupported.selector);
        adapter.register(k);
        // not sorted
        k = _key(UNP, USDG, 3000, 60, address(0));
        vm.expectRevert(UniswapV4ObservedAdapter.KeyNotSorted.selector);
        adapter.register(k);
        // a key nobody initialised
        k = _uKey();
        k.tickSpacing = 7;
        vm.expectRevert(UniswapV4ObservedAdapter.PoolNotInitialized.selector);
        adapter.register(k);
    }

    function test_request_price_is_open_once_a_day_per_pool() public {
        _list(_uKey(), T_U, L_DOLLAR, ID_U);
        bytes32 id = _id(_uKey());
        vm.expectEmit(true, true, false, false, address(adapter));
        emit UniswapV4ObservedAdapter.PriceRequested(id, other);
        vm.prank(other);
        adapter.requestPrice(id);
        assertEq(adapter.lastPriceRequest(id), vm.getBlockTimestamp());
        vm.prank(user);
        vm.expectRevert(UniswapV4ObservedAdapter.TooSoon.selector);
        adapter.requestPrice(id);
        _pass(1 days - 1);
        vm.expectRevert(UniswapV4ObservedAdapter.TooSoon.selector);
        adapter.requestPrice(id);
        _pass(1);
        adapter.requestPrice(id);
        vm.expectRevert(UniswapV4ObservedAdapter.PoolNotRegistered.selector);
        adapter.requestPrice(keccak256("no such pool"));
    }

    /// The chain refuses a contract over 24,576 bytes; a forge test does not (2026-12-04).
    function test_every_contract_fits_the_chains_size_limit() public {
        (, V4ObservedPoolFacade f) = _list(_uKey(), T_U, L_DOLLAR, ID_U);
        address factory = address(adapter.facadeFactory());
        assertLt(address(adapter).code.length, 24_576, "the adapter");
        assertLt(address(caps).code.length, 24_576, "the caps");
        assertLt(address(observer).code.length, 24_576, "the observer");
        assertLt(factory.code.length, 24_576, "the facade factory");
        assertLt(address(f).code.length, 24_576, "a facade");
        assertLt(type(UniswapV4ObservedAdapter).creationCode.length, 49_152, "the adapter's init code (it creates the caps)");
        emit log_named_uint("adapter, bytes", address(adapter).code.length);
        emit log_named_uint("caps, bytes", address(caps).code.length);
        emit log_named_uint("observer, bytes", address(observer).code.length);
        emit log_named_uint("facade factory, bytes", factory.code.length);
        emit log_named_uint("facade, bytes", address(f).code.length);
        emit log_named_uint("adapter init code, bytes", type(UniswapV4ObservedAdapter).creationCode.length);
        // the constructor's checks
        vm.expectRevert(UniswapV4ObservedAdapter.InvalidAddress.selector);
        new UniswapV4ObservedAdapter(POSITION_MANAGER, REFERENCE, VAULT, WETH, address(observer), address(0xdead));
        MockVault mv = new MockVault(satellite);
        V4PoolObserver stray = new V4PoolObserver(address(mv), POOL_MANAGER, address(new MockGasBank(address(mv))));
        vm.expectRevert(UniswapV4ObservedAdapter.InvalidAddress.selector);
        new UniswapV4ObservedAdapter(POSITION_MANAGER, REFERENCE, VAULT, WETH, address(stray), factory);
        vm.expectRevert(UniswapV4ObservedAdapter.InvalidAddress.selector);
        new UniswapV4ObservedAdapter(POSITION_MANAGER, REFERENCE, VAULT, USDG, address(observer), factory);
    }

    function test_only_the_vault_moves_anything_and_only_the_adapter_writes_the_caps() public {
        // every V4 adapter mints on one PositionManager, and listing makes the adapter an operator
        // over EVERY V4 NFT the vault holds, the other adapters' included (AdminFacet.addPoolDirect):
        // onlyVault is then the only wall between this code and those positions (V4 stack audit)
        IOperatorsT nft = IOperatorsT(POSITION_MANAGER);
        assertEq(IPositionAdapter(FIRST_V4_ADAPTER).positionManager(), adapter.positionManager(), "one PositionManager");
        assertTrue(nft.isApprovedForAll(VAULT, FIRST_V4_ADAPTER));
        assertFalse(nft.isApprovedForAll(VAULT, address(adapter)), "no operator before its first listing");
        (uint24 idx, ) = _list(_uKey(), T_U, L_DOLLAR, ID_U);
        assertTrue(nft.isApprovedForAll(VAULT, address(adapter)), "an operator over all of them after it");
        uint256 t = vm.getBlockTimestamp();
        vm.expectRevert(UniswapV4ObservedAdapter.NotAuthorized.selector);
        adapter.mint(USDG, UNP, idx, T_U - 630, T_U + 570, 1, 1, 0, 0, VAULT, t);
        vm.expectRevert(UniswapV4ObservedAdapter.NotAuthorized.selector);
        adapter.increaseLiquidity(1, 1, 1, t);
        vm.expectRevert(UniswapV4ObservedAdapter.NotAuthorized.selector);
        adapter.decreaseLiquidity(1, 1, 0, 0, t);
        vm.expectRevert(UniswapV4ObservedAdapter.NotAuthorized.selector);
        adapter.collect(1, VAULT);
        vm.expectRevert(UniswapV4ObservedAdapter.NotAuthorized.selector);
        adapter.burn(1);
        vm.expectRevert(UniswapV4ObservedAdapter.NotAuthorized.selector);
        adapter.approvePosition(1);
        vm.startPrank(VAULT);
        vm.expectRevert(UniswapV4ObservedAdapter.OnlyToVault.selector);
        adapter.mint(USDG, UNP, idx, T_U - 630, T_U + 570, 1, 1, 0, 0, user, t);
        vm.expectRevert(UniswapV4ObservedAdapter.PoolNotRegistered.selector);
        adapter.mint(UNP, USDG, idx, T_U - 630, T_U + 570, 1, 1, 0, 0, VAULT, t);
        vm.stopPrank();
        // the caps take writes from their adapter alone
        assertEq(caps.adapter(), address(adapter));
        vm.startPrank(other);
        vm.expectRevert(V4ObservedCaps.NotAdapter.selector);
        caps.addPool(9, bytes32(0), address(1), USDG, true);
        vm.expectRevert(V4ObservedCaps.NotAdapter.selector);
        caps.paid(1, 1, 1);
        vm.expectRevert(V4ObservedCaps.NotAdapter.selector);
        caps.book(idx, 1, -60, 60, 1, 1, 1, true);
        vm.expectRevert(V4ObservedCaps.NotAdapter.selector);
        caps.unbook(idx, 1, 1, 1, 1);
        vm.stopPrank();
        // ETH only from WETH, the PoolManager and the PositionManager (Checker MEDIUM 2 at 94d9507)
        vm.deal(other, 1 ether);
        vm.deal(address(this), 1 ether);
        vm.prank(other);
        (bool ok, bytes memory err) = address(adapter).call{value: 1}("");
        assertFalse(ok, "ETH from anybody else is refused");
        assertEq(bytes4(err), UniswapV4ObservedAdapter.NotAuthorized.selector);
    }

    /// The keeper acts with the V2 gas bank's bot, and the vault marks the gas bank as its keeper,
    /// not the bot (Checker LOW 6 at 94d9507): the bot is refused as reader on its own account.
    function test_the_gas_banks_bot_cannot_be_the_reader() public {
        _list(_uKey(), T_U, L_DOLLAR, ID_U);
        address bot = IGasBankT(GAS_BANK).bot();
        assertEq(address(observer.gasBank()), GAS_BANK);
        assertTrue(IVaultO(VAULT).authorizedKeepers(GAS_BANK), "the vault marks the gas bank");
        vm.prank(satellite);
        vm.expectRevert(V4PoolObserver.ReaderIsKeeper.selector);
        observer.setReader(bot);
        // the reader made the bot (a queued setBot there): refused at every poke, though the vault
        // does not mark it
        vm.prank(IGasBankT(GAS_BANK).owner());
        IGasBankT(GAS_BANK).setBot(reader);
        assertFalse(IVaultO(VAULT).authorizedKeepers(reader));
        vm.prank(reader);
        vm.expectRevert(V4PoolObserver.ReaderIsKeeper.selector);
        observer.pokeMany(watched);
    }

    // ---------- the caps ----------

    function test_the_position_cap_counts_the_whole_value() public {
        (uint24 iu, ) = _list(_uKey(), T_U, L_DOLLAR, ID_U);
        (uint24 il, ) = _list(_lKey(), T_L, L_DOLLAR, ID_L);
        _warm();
        uint256 t = vm.getBlockTimestamp() + 600;
        // two tokens: about 560 dollars into the range is over, about 450 under
        vm.prank(user);
        vm.expectRevert(V4ObservedCaps.PositionCapExceeded.selector);
        IVaultT(VAULT).deposit(ID_U, 300e6, 150e18, 1000, 0, true, true, t, address(0));
        (uint256 pid, ) = _deposit(ID_U, user, 240e6, 120e18, 1000);
        uint256 v = caps.poolValue(iu);
        emit log_named_uint("a position of 240 USDG and 120 UNP offered, dollars (6 dp)", v);
        assertGt(v, 400e6);
        assertLe(v, caps.POSITION_CAP());
        // added funds: the whole position is counted again
        vm.prank(user);
        vm.expectRevert(V4ObservedCaps.PositionCapExceeded.selector);
        IVaultT(VAULT).increaseLiquidity(pid, 60e6, 30e18, t);
        vm.prank(user);
        IVaultT(VAULT).increaseLiquidity(pid, 15e6, 7.5e18, t);
        assertGt(caps.poolValue(iu), v);
        assertLe(caps.poolValue(iu), caps.POSITION_CAP());
        // wholly in the unpriced token (a band above LOW's price): counted in full at the median
        vm.prank(user);
        vm.expectRevert(V4ObservedCaps.PositionCapExceeded.selector);
        IVaultO(VAULT).depositSingleSided(ID_L, LOW, 260e18, 1000, 0, true, true, t, address(0));
        uint256 tid = IPositionManagerV4Min(POSITION_MANAGER).nextTokenId();
        uint256 low0 = IERC20(LOW).balanceOf(user);
        vm.prank(user);
        IVaultO(VAULT).depositSingleSided(ID_L, LOW, 240e18, 1000, 0, true, true, t, address(0));
        uint256 spent = low0 - IERC20(LOW).balanceOf(user);
        (int24 lower, , uint128 liq, uint80 entry) = caps.ranges(tid);
        int24 m = observer.median(_id(_lKey()));
        assertGt(liq, 0);
        assertGe(lower, m, "the band holds LOW alone at the median");
        // what went into the range (what was spent less the 1% entry fee), valued at the median
        uint256 expect = _atTick(spent * 99 / 100, m);
        emit log_named_uint("240 LOW one-sided, dollars (6 dp)", caps.poolValue(il));
        assertApproxEqRel(caps.poolValue(il), expect, 0.002e18);
        assertApproxEqRel(uint256(entry), expect, 0.002e18);
        // a curve, opened by calling the vault directly (the site offers spot positions only on these
        // pools): each of its ranges is held to the cap on its own (Checker LOW 1 at 923b4ba). About
        // 560 dollars in three ranges (half, 30% and 20%) is taken, over the cap as a whole
        uint256 first = IPositionManagerV4Min(POSITION_MANAGER).nextTokenId();
        uint256 before = caps.poolValue(iu);
        vm.prank(user);
        IVaultT(VAULT).depositShape(ShapeParamsT({ poolId: ID_U, strategy: 1, amount0Desired: 300e6, amount1Desired: 150e18,
            widthSpacings: 10, shells: 3, side: 0, rebalanceDelay: 0, autoSnuggle: true, autoCompound: true,
            closeOnFill: false, expiry: 0, deadline: t, ref: address(0) }));
        assertEq(IPositionManagerV4Min(POSITION_MANAGER).nextTokenId() - first, 3, "three ranges");
        assertEq(caps.liveCount(iu), 4);
        emit log_named_uint("a curve of 300 USDG and 150 UNP offered, dollars (6 dp)", caps.poolValue(iu) - before);
        assertGt(caps.poolValue(iu) - before, caps.POSITION_CAP(), "over the cap as a whole, each range under it");
        // about 1,120 dollars: its largest range alone is over the cap, and the curve is refused
        vm.prank(user);
        vm.expectRevert(V4ObservedCaps.PositionCapExceeded.selector);
        IVaultT(VAULT).depositShape(ShapeParamsT({ poolId: ID_U, strategy: 1, amount0Desired: 600e6, amount1Desired: 300e18,
            widthSpacings: 10, shells: 3, side: 0, rebalanceDelay: 0, autoSnuggle: true, autoCompound: true,
            closeOnFill: false, expiry: 0, deadline: t, ref: address(0) }));
    }

    function test_the_caps_value_at_the_median_not_at_spot() public {
        (uint24 il, V4ObservedPoolFacade f) = _list(_lKey(), T_L, L_DOLLAR, ID_L);
        _warm();
        _deposit(ID_L, user, 120e18, 240e6, 1000);
        bytes32 id = _id(_lKey());
        int24 m = observer.median(id);
        uint256 v = caps.poolValue(il);
        // the pool's price moves inside the bound: what the caps count does not move
        _pushTo(_lKey(), f, m + 90);
        assertEq(caps.poolValue(il), v, "spot above the median");
        _pushTo(_lKey(), f, m - 90);
        assertEq(caps.poolValue(il), v, "spot below the median");
        // once the reads see the new price the median follows it, and the value with it
        _rounds(27);
        assertEq(observer.median(id), m - 90);
        assertLt(caps.poolValue(il), v, "LOW is cheaper now");
    }

    function test_a_pool_priced_in_weth_is_capped_in_dollars() public {
        int24 cw = _wethTick();
        (uint24 iw, ) = _list(_wKey(), cw + T_U, L_WETH, ID_W);
        _warm();
        // WETH worth 300 dollars with 150 UNP: over; WETH worth 240 dollars with 120 UNP: under
        uint256 w300 = _atTickInverse(300e6, cw);
        uint256 w240 = _atTickInverse(240e6, cw);
        vm.prank(user);
        vm.expectRevert(V4ObservedCaps.PositionCapExceeded.selector);
        IVaultT(VAULT).deposit(ID_W, w300, 150e18, 1000, 0, true, true, vm.getBlockTimestamp() + 600, address(0));
        uint256 w0 = IERC20(WETH).balanceOf(user);
        uint256 u0 = IERC20(UNP).balanceOf(user);
        _deposit(ID_W, user, w240, 120e18, 1000);
        uint256 spentW = w0 - IERC20(WETH).balanceOf(user);
        uint256 spentU = u0 - IERC20(UNP).balanceOf(user);
        // in dollars: the UNP in WETH at the pool's median, then WETH at its curated level
        int24 m = observer.median(_id(_wKey()));
        uint256 inWeth = (spentW + _atTickInverse(spentU, m)) * 99 / 100;
        uint256 dollars = _atTick(inWeth, cw);
        emit log_named_uint("WETH / UNP position, dollars (6 dp)", caps.poolValue(iw));
        assertApproxEqRel(caps.poolValue(iw), dollars, 0.01e18);
        assertGt(caps.poolValue(iw), 400e6);
        assertLe(caps.poolValue(iw), caps.POSITION_CAP());
    }

    function test_the_pool_cap_counts_every_position_in_the_pool() public {
        (uint24 iu, ) = _list(_uKey(), T_U, L_DOLLAR, ID_U);
        _warm();
        uint256[] memory pids = new uint256[](20);
        uint256 n;
        while (caps.poolValue(iu) + 480e6 <= caps.POOL_CAP()) {
            (pids[n++], ) = _deposit(ID_U, user, 240e6, 120e18, 1000);
        }
        emit log_named_uint("positions in the pool", n);
        emit log_named_uint("the pool's value, dollars (6 dp)", caps.poolValue(iu));
        assertEq(caps.liveCount(iu), n);
        vm.prank(other);
        vm.expectRevert(V4ObservedCaps.PoolCapExceeded.selector);
        IVaultT(VAULT).deposit(ID_U, 240e6, 120e18, 1000, 0, true, true, vm.getBlockTimestamp() + 600, address(0));
        // one leaves: there is room again
        _pass(61);
        vm.prank(user);
        IVaultT(VAULT).withdraw(pids[0], false);
        assertEq(caps.liveCount(iu), n - 1);
        _deposit(ID_U, other, 240e6, 120e18, 1000);
        assertLe(caps.poolValue(iu), caps.POOL_CAP());
        _clean();
    }

    function test_the_global_cap_counts_what_went_in_over_all_pools() public {
        uint24[6] memory fees = [uint24(3000), 500, 10_000, 2500, 100, 3001];
        int24[6] memory spacings = [int24(60), 10, 200, 50, 1, 60];
        uint24[6] memory idx;
        bytes32[6] memory vids;
        for (uint256 i; i < 6; ++i) {
            vids[i] = keccak256(abi.encode("v4o:test-global", i));
            (idx[i], ) = _list(_key(USDG, UNP, fees[i], spacings[i], address(0)), T_U, L_DOLLAR, vids[i]);
        }
        _warm();
        // five pools filled to their own cap
        uint256 firstPid;
        for (uint256 i; i < 5; ++i) {
            while (caps.poolValue(idx[i]) + 480e6 <= caps.POOL_CAP()) {
                (uint256 pid, ) = _deposit(vids[i], user, 240e6, 120e18, 1000);
                if (firstPid == 0) firstPid = pid;
            }
        }
        emit log_named_uint("entry value after five full pools, dollars (6 dp)", caps.totalEntry());
        // the sixth takes deposits until the total would pass the global cap
        bool refused;
        for (uint256 k; k < 10 && !refused; ++k) {
            vm.prank(user);
            try IVaultT(VAULT).deposit(vids[5], 240e6, 120e18, 1000, 0, true, true, vm.getBlockTimestamp() + 600, address(0))
                returns (uint256) {
            } catch (bytes memory err) {
                assertEq(bytes4(err), V4ObservedCaps.GlobalCapExceeded.selector, "refused by the global cap");
                refused = true;
            }
        }
        assertTrue(refused);
        emit log_named_uint("entry value at the refusal, dollars (6 dp)", caps.totalEntry());
        assertLe(caps.totalEntry(), caps.GLOBAL_CAP());
        assertGt(caps.totalEntry() + 480e6, caps.GLOBAL_CAP());
        assertLt(caps.poolValue(idx[5]), caps.POOL_CAP() / 2, "the sixth pool is far from its own cap");
        // a withdrawal lowers the total by that position's entry value: room again
        uint256 e = caps.totalEntry();
        _pass(61);
        vm.prank(user);
        IVaultT(VAULT).withdraw(firstPid, false);
        assertLt(caps.totalEntry(), e - 400e6);
        _deposit(vids[5], user, 240e6, 120e18, 1000);
        assertLe(caps.totalEntry(), caps.GLOBAL_CAP());
    }

    function _poolEntry(uint24 index) internal view returns (uint256 e) {
        (, , , , uint80 v, ) = caps.pools(index);
        e = v;
    }

    /// The global cap filled through pools of one's own token comes free when the owner delists one
    /// of them (Auditor MEDIUM at 021bfcb): on a removed pool the live vault refuses every keeper
    /// action, the owner's rebalance and remint, added funds and deposits, so anyone's sync takes
    /// that pool's entry value out of the count; a withdrawal from it is open and leaves the count
    /// alone; relisted, the pool counts again.
    function test_a_delisted_pool_frees_the_global_cap() public {
        uint24[6] memory fees = [uint24(3000), 500, 10_000, 2500, 100, 3001];
        int24[6] memory spacings = [int24(60), 10, 200, 50, 1, 60];
        uint24[6] memory idx;
        bytes32[6] memory vids;
        V4ObservedPoolFacade f0;
        for (uint256 i; i < 6; ++i) {
            vids[i] = keccak256(abi.encode("v4o:test-delist", i));
            V4ObservedPoolFacade f;
            (idx[i], f) = _list(_key(USDG, UNP, fees[i], spacings[i], address(0)), T_U, L_DOLLAR, vids[i]);
            if (i == 0) f0 = f;
        }
        _warm();
        uint256 pid0;
        for (uint256 i; i < 5; ++i) {
            while (caps.poolValue(idx[i]) + 480e6 <= caps.POOL_CAP()) {
                (uint256 pid, ) = _deposit(vids[i], user, 240e6, 120e18, 1000);
                if (pid0 == 0) pid0 = pid;
            }
        }
        uint256 t = vm.getBlockTimestamp() + 600;
        // the sixth takes deposits until the total would pass the global cap
        bool refused;
        for (uint256 k; k < 10 && !refused; ++k) {
            vm.prank(user);
            try IVaultT(VAULT).deposit(vids[5], 240e6, 120e18, 1000, 0, true, true, t, address(0)) returns (uint256) {
            } catch (bytes memory err) {
                assertEq(bytes4(err), V4ObservedCaps.GlobalCapExceeded.selector, "refused by the global cap");
                refused = true;
            }
        }
        assertTrue(refused);
        uint256 total = caps.totalEntry();
        uint256 e0 = _poolEntry(idx[0]);
        emit log_named_uint("entry value at the refusal, dollars (6 dp)", total);
        emit log_named_uint("of it in the pool to be delisted, dollars (6 dp)", e0);
        // listed, a sync changes nothing
        caps.sync(idx[0]);
        assertEq(caps.totalEntry(), total);

        // the owner's instant brake: nothing but an exit runs on the pool any more
        vm.prank(satellite);
        IVaultT(VAULT).removePool(vids[0]);
        vm.startPrank(GAS_BANK);
        for (uint8 action = 1; action <= 5; ++action) {
            vm.expectRevert(abi.encodeWithSignature("PoolInactive()"));
            IVaultT(VAULT).executeKeeperAction(pid0, action);
        }
        vm.stopPrank();
        vm.startPrank(user);
        vm.expectRevert(abi.encodeWithSignature("PoolInactive()"));
        IVaultT(VAULT).manualSnuggle(pid0);
        vm.expectRevert(abi.encodeWithSignature("PoolInactive()"));
        IVaultT(VAULT).remint(pid0);
        vm.expectRevert(abi.encodeWithSignature("PoolInactive()"));
        IVaultT(VAULT).increaseLiquidity(pid0, 24e6, 12e18, t);
        vm.expectRevert(abi.encodeWithSignature("PoolNotApproved()"));
        IVaultT(VAULT).deposit(vids[0], 240e6, 120e18, 1000, 0, true, true, t, address(0));
        vm.stopPrank();
        // removePool alone moves no count; anyone's sync does
        assertEq(caps.totalEntry(), total);
        vm.prank(other);
        uint256 g = gasleft();
        caps.sync(idx[0]);
        emit log_named_uint("sync of a delisted pool, gas", g - gasleft());
        assertEq(caps.totalEntry(), total - e0);
        // the deposit refused before is taken
        _deposit(vids[5], user, 240e6, 120e18, 1000);
        uint256 total2 = caps.totalEntry();
        // a withdrawal from the delisted pool is open, and leaves the count alone
        _pass(61);
        vm.prank(user);
        IVaultT(VAULT).withdraw(pid0, false);
        assertEq(caps.totalEntry(), total2, "a released pool's withdrawal leaves the total alone");
        assertLt(_poolEntry(idx[0]), e0);

        // relisted by the owner: a sync counts what is left there again, and the cap holds once more
        _rounds(3);
        PoolKey memory k0 = _key(USDG, UNP, fees[0], spacings[0], address(0));
        vm.prank(satellite);
        IVaultT(VAULT).addPoolDirect(vids[0], address(f0), k0.currency0, k0.currency1, idx[0], k0.tickSpacing,
            address(adapter), address(0), POSITION_MANAGER);
        caps.sync(idx[0]);
        assertEq(caps.totalEntry(), total2 + _poolEntry(idx[0]));
        vm.prank(user);
        vm.expectRevert(V4ObservedCaps.GlobalCapExceeded.selector);
        IVaultT(VAULT).deposit(vids[5], 240e6, 120e18, 1000, 0, true, true, vm.getBlockTimestamp() + 600, address(0));
    }

    /// Each add of new money is worth at least MIN_ADD, 25 dollars, at the observer's median (owner
    /// decision, 2026-12-06): a deposit, each range of a shape, added funds.
    function test_an_add_of_new_money_is_at_least_25_dollars_at_the_median() public {
        _list(_uKey(), T_U, L_DOLLAR, ID_U);
        (, V4ObservedPoolFacade fl) = _list(_lKey(), T_L, L_DOLLAR, ID_L);
        _warm();
        uint256 t = vm.getBlockTimestamp() + 600;
        assertEq(caps.MIN_ADD(), 25e6);
        // two tokens: about 19 dollars is refused, about 28 taken
        vm.prank(user);
        vm.expectRevert(V4ObservedCaps.BelowMinimum.selector);
        IVaultT(VAULT).deposit(ID_U, 10e6, 5e18, 1000, 0, true, true, t, address(0));
        (uint256 pid, ) = _deposit(ID_U, user, 15e6, 7.5e18, 1000);
        // added funds: the same floor on what is added, however large the position
        vm.prank(user);
        vm.expectRevert(V4ObservedCaps.BelowMinimum.selector);
        IVaultT(VAULT).increaseLiquidity(pid, 10e6, 5e18, t);
        vm.prank(user);
        IVaultT(VAULT).increaseLiquidity(pid, 15e6, 7.5e18, t);
        // valued at the median, not at spot: LOW alone worth 24.90 dollars at the median is refused
        // with spot 90 ticks above the median, where it is worth more than 25
        int24 m = observer.median(_id(_lKey()));
        _pushTo(_lKey(), fl, m + 90);
        uint256 under = _atTickInverse(24.9e6, m) * 100 / 99;
        assertGt(_atTick(under * 99 / 100, m + 90), 25e6, "over 25 dollars at spot");
        vm.prank(user);
        vm.expectRevert(V4ObservedCaps.BelowMinimum.selector);
        IVaultO(VAULT).depositSingleSided(ID_L, LOW, under, 1000, 0, true, true, t, address(0));
        uint256 over = _atTickInverse(25.2e6, m) * 100 / 99;
        vm.prank(user);
        IVaultO(VAULT).depositSingleSided(ID_L, LOW, over, 1000, 0, true, true, t, address(0));
        _clean();
    }

    /// A range added to twice in one transaction counts once, at its value after the second add
    /// (Checker LOW 7 at 94d9507: a deposit and funds added to it in the same transaction counted it
    /// twice).
    function test_a_range_counts_once_in_a_transaction() public {
        (uint24 iu, ) = _list(_uKey(), T_U, L_DOLLAR, ID_U);
        _warm();
        Batcher bat = _batcher();
        // about 280 dollars, then about 95 more: one position of about 375
        bat.depositThenAdd(VAULT, ID_U, 150e6, 75e18, 50e6, 25e18);
        uint256 v = caps.poolValue(iu);
        emit log_named_uint("deposited and added to in one transaction, dollars (6 dp)", v);
        assertGt(v, 350e6);
        assertLe(v, caps.POSITION_CAP());
        // the same, ending over the cap, is refused
        vm.expectRevert(V4ObservedCaps.PositionCapExceeded.selector);
        bat.depositThenAdd(VAULT, ID_U, 150e6, 75e18, 150e6, 75e18);
        _clean();
    }

    /// Two positions deposited in one transaction (two users' operations in one bundle) are each
    /// held to POSITION_CAP on their own (Checker LOW 1 at 923b4ba: their new money was summed, and
    /// the second was refused behind the first).
    function test_each_position_is_capped_on_its_own_in_one_transaction() public {
        (uint24 iu, ) = _list(_uKey(), T_U, L_DOLLAR, ID_U);
        _warm();
        Batcher bat = _batcher();
        // about 400 dollars, and about 150 beside it
        bat.depositTwo(VAULT, ID_U, 214e6, 107e18, 80e6, 40e18);
        uint256 v = caps.poolValue(iu);
        emit log_named_uint("two positions deposited in one transaction, dollars (6 dp)", v);
        assertGt(v, caps.POSITION_CAP(), "over the cap together, each under it");
        assertEq(caps.liveCount(iu), 2);
        // one of the two over the cap is still refused
        vm.expectRevert(V4ObservedCaps.PositionCapExceeded.selector);
        bat.depositTwo(VAULT, ID_U, 80e6, 40e18, 290e6, 145e18);
        _clean();
    }

    // ---------- held, and the exit always open ----------

    function test_a_pushed_pool_is_held_and_the_exit_stays_open() public {
        (, V4ObservedPoolFacade f) = _list(_uKey(), T_U, L_DOLLAR, ID_U);
        _warm();
        (uint256 pid, ) = _deposit(ID_U, user, 240e6, 120e18, 180);
        int24 m = observer.median(_id(_uKey()));
        // inside the bound it is an ordinary trade: deposits go on
        _pushTo(_uKey(), f, m + 100);
        _deposit(ID_U, other, 24e6, 12e18, 1000);
        // one tick past it, everything that prices anything stops with the facade's own error
        _pushTo(_uKey(), f, m + 101);
        uint256 t = vm.getBlockTimestamp() + 600;
        vm.prank(user);
        vm.expectRevert(V4ObservedPoolFacade.PriceOutOfBounds.selector);
        IVaultT(VAULT).deposit(ID_U, 24e6, 12e18, 1000, 0, true, true, t, address(0));
        vm.prank(user);
        vm.expectRevert(V4ObservedPoolFacade.PriceOutOfBounds.selector);
        IVaultT(VAULT).increaseLiquidity(pid, 10e6, 5e18, t);
        vm.startPrank(GAS_BANK);
        for (uint8 action = 1; action <= 3; ++action) {
            vm.expectRevert(V4ObservedPoolFacade.PriceOutOfBounds.selector);
            IVaultT(VAULT).executeKeeperAction(pid, action);
        }
        vm.stopPrank();
        // the exit reads no price
        _pass(61);
        uint256 u = IERC20(UNP).balanceOf(user);
        vm.prank(user);
        IVaultT(VAULT).withdraw(pid, false);
        assertGt(IERC20(UNP).balanceOf(user), u);
        _clean();
    }

    function test_no_price_holds_everything_but_the_exit() public {
        _list(_uKey(), T_U, L_DOLLAR, ID_U);
        _warm();
        (uint256 a, ) = _deposit(ID_U, user, 240e6, 120e18, 180);
        (uint256 b, ) = _deposit(ID_U, user, 24e6, 12e18, 180);
        bytes memory stale = abi.encodeWithSelector(V4PoolObserver.NoPrice.selector, observer.STALE_PRICE());
        // the reader stopped: no price after STALE
        _pass(observer.STALE() + 1);
        uint256 t = vm.getBlockTimestamp() + 600;
        vm.prank(user);
        vm.expectRevert(stale);
        IVaultT(VAULT).deposit(ID_U, 24e6, 12e18, 1000, 0, true, true, t, address(0));
        vm.prank(user);
        vm.expectRevert(stale);
        IVaultT(VAULT).increaseLiquidity(a, 10e6, 5e18, t);
        vm.prank(GAS_BANK);
        vm.expectRevert(stale);
        IVaultT(VAULT).executeKeeperAction(a, 1);
        uint256 g = IERC20(USDG).balanceOf(user);
        vm.prank(user);
        IVaultT(VAULT).withdraw(a, false);
        assertGt(IERC20(USDG).balanceOf(user), g, "withdrawn with no price");
        _clean();

        // the silence switch: the reader is refused, the price lapses, the exit stays open
        _warm();
        _deposit(ID_U, other, 24e6, 12e18, 1000);
        address silence = observer.OBSERVER_SWITCH();
        vm.prank(satellite);
        IVaultO(VAULT).setFeeExempt(silence, true);
        vm.prank(reader);
        vm.expectRevert(V4PoolObserver.Silenced.selector);
        observer.pokeMany(watched);
        _pass(observer.STALE() + 1);
        t = vm.getBlockTimestamp() + 600;
        vm.prank(user);
        vm.expectRevert(stale);
        IVaultT(VAULT).deposit(ID_U, 24e6, 12e18, 1000, 0, true, true, t, address(0));
        g = IERC20(USDG).balanceOf(user);
        vm.prank(user);
        IVaultT(VAULT).withdraw(b, false);
        assertGt(IERC20(USDG).balanceOf(user), g, "withdrawn while silenced");
        // switched off: the reads resume and the price comes back, on a new history (owner
        // decision, 2026-12-06: a gap longer than STALE sets the old one aside)
        vm.prank(satellite);
        IVaultO(VAULT).setFeeExempt(silence, false);
        uint256 back = vm.getBlockTimestamp();
        _warm();
        (, uint32[] memory times) = observer.history(_id(_uKey()));
        for (uint256 i; i < times.length; ++i) assertGe(times[i], back, "no sample from before the silence");
        _deposit(ID_U, user, 24e6, 12e18, 1000);
        _clean();
    }

    /// The facade answers no window it has not checked: asked for none (every secondsAgo 0, or an
    /// empty list) it reverts ZeroWindow instead of answering zeros (V4 stack audit 2026-12-06;
    /// inherited from the second adapter's facade). A window with a 0 in it is answered as before.
    function test_observe_refuses_a_window_of_nothing() public {
        (, V4ObservedPoolFacade f) = _list(_uKey(), T_U, L_DOLLAR, ID_U);
        _warm();
        vm.expectRevert(V4ObservedPoolFacade.ZeroWindow.selector);
        f.observe(new uint32[](1));
        vm.expectRevert(V4ObservedPoolFacade.ZeroWindow.selector);
        f.observe(new uint32[](2));
        vm.expectRevert(V4ObservedPoolFacade.ZeroWindow.selector);
        f.observe(new uint32[](0));
        // [300, 0], as the vault and the keeper ask: the pool's own price, checked against the median
        uint32[] memory ago = new uint32[](2);
        ago[0] = 300;
        (int56[] memory cum, ) = f.observe(ago);
        assertEq(cum[1] - cum[0], int56(T_U) * 300);
        assertEq(adapter.getTWAPTick(address(f), 300), T_U);
        // pushed past the bound: [300, 0] refuses, and [0] still answers nothing
        _pushTo(_uKey(), f, observer.median(_id(_uKey())) + 101);
        vm.expectRevert(V4ObservedPoolFacade.PriceOutOfBounds.selector);
        f.observe(ago);
        vm.expectRevert(V4ObservedPoolFacade.ZeroWindow.selector);
        f.observe(new uint32[](1));
    }

    // ---------- the re-read after every add ----------

    function test_the_price_is_read_again_after_every_add() public {
        deployCodeTo("HookAdapter.t.sol:TestHook", abi.encode(POOL_MANAGER), HOOK);
        TestHook hook = TestHook(payable(HOOK));
        _list(_hookedKey(), T_U, L_DOLLAR, ID_HOOKED);
        _warm();
        deal(UNP, HOOK, 1e24);
        uint256 t = vm.getBlockTimestamp() + 600;
        // a push the hook makes after the add and leaves standing: the re-read against the median refuses it
        hook.set(2, address(0), 5_000e18);
        vm.prank(user);
        vm.expectRevert(V4ObservedPoolFacade.PriceOutOfBounds.selector);
        IVaultT(VAULT).deposit(ID_HOOKED, 240e6, 120e18, 1000, 0, true, true, t, address(0));
        // one that stays inside the bound is an ordinary trade: the add stands
        hook.set(2, address(0), 50e18);
        _deposit(ID_HOOKED, user, 240e6, 120e18, 1000);
        // pushed before the add and put back after it: the add would cost more than offered, and fails
        hook.set(1, address(0), 5_000e18);
        vm.prank(user);
        vm.expectPartialRevert(MAXIMUM_AMOUNT_EXCEEDED);
        IVaultT(VAULT).deposit(ID_HOOKED, 240e6, 120e18, 1000, 0, true, true, t, address(0));
        hook.set(0, address(0), 0);
        _clean();
    }

    /// Add funds on a pool with a hook: the vault's increaseLiquidity calls the adapter's, which
    /// first takes the position's fees out of the pool (a decrease by nothing: it calls no hook,
    /// the remove permissions are refused) and then adds. A push the hook makes after that add and
    /// leaves standing is refused by the re-read against the median, and the whole call with it
    /// (V4 stack audit 2026-12-06: a test it found missing).
    function test_a_push_inside_added_funds_is_refused_by_the_read_after_the_add() public {
        deployCodeTo("HookAdapter.t.sol:TestHook", abi.encode(POOL_MANAGER), HOOK);
        TestHook hook = TestHook(payable(HOOK));
        (, V4ObservedPoolFacade f) = _list(_hookedKey(), T_U, L_DOLLAR, ID_HOOKED);
        _warm();
        (uint256 pid, uint256 tid) = _deposit(ID_HOOKED, user, 120e6, 60e18, 1000);
        // the pool trades through the band both ways and back: the position has fees in the pool
        for (uint256 i; i < 3; ++i) {
            _pushTo(_hookedKey(), f, T_U - 150);
            _pushTo(_hookedKey(), f, T_U + 150);
        }
        _pushTo(_hookedKey(), f, T_U);
        IPositionManagerV4Min pm = IPositionManagerV4Min(POSITION_MANAGER);
        uint128 liq0 = pm.getPositionLiquidity(tid);
        deal(UNP, HOOK, 1e24);
        uint256 t = vm.getBlockTimestamp() + 600;
        // pushed after the add and left standing: refused, the fee take with it
        hook.set(2, address(0), 5_000e18);
        vm.prank(user);
        vm.expectRevert(V4ObservedPoolFacade.PriceOutOfBounds.selector);
        IVaultT(VAULT).increaseLiquidity(pid, 24e6, 12e18, t);
        assertEq(pm.getPositionLiquidity(tid), liq0, "the position is as it was");
        assertEq(adapter.held0(tid) + adapter.held1(tid), 0, "its fees are still in the pool");
        // a push that stays inside the bound is an ordinary trade: the add stands, the fees taken first
        hook.set(2, address(0), 50e18);
        vm.prank(user);
        IVaultT(VAULT).increaseLiquidity(pid, 24e6, 12e18, t);
        assertGt(pm.getPositionLiquidity(tid), liq0, "the add stands");
        assertGt(adapter.held0(tid), 0, "the USDG fees were taken before the add");
        assertGt(adapter.held1(tid), 0, "and the UNP fees");
        hook.set(0, address(0), 0);
        vm.prank(user);
        IVaultT(VAULT).harvest(pid);
        _clean();
    }

    /// A keeper's rebalance on a pool with a hook: the re-mint goes through the adapter's mint, and
    /// a push the hook makes after that add and leaves standing is refused by the re-read against
    /// the median. The whole rebalance reverts (the library's mint is in no try) and the old range
    /// stays as it was; a push inside the bound is an ordinary trade and the rebalance goes through
    /// (V4 stack audit 2026-12-06: a test it found missing).
    function test_a_push_inside_a_rebalance_mint_is_refused_by_the_read_after_the_add() public {
        deployCodeTo("HookAdapter.t.sol:TestHook", abi.encode(POOL_MANAGER), HOOK);
        TestHook hook = TestHook(payable(HOOK));
        (, V4ObservedPoolFacade f) = _list(_hookedKey(), T_U, L_DOLLAR, ID_HOOKED);
        _warm();
        (uint256 pid, uint256 oldTid) = _deposit(ID_HOOKED, user, 240e6, 120e18, 180);
        // UNP falls about 14%: the band is left holding UNP alone, and the reads follow
        _pushTo(_hookedKey(), f, T_U + 1500);
        _rounds(66);
        assertEq(observer.median(_id(_hookedKey())), T_U + 1500);
        vm.prank(GAS_BANK);
        IVaultT(VAULT).executeKeeperAction(pid, 1);
        IPositionManagerV4Min pm = IPositionManagerV4Min(POSITION_MANAGER);
        uint256 next = pm.nextTokenId();
        uint128 liq0 = pm.getPositionLiquidity(oldTid);
        deal(UNP, HOOK, 1e24);
        // pushed after the re-mint's add and left standing: the rebalance is refused whole
        hook.set(2, address(0), 5_000e18);
        vm.prank(GAS_BANK);
        vm.expectRevert(V4ObservedPoolFacade.PriceOutOfBounds.selector);
        IVaultT(VAULT).executeKeeperAction(pid, 2);
        assertEq(pm.nextTokenId(), next, "no new range");
        assertEq(pm.getPositionLiquidity(oldTid), liq0, "the old range is as it was");
        (, , uint128 kept, ) = caps.ranges(oldTid);
        assertEq(kept, liq0, "and so is its record");
        // inside the bound: the rebalance goes through
        hook.set(2, address(0), 50e18);
        vm.prank(GAS_BANK);
        IVaultT(VAULT).executeKeeperAction(pid, 2);
        assertEq(pm.nextTokenId(), next + 1, "a new range replaced the old one");
        (, , uint128 gone, ) = caps.ranges(oldTid);
        (, , uint128 liq, ) = caps.ranges(next);
        assertEq(gone, 0, "the old range left the record");
        assertGt(liq, 0, "the new one is in it");
        hook.set(0, address(0), 0);
        _clean();
    }

    // ---------- the keeper ----------

    /// The pool's record of every range is kept through a keeper's rebalance, and a rebalance is
    /// never capped: here the pool is over its cap by the market alone, refuses new money, and the
    /// rebalance still goes through.
    function test_a_rebalance_carries_the_pool_total_and_is_never_capped() public {
        (uint24 iu, V4ObservedPoolFacade f) = _list(_uKey(), T_U, L_DOLLAR, ID_U);
        bytes32 id = _id(_uKey());
        _warm();
        uint256[10] memory pids;
        uint256 oldTid;
        for (uint256 i; i < 10; ++i) {
            uint256 tid;
            (pids[i], tid) = _deposit(ID_U, user, 240e6, 120e18, 180);
            if (i == 0) oldTid = tid;
        }
        // UNP falls about 14%: every band is left holding UNP alone, and the reads follow
        _pushTo(_uKey(), f, T_U + 1500);
        _rounds(66);
        assertEq(observer.median(id), T_U + 1500);
        // new money at the new price, up to the pool's cap
        _deposit(ID_U, other, 240e6, _atTick(240e6, T_U + 1500), 180);
        uint256 room = caps.POOL_CAP() - caps.poolValue(iu) - 30e6;
        _deposit(ID_U, other, room / 2, _atTick(room / 2, T_U + 1500), 180);
        emit log_named_uint("the pool before the recovery, dollars (6 dp)", caps.poolValue(iu));
        assertLe(caps.poolValue(iu), caps.POOL_CAP());
        // UNP recovers part of the fall, not as far as the old bands: they gain, the pool passes its cap
        _pushTo(_uKey(), f, T_U + 200);
        _rounds(66);
        assertEq(observer.median(id), T_U + 200);
        uint256 v0 = caps.poolValue(iu);
        emit log_named_uint("the pool after it, dollars (6 dp)", v0);
        assertGt(v0, caps.POOL_CAP(), "over the cap by the market alone");
        vm.prank(user);
        vm.expectRevert(V4ObservedCaps.PoolCapExceeded.selector);
        IVaultT(VAULT).deposit(ID_U, 24e6, 12e18, 1000, 0, true, true, vm.getBlockTimestamp() + 600, address(0));
        // the keeper rebalances the first of the old bands: no new money, so no cap
        uint256 entry0 = caps.totalEntry();
        uint256 live0 = caps.liveCount(iu);
        vm.startPrank(GAS_BANK);
        IVaultT(VAULT).executeKeeperAction(pids[0], 1);
        IVaultT(VAULT).executeKeeperAction(pids[0], 2);
        vm.stopPrank();
        uint256 newTid = IPositionManagerV4Min(POSITION_MANAGER).nextTokenId() - 1;
        assertGt(newTid, oldTid, "a new range replaced the old one");
        (, , uint128 gone, ) = caps.ranges(oldTid);
        (, , uint128 liq, uint80 entry) = caps.ranges(newTid);
        assertEq(gone, 0, "the old range left the record");
        assertGt(liq, 0, "the new one is in it");
        assertGt(entry, 0, "with the entry value it carried");
        assertEq(caps.liveCount(iu), live0);
        assertApproxEqRel(caps.poolValue(iu), v0, 0.002e18, "the pool's total carried through");
        assertEq(caps.totalEntry(), entry0, "and all of the entry value with it");
        _clean();
    }

    /// A rebalance whose old range earned fees in both tokens: the fees in the token the new range
    /// cannot hold go to the owner, the others compound. The new range carries ALL the entry value
    /// of the principal it puts back (Checker LOW 3 at 94d9507: it fell by the share of the fees
    /// paid out, at every rebalance).
    function test_a_rebalance_carries_all_its_entry_value_when_fees_are_paid_out() public {
        (, V4ObservedPoolFacade f) = _list(_uKey(), T_U, L_DOLLAR, ID_U);
        bytes32 id = _id(_uKey());
        _warm();
        (uint256 pid, uint256 oldTid) = _deposit(ID_U, user, 240e6, 120e18, 180);
        (, , , uint80 entry0) = caps.ranges(oldTid);
        // the pool trades through the band both ways: the position earns fees in USDG and in UNP
        for (uint256 i; i < 6; ++i) {
            _pushTo(_uKey(), f, T_U - 150);
            _pushTo(_uKey(), f, T_U + 150);
        }
        // UNP falls about 14%: the band is left holding UNP alone, and the reads follow
        _pushTo(_uKey(), f, T_U + 1500);
        _rounds(66);
        assertEq(observer.median(id), T_U + 1500);
        uint256 usdg0 = IERC20(USDG).balanceOf(user);
        vm.startPrank(GAS_BANK);
        IVaultT(VAULT).executeKeeperAction(pid, 1);
        IVaultT(VAULT).executeKeeperAction(pid, 2);
        vm.stopPrank();
        uint256 paidOut = IERC20(USDG).balanceOf(user) - usdg0;
        emit log_named_uint("USDG fees the rebalance paid the owner (6 dp)", paidOut);
        emit log_named_uint("the position's entry value (6 dp)", entry0);
        assertGt(paidOut * 200, uint256(entry0), "more than half a percent of the position went to the owner");
        uint256 newTid = IPositionManagerV4Min(POSITION_MANAGER).nextTokenId() - 1;
        assertGt(newTid, oldTid, "a new range replaced the old one");
        (, , uint128 liq, uint80 entry1) = caps.ranges(newTid);
        assertGt(liq, 0);
        assertEq(entry1, entry0, "the new range carries all the entry value");
        assertEq(caps.totalEntry(), uint256(entry0));
        _clean();
    }

    // ---------- native ETH ----------

    function test_a_pool_of_native_eth_lives_a_full_life() public {
        int24 cw = _wethTick();
        (uint24 ie, ) = _list(_ethKey(), cw + T_U, L_WETH, ID_ETH);
        _warm();
        uint256 w = _atTickInverse(200e6, cw);
        (uint256 pid, ) = _deposit(ID_ETH, user, w, 100e18, 1000);
        _clean();
        assertGt(caps.poolValue(ie), 300e6);
        assertLe(caps.poolValue(ie), caps.POSITION_CAP());
        vm.prank(user);
        IVaultT(VAULT).increaseLiquidity(pid, w / 10, 10e18, vm.getBlockTimestamp() + 600);
        _clean();
        // trade the pool both ways through the band, so the position earns fees, then harvest them
        vm.deal(address(swapper), 1 ether);
        swapper.swap(_ethKey(), true, 1 ether);
        swapper.swap(_ethKey(), false, IERC20(UNP).balanceOf(address(swapper)));
        _pass(61);
        vm.prank(user);
        IVaultT(VAULT).harvest(pid);
        _clean();
        uint256 w1 = IERC20(WETH).balanceOf(user);
        vm.prank(user);
        IVaultT(VAULT).withdraw(pid, false);
        assertGt(IERC20(WETH).balanceOf(user), w1);
        assertEq(user.balance, 0, "paid in WETH, never in ETH");
        assertEq(caps.liveCount(ie), 0);
        assertEq(caps.totalEntry(), 0, "nothing left counted");
        _clean();
    }

    // ---------- money coming back ----------

    /// Fees a position pays while it stays in the pool (a harvest), and ETH forced into the adapter,
    /// are not money coming back (Checker MEDIUM 2 at 94d9507: together they let a deposit of any
    /// size skip every cap).
    function test_harvested_fees_and_forced_eth_never_count_as_money_coming_back() public {
        int24 cw = _wethTick();
        _list(_ethKey(), cw + T_U, L_WETH, ID_ETH);
        _warm();
        Batcher bat = _batcher();
        uint256 pid = bat.deposit(VAULT, ID_ETH, _atTickInverse(200e6, cw), 100e18);
        // the pool trades through the band both ways: the position earns fees
        vm.deal(address(swapper), 1 ether);
        swapper.swap(_ethKey(), true, 1 ether);
        swapper.swap(_ethKey(), false, IERC20(UNP).balanceOf(address(swapper)));
        _pass(61);
        // one ETH forced into the adapter, as a selfdestruct would
        vm.deal(address(adapter), 1 ether);
        // harvest, then deposit 700 dollars of WETH, in one transaction: new money, over the cap
        uint256 w = _atTickInverse(700e6, cw);
        vm.expectRevert(V4ObservedCaps.PositionCapExceeded.selector);
        bat.harvestThenDeposit(VAULT, pid, ID_ETH, WETH, w);
        // the harvest alone goes through and leaves the forced ETH as it was
        vm.prank(address(bat));
        IVaultT(VAULT).harvest(pid);
        assertEq(address(adapter).balance, 1 ether, "the forced ETH is still ETH: never wrapped");
        assertEq(IERC20(WETH).balanceOf(address(adapter)), 0, "and never counted for anybody");
    }

    /// Only one mint for each range emptied in the same transaction brings money back (owner
    /// decision, 2026-12-06): a withdrawal put back as many small positions is new money from the
    /// second on, held to the floor and the caps.
    function test_one_mint_per_emptied_range_brings_money_back() public {
        (uint24 iu, ) = _list(_uKey(), T_U, L_DOLLAR, ID_U);
        _warm();
        Batcher bat = _batcher();
        uint256 pid = bat.deposit(VAULT, ID_U, 240e6, 120e18);
        uint256 e = caps.totalEntry();
        _pass(61);
        // twenty pieces of about 22 dollars: the first comes back, the second is new money under the floor
        vm.expectRevert(V4ObservedCaps.BelowMinimum.selector);
        bat.withdrawThenSplit(VAULT, pid, ID_U, USDG, UNP, 20);
        // four pieces of about 110 dollars: the first comes back, the other three are new money
        bat.withdrawThenSplit(VAULT, pid, ID_U, USDG, UNP, 4);
        assertEq(caps.liveCount(iu), 4);
        emit log_named_uint("entry value before the split (6 dp)", e);
        emit log_named_uint("entry value after it (6 dp)", caps.totalEntry());
        // the first piece carries the share of the released entry value it put back, the other three
        // their own (the exit and entry fees, 1% each, are what is missing)
        assertLe(caps.totalEntry(), e);
        assertGt(caps.totalEntry(), e * 96 / 100);
        _clean();
    }

    /// Added funds are always new money, whatever left the pool in the same transaction.
    function test_added_funds_are_always_new_money() public {
        _list(_uKey(), T_U, L_DOLLAR, ID_U);
        _warm();
        Batcher bat = _batcher();
        uint256 a = bat.deposit(VAULT, ID_U, 240e6, 120e18);
        uint256 b = bat.deposit(VAULT, ID_U, 240e6, 120e18);
        _pass(61);
        // one position's money added to the other: about 880 dollars in one position, refused
        vm.expectRevert(V4ObservedCaps.PositionCapExceeded.selector);
        bat.withdrawThenAdd(VAULT, a, b, USDG, UNP);
    }

    // ---------- what the caps do not stop ----------

    /// Reported for the owner and the Auditor (design section 7): a wallet that is a contract
    /// withdraws two of its positions and deposits what they paid as ONE position, in one
    /// transaction. That one mint replaces a range emptied in the same transaction, and the money a
    /// pool's emptied ranges released is shared by the mints that replace them (as a re-cut's must
    /// be), so it all comes back: the one position ends over POSITION_CAP. Neither the pool's total
    /// nor the global total grows (but for the released ranges' fees: none here).
    function test_known_limit_two_positions_merged_in_one_transaction_pass_the_position_cap() public {
        (uint24 iu, ) = _list(_uKey(), T_U, L_DOLLAR, ID_U);
        _warm();
        Batcher bat = new Batcher();
        deal(USDG, address(bat), 1_000e6);
        deal(UNP, address(bat), 1_000e18);
        bat.approve(USDG, VAULT);
        bat.approve(UNP, VAULT);
        uint256 p1 = bat.deposit(VAULT, ID_U, 240e6, 120e18);
        uint256 p2 = bat.deposit(VAULT, ID_U, 240e6, 120e18);
        uint256 v = caps.poolValue(iu);
        uint256 e = caps.totalEntry();
        _pass(61);
        uint256 tid = IPositionManagerV4Min(POSITION_MANAGER).nextTokenId();
        bat.withdrawTwoAndDepositOnce(VAULT, p1, p2, ID_U, USDG, UNP);
        (, , uint128 liq, ) = caps.ranges(tid);
        assertGt(liq, 0);
        assertEq(caps.liveCount(iu), 1);
        uint256 one = caps.poolValue(iu);
        emit log_named_uint("the merged position, dollars (6 dp)", one);
        assertGt(one, caps.POSITION_CAP(), "one position over the position cap");
        assertLe(one, v, "the pool's total did not grow");
        assertLe(caps.totalEntry(), e, "nor the global total");
    }

    // ---------- gas ----------

    /// One round, a transaction of its own: the suite is isolated, so every account and slot
    /// starts cold and every slot's original value is its value before the round, as on chain.
    function _measure(bytes32[] memory ids) internal returns (uint256 gas) {
        vm.prank(reader);
        observer.pokeMany(ids);
        gas = vm.lastCallGas().gasTotalUsed;
        _pass(20);
    }

    /// the 21,000 of a transaction and its calldata (16 a non-zero byte, 4 a zero byte)
    function _intrinsicOf(bytes memory data) internal pure returns (uint256 g) {
        g = 21_000;
        for (uint256 i; i < data.length; ++i) g += data[i] == 0 ? 4 : 16;
    }

    /// EIP-7623's calldata floor (Prague): 21,000 and 10 a token, a zero byte one token, a non-zero
    /// byte four. A transaction pays the floor when it is more than 21,000 + calldata + execution.
    function _floorOf(bytes memory data) internal pure returns (uint256 g) {
        g = 21_000;
        for (uint256 i; i < data.length; ++i) g += data[i] == 0 ? 10 : 40;
    }

    function test_gas_of_pokeMany_for_1_and_20_pools() public {
        // twenty-one initialised pools: the observer reads any pool, registered or not
        uint24[4] memory fees = [uint24(100), 500, 3000, 10_000];
        int24[5] memory sp = [int24(1), 10, 50, 60, 200];
        bytes32[] memory twenty = new bytes32[](20);
        for (uint256 i; i < 4; ++i) {
            for (uint256 j; j < 5; ++j) {
                PoolKey memory key = _key(USDG, UNP, fees[i], sp[j], address(0));
                IPoolManagerH(POOL_MANAGER).initialize(key, LibSqrtPrice.sqrtPriceAtTick(T_U));
                twenty[i * 5 + j] = _id(key);
            }
        }
        PoolKey memory k1 = _key(USDG, UNP, 2000, 40, address(0));
        IPoolManagerH(POOL_MANAGER).initialize(k1, LibSqrtPrice.sqrtPriceAtTick(T_U));
        bytes32[] memory one = new bytes32[](1);
        one[0] = _id(k1);
        GasProbe probe = new GasProbe();
        _measureSet("1 pool", one, probe);
        _measureSet("20 pools", twenty, probe);
        emit log_named_uint("L2 base fee at the fork block, wei", block.basefee);
        emit log_named_int("WETH tick in the curated pools", _wethTick());
    }

    /// The first three rounds of fresh pools (a period opened, a read added, the first sample),
    /// then the steady state, once each ring has wrapped: per minute one round closes a period
    /// and two add a read.
    function _measureSet(string memory name, bytes32[] memory ids, GasProbe probe) internal {
        bytes memory data = abi.encodeCall(V4PoolObserver.pokeMany, (ids));
        uint256 intrinsic = _intrinsicOf(data);
        uint256 floor = _floorOf(data);
        // calibration: forge's figure for an isolated call of an empty function with the same
        // calldata is exactly EIP-7623's floor, the gas a receipt would show for that transaction
        // (21,000 + calldata + a few hundred gas of execution is below it). So every figure below
        // is a whole transaction's gas: the 21,000, the calldata and the execution.
        vm.prank(reader);
        probe.pokeMany(ids);
        uint256 bare = vm.lastCallGas().gasTotalUsed;
        assertGt(floor, intrinsic + 300);
        assertEq(bare, floor, "an isolated call's figure is the whole transaction's gas");
        emit log_named_string("---- pokeMany of", name);
        emit log_named_uint("21,000 + calldata, computed", intrinsic);
        emit log_named_uint("EIP-7623 calldata floor, computed", floor);
        emit log_named_uint("an empty function with that calldata, transaction gas", bare);
        emit log_named_uint("first read ever (opens a period), transaction gas", _measure(ids));
        emit log_named_uint("second read (joins it), transaction gas", _measure(ids));
        emit log_named_uint("third read (the first sample), transaction gas", _measure(ids));
        for (uint256 i; i < 40; ++i) _measure(ids);
        // the next three rounds: one closes a period, two join; find which by the newest sample
        uint256 closeGas;
        uint256 joinGas;
        for (uint256 i; i < 3; ++i) {
            (, uint32[] memory times0) = observer.history(ids[0]);
            uint256 g = _measure(ids);
            (, uint32[] memory times1) = observer.history(ids[0]);
            if (times1[0] != times0[0]) closeGas = g;
            else joinGas = g;
        }
        assertGt(joinGas, floor, "above the floor: 21,000 + calldata + execution");
        assertGt(closeGas, joinGas);
        emit log_named_uint("steady state, a round that closes a period, transaction gas", closeGas);
        emit log_named_uint("steady state, a round that joins one, transaction gas", joinGas);
        uint256 perMinute = closeGas + 2 * joinGas;
        emit log_named_uint("per minute (three rounds), gas", perMinute);
        emit log_named_uint("per day (4,320 rounds), gas", perMinute * 1440);
    }

    /// What valuing a pool costs per live range in it: POOL_CAP walks every live range after every
    /// add of new money in that pool. Measured on poolValue alone and inside a whole deposit.
    function test_gas_of_the_pool_walk_per_position() public {
        (uint24 iu, ) = _list(_uKey(), T_U, L_DOLLAR, ID_U);
        _warm();
        uint256 intrinsic = _intrinsicOf(abi.encodeCall(V4ObservedCaps.poolValue, (iu)));
        uint256[3] memory sizes = [uint256(1), 10, 40];
        uint256[3] memory gas;
        // every deposit takes the same band; the first one also pays for creating its ticks, so the
        // deposit figures start from the second
        uint256 secondDeposit;
        uint256 lastDeposit;
        uint256 have;
        for (uint256 s; s < 3; ++s) {
            while (have < sizes[s]) {
                vm.prank(user);
                IVaultT(VAULT).deposit(ID_U, 50e6, 25e18, 1000, 0, true, true, vm.getBlockTimestamp() + 600, address(0));
                uint256 g = vm.lastCallGas().gasTotalUsed;
                if (have == 1) secondDeposit = g;
                lastDeposit = g;
                ++have;
            }
            caps.poolValue(iu);
            gas[s] = vm.lastCallGas().gasTotalUsed - intrinsic;
            emit log_named_uint(string.concat("poolValue with ", vm.toString(sizes[s]), " live ranges, execution gas"), gas[s]);
        }
        emit log_named_uint("per live range (10 to 40), gas", (gas[2] - gas[1]) / 30);
        emit log_named_uint("a deposit beside 1 live range, transaction gas", secondDeposit);
        emit log_named_uint("a deposit beside 39 live ranges, transaction gas", lastDeposit);
        emit log_named_uint("a deposit, per live range beside it, gas", (lastDeposit - secondDeposit) / 38);
        assertEq(caps.liveCount(iu), 40);
    }
}
