"use strict";
/**
 * [TR] Satıcının cüzdanıyla imzaladığı ödeme bilgisi beyanı. DB'deki adres ve şifreli bilgi birlikte
 *      değiştirilse bile alıcının arayüzü imzayı zincirdeki maker adresiyle doğrular; güvenin kökü bu imzadır.
 *      Backend hakem değildir: yalnız yazarken doğrular, saklar ve alıcıya iletir.
 * [EN] Seller-signed payout statement. The buyer's UI verifies it against the on-chain maker address;
 *      the backend only checks it on write, stores it and passes it on.
 */
const { verifySiweSignature } = require("./signatureVerifier");

/** [TR] Anahtarlar her seviyede alfabetik, boşluksuz; undefined yazılmaz, null yazılır, dizi sırası korunur. */
function canonicalPayoutJson(payload) {
  if (Array.isArray(payload)) {
    return `[${payload.map((v) => (v === undefined ? "null" : canonicalPayoutJson(v))).join(",")}]`;
  }
  if (payload !== null && typeof payload === "object") {
    const members = Object.keys(payload)
      .filter((key) => payload[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalPayoutJson(payload[key])}`);
    return `{${members.join(",")}}`;
  }
  return JSON.stringify(payload);
}

function buildPayoutAttestationMessage({ wallet, chainId, payload }) {
  return [
    "Araf Protocol ödeme bilgisi beyanı",
    `Cüzdan: ${String(wallet).toLowerCase()}`,
    `Zincir: ${Number(chainId)}`,
    "Sürüm: 1",
    `Bilgi: ${canonicalPayoutJson(payload)}`,
  ].join("\n");
}

/** [TR] İmzalanan yük: profil yazımında ve alıcıya dönüşte aynı şekil kullanılır. */
function buildPayoutPayload({ rail, country, details, contactChannel, contactValue }) {
  return {
    rail: rail || null,
    country: country || null,
    payout_details: details,
    contact: { channel: contactChannel || null, value: contactValue || null },
  };
}

/**
 * @returns {Promise<boolean>} Mesaj birebir beklenen metin ve imza `wallet`'a aitse true.
 * @throws {SignatureVerifierUnavailableError} kontrat cüzdan yolunda RPC kullanılamıyorsa.
 */
async function verifyPayoutAttestation({ wallet, chainId, payload, attestation, provider }) {
  if (!Number.isInteger(chainId) || chainId <= 0) return false;
  const { message, signature } = attestation || {};
  if (typeof message !== "string" || typeof signature !== "string") return false;
  // [TR] /verify ile aynı imza boyu sınırı (65 bayt .. 10000 bayt).
  if (signature.length < 132 || signature.length > 20002) return false;
  if (message !== buildPayoutAttestationMessage({ wallet, chainId, payload })) return false;
  return verifySiweSignature({ address: wallet, message, signature, provider });
}

module.exports = {
  canonicalPayoutJson,
  buildPayoutAttestationMessage,
  buildPayoutPayload,
  verifyPayoutAttestation,
};
