// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Script.sol";
import { StrategyFacet } from "../src/v2/facets/StrategyFacet.sol";
import { KeeperFacet } from "../src/v2/facets/KeeperFacet.sol";
import { ShapeKeeperFacet } from "../src/v2/facets/ShapeKeeperFacet.sol";
import { PositionFacet } from "../src/v2/facets/PositionFacet.sol";
import { RewardsFacet } from "../src/v2/facets/RewardsFacet.sol";

import { IDiamondCut } from "../src/v2/diamond/interfaces/IDiamondCut.sol";
import { V2Deploy } from "../test/v2/V2Deploy.sol";

/// The panic sell (2026-10-03, diamondCut #5): the stop of cut #4 extended to spot bands. The
/// same three facets change again — StrategyFacet (setStop on spot, getStop returns the
/// guarded side), KeeperFacet (action 5 → stopPosition), ShapeKeeperFacet (stopLimit becomes
/// stopPosition: one selector Removed, one Added). No init: the zap and the venue routes
/// written by cut #4 stay. Deploys the facets, then — in simulation only — applies the cut as
/// the satellite, checks every live position still reads and the config is still there, and
/// prints the `diamondCut` calldata for `satellite.queue(diamond, data)` (1 h later: `execute`).
///
///   DIAMOND=0xb5f5… SATELLITE=0x3ef6… LIB=0x88672B6EE5477e1a8Aff85443dABbFAaaaF85Ee7 \
///   ZAP=0x36A1B2417a9868A601673aCF2495f6AFCFCedb9f UP_PA=0x42e6f1C48e3581998609E368CC4CF2e62c72558f \
///   forge script script/CutPanicSell.s.sol --rpc-url $RPC --fork-block-number $(cast block-number --rpc-url $RPC) \
///     --libraries src/libraries/SnuggleRebalanceLib.sol:SnuggleRebalanceLib:$LIB \
///     --broadcast --private-key $DEPLOYER_PK
contract CutPanicSell is Script {
    function _contains(bytes memory code, address a) internal pure returns (bool) {
        bytes20 want = bytes20(a);
        for (uint256 i = 0; i + 20 <= code.length; i++) {
            bool ok = true;
            for (uint256 j = 0; j < 20; j++) { if (code[i + j] != want[j]) { ok = false; break; } }
            if (ok) return true;
        }
        return false;
    }

    function _without(string[] memory all, string[] memory drop) internal pure returns (string[] memory out) {
        uint256 n;
        out = new string[](all.length);
        for (uint256 i = 0; i < all.length; i++) {
            bool d;
            for (uint256 j = 0; j < drop.length; j++) if (keccak256(bytes(all[i])) == keccak256(bytes(drop[j]))) d = true;
            if (!d) out[n++] = all[i];
        }
        assembly { mstore(out, n) }
    }

    function run() external {
        address diamond = vm.envAddress("DIAMOND");
        address satellite = vm.envAddress("SATELLITE");
        address lib = vm.envAddress("LIB");
        address zap = vm.envAddress("ZAP");
        address upPa = vm.envAddress("UP_PA");
        require(block.chainid == 4663, "not Robinhood Chain (4663)");
        require(block.timestamp + 1 hours > vm.unixTime() / 1000, "simulating at the pinned fork block: pass --fork-block-number $(cast block-number)");
        require(StrategyFacet(diamond).stopConfig() == zap, "cut #4 is not live: no zap configured");

        vm.startBroadcast();
        address strategy = address(new StrategyFacet());
        address keeper = address(new KeeperFacet());
        address shapeKeeper = address(new ShapeKeeperFacet());
        vm.stopBroadcast();
        require(_contains(keeper.code, lib) && _contains(shapeKeeper.code, lib), "a facet is not linked to LIB: --libraries names another address");

        // stopLimit leaves, stopPosition arrives; everything else these facets serve is Replaced
        string[] memory gone = new string[](1); gone[0] = "stopLimit(uint256)";
        string[] memory arrived = new string[](1); arrived[0] = "stopPosition(uint256)";

        IDiamondCut.FacetCut[] memory cut = new IDiamondCut.FacetCut[](4);
        cut[0] = IDiamondCut.FacetCut(strategy, IDiamondCut.FacetCutAction.Replace, V2Deploy.selectors(V2Deploy.strategySigs()));
        cut[1] = IDiamondCut.FacetCut(keeper, IDiamondCut.FacetCutAction.Replace, V2Deploy.selectors(V2Deploy.keeperSigs()));
        cut[2] = IDiamondCut.FacetCut(address(0), IDiamondCut.FacetCutAction.Remove, V2Deploy.selectors(gone));
        cut[3] = IDiamondCut.FacetCut(shapeKeeper, IDiamondCut.FacetCutAction.Replace, V2Deploy.selectors(_without(V2Deploy.shapeKeeperSigs(), arrived)));
        // the Add rides in the same cut, after the Replace of the facet's other selectors
        IDiamondCut.FacetCut[] memory full = new IDiamondCut.FacetCut[](5);
        for (uint256 i = 0; i < 4; i++) full[i] = cut[i];
        full[4] = IDiamondCut.FacetCut(shapeKeeper, IDiamondCut.FacetCutAction.Add, V2Deploy.selectors(arrived));
        cut = full;
        bytes memory data = abi.encodeWithSelector(IDiamondCut.diamondCut.selector, cut, address(0), "");

        // simulation only (never broadcast): the cut as the satellite, then the live reads
        vm.prank(satellite);
        IDiamondCut(diamond).diamondCut(cut, address(0), "");
        require(StrategyFacet(diamond).stopConfig() == zap, "the zap config did not survive the cut");
        require(StrategyFacet(diamond).zapRoute(upPa).kind == 1, "the up. route did not survive the cut");
        uint256 n = PositionFacet(diamond).nextPositionId();
        for (uint256 id = 1; id < n; id++) {
            if (PositionFacet(diamond).positionOwner(id) == address(0)) continue;
            RewardsFacet(diamond).stakingEnabled(id);
            PositionFacet(diamond).getPosition(id);
            StrategyFacet(diamond).getStop(id);   // the widened struct decodes for every live position
        }
        console2.log("facets deployed and the cut simulated on the live diamond at block", block.number);
        console2.log("  strategy    ", strategy);
        console2.log("  keeper      ", keeper);
        console2.log("  shapeKeeper ", shapeKeeper);
        console2.log("queue this on the satellite (cast send SATELLITE 'queue(address,bytes)' DIAMOND DATA), then execute after 1 h:");
        console2.logBytes(data);
    }
}
