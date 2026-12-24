const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");
const { deployEscrowWithLibraries } = require("../../contracts/scripts/deploy");
const { bindMockRewards } = require("./helpers/launch");

// [TR] Açılış şartı: escrow paused doğar; unpause() yalnız escrow.treasury() bu escrow'a bağlı vault iken geçer
//      (setTreasury ile aynı kontrol, TreasuryEscrowMismatch) ve vault'un rewards()'ı bağlıyken
//      (TreasuryRewardsNotBound). pause() değişmedi; her unpause yeniden denetler.
// [EN] Launch gate: the escrow is born paused; unpause() only passes while escrow.treasury() is a vault wired to
//      this escrow (same check as setTreasury, TreasuryEscrowMismatch) with rewards() bound (TreasuryRewardsNotBound).
//      pause() is unchanged; every unpause re-checks.
describe("Açılış şartı: paused doğum ve unpause hazine kontrolü", function () {
  // [TR] setTreasury bağlı olmayan hazineyi reddettiği için unpause'un bağımsız denetimi hazine storage'a doğrudan
  //      yazılarak sınanır. Slot, mevcut hazine değeriyle bulunur; paketli komşu alan yoksa (üst 12 bayt sıfır) yazılır.
  // [EN] setTreasury rejects unwired treasuries, so unpause's own check is exercised by writing treasury storage
  //      directly. The slot is located by the current treasury value and must hold nothing else (upper 12 bytes zero).
  async function overwriteTreasury(escrow, newTreasury) {
    const escrowAddr = await escrow.getAddress();
    const current = (await escrow.treasury()).toLowerCase();
    let slot = null;
    for (let i = 0; i < 64; i++) {
      const raw = await ethers.provider.getStorage(escrowAddr, i);
      if (ethers.dataSlice(raw, 12) === current) {
        expect(ethers.dataSlice(raw, 0, 12)).to.equal(ethers.zeroPadValue("0x", 12));
        slot = i;
        break;
      }
    }
    expect(slot, "treasury storage slot").to.not.equal(null);
    await ethers.provider.send("hardhat_setStorageAt", [escrowAddr, ethers.toQuantity(slot), ethers.zeroPadValue(newTreasury, 32)]);
    expect(await escrow.treasury()).to.equal(newTreasury);
  }

  async function fixture() {
    const [owner, finalTreasury, stranger] = await ethers.getSigners();
    const { escrow } = await deployEscrowWithLibraries(finalTreasury.address);
    const { escrow: otherEscrow } = await deployEscrowWithLibraries(finalTreasury.address);
    const Vault = await ethers.getContractFactory("ArafRevenueVault");
    const vault = await Vault.deploy(await escrow.getAddress(), finalTreasury.address, owner.address);
    const otherVault = await Vault.deploy(await otherEscrow.getAddress(), finalTreasury.address, owner.address);
    return { owner, finalTreasury, stranger, escrow, otherEscrow, vault, otherVault };
  }

  it("(a) yeni escrow paused doğar; Paused deploy tx'inde deployer adına yayılır", async function () {
    const { owner, escrow } = await loadFixture(fixture);
    expect(await escrow.paused()).to.equal(true);
    const logs = await escrow.queryFilter(escrow.filters.Paused());
    expect(logs).to.have.length(1);
    expect(logs[0].transactionHash).to.equal(escrow.deploymentTransaction().hash);
    expect(logs[0].args.account).to.equal(owner.address);
  });

  it("(a2) doğuştan paused escrow'da pause() EnforcedPause ile revert eder", async function () {
    const { escrow } = await loadFixture(fixture);
    await expect(escrow.pause()).to.be.revertedWithCustomError(escrow, "EnforcedPause");
  });

  it("(b) EOA hazineyle unpause TreasuryEscrowMismatch(treasury) ile revert eder, escrow paused kalır", async function () {
    const { escrow, finalTreasury } = await loadFixture(fixture);
    await expect(escrow.unpause())
      .to.be.revertedWithCustomError(escrow, "TreasuryEscrowMismatch")
      .withArgs(finalTreasury.address);
    expect(await escrow.paused()).to.equal(true);
  });

  it("(b2) unpause owner'a özel kalır (owner yetkisi genişlemez)", async function () {
    const { escrow, vault, stranger } = await loadFixture(fixture);
    await escrow.setTreasury(await vault.getAddress());
    await expect(escrow.connect(stranger).unpause())
      .to.be.revertedWithCustomError(escrow, "OwnableUnauthorizedAccount")
      .withArgs(stranger.address);
  });

  it("(c) setTreasury(bağlı vault) + setRewards sonrası unpause geçer ve Unpaused yayılır", async function () {
    const { owner, escrow, vault } = await loadFixture(fixture);
    await escrow.setTreasury(await vault.getAddress());
    await bindMockRewards(vault, owner);
    await expect(escrow.unpause()).to.emit(escrow, "Unpaused").withArgs(owner.address);
    expect(await escrow.paused()).to.equal(false);
  });

  it("(d) sonradan pause + unpause yine hazineyi denetler (hazine EOA'ya dönmüşse revert)", async function () {
    const { escrow, vault, finalTreasury, owner } = await loadFixture(fixture);
    const vaultAddr = await vault.getAddress();
    await escrow.setTreasury(vaultAddr);
    await bindMockRewards(vault, owner);
    await escrow.unpause();
    await escrow.pause();
    expect(await escrow.paused()).to.equal(true);
    // Bağlı vault ile tekrar açılabilir.
    await expect(escrow.unpause()).to.emit(escrow, "Unpaused");
    await escrow.pause();

    // Hazine EOA'ya dönerse (setTreasury bunu zaten reddeder; storage ile) unpause yine reddeder.
    await overwriteTreasury(escrow, finalTreasury.address);
    await expect(escrow.unpause())
      .to.be.revertedWithCustomError(escrow, "TreasuryEscrowMismatch")
      .withArgs(finalTreasury.address);
    expect(await escrow.paused()).to.equal(true);
  });

  it("(d2) başka escrow'a bağlı vault ile unpause reddedilir", async function () {
    const { escrow, otherVault, vault } = await loadFixture(fixture);
    const addr = await otherVault.getAddress();
    await escrow.setTreasury(await vault.getAddress());
    await overwriteTreasury(escrow, addr);
    await expect(escrow.unpause())
      .to.be.revertedWithCustomError(escrow, "TreasuryEscrowMismatch")
      .withArgs(addr);
  });
  // [TR] Açılış şartı (kullanıcı kararı "Açılış şartına ekle"): unpause hazine vault'unun rewards()'ının bağlı olmasını
  //      da ister; açılmış escrow'da hazine yalnız rewards'ı bağlı vault'a geçebilir (öneri ve execute).
  // [EN] Launch gate (user decision "add to the launch gate"): unpause also requires the treasury vault's rewards() to
  //      be bound; a launched escrow can only move to a vault with rewards bound (proposal and execute).
  describe("rewards bağlı olmalı / rewards must be bound (TreasuryRewardsNotBound)", function () {
    it("(e) rewards bağlı değilken unpause TreasuryRewardsNotBound(treasury) ile revert eder, escrow paused kalır", async function () {
      const { escrow, vault } = await loadFixture(fixture);
      const vaultAddr = await vault.getAddress();
      await escrow.setTreasury(vaultAddr); // açılış öncesi: rewards kontrolü yok
      expect(await escrow.treasury()).to.equal(vaultAddr);
      expect(await vault.rewards()).to.equal(ethers.ZeroAddress);
      await expect(escrow.unpause())
        .to.be.revertedWithCustomError(escrow, "TreasuryRewardsNotBound")
        .withArgs(vaultAddr);
      expect(await escrow.paused()).to.equal(true);
      expect(await escrow.launched()).to.equal(false);
    });

    it("(f) setRewards sonrası unpause geçer; launched true olur", async function () {
      const { owner, escrow, vault } = await loadFixture(fixture);
      await escrow.setTreasury(await vault.getAddress());
      await expect(escrow.unpause()).to.be.revertedWithCustomError(escrow, "TreasuryRewardsNotBound");
      await bindMockRewards(vault, owner);
      await expect(escrow.unpause()).to.emit(escrow, "Unpaused").withArgs(owner.address);
      expect(await escrow.paused()).to.equal(false);
      expect(await escrow.launched()).to.equal(true);
    });

    it("(g) açılış sonrası rewards'ı bağsız vault'a setTreasury önerisi reddedilir; execute de yeniden denetler", async function () {
      const { owner, escrow, vault } = await loadFixture(fixture);
      await escrow.setTreasury(await vault.getAddress());
      await bindMockRewards(vault, owner);
      await escrow.unpause();
      const Vault = await ethers.getContractFactory("ArafRevenueVault");
      const unbound = await Vault.deploy(await escrow.getAddress(), owner.address, owner.address);
      const unboundAddr = await unbound.getAddress();

      // Öneri adımı: erken hata.
      await expect(escrow.setTreasury(unboundAddr))
        .to.be.revertedWithCustomError(escrow, "TreasuryRewardsNotBound")
        .withArgs(unboundAddr);
      expect(await escrow.pendingTreasury()).to.equal(ethers.ZeroAddress);

      // Execute adımı: öneri bağlı bir vault'la yapılır, sonra hedefin rewards storage'ı sıfırlanır (yalnız yerel
      // hardhat ağı; vault.setRewards tek seferlik olduğundan bağı kaldırmanın başka yolu yok).
      const target = await Vault.deploy(await escrow.getAddress(), owner.address, owner.address);
      const targetAddr = await target.getAddress();
      const binding = await bindMockRewards(target, owner);
      await escrow.setTreasury(targetAddr);
      expect(await escrow.pendingTreasury()).to.equal(targetAddr);
      const bindingWord = ethers.zeroPadValue(await binding.getAddress(), 32).toLowerCase();
      let cleared = false;
      for (let i = 0; i < 64; i++) {
        const raw = await ethers.provider.getStorage(targetAddr, i);
        if (raw.toLowerCase() === bindingWord) {
          await ethers.provider.send("hardhat_setStorageAt", [targetAddr, ethers.toQuantity(i), ethers.ZeroHash]);
          cleared = true;
          break;
        }
      }
      expect(cleared, "rewards storage slot").to.equal(true);
      expect(await target.rewards()).to.equal(ethers.ZeroAddress);
      await time.increase(await escrow.TREASURY_CHANGE_DELAY());
      await expect(escrow.executeTreasuryChange())
        .to.be.revertedWithCustomError(escrow, "TreasuryRewardsNotBound")
        .withArgs(targetAddr);
      expect(await escrow.treasury()).to.equal(await vault.getAddress());
      expect(await escrow.pendingTreasury()).to.equal(targetAddr);
    });

    it("(h) rewards() fonksiyonu olmayan bağlı kontrat reddedilir (unpause, öneri)", async function () {
      const { owner, escrow, vault } = await loadFixture(fixture);
      // MockFakeTreasury escrow()'u doğru döndürür (bağlı) ama rewards() yok.
      const fake = await (await ethers.getContractFactory("MockFakeTreasury")).deploy(await escrow.getAddress());
      const fakeAddr = await fake.getAddress();
      await escrow.setTreasury(fakeAddr); // açılış öncesi kabul edilir
      await expect(escrow.unpause())
        .to.be.revertedWithCustomError(escrow, "TreasuryRewardsNotBound")
        .withArgs(fakeAddr);
      expect(await escrow.paused()).to.equal(true);

      // Açılış sonrası öneri adımında da reddedilir.
      await escrow.setTreasury(await vault.getAddress());
      await bindMockRewards(vault, owner);
      await escrow.unpause();
      await expect(escrow.setTreasury(fakeAddr))
        .to.be.revertedWithCustomError(escrow, "TreasuryRewardsNotBound")
        .withArgs(fakeAddr);
    });

    it("(h2) rewards() sıfırdan farklı dönen bağlı kontrat kabul edilir (MockFakeTreasuryBound)", async function () {
      const { escrow } = await loadFixture(fixture);
      const fake = await (await ethers.getContractFactory("MockFakeTreasuryBound")).deploy(await escrow.getAddress());
      await escrow.setTreasury(await fake.getAddress());
      await expect(escrow.unpause()).to.emit(escrow, "Unpaused");
    });

    // [TR] rewards() dönüşü ABI kuralıyla okunur: üst 96 bit kirliyse ya da alt 20 bayt sıfırsa bağlı sayılmaz.
    //      Eski "kelime != 0" kontrolü bu iki kelimeyi kabul ederdi.
    // [EN] The rewards() return is read under the ABI rule: dirty upper 96 bits or zero low 20 bytes are not bound.
    //      The old "word != 0" check would have accepted both words.
    const DIRTY_HIGH_ZERO_LOW = "0x" + "ff".repeat(12) + "00".repeat(20);
    const DIRTY_HIGH_NONZERO_LOW = "0x" + "00".repeat(11) + "01" + "00".repeat(18) + "be" + "ef";
    const CLEAN_NONZERO = "0x" + "00".repeat(30) + "be" + "ef";

    async function deployRaw(escrow, word) {
      const F = await ethers.getContractFactory("MockFakeTreasuryRawRewards");
      return F.deploy(await escrow.getAddress(), word);
    }

    it("(i) rewards() üst bitleri kirli, alt 20 baytı sıfır dönen hazine reddedilir (unpause, öneri)", async function () {
      const { owner, escrow, vault } = await loadFixture(fixture);
      const raw = await deployRaw(escrow, DIRTY_HIGH_ZERO_LOW);
      const rawAddr = await raw.getAddress();
      await escrow.setTreasury(rawAddr); // açılış öncesi kabul edilir
      await expect(escrow.unpause())
        .to.be.revertedWithCustomError(escrow, "TreasuryRewardsNotBound")
        .withArgs(rawAddr);
      expect(await escrow.paused()).to.equal(true);

      await escrow.setTreasury(await vault.getAddress());
      await bindMockRewards(vault, owner);
      await escrow.unpause();
      await expect(escrow.setTreasury(rawAddr))
        .to.be.revertedWithCustomError(escrow, "TreasuryRewardsNotBound")
        .withArgs(rawAddr);
    });

    it("(j) rewards() üst bitleri kirli, alt 20 baytı sıfır olmayan hazine de reddedilir; temiz kelime kabul edilir", async function () {
      const { escrow } = await loadFixture(fixture);
      const raw = await deployRaw(escrow, DIRTY_HIGH_NONZERO_LOW);
      const rawAddr = await raw.getAddress();
      await escrow.setTreasury(rawAddr);
      await expect(escrow.unpause())
        .to.be.revertedWithCustomError(escrow, "TreasuryRewardsNotBound")
        .withArgs(rawAddr);
      expect(await escrow.paused()).to.equal(true);

      // Aynı hazine temiz (ABI kuralına uyan) sıfır olmayan adres döndürünce açılış geçer.
      await raw.setRawRewardsWord(CLEAN_NONZERO);
      await expect(escrow.unpause()).to.emit(escrow, "Unpaused");
      expect(await escrow.launched()).to.equal(true);
    });
  });
});
