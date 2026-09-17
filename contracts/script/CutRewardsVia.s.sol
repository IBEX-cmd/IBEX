// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Script.sol";
import { PositionFacet } from "../src/v2/facets/PositionFacet.sol";
import { RewardsFacet } from "../src/v2/facets/RewardsFacet.sol";
import { KeeperFacet } from "../src/v2/facets/KeeperFacet.sol";
import { FundsFacet } from "../src/v2/facets/FundsFacet.sol";
import { ShapeKeeperFacet } from "../src/v2/facets/ShapeKeeperFacet.sol";
import { IDiamondCut } from "../src/v2/diamond/interfaces/IDiamondCut.sol";
import { V2Deploy } from "../test/v2/V2Deploy.sol";

/// Gate 2 M-1 (2026-09-17): emissions are split through the adapter that paid them
/// (PositionBase `_rewardsVia` / `_splitEarnings`, inlined into the five facets that split).
/// No new selector: five Replace cuts. Deploys the five, simulates the cut as the satellite,
/// checks every live position still reads, prints the calldata for `satellite.queue`.
///
///   DIAMOND=0xb5f5… SATELLITE=0x3ef6… LIB=0x88672B6EE5477e1a8Aff85443dABbFAaaaF85Ee7 \
///   forge script script/CutRewardsVia.s.sol --rpc-url $RPC --fork-block-number $(cast block-number --rpc-url $RPC) \
///     --libraries src/libraries/SnuggleRebalanceLib.sol:SnuggleRebalanceLib:$LIB \
///     --broadcast --private-key $DEPLOYER_PK
contract CutRewardsVia is Script {
    function _contains(bytes memory code, address a) internal pure returns (bool) {
        bytes20 want = bytes20(a);
        for (uint256 i = 0; i + 20 <= code.length; i++) {
            bool ok = true;
            for (uint256 j = 0; j < 20; j++) { if (code[i + j] != want[j]) { ok = false; break; } }
            if (ok) return true;
        }
        return false;
    }

    function run() external {
        address diamond = vm.envAddress("DIAMOND");
        address satellite = vm.envAddress("SATELLITE");
        address lib = vm.envAddress("LIB");
        require(block.chainid == 4663, "not Robinhood Chain (4663)");
        require(block.timestamp + 1 hours > vm.unixTime() / 1000, "simulating at the pinned fork block: pass --fork-block-number $(cast block-number)");

        vm.startBroadcast();
        address position = address(new PositionFacet());
        address rewards = address(new RewardsFacet());
        address keeper = address(new KeeperFacet());
        address funds = address(new FundsFacet());
        address shapeKeeper = address(new ShapeKeeperFacet());
        vm.stopBroadcast();
        require(_contains(position.code, lib) && _contains(rewards.code, lib) && _contains(keeper.code, lib)
            && _contains(funds.code, lib) && _contains(shapeKeeper.code, lib), "a facet is not linked to LIB");

        IDiamondCut.FacetCut[] memory cut = new IDiamondCut.FacetCut[](5);
        cut[0] = IDiamondCut.FacetCut(position, IDiamondCut.FacetCutAction.Replace, V2Deploy.selectors(V2Deploy.positionSigs()));
        cut[1] = IDiamondCut.FacetCut(rewards, IDiamondCut.FacetCutAction.Replace, V2Deploy.selectors(V2Deploy.rewardsSigs()));
        cut[2] = IDiamondCut.FacetCut(keeper, IDiamondCut.FacetCutAction.Replace, V2Deploy.selectors(V2Deploy.keeperSigs()));
        cut[3] = IDiamondCut.FacetCut(funds, IDiamondCut.FacetCutAction.Replace, V2Deploy.selectors(V2Deploy.fundsSigs()));
        cut[4] = IDiamondCut.FacetCut(shapeKeeper, IDiamondCut.FacetCutAction.Replace, V2Deploy.selectors(V2Deploy.shapeKeeperSigs()));
        bytes memory data = abi.encodeWithSelector(IDiamondCut.diamondCut.selector, cut, address(0), "");

        vm.prank(satellite);
        IDiamondCut(diamond).diamondCut(cut, address(0), "");
        uint256 n = PositionFacet(diamond).nextPositionId();
        for (uint256 id = 1; id < n; id++) {
            if (PositionFacet(diamond).positionOwner(id) == address(0)) continue;
            RewardsFacet(diamond).stakingEnabled(id);
            PositionFacet(diamond).getPosition(id);
        }
        console2.log("facets deployed and the cut simulated on the live diamond at block", block.number);
        console2.log("  position    ", position);
        console2.log("  rewards     ", rewards);
        console2.log("  keeper      ", keeper);
        console2.log("  funds       ", funds);
        console2.log("  shapeKeeper ", shapeKeeper);
        console2.log("queue this on the satellite (cast send SATELLITE 'queue(address,bytes)' DIAMOND DATA), then execute after 1 h:");
        console2.logBytes(data);
    }
}
