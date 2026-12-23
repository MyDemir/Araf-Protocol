"use strict";

// Seller-signed payout statement: real routes, real verifier, real encryption and real mongoose schemas;
// only DB calls, Redis, rate limiters, auth middleware and the RPC provider are faked.

const express = require("express");
const request = require("supertest");
const { ethers } = require("ethers");

const mockProvider = { getCode: jest.fn(), call: jest.fn() };
jest.mock("../../backend/scripts/config/redis", () => ({ getRedisClient: () => ({}), isReady: () => true }));
jest.mock("../../backend/scripts/utils/logger", () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock("../../backend/scripts/services/rpcProvider", () => ({
  ...jest.requireActual("../../backend/scripts/services/rpcProvider"),
  getSharedProvider: () => mockProvider,
}));
jest.mock("../../backend/scripts/services/siwe", () => ({ issuePIIToken: jest.fn() }));
jest.mock("../../backend/scripts/services/paymentRails", () => require("./helpers/paymentRailsPassthrough"));
jest.mock("../../backend/scripts/services/identityNormalizationGuard", () => ({ verifyIdentityNormalization: jest.fn() }));
jest.mock("../../backend/scripts/services/onchainTradeState", () => ({ isTradeActiveOnChain: async () => true }));
jest.mock("../../backend/scripts/middleware/rateLimiter", () => new Proxy({}, { get: () => (_req, _res, next) => next() }));
const mockSession = { wallet: null };
jest.mock("../../backend/scripts/middleware/auth", () => {
  const pass = (req, _res, next) => { req.wallet = mockSession.wallet; next(); };
  return { requireAuth: pass, requirePIIToken: pass, requireSessionWalletMatch: pass };
});

const ORIGINAL_ENV = process.env;
process.env = {
  ...ORIGINAL_ENV,
  EXPECTED_CHAIN_ID: "8453",
  ARAF_ESCROW_ADDRESS: "",
  KMS_PROVIDER: "env",
  MASTER_ENCRYPTION_KEY: "a1".repeat(32),
};

const User = require("../../backend/scripts/models/User");
const Trade = require("../../backend/scripts/models/Trade");
const Order = require("../../backend/scripts/models/Order");
const worker = require("../../backend/scripts/services/eventListener");
const {
  canonicalPayoutJson,
  buildPayoutAttestationMessage,
  buildPayoutPayload,
  verifyPayoutAttestation,
} = require("../../backend/scripts/services/payoutAttestation");

const app = express();
app.use(express.json({ limit: "50kb" }));
app.use("/api/auth", require("../../backend/scripts/routes/auth"));
app.use("/api/pii", require("../../backend/scripts/routes/pii"));
let failedBody;
app.use((err, req, res, _next) => { failedBody = req.body; res.status(500).json({ error: err.message }); });

const seller = ethers.Wallet.createRandom();
const stranger = ethers.Wallet.createRandom();
const SELLER = seller.address.toLowerCase();
const BUYER = ethers.Wallet.createRandom().address.toLowerCase();
const REJECTED = { error: "Ödeme bilgisi beyanı doğrulanamadı." };
const IBAN = "TR330006100519786457841326";

const PROFILE = {
  rail: "TR_IBAN",
  country: "TR",
  contact: { channel: "telegram", value: "satici_1" },
  fields: {
    account_holder_name: "Ayşe Yılmaz", iban: IBAN, routing_number: null, account_number: null,
    account_type: null, bic: null, bank_name: "Banka",
  },
};
// The signed payload holds the normalized values that get encrypted.
const PAYLOAD = { rail: "TR_IBAN", country: "TR", payout_details: PROFILE.fields, contact: PROFILE.contact };

async function sign({ signer = seller, wallet = SELLER, chainId = 8453, payload = PAYLOAD } = {}) {
  const message = buildPayoutAttestationMessage({ wallet, chainId, payload });
  return { message, signature: await signer.signMessage(message) };
}

let saved;
const query = (value) => ({ select: () => { const p = Promise.resolve(value()); p.lean = () => p; return p; } });

beforeEach(() => {
  saved = null;
  mockSession.wallet = SELLER;
  mockProvider.getCode.mockReset().mockResolvedValue("0x");
  mockProvider.call.mockReset();
  jest.spyOn(User, "findOne").mockImplementation((q) => query(() => (q.wallet_address === SELLER ? saved && User.hydrate(saved) : null)));
  jest.spyOn(User.prototype, "save").mockImplementation(async function save() {
    await this.validate();
    saved = this.toObject();
  });
  jest.spyOn(User, "updateOne").mockImplementation(async (_filter, update) => {
    const doc = User.hydrate(saved);
    doc.set(update.$set);
    saved = doc.toObject();
    return { matchedCount: 1 };
  });
  jest.spyOn(Trade, "exists").mockResolvedValue(null);
  jest.spyOn(Order, "exists").mockResolvedValue(null);
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => { process.env = ORIGINAL_ENV; });

const put = async (attestation) =>
  request(app).put("/api/auth/profile").send({ payoutProfile: PROFILE, payout_attestation: attestation });

// Locks a trade for the current seller profile and returns the stored trade document.
async function lockTrade() {
  const trade = new Trade({
    onchain_escrow_id: "7", maker_address: SELLER, taker_address: BUYER, status: "LOCKED",
    token_address: BUYER, tier: 0,
  });
  const buyer = { payout_profile: { rail: "TR_IBAN", country: "TR", payout_details_enc: "buyer-enc", fingerprint: {} } };
  User.findOne.mockImplementation((q) => query(() => (q.wallet_address === SELLER ? saved : buyer)));
  jest.spyOn(Trade, "findOneAndUpdate").mockImplementation(async (_filter, update) => {
    trade.set(update.$set);
    return trade;
  });
  await worker._captureLockedTradeSnapshot({
    tradeId: 7n, lockedAt: new Date(Date.now() + 3600_000), makerAddress: SELLER, takerAddress: BUYER,
  });
  return trade.toObject();
}

async function revealAsBuyer(trade) {
  jest.spyOn(Trade, "findById").mockReturnValue(query(() => trade));
  mockSession.wallet = BUYER;
  return request(app).get(`/api/pii/${trade._id}`);
}

describe("canonicalPayoutJson / message", () => {
  it("sorts keys at every level, skips undefined, keeps null and array order", () => {
    expect(canonicalPayoutJson({ b: [2, 1, { z: 1, a: null }], a: { d: undefined, c: "x y" } }))
      .toBe('{"a":{"c":"x y"},"b":[2,1,{"a":null,"z":1}]}');
  });

  it("builds the exact statement text", () => {
    expect(buildPayoutAttestationMessage({ wallet: seller.address, chainId: 8453, payload: { rail: "R", country: "TR" } }))
      .toBe(`Araf Protocol ödeme bilgisi beyanı\nCüzdan: ${SELLER}\nZincir: 8453\nSürüm: 1\nBilgi: {"country":"TR","rail":"R"}`);
  });

  it("rejects when no expected chain id is configured", async () => {
    const attestation = await sign({ chainId: null });
    await expect(verifyPayoutAttestation({ wallet: SELLER, chainId: null, payload: PAYLOAD, attestation })).resolves.toBe(false);
  });
});

describe("PUT /api/auth/profile payout_attestation", () => {
  it("accepts a correct statement and stores only the encrypted signature", async () => {
    const attestation = await sign();
    const res = await put(attestation);
    expect(res.status).toBe(200);
    const stored = saved.payout_profile.attestation;
    expect(stored.chain_id).toBe(8453);
    expect(stored.signed_at).toBeInstanceOf(Date);
    expect(stored.signature_enc).toEqual(expect.any(String));
    const raw = JSON.stringify(saved);
    for (const secret of [IBAN, "Yılmaz", "satici_1", attestation.signature.slice(2)]) expect(raw).not.toContain(secret);
  });

  it.each([
    ["no statement", async () => undefined],
    ["a different text", async () => {
      const message = `${(await sign()).message}\n`;
      return { message, signature: await seller.signMessage(message) };
    }],
    ["another wallet's signature", () => sign({ signer: stranger })],
    ["a different chain id", () => sign({ chainId: 1 })],
    ["a different payload", () => sign({ payload: { ...PAYLOAD, payout_details: { ...PROFILE.fields, iban: "TR963456789012345678901234" } } })],
  ])("rejects %s with 400 and writes nothing", async (_name, build) => {
    const res = await put(await build());
    expect(res.status).toBe(400);
    expect(res.body).toEqual(REJECTED);
    expect(saved).toBeNull();
  });

  it("verifies contract wallets through EIP-1271 and answers 503 when the RPC fails", async () => {
    const attestation = { ...(await sign()), signature: `0x${"ab".repeat(200)}` };
    mockProvider.getCode.mockResolvedValue("0x6001");
    mockProvider.call.mockResolvedValue(`0x1626ba7e${"0".repeat(56)}`);
    expect((await put(attestation)).status).toBe(200);

    mockProvider.call.mockRejectedValue(Object.assign(new Error("ECONNRESET"), { code: "NETWORK_ERROR" }));
    const res = await put(attestation);
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ error: "Kimlik doğrulama servisi geçici olarak kullanılamıyor." });
  });

  it("keeps the statement (plaintext PII) out of the body the error handler logs", async () => {
    Trade.exists.mockRejectedValue(new Error("db down"));
    const res = await put(await sign());
    expect(res.status).toBe(500);
    expect(failedBody).not.toHaveProperty("payout_attestation");
  });

  it("DELETE /profile clears the statement", async () => {
    await put(await sign());
    const res = await request(app).delete("/api/auth/profile");
    expect(res.status).toBe(200);
    expect(saved.payout_profile.attestation.signature_enc).toBeNull();
    expect(saved.payout_profile.attestation.chain_id).toBeNull();
  });
});

describe("POST /api/auth/profile/attestation-message", () => {
  const messageFor = (payoutProfile) => request(app).post("/api/auth/profile/attestation-message").send({ payoutProfile });

  it("returns the message PUT accepts for the same raw input and writes nothing", async () => {
    const raw = {
      rail: "tr_iban",
      country: " tr ",
      contact: { channel: "Telegram", value: "@satici_1 " },
      fields: { ...PROFILE.fields, account_holder_name: "  Ayşe   Yılmaz ", iban: "tr33 0006 1005 1978 6457 8413 26" },
    };
    const res = await messageFor(raw);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ message: (await sign()).message });
    expect(saved).toBeNull();

    const attestation = { message: res.body.message, signature: await seller.signMessage(res.body.message) };
    const stored = await request(app).put("/api/auth/profile").send({ payoutProfile: raw, payout_attestation: attestation });
    expect(stored.status).toBe(200);
  });

  it("answers invalid input with the same 400 as PUT", async () => {
    const bad = { ...PROFILE, fields: { ...PROFILE.fields, iban: "TR00" } };
    const res = await messageFor(bad);
    const viaPut = await request(app).put("/api/auth/profile").send({ payoutProfile: bad });
    expect(res.status).toBe(400);
    expect(res.body).toEqual(viaPut.body);
  });

  it("builds the sample shared with the frontend test byte for byte", () => {
    const fixture = require("../frontend/fixtures/payoutAttestation.fixture.json");
    const { rail, country, fields, contact } = fixture.payoutProfile;
    expect(buildPayoutAttestationMessage({
      wallet: fixture.wallet,
      chainId: fixture.chainId,
      payload: buildPayoutPayload({ rail, country, details: fields, contactChannel: contact.channel, contactValue: contact.value }),
    })).toBe(fixture.message);
  });
});

describe("snapshot and reveal", () => {
  it("copies the statement into the maker snapshot and returns it to the buyer", async () => {
    const attestation = await sign();
    await put(attestation);
    const trade = await lockTrade();
    expect(trade.payout_snapshot.maker.attestation).toEqual({
      signature_enc: saved.payout_profile.attestation.signature_enc,
      chain_id: 8453,
    });

    const res = await revealAsBuyer(trade);
    expect(res.status).toBe(200);
    expect(res.body.attestation).toEqual(attestation);
    expect(ethers.verifyMessage(res.body.attestation.message, res.body.attestation.signature)).toBe(seller.address);
  });

  it("returns attestation:null for a legacy unsigned snapshot", async () => {
    await put(await sign());
    saved.payout_profile.attestation = undefined;
    const res = await revealAsBuyer(await lockTrade());
    expect(res.status).toBe(200);
    expect(res.body.attestation).toBeNull();
    expect(res.body.payoutProfile.fields.iban).toBe(IBAN);
  });
});

describe("GET /api/auth/me payoutAttested", () => {
  it.each([[true, { _id: "x" }], [false, null]])("is %s", async (expected, attestedRow) => {
    jest.spyOn(User, "exists").mockImplementation(async (filter) =>
      (filter["payout_profile.attestation.signature_enc"] ? attestedRow : { _id: "x" }));
    User.findOne.mockImplementation(() => ({ select: () => ({ lean: async () => null }) }));
    const res = await request(app).get("/api/auth/me");
    expect(res.body.payoutAttested).toBe(expected);
  });
});
