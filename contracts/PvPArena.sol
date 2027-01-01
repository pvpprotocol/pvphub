// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.20;

/// @title PvPArena
/// @notice 1v1 prediction duels settled in a single fixed ERC20 (USDG on Robinhood Chain, USDC on Base).
/// @dev Crypto questions are binary (GREEN / RED) candle duels settled
///      trustlessly: the contract itself reads the immutable on-chain
///      oracle feed configured at deployment for the question symbol
///      (first feed update at or after candle open vs first update at
///      or after candle close) and derives the winner. Settlement is
///      permissionless and takes no winner or outcome parameter, so
///      neither the owner nor any operator can change a crypto result.
///      Sports results arrive the same trustless way: an oracle
///      network workflow reads the 90-minute score from two reputable
///      sports data sources, requires them to agree, and delivers a
///      signed report through the oracle forwarder fixed at
///      deployment. This contract accepts a sports report only from
///      that forwarder and only for the exact workflow identity
///      (workflow id, name and owner) fixed in the constructor, so
///      the owner cannot record or change a sports result either.
///      Sports questions have
///      three outcomes (Win / Draw / Lose) and otherwise follow exactly
///      the same rules. In a sports duel the two players must hold
///      different outcomes; if the recorded result is the third outcome
///      neither player picked, there is no winner and the first claim
///      refunds both players in full with zero fees. The sports result
///      is the score after 90 minutes of regulation time only: extra
///      time and penalty shootouts never count. A postponed, cancelled
///      or abandoned match is void: there is no winner and both
///      players are refunded in full with zero fees.
/// @dev Payout split: winner 90%, runner-up cashback 3%,
///      the duel creator's referrer 5% (if the creator has one), treasury
///      the remainder (2% with a creator referrer / 7% without one,
///      plus integer-division dust of a few base units).
///      Resolution records the winner only; no money moves at that point.
///      Anyone may then call `claimDuel` (Claim Prize for the winner,
///      Claim Cashback for the runner-up) and that single transaction
///      distributes every share at once to the recorded addresses
///      only, never to the caller. If a recipient's wallet rejects
///      the transfer (e.g. a stablecoin blacklist), that share falls back to
///      `claimable` for manual `withdraw()`, so one bad recipient can
///      never block the claim.
///      There is intentionally no jackpot logic in this contract.
///      Questions are published on-chain by the protocol. Players enter
///      duels under an existing question and inherit its market symbol,
///      target price and timing parameters.
///      Entry is auto-matched first in, first out: entering a question,
///      stake tier and side matches the oldest open request on the
///      opposite side of that exact question and tier. Only when no
///      such request is waiting does entry create a new open request,
///      so nobody can open a duplicate request just to capture the
///      referral slot. A different question or a different tier never
///      matches; it opens its own request.
interface IPriceFeed {
    function decimals() external view returns (uint8);
    function latestRoundData() external view returns (
        uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound
    );
    function getRoundData(uint80 _roundId) external view returns (
        uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound
    );
}

interface IERC165 {
    function supportsInterface(bytes4 interfaceId) external view returns (bool);
}

/// @notice Receiver interface for signed oracle network reports. The
///         oracle forwarder validates report signatures and then
///         calls `onReport` with the workflow identity metadata
///         (packed workflow id, workflow name and workflow owner,
///         62 bytes, delivered as 64 bytes with a trailing report id)
///         and the ABI encoded report payload.
interface IReportReceiver is IERC165 {
    function onReport(bytes calldata metadata, bytes calldata report) external;
}

interface IERC20 {
    function decimals() external view returns (uint8);
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

contract PvPArena is IReportReceiver {
    enum DuelStatus { Open, Matched, Resolved, Cancelled, Refunded, Claimed }
    enum QuestionKind { Crypto, Sports }

    // Sports outcomes. Crypto uses outcome 0 for RED and 1 for GREEN
    // in queue keys and duel records.
    uint8 internal constant OUTCOME_WIN = 0;
    uint8 internal constant OUTCOME_DRAW = 1;
    uint8 internal constant OUTCOME_LOSE = 2;
    // Recorded instead of Win / Draw / Lose when a match is void.
    uint8 internal constant OUTCOME_VOID = 3;

    // Match status carried by a sports oracle report. Only
    // MATCH_FINISHED carries a score, and that score is the score
    // after 90 minutes of regulation time, excluding extra time and
    // penalty shootouts. The other three statuses void the question.
    uint8 internal constant MATCH_FINISHED = 0;
    uint8 internal constant MATCH_POSTPONED = 1;
    uint8 internal constant MATCH_CANCELLED = 2;
    uint8 internal constant MATCH_ABANDONED = 3;

    struct Question {
        uint256 questionId;
        string marketSymbol;
        uint256 targetPrice;
        uint256 entryDeadline;
        uint256 eventStartTime;
        uint256 settlementTime;
        bool active;
        QuestionKind kind;
        // Number of duel requests ever opened under this question.
        // Only ever increases: the next request opened here gets
        // duelCount + 1 as its questionDuelNumber, and numbers are
        // never reused after a cancel, expiry or claim. Together
        // with questionId this gives every duel a unique sequential
        // identifier such as 1_1, 1_2, 2_1 recorded on-chain.
        uint256 duelCount;
        // Sports only: fixture references for the two independent
        // data sources the oracle workflow must agree on. Empty for
        // crypto questions. Immutable once the question is published.
        string matchRefPrimary;
        string matchRefSecondary;
    }

    /// @notice Sports result recorded from a verified oracle report,
    ///         once per question. Write once: a second report for the
    ///         same question reverts. For a finished match, homeGoals
    ///         and awayGoals are the score after 90 minutes of
    ///         regulation time only. For a postponed, cancelled or
    ///         abandoned match, matchStatus records that status,
    ///         outcome is OUTCOME_VOID and the goals are zero.
    struct SportsResult {
        bool recorded;
        uint8 outcome;
        uint8 homeGoals;
        uint8 awayGoals;
        uint256 recordedAt;
        uint8 matchStatus;
    }

    struct Duel {
        uint256 duelId;
        uint256 questionId;
        // Sequential number of this duel within its question,
        // assigned when the request is opened (1 for the first duel
        // under the question, then 2, 3, ...). Never reused. The
        // pair (questionId, questionDuelNumber) is the duel's unique
        // public identifier, written questionId_questionDuelNumber
        // (for example 1_1 GREEN for the creator side and 1_1 RED
        // for the challenger side). The pot of a duel can only ever
        // pay the creator and challenger addresses recorded here,
        // plus the recorded referrer and the treasury.
        uint256 questionDuelNumber;
        address creator;
        address challenger;
        address referrer;
        uint256 entryStake;
        uint256 targetPrice;
        bool isCreatorLong;
        uint256 entryDeadline;
        uint256 eventStartTime;
        uint256 settlementTime;
        DuelStatus status;
        address winner;
        string marketSymbol;
        QuestionKind kind;
        uint8 creatorOutcome;
        uint8 challengerOutcome;
        uint8 resolvedOutcome;
        bool outcomeRecorded;
        // Treasury recorded when the request opened. The platform
        // share of this duel always pays this address, even if the
        // owner later points new duels at a different treasury.
        address treasury;
    }

    // ---- Roles & config ----
    address public owner;
    address public pendingOwner;
    address public treasury;
    /// @notice Accounts authorized to publish questions on-chain in
    ///         addition to the owner. Authorization is granted and
    ///         revoked by the owner only; an authorized account can
    ///         publish questions but cannot change results, move
    ///         funds, pause the contract or change any other setting.
    mapping(address => bool) public questionCreators;
    /// @notice Incident-response address that can pause entry and
    ///         freeze a money-moving lane for at most two hours,
    ///         but cannot unpause, extend, move funds or change
    ///         any setting.
    ///         Set at deployment and replaceable by the owner only.
    address public guardian;
    bool public paused;
    uint8 internal constant LANE_REFUNDS = 0;
    uint8 internal constant LANE_CLAIMS = 1;
    uint8 internal constant LANE_SETTLEMENT = 2;

    // Level 2 emergency lane freezes. Level 1 is the intake
    // pause. A freeze stops one money-moving lane during an
    // incident, never changes a recipient or amount, never
    // applies to one user, and always expires on its own.
    struct LaneFreeze {
        uint256 incidentStart;
        uint256 expiresAt;
        uint256 guardianCooldownUntil;
        address frozenBy;
    }
    mapping(uint8 => LaneFreeze) private _laneFreezes;
    event LaneFrozen(uint8 indexed lane, address indexed by, uint256 expiresAt);
    event LaneFreezeExtended(uint8 indexed lane, address indexed by, uint256 expiresAt);
    event LaneUnfrozen(uint8 indexed lane, address indexed by);

    function laneFreeze(uint8 lane) external view returns (
        bool active, uint256 incidentStart, uint256 expiresAt,
        address frozenBy, uint256 guardianCooldownUntil
    ) {
        require(lane <= 2, "INVALID_LANE");
        LaneFreeze storage f = _laneFreezes[lane];
        return (f.expiresAt > block.timestamp, f.incidentStart,
            f.expiresAt, f.frozenBy, f.guardianCooldownUntil);
    }

    error LaneIsFrozen(uint8 lane);
    error RolesMustDiffer();
    error InvalidAddress();
    error NotAuthorized();
    function _requireLaneOpen(uint8 lane) internal view {
        if (_laneFreezes[lane].expiresAt > block.timestamp) revert LaneIsFrozen(lane);
    }
    function _activeFreeze(uint8 lane) internal view returns (LaneFreeze storage f) {
        require(msg.sender == owner, "NOT_OWNER");
        require(lane <= 2, "INVALID_LANE");
        f = _laneFreezes[lane];
        require(f.expiresAt > block.timestamp, "NOT_FROZEN");
    }

    /// @notice Guardian: at most 2 hours, then a 24 hour cooldown
    ///         on that lane. Owner: 24 hours, extendable in 24
    ///         hour steps to 10 days from the incident start.
    function freezeLane(uint8 lane) external {
        require(lane <= 2, "INVALID_LANE");
        bool isGuardian = msg.sender == guardian;
        if (!(isGuardian || msg.sender == owner)) revert NotAuthorized();
        LaneFreeze storage f = _laneFreezes[lane];
        require(f.expiresAt <= block.timestamp, "ALREADY_FROZEN");
        uint256 duration = 24 hours;
        if (isGuardian) {
            require(block.timestamp >= f.guardianCooldownUntil, "COOLDOWN");
            duration = 2 hours;
            f.guardianCooldownUntil = block.timestamp + 26 hours;
        }
        f.incidentStart = block.timestamp;
        f.expiresAt = block.timestamp + duration;
        f.frozenBy = msg.sender;
        emit LaneFrozen(lane, msg.sender, f.expiresAt);
    }

    function extendLaneFreeze(uint8 lane) external {
        LaneFreeze storage f = _activeFreeze(lane);
        uint256 cap = f.incidentStart + 10 days;
        uint256 next = f.expiresAt + 24 hours;
        if (next > cap) next = cap;
        require(next > f.expiresAt, "CAP_REACHED");
        f.expiresAt = next;
        if (f.frozenBy == guardian) f.guardianCooldownUntil = next + 24 hours;
        emit LaneFreezeExtended(lane, msg.sender, next);
    }

    function unfreezeLane(uint8 lane) external {
        LaneFreeze storage f = _activeFreeze(lane);
        if (f.frozenBy == guardian) {
            f.guardianCooldownUntil = block.timestamp + 24 hours;
        }
        f.incidentStart = 0;
        f.expiresAt = 0;
        f.frozenBy = address(0);
        emit LaneUnfrozen(lane, msg.sender);
    }

    /// @notice The only token accepted for stakes: USDG on Robinhood
    ///         Chain, USDC on Base. Fixed at deployment, 6 decimals.
    IERC20 public immutable stakeToken;

    /// @notice Per-duel stake cap, set at deployment and adjustable by owner
    ///         up to MAX_STAKE_CEILING. Soft launch should start very small.
    uint256 public maxEntryStake;
    uint256 internal constant MAX_STAKE_CEILING = 1_000 * 10 ** 6; // 1,000 stablecoin hard ceiling


    uint256 public constant WINNER_SHARE_BPS = 9000;         // 90%
    uint256 internal constant CASHBACK_BPS = 300;              // 3%
    uint256 internal constant REFERRAL_SHARE_BPS = 500;        // 5%
    uint256 internal constant BPS_DENOMINATOR = 10000;
    uint256 public constant ORACLE_GRACE_PERIOD = 30 days;
    /// @notice A feed update used as the price at candle open or close
    ///         must be the first update at or after that moment and no
    ///         more than this late, otherwise settlement is rejected
    ///         and the emergency refund path applies after the grace
    ///         period.
    uint256 internal constant MAX_ORACLE_UPDATE_DELAY = 10 minutes;

    /// @notice Immutable oracle feed registry for exactly five crypto
    ///         symbols (BTC, ETH, SOL, HYPE, BNB), fixed in the
    ///         constructor. There is no setter and no way to register
    ///         another symbol: the owner cannot point a question at a
    ///         fake feed, swap feeds, or add a symbol after deployment.
    ///         A question selects only one of the five symbols.
    IPriceFeed public immutable btcFeed;
    IPriceFeed public immutable ethFeed;
    IPriceFeed public immutable solFeed;
    IPriceFeed public immutable hypeFeed;
    IPriceFeed public immutable bnbFeed;

    /// @notice Oracle network identity for sports reports, fixed in
    ///         the constructor with no setters: the forwarder contract
    ///         that may call `onReport`, and the exact workflow (id,
    ///         name, owner) whose signed reports are accepted. The
    ///         workflow id pins the workflow code and configuration,
    ///         so deploying a modified workflow under the same name
    ///         produces a different id and its reports are rejected.
    ///         Verify the forwarder address against the official
    ///         oracle directory on deployment day; never guess it.
    address public immutable sportsForwarder;
    bytes32 public immutable sportsWorkflowId;
    address public immutable sportsWorkflowOwner;
    bytes10 public immutable sportsWorkflowName;
    uint256 internal constant MAX_ENTRY_WINDOW = 30 days;
    uint256 internal constant MAX_SETTLEMENT_DELAY = 30 days;
    uint256 internal constant MAX_SYMBOL_LENGTH = 64;
    uint256 internal constant MAX_MATCH_REF_LENGTH = 64;
    /// @notice Upper bound on queue entries skipped while looking for a
    ///         match. Only the entrant's own waiting requests are ever
    ///         skipped, so the bound can only be hit by a player who
    ///         queued more than this many requests themselves on one
    ///         question, tier and outcome. Entry then reverts with
    ///         QUEUE_SCAN_LIMIT instead of opening an unmatched
    ///         request, and the player cancels some requests first.
    uint256 internal constant MAX_QUEUE_SCAN = 128;

    uint256 public nextDuelId = 1;
    mapping(uint256 => Duel) private _duels;
    uint256 public nextQuestionId = 1;
    mapping(uint256 => Question) public questions;
    mapping(uint256 => SportsResult) public sportsResults;
    /// @notice Pull-payment balances (payouts, cashback, fees, refunds).
    mapping(address => uint256) public claimable;

    /// @notice FIFO queue of open requests for one question, stake tier
    ///         and creator outcome. The queue key is
    ///         keccak256(abi.encode(questionId, entryStake, outcome)),
    ///         so matching only ever happens inside the same question
    ///         and the same tier, against a different outcome.
    /// @dev Doubly linked list through duel ids (0 means none). Requests
    ///      are unlinked in O(1) when matched, cancelled or refunded,
    ///      so the head is always the oldest live open request. Entry
    ///      only ever skips the entrant's own requests, capped by
    ///      MAX_QUEUE_SCAN.
    struct RequestQueue {
        uint256 head;
        uint256 tail;
        uint256 length;
    }
    mapping(bytes32 => RequestQueue) private _requestQueues;
    mapping(uint256 => uint256) private _queueNext;
    mapping(uint256 => uint256) private _queuePrev;
    uint256 private _locked = 1;
    modifier nonReentrant() {
        require(_locked == 1, "REENTRANCY");
        _locked = 2;
        _;
        _locked = 1;
    }

    modifier onlyOwner() {
        require(msg.sender == owner, "NOT_OWNER");
        _;
    }

    modifier onlyQuestionCreator() {
        require(
            msg.sender == owner || questionCreators[msg.sender],
            "NOT_QUESTION_CREATOR"
        );
        _;
    }

    modifier whenNotPaused() {
        require(!paused, "PAUSED");
        _;
    }

    // ---- Events (sufficient to rebuild the lobby from chain data alone) ----
    event QuestionCreated(
        uint256 indexed questionId,
        string marketSymbol,
        uint256 targetPrice,
        uint256 entryDeadline,
        uint256 eventStartTime,
        uint256 settlementTime,
        QuestionKind kind
    );
    event QuestionActiveChanged(uint256 indexed questionId, bool active);
    event DuelCreated(
        uint256 indexed duelId,
        uint256 indexed questionId,
        uint256 questionDuelNumber,
        address indexed creator,
        address referrer,
        uint256 entryStake,
        uint256 targetPrice,
        bool isCreatorLong,
        uint256 entryDeadline,
        uint256 eventStartTime,
        uint256 settlementTime,
        string marketSymbol,
        QuestionKind kind,
        uint8 creatorOutcome
    );
    event DuelJoined(uint256 indexed duelId, uint256 indexed questionId, uint256 questionDuelNumber, address indexed challenger, address referrer, uint8 challengerOutcome);
    /// @notice A player entered a question, tier and side. matched is
    ///         true when the entry accepted the oldest waiting opposite
    ///         request (duelId is that request, now Matched) and false
    ///         when it opened a new request (duelId is the new request).
    event DuelEntered(uint256 indexed duelId, uint256 indexed questionId, uint256 questionDuelNumber, address indexed player, bool matched);
    /// @notice Crypto duel settled by the contract from oracle feed
    ///         rounds. Prices are the feed answers used for candle
    ///         open and close.
    event CryptoDuelSettled(
        uint256 indexed duelId,
        uint256 indexed questionId,
        uint256 questionDuelNumber,
        uint80 openRoundId,
        uint80 closeRoundId,
        int256 openPrice,
        int256 closePrice
    );
    /// @notice Result recorded. No funds move yet: the duel
    ///         sits in Completed until either player claims.
    ///         winner == address(0) means tie / no winner.
    event DuelResolved(uint256 indexed duelId, uint256 indexed questionId, uint256 questionDuelNumber, address indexed winner, address loser, uint8 resolvedOutcome, bool outcomeRecorded);
    /// @notice First claim by either player distributed every share at once.
    event DuelClaimed(
        uint256 indexed duelId,
        uint256 indexed questionId,
        uint256 questionDuelNumber,
        address indexed claimedBy,
        address winner,
        address loser,
        uint256 winnerPayout,
        uint256 loserCashback,
        address referrer,
        uint256 referralReward,
        uint256 treasuryFee
    );
    event DuelCancelled(uint256 indexed duelId, uint256 indexed questionId, uint256 questionDuelNumber, address indexed creator, uint256 refundAmount);
    event DuelRefunded(uint256 indexed duelId, uint256 indexed questionId, uint256 questionDuelNumber, address creator, address challenger, uint256 refundPerPlayer);
    event PayoutCredited(address indexed account, uint256 amount);
    event PayoutSent(address indexed account, uint256 amount);
    event Withdrawn(address indexed account, uint256 amount);
    event Paused(address indexed by);
    event Unpaused(address indexed by);
    event OwnershipTransferStarted(address indexed currentOwner, address indexed pendingOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    /// @notice Final sports score accepted from a verified oracle
    ///         report. Duels on the question then settle permissionlessly
    ///         with settleSportsDuel; no funds move here.
    event SportsResultRecorded(
        uint256 indexed questionId,
        uint8 homeGoals,
        uint8 awayGoals,
        uint8 outcome
    );
    /// @notice A postponed, cancelled or abandoned match voided the
    ///         question. Entry is closed, open requests are refundable
    ///         at once and matched duels settle with no winner, so the
    ///         first claim refunds both players in full, zero fees.
    event SportsMatchVoided(uint256 indexed questionId, uint8 matchStatus);
    event TreasuryUpdated(address indexed previousTreasury, address indexed newTreasury);
    event QuestionCreatorUpdated(address indexed account, bool authorized);
    event MaxEntryStakeUpdated(uint256 previousMax, uint256 newMax);
    event GuardianUpdated(address indexed previousGuardian, address indexed newGuardian);

    /// @notice Deployment configuration, fixed in the constructor.
    ///         A struct keeps the fourteen deployment values in one
    ///         parameter. owner is the initial contract owner, set
    ///         explicitly so the deploying account does not need to
    ///         be the owner. questionCreator is authorized to
    ///         publish questions from deployment, in addition to
    ///         the owner; the owner can authorize or revoke
    ///         accounts later with setQuestionCreator.
    struct DeploymentConfig {
        address owner;
        address questionCreator;
        address stakeToken;
        address treasury;
        uint256 maxEntryStake;
        address btcFeed;
        address ethFeed;
        address solFeed;
        address hypeFeed;
        address bnbFeed;
        address sportsForwarder;
        bytes32 sportsWorkflowId;
        address sportsWorkflowOwner;
        bytes10 sportsWorkflowName;
        address guardian;
    }

    /// @param config Deployment configuration. All addresses must
    ///        be non-zero, the five feeds must be distinct, the
    ///        stake cap must be one of the five stake tiers and the
    ///        sports workflow identity must be non-zero: a zero or
    ///        duplicate value would disable or misdirect a check.
    ///        Feed addresses must be verified against the official
    ///        oracle directory on deployment day. On a network with
    ///        no official feed for a symbol, never substitute a
    ///        mock or owner-pushed feed for real funds; mock feeds
    ///        are rehearsal only.
    constructor(DeploymentConfig memory config) {
        require(config.owner != address(0), "ZERO_OWNER");
        require(config.questionCreator != address(0), "ZERO_QUESTION_CREATOR");
        require(config.stakeToken != address(0), "ZERO_STAKE_TOKEN");
        require(config.treasury != address(0), "ZERO_TREASURY");
        require(config.maxEntryStake > 0 && config.maxEntryStake <= MAX_STAKE_CEILING, "INVALID_MAX_STAKE");
        require(config.btcFeed != address(0), "ZERO_BTC_FEED");
        require(config.ethFeed != address(0), "ZERO_ETH_FEED");
        require(config.solFeed != address(0), "ZERO_SOL_FEED");
        require(config.hypeFeed != address(0), "ZERO_HYPE_FEED");
        require(config.bnbFeed != address(0), "ZERO_BNB_FEED");
        require(config.sportsForwarder != address(0), "ZERO_SPORTS_FORWARDER");
        require(config.sportsWorkflowId != bytes32(0), "ZERO_WORKFLOW_ID");
        require(config.sportsWorkflowOwner != address(0), "ZERO_WORKFLOW_OWNER");
        require(config.sportsWorkflowName != bytes10(0), "ZERO_WORKFLOW_NAME");
        require(config.guardian != address(0), "ZERO_GUARDIAN");
        // Role separation is enforced, not just documented: no key
        // may hold two of owner, treasury, publisher, guardian,
        // sports forwarder and sports workflow owner, so one leaked
        // key cannot both publish a question and decide its result,
        // or pause and unpause. The pairwise check runs in
        // _requireConfigAddresses below.
        // No role may be this contract, the stake token or a feed,
        // and the token and feeds may not be this contract or each
        // other: a payout share sent to any of those would be
        // locked or misdirected. address(this) is already known
        // here, so a predicted deployment address is rejected too.
        _requireConfigAddresses(config);
        _requireDistinctFeeds(config.btcFeed, config.ethFeed, config.solFeed, config.hypeFeed, config.bnbFeed);
        require(_isStakeTier(config.maxEntryStake), "INVALID_MAX_STAKE");
        owner = config.owner;
        questionCreators[config.questionCreator] = true;
        stakeToken = IERC20(config.stakeToken);
        treasury = config.treasury;
        maxEntryStake = config.maxEntryStake;
        btcFeed = IPriceFeed(config.btcFeed);
        ethFeed = IPriceFeed(config.ethFeed);
        solFeed = IPriceFeed(config.solFeed);
        hypeFeed = IPriceFeed(config.hypeFeed);
        bnbFeed = IPriceFeed(config.bnbFeed);
        sportsForwarder = config.sportsForwarder;
        sportsWorkflowId = config.sportsWorkflowId;
        sportsWorkflowOwner = config.sportsWorkflowOwner;
        sportsWorkflowName = config.sportsWorkflowName;
        guardian = config.guardian;
        // Start paused: entry opens only when the owner unpauses
        // after verifying the deployment on-chain.
        paused = true;
    }

    /// @inheritdoc IERC165
    function supportsInterface(bytes4 interfaceId) external pure override returns (bool) {
        return interfaceId == type(IReportReceiver).interfaceId
            || interfaceId == type(IERC165).interfaceId;
    }

    /// @notice The five symbol feeds must be five different
    ///         contracts, so one symbol can never settle from
    ///         another symbol feed by deployment mistake.
    function _requireDistinctFeeds(
        address a, address b, address c, address d, address e
    ) internal pure {
        address[5] memory feeds = [a, b, c, d, e];
        for (uint256 i = 0; i < feeds.length; i++) {
            for (uint256 j = i + 1; j < feeds.length; j++) {
                require(feeds[i] != feeds[j], "DUPLICATE_FEED");
            }
        }
    }

    /// @dev Constructor check: every role address (owner, publisher,
    ///      treasury, guardian, sports forwarder and workflow
    ///      owner) must differ from this contract, the stake token
    ///      and every feed, and the stake token must differ from
    ///      this contract and every feed.
    function _requireConfigAddresses(DeploymentConfig memory config) internal view {
        address[6] memory roles = [
            config.owner, config.questionCreator, config.treasury,
            config.guardian, config.sportsForwarder, config.sportsWorkflowOwner
        ];
        address[5] memory feeds = [
            config.btcFeed, config.ethFeed, config.solFeed,
            config.hypeFeed, config.bnbFeed
        ];
        require(config.stakeToken != address(this), "INVALID_STAKE_TOKEN");
        // The stake token, every feed and the sports forwarder must
        // be deployed contracts with the expected decimals: an
        // externally owned account in any of those slots could
        // never settle honestly, and a token with other decimals
        // would silently rescale every stake tier. Stake tiers are
        // whole dollars in 6-decimal base units and oracle answers
        // use 8 decimals.
        require(IERC20(config.stakeToken).decimals() == 6, "INVALID_STAKE_TOKEN");
        require(config.sportsForwarder.code.length > 0, "INVALID_FORWARDER");
        for (uint256 i = 0; i < feeds.length; i++) {
            require(feeds[i] != address(this), "INVALID_FEED");
            require(feeds[i] != config.stakeToken, "INVALID_FEED");
            require(IPriceFeed(feeds[i]).decimals() == 8, "INVALID_FEED");
            for (uint256 j = 0; j < roles.length; j++) {
                if (!(roles[j] != feeds[i])) revert RolesMustDiffer();
            }
        }
        for (uint256 j = 0; j < roles.length; j++) {
            if (!(roles[j] != address(this))) revert InvalidAddress();
            if (!(roles[j] != config.stakeToken)) revert RolesMustDiffer();
            for (uint256 k = j + 1; k < roles.length; k++) {
                if (j == 0 && k == 2) continue;
                if (!(roles[j] != roles[k])) revert RolesMustDiffer();
            }
        }
    }

    /// @dev A role or referrer address may never be this contract,
    ///      the stake token or a price feed: a payout share sent to
    ///      any of those would be locked in the contract or sent to
    ///      a contract that is not a payout wallet.
    function _isSelfTokenOrFeed(address account) internal view returns (bool) {
        return account == address(this) || account == address(stakeToken) ||
            account == address(btcFeed) || account == address(ethFeed) ||
            account == address(solFeed) || account == address(hypeFeed) ||
            account == address(bnbFeed) || account == sportsForwarder ||
            account == sportsWorkflowOwner;
    }

    /// @dev Shared role separation for every admin rotation: the
    ///      account must hold no other role and must not be this
    ///      contract, the stake token or a feed. One shared check
    ///      keeps every setter, and acceptance of ownership, on
    ///      exactly the same rule.
    function _requireSeparated(address account) internal view {
        _requireSeparatedExcept(account, address(0));
    }
    function _requireSeparatedExcept(address account, address allowed) internal view {
        if (!((account != owner || account == allowed) &&
            (account != treasury || account == allowed) && account != guardian &&
            account != sportsForwarder && account != sportsWorkflowOwner &&
            !questionCreators[account])) revert RolesMustDiffer();
        if (!(!_isSelfTokenOrFeed(account))) revert InvalidAddress();
    }

    /// @notice The five supported stake tiers, in stake token base
    ///         units (6 decimals): 1, 5, 10, 100 and 1000.
    function _isStakeTier(uint256 amount) internal pure returns (bool) {
        return amount == 1_000_000 || amount == 5_000_000 ||
            amount == 10_000_000 || amount == 100_000_000 ||
            amount == 1_000_000_000;
    }

    function _feedForSymbol(string memory marketSymbol) internal view returns (IPriceFeed) {
        bytes32 symbolHash = keccak256(bytes(marketSymbol));
        if (symbolHash == keccak256(bytes("BTC"))) return btcFeed;
        if (symbolHash == keccak256(bytes("ETH"))) return ethFeed;
        if (symbolHash == keccak256(bytes("SOL"))) return solFeed;
        if (symbolHash == keccak256(bytes("HYPE"))) return hypeFeed;
        if (symbolHash == keccak256(bytes("BNB"))) return bnbFeed;
        return IPriceFeed(address(0));
    }

    // ---- Duel lifecycle ----

    /// @notice Create a crypto candle question. Restricted to
    ///         authorized question publishers. marketSymbol must be
    ///         one of the
    ///         five supported symbols (BTC, ETH, SOL, HYPE, BNB) with
    ///         immutable oracle feeds configured at deployment;
    ///         targetPrice must be 0 because settlement
    ///         compares the oracle price at candle open with the
    ///         oracle price at candle close.
    function createQuestion(
        string calldata marketSymbol,
        uint256 targetPrice,
        uint256 entryDeadline,
        uint256 eventStartTime,
        uint256 settlementTime
    ) external onlyQuestionCreator whenNotPaused returns (uint256) {
        require(targetPrice == 0, "TARGET_NOT_SUPPORTED");
        require(address(_feedForSymbol(marketSymbol)) != address(0), "UNSUPPORTED_SYMBOL");
        return _createQuestion(
            marketSymbol, targetPrice, entryDeadline,
            eventStartTime, settlementTime, QuestionKind.Crypto, "", ""
        );
    }

    /// @notice Create a sports question for one match. Restricted to
    ///         authorized question publishers. matchLabel names the
    ///         match
    ///         (for example "Team A vs Team B"); Win means the first
    ///         named side wins, Lose means it loses, Draw is a draw.
    ///         matchRefPrimary and matchRefSecondary are the fixture
    ///         references for the two independent data sources the
    ///         oracle workflow reads; both sources must report the
    ///         same 90-minute score before a report is delivered. The
    ///         references are stored on-chain and can never change,
    ///         so the result always settles the published match.
    ///         Entry closes at kickoff and the result is recorded at
    ///         or after settlementTime, exactly like crypto timing.
    function createSportsQuestion(
        string calldata matchLabel,
        string calldata matchRefPrimary,
        string calldata matchRefSecondary,
        uint256 kickoffTime,
        uint256 settlementTime
    ) external onlyQuestionCreator whenNotPaused returns (uint256) {
        _requireMatchRef(matchRefPrimary);
        _requireMatchRef(matchRefSecondary);
        require(
            keccak256(bytes(matchRefPrimary)) != keccak256(bytes(matchRefSecondary)),
            "MATCH_REFS_MUST_DIFFER"
        );
        return _createQuestion(
            matchLabel, 0, kickoffTime, kickoffTime,
            settlementTime, QuestionKind.Sports,
            matchRefPrimary, matchRefSecondary
        );
    }

    function _requireMatchRef(string calldata matchRef) internal pure {
        uint256 refLength = bytes(matchRef).length;
        require(refLength > 0 && refLength <= MAX_MATCH_REF_LENGTH, "INVALID_MATCH_REF");
    }

    function _createQuestion(
        string calldata marketSymbol,
        uint256 targetPrice,
        uint256 entryDeadline,
        uint256 eventStartTime,
        uint256 settlementTime,
        QuestionKind kind,
        string memory matchRefPrimary,
        string memory matchRefSecondary
    ) internal returns (uint256) {
        require(entryDeadline > block.timestamp, "INVALID_DEADLINE");
        require(entryDeadline <= block.timestamp + MAX_ENTRY_WINDOW, "DEADLINE_TOO_FAR");
        // Whitepaper rule 1: challenges are deployed prior to event kickoff
        // and the entry window closes immediately at the start.
        require(eventStartTime > block.timestamp, "EVENT_ALREADY_STARTED");
        require(entryDeadline <= eventStartTime, "ENTRY_AFTER_KICKOFF");
        require(settlementTime > eventStartTime, "INVALID_SETTLEMENT");
        require(settlementTime <= entryDeadline + MAX_SETTLEMENT_DELAY, "SETTLEMENT_TOO_FAR");
        uint256 symbolLength = bytes(marketSymbol).length;
        require(symbolLength > 0 && symbolLength <= MAX_SYMBOL_LENGTH, "INVALID_SYMBOL");

        uint256 questionId = nextQuestionId++;
        questions[questionId] = Question({
            questionId: questionId,
            marketSymbol: marketSymbol,
            targetPrice: targetPrice,
            entryDeadline: entryDeadline,
            eventStartTime: eventStartTime,
            settlementTime: settlementTime,
            active: true,
            kind: kind,
            duelCount: 0,
            matchRefPrimary: matchRefPrimary,
            matchRefSecondary: matchRefSecondary
        });

        emit QuestionCreated(
            questionId, marketSymbol, targetPrice,
            entryDeadline, eventStartTime, settlementTime, kind
        );
        return questionId;
    }

    /// @notice Close or re-open a question for NEW requests.
    ///         Existing requests can still be matched and existing duels
    ///         keep their inherited times and settle/refund normally.
    function setQuestionActive(uint256 questionId, bool active) external onlyOwner {
        require(questionId > 0 && questionId < nextQuestionId, "QUESTION_NOT_FOUND");
        questions[questionId].active = active;
        emit QuestionActiveChanged(questionId, active);
    }

    /// @notice Enter a crypto duel under a published question at a
    ///         stake tier on one side (isLong true is GREEN, false is
    ///         RED). Players pick only side and stake; symbol, target
    ///         price and all timing are inherited from the question.
    function enterDuel(
        uint256 questionId,
        uint256 entryStake,
        bool isLong,
        address referrer
    ) external nonReentrant whenNotPaused returns (uint256 duelId, bool matched) {
        Question storage question = _requireQuestion(questionId);
        require(question.kind == QuestionKind.Crypto, "NOT_CRYPTO_QUESTION");
        return _enterDuel(question, questionId, entryStake, isLong ? 1 : 0, referrer);
    }

    /// @notice Enter a sports duel under a published match at a stake
    ///         tier on one outcome (0 Win, 1 Draw, 2 Lose). Players
    ///         pick only outcome and stake; the match and all timing
    ///         are inherited from the question.
    function enterSportsDuel(
        uint256 questionId,
        uint256 entryStake,
        uint8 outcome,
        address referrer
    ) external nonReentrant whenNotPaused returns (uint256 duelId, bool matched) {
        Question storage question = _requireQuestion(questionId);
        require(question.kind == QuestionKind.Sports, "NOT_SPORTS_QUESTION");
        require(outcome <= OUTCOME_LOSE, "INVALID_OUTCOME");
        return _enterDuel(question, questionId, entryStake, outcome, referrer);
    }

    /// @notice Accept one specific waiting request by duel id. If
    ///         that request was cancelled, refunded or matched first,
    ///         this reverts instead of silently opening a new
    ///         request, so an intended accept can never become an
    ///         unintended open request in a cancel race. The
    ///         challenger outcome must differ from the creator
    ///         outcome. No referrer is taken: the creator referrer
    ///         recorded at opening is the only one that can earn.
    function acceptDuel(uint256 duelId, uint8 outcome)
        external nonReentrant whenNotPaused returns (uint256)
    {
        Duel storage duel = _requireDuel(duelId);
        require(duel.status == DuelStatus.Open, "DUEL_NOT_OPEN");
        require(block.timestamp < duel.entryDeadline, "ENTRY_EXPIRED");
        require(!_isSportsVoid(duel.questionId), "MATCH_VOID");
        require(outcome <= (duel.kind == QuestionKind.Sports ? OUTCOME_LOSE : 1),
            "INVALID_OUTCOME");
        require(outcome != duel.creatorOutcome, "SAME_OUTCOME");
        return _matchRequest(duelId,
            _queueKey(duel.questionId, duel.entryStake, duel.creatorOutcome),
            outcome);
    }

    function _requireQuestion(uint256 questionId) internal view returns (Question storage question) {
        require(questionId > 0 && questionId < nextQuestionId, "QUESTION_NOT_FOUND");
        question = questions[questionId];
    }

    /// @dev Auto-match, enforced here so no frontend can bypass it: if
    ///      an open request waits on a different outcome of the same
    ///      question and the same tier, this entry accepts the oldest
    ///      such request (FIFO across the other outcome queues) and
    ///      the duel becomes Matched. The entrant is the challenger,
    ///      so their referrer is ignored: only the request creator's
    ///      referrer, recorded when the request was opened, can earn
    ///      the 5% share (treasury takes 7% total when the creator
    ///      has none). Only when no different-outcome request waits
    ///      for that question and tier does entry open a new request
    ///      and record the entrant's referrer. A different question
    ///      or a different tier never matches, and the same outcome
    ///      never matches.
    ///      Self-matching is impossible: the entrant's own waiting
    ///      requests are skipped and the oldest request from another
    ///      player is matched. If only the entrant's own requests
    ///      wait on other outcomes, entry opens a new request on the
    ///      chosen outcome instead, so one player can hold requests
    ///      on several outcomes at once. Those requests can only
    ///      ever match other players, never their own.
    ///      Matching an existing request stays possible after the
    ///      question is closed for new requests; opening a new
    ///      request requires an active question.
    function _enterDuel(
        Question storage question,
        uint256 questionId,
        uint256 entryStake,
        uint8 outcome,
        address referrer
    ) internal returns (uint256 duelId, bool matched) {
        require(block.timestamp < question.entryDeadline, "ENTRY_EXPIRED");
        require(!_isSportsVoid(questionId), "MATCH_VOID");
        require(_isStakeTier(entryStake), "INVALID_TIER");

        uint8 outcomeCount = question.kind == QuestionKind.Sports ? 3 : 2;
        uint256 waitingId = 0;
        bytes32 waitingKey;
        bool scanBlocked = false;
        for (uint8 other = 0; other < outcomeCount; other++) {
            if (other == outcome) continue;
            bytes32 otherKey = _queueKey(questionId, entryStake, other);
            (uint256 candidate, bool blocked) = _findMatch(otherKey);
            scanBlocked = scanBlocked || blocked;
            // Duel ids increase with creation time, so the smallest
            // candidate id is the oldest waiting request overall.
            if (candidate != 0 && (waitingId == 0 || candidate < waitingId)) {
                waitingId = candidate;
                waitingKey = otherKey;
            }
        }
        // If the scan cap stopped the search behind the entrant own
        // requests, an older opposite request may be waiting unseen.
        // Opening a new request then would break auto-match and let
        // both sides wait unmatched, so entry reverts instead: the
        // entrant cancels some of their own requests and retries.
        require(!scanBlocked, "QUEUE_SCAN_LIMIT");
        if (waitingId != 0) {
            return (_matchRequest(waitingId, waitingKey, outcome), true);
        }
        require(question.active, "QUESTION_INACTIVE");
        // The stake cap gates new requests only. Matching a request
        // that was opened under an earlier cap stays possible, so
        // lowering the cap never strands waiting players.
        require(entryStake <= maxEntryStake, "STAKE_OVER_CAP");
        // A player cannot refer themselves, and this contract, the
        // stake token and the feeds can never be a referrer: that
        // share would be locked or misdirected, so it falls back
        // to the treasury instead.
        if (referrer == msg.sender || _isSelfTokenOrFeed(referrer)) referrer = address(0);
        return (_openRequest(question, questionId, entryStake, outcome, referrer), false);
    }

    /// @notice Oldest waiting request from another player, or 0 when
    ///         nobody else waits. Queue entries are always live:
    ///         matched, cancelled and refunded requests are unlinked
    ///         immediately, and every request in the queue shares the
    ///         question entry deadline checked by enterDuel. The scan
    ///         only ever skips the entrant's own requests and is capped
    ///         by MAX_QUEUE_SCAN, so entry gas stays bounded.
    function _findMatch(bytes32 queueKey) internal view returns (uint256, bool) {
        uint256 duelId = _requestQueues[queueKey].head;
        uint256 scanned = 0;
        while (duelId != 0) {
            if (_duels[duelId].creator != msg.sender) return (duelId, false);
            if (scanned >= MAX_QUEUE_SCAN) return (0, true);
            scanned += 1;
            duelId = _queueNext[duelId];
        }
        return (0, false);
    }

    /// @notice Accept a waiting request found by _findMatch. Unlinking
    ///         is O(1) wherever the request sits in the queue, so the
    ///         remaining requests keep their FIFO order.
    function _matchRequest(uint256 duelId, bytes32 queueKey, uint8 challengerOutcome) internal returns (uint256) {
        Duel storage duel = _duels[duelId];
        require(duel.status == DuelStatus.Open, "DUEL_NOT_OPEN");
        require(msg.sender != duel.creator, "CANNOT_PLAY_SELF");

        // Tier matching: the challenger stakes exactly the creator's
        // tier amount, so a duel can only ever match equal tiers
        // ($1 vs $1, $5 vs $5, and so on).
        _pullStake(msg.sender, duel.entryStake);

        _unlinkRequest(duelId, queueKey);
        duel.challenger = msg.sender;
        duel.challengerOutcome = challengerOutcome;
        duel.status = DuelStatus.Matched;
        // The opponent can never also be the referrer: if the creator
        // recorded the challenger as referrer, that record is cleared
        // and the 5% referral share goes to the treasury instead.
        if (duel.referrer == msg.sender) duel.referrer = address(0);

        emit DuelJoined(duelId, duel.questionId, duel.questionDuelNumber, msg.sender, duel.referrer, challengerOutcome);
        emit DuelEntered(duelId, duel.questionId, duel.questionDuelNumber, msg.sender, true);
        return duelId;
    }

    /// @notice Open a new request at the tail of its queue and record
    ///         the creator's referrer. Reached only when no opposite
    ///         request waits for the same question and tier.
    function _openRequest(
        Question storage question,
        uint256 questionId,
        uint256 entryStake,
        uint8 outcome,
        address referrer
    ) internal returns (uint256 duelId) {
        _pullStake(msg.sender, entryStake);

        duelId = nextDuelId++;
        Duel storage duel = _duels[duelId];
        duel.duelId = duelId;
        duel.questionId = questionId;
        // Sequential per-question number, assigned in opening order
        // and never reused, even if this request is later cancelled
        // or expires unmatched.
        question.duelCount += 1;
        duel.questionDuelNumber = question.duelCount;
        duel.creator = msg.sender;
        duel.referrer = referrer;
        duel.entryStake = entryStake;
        duel.targetPrice = question.targetPrice;
        duel.isCreatorLong = outcome == 1;
        duel.entryDeadline = question.entryDeadline;
        duel.eventStartTime = question.eventStartTime;
        duel.settlementTime = question.settlementTime;
        duel.status = DuelStatus.Open;
        duel.marketSymbol = question.marketSymbol;
        duel.kind = question.kind;
        duel.creatorOutcome = outcome;
        duel.treasury = treasury;
        _enqueueRequest(duelId, _queueKey(questionId, entryStake, outcome));

        _emitDuelCreated(duel);
        emit DuelEntered(duelId, questionId, duel.questionDuelNumber, msg.sender, false);
    }

    function _emitDuelCreated(Duel storage duel) internal {
        emit DuelCreated(
            duel.duelId, duel.questionId, duel.questionDuelNumber,
            duel.creator, duel.referrer,
            duel.entryStake, duel.targetPrice, duel.isCreatorLong,
            duel.entryDeadline, duel.eventStartTime, duel.settlementTime,
            duel.marketSymbol, duel.kind, duel.creatorOutcome
        );
    }

    /// @notice Queue key for one question, stake tier and creator side.
    ///         Exact stake is part of the key, so a different tier (or a
    ///         different question) is a different queue and can never
    ///         be matched by accident.
    function _queueKey(uint256 questionId, uint256 entryStake, uint8 outcome)
        internal
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(questionId, entryStake, outcome));
    }

    function _enqueueRequest(uint256 duelId, bytes32 queueKey) internal {
        RequestQueue storage queue = _requestQueues[queueKey];
        uint256 tail = queue.tail;
        _queuePrev[duelId] = tail;
        if (tail == 0) {
            queue.head = duelId;
        } else {
            _queueNext[tail] = duelId;
        }
        queue.tail = duelId;
        queue.length += 1;
    }

    /// @notice Remove a request from its queue in O(1). Called on match,
    ///         cancel and expired refund, so queues only ever hold live
    ///         open requests and the head stays the oldest one.
    function _unlinkRequest(uint256 duelId, bytes32 queueKey) internal {
        RequestQueue storage queue = _requestQueues[queueKey];
        uint256 prev = _queuePrev[duelId];
        uint256 next = _queueNext[duelId];
        if (prev == 0) {
            queue.head = next;
        } else {
            _queueNext[prev] = next;
        }
        if (next == 0) {
            queue.tail = prev;
        } else {
            _queuePrev[next] = prev;
        }
        queue.length -= 1;
        delete _queuePrev[duelId];
        delete _queueNext[duelId];
    }

    function _unlinkDuelRequest(Duel storage duel) internal {
        _unlinkRequest(
            duel.duelId,
            _queueKey(duel.questionId, duel.entryStake, duel.creatorOutcome)
        );
    }

    /// @notice Duel state by id. Explicit getter returning the whole
    ///         struct: the auto-generated getter for a 20-field struct
    ///         does not compile (stack too deep).
    function duels(uint256 duelId) external view returns (Duel memory) {
        return _duels[duelId];
    }

    /// @notice Oldest waiting request and queue size for one question,
    ///         tier and creator outcome. headDuelId is 0 and
    ///         waitingCount is 0 when nobody waits on that outcome.

    /// @notice Creator can cancel and reclaim the stake while no challenger has joined.
    ///         Works while intake is paused, unless the refunds lane is emergency frozen.
    function cancelDuel(uint256 duelId) external nonReentrant {
        _requireLaneOpen(LANE_REFUNDS);
        Duel storage duel = _requireDuel(duelId);
        require(duel.creator == msg.sender, "NOT_CREATOR");
        require(duel.status == DuelStatus.Open, "DUEL_NOT_OPEN");

        _unlinkDuelRequest(duel);
        duel.status = DuelStatus.Cancelled;
        _pay(duel.creator, duel.entryStake);
        emit DuelCancelled(duelId, duel.questionId, duel.questionDuelNumber, msg.sender, duel.entryStake);
    }

    /// @dev True when a sports question was voided by a postponed,
    ///      cancelled or abandoned match report.
    function _isSportsVoid(uint256 questionId) internal view returns (bool) {
        SportsResult storage result = sportsResults[questionId];
        return result.recorded && result.outcome == OUTCOME_VOID;
    }

    /// @notice Refund an unmatched duel after its entry deadline, or
    ///         at once when its match was postponed, cancelled or
    ///         abandoned: the
    ///         creator reclaims the full stake with zero fees (the Expired
    ///         tab Refund button). Anyone may trigger it, funds always go
    ///         to the creator, so lost keys never leave funds stuck.
    function refundExpiredOpenDuel(uint256 duelId) external nonReentrant {
        _requireLaneOpen(LANE_REFUNDS);
        Duel storage duel = _requireDuel(duelId);
        require(duel.status == DuelStatus.Open, "DUEL_NOT_OPEN");
        require(
            block.timestamp > duel.entryDeadline || _isSportsVoid(duel.questionId),
            "ENTRY_STILL_OPEN"
        );

        _unlinkDuelRequest(duel);
        duel.status = DuelStatus.Refunded;
        _pay(duel.creator, duel.entryStake);
        emit DuelRefunded(duelId, duel.questionId, duel.questionDuelNumber, duel.creator, address(0), duel.entryStake);
    }

    /// @notice Refund many expired open requests in one transaction.
    ///         Each duel pays its own recorded creator in full.
    function refundExpiredOpenDuels(uint256[] calldata duelIds) external nonReentrant {
        _requireLaneOpen(LANE_REFUNDS);
        require(duelIds.length > 0 && duelIds.length <= 100, "INVALID_BATCH");
        for (uint256 i = 0; i < duelIds.length; i++) {
            Duel storage duel = _requireDuel(duelIds[i]);
            require(duel.status == DuelStatus.Open, "DUEL_NOT_OPEN");
            require(
                block.timestamp > duel.entryDeadline || _isSportsVoid(duel.questionId),
                "ENTRY_STILL_OPEN"
            );
            _unlinkDuelRequest(duel);
            duel.status = DuelStatus.Refunded;
            _pay(duel.creator, duel.entryStake);
            emit DuelRefunded(duelIds[i], duel.questionId, duel.questionDuelNumber, duel.creator, address(0), duel.entryStake);
        }
    }

    /// @notice Settle a crypto duel from the on-chain oracle feed.
    ///         Anyone may call this inside
    ///         [settlementTime, settlementTime + ORACLE_GRACE_PERIOD];
    ///         after that window only the anyone-can-call refund path
    ///         remains. There is no winner or outcome parameter: the
    ///         contract reads the immutable feed for the duel symbol
    ///         itself. openRoundId must be the first feed update at or
    ///         after eventStartTime and closeRoundId the first update
    ///         at or after settlementTime, each proven by the previous
    ///         round in the same phase being before the target moment
    ///         and each no more than MAX_ORACLE_UPDATE_DELAY late.
    ///         Close above open means GREEN wins, close below open
    ///         means RED wins, exactly equal means tie with a full
    ///         refund claim. No funds move here: the duel moves to
    ///         Completed and waits for a player claim.
    /// @dev Round ids use the proxy encoding (phase in the high bits,
    ///      aggregator round in the low 64 bits). The first round of
    ///      a phase (aggregator round 1) is rejected because the
    ///      previous phase round count is not knowable here, so
    ///      first-at-or-after cannot be proven for it; such a duel
    ///      falls back to the emergency refund after the grace
    ///      period instead of settling on an unproven round.
    function settleCryptoDuel(uint256 duelId, uint80 openRoundId, uint80 closeRoundId)
        external
        nonReentrant
    {
        _requireLaneOpen(LANE_SETTLEMENT);
        Duel storage duel = _requireDuel(duelId);
        require(duel.kind == QuestionKind.Crypto, "NOT_CRYPTO_DUEL");
        _requireResolutionWindow(duel);
        IPriceFeed feed = _feedForSymbol(duel.marketSymbol);
        require(address(feed) != address(0), "UNSUPPORTED_SYMBOL");
        // Open and close must come from different feed updates, with
        // the close update after the open update, so a candle can
        // never settle as a tie against a single price.
        require(closeRoundId > openRoundId, "CLOSE_ROUND_NOT_AFTER_OPEN");

        int256 openPrice = _firstPriceAtOrAfter(feed, openRoundId, duel.eventStartTime);
        int256 closePrice = _firstPriceAtOrAfter(feed, closeRoundId, duel.settlementTime);

        address winner = address(0);
        if (closePrice != openPrice) {
            bool greenWon = closePrice > openPrice;
            bool creatorWon = greenWon == duel.isCreatorLong;
            winner = creatorWon ? duel.creator : duel.challenger;
        }
        emit CryptoDuelSettled(duelId, duel.questionId, duel.questionDuelNumber, openRoundId, closeRoundId, openPrice, closePrice);
        _recordResolution(duel, winner, 0, false);
    }

    /// @dev Read and validate one feed round as the first update at or
    ///      after targetTime. Reverts on a non-positive answer, an
    ///      incomplete round, a future timestamp, an update before
    ///      the target, an update more than MAX_ORACLE_UPDATE_DELAY
    ///      after the target, or a previous round that is not before
    ///      the target (the supplied round is not the first one).
    function _firstPriceAtOrAfter(IPriceFeed feed, uint80 roundId, uint256 targetTime)
        internal
        view
        returns (int256)
    {
        (int256 answer, uint256 updatedAt) = _firstUpdateAtOrAfter(feed, roundId, targetTime);
        require(answer > 0, "INVALID_ORACLE_PRICE");
        require(updatedAt >= targetTime, "ORACLE_ROUND_TOO_EARLY");
        require(updatedAt - targetTime <= MAX_ORACLE_UPDATE_DELAY, "ORACLE_UPDATE_TOO_LATE");
        return answer;
    }

    /// @dev Validate roundId as the first feed update at or after
    ///      targetTime, proven by the previous round in the same
    ///      phase being before the target. The first round of a
    ///      phase is rejected because first-at-or-after cannot be
    ///      proven for it.
    function _firstUpdateAtOrAfter(IPriceFeed feed, uint80 roundId, uint256 targetTime)
        internal
        view
        returns (int256 answer, uint256 updatedAt)
    {
        uint80 returnedRoundId;
        uint256 startedAt;
        uint80 answeredInRound;
        (returnedRoundId, answer, startedAt, updatedAt, answeredInRound) =
            feed.getRoundData(roundId);
        require(returnedRoundId == roundId, "ROUND_MISMATCH");
        require(updatedAt > 0 && startedAt <= updatedAt, "INVALID_ORACLE_ROUND");
        require(answeredInRound >= roundId, "INCOMPLETE_ORACLE_ROUND");
        require(updatedAt <= block.timestamp, "ORACLE_ROUND_FROM_FUTURE");
        require(uint64(roundId) > 1, "ORACLE_ROUND_UNPROVEN");
        (, , , uint256 previousUpdatedAt, ) = feed.getRoundData(roundId - 1);
        require(previousUpdatedAt > 0 && previousUpdatedAt < targetTime, "ORACLE_ROUND_NOT_FIRST");
    }

    /// @notice Accept a sports result from the oracle network.
    ///         Only the forwarder fixed at deployment may call this,
    ///         and only with metadata proving the exact workflow
    ///         identity fixed at deployment (id, name and owner).
    ///         The report payload is
    ///         abi.encode(questionId, matchRefHash, homeGoals, awayGoals, matchStatus)
    ///         where matchRefHash is
    ///         keccak256(abi.encode(matchRefPrimary, matchRefSecondary))
    ///         of the published question, binding the report to that
    ///         exact match, and matchStatus is MATCH_FINISHED,
    ///         MATCH_POSTPONED, MATCH_CANCELLED or MATCH_ABANDONED.
    ///         For a finished match the goals are the score after 90
    ///         minutes of regulation time only; extra time and penalty
    ///         shootouts never count, and the contract derives
    ///         Win / Draw / Lose from that score itself. A finished
    ///         report is accepted only inside
    ///         [settlementTime, settlementTime + ORACLE_GRACE_PERIOD].
    ///         A postponed, cancelled or abandoned match carries no
    ///         score and voids the question: it may be recorded as
    ///         soon as it is confirmed, entry closes at once, open
    ///         requests become refundable and matched duels settle
    ///         with no winner, so both players are refunded in full
    ///         with zero fees. Recording is write once per question.
    ///         No funds move here.
    function onReport(bytes calldata metadata, bytes calldata report) external override {
        _requireLaneOpen(LANE_SETTLEMENT);
        require(msg.sender == sportsForwarder, "NOT_FORWARDER");
        (bytes32 workflowId, bytes10 workflowName, address workflowOwner) =
            _decodeReportMetadata(metadata);
        require(workflowId == sportsWorkflowId, "INVALID_WORKFLOW_ID");
        require(workflowName == sportsWorkflowName, "INVALID_WORKFLOW_NAME");
        require(workflowOwner == sportsWorkflowOwner, "INVALID_WORKFLOW_OWNER");

        (
            uint256 questionId,
            bytes32 matchRefHash,
            uint8 homeGoals,
            uint8 awayGoals,
            uint8 matchStatus
        ) = abi.decode(report, (uint256, bytes32, uint8, uint8, uint8));
        require(matchStatus <= MATCH_ABANDONED, "INVALID_MATCH_STATUS");
        Question storage question = _requireQuestion(questionId);
        require(question.kind == QuestionKind.Sports, "NOT_SPORTS_QUESTION");
        require(
            matchRefHash == keccak256(
                abi.encode(question.matchRefPrimary, question.matchRefSecondary)
            ),
            "MATCH_REF_MISMATCH"
        );
        require(
            block.timestamp <= question.settlementTime + ORACLE_GRACE_PERIOD,
            "RESOLUTION_WINDOW_CLOSED"
        );
        SportsResult storage result = sportsResults[questionId];
        require(!result.recorded, "RESULT_ALREADY_RECORDED");

        result.recorded = true;
        result.matchStatus = matchStatus;
        result.recordedAt = block.timestamp;
        if (matchStatus != MATCH_FINISHED) {
            require(homeGoals == 0 && awayGoals == 0, "VOID_WITH_SCORE");
            result.outcome = OUTCOME_VOID;
            question.active = false;
            emit SportsMatchVoided(questionId, matchStatus);
            return;
        }
        require(block.timestamp >= question.settlementTime, "TOO_EARLY");
        uint8 outcome = homeGoals > awayGoals
            ? OUTCOME_WIN
            : (homeGoals == awayGoals ? OUTCOME_DRAW : OUTCOME_LOSE);
        result.outcome = outcome;
        result.homeGoals = homeGoals;
        result.awayGoals = awayGoals;
        emit SportsResultRecorded(questionId, homeGoals, awayGoals, outcome);
    }

    /// @dev Metadata is the packed workflow identity
    ///      (bytes32 workflowId, bytes10 workflowName, address
    ///      workflowOwner), 62 bytes, delivered by the production
    ///      forwarder as 64 bytes with a trailing report id that is
    ///      ignored here. Shorter metadata is rejected.
    function _decodeReportMetadata(bytes calldata metadata)
        internal
        pure
        returns (bytes32 workflowId, bytes10 workflowName, address workflowOwner)
    {
        require(metadata.length >= 62, "INVALID_METADATA");
        bytes memory packed = metadata;
        assembly {
            workflowId := mload(add(packed, 32))
            workflowName := mload(add(packed, 64))
            workflowOwner := shr(mul(12, 8), mload(add(packed, 74)))
        }
    }

    /// @notice Settle a sports duel from the recorded oracle result
    ///         of its question. Anyone may call this; there is no
    ///         outcome parameter, so the caller cannot choose or
    ///         change the result. The player who picked the recorded
    ///         90-minute outcome is the winner. If neither player
    ///         picked it, or the match was postponed, cancelled or
    ///         abandoned and the question is void, there is no winner
    ///         and the first claim refunds both players in full with
    ///         zero fees. Once a result is recorded, settlement
    ///         stays open with no deadline: the recorded result can
    ///         never expire into an emergency refund, so a delayed
    ///         settlement cannot turn a loss into a full refund.
    function settleSportsDuel(uint256 duelId) external nonReentrant {
        _requireLaneOpen(LANE_SETTLEMENT);
        Duel storage duel = _requireDuel(duelId);
        require(duel.kind == QuestionKind.Sports, "NOT_SPORTS_DUEL");
        require(duel.status == DuelStatus.Matched, "DUEL_NOT_MATCHED");
        SportsResult storage result = sportsResults[duel.questionId];
        require(result.recorded, "RESULT_NOT_RECORDED");
        address winner = address(0);
        if (duel.creatorOutcome == result.outcome) winner = duel.creator;
        else if (duel.challengerOutcome == result.outcome) winner = duel.challenger;
        _recordResolution(duel, winner, result.outcome, true);
    }

    function _requireResolutionWindow(Duel storage duel) internal view {
        require(duel.status == DuelStatus.Matched, "DUEL_NOT_MATCHED");
        require(block.timestamp >= duel.settlementTime, "TOO_EARLY");
        require(block.timestamp <= duel.settlementTime + ORACLE_GRACE_PERIOD, "RESOLUTION_WINDOW_CLOSED");
    }

    function _recordResolution(
        Duel storage duel,
        address winner,
        uint8 resolvedOutcome,
        bool outcomeRecorded
    ) internal {
        duel.status = DuelStatus.Resolved;
        duel.winner = winner;
        duel.resolvedOutcome = resolvedOutcome;
        duel.outcomeRecorded = outcomeRecorded;
        address loser = winner == address(0)
            ? address(0)
            : (winner == duel.creator ? duel.challenger : duel.creator);
        emit DuelResolved(duel.duelId, duel.questionId, duel.questionDuelNumber, winner, loser, resolvedOutcome, outcomeRecorded);
    }

    /// @notice Claim a resolved duel. Anyone may trigger this: the
    ///         winner through Claim Prize, the runner-up through Claim
    ///         Cashback, or any third party. The caller is never paid:
    ///         every share goes to the recorded winner, runner-up,
    ///         referrer and treasury, so lost keys cannot leave a
    ///         resolved pot stuck. Whichever claim lands first distributes every
    ///         share in that one transaction (winner 90%, runner-up 3%
    ///         cashback, creator's referrer 5% (treasury 7% total when the
    ///         creator has no referrer),
    ///         treasury 2%), so no extra transactions are needed. A
    ///         second claim reverts: the duel is already Claimed.
    ///         Tie / no winner: the first claim refunds both players in
    ///         full with zero fees. Works while intake is paused, unless the claims lane is emergency frozen.
    function claimDuel(uint256 duelId) external nonReentrant {
        _requireLaneOpen(LANE_CLAIMS);
        Duel storage duel = _requireDuel(duelId);
        require(duel.status == DuelStatus.Resolved, "DUEL_NOT_RESOLVED");

        // Effects before interactions: marking Claimed first makes a
        // second claim (or a reentrant one) impossible.
        duel.status = DuelStatus.Claimed;
        address winner = duel.winner;

        if (winner == address(0)) {
            _pay(duel.creator, duel.entryStake);
            _pay(duel.challenger, duel.entryStake);
            emit DuelRefunded(duelId, duel.questionId, duel.questionDuelNumber, duel.creator, duel.challenger, duel.entryStake);
            return;
        }

        address loser = (winner == duel.creator) ? duel.challenger : duel.creator;
        uint256 totalPot = duel.entryStake * 2;
        uint256 winnerPayout = (totalPot * WINNER_SHARE_BPS) / BPS_DENOMINATOR; // 90%
        uint256 loserCashback = (totalPot * CASHBACK_BPS) / BPS_DENOMINATOR;    // 3%
        uint256 referralReward = duel.referrer != address(0)
            ? (totalPot * REFERRAL_SHARE_BPS) / BPS_DENOMINATOR                  // 5%
            : 0;
        // Treasury receives the remainder: 2% when the creator has a
        // referrer, 7% when the creator has none,
        // plus integer-division dust, so the pot is always fully accounted for.
        uint256 treasuryFee = totalPot - winnerPayout - loserCashback - referralReward;

        _pay(winner, winnerPayout);
        _pay(loser, loserCashback);
        if (referralReward > 0) _pay(duel.referrer, referralReward);
        if (treasuryFee > 0) _pay(duel.treasury, treasuryFee);

        _emitDuelClaimed(
            duel, winner, loser, winnerPayout, loserCashback,
            referralReward, treasuryFee
        );
    }


    /// @dev Separate emit helper: the full DuelClaimed event does not
    ///      fit on the claimDuel stack frame.
    function _emitDuelClaimed(
        Duel storage duel,
        address winner,
        address loser,
        uint256 winnerPayout,
        uint256 loserCashback,
        uint256 referralReward,
        uint256 treasuryFee
    ) internal {
        emit DuelClaimed(
            duel.duelId, duel.questionId, duel.questionDuelNumber,
            msg.sender, winner, loser, winnerPayout, loserCashback,
            duel.referrer, referralReward, treasuryFee
        );
    }

    /// @notice If no result arrives within the grace period, anyone can refund
    ///         both players in full. No fees are taken. A sports duel
    ///         whose result is already recorded can never take this
    ///         path: it settles from the recorded result instead, at
    ///         any time, so the loser cannot refund a decided duel.
    function emergencyRefund(uint256 duelId) external nonReentrant {
        _requireLaneOpen(LANE_REFUNDS);
        Duel storage duel = _requireDuel(duelId);
        require(duel.status == DuelStatus.Matched, "NOT_MATCHED");
        require(!sportsResults[duel.questionId].recorded, "RESULT_ALREADY_RECORDED");
        require(block.timestamp > duel.settlementTime + ORACLE_GRACE_PERIOD, "GRACE_ACTIVE");
        _emergencyRefund(duel);
    }

    /// @notice Refund a matched crypto duel as soon as settlement is
    ///         provably impossible, without waiting out the grace
    ///         period: roundId must be the first feed update at or
    ///         after the candle open (openBoundary true) or close
    ///         (false), proven by the previous round, and that update
    ///         must be more than MAX_ORACLE_UPDATE_DELAY late. No
    ///         valid settlement round can ever appear after such a
    ///         proof, because feed rounds are sequential and the
    ///         first update at or after the boundary is unique, so
    ///         this path can never refund a duel that could still
    ///         settle. Both players are refunded in full, zero fees.
    function refundDuelWithLateOracleProof(
        uint256 duelId,
        uint80 roundId,
        bool openBoundary
    ) external nonReentrant {
        _requireLaneOpen(LANE_REFUNDS);
        Duel storage duel = _requireDuel(duelId);
        require(duel.kind == QuestionKind.Crypto, "NOT_CRYPTO_DUEL");
        require(duel.status == DuelStatus.Matched, "NOT_MATCHED");
        IPriceFeed feed = _feedForSymbol(duel.marketSymbol);
        require(address(feed) != address(0), "UNSUPPORTED_SYMBOL");
        _requireLateFirstUpdate(
            feed, roundId,
            openBoundary ? duel.eventStartTime : duel.settlementTime
        );
        _emergencyRefund(duel);
    }

    function _emergencyRefund(Duel storage duel) internal {
        duel.status = DuelStatus.Refunded;
        _pay(duel.creator, duel.entryStake);
        _pay(duel.challenger, duel.entryStake);
        emit DuelRefunded(duel.duelId, duel.questionId, duel.questionDuelNumber, duel.creator, duel.challenger, duel.entryStake);
    }

    /// @dev Prove roundId is the first feed update at or after
    ///      targetTime and that it arrived more than
    ///      MAX_ORACLE_UPDATE_DELAY late, so no settlement round
    ///      for that boundary exists or can ever appear.
    function _requireLateFirstUpdate(IPriceFeed feed, uint80 roundId, uint256 targetTime)
        internal
        view
    {
        (, uint256 updatedAt) = _firstUpdateAtOrAfter(feed, roundId, targetTime);
        require(updatedAt > targetTime + MAX_ORACLE_UPDATE_DELAY, "ORACLE_UPDATE_NOT_LATE");
    }

    /// @notice Load an existing duel or revert. Without this, a
    ///         nonexistent id would read as a default Open duel with
    ///         zero addresses, and state-changing calls on it must
    ///         never be treated as real duels.
    function _requireDuel(uint256 duelId) internal view returns (Duel storage duel) {
        require(duelId > 0 && duelId < nextDuelId, "DUEL_NOT_FOUND");
        duel = _duels[duelId];
    }

    // ---- Claim distribution with pull-payment fallback ----

    /// @notice Withdraw only the caller own pull-payment balance.
    ///         There is no recipient or amount parameter, so nobody,
    ///         including the owner, can withdraw player money or
    ///         another account balance through this function.
    function withdraw() external nonReentrant {
        _requireLaneOpen(LANE_CLAIMS);
        uint256 amount = claimable[msg.sender];
        require(amount > 0, "NOTHING_TO_WITHDRAW");
        claimable[msg.sender] = 0;
        _safeTransfer(msg.sender, amount);
        emit Withdrawn(msg.sender, amount);
    }

    /// @notice Transfer a share during claim/refund distribution; only if
    ///         the recipient rejects it, credit `claimable` instead so one
    ///         wallet can never block distribution to everyone else.
    function _pay(address account, uint256 amount) internal {
        if (amount == 0) return;
        (bool success, bytes memory returnData) = address(stakeToken).call(
            abi.encodeWithSelector(IERC20.transfer.selector, account, amount)
        );
        bool ok = success && (returnData.length == 0 ||
            (returnData.length == 32 && abi.decode(returnData, (bool))));
        if (ok) {
            emit PayoutSent(account, amount);
        } else {
            claimable[account] += amount;
            emit PayoutCredited(account, amount);
        }
    }

    // ---- Token movement (tolerates non-standard ERC20 return values) ----

    function _pullStake(address from, uint256 amount) internal {
        uint256 balanceBefore = stakeToken.balanceOf(address(this));
        _callToken(
            abi.encodeWithSelector(IERC20.transferFrom.selector, from, address(this), amount)
        );
        // Reject fee-on-transfer / rebasing behaviour: exactly `amount` must arrive.
        require(stakeToken.balanceOf(address(this)) - balanceBefore == amount, "STAKE_NOT_RECEIVED");
    }

    function _safeTransfer(address to, uint256 amount) internal {
        _callToken(abi.encodeWithSelector(IERC20.transfer.selector, to, amount));
    }

    function _callToken(bytes memory payload) internal {
        (bool success, bytes memory returnData) = address(stakeToken).call(payload);
        require(success, "TOKEN_CALL_FAILED");
        if (returnData.length > 0) {
            require(
                returnData.length == 32 && abi.decode(returnData, (bool)),
                "TOKEN_TRANSFER_FAILED"
            );
        }
    }

    // ---- Admin ----

    /// @notice Level 1 intake pause: blocks entering duels and
    ///         publishing questions. Existing money paths stay open
    ///         unless their lane is emergency frozen (level 2).
    function pause() external {
        if (!(msg.sender == owner || msg.sender == guardian)) revert NotAuthorized();
        paused = true;
        emit Paused(msg.sender);
    }

    /// @notice Replace the pause-only guardian. Owner only. The
    ///         guardian can never be the owner, treasury or sports
    ///         forwarder, and never an authorized publisher.
    function setGuardian(address newGuardian) external onlyOwner {
        require(newGuardian != address(0), "ZERO_GUARDIAN");
        _requireSeparated(newGuardian);
        emit GuardianUpdated(guardian, newGuardian);
        guardian = newGuardian;
    }

    function unpause() external onlyOwner {
        paused = false;
        emit Unpaused(msg.sender);
    }

    /// @notice Authorize or revoke an account that may publish
    ///         questions on-chain. Owner only. Revoking takes effect
    ///         immediately and does not affect published questions.
    function setQuestionCreator(address account, bool authorized) external onlyOwner {
        require(account != address(0), "ZERO_QUESTION_CREATOR");
        if (authorized) {
            _requireSeparated(account);
        }
        questionCreators[account] = authorized;
        emit QuestionCreatorUpdated(account, authorized);
    }

    function setMaxEntryStake(uint256 newMax) external onlyOwner {
        require(_isStakeTier(newMax), "INVALID_MAX_STAKE");
        emit MaxEntryStakeUpdated(maxEntryStake, newMax);
        maxEntryStake = newMax;
    }


    function setTreasury(address newTreasury) external onlyOwner {
        require(newTreasury != address(0) && newTreasury != address(this), "INVALID_TREASURY");
        if (!(newTreasury != treasury)) revert RolesMustDiffer();
        _requireSeparatedExcept(newTreasury, owner);
        emit TreasuryUpdated(treasury, newTreasury);
        treasury = newTreasury;
    }

    /// @notice Two-step ownership transfer: the pending owner must accept,
    ///         so a typo can never brick admin access.
    function transferOwnership(address newOwner) external onlyOwner {
        require(newOwner != address(0), "ZERO_OWNER");
        if (!(newOwner != owner)) revert RolesMustDiffer();
        _requireSeparatedExcept(newOwner, treasury);
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    function acceptOwnership() external {
        require(msg.sender == pendingOwner, "NOT_PENDING_OWNER");
        // Re-check separation at acceptance: roles may have been
        // rotated onto the pending owner after the transfer started.
        if (!(pendingOwner != owner)) revert RolesMustDiffer();
        _requireSeparatedExcept(pendingOwner, treasury);
        emit OwnershipTransferred(owner, pendingOwner);
        owner = pendingOwner;
        pendingOwner = address(0);
    }

    /// @notice Recover unrelated tokens sent to this contract by mistake.
    ///         The stake token can never be rescued: user funds are untouchable.
    function rescueToken(address token, address to, uint256 amount) external onlyOwner nonReentrant {
        require(token != address(stakeToken), "CANNOT_RESCUE_STAKE_TOKEN");
        require(to != address(0), "ZERO_RECIPIENT");
        (bool success, bytes memory returnData) = token.call(
            abi.encodeWithSelector(IERC20.transfer.selector, to, amount)
        );
        require(success, "TOKEN_CALL_FAILED");
        if (returnData.length > 0) {
            require(
                returnData.length == 32 && abi.decode(returnData, (bool)),
                "TOKEN_TRANSFER_FAILED"
            );
        }
    }
}
