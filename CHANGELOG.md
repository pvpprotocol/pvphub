# Changelog

All notable changes to this project are documented here. The format is
based on Keep a Changelog and versions follow semantic versioning once
the first mainnet release is tagged.

## [Unreleased]

### Security

- Emergency controls are now two levels in the arena and jackpot
  contracts. Level 1 is an intake pause by the guardian or owner,
  with owner-only unpause. Level 2 is a scoped lane freeze that can
  temporarily freeze exits: arena refunds and cancel, claims and
  withdrawals, or settlement and oracle; jackpot unused-ticket
  refunds, settlement and rollover, or claims and withdrawals. A
  guardian freeze lasts at most 2 hours with no guardian extend or
  unfreeze and a 24-hour guardian cooldown per lane after a hold.
  The owner can freeze, unfreeze and extend in steps of at most
  24 hours, never past 10 days from the first freeze of that
  incident on that lane, with automatic reopening at expiry. The
  cap is per incident and lane, not a lifetime cap. There is no
  per-user freeze, no recipient or amount change and no admin
  sweep of the stake token, and read-only access stays open. Docs
  no longer claim a pause can never lock funds, and now disclose
  that a freeze buys investigation time only, cannot repair a
  permanent bug in a non-upgradeable contract, and does not promise
  recovery if a bug is permanent.
- CI no longer runs a job for code that left the public repository,
  actions are pinned to full commit SHAs with a read-only token and
  no persisted checkout credentials, contract dependencies install
  with `npm ci`, and the repository scan also covers key material,
  common token formats and personal data. Dependabot version updates
  cool down for seven days. Public docs no longer state operator
  residence or budget details, and SECURITY.md documents the
  privileged roles and the secret scanning controls.

### Added

- Grand Jackpot with generic per-tier tickets and exact whole-dollar
  close predictions.
- Football duels for the top five European leagues and the Champions
  League, settled on the 90-minute result.
- Leaderboard, My Duels history and in-page match and result
  notifications, all derived from on-chain state.

### Changed

- The public repository history was reset to a clean snapshot on
  1 January 2027. Public contents are unchanged apart from
  internal drafts moving to a private repository.
- The public repository now contains contracts, contract tests,
  the whitepaper and project documentation only.

- Submitted Grand Jackpot prediction money now stays in the pool
  with no refund or edit; a no-winner pool rolls over day to day
  until there is a winner. Unused ticket refunds are unchanged.
- Price data for duels and Grand Jackpot is read from the primary
  perpetual mark price source first, with exact-boundary fallback
  sources and on-chain recording. The source is named in the
  whitepaper trust model.
- Security audit hardening: complete role separation including the
  sports workflow owner, constructor contract and decimals checks,
  malformed token return fallback to claimable balances, queue
  scan limit that cannot bypass auto-match, and proof-based early
  emergency refund and jackpot rollover when the first oracle
  update at a boundary is provably late. A jackpot pool with no
  predictions rolls over at close without an oracle update.
  Contracts are not redeployed by this change.

## Testnet

The current deployment is a testnet rehearsal on Robinhood Chain
Testnet. Contract addresses are listed in
[docs/deployments.md](docs/deployments.md). No real money is used.
