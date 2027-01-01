// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.20;

interface IReportReceiver {
    function onReport(bytes calldata metadata, bytes calldata report) external;
}

/// @title TestnetReportForwarder
/// @notice Rehearsal-only stand-in for the oracle report forwarder.
///         PvPArena accepts sports reports only from the forwarder
///         contract fixed at deployment, and that address must be a
///         contract. On a testnet with no oracle workflow deployed,
///         this contract lets the single authorized reporter wallet
///         deliver the same report bytes the workflow would deliver,
///         so the full sports settlement path can be rehearsed.
/// @dev Trusted by construction: the reporter chooses the report.
///      Never deploy this on mainnet or point a real-funds arena at
///      it. Real-funds deployment must use the official oracle
///      forwarder and workflow identity instead. The reporter can
///      be rotated only by the current reporter, so a lost reporter
///      key means redeploying the rehearsal bundle, which is fine
///      on a testnet and impossible to abuse for funds: this
///      contract holds no tokens and has no withdrawal path.
contract TestnetReportForwarder {
    address public reporter;

    event ReporterUpdated(address indexed previousReporter, address indexed newReporter);
    event ReportForwarded(address indexed target, address indexed reporter);

    constructor(address reporter_) {
        require(reporter_ != address(0), "INVALID_REPORTER");
        reporter = reporter_;
    }

    /// @notice Deliver one sports report to a PvPArena instance.
    ///         Only the authorized reporter may call this; the arena
    ///         still checks the workflow identity in the metadata
    ///         and the match reference hash in the report.
    function forward(address target, bytes calldata metadata, bytes calldata report) external {
        require(msg.sender == reporter, "NOT_REPORTER");
        require(target != address(0), "INVALID_TARGET");
        IReportReceiver(target).onReport(metadata, report);
        emit ReportForwarded(target, msg.sender);
    }

    /// @notice Rotate the reporter wallet. Only the current
    ///         reporter can hand the role over.
    function setReporter(address newReporter) external {
        require(msg.sender == reporter, "NOT_REPORTER");
        require(newReporter != address(0), "INVALID_REPORTER");
        emit ReporterUpdated(reporter, newReporter);
        reporter = newReporter;
    }
}
