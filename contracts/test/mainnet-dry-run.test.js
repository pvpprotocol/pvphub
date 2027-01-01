"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { validateConfig, constructorSummary } = require("../deploy-mainnet-dry-run.js");

const addr = (n) => "0x" + String(n).padStart(40, "0");
const NOW = 1800000000;

function validConfig() {
  return {
    network: "robinhood-mainnet",
    chainId: 4663,
    ownerMultisig: addr(1),
    treasury: addr(2),
    guardian: addr(3),
    publisher: addr(4),
    priceKey: addr(5),
    sportsForwarder: addr(6),
    stakeToken: addr(7),
    maxEntryStakeUsd: 5,
    arenaTotalExposureCapUsd: 500,
    jackpotMaxTicketTierUsd: 5,
    jackpotTotalExposureCapUsd: 500,
    arenaFeeds: { BTC: addr(11), ETH: addr(12), SOL: addr(13), HYPE: addr(14), BNB: addr(15) },
    jackpotFeeds: [addr(11), addr(12), addr(23), addr(24), addr(25), addr(26), addr(27)],
    sportsWorkflowId: "0x" + "ab".repeat(32),
    sportsWorkflowOwner: addr(8),
    sportsWorkflowName: "0x" + "cd".repeat(10),
    jackpotFirstDayStart: Math.ceil(NOW / 86400) * 86400,
    attestations: {
      ownerIsMultisig: true,
      treasuryIsSeparateFromOwner: true,
      feedsVerifiedInOfficialDirectory: true,
      sportsOracleVerifiedInWriting: true,
      externalAuditOrSoftLaunchRiskAccepted: true,
    },
  };
}

test("valid soft launch config passes and starts paused", () => {
  const config = validConfig();
  assert.deepEqual(validateConfig(config, NOW), []);
  const summary = constructorSummary(config);
  assert.equal(summary.dryRunOnly, true);
  assert.equal(summary.arena.maxEntryStake, "5000000");
  assert.equal(summary.arena.totalExposureCap, "500000000");
  assert.equal(summary.arena.startsPaused, true);
  assert.equal(summary.jackpot.maxTicketTier, "5000000");
  assert.equal(summary.jackpot.startsPaused, true);
});

test("testnet chain, shared roles and high tiers are rejected", () => {
  const config = validConfig();
  config.chainId = 46630;
  config.publisher = config.priceKey;
  config.maxEntryStakeUsd = 10;
  config.jackpotTotalExposureCapUsd = 100000;
  config.attestations.ownerIsMultisig = false;
  const errors = validateConfig(config, NOW).join("\n");
  assert.match(errors, /testnet chain/);
  assert.match(errors, /roles must be separate/);
  assert.match(errors, /soft launch/);
  assert.match(errors, /ownerIsMultisig/);
});

test("unknown chain, mismatched network and stray fields are rejected", () => {
  const config = validConfig();
  config.chainId = 1;
  assert.match(validateConfig(config, NOW).join("\n"),
    /planned launch chain/);
  const mismatched = validConfig();
  mismatched.network = "base-mainnet";
  assert.match(validateConfig(mismatched, NOW).join("\n"),
    /network must be robinhood-mainnet/);
  const stray = validConfig();
  stray.privateKey = "never";
  assert.match(validateConfig(stray, NOW).join("\n"),
    /unknown config field: privateKey/);
});

test("stake token, workflow owner and feed consistency are enforced", () => {
  const config = validConfig();
  config.stakeToken = config.treasury;
  config.sportsWorkflowOwner = config.publisher;
  config.jackpotFeeds[0] = addr(99);
  config.jackpotTotalExposureCapUsd = 1;
  const errors = validateConfig(config, NOW).join("\n");
  assert.match(errors, /stakeToken must not be the treasury/);
  assert.match(errors, /sportsWorkflowOwner must not be the publisher/);
  assert.match(errors, /same BTC feed/);
  assert.match(errors, /jackpotTotalExposureCapUsd must cover/);
});

test("first jackpot day must be a future UTC midnight", () => {
  const config = validConfig();
  config.jackpotFirstDayStart = Math.floor(NOW / 86400) * 86400;
  assert.match(validateConfig(config, NOW).join("\n"),
    /future UTC midnight/);
});

test("jackpot feed reusing an arena feed for another symbol is rejected", () => {
  const config = validConfig();
  config.jackpotFeeds[2] = config.arenaFeeds.SOL;
  assert.match(validateConfig(config, NOW).join("\n"),
    /reuses an arena feed for a different symbol/);
});
