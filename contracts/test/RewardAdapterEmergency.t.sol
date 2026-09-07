// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";
import "../src/adapters/AerodromeRewardAdapter.sol";

/// @notice AerodromeRewardAdapter.emergencyUnstake against mocked Aerodrome
///         parts (no fork). Review 2026-09-07: the stake record used to be
///         deleted BEFORE the gauge call, so a gauge whose withdraw reverted
///         stranded the NFT for good. These tests pin the fixed behaviour:
///         the record follows the NFT, a refused withdraw is retryable, and
///         an NFT that left the gauge but not reached the vault is
///         recoverable by the vault owner.

contract MockAERO {
    mapping(address => uint256) public balanceOf;
    function mint(address to, uint256 a) external { balanceOf[to] += a; }
    function transfer(address to, uint256 a) external returns (bool) {
        balanceOf[msg.sender] -= a; balanceOf[to] += a; return true;
    }
}

contract MockNFPM {
    mapping(uint256 => address) public ownerOf;
    mapping(uint256 => address) public getApproved;
    mapping(address => mapping(address => bool)) public isApprovedForAll;
    address public immutable T0; address public immutable T1; int24 public immutable TS;
    constructor(address t0, address t1, int24 ts) { T0 = t0; T1 = t1; TS = ts; }
    function mint(address to, uint256 id) external { ownerOf[id] = to; }
    function approve(address to, uint256 id) external { getApproved[id] = to; }
    function setApprovalForAll(address op, bool ok) external { isApprovedForAll[msg.sender][op] = ok; }
    function positions(uint256) external view returns (
        uint96, address, address, address, int24, int24, int24, uint128, uint256, uint256, uint128, uint128)
    { return (0, address(0), T0, T1, TS, 0, 0, 0, 0, 0, 0, 0); }
    function safeTransferFrom(address from, address to, uint256 id) external {
        require(ownerOf[id] == from, "nfpm: not owner");
        require(msg.sender == from || getApproved[id] == msg.sender || isApprovedForAll[from][msg.sender], "nfpm: not approved");
        ownerOf[id] = to;
        delete getApproved[id];
        if (to.code.length > 0) {
            require(IERC721Receiver(to).onERC721Received(msg.sender, from, id, "") == IERC721Receiver.onERC721Received.selector, "nfpm: receiver refused");
        }
    }
}

contract MockFactory {
    address public immutable P;
    constructor(address p) { P = p; }
    function getPool(address, address, int24) external view returns (address) { return P; }
}

contract MockVoter {
    mapping(address => address) public gauges;
    function set(address pool, address g) external { gauges[pool] = g; }
    function isAlive(address) external pure returns (bool) { return true; }
}

contract MockGauge is IERC721Receiver {
    MockNFPM immutable nft; MockAERO immutable aero; address public immutable pool;
    bool public failWithdraw; bool public failReward; bool public autoClaimOnWithdraw;
    constructor(MockNFPM n, MockAERO a, address p) { nft = n; aero = a; pool = p; }
    function setFailWithdraw(bool f) external { failWithdraw = f; }
    function setFailReward(bool f) external { failReward = f; }
    function setAutoClaimOnWithdraw(bool f) external { autoClaimOnWithdraw = f; }
    function deposit(uint256 id) external { nft.safeTransferFrom(msg.sender, address(this), id); }
    function withdraw(uint256 id) external {
        if (failWithdraw) revert("gauge: withdraw refused");
        if (autoClaimOnWithdraw) aero.mint(msg.sender, 5e18); // Aerodrome gauges auto-claim on withdraw (V17-L-03)
        nft.safeTransferFrom(address(this), msg.sender, id);
    }
    function getReward(uint256) external {
        if (failReward) revert("gauge: reward refused");
        aero.mint(msg.sender, 7e18);
    }
    function earned(address, uint256) external pure returns (uint256) { return 0; }
    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        return IERC721Receiver.onERC721Received.selector;
    }
}

contract MockVault is IERC721Receiver {
    address public owner; bool public reject;
    AerodromeRewardAdapter public adp; bool public sawStakedDuringCallback;
    constructor(address o) { owner = o; }
    function setReject(bool r) external { reject = r; }
    function setAdapter(AerodromeRewardAdapter a) external { adp = a; }
    function onERC721Received(address, address, uint256 id, bytes calldata) external returns (bytes4) {
        if (reject) revert("vault: refusing");
        // what the vault's own readers would see mid-call
        if (address(adp) != address(0) && adp.isStaked(id)) sawStakedDuringCallback = true;
        return IERC721Receiver.onERC721Received.selector;
    }
}

contract RewardAdapterEmergencyTest is Test {
    address constant OWNER = address(0xA11CE);
    address constant TREASURY = address(0x7EA5);
    address constant POOL = address(0xF00);
    address constant SM = address(0x5AFE);
    uint256 constant ID = 42;

    MockAERO aero; MockNFPM nft; MockVoter voter; MockGauge gauge; MockVault vault;
    AerodromeRewardAdapter adp;

    event EmergencyUnstakeIncomplete(uint256 indexed tokenId, address indexed gauge);
    event EmergencyUnstaked(uint256 indexed tokenId, address indexed gauge);
    event Rescued(uint256 indexed tokenId);

    function setUp() public {
        aero = new MockAERO();
        nft = new MockNFPM(address(0x1), address(0x2), 100);
        voter = new MockVoter();
        gauge = new MockGauge(nft, aero, POOL);
        voter.set(POOL, address(gauge));
        vault = new MockVault(OWNER);
        MockFactory fac = new MockFactory(POOL);
        adp = new AerodromeRewardAdapter(address(voter), address(nft), address(fac), address(aero),
            address(vault), SM, TREASURY);
        vault.setAdapter(adp);
        // the vault's listing grants the adapter operator rights, then stakes
        nft.mint(address(vault), ID);
        vm.prank(address(vault));
        nft.setApprovalForAll(address(adp), true);
        vm.prank(address(vault));
        adp.stakeInGauge(ID, POOL);
        assertEq(nft.ownerOf(ID), address(gauge));
        assertTrue(adp.isStaked(ID));
    }

    function test_happyPath_clearsRecord_forwardsRewardToTreasury() public {
        vm.prank(address(vault));
        vm.expectEmit(true, true, false, true, address(adp));
        emit EmergencyUnstaked(ID, address(gauge));
        adp.emergencyUnstake(ID);
        assertEq(nft.ownerOf(ID), address(vault));
        assertEq(adp.stakedIn(ID), address(0));
        assertFalse(adp.isStaked(ID));
        assertEq(aero.balanceOf(TREASURY), 7e18);
    }

    function test_gaugeRefusesWithdraw_recordKept_retryable() public {
        gauge.setFailWithdraw(true);
        gauge.setFailReward(true);
        vm.prank(address(vault));
        vm.expectEmit(true, true, false, true, address(adp));
        emit EmergencyUnstakeIncomplete(ID, address(gauge));
        adp.emergencyUnstake(ID);
        // the NFT never left the gauge and the adapter still knows it
        assertEq(nft.ownerOf(ID), address(gauge));
        assertEq(adp.stakedIn(ID), address(gauge));
        assertTrue(adp.isStaked(ID), "withdrawing flag must be cleared");

        // gauge recovers: a retry completes
        gauge.setFailWithdraw(false);
        vm.prank(address(vault));
        adp.emergencyUnstake(ID);
        assertEq(nft.ownerOf(ID), address(vault));
        assertEq(adp.stakedIn(ID), address(0));
    }

    function test_gaugeRefusesWithdraw_normalUnstakeStillWorksAfterRecovery() public {
        gauge.setFailWithdraw(true);
        vm.prank(address(vault));
        adp.emergencyUnstake(ID);
        gauge.setFailWithdraw(false);
        vm.prank(address(vault));
        adp.unstake(ID);
        assertEq(nft.ownerOf(ID), address(vault));
        assertEq(adp.stakedIn(ID), address(0));
    }

    function test_vaultRefusesNFT_rescueToVault() public {
        vault.setReject(true);
        vm.prank(address(vault));
        vm.expectEmit(true, true, false, true, address(adp));
        emit EmergencyUnstakeIncomplete(ID, address(gauge));
        adp.emergencyUnstake(ID);
        // left the gauge, stuck in the adapter, record kept
        assertEq(nft.ownerOf(ID), address(adp));
        assertEq(adp.stakedIn(ID), address(gauge));

        // only the vault owner may rescue
        vm.prank(address(vault));
        vm.expectRevert(AerodromeRewardAdapter.OnlyAuthorized.selector);
        adp.rescueToVault(ID);

        vault.setReject(false);
        vm.prank(OWNER);
        vm.expectEmit(true, false, false, true, address(adp));
        emit Rescued(ID);
        adp.rescueToVault(ID);
        assertEq(nft.ownerOf(ID), address(vault));
        assertEq(adp.stakedIn(ID), address(0));

        // nothing to rescue any more
        vm.prank(OWNER);
        vm.expectRevert(AerodromeRewardAdapter.NotHeldHere.selector);
        adp.rescueToVault(ID);
    }

    function test_retryFromAdapterHeldState_selfHeals() public {
        vault.setReject(true);
        vm.prank(address(vault));
        adp.emergencyUnstake(ID);
        assertEq(nft.ownerOf(ID), address(adp));
        assertEq(adp.stakedIn(ID), address(gauge));
        assertTrue(adp.isStaked(ID), "withdrawing flag must be cleared");
        // vault keeps refusing: the re-run is a clean no-op, state unchanged
        vm.prank(address(vault));
        vm.expectEmit(true, true, false, true, address(adp));
        emit EmergencyUnstakeIncomplete(ID, address(gauge));
        adp.emergencyUnstake(ID);
        assertEq(nft.ownerOf(ID), address(adp));
        // vault accepts again: the re-run finishes the second leg by itself
        vault.setReject(false);
        vm.prank(SM);   // the staking-manager branch of the gate
        vm.expectEmit(true, true, false, true, address(adp));
        emit EmergencyUnstaked(ID, address(gauge));
        adp.emergencyUnstake(ID);
        assertEq(nft.ownerOf(ID), address(vault));
        assertEq(adp.stakedIn(ID), address(0));
    }

    function test_isStakedReadsFalseDuringCallbacks() public {
        vm.prank(address(vault));
        adp.emergencyUnstake(ID);
        assertFalse(vault.sawStakedDuringCallback());
        assertEq(nft.ownerOf(ID), address(vault));
    }

    function test_autoClaimedRewardOnWithdraw_sweptToTreasury() public {
        gauge.setFailReward(true);           // explicit claim fails...
        gauge.setAutoClaimOnWithdraw(true);  // ...but the gauge pays out on withdraw
        vm.prank(address(vault));
        adp.emergencyUnstake(ID);
        assertEq(aero.balanceOf(address(adp)), 5e18, "auto-claimed reward should rest in the adapter");
        vm.prank(address(vault));            // the vault branch of the gate
        assertEq(adp.sweepRewards(), 5e18);
        assertEq(aero.balanceOf(TREASURY), 5e18);
        assertEq(aero.balanceOf(address(adp)), 0);
    }

    function test_rescueToVault_revertsAtomicallyWhileVaultRefuses() public {
        vault.setReject(true);
        vm.prank(address(vault));
        adp.emergencyUnstake(ID);
        assertEq(nft.ownerOf(ID), address(adp));
        vm.prank(OWNER);
        vm.expectRevert("vault: refusing"); // the vault's own reason bubbles, not the NFPM's
        adp.rescueToVault(ID);
        assertEq(nft.ownerOf(ID), address(adp));
        assertEq(adp.stakedIn(ID), address(gauge));
    }

    function test_rescueToVault_refusesWhileStaked() public {
        vm.prank(OWNER);
        vm.expectRevert(AerodromeRewardAdapter.NotHeldHere.selector);
        adp.rescueToVault(ID);
        assertEq(nft.ownerOf(ID), address(gauge));
    }

    function test_vaultOwner_reachesEmergencyPaths_strangerDoesNot() public {
        vm.prank(address(0xBAD));
        vm.expectRevert(AerodromeRewardAdapter.OnlyAuthorized.selector);
        adp.emergencyUnstake(ID);
        vm.prank(address(0xBAD));
        vm.expectRevert(AerodromeRewardAdapter.OnlyAuthorized.selector);
        adp.sweepRewards();
        // the vault owner needs no stakingManager repoint
        vm.prank(OWNER);
        adp.emergencyUnstake(ID);
        assertEq(nft.ownerOf(ID), address(vault));
        assertEq(adp.stakedIn(ID), address(0));
        aero.mint(address(adp), 3e18);
        vm.prank(OWNER);
        assertEq(adp.sweepRewards(), 3e18);
        assertEq(aero.balanceOf(TREASURY), 10e18);
    }

    function test_notStaked_reverts() public {
        vm.prank(address(vault));
        vm.expectRevert(AerodromeRewardAdapter.NotStaked.selector);
        adp.emergencyUnstake(ID + 1);
    }
}
