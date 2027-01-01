"use strict";

// Mainnet deployment dry run only.
//
// This script never reads a private key, never connects to a network
// and never sends a transaction. It validates a deployment config
// file and prints the constructor arguments that a future, separate
// deployment step would use. Passing --execute is refused on
// purpose: executing a mainnet deployment needs its own reviewed
// change, funded multisig signers and a deployment-day checklist
// sign-off. The live testnet deployment,
// bot and site defaults are not touched by this script.
//
// Usage:
//   node contracts/deploy-mainnet-dry-run.js path/to/config.json

const fs = require("node:fs");

const ZERO = "0x0000000000000000000000000000000000000000";
const TESTNET_CHAIN_IDS = new Set([46630, 84532]);
// Only the two planned launch chains, with the exact network name
// for each. Any other chain or a mismatched name is rejected, so a
// config copied from another network can never pass by accident.
const MAINNET_NETWORKS = { 4663: "robinhood-mainnet", 8453: "base-mainnet" };
const SOFT_LAUNCH_MAX_TIER_USD = 5;
const SOFT_LAUNCH_MAX_TOTAL_CAP_USD = 5000;

function isAddress(value) {
  return typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value) &&
    value.toLowerCase() !== ZERO;
}

function validateConfig(config, nowSeconds) {
  const errors = [];
  const fail = (message) => errors.push(message);
  if (!config || typeof config !== "object") return ["config must be a JSON object"];

  if (!Number.isInteger(config.chainId) || config.chainId <= 0) {
    fail("chainId must be a positive integer");
  } else if (TESTNET_CHAIN_IDS.has(config.chainId)) {
    fail("chainId is a testnet chain; this validator is for a future mainnet config only");
  } else if (!MAINNET_NETWORKS[config.chainId]) {
    fail("chainId must be a planned launch chain: 4663 or 8453");
  } else if (config.network !== MAINNET_NETWORKS[config.chainId]) {
    fail("network must be " + MAINNET_NETWORKS[config.chainId] +
      " for chainId " + config.chainId);
  }

  const roles = {
    ownerMultisig: config.ownerMultisig,
    treasury: config.treasury,
    guardian: config.guardian,
    publisher: config.publisher,
    priceKey: config.priceKey,
    sportsForwarder: config.sportsForwarder,
  };
  for (const [name, value] of Object.entries(roles)) {
    if (!isAddress(value)) fail(name + " must be a non-zero address");
  }
  const roleEntries = Object.entries(roles).filter(([, v]) => isAddress(v));
  for (let i = 0; i < roleEntries.length; i++) {
    for (let j = i + 1; j < roleEntries.length; j++) {
      if (roleEntries[i][1].toLowerCase() === roleEntries[j][1].toLowerCase()) {
        fail("roles must be separate wallets: " + roleEntries[i][0] +
          " and " + roleEntries[j][0] + " are the same address");
      }
    }
  }

  if (!isAddress(config.stakeToken)) fail("stakeToken must be a non-zero address");
  if (isAddress(config.stakeToken)) {
    for (const [name, value] of roleEntries) {
      if (config.stakeToken.toLowerCase() === value.toLowerCase()) {
        fail("stakeToken must not be the " + name + " wallet");
      }
    }
  }

  for (const field of ["maxEntryStakeUsd", "jackpotMaxTicketTierUsd"]) {
    if (config[field] !== 1 && config[field] !== SOFT_LAUNCH_MAX_TIER_USD) {
      fail(field + " must be 1 or 5 for the soft launch");
    }
  }
  for (const field of ["arenaTotalExposureCapUsd", "jackpotTotalExposureCapUsd"]) {
    const value = config[field];
    if (!Number.isInteger(value) || value <= 0 || value > SOFT_LAUNCH_MAX_TOTAL_CAP_USD) {
      fail(field + " must be a whole dollar amount from 1 to " +
        SOFT_LAUNCH_MAX_TOTAL_CAP_USD + " for the soft launch");
    }
  }
  if (Number.isInteger(config.arenaTotalExposureCapUsd) &&
      config.arenaTotalExposureCapUsd < 2 * (config.maxEntryStakeUsd || 0)) {
    fail("arenaTotalExposureCapUsd must cover at least one matched duel");
  }
  if (Number.isInteger(config.jackpotTotalExposureCapUsd) &&
      config.jackpotTotalExposureCapUsd < (config.jackpotMaxTicketTierUsd || 0)) {
    fail("jackpotTotalExposureCapUsd must cover at least one ticket");
  }

  const arenaFeeds = config.arenaFeeds || {};
  const arenaSymbols = ["BTC", "ETH", "SOL", "HYPE", "BNB"];
  const feedAddresses = [];
  for (const symbol of arenaSymbols) {
    if (!isAddress(arenaFeeds[symbol])) fail("arenaFeeds." + symbol + " must be a non-zero address");
    else feedAddresses.push(arenaFeeds[symbol].toLowerCase());
  }
  if (new Set(feedAddresses).size !== feedAddresses.length) {
    fail("arena feeds must be five different contracts");
  }
  for (const symbol of Object.keys(arenaFeeds)) {
    if (!arenaSymbols.includes(symbol)) {
      fail("unknown arenaFeeds symbol: " + symbol);
    }
  }

  const jackpotFeeds = Array.isArray(config.jackpotFeeds) ? config.jackpotFeeds : [];
  if (jackpotFeeds.length !== 7) fail("jackpotFeeds must list exactly seven feeds");
  const jackpotFeedAddresses = [];
  jackpotFeeds.forEach((feed, index) => {
    if (!isAddress(feed)) fail("jackpotFeeds[" + index + "] must be a non-zero address");
    else jackpotFeedAddresses.push(feed.toLowerCase());
  });
  if (new Set(jackpotFeedAddresses).size !== jackpotFeedAddresses.length) {
    fail("jackpot feeds must be seven different contracts");
  }

  if (isAddress(arenaFeeds.BTC) && isAddress(jackpotFeeds[0]) &&
      arenaFeeds.BTC.toLowerCase() !== jackpotFeeds[0].toLowerCase()) {
    fail("arenaFeeds.BTC and jackpotFeeds[0] must be the same BTC feed");
  }
  if (isAddress(arenaFeeds.ETH) && isAddress(jackpotFeeds[1]) &&
      arenaFeeds.ETH.toLowerCase() !== jackpotFeeds[1].toLowerCase()) {
    fail("arenaFeeds.ETH and jackpotFeeds[1] must be the same ETH feed");
  }
  // The only feed addresses shared between the two contracts may
  // be the BTC and ETH pairs above. Any other reuse would settle
  // one symbol from another symbol feed by config mistake.
  const arenaFeedSet = new Set(feedAddresses);
  jackpotFeedAddresses.forEach((feed, index) => {
    if (index > 1 && arenaFeedSet.has(feed)) {
      fail("jackpotFeeds[" + index + "] reuses an arena feed for a different symbol");
    }
  });
  if (isAddress(config.sportsWorkflowOwner)) {
    for (const [name, value] of roleEntries) {
      if (config.sportsWorkflowOwner.toLowerCase() === value.toLowerCase()) {
        fail("sportsWorkflowOwner must not be the " + name + " wallet");
      }
    }
    if (isAddress(config.stakeToken) &&
        config.sportsWorkflowOwner.toLowerCase() === config.stakeToken.toLowerCase()) {
      fail("sportsWorkflowOwner must not be the stake token");
    }
    for (const feed of [...feedAddresses, ...jackpotFeedAddresses]) {
      if (feed === config.sportsWorkflowOwner.toLowerCase()) {
        fail("sportsWorkflowOwner must not be a feed address");
      }
    }
  }

  for (const feed of [...feedAddresses, ...jackpotFeedAddresses]) {
    if (isAddress(config.stakeToken) && feed === config.stakeToken.toLowerCase()) {
      fail("a feed address must not be the stake token");
    }
    for (const [name, value] of roleEntries) {
      if (feed === value.toLowerCase()) fail("a feed address must not be the " + name + " wallet");
    }
  }

  if (!/^0x[0-9a-fA-F]{64}$/.test(config.sportsWorkflowId || "") ||
      /^0x0+$/.test(config.sportsWorkflowId)) {
    fail("sportsWorkflowId must be a non-zero 32 byte value");
  }
  if (!isAddress(config.sportsWorkflowOwner)) {
    fail("sportsWorkflowOwner must be a non-zero address");
  }
  if (!/^0x[0-9a-fA-F]{20}$/.test(config.sportsWorkflowName || "") ||
      /^0x0+$/.test(config.sportsWorkflowName)) {
    fail("sportsWorkflowName must be a non-zero 10 byte value");
  }

  const firstDay = config.jackpotFirstDayStart;
  if (!Number.isInteger(firstDay) || firstDay % 86400 !== 0) {
    fail("jackpotFirstDayStart must be a UTC midnight unix timestamp");
  } else if (typeof nowSeconds === "number" && firstDay <= nowSeconds) {
    fail("jackpotFirstDayStart must be a future UTC midnight, " +
      "so the first pool gets its full entry window");
  }

  const knownFields = new Set([
    "network", "chainId", "ownerMultisig", "treasury", "guardian",
    "publisher", "priceKey", "sportsForwarder", "stakeToken",
    "maxEntryStakeUsd", "arenaTotalExposureCapUsd",
    "jackpotMaxTicketTierUsd", "jackpotTotalExposureCapUsd",
    "arenaFeeds", "jackpotFeeds", "sportsWorkflowId",
    "sportsWorkflowOwner", "sportsWorkflowName",
    "jackpotFirstDayStart", "attestations",
  ]);
  for (const field of Object.keys(config)) {
    if (!knownFields.has(field)) fail("unknown config field: " + field);
  }

  const attestations = config.attestations || {};
  for (const field of [
    "ownerIsMultisig",
    "treasuryIsSeparateFromOwner",
    "feedsVerifiedInOfficialDirectory",
    "sportsOracleVerifiedInWriting",
    "externalAuditOrSoftLaunchRiskAccepted",
  ]) {
    if (attestations[field] !== true) fail("attestations." + field + " must be true");
  }

  return errors;
}

function constructorSummary(config) {
  const usd = (n) => String(n * 1000000);
  return {
    dryRunOnly: true,
    network: config.network,
    chainId: config.chainId,
    arena: {
      owner: config.ownerMultisig,
      questionCreator: config.publisher,
      stakeToken: config.stakeToken,
      treasury: config.treasury,
      maxEntryStake: usd(config.maxEntryStakeUsd),
      totalExposureCap: usd(config.arenaTotalExposureCapUsd),
      guardian: config.guardian,
      feeds: config.arenaFeeds,
      sportsForwarder: config.sportsForwarder,
      sportsWorkflowId: config.sportsWorkflowId,
      sportsWorkflowOwner: config.sportsWorkflowOwner,
      sportsWorkflowName: config.sportsWorkflowName,
      startsPaused: true,
    },
    jackpot: {
      owner: config.ownerMultisig,
      treasury: config.treasury,
      guardian: config.guardian,
      stakeToken: config.stakeToken,
      feeds: config.jackpotFeeds,
      firstDayStart: config.jackpotFirstDayStart,
      maxTicketTier: usd(config.jackpotMaxTicketTierUsd),
      totalExposureCap: usd(config.jackpotTotalExposureCapUsd),
      startsPaused: true,
    },
  };
}

function main(argv) {
  if (argv.includes("--execute")) {
    console.error("Refused: this script is dry-run only and cannot deploy or spend funds.");
    process.exit(2);
  }
  const configPath = argv[2];
  if (!configPath) {
    console.error("Usage: node contracts/deploy-mainnet-dry-run.js path/to/config.json");
    process.exit(2);
  }
  const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
  const errors = validateConfig(config, Math.floor(Date.now() / 1000));
  if (errors.length > 0) {
    console.error("Mainnet config is NOT ready:");
    for (const error of errors) console.error("- " + error);
    process.exit(1);
  }
  console.log(JSON.stringify(constructorSummary(config), null, 2));
  console.log("Dry run only. Nothing was deployed, signed or spent.");
}

if (require.main === module) main(process.argv);

module.exports = { validateConfig, constructorSummary };
