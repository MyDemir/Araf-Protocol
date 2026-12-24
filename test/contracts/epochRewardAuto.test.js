const { expect } = require("chai");
const { ethers, network } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");
const { deployRevenueEscrow, pushRevenue } = require("./helpers/revenue");

// [TR] Kullanıcı kararı "Dönemin geliri o döneme": gelirin ödül payı geldiği dönemin havuzuna yazılır,
//      dönem bitince herkes finalizeEpochToken ile o dönemin payını çeker. Owner'ın dağıtımda seçimi yoktur.
// [EN] User decision "an epoch's revenue goes to that epoch": the reward share is booked into the epoch it
//      arrived in and anyone pulls it via finalizeEpochToken once the epoch ends. The owner has no choice.
describe("Epoch reward share is automatic (no owner allocation)", function () {
  const DAY = 24 * 3600;
  const EPOCH = 30 * DAY;
  const DECIMALS = 6;
  const U = (n) => ethers.parseUnits(String(n), DECIMALS);
  const share = (amount) => (amount * 4000n) / 10000n; // default rewardBps = 4000
  const epochNow = async () => BigInt(Math.floor((await time.latest()) / EPOCH));
  const epochStart = (e) => Number(e) * EPOCH;
  const recordingDeadline = (e) => (Number(e) + 1) * EPOCH + DAY;
  const gotoClaimOpen = (e) => time.increaseTo(recordingDeadline(e) + 60);

  async function fixture() {
    const [owner, maker, taker, other, anyone] = await ethers.getSigners();
    const mockEscrow = await (await ethers.getContractFactory("MockEscrowRewardView")).deploy();
    const vault = await (await ethers.getContractFactory("ArafRevenueVault")).deploy(
      await (await deployRevenueEscrow()).getAddress(), owner.address, owner.address
    );
    const token = await (await ethers.getContractFactory("MockERC20")).deploy("Mock USDT", "USDT", DECIMALS);
    await vault.setSupportedToken(await token.getAddress(), true);
    const rewards = await (await ethers.getContractFactory("ArafRewards")).deploy(
      await mockEscrow.getAddress(), await vault.getAddress(), owner.address
    );
    await vault.setRewards(await rewards.getAddress());
    return { owner, maker, taker, other, anyone, mockEscrow, vault, token, rewards, tokenAddr: await token.getAddress() };
  }

  function trade({ tradeId, maker, taker, terminalAt, tier = 1 }) {
    return {
      tradeId, parentOrderId: 7, maker, taker, token: "0x0000000000000000000000000000000000000001",
      stableNotional: U(100), takerFeePaid: 1, makerFeePaid: 1, tier, outcome: 1,
      lockedAt: terminalAt - 120, paidAt: terminalAt - 60, terminalAt, hadChallenge: false, isOrderChild: true,
    };
  }

  async function sumRewardByEpoch(vault, tokenAddr, epochs) {
    let s = 0n;
    for (const e of epochs) s += await vault.rewardByEpoch(e, tokenAddr);
    return s;
  }

  it("(a) there is no owner allocation entrypoint in the ABI; vault and rewards share one epoch clock", async function () {
    const { vault, rewards } = await loadFixture(fixture);
    expect(rewards.interface.getFunction("allocateEpochRewards")).to.equal(null);
    expect(rewards.interface.getFunction("epochTokenAllocated")).to.equal(null);
    expect(rewards.interface.getFunction("finalizeEpochToken")).to.not.equal(null);
    expect(vault.interface.getFunction("rewardByEpoch")).to.not.equal(null);
    expect(await vault.EPOCH_DURATION()).to.equal(await rewards.epochDuration());
    // [TR] Owner'ın yalnız Ownable yönetimi kalır (pause/unpause kaldırıldı); tahsis miktarı/dönemi alan fonksiyon yok.
    // [EN] Only Ownable admin remains for the owner (pause/unpause removed); nothing takes an allocation amount/epoch.
    const ownerish = rewards.interface.fragments
      .filter((f) => f.type === "function" && f.stateMutability !== "view" && f.stateMutability !== "pure")
      .map((f) => f.name)
      .sort();
    expect(ownerish).to.deep.equal([
      "claim", "finalizeEpochToken", "recordTradeOutcome", "recordTradeOutcomes",
      "renounceOwnership", "sweepEpochDust", "transferOwnership",
    ]);
    expect(rewards.interface.getFunction("paused")).to.equal(null);
  });

  it("(b) epoch E's reward share goes only to E; finalizing E+1 cannot take it", async function () {
    const c = await loadFixture(fixture);
    const E = await epochNow();
    const aE = U(1000);
    await pushRevenue(c.vault, c.token, aE, 0, 1, aE);
    expect(await c.vault.rewardByEpoch(E, c.tokenAddr)).to.equal(share(aE));

    await time.increaseTo(epochStart(E + 1n) + 10);
    const aE1 = U(250);
    await pushRevenue(c.vault, c.token, aE1, 0, 2, aE1);
    expect(await c.vault.rewardByEpoch(E + 1n, c.tokenAddr)).to.equal(share(aE1));

    // [TR] E+1 önce finalize edilir: yalnız kendi payını alır, E'nin payı vault'ta E'ye ayrılmış kalır.
    // [EN] E+1 finalized first: it takes only its own share, E's share stays earmarked for E.
    await gotoClaimOpen(E + 1n);
    await expect(c.rewards.connect(c.anyone).finalizeEpochToken(E + 1n, c.tokenAddr))
      .to.emit(c.rewards, "EpochRewardAllocated").withArgs(E + 1n, c.tokenAddr, share(aE1));
    expect(await c.rewards.epochRewardPool(E + 1n, c.tokenAddr)).to.equal(share(aE1));
    expect(await c.vault.rewardByEpoch(E, c.tokenAddr)).to.equal(share(aE));
    expect(await c.vault.rewardReserve(c.tokenAddr)).to.equal(share(aE));

    await c.rewards.connect(c.anyone).finalizeEpochToken(E, c.tokenAddr);
    expect(await c.rewards.epochRewardPool(E, c.tokenAddr)).to.equal(share(aE));
    expect(await c.vault.rewardReserve(c.tokenAddr)).to.equal(0n);
  });

  it("(b) vault source rule: transferEpochAllocation for E+1 cannot draw on E's share even though rewardReserve covers it", async function () {
    const [owner] = await ethers.getSigners();
    const token = await (await ethers.getContractFactory("MockERC20")).deploy("USDT", "USDT", DECIMALS);
    const vault = await (await ethers.getContractFactory("ArafRevenueVault")).deploy(
      await (await deployRevenueEscrow()).getAddress(), owner.address, owner.address
    );
    const binding = await (await ethers.getContractFactory("MockRewardsBinding")).deploy(await vault.getAddress());
    await vault.setRewards(await binding.getAddress());
    await network.provider.send("hardhat_setBalance", [await binding.getAddress(), "0x56BC75E2D63100000"]);
    const rewardsSigner = await ethers.getImpersonatedSigner(await binding.getAddress());
    const tokenAddr = await token.getAddress();

    const E = await epochNow();
    await pushRevenue(vault, token, U(1000), 0, 1, U(1000));
    const sE = share(U(1000));
    expect(await vault.rewardReserve(tokenAddr)).to.equal(sE);

    await expect(vault.connect(rewardsSigner).transferEpochAllocation(E + 1n, tokenAddr, 1n))
      .to.be.revertedWithCustomError(vault, "InsufficientRewardReserve");
    await expect(vault.connect(rewardsSigner).transferEpochAllocation(E, tokenAddr, sE + 1n))
      .to.be.revertedWithCustomError(vault, "InsufficientRewardReserve");
    await vault.connect(rewardsSigner).transferEpochAllocation(E, tokenAddr, sE);
    expect(await vault.rewardByEpoch(E, tokenAddr)).to.equal(0n);
    expect(await vault.rewardReserve(tokenAddr)).to.equal(0n);
    expect(await token.balanceOf(await binding.getAddress())).to.equal(sE);
  });

  it("(c) a third party finalizes; claims + rolled-over dust equal the epoch's reward share + sponsor funding", async function () {
    const c = await loadFixture(fixture);
    const E = await epochNow();
    const tAt = epochStart(E) + 100;
    await c.mockEscrow.setRewardableTrade(1, trade({ tradeId: 1, maker: c.maker.address, taker: c.taker.address, terminalAt: tAt, tier: 1 }));
    await c.mockEscrow.setRewardableTrade(2, trade({ tradeId: 2, maker: c.maker.address, taker: c.other.address, terminalAt: tAt, tier: 3 }));
    await c.rewards.recordTradeOutcomes([1, 2]);

    // [TR] Bölünmesi tam olmayan tutarlar: yuvarlama payı da korunmalı. [EN] Non-divisible amounts: dust must be conserved.
    const a1 = 1_000_003n;
    const a2 = 777_777n;
    await pushRevenue(c.vault, c.token, a1, 0, 11, a1);
    await pushRevenue(c.vault, c.token, a2, 2, 12, a2);
    const sponsor = 333n;
    await c.token.mint(c.owner.address, sponsor);
    await c.token.approve(await c.vault.getAddress(), sponsor);
    await c.vault.fundGlobalRewards(c.tokenAddr, sponsor, E, ethers.id("s"));
    const expectedPool = share(a1) + share(a2) + sponsor;

    await gotoClaimOpen(E);
    await expect(c.rewards.connect(c.anyone).finalizeEpochToken(E, c.tokenAddr))
      .to.emit(c.rewards, "EpochRewardAllocated").withArgs(E, c.tokenAddr, expectedPool);
    expect(await c.rewards.epochRewardPool(E, c.tokenAddr)).to.equal(expectedPool);
    expect(await c.token.balanceOf(await c.rewards.getAddress())).to.equal(expectedPool);

    let paid = 0n;
    for (const u of [c.maker, c.taker, c.other]) {
      const before = await c.token.balanceOf(u.address);
      await c.rewards.connect(u).claim(E, c.tokenAddr);
      paid += (await c.token.balanceOf(u.address)) - before;
    }
    expect(paid).to.equal(await c.rewards.epochClaimedAmount(E, c.tokenAddr));
    const dust = expectedPool - paid;
    expect(dust).to.be.gt(0n);
    // [TR] Tüm ağırlık claim edildi: süpürme hemen açılır, kalan pay içinde bulunulan döneme devreder.
    // [EN] All weight claimed: sweep opens immediately and the remainder rolls into the current epoch.
    const target = BigInt(Math.floor(((await time.latest()) + 1) / EPOCH));
    await expect(c.rewards.connect(c.anyone).sweepEpochDust(E, c.tokenAddr))
      .to.emit(c.rewards, "EpochDustRolledOver").withArgs(E, c.tokenAddr, target, dust);
    expect(paid + (await c.rewards.epochRewardPool(target, c.tokenAddr))).to.equal(expectedPool);
    expect(await c.token.balanceOf(await c.rewards.getAddress())).to.equal(dust);
  });

  it("(d) a zero-weight epoch's share rolls into the current epoch via sweepEpochDust and is claimable there", async function () {
    const c = await loadFixture(fixture);
    const E = await epochNow();
    const a = U(500);
    await pushRevenue(c.vault, c.token, a, 0, 1, a);
    expect(await c.rewards.totalWeight(E)).to.equal(0n);

    await gotoClaimOpen(E);
    await c.rewards.connect(c.anyone).finalizeEpochToken(E, c.tokenAddr);
    expect(await c.rewards.epochRewardPool(E, c.tokenAddr)).to.equal(share(a));
    await expect(c.rewards.connect(c.maker).claim(E, c.tokenAddr))
      .to.be.revertedWithCustomError(c.rewards, "ZeroTotalWeight");

    const E1 = await epochNow();
    expect(E1).to.equal(E + 1n);
    await expect(c.rewards.connect(c.anyone).sweepEpochDust(E, c.tokenAddr))
      .to.emit(c.rewards, "EpochDustRolledOver").withArgs(E, c.tokenAddr, E1, share(a));
    expect(await c.rewards.epochRewardPool(E1, c.tokenAddr)).to.equal(share(a));

    const tAt = (await time.latest()) + 10;
    await c.mockEscrow.setRewardableTrade(5, trade({ tradeId: 5, maker: c.maker.address, taker: c.taker.address, terminalAt: tAt }));
    await time.increaseTo(tAt + 1);
    await c.rewards.recordTradeOutcome(5);
    await gotoClaimOpen(E1);
    // [TR] E+1'de gelir yok: finalize yalnız işaretler, devreden pay bozulmaz. [EN] No E+1 revenue: finalize only marks.
    await expect(c.rewards.connect(c.anyone).finalizeEpochToken(E1, c.tokenAddr)).to.not.emit(c.rewards, "EpochRewardAllocated");
    await c.rewards.connect(c.maker).claim(E1, c.tokenAddr);
    await c.rewards.connect(c.taker).claim(E1, c.tokenAddr);
    expect(await c.rewards.epochClaimedAmount(E1, c.tokenAddr)).to.equal(share(a));
  });

  it("(e) setRewards rejects a bound rewards whose epochDuration differs from the vault's EPOCH_DURATION", async function () {
    const [owner] = await ethers.getSigners();
    const vault = await (await ethers.getContractFactory("ArafRevenueVault")).deploy(
      await (await deployRevenueEscrow()).getAddress(), owner.address, owner.address
    );
    const Binding = await ethers.getContractFactory("MockRewardsBinding");
    const off = await Binding.deploy(await vault.getAddress());
    await off.setEpochDuration(7 * DAY);
    await expect(vault.setRewards(await off.getAddress()))
      .to.be.revertedWithCustomError(vault, "InvalidRewardsBinding").withArgs(await off.getAddress());
    await off.setEpochDuration(EPOCH + 1);
    await expect(vault.setRewards(await off.getAddress()))
      .to.be.revertedWithCustomError(vault, "InvalidRewardsBinding").withArgs(await off.getAddress());

    const ok = await Binding.deploy(await vault.getAddress());
    await expect(vault.setRewards(await ok.getAddress())).to.emit(vault, "RewardsUpdated").withArgs(await ok.getAddress());
  });

  it("(f) rewardReserve always equals the sum of rewardByEpoch across epochs", async function () {
    const c = await loadFixture(fixture);
    const E = await epochNow();
    const epochs = [E, E + 1n, E + 2n];
    const check = async () =>
      expect(await c.vault.rewardReserve(c.tokenAddr)).to.equal(await sumRewardByEpoch(c.vault, c.tokenAddr, epochs));

    let id = 100;
    for (const amt of [U(10), 12_345n, U(3)]) {
      await pushRevenue(c.vault, c.token, amt, 0, id++, amt);
      await check();
    }
    await time.increaseTo(epochStart(E + 1n) + 5);
    for (const amt of [999n, U(77)]) {
      await pushRevenue(c.vault, c.token, amt, 1, id++, amt);
      await check();
    }
    await c.vault.setRewardBps(7000);
    await time.increaseTo(epochStart(E + 2n) + 5);
    await pushRevenue(c.vault, c.token, U(5), 0, id++, U(5));
    await check();

    // [TR] Sırasız finalize: E+1 önce, sonra E; her adımda korunum sürer. [EN] Out-of-order finalize keeps the invariant.
    await gotoClaimOpen(E + 1n);
    await c.rewards.connect(c.anyone).finalizeEpochToken(E + 1n, c.tokenAddr);
    await check();
    await c.rewards.connect(c.anyone).finalizeEpochToken(E, c.tokenAddr);
    await check();
    expect(await c.vault.rewardReserve(c.tokenAddr)).to.equal(await c.vault.rewardByEpoch(E + 2n, c.tokenAddr));
    expect(await c.vault.rewardByEpoch(E + 2n, c.tokenAddr)).to.equal((U(5) * 7000n) / 10000n);
  });
});
