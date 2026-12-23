import { assertTradeMatchesChain, resolveChainRole } from './chainGuards';
import { mapChainTradeState } from './tradeStateSync';

// [TR] Satıcının imzaladığı ödeme bilgisi beyanının doğrulanması. Saf modül: zincir okuması ve imza doğrulaması
//      dışarıdan verilir. Güvenin kökü, zincirdeki maker adresinin imzasıdır; backend hakem değildir.
// [EN] Verification of the seller-signed payout statement. Pure module; chain access is injected.

const HEADER = 'Araf Protocol ödeme bilgisi beyanı';
const WALLET_LINE = /^Cüzdan: (0x[0-9a-f]{40})$/;
const CHAIN_LINE = /^Zincir: ([1-9][0-9]*)$/;
const PAYLOAD_PREFIX = 'Bilgi: ';
// [TR] Ödeme bilgisinin ekranda gösterildiği durumlar (AppViews showTakerPii).
const PAYABLE_STATES = ['LOCKED', 'PAID'];

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** @returns {{ wallet: string, chainId: number, payload: object } | null} */
export const parseAttestationMessage = (message) => {
  if (typeof message !== 'string') return null;
  const lines = message.split('\n');
  if (lines.length !== 5 || lines[0] !== HEADER || lines[3] !== 'Sürüm: 1' || !lines[4].startsWith(PAYLOAD_PREFIX)) return null;
  const wallet = WALLET_LINE.exec(lines[1])?.[1];
  const chain = CHAIN_LINE.exec(lines[2])?.[1];
  if (!wallet || !chain) return null;
  try {
    const payload = JSON.parse(lines[4].slice(PAYLOAD_PREFIX.length));
    return isPlainObject(payload) ? { wallet, chainId: Number(chain), payload } : null;
  } catch {
    return null;
  }
};

// [TR] Onay ekranı için yükün null olmayan tüm yaprakları; bilinmeyen alan da listelenir, hiçbir şey saklanmaz.
// [EN] Every non-null leaf of the payload for the confirmation screen; unknown fields are listed too.
export const listPayloadRows = (payload, parents = []) => Object.entries(payload).flatMap(([key, value]) => {
  const path = [...parents, key];
  if (value === null) return [];
  if (isPlainObject(value)) return listPayloadRows(value, path);
  return [{ path, value: typeof value === 'string' ? value : JSON.stringify(value) }];
});

// [TR] Birebir eşitlik; yalnız anahtar sırası önemsizdir. Normalizasyon yapılmaz.
const isSame = (a, b) => {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => isSame(v, b[i]));
  }
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length
    && keys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && isSame(a[key], b[key]));
};

/**
 * @param {object}   args.attestation     { message, signature } | null
 * @param {object}   args.chainTrade      getTrade(onchainId): { maker, taker, tokenAddress, cryptoAmount, state }
 * @param {string}   args.viewer          Bağlı cüzdan; zincirdeki taker olmalı
 * @param {object}   args.displayedTrade  buildDisplayedTrade(kayıt, 'taker', ...): ekrandaki tutar, token, satıcı
 * @param {number}   args.expectedChainId
 * @param {object}   args.displayed       Ekranda gösterilecek payoutProfile { rail, country, fields, contact }
 * @param {Function} args.verifyMessage   ({ address, message, signature }) => Promise<boolean>
 * @returns {Promise<{ ok: boolean, reason: string | null }>} verifyMessage hataları çağırana fırlatılır.
 */
export const verifyPayoutAttestation = async ({ attestation, chainTrade, viewer, displayedTrade, expectedChainId, displayed, verifyMessage }) => {
  const fail = (reason) => ({ ok: false, reason });
  // [TR] İşlem id'si backend'den gelir: başka bir işleme çevrilmiş olabilir. Bağlı cüzdan o işlemin zincirdeki
  //      alıcısı, ekrandaki tutar/token/satıcı da zincirdekiyle aynı olmalı.
  // [EN] The trade id is backend-supplied: the viewer must be its on-chain taker and the screen must match it.
  if (resolveChainRole(chainTrade, viewer) !== 'taker') return fail('not_party');
  try {
    await assertTradeMatchesChain({ getTrade: async () => chainTrade, onchainId: 0, viewer, expectedRole: 'taker', displayed: displayedTrade });
  } catch {
    return fail('trade_mismatch');
  }
  // [TR] Kapanmış ya da okunamayan durumda işlem id'si eski bir işleme çevrilmiş olabilir: gizle.
  // [EN] Fail closed unless the on-chain trade is still in a payable state.
  if (!PAYABLE_STATES.includes(mapChainTradeState(chainTrade))) return fail('trade_mismatch');
  const chainMaker = chainTrade.maker;
  if (!attestation) return fail('unsigned');
  const parsed = parseAttestationMessage(attestation.message);
  if (!parsed || typeof attestation.signature !== 'string') return fail('malformed');
  if (parsed.wallet !== String(chainMaker || '').toLowerCase()) return fail('wallet_mismatch');
  if (parsed.chainId !== Number(expectedChainId)) return fail('chain_mismatch');
  const valid = await verifyMessage({ address: chainMaker, message: attestation.message, signature: attestation.signature });
  if (valid !== true) return fail('bad_signature');
  const shown = {
    rail: displayed?.rail ?? null,
    country: displayed?.country ?? null,
    payout_details: displayed?.fields ?? null,
    contact: { channel: displayed?.contact?.channel ?? null, value: displayed?.contact?.value ?? null },
  };
  return isSame(parsed.payload, shown) ? { ok: true, reason: null } : fail('content_mismatch');
};
