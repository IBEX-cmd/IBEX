// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Script.sol";
import { AdminFacet } from "../src/v2/facets/AdminFacet.sol";
import { FundsFacet } from "../src/v2/facets/FundsFacet.sol";
import { ListingFacet } from "../src/v2/facets/ListingFacet.sol";
import { IDiamondCut } from "../src/v2/diamond/interfaces/IDiamondCut.sol";
import { IDiamondLoupe } from "../src/v2/diamond/interfaces/IDiamondLoupe.sol";
import { V2Deploy } from "../test/v2/V2Deploy.sol";
import { CutListing } from "./CutListing.s.sol";

/// Add funds through the adapter, and the listing fee per wallet (diamondCut #8).
///
/// Two facets are Replaced and one selector is Added; there is no init and no library change:
/// - FundsFacet: Add funds asks the pool's adapter whether it takes the increase itself
///   (`handlesIncrease`); the up. and Uniswap V3 adapters have no such function and keep today's path.
/// - ListingFacet: its ten live selectors Replaced, and `listingFeeFor(address)` Added: a wallet
///   exempt from the vault's fees lists for nothing.
/// The library is the LIVE one (LIB): FundsFacet links it, and its build must be the one on chain.
///
///   DIAMOND=0xb5f5… SATELLITE=0x3ef6… LIB=0x612c… \
///   forge script script/CutFundsListingFee.s.sol:CutFundsListingFee --rpc-url $RPC --fork-block-number $(cast block-number --rpc-url $RPC) \
///     --libraries src/libraries/SnuggleRebalanceLib.sol:SnuggleRebalanceLib:$LIB --broadcast --account <keystore>
///
/// Without LIB it is a DRY RUN and refuses to broadcast. The broadcast deploys the two facets and
/// sends NO call to the diamond or the satellite; it prints the `diamondCut` calldata for
/// `satellite.queue(diamond, data)`. Run CheckFundsListingFee with that DATA before queueing and
/// again before executing.
contract CutFundsListingFee is CutListing {
    struct Old8 { address funds; address listing; }
    struct Cfg8 { address diamond; address satellite; address lib; }

    function _cfg8() internal view returns (Cfg8 memory c) {
        c.diamond = vm.envAddress("DIAMOND"); c.satellite = vm.envAddress("SATELLITE"); c.lib = vm.envOr("LIB", address(0));
    }

    function _preflight(Cfg8 memory c, bool needLib) internal view {
        require(block.chainid == 4663, "not Robinhood Chain (4663)");
        require(block.timestamp + 1 hours > vm.unixTime() / 1000, "simulating at the pinned fork block: pass --fork-block-number $(cast block-number)");
        require(AdminFacet(c.diamond).adminSatellite() == c.satellite, "SATELLITE is not the diamond's satellite");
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

    /// The ten selectors the live listing facet serves: the source's list without the one this cut adds.
    function _listingLiveSigs() internal pure returns (string[] memory ten) {
        string[] memory all = V2Deploy.listingSigs();
        ten = new string[](all.length - 1);
        uint256 k;
        for (uint256 i = 0; i < all.length; i++) {
            if (keccak256(bytes(all[i])) == keccak256("listingFeeFor(address)")) continue;
            ten[k++] = all[i];
        }
        require(k == ten.length, "listingFeeFor(address) is not in the source's list");
    }

    function _liveSets8(address diamond) internal view returns (Old8 memory o, bytes4[] memory funds, bytes4[] memory listing, bytes4[] memory added) {
        (o.funds, funds) = _live(diamond, "increaseLiquidity(uint256,uint256,uint256,uint256)", V2Deploy.fundsSigs(), "funds");
        (o.listing, listing) = _live(diamond, "listPool(address,address,address,uint24)", _listingLiveSigs(), "listing");
        added = new bytes4[](1);
        added[0] = ListingFacet.listingFeeFor.selector;
        require(IDiamondLoupe(diamond).facetAddress(added[0]) == address(0), "listingFeeFor is already on the diamond: this cut has run");
    }

    function _cut8(address funds, address listing, bytes4[] memory liveFunds, bytes4[] memory liveListing, bytes4[] memory added)
        internal pure returns (IDiamondCut.FacetCut[] memory cut)
    {
        cut = new IDiamondCut.FacetCut[](3);
        cut[0] = IDiamondCut.FacetCut(funds, IDiamondCut.FacetCutAction.Replace, liveFunds);
        cut[1] = IDiamondCut.FacetCut(listing, IDiamondCut.FacetCutAction.Replace, liveListing);
        cut[2] = IDiamondCut.FacetCut(listing, IDiamondCut.FacetCutAction.Add, added);
    }

    function run() external virtual override {
        Cfg8 memory c = _cfg8();
        _preflight(c, false);
        (Old8 memory o, bytes4[] memory liveFunds, bytes4[] memory liveListing, bytes4[] memory added) = _liveSets8(c.diamond);

        vm.startBroadcast();
        address funds = address(new FundsFacet());
        address listing = address(new ListingFacet());
        vm.stopBroadcast();
        if (c.lib != address(0)) require(_contains(funds.code, c.lib), "FundsFacet is not linked to LIB: --libraries names another address");

        IDiamondCut.FacetCut[] memory cut = _cut8(funds, listing, liveFunds, liveListing, added);
        bytes memory data = abi.encodeWithSelector(IDiamondCut.diamondCut.selector, cut, address(0), bytes(""));
        _simulate8(c, o, cut);

        console2.log("facets deployed and the cut simulated on the live diamond at block", block.number);
        console2.log("  funds   ", funds);
        console2.log("  listing ", listing);
        console2.log("these addresses are the SIMULATION's: before queueing, run CheckFundsListingFee with DATA set to the bytes below.");
        console2.log("Only then: satellite.queue(DIAMOND, DATA), execute after 1 h:");
        console2.logBytes(data);
    }

    struct Before8 { address treasury; uint256 pools; uint256 total; uint256 facets; uint256 entry; uint256 exit; bool paused;
        uint256 fee; bool open; uint256 community; }

    function _simulate8(Cfg8 memory c, Old8 memory o, IDiamondCut.FacetCut[] memory cut) internal {
        AdminFacet admin = AdminFacet(c.diamond);
        ListingFacet lf = ListingFacet(c.diamond);
        Before8 memory b = Before8(admin.treasury(), admin.poolIdsCount(), admin.totalPositions(),
            IDiamondLoupe(c.diamond).facetAddresses().length, admin.entryFeeBps(), admin.exitFeeBps(), admin.paused(),
            lf.listingFee(), lf.listingOpen(), lf.communityPoolIdsCount());

        vm.prank(c.satellite);
        IDiamondCut(c.diamond).diamondCut(cut, address(0), "");

        // nothing moved: no init ran, and neither facet has a state variable of its own
        require(admin.treasury() == b.treasury && admin.poolIdsCount() == b.pools && admin.totalPositions() == b.total, "config moved");
        require(admin.adminSatellite() == c.satellite && admin.paused() == b.paused, "satellite or pause state moved");
        require(admin.entryFeeBps() == b.entry && admin.exitFeeBps() == b.exit && admin.performanceFeeBps() == 0, "the fees moved");
        require(lf.listingFee() == b.fee && lf.listingOpen() == b.open && lf.communityPoolIdsCount() == b.community, "the listing terms moved");
        // the two old facets serve nothing; the facet count is unchanged (two out, two in)
        require(IDiamondLoupe(c.diamond).facetFunctionSelectors(o.funds).length == 0
             && IDiamondLoupe(c.diamond).facetFunctionSelectors(o.listing).length == 0, "an old facet still serves a selector");
        require(IDiamondLoupe(c.diamond).facetAddresses().length == b.facets, "the facet count changed");
        require(IDiamondLoupe(c.diamond).facetFunctionSelectors(cut[0].facetAddress).length == 2
             && IDiamondLoupe(c.diamond).facetFunctionSelectors(cut[1].facetAddress).length == 11, "the new facets do not serve 2 and 11 selectors");

        // the listing fee per wallet: nothing for an exempt wallet, the fee for anyone else, and the
        // switch address (flagged exempt only while listing is closed) is nobody's wallet
        address anyone = address(0xA11CE5);
        require(!admin.feeExempt(anyone) && lf.listingFeeFor(anyone) == b.fee, "a wallet that is not exempt is not asked the fee");
        vm.prank(c.satellite); admin.setFeeExempt(anyone, true);
        require(lf.listingFeeFor(anyone) == 0, "an exempt wallet is asked a fee");
        vm.prank(c.satellite); admin.setFeeExempt(anyone, false);
        require(lf.listingFeeFor(anyone) == b.fee, "the fee did not come back with the exemption withdrawn");

        _withdrawAll(c.diamond, b.treasury, b.exit);
    }
}

/// The pre-queue check, read-only: decodes DATA and proves on chain that both addresses hold this
/// build's code (FundsFacet linked to LIB), that the selectors are the live sets, that there is no
/// init, and that DATA applies to the live diamond with every check of the rehearsal.
///
///   DIAMOND=… SATELLITE=… LIB=… DATA=0x1f931c1c… \
///   forge script script/CutFundsListingFee.s.sol:CheckFundsListingFee --rpc-url $RPC --fork-block-number $(cast block-number --rpc-url $RPC) \
///     --libraries src/libraries/SnuggleRebalanceLib.sol:SnuggleRebalanceLib:$LIB
contract CheckFundsListingFee is CutFundsListingFee {
    function _same8(address a, string memory artifact) internal view {
        require(a.code.length > 0, string.concat(artifact, ": no code at the address in DATA"));
        require(keccak256(a.code) == keccak256(vm.getDeployedCode(artifact)), string.concat(artifact, ": the code on chain is not this build's"));
    }

    function run() external override {
        Cfg8 memory c = _cfg8();
        bytes memory data = vm.envBytes("DATA");
        require(!vm.isContext(VmSafe.ForgeContext.ScriptBroadcast), "this check never broadcasts");
        _preflight(c, true);
        // forge-lint: disable-next-line(unsafe-typecast)
        require(data.length > 4 && bytes4(data) == IDiamondCut.diamondCut.selector, "DATA is not a diamondCut call");
        bytes memory args = new bytes(data.length - 4);
        for (uint256 i = 0; i < args.length; i++) args[i] = data[i + 4];
        (IDiamondCut.FacetCut[] memory cut, address init, bytes memory initData) = abi.decode(args, (IDiamondCut.FacetCut[], address, bytes));
        require(init == address(0) && initData.length == 0, "DATA carries an init: this cut has none");

        (Old8 memory o, bytes4[] memory liveFunds, bytes4[] memory liveListing, bytes4[] memory added) = _liveSets8(c.diamond);
        require(cut.length == 3, "DATA does not carry three facet cuts");
        require(cut[0].action == IDiamondCut.FacetCutAction.Replace
             && keccak256(abi.encode(cut[0].functionSelectors)) == keccak256(abi.encode(liveFunds)), "funds: not a Replace of the live set");
        require(cut[1].action == IDiamondCut.FacetCutAction.Replace
             && keccak256(abi.encode(cut[1].functionSelectors)) == keccak256(abi.encode(liveListing)), "listing: not a Replace of the live set");
        require(cut[2].action == IDiamondCut.FacetCutAction.Add && cut[2].facetAddress == cut[1].facetAddress
             && keccak256(abi.encode(cut[2].functionSelectors)) == keccak256(abi.encode(added)), "the Add is not listingFeeFor on the new listing facet");
        _same8(cut[0].facetAddress, "FundsFacet.sol:FundsFacet");
        _same8(cut[1].facetAddress, "ListingFacet.sol:ListingFacet");
        require(_contains(cut[0].facetAddress.code, c.lib), "FundsFacet: the code on chain is not linked to LIB");

        _simulate8(c, o, cut);
        console2.log("DATA checked at block", block.number);
        console2.log("both addresses hold this build's code; the cut applies; safe to queue (or execute) THIS data:");
        console2.logBytes32(keccak256(abi.encode(c.diamond, data)));
        console2.log("(the line above is the satellite's queue id for it: keccak256(abi.encode(DIAMOND, DATA)))");
    }
}
