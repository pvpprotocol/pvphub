"use strict";

// Emergency lane freeze tests for PvPArena and PvPJackpot.
// Level 1 intake pause stays separate. Level 2 freezes one
// money-moving lane at a time: guardian at most 2 hours with a
// 24 hour cooldown, owner extensions in 24 hour steps to an
// absolute 10 days from the incident start, automatic reopening
// at expiry, no per-user freeze and no recipient changes.

const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const solc = require("solc");
const ganache = require("ganache");
const { ethers } = require("ethers");

const DIR = path.join(__dirname, "..");
const USD = (n) => ethers.BigNumber.from(Math.round(n * 1e6));
const PRICE = (n) => ethers.BigNumber.from(n).mul(ethers.BigNumber.from(10).pow(8));
const ZERO = ethers.constants.AddressZero;
const HOUR = 3600;
const DAY = 86400;
let artifacts;

function compile() {
  const sources = {};
  for (const name of ["PvPArena.sol", "PvPJackpot.sol", "MockUSDC.sol",
    "MockPriceFeed.sol", "test/TestFixtures.sol"]) {
    sources[name] = { content: fs.readFileSync(path.join(DIR, name), "utf8") };
  }
  const out = JSON.parse(solc.compile(JSON.stringify({
    language: "Solidity", sources,
    settings: { optimizer: { enabled: true, runs: 1 }, viaIR: true,
      evmVersion: "shanghai",
      outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } } },
  })));
  const errors = (out.errors || []).filter((e) => e.severity === "error");
  assert.equal(errors.length, 0, errors.map((e) => e.formattedMessage).join("\n"));
  const pick = (f, n) => ({ abi: out.contracts[f][n].abi,
    bytecode: "0x" + out.contracts[f][n].evm.bytecode.object });
  return {
    arena: pick("PvPArena.sol", "PvPArena"),
    jackpot: pick("PvPJackpot.sol", "PvPJackpot"),
    token: pick("MockUSDC.sol", "MockUSDC"),
    feed: pick("MockPriceFeed.sol", "MockPriceFeed"),
    forwarder: pick("test/TestFixtures.sol", "MockReportForwarder"),
  };
}

before(() => { artifacts = compile(); });

async function deployWorld() {
  const provider = new ethers.providers.Web3Provider(
    ganache.provider({ logging: { quiet: true }, wallet: { totalAccounts: 12 } }));
  provider.pollingInterval = 50;
  const signers = [];
  for (let i = 0; i < 12; i++) signers.push(provider.getSigner(i));
  const [owner, treasury, alice, bob, carol, stranger, creator,
    guardian, workflowOwner] = signers;
  const addr = {};
  for (const [name, signer] of Object.entries({ owner, treasury, alice, bob,
    carol, stranger, creator, guardian, workflowOwner })) {
    addr[name] = await signer.getAddress();
  }
  const deploy = async (art, signer, ...args) => {
    const c = await new ethers.ContractFactory(art.abi, art.bytecode, signer)
      .deploy(...args);
    await c.deployed();
    return c;
  };
  const token = await deploy(artifacts.token, owner);
  const feeds = [];
  for (let i = 0; i < 7; i++) feeds.push(await deploy(artifacts.feed, owner, 8));
  const forwarder = await deploy(artifacts.forwarder, stranger);
  const arena = await deploy(artifacts.arena, stranger, [
    addr.owner, addr.creator, token.address, addr.treasury, USD(1000),
    feeds[0].address, feeds[1].address, feeds[2].address,
    feeds[3].address, feeds[4].address, forwarder.address,
    ethers.utils.id("test-workflow"), addr.workflowOwner,
    ethers.utils.formatBytes32String("testflow").slice(0, 22),
    addr.guardian,
  ]);
  await arena.connect(owner).unpause();
  const now0 = (await provider.getBlock("latest")).timestamp;
  const firstDay = Math.floor(now0 / DAY) * DAY + 2 * DAY;
  const jackpot = await deploy(artifacts.jackpot, owner, addr.owner,
    addr.treasury, addr.guardian, token.address,
    feeds.map((f) => f.address), firstDay, USD(1000));
  await jackpot.connect(owner).setPaused(false);
  for (const p of [alice, bob, carol]) {
    await token.transfer(await p.getAddress(), USD(10000));
    await token.connect(p).approve(arena.address, ethers.constants.MaxUint256);
    await token.connect(p).approve(jackpot.address, ethers.constants.MaxUint256);
  }
  for (const feed of feeds) await feed.pushRound(PRICE(1000), now0);
  const now = async () => (await provider.getBlock("latest")).timestamp;
  const travelTo = async (ts) => {
    const current = await now();
    if (ts > current) {
      await provider.send("evm_increaseTime", [ts - current]);
      await provider.send("evm_mine", []);
    }
  };
  return { provider, owner, treasury, alice, bob, carol, stranger, creator,
    guardian, addr, token, feeds, forwarder, arena, jackpot, firstDay,
    now, travelTo };
}

test("freeze authority, guardian limit, cooldown and auto expiry", async () => {
  const w = await deployWorld();
  const arena = w.arena;
  await assert.rejects(arena.connect(w.stranger).freezeLane(0));
  await assert.rejects(arena.connect(w.guardian).freezeLane(3));
  await assert.rejects(arena.laneFreeze(3));
  await assert.rejects(arena.connect(w.owner).unfreezeLane(0));
  await assert.rejects(arena.connect(w.owner).extendLaneFreeze(0));

  const start = await w.now();
  await arena.connect(w.guardian).freezeLane(0);
  let freeze = await arena.laneFreeze(0);
  assert.equal(freeze.active, true);
  assert.equal(freeze.frozenBy, w.addr.guardian);
  assert.ok(freeze.expiresAt.toNumber() - start <= 2 * HOUR + 5);
  assert.ok(freeze.expiresAt.toNumber() - start >= 2 * HOUR - 5);
  assert.equal(freeze.guardianCooldownUntil.toNumber(),
    freeze.expiresAt.toNumber() + DAY);
  // Guardian cannot extend, unfreeze or refreeze the same lane.
  await assert.rejects(arena.connect(w.guardian).extendLaneFreeze(0));
  await assert.rejects(arena.connect(w.guardian).unfreezeLane(0));
  await assert.rejects(arena.connect(w.guardian).freezeLane(0));
  await assert.rejects(arena.connect(w.owner).freezeLane(0));
  // Other lanes stay open and read-only access works.
  assert.equal((await arena.laneFreeze(1)).active, false);
  assert.equal(await arena.paused(), false);

  // Owner unfreezes early; guardian cooldown runs from reopening.
  await arena.connect(w.owner).unfreezeLane(0);
  freeze = await arena.laneFreeze(0);
  assert.equal(freeze.active, false);
  await assert.rejects(arena.connect(w.guardian).freezeLane(0));
  // Owner may freeze during the guardian cooldown.
  await arena.connect(w.owner).freezeLane(0);
  freeze = await arena.laneFreeze(0);
  assert.ok(freeze.expiresAt.toNumber() - freeze.incidentStart.toNumber() === DAY);
  await arena.connect(w.owner).unfreezeLane(0);
  // After the cooldown the guardian may freeze again, and the
  // lane reopens by itself at expiry with no owner transaction.
  await w.travelTo((await w.now()) + DAY + 10);
  await arena.connect(w.guardian).freezeLane(0);
  freeze = await arena.laneFreeze(0);
  await w.travelTo(freeze.expiresAt.toNumber() + 1);
  assert.equal((await arena.laneFreeze(0)).active, false);
  await assert.rejects(arena.connect(w.guardian).freezeLane(0));
});

test("owner extensions stop at the absolute ten day cap", async () => {
  const w = await deployWorld();
  const jackpot = w.jackpot;
  await jackpot.connect(w.guardian).freezeLane(1);
  let freeze = await jackpot.laneFreeze(1);
  const incidentStart = freeze.incidentStart.toNumber();
  // Extend in 24 hour steps until the cap; each step is bounded.
  for (let i = 0; i < 12; i++) {
    const beforeExpiry = freeze.expiresAt.toNumber();
    try {
      await jackpot.connect(w.owner).extendLaneFreeze(1);
    } catch (e) {
      break;
    }
    freeze = await jackpot.laneFreeze(1);
    assert.ok(freeze.expiresAt.toNumber() - beforeExpiry <= DAY);
    assert.ok(freeze.expiresAt.toNumber() <= incidentStart + 10 * DAY);
  }
  assert.equal(freeze.expiresAt.toNumber(), incidentStart + 10 * DAY);
  await assert.rejects(jackpot.connect(w.owner).extendLaneFreeze(1));
  await assert.rejects(jackpot.connect(w.guardian).extendLaneFreeze(1));
  // At the cap expiry the lane reopens on its own.
  await w.travelTo(incidentStart + 10 * DAY + 1);
  assert.equal((await jackpot.laneFreeze(1)).active, false);
});

test("arena lanes block only their own money paths", async () => {
  const w = await deployWorld();
  const arena = w.arena;
  const start = (await w.now()) + HOUR;
  await arena.connect(w.creator).createQuestion("BTC", 0, start, start, start + 900);
  await arena.connect(w.alice).enterDuel(1, USD(10), true, ZERO);
  await arena.connect(w.bob).enterDuel(1, USD(10), false, ZERO);
  await arena.connect(w.carol).enterDuel(1, USD(5), true, ZERO);

  // Settlement lane frozen: crypto settlement and sports reports
  // revert, refunds stay open.
  await w.travelTo(start);
  const openRound = await w.feeds[0].callStatic.pushRound(PRICE(100000), start);
  await w.feeds[0].pushRound(PRICE(100000), start);
  await w.travelTo(start + 900);
  const closeRound = await w.feeds[0].callStatic.pushRound(PRICE(101000), start + 900);
  await w.feeds[0].pushRound(PRICE(101000), start + 900);
  await arena.connect(w.guardian).freezeLane(2);
  await assert.rejects(arena.settleCryptoDuel(1, openRound, closeRound));
  assert.equal((await arena.duels(1)).status, 1); // still Matched
  await arena.connect(w.carol).cancelDuel(2); // refunds lane open
  await arena.connect(w.owner).unfreezeLane(2);
  await arena.settleCryptoDuel(1, openRound, closeRound);
  assert.equal((await arena.duels(1)).status, 2); // Resolved

  // Claims lane frozen: claim and withdraw revert with no state
  // change and no balance movement; a second claim after reopening
  // still reverts, so nothing pays twice.
  await arena.connect(w.guardian).freezeLane(1);
  const arenaBefore = await w.token.balanceOf(arena.address);
  const aliceBefore = await w.token.balanceOf(w.addr.alice);
  await assert.rejects(arena.connect(w.alice).claimDuel(1));
  await assert.rejects(arena.connect(w.alice).withdraw());
  assert.equal((await arena.duels(1)).status, 2);
  assert.equal((await w.token.balanceOf(arena.address)).toString(), arenaBefore.toString());
  assert.equal((await w.token.balanceOf(w.addr.alice)).toString(), aliceBefore.toString());
  await arena.connect(w.owner).unfreezeLane(1);
  await arena.connect(w.alice).claimDuel(1);
  assert.equal((await w.token.balanceOf(w.addr.alice)).sub(aliceBefore).toString(),
    USD(18).toString());
  await assert.rejects(arena.connect(w.bob).claimDuel(1));

  // Refunds lane frozen: cancel, expiry refund, batch refund and
  // emergency refund all revert; batch cannot bypass the freeze.
  const start2 = (await w.now()) + HOUR;
  await arena.connect(w.creator).createQuestion("BTC", 0, start2, start2, start2 + 900);
  await arena.connect(w.alice).enterDuel(2, USD(5), true, ZERO);
  await arena.connect(w.bob).enterDuel(2, USD(5), false, ZERO);
  await arena.connect(w.carol).enterDuel(2, USD(5), true, ZERO);
  await arena.connect(w.guardian).freezeLane(0);
  await assert.rejects(arena.connect(w.carol).cancelDuel(4));
  await w.travelTo(start2 + 1);
  await assert.rejects(arena.refundExpiredOpenDuel(4));
  await assert.rejects(arena.refundExpiredOpenDuels([4]));
  await assert.rejects(arena.emergencyRefund(3));
  assert.equal((await arena.duels(4)).status, 0); // still Open
  assert.equal((await arena.duels(3)).status, 1); // still Matched
  await arena.connect(w.owner).unfreezeLane(0);
  await arena.refundExpiredOpenDuels([4]);
  assert.equal((await arena.duels(4)).status, 4); // Refunded
});

test("jackpot lanes block refunds, settlement and claims separately", async () => {
  const w = await deployWorld();
  const jackpot = w.jackpot;
  await jackpot.connect(w.alice).buyTickets(USD(5), 3);
  await jackpot.connect(w.alice).submitPrediction(0, USD(5), w.firstDay, 95000);
  await jackpot.connect(w.bob).buyTickets(USD(5), 1);
  await jackpot.connect(w.bob).submitPrediction(0, USD(5), w.firstDay, 94000);

  // Unused-ticket refund lane frozen; settlement lane still open
  // for reads and the box balance does not move.
  await jackpot.connect(w.guardian).freezeLane(0);
  const boxBefore = await jackpot.ticketBoxBalance(w.addr.alice, USD(5));
  await assert.rejects(jackpot.connect(w.alice).refundTickets(USD(5), 1));
  assert.equal((await jackpot.ticketBoxBalance(w.addr.alice, USD(5))).toString(),
    boxBefore.toString());
  await jackpot.connect(w.owner).unfreezeLane(0);
  await jackpot.connect(w.alice).refundTickets(USD(5), 1);

  // Settlement lane frozen at the day close: settle and rollover
  // revert and the pool stays unsettled.
  const close = w.firstDay + DAY;
  await w.travelTo(close);
  await w.feeds[0].pushRound(PRICE(95000), close);
  const roundId = ethers.BigNumber.from(1).shl(64)
    .add(await w.feeds[0].latestAggregatorRound());
  await jackpot.connect(w.guardian).freezeLane(1);
  await assert.rejects(jackpot.settlePool(0, USD(5), w.firstDay, roundId));
  await assert.rejects(jackpot.rolloverPool(0, USD(5), w.firstDay));
  assert.equal((await jackpot.getPool(0, USD(5), w.firstDay)).status, 0);
  await jackpot.connect(w.owner).unfreezeLane(1);
  await jackpot.settlePool(0, USD(5), w.firstDay, roundId);
  assert.equal((await jackpot.getPool(0, USD(5), w.firstDay)).status, 1);

  // Claims lane frozen: prize claim and withdraw revert, balances
  // unchanged; after reopening the winner claims exactly once.
  await jackpot.connect(w.guardian).freezeLane(2);
  const aliceBefore = await w.token.balanceOf(w.addr.alice);
  const jackpotBefore = await w.token.balanceOf(jackpot.address);
  await assert.rejects(jackpot.connect(w.alice).claimTicket(0));
  await assert.rejects(jackpot.connect(w.alice).withdraw());
  assert.equal((await jackpot.getTicket(0)).claimed, false);
  assert.equal((await w.token.balanceOf(w.addr.alice)).toString(), aliceBefore.toString());
  assert.equal((await w.token.balanceOf(jackpot.address)).toString(), jackpotBefore.toString());
  await jackpot.connect(w.owner).unfreezeLane(2);
  await jackpot.connect(w.alice).claimTicket(0);
  assert.equal((await w.token.balanceOf(w.addr.alice)).sub(aliceBefore).toString(),
    USD(9).toString());
  await assert.rejects(jackpot.connect(w.alice).claimTicket(0));
});

test("level 1 pause and lane freeze are independent", async () => {
  const w = await deployWorld();
  // Intake pause alone does not block exits.
  await w.jackpot.connect(w.alice).buyTickets(USD(5), 1);
  await w.jackpot.connect(w.guardian).setPaused(true);
  await w.jackpot.connect(w.alice).refundTickets(USD(5), 1);
  // Lane freeze alone does not block intake.
  await w.jackpot.connect(w.owner).setPaused(false);
  await w.jackpot.connect(w.guardian).freezeLane(0);
  await w.jackpot.connect(w.alice).buyTickets(USD(5), 1);
  await assert.rejects(w.jackpot.connect(w.alice).refundTickets(USD(5), 1));
  // No admin sweep of the stake token exists on the arena.
  await assert.rejects(w.arena.connect(w.owner)
    .rescueToken(w.token.address, w.addr.owner, USD(1)));
});
