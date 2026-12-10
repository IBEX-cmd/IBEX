// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "../../src/v4/UniswapV4PositionAdapter.sol";
import "../../src/v4/CuratedPriceReference.sol";

interface IVaultTax {
    function adminSatellite() external view returns (address);
    function addPoolDirect(bytes32 poolId, address pool, address token0, address token1, uint24 fee, int24 tickSpacing,
        address positionAdapter, address rewardAdapter, address nftManager) external;
    function deposit(bytes32 poolId, uint256 amount0Desired, uint256 amount1Desired, uint24 rangeWidthBps,
        uint256 rebalanceDelay, bool autoSnuggleEnabled, bool autoCompoundEnabled, uint256 deadline, address ref)
        external returns (uint256 positionId);
    function withdraw(uint256 positionId, bool returnNFT) external;
}
interface INfpmTax { function factory() external view returns (address); }
interface IV3FactoryTax { function createPool(address a, address b, uint24 fee) external returns (address); }
interface IV3PoolTax {
    function initialize(uint160 sqrtPriceX96) external;
    function mint(address recipient, int24 tickLower, int24 tickUpper, uint128 amount, bytes calldata data) external returns (uint256, uint256);
    function increaseObservationCardinalityNext(uint16 n) external;
}
interface IPoolManagerTax { function initialize(PoolKey memory key, uint160 sqrtPriceX96) external returns (int24 tick); }

/// A token that keeps a share of every transfer for its maker once the tax is switched on.
contract TaxedToken {
    string public constant name = "Taxed";
    string public constant symbol = "TAX";
    uint8 public constant decimals = 18;
    uint256 public totalSupply = 1e30;
    uint256 public taxBps;
    address immutable maker;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);
    constructor() { maker = msg.sender; balanceOf[msg.sender] = 1e30; }
    function setTax(uint256 bps) external { require(msg.sender == maker); taxBps = bps; }
    function approve(address spender, uint256 value) external returns (bool) {
        allowance[msg.sender][spender] = value;
        emit Approval(msg.sender, spender, value);
        return true;
    }
    function transfer(address to, uint256 value) external returns (bool) { _move(msg.sender, to, value); return true; }
    function transferFrom(address from, address to, uint256 value) external returns (bool) {
        uint256 a = allowance[from][msg.sender];
        if (a != type(uint256).max) allowance[from][msg.sender] = a - value;
        _move(from, to, value);
        return true;
    }
    function _move(address from, address to, uint256 value) internal {
        uint256 cut = from == maker ? 0 : value * taxBps / 10_000;
        balanceOf[from] -= value;
        balanceOf[maker] += cut;
        balanceOf[to] += value - cut;
        emit Transfer(from, to, value - cut);
    }
}

/// What a token that taxes its own transfers does in a V4 pool the vault lists (it can get there
/// only if IBEX gave it a curated price). Uniswap V4 does not take such a token: the PoolManager
/// credits what arrived, the position is owed more, and the whole call reverts.
contract V4TaxedTokenTest is Test {
    uint256 constant FORK_BLOCK = 127_300_000;
    address constant VAULT = 0xB5F57050a16FA7054FDf59b241F34Ac99b713369;
    address constant POOL_MANAGER = 0x8366a39CC670B4001A1121B8F6A443A643e40951;
    address constant POSITION_MANAGER = 0x58daec3116aae6D93017bAAea7749052E8a04fA7;
    address constant USDG = 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168;
    address constant UNI_NFPM = 0x73991a25C818Bf1f1128dEAaB1492D45638DE0D3;
    address constant UNI_ADAPTER = 0xC0BE610B9FD0c20aBF83868F8B969Cc5F93BE5d1;

    TaxedToken tax;
    UniswapV4PositionAdapter adapter;
    address facade;
    address t0; address t1;
    bytes32 immutable V4_ID = keccak256("v4:TAX/USDG");
    address user = address(0xA11CE);

    function uniswapV3MintCallback(uint256 owed0, uint256 owed1, bytes calldata) external {
        if (owed0 > 0) IERC20(t0).transfer(msg.sender, owed0);
        if (owed1 > 0) IERC20(t1).transfer(msg.sender, owed1);
    }

    function setUp() public {
        vm.rollFork(FORK_BLOCK);
        address satellite = IVaultTax(VAULT).adminSatellite();
        tax = new TaxedToken();
        (t0, t1) = address(tax) < USDG ? (address(tax), USDG) : (USDG, address(tax));
        // one TAX = one USDG: raw token1 per raw token0 is 1e-12 or 1e12
        uint160 sqrtP = t0 == address(tax) ? uint160((uint256(1) << 96) / 1e6) : uint160((uint256(1) << 96) * 1e6);
        // a curated Uniswap V3 pool of the token, with liquidity and five minutes of history, to price it
        address v3 = IV3FactoryTax(INfpmTax(UNI_NFPM).factory()).createPool(t0, t1, 3000);
        IV3PoolTax(v3).initialize(sqrtP);
        deal(USDG, address(this), 1_000_000e6);
        IV3PoolTax(v3).mint(address(this), -887220, 887220, 1e15, "");
        vm.warp(block.timestamp + 600);
        bytes32 v3Id = keccak256("uni:TAX/USDG:f3000");
        CuratedPriceReference ref = new CuratedPriceReference(VAULT, USDG);
        vm.startPrank(satellite);
        IVaultTax(VAULT).addPoolDirect(v3Id, v3, t0, t1, 3000, 60, UNI_ADAPTER, address(0), UNI_NFPM);
        ref.setReference(address(tax), v3Id);
        vm.stopPrank();
        // the V4 pool of the same pair, at the same price, listed through the adapter
        PoolKey memory key = PoolKey({ currency0: t0, currency1: t1, fee: 3000, tickSpacing: 60, hooks: address(0) });
        IPoolManagerTax(POOL_MANAGER).initialize(key, sqrtP);
        adapter = new UniswapV4PositionAdapter(POSITION_MANAGER, address(ref), VAULT);
        uint24 index;
        (index, facade) = adapter.register(key);
        vm.prank(satellite);
        IVaultTax(VAULT).addPoolDirect(V4_ID, facade, t0, t1, index, 60, address(adapter), address(0), POSITION_MANAGER);
        tax.transfer(user, 100_000e18);
        deal(USDG, user, 100_000e6);
        vm.startPrank(user);
        tax.approve(VAULT, type(uint256).max);
        IERC20(USDG).approve(VAULT, type(uint256).max);
        vm.stopPrank();
    }

    function _amounts() internal view returns (uint256 a0, uint256 a1) {
        (a0, a1) = t0 == address(tax) ? (uint256(1_000e18), uint256(1_000e6)) : (uint256(1_000e6), uint256(1_000e18));
    }

    function _nothingStuck() internal view {
        assertEq(tax.balanceOf(address(adapter)), 0, "adapter holds no TAX");
        assertEq(IERC20(USDG).balanceOf(address(adapter)), 0, "adapter holds no USDG");
    }

    function test_a_deposit_of_a_taxed_token_is_refused_whole() public {
        tax.setTax(200);
        (uint256 a0, uint256 a1) = _amounts();
        uint256 taxBefore = tax.balanceOf(user);
        uint256 usdgBefore = IERC20(USDG).balanceOf(user);
        // the PoolManager is paid less than the position owes it, and says so
        vm.expectRevert(bytes4(keccak256("CurrencyNotSettled()")));
        vm.prank(user);
        IVaultTax(VAULT).deposit(V4_ID, a0, a1, 400, 0, true, true, block.timestamp + 600, address(0));
        assertEq(tax.balanceOf(user), taxBefore, "no TAX left the user");
        assertEq(IERC20(USDG).balanceOf(user), usdgBefore, "no USDG left the user");
        _nothingStuck();
    }

    /// A position opened before the token began to tax can still be closed: the adapter and the
    /// vault each pass on what arrived, so the owner gets less (three taxed transfers) and nobody
    /// else's tokens make up the difference.
    function test_withdraw_after_the_tax_is_switched_on() public {
        (uint256 a0, uint256 a1) = _amounts();
        vm.prank(user);
        uint256 id = IVaultTax(VAULT).deposit(V4_ID, a0, a1, 400, 0, true, true, block.timestamp + 600, address(0));
        _nothingStuck();
        vm.warp(block.timestamp + 1 hours);      // past the vault's minimum hold time
        vm.roll(block.number + 36_000);
        tax.transfer(VAULT, 500e18);             // TAX in the vault that is not this position's
        tax.setTax(200);
        uint256 taxBefore = tax.balanceOf(user);
        uint256 usdgBefore = IERC20(USDG).balanceOf(user);
        uint256 vaultTax = tax.balanceOf(VAULT);
        vm.prank(user);
        IVaultTax(VAULT).withdraw(id, false);
        uint256 got = tax.balanceOf(user) - taxBefore;
        emit log_named_uint("TAX back to the user, of 1,000 deposited", got);
        assertGt(got, 850e18, "most of it comes back");
        assertLt(got, 960e18, "less the entry and exit fees and three taxed transfers");
        assertGt(IERC20(USDG).balanceOf(user), usdgBefore, "the untaxed side comes back");
        assertGe(tax.balanceOf(VAULT), vaultTax, "the vault paid out no TAX that was not this position's");
        _nothingStuck();
    }
}
