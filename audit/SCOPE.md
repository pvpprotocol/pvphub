# Audit scope

Freeze and record the exact commit SHA before the audit starts.
Line counts below are gross lines including comments and blank
lines at preparation time; measure nSLOC with your own tooling
and confirm the counting method in the engagement terms.

## Primary scope: contracts that hold funds

| File | Gross lines | Role |
| --- | ---: | --- |
| `contracts/PvPArena.sol` | about 1,500 | Crypto and sports duel escrow: question registry, FIFO auto-match, oracle settlement, claim, refund, cancel, pause, caps, roles |
| `contracts/PvPJackpot.sol` | about 680 | Grand Jackpot: generic per-tier tickets, predictions, pool settlement, claim, refund, rollover, pause, caps, roles |

Solidity total for the primary scope: about 2,180 gross lines in two
contracts. Compiler: solc 0.8.30, cancun target, optimizer runs 1, viaIR
(see `contracts/package.json` and `contracts/test/compile-check.js`).
No proxy and no upgrade path. No `delegatecall` or `selfdestruct` is
expected; confirm this in the report.

## Secondary scope: code that can affect user funds or results

| File | Why it is in scope |
| --- | --- |
| Bot main process (private operations repository) | Publishes questions, records rehearsal prices, settles jackpot pools, triggers settlement. A bug or a leaked key here can rig testnet results and, if the design were reused unchanged, mainnet results. |
| Bot football process (private operations repository) | Publishes football questions and records 90-minute results from multiple sources with a two-source agreement rule. |
| Bot settlement resolver (private operations repository) | Finds oracle round ids and triggers permissionless settlement. It must never be able to choose a winner. |
| Site front end (private operations repository) | Web app. Wallet interaction, transaction construction, approvals, network checks, and displayed state. A frontend bug must not be able to redirect a payout, but it can mislead a player into signing the wrong transaction. |
| `oracle/sports-workflow.md` | Specification for the sports result oracle workflow that mainnet sports depends on. Review the trust assumptions, not only the contract checks. |
| `contracts/deploy-mainnet-dry-run.js` and `contracts/mainnet-config.example.json` | Mainnet configuration validation. It must be unable to deploy or spend, and must reject unsafe role, cap, feed, and token settings. |

## Supporting code: review for rehearsal safety only

- `contracts/MockPriceFeed.sol`: rehearsal price feed. It is trusted
  on testnet by design and must never be used with real funds.
- `contracts/MockUSDC.sol`: test token for rehearsal.
- `contracts/test/` and the bot test suite in the private
  operations repository: test suites. Check that the
  tests actually assert the invariants in
  [THREAT_MODEL.md](THREAT_MODEL.md), and name important missing
  cases.

## Out of scope

- Third-party oracle feeds, stablecoin issuers, wallet software, RPC
  providers, and network infrastructure. Report trust assumptions
  about them, but do not audit their code.
- Legal, licensing, tax, and geo-blocking decisions. Draft legal
  pages (`privacy.html`, `terms.html`) await counsel review.
- Price source accuracy as a market question. In scope is whether
  the code records and uses the intended boundary price, and what
  happens when a source is late, wrong, or unavailable.
- Social engineering and phishing sites not controlled by this
  project.

## Roles to review

Confirm in code, not only in documentation, who can do what:

- Owner: pause and unpause intake, freeze and unfreeze an
  emergency lane, extend a freeze in steps of at most 24 hours
  to 10 days from the incident start, tier cap, treasury and
  role updates,
  two-step ownership transfer. Must not be able to move escrowed
  player funds or change a recorded result.
- Guardian: pause intake and freeze one lane for at most
  2 hours, with a 24 hour cooldown per lane after a guardian
  hold. Must not unpause, unfreeze, extend or change settings.
- Treasury: receives its recorded share. No spending power in the
  contracts.
- Question publisher: publishes questions only. Must not decide
  results or move funds.
- Sports oracle forwarder and workflow identity: fixed in the
  constructor for mainnet design. Only an exact-identity report may
  record a sports score, once per question, inside the window.
- Price feed: immutable per symbol in the arena constructor for the
  mainnet design. On testnet the rehearsal feed is bot-owned; see
  [KNOWN_ISSUES.md](KNOWN_ISSUES.md).
- Players and anyone else: entry, cancel of own unmatched request,
  permissionless settlement triggers, expiry and emergency refunds,
  claim distribution, and withdrawal of own credited balance only.

Owner, treasury, guardian, publisher, and sports forwarder must be
different addresses, enforced in the constructors and in every admin
update. Both contracts start paused, cap the highest playable tier,
with no total escrow cap. Verify each claim and look for bypasses,
including through role updates after deployment.

## Questions the audit should answer

1. Can any address take, redirect, double-claim, or lock another
   player's stake, ticket value, prize, cashback, referral share, or
   treasury share, in any state, including intake pause, lane freeze, expiry, void,
   tie, rollover, and emergency refund?
2. Is pot and pool accounting exact in every path, including
   rounding, partial claims, transferred tickets, unused tickets,
   and pools with no winner?
3. Can a result be recorded early, late, twice, for the wrong
   question, or by the wrong caller, for crypto, sports, or jackpot?
4. Can matching be gamed: self-match, queue jumping, tier or
   question confusion, outcome confusion, or entry after the
   deadline?
5. Do the tier cap, intake pause, lane freezes and role
   separation hold under adversarial calls? Can a freeze be
   extended past 10 days, applied to one user, or used to change
   a recipient or amount? Does every lane reopen at expiry?
6. What breaks if the stake token pauses, blacklists an address, or
   behaves unexpectedly, and if an oracle feed is stale, late, or
   missing rounds?
7. Which bot or frontend failures can lose funds or rig a result,
   and which are only display or liveness problems?
8. Is the code safe to raise above the soft-launch tier cap ($1
   and $5 tiers, no total escrow cap), and what must change first?
