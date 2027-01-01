"use strict";

// Testnet bundle deployment: two PvPArena instances (crypto duels
// and sports duels keep separate question numbering) plus one
// PvPJackpot, all starting paused, plus the rehearsal report
// forwarder the sports arena requires.
//
// Default mode is a local dry run: it compiles the contracts,
// deploys the whole bundle to an in-process local chain with mock
// feeds and a mock stake token, verifies every role, feed, cap and
// paused flag on-chain, and prints the deployment manifest. It
// never connects to a network and never reads a key.
//
// Execute mode deploys the same bundle to Robinhood Chain Testnet
// only (chain id 46630). It refuses every other chain, including
// mainnet. It does not unpause anything and does not switch the
// site or the bot: cutover is a separate, reviewed step after the
// manifest is verified. The deployer key is read from a key file
// named by DEPLOYER_KEY_FILE, never from the command line.
//
// Usage:
//   node contracts/deploy-testnet-bundle.js [--config config.json]
//   DEPLOYER_KEY_FILE=/path/to/key.json \
//     node contracts/deploy-testnet-bundle.js --execute \
//       --config config.json [--manifest manifest.json]
//
// Config fields (see testnet-bundle-config.example.json):
//   chainId, rpcUrl, owner, treasury, guardian, publisher,
//   sportsWorkflowId, sportsWorkflowOwner, sportsWorkflowName,
//   stakeToken, arenaFeeds {BTC,ETH,SOL,HYPE,BNB},
//   jackpotFeeds [BTC,ETH,GOLD,SPX,TSLA,ANT,SPCX],
//   maxEntryStakeUsd, arenaTotalExposureCapUsd,
//   jackpotMaxTicketTierUsd, jackpotTotalExposureCapUsd
//   (each total exposure cap is "unlimited" or a positive whole
//   dollar amount; "unlimited" deploys type(uint256).max because
//   the contracts have no disable sentinel and reject zero),
//   jackpotFirstDayStart (UTC midnight, in the future)

const fs = require("node:fs");
const path = require("node:path");

const TESTNET_CHAIN_ID = 46630;
const ZERO = "0x0000000000000000000000000000000000000000";
const ARENA_SYMBOLS = ["BTC", "ETH", "SOL", "HYPE", "BNB"];
const JACKPOT_SYMBOLS = ["BTC", "ETH", "GOLD", "SPX", "TSLA", "ANT", "SPCX"];
const TIERS_USD = [1, 5, 10, 100, 1000];
const UNLIMITED_TOTAL_EXPOSURE_CAP = "unlimited";
// The contracts always enforce totalObligations <= totalExposureCap
// and reject a zero cap, so there is no true off switch. The
// maximum uint256 is the effectively unlimited value: obligations
// are bounded by tokens actually transferred into the contract,
// far below this ceiling, so entry is never rejected for total
// exposure. Per-duel and per-ticket tier caps stay separate.
const MAX_UINT256 = ((1n << 256n) - 1n).toString();

function isAddress(value) {
  return typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value) &&
    value.toLowerCase() !== ZERO;
}

function validateConfig(config, nowSeconds) {
  const errors = [];
  const fail = (message) => errors.push(message);
  if (!config || typeof config !== "object") return ["config must be a JSON object"];

  if (config.chainId !== TESTNET_CHAIN_ID) {
    fail("chainId must be " + TESTNET_CHAIN_ID +
      " (Robinhood Chain Testnet); this script never deploys elsewhere");
  }

  // Owner and treasury may be the same founder wallet. Every
  // other role pair must be different wallets: guardian, publisher
  // and workflow owner may not overlap each other or the
  // owner/treasury wallet. The arena and jackpot constructors
  // enforce the same rule; checking here fails before gas is spent.
  const roles = {
    owner: config.owner,
    treasury: config.treasury,
    guardian: config.guardian,
    publisher: config.publisher,
    sportsWorkflowOwner: config.sportsWorkflowOwner,
  };
  for (const [name, value] of Object.entries(roles)) {
    if (!isAddress(value)) fail(name + " must be a non-zero address");
  }
  const roleEntries = Object.entries(roles).filter(([, v]) => isAddress(v));
  for (let i = 0; i < roleEntries.length; i++) {
    for (let j = i + 1; j < roleEntries.length; j++) {
      const ownerTreasuryPair =
        (roleEntries[i][0] === "owner" && roleEntries[j][0] === "treasury") ||
        (roleEntries[i][0] === "treasury" && roleEntries[j][0] === "owner");
      if (!ownerTreasuryPair &&
          roleEntries[i][1].toLowerCase() === roleEntries[j][1].toLowerCase()) {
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

  const arenaFeeds = config.arenaFeeds || {};
  const arenaFeedAddresses = [];
  for (const symbol of ARENA_SYMBOLS) {
    if (!isAddress(arenaFeeds[symbol])) {
      fail("arenaFeeds." + symbol + " must be a non-zero address");
    } else {
      arenaFeedAddresses.push(arenaFeeds[symbol].toLowerCase());
    }
  }
  if (new Set(arenaFeedAddresses).size !== arenaFeedAddresses.length) {
    fail("arena feeds must be five different contracts");
  }
  for (const symbol of Object.keys(arenaFeeds)) {
    if (!ARENA_SYMBOLS.includes(symbol)) fail("unknown arenaFeeds symbol: " + symbol);
  }

  const jackpotFeeds = Array.isArray(config.jackpotFeeds) ? config.jackpotFeeds : [];
  if (jackpotFeeds.length !== JACKPOT_SYMBOLS.length) {
    fail("jackpotFeeds must list exactly seven feeds in order " +
      JACKPOT_SYMBOLS.join(","));
  }
  const jackpotFeedAddresses = [];
  jackpotFeeds.forEach((feed, index) => {
    if (!isAddress(feed)) fail("jackpotFeeds[" + index + "] must be a non-zero address");
    else jackpotFeedAddresses.push(feed.toLowerCase());
  });
  if (new Set(jackpotFeedAddresses).size !== jackpotFeedAddresses.length) {
    fail("jackpot feeds must be seven different contracts");
  }
  // BTC and ETH are the same feed in both contracts; every other
  // jackpot feed must be its own contract, never an arena feed
  // reused for a different symbol.
  if (isAddress(arenaFeeds.BTC) && isAddress(jackpotFeeds[0]) &&
      arenaFeeds.BTC.toLowerCase() !== jackpotFeeds[0].toLowerCase()) {
    fail("arenaFeeds.BTC and jackpotFeeds[0] must be the same BTC feed");
  }
  if (isAddress(arenaFeeds.ETH) && isAddress(jackpotFeeds[1]) &&
      arenaFeeds.ETH.toLowerCase() !== jackpotFeeds[1].toLowerCase()) {
    fail("arenaFeeds.ETH and jackpotFeeds[1] must be the same ETH feed");
  }
  const arenaFeedSet = new Set(arenaFeedAddresses);
  jackpotFeedAddresses.forEach((feed, index) => {
    if (index > 1 && arenaFeedSet.has(feed)) {
      fail("jackpotFeeds[" + index + "] reuses an arena feed for a different symbol");
    }
  });
  for (const feed of [...arenaFeedAddresses, ...jackpotFeedAddresses]) {
    if (isAddress(config.stakeToken) && feed === config.stakeToken.toLowerCase()) {
      fail("a feed address must not be the stake token");
    }
    for (const [name, value] of roleEntries) {
      if (feed === value.toLowerCase()) {
        fail("a feed address must not be the " + name + " wallet");
      }
    }
  }

  if (!/^0x[0-9a-fA-F]{64}$/.test(config.sportsWorkflowId || "") ||
      /^0x0+$/.test(config.sportsWorkflowId)) {
    fail("sportsWorkflowId must be a non-zero 32 byte value");
  }
  if (!/^0x[0-9a-fA-F]{20}$/.test(config.sportsWorkflowName || "") ||
      /^0x0+$/.test(config.sportsWorkflowName)) {
    fail("sportsWorkflowName must be a non-zero 10 byte value");
  }

  for (const field of ["maxEntryStakeUsd", "jackpotMaxTicketTierUsd"]) {
    if (!TIERS_USD.includes(config[field])) {
      fail(field + " must be one of the stake tiers " + TIERS_USD.join("/"));
    }
  }
  for (const field of ["arenaTotalExposureCapUsd", "jackpotTotalExposureCapUsd"]) {
    if (config[field] !== UNLIMITED_TOTAL_EXPOSURE_CAP &&
        (!Number.isInteger(config[field]) || config[field] <= 0)) {
      fail(field + " must be \"unlimited\" or a positive whole dollar amount");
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

  const firstDay = config.jackpotFirstDayStart;
  if (!Number.isInteger(firstDay) || firstDay % 86400 !== 0) {
    fail("jackpotFirstDayStart must be a UTC midnight unix timestamp");
  } else if (typeof nowSeconds === "number" && firstDay + 86400 <= nowSeconds) {
    // The constructor accepts a first day that started earlier
    // today, but then the first pool would already be part spent.
    // Require the first day to still be ahead, or today with its
    // entry window intact, and let the cutover checklist decide.
    fail("jackpotFirstDayStart is in the past; pick the next UTC midnight");
  }

  const knownFields = new Set([
    "chainId", "rpcUrl", "owner", "treasury", "guardian", "publisher",
    "sportsWorkflowId", "sportsWorkflowOwner", "sportsWorkflowName",
    "stakeToken", "arenaFeeds", "jackpotFeeds", "maxEntryStakeUsd",
    "arenaTotalExposureCapUsd", "jackpotMaxTicketTierUsd",
    "jackpotTotalExposureCapUsd", "jackpotFirstDayStart",
  ]);
  for (const field of Object.keys(config)) {
    if (!knownFields.has(field)) fail("unknown config field: " + field);
  }

  return errors;
}

function compileContracts() {
  const solc = require("solc");
  const dir = __dirname;
  const files = [
    "PvPArena.sol", "PvPJackpot.sol", "MockUSDC.sol",
    "MockPriceFeed.sol", "TestnetReportForwarder.sol",
  ];
  const sources = {};
  for (const name of files) {
    sources[name] = { content: fs.readFileSync(path.join(dir, name), "utf8") };
  }
  const input = {
    language: "Solidity",
    sources,
    settings: {
      optimizer: { enabled: true, runs: 200 },
      viaIR: true,
      // Shanghai for the local dry run EVM; the production compile
      // check covers cancun. Execute mode uses the same artifacts
      // the dry run verified, so what was rehearsed is deployed.
      evmVersion: "shanghai",
      outputSelection: {
        "*": { "*": ["abi", "evm.bytecode.object", "evm.deployedBytecode.object"] },
      },
    },
  };
  const output = JSON.parse(solc.compile(JSON.stringify(input)));
  const problems = (output.errors || []).filter((e) => e.severity === "error");
  if (problems.length > 0) {
    throw new Error("compile failed:\n" +
      problems.map((p) => p.formattedMessage).join("\n"));
  }
  const pick = (file, name) => output.contracts[file][name];
  return {
    arena: pick("PvPArena.sol", "PvPArena"),
    jackpot: pick("PvPJackpot.sol", "PvPJackpot"),
    mockToken: pick("MockUSDC.sol", "MockUSDC"),
    mockFeed: pick("MockPriceFeed.sol", "MockPriceFeed"),
    forwarder: pick("TestnetReportForwarder.sol", "TestnetReportForwarder"),
  };
}

const usd = (n) => String(n * 1000000);
const totalExposureCap = (value) =>
  value === UNLIMITED_TOTAL_EXPOSURE_CAP ? MAX_UINT256 : usd(value);

function arenaConfig(config, forwarderAddress) {
  return {
    owner: config.owner,
    questionCreator: config.publisher,
    stakeToken: config.stakeToken,
    treasury: config.treasury,
    maxEntryStake: usd(config.maxEntryStakeUsd),
    btcFeed: config.arenaFeeds.BTC,
    ethFeed: config.arenaFeeds.ETH,
    solFeed: config.arenaFeeds.SOL,
    hypeFeed: config.arenaFeeds.HYPE,
    bnbFeed: config.arenaFeeds.BNB,
    sportsForwarder: forwarderAddress,
    sportsWorkflowId: config.sportsWorkflowId,
    sportsWorkflowOwner: config.sportsWorkflowOwner,
    sportsWorkflowName: config.sportsWorkflowName,
    totalExposureCap: totalExposureCap(config.arenaTotalExposureCapUsd),
    guardian: config.guardian,
  };
}

async function deployBundle(ethers, signer, config, artifacts) {
  const deploy = async (artifact, args) => {
    const factory = new ethers.ContractFactory(
      artifact.abi, artifact.evm.bytecode.object, signer);
    const contract = await factory.deploy(...args);
    await contract.deployed();
    return contract;
  };

  // The forwarder must exist before either arena: its address is
  // immutable in the arena constructor. The reporter is the bot
  // publisher wallet on testnet; it can deliver reports but holds
  // no fund powers in any contract.
  const forwarder = await deploy(artifacts.forwarder, [config.publisher]);
  const arenaArgs = arenaConfig(config, forwarder.address);
  const cryptoArena = await deploy(artifacts.arena, [arenaArgs]);
  const sportsArena = await deploy(artifacts.arena, [arenaArgs]);
  const jackpot = await deploy(artifacts.jackpot, [
    config.owner,
    config.treasury,
    config.guardian,
    config.stakeToken,
    config.jackpotFeeds,
    config.jackpotFirstDayStart,
    usd(config.jackpotMaxTicketTierUsd),
    totalExposureCap(config.jackpotTotalExposureCapUsd),
  ]);

  return { forwarder, cryptoArena, sportsArena, jackpot };
}

async function verifyBundle(ethers, bundle, config) {
  const problems = [];
  const check = (label, actual, expected) => {
    if (String(actual).toLowerCase() !== String(expected).toLowerCase()) {
      problems.push(label + ": expected " + expected + ", got " + actual);
    }
  };

  check("forwarder reporter", await bundle.forwarder.reporter(), config.publisher);

  for (const [label, arena] of [
    ["cryptoArena", bundle.cryptoArena],
    ["sportsArena", bundle.sportsArena],
  ]) {
    check(label + " owner", await arena.owner(), config.owner);
    check(label + " treasury", await arena.treasury(), config.treasury);
    check(label + " guardian", await arena.guardian(), config.guardian);
    check(label + " stakeToken", await arena.stakeToken(), config.stakeToken);
    check(label + " paused", await arena.paused(), true);
    check(label + " maxEntryStake", await arena.maxEntryStake(),
      usd(config.maxEntryStakeUsd));
    check(label + " totalExposureCap", await arena.totalExposureCap(),
      totalExposureCap(config.arenaTotalExposureCapUsd));
    check(label + " sportsForwarder", await arena.sportsForwarder(),
      bundle.forwarder.address);
    check(label + " sportsWorkflowOwner", await arena.sportsWorkflowOwner(),
      config.sportsWorkflowOwner);
    check(label + " publisher authorized",
      await arena.questionCreators(config.publisher), true);
    for (const symbol of ARENA_SYMBOLS) {
      check(label + " feed " + symbol, await arena.priceFeedFor(symbol),
        config.arenaFeeds[symbol]);
    }
    check(label + " nextQuestionId", await arena.nextQuestionId(), 1);
    check(label + " nextDuelId", await arena.nextDuelId(), 1);
  }

  const jackpot = bundle.jackpot;
  check("jackpot owner", await jackpot.owner(), config.owner);
  check("jackpot treasury", await jackpot.treasury(), config.treasury);
  check("jackpot guardian", await jackpot.guardian(), config.guardian);
  check("jackpot stakeToken", await jackpot.stakeToken(), config.stakeToken);
  check("jackpot paused", await jackpot.paused(), true);
  check("jackpot firstDayStart", await jackpot.firstDayStart(),
    config.jackpotFirstDayStart);
  check("jackpot maxTicketTier", await jackpot.maxTicketTier(),
    usd(config.jackpotMaxTicketTierUsd));
  check("jackpot totalExposureCap", await jackpot.totalExposureCap(),
    totalExposureCap(config.jackpotTotalExposureCapUsd));
  for (let i = 0; i < JACKPOT_SYMBOLS.length; i++) {
    check("jackpot feed " + JACKPOT_SYMBOLS[i], await jackpot.feedFor(i),
      config.jackpotFeeds[i]);
  }

  // Stake token and feeds must be live contracts with the decimals
  // the tiers assume; the constructors already enforce this, and
  // reading them back proves the deployed config, not the file.
  const provider = bundle.jackpot.provider;
  const token = new ethers.Contract(config.stakeToken,
    ["function decimals() view returns (uint8)"], provider);
  check("stakeToken decimals", await token.decimals(), 6);
  const feedAddresses = [
    ...ARENA_SYMBOLS.map((s) => config.arenaFeeds[s]),
    ...config.jackpotFeeds.slice(2),
  ];
  for (const feedAddress of feedAddresses) {
    const feed = new ethers.Contract(feedAddress,
      ["function decimals() view returns (uint8)"], provider);
    check("feed decimals " + feedAddress, await feed.decimals(), 8);
    const code = await provider.getCode(feedAddress);
    if (!code || code === "0x") problems.push("feed has no code: " + feedAddress);
  }

  return problems;
}

function manifest(config, bundle, dryRun) {
  return {
    dryRun: Boolean(dryRun),
    chainId: config.chainId,
    deployedAt: new Date().toISOString(),
    contracts: {
      reportForwarder: bundle.forwarder.address,
      cryptoArena: bundle.cryptoArena.address,
      sportsArena: bundle.sportsArena.address,
      jackpot: bundle.jackpot.address,
    },
    roles: {
      owner: config.owner,
      treasury: config.treasury,
      guardian: config.guardian,
      publisher: config.publisher,
      sportsWorkflowOwner: config.sportsWorkflowOwner,
    },
    stakeToken: config.stakeToken,
    arenaFeeds: config.arenaFeeds,
    jackpotFeeds: config.jackpotFeeds,
    caps: {
      maxEntryStakeUsd: config.maxEntryStakeUsd,
      arenaTotalExposureCap: config.arenaTotalExposureCapUsd,
      arenaTotalExposureCapBaseUnits:
        totalExposureCap(config.arenaTotalExposureCapUsd),
      jackpotMaxTicketTierUsd: config.jackpotMaxTicketTierUsd,
      jackpotTotalExposureCap: config.jackpotTotalExposureCapUsd,
      jackpotTotalExposureCapBaseUnits:
        totalExposureCap(config.jackpotTotalExposureCapUsd),
    },
    jackpotFirstDayStart: config.jackpotFirstDayStart,
    startsPaused: true,
    nextSteps: [
      "Verify this manifest against the explorer before any switch.",
      "Point the bot and site at the new addresses in one change.",
      "Owner unpauses each contract only after the switch verifies.",
    ],
  };
}

async function dryRun(config) {
  const ethers = require("ethers");
  const ganache = require("ganache");
  const artifacts = compileContracts();
  const provider = new ethers.providers.Web3Provider(ganache.provider({
    logging: { quiet: true },
    chain: { chainId: TESTNET_CHAIN_ID },
  }));
  const accounts = await provider.listAccounts();
  const signer = provider.getSigner(accounts[0]);

  // Local stand-ins for the stake token and the ten symbol feeds,
  // so the dry run exercises the exact constructor checks the
  // testnet deployment will hit. Roles come from the config when
  // given, otherwise from local accounts.
  const deploy = async (artifact, args) => {
    const factory = new ethers.ContractFactory(
      artifact.abi, artifact.evm.bytecode.object, signer);
    const contract = await factory.deploy(...args);
    await contract.deployed();
    return contract;
  };
  const token = await deploy(artifacts.mockToken, []);
  const feeds = {};
  for (const symbol of [...ARENA_SYMBOLS, "GOLD", "SPX", "TSLA", "ANT", "SPCX"]) {
    feeds[symbol] = (await deploy(artifacts.mockFeed, [8])).address;
  }

  const local = Object.assign({}, config, {
    chainId: TESTNET_CHAIN_ID,
    owner: config.owner || accounts[1],
    // Default dry run exercises the permitted owner = treasury
    // founder wallet unless a distinct treasury is configured.
    treasury: config.treasury || config.owner || accounts[1],
    guardian: config.guardian || accounts[3],
    publisher: config.publisher || accounts[4],
    sportsWorkflowOwner: config.sportsWorkflowOwner || accounts[5],
    sportsWorkflowId: config.sportsWorkflowId ||
      "0x" + "11".repeat(32),
    sportsWorkflowName: config.sportsWorkflowName || "0x00000000707670687562",
    stakeToken: token.address,
    arenaFeeds: {
      BTC: feeds.BTC, ETH: feeds.ETH, SOL: feeds.SOL,
      HYPE: feeds.HYPE, BNB: feeds.BNB,
    },
    jackpotFeeds: JACKPOT_SYMBOLS.map((s) => feeds[s]),
    maxEntryStakeUsd: config.maxEntryStakeUsd || 1000,
    arenaTotalExposureCapUsd: config.arenaTotalExposureCapUsd ?? UNLIMITED_TOTAL_EXPOSURE_CAP,
    jackpotMaxTicketTierUsd: config.jackpotMaxTicketTierUsd || 1000,
    jackpotTotalExposureCapUsd: config.jackpotTotalExposureCapUsd ?? UNLIMITED_TOTAL_EXPOSURE_CAP,
    jackpotFirstDayStart: config.jackpotFirstDayStart ||
      (Math.floor(Date.now() / 86400000) + 1) * 86400,
  });

  const errors = validateConfig(local, Math.floor(Date.now() / 1000));
  if (errors.length > 0) {
    throw new Error("dry-run config invalid:\n- " + errors.join("\n- "));
  }

  const bundle = await deployBundle(ethers, signer, local, artifacts);
  const problems = await verifyBundle(ethers, bundle, local);
  if (problems.length > 0) {
    throw new Error("dry-run verification failed:\n- " + problems.join("\n- "));
  }
  return manifest(local, bundle, true);
}

async function execute(config) {
  const ethers = require("ethers");
  const errors = validateConfig(config, Math.floor(Date.now() / 1000));
  if (errors.length > 0) {
    throw new Error("config is NOT ready:\n- " + errors.join("\n- "));
  }
  const keyFile = process.env.DEPLOYER_KEY_FILE;
  if (!keyFile) {
    throw new Error("DEPLOYER_KEY_FILE must name the deployer key file");
  }
  const rpcUrl = config.rpcUrl || "https://rpc.testnet.chain.robinhood.com";
  const provider = new ethers.providers.JsonRpcProvider(rpcUrl, {
    chainId: TESTNET_CHAIN_ID, name: "robinhood-testnet",
  });
  const network = await provider.getNetwork();
  if (network.chainId !== TESTNET_CHAIN_ID) {
    throw new Error("refusing to deploy: RPC chain id is " +
      network.chainId + ", expected " + TESTNET_CHAIN_ID);
  }
  const key = JSON.parse(fs.readFileSync(keyFile, "utf8"));
  const signer = new ethers.Wallet(key.privateKey, provider);
  if (key.address &&
      String(key.address).toLowerCase() !== signer.address.toLowerCase()) {
    throw new Error("deployer key file address does not match its key");
  }
  const balance = await signer.getBalance();
  if (balance.isZero()) {
    throw new Error("deployer wallet has no testnet gas: " + signer.address);
  }

  const artifacts = compileContracts();
  const bundle = await deployBundle(ethers, signer, config, artifacts);
  const problems = await verifyBundle(ethers, bundle, config);
  if (problems.length > 0) {
    throw new Error("deployed but verification failed; do not switch " +
      "the site or bot:\n- " + problems.join("\n- "));
  }
  return manifest(config, bundle, false);
}

async function main(argv) {
  const args = argv.slice(2);
  const valueOf = (flag) => {
    const index = args.indexOf(flag);
    return index >= 0 ? args[index + 1] : null;
  };
  const configPath = valueOf("--config");
  const config = configPath
    ? JSON.parse(fs.readFileSync(configPath, "utf8")) : {};

  if (args.includes("--execute")) {
    if (!configPath) {
      console.error("Usage: DEPLOYER_KEY_FILE=key.json node " +
        "contracts/deploy-testnet-bundle.js --execute --config config.json");
      process.exit(2);
    }
    const result = await execute(config);
    const manifestPath = valueOf("--manifest");
    if (manifestPath) {
      fs.writeFileSync(manifestPath, JSON.stringify(result, null, 2) + "\n");
    }
    console.log(JSON.stringify(result, null, 2));
    console.log("Deployed paused on testnet. Nothing was unpaused " +
      "and the site and bot were not switched.");
    return;
  }

  const result = await dryRun(config);
  console.log(JSON.stringify(result, null, 2));
  console.log("Dry run only. Nothing was deployed on any network, " +
    "signed or spent.");
}

if (require.main === module) {
  main(process.argv).catch((error) => {
    console.error(String((error && error.message) || error));
    process.exit(1);
  });
}

module.exports = {
  validateConfig, dryRun, TESTNET_CHAIN_ID,
  UNLIMITED_TOTAL_EXPOSURE_CAP, MAX_UINT256, totalExposureCap,
};
