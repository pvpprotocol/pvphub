# Testnet deployments

Status: testnet rehearsal only. No real-money mainnet deployment
exists. Any address claiming to be the pvphub.fun mainnet contract
is not official until published in `docs/deployments.md` after
deployment and verification.

## Robinhood Chain Testnet (chain id 46630)

| Contract | Address |
| --- | --- |
| Crypto duel arena | `0xD3767eA81E3a666df804eB5ce86d398Ff62a2acC` |
| Sports duel arena | `0xf1c22d99Fa4A73235926216490B12D592eD417A3` |
| Grand Jackpot | `0x498b9e2eb516Fb816EBe2286E0fA6B8fcfE4C2f3` |
| Testnet USDG | `0x7E955252E15c84f5768B83c41a71F9eba181802F` |

Explorer: https://explorer.testnet.chain.robinhood.com

Role wallets on testnet, for verification only. Never send real
funds to these addresses and never reuse these keys on mainnet:

| Role | Address |
| --- | --- |
| Owner and treasury (founder wallet) | `0x7981683b79Fe3D1Ef7886F4737Eb8e7fdF490754` |
| Bot (question publisher, rehearsal feed owner, result recorder) | `0xeCdC165ed45278beC36Bdc647d691186019654F7` |

Rehearsal price feeds owned by the bot wallet:

| Symbol | Feed address |
| --- | --- |
| BTC | `0xa97D464a9CdE8D0360DBe2527E3d1Bbc56212FF1` |
| ETH | `0xAD9A560cf37eE6d952D5C5bb884ddec918dB4a32` |
| SOL | `0x42FAA4f6Be9bAE95eD23600f0D362750586309dd` |
| HYPE | `0xC6915D60E86368fC57A5De9C1De46b8B73135D78` |
| BNB | `0xDF03C0BDAAedd2f64FFcd4A56Ddea27BB1DaedaF` |

Earlier testnet deployments are deprecated and must not be used for
new questions. Settled legacy jackpot pools and unused legacy
tickets remain claimable or refundable only on their original
contract by the owner wallet; they are not migrated.

## Verifying a deployment

1. Open the address in the explorer above and check the deployment
   transaction, constructor arguments, and immutable values.
2. Build locally and compare bytecode: `cd contracts && npm install
   && npm run compile` with solc 0.8.30, cancun target, optimizer
   settings in `contracts/package.json`.
3. Read role and cap state from the contract: owner, treasury,
   guardian, publisher, paused state, tier caps, emergency lane state,
   feed addresses, and sports forwarder and workflow identity where
   applicable.
4. Confirm the site configuration points at the same addresses.
   Trust the contract record over any displayed state.

## Mainnet

Mainnet addresses will be published in `docs/deployments.md` only
after deployment and source verification on the explorer. Launch
gates, including an external audit, official oracle feeds, separate
role keys, multisig owner, and legal clearance, are listed in
[KNOWN_ISSUES.md](KNOWN_ISSUES.md) and
[../SECURITY.md](../SECURITY.md). This audit package does not
authorize a mainnet deployment.
