# Known issues and launch gates

Everything in this file is disclosed before the audit. Challenge the
stated impact if it is wrong, and report anything worse. Items are
grouped by whether they block real-money mainnet use.

## Blocking for real-money mainnet

1. **No external audit yet.** Internal review and local tests exist
   (`contracts/CONTRACT_REVIEW.md`, `contracts/test/`). They are not
   a substitute for a professional audit of the exact deployed
   source. Soft launch stays at $1 and $5 tiers with a $500 total
   escrow cap per contract until an audit supports raising caps.
2. **Testnet trust in one bot wallet.** On Robinhood Chain Testnet a
   single bot wallet publishes questions, writes rehearsal price
   feeds, records football results, and settles jackpot pools.
   Records are on-chain, but a leaked bot key can rig testnet
   results. It cannot directly move escrowed funds. Mainnet design
   separates owner, treasury, guardian, publisher, price, and sports
   roles, uses official feeds, and never reuses the testnet key.
   Verify the separation is enforced, not only documented.
3. **Official oracle coverage and heartbeat.** On Robinhood Chain
   mainnet, official feeds are listed for BTC and ETH, with a daily
   heartbeat that can miss short candle boundaries; SOL, HYPE, and
   BNB have no official feed there. Base mainnet lists all five duel
   symbols. Never substitute a mock or owner-pushed feed on mainnet.
   Symbols without an official feed or a separately approved oracle
   architecture stay rehearsal-only. Re-verify feed addresses and
   heartbeat on deployment day.
4. **Sports oracle not verified for mainnet.** Football results on
   testnet come from independent data sources with a two-source
   agreement rule and a manual-check alert when sources disagree or
   fail. Real-money sports stays off until the official oracle
   workflow, forwarder, data sources, licensing, and pricing are
   confirmed in writing and rehearsed end to end on testnet.
5. **Jackpot price sources need per-symbol confirmation.** The bot
   records exact-boundary close prices from a primary source with
   fallbacks and backfill from the exact boundary candle. Confirm
   each of the seven symbols (BTC, ETH, gold, S&P 500, Tesla,
   Anthropic, SpaceX) has a reliable boundary source before real
   money, including private-company symbols with thin markets.
6. **Legal and licensing.** Prediction duels and a jackpot may be
   regulated gambling or financial products depending on country.
   Draft terms and privacy pages await counsel. Geo-blocking design
   exists but is not a legal opinion. No mainnet launch before
   legal advice for the operator's jurisdiction and allowed
   countries.
7. **Owner key management.** Mainnet owner should be a multisig of
   at least 2-of-3 signers on separate devices, with separate fresh
   wallets per role. This is an operational gate; the contracts
   enforce role separation and two-step ownership transfer, but
   cannot enforce how keys are stored.

## Known limitations, accepted for now

- **Sybil limits.** The two-prediction jackpot cap and the referral
  share are per wallet. Multiple wallets bypass the intent. This is
  disclosed; the audit should confirm no worse accounting break
  follows from sybil use.
- **Public order flow.** Requests and predictions are public
  on-chain before deadlines. Late entrants can see waiting requests
  and submitted predictions. The rules accept this; flag any
  exploitable timing edge beyond visibility.
- **Liveness depends on the bot and RPC.** Missed boundary
  recording, RPC outages, and low bot gas can delay settlement.
  Designed fallbacks are exact-boundary backfill, source fallbacks,
  alerts, and the emergency refund for duels, at once with proof
  of a late first oracle update or after the grace period. Jackpot and
  football wait for a verified result instead of refunding by
  default when sources fail, which can mean delay.
- **Notifications only while the site is open.** Match and result
  notifications do not reach a closed page or phone. Players must
  return to claim. Funds remain claimable on-chain.
- **Legacy testnet pools.** Earlier testnet jackpot deployments have
  settled pools and a small number of unused tickets that remain
  refundable by their owner wallet on the old contract. They are
  not migrated. Current addresses are in
  [DEPLOYMENTS_TESTNET.md](DEPLOYMENTS_TESTNET.md).
- **Dependency versions.** Frontend, bot, and contract tests use
  ethers 5.7.2; solc is pinned at 0.8.30. Major upgrades are
  breaking and need a dedicated migration. Review known
  vulnerabilities in pinned versions and whether they affect this
  usage.
- **Rollover and void paths are lightly exercised live.** Local
  tests cover jackpot rollover and sports void refunds. Live
  testnet history at package preparation had not yet shown a
  real-money-style rollover with winners carrying value, or a void
  football match with matched duels. Ask for testnet rehearsal
  evidence if the report relies on these paths.

## Internal findings already fixed, for context

An internal hardening review in December 2026 found and fixed, among
other things: user-supplied token acceptance, push payments that
could lock settlement, missing stake caps and pause, settlement
racing the emergency refund, zero-address role settings, missing
ownership transfer, locked unmatched funds, unbounded deadlines,
payout rounding dust, insufficient events, and a jackpot winner
counting bug with transferred tickets. Details are in
`contracts/CONTRACT_REVIEW.md`. The audit
should verify the fixes in the frozen commit and look for
regressions, not trust this summary.

## What would change the risk picture

- A completed external audit of the frozen commit, with fixes
  verified, before caps rise.
- Official feeds or an approved oracle architecture for every
  real-money symbol, with heartbeat fit for the candle lengths
  offered.
- Separate role keys, multisig owner, and a monitored bot host with
  gas and liveness alerts.
- Written legal clearance and enforced geo-blocking.
- A public bug bounty once real value is at stake. There is none at
  this stage; reports go through GitHub Security Advisories as
  described in [../SECURITY.md](../SECURITY.md).
