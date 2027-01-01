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
- The owner cannot rescue the stake token, cannot move duel or
  pool funds, and pausing blocks only new entry, ticket purchases,
  prediction submission and question creation. Cancel, refund,
  settlement, claim, carry and withdraw always remain available.
- `withdraw()` in both contracts pays only the caller own credited
  balance. There is no recipient or amount parameter and no admin
  withdraw path.
- Both contracts start paused, cap the highest playable tier and
  cap total escrow held. A guardian address can pause but cannot
  unpause or change settings. Owner and treasury may be the same
  founder wallet so protocol fees go to that wallet. Guardian,
  publisher, sports forwarder and sports workflow owner must
  differ from each other and from the owner/treasury wallet,
  enforced in the constructors and in every admin update. The
  mainnet launch gate still requires a separate treasury from the
  owner multisig.
- Entry closes at candle open or kickoff, enforced by the contract.

## Launch gates

These gates are part of the security posture and must not be skipped
to launch faster:

1. **Testnet rehearsal first.** A full rehearsal duel (publish,
   enter, match, settle, claim) plus expiry, cancel and emergency
   refund paths on testnet before any mainnet deployment.
2. **Low initial caps.** Mainnet starts with only the $1 and $5
   tiers open and a $500 total escrow cap per contract. Caps are
   raised only in steps, after live operation without incidents.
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
      200 runs, cancun, and confirm zero errors and warnings.
- [ ] Run the contract test suite: `cd contracts && npm install && npm test`.
- [ ] Verify constructor parameters on-chain after deployment:
      stake token, treasury, guardian, publisher, `maxEntryStake`,
      `maxTicketTier`, both total exposure caps, all feed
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
- [ ] Publish the arena address through the site and repository so
      users can check they are interacting with the real contract.

## Privileged roles

| Role | Can | Cannot |
| --- | --- | --- |
| Owner | Pause and unpause, replace guardian, treasury and question publishers, raise or lower the tier and total exposure caps, deactivate a question, rescue unrelated non-stake tokens, start a two-step ownership transfer | Move escrowed stake, set a winner, change oracle feeds, block cancel, refund, settlement, claim or withdraw |
| Guardian | Pause only | Unpause or change any setting |
| Question publisher | Publish crypto and sports questions within the contract time and symbol rules | Settle, change settings or move funds |
| Treasury | Receive the recorded treasury share | Any contract action |
| Sports forwarder | Deliver the sports result report for the workflow identity fixed in the constructor | Publish questions or move funds |
| Rehearsal feed owner | Write rehearsal prices to the mock feeds (testnet only) | Anything on a mainnet deployment, which must use official feeds |

There is no timelock on owner cap changes, so the owner key is the
highest-value target: it must be the multisig described below
before real funds, and cap raises follow the launch gates above.
Role separation is enforced in the constructors and on every admin
update, including ownership acceptance.

## Pause procedure

If a vulnerability or oracle failure is suspected:

1. Call `pause()` from the owner wallet. This stops new questions
   and new entries. Existing duels can still cancel, refund, settle
   and claim, so user funds are never locked by the pause.
2. Post a notice on the site and repository describing the pause
   without disclosing exploit details.
3. Reproduce against the local test suite, fix, add a regression
   test, and redeploy a new contract. The arena is not upgradeable;
   there is no proxy and no admin path to change its logic.
4. Migrate by pointing the site configuration at the new arena and
   keeping the old contract readable for claims and refunds.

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
