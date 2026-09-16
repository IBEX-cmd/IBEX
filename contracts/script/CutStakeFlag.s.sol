// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Script.sol";
import { PositionFacet } from "../src/v2/facets/PositionFacet.sol";
import { StrategyFacet } from "../src/v2/facets/StrategyFacet.sol";
import { RewardsFacet } from "../src/v2/facets/RewardsFacet.sol";
import { IDiamondCut } from "../src/v2/diamond/interfaces/IDiamondCut.sol";
import { V2Deploy } from "../test/v2/V2Deploy.sol";

/// The emissions-or-fees flag on the one-token deposit and on depositShape (2026-09-16, the
/// follow-up to the switch cut): two facets change, one new overload on each. Deploys both,
/// then — in simulation only — applies the cut as the satellite, checks every live position
/// still reads, and prints the `diamondCut` calldata for `satellite.queue(diamond, data)`
/// (1 h later: `execute`).
///
///   DIAMOND=0xb5f5… SATELLITE=0x3ef6… LIB=0x88672B6EE5477e1a8Aff85443dABbFAaaaF85Ee7 \
///   forge script script/CutStakeFlag.s.sol --rpc-url $RPC --fork-block-number $(cast block-number --rpc-url $RPC) \
///     --libraries src/libraries/SnuggleRebalanceLib.sol:SnuggleRebalanceLib:$LIB \
///     --broadcast --private-key $DEPLOYER_PK
contract CutStakeFlag is Script {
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
        require(block.chainid == 4663, "not Robinhood Chain (4663)");
        require(block.timestamp + 1 hours > vm.unixTime() / 1000, "simulating at the pinned fork block: pass --fork-block-number $(cast block-number)");

        vm.startBroadcast();
        address position = address(new PositionFacet());
        address strategy = address(new StrategyFacet());
        vm.stopBroadcast();
        require(_contains(position.code, lib), "PositionFacet is not linked to LIB: --libraries names another address");

        // the new overloads are Added; everything else these facets serve is Replaced
        string[] memory newPos = new string[](1);
        newPos[0] = "depositSingleSided(bytes32,address,uint256,uint24,uint256,bool,bool,uint256,address,bool)";
        string[] memory newStr = new string[](1);
        newStr[0] = "depositShape((bytes32,uint8,uint256,uint256,int24,uint8,uint8,uint256,bool,bool,bool,uint64,uint256,address),bool)";

        IDiamondCut.FacetCut[] memory cut = new IDiamondCut.FacetCut[](4);
        cut[0] = IDiamondCut.FacetCut(position, IDiamondCut.FacetCutAction.Replace, V2Deploy.selectors(_without(V2Deploy.positionSigs(), newPos)));
        cut[1] = IDiamondCut.FacetCut(position, IDiamondCut.FacetCutAction.Add, V2Deploy.selectors(newPos));
        cut[2] = IDiamondCut.FacetCut(strategy, IDiamondCut.FacetCutAction.Replace, V2Deploy.selectors(_without(V2Deploy.strategySigs(), newStr)));
        cut[3] = IDiamondCut.FacetCut(strategy, IDiamondCut.FacetCutAction.Add, V2Deploy.selectors(newStr));
        bytes memory data = abi.encodeWithSelector(IDiamondCut.diamondCut.selector, cut, address(0), "");

        // simulation only (never broadcast): the cut as the satellite, then the live reads
        vm.prank(satellite);
        IDiamondCut(diamond).diamondCut(cut, address(0), "");
        uint256 n = PositionFacet(diamond).nextPositionId();
        for (uint256 id = 1; id < n; id++) {
            if (PositionFacet(diamond).positionOwner(id) == address(0)) continue;
            RewardsFacet(diamond).stakingEnabled(id);
            PositionFacet(diamond).getPosition(id);
        }
        console2.log("facets deployed and the cut simulated on the live diamond at block", block.number);
        console2.log("  position ", position);
        console2.log("  strategy ", strategy);
        console2.log("queue this on the satellite (cast send SATELLITE 'queue(address,bytes)' DIAMOND DATA), then execute after 1 h:");
        console2.logBytes(data);
    }
}
