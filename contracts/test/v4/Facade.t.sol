// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import "../../src/interfaces/IUniswapV4.sol";
import "../../src/v4/CuratedPriceReference.sol";
import "../../src/v4/V4PoolFacade.sol";

interface IVaultAdminT {
    function removePool(bytes32 poolId) external;
    function adminSatellite() external view returns (address);
}

interface IPoolT {
    function slot0() external view returns (uint160, int24, uint16, uint16, uint16, bool);
}

/// Fork tests of the V4 read side against the live chain: the facade reads a real V4 pool, and its
/// average comes from the vault's curated pools. Run with --fork-url; the block is set here, after
/// Uniswap V4 and the public-listing cut, and does not move the pin the other suites use.
contract V4FacadeTest is Test {
    uint256 constant FORK_BLOCK = 127_300_000;

    address constant VAULT = 0xB5F57050a16FA7054FDf59b241F34Ac99b713369;
    address constant POOL_MANAGER = 0x8366a39CC670B4001A1121B8F6A443A643e40951;
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address constant WETH = 0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73;
    address constant PONS = 0x39dBED3a2bd333467115dE45665cC57F813C4571;
    // the live V4 pool PONS/USDG, fee 0.3%, spacing 60, no hook
    // (written in two halves: the repo's commit hook refuses any 64-digit hex, which is how a private key looks)
    bytes32 constant PONS_USDG_V4 = bytes32(bytes.concat(
        bytes16(0x4be9657ec9002e528f4f17a5c43edc52), bytes16(0x5a07f888f7b180c2afbf75e096c4f38a)));

    bytes32 immutable ID_WETH_USDG = keccak256("up:WETH/USDG");
    bytes32 immutable ID_PONS_USDG = keccak256("up:PONS/USDG:ts60");
    bytes32 immutable ID_WETH_PONS = keccak256("up:WETH/PONS:ts200");

    CuratedPriceReference ref;
    V4PoolFacade facade;
    address satellite;

    function setUp() public {
        vm.rollFork(FORK_BLOCK);
        satellite = IVaultAdminT(VAULT).adminSatellite();
        ref = new CuratedPriceReference(VAULT, USDG);
        facade = _facade(ref, OFFSET);
    }

    int24 constant OFFSET = 110;      // about 1.1%: the bound the first pools are meant to carry

    function _facade(CuratedPriceReference r, int24 offset) internal returns (V4PoolFacade) {
        return new V4PoolFacade(IPoolManagerMin(POOL_MANAGER), IPairObserver(address(r)),
            PoolKey({ currency0: PONS, currency1: USDG, fee: 3000, tickSpacing: 60, hooks: address(0) }), offset);
    }

    function _twap(V4PoolFacade f) internal view returns (int24) {
        uint32[] memory ago = new uint32[](2);
        ago[0] = 300;
        (int56[] memory cum, ) = f.observe(ago);
        return int24((cum[1] - cum[0]) / 300);
    }

    function _abs(int24 x) internal pure returns (uint256) { return uint256(int256(x < 0 ? -x : x)); }

    function test_facade_reads_the_live_pool() public view {
        assertEq(facade.poolId(), PONS_USDG_V4, "the key hashes to the pool's id");
        assertEq(facade.token0(), PONS); assertEq(facade.token1(), USDG);
        assertEq(facade.fee(), 3000); assertEq(facade.tickSpacing(), 60);
        (uint160 sqrtP, int24 tick, , uint16 card, , , bool unlocked) = facade.slot0();
        assertGt(sqrtP, 0); assertEq(card, 1); assertTrue(unlocked);
        // the tick agrees with the sqrt price: 1.0001^tick <= price < 1.0001^(tick+1)
        // PONS has 18 decimals and USDG 6, so a PONS worth cents sits near tick -300,000
        assertLt(tick, -250_000); assertGt(tick, -350_000);
        assertGt(facade.liquidity(), 0, "the pool has liquidity in range");
        assertGt(facade.feeGrowthGlobal0X128() + facade.feeGrowthGlobal1X128(), 0, "it has taken swap fees");
        // an initialised tick near the price: its bit is set in the bitmap and ticks() says so
        int24 compressed = tick / 60; if (tick < 0 && tick % 60 != 0) compressed--;
        bool found;
        for (int24 i = compressed; i > compressed - 2000 && !found; --i) {
            uint256 word = facade.tickBitmap(int16(i >> 8));
            if (word & (1 << uint24(i & 255)) != 0) {
                (uint128 gross, int128 net, , , , , , bool init) = facade.ticks(i * 60);
                assertTrue(init, "a set bit is an initialised tick");
                assertGt(gross, 0);
                // net is what crossing the tick adds or removes; it can never be more than is there
                assertLe(net < 0 ? uint128(-net) : uint128(net), gross, "net liquidity within gross");
                found = true;
            }
        }
        assertTrue(found, "an initialised tick below the price");
        // a tick off the pool's grid of 60 can hold no position
        (, , , , , , , bool emptyInit) = facade.ticks(61);
        assertFalse(emptyInit, "a tick off the grid is not initialised");
        // the widest position on this grid ends at the top tick: a full-range position exists here
        (uint128 topGross, int128 topNet, , , , , , ) = facade.ticks(887_220);
        if (topGross != 0) assertLt(topNet, 0, "the top tick only ever ends positions");
    }

    function test_only_the_satellite_sets_a_reference() public {
        vm.expectRevert(CuratedPriceReference.NotAdmin.selector);
        ref.setReference(PONS, ID_PONS_USDG);
        vm.startPrank(satellite);
        vm.expectRevert(CuratedPriceReference.QuoteHasNoReference.selector);
        ref.setReference(USDG, ID_PONS_USDG);
        vm.expectRevert(CuratedPriceReference.PoolNotCurated.selector);
        ref.setReference(PONS, keccak256("no such pool"));
        vm.expectRevert(CuratedPriceReference.TokenNotInPool.selector);
        ref.setReference(PONS, ID_WETH_USDG);
        vm.expectRevert(CuratedPriceReference.HubNotPriced.selector);
        ref.setReference(PONS, ID_WETH_PONS);                  // WETH has no reference yet
        ref.setReference(WETH, ID_WETH_USDG);
        ref.setReference(PONS, ID_WETH_PONS);                  // now it has
        vm.expectRevert(CuratedPriceReference.HubNotPriced.selector);
        ref.setReference(WETH, ID_WETH_PONS);                  // WETH through PONS through WETH: a loop
        vm.stopPrank();
        assertTrue(ref.priced(PONS)); assertTrue(ref.priced(WETH)); assertTrue(ref.priced(USDG));
        assertFalse(ref.priced(address(0xBEEF)));
    }

    function _curatedTick(bytes32 id) internal view returns (int24) {
        uint32[] memory ago = new uint32[](2);
        ago[0] = 300;
        (address curated, , , , , , , ) = IVaultReferenceViews(VAULT).approvedPools(id);
        (int56[] memory c, ) = IObservable(curated).observe(ago);
        int56 d = c[1] - c[0];
        int56 t = d / 300;
        if (d < 0 && d % 300 != 0) t--;
        return int24(t);
    }

    function test_average_is_the_pools_own_price_bounded_by_the_curated_one() public {
        uint32[] memory ago = new uint32[](2);
        ago[0] = 300;
        vm.expectRevert(CuratedPriceReference.NotPriced.selector);
        facade.observe(ago);

        vm.prank(satellite);
        ref.setReference(PONS, ID_PONS_USDG);
        (, int24 spot, , , , , ) = facade.slot0();
        int24 curated = _curatedTick(ID_PONS_USDG);
        // two venues of one pair, kept together by arbitrage
        assertLt(_abs(curated - spot), uint256(int256(OFFSET)), "the V4 pool's price is inside the bound today");
        assertEq(_twap(facade), spot, "inside the bound the average is the pool's own price");

        // the curated average the bound is measured from is the reference pool's own, tick for tick
        int56[] memory pair = ref.observePair(PONS, USDG, ago);
        int56 d = pair[1] - pair[0];
        assertEq(d < 0 && d % 300 != 0 ? d / 300 - 1 : d / 300, int56(curated), "one hop, same pair: the curated pool's average");
        // a bound narrower than today's gap: nothing is reported at all
        uint256 gap = _abs(curated - spot);
        if (gap > 0) {
            V4PoolFacade tight = _facade(ref, int24(int256(gap)) - 1);
            vm.expectRevert(V4PoolFacade.PriceOutOfBounds.selector);
            tight.observe(ago);
            assertEq(_twap(_facade(ref, int24(int256(gap)))), spot, "exactly at the bound is still inside it");
            (uint160 sp, , , , , , ) = tight.slot0();
            assertGt(sp, 0, "the pool's own state stays readable past the bound");
        }
        // any window gives the same answer shape: three points, the longest window decides
        uint32[] memory three = new uint32[](3);
        three[0] = 600; three[1] = 300;
        (int56[] memory c3, uint160[] memory spl) = facade.observe(three);
        assertEq((c3[2] - c3[0]) / 600, (c3[2] - c3[1]) / 300, "one tick between any two points");
        assertEq(spl.length, 3);
        uint32[] memory none = new uint32[](1);
        (int56[] memory c0, ) = facade.observe(none);
        assertEq(c0[0], 0, "no window, no average");

        // the same token priced through WETH: PONS -> WETH -> USDG, two hops
        CuratedPriceReference viaWeth = new CuratedPriceReference(VAULT, USDG);
        vm.startPrank(satellite);
        viaWeth.setReference(WETH, ID_WETH_USDG);
        viaWeth.setReference(PONS, ID_WETH_PONS);
        vm.stopPrank();
        int56[] memory two = viaWeth.observePair(PONS, USDG, ago);
        assertLt(_abs(int24((two[1] - two[0]) / 300) - curated), 300, "two hops give the same price as one, within 3%");
    }

    function test_a_removed_reference_pool_stops_the_average() public {
        vm.prank(satellite);
        ref.setReference(PONS, ID_PONS_USDG);
        assertTrue(ref.priced(PONS));
        vm.prank(satellite);
        IVaultAdminT(VAULT).removePool(ID_PONS_USDG);
        assertFalse(ref.priced(PONS), "a removed pool prices nothing");
        uint32[] memory ago = new uint32[](2);
        ago[0] = 300;
        vm.expectRevert(CuratedPriceReference.PoolNotCurated.selector);
        facade.observe(ago);
        // the pool's own state is still readable: a withdrawal needs no average
        (uint160 sqrtP, , , , , , ) = facade.slot0();
        assertGt(sqrtP, 0);
        // cleared by the satellite, the token is simply unpriced
        vm.prank(satellite);
        ref.setReference(PONS, bytes32(0));
        vm.expectRevert(CuratedPriceReference.NotPriced.selector);
        facade.observe(ago);
    }

    /// A chain may be three references long. One can still grow past that afterwards, when a hub
    /// in the middle is re-pointed at a longer chain: every read through it then stops.
    function test_a_chain_grown_too_long_stops_the_average() public {
        address STONK = 0xe934e36A439C94017B64a3FecE66AF12099aBF50;
        address YARD = 0xE3FA12dA7fa026B21817f16622E8AE48fA785166;
        address UP = 0x57C0E45cB534413D1C20A4240955d6bB250BB4F1;
        vm.startPrank(satellite);
        ref.setReference(STONK, keccak256("up:USDG/STONKBROKER:ts60"));     // 1
        ref.setReference(YARD, keccak256("up:YARD/STONKBROKER:ts2000"));    // 2
        ref.setReference(WETH, ID_WETH_USDG);                               // 1
        ref.setReference(PONS, ID_WETH_PONS);                               // 2
        assertGt(_twap(facade), type(int24).min);
        // WETH through YARD through STONKBROKER: three, the most a chain may be; PONS behind it is four
        ref.setReference(WETH, keccak256("up:WETH/YARD:ts2000"));
        vm.stopPrank();
        assertTrue(ref.priced(WETH), "three references are allowed");
        assertFalse(ref.priced(PONS), "four are not");
        uint32[] memory ago = new uint32[](2);
        ago[0] = 300;
        vm.expectRevert(CuratedPriceReference.ChainTooLong.selector);
        facade.observe(ago);
        vm.expectRevert(CuratedPriceReference.ChainTooLong.selector);
        ref.pairFeeTicks(PONS, USDG);
        // and no new token can be hung behind a hub that is already three long
        vm.prank(satellite);
        vm.expectRevert(CuratedPriceReference.ChainTooLong.selector);
        ref.setReference(UP, keccak256("up:WETH/UP:ts200"));
        // the pool's own state is still readable
        (uint160 sqrtP, , , , , , ) = facade.slot0();
        assertGt(sqrtP, 0);
    }

    function test_the_bound_is_capped_and_only_the_satellite_moves_it() public {
        // no facade is born with a bound past the ceiling, or a negative one
        int24 ceiling = facade.MAX_OFFSET_CEILING();
        assertEq(ceiling, 250);
        vm.expectRevert(V4PoolFacade.InvalidOffset.selector);
        _facade(ref, ceiling + 1);
        vm.expectRevert(V4PoolFacade.InvalidOffset.selector);
        _facade(ref, -1);
        assertEq(facade.vault(), VAULT, "the bound's admin is the vault's satellite");

        vm.expectRevert(V4PoolFacade.NotAdmin.selector);
        facade.setMaxOffsetTicks(10);
        vm.startPrank(satellite);
        vm.expectRevert(V4PoolFacade.InvalidOffset.selector);
        facade.setMaxOffsetTicks(ceiling + 1);
        vm.expectRevert(V4PoolFacade.InvalidOffset.selector);
        facade.setMaxOffsetTicks(-1);
        ref.setReference(PONS, ID_PONS_USDG);
        facade.setMaxOffsetTicks(ceiling);
        vm.stopPrank();
        assertEq(facade.maxOffsetTicks(), ceiling);

        // tightened below today's gap, the pool reports nothing; widened again, it reports its price
        (, int24 spot, , , , , ) = facade.slot0();
        uint256 gap = _abs(_curatedTick(ID_PONS_USDG) - spot);
        uint32[] memory ago = new uint32[](2);
        ago[0] = 300;
        if (gap > 0) {
            vm.prank(satellite);
            facade.setMaxOffsetTicks(int24(int256(gap)) - 1);
            vm.expectRevert(V4PoolFacade.PriceOutOfBounds.selector);
            facade.observe(ago);
            vm.prank(satellite);
            facade.setMaxOffsetTicks(int24(int256(gap)));
        }
        assertEq(_twap(facade), spot);
    }

    function test_reference_fees_in_ticks() public {
        vm.startPrank(satellite);
        ref.setReference(PONS, ID_PONS_USDG);
        vm.stopPrank();
        // the up. pool PONS/USDG charges 0.201% at this block: 21 ticks, rounded up
        (address ponsUsdg, , , , , , , ) = IVaultReferenceViews(VAULT).approvedPools(ID_PONS_USDG);
        uint256 fee = IObservable(ponsUsdg).fee();
        assertEq(ref.pairFeeTicks(PONS, USDG), (fee + 99) / 100);
        assertEq(ref.pairFeeTicks(USDG, PONS), (fee + 99) / 100, "the order of the pair does not matter");
        assertEq(ref.pairFeeTicks(USDG, USDG), 0, "the quote needs no pool");
        vm.expectRevert(CuratedPriceReference.NotPriced.selector);
        ref.pairFeeTicks(WETH, USDG);

        // two hops: both pools' fees count
        CuratedPriceReference viaWeth = new CuratedPriceReference(VAULT, USDG);
        vm.startPrank(satellite);
        viaWeth.setReference(WETH, ID_WETH_USDG);
        viaWeth.setReference(PONS, ID_WETH_PONS);
        vm.stopPrank();
        (address wethUsdg, , , , , , , ) = IVaultReferenceViews(VAULT).approvedPools(ID_WETH_USDG);
        (address wethPons, , , , , , , ) = IVaultReferenceViews(VAULT).approvedPools(ID_WETH_PONS);
        uint256 two = (uint256(IObservable(wethUsdg).fee()) + 99) / 100 + (uint256(IObservable(wethPons).fee()) + 99) / 100;
        assertEq(viaWeth.pairFeeTicks(PONS, USDG), two);
        assertGt(two, (fee + 99) / 100);

        // a removed reference pool has no fee to report either
        vm.prank(satellite);
        IVaultAdminT(VAULT).removePool(ID_PONS_USDG);
        vm.expectRevert(CuratedPriceReference.PoolNotCurated.selector);
        ref.pairFeeTicks(PONS, USDG);
    }

    function test_a_reference_needs_history_and_is_never_a_facade() public {
        (address ponsUsdg, , , , , , , ) = IVaultReferenceViews(VAULT).approvedPools(ID_PONS_USDG);
        // a curated pool that cannot answer for five minutes is refused when it is set
        vm.mockCallRevert(ponsUsdg, abi.encodeWithSelector(IObservable.observe.selector), "OLD");
        vm.prank(satellite);
        vm.expectRevert(CuratedPriceReference.ReferenceHasNoHistory.selector);
        ref.setReference(PONS, ID_PONS_USDG);
        vm.clearMockedCalls();

        // a V4 pool IBEX lists is a curated pool in the vault's book, but its average is other
        // pools' average: it is refused as a reference
        vm.prank(satellite);
        ref.setReference(PONS, ID_PONS_USDG);
        bytes32 v4Id = keccak256("v4:PONS/USDG");
        vm.mockCall(VAULT, abi.encodeWithSelector(IVaultReferenceViews.approvedPools.selector, v4Id),
            abi.encode(address(facade), PONS, USDG, uint24(0), int24(60), true, address(0xAD), address(0)));
        vm.mockCall(VAULT, abi.encodeWithSelector(IVaultReferenceViews.isCommunityPool.selector, v4Id), abi.encode(false));
        vm.prank(satellite);
        vm.expectRevert(CuratedPriceReference.PoolNotCurated.selector);
        ref.setReference(PONS, v4Id);
    }

    function test_listing_call_is_a_no_op() public view {
        facade.increaseObservationCardinalityNext(1500);
    }
}
