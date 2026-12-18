// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "../../interfaces/IPositionAdapter.sol";

interface IPriceReferenceS {
    function quote() external view returns (address);
    function references(address token) external view returns (bytes32 poolId, address pool, address hub, bool tokenIs0);
    function observePair(address token0, address token1, uint32[] calldata secondsAgos) external view returns (int56[] memory);
}
interface IV4FacadeS { function priceReference() external view returns (address); }

/// @notice The prices a stop is judged by (docs/design_v4_stop.md, section 3), as the lowest and the highest
///         of them in ticks: a stop is reached when ALL of them are past it, and its sale's floor is built on
///         whichever pays the seller most, so the two ends are all anybody needs.
library LibStopPrice {
    /// the route kind of a Uniswap V4 pool (AppStorage.ZapRoute)
    uint8 internal constant KIND_V4 = 3;

    error ReferenceUnread();

    /// up. and Uniswap V3 (kinds 1 and 2): the pool's own average and its price now.
    /// Uniswap V4 (kind 3): the curated pools' average of the pair, their price over the last full second,
    /// their price now, and the V4 pool's price now. The facade's own average is not used: it answers only
    /// near the curated price, which is never where a crash is.
    function ends(uint8 kind, IPositionAdapter adapter, address pool, address token0, address token1, uint32 interval)
        internal view returns (int24 low, int24 high)
    {
        low = high = adapter.getCurrentTick(pool);
        if (kind != KIND_V4) return _widen(low, high, adapter.getTWAPTick(pool, interval));

        IPriceReferenceS ref = IPriceReferenceS(IV4FacadeS(pool).priceReference());
        uint32[] memory ago = new uint32[](3);
        ago[0] = interval; ago[1] = 1;
        // reverts when either token has no live curated chain down to the quote, or one too long
        int56[] memory cum = ref.observePair(token0, token1, ago);
        int56 span = int56(uint56(interval));
        int56 sum = cum[2] - cum[0];
        int56 avg = sum / span;
        if (sum < 0 && sum % span != 0) avg--;
        (low, high) = _widen(low, high, avg);
        (low, high) = _widen(low, high, cum[2] - cum[1]);
        (low, high) = _widen(low, high, _levelNow(ref, token0) - _levelNow(ref, token1));
    }

    /// A token's level against the quote at this instant: the walk `observePair` has just made and
    /// checked, on each pool's slot0.
    function _levelNow(IPriceReferenceS ref, address token) private view returns (int56 level) {
        address quote = ref.quote();
        while (token != quote) {
            (, address pool, address hub, bool tokenIs0) = ref.references(token);
            int56 tick = _tickNow(pool);
            level += tokenIs0 ? tick : -tick;
            token = hub;
        }
    }

    /// slot0 answers six words on up. and seven on Uniswap V3, the first two alike: only those are read,
    /// because one walk can cross both.
    function _tickNow(address pool) private view returns (int24 tick) {
        (bool ok, bytes memory answer) = pool.staticcall(abi.encodeWithSignature("slot0()"));
        if (!ok || answer.length < 64) revert ReferenceUnread();
        (, tick) = abi.decode(answer, (uint160, int24));
    }

    /// a difference of two levels can pass the ends of the tick scale; it is cut there, not wrapped
    function _widen(int24 low, int24 high, int56 tick) private pure returns (int24, int24) {
        int24 t = tick > 887272 ? int24(887272) : tick < -887272 ? int24(-887272) : int24(tick);
        return (t < low ? t : low, t > high ? t : high);
    }
}
