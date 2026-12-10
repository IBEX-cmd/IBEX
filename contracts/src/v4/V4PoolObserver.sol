// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "../interfaces/IUniswapV4.sol";

/// this chain's own block number (Arbitrum Nitro's ArbSys precompile)
interface IArbSysMin {
    function arbBlockNumber() external view returns (uint256);
}

/// the three views of the vault (the diamond) the observer reads
interface IObserverVaultViews {
    function adminSatellite() external view returns (address);
    function authorizedKeepers(address keeper) external view returns (bool);
    function feeExempt(address account) external view returns (bool);
}

/// the two views of the V2 gas bank (IbexGasBank) the observer reads
interface IObserverGasBankViews {
    function vault() external view returns (address);
    function bot() external view returns (address);
}

/// @title V4PoolObserver
/// @notice A price history for Uniswap V4 pools IBEX cannot price from its curated pools
///         (docs/design_v4_price_observer.md, section 4). V4 keeps no price history, so this
///         contract writes one down: the pool's price as IBEX's reader key reads it, a SAMPLE per
///         period, and answers the MEDIAN of the recent samples.
///
/// A read alone is never a sample. A sample is the median of at least MIN_READS reads taken over
/// at least CONFIRM_MIN seconds, each in a block of this chain of its own (at most one read of a
/// pool counts per block: Auditor nit at 021bfcb), at most one every SPACING seconds, and at most
/// CLAMP ticks from the sample before it. No single transaction and
/// no flash loan can make one: a price must have stood, with someone's own money behind it, at a
/// majority of a period's reads. The reads are the reader's, at moments drawn off chain.
///
/// ONLY the reader reads (Auditor MEDIUM at 84a39e6). `reader` is the one setting here, changed
/// only by the vault's admin satellite (a queued call there), and it is refused at every poke
/// while it is also a key that acts: one of the vault's keepers, or the bot of the V2 gas bank,
/// through which the keeper acts (the vault marks the gas bank as its keeper, not the bot:
/// Checker LOW 6 at 94d9507). The key that reads is never the key that acts (Auditor MEDIUM at
/// cb28a49). The gas bank is fixed here at deployment: a new gas bank means a new observer.
/// Every poke is refused while the vault marks OBSERVER_SWITCH fee-exempt: the silence switch,
/// flipped instantly through the satellite as LISTING_SWITCH is (Auditor LOW at cd5b788).
/// Silenced, every pool goes without a price within STALE.
///
/// `median` answers only when at least MIN_SAMPLES samples fall in the last WINDOW seconds, the
/// newest is at most STALE old, and they lie within SPREAD ticks of each other; otherwise it
/// reverts NoPrice. A stale observer gives no price, never an old one. After a gap longer than
/// STALE the history is set aside and the next sample starts a new one, unclamped (owner
/// decision, 2026-12-06): samples from before an outage or a silence never come back.
///
/// It holds no funds and has no owner. Every number but `reader` is a constant.
contract V4PoolObserver {
    // ---- the constants of design section 4, decided by the owner 2026-12-07 (section 8, item 1) ----
    /// reads a sample is the median of, the closing read included
    uint256 public constant MIN_READS = 3;                  // owner 2026-12-07
    /// reads one period stores; a read past it that cannot close the period is ignored
    uint256 public constant MAX_READS = 7;                  // owner 2026-12-07
    /// a period's first read must be this old when it closes
    uint256 public constant CONFIRM_MIN = 20 seconds;       // owner 2026-12-07
    /// a period whose first read is older than this is dropped
    uint256 public constant CONFIRM_MAX = 120 seconds;      // owner 2026-12-07
    /// at most one sample in this many seconds, counted from the last sample
    uint256 public constant SPACING = 60 seconds;           // owner 2026-12-07
    /// a sample is at most this many ticks from the sample before it
    int256 public constant CLAMP = 149;                     // owner 2026-12-07 (was 100 proposed)
    /// samples kept per pool
    uint256 public constant K = 9;                          // owner 2026-12-07
    /// the median is taken over the samples of this many seconds
    uint256 public constant WINDOW = 15 minutes;            // owner 2026-12-07
    /// samples the window must hold for a price
    uint256 public constant MIN_SAMPLES = 7;                // owner 2026-12-07
    /// no price once the newest sample is older than this
    uint256 public constant STALE = 3 minutes;              // owner 2026-12-07
    /// no price while the window's samples are further apart than this (highest minus lowest)
    int256 public constant SPREAD = 500;                    // owner 2026-12-07 (was 300 proposed)

    /// While the vault marks this address fee-exempt, every poke reverts. Nobody's wallet.
    address public constant OBSERVER_SWITCH = address(uint160(uint256(keccak256("ibex.observer.silenced"))));

    /// NoPrice reasons
    uint8 public constant THIN = 1;      // fewer than MIN_SAMPLES samples in the window: still being measured
    uint8 public constant STALE_PRICE = 2;   // the newest sample is older than STALE
    uint8 public constant SPREAD_WIDE = 3;   // the window's samples are more than SPREAD apart: moving too fast

    IArbSysMin internal constant ARB_SYS = IArbSysMin(address(0x64));
    // v4-core StateLibrary: `mapping(PoolId => Pool.State) _pools` sits at slot 6 of the PoolManager
    uint256 internal constant POOLS_SLOT = 6;

    IObserverVaultViews public immutable vault;
    IPoolManagerMin public immutable poolManager;
    /// the V2 gas bank, whose bot is the key the keeper acts with
    IObserverGasBankViews public immutable gasBank;
    /// the only key whose reads count
    address public reader;

    /// Per pool: `meta` is one word, so an ordinary read writes one slot.
    ///   bits   0-167  the open period's reads, 24 bits each (read i at bit 24*i)
    ///   bits 168-175  how many reads the open period holds (0 = no open period)
    ///   bits 176-207  the time of its first read
    ///   bits 208-239  the low 32 bits of this chain's block number at the pool's last read that
    ///                 counted (only ever compared for equality: a read in that block is ignored)
    ///   bits 240-247  the ring index of the newest sample
    ///   bits 248-255  how many samples the ring holds since the history last started (at most K)
    /// `ring` holds the samples, (time << 24) | uint24(tick), four to a slot.
    struct PoolState {
        uint256 meta;
        uint64[K] ring;
    }
    mapping(bytes32 => PoolState) internal pools;

    event ReaderSet(address indexed reader);
    event Sampled(bytes32 indexed poolId, int24 tick);
    event Unreadable(bytes32 indexed poolId);

    error InvalidAddress();
    error NotAdmin();
    error NotReader();
    error ReaderIsKeeper();     // a key that acts: one of the vault's keepers, or the gas bank's bot
    error Silenced();
    error PoolNotInitialized();
    error NoPrice(uint8 reason);

    constructor(address _vault, address _poolManager, address _gasBank) {
        if (_vault == address(0) || _poolManager == address(0) || _gasBank.code.length == 0) revert InvalidAddress();
        vault = IObserverVaultViews(_vault);
        poolManager = IPoolManagerMin(_poolManager);
        gasBank = IObserverGasBankViews(_gasBank);
        if (IObserverVaultViews(_vault).adminSatellite() == address(0)) revert InvalidAddress();
        // the gas bank must be this vault's (its bot is read at every poke)
        if (IObserverGasBankViews(_gasBank).vault() != _vault) revert InvalidAddress();
    }

    // ---------- the one setting ----------

    /// Name the reader. Only the vault's admin satellite, where it is a queued call. Address 0
    /// stops all reads. A key that acts (one of the vault's keepers, or the gas bank's bot) is
    /// refused, and refused again at every poke, should it become one later.
    function setReader(address newReader) external {
        if (msg.sender != vault.adminSatellite()) revert NotAdmin();
        if (newReader != address(0) && _acts(newReader)) revert ReaderIsKeeper();
        reader = newReader;
        emit ReaderSet(newReader);
    }

    // ---------- reads ----------

    /// One read of one pool. Reverts when the pool is not initialized.
    function poke(bytes32 poolId) external {
        _gate();
        (bool ok, int24 tick) = _tick(poolId);
        if (!ok) revert PoolNotInitialized();
        _read(poolId, tick, uint32(block.timestamp), uint32(ARB_SYS.arbBlockNumber()));
    }

    /// One read of each pool, in one transaction. A pool that cannot be read is skipped, so one
    /// bad pool never stops the others' reads. A pool named twice is read once: a second read in
    /// the same block is ignored.
    function pokeMany(bytes32[] calldata poolIds) external {
        _gate();
        uint32 nowT = uint32(block.timestamp);
        uint32 blk = uint32(ARB_SYS.arbBlockNumber());
        for (uint256 i; i < poolIds.length; ++i) {
            (bool ok, int24 tick) = _tick(poolIds[i]);
            if (!ok) {
                emit Unreadable(poolIds[i]);
                continue;
            }
            _read(poolIds[i], tick, nowT, blk);
        }
    }

    // ---------- the price ----------

    /// The median of the samples of the last WINDOW seconds, or NoPrice: when fewer than
    /// MIN_SAMPLES fall in it (THIN), when the newest is older than STALE (STALE_PRICE), when
    /// they lie more than SPREAD ticks apart (SPREAD_WIDE).
    function median(bytes32 poolId) external view returns (int24) {
        PoolState storage p = pools[poolId];
        uint256 m = p.meta;
        uint256 n = _count(m);
        if (n == 0) revert NoPrice(THIN);
        uint256 h = _head(m);
        if (block.timestamp - _time(p.ring[h]) > STALE) revert NoPrice(STALE_PRICE);
        int256[] memory w = new int256[](n);
        uint256 k;
        int256 lo = type(int256).max;
        int256 hi = type(int256).min;
        // newest first: the first one outside the window ends the walk
        for (uint256 i; i < n; ++i) {
            uint64 s = p.ring[(h + K - i) % K];
            if (block.timestamp - _time(s) > WINDOW) break;
            int256 t = _sampleTick(s);
            w[k++] = t;
            if (t < lo) lo = t;
            if (t > hi) hi = t;
        }
        if (k < MIN_SAMPLES) revert NoPrice(THIN);
        if (hi - lo > SPREAD) revert NoPrice(SPREAD_WIDE);
        return int24(_median(w, k));
    }

    /// The samples the ring holds since the history last started, newest first (ignoring the
    /// window), and the open period: for the keeper, the site and the tests.
    function history(bytes32 poolId) external view returns (int24[] memory ticks, uint32[] memory times) {
        PoolState storage p = pools[poolId];
        uint256 m = p.meta;
        uint256 n = _count(m);
        uint256 h = _head(m);
        ticks = new int24[](n);
        times = new uint32[](n);
        for (uint256 i; i < n; ++i) {
            uint64 s = p.ring[(h + K - i) % K];
            ticks[i] = int24(_sampleTick(s));
            times[i] = _time(s);
        }
    }

    function period(bytes32 poolId) external view returns (int24[] memory reads, uint32 start, uint32 lastBlock) {
        uint256 m = pools[poolId].meta;
        uint256 n = _readCount(m);
        reads = new int24[](n);
        for (uint256 i; i < n; ++i) reads[i] = int24(_readAt(m, i));
        start = uint32(m >> 176);
        lastBlock = uint32(m >> 208);
    }

    // ---------- internals ----------

    function _gate() internal view {
        address r = reader;
        // address 0 as the reader means nobody reads (no transaction comes from it, but a simulated call can)
        if (r == address(0) || msg.sender != r) revert NotReader();
        if (_acts(msg.sender)) revert ReaderIsKeeper();
        if (vault.feeExempt(OBSERVER_SWITCH)) revert Silenced();
    }

    /// whether `key` acts for the vault: one of its keepers, or the gas bank's bot
    function _acts(address key) internal view returns (bool) {
        return vault.authorizedKeepers(key) || key == gasBank.bot();
    }

    /// The pool's current tick, from the PoolManager's storage; false for a pool not initialized.
    function _tick(bytes32 poolId) internal view returns (bool ok, int24 tick) {
        uint256 data = uint256(poolManager.extsload(keccak256(abi.encodePacked(poolId, POOLS_SLOT))));
        if (uint160(data) == 0) return (false, 0);
        return (true, int24(int256(data >> 160)));     // the 24 bits after the price, sign-extended by the cast
    }

    /// Section 4, "a poke reads the pool's current tick and then": close the open period if it
    /// can, else add this read to it.
    function _read(bytes32 poolId, int24 tick, uint32 nowT, uint32 blk) internal {
        PoolState storage p = pools[poolId];
        uint256 m = p.meta;
        uint256 n = _readCount(m);
        // at most one read of a pool per block (Auditor nit at 021bfcb): so every read of a period
        // is in a block of its own, and the period spans at least MIN_READS blocks
        if (n != 0 && blk == uint32(m >> 208)) return;
        uint256 start = uint32(m >> 176);
        // no open period, or one whose first read is older than CONFIRM_MAX: a new one opens with this read
        if (n == 0 || nowT - start > CONFIRM_MAX) {
            p.meta = _open(m, tick, nowT, blk);
            return;
        }
        uint256 cnt = _count(m);
        uint64 newest = cnt == 0 ? 0 : p.ring[_head(m)];
        bool spaced = cnt == 0 || nowT - _time(newest) >= SPACING;
        if (spaced && n + 1 >= MIN_READS && nowT - start >= CONFIRM_MIN) {
            // the median of the period's reads, this one included
            int256[] memory r = new int256[](n + 1);
            for (uint256 i; i < n; ++i) r[i] = _readAt(m, i);
            r[n] = tick;
            int256 s = _median(r, n + 1);
            // after a gap longer than STALE the history is set aside: this sample starts a new one, unclamped
            if (cnt > 0 && nowT - _time(newest) > STALE) cnt = 0;
            if (cnt > 0) {
                int256 last = _sampleTick(newest);
                if (s > last + CLAMP) s = last + CLAMP;
                else if (s < last - CLAMP) s = last - CLAMP;
            }
            uint256 h = (_head(m) + 1) % K;
            p.ring[h] = (uint64(nowT) << 24) | uint64(uint24(int24(s)));
            if (cnt < K) ++cnt;
            m = (m & ~(uint256(0xffff) << 240)) | (h << 240) | (cnt << 248);
            p.meta = _open(m, tick, nowT, blk);
            emit Sampled(poolId, int24(s));
            return;
        }
        // otherwise the read joins the period; past MAX_READS it is ignored
        if (n < MAX_READS) {
            m = (m & ~(uint256(0xffffff) << (24 * n))) | (uint256(uint24(tick)) << (24 * n));
            m = (m & ~(uint256(0xff) << 168)) | ((n + 1) << 168);
            m = (m & ~(uint256(0xffffffff) << 208)) | (uint256(blk) << 208);
            p.meta = m;
        }
    }

    /// `m` with a new period holding only this read; the ring's head and count kept.
    function _open(uint256 m, int24 tick, uint32 nowT, uint32 blk) internal pure returns (uint256) {
        return (m & (uint256(0xffff) << 240)) | (uint256(blk) << 208) | (uint256(nowT) << 176) | (uint256(1) << 168)
            | uint256(uint24(tick));
    }

    /// The median of the first `n` values of `a` (sorted in place): the middle one for an odd
    /// count, the mean of the two middle ones rounded toward negative infinity for an even count,
    /// as a V3 average rounds.
    function _median(int256[] memory a, uint256 n) internal pure returns (int256) {
        for (uint256 i = 1; i < n; ++i) {
            int256 v = a[i];
            uint256 j = i;
            while (j > 0 && a[j - 1] > v) {
                a[j] = a[j - 1];
                --j;
            }
            a[j] = v;
        }
        if (n % 2 == 1) return a[n / 2];
        return (a[n / 2 - 1] + a[n / 2]) >> 1;     // an arithmetic shift: floor, toward negative infinity
    }

    function _readCount(uint256 m) internal pure returns (uint256) { return (m >> 168) & 0xff; }
    function _readAt(uint256 m, uint256 i) internal pure returns (int256) { return int24(uint24(m >> (24 * i))); }
    function _head(uint256 m) internal pure returns (uint256) { return (m >> 240) & 0xff; }
    function _count(uint256 m) internal pure returns (uint256) { return m >> 248; }
    function _time(uint64 s) internal pure returns (uint32) { return uint32(s >> 24); }
    function _sampleTick(uint64 s) internal pure returns (int256) { return int24(uint24(s)); }
}
