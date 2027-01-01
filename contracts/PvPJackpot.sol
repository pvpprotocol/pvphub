// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.20;

/// @title PvPJackpot
/// @notice Daily close price jackpot for BTC, ETH, gold, the
///         S&P 500 index, Tesla, Anthropic and SpaceX.
/// @dev Tickets are generic per tier. A player buys any number of
///      tickets of one tier in a single transaction (for example
///      100 tickets at $1) and they wait in the player's on-chain
///      ticket box, separate from any symbol or day. Unused tickets
///      never expire and can be refunded in full at any time. To
///      play, the player spends one ticket from the box on a whole
///      dollar close prediction for one symbol, tier and UTC daily
///      candle, before entry closes at 18:00 UTC on the candle day.
///      Each wallet may submit at most two predictions per symbol,
///      tier and day, however many tickets it holds. Only submitted
///      predictions count toward the pool and prize. A prediction
///      wins only when it equals the close price rounded to the
///      nearest whole dollar; winning predictions split 90% of the
///      pool equally and the treasury receives 10%. Submitted
///      prediction money belongs to the pool and is never refunded:
///      if no prediction wins, the whole pool rolls over into the
///      next day pool for the same symbol and tier. Only unused
///      tickets still in the box can be refunded. Every purchase,
///      unused ticket refund, prediction (number 1 or 2 in its pool,
///      with its price), claim and rollover is recorded on-chain,
///      and a submitted prediction can never be edited or cancelled.
///      Settlement is permissionless and reads only the immutable
///      feed fixed at deployment: the first feed update at or after
///      candle close, proven by the previous round and no more than
///      ten minutes late. Settlement stays open for a 30 day grace
///      period. If that update never arrives, the whole pool rolls
///      over into the next day pool after the grace period.
interface IJackpotPriceFeed {
    function decimals() external view returns (uint8);
    function getRoundData(uint80 _roundId) external view returns (
        uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound
    );
}

interface IJackpotToken {
    function decimals() external view returns (uint8);
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

contract PvPJackpot {
    uint8 public constant SYMBOL_BTC = 0;
    uint8 public constant SYMBOL_ETH = 1;
    uint8 public constant SYMBOL_GOLD = 2;
    uint8 public constant SYMBOL_SPX = 3;
    uint8 public constant SYMBOL_TSLA = 4;
    uint8 public constant SYMBOL_ANT = 5;
    uint8 public constant SYMBOL_SPCX = 6;
    uint8 public constant SYMBOL_COUNT = 7;
    uint256 public constant DAY = 1 days;
    uint256 public constant ENTRY_CLOSE_AFTER_OPEN = 18 hours;
    uint256 public constant MAX_ORACLE_UPDATE_DELAY = 10 minutes;
    uint256 public constant ORACLE_GRACE_PERIOD = 30 days;
    uint256 public constant MAX_PREDICTIONS_PER_WALLET = 2;
    uint256 public constant MAX_TICKETS_PER_PURCHASE = 1000;

    enum PoolStatus { Open, Settled, RolledOver }

    struct Pool {
        uint256 submittedCount;
        uint256 ticketTotal;
        uint256 rolloverIn;
        uint256 closePriceDollars;
        uint256 winnerCount;
        uint256 prizePerTicket;
        uint256 rolledOverAmount;
        bool rolloverMoved;
        PoolStatus status;
    }

    struct Ticket {
        address player;
        uint8 symbol;
        uint256 tier;
        uint256 dayStart;
        uint256 predictionDollars;
        uint8 ticketNumber;
        bool claimed;
    }

    /// @notice Replaceable through a two-step transfer so a lost or
    ///         compromised owner key can be rotated to a multisig.
    ///         The owner can pause and set caps but cannot move
    ///         player money or change a settled result.
    address public owner;
    address public pendingOwner;
    /// @notice Replaceable by the owner. Receives the 10% pool
    ///         share at settlement; player prizes and refunds never
    ///         depend on this address.
    address public treasury;
    /// @notice Incident-response address that can pause entry and
    ///         freeze a money-moving lane for at most two hours,
    ///         but cannot unpause, extend, move funds or change
    ///         any setting.
    address public guardian;
    IJackpotToken public immutable stakeToken;
    IJackpotPriceFeed public immutable btcFeed;
    IJackpotPriceFeed public immutable ethFeed;
    IJackpotPriceFeed public immutable goldFeed;
    IJackpotPriceFeed public immutable spxFeed;
    IJackpotPriceFeed public immutable tslaFeed;
    IJackpotPriceFeed public immutable antFeed;
    IJackpotPriceFeed public immutable spcxFeed;
    uint256 public immutable firstDayStart;
    bool public paused;
    uint8 internal constant LANE_REFUNDS = 0;
    uint8 internal constant LANE_SETTLEMENT = 1;
    uint8 internal constant LANE_CLAIMS = 2;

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
        require(isGuardian || msg.sender == owner, "NOT_AUTHORIZED");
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

    /// @notice Highest ticket tier that may be bought or submitted.
    ///         Soft launch setting is $5, so only $1 and $5 tickets
    ///         can be played. Adjustable by the owner.
    uint256 public maxTicketTier;

    mapping(bytes32 => Pool) private _pools;
    // Submitted tickets per pool keyed by prediction, counted at
    // submission time so settlement reads the winner
    // count in O(1) instead of scanning every ticket in the pool.
    mapping(bytes32 => mapping(uint256 => uint256)) private _predictionCounts;
    // Generic tickets held in each wallet ticket box, per tier.
    mapping(address => mapping(uint256 => uint256)) private _ticketBox;
    // Predictions per wallet in one pool (symbol, tier and day).
    mapping(bytes32 => mapping(address => uint256)) private _walletPoolPredictionCounts;
    // Next day that must settle for each symbol and tier. Pools settle
    // in chronological order so a rollover can never skip a day.
    mapping(bytes32 => uint256) public nextSettlementDay;
    mapping(address => uint256) public claimable;
    mapping(address => uint256[]) private _playerTickets;
    Ticket[] private _tickets;
    uint256 private _lock = 1;

    event TicketsBought(address indexed player, uint256 tier, uint256 quantity, uint256 boxBalance);
    event TicketsRefunded(address indexed player, uint256 tier, uint256 quantity, uint256 boxBalance);
    event PredictionSubmitted(uint256 indexed ticketId, address indexed player, uint8 symbol, uint256 tier, uint256 dayStart, uint256 predictionDollars, uint8 ticketNumber);
    event PoolSettled(uint8 symbol, uint256 tier, uint256 dayStart, uint256 closePriceDollars, uint256 winnerCount, uint256 poolTotal, uint256 prizePerTicket, uint256 rolledOver);
    event PoolRolledOver(uint8 symbol, uint256 tier, uint256 dayStart, uint256 rolledOver);
    event TicketClaimed(uint256 indexed ticketId, address indexed player, uint256 amount);
    event Paused(bool paused);
    event Withdrawn(address indexed account, uint256 amount);
    event OwnershipTransferStarted(address indexed currentOwner, address indexed pendingOwner);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event TreasuryUpdated(address indexed previousTreasury, address indexed newTreasury);
    event GuardianUpdated(address indexed previousGuardian, address indexed newGuardian);
    event MaxTicketTierUpdated(uint256 previousMax, uint256 newMax);

    modifier nonReentrant() {
        require(_lock == 1, "REENTRANT");
        _lock = 2;
        _;
        _lock = 1;
    }

    /// @param feeds_ One immutable 8-decimal feed per symbol, in
    ///        symbol order: BTC, ETH, GOLD, SPX, TSLA, ANT, SPCX.
    ///        Every feed must be a different contract so one symbol
    ///        can never settle from another symbol feed.
    constructor(
        address owner_,
        address treasury_,
        address guardian_,
        address stakeToken_,
        address[7] memory feeds_,
        uint256 firstDayStart_,
        uint256 maxTicketTier_
    ) {
        require(owner_ != address(0) && treasury_ != address(0), "INVALID_ADDRESS");
        require(guardian_ != address(0), "INVALID_ADDRESS");
        // Role separation is enforced, not just documented.
        require(owner_ != treasury_ && owner_ != guardian_ &&
            treasury_ != guardian_, "ROLES_MUST_DIFFER");
        require(stakeToken_ != address(0), "INVALID_ADDRESS");
        // Stake tiers are whole dollars in 6-decimal base units. A
        // token with other decimals, or no contract at the token
        // address, would silently rescale or break every ticket.
        require(IJackpotToken(stakeToken_).decimals() == 6, "INVALID_TOKEN_DECIMALS");
        // No role, the stake token or a feed may be this contract
        // or each other: a treasury share paid to the contract, the
        // token or a feed would be locked or misdirected, and a
        // feed that is also the stake token could never settle
        // honestly. address(this) is already known here.
        require(owner_ != address(this) && treasury_ != address(this) &&
            guardian_ != address(this) && stakeToken_ != address(this),
            "INVALID_ADDRESS");
        require(owner_ != stakeToken_ && treasury_ != stakeToken_ &&
            guardian_ != stakeToken_, "ROLES_MUST_DIFFER");
        _requireTier(maxTicketTier_);
        require(firstDayStart_ % DAY == 0 && firstDayStart_ + DAY > block.timestamp, "INVALID_FIRST_DAY");
        for (uint256 i = 0; i < feeds_.length; i++) {
            require(feeds_[i] != address(0), "INVALID_ADDRESS");
            require(feeds_[i] != address(this) && feeds_[i] != stakeToken_ &&
                feeds_[i] != owner_ && feeds_[i] != treasury_ &&
                feeds_[i] != guardian_, "INVALID_FEED");
            require(IJackpotPriceFeed(feeds_[i]).decimals() == 8, "INVALID_FEED_DECIMALS");
            for (uint256 j = i + 1; j < feeds_.length; j++) {
                require(feeds_[i] != feeds_[j], "DUPLICATE_FEED");
            }
        }
        owner = owner_;
        treasury = treasury_;
        guardian = guardian_;
        maxTicketTier = maxTicketTier_;
        // Start paused: entry opens only when the owner unpauses
        // after verifying the deployment on-chain.
        paused = true;
        stakeToken = IJackpotToken(stakeToken_);
        btcFeed = IJackpotPriceFeed(feeds_[0]);
        ethFeed = IJackpotPriceFeed(feeds_[1]);
        goldFeed = IJackpotPriceFeed(feeds_[2]);
        spxFeed = IJackpotPriceFeed(feeds_[3]);
        tslaFeed = IJackpotPriceFeed(feeds_[4]);
        antFeed = IJackpotPriceFeed(feeds_[5]);
        spcxFeed = IJackpotPriceFeed(feeds_[6]);
        firstDayStart = firstDayStart_;
        uint256[5] memory tiers = _tiers();
        for (uint8 symbol = 0; symbol < SYMBOL_COUNT; symbol++) {
            for (uint256 i = 0; i < tiers.length; i++) {
                nextSettlementDay[_seriesKey(symbol, tiers[i])] = firstDayStart_;
            }
        }
    }

    /// @notice Level 1 intake pause. Owner may pause or unpause,
    ///         the guardian may only pause. Existing money paths
    ///         stay open unless their lane is emergency frozen.
    function setPaused(bool paused_) external {
        if (paused_) {
            require(msg.sender == owner || msg.sender == guardian, "NOT_AUTHORIZED");
        } else {
            require(msg.sender == owner, "NOT_OWNER");
        }
        paused = paused_;
        emit Paused(paused_);
    }

    /// @notice Two-step ownership transfer: the pending owner must
    ///         accept, so a typo can never brick admin access.
    function transferOwnership(address newOwner) external {
        require(msg.sender == owner, "NOT_OWNER");
        require(newOwner != address(0), "INVALID_ADDRESS");
        require(newOwner != owner && newOwner != treasury &&
            newOwner != guardian, "ROLES_MUST_DIFFER");
        _requireNotSelfTokenOrFeed(newOwner);
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    function acceptOwnership() external {
        require(msg.sender == pendingOwner, "NOT_PENDING_OWNER");
        // Re-check separation at acceptance: roles may have been
        // rotated onto the pending owner after the transfer started.
        require(pendingOwner != treasury && pendingOwner != guardian,
            "ROLES_MUST_DIFFER");
        _requireNotSelfTokenOrFeed(pendingOwner);
        emit OwnershipTransferred(owner, pendingOwner);
        owner = pendingOwner;
        pendingOwner = address(0);
    }

    function setTreasury(address newTreasury) external {
        require(msg.sender == owner, "NOT_OWNER");
        require(newTreasury != address(0), "INVALID_ADDRESS");
        require(newTreasury != owner && newTreasury != treasury &&
            newTreasury != guardian, "ROLES_MUST_DIFFER");
        _requireNotSelfTokenOrFeed(newTreasury);
        emit TreasuryUpdated(treasury, newTreasury);
        treasury = newTreasury;
    }

    function setGuardian(address newGuardian) external {
        require(msg.sender == owner, "NOT_OWNER");
        require(newGuardian != address(0), "INVALID_ADDRESS");
        require(newGuardian != owner && newGuardian != treasury &&
            newGuardian != guardian, "ROLES_MUST_DIFFER");
        _requireNotSelfTokenOrFeed(newGuardian);
        emit GuardianUpdated(guardian, newGuardian);
        guardian = newGuardian;
    }

    function setMaxTicketTier(uint256 newMax) external {
        require(msg.sender == owner, "NOT_OWNER");
        _requireTier(newMax);
        emit MaxTicketTierUpdated(maxTicketTier, newMax);
        maxTicketTier = newMax;
    }


    /// @notice Buy generic tickets of one tier into the ticket box,
    ///         in any quantity in a single transaction. Tickets are
    ///         not tied to a symbol or day until a prediction spends
    ///         one, and unused tickets never expire.
    function buyTickets(uint256 tier, uint256 quantity) external nonReentrant returns (uint256 boxBalance) {
        require(!paused, "PAUSED");
        _requireTier(tier);
        require(tier <= maxTicketTier, "TIER_OVER_CAP");
        require(quantity > 0 && quantity <= MAX_TICKETS_PER_PURCHASE, "INVALID_QUANTITY");
        uint256 cost = tier * quantity;
        uint256 balanceBefore = stakeToken.balanceOf(address(this));
        require(_callToken(abi.encodeWithSelector(
            IJackpotToken.transferFrom.selector, msg.sender, address(this), cost
        )), "TRANSFER_FAILED");
        // Reject fee-on-transfer behaviour: exactly `cost` must arrive.
        require(stakeToken.balanceOf(address(this)) - balanceBefore == cost, "STAKE_NOT_RECEIVED");
        _ticketBox[msg.sender][tier] += quantity;
        boxBalance = _ticketBox[msg.sender][tier];
        emit TicketsBought(msg.sender, tier, quantity, boxBalance);
    }

    /// @notice Refund unused tickets from the ticket box in full.
    function refundTickets(uint256 tier, uint256 quantity) external nonReentrant returns (uint256 boxBalance) {
        _requireLaneOpen(LANE_REFUNDS);
        _requireTier(tier);
        require(quantity > 0, "INVALID_QUANTITY");
        require(_ticketBox[msg.sender][tier] >= quantity, "NOT_ENOUGH_TICKETS");
        _ticketBox[msg.sender][tier] -= quantity;
        boxBalance = _ticketBox[msg.sender][tier];
        _pay(msg.sender, tier * quantity);
        emit TicketsRefunded(msg.sender, tier, quantity, boxBalance);
    }

    /// @notice Spend one ticket from the box on a whole dollar close
    ///         prediction for one symbol, tier and day. At most two
    ///         predictions per wallet in one pool. Only submitted
    ///         predictions count toward the pool, and a submitted
    ///         prediction can never be edited or cancelled.
    function submitPrediction(uint8 symbol, uint256 tier, uint256 dayStart, uint256 predictionDollars)
        external
        nonReentrant
        returns (uint256 ticketId)
    {
        require(!paused, "PAUSED");
        _requireSymbol(symbol);
        _requireTier(tier);
        require(tier <= maxTicketTier, "TIER_OVER_CAP");
        require(dayStart % DAY == 0 && dayStart >= firstDayStart, "INVALID_DAY");
        require(block.timestamp < dayStart + ENTRY_CLOSE_AFTER_OPEN, "ENTRY_CLOSED");
        require(dayStart <= block.timestamp + 2 * DAY, "DAY_TOO_FAR");
        require(predictionDollars > 0, "INVALID_PREDICTION");
        require(_ticketBox[msg.sender][tier] > 0, "NO_TICKET_IN_BOX");
        bytes32 key = _poolKey(symbol, tier, dayStart);
        Pool storage pool = _pools[key];
        require(pool.status == PoolStatus.Open, "POOL_CLOSED");
        require(
            _walletPoolPredictionCounts[key][msg.sender] < MAX_PREDICTIONS_PER_WALLET,
            "PREDICTION_LIMIT"
        );
        _ticketBox[msg.sender][tier]--;
        uint8 ticketNumber = uint8(_walletPoolPredictionCounts[key][msg.sender] + 1);
        ticketId = _tickets.length;
        _tickets.push(Ticket(msg.sender, symbol, tier, dayStart, predictionDollars, ticketNumber, false));
        _playerTickets[msg.sender].push(ticketId);
        _walletPoolPredictionCounts[key][msg.sender]++;
        _predictionCounts[key][predictionDollars]++;
        pool.submittedCount++;
        pool.ticketTotal += tier;
        emit PredictionSubmitted(
            ticketId, msg.sender, symbol, tier, dayStart, predictionDollars, ticketNumber
        );
    }

    /// @notice Settle one daily pool from the first feed update at or
    ///         after candle close. Anyone may call this.
    function settlePool(uint8 symbol, uint256 tier, uint256 dayStart, uint80 closeRoundId) external nonReentrant {
        _requireLaneOpen(LANE_SETTLEMENT);
        _requireSymbol(symbol);
        _requireTier(tier);
        bytes32 series = _seriesKey(symbol, tier);
        require(dayStart == nextSettlementDay[series], "SETTLE_IN_ORDER");
        uint256 closeTime = dayStart + DAY;
        require(block.timestamp >= closeTime, "CANDLE_NOT_CLOSED");
        require(block.timestamp <= closeTime + ORACLE_GRACE_PERIOD, "SETTLEMENT_WINDOW_CLOSED");
        bytes32 key = _poolKey(symbol, tier, dayStart);
        Pool storage pool = _pools[key];
        require(pool.status == PoolStatus.Open, "POOL_CLOSED");

        uint256 closeDollars = (uint256(_firstPriceAtOrAfter(_feed(symbol), closeRoundId, closeTime)) + 50_000_000) / 100_000_000;
        _finishPool(symbol, tier, dayStart, key, closeDollars);
    }

    function _finishPool(uint8 symbol, uint256 tier, uint256 dayStart, bytes32 key, uint256 closeDollars) internal {
        Pool storage pool = _pools[key];
        uint256 total = pool.ticketTotal + pool.rolloverIn;
        uint256 winners = _predictionCounts[key][closeDollars];
        pool.status = PoolStatus.Settled;
        pool.closePriceDollars = closeDollars;
        pool.winnerCount = winners;
        nextSettlementDay[_seriesKey(symbol, tier)] = dayStart + DAY;
        uint256 rolledOver = 0;
        if (winners == 0) {
            // Submitted prediction money is never refunded. The
            // whole pool moves into the next day pool at once.
            // Settlement is chronological, so that pool cannot have
            // settled before this one.
            rolledOver = total;
            pool.rolledOverAmount = total;
            pool.rolloverMoved = true;
            if (total > 0) {
                _pools[_poolKey(symbol, tier, dayStart + DAY)].rolloverIn += total;
            }
        } else {
            pool.prizePerTicket = ((total * 90) / 100) / winners;
            uint256 treasuryShare = total - (pool.prizePerTicket * winners);
            if (treasuryShare > 0) _pay(treasury, treasuryShare);
        }
        emit PoolSettled(symbol, tier, dayStart, closeDollars, winners, total, pool.prizePerTicket, rolledOver);
    }

    /// @notice Emergency path when no valid close update arrived in
    ///         time. Submitted prediction money is never refunded:
    ///         the whole pool, including any rollover it received,
    ///         moves into the next day pool for the same symbol and
    ///         tier. Anyone may call this after the grace period.
    function rolloverPool(uint8 symbol, uint256 tier, uint256 dayStart) external nonReentrant {
        _requireLaneOpen(LANE_SETTLEMENT);
        _requireSymbol(symbol);
        _requireTier(tier);
        bytes32 series = _seriesKey(symbol, tier);
        require(dayStart == nextSettlementDay[series], "SETTLE_IN_ORDER");
        Pool storage pool = _pools[_poolKey(symbol, tier, dayStart)];
        require(pool.status == PoolStatus.Open, "POOL_CLOSED");
        // After the grace period anyone may roll the pool over. A
        // pool with no submitted prediction may roll over as soon
        // as the candle closes: entry closed hours earlier, the
        // prediction count is final, no winner is possible at any
        // close price, and the whole rollover moves on without
        // waiting for an oracle update that cannot change it.
        require(
            block.timestamp > dayStart + DAY + ORACLE_GRACE_PERIOD ||
                (block.timestamp >= dayStart + DAY && pool.submittedCount == 0),
            "GRACE_PERIOD_ACTIVE"
        );
        _rolloverPool(symbol, tier, dayStart, series);
    }

    /// @notice Roll a pool over as soon as settlement is provably
    ///         impossible, without waiting out the grace period:
    ///         roundId must be the first feed update at or after
    ///         candle close, proven by the previous round, and more
    ///         than MAX_ORACLE_UPDATE_DELAY late. No valid close
    ///         round can ever appear after such a proof, because
    ///         feed rounds are sequential and the first update at
    ///         or after close is unique. Submitted prediction money
    ///         is never refunded: the whole pool moves into the
    ///         next day pool for the same symbol and tier.
    function rolloverPoolWithLateOracleProof(
        uint8 symbol,
        uint256 tier,
        uint256 dayStart,
        uint80 roundId
    ) external nonReentrant {
        _requireLaneOpen(LANE_SETTLEMENT);
        _requireSymbol(symbol);
        _requireTier(tier);
        bytes32 series = _seriesKey(symbol, tier);
        require(dayStart == nextSettlementDay[series], "SETTLE_IN_ORDER");
        Pool storage pool = _pools[_poolKey(symbol, tier, dayStart)];
        require(pool.status == PoolStatus.Open, "POOL_CLOSED");
        _requireLateFirstUpdate(_feed(symbol), roundId, dayStart + DAY);
        _rolloverPool(symbol, tier, dayStart, series);
    }

    function _rolloverPool(uint8 symbol, uint256 tier, uint256 dayStart, bytes32 series) internal {
        Pool storage pool = _pools[_poolKey(symbol, tier, dayStart)];
        uint256 amount = pool.ticketTotal + pool.rolloverIn;
        pool.status = PoolStatus.RolledOver;
        pool.rolledOverAmount = amount;
        pool.rolloverMoved = true;
        nextSettlementDay[series] = dayStart + DAY;
        if (amount > 0) {
            _pools[_poolKey(symbol, tier, dayStart + DAY)].rolloverIn += amount;
        }
        emit PoolRolledOver(symbol, tier, dayStart, amount);
    }

    /// @dev Prove roundId is the first feed update at or after
    ///      targetTime and that it arrived more than
    ///      MAX_ORACLE_UPDATE_DELAY late, so no settlement round
    ///      for that boundary exists or can ever appear.
    function _requireLateFirstUpdate(
        IJackpotPriceFeed feed,
        uint80 roundId,
        uint256 targetTime
    ) internal view {
        (, uint256 updatedAt) = _firstUpdateAtOrAfter(feed, roundId, targetTime);
        require(updatedAt > targetTime + MAX_ORACLE_UPDATE_DELAY, "ORACLE_UPDATE_NOT_LATE");
    }

    /// @notice Claim a winning ticket prize. Anyone may trigger the
    ///         claim: the money always goes to the recorded ticket
    ///         player, never to the caller, so lost keys do not
    ///         leave a prize stuck. Losing and no-winner submitted
    ///         predictions have no claim and no refund; their money
    ///         stays in the pool or rolls over with it.
    function claimTicket(uint256 ticketId) external nonReentrant returns (uint256 amount) {
        _requireLaneOpen(LANE_CLAIMS);
        require(ticketId < _tickets.length, "UNKNOWN_TICKET");
        Ticket storage ticket = _tickets[ticketId];
        require(!ticket.claimed, "ALREADY_CLAIMED");
        Pool storage pool = _pools[_poolKey(ticket.symbol, ticket.tier, ticket.dayStart)];
        require(pool.status == PoolStatus.Settled, "POOL_NOT_SETTLED");
        require(pool.winnerCount > 0, "NO_WINNER");
        require(ticket.predictionDollars == pool.closePriceDollars, "NOT_A_WINNER");
        amount = pool.prizePerTicket;
        ticket.claimed = true;
        _pay(ticket.player, amount);
        emit TicketClaimed(ticketId, ticket.player, amount);
    }

    /// @notice Withdraw only the caller own pull-payment balance.
    ///         There is no recipient or amount parameter, so nobody,
    ///         including the owner, can withdraw player money or
    ///         another account balance through this function.
    function withdraw() external nonReentrant {
        _requireLaneOpen(LANE_CLAIMS);
        uint256 amount = claimable[msg.sender];
        require(amount > 0, "NOTHING_TO_WITHDRAW");
        claimable[msg.sender] = 0;
        require(_callToken(abi.encodeWithSelector(
            IJackpotToken.transfer.selector, msg.sender, amount
        )), "TRANSFER_FAILED");
        emit Withdrawn(msg.sender, amount);
    }

    function getPool(uint8 symbol, uint256 tier, uint256 dayStart) external view returns (Pool memory) {
        return _pools[_poolKey(symbol, tier, dayStart)];
    }

    function ticketCount() external view returns (uint256) {
        return _tickets.length;
    }

    function getTicket(uint256 ticketId) external view returns (Ticket memory) {
        require(ticketId < _tickets.length, "UNKNOWN_TICKET");
        return _tickets[ticketId];
    }

    function playerTicketIds(address player) external view returns (uint256[] memory) {
        return _playerTickets[player];
    }

    function playerTicketCount(address player) external view returns (uint256) {
        return _playerTickets[player].length;
    }

    /// @notice One page of a player ticket ids, so reading a long
    ///         history never needs one unbounded return.
    function playerTicketIdsRange(address player, uint256 offset, uint256 limit)
        external
        view
        returns (uint256[] memory ids)
    {
        uint256 total = _playerTickets[player].length;
        if (offset >= total || limit == 0) return new uint256[](0);
        uint256 count = total - offset;
        if (count > limit) count = limit;
        ids = new uint256[](count);
        for (uint256 i = 0; i < count; i++) {
            ids[i] = _playerTickets[player][offset + i];
        }
    }

    function walletPredictionsInPool(address player, uint8 symbol, uint256 tier, uint256 dayStart)
        external
        view
        returns (uint256)
    {
        return _walletPoolPredictionCounts[_poolKey(symbol, tier, dayStart)][player];
    }

    /// @notice Generic tickets of one tier in a wallet ticket box.
    function ticketBoxBalance(address player, uint256 tier) external view returns (uint256) {
        return _ticketBox[player][tier];
    }

    /// @notice Ticket box counts for every tier, in tier order:
    ///         $1, $5, $10, $100, $1,000.
    function ticketBoxBalances(address player) external view returns (uint256[5] memory balances) {
        uint256[5] memory tiers = _tiers();
        for (uint256 i = 0; i < tiers.length; i++) {
            balances[i] = _ticketBox[player][tiers[i]];
        }
    }

    /// @dev Low-level token call that tolerates a missing return
    ///      value and treats a malformed one as failure instead of
    ///      reverting, so one bad transfer can never block a
    ///      distribution: _pay credits claimable instead.
    function _callToken(bytes memory payload) internal returns (bool) {
        (bool success, bytes memory returnData) = address(stakeToken).call(payload);
        return success && (returnData.length == 0 ||
            (returnData.length == 32 && abi.decode(returnData, (bool))));
    }

    function _pay(address to, uint256 amount) internal {
        if (amount == 0) return;
        if (_callToken(abi.encodeWithSelector(
            IJackpotToken.transfer.selector, to, amount
        ))) {
        } else {
            claimable[to] += amount;
        }
    }

    function _firstPriceAtOrAfter(IJackpotPriceFeed feed, uint80 roundId, uint256 targetTime)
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
    ///      phase being before the target.
    function _firstUpdateAtOrAfter(IJackpotPriceFeed feed, uint80 roundId, uint256 targetTime)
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

    /// @notice The immutable feed for one jackpot symbol.
    function feedFor(uint8 symbol) external view returns (address) {
        _requireSymbol(symbol);
        return address(_feed(symbol));
    }

    function _feed(uint8 symbol) internal view returns (IJackpotPriceFeed) {
        if (symbol == SYMBOL_BTC) return btcFeed;
        if (symbol == SYMBOL_ETH) return ethFeed;
        if (symbol == SYMBOL_GOLD) return goldFeed;
        if (symbol == SYMBOL_SPX) return spxFeed;
        if (symbol == SYMBOL_TSLA) return tslaFeed;
        if (symbol == SYMBOL_ANT) return antFeed;
        return spcxFeed;
    }

    /// @dev A role address may never be this contract, the stake
    ///      token or a price feed: payouts to any of those would be
    ///      locked in the contract or sent to a contract that is
    ///      not a payout wallet.
    function _requireNotSelfTokenOrFeed(address account) internal view {
        require(account != address(this) && account != address(stakeToken) &&
            account != address(btcFeed) && account != address(ethFeed) &&
            account != address(goldFeed) && account != address(spxFeed) &&
            account != address(tslaFeed) && account != address(antFeed) &&
            account != address(spcxFeed), "INVALID_ADDRESS");
    }

    function _requireSymbol(uint8 symbol) internal pure {
        require(symbol < SYMBOL_COUNT, "UNSUPPORTED_SYMBOL");
    }

    function _requireTier(uint256 tier) internal pure {
        require(
            tier == 1e6 || tier == 5e6 || tier == 10e6 || tier == 100e6 || tier == 1000e6,
            "INVALID_TIER"
        );
    }

    function _tiers() internal pure returns (uint256[5] memory) {
        return [uint256(1e6), 5e6, 10e6, 100e6, 1000e6];
    }

    function _seriesKey(uint8 symbol, uint256 tier) internal pure returns (bytes32) {
        return keccak256(abi.encode(symbol, tier));
    }

    function _poolKey(uint8 symbol, uint256 tier, uint256 dayStart) internal pure returns (bytes32) {
        return keccak256(abi.encode(symbol, tier, dayStart));
    }
}
