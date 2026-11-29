// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "../interfaces/IPositionAdapter.sol";
import "../interfaces/IRewardAdapter.sol";
import "../StakingManager.sol";
import "./TickMath.sol";
import "./SnuggleLogic.sol";
import "./SnuggleTypes.sol";

/// @dev Both venues' position managers are Uniswap V3 periphery forks and expose
///      this identically (selector 0x219f5d17, verified present on-chain for the
///      up. and Uniswap managers alike), so adding liquidity needs no adapter
///      change and no pool migration.
interface INFPMIncrease {
    struct IncreaseLiquidityParams {
        uint256 tokenId;
        uint256 amount0Desired;
        uint256 amount1Desired;
        uint256 amount0Min;
        uint256 amount1Min;
        uint256 deadline;
    }
    function increaseLiquidity(IncreaseLiquidityParams calldata params)
        external payable returns (uint128 liquidity, uint256 amount0, uint256 amount1);
}

/// @title SnuggleRebalanceLib
/// @notice Library for rebalance and fee distribution logic, deployed separately to reduce vault bytecode
/// @dev Public functions are called via delegatecall, preserving vault's storage context
library SnuggleRebalanceLib {
    /// Emitted from the vault's address: a delegatecalled library logs as its
    /// caller, so indexers see these on the vault exactly like its own events.
    event LiquidityIncreased(
        uint256 indexed tokenId, address indexed owner,
        uint128 liquidityAdded, uint256 amount0Used, uint256 amount1Used
    );
    event PositionStakedManually(uint256 indexed tokenId, address indexed caller);

    error RestakeFailed();
    error NotOwner();
    error Expired();
    error NoGauge();
    error PoolInactive();
    error TWAPDivergence();
    error NoSuchPosition();
    error AlreadyInGauge();
    using SafeERC20 for IERC20;

    uint256 internal constant BPS_DENOMINATOR = 10000;

    /// @notice INT-07 (Valves internal V31): absolute cap on the TWAP/spot divergence guard used by
    ///         the two-sided deposit path. The base guard scales with tickSpacing (tickSpacing*10),
    ///         which is ~0.1% on a tick-1 pool but ~22% on a tick-200 pool — near-useless on exactly
    ///         the coarse/volatile pools that need it. 1000 ticks ≈ 10.5% price divergence: it only
    ///         tightens pools where tickSpacing*10 already exceeds it (tickSpacing > 100), never the
    ///         fine pools, and stays generous enough not to reject legitimate off-ratio deposits.
    int24 internal constant MAX_TWAP_SPOT_DIVERGENCE_TICKS = 1000;

    /// @notice Minimum interval before an out-of-range tracking flag may be reset (keeper action 3).
    ///         Moved from the vault with keeperAction (EIP-170).
    uint64 internal constant MIN_OOR_TRACKING_INTERVAL = 5 minutes;

    // ═══════════════════════════════════════════════════════════════════════════
    // EVENTS (redefined for delegatecall context — emitted as vault events)
    // ═══════════════════════════════════════════════════════════════════════════

    event FeesHarvested(uint256 indexed tokenId, address indexed owner, uint256 fees0, uint256 fees1);
    event RebalanceSkipped(uint256 indexed tokenId, int24 tickLower, int24 tickUpper, string reason);
    event PerformanceFeeCollected(uint256 indexed tokenId, address indexed token, uint256 feeAmount, uint256 treasuryAmount, uint256 referralAmount);
    event ReferralPaymentFailed(address indexed referrer, address indexed token, uint256 amount);
    /// @notice INT-05: a treasury-fee transfer was skipped (forgone, left in vault) to avoid reverting
    ///         an operation that runs before principal removal. Emitted only on transfer failure.
    event TreasuryFeeSkipped(uint256 indexed tokenId, address indexed token, uint256 amount);
    /// @notice V32-02: the user's reward remainder was forgone (left in the vault) because the reward
    ///         token could not be transferred to the owner — so the user's principal is not trapped.
    event RewardRemainderSkipped(uint256 indexed tokenId, address indexed token, uint256 amount);
    /// @notice V33-01: a user's token0/token1 trading-fee remainder was forgone (left in the vault)
    ///         because that token could not be transferred to the owner (e.g. a one-sided freeze) — so a
    ///         drifted position's transferable principal is not trapped by the un-sendable fee leg.
    event FeeRemainderSkipped(uint256 indexed tokenId, address indexed token, uint256 amount);
    // TC-01 (V40): a principal leg forgone (left in the vault) because the owner is frozen/blocklisted on it.
    event PrincipalRemainderSkipped(uint256 indexed tokenId, address indexed token, uint256 amount);
    event StakingRewardsClaimed(uint256 indexed tokenId, address indexed owner, address indexed rewardToken, uint256 amount);
    // keeperAction (EIP-170: moved from vault) — declaration matches the vault's, so delegatecall
    // emission produces byte-identical logs from the vault address.
    event OutOfRangeStatusUpdated(uint256 indexed tokenId, bool isOutOfRange, uint256 timestamp);

    // ═══════════════════════════════════════════════════════════════════════════
    // ERRORS
    // ═══════════════════════════════════════════════════════════════════════════

    error PositionInRange();
    error RebalanceWouldNotChangeRange();
    // keeperAction errors (selectors identical to the vault's declarations — same signatures)
    error OutOfRangeNotTracked();
    error DelayNotMet();
    error AlreadyTracking();
    error StillOutOfRange();
    error TooSoonToResetTracking();
    error InvalidActionType();

    // ═══════════════════════════════════════════════════════════════════════════
    // STRUCTS
    // ═══════════════════════════════════════════════════════════════════════════

    struct RebalanceContext {
        // Position data
        address posOwner;
        bytes32 poolId;
        uint24 rangeWidthBps;
        int24 currentTickLower;
        int24 currentTickUpper;
        bool autoCompoundEnabled;
        uint32 totalRebalances;
        uint128 cumulativeFees0;
        uint128 cumulativeFees1;
        uint128 cumulativeRewards;
        // Pool config
        address pool;
        address token0;
        address token1;
        uint24 fee;
        int24 tickSpacing;
        IPositionAdapter adapter;
        IRewardAdapter rewardAdapter;
        // Vault config
        uint32 twapInterval;
        uint256 slippageBps;
        uint256 performanceFeeBps;
        uint256 referralFeeBps;
        address treasury;
        StakingManager stakingManager;
        bool isExempt;
        address referrerAddr;
        // Pre-computed unstake results (vault unstakes before calling)
        uint256 rewardsEarned;
        uint256 unstakeFees0;
        uint256 unstakeFees1;
    }

    struct RebalanceResult {
        uint256 newTokenId;
        int24 newTickLower;
        int24 newTickUpper;
        uint256 perfFee0;
        uint256 perfFee1;
        uint128 updatedCumulativeFees0;
        uint128 updatedCumulativeFees1;
        uint128 updatedCumulativeRewards;
        bool skipped;
        // executeRemint only (2026-11, the exit fee): what the centred band could not hold is
        // NOT paid by the library any more — it is reported here, held by the caller, which
        // takes the exit fee on the principal part and pays the owner. `compounded` is what
        // the re-mint added from fees, so the caller can leave that much of the leftover free.
        uint256 leftover0;
        uint256 leftover1;
        uint256 compounded0;
        uint256 compounded1;
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // DEPOSIT MINT (moved from vault to eliminate duplicate TickMath inlining)
    // ═══════════════════════════════════════════════════════════════════════════

    error TWAPSpotDivergence();

    struct MintContext {
        address pool;
        address token0;
        address token1;
        uint24 fee;
        int24 tickSpacing;
        IPositionAdapter adapter;
        uint256 actualAmount0;
        uint256 actualAmount1;
        uint24 rangeWidthBps;
        bool singleSided;
        uint32 twapInterval;
        uint256 slippageBps;
    }

    struct MintResult {
        uint256 tokenId;
        int24 tickLower;
        int24 tickUpper;
        uint128 liquidity;
        uint256 amount0Used;   // what the mint took (the rest was refunded): the entry fee's base
        uint256 amount1Used;
    }

    /// @notice Execute deposit mint — tick calculation + adapter mint + refund
    /// @dev Called via delegatecall from vault. Eliminates duplicate TickMath inlining.
    function executeMint(MintContext memory ctx, uint256 deadline) public returns (MintResult memory result) {
        int24 tickLower;
        int24 tickUpper;
        uint256 amount0Min;
        uint256 amount1Min;

        if (ctx.singleSided) {
            bool isToken0 = ctx.actualAmount0 > 0;
            int24 twapTick = ctx.adapter.getTWAPTick(ctx.pool, ctx.twapInterval);
            int24 spotTick = ctx.adapter.getCurrentTick(ctx.pool);
            int24 currentTick = SnuggleLogic.selectConservativeTick(twapTick, spotTick, isToken0);
            (tickLower, tickUpper) = TickMath.calculateSnuggleRange(
                currentTick, ctx.tickSpacing, ctx.rangeWidthBps, ctx.actualAmount0, ctx.actualAmount1
            );
            (amount0Min, amount1Min) = SnuggleLogic.calculateSlippageMinimums(
                ctx.actualAmount0, ctx.actualAmount1, ctx.slippageBps
            );
        } else {
            int24 currentTick = ctx.adapter.getTWAPTick(ctx.pool, ctx.twapInterval);
            int24 spotTick = ctx.adapter.getCurrentTick(ctx.pool);
            {
                // INT-07: two-sided mints intentionally pass amount0Min = amount1Min = 0 (below). The
                // supplied token ratio is only approximate — the pool consumes what fits at spot and
                // the unused token is refunded (see the refund block), so a desired-amount amountMin
                // would revert legitimate off-ratio deposits. The TWAP/spot divergence check IS the
                // MEV bound for this path; cap it with an absolute maximum so coarse-tickSpacing pools
                // are not left with a ~22% window.
                int24 div = currentTick > spotTick ? currentTick - spotTick : spotTick - currentTick;
                int24 maxDiv = ctx.tickSpacing * 10;
                if (maxDiv > MAX_TWAP_SPOT_DIVERGENCE_TICKS) maxDiv = MAX_TWAP_SPOT_DIVERGENCE_TICKS;
                if (div > maxDiv) revert TWAPSpotDivergence();
            }
            (tickLower, tickUpper) = TickMath.calculateCenteredRange(
                currentTick, ctx.tickSpacing, ctx.rangeWidthBps
            );
        }

        uint256 amount0Used;
        uint256 amount1Used;
        (result.tokenId, result.liquidity, amount0Used, amount1Used) = ctx.adapter.mint(
            ctx.token0, ctx.token1, ctx.fee,
            tickLower, tickUpper, ctx.actualAmount0, ctx.actualAmount1,
            amount0Min, amount1Min, address(this), deadline
        );
        result.tickLower = tickLower;
        result.tickUpper = tickUpper;
        result.amount0Used = amount0Used;
        result.amount1Used = amount1Used;

        // Refund unused tokens to depositor
        if (ctx.actualAmount0 > amount0Used) {
            IERC20(ctx.token0).safeTransfer(msg.sender, ctx.actualAmount0 - amount0Used);
        }
        if (ctx.actualAmount1 > amount1Used) {
            IERC20(ctx.token1).safeTransfer(msg.sender, ctx.actualAmount1 - amount1Used);
        }
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // REBALANCE
    // ═══════════════════════════════════════════════════════════════════════════

    /// @notice Execute the full snuggle rebalance logic
    /// @dev Called via delegatecall from the vault — external calls appear from vault
    /// @param ctx All context needed for the rebalance (position, pool, config data)
    /// @param tokenId The position token ID
    /// @param isManual Whether this is a manual rebalance
    /// @return result The rebalance results for the vault to apply to storage
    function executeRebalance(
        RebalanceContext memory ctx,
        uint256 tokenId,
        bool isManual
    ) public returns (RebalanceResult memory result) {
        // Initialize cumulative trackers from context
        result.updatedCumulativeFees0 = ctx.cumulativeFees0;
        result.updatedCumulativeFees1 = ctx.cumulativeFees1;
        result.updatedCumulativeRewards = ctx.cumulativeRewards;

        // H-2: Use TWAP for manipulation resistance
        int24 currentTick = ctx.adapter.getTWAPTick(ctx.pool, ctx.twapInterval);

        // CRITICAL FIX: Check spot tick to prevent TWAP/spot divergence issue
        int24 spotTick = ctx.adapter.getCurrentTick(ctx.pool);
        bool spotInRange = spotTick >= ctx.currentTickLower && spotTick < ctx.currentTickUpper;

        if (spotInRange) {
            if (isManual) revert PositionInRange();
            emit RebalanceSkipped(tokenId, ctx.currentTickLower, ctx.currentTickUpper, "Spot in range");
            _handleSkippedRebalance(ctx, tokenId);
            result.skipped = true;
            // V25-L-01: Update cumulative trackers even on skipped rebalances
            _updateSkippedTrackers(ctx, result);
            return result;
        }

        // Check if rebalancing would actually change the range
        bool wouldChange = TickMath.wouldSnuggleChangeRange(
            currentTick, ctx.tickSpacing, ctx.rangeWidthBps,
            ctx.currentTickLower, ctx.currentTickUpper
        );
        if (!wouldChange) {
            if (isManual) revert RebalanceWouldNotChangeRange();
            emit RebalanceSkipped(tokenId, ctx.currentTickLower, ctx.currentTickUpper, "Range unchanged");
            _handleSkippedRebalance(ctx, tokenId);
            result.skipped = true;
            // V25-L-01: Update cumulative trackers even on skipped rebalances
            _updateSkippedTrackers(ctx, result);
            return result;
        }

        // Steps 0-2: Collect earnings and take performance fees
        (uint256 compound0, uint256 compound1) = _collectEarningsAndFees(
            ctx, tokenId, currentTick, result
        );

        // Step 3: Remove all liquidity from old position
        // I-05: Zero slippage is safe — decreaseLiquidity removes exact liquidity with no swap.
        // Amount returned is deterministic for the current tick. Slippage protection is on the mint (Step 6).
        (,,,,, uint128 liquidity) = ctx.adapter.getPosition(tokenId);
        ctx.adapter.decreaseLiquidity(tokenId, liquidity, 0, 0, block.timestamp + 1 hours);
        (uint256 amount0, uint256 amount1) = _collectArrived(ctx.adapter, ctx.token0, ctx.token1, tokenId);

        // Step 4: Total amounts (principal + compounded fees)
        uint256 remainingAmount0 = amount0 + compound0;
        uint256 remainingAmount1 = amount1 + compound1;

        // Step 5: Calculate new tick range.
        // V36-01: pick the single-sided direction by TICK GEOMETRY, NOT by a raw amount0>amount1
        // comparison. Raw amounts are meaningless across decimals — on WETH/USDG (18 vs 6 dec) a tiny
        // WETH fee-dust balance out-counts the entire USDG principal, so calculateSnuggleRange would
        // build a WETH-only range in the WRONG direction and evict the USDG principal on every upside
        // rebalance. predictSnuggleRange is the SAME function (same inputs) the rebalance-authorization
        // gate (wouldSnuggleChangeRange, Step 2) used to APPROVE this rebalance, so the minted range now
        // provably equals the authorized one.
        (result.newTickLower, result.newTickUpper) = TickMath.predictSnuggleRange(
            currentTick, ctx.tickSpacing, ctx.rangeWidthBps,
            ctx.currentTickLower, ctx.currentTickUpper
        );

        // Step 6: Mint new position with slippage protection
        uint256 amount0Min = result.newTickLower > currentTick
            ? (remainingAmount0 * (BPS_DENOMINATOR - ctx.slippageBps)) / BPS_DENOMINATOR : 0;
        uint256 amount1Min = result.newTickUpper <= currentTick
            ? (remainingAmount1 * (BPS_DENOMINATOR - ctx.slippageBps)) / BPS_DENOMINATOR : 0;

        uint256 amount0Used;
        uint256 amount1Used;
        (result.newTokenId, , amount0Used, amount1Used) = ctx.adapter.mint(
            ctx.token0, ctx.token1, ctx.fee,
            result.newTickLower, result.newTickUpper,
            remainingAmount0, remainingAmount1,
            amount0Min, amount1Min,
            address(this), block.timestamp + 1 hours
        );

        // Step 7: Handle dust (send back to user). V35-02: best-effort so a frozen owner cannot brick the
        // rebalance itself — forgo the un-sendable dust (stays in vault) rather than revert the mint.
        uint256 dust0 = remainingAmount0 - amount0Used;
        uint256 dust1 = remainingAmount1 - amount1Used;
        if (dust0 > 0 && !_tryTransfer(ctx.token0, ctx.posOwner, dust0)) emit FeeRemainderSkipped(tokenId, ctx.token0, dust0);
        if (dust1 > 0 && !_tryTransfer(ctx.token1, ctx.posOwner, dust1)) emit FeeRemainderSkipped(tokenId, ctx.token1, dust1);

        // Step 8: Burn old NFT
        ctx.adapter.burn(tokenId);
    }

    /// @notice The owner's IN-RANGE re-mint (V2 `remint`): the same collect / fee / burn /
    ///         mint cycle as a rebalance, without the out-of-range and range-unchanged
    ///         gates, on the deposit-time geometry — a band CENTRED on the current tick at
    ///         the position's configured width, two-sided, both tokens kept. A width edit is
    ///         a storage write that only the next re-mint honours; this is that re-mint on
    ///         demand (decided 2026-09-08). Out of range the caller routes to
    ///         executeRebalance instead (the snuggle geometry is the right one there).
    /// @dev Called via delegatecall from the vault. Two-sided mint as on deposit (INT-07):
    ///      amountMin 0, the pool takes what fits at spot and the unused side goes back to
    ///      the owner — for a band narrower than the holdings' ratio that refund can be a
    ///      real share of the principal, which the front end must say before the click.
    ///      The TWAP/spot divergence check is the MEV bound, as on deposit. Not in V1's
    ///      bytecode: V1's deployed lib (v3) predates this function; V2 links the build
    ///      that has it.
    function executeRemint(RebalanceContext memory ctx, uint256 tokenId)
        public returns (RebalanceResult memory result)
    {
        result.updatedCumulativeFees0 = ctx.cumulativeFees0;
        result.updatedCumulativeFees1 = ctx.cumulativeFees1;
        result.updatedCumulativeRewards = ctx.cumulativeRewards;

        int24 currentTick = ctx.adapter.getTWAPTick(ctx.pool, ctx.twapInterval);
        int24 spotTick = ctx.adapter.getCurrentTick(ctx.pool);
        {
            int24 div = currentTick > spotTick ? currentTick - spotTick : spotTick - currentTick;
            int24 maxDiv = ctx.tickSpacing * 10;
            if (maxDiv > MAX_TWAP_SPOT_DIVERGENCE_TICKS) maxDiv = MAX_TWAP_SPOT_DIVERGENCE_TICKS;
            if (div > maxDiv) revert TWAPSpotDivergence();
        }
        (result.newTickLower, result.newTickUpper) = TickMath.calculateCenteredRange(
            currentTick, ctx.tickSpacing, ctx.rangeWidthBps
        );
        // the band is centred on the TWAP but the pool mints at SPOT: a spot outside the
        // band (a narrow width, a fast move) would mint single-sided, refund half the
        // principal and leave the position out of range from birth (review 2026-09-09)
        if (spotTick < result.newTickLower || spotTick >= result.newTickUpper) revert TWAPSpotDivergence();

        // fees: an in-range position's fees are harvested to the owner net of the
        // performance fee (the compounding path only compounds an out-of-range
        // position's fees, see StakingManager.processFeesForCompounding), so
        // compound0/1 are zero here and the whole principal is what re-mints
        (uint256 compound0, uint256 compound1) = _collectEarningsAndFees(ctx, tokenId, currentTick, result);

        (,,,,, uint128 liquidity) = ctx.adapter.getPosition(tokenId);
        ctx.adapter.decreaseLiquidity(tokenId, liquidity, 0, 0, block.timestamp + 1 hours);
        (uint256 amount0, uint256 amount1) = _collectArrived(ctx.adapter, ctx.token0, ctx.token1, tokenId);
        uint256 remainingAmount0 = amount0 + compound0;
        uint256 remainingAmount1 = amount1 + compound1;

        uint256 amount0Used;
        uint256 amount1Used;
        (result.newTokenId, , amount0Used, amount1Used) = ctx.adapter.mint(
            ctx.token0, ctx.token1, ctx.fee,
            result.newTickLower, result.newTickUpper,
            remainingAmount0, remainingAmount1,
            0, 0,
            address(this), block.timestamp + 1 hours
        );

        // the side the centred band could not hold goes back to the owner — by the CALLER
        // (the vault this runs in), which holds it now: it can be principal, so it pays the
        // exit fee there, and the caller's transfer is strict (a frozen owner reverts the
        // remint; they can still withdraw) rather than leaving it in the vault
        result.leftover0 = remainingAmount0 - amount0Used;
        result.leftover1 = remainingAmount1 - amount1Used;
        result.compounded0 = compound0;
        result.compounded1 = compound1;

        ctx.adapter.burn(tokenId);
    }

    /// @dev V22-M-01: Handle skipped rebalance — re-stake position and return stranded tokens
    /// V23-M-01: Route rewards/fees through performance fee pipeline (not direct transfer)
    /// V23-L-03: Emit events for off-chain tracking
    /// @param ctx Rebalance context with all needed data
    /// @param tokenId The position token ID (still the original, since no rebalance occurred)
    function _handleSkippedRebalance(RebalanceContext memory ctx, uint256 tokenId) internal {
        // Re-stake position in gauge (vault already unstaked it before calling library)
        if (address(ctx.stakingManager) != address(0) && address(ctx.rewardAdapter) != address(0)) {
            ctx.stakingManager.tryStake(tokenId, ctx.rewardAdapter, ctx.adapter, ctx.pool);
        }
        // V23-M-01: Process staking rewards through performance fee pipeline
        if (ctx.rewardsEarned > 0 && address(ctx.rewardAdapter) != address(0)) {
            address rewardToken = ctx.rewardAdapter.rewardToken();
            uint256 remaining = distributeRewardPerformanceFee(
                tokenId, rewardToken, ctx.rewardsEarned, ctx.posOwner,
                ctx.isExempt, ctx.performanceFeeBps, ctx.referralFeeBps,
                ctx.referrerAddr, ctx.treasury
            );
            if (remaining > 0 && !_tryTransfer(rewardToken, ctx.posOwner, remaining)) {
                emit RewardRemainderSkipped(tokenId, rewardToken, remaining); // V35-02: forgo, don't brick rebalance
            }
            emit StakingRewardsClaimed(tokenId, ctx.posOwner, rewardToken, ctx.rewardsEarned);
        }
        // V23-M-01: Process trading fees through performance fee pipeline
        if (ctx.unstakeFees0 > 0 || ctx.unstakeFees1 > 0) {
            uint256 remaining0 = ctx.unstakeFees0;
            uint256 remaining1 = ctx.unstakeFees1;
            if (address(ctx.stakingManager) != address(0)) {
                (remaining0, remaining1) = ctx.stakingManager.distributePerformanceFees(
                    tokenId, ctx.token0, ctx.token1,
                    ctx.unstakeFees0, ctx.unstakeFees1, ctx.posOwner
                );
            }
            if (remaining0 > 0 && !_tryTransfer(ctx.token0, ctx.posOwner, remaining0)) {
                emit FeeRemainderSkipped(tokenId, ctx.token0, remaining0); // V35-02
            }
            if (remaining1 > 0 && !_tryTransfer(ctx.token1, ctx.posOwner, remaining1)) {
                emit FeeRemainderSkipped(tokenId, ctx.token1, remaining1); // V35-02
            }
            emit FeesHarvested(tokenId, ctx.posOwner, ctx.unstakeFees0, ctx.unstakeFees1);
        }
    }

    /// @dev V25-L-01: Update cumulative trackers for skipped rebalances
    /// @param ctx Rebalance context with earnings data
    /// @param result Rebalance result to update tracker fields on
    function _updateSkippedTrackers(RebalanceContext memory ctx, RebalanceResult memory result) internal pure {
        if (ctx.unstakeFees0 > 0 || ctx.unstakeFees1 > 0) {
            result.updatedCumulativeFees0 = SnuggleLogic.saturatingAdd128(ctx.cumulativeFees0, ctx.unstakeFees0);
            result.updatedCumulativeFees1 = SnuggleLogic.saturatingAdd128(ctx.cumulativeFees1, ctx.unstakeFees1);
        }
        if (ctx.rewardsEarned > 0) {
            result.updatedCumulativeRewards = SnuggleLogic.saturatingAdd128(ctx.cumulativeRewards, ctx.rewardsEarned);
        }
    }

    /// @dev Collect earnings (rewards + fees), take performance fees, process compounding
    function _collectEarningsAndFees(
        RebalanceContext memory ctx,
        uint256 tokenId,
        int24 currentTick,
        RebalanceResult memory result
    ) internal returns (uint256 compound0, uint256 compound1) {
        // Step 0.5: Take performance fee on staking rewards (already unstaked by vault)
        // REBAL-LIB-01 (V40): guard rewardAdapter != 0 for parity with the two sibling call sites
        // (_handleSkippedRebalance, processAllEarnings). rewardsEarned > 0 already structurally implies a
        // non-zero adapter (StakingManager.tryUnstake returns 0 when rewardAdapter == 0), so this is a
        // defensive-consistency guard against a future refactor, not a live behavior change.
        if (ctx.rewardsEarned > 0 && address(ctx.rewardAdapter) != address(0)) {
            result.updatedCumulativeRewards = SnuggleLogic.saturatingAdd128(
                result.updatedCumulativeRewards, ctx.rewardsEarned
            );
            address rewardTokenAddr = ctx.rewardAdapter.rewardToken();
            uint256 remainingRewards = distributeRewardPerformanceFee(
                tokenId, rewardTokenAddr, ctx.rewardsEarned, ctx.posOwner,
                ctx.isExempt, ctx.performanceFeeBps, ctx.referralFeeBps,
                ctx.referrerAddr, ctx.treasury
            );
            if (remainingRewards > 0 && !_tryTransfer(rewardTokenAddr, ctx.posOwner, remainingRewards)) {
                emit RewardRemainderSkipped(tokenId, rewardTokenAddr, remainingRewards); // V35-02
            }
        }

        // Step 1: Collect accrued trading fees to vault
        (uint256 collectFees0, uint256 collectFees1) = _collectArrived(ctx.adapter, ctx.token0, ctx.token1, tokenId);

        // Combine trading fees from unstake (PancakeSwap) and collect (Uniswap/Aerodrome)
        uint256 fees0 = ctx.unstakeFees0 + collectFees0;
        uint256 fees1 = ctx.unstakeFees1 + collectFees1;

        if (fees0 > 0 || fees1 > 0) {
            result.updatedCumulativeFees0 = SnuggleLogic.saturatingAdd128(
                result.updatedCumulativeFees0, fees0
            );
            result.updatedCumulativeFees1 = SnuggleLogic.saturatingAdd128(
                result.updatedCumulativeFees1, fees1
            );
            emit FeesHarvested(tokenId, ctx.posOwner, fees0, fees1);
        }

        // Step 1.5: Take performance fee on trading fees
        uint256 remainingFees0 = fees0;
        uint256 remainingFees1 = fees1;
        if (address(ctx.stakingManager) != address(0)) {
            (remainingFees0, remainingFees1) = ctx.stakingManager.distributePerformanceFees(
                tokenId, ctx.token0, ctx.token1, fees0, fees1, ctx.posOwner
            );
        }

        result.perfFee0 = fees0 - remainingFees0;
        result.perfFee1 = fees1 - remainingFees1;

        // Step 2: Process remaining fees for compounding
        if (address(ctx.stakingManager) != address(0)) {
            (compound0, compound1) = ctx.stakingManager.processFeesForCompounding(
                tokenId, ctx.token0, ctx.token1, remainingFees0, remainingFees1, currentTick
            );
        }
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // EARNINGS PROCESSING (shared by withdraw, harvest, claimStakingRewards)
    // ═══════════════════════════════════════════════════════════════════════════

    struct EarningsContext {
        uint256 tokenId;
        address posOwner;
        address token0;
        address token1;
        uint256 rewardsEarned;
        uint256 fees0;
        uint256 fees1;
        IRewardAdapter rewardAdapter;
        StakingManager stakingManager;
        uint256 performanceFeeBps;
        uint256 referralFeeBps;
        address referrerAddr;
        address treasury;
        bool isExempt;
        uint128 cumulativeFees0;
        uint128 cumulativeFees1;
        uint128 cumulativeRewards;
    }

    /// @dev V34-01: best-effort ERC20 transfer for the forgo-on-failure fee/reward legs. Returns false on
    ///      ANY failure — a reverting (blocklisting/frozen) token, a false return, or a non-standard short
    ///      return — and TOLERATES no-return-data (USDT-class) tokens by treating empty returndata on a
    ///      successful call as success. Crucially it NEVER reverts: `try transfer() returns (bool)` does
    ///      NOT catch the empty-returndata decode revert for a no-return token (verified under solc
    ///      0.8.33/via-IR), which would revert the whole withdraw and trap principal — the very thing the
    ///      wrap exists to prevent. This low-level form (same return-check as SafeERC20) closes that gap.
    /// Collect a position's owed tokens to this vault and return what ARRIVED: the balance delta
    /// around the call, not the venue's own figures. A token that takes a cut when the pool pays
    /// out (a buy tax) arrives short of those figures; re-minting or paying out the figure would
    /// draw the difference from other positions' residuals held here, or revert when there are
    /// none. (2026-11, with public listing; PositionBase._collectHere is the facets' twin.)
    function _collectArrived(IPositionAdapter adapter, address token0, address token1, uint256 tokenId)
        private returns (uint256 got0, uint256 got1)
    {
        uint256 b0 = IERC20(token0).balanceOf(address(this));
        uint256 b1 = IERC20(token1).balanceOf(address(this));
        adapter.collect(tokenId, address(this));
        got0 = IERC20(token0).balanceOf(address(this)) - b0;
        got1 = IERC20(token1).balanceOf(address(this)) - b1;
    }

    function _tryTransfer(address token, address to, uint256 amount) internal returns (bool) {
        (bool success, bytes memory data) = token.call(abi.encodeWithSelector(IERC20.transfer.selector, to, amount));
        // V35-01: decode the return word as uint256 (total — any 32 bytes is valid), NOT as bool.
        // abi.decode(_,(bool)) PANICS (0x21) on a 32-byte word that is neither 0 nor 1 (e.g. a token that
        // returns the transferred amount), which would revert this "never-reverts" helper and re-trap
        // principal. Truthy (nonzero) == success, matching how a nonstandard token signals success.
        return success && (data.length == 0 || (data.length >= 32 && abi.decode(data, (uint256)) != 0));
    }

    /// @notice TC-01 (V40): collect a position's principal to its owner, tolerant of a frozen/blocklisted leg.
    /// @dev Delegatecalled from vault.withdraw (address(this) == vault). The common path is UNCHANGED: try a
    ///      direct two-token collect to the owner and return immediately on success. Only if that reverts
    ///      (owner frozen/blocklisted on ONE leg — e.g. USDG — which would otherwise trap the OTHER,
    ///      transferable leg too) do we fall back to collecting to the vault and best-effort splitting: the
    ///      transferable leg is delivered, the frozen leg is forgone into the vault as an accepted residual
    ///      (PrincipalRemainderSkipped). Makes principal symmetric with the already-hardened fee legs so one
    ///      frozen token can never trap the other token's principal.
    /// @return delivered0 token0 actually delivered to `to`; delivered1 token1 actually delivered to `to`.
    function collectPrincipalToOwner(
        IPositionAdapter adapter, uint256 tokenId, address to
    ) public returns (uint256 delivered0, uint256 delivered1) {
        try adapter.collect(tokenId, to) returns (uint256 a0, uint256 a1) {
            return (a0, a1); // common path: direct collect succeeded, identical to prior behavior
        } catch {
            // A leg reverted the atomic collect (rolled back — tokens still owed). Derive the token
            // addresses (immutable position props, unaffected by liquidity removal), collect to the vault,
            // and split best-effort so the transferable leg still exits.
            (address token0, address token1,,,,) = adapter.getPosition(tokenId);
            (uint256 c0, uint256 c1) = adapter.collect(tokenId, address(this));
            if (c0 > 0) {
                if (_tryTransfer(token0, to, c0)) delivered0 = c0;
                else emit PrincipalRemainderSkipped(tokenId, token0, c0);
            }
            if (c1 > 0) {
                if (_tryTransfer(token1, to, c1)) delivered1 = c1;
                else emit PrincipalRemainderSkipped(tokenId, token1, c1);
            }
        }
    }

    /// @notice Process all earnings (staking rewards + trading fees) with performance fees
    /// @dev Called via delegatecall from vault for withdraw, harvest, claimStakingRewards
    /// @param ctx Earnings context with all needed data
    /// @return newCumFees0 Updated cumulative fees for token0
    /// @return newCumFees1 Updated cumulative fees for token1
    /// @return newCumRewards Updated cumulative rewards
    /// @return remFees0 Trading fees sent to user (for event tracking)
    /// @return remFees1 Trading fees sent to user (for event tracking)
    function processAllEarnings(
        EarningsContext memory ctx
    ) public returns (
        uint128 newCumFees0, uint128 newCumFees1, uint128 newCumRewards,
        uint256 remFees0, uint256 remFees1
    ) {
        newCumFees0 = ctx.cumulativeFees0;
        newCumFees1 = ctx.cumulativeFees1;
        newCumRewards = ctx.cumulativeRewards;
        remFees0 = ctx.fees0;
        remFees1 = ctx.fees1;

        // Process staking rewards (AERO/CAKE)
        if (ctx.rewardsEarned > 0 && address(ctx.rewardAdapter) != address(0)) {
            newCumRewards = SnuggleLogic.saturatingAdd128(newCumRewards, ctx.rewardsEarned);
            address rewardTokenAddr = ctx.rewardAdapter.rewardToken();
            uint256 remRewards = distributeRewardPerformanceFee(
                ctx.tokenId, rewardTokenAddr, ctx.rewardsEarned, ctx.posOwner,
                ctx.isExempt, ctx.performanceFeeBps, ctx.referralFeeBps,
                ctx.referrerAddr, ctx.treasury
            );
            if (remRewards > 0) {
                // V32-02 (internal V32): wrap the user's reward-remainder transfer. The reward token
                // (AERO/CAKE/...) is a DIFFERENT token from the position's principal (token0/token1);
                // this runs during withdraw BEFORE principal removal, so an unwrapped revert here (a
                // reward token that blocklists posOwner or globally freezes) would trap the user's
                // UNRELATED token0/token1 principal. INT-05 was written to prevent exactly this but only
                // covered the protocol's own legs. Forgo the reward (stays in the vault permanently —
                // there is NO ERC20 rescue on the vault, an external one does not fit under EIP-170)
                // rather than trap principal. This is an accepted residual: only the frozen owner's own
                // reward remainder is stranded, never anyone else's principal (V36-06). _tryTransfer
                // (V34-01) is no-return-token safe and never
                // reverts — the token0/token1 fee-remainder legs below use it too (V33-01).
                if (!_tryTransfer(rewardTokenAddr, ctx.posOwner, remRewards)) {
                    emit RewardRemainderSkipped(ctx.tokenId, rewardTokenAddr, remRewards);
                }
            }
            emit StakingRewardsClaimed(ctx.tokenId, ctx.posOwner, rewardTokenAddr, ctx.rewardsEarned);
        }

        // Process trading fees
        if (ctx.fees0 > 0 || ctx.fees1 > 0) {
            newCumFees0 = SnuggleLogic.saturatingAdd128(newCumFees0, ctx.fees0);
            newCumFees1 = SnuggleLogic.saturatingAdd128(newCumFees1, ctx.fees1);
            emit FeesHarvested(ctx.tokenId, ctx.posOwner, ctx.fees0, ctx.fees1);

            if (address(ctx.stakingManager) != address(0)) {
                (remFees0, remFees1) = ctx.stakingManager.distributePerformanceFees(
                    ctx.tokenId, ctx.token0, ctx.token1, ctx.fees0, ctx.fees1, ctx.posOwner
                );
            }
            // V33-01 (internal V33): wrap the token0/token1 fee-remainder transfers too. The earlier
            // comment claimed these could stay unwrapped because they are "the same tokens as the
            // principal, whose collect() reverts anyway" — that is FALSE after range drift: a position
            // above tickUpper holds principal 100% in token1, so the principal collect moves only
            // token1 and SUCCEEDS even for an owner frozen on token0 — but an unwrapped token0
            // fee-remainder (accrued from historical in-range swaps) reverts first and traps the
            // transferable token1 principal. Forgo the un-sendable leg (stays in vault permanently —
            // no ERC20 rescue exists, one does not fit under EIP-170; accepted residual, V36-06)
            // and zero its returned amount so the withdraw event under-reports rather than over-reports.
            // _tryTransfer (V34-01) is no-return-token safe and never reverts.
            if (remFees0 > 0 && !_tryTransfer(ctx.token0, ctx.posOwner, remFees0)) {
                emit FeeRemainderSkipped(ctx.tokenId, ctx.token0, remFees0); remFees0 = 0;
            }
            if (remFees1 > 0 && !_tryTransfer(ctx.token1, ctx.posOwner, remFees1)) {
                emit FeeRemainderSkipped(ctx.tokenId, ctx.token1, remFees1); remFees1 = 0;
            }
        }
    }

    // ═══════════════════════════════════════════════════════════════════════════
    // FEE DISTRIBUTION
    // ═══════════════════════════════════════════════════════════════════════════

    /// @notice Distribute performance fee on a single reward token (AERO/CAKE)
    /// @dev Public so it can be called directly from vault for withdraw/claim, or internally during rebalance
    /// @param tokenId Position token ID for event
    /// @param rewardTokenAddr The reward token address
    /// @param amount Total reward amount in vault
    /// @param posOwner Position owner
    /// @param isExempt Whether user is fee-exempt
    /// @param performanceFeeBps_ Performance fee in bps
    /// @param referralFeeBps_ Referral fee in bps
    /// @param referrerAddr Referrer address (address(0) if none)
    /// @param treasury_ Treasury address
    /// @return remaining Amount after performance fee
    function distributeRewardPerformanceFee(
        uint256 tokenId,
        address rewardTokenAddr,
        uint256 amount,
        address posOwner,
        bool isExempt,
        uint256 performanceFeeBps_,
        uint256 referralFeeBps_,
        address referrerAddr,
        address treasury_
    ) public returns (uint256 remaining) {
        if (amount == 0 || isExempt) return amount;

        uint256 fee = (amount * performanceFeeBps_) / BPS_DENOMINATOR;
        if (fee == 0) return amount;

        uint256 treasuryAmount = fee;
        uint256 referralAmount;

        if (referrerAddr != address(0) && referralFeeBps_ > 0) {
            referralAmount = (amount * referralFeeBps_) / BPS_DENOMINATOR;
            if (referralAmount > fee) referralAmount = fee;
            treasuryAmount = fee - referralAmount;
            if (referralAmount > 0) {
                // V14-L-02: best-effort referrer transfer with treasury fallback.
                // V34-01: use _tryTransfer (low-level, no-return-token safe, never reverts) instead of
                // `try transfer() returns (bool)` — the latter does NOT catch the empty-returndata decode
                // revert for a USDT-class reward token (proven), which would trap principal. Both the
                // referrer leg AND the treasury fallback are best-effort so neither can trap.
                if (!_tryTransfer(rewardTokenAddr, referrerAddr, referralAmount)) {
                    if (!_tryTransfer(rewardTokenAddr, treasury_, referralAmount)) {
                        emit TreasuryFeeSkipped(tokenId, rewardTokenAddr, referralAmount);
                    }
                    emit ReferralPaymentFailed(referrerAddr, rewardTokenAddr, referralAmount);
                }
            }
        }

        if (treasuryAmount > 0) {
            // INT-05: forgo the treasury leg on failure so a frozen/blocklisting reward token cannot
            // revert the whole withdraw and trap principal (this runs before principal removal).
            // V34-01: via _tryTransfer (no-return-token safe, never reverts).
            if (!_tryTransfer(rewardTokenAddr, treasury_, treasuryAmount)) {
                emit TreasuryFeeSkipped(tokenId, rewardTokenAddr, treasuryAmount);
            }
        }

        emit PerformanceFeeCollected(tokenId, rewardTokenAddr, fee, treasuryAmount, referralAmount);
        remaining = amount - fee;
    }

    /// @notice manualSnuggle's gate: the pool must be active (the kill
    ///         switch covers the owner's own rebalance too) and the position
    ///         out of range by the TWAP. Lives here so the vault, at its
    ///         EIP-170 ceiling, spends no bytes on it.
    function manualGate(UserPosition storage pos, PoolConfig memory pc, uint32 twapInterval) public view {
        if (!pc.active) revert PoolInactive();
        int24 t = pc.positionAdapter.getTWAPTick(pc.pool, twapInterval);
        if (!(t < pos.currentTickLower || t >= pos.currentTickUpper)) revert PositionInRange();
    }

    /// @notice Keeper action gate machine (EIP-170: moved verbatim from vault.executeKeeperAction).
    /// @dev Delegatecalled — `pos` is a storage pointer into the vault's `positions` mapping, so the
    ///      tracking writes land on vault storage and events emit from the vault address. The vault
    ///      has already verified: caller is an authorized keeper, the position exists, and
    ///      autoSnuggleEnabled is set. Action semantics (unchanged):
    ///        1 = start out-of-range tracking   (must be out of range, not already tracking)
    ///        2 = rebalance                     (tracked + rebalanceDelay elapsed) -> returns true;
    ///            the vault runs _executeSnuggle itself (needs vault-internal stake plumbing)
    ///        3 = reset tracking                (back in range, MIN_OOR_TRACKING_INTERVAL elapsed)
    /// @return doSnuggle True only for a fully-validated action 2.
    function keeperAction(
        UserPosition storage pos,
        PoolConfig memory poolConfig,
        uint8 actionType,
        uint32 twapInterval
    ) public returns (bool doSnuggle) {
        // removePool is the per-pool kill switch: it stopped deposits, stake
        // repairs and adds, but not the keeper — a hostile pool (a pool-keyed
        // tax switched on) kept being rebalanced through, both legs taxed,
        // on the user's gas (gate-2 review 2026-09-07). Withdraw is untouched.
        if (!poolConfig.active) revert PoolInactive();
        int24 currentTick = poolConfig.positionAdapter.getTWAPTick(poolConfig.pool, twapInterval);
        bool isOutOfRange = currentTick < pos.currentTickLower || currentTick >= pos.currentTickUpper;

        if (actionType == 1) {
            if (!isOutOfRange) revert PositionInRange();
            if (pos.outOfRangeSince != 0) revert AlreadyTracking();
            pos.outOfRangeSince = uint64(block.timestamp);
            emit OutOfRangeStatusUpdated(pos.tokenId, true, block.timestamp);
        } else if (actionType == 2) {
            if (!isOutOfRange) revert PositionInRange();
            if (pos.outOfRangeSince == 0) revert OutOfRangeNotTracked();
            if (block.timestamp < pos.outOfRangeSince + pos.rebalanceDelay) revert DelayNotMet();
            doSnuggle = true;
        } else if (actionType == 3) {
            if (isOutOfRange) revert StillOutOfRange();
            if (pos.outOfRangeSince > 0 && block.timestamp < pos.outOfRangeSince + MIN_OOR_TRACKING_INTERVAL) {
                revert TooSoonToResetTracking();
            }
            pos.outOfRangeSince = 0;
            emit OutOfRangeStatusUpdated(pos.tokenId, false, 0);
        } else {
            revert InvalidActionType();
        }
    }

    // ═══════════════════════════════════════════════════════════════════════
    // INCREASE LIQUIDITY (add to an existing position)
    // ═══════════════════════════════════════════════════════════════════════

    struct IncreaseParams {
        uint256 tokenId;
        uint256 amount0Desired;
        uint256 amount1Desired;
        uint32 twapInterval;
        uint256 deadline;
    }

    /// @dev The vault-side settings the earnings split needs, as one struct.
    ///      The vault has no bytecode to spare for unpacking these field by
    ///      field at the call site.
    struct FeeConfig {
        StakingManager stakingManager;
        uint256 performanceFeeBps;
        uint256 referralFeeBps;
        address referrerAddr;
        address treasury;
        bool isExempt;
    }

    /// @notice Add funds to an existing position, gauge round-trip included.
    /// @dev Runs as a delegatecall from the vault, so `address(this)` is the
    ///      vault throughout: tokens land there, approvals are the vault's, and
    ///      the gauge sees its usual counterparty.
    ///
    ///      A staked position's NFT is held by the gauge, so it has to come back
    ///      before liquidity can be added. Unstaking also sweeps pending rewards
    ///      and fees into the vault, so they are split and paid out on the way
    ///      through — otherwise adding funds would be a performance-fee-free
    ///      harvest, and repeated dust calls would be a way to avoid the fee.
    function executeIncrease(
        UserPosition storage pos,
        PoolConfig storage pc,
        IncreaseParams memory p,
        FeeConfig memory fc,
        address funder,
        address owner
    ) public returns (uint128 liquidity, uint256 used0, uint256 used1) {
        // checks live here rather than in the wrapper: the vault has no
        // bytecode to spare and the library has 9KB of it
        if (owner != funder) revert NotOwner();
        if (block.timestamp > p.deadline) revert Expired();
        // L-1: removePool sets active=false as a kill switch. deposit honours
        // it; adding to an existing position must too, or a pool delisted for a
        // compromised adapter still accepts fresh money.
        if (!pc.active) revert PoolInactive();

        // M-2: the real protection for an off-ratio add. Same guard, same
        // bounds as the two-sided deposit path — refuse to add into a pool
        // whose spot has been pushed away from its TWAP.
        {
            int24 twapTick = pc.positionAdapter.getTWAPTick(pc.pool, p.twapInterval);
            int24 spotTick = pc.positionAdapter.getCurrentTick(pc.pool);
            int24 div = twapTick > spotTick ? twapTick - spotTick : spotTick - twapTick;
            int24 maxDiv = pc.tickSpacing * 10;
            if (maxDiv > MAX_TWAP_SPOT_DIVERGENCE_TICKS) maxDiv = MAX_TWAP_SPOT_DIVERGENCE_TICKS;
            if (div > maxDiv) revert TWAPDivergence();
        }
        // H-1: `funder` pays and is refunded; `owner` receives the earnings the
        // unstake releases. One parameter doing both jobs meant a wrapper that
        // let anyone top up someone else's position would hand the topper-up
        // the owner's accrued emissions. Separate them so that cannot be
        // mis-wired, whatever the wrapper decides to allow.
        bool wasStaked = address(pc.rewardAdapter) != address(0)
            && pc.rewardAdapter.isStaked(p.tokenId);

        uint256 earned;
        uint256 f0;
        uint256 f1;
        if (wasStaked) {
            // pulls the NFT back from the gauge and sweeps rewards + fees here
            (earned, f0, f1) = fc.stakingManager.tryUnstake(
                p.tokenId, pc.rewardAdapter, pc.pool, address(this));
        }
        // Split and pay out whatever that released, even when it is zero: the
        // cumulative trackers have to stay truthful either way.
        (pos.cumulativeFees0, pos.cumulativeFees1, pos.cumulativeRewards, ,) =
            processAllEarnings(EarningsContext({
            tokenId: p.tokenId, posOwner: owner,
            token0: pc.token0, token1: pc.token1,
            rewardsEarned: earned, fees0: f0, fees1: f1,
            rewardAdapter: pc.rewardAdapter, stakingManager: fc.stakingManager,
            performanceFeeBps: fc.performanceFeeBps, referralFeeBps: fc.referralFeeBps,
            referrerAddr: fc.referrerAddr, treasury: fc.treasury,
            isExempt: fc.isExempt,
            cumulativeFees0: pos.cumulativeFees0,
            cumulativeFees1: pos.cumulativeFees1,
            cumulativeRewards: pos.cumulativeRewards
        }));

        address nfpm = pc.positionAdapter.positionManager();

        // Trust balance deltas over requested amounts: this chain has
        // fee-on-transfer tokens, and the manager must be approved for what
        // actually arrived rather than what was asked for.
        uint256 have0 = _pullExact(pc.token0, funder, p.amount0Desired);
        uint256 have1 = _pullExact(pc.token1, funder, p.amount1Desired);

        if (have0 > 0) IERC20(pc.token0).forceApprove(nfpm, have0);
        if (have1 > 0) IERC20(pc.token1).forceApprove(nfpm, have1);

        (liquidity, used0, used1) = INFPMIncrease(nfpm).increaseLiquidity(
            INFPMIncrease.IncreaseLiquidityParams({
                tokenId: p.tokenId,
                amount0Desired: have0,
                amount1Desired: have1,
                // INT-07: zero, deliberately, and for the same reason two-sided
                // mints pass zero — the band takes the ratio it needs and
                // refunds the rest, so a minimum on both sides is unsatisfiable.
                // Manipulation is guarded above by TWAP/spot divergence instead.
                amount0Min: 0,
                amount1Min: 0,
                deadline: p.deadline
            }));

        // never leave an allowance standing to the position manager
        if (have0 > 0) IERC20(pc.token0).forceApprove(nfpm, 0);
        if (have1 > 0) IERC20(pc.token1).forceApprove(nfpm, 0);

        // the band rarely consumes both sides exactly; return the remainder
        if (have0 > used0) IERC20(pc.token0).safeTransfer(funder, have0 - used0);
        if (have1 > used1) IERC20(pc.token1).safeTransfer(funder, have1 - used1);

        if (wasStaked) {
            fc.stakingManager.tryStake(
                p.tokenId, pc.rewardAdapter, pc.positionAdapter, pc.pool);
            // M-1: tryStake swallows failures. A position that went in staked
            // must come out staked — otherwise adding funds silently stops the
            // position earning emissions, with nothing to tell the user. That
            // is the failure that already cost this product a live position;
            // make the whole operation atomic instead of tolerating it.
            if (!pc.rewardAdapter.isStaked(p.tokenId)) revert RestakeFailed();
        }
        emit LiquidityIncreased(p.tokenId, owner, liquidity, used0, used1);
    }

    /// @dev transferFrom, then report what actually arrived.
    function _pullExact(address token, address from, uint256 amount)
        private returns (uint256 got)
    {
        if (amount == 0) return 0;
        uint256 before = IERC20(token).balanceOf(address(this));
        IERC20(token).safeTransferFrom(from, address(this), amount);
        got = IERC20(token).balanceOf(address(this)) - before;
    }




    /// @notice Put a position back in its pool's gauge.
    /// @dev Deposits stake automatically, but inside a try/catch that can lose
    ///      the stake to an out-of-gas without failing the deposit — leaving a
    ///      position earning fees but no emissions, and unrepairable, since
    ///      manualSnuggle reverts while in range. This is the repair. It refuses
    ///      to report success on a stake that did not take, because a silent
    ///      no-op is how the original bug stayed hidden.
    function executeStake(
        UserPosition storage pos,
        PoolConfig storage pc,
        StakingManager sm,
        uint256 tokenId,
        address admin
    ) public {
        if (pos.owner == address(0)) revert NoSuchPosition();
        // The owner, or the operator on their behalf. Not anyone.
        //
        // Open access looked harmless — staking only adds emissions — but
        // harvest() reverts UseClaimStakingRewards on a staked position, so a
        // stranger could flip an owner's pending harvest into a different
        // failure at will. StakingManager.stakePosition had already reached
        // that conclusion and gated on the owner (V17-L-01, "to prevent
        // unwanted re-staking").
        //
        // Owner-ONLY is wrong too, though: this function exists to repair
        // positions a deposit left unstaked, and a user who never notices
        // cannot repair what they do not know about. The operator has to be
        // able to fix it for them.
        if (pos.owner != msg.sender && msg.sender != admin) revert NotOwner();
        if (!pc.active) revert PoolInactive();
        if (address(pc.rewardAdapter) == address(0)) revert NoGauge();
        if (pc.rewardAdapter.isStaked(tokenId)) revert AlreadyInGauge();
        sm.tryStake(tokenId, pc.rewardAdapter, pc.positionAdapter, pc.pool);
        if (!pc.rewardAdapter.isStaked(tokenId)) revert RestakeFailed();
        emit PositionStakedManually(tokenId, msg.sender);
    }

}
