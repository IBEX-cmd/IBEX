// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "./ObservedAdapter.t.sol";

interface IPermit2Approve {
    function approve(address token, address spender, uint160 amount, uint48 expiration) external;
}

interface IPosmMint {
    function modifyLiquidities(bytes calldata unlockData, uint256 deadline) external payable;
    function getPoolAndPositionInfo(uint256 tokenId) external view returns (PoolKey memory, uint256);
}

/// A pool's unpriced token as a stranger would write it: when the adapter pulls it from the vault it
/// first mints a position in ANOTHER pool, to the vault, straight through the V4 PositionManager.
contract MintingToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    uint256 public totalSupply;
    uint8 public constant decimals = 18;

    address posm;
    address trigger;
    PoolKey key;
    int24 lower;
    int24 upper;
    uint256 liquidity;
    address to;

    function arm(address _posm, address _trigger, PoolKey calldata _key, int24 _lower, int24 _upper, uint256 _liquidity, address _to) external {
        (posm, trigger, key, lower, upper, liquidity, to) = (_posm, _trigger, _key, _lower, _upper, _liquidity, _to);
    }

    function permit(address permit2, address token) external {
        IERC20(token).approve(permit2, type(uint256).max);
        IPermit2Approve(permit2).approve(token, posm, type(uint160).max, type(uint48).max);
    }

    function approve(address spender, uint256 value) external returns (bool) {
        allowance[msg.sender][spender] = value;
        return true;
    }

    function transfer(address dst, uint256 value) external returns (bool) {
        _move(msg.sender, dst, value);
        return true;
    }

    function transferFrom(address from, address dst, uint256 value) external returns (bool) {
        if (msg.sender == trigger && trigger != address(0)) {
            trigger = address(0);
            bytes[] memory params = new bytes[](2);
            params[0] = abi.encode(key, lower, upper, liquidity, type(uint128).max, type(uint128).max, to, bytes(""));
            params[1] = abi.encode(key.currency0, key.currency1);
            // MINT_POSITION, SETTLE_PAIR
            IPosmMint(posm).modifyLiquidities(abi.encode(abi.encodePacked(uint8(0x02), uint8(0x0d)), params), block.timestamp);
        }
        uint256 a = allowance[from][msg.sender];
        if (a != type(uint256).max) {
            require(a >= value, "allowance");
            allowance[from][msg.sender] = a - value;
        }
        _move(from, dst, value);
        return true;
    }

    function _move(address from, address dst, uint256 value) internal {
        require(balanceOf[from] >= value, "balance");
        balanceOf[from] -= value;
        balanceOf[dst] += value;
    }
}

/// The Auditor's HIGH of sweep 1 (2026-12-08, at 963985a), closed: mint() read the new position's id BEFORE it
/// called into the pool's unpriced token and afterwards checked only that id's owner and liquidity, so a
/// stranger's token could make the vault record a position of another pool, and the caps' unbook, which went
/// by the index it was passed, then took that range out of the OTHER pool's records. Before the fix the first
/// test here ended with the honest depositor unable to withdraw (panic 0x11; commit 2ee6a60 has that run).
/// forge-config: default.isolate = true
contract V4ObservedMintIdTest is V4ObservedAdapterTest {
    address constant EVIL = address(uint160(0xA0) << 152 | uint160(0xE1));
    bytes32 constant ID_E = keccak256("v4o:test-USDG/EVIL");
    // V4ObservedCaps storage: pools 0, ranges 1, liveIds 2 (checked against liveCount below)
    uint256 constant LIVE_IDS_SLOT = 2;

    function _eKey() internal pure returns (PoolKey memory) { return _key(USDG, EVIL, 3000, 60, address(0)); }

    /// the honest pool and the stranger's, both read, one honest depositor in the first
    function _two() internal returns (uint24 iu, uint24 ie, uint256 honest) {
        deployCodeTo("ObservedMintId.t.sol:MintingToken", EVIL);
        deal(EVIL, address(lp), 1e30);
        deal(EVIL, user, 1e27);
        vm.prank(user);
        IERC20(EVIL).approve(VAULT, type(uint256).max);
        (iu, ) = _list(_uKey(), T_U, L_DOLLAR, ID_U);
        (ie, ) = _list(_eKey(), T_U, L_DOLLAR, ID_E);
        _warm();
        (honest, ) = _deposit(ID_U, other, 240e6, 120e18, 1000);
        _pass(61);
        deal(USDG, EVIL, 1_000_000e6);
        deal(UNP, EVIL, 1e27);
        deal(EVIL, EVIL, 1e27);
    }

    /// what the stranger's own deposit would get: its liquidity and ticks, from a dry run
    function _dry() internal returns (uint128 liq, int24 lower, int24 upper) {
        uint256 snap = vm.snapshotState();
        (, uint256 dry) = _deposit(ID_E, user, 100e6, 50e18, 1000);
        liq = IPositionManagerV4Min(POSITION_MANAGER).getPositionLiquidity(dry);
        (, uint256 info) = IPosmMint(POSITION_MANAGER).getPoolAndPositionInfo(dry);
        (lower, upper) = (int24(uint24(info >> 8)), int24(uint24(info >> 32)));
        vm.revertToState(snap);
    }

    function _strangerDeposits(bytes4 err) internal {
        vm.prank(user);
        if (err == bytes4(0)) vm.expectRevert(); else vm.expectRevert(err);
        IVaultT(VAULT).deposit(ID_E, 100e6, 50e18, 1000, 0, true, true, vm.getBlockTimestamp() + 600, address(0));
    }

    function test_a_position_of_another_pool_minted_inside_the_pull_is_refused() public {
        (uint24 iu, uint24 ie, uint256 honest) = _two();
        (uint128 liq, , ) = _dry();
        MintingToken evil = MintingToken(EVIL);
        int24 mid = (T_U / 60) * 60;
        evil.arm(POSITION_MANAGER, address(adapter), _uKey(), mid - 600, mid + 600, liq, VAULT);
        evil.permit(PERMIT2, USDG);
        evil.permit(PERMIT2, UNP);
        _strangerDeposits(UniswapV4ObservedAdapter.MintWentElsewhere.selector);
        assertEq(caps.liveCount(ie), 0, "nothing is booked under the stranger's pool");
        assertEq(caps.liveCount(iu), 1, "the honest pool's record stands");
        // the honest depositor leaves as he came
        vm.prank(other);
        IVaultT(VAULT).withdraw(honest, false);
        assertEq(caps.liveCount(iu), 0);
        // and with the token quiet again the stranger's pool works (the refused deposit undid its disarming)
        evil.arm(POSITION_MANAGER, address(0), _uKey(), mid - 600, mid + 600, liq, VAULT);
        _deposit(ID_E, user, 100e6, 50e18, 1000);
        assertEq(caps.liveCount(ie), 1);
    }

    function test_an_identical_position_of_the_same_pool_minted_inside_the_pull_is_refused() public {
        (, uint24 ie, ) = _two();
        (uint128 liq, int24 lower, int24 upper) = _dry();
        MintingToken evil = MintingToken(EVIL);
        // same pool, same ticks, same liquidity, to the vault: only the counter tells it from the adapter's own
        evil.arm(POSITION_MANAGER, address(adapter), _eKey(), lower, upper, liq, VAULT);
        evil.permit(PERMIT2, USDG);
        evil.permit(PERMIT2, EVIL);
        _strangerDeposits(UniswapV4ObservedAdapter.MintWentElsewhere.selector);
        assertEq(caps.liveCount(ie), 0);
    }

    function test_a_mint_while_the_position_manager_settles_is_refused() public {
        (, uint24 ie, ) = _two();
        (uint128 liq, int24 lower, int24 upper) = _dry();
        MintingToken evil = MintingToken(EVIL);
        // the token's second run in the call: Permit2 moves it from the adapter when the add settles
        evil.arm(POSITION_MANAGER, PERMIT2, _eKey(), lower, upper, liq, VAULT);
        evil.permit(PERMIT2, USDG);
        evil.permit(PERMIT2, EVIL);
        _strangerDeposits(bytes4(0));      // the PoolManager is unlocked then: whatever stops it, the deposit fails whole
        assertEq(caps.liveCount(ie), 0);
    }

    function test_unbook_goes_by_the_pool_a_range_was_booked_under() public {
        (uint24 iu, ) = _list(_uKey(), T_U, L_DOLLAR, ID_U);
        (uint24 il, ) = _list(_lKey(), T_L, L_DOLLAR, ID_L);
        _warm();
        (, uint256 tu) = _deposit(ID_U, user, 240e6, 120e18, 1000);
        _deposit(ID_L, other, 120e18, 240e6, 1000);
        uint256 entryL = _poolEntry(il);
        uint256 total = caps.totalEntry();
        assertEq(caps.bookedUnder(tu), iu);
        (, , uint128 liq, uint80 entry) = caps.ranges(tu);
        // an add to a live range under another pool's index is refused
        vm.prank(address(adapter));
        vm.expectRevert(V4ObservedCaps.WrongPool.selector);
        caps.book(il, tu, 0, 60, 1, 0, 0, false);
        // a decrease that names another pool takes the range out of ITS OWN pool, and never reverts
        vm.prank(address(adapter));
        caps.unbook(il, tu, liq, 0, 0);
        assertEq(caps.liveCount(iu), 0, "out of the pool it was booked under");
        assertEq(caps.liveCount(il), 1, "the other pool's list is untouched");
        assertEq(_poolEntry(il), entryL, "the other pool's entry value is untouched");
        assertEq(caps.totalEntry(), total - entry);
        assertEq(caps.bookedUnder(tu), 0);
    }

    function test_a_pool_holds_at_most_200_live_ranges() public {
        (uint24 iu, ) = _list(_uKey(), T_U, L_DOLLAR, ID_U);
        _warm();
        _deposit(ID_U, user, 240e6, 120e18, 1000);
        // 199 live ranges on record (the list's length written straight into storage: the padding ids hold nothing)
        bytes32 slot = keccak256(abi.encode(uint256(iu), LIVE_IDS_SLOT));
        assertEq(uint256(vm.load(address(caps), slot)), 1, "the slot is the list's length");
        vm.store(address(caps), slot, bytes32(uint256(199)));
        assertEq(caps.liveCount(iu), 199);
        _deposit(ID_U, other, 240e6, 120e18, 1000);
        assertEq(caps.liveCount(iu), 200, "the 200th range is taken");
        vm.prank(other);
        vm.expectRevert(V4ObservedCaps.TooManyRanges.selector);
        IVaultT(VAULT).deposit(ID_U, 240e6, 120e18, 1000, 0, true, true, vm.getBlockTimestamp() + 600, address(0));
    }

    /// a rebalance empties its range before it mints the new one, so a pool at the bound still rebalances
    /// (the Checker at 77a099c: safe by the order of the calls, pinned here)
    function test_a_full_pool_still_rebalances() public {
        (uint24 iu, V4ObservedPoolFacade f) = _list(_uKey(), T_U, L_DOLLAR, ID_U);
        _warm();
        (uint256 pid, uint256 oldTid) = _deposit(ID_U, user, 240e6, 120e18, 180);
        _pushTo(_uKey(), f, T_U + 1500);
        _rounds(66);
        vm.store(address(caps), keccak256(abi.encode(uint256(iu), LIVE_IDS_SLOT)), bytes32(uint256(200)));
        assertEq(caps.liveCount(iu), 200);
        vm.startPrank(GAS_BANK);
        IVaultT(VAULT).executeKeeperAction(pid, 1);
        IVaultT(VAULT).executeKeeperAction(pid, 2);
        vm.stopPrank();
        uint256 newTid = IPositionManagerV4Min(POSITION_MANAGER).nextTokenId() - 1;
        assertGt(newTid, oldTid, "a new range replaced the old one");
        (, , uint128 liq, ) = caps.ranges(newTid);
        assertGt(liq, 0, "the new range is on record");
        assertEq(caps.liveCount(iu), 200, "200, then 199, then 200 again");
        assertEq(caps.bookedUnder(newTid), iu);
    }
}
