// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Script.sol";
import "forge-std/StdCheats.sol";
import { CuratedPriceReference } from "../src/v4/CuratedPriceReference.sol";
import { UniswapV4PositionAdapter } from "../src/v4/UniswapV4PositionAdapter.sol";
import { V4PoolFacade, IPoolManagerMin, IPairObserver } from "../src/v4/V4PoolFacade.sol";
import { PoolKey } from "../src/interfaces/IUniswapV4.sol";

interface ISatelliteV4 {
    function owner() external view returns (address);
    function queue(address target, bytes calldata data) external returns (bytes32);
    function execute(address target, bytes calldata data) external returns (bytes memory);
    function eta(bytes32 id) external view returns (uint256);
}
interface IVaultV4 {
    function adminSatellite() external view returns (address);
    function approvedPools(bytes32) external view returns (address, address, address, uint24, int24, bool, address, address);
    function facetAddress(bytes4) external view returns (address);
    function addPoolDirect(bytes32 poolId, address pool, address token0, address token1, uint24 fee, int24 tickSpacing,
        address positionAdapter, address rewardAdapter, address nftManager) external;
    function deposit(bytes32 poolId, uint256 amount0Desired, uint256 amount1Desired, uint24 rangeWidthBps,
        uint256 rebalanceDelay, bool autoSnuggleEnabled, bool autoCompoundEnabled, uint256 deadline, address ref)
        external returns (uint256 positionId);
    function increaseLiquidity(uint256 positionId, uint256 amount0Desired, uint256 amount1Desired, uint256 deadline) external;
    function withdraw(uint256 positionId, bool returnNFT) external;
}
interface IERC20V4 {
    function balanceOf(address) external view returns (uint256);
    function approve(address, uint256) external returns (bool);
}

/// The read-only check of the Uniswap V4 launch (scripts/launch_v4.sh), run before the listing is
/// queued and again before it is executed. It never broadcasts. Whatever exists is checked:
///   REF      the price reference holds THIS build's code (a copy is deployed in simulation with
///            the same constructor arguments and compared byte for byte), and its references are
///            the two the launch names, or still unset;
///   ADAPTER  the same for the position adapter, built on REF;
///   FACADE   the same for the pool's facade, which must be the adapter's own record for the key.
/// With all three and both references set, the LISTING is rehearsed on the live state: queued and
/// executed through the satellite as its owner, then a deposit, Add funds (only if the diamond
/// already routes it through the adapter) and a withdrawal by a made-up user.
///
///   DIAMOND=… USDG=… WETH=… TOKEN0=… TOKEN1=… POOL_FEE=3000 POOL_SPACING=60 POSITION_MANAGER=… \
///   REF=… [ADAPTER=…] [FACADE=…] REF_WETH=<pool id> REF_TOKEN=<pool id> V4_ID=<vault pool id> \
///   forge script script/CheckV4Launch.s.sol:CheckV4Launch --rpc-url $RPC --fork-block-number $(cast block-number --rpc-url $RPC)
contract CheckV4Launch is Script, StdCheats {
    function run() external {
        require(!vm.isContext(VmSafe.ForgeContext.ScriptBroadcast), "this check never broadcasts");
        address diamond = vm.envAddress("DIAMOND");
        address usdg = vm.envAddress("USDG");
        address weth = vm.envAddress("WETH");
        address posm = vm.envAddress("POSITION_MANAGER");
        PoolKey memory key = PoolKey({ currency0: vm.envAddress("TOKEN0"), currency1: vm.envAddress("TOKEN1"),
            fee: uint24(vm.envUint("POOL_FEE")), tickSpacing: int24(int256(vm.envUint("POOL_SPACING"))), hooks: address(0) });
        address token = key.currency0 == usdg ? key.currency1 : key.currency0;      // the pool's token that is not the quote
        require(key.currency0 == usdg || key.currency1 == usdg, "this launch is for a pool against the quote");

        CuratedPriceReference ref = CuratedPriceReference(vm.envAddress("REF"));
        _same(address(ref), address(new CuratedPriceReference(diamond, usdg)), "the price reference");
        require(ref.vault() == diamond && ref.quote() == usdg, "the reference is not this vault's, or not quoted in USDG");
        bool wethSet = _reference(ref, weth, vm.envBytes32("REF_WETH"), "WETH");
        bool tokenSet = _reference(ref, token, vm.envBytes32("REF_TOKEN"), "the pool's token");
        console2.log("price reference: this build's code at", address(ref));

        address adapterAddr = vm.envOr("ADAPTER", address(0));
        if (adapterAddr == address(0)) { console2.log("no adapter yet: checked as far as the reference"); return; }
        UniswapV4PositionAdapter adapter = UniswapV4PositionAdapter(adapterAddr);
        _same(adapterAddr, address(new UniswapV4PositionAdapter(posm, address(ref), diamond)), "the position adapter");
        require(adapter.vault() == diamond && adapter.positionManager() == posm, "the adapter is not this vault's, or not on this PositionManager");
        console2.log("position adapter: this build's code at", adapterAddr);

        address facadeAddr = vm.envOr("FACADE", address(0));
        if (facadeAddr == address(0)) { console2.log("no facade yet: checked as far as the adapter"); return; }
        require(wethSet && tokenSet, "a facade exists but a reference is unset");
        uint24 index = adapter.indexOf(keccak256(abi.encode(key)));
        require(index != 0 && adapter.facades(index) == facadeAddr, "the facade is not the adapter's record for this key");
        V4PoolFacade facade = V4PoolFacade(facadeAddr);
        int24 bound = facade.maxOffsetTicks();
        _same(facadeAddr, address(new V4PoolFacade(IPoolManagerMin(address(adapter.poolManager())), IPairObserver(address(ref)), key, bound)), "the facade");
        uint256 formula = adapter.BASE_OFFSET_TICKS() + (uint256(key.fee) + 99) / 100 + ref.pairFeeTicks(key.currency0, key.currency1);
        console2.log("facade: this build's code at", facadeAddr);
        console2.log("  its bound, in ticks", bound);
        console2.log("  the bound the formula gives in this block", formula);
        require(uint256(int256(bound)) <= formula, "the facade's bound is WIDER than the formula gives now: queue setMaxOffsetTicks first");

        _rehearse(diamond, adapterAddr, facadeAddr, key, index, posm);
    }

    /// `token`'s reference is the pool id the launch names (true), or unset (false). Anything else stops the check.
    function _reference(CuratedPriceReference ref, address token, bytes32 want, string memory what) internal view returns (bool) {
        (bytes32 id, , , ) = ref.references(token);
        if (id == bytes32(0)) { console2.log("  reference not set yet for", what); return false; }
        require(id == want, string.concat("the reference of ", what, " is not the pool this launch names"));
        require(ref.priced(token), string.concat(what, " has its reference but is not priced (a pool removed?)"));
        return true;
    }

    function _same(address onChain, address built, string memory what) internal view {
        require(onChain.code.length > 0, string.concat("no code at the address given for ", what));
        require(keccak256(onChain.code) == keccak256(built.code), string.concat(what, " on chain is NOT this build"));
    }

    function _rehearse(address diamond, address adapter, address facade, PoolKey memory key, uint24 index, address posm) internal {
        bytes32 v4Id = vm.envBytes32("V4_ID");
        IVaultV4 vault = IVaultV4(diamond);
        (address listed, , , , , bool active, , ) = vault.approvedPools(v4Id);
        if (listed == address(0)) {
            ISatelliteV4 sat = ISatelliteV4(vault.adminSatellite());
            bytes memory data = abi.encodeCall(IVaultV4.addPoolDirect,
                (v4Id, facade, key.currency0, key.currency1, index, key.tickSpacing, adapter, address(0), posm));
            bytes32 id = keccak256(abi.encode(diamond, data));
            uint256 eta = sat.eta(id);
            if (eta == 0) { vm.prank(sat.owner()); sat.queue(diamond, data); eta = sat.eta(id); }
            if (block.timestamp < eta) vm.warp(eta);
            vm.prank(sat.owner());
            sat.execute(diamond, data);
            console2.log("the listing was queued and executed through the satellite, in simulation");
            console2.log("the satellite's queue id for the listing:");
            console2.logBytes32(id);
        } else {
            require(listed == facade && active, "the vault lists this id as something else, or as removed");
            console2.log("the pool IS listed on the vault: the rehearsal below runs on the live listing");
        }
        address user = address(uint160(uint256(keccak256("ibex.v4.launch.rehearsal"))));
        uint256 a0 = 10 ** uint256(_decimals(key.currency0)) * (key.currency0 == vm.envAddress("USDG") ? 100 : 1000);
        uint256 a1 = 10 ** uint256(_decimals(key.currency1)) * (key.currency1 == vm.envAddress("USDG") ? 100 : 1000);
        deal(key.currency0, user, 4 * a0);
        deal(key.currency1, user, 4 * a1);
        vm.startPrank(user);
        IERC20V4(key.currency0).approve(diamond, type(uint256).max);
        IERC20V4(key.currency1).approve(diamond, type(uint256).max);
        uint256 id1 = vault.deposit(v4Id, a0, a1, 400, 0, true, true, block.timestamp + 600, address(0));
        bool routed = vault.facetAddress(bytes4(keccak256("listingFeeFor(address)"))) != address(0);
        if (routed) vault.increaseLiquidity(id1, a0, a1, block.timestamp + 600);
        vm.warp(block.timestamp + 1 hours);
        uint256 b0 = IERC20V4(key.currency0).balanceOf(user);
        uint256 b1 = IERC20V4(key.currency1).balanceOf(user);
        vault.withdraw(id1, false);
        vm.stopPrank();
        require(IERC20V4(key.currency0).balanceOf(user) > b0 || IERC20V4(key.currency1).balanceOf(user) > b1, "the withdrawal paid nothing");
        require(IERC20V4(key.currency0).balanceOf(adapter) == 0 && IERC20V4(key.currency1).balanceOf(adapter) == 0, "the adapter kept tokens");
        console2.log(routed ? "rehearsed on the V4 pool: deposit, Add funds, withdrawal; the adapter holds nothing"
                            : "rehearsed on the V4 pool: deposit, withdrawal; the adapter holds nothing. Add funds NOT rehearsed: diamondCut #8 has not executed");
    }

    function _decimals(address t) internal view returns (uint8) {
        (bool ok, bytes memory out) = t.staticcall(abi.encodeWithSignature("decimals()"));
        require(ok && out.length == 32, "a token would not say its decimals");
        return abi.decode(out, (uint8));
    }
}
