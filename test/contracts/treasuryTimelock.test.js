const { expect } = require("chai");
const { ethers, network } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");
const { anyValue } = require("@nomicfoundation/hardhat-chai-matchers/withArgs");
const { deployEscrowWithLibraries } = require("../../contracts/scripts/deploy");
const { bindMockRewards } = require("./helpers/launch");

// [TR] Hazine zaman kilidi (kullanıcı kararı "7 gün bekleme"): açılıştan (ilk unpause) önce setTreasury kurulum için
//      anında uygular; sonra yalnız önerir, executeTreasuryChange 7 gün sonra uygular, cancelTreasuryChange iptal eder.
//      launched bir daha false olmaz; pause -> setTreasury -> unpause kilidi atlatamaz.
// [EN] Treasury timelock (user decision "7-day delay"): before launch (first unpause) setTreasury applies at once for
//      setup; afterwards it only proposes, executeTreasuryChange applies after 7 days, cancelTreasuryChange cancels.
//      launched never goes back to false; pause -> setTreasury -> unpause cannot bypass the lock.
describe("Hazine zaman kilidi / treasury timelock (TREASURY_CHANGE_DELAY)", function () {
  const U = (x) => ethers.parseUnits(String(x), 6);
  const DAY = 24 * 3600;
  const DELAY = 7 * DAY;
  let nonce = 0;
  const ref = () => ethers.id("treasury-timelock-" + nonce++);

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

  async function fixture() {
    const [owner, fin, maker, taker, stranger] = await ethers.getSigners();
    const token = await (await ethers.getContractFactory("MockERC20")).deploy("USDT", "USDT", 6);
    const { escrow } = await deployEscrowWithLibraries(fin.address);
    const escrowAddr = await escrow.getAddress();
    const Vault = await ethers.getContractFactory("ArafRevenueVault");
    const vault = await Vault.deploy(escrowAddr, fin.address, owner.address);
    const vault2 = await Vault.deploy(escrowAddr, fin.address, owner.address);
    const vault3 = await Vault.deploy(escrowAddr, fin.address, owner.address);
    // [TR] Açılış şartı: unpause ve açılış sonrası hazine değişikliği rewards bağlı vault ister (TreasuryRewardsNotBound).
    // [EN] Launch gate: unpause and post-launch treasury changes require a vault with rewards bound (TreasuryRewardsNotBound).
    for (const v of [vault, vault2, vault3]) await bindMockRewards(v);
    await escrow.setTokenConfig(await token.getAddress(), true, true, true, 6, [U(1500), U(15000), U(75000), U(300000)]);
    await escrow.setCooldownConfig(0, 0);
    for (const w of [maker, taker]) {
      await token.mint(w.address, U(1_000_000));
      await token.connect(w).approve(escrowAddr, ethers.MaxUint256);
      await escrow.connect(w).registerWallet();
    }
    return { owner, fin, maker, taker, stranger, token, escrow, vault, vault2, vault3 };
  }

  // [TR] Açılmış escrow: vault hazine, unpause yapıldı, cüzdan yaşı geçti. [EN] Launched escrow, wallet age elapsed.
  async function launchedFixture() {
    const c = await fixture();
    await c.escrow.setTreasury(await c.vault.getAddress());
    await c.escrow.unpause();
    await time.increase(2 * DAY + 1);
    return c;
  }

  async function openTrade(c) {
    const amount = U(100);
    const oid = await eventArg(
      await c.escrow.connect(c.maker).createSellOrder(await c.token.getAddress(), amount, amount, 0, ref(), 0, 2000),
      c.escrow, "OrderCreated", "orderId"
    );
    return eventArg(await c.escrow.connect(c.taker).fillSellOrder(oid, amount, ref()), c.escrow, "OrderFilled", "tradeId");
  }

  it("sabitler ve başlangıç durumu / constants and initial state", async function () {
    const { escrow } = await loadFixture(fixture);
    expect(await escrow.TREASURY_CHANGE_DELAY()).to.equal(BigInt(DELAY));
    expect(await escrow.launched()).to.equal(false);
    expect(await escrow.pendingTreasury()).to.equal(ethers.ZeroAddress);
    expect(await escrow.pendingTreasuryEta()).to.equal(0n);
  });

  it("(a) açılış öncesi setTreasury anında uygular / before launch setTreasury applies immediately", async function () {
    const c = await loadFixture(fixture);
    const v = await c.vault.getAddress();
    await expect(c.escrow.setTreasury(v)).to.emit(c.escrow, "TreasuryUpdated").withArgs(v)
      .and.not.to.emit(c.escrow, "TreasuryChangeProposed");
    expect(await c.escrow.treasury()).to.equal(v);
    expect(await c.escrow.pendingTreasury()).to.equal(ethers.ZeroAddress);
    // [TR] kurulumda ikinci değişiklik de anında [EN] a second setup change is also immediate
    const v2 = await c.vault2.getAddress();
    await c.escrow.setTreasury(v2);
    expect(await c.escrow.treasury()).to.equal(v2);
    await c.escrow.unpause();
    expect(await c.escrow.launched()).to.equal(true);
  });

  it("(b) açılış sonrası setTreasury yalnız önerir: pending + eta + TreasuryChangeProposed / after launch only proposes", async function () {
    const c = await loadFixture(launchedFixture);
    const v = await c.vault.getAddress();
    const v2 = await c.vault2.getAddress();
    const tx = await c.escrow.setTreasury(v2);
    const eta = BigInt(await time.latest()) + BigInt(DELAY);
    await expect(tx).to.emit(c.escrow, "TreasuryChangeProposed").withArgs(v2, eta);
    await expect(tx).not.to.emit(c.escrow, "TreasuryUpdated");
    expect(await c.escrow.treasury()).to.equal(v);
    expect(await c.escrow.pendingTreasury()).to.equal(v2);
    expect(await c.escrow.pendingTreasuryEta()).to.equal(eta);

    // [TR] yeni öneri eskisinin üstüne yazar ve saati yeniden başlatır [EN] a new proposal overwrites and restarts the clock
    await time.increase(3 * DAY);
    const v3 = await c.vault3.getAddress();
    await c.escrow.setTreasury(v3);
    const eta2 = BigInt(await time.latest()) + BigInt(DELAY);
    expect(await c.escrow.pendingTreasury()).to.equal(v3);
    expect(await c.escrow.pendingTreasuryEta()).to.equal(eta2);
    expect(eta2).to.be.gt(eta);
    // [TR] ilk önerinin eta'sı geçse de yeni saat bekler [EN] even past the first eta, the new clock applies
    await time.increaseTo(eta);
    await expect(c.escrow.executeTreasuryChange())
      .to.be.revertedWithCustomError(c.escrow, "TreasuryChangeNotReady").withArgs(eta2);

    // [TR] öneri de ZeroAddress ve bağlılık kontrolünden geçer [EN] proposals keep ZeroAddress and wiring checks
    await expect(c.escrow.setTreasury(ethers.ZeroAddress)).to.be.revertedWithCustomError(c.escrow, "ZeroAddress");
    await expect(c.escrow.setTreasury(c.stranger.address))
      .to.be.revertedWithCustomError(c.escrow, "TreasuryEscrowMismatch").withArgs(c.stranger.address);
  });

  it("(c) 7 gün dolmadan execute TreasuryChangeNotReady / execute before 7 days reverts", async function () {
    const c = await loadFixture(launchedFixture);
    await c.escrow.setTreasury(await c.vault2.getAddress());
    const eta = await c.escrow.pendingTreasuryEta();
    await expect(c.escrow.executeTreasuryChange())
      .to.be.revertedWithCustomError(c.escrow, "TreasuryChangeNotReady").withArgs(eta);
    await time.increaseTo(eta - 2n); // [TR] execute tx'i eta-1'de [EN] execute tx mined at eta-1
    await expect(c.escrow.executeTreasuryChange())
      .to.be.revertedWithCustomError(c.escrow, "TreasuryChangeNotReady").withArgs(eta);
    expect(await c.escrow.treasury()).to.equal(await c.vault.getAddress());
  });

  it("(d) dolunca execute uygular; yeni işlem yeni hazineye, eski açık işlem eskisine sabit / execute applies, pins hold", async function () {
    const c = await loadFixture(launchedFixture);
    const v = await c.vault.getAddress();
    const v2 = await c.vault2.getAddress();
    await c.escrow.setTreasury(v2);
    const eta = await c.escrow.pendingTreasuryEta();
    // [TR] bekleme sırasında doğan işlem eski hazineye sabit [EN] a trade born during the wait is pinned to the old one
    const oldTid = await openTrade(c);
    expect(await c.escrow.tradeTreasury(oldTid)).to.equal(v);
    await c.escrow.connect(c.taker).reportPayment(oldTid, "Qm"); // [TR] ödeme penceresi 7 günden kısa [EN] window < 7 days

    await time.increaseTo(eta - 1n); // [TR] execute tx'i tam eta'da [EN] execute tx mined exactly at eta
    await expect(c.escrow.executeTreasuryChange()).to.emit(c.escrow, "TreasuryUpdated").withArgs(v2);
    expect(await c.escrow.treasury()).to.equal(v2);
    expect(await c.escrow.pendingTreasury()).to.equal(ethers.ZeroAddress);
    expect(await c.escrow.pendingTreasuryEta()).to.equal(0n);

    const newTid = await openTrade(c);
    expect(await c.escrow.tradeTreasury(newTid)).to.equal(v2);
    expect(await c.escrow.tradeTreasury(oldTid)).to.equal(v);

    // [TR] gelir de sabit hazineye gider [EN] revenue follows the pin
    await c.escrow.connect(c.taker).reportPayment(newTid, "Qm");
    for (const [tid, expected] of [[oldTid, v], [newTid, v2]]) {
      await expect(c.escrow.connect(c.maker).releaseFunds(tid))
        .to.emit(c.escrow, "ProtocolRevenueSent").withArgs(anyValue, anyValue, anyValue, tid, expected);
    }

    // [TR] uygulanan öneri tekrar uygulanamaz [EN] an executed proposal cannot be executed again
    await expect(c.escrow.executeTreasuryChange()).to.be.revertedWithCustomError(c.escrow, "NoPendingTreasury");
  });

  it("(e) cancel sonrası execute NoPendingTreasury / execute after cancel reverts", async function () {
    const c = await loadFixture(launchedFixture);
    await expect(c.escrow.cancelTreasuryChange()).to.be.revertedWithCustomError(c.escrow, "NoPendingTreasury");
    await expect(c.escrow.executeTreasuryChange()).to.be.revertedWithCustomError(c.escrow, "NoPendingTreasury");
    const v2 = await c.vault2.getAddress();
    await c.escrow.setTreasury(v2);
    await expect(c.escrow.cancelTreasuryChange()).to.emit(c.escrow, "TreasuryChangeCancelled").withArgs(v2);
    expect(await c.escrow.pendingTreasury()).to.equal(ethers.ZeroAddress);
    expect(await c.escrow.pendingTreasuryEta()).to.equal(0n);
    await time.increase(DELAY + 1);
    await expect(c.escrow.executeTreasuryChange()).to.be.revertedWithCustomError(c.escrow, "NoPendingTreasury");
    expect(await c.escrow.treasury()).to.equal(await c.vault.getAddress());
  });

  it("(f) owner olmayan propose/execute/cancel reddedilir / non-owner calls revert", async function () {
    const c = await loadFixture(launchedFixture);
    const v2 = await c.vault2.getAddress();
    const s = c.escrow.connect(c.stranger);
    await expect(s.setTreasury(v2))
      .to.be.revertedWithCustomError(c.escrow, "OwnableUnauthorizedAccount").withArgs(c.stranger.address);
    await c.escrow.setTreasury(v2);
    await time.increase(DELAY + 1);
    await expect(s.executeTreasuryChange())
      .to.be.revertedWithCustomError(c.escrow, "OwnableUnauthorizedAccount").withArgs(c.stranger.address);
    await expect(s.cancelTreasuryChange())
      .to.be.revertedWithCustomError(c.escrow, "OwnableUnauthorizedAccount").withArgs(c.stranger.address);
    expect(await c.escrow.pendingTreasury()).to.equal(v2);
    expect(await c.escrow.treasury()).to.equal(await c.vault.getAddress());
  });

  it("(g) pause -> setTreasury -> unpause zaman kilidini atlatamaz / pause cannot reset launched", async function () {
    const c = await loadFixture(launchedFixture);
    const v = await c.vault.getAddress();
    const v2 = await c.vault2.getAddress();
    await c.escrow.pause();
    expect(await c.escrow.launched()).to.equal(true);
    await expect(c.escrow.setTreasury(v2)).to.emit(c.escrow, "TreasuryChangeProposed");
    expect(await c.escrow.treasury()).to.equal(v);
    await c.escrow.unpause();
    expect(await c.escrow.launched()).to.equal(true);
    expect(await c.escrow.treasury()).to.equal(v);
    await expect(c.escrow.executeTreasuryChange()).to.be.revertedWithCustomError(c.escrow, "TreasuryChangeNotReady");
  });

  it("(h) execute anında hedef artık bağlı değilse TreasuryEscrowMismatch / execute re-checks wiring", async function () {
    const c = await loadFixture(launchedFixture);
    const v2 = await c.vault2.getAddress();
    await c.escrow.setTreasury(v2);
    // [TR] Hedefin kodu, başka bir escrow'a bağlı sahte hazinenin koduyla değiştirilir (yalnız yerel hardhat ağı).
    // [EN] Replace the target's code with a fake treasury wired to another escrow (local hardhat network only).
    const other = await (await ethers.getContractFactory("MockFakeTreasury")).deploy(c.stranger.address);
    await network.provider.send("hardhat_setCode", [v2, await ethers.provider.getCode(await other.getAddress())]);
    await time.increase(DELAY + 1);
    await expect(c.escrow.executeTreasuryChange())
      .to.be.revertedWithCustomError(c.escrow, "TreasuryEscrowMismatch").withArgs(v2);
    expect(await c.escrow.treasury()).to.equal(await c.vault.getAddress());
    expect(await c.escrow.pendingTreasury()).to.equal(v2);
  });
});
