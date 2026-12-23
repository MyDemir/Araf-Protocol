// [TR] İmza öncesi zincir doğrulaması. Karar mercii kontrattır: ekrandaki (backend kaynaklı olabilen) bilgi
//      zincirle uyuşmazsa ya da zincir okunamazsa imza istenmez (fail-closed).
// [EN] Pre-signature chain verification. The contract is the authority: if what is on screen does not match the
//      chain, or the chain cannot be read, no signature is requested (fail-closed).

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
const ORDER_SIDE_INDEX = { SELL_CRYPTO: 0, BUY_CRYPTO: 1 };
// Kontrat OrderState: OPEN=0, PARTIALLY_FILLED=1.
const OPEN_ORDER_STATES = [0, 1];

const MESSAGES = {
  TRADE_MISMATCH: {
    TR: 'Ekrandaki işlem bilgisi zincirdekiyle uyuşmuyor; imza durduruldu. Sayfayı yenileyin.',
    EN: 'The trade details on screen do not match the chain; signing was stopped. Refresh the page.',
  },
  ORDER_MISMATCH: {
    TR: 'Ekrandaki emir bilgisi zincirdekiyle uyuşmuyor; imza durduruldu. Sayfayı yenileyin.',
    EN: 'The order details on screen do not match the chain; signing was stopped. Refresh the page.',
  },
  UNREADABLE: {
    TR: 'Zincirden doğrulanamadı; imza durduruldu. Tekrar deneyin.',
    EN: 'Could not verify on-chain; signing was stopped. Try again.',
  },
};

export class ChainGuardError extends Error {
  constructor(code, lang = 'EN') {
    super(MESSAGES[code][lang === 'TR' ? 'TR' : 'EN']);
    this.name = 'ChainGuardError';
    this.code = code;
  }
}

const field = (raw, name, index) => (raw?.[name] !== undefined ? raw[name] : raw?.[index]);
const lower = (value) => String(value ?? '').toLowerCase();
const isAddress = (value) => /^0x[0-9a-fA-F]{40}$/.test(String(value ?? ''));
const isParty = (value) => isAddress(value) && lower(value) !== ZERO_ADDRESS;
const sameAddress = (a, b) => isAddress(a) && isAddress(b) && lower(a) === lower(b);
const sameAmount = (a, b) => {
  if (a === null || a === undefined || a === '' || b === null || b === undefined) return false;
  try { return BigInt(a) === BigInt(b); } catch { return false; }
};

/** [TR] Cüzdanın zincirdeki rolü; çözülemezse null. [EN] The wallet's on-chain role; null if unknown. */
export const resolveChainRole = (trade, viewer) => {
  const maker = field(trade, 'maker', 2);
  const taker = field(trade, 'taker', 3);
  if (isParty(maker) && sameAddress(viewer, maker)) return 'maker';
  if (isParty(taker) && sameAddress(viewer, taker)) return 'taker';
  return null;
};

/**
 * [TR] Ekranda gösterilen işlem kaydından karşılaştırılacak alanlar. Kayıt yoksa null (doğrulama reddeder).
 * [EN] The on-screen values to compare; null when there is no record (verification then fails).
 */
export const buildDisplayedTrade = (record, role, supportedTokenAddresses = {}) => {
  if (!record) return null;
  const symbol = record.crypto || record.cryptoAsset || record.rawTrade?.crypto || 'USDT';
  const maker = record.makerFull || record.rawTrade?.makerFull || record.rawTrade?.maker_address;
  const taker = record.takerFull || record.rawTrade?.takerFull || record.rawTrade?.taker_address;
  const counterparty = role === 'maker' ? taker : (role === 'taker' ? maker : null);
  return {
    cryptoAmountRaw: record.cryptoAmountRaw ?? record.rawTrade?.cryptoAmountRaw ?? null,
    tokenAddress: supportedTokenAddresses?.[symbol] || null,
    counterparty: counterparty || null,
  };
};

/**
 * [TR] expectedRole: 'maker' | 'taker' | 'party' (iki taraftan biri) | null (herkese açık eylem).
 * [EN] expectedRole: 'maker' | 'taker' | 'party' (either side) | null (permissionless action).
 * @throws {ChainGuardError}
 */
export const assertTradeMatchesChain = async ({ getTrade, onchainId, viewer, expectedRole = null, displayed, lang = 'EN' }) => {
  if (typeof getTrade !== 'function') throw new ChainGuardError('UNREADABLE', lang);
  let trade;
  try { trade = await getTrade(BigInt(onchainId)); } catch { trade = null; }
  if (!trade) throw new ChainGuardError('UNREADABLE', lang);

  const mismatch = () => { throw new ChainGuardError('TRADE_MISMATCH', lang); };
  if (!isParty(field(trade, 'maker', 2)) || !displayed) mismatch();
  if (expectedRole !== null) {
    const chainRole = resolveChainRole(trade, viewer);
    if (!chainRole || (expectedRole !== 'party' && chainRole !== expectedRole)) mismatch();
  }
  if (!sameAmount(displayed.cryptoAmountRaw, field(trade, 'cryptoAmount', 5))) mismatch();
  if (!sameAddress(displayed.tokenAddress, field(trade, 'tokenAddress', 4))) mismatch();
  if (displayed.counterparty && (expectedRole === 'maker' || expectedRole === 'taker')) {
    const chainOther = expectedRole === 'maker' ? field(trade, 'taker', 3) : field(trade, 'maker', 2);
    if (!sameAddress(displayed.counterparty, chainOther)) mismatch();
  }
  return trade;
};

/**
 * [TR] Fill öncesi emir doğrulaması. shownAmountRaw verilirse gönderilecek miktar ekranda görülenle aynı olmalı.
 *      Min fill / kalan miktar kuralı resolveValidatedFillAmountRaw'dadır (kontrat: minFill altı yalnız tam kalan).
 * [EN] Pre-fill order check. With shownAmountRaw, the amount to be sent must equal what the user saw.
 */
export const assertOrderMatchesChain = ({ onchainOrder, order, side, tokenAddress, fillAmountRaw, shownAmountRaw, lang = 'EN' }) => {
  const mismatch = () => { throw new ChainGuardError('ORDER_MISMATCH', lang); };
  if (!sameAddress(field(onchainOrder, 'owner', 1), order?.ownerAddress)) mismatch();
  if (Number(field(onchainOrder, 'side', 2)) !== ORDER_SIDE_INDEX[side]) mismatch();
  if (!sameAddress(field(onchainOrder, 'tokenAddress', 3), tokenAddress)) mismatch();
  if (!OPEN_ORDER_STATES.includes(Number(field(onchainOrder, 'state', 13)))) mismatch();
  if (shownAmountRaw !== undefined && !sameAmount(shownAmountRaw, fillAmountRaw)) mismatch();
};
