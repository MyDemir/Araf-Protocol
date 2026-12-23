const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");
const { deployEscrowWithLibraries } = require("../../contracts/scripts/deploy");
const { launchEscrow } = require("./helpers/launch");

// [TR] Kullanıcı ücret üst sınırı (_maxFeeBps): owner emir zincire girmeden hemen önce setFeeConfig ile ücreti
//      yükseltirse create revert eder (FeeAboveMax); snapshot kullanıcının gördüğü ücreti aşamaz.
// [EN] User fee ceiling (_maxFeeBps): if the owner raises fees via setFeeConfig right before the order lands,
//      create reverts (FeeAboveMax); the snapshot can never exceed the fee the user saw.
describe("createSellOrder / createBuyOrder _maxFeeBps", function () {
  const U = (x) => ethers.parseUnits(String(x), 6);
  const DAY = 24 * 3600;
  let nonce = 0;
  const ref = () => ethers.id("maxfee-" + nonce++);

  async function fixture() {
    const [owner, fin, maker, taker] = await ethers.getSigners();
    const token = await (await ethers.getContractFactory("MockERC20")).deploy("USDT", "USDT", 6);
    const { escrow } = await deployEscrowWithLibraries(fin.address);
    await launchEscrow(escrow, { owner, finalTreasury: fin.address });
    const escrowAddr = await escrow.getAddress();
    await escrow.setTokenConfig(await token.getAddress(), true, true, true, 6, [U(1500), U(15000), U(75000), U(300000)]);
    await escrow.setCooldownConfig(0, 0);
    for (const w of [maker, taker]) {
      await token.mint(w.address, U(1_000_000));
      await token.connect(w).approve(escrowAddr, ethers.MaxUint256);
      await escrow.connect(w).registerWallet();
    }
    await time.increase(2 * DAY + 1);
    return { owner, maker, taker, token, escrow };
  }

  const sell = async (c, maxFee) =>
    c.escrow.connect(c.maker).createSellOrder(await c.token.getAddress(), U(100), U(100), 0, ref(), 1, maxFee);
  const buy = async (c, maxFee) =>
    c.escrow.connect(c.taker).createBuyOrder(await c.token.getAddress(), U(100), U(100), 0, ref(), 1, maxFee);

  it("(1) owner raises the fee; a user passing the old fee as max gets FeeAboveMax on both creates", async function () {
    const c = await loadFixture(fixture);
    const [oldTaker, oldMaker] = await c.escrow.getFeeConfig();
    const shown = oldTaker > oldMaker ? oldTaker : oldMaker;
    await c.escrow.connect(c.owner).setFeeConfig(2000, 2000);
    await expect(sell(c, shown)).to.be.revertedWithCustomError(c.escrow, "FeeAboveMax");
    await expect(buy(c, shown)).to.be.revertedWithCustomError(c.escrow, "FeeAboveMax");
    expect(await c.escrow.orderCounter()).to.equal(0n);
  });

  it("(2) max == current fee passes on both creates", async function () {
    const c = await loadFixture(fixture);
    await c.escrow.connect(c.owner).setFeeConfig(40, 40);
    await expect(sell(c, 40)).to.emit(c.escrow, "OrderCreated");
    await expect(buy(c, 40)).to.emit(c.escrow, "OrderCreated");
    // [TR] Sınırın bir altı reddedilir. [EN] One below the ceiling is rejected.
    await expect(sell(c, 39)).to.be.revertedWithCustomError(c.escrow, "FeeAboveMax");
    await expect(buy(c, 39)).to.be.revertedWithCustomError(c.escrow, "FeeAboveMax");
  });

  it("(3) max covers both taker and maker fee", async function () {
    const c = await loadFixture(fixture);
    // [TR] Yalnız maker ücreti sınırı aşıyor. [EN] Only the maker fee exceeds the ceiling.
    await c.escrow.connect(c.owner).setFeeConfig(20, 50);
    await expect(sell(c, 20)).to.be.revertedWithCustomError(c.escrow, "FeeAboveMax");
    await expect(buy(c, 20)).to.be.revertedWithCustomError(c.escrow, "FeeAboveMax");
    await expect(sell(c, 50)).to.emit(c.escrow, "OrderCreated");
    // [TR] Yalnız taker ücreti sınırı aşıyor. [EN] Only the taker fee exceeds the ceiling.
    await c.escrow.connect(c.owner).setFeeConfig(50, 20);
    await expect(sell(c, 20)).to.be.revertedWithCustomError(c.escrow, "FeeAboveMax");
    await expect(buy(c, 20)).to.be.revertedWithCustomError(c.escrow, "FeeAboveMax");
    await expect(buy(c, 50)).to.emit(c.escrow, "OrderCreated");
  });
});
