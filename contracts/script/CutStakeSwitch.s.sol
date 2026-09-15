// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Script.sol";
import { PositionFacet } from "../src/v2/facets/PositionFacet.sol";
import { RewardsFacet } from "../src/v2/facets/RewardsFacet.sol";
import { KeeperFacet } from "../src/v2/facets/KeeperFacet.sol";
import { StrategyFacet } from "../src/v2/facets/StrategyFacet.sol";
import { ShapeKeeperFacet } from "../src/v2/facets/ShapeKeeperFacet.sol";
import { IDiamondCut } from "../src/v2/diamond/interfaces/IDiamondCut.sol";
import { V2Deploy } from "../test/v2/V2Deploy.sol";

/// The emissions-or-fees switch (2026-09-16): five facets change (PositionBase's `_stakeFor`
/// is inlined into each), two functions are new on PositionFacet / RewardsFacet. This script
/// deploys the five, then — in simulation only — applies the cut as the satellite to prove it
/// lands on the live diamond and that an existing position still reads, and prints the
/// `diamondCut` calldata for `satellite.queue(diamond, data)` (1 h later: `execute`).
///
///   DIAMOND=0xb5f5… SATELLITE=0x3ef6… LIB=0x88672B6EE5477e1a8Aff85443dABbFAaaaF85Ee7 \
///   forge script script/CutStakeSwitch.s.sol --rpc-url $RPC --fork-block-number $(cast block-number --rpc-url $RPC) \
///     --libraries src/libraries/SnuggleRebalanceLib.sol:SnuggleRebalanceLib:$LIB \
///     --broadcast --private-key $DEPLOYER_PK
contract CutStakeSwitch is Script {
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
        address rewards = address(new RewardsFacet());
        address keeper = address(new KeeperFacet());
        address strategy = address(new StrategyFacet());
        address shapeKeeper = address(new ShapeKeeperFacet());
        vm.stopBroadcast();
        require(_contains(keeper.code, lib), "KeeperFacet is not linked to LIB: --libraries names another address");
        require(_contains(shapeKeeper.code, lib), "ShapeKeeperFacet is not linked to LIB");

        // the new selectors are Added; everything else these facets serve is Replaced
        string[] memory newPos = new string[](1);
        newPos[0] = "deposit(bytes32,uint256,uint256,uint24,uint256,bool,bool,uint256,address,bool)";
        string[] memory newRew = new string[](2);
        newRew[0] = "setStaking(uint256,bool)"; newRew[1] = "stakingEnabled(uint256)";

        IDiamondCut.FacetCut[] memory cut = new IDiamondCut.FacetCut[](7);
        cut[0] = IDiamondCut.FacetCut(position, IDiamondCut.FacetCutAction.Replace, V2Deploy.selectors(_without(V2Deploy.positionSigs(), newPos)));
        cut[1] = IDiamondCut.FacetCut(position, IDiamondCut.FacetCutAction.Add, V2Deploy.selectors(newPos));
        cut[2] = IDiamondCut.FacetCut(rewards, IDiamondCut.FacetCutAction.Replace, V2Deploy.selectors(_without(V2Deploy.rewardsSigs(), newRew)));
        cut[3] = IDiamondCut.FacetCut(rewards, IDiamondCut.FacetCutAction.Add, V2Deploy.selectors(newRew));
        cut[4] = IDiamondCut.FacetCut(keeper, IDiamondCut.FacetCutAction.Replace, V2Deploy.selectors(V2Deploy.keeperSigs()));
        cut[5] = IDiamondCut.FacetCut(strategy, IDiamondCut.FacetCutAction.Replace, V2Deploy.selectors(V2Deploy.strategySigs()));
        cut[6] = IDiamondCut.FacetCut(shapeKeeper, IDiamondCut.FacetCutAction.Replace, V2Deploy.selectors(V2Deploy.shapeKeeperSigs()));
        bytes memory data = abi.encodeWithSelector(IDiamondCut.diamondCut.selector, cut, address(0), "");

        // simulation only (never broadcast): the cut as the satellite, then the live reads
        vm.prank(satellite);
        IDiamondCut(diamond).diamondCut(cut, address(0), "");
        uint256 n = PositionFacet(diamond).nextPositionId();
        for (uint256 id = 1; id < n; id++) {
            if (PositionFacet(diamond).positionOwner(id) == address(0)) continue;
            require(RewardsFacet(diamond).stakingEnabled(id), "an existing position must read as staking (flag default)");
            PositionFacet(diamond).getPosition(id);
        }
        console2.log("facets deployed and the cut simulated on the live diamond at block", block.number);
        console2.log("  position    ", position);
        console2.log("  rewards     ", rewards);
        console2.log("  keeper      ", keeper);
        console2.log("  strategy    ", strategy);
        console2.log("  shapeKeeper ", shapeKeeper);
        console2.log("queue this on the satellite (cast send SATELLITE 'queue(address,bytes)' DIAMOND DATA), then execute after 1 h:");
        console2.logBytes(data);
    }
}
