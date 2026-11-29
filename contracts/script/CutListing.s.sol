// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Script.sol";
import { AdminFacet } from "../src/v2/facets/AdminFacet.sol";
import { PositionFacet } from "../src/v2/facets/PositionFacet.sol";
import { FundsFacet } from "../src/v2/facets/FundsFacet.sol";
import { StrategyFacet } from "../src/v2/facets/StrategyFacet.sol";
import { KeeperFacet } from "../src/v2/facets/KeeperFacet.sol";
import { ShapeKeeperFacet } from "../src/v2/facets/ShapeKeeperFacet.sol";
import { RewardsFacet } from "../src/v2/facets/RewardsFacet.sol";
import { ListingFacet } from "../src/v2/facets/ListingFacet.sol";
import { ListingInit } from "../src/v2/ListingInit.sol";
import { StakingManager } from "../src/StakingManager.sol";
import { Position } from "../src/v2/AppStorage.sol";
import { IDiamondCut } from "../src/v2/diamond/interfaces/IDiamondCut.sol";
import { IDiamondLoupe } from "../src/v2/diamond/interfaces/IDiamondLoupe.sol";
import { IPositionAdapter } from "../src/interfaces/IPositionAdapter.sol";
import { IRewardAdapter } from "../src/interfaces/IRewardAdapter.sol";
import { V2Deploy } from "../test/v2/V2Deploy.sol";
import { CutFlowFees, IERC20Bal } from "./CutFlowFees.s.sol";

interface ICLFactoryMake { function createPool(address tokenA, address tokenB, int24 tickSpacing, uint160 sqrtPriceX96) external returns (address); }
interface IAdapterFactory { function factory() external view returns (address); }

/// A plain token, deployed in SIMULATION only, to make a pool nobody has listed.
contract RehearsalToken {
    string public name = "Rehearsal"; string public symbol = "RH"; uint8 public decimals = 18;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    function mint(address to, uint256 a) external { balanceOf[to] += a; }
    function approve(address sp, uint256 a) external returns (bool) { allowance[msg.sender][sp] = a; return true; }
    function transfer(address to, uint256 a) external returns (bool) { balanceOf[msg.sender] -= a; balanceOf[to] += a; return true; }
    function transferFrom(address from, address to, uint256 a) external returns (bool) {
        uint256 al = allowance[from][msg.sender];
        if (al != type(uint256).max) allowance[from][msg.sender] = al - a;
        balanceOf[from] -= a; balanceOf[to] += a; return true;
    }
}

/// Public listing and the buy-tax bookkeeping (diamondCut #7).
///
/// Six facets are Replaced: admin, position, rewards and shapeKeeper (their code changed), and
/// keeper and funds (unchanged source, but they link the library, which has a new build: left
/// out, the spot rebalance and the remint would keep the venue's figures). StrategyFacet is
/// untouched. ListingFacet is Added with its ten selectors, and ListingInit opens the two venues,
/// sets the refused addresses and the listing fee in the cut's own transaction.
///
/// Every Replace list is the facet's LIVE selector set, read from the loupe and checked against
/// the source's list (V2Deploy). After the simulated cut each old facet must serve nothing, every
/// live position must still withdraw, and a listing is rehearsed end to end on a pool made for it.
///
/// Step 0 (once, before this script): deploy the new library build and note its address:
///   forge create src/libraries/SnuggleRebalanceLib.sol:SnuggleRebalanceLib --rpc-url $RPC --account <keystore>
///
///   DIAMOND=0xb5f5… SATELLITE=0x3ef6… LIB=<step 0> GAS_BANK=0x3fc7… UP_ADAPTER=… UP_REWARD_ADAPTER=0x7D72… UNI_ADAPTER=… FEE_WEI=2000000000000000 \
///   forge script script/CutListing.s.sol:CutListing --rpc-url $RPC --fork-block-number $(cast block-number --rpc-url $RPC) \
///     --libraries src/libraries/SnuggleRebalanceLib.sol:SnuggleRebalanceLib:$LIB --broadcast --account <keystore>
///
/// Without LIB the script is a DRY RUN (the library is linked in simulation only) and refuses to
/// broadcast. The broadcast deploys the seven facets and the init; it sends NO call to the
/// diamond or the satellite. It prints the `diamondCut` calldata for
/// `satellite.queue(diamond, data)`; the owner queues it, and executes it an hour later.
contract CutListing is CutFlowFees {
    struct OldL { address admin; address position; address funds; address keeper; address shapeKeeper; address rewards; }
    struct NewL { address admin; address position; address funds; address keeper; address shapeKeeper; address rewards; address listing; address init; }
    struct Cfg { address diamond; address satellite; address lib; address gasBank; address upAdapter; address upRewardAdapter; address uniAdapter; uint256 feeWei; }

    function _cfg() internal view returns (Cfg memory c) {
        c.diamond = vm.envAddress("DIAMOND"); c.satellite = vm.envAddress("SATELLITE"); c.lib = vm.envOr("LIB", address(0));
        c.gasBank = vm.envAddress("GAS_BANK"); c.upAdapter = vm.envAddress("UP_ADAPTER"); c.upRewardAdapter = vm.envAddress("UP_REWARD_ADAPTER");
        c.uniAdapter = vm.envAddress("UNI_ADAPTER"); c.feeWei = vm.envUint("FEE_WEI");
    }

    /// What is live, and that it is what the source lists.
    function _liveSetsL(address diamond) internal view returns (OldL memory o, bytes4[][6] memory live, bytes4[] memory added) {
        string[] memory adminSigs = new string[](37);
        {
            string[] memory a = V2Deploy.adminSigs();
            for (uint256 i = 0; i < 36; i++) adminSigs[i] = a[i];
            adminSigs[36] = "referrer(address)";
        }
        (o.admin, live[0]) = _live(diamond, "setPerformanceFee(uint256)", adminSigs, "admin");
        (o.position, live[1]) = _live(diamond, "withdraw(uint256,bool)", V2Deploy.positionSigs(), "position");
        (o.funds, live[2]) = _live(diamond, "increaseLiquidity(uint256,uint256,uint256,uint256)", V2Deploy.fundsSigs(), "funds");
        (o.keeper, live[3]) = _live(diamond, "executeKeeperAction(uint256,uint8)", V2Deploy.keeperSigs(), "keeper");
        (o.shapeKeeper, live[4]) = _live(diamond, "stopPosition(uint256)", V2Deploy.shapeKeeperSigs(), "shapeKeeper");
        (o.rewards, live[5]) = _live(diamond, "harvest(uint256)", V2Deploy.rewardsSigs(), "rewards");
        added = V2Deploy.selectors(V2Deploy.listingSigs());
        for (uint256 i = 0; i < added.length; i++)
            require(IDiamondLoupe(diamond).facetAddress(added[i]) == address(0), "a listing selector is already on the diamond: this cut has run");
    }

    /// The init's arguments, built from the live diamond: both venues, and every contract the vault
    /// trusts in another role that listPool does not already refuse by itself.
    function _initData(Cfg memory c) internal view returns (bytes memory) {
        ListingInit.Venue[] memory v = new ListingInit.Venue[](2);
        v[0] = ListingInit.Venue(c.upAdapter, true, c.upRewardAdapter);
        v[1] = ListingInit.Venue(c.uniAdapter, true, address(0));
        address sm = AdminFacet(c.diamond).stakingManager();
        address[] memory refused = new address[](9);
        refused[0] = c.upAdapter; refused[1] = c.uniAdapter; refused[2] = c.upRewardAdapter;
        refused[3] = address(StakingManager(sm).feeTransferHelper());
        refused[4] = StrategyFacet(c.diamond).zapRoute(c.upAdapter).router;
        refused[5] = StrategyFacet(c.diamond).zapRoute(c.uniAdapter).router;
        refused[6] = c.gasBank; refused[7] = StrategyFacet(c.diamond).stopConfig(); refused[8] = sm;
        for (uint256 i = 0; i < refused.length; i++) require(refused[i].code.length > 0, "a refused address has no code: wrong address");
        return abi.encodeCall(ListingInit.init, (v, refused, c.feeWei));
    }

    /// The venues are the adapters live pools already use, and the reward adapter is the one the
    /// gauged up. pools name.
    function _checkVenues(Cfg memory c) internal view {
        AdminFacet admin = AdminFacet(c.diamond);
        bool up; bool uni; bool ra;
        uint256 n = admin.poolIdsCount();
        for (uint256 i = 0; i < n; i++) {
            (,,,,,, IPositionAdapter pa, IRewardAdapter r) = admin.approvedPools(admin.poolIds(i));
            if (address(pa) == c.upAdapter) { up = true; if (address(r) == c.upRewardAdapter) ra = true; }
            if (address(pa) == c.uniAdapter) uni = true;
        }
        require(up && uni && ra, "UP_ADAPTER, UNI_ADAPTER or UP_REWARD_ADAPTER is not one the live pools use");
        require(c.upAdapter != c.uniAdapter, "the two venues are the same adapter");
        require(c.feeWei <= 0.05 ether, "FEE_WEI above the cap");
    }

    function run() external virtual override {
        Cfg memory c = _cfg();
        require(block.chainid == 4663, "not Robinhood Chain (4663)");
        require(block.timestamp + 1 hours > vm.unixTime() / 1000, "simulating at the pinned fork block: pass --fork-block-number $(cast block-number)");
        require(AdminFacet(c.diamond).adminSatellite() == c.satellite, "SATELLITE is not the diamond's satellite");
        _checkVenues(c);
        if (c.lib == address(0)) {
            require(!vm.isContext(VmSafe.ForgeContext.ScriptBroadcast), "no LIB: dry run only, never broadcast");
            console2.log("DRY RUN: no LIB given, the library is linked in simulation only");
        } else {
            bytes memory onchain = c.lib.code;
            require(onchain.length > 0, "LIB has no code");
            require(_maskedHash(onchain, c.lib) == keccak256(vm.getDeployedCode("SnuggleRebalanceLib.sol:SnuggleRebalanceLib")),
                    "LIB bytecode != compiled SnuggleRebalanceLib");
        }

        (OldL memory o, bytes4[][6] memory live, bytes4[] memory added) = _liveSetsL(c.diamond);

        // ---- deploy (the only broadcast) ----
        NewL memory n;
        vm.startBroadcast();
        n.admin = address(new AdminFacet());
        n.position = address(new PositionFacet());
        n.funds = address(new FundsFacet());
        n.keeper = address(new KeeperFacet());
        n.shapeKeeper = address(new ShapeKeeperFacet());
        n.rewards = address(new RewardsFacet());
        n.listing = address(new ListingFacet());
        n.init = address(new ListingInit());
        vm.stopBroadcast();
        if (c.lib != address(0)) {
            require(_contains(n.position.code, c.lib) && _contains(n.funds.code, c.lib) && _contains(n.keeper.code, c.lib)
                 && _contains(n.shapeKeeper.code, c.lib) && _contains(n.rewards.code, c.lib),
                    "a facet is not linked to LIB: --libraries names another address");
        }

        IDiamondCut.FacetCut[] memory cut = _cutOf(n, live, added);
        bytes memory initData = _initData(c);
        bytes memory data = abi.encodeWithSelector(IDiamondCut.diamondCut.selector, cut, n.init, initData);

        // ---- simulation only (never broadcast): the cut as the satellite, then the checks ----
        _simulateL(c, o, cut, n.init, initData);

        console2.log("facets deployed and the cut simulated on the live diamond at block", block.number);
        console2.log("  admin       ", n.admin);
        console2.log("  position    ", n.position);
        console2.log("  funds       ", n.funds);
        console2.log("  keeper      ", n.keeper);
        console2.log("  shapeKeeper ", n.shapeKeeper);
        console2.log("  rewards     ", n.rewards);
        console2.log("  listing     ", n.listing);
        console2.log("  ListingInit ", n.init);
        console2.log("these addresses are the SIMULATION's: before queueing, run CheckListingCut with DATA set to the bytes below");
        console2.log("(it proves each address holds its facet's code on chain). Only then: satellite.queue(DIAMOND, DATA), execute after 1 h:");
        console2.logBytes(data);
    }

    function _cutOf(NewL memory n, bytes4[][6] memory live, bytes4[] memory added) internal pure returns (IDiamondCut.FacetCut[] memory cut) {
        cut = new IDiamondCut.FacetCut[](7);
        cut[0] = IDiamondCut.FacetCut(n.admin, IDiamondCut.FacetCutAction.Replace, live[0]);
        cut[1] = IDiamondCut.FacetCut(n.position, IDiamondCut.FacetCutAction.Replace, live[1]);
        cut[2] = IDiamondCut.FacetCut(n.funds, IDiamondCut.FacetCutAction.Replace, live[2]);
        cut[3] = IDiamondCut.FacetCut(n.keeper, IDiamondCut.FacetCutAction.Replace, live[3]);
        cut[4] = IDiamondCut.FacetCut(n.shapeKeeper, IDiamondCut.FacetCutAction.Replace, live[4]);
        cut[5] = IDiamondCut.FacetCut(n.rewards, IDiamondCut.FacetCutAction.Replace, live[5]);
        cut[6] = IDiamondCut.FacetCut(n.listing, IDiamondCut.FacetCutAction.Add, added);
    }

    struct Before { address treasury; uint256 pools; uint256 total; address zap; uint256 facets; uint256 entry; uint256 exit; bool paused; uint256 treasuryEth; }

    function _simulateL(Cfg memory c, OldL memory o, IDiamondCut.FacetCut[] memory cut, address init, bytes memory initData) internal {
        AdminFacet admin = AdminFacet(c.diamond);
        ListingFacet lf = ListingFacet(c.diamond);
        Before memory b = Before(admin.treasury(), admin.poolIdsCount(), admin.totalPositions(), StrategyFacet(c.diamond).stopConfig(),
            IDiamondLoupe(c.diamond).facetAddresses().length, admin.entryFeeBps(), admin.exitFeeBps(), admin.paused(), admin.treasury().balance);

        vm.prank(c.satellite);
        IDiamondCut(c.diamond).diamondCut(cut, init, initData);

        // listing is configured as asked, and nothing is listed yet
        require(lf.listingFee() == c.feeWei, "the listing fee was not set");
        { (bool open, address ra) = lf.listingVenue(c.upAdapter); require(open && ra == c.upRewardAdapter, "the up. venue is not open with its reward adapter"); }
        { (bool open, address ra) = lf.listingVenue(c.uniAdapter); require(open && ra == address(0), "the Uniswap venue is not open"); }
        require(lf.communityPoolIdsCount() == 0, "a public pool exists before any listing");
        // nothing else moved
        require(admin.treasury() == b.treasury && admin.poolIdsCount() == b.pools && admin.totalPositions() == b.total, "config moved");
        require(admin.adminSatellite() == c.satellite && admin.paused() == b.paused, "satellite or pause state moved");
        require(admin.entryFeeBps() == b.entry && admin.exitFeeBps() == b.exit && admin.performanceFeeBps() == 0, "the fees moved");
        require(StrategyFacet(c.diamond).stopConfig() == b.zap, "the zap config did not survive the cut");
        // every old facet serves nothing now; one facet more than before (the listing facet)
        require(IDiamondLoupe(c.diamond).facetFunctionSelectors(o.admin).length == 0
             && IDiamondLoupe(c.diamond).facetFunctionSelectors(o.position).length == 0
             && IDiamondLoupe(c.diamond).facetFunctionSelectors(o.funds).length == 0
             && IDiamondLoupe(c.diamond).facetFunctionSelectors(o.keeper).length == 0
             && IDiamondLoupe(c.diamond).facetFunctionSelectors(o.shapeKeeper).length == 0
             && IDiamondLoupe(c.diamond).facetFunctionSelectors(o.rewards).length == 0, "an old facet still serves a selector");
        require(IDiamondLoupe(c.diamond).facetAddresses().length == b.facets + 1, "facet count is not one more");

        _rehearseListing(c, b);
        _withdrawAll(c.diamond, b.treasury, b.exit);
    }

    /// A listing, end to end, on a pool made for it on the up. factory (simulation only).
    function _rehearseListing(Cfg memory c, Before memory b) internal {
        AdminFacet admin = AdminFacet(c.diamond);
        ListingFacet lf = ListingFacet(c.diamond);
        address user = address(0xA11CE5);
        vm.deal(user, 1 ether);
        RehearsalToken ta = new RehearsalToken(); RehearsalToken tb = new RehearsalToken();
        address pool = ICLFactoryMake(IAdapterFactory(c.upAdapter).factory()).createPool(address(ta), address(tb), int24(200), 79228162514264337593543950336);

        // The launch sets the listing switch before the cut executes, so this can run with listing
        // closed on chain. The rehearsal needs it open (in simulation only) for every refusal below to
        // be reached for its own reason; the switch's own refusal is tested first.
        address sw = lf.LISTING_SWITCH();
        bytes memory listNew = abi.encodeCall(ListingFacet.listPool, (c.upAdapter, address(ta), address(tb), 200));
        vm.prank(c.satellite); admin.setFeeExempt(sw, true);
        _refused(c, user, listNew, ListingFacet.ListingNotOffered.selector, "listed while the switch was on");
        vm.prank(c.satellite); admin.setFeeExempt(sw, false);
        // a pool the admin listed is closed to the public
        {
            (, address t0, address t1, uint24 fee,,, IPositionAdapter pa,) = admin.approvedPools(admin.poolIds(0));
            _refused(c, user, abi.encodeCall(ListingFacet.listPool, (address(pa), t0, t1, fee)), ListingFacet.PoolAlreadyListed.selector,
                "an admin-listed pool was listed again by the public");
        }
        // the listing
        vm.prank(user);
        bytes32 id = lf.listPool{ value: c.feeWei }(c.upAdapter, address(ta), address(tb), 200);
        require(id == lf.poolIdOf(c.upAdapter, pool) && lf.isCommunityPool(id) && lf.communityPoolIdsCount() == 1, "the listing is not recorded");
        require(b.treasury.balance == b.treasuryEth + c.feeWei, "the treasury was not paid the listing fee");
        require(admin.poolIdsCount() == b.pools, "the admin's pool list changed");
        _refused(c, user, listNew, ListingFacet.PoolAlreadyListed.selector, "listed twice");
        // a position on it opens and exits (after the pool's five minutes of price history)
        ta.mint(user, 100 ether); tb.mint(user, 100 ether);
        vm.startPrank(user);
        ta.approve(c.diamond, type(uint256).max); tb.approve(c.diamond, type(uint256).max);
        vm.warp(vm.getBlockTimestamp() + 6 minutes);
        uint256 pos = PositionFacet(c.diamond).deposit(id, 10 ether, 10 ether, 2000, 0, false, false, vm.getBlockTimestamp() + 600, address(0));
        vm.warp(vm.getBlockTimestamp() + 61);
        PositionFacet(c.diamond).withdraw(pos, false);
        vm.stopPrank();
        require(ta.balanceOf(c.diamond) == 0 && tb.balanceOf(c.diamond) == 0, "the rehearsal left tokens in the diamond");
        // the admin's kill switch, and no way back in for the public
        vm.prank(c.satellite); admin.removePool(id);
        _refused(c, user, listNew, ListingFacet.PoolAlreadyListed.selector, "a removed pool was listed again");
        console2.log("listing rehearsed: listed, deposited, withdrawn, removed; switch and refusals hold");
    }

    /// The call must fail, and for THIS reason: a refusal that happens for another one proves nothing.
    function _refused(Cfg memory c, address user, bytes memory callData, bytes4 reason, string memory what) internal {
        vm.prank(user);
        (bool ok, bytes memory ret) = c.diamond.call{ value: c.feeWei }(callData);
        require(!ok, what);
        // forge-lint: disable-next-line(unsafe-typecast)
        require(ret.length >= 4 && bytes4(ret) == reason, string.concat(what, ": refused, but not for the expected reason"));
    }

    /// Every live position still reads, and its owner can withdraw (simulation only).
    function _withdrawAll(address diamond, address treasury, uint256 exitBps) internal {
        AdminFacet admin = AdminFacet(diamond);
        uint256 n = PositionFacet(diamond).nextPositionId();
        uint256 done;
        for (uint256 id = 1; id < n; id++) {
            address owner = PositionFacet(diamond).positionOwner(id);
            if (owner == address(0)) continue;
            RewardsFacet(diamond).stakingEnabled(id);
            StrategyFacet(diamond).getStop(id);
            Position memory p = PositionFacet(diamond).getPosition(id);
            (, address t0, address t1,,,,,) = admin.approvedPools(p.poolId);
            uint256 o0 = IERC20Bal(t0).balanceOf(owner); uint256 o1 = IERC20Bal(t1).balanceOf(owner);
            uint256 f0 = IERC20Bal(t0).balanceOf(treasury); uint256 f1 = IERC20Bal(t1).balanceOf(treasury);
            vm.prank(owner);
            PositionFacet(diamond).withdraw(id, false);
            o0 = IERC20Bal(t0).balanceOf(owner) - o0; o1 = IERC20Bal(t1).balanceOf(owner) - o1;
            f0 = IERC20Bal(t0).balanceOf(treasury) - f0; f1 = IERC20Bal(t1).balanceOf(treasury) - f1;
            done++;
            if (admin.feeExempt(owner) || owner == treasury) continue;
            require(f0 * 10_000 <= (o0 + f0) * exitBps + 10_000 && f1 * 10_000 <= (o1 + f1) * exitBps + 10_000, "exit fee above the rate");
        }
        console2.log("live positions withdrawn in simulation:", done);
    }
}

/// The pre-queue check, read-only: nothing is broadcast and no key is needed. Decodes DATA and
/// proves, on chain, that every address in it holds exactly this build's code for its role (linked
/// to LIB), that the init call is the one this script builds from the live diamond, and that DATA
/// applies to the live diamond with every check of the rehearsal. Run it again right before execute.
///
///   (the same variables as CutListing, LIB required) DATA=0x1f931c1c… \
///   forge script script/CutListing.s.sol:CheckListingCut --rpc-url $RPC --fork-block-number $(cast block-number --rpc-url $RPC) \
///     --libraries src/libraries/SnuggleRebalanceLib.sol:SnuggleRebalanceLib:$LIB
contract CheckListingCut is CutListing {
    function _sameL(address a, string memory artifact) internal view {
        require(a.code.length > 0, string.concat(artifact, ": no code at the address in DATA"));
        require(keccak256(a.code) == keccak256(vm.getDeployedCode(artifact)), string.concat(artifact, ": the code on chain is not this build's"));
    }

    function run() external override {
        Cfg memory c = _cfg();
        bytes memory data = vm.envBytes("DATA");
        require(block.chainid == 4663, "not Robinhood Chain (4663)");
        require(block.timestamp + 1 hours > vm.unixTime() / 1000, "simulating at the pinned fork block: pass --fork-block-number $(cast block-number)");
        require(!vm.isContext(VmSafe.ForgeContext.ScriptBroadcast), "this check never broadcasts");
        require(AdminFacet(c.diamond).adminSatellite() == c.satellite, "SATELLITE is not the diamond's satellite");
        _checkVenues(c);
        require(c.lib != address(0), "LIB is required");
        {
            bytes memory onchain = c.lib.code;
            require(onchain.length > 0, "LIB has no code");
            require(_maskedHash(onchain, c.lib) == keccak256(vm.getDeployedCode("SnuggleRebalanceLib.sol:SnuggleRebalanceLib")),
                    "LIB bytecode != compiled SnuggleRebalanceLib");
        }
        // forge-lint: disable-next-line(unsafe-typecast)
        require(data.length > 4 && bytes4(data) == IDiamondCut.diamondCut.selector, "DATA is not a diamondCut call");
        bytes memory args = new bytes(data.length - 4);
        for (uint256 i = 0; i < args.length; i++) args[i] = data[i + 4];
        (IDiamondCut.FacetCut[] memory cut, address init, bytes memory initData) = abi.decode(args, (IDiamondCut.FacetCut[], address, bytes));

        (OldL memory o, bytes4[][6] memory live, bytes4[] memory added) = _liveSetsL(c.diamond);
        require(cut.length == 7, "DATA does not carry seven facet cuts");
        string[6] memory art = ["AdminFacet.sol:AdminFacet", "PositionFacet.sol:PositionFacet", "FundsFacet.sol:FundsFacet",
            "KeeperFacet.sol:KeeperFacet", "ShapeKeeperFacet.sol:ShapeKeeperFacet", "RewardsFacet.sol:RewardsFacet"];
        for (uint256 i = 0; i < 6; i++) {
            require(cut[i].action == IDiamondCut.FacetCutAction.Replace, "a Replace was expected");
            require(keccak256(abi.encode(cut[i].functionSelectors)) == keccak256(abi.encode(live[i])), string.concat(art[i], ": selectors are not the live set"));
            _sameL(cut[i].facetAddress, art[i]);
            // ...and the code on chain names LIB itself: the comparison above is against the artifact as
            // --libraries linked it, which proves nothing if --libraries named another address than LIB.
            // Every facet but the admin one calls the library.
            if (i > 0) require(_contains(cut[i].facetAddress.code, c.lib), string.concat(art[i], ": the code on chain is not linked to LIB"));
        }
        require(cut[6].action == IDiamondCut.FacetCutAction.Add
             && keccak256(abi.encode(cut[6].functionSelectors)) == keccak256(abi.encode(added)), "the Add is not the listing facet's ten selectors");
        _sameL(cut[6].facetAddress, "ListingFacet.sol:ListingFacet");
        _sameL(init, "ListingInit.sol:ListingInit");
        require(keccak256(initData) == keccak256(_initData(c)), "the init call is not the one built from the live diamond and these variables");

        _simulateL(c, o, cut, init, initData);
        console2.log("DATA checked at block", block.number);
        console2.log("every address holds its facet's code, linked to LIB; the cut applies; safe to queue (or execute) THIS data:");
        console2.logBytes32(keccak256(abi.encode(c.diamond, data)));
        console2.log("(the line above is the satellite's queue id for it: keccak256(abi.encode(DIAMOND, DATA)))");
    }
}
