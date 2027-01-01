// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.20;

/// @title MockPriceFeed
/// @notice Rehearsal-only oracle feed with the same read interface as
///         the production price feeds. Deploy one per symbol on a
///         testnet that has no official feed and pass its address to
///         the PvPArena constructor for that rehearsal deployment.
/// @dev The owner pushes rounds by hand, so this feed is trusted by
///      construction. Never use it on mainnet or with real funds.
///      Round ids use the proxy encoding (phase in the high bits,
///      aggregator round in the low 64 bits) with a fixed phase of 1,
///      so settlement round proofs behave exactly as in production.
///      Seed a round before the candle opens: settlement rejects the
///      first aggregator round because first-at-or-after cannot be
///      proven for it.
contract MockPriceFeed {
    address public owner;
    address public pendingOwner;
    uint8 public immutable decimals;

    struct Round {
        int256 answer;
        uint256 updatedAt;
    }

    mapping(uint64 => Round) private _rounds;
    uint64 public latestAggregatorRound;

    event RoundPushed(uint80 indexed roundId, int256 answer, uint256 updatedAt);
    event OwnershipTransferStarted(address indexed currentOwner, address indexed pendingOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    constructor(uint8 decimals_) {
        owner = msg.sender;
        decimals = decimals_;
    }

    /// @notice Two-step ownership transfer: the pending owner must
    ///         accept, so price recording can be handed to a
    ///         dedicated price key without a typo bricking the feed.
    function transferOwnership(address newOwner) external {
        require(msg.sender == owner, "NOT_OWNER");
        require(newOwner != address(0), "INVALID_OWNER");
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    function acceptOwnership() external {
        require(msg.sender == pendingOwner, "NOT_PENDING_OWNER");
        emit OwnershipTransferred(owner, pendingOwner);
        owner = pendingOwner;
        pendingOwner = address(0);
    }

    /// @notice Append one round. Timestamps must strictly increase so
    ///         round order matches time order.
    function pushRound(int256 answer, uint256 updatedAt) external returns (uint80 roundId) {
        require(msg.sender == owner, "NOT_OWNER");
        require(answer > 0, "INVALID_PRICE");
        require(updatedAt > 0 && updatedAt <= block.timestamp, "INVALID_TIMESTAMP");
        require(updatedAt > _rounds[latestAggregatorRound].updatedAt, "TIMESTAMP_NOT_INCREASING");
        uint64 aggregatorRound = ++latestAggregatorRound;
        _rounds[aggregatorRound] = Round({answer: answer, updatedAt: updatedAt});
        roundId = _roundId(aggregatorRound);
        emit RoundPushed(roundId, answer, updatedAt);
    }

    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)
    {
        require(latestAggregatorRound > 0, "NO_ROUNDS");
        return getRoundData(_roundId(latestAggregatorRound));
    }

    function getRoundData(uint80 roundId)
        public
        view
        returns (uint80, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)
    {
        require(uint16(roundId >> 64) == 1, "UNKNOWN_PHASE");
        uint64 aggregatorRound = uint64(roundId);
        Round storage round = _rounds[aggregatorRound];
        require(round.updatedAt > 0, "ROUND_NOT_FOUND");
        return (roundId, round.answer, round.updatedAt, round.updatedAt, roundId);
    }

    function _roundId(uint64 aggregatorRound) internal pure returns (uint80) {
        return (uint80(1) << 64) | uint80(aggregatorRound);
    }
}
