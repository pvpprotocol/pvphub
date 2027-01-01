"use strict";
const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const solc = require("solc");
const ganache = require("ganache");
const { ethers } = require("ethers");

const DIR = path.join(__dirname, "..");
const USD = (n) => ethers.BigNumber.from(n * 1e6);
let artifacts, provider, owner, treasury, alice, bob, carol, guardian;

function compile() {
  const sources = {};
  for (const name of ["PvPJackpot.sol", "MockUSDC.sol", "MockPriceFeed.sol", "test/TestFixtures.sol"]) {
    sources[name] = { content: fs.readFileSync(path.join(DIR, name), "utf8") };
  }
  const out = JSON.parse(solc.compile(JSON.stringify({
    language: "Solidity", sources,
    settings: { optimizer: { enabled: true, runs: 1 }, viaIR: true, evmVersion: "shanghai",
      outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } } },
  })));
  const errors = (out.errors || []).filter((e) => e.severity === "error");
  assert.equal(errors.length, 0, errors.map((e) => e.formattedMessage).join("\n"));
  const pick = (f, n) => ({ abi: out.contracts[f][n].abi, bytecode: "0x" + out.contracts[f][n].evm.bytecode.object });
  return { jackpot: pick("PvPJackpot.sol", "PvPJackpot"), token: pick("MockUSDC.sol", "MockUSDC"), feed: pick("MockPriceFeed.sol", "MockPriceFeed"), malformedToken: pick("test/TestFixtures.sol", "MalformedToken") };
}

before(async () => {
  artifacts = compile();
  provider = new ethers.providers.Web3Provider(ganache.provider({ logging: { quiet: true } }));
  [owner, treasury, alice, bob, carol, guardian] = await provider.listAccounts().then((a) => a.map((x) => provider.getSigner(x)));
});

async function deploy() {
  const now = (await provider.getBlock("latest")).timestamp;
  const firstDay = Math.floor(now / 86400) * 86400 + 172800;
  const deploy = async (art, signer, ...args) => {
    const c = await new ethers.ContractFactory(art.abi, art.bytecode, signer).deploy(...args);
    await c.deployed(); return c;
  };
  const token = await deploy(artifacts.token, owner);
  const feeds = [];
  for (let i = 0; i < 7; i++) feeds.push(await deploy(artifacts.feed, owner, 8));
  const [btcFeed, ethFeed] = feeds;
  const jackpot = await deploy(artifacts.jackpot, owner, await owner.getAddress(), await treasury.getAddress(),
    await guardian.getAddress(), token.address, feeds.map((f) => f.address), firstDay,
    USD(1000));
  // Contracts start paused; unpause after deploy like the checklist.
  await jackpot.setPaused(false);
  for (const p of [alice, bob, carol]) {
    await token.connect(p).faucet(USD(1000));
    await token.connect(p).approve(jackpot.address, USD(1000));
  }
  // Seed rounds before the first candle close.
  for (const feed of feeds) await feed.pushRound(ethers.BigNumber.from(1000).mul(1e8), now);
  return { token, btcFeed, ethFeed, feeds, jackpot, firstDay };
}

async function buyAndSubmit(jackpot, player, symbol, tier, dayStart, prediction) {
  await jackpot.connect(player).buyTickets(tier, 1);
  await jackpot.connect(player).submitPrediction(symbol, tier, dayStart, prediction);
  return (await jackpot.ticketCount()).toNumber() - 1;
}

async function advanceTo(ts) {
  const now = (await provider.getBlock("latest")).timestamp;
  if (ts > now) {
    await provider.send("evm_increaseTime", [ts - now]);
    await provider.send("evm_mine", []);
  }
}

async function settleDay(feed, jackpot, symbol, tier, dayStart, closeDollars) {
  const close = dayStart + 86400;
  await advanceTo(close);
  await feed.pushRound(ethers.BigNumber.from(closeDollars).mul(1e8), close);
  const roundId = ethers.BigNumber.from(1).shl(64).add(await feed.latestAggregatorRound());
  const tx = await jackpot.settlePool(symbol, tier, dayStart, roundId);
  return tx.wait();
}

test("winners split 90 percent, treasury gets 10 percent, two prediction limit", async () => {
  const { token, btcFeed, jackpot, firstDay } = await deploy();
  await buyAndSubmit(jackpot, alice, 0, USD(10), firstDay, 95000);
  await buyAndSubmit(jackpot, bob, 0, USD(10), firstDay, 95000);
  await buyAndSubmit(jackpot, carol, 0, USD(10), firstDay, 94000);
  await buyAndSubmit(jackpot, alice, 0, USD(10), firstDay, 96000);
  // A third prediction in the same pool reverts, however many
  // generic tickets the wallet holds.
  await jackpot.connect(alice).buyTickets(USD(10), 5);
  await assert.rejects(jackpot.connect(alice).submitPrediction(0, USD(10), firstDay, 97000));
  // The two prediction limit is per symbol, tier and day: two BTC
  // predictions still allow two ETH predictions in the same tier.
  await buyAndSubmit(jackpot, alice, 1, USD(10), firstDay, 3000);
  await buyAndSubmit(jackpot, alice, 1, USD(10), firstDay, 3100);
  await assert.rejects(jackpot.connect(alice).submitPrediction(1, USD(10), firstDay, 3200));
  const aliceAddr = await alice.getAddress();
  assert.equal((await jackpot.walletPredictionsInPool(aliceAddr, 0, USD(10), firstDay)).toNumber(), 2);
  assert.equal((await jackpot.walletPredictionsInPool(aliceAddr, 1, USD(10), firstDay)).toNumber(), 2);
  const close = firstDay + 86400;
  await advanceTo(close);
  const tx = await btcFeed.pushRound(ethers.BigNumber.from(95000).mul(1e8), close);
  await tx.wait();
  const roundId = await btcFeed.latestAggregatorRound().then((n) => ethers.BigNumber.from(1).shl(64).add(n));
  await jackpot.settlePool(0, USD(10), firstDay, roundId);
  const pool = await jackpot.getPool(0, USD(10), firstDay);
  assert.equal(pool.winnerCount.toNumber(), 2);
  assert.equal(pool.prizePerTicket.toNumber(), USD(18).toNumber());
  const before = await token.balanceOf(await alice.getAddress());
  await jackpot.connect(alice).claimTicket(0);
  assert.equal((await token.balanceOf(await alice.getAddress())).sub(before).toNumber(), USD(18).toNumber());
  assert.equal((await token.balanceOf(await treasury.getAddress())).toNumber(), USD(4).toNumber());
  await assert.rejects(jackpot.connect(carol).claimTicket(2));
  await assert.rejects(jackpot.connect(alice).claimTicket(0));
});

test("no winner: submitted money rolls over and cannot be refunded", async () => {
  const { token, btcFeed, jackpot, firstDay } = await deploy();
  await buyAndSubmit(jackpot, alice, 0, USD(5), firstDay, 95000);
  await buyAndSubmit(jackpot, bob, 0, USD(5), firstDay, 96000);
  await settleDay(btcFeed, jackpot, 0, USD(5), firstDay, 94000);
  const pool = await jackpot.getPool(0, USD(5), firstDay);
  assert.equal(pool.winnerCount.toNumber(), 0);
  assert.equal(pool.rolledOverAmount.toNumber(), USD(10).toNumber());
  assert.equal(pool.rolloverMoved, true);
  const next = await jackpot.getPool(0, USD(5), firstDay + 86400);
  assert.equal(next.rolloverIn.toNumber(), USD(10).toNumber());
  assert.equal(next.ticketTotal.toNumber(), 0);
  assert.equal(next.submittedCount.toNumber(), 0);
  const aliceBefore = await token.balanceOf(await alice.getAddress());
  await assert.rejects(jackpot.connect(alice).claimTicket(0));
  await assert.rejects(jackpot.connect(bob).claimTicket(1));
  assert.equal((await token.balanceOf(await alice.getAddress())).sub(aliceBefore).toNumber(), 0);
  assert.equal((await token.balanceOf(jackpot.address)).toNumber(), USD(10).toNumber());
});

test("invalid symbol, tier and late entry revert", async () => {
  const { jackpot, firstDay } = await deploy();
  await assert.rejects(jackpot.connect(alice).buyTickets(USD(2), 1));
  await assert.rejects(jackpot.connect(alice).buyTickets(USD(1), 0));
  await assert.rejects(jackpot.connect(alice).buyTickets(USD(1), 1001));
  await jackpot.connect(alice).buyTickets(USD(1), 1);
  await assert.rejects(jackpot.connect(alice).submitPrediction(7, USD(1), firstDay, 100));
  await assert.rejects(jackpot.connect(bob).submitPrediction(0, USD(1), firstDay, 95000));
  await advanceTo(firstDay + 18 * 3600 + 60);
  await assert.rejects(jackpot.connect(alice).submitPrediction(0, USD(1), firstDay, 95000));
});

test("missing close rolls the pool over only after the 30 day grace period", async () => {
  const { token, jackpot, firstDay } = await deploy();
  await advanceTo(firstDay);
  await buyAndSubmit(jackpot, alice, 1, USD(1), firstDay, 3000);
  await buyAndSubmit(jackpot, bob, 1, USD(1), firstDay + 86400, 3000);
  await advanceTo(firstDay + 86400 + 6 * 3600 + 1);
  await assert.rejects(jackpot.rolloverPool(1, USD(1), firstDay));
  await advanceTo(firstDay + 86400 + 7 * 86400);
  await assert.rejects(jackpot.rolloverPool(1, USD(1), firstDay));
  await advanceTo(firstDay + 86400 + 30 * 86400 + 1);
  await jackpot.rolloverPool(1, USD(1), firstDay);
  const pool = await jackpot.getPool(1, USD(1), firstDay);
  assert.equal(pool.status, 2);
  assert.equal(pool.rolledOverAmount.toNumber(), USD(1).toNumber());
  const next = await jackpot.getPool(1, USD(1), firstDay + 86400);
  assert.equal(next.rolloverIn.toNumber(), USD(1).toNumber());
  assert.equal(next.ticketTotal.toNumber(), USD(1).toNumber());
  const aliceBefore = await token.balanceOf(await alice.getAddress());
  await assert.rejects(jackpot.connect(alice).claimTicket(0));
  await assert.rejects(jackpot.connect(bob).claimTicket(0));
  assert.equal((await token.balanceOf(await alice.getAddress())).sub(aliceBefore).toNumber(), 0);
});

test("late settlement inside the grace period still pays winners", async () => {
  const { token, ethFeed, jackpot, firstDay } = await deploy();
  await buyAndSubmit(jackpot, alice, 1, USD(1), firstDay, 3000);
  await buyAndSubmit(jackpot, bob, 1, USD(1), firstDay, 3100);
  const close = firstDay + 86400;
  // A week after close the pool can still settle from the first
  // feed update at or after close, and cannot roll over early.
  await advanceTo(close + 7 * 86400);
  await assert.rejects(jackpot.rolloverPool(1, USD(1), firstDay));
  await ethFeed.pushRound(ethers.BigNumber.from(3000).mul(1e8), close);
  const roundId = ethers.BigNumber.from(1).shl(64).add(await ethFeed.latestAggregatorRound());
  await jackpot.settlePool(1, USD(1), firstDay, roundId);
  const pool = await jackpot.getPool(1, USD(1), firstDay);
  assert.equal(pool.winnerCount.toNumber(), 1);
  // A third party triggers the prize claim; alice is paid, the
  // caller is not, and the losing ticket still cannot claim.
  const aliceBefore = await token.balanceOf(await alice.getAddress());
  const carolBefore = await token.balanceOf(await carol.getAddress());
  await jackpot.connect(carol).claimTicket(0);
  assert.equal((await token.balanceOf(await alice.getAddress())).sub(aliceBefore).toNumber(), 1800000);
  assert.equal((await token.balanceOf(await carol.getAddress())).sub(carolBefore).toNumber(), 0);
  await assert.rejects(jackpot.connect(carol).claimTicket(1));
});

test("pause never blocks rollover or unused ticket refunds", async () => {
  const { token, btcFeed, jackpot, firstDay } = await deploy();
  await buyAndSubmit(jackpot, alice, 0, USD(5), firstDay, 95000);
  await jackpot.connect(bob).buyTickets(USD(5), 1);
  await jackpot.connect(guardian).setPaused(true);
  await settleDay(btcFeed, jackpot, 0, USD(5), firstDay, 94000);
  const next = await jackpot.getPool(0, USD(5), firstDay + 86400);
  assert.equal(next.rolloverIn.toNumber(), USD(5).toNumber());
  await assert.rejects(jackpot.connect(alice).claimTicket(0));
  const bobBefore = await token.balanceOf(await bob.getAddress());
  await jackpot.connect(bob).refundTickets(USD(5), 1);
  assert.equal((await token.balanceOf(await bob.getAddress())).sub(bobBefore).toNumber(), USD(5).toNumber());
});

test("rollover pool winner claims 90 percent of the whole pool", async () => {
  const { token, btcFeed, jackpot, firstDay } = await deploy();
  await buyAndSubmit(jackpot, alice, 0, USD(10), firstDay, 95000);
  await buyAndSubmit(jackpot, bob, 0, USD(10), firstDay, 94000);
  await settleDay(btcFeed, jackpot, 0, USD(10), firstDay, 93000);
  await buyAndSubmit(jackpot, alice, 0, USD(10), firstDay + 86400, 95000);
  await settleDay(btcFeed, jackpot, 0, USD(10), firstDay + 86400, 95000);
  const pool = await jackpot.getPool(0, USD(10), firstDay + 86400);
  assert.equal(pool.winnerCount.toNumber(), 1);
  assert.equal(pool.ticketTotal.add(pool.rolloverIn).toNumber(), USD(30).toNumber());
  assert.equal(pool.prizePerTicket.toNumber(), USD(27).toNumber());
  const before = await token.balanceOf(await alice.getAddress());
  await jackpot.connect(alice).claimTicket(2);
  assert.equal((await token.balanceOf(await alice.getAddress())).sub(before).toNumber(), USD(27).toNumber());
  assert.equal((await token.balanceOf(await treasury.getAddress())).toNumber(), USD(3).toNumber());
  assert.equal((await token.balanceOf(jackpot.address)).toNumber(), 0);
});

test("rollover and new winners split at most 90 percent of the pool", async () => {
  const { token, btcFeed, jackpot, firstDay } = await deploy();
  await buyAndSubmit(jackpot, alice, 0, USD(10), firstDay, 95000);
  await buyAndSubmit(jackpot, bob, 0, USD(10), firstDay, 94000);
  await buyAndSubmit(jackpot, carol, 0, USD(10), firstDay, 96000);
  await settleDay(btcFeed, jackpot, 0, USD(10), firstDay, 93000);
  await buyAndSubmit(jackpot, alice, 0, USD(10), firstDay + 86400, 95000);
  await buyAndSubmit(jackpot, bob, 0, USD(10), firstDay + 86400, 95000);
  await settleDay(btcFeed, jackpot, 0, USD(10), firstDay + 86400, 95000);
  const pool = await jackpot.getPool(0, USD(10), firstDay + 86400);
  const poolTotal = pool.ticketTotal.add(pool.rolloverIn);
  assert.equal(poolTotal.toNumber(), USD(50).toNumber());
  assert.equal(pool.winnerCount.toNumber(), 2);
  assert.equal(pool.prizePerTicket.toNumber(), USD(22).toNumber() + 500000);
  const paid = [];
  for (const [player, ticketId] of [[alice, 3], [bob, 4]]) {
    const before = await token.balanceOf(await player.getAddress());
    await jackpot.connect(player).claimTicket(ticketId);
    paid.push((await token.balanceOf(await player.getAddress())).sub(before));
  }
  const totalPaid = paid[0].add(paid[1]);
  assert.ok(totalPaid.lte(poolTotal.mul(90).div(100)));
  assert.equal(totalPaid.toNumber(), USD(45).toNumber());
  assert.equal((await token.balanceOf(await treasury.getAddress())).toNumber(), USD(5).toNumber());
  assert.equal((await token.balanceOf(jackpot.address)).toNumber(), 0);
});

test("settling a pool with many tickets stays O(1)", async () => {
  const { token, btcFeed, jackpot, firstDay } = await deploy();
  const wallets = 100;
  for (let i = 0; i < wallets; i++) {
    const player = ethers.Wallet.createRandom().connect(provider);
    await owner.sendTransaction({ to: player.address, value: ethers.utils.parseEther("0.01") });
    await token.connect(player).faucet(USD(10));
    await token.connect(player).approve(jackpot.address, USD(10));
    await buyAndSubmit(jackpot, player, 0, USD(1), firstDay, 95000);
    await buyAndSubmit(jackpot, player, 0, USD(1), firstDay, 94000);
  }
  const poolBefore = await jackpot.getPool(0, USD(1), firstDay);
  assert.equal(poolBefore.submittedCount.toNumber(), wallets * 2);
  const receipt = await settleDay(btcFeed, jackpot, 0, USD(1), firstDay, 95000);
  const pool = await jackpot.getPool(0, USD(1), firstDay);
  assert.equal(pool.winnerCount.toNumber(), wallets);
  assert.equal(pool.prizePerTicket.toNumber(), 1800000);
  assert.ok(receipt.gasUsed.lt(200000), "settle gas " + receipt.gasUsed.toString());
});

test("gold, index, Tesla, Anthropic and SpaceX pools settle", async () => {
  const { feeds, jackpot, firstDay } = await deploy();
  const closes = [3553, 7393, 385, 152, 155];
  for (let i = 0; i < closes.length; i++) {
    const symbol = i + 2;
    assert.equal(await jackpot.feedFor(symbol), feeds[symbol].address);
    await buyAndSubmit(jackpot, alice, symbol, USD(1), firstDay, closes[i]);
  }
  const close = firstDay + 86400;
  await advanceTo(close);
  for (let i = 0; i < closes.length; i++) {
    const symbol = i + 2;
    await feeds[symbol].pushRound(ethers.BigNumber.from(closes[i]).mul(1e8), close);
    const roundId = ethers.BigNumber.from(1).shl(64).add(await feeds[symbol].latestAggregatorRound());
    await jackpot.settlePool(symbol, USD(1), firstDay, roundId);
    const pool = await jackpot.getPool(symbol, USD(1), firstDay);
    assert.equal(pool.closePriceDollars.toNumber(), closes[i]);
    assert.equal(pool.winnerCount.toNumber(), 1);
  }
});

test("generic tickets: buy many into the box, predictions capped at two per pool", async () => {
  const { token, btcFeed, jackpot, firstDay } = await deploy();
  const aliceAddr = await alice.getAddress();
  // Buy 100 generic $1 tickets in one transaction for $100.
  const before = await token.balanceOf(aliceAddr);
  await jackpot.connect(alice).buyTickets(USD(1), 100);
  assert.equal(before.sub(await token.balanceOf(aliceAddr)).toNumber(), USD(100).toNumber());
  assert.equal((await jackpot.ticketBoxBalance(aliceAddr, USD(1))).toNumber(), 100);
  const balances = await jackpot.ticketBoxBalances(aliceAddr);
  assert.deepEqual(balances.map((b) => b.toNumber()), [100, 0, 0, 0, 0]);
  await jackpot.connect(alice).buyTickets(USD(5), 3);
  assert.deepEqual((await jackpot.ticketBoxBalances(aliceAddr)).map((b) => b.toNumber()), [100, 3, 0, 0, 0]);
  // Buying alone puts nothing in any pool.
  let pool = await jackpot.getPool(0, USD(1), firstDay);
  assert.equal(pool.submittedCount.toNumber(), 0);
  assert.equal(pool.ticketTotal.toNumber(), 0);
  // Two predictions per symbol and tier, spending one ticket each.
  await jackpot.connect(alice).submitPrediction(0, USD(1), firstDay, 95000);
  await jackpot.connect(alice).submitPrediction(0, USD(1), firstDay, 94000);
  await assert.rejects(jackpot.connect(alice).submitPrediction(0, USD(1), firstDay, 93000));
  assert.equal((await jackpot.ticketBoxBalance(aliceAddr, USD(1))).toNumber(), 98);
  pool = await jackpot.getPool(0, USD(1), firstDay);
  assert.equal(pool.submittedCount.toNumber(), 2);
  assert.equal(pool.ticketTotal.toNumber(), USD(2).toNumber());
  const first = await jackpot.getTicket(0);
  assert.equal(first.ticketNumber, 1);
  assert.equal((await jackpot.getTicket(1)).ticketNumber, 2);
  // Another symbol and another tier each allow two more.
  await jackpot.connect(alice).submitPrediction(1, USD(1), firstDay, 3000);
  await jackpot.connect(alice).submitPrediction(0, USD(5), firstDay, 95000);
  // Unused box tickets refund in full at any time.
  const beforeRefund = await token.balanceOf(aliceAddr);
  await jackpot.connect(alice).refundTickets(USD(1), 97);
  assert.equal((await token.balanceOf(aliceAddr)).sub(beforeRefund).toNumber(), USD(97).toNumber());
  assert.equal((await jackpot.ticketBoxBalance(aliceAddr, USD(1))).toNumber(), 0);
  await assert.rejects(jackpot.connect(alice).refundTickets(USD(1), 1));
  // The two submitted BTC $1 predictions settle alone.
  await settleDay(btcFeed, jackpot, 0, USD(1), firstDay, 95000);
  pool = await jackpot.getPool(0, USD(1), firstDay);
  assert.equal(pool.winnerCount.toNumber(), 1);
  assert.equal(pool.prizePerTicket.toNumber(), 1800000);
});


test("tier cap, no total cap, guardian pause, rotation and withdraw limits", async () => {
  const { token, feeds, jackpot, firstDay } = await deploy();
  const aliceAddr = await alice.getAddress();
  // Per-ticket tier cap only: there is no total exposure cap.
  await jackpot.setMaxTicketTier(USD(5));
  await assert.rejects(jackpot.connect(alice).buyTickets(USD(10), 1));
  await jackpot.connect(alice).buyTickets(USD(5), 2);
  await jackpot.connect(bob).buyTickets(USD(5), 10);
  await jackpot.connect(bob).buyTickets(USD(1), 2);
  await jackpot.connect(bob).refundTickets(USD(5), 10);
  // A ticket bought before a cap lowering stays refundable but is
  // not playable above the cap.
  await jackpot.setMaxTicketTier(USD(1));
  await assert.rejects(jackpot.connect(alice).submitPrediction(0, USD(5), firstDay, 95000));
  await jackpot.connect(alice).refundTickets(USD(5), 2);

  // Nobody can withdraw escrowed player money.
  for (const signer of [owner, guardian, treasury, carol]) {
    await assert.rejects(jackpot.connect(signer).withdraw());
  }
  assert.equal((await token.balanceOf(jackpot.address)).toNumber(), USD(2).toNumber());

  // Guardian can pause but cannot unpause or change settings.
  await jackpot.connect(guardian).setPaused(true);
  await assert.rejects(jackpot.connect(bob).buyTickets(USD(1), 1));
  await assert.rejects(jackpot.connect(guardian).setPaused(false));
  await assert.rejects(jackpot.connect(guardian).setMaxTicketTier(USD(1000)));
  // Refunds stay open under the level 1 intake pause alone.
  await jackpot.connect(bob).refundTickets(USD(1), 2);
  await jackpot.setPaused(false);

  // Owner and treasury are replaceable, with role separation.
  await jackpot.setTreasury(await owner.getAddress());
  assert.equal(await jackpot.treasury(), await owner.getAddress());
  await jackpot.setTreasury(await treasury.getAddress());
  await assert.rejects(jackpot.setTreasury(jackpot.address));
  await assert.rejects(jackpot.setTreasury(token.address));
  await assert.rejects(jackpot.setTreasury(feeds[0].address));
  await assert.rejects(jackpot.setGuardian(token.address));
  await jackpot.setTreasury(aliceAddr);
  assert.equal(await jackpot.treasury(), aliceAddr);
  await jackpot.transferOwnership(await carol.getAddress());
  assert.equal(await jackpot.owner(), await owner.getAddress());
  await assert.rejects(jackpot.connect(bob).acceptOwnership());
  // Separation is re-checked at acceptance: rotating the treasury
  // onto the pending owner after the transfer started blocks it
  // until the overlap is removed.
  await jackpot.setTreasury(await carol.getAddress());
  await jackpot.connect(carol).acceptOwnership();
  assert.equal(await jackpot.owner(), await carol.getAddress());
  assert.equal(await jackpot.treasury(), await carol.getAddress());
});

test("constructor rejects self, token and feed role addresses", async () => {
  const { token, feeds, jackpot, firstDay } = await deploy();
  const factory = new ethers.ContractFactory(artifacts.jackpot.abi, artifacts.jackpot.bytecode, owner);
  const feedAddrs = feeds.map((feed) => feed.address);
  const args = [
    await owner.getAddress(), await treasury.getAddress(),
    await guardian.getAddress(), token.address, feedAddrs,
    firstDay, USD(1000),
  ];
  const withArg = (index, value) => args.map((arg, i) => (i === index ? value : arg));
  await assert.rejects(factory.deploy(...withArg(1, token.address)));
  await assert.rejects(factory.deploy(...withArg(1, feedAddrs[0])));
  await assert.rejects(factory.deploy(...withArg(0, feedAddrs[1])));
  await assert.rejects(factory.deploy(...withArg(2, token.address)));
  await assert.rejects(factory.deploy(...withArg(3, feedAddrs[0])));
  const tokenAsFeed = [token.address, ...feedAddrs.slice(1)];
  await assert.rejects(factory.deploy(...withArg(4, tokenAsFeed)));
  // A role may not be the jackpot itself, even when the deployment
  // address is predicted in advance.
  const nonce = await provider.getTransactionCount(await owner.getAddress());
  const predicted = ethers.utils.getContractAddress({
    from: await owner.getAddress(), nonce,
  });
  await assert.rejects(factory.deploy(...withArg(1, predicted)));
  // The stake token must be a 6-decimal contract, never a wallet
  // or a token whose decimals would rescale every ticket tier.
  await assert.rejects(factory.deploy(...withArg(3, await alice.getAddress())));
  const wrongDecimals = await new ethers.ContractFactory(
    artifacts.feed.abi, artifacts.feed.bytecode, owner).deploy(18);
  await assert.rejects(factory.deploy(...withArg(3, wrongDecimals.address)));
  // Rotating a role onto itself is rejected, like every overlap.
  await assert.rejects(jackpot.setTreasury(await treasury.getAddress()));
  await assert.rejects(jackpot.setGuardian(await guardian.getAddress()));
  await assert.rejects(jackpot.transferOwnership(await owner.getAddress()));
});

test("rollover survives a missing-close next pool instead of stranding", async () => {
  const { token, btcFeed, jackpot, firstDay } = await deploy();
  await advanceTo(firstDay);
  await buyAndSubmit(jackpot, alice, 0, USD(5), firstDay, 95000);
  await buyAndSubmit(jackpot, bob, 0, USD(5), firstDay + 86400, 95000);
  await settleDay(btcFeed, jackpot, 0, USD(5), firstDay, 94000);
  assert.equal((await jackpot.getPool(0, USD(5), firstDay)).winnerCount.toNumber(), 0);
  await advanceTo(firstDay + 2 * 86400 + 30 * 86400 + 1);
  await jackpot.rolloverPool(0, USD(5), firstDay + 86400);
  const dayTwo = await jackpot.getPool(0, USD(5), firstDay + 86400);
  assert.equal(dayTwo.status, 2);
  assert.equal(dayTwo.rolledOverAmount.toNumber(), USD(10).toNumber());
  const dayThree = await jackpot.getPool(0, USD(5), firstDay + 2 * 86400);
  assert.equal(dayThree.rolloverIn.toNumber(), USD(10).toNumber());
  const before = await token.balanceOf(await bob.getAddress());
  await assert.rejects(jackpot.connect(bob).claimTicket(1));
  assert.equal((await token.balanceOf(await bob.getAddress())).sub(before).toNumber(), 0);
});

test("empty no-winner pools keep rolling the same money once per day", async () => {
  const { btcFeed, jackpot, firstDay } = await deploy();
  await buyAndSubmit(jackpot, alice, 0, USD(5), firstDay, 95000);
  await settleDay(btcFeed, jackpot, 0, USD(5), firstDay, 94000);
  let next = await jackpot.getPool(0, USD(5), firstDay + 86400);
  assert.equal(next.rolloverIn.toNumber(), USD(5).toNumber());
  await settleDay(btcFeed, jackpot, 0, USD(5), firstDay + 86400, 94000);
  const dayThree = await jackpot.getPool(0, USD(5), firstDay + 2 * 86400);
  assert.equal(dayThree.rolloverIn.toNumber(), USD(5).toNumber());
});

test("late oracle proof rolls the pool over early, submitted money never refunds", async () => {
  const { token, ethFeed, jackpot, firstDay } = await deploy();
  await advanceTo(firstDay);
  await buyAndSubmit(jackpot, alice, 1, USD(5), firstDay, 3000);
  await buyAndSubmit(jackpot, bob, 1, USD(5), firstDay + 86400, 3000);
  const close = firstDay + 86400;
  // First close update arrives 11 minutes late: settlement is
  // provably impossible, so the pool rolls over at once instead
  // of blocking the series for the whole grace period.
  await advanceTo(close + 660);
  await ethFeed.pushRound(ethers.BigNumber.from(3000).mul(1e8), close + 660);
  const roundId = ethers.BigNumber.from(1).shl(64).add(await ethFeed.latestAggregatorRound());
  await assert.rejects(jackpot.settlePool(1, USD(5), firstDay, roundId));
  const aliceBefore = await token.balanceOf(await alice.getAddress());
  await jackpot.connect(carol).rolloverPoolWithLateOracleProof(1, USD(5), firstDay, roundId);
  const pool = await jackpot.getPool(1, USD(5), firstDay);
  assert.equal(pool.status, 2); // RolledOver
  assert.equal(pool.rolledOverAmount.toNumber(), USD(5).toNumber());
  const next = await jackpot.getPool(1, USD(5), firstDay + 86400);
  assert.equal(next.rolloverIn.toNumber(), USD(5).toNumber());
  assert.equal(next.ticketTotal.toNumber(), USD(5).toNumber());
  // No refund and no claim for the submitted prediction, and the
  // proof cannot be replayed for the next pool.
  assert.equal((await token.balanceOf(await alice.getAddress())).sub(aliceBefore).toNumber(), 0);
  await assert.rejects(jackpot.connect(alice).claimTicket(0));
  await assert.rejects(
    jackpot.rolloverPoolWithLateOracleProof(1, USD(5), firstDay + 86400, roundId));
});

test("on-time close round is not a late proof and cannot escape settlement", async () => {
  const { ethFeed, jackpot, firstDay } = await deploy();
  await advanceTo(firstDay);
  await buyAndSubmit(jackpot, alice, 1, USD(5), firstDay, 3000);
  const close = firstDay + 86400;
  await advanceTo(close);
  await ethFeed.pushRound(ethers.BigNumber.from(3000).mul(1e8), close);
  const roundId = ethers.BigNumber.from(1).shl(64).add(await ethFeed.latestAggregatorRound());
  await assert.rejects(
    jackpot.rolloverPoolWithLateOracleProof(1, USD(5), firstDay, roundId));
  await jackpot.settlePool(1, USD(5), firstDay, roundId);
  assert.equal((await jackpot.getPool(1, USD(5), firstDay)).winnerCount.toNumber(), 1);
});

test("pool with no predictions rolls over at close without an oracle update", async () => {
  const { btcFeed, jackpot, firstDay } = await deploy();
  await buyAndSubmit(jackpot, alice, 0, USD(5), firstDay, 95000);
  await settleDay(btcFeed, jackpot, 0, USD(5), firstDay, 94000);
  // Day two holds only the rollover and no predictions. At its
  // close the money rolls to day three immediately, with no feed
  // round and no grace wait, because no winner is possible.
  await advanceTo(firstDay + 2 * 86400);
  await jackpot.rolloverPool(0, USD(5), firstDay + 86400);
  const dayTwo = await jackpot.getPool(0, USD(5), firstDay + 86400);
  assert.equal(dayTwo.status, 2); // RolledOver
  assert.equal(dayTwo.rolledOverAmount.toNumber(), USD(5).toNumber());
  const dayThree = await jackpot.getPool(0, USD(5), firstDay + 2 * 86400);
  assert.equal(dayThree.rolloverIn.toNumber(), USD(5).toNumber());
  // A pool with predictions still cannot roll over early this way.
  await buyAndSubmit(jackpot, alice, 0, USD(5), firstDay + 2 * 86400, 95000);
  await advanceTo(firstDay + 3 * 86400);
  await assert.rejects(jackpot.rolloverPool(0, USD(5), firstDay + 2 * 86400));
});

test("malformed token return credits claimable and withdraw recovers", async () => {
  const { feeds, firstDay } = await deploy();
  const deployOne = async (artifact, signer, ...args) => {
    const contract = await new ethers.ContractFactory(
      artifact.abi, artifact.bytecode, signer).deploy(...args);
    await contract.deployed();
    return contract;
  };
  const badToken = await deployOne(artifacts.malformedToken, owner);
  const jackpot = await deployOne(artifacts.jackpot, owner,
    await owner.getAddress(), await treasury.getAddress(),
    await guardian.getAddress(), badToken.address,
    feeds.map((f) => f.address), firstDay, USD(1000));
  await jackpot.setPaused(false);
  await badToken.connect(alice).faucet(USD(100));
  await badToken.connect(alice).approve(jackpot.address, USD(100));
  await jackpot.connect(alice).buyTickets(USD(5), 2);
  // Refund transfer returns malformed data: the refund credits
  // claimable instead of reverting, and the box is still debited.
  await badToken.setTransferMode(1);
  await jackpot.connect(alice).refundTickets(USD(5), 2);
  const aliceAddr = await alice.getAddress();
  assert.equal((await jackpot.claimable(aliceAddr)).toNumber(), USD(10).toNumber());
  assert.equal((await jackpot.ticketBoxBalance(aliceAddr, USD(5))).toNumber(), 0);
  await assert.rejects(jackpot.connect(alice).withdraw());
  assert.equal((await jackpot.claimable(aliceAddr)).toNumber(), USD(10).toNumber());
  await badToken.setTransferMode(0);
  const before = await badToken.balanceOf(aliceAddr);
  await jackpot.connect(alice).withdraw();
  assert.equal((await badToken.balanceOf(aliceAddr)).sub(before).toNumber(), USD(10).toNumber());
});

test("player ticket ids page without an unbounded return", async () => {
  const { jackpot, firstDay } = await deploy();
  for (let i = 0; i < 3; i++) {
    await buyAndSubmit(jackpot, alice, i, USD(1), firstDay, 1000 + i);
  }
  const aliceAddr = await alice.getAddress();
  assert.equal((await jackpot.playerTicketCount(aliceAddr)).toNumber(), 3);
  const page = await jackpot.playerTicketIdsRange(aliceAddr, 1, 1);
  assert.deepEqual(page.map((n) => n.toNumber()), [1]);
  const tail = await jackpot.playerTicketIdsRange(aliceAddr, 2, 10);
  assert.deepEqual(tail.map((n) => n.toNumber()), [2]);
  assert.deepEqual(await jackpot.playerTicketIdsRange(aliceAddr, 3, 10), []);
  assert.deepEqual(await jackpot.playerTicketIdsRange(aliceAddr, 0, 0), []);
});

test("winning ticket claim: blocked winner credited claimable, paid once", async () => {
  const now = (await provider.getBlock("latest")).timestamp;
  const firstDay = Math.floor(now / 86400) * 86400 + 172800;
  const deployOne = async (art, signer, ...args) => {
    const c = await new ethers.ContractFactory(art.abi, art.bytecode, signer).deploy(...args);
    await c.deployed(); return c;
  };
  const token = await deployOne(artifacts.malformedToken, owner);
  const feeds = [];
  for (let i = 0; i < 7; i++) feeds.push(await deployOne(artifacts.feed, owner, 8));
  const jackpot = await deployOne(artifacts.jackpot, owner,
    await owner.getAddress(), await treasury.getAddress(),
    await guardian.getAddress(), token.address,
    feeds.map((f) => f.address), firstDay, USD(1000));
  await jackpot.setPaused(false);
  for (const p of [alice, bob]) {
    await token.connect(p).faucet(USD(1000));
    await token.connect(p).approve(jackpot.address, USD(1000));
  }
  for (const feed of feeds) await feed.pushRound(ethers.BigNumber.from(1000).mul(1e8), now);
  await buyAndSubmit(jackpot, alice, 0, USD(10), firstDay, 95000);
  await buyAndSubmit(jackpot, bob, 0, USD(10), firstDay, 94000);
  await settleDay(feeds[0], jackpot, 0, USD(10), firstDay, 95000);
  const aliceAddr = await alice.getAddress();
  await token.setBlockedRecipient(aliceAddr);
  await jackpot.connect(alice).claimTicket(0);
  // Pool 20, prize 18 credited exactly, treasury already paid 2.
  assert.equal((await jackpot.claimable(aliceAddr)).toNumber(), USD(18).toNumber());
  assert.equal((await token.balanceOf(await treasury.getAddress())).toNumber(), USD(2).toNumber());
  await assert.rejects(jackpot.connect(alice).claimTicket(0));
  await token.setBlockedRecipient(ethers.constants.AddressZero);
  const before = await token.balanceOf(aliceAddr);
  await jackpot.connect(alice).withdraw();
  assert.equal((await token.balanceOf(aliceAddr)).sub(before).toNumber(), USD(18).toNumber());
});
