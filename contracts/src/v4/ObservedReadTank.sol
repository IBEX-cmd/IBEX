// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import {Position} from "../v2/AppStorage.sol";

/// the views of the vault (the diamond) the tank reads
interface IReadTankVault {
    function adminSatellite() external view returns (address);
    function treasury() external view returns (address);
    function paused() external view returns (bool);
    function getPosition(uint256 positionId) external view returns (Position memory);
    function approvedPools(bytes32 poolId) external view returns (
        address pool, address token0, address token1, uint24 fee, int24 tickSpacing,
        bool active, address positionAdapter, address rewardAdapter);
}

/// the observer's two views the tank reads
interface IReadTankObserver {
    function reader() external view returns (address);
    function median(bytes32 v4PoolId) external view returns (int24);
}

/// an observed pool's facade: the V4 pool id the observer keys its samples by
interface IReadTankFacade {
    function poolId() external view returns (bytes32);
}

/// @title ObservedReadTank
/// @notice Each user pays for the price reads his positions in observed pools need
///         (docs/design_observed_read_tank.md; the owner's decisions of 2026-12-07). A user keeps ETH
///         here (his READ tank, apart from the gas tank of the V2 gas bank). Once a day the observer's
///         reader charges each of his open positions in a pool it reads that position's share of the
///         pool's daily cost, POOL_RATE divided by the number of paid positions the reader counts there,
///         one day ahead, and the tank sends it to the vault's treasury.
///
/// It holds ETH only. Nothing here can move a position or a token of the vault, and no call of the vault
/// depends on it: the reader decides whom to read by it, the keeper whom to act for, the site whom to
/// take new money from. A charge lands only on a position that is open, in a pool listed and active on
/// the observed adapter, in an unpaused vault, whose pool the observer gives a median now (it is being
/// read), and not on the free list. A stolen reader key can state 1 as the count and charge a position at
/// most POOL_RATE a day, into the treasury, never into its own wallet.
contract ObservedReadTank {
    /// the most POOL_RATE can be: the cost of one more pool in a round measured on 2026-12-07 was about
    /// 0.0013 ETH a day (the owner's figure, 2026-12-07)
    uint256 public constant MAX_POOL_RATE = 0.003 ether;
    /// how far ahead of its paid time a position may be charged again
    uint256 public constant SETTLE_AHEAD = 1 hours;
    /// what one charge pays for
    uint256 public constant PERIOD = 1 days;

    IReadTankVault public immutable vault;
    IReadTankObserver public immutable observer;
    /// the observed position adapter (the third V4 adapter): only its pools are charged
    address public immutable adapter;

    /// wei a pool's reads cost a day, shared by its paid positions; set by the vault's admin satellite
    uint256 public poolRate;
    /// a user's read tank, in wei
    mapping(address => uint256) public tank;
    /// the time up to which a position's reads are paid
    mapping(uint256 => uint256) public paidUntil;
    /// pools (the vault's listing ids) whose positions are never charged: their reads stay IBEX's
    mapping(bytes32 => bool) public freePool;

    uint256 private _lock = 1;

    event Deposited(address indexed owner, address indexed from, uint256 amount);
    event Withdrawn(address indexed owner, uint256 amount);
    event Settled(uint256 indexed positionId, address indexed owner, bytes32 indexed poolId,
        uint256 shares, uint256 charge, uint256 paidUntil);
    event PoolRateSet(uint256 poolRate);
    event FreePoolSet(bytes32 indexed poolId, bool free);

    error NotAdmin();
    error NotReader();
    error ZeroAddress();
    error RateTooHigh();
    error NoShares();
    error PositionClosed();
    error FreePool();
    error NotObservedPool();
    error PoolInactive();
    error VaultPaused();
    error NotRead();
    error PaidAhead();
    error TankTooLow();
    error TransferFailed();
    error Reentrancy();

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(address _vault, address _observer, address _adapter) {
        if (_vault == address(0) || _observer == address(0) || _adapter == address(0)) revert ZeroAddress();
        vault = IReadTankVault(_vault);
        observer = IReadTankObserver(_observer);
        adapter = _adapter;
    }

    // ---------- users ----------

    /// Add ETH to `owner`'s read tank. Anyone may pay in for anyone (the deposit form does it for its user).
    function depositFor(address owner) external payable {
        if (owner == address(0)) revert ZeroAddress();
        tank[owner] += msg.value;
        emit Deposited(owner, msg.sender, msg.value);
    }

    /// Take back your own read tank, any time, in full or part. A day already paid stays paid.
    function withdraw(uint256 amount) external nonReentrant {
        tank[msg.sender] -= amount;     // reverts on underflow
        emit Withdrawn(msg.sender, amount);
        (bool ok, ) = msg.sender.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    // ---------- the reader ----------

    /// Charge one position its share of its pool's next day of reads: POOL_RATE / shares, where `shares` is
    /// how many positions in that pool the reader counts as paid this round. Only the observer's reader.
    function settle(uint256 positionId, uint256 shares) external nonReentrant {
        address r = observer.reader();
        if (r == address(0) || msg.sender != r) revert NotReader();
        if (shares == 0) revert NoShares();

        Position memory p = vault.getPosition(positionId);
        if (p.owner == address(0)) revert PositionClosed();
        if (freePool[p.poolId]) revert FreePool();
        (address pool, , , , , bool active, address positionAdapter, ) = vault.approvedPools(p.poolId);
        if (positionAdapter != adapter) revert NotObservedPool();
        if (!active) revert PoolInactive();
        if (vault.paused()) revert VaultPaused();
        // the observer keys samples by the V4 pool id, which the facade (the listing's pool) holds; a failed read
        // of either is NotRead
        bytes32 v4Id;
        try IReadTankFacade(pool).poolId() returns (bytes32 id) { v4Id = id; } catch { revert NotRead(); }
        try observer.median(v4Id) returns (int24) {} catch { revert NotRead(); }

        uint256 until = paidUntil[positionId];
        if (until > block.timestamp + SETTLE_AHEAD) revert PaidAhead();
        uint256 charge = poolRate / shares;
        if (tank[p.owner] < charge) revert TankTooLow();

        tank[p.owner] -= charge;
        until = (until > block.timestamp ? until : block.timestamp) + PERIOD;
        paidUntil[positionId] = until;
        emit Settled(positionId, p.owner, p.poolId, shares, charge, until);
        if (charge != 0) {
            address treasury = vault.treasury();
            if (treasury == address(0)) revert ZeroAddress();
            (bool ok, ) = treasury.call{value: charge, gas: 50_000}("");
            if (!ok) revert TransferFailed();
        }
    }

    // ---------- the admin satellite (queued calls) ----------

    function setPoolRate(uint256 rate) external {
        if (msg.sender != vault.adminSatellite()) revert NotAdmin();
        if (rate > MAX_POOL_RATE) revert RateTooHigh();
        poolRate = rate;
        emit PoolRateSet(rate);
    }

    function setFreePool(bytes32 poolId, bool free) external {
        if (msg.sender != vault.adminSatellite()) revert NotAdmin();
        freePool[poolId] = free;
        emit FreePoolSet(poolId, free);
    }
}
