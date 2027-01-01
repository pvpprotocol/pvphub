# Build and test instructions

No network access, private keys, or funds are needed for the local
suites. Do not use mainnet keys or real funds for any test in this
document. Node 18 or newer is required.

## Contracts

```bash
cd contracts
npm install
npm run compile
npm test
```

- `npm run compile` runs `test/compile-check.js` with solc 0.8.30,
  cancun target, optimizer 200 runs and viaIR, which the arena
  needs to stay under the deployed size limit. Expect zero errors.
- `npm test` runs the arena, jackpot, and mainnet dry-run suites on
  a local in-process EVM with mock token and mock feeds:
  `test/arena.test.js`, `test/jackpot.test.js`, and
  `test/mainnet-dry-run.test.js`.

Coverage includes sequential question and duel identifiers, FIFO
auto-match and tier isolation, self-match rejection, creator
referrer rules, oracle settlement splits (90/3/5/2, and 7% treasury
without a referrer), tie and void full refunds, cancel, expiry and
emergency refunds, double-claim and wrong-duel rejection,
adversarial claim attempts by non-players and role wallets, pause
and cap behavior, stake-token rescue rejection, jackpot ticket and
pool accounting, and a randomized pot-conservation invariant run.
Confirm this list against the suite at the frozen commit and report
gaps.

## Bot

```bash
cd bot
npm ci
npm test
```

Bot tests cover question scheduling, boundary price selection and
backfill rules, source fallback behavior, football source agreement,
and settlement triggering logic. They use fixtures and mocks; they
must not need live API keys. Configuration shape is documented in
the bot environment example and README in the private operations
repository. Never commit a filled
`.env` file.

## Static checks

CI on every pull request and push to `main` runs the contract
compile check and tests and repository scans for
secrets and forbidden characters. Before the audit, also run your
own static analysis and record tool names and versions in the
report. Internal notes on manual static checks are in
`contracts/CONTRACT_REVIEW.md`.

## Testnet rehearsal flows

Network: Robinhood Chain Testnet, chain id 46630. Addresses and
explorer are in [DEPLOYMENTS_TESTNET.md](DEPLOYMENTS_TESTNET.md).
Use fresh test wallets and testnet funds only.

1. Crypto duel: publish or wait for a scheduled question, enter
   GREEN from wallet A, enter RED from wallet B at the same tier,
   confirm the match, wait for candle close and settlement, claim
   from either player, and verify winner, cashback, referrer, and
   treasury balances.
2. Refunds: cancel an unmatched request; let a request expire;
   check a tie or no-result path refunds in full.
3. Sports duel: enter Win from wallet A, accept as Draw or Lose
   from wallet B, and verify settlement from the recorded
   90-minute score.
4. Jackpot: buy generic tickets, submit a prediction before
   18:00 UTC, verify pool accounting after settlement, and refund
   an unused ticket in full.
5. Adversarial checks: try to claim another duel, claim twice,
   enter after the deadline, self-match, and call admin functions
   from a player wallet. Every attempt must revert with no balance
   change.

## Reproducing a finding

Report each finding with the frozen commit SHA, affected file and
function, a local test or testnet transaction that reproduces it,
the invariant from [THREAT_MODEL.md](THREAT_MODEL.md) that breaks,
and the maximum value at risk under soft-launch caps and under
uncapped tiers. Fixes should land with a regression test, and fix
verification should name the follow-up commit.
