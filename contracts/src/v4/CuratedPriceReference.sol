// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

interface IVaultReferenceViews {
    function adminSatellite() external view returns (address);
    function approvedPools(bytes32 poolId) external view returns (
        address pool, address token0, address token1, uint24 fee, int24 tickSpacing, bool active,
        address positionAdapter, address rewardAdapter);
    function isCommunityPool(bytes32 poolId) external view returns (bool);
}

interface IObservable {
    function observe(uint32[] calldata secondsAgos)
        external view returns (int56[] memory tickCumulatives, uint160[] memory secondsPerLiquidityCumulativeX128s);
    function fee() external view returns (uint24);
}

/// @title CuratedPriceReference
/// @notice The price of a token in the pools IBEX itself lists, as cumulative ticks.
///
/// Uniswap V4 pools keep no price history, and the vault prices every deposit and every keeper
/// action off a five-minute average. For a V4 pool that average is taken here, from the vault's
/// curated up. and Uniswap V3 pools (design_v4.md, section 5).
///
/// A token's LEVEL is its worth against the quote token (USDG), as a tick: a pool's tick is
/// level(token0) - level(token1). Each priced token has one REFERENCE: a curated pool that pairs it
/// with a hub, the hub having a reference of its own down to the quote. Cumulative ticks add up
/// the same way ticks do, so `observePair` answers in a V3 pool's own terms.
///
/// References are set by the vault's admin satellite only (a queued call there), never by whoever
/// lists a pool: a lister could otherwise point a pool at a reference thin enough to move.
/// A reference is good only while the vault lists its pool as an active, curated pool. When that
/// stops being true every read through it reverts, which stops deposits and keeper actions on the
/// V4 pools that use it; a withdrawal reads no price.
contract CuratedPriceReference {
    struct Reference {
        bytes32 poolId;   // the vault's id of the curated pool
        address pool;
        address hub;      // the pool's other token
        bool tokenIs0;    // whether the priced token is the pool's token0
    }

    /// the longest chain from a token down to the quote, in pools (token -> WETH -> USDG is 2)
    uint256 public constant MAX_HOPS = 3;
    /// the window the vault prices by; a reference must be able to answer for it when it is set
    uint32 public constant HISTORY_SECONDS = 300;

    address public immutable vault;
    /// the token every level is measured against; its own level is 0 and it needs no reference
    address public immutable quote;

    mapping(address => Reference) public references;

    event ReferenceSet(address indexed token, bytes32 indexed poolId, address pool, address hub);
    event ReferenceCleared(address indexed token);

    error NotAdmin();
    error InvalidAddress();
    error QuoteHasNoReference();
    error PoolNotCurated();      // unknown to the vault, removed, or a pool the public listed
    error TokenNotInPool();
    error HubNotPriced();        // the pool's other token has no chain down to the quote
    error NotPriced();           // read of a token with no reference
    error ChainTooLong();
    error ReferenceHasNoHistory(); // the pool cannot answer for the window the vault asks of it

    constructor(address _vault, address _quote) {
        if (_vault == address(0) || _quote == address(0)) revert InvalidAddress();
        vault = _vault;
        quote = _quote;
    }

    modifier onlyAdmin() {
        if (msg.sender != IVaultReferenceViews(vault).adminSatellite()) revert NotAdmin();
        _;
    }

    /// Give `token` the curated pool `poolId` as its reference, or clear it with poolId 0.
    /// The pool's other token must already be priced: the quote itself, or a token with a
    /// reference whose chain reaches the quote without passing through `token`.
    function setReference(address token, bytes32 poolId) external onlyAdmin {
        if (token == address(0)) revert InvalidAddress();
        if (token == quote) revert QuoteHasNoReference();
        if (poolId == bytes32(0)) {
            delete references[token];
            emit ReferenceCleared(token);
            return;
        }
        (address pool, address token0, address token1) = _curated(poolId);
        // a V4 pool's facade reports other pools' average as its own: it can never be a reference
        (bool isFacade, bytes memory answer) = pool.staticcall(abi.encodeWithSignature("priceReference()"));
        if (isFacade && answer.length == 32) revert PoolNotCurated();
        bool tokenIs0 = token == token0;
        if (!tokenIs0 && token != token1) revert TokenNotInPool();
        address hub = tokenIs0 ? token1 : token0;
        // walk the hub's chain as it stands, without this token in it: no loop can be formed
        address t = hub;
        for (uint256 hops = 1; t != quote; ++hops) {
            if (hops >= MAX_HOPS) revert ChainTooLong();
            Reference memory r = references[t];
            if (r.pool == address(0) || t == token) revert HubNotPriced();
            t = r.hub;
        }
        // a pool whose price history is shorter than the vault's window would make every read
        // through it revert in the pool itself; refuse it here, where the cause is plain
        uint32[] memory ago = new uint32[](2);
        ago[0] = HISTORY_SECONDS;
        try IObservable(pool).observe(ago) returns (int56[] memory, uint160[] memory) {} catch {
            revert ReferenceHasNoHistory();
        }
        references[token] = Reference({ poolId: poolId, pool: pool, hub: hub, tokenIs0: tokenIs0 });
        emit ReferenceSet(token, poolId, pool, hub);
    }

    /// Whether `token` has a chain of live references down to the quote.
    function priced(address token) external view returns (bool) {
        address t = token;
        for (uint256 hops; t != quote; ++hops) {
            if (hops >= MAX_HOPS) return false;
            Reference memory r = references[t];
            if (r.pool == address(0) || !_stillCurated(r)) return false;
            t = r.hub;
        }
        return true;
    }

    /// The cumulative ticks a V3 pool of (token0, token1) would report for `secondsAgos`, taken
    /// from the two tokens' references: cumulative(level(token0)) - cumulative(level(token1)).
    function observePair(address token0, address token1, uint32[] calldata secondsAgos)
        external view returns (int56[] memory tickCumulatives)
    {
        tickCumulatives = _cumulativeLevel(token0, secondsAgos);
        int56[] memory b = _cumulativeLevel(token1, secondsAgos);
        for (uint256 i; i < tickCumulatives.length; ++i) tickCumulatives[i] -= b[i];
    }

    /// The swap fees of every reference pool between the two tokens and the quote, in ticks
    /// (hundredths of a percent, rounded up), as they stand now. The curated average of a pair can
    /// sit this far from the pair's price elsewhere with nobody able to profit from closing the
    /// gap, so a V4 pool's bound is sized with it (design_v4.md, section 5).
    function pairFeeTicks(address token0, address token1) external view returns (uint256) {
        return _feeTicks(token0) + _feeTicks(token1);
    }

    function _feeTicks(address token) internal view returns (uint256 sum) {
        address t = token;
        for (uint256 hops; t != quote; ++hops) {
            if (hops >= MAX_HOPS) revert ChainTooLong();
            Reference memory r = references[t];
            if (r.pool == address(0)) revert NotPriced();
            if (!_stillCurated(r)) revert PoolNotCurated();
            sum += (uint256(IObservable(r.pool).fee()) + 99) / 100;
            t = r.hub;
        }
    }

    /// level(token) as cumulative ticks: through each reference pool on the way to the quote,
    /// added when the token is that pool's token0 (tick = level(token) - level(hub)) and
    /// subtracted when it is token1 (tick = level(hub) - level(token)).
    function _cumulativeLevel(address token, uint32[] calldata secondsAgos) internal view returns (int56[] memory cum) {
        cum = new int56[](secondsAgos.length);
        address t = token;
        for (uint256 hops; t != quote; ++hops) {
            if (hops >= MAX_HOPS) revert ChainTooLong();
            Reference memory r = references[t];
            if (r.pool == address(0)) revert NotPriced();
            if (!_stillCurated(r)) revert PoolNotCurated();
            (int56[] memory c, ) = IObservable(r.pool).observe(secondsAgos);
            for (uint256 i; i < cum.length; ++i) cum[i] = r.tokenIs0 ? cum[i] + c[i] : cum[i] - c[i];
            t = r.hub;
        }
    }

    function _curated(bytes32 poolId) internal view returns (address pool, address token0, address token1) {
        bool active;
        (pool, token0, token1, , , active, , ) = IVaultReferenceViews(vault).approvedPools(poolId);
        if (pool == address(0) || !active || IVaultReferenceViews(vault).isCommunityPool(poolId)) revert PoolNotCurated();
    }

    function _stillCurated(Reference memory r) internal view returns (bool) {
        (address pool, , , , , bool active, , ) = IVaultReferenceViews(vault).approvedPools(r.poolId);
        return pool == r.pool && active && !IVaultReferenceViews(vault).isCommunityPool(r.poolId);
    }
}
