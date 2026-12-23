const { expect } = require("chai");
const fs = require("fs");
const path = require("path");
const {
  resolveProductionTokenConfig,
  resolveExternalTokenConfig,
  resolveFinalOwnerAddress,
  getTokenConfigSnapshot,
  setAndVerifyTokenConfig,
  assertEscrowBornPaused,
  main: deployMain,
} = require("../../contracts/scripts/deploy");
const os = require("os");

describe("deploy script config guards", function () {
  const OLD_NODE_ENV = process.env.NODE_ENV;
  const OLD_MAINNET_USDT = process.env.MAINNET_USDT_ADDRESS;
  const OLD_MAINNET_USDC = process.env.MAINNET_USDC_ADDRESS;
  const OLD_BASE_MAINNET_USDT = process.env.BASE_MAINNET_USDT_ADDRESS;
  const OLD_BASE_MAINNET_USDC = process.env.BASE_MAINNET_USDC_ADDRESS;
  const OLD_BASE_SEPOLIA_USDT = process.env.BASE_SEPOLIA_USDT_ADDRESS;
  const OLD_BASE_SEPOLIA_USDC = process.env.BASE_SEPOLIA_USDC_ADDRESS;
  const OLD_EXTERNAL_USDT = process.env.EXTERNAL_USDT_ADDRESS;
  const OLD_EXTERNAL_USDC = process.env.EXTERNAL_USDC_ADDRESS;
  const OLD_FINAL_OWNER = process.env.FINAL_OWNER_ADDRESS;

  after(function () {
    process.env.NODE_ENV = OLD_NODE_ENV;
    process.env.MAINNET_USDT_ADDRESS = OLD_MAINNET_USDT;
    process.env.MAINNET_USDC_ADDRESS = OLD_MAINNET_USDC;
    process.env.BASE_MAINNET_USDT_ADDRESS = OLD_BASE_MAINNET_USDT;
    process.env.BASE_MAINNET_USDC_ADDRESS = OLD_BASE_MAINNET_USDC;
    process.env.BASE_SEPOLIA_USDT_ADDRESS = OLD_BASE_SEPOLIA_USDT;
    process.env.BASE_SEPOLIA_USDC_ADDRESS = OLD_BASE_SEPOLIA_USDC;
    process.env.EXTERNAL_USDT_ADDRESS = OLD_EXTERNAL_USDT;
    process.env.EXTERNAL_USDC_ADDRESS = OLD_EXTERNAL_USDC;
    process.env.FINAL_OWNER_ADDRESS = OLD_FINAL_OWNER;
  });

  beforeEach(function () {
    delete process.env.MAINNET_USDT_ADDRESS;
    delete process.env.MAINNET_USDC_ADDRESS;
    delete process.env.BASE_MAINNET_USDT_ADDRESS;
    delete process.env.BASE_MAINNET_USDC_ADDRESS;
    delete process.env.BASE_SEPOLIA_USDT_ADDRESS;
    delete process.env.BASE_SEPOLIA_USDC_ADDRESS;
    delete process.env.EXTERNAL_USDT_ADDRESS;
    delete process.env.EXTERNAL_USDC_ADDRESS;
    delete process.env.FINAL_OWNER_ADDRESS;
    process.env.NODE_ENV = "production";
  });

  it("fails fast when base-mainnet token env vars are missing", function () {
    expect(() => resolveProductionTokenConfig({ chainId: 8453 })).to.throw(/BASE_MAINNET_USDT_ADDRESS/);
  });

  it("accepts BASE_MAINNET_* env vars on chain 8453", function () {
    process.env.BASE_MAINNET_USDT_ADDRESS = "0x1111111111111111111111111111111111111111";
    process.env.BASE_MAINNET_USDC_ADDRESS = "0x2222222222222222222222222222222222222222";

    const cfg = resolveProductionTokenConfig({ chainId: 8453 });
    expect(cfg.isProduction).to.equal(true);
    expect(cfg.usdtAddress).to.equal("0x1111111111111111111111111111111111111111");
    expect(cfg.usdcAddress).to.equal("0x2222222222222222222222222222222222222222");
  });

  it("accepts MAINNET_* alias only for base-mainnet", function () {
    process.env.MAINNET_USDT_ADDRESS = "0x1111111111111111111111111111111111111111";
    process.env.MAINNET_USDC_ADDRESS = "0x2222222222222222222222222222222222222222";
    const cfg = resolveProductionTokenConfig({ chainId: 8453 });
    expect(cfg.usdtAddress).to.equal("0x1111111111111111111111111111111111111111");
    expect(cfg.usdcAddress).to.equal("0x2222222222222222222222222222222222222222");
  });

  it("fails fast when base-sepolia uses MAINNET_* alias env vars", function () {
    process.env.MAINNET_USDT_ADDRESS = "0x1111111111111111111111111111111111111111";
    process.env.MAINNET_USDC_ADDRESS = "0x2222222222222222222222222222222222222222";
    process.env.BASE_SEPOLIA_USDT_ADDRESS = "0x3333333333333333333333333333333333333333";
    process.env.BASE_SEPOLIA_USDC_ADDRESS = "0x4444444444444444444444444444444444444444";
    expect(() => resolveProductionTokenConfig({ chainId: 84532 })).to.throw(/MAINNET_\*/);
  });

  it("accepts BASE_SEPOLIA_* env vars on chain 84532", function () {
    process.env.BASE_SEPOLIA_USDT_ADDRESS = "0x3333333333333333333333333333333333333333";
    process.env.BASE_SEPOLIA_USDC_ADDRESS = "0x4444444444444444444444444444444444444444";
    const cfg = resolveProductionTokenConfig({ chainId: 84532 });
    expect(cfg.usdtAddress).to.equal("0x3333333333333333333333333333333333333333");
    expect(cfg.usdcAddress).to.equal("0x4444444444444444444444444444444444444444");
  });

  it("fails fast when token env vars are zero addresses", function () {
    process.env.BASE_MAINNET_USDT_ADDRESS = "0x0000000000000000000000000000000000000000";
    process.env.BASE_MAINNET_USDC_ADDRESS = "0x2222222222222222222222222222222222222222";
    expect(() => resolveProductionTokenConfig({ chainId: 8453 })).to.throw(/BASE_MAINNET_USDT_ADDRESS/);
  });

  it("fails fast when token env vars are invalid addresses", function () {
    process.env.BASE_MAINNET_USDT_ADDRESS = "not-an-address";
    process.env.BASE_MAINNET_USDC_ADDRESS = "0x2222222222222222222222222222222222222222";
    expect(() => resolveProductionTokenConfig({ chainId: 8453 })).to.throw();
  });

  it("is mock-friendly in non-production mode", function () {
    process.env.NODE_ENV = "test";

    const cfg = resolveProductionTokenConfig({ chainId: 8453 });
    expect(cfg.isProduction).to.equal(false);
    expect(cfg.usdtAddress).to.equal(null);
    expect(cfg.usdcAddress).to.equal(null);
  });

  it("local/custom external token path accepts EXTERNAL_* env vars", function () {
    process.env.EXTERNAL_USDT_ADDRESS = "0x5555555555555555555555555555555555555555";
    process.env.EXTERNAL_USDC_ADDRESS = "0x6666666666666666666666666666666666666666";
    const cfg = resolveExternalTokenConfig();
    expect(cfg.usdtAddress).to.equal("0x5555555555555555555555555555555555555555");
    expect(cfg.usdcAddress).to.equal("0x6666666666666666666666666666666666666666");
  });

  it("local/custom external token path fails fast on invalid/zero EXTERNAL_* env vars", function () {
    process.env.EXTERNAL_USDT_ADDRESS = "0x0000000000000000000000000000000000000000";
    process.env.EXTERNAL_USDC_ADDRESS = "0x6666666666666666666666666666666666666666";
    expect(() => resolveExternalTokenConfig()).to.throw(/EXTERNAL_USDT_ADDRESS/);
  });

  it("security_public_mode_reverts_when_final_owner_missing", function () {
    expect(() =>
      resolveFinalOwnerAddress({
        deployMode: "public",
        treasuryAddress: "0x1111111111111111111111111111111111111111",
      })
    ).to.throw(/FINAL_OWNER_ADDRESS/);
  });

  it("security_public_mode_accepts_valid_final_owner", function () {
    process.env.FINAL_OWNER_ADDRESS = "0x2222222222222222222222222222222222222222";
    const owner = resolveFinalOwnerAddress({
      deployMode: "public",
      treasuryAddress: "0x1111111111111111111111111111111111111111",
    });
    expect(owner).to.equal("0x2222222222222222222222222222222222222222");
  });

  it("security_public_mode_reverts_when_final_owner_equals_treasury", function () {
    process.env.FINAL_OWNER_ADDRESS = "0x1111111111111111111111111111111111111111";
    expect(() =>
      resolveFinalOwnerAddress({
        deployMode: "public",
        treasuryAddress: "0x1111111111111111111111111111111111111111",
      })
    ).to.throw(/aynı olamaz/);
  });

  it("local_mode_can_fallback_final_owner_to_treasury", function () {
    const owner = resolveFinalOwnerAddress({
      deployMode: "local",
      treasuryAddress: "0x1111111111111111111111111111111111111111",
    });
    expect(owner).to.equal("0x1111111111111111111111111111111111111111");
  });

  it("getTokenConfigSnapshot_reads_explicit_getTokenConfig_tier_limits", async function () {
    const fakeEscrow = {
      getTokenConfig: async () => ({
        supported: true,
        allowSellOrders: true,
        allowBuyOrders: false,
        decimals: 6,
        tierMaxAmountsBaseUnit: [150n, 1500n, 7500n, 30000n],
      }),
    };

    const snapshot = await getTokenConfigSnapshot(fakeEscrow, "0x1111111111111111111111111111111111111111");
    expect(snapshot).to.deep.equal({
      supported: true,
      allowSellOrders: true,
      allowBuyOrders: false,
      decimals: 6,
      tierMaxAmountsBaseUnit: ["150", "1500", "7500", "30000"],
    });
  });

  it("getTokenConfigSnapshot_rejects_missing_tier_limits", async function () {
    const fakeEscrow = {
      getTokenConfig: async () => ({
        supported: true,
        allowSellOrders: true,
        allowBuyOrders: true,
        decimals: 6,
        tierMaxAmountsBaseUnit: [150n, 1500n],
      }),
    };

    await expect(
      getTokenConfigSnapshot(fakeEscrow, "0x1111111111111111111111111111111111111111")
    ).to.be.rejectedWith(/tier limit snapshot invalid/);
  });

  it("setAndVerifyTokenConfig_fails_on_mismatched_tier_limits", async function () {
    const config = {
      supported: true,
      allowSellOrders: true,
      allowBuyOrders: true,
      decimals: 6,
      tierMaxAmountsBaseUnit: [150n, 1500n, 7500n, 30000n],
    };
    const fakeEscrow = {
      setTokenConfig: async () => ({ wait: async () => ({ hash: "0xabc" }) }),
      getTokenConfig: async () => ({
        supported: true,
        allowSellOrders: true,
        allowBuyOrders: true,
        decimals: 6,
        tierMaxAmountsBaseUnit: [150n, 1500n, 7500n, 99999n],
      }),
    };

    await expect(
      setAndVerifyTokenConfig(fakeEscrow, "0x1111111111111111111111111111111111111111", "USDT", config)
    ).to.be.rejectedWith(/doğrulaması başarısız/);
  });

  it("setAndVerifyTokenConfig_pins_verification_read_to_receipt_block", async function () {
    const config = { supported: true, allowSellOrders: true, allowBuyOrders: true, decimals: 6, tierMaxAmountsBaseUnit: [150n, 1500n, 7500n, 30000n] };
    const seen = [];
    const fakeEscrow = {
      setTokenConfig: async () => ({ wait: async () => ({ hash: "0xabc", blockNumber: 777 }) }),
      getTokenConfig: async (...args) => {
        seen.push(args);
        return { ...config, tierMaxAmountsBaseUnit: config.tierMaxAmountsBaseUnit };
      },
    };
    const res = await setAndVerifyTokenConfig(fakeEscrow, "0x1111111111111111111111111111111111111111", "USDT", config);
    expect(seen).to.have.length(1);
    expect(seen[0][1]).to.deep.equal({ blockTag: 777 });
    expect(res.blockNumber).to.equal(777);
  });

  it("setAndVerifyTokenConfig_retries_block_lag_then_succeeds_pinned", async function () {
    const config = { supported: true, allowSellOrders: true, allowBuyOrders: true, decimals: 6, tierMaxAmountsBaseUnit: [150n, 1500n, 7500n, 30000n] };
    let calls = 0;
    const tags = [];
    const fakeEscrow = {
      setTokenConfig: async () => ({ wait: async () => ({ hash: "0xabc", blockNumber: 9 }) }),
      getTokenConfig: async (_a, o) => {
        tags.push(o.blockTag);
        if (++calls < 2) throw new Error("header not found");
        return config;
      },
    };
    await setAndVerifyTokenConfig(fakeEscrow, "0x1111111111111111111111111111111111111111", "USDT", config);
    expect(calls).to.equal(2);
    expect(tags).to.deep.equal([9, 9]);
  });

  it("setAndVerifyTokenConfig_pinned_read_mismatch_still_throws_without_retry", async function () {
    const config = { supported: true, allowSellOrders: true, allowBuyOrders: true, decimals: 6, tierMaxAmountsBaseUnit: [150n, 1500n, 7500n, 30000n] };
    let calls = 0;
    const fakeEscrow = {
      setTokenConfig: async () => ({ wait: async () => ({ hash: "0xabc", blockNumber: 5 }) }),
      getTokenConfig: async () => {
        calls++;
        return { supported: false, allowSellOrders: false, allowBuyOrders: false, decimals: 0, tierMaxAmountsBaseUnit: [0n, 0n, 0n, 0n] };
      },
    };
    await expect(
      setAndVerifyTokenConfig(fakeEscrow, "0x1111111111111111111111111111111111111111", "USDT", config)
    ).to.be.rejectedWith(/doğrulaması başarısız/);
    expect(calls).to.equal(1);
  });

  it("getTokenConfigSnapshot_without_blockTag_passes_no_override", async function () {
    const seen = [];
    const fakeEscrow = {
      getTokenConfig: async (...args) => { seen.push(args); return { supported: true, allowSellOrders: true, allowBuyOrders: true, decimals: 6, tierMaxAmountsBaseUnit: [1n, 2n, 3n, 4n] }; },
    };
    await getTokenConfigSnapshot(fakeEscrow, "0x1111111111111111111111111111111111111111");
    expect(seen[0]).to.have.length(1);
  });

  it("security_deploy_source_does_not_reintroduce_frontend_abi_generation_or_artifactPathSync", function () {
    const source = fs.readFileSync(path.resolve(__dirname, "../../contracts/scripts/deploy.js"), "utf8");
    expect(source).not.to.contain("syncAbiToFrontend");
    expect(source).not.to.contain("frontend/src/abi");
    expect(source).not.to.contain("artifactPathSync");
  });
});

// [TR] Açılış şartı: escrow kontrat gereği paused doğar; deploy.js pause çağırmaz, yalnız paused()==true doğrular.
//      Unpause yalnız hazine bu escrow'a bağlı vault iken geçer.
// [EN] Launch gate: the escrow is born paused by contract; deploy.js never calls pause(), it only verifies
//      paused()==true. Unpause only passes while the treasury is a vault wired to this escrow.
describe("deploy script launch pause", function () {
  this.timeout(120000);
  const prevEnv = { ...process.env };
  let dir;

  beforeEach(function () {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "araf-deploy-pause-"));
    for (const k of ["FINAL_OWNER_ADDRESS", "USE_EXTERNAL_TOKEN_ADDRESSES", "NODE_ENV", "VERIFY_AFTER_DEPLOY"]) {
      delete process.env[k];
    }
    process.env.ARAF_DEPLOYMENTS_DIR = dir;
    process.env.SKIP_FRONTEND_ENV_WRITE = "true";
  });

  afterEach(function () {
    process.env = { ...prevEnv };
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("deploy.js source never calls pause() and has no START_ESCROW_PAUSED switch", function () {
    const source = fs.readFileSync(path.resolve(__dirname, "../../contracts/scripts/deploy.js"), "utf8");
    expect(source).not.to.match(/\.pause\(/);
    expect(source).not.to.contain("START_ESCROW_PAUSED");
    expect(source).not.to.contain("pauseTxHash");
  });

  it("local deploy: escrow is born paused (Paused emitted by the deploy tx), manifest escrowPaused=true", async function () {
    const { ethers } = require("hardhat");
    const [deployer, treasury, multisig] = await ethers.getSigners();
    process.env.TREASURY_ADDRESS = treasury.address;
    process.env.FINAL_OWNER_ADDRESS = multisig.address;
    const { manifest } = await deployMain();
    const escrow = await ethers.getContractAt("ArafEscrow", manifest.escrowAddress);
    expect(await escrow.paused()).to.equal(true);
    expect(await escrow.owner()).to.equal(multisig.address);
    expect(manifest.escrowPaused).to.equal(true);
    expect(manifest).not.to.have.property("pauseTxHash");

    // Tek Paused event'i deploy tx'inden gelir; betik ayrıca pause tx'i göndermez.
    const pausedLogs = await escrow.queryFilter(escrow.filters.Paused());
    expect(pausedLogs).to.have.length(1);
    expect(pausedLogs[0].transactionHash).to.equal(manifest.deployTxHash);
    expect(pausedLogs[0].args.account).to.equal(deployer.address);
  });

  it("paused escrow: unpause is owner-only and reverts TreasuryEscrowMismatch while treasury is an EOA", async function () {
    const { ethers } = require("hardhat");
    const [deployer, treasury, multisig] = await ethers.getSigners();
    process.env.TREASURY_ADDRESS = treasury.address;
    process.env.FINAL_OWNER_ADDRESS = multisig.address;
    const { manifest } = await deployMain();
    const escrow = await ethers.getContractAt("ArafEscrow", manifest.escrowAddress);

    await expect(escrow.connect(deployer).unpause())
      .to.be.revertedWithCustomError(escrow, "OwnableUnauthorizedAccount");
    await expect(escrow.connect(multisig).unpause())
      .to.be.revertedWithCustomError(escrow, "TreasuryEscrowMismatch")
      .withArgs(treasury.address);
    expect(await escrow.paused()).to.equal(true);
  });

  it("assertEscrowBornPaused throws when the escrow is not paused", async function () {
    const { ethers } = require("hardhat");
    const { launchEscrow } = require("./helpers/launch");
    const [owner] = await ethers.getSigners();
    const { factory } = await require("../../contracts/scripts/deploy").getEscrowFactory();
    const escrow = await factory.deploy(owner.address);
    expect(await assertEscrowBornPaused(escrow)).to.equal(true);
    await launchEscrow(escrow, { owner });
    let err = null;
    try { await assertEscrowBornPaused(escrow); } catch (e) { err = e; }
    expect(err && err.message).to.match(/paused\(\) true dönmedi/);
  });
});
