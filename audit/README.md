# External audit package

Status: prepared for an external security audit. No external audit has
been completed yet, and no real-money mainnet deployment exists.

This folder is the single entry point for an auditor. It describes what
to review, what the system must guarantee, what is already known to be
weak or unfinished, and how to build and test the code. Product rules
are in [../WHITEPAPER.md](../WHITEPAPER.md). The security policy and
launch gates are in [../SECURITY.md](../SECURITY.md).

## Contents

- [SCOPE.md](SCOPE.md): in-scope and out-of-scope files, code size,
  roles, and the questions the audit should answer.
- [THREAT_MODEL.md](THREAT_MODEL.md): assets, actors, trust
  boundaries, invariants, and attack surfaces.
- [KNOWN_ISSUES.md](KNOWN_ISSUES.md): known limitations, accepted
  testnet risks, and mainnet launch gates. Nothing here should come as
  a surprise during the audit.
- [TESTING.md](TESTING.md): build and test commands, what the suites
  cover, and how to reproduce flows locally and on testnet.
- [DEPLOYMENTS_TESTNET.md](DEPLOYMENTS_TESTNET.md): current testnet
  addresses and how to verify them. There is no mainnet deployment.

## Version under review

This package describes the code in this repository. Testnet
rehearsal continues, so code may move. Before an audit starts,
freeze one commit, record its
full SHA in the engagement terms, and audit exactly that version.
Findings and any fix review should reference that SHA. Later changes
are unaudited until reviewed.

## What the system is, in one paragraph

pvphub.fun is an on-chain 1v1 prediction duel protocol plus a daily
exact-price jackpot, rehearsed on Robinhood Chain Testnet (chain id
46630) with a planned Robinhood Chain mainnet launch first and Base
second. Two players stake equal amounts of a fixed dollar stablecoin
on different outcomes. Entry auto-matches first in, first out inside
one question and one stake tier. Resolution records the result
on-chain, and the first player claim distributes the pot only to the
recorded players, the recorded creator referrer, and the treasury.
The jackpot sells generic per-tier tickets, takes exact whole-dollar
close-price predictions, and splits each pool between exact winners
and the treasury. Submitted prediction money cannot be refunded or edited; when nobody wins, the whole pool rolls over day to day until there is a winner. Only unused tickets can be refunded.

## Ground rules for the engagement

- Review the frozen commit only. Report the commit SHA in the report.
- Treat every item in [KNOWN_ISSUES.md](KNOWN_ISSUES.md) as disclosed.
  Confirm or challenge the stated impact, and flag anything worse.
- Separate contract findings from bot, frontend, and operational
  findings, with severity for each.
- State explicitly whether fix verification is included, and re-check
  fixes against a named follow-up commit if it is.
- Do not ask for private keys, seed phrases, or production secrets.
  None are needed to audit this code, and none belong in this
  repository.
