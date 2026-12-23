"use strict";

// BLG-KD-0007: DELETE /api/auth/profile kayıtlı ödeme profilini boşaltır; açık işlem/emir varken 409.
// Gerçek auth middleware ve gerçek User metodları kullanılır; yalnız DB sorguları sahtedir.

const express = require("express");
const cookieParser = require("cookie-parser");
const request = require("supertest");

jest.mock("../../backend/scripts/middleware/rateLimiter", () => ({
  authLimiter: (_req, _res, next) => next(),
  nonceLimiter: (_req, _res, next) => next(),
}));
jest.mock("../../backend/scripts/services/siwe", () => ({
  verifyJWT: jest.fn((t) => {
    if (t !== "good") throw new Error("bad token");
    return { type: "auth", sub: "0x1111111111111111111111111111111111111111", jti: "j" };
  }),
  isJWTBlacklisted: jest.fn(async () => false),
  revokeRefreshToken: jest.fn(async () => {}),
  blacklistJWT: jest.fn(async () => true),
}));
jest.mock("../../backend/scripts/utils/logger", () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const User = require("../../backend/scripts/models/User");
const Trade = require("../../backend/scripts/models/Trade");
const Order = require("../../backend/scripts/models/Order");
const router = require("../../backend/scripts/routes/auth");

const WALLET = "0x1111111111111111111111111111111111111111";

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use("/api/auth", router);
app.use((err, _req, res, _next) => res.status(500).json({ error: err.message }));

let doc;

// Sorgu filtresini sahte kayıtlara uygular; durum/rol/taraf koşulları gerçekten sınanır.
function matches(filter, row) {
  return Object.entries(filter).every(([key, cond]) => {
    if (key === "$or") return cond.some((c) => matches(c, row));
    if (cond && typeof cond === "object" && cond.$in) return cond.$in.includes(row[key]);
    return row[key] === cond;
  });
}
function seed({ trades = [], orders = [] } = {}) {
  jest.spyOn(Trade, "exists").mockImplementation(async (f) => trades.some((t) => matches(f, t)));
  jest.spyOn(Order, "exists").mockImplementation(async (f) => orders.some((o) => matches(f, o)));
}

beforeEach(() => {
  doc = new User({
    wallet_address: WALLET,
    profileVersion: 2,
    payout_profile: {
      rail: "TR_IBAN", country: "TR",
      contact: { channel: "telegram", value_enc: "contact-enc" },
      payout_details_enc: "details-enc",
      fingerprint: { hash: "h", hash_scheme: "hmac-v1", version: 3, last_changed_at: new Date() },
      updated_at: new Date(),
    },
  });
  jest.spyOn(User, "findOne").mockReturnValue({ select: async () => doc });
  jest.spyOn(User, "updateOne").mockResolvedValue({ matchedCount: 1 });
  seed();
});
afterEach(() => jest.restoreAllMocks());

const del = () => request(app).delete("/api/auth/profile").set("Cookie", "araf_jwt=good").set("x-wallet-address", WALLET);

describe("DELETE /profile", () => {
  test("başarılı silme: tüm profil alanları boşaltılır, yazım okunan duruma koşulludur", async () => {
    const res = await del();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true });
    const [filter, update, options] = User.updateOne.mock.calls[0];
    expect(filter).toEqual({ wallet_address: WALLET, profileVersion: 2, "payout_profile.payout_details_enc": "details-enc" });
    expect(update.$set.payout_profile).toMatchObject({
      rail: null, country: null,
      contact: { channel: null, value_enc: null },
      payout_details_enc: null,
      fingerprint: { hash: null, hash_scheme: null, version: 4 },
    });
    expect(update.$set.profileVersion).toBe(3);
    expect(options).toEqual({ runValidators: true });
  });

  test("terminal trade ve kapalı emir engellemez", async () => {
    seed({
      trades: ["RESOLVED", "CANCELED", "BURNED"].map((status) => ({ status, maker_address: WALLET })),
      orders: [
        { owner_address: WALLET, side: "SELL_CRYPTO", status: "FILLED" },
        { owner_address: WALLET, side: "SELL_CRYPTO", status: "CANCELED" },
        { owner_address: WALLET, side: "BUY_CRYPTO", status: "CANCELED" },
      ],
    });
    expect((await del()).status).toBe(200);
  });

  test.each(["OPEN", "LOCKED", "PAID", "CHALLENGED"].flatMap((s) => [[s, "maker_address"], [s, "taker_address"]]))(
    "%s trade (%s) -> 409, hiçbir şey silinmez",
    async (status, role) => {
      seed({ trades: [{ status, [role]: WALLET }] });
      const res = await del();
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("PROFILE_LOCKED_OPEN_ACTIVITY");
      expect(User.updateOne).not.toHaveBeenCalled();
    }
  );

  test.each(["SELL_CRYPTO", "BUY_CRYPTO"].flatMap((side) => [[side, "OPEN"], [side, "PARTIALLY_FILLED"]]))(
    "açık %s emri (%s) -> 409", async (side, status) => {
    seed({ orders: [{ owner_address: WALLET, side, status }] });
    const res = await del();
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("PROFILE_LOCKED_OPEN_ACTIVITY");
    expect(User.updateOne).not.toHaveBeenCalled();
  });

  test("eşzamanlı yazım -> 409 PROFILE_UPDATE_CONFLICT", async () => {
    User.updateOne.mockResolvedValue({ matchedCount: 0 });
    const res = await del();
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("PROFILE_UPDATE_CONFLICT");
  });

  test("profil yoksa 200, yazım yok", async () => {
    doc = null;
    const res = await del();
    expect(res.status).toBe(200);
    expect(User.updateOne).not.toHaveBeenCalled();
  });

  test("kimliksiz -> 401", async () => {
    const res = await request(app).delete("/api/auth/profile").set("x-wallet-address", WALLET);
    expect(res.status).toBe(401);
    expect(User.updateOne).not.toHaveBeenCalled();
  });

  test("oturum-cüzdan uyuşmazlığı -> 409 SESSION_WALLET_MISMATCH, silme yok", async () => {
    const res = await request(app).delete("/api/auth/profile")
      .set("Cookie", "araf_jwt=good").set("x-wallet-address", "0x" + "2".repeat(40));
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("SESSION_WALLET_MISMATCH");
    expect(User.updateOne).not.toHaveBeenCalled();
  });
});
