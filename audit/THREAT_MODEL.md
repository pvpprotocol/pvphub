# Threat model

This document states what must be protected, who is trusted, and
which invariants an auditor should try to break. Product rules are
in [../WHITEPAPER.md](../WHITEPAPER.md). Known weaknesses are
disclosed in [KNOWN_ISSUES.md](KNOWN_ISSUES.md).

## Assets

- Player stakes escrowed in the arena contract, per duel pot.
- Ticket value and prediction pools escrowed in the jackpot
  contract, per symbol, tier, and day.
- Credited but unwithdrawn balances (`claimable`) for winners,
  runners-up, referrers, and the treasury.
- Integrity of recorded results: candle open and close prices,
  football scores, and jackpot close prices.
- Availability of exit paths: cancel, expiry refund, emergency
  refund, claim, rollover choice, ticket refund, and withdraw.
- Role keys: owner, guardian, publisher, bot, and sports forwarder
  identities. Key compromise is an operational risk; the contracts
  should limit what any single key can do.

## Actors

- Honest players, including players with several wallets.
- Adversarial players: sybil wallets, front-running, queue gaming,
  griefing, and attempts to claim other duels or pools.
- The protocol operator and bot operator. Trusted for liveness and,
  on testnet only, for recorded prices and football results. Not
  trusted to move escrowed funds.
- Role holders: owner, guardian, treasury, publisher. Each may be
  compromised or act badly; damage should be bounded by design.
- External systems: stake token, oracle feeds, price sources,
  football data sources, RPC endpoints, the static site host, and
  the domain and repository accounts.

## Trust boundaries

- Contracts are the source of truth. The site and bot only read
  chain state and build or send transactions. No off-chain database
  decides a match, a result, or a payout.
- Payout functions take no recipient parameter. A duel pot pays only
  the recorded creator, challenger, creator referrer, and treasury.
  `withdraw()` pays only the caller's own credited balance.
- Crypto results are derived by the contract from immutable feeds
  fixed in the constructor. There is no manual winner function.
  On testnet the feeds are rehearsal feeds written by the bot, so
  the derivation is on-chain but the input is trusted. Mainnet
  requires official feeds; see [KNOWN_ISSUES.md](KNOWN_ISSUES.md).
- Sports results in the mainnet design arrive only through the
  oracle forwarder and workflow identity fixed in the constructor.
  On testnet the bot records results after a two-source agreement
  check. Football with real money stays off until the official
  arrangement is verified and rehearsed.
- Jackpot close prices are recorded on-chain by the bot from a
  primary price source with fallbacks and exact-boundary backfill.
  The recording path is trusted; the pool accounting must not be.
- The frontend is untrusted input to the wallet. It can ask a player
  to sign, but the contract must reject wrong amounts, wrong
  questions, late entry, and payout redirection even if the page is
  modified.

## Invariants to test

Arena:

1. Contract stake balance always covers live pots plus credited
   unwithdrawn balances. No path creates or destroys stake value.
2. A duel matches only inside one question and one tier, with a
   different outcome, never with the same wallet, oldest waiting
   request first.
3. Entry is impossible at or after the entry deadline. Entry closes
   2 minutes before candle open or kickoff.
4. Settlement is possible only inside its window. After the 6-hour
   grace with no result, only a full fee-free refund is possible.
5. Winner 90%, runner-up 3%, creator referrer 5%, treasury the
   remainder (2% with a referrer, 7% without). The accepting
   player's referrer is never recorded or paid.
6. Tie, void match, and sports duel where neither player picked the
   recorded outcome refund both players in full with no fees.
7. First claim distributes every share once. Double claim, double
   refund, non-player claim, and wrong-duel claim revert with no
   balance change.
8. Level 1 intake pause blocks new questions and entry and alone
   never blocks cancel, refund, settlement, claim, or withdraw.
   Level 2 lane freezes block only their own lane: guardian at
   most 2 hours with a 24 hour per-lane cooldown, owner extension
   in steps of at most 24 hours to 10 days from the incident
   start, automatic reopening at expiry, no per-user freeze, no
   recipient or amount change. The tier cap binds new entry;
   there is no total escrow cap.
9. Owner cannot rescue the stake token, move escrow, set a winner,
   or swap a feed, forwarder, or workflow identity after deployment.

Jackpot:

1. Ticket value is conserved across purchase, prediction, refund,
   claim, carry, and rollover. Unused generic tickets refund in
   full and never expire, except while the refund lane is
   emergency frozen.
2. Each symbol, tier, and day is a separate pool. Tiers never mix.
   Pool size counts submitted predictions only, never unused
   tickets in the box.
3. At most two predictions per wallet per symbol per tier per day,
   enforced in the contract. Sybil wallets can bypass the intent;
   see [KNOWN_ISSUES.md](KNOWN_ISSUES.md).
4. Only an exact whole-dollar match wins. Winners split 90% of the
   pool equally, treasury receives 10%, rounding is exact and
   accounted. Transferred tickets must be counted correctly in
   winner accounting.
5. No winner means refund in full or carry to the next day, with
   rollover by default and no stuck state after a refund.
6. Prediction submission closes at 18:00 UTC on the candle day and
   cannot be edited or cancelled after submission.

Bot and frontend:

1. The bot cannot choose a winner, change a recorded result, or pay
   an unrecorded address. Its worst contract-level powers should be
   publishing questions and, on testnet, writing rehearsal inputs.
2. A missed boundary price is backfilled only from the exact
   boundary candle, never from a later spot price. If no source
   answers, the flow alerts and waits or refunds by rule; it never
   invents a price or a football result.
3. Football result or void is recorded only when at least two
   independent sources agree. No agreement means no recording and a
   manual-check alert, not a refund by default.
4. The site shows chain state, asks for exact-amount approvals, and
   warns on the wrong network. Displayed state never changes before
   transaction confirmation.

## Attack surfaces

- Reentrancy and callback behavior through the stake token and any
  recipient contract, including credited-balance withdrawal.
- Token behavior: fee-on-transfer, rebasing, pausing, blacklists,
  and mistakenly sent non-stake tokens. Deposits must verify the
  exact amount arrived.
- Oracle round proof: stale rounds, late rounds, first round of a
  phase, round reuse across questions, and feed decimals.
- Timestamp dependence at entry deadline, candle boundaries,
  settlement window edges, and the 18:00 UTC jackpot cutoff.
- Queue and matching games: spam requests, self-match through a
  second wallet, outcome confusion in three-way sports duels, and
  front-running a waiting request.
- Referral abuse: self-referral through sybil wallets and referrer
  substitution after match.
- Jackpot accounting: ticket transfer before or after prediction,
  winner counting, rollover after refund, pool reuse across days,
  and prediction-cap bypass.
- Denial of service: unbounded loops over questions, duels, tickets,
  or winners; gas griefing in claim and refund-all paths.
- Role abuse and key compromise: owner, guardian, publisher, bot,
  and forwarder, singly and in combination.
- Frontend and infrastructure: fake contract addresses, phishing,
  repository or domain takeover, malicious RPC responses, and
  cross-site scripting through on-chain strings such as team names.
- Privacy and fairness: public predictions and requests are visible
  before deadlines. State what a late entrant can infer and whether
  the rules accept it.
