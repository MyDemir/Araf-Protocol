"use strict";
/**
 * Auth Route — SIWE + JWT
 *
 * V3 notu:
 *   - Order/child-trade mimarisi auth authority sınırını değiştirmez.
 *   - Cookie wallet authoritative olmaya devam eder.
 *
 * Bu sürümde:
 *   - V3 nested payout profile validation / normalization katmanı eklendi
 *   - payout profile değişimi tespiti eklendi
 *   - aktif child trade varken payout profile değişimi engellendi
 *   - User.js içindeki profileVersion / bankChangeCount sayaçları entegre edildi
 *
 * Önemli ayrım:
 *   - Contact değişimi risk sayaçlarını tetiklemez
 *   - Payout details / rail / country değişimi banka profili değişimi sayılır
 */

const express = require("express");
const Joi = require("joi");
const { asyncHandler } = require("../utils/asyncHandler");
const router = express.Router();
const crypto = require("crypto");
const { SiweMessage } = require("siwe");
const { authLimiter, nonceLimiter } = require("../middleware/rateLimiter");
const { ACCEPTED_TERMS_VERSIONS, CURRENT_TERMS_VERSION, parseTermsAcceptance } = require("../config/terms");
const TermsAcceptance = require("../models/TermsAcceptance");
const { requireAuth: _requireAuth, requireSessionWalletMatch: _requireSessionWalletMatch } = require("../middleware/auth");
// [TR] B2-17: async auth middleware'leri de reddi next(err)'e iletecek şekilde sarılır.
const requireAuth = asyncHandler(_requireAuth);
const requireSessionWalletMatch = asyncHandler(_requireSessionWalletMatch);
const { isAdminWallet } = require("../utils/adminWallets");
const { isRailEnabled, isRailEnabledStrict } = require("../services/paymentRails");
const {
  generateNonce,
  verifySiweSignature,
  getSiweConfig,
  issueJWT,
  issueRefreshToken,
  rotateRefreshToken,
  revokeRefreshToken,
  peekRefreshTokenOwner,
  blacklistJWT,
  verifyJWT,
} = require("../services/siwe");
const {
  encryptPayoutProfile,
  decryptPayoutProfile,
  buildPayoutFingerprintHmac,
  encryptField,
} = require("../services/encryption");
const { buildPayoutPayload, buildPayoutAttestationMessage, verifyPayoutAttestation } = require("../services/payoutAttestation");
const { getSignatureProvider } = require("../services/signatureVerifier");
const { resolveExpectedChainIdOrThrow } = require("../services/expectedChain");
const User = require("../models/User");
const Trade = require("../models/Trade");
const Order = require("../models/Order");
const { escrowScopeFilter } = require("../services/escrowScope");
const logger = require("../utils/logger");
const { getRailCodes, getRailCatalog } = require("../config/paymentRailCatalog");
const {
  getExtraFieldKeys,
  normalizeCatalogFields,
  validateRailCountry,
  validatePayoutFields,
  buildCanonicalDetails,
} = require("../services/payoutFieldValidators");

const COOKIE_OPTIONS_BASE = {
  httpOnly: true,
  // [TR] Repo deploy modeli same-origin /api üzerine kurulu.
  //      Cross-origin cookie modu bilinçli olarak açılmadıkça SameSite=Lax kalır.
  // [EN] Same-origin /api is the default deployment model; keep SameSite=Lax.
  sameSite: "lax",
  path: "/",
};

const ACTIVE_TRADE_STATUSES_FOR_BANK_PROFILE_LOCK = ["LOCKED", "PAID", "CHALLENGED"];
// [TR] Profil silme daha sıkıdır: terminal (RESOLVED/CANCELED/BURNED) olmayan her trade ve açık satış emri kilitler.
const NON_TERMINAL_TRADE_STATUSES = ["OPEN", ...ACTIVE_TRADE_STATUSES_FOR_BANK_PROFILE_LOCK];
const OPEN_ORDER_STATUSES = ["OPEN", "PARTIALLY_FILLED"];
// [TR] B2-23: set ve clearCookie aynı secure niteliğini kullanır.
function _cookieSecure() {
  return process.env.NODE_ENV === "production";
}

function _getJwtCookieOptions() {
  return {
    ...COOKIE_OPTIONS_BASE,
    secure: process.env.NODE_ENV === "production",
    maxAge: 15 * 60 * 1000,
  };
}

function _getRefreshCookieOptions() {
  return {
    ...COOKIE_OPTIONS_BASE,
    secure: process.env.NODE_ENV === "production",
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: "/api/auth",
  };
}

function _normalizePayoutProfileBody(rawBody = {}) {
  const profile = rawBody?.payoutProfile || {};
  const fields = profile?.fields || {};
  const contact = profile?.contact || {};
  const rawChannel =
    contact.channel == null
      ? null
      : typeof contact.channel === "string"
        ? contact.channel.trim().toLowerCase()
        : "";
  const rawContactValue =
    contact.value == null
      ? null
      : typeof contact.value === "string"
        ? contact.value.trim()
        : "";
  const normalizedContactValue =
    rawChannel === "telegram" && typeof rawContactValue === "string"
      ? rawContactValue.replace(/^@+/, "")
      : rawChannel === "phone" && typeof rawContactValue === "string"
        ? rawContactValue.replace(/\s+/g, "")
        : rawContactValue;
  const railCode = typeof profile.rail === "string" ? profile.rail.trim().toUpperCase() : "";
  return {
    payoutProfile: {
      rail: railCode,
      country: typeof profile.country === "string" ? profile.country.trim().toUpperCase() : "",
      contact: {
        channel: rawChannel,
        value: normalizedContactValue,
      },
      fields: normalizeCatalogFields(railCode, fields, {
        account_holder_name:
          typeof fields.account_holder_name === "string"
            ? fields.account_holder_name.trim().replace(/\s+/g, " ")
            : "",
        iban:
          fields.iban == null
            ? null
            : typeof fields.iban === "string"
              ? fields.iban.replace(/\s+/g, "").toUpperCase()
              : "",
        routing_number:
          fields.routing_number == null
            ? null
            : typeof fields.routing_number === "string"
              ? fields.routing_number.replace(/\s+/g, "")
              : "",
        account_number:
          fields.account_number == null
            ? null
            : typeof fields.account_number === "string"
              ? fields.account_number.replace(/\s+/g, "")
              : "",
        account_type:
          fields.account_type == null
            ? null
            : typeof fields.account_type === "string"
              ? fields.account_type.trim().toLowerCase()
              : "",
        bic:
          fields.bic == null
            ? null
            : typeof fields.bic === "string"
              ? fields.bic.trim().toUpperCase()
              : "",
        bank_name:
          fields.bank_name == null
            ? null
            : typeof fields.bank_name === "string"
              ? fields.bank_name.trim()
              : "",
      }),
    },
  };
}

// [TR] Kanonik nesne ve alan doğrulaması services/payoutFieldValidators.js'tedir; eski 3 rail için çıktı
//      bayt bayt aynıdır (fingerprint sürekliliği).
const _buildCanonicalDetailsByRail = buildCanonicalDetails;

// [TR] Katalogdaki 7 eski anahtar dışındaki alan anahtarları (ör. sort_code, pix_key): opsiyonel string.
const _EXTRA_FIELD_SCHEMA = Object.fromEntries(
  getExtraFieldKeys(getRailCatalog()).map((k) => [k, Joi.string().max(200).allow("", null)])
);

const PROFILE_SCHEMA = Joi.object({
  payoutProfile: Joi.object({
    rail: Joi.string().valid(...getRailCodes()).required(),
    country: Joi.string().min(2).max(3).required(),
    contact: Joi.object({
      channel: Joi.string().valid("telegram", "email", "phone").allow(null).required(),
      value: Joi.string().max(120).allow(null).required(),
    }).required(),
    fields: Joi.object({
      account_holder_name: Joi.string()
        .min(2)
        .max(100)
        .pattern(/^[A-Za-zÀ-ÖØ-öø-ÿĀ-žĞğİıŞşÇçÑñŒœȘșȚțŽž\s.'’-]+$/, "geçerli isim karakterleri")
        .required()
        .messages({
          "string.pattern.name": "Hesap sahibi adı harf, boşluk, apostrof, nokta ve tire içerebilir.",
        }),
      iban: Joi.string().allow(null).required(),
      routing_number: Joi.string().allow(null).required(),
      account_number: Joi.string().allow(null).required(),
      account_type: Joi.string().valid("checking", "savings").allow(null).required(),
      bic: Joi.string().allow(null).required(),
      bank_name: Joi.string().max(120).allow(null).required(),
      ..._EXTRA_FIELD_SCHEMA,
    }).required(),
  }).required(),
}).custom((value, helpers) => {
  const { payoutProfile } = value;
  const { rail, contact, fields } = payoutProfile;
  const channel = contact?.channel || null;
  const cValue = contact?.value || null;

  if ((channel && !cValue) || (!channel && cValue)) {
    return helpers.error("any.invalid", { message: "Contact channel/value birlikte verilmelidir." });
  }

  const countryError = validateRailCountry(rail, payoutProfile.country);
  if (countryError) {
    return helpers.error("any.invalid", { message: countryError });
  }

  if (channel === "telegram" && !/^[a-zA-Z0-9_]{5,32}$/.test(cValue || "")) {
    return helpers.error("any.invalid", { message: "Telegram kullanıcı adı geçersiz." });
  }
  if (channel === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cValue || "")) {
    return helpers.error("any.invalid", { message: "Email formatı geçersiz." });
  }
  if (channel === "phone" && !/^\+?[0-9]{7,15}$/.test(cValue || "")) {
    return helpers.error("any.invalid", { message: "Telefon formatı geçersiz." });
  }

  const fieldsError = validatePayoutFields(rail, payoutProfile.country, fields);
  if (fieldsError) {
    return helpers.error("any.invalid", { message: fieldsError });
  }
  return value;
});

// [TR] SIWE ile aynı beklenen zincir; tanımsızsa (yalnız geliştirme) beyan doğrulanamaz.
function _expectedChainId() {
  return resolveExpectedChainIdOrThrow({
    isProduction: process.env.NODE_ENV === "production",
    rpcUrl: process.env.BASE_RPC_URL,
    surface: "payout-attestation",
  });
}

/** [TR] Doğrulanmış gövdeden imzalanacak yük; /profile/attestation-message ve PUT /profile ortak kullanır. */
function _attestationPayload({ rail, country, contact, fields }) {
  return buildPayoutPayload({
    rail,
    country,
    details: _buildCanonicalDetailsByRail(rail, fields),
    contactChannel: contact.channel,
    contactValue: contact.value,
  });
}

function _isExpectedAuthError(err) {
  return Boolean(err) && err.isAuthError === true;
}

/**
 * GET /api/auth/nonce?wallet=0x...
 * Nonce üretir ve SIWE config bilgisini döndürür.
 */
router.get("/nonce", authLimiter, nonceLimiter, asyncHandler(async (req, res, next) => {
  try {
    const { wallet } = req.query;

    // B2-08: qs ile wallet[]=... dizi/nesne olabilir; yalnız string kabul edilir.
    if (typeof wallet !== "string" || !/^0x[a-fA-F0-9]{40}$/.test(wallet)) {
      return res.status(400).json({ error: "Geçerli bir Ethereum adresi gir." });
    }

    const nonce = await generateNonce(wallet.toLowerCase());
    const { domain: siweDomain, uri: siweUri } = getSiweConfig();

    return res.json({ nonce, siweDomain, siweUri, termsVersion: CURRENT_TERMS_VERSION });
  } catch (err) {
    if (/SIWE_/.test(err.message)) {
      // B2-12: yapılandırma ayrıntısı anonim istemciye dönmez; ayrıntı yalnız log'da.
      logger.error(`[Auth] SIWE yapılandırma hatası: ${err.message}`);
      return res.status(503).json({ error: "Kimlik doğrulama servisi geçici olarak kullanılamıyor." });
    }
    next(err);
  }
}));

/**
 * POST /api/auth/verify
 * SIWE imzasını doğrular, JWT ve refresh token'ı httpOnly cookie olarak set eder.
 */
router.post("/verify", authLimiter, asyncHandler(async (req, res) => {
  try {
    const schema = Joi.object({
      message: Joi.string().max(2000).required(),
      // [TR] 65 bayt (EOA) ile ERC-6492/EIP-1271 akıllı cüzdan imzaları: en az 130, en fazla 20000 hex.
      signature: Joi.string().min(132).max(20002).pattern(/^0x[a-fA-F0-9]+$/).required(),
    });

    const { error, value } = schema.validate(req.body);
    if (error) {
      return res.status(400).json({ error: error.message });
    }

    // [TR] Koşul kabulü: (a) imzalanan metin güncel sürümün kabul beyanını içerir → kanıt saklanır, ya da
    //      (b) beyan yoktur ama bu cüzdanın güncel sürüm için daha önce saklanmış imzalı kabulü vardır
    //      (yeni cihaz; modal tekrar gösterilmez). Kabul durumu yalnız imza doğrulandıktan sonra, yani cüzdan
    //      sahibine söylenir; herkese açık bir sorgu yoktur (cüzdan numaralandırma yok).
    // [EN] Terms: either the signed statement accepts the current version (evidence stored), or the wallet
    //      already has stored signed acceptance. Status is revealed only after the signature is verified.
    let clauseVersion = null;
    let siweChainId = null;
    try {
      const parsedSiwe = new SiweMessage(value.message);
      clauseVersion = parseTermsAcceptance(parsedSiwe.statement);
      siweChainId = Number(parsedSiwe.chainId) || null;
    } catch {
      clauseVersion = null;
    }
    if (clauseVersion && !ACCEPTED_TERMS_VERSIONS.has(clauseVersion)) {
      return res.status(401).json({
        error: "Bu koşul sürümü artık geçerli değil. Sayfayı yenileyip güncel koşulları kabul edin.",
        code: "TERMS_NOT_ACCEPTED",
        reason: "UNSUPPORTED_VERSION",
        termsVersion: CURRENT_TERMS_VERSION,
      });
    }

    const wallet = await verifySiweSignature(value.message, value.signature);
    const acceptedAt = new Date();
    const messageSha256 = crypto.createHash("sha256").update(value.message).digest("hex");
    let termsVersion = clauseVersion;

    if (clauseVersion) {
      // [TR] Bu cüzdanın bu sürümdeki İLK imzalı kabulü kalıcı kanıt olarak saklanır; sonraki girişler
      //      kaydı değiştirmez. Kayıt başarısız olursa oturum açılmaz: kanıtsız kabul olmaz.
      try {
        await TermsAcceptance.updateOne(
          { wallet_address: wallet, terms_version: clauseVersion },
          {
            $setOnInsert: {
              wallet_address: wallet,
              terms_version: clauseVersion,
              accepted_at: acceptedAt,
              signed_message: value.message,
              signature: value.signature,
              message_sha256: messageSha256,
              chain_id: siweChainId,
            },
          },
          { upsert: true }
        );
      } catch (err) {
        // Concurrent first logins: the unique index already holds the first acceptance.
        if (err?.code !== 11000) throw err;
      }
    } else {
      const prior = await TermsAcceptance.findOne(
        { wallet_address: wallet, terms_version: CURRENT_TERMS_VERSION },
        { _id: 1 }
      ).lean();
      if (!prior) {
        return res.status(401).json({
          error: "Devam etmek için kullanım koşullarını kabul edin.",
          code: "TERMS_NOT_ACCEPTED",
          reason: "ACCEPTANCE_REQUIRED",
          termsVersion: CURRENT_TERMS_VERSION,
        });
      }
      termsVersion = CURRENT_TERMS_VERSION;
    }

    const user = await User.findOneAndUpdate(
      { wallet_address: wallet },
      {
        $set: clauseVersion
          ? {
            last_login: acceptedAt,
            terms_accepted_version: clauseVersion,
            terms_accepted_at: acceptedAt,
            terms_acceptance_message_sha256: messageSha256,
          }
          : { last_login: acceptedAt },
        $setOnInsert: { wallet_address: wallet },
      },
      { upsert: true, returnDocument: 'after' }
    );

    await user.checkBanExpiry();

    const token = issueJWT(wallet);
    const refreshToken = await issueRefreshToken(wallet, null, termsVersion);

    res.cookie("araf_jwt", token, _getJwtCookieOptions());
    res.cookie("araf_refresh", refreshToken, _getRefreshCookieOptions());

    logger.info(`[Auth] Giriş başarılı: ${wallet} (koşullar v${termsVersion})`);
    return res.json({ wallet, profile: user.toPublicProfile(), terms: { version: termsVersion } });
  } catch (err) {
    // [TR] Yalnız beklenen (kullanıcı kaynaklı) doğrulama hataları 401 + mesaj olarak döner.
    //      DB/Redis/config gibi beklenmeyen hatalar 500 + genel mesajdır; ham hata mesajı sızmaz.
    // [EN] Expected auth failures → 401 with message; unexpected errors → 500 generic.
    if (_isExpectedAuthError(err)) {
      logger.warn(`[Auth] SIWE başarısız: ${err.message}`);
      return res.status(401).json({ error: `Kimlik doğrulama başarısız: ${err.message}` });
    }
    if (err?.isVerifierUnavailable) {
      logger.error(`[Auth] /verify imza doğrulama RPC hatası: ${err.rpcCode || "?"} ${err.rpcMessage || ""}`);
      return res.status(503).json({ error: "Kimlik doğrulama servisi geçici olarak kullanılamıyor." });
    }
    logger.error(`[Auth] /verify beklenmeyen hata: ${err?.stack || err?.message || err}`);
    return res.status(500).json({ error: "Kimlik doğrulama sırasında sunucu hatası oluştu. Lütfen tekrar deneyin." });
  }
}));

/**
 * POST /api/auth/refresh
 * Refresh token ile yeni JWT ve yeni refresh token üretir.
 */
router.post("/refresh", authLimiter, asyncHandler(async (req, res) => {
  try {
    const refreshToken = req.cookies?.araf_refresh;
    if (!refreshToken) {
      return res.status(401).json({ error: "Refresh token bulunamadı." });
    }

    let expectedWallet = req.body?.wallet;

    // [TR] Body wallet authority kaynağı değildir.
    //      Sadece backward-compat amaçlı "expected wallet" olarak doğrulama girdiği olur.
    // [EN] Body wallet is compatibility-only; authority comes from verified refresh token.
    if (expectedWallet == null || expectedWallet === "") expectedWallet = null;

    // B2-08: dizi/nesne wallet 500'e düşmesin.
    if (expectedWallet !== null && typeof expectedWallet !== "string") {
      return res.status(400).json({ error: "Wallet formatı geçersiz." });
    }

    if (expectedWallet && !/^0x[a-fA-F0-9]{40}$/.test(expectedWallet)) {
      return res.status(400).json({ error: "Wallet formatı geçersiz." });
    }

    const result = await rotateRefreshToken(
      refreshToken,
      expectedWallet ? expectedWallet.toLowerCase() : null
    );

    res.cookie("araf_jwt", result.token, _getJwtCookieOptions());
    // [TR] İki sekme yarışında (tolerans penceresi) refresh token döndürülmez; tarayıcıda zaten
    //      yarışı kazanan isteğin yeni refresh çerezi durur, üzerine yazılmaz.
    if (result.refreshToken) {
      res.cookie("araf_refresh", result.refreshToken, _getRefreshCookieOptions());
    }

    logger.info(`[Auth] Token yenilendi: ${result.wallet}`);
    return res.json({ wallet: result.wallet });
  } catch (err) {
    // [TR] Yalnız AuthError (geçersiz/iptal/süresi dolmuş token) oturumu sonlandırır: 401 + çerez silme.
    //      Altyapı hatası (Redis/DB kesintisi) 503 + sabit kod döner, çerezler SİLİNMEZ; böylece geçici
    //      kesinti toplu logout yaratmaz ve ham hata mesajı istemciye sızmaz.
    // [EN] Only AuthError ends the session (401 + clear cookies). Infra errors → 503, cookies kept.
    if (_isExpectedAuthError(err)) {
      logger.warn(`[Auth] Refresh reddedildi: ${err.code || "AUTH_FAILED"}`);
      res.clearCookie("araf_jwt", { ...COOKIE_OPTIONS_BASE, secure: _cookieSecure(), path: "/" });
      res.clearCookie("araf_refresh", { ...COOKIE_OPTIONS_BASE, secure: _cookieSecure(), path: "/api/auth" });
      return res.status(401).json({ error: err.message, ...(err.code === "TERMS_NOT_ACCEPTED" ? { code: err.code } : {}) });
    }
    // [TR] Ham err.message loglanmaz (bağlantı dizesi/kimlik bilgisi içerebilir); yalnız ad ve kod.
    logger.error(`[Auth] /refresh altyapı hatası: ${err?.name || "Error"} ${err?.code || ""}`.trim());
    return res.status(503).json({ error: "AUTH_REFRESH_UNAVAILABLE" });
  }
}));

/**
 * POST /api/auth/logout
 * Aktif JWT'yi blacklist'e alır, refresh token ailesini iptal eder ve cookie'leri temizler.
 *
 * [TR] requireAuth KULLANILMAZ: süresi dolmuş JWT ile de (imzası geçerliyse) ya da yalnız refresh
 *      çerezi ile çıkış yapılabilir; aksi halde kullanıcı 15 dakika sonra oturumunu kapatamazdı ve
 *      refresh ailesi canlı kalırdı. Kimlik yine kriptografik olarak doğrulanır (JWT imzası ya da
 *      sunucuda kayıtlı refresh token). Kimlik çözülemezse çerezler temizlenir, işlem başarılı döner.
 * [EN] Logout works with an expired-but-validly-signed JWT or with the refresh cookie alone.
 */
router.post("/logout", authLimiter, asyncHandler(async (req, res, next) => {
  try {
    const currentJWT = req.cookies?.araf_jwt;
    const refreshCookie = req.cookies?.araf_refresh;

    let wallet = null;
    let jwtIsAuthoritative = false;

    if (currentJWT) {
      try {
        const payload = verifyJWT(currentJWT, { ignoreExpiration: true });
        if (payload?.type === "auth" && /^0x[a-fA-F0-9]{40}$/.test(payload.sub || "")) {
          wallet = payload.sub.toLowerCase();
          jwtIsAuthoritative = true;
        }
      } catch {
        // imza geçersiz → JWT'den kimlik türetilmez; refresh çerezine bakılır.
      }
    }

    if (!wallet && refreshCookie) {
      const owner = await peekRefreshTokenOwner(refreshCookie);
      if (owner) wallet = owner.wallet;
    }

    // B2-11: blacklist yazımı başarısızsa (false) çalıntı JWT TTL sonuna dek geçerli kalabilir;
    //        çerezler yine silinir, istemciye 503 ile "tamamlanmadı" bildirilir.
    let blacklistOk = true;
    if (jwtIsAuthoritative) {
      blacklistOk = (await blacklistJWT(currentJWT)) !== false;
    }
    if (wallet) {
      await revokeRefreshToken(wallet);
    }

    res.clearCookie("araf_jwt", { ...COOKIE_OPTIONS_BASE, secure: _cookieSecure(), path: "/" });
    res.clearCookie("araf_refresh", { ...COOKIE_OPTIONS_BASE, secure: _cookieSecure(), path: "/api/auth" });

    if (!blacklistOk) {
      logger.warn(`[Auth] Çıkış tamamlanamadı (JWT blacklist yazılamadı): ${wallet}`);
      return res.status(503).json({
        error: "Çıkış tamamen tamamlanamadı. Lütfen tekrar deneyin.",
        code: "LOGOUT_REVOKE_INCOMPLETE",
      });
    }

    logger.info(`[Auth] Çıkış yapıldı: ${wallet || "kimlik çözülemedi (yalnız çerezler temizlendi)"}`);
    return res.json({ success: true, message: "Oturum kapatıldı." });
  } catch (err) {
    next(err);
  }
}));

/**
 * GET /api/auth/me
 * Cookie'deki JWT geçerliyse wallet adresini döndürür.
 * Bağlı cüzdan header ile gelmişse, cookie wallet ile birebir eşleşmesi gerekir.
 */
router.get("/me", requireAuth, asyncHandler(async (req, res) => {
  const headerWalletRaw = req.headers["x-wallet-address"];

  if (headerWalletRaw) {
    const headerWallet = headerWalletRaw.trim().toLowerCase();

    if (/^0x[a-f0-9]{40}$/.test(headerWallet) && headerWallet !== req.wallet) {
      logger.warn(
        `[Auth] /me wallet mismatch: cookie=${req.wallet} header=${headerWallet} — session geçersiz`
      );

      res.clearCookie("araf_jwt", { ...COOKIE_OPTIONS_BASE, secure: _cookieSecure(), path: "/" });
      res.clearCookie("araf_refresh", { ...COOKIE_OPTIONS_BASE, secure: _cookieSecure(), path: "/api/auth" });

      try {
        await revokeRefreshToken(req.wallet);
      } catch {
        // revoke hatası mismatch cevabını engellemez
      }

      return res.status(409).json({
        error: "Oturum cüzdanı aktif bağlı cüzdanla eşleşmiyor.",
        code: "SESSION_WALLET_MISMATCH",
      });
    }
  }

  // [TR] Kayıtlı ödeme profili var mı? Yalnız boolean (PII yok). Okuma hatasında alan eksik/null döner;
  //      istemci bilinmeyen durumda fail-closed davranır.
  // [EN] Boolean only, no PII. On lookup failure the field is null so clients fail closed.
  let hasPayoutProfile = null;
  try {
    const u = await User.exists({
      wallet_address: req.wallet,
      "payout_profile.payout_details_enc": { $exists: true, $nin: [null, ""] },
    });
    hasPayoutProfile = Boolean(u);
  } catch (err) {
    logger.warn(`[Auth] /me hasPayoutProfile lookup failed: ${err.message}`);
  }

  // [TR] Kayıtlı profilin rail'i admin tarafından kapatıldıysa payoutRailEnabled=false. hasPayoutProfile
  //      "veri var" anlamını korur (profil silinmez); yeni işlem kapısı istemcide ikisinin birleşimidir.
  //      Profil yoksa / okunamazsa null (bilinmiyor → istemci yalnız hasPayoutProfile'a bakar).
  // [EN] false when the saved profile's rail is disabled; null when no profile / unknown.
  let payoutRail = null;
  let payoutRailEnabled = null;
  if (hasPayoutProfile) {
    try {
      const row = await User.findOne({ wallet_address: req.wallet }).select("payout_profile.rail").lean();
      payoutRail = row?.payout_profile?.rail || null;
      if (payoutRail) payoutRailEnabled = await isRailEnabled(payoutRail);
    } catch (err) {
      logger.warn(`[Auth] /me payoutRailEnabled lookup failed: ${err.message}`);
    }
  }

  // [TR] Ödeme profilinde satıcı beyanı var mı? Arayüz yoksa yeniden imza ister.
  let payoutAttested = false;
  if (hasPayoutProfile) {
    try {
      payoutAttested = Boolean(await User.exists({
        wallet_address: req.wallet,
        "payout_profile.attestation.signature_enc": { $exists: true, $nin: [null, ""] },
      }));
    } catch (err) {
      logger.warn(`[Auth] /me payoutAttested lookup failed: ${err.message}`);
    }
  }

  return res.json({
    wallet: req.wallet,
    authenticated: true,
    isAdmin: isAdminWallet(req.wallet),
    hasPayoutProfile,
    payoutRail,
    payoutRailEnabled,
    payoutAttested,
  });
}));

/**
 * POST /api/auth/profile/attestation-message
 * [TR] Satıcının imzalayacağı beyan metni: PUT /profile ile aynı normalizasyon ve doğrulama; hiçbir şey yazmaz.
 * [EN] The statement the seller signs, built exactly as PUT /profile will verify it; writes nothing.
 */
router.post("/profile/attestation-message", requireAuth, requireSessionWalletMatch, authLimiter, asyncHandler(async (req, res) => {
  const { error, value } = PROFILE_SCHEMA.validate(_normalizePayoutProfileBody(req.body));
  // [TR] Gövde düz PII taşır: hata loglarına girmesin.
  req.body = {};
  if (error) {
    return res.status(400).json({ error: error.message });
  }
  const chainId = _expectedChainId();
  if (!chainId) {
    return res.status(400).json({ error: "Ödeme bilgisi beyanı doğrulanamadı." });
  }
  res.set("Cache-Control", "no-store, max-age=0");
  return res.json({
    message: buildPayoutAttestationMessage({
      wallet: req.wallet,
      chainId,
      payload: _attestationPayload(value.payoutProfile),
    }),
  });
}));

/**
 * PUT /api/auth/profile
 * PII alanlarını şifreleyerek kullanıcının profilini günceller.
 *
 * Bu sürümde:
 *   - yalnız V3 nested payoutProfile contract kabul edilir
 *   - payout profile gerçekten değiştiyse User.js risk sayaçları güncellenir
 *   - aktif LOCKED / PAID / CHALLENGED trade varken payout profile değişimi engellenir
 */
router.put("/profile", requireAuth, requireSessionWalletMatch, authLimiter, asyncHandler(async (req, res, next) => {
  try {
    const normalizedBody = _normalizePayoutProfileBody(req.body);
    const { error, value } = PROFILE_SCHEMA.validate(normalizedBody);

    if (error) {
      return res.status(400).json({ error: error.message });
    }

    // [TR] Beyan düz PII içerir: gövdeden çıkarılır ki hata loglarına girmesin.
    const attestation = req.body?.payout_attestation;
    if (req.body) delete req.body.payout_attestation;

    // [TR] Gövde her zaman tam ödeme profilini taşır, bu yüzden beyan her yazımda zorunludur. İmzalanan yük,
    //      normalize edilip şifrelenecek değerlerin kendisidir.
    const chainId = _expectedChainId();
    let attested;
    try {
      attested = await verifyPayoutAttestation({
        wallet: req.wallet,
        chainId,
        payload: _attestationPayload(value.payoutProfile),
        attestation,
        provider: getSignatureProvider(),
      });
    } catch (verifyErr) {
      if (!verifyErr?.isVerifierUnavailable) throw verifyErr;
      logger.error(`[Auth] /profile beyan doğrulama RPC hatası: ${verifyErr.rpcCode || "?"} ${verifyErr.rpcMessage || ""}`);
      return res.status(503).json({ error: "Kimlik doğrulama servisi geçici olarak kullanılamıyor." });
    }
    if (!attested) {
      return res.status(400).json({ error: "Ödeme bilgisi beyanı doğrulanamadı." });
    }

    let user = await User.findOne({ wallet_address: req.wallet })
      .select(
        "wallet_address profileVersion lastBankChangeAt " +
        "bankChangeCount7d bankChangeCount30d bank_change_history payout_profile"
      );

    const isNewUser = !user;
    if (!user) {
      user = new User({ wallet_address: req.wallet });
    }

    // [TR] Atomik yazım koşulu: okunan sürüm ve şifreli detay. Araya başka bir profil yazımı girerse
    //      koşul eşleşmez ve istek 409 ile reddedilir (kayıp güncelleme olmaz).
    const readProfileVersion = Number.isInteger(user.profileVersion) ? user.profileVersion : 0;
    const readDetailsEnc = user.payout_profile?.payout_details_enc ?? null;

    // [TR] Şifreli profil varsa çözüp gerçek değişim olup olmadığını kıyaslıyoruz.
    let existingProfile = { rail: "", country: "", contact: { channel: null, value: null }, details: {} };

    if (user.payout_profile?.payout_details_enc) {
      const dec = await decryptPayoutProfile(user.payout_profile, req.wallet);
      existingProfile = {
        rail: dec.rail || "",
        country: dec.country || "",
        contact: {
          channel: dec.contact?.channel || null,
          value: dec.contact?.value || null,
        },
        details: dec.fields || {},
      };
    }

    const incoming = value.payoutProfile;
    const railChanged = existingProfile.rail !== incoming.rail;
    const countryChanged = (existingProfile.country || "") !== (incoming.country || "");
    const existingGenericDetails = _buildCanonicalDetailsByRail(
      existingProfile.rail,
      existingProfile.details || {}
    );
    const nextGenericDetails = _buildCanonicalDetailsByRail(incoming.rail, incoming.fields);

    // [TR] Her iki taraf da aynı (HMAC) şemayla hesaplanır; saklı fingerprint.hash ile karşılaştırma
    //      gerekmez, dolayısıyla eski sha256 kayıtları ilk kaydetmede sorunsuz HMAC'e yükselir.
    const detailsChanged =
      (await buildPayoutFingerprintHmac(existingGenericDetails)) !==
      (await buildPayoutFingerprintHmac(nextGenericDetails));

    const bankProfileChanged = railChanged || countryChanged || detailsChanged;

    // [TR] Devre dışı rail ile yeni profil oluşturma / rail-ülke-detay değiştirme yasak. Zaten kayıtlı ve
    //      değişmeyen profil (yalnız contact güncellemesi) engellenmez; profil silinmez.
    //      Bu kapı yalnız UI/API düzeyindedir, kontrat rail bilmez.
    // [EN] Block creating/changing a profile on a disabled rail; unchanged saved profiles are untouched.
    const isNewProfile = !user.payout_profile?.payout_details_enc;
    if (isNewProfile || bankProfileChanged) {
      // [TR] Yazma kapısı fail-closed: durum hiç okunamadıysa (soğuk açılış + DB hatası) 503.
      let railOpen;
      try {
        railOpen = await isRailEnabledStrict(incoming.rail);
      } catch (railErr) {
        if (railErr.code === "RAIL_STATE_UNAVAILABLE") {
          return res.status(503).json({ error: railErr.message, code: "PAYMENT_RAIL_STATE_UNAVAILABLE" });
        }
        throw railErr;
      }
      if (!railOpen) {
        return res.status(409).json({
          error: "Bu ödeme yöntemi şu an kapalı.",
          code: "PAYMENT_RAIL_DISABLED",
          rail: incoming.rail,
        });
      }
    }

    // [TR] Ürün kararı: aktif trade varken (ilk oluşturma dahil) ödeme profili yazımı yapılamaz;
    //      snapshot kilit anında alınır ve işlem boyunca değişmemelidir (dolandırıcılık önleme).
    // [EN] No payout-profile write during an active trade, including first-ever creation.
    // [TR] Contact değişimi serbest; payout details değişimi aktif trade sırasında kilitli.
    if (bankProfileChanged) {
      const activeTradeExists = await Trade.exists({
        // [TR] Yalnız aktif escrow'daki trade'ler kilitler; eski kontratın açık trade'i profili kilitlemez.
        ...escrowScopeFilter(),
        status: { $in: ACTIVE_TRADE_STATUSES_FOR_BANK_PROFILE_LOCK },
        $or: [
          { maker_address: req.wallet },
          { taker_address: req.wallet },
        ],
      });

      if (activeTradeExists) {
        return res.status(409).json({
          error:
            "Aktif LOCKED / PAID / CHALLENGED trade varken payout profile değiştirilemez.",
          code: "BANK_PROFILE_LOCKED_DURING_ACTIVE_TRADE",
        });
      }
    }

    // [TR] Sayaçlar rolling pencereye göre taze tutulur.
    const now = new Date();
    if (bankProfileChanged) {
      user.markBankProfileChanged(now);
    } else {
      user.recomputeBankChangeCounters(now);
    }

    const nextFingerprintVersion = Number.isInteger(user?.payout_profile?.fingerprint?.version)
      ? user.payout_profile.fingerprint.version + (bankProfileChanged ? 1 : 0)
      : bankProfileChanged ? 1 : 0;
    const genericProfile = await encryptPayoutProfile(
      {
        rail: incoming.rail || null,
        country: incoming.country || null,
        contact: {
          channel: incoming.contact.channel || null,
          value: incoming.contact.value || null,
        },
        details: nextGenericDetails,
        fingerprintVersion: nextFingerprintVersion,
      },
      req.wallet
    );

    genericProfile.attestation = {
      signature_enc: await encryptField(attestation.signature, req.wallet),
      chain_id: chainId,
      signed_at: now,
    };

    user.payout_profile = genericProfile;

    // [TR] Oku-değiştir-kaydet yarışı: save() koşulsuz yazar ve eşzamanlı bir değişikliği ezerdi.
    //      Mevcut kullanıcıda okunan duruma koşullu tek updateOne (cleanupUserBankRiskMetadata deseni);
    //      yeni kullanıcıda insert, eşzamanlı oluşturma duplicate-key ile yakalanır.
    const conflictResponse = () => res.status(409).json({
      error: "Profil başka bir istekle eşzamanlı güncellendi. Lütfen tekrar deneyin.",
      code: "PROFILE_UPDATE_CONFLICT",
    });
    if (isNewUser) {
      try {
        await user.save();
      } catch (saveErr) {
        if (saveErr?.code === 11000) return conflictResponse();
        throw saveErr;
      }
    } else {
      const counterCond = (v) => (v === 0 ? { $in: [0, null] } : v);
      const writeResult = await User.updateOne(
        {
          wallet_address: req.wallet,
          profileVersion: counterCond(readProfileVersion),
          "payout_profile.payout_details_enc": readDetailsEnc === null ? { $in: [null] } : readDetailsEnc,
        },
        {
          $set: {
            payout_profile: genericProfile,
            profileVersion: user.profileVersion,
            bank_change_history: user.bank_change_history,
            bankChangeCount7d: user.bankChangeCount7d,
            bankChangeCount30d: user.bankChangeCount30d,
            lastBankChangeAt: user.lastBankChangeAt || null,
          },
        },
        // save() ile eşdeğerlik: şema enum/min doğrulamaları updateOne yolunda da çalışır.
        { runValidators: true }
      );
      if (!writeResult || writeResult.matchedCount === 0) return conflictResponse();
    }

    logger.info(
      `[Auth] Profil güncellendi: ${req.wallet} bank_profile_changed=${bankProfileChanged}`
    );

    return res.json({
      success: true,
      message: "Profil bilgilerin güncellendi.",
      bankProfileChanged,
      profileVersion: user.profileVersion,
      lastBankChangeAt: user.lastBankChangeAt,
      bankChangeCount7d: user.bankChangeCount7d,
      bankChangeCount30d: user.bankChangeCount30d,
      payoutProfile: {
        rail: user.payout_profile?.rail || null,
        country: user.payout_profile?.country || null,
        contact: {
          channel: user.payout_profile?.contact?.channel || null,
        },
        fingerprintVersion: user.payout_profile?.fingerprint?.version || 0,
      },
    });
  } catch (err) {
    next(err);
  }
}));

/**
 * DELETE /api/auth/profile
 * Kayıtlı ödeme profilini (PUT /profile'ın yazdığı PII ve contact) boşaltır.
 *
 * Terminal olmayan trade ya da açık emir (alış/satış) varken 409: emir dolunca oluşan trade'in
 * payout snapshot'ı iki tarafın da profilini ister.
 * Risk sayaçları PII değildir; silinmez, silme bir banka profili değişimi olarak sayılır.
 */
router.delete("/profile", requireAuth, requireSessionWalletMatch, authLimiter, asyncHandler(async (req, res, next) => {
  try {
    const user = await User.findOne({ wallet_address: req.wallet })
      .select(
        "wallet_address profileVersion lastBankChangeAt " +
        "bankChangeCount7d bankChangeCount30d bank_change_history payout_profile"
      );

    const readProfileVersion = Number.isInteger(user?.profileVersion) ? user.profileVersion : 0;
    const readDetailsEnc = user?.payout_profile?.payout_details_enc ?? null;

    const [activeTradeExists, openOrderExists] = await Promise.all([
      Trade.exists({
        ...escrowScopeFilter(),
        status: { $in: NON_TERMINAL_TRADE_STATUSES },
        $or: [
          { maker_address: req.wallet },
          { taker_address: req.wallet },
        ],
      }),
      Order.exists({
        ...escrowScopeFilter(),
        owner_address: req.wallet,
        status: { $in: OPEN_ORDER_STATUSES },
      }),
    ]);

    if (activeTradeExists || openOrderExists) {
      return res.status(409).json({
        error: "Açık işlem ya da emir varken ödeme profili silinemez.",
        code: "PROFILE_LOCKED_OPEN_ACTIVITY",
      });
    }

    const profile = user?.payout_profile;
    const hasProfile = Boolean(profile?.payout_details_enc || profile?.rail || profile?.contact?.value_enc);
    if (!hasProfile) {
      return res.json({ success: true });
    }

    const now = new Date();
    const fingerprintVersion = Number.isInteger(profile.fingerprint?.version) ? profile.fingerprint.version + 1 : 1;
    user.markBankProfileChanged(now);

    // [TR] PUT /profile ile aynı koşullu yazım: araya giren profil yazımı 409 alır.
    const writeResult = await User.updateOne(
      {
        wallet_address: req.wallet,
        profileVersion: readProfileVersion === 0 ? { $in: [0, null] } : readProfileVersion,
        "payout_profile.payout_details_enc": readDetailsEnc === null ? { $in: [null] } : readDetailsEnc,
      },
      {
        $set: {
          payout_profile: {
            rail: null,
            country: null,
            contact: { channel: null, value_enc: null },
            payout_details_enc: null,
            attestation: { signature_enc: null, chain_id: null, signed_at: null },
            fingerprint: { hash: null, hash_scheme: null, version: fingerprintVersion, last_changed_at: now },
            updated_at: now,
          },
          profileVersion: user.profileVersion,
          bank_change_history: user.bank_change_history,
          bankChangeCount7d: user.bankChangeCount7d,
          bankChangeCount30d: user.bankChangeCount30d,
          lastBankChangeAt: user.lastBankChangeAt || null,
        },
      },
      { runValidators: true }
    );
    if (!writeResult || writeResult.matchedCount === 0) {
      return res.status(409).json({
        error: "Profil başka bir istekle eşzamanlı güncellendi. Lütfen tekrar deneyin.",
        code: "PROFILE_UPDATE_CONFLICT",
      });
    }

    logger.info(`[Auth] Ödeme profili silindi: ${req.wallet}`);
    return res.json({ success: true });
  } catch (err) {
    next(err);
  }
}));

module.exports = router;
// [TR] Test yüzeyi: deploy/cookie policy regression doğrulaması.
// [EN] Expose cookie helpers for deploy-policy regression tests.
module.exports._getJwtCookieOptions = _getJwtCookieOptions;
module.exports._getRefreshCookieOptions = _getRefreshCookieOptions;
