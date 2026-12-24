// [TR] Açılış şartı: ArafEscrow durdurulmuş doğar; unpause yalnız hazine bu escrow'a bağlı vault iken geçer.
//      Emir açan testler bu yardımcıyla gerçek bir ArafRevenueVault kurar, setTreasury + unpause yapar.
// [EN] Launch gate: ArafEscrow is born paused; unpause only passes while the treasury is a vault wired to this
//      escrow. Order-opening tests use this helper to deploy a real ArafRevenueVault, setTreasury and unpause.
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

/**
 * @param {Contract} escrow             paused ArafEscrow (owner = `owner`)
 * @param {object}   [opts]
 * @param {Signer}   [opts.owner]          escrow owner; defaults to the first signer
 * @param {string}   [opts.finalTreasury]  vault finalTreasury; defaults to the owner address
 * @returns {Promise<Contract>} the vault now set as treasury
 */
async function launchEscrow(escrow, opts = {}) {
  const owner = opts.owner || (await ethers.getSigners())[0];
  const finalTreasury = opts.finalTreasury || owner.address;
  const Vault = await ethers.getContractFactory("ArafRevenueVault", owner);
  const vault = await Vault.deploy(await escrow.getAddress(), finalTreasury, owner.address);
  await vault.waitForDeployment();
  await escrow.connect(owner).setTreasury(await vault.getAddress());
  await escrow.connect(owner).unpause();
  return vault;
}

/**
 * [TR] Hazine zaman kilidi: açılış öncesi setTreasury anında uygular; açılıştan sonra öneri + TREASURY_CHANGE_DELAY
 *      bekleme + executeTreasuryChange. Açılmış escrow'da hazineyi değiştirmek isteyen testler bunu kullanır.
 * [EN] Treasury timelock: before launch setTreasury applies at once; after launch it is propose + wait
 *      TREASURY_CHANGE_DELAY + executeTreasuryChange. Tests that change the treasury of a launched escrow use this.
 * @param {Contract} escrow
 * @param {string}   newTreasury
 * @param {Signer}   [owner]  defaults to the escrow's connected runner
 */
async function applyTreasuryChange(escrow, newTreasury, owner) {
  const e = owner ? escrow.connect(owner) : escrow;
  await e.setTreasury(newTreasury);
  if (await escrow.launched()) {
    await time.increase(await escrow.TREASURY_CHANGE_DELAY());
    await e.executeTreasuryChange();
  }
}

module.exports = { launchEscrow, applyTreasuryChange };
