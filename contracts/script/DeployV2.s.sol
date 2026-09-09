// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Script.sol";
import { DeployV2Lib } from "./DeployV2Lib.sol";
import { OwnershipTwoStepFacet } from "../src/v2/facets/OwnershipTwoStepFacet.sol";
import { AdminFacet } from "../src/v2/facets/AdminFacet.sol";
import { IbexGasBankV2 } from "../src/v2/IbexGasBankV2.sol";

/// @notice IBEX V2 on Robinhood Chain: the diamond, its facets, V2's own StakingManager /
///         adapters / FeeTransferHelper / GasBank, V1's live listings ported under the
///         same ids, and the handover to a fresh timelocked satellite — one broadcast.
///
///         Rehearsed by test/v2/Deploy.t.sol on the pinned fork, which runs the same
///         library. Run:
///
///           OWNER=<ops EOA> TREASURY=<treasury> KEEPER=<keeper EOA> \
///           forge script script/DeployV2.s.sol --rpc-url $RPC --broadcast \
///             --private-key $DEPLOYER_PK \
///             --libraries src/libraries/SnuggleRebalanceLib.sol:SnuggleRebalanceLib:<lib v3>
///
///         OWNER must be the broadcasting key's address: every wiring call is gated on
///         it and the simulation reverts otherwise, before anything is sent.
contract DeployV2 is Script {
    address constant V1_VAULT = 0xa5D95aF71BBA66b1f3B31DB657b5fA76F9c5f8Ed;
    address constant UP_NFPM = 0x07F44c47743A2f36414A82b9F558ECFCf0EEdCEf;
    address constant UP_CL_FACTORY = 0x1ac9dB4a2608ba45D6127B1737949b51Bb54B7F3;
    address constant UP_VOTER = 0x7F749fDD351C1Ceed82d76d7699CB631Eb8332a7;
    address constant UP_TOKEN = 0x57C0E45cB534413D1C20A4240955d6bB250BB4F1;
    address constant UNI_NFPM = 0x73991a25C818Bf1f1128dEAaB1492D45638DE0D3;
    address constant UNI_FACTORY = 0x1f7d7550B1b028f7571E69A784071F0205FD2EfA;
    address constant REF_POOL = 0x16679e2ac1A798865eCf1c1639e67693ddB1C220;   // up:WETH/USDG ts10
    /// The V1 keeper's hot key. The V2 loop is a second process with its own key
    /// (a single-nonce wallet cannot be shared), so this address must not be
    /// handed to V2: it would revert NotBot on every action and the repair is a
    /// queued setKeeper plus bank.setBot (review 2026-09-08).
    address constant V1_KEEPER = 0x99b984C51aA3dA43D909FAe251538298Ec4cBa1b;
    /// SnuggleRebalanceLib as linked into the facets (`--libraries ...:LIB`). V2 needs the
    /// build with `executeRemint` — deploy it first (`forge create`), pass it as LIB in
    /// both the env and the --libraries flag. V1's impl stays on its own v3 (0x4928…).

    function venues() internal pure returns (DeployV2Lib.Venues memory v) {
        v = DeployV2Lib.Venues({
            upNfpm: UP_NFPM, upFactory: UP_CL_FACTORY, upVoter: UP_VOTER, upToken: UP_TOKEN,
            uniNfpm: UNI_NFPM, uniFactory: UNI_FACTORY, refPool: REF_POOL, refSpacing: int24(10)
        });
    }

    /// keccak of `code` with every occurrence of `a` zeroed: a library's runtime code
    /// carries its own address (the delegatecall guard) where the artifact has zeros.
    /// True when the 20 bytes of `a` occur in `code` (a linked library address).
    function _contains(bytes memory code, address a) internal pure returns (bool) {
        bytes20 want = bytes20(a);
        for (uint256 i = 0; i + 20 <= code.length; i++) {
            bytes20 got;
            assembly { got := mload(add(add(code, 32), i)) }
            if (got == want) return true;
        }
        return false;
    }

    function _maskedHash(bytes memory code, address a) internal pure returns (bytes32) {
        bytes20 want = bytes20(a);
        for (uint256 i = 0; i + 20 <= code.length; i++) {
            bytes20 got;
            assembly { got := mload(add(add(code, 32), i)) }
            if (got == want) {
                for (uint256 j = 0; j < 20; j++) code[i + j] = 0;
                i += 19;
            }
        }
        return keccak256(code);
    }

    function run() external {
        address owner = vm.envAddress("OWNER");
        address treasury = vm.envAddress("TREASURY");
        address keeper = vm.envAddress("KEEPER");
        require(keeper != V1_KEEPER, "KEEPER is V1's key: generate the V2 keeper's own key first");
        require(keeper != address(0) && treasury != address(0), "zero address");
        // the facets are linked against LIB by address: prove it is the library this
        // build compiled, not a stale or mistyped one, before anything is sent.
        // LIB_CHECK=0 only for a rehearsal run before the library is deployed.
        // foundry.toml pins a fork block for the test suites; a script inheriting it would
        // read V1's listings at that stale block and port them (gate review 2026-09-09).
        // Pass --fork-block-number $(cast block-number --rpc-url $RPC) — the check below is
        // the one that cannot be forgotten.
        require(block.chainid == 4663, "not Robinhood Chain (4663)");
        require(block.timestamp + 1 hours > vm.unixTime() / 1000, "simulating at the pinned fork block: pass --fork-block-number $(cast block-number)");
        console2.log("simulating at block", block.number);
        address lib = vm.envAddress("LIB");
        if (vm.envOr("LIB_CHECK", true)) {
            bytes memory onchain = lib.code;
            require(onchain.length > 0, "LIB has no code");
            require(_maskedHash(onchain, lib) == keccak256(vm.getDeployedCode("SnuggleRebalanceLib.sol:SnuggleRebalanceLib")),
                    "LIB bytecode != compiled SnuggleRebalanceLib");
        }

        vm.startBroadcast();
        {
            (, address broadcaster,) = vm.readCallers();
            require(broadcaster == owner, "OWNER != the broadcasting key's address");
        }
        DeployV2Lib.World memory w = DeployV2Lib.build(owner, V1_VAULT, treasury, keeper, venues());
        vm.stopBroadcast();

        // the facets link to whatever --libraries named, LIB is what the env named: the two
        // must be the same address, or remint() reverts on mainnet for good (gate review)
        require(_contains(w.keeperFacet.code, lib), "KeeperFacet is not linked to LIB: --libraries names another address");
        require(_contains(w.shapeKeeper.code, lib), "ShapeKeeperFacet is not linked to LIB");
        require(OwnershipTwoStepFacet(w.diamond).owner() == w.satellite, "owner != satellite");
        require(IbexGasBankV2(w.gasBank).pendingOwner() == w.satellite, "bank ownership not offered to the satellite");
        require(AdminFacet(w.diamond).adminSatellite() == w.satellite, "admin != satellite");
        require(IbexGasBankV2(w.gasBank).bot() == keeper, "bank bot != keeper");
        require(AdminFacet(w.diamond).authorizedKeepers(keeper) && AdminFacet(w.diamond).authorizedKeepers(w.gasBank), "keeper auth");

        console2.log("diamond           ", w.diamond);
        console2.log("  cut facet       ", w.cutFacet);
        console2.log("  loupe           ", w.loupe);
        console2.log("  ownership       ", w.ownership);
        console2.log("  admin           ", w.admin);
        console2.log("  position        ", w.position);
        console2.log("  rewards         ", w.rewards);
        console2.log("  keeper          ", w.keeperFacet);
        console2.log("  funds           ", w.funds);
        console2.log("  strategy        ", w.strategy);
        console2.log("  shapeKeeper     ", w.shapeKeeper);
        console2.log("  init            ", w.init);
        console2.log("staking manager   ", w.stakingManager);
        console2.log("position adapter  ", w.posAdapter);
        console2.log("reward adapter    ", w.rewAdapter);
        console2.log("uni adapter       ", w.uniAdapter);
        console2.log("fee helper        ", w.feeHelper);
        console2.log("gas bank v2       ", w.gasBank);
        console2.log("satellite (v7)    ", w.satellite);
        console2.log("pools ported      ", w.ported);
        console2.log("pools skipped     ", w.skipped);
        console2.log("reward adp dropped", w.rewardDropped);
    }
}
