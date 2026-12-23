// [TR] Açılış şartı: ArafEscrow durdurulmuş doğar; unpause yalnız hazine bu escrow'a bağlı vault iken geçer.
//      Emir açan testler bu yardımcıyla gerçek bir ArafRevenueVault kurar, setTreasury + unpause yapar.
// [EN] Launch gate: ArafEscrow is born paused; unpause only passes while the treasury is a vault wired to this
//      escrow. Order-opening tests use this helper to deploy a real ArafRevenueVault, setTreasury and unpause.
const { ethers } = require("hardhat");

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

module.exports = { launchEscrow };
