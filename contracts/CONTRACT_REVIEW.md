# PvPArena contract review

Historical record of the December 2026 contract hardening review. Some
follow-ups listed below have since been implemented; see the repository
README and the whitepaper for the current state.

Emergency exit-freeze update: statements below that cancel, refund,
settlement and withdrawal stay open while paused describe the level 1
intake pause alone and are superseded as a description of all
emergency controls. The contracts now also have level 2 scoped lane
freezes that can temporarily block exits. Arena lanes are refunds and
cancel, claims and withdrawals, and settlement and oracle. Grand
Jackpot lanes are unused-ticket refunds, settlement and rollover, and
claims and withdrawals. A guardian freeze lasts at most 2 hours, the
guardian cannot extend or unfreeze, and a 24-hour guardian cooldown
applies per lane after a guardian hold. The owner can freeze,
unfreeze and extend in steps of at most 24 hours, never past 10 days
from the first freeze of that incident on that lane, with automatic
reopening at expiry. The cap is per incident and lane, not a lifetime
cap. There is no per-user freeze, no recipient or amount change and
no admin sweep of the stake token, and read-only access stays open.
A freeze buys investigation time only; it cannot repair a permanent
bug in a non-upgradeable contract and recovery is not promised if a
bug is permanent. See WHITEPAPER.md and SECURITY.md for the current
disclosure.

> Date: December 28, 2026
> New contract: `contracts/PvPArena.sol` (+ ABI in `contracts/PvPArena.json`)
> The contract is intended for a fresh deployment on Robinhood Chain
> Testnet, followed by Robinhood Chain mainnet after a successful
> rehearsal, and later Base Sepolia and Base. Stakes are USDG on
> Robinhood Chain and USDC on Base; the contract token is named
> stakeToken and fixed at deployment.
> Payout rules unchanged: winner 90%, runner-up cashback 3%, referrer 5%,
> treasury the remainder (2% with a referral / 7% without).
> This review is not a substitute for a professional audit. The contract
> compiles cleanly with solc 0.8.30 (optimizer runs 1) and passed a local
> end-to-end rehearsal of a crypto duel (entry, auto-match, oracle
> settlement and claim split), but it has not been audited or deployed;
> the next gate is a full rehearsal on Robinhood Chain Testnet.

## Findings and fixes (in order of severity)

### Critical / high
1. **Any token was accepted, and native ETH was possible too.** The old
   contract took the `token` parameter from the user; a fake or misbehaving
   token could break the accounting.
   → Fix: the token is fixed and immutable in the constructor (the official stablecoin of the target chain); ETH is not accepted at all; on deposit it checks that exactly the
   right amount arrived (anti fee-on-transfer).
2. **Settlement locked up on a single failed transfer.** Payouts were push
   payments; if the winner's wallet rejected the transfer (e.g. a stablecoin
   blacklist) the whole settlement reverted and both players' funds got stuck.
   → Fix: payouts became pull payments; amounts are credited to an internal
   balance (`claimable`) and each person withdraws with `withdraw()`.
   Settlement and refunds no longer depend on any recipient.
3. **No stake cap and no emergency stop.** A bug or attack could put an
   unlimited amount at risk.
   → Fix: `maxEntryStake` in the constructor, adjustable by the owner up to a
   hard cap of 1,000 stablecoin units; `pause()` closes creating/joining new duels while
   cancel, refund, settlement, and withdrawal stay open under the
   intake pause alone. Superseded in part by the level 2 lane
   freezes in the update note above, which can temporarily freeze
   those exit lanes.
4. **The resolver could decide the result after the deadline.** In the old
   contract `resolveDuel` had no time limit and raced with `emergencyRefund`.
   → Fix: settlement is only possible in the window [settlement time, +6
   hours]; after that only a full, fee-free refund to both players is possible.

### Medium
5. **Treasury/resolver could be set to the zero address** and the treasury
   share would get stuck inside the contract.
   → Fix: zero-address checks in the constructor and every setter; an event
   for every change.
6. **No ownership transfer existed**, and with a leaked key a wrong owner
   meant redeploying.
   → Fix: two-step ownership transfer (`transferOwnership` + `acceptOwnership`).
7. **An unmatched duel's funds stayed locked if the creator lost their key.**
   → Fix: `refundExpiredOpenDuel`: after the entry deadline, anyone can
   refund the creator.
8. **Deadlines had no cap** and funds could be locked for months; the market
   symbol was unbounded too.
   → Fix: entry deadline at most 30 days, settlement at most 30 days after the
   entry deadline, symbol 1 to 64 characters.
9. **Payout rounding:** in the referral case, a few smallest units (dust)
   stayed inside the contract.
   → Fix: the treasury takes the remainder; the whole pot is always accounted
   for exactly. (Small behavior change: the treasury share in the referral
   case may be a few smallest units more than exactly 2%.)

### Low / improvements
10. **Events were not enough to build the lobby from chain.**
    → Fix: `DuelCreated` now carries the deadlines, target price, and
    direction; `DuelJoined` the final referrer; `DuelRefunded` the amount and
    parties; `PayoutCredited`/`Withdrawn` events and every admin change.
11. **Mistakenly sent tokens were not recoverable.**
    → Fix: `rescueToken` only for non-stake tokens; user funds are untouchable.
12. **The old ABI did not match the source** (e.g. the
    old `TREASURY_BPS`, missing `createDuelWithReferral`/`joinDuelWithReferral`).
    → Fix: a new ABI built from the new contract and reconciled with the source.

## Checked and found sound
- Crypto settlement is trustless: `settleCryptoDuel(duelId, openRoundId,
  closeRoundId)` is permissionless and has no winner parameter. The
  contract reads the immutable oracle feed fixed in the constructor for
  the duel symbol (exactly five symbols, BTC, ETH, SOL, HYPE and BNB,
  each with an immutable feed fixed in the constructor; no setter and
  no way to register another symbol, so the owner cannot swap feeds or
  point a question at a fake feed), proves each round is the
  first update at or after candle open/close via the previous round in
  the same phase, rejects updates more than 1 hour late, and derives
  GREEN/RED/tie itself. The first round of a phase is rejected as
  unprovable and falls back to emergency refund. The owner cannot
  change a crypto result; a leaked trigger key only wastes gas.
- Sports duels (`kind` 1) use outcomes 0 Win, 1 Draw, 2 Lose. The
  final score arrives only through `onReport`, callable solely by the
  oracle forwarder fixed in the constructor and only with the exact
  workflow id, name and owner fixed there (no setters, zero values
  rejected at deployment). The report binds to the question through
  the hash of its two immutable fixture references, is write once per
  question, and is accepted only inside the settlement window. The
  contract derives the outcome from the score; anyone may then call
  `settleSportsDuel` (no outcome parameter) inside the same window.
  There is no manual sports result function, so the owner cannot
  record or change a sports result. When neither player picked the
  recorded outcome the winner is "nobody", so the existing claim path
  refunds both in full. Crypto and sports entry and settlement points
  reject the other question kind. Workflow specification and launch
  gates: `oracle/sports-workflow.md`.
- Sequential identifiers: questions are numbered 1, 2, 3, ... in
  publishing order (`nextQuestionId`), and each duel stores a
  `questionDuelNumber` assigned from the question's `duelCount` when
  the request opens. The counter only increases, so numbers are
  never reused after cancel, expiry or claim, and the pair
  (questionId, questionDuelNumber) uniquely identifies a duel as
  question_duel (1_1, 1_2, 2_1). Every duel event carries both ids.
  Claim, refund and cancel take no recipient parameter: a duel's pot
  pays only its recorded creator and challenger, the recorded
  creator referrer and the treasury.
- Self-duels and double joins are impossible (state + creator checks).
- Reentrancy protection and state changes before transfers were correct in the
  old contract; preserved in the new one.
- Pre-opponent cancellation and the 6-hour emergency refund were correct in
  the old contract; preserved.

## Out of scope at the time of the review
- **Jackpot:** no jackpot logic was built. It stays disabled until it has
  real on-chain backing.
- **Question registry:** added to the contract after this review.
  Questions are published on-chain by the protocol.
- **Bot trigger logic:** the bot settlement resolver only finds feed round ids and triggers permissionless settlement.
- **Professional audit:** not possible on the current budget; a small cap +
  testnet rehearsal is a temporary substitute, not an equivalent.

## Frontend follow-ups identified at the time
1. The new ABI (`contracts/PvPArena.json`) must replace the current ABIs; the
   frontend currently has several inconsistent ABIs (`createDuelToken`/
   `acceptDuelToken`/`settleDuelWithProof` in one place and `createDuel`/
   `joinDuel` in another) and none of them is exactly the current contract.
   Changed signatures: constructor `(stakeToken, treasury, maxEntryStake, btcFeed, ethFeed, solFeed, hypeFeed, bnbFeed, sportsForwarder, sportsWorkflowId, sportsWorkflowOwner, sportsWorkflowName)`; all five feeds must be non-zero. Mainnet launch gate: the official oracle directory currently lists no SOL/USD, HYPE/USD or BNB/USD feed on Robinhood Chain mainnet (BTC/USD and ETH/USD only), while Base mainnet lists all five. Do not deploy for real funds on a network missing an official feed for a symbol, and never substitute a mock feed there. See the bot README in the private operations repository for the verified addresses and heartbeat notes; re-verify on deployment day.
   `createDuel`/`createDuelWithReferral` no longer take a `token` parameter
   and are not payable.
2. **Approve only the exact amount of that duel** (currently `MaxUint256` in
   two places).
3. A **withdraw** button (`withdraw`) + `claimable` balance display for
   winner/runner-up/referrer/treasury.
4. Display of pause state and stake cap (`paused`, `maxEntryStake`) with a
   clear error when duels are closed, plus each emergency lane freeze
   state and expiry read from chain, with a clear error naming the
   frozen lane when an exit is temporarily frozen.
5. **Turn the jackpot off** in the soft launch (no fake amounts displayed).
6. The lobby must be read from contract events, not localStorage/ntfy.
7. Network switch to the configured networks (Robinhood Chain first,
   Base second), with legacy network code
   removed from the frontend.
8. The trigger bot ABI must match the contract; it must never choose a winner.

## Robinhood Chain Testnet checklist (before any real money)
- [ ] Clean compile and deployment with Robinhood Chain Testnet USDG and a small cap (e.g. 10 USDG)
- [ ] FIFO auto-match: 10 GREEN requests at one question and tier, then 2 RED entries match the first 2 GREEN requests and open no new requests; a different tier or question opens a new request; exact approve; self-match impossible
- [ ] Sports: waiting Win offers Accept as Draw and Accept as Lose; oldest different-outcome request matches first; same outcome does not match; Win vs Lose with a Draw result refunds both players in full on the first claim; Win vs Draw with a Draw result pays the Draw player 90% and the other 3%
- [ ] Amount above the cap rejected and duel creation in paused state rejected; cancel/withdraw stay open under the intake pause alone, and each level 2 lane freeze blocks only its lane: guardian freeze capped at 2 hours with no guardian extend or unfreeze and a 24-hour cooldown for that lane, owner unfreeze and extension in steps of at most 24 hours, 10-day cap from the first freeze of the incident, automatic reopening at expiry, read-only calls still work, and no recipient, amount or stake-token sweep path opens during a freeze
- [ ] Cancel before opponent; expired unmatched duel refunded by a third party
- [ ] Settlement: winner 90%, runner-up 3%, referrer 5%, treasury 2% (and 7% without referral); all four withdraw
- [ ] Tie = full refund; no result after 6 hours = emergency refund; settlement after grace rejected; wrong or stale oracle round rejected; owner cannot set a crypto winner or a sports result (no such functions)
- [ ] Sports oracle: report from any caller other than the forwarder rejected; wrong workflow id, name or owner rejected; wrong fixture reference hash rejected; second report for a question rejected; report before settlement time and after the 6-hour grace rejected
- [ ] Two-step ownership transfer; treasury changes; zero address and zero workflow identity rejected at deployment
- [ ] Lobby built from events only in a second browser

## What is needed before the Robinhood Chain Testnet deployment
1. Contract compilation is done (solc 0.8.30, no errors or warnings) and a
   local end-to-end rehearsal passed; deployment is still pending.
2. Fresh wallets (owner/treasury, plus a gas-only trigger wallet) and test ETH from the official testnet faucet and testnet USDG
   (token address in the Paxos documentation).
3. A decision on the starting cap (suggested: 10 USDG).

## Automated test suite

`contracts/test/arena.test.js` is the regression suite for the arena.
It compiles the contracts with solc 0.8.30 (optimizer runs 1, cancun),
runs them on a local in-process EVM (ganache) with the mock token and
mock feeds, and needs no network or keys:

```sh
cd contracts
npm install
npm test
```

Coverage:

- Sequential question and duel identifiers (1_1, 1_2, 2_1), assigned
  on-chain in opening order and never reused after a cancel.
- FIFO auto-match inside one question and tier, tier isolation,
  self-match rejection, creator-referrer-only rule.
- Oracle settlement and claim splits: winner 90%, runner-up 3%,
  creator referrer 5% and treasury 2%, or treasury 7% with no
  creator referrer. Loser claiming first distributes every share.
- Tie full refund, cancel refund, expiry refund by a third party,
  emergency refund after the 6-hour grace, settlement after the
  grace rejected, late entry at or after candle open rejected.
- Double claim and double refund rejected, non-player claim
  rejected, non-creator cancel rejected.
- Owner limits: only the owner publishes questions, the stake cap
  binds new requests, the level 1 intake pause blocks entry but not
  cancel, and the stake token can never be rescued by the owner.
  Level 2 lane freeze limits are listed in the update note above and
  must be covered before a deployment that includes them is relied
  on.
- Adversarial payout-binding tests: with duels 1_1, 1_2 and 2_1 live,
  the 1_2 and 2_1 players, a wallet with no duel id, and the owner,
  treasury and bot wallets all attempt to claim 1_1 directly on the
  contract and revert with no balance change; wrong duel ids (0,
  999, another duel) revert; the ABI of claim, cancel and refunds
  takes only the duel id, so no recipient can be supplied. After the
  legitimate claim, exactly the recorded winner, cashback, referrer
  and treasury balances change and every other wallet is unchanged.
  Cancel, expiry and emergency refunds likewise pay only the
  recorded creator or the two recorded players.
- A deterministic randomized invariant run (16 duels, random tier,
  side, referrer and price move including ties) asserting after
  every step that the contract balance equals the sum of live pots
  and that total payouts equal total stakes (pot conservation).

CI should run this suite, the bot tests and repository scans on
every pull request and on pushes to `main`. The workflow definition
is prepared but must be added by the repository owner: the GitHub
App used for automated changes has no workflows permission, so it
cannot create files under `.github/workflows/`. Until the workflow
lands, run `npm run compile && npm test` in `contracts/` before
merging contract changes.

## Static analysis notes

Manual checklist review of `PvPArena.sol` (no external analyzer is
vendored in this repository; run one before the external audit):

- No `delegatecall`, `selfdestruct`, `tx.origin` or `unchecked`
  arithmetic. The single `assembly` block only unpacks oracle report
  metadata fields.
- External calls are limited to the immutable stake token, the
  immutable oracle feeds, and `rescueToken` for non-stake tokens.
  Stake pulls verify the exact amount arrived, so fee-on-transfer
  or rebasing token behaviour is rejected.
- State changes precede transfers in claim, refund and cancel, and
  every fund-moving entry point is behind the reentrancy guard.
  A recipient that rejects a transfer is credited in `claimable`
  instead of blocking distribution to everyone else.
- `block.timestamp` is used for entry deadlines, candle timing and
  the settlement grace window. Validator timestamp drift of a few
  seconds cannot change a payout recipient or amount; entry closes
  at candle open and settlement rounds must still prove they are
  the first feed update at or after the target moment.
- Known accepted risks, tracked as launch gates in `SECURITY.md`:
  no professional external audit yet, oracle feed heartbeat can
  delay settlement into the emergency refund path, emergency lane
  freezes can temporarily delay exits and depend on owner and
  guardian key security, a freeze cannot repair a permanent bug in
  a non-upgradeable contract, and account level controls (GitHub
  and registrar 2FA, branch protection, domain lock) live outside
  the repository.
