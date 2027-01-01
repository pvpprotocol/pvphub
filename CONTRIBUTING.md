# Contributing

Thanks for your interest in pvphub.fun. The project is in testnet
rehearsal and is not open for real-money play.

## Before you start

- Read [README.md](README.md), [WHITEPAPER.md](WHITEPAPER.md) and
  [SECURITY.md](SECURITY.md).
- Game rules and payout economics are defined by the whitepaper. Do not
  change them in a pull request without prior agreement in an issue.
- Never commit private keys, seed phrases, tokens or personal data.

## Development

This public repository contains the contracts, contract tests,
whitepaper and project documentation. Use Node.js 20.

```bash
cd contracts && npm install && npm run compile && npm test
```

## Pull requests

- Keep each pull request focused on one change.
- Describe what changed, why, and how it was tested.
- Contract changes need tests covering the new behavior and the money
  paths it touches.
- All CI checks must pass before merge.

## Security issues

Do not open a public issue for a vulnerability. Follow
[SECURITY.md](SECURITY.md) instead.
