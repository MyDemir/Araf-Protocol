"use strict";

// BLG-ER-0003: SIWE login for EOA, ERC-6492 (counterfactual) and EIP-1271 wallets.
// Real route + real siwe service + real verifier; Redis, models and the RPC provider are fakes.

const express = require("express");
const request = require("supertest");
const { ethers } = require("ethers");
const { SiweMessage } = require("siwe");

const JWT_SECRET = "k7Q2vX9pL4mZ8rT1wB6nY3cF5hJ0dS2gA7eU9iO4qW1xR8tV6yN3bM5zK2jH0lP9sD4fG7aC1";
const SUFFIX = "6492".repeat(16);
const CONTRACT_SIG = "0x" + "ab".repeat(200);
const WRAPPED_SIG = "0x" + "cd".repeat(300) + SUFFIX;
const MAGIC_1271 = "0x1626ba7e" + "0".repeat(56);
const UNAVAILABLE = "Kimlik doğrulama servisi geçici olarak kullanılamıyor.";
const owner = ethers.Wallet.createRandom();
const SMART_WALLET = ethers.Wallet.createRandom().address;

function fakeRedis() {
  const kv = new Map();
  const multi = () => {
    const m = { setEx: () => m, sAdd: () => m, sRem: () => m, expire: () => m, del: () => m, exec: async () => [] };
    return m;
  };
  return {
    kv,
    get: async (k) => kv.get(k) ?? null,
    getDel: async (k) => { const v = kv.get(k) ?? null; kv.delete(k); return v; },
    multi,
  };
}

function fakeProvider({ code = "0x6001", result = MAGIC_1271 } = {}) {
  return { getCode: jest.fn(async () => code), call: jest.fn(async () => result) };
}

function loadApp(provider) {
  const redis = fakeRedis();
  const termsUpdateOne = jest.fn(async () => ({}));
  const getSharedProvider = jest.fn(() => {
    if (!provider) throw new Error("BASE_RPC_URL tanımlı değil.");
    return provider;
  });
  let router;
  let verifier;
  jest.isolateModules(() => {
    jest.doMock("../../backend/scripts/config/redis", () => ({ getRedisClient: () => redis, isReady: () => true }));
    jest.doMock("../../backend/scripts/utils/logger", () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
    jest.doMock("../../backend/scripts/services/rpcProvider", () => ({ getSharedProvider }));
    jest.doMock("../../backend/scripts/models/TermsAcceptance", () => ({ updateOne: termsUpdateOne, findOne: jest.fn() }));
    jest.doMock("../../backend/scripts/models/User", () => ({
      findOneAndUpdate: jest.fn(async () => ({ checkBanExpiry: async () => {}, toPublicProfile: () => ({}) })),
      findOne: jest.fn(),
    }));
    jest.doMock("../../backend/scripts/models/Trade", () => ({ exists: jest.fn() }));
    jest.doMock("../../backend/scripts/middleware/rateLimiter", () => ({
      authLimiter: (_req, _res, next) => next(),
      nonceLimiter: (_req, _res, next) => next(),
    }));
    jest.doMock("../../backend/scripts/middleware/auth", () => ({
      requireAuth: (_req, _res, next) => next(),
      requireSessionWalletMatch: (_req, _res, next) => next(),
    }));
    jest.doMock("../../backend/scripts/services/encryption", () => ({
      encryptPayoutProfile: jest.fn(), decryptPayoutProfile: jest.fn(), buildPayoutFingerprint: jest.fn(),
    }));
    router = require("../../backend/scripts/routes/auth");
    verifier = require("../../backend/scripts/services/signatureVerifier");
  });
  const app = express();
  app.use(express.json({ limit: "50kb" }));
  app.use("/api/auth", router);
  return { app, redis, termsUpdateOne, verifier };
}

function buildMessage(redis, address, extra = {}) {
  const { CURRENT_TERMS_VERSION } = require("../../backend/scripts/config/terms");
  redis.kv.set(`nonce:${address.toLowerCase()}`, "abcdefgh12345678");
  return new SiweMessage({
    domain: "localhost",
    address,
    statement: `I accept the Araf Terms of Use v${CURRENT_TERMS_VERSION} and sign in.`,
    uri: "https://localhost",
    version: "1",
    chainId: 8453,
    nonce: "abcdefgh12345678",
    issuedAt: new Date().toISOString(),
    ...extra,
  }).prepareMessage();
}

const post = (app, message, signature) => request(app).post("/api/auth/verify").send({ message, signature });
const nonceAlive = (redis, address) => redis.kv.has(`nonce:${address.toLowerCase()}`);

describe("smart wallet SIWE signatures (BLG-ER-0003)", () => {
  const originalEnv = process.env;
  beforeEach(() => {
    process.env = { ...originalEnv, JWT_SECRET, EXPECTED_CHAIN_ID: "8453" };
    delete process.env.SIWE_DOMAIN;
    delete process.env.SIWE_URI;
  });
  afterEach(() => jest.resetModules());
  afterAll(() => { process.env = originalEnv; });

  it("EOA: logs in without any RPC call", async () => {
    const provider = fakeProvider();
    const { app, redis } = loadApp(provider);
    const message = buildMessage(redis, owner.address);
    const res = await post(app, message, await owner.signMessage(message));
    expect(res.status).toBe(200);
    expect(res.body.wallet).toBe(owner.address.toLowerCase());
    expect(provider.getCode).not.toHaveBeenCalled();
    expect(provider.call).not.toHaveBeenCalled();
  });

  it("EOA: an expired or not-yet-valid message is still rejected", async () => {
    const { app, redis } = loadApp(fakeProvider());
    for (const extra of [
      { expirationTime: new Date(Date.now() - 1000).toISOString() },
      { notBefore: new Date(Date.now() + 60000).toISOString() },
    ]) {
      const message = buildMessage(redis, owner.address, extra);
      const res = await post(app, message, await owner.signMessage(message));
      expect(res.status).toBe(401);
    }
  });

  it("EIP-1271: accepts the magic value, stores the long signature, calls isValidSignature on the wallet", async () => {
    const provider = fakeProvider();
    const { app, redis, termsUpdateOne } = loadApp(provider);
    const message = buildMessage(redis, SMART_WALLET);
    const res = await post(app, message, CONTRACT_SIG);
    expect(res.status).toBe(200);
    expect(res.body.wallet).toBe(SMART_WALLET.toLowerCase());
    const [tx] = provider.call.mock.calls[0];
    expect(tx.to).toBe(SMART_WALLET);
    expect(tx.enableCcipRead).toBeUndefined();
    const iface = new ethers.Interface(["function isValidSignature(bytes32,bytes) returns (bytes4)"]);
    const [hash, sig] = iface.decodeFunctionData("isValidSignature", tx.data);
    expect(hash).toBe(ethers.hashMessage(message));
    expect(sig).toBe(CONTRACT_SIG);
    expect(termsUpdateOne.mock.calls[0][1].$setOnInsert.signature).toBe(CONTRACT_SIG);
    expect(nonceAlive(redis, SMART_WALLET)).toBe(false);
  });

  it("EIP-1271: a 65-byte signature of a contract owner falls back to the contract check", async () => {
    const provider = fakeProvider();
    const { app, redis } = loadApp(provider);
    const message = buildMessage(redis, SMART_WALLET);
    const res = await post(app, message, await owner.signMessage(message));
    expect(res.status).toBe(200);
    expect(provider.call).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["another return value", { result: "0xffffffff" + "0".repeat(56) }],
    ["an address without code", { code: "0x" }],
  ])("EIP-1271: %s gives 401 and keeps the nonce", async (_name, opts) => {
    const { app, redis } = loadApp(fakeProvider(opts));
    const res = await post(app, buildMessage(redis, SMART_WALLET), CONTRACT_SIG);
    expect(res.status).toBe(401);
    expect(nonceAlive(redis, SMART_WALLET)).toBe(true);
  });

  it("ERC-6492: 0x01 from the deployless validator logs in", async () => {
    const provider = fakeProvider({ result: "0x01" });
    const { app, redis, verifier } = loadApp(provider);
    const message = buildMessage(redis, SMART_WALLET);
    const res = await post(app, message, WRAPPED_SIG);
    expect(res.status).toBe(200);
    expect(provider.getCode).not.toHaveBeenCalled();
    const [tx] = provider.call.mock.calls[0];
    expect(tx.to).toBeUndefined();
    const bytecode = verifier.ERC6492_VALIDATOR_BYTECODE;
    expect(tx.data.startsWith(bytecode)).toBe(true);
    const [address, hash, sig] = ethers.AbiCoder.defaultAbiCoder().decode(
      ["address", "bytes32", "bytes"], "0x" + tx.data.slice(bytecode.length)
    );
    expect(address).toBe(SMART_WALLET);
    expect(hash).toBe(ethers.hashMessage(message));
    expect(sig).toBe(WRAPPED_SIG);
  });

  it("ERC-6492: 0x00 gives 401", async () => {
    const { app, redis } = loadApp(fakeProvider({ result: "0x00" }));
    const res = await post(app, buildMessage(redis, SMART_WALLET), WRAPPED_SIG);
    expect(res.status).toBe(401);
  });

  it.each([["EIP-1271", CONTRACT_SIG], ["ERC-6492", WRAPPED_SIG]])(
    "without a provider %s is rejected with 401",
    async (_name, signature) => {
      const { app, redis } = loadApp(null);
      const res = await post(app, buildMessage(redis, SMART_WALLET), signature);
      expect(res.status).toBe(401);
    }
  );

  it("without a provider the EOA path still works", async () => {
    const { app, redis } = loadApp(null);
    const message = buildMessage(redis, owner.address);
    const res = await post(app, message, await owner.signMessage(message));
    expect(res.status).toBe(200);
  });

  it.each([
    ["network failure", Object.assign(new Error("ECONNRESET"), { code: "NETWORK_ERROR" })],
    ["non-revert eth_call error", Object.assign(new Error("missing revert data"), {
      code: "CALL_EXCEPTION", data: null, info: { error: { code: -32603, message: "internal error" } },
    })],
  ])("RPC %s gives 503 and keeps the nonce", async (_name, err) => {
    const provider = fakeProvider();
    provider.call.mockRejectedValue(err);
    const { app, redis } = loadApp(provider);
    const res = await post(app, buildMessage(redis, SMART_WALLET), CONTRACT_SIG);
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: UNAVAILABLE });
    expect(nonceAlive(redis, SMART_WALLET)).toBe(true);
  });

  it("a reverting wallet contract is an invalid signature (401), not an outage", async () => {
    const provider = fakeProvider();
    provider.call.mockRejectedValue(Object.assign(new Error("execution reverted"), {
      code: "CALL_EXCEPTION", data: null, info: { error: { code: 3, message: "execution reverted" } },
    }));
    const { app, redis } = loadApp(provider);
    const res = await post(app, buildMessage(redis, SMART_WALLET), CONTRACT_SIG);
    expect(res.status).toBe(401);
  });

  it("EIP-1271: a contract echoing the calldata is rejected (magic value must fill the whole word)", async () => {
    const provider = fakeProvider();
    provider.call.mockImplementation(async (tx) => tx.data);
    const { app, redis } = loadApp(provider);
    const res = await post(app, buildMessage(redis, SMART_WALLET), CONTRACT_SIG);
    expect(provider.call.mock.calls[0][0].data.startsWith("0x1626ba7e")).toBe(true);
    expect(res.status).toBe(401);
    expect(nonceAlive(redis, SMART_WALLET)).toBe(true);
  });

  it("allows 4 concurrent contract wallet checks, answers 503 to the 5th and frees the slots", async () => {
    const provider = fakeProvider();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    provider.getCode.mockImplementation(async () => { await gate; return "0x6001"; });
    const { app, redis } = loadApp(provider);
    const message = buildMessage(redis, SMART_WALLET);
    const pending = [1, 2, 3, 4].map(() => post(app, message, CONTRACT_SIG).then((r) => r));
    while (provider.getCode.mock.calls.length < 4) await new Promise((r) => setTimeout(r, 5));

    const fifth = await post(app, message, CONTRACT_SIG);
    expect(fifth.status).toBe(503);
    expect(fifth.body).toEqual({ error: UNAVAILABLE });
    expect(provider.getCode).toHaveBeenCalledTimes(4);
    // The EOA path needs no slot.
    const eoaMessage = buildMessage(redis, owner.address);
    expect((await post(app, eoaMessage, await owner.signMessage(eoaMessage))).status).toBe(200);

    release();
    await Promise.all(pending);
    expect((await post(app, buildMessage(redis, SMART_WALLET), CONTRACT_SIG)).status).toBe(200);
  });

  it("a wrong 65-byte signature is 401 even when getCode fails; a longer one is 503", async () => {
    const provider = fakeProvider();
    provider.getCode.mockRejectedValue(Object.assign(new Error("ECONNRESET"), { code: "NETWORK_ERROR" }));
    const { app, redis } = loadApp(provider);
    const message = buildMessage(redis, SMART_WALLET);
    expect((await post(app, message, await owner.signMessage(message))).status).toBe(401);
    expect((await post(app, message, CONTRACT_SIG)).status).toBe(503);
    expect(nonceAlive(redis, SMART_WALLET)).toBe(true);
  });

  it("accepts up to 20000 hex and rejects longer, shorter or non-hex signatures with 400", async () => {
    const provider = fakeProvider();
    const { app, redis } = loadApp(provider);
    expect((await post(app, buildMessage(redis, SMART_WALLET), "0x" + "a".repeat(20000))).status).toBe(200);
    for (const bad of ["0x" + "a".repeat(20001), "0x" + "a".repeat(20002), "0x" + "a".repeat(128), "0x" + "zz".repeat(65)]) {
      expect((await post(app, buildMessage(redis, SMART_WALLET), bad)).status).toBe(400);
    }
  });
});
