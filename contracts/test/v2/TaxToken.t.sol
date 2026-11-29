// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./Listing.t.sol";

interface INFPMLike {
    struct MintParams { address token0; address token1; int24 tickSpacing; int24 tickLower; int24 tickUpper; uint256 amount0Desired; uint256 amount1Desired; uint256 amount0Min; uint256 amount1Min; address recipient; uint256 deadline; uint160 sqrtPriceX96; }
    function mint(MintParams calldata) external payable returns (uint256, uint128, uint256, uint256);
}

/// mode 1: every transfer delivers 5% less. mode 2: only transfers OUT of the pool deliver 5% less (a buy tax).
/// mode 3: wallet transfers deliver 5% less; the pool and the position manager are exempt either way.
contract TaxToken is PlainToken {
    uint8 public mode; address public pool; address public nfpm;
    function set(uint8 m, address p, address n) external { mode = m; pool = p; nfpm = n; }
    function _move(address from, address to, uint256 a) internal override returns (bool) {
        bool taxed = mode == 1 || (mode == 2 && from == pool) || (mode == 3 && from != pool && to != pool && from != nfpm && to != nfpm);
        uint256 cut = taxed ? a * 5 / 100 : 0;
        balanceOf[from] -= a; balanceOf[to] += a - cut; emit Transfer(from, to, a - cut);
        return true;
    }
}

/// @notice Tokens that take a cut in transfer, on a publicly listed pool: which kinds can hold liquidity
///         on the venue at all, and what the vault does with each.
contract TaxTokenTest is ListingTest {
    TaxToken tx_; PlainToken other; address tpool; bytes32 tid;

    function _make(uint8 mode) internal {
        _cut(true, address(rewAdp), FEE);
        tx_ = new TaxToken(); other = new PlainToken();
        tpool = ICLFactoryLike(UP_CL_FACTORY).createPool(address(tx_), address(other), SPACING, PRICE_ONE);
        tx_.set(mode, tpool, UP_NFPM);
        vm.prank(alice);
        tid = lf.listPool{ value: FEE }(address(posAdp), address(tx_), address(other), 200);
        tx_.mint(alice, 1000 ether); other.mint(alice, 1000 ether);
        vm.startPrank(alice);
        tx_.approve(d, type(uint256).max); other.approve(d, type(uint256).max);
        tx_.approve(UP_NFPM, type(uint256).max); other.approve(UP_NFPM, type(uint256).max);
        vm.stopPrank();
        skip(6 minutes);
    }
    function _direct() internal returns (bool ok) {
        (address t0, address t1) = address(tx_) < address(other) ? (address(tx_), address(other)) : (address(other), address(tx_));
        vm.prank(alice);
        try INFPMLike(UP_NFPM).mint(INFPMLike.MintParams(t0, t1, SPACING, -2000, 2000, 10 ether, 10 ether, 0, 0, alice, vm.getBlockTimestamp() + 600, 0)) { ok = true; } catch { ok = false; }
    }
    function _deposit() internal returns (bool ok, uint256 pos) {
        vm.prank(alice);
        try pf.deposit(tid, 10 ether, 10 ether, 2000, 0, false, false, vm.getBlockTimestamp() + 600, address(0)) returns (uint256 p) { ok = true; pos = p; } catch { ok = false; }
    }

    /// A token that delivers less on EVERY transfer cannot hold liquidity on this venue at all: the pool
    /// itself refuses the mint. Nothing for the vault to support; a deposit fails and the depositor keeps everything.
    function test_tax_everyTransfer_cannotProvideLiquidityAnywhere() public {
        _make(1);
        assertFalse(_direct(), "the venue took a mint it was underpaid for");
        uint256 a = tx_.balanceOf(alice); uint256 b = other.balanceOf(alice);
        (bool ok,) = _deposit();
        assertFalse(ok);
        assertEq(tx_.balanceOf(alice), a); assertEq(other.balanceOf(alice), b); assertEq(tx_.balanceOf(d), 0);
    }

    /// A buy tax (the pool's own payouts arrive short): a position opens and exits, the owner is paid
    /// what arrived, and nothing of the token is left in or taken from the vault.
    function test_tax_onThePoolsPayouts_aPositionOpensAndExits() public {
        _make(2);
        assertTrue(_direct());
        uint256 a = tx_.balanceOf(alice);
        (bool ok, uint256 pos) = _deposit();
        assertTrue(ok);
        uint256 put = a - tx_.balanceOf(alice);
        assertEq(tx_.balanceOf(d), 0);
        skip(61);
        a = tx_.balanceOf(alice);
        vm.prank(alice);
        pf.withdraw(pos, false);
        assertApproxEqAbs(tx_.balanceOf(alice) - a, put * 95 / 100, 10, "paid what arrived: the principal less the token's 5%");
        assertEq(tx_.balanceOf(d), 0); assertEq(other.balanceOf(d), 0);
    }

    /// A tax on wallet transfers (pool and position manager exempt): the venue takes a direct mint, but
    /// the vault's adapter is a wallet to the token and comes up short. The deposit fails whole.
    function test_tax_onWalletTransfers_aDepositFailsWhole() public {
        _make(3);
        assertTrue(_direct());
        uint256 a = tx_.balanceOf(alice); uint256 b = other.balanceOf(alice);
        (bool ok,) = _deposit();
        assertFalse(ok);
        assertEq(tx_.balanceOf(alice), a); assertEq(other.balanceOf(alice), b); assertEq(tx_.balanceOf(d), 0);
    }
}
