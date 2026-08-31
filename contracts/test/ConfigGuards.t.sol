// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import "../src/SnuggleVaultUpgradeable.sol";

/// @notice Behavior tests for the config guards added 2026-08-31 (review findings
///         #2/#3): setPerformanceFee capped at MAX_PROTOCOL_FEE_BPS, setConfig
///         slippage capped at 1000 bps and TWAP floored at 5 minutes — all with
///         the shared ConfigOutOfBounds() error. Runs on the ambient pinned fork:
///         upgrades the LIVE proxy to the candidate implementation (real proxy
///         admin, real satellite address read from chain), then proves the guards
///         reject out-of-bounds values, still accept the deployed production
///         config, and that the skip sentinels skip rather than trip the guards.
///         Also records the ABI change: the two constant getters made internal
///         must answer before the upgrade and revert after.
interface IProxyOpsCG {
    function upgradeTo(address) external;
}

contract ConfigGuardsTest is Test {
    address constant PROXY = 0xa5D95aF71BBA66b1f3B31DB657b5fA76F9c5f8Ed;
    address constant ADMIN = 0xEDbC527e9594Fe4ED0578Cc3B194D670b0Ca23F6;
    /// Satellite v1 is an address the vault stores, not a constant of this
    /// suite: read it from the live proxy so a future satellite rotation
    /// cannot silently turn these into stranger-auth tests.
    address SAT;

    bytes4 constant OOB = bytes4(keccak256("ConfigOutOfBounds()"));
    uint256 constant SKIP_U = type(uint256).max;

    function setUp() public {
        (bool ok, bytes memory ret) =
            PROXY.staticcall(abi.encodeWithSignature("adminSatellite()"));
        require(ok, "adminSatellite probe failed");
        SAT = abi.decode(ret, (address));
        require(SAT != address(0), "satellite unset on live vault");
    }

    function _upgrade() internal {
        address impl = address(new SnuggleVaultUpgradeable());
        vm.prank(ADMIN);
        IProxyOpsCG(PROXY).upgradeTo(impl);
    }

    function _asSat(bytes memory cd) internal returns (bool ok, bytes memory ret) {
        vm.prank(SAT);
        (ok, ret) = PROXY.call(cd);
    }

    function _readU(string memory sig) internal view returns (uint256) {
        (bool ok, bytes memory ret) =
            PROXY.staticcall(abi.encodeWithSignature(sig));
        require(ok, string.concat("read failed: ", sig));
        return abi.decode(ret, (uint256));
    }

    function _setConfig(uint24 rMin, uint24 rMax, uint256 refBps, uint32 twap, uint256 slip)
        internal returns (bool ok, bytes memory ret)
    {
        return _asSat(abi.encodeWithSignature(
            "setConfig(uint24,uint24,uint256,uint32,uint256)",
            rMin, rMax, refBps, twap, slip));
    }

    // ---------- performance fee cap ----------

    function test_feeCap_rejectsAboveMax_acceptsAtMax() public {
        _upgrade();

        (bool ok, bytes memory ret) =
            _asSat(abi.encodeWithSignature("setPerformanceFee(uint256)", uint256(5001)));
        assertFalse(ok, "fee 5001 accepted");
        assertEq(bytes4(ret), OOB);

        // the value class that bricked withdraw (fee > 100% underflows the
        // earnings split) must be unreachable
        (ok, ret) = _asSat(abi.encodeWithSignature("setPerformanceFee(uint256)", uint256(10001)));
        assertFalse(ok, "fee 10001 accepted");
        assertEq(bytes4(ret), OOB);

        // boundary: exactly MAX is allowed
        (ok, ) = _asSat(abi.encodeWithSignature("setPerformanceFee(uint256)", uint256(5000)));
        assertTrue(ok, "fee 5000 rejected");
        assertEq(_readU("performanceFeeBps()"), 5000);
    }

    function test_feeCap_authUnchanged() public {
        _upgrade();
        // the guard must not have disturbed the satellite gate
        vm.prank(address(0xBEEF));
        (bool ok, bytes memory ret) = PROXY.call(
            abi.encodeWithSignature("setPerformanceFee(uint256)", uint256(100)));
        assertFalse(ok, "stranger set the fee");
        assertEq(bytes4(ret), bytes4(keccak256("NotAdminSatellite()")));
    }

    // ---------- setConfig bounds ----------

    function test_config_slippageCap() public {
        _upgrade();
        uint256 slipBefore = _readU("slippageBps()");

        (bool ok, bytes memory ret) = _setConfig(0, 0, SKIP_U, 0, 1001);
        assertFalse(ok, "slippage 1001 accepted");
        assertEq(bytes4(ret), OOB);

        // the value class that bricked deposits (>= 10000 underflows the
        // slippage minimums) must be unreachable
        (ok, ret) = _setConfig(0, 0, SKIP_U, 0, 10000);
        assertFalse(ok, "slippage 10000 accepted");
        assertEq(bytes4(ret), OOB);

        assertEq(_readU("slippageBps()"), slipBefore, "failed call mutated slippage");

        // boundary: exactly 1000 is allowed
        (ok, ) = _setConfig(0, 0, SKIP_U, 0, 1000);
        assertTrue(ok, "slippage 1000 rejected");
        assertEq(_readU("slippageBps()"), 1000);
    }

    function test_config_twapFloor() public {
        _upgrade();
        uint256 twapBefore = _readU("twapInterval()");

        (bool ok, bytes memory ret) = _setConfig(0, 0, SKIP_U, 299, SKIP_U);
        assertFalse(ok, "twap 299 accepted");
        assertEq(bytes4(ret), OOB);
        assertEq(_readU("twapInterval()"), twapBefore, "failed call mutated twap");

        // boundary: exactly the 5-minute floor is allowed
        (ok, ) = _setConfig(0, 0, SKIP_U, 300, SKIP_U);
        assertTrue(ok, "twap 300 rejected");
        assertEq(_readU("twapInterval()"), 300);

        // ceiling: an interval past the observation buffer would revert
        // observe() with OLD and stall deposits/rebalances until re-set
        (ok, ret) = _setConfig(0, 0, SKIP_U, 3601, SKIP_U);
        assertFalse(ok, "twap 3601 accepted");
        assertEq(bytes4(ret), OOB);
        (ok, ) = _setConfig(0, 0, SKIP_U, 3600, SKIP_U);
        assertTrue(ok, "twap 3600 rejected");
        assertEq(_readU("twapInterval()"), 3600);
    }

    function test_config_referralCap() public {
        _upgrade();
        uint256 refBefore = _readU("referralFeeBps()");

        // the silent class: an oversized referral share redirects the whole
        // performance fee to referrers with no revert anywhere downstream
        (bool ok, bytes memory ret) = _setConfig(0, 0, 5001, 0, SKIP_U);
        assertFalse(ok, "referral 5001 accepted");
        assertEq(bytes4(ret), OOB);
        assertEq(_readU("referralFeeBps()"), refBefore, "failed call mutated referral fee");

        // boundary: exactly MAX_PROTOCOL_FEE_BPS is allowed
        (ok, ) = _setConfig(0, 0, 5000, 0, SKIP_U);
        assertTrue(ok, "referral 5000 rejected");
        assertEq(_readU("referralFeeBps()"), 5000);
    }

    function test_config_skipSentinelsStillSkip() public {
        _upgrade();
        uint256 twapBefore = _readU("twapInterval()");
        uint256 slipBefore = _readU("slippageBps()");
        uint256 refBefore = _readU("referralFeeBps()");

        // all-skip call: twap 0 and slippage max/0 must not trip the new
        // guards (0 < floor, but 0 means "leave unchanged")
        (bool ok, ) = _setConfig(0, 0, SKIP_U, 0, SKIP_U);
        assertTrue(ok, "all-skip setConfig reverted");
        (ok, ) = _setConfig(0, 0, SKIP_U, 0, 0);
        assertTrue(ok, "slippage-0 skip reverted");

        assertEq(_readU("twapInterval()"), twapBefore);
        assertEq(_readU("slippageBps()"), slipBefore);
        assertEq(_readU("referralFeeBps()"), refBefore);
    }

    function test_config_oneBadFieldRevertsWholeBatch() public {
        _upgrade();
        uint256 slipBefore = _readU("slippageBps()");

        // good slippage + bad twap in one call: nothing may land
        (bool ok, bytes memory ret) = _setConfig(0, 0, SKIP_U, 60, 100);
        assertFalse(ok, "batch with bad twap accepted");
        assertEq(bytes4(ret), OOB);
        assertEq(_readU("slippageBps()"), slipBefore, "partial batch applied");
    }

    // ---------- the deployed production config stays legal ----------

    function test_liveConfig_withinBounds() public {
        // what production runs today, read before the upgrade...
        uint256 liveFee = _readU("performanceFeeBps()");
        uint256 liveTwap = _readU("twapInterval()");
        uint256 liveSlip = _readU("slippageBps()");

        _upgrade();

        // ...must still be settable through the guarded setters
        (bool ok, ) = _asSat(abi.encodeWithSignature("setPerformanceFee(uint256)", liveFee));
        assertTrue(ok, "live performance fee now out of bounds");
        (ok, ) = _setConfig(0, 0, SKIP_U, uint32(liveTwap), liveSlip);
        assertTrue(ok, "live twap/slippage now out of bounds");
        assertEq(_readU("performanceFeeBps()"), liveFee);
        assertEq(_readU("twapInterval()"), liveTwap);
        assertEq(_readU("slippageBps()"), liveSlip);
    }

    // ---------- ABI change: constant getters internal ----------

    function test_constantGetters_workBefore_revertAfter() public {
        // before: the live implementation still answers them
        assertEq(_readU("MAX_PROTOCOL_FEE_BPS()"), 5000);
        assertEq(_readU("MIN_POSITION_HOLD_TIME()"), 60);

        _upgrade();

        (bool ok, ) = PROXY.staticcall(abi.encodeWithSignature("MAX_PROTOCOL_FEE_BPS()"));
        assertFalse(ok, "MAX_PROTOCOL_FEE_BPS getter still callable");
        (ok, ) = PROXY.staticcall(abi.encodeWithSignature("MIN_POSITION_HOLD_TIME()"));
        assertFalse(ok, "MIN_POSITION_HOLD_TIME getter still callable");
    }
}
