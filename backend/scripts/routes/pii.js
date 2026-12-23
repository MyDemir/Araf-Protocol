"use strict";

/**
 * PII Route — Child Trade Scoped PII Access
 *
 * V3'te PII erişimi parent order seviyesinde değil, gerçek child trade lifecycle'ı üstünde verilir.
 * Yani IBAN ve isim görünürlüğü, child trade'in aktif bir ödeme/uyuşmazlık penceresinde olmasına bağlıdır.
 *
 * Bu dosyada özellikle korunmak istenen güvenlik sınırı:
 *   - requireAuth            → geçerli cookie session var mı?
 *   - requireSessionWalletMatch → UI'daki aktif bağlı cüzdan gerçekten bu session'a mı ait?
 *   - requirePIIToken        → trade-scoped kısa ömürlü PII erişim bileti var mı?
 *
 * Böylece backend, kontratın yerine geçmeden yalnız dar kapsamlı bir PII erişim kapısı sağlar.
 */

const express = require("express");
const { asyncHandler } = require("../utils/asyncHandler");
const router = express.Router();

const { requireAuth: _requireAuth, requirePIIToken: _requirePIIToken, requireSessionWalletMatch: _requireSessionWalletMatch } = require("../middleware/auth");
// [TR] B2-17: async auth middleware'leri de reddi next(err)'e iletecek şekilde sarılır.
const requireAuth = asyncHandler(_requireAuth);
const requirePIIToken = asyncHandler(_requirePIIToken);
const requireSessionWalletMatch = asyncHandler(_requireSessionWalletMatch);
const {
  piiProfileLimiter,
  piiTakerNameLimiter,
  piiTokenRequestLimiter,
  piiFetchLimiter,
} = require("../middleware/rateLimiter");
const Trade = require("../models/Trade");
const { escrowScopeFilter, matchesActiveEscrow } = require("../services/escrowScope");
const User = require("../models/User");
const { decryptField, decryptPayoutProfile } = require("../services/encryption");
const { issuePIIToken } = require("../services/siwe");
const { verifyIdentityNormalization } = require("../services/identityNormalizationGuard");
const { isTradeActiveOnChain } = require("../services/onchainTradeState");
const { buildPayoutAttestationMessage, buildPayoutPayload } = require("../services/payoutAttestation");
const logger = require("../utils/logger");

// [TR] PII erişimine yalnız aktif child trade durumlarında izin verilir.
// [EN] PII is available only while the child trade is actively in-flight.
const ALLOWED_TRADE_STATES = ["LOCKED", "PAID", "CHALLENGED"];

// [TR] Snapshot zorunluluğu: V3 güvenlik sınırında current profile fallback kapalıdır.
//      Trade sırasında görülen PII, lock-anındaki snapshot ile sınırlı kalmalıdır.
// [EN] Snapshot is mandatory in V3. Current profile fallback is disabled to prevent post-lock drift.
function respondSnapshotUnavailable(res, message = "PII snapshot bu trade için hazır değil.") {
  return res.status(409).json({
    error: message,
    code: "SNAPSHOT_UNAVAILABLE",
  });
}

// [TR] Snapshot var mı ve ilgili maker alanları okunabilir mi kontrol eder.
//      Telegram burada trade-scoped optional kabul edilir; varsa snapshot'tan döner,
//      yoksa current profile fallback yapılmaz ve null kalır.
// [EN] Telegram is treated as optional trade-scoped snapshot data. No current-profile fallback.
function hasMakerPIISnapshot(trade) {
  return Boolean(trade?.payout_snapshot?.maker?.payout_details_enc);
}

// [TR] Taker-name route'u yalnız snapshot üstünden çalışır.
// [EN] Taker-name route is snapshot-only to keep child-trade visibility stable.
function hasTakerNameSnapshot(trade) {
  return Boolean(trade?.payout_snapshot?.taker?.payout_details_enc);
}

// [TR] Mirror aktif dese bile zincir trade'i kapatmışsa PII açılmaz (event gecikmesi penceresi).
// [EN] Even if the mirror says active, PII stays closed once the chain has closed the trade.
//      B4-13/B3-18: production'da zincir durumu okunamazsa (RPC hatası/zaman aşımı → null) PII AÇILMAZ (fail-closed):
//      karar mercii kontrattır, zincir okunamıyorsa mirror tek başına yetmez. Geliştirme/testte mirror karar verir.
// [EN] In production an unreadable chain state (null) denies PII (fail-closed); elsewhere the mirror decides.
// @returns {Promise<"closed"|"unknown"|"open">}
async function onChainClosure(trade) {
  const active = await isTradeActiveOnChain(trade?.onchain_escrow_id);
  if (active === false) return "closed";
  if (active === null && process.env.NODE_ENV === "production") return "unknown";
  return "open";
}

function sendOnChainUnavailable(res) {
  return res.status(503).json({
    error: "Zincir durumu şu an doğrulanamadı; PII geçici olarak kapalı. Biraz sonra tekrar deneyin.",
    code: "ONCHAIN_STATE_UNAVAILABLE",
  });
}

function hasCompletePayoutSnapshot(trade) {
  return trade?.payout_snapshot?.is_complete === true;
}

let identityGuardChecked = false;
let identityGuardInFlight = null;

async function ensureIdentityNormalizedForPIIRoutes() {
  if (identityGuardChecked) return;
  if (identityGuardInFlight) return identityGuardInFlight;

  const mode = (process.env.PII_IDENTITY_NORMALIZATION_GUARD || process.env.IDENTITY_NORMALIZATION_GUARD || "enforce")
    .toLowerCase();

  identityGuardInFlight = verifyIdentityNormalization({ mode })
    .then(() => {
      // [TR] Yalnız başarıyı cache'liyoruz. Geçici DB/network hataları sticky outage olmamalı.
      // [EN] Cache only success. Transient guard failures must not become sticky outages.
      identityGuardChecked = true;
    })
    .finally(() => {
      identityGuardInFlight = null;
    });

  return identityGuardInFlight;
}

// ─── GET /api/pii/my ─────────────────────────────────────────────────────────
// [TR] Kullanıcının kendi kayıtlı PII profilini döndürür.
//      V3'te economic authority üretmez; yalnız şifreli profil bilgisini çözer.
router.get("/my", requireAuth, requireSessionWalletMatch, piiProfileLimiter, asyncHandler(async (req, res, next) => {
  try {
    const user = await User.findOne({ wallet_address: req.wallet })
      .select("payout_profile")
      .lean();

    // [TR] /auth/me ile aynı ölçüt: silinmiş/boş profil nesnesi kayıtlı profil sayılmaz.
    if (!user?.payout_profile?.payout_details_enc) {
      return res.json({ pii: null });
    }

    const decrypted = await decryptPayoutProfile(user.payout_profile, req.wallet);

    // [TR] Tüm wallet adresini log'a yazmıyoruz; yalnız kısaltılmış iz bırakıyoruz.
    logger.info(`[PII] /my accessed: wallet=${req.wallet.slice(0, 10)}...`);

    // [TR] Ara katman cache'leri hassas yanıtı saklamasın.
    res.set("Cache-Control", "no-store, max-age=0");
    res.set("Pragma", "no-cache");

    return res.json({ pii: decrypted });
  } catch (err) {
    next(err);
  }
}));

// ─── GET /api/pii/taker-name/:onchainId ──────────────────────────────────────
// [TR] Maker, aktif child trade'inde karşı tarafın banka sahibi adını görebilir.
//      Parent order değil, gerçek escrow/trade kimliği kullanılır.
router.get("/taker-name/:onchainId", requireAuth, requireSessionWalletMatch, piiTakerNameLimiter, asyncHandler(async (req, res, next) => {
  try {
    try {
      await ensureIdentityNormalizedForPIIRoutes();
    } catch (guardErr) {
      logger.error(`[PII] identity normalization guard failed: ${guardErr.message}`);
      return res.status(503).json({
        error: "Identity normalization gerekli. Migration tamamlanmadan bu endpoint kullanılamaz.",
        code: "IDENTITY_NORMALIZATION_REQUIRED",
      });
    }

    const onchainId = String(req.params.onchainId || "").trim();
    if (!/^[1-9]\d*$/.test(onchainId)) {
      return res.status(400).json({ error: "Geçersiz on-chain ID formatı." });
    }

    const trade = await Trade.findOne({ ...escrowScopeFilter(), onchain_escrow_id: onchainId })
      .select("escrow_address maker_address taker_address status payout_snapshot onchain_escrow_id")
      .lean();

    if (!trade) {
      return res.status(404).json({ error: "Trade bulunamadı." });
    }

    if (trade.maker_address !== req.wallet) {
      logger.warn(`[PII] Yetkisiz taker-name erişimi: caller=${req.wallet.slice(0, 10)}...`);
      return res.status(403).json({ error: "Yalnızca maker alıcının ismini görebilir." });
    }

    if (!ALLOWED_TRADE_STATES.includes(trade.status)) {
      return res.status(400).json({
        error: `Taker bilgisi ${trade.status} durumunda alınamaz. Erişim yalnız aktif child trade'lerde geçerlidir.`,
      });
    }

    const closure = await onChainClosure(trade);
    if (closure === "closed") {
      return res.status(400).json({ error: "İşlem zincirde kapanmış. Erişim yalnız aktif child trade'lerde geçerlidir." });
    }
    if (closure === "unknown") return sendOnChainUnavailable(res);

    if (!trade.taker_address) {
      return res.json({ bankOwner: null });
    }

    // [TR] V3 güvenlik sınırında current profile fallback kapalıdır.
    //      Snapshot yoksa erişim kontrollü şekilde reddedilir.
    // [EN] Current profile fallback is disabled in V3. Missing snapshot returns a controlled error.
    if (!hasTakerNameSnapshot(trade)) {
      logger.warn(`[PII] taker-name snapshot unavailable: onchain=#${onchainId}`);
      return respondSnapshotUnavailable(
        res,
        "Karşı taraf isim snapshot'ı bu trade için hazır değil."
      );
    }

    if (!hasCompletePayoutSnapshot(trade)) {
      logger.warn(`[PII] taker-name snapshot incomplete: onchain=#${onchainId}`);
      return respondSnapshotUnavailable(
        res,
        `Karşı taraf payout snapshot'ı incomplete (${trade?.payout_snapshot?.incomplete_reason || "unknown"}).`
      );
    }

    const takerDetailsRaw = await decryptField(
      trade.payout_snapshot.taker.payout_details_enc,
      trade.taker_address
    );
    const takerDetails = JSON.parse(takerDetailsRaw);
    const bankOwner = takerDetails.account_holder_name || null;

    logger.info(`[PII] taker-name accessed: onchain=#${onchainId}`);

    // [TR] Ara katman cache'leri hassas yanıtı saklamasın.
    res.set("Cache-Control", "no-store, max-age=0");
    res.set("Pragma", "no-cache");

    return res.json({ bankOwner });
  } catch (err) {
    next(err);
  }
}));

// ─── POST /api/pii/request-token/:tradeId ────────────────────────────────────
// [TR] Taker, aktif child trade için kısa ömürlü trade-scoped PII token talep eder.
//      Bu token parent order'a değil, tek bir trade belgesine bağlıdır.
router.post("/request-token/:tradeId", requireAuth, requireSessionWalletMatch, piiTokenRequestLimiter, asyncHandler(async (req, res, next) => {
  try {
    const { tradeId } = req.params;
    const callerWallet = req.wallet;

    if (!/^[a-fA-F0-9]{24}$/.test(tradeId)) {
      return res.status(400).json({ error: "Geçersiz tradeId formatı." });
    }

    const trade = await Trade.findById(tradeId).lean();
    if (!trade || !matchesActiveEscrow(trade)) {
      return res.status(404).json({ error: "Trade bulunamadı." });
    }

    if (trade.taker_address !== callerWallet) {
      logger.warn(`[PII] Yetkisiz token talebi: trade=${tradeId.slice(0, 8)}...`);
      return res.status(403).json({ error: "Yalnızca taker PII token talep edebilir." });
    }

    if (!ALLOWED_TRADE_STATES.includes(trade.status)) {
      return res.status(400).json({ error: `PII token ${trade.status} durumunda alınamaz.` });
    }

    const piiToken = issuePIIToken(callerWallet, tradeId);

    // [TR] Hassas detayları log'a dökmüyoruz; yalnız trade seviyesinde kısa iz bırakıyoruz.
    logger.info(`[PII] Token issued (onchain=#${trade.onchain_escrow_id})`);
    return res.json({ piiToken });
  } catch (err) {
    next(err);
  }
}));

// ─── GET /api/pii/:tradeId ────────────────────────────────────────────────────
// [TR] Trade-scoped token ile maker'ın ödeme bilgilerini çözer.
//      Burada ek olarak anlık trade statüsü tekrar kontrol edilir; token tek başına yeterli değildir.
router.get(
  "/:tradeId",
  requireAuth,
  requireSessionWalletMatch,
  requirePIIToken,
  piiFetchLimiter,
  asyncHandler(async (req, res, next) => {
    try {
      const { tradeId } = req.params;
      const callerWallet = req.wallet;

      if (!/^[a-fA-F0-9]{24}$/.test(tradeId)) {
        return res.status(400).json({ error: "Geçersiz tradeId formatı." });
      }

      const trade = await Trade.findById(tradeId)
        .select("escrow_address maker_address status taker_address payout_snapshot onchain_escrow_id")
        .lean();

      if (!trade || !matchesActiveEscrow(trade)) {
        return res.status(404).json({ error: "Trade bulunamadı." });
      }

      if (trade.taker_address !== callerWallet) {
        return res.status(403).json({ error: "Yetkisiz erişim." });
      }

      // [TR] Token alındıktan sonra trade kapanmış olabilir.
      //      Bu yüzden şifre çözmeden önce canlı state tekrar kontrol edilir.
      if (!ALLOWED_TRADE_STATES.includes(trade.status)) {
        return res.status(403).json({
          error: `İşlem artık aktif değil (${trade.status}). PII erişimi kaldırıldı.`,
        });
      }

      const closure = await onChainClosure(trade);
      if (closure === "closed") {
        return res.status(403).json({ error: "İşlem zincirde kapanmış. PII erişimi kaldırıldı." });
      }
      if (closure === "unknown") return sendOnChainUnavailable(res);

      // [TR] V3 güvenlik sınırında current profile fallback kapalıdır.
      //      Gerekli maker snapshot alanları yoksa kontrollü hata döneriz.
      // [EN] Current profile fallback is disabled in V3. Required maker snapshot fields must exist.
      if (!hasMakerPIISnapshot(trade)) {
        logger.warn(`[PII] snapshot unavailable: trade=${tradeId.slice(0, 8)}...`);
        return respondSnapshotUnavailable(
          res,
          "Satıcı ödeme snapshot'ı bu trade için hazır değil."
        );
      }

      if (!hasCompletePayoutSnapshot(trade)) {
        logger.warn(`[PII] snapshot incomplete: trade=${tradeId.slice(0, 8)}...`);
        return respondSnapshotUnavailable(
          res,
          `Satıcı payout snapshot'ı incomplete (${trade?.payout_snapshot?.incomplete_reason || "unknown"}).`
        );
      }

      const detailsJson = await decryptField(
        trade.payout_snapshot.maker.payout_details_enc,
        trade.maker_address
      );
      const details = JSON.parse(detailsJson);

      const contactValue = trade.payout_snapshot?.maker?.contact_value_enc
        ? await decryptField(trade.payout_snapshot.maker.contact_value_enc, trade.maker_address)
        : null;

      const payoutProfile = {
        rail: trade.payout_snapshot?.maker?.rail || null,
        country: trade.payout_snapshot?.maker?.country || null,
        contact: {
          channel: trade.payout_snapshot?.maker?.contact_channel || null,
          value: contactValue,
        },
        fields: details,
      };

      // [TR] Satıcı beyanı snapshot'tan döner; imzasız (eski) kayıtta null. Kararı alıcının arayüzü verir:
      //      imzayı zincirdeki maker adresiyle doğrular.
      // [EN] Null for unsigned legacy snapshots; the buyer's UI verifies against the on-chain maker.
      const signed = trade.payout_snapshot.maker.attestation;
      const attestation = signed?.signature_enc && signed?.chain_id
        ? {
          message: buildPayoutAttestationMessage({
            wallet: trade.maker_address,
            chainId: signed.chain_id,
            payload: buildPayoutPayload({
              rail: payoutProfile.rail,
              country: payoutProfile.country,
              details,
              contactChannel: payoutProfile.contact.channel,
              contactValue,
            }),
          }),
          signature: await decryptField(signed.signature_enc, trade.maker_address),
        }
        : null;

      logger.info(`[PII] Accessed: trade=${tradeId.slice(0, 8)}...`);

      // [TR] Ara katman cache'leri hassas yanıtı saklamasın.
      res.set("Cache-Control", "no-store, max-age=0");
      res.set("Pragma", "no-cache");

      return res.json({
        payoutProfile,
        attestation,
        notice: "Bu bilgiler şifreli kanaldan iletildi. Blockchain'e veya loglara kaydedilmez.",
      });
    } catch (err) {
      if (err.message?.includes("Unsupported state") || err.message?.includes("Invalid auth tag")) {
        logger.error(`[PII] Şifre çözme hatası: trade=${req.params.tradeId.slice(0, 8)}...`);
        return res.status(500).json({ error: "Şifre çözme başarısız. Lütfen daha sonra tekrar deneyin." });
      }

      next(err);
    }
  })
);

module.exports = router;
