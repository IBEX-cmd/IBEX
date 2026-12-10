// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Script.sol";
import "forge-std/StdCheats.sol";
import { ListingFacet } from "../src/v2/facets/ListingFacet.sol";
import { ListingInit } from "../src/v2/ListingInit.sol";
import { AdminFacet } from "../src/v2/facets/AdminFacet.sol";
import { IDiamondCut } from "../src/v2/diamond/interfaces/IDiamondCut.sol";
import { IDiamondLoupe } from "../src/v2/diamond/interfaces/IDiamondLoupe.sol";
import { UniswapV4PositionAdapter } from "../src/v4/UniswapV4PositionAdapter.sol";
import { V4PoolFacade } from "../src/v4/V4PoolFacade.sol";
import { PoolKey } from "../src/interfaces/IUniswapV4.sol";
import { ISatelliteV4, IVaultV4, IERC20V4 } from "./CheckV4Launch.s.sol";

interface IPoolManagerInit { function initialize(PoolKey memory key, uint160 sqrtPriceX96) external returns (int24 tick); }
interface IRouterViews { function poolManager() external view returns (address); }
interface IPoolIds { function poolIds(uint256 i) external view returns (bytes32); }
interface IFacadeSlot0 { function slot0() external view returns (uint160, int24, uint16, uint16, uint16, uint8, bool); }

/// Open Uniswap V4 to public listing (docs/design_v4.md section 11). It never broadcasts: nothing
/// is deployed. The call is a `diamondCut` with NO facet change whose initializer is the
/// ListingInit already on chain: the V4 adapter becomes a venue open to `listPool`, with no reward
/// adapter; four contracts of the venue join the refused tokens; the listing fee is left as it is.
///
/// Without DATA it builds the calldata and prints it. With DATA (before queueing and again before
/// executing) it requires DATA to be, byte for byte, what this build makes from the addresses given.
/// Either way it then proves on the live state, in simulation:
///   - ListingInit on chain is this build's code;
///   - the satellite queues and executes a cut with no facets (cuts #6 to #8 all carried some);
///   - nothing else moves: facets, selectors, fees, the other venues, the pools, the pause state;
///   - a listing end to end on a V4 pool made for it: register, listPool with the fee, a deposit and
///     a withdrawal; no reward adapter, now or by refreshRewardAdapter; a key with a hook, the pool
///     IBEX lists itself and a wrong fee are each refused for the right reason.
///
///   DIAMOND=… SATELLITE=… LISTING_INIT=… V4_ADAPTER=… UP_ADAPTER=… UNI_ADAPTER=… \
///   POOL_MANAGER=… PERMIT2=… PRICE_REFERENCE=… UNIVERSAL_ROUTER=… FACADE=<a facade IBEX lists> [DATA=0x1f931c1c…] \
///   forge script script/OpenV4Listing.s.sol:OpenV4Listing --rpc-url $RPC --fork-block-number $(cast block-number --rpc-url $RPC)
contract OpenV4Listing is Script, StdCheats {
    struct Cfg { address diamond; address satellite; address init; address v4; address up; address uni;
        address poolManager; address permit2; address ref; address router; address facade; }
    struct Before { address treasury; uint256 pools; uint256 total; uint256 entry; uint256 exit; bool paused;
        uint256 fee; bool open; uint256 community; bytes32 loupe; bool upOpen; address upRew; bool uniOpen; address uniRew; }

    function _cfg() internal view returns (Cfg memory c) {
        c.diamond = vm.envAddress("DIAMOND"); c.satellite = vm.envAddress("SATELLITE"); c.init = vm.envAddress("LISTING_INIT");
        c.v4 = vm.envAddress("V4_ADAPTER"); c.up = vm.envAddress("UP_ADAPTER"); c.uni = vm.envAddress("UNI_ADAPTER");
        c.poolManager = vm.envAddress("POOL_MANAGER"); c.permit2 = vm.envAddress("PERMIT2");
        c.ref = vm.envAddress("PRICE_REFERENCE"); c.router = vm.envAddress("UNIVERSAL_ROUTER"); c.facade = vm.envAddress("FACADE");
    }

    function _data(Cfg memory c) internal pure returns (bytes memory) {
        ListingInit.Venue[] memory venues = new ListingInit.Venue[](1);
        venues[0] = ListingInit.Venue({ positionAdapter: c.v4, open: true, rewardAdapter: address(0) });
        address[] memory refused = new address[](4);
        refused[0] = c.poolManager; refused[1] = c.permit2; refused[2] = c.ref; refused[3] = c.router;
        bytes memory initData = abi.encodeCall(ListingInit.init, (venues, refused, type(uint256).max));   // KEEP_FEE
        return abi.encodeWithSelector(IDiamondCut.diamondCut.selector, new IDiamondCut.FacetCut[](0), c.init, initData);
    }

    /// None of the four addresses about to be refused as tokens is a token of a pool the vault lists:
    /// refusing one is for good, and would close that token to every public listing on every venue.
    function _notAListedToken(Cfg memory c) internal view {
        address[4] memory refused = [c.poolManager, c.permit2, c.ref, c.router];
        uint256 n = AdminFacet(c.diamond).poolIdsCount();
        for (uint256 i; i < n; ++i) {
            (, address t0, address t1, , , , , ) = IVaultV4(c.diamond).approvedPools(IPoolIds(c.diamond).poolIds(i));
            for (uint256 j; j < 4; ++j)
                require(refused[j] != t0 && refused[j] != t1, "an address about to be refused is a token of a listed pool");
        }
    }

    /// Every facet and every selector it serves, as one hash: a cut with no facets must leave it as it was.
    function _loupe(address diamond) internal view returns (bytes32) {
        return keccak256(abi.encode(IDiamondLoupe(diamond).facets()));
    }

    function run() external {
        require(!vm.isContext(VmSafe.ForgeContext.ScriptBroadcast), "this script never broadcasts: nothing is deployed");
        require(block.chainid == 4663, "not Robinhood Chain (4663)");
        require(block.timestamp + 1 hours > vm.unixTime() / 1000, "simulating at the pinned fork block: pass --fork-block-number $(cast block-number)");
        Cfg memory c = _cfg();
        AdminFacet admin = AdminFacet(c.diamond);
        ListingFacet lf = ListingFacet(c.diamond);
        UniswapV4PositionAdapter adapter = UniswapV4PositionAdapter(c.v4);
        require(admin.adminSatellite() == c.satellite, "SATELLITE is not the diamond's satellite");
        require(c.init.code.length > 0 && keccak256(c.init.code) == keccak256(vm.getDeployedCode("ListingInit.sol:ListingInit")),
                "LISTING_INIT does not hold this build's ListingInit");
        require(adapter.vault() == c.diamond, "V4_ADAPTER is not this vault's");
        require(address(adapter.poolManager()) == c.poolManager && address(adapter.permit2()) == c.permit2
             && address(adapter.priceReference()) == c.ref, "POOL_MANAGER, PERMIT2 or PRICE_REFERENCE is not the adapter's own");
        // the router is not named by the adapter: pin it by the PoolManager it serves (Checker MEDIUM on ad7e35c:
        // "has code" alone let WETH through, and a refused token can never be un-refused without new code)
        require(c.router.code.length > 0 && IRouterViews(c.router).poolManager() == c.poolManager,
                "UNIVERSAL_ROUTER is not a router of this PoolManager");
        _notAListedToken(c);
        require(ListingInit(c.init).KEEP_FEE() == type(uint256).max, "KEEP_FEE is not what this script sends");

        bytes memory data = _data(c);
        bytes memory given = vm.envOr("DATA", bytes(""));
        if (given.length != 0) require(keccak256(given) == keccak256(data), "DATA is NOT the call this build makes from these addresses");

        Before memory b;
        b.treasury = admin.treasury(); b.pools = admin.poolIdsCount(); b.total = admin.totalPositions();
        b.entry = admin.entryFeeBps(); b.exit = admin.exitFeeBps(); b.paused = admin.paused();
        b.fee = lf.listingFee(); b.open = lf.listingOpen(); b.community = lf.communityPoolIdsCount(); b.loupe = _loupe(c.diamond);
        (b.upOpen, b.upRew) = lf.listingVenue(c.up);
        (b.uniOpen, b.uniRew) = lf.listingVenue(c.uni);
        { (bool was,) = lf.listingVenue(c.v4); require(!was, "the V4 venue is already open: this call has run"); }

        // through the satellite, as its owner: queue (unless it is queued already), the hour, execute
        ISatelliteV4 sat = ISatelliteV4(c.satellite);
        bytes32 id = keccak256(abi.encode(c.diamond, data));
        uint256 eta = sat.eta(id);
        if (eta == 0) { vm.prank(sat.owner()); sat.queue(c.diamond, data); eta = sat.eta(id); }
        if (block.timestamp < eta) vm.warp(eta);
        vm.prank(sat.owner());
        sat.execute(c.diamond, data);

        { (bool open, address rew) = lf.listingVenue(c.v4); require(open && rew == address(0), "the V4 venue is not open with no reward adapter"); }
        { (bool o1, address r1) = lf.listingVenue(c.up); (bool o2, address r2) = lf.listingVenue(c.uni);
          require(o1 == b.upOpen && r1 == b.upRew && o2 == b.uniOpen && r2 == b.uniRew, "another venue moved"); }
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

    /// A pool key for the rehearsal that nobody holds, initialised at the listed pool's own price. The
    /// fee follows the block, with sixteen tries: a fixed key (fee 777, spacing 13 until 2026-12-03)
    /// could be initialised or registered by anyone, and then every check, queue and execute of the
    /// cut failed until a new commit (Auditor). The listed pool's key has another spacing, so no try is it.
    function _freeKey(Cfg memory c, UniswapV4PositionAdapter adapter, V4PoolFacade listed) internal returns (PoolKey memory key) {
        (uint160 sqrtP, , , , , , ) = IFacadeSlot0(c.facade).slot0();
        for (uint256 i; i < 16; ++i) {
            key = PoolKey({ currency0: listed.token0(), currency1: listed.token1(),
                            fee: uint24(1 + (block.number + i * 997) % 9999), tickSpacing: 13, hooks: address(0) });
            if (adapter.indexOf(keccak256(abi.encode(key))) != 0) continue;
            try IPoolManagerInit(c.poolManager).initialize(key, sqrtP) { return key; } catch { }
        }
        revert("sixteen pool keys tried for the rehearsal, every one initialised or registered already");
    }

    /// A public listing on the opened venue, in simulation only: a V4 pool of the listed facade's two
    /// tokens with a fee and spacing nobody uses (see _freeKey), initialised at the listed pool's own price.
    function _rehearse(Cfg memory c, Before memory b) internal {
        require(!b.paused, "the vault is paused: the rehearsal cannot list or deposit");
        AdminFacet admin = AdminFacet(c.diamond);
        ListingFacet lf = ListingFacet(c.diamond);
        UniswapV4PositionAdapter adapter = UniswapV4PositionAdapter(c.v4);
        address sw = lf.LISTING_SWITCH();
        if (admin.feeExempt(sw)) { vm.prank(c.satellite); admin.setFeeExempt(sw, false); }

        V4PoolFacade listed = V4PoolFacade(c.facade);
        PoolKey memory key = _freeKey(c, adapter, listed);

        address lister = address(uint160(uint256(keccak256("ibex.v4.public.rehearsal"))));
        vm.deal(lister, 1 ether);
        require(!admin.feeExempt(lister), "the rehearsal's wallet is fee-exempt");

        // a key with a hook is refused at registration, whatever the hook is
        PoolKey memory hooked = PoolKey(key.currency0, key.currency1, key.fee, key.tickSpacing, address(0x1000000000000000000000000000000000000880));
        vm.expectRevert(UniswapV4PositionAdapter.HookNotSupported.selector);
        adapter.register(hooked);

        vm.startPrank(lister);
        (uint24 index, address facade) = adapter.register(key);
        // the pool IBEX lists itself can never be listed again, and the fee must be exact
        uint24 listedIndex = adapter.indexOf(keccak256(abi.encode(PoolKey(key.currency0, key.currency1, listed.fee(), listed.tickSpacing(), address(0)))));
        require(listedIndex != 0 && adapter.facades(listedIndex) == c.facade, "FACADE is not the adapter's record for its own key");
        vm.expectRevert(ListingFacet.PoolAlreadyListed.selector);
        lf.listPool{ value: b.fee }(c.v4, key.currency0, key.currency1, listedIndex);
        if (b.fee > 0) {
            vm.expectRevert(ListingFacet.WrongListingFee.selector);
            lf.listPool(c.v4, key.currency0, key.currency1, index);
        }
        uint256 treasuryEth = b.treasury.balance;
        bytes32 poolId = lf.listPool{ value: b.fee }(c.v4, key.currency1, key.currency0, index);     // the pair in either order
        vm.stopPrank();
        require(b.treasury.balance == treasuryEth + b.fee, "the treasury was not paid the listing fee");
        require(lf.isCommunityPool(poolId) && lf.communityPoolIdsCount() == b.community + 1, "the listing is not recorded");
        {
            (address pool, address t0, address t1, uint24 fee, int24 spacing, bool active, address pa, address rew)
                = IVaultV4(c.diamond).approvedPools(poolId);
            require(pool == facade && t0 == key.currency0 && t1 == key.currency1 && fee == index && spacing == key.tickSpacing
                 && active && pa == c.v4, "the vault's record of the pool is not the facade and its key");
            require(rew == address(0), "a public V4 pool was given a reward adapter");
        }
        vm.expectRevert(ListingFacet.NothingToUpdate.selector);
        lf.refreshRewardAdapter(poolId);
        vm.prank(lister);
        vm.expectRevert(ListingFacet.PoolAlreadyListed.selector);
        lf.listPool{ value: b.fee }(c.v4, key.currency0, key.currency1, index);

        // a deposit and a withdrawal by a made-up user; the adapter holds nothing afterwards
        address user = address(uint160(uint256(keccak256("ibex.v4.public.rehearsal.user"))));
        uint256 a0 = 10 ** uint256(_decimals(key.currency0)) * 100;
        uint256 a1 = 10 ** uint256(_decimals(key.currency1)) * 100;
        deal(key.currency0, user, a0);
        deal(key.currency1, user, a1);
        vm.startPrank(user);
        IERC20V4(key.currency0).approve(c.diamond, type(uint256).max);
        IERC20V4(key.currency1).approve(c.diamond, type(uint256).max);
        uint256 pos = IVaultV4(c.diamond).deposit(poolId, a0, a1, 400, 0, true, true, block.timestamp + 600, address(0));
        vm.warp(block.timestamp + 1 hours);
        IVaultV4(c.diamond).withdraw(pos, false);
        vm.stopPrank();
        // nobody traded in between, so each token comes back whole but for the two 1% fees: a mint at a
        // wrong price would show here as one side short (Checker's remark on ad7e35c)
        require(IERC20V4(key.currency0).balanceOf(user) >= a0 * 97 / 100 && IERC20V4(key.currency1).balanceOf(user) >= a1 * 97 / 100,
                "the user got back less than 97% of a token put in");
        require(IERC20V4(key.currency0).balanceOf(c.v4) == 0 && IERC20V4(key.currency1).balanceOf(c.v4) == 0, "the adapter kept tokens");
        console2.log("rehearsed on the opened venue: register, listPool with the fee, deposit, withdrawal; no reward adapter;");
        console2.log("  a hooked key, the pool IBEX lists, a second listing and a missing fee were each refused");
        console2.log("  the rehearsal pool's bound, in ticks", V4PoolFacade(facade).maxOffsetTicks());
    }

    function _decimals(address t) internal view returns (uint8) {
        (bool ok, bytes memory out) = t.staticcall(abi.encodeWithSignature("decimals()"));
        require(ok && out.length == 32, "a token would not say its decimals");
        return abi.decode(out, (uint8));
    }
}
