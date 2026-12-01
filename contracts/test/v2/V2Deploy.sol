// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import { Diamond } from "../../src/v2/diamond/Diamond.sol";
import { DiamondCutFacet } from "../../src/v2/diamond/facets/DiamondCutFacet.sol";
import { DiamondLoupeFacet } from "../../src/v2/diamond/facets/DiamondLoupeFacet.sol";
import { OwnershipTwoStepFacet } from "../../src/v2/facets/OwnershipTwoStepFacet.sol";
import { AdminFacet } from "../../src/v2/facets/AdminFacet.sol";
import { PositionFacet } from "../../src/v2/facets/PositionFacet.sol";
import { RewardsFacet } from "../../src/v2/facets/RewardsFacet.sol";
import { KeeperFacet } from "../../src/v2/facets/KeeperFacet.sol";
import { FundsFacet } from "../../src/v2/facets/FundsFacet.sol";
import { StrategyFacet } from "../../src/v2/facets/StrategyFacet.sol";
import { ShapeKeeperFacet } from "../../src/v2/facets/ShapeKeeperFacet.sol";
import { IbexV2Init } from "../../src/v2/IbexV2Init.sol";
import { IDiamondCut } from "../../src/v2/diamond/interfaces/IDiamondCut.sol";

/// @notice Deploys the diamond with the standard facets + AdminFacet and runs the
///         initializer. Selector lists are spelled out by signature so a renamed
///         function fails here, loudly, instead of silently dropping off the diamond.
library V2Deploy {
    function sel(string memory sig) internal pure returns (bytes4) { return bytes4(keccak256(bytes(sig))); }

    function selectors(string[] memory sigs) internal pure returns (bytes4[] memory out) {
        out = new bytes4[](sigs.length);
        for (uint256 i = 0; i < sigs.length; i++) out[i] = sel(sigs[i]);
    }

    function loupeSigs() internal pure returns (string[] memory a) {
        a = new string[](5);
        a[0] = "facets()"; a[1] = "facetFunctionSelectors(address)"; a[2] = "facetAddresses()";
        a[3] = "facetAddress(bytes4)"; a[4] = "supportsInterface(bytes4)";
    }
    function ownershipSigs() internal pure returns (string[] memory a) {
        a = new string[](4);
        a[0] = "transferOwnership(address)"; a[1] = "acceptOwnership()"; a[2] = "owner()"; a[3] = "pendingOwner()";
    }
    function adminSigs() internal pure returns (string[] memory a) {
        a = new string[](36);
        a[0] = "addPoolDirect(bytes32,address,address,address,uint24,int24,address,address,address)";
        a[1] = "removePool(bytes32)"; a[2] = "updatePoolRewardAdapter(bytes32,address)";
        a[3] = "setPerformanceFee(uint256)"; a[4] = "setConfig(uint24,uint24,uint256,uint32,uint256)";
        a[5] = "setMaxTotalPositions(uint256)"; a[6] = "setTreasury(address)"; a[7] = "setStakingManager(address)";
        a[8] = "setKeeper(address,bool)"; a[9] = "setFeeExempt(address,bool)"; a[10] = "clearReferrer(address)";
        a[11] = "pause()"; a[12] = "unpause()"; a[13] = "emergencyRevokeApproval(address,address)";
        a[14] = "emergencyRevokeNFTApproval(address,address)"; a[15] = "rescueERC721(address,uint256,address)";
        a[16] = "setAdminSatellite(address)";
        a[17] = "approvedPools(bytes32)"; a[18] = "poolIds(uint256)"; a[19] = "poolIdsCount()";
        a[20] = "adminSatellite()"; a[21] = "treasury()"; a[22] = "stakingManager()"; a[23] = "performanceFeeBps()";
        a[24] = "referralFeeBps()"; a[25] = "twapInterval()"; a[26] = "slippageBps()"; a[27] = "rangeWidthBounds()";
        a[28] = "maxTotalPositions()"; a[29] = "totalPositions()"; a[30] = "paused()"; a[31] = "authorizedKeepers(address)";
        a[32] = "allowedPositionManagers(address)"; a[33] = "feeExempt(address)";
        a[34] = "entryFeeBps()"; a[35] = "exitFeeBps()";   // the entry and exit fees as charged (2026-11)
    }

    function positionSigs() internal pure returns (string[] memory a) {
        a = new string[](13);
        a[12] = "depositSingleSided(bytes32,address,uint256,uint24,uint256,bool,bool,uint256,address,bool)";   // the choice on one-token deposits (2026-09-16)
        a[8] = "onERC721Received(address,address,uint256,bytes)";
        a[9] = "positions(uint256)";
        a[10] = "positionOwner(uint256)";
        a[11] = "deposit(bytes32,uint256,uint256,uint24,uint256,bool,bool,uint256,address,bool)";   // the emissions choice (2026-09-16)
        a[0] = "deposit(bytes32,uint256,uint256,uint24,uint256,bool,bool,uint256,address)";
        a[1] = "depositSingleSided(bytes32,address,uint256,uint24,uint256,bool,bool,uint256,address)";
        a[2] = "withdraw(uint256,bool)"; a[3] = "getPosition(uint256)"; a[4] = "userPositions(address)";
        a[5] = "userPositionCount(address)"; a[6] = "positionOfNft(address,uint256)"; a[7] = "nextPositionId()";
    }

    /// Adds the position facet to an already-initialised diamond (owner must be the caller).
    function addPositionFacet(Diamond d) internal returns (address facet) {
        facet = address(new PositionFacet());
        IDiamondCut.FacetCut[] memory cut = new IDiamondCut.FacetCut[](1);
        cut[0] = IDiamondCut.FacetCut(facet, IDiamondCut.FacetCutAction.Add, selectors(positionSigs()));
        IDiamondCut(address(d)).diamondCut(cut, address(0), "");
    }

    function rewardsSigs() internal pure returns (string[] memory a) {
        a = new string[](5);
        a[0] = "stakePosition(uint256)"; a[1] = "claimStakingRewards(uint256)"; a[2] = "harvest(uint256)";
        a[3] = "setStaking(uint256,bool)"; a[4] = "stakingEnabled(uint256)";   // the emissions choice (2026-09-16)
    }
    function keeperSigs() internal pure returns (string[] memory a) {
        a = new string[](3);
        a[0] = "executeKeeperAction(uint256,uint8)"; a[1] = "manualSnuggle(uint256)"; a[2] = "remint(uint256)";
    }
    function fundsSigs() internal pure returns (string[] memory a) {
        a = new string[](2);
        a[0] = "increaseLiquidity(uint256,uint256,uint256,uint256)"; a[1] = "updateParameters(uint256,uint256,uint24,bool,bool)";
    }

    /// Public listing (2026-11): the listing facet's selectors.
    function listingSigs() internal pure returns (string[] memory a) {
        a = new string[](11);
        a[10] = "listingFeeFor(address)";
        a[0] = "listPool(address,address,address,uint24)"; a[1] = "refreshRewardAdapter(bytes32)"; a[2] = "poolIdOf(address,address)";
        a[3] = "listingFee()"; a[4] = "listingVenue(address)"; a[5] = "isCommunityPool(bytes32)"; a[6] = "communityPoolIds(uint256)";
        a[7] = "communityPoolIdsCount()"; a[8] = "listingOpen()"; a[9] = "LISTING_SWITCH()";
    }

    /// Adds the three lifecycle facets (rewards, keeper, funds) to an initialised diamond.
    function addLifecycleFacets(Diamond d) internal returns (address rewards, address keeper, address funds) {
        rewards = address(new RewardsFacet()); keeper = address(new KeeperFacet()); funds = address(new FundsFacet());
        IDiamondCut.FacetCut[] memory cut = new IDiamondCut.FacetCut[](3);
        cut[0] = IDiamondCut.FacetCut(rewards, IDiamondCut.FacetCutAction.Add, selectors(rewardsSigs()));
        cut[1] = IDiamondCut.FacetCut(keeper, IDiamondCut.FacetCutAction.Add, selectors(keeperSigs()));
        cut[2] = IDiamondCut.FacetCut(funds, IDiamondCut.FacetCutAction.Add, selectors(fundsSigs()));
        IDiamondCut(address(d)).diamondCut(cut, address(0), "");
    }

    function strategySigs() internal pure returns (string[] memory a) {
        a = new string[](7);
        // ShapeParams: (poolId, strategy, amount0, amount1, widthSpacings, shells, side, delay, autoSnuggle, autoCompound, closeOnFill, expiry, deadline, ref)
        a[0] = "depositShape((bytes32,uint8,uint256,uint256,int24,uint8,uint8,uint256,bool,bool,bool,uint64,uint256,address))";
        a[1] = "depositShape((bytes32,uint8,uint256,uint256,int24,uint8,uint8,uint256,bool,bool,bool,uint64,uint256,address),bool)";   // the emissions choice (2026-09-16)
        // the limit-order stop (2026-10-03)
        a[2] = "depositShape((bytes32,uint8,uint256,uint256,int24,uint8,uint8,uint256,bool,bool,bool,uint64,uint256,address),bool,int24,uint16)";
        a[3] = "setStop(uint256,int24,uint16)"; a[4] = "getStop(uint256)"; a[5] = "stopConfig()"; a[6] = "zapRoute(address)";
    }

    function shapeKeeperSigs() internal pure returns (string[] memory a) {
        a = new string[](4);
        a[0] = "rebalanceGroup(uint256,bool)"; a[1] = "closeLimit(uint256)"; a[2] = "groupUnchanged(uint256)";
        a[3] = "stopPosition(uint256)";   // the stop: limit orders (cut #4, as stopLimit) and spot bands (cut #5)
    }

    /// Adds the strategy facet (shapes: curve, bid-ask, limit) and the shape keeper facet
    /// (the group re-mint and the limit close, self-called by KeeperFacet) to an
    /// initialised diamond.
    function addStrategyFacet(Diamond d) internal returns (address facet, address shapeKeeper) {
        facet = address(new StrategyFacet());
        shapeKeeper = address(new ShapeKeeperFacet());
        IDiamondCut.FacetCut[] memory cut = new IDiamondCut.FacetCut[](2);
        cut[0] = IDiamondCut.FacetCut(facet, IDiamondCut.FacetCutAction.Add, selectors(strategySigs()));
        cut[1] = IDiamondCut.FacetCut(shapeKeeper, IDiamondCut.FacetCutAction.Add, selectors(shapeKeeperSigs()));
        IDiamondCut(address(d)).diamondCut(cut, address(0), "");
    }

    struct Out { Diamond diamond; address cutFacet; address loupe; address ownership; address admin; address init; }

    /// The bare diamond (cut facet only). Split from the init cut so a deployer can
    /// learn the diamond's address before choosing what to initialise it with.
    function createDiamond(address owner) internal returns (Out memory o) {
        o.cutFacet = address(new DiamondCutFacet());
        o.diamond = new Diamond(owner, o.cutFacet);
    }

    function deploy(address owner, address treasury, address keeper, address satellite, address stakingManager,
                    address[] memory positionManagers) internal returns (Out memory o) {
        o = createDiamond(owner);
        cutAndInit(o, treasury, keeper, satellite, stakingManager, positionManagers);
    }

    /// Loupe + two-step ownership + admin facets, then the initializer, in one cut.
    function cutAndInit(Out memory o, address treasury, address keeper, address satellite, address stakingManager,
                        address[] memory positionManagers) internal {
        o.loupe = address(new DiamondLoupeFacet());
        o.ownership = address(new OwnershipTwoStepFacet());
        o.admin = address(new AdminFacet());
        o.init = address(new IbexV2Init());
        IDiamondCut.FacetCut[] memory cut = new IDiamondCut.FacetCut[](3);
        cut[0] = IDiamondCut.FacetCut(o.loupe, IDiamondCut.FacetCutAction.Add, selectors(loupeSigs()));
        cut[1] = IDiamondCut.FacetCut(o.ownership, IDiamondCut.FacetCutAction.Add, selectors(ownershipSigs()));
        cut[2] = IDiamondCut.FacetCut(o.admin, IDiamondCut.FacetCutAction.Add, selectors(adminSigs()));
        // referrer(address) too: one more admin selector, appended here to keep the array literal readable
        uint256 nAdmin = cut[2].functionSelectors.length;
        bytes4[] memory adminSel = new bytes4[](nAdmin + 1);
        for (uint256 i = 0; i < nAdmin; i++) adminSel[i] = cut[2].functionSelectors[i];
        adminSel[nAdmin] = sel("referrer(address)");
        cut[2].functionSelectors = adminSel;
        bytes memory initData = abi.encodeCall(IbexV2Init.init, (treasury, keeper, satellite, stakingManager, positionManagers));
        IDiamondCut(address(o.diamond)).diamondCut(cut, o.init, initData);
    }
}
