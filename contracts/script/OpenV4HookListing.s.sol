// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Script.sol";
import "forge-std/StdCheats.sol";
import { ListingFacet } from "../src/v2/facets/ListingFacet.sol";
import { ListingInit } from "../src/v2/ListingInit.sol";
import { AdminFacet } from "../src/v2/facets/AdminFacet.sol";
import { IDiamondCut } from "../src/v2/diamond/interfaces/IDiamondCut.sol";
import { IDiamondLoupe } from "../src/v2/diamond/interfaces/IDiamondLoupe.sol";
import { UniswapV4HookAdapter } from "../src/v4/UniswapV4HookAdapter.sol";
import { V4HookFacadeFactory } from "../src/v4/V4HookFacadeFactory.sol";
import { V4HookPoolFacade } from "../src/v4/V4HookPoolFacade.sol";
import { PoolKey } from "../src/interfaces/IUniswapV4.sol";
import { ISatelliteV4, IVaultV4, IERC20V4 } from "./CheckV4Launch.s.sol";

interface IPoolManagerInitH { function initialize(PoolKey memory key, uint160 sqrtPriceX96) external returns (int24 tick); }
interface IPoolIdsH { function poolIds(uint256 i) external view returns (bytes32); }
interface IFacadeSlot0H { function slot0() external view returns (uint160, int24, uint16, uint16, uint16, uint8, bool); }

/// The rehearsal's hook: it runs inside every add (beforeAddLiquidity and afterAddLiquidity, the two
/// permissions the adapter's rule lets through that do) and does nothing there. What a hostile hook
/// does inside an add is the fork suite's (test/v4/HookAdapter.t.sol); this proves the path opens.
contract RehearsalHook {
    struct MLP { int24 tickLower; int24 tickUpper; int256 liquidityDelta; bytes32 salt; }
    function beforeAddLiquidity(address, PoolKey calldata, MLP calldata, bytes calldata) external pure returns (bytes4) {
        return this.beforeAddLiquidity.selector;
    }
    function afterAddLiquidity(address, PoolKey calldata, MLP calldata, int256, int256, bytes calldata)
        external pure returns (bytes4, int256)
    {
        return (this.afterAddLiquidity.selector, 0);
    }
}

/// Open the SECOND Uniswap V4 adapter (hooks, native ETH, a fee the hook sets) to public listing
/// (docs/design_v4_second_adapter.md, 14.3). It never broadcasts: nothing is deployed. The call is a
/// `diamondCut` with NO facet change whose initializer is the ListingInit already on chain: the
/// adapter becomes a venue open to `listPool`, with no reward adapter; its facade factory joins the
/// refused tokens (the four contracts refused on 2026-12-03 stay refused); the fee is left as it is.
///
/// Without DATA it builds the calldata and prints it. With DATA (before queueing and again before
/// executing) it requires DATA to be, byte for byte, what this build makes from the addresses given.
/// Either way it then proves on the live state, in simulation:
///   - ListingInit and the facade factory on chain are this build's code; the adapter is bound to
///     this vault, this PositionManager, this WETH and this factory;
///   - nothing else moves: facets, selectors, fees, the other three venues, the pools, the pause state;
///   - two public listings end to end on V4 pools made for it, each with register, listPool with the
///     fee, a deposit and a withdrawal paid in WETH, never ETH: native ETH / USDG with no hook and a
///     fixed fee, and native ETH / USDG with a test hook that runs inside every add and a fee the hook
///     sets; no reward adapter, now or by refreshRewardAdapter; a hook with a refused permission, a
///     pool that belongs to the first adapter, IBEX's own two pools, a second listing and a missing
///     fee are each refused for the right reason.
///
///   DIAMOND=… SATELLITE=… LISTING_INIT=… HOOK_ADAPTER=… FACTORY=… V4_ADAPTER=… UP_ADAPTER=… UNI_ADAPTER=… \
///   POOL_MANAGER=… WETH=… USDG=… FACADE_PLAIN=… FACADE_HOOKED=… [DATA=0x1f931c1c…] \
///   forge script script/OpenV4HookListing.s.sol:OpenV4HookListing --rpc-url $RPC --fork-block-number $(cast block-number --rpc-url $RPC)
contract OpenV4HookListing is Script, StdCheats {
    uint24 constant DYNAMIC_FEE_FLAG = 0x800000;
    /// beforeAddLiquidity and afterAddLiquidity: the two permissions the rule lets through that run inside an add
    uint160 constant ADD_HOOK_BITS = 0xC00;
    uint160 constant ALL_HOOK_BITS = 0x3FFF;

    struct Cfg { address diamond; address satellite; address init; address adapter; address factory; address v4; address up;
        address uni; address poolManager; address weth; address usdg; address facadePlain; address facadeHooked; }
    struct Before { address treasury; uint256 pools; uint256 total; uint256 entry; uint256 exit; bool paused;
        uint256 fee; bool open; uint256 community; bytes32 loupe; bytes32 venues; uint256 registered; }

    function _cfg() internal view returns (Cfg memory c) {
        c.diamond = vm.envAddress("DIAMOND"); c.satellite = vm.envAddress("SATELLITE"); c.init = vm.envAddress("LISTING_INIT");
        c.adapter = vm.envAddress("HOOK_ADAPTER"); c.factory = vm.envAddress("FACTORY");
        c.v4 = vm.envAddress("V4_ADAPTER"); c.up = vm.envAddress("UP_ADAPTER"); c.uni = vm.envAddress("UNI_ADAPTER");
        c.poolManager = vm.envAddress("POOL_MANAGER"); c.weth = vm.envAddress("WETH"); c.usdg = vm.envAddress("USDG");
        c.facadePlain = vm.envAddress("FACADE_PLAIN"); c.facadeHooked = vm.envAddress("FACADE_HOOKED");
    }

    function _data(Cfg memory c) internal pure returns (bytes memory) {
        ListingInit.Venue[] memory venues = new ListingInit.Venue[](1);
        venues[0] = ListingInit.Venue({ positionAdapter: c.adapter, open: true, rewardAdapter: address(0) });
        address[] memory refused = new address[](1);
        refused[0] = c.factory;
        bytes memory initData = abi.encodeCall(ListingInit.init, (venues, refused, type(uint256).max));   // KEEP_FEE
        return abi.encodeWithSelector(IDiamondCut.diamondCut.selector, new IDiamondCut.FacetCut[](0), c.init, initData);
    }

    /// The factory, about to be refused as a token for good, is no token of a pool the vault lists.
    function _notAListedToken(Cfg memory c) internal view {
        uint256 n = AdminFacet(c.diamond).poolIdsCount();
        for (uint256 i; i < n; ++i) {
            (, address t0, address t1, , , , , ) = IVaultV4(c.diamond).approvedPools(IPoolIdsH(c.diamond).poolIds(i));
            require(c.factory != t0 && c.factory != t1, "the factory is a token of a listed pool");
        }
    }

    function _loupe(address diamond) internal view returns (bytes32) {
        return keccak256(abi.encode(IDiamondLoupe(diamond).facets()));
    }

    /// The other three venues as one hash: the cut must leave each as it was.
    function _venues(Cfg memory c) internal view returns (bytes32) {
        ListingFacet lf = ListingFacet(c.diamond);
        (bool o1, address r1) = lf.listingVenue(c.v4);
        (bool o2, address r2) = lf.listingVenue(c.up);
        (bool o3, address r3) = lf.listingVenue(c.uni);
        return keccak256(abi.encode(o1, r1, o2, r2, o3, r3));
    }

    function run() external {
        require(!vm.isContext(VmSafe.ForgeContext.ScriptBroadcast), "this script never broadcasts: nothing is deployed");
        require(block.chainid == 4663, "not Robinhood Chain (4663)");
        require(block.timestamp + 1 hours > vm.unixTime() / 1000, "simulating at the pinned fork block: pass --fork-block-number $(cast block-number)");
        Cfg memory c = _cfg();
        AdminFacet admin = AdminFacet(c.diamond);
        ListingFacet lf = ListingFacet(c.diamond);
        UniswapV4HookAdapter adapter = UniswapV4HookAdapter(payable(c.adapter));
        require(admin.adminSatellite() == c.satellite, "SATELLITE is not the diamond's satellite");
        require(c.init.code.length > 0 && keccak256(c.init.code) == keccak256(vm.getDeployedCode("ListingInit.sol:ListingInit")),
                "LISTING_INIT does not hold this build's ListingInit");
        require(ListingInit(c.init).KEEP_FEE() == type(uint256).max, "KEEP_FEE is not what this script sends");
        require(c.factory.code.length > 0 && keccak256(c.factory.code) == keccak256(address(new V4HookFacadeFactory()).code),
                "FACTORY does not hold this build's V4HookFacadeFactory");
        require(adapter.vault() == c.diamond && address(adapter.facadeFactory()) == c.factory && adapter.weth() == c.weth
             && address(adapter.poolManager()) == c.poolManager, "HOOK_ADAPTER is not this vault's, or not on this factory, WETH or PoolManager");
        require(c.adapter != c.v4, "HOOK_ADAPTER is the first V4 adapter");
        // IBEX's own two pools on this adapter, as the launch records name them
        require(adapter.facades(1) == c.facadePlain && adapter.facades(2) == c.facadeHooked, "FACADE_PLAIN / FACADE_HOOKED are not the adapter's pools 1 and 2");
        _notAListedToken(c);

        bytes memory data = _data(c);
        bytes memory given = vm.envOr("DATA", bytes(""));
        if (given.length != 0) require(keccak256(given) == keccak256(data), "DATA is NOT the call this build makes from these addresses");

        Before memory b;
        b.treasury = admin.treasury(); b.pools = admin.poolIdsCount(); b.total = admin.totalPositions();
        b.entry = admin.entryFeeBps(); b.exit = admin.exitFeeBps(); b.paused = admin.paused();
        b.fee = lf.listingFee(); b.open = lf.listingOpen(); b.community = lf.communityPoolIdsCount(); b.loupe = _loupe(c.diamond);
        b.venues = _venues(c); b.registered = adapter.poolCount();
        { (bool was,) = lf.listingVenue(c.adapter); require(!was, "this adapter's venue is already open: this call has run"); }

        // through the satellite, as its owner: queue (unless it is queued already), the hour, execute
        ISatelliteV4 sat = ISatelliteV4(c.satellite);
        bytes32 id = keccak256(abi.encode(c.diamond, data));
        uint256 eta = sat.eta(id);
        if (eta == 0) { vm.prank(sat.owner()); sat.queue(c.diamond, data); eta = sat.eta(id); }
        if (block.timestamp < eta) vm.warp(eta);
        vm.prank(sat.owner());
        sat.execute(c.diamond, data);

        { (bool open, address rew) = lf.listingVenue(c.adapter); require(open && rew == address(0), "the venue is not open with no reward adapter"); }
        require(_venues(c) == b.venues, "another venue moved");
        require(_loupe(c.diamond) == b.loupe, "a facet or a selector changed: this call must change none");
        require(admin.treasury() == b.treasury && admin.poolIdsCount() == b.pools && admin.totalPositions() == b.total, "config moved");
        require(admin.adminSatellite() == c.satellite && admin.paused() == b.paused, "satellite or pause state moved");
        require(admin.entryFeeBps() == b.entry && admin.exitFeeBps() == b.exit && admin.performanceFeeBps() == 0, "the fees moved");
        require(lf.listingFee() == b.fee && lf.listingOpen() == b.open && lf.communityPoolIdsCount() == b.community, "the listing terms moved");

        _rehearse(c, b);

        console2.log("checked at block", block.number);
        console2.log(given.length != 0 ? "DATA is this build's call, and it applies: safe to queue (or execute) THIS data:"
                                       : "the call, for satellite.queue(DIAMOND, DATA); execute after 1 h:");
        console2.logBytes(data);
        console2.log("the satellite's queue id for it, keccak256(abi.encode(DIAMOND, DATA)):");
        console2.logBytes32(id);
    }

    function _rehearse(Cfg memory c, Before memory b) internal {
        require(!b.paused, "the vault is paused: the rehearsal cannot list or deposit");
        AdminFacet admin = AdminFacet(c.diamond);
        ListingFacet lf = ListingFacet(c.diamond);
        UniswapV4HookAdapter adapter = UniswapV4HookAdapter(payable(c.adapter));
        address sw = lf.LISTING_SWITCH();
        if (admin.feeExempt(sw)) { vm.prank(c.satellite); admin.setFeeExempt(sw, false); }
        address lister = address(uint160(uint256(keccak256("ibex.v4.hooks.public.rehearsal"))));
        vm.deal(lister, 1 ether);
        require(!admin.feeExempt(lister), "the rehearsal's wallet is fee-exempt");
        (uint160 sqrtP, , , , , , ) = IFacadeSlot0H(c.facadePlain).slot0();   // ETH / USDG, the price both rehearsal pools start at

        // refused at registration: a hook with a refused permission (a removal), and a pool of the first adapter
        vm.expectRevert(UniswapV4HookAdapter.HookNotSupported.selector);
        adapter.register(PoolKey(address(0), c.usdg, 500, 10, _hookAddr(0x200, 0)));
        vm.expectRevert(UniswapV4HookAdapter.BelongsToFirstAdapter.selector);
        adapter.register(PoolKey(c.weth < c.usdg ? c.weth : c.usdg, c.weth < c.usdg ? c.usdg : c.weth, 500, 10, address(0)));

        // IBEX's own two pools can never be listed by the public
        vm.startPrank(lister);
        for (uint24 i = 1; i <= 2; ++i) {
            vm.expectRevert(ListingFacet.PoolAlreadyListed.selector);
            lf.listPool{ value: b.fee }(c.adapter, c.weth, c.usdg, i);
        }
        vm.stopPrank();

        // 1. native ETH / USDG, no hook, a fixed fee nobody uses
        PoolKey memory plain = _freeKey(c, adapter, sqrtP, false);
        bytes32 id1 = _listAndUse(c, b, plain, "plain");
        // 2. native ETH / USDG with a test hook inside every add and a fee the hook sets
        PoolKey memory hooked = _freeKey(c, adapter, sqrtP, true);
        bytes32 id2 = _listAndUse(c, b, hooked, "hooked");
        require(id1 != id2, "two listings, one id");
        require(lf.communityPoolIdsCount() == b.community + 2, "the two listings are not both recorded");
        console2.log("  pools registered on the adapter before the rehearsal", b.registered);
    }

    /// An address with exactly `bits` of the fourteen permission bits, new for this block and try.
    function _hookAddr(uint160 bits, uint256 i) internal view returns (address) {
        uint160 base = uint160(uint256(keccak256(abi.encode("ibex.v4.hooks.public.rehearsal.hook", block.number, i))));
        return address((base & ~ALL_HOOK_BITS) | bits);
    }

    /// A key nobody holds, initialised at ETH / USDG's own price: with no hook a fixed fee that follows
    /// the block (sixteen tries; spacing 13, which IBEX's pools do not use); with the test hook a fresh
    /// hook address each try, the fee set by the hook.
    function _freeKey(Cfg memory c, UniswapV4HookAdapter adapter, uint160 sqrtP, bool withHook) internal returns (PoolKey memory key) {
        for (uint256 i; i < 16; ++i) {
            if (withHook) {
                address h = _hookAddr(ADD_HOOK_BITS, i);
                if (h.code.length != 0) continue;
                vm.etch(h, address(new RehearsalHook()).code);
                key = PoolKey({ currency0: address(0), currency1: c.usdg, fee: DYNAMIC_FEE_FLAG, tickSpacing: 13, hooks: h });
            } else {
                key = PoolKey({ currency0: address(0), currency1: c.usdg, fee: uint24(1 + (block.number + i * 997) % 9999), tickSpacing: 13, hooks: address(0) });
            }
            if (adapter.indexOf(keccak256(abi.encode(key))) != 0) continue;
            try IPoolManagerInitH(c.poolManager).initialize(key, sqrtP) { return key; } catch { }
        }
        revert("sixteen pool keys tried for the rehearsal, every one initialised or registered already");
    }

    function _listAndUse(Cfg memory c, Before memory b, PoolKey memory key, string memory what) internal returns (bytes32 poolId) {
        ListingFacet lf = ListingFacet(c.diamond);
        UniswapV4HookAdapter adapter = UniswapV4HookAdapter(payable(c.adapter));
        address lister = address(uint160(uint256(keccak256("ibex.v4.hooks.public.rehearsal"))));
        vm.startPrank(lister);
        (uint24 index, address facade) = adapter.register(key);
        if (b.fee > 0) {
            vm.expectRevert(ListingFacet.WrongListingFee.selector);
            lf.listPool(c.adapter, c.weth, c.usdg, index);
        }
        uint256 treasuryEth = b.treasury.balance;
        poolId = lf.listPool{ value: b.fee }(c.adapter, c.usdg, c.weth, index);     // the pair in either order, WETH for ETH
        vm.expectRevert(ListingFacet.PoolAlreadyListed.selector);
        lf.listPool{ value: b.fee }(c.adapter, c.weth, c.usdg, index);
        vm.stopPrank();
        require(b.treasury.balance == treasuryEth + b.fee, "the treasury was not paid the listing fee");
        require(lf.isCommunityPool(poolId), "the listing is not recorded");
        {
            (address pool, address t0, address t1, uint24 fee, int24 spacing, bool active, address pa, address rew)
                = IVaultV4(c.diamond).approvedPools(poolId);
            require(pool == facade && t0 == c.weth && t1 == c.usdg && fee == index && spacing == key.tickSpacing
                 && active && pa == c.adapter, "the vault's record of the pool is not the facade and its key, with WETH for ETH");
            require(rew == address(0), "a public V4 pool was given a reward adapter");
        }
        require(V4HookPoolFacade(facade).dynamicFee() == (key.fee == DYNAMIC_FEE_FLAG), "the facade's dynamic-fee flag is not the key's");
        vm.expectRevert(ListingFacet.NothingToUpdate.selector);
        lf.refreshRewardAdapter(poolId);

        // a deposit and a withdrawal by a made-up user, in WETH and USDG; the adapter keeps nothing
        address user = address(uint160(uint256(keccak256(abi.encode("ibex.v4.hooks.public.rehearsal.user", what)))));
        uint256 a0 = 1e17;              // a tenth of a WETH
        uint256 a1 = 1_000 * 1e6;       // a thousand USDG
        uint256[3] memory held = [IERC20V4(c.weth).balanceOf(c.adapter), IERC20V4(c.usdg).balanceOf(c.adapter), c.adapter.balance];
        deal(c.weth, user, a0);
        deal(c.usdg, user, a1);
        vm.startPrank(user);
        IERC20V4(c.weth).approve(c.diamond, type(uint256).max);
        IERC20V4(c.usdg).approve(c.diamond, type(uint256).max);
        uint256 pos = IVaultV4(c.diamond).deposit(poolId, a0, a1, 400, 0, true, true, block.timestamp + 600, address(0));
        vm.warp(block.timestamp + 1 hours);
        IVaultV4(c.diamond).withdraw(pos, false);
        vm.stopPrank();
        // nobody traded in between, so each token comes back whole but for the two 1% fees: a mint at a
        // wrong price would show here as one side short
        require(IERC20V4(c.weth).balanceOf(user) >= a0 * 97 / 100 && IERC20V4(c.usdg).balanceOf(user) >= a1 * 97 / 100,
                "the user got back less than 97% of a token put in");
        require(user.balance == 0, "the user was paid in ETH: the vault pays WETH");
        require(IERC20V4(c.weth).balanceOf(c.adapter) == held[0] && IERC20V4(c.usdg).balanceOf(c.adapter) == held[1]
             && c.adapter.balance <= held[2], "the adapter kept tokens or ETH, or sent out tokens it held before");
        console2.log(string.concat("rehearsed a public listing (", what, "): register, listPool with the fee, deposit, withdrawal in WETH"));
        console2.log("  its bound, in ticks", V4HookPoolFacade(facade).maxOffsetTicks());
    }
}
