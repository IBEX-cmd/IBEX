// SPDX-License-Identifier: MIT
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
    function approvedPools(bytes32 poolId) external view returns (
        address pool, address token0, address token1, uint24 fee,
        int24 tickSpacing, bool active,
        IPositionAdapter positionAdapter, IRewardAdapter rewardAdapter);
}

/// @title IbexAdminSatellite — validation layer for the vault's admin plane
/// @notice Satellite v1 was the owner EOA, which made every "bounds validated
///         by the satellite" comment in the vault vacuous — most dangerously
///         on addPoolDirect, which grants unlimited ERC20 approvals plus NFT
///         operator rights to whatever adapter it is handed. This contract is
///         that missing validation: every admin call is owner-gated and
///         checked for internal consistency BEFORE it reaches the vault, so a
///         fat-fingered pool registration can no longer hand approvals to the
///         wrong address. All calls remain instant — the timelock (planned
///         1 hour) and the vault-ownership migration that makes it meaningful
///         are deliberately deferred to the public-launch build; against a
///         compromised owner key this layer is no defence, because
///         vault.setAdminSatellite is onlyOwner and instant.
/// @dev The escape hatch if this contract is ever too strict: the owner
///      repoints vault.setAdminSatellite elsewhere. Hence no generic
///      execute() passthrough — it would silently defeat every check here.
contract IbexAdminSatellite {
    IVaultAdmin public immutable vault;
    address public owner;
    address public pendingOwner;

    error NotOwner();
    error ZeroAddress();
    error NotAContract();
    error ZeroPoolId();
    error AdapterPoolMismatch();
    error AdapterTickSpacingMismatch();
    error AdapterManagerMismatch();
    error FeeTooHigh();
    error ZeroValue();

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

    // ---------- the call that grants approvals: fully validated ----------

    /// @notice Register a pool. Every relationship the vault will rely on is
    ///         proven against the adapter itself before the vault grants it
    ///         unlimited token approvals and NFT operator rights: the adapter
    ///         must derive exactly this pool from (token0, token1, fee), agree
    ///         on its tickSpacing, and name exactly this NFT manager. A gauged
    ///         pool's reward adapter must accept the pool (gauge exists and is
    ///         alive). The phantom FeeTransferHelper registration still passes:
    ///         its stubs return the reference pool/manager/spacing it was
    ///         deployed with, so consistent arguments validate.
    function addPool(
        bytes32 poolId, address pool, address token0, address token1,
        uint24 fee, int24 tickSpacing, address positionAdapter,
        address rewardAdapter, address nftManager
    ) external onlyOwner {
        if (poolId == bytes32(0)) revert ZeroPoolId();
        if (pool == address(0) || token0 == address(0) || token1 == address(0)) revert ZeroAddress();
        if (positionAdapter.code.length == 0 || nftManager.code.length == 0) revert NotAContract();

        IPositionAdapter pa = IPositionAdapter(positionAdapter);
        if (pa.getPool(token0, token1, fee) != pool) revert AdapterPoolMismatch();
        if (pa.getTickSpacing(pool) != tickSpacing) revert AdapterTickSpacingMismatch();
        if (pa.positionManager() != nftManager) revert AdapterManagerMismatch();
        if (rewardAdapter != address(0)) {
            if (rewardAdapter.code.length == 0) revert NotAContract();
            IRewardAdapter(rewardAdapter).validatePool(pool); // reverts if no live gauge
        }
        vault.addPoolDirect(poolId, pool, token0, token1, fee, tickSpacing,
            positionAdapter, rewardAdapter, nftManager);
    }

    /// @notice Swap a pool's reward adapter. Same gauge proof as addPool, run
    ///         against the pool the vault already has on record. NB a position
    ///         staked through the OLD adapter must be unstaked before the swap
    ///         — the new adapter cannot operate the old adapter's gauge stake.
    function updatePoolRewardAdapter(bytes32 poolId, address newRewardAdapter) external onlyOwner {
        if (newRewardAdapter != address(0)) {
            if (newRewardAdapter.code.length == 0) revert NotAContract();
            (address pool,,,,,,,) = vault.approvedPools(poolId);
            if (pool == address(0)) revert ZeroAddress();
            IRewardAdapter(newRewardAdapter).validatePool(pool);
        }
        vault.updatePoolRewardAdapter(poolId, newRewardAdapter);
    }

    // ---------- bounded setters (vault re-checks; both layers must agree) ----------

    function setPerformanceFee(uint256 newFeeBps) external onlyOwner {
        if (newFeeBps > 5000) revert FeeTooHigh(); // = vault MAX_PROTOCOL_FEE_BPS
        vault.setPerformanceFee(newFeeBps);
    }

    function setConfig(uint24 rangeMin, uint24 rangeMax, uint256 newReferralFeeBps,
        uint32 newTwapInterval, uint256 newSlippageBps) external onlyOwner {
        vault.setConfig(rangeMin, rangeMax, newReferralFeeBps, newTwapInterval, newSlippageBps);
    }

    function setMaxTotalPositions(uint256 newMax) external onlyOwner {
        if (newMax == 0) revert ZeroValue();
        vault.setMaxTotalPositions(newMax);
    }

    function setTreasury(address newTreasury) external onlyOwner {
        if (newTreasury == address(0)) revert ZeroAddress();
        vault.setTreasury(newTreasury);
    }

    function setStakingManager(address newManager) external onlyOwner {
        if (newManager.code.length == 0) revert NotAContract();
        vault.setStakingManager(newManager);
    }

    function setKeeper(address keeper, bool authorized) external onlyOwner {
        if (keeper == address(0)) revert ZeroAddress();
        vault.setKeeper(keeper, authorized);
    }

    // ---------- instant passthroughs (kill switches and benign ops) ----------

    function removePool(bytes32 poolId) external onlyOwner {
        vault.removePool(poolId);
    }

    function setFeeExempt(address user, bool exempt) external onlyOwner {
        vault.setFeeExempt(user, exempt);
    }

    function clearReferrer(address user) external onlyOwner {
        vault.clearReferrer(user);
    }

    function emergencyRevokeApproval(address token, address spender) external onlyOwner {
        vault.emergencyRevokeApproval(token, spender);
    }

    function emergencyRevokeNFTApproval(address nftManager, address operator) external onlyOwner {
        vault.emergencyRevokeNFTApproval(nftManager, operator);
    }

    /// @dev The vault itself refuses to move a live position's NFT (ADM-01).
    function rescueERC721(address nftContract, uint256 tokenId, address to) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        vault.rescueERC721(nftContract, tokenId, to);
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
