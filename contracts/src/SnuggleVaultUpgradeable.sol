// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "@openzeppelin/contracts-upgradeable/security/ReentrancyGuardUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/security/PausableUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/access/Ownable2StepUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";
import "@uniswap/v3-periphery/contracts/interfaces/INonfungiblePositionManager.sol";
import "@uniswap/v3-core/contracts/interfaces/IUniswapV3Factory.sol";
import "./interfaces/IPositionAdapter.sol";
import "./interfaces/IRewardAdapter.sol";
import "./libraries/SnuggleLogic.sol";
import "./libraries/SnuggleRebalanceLib.sol";
import "./libraries/SnuggleTypes.sol";
import "./libraries/TokenApprovalLib.sol";
import "./StakingManager.sol";

/// @title SnuggleVaultUpgradeable
/// @author Snuggle (snuggle.fi)
/// @notice Upgradeable version of SnuggleVault for use with TransparentUpgradeableProxy
/// @dev Core contract for Snuggle protocol - MEV-free LP position management on Uniswap V3
contract SnuggleVaultUpgradeable is
    Initializable,
    ReentrancyGuardUpgradeable,
    PausableUpgradeable,
    Ownable2StepUpgradeable,
    IERC721Receiver
{
    using SafeERC20 for IERC20;

    // ═══════════════════════════════════════════════════════════════════════════
    // CONSTANTS
    // ═══════════════════════════════════════════════════════════════════════════

    uint256 internal constant MAX_PROTOCOL_FEE_BPS = 5000;  // 50% max (performance fee on earnings)
    uint256 internal constant BPS_DENOMINATOR = 10000;
    uint32 internal constant DEFAULT_TWAP_INTERVAL = 5 minutes; // production value across live Base/Arbitrum deployments (was 30m code default; MIN_TWAP_INTERVAL is the 5m floor)
    uint256 internal constant DEFAULT_SLIPPAGE_BPS = 50; // 0.5%
    // Config guard bounds (review 2026-08-31 #2/#3): the satellite is currently an EOA, so these
    // live on the vault. Value classes they make unreachable: fee > 100% underflows the earnings
    // split (bricks withdraw); slippage >= 100% underflows the mint minimums (bricks deposits);
    // a tiny TWAP collapses it to manipulable spot; a huge TWAP reverts observe() with OLD until
    // re-set. NOT guarded here (ultrareview 2026-10-04): referral > fee — both are bounded only by
    // MAX_PROTOCOL_FEE_BPS, never against each other; the split code caps the referral leg at the
    // fee, so the worst case is the whole performance fee going to referrers (treasury 0), never an
    // underflow. Operational rule: setConfig's referral stays below setPerformanceFee's fee (live 100 < 400).
    uint256 internal constant MAX_SLIPPAGE_BPS = 1000;   // 10%
    uint32 internal constant MIN_TWAP_INTERVAL = 5 minutes; // = production floor (see line above)
    uint32 internal constant MAX_TWAP_INTERVAL = 1 hours;
    uint256 internal constant MIN_POSITION_HOLD_TIME = 1 minutes;
    // MIN_OOR_TRACKING_INTERVAL moved to SnuggleRebalanceLib (used only by keeperAction, now lib-side)

    // ═══════════════════════════════════════════════════════════════════════════
    // STORAGE (converted from immutables for upgradeability)
    // ═══════════════════════════════════════════════════════════════════════════

    /// @notice Uniswap V3 position manager (set once during initialization)
    INonfungiblePositionManager public positionManager;

    /// @notice Uniswap V3 factory (set once during initialization)
    IUniswapV3Factory public uniswapFactory;

    // ═══════════════════════════════════════════════════════════════════════════
    // STATE VARIABLES
    // ═══════════════════════════════════════════════════════════════════════════

    /// @notice Performance fee in basis points on earnings (default 15% = 1500 bps)
    uint256 public performanceFeeBps;

    /// @notice Treasury address for protocol fees
    address public treasury;

    /// @notice Staking manager contract for gauge operations
    StakingManager public stakingManager;

    /// @notice TWAP interval for oracle queries (H-2)
    uint32 public twapInterval;

    /// @notice Slippage tolerance in basis points (H-1)
    uint256 public slippageBps;

    /// @notice Minimum allowed range width in basis points (configurable)
    uint24 internal minRangeWidthBps;

    /// @notice Maximum allowed range width in basis points (configurable)
    uint24 internal maxRangeWidthBps;

    /// @notice Addresses exempt from protocol fee
    mapping(address => bool) public feeExempt;

    /// @notice Authorized keepers for automation (M-3)
    mapping(address => bool) internal authorizedKeepers;

    /// @notice Allowed NFT position managers (H-NEW-2: Multi-DEX support)
    mapping(address => bool) internal allowedPositionManagers;

    /// @notice Referrer for each user (set once at first deposit, immutable)
    mapping(address => address) public referrer;

    /// @notice Referral fee in basis points (portion of protocol fee going to referrer)
    uint256 public referralFeeBps;

    /// @notice Maximum positions per user (configurable, default 500)
    uint256 internal maxPositionsPerUser;

    /// @notice Maximum total positions in protocol (configurable, default 100,000)
    uint256 internal maxTotalPositions;

    /// @notice Admin satellite contract for complex admin operations
    address public adminSatellite;

    // ═══════════════════════════════════════════════════════════════════════════
    // STRUCTS
    // ═══════════════════════════════════════════════════════════════════════════

    // PoolConfig and UserPosition moved to libraries/SnuggleTypes.sol (file-level, shared with
    // SnuggleRebalanceLib so delegatecalled lib functions can take them as storage/memory params
    // — EIP-170). Same field order → identical storage layout and getter ABI.

    // ═══════════════════════════════════════════════════════════════════════════
    // STORAGE
    // ═══════════════════════════════════════════════════════════════════════════

    /// @notice Pool configurations by poolId
    mapping(bytes32 => PoolConfig) public approvedPools;

    /// @notice List of all pool IDs
    bytes32[] public poolIds;

    /// @notice Position data by tokenId
    mapping(uint256 => UserPosition) public positions;

    /// @notice User's position token IDs
    mapping(address => uint256[]) public userPositions;

    /// @notice All active position IDs (for keeper iteration)
    uint256[] internal allPositionIds;

    /// @notice Position index in allPositionIds array (M-2: O(1) lookup)
    mapping(uint256 => uint256) internal positionIndexInAll;

    /// @notice Position index in user's array (M-2: O(1) lookup)
    mapping(uint256 => uint256) internal positionIndexInUser;

    // ═══════════════════════════════════════════════════════════════════════════
    // V14+ STORAGE (appended after mappings to preserve upgrade-compatible layout)
    // ═══════════════════════════════════════════════════════════════════════════

    /// @notice L-03: O(1) counter of active positions (avoids ViewHelper iteration)
    uint256 internal totalActivePositions;

    /// @notice V14-M-01: Pending treasury change (timelocks now in satellite - slots preserved for upgrade safety)
    address internal pendingTreasury;
    uint256 internal pendingTreasuryTimestamp;

    /// @notice V14-M-01: Pending staking manager change (timelocks now in satellite - slots preserved)
    address internal pendingStakingManager;
    uint256 internal pendingStakingManagerTimestamp;

    // ═══════════════════════════════════════════════════════════════════════════
    // STORAGE GAP (for future upgrades)
    // ═══════════════════════════════════════════════════════════════════════════

    /// @dev Reserved storage slots for future upgrades (44 original - 5 new V14 slots = 39)
    uint256[39] private __gap;

    // ═══════════════════════════════════════════════════════════════════════════
    // EVENTS
    // ═══════════════════════════════════════════════════════════════════════════

    event PoolAdded(
        bytes32 indexed poolId,
        address pool,
        address token0,
        address token1,
        uint24 fee,
        address positionAdapter,
        address rewardAdapter
    );
    event PoolRemoved(bytes32 indexed poolId);
    event PoolRewardAdapterUpdated(bytes32 indexed poolId, address newRewardAdapter);

    event PositionCreated(
        uint256 indexed tokenId,
        address indexed owner,
        bytes32 indexed poolId,
        int24 tickLower,
        int24 tickUpper,
        uint128 liquidity,
        bool autoSnuggleEnabled
    );

    event PositionWithdrawn(
        uint256 indexed tokenId,
        address indexed owner,
        uint256 amount0,
        uint256 amount1
    );

    event FeesHarvested(
        uint256 indexed tokenId,
        address indexed owner,
        uint256 fees0,
        uint256 fees1
    );

    event SnuggleRebalanced(
        uint256 indexed oldTokenId,
        uint256 indexed newTokenId,
        address indexed owner,
        int24 newTickLower,
        int24 newTickUpper,
        uint256 protocolFee0,
        uint256 protocolFee1,
        bool wasManual,
        uint32 totalRebalances  // L-AUDIT-1: Added for off-chain tracking
    );

    event OutOfRangeStatusUpdated(
        uint256 indexed tokenId,
        bool isOutOfRange,
        uint256 timestamp
    );

    event ParametersUpdated(
        uint256 indexed tokenId,
        uint256 rebalanceDelay,
        uint24 rangeWidthBps,
        bool autoSnuggleEnabled,
        bool autoCompoundEnabled
    );

    event PerformanceFeeUpdated(uint256 oldFee, uint256 newFee);
    event TreasuryUpdated(address oldTreasury, address newTreasury);
    event KeeperUpdated(address indexed keeper, bool authorized);
    event FeeExemptUpdated(address indexed user, bool exempt);
    event AdapterApproved(address indexed adapter, address indexed nftManager);
    event TWAPIntervalUpdated(uint32 oldInterval, uint32 newInterval);
    event SlippageUpdated(uint256 oldSlippage, uint256 newSlippage);
    event RangeWidthBoundsUpdated(uint24 newMin, uint24 newMax);
    event MaxTotalPositionsUpdated(uint256 oldMax, uint256 newMax);
    event RebalanceSkipped(uint256 indexed tokenId, int24 tickLower, int24 tickUpper, string reason);
    event StakingManagerUpdated(address indexed oldManager, address indexed newManager);
    event ApprovalRevoked(address indexed token, address indexed spender);
    event AdminSatelliteUpdated(address indexed oldSatellite, address indexed newSatellite);
    event StakingRewardsClaimed(uint256 indexed tokenId, address indexed owner, address indexed rewardToken, uint256 amount);

    // Performance fee events
    event PerformanceFeeCollected(uint256 indexed tokenId, address indexed token, uint256 feeAmount, uint256 treasuryAmount, uint256 referralAmount);

    // Referral events
    event ReferrerSet(address indexed user, address indexed referrer);
    event ReferrerCleared(address indexed user, address indexed oldReferrer);
    event ReferralFeeUpdated(uint256 oldFee, uint256 newFee);
    event ReferralPaid(address indexed referrer, address indexed user, address indexed token, uint256 amount);
    event ReferralPaymentFailed(address indexed referrer, address indexed token, uint256 amount);

    // ═══════════════════════════════════════════════════════════════════════════
    // ERRORS
    // ═══════════════════════════════════════════════════════════════════════════

    error InvalidAddress();
    error PoolNotApproved();
    error PoolAlreadyAdded();
    error ZeroDeposit();
    error InvalidRangeWidth();
    error NotPositionOwner();
    error PositionDoesNotExist();
    error PositionAlreadyExists();
    error PositionInRange();
    error OutOfRangeNotTracked();
    error DelayNotMet();
    error NotAuthorized();
    error NoFeesToHarvest();
    error TokenNotInPool();
    error InvalidActionType();
    error AlreadyTracking();
    error StillOutOfRange();
    error MinimumHoldTimeNotMet();
    error ZeroLiquidityMinted();
    error PositionManagerNotAllowed();
    error NoRewardAdapter();
    error NotStaked();
    error DeadlineExpired();
    error TooSoonToResetTracking();
    error CannotReferSelf();
    error MaxPositionsPerUserReached();
    error MaxTotalPositionsReached();
    error StakingManagerNotSet();
    error NotAdminSatellite();
    error UseClaimStakingRewards();
    error ConfigOutOfBounds();

    modifier onlyAdminSatellite() {
        if (msg.sender != adminSatellite) revert NotAdminSatellite();
        _;
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // CONSTRUCTOR (disabled for upgradeable)
    // ═══════════════════════════════════════════════════════════════════════════

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // INITIALIZER
    // ═══════════════════════════════════════════════════════════════════════════

    /// @notice Initialize the Snuggle Vault (replaces constructor for proxy pattern)
    /// @param _positionManager Uniswap V3 NonfungiblePositionManager address
    /// @param _uniswapFactory Uniswap V3 Factory address
    /// @param _treasury Treasury address for protocol fees
    /// @param _keeper Initial Chainlink Automation forwarder address
    /// @param _owner The initial owner of the contract
    function initialize(
        address _positionManager,
        address _uniswapFactory,
        address _treasury,
        address _keeper,
        address _owner
    ) external initializer {
        if (_positionManager == address(0)) revert InvalidAddress();
        if (_uniswapFactory == address(0)) revert InvalidAddress();
        if (_treasury == address(0)) revert InvalidAddress();
        if (_owner == address(0)) revert InvalidAddress();

        // Initialize parent contracts
        __ReentrancyGuard_init();
        __Pausable_init();
        __Ownable2Step_init();

        // Transfer ownership to the specified owner
        _transferOwnership(_owner);

        // Set core addresses (storage instead of immutables for upgradeability)
        positionManager = INonfungiblePositionManager(_positionManager);
        uniswapFactory = IUniswapV3Factory(_uniswapFactory);
        treasury = _treasury;

        // Default values — aligned with the live Base/Arbitrum production config so this
        // deployment starts identical to the existing vaults (all runtime-adjustable via setConfig):
        performanceFeeBps = 1500;             // 15%  (production)
        twapInterval = DEFAULT_TWAP_INTERVAL; // 5 min (production; = MIN_TWAP_INTERVAL floor)
        slippageBps = DEFAULT_SLIPPAGE_BPS;   // 0.5% (production)
        minRangeWidthBps = 1;                 // 0.01% (production); true per-pool floor is tickSpacing, enforced downstream
        maxRangeWidthBps = 24000;             // true ~1000% (production; uniform cap across all deployments)
        referralFeeBps = 300;                 // 3%   (production)
        maxPositionsPerUser = 500;            // production
        // M-02 (Valves): total-position cap is runtime-adjustable via setMaxTotalPositions
        // (live vaults are stuck at 100_000 with no setter — the bug this fixes). Starting
        // higher since it's now raisable; ~1000x current usage.
        maxTotalPositions = 1_000_000;

        // H-NEW-2: Allow the default position manager
        allowedPositionManagers[_positionManager] = true;

        // M-3: Support multiple keepers
        if (_keeper != address(0)) {
            authorizedKeepers[_keeper] = true;
            emit KeeperUpdated(_keeper, true);
        }
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // POOL MANAGEMENT (via AdminSatellite)
    // ═══════════════════════════════════════════════════════════════════════════

    /// @notice Add pool and setup approvals (called by AdminSatellite)
    function addPoolDirect(
        bytes32 poolId,
        address pool,
        address token0,
        address token1,
        uint24 fee,
        int24 tickSpacing,
        address _positionAdapter,
        address _rewardAdapter,
        address nftManager
    ) external onlyAdminSatellite {
        if (approvedPools[poolId].active) revert PoolAlreadyAdded();
        approvedPools[poolId] = PoolConfig({
            pool: pool, token0: token0, token1: token1, fee: fee,
            tickSpacing: tickSpacing, active: true,
            positionAdapter: IPositionAdapter(_positionAdapter),
            rewardAdapter: IRewardAdapter(_rewardAdapter)
        });
        poolIds.push(poolId);
        INonfungiblePositionManager(nftManager).setApprovalForAll(_positionAdapter, true);
        // INT-06: forceApprove via delegatecalled library (handles USDT no-return / BNB approve-race)
        // without inlining SafeERC20.forceApprove into the size-critical vault. See TokenApprovalLib.
        TokenApprovalLib.forceApproveMax(token0, _positionAdapter);
        TokenApprovalLib.forceApproveMax(token1, _positionAdapter);
        allowedPositionManagers[nftManager] = true;
        if (_rewardAdapter != address(0)) {
            INonfungiblePositionManager(nftManager).setApprovalForAll(_rewardAdapter, true);
            emit AdapterApproved(_rewardAdapter, nftManager);
        }
        emit AdapterApproved(_positionAdapter, nftManager);
    }

    /// @notice Remove a pool from the approved list (called by AdminSatellite)
    /// @dev Satellite handles approval revocation via emergencyRevokeApproval/emergencyRevokeNFTApproval
    /// @dev I-02 ACCEPTED: poolIds array retains deactivated entries. On-chain cleanup costs ~246 bytes
    ///      which exceeds EIP-170 headroom. Pools are rarely removed; array stays small (<50 entries).
    function removePool(bytes32 poolId) external onlyAdminSatellite {
        approvedPools[poolId].active = false;
        emit PoolRemoved(poolId);
    }

    /// @notice Get the total number of pool IDs (for satellite iteration)
    function poolIdsCount() external view returns (uint256) {
        return poolIds.length;
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // DEPOSIT FUNCTIONS
    // ═══════════════════════════════════════════════════════════════════════════

    /// @notice Deposit both tokens to create a centered liquidity position
    function deposit(
        bytes32 poolId,
        uint256 amount0Desired,
        uint256 amount1Desired,
        uint24 rangeWidthBps,
        uint256 rebalanceDelay,
        bool autoSnuggleEnabled,
        bool autoCompoundEnabled,
        uint256 deadline,
        address ref
    ) external nonReentrant whenNotPaused returns (uint256 tokenId) {
        return _deposit(poolId, amount0Desired, amount1Desired, rangeWidthBps,
            rebalanceDelay, autoSnuggleEnabled, autoCompoundEnabled, deadline, ref, false);
    }

    /// @notice Deposit a single token to create a snuggle position
    function depositSingleSided(
        bytes32 poolId,
        address token,
        uint256 amount,
        uint24 rangeWidthBps,
        uint256 rebalanceDelay,
        bool autoSnuggleEnabled,
        bool autoCompoundEnabled,
        uint256 deadline,
        address ref
    ) external nonReentrant whenNotPaused returns (uint256 tokenId) {
        PoolConfig memory poolConfig = approvedPools[poolId];
        if (token != poolConfig.token0 && token != poolConfig.token1) revert TokenNotInPool();
        bool isToken0 = token == poolConfig.token0;
        return _deposit(poolId, isToken0 ? amount : 0, isToken0 ? 0 : amount,
            rangeWidthBps, rebalanceDelay, autoSnuggleEnabled, autoCompoundEnabled, deadline, ref, true);
    }

    /// @dev Shared deposit logic for both two-sided and single-sided deposits
    function _deposit(
        bytes32 poolId,
        uint256 amount0Desired,
        uint256 amount1Desired,
        uint24 rangeWidthBps,
        uint256 rebalanceDelay,
        bool autoSnuggleEnabled,
        bool autoCompoundEnabled,
        uint256 deadline,
        address ref,
        bool singleSided
    ) internal returns (uint256 tokenId) {
        if (block.timestamp > deadline) revert DeadlineExpired();
        if (address(stakingManager) == address(0)) revert StakingManagerNotSet();
        PoolConfig memory poolConfig = approvedPools[poolId];
        if (!poolConfig.active) revert PoolNotApproved();
        if (amount0Desired == 0 && amount1Desired == 0) revert ZeroDeposit();

        _validateParameters(rangeWidthBps, rebalanceDelay);
        _setReferrer(msg.sender, ref);

        // M-4: Handle fee-on-transfer tokens
        uint256 actualAmount0 = _transferInToken(poolConfig.token0, amount0Desired);
        uint256 actualAmount1 = _transferInToken(poolConfig.token1, amount1Desired);

        // Execute mint via library (eliminates duplicate TickMath inlining in vault bytecode)
        SnuggleRebalanceLib.MintResult memory result = SnuggleRebalanceLib.executeMint(
            SnuggleRebalanceLib.MintContext({
                pool: poolConfig.pool,
                token0: poolConfig.token0,
                token1: poolConfig.token1,
                fee: poolConfig.fee,
                tickSpacing: poolConfig.tickSpacing,
                adapter: poolConfig.positionAdapter,
                actualAmount0: actualAmount0,
                actualAmount1: actualAmount1,
                rangeWidthBps: rangeWidthBps,
                singleSided: singleSided,
                twapInterval: twapInterval,
                slippageBps: slippageBps
            }),
            deadline
        );
        if (result.liquidity == 0) revert ZeroLiquidityMinted();

        tokenId = result.tokenId;
        _createPosition(tokenId, poolId, result.tickLower, result.tickUpper,
            rebalanceDelay, rangeWidthBps, autoSnuggleEnabled, autoCompoundEnabled);

        emit PositionCreated(tokenId, msg.sender, poolId, result.tickLower, result.tickUpper, result.liquidity, autoSnuggleEnabled);
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // WITHDRAWAL FUNCTIONS
    // ═══════════════════════════════════════════════════════════════════════════

    /// @notice Withdraw position and all tokens
    /// @param tokenId The position to withdraw
    /// @param returnNFT If true, return NFT to user; if false, burn it
    function withdraw(
        uint256 tokenId,
        bool returnNFT
    ) external nonReentrant {
        UserPosition storage pos = positions[tokenId];
        if (pos.owner != msg.sender) revert NotPositionOwner();

        // H-NEW-3: Flash loan protection - minimum hold time
        if (block.timestamp < pos.depositTimestamp + MIN_POSITION_HOLD_TIME) {
            revert MinimumHoldTimeNotMet();
        }

        PoolConfig memory poolConfig = approvedPools[pos.poolId];
        IPositionAdapter adapter = poolConfig.positionAdapter;

        // Step 0: Unstake from gauge if staked — rewards route to VAULT for performance fee
        (uint256 rewardsEarned, uint256 unstakeFees0, uint256 unstakeFees1) = _tryUnstakePosition(tokenId, pos.poolId, address(this));

        // Step 1: Collect any accrued trading fees to VAULT for performance fee
        (uint256 collectFees0, uint256 collectFees1) = adapter.collect(tokenId, address(this));
        uint256 fees0 = unstakeFees0 + collectFees0;
        uint256 fees1 = unstakeFees1 + collectFees1;

        // Steps 0.5-1.5: Process all earnings (rewards + trading fees) via library
        uint256 remainingFees0;
        uint256 remainingFees1;
        (pos.cumulativeFees0, pos.cumulativeFees1, pos.cumulativeRewards, remainingFees0, remainingFees1) =
            SnuggleRebalanceLib.processAllEarnings(SnuggleRebalanceLib.EarningsContext({
                tokenId: tokenId, posOwner: msg.sender,
                token0: poolConfig.token0, token1: poolConfig.token1,
                rewardsEarned: rewardsEarned, fees0: fees0, fees1: fees1,
                rewardAdapter: poolConfig.rewardAdapter, stakingManager: stakingManager,
                performanceFeeBps: performanceFeeBps, referralFeeBps: referralFeeBps,
                referrerAddr: referrer[msg.sender], treasury: treasury,
                isExempt: feeExempt[msg.sender],
                cumulativeFees0: pos.cumulativeFees0, cumulativeFees1: pos.cumulativeFees1,
                cumulativeRewards: pos.cumulativeRewards
            }));

        // Step 2: Remove liquidity — principal goes DIRECTLY to user, NO performance fee
        (,,,,, uint128 liquidity) = adapter.getPosition(tokenId);

        // V13-L-05: Track NET amounts (what user actually receives)
        uint256 totalAmount0 = remainingFees0;
        uint256 totalAmount1 = remainingFees1;

        if (liquidity > 0) {
            // I-05: Zero slippage is safe — decreaseLiquidity removes exact liquidity with no swap.
            // Amount returned is deterministic for the current tick. No MEV vector.
            adapter.decreaseLiquidity(tokenId, liquidity, 0, 0, block.timestamp + 1 hours);
            // TC-01 (V40): collect principal tolerant of a frozen leg (delegatecall; common path unchanged).
            // A direct two-token collect to a USDG-frozen owner would revert and trap their WETH too; the
            // lib falls back to collect-to-vault + best-effort split, forgoing only the frozen leg.
            (uint256 amount0, uint256 amount1) =
                SnuggleRebalanceLib.collectPrincipalToOwner(adapter, tokenId, msg.sender);
            totalAmount0 += amount0;
            totalAmount1 += amount1;
        }

        // H-4: Follow CEI pattern - clean up storage BEFORE external calls
        address nftManager = adapter.positionManager();
        _removePosition(tokenId, msg.sender);

        // Handle NFT (interactions last)
        if (returnNFT) {
            INonfungiblePositionManager(nftManager).safeTransferFrom(address(this), msg.sender, tokenId);
        } else {
            adapter.burn(tokenId);
        }

        emit PositionWithdrawn(tokenId, msg.sender, totalAmount0, totalAmount1);
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // FEE HARVESTING
    // ═══════════════════════════════════════════════════════════════════════════

    /// @notice Harvest accrued trading fees from a position (15% performance fee applied)
    /// @dev V16-I-01: Reverts with UseClaimStakingRewards() if position is staked.
    ///      Staked positions must use claimStakingRewards() instead.
    /// @param tokenId The position to harvest from
    function harvest(uint256 tokenId) external nonReentrant {
        UserPosition storage pos = positions[tokenId];
        if (pos.owner != msg.sender) revert NotPositionOwner();

        PoolConfig memory poolConfig = approvedPools[pos.poolId];

        // V16-I-01: Guard against calling harvest() on staked positions.
        if (address(poolConfig.rewardAdapter) != address(0) && poolConfig.rewardAdapter.isStaked(tokenId)) {
            revert UseClaimStakingRewards();
        }

        // Collect fees to VAULT (not directly to user) for performance fee extraction
        (uint256 fees0, uint256 fees1) = poolConfig.positionAdapter.collect(tokenId, address(this));
        if (fees0 == 0 && fees1 == 0) revert NoFeesToHarvest();

        // Process trading fees via library (perf fee + transfer + events)
        (pos.cumulativeFees0, pos.cumulativeFees1, , ,) =
            SnuggleRebalanceLib.processAllEarnings(SnuggleRebalanceLib.EarningsContext({
                tokenId: tokenId, posOwner: msg.sender,
                token0: poolConfig.token0, token1: poolConfig.token1,
                rewardsEarned: 0, fees0: fees0, fees1: fees1,
                rewardAdapter: IRewardAdapter(address(0)), stakingManager: stakingManager,
                performanceFeeBps: performanceFeeBps, referralFeeBps: referralFeeBps,
                referrerAddr: referrer[msg.sender], treasury: treasury,
                isExempt: feeExempt[msg.sender],
                cumulativeFees0: pos.cumulativeFees0, cumulativeFees1: pos.cumulativeFees1,
                cumulativeRewards: pos.cumulativeRewards
            }));
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // STAKING REWARD FUNCTIONS
    // ═══════════════════════════════════════════════════════════════════════════

    /// @notice Claim staking rewards and trading fees without rebalancing (15% performance fee applied)
    /// @dev Claims both staking rewards (AERO/CAKE) and trading fees through the adapter
    /// @param tokenId The position to claim rewards for
    /// @return earned Amount of staking rewards claimed (before performance fee)
    function claimStakingRewards(uint256 tokenId) external nonReentrant returns (uint256 earned) {
        UserPosition storage pos = positions[tokenId];
        if (pos.owner != msg.sender) revert NotPositionOwner();

        PoolConfig memory poolConfig = approvedPools[pos.poolId];
        IRewardAdapter rewardAdapter = poolConfig.rewardAdapter;

        if (address(rewardAdapter) == address(0)) revert NoRewardAdapter();
        if (!rewardAdapter.isStaked(tokenId)) revert NotStaked();

        // Claim rewards and fees to VAULT (not directly to user) for performance fee extraction
        uint256 fees0;
        uint256 fees1;
        (earned, fees0, fees1) = rewardAdapter.claimRewards(tokenId, address(this));

        // Process all earnings (rewards + trading fees) via library
        (pos.cumulativeFees0, pos.cumulativeFees1, pos.cumulativeRewards, ,) =
            SnuggleRebalanceLib.processAllEarnings(SnuggleRebalanceLib.EarningsContext({
                tokenId: tokenId, posOwner: msg.sender,
                token0: poolConfig.token0, token1: poolConfig.token1,
                rewardsEarned: earned, fees0: fees0, fees1: fees1,
                rewardAdapter: rewardAdapter, stakingManager: stakingManager,
                performanceFeeBps: performanceFeeBps, referralFeeBps: referralFeeBps,
                referrerAddr: referrer[msg.sender], treasury: treasury,
                isExempt: feeExempt[msg.sender],
                cumulativeFees0: pos.cumulativeFees0, cumulativeFees1: pos.cumulativeFees1,
                cumulativeRewards: pos.cumulativeRewards
            }));
    }


    /// @notice Add funds to an existing position without closing it.
    /// @dev Audit requirements this must satisfy, and does: nonReentrant (the
    ///      guard is vault storage, shared with withdraw, which is what makes it
    ///      sufficient while the NFT is briefly back from the gauge); the caller
    ///      must own the position; and the slippage floor is derived from the
    ///      vault's own tolerance rather than accepted from the caller, since a
    ///      zero floor invites a sandwich.
    function increaseLiquidity(
        uint256 tokenId,
        uint256 amount0Desired,
        uint256 amount1Desired,
        uint256 deadline
    ) external nonReentrant whenNotPaused returns (uint128 liquidity) {
        UserPosition storage pos = positions[tokenId];
        uint256 used0;
        uint256 used1;
        (liquidity, used0, used1) = SnuggleRebalanceLib.executeIncrease(
            pos, approvedPools[pos.poolId],
            SnuggleRebalanceLib.IncreaseParams(
                tokenId, amount0Desired, amount1Desired, twapInterval, deadline),
            SnuggleRebalanceLib.FeeConfig(
                stakingManager, performanceFeeBps, referralFeeBps,
                referrer[msg.sender], treasury, feeExempt[msg.sender]),
            msg.sender, pos.owner);
    }

    /// @notice Stake a position that is not currently in its pool's gauge.
    /// @dev Deposits stake automatically, but that stake sits inside a
    ///      try/catch and can be lost to an out-of-gas without failing the
    ///      deposit — leaving a position earning fees but no emissions, and
    ///      unrepairable, since manualSnuggle reverts while in range. This is
    ///      that repair. Open to anyone: staking only ever benefits the owner.
    function stakePosition(uint256 tokenId) external nonReentrant whenNotPaused {
        UserPosition storage pos = positions[tokenId];
        SnuggleRebalanceLib.executeStake(
            pos, approvedPools[pos.poolId], stakingManager, tokenId, adminSatellite);
    }


    // ═══════════════════════════════════════════════════════════════════════════
    // PARAMETER MANAGEMENT
    // ═══════════════════════════════════════════════════════════════════════════

    /// @notice Update position parameters
    /// @param tokenId The position to update
    /// @param newRebalanceDelay New delay in seconds
    /// @param newRangeWidthBps New range width in basis points
    /// @param newAutoSnuggleEnabled Whether auto-snuggle should be enabled
    /// @param newAutoCompoundEnabled Whether auto-compound should be enabled
    function updateParameters(
        uint256 tokenId,
        uint256 newRebalanceDelay,
        uint24 newRangeWidthBps,
        bool newAutoSnuggleEnabled,
        bool newAutoCompoundEnabled
    ) external nonReentrant {
        UserPosition storage pos = positions[tokenId];
        if (pos.owner != msg.sender) revert NotPositionOwner();
        _validateParameters(newRangeWidthBps, newRebalanceDelay);
        pos.rebalanceDelay = uint64(newRebalanceDelay);
        pos.rangeWidthBps = newRangeWidthBps;
        pos.autoSnuggleEnabled = newAutoSnuggleEnabled;
        pos.autoCompoundEnabled = newAutoCompoundEnabled;
        if (!newAutoSnuggleEnabled) pos.outOfRangeSince = 0;
        emit ParametersUpdated(tokenId, newRebalanceDelay, newRangeWidthBps, newAutoSnuggleEnabled, newAutoCompoundEnabled);
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // SNUGGLE REBALANCE
    // ═══════════════════════════════════════════════════════════════════════════

    /// @notice Manually trigger a snuggle rebalance
    /// @dev Available even when autoSnuggle is disabled
    /// @param tokenId The position to rebalance
    function manualSnuggle(uint256 tokenId) external nonReentrant whenNotPaused {
        UserPosition storage pos = positions[tokenId];
        if (pos.owner != msg.sender) revert NotPositionOwner();
        // pool active + out of range by TWAP (H-2), gated in the lib: the
        // kill switch now covers manual rebalances too (gate-2 review)
        SnuggleRebalanceLib.manualGate(pos, approvedPools[pos.poolId], twapInterval);
        _executeSnuggle(tokenId, true);
    }

    /// @dev Execute snuggle rebalance (internal, used by both manual and auto)
    /// @param tokenId The position to rebalance
    /// @param isManual Whether this is a manual rebalance
    function _executeSnuggle(uint256 tokenId, bool isManual) internal {
        UserPosition storage pos = positions[tokenId];
        PoolConfig memory poolConfig = approvedPools[pos.poolId];

        // Pre-unstake from gauge (needs vault storage access via stakingManager)
        (uint256 rewardsEarned, uint256 unstakeFees0, uint256 unstakeFees1) =
            _tryUnstakePosition(tokenId, pos.poolId, address(this));

        // Pack context for library
        SnuggleRebalanceLib.RebalanceContext memory ctx = SnuggleRebalanceLib.RebalanceContext({
            posOwner: pos.owner,
            poolId: pos.poolId,
            rangeWidthBps: pos.rangeWidthBps,
            currentTickLower: pos.currentTickLower,
            currentTickUpper: pos.currentTickUpper,
            autoCompoundEnabled: pos.autoCompoundEnabled,
            totalRebalances: pos.totalRebalances,
            cumulativeFees0: pos.cumulativeFees0,
            cumulativeFees1: pos.cumulativeFees1,
            cumulativeRewards: pos.cumulativeRewards,
            pool: poolConfig.pool,
            token0: poolConfig.token0,
            token1: poolConfig.token1,
            fee: poolConfig.fee,
            tickSpacing: poolConfig.tickSpacing,
            adapter: poolConfig.positionAdapter,
            rewardAdapter: poolConfig.rewardAdapter,
            twapInterval: twapInterval,
            slippageBps: slippageBps,
            performanceFeeBps: performanceFeeBps,
            referralFeeBps: referralFeeBps,
            treasury: treasury,
            stakingManager: stakingManager,
            isExempt: feeExempt[pos.owner],
            referrerAddr: referrer[pos.owner],
            rewardsEarned: rewardsEarned,
            unstakeFees0: unstakeFees0,
            unstakeFees1: unstakeFees1
        });

        // Execute via library (delegatecall — runs in vault context)
        SnuggleRebalanceLib.RebalanceResult memory result =
            SnuggleRebalanceLib.executeRebalance(ctx, tokenId, isManual);

        if (result.skipped) {
            // V25-L-01: Persist cumulative trackers even when rebalance is skipped
            pos.cumulativeFees0 = result.updatedCumulativeFees0;
            pos.cumulativeFees1 = result.updatedCumulativeFees1;
            pos.cumulativeRewards = result.updatedCumulativeRewards;
            return;
        }

        // Re-stake new position in gauge
        _tryStakePosition(result.newTokenId, pos.poolId);

        // Update position tracking — cache values before deletion
        address posOwner = pos.owner;
        bytes32 posPoolId = pos.poolId;
        uint64 posRebalanceDelay = pos.rebalanceDelay;
        uint24 posRangeWidthBps = pos.rangeWidthBps;
        uint32 posTotalRebalances = pos.totalRebalances;
        uint64 posDepositTimestamp = pos.depositTimestamp;
        bool posAutoSnuggleEnabled = pos.autoSnuggleEnabled;
        bool posAutoCompoundEnabled = pos.autoCompoundEnabled;

        // M-01 (Valves) + V38 (LENS-NFT-01) — rebalance path guard (shared with the deposit guard, see
        // _requireTokenIdFree). Reject a tokenId collision that would silently overwrite a live position.
        // A rebalance always burns the old NFT and mints a fresh, strictly-greater id, so
        // newTokenId != tokenId always in practice — check UNCONDITIONALLY. If a future/forked
        // id-recycling adapter ever returned newTokenId == tokenId, the old record still occupies
        // positions[tokenId] here (owner != 0), so this reverts PositionAlreadyExists atomically —
        // instead of the `delete positions[tokenId]` below erasing the just-written record and stranding
        // the NFT. (The old `if (newTokenId != tokenId)` guard silently entered that corrupting path.)
        _requireTokenIdFree(result.newTokenId);

        positions[result.newTokenId] = UserPosition({
            tokenId: result.newTokenId,
            owner: posOwner,
            poolId: posPoolId,
            rebalanceDelay: posRebalanceDelay,
            rangeWidthBps: posRangeWidthBps,
            outOfRangeSince: 0,
            currentTickLower: result.newTickLower,
            currentTickUpper: result.newTickUpper,
            totalRebalances: posTotalRebalances + 1,
            lastRebalanceTime: uint32(block.timestamp),
            depositTimestamp: posDepositTimestamp,
            autoSnuggleEnabled: posAutoSnuggleEnabled,
            autoCompoundEnabled: posAutoCompoundEnabled,
            cumulativeFees0: result.updatedCumulativeFees0,
            cumulativeFees1: result.updatedCumulativeFees1,
            cumulativeRewards: result.updatedCumulativeRewards,
            __reserved: 0
        });

        _replacePositionId(posOwner, tokenId, result.newTokenId);
        _replaceInAllPositions(tokenId, result.newTokenId);
        delete positions[tokenId];

        emit SnuggleRebalanced(
            tokenId,
            result.newTokenId,
            posOwner,
            result.newTickLower,
            result.newTickUpper,
            result.perfFee0,
            result.perfFee1,
            isManual,
            posTotalRebalances + 1
        );
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // KEEPER FUNCTIONS (called via KeepersHelper)
    // ═══════════════════════════════════════════════════════════════════════════

    /// @notice Execute a keeper action for a position
    /// @dev Called by KeepersHelper contract
    /// @param tokenId The position token ID
    /// @param actionType 1=start tracking, 2=rebalance, 3=reset tracking
    function executeKeeperAction(uint256 tokenId, uint8 actionType) external nonReentrant whenNotPaused {
        if (!authorizedKeepers[msg.sender]) revert NotAuthorized();

        UserPosition storage pos = positions[tokenId];
        if (pos.owner == address(0)) revert PositionDoesNotExist();
        if (!pos.autoSnuggleEnabled) revert NotAuthorized();

        // EIP-170: the action gate machine (TWAP read, guards, tracking writes, events) lives in
        // the delegatecalled lib — storage writes land on the vault's `positions` slot via the
        // storage-pointer param. Returns true only for a validated action 2 (rebalance), which
        // must run here because _executeSnuggle needs vault-internal stake/unstake plumbing.
        if (SnuggleRebalanceLib.keeperAction(pos, approvedPools[pos.poolId], actionType, twapInterval)) {
            _executeSnuggle(tokenId, false);
        }
    }


    // ═══════════════════════════════════════════════════════════════════════════
    // ADMIN FUNCTIONS
    // ═══════════════════════════════════════════════════════════════════════════

    /// @notice Update performance fee (applied to earnings: trading fees + staking rewards)
    /// @param newFeeBps New fee in basis points (e.g. 1500 = 15%)
    function setPerformanceFee(uint256 newFeeBps) external onlyAdminSatellite {
        if (newFeeBps > MAX_PROTOCOL_FEE_BPS) revert ConfigOutOfBounds();
        emit PerformanceFeeUpdated(performanceFeeBps, newFeeBps);
        performanceFeeBps = newFeeBps;
    }

    /// @notice Update the total-position cap (M-02 Valves: keeps the 100k ceiling from
    ///         becoming a permanent block on new deposits). Bounds validated by the satellite.
    function setMaxTotalPositions(uint256 newMax) external onlyAdminSatellite {
        emit MaxTotalPositionsUpdated(maxTotalPositions, newMax);
        maxTotalPositions = newMax;
    }

    /// @notice Set treasury (called by AdminSatellite after timelock)
    function setTreasury(address newTreasury) external onlyAdminSatellite {
        emit TreasuryUpdated(treasury, newTreasury);
        treasury = newTreasury;
    }

    /// @notice Set staking manager (called by AdminSatellite after timelock or initial setup)
    function setStakingManager(address newManager) external onlyAdminSatellite {
        emit StakingManagerUpdated(address(stakingManager), newManager);
        stakingManager = StakingManager(newManager);
    }

    /// @notice Update keeper authorization (M-3)
    /// @param keeper Keeper address to update
    /// @param authorized Whether the keeper should be authorized
    function setKeeper(address keeper, bool authorized) external onlyAdminSatellite {
        authorizedKeepers[keeper] = authorized;
        emit KeeperUpdated(keeper, authorized);
    }

    /// @notice Set the admin satellite contract address
    /// @dev V24-L-01: Zero-address check prevents bricking all admin functions
    function setAdminSatellite(address _satellite) external onlyOwner {
        if (_satellite == address(0)) revert InvalidAddress();
        emit AdminSatelliteUpdated(adminSatellite, _satellite);
        adminSatellite = _satellite;
    }

    /// @notice Batch admin config update (combines setTWAPInterval, setSlippage, range bounds, referral fee)
    /// @param rangeMin New min range width (0 to skip)
    /// @param rangeMax New max range width (0 to skip)
    /// @param newReferralFeeBps New referral fee (type(uint256).max to skip)
    /// @param newTwapInterval New TWAP interval in seconds (0 to skip)
    /// @param newSlippageBps New slippage in basis points (type(uint256).max to skip)
    function setConfig(
        uint24 rangeMin,
        uint24 rangeMax,
        uint256 newReferralFeeBps,
        uint32 newTwapInterval,
        uint256 newSlippageBps
    ) external onlyAdminSatellite {
        if (rangeMin > 0 && rangeMax > 0) {
            minRangeWidthBps = rangeMin;
            maxRangeWidthBps = rangeMax;
            emit RangeWidthBoundsUpdated(rangeMin, rangeMax);
        }
        if (newReferralFeeBps != type(uint256).max) {
            if (newReferralFeeBps > MAX_PROTOCOL_FEE_BPS) revert ConfigOutOfBounds();
            emit ReferralFeeUpdated(referralFeeBps, newReferralFeeBps);
            referralFeeBps = newReferralFeeBps;
        }
        if (newTwapInterval > 0) {
            if (newTwapInterval < MIN_TWAP_INTERVAL || newTwapInterval > MAX_TWAP_INTERVAL) {
                revert ConfigOutOfBounds();
            }
            emit TWAPIntervalUpdated(twapInterval, newTwapInterval);
            twapInterval = newTwapInterval;
        }
        if (newSlippageBps != type(uint256).max && newSlippageBps > 0) {
            if (newSlippageBps > MAX_SLIPPAGE_BPS) revert ConfigOutOfBounds();
            emit SlippageUpdated(slippageBps, newSlippageBps);
            slippageBps = newSlippageBps;
        }
    }

    /// @notice Set fee exemption status
    function setFeeExempt(address user, bool exempt) external onlyAdminSatellite {
        feeExempt[user] = exempt;
        emit FeeExemptUpdated(user, exempt);
    }

    /// @notice Pause contract
    function pause() external onlyOwner {
        _pause();
    }

    /// @notice Unpause contract
    function unpause() external onlyOwner {
        _unpause();
    }

    /// @notice Update the reward adapter for a pool (called by AdminSatellite)
    function updatePoolRewardAdapter(bytes32 poolId, address newRewardAdapter) external onlyAdminSatellite {
        PoolConfig storage config = approvedPools[poolId];
        if (!config.active) revert PoolNotApproved();

        if (newRewardAdapter != address(0)) {
            address nftManager = config.positionAdapter.positionManager();
            INonfungiblePositionManager(nftManager).setApprovalForAll(newRewardAdapter, true);
            emit AdapterApproved(newRewardAdapter, nftManager);
        }

        config.rewardAdapter = IRewardAdapter(newRewardAdapter);
        emit PoolRewardAdapterUpdated(poolId, newRewardAdapter);
    }

    /// @notice V13-L-02: Clear referrer for a user (admin only, for error correction)
    /// @param user The user whose referrer should be cleared
    function clearReferrer(address user) external onlyAdminSatellite {
        address oldRef = referrer[user];
        delete referrer[user];
        emit ReferrerCleared(user, oldRef);
    }

    /// @notice H-03: Revoke token approval for a specific spender in case of adapter compromise
    /// @param token The token to revoke approval for
    /// @param spender The address to revoke approval from
    function emergencyRevokeApproval(address token, address spender) external onlyAdminSatellite {
        // INT-06: forceApprove(0) via delegatecalled library (see TokenApprovalLib) — keeps the logic
        // out of vault bytecode and tolerates USDT-style no-return tokens.
        TokenApprovalLib.forceApproveZero(token, spender);
        emit ApprovalRevoked(token, spender);
    }

    /// @notice V14-L-04: Revoke NFT operator approval for a specific adapter
    /// @param nftManager The NFT position manager contract
    /// @param operator The adapter address to revoke approval from
    function emergencyRevokeNFTApproval(address nftManager, address operator) external onlyAdminSatellite {
        INonfungiblePositionManager(nftManager).setApprovalForAll(operator, false);
        emit ApprovalRevoked(nftManager, operator);
    }

    /// @notice L-01/L-06: Rescue orphaned ERC721 NFTs sent directly to vault without deposit()
    /// @dev Cannot rescue active positions (those with a UserPosition record)
    /// @param nftContract The NFT contract address
    /// @param tokenId The NFT token ID to rescue
    /// @param to The address to send the NFT to
    function rescueERC721(address nftContract, uint256 tokenId, address to) external onlyAdminSatellite {
        // ADM-01 (V40): enforce the "cannot rescue active positions" invariant ON THE VAULT (not just the
        // satellite), so a repointed/refactored satellite that drops the check can't pull a live position
        // NFT. Reuses _requireTokenIdFree (reverts PositionAlreadyExists when positions[tokenId].owner != 0).
        _requireTokenIdFree(tokenId);
        IERC721(nftContract).safeTransferFrom(address(this), to, tokenId);
    }


    // ═══════════════════════════════════════════════════════════════════════════
    // ═══════════════════════════════════════════════════════════════════════════
    // INTERNAL FUNCTIONS
    // ═══════════════════════════════════════════════════════════════════════════

    /// @dev Transfer tokens in and return actual amount received (M-4: fee-on-transfer support)
    function _transferInToken(address token, uint256 amount) internal returns (uint256 actualAmount) {
        if (amount == 0) return 0;
        uint256 balanceBefore = IERC20(token).balanceOf(address(this));
        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        actualAmount = IERC20(token).balanceOf(address(this)) - balanceBefore;
    }

    /// @dev Validate user parameters
    function _validateParameters(
        uint24 rangeWidthBps,
        uint256 rebalanceDelay
    ) internal view {
        SnuggleLogic.validateParameters(
            rangeWidthBps,
            rebalanceDelay,
            SnuggleLogic.ValidationBounds(minRangeWidthBps, maxRangeWidthBps)
        );
    }

    /// @dev Set referrer for a user (one-time, immutable after set)
    /// @param user The user to set referrer for
    /// @param ref The referrer address (address(0) to skip)
    function _setReferrer(address user, address ref) internal {
        // Skip if no referrer provided or user already has one
        if (ref == address(0) || referrer[user] != address(0)) {
            return;
        }
        // Cannot refer yourself
        if (ref == user) {
            revert CannotReferSelf();
        }
        referrer[user] = ref;
        emit ReferrerSet(user, ref);
    }


    /// @dev M-01 (Valves): revert if `tokenId` already indexes a live position. Shared by the deposit
    ///      path (_createPosition) and the rebalance re-mint path (_executeSnuggle) so a cross-DEX
    ///      tokenId collision can never silently overwrite a foreign owner's position. Factored to one
    ///      function to avoid duplicating the check (keeps the vault under the EIP-170 size limit).
    function _requireTokenIdFree(uint256 tokenId) internal view {
        if (positions[tokenId].owner != address(0)) revert PositionAlreadyExists();
    }

    /// @dev Create position entry in storage (M-2: optimized with index mappings)
    /// @dev LOW-02: Enforces position limits to prevent gas griefing
    function _createPosition(
        uint256 tokenId,
        bytes32 poolId,
        int24 tickLower,
        int24 tickUpper,
        uint256 rebalanceDelay,
        uint24 rangeWidthBps,
        bool autoSnuggleEnabled,
        bool autoCompoundEnabled
    ) internal {
        // LOW-02: Enforce position limits (configurable)
        if (userPositions[msg.sender].length >= maxPositionsPerUser) {
            revert MaxPositionsPerUserReached();
        }
        if (allPositionIds.length >= maxTotalPositions) {
            revert MaxTotalPositionsReached();
        }
        // M-01 (Valves): prevent a cross-DEX tokenId collision from silently overwriting an
        // existing position. Each NonfungiblePositionManager counts tokenIds from 1, so two
        // DEX adapters can mint identical tokenIds; overwriting would strand the first owner's
        // LP (their withdraw would revert NotPositionOwner). Reject the duplicate instead.
        _requireTokenIdFree(tokenId);

        positions[tokenId] = UserPosition({
            tokenId: tokenId,
            owner: msg.sender,
            poolId: poolId,
            rebalanceDelay: uint64(rebalanceDelay),
            rangeWidthBps: rangeWidthBps,
            outOfRangeSince: 0,
            currentTickLower: tickLower,
            currentTickUpper: tickUpper,
            totalRebalances: 0,
            lastRebalanceTime: 0, // Not yet rebalanced
            depositTimestamp: uint64(block.timestamp),
            autoSnuggleEnabled: autoSnuggleEnabled,
            autoCompoundEnabled: autoCompoundEnabled,
            cumulativeFees0: 0,
            cumulativeFees1: 0,
            cumulativeRewards: 0,
            __reserved: 0
        });

        // M-2: Store index for O(1) lookup
        uint256 userIndex = userPositions[msg.sender].length;
        userPositions[msg.sender].push(tokenId);
        positionIndexInUser[tokenId] = userIndex;

        uint256 allIndex = allPositionIds.length;
        allPositionIds.push(tokenId);
        positionIndexInAll[tokenId] = allIndex;
        totalActivePositions++;

        // Auto-stake in gauge if reward adapter is configured
        _tryStakePosition(tokenId, poolId);
    }

    /// @dev Attempt to stake position in reward adapter (gauge)
    /// @param tokenId The position NFT token ID
    /// @param poolId The pool ID
    function _tryStakePosition(uint256 tokenId, bytes32 poolId) internal {
        if (address(stakingManager) == address(0)) return;
        PoolConfig memory poolConfig = approvedPools[poolId];
        stakingManager.tryStake(
            tokenId,
            poolConfig.rewardAdapter,
            poolConfig.positionAdapter,
            poolConfig.pool
        );
    }

    /// @dev Attempt to unstake position from reward adapter (gauge)
    /// @param tokenId The position NFT token ID
    /// @param poolId The pool ID
    /// @param recipient Address to receive rewards (vault for fee extraction, or user for direct)
    /// @return rewardsEarned Amount of reward tokens claimed (AERO/CAKE)
    /// @return fees0 Amount of token0 trading fees collected during unstake (PancakeSwap only)
    /// @return fees1 Amount of token1 trading fees collected during unstake (PancakeSwap only)
    function _tryUnstakePosition(
        uint256 tokenId,
        bytes32 poolId,
        address recipient
    ) internal returns (uint256 rewardsEarned, uint256 fees0, uint256 fees1) {
        if (address(stakingManager) == address(0)) return (0, 0, 0);
        PoolConfig memory poolConfig = approvedPools[poolId];
        return stakingManager.tryUnstake(
            tokenId,
            poolConfig.rewardAdapter,
            poolConfig.pool,
            recipient
        );
    }

    /// @dev Remove position from storage (M-2: O(1) operations)
    function _removePosition(uint256 tokenId, address user) internal {
        // O(1) removal from user's array
        uint256[] storage userPosArray = userPositions[user];
        uint256 index = positionIndexInUser[tokenId];
        uint256 lastIndex = userPosArray.length - 1;

        if (index != lastIndex) {
            uint256 lastTokenId = userPosArray[lastIndex];
            userPosArray[index] = lastTokenId;
            positionIndexInUser[lastTokenId] = index;
        }
        userPosArray.pop();
        delete positionIndexInUser[tokenId];

        // O(1) removal from allPositionIds
        uint256 allIndex = positionIndexInAll[tokenId];
        uint256 lastAllIndex = allPositionIds.length - 1;

        if (allIndex != lastAllIndex) {
            uint256 lastAllTokenId = allPositionIds[lastAllIndex];
            allPositionIds[allIndex] = lastAllTokenId;
            positionIndexInAll[lastAllTokenId] = allIndex;
        }
        allPositionIds.pop();
        delete positionIndexInAll[tokenId];
        totalActivePositions--;

        delete positions[tokenId];
    }

    /// @dev Replace position ID in user's array (M-2: O(1) operations)
    function _replacePositionId(
        address user,
        uint256 oldId,
        uint256 newId
    ) internal {
        uint256 index = positionIndexInUser[oldId];
        userPositions[user][index] = newId;
        positionIndexInUser[newId] = index;
        delete positionIndexInUser[oldId];
    }

    /// @dev Replace position ID in all positions array (M-2: O(1) operations)
    function _replaceInAllPositions(uint256 oldId, uint256 newId) internal {
        uint256 index = positionIndexInAll[oldId];
        allPositionIds[index] = newId;
        positionIndexInAll[newId] = index;
        delete positionIndexInAll[oldId];
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // ERC721 RECEIVER
    // ═══════════════════════════════════════════════════════════════════════════

    /// @notice ERC721 receiver hook. Accepts an incoming LP NFT ONLY if the caller (the NFT contract,
    ///         msg.sender) is an allowed position manager; any other ERC721 is rejected.
    /// @dev INT-09 (Valves internal V31): there is NO `depositNFT` function — the earlier comment
    ///      referenced one that does not exist. Users never hand an NFT to the vault directly: deposits
    ///      (deposit / depositSingleSided) pull the underlying TOKENS and the adapter mints the LP NFT
    ///      to the vault (from == address(0)); unstaking returns the NFT from the adapter/gauge
    ///      (from == that contract). The only remaining way to strand an NFT is a user manually calling
    ///      safeTransferFrom of an allowed-position-manager LP NFT into the vault (from == the user):
    ///      it is accepted here but has no `positions[]` record, so it is not withdrawable — recoverable
    ///      only via the owner's rescueERC721. A robust `from`-based rejection cannot distinguish that
    ///      case from a legitimate unstake-return (also from != 0) without a transient flag, whose
    ///      bytecode does not fit under the EIP-170 vault-size limit; deferred to an external-library
    ///      rework. Impact is a narrow, admin-recoverable user error (Low), so it is accepted for now.
    function onERC721Received(
        address,
        address,
        uint256,
        bytes calldata
    ) external view override returns (bytes4) {
        if (!allowedPositionManagers[msg.sender]) revert PositionManagerNotAllowed();
        return this.onERC721Received.selector;
    }
}
