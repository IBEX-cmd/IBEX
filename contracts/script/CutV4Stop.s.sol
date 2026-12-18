// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "forge-std/Script.sol";
import { AdminFacet } from "../src/v2/facets/AdminFacet.sol";
import { PositionFacet } from "../src/v2/facets/PositionFacet.sol";
import { StrategyFacet } from "../src/v2/facets/StrategyFacet.sol";
import { KeeperFacet } from "../src/v2/facets/KeeperFacet.sol";
import { ShapeKeeperFacet } from "../src/v2/facets/ShapeKeeperFacet.sol";
import { ListingFacet } from "../src/v2/facets/ListingFacet.sol";
import { StopInit } from "../src/v2/StopInit.sol";
import { ZapRoute, PoolConfig, Strategy } from "../src/v2/AppStorage.sol";
import { LibShapes } from "../src/v2/libraries/LibShapes.sol";
import { LibSqrtPrice } from "../src/v2/libraries/LibSqrtPrice.sol";
import { LibMulDiv } from "../src/v2/libraries/LibMulDiv.sol";
import { IDiamondCut } from "../src/v2/diamond/interfaces/IDiamondCut.sol";
import { IDiamondLoupe } from "../src/v2/diamond/interfaces/IDiamondLoupe.sol";
import { IPositionAdapter } from "../src/interfaces/IPositionAdapter.sol";
import { IbexZapV4, PoolKey } from "../src/v4/IbexZapV4.sol";
import { V2Deploy } from "../test/v2/V2Deploy.sol";
import { CutListing, RehearsalToken, ICLFactoryMake, IAdapterFactory } from "./CutListing.s.sol";
import { IERC20Bal } from "./CutFlowFees.s.sol";

interface IV4Adapter9 {
    function poolManager() external view returns (address);
    function register(PoolKey calldata key) external returns (uint24 index, address facade);
    function keys(uint24 index) external view returns (PoolKey memory);
}
interface IFacade9 { function priceReference() external view returns (address); }
interface IReference9 {
    function references(address token) external view returns (bytes32, address, address, bool);
    function observePair(address a, address b, uint32[] calldata ago) external view returns (int56[] memory);
}
interface IPoolManager9 { function initialize(PoolKey memory key, uint160 sqrtPriceX96) external returns (int24); }
interface IWETH9S { function deposit() external payable; function approve(address, uint256) external returns (bool); }

/// The panic sell on Uniswap V4, and no public listing for a pool that pays its liquidity nothing
/// (diamondCut #9, docs/design_v4_stop.md).
///
/// Three facets are Replaced, each with its LIVE selector set: ShapeKeeperFacet and StrategyFacet (the
/// prices and the sale of a stop) and ListingFacet (what listPool refuses). No selector is added or
/// removed. StopInit, delegatecalled in the cut, stores the zap that is stored already and two routes of
/// kind 3: the first two V4 adapters, both to IbexZapV4. The up. and Uniswap V3 routes are not named and
/// stay. The third V4 adapter gets none. The library is the LIVE one (LIB): ShapeKeeperFacet links it.
///
/// `run` deploys the facets and the initializer and sends NO call to the diamond or the satellite; it
/// prints the calldata for `satellite.queue(diamond, data)`. Without LIB it is a dry run.
/// Driven by scripts/launch_v4_stop.sh.
contract CutV4Stop is CutListing {
    struct Cfg9 { address diamond; address satellite; address lib; address zap; address zapV4; address v4a; address v4b; address v4c; address upAdapter; address uniAdapter; }
    struct Old9 { address shape; address strategy; address listing; }
    struct Before9 { address treasury; uint256 pools; uint256 total; uint256 facets; uint256 entry; uint256 exit; bool paused;
        uint256 fee; bool open; uint256 community; bytes32 up; bytes32 uni; }

    function _cfg9() internal view returns (Cfg9 memory c) {
        c.diamond = vm.envAddress("DIAMOND"); c.satellite = vm.envAddress("SATELLITE"); c.lib = vm.envOr("LIB", address(0));
        c.zap = vm.envAddress("ZAP"); c.zapV4 = vm.envAddress("ZAP_V4");
        c.v4a = vm.envAddress("V4_ADAPTER_1"); c.v4b = vm.envAddress("V4_ADAPTER_2"); c.v4c = vm.envAddress("V4_ADAPTER_3");
        c.upAdapter = vm.envAddress("UP_ADAPTER"); c.uniAdapter = vm.envAddress("UNI_ADAPTER");
    }

    function _preflight9(Cfg9 memory c, bool needLib) internal view {
        require(block.chainid == 4663, "not Robinhood Chain (4663)");
        require(block.timestamp + 1 hours > vm.unixTime() / 1000, "simulating at the pinned fork block: pass --fork-block-number $(cast block-number)");
        require(AdminFacet(c.diamond).adminSatellite() == c.satellite, "SATELLITE is not the diamond's satellite");
        require(StrategyFacet(c.diamond).stopConfig() == c.zap, "ZAP is not the zap the vault stores: the cut would change it");
        require(StrategyFacet(c.diamond).zapRoute(c.upAdapter).kind == 1 && StrategyFacet(c.diamond).zapRoute(c.uniAdapter).kind == 2, "the up. or the Uniswap V3 route is not what it was");
        require(StrategyFacet(c.diamond).zapRoute(c.v4a).router == address(0) && StrategyFacet(c.diamond).zapRoute(c.v4b).router == address(0), "a V4 adapter has a route already: this cut has run");
        require(address(IbexZapV4(payable(c.zapV4)).poolManager()) == IV4Adapter9(c.v4a).poolManager()
             && address(IbexZapV4(payable(c.zapV4)).poolManager()) == IV4Adapter9(c.v4b).poolManager(), "ZAP_V4 trades on another PoolManager");
        if (c.lib == address(0)) {
            require(!needLib, "LIB is required");
            require(!vm.isContext(VmSafe.ForgeContext.ScriptBroadcast), "no LIB: dry run only, never broadcast");
            console2.log("DRY RUN: no LIB given, the library is linked in simulation only");
        } else {
            bytes memory onchain = c.lib.code;
            require(onchain.length > 0, "LIB has no code");
            require(_maskedHash(onchain, c.lib) == keccak256(vm.getDeployedCode("SnuggleRebalanceLib.sol:SnuggleRebalanceLib")),
                    "LIB bytecode != compiled SnuggleRebalanceLib: the library's source changed, this cut does not replace it");
        }
    }

    function _liveSets9(address d) internal view returns (Old9 memory o, bytes4[][3] memory live) {
        (o.shape, live[0]) = _live(d, "stopPosition(uint256)", V2Deploy.shapeKeeperSigs(), "shapeKeeper");
        (o.strategy, live[1]) = _live(d, "setStop(uint256,int24,uint16)", V2Deploy.strategySigs(), "strategy");
        (o.listing, live[2]) = _live(d, "listPool(address,address,address,uint24)", V2Deploy.listingSigs(), "listing");
    }

    function _cut9(address[3] memory facets, bytes4[][3] memory live) internal pure returns (IDiamondCut.FacetCut[] memory cut) {
        cut = new IDiamondCut.FacetCut[](3);
        for (uint256 i; i < 3; ++i) cut[i] = IDiamondCut.FacetCut(facets[i], IDiamondCut.FacetCutAction.Replace, live[i]);
    }

    function _init9(Cfg9 memory c) internal pure returns (bytes memory) {
        address[] memory adapters = new address[](2); adapters[0] = c.v4a; adapters[1] = c.v4b;
        address[] memory routers = new address[](2); routers[0] = c.zapV4; routers[1] = c.zapV4;
        uint8[] memory kinds = new uint8[](2); kinds[0] = 3; kinds[1] = 3;
        return abi.encodeCall(StopInit.init, (c.zap, adapters, routers, kinds));
    }

    function run() external virtual override {
        Cfg9 memory c = _cfg9();
        _preflight9(c, false);
        (Old9 memory o, bytes4[][3] memory live) = _liveSets9(c.diamond);

        address[3] memory facets;
        vm.startBroadcast();
        facets[0] = address(new ShapeKeeperFacet());
        facets[1] = address(new StrategyFacet());
        facets[2] = address(new ListingFacet());
        address init = address(new StopInit());
        vm.stopBroadcast();
        if (c.lib != address(0)) require(_contains(facets[0].code, c.lib), "ShapeKeeperFacet is not linked to LIB: --libraries names another address");

        IDiamondCut.FacetCut[] memory cut = _cut9(facets, live);
        bytes memory data = abi.encodeCall(IDiamondCut.diamondCut, (cut, init, _init9(c)));
        _simulate9(c, o, cut, init);

        console2.log("facets deployed and the cut simulated on the live diamond at block", block.number);
        console2.log("  shapeKeeper ", facets[0]);
        console2.log("  strategy    ", facets[1]);
        console2.log("  listing     ", facets[2]);
        console2.log("  stopInit    ", init);
        console2.log("these addresses are the SIMULATION's: before queueing, run CheckV4Stop with DATA set to the bytes below.");
        console2.logBytes(data);
    }

    function _routeHash(address d, address adapter) internal view returns (bytes32) { return keccak256(abi.encode(StrategyFacet(d).zapRoute(adapter))); }

    function _simulate9(Cfg9 memory c, Old9 memory o, IDiamondCut.FacetCut[] memory cut, address init) internal {
        address d = c.diamond;
        AdminFacet admin = AdminFacet(d);
        ListingFacet lf = ListingFacet(d);
        Before9 memory b = Before9(admin.treasury(), admin.poolIdsCount(), admin.totalPositions(),
            IDiamondLoupe(d).facetAddresses().length, admin.entryFeeBps(), admin.exitFeeBps(), admin.paused(),
            lf.listingFee(), lf.listingOpen(), lf.communityPoolIdsCount(), _routeHash(d, c.upAdapter), _routeHash(d, c.uniAdapter));

        vm.prank(c.satellite);
        IDiamondCut(d).diamondCut(cut, init, _init9(c));

        require(admin.treasury() == b.treasury && admin.poolIdsCount() == b.pools && admin.totalPositions() == b.total, "config moved");
        require(admin.adminSatellite() == c.satellite && admin.paused() == b.paused, "satellite or pause state moved");
        require(admin.entryFeeBps() == b.entry && admin.exitFeeBps() == b.exit && admin.performanceFeeBps() == 0, "the fees moved");
        require(lf.listingFee() == b.fee && lf.listingOpen() == b.open && lf.communityPoolIdsCount() == b.community, "the listing terms moved");
        require(IDiamondLoupe(d).facetFunctionSelectors(o.shape).length == 0 && IDiamondLoupe(d).facetFunctionSelectors(o.strategy).length == 0
             && IDiamondLoupe(d).facetFunctionSelectors(o.listing).length == 0, "an old facet still serves a selector");
        require(IDiamondLoupe(d).facetAddresses().length == b.facets, "the facet count changed");
        // the routes: two new ones, the old two untouched, the third adapter without
        require(StrategyFacet(d).stopConfig() == c.zap, "the zap changed");
        require(_routeHash(d, c.upAdapter) == b.up && _routeHash(d, c.uniAdapter) == b.uni, "a route of up. or Uniswap V3 changed");
        bytes32 v4 = keccak256(abi.encode(ZapRoute(c.zapV4, 3)));
        require(_routeHash(d, c.v4a) == v4 && _routeHash(d, c.v4b) == v4, "a V4 route is not IbexZapV4 at kind 3");
        require(StrategyFacet(d).zapRoute(c.v4c).router == address(0), "the third V4 adapter has a route");

        _rehearseStop(c);
        _rehearseRules(c, b);
        _withdrawAll(d, b.treasury, b.exit);
    }

    /// A stop on a sell order in IBEX's ETH / USDG pool of the second adapter: set, refused while its prices
    /// stand, and fired once the pool has been sold down and the curated prices are told to be down too.
    function _rehearseStop(Cfg9 memory c) internal {
        require(!AdminFacet(c.diamond).paused(), "the vault is paused: the rehearsal cannot deposit");
        bytes32 id = keccak256("v4b:ETH/USDG:f500");
        (address pool, address weth, address usdg, uint24 index,, bool active, IPositionAdapter pa,) = AdminFacet(c.diamond).approvedPools(id);
        require(active && address(pa) == c.v4b, "ETH / USDG is not listed on the second V4 adapter");
        address user = address(0xA11CE5);
        vm.deal(user, 2_000 ether);
        vm.startPrank(user);
        IWETH9S(weth).deposit{ value: 1_000 ether }();
        IWETH9S(weth).approve(c.diamond, type(uint256).max);
        IWETH9S(weth).approve(c.zapV4, type(uint256).max);
        uint256 pid = StrategyFacet(c.diamond).depositShape(StrategyFacet.ShapeParams({ poolId: id, strategy: Strategy.Limit, amount0Desired: 0.01 ether,
            amount1Desired: 0, widthSpacings: 4, shells: 0, side: LibShapes.Side.Sell, rebalanceDelay: 0, autoSnuggle: false, autoCompound: false,
            closeOnFill: true, expiry: 0, deadline: vm.getBlockTimestamp() + 600, ref: address(0) }));
        int24 stop = pa.getCurrentTick(pool) - 40;
        StrategyFacet(c.diamond).setStop(pid, stop, 1000);
        vm.stopPrank();
        require(StrategyFacet(c.diamond).getStop(pid).tick == stop, "the stop was not stored");
        _keeperRefused(c, pid);

        PoolKey memory key = IV4Adapter9(c.v4b).keys(index);
        for (uint256 i; i < 2_000 && pa.getCurrentTick(pool) > stop - 1; ++i) {
            vm.prank(user);
            IbexZapV4(payable(c.zapV4)).zap(key, true, 0.1 ether, 0.1 ether, 0, 0, vm.getBlockTimestamp());
        }
        int24 low = pa.getCurrentTick(pool);
        require(low <= stop, "the rehearsal could not sell the pool down to the stop");
        _keeperRefused(c, pid);                              // the V4 pool alone is not enough
        require(low > stop - 300, "the rehearsal sold the pool far past the stop: its figures would mean nothing");
        address ref = IFacade9(pool).priceReference();
        (, address curated,,) = IReference9(ref).references(weth);
        int56[] memory cum = new int56[](3);
        cum[1] = int56(low) * 299; cum[2] = int56(low) * 300;
        vm.mockCall(ref, abi.encodeWithSelector(IReference9.observePair.selector), abi.encode(cum));
        vm.mockCall(curated, abi.encodeWithSignature("slot0()"), abi.encode(uint256(1), int256(low), uint256(0), uint256(0), uint256(0), uint256(1), uint256(1)));
        uint256 u = IERC20Bal(usdg).balanceOf(user);
        uint256 v0 = IERC20Bal(weth).balanceOf(c.diamond); uint256 v1 = IERC20Bal(usdg).balanceOf(c.diamond);
        vm.prank(c.diamond);
        ShapeKeeperFacet(c.diamond).stopPosition(pid);
        vm.clearMockedCalls();
        // at least the owner's floor (ten percent under the price) less the exit fee, for what the order took
        uint256 q = LibSqrtPrice.sqrtPriceAtTick(low);
        uint256 worth = LibMulDiv.mulDiv(LibMulDiv.mulDiv(0.0098 ether, q, 2 ** 96), q, 2 ** 96);
        require(IERC20Bal(usdg).balanceOf(user) - u >= worth * 89 / 100, "the stop paid its owner less than the floor");
        console2.log("sold at tick:", int256(low)); console2.log("with the stop at:", int256(stop));
        require(IERC20Bal(weth).balanceOf(c.diamond) == v0 && IERC20Bal(usdg).balanceOf(c.diamond) == v1, "the stop moved the vault's own balances");
        require(PositionFacet(c.diamond).positionOwner(pid) == address(0), "the position outlived its stop");
        console2.log("stop rehearsed on ETH / USDG: set, refused twice, fired; paid, USDG units:", IERC20Bal(usdg).balanceOf(user) - u);
    }
    function _keeperRefused(Cfg9 memory c, uint256 pid) internal {
        vm.prank(c.diamond);
        (bool ok, bytes memory ret) = c.diamond.call(abi.encodeCall(ShapeKeeperFacet.stopPosition, (pid)));
        // forge-lint: disable-next-line(unsafe-typecast)
        require(!ok && ret.length == 4 && bytes4(ret) == bytes4(keccak256("StopNotReached()")), "a stop that was not reached was not refused for it");
    }

    /// The listing rule, on pools nobody has made: one of V4 with no fee is refused, one of up. lists as before.
    function _rehearseRules(Cfg9 memory c, Before9 memory b) internal {
        AdminFacet admin = AdminFacet(c.diamond);
        ListingFacet lf = ListingFacet(c.diamond);
        address sw = lf.LISTING_SWITCH();
        if (admin.feeExempt(sw)) { vm.prank(c.satellite); admin.setFeeExempt(sw, false); }
        address user = address(0x115713);
        vm.deal(user, 1 ether);
        (address pool, address weth, address usdg,,,,,) = admin.approvedPools(keccak256("v4b:ETH/USDG:f500"));
        (bool ok, bytes memory r) = pool.staticcall(abi.encodeWithSignature("slot0()"));
        require(ok, "slot0 unread");
        (uint160 sqrtP,) = abi.decode(r, (uint160, int24));
        PoolKey memory key = PoolKey(address(0), usdg, 0, 173, address(0));
        address pm = IV4Adapter9(c.v4b).poolManager();
        try IPoolManager9(pm).initialize(key, sqrtP) {} catch {}      // somebody may have made it
        (uint24 index,) = IV4Adapter9(c.v4b).register(key);
        vm.prank(user);
        (ok, r) = c.diamond.call{ value: b.fee }(abi.encodeCall(ListingFacet.listPool, (c.v4b, weth, usdg, index)));
        // forge-lint: disable-next-line(unsafe-typecast)
        require(!ok && r.length == 4 && bytes4(r) == ListingFacet.PoolPaysNoFee.selector, "a pool with no fee was not refused for it");

        RehearsalToken ta = new RehearsalToken(); RehearsalToken tb = new RehearsalToken();
        ICLFactoryMake(IAdapterFactory(c.upAdapter).factory()).createPool(address(ta), address(tb), int24(200), 79228162514264337593543950336);
        vm.prank(user);
        bytes32 id = lf.listPool{ value: b.fee }(c.upAdapter, address(ta), address(tb), 200);
        require(lf.isCommunityPool(id), "an up. pool no longer lists");
        console2.log("listing rehearsed: a V4 pool with no fee refused, an up. pool listed");
    }
}

/// The pre-queue check, read-only: DATA's four addresses hold this build's code, its selectors are the live
/// sets, its initializer call is exactly this script's, and it applies to the live diamond with every check
/// of the rehearsal.
contract CheckV4Stop is CutV4Stop {
    function _same9(address a, string memory artifact) internal view {
        require(a.code.length > 0, string.concat(artifact, ": no code at the address in DATA"));
        require(keccak256(a.code) == keccak256(vm.getDeployedCode(artifact)), string.concat(artifact, ": the code on chain is not this build's"));
    }

    function run() external override {
        Cfg9 memory c = _cfg9();
        bytes memory data = vm.envBytes("DATA");
        require(!vm.isContext(VmSafe.ForgeContext.ScriptBroadcast), "this check never broadcasts");
        _preflight9(c, true);
        // forge-lint: disable-next-line(unsafe-typecast)
        require(data.length > 4 && bytes4(data) == IDiamondCut.diamondCut.selector, "DATA is not a diamondCut call");
        bytes memory args = new bytes(data.length - 4);
        for (uint256 i = 0; i < args.length; i++) args[i] = data[i + 4];
        (IDiamondCut.FacetCut[] memory cut, address init, bytes memory initData) = abi.decode(args, (IDiamondCut.FacetCut[], address, bytes));
        (Old9 memory o, bytes4[][3] memory live) = _liveSets9(c.diamond);
        require(cut.length == 3, "DATA does not carry three facet cuts");
        // the whole calldata, rebuilt from its four addresses: nothing else can ride in it
        address[3] memory facets = [cut[0].facetAddress, cut[1].facetAddress, cut[2].facetAddress];
        require(keccak256(data) == keccak256(abi.encodeCall(IDiamondCut.diamondCut, (_cut9(facets, live), init, _init9(c)))), "DATA is not this script's cut");
        require(keccak256(initData) == keccak256(_init9(c)), "DATA's initializer call is not this script's");
        _same9(facets[0], "ShapeKeeperFacet.sol:ShapeKeeperFacet");
        _same9(facets[1], "StrategyFacet.sol:StrategyFacet");
        _same9(facets[2], "ListingFacet.sol:ListingFacet");
        _same9(init, "StopInit.sol:StopInit");
        require(_contains(facets[0].code, c.lib), "ShapeKeeperFacet: the code on chain is not linked to LIB");

        _simulate9(c, o, cut, init);
        console2.log("DATA checked at block", block.number);
        console2.log("all four addresses hold this build's code; the cut applies; safe to queue (or execute) THIS data:");
        console2.logBytes32(keccak256(abi.encode(c.diamond, data)));
        console2.log("(the line above is the satellite's queue id for it: keccak256(abi.encode(DIAMOND, DATA)))");
    }
}
