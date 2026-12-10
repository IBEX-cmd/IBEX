// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Script.sol";
import { CuratedPriceReference } from "../src/v4/CuratedPriceReference.sol";
import { ISatelliteV4, IVaultV4 } from "./CheckV4Launch.s.sol";

interface IListingViews { function isCommunityPool(bytes32 poolId) external view returns (bool); }

/// Read-only check of a batch of price references for Uniswap V4 (docs/design_v4.md, 11.6): one
/// queued `setReference(token, poolId)` per token on the CuratedPriceReference. It never broadcasts.
/// On the live state, in simulation, it puts every reference of the batch that is not set yet
/// through the satellite as its owner, IN THE ORDER GIVEN (a token priced through another token of
/// the batch must come after it), and requires for each:
///   - the pool is an active, curated pool of the vault that holds the token (the reference's own
///     rules; a failure names the token);
///   - afterwards the reference names that pool, the token is priced, and its five-minute average
///     against the quote can be read;
///   - no reference outside the batch moved (the tokens named in KEEP are read before and after).
/// The DEPTH of each pool is not something the chain knows: scripts/v4_reference_depth.py reads it.
///
///   DIAMOND=… SATELLITE=… PRICE_REFERENCE=… TOKENS=0x…,0x… POOL_IDS=0x…,0x… KEEP=0x…,0x… \
///   forge script script/CheckV4References.s.sol:CheckV4References --rpc-url $RPC --fork-block-number $(cast block-number --rpc-url $RPC)
contract CheckV4References is Script {
    function run() external {
        require(!vm.isContext(VmSafe.ForgeContext.ScriptBroadcast), "this script never broadcasts");
        require(block.chainid == 4663, "not Robinhood Chain (4663)");
        require(block.timestamp + 1 hours > vm.unixTime() / 1000, "simulating at the pinned fork block: pass --fork-block-number $(cast block-number)");
        address diamond = vm.envAddress("DIAMOND");
        ISatelliteV4 sat = ISatelliteV4(vm.envAddress("SATELLITE"));
        CuratedPriceReference ref = CuratedPriceReference(vm.envAddress("PRICE_REFERENCE"));
        address[] memory tokens = vm.envAddress("TOKENS", ",");
        bytes32[] memory ids = vm.envBytes32("POOL_IDS", ",");
        address[] memory keep = vm.envAddress("KEEP", ",");
        require(tokens.length == ids.length && tokens.length > 0, "TOKENS and POOL_IDS differ in length, or are empty");
        require(ref.vault() == diamond, "PRICE_REFERENCE is not this vault's");
        require(IVaultV4(diamond).adminSatellite() == address(sat), "SATELLITE is not the vault's satellite");

        bytes32[] memory kept = new bytes32[](keep.length);
        for (uint256 i; i < keep.length; ++i) {
            (kept[i], , , ) = ref.references(keep[i]);
            for (uint256 j; j < tokens.length; ++j) require(keep[i] != tokens[j], "a token is in both KEEP and the batch");
        }
        for (uint256 i; i < tokens.length; ++i) {
            require(ids[i] != bytes32(0), "a zero pool id would CLEAR a reference: not what this batch is for");
            for (uint256 j; j < i; ++j) require(tokens[i] != tokens[j], "a token is in the batch twice");
        }

        uint256 already;
        uint32[] memory ago = new uint32[](2);
        ago[0] = 300;
        for (uint256 i; i < tokens.length; ++i) {
            (bytes32 has, , , ) = ref.references(tokens[i]);
            if (has == ids[i]) { ++already; }
            else {
                require(has == bytes32(0), string.concat("a token of the batch already has ANOTHER reference: ", vm.toString(tokens[i])));
                bytes memory data = abi.encodeCall(CuratedPriceReference.setReference, (tokens[i], ids[i]));
                bytes32 id = keccak256(abi.encode(address(ref), data));
                uint256 eta = sat.eta(id);
                if (eta == 0) { vm.prank(sat.owner()); sat.queue(address(ref), data); eta = sat.eta(id); }
                if (block.timestamp < eta) vm.warp(eta);
                vm.prank(sat.owner());
                try sat.execute(address(ref), data) {} catch (bytes memory why) {
                    revert(string.concat("the reference would be REFUSED for ", vm.toString(tokens[i]), ": ", vm.toString(why)));
                }
            }
            (bytes32 now_, address pool, address hub, ) = ref.references(tokens[i]);
            (address vp, , , , , bool active, , ) = IVaultV4(diamond).approvedPools(ids[i]);
            require(now_ == ids[i] && pool == vp && active && !IListingViews(diamond).isCommunityPool(ids[i]),
                    string.concat("the reference does not name the vault's curated pool for ", vm.toString(tokens[i])));
            require(ref.priced(tokens[i]), string.concat("not priced after its reference: ", vm.toString(tokens[i])));
            ref.observePair(tokens[i], ref.quote(), ago);      // reverts if any pool on the way cannot answer
            console2.log(string.concat(vm.toString(tokens[i]), "  through ", vm.toString(hub), "  fees to the quote, ticks:"),
                         ref.pairFeeTicks(tokens[i], ref.quote()));
        }
        for (uint256 i; i < keep.length; ++i) {
            (bytes32 still, , , ) = ref.references(keep[i]);
            require(still == kept[i] && ref.priced(keep[i]), "a reference outside the batch moved or stopped pricing");
        }
        console2.log("checked at block", block.number);
        console2.log("references in the batch:", tokens.length);
        console2.log("  already set:", already);
        console2.log("  would be set, each accepted in simulation:", tokens.length - already);
    }
}
