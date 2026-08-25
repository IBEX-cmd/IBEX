// SPDX-License-Identifier: MIT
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
///      must run the bot at all) and the flat metering overhead constant.
///      The vault's own gates make a malicious keeper unable to misplace
///      positions regardless.
contract IbexGasBank {
    IVaultKeeperMin public immutable vault;
    address public owner;                 // ops admin: sets bot, sweeps credit
    address public bot;                   // only caller of executeAndCharge

    /// flat gas added per charge for the metering/bookkeeping around the
    /// measured window (calibrated in tests; bounded by MAX_OVERHEAD)
    uint256 public overheadGas = 60_000;
    uint256 public constant MAX_OVERHEAD = 120_000;
    /// chargeable gas price cap: min(tx.gasprice, basefee * MAX_PRICE_X)
    uint256 public constant MAX_PRICE_X = 2;
    /// per-position daily charge cap (mirrors the keeper's own rebalance cap)
    uint256 public constant MAX_CHARGES_PER_DAY = 24;
    /// executeAndCharge refuses to start unless the tank holds at least this
    /// (prevents burning bot gas on actions whose charge then reverts)
    uint256 public constant MIN_TANK_WEI = 0.0002 ether;

    mapping(address => uint256) public tank;            // posOwner -> wei
    mapping(bytes32 => uint256) public chargesInDay;    // key(tokenId,day) -> count
    uint256 public keeperCredit;                        // accrued, operator-withdrawable

    event GasDeposited(address indexed posOwner, address indexed funder, uint256 amount);
    event GasWithdrawn(address indexed posOwner, uint256 amount);
    event ActionCharged(uint256 indexed tokenId, address indexed posOwner,
                        uint8 action, uint256 gasUsed, uint256 price, uint256 charge);
    event KeeperCreditWithdrawn(address indexed to, uint256 amount);
    event BotUpdated(address indexed bot);
    event OverheadUpdated(uint256 overheadGas);
    event OwnerUpdated(address indexed owner);

    error NotOwner();
    error NotBot();
    error PositionDoesNotExist();
    error TankTooLow();
    error DailyChargeCapReached();
    error TransferFailed();

    constructor(address _vault, address _bot) {
        vault = IVaultKeeperMin(_vault);
        owner = msg.sender;
        bot = _bot;
    }

    // ---------- user side ----------

    /// @notice Fund `posOwner`'s gas tank. Anyone may fund any owner (the
    ///         zap flow funds on the depositor's behalf).
    function depositGas(address posOwner) external payable {
        tank[posOwner] += msg.value;
        emit GasDeposited(posOwner, msg.sender, msg.value);
    }

    /// @notice Withdraw your own unused gas budget, any time, in full or part.
    function withdrawGas(uint256 amount) external {
        tank[msg.sender] -= amount;   // reverts on underflow
        (bool ok, ) = msg.sender.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit GasWithdrawn(msg.sender, amount);
    }

    // ---------- keeper side ----------

    /// @notice Execute a keeper action through the bank, metering its gas
    ///         on-chain and charging the position owner's tank.
    /// @dev The bank must be an authorized keeper on the vault. The vault
    ///      re-checks every action gate; a bad action reverts here and
    ///      nothing is charged.
    function executeAndCharge(uint256 tokenId, uint8 actionType) external {
        if (msg.sender != bot) revert NotBot();
        uint256 g0 = gasleft();

        (, , address posOwner, , , , , , , , , , , , , , ) = vault.positions(tokenId);
        if (posOwner == address(0)) revert PositionDoesNotExist();
        if (tank[posOwner] < MIN_TANK_WEI) revert TankTooLow();

        bytes32 dayKey = keccak256(abi.encode(tokenId, block.timestamp / 1 days));
        if (chargesInDay[dayKey] >= MAX_CHARGES_PER_DAY) revert DailyChargeCapReached();
        chargesInDay[dayKey] += 1;

        vault.executeKeeperAction(tokenId, actionType);

        uint256 price = tx.gasprice;
        uint256 cap = block.basefee * MAX_PRICE_X;
        if (cap != 0 && price > cap) price = cap;

        uint256 used = g0 - gasleft() + overheadGas;
        uint256 charge = used * price;
        if (charge > tank[posOwner]) charge = tank[posOwner]; // clamp: tank floor is 0
        tank[posOwner] -= charge;
        keeperCredit += charge;
        emit ActionCharged(tokenId, posOwner, actionType, used, price, charge);
    }

    // ---------- ops ----------

    function withdrawKeeperCredit(address to, uint256 amount) external {
        if (msg.sender != owner) revert NotOwner();
        keeperCredit -= amount;      // reverts on underflow
        (bool ok, ) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
        emit KeeperCreditWithdrawn(to, amount);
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

    function setOwner(address _owner) external {
        if (msg.sender != owner) revert NotOwner();
        require(_owner != address(0), "owner=0");
        owner = _owner;
        emit OwnerUpdated(_owner);
    }
}
