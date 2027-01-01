# pvphub.fun

Status: testnet rehearsal. No real money is used, and real-money
mainnet play has not launched. The planned order is Robinhood Chain
first and Base second. See the launch gates in
[WHITEPAPER.md](WHITEPAPER.md).

On-chain 1v1 prediction duels settled in a dollar stablecoin:
USDG on Robinhood Chain (first launch) and USDC on Base (second). Two players stake
equal amounts on different outcomes of a published question: GREEN vs RED
on a crypto candle, or Win / Draw / Lose on a sports match. Entry
auto-matches first in, first out: entering a question, tier and outcome
accepts the oldest waiting request with a different outcome for that exact
question and tier, and only opens a new request when nobody is waiting
there, so a waiting Win request can be accepted as Draw or as Lose. A
different question or tier never matches. Entry closes 2 minutes before a crypto candle opens and 2 minutes
before kickoff for sports: the question then becomes read-only for entry, matched duels continue to settlement, and
unmatched requests expire for a full refund. Resolution records the result only; the first
player claim then distributes the pot.

Questions are numbered sequentially on-chain (1, 2, 3, ...), and each
duel opened under a question gets the next sequential number within
that question, never reused after a cancel or expiry. A duel is
identified as question_duel with its sides, for example 1_1 GREEN vs
1_1 RED or 2_1 Win vs 2_1 Draw. Its pot can only pay the two recorded
player addresses, the recorded creator referrer and the treasury;
no payout function takes a recipient parameter.

## Crypto question schedule

All times are UTC and are displayed with the UTC label. The schedule
repeats every day and questions are published automatically on-chain
for each symbol (BTC, ETH, SOL, HYPE, BNB):

- 1-hour candles: four per day per symbol, opening at 14:00, 16:00,
  18:00 and 20:00 UTC.
- 6-hour candle: one per day per symbol, 12:00 to 18:00 UTC.
- 1-day candle: one per day per symbol, 00:00 to 00:00 UTC.

Entry closes 2 minutes before the candle opens. A doji candle, where
the close price exactly equals the open price, has no winner and both
players receive a full refund with no fees.


## Football question schedule

Football questions are published automatically on-chain 24 hours before
kickoff, with entry closing 2 minutes before kickoff. Competitions are
the Premier League, La Liga, Bundesliga, Serie A and Ligue 1, where
only matches involving a famous team are published, plus every
Champions League match. Each duel records its stake tier, the match
label with both team names and, after the match, the exact score
after 90 minutes of regulation time and the derived Win, Draw or
Lose outcome on-chain. Extra time and penalty shootouts never count.
A postponed, cancelled or abandoned match is void and every stake is
refunded in full with no fees.

## Payout rules

For a settled duel with a verified winner, the pot is distributed as
follows:

- Winner: 90% of the pot (1.8x their stake)
- Creator's referrer: 5% (routed to the treasury when the duel creator has no referrer;
  the accepting player's referrer is never recorded)
- Runner-up: 3% cashback
- Treasury: 2% (7% total when the duel creator has no referrer)

Ties, sports duels where neither player picked the correct
90-minute outcome, postponed, cancelled or abandoned matches,
unmatched duels at the entry deadline, and a missing result after
the settlement grace period, or a provably late first oracle
update at the candle boundary, result in a full refund with no fees. The complete
rules are in [WHITEPAPER.md](WHITEPAPER.md).

## Grand Jackpot

Grand Jackpot runs every day on the daily candle close price (UTC)
only, for BTC, ETH, Gold, S&P 500, Tesla, Anthropic and SpaceX.
These symbols are jackpot only and never appear as duels. Each symbol
and each ticket tier ($1, $5, $10, $100, $1,000) is a separate
on-chain pool for every daily candle, in a contract separate from the
duel contract.

Tickets are generic per tier and live in the wallet on-chain ticket
box, with no expiry; unused tickets can be refunded in full, except
while the jackpot unused-ticket refund lane is emergency frozen
(see Security below). Submitting a prediction spends one ticket,
predicts the close price in whole dollars only, and closes at
18:00 UTC on the candle day. Each wallet may submit at most two
predictions per symbol per tier per day. A ticket wins only on an
exact match with the close price rounded to the nearest whole
dollar. Winners split 90% of the
pool equally and the treasury receives 10%. The pool is calculated
from submitted predictions only, never from tickets waiting unused in
the box. Once a prediction is submitted, its money enters the pool
and can never be refunded or edited. If no ticket wins, the whole
pool rolls over to the next day and keeps rolling day to day until
there is a winner. Only unused tickets in the box can be refunded.
Full rules are in [WHITEPAPER.md](WHITEPAPER.md).

## Leaderboard, My Duels and notifications

The leaderboard is derived from settled duels recorded on-chain, with
Crypto and Sports ranked separately and filterable by stake tier. My
Duels shows the connected wallet's own duels and history. Match and
result notifications work while the site is open in the browser. No
ranking or history is stored or edited off-chain; the contract record
is always the source of truth.

## Repository structure

This public repository contains the contracts, contract tests,
whitepaper and project documentation.

- `contracts/PvPArena.sol`: the duel escrow contract
- `contracts/PvPJackpot.sol`: the Grand Jackpot contract
- `contracts/PvPArena.json`: the published contract ABI
- `contracts/CONTRACT_REVIEW.md`: contract hardening review notes
- `contracts/MockUSDC.sol`: test token for testnet rehearsal
- `contracts/MockPriceFeed.sol`: rehearsal-only oracle feed for testnets
  with no official feed; never for mainnet or real funds
- `contracts/test/`: contract compile check and test suites
- `oracle/sports-workflow.md`: sports result oracle workflow specification
- `WHITEPAPER.md`: product rules and the testnet/mainnet trust model
- `SECURITY.md`: security policy and reporting
- `LICENSE`: proprietary, all rights reserved

## Development

Dependencies are pinned with lockfiles. The contract tests use
ethers 5.7.2; the production compile check
uses solc 0.8.30 with the cancun EVM version. Major upgrades of
ethers and solc are breaking changes and are not accepted by
Dependabot without a dedicated migration.

```bash
cd contracts && npm ci && npm run compile && npm test
```

CI runs the contract compile check and tests and repository scans
for secrets, personal data, forbidden names and characters on every
pull request and every push to `main`. Workflow actions are pinned
to full commit SHAs and the workflow token is read-only.

## Status

The project is in rehearsal on Robinhood Chain Testnet, with Base
configured for the later Base launch. A rehearsal deployment is live
on the testnet and no real money moves. Crypto duels cover five
symbols (BTC, ETH, SOL, HYPE, BNB), football covers the competitions
above, and Grand Jackpot covers its seven symbols.

In rehearsal, perpetual mark prices from the primary source named
in the whitepaper are the price source for crypto duels and Grand
Jackpot alike: the protocol bot
records the price at each candle boundary on-chain in a rehearsal
feed, and the contracts settle from those recorded values. The bot
operator and that relay path are therefore trusted in rehearsal.
Football results in rehearsal come from one sports data source,
double-checked by the bot before recording. None of this is
acceptable for real money as it stands.

Mainnet launch is gated on legal advice and licensing, official
oracle feeds fixed in the contract for every real-money symbol,
an official two-source oracle arrangement for football, confirmed
Grand Jackpot close-price sources per symbol, and contract review
appropriate to real-money use. On Robinhood Chain mainnet, BTC and
ETH have official feeds; SOL, HYPE and BNB stay rehearsal-only there
until official feeds exist or a separately approved oracle
architecture is adopted. On Base mainnet all five duel symbols have
official feeds. Never substitute a mock or owner-pushed feed on
mainnet. The full trust model and gates are in
[WHITEPAPER.md](WHITEPAPER.md).

## Security

No private keys or secrets belong in this repository. Bot and
sports data source keys are operational secrets and never belong in
this repository. Verify oracle feed addresses against the official oracle
directory on deployment day and pass them to the constructor; they can
never be changed afterwards. This code has not received a professional
audit. See [SECURITY.md](SECURITY.md) for reporting.

Emergency controls in the contracts in this repository have two
levels, and apply to a deployment only when its verified source
includes them. Level 1 is an intake pause: the guardian or owner can
stop new questions, duel entry, ticket purchases and prediction
submission, and only the owner can unpause. Level 1 alone does not
block exits. Level 2 is a scoped lane freeze that can temporarily
freeze exits in one lane at a time: arena refunds and cancel, claims
and withdrawals, or settlement and oracle; jackpot unused-ticket
refunds, settlement and rollover, or claims and withdrawals. A
guardian freeze lasts at most 2 hours, the guardian cannot extend
or lift it, and a 24-hour guardian cooldown applies to that lane
after a guardian hold ends. The owner can freeze, unfreeze and
extend in steps of at most 24 hours, never past 10 days from the
first freeze of that incident on that lane, and the lane reopens
automatically at expiry. The cap is per incident and lane, not a
lifetime cap, so players trust the owner multisig not to abuse or
repeat freezes. A freeze cannot target one user, change a recorded
recipient or amount, or sweep the stake token, and read-only access
stays open. A freeze buys investigation time only: the contracts
are not upgradeable, it cannot repair a permanent bug, and recovery
is not promised if a bug is permanent. Full rules are in
[WHITEPAPER.md](WHITEPAPER.md) and [SECURITY.md](SECURITY.md).

## License

Proprietary. All rights reserved. See [LICENSE](LICENSE). No license
is granted by publication of this repository.
