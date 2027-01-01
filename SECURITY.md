# Security Policy

## Reporting a vulnerability

Please report security issues privately through GitHub Security
Advisories for this repository: open the **Security** tab and choose
**Report a vulnerability**. Do not open a public issue for a
vulnerability, and do not include private keys, seed phrases or
personal data in a report.

Include, where possible:

- The affected contract, function or page, and the network.
- Steps to reproduce, ideally against a testnet deployment or the
  local test suite in `contracts/test/`.
- The impact you believe it has on user funds.

Reports are reviewed on a best-effort basis. There is no bug bounty
program at this stage.

## Scope

In scope:

- `contracts/PvPArena.sol`, `contracts/PvPJackpot.sol` and the mock
  contracts used for rehearsal.
- The static site and the settlement trigger bot, which live in
  the private operations repository and are shared with auditors
  under the audit scope in `audit/SCOPE.md`.

Out of scope:

- Third-party oracle feeds, stablecoin issuers, wallet software and
  network infrastructure. Report those to their own maintainers.
- Social engineering, phishing sites that are not controlled by this
  project, and denial of service against public RPC endpoints.

## Security model in brief

- Question creation, duel entry, matching, settlement and claims are
  all on-chain transactions. The site only reads chain state and
  builds transactions; it cannot create a duel, a match or a payout
  by itself.
- Every question and duel has a sequential on-chain identifier
  (question 1, duels 1_1, 1_2, then 2_1). A duel pot can only pay
  the creator and challenger addresses recorded for that duel, the
  recorded creator referrer, and the treasury. Claim, refund and
  cancel take no recipient parameter.
- Crypto results are read by the contract itself from immutable
  oracle feeds fixed in the constructor. There is no function for
  the owner, or anyone else, to set a winner manually.
- Sports results are accepted only from the oracle forwarder and
  workflow identity fixed in the constructor.
- The owner cannot rescue or sweep the stake token and cannot move
  duel or pool funds. Emergency controls have two levels. Level 1
  is an intake pause: the guardian or owner can stop new questions
  and duel entry in the arena and ticket purchases and prediction
  submission in Grand Jackpot, and only the owner can unpause.
  Level 1 alone does not block cancel, refund, settlement, claim,
  carry or withdraw, and it has no automatic expiry. Level 2 is a
  scoped lane freeze that can temporarily block exits: arena
  refunds and cancel, arena claims and withdrawals, arena
  settlement and oracle result recording, jackpot unused-ticket
  refunds, jackpot settlement and rollover, and jackpot claims and
  withdrawals are separate lanes. Earlier wording that a pause
  could never lock funds no longer describes level 2.
- A guardian lane freeze lasts at most 2 hours. The guardian
  cannot extend a freeze, unfreeze a lane, unpause intake or
  change settings, and a 24-hour guardian cooldown applies to a
  lane after a guardian hold on that lane ends. The owner can
  freeze and unfreeze a lane and extend an active freeze in steps
  of at most 24 hours each, but no freeze can run past 10 days
  from the first freeze of that incident on that lane. A lane
  reopens automatically at expiry. The 10-day cap is per incident
  and per lane, not a lifetime cap, so players trust the owner
  multisig not to abuse or repeat freezes, and trust the owner and
  guardian keys not to be compromised.
- A freeze applies to a whole lane for every wallet. There is no
  per-user freeze, and a freeze cannot change a recorded recipient
  or amount. Read-only access stays open during a pause or freeze.
  A freeze buys investigation time only: the contracts are not
  upgradeable, a freeze cannot repair a permanent bug or force a
  payout through a permanently broken path, recovery is not
  promised if a bug is permanent, and the lane reopens at expiry
  even if the problem is unresolved.
- `withdraw()` in both contracts pays only the caller own credited
  balance. There is no recipient or amount parameter and no admin
  withdraw path.
- Both contracts start paused, cap the highest playable tier. There is
  no total escrow cap: any number of players may enter. Owner, treasury, guardian, publisher
  and sports forwarder must be different addresses, enforced in
  the constructors and in every admin update.
- Entry closes at candle open or kickoff, enforced by the contract.

## Launch gates

These gates are part of the security posture and must not be skipped
to launch faster:

1. **Testnet rehearsal first.** A full rehearsal duel (publish,
   enter, match, settle, claim) plus expiry, cancel and emergency
   refund paths on testnet before any mainnet deployment. Rehearse
   the intake pause and each lane freeze as well: guardian 2-hour
   limit and 24-hour lane cooldown, owner unfreeze and extension,
   the 10-day cap, and automatic reopening at expiry.
2. **Low initial tier cap.** Mainnet starts with only the $1 and $5
   tiers open. There is no total escrow or participant cap. The
   tier cap is raised only in steps, after live operation without incidents.
   The dry-run deployment validator cannot deploy or spend.
3. **External audit before raising caps.** The local test suite and
   internal review are not a substitute for a professional audit.
   A material cap increase or a jackpot with real backing requires
   an external audit of the exact deployed bytecode source.
4. **Official oracle feeds only.** Deploy for real funds only on a
   network where the official oracle directory lists a feed for
   every supported symbol. Never substitute a mock or owner-pushed
   feed on mainnet. Re-verify every feed address on deployment day.
5. **Sports stays off until its oracle is verified.** No sports
   questions on mainnet until the oracle workflow, forwarder and
   data sources are confirmed in writing and rehearsed on testnet.
6. **No unfunded features.** Jackpot or any prize display must have
   real on-chain backing before it accepts entries.
7. **Separate bot keys per role.** The rehearsal bot wallet combines
   question publishing, rehearsal feed ownership and the sports
   report forwarder, so its compromise can rig rehearsal results
   even though it cannot move escrowed funds directly. That key is
   testnet-only and must never be reused on mainnet. Production
   uses official oracle feeds and the oracle workflow forwarder, a
   publisher key that can only publish questions, and no wallet
   that can both publish a question and decide its result.

## Deployment verification checklist

Before announcing a deployment:

- [ ] Compile from the tagged source with solc 0.8.30, optimizer
      runs 1, cancun, and confirm zero errors and warnings.
- [ ] Run the contract test suite: `cd contracts && npm install && npm test`.
- [ ] Verify constructor parameters on-chain after deployment:
      stake token, treasury, guardian, publisher, `maxEntryStake`,
      `maxTicketTier`, all feed
      addresses, sports forwarder and workflow identity, owner.
      Confirm both contracts read `paused()` true before unpausing.
- [ ] Confirm each feed address against the official oracle
      directory on deployment day. Never copy feed addresses from
      chat, search snippets or third-party lists.
- [ ] Verify the contract source on the network block explorer so
      anyone can read exactly what holds the funds.
- [ ] Confirm `paused()` is false only when entry is meant to open,
      and that the site configuration points at the new arena
      address and deployment block.
- [ ] Confirm every emergency lane in both contracts reads open
      before entry opens, and that the verified source enforces the
      2-hour guardian freeze limit, the 24-hour guardian cooldown
      per lane, owner extension steps of at most 24 hours, and the
      10-day absolute cap per incident and lane with automatic
      reopening at expiry. Confirm the site displays intake pause
      and lane freeze state and expiry from chain reads.
- [ ] Publish the arena address through the site and repository so
      users can check they are interacting with the real contract.

## Privileged roles

| Role | Can | Cannot |
| --- | --- | --- |
| Owner | Pause and unpause intake, freeze and unfreeze an emergency lane, extend an active lane freeze in steps of at most 24 hours up to 10 days from the first freeze of that incident and lane, replace guardian, treasury and question publishers, raise or lower the tier cap, deactivate a question, rescue unrelated non-stake tokens, start a two-step ownership transfer | Move or sweep escrowed stake, set a winner, change oracle feeds, freeze a single user, change a recorded recipient or amount, keep one lane freeze incident past 10 days |
| Guardian | Pause intake, freeze one emergency lane for at most 2 hours subject to the 24-hour cooldown for that lane after a guardian hold | Unpause, unfreeze, extend a freeze, move funds or change any setting |
| Question publisher | Publish crypto and sports questions within the contract time and symbol rules | Settle, change settings or move funds |
| Treasury | Receive the recorded treasury share | Any contract action |
| Sports forwarder | Deliver the sports result report for the workflow identity fixed in the constructor | Publish questions or move funds |
| Rehearsal feed owner | Write rehearsal prices to the mock feeds (testnet only) | Anything on a mainnet deployment, which must use official feeds |

There is no timelock on owner cap changes, so the owner key is the
highest-value target: it must be the multisig described below
before real funds, and cap raises follow the launch gates above.
Role separation is enforced in the constructors and on every admin
update, including ownership acceptance.

## Emergency pause and freeze procedure

If a vulnerability or oracle failure is suspected:

1. Pause intake first (level 1). The guardian or owner can pause;
   only the owner can unpause, and intake stays closed until then.
   Level 1 alone leaves cancel, refund, settlement, claim and
   withdraw open.
2. Freeze only the affected exit lane or lanes (level 2) when
   leaving a lane open would let a bug or attack move money. Name
   the contract and lane in the incident record: arena refunds and
   cancel, claims and withdrawals, or settlement and oracle; or
   jackpot unused-ticket refunds, settlement and rollover, or
   claims and withdrawals. A guardian freeze gives at most 2 hours
   and cannot be extended or lifted by the guardian. The owner
   decides before expiry whether to unfreeze or extend in steps of
   at most 24 hours, never past 10 days from the first freeze of
   that incident on that lane. The lane reopens automatically at
   expiry, so an unresolved problem must be treated as live again
   at that moment. A freeze does not extend entry, settlement,
   oracle or claim deadlines.
3. Post a notice on the site and repository describing the pause
   or freeze, the affected lane, and the on-chain expiry, without
   disclosing exploit details. Read-only state remains available
   for users to verify balances and expiry.
4. Reproduce against the local test suite, fix, add a regression
   test, and redeploy a new contract. The contracts are not
   upgradeable; there is no proxy and no admin path to change
   deployed logic or move player funds to a fixed contract. A
   freeze buys investigation time only and does not promise
   recovery if the bug is permanent.
5. Migrate by pointing the site configuration at the new contract
   and keeping the old contract readable. Claims and refunds on
   the old contract still depend on its own logic and on any lane
   freeze expiring or being lifted by the owner.

## Account and infrastructure hardening

The repository carries the controls that can live in code
(CODEOWNERS, Dependabot, CI checks). CI actions are pinned to full
commit SHAs, the workflow token is read-only, checkout does not
persist credentials, and contract dependencies install from the
lockfile with `npm ci`. The following account-level controls are
maintained by the project owner and reviewed before launch:

- Secret scanning with push protection, private vulnerability
  reporting, the dependency graph, Dependabot alerts and Dependabot
  security updates enabled on the repository. A secret that reaches
  a public commit is treated as compromised and rotated, even if
  the commit is later removed.

- Two-factor authentication or a passkey on the GitHub account and
  on the domain registrar account.
- Branch protection on `main`: require a pull request, require the
  CI checks to pass, block force pushes and deletions.
- Domain registrar lock enabled, DNS changes reviewed, and DNSSEC
  enabled where the registrar supports it.
- The owner is a multisig of at least 2-of-3 signers on separate
  devices. Treasury, guardian, publisher, price and sports wallets
  are separate fresh wallets holding gas only where they sign. No
  role wallet is used for everyday browsing or unrelated signing.
