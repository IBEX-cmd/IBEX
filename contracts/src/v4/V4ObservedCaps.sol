// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "../v2/libraries/LibSqrtPrice.sol";
import "../v2/libraries/LibMulDiv.sol";
import {IPoolObserverMin} from "./V4ObservedPoolFacade.sol";

/// the two views of CuratedPriceReference the caps need
interface IPriceLevel {
    function quote() external view returns (address);
    function observePair(address token0, address token1, uint32[] calldata secondsAgos)
        external view returns (int56[] memory tickCumulatives);
}

/// the vault's listing views `sync` reads (AdminFacet, ListingFacet)
interface IVaultListings {
    function approvedPools(bytes32 poolId) external view returns (address pool, address token0, address token1,
        uint24 fee, int24 tickSpacing, bool active, address positionAdapter, address rewardAdapter);
    function poolIdOf(address positionAdapter, address pool) external view returns (bytes32);
    function poolIdsCount() external view returns (uint256);
    function poolIds(uint256 i) external view returns (bytes32);
}

/// @title V4ObservedCaps
/// @notice The size limits of the third V4 adapter's pools (docs/design_v4_price_observer.md,
///         section 5), kept for that one adapter: UniswapV4ObservedAdapter creates this contract
///         in its own constructor and is the only caller of everything here that writes. It is a
///         contract of its own only because the adapter with it inside would be larger than a
///         contract may be (EIP-170). It holds no tokens.
///
/// The vault has no limit on a position's size, so these pools get a floor and three caps, checked
/// after any add that brings NEW money into a pool (a deposit, a shape's ranges, added funds),
/// never after a rebalance:
/// - MIN_ADD: each add of new money is worth at least 25 dollars, valued as below (owner decision,
///   2026-12-06). Every add of new money walks the pool's ranges for POOL_CAP, so a long list of
///   dust ranges must cost real money (Checker MEDIUM 1 at 94d9507).
/// - POSITION_CAP: the WHOLE value of the range the new money goes into, after the add, both tokens
///   at the observer's median, in the priced token, then in dollars through the price reference's
///   level for it (Auditor MEDIUM 2 at 84a39e6: a band held wholly in the unpriced token counts in
///   full). It is counted per range, the token id (Checker LOW 1 at 923b4ba): the adapter is told no
///   position id, and the vault takes a spot deposit's id after its mint but a shape's before them,
///   so no read of the vault names the position, least of all the existing one a re-cut's extra
///   range belongs to. A spot position, the only kind the site offers on these pools, is one range;
///   a shape opened by calling the vault directly has each range held to the cap on its own. A range
///   added to twice in one transaction counts once, and nobody else's add counts against it.
/// - POOL_CAP: every vault position in the pool, valued the same way, from the record below of
///   each position's range and liquidity, kept through every mint, add, decrease and burn.
/// - GLOBAL_CAP: what went IN over all pools of the adapter: each position keeps the dollar value
///   it had when its money went in (`entry`), lowered in proportion as liquidity leaves. It counts
///   entry value: after the unpriced token rises, what is at risk can be more. A pool that no
///   listing of the vault names any more leaves this count once anyone calls `sync` for it (Auditor
///   MEDIUM at 021bfcb): the vault refuses every deposit, added funds and rebalance on a removed
///   pool, so what is left there only waits to be withdrawn, and the owner's `removePool` frees the
///   room it held. It counts again once a listing names it again.
///
/// New money is told apart from returning money by what the adapter saw earlier in the same
/// TRANSACTION (transient storage, gone when the transaction ends; Checker MEDIUM 2 at 94d9507):
/// - Money returns only from a range of the pool that gave liquidity back in this transaction (a
///   withdrawal, a rebalance, a re-cut): what that decrease took out of the pool and, when the
///   decrease empties the range, what the range's own collects paid the vault earlier in this
///   transaction (owner decision, 2026-12-06). Fees a range pays while it stays in the pool (a
///   harvest, even with part of its liquidity taken out: Checker LOW 2 at 923b4ba) never count, nor
///   does anything else that reaches the adapter.
/// - Only a MINT can bring money back, and only one mint for each range of the pool emptied in
///   this transaction (owner decision, 2026-12-06): one withdrawal cannot come back as many small
///   ranges. Added funds are always new money.
/// - A returning mint takes the released money first, and carries the entry value of the share of
///   the released principal it puts back (Checker LOW 3 at 94d9507); what it uses beyond the
///   released money is new money.
/// A rebalance, a re-mint and a re-cut that keeps its number of ranges put back no more ranges
/// than they emptied and no more than those paid out, so they are never capped. A spot rebalance
/// that compounds puts back the old range's principal AND its fees: both count as returning. What
/// is left open is in design section 7.
///
/// Nothing that runs for a withdrawal (`unbook`, `paid`) reads a price, and neither can revert.
contract V4ObservedCaps {
    /// the caps, in the price reference's quote token (USDG, 6 decimals): 500, 5,000 and 25,000 dollars
    uint256 public constant POSITION_CAP = 500e6;          // owner 2026-12-07
    uint256 public constant POOL_CAP = 5_000e6;            // owner 2026-12-07
    uint256 public constant GLOBAL_CAP = 25_000e6;         // owner 2026-12-07
    /// the least new money one add may bring: 25 dollars
    uint256 public constant MIN_ADD = 25e6;                // owner decision, 2026-12-06
    /// the most live ranges one pool may hold: POOL_CAP / MIN_ADD, the most an honest pool can reach. Every
    /// add of new money walks the pool's list, and MIN_ADD is valued at the pool's own median, which a pool's
    /// maker can make himself: without a bound he could grow the list until that walk ran out of gas
    /// (audit sweep 1, 2026-12-08)
    uint256 public constant MAX_LIVE = 200;
    /// the window of the priced token's dollar level in IBEX's curated pools
    uint32 public constant LEVEL_WINDOW = 5 minutes;

    // transient words per pool index, for this transaction:
    uint256 private constant T_CRED0 = 0;      // released money not yet put back, token0
    uint256 private constant T_CRED1 = 1;      // released money not yet put back, token1
    uint256 private constant T_PRIN0 = 2;      // the principal in it, token0 (the rest is the ranges' own fees)
    uint256 private constant T_PRIN1 = 3;      // the principal in it, token1
    uint256 private constant T_ENTRY = 4;      // the entry value that left with that principal
    uint256 private constant T_EMPTIED = 5;    // ranges of the pool emptied
    uint256 private constant T_REPLACED = 6;   // mints that replaced one of them
    uint256 private constant POOL_WORDS = 7;
    uint256 private constant T_BASE = uint256(keccak256("ibex.observed.caps.transient"));
    // transient words per token id, for this transaction:
    uint256 private constant K_FEES0 = 0;      // what its collects paid before it gave liquidity back, token0
    uint256 private constant K_FEES1 = 1;      // the same, token1
    uint256 private constant K_GAVE = 2;       // 1 once it gave liquidity back
    uint256 private constant K_BASE = uint256(keccak256("ibex.observed.caps.transient.range"));

    address public immutable adapter;
    IPoolObserverMin public immutable observer;
    IPriceLevel public immutable priceReference;
    /// the price reference's quote: what the caps count in
    address public immutable quote;
    /// the vault the observer answers to (the adapter checked it is its own)
    address public immutable vault;

    /// what the caps need to know of a registered pool
    struct Pool {
        bytes32 id;        // the V4 pool id the observer keys it by
        address priced;    // the token the price reference prices
        bool pricedIs0;    // whether that is the pool's token0 (as the vault sees it)
        bool released;     // out of `totalEntry`: no listing named it at the last `sync`
        uint80 entry;      // the sum of `entry` over its ranges
        address facade;    // the vault's `pool` for it
    }
    mapping(uint24 => Pool) public pools;

    /// A vault position's range while it has liquidity, and the dollars (quote units) that went in.
    struct Range {
        int24 lower;
        int24 upper;
        uint128 liquidity;
        uint80 entry;
    }
    mapping(uint256 => Range) public ranges;
    /// index -> the token ids with liquidity in that pool
    mapping(uint24 => uint256[]) internal liveIds;
    /// token id -> 1 + its place in liveIds (0 = not there)
    mapping(uint256 => uint256) internal livePlace;
    /// token id -> the pool index its live range is booked under. `unbook` goes by this, never by the index
    /// it is passed: a range leaves the records of the pool it entered (audit sweep 1, 2026-12-08)
    mapping(uint256 => uint24) public bookedUnder;
    /// the sum of `entry` over every pool not released
    uint256 public totalEntry;

    event Synced(uint24 indexed index, bool listed, uint256 entry);

    error NotAdapter();
    error InvalidAddress();
    error UnknownPool();
    error BelowMinimum();
    error PositionCapExceeded();
    error PoolCapExceeded();
    error GlobalCapExceeded();
    error EntryTooLarge();
    error LevelOutOfRange();
    error TooManyRanges();          // the pool holds MAX_LIVE live ranges
    error WrongPool();              // an add to a live range booked under another pool

    modifier onlyAdapter() {
        if (msg.sender != adapter) revert NotAdapter();
        _;
    }

    constructor(address _observer, address _priceReference) {
        if (_observer == address(0) || _priceReference == address(0)) revert InvalidAddress();
        adapter = msg.sender;
        observer = IPoolObserverMin(_observer);
        priceReference = IPriceLevel(_priceReference);
        quote = IPriceLevel(_priceReference).quote();
        vault = IPoolObserverMin(_observer).vault();
        if (quote == address(0) || vault == address(0)) revert InvalidAddress();
    }

    // ---------- the adapter's calls ----------

    function addPool(uint24 index, bytes32 id, address facade, address priced, bool pricedIs0) external onlyAdapter {
        pools[index] = Pool({ id: id, priced: priced, pricedIs0: pricedIs0, released: false, entry: 0, facade: facade });
    }

    /// `paid0` and `paid1` reached the vault from `tokenId`'s collect. Before the range gives
    /// liquidity back in this transaction that is its fees, kept for it (`unbook` counts them if a
    /// decrease empties the range); after, it is the principal `unbook` counted already. No price is
    /// read.
    function paid(uint256 tokenId, uint256 paid0, uint256 paid1) external onlyAdapter {
        if (_kget(tokenId, K_GAVE) != 0) return;
        if (paid0 > 0) _kset(tokenId, K_FEES0, _kget(tokenId, K_FEES0) + paid0);
        if (paid1 > 0) _kset(tokenId, K_FEES1, _kget(tokenId, K_FEES1) + paid1);
    }

    /// `liquidity` left `tokenId` of pool `index`, and the decrease brought `got0` and `got1` into
    /// the adapter. The range's record and entry value shrink in proportion; what came out and the
    /// entry value that left may come back in this transaction, and, when this empties the range,
    /// the fees its collects paid earlier in it (see the title). No price is read.
    function unbook(uint24 index, uint256 tokenId, uint128 liquidity, uint256 got0, uint256 got1) external onlyAdapter {
        Range storage r = ranges[tokenId];
        uint128 had = r.liquidity;
        if (had == 0 || liquidity == 0) return;
        // the pool the range was booked under, whatever the caller says: nothing here may revert, and
        // nothing here may touch another pool's records
        index = bookedUnder[tokenId];
        _kset(tokenId, K_GAVE, 1);
        _tadd(index, T_CRED0, got0);
        _tadd(index, T_CRED1, got1);
        _tadd(index, T_PRIN0, got0);
        _tadd(index, T_PRIN1, got1);
        uint256 gone = liquidity >= had ? r.entry : uint256(r.entry) * liquidity / had;
        Pool storage pool = pools[index];
        pool.entry -= uint80(gone);
        // a released pool's entry value is out of the total already (see `sync`)
        if (!pool.released) totalEntry -= gone;
        if (gone > 0) _tadd(index, T_ENTRY, gone);
        if (liquidity < had) {
            // part of it: the range stays, and so do its fees (Checker LOW 2 at 923b4ba)
            r.liquidity = had - liquidity;
            r.entry -= uint80(gone);
            return;
        }
        // the last of it: its own fees paid earlier in this transaction may come back with it
        uint256 f0 = _kget(tokenId, K_FEES0);
        uint256 f1 = _kget(tokenId, K_FEES1);
        if (f0 > 0) {
            _kset(tokenId, K_FEES0, 0);
            _tadd(index, T_CRED0, f0);
        }
        if (f1 > 0) {
            _kset(tokenId, K_FEES1, 0);
            _tadd(index, T_CRED1, f1);
        }
        // out of the pool's list, and one range a mint may replace
        _tadd(index, T_EMPTIED, 1);
        uint256[] storage ids = liveIds[index];
        uint256 place = livePlace[tokenId];
        uint256 last = ids[ids.length - 1];
        ids[place - 1] = last;
        livePlace[last] = place;
        ids.pop();
        delete livePlace[tokenId];
        delete ranges[tokenId];
        delete bookedUnder[tokenId];
    }

    /// `liquidity` was added to `tokenId` in [lower, upper) of pool `index`, taking `used0` and
    /// `used1`; `isMint` when the range is new. Records it, and when any of it is new money holds
    /// that to MIN_ADD and the three caps (see the title).
    function book(uint24 index, uint256 tokenId, int24 lower, int24 upper, uint128 liquidity, uint256 used0, uint256 used1,
        bool isMint) external onlyAdapter
    {
        Pool memory pool = pools[index];
        int24 m = observer.median(pool.id);
        uint160 sqrtM = LibSqrtPrice.sqrtPriceAtTick(m);
        uint256 back0;
        uint256 back1;
        uint256 entry;
        // a mint that replaces a range emptied in this transaction takes the released money first
        if (isMint) {
            uint256 replaced = _tget(index, T_REPLACED);
            if (replaced < _tget(index, T_EMPTIED)) {
                _tset(index, T_REPLACED, replaced + 1);
                (back0, back1, entry) = _takeBack(index, pool, sqrtM, used0, used1);
            }
        }
        uint256 new0 = used0 - back0;
        uint256 new1 = used1 - back1;
        bool fresh = new0 > 0 || new1 > 0;
        uint160 sqrtL;
        if (fresh) {
            sqrtL = _level(pool);
            uint256 v = _dollars(pool, new0, new1, sqrtM, sqrtL);
            if (v < MIN_ADD) revert BelowMinimum();
            entry += v;
        }

        Range storage r = ranges[tokenId];
        if (livePlace[tokenId] == 0) {
            if (liveIds[index].length >= MAX_LIVE) revert TooManyRanges();
            bookedUnder[tokenId] = index;
            liveIds[index].push(tokenId);
            livePlace[tokenId] = liveIds[index].length;
            r.lower = lower;
            r.upper = upper;
        } else if (bookedUnder[tokenId] != index) {
            revert WrongPool();
        }
        r.liquidity += liquidity;
        uint256 total = uint256(r.entry) + entry;
        if (total > type(uint80).max) revert EntryTooLarge();
        r.entry = uint80(total);
        // the vault mints and adds only on a pool a listing names: a released one counts again
        Pool storage ps = pools[index];
        if (pool.released) {
            ps.released = false;
            totalEntry += pool.entry;
        }
        total = uint256(pool.entry) + entry;
        if (total > type(uint80).max) revert EntryTooLarge();
        ps.entry = uint80(total);
        totalEntry += entry;

        if (!fresh) return;     // a rebalance, a re-mint, a re-cut: never capped
        if (totalEntry > GLOBAL_CAP) revert GlobalCapExceeded();
        // this range alone, at its whole value after this add (Checker LOW 1 at 923b4ba)
        (uint256 a0, uint256 a1) = _amounts(sqrtM, m, lower, upper, r.liquidity);
        if (_dollars(pool, a0, a1, sqrtM, sqrtL) > POSITION_CAP) revert PositionCapExceeded();
        if (_poolValue(index, pool, sqrtM, m, sqrtL) > POOL_CAP) revert PoolCapExceeded();
    }

    // ---------- anyone ----------

    /// Puts pool `index` in or out of `totalEntry` as the vault's listings stand (Auditor MEDIUM
    /// at 021bfcb). Open to anyone: it only follows what the vault shows. While no active listing
    /// on this adapter names the pool, its entry value is out of the total, so a pool the owner
    /// delists no longer holds room under GLOBAL_CAP; `unbook` then leaves the total alone. Once a
    /// listing names it again it counts again (its next mint or added funds does this by itself).
    function sync(uint24 index) external {
        Pool storage pool = pools[index];
        address facade = pool.facade;
        if (facade == address(0)) revert UnknownPool();
        bool listed = _listed(index, facade);
        if (listed != pool.released) return;     // already in step
        uint256 e = pool.entry;
        pool.released = !listed;
        if (listed) totalEntry += e;
        else totalEntry -= e;
        emit Synced(index, listed, e);
    }

    // ---------- views ----------

    /// The dollars (quote units) every vault position in pool `index` is worth at the observer's
    /// median: what POOL_CAP is held against. Reverts as the observer or the price reference does
    /// when either has no price.
    function poolValue(uint24 index) external view returns (uint256) {
        Pool memory pool = pools[index];
        int24 m = observer.median(pool.id);
        uint160 sqrtM = LibSqrtPrice.sqrtPriceAtTick(m);
        return _poolValue(index, pool, sqrtM, m, _level(pool));
    }

    /// How many vault positions have liquidity in pool `index` (what valuing the pool walks).
    function liveCount(uint24 index) external view returns (uint256) {
        return liveIds[index].length;
    }

    // ---------- internals ----------

    /// Whether an active listing on this adapter names pool `index`, by its index (a listing's
    /// `fee`, which is what the vault mints into) or by its facade: the public listing's id, derived
    /// from the facade, and every id on the admin's list, removed ones included (the walk the vault's
    /// own listPool makes).
    function _listed(uint24 index, address facade) internal view returns (bool) {
        IVaultListings v = IVaultListings(vault);
        if (_names(v, v.poolIdOf(adapter, facade), index, facade)) return true;
        uint256 n = v.poolIdsCount();
        for (uint256 i; i < n; ++i) {
            if (_names(v, v.poolIds(i), index, facade)) return true;
        }
        return false;
    }

    function _names(IVaultListings v, bytes32 id, uint24 index, address facade) internal view returns (bool) {
        (address pool, , , uint24 fee, , bool active, address positionAdapter, ) = v.approvedPools(id);
        return active && positionAdapter == adapter && (fee == index || pool == facade);
    }

    /// What a replacing mint takes back of the money released in pool `index` in this transaction,
    /// and the entry value it carries: the principal is taken first, and the entry value carried
    /// is the share of the released principal put back (all of it when all is put back).
    function _takeBack(uint24 index, Pool memory pool, uint160 sqrtM, uint256 used0, uint256 used1)
        internal returns (uint256 back0, uint256 back1, uint256 entry)
    {
        uint256 c0 = _tget(index, T_CRED0);
        uint256 c1 = _tget(index, T_CRED1);
        back0 = used0 < c0 ? used0 : c0;
        back1 = used1 < c1 ? used1 : c1;
        if (back0 == 0 && back1 == 0) return (0, 0, 0);
        _tset(index, T_CRED0, c0 - back0);
        _tset(index, T_CRED1, c1 - back1);
        uint256 p0 = _tget(index, T_PRIN0);
        uint256 p1 = _tget(index, T_PRIN1);
        uint256 u0 = back0 < p0 ? back0 : p0;
        uint256 u1 = back1 < p1 ? back1 : p1;
        _tset(index, T_PRIN0, p0 - u0);
        _tset(index, T_PRIN1, p1 - u1);
        uint256 e = _tget(index, T_ENTRY);
        if (e == 0) return (back0, back1, 0);
        uint256 all = _inPriced(pool, p0, p1, sqrtM);
        entry = (u0 == p0 && u1 == p1) || all == 0 ? e : LibMulDiv.mulDiv(e, _inPriced(pool, u0, u1, sqrtM), all);
        if (entry > e) entry = e;
        _tset(index, T_ENTRY, e - entry);
    }

    /// Every vault position in the pool, at the median, in dollars.
    function _poolValue(uint24 index, Pool memory pool, uint160 sqrtM, int24 m, uint160 sqrtL)
        internal view returns (uint256)
    {
        uint256[] storage ids = liveIds[index];
        uint256 s0;
        uint256 s1;
        for (uint256 i; i < ids.length; ++i) {
            Range memory r = ranges[ids[i]];
            (uint256 a0, uint256 a1) = _amounts(sqrtM, m, r.lower, r.upper, r.liquidity);
            s0 += a0;
            s1 += a1;
        }
        return _dollars(pool, s0, s1, sqrtM, sqrtL);
    }

    /// The priced token's level against the quote (its five-minute average in IBEX's curated
    /// pools), as a square-root price; 0 when the priced token IS the quote.
    function _level(Pool memory pool) internal view returns (uint160) {
        if (pool.priced == quote) return 0;
        uint32[] memory ago = new uint32[](2);
        ago[0] = LEVEL_WINDOW;
        int56[] memory c = priceReference.observePair(pool.priced, quote, ago);
        int56 delta = c[1] - c[0];
        int56 t = delta / int56(uint56(LEVEL_WINDOW));
        if (delta < 0 && delta % int56(uint56(LEVEL_WINDOW)) != 0) t--;
        if (t > int56(type(int24).max) || t < int56(type(int24).min)) revert LevelOutOfRange();
        return LibSqrtPrice.sqrtPriceAtTick(int24(t));
    }

    /// Two amounts in the priced token, the other one converted at `sqrtM`.
    function _inPriced(Pool memory pool, uint256 a0, uint256 a1, uint160 sqrtM) internal pure returns (uint256) {
        return pool.pricedIs0 ? a0 + _atPrice(a1, sqrtM, true) : a1 + _atPrice(a0, sqrtM, false);
    }

    /// Two amounts in dollars: in the priced token at the median, then through its level.
    function _dollars(Pool memory pool, uint256 a0, uint256 a1, uint160 sqrtM, uint160 sqrtL) internal pure returns (uint256) {
        uint256 v = _inPriced(pool, a0, a1, sqrtM);
        return sqrtL == 0 ? v : _atPrice(v, sqrtL, false);
    }

    /// `amount` of a pool's token0 in token1 at `sqrtP` (or of token1 in token0 when `inverse`):
    /// Uniswap's OracleLibrary.getQuoteAtTick, rounded down.
    function _atPrice(uint256 amount, uint160 sqrtP, bool inverse) internal pure returns (uint256) {
        if (amount == 0) return 0;
        if (sqrtP <= type(uint128).max) {
            uint256 ratioX192 = uint256(sqrtP) * sqrtP;
            return inverse ? LibMulDiv.mulDiv(amount, 1 << 192, ratioX192) : LibMulDiv.mulDiv(amount, ratioX192, 1 << 192);
        }
        uint256 ratioX128 = LibMulDiv.mulDiv(sqrtP, sqrtP, 1 << 64);
        return inverse ? LibMulDiv.mulDiv(amount, 1 << 128, ratioX128) : LibMulDiv.mulDiv(amount, ratioX128, 1 << 128);
    }

    /// What `liquidity` in [lower, upper) holds at this price, rounded up (as the adapter's own
    /// figure for an add: a cap may count a wei more, never less).
    function _amounts(uint160 sqrtP, int24 tick, int24 lower, int24 upper, uint128 liquidity)
        internal pure returns (uint256 amount0, uint256 amount1)
    {
        uint160 sqrtA = LibSqrtPrice.sqrtPriceAtTick(lower);
        uint160 sqrtB = LibSqrtPrice.sqrtPriceAtTick(upper);
        if (tick < lower) {
            amount0 = _amount0Up(sqrtA, sqrtB, liquidity);
        } else if (tick < upper) {
            amount0 = _amount0Up(sqrtP, sqrtB, liquidity);
            amount1 = _amount1Up(sqrtA, sqrtP, liquidity);
        } else {
            amount1 = _amount1Up(sqrtA, sqrtB, liquidity);
        }
    }

    /// SqrtPriceMath.getAmount0Delta, roundUp: ceil(ceil(L * 2^96 * (sqrtB - sqrtA) / sqrtB) / sqrtA)
    function _amount0Up(uint160 sqrtA, uint160 sqrtB, uint128 liquidity) private pure returns (uint256) {
        if (sqrtA > sqrtB) (sqrtA, sqrtB) = (sqrtB, sqrtA);
        uint256 x = _mulDivUp(uint256(liquidity) << 96, sqrtB - sqrtA, sqrtB);
        return x / sqrtA + (x % sqrtA == 0 ? 0 : 1);
    }

    /// SqrtPriceMath.getAmount1Delta, roundUp: ceil(L * (sqrtB - sqrtA) / 2^96)
    function _amount1Up(uint160 sqrtA, uint160 sqrtB, uint128 liquidity) private pure returns (uint256) {
        if (sqrtA > sqrtB) (sqrtA, sqrtB) = (sqrtB, sqrtA);
        return _mulDivUp(liquidity, sqrtB - sqrtA, 1 << 96);
    }

    function _mulDivUp(uint256 x, uint256 y, uint256 d) private pure returns (uint256 r) {
        r = LibMulDiv.mulDiv(x, y, d);
        if (mulmod(x, y, d) != 0) r += 1;
    }

    /// POOL_WORDS transient words per pool index, from a base no other transient key here comes near
    function _tslot(uint24 index, uint256 what) private pure returns (bytes32) {
        unchecked { return bytes32(T_BASE + uint256(index) * POOL_WORDS + what); }
    }

    function _tget(uint24 index, uint256 what) private view returns (uint256 v) {
        bytes32 s = _tslot(index, what);
        assembly { v := tload(s) }
    }

    function _tset(uint24 index, uint256 what, uint256 v) private {
        bytes32 s = _tslot(index, what);
        assembly { tstore(s, v) }
    }

    function _tadd(uint24 index, uint256 what, uint256 v) private {
        if (v > 0) _tset(index, what, _tget(index, what) + v);
    }

    /// three transient words per token id, at a hash of it
    function _kslot(uint256 tokenId, uint256 what) private pure returns (bytes32) {
        unchecked { return bytes32(uint256(keccak256(abi.encode(K_BASE, tokenId))) + what); }
    }

    function _kget(uint256 tokenId, uint256 what) private view returns (uint256 v) {
        bytes32 s = _kslot(tokenId, what);
        assembly { v := tload(s) }
    }

    function _kset(uint256 tokenId, uint256 what, uint256 v) private {
        bytes32 s = _kslot(tokenId, what);
        assembly { tstore(s, v) }
    }
}
