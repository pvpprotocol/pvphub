# pvphub Whitepaper

## Status: testnet rehearsal, no real money

pvphub.fun is currently in testnet rehearsal. No real money is used,
testnet tokens have no monetary value, and testnet balances, wins and
tickets create no right to any mainnet token, prize or payment. Never
send real funds to a testnet contract or address.

Real-money mainnet play has not launched. The planned order is
Robinhood Chain first and Base second. Mainnet launch is gated on all
of the following, and this document must be updated before launch to
state which gates have been met:

1. Legal advice obtained, licensing position confirmed for the
   operator and for each market served, restricted jurisdictions
   defined, and final Terms and Privacy pages published. Legal advice
   has not yet been obtained.
2. Official oracle feeds fixed in the contract for every symbol
   offered with real money on that network (see the trust model
   below). A bot-relayed, mock or owner-pushed feed, including the
   current Hyperliquid relay, is never acceptable for real money
   without a separately approved oracle architecture.
3. Football results delivered by an official oracle arrangement with
   two independent data sources that must agree (see below).
4. Grand Jackpot close-price sources for every symbol confirmed as
   suitable for real money, with the exact source per symbol
   published.
5. Contract review appropriate to real-money use. The code has not
   received a professional audit.

All times on pvphub are UTC. Every displayed time is shown in UTC
with the UTC label, and every candle boundary is aligned to UTC.

## Trust model: testnet rehearsal vs mainnet

This section states plainly who and what must be trusted today, and
what must change before real money. Nothing in the rehearsal should
be read as a claim that an official oracle settles rehearsal games.

### Crypto duels

- Testnet rehearsal (current): Hyperliquid is the primary price
  source for every price-based section, crypto duels and Grand
  Jackpot alike. At each candle open and close the protocol bot
  reads the Hyperliquid perpetual mark price for the symbol (BTC,
  ETH, SOL, HYPE and BNB on the main perpetual market) and records
  it on-chain in a rehearsal feed on the test network; the contract
  then settles from those recorded values. Independent sources are
  used only as a cross-check, and as a fallback for a boundary when
  Hyperliquid is unreachable. If a boundary recording is missed,
  it is backfilled inside the settlement grace window from the
  Hyperliquid one-minute candle that opens at the exact boundary,
  never from a later live price. The bot operator and the relay
  path are therefore trusted in rehearsal: a bot failure, delay or
  error can affect a recorded open or close price, and a perpetual
  mark price can differ from spot prices. The recorded values are
  on-chain and publicly checkable after the fact, but they are not
  delivered directly by an official oracle on the test network.
- Mainnet gate: a crypto symbol is offered with real money on a
  network only when an official oracle feed for that symbol exists
  on that network and is fixed in the contract at deployment, with
  no setter. On Robinhood Chain, BTC and ETH have official feeds;
  SOL, HYPE and BNB stay rehearsal-only there until official feeds
  exist or a separately approved oracle architecture is adopted. On
  Base, all five symbols have official feeds. Feed addresses must be
  verified against the official oracle directory on deployment day.
  Feed updates can be infrequent for some symbols, so candle
  durations must be chosen so that a first update at or after candle
  open and close, no more than 10 minutes late, is realistic;
  otherwise the emergency refund rule applies.

### Football duels

- Testnet rehearsal (current): the result comes from one sports data
  source, double-checked by the protocol bot before the bot records
  it on-chain. The bot operator and that single source are trusted
  in rehearsal.
- Mainnet gate: results must be delivered through an official
  oracle arrangement in which a workflow reads the 90-minute score,
  or the postponed, cancelled or abandoned status, from two
  reputable sports data sources, requires them to agree, and records
  it on-chain through the oracle forwarder fixed at deployment. The
  contract accepts only that exact workflow, derives Win, Draw or
  Lose from the 90-minute score itself, and records each result
  once. Nobody can enter or change a sports result manually.
  Real-money football also requires confirmed oracle workflow
  support and pricing on the launch network and data source
  licensing.

### Grand Jackpot

- Testnet rehearsal (current): the daily close price for every
  jackpot symbol, BTC, ETH, Gold, S&P 500, Tesla, Anthropic and
  SpaceX, is read by the protocol bot from Hyperliquid perpetual
  mark prices at the UTC day boundary and recorded on-chain in a
  rehearsal feed; settlement reads that recorded close. Independent
  sources are a cross-check and a fallback only when Hyperliquid is
  unreachable, and a missed boundary is backfilled inside the
  settlement grace window from the Hyperliquid one-minute candle
  that opens at the exact boundary. The bot operator is therefore
  trusted to record the correct close in rehearsal, and a perpetual
  mark price is a reference price only: it is not a share, index
  unit or claim on any company or index, and it can differ from
  spot, futures or exchange prices.
- Mainnet gate: the exact close-price source for every jackpot
  symbol, and how the close reaches the contract without a trusted
  manual step, must be confirmed and published before real-money
  tickets are sold. A symbol with no suitable source does not launch
  with real money.

## P2P Prediction

Risk to Reward Analysis: In traditional betting models, participants
face an unfavorable risk to reward ratio (for example at 1.3x odds, a
player risks 100% of capital for only 30% profit, while the loser
forfeits 100%). In pvphub, the winner receives 90% of the total pot
(1.8x their stake, an 80% net profit on stake), and the runner up
receives 3% cashback. Cashback is paid only with the claim
transaction, not automatically at settlement.

Two participants lock equal collateral into the canonical escrow
smart contract. Matching is automatic and first in, first out,
enforced by the contract: entering a question, tier and outcome
accepts the oldest waiting request with a different outcome for that
exact question and tier, which moves it to Matched. Only when no
such request from another player is waiting does entry open a new
request in Open Requests, so nobody can open a duplicate request
just to capture the referral slot. A player may hold open requests
on several outcomes at once; those requests only ever match other
players. A different question or a different tier never matches; it
opens its own request. A player is never matched against their own
request. When the event ends and the result is recorded on-chain,
the duel moves to Completed. No money moves at resolution: the
winner sees Claim Prize and the runner-up sees Claim Cashback, and
whichever player claims first distributes the whole pot in that
single transaction:

- 90% of the total pot to the recorded winner (1.8x their stake)
- 5% referral reward in cash to the duel creator's referrer wallet
  (the user who referred the player who created the duel request)
  for every settled duel with a recorded winner; if the creator has
  no referrer, this 5% goes to the protocol treasury instead
- 3% rebate cashback to the runner-up wallet to preserve liquidity
  and enable immediate re-entry
- 2% protocol treasury fee for platform maintenance, infrastructure,
  (7% total when the creator has no referrer, as above)

A second claim is impossible: once claimed, the duel is closed and
every share has been sent.

## Core rules

1. Entry closes at the entry deadline recorded on-chain for each
   question, scheduled 2 minutes before the candle opens or the
   match kicks off. The on-chain deadline is what counts: an entry
   transaction must be included in a block before that deadline,
   so clicking before the deadline is not enough if the network is
   congested. Site countdowns follow chain time, but the contract
   block timestamp decides every entry. For crypto questions entry closes 2 minutes before
   the candle opens; for sports entry closes 2 minutes before
   kickoff. Entry never stays open until the candle opens or until
   kickoff. The moment entry closes, the question moves out of the
   live section as a read-only record for entry and no entry or
   accept transaction is accepted for it; matched duels continue to
   settlement and unmatched requests expire for a full refund.

2. Once an opponent joins and the duel is matched, the contest
   remains active until the resolution is finalized, and immediately
   upon outcome confirmation, it transitions to the completed state
   for prize settlement.

3. Once an opponent enters and the competition officially begins,
   unilateral cancellation or withdrawal is strictly prohibited, and
   stakes remain in the smart contract until the
   result is recorded.

4. Upon expiration of the designated entry deadline, any request that
   has not been matched with an opponent moves to Expired, and the
   creator reclaims 100% of the deposited stake with the Refund
   action, with zero platform fees.

5. Prior to an opponent joining the contest, the creator may
   voluntarily cancel their request and reclaim their full deposit
   without fee deduction or penalty, except while the arena
   refunds and cancel lane is emergency frozen (see "Emergency
   pause and exit freeze" below). A freeze delays the cancel; it
   does not change the deposit amount or the refund recipient.

6. In the event of a tie outcome (for crypto, a doji candle where
   the close price exactly equals the open price) or if none of the
   designated criteria are met, the contest concludes with no
   winner, and the first claim by either participant refunds the
   original deposits of both participants in full without fee
   deductions.

7. Sports contests follow the same rules as crypto duels, including
   the same stake tiers, automatic first in, first out matching,
   payout split, cashback, referral and treasury shares, cancel
   before matching, expiry refund and claim flow, with three
   outcomes: Win, Draw and Lose, relative to the first named side of
   the published match. Entry closes 2 minutes before kickoff and
   stays open until then. Football questions are detected and
   published automatically on-chain 24 hours before kickoff, with
   both team names and the exact kickoff date and time in UTC
   recorded on-chain: Premier League, La Liga, Bundesliga, Serie A
   and Ligue 1 matches are published only when a famous team plays,
   and every Champions League match is published. Each duel records
   its stake tier and the match label with both team names, and the
   exact score after 90 minutes of regulation time is recorded
   on-chain with the result. Extra time and penalty shootouts never
   count: a knockout match level after 90 minutes is a Draw, whoever
   later wins in extra time or on penalties. A waiting Win request
   can be accepted as Draw or as Lose, and likewise for every
   waiting outcome. The recorded winner is the participant who
   selected the correct 90-minute outcome. If neither participant
   selected the correct outcome, the contest concludes with no
   winner, both participants see a refund option, and the first
   claim refunds 100% of both deposits without fee deduction. If a
   match is postponed, cancelled or abandoned at any point,
   including after kickoff, the contest is void: there is no
   winner, entry closes, unmatched requests are refunded in full and
   matched duels are refunded 100% to both participants with zero
   fee deduction, whatever the score was when play stopped. How the
   result reaches the contract differs between rehearsal and
   mainnet: see the trust model above.

8. Crypto results are settled by the contract itself from the feed
   fixed at deployment for the question symbol. In rehearsal that
   feed holds bot-relayed values (see the trust model); on mainnet
   it must be the official oracle feed for that network. The open
   price is the first feed update at or after the candle open and
   the close price is the first feed update at or after the candle
   close, each no more than 10 minutes late. Close above open means
   GREEN wins, close below open means RED wins, and exactly equal (a
   doji candle) means no winner, and both participants receive a
   full refund of their deposits with no fee deductions. Anyone may
   trigger settlement; there is no parameter to choose the winner,
   so the protocol cannot change a crypto result once the feed
   values are recorded. Feed prices aggregate many sources and may
   differ slightly from any single exchange candle.

9. In the event of delay, outage, or unavailability of reference
   data at the scheduled time, settlement stays open for a 30-day
   grace period so a delayed settlement can never turn a decided
   duel into a refund. If the first feed update at or after the
   candle open or close is provably more than 10 minutes late,
   settlement from that boundary is impossible and either player
   can trigger an emergency cancellation at once with that proof,
   without waiting out the grace period. If no result is recorded
   by the end of the grace period, the contest undergoes an
   emergency cancellation and all funds are refunded to both
   participants. All refunds under this rule are full and fee
   free.

## Crypto question schedule

The same schedule repeats every day and is published automatically
on-chain for each symbol (BTC, ETH, SOL, HYPE and BNB):

- 1-day candle: one question per day per symbol, opening at
  00:00 UTC and closing at 00:00 UTC the next day.
- 6-hour candle: one question per day per symbol, opening at
  12:00 UTC and closing at 18:00 UTC.
- 1-hour candles: four questions per day per symbol, opening at
  14:00, 16:00, 18:00 and 20:00 UTC and closing one hour later.

Entry for every crypto question closes at the on-chain entry
deadline, scheduled 2 minutes before the candle opens. No entry is
accepted in a block at or after that deadline, whatever the device
clock or the site countdown shows. If the close price
exactly equals the open price (a doji candle), the duel has no
winner and both participants receive a full refund with no fees.

## Football question schedule

Football questions are published automatically on-chain 24 hours
before kickoff, with entry closing 2 minutes before kickoff.
Competitions are the Premier League, La Liga, Bundesliga, Serie A
and Ligue 1, where only matches involving a famous team are
published, plus every Champions League match. Outcomes are Win,
Draw and Lose for the first named side, on the score after
90 minutes of regulation time only. Extra time and penalty
shootouts never count. A postponed, cancelled or abandoned match is
void and every stake is refunded in full with no fees.

## Networks and settlement token

Duels launch first on Robinhood Chain, settled in USDG, and later
on Base, settled in USDC. Both are dollar stablecoins with
6 decimals, and tiers are denominated in dollars on either network.
The rules in this document are identical on both networks; each
network has its own contract, questions and request queues, so a
request on one network never matches a request on the other.
Testnet rehearsal uses test tokens only, which have no value.

## Questions and referral economy

Questions on pvphub are published on-chain by the protocol. Players
enter duels under a published question, choosing their outcome and
stake; the contract then matches them with the oldest waiting
request with a different outcome for that question and tier, or
opens a new request when nobody is waiting. Crypto questions carry
a market symbol (BTC, ETH, SOL, HYPE or BNB) and candle times;
sports questions carry a match label, the fixture references for the
result data sources, kickoff and settlement time, all recorded
on-chain.

Every question has a unique sequential identifier recorded on-chain
(1, 2, 3, ... in publishing order), and every duel opened under a
question has its own sequential number within that question
(1, 2, 3, ... in opening order), assigned by the contract when the
request is opened and never reused, even after a cancel or expiry.
The pair is written as question_duel, for example 1_1 for the first
duel under question 1 and 2_1 for the first duel under question 2;
each side is shown with its outcome, such as 1_1 GREEN against
1_1 RED, or 2_1 Win against 2_1 Draw. The pot locked under a duel
identifier can only ever pay the two player addresses recorded for
that duel, plus the recorded creator referrer and the treasury
under the payout rules: claim, refund and cancel take no recipient
parameter, so no caller can redirect a duel's funds to another
wallet.

- **Referral reward (5%):** Each duel records a single referrer
  wallet on-chain: the duel creator's referrer, recorded when the
  duel request is opened. Because entry auto-matches a waiting
  different-outcome request instead of opening a new one, the
  challenger's referrer is never recorded and accepting a request
  cannot set or change the referrer. The creator can never be their
  own referrer, and neither player can be the recorded referrer.
  The recorded referrer cannot be changed afterwards and earns an
  on-chain 5% cash reward from the total pot of every duel that is
  matched and settled with a recorded winner, paid with the duel
  claim. If the creator has no referrer, this 5% goes to the
  protocol treasury instead (7% total protocol fee).
- **Question gas policy:** The protocol pays the standard network
  gas fees when publishing questions on-chain.
- **Claim-triggered settlement:** Resolution records the result
  only. Referral rewards are transferred to the referrer's wallet
  in the same claim transaction that pays the winner and the
  runner-up, Referral income depends on referred duels actually settling
  with a recorded winner and being claimed; it is not guaranteed.

## Grand Jackpot

Grand Jackpot rounds run automatically every day on the daily
candle close price (UTC) only, for BTC, ETH, Gold, S&P 500, Tesla,
Anthropic and SpaceX; the open price plays no part. These market
symbols are jackpot only and never appear as duels. Tickets are
bought with the network settlement token (USDG on Robinhood Chain,
USDC on Base; test tokens only during rehearsal). Each symbol and
each ticket tier ($1, $5, $10, $100, $1,000) is a separate on-chain
pool for every daily candle.

Tickets are generic per tier and live in the wallet on-chain ticket
box, separate from any symbol or day. A player can buy any number
of tickets of one tier in a single transaction, for example 100
tickets at $1 for $100. Unused tickets wait in the box with no
expiry and can be refunded in full, except while the jackpot
unused-ticket refund lane is emergency frozen (see "Emergency
pause and exit freeze" below). Submitting a
prediction spends one ticket from the box: the player predicts the
close price in whole dollars only, with no cents (for example 47652
for BTC or 1561 for ETH), before entry closes at 18:00 UTC on the
candle day, six hours before the close. A prediction counts only
if its transaction is included on-chain before 18:00 UTC; a
prediction submitted at 17:59 UTC during network congestion can
still miss the round, and its ticket then stays in the box for a
later round or a full refund. Each wallet may submit at most two
predictions per symbol per tier per day, however many tickets it
holds, so at most ten predictions per symbol per day across the
five tiers. This is a per-wallet limit enforced by the contract,
not a per-person limit: one person can control more than one
wallet, and unused tickets in the box are not predictions and do
not count toward the limit.

A ticket wins only when its prediction exactly equals the close
price rounded to the nearest whole dollar; a near miss does not
win. However many tickets win, they split 90% of the pool equally
between them and the treasury receives 10%. The pool and prize for
every tier are calculated live on-chain from submitted predictions
only: a ticket waiting unused in the box does not count toward any
pool or prize until a prediction is submitted with it. For example,
100 bought $1 tickets with only 70
submitted predictions make a $70 pool and a $63 prize, not $90.
Once a prediction is submitted, its money enters the pool and can
never be refunded or edited. If no ticket wins, the whole pool
rolls over into the next day pool for the same symbol and tier, and
keeps rolling day to day until there is a winner. Only unused
tickets still in the box can be refunded.

Every ticket purchase and refund records the tier and quantity in
the wallet ticket box on-chain. Every submitted prediction records
its prediction number (1 or 2) within the wallet pool for that day,
its tier and its prediction price on-chain; after submission it can
never be edited or cancelled. The daily close price source
per symbol, and who records it, is stated in the trust model above:
in rehearsal every jackpot close, BTC, ETH, Gold, S&P 500, Tesla,
Anthropic and SpaceX, comes from Hyperliquid perpetual mark prices
recorded on-chain by the bot at the UTC day boundary, the same
primary source as crypto duel candle prices. Settlement is
permissionless and reads that recorded close price; if no valid
close update arrives within the settlement grace period, the whole
pool rolls over into the next day pool with no refund. The same
rollover happens at once, without waiting out the grace period,
when the first close update is provably more than 10 minutes late,
and a pool with no submitted predictions rolls over at close
without an oracle update, because no winner is possible at any
close price. When the
jackpot contract is replaced, the previous contract keeps settling
until every pool up to its last live day is settled or rolled over
and no later pool
holds tickets, predictions or rollover, so open pools are never
orphaned by a migration.

## Leaderboard, My Duels and notifications

The leaderboard is derived from settled duels recorded on-chain.
Crypto and Sports are ranked separately, and each ranking can be
filtered by stake tier. A settled duel with a winner counts as one
win for the winner and one loss for the runner-up; a no-winner
refund counts for neither side. Players are ranked by wins, then
by total prize won. No ranking is stored or edited off-chain.

My Duels shows the connected wallet's own duels and history,
separately for Crypto and Sports, in Open, Matched, Completed and
Expired groups with a count for each group in the selected
category only. Claim Prize, Claim Cashback, Claim Refund, Cancel
and Refund actions are the same on-chain actions as in the duel
lobby and are shown only when the contract state allows them.

When a duel for the connected wallet moves from Open to Matched,
or from Matched to Completed, the site shows a match or result
notification. The site is static, so notifications work while the
site is open in the browser, using the browser notification
permission only after the player taps Enable notifications in
My Duels, and an in-page message otherwise. Permission is never
requested automatically. The
site cannot push a notification to a closed page or a phone
without a separate notification service, and no notification
changes any duel state: the contract record is always the source
of truth.


## Launch limits and admin powers

The limits in this section are the plan for a real-money
deployment; they are not a description of the current testnet
rehearsal contracts. In rehearsal the contract owner and the
treasury are the same founder wallet, and one protocol bot wallet
publishes questions and records rehearsal prices and football
results, as stated in the trust model above.

A real-money deployment starts as a soft launch with only the $1
and $5 tiers open. There is no total escrow cap and no participant
cap: any number of players may create and accept requests. The
tier cap is raised only in steps after live operation without
incidents, and a material increase requires an external audit
first. The current tier cap is readable on-chain from each
contract.

Both contracts start paused at deployment and open only after the
deployment is verified on-chain. For real money the contract owner
must be a multisig. For real money, owner, treasury, guardian,
question publisher and result delivery must be separate addresses;
that separation does not exist in the current rehearsal, where the
roles above are combined as stated.

### Emergency pause and exit freeze

The contracts in this repository have two emergency levels. They
apply to a deployment only when its verified source includes them;
check the deployment record and the on-chain pause and freeze state
for the contract in use. Earlier wording that a pause could never
lock funds no longer describes these controls: level 1 alone does
not block exits, but level 2 can temporarily freeze an exit lane.

- **Level 1, intake pause.** The guardian or the owner can pause
  intake: new questions and duel entry in the arena, and ticket
  purchases and prediction submission in Grand Jackpot. Only the
  owner can unpause. The intake pause has no automatic expiry, so
  intake stays closed until the owner unpauses. By itself, level 1
  does not block cancel, refund, settlement, claim or withdraw.
- **Level 2, scoped lane freeze.** The guardian or the owner can
  freeze one money-moving lane at a time in a contract. Freezing
  one lane does not freeze the other lanes unless each is frozen
  separately. The arena lanes are refunds and cancel; claims and
  withdrawals; and settlement and oracle result recording. The
  Grand Jackpot lanes are unused-ticket refunds; settlement and
  rollover; and claims and withdrawals. While a lane is frozen,
  transactions in that lane revert for every wallet, including a
  permissionless settlement, refund, rollover or claim trigger.
  This is a temporary exit freeze for the affected lane: money in
  that lane cannot move until the lane reopens.
- **Guardian limit.** A guardian freeze lasts at most 2 hours.
  The guardian cannot extend a freeze, unfreeze a lane, unpause
  intake, move funds or change settings. After a guardian hold on
  a lane ends, a 24-hour guardian cooldown applies to that lane
  before the guardian can freeze it again. The cooldown is per
  lane. A compromised guardian key can therefore halt intake until
  the owner unpauses, and can delay each exit lane for up to
  2 hours at a time, subject to the cooldown.
- **Owner limit.** The owner can freeze a lane, unfreeze it early,
  and extend an active freeze, including a freeze started by the
  guardian, in steps of at most 24 hours each. No lane freeze can
  run past 10 days from the first freeze of that incident on that
  lane. At expiry the lane reopens automatically; no unfreeze
  transaction is needed. The 10-day cap is per incident and per
  lane, not a lifetime cap: after a lane reopens, the owner can
  start a new freeze incident on that lane. Players therefore
  trust the owner, which must be a multisig for real money, not to
  abuse or repeat freezes to delay exits, and trust that the owner
  and guardian keys are not compromised.
- **What a freeze cannot do.** A freeze is lane-wide and cannot
  target a single user or wallet. It cannot change a recorded
  recipient or amount, set or change a result, or redirect a live
  pot or pool. No admin address can sweep or withdraw the stake
  token or player money: withdraw pays only the caller own
  credited balance, and every payout goes to the addresses
  recorded on-chain for that duel or pool. Read-only access stays
  open during a pause or freeze, so balances, duel and pool state,
  and freeze expiry can still be read on-chain.
- **Limits of a freeze.** A freeze buys investigation time only.
  The contracts are not upgradeable, so a freeze cannot repair a
  bug in deployed logic, move funds to a fixed contract, or force
  a payout through a permanently broken path. If a bug is
  permanent, recovery is not promised, and when the freeze expires
  the lane reopens even if the problem is unresolved. A freeze
  also does not extend entry, settlement, oracle or claim
  deadlines, so a long settlement freeze can push a duel or pool
  into its existing emergency refund or rollover rule instead of a
  normal settlement.

## Age, eligibility and responsible play

pvphub is for people aged 18 and over only, and only where use is
lawful. Restricted jurisdictions and licensing status will be
stated in the final Terms before any real-money launch; until then
the rehearsal must not be treated as an offer of real-money play
anywhere. Play only for entertainment and only with money you can
afford to lose. Full terms, risks and responsible play guidance are
in the Terms page.
