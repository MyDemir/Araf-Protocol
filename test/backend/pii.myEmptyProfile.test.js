"use strict";

// GET /api/pii/my: kayıtlı profil ölçütü /auth/me ile aynıdır (payout_details_enc dolu).
// Silinmiş ya da hiç kaydedilmemiş profil pii:null döner ve şifre çözülmez.

const express = require("express");
const request = require("supertest");

const WALLET = "0x1111111111111111111111111111111111111111";

describe("GET /api/pii/my: boş payout profili", () => {
  afterEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
  });

  function buildApp(user) {
    const decryptPayoutProfile = jest.fn().mockResolvedValue({ rail: "TR_IBAN" });
    let router;
    jest.isolateModules(() => {
      jest.doMock("../../backend/scripts/middleware/auth", () => ({
        requireAuth: (req, _res, next) => { req.wallet = WALLET; next(); },
        requireSessionWalletMatch: (_req, _res, next) => next(),
        requirePIIToken: (_req, _res, next) => next(),
      }));
      jest.doMock("../../backend/scripts/middleware/rateLimiter", () => ({ piiProfileLimiter: (_req, _res, next) => next(), piiTakerNameLimiter: (_req, _res, next) => next(), piiTokenRequestLimiter: (_req, _res, next) => next(), piiFetchLimiter: (_req, _res, next) => next() }));
      jest.doMock("../../backend/scripts/services/identityNormalizationGuard", () => ({ verifyIdentityNormalization: jest.fn() }));
      jest.doMock("../../backend/scripts/models/Trade", () => ({}));
      jest.doMock("../../backend/scripts/models/User", () => ({
        findOne: jest.fn(() => ({ select: jest.fn(() => ({ lean: jest.fn().mockResolvedValue(user) })) })),
      }));
      jest.doMock("../../backend/scripts/services/encryption", () => ({ decryptField: jest.fn(), decryptPayoutProfile }));
      jest.doMock("../../backend/scripts/services/siwe", () => ({ issuePIIToken: jest.fn() }));
      jest.doMock("../../backend/scripts/services/onchainTradeState", () => ({ isTradeActiveOnChain: jest.fn() }));
      jest.doMock("../../backend/scripts/utils/logger", () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
      router = require("../../backend/scripts/routes/pii");
    });
    const app = express();
    app.use("/api/pii", router);
    return { app, decryptPayoutProfile };
  }

  it("payout_profile yok: pii null", async () => {
    const { app, decryptPayoutProfile } = buildApp({});
    const res = await request(app).get("/api/pii/my");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ pii: null });
    expect(decryptPayoutProfile).not.toHaveBeenCalled();
  });

  it("silinmiş şekil (null alanlı profil): pii null, şifre çözülmez", async () => {
    const { app, decryptPayoutProfile } = buildApp({
      payout_profile: {
        rail: null,
        country: null,
        contact: { channel: null, value_enc: null },
        payout_details_enc: null,
        fingerprint: { hash: null, hash_scheme: null, version: 2, last_changed_at: new Date() },
        updated_at: new Date(),
      },
    });
    const res = await request(app).get("/api/pii/my");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ pii: null });
    expect(decryptPayoutProfile).not.toHaveBeenCalled();
  });

  it("payout_details_enc dolu: şifre çözülür, pii döner", async () => {
    const profile = { rail: "TR_IBAN", payout_details_enc: "enc" };
    const { app, decryptPayoutProfile } = buildApp({ payout_profile: profile });
    const res = await request(app).get("/api/pii/my");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ pii: { rail: "TR_IBAN" } });
    expect(decryptPayoutProfile).toHaveBeenCalledWith(profile, WALLET);
  });
});
