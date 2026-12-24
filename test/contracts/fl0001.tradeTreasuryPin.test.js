const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");
const { deployEscrowWithLibraries } = require("../../contracts/scripts/deploy");
const { bindMockRewards } = require("./helpers/launch");

// [TR] BLG-FL-0001: hazine işlem doğduğunda sabitlenir (tradeTreasury). Owner sonradan setTreasury ile sahte bir
//      hazine bağlasa da açık işlemlerin geliri ve hook çağrıları sabit hazineye gider; sahte hazine açık işlemi
//      ne kilitleyebilir ne de burnExpired ile fonunu alabilir. setTreasury yalnız yeni işlemleri etkiler.
// [EN] BLG-FL-0001: the treasury is pinned at trade birth (tradeTreasury). Even if the owner later wires a fake
//      treasury, open trades' revenue and hook calls go to the pinned one; the fake can neither lock an open
//      trade nor take its funds via burnExpired. setTreasury only affects new trades.
describe("BLG-FL-0001: işlem başına sabit hazine (tradeTreasury)", function () {
  const U = (x) => ethers.parseUnits(String(x), 6);
  const H = 3600;
  const DAY = 24 * H;
  let nonce = 0;
  const ref = () => ethers.id("fl0001-" + nonce++);

  async function eventArg(tx, contract, name, key) {
    const receipt = await tx.wait();
    for (const log of receipt.logs) {
      try {
        const parsed = contract.interface.parseLog(log);
        if (parsed && parsed.name === name) return parsed.args[key];
      } catch (_) {
        // noop
      }
    }
    throw new Error(`event ${name} not found`);
  }

  async function revenueEvents(tx, escrow) {
    const receipt = await tx.wait();
    const out = [];
    for (const log of receipt.logs) {
      try {
        const parsed = escrow.interface.parseLog(log);
        if (parsed && parsed.name === "ProtocolRevenueSent") out.push(parsed.args);
      } catch (_) {
        // noop
      }
    }
    return out;
  }

  async function fixture() {
    const [owner, fin, maker, taker, h1, h2, h3] = await ethers.getSigners();
    const token = await (await ethers.getContractFactory("MockERC20")).deploy("USDT", "USDT", 6);
    const { escrow } = await deployEscrowWithLibraries(fin.address);
    const escrowAddr = await escrow.getAddress();
    const Vault = await ethers.getContractFactory("ArafRevenueVault");
    const vault = await Vault.deploy(escrowAddr, fin.address, owner.address);
    const vault2 = await Vault.deploy(escrowAddr, fin.address, owner.address);
    await escrow.setTreasury(await vault.getAddress());
    // [TR] Açılış şartı: rewards bağlı olmalı (TreasuryRewardsNotBound); vault2 de açılış sonrası hazine olacağı için bağlanır.
    // [EN] Launch gate: rewards must be bound (TreasuryRewardsNotBound); vault2 is bound too as a post-launch treasury.
    await bindMockRewards(vault);
    await bindMockRewards(vault2);
    await escrow.unpause(); // [TR] açılış şartı: hazine bağlı vault [EN] launch gate: treasury is the wired vault
    await escrow.setTokenConfig(await token.getAddress(), true, true, true, 6, [U(1500), U(15000), U(75000), U(300000)]);
    await escrow.setCooldownConfig(0, 0);
    for (const w of [maker, taker, h1, h2]) {
      await token.mint(w.address, U(10_000_000));
      await token.connect(w).approve(escrowAddr, ethers.MaxUint256);
      await escrow.connect(w).registerWallet();
    }
    await time.increase(2 * DAY + 1);

    const c = { owner, fin, maker, taker, h1, h2, h3, token, escrow, vault, vault2 };
    // [TR] Tier 1 (bond'lu) işlem için iki tarafın da başarılı geçmişi olmalı. [EN] Lift both sides to tier 1.
    await escrow.setReputationTierThresholds([0, 1, 1, 1, 1], [100, 80, 50, 30, 15]);
    for (const [m, t] of [[maker, h1], [h2, taker]]) {
      const tid = await openTrade(c, U(50), 0, m, t);
      await escrow.connect(t).reportPayment(tid, "Qm");
      await escrow.connect(m).releaseFunds(tid);
    }
    await time.increase(15 * DAY + 1);
    return c;
  }

  async function openTrade(c, amount, tier, m = c.maker, t = c.taker) {
    const oid = await eventArg(
      await c.escrow.connect(m).createSellOrder(await c.token.getAddress(), amount, amount, tier, ref(), 0, 2000),
      c.escrow, "OrderCreated", "orderId"
    );
    return eventArg(await c.escrow.connect(t).fillSellOrder(oid, amount, ref()), c.escrow, "OrderFilled", "tradeId");
  }

  async function toChallenged(c, tid) {
    await c.escrow.connect(c.taker).reportPayment(tid, "Qm");
    await time.increase(DAY);
    await c.escrow.connect(c.maker).pingTakerForChallenge(tid);
    await time.increase(DAY);
    await c.escrow.connect(c.maker).challengeTrade(tid);
  }

  // [TR] Hazine zaman kilidi: açılıştan sonra bu yalnız öneridir; çağıran 7 gün sonra executeTreasuryChange yapar.
  // [EN] Treasury timelock: after launch this only proposes; the caller runs executeTreasuryChange 7 days later.
  async function deployFake(c) {
    const fake = await (await ethers.getContractFactory("MockFakeTreasuryBound")).deploy(await c.escrow.getAddress());
    await c.escrow.setTreasury(await fake.getAddress());
    return fake;
  }

  async function bal(c, addr) {
    return c.token.balanceOf(addr);
  }

  // [TR] Vault geliri finalTreasury'ye iletebilir; sabit hazine tarafı vault + fin toplamıyla ölçülür.
  // [EN] The vault may forward to finalTreasury; the pinned side is measured as vault + fin.
  async function pinnedSide(c) {
    return (await bal(c, await c.vault.getAddress())) + (await bal(c, c.fin.address));
  }

  async function expectRevenueToPinned(c, fake, tid, action) {
    await fake.setBlockedTradeId(tid);
    const fakeAddr = await fake.getAddress();
    const before = await pinnedSide(c);
    const tx = await action();
    const evs = await revenueEvents(tx, c.escrow);
    expect(evs.length, "ProtocolRevenueSent").to.be.greaterThan(0);
    let total = 0n;
    for (const ev of evs) {
      expect(ev.treasury).to.equal(await c.vault.getAddress());
      expect(ev.tradeId).to.equal(tid);
      total += ev.amount;
    }
    expect(total).to.be.gt(0n);
    expect((await pinnedSide(c)) - before).to.equal(total);
    expect(await bal(c, fakeAddr)).to.equal(0n);
    expect(await fake.hookCount()).to.equal(0n);
  }

  it("saldırı (a): açık işlemlerin release/autoRelease/uzlaşma/iptali sahte hazineye rağmen çalışır, gelir sabit hazineye gider", async function () {
    const c = await loadFixture(fixture);
    // [TR] Zaman kilidi: sahte hazine önerilir; işlemler bekleme sırasında (hâlâ eski hazineyle) doğar. Son 2 gün
    //      toChallenged içinde geçer; ardından öneri uygulanır.
    // [EN] Timelock: the fake treasury is proposed; trades are born during the wait (still under the old
    //      treasury). The last 2 days elapse inside toChallenged; then the proposal is executed.
    const fake = await deployFake(c);
    await time.increase(5 * DAY);
    const tRelease = await openTrade(c, U(1000), 1);
    const tAuto = await openTrade(c, U(1000), 1);
    const tSettle = await openTrade(c, U(1000), 1);
    const tCancel = await openTrade(c, U(1000), 1);

    await c.escrow.connect(c.taker).reportPayment(tRelease, "Qm");
    await c.escrow.connect(c.taker).reportPayment(tAuto, "Qm");
    await c.escrow.connect(c.taker).reportPayment(tCancel, "Qm");
    await toChallenged(c, tSettle);

    await c.escrow.executeTreasuryChange();
    expect(await c.escrow.treasury()).to.equal(await fake.getAddress());

    // releaseFunds (MANUAL_RELEASE_FEE)
    await expectRevenueToPinned(c, fake, tRelease, () => c.escrow.connect(c.maker).releaseFunds(tRelease));
    expect((await c.escrow.getTrade(tRelease)).state).to.equal(4n);

    // autoRelease (AUTO_RELEASE_FEE_OR_PENALTY)
    await c.escrow.connect(c.taker).pingMaker(tAuto);
    await time.increase(DAY + 1);
    await expectRevenueToPinned(c, fake, tAuto, () => c.escrow.connect(c.taker).autoRelease(tAuto));
    expect((await c.escrow.getTrade(tAuto)).state).to.equal(4n);

    // acceptSettlement (PARTIAL_SETTLEMENT_FEE)
    const now = await time.latest();
    const pid = await eventArg(
      await c.escrow.connect(c.maker).proposeSettlement(tSettle, 5000, now + DAY),
      c.escrow, "SettlementProposed", "proposalId"
    );
    await expectRevenueToPinned(c, fake, tSettle, () => c.escrow.connect(c.taker).acceptSettlement(tSettle, pid));

    // PAID mutual cancel (fee'li iptal / fee-bearing cancel)
    await c.escrow.connect(c.maker).proposeOrApproveCancel(tCancel);
    await expectRevenueToPinned(c, fake, tCancel, () => c.escrow.connect(c.taker).proposeOrApproveCancel(tCancel));
    expect((await c.escrow.getTrade(tCancel)).state).to.equal(5n);
  });

  it("saldırı (b): itirazlı işlem 240 saat sonra burnExpired: fon sabit hazineye gider, sahte hazineye 0", async function () {
    const c = await loadFixture(fixture);
    const tid = await openTrade(c, U(1000), 1);
    await toChallenged(c, tid);
    const tr = await c.escrow.getTrade(tid);
    const totalBurn = tr.cryptoAmount + tr.makerBond + tr.takerBond;
    expect(tr.makerBond).to.be.gt(0n);

    const fake = await deployFake(c);
    await time.increase(7 * DAY); // [TR] zaman kilidi [EN] timelock
    await c.escrow.executeTreasuryChange();
    expect(await c.escrow.treasury()).to.equal(await fake.getAddress());
    await fake.setBlockedTradeId(999_999); // [TR] burn'ü kilitlemez, parayı almayı dener. [EN] lets burn pass, tries to take funds.
    await time.increase(240 * H + 1);

    const before = await pinnedSide(c);
    const tx = await c.escrow.connect(c.h3).burnExpired(tid);
    const evs = await revenueEvents(tx, c.escrow);
    expect(evs.length).to.equal(1);
    expect(evs[0].treasury).to.equal(await c.vault.getAddress());
    expect(evs[0].amount).to.equal(totalBurn);
    expect((await pinnedSide(c)) - before).to.equal(totalBurn);

    await fake.sweep(await c.token.getAddress());
    expect(await bal(c, await fake.getAddress())).to.equal(0n);
    expect(await fake.hookCount()).to.equal(0n);
    expect((await c.escrow.getTrade(tid)).state).to.equal(6n);
  });

  it("setTreasury sonrası doğan yeni işlem yeni hazineyi kullanır, eski işlem eskisinde kalır", async function () {
    const c = await loadFixture(fixture);
    const vaultAddr = await c.vault.getAddress();
    const vault2Addr = await c.vault2.getAddress();
    // [TR] Zaman kilidi: öneri -> 7 gün; eski işlem uygulamadan hemen önce (eski hazineyle) doğar.
    // [EN] Timelock: propose -> 7 days; the old trade is born right before execution (under the old treasury).
    await c.escrow.setTreasury(vault2Addr);
    expect(await c.escrow.treasury()).to.equal(vaultAddr);
    await time.increase(7 * DAY);
    const oldTid = await openTrade(c, U(1000), 1);
    await c.escrow.executeTreasuryChange();
    const newTid = await openTrade(c, U(1000), 1);

    expect(await c.escrow.tradeTreasury(oldTid)).to.equal(vaultAddr);
    expect(await c.escrow.tradeTreasury(newTid)).to.equal(vault2Addr);

    await c.escrow.connect(c.taker).reportPayment(newTid, "Qm");
    const evsNew = await revenueEvents(await c.escrow.connect(c.maker).releaseFunds(newTid), c.escrow);
    expect(evsNew.length).to.be.greaterThan(0);
    for (const ev of evsNew) expect(ev.treasury).to.equal(vault2Addr);

    await c.escrow.connect(c.taker).reportPayment(oldTid, "Qm");
    const evsOld = await revenueEvents(await c.escrow.connect(c.maker).releaseFunds(oldTid), c.escrow);
    expect(evsOld.length).to.be.greaterThan(0);
    for (const ev of evsOld) expect(ev.treasury).to.equal(vaultAddr);
  });

  it("tradeTreasury getter: doğumdaki hazineyi döner, olmayan işlem için sıfır adres", async function () {
    const c = await loadFixture(fixture);
    const tid = await openTrade(c, U(100), 0);
    expect(await c.escrow.tradeTreasury(tid)).to.equal(await c.escrow.treasury());
    expect(await c.escrow.tradeTreasury(tid)).to.equal(await c.vault.getAddress());
    expect(await c.escrow.tradeTreasury(tid + 1000n)).to.equal(ethers.ZeroAddress);
    // [TR] Fixture'daki ilk işlemler de sabitlenmiştir. [EN] Fixture trades are pinned too.
    expect(await c.escrow.tradeTreasury(1n)).to.equal(await c.vault.getAddress());
  });
});
