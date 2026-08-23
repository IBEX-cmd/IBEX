// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./DeployGraph.t.sol";
import "../src/adapters/UniswapV3PositionAdapter.sol";

interface IWETHLike2 {
    function deposit() external payable;
}

interface IERC20Like2 {
    function balanceOf(address) external view returns (uint256);
    function approve(address, uint256) external returns (bool);
    function transfer(address, uint256) external returns (bool);
}

interface ISwapRouter02Like {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }
    // SwapRouter02: NO deadline field
    function exactInputSingle(ExactInputSingleParams calldata) external payable returns (uint256);
}

interface IUniPoolLike {
    function slot0() external view returns (uint160, int24, uint16, uint16, uint16, uint8, bool);
}

interface IERC721Like {
    function ownerOf(uint256) external view returns (address);
}

/// @notice Vault lifecycle on the CANONICAL Uni V3 lane (no gauge): deposit
/// stays unstaked in vault custody, fees accrue and harvest() pays 96%/4%
/// through the FeeTransferHelper, keeper snuggle works, withdraw returns
/// both legs. Fee convention here is INVERTED vs Slipstream: PoolConfig.fee
/// carries the REAL fee tier (100), tickSpacing carries the real spacing (1).
contract UniV3LifecycleTest is DeployGraphTest {
    address constant UNI_POOL = 0x52e65B17fB6E5BA00Ed806f37Afcd2DaA50271Ca; // WETH/USDG fee=100
    address constant UNI_NFPM2 = 0x73991a25C818Bf1f1128dEAaB1492D45638DE0D3;
    address constant UNI_FACTORY = 0x1f7d7550B1b028f7571E69A784071F0205FD2EfA;
    address constant ROUTER02 = 0xCaf681a66D020601342297493863E78C959E5cb2;
    bytes32 constant UNI_POOL_ID = keccak256("uni:WETH/USDG");

    UniswapV3PositionAdapter uniAdapter;
    address carol = makeAddr("carol");
    address dave = makeAddr("dave");

    function setUp() public override {
        super.setUp();
        uniAdapter = new UniswapV3PositionAdapter(UNI_NFPM2, UNI_FACTORY, address(vault));
        // registration cross-validation (audit): REAL fee tier must resolve
        // this pool and the spacing field must match the pool's own
        require(uniAdapter.getPool(WETH, USDG, uint24(100)) == UNI_POOL, "uni pool/fee mismatch");
        require(uniAdapter.getTickSpacing(UNI_POOL) == int24(1), "uni ts mismatch");
        vm.prank(owner);
        // REAL fee tier in the fee field (canonical convention), no reward adapter
        vault.addPoolDirect(
            UNI_POOL_ID, UNI_POOL, WETH, USDG,
            uint24(100), int24(1), address(uniAdapter), address(0), UNI_NFPM2);
    }

    function _fundUni(address who, uint256 wethAmt, uint256 usdgAmt) internal {
        vm.startPrank(UNI_POOL);
        if (wethAmt > 0) IERC20Like2(WETH).transfer(who, wethAmt);
        if (usdgAmt > 0) IERC20Like2(USDG).transfer(who, usdgAmt);
        vm.stopPrank();
    }

    function _depositUni(address who) internal returns (uint256 tokenId) {
        // ts1 pools carry a 10-tick TWAP-spot divergence cap (INT-07) — on a
        // volatile live block the fork state can exceed it and every deposit
        // reverts TWAPSpotDivergence. Warp so TWAP converges to spot first.
        vm.warp(block.timestamp + 600);
        _fundUni(who, 0.05 ether, 100e6);
        vm.startPrank(who);
        IERC20Like2(WETH).approve(address(vault), type(uint256).max);
        IERC20Like2(USDG).approve(address(vault), type(uint256).max);
        tokenId = vault.deposit(
            UNI_POOL_ID, 0.05 ether, 100e6,
            uint24(60),           // 60 ticks on ts1 (0.6%)
            0, true, true,
            block.timestamp + 1800, address(0));
        vm.stopPrank();
    }

    function _swapBothWays(address who, uint256 wethIn) internal {
        _fundUni(who, wethIn, 0);
        vm.startPrank(who);
        IERC20Like2(WETH).approve(ROUTER02, type(uint256).max);
        IERC20Like2(USDG).approve(ROUTER02, type(uint256).max);
        uint256 got = ISwapRouter02Like(ROUTER02).exactInputSingle(
            ISwapRouter02Like.ExactInputSingleParams(WETH, USDG, 100, who, wethIn, 0, 0));
        ISwapRouter02Like(ROUTER02).exactInputSingle(
            ISwapRouter02Like.ExactInputSingleParams(USDG, WETH, 100, who, got, 0, 0));
        vm.stopPrank();
    }

    function test_uni_adapter_reads() public view {
        assertEq(uniAdapter.getPool(WETH, USDG, 100), UNI_POOL, "pool by REAL fee");
        assertEq(uniAdapter.getTickSpacing(UNI_POOL), int24(1));
        assertTrue(uniAdapter.getTWAPTick(UNI_POOL, 300) != 0, "TWAP readable");
    }

    function test_uni_deposit_stays_in_vault_custody() public {
        uint256 tokenId = _depositUni(carol);
        // no gauge exists: the NFT must remain owned by the VAULT, unstaked
        assertEq(IERC721Like(UNI_NFPM2).ownerOf(tokenId), address(vault), "vault custody");
        (,, uint24 fee,,, uint128 liq) = uniAdapter.getPosition(tokenId);
        assertEq(fee, 100, "REAL fee tier from positions()");
        assertGt(liq, 0);
    }

    function test_uni_fees_accrue_harvest_splits_96_4() public {
        uint256 tokenId = _depositUni(carol);
        // trade through the position's range to accrue fees both ways
        _swapBothWays(dave, 5 ether);
        uint256 w0 = IERC20Like2(WETH).balanceOf(carol);
        uint256 u0 = IERC20Like2(USDG).balanceOf(carol);
        uint256 tw0 = IERC20Like2(WETH).balanceOf(treasury);
        uint256 tu0 = IERC20Like2(USDG).balanceOf(treasury);
        vm.prank(carol);
        vault.harvest(tokenId);
        uint256 gained = IERC20Like2(WETH).balanceOf(carol) - w0;
        uint256 gainedU = IERC20Like2(USDG).balanceOf(carol) - u0;
        uint256 tGained = IERC20Like2(WETH).balanceOf(treasury) - tw0;
        uint256 tGainedU = IERC20Like2(USDG).balanceOf(treasury) - tu0;
        // BOTH legs must flow (audit: the fee pipeline is silent-forgo by
        // design — a stranded USDG leg produced zero reverts and was
        // invisible to a WETH-only assertion)
        assertGt(gained, 0, "user received WETH fees");
        assertGt(gainedU, 0, "user received USDG fees");
        assertGt(tGained, 0, "treasury WETH cut via FeeTransferHelper");
        assertGt(tGainedU, 0, "treasury USDG cut via FeeTransferHelper");
        assertApproxEqRel(tGained, ((gained + tGained) * 400) / 10000,
            0.001e18, "4pct split WETH leg");
        assertApproxEqRel(tGainedU, ((gainedU + tGainedU) * 400) / 10000,
            0.001e18, "4pct split USDG leg");
    }

    function test_uni_harvest_reverts_with_no_fees() public {
        uint256 tokenId = _depositUni(carol);
        vm.prank(carol);
        vm.expectRevert();   // NoFeesToHarvest
        vault.harvest(tokenId);
    }

    function _pushUniBelow(int24 lower) internal {
        // wrap fresh WETH (audit: borrowing push capital from the pool is
        // the live-state-drift pattern that broke the slipstream suite)
        vm.deal(dave, 70 ether);
        vm.startPrank(dave);
        IWETHLike2(WETH).deposit{value: 65 ether}();
        IERC20Like2(WETH).approve(ROUTER02, type(uint256).max);
        for (uint256 i; i < 40; ++i) {
            (, int24 t,,,,,) = IUniPoolLike(UNI_POOL).slot0();
            if (t < lower - 5) break;
            ISwapRouter02Like(ROUTER02).exactInputSingle(
                ISwapRouter02Like.ExactInputSingleParams(WETH, USDG, 100, dave, 1.5 ether, 0, 0));
        }
        vm.stopPrank();
        (, int24 tickNow,,,,,) = IUniPoolLike(UNI_POOL).slot0();
        assertTrue(tickNow < lower, "push failed");
    }

    function test_uni_keeper_snuggles_unstaked_position() public {
        uint256 tokenId = _depositUni(carol);
        (,,, int24 lower,,) = _uniTicks(tokenId);
        _pushUniBelow(lower);
        vm.warp(block.timestamp + 600);

        vm.startPrank(keeper);
        vault.executeKeeperAction(tokenId, 1);
        vault.executeKeeperAction(tokenId, 2);
        vm.stopPrank();

        // audit: proving only 'old NFT burned' passes even if the re-mint
        // produced garbage. Assert the FULL post-state: a new id is recorded
        // for carol, it sits in VAULT custody, carries real liquidity, and
        // its range moved toward the pushed price.
        vm.expectRevert();
        IERC721Like(UNI_NFPM2).ownerOf(tokenId);
        uint256 newId = vault.userPositions(carol, 0);
        assertTrue(newId != 0 && newId != tokenId, "new position recorded");
        assertEq(IERC721Like(UNI_NFPM2).ownerOf(newId), address(vault), "vault custody");
        (,,, int24 nLower, int24 nUpper, uint128 nLiq) = _uniTicks(newId);
        assertGt(nLiq, 0, "re-mint carries real liquidity");
        assertTrue(nLower != lower, "range moved");
        (, int24 tickNow,,,,,) = IUniPoolLike(UNI_POOL).slot0();
        assertTrue(nLower - 120 <= tickNow && tickNow <= nUpper + 120,
            "new range near current price");
    }

    function test_uni_manual_snuggle_by_user() public {
        uint256 tokenId = _depositUni(carol);
        (,,, int24 lower,,) = _uniTicks(tokenId);
        _pushUniBelow(lower);
        vm.warp(block.timestamp + 600);
        vm.prank(carol);
        vault.manualSnuggle(tokenId);
        uint256 newId = vault.userPositions(carol, 0);
        assertTrue(newId != tokenId, "manual snuggle re-minted");
        assertEq(IERC721Like(UNI_NFPM2).ownerOf(newId), address(vault));
        (,,,,, uint128 nLiq) = _uniTicks(newId);
        assertGt(nLiq, 0);
    }

    function test_uni_withdraw_returning_nft_to_user() public {
        // audit: the uni returnNFT path is a different branch than
        // slipstream (no gauge unstake; direct NFPM.safeTransferFrom out of
        // vault custody) and was never tested — a user exit path
        uint256 tokenId = _depositUni(carol);
        vm.warp(block.timestamp + 1 days);
        vm.prank(carol);
        vault.withdraw(tokenId, true);
        assertEq(IERC721Like(UNI_NFPM2).ownerOf(tokenId), carol, "user holds the NFT");
    }

    function test_uni_referred_harvest_pays_referrer() public {
        // audit: trading-fee referral (the ONLY referral revenue on the uni
        // lane) was untested in every suite — silent-fallback design
        vm.warp(block.timestamp + 600);   // TWAP convergence (see _depositUni)
        _fundUni(carol, 0.05 ether, 100e6);
        vm.startPrank(carol);
        IERC20Like2(WETH).approve(address(vault), type(uint256).max);
        IERC20Like2(USDG).approve(address(vault), type(uint256).max);
        uint256 tokenId = vault.deposit(
            UNI_POOL_ID, 0.05 ether, 100e6, uint24(60), 0, true, true,
            block.timestamp + 1800, dave);   // dave refers carol
        vm.stopPrank();
        _swapBothWays(makeAddr("erin"), 5 ether);
        uint256 d0 = IERC20Like2(WETH).balanceOf(dave);
        uint256 dU0 = IERC20Like2(USDG).balanceOf(dave);
        vm.prank(carol);
        vault.harvest(tokenId);
        assertGt(IERC20Like2(WETH).balanceOf(dave) - d0, 0, "referrer paid WETH");
        assertGt(IERC20Like2(USDG).balanceOf(dave) - dU0, 0, "referrer paid USDG");
    }

    function test_uni_withdraw_returns_both_legs() public {
        uint256 tokenId = _depositUni(carol);
        vm.warp(block.timestamp + 1 days);
        uint256 w0 = IERC20Like2(WETH).balanceOf(carol);
        uint256 u0 = IERC20Like2(USDG).balanceOf(carol);
        vm.prank(carol);
        vault.withdraw(tokenId, false);
        assertGt(IERC20Like2(WETH).balanceOf(carol) - w0, 0.001 ether, "WETH leg");
        assertGt(IERC20Like2(USDG).balanceOf(carol) - u0, 1e6, "USDG leg");
    }

    function _uniTicks(uint256 tokenId) internal view
        returns (address t0, address t1, uint24 fee, int24 lower, int24 upper, uint128 liq)
    {
        (t0, t1, fee, lower, upper, liq) = uniAdapter.getPosition(tokenId);
    }
}
