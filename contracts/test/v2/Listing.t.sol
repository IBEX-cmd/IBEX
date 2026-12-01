// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import { AdminFacet } from "../../src/v2/facets/AdminFacet.sol";
import { PositionFacet } from "../../src/v2/facets/PositionFacet.sol";
import { ListingFacet } from "../../src/v2/facets/ListingFacet.sol";
import { ListingInit } from "../../src/v2/ListingInit.sol";
import { Base } from "../../src/v2/Base.sol";
import { Position } from "../../src/v2/AppStorage.sol";
import { IDiamondCut } from "../../src/v2/diamond/interfaces/IDiamondCut.sol";
import { StakingManager } from "../../src/StakingManager.sol";
import { FeeTransferHelper } from "../../src/FeeTransferHelper.sol";
import { AerodromePositionAdapter } from "../../src/adapters/AerodromePositionAdapter.sol";
import { AerodromeRewardAdapter } from "../../src/adapters/AerodromeRewardAdapter.sol";
import { IPositionAdapter } from "../../src/interfaces/IPositionAdapter.sol";
import { IRewardAdapter } from "../../src/interfaces/IRewardAdapter.sol";
import { V2Deploy } from "./V2Deploy.sol";

interface IERC721Like { function isApprovedForAll(address, address) external view returns (bool); }
interface IERC20Allow { function allowance(address, address) external view returns (uint256); }
interface IRingLike { function slot0() external view returns (uint160, int24, uint16, uint16, uint16, bool); }
interface ICLFactoryLike { function createPool(address tokenA, address tokenB, int24 tickSpacing, uint160 sqrtPriceX96) external returns (address); }

/// A plain token anyone can mint: the pools the public lists are made of tokens the vault has never seen.
contract PlainToken {
    string public name = "T"; string public symbol = "T"; uint8 public decimals = 18;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);
    function mint(address to, uint256 a) external { balanceOf[to] += a; emit Transfer(address(0), to, a); }
    function approve(address sp, uint256 a) external returns (bool) { allowance[msg.sender][sp] = a; emit Approval(msg.sender, sp, a); return true; }
    function transfer(address to, uint256 a) external returns (bool) { return _move(msg.sender, to, a); }
    function transferFrom(address from, address to, uint256 a) external returns (bool) {
        uint256 al = allowance[from][msg.sender];
        if (al != type(uint256).max) allowance[from][msg.sender] = al - a;
        return _move(from, to, a);
    }
    function _move(address from, address to, uint256 a) internal virtual returns (bool) {
        balanceOf[from] -= a; balanceOf[to] += a; emit Transfer(from, to, a); return true;
    }
}

/// A treasury that refuses ETH.
contract NoEth { }

/// @notice Public listing on live state: what listPool accepts, what it refuses, what it
///         stores and grants, and that a position on a publicly listed pool opens and exits.
contract ListingTest is Test {
    address constant UP_NFPM = 0x07F44c47743A2f36414A82b9F558ECFCf0EEdCEf;
    address constant UP_CL_FACTORY = 0x1ac9dB4a2608ba45D6127B1737949b51Bb54B7F3;
    address constant UP_VOTER = 0x7F749fDD351C1Ceed82d76d7699CB631Eb8332a7;
    address constant UP_TOKEN = 0x57C0E45cB534413D1C20A4240955d6bB250BB4F1;
    address constant POOL = 0x16679e2ac1A798865eCf1c1639e67693ddB1C220;      // WETH/USDG, spacing 10: listed by the admin in setUp
    address constant WETH = 0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73;
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    bytes32 constant POOL_ID = keccak256("up:WETH/USDG");
    uint256 constant FEE = 0.002 ether;
    int24 constant SPACING = 200;
    uint160 constant PRICE_ONE = 79228162514264337593543950336;              // sqrt(1) in Q96

    event CommunityPoolListed(bytes32 indexed poolId, address indexed pool, address indexed lister,
        address token0, address token1, uint24 fee, int24 tickSpacing, address positionAdapter, address rewardAdapter);

    address treasury = makeAddr("treasury");
    address keeper = makeAddr("keeper");
    address alice = makeAddr("alice");
    address mallory = makeAddr("mallory");

    V2Deploy.Out o; address d;
    AdminFacet admin; PositionFacet pf; ListingFacet lf;
    StakingManager sm; AerodromeRewardAdapter rewAdp; AerodromePositionAdapter posAdp; FeeTransferHelper fth;
    PlainToken ta; PlainToken tb; address pool;

    function setUp() public {
        address[] memory pms = new address[](1); pms[0] = UP_NFPM;
        o = V2Deploy.deploy(address(this), treasury, keeper, address(this), address(0), pms);
        d = address(o.diamond);
        V2Deploy.addPositionFacet(o.diamond);
        V2Deploy.addLifecycleFacets(o.diamond);
        admin = AdminFacet(d); pf = PositionFacet(d); lf = ListingFacet(d);
        sm = new StakingManager(d);
        posAdp = new AerodromePositionAdapter(UP_NFPM, UP_CL_FACTORY, d);
        rewAdp = new AerodromeRewardAdapter(UP_VOTER, UP_NFPM, UP_CL_FACTORY, UP_TOKEN, d, address(sm), treasury);
        fth = new FeeTransferHelper(d, address(sm), POOL, UP_NFPM, int24(10));
        admin.setStakingManager(address(sm));
        sm.setFeeTransferHelper(address(fth));
        admin.addPoolDirect(POOL_ID, POOL, WETH, USDG, uint24(10), int24(10), address(posAdp), address(rewAdp), UP_NFPM);

        // two tokens nobody has listed, and their pool on the real factory
        ta = new PlainToken(); tb = new PlainToken();
        if (address(ta) > address(tb)) (ta, tb) = (tb, ta);
        pool = ICLFactoryLike(UP_CL_FACTORY).createPool(address(ta), address(tb), SPACING, PRICE_ONE);
        vm.deal(alice, 1 ether); vm.deal(mallory, 1 ether);
    }

    function _cut(bool open, address ra, uint256 fee) internal {
        address facet = address(new ListingFacet());
        string[] memory sigs = V2Deploy.listingSigs();
        IDiamondCut.FacetCut[] memory cut = new IDiamondCut.FacetCut[](1);
        cut[0] = IDiamondCut.FacetCut(facet, IDiamondCut.FacetCutAction.Add, V2Deploy.selectors(sigs));
        IDiamondCut(d).diamondCut(cut, address(new ListingInit()), _initData(open, ra, fee));
    }
    function _initData(bool open, address ra, uint256 fee) internal view returns (bytes memory) {
        ListingInit.Venue[] memory v = new ListingInit.Venue[](1);
        v[0] = ListingInit.Venue(address(posAdp), open, ra);
        address[] memory refused = new address[](2);
        refused[0] = address(fth); refused[1] = UP_VOTER;
        return abi.encodeCall(ListingInit.init, (v, refused, fee));
    }
    function _reinit(bool open, address ra, uint256 fee) internal {
        IDiamondCut(d).diamondCut(new IDiamondCut.FacetCut[](0), address(new ListingInit()), _initData(open, ra, fee));
    }
    function _list() internal returns (bytes32 id) {
        vm.prank(alice);
        id = lf.listPool{ value: FEE }(address(posAdp), address(tb), address(ta), uint24(uint24(int24(SPACING))));
    }

    // ---------- the init ----------

    function test_listing_init_opensTheVenue_closesAdminPools_setsTheFee() public {
        _cut(true, address(rewAdp), FEE);
        (bool open, address ra) = lf.listingVenue(address(posAdp));
        assertTrue(open); assertEq(ra, address(rewAdp));
        assertEq(lf.listingFee(), FEE);
        assertTrue(lf.listingOpen());
        assertEq(lf.communityPoolIdsCount(), 0);
    }

    function test_listing_init_refusesAForeignAdapter_andAFeeAboveTheCap() public {
        _cut(true, address(rewAdp), FEE);
        AerodromePositionAdapter foreign = new AerodromePositionAdapter(UP_NFPM, UP_CL_FACTORY, address(0xBEEF));
        ListingInit.Venue[] memory v = new ListingInit.Venue[](1);
        v[0] = ListingInit.Venue(address(foreign), true, address(0));
        address init = address(new ListingInit());
        vm.expectRevert(ListingInit.VenueInvalid.selector);
        IDiamondCut(d).diamondCut(new IDiamondCut.FacetCut[](0), init, abi.encodeCall(ListingInit.init, (v, new address[](0), FEE)));
        vm.expectRevert(ListingInit.ListingFeeTooHigh.selector);
        IDiamondCut(d).diamondCut(new IDiamondCut.FacetCut[](0), init, _initData(true, address(rewAdp), 0.05 ether + 1));
    }

    // ---------- a listing ----------

    function test_listing_storesThePoolAsTheVenueHasIt_andPaysTheTreasury() public {
        _cut(true, address(rewAdp), FEE);
        bytes32 want = lf.poolIdOf(address(posAdp), pool);
        vm.expectEmit(true, true, true, true, d);
        emit CommunityPoolListed(want, pool, alice, address(ta), address(tb), uint24(200), SPACING, address(posAdp), address(0));
        bytes32 id = _list();
        assertEq(id, want);
        (address p, address t0, address t1, uint24 fee, int24 sp, bool active, IPositionAdapter pa, IRewardAdapter ra) = admin.approvedPools(id);
        assertEq(p, pool); assertEq(t0, address(ta)); assertEq(t1, address(tb), "the pair is stored sorted, whatever order it was given in");
        assertEq(fee, 200); assertEq(sp, SPACING); assertTrue(active);
        assertEq(address(pa), address(posAdp)); assertEq(address(ra), address(0), "no gauge, no reward adapter");
        assertTrue(lf.isCommunityPool(id)); assertFalse(lf.isCommunityPool(POOL_ID));
        assertEq(lf.communityPoolIdsCount(), 1); assertEq(lf.communityPoolIds(0), id);
        assertEq(admin.poolIdsCount(), 1, "the admin's list is not touched");
        assertEq(treasury.balance, FEE); assertEq(d.balance, 0);
        assertEq(ta.allowance(d, address(posAdp)), type(uint256).max);
        assertEq(tb.allowance(d, address(fth)), type(uint256).max);
    }

    function test_listing_aFeeExemptWallet_listsForNothing_andOnlyForNothing() public {
        _cut(true, address(rewAdp), FEE);
        assertEq(lf.listingFeeFor(alice), FEE);
        admin.setFeeExempt(alice, true);
        assertEq(lf.listingFeeFor(alice), 0);
        assertEq(lf.listingFee(), FEE, "the fee itself is unchanged for everyone else");
        vm.deal(alice, 1 ether);
        // the exempt wallet sends nothing; sending the fee anyway is refused, so none is taken by mistake
        vm.prank(alice); vm.expectRevert(ListingFacet.WrongListingFee.selector);
        lf.listPool{ value: FEE }(address(posAdp), address(ta), address(tb), 200);
        uint256 treasuryBefore = treasury.balance;
        vm.prank(alice);
        bytes32 id = lf.listPool(address(posAdp), address(ta), address(tb), 200);
        assertTrue(lf.isCommunityPool(id));
        assertEq(treasury.balance, treasuryBefore, "no fee reached the treasury");
        // exemption withdrawn: the fee is due again
        admin.setFeeExempt(alice, false);
        assertEq(lf.listingFeeFor(alice), FEE);
    }

    function test_listing_getsTheRewardAdapter_onlyWithALiveGauge() public {
        _cut(true, address(rewAdp), FEE);
        vm.mockCall(address(rewAdp), abi.encodeCall(IRewardAdapter.validatePool, (pool)), "");
        bytes32 id = _list();
        (,,,,,,, IRewardAdapter ra) = admin.approvedPools(id);
        assertEq(address(ra), address(rewAdp));
    }

    function test_listing_refusals() public {
        // not offered before the cut's init opens the venue
        _cut(false, address(0), FEE);
        vm.prank(alice); vm.expectRevert(ListingFacet.ListingNotOffered.selector);
        lf.listPool{ value: FEE }(address(posAdp), address(ta), address(tb), 200);
        _reinit(true, address(rewAdp), FEE);
        // an adapter the admin never opened
        vm.prank(alice); vm.expectRevert(ListingFacet.ListingNotOffered.selector);
        lf.listPool{ value: FEE }(address(rewAdp), address(ta), address(tb), 200);
        // the fee, exactly
        vm.prank(alice); vm.expectRevert(ListingFacet.WrongListingFee.selector);
        lf.listPool{ value: FEE - 1 }(address(posAdp), address(ta), address(tb), 200);
        vm.prank(alice); vm.expectRevert(ListingFacet.WrongListingFee.selector);
        lf.listPool{ value: FEE + 1 }(address(posAdp), address(ta), address(tb), 200);
        // no such pool on the venue
        vm.prank(alice); vm.expectRevert(ListingFacet.PoolNotFound.selector);
        lf.listPool{ value: FEE }(address(posAdp), address(ta), address(tb), 100);
        // a pool the admin has listed
        vm.prank(alice); vm.expectRevert(ListingFacet.PoolAlreadyListed.selector);
        lf.listPool{ value: FEE }(address(posAdp), WETH, USDG, 10);
        // the same token twice, and an address with no code
        vm.prank(alice); vm.expectRevert(ListingFacet.TokenRefused.selector);
        lf.listPool{ value: FEE }(address(posAdp), address(ta), address(ta), 200);
        vm.prank(alice); vm.expectRevert(ListingFacet.TokenRefused.selector);
        lf.listPool{ value: FEE }(address(posAdp), address(ta), makeAddr("eoa"), 200);
        // paused
        admin.pause();
        vm.prank(alice); vm.expectRevert(Base.Paused.selector);
        lf.listPool{ value: FEE }(address(posAdp), address(ta), address(tb), 200);
        admin.unpause();
        assertEq(lf.communityPoolIdsCount(), 0); assertEq(treasury.balance, 0);
    }

    /// The venue's factory makes a pool for any two addresses, so each contract the vault trusts
    /// gets a real pool here and is still refused as a token.
    function test_listing_refusesEveryContractTheVaultTrusts_asAToken() public {
        _cut(true, address(rewAdp), FEE);
        address[9] memory trusted = [UP_NFPM, d, address(posAdp), address(rewAdp), address(sm), address(fth), treasury, address(this), UP_VOTER];
        vm.etch(treasury, hex"00");   // the treasury as a contract: refused by role, not for having no code
        for (uint256 i; i < trusted.length; ++i) {
            ICLFactoryLike(UP_CL_FACTORY).createPool(address(ta), trusted[i], SPACING, PRICE_ONE);
            vm.prank(mallory); vm.expectRevert(ListingFacet.TokenRefused.selector);
            lf.listPool{ value: FEE }(address(posAdp), address(ta), trusted[i], 200);
        }
        assertEq(lf.communityPoolIdsCount(), 0);
    }

    function test_listing_once_andNeverAgainAfterTheAdminRemovesIt() public {
        _cut(true, address(rewAdp), FEE);
        bytes32 id = _list();
        vm.prank(mallory); vm.expectRevert(ListingFacet.PoolAlreadyListed.selector);
        lf.listPool{ value: FEE }(address(posAdp), address(ta), address(tb), 200);
        admin.removePool(id);
        vm.prank(mallory); vm.expectRevert(ListingFacet.PoolAlreadyListed.selector);
        lf.listPool{ value: FEE }(address(posAdp), address(ta), address(tb), 200);
        (,,,,, bool active,,) = admin.approvedPools(id);
        assertFalse(active, "the kill switch holds against the public");
    }

    /// A pool is born with room for one price observation, and any swap then wipes the history the
    /// vault's five-minute average needs. A listing grows the ring.
    function test_listing_growsThePoolsObservationRing() public {
        _cut(true, address(rewAdp), FEE);
        (,,, , uint16 nextBefore,) = IRingLike(pool).slot0();
        assertEq(nextBefore, 1);
        _list();
        (,,, , uint16 nextAfter,) = IRingLike(pool).slot0();
        assertEq(nextAfter, 360);
    }

    function test_listing_aPoolTheAdminListsAfterTheCut_isClosedToThePublic() public {
        _cut(true, address(rewAdp), FEE);
        admin.addPoolDirect(keccak256("up:TA/TB"), pool, address(ta), address(tb), 200, SPACING, address(posAdp), address(0), UP_NFPM);
        vm.prank(alice); vm.expectRevert(ListingFacet.PoolAlreadyListed.selector);
        lf.listPool{ value: FEE }(address(posAdp), address(ta), address(tb), 200);
    }

    function test_listing_theFee_isCappedWhereCharged_andATreasuryThatRefusesItStopsTheListing() public {
        _cut(true, address(rewAdp), 0);
        vm.prank(alice);
        lf.listPool(address(posAdp), address(ta), address(tb), 200);   // a fee of zero: nothing to send
        assertEq(treasury.balance, 0);
        _reinit(true, address(rewAdp), FEE);
        admin.setTreasury(address(new NoEth()));
        PlainToken tc = new PlainToken();
        ICLFactoryLike(UP_CL_FACTORY).createPool(address(ta), address(tc), SPACING, PRICE_ONE);
        vm.prank(alice); vm.expectRevert(ListingFacet.ListingFeeNotPaid.selector);
        lf.listPool{ value: FEE }(address(posAdp), address(ta), address(tc), 200);
    }

    // ---------- a position on a publicly listed pool ----------

    function test_listing_aPositionOpensAndExits_onAListedPool() public {
        _cut(true, address(rewAdp), FEE);
        bytes32 id = _list();
        ta.mint(alice, 100 ether); tb.mint(alice, 100 ether);
        vm.startPrank(alice);
        ta.approve(d, type(uint256).max); tb.approve(d, type(uint256).max);
        vm.stopPrank();
        // a pool younger than the vault's TWAP window can be listed but takes no deposit yet
        skip(4 minutes);
        vm.prank(alice); vm.expectRevert();
        pf.deposit(id, 1 ether, 1 ether, 2000, 0, false, false, block.timestamp + 600, address(0));
        skip(1 minutes + 1);   // five minutes and a second after the pool was made: the window as IbexV2Init sets it (and as the live vault has it): one observation that old is enough
        vm.startPrank(alice);
        // (vm.getBlockTimestamp: the optimizer reads block.timestamp once per function, before the skip)
        uint256 pos = pf.deposit(id, 10 ether, 10 ether, 2000, 0, false, false, vm.getBlockTimestamp() + 600, address(0));
        vm.stopPrank();
        Position memory p = pf.getPosition(pos);
        assertEq(p.poolId, id);
        uint256 a0 = ta.balanceOf(alice); uint256 b0 = tb.balanceOf(alice);
        assertLt(a0, 100 ether); assertLt(b0, 100 ether);
        skip(61);   // the minimum hold
        vm.prank(alice);
        pf.withdraw(pos, false);
        assertApproxEqAbs(ta.balanceOf(alice), 100 ether, 10, "token0 back"); assertApproxEqAbs(tb.balanceOf(alice), 100 ether, 10, "token1 back");
        assertEq(ta.balanceOf(d), 0); assertEq(tb.balanceOf(d), 0);
        // removed by the admin: no new deposit, and the pool stays known
        admin.removePool(id);
        vm.prank(alice); vm.expectRevert(Base.PoolNotApproved.selector);
        pf.deposit(id, 1 ether, 1 ether, 2000, 0, false, false, vm.getBlockTimestamp() + 600, address(0));
    }

    // ---------- the brake, the late gauge, a venue no admin listing has named ----------

    function test_listing_theSwitch_closesListingAtOnce_andOpensItAgain() public {
        _cut(true, address(rewAdp), FEE);
        address sw = lf.LISTING_SWITCH();
        // the literal scripts/launch_listing_cut.sh carries
        assertEq(sw, 0x48bE1adB997f306e8820Fef64f0cF22Ce2E24616);
        admin.setFeeExempt(sw, true);
        assertFalse(lf.listingOpen());
        vm.prank(alice); vm.expectRevert(ListingFacet.ListingNotOffered.selector);
        lf.listPool{ value: FEE }(address(posAdp), address(ta), address(tb), 200);
        admin.setFeeExempt(sw, false);
        _list();
        assertEq(lf.communityPoolIdsCount(), 1);
    }

    function test_listing_aGaugeThatArrivesLater_isPickedUp_byAnyone() public {
        _cut(true, address(rewAdp), FEE);
        bytes32 id = _list();
        vm.prank(mallory); vm.expectRevert(ListingFacet.NothingToUpdate.selector);
        lf.refreshRewardAdapter(id);                                    // no gauge yet
        vm.prank(mallory); vm.expectRevert(ListingFacet.NothingToUpdate.selector);
        lf.refreshRewardAdapter(POOL_ID);                               // not a public pool
        vm.mockCall(address(rewAdp), abi.encodeCall(IRewardAdapter.validatePool, (pool)), "");
        vm.prank(mallory);
        lf.refreshRewardAdapter(id);
        (,,,,,,, IRewardAdapter ra) = admin.approvedPools(id);
        assertEq(address(ra), address(rewAdp));
        vm.prank(mallory); vm.expectRevert(ListingFacet.NothingToUpdate.selector);
        lf.refreshRewardAdapter(id);                                    // only ever from none
    }

    function test_listing_aRemovedPool_getsNoRewardAdapter() public {
        _cut(true, address(rewAdp), FEE);
        bytes32 id = _list();
        admin.removePool(id);
        vm.mockCall(address(rewAdp), abi.encodeCall(IRewardAdapter.validatePool, (pool)), "");
        vm.expectRevert(ListingFacet.NothingToUpdate.selector);
        lf.refreshRewardAdapter(id);
    }

    function test_listing_init_refusesAVenueNoAdminListingHasNamed() public {
        _cut(true, address(rewAdp), FEE);
        // bound to this vault, on the allowed manager, but never given operator rights over the vault's NFTs
        AerodromePositionAdapter unnamed = new AerodromePositionAdapter(UP_NFPM, UP_CL_FACTORY, d);
        ListingInit.Venue[] memory v = new ListingInit.Venue[](1);
        v[0] = ListingInit.Venue(address(unnamed), true, address(0));
        address init = address(new ListingInit());
        vm.expectRevert(ListingInit.VenueInvalid.selector);
        IDiamondCut(d).diamondCut(new IDiamondCut.FacetCut[](0), init, abi.encodeCall(ListingInit.init, (v, new address[](0), FEE)));
    }

    /// The admin's pools are read from its own list: a pool it removed stays closed to the public.
    function test_listing_aPoolTheAdminRemoved_isClosedToThePublic() public {
        _cut(true, address(rewAdp), FEE);
        admin.removePool(POOL_ID);
        vm.prank(alice); vm.expectRevert(ListingFacet.PoolAlreadyListed.selector);
        lf.listPool{ value: FEE }(address(posAdp), WETH, USDG, 10);
    }

    // ---------- nothing here undoes what the admin did to the reward adapter ----------

    function test_listing_afterAnAdminRevoke_publicPoolsGetNoRewardAdapter_andNoRightIsGrantedBack() public {
        _cut(true, address(rewAdp), FEE);
        admin.emergencyRevokeNFTApproval(UP_NFPM, address(rewAdp));
        vm.mockCall(address(rewAdp), abi.encodeCall(IRewardAdapter.validatePool, (pool)), "");
        bytes32 id = _list();
        (,,,,,,, IRewardAdapter ra) = admin.approvedPools(id);
        assertEq(address(ra), address(0), "listed with a reward adapter the vault had revoked");
        vm.expectRevert(ListingFacet.NothingToUpdate.selector);
        lf.refreshRewardAdapter(id);
        assertFalse(IERC721Like(UP_NFPM).isApprovedForAll(d, address(rewAdp)), "the operator right came back");
    }

    function test_listing_refresh_isClosedByTheSwitch_andNeverUndoesAnAdminRemoval() public {
        _cut(true, address(rewAdp), FEE);
        bytes32 id = _list();
        vm.mockCall(address(rewAdp), abi.encodeCall(IRewardAdapter.validatePool, (pool)), "");
        admin.setFeeExempt(lf.LISTING_SWITCH(), true);
        vm.expectRevert(ListingFacet.ListingNotOffered.selector);
        lf.refreshRewardAdapter(id);
        admin.setFeeExempt(lf.LISTING_SWITCH(), false);
        lf.refreshRewardAdapter(id);
        admin.updatePoolRewardAdapter(id, address(0));           // the admin takes it away
        vm.prank(mallory); vm.expectRevert(ListingFacet.NothingToUpdate.selector);
        lf.refreshRewardAdapter(id);
        (,,,,,,, IRewardAdapter ra) = admin.approvedPools(id);
        assertEq(address(ra), address(0));
    }

    /// The same for a pool that was LISTED with a reward adapter.
    function test_listing_aPoolListedWithARewardAdapter_cannotBeRefreshedAfterAnAdminRemoval() public {
        _cut(true, address(rewAdp), FEE);
        vm.mockCall(address(rewAdp), abi.encodeCall(IRewardAdapter.validatePool, (pool)), "");
        bytes32 id = _list();
        admin.updatePoolRewardAdapter(id, address(0));
        vm.expectRevert(ListingFacet.NothingToUpdate.selector);
        lf.refreshRewardAdapter(id);
    }

    /// ...and for a pool the ADMIN gave one to and then took it from.
    function test_listing_aPoolTheAdminGaveARewardAdapter_cannotBeRefreshedAfterTheAdminRemovesIt() public {
        _cut(true, address(rewAdp), FEE);
        bytes32 id = _list();                                    // listed with none
        admin.updatePoolRewardAdapter(id, address(rewAdp));
        admin.updatePoolRewardAdapter(id, address(0));
        vm.mockCall(address(rewAdp), abi.encodeCall(IRewardAdapter.validatePool, (pool)), "");
        vm.prank(mallory); vm.expectRevert(ListingFacet.NothingToUpdate.selector);
        lf.refreshRewardAdapter(id);
    }

    // ---------- an allowance the admin revoked, and the fee on a re-run ----------

    function test_listing_neverRestoresAnAllowanceTheAdminRevoked() public {
        _cut(true, address(rewAdp), FEE);
        // WETH's allowance to the venue's adapter is revoked; a new WETH pool on the venue would set it back
        admin.emergencyRevokeApproval(WETH, address(posAdp));
        ICLFactoryLike(UP_CL_FACTORY).createPool(WETH, address(ta), SPACING, PRICE_ONE);
        vm.prank(mallory); vm.expectRevert(ListingFacet.ApprovalWithheld.selector);
        lf.listPool{ value: FEE }(address(posAdp), WETH, address(ta), 200);
        assertEq(IERC20Allow(WETH).allowance(d, address(posAdp)), 0, "the revoked allowance came back");
        // the fee helper's too
        admin.emergencyRevokeApproval(address(tb), address(fth));
        vm.prank(mallory); vm.expectRevert(ListingFacet.ApprovalWithheld.selector);
        lf.listPool{ value: FEE }(address(posAdp), address(ta), address(tb), 200);
        // an admin listing is the one way back, and it clears the mark
        admin.addPoolDirect(keccak256("up:WETH/TA"), UP_FACTORY_POOL(WETH, address(ta)), WETH < address(ta) ? WETH : address(ta),
            WETH < address(ta) ? address(ta) : WETH, 200, SPACING, address(posAdp), address(0), UP_NFPM);
        assertEq(IERC20Allow(WETH).allowance(d, address(posAdp)), type(uint256).max);
    }

    function UP_FACTORY_POOL(address a, address b) internal view returns (address) {
        return IPositionAdapter(address(posAdp)).getPool(a < b ? a : b, a < b ? b : a, 200);
    }

    function test_listing_init_keepsTheFee_whenToldTo() public {
        _cut(true, address(rewAdp), FEE);
        _reinit(false, address(0), type(uint256).max);         // a run that only closes the venue
        assertEq(lf.listingFee(), FEE, "the fee changed on a run that was told to keep it");
        _reinit(true, address(rewAdp), 0);
        assertEq(lf.listingFee(), 0);
    }
}
