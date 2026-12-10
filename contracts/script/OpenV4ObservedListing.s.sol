// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import { CheckObservedLaunch, IListingO } from "./CheckObservedLaunch.s.sol";
import { VmSafe } from "forge-std/Vm.sol";
import { console2 } from "forge-std/console2.sol";
import { ListingFacet } from "../src/v2/facets/ListingFacet.sol";
import { ListingInit } from "../src/v2/ListingInit.sol";
import { AdminFacet } from "../src/v2/facets/AdminFacet.sol";
import { IDiamondCut } from "../src/v2/diamond/interfaces/IDiamondCut.sol";
import { IDiamondLoupe } from "../src/v2/diamond/interfaces/IDiamondLoupe.sol";
import { UniswapV4ObservedAdapter } from "../src/v4/UniswapV4ObservedAdapter.sol";
import { V4PoolObserver } from "../src/v4/V4PoolObserver.sol";
import { MockArbSys } from "../test/v4/Observer.t.sol";
import { ISatelliteV4 } from "./CheckV4Launch.s.sol";

interface IOperatorsO { function isApprovedForAll(address owner, address operator) external view returns (bool); }

/// Open the THIRD Uniswap V4 adapter (observed pools: one token priced by the reference, the other by
/// IBEX's own observer) to public listing (docs/design_v4_price_observer.md, section 5 "Listing"). It
/// never broadcasts: nothing is deployed. The call is a `diamondCut` with NO facet change whose
/// initializer is the ListingInit already on chain: the adapter becomes a venue open to `listPool`,
/// with no reward adapter; its facade factory, its observer and its caps join the refused tokens; the
/// fee is left as it is.
///
/// ListingInit opens a venue only to an adapter the vault has already made an operator of its V4
/// positions, which only an admin listing does: IBEX's own first observed pool must be live first.
///
/// Without DATA it builds the calldata and prints it. With DATA (before queueing and again before
/// executing) it requires DATA to be, byte for byte, what this build makes from the addresses given.
/// Either way it first runs the launch check on what is deployed (CheckObservedLaunch: observer,
/// factory, adapter and caps hold this build's code), then proves on the live state, in simulation:
///   - ListingInit on chain is this build's code;
///   - nothing else moves: facets, selectors, fees, the four other venues, the pools, the pause state;
///   - a public listing end to end on a pool made for it, with a token nobody prices: register,
///     listPool with the fee (the wrong fee and a second listing refused), the reader's rounds, a
///     deposit, Add funds, the caps, a withdrawal; no reward adapter.
///
///   DIAMOND=… SATELLITE=… LISTING_INIT=… POOL_MANAGER=… GAS_BANK=… POSITION_MANAGER=… REF=… WETH=… USDG=… \
///   OBSERVER=… FACTORY=… ADAPTER=… V4_ADAPTER=… HOOK_ADAPTER=… UP_ADAPTER=… UNI_ADAPTER=… [DATA=0x1f931c1c…] \
///   forge script script/OpenV4ObservedListing.s.sol:OpenV4ObservedListing --rpc-url $RPC --fork-block-number $(cast block-number --rpc-url $RPC)
contract OpenV4ObservedListing is CheckObservedLaunch {
    struct Before { address treasury; uint256 pools; uint256 total; uint256 entry; uint256 exit; bool paused;
        uint256 fee; bool open; uint256 community; bytes32 loupe; bytes32 venues; }

    function _openData(address init, address adapter, address factory, address observer, address caps) internal pure returns (bytes memory) {
        ListingInit.Venue[] memory venues = new ListingInit.Venue[](1);
        venues[0] = ListingInit.Venue({ positionAdapter: adapter, open: true, rewardAdapter: address(0) });
        address[] memory refused = new address[](3);
        refused[0] = factory;
        refused[1] = observer;
        refused[2] = caps;
        bytes memory initData = abi.encodeCall(ListingInit.init, (venues, refused, type(uint256).max));   // KEEP_FEE
        return abi.encodeWithSelector(IDiamondCut.diamondCut.selector, new IDiamondCut.FacetCut[](0), init, initData);
    }

    /// The four other venues as one hash: the cut must leave each as it was.
    function _venues(address diamond) internal view returns (bytes32) {
        ListingFacet lf = ListingFacet(diamond);
        (bool o1, address r1) = lf.listingVenue(vm.envAddress("V4_ADAPTER"));
        (bool o2, address r2) = lf.listingVenue(vm.envAddress("HOOK_ADAPTER"));
        (bool o3, address r3) = lf.listingVenue(vm.envAddress("UP_ADAPTER"));
        (bool o4, address r4) = lf.listingVenue(vm.envAddress("UNI_ADAPTER"));
        return keccak256(abi.encode(o1, r1, o2, r2, o3, r3, o4, r4));
    }

    function run() external override {
        require(!vm.isContext(VmSafe.ForgeContext.ScriptBroadcast), "this script never broadcasts: nothing is deployed");
        require(block.chainid == 4663, "not Robinhood Chain (4663)");
        require(block.timestamp + 1 hours > vm.unixTime() / 1000, "simulating at an old block: pass --fork-block-number $(cast block-number)");
        Cfg memory c;
        c.diamond = vm.envAddress("DIAMOND"); c.poolManager = vm.envAddress("POOL_MANAGER"); c.gasBank = vm.envAddress("GAS_BANK");
        c.posm = vm.envAddress("POSITION_MANAGER"); c.ref = vm.envAddress("REF"); c.weth = vm.envAddress("WETH"); c.usdg = vm.envAddress("USDG");
        c.observer = vm.envAddress("OBSERVER"); c.factory = vm.envAddress("FACTORY"); c.adapter = vm.envAddress("ADAPTER");
        address init = vm.envAddress("LISTING_INIT");
        address satellite = vm.envAddress("SATELLITE");
        AdminFacet admin = AdminFacet(c.diamond);
        ListingFacet lf = ListingFacet(c.diamond);
        UniswapV4ObservedAdapter adapter = UniswapV4ObservedAdapter(payable(c.adapter));

        require(admin.adminSatellite() == satellite, "SATELLITE is not the diamond's satellite");
        require(init.code.length > 0 && keccak256(init.code) == keccak256(vm.getDeployedCode("ListingInit.sol:ListingInit")),
            "LISTING_INIT does not hold this build's ListingInit");
        require(ListingInit(init).KEEP_FEE() == type(uint256).max, "KEEP_FEE is not what this script sends");
        _checkDeployed(c);
        require(V4PoolObserver(c.observer).reader() != address(0), "the observer names no reader: no observed pool can have a price");
        require(IOperatorsO(c.posm).isApprovedForAll(c.diamond, c.adapter),
            "the vault has not made the adapter an operator of its V4 positions: IBEX's own first observed pool must be listed first");
        { (bool was, ) = lf.listingVenue(c.adapter); require(!was, "this adapter's venue is already open: this call has run"); }

        bytes memory data = _openData(init, c.adapter, c.factory, c.observer, address(adapter.caps()));
        bytes memory given = vm.envOr("DATA", bytes(""));
        if (given.length != 0) require(keccak256(given) == keccak256(data), "DATA is NOT the call this build makes from these addresses");

        Before memory b;
        b.treasury = admin.treasury(); b.pools = admin.poolIdsCount(); b.total = admin.totalPositions();
        b.entry = admin.entryFeeBps(); b.exit = admin.exitFeeBps(); b.paused = admin.paused();
        b.fee = lf.listingFee(); b.open = lf.listingOpen(); b.community = lf.communityPoolIdsCount();
        b.loupe = keccak256(abi.encode(IDiamondLoupe(c.diamond).facets())); b.venues = _venues(c.diamond);

        // through the satellite, as its owner: queue (unless it is queued already), the hour, execute
        ISatelliteV4 sat = ISatelliteV4(satellite);
        bytes32 id = keccak256(abi.encode(c.diamond, data));
        uint256 eta = sat.eta(id);
        if (eta == 0) { vm.prank(sat.owner()); sat.queue(c.diamond, data); eta = sat.eta(id); }
        if (block.timestamp < eta) vm.warp(eta);
        vm.prank(sat.owner());
        sat.execute(c.diamond, data);

        { (bool open, address rew) = lf.listingVenue(c.adapter); require(open && rew == address(0), "the venue is not open with no reward adapter"); }
        require(_venues(c.diamond) == b.venues, "another venue moved");
        require(keccak256(abi.encode(IDiamondLoupe(c.diamond).facets())) == b.loupe, "a facet or a selector changed: this call must change none");
        require(admin.treasury() == b.treasury && admin.poolIdsCount() == b.pools && admin.totalPositions() == b.total, "config moved");
        require(admin.adminSatellite() == satellite && admin.paused() == b.paused, "satellite or pause state moved");
        require(admin.entryFeeBps() == b.entry && admin.exitFeeBps() == b.exit && admin.performanceFeeBps() == 0, "the fees moved");
        require(lf.listingFee() == b.fee && lf.listingOpen() == b.open && lf.communityPoolIdsCount() == b.community, "the listing terms moved");

        // the rehearsal: a public listing end to end (the listing switch lifted in simulation if it is on)
        require(!b.paused, "the vault is paused: the rehearsal cannot list or deposit");
        if (admin.feeExempt(lf.LISTING_SWITCH())) { vm.prank(satellite); admin.setFeeExempt(lf.LISTING_SWITCH(), false); }
        vm.etch(address(0x64), address(new MockArbSys()).code);
        MockArbSys(address(0x64)).set(block.number);
        if (admin.feeExempt(V4PoolObserver(c.observer).OBSERVER_SWITCH())) {
            console2.log("the observer is SILENCED on chain: the rehearsal lifts the switch in simulation");
            vm.prank(satellite);
            admin.setFeeExempt(V4PoolObserver(c.observer).OBSERVER_SWITCH(), false);
        }
        _refusals(c, b.fee);
        _rehearseTestPool(c, V4PoolObserver(c.observer).reader());
        require(lf.communityPoolIdsCount() == b.community + 1, "the public listing is not recorded");

        console2.log("checked at block", block.number);
        console2.log(given.length != 0 ? "DATA is this build's call, and it applies: safe to queue (or execute) THIS data:"
                                       : "the call, for satellite.queue(DIAMOND, DATA); execute after 1 h:");
        console2.logBytes(data);
        console2.log("the satellite's queue id for it, keccak256(abi.encode(DIAMOND, DATA)):");
        console2.logBytes32(id);
    }

    /// The launch check's code comparison, without its rehearsal (which runs after the cut here).
    function _checkDeployed(Cfg memory c) internal {
        _same(c.observer, address(new V4PoolObserver(c.diamond, c.poolManager, c.gasBank)), "the observer");
        UniswapV4ObservedAdapter adapter = UniswapV4ObservedAdapter(payable(c.adapter));
        UniswapV4ObservedAdapter copy = new UniswapV4ObservedAdapter(c.posm, c.ref, c.diamond, c.weth, c.observer, c.factory);
        require(keccak256(c.adapter.code) == keccak256(_swapAddress(address(copy).code, address(copy.caps()), address(adapter.caps()))),
            "the position adapter on chain is NOT this build");
        require(adapter.vault() == c.diamond && address(adapter.observer()) == c.observer && address(adapter.facadeFactory()) == c.factory,
            "the adapter is not this vault's, observer's or factory's");
        console2.log("observer, adapter and caps: this build's code");
    }

    /// The listing's own refusals on this venue: a pool registered on no adapter, the wrong fee, and
    /// every pool IBEX listed itself on this adapter (listed already).
    function _refusals(Cfg memory c, uint256 fee) internal {
        address lister = address(uint160(uint256(keccak256("ibex.observer.public.rehearsal.lister"))));
        vm.deal(lister, 1 ether);
        vm.startPrank(lister);
        uint256 n = AdminFacet(c.diamond).poolIdsCount();
        uint256 own;
        for (uint256 i; i < n; ++i) {
            (, address t0, address t1, uint24 index, , , address pa, ) = IVaultLookup(c.diamond).approvedPools(IVaultLookup(c.diamond).poolIds(i));
            if (pa != c.adapter) continue;
            vm.expectRevert(ListingFacet.PoolAlreadyListed.selector);
            IListingO(c.diamond).listPool{ value: fee }(c.adapter, t0, t1, index);
            ++own;
        }
        require(own > 0, "no pool of the vault is on this adapter");
        if (fee > 0) {
            // the fee is checked before anything else
            vm.expectRevert(ListingFacet.WrongListingFee.selector);
            IListingO(c.diamond).listPool(c.adapter, c.weth, c.usdg, 1);
        }
        vm.stopPrank();
        console2.log("refused: the pools IBEX listed itself on this adapter, and a listing without the fee");
    }
}

interface IVaultLookup {
    function approvedPools(bytes32) external view returns (address, address, address, uint24, int24, bool, address, address);
    function poolIds(uint256 i) external view returns (bytes32);
}
