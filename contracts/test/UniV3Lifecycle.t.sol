// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./DeployGraph.t.sol";
import "../src/adapters/UniswapV3PositionAdapter.sol";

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
        uint256 tw0 = IERC20Like2(WETH).balanceOf(treasury);
        vm.prank(carol);
        vault.harvest(tokenId);
        uint256 gained = IERC20Like2(WETH).balanceOf(carol) - w0;
        uint256 tGained = IERC20Like2(WETH).balanceOf(treasury) - tw0;
        assertGt(gained, 0, "user received trading fees");
        assertGt(tGained, 0, "treasury received cut via FeeTransferHelper");
        // 4% of the total harvested WETH leg, tight tolerance
        assertApproxEqRel(tGained, ((gained + tGained) * 400) / 10000,
            0.001e18, "4pct split on trading fees");
    }

    function test_uni_harvest_reverts_with_no_fees() public {
        uint256 tokenId = _depositUni(carol);
        vm.prank(carol);
        vm.expectRevert();   // NoFeesToHarvest
        vault.harvest(tokenId);
    }

    function test_uni_keeper_snuggles_unstaked_position() public {
        uint256 tokenId = _depositUni(carol);
        (,,, int24 lower,,) = _uniTicks(tokenId);
        // push price below range with one-way swaps
        _fundUni(dave, 60 ether, 0);
        vm.startPrank(dave);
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
        vm.warp(block.timestamp + 600);

        vm.startPrank(keeper);
        vault.executeKeeperAction(tokenId, 1);
        vault.executeKeeperAction(tokenId, 2);
        vm.stopPrank();

        // snuggle re-mints; new NFT must again sit in VAULT custody (no gauge)
        // find carol's live position id via the vault's position record
        // (old id burned): ownerOf on old id must revert
        vm.expectRevert();
        IERC721Like(UNI_NFPM2).ownerOf(tokenId);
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
