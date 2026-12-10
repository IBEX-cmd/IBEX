// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import "../../src/v4/V4ObservedCaps.sol";

/// the observer as the caps read it: one median for every pool, tick 0 (a price of 1)
contract MockMedian {
    address public immutable vault;

    constructor(address v) {
        vault = v;
    }

    function median(bytes32) external pure returns (int24) {
        return 0;
    }
}

/// the vault's listings as the caps read them, set by the test
contract MockListings {
    struct Listing {
        address pool;
        uint24 fee;
        bool active;
        address positionAdapter;
    }
    mapping(bytes32 => Listing) internal listings;
    bytes32[] internal adminIds;

    function set(bytes32 id, address pool, uint24 fee, bool active, address positionAdapter) external {
        listings[id] = Listing(pool, fee, active, positionAdapter);
    }

    function addAdmin(bytes32 id) external {
        adminIds.push(id);
    }

    function approvedPools(bytes32 id) external view returns (address, address, address, uint24, int24, bool, address, address) {
        Listing memory l = listings[id];
        return (l.pool, address(0), address(0), l.fee, 0, l.active, l.positionAdapter, address(0));
    }

    function poolIdOf(address positionAdapter, address pool) public pure returns (bytes32) {
        return keccak256(abi.encode("ibex.community", positionAdapter, pool));
    }

    function poolIdsCount() external view returns (uint256) {
        return adminIds.length;
    }

    function poolIds(uint256 i) external view returns (bytes32) {
        return adminIds[i];
    }
}

/// the price reference as the caps read it when the priced token is the quote: its quote alone
contract MockQuoteReference {
    address public immutable quote;

    constructor(address q) {
        quote = q;
    }

    function observePair(address, address, uint32[] calldata) external pure returns (int56[] memory) {
        revert("not read: the priced token is the quote");
    }
}

/// V4ObservedCaps on its own, with this contract as its adapter. The suite does NOT run isolated:
/// each test is one transaction, so the caps' transient words last through it. These are moves the
/// vault never makes (it takes a range's whole liquidity at every decrease) or makes only through a
/// contract wallet, and the caps must count them right on their own. No fork needed.
contract V4ObservedCapsTest is Test {
    V4ObservedCaps caps;
    MockListings listings;

    uint24 constant IDX = 1;
    uint24 constant IDX2 = 2;
    address constant FACADE = address(0xFA1);
    address constant FACADE2 = address(0xFA2);
    int24 constant LO = -600;
    int24 constant HI = 600;
    /// about 100 dollars in [LO, HI) at tick 0, half in each token
    uint128 constant L = 1_700_000_000;
    /// the quote (6 decimals), and the pool's priced token0
    address constant Q = address(0xA11CE);

    function setUp() public {
        listings = new MockListings();
        caps = new V4ObservedCaps(address(new MockMedian(address(listings))), address(new MockQuoteReference(Q)));
        caps.addPool(IDX, keccak256("pool"), FACADE, Q, true);
        caps.addPool(IDX2, keccak256("pool2"), FACADE2, Q, true);
        // both listed by the public listing, under the id it derives
        listings.set(listings.poolIdOf(address(this), FACADE), FACADE, IDX, true, address(this));
        listings.set(listings.poolIdOf(address(this), FACADE2), FACADE2, IDX2, true, address(this));
    }

    /// A range that stays keeps its fees: harvest A, take 1 wei of liquidity out of A, empty B, mint
    /// C. Only B's principal comes back, not A's fees (Checker LOW 2 at 923b4ba).
    function test_a_range_that_stays_keeps_its_fees_when_part_of_it_leaves() public {
        caps.book(IDX, 1, LO, HI, L, 50e6, 50e6, true);      // A: 100 dollars of new money
        caps.book(IDX, 2, LO, HI, L, 50e6, 50e6, true);      // B: the same
        assertEq(caps.totalEntry(), 200e6);
        caps.paid(1, 10e6, 10e6);                             // A's harvest: 20 dollars of fees
        caps.unbook(IDX, 1, 1, 0, 0);                         // 1 wei of A's liquidity out: A stays
        caps.unbook(IDX, 2, L, 50e6, 50e6);                   // B emptied: its principal back
        // C with B's principal and A's fees: those 20 dollars are new money, under the floor
        vm.expectRevert(V4ObservedCaps.BelowMinimum.selector);
        caps.book(IDX, 3, LO, HI, L, 60e6, 60e6, true);
        // C with B's principal alone comes back whole and carries B's entry value
        caps.book(IDX, 3, LO, HI, L, 50e6, 50e6, true);
        assertEq(caps.totalEntry(), 200e6);
        assertEq(caps.liveCount(IDX), 2);
    }

    /// A range emptied in the transaction brings its own earlier fees back with it (owner decision,
    /// 2026-12-06), also when part of it left first.
    function test_an_emptied_range_brings_its_own_fees_back() public {
        caps.book(IDX, 1, LO, HI, L, 50e6, 50e6, true);
        caps.paid(1, 10e6, 10e6);                             // its harvest
        caps.unbook(IDX, 1, 1, 0, 0);                         // part of it
        caps.unbook(IDX, 1, L - 1, 50e6, 50e6);               // the rest: emptied
        // its principal and its fees put back: all of it comes back (20 dollars of new money would
        // be refused under the floor), with the entry value whole
        caps.book(IDX, 2, LO, HI, L, 60e6, 60e6, true);
        assertEq(caps.totalEntry(), 100e6);
        assertEq(caps.liveCount(IDX), 1);
    }

    /// Two ranges given new money in one transaction are each held to POSITION_CAP on their own
    /// (Checker LOW 1 at 923b4ba); a range added to twice counts once, at its value after the add.
    function test_ranges_in_one_transaction_are_each_capped_on_their_own() public {
        caps.book(IDX, 1, LO, HI, L * 4, 200e6, 200e6, true);          // about 400 dollars
        caps.book(IDX, 2, LO, HI, L * 3 / 2, 75e6, 75e6, true);        // about 150 beside it
        // a range over the cap is refused
        vm.expectRevert(V4ObservedCaps.PositionCapExceeded.selector);
        caps.book(IDX, 3, LO, HI, L * 6, 300e6, 300e6, true);          // about 600
        // range 2 added to: about 350, then about 550, refused
        caps.book(IDX, 2, LO, HI, L * 2, 100e6, 100e6, false);
        vm.expectRevert(V4ObservedCaps.PositionCapExceeded.selector);
        caps.book(IDX, 2, LO, HI, L * 2, 100e6, 100e6, false);
        assertEq(caps.liveCount(IDX), 2);
    }

    // ---------- a delisted pool and the global cap (Auditor MEDIUM at 021bfcb) ----------

    /// Every pool not released, summed: what `totalEntry` must always be.
    function _counted() internal view returns (uint256 sum) {
        (, , , bool rel1, uint80 e1, ) = caps.pools(IDX);
        (, , , bool rel2, uint80 e2, ) = caps.pools(IDX2);
        if (!rel1) sum += e1;
        if (!rel2) sum += e2;
    }

    function _entry(uint24 index) internal view returns (uint256 e) {
        (, , , , uint80 v, ) = caps.pools(index);
        e = v;
    }

    function _released(uint24 index) internal view returns (bool r) {
        (, , , r, , ) = caps.pools(index);
    }

    /// The global cap full, with three fifths of it in one pool: the owner delists that pool,
    /// anyone syncs it, and the room it held is free; its withdrawals then leave the total alone;
    /// listed again, it counts again. The ranges are small in value (the pool cap walks them) and
    /// large in entry value (the global cap counts that), which only the caps' own figures allow.
    function test_a_delisted_pool_leaves_the_global_count() public {
        for (uint256 i; i < 30; ++i) caps.book(IDX, 100 + i, LO, HI, L / 2, 250e6, 250e6, true);
        for (uint256 i; i < 20; ++i) caps.book(IDX2, 200 + i, LO, HI, L / 2, 250e6, 250e6, true);
        assertEq(caps.totalEntry(), caps.GLOBAL_CAP(), "full");
        vm.expectRevert(V4ObservedCaps.GlobalCapExceeded.selector);
        caps.book(IDX2, 300, LO, HI, L / 2, 250e6, 250e6, true);
        // listed, a sync changes nothing
        caps.sync(IDX);
        assertEq(caps.totalEntry(), caps.GLOBAL_CAP());
        // the owner removes the pool (removePool): anyone syncs it, and its 15,000 dollars leave the count
        listings.set(listings.poolIdOf(address(this), FACADE), FACADE, IDX, false, address(this));
        vm.expectEmit(true, false, false, true, address(caps));
        emit V4ObservedCaps.Synced(IDX, false, 15_000e6);
        vm.prank(address(0xBEEF));
        caps.sync(IDX);
        assertTrue(_released(IDX));
        assertEq(caps.totalEntry(), 10_000e6);
        assertEq(caps.totalEntry(), _counted());
        caps.book(IDX2, 300, LO, HI, L / 2, 250e6, 250e6, true);
        assertEq(caps.totalEntry(), 10_500e6, "the room is free");
        // a withdrawal from the removed pool leaves the total alone
        caps.unbook(IDX, 100, L / 2, 250e6, 250e6);
        caps.unbook(IDX, 101, L / 4, 125e6, 125e6);
        assertEq(caps.totalEntry(), 10_500e6);
        assertEq(_entry(IDX), 14_250e6);
        assertEq(caps.totalEntry(), _counted());
        // a second sync with nothing changed does nothing
        caps.sync(IDX);
        assertEq(caps.totalEntry(), 10_500e6);
        // listed again (an admin relist): a sync counts it again
        listings.set(listings.poolIdOf(address(this), FACADE), FACADE, IDX, true, address(this));
        caps.sync(IDX);
        assertFalse(_released(IDX));
        assertEq(caps.totalEntry(), 24_750e6);
        assertEq(caps.totalEntry(), _counted());
        // and a withdrawal lowers the total again
        caps.unbook(IDX2, 200, L / 2, 250e6, 250e6);
        assertEq(caps.totalEntry(), 24_250e6);
        assertEq(caps.totalEntry(), _counted());
    }

    /// A released pool counts again at its next mint or added funds, with no sync: the vault mints
    /// and adds only on a pool a listing names.
    function test_a_released_pool_counts_again_at_its_next_add() public {
        caps.book(IDX, 1, LO, HI, L, 100e6, 100e6, true);
        caps.book(IDX2, 2, LO, HI, L, 50e6, 50e6, true);
        listings.set(listings.poolIdOf(address(this), FACADE), FACADE, IDX, false, address(this));
        caps.sync(IDX);
        assertEq(caps.totalEntry(), 100e6);
        // relisted, and nobody syncs: the next add counts the pool back in, then its own new money
        listings.set(listings.poolIdOf(address(this), FACADE), FACADE, IDX, true, address(this));
        caps.book(IDX, 1, LO, HI, L, 50e6, 50e6, false);
        assertFalse(_released(IDX));
        assertEq(_entry(IDX), 300e6);
        assertEq(caps.totalEntry(), 400e6);
        assertEq(caps.totalEntry(), _counted());
    }

    /// `sync` releases a pool only while NO active listing on this adapter names it: by the
    /// public id, or on the admin's list by its index (the listing's fee) or its facade.
    function test_sync_follows_every_listing_that_names_the_pool() public {
        caps.book(IDX, 1, LO, HI, L, 100e6, 100e6, true);
        bytes32 pub = listings.poolIdOf(address(this), FACADE);
        listings.set(pub, FACADE, IDX, false, address(this));
        // an admin listing naming the pool's index, under another facade
        listings.set("admin-a", address(0xA), IDX, true, address(this));
        listings.addAdmin("admin-a");
        caps.sync(IDX);
        assertFalse(_released(IDX), "named by its index");
        // one naming its facade, under another index
        listings.set("admin-a", FACADE, 7, true, address(this));
        caps.sync(IDX);
        assertFalse(_released(IDX), "named by its facade");
        // one naming it, but on another adapter: not this adapter's listing
        listings.set("admin-a", FACADE, IDX, true, address(0xD0));
        caps.sync(IDX);
        assertTrue(_released(IDX), "another adapter's listing does not count");
        assertEq(caps.totalEntry(), 0);
        // an entry further down the admin's list that names it, the first one still not naming it
        listings.set("admin-b", FACADE, IDX, true, address(this));
        listings.addAdmin("admin-b");
        caps.sync(IDX);
        assertFalse(_released(IDX), "found further down the list");
        assertEq(caps.totalEntry(), 200e6);
        // a pool the caps never registered
        vm.expectRevert(V4ObservedCaps.UnknownPool.selector);
        caps.sync(9);
    }
}
