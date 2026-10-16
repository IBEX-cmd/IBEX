// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title TokenApprovalLib
/// @notice INT-06 (Valves internal V31): forceApprove helpers as an EXTERNAL (delegatecalled) library.
/// @dev SnuggleVaultUpgradeable sits ~12 bytes under the EIP-170 limit, so it cannot afford to inline
///      SafeERC20.forceApprove (which is `internal` and would expand at each vault call site, ~181 B for
///      the three sites). These `public` functions are invoked as `TokenApprovalLib.f(...)` from the
///      vault, which the compiler lowers to a DELEGATECALL: the forceApprove logic executes in the
///      library's deployed bytecode while `address(this)` remains the vault, so the approval is granted
///      BY the vault on its own tokens. The vault keeps only a small delegatecall stub (≈ the cost of the
///      raw `approve` it replaces), and forceApprove correctly handles USDT-style no-return tokens and
///      approve-race (BNB) tokens that plain `approve` mishandles.
library TokenApprovalLib {
    using SafeERC20 for IERC20;

    /// @notice Grant `spender` a max allowance on `token` from the caller (the delegatecalling vault).
    function forceApproveMax(address token, address spender) public {
        IERC20(token).forceApprove(spender, type(uint256).max);
    }

    /// @notice Revoke `spender`'s allowance on `token` (set to 0) from the caller.
    function forceApproveZero(address token, address spender) public {
        IERC20(token).forceApprove(spender, 0);
    }
}
