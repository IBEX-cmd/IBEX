// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "./V4ObservedPoolFacade.sol";

/// @title V4ObservedFacadeFactory
/// @notice Deploys V4ObservedPoolFacade for UniswapV4ObservedAdapter, as V4HookFacadeFactory does
///         for the second adapter: the adapter with the facade's creation code inside it would be
///         larger than a contract may be (EIP-170). It keeps nothing, decides nothing and has no
///         owner: every argument is the caller's, and a facade means something only where an
///         adapter recorded it. Anyone may call it; what they get is a facade nobody reads.
contract V4ObservedFacadeFactory {
    function create(IPoolManagerMin poolManager, IPoolObserverMin observer, address priceReference, PoolKey calldata key,
        address token0, uint24 fee, bool dynamicFee, int24 maxOffsetTicks) external returns (address)
    {
        return address(new V4ObservedPoolFacade(poolManager, observer, priceReference, key, token0, fee, dynamicFee,
            maxOffsetTicks));
    }
}
