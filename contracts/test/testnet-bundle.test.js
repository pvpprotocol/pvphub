"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  validateConfig, dryRun, MAX_UINT256, totalExposureCap,
} = require("../deploy-testnet-bundle.js");

const addr = (n) => "0x" + String(n).padStart(40, "0");
const NOW = Math.floor(Date.UTC(2027, 0, 1, 22, 30) / 1000);

function validConfig() {
  return {
    chainId: 46630,
    owner: addr(1),
    treasury: addr(2),
    guardian: addr(3),
    publisher: addr(4),
    sportsWorkflowId: "0x" + "11".repeat(32),
    sportsWorkflowOwner: addr(5),
    sportsWorkflowName: "0x00000000707670687562",
    stakeToken: addr(6),
    arenaFeeds: { BTC: addr(11), ETH: addr(12), SOL: addr(13), HYPE: addr(14), BNB: addr(15) },
    jackpotFeeds: [addr(11), addr(12), addr(16), addr(17), addr(18), addr(19), addr(20)],
    maxEntryStakeUsd: 1000,
    arenaTotalExposureCapUsd: "unlimited",
    jackpotMaxTicketTierUsd: 1000,
    jackpotTotalExposureCapUsd: "unlimited",
    jackpotFirstDayStart: Math.floor(Date.UTC(2027, 0, 2) / 1000),
  };
}

test("valid testnet bundle config passes", () => {
  assert.deepEqual(validateConfig(validConfig(), NOW), []);
});

test("unlimited total exposure maps to the uint256 maximum", () => {
  assert.equal(MAX_UINT256, ((1n << 256n) - 1n).toString());
  assert.equal(totalExposureCap("unlimited"), MAX_UINT256);
  assert.equal(totalExposureCap(100000), "100000000000");
  assert.deepEqual(validateConfig(validConfig(), NOW), []);
});

test("zero or unknown total exposure cap is refused", () => {
  for (const value of [0, -1, 1.5, "none", null]) {
    const config = validConfig();
    config.arenaTotalExposureCapUsd = value;
    assert.ok(validateConfig(config, NOW)
      .some((e) => e.includes("arenaTotalExposureCapUsd")));
  }
});

test("mainnet chain id is refused", () => {
  const config = validConfig();
  config.chainId = 4663;
  assert.ok(validateConfig(config, NOW).some((e) => e.includes("46630")));
});

test("owner may also be treasury", () => {
  const config = validConfig();
  config.treasury = config.owner;
  assert.deepEqual(validateConfig(config, NOW), []);
});

test("other shared role wallets are refused", () => {
  for (const field of ["guardian", "publisher", "sportsWorkflowOwner"]) {
    const config = validConfig();
    config.treasury = config.owner;
    config[field] = config.owner;
    assert.ok(validateConfig(config, NOW)
      .some((e) => e.includes("roles must be separate")), field);
  }
  const config = validConfig();
  config.publisher = config.guardian;
  assert.ok(validateConfig(config, NOW)
    .some((e) => e.includes("roles must be separate")));
});

test("workflow owner sharing the owner wallet is refused", () => {
  const config = validConfig();
  config.sportsWorkflowOwner = config.owner;
  assert.ok(validateConfig(config, NOW)
    .some((e) => e.includes("roles must be separate")));
});

test("jackpot feed reusing an arena feed is refused", () => {
  const config = validConfig();
  config.jackpotFeeds[2] = config.arenaFeeds.SOL;
  assert.ok(validateConfig(config, NOW)
    .some((e) => e.includes("reuses an arena feed")));
});

test("past jackpot first day is refused", () => {
  const config = validConfig();
  config.jackpotFirstDayStart = Math.floor(Date.UTC(2026, 11, 31) / 1000);
  assert.ok(validateConfig(config, NOW)
    .some((e) => e.includes("jackpotFirstDayStart")));
});

test("local dry run deploys the paused bundle and verifies it", async () => {
  const result = await dryRun({});
  assert.equal(result.dryRun, true);
  assert.equal(result.chainId, 46630);
  assert.equal(result.startsPaused, true);
  assert.equal(result.caps.maxEntryStakeUsd, 1000);
  assert.equal(result.caps.jackpotMaxTicketTierUsd, 1000);
  assert.equal(result.caps.arenaTotalExposureCap, "unlimited");
  assert.equal(result.caps.jackpotTotalExposureCap, "unlimited");
  assert.equal(result.caps.arenaTotalExposureCapBaseUnits, MAX_UINT256);
  assert.equal(result.caps.jackpotTotalExposureCapBaseUnits, MAX_UINT256);
  assert.equal(result.roles.owner, result.roles.treasury);
  assert.notEqual(result.roles.guardian.toLowerCase(), result.roles.owner.toLowerCase());
  assert.notEqual(result.roles.publisher.toLowerCase(), result.roles.owner.toLowerCase());
  assert.notEqual(result.roles.sportsWorkflowOwner.toLowerCase(), result.roles.owner.toLowerCase());
  const addresses = Object.values(result.contracts);
  assert.equal(addresses.length, 4);
  assert.equal(new Set(addresses.map((a) => a.toLowerCase())).size, 4);
  for (const address of addresses) assert.match(address, /^0x[0-9a-fA-F]{40}$/);
});
