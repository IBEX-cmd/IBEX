// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Script.sol";
import "forge-std/StdCheats.sol";
import { V4PoolObserver } from "../src/v4/V4PoolObserver.sol";
import { UniswapV4ObservedAdapter } from "../src/v4/UniswapV4ObservedAdapter.sol";
import { V4ObservedCaps } from "../src/v4/V4ObservedCaps.sol";
import { V4ObservedFacadeFactory } from "../src/v4/V4ObservedFacadeFactory.sol";
import { V4ObservedPoolFacade } from "../src/v4/V4ObservedPoolFacade.sol";
import { PoolKey } from "../src/interfaces/IUniswapV4.sol";
import { LibSqrtPrice } from "../src/v2/libraries/LibSqrtPrice.sol";
import { LibMulDiv } from "../src/v2/libraries/LibMulDiv.sol";
import { ISatelliteV4, IVaultV4, IERC20V4 } from "./CheckV4Launch.s.sol";
import { TestToken, OutsideLP } from "../test/v4/ObservedAdapter.t.sol";
import { MockArbSys } from "../test/v4/Observer.t.sol";

interface IPoolManagerInitO { function initialize(PoolKey memory key, uint160 sqrtPriceX96) external returns (int24 tick); }
interface IListingO {
    function listingVenue(address positionAdapter) external view returns (bool open, address rewardAdapter);
    function listingFee() external view returns (uint256);
    function listPool(address positionAdapter, address tokenA, address tokenB, uint24 fee) external payable returns (bytes32);
    function feeExempt(address) external view returns (bool);
    function setFeeExempt(address user, bool exempt) external;
    function authorizedKeepers(address) external view returns (bool);
}

/// The read-only check of the price observer's launch (scripts/launch_observer.sh,
/// docs/design_v4_price_observer.md), run after each deployment and before every queued call. It
/// never broadcasts. Whatever exists is checked:
///   OBSERVER  holds THIS build's V4PoolObserver (a copy is deployed in simulation with the same
///             constructor arguments and compared byte for byte), on this vault, PoolManager and gas bank;
///   FACTORY   holds this build's V4ObservedFacadeFactory;
///   ADAPTER   holds this build's UniswapV4ObservedAdapter, built on this PositionManager, price
///             reference, vault, WETH, observer and factory. The adapter makes its caps contract in its
///             constructor, so its code differs from a copy's in exactly one place, the caps' address:
///             the copy's code is compared with that address put back. The caps hold this build's code
///             with this adapter, observer and reference.
///   READER    (when given) is the reader the observer names, or the observer names none yet and the
///             queued setReader(READER) is rehearsed through the satellite, as its owner; the queue id
///             is printed for the shell to compare with its own calldata.
/// With all three, a full observed pool is rehearsed on the live state with a token nobody prices:
/// register (and the refusals), the listing (public listPool once the venue is open, else as the
/// satellite), no price before the reads, the reader's rounds, a deposit, Add funds, a deposit over
/// the position cap and Add funds under the minimum refused, requestPrice once a day, a withdrawal
/// with no price; the adapter keeps nothing and the caps count back to where they were.
/// With FACADE, V4_ID and the pool's key, IBEX's own first listing is checked as well: the facade is
/// the adapter's record for the key, and addPoolDirect is queued and executed through the satellite,
/// as its owner, followed by a deposit, Add funds and a withdrawal on that pool (its queue id printed).
///
///   DIAMOND=… POOL_MANAGER=… GAS_BANK=… POSITION_MANAGER=… REF=… WETH=… USDG=… \
///   [OBSERVER=…] [FACTORY=…] [ADAPTER=…] [READER=…] \
///   [FACADE=… V4_ID=… CURRENCY0=… CURRENCY1=… POOL_FEE=… POOL_SPACING=… HOOKS=…] \
///   forge script script/CheckObservedLaunch.s.sol:CheckObservedLaunch --rpc-url $RPC --fork-block-number $(cast block-number --rpc-url $RPC)
contract CheckObservedLaunch is Script, StdCheats {
    struct Cfg { address diamond; address poolManager; address gasBank; address posm; address ref; address weth; address usdg;
        address observer; address factory; address adapter; address reader; }

    /// the rehearsal pool's starting tick, mid-spacing: the test token at about 1.99 dollars
    int24 constant T_TEST = 269_430;
    int256 constant L_TEST = 2.7e17;      // about 100,000 dollars a side over +-100 spacings

    function run() external virtual {
        require(!vm.isContext(VmSafe.ForgeContext.ScriptBroadcast), "this check never broadcasts");
        require(block.chainid == 4663, "not Robinhood Chain (4663)");
        require(block.timestamp + 1 hours > vm.unixTime() / 1000, "simulating at an old block: pass --fork-block-number $(cast block-number)");
        Cfg memory c;
        c.diamond = vm.envAddress("DIAMOND"); c.poolManager = vm.envAddress("POOL_MANAGER"); c.gasBank = vm.envAddress("GAS_BANK");
        c.posm = vm.envAddress("POSITION_MANAGER"); c.ref = vm.envAddress("REF"); c.weth = vm.envAddress("WETH"); c.usdg = vm.envAddress("USDG");
        c.observer = vm.envOr("OBSERVER", address(0)); c.factory = vm.envOr("FACTORY", address(0));
        c.adapter = vm.envOr("ADAPTER", address(0)); c.reader = vm.envOr("READER", address(0));

        if (c.observer == address(0)) { console2.log("no observer yet: nothing to check"); return; }
        V4PoolObserver obs = V4PoolObserver(c.observer);
        _same(c.observer, address(new V4PoolObserver(c.diamond, c.poolManager, c.gasBank)), "the observer");
        require(address(obs.vault()) == c.diamond && address(obs.poolManager()) == c.poolManager && address(obs.gasBank()) == c.gasBank,
            "the observer is not on this vault, PoolManager or gas bank");
        require(c.observer.code.length <= 24_576, "the observer is over the chain's contract size limit");
        console2.log("observer: this build's code at", c.observer);
        console2.log("  its reader now", obs.reader());
        console2.log("  silenced (the switch's fee-exempt flag)", IListingO(c.diamond).feeExempt(obs.OBSERVER_SWITCH()));
        if (c.reader != address(0)) {
            require(obs.reader() == address(0) || obs.reader() == c.reader, "the observer names another reader than READER");
            require(!IListingO(c.diamond).authorizedKeepers(c.reader), "READER is one of the vault's keepers: the observer refuses it");
        }

        if (c.factory == address(0)) { console2.log("no facade factory yet: checked as far as the observer"); return; }
        _same(c.factory, address(new V4ObservedFacadeFactory()), "the facade factory");
        console2.log("facade factory: this build's code at", c.factory);

        if (c.adapter == address(0)) { console2.log("no adapter yet: checked as far as the facade factory"); return; }
        UniswapV4ObservedAdapter adapter = UniswapV4ObservedAdapter(payable(c.adapter));
        V4ObservedCaps caps = adapter.caps();
        {
            UniswapV4ObservedAdapter copy = new UniswapV4ObservedAdapter(c.posm, c.ref, c.diamond, c.weth, c.observer, c.factory);
            require(c.adapter.code.length > 0, "no code at the address given for the adapter");
            bytes memory expect = _swapAddress(address(copy).code, address(copy.caps()), address(caps));
            require(keccak256(c.adapter.code) == keccak256(expect), "the position adapter on chain is NOT this build");
        }
        require(adapter.vault() == c.diamond && adapter.positionManager() == c.posm && adapter.weth() == c.weth
            && address(adapter.observer()) == c.observer && address(adapter.facadeFactory()) == c.factory
            && address(adapter.priceReference()) == c.ref,
            "the adapter is not this vault's, or not on this PositionManager, WETH, observer, factory or reference");
        require(c.adapter.code.length <= 24_576, "the adapter is over the chain's contract size limit");
        vm.prank(c.adapter);
        address capsCopy = address(new V4ObservedCaps(c.observer, c.ref));
        _same(address(caps), capsCopy, "the caps");
        require(caps.adapter() == c.adapter && address(caps.observer()) == c.observer && address(caps.priceReference()) == c.ref
            && caps.quote() == c.usdg && caps.vault() == c.diamond, "the caps are not this adapter's, observer's and reference's");
        console2.log("position adapter: this build's code at", c.adapter);
        console2.log("  its caps: this build's code at", address(caps));
        console2.log("  pools registered on it", adapter.poolCount());

        // ---- in simulation from here: the chain's block-number precompile is not in the fork's EVM
        vm.etch(address(0x64), address(new MockArbSys()).code);
        MockArbSys(address(0x64)).set(block.number);
        address rd = _reader(c, obs);
        if (IListingO(c.diamond).feeExempt(obs.OBSERVER_SWITCH())) {
            // the check runs on the live state: a silenced observer is said, then lifted for the rehearsal only
            console2.log("the observer is SILENCED on chain: the rehearsal lifts the switch in simulation");
            vm.prank(IVaultV4(c.diamond).adminSatellite());
            IListingO(c.diamond).setFeeExempt(obs.OBSERVER_SWITCH(), false);
        }
        _rehearseTestPool(c, rd);
        if (vm.envOr("FACADE", address(0)) != address(0)) _rehearseIbexPool(c, rd);
    }

    function _same(address onChain, address built, string memory what) internal view {
        require(onChain.code.length > 0, string.concat("no code at the address given for ", what));
        require(keccak256(onChain.code) == keccak256(built.code), string.concat(what, " on chain is NOT this build"));
    }

    /// `code` with every 20-byte run equal to `from` replaced by `to`; at least one is required
    function _swapAddress(bytes memory code, address from, address to) internal pure returns (bytes memory) {
        bytes20 f = bytes20(from);
        bytes20 t = bytes20(to);
        uint256 hits;
        for (uint256 i; i + 20 <= code.length; ++i) {
            bytes20 w;
            assembly { w := mload(add(add(code, 32), i)) }
            if (w == f) {
                for (uint256 j; j < 20; ++j) code[i + j] = t[j];
                ++hits;
                i += 19;
            }
        }
        require(hits > 0, "the caps' address is nowhere in the adapter copy's code");
        return code;
    }

    /// The reader the rehearsal reads with: READER, its queued setReader rehearsed through the satellite
    /// when the observer names none yet; with no READER, the observer's own, or a made-up one.
    function _reader(Cfg memory c, V4PoolObserver obs) internal returns (address) {
        ISatelliteV4 sat = ISatelliteV4(IVaultV4(c.diamond).adminSatellite());
        if (c.reader != address(0) && obs.reader() == address(0)) {
            bytes memory data = abi.encodeCall(V4PoolObserver.setReader, (c.reader));
            bytes32 id = keccak256(abi.encode(c.observer, data));
            uint256 eta = sat.eta(id);
            if (eta == 0) { vm.prank(sat.owner()); sat.queue(c.observer, data); eta = sat.eta(id); }
            if (block.timestamp < eta) vm.warp(eta);
            vm.prank(sat.owner());
            sat.execute(c.observer, data);
            require(obs.reader() == c.reader, "setReader executed, but the observer does not name READER");
            console2.log("setReader(READER) was queued and executed through the satellite, in simulation");
            console2.log("the satellite's queue id for setReader:");
            console2.logBytes32(id);
        } else if (obs.reader() == address(0)) {
            vm.prank(address(sat));
            obs.setReader(address(uint160(uint256(keccak256("ibex.observer.launch.rehearsal.reader")))));
            console2.log("no reader yet and none given: the rehearsal names a made-up one, in simulation");
        }
        return obs.reader();
    }

    /// One read of `id` by the reader, `n` times, twenty seconds and two hundred blocks apart.
    function _rounds(address obs, address rd, bytes32 id, uint256 n) internal {
        bytes32[] memory ids = new bytes32[](1);
        ids[0] = id;
        for (uint256 i; i < n; ++i) {
            vm.prank(rd);
            V4PoolObserver(obs).pokeMany(ids);
            vm.warp(block.timestamp + 20);
            MockArbSys(address(0x64)).set(MockArbSys(address(0x64)).n() + 200);
        }
    }

    function _rehearseTestPool(Cfg memory c, address rd) internal {
        UniswapV4ObservedAdapter adapter = UniswapV4ObservedAdapter(payable(c.adapter));
        V4ObservedCaps caps = adapter.caps();
        V4PoolObserver obs = V4PoolObserver(c.observer);
        TestToken unp = new TestToken();
        bool usdgIs0 = c.usdg < address(unp);
        PoolKey memory key = PoolKey({ currency0: usdgIs0 ? c.usdg : address(unp), currency1: usdgIs0 ? address(unp) : c.usdg,
            fee: 3000, tickSpacing: 60, hooks: address(0) });
        bytes32 id = keccak256(abi.encode(key));
        int24 tick = usdgIs0 ? T_TEST : -T_TEST;
        IPoolManagerInitO(c.poolManager).initialize(key, LibSqrtPrice.sqrtPriceAtTick(tick));
        OutsideLP lp = new OutsideLP(c.poolManager);
        deal(c.usdg, address(lp), 1_000_000e6);
        deal(address(unp), address(lp), 1e30);
        lp.add(key, (tick / 60) * 60 - 6000, (tick / 60) * 60 + 6000, L_TEST);

        // refused at registration: both tokens priced, neither priced
        vm.expectRevert(UniswapV4ObservedAdapter.BothTokensPriced.selector);
        adapter.register(PoolKey(c.weth < c.usdg ? c.weth : c.usdg, c.weth < c.usdg ? c.usdg : c.weth, 3000, 60, address(0)));
        {
            TestToken other = new TestToken();
            (address a, address b) = address(unp) < address(other) ? (address(unp), address(other)) : (address(other), address(unp));
            vm.expectRevert(UniswapV4ObservedAdapter.NoTokenPriced.selector);
            adapter.register(PoolKey(a, b, 3000, 60, address(0)));
        }
        (uint24 index, address facadeAddr) = adapter.register(key);
        vm.expectRevert(UniswapV4ObservedAdapter.PoolAlreadyRegistered.selector);
        adapter.register(key);
        V4ObservedPoolFacade facade = V4ObservedPoolFacade(facadeAddr);
        require(address(facade.observer()) == c.observer && facade.poolId() == id && facade.priceReference() == c.ref
            && facade.maxOffsetTicks() == adapter.OBSERVED_BOUND() && facade.hooks() == address(0),
            "the facade is not on this observer and reference, or not born with the observed bound");

        bytes32 vid = _listTest(c, key, index, facadeAddr);
        uint256 entryBefore = caps.totalEntry();
        address user = address(uint160(uint256(keccak256("ibex.observer.launch.rehearsal.user"))));
        deal(c.usdg, user, 10_000e6);
        deal(address(unp), user, 10_000e18);
        vm.startPrank(user);
        IERC20V4(c.usdg).approve(c.diamond, type(uint256).max);
        unp.approve(c.diamond, type(uint256).max);
        vm.stopPrank();

        // no price before the reads: the observer says why, and the vault takes no deposit
        try obs.median(id) returns (int24) { revert("the observer gave a price before any read"); }
        catch (bytes memory err) { require(bytes4(err) == V4PoolObserver.NoPrice.selector, "the observer refused with something else than NoPrice"); }
        vm.prank(user);
        vm.expectRevert();
        IVaultV4(c.diamond).deposit(vid, _a(usdgIs0, 100e6, 50e18), _b(usdgIs0, 100e6, 50e18), 1000, 0, true, true, block.timestamp + 600, address(0));

        // nine minutes of the reader's rounds: a price
        _rounds(c.observer, rd, id, 27);
        int24 med = obs.median(id);
        console2.log("  the median after nine minutes of reads, in ticks", med);

        uint256[2] memory held = [IERC20V4(c.usdg).balanceOf(c.adapter), unp.balanceOf(c.adapter)];
        vm.startPrank(user);
        // about 200 dollars, then 40 more: under the position cap, over the minimum
        uint256 pos = IVaultV4(c.diamond).deposit(vid, _a(usdgIs0, 100e6, 50e18), _b(usdgIs0, 100e6, 50e18), 1000, 0, true, true,
            block.timestamp + 600, address(0));
        IVaultV4(c.diamond).increaseLiquidity(pos, _a(usdgIs0, 20e6, 10e18), _b(usdgIs0, 20e6, 10e18), block.timestamp + 600);
        require(caps.totalEntry() > entryBefore, "the caps did not count the deposit");
        // Add funds of about 8 dollars: under the minimum
        vm.expectRevert(V4ObservedCaps.BelowMinimum.selector);
        IVaultV4(c.diamond).increaseLiquidity(pos, _a(usdgIs0, 4e6, 2e18), _b(usdgIs0, 4e6, 2e18), block.timestamp + 600);
        // about 600 dollars in one deposit: over the position cap
        vm.expectRevert(V4ObservedCaps.PositionCapExceeded.selector);
        IVaultV4(c.diamond).deposit(vid, _a(usdgIs0, 300e6, 150e18), _b(usdgIs0, 300e6, 150e18), 1000, 0, true, true,
            block.timestamp + 600, address(0));
        // a price request, once a day
        adapter.requestPrice(id);
        vm.expectRevert(UniswapV4ObservedAdapter.TooSoon.selector);
        adapter.requestPrice(id);
        vm.stopPrank();

        // an hour later the observer has no price (nobody read): the withdrawal needs none
        vm.warp(block.timestamp + 1 hours);
        MockArbSys(address(0x64)).set(MockArbSys(address(0x64)).n() + 36_000);
        try obs.median(id) returns (int24) { revert("the observer still gave a price an hour after the last read"); } catch { }
        uint256 b0 = IERC20V4(c.usdg).balanceOf(user);
        uint256 b1 = unp.balanceOf(user);
        vm.prank(user);
        IVaultV4(c.diamond).withdraw(pos, false);
        require(IERC20V4(c.usdg).balanceOf(user) > b0 && unp.balanceOf(user) > b1, "the withdrawal did not pay both tokens");
        require(IERC20V4(c.usdg).balanceOf(c.adapter) == held[0] && unp.balanceOf(c.adapter) == held[1],
            "the adapter kept tokens, or sent out tokens it held before");
        require(caps.totalEntry() == entryBefore, "the caps did not count the withdrawal back to where they were");
        console2.log("rehearsed an observed pool: register, listing, reads, deposit, Add funds, caps, request, withdrawal; the adapter kept nothing");
    }

    /// The rehearsal pool listed: by the public listing once the venue is open, else by the satellite.
    function _listTest(Cfg memory c, PoolKey memory key, uint24 index, address facade) internal returns (bytes32 vid) {
        (bool open, ) = IListingO(c.diamond).listingVenue(c.adapter);
        if (open && !IListingO(c.diamond).feeExempt(address(uint160(uint256(keccak256("ibex.listing.closed")))))) {
            address lister = address(uint160(uint256(keccak256("ibex.observer.launch.rehearsal.lister"))));
            uint256 fee = IListingO(c.diamond).listingFee();
            vm.deal(lister, fee);
            vm.prank(lister);
            vid = IListingO(c.diamond).listPool{ value: fee }(c.adapter, key.currency0, key.currency1, index);
            (, , , , , , , address rew) = IVaultV4(c.diamond).approvedPools(vid);
            require(rew == address(0), "a public observed pool was given a reward adapter");
            console2.log("the venue is OPEN: the rehearsal pool was listed by the public listing, with the fee");
        } else {
            vid = keccak256(abi.encode("ibex.observer.launch.rehearsal.pool", block.number));
            vm.prank(IVaultV4(c.diamond).adminSatellite());
            IVaultV4(c.diamond).addPoolDirect(vid, facade, key.currency0, key.currency1, index, key.tickSpacing, c.adapter, address(0), c.posm);
            console2.log("the venue is closed: the rehearsal pool was listed as the satellite");
        }
        (address listed, , , , , bool active, address pa, ) = IVaultV4(c.diamond).approvedPools(vid);
        require(listed == facade && active && pa == c.adapter, "the vault's record of the rehearsal pool is not its facade");
    }

    function _a(bool usdgIs0, uint256 usdgAmt, uint256 otherAmt) internal pure returns (uint256) { return usdgIs0 ? usdgAmt : otherAmt; }
    function _b(bool usdgIs0, uint256 usdgAmt, uint256 otherAmt) internal pure returns (uint256) { return usdgIs0 ? otherAmt : usdgAmt; }

    /// IBEX's own first observed pool: the facade is the adapter's record for the key; addPoolDirect
    /// through the satellite as its owner (unless listed already); then a deposit, Add funds and a
    /// withdrawal on it, at its own price.
    function _rehearseIbexPool(Cfg memory c, address rd) internal {
        UniswapV4ObservedAdapter adapter = UniswapV4ObservedAdapter(payable(c.adapter));
        address facadeAddr = vm.envAddress("FACADE");
        bytes32 v4Id = vm.envBytes32("V4_ID");
        PoolKey memory key = PoolKey({ currency0: vm.envAddress("CURRENCY0"), currency1: vm.envAddress("CURRENCY1"),
            fee: uint24(vm.envUint("POOL_FEE")), tickSpacing: int24(int256(vm.envUint("POOL_SPACING"))), hooks: vm.envAddress("HOOKS") });
        bytes32 id = keccak256(abi.encode(key));
        uint24 index = adapter.indexOf(id);
        require(index != 0 && adapter.facades(index) == facadeAddr, "FACADE is not the adapter's record for this key");
        address token0 = adapter.token0Of(index);
        V4ObservedPoolFacade facade = V4ObservedPoolFacade(facadeAddr);
        require(facade.poolId() == id && address(facade.observer()) == c.observer, "the facade is not this key's, or not on this observer");
        console2.log("IBEX's pool: facade", facadeAddr);
        console2.log("  its bound, in ticks", facade.maxOffsetTicks());
        // the priced side is USDG or WETH: the amounts below are sized for those two
        (, address priced, bool pricedIs0, , , ) = adapter.caps().pools(index);
        require(priced == c.usdg || priced == c.weth, "the pool's priced token is neither USDG nor WETH: this check sizes no deposit for it");

        (address listed, , , , , bool active, , ) = IVaultV4(c.diamond).approvedPools(v4Id);
        if (listed == address(0)) {
            ISatelliteV4 sat = ISatelliteV4(IVaultV4(c.diamond).adminSatellite());
            bytes memory data = abi.encodeCall(IVaultV4.addPoolDirect,
                (v4Id, facadeAddr, token0, key.currency1, index, key.tickSpacing, c.adapter, address(0), c.posm));
            bytes32 qid = keccak256(abi.encode(c.diamond, data));
            uint256 eta = sat.eta(qid);
            if (eta == 0) { vm.prank(sat.owner()); sat.queue(c.diamond, data); eta = sat.eta(qid); }
            if (block.timestamp < eta) vm.warp(eta);
            vm.prank(sat.owner());
            sat.execute(c.diamond, data);
            console2.log("the listing was queued and executed through the satellite, in simulation");
            console2.log("the satellite's queue id for the listing:");
            console2.logBytes32(qid);
        } else {
            require(listed == facadeAddr && active, "the vault lists this id as something else, or as removed");
            console2.log("the pool IS listed on the vault: the rehearsal below runs on the live listing");
        }

        _rounds(c.observer, rd, id, 27);
        int24 med = V4PoolObserver(c.observer).median(id);
        console2.log("  its median after nine minutes of reads, in ticks", med);
        // about 100 dollars of the priced token, and the same at the median of the other
        uint256 p = priced == c.usdg ? 100e6 : 3e16;
        uint256 o = pricedIs0 ? _atTick(p, med) : _atTickInverse(p, med);
        uint256 a0 = pricedIs0 ? p : o;
        uint256 a1 = pricedIs0 ? o : p;
        address user = address(uint160(uint256(keccak256("ibex.observer.launch.rehearsal.ibex-user"))));
        uint256[2] memory held = [IERC20V4(token0).balanceOf(c.adapter), IERC20V4(key.currency1).balanceOf(c.adapter)];
        deal(token0, user, 2 * a0);
        deal(key.currency1, user, 2 * a1);
        vm.startPrank(user);
        _approve(token0, c.diamond);
        _approve(key.currency1, c.diamond);
        uint256 pos = IVaultV4(c.diamond).deposit(v4Id, a0, a1, 1000, 0, true, true, block.timestamp + 600, address(0));
        IVaultV4(c.diamond).increaseLiquidity(pos, a0 / 2, a1 / 2, block.timestamp + 600);
        vm.warp(block.timestamp + 1 hours);
        uint256 b0 = IERC20V4(token0).balanceOf(user);
        uint256 b1 = IERC20V4(key.currency1).balanceOf(user);
        IVaultV4(c.diamond).withdraw(pos, false);
        vm.stopPrank();
        require(IERC20V4(token0).balanceOf(user) > b0 || IERC20V4(key.currency1).balanceOf(user) > b1, "the withdrawal paid nothing");
        require(IERC20V4(token0).balanceOf(c.adapter) == held[0] && IERC20V4(key.currency1).balanceOf(c.adapter) == held[1],
            "the adapter kept tokens, or sent out tokens it held before");
        console2.log("rehearsed on IBEX's pool: deposit, Add funds, withdrawal; the adapter kept nothing");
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

    /// (low-level: a token whose approve returns nothing must not stop the check)
    function _approve(address token, address spender) internal {
        (bool ok, ) = token.call(abi.encodeWithSignature("approve(address,uint256)", spender, type(uint256).max));
        require(ok, "approve failed");
    }
}
