# Status

- Website: https://pvphub.fun (testnet rehearsal)
- Network: Robinhood Chain Testnet (chain id 46630)
- Real-money mainnet play: not launched
- Contracts: see [deployments.md](deployments.md)
- Rules: see [../WHITEPAPER.md](../WHITEPAPER.md)
- Security reports: see [../SECURITY.md](../SECURITY.md)

Automated questions, price recording and settlement run from the
protocol bot. On testnet a single bot wallet publishes questions, records
prices and reports football results, so records are on-chain but trust
is in the bot. Mainnet launch gates, including an official oracle,
separate role keys and an external audit, are listed in the whitepaper.

Emergency controls in the contracts in this repository are a level 1
intake pause (guardian or owner pauses, owner unpauses) and level 2
scoped lane freezes that can temporarily freeze exit lanes. Guardian
freezes are capped at 2 hours with a 24-hour cooldown per lane, owner
extensions are in steps of at most 24 hours up to 10 days per incident
and lane, and lanes reopen automatically at expiry. They apply to a
deployment only when its verified source includes them; check the
on-chain pause and freeze state for the contract in use. See
[../SECURITY.md](../SECURITY.md).
