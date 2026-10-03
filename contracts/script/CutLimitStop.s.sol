// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Script.sol";
import { StrategyFacet } from "../src/v2/facets/StrategyFacet.sol";
import { KeeperFacet } from "../src/v2/facets/KeeperFacet.sol";
import { ShapeKeeperFacet } from "../src/v2/facets/ShapeKeeperFacet.sol";
import { PositionFacet } from "../src/v2/facets/PositionFacet.sol";
import { RewardsFacet } from "../src/v2/facets/RewardsFacet.sol";
import { StopInit } from "../src/v2/StopInit.sol";
import { Stop, ZapRoute } from "../src/v2/AppStorage.sol";
import { IDiamondCut } from "../src/v2/diamond/interfaces/IDiamondCut.sol";
import { V2Deploy } from "../test/v2/V2Deploy.sol";

interface IZapOwner { function allowedRouter(address) external view returns (bool); }

/// The limit-order stop (2026-10-03, diamondCut #4): three facets change — StrategyFacet
/// (setStop, getStop, stopConfig, zapRoute, the deposit overload with a stop), KeeperFacet
/// (action 5) and ShapeKeeperFacet (stopLimit) — and the cut's init writes the zap and the
/// two venue routes. Deploys the facets and the init, then — in simulation only — applies
/// the cut as the satellite, checks every live position still reads and the config landed,
/// and prints the `diamondCut` calldata for `satellite.queue(diamond, data)` (1 h later:
/// `execute`).
///
///   DIAMOND=0xb5f5… SATELLITE=0x3ef6… LIB=0x88672B6EE5477e1a8Aff85443dABbFAaaaF85Ee7 \
///   ZAP=0x36A1B2417a9868A601673aCF2495f6AFCFCedb9f \
///   UP_PA=0x42e6f1C48e3581998609E368CC4CF2e62c72558f UP_ROUTER=0xC062b870E813fcA720f1e002c234369Ab3aB9415 \
///   UNI_PA=0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1 UNI_ROUTER=0xCaf681a66D020601342297493863E78C959E5cb2 \
///   forge script script/CutLimitStop.s.sol --rpc-url $RPC --fork-block-number $(cast block-number --rpc-url $RPC) \
///     --libraries src/libraries/SnuggleRebalanceLib.sol:SnuggleRebalanceLib:$LIB \
///     --broadcast --private-key $DEPLOYER_PK
contract CutLimitStop is Script {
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
        address[] memory adps = new address[](2); adps[0] = vm.envAddress("UP_PA"); adps[1] = vm.envAddress("UNI_PA");
        address[] memory routers = new address[](2); routers[0] = vm.envAddress("UP_ROUTER"); routers[1] = vm.envAddress("UNI_ROUTER");
        uint8[] memory kinds = new uint8[](2); kinds[0] = 1; kinds[1] = 2;
        require(block.chainid == 4663, "not Robinhood Chain (4663)");
        require(block.timestamp + 1 hours > vm.unixTime() / 1000, "simulating at the pinned fork block: pass --fork-block-number $(cast block-number)");
        require(IZapOwner(zap).allowedRouter(routers[0]) && IZapOwner(zap).allowedRouter(routers[1]), "a router is not allowed on the zap");

        vm.startBroadcast();
        address strategy = address(new StrategyFacet());
        address keeper = address(new KeeperFacet());
        address shapeKeeper = address(new ShapeKeeperFacet());
        address init = address(new StopInit());
        vm.stopBroadcast();
        require(_contains(keeper.code, lib) && _contains(shapeKeeper.code, lib), "a facet is not linked to LIB: --libraries names another address");

        // the new functions are Added; everything else these facets serve is Replaced
        string[] memory newStr = new string[](5);
        newStr[0] = "depositShape((bytes32,uint8,uint256,uint256,int24,uint8,uint8,uint256,bool,bool,bool,uint64,uint256,address),bool,int24,uint16)";
        newStr[1] = "setStop(uint256,int24,uint16)"; newStr[2] = "getStop(uint256)"; newStr[3] = "stopConfig()"; newStr[4] = "zapRoute(address)";
        string[] memory newShape = new string[](1);
        newShape[0] = "stopLimit(uint256)";

        IDiamondCut.FacetCut[] memory cut = new IDiamondCut.FacetCut[](5);
        cut[0] = IDiamondCut.FacetCut(strategy, IDiamondCut.FacetCutAction.Replace, V2Deploy.selectors(_without(V2Deploy.strategySigs(), newStr)));
        cut[1] = IDiamondCut.FacetCut(strategy, IDiamondCut.FacetCutAction.Add, V2Deploy.selectors(newStr));
        cut[2] = IDiamondCut.FacetCut(keeper, IDiamondCut.FacetCutAction.Replace, V2Deploy.selectors(V2Deploy.keeperSigs()));
        cut[3] = IDiamondCut.FacetCut(shapeKeeper, IDiamondCut.FacetCutAction.Replace, V2Deploy.selectors(_without(V2Deploy.shapeKeeperSigs(), newShape)));
        cut[4] = IDiamondCut.FacetCut(shapeKeeper, IDiamondCut.FacetCutAction.Add, V2Deploy.selectors(newShape));
        bytes memory initData = abi.encodeCall(StopInit.init, (zap, adps, routers, kinds));
        bytes memory data = abi.encodeWithSelector(IDiamondCut.diamondCut.selector, cut, init, initData);

        // simulation only (never broadcast): the cut as the satellite, then the live reads
        vm.prank(satellite);
        IDiamondCut(diamond).diamondCut(cut, init, initData);
        require(StrategyFacet(diamond).stopConfig() == zap, "init: zap not set");
        require(StrategyFacet(diamond).zapRoute(adps[0]).kind == 1 && StrategyFacet(diamond).zapRoute(adps[1]).kind == 2, "init: routes not set");
        uint256 n = PositionFacet(diamond).nextPositionId();
        for (uint256 id = 1; id < n; id++) {
            if (PositionFacet(diamond).positionOwner(id) == address(0)) continue;
            RewardsFacet(diamond).stakingEnabled(id);
            PositionFacet(diamond).getPosition(id);
            Stop memory st = StrategyFacet(diamond).getStop(id);
            require(st.slippageBps == 0, "a stop exists before the cut?");
        }
        console2.log("facets deployed and the cut simulated on the live diamond at block", block.number);
        console2.log("  strategy    ", strategy);
        console2.log("  keeper      ", keeper);
        console2.log("  shapeKeeper ", shapeKeeper);
        console2.log("  init        ", init);
        console2.log("queue this on the satellite (cast send SATELLITE 'queue(address,bytes)' DIAMOND DATA), then execute after 1 h:");
        console2.logBytes(data);
    }
}
