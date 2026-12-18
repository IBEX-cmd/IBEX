// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "../PositionBase.sol";
import "../libraries/LibShapes.sol";
import "../libraries/LibMulDiv.sol";
import "../libraries/LibSqrtPrice.sol";
import "../libraries/LibStopPrice.sol";
import { PoolKey } from "../../interfaces/IUniswapV4.sol";
import "../../libraries/SnuggleRebalanceLib.sol";
import "../../StakingManager.sol";

/// What KeeperFacet calls on the diamond itself for a shape.
interface IShapeKeeper {
    function rebalanceGroup(uint256 positionId, bool isManual) external;
    function closeLimit(uint256 positionId) external;
    function stopPosition(uint256 positionId) external;
    function groupUnchanged(uint256 positionId) external view returns (bool);
}

/// IbexZap (src/IbexZap.sol): sells `swapAmount` of tokenIn through an allowlisted router
/// and sweeps both tokens back to the caller; reverts Undersold below minOut.
interface IIbexZapS {
    function zap(address tokenIn, address tokenOut, uint256 amountIn, uint256 swapAmount, uint8 kind, address router,
        int24 spacingOrFee, uint256 minOut, uint256 deadline) external returns (uint256 keptIn, uint256 gotOut);
}

/// IbexZapV4 (src/v4/IbexZapV4.sol): sells `swapAmount` in the one V4 pool `key` names, all or nothing,
/// and pays both tokens back to the caller; reverts Undersold below minOut.
interface IIbexZapV4S {
    function zap(PoolKey calldata key, bool zeroForOne, uint256 amountIn, uint256 swapAmount, uint256 minOut,
        uint160 sqrtPriceLimitX96, uint256 deadline) external returns (uint256 keptIn, uint256 gotOut);
}
/// A V4 position adapter's register: the pool behind the vault's `fee` for it.
interface IV4KeysS { function keys(uint24 index) external view returns (PoolKey memory); }

/// @notice The shape half of the keeper plane: the group re-mint for curve and bid-ask
///         positions and the close of a filled or expired limit order. Only the diamond
///         itself may call in (KeeperFacet dispatches here after its own gates, inside
///         its reentrancy guard), so these carry no guards of their own.
contract ShapeKeeperFacet is PositionBase {
    using SafeERC20 for IERC20;

    int24 internal constant MAX_TWAP_SPOT_DIVERGENCE_TICKS = 1000;   // = SnuggleRebalanceLib's
    uint256 internal constant Q96 = 2 ** 96;
    /// A curve is re-minted CENTRED only while the smaller token is worth at least this
    /// share of the group; below it the shells go one-sided on the larger token and the
    /// smaller rides in a tail (a centred shell fed 1 % of one token mints ~nothing).
    uint256 internal constant CENTRED_MIN_BPS = 1000;
    /// Below this share of the group's value a token is dust: refunded, never minted
    /// (a tail or flank of dust would mint zero liquidity and revert the rebalance).
    uint256 internal constant DUST_BPS = 100;
    uint8 internal constant MAX_TAILS = 2;

    /// Everything a group re-mint reads once: the two ticks, the sqrt price, what the
    /// unwind produced and its worth in token1.
    struct Ctx { int24 twap; int24 spot; uint160 sqrtP; uint256 tot0; uint256 tot1; uint256 totV; bool spotInBand; }
    event DustSkipped(uint256 indexed positionId, address indexed token, uint256 amount);

    error NotALimit();
    error NotFilled();          // action 4 on an order that is neither fully crossed (with closeOnFill) nor expired
    error NoStop();             // action 5 on a position without a stop
    error StopNotReached();     // action 5 before every price the stop is judged by is past it (LibStopPrice)
    error StopShapeUnsupported();   // a curve or bid-ask carries no stop (setStop refuses one too)
    error StopNotConfigured();  // no zap or no route for this venue: the cut's init sets them
    error TWAPSpotDivergence();
    error PriceUnavailable();   // the pool's slot0 did not answer

    event ShapeRebalanced(uint256 indexed positionId, address indexed owner, uint256[] oldTokenIds, uint256[] newTokenIds,
        bool wasManual, uint32 totalRebalances);
    event LimitClosed(uint256 indexed positionId, address indexed owner, uint256 amount0, uint256 amount1, bool expired);
    /// The stop fired: `sold` of the token the stop guarded went through the zap for `got` of the
    /// other token; `kept` of it came back unsold (a fee-on-transfer shortfall only); `other` is
    /// what the position already held of the other token (a partial fill, the far side of a
    /// band). All to the owner. Limit orders and spot bands alike (cut #5; `LimitStopped` before).
    event PositionStopped(uint256 indexed positionId, address indexed owner, address tokenSold, uint256 sold, uint256 got,
        uint256 kept, uint256 other);

    /// @dev KeeperFacet has already checked: position exists, pool active, the caller's
    ///      right (keeper with autoSnuggle, or the owner), the band state and the delay.
    function rebalanceGroup(uint256 positionId, bool isManual) external onlySelf {
        Position storage pos = s.positions[positionId];
        PoolConfig memory pc = s.approvedPools[pos.poolId];
        _rebalanceGroup(positionId, pos, pc, isManual);
    }

    /// @dev KeeperFacet has already checked: position exists, pool active, keeper caller.
    function closeLimit(uint256 positionId) external onlySelf {
        Position storage pos = s.positions[positionId];
        PoolConfig memory pc = s.approvedPools[pos.poolId];
        _closeLimit(positionId, pos, pc);
    }

    /// @dev Same gates as closeLimit; the stop's own condition is checked inside. A limit order
    ///      or a spot band (the "panic sell"), both one range.
    function stopPosition(uint256 positionId) external onlySelf {
        Position storage pos = s.positions[positionId];
        PoolConfig memory pc = s.approvedPools[pos.poolId];
        _stopPosition(positionId, pos, pc);
    }

    /// @notice Would re-minting this group today reproduce the ranges it already holds?
    ///         Geometry only (what each range holds follows from where it sits against
    ///         spot), so KeeperFacet refuses to start tracking such a group, lets a
    ///         tracked one drop its tracking, and the keeper reads the answer directly
    ///         (a plain view: nothing to protect) instead of preflighting a revert.
    function groupUnchanged(uint256 positionId) external view returns (bool) {
        Position storage pos = s.positions[positionId];
        PoolConfig memory pc = s.approvedPools[pos.poolId];
        int24 twap = pc.positionAdapter.getTWAPTick(pc.pool, s.twapInterval);
        int24 spot = pc.positionAdapter.getCurrentTick(pc.pool);
        return _sameAsPlan(pos, pc, twap, spot);
    }

    // ---------- shapes: the group re-mint ----------

    /// Unstake and collect every range, pay the earnings out (net of the performance fee —
    /// a group rebalance never compounds), pull the principal back into the vault, burn the
    /// old NFTs, mint the shape again at today's price on what is held, park what the shape
    /// cannot take in a tail against the price, stake every new NFT. Only dust (< DUST_BPS
    /// of the group's value) goes back to the owner.
    function _rebalanceGroup(uint256 positionId, Position storage pos, PoolConfig memory pc, bool isManual) internal {
        Ctx memory c;
        (c.twap, c.spot) = _ticks(pc);
        if (_sameAsPlan(pos, pc, c.twap, c.spot)) revert RangeUnchanged();
        uint256 n = pos.ranges.length;
        uint8 shells;
        int24 bandLo = pos.ranges[0].lower; int24 bandHi = pos.ranges[0].upper;
        for (uint256 i = 0; i < n; i++) if (pos.ranges[i].weightBps != 0) { shells++; if (pos.strategy == Strategy.BidAsk) bandHi = pos.ranges[i].upper; }
        c.spotInBand = !(c.spot < bandLo || c.spot >= bandHi);
        uint256[] memory oldIds = new uint256[](n);
        (c.tot0, c.tot1) = _unwindRanges(positionId, pos, pc, oldIds);
        delete pos.ranges;
        c.sqrtP = _sqrtPrice(pc.pool);
        c.totV = _value0(c.tot0, c.sqrtP) + c.tot1;          // the group's worth, in token1
        if (c.totV == 0) revert ZeroLiquidityMinted();
        LibShapes.Range[] memory r = _groupRanges(pos, pc, shells, c);
        uint256[] memory newIds = new uint256[](r.length + MAX_TAILS);
        (uint256 dust0, uint256 dust1) = _mintGroup(positionId, pc, r, c, newIds);
        uint256 count;
        (dust0, dust1, count) = _mintTails(positionId, pos, pc, dust0, dust1, c, newIds);
        // best effort, as the spot library's remainders: a frozen owner (a blocklisted
        // stable) must not make the group un-keepable over a wei of dust (gate review)
        // the dust is principal leaving for the wallet (a group never compounds: its earnings
        // were paid out in the unwind), so it pays the exit fee; the re-mint itself is free
        dust0 = _exitFee(positionId, pos.owner, pc.active, pc.token0, dust0);
        dust1 = _exitFee(positionId, pos.owner, pc.active, pc.token1, dust1);
        if (dust0 > 0 && !_tryTransfer(pc.token0, pos.owner, dust0)) emit DustSkipped(positionId, pc.token0, dust0);
        if (dust1 > 0 && !_tryTransfer(pc.token1, pos.owner, dust1)) emit DustSkipped(positionId, pc.token1, dust1);
        assembly { mstore(newIds, count) }   // trim to the ranges actually minted
        pos.outOfRangeSince = 0;
        pos.totalRebalances += 1;
        pos.lastRebalanceTime = uint32(block.timestamp);
        emit ShapeRebalanced(positionId, pos.owner, oldIds, newIds, isManual, pos.totalRebalances);
    }

    /// TWAP and spot, bounded against each other as the spot library bounds them.
    function _ticks(PoolConfig memory pc) internal view returns (int24 twap, int24 spot) {
        twap = pc.positionAdapter.getTWAPTick(pc.pool, s.twapInterval);
        spot = pc.positionAdapter.getCurrentTick(pc.pool);
        int24 div = twap > spot ? twap - spot : spot - twap;
        int24 maxDiv = pc.tickSpacing * 10;
        if (maxDiv > MAX_TWAP_SPOT_DIVERGENCE_TICKS) maxDiv = MAX_TWAP_SPOT_DIVERGENCE_TICKS;
        if (div > maxDiv) revert TWAPSpotDivergence();
    }

    /// slot0's first word on either pool family (Slipstream returns 6 fields, Uniswap 7).
    function _sqrtPrice(address pool) internal view returns (uint160 sqrtP) {
        (bool ok, bytes memory ret) = pool.staticcall(abi.encodeWithSignature("slot0()"));
        if (!ok || ret.length < 64) revert PriceUnavailable();
        sqrtP = uint160(uint256(bytes32(ret)));
        if (sqrtP == 0) revert PriceUnavailable();
    }

    /// token0's worth in token1 at the sqrt price (Q96): a · P, P = sqrtP² / 2¹⁹².
    function _value0(uint256 a0, uint160 sqrtP) internal pure returns (uint256) {
        return LibMulDiv.mulDiv(LibMulDiv.mulDiv(a0, sqrtP, Q96), sqrtP, Q96);
    }

    /// True when every SHAPE range sits on one side of spot, the one-sided re-mint from
    /// today's ticks lands exactly where those ranges already are, and every tail sits
    /// where today's tail for its side would go. A shape range holding spot makes the
    /// re-mint a re-cut (centred, or re-split); a tail on the shells' own side is
    /// absorbed by the re-mint; either is a change, never a repeat.
    function _sameAsPlan(Position storage pos, PoolConfig memory pc, int24 twap, int24 spot) internal view returns (bool) {
        uint256 n = pos.ranges.length;
        bool allAbove = true; bool allBelow = true; bool tailAbove; bool tailBelow;
        uint8 shells; uint256 tails;
        for (uint256 i = 0; i < n; i++) {
            RangeSlot storage rs = pos.ranges[i];
            if (rs.weightBps == 0) {
                tails++;
                bool above = rs.lower > spot;
                LibShapes.Range memory t = _tail(pos, pc, above ? LibShapes.Side.Sell : LibShapes.Side.Buy, twap, spot);
                if (t.lower != rs.lower || t.upper != rs.upper) return false;   // moved, or the price got into it
                if (above) tailAbove = true; else tailBelow = true;
                continue;
            }
            shells++;
            if (rs.lower <= spot) allAbove = false;
            if (rs.upper > spot) allBelow = false;
        }
        if (!(allAbove || allBelow)) return false;
        if ((allAbove && tailAbove) || (allBelow && tailBelow)) return false;   // a tail on the shells' side gets absorbed
        LibShapes.Range[] memory plan = _oneSided(pos, pc, shells, allAbove ? LibShapes.Side.Sell : LibShapes.Side.Buy, twap, spot);
        if (plan.length + tails != n) return false;
        for (uint256 i = 0; i < plan.length; i++) {   // shape ranges come first, tails after
            if (plan[i].lower != pos.ranges[i].lower || plan[i].upper != pos.ranges[i].upper) return false;
        }
        return true;
    }

    /// The shape snuggled against the price on one side: the curve's shells stacked on
    /// the held token's side, or the one flank of a bid-ask.
    function _oneSided(Position storage pos, PoolConfig memory pc, uint8 shells, LibShapes.Side side, int24 twap, int24 spot)
        internal view returns (LibShapes.Range[] memory)
    {
        int24 w = int24(uint24(pos.rangeWidthBps)) / pc.tickSpacing;   // the core / flank width, in spacings
        // placed against the CONSERVATIVE tick: a sell above the higher of the two, a buy below the lower
        int24 at = side == LibShapes.Side.Sell ? (twap > spot ? twap : spot) : (twap < spot ? twap : spot);
        if (pos.strategy == Strategy.Curve) return LibShapes.curveOneSided(at, pc.tickSpacing, w, shells, side);
        return LibShapes.limit(at, pc.tickSpacing, w, side);
    }

    /// Legs 1-3 of a group rebalance: fees and rewards out (owner, net of the fee), the
    /// principal back into the vault, the old NFTs burnt and unregistered.
    function _unwindRanges(uint256 positionId, Position storage pos, PoolConfig memory pc, uint256[] memory oldIds)
        internal returns (uint256 tot0, uint256 tot1)
    {
        uint256 rewards; uint256 fees0; uint256 fees1;
        uint256 n = oldIds.length;
        IRewardAdapter via = _rewardsVia(pc, pos);   // before the unstakes clear the notes (gate 2 M-1)
        for (uint256 i = 0; i < n; i++) {
            uint256 tid = pos.ranges[i].tokenId;
            oldIds[i] = tid;
            (uint256 rw, uint256 f0, uint256 f1) = _unstake(pc, pos.ranges[i].manager, tid);
            rewards += rw; fees0 += f0; fees1 += f1;
            (uint256 c0, uint256 c1) = _collectHere(pc, tid);
            fees0 += c0; fees1 += c1;
        }
        (pos.cumulativeFees0, pos.cumulativeFees1, pos.cumulativeRewards,,) =
            SnuggleRebalanceLib.processAllEarnings(_earnings(positionId, pos, pc, via, rewards, fees0, fees1));
        for (uint256 i = 0; i < n; i++) {
            uint256 tid = oldIds[i];
            (,,,,, uint128 liq) = pc.positionAdapter.getPosition(tid);
            if (liq > 0) {
                pc.positionAdapter.decreaseLiquidity(tid, liq, 0, 0, block.timestamp + 1 hours);
                (uint256 a0, uint256 a1) = _collectHere(pc, tid);
                tot0 += a0; tot1 += a1;
            }
            delete s.nftToPosition[LibAppStorage.nftKey(pos.ranges[i].manager, tid)];
            if (s.tokenToPosition[tid] == positionId) delete s.tokenToPosition[tid];
            pc.positionAdapter.burn(tid);
        }
    }

    /// The group's new ranges at today's price, on what it holds — judged by VALUE at
    /// the spot price, because a few wei of the other token is not "both tokens".
    function _groupRanges(Position storage pos, PoolConfig memory pc, uint8 shells, Ctx memory c)
        internal view returns (LibShapes.Range[] memory r)
    {
        uint256 v0 = _value0(c.tot0, c.sqrtP);
        int24 w = int24(uint24(pos.rangeWidthBps)) / pc.tickSpacing;
        if (pos.strategy == Strategy.Curve) {
            bool both = v0 * LibShapes.BPS >= c.totV * CENTRED_MIN_BPS && c.tot1 * LibShapes.BPS >= c.totV * CENTRED_MIN_BPS;
            if (both) {
                r = LibShapes.curve(c.twap, pc.tickSpacing, w, shells);
                if (!(c.spot < r[0].lower || c.spot >= r[0].upper)) return r;   // centred, both tokens, spot in the core
                revert TWAPSpotDivergence();   // TWAP and spot disagree on where the core goes: try again later
            }
            // one token (or nearly): the shells hug the price on its side; the other rides in a
            // tail. Not while the band still holds the price (only remint reaches this with
            // spot inside): that would yank the shells off a price that had just reached them
            if (c.spotInBand) revert PositionInRange();
            return _oneSided(pos, pc, shells, v0 >= c.tot1 ? LibShapes.Side.Sell : LibShapes.Side.Buy, c.twap, c.spot);
        }
        // bid-ask: a flank for each token worth holding (both, or the one the fill left)
        bool has0 = v0 * LibShapes.BPS >= c.totV * DUST_BPS;
        bool has1 = c.tot1 * LibShapes.BPS >= c.totV * DUST_BPS;
        uint256 count = (has1 ? 1 : 0) + (has0 ? 1 : 0);
        if (count == 1 && c.spotInBand) revert PositionInRange();   // same rule for a flank being filled
        r = new LibShapes.Range[](count);
        uint256 i;
        if (has1) { r[i] = _oneSided(pos, pc, 0, LibShapes.Side.Buy, c.twap, c.spot)[0]; r[i].weightBps = count == 2 ? LibShapes.BPS / 2 : LibShapes.BPS; i++; }
        if (has0) { r[i] = _oneSided(pos, pc, 0, LibShapes.Side.Sell, c.twap, c.spot)[0]; r[i].weightBps = count == 2 ? LibShapes.BPS - LibShapes.BPS / 2 : LibShapes.BPS; }
    }

    /// What the shape could not take: a token worth at least DUST_BPS of the group goes
    /// into a one-sided range of the core width against the price on its own side (weight
    /// 0 marks it a tail); dust stays as the returned remainder for the caller to refund.
    function _mintTails(uint256 positionId, Position storage pos, PoolConfig memory pc, uint256 left0, uint256 left1,
        Ctx memory c, uint256[] memory newIds) internal returns (uint256 dust0, uint256 dust1, uint256 count)
    {
        dust0 = left0; dust1 = left1; count = newIds.length - MAX_TAILS;
        if (left0 > 0 && _value0(left0, c.sqrtP) * LibShapes.BPS >= c.totV * DUST_BPS) {
            LibShapes.Range memory t = _tail(pos, pc, LibShapes.Side.Sell, c.twap, c.spot);
            (uint256 tid, uint256 u0,) = _mintOne(positionId, pc, t.lower, t.upper, 0, left0, 0);
            newIds[count++] = tid; dust0 = left0 - u0;
        }
        if (left1 > 0 && left1 * LibShapes.BPS >= c.totV * DUST_BPS) {
            LibShapes.Range memory t = _tail(pos, pc, LibShapes.Side.Buy, c.twap, c.spot);
            (uint256 tid,, uint256 u1) = _mintOne(positionId, pc, t.lower, t.upper, 0, 0, left1);
            newIds[count++] = tid; dust1 = left1 - u1;
        }
    }

    /// The tail's geometry: one range of the core width against the price on `side`
    /// (a limit's placement, whatever the strategy).
    function _tail(Position storage pos, PoolConfig memory pc, LibShapes.Side side, int24 twap, int24 spot)
        internal view returns (LibShapes.Range memory)
    {
        int24 w = int24(uint24(pos.rangeWidthBps)) / pc.tickSpacing;
        int24 at = side == LibShapes.Side.Sell ? (twap > spot ? twap : spot) : (twap < spot ? twap : spot);
        return LibShapes.limit(at, pc.tickSpacing, w, side)[0];
    }

    /// Mint the group's ranges from the held amounts. A range entirely above spot takes
    /// token0, entirely below takes token1, one holding spot takes both; each token is
    /// split by weight among the ranges that need it, the last of them taking the
    /// rounding remainder. Registered and staked like a deposit.
    /// @return left0 left1 what the shape did not take (the caller parks or refunds it)
    function _mintGroup(uint256 positionId, PoolConfig memory pc, LibShapes.Range[] memory r,
        Ctx memory c, uint256[] memory newIds) internal returns (uint256 left0, uint256 left1)
    {
        (uint256[] memory a0s, uint256[] memory a1s) = _allocate(r, c);
        left0 = c.tot0; left1 = c.tot1;
        for (uint256 i = 0; i < r.length; i++) {
            (uint256 tid, uint256 u0, uint256 u1) = _mintOne(positionId, pc, r[i].lower, r[i].upper, r[i].weightBps, a0s[i], a1s[i]);
            left0 -= u0; left1 -= u1;
            newIds[i] = tid;
        }
    }

    /// Each token split by weight among the ranges that need it; the last of them takes
    /// the rounding remainder.
    function _allocate(LibShapes.Range[] memory r, Ctx memory c) internal pure returns (uint256[] memory a0s, uint256[] memory a1s) {
        uint256 n = r.length;
        a0s = new uint256[](n); a1s = new uint256[](n);
        uint256 w0; uint256 w1; uint256 last0 = type(uint256).max; uint256 last1 = type(uint256).max;
        for (uint256 i = 0; i < n; i++) {
            if (r[i].upper > c.spot) { w0 += r[i].weightBps; last0 = i; }    // some of the range sits above spot
            if (r[i].lower <= c.spot) { w1 += r[i].weightBps; last1 = i; }   // some of it sits at or below spot
        }
        uint256 sum0; uint256 sum1;
        for (uint256 i = 0; i < n; i++) {
            if (r[i].upper > c.spot && w0 > 0) { a0s[i] = i == last0 ? c.tot0 - sum0 : c.tot0 * r[i].weightBps / w0; sum0 += a0s[i]; }
            if (r[i].lower <= c.spot && w1 > 0) { a1s[i] = i == last1 ? c.tot1 - sum1 : c.tot1 * r[i].weightBps / w1; sum1 += a1s[i]; }
        }
    }

    /// One range: minted to the vault, registered under the pool's manager, staked.
    function _mintOne(uint256 positionId, PoolConfig memory pc, int24 lower, int24 upper,
        uint16 weightBps, uint256 a0, uint256 a1) internal returns (uint256 tid, uint256 u0, uint256 u1)
    {
        uint128 liq;
        (tid, liq, u0, u1) = pc.positionAdapter.mint(
            pc.token0, pc.token1, pc.fee, lower, upper, a0, a1, 0, 0, address(this), block.timestamp + 1 hours);
        if (liq == 0) revert ZeroLiquidityMinted();
        address mgr = pc.positionAdapter.positionManager();
        _addRange(positionId, mgr, tid, lower, upper, weightBps);
        _stakeFor(positionId, pc, mgr, tid);
    }

    /// The earnings pass's inputs (fees and rewards net of the performance fee go to the
    /// owner, the fee to the treasury / referrer), keyed by the position id.
    function _earnings(uint256 positionId, Position storage pos, PoolConfig memory pc, IRewardAdapter via, uint256 rewards, uint256 fees0, uint256 fees1)
        internal view returns (SnuggleRebalanceLib.EarningsContext memory e)
    {
        address owner = pos.owner;
        e.tokenId = positionId; e.posOwner = owner; e.token0 = pc.token0; e.token1 = pc.token1;
        e.rewardsEarned = rewards; e.fees0 = fees0; e.fees1 = fees1;
        e.rewardAdapter = via; e.stakingManager = StakingManager(s.stakingManager);
        e.performanceFeeBps = s.performanceFeeBps; e.referralFeeBps = s.referralFeeBps;
        e.referrerAddr = s.referrer[owner]; e.treasury = s.treasury; e.isExempt = s.feeExempt[owner];
        e.cumulativeFees0 = pos.cumulativeFees0; e.cumulativeFees1 = pos.cumulativeFees1;
        e.cumulativeRewards = pos.cumulativeRewards;
    }

    // ---------- limit orders: close on fill or expiry, to the owner ----------

    function _closeLimit(uint256 positionId, Position storage pos, PoolConfig memory pc) internal {
        if (pos.strategy != Strategy.Limit) revert NotALimit();
        RangeSlot storage rs = pos.ranges[0];
        bool expired = pos.expiry != 0 && block.timestamp > pos.expiry;
        if (!expired) {
            // filled = the whole range crossed by BOTH the TWAP and spot, and the owner asked
            // for the close; a partial fill or a TWAP-only cross is not a fill
            LibShapes.Side side = pos.sellSide ? LibShapes.Side.Sell : LibShapes.Side.Buy;
            LibShapes.Range memory r = LibShapes.Range(rs.lower, rs.upper, rs.weightBps);
            bool filled = pos.closeOnFill
                && LibShapes.crossed(pc.positionAdapter.getTWAPTick(pc.pool, s.twapInterval), r, side)
                && LibShapes.crossed(pc.positionAdapter.getCurrentTick(pc.pool), r, side);
            if (!filled) revert NotFilled();
        }
        address owner = pos.owner;
        uint256 tid = rs.tokenId;
        IRewardAdapter via = _stakedVia(pc, rs.manager, tid);   // before the unstake clears the note (gate 2 M-1)
        (uint256 rewards, uint256 fees0, uint256 fees1) = _unstake(pc, rs.manager, tid);
        (uint256 c0, uint256 c1) = _collectHere(pc, tid);
        fees0 += c0; fees1 += c1;
        uint256 total0; uint256 total1;
        (,,, total0, total1) = SnuggleRebalanceLib.processAllEarnings(_earnings(positionId, pos, pc, via, rewards, fees0, fees1));
        (,,,,, uint128 liq) = pc.positionAdapter.getPosition(tid);
        if (liq > 0) {
            pc.positionAdapter.decreaseLiquidity(tid, liq, 0, 0, block.timestamp + 1 hours);
            // the principal comes here first for the exit fee, then goes to the owner STRICTLY:
            // the keeper chose this moment, not the owner, so a frozen leg must fail the close
            // (the order stays, the owner withdraws when they can receive) rather than park
            // the principal in the diamond (gate review)
            (uint256 a0, uint256 a1) = _collectHere(pc, tid);
            a0 = _exitFee(positionId, owner, pc.active, pc.token0, a0);
            a1 = _exitFee(positionId, owner, pc.active, pc.token1, a1);
            if (a0 > 0) IERC20(pc.token0).safeTransfer(owner, a0);
            if (a1 > 0) IERC20(pc.token1).safeTransfer(owner, a1);
            total0 += a0; total1 += a1;
        }
        uint256[] memory ids = new uint256[](1); ids[0] = tid;
        address[] memory mgrs = new address[](1); mgrs[0] = rs.manager;
        _remove(positionId, owner, mgrs, ids);   // storage before the NFT interaction (CEI)
        pc.positionAdapter.burn(tid);
        emit LimitClosed(positionId, owner, total0, total1, expired);
        emit PositionWithdrawn(positionId, owner, total0, total1, ids);
    }

    // ---------- the stop: close the position and sell what it holds of the guarded token ----------

    /// The one place the vault ever swaps, and only because the owner asked for it on this
    /// position (docs: "IBEX does not swap" — this is the exception the owner sets). The whole
    /// action is atomic: if the pool cannot absorb the sale within the owner's slippage
    /// bound the zap reverts Undersold, nothing changes, and the keeper tries again next cycle.
    /// A limit order or a spot band: one range either way; below the stop a band holds only
    /// token0 (above it only token1), so "sell what it holds" is the whole position.
    function _stopPosition(uint256 positionId, Position storage pos, PoolConfig memory pc) internal {
        if (pos.strategy != Strategy.Limit && pos.strategy != Strategy.Spot) revert StopShapeUnsupported();
        Stop memory st = s.stops[positionId];
        if (st.slippageBps == 0) revert NoStop();
        ZapRoute memory zr = s.zapRoutes[address(pc.positionAdapter)];
        if (s.zap == address(0) || zr.router == address(0)) revert StopNotConfigured();
        (int24 low, int24 high) = LibStopPrice.ends(zr.kind, pc.positionAdapter, pc.pool, pc.token0, pc.token1, s.twapInterval);
        // a limit order's side is the order's own (an entry written before the side was stored
        // reads false); a band's is the bit fixed when its stop was set
        bool sell = pos.strategy == Strategy.Limit ? pos.sellSide : st.sellToken0;
        // every price the pool is judged by must be past the stop: the one that pays the seller MORE (the
        // highest tick for a sell, the lowest for a buy) is the last to get there
        int24 ref = sell ? high : low;
        if (!_pastStop(sell, ref, st.tick)) revert StopNotReached();
        address owner = pos.owner;
        RangeSlot storage rs = pos.ranges[0];
        uint256 tid = rs.tokenId;
        // the earnings pass of _closeLimit: fees and rewards reach the owner (net of the
        // performance fee) INSIDE processAllEarnings — its return values report what it paid
        // and are not balances held here (audit 2026-10-03: counting them in would have made
        // the sale pull more than the diamond holds on every partially filled order)
        IRewardAdapter via = _stakedVia(pc, rs.manager, tid);
        (uint256 rewards, uint256 fees0, uint256 fees1) = _unstake(pc, rs.manager, tid);
        (uint256 c0, uint256 c1) = _collectHere(pc, tid);
        SnuggleRebalanceLib.processAllEarnings(_earnings(positionId, pos, pc, via, rewards, fees0 + c0, fees1 + c1));
        // the principal, collected HERE instead of to the owner: the sale needs it
        uint256 have0; uint256 have1;
        (,,,,, uint128 liq) = pc.positionAdapter.getPosition(tid);
        if (liq > 0) {
            pc.positionAdapter.decreaseLiquidity(tid, liq, 0, 0, block.timestamp + 1 hours);
            (have0, have1) = _collectHere(pc, tid);
        }
        // a sell holds token0, a buy holds token1: that is what gets sold, into the other
        (address tokenIn, address tokenOut) = sell ? (pc.token0, pc.token1) : (pc.token1, pc.token0);
        (uint256 amountIn, uint256 other) = sell ? (have0, have1) : (have1, have0);
        uint256 kept; uint256 got;
        if (amountIn > 0) {
            // the bound is set at that same price: a spot above a lagging TWAP would otherwise
            // leave the gap between them to a sandwich on top of the allowance
            uint256 minOut = _worthAt(ref, sell, amountIn) * (10_000 - st.slippageBps) / 10_000;
            if (zr.kind == LibStopPrice.KIND_V4) {
                (kept, got) = _sellInV4(zr.router, pc, sell, tokenIn, tokenOut, amountIn, minOut);
            } else {
                IERC20(tokenIn).forceApprove(s.zap, amountIn);
                // the zap pulls amountIn, sells it, and sweeps what it holds of BOTH tokens back here
                (kept, got) = IIbexZapS(s.zap).zap(tokenIn, tokenOut, amountIn, amountIn, zr.kind, zr.router,
                    zr.kind == 1 ? pc.tickSpacing : int24(pc.fee), minOut, block.timestamp);
            }
        }
        uint256[] memory ids = new uint256[](1); ids[0] = tid;
        address[] memory mgrs = new address[](1); mgrs[0] = rs.manager;
        _remove(positionId, owner, mgrs, ids);   // storage before the transfers and the NFT interaction (CEI)
        // the exit fee on what the owner is paid, each token; PositionStopped keeps the sale's
        // own figures (before the fee), PositionWithdrawn reports what reached the owner
        uint256 outNet = _exitFee(positionId, owner, pc.active, tokenOut, other + got);
        uint256 keptNet = _exitFee(positionId, owner, pc.active, tokenIn, kept);
        if (outNet > 0) IERC20(tokenOut).safeTransfer(owner, outNet);
        if (keptNet > 0) IERC20(tokenIn).safeTransfer(owner, keptNet);
        pc.positionAdapter.burn(tid);
        // `kept` is the zap's whole balance of the held token after the sale: a stray donation to
        // the zap would make it exceed amountIn, and the sold figure must not underflow on that
        emit PositionStopped(positionId, owner, tokenIn, kept < amountIn ? amountIn - kept : 0, got, kept, other);
        emit PositionWithdrawn(positionId, owner, sell ? keptNet : outNet, sell ? outNet : keptNet, ids);
    }

    /// The stop's sale in the position's own Uniswap V4 pool, through IbexZapV4 (the route's `router`).
    /// What came back is counted here, not taken from the zap's answer. A pool of native ETH is the same
    /// to the vault: WETH on its side, and token0 in both forms, so `sell` is the swap's direction.
    function _sellInV4(address zapV4, PoolConfig memory pc, bool sell, address tokenIn, address tokenOut, uint256 amountIn, uint256 minOut)
        internal returns (uint256 kept, uint256 got)
    {
        uint256 restIn = IERC20(tokenIn).balanceOf(address(this)) - amountIn;
        uint256 beforeOut = IERC20(tokenOut).balanceOf(address(this));
        IERC20(tokenIn).forceApprove(zapV4, amountIn);
        IIbexZapV4S(zapV4).zap(IV4KeysS(address(pc.positionAdapter)).keys(pc.fee), sell, amountIn, amountIn, minOut, 0, block.timestamp);
        kept = IERC20(tokenIn).balanceOf(address(this)) - restIn;
        got = IERC20(tokenOut).balanceOf(address(this)) - beforeOut;
    }

    /// The price has moved away from the order past the stop: below it for a sell (whose
    /// order sits above the price), above it for a buy.
    function _pastStop(bool sellSide, int24 tick, int24 stopTick) internal pure returns (bool) {
        return sellSide ? tick <= stopTick : tick >= stopTick;
    }

    /// What `amountIn` of the held token is worth in the other token at `tick`
    /// (token0 -> token1 for a sell, token1 -> token0 for a buy), before any slippage.
    function _worthAt(int24 tick, bool sell, uint256 amountIn) internal pure returns (uint256) {
        uint256 sqrtP = LibSqrtPrice.sqrtPriceAtTick(tick);
        return sell
            ? LibMulDiv.mulDiv(LibMulDiv.mulDiv(amountIn, sqrtP, Q96), sqrtP, Q96)
            : LibMulDiv.mulDiv(LibMulDiv.mulDiv(amountIn, Q96, sqrtP), Q96, sqrtP);
    }
}
