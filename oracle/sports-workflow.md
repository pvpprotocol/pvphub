# Sports result oracle workflow specification

Sports results are never entered by hand. An oracle network workflow
reads the result of a published match from two reputable sports
data sources, requires both sources to agree, and delivers a signed
report to `PvPArena`. The contract accepts that report only from the
oracle forwarder and workflow identity fixed in its constructor, so
the contract owner cannot record or change a sports result.

This file is the precise specification for that workflow. Workflow
source code is added only after it is built and simulated against the
official oracle SDK for the deployment network; an unverified
template in this repository would be worse than a clear specification,
because the workflow id pinned in the contract is a hash of the exact
workflow code and configuration.

## On-chain contract interface (already implemented)

Constructor parameters, immutable, no setters:

- `sportsForwarder`: oracle forwarder contract for the deployment
  network, copied from the official oracle directory on deployment
  day. Never guess this address.
- `sportsWorkflowId`: id of the deployed workflow. The id is a hash
  of the workflow owner, name, compiled code and configuration, so a
  modified workflow produces a different id and is rejected.
- `sportsWorkflowOwner`: address that deployed the workflow.
- `sportsWorkflowName`: workflow name packed as `bytes10`, exactly as
  it appears in report metadata.

All four must be non-zero; deployment reverts otherwise.

A sports question stores two immutable fixture references,
`matchRefPrimary` and `matchRefSecondary`, one per data source. The
workflow report payload is:

```
abi.encode(questionId, matchRefHash, homeGoals, awayGoals, matchStatus)
matchRefHash = keccak256(abi.encode(matchRefPrimary, matchRefSecondary))
```

`matchStatus` is 0 for a finished match, 1 for postponed, 2 for
cancelled and 3 for abandoned. For a finished match the goals are
the score after 90 minutes of regulation time only; extra time and
penalty shootouts never count. A postponed, cancelled or abandoned
report carries zero goals and voids the question: entry closes, open
requests become refundable and matched duels settle with no winner,
so both players are refunded in full with zero fees.

`PvPArena.onReport(metadata, report)` checks, in order:

1. Caller is exactly `sportsForwarder`.
2. Metadata workflow id, name and owner equal the constructor values.
   Metadata is the packed 62-byte workflow identity, delivered by the
   production forwarder as 64 bytes with a trailing report id.
3. The question exists, is a sports question, and `matchRefHash`
   matches the references stored on-chain for that question.
4. For a finished match, current time is inside the settlement
   window: at or after `settlementTime` and no later than
   `settlementTime + 6 hours`. A postponed, cancelled or abandoned
   report may be recorded as soon as it is confirmed, and no later
   than `settlementTime + 6 hours`.
5. No result is recorded yet for the question (write once).

The contract derives Win, Draw or Lose from the 90-minute score
itself and stores the result. Anyone may then call
`settleSportsDuel(duelId)` to apply the recorded result to a matched
duel; that function takes no outcome parameter. A void duel settles
as soon as the void is recorded. If no report arrives inside the
window, anyone can call `emergencyRefund` and both players are
refunded in full with zero fees.

Emergency controls interact with this workflow. The level 1 intake
pause stops new questions and entry but does not by itself block a
result report, settlement or refund. A level 2 freeze of the arena
settlement and oracle lane temporarily blocks result recording and
settlement, a freeze of the refunds and cancel lane temporarily
blocks `emergencyRefund`, and a freeze of the claims and
withdrawals lane temporarily blocks claim distribution and
withdrawal. Guardian freezes are capped at 2 hours with a 24-hour
cooldown per lane after a guardian hold; the owner can unfreeze or
extend in steps of at most 24 hours up to 10 days from the first
freeze of that incident on that lane, and the lane reopens
automatically at expiry. A freeze does not extend the settlement
window: if the window passes while the settlement and oracle lane
is frozen, the report can no longer be recorded for that question
and the emergency refund rule applies once the refunds lane is
open. Read-only access stays open, so the workflow and users can
read freeze state and expiry on-chain. See `../SECURITY.md`.

## Workflow requirements

- Trigger: an HTTP trigger carrying only the arena address and the
  question id, or an equivalent schedule. The trigger caller cannot
  influence the result: the workflow re-reads the question (match
  references, settlement time, recorded state) from the arena
  contract itself and ignores any other trigger input.
- The workflow exits without a report when the question is not a
  sports question, the settlement time has not passed, a result is
  already recorded, or the settlement window has closed.
- Source reads: fetch the fixture identified by `matchRefPrimary`
  from the first data source and the fixture identified by
  `matchRefSecondary` from the second, independent source. API keys
  are workflow secrets supplied through the oracle secret store;
  keys never appear in this repository, in workflow configuration
  committed to version control, or in the report.
- Finality: accept a score only when both sources mark the match as
  finished, and take the score after 90 minutes of regulation time
  only, excluding extra time and penalty shootouts. When both
  sources mark the match postponed, cancelled or abandoned, or the
  kickoff has moved to a different date, deliver a void report with
  that status and zero goals instead. Live, suspended or not-started
  states produce no report.
- Agreement: both sources must report the same 90-minute home and
  away goals, or the same void status, for the same fixture. Any
  disagreement, missing fixture or source error produces no report;
  the workflow may be triggered again inside the settlement window.
- Team identity: the workflow verifies that each source fixture is
  the published match (teams and kickoff) before trusting its score,
  so a wrong fixture reference cannot settle a question with another
  match score.
- Report: encode the payload exactly as above, generate the signed
  report through the oracle runtime, and write it to the arena
  contract through the network forwarder. Check the write status and
  surface failures in workflow logs.
- Determinism: every node must derive the same report from the same
  inputs. Source responses are reduced to the 90-minute score and
  match status fields before consensus; timestamps and other
  volatile fields are not part of the report.

## Deployment order

1. Choose the two data sources and confirm their terms allow this
   use, including redistribution of the 90-minute score on-chain.
2. Build the workflow from this specification with the official
   oracle SDK and CLI for the target network. Simulate it against a
   testnet arena deployment. Note that local simulation uses a mock
   forwarder without workflow metadata, so metadata validation is
   verified on testnet with the real forwarder, not in simulation.
3. Finalise workflow code and configuration, deploy the workflow,
   and record its id, owner and packed name.
4. Copy the forwarder address for the network from the official
   oracle directory.
5. Deploy `PvPArena` with those four values. They can never change;
   a workflow change means a new workflow id and a new arena
   deployment, with existing duels finishing on the old contract.

## Managed alternative, checked 2027-01-01

Chainlink Market Engine is a managed service for prediction
markets with soccer as a supported category. Its outcome
workflow fetches independent providers on a decentralized oracle
network, requires quorum (most sports markets require two
providers), delivers nothing when sources disagree, and records
a hash of the outcome data on-chain, with no challenge period
before delivery. Pricing and commercial terms are contact-sales
only. If its written quote, Robinhood Chain production delivery
and 90-minute regulation score definition fit, it replaces the
self-built workflow and the operator data licences below; the
contract interface above still needs a delivery adapter, because
the managed service delivers outcome data to the platform and
the platform settles under its own rules.

## Before real-money sports launch

- Written confirmation that the oracle workflow service supports
  Robinhood Chain mainnet for production writes, plus its pricing.
  Testnet support alone is not enough. Base and Base Sepolia support
  does not substitute for the first launch network.
- Data source licensing for both sources, and API keys provisioned
  as workflow secrets with rate limits that cover match volume.
- A full testnet rehearsal: publish a sports question with real
  fixture references, let the workflow record the 90-minute score,
  settle Win, Draw and Lose duels, verify the neither-correct
  refund, verify postponed, cancelled and abandoned matches refund
  both players in full, verify extra time and penalty shootouts do
  not change the 90-minute result, verify a second report reverts,
  and verify reports from any other caller or workflow identity
  revert.
- Emergency freeze rehearsal for sports: the settlement and oracle
  lane freeze blocks report recording and settlement without
  extending the settlement window, the refunds lane freeze blocks
  `emergencyRefund`, expiry reopens each lane automatically, and
  read-only freeze state stays available throughout.
- Until those items are verified, sports questions stay off mainnet.
  Crypto duels do not depend on this workflow.
