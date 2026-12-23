const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture } = require("@nomicfoundation/hardhat-network-helpers");
const { deployEscrowWithLibraries } = require("../../contracts/scripts/deploy");

// [TR] Açılış şartı: escrow paused doğar; unpause() yalnız escrow.treasury() bu escrow'a bağlı vault iken geçer
//      (setTreasury ile aynı kontrol, TreasuryEscrowMismatch). pause() değişmedi; her unpause yeniden denetler.
// [EN] Launch gate: the escrow is born paused; unpause() only passes while escrow.treasury() is a vault wired to
//      this escrow (same check as setTreasury, TreasuryEscrowMismatch). pause() is unchanged; every unpause re-checks.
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

  it("(c) setTreasury(bağlı vault) sonrası unpause geçer ve Unpaused yayılır", async function () {
    const { owner, escrow, vault } = await loadFixture(fixture);
    await escrow.setTreasury(await vault.getAddress());
    await expect(escrow.unpause()).to.emit(escrow, "Unpaused").withArgs(owner.address);
    expect(await escrow.paused()).to.equal(false);
  });

  it("(d) sonradan pause + unpause yine hazineyi denetler (hazine EOA'ya dönmüşse revert)", async function () {
    const { escrow, vault, finalTreasury } = await loadFixture(fixture);
    const vaultAddr = await vault.getAddress();
    await escrow.setTreasury(vaultAddr);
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
});
