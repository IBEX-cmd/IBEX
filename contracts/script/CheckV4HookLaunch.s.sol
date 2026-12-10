// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Script.sol";
import "forge-std/StdCheats.sol";
import { CuratedPriceReference } from "../src/v4/CuratedPriceReference.sol";
import { UniswapV4HookAdapter } from "../src/v4/UniswapV4HookAdapter.sol";
import { V4HookPoolFacade } from "../src/v4/V4HookPoolFacade.sol";
import { V4HookFacadeFactory } from "../src/v4/V4HookFacadeFactory.sol";
import { IPoolManagerMin, IPairObserver } from "../src/v4/V4PoolFacade.sol";
import { PoolKey } from "../src/interfaces/IUniswapV4.sol";
import { ISatelliteV4, IVaultV4, IERC20V4 } from "./CheckV4Launch.s.sol";

/// The read-only check of the second V4 adapter's launch (scripts/launch_v4_hooks.sh), run before
/// the adapter is deployed, before the listing is queued and again before it is executed. It
/// never broadcasts. Whatever exists is checked:
///   REF      the live price reference holds THIS build's code (a copy is deployed in simulation
///            with the same constructor arguments and compared byte for byte) and prices both of
///            the pool's tokens, WETH standing for native ETH;
///   FACTORY  the facade factory holds this build's code;
///   ADAPTER  the same for the second position adapter, built on REF, on WETH and on FACTORY;
///   FACADE   the same for the pool's facade, which must be the adapter's own record for the key
///            and must show the token0, the fee and the dynamic-fee flag the key implies.
/// With all three the LISTING is rehearsed on the live state: queued and executed through the
/// satellite as its owner, then a deposit, Add funds and a withdrawal by a made-up user.
///
///   DIAMOND=… USDG=… WETH=… CURRENCY0=… CURRENCY1=… POOL_FEE=500 POOL_SPACING=10 HOOKS=… POSITION_MANAGER=… \
///   REF=… [FACTORY=…] [ADAPTER=…] [FACADE=…] V4_ID=<vault pool id> \
///   forge script script/CheckV4HookLaunch.s.sol:CheckV4HookLaunch --rpc-url $RPC --fork-block-number $(cast block-number --rpc-url $RPC)
contract CheckV4HookLaunch is Script, StdCheats {
    uint24 constant DYNAMIC_FEE_FLAG = 0x800000;

    function run() external {
        require(!vm.isContext(VmSafe.ForgeContext.ScriptBroadcast), "this check never broadcasts");
        address diamond = vm.envAddress("DIAMOND");
        address usdg = vm.envAddress("USDG");
        address weth = vm.envAddress("WETH");
        address posm = vm.envAddress("POSITION_MANAGER");
        PoolKey memory key = PoolKey({ currency0: vm.envAddress("CURRENCY0"), currency1: vm.envAddress("CURRENCY1"),
            fee: uint24(vm.envUint("POOL_FEE")), tickSpacing: int24(int256(vm.envUint("POOL_SPACING"))), hooks: vm.envAddress("HOOKS") });
        address token0 = key.currency0 == address(0) ? weth : key.currency0;      // what the vault holds for currency0
        bool dynamicFee = key.fee == DYNAMIC_FEE_FLAG;

        CuratedPriceReference ref = CuratedPriceReference(vm.envAddress("REF"));
        _same(address(ref), address(new CuratedPriceReference(diamond, usdg)), "the price reference");
        require(ref.vault() == diamond && ref.quote() == usdg, "the reference is not this vault's, or not quoted in USDG");
        require(ref.priced(token0) && ref.priced(key.currency1), "the reference does not price both of the pool's tokens");
        console2.log("price reference: this build's code, pricing both tokens, at", address(ref));

        address factory = vm.envOr("FACTORY", address(0));
        if (factory == address(0)) { console2.log("no facade factory yet: checked as far as the reference"); return; }
        _same(factory, address(new V4HookFacadeFactory()), "the facade factory");
        console2.log("facade factory: this build's code at", factory);

        address adapterAddr = vm.envOr("ADAPTER", address(0));
        if (adapterAddr == address(0)) { console2.log("no adapter yet: checked as far as the facade factory"); return; }
        UniswapV4HookAdapter adapter = UniswapV4HookAdapter(payable(adapterAddr));
        _same(adapterAddr, address(new UniswapV4HookAdapter(posm, address(ref), diamond, weth, factory)), "the position adapter");
        require(adapter.vault() == diamond && adapter.positionManager() == posm && adapter.weth() == weth
            && address(adapter.facadeFactory()) == factory,
            "the adapter is not this vault's, not on this PositionManager, not on this WETH, or not on this factory");
        require(adapterAddr.code.length <= 24_576, "the adapter is over the chain's contract size limit");
        console2.log("position adapter: this build's code at", adapterAddr);

        address facadeAddr = vm.envOr("FACADE", address(0));
        if (facadeAddr == address(0)) { console2.log("no facade yet: checked as far as the adapter"); return; }
        uint24 index = adapter.indexOf(keccak256(abi.encode(key)));
        require(index != 0 && adapter.facades(index) == facadeAddr, "the facade is not the adapter's record for this key");
        V4HookPoolFacade facade = V4HookPoolFacade(facadeAddr);
        int24 bound = facade.maxOffsetTicks();
        uint24 shownFee = facade.fee();
        require(facade.token0() == token0 && facade.token1() == key.currency1 && facade.currency0() == key.currency0,
            "the facade's tokens are not the key's");
        require(facade.dynamicFee() == dynamicFee, "the facade's dynamic-fee flag is not the key's");
        require(dynamicFee ? shownFee <= adapter.MAX_POOL_FEE() : shownFee == key.fee, "the facade's fee is not what the key implies");
        _same(facadeAddr, address(new V4HookPoolFacade(IPoolManagerMin(address(adapter.poolManager())), IPairObserver(address(ref)), key,
            token0, shownFee, dynamicFee, bound)), "the facade");
        // (a fee the hook sets counts as nothing in the bound)
        uint256 formula = adapter.BASE_OFFSET_TICKS() + (dynamicFee ? 0 : (uint256(shownFee) + 99) / 100) + ref.pairFeeTicks(token0, key.currency1);
        console2.log("facade: this build's code at", facadeAddr);
        console2.log("  its bound, in ticks", bound);
        console2.log("  the bound the formula gives in this block", formula);
        require(uint256(int256(bound)) <= formula, "the facade's bound is WIDER than the formula gives now: queue setMaxOffsetTicks first");

        _rehearse(diamond, adapterAddr, facadeAddr, token0, key, index, posm);
    }

    function _same(address onChain, address built, string memory what) internal view {
        require(onChain.code.length > 0, string.concat("no code at the address given for ", what));
        require(keccak256(onChain.code) == keccak256(built.code), string.concat(what, " on chain is NOT this build"));
    }

    function _rehearse(address diamond, address adapter, address facade, address token0, PoolKey memory key, uint24 index, address posm) internal {
        bytes32 v4Id = vm.envBytes32("V4_ID");
        IVaultV4 vault = IVaultV4(diamond);
        (address listed, , , , , bool active, , ) = vault.approvedPools(v4Id);
        if (listed == address(0)) {
            ISatelliteV4 sat = ISatelliteV4(vault.adminSatellite());
            bytes memory data = abi.encodeCall(IVaultV4.addPoolDirect,
                (v4Id, facade, token0, key.currency1, index, key.tickSpacing, adapter, address(0), posm));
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
        address user = address(uint160(uint256(keccak256("ibex.v4.hooks.launch.rehearsal"))));
        address usdg = vm.envAddress("USDG");
        // about 150 dollars a side: a twentieth of a WETH, or 150 of the quote, or 1000 of anything else
        uint256 a0 = _amount(token0, usdg, vm.envAddress("WETH"));
        uint256 a1 = _amount(key.currency1, usdg, vm.envAddress("WETH"));
        // what the adapter holds before: a stranger can send it a token at any time and it never sends out
        // what it held before a call, so the rule is "the tokens as before, the ETH no more than before", not "nothing" (Checker, 2026-12-04)
        uint256[3] memory held = [IERC20V4(token0).balanceOf(adapter), IERC20V4(key.currency1).balanceOf(adapter), adapter.balance];
        deal(token0, user, 4 * a0);
        deal(key.currency1, user, 4 * a1);
        vm.startPrank(user);
        _approve(token0, diamond);
        _approve(key.currency1, diamond);
        uint256 id1 = vault.deposit(v4Id, a0, a1, 400, 0, true, true, block.timestamp + 600, address(0));
        vault.increaseLiquidity(id1, a0, a1, block.timestamp + 600);
        vm.warp(block.timestamp + 1 hours);
        uint256 b0 = IERC20V4(token0).balanceOf(user);
        uint256 b1 = IERC20V4(key.currency1).balanceOf(user);
        vault.withdraw(id1, false);
        vm.stopPrank();
        require(IERC20V4(token0).balanceOf(user) > b0 || IERC20V4(key.currency1).balanceOf(user) > b1, "the withdrawal paid nothing");
        // the two tokens exactly as before (more = it kept something, less = it sent out what another
        // position is owed); ETH may fall: a forced wei is wrapped and goes to the vault
        require(IERC20V4(token0).balanceOf(adapter) == held[0] && IERC20V4(key.currency1).balanceOf(adapter) == held[1]
            && adapter.balance <= held[2], "the adapter kept tokens or ETH, or sent out tokens it held before");
        require(user.balance == 0, "the user was paid in ETH: the vault pays WETH");
        console2.log("rehearsed on the pool: deposit, Add funds, withdrawal; the adapter kept nothing");
    }

    function _amount(address token, address usdg, address weth) internal view returns (uint256) {
        uint256 unit = 10 ** uint256(_decimals(token));
        if (token == weth) return unit / 20;
        return unit * (token == usdg ? 150 : 1000);
    }

    /// (low-level: a token whose approve returns nothing must not stop the check)
    function _approve(address token, address spender) internal {
        (bool ok, ) = token.call(abi.encodeWithSignature("approve(address,uint256)", spender, type(uint256).max));
        require(ok, "approve failed");
    }

    function _decimals(address t) internal view returns (uint8) {
        (bool ok, bytes memory out) = t.staticcall(abi.encodeWithSignature("decimals()"));
        require(ok && out.length == 32, "a token would not say its decimals");
        return abi.decode(out, (uint8));
    }
}
