# Deployments

Status: testnet rehearsal. No real-money mainnet deployment exists yet.

## Robinhood Chain Testnet (chain id 46630)

| Contract | Address |
| --- | --- |
| Crypto duel arena | `0xD3767eA81E3a666df804eB5ce86d398Ff62a2acC` |
| Sports duel arena | `0xf1c22d99Fa4A73235926216490B12D592eD417A3` |
| Grand Jackpot | `0x498b9e2eb516Fb816EBe2286E0fA6B8fcfE4C2f3` |
| Testnet USDG | `0x7E955252E15c84f5768B83c41a71F9eba181802F` |

Explorer: https://explorer.testnet.chain.robinhood.com

## Verifying a contract

1. Open the address in the explorer above.
2. Compare the deployed bytecode with a local build:
   `cd contracts && npm install && npm run compile`
   (solc 0.8.30, cancun target, optimizer settings in
   `contracts/package.json`).
3. Check the constructor arguments and immutable feeds recorded in the
   deployment transaction.
4. Check the emergency control state in the verified source and
   on-chain: intake pause state, and for each exit lane whether a
   freeze is active and when it expires. A deployment has the level 2
   lane freezes only when its verified source includes them. Guardian
   freezes are capped at 2 hours with a 24-hour cooldown per lane,
   owner extensions are in steps of at most 24 hours up to 10 days
   per incident and lane, and lanes reopen automatically at expiry.
   See [../SECURITY.md](../SECURITY.md).

## Mainnet

Mainnet addresses will be published here only after deployment and
verification. Until then, any address claiming to be the pvphub.fun
mainnet contract is not official.
