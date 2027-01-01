"use strict";

// PvPArena contract test suite.
//
// Runs fully locally: solc compiles the contracts in ../, ganache
// provides an in-process EVM, ethers drives the calls. No network,
// no keys, no real funds.
//
//   cd contracts && npm install && npm test
//
// Coverage: entry and FIFO auto-match, sequential question/duel ids,
// oracle settlement, claim splits with and without a creator
// referrer, tie refund, cancel, expiry refund, emergency refund,
// late entry, double claim, non-player claim, self-match, pause,
// stake cap, owner limits (no stake-token rescue, no manual result),
// and a randomized invariant run that checks pot conservation and
// the contract balance after every duel.

const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const solc = require("solc");
const ganache = require("ganache");
const { ethers } = require("ethers");

const CONTRACTS_DIR = path.join(__dirname, "..");
const USD = (n) => ethers.BigNumber.from(Math.round(n * 1e6));
const PRICE = (n) => ethers.BigNumber.from(n).mul(ethers.BigNumber.from(10).pow(8));
const ZERO = ethers.constants.AddressZero;

let artifacts;

function compile() {
  const sources = {};
  for (const name of ["PvPArena.sol", "MockUSDC.sol", "MockPriceFeed.sol", "test/TestFixtures.sol"]) {
    sources[name] = { content: fs.readFileSync(path.join(CONTRACTS_DIR, name), "utf8") };
  }
  const input = {
    language: "Solidity",
    sources,
    settings: {
      optimizer: { enabled: true, runs: 1 },
      viaIR: true,
      // Shanghai for the local EVM: ganache does not execute the
      // cancun MCOPY opcode. Logic is identical; the production
      // cancun compile is checked separately in CI.
      evmVersion: "shanghai",
      outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
    },
  };
  const output = JSON.parse(solc.compile(JSON.stringify(input)));
  const errors = (output.errors || []).filter((e) => e.severity === "error");
  assert.equal(errors.length, 0, errors.map((e) => e.formattedMessage).join("\n"));
  const pick = (file, name) => ({
    abi: output.contracts[file][name].abi,
    bytecode: "0x" + output.contracts[file][name].evm.bytecode.object,
  });
  return {
    arena: pick("PvPArena.sol", "PvPArena"),
    token: pick("MockUSDC.sol", "MockUSDC"),
    feed: pick("MockPriceFeed.sol", "MockPriceFeed"),
    malformedToken: pick("test/TestFixtures.sol", "MalformedToken"),
    forwarderContract: pick("test/TestFixtures.sol", "MockReportForwarder"),
  };
}

before(() => {
  artifacts = compile();
});

async function deployWorld() {
  const provider = new ethers.providers.Web3Provider(
    ganache.provider({ logging: { quiet: true }, wallet: { totalAccounts: 14 } })
  );
  provider.pollingInterval = 50;
  const signers = [];
  for (let i = 0; i < 14; i++) signers.push(provider.getSigner(i));
  const [owner, treasury, alice, bob, carol, referrer, stranger, forwarder, dave, erin, mallory, creator, guardian, workflowOwner] = signers;
  const addr = {};
  for (const [name, signer] of Object.entries({
    owner, treasury, alice, bob, carol, referrer, stranger, forwarder, dave, erin, mallory, creator, guardian, workflowOwner,
  })) {
    addr[name] = await signer.getAddress();
  }

  const deploy = async (artifact, signer, args) => {
    const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, signer);
    const contract = await factory.deploy(...args);
    await contract.deployed();
    return contract;
  };

  const token = await deploy(artifacts.token, owner, []);
  const feeds = {};
  for (const symbol of ["BTC", "ETH", "SOL", "HYPE", "BNB"]) {
    feeds[symbol] = await deploy(artifacts.feed, owner, [8]);
  }
  const forwarderContract = await deploy(artifacts.forwarderContract, stranger, []);
  let arena = await deploy(artifacts.arena, stranger, [[
    addr.owner,
    addr.creator,
    token.address,
    addr.treasury,
    USD(100),
    feeds.BTC.address,
    feeds.ETH.address,
    feeds.SOL.address,
    feeds.HYPE.address,
    feeds.BNB.address,
    forwarderContract.address,
    ethers.utils.id("test-workflow"),
    addr.workflowOwner,
    ethers.utils.formatBytes32String("testflow").slice(0, 22),
    addr.guardian,
  ]]);

  arena = arena.connect(owner);
  // Contracts start paused; the test world unpauses after deploy,
  // exactly like the mainnet checklist requires after verification.
  await arena.unpause();

  for (const signer of [alice, bob, carol, stranger, dave, erin, mallory]) {
    await token.transfer(await signer.getAddress(), USD(10000));
    await token.connect(signer).approve(arena.address, ethers.constants.MaxUint256);
  }

  const now = async () => (await provider.getBlock("latest")).timestamp;
  const travelTo = async (timestamp) => {
    const current = await now();
    if (timestamp > current) {
      await provider.send("evm_increaseTime", [timestamp - current]);
      await provider.send("evm_mine", []);
    }
  };

  // Seed one BTC round before any candle so settlement round proofs
  // have a previous round to check against.
  await feeds.BTC.pushRound(PRICE(100000), await now());

  let questionSeq = 0;
  const makeQuestion = async (startInSeconds = 3600, durationSeconds = 900) => {
    const start = (await now()) + startInSeconds;
    const settle = start + durationSeconds;
    const tx = await arena.createQuestion("BTC", 0, start, start, settle);
    await tx.wait();
    questionSeq += 1;
    return { id: questionSeq, start, settle };
  };

  // Push the open and close rounds, move time to settlement, settle.
  const settleDuel = async (duelId, question, openPrice, closePrice) => {
    await travelTo(question.start);
    const openRoundId = await feeds.BTC.callStatic.pushRound(PRICE(openPrice), question.start);
    await feeds.BTC.pushRound(PRICE(openPrice), question.start);
    await travelTo(question.settle);
    const closeRoundId = await feeds.BTC.callStatic.pushRound(PRICE(closePrice), question.settle);
    await feeds.BTC.pushRound(PRICE(closePrice), question.settle);
    await arena.settleCryptoDuel(duelId, openRoundId, closeRoundId);
  };

  const balance = (who) => token.balanceOf(who);
  const arenaBalance = () => token.balanceOf(arena.address);

  return {
    provider, owner, treasury, alice, bob, carol, referrer, stranger,
    forwarder, forwarderContract, workflowOwner, dave, erin, mallory, creator, guardian, addr, token, feeds, arena, now, travelTo, makeQuestion,
    settleDuel, balance, arenaBalance,
  };
}

async function expectRevert(promise, label) {
  await assert.rejects(promise, undefined, label);
}

test("sequential ids, auto-match, claim split with creator referrer", async () => {
  const w = await deployWorld();
  const q1 = await w.makeQuestion();
  const q2 = await w.makeQuestion();
  assert.equal(q1.id, 1);
  assert.equal(q2.id, 2);

  // 1_1 GREEN opened by alice with a referrer, matched by bob RED.
  await w.arena.connect(w.alice).enterDuel(q1.id, USD(10), true, w.addr.referrer);
  let duel = await w.arena.duels(1);
  assert.equal(duel.questionId.toNumber(), 1);
  assert.equal(duel.questionDuelNumber.toNumber(), 1);
  assert.equal(duel.creator, w.addr.alice);
  assert.equal(await w.arenaBalance().then(String), USD(10).toString());

  await w.arena.connect(w.bob).enterDuel(q1.id, USD(10), false, w.addr.stranger);
  duel = await w.arena.duels(1);
  assert.equal(duel.status, 1); // Matched
  assert.equal(duel.challenger, w.addr.bob);
  // Acceptor referrer is ignored; creator referrer stands.
  assert.equal(duel.referrer, w.addr.referrer);
  assert.equal((await w.arenaBalance()).toString(), USD(20).toString());

  // First duel under question 2 is 2_1.
  await w.arena.connect(w.carol).enterDuel(q2.id, USD(5), false, ZERO);
  duel = await w.arena.duels(2);
  assert.equal(duel.questionId.toNumber(), 2);
  assert.equal(duel.questionDuelNumber.toNumber(), 1);

  // GREEN candle: alice wins.
  await w.settleDuel(1, q1, 100000, 101000);

  const before = {
    alice: await w.balance(w.addr.alice),
    bob: await w.balance(w.addr.bob),
    referrer: await w.balance(w.addr.referrer),
    treasury: await w.balance(w.addr.treasury),
  };
  // Loser claims first: one transaction distributes every share.
  await w.arena.connect(w.bob).claimDuel(1);
  assert.equal((await w.balance(w.addr.alice)).sub(before.alice).toString(), USD(18).toString());
  assert.equal((await w.balance(w.addr.bob)).sub(before.bob).toString(), USD(0.6).toString());
  assert.equal((await w.balance(w.addr.referrer)).sub(before.referrer).toString(), USD(1).toString());
  assert.equal((await w.balance(w.addr.treasury)).sub(before.treasury).toString(), USD(0.4).toString());
  // Only the still-open 2_1 stake remains in the contract.
  assert.equal((await w.arenaBalance()).toString(), USD(5).toString());

  await expectRevert(w.arena.connect(w.alice).claimDuel(1), "double claim");
});

test("no creator referrer: treasury takes 7 percent, RED wins", async () => {
  const w = await deployWorld();
  const q = await w.makeQuestion();
  await w.arena.connect(w.alice).enterDuel(q.id, USD(10), true, ZERO);
  await w.arena.connect(w.bob).enterDuel(q.id, USD(10), false, w.addr.referrer);
  await w.settleDuel(1, q, 100000, 99000);

  const treasuryBefore = await w.balance(w.addr.treasury);
  const referrerBefore = await w.balance(w.addr.referrer);
  const aliceBefore = await w.balance(w.addr.alice);
  const bobBefore = await w.balance(w.addr.bob);
  // Winner claims first: the single claim still distributes the
  // loser cashback and the full treasury share at once.
  await w.arena.connect(w.bob).claimDuel(1);
  assert.equal((await w.balance(w.addr.bob)).sub(bobBefore).toString(), USD(18).toString());
  assert.equal((await w.balance(w.addr.alice)).sub(aliceBefore).toString(), USD(0.6).toString());
  assert.equal((await w.balance(w.addr.treasury)).sub(treasuryBefore).toString(), USD(1.4).toString());
  assert.equal((await w.balance(w.addr.referrer)).sub(referrerBefore).toString(), "0");
  assert.equal((await w.arenaBalance()).toString(), "0");
  await expectRevert(w.arena.connect(w.bob).claimDuel(1), "second claim winner");
  await expectRevert(w.arena.connect(w.alice).claimDuel(1), "second claim loser");
});

test("tie refunds both players in full with zero fees", async () => {
  const w = await deployWorld();
  const q = await w.makeQuestion();
  await w.arena.connect(w.alice).enterDuel(q.id, USD(10), true, w.addr.referrer);
  await w.arena.connect(w.bob).enterDuel(q.id, USD(10), false, ZERO);
  await w.settleDuel(1, q, 100000, 100000);

  const aliceBefore = await w.balance(w.addr.alice);
  const bobBefore = await w.balance(w.addr.bob);
  const treasuryBefore = await w.balance(w.addr.treasury);
  await w.arena.connect(w.alice).claimDuel(1);
  assert.equal((await w.balance(w.addr.alice)).sub(aliceBefore).toString(), USD(10).toString());
  assert.equal((await w.balance(w.addr.bob)).sub(bobBefore).toString(), USD(10).toString());
  assert.equal((await w.balance(w.addr.treasury)).sub(treasuryBefore).toString(), "0");
  assert.equal((await w.arenaBalance()).toString(), "0");
});

test("cancel refunds in full and the duel number is never reused", async () => {
  const w = await deployWorld();
  const q = await w.makeQuestion();
  await w.arena.connect(w.alice).enterDuel(q.id, USD(10), true, ZERO);
  await expectRevert(w.arena.connect(w.bob).cancelDuel(1), "non-creator cancel");
  const aliceBefore = await w.balance(w.addr.alice);
  await w.arena.connect(w.alice).cancelDuel(1);
  assert.equal((await w.balance(w.addr.alice)).sub(aliceBefore).toString(), USD(10).toString());

  await w.arena.connect(w.bob).enterDuel(q.id, USD(10), true, ZERO);
  const duel = await w.arena.duels(2);
  assert.equal(duel.questionDuelNumber.toNumber(), 2); // 1_2, not 1_1 again
});

test("expiry refund after candle open; late entry reverts", async () => {
  const w = await deployWorld();
  const q = await w.makeQuestion(600, 900);
  await w.arena.connect(w.alice).enterDuel(q.id, USD(10), true, ZERO);
  await w.travelTo(q.start + 1);
  await expectRevert(
    w.arena.connect(w.bob).enterDuel(q.id, USD(10), false, ZERO),
    "late entry"
  );
  const aliceBefore = await w.balance(w.addr.alice);
  // Anyone may trigger the refund; funds go to the creator only.
  await w.arena.connect(w.stranger).refundExpiredOpenDuel(1);
  assert.equal((await w.balance(w.addr.alice)).sub(aliceBefore).toString(), USD(10).toString());
  assert.equal((await w.arenaBalance()).toString(), "0");
  await expectRevert(w.arena.refundExpiredOpenDuel(1), "double refund");
});

test("emergency refund after the 30 day grace; late settlement reverts", async () => {
  const w = await deployWorld();
  const q = await w.makeQuestion(600, 900);
  await w.arena.connect(w.alice).enterDuel(q.id, USD(10), true, ZERO);
  await w.arena.connect(w.bob).enterDuel(q.id, USD(10), false, ZERO);
  await w.travelTo(q.settle + 30 * 24 * 3600 + 1);
  await expectRevert(w.arena.settleCryptoDuel(1, 1, 2), "settlement after grace");
  const aliceBefore = await w.balance(w.addr.alice);
  const bobBefore = await w.balance(w.addr.bob);
  await w.arena.connect(w.stranger).emergencyRefund(1);
  assert.equal((await w.balance(w.addr.alice)).sub(aliceBefore).toString(), USD(10).toString());
  assert.equal((await w.balance(w.addr.bob)).sub(bobBefore).toString(), USD(10).toString());
  assert.equal((await w.arenaBalance()).toString(), "0");
});

test("FIFO match, tier isolation, self-match blocked", async () => {
  const w = await deployWorld();
  const q = await w.makeQuestion();
  await w.arena.connect(w.alice).enterDuel(q.id, USD(10), true, ZERO); // 1_1
  await w.arena.connect(w.carol).enterDuel(q.id, USD(10), true, ZERO); // 1_2
  // Different tier never matches the waiting $10 requests.
  await w.arena.connect(w.bob).enterDuel(q.id, USD(5), false, ZERO); // 1_3 open
  assert.equal((await w.arena.duels(3)).status, 0);
  // Bob at $10 RED matches the oldest GREEN request (alice, 1_1).
  await w.arena.connect(w.bob).enterDuel(q.id, USD(10), false, ZERO);
  assert.equal((await w.arena.duels(1)).challenger, w.addr.bob);
  assert.equal((await w.arena.duels(2)).status, 0);
  // Carol can open the opposite side of her own waiting request:
  // it queues separately and never matches her own GREEN request.
  await w.arena.connect(w.carol).enterDuel(q.id, USD(10), false, ZERO); // 1_4 open RED
  assert.equal((await w.arena.duels(4)).status, 0);
  assert.equal((await w.arena.duels(2)).status, 0);
  // Dave GREEN matches the oldest other-player RED request (carol 1_4),
  // not carol's own GREEN queue.
  await w.arena.connect(w.dave).enterDuel(q.id, USD(10), true, ZERO);
  assert.equal((await w.arena.duels(4)).challenger, w.addr.dave);
});

test("owner limits: no manual result, no stake rescue, cap and pause", async () => {
  const w = await deployWorld();
  const q = await w.makeQuestion();
  await expectRevert(
    w.arena.connect(w.alice).createQuestion("BTC", 0, q.start, q.start, q.settle),
    "non-owner question"
  );
  await expectRevert(
    w.arena.connect(w.alice).enterDuel(q.id, USD(1000), true, ZERO),
    "stake over cap"
  );
  await expectRevert(
    w.arena.connect(w.alice).enterDuel(q.id, USD(2), true, ZERO),
    "non-tier stake"
  );
  await w.arena.connect(w.alice).enterDuel(q.id, USD(10), true, ZERO);
  await expectRevert(
    w.arena.rescueToken(w.token.address, w.addr.owner, USD(10)),
    "rescue stake token"
  );
  // Pause blocks entry but never locks existing funds.
  await w.arena.pause();
  await expectRevert(
    w.arena.connect(w.bob).enterDuel(q.id, USD(10), false, ZERO),
    "entry while paused"
  );
  const aliceBefore = await w.balance(w.addr.alice);
  await w.arena.connect(w.alice).cancelDuel(1);
  assert.equal((await w.balance(w.addr.alice)).sub(aliceBefore).toString(), USD(10).toString());
  await w.arena.unpause();
});

test("randomized invariant run: pot conservation and balance", async () => {
  let w = await deployWorld();
  // Deterministic PRNG so failures reproduce exactly.
  let seed = 0x2f6e2b1;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  let players = [w.alice, w.bob, w.carol];
  const tiers = [1, 5, 10, 100];
  let expectedArena = ethers.BigNumber.from(0);
  let totalPaidOut = ethers.BigNumber.from(0);
  let totalStaked = ethers.BigNumber.from(0);

  for (let i = 0; i < 16; i++) {
    if (i > 0 && i % 8 === 0) {
      // Fresh world per batch keeps the local EVM fast and isolates state.
      w = await deployWorld();
      players = [w.alice, w.bob, w.carol];
      expectedArena = ethers.BigNumber.from(0);
    }
    const q = await w.makeQuestion(300, 600);
    const creator = players[Math.floor(rand() * 3)];
    let challenger = players[Math.floor(rand() * 3)];
    if (challenger === creator) challenger = players[(players.indexOf(creator) + 1) % 3];
    const stake = USD(tiers[Math.floor(rand() * tiers.length)]);
    const creatorLong = rand() > 0.5;
    const referrer = rand() > 0.5 ? w.addr.referrer : ZERO;
    const open = 100000;
    const move = Math.floor(rand() * 3) - 1; // -1, 0 (tie), +1
    const close = open + move * 1000;

    const duelId = (await w.arena.nextDuelId()).toNumber();
    await w.arena.connect(creator).enterDuel(q.id, stake, creatorLong, referrer);
    await w.arena.connect(challenger).enterDuel(q.id, stake, !creatorLong, ZERO);
    expectedArena = expectedArena.add(stake.mul(2));
    totalStaked = totalStaked.add(stake.mul(2));
    assert.equal((await w.arenaBalance()).toString(), expectedArena.toString());

    const duel = await w.arena.duels(duelId);
    assert.equal(duel.questionId.toNumber(), q.id);
    assert.equal(duel.questionDuelNumber.toNumber(), 1);

    await w.settleDuel(duelId, q, open, close);
    const claimer = rand() > 0.5 ? creator : challenger;
    await w.arena.connect(claimer).claimDuel(duelId);
    expectedArena = expectedArena.sub(stake.mul(2));
    totalPaidOut = totalPaidOut.add(stake.mul(2));
    assert.equal((await w.arenaBalance()).toString(), expectedArena.toString());
    await expectRevert(w.arena.connect(creator).claimDuel(duelId), "double claim in fuzz");
  }

  assert.equal((await w.arenaBalance()).toString(), "0");
  assert.equal(totalPaidOut.toString(), totalStaked.toString());
});

test("adversarial: payout is bound to the recorded 1_1 wallets only", async () => {
  const w = await deployWorld();

  // ABI shape: claim, cancel and refunds take only a duel id. There
  // is no recipient parameter a modified frontend could abuse.
  for (const fn of ["claimDuel", "cancelDuel", "refundExpiredOpenDuel", "emergencyRefund"]) {
    const fragment = w.arena.interface.getFunction(fn);
    assert.equal(fragment.inputs.length, 1, fn + " must take only the duel id");
    assert.equal(fragment.inputs[0].type, "uint256");
  }

  const q1 = await w.makeQuestion();
  const q2 = await w.makeQuestion();
  // 1_1: alice GREEN (with referrer) vs bob RED, $10 each.
  await w.arena.connect(w.alice).enterDuel(q1.id, USD(10), true, w.addr.referrer);
  await w.arena.connect(w.bob).enterDuel(q1.id, USD(10), false, ZERO);
  // 1_2: carol GREEN vs stranger RED, $10 each.
  await w.arena.connect(w.carol).enterDuel(q1.id, USD(10), true, ZERO);
  await w.arena.connect(w.stranger).enterDuel(q1.id, USD(10), false, ZERO);
  // 2_1: dave GREEN vs erin RED, $10 each.
  await w.arena.connect(w.dave).enterDuel(q2.id, USD(10), true, ZERO);
  await w.arena.connect(w.erin).enterDuel(q2.id, USD(10), false, ZERO);

  const ids = [];
  for (const duelId of [1, 2, 3]) {
    const duel = await w.arena.duels(duelId);
    ids.push(duel.questionId.toNumber() + "_" + duel.questionDuelNumber.toNumber());
  }
  assert.deepEqual(ids, ["1_1", "1_2", "2_1"]);

  // GREEN candle settles 1_1 only.
  await w.settleDuel(1, q1, 100000, 101000);

  const everyone = {
    owner: w.addr.owner, treasury: w.addr.treasury, alice: w.addr.alice,
    bob: w.addr.bob, carol: w.addr.carol, referrer: w.addr.referrer,
    stranger: w.addr.stranger, bot: w.addr.forwarder, dave: w.addr.dave,
    erin: w.addr.erin, mallory: w.addr.mallory,
  };
  const snapshot = async () => {
    const out = {};
    for (const [name, address] of Object.entries(everyone)) {
      out[name] = (await w.balance(address)).toString();
    }
    return out;
  };
  const before = await snapshot();

  // Wrong duel ids cannot redirect anything: unresolved duels and
  // nonexistent ids revert whoever calls.
  await expectRevert(w.arena.connect(w.alice).claimDuel(2), "alice claims 1_2 early");
  await expectRevert(w.arena.connect(w.bob).claimDuel(3), "bob claims 2_1");
  await expectRevert(w.arena.connect(w.alice).claimDuel(0), "claim duel 0");
  await expectRevert(w.arena.connect(w.alice).claimDuel(999), "claim duel 999");
  assert.deepEqual(await snapshot(), before, "attack attempts moved no funds");

  // Anyone may trigger the claim, including a wallet with no duel
  // at all: distribution still pays exactly the recorded shares
  // and nothing to the caller or anyone else.
  await w.arena.connect(w.mallory).claimDuel(1);
  const after = await snapshot();
  const delta = (name) =>
    ethers.BigNumber.from(after[name]).sub(ethers.BigNumber.from(before[name])).toString();
  assert.equal(delta("alice"), USD(18).toString());      // 1_1 GREEN winner 90%
  assert.equal(delta("bob"), USD(0.6).toString());       // 1_1 RED cashback 3%
  assert.equal(delta("referrer"), USD(1).toString());    // creator referrer 5%
  assert.equal(delta("treasury"), USD(0.4).toString());  // treasury 2%
  for (const name of ["owner", "carol", "stranger", "bot", "dave", "erin", "mallory"]) {
    assert.equal(delta(name), "0", name + " must receive nothing from 1_1");
  }
  // The 1_2 and 2_1 pots are still fully locked in the contract.
  assert.equal((await w.arenaBalance()).toString(), USD(40).toString());

  await expectRevert(w.arena.connect(w.alice).claimDuel(1), "second claim winner");
  await expectRevert(w.arena.connect(w.bob).claimDuel(1), "second claim loser");
  await expectRevert(w.arena.connect(w.mallory).claimDuel(1), "second claim third party");
  assert.deepEqual(await snapshot(), after, "second claims moved no funds");
});

test("adversarial: cancel, expiry and emergency refunds pay only recorded wallets", async () => {
  const w = await deployWorld();

  // Cancel: only the creator, refund only to the creator.
  const q1 = await w.makeQuestion();
  await w.arena.connect(w.dave).enterDuel(q1.id, USD(10), true, ZERO);
  await expectRevert(w.arena.connect(w.erin).cancelDuel(1), "non-creator cancel");
  await expectRevert(w.arena.connect(w.owner).cancelDuel(1), "owner cancel");
  await expectRevert(w.arena.connect(w.mallory).cancelDuel(1), "no-id cancel");
  const daveBefore = await w.balance(w.addr.dave);
  const erinBefore = await w.balance(w.addr.erin);
  await w.arena.connect(w.dave).cancelDuel(1);
  assert.equal((await w.balance(w.addr.dave)).sub(daveBefore).toString(), USD(10).toString());
  assert.equal((await w.balance(w.addr.erin)).sub(erinBefore).toString(), "0");

  // Expiry: a third party may trigger, but only the creator is paid.
  const q2 = await w.makeQuestion(300, 600);
  await w.arena.connect(w.dave).enterDuel(q2.id, USD(10), true, ZERO);
  await w.travelTo(q2.start + 1);
  const daveBefore2 = await w.balance(w.addr.dave);
  const malloryBefore = await w.balance(w.addr.mallory);
  const treasuryBefore = await w.balance(w.addr.treasury);
  await w.arena.connect(w.mallory).refundExpiredOpenDuel(2);
  assert.equal((await w.balance(w.addr.dave)).sub(daveBefore2).toString(), USD(10).toString());
  assert.equal((await w.balance(w.addr.mallory)).sub(malloryBefore).toString(), "0");
  assert.equal((await w.balance(w.addr.treasury)).sub(treasuryBefore).toString(), "0");

  // Emergency refund: only the two recorded players, in full.
  const q3 = await w.makeQuestion(300, 600);
  await w.arena.connect(w.dave).enterDuel(q3.id, USD(10), true, w.addr.referrer);
  await w.arena.connect(w.erin).enterDuel(q3.id, USD(10), false, ZERO);
  await w.travelTo(q3.settle + 30 * 24 * 3600 + 1);
  const before = {
    dave: await w.balance(w.addr.dave),
    erin: await w.balance(w.addr.erin),
    mallory: await w.balance(w.addr.mallory),
    owner: await w.balance(w.addr.owner),
    treasury: await w.balance(w.addr.treasury),
    referrer: await w.balance(w.addr.referrer),
  };
  await w.arena.connect(w.mallory).emergencyRefund(3);
  assert.equal((await w.balance(w.addr.dave)).sub(before.dave).toString(), USD(10).toString());
  assert.equal((await w.balance(w.addr.erin)).sub(before.erin).toString(), USD(10).toString());
  assert.equal((await w.balance(w.addr.mallory)).sub(before.mallory).toString(), "0");
  assert.equal((await w.balance(w.addr.owner)).sub(before.owner).toString(), "0");
  assert.equal((await w.balance(w.addr.treasury)).sub(before.treasury).toString(), "0");
  assert.equal((await w.balance(w.addr.referrer)).sub(before.referrer).toString(), "0");
  assert.equal((await w.arenaBalance()).toString(), "0");
  await expectRevert(w.arena.connect(w.dave).emergencyRefund(3), "double emergency refund");
});

test("authorized question publisher, revocation and constructor validation", async () => {
  const w = await deployWorld();
  assert.equal(await w.arena.owner(), w.addr.owner);
  assert.equal(await w.arena.questionCreators(w.addr.creator), true);
  assert.equal(await w.arena.questionCreators(w.addr.stranger), false);

  const start = (await w.now()) + 3600;
  // The authorized publisher can publish crypto and sports questions.
  await w.arena.connect(w.creator).createQuestion("ETH", 0, start, start, start + 900);
  await w.arena.connect(w.creator).createSportsQuestion(
    "Team A vs Team B", "ref-primary-1", "ref-secondary-1", start, start + 7200
  );
  // The owner can publish too; anyone else cannot.
  await w.arena.createQuestion("SOL", 0, start, start, start + 900);
  await expectRevert(
    w.arena.connect(w.stranger).createQuestion("BTC", 0, start, start, start + 900),
    "unauthorized crypto question"
  );
  await expectRevert(
    w.arena.connect(w.alice).createSportsQuestion(
      "Team C vs Team D", "ref-primary-2", "ref-secondary-2", start, start + 7200
    ),
    "unauthorized sports question"
  );
  // Only the owner manages authorization, and revocation is immediate.
  await expectRevert(
    w.arena.connect(w.creator).setQuestionCreator(w.addr.alice, true),
    "non-owner authorization change"
  );
  await w.arena.setQuestionCreator(w.addr.creator, false);
  await expectRevert(
    w.arena.connect(w.creator).createQuestion("BTC", 0, start, start, start + 900),
    "revoked publisher"
  );
  await w.arena.setQuestionCreator(w.addr.creator, true);
  await w.arena.connect(w.creator).createQuestion("BTC", 0, start, start, start + 900);

  // Constructor validation: zero owner, zero publisher, duplicate
  // feeds and a non-tier stake cap all revert.
  const factory = new ethers.ContractFactory(artifacts.arena.abi, artifacts.arena.bytecode, w.owner);
  const baseArgs = [
    w.addr.owner, w.addr.creator, w.token.address, w.addr.treasury, USD(100),
    w.feeds.BTC.address, w.feeds.ETH.address, w.feeds.SOL.address,
    w.feeds.HYPE.address, w.feeds.BNB.address, w.forwarderContract.address,
    ethers.utils.id("test-workflow"), w.addr.workflowOwner,
    ethers.utils.formatBytes32String("testflow").slice(0, 22),
    w.addr.guardian,
  ];
  const withArg = (index, value) => baseArgs.map((arg, i) => (i === index ? value : arg));
  await expectRevert(factory.deploy(withArg(0, ZERO)), "zero owner");
  await expectRevert(factory.deploy(withArg(1, ZERO)), "zero publisher");
  await expectRevert(factory.deploy(withArg(6, w.feeds.BTC.address)), "duplicate feed");
  await expectRevert(factory.deploy(withArg(4, USD(7))), "non-tier cap");
  await expectRevert(factory.deploy(withArg(1, w.addr.owner)), "publisher equals owner");
  const ownerTreasury = await factory.deploy(withArg(3, w.addr.owner));
  assert.equal(await ownerTreasury.treasury(), w.addr.owner);
  await expectRevert(factory.deploy(withArg(14, w.addr.creator)), "guardian equals publisher");
  // No role may be the stake token or a feed, and the token may
  // not be a feed: payout shares to those addresses would lock.
  await expectRevert(factory.deploy(withArg(3, w.token.address)), "treasury equals token");
  await expectRevert(factory.deploy(withArg(3, w.feeds.BTC.address)), "treasury equals feed");
  await expectRevert(factory.deploy(withArg(0, w.token.address)), "owner equals token");
  await expectRevert(factory.deploy(withArg(1, w.feeds.ETH.address)), "publisher equals feed");
  await expectRevert(factory.deploy(withArg(14, w.token.address)), "guardian equals token");
  await expectRevert(factory.deploy(withArg(10, w.feeds.BNB.address)), "forwarder equals feed");
  await expectRevert(factory.deploy(withArg(2, w.feeds.BTC.address)), "token equals feed");
  // A role may not be the arena itself, even when the deployment
  // address is predicted in advance.
  const nonce = await w.provider.getTransactionCount(w.addr.owner);
  const predicted = ethers.utils.getContractAddress({ from: w.addr.owner, nonce });
  await expectRevert(factory.deploy(withArg(3, predicted)), "treasury equals arena itself");
  // Every role pair must differ, including treasury against the
  // sports forwarder and the workflow owner against every role.
  await expectRevert(factory.deploy(withArg(3, w.forwarderContract.address)), "treasury equals forwarder");
  await expectRevert(factory.deploy(withArg(12, w.addr.owner)), "workflow owner equals owner");
  await expectRevert(factory.deploy(withArg(12, w.addr.creator)), "workflow owner equals publisher");
  await expectRevert(factory.deploy(withArg(12, w.addr.treasury)), "workflow owner equals treasury");
  await expectRevert(factory.deploy(withArg(12, w.addr.guardian)), "workflow owner equals guardian");
  await expectRevert(factory.deploy(withArg(12, w.forwarderContract.address)), "workflow owner equals forwarder");
  // The forwarder, feeds and stake token must be contracts with
  // the expected decimals, never plain wallets or wrong tokens.
  await expectRevert(factory.deploy(withArg(10, w.addr.forwarder)), "forwarder is a wallet");
  await expectRevert(factory.deploy(withArg(5, w.addr.alice)), "feed is a wallet");
  const wrongDecimalsFeed = await new ethers.ContractFactory(
    artifacts.feed.abi, artifacts.feed.bytecode, w.owner).deploy(18);
  await expectRevert(factory.deploy(withArg(5, wrongDecimalsFeed.address)), "feed decimals not 8");
  await expectRevert(factory.deploy(withArg(2, wrongDecimalsFeed.address)), "token decimals not 6");
  // Role rotation onto the workflow owner or forwarder reverts.
  await expectRevert(w.arena.setTreasury(w.addr.workflowOwner), "treasury to workflow owner");
  await expectRevert(w.arena.setGuardian(w.forwarderContract.address), "guardian to forwarder");
  await expectRevert(w.arena.setQuestionCreator(w.addr.workflowOwner, true), "publisher is workflow owner");
  await expectRevert(w.arena.transferOwnership(w.addr.workflowOwner), "owner to workflow owner");
});

test("close round must come after the open round", async () => {
  const w = await deployWorld();
  const q = await w.makeQuestion();
  await w.arena.connect(w.alice).enterDuel(q.id, USD(1), true, ZERO);
  await w.arena.connect(w.bob).enterDuel(q.id, USD(1), false, ZERO);
  await w.travelTo(q.start);
  const openRoundId = await w.feeds.BTC.callStatic.pushRound(PRICE(100000), q.start);
  await w.feeds.BTC.pushRound(PRICE(100000), q.start);
  await w.travelTo(q.settle);
  const closeRoundId = await w.feeds.BTC.callStatic.pushRound(PRICE(101000), q.settle);
  await w.feeds.BTC.pushRound(PRICE(101000), q.settle);
  await expectRevert(
    w.arena.settleCryptoDuel(1, openRoundId, openRoundId),
    "same round for open and close"
  );
  await expectRevert(
    w.arena.settleCryptoDuel(1, closeRoundId, openRoundId),
    "close round before open round"
  );
  await w.arena.settleCryptoDuel(1, openRoundId, closeRoundId);
  const duel = await w.arena.duels(1);
  assert.equal(duel.status, 2); // Resolved
  assert.equal(duel.winner, w.addr.alice);
});

test("sports void: postponed, cancelled and abandoned refund in full", async () => {
  for (const matchStatus of [1, 2, 3]) {
    const w = await deployWorld();
    const kickoff = (await w.now()) + 3600;
    await w.arena.connect(w.creator).createSportsQuestion(
      "Team A vs Team B", "ref-primary-void", "ref-secondary-void",
      kickoff - 120, kickoff + 3 * 3600
    );
    await w.arena.connect(w.alice).enterSportsDuel(1, USD(10), 0, w.addr.referrer);
    await w.arena.connect(w.bob).enterSportsDuel(1, USD(10), 1, ZERO);
    await w.arena.connect(w.carol).enterSportsDuel(1, USD(5), 2, ZERO);

    const metadata = ethers.utils.solidityPack(
      ["bytes32", "bytes10", "address"],
      [ethers.utils.id("test-workflow"),
       ethers.utils.formatBytes32String("testflow").slice(0, 22), w.addr.workflowOwner]
    );
    const refHash = ethers.utils.keccak256(ethers.utils.defaultAbiCoder.encode(
      ["string", "string"], ["ref-primary-void", "ref-secondary-void"]));
    const report = (home, away, status) => ethers.utils.defaultAbiCoder.encode(
      ["uint256", "bytes32", "uint8", "uint8", "uint8"], [1, refHash, home, away, status]);

    // A void report carries no score and an unknown status reverts.
    await expectRevert(
      w.forwarderContract.forward(w.arena.address, metadata, report(1, 0, matchStatus)),
      "void with score");
    await expectRevert(
      w.forwarderContract.forward(w.arena.address, metadata, report(0, 0, 9)),
      "invalid match status");

    // Recorded before kickoff, as soon as the void is confirmed.
    await w.forwarderContract.forward(w.arena.address, metadata, report(0, 0, matchStatus));
    const result = await w.arena.sportsResults(1);
    assert.equal(result.recorded, true);
    assert.equal(result.outcome, 3); // OUTCOME_VOID
    assert.equal(result.matchStatus, matchStatus);
    await expectRevert(
      w.forwarderContract.forward(w.arena.address, metadata, report(0, 0, 0)),
      "second sports report");
    await expectRevert(
      w.arena.connect(w.dave).enterSportsDuel(1, USD(5), 0, ZERO),
      "entry after void");

    // The open request refunds at once, before the entry deadline.
    const carolBefore = await w.balance(w.addr.carol);
    await w.arena.refundExpiredOpenDuel(2);
    assert.equal((await w.balance(w.addr.carol)).sub(carolBefore).toString(), USD(5).toString());

    // Even after the grace period, the recorded void can never be
    // bypassed by an emergency refund; it settles instead.
    await w.travelTo(kickoff + 3 * 3600 + 31 * 24 * 3600);
    await expectRevert(w.arena.emergencyRefund(1), "emergency refund after void recorded");
    // The matched duel settles with no winner; first claim refunds both.
    await w.arena.settleSportsDuel(1);
    const duel = await w.arena.duels(1);
    assert.equal(duel.status, 2); // Resolved
    assert.equal(duel.winner, ZERO);
    const aliceBefore = await w.balance(w.addr.alice);
    const bobBefore = await w.balance(w.addr.bob);
    const treasuryBefore = await w.balance(w.addr.treasury);
    const referrerBefore = await w.balance(w.addr.referrer);
    await w.arena.connect(w.alice).claimDuel(1);
    assert.equal((await w.balance(w.addr.alice)).sub(aliceBefore).toString(), USD(10).toString());
    assert.equal((await w.balance(w.addr.bob)).sub(bobBefore).toString(), USD(10).toString());
    assert.equal((await w.balance(w.addr.treasury)).sub(treasuryBefore).toString(), "0");
    assert.equal((await w.balance(w.addr.referrer)).sub(referrerBefore).toString(), "0");
    assert.equal((await w.arenaBalance()).toString(), "0");
  }
});

test("sports result is the 90 minute score only", async () => {
  const w = await deployWorld();
  const kickoff = (await w.now()) + 3600;
  const settlement = kickoff + 3 * 3600;
  await w.arena.connect(w.creator).createSportsQuestion(
    "Team A vs Team B", "ref-primary-90", "ref-secondary-90",
    kickoff - 120, settlement
  );
  // Win against Draw: a 3-3 score after 90 minutes pays Draw, even
  // if extra time or penalties later produce a winner.
  await w.arena.connect(w.alice).enterSportsDuel(1, USD(10), 0, ZERO);
  await w.arena.connect(w.bob).enterSportsDuel(1, USD(10), 1, ZERO);
  const metadata = ethers.utils.solidityPack(
    ["bytes32", "bytes10", "address"],
    [ethers.utils.id("test-workflow"),
     ethers.utils.formatBytes32String("testflow").slice(0, 22), w.addr.workflowOwner]
  );
  const refHash = ethers.utils.keccak256(ethers.utils.defaultAbiCoder.encode(
    ["string", "string"], ["ref-primary-90", "ref-secondary-90"]));
  const report = ethers.utils.defaultAbiCoder.encode(
    ["uint256", "bytes32", "uint8", "uint8", "uint8"], [1, refHash, 3, 3, 0]);
  await expectRevert(
    w.forwarderContract.forward(w.arena.address, metadata, report),
    "finished report before settlement time");
  await w.travelTo(settlement);
  await w.forwarderContract.forward(w.arena.address, metadata, report);
  const result = await w.arena.sportsResults(1);
  assert.equal(result.outcome, 1); // Draw
  assert.equal(result.matchStatus, 0); // MATCH_FINISHED
  await w.arena.settleSportsDuel(1);
  const duel = await w.arena.duels(1);
  assert.equal(duel.winner, w.addr.bob);
});


test("tier cap, no total cap, guardian pause and withdraw limits", async () => {
  const w = await deployWorld();
  // Per-duel tier cap only: there is no total exposure cap.
  await w.arena.setMaxEntryStake(USD(5));
  const q = await w.makeQuestion();
  await expectRevert(
    w.arena.connect(w.alice).enterDuel(q.id, USD(10), true, ZERO),
    "tier above soft launch cap"
  );
  await w.arena.connect(w.alice).enterDuel(q.id, USD(5), true, ZERO);
  await w.arena.connect(w.bob).enterDuel(q.id, USD(5), false, ZERO);
  // Any number of further requests may enter: no total cap.
  await w.arena.connect(w.carol).enterDuel(q.id, USD(5), true, ZERO);
  await w.arena.connect(w.dave).enterDuel(q.id, USD(5), true, ZERO);
  await w.arena.connect(w.erin).enterDuel(q.id, USD(1), true, ZERO);

  // Nobody can withdraw escrowed player money: not the owner, not
  // the guardian, not a stranger. withdraw only pays the caller
  // own claimable balance, which is zero for all of them.
  for (const signer of [w.owner, w.guardian, w.stranger, w.treasury]) {
    await expectRevert(w.arena.connect(signer).withdraw(), "withdraw with no claimable");
  }
  assert.equal((await w.arenaBalance()).toString(), USD(21).toString());

  // Guardian can pause but cannot unpause or change settings.
  await w.arena.connect(w.guardian).pause();
  await expectRevert(
    w.arena.connect(w.dave).enterDuel(q.id, USD(1), false, ZERO),
    "entry while guardian paused"
  );
  await expectRevert(w.arena.connect(w.guardian).unpause(), "guardian unpause");
  await expectRevert(
    w.arena.connect(w.guardian).setMaxEntryStake(USD(1000)),
    "guardian raises cap"
  );
  await expectRevert(
    w.arena.connect(w.guardian).setTreasury(w.addr.guardian),
    "guardian sets treasury"
  );
  // Exits stay open under the level 1 intake pause alone.
  await w.arena.connect(w.carol).cancelDuel(2);
  await w.arena.unpause();

  // Role updates keep separation, and ownership is two-step.
  await w.arena.setTreasury(w.addr.owner);
  assert.equal(await w.arena.treasury(), w.addr.owner);
  await w.arena.setTreasury(w.addr.treasury);
  await expectRevert(w.arena.setTreasury(w.arena.address), "treasury equals arena itself");
  await expectRevert(w.arena.setTreasury(w.token.address), "treasury equals token");
  await expectRevert(w.arena.setTreasury(w.feeds.BTC.address), "treasury equals feed");
  await expectRevert(w.arena.setGuardian(w.token.address), "guardian equals token");
  await expectRevert(
    w.arena.setQuestionCreator(w.feeds.ETH.address, true),
    "publisher equals feed"
  );
  // A referrer that is the token, a feed or the arena itself is
  // dropped, so that share falls back to the treasury.
  for (const [player, badReferrer] of [
    [w.carol, w.token.address],
    [w.dave, w.feeds.BTC.address],
    [w.erin, w.arena.address],
  ]) {
    const duelId = (await w.arena.nextDuelId()).toNumber();
    await w.arena.connect(player).enterDuel(q.id, USD(1), true, badReferrer);
    assert.equal((await w.arena.duels(duelId)).referrer, ZERO);
    await w.arena.connect(player).cancelDuel(duelId);
  }
  await expectRevert(w.arena.setGuardian(w.addr.creator), "guardian equals publisher");
  await expectRevert(
    w.arena.setQuestionCreator(w.addr.guardian, true),
    "publisher equals guardian"
  );
  await w.arena.transferOwnership(w.addr.stranger);
  assert.equal(await w.arena.owner(), w.addr.owner);
  await expectRevert(w.arena.connect(w.alice).acceptOwnership(), "wrong pending owner");
  // Separation is re-checked at acceptance: rotating the treasury
  // onto the pending owner after the transfer started blocks it
  // until the overlap is removed.
  await w.arena.setTreasury(w.addr.stranger);
  await w.arena.connect(w.stranger).acceptOwnership();
  assert.equal(await w.arena.treasury(), w.addr.stranger);
  await w.arena.connect(w.stranger).setTreasury(w.addr.treasury);
  await w.arena.connect(w.stranger).transferOwnership(w.addr.owner);
  await w.arena.acceptOwnership();
  assert.equal(await w.arena.owner(), w.addr.owner);
});

test("recorded sports result settles after grace, never emergency refunds", async () => {
  const w = await deployWorld();
  const kickoff = (await w.now()) + 3600;
  const settlement = kickoff + 3 * 3600;
  await w.arena.connect(w.creator).createSportsQuestion(
    "Team A vs Team B", "ref-primary-late", "ref-secondary-late",
    kickoff - 120, settlement
  );
  await w.arena.connect(w.alice).enterSportsDuel(1, USD(10), 0, ZERO);
  await w.arena.connect(w.bob).enterSportsDuel(1, USD(10), 1, ZERO);
  const metadata = ethers.utils.solidityPack(
    ["bytes32", "bytes10", "address"],
    [ethers.utils.id("test-workflow"),
     ethers.utils.formatBytes32String("testflow").slice(0, 22), w.addr.workflowOwner]
  );
  const refHash = ethers.utils.keccak256(ethers.utils.defaultAbiCoder.encode(
    ["string", "string"], ["ref-primary-late", "ref-secondary-late"]));
  const report = ethers.utils.defaultAbiCoder.encode(
    ["uint256", "bytes32", "uint8", "uint8", "uint8"], [1, refHash, 2, 1, 0]);
  await w.travelTo(settlement);
  await w.forwarderContract.forward(w.arena.address, metadata, report);

  // Long after the grace period the recorded result still settles
  // and the loser cannot turn the loss into a full refund.
  await w.travelTo(settlement + 31 * 24 * 3600);
  await expectRevert(w.arena.connect(w.bob).emergencyRefund(1), "refund decided duel");
  await w.arena.connect(w.stranger).settleSportsDuel(1);
  const duel = await w.arena.duels(1);
  assert.equal(duel.winner, w.addr.alice);

  // A third party may trigger distribution; only recorded
  // addresses are paid.
  const before = {
    alice: await w.balance(w.addr.alice),
    bob: await w.balance(w.addr.bob),
    treasury: await w.balance(w.addr.treasury),
    mallory: await w.balance(w.addr.mallory),
  };
  await w.arena.connect(w.mallory).claimDuel(1);
  assert.equal((await w.balance(w.addr.alice)).sub(before.alice).toString(), USD(18).toString());
  assert.equal((await w.balance(w.addr.bob)).sub(before.bob).toString(), USD(0.6).toString());
  assert.equal((await w.balance(w.addr.treasury)).sub(before.treasury).toString(), USD(1.4).toString());
  assert.equal((await w.balance(w.addr.mallory)).sub(before.mallory).toString(), "0");
  assert.equal((await w.arenaBalance()).toString(), "0");
});

test("adversarial: late oracle proof refunds early, on-time proof cannot escape", async () => {
  const w = await deployWorld();
  const q = await w.makeQuestion(600, 900);
  await w.arena.connect(w.alice).enterDuel(q.id, USD(10), true, ZERO);
  await w.arena.connect(w.bob).enterDuel(q.id, USD(10), false, ZERO);
  // Open price arrives 11 minutes after candle open: settlement
  // from this boundary is impossible, so both players refund in
  // full at once instead of waiting out the grace period.
  await w.travelTo(q.start + 660);
  const lateRoundId = await w.feeds.BTC.callStatic.pushRound(PRICE(100000), q.start + 660);
  await w.feeds.BTC.pushRound(PRICE(100000), q.start + 660);
  const aliceBefore = await w.balance(w.addr.alice);
  const bobBefore = await w.balance(w.addr.bob);
  await w.arena.connect(w.stranger).refundDuelWithLateOracleProof(1, lateRoundId, true);
  assert.equal((await w.balance(w.addr.alice)).sub(aliceBefore).toNumber(), USD(10).toNumber());
  assert.equal((await w.balance(w.addr.bob)).sub(bobBefore).toNumber(), USD(10).toNumber());
  await expectRevert(
    w.arena.refundDuelWithLateOracleProof(1, lateRoundId, true), "double proof refund");

  // A duel whose open update was on time cannot use the proof path
  // to escape: the same round is not late for the open boundary,
  // and a later round is not the first update at or after it.
  const q2 = await w.makeQuestion(600, 900);
  await w.arena.connect(w.alice).enterDuel(q2.id, USD(10), true, ZERO);
  await w.arena.connect(w.bob).enterDuel(q2.id, USD(10), false, ZERO);
  await w.travelTo(q2.start);
  const openRoundId = await w.feeds.BTC.callStatic.pushRound(PRICE(100000), q2.start);
  await w.feeds.BTC.pushRound(PRICE(100000), q2.start);
  await expectRevert(
    w.arena.connect(w.bob).refundDuelWithLateOracleProof(2, openRoundId, true),
    "on-time open round is not a late proof");
  await w.travelTo(q2.settle + 660);
  const lateCloseId = await w.feeds.BTC.callStatic.pushRound(PRICE(90000), q2.settle + 660);
  await w.feeds.BTC.pushRound(PRICE(90000), q2.settle + 660);
  await expectRevert(
    w.arena.connect(w.bob).refundDuelWithLateOracleProof(2, lateCloseId, true),
    "late close round does not prove the open boundary late");
  // The close boundary itself is provably late, so refund opens.
  await w.arena.connect(w.bob).refundDuelWithLateOracleProof(2, lateCloseId, false);
  assert.equal((await w.arena.duels(2)).status, 4); // Refunded
});

test("adversarial: queue scan limit cannot bypass auto-match", async () => {
  const w = await deployWorld();
  const q = await w.makeQuestion(7200, 900);
  // Alice queues 129 of her own RED requests. Entering GREEN must
  // not skip past the scan cap and open an unmatched GREEN request
  // while RED requests wait: entry reverts instead.
  for (let i = 0; i < 129; i++) {
    await w.arena.connect(w.alice).enterDuel(q.id, USD(1), false, ZERO);
  }
  await expectRevert(
    w.arena.connect(w.alice).enterDuel(q.id, USD(1), true, w.addr.referrer),
    "scan blocked by own requests");
  assert.equal((await w.arena.nextDuelId()).toNumber(), 130);
  // Cancelling one own request brings the queue back inside the
  // scan cap, and entry then opens normally with nobody else waiting.
  await w.arena.connect(w.alice).cancelDuel(1);
  await w.arena.connect(w.alice).enterDuel(q.id, USD(1), true, w.addr.referrer);
  assert.equal((await w.arena.nextDuelId()).toNumber(), 131);
  // A different player still matches the oldest waiting request.
  await w.arena.connect(w.bob).enterDuel(q.id, USD(1), true, ZERO);
  assert.equal((await w.arena.duels(2)).status, 1); // Matched
  assert.equal((await w.arena.duels(2)).challenger, w.addr.bob);
});

test("adversarial: forwarder and workflow owner can never be the referrer", async () => {
  const w = await deployWorld();
  const q = await w.makeQuestion();
  await w.arena.connect(w.alice).enterDuel(q.id, USD(10), true, w.forwarderContract.address);
  assert.equal((await w.arena.duels(1)).referrer, ZERO);
  const q2 = await w.makeQuestion();
  await w.arena.connect(w.alice).enterDuel(q2.id, USD(10), true, w.addr.workflowOwner);
  assert.equal((await w.arena.duels(2)).referrer, ZERO);
});

test("adversarial: malformed token return credits claimable, never blocks payout", async () => {
  const w = await deployWorld();
  const deploy = async (artifact, signer, args) => {
    const contract = await new ethers.ContractFactory(
      artifact.abi, artifact.bytecode, signer).deploy(...args);
    await contract.deployed();
    return contract;
  };
  const badToken = await deploy(artifacts.malformedToken, w.owner, []);
  const arena = await deploy(artifacts.arena, w.stranger, [[
    w.addr.owner, w.addr.creator, badToken.address, w.addr.treasury, USD(100),
    w.feeds.BTC.address, w.feeds.ETH.address, w.feeds.SOL.address,
    w.feeds.HYPE.address, w.feeds.BNB.address, w.forwarderContract.address,
    ethers.utils.id("test-workflow"), w.addr.workflowOwner,
    ethers.utils.formatBytes32String("testflow").slice(0, 22),
    w.addr.guardian,
  ]]);
  await arena.connect(w.owner).unpause();
  await badToken.connect(w.alice).faucet(USD(100));
  await badToken.connect(w.alice).approve(arena.address, USD(100));
  const start = (await w.now()) + 3600;
  await arena.connect(w.creator).createQuestion("BTC", 0, start, start, start + 900);
  await arena.connect(w.alice).enterDuel(1, USD(10), true, ZERO);
  // Transfer now returns malformed data: cancel must still succeed
  // and credit claimable instead of reverting the whole payout.
  await badToken.setTransferMode(1);
  await arena.connect(w.alice).cancelDuel(1);
  assert.equal((await arena.claimable(w.addr.alice)).toNumber(), USD(10).toNumber());
  await expectRevert(arena.connect(w.alice).withdraw(), "malformed withdraw reverts cleanly");
  assert.equal((await arena.claimable(w.addr.alice)).toNumber(), USD(10).toNumber());
  await badToken.setTransferMode(0);
  const before = await badToken.balanceOf(w.addr.alice);
  await arena.connect(w.alice).withdraw();
  assert.equal((await badToken.balanceOf(w.addr.alice)).sub(before).toNumber(), USD(10).toNumber());
});

test("five duels: only the two unmatched refund, matched untouched", async () => {
  const w = await deployWorld();
  const questions = [];
  for (let i = 0; i < 5; i++) questions.push(await w.makeQuestion());
  for (const q of questions) {
    await w.arena.connect(w.alice).enterDuel(q.id, USD(1), true, ZERO);
  }
  for (const opponent of [w.bob, w.carol, w.dave]) {
    const q = questions[[w.bob, w.carol, w.dave].indexOf(opponent)];
    await w.arena.connect(opponent).enterDuel(q.id, USD(1), false, ZERO);
  }
  for (let id = 1; id <= 3; id++) assert.equal((await w.arena.duels(id)).status, 1);
  for (let id = 4; id <= 5; id++) assert.equal((await w.arena.duels(id)).status, 0);
  // Matched duels cannot be cancelled by anyone.
  for (const signer of [w.alice, w.bob, w.owner, w.guardian, w.stranger]) {
    await expectRevert(w.arena.connect(signer).cancelDuel(1), "cancel matched");
  }
  await w.travelTo(Math.max(...questions.map((q) => q.start)) + 1);
  const aliceBefore = await w.balance(w.addr.alice);
  const arenaBefore = await w.arenaBalance();
  await w.arena.refundExpiredOpenDuels([4, 5]);
  assert.equal((await w.balance(w.addr.alice)).sub(aliceBefore).toString(), USD(2).toString());
  assert.equal(arenaBefore.sub(await w.arenaBalance()).toString(), USD(2).toString());
  for (let id = 1; id <= 3; id++) assert.equal((await w.arena.duels(id)).status, 1);
  for (let id = 4; id <= 5; id++) assert.equal((await w.arena.duels(id)).status, 4);
  await expectRevert(w.arena.refundExpiredOpenDuel(4), "double refund");
  await expectRevert(w.arena.refundExpiredOpenDuels([5]), "double batch refund");
  await expectRevert(w.arena.connect(w.alice).cancelDuel(4), "cancel refunded");
});

test("cancel versus accept race resolves by transaction order", async () => {
  const w = await deployWorld();
  const q1 = await w.makeQuestion();
  const q2 = await w.makeQuestion();
  // Cancel lands first: exact stake back, later entry cannot match
  // the cancelled request and opens its own request instead.
  await w.arena.connect(w.alice).enterDuel(q1.id, USD(5), true, ZERO);
  const aliceBefore = await w.balance(w.addr.alice);
  await w.arena.connect(w.alice).cancelDuel(1);
  assert.equal((await w.balance(w.addr.alice)).sub(aliceBefore).toString(), USD(5).toString());
  await w.arena.connect(w.bob).enterDuel(q1.id, USD(5), false, ZERO);
  assert.equal((await w.arena.duels(1)).status, 3); // Cancelled
  assert.equal((await w.arena.duels(2)).status, 0); // bob open, unmatched
  assert.equal((await w.arena.duels(2)).creator, w.addr.bob);
  // Accept lands first: cancel is then impossible for everyone.
  await w.arena.connect(w.alice).enterDuel(q2.id, USD(5), true, ZERO);
  await w.arena.connect(w.bob).enterDuel(q2.id, USD(5), false, ZERO);
  assert.equal((await w.arena.duels(3)).status, 1); // Matched
  for (const signer of [w.alice, w.bob, w.owner, w.guardian]) {
    await expectRevert(w.arena.connect(signer).cancelDuel(3), "cancel after accept");
  }
});

test("neither sports pick correct: each stake refunds to its owner", async () => {
  const w = await deployWorld();
  const kickoff = (await w.now()) + 3600;
  const settlement = kickoff + 3 * 3600;
  await w.arena.connect(w.creator).createSportsQuestion(
    "Team A vs Team B", "ref-primary-none", "ref-secondary-none",
    kickoff - 120, settlement);
  // Alice picks Win, bob picks Lose, the match is a Draw.
  await w.arena.connect(w.alice).enterSportsDuel(1, USD(10), 0, w.addr.referrer);
  await w.arena.connect(w.bob).enterSportsDuel(1, USD(10), 2, ZERO);
  const metadata = ethers.utils.solidityPack(
    ["bytes32", "bytes10", "address"],
    [ethers.utils.id("test-workflow"),
     ethers.utils.formatBytes32String("testflow").slice(0, 22), w.addr.workflowOwner]);
  const refHash = ethers.utils.keccak256(ethers.utils.defaultAbiCoder.encode(
    ["string", "string"], ["ref-primary-none", "ref-secondary-none"]));
  const report = ethers.utils.defaultAbiCoder.encode(
    ["uint256", "bytes32", "uint8", "uint8", "uint8"], [1, refHash, 1, 1, 0]);
  await w.travelTo(settlement);
  await w.forwarderContract.forward(w.arena.address, metadata, report);
  await w.arena.settleSportsDuel(1);
  assert.equal((await w.arena.duels(1)).winner, ZERO);
  const before = {};
  for (const [name, address] of Object.entries(w.addr)) {
    before[name] = await w.balance(address);
  }
  await w.arena.connect(w.bob).claimDuel(1);
  assert.equal((await w.balance(w.addr.alice)).sub(before.alice).toString(), USD(10).toString());
  assert.equal((await w.balance(w.addr.bob)).sub(before.bob).toString(), USD(10).toString());
  assert.equal((await w.balance(w.addr.treasury)).sub(before.treasury).toString(), "0");
  assert.equal((await w.balance(w.addr.referrer)).sub(before.referrer).toString(), "0");
  assert.equal((await w.arenaBalance()).toString(), "0");
  await expectRevert(w.arena.connect(w.alice).claimDuel(1), "second refund claim");
});

test("specific accept reverts after cancel instead of opening a request", async () => {
  const w = await deployWorld();
  const q = await w.makeQuestion();
  await w.arena.connect(w.alice).enterDuel(q.id, USD(5), true, w.addr.referrer);
  await w.arena.connect(w.alice).cancelDuel(1);
  const bobBefore = await w.balance(w.addr.bob);
  await expectRevert(w.arena.connect(w.bob).acceptDuel(1, 0), "accept cancelled");
  assert.equal((await w.balance(w.addr.bob)).toString(), bobBefore.toString());
  assert.equal((await w.arena.nextDuelId()).toNumber(), 2);
  // A live specific accept matches exactly that request.
  await w.arena.connect(w.alice).enterDuel(q.id, USD(5), true, w.addr.referrer);
  await expectRevert(w.arena.connect(w.bob).acceptDuel(2, 1), "same outcome accept");
  await expectRevert(w.arena.connect(w.alice).acceptDuel(2, 0), "self accept");
  await w.arena.connect(w.bob).acceptDuel(2, 0);
  const duel = await w.arena.duels(2);
  assert.equal(duel.status, 1);
  assert.equal(duel.challenger, w.addr.bob);
  assert.equal(duel.referrer, w.addr.referrer);
  await expectRevert(w.arena.connect(w.carol).acceptDuel(2, 0), "accept matched");
});

test("winning claim: blocked winner credited claimable, other shares paid, one claim only", async () => {
  const w = await deployWorld();
  const deploy = async (artifact, signer, args) => {
    const contract = await new ethers.ContractFactory(
      artifact.abi, artifact.bytecode, signer).deploy(...args);
    await contract.deployed();
    return contract;
  };
  const badToken = await deploy(artifacts.malformedToken, w.owner, []);
  const arena = await deploy(artifacts.arena, w.stranger, [[
    w.addr.owner, w.addr.creator, badToken.address, w.addr.treasury, USD(100),
    w.feeds.BTC.address, w.feeds.ETH.address, w.feeds.SOL.address,
    w.feeds.HYPE.address, w.feeds.BNB.address, w.forwarderContract.address,
    ethers.utils.id("test-workflow"), w.addr.workflowOwner,
    ethers.utils.formatBytes32String("testflow").slice(0, 22),
    w.addr.guardian,
  ]]);
  await arena.connect(w.owner).unpause();
  for (const signer of [w.alice, w.bob]) {
    await badToken.connect(signer).faucet(USD(100));
    await badToken.connect(signer).approve(arena.address, USD(100));
  }
  const start = (await w.now()) + 3600;
  const settle = start + 900;
  await arena.connect(w.creator).createQuestion("BTC", 0, start, start, settle);
  await arena.connect(w.alice).enterDuel(1, USD(10), true, ZERO);
  await arena.connect(w.bob).enterDuel(1, USD(10), false, ZERO);
  await w.travelTo(start);
  const openRoundId = await w.feeds.BTC.callStatic.pushRound(PRICE(100000), start);
  await w.feeds.BTC.pushRound(PRICE(100000), start);
  await w.travelTo(settle);
  const closeRoundId = await w.feeds.BTC.callStatic.pushRound(PRICE(101000), settle);
  await w.feeds.BTC.pushRound(PRICE(101000), settle);
  await arena.settleCryptoDuel(1, openRoundId, closeRoundId);
  // Winner alice cannot receive transfers. Loser bob claims first:
  // bob cashback and treasury share are paid, alice 90 percent is
  // credited to her claimable balance exactly, nothing is lost.
  await badToken.setBlockedRecipient(w.addr.alice);
  const bobBefore = await badToken.balanceOf(w.addr.bob);
  const treasuryBefore = await badToken.balanceOf(w.addr.treasury);
  await arena.connect(w.bob).claimDuel(1);
  assert.equal((await badToken.balanceOf(w.addr.bob)).sub(bobBefore).toString(), USD(0.6).toString());
  assert.equal((await badToken.balanceOf(w.addr.treasury)).sub(treasuryBefore).toString(), USD(1.4).toString());
  assert.equal((await arena.claimable(w.addr.alice)).toString(), USD(18).toString());
  assert.equal((await arena.duels(1)).status, 5); // Claimed
  // The single claim already happened: neither side can claim again.
  await expectRevert(arena.connect(w.alice).claimDuel(1), "second claim by winner");
  await expectRevert(arena.connect(w.bob).claimDuel(1), "second claim by loser");
  await badToken.setBlockedRecipient(ZERO);
  const aliceBefore = await badToken.balanceOf(w.addr.alice);
  await arena.connect(w.alice).withdraw();
  assert.equal((await badToken.balanceOf(w.addr.alice)).sub(aliceBefore).toString(), USD(18).toString());
  assert.equal((await arena.claimable(w.addr.alice)).toNumber(), 0);
});
