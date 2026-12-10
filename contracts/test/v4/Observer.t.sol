// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import "../../src/v4/V4PoolObserver.sol";
import "../../src/v2/libraries/LibSqrtPrice.sol";

/// ArbSys for the tests: Foundry has none of this chain's precompiles. Etched at 0x64.
contract MockArbSys {
    uint256 public n;
    function arbBlockNumber() external view returns (uint256) { return n; }
    function set(uint256 v) external { n = v; }
}

/// a PoolManager whose storage the test writes
contract MockPoolManager {
    mapping(bytes32 => bytes32) public words;
    function extsload(bytes32 slot) external view returns (bytes32) { return words[slot]; }
    function set(bytes32 slot, bytes32 v) external { words[slot] = v; }
}

/// the three views the observer reads of the vault
contract MockVault {
    address public adminSatellite;
    mapping(address => bool) public authorizedKeepers;
    mapping(address => bool) public feeExempt;
    constructor(address sat) { adminSatellite = sat; }
    function setKeeper(address k, bool on) external { authorizedKeepers[k] = on; }
    function setFeeExempt(address a, bool on) external { feeExempt[a] = on; }
}

/// the two views the observer reads of the V2 gas bank
contract MockGasBank {
    address public vault;
    address public bot;
    constructor(address v) { vault = v; bot = address(0xB07); }
    function setBot(address b) external { bot = b; }
}

/// Unit tests of V4PoolObserver (docs/design_v4_price_observer.md, sections 4 and 9).
contract V4PoolObserverTest is Test {
    V4PoolObserver obs;
    MockPoolManager pm;
    MockVault vault;
    MockGasBank bank;
    MockArbSys arb = MockArbSys(address(0x64));
    address satellite = address(0x5A7);
    address reader = address(0xBEAD);
    address stranger = address(0xBAD);
    bytes32 constant POOL = keccak256("pool A");
    bytes32 constant POOL_B = keccak256("pool B");
    bytes32 constant NOT_A_POOL = keccak256("never initialized");
    uint256 blk = 131_000_000;

    function setUp() public {
        vm.etch(address(0x64), address(new MockArbSys()).code);
        arb.set(blk);
        vm.warp(1_800_000_000);
        pm = new MockPoolManager();
        vault = new MockVault(satellite);
        bank = new MockGasBank(address(vault));
        obs = new V4PoolObserver(address(vault), address(pm), address(bank));
        vm.prank(satellite);
        obs.setReader(reader);
        _price(POOL, 1000);
        _price(POOL_B, -50_000);
    }

    // ---------- helpers ----------

    /// the pool's price in the PoolManager's storage, as v4-core lays it out
    function _price(bytes32 id, int24 tick) internal {
        bytes32 slot = keccak256(abi.encodePacked(id, uint256(6)));
        uint256 word = (uint256(uint24(tick)) << 160) | uint256(LibSqrtPrice.sqrtPriceAtTick(tick));
        pm.set(slot, bytes32(word));
    }

    /// let `dt` seconds pass, at ten of this chain's blocks a second
    function _pass(uint256 dt) internal {
        vm.warp(vm.getBlockTimestamp() + dt);
        blk += dt * 10;
        arb.set(blk);
    }

    function _poke(bytes32 id) internal {
        vm.prank(reader);
        obs.poke(id);
    }

    function _samples(bytes32 id) internal view returns (uint256) {
        (int24[] memory t, ) = obs.history(id);
        return t.length;
    }

    function _newest(bytes32 id) internal view returns (int24) {
        (int24[] memory t, ) = obs.history(id);
        return t[0];
    }

    /// when the newest sample was taken (0 when there is none). The ring holds K samples, so once
    /// it is full the count stops growing: a new sample shows as a new time here.
    function _lastSampleAt(bytes32 id) internal view returns (uint256) {
        (, uint32[] memory times) = obs.history(id);
        return times.length == 0 ? 0 : times[0];
    }

    /// one period of four reads: three inside CONFIRM_MIN (they cannot close it), the fourth after
    function _period4(bytes32 id, int24[4] memory reads) internal {
        _price(id, reads[0]);
        _poke(id);
        _pass(5);
        _price(id, reads[1]);
        _poke(id);
        _pass(5);
        _price(id, reads[2]);
        _poke(id);
        _pass(15);
        _price(id, reads[3]);
        _poke(id);
    }

    /// the honest keeper: three reads a minute, `n` minutes, the pool where it is
    function _readFor(bytes32 id, uint256 minutes_) internal {
        for (uint256 i; i < minutes_ * 3; ++i) {
            _poke(id);
            _pass(20);
        }
    }

    /// reads until a price stands (at least MIN_SAMPLES samples)
    function _warm(bytes32 id) internal {
        _readFor(id, 9);
        obs.median(id);
    }

    function _noPrice(bytes32 id, uint8 reason) internal {
        vm.expectRevert(abi.encodeWithSelector(V4PoolObserver.NoPrice.selector, reason));
        obs.median(id);
    }

    // ---------- the reader and its setter ----------

    function test_only_the_admin_satellite_sets_the_reader() public {
        vm.prank(stranger);
        vm.expectRevert(V4PoolObserver.NotAdmin.selector);
        obs.setReader(stranger);
        vm.prank(reader);
        vm.expectRevert(V4PoolObserver.NotAdmin.selector);
        obs.setReader(stranger);
        // a key that is one of the vault's keepers cannot be named
        vault.setKeeper(stranger, true);
        vm.prank(satellite);
        vm.expectRevert(V4PoolObserver.ReaderIsKeeper.selector);
        obs.setReader(stranger);
        // the satellite moves it, and the old reader is out at once
        address next = address(0xCAFE);
        vm.expectEmit(true, false, false, false, address(obs));
        emit V4PoolObserver.ReaderSet(next);
        vm.prank(satellite);
        obs.setReader(next);
        assertEq(obs.reader(), next);
        vm.prank(reader);
        vm.expectRevert(V4PoolObserver.NotReader.selector);
        obs.poke(POOL);
        vm.prank(next);
        obs.poke(POOL);
        // address 0 stops every read
        vm.prank(satellite);
        obs.setReader(address(0));
        vm.prank(address(0));
        vm.expectRevert(V4PoolObserver.NotReader.selector);
        obs.poke(POOL);
    }

    function test_only_the_reader_pokes_and_never_once_it_is_a_keeper() public {
        bytes32[] memory ids = new bytes32[](1);
        ids[0] = POOL;
        vm.startPrank(stranger);
        vm.expectRevert(V4PoolObserver.NotReader.selector);
        obs.poke(POOL);
        vm.expectRevert(V4PoolObserver.NotReader.selector);
        obs.pokeMany(ids);
        vm.stopPrank();
        // the vault's own keepers are strangers here too
        vault.setKeeper(stranger, true);
        vm.prank(stranger);
        vm.expectRevert(V4PoolObserver.NotReader.selector);
        obs.poke(POOL);
        _poke(POOL);
        // the reader made a keeper later: refused at every poke, until it stops being one
        vault.setKeeper(reader, true);
        vm.startPrank(reader);
        vm.expectRevert(V4PoolObserver.ReaderIsKeeper.selector);
        obs.poke(POOL);
        vm.expectRevert(V4PoolObserver.ReaderIsKeeper.selector);
        obs.pokeMany(ids);
        vm.stopPrank();
        vault.setKeeper(reader, false);
        _pass(5);
        _poke(POOL);
        (int24[] memory reads, , ) = obs.period(POOL);
        assertEq(reads.length, 2, "two reads in the open period");
    }

    /// The keeper acts through the V2 gas bank, which the vault marks as its keeper, not the bot
    /// (Checker LOW 6 at 94d9507): the bot is a key that acts, and is refused like a keeper.
    function test_the_gas_banks_bot_is_refused_as_reader() public {
        bytes32[] memory ids = new bytes32[](1);
        ids[0] = POOL;
        address bot = bank.bot();
        assertFalse(vault.authorizedKeepers(bot), "the vault does not mark the bot");
        vm.prank(satellite);
        vm.expectRevert(V4PoolObserver.ReaderIsKeeper.selector);
        obs.setReader(bot);
        _poke(POOL);
        // the reader made the bot later (a queued setBot on the gas bank): refused at every poke
        bank.setBot(reader);
        vm.startPrank(reader);
        vm.expectRevert(V4PoolObserver.ReaderIsKeeper.selector);
        obs.poke(POOL);
        vm.expectRevert(V4PoolObserver.ReaderIsKeeper.selector);
        obs.pokeMany(ids);
        vm.stopPrank();
        // and reads again once the bot is another key
        bank.setBot(address(0xB08));
        _pass(5);
        _poke(POOL);
        (int24[] memory reads, , ) = obs.period(POOL);
        assertEq(reads.length, 2, "two reads in the open period");
    }

    // ---------- the silence switch ----------

    function test_silence_switch_stops_every_poke_and_a_clean_restart_after() public {
        _warm(POOL);
        assertEq(obs.median(POOL), 1000);
        bytes32[] memory ids = new bytes32[](2);
        ids[0] = POOL;
        ids[1] = POOL_B;
        vault.setFeeExempt(obs.OBSERVER_SWITCH(), true);
        vm.startPrank(reader);
        vm.expectRevert(V4PoolObserver.Silenced.selector);
        obs.poke(POOL);
        vm.expectRevert(V4PoolObserver.Silenced.selector);
        obs.pokeMany(ids);
        vm.stopPrank();
        // silenced, the price lasts at most STALE
        _pass(obs.STALE() + 1);
        _noPrice(POOL, obs.STALE_PRICE());
        // the reader is replaced meanwhile (a queued call: an hour at least), and the pool moves far
        _pass(1 hours);
        _price(POOL, 4000);
        vault.setFeeExempt(obs.OBSERVER_SWITCH(), false);
        // the first sample after the restart starts a new history, unclamped
        for (uint256 i; i < 3; ++i) {
            _poke(POOL);
            _pass(20);
        }
        _poke(POOL);
        assertEq(_samples(POOL), 1, "the history before the silence is set aside");
        assertEq(_newest(POOL), 4000, "and the new one is not clamped to it");
        _noPrice(POOL, obs.THIN());
        // a price again only after MIN_SAMPLES new samples, all of them the pool's new price
        _readFor(POOL, 7);
        assertEq(obs.median(POOL), 4000);
        (int24[] memory t, ) = obs.history(POOL);
        for (uint256 i; i < t.length; ++i) assertEq(t[i], 4000, "no sample from before the silence");
    }

    /// A silence longer than STALE (and much shorter than WINDOW) sets the history aside (owner
    /// decision, 2026-12-06; Checker LOW 4 at 94d9507): switched back, the walked or old samples
    /// never return, and a real move during the silence is not clamped away.
    function test_a_silence_longer_than_stale_restarts_the_history() public {
        _warm(POOL);
        vault.setFeeExempt(obs.OBSERVER_SWITCH(), true);
        _pass(obs.STALE() + 60);
        _noPrice(POOL, obs.STALE_PRICE());
        _price(POOL, 1500);
        vault.setFeeExempt(obs.OBSERVER_SWITCH(), false);
        _readFor(POOL, 2);
        (int24[] memory t, ) = obs.history(POOL);
        assertEq(t.length, 2, "two samples since the restart, none from before it");
        assertEq(t[0], 1500);
        assertEq(t[1], 1500, "the first is not clamped to the old level");
        _noPrice(POOL, obs.THIN());
        _readFor(POOL, 6);
        assertEq(obs.median(POOL), 1500);
    }

    /// A silence no longer than STALE never let the price go stale: the reads resume on the old
    /// history and the next sample is clamped to it.
    function test_a_silence_no_longer_than_stale_keeps_the_history() public {
        _warm(POOL);
        uint256 last = _lastSampleAt(POOL);
        uint256 before = _samples(POOL);
        vault.setFeeExempt(obs.OBSERVER_SWITCH(), true);
        vm.warp(last + 125);
        blk += 1250;
        arb.set(blk);
        vault.setFeeExempt(obs.OBSERVER_SWITCH(), false);
        _price(POOL, 1500);
        // a period from 125 s to 165 s after the last sample: closed within STALE of it
        _poke(POOL);
        _pass(20);
        _poke(POOL);
        _pass(20);
        _poke(POOL);
        assertEq(_lastSampleAt(POOL), last + 165);
        assertEq(_newest(POOL), 1000 + int24(obs.CLAMP()), "clamped to the last sample");
        assertEq(_samples(POOL), before < obs.K() ? before + 1 : before, "nothing set aside");
        assertEq(obs.median(POOL), 1000, "the window's median is still the old level");
    }

    // ---------- what a sample is ----------

    function test_a_single_transaction_push_never_makes_a_sample() public {
        _warm(POOL);
        uint256 last = _lastSampleAt(POOL);
        // a fresh period: the one open since the last sample is dropped, CONFIRM_MAX having passed
        _pass(obs.CONFIRM_MAX() + 1);
        _poke(POOL);                                   // opens a period: [1000]
        // in the block of the period's first read, any number of reads, a push included, close
        // nothing: not even with the clock past CONFIRM_MIN while this chain's block number stands
        _price(POOL, 9000);
        for (uint256 i; i < 10; ++i) _poke(POOL);
        vm.warp(vm.getBlockTimestamp() + obs.CONFIRM_MIN() + 5);
        _poke(POOL);
        assertEq(_lastSampleAt(POOL), last, "nothing closes inside one block");
        // nor across blocks less than CONFIRM_MIN apart: a fresh period, then reads a second apart
        _price(POOL, 1000);
        _pass(obs.CONFIRM_MAX() + 1);
        _poke(POOL);
        uint256 opened = vm.getBlockTimestamp();
        for (uint256 i; i < obs.CONFIRM_MIN() - 1; ++i) {
            blk += 10;
            arb.set(blk);
            vm.warp(vm.getBlockTimestamp() + 1);
            _poke(POOL);
        }
        assertEq(_lastSampleAt(POOL), last, "nothing closes within CONFIRM_MIN");
        _pass(1);
        _poke(POOL);
        assertEq(_lastSampleAt(POOL), opened + obs.CONFIRM_MIN(), "the first read CONFIRM_MIN in closes it");
        assertEq(_newest(POOL), 1000);
        // a push the reader caught once is outvoted when the period closes
        _pass(20);
        _price(POOL, 9000);
        _poke(POOL);
        _price(POOL, 1000);
        _pass(20);
        _poke(POOL);                                   // within SPACING of the last sample: joins
        _pass(20);
        _poke(POOL);                                   // closes: 1000 (opening), 9000, 1000, 1000
        assertEq(_lastSampleAt(POOL), vm.getBlockTimestamp());
        assertEq(_newest(POOL), 1000, "the median of the period is the honest price");
    }

    /// At most one read of a pool counts per block (Auditor nit at 021bfcb): a pool named twice in
    /// one pokeMany, or poked again in the same block, is read once; so two reads of one moment
    /// never make a period's majority.
    function test_a_pool_is_read_at_most_once_per_block() public {
        _pass(1);
        bytes32[] memory ids = new bytes32[](4);
        ids[0] = POOL;
        ids[1] = POOL;
        ids[2] = POOL_B;
        ids[3] = POOL;
        vm.prank(reader);
        obs.pokeMany(ids);
        (int24[] memory a, , uint32 lastA) = obs.period(POOL);
        (int24[] memory b, , ) = obs.period(POOL_B);
        assertEq(a.length, 1, "named three times, read once");
        assertEq(b.length, 1);
        assertEq(lastA, uint32(blk));
        // another transaction in the same block: ignored too
        _poke(POOL);
        (a, , ) = obs.period(POOL);
        assertEq(a.length, 1);
        // the next block, in the same second: it counts, and the period keeps that block
        blk += 1;
        arb.set(blk);
        _poke(POOL);
        (a, , lastA) = obs.period(POOL);
        assertEq(a.length, 2);
        assertEq(lastA, uint32(blk), "the block of the last read");

        // a fresh period, then CONFIRM_MIN on, a push read three times in one block: the first read
        // joins, the other two are ignored, and nothing closes on two reads of one moment
        _pass(obs.CONFIRM_MAX() + 1);
        _poke(POOL);                                   // opens: [1000]
        _pass(obs.CONFIRM_MIN());
        _price(POOL, 1090);
        for (uint256 i; i < 3; ++i) _poke(POOL);       // [1000, 1090]
        assertEq(_samples(POOL), 0, "no sample from one block's reads");
        (a, , ) = obs.period(POOL);
        assertEq(a.length, 2);
        // a read in another block, the push gone, closes it on the honest price
        _price(POOL, 1000);
        blk += 1;
        arb.set(blk);
        _poke(POOL);
        assertEq(_samples(POOL), 1);
        assertEq(_newest(POOL), 1000, "the median of three reads in three blocks");
    }

    function test_a_push_held_through_a_minority_moves_nothing_through_a_majority_at_most_clamp() public {
        _warm(POOL);
        // a fresh period: the one open since the last sample is dropped, CONFIRM_MAX having passed;
        // it closes 161 s after the last sample, within STALE of it, so the history is kept
        vm.warp(_lastSampleAt(POOL) + obs.CONFIRM_MAX() + 1);
        blk += 2000;
        arb.set(blk);
        _poke(POOL);                                   // opens: [1000]
        // one of three reads pushed (the minority)
        _pass(20);
        _price(POOL, 6000);
        _poke(POOL);
        _price(POOL, 1000);
        _pass(20);
        _poke(POOL);                                   // closes: 1000, 6000, 1000
        assertEq(_lastSampleAt(POOL), vm.getBlockTimestamp());
        assertEq(_newest(POOL), 1000, "a minority moves nothing");
        // three of four reads pushed (the majority): the sample moves, but at most CLAMP
        _price(POOL, 6000);
        _pass(20);
        _poke(POOL);
        _pass(20);
        _poke(POOL);                                   // within SPACING of the last sample: joins
        _pass(20);
        _poke(POOL);                                   // closes: 1000 (opening), 6000, 6000, 6000
        assertEq(_lastSampleAt(POOL), vm.getBlockTimestamp());
        assertEq(_newest(POOL), 1000 + int24(obs.CLAMP()), "a majority moves it CLAMP and no more");
        assertEq(obs.median(POOL), 1000, "and the window's median not at all yet");
    }

    function test_spacing() public {
        _warm(POOL);
        uint256 last = _lastSampleAt(POOL);
        // from 20 s after the last sample every other condition holds; until SPACING nothing closes
        uint256[4] memory at = [uint256(20), 39, 58, 59];
        for (uint256 i; i < 4; ++i) {
            vm.warp(last + at[i]);
            blk += 200;
            arb.set(blk);
            _poke(POOL);
            assertEq(_lastSampleAt(POOL), last, "within SPACING of the last sample nothing closes");
        }
        vm.warp(last + obs.SPACING());
        blk += 10;
        arb.set(blk);
        _poke(POOL);
        assertEq(_lastSampleAt(POOL), last + obs.SPACING(), "the first read SPACING after the last sample closes");
    }

    function test_period_dropped_after_confirm_max_and_reads_past_max_reads_ignored() public {
        _poke(POOL);
        _pass(30);
        _poke(POOL);
        _pass(91);             // the period's first read is now 121 s old
        _price(POOL, 1200);
        _poke(POOL);
        (int24[] memory reads, uint32 start, ) = obs.period(POOL);
        assertEq(reads.length, 1, "the stale period was dropped");
        assertEq(reads[0], 1200);
        assertEq(start, vm.getBlockTimestamp());
        assertEq(_samples(POOL), 0);
        // seven reads within CONFIRM_MIN fill the period; more are ignored
        for (uint256 i; i < 10; ++i) {
            blk += 10;
            arb.set(blk);
            vm.warp(vm.getBlockTimestamp() + 1);
            _poke(POOL);
        }
        (reads, , ) = obs.period(POOL);
        assertEq(reads.length, obs.MAX_READS());
        // the closing read still counts in the median: eight values
        _pass(25);
        _price(POOL, 1300);
        _poke(POOL);
        assertEq(_samples(POOL), 1);
        assertEq(_newest(POOL), 1200, "median of seven 1200s and one 1300");
    }

    // ---------- the median, exactly ----------

    function test_the_even_count_median_rounds_toward_negative_infinity() public {
        // a period of four reads: -11, -20, -40 and the closing -30 -> (-30 + -20) / 2 = -25
        _period4(POOL, [int24(-11), int24(-20), int24(-40), int24(-30)]);
        assertEq(_samples(POOL), 1);
        assertEq(_newest(POOL), -25);
        // -1, -2 -> -1.5 floors to -2, as a V3 average does; 1, 2 -> 1.5 floors to 1
        bytes32 c = keccak256("pool C");
        _period4(c, [int24(-2), int24(-1), int24(-1), int24(-2)]);
        assertEq(_samples(c), 1);
        assertEq(_newest(c), -2, "-1.5 rounds to -2");
        bytes32 d = keccak256("pool D");
        _period4(d, [int24(2), int24(1), int24(1), int24(2)]);
        assertEq(_samples(d), 1);
        assertEq(_newest(d), 1, "1.5 rounds to 1");
    }

    function test_the_window_median_of_an_even_count() public {
        // eight samples in the window, each a step of 10 ticks (all within CLAMP and SPREAD)
        for (uint256 i; i < 8; ++i) {
            _price(POOL, int24(int256(1000 + 10 * i)));
            for (uint256 j; j < 3; ++j) {
                _poke(POOL);
                _pass(20);
            }
        }
        (int24[] memory t, uint32[] memory times) = obs.history(POOL);
        uint256 inWindow;
        for (uint256 i; i < t.length; ++i) if (vm.getBlockTimestamp() - times[i] <= obs.WINDOW()) inWindow++;
        assertEq(inWindow, 8);
        // a period closes every 60 s and the price steps every 60 s: the samples are 1000, 1010,
        // ..., 1070, and the middle two 1030 and 1040
        int256 m = obs.median(POOL);
        int24[] memory s = new int24[](t.length);
        for (uint256 i; i < t.length; ++i) s[i] = t[i];
        _sort(s);
        assertEq(s[0], 1000);
        assertEq(s[7], 1070);
        assertEq(m, (int256(s[3]) + int256(s[4])) >> 1);
        assertEq(m, 1035);
    }

    function _sort(int24[] memory a) internal pure {
        for (uint256 i = 1; i < a.length; ++i) {
            int24 v = a[i];
            uint256 j = i;
            while (j > 0 && a[j - 1] > v) { a[j] = a[j - 1]; --j; }
            a[j] = v;
        }
    }

    // ---------- when there is no price ----------

    function test_thin_until_min_samples() public {
        _noPrice(POOL, obs.THIN());
        for (uint256 i; i < 6; ++i) {
            for (uint256 j; j < 3; ++j) {
                _poke(POOL);
                _pass(20);
            }
        }
        assertLt(_samples(POOL), obs.MIN_SAMPLES());
        _noPrice(POOL, obs.THIN());
        _readFor(POOL, 3);
        assertEq(obs.median(POOL), 1000);
    }

    function test_spread() public {
        _warm(POOL);
        // the pool moves four CLAMPs and stays: each sample walks CLAMP toward it
        int24 c = int24(obs.CLAMP());
        assertGt(4 * obs.CLAMP(), obs.SPREAD(), "four CLAMPs are wider than SPREAD");
        assertLe(2 * obs.CLAMP(), obs.SPREAD(), "two CLAMPs are not");
        _price(POOL, 1000 + 4 * c);
        _readFor(POOL, 2);
        // 1000 ... and two steps of CLAMP: within SPREAD
        assertEq(obs.median(POOL), 1000);
        _readFor(POOL, 2);
        // ... four steps: the window spans more than SPREAD
        _noPrice(POOL, obs.SPREAD_WIDE());
        // once the old samples leave the window the price stands again, at the new level
        _readFor(POOL, 12);
        assertEq(obs.median(POOL), 1000 + 4 * c);
    }

    function test_stale() public {
        _warm(POOL);
        (, uint32[] memory times) = obs.history(POOL);
        vm.warp(uint256(times[0]) + obs.STALE());
        assertEq(obs.median(POOL), 1000, "STALE seconds old is still a price");
        vm.warp(uint256(times[0]) + obs.STALE() + 1);
        _noPrice(POOL, obs.STALE_PRICE());
    }

    function test_restart_after_a_gap_longer_than_stale() public {
        _warm(POOL);
        _pass(obs.STALE() + 1);
        _price(POOL, -3000);
        // three reads 20 s apart: the first period after the gap
        _poke(POOL);
        _pass(20);
        _poke(POOL);
        _pass(20);
        _poke(POOL);
        assertEq(_samples(POOL), 1, "the history is set aside");
        assertEq(_newest(POOL), -3000, "the first sample is not clamped");
        _pass(20);
        _readFor(POOL, 7);
        assertEq(obs.median(POOL), -3000);
    }

    /// The boundary: a sample STALE seconds after the last one is clamped to it, one a second
    /// later starts a new history.
    function test_the_restart_boundary_is_stale() public {
        _warm(POOL);
        uint256 last = _lastSampleAt(POOL);
        uint256 snap = vm.snapshotState();
        _gapPeriod(last, obs.STALE());
        assertEq(_lastSampleAt(POOL), last + obs.STALE());
        assertEq(_newest(POOL), 1000 - int24(obs.CLAMP()), "STALE seconds after the last sample: clamped to it");
        assertGt(_samples(POOL), 1);
        vm.revertToState(snap);
        _gapPeriod(last, obs.STALE() + 1);
        assertEq(_lastSampleAt(POOL), last + obs.STALE() + 1);
        assertEq(_samples(POOL), 1, "a second later: the history is set aside");
        assertEq(_newest(POOL), -3000, "and the sample is not clamped");
    }

    /// a period of three reads 20 s apart at -3000, the closing one `gap` seconds after `last`
    function _gapPeriod(uint256 last, uint256 gap) internal {
        _price(POOL, -3000);
        vm.warp(last + gap - 40);
        blk += 100_000;
        arb.set(blk);
        _poke(POOL);
        _pass(20);
        _poke(POOL);
        _pass(20);
        _poke(POOL);
    }

    // ---------- pokeMany ----------

    function test_pokeMany_skips_a_pool_it_cannot_read() public {
        bytes32[] memory ids = new bytes32[](3);
        ids[0] = POOL;
        ids[1] = NOT_A_POOL;
        ids[2] = POOL_B;
        vm.expectEmit(true, false, false, false, address(obs));
        emit V4PoolObserver.Unreadable(NOT_A_POOL);
        vm.prank(reader);
        obs.pokeMany(ids);
        (int24[] memory a, , ) = obs.period(POOL);
        (int24[] memory b, , ) = obs.period(POOL_B);
        (int24[] memory c, , ) = obs.period(NOT_A_POOL);
        assertEq(a.length, 1);
        assertEq(b.length, 1);
        assertEq(b[0], -50_000);
        assertEq(c.length, 0);
        vm.prank(reader);
        vm.expectRevert(V4PoolObserver.PoolNotInitialized.selector);
        obs.poke(NOT_A_POOL);
        // and many rounds build both prices
        for (uint256 i; i < 27; ++i) {
            vm.prank(reader);
            obs.pokeMany(ids);
            _pass(20);
        }
        assertEq(obs.median(POOL), 1000);
        assertEq(obs.median(POOL_B), -50_000);
    }

    function test_constructor_needs_a_vault_with_a_satellite_and_its_gas_bank() public {
        vm.expectRevert(V4PoolObserver.InvalidAddress.selector);
        new V4PoolObserver(address(0), address(pm), address(bank));
        vm.expectRevert(V4PoolObserver.InvalidAddress.selector);
        new V4PoolObserver(address(vault), address(0), address(bank));
        MockVault none = new MockVault(address(0));
        MockGasBank noneBank = new MockGasBank(address(none));
        vm.expectRevert(V4PoolObserver.InvalidAddress.selector);
        new V4PoolObserver(address(none), address(pm), address(noneBank));
        // the gas bank: a contract, and this vault's
        vm.expectRevert(V4PoolObserver.InvalidAddress.selector);
        new V4PoolObserver(address(vault), address(pm), address(0xB4));
        MockGasBank stranger_ = new MockGasBank(address(new MockVault(satellite)));
        vm.expectRevert(V4PoolObserver.InvalidAddress.selector);
        new V4PoolObserver(address(vault), address(pm), address(stranger_));
        assertEq(address(obs.gasBank()), address(bank));
        assertEq(obs.OBSERVER_SWITCH(), address(uint160(uint256(keccak256("ibex.observer.silenced")))));
    }
}
