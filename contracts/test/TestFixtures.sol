// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.20;

/// @notice Test-only token whose transfer can be switched between
///         normal, malformed return data, false return and revert,
///         to prove payout distribution falls back to claimable
///         instead of reverting. Never deploy with real funds.
contract MalformedToken {
    uint8 public decimals = 6;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    // 0 normal, 1 malformed return, 2 false return, 3 revert.
    uint256 public transferMode;
    // When set, transfers to this recipient revert while every
    // other recipient is paid normally. Proves one blocked winner
    // cannot block the other payout shares.
    address public blockedRecipient;

    function setTransferMode(uint256 mode) external {
        transferMode = mode;
    }

    function setBlockedRecipient(address recipient) external {
        blockedRecipient = recipient;
    }

    function faucet(uint256 amount) external {
        balanceOf[msg.sender] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        require(balanceOf[msg.sender] >= amount, "insufficient balance");
        if (to == blockedRecipient) revert("recipient blocked");
        if (transferMode == 3) revert("transfer blocked");
        if (transferMode == 2) return false;
        if (transferMode == 1) {
            // Reject with one byte of return data instead of a
            // 32 byte bool, without moving any balance.
            assembly {
                mstore(0, 0xff)
                return(0, 1)
            }
        }
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        require(balanceOf[from] >= amount, "insufficient balance");
        require(allowance[from][msg.sender] >= amount, "insufficient allowance");
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

interface ITestReportReceiver {
    function onReport(bytes calldata metadata, bytes calldata report) external;
}

/// @notice Test-only stand-in for the oracle forwarder contract:
///         the arena only accepts reports from the forwarder
///         address fixed at deployment, which must be a contract.
contract MockReportForwarder {
    function forward(address target, bytes calldata metadata, bytes calldata report) external {
        ITestReportReceiver(target).onReport(metadata, report);
    }
}
