// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Script.sol";
import { DeployV2Lib } from "./DeployV2Lib.sol";
import { OwnershipTwoStepFacet } from "../src/v2/facets/OwnershipTwoStepFacet.sol";
import { AdminFacet } from "../src/v2/facets/AdminFacet.sol";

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

    function venues() internal pure returns (DeployV2Lib.Venues memory v) {
        v = DeployV2Lib.Venues({
            upNfpm: UP_NFPM, upFactory: UP_CL_FACTORY, upVoter: UP_VOTER, upToken: UP_TOKEN,
            uniNfpm: UNI_NFPM, uniFactory: UNI_FACTORY, refPool: REF_POOL, refSpacing: int24(10)
        });
    }

    function run() external {
        address owner = vm.envAddress("OWNER");
        address treasury = vm.envAddress("TREASURY");
        address keeper = vm.envAddress("KEEPER");

        vm.startBroadcast();
        DeployV2Lib.World memory w = DeployV2Lib.build(owner, V1_VAULT, treasury, keeper, venues());
        vm.stopBroadcast();

        require(OwnershipTwoStepFacet(w.diamond).owner() == w.satellite, "owner != satellite");
        require(AdminFacet(w.diamond).adminSatellite() == w.satellite, "admin != satellite");

        console2.log("diamond           ", w.diamond);
        console2.log("  cut facet       ", w.cutFacet);
        console2.log("  loupe           ", w.loupe);
        console2.log("  ownership       ", w.ownership);
        console2.log("  admin           ", w.admin);
        console2.log("  position        ", w.position);
        console2.log("  rewards         ", w.rewards);
        console2.log("  keeper          ", w.keeperFacet);
        console2.log("  funds           ", w.funds);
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
    }
}
