// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "./interfaces/IPositionAdapter.sol";
import "./interfaces/IRewardAdapter.sol";

/// Minimal view of the vault the satellite needs.
interface IVaultAdmin {
    function addPoolDirect(
        bytes32 poolId, address pool, address token0, address token1,
        uint24 fee, int24 tickSpacing, address positionAdapter,
        address rewardAdapter, address nftManager) external;
    function removePool(bytes32 poolId) external;
    function setPerformanceFee(uint256 newFeeBps) external;
    function setMaxTotalPositions(uint256 newMax) external;
    function setTreasury(address newTreasury) external;
    function setStakingManager(address newManager) external;
    function setKeeper(address keeper, bool authorized) external;
    function setConfig(uint24 rangeMin, uint24 rangeMax, uint256 newReferralFeeBps,
        uint32 newTwapInterval, uint256 newSlippageBps) external;
    function setFeeExempt(address user, bool exempt) external;
    function updatePoolRewardAdapter(bytes32 poolId, address newRewardAdapter) external;
    function clearReferrer(address user) external;
    function emergencyRevokeApproval(address token, address spender) external;
    function emergencyRevokeNFTApproval(address nftManager, address operator) external;
    function rescueERC721(address nftContract, uint256 tokenId, address to) external;
    function setAdminSatellite(address s) external;
    function transferOwnership(address newOwner) external;
    function acceptOwnership() external;
    function pause() external;
    function unpause() external;
    function stakePosition(uint256 tokenId) external;
    function stakingManager() external view returns (address);
    function approvedPools(bytes32 poolId) external view returns (
        address pool, address token0, address token1, uint24 fee,
        int24 tickSpacing, bool active,
        IPositionAdapter positionAdapter, IRewardAdapter rewardAdapter);
}

/// Minimal view of the StakingManager: the fee helper the vault's approvals name.
interface IStakingManagerView {
    function feeTransferHelper() external view returns (address);
}

/// @title IbexAdminSatellite v6 — validated, timelocked admin plane
/// @notice v1 was the owner EOA (every vault-side "validated by the satellite"
///         comment was vacuous), v2 added the validation layer, v3 adds the
///         teeth: the vault's OWNERSHIP moves into this contract, and the
///         calls that can redirect funds or grant approvals — addPool,
///         updatePoolRewardAdapter, setTreasury, setStakingManager, plus the
///         master levers setAdminSatellite and transferOwnership — must be
///         queued and can execute only DELAY later, in public view of anyone
///         watching the Queued events. Kill switches (removePool, pause,
///         the token-approval revoke) and the vault-bounded setters stay instant. Without the
///         ownership migration a timelock is decorative: vault.setAdminSatellite
///         is onlyOwner, so a bare owner EOA could simply repoint the satellite.
///         v4 closes the last instant grant: AUTHORISING a keeper — the only
///         address class that can move user positions — is queued like the
///         other grants, while REVOKING one stays instant (the emergency path
///         must never wait). Rotating a keeper is therefore an hour of notice.
///         v5 (review 2026-09-07) closes the one instant call that could BLOCK
///         exits: revoking an adapter's NFT operator approval makes every
///         withdraw on that adapter's pools revert, so a hostile key could have
///         locked users in for the hour a queued malicious listing takes to
///         mature. The revoke is queued now; pause() and removePool() remain
///         the instant kill switches, and both leave withdrawals working. v5
///         also refuses a swapped token pair at listing (the factory lookup is
///         symmetric, the vault's mint is not: the entry would be dead on the
///         first deposit) and adds the stake-repair passthrough the vault
///         already admits from its adminSatellite.
///         v6 (gate-2 review 2026-09-07) closes three more: a re-listing under
///         an existing id must name the same pool and adapters (addPoolDirect
///         overwrites the record wholesale, and re-adding a v1 pool with
///         adapter v2 would leave its staked positions unable to withdraw);
///         the token-allowance revoke aimed at the FeeTransferHelper is
///         queued (instant, it silently forfeited users' fee legs on every
///         rebalance); and the performance fee and config setters are queued,
///         so a fee change gets the same hour of notice as everything else.
///         v8 (owner, 2026-12-09) changes one thing: DELAY is 24 hours, so every
///         queued call gives a day of notice. The instant levers are unchanged.
///         Where the notes above say "an hour", read DELAY.
/// @dev Since 2026-09-02 the ProxyAdmin is owned by this contract too, so
///      implementation upgrades queue here (QueueVaultUpgrade.s.sol); there is
///      no instant path to the vault's code. Recovery if this contract ever
///      bricks: queue vault.transferOwnership out and ProxyAdmin.transferOwnership
///      out (DELAY each) — the vault exit and the full v3->v4 handover including
///      the ProxyAdmin leg are exercised in AdminSatellite.t.sol.
contract IbexAdminSatellite {
    IVaultAdmin public immutable vault;
    address public owner;
    address public pendingOwner;

    uint256 public constant DELAY = 24 hours;
    /// v4: a matured entry that nobody executed must not sit there as a
    /// permanent zero-notice button (a parked keeper grant would be exactly
    /// the instant grant v4 removes). After DELAY + GRACE it can only be
    /// re-queued, which restarts the public notice.
    uint256 public constant GRACE = 3 days;
    /// queue id (keccak of target+calldata) -> earliest execution time
    mapping(bytes32 => uint256) public eta;

    error NotOwner();
    error ZeroAddress();
    error NotAContract();
    error ZeroPoolId();
    error AdapterPoolMismatch();
    error AdapterTickSpacingMismatch();
    error AdapterManagerMismatch();
    error FeeTooHigh();
    error ZeroValue();
    error NotQueueable();
    error AlreadyQueued();
    error NotQueued();
    error TooEarly();
    error Expired();
    error KeeperGrantMustBeQueued();
    error TokenOrder();
    error RelistChangesConfig();
    error UseQueue();

    event Queued(bytes32 indexed id, address indexed target, bytes data, uint256 eta);
    event Cancelled(bytes32 indexed id);
    event Executed(bytes32 indexed id, address indexed target);
    event OwnerTransferStarted(address indexed pendingOwner);
    event OwnerUpdated(address indexed owner);

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(address _vault) {
        if (_vault.code.length == 0) revert NotAContract();
        vault = IVaultAdmin(_vault);
        owner = msg.sender;
    }

    // ---------- the timelock ----------

    /// @notice Queue a privileged call for execution DELAY from now. For the
    ///         vault, only the twelve dangerous selectors are queueable — every
    ///         instant operation has its own function below, so the queue can
    ///         never be used to sidestep their validation, and selectors with
    ///         neither path (renounceOwnership) are unreachable by design.
    ///         setKeeper is the one selector with BOTH paths, split by value:
    ///         a grant (authorized=true) queues here, a revoke goes through the
    ///         instant setKeeper() below and is refused by the queue.
    ///         Other targets (reward adapter, StakingManager, ReferralTracker
    ///         — anything gated on vault.owner()) queue freely: after the
    ///         ownership migration this contract IS the vault owner, so those
    ///         contracts' admin knobs are reachable only through here.
    function queue(address target, bytes calldata data) external onlyOwner returns (bytes32 id) {
        if (target == address(0)) revert ZeroAddress();
        if (target == address(vault)) {
            _requireQueueableVaultCall(data);
            // v6: the allowance revoke has both paths, split by spender —
            // only the fee-helper pair may be parked here (checked again at
            // execute); any other spender has the instant path and must
            // not wait an hour in the queue
            if (bytes4(data) == IVaultAdmin.emergencyRevokeApproval.selector) {
                (, address spender) = abi.decode(data[4:], (address, address));
                if (spender == address(0) || spender != _feeHelper()) revert NotQueueable();
            }
        }
        id = keccak256(abi.encode(target, data));
        if (eta[id] != 0) revert AlreadyQueued();
        eta[id] = block.timestamp + DELAY;
        emit Queued(id, target, data, eta[id]);
    }

    function cancel(address target, bytes calldata data) external onlyOwner {
        bytes32 id = keccak256(abi.encode(target, data));
        if (eta[id] == 0) revert NotQueued();
        delete eta[id];
        emit Cancelled(id);
    }

    /// @notice Execute a matured queued call. Validation runs HERE, at
    ///         execution time — a registration that was consistent when queued
    ///         but is stale now (gauge killed, adapter swapped) must fail now.
    function execute(address target, bytes calldata data) external onlyOwner returns (bytes memory) {
        bytes32 id = keccak256(abi.encode(target, data));
        uint256 t = eta[id];
        if (t == 0) revert NotQueued();
        if (block.timestamp < t) revert TooEarly();
        if (block.timestamp > t + GRACE) revert Expired();
        delete eta[id];
        if (target == address(vault)) _validateVaultCall(data);
        (bool ok, bytes memory ret) = target.call(data);
        if (!ok) {
            assembly { revert(add(ret, 32), mload(ret)) } // bubble the real reason
        }
        emit Executed(id, target);
        return ret;
    }

    /// EIP-2535 `diamondCut((address,uint8,bytes4[])[],address,bytes)`: the V2 diamond's
    /// only path to new code. Owner-gated on the diamond, so once this contract owns it
    /// an upgrade is queue → DELAY → execute, like ProxyAdmin.upgrade on V1 (v7, 2026-09-08).
    /// On the V1 proxy the selector does not exist and an execute simply reverts.
    bytes4 internal constant DIAMOND_CUT_SEL = 0x1f931c1c;

    function _requireQueueableVaultCall(bytes calldata data) internal pure {
        bytes4 sel = bytes4(data);
        if (sel == DIAMOND_CUT_SEL) return;
        if (sel == IVaultAdmin.setKeeper.selector) {
            // only a GRANT is queueable; a revoke has the instant path and
            // must not be parked in the queue where it would wait an hour
            (address keeper, bool authorized) = abi.decode(data[4:], (address, bool));
            if (keeper == address(0)) revert ZeroAddress();
            if (!authorized) revert NotQueueable();
            return;
        }
        if (sel != IVaultAdmin.addPoolDirect.selector
            && sel != IVaultAdmin.updatePoolRewardAdapter.selector
            && sel != IVaultAdmin.setTreasury.selector
            && sel != IVaultAdmin.setStakingManager.selector
            && sel != IVaultAdmin.setAdminSatellite.selector
            && sel != IVaultAdmin.transferOwnership.selector
            && sel != IVaultAdmin.emergencyRevokeNFTApproval.selector
            && sel != IVaultAdmin.emergencyRevokeApproval.selector
            && sel != IVaultAdmin.setPerformanceFee.selector
            && sel != IVaultAdmin.setConfig.selector) revert NotQueueable();
    }

    function _validateVaultCall(bytes calldata data) internal view {
        bytes4 sel = bytes4(data);
        if (sel == IVaultAdmin.addPoolDirect.selector) {
            (bytes32 poolId, address pool, address token0, address token1,
             uint24 fee, int24 tickSpacing, address positionAdapter,
             address rewardAdapter, address nftManager) = abi.decode(
                data[4:], (bytes32, address, address, address, uint24, int24,
                           address, address, address));
            _validateAddPool(poolId, pool, token0, token1, fee, tickSpacing,
                positionAdapter, rewardAdapter, nftManager);
        } else if (sel == IVaultAdmin.updatePoolRewardAdapter.selector) {
            (bytes32 poolId, address newAdapter) = abi.decode(data[4:], (bytes32, address));
            if (newAdapter != address(0)) {
                if (newAdapter.code.length == 0) revert NotAContract();
                (address pool,,,,,,,) = vault.approvedPools(poolId);
                if (pool == address(0)) revert ZeroAddress();
                IRewardAdapter(newAdapter).validatePool(pool);
            }
        } else if (sel == IVaultAdmin.setTreasury.selector
                || sel == IVaultAdmin.setAdminSatellite.selector
                || sel == IVaultAdmin.transferOwnership.selector) {
            if (abi.decode(data[4:], (address)) == address(0)) revert ZeroAddress();
        } else if (sel == IVaultAdmin.setStakingManager.selector) {
            if (abi.decode(data[4:], (address)).code.length == 0) revert NotAContract();
        } else if (sel == IVaultAdmin.setKeeper.selector) {
            // re-checked at execute: the queue only ever admits (nonzero, true)
            (address keeper, bool authorized) = abi.decode(data[4:], (address, bool));
            if (keeper == address(0)) revert ZeroAddress();
            if (!authorized) revert NotQueueable();
        } else if (sel == IVaultAdmin.emergencyRevokeNFTApproval.selector) {
            (address nftManager, address operator) = abi.decode(data[4:], (address, address));
            if (nftManager == address(0) || operator == address(0)) revert ZeroAddress();
        } else if (sel == IVaultAdmin.emergencyRevokeApproval.selector) {
            // v6: the queue admits only the fee-helper pair; every other
            // spender keeps the instant path below
            (address token, address spender) = abi.decode(data[4:], (address, address));
            if (token == address(0) || spender == address(0)) revert ZeroAddress();
            if (spender != _feeHelper()) revert NotQueueable();
        } else if (sel == IVaultAdmin.setPerformanceFee.selector) {
            if (abi.decode(data[4:], (uint256)) > 5000) revert FeeTooHigh(); // = vault MAX_PROTOCOL_FEE_BPS
        }
        // setConfig: the vault re-checks every bound at execute
        // queue() already rejected every other vault selector
    }

    /// @dev Every relationship the vault will rely on is proven against the
    ///      adapter itself before the vault grants it unlimited token
    ///      approvals and NFT operator rights. The phantom FeeTransferHelper
    ///      registration still passes: its stubs return the reference
    ///      pool/manager/spacing it was deployed with.
    function _validateAddPool(
        bytes32 poolId, address pool, address token0, address token1,
        uint24 fee, int24 tickSpacing, address positionAdapter,
        address rewardAdapter, address nftManager
    ) internal view {
        if (poolId == bytes32(0)) revert ZeroPoolId();
        if (pool == address(0) || token0 == address(0) || token1 == address(0)) revert ZeroAddress();
        // v6: a re-listing under an id the vault already knows (removed or
        // not) must keep the pool and both adapters — the record is
        // overwritten wholesale, and positions staked in the old reward
        // adapter would be unreachable through the new one
        (address prevPool,,,,,, IPositionAdapter prevPa, IRewardAdapter prevRa) = vault.approvedPools(poolId);
        if (prevPool != address(0) && (prevPool != pool || address(prevPa) != positionAdapter
                || address(prevRa) != rewardAdapter)) revert RelistChangesConfig();
        // v5: both venues sort the pair, and the vault mints with the order it
        // stored, so a swapped pair passes the symmetric factory lookup below
        // and then reverts on every deposit — a dead entry, not a loss, but
        // one that costs a listing and an hour to redo
        if (token0 >= token1) revert TokenOrder();
        if (positionAdapter.code.length == 0 || nftManager.code.length == 0) revert NotAContract();
        IPositionAdapter pa = IPositionAdapter(positionAdapter);
        if (pa.getPool(token0, token1, fee) != pool) revert AdapterPoolMismatch();
        if (pa.getTickSpacing(pool) != tickSpacing) revert AdapterTickSpacingMismatch();
        if (pa.positionManager() != nftManager) revert AdapterManagerMismatch();
        if (rewardAdapter != address(0)) {
            if (rewardAdapter.code.length == 0) revert NotAContract();
            // the gauge-liveness probe is for a NEW grant; a faithful relist
            // (same adapter, already approved) must stay possible after the
            // gauge dies, or a removed pool could never be re-listed at all
            // (v6 review 2026-09-07) — the runbook then queues
            // updatePoolRewardAdapter(id, 0) once the entry is active again
            if (rewardAdapter != address(prevRa)) {
                IRewardAdapter(rewardAdapter).validatePool(pool); // reverts if no live gauge
            }
        }
    }

    // ---------- instant: bounded setters (vault re-checks; both layers must agree) ----------
    // v6: setPerformanceFee and setConfig have NO instant path any more — a
    // fee or tuning change is queued like every other change to a position.

    function _feeHelper() internal view returns (address) {
        address sm = vault.stakingManager();
        if (sm == address(0)) return address(0);
        // low-level: a StakingManager without the getter must degrade to
        // "no helper to protect", never to "no instant brake for anyone"
        // (v6 review 2026-09-07)
        (bool ok, bytes memory r) = sm.staticcall(abi.encodeWithSelector(IStakingManagerView.feeTransferHelper.selector));
        return ok && r.length == 32 ? abi.decode(r, (address)) : address(0);
    }

    function setMaxTotalPositions(uint256 newMax) external onlyOwner {
        if (newMax == 0) revert ZeroValue();
        vault.setMaxTotalPositions(newMax);
    }

    /// @dev v4: REVOKE is instant (a misbehaving keeper must be stoppable in
    ///      one block); a GRANT must be queued — a keeper is the only address
    ///      class that can move user positions, so adding one gets the same
    ///      hour of public notice as adding a pool. Rotation = queue the new
    ///      keeper, execute after DELAY, then revoke the old one.
    function setKeeper(address keeper, bool authorized) external onlyOwner {
        if (keeper == address(0)) revert ZeroAddress();
        if (authorized) revert KeeperGrantMustBeQueued();
        vault.setKeeper(keeper, false);
    }

    // ---------- instant: kill switches and benign ops ----------

    function removePool(bytes32 poolId) external onlyOwner {
        vault.removePool(poolId);
    }

    function pause() external onlyOwner {
        vault.pause();
    }

    function unpause() external onlyOwner {
        vault.unpause();
    }

    function setFeeExempt(address user, bool exempt) external onlyOwner {
        vault.setFeeExempt(user, exempt);
    }

    function clearReferrer(address user) external onlyOwner {
        vault.clearReferrer(user);
    }

    /// @dev v6: the pair that would forfeit users' fee legs (the
    ///      FeeTransferHelper) is queue-only; any other spender stays instant.
    function emergencyRevokeApproval(address token, address spender) external onlyOwner {
        if (spender != address(0) && spender == _feeHelper()) revert UseQueue();
        vault.emergencyRevokeApproval(token, spender);
    }

    /// @dev v5: emergencyRevokeNFTApproval has NO instant path any more — it
    ///      is queued like the grants it undoes (see the contract notice).
    ///      The vault re-grants an adapter's approval on any addPoolDirect
    ///      that names it, so undoing a revoke is a (queued) listing.

    /// @notice Repair a position that a deposit left unstaked (the stake sits
    ///         in a try/catch and can be lost to an out-of-gas). The vault
    ///         admits this from the owner or from its adminSatellite; it only
    ///         ever adds emissions, so it is instant.
    function stakePosition(uint256 tokenId) external onlyOwner {
        vault.stakePosition(tokenId);
    }

    /// @dev The vault itself refuses to move a live position's NFT (ADM-01).
    function rescueERC721(address nftContract, uint256 tokenId, address to) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        vault.rescueERC721(nftContract, tokenId, to);
    }

    /// @notice Completes the ownership migration (Ownable2Step): the outgoing
    ///         owner calls vault.transferOwnership(satellite), then the
    ///         satellite owner calls this. Accepting is safe, so it is instant.
    function acceptVaultOwnership() external onlyOwner {
        vault.acceptOwnership();
    }

    // ---------- ops ----------

    function transferOwner(address _pending) external onlyOwner {
        if (_pending == address(0)) revert ZeroAddress();
        pendingOwner = _pending;
        emit OwnerTransferStarted(_pending);
    }

    function acceptOwner() external {
        if (msg.sender != pendingOwner) revert NotOwner();
        owner = pendingOwner;
        pendingOwner = address(0);
        emit OwnerUpdated(owner);
    }
}
