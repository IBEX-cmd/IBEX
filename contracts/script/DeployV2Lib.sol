// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import { V2Deploy } from "../test/v2/V2Deploy.sol";
import { AdminFacet } from "../src/v2/facets/AdminFacet.sol";
import { OwnershipTwoStepFacet } from "../src/v2/facets/OwnershipTwoStepFacet.sol";
import { IbexGasBankV2 } from "../src/v2/IbexGasBankV2.sol";
import { StakingManager } from "../src/StakingManager.sol";
import { FeeTransferHelper } from "../src/FeeTransferHelper.sol";
import { AerodromePositionAdapter } from "../src/adapters/AerodromePositionAdapter.sol";
import { AerodromeRewardAdapter } from "../src/adapters/AerodromeRewardAdapter.sol";
import { UniswapV3PositionAdapter } from "../src/adapters/UniswapV3PositionAdapter.sol";
import { IbexAdminSatellite } from "../src/IbexAdminSatellite.sol";
import { IPositionAdapter } from "../src/interfaces/IPositionAdapter.sol";
import { IRewardAdapter } from "../src/interfaces/IRewardAdapter.sol";

/// The V1 vault, as much of it as the port reads.
interface IV1VaultView {
    function poolIdsCount() external view returns (uint256);
    function poolIds(uint256 i) external view returns (bytes32);
    function stakingManager() external view returns (address);
    function approvedPools(bytes32 poolId) external view returns (
        address pool, address token0, address token1, uint24 fee, int24 tickSpacing, bool active,
        address positionAdapter, address rewardAdapter);
}

interface ISMHelperView {
    function feeTransferHelper() external view returns (address);
}

/// @notice The whole V2 world in one deterministic sequence, shared by the mainnet
///         script and the fork rehearsal so what the test proves is what the script
///         does. `deployer` must be the account the calls come from: it owns and
///         administers the diamond until the last step, then the satellite does.
///
///         Order matters and mirrors the V1 history: every listing and wiring call is
///         made while the deployer is still the diamond's admin satellite (instant),
///         and only then does the timelocked satellite take over — nothing waits an
///         hour, and nothing privileged is reachable by the deployer afterwards.
library DeployV2Lib {
    struct Venues {
        address upNfpm; address upFactory; address upVoter; address upToken;
        address uniNfpm; address uniFactory;
        address refPool; int24 refSpacing;      // the FeeTransferHelper's reference pool (V1: WETH/USDG ts10)
    }

    struct World {
        address diamond; address cutFacet; address loupe; address ownership; address admin; address init;
        address position; address rewards; address keeperFacet; address funds; address strategy; address shapeKeeper;
        address stakingManager; address posAdapter; address rewAdapter; address uniAdapter; address feeHelper;
        address gasBank; address satellite;
        uint256 ported; uint256 skipped; uint256 rewardDropped;
    }

    event PoolPorted(bytes32 indexed poolId, address pool, address positionAdapter, address rewardAdapter);
    event PoolSkipped(bytes32 indexed poolId, address pool, string why);
    /// V1 named a reward adapter but V2's refuses the pool today (gauge gone): listed fee-lane.
    event RewardAdapterDropped(bytes32 indexed poolId, address pool, bytes reason);

    function build(address deployer, address v1, address treasury, address keeper, Venues memory v)
        internal returns (World memory w)
    {
        // 1. the diamond: cut facet, loupe, two-step ownership, admin, initialised with the
        //    deployer as admin satellite so the wiring below is instant
        V2Deploy.Out memory o = V2Deploy.createDiamond(deployer);
        address[] memory pms = new address[](2);
        pms[0] = v.upNfpm; pms[1] = v.uniNfpm;
        V2Deploy.cutAndInit(o, treasury, keeper, deployer, address(0), pms);
        w.diamond = address(o.diamond); w.cutFacet = o.cutFacet; w.loupe = o.loupe;
        w.ownership = o.ownership; w.admin = o.admin; w.init = o.init;
        w.position = V2Deploy.addPositionFacet(o.diamond);
        (w.rewards, w.keeperFacet, w.funds) = V2Deploy.addLifecycleFacets(o.diamond);
        (w.strategy, w.shapeKeeper) = V2Deploy.addStrategyFacet(o.diamond);

        // 2. V2's own graph — every contract binds to ONE vault, so none of V1's can be shared
        StakingManager sm = new StakingManager(w.diamond);
        w.stakingManager = address(sm);
        w.posAdapter = address(new AerodromePositionAdapter(v.upNfpm, v.upFactory, w.diamond));
        w.rewAdapter = address(new AerodromeRewardAdapter(v.upVoter, v.upNfpm, v.upFactory, v.upToken, w.diamond, address(sm), treasury));
        w.uniAdapter = address(new UniswapV3PositionAdapter(v.uniNfpm, v.uniFactory, w.diamond));
        w.feeHelper = address(new FeeTransferHelper(w.diamond, address(sm), v.refPool, v.upNfpm, v.refSpacing));
        AdminFacet(w.diamond).setStakingManager(address(sm));
        sm.setFeeTransferHelper(w.feeHelper);              // gated on vault.owner() == deployer, still true here
        IbexGasBankV2 bank = new IbexGasBankV2(w.diamond, keeper);
        w.gasBank = address(bank);
        AdminFacet(w.diamond).setKeeper(address(bank), true);   // the metered path; the bot itself is authorised by init

        // 3. port V1's live listings under the SAME ids, onto V2's adapters
        _portPools(w, v1, v);

        // 4. hand over: a fresh satellite bound to the diamond becomes admin, then owner
        IbexAdminSatellite sat = new IbexAdminSatellite(w.diamond);
        w.satellite = address(sat);
        AdminFacet(w.diamond).setAdminSatellite(address(sat));
        OwnershipTwoStepFacet(w.diamond).transferOwnership(address(sat));
        sat.acceptVaultOwnership();
        // the bank's setBot is a keeper grant: under the satellite it gets the same hour of
        // notice as the diamond's (gate review). Two-step: the ops EOA queues acceptOwner()
        // on the satellite after the deploy; until then the EOA still owns the bank.
        bank.transferOwner(address(sat));
    }

    function _portPools(World memory w, address v1, Venues memory v) private {
        IV1VaultView old = IV1VaultView(v1);
        address v1Helper = ISMHelperView(old.stakingManager()).feeTransferHelper();
        uint256 n = old.poolIdsCount();
        for (uint256 i = 0; i < n; i++) {
            bytes32 id = old.poolIds(i);
            (address pool, address t0, address t1, uint24 fee, int24 sp, bool active, address pa, address ra) = old.approvedPools(id);
            if (!active) { w.skipped++; emit PoolSkipped(id, pool, "inactive on V1"); continue; }
            // V1 pushes the id again on a relist after removePool, so a live id can
            // appear twice in poolIds; the second copy would revert PoolAlreadyAdded
            (,,,,, bool already,,) = AdminFacet(w.diamond).approvedPools(id);
            if (already) { w.skipped++; emit PoolSkipped(id, pool, "duplicate id (V1 relist)"); continue; }
            address pa2; address mgr;
            if (pa == v1Helper) {
                // V1's phantom entries exist only to grant the fee helper its allowances; V2's
                // addPoolDirect grants them with every real listing (gate review), so they are
                // not ported — and their token pairs were never validated (one is reversed)
                w.skipped++; emit PoolSkipped(id, pool, "phantom fee-helper entry (V2 grants the helper per listing)"); continue;
            } else {
                mgr = IPositionAdapter(pa).positionManager();
                if (mgr == v.upNfpm) pa2 = w.posAdapter;
                else if (mgr == v.uniNfpm) pa2 = w.uniAdapter;
                else { w.skipped++; emit PoolSkipped(id, pool, "unknown position manager"); continue; }
            }
            address ra2 = address(0);
            if (ra != address(0) && pa2 == w.posAdapter) {
                // V1 named a reward adapter: V2's own, if the gauge is still alive today.
                // A drop is counted and logged so a wrong voter/adapter constant cannot
                // silently turn every gauged pool into a fee-lane listing.
                try IRewardAdapter(w.rewAdapter).validatePool(pool) { ra2 = w.rewAdapter; }
                catch (bytes memory reason) { w.rewardDropped++; emit RewardAdapterDropped(id, pool, reason); }
            }
            AdminFacet(w.diamond).addPoolDirect(id, pool, t0, t1, fee, sp, pa2, ra2, mgr);
            w.ported++;
            emit PoolPorted(id, pool, pa2, ra2);
        }
    }
}
