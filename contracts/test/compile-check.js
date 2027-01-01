"use strict";

// Production compile check: solc 0.8.30, optimizer runs 1, viaIR, cancun.
// viaIR is required: the arena exceeds the 24576 byte deployed
// size limit under the legacy pipeline.
// Fails on any error or warning so CI catches compiler drift.
// The arena test suite compiles for shanghai instead because the
// local EVM cannot execute cancun opcodes; this script covers the
// exact production settings.

const fs = require("node:fs");
const path = require("node:path");
const solc = require("solc");

const dir = path.join(__dirname, "..");
const sources = {};
for (const name of ["PvPArena.sol", "PvPJackpot.sol", "MockUSDC.sol", "MockPriceFeed.sol", "TestnetReportForwarder.sol"]) {
  sources[name] = { content: fs.readFileSync(path.join(dir, name), "utf8") };
}
const input = {
  language: "Solidity",
  sources,
  settings: {
    optimizer: { enabled: true, runs: 1 },
    viaIR: true,
    evmVersion: "cancun",
    outputSelection: { "*": { "*": ["abi", "evm.deployedBytecode.object"] } },
  },
};
const output = JSON.parse(solc.compile(JSON.stringify(input)));
const problems = output.errors || [];
for (const problem of problems) console.error(problem.formattedMessage);
if (problems.length > 0) process.exit(1);
for (const [file, name] of [["PvPArena.sol", "PvPArena"], ["PvPJackpot.sol", "PvPJackpot"]]) {
  const size = output.contracts[file][name].evm.deployedBytecode.object.length / 2;
  console.log(`${name} compiles clean (solc 0.8.30, viaIR, cancun), deployed size ${size} bytes.`);
  if (size > 24576) {
    console.error("Deployed size exceeds the 24576 byte contract limit.");
    process.exit(1);
  }
}
