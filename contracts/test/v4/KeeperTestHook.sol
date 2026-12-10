// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import { PoolKey } from "../../src/interfaces/IUniswapV4.sol";

/// A hook for the keeper's fork run on a public pool of the second V4 adapter
/// (tests/fork_vaultkeeper_v4_hooks_public.py; design_v4_second_adapter.md, 14.9, the third LOW).
/// Its code is copied to an address whose low bits give it beforeAddLiquidity and afterAddLiquidity
/// (0xC00), the two permissions the adapter's rule lets through that run inside the vault's add.
/// It has no constructor arguments and no immutables, so its runtime code works at any address.
///   mode 0: does nothing
///   mode 1: refuses every add
///   mode 2: burns about `burn` gas inside every add, then lets it through; with less gas than that left it reverts
contract KeeperTestHook {
    struct MLP { int24 tickLower; int24 tickUpper; int256 liquidityDelta; bytes32 salt; }

    uint8 public mode;
    uint256 public burn;
    uint256 public sink;

    function set(uint8 _mode, uint256 _burn) external { mode = _mode; burn = _burn; }

    function beforeAddLiquidity(address, PoolKey calldata, MLP calldata, bytes calldata) external returns (bytes4) {
        if (mode == 1) revert("no adds");
        if (mode == 2) {
            // the full `burn` or nothing: a hook that runs short of gas fails, so an estimate cannot settle
            // on less than the hook needs
            uint256 left = gasleft();
            require(left > burn + 10_000, "out of gas");
            uint256 stop = left - burn;
            uint256 x = sink;
            while (gasleft() > stop + 5_000) x = uint256(keccak256(abi.encode(x)));
            sink = x;
        }
        return this.beforeAddLiquidity.selector;
    }

    function afterAddLiquidity(address, PoolKey calldata, MLP calldata, int256, int256, bytes calldata)
        external pure returns (bytes4, int256)
    {
        return (this.afterAddLiquidity.selector, 0);
    }
}
