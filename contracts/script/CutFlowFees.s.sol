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
import { FlowFeeInit } from "../src/v2/FlowFeeInit.sol";
import { Position } from "../src/v2/AppStorage.sol";
import { IDiamondCut } from "../src/v2/diamond/interfaces/IDiamondCut.sol";
import { IDiamondLoupe } from "../src/v2/diamond/interfaces/IDiamondLoupe.sol";
import { V2Deploy } from "../test/v2/V2Deploy.sol";

interface IERC20Bal { function balanceOf(address) external view returns (uint256); }

/// The entry and exit fees (diamondCut #6): 1% of what a deposit or add-funds puts into a pool,
/// 1% of the principal an exit pays out, replacing the 4% performance fee. Seven facets are
/// Replaced — admin, position, funds, strategy, keeper, shapeKeeper, rewards (rewards only
/// relinked: one library build live) — two admin views are Added, and FlowFeeInit sets the two
/// rates and zeroes the performance fee in the cut's own transaction.
///
/// Every facet's Replace list is its LIVE selector set, read from the loupe, and is checked
/// against the source's list (V2Deploy): a selector the diamond routes that the list lacks, or
/// the reverse, stops the script. After the simulated cut each old facet must serve nothing.
///
/// Step 0 (once, before this script): deploy the new library build and note its address:
///   forge create src/libraries/SnuggleRebalanceLib.sol:SnuggleRebalanceLib --rpc-url $RPC --private-key $DEPLOYER_PK
///
///   DIAMOND=0xb5f5… SATELLITE=0x3ef6… LIB=<step 0> ENTRY_BPS=100 EXIT_BPS=100 \
///   forge script script/CutFlowFees.s.sol:CutFlowFees --rpc-url $RPC --fork-block-number $(cast block-number --rpc-url $RPC) \
///     --libraries src/libraries/SnuggleRebalanceLib.sol:SnuggleRebalanceLib:$LIB \
///     --broadcast --private-key $DEPLOYER_PK
///
/// Without LIB the script is a DRY RUN (the library is linked in simulation only) and refuses
/// to broadcast. The broadcast deploys the seven facets and the init; it sends NO call to the
/// diamond or the satellite. It prints the `diamondCut` calldata for
/// `satellite.queue(diamond, data)`; the owner queues it, and executes it an hour later.
contract CutFlowFees is Script {
    function _contains(bytes memory code, address a) internal pure returns (bool) {
        bytes20 want = bytes20(a);
        for (uint256 i = 0; i + 20 <= code.length; i++) {
            bool ok = true;
            for (uint256 j = 0; j < 20; j++) { if (code[i + j] != want[j]) { ok = false; break; } }
            if (ok) return true;
        }
        return false;
    }

    function _maskedHash(bytes memory code, address a) internal pure returns (bytes32) {
        bytes20 want = bytes20(a);
        for (uint256 i = 0; i + 20 <= code.length; i++) {
            bytes20 got;
            assembly ("memory-safe") { got := mload(add(add(code, 32), i)) }
            if (got == want) {
                for (uint256 j = 0; j < 20; j++) code[i + j] = 0;
                i += 19;
            }
        }
        return keccak256(code);
    }

    /// The facet now serving `probe`, its live selectors, and proof they are exactly `sigs`.
    function _live(address diamond, string memory probe, string[] memory sigs, string memory name)
        internal view returns (address old, bytes4[] memory sels)
    {
        old = IDiamondLoupe(diamond).facetAddress(V2Deploy.sel(probe));
        require(old != address(0), string.concat(name, ": probe selector not on the diamond"));
        sels = IDiamondLoupe(diamond).facetFunctionSelectors(old);
        require(sels.length == sigs.length, string.concat(name, ": live selector count != the source's list"));
        for (uint256 i = 0; i < sigs.length; i++) {
            bytes4 want = V2Deploy.sel(sigs[i]);
            bool found;
            for (uint256 j = 0; j < sels.length; j++) if (sels[j] == want) { found = true; break; }
            require(found, string.concat(name, ": the diamond does not route ", sigs[i]));
        }
    }

    struct Old { address admin; address position; address funds; address strategy; address keeper; address shapeKeeper; address rewards; }
    struct New { address admin; address position; address funds; address strategy; address keeper; address shapeKeeper; address rewards; address init; }

    /// What is live, and that it is what the source lists.
    function _liveSets(address diamond) internal view returns (Old memory o, bytes4[][7] memory live, bytes4[] memory added) {
        string[] memory adminSigs = new string[](35);
        {
            string[] memory a = V2Deploy.adminSigs();   // 34 live ones + the two views this cut adds
            for (uint256 i = 0; i < 34; i++) adminSigs[i] = a[i];
            adminSigs[34] = "referrer(address)";
        }
        (o.admin, live[0]) = _live(diamond, "setPerformanceFee(uint256)", adminSigs, "admin");
        (o.position, live[1]) = _live(diamond, "withdraw(uint256,bool)", V2Deploy.positionSigs(), "position");
        (o.funds, live[2]) = _live(diamond, "increaseLiquidity(uint256,uint256,uint256,uint256)", V2Deploy.fundsSigs(), "funds");
        (o.strategy, live[3]) = _live(diamond, "setStop(uint256,int24,uint16)", V2Deploy.strategySigs(), "strategy");
        (o.keeper, live[4]) = _live(diamond, "executeKeeperAction(uint256,uint8)", V2Deploy.keeperSigs(), "keeper");
        (o.shapeKeeper, live[5]) = _live(diamond, "stopPosition(uint256)", V2Deploy.shapeKeeperSigs(), "shapeKeeper");
        (o.rewards, live[6]) = _live(diamond, "harvest(uint256)", V2Deploy.rewardsSigs(), "rewards");
        added = new bytes4[](2);
        added[0] = V2Deploy.sel("entryFeeBps()"); added[1] = V2Deploy.sel("exitFeeBps()");
        require(IDiamondLoupe(diamond).facetAddress(added[0]) == address(0) && IDiamondLoupe(diamond).facetAddress(added[1]) == address(0),
                "the fee views are already on the diamond: this cut has run");
    }

    function run() external virtual {
        address diamond = vm.envAddress("DIAMOND");
        address satellite = vm.envAddress("SATELLITE");
        address lib = vm.envOr("LIB", address(0));
        uint16 entryBps = uint16(vm.envUint("ENTRY_BPS"));
        uint16 exitBps = uint16(vm.envUint("EXIT_BPS"));
        require(block.chainid == 4663, "not Robinhood Chain (4663)");
        require(block.timestamp + 1 hours > vm.unixTime() / 1000, "simulating at the pinned fork block: pass --fork-block-number $(cast block-number)");
        require(AdminFacet(diamond).adminSatellite() == satellite, "SATELLITE is not the diamond's satellite");
        if (lib == address(0)) {
            require(!vm.isContext(VmSafe.ForgeContext.ScriptBroadcast), "no LIB: dry run only, never broadcast");
            console2.log("DRY RUN: no LIB given, the library is linked in simulation only");
        } else {
            bytes memory onchain = lib.code;
            require(onchain.length > 0, "LIB has no code");
            require(_maskedHash(onchain, lib) == keccak256(vm.getDeployedCode("SnuggleRebalanceLib.sol:SnuggleRebalanceLib")),
                    "LIB bytecode != compiled SnuggleRebalanceLib");
        }

        (Old memory o, bytes4[][7] memory live, bytes4[] memory added) = _liveSets(diamond);

        // ---- deploy (the only broadcast) ----
        New memory n;
        vm.startBroadcast();
        n.admin = address(new AdminFacet());
        n.position = address(new PositionFacet());
        n.funds = address(new FundsFacet());
        n.strategy = address(new StrategyFacet());
        n.keeper = address(new KeeperFacet());
        n.shapeKeeper = address(new ShapeKeeperFacet());
        n.rewards = address(new RewardsFacet());
        n.init = address(new FlowFeeInit());
        vm.stopBroadcast();
        if (lib != address(0)) {
            require(_contains(n.position.code, lib) && _contains(n.funds.code, lib) && _contains(n.keeper.code, lib)
                 && _contains(n.shapeKeeper.code, lib) && _contains(n.rewards.code, lib),
                    "a facet is not linked to LIB: --libraries names another address");
        }

        IDiamondCut.FacetCut[] memory cut = new IDiamondCut.FacetCut[](8);
        cut[0] = IDiamondCut.FacetCut(n.admin, IDiamondCut.FacetCutAction.Replace, live[0]);
        cut[1] = IDiamondCut.FacetCut(n.position, IDiamondCut.FacetCutAction.Replace, live[1]);
        cut[2] = IDiamondCut.FacetCut(n.funds, IDiamondCut.FacetCutAction.Replace, live[2]);
        cut[3] = IDiamondCut.FacetCut(n.strategy, IDiamondCut.FacetCutAction.Replace, live[3]);
        cut[4] = IDiamondCut.FacetCut(n.keeper, IDiamondCut.FacetCutAction.Replace, live[4]);
        cut[5] = IDiamondCut.FacetCut(n.shapeKeeper, IDiamondCut.FacetCutAction.Replace, live[5]);
        cut[6] = IDiamondCut.FacetCut(n.rewards, IDiamondCut.FacetCutAction.Replace, live[6]);
        cut[7] = IDiamondCut.FacetCut(n.admin, IDiamondCut.FacetCutAction.Add, added);
        bytes memory initData = abi.encodeCall(FlowFeeInit.init, (entryBps, exitBps));
        bytes memory data = abi.encodeWithSelector(IDiamondCut.diamondCut.selector, cut, n.init, initData);

        // ---- simulation only (never broadcast): the cut as the satellite, then the checks ----
        _simulate(diamond, satellite, o, cut, n.init, initData, entryBps, exitBps);

        console2.log("facets deployed and the cut simulated on the live diamond at block", block.number);
        console2.log("  admin       ", n.admin);
        console2.log("  position    ", n.position);
        console2.log("  funds       ", n.funds);
        console2.log("  strategy    ", n.strategy);
        console2.log("  keeper      ", n.keeper);
        console2.log("  shapeKeeper ", n.shapeKeeper);
        console2.log("  rewards     ", n.rewards);
        console2.log("  FlowFeeInit ", n.init);
        console2.log("these addresses are the SIMULATION's: before queueing, run CheckFlowFeesCut with DATA set to the bytes below");
        console2.log("(it proves each address holds its facet's code on chain). Only then: satellite.queue(DIAMOND, DATA), execute after 1 h:");
        console2.logBytes(data);
    }

    function _simulate(address diamond, address satellite, Old memory o, IDiamondCut.FacetCut[] memory cut,
        address init, bytes memory initData, uint16 entryBps, uint16 exitBps) internal
    {
        AdminFacet admin = AdminFacet(diamond);
        address treasury = admin.treasury();
        uint256 pools = admin.poolIdsCount();
        uint256 total = admin.totalPositions();
        address zap = StrategyFacet(diamond).stopConfig();
        uint256 facetsBefore = IDiamondLoupe(diamond).facetAddresses().length;

        vm.prank(satellite);
        IDiamondCut(diamond).diamondCut(cut, init, initData);

        // the rates, and the fee they replace
        require(admin.entryFeeBps() == entryBps && admin.exitFeeBps() == exitBps, "the rates were not set");
        require(admin.performanceFeeBps() == 0, "the performance fee is not zero");
        // nothing else moved
        require(admin.treasury() == treasury && admin.poolIdsCount() == pools && admin.totalPositions() == total, "config moved");
        require(admin.adminSatellite() == satellite && !admin.paused(), "satellite or pause state moved");
        require(StrategyFacet(diamond).stopConfig() == zap, "the zap config did not survive the cut");
        // every old facet serves nothing now, and the facet count is unchanged (7 out, 7 in)
        require(IDiamondLoupe(diamond).facetFunctionSelectors(o.admin).length == 0
             && IDiamondLoupe(diamond).facetFunctionSelectors(o.position).length == 0
             && IDiamondLoupe(diamond).facetFunctionSelectors(o.funds).length == 0
             && IDiamondLoupe(diamond).facetFunctionSelectors(o.strategy).length == 0
             && IDiamondLoupe(diamond).facetFunctionSelectors(o.keeper).length == 0
             && IDiamondLoupe(diamond).facetFunctionSelectors(o.shapeKeeper).length == 0
             && IDiamondLoupe(diamond).facetFunctionSelectors(o.rewards).length == 0, "an old facet still serves a selector");
        require(IDiamondLoupe(diamond).facetAddresses().length == facetsBefore, "facet count changed");

        // every live position still reads; each one's owner can withdraw, and pays the exit fee
        // (or nothing, if exempt) — in simulation only
        uint256 n = PositionFacet(diamond).nextPositionId();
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
            console2.log("position", id, "withdraw simulated; owner received / treasury received:");
            console2.log("   token0", o0, f0);
            console2.log("   token1", o1, f1);
            if (admin.feeExempt(owner) || owner == treasury) continue;
            // the fee is exitBps of the principal; the owner's side also carries any earnings, so
            // the fee can only be at or under that share of the total paid
            require(f0 * 10_000 <= (o0 + f0) * exitBps + 10_000 && f1 * 10_000 <= (o1 + f1) * exitBps + 10_000, "exit fee above the rate");
            require(exitBps == 0 || f0 + f1 > 0, "a non-exempt exit paid no fee");
        }
    }
}

/// The pre-queue check, read-only: nothing is broadcast and no key is needed. The calldata
/// CutFlowFees prints names the addresses its SIMULATION deployed to; if the broadcast was cut
/// short and re-run, those addresses can hold OTHER facets' code, and a cut queued with them
/// would route selectors to the wrong contracts for at least an hour. This decodes DATA and
/// proves, on chain, that every address in it holds exactly the build's code for its role
/// (linked to LIB), that the init is FlowFeeInit with the expected rates, and that DATA applies
/// to the live diamond with every check of the rehearsal. Run it again right before execute.
///
///   DIAMOND=0xb5f5… SATELLITE=0x3ef6… LIB=<the new library> ENTRY_BPS=100 EXIT_BPS=100 DATA=0x1f931c1c… \
///   forge script script/CutFlowFees.s.sol:CheckFlowFeesCut --rpc-url $RPC --fork-block-number $(cast block-number --rpc-url $RPC) \
///     --libraries src/libraries/SnuggleRebalanceLib.sol:SnuggleRebalanceLib:$LIB
contract CheckFlowFeesCut is CutFlowFees {
    function _same(address a, string memory artifact, string memory name) internal view {
        require(a.code.length > 0, string.concat(name, ": no code at the address in DATA"));
        require(keccak256(a.code) == keccak256(vm.getDeployedCode(artifact)), string.concat(name, ": the code on chain is not this build's"));
    }

    function run() external override {
        address diamond = vm.envAddress("DIAMOND");
        address satellite = vm.envAddress("SATELLITE");
        address lib = vm.envAddress("LIB");
        uint16 entryBps = uint16(vm.envUint("ENTRY_BPS"));
        uint16 exitBps = uint16(vm.envUint("EXIT_BPS"));
        bytes memory data = vm.envBytes("DATA");
        require(block.chainid == 4663, "not Robinhood Chain (4663)");
        require(block.timestamp + 1 hours > vm.unixTime() / 1000, "simulating at the pinned fork block: pass --fork-block-number $(cast block-number)");
        require(!vm.isContext(VmSafe.ForgeContext.ScriptBroadcast), "this check never broadcasts");
        require(AdminFacet(diamond).adminSatellite() == satellite, "SATELLITE is not the diamond's satellite");
        {
            bytes memory onchain = lib.code;
            require(onchain.length > 0, "LIB has no code");
            require(_maskedHash(onchain, lib) == keccak256(vm.getDeployedCode("SnuggleRebalanceLib.sol:SnuggleRebalanceLib")),
                    "LIB bytecode != compiled SnuggleRebalanceLib");
        }
        require(data.length > 4 && bytes4(data) == IDiamondCut.diamondCut.selector, "DATA is not a diamondCut call");
        bytes memory args = new bytes(data.length - 4);
        for (uint256 i = 0; i < args.length; i++) args[i] = data[i + 4];
        (IDiamondCut.FacetCut[] memory cut, address init, bytes memory initData) = abi.decode(args, (IDiamondCut.FacetCut[], address, bytes));

        // the shape CutFlowFees builds: seven Replaces in this order, then the Add on the admin facet
        (Old memory o, bytes4[][7] memory live, bytes4[] memory added) = _liveSets(diamond);
        require(cut.length == 8, "DATA does not carry eight facet cuts");
        string[7] memory art = ["AdminFacet.sol:AdminFacet", "PositionFacet.sol:PositionFacet", "FundsFacet.sol:FundsFacet",
            "StrategyFacet.sol:StrategyFacet", "KeeperFacet.sol:KeeperFacet", "ShapeKeeperFacet.sol:ShapeKeeperFacet", "RewardsFacet.sol:RewardsFacet"];
        for (uint256 i = 0; i < 7; i++) {
            require(cut[i].action == IDiamondCut.FacetCutAction.Replace, "a Replace was expected");
            require(keccak256(abi.encode(cut[i].functionSelectors)) == keccak256(abi.encode(live[i])), string.concat(art[i], ": selectors are not the live set"));
            _same(cut[i].facetAddress, art[i], art[i]);
        }
        require(cut[7].action == IDiamondCut.FacetCutAction.Add && cut[7].facetAddress == cut[0].facetAddress
             && keccak256(abi.encode(cut[7].functionSelectors)) == keccak256(abi.encode(added)), "the Add is not the two fee views on the admin facet");
        _same(init, "FlowFeeInit.sol:FlowFeeInit", "FlowFeeInit");
        require(keccak256(initData) == keccak256(abi.encodeCall(FlowFeeInit.init, (entryBps, exitBps))), "the init call is not init(ENTRY_BPS, EXIT_BPS)");

        _simulate(diamond, satellite, o, cut, init, initData, entryBps, exitBps);
        console2.log("DATA checked at block", block.number);
        console2.log("every address holds its facet's code, linked to LIB; the cut applies; safe to queue (or execute) THIS data:");
        console2.logBytes32(keccak256(abi.encode(diamond, data)));
        console2.log("(the line above is the satellite's queue id for it: keccak256(abi.encode(DIAMOND, DATA)))");
    }
}
