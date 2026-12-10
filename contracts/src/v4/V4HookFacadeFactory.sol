// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "./V4HookPoolFacade.sol";

/// @title V4HookFacadeFactory
/// @notice Deploys V4HookPoolFacade for UniswapV4HookAdapter. It exists only because the adapter
///         with the facade's creation code inside it is larger than a contract may be (EIP-170:
///         found in the launch rehearsal of 2026-12-04). It keeps nothing, decides nothing and
///         has no owner: every argument is the caller's, and a facade means something only where
///         an adapter recorded it. Anyone may call it; what they get is a facade nobody reads.
contract V4HookFacadeFactory {
    function create(IPoolManagerMin poolManager, IPairObserver priceReference, PoolKey calldata key, address token0,
        uint24 fee, bool dynamicFee, int24 maxOffsetTicks) external returns (address)
    {
        return address(new V4HookPoolFacade(poolManager, priceReference, key, token0, fee, dynamicFee, maxOffsetTicks));
    }
}
