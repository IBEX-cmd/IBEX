// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

/// Minimal view of the vault the bank needs (17-field positions tuple).
interface IVaultKeeperMin {
    function positions(uint256 tokenId) external view returns (
        uint256, bytes32, address owner, uint24, int24, int24, bool, bool,
        uint64, uint64, uint32, uint32, uint64, uint128, uint128, uint128, uint128);
    function executeKeeperAction(uint256 tokenId, uint8 actionType) external;
}

/// @title IbexGasBank — trustless-metered keeper-gas prepay
/// @notice Users prefund an ETH gas tank (keyed by POSITION OWNER, so
///         balances survive rebalance id-remaps and cover all of a user's
///         positions). The keeper bot routes its actions THROUGH this
///         contract, which measures the gas on-chain around the real
///         `executeKeeperAction` call and charges exactly what was used —
///         at a price capped against basefee — into a keeper credit the
///         operator withdraws. Nothing about the charge is the operator's
///         claim: the action provably executed, the gas was measured here,
///         and the price cap is enforced here.
/// @dev Trust surface remaining, stated honestly: liveness (the operator
///      must run the bot at all), the flat metering overhead constant
///      (bounded by MAX_OVERHEAD), and post-tx gas refunds accruing to the
///      operator (~dust, audited F5). The vault's own gates make a
///      malicious keeper unable to misplace positions regardless.
contract IbexGasBank {
    IVaultKeeperMin public immutable vault;
    address public owner;                 // ops admin: sets bot, sweeps credit
    address public pendingOwner;          // two-step transfer (audit F6)
    address public bot;                   // only caller of executeAndCharge

    /// flat gas added per charge for what the measured window cannot see
    /// (intrinsic+calldata gas, pre/post bookkeeping, Orbit poster fee;
    /// audited band 50-75k). Bounded by MAX_OVERHEAD.
    uint256 public overheadGas = 60_000;
    uint256 public constant MAX_OVERHEAD = 120_000;
    /// chargeable gas price cap: min(tx.gasprice, basefee * MAX_PRICE_X),
    /// with an absolute fallback if basefee reads 0 (audit F8: a 0 min-
    /// basefee chain config must not disable the cap on an immutable
    /// contract). 1 gwei ~ 40x this chain's current basefee.
    uint256 public constant MAX_PRICE_X = 2;
    uint256 public constant ABS_PRICE_CAP = 1 gwei;
    /// per-OWNER daily charge cap (audit F7: tokenId-keyed caps reset on
    /// every rebalance remap; the tank is owner-keyed, so the cap is too)
    uint256 public constant MAX_CHARGES_PER_DAY = 24;
    /// executeAndCharge refuses to start below this tank level (audit F4:
    /// ~6x a worst-case action at current chain prices, so a clamped
    /// partially-unpaid charge is a rare-spike event, not a strategy)
    uint256 public constant MIN_TANK_WEI = 0.001 ether;

    mapping(address => uint256) public tank;            // posOwner -> wei
    mapping(bytes32 => uint256) public chargesInDay;    // key(posOwner,day) -> count
    uint256 public keeperCredit;                        // accrued, operator-withdrawable
    uint256 private _lock = 1;                          // reentrancy mutex (audit F1)

    event GasDeposited(address indexed posOwner, address indexed funder, uint256 amount);
    event GasWithdrawn(address indexed posOwner, uint256 amount);
    event ActionCharged(uint256 indexed tokenId, address indexed posOwner,
                        uint8 action, uint256 gasUsed, uint256 price, uint256 charge);
    event KeeperCreditWithdrawn(address indexed to, uint256 amount);
    event BotUpdated(address indexed bot);
    event OverheadUpdated(uint256 overheadGas);
    event OwnerTransferStarted(address indexed pendingOwner);
    event OwnerUpdated(address indexed owner);

    error NotOwner();
    error NotBot();
    error Reentrancy();
    error PositionDoesNotExist();
    error TankTooLow();
    error DailyChargeCapReached();
    error TransferFailed();
    error ZeroAddress();

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(address _vault, address _bot) {
        vault = IVaultKeeperMin(_vault);
        owner = msg.sender;
        bot = _bot;
    }

    // ---------- user side ----------

    /// @notice Fund `posOwner`'s gas tank. Anyone may fund any owner (the
    ///         zap flow funds on the depositor's behalf).
    function depositGas(address posOwner) external payable {
        if (posOwner == address(0)) revert ZeroAddress();   // audit F3
        tank[posOwner] += msg.value;
        emit GasDeposited(posOwner, msg.sender, msg.value);
    }

    /// @notice Withdraw your own unused gas budget, any time, in full or part.
    /// @dev If your address is a contract whose receive() reverts, the
    ///      withdrawal reverts (TransferFailed) — funds stay in your tank.
    function withdrawGas(uint256 amount) external nonReentrant {
        tank[msg.sender] -= amount;   // reverts on underflow
        emit GasWithdrawn(msg.sender, amount);              // audit F2: pre-call
        (bool ok, ) = msg.sender.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    // ---------- keeper side ----------

    /// @notice Execute a keeper action through the bank, metering its gas
    ///         on-chain and charging the position owner's tank.
    /// @dev The bank must be an authorized keeper on the vault. The vault
    ///      re-checks every action gate; a bad action reverts here and
    ///      nothing is charged.
    function executeAndCharge(uint256 tokenId, uint8 actionType) external nonReentrant {
        if (msg.sender != bot) revert NotBot();
        uint256 g0 = gasleft();

        address posOwner = _positionOwner(tokenId);
        if (posOwner == address(0)) revert PositionDoesNotExist();
        if (tank[posOwner] < MIN_TANK_WEI) revert TankTooLow();

        bytes32 dayKey = keccak256(abi.encode(posOwner, block.timestamp / 1 days));
        if (chargesInDay[dayKey] >= MAX_CHARGES_PER_DAY) revert DailyChargeCapReached();
        chargesInDay[dayKey] += 1;

        vault.executeKeeperAction(tokenId, actionType);

        uint256 cap = block.basefee * MAX_PRICE_X;
        if (cap == 0 || cap > ABS_PRICE_CAP) cap = ABS_PRICE_CAP;
        uint256 price = tx.gasprice < cap ? tx.gasprice : cap;

        uint256 used = g0 - gasleft() + overheadGas;
        uint256 charge = used * price;
        if (charge > tank[posOwner]) charge = tank[posOwner]; // clamp: tank floor is 0
        tank[posOwner] -= charge;
        keeperCredit += charge;
        emit ActionCharged(tokenId, posOwner, actionType, used, price, charge);
    }

    /// @dev Who owns the position the action names — the tank that is charged.
    ///      V1 keys positions by NFT id (the 17-field tuple); the V2 diamond keys
    ///      them by its own position id and overrides this (IbexGasBankV2).
    ///      The V1 bank on mainnet predates this hook; its bytecode is unchanged
    ///      in behaviour (same call, same field).
    function _positionOwner(uint256 id) internal view virtual returns (address posOwner) {
        (, , posOwner, , , , , , , , , , , , , , ) = vault.positions(id);
    }

    // ---------- ops ----------

    function withdrawKeeperCredit(address to, uint256 amount) external nonReentrant {
        if (msg.sender != owner) revert NotOwner();
        keeperCredit -= amount;      // reverts on underflow
        emit KeeperCreditWithdrawn(to, amount);             // audit F2: pre-call
        (bool ok, ) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }

    function setBot(address _bot) external {
        if (msg.sender != owner) revert NotOwner();
        bot = _bot;
        emit BotUpdated(_bot);
    }

    function setOverheadGas(uint256 _overhead) external {
        if (msg.sender != owner) revert NotOwner();
        require(_overhead <= MAX_OVERHEAD, "overhead>max");
        overheadGas = _overhead;
        emit OverheadUpdated(_overhead);
    }

    /// @dev Two-step transfer (audit F6): a typo can otherwise permanently
    ///      strand keeper credit and brick bot rotation on this immutable
    ///      contract. User tanks are never at risk either way (pull-only).
    function transferOwner(address _pending) external {
        if (msg.sender != owner) revert NotOwner();
        if (_pending == address(0)) revert ZeroAddress();
        pendingOwner = _pending;
        emit OwnerTransferStarted(_pending);
    }

    function acceptOwner() external {
        if (msg.sender != pendingOwner) revert NotOwner();
        owner = pendingOwner;
        pendingOwner = address(0);
        emit OwnerUpdated(owner);
    }
}
