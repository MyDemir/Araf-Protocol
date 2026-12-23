// [TR] Backend emir listesi alınamadığında kullanıcının AÇIK emirlerini kontrattan okuyan saf yardımcılar.
//      orderCounter en yeni id'dir; en yeniden geriye en fazla CHAIN_ORDERS_MAX_READS (200) id taranır, bu
//      sınırdan eski emirler listelenmez. Frontend karar uydurmaz: sahiplik ve durum yalnız getOrder'dan gelir.
// [EN] Pure helpers that read the viewer's OPEN orders from the contract when the backend order list is unavailable.
//      Only the newest CHAIN_ORDERS_MAX_READS (200) ids are scanned; older orders are not listed.
import { CHAIN_FALLBACK_CONCURRENCY, resolveTokenSymbol, runWithConcurrency } from './chainFallback';
import { tokenToNumber } from './orderUiModel';

export const CHAIN_ORDERS_MAX_READS = 200;
export const CHAIN_ORDERS_CONCURRENCY = CHAIN_FALLBACK_CONCURRENCY;

// [TR] Kontrat enum sıraları. [EN] Contract enum ordinals (OrderSide, OrderState).
const SIDES = ['SELL_CRYPTO', 'BUY_CRYPTO'];
const OPEN_STATES = ['OPEN', 'PARTIALLY_FILLED'];
const DEFAULT_DECIMALS = 6;

const field = (raw, name, index) => (raw?.[name] !== undefined ? raw[name] : raw?.[index]);
const lower = (value) => (typeof value === 'string' ? value.toLowerCase() : '');

/**
 * [TR] Backend emir listesi alınamadı mı? Oturum varken yalnız orders/my başarısızsa; oturum yokken yalnız
 *      backend arızalıysa (tradesBackendUnavailable). Backend sağlıklıyken zincir okunmaz.
 */
export const shouldUseChainOrders = ({ isAuthenticated = false, myOrdersUnavailable = false, backendUnavailable = false, isConnected = false, address = null, devScenarioActive = false } = {}) => (
  Boolean(isAuthenticated ? myOrdersUnavailable : backendUnavailable) && Boolean(isConnected) && Boolean(address) && !devScenarioActive
);

/** [TR] En yeniden geriye taranacak id'ler (string). */
export const recentOrderIds = (counter, max = CHAIN_ORDERS_MAX_READS) => {
  let next;
  try { next = BigInt(counter ?? 0); } catch { return []; }
  const ids = [];
  while (next > 0n && ids.length < max) {
    ids.push(next.toString());
    next -= 1n;
  }
  return ids;
};

/** [TR] getOrder okuması → MyOrdersPanel biçimi; sahibi bağlı cüzdan olmayan ya da kapalı emir için null. */
export const mapChainOrder = (raw, { viewer, supportedTokens = {}, tokenDecimalsMap = {} } = {}) => {
  const me = lower(viewer);
  if (!raw || !me || lower(field(raw, 'owner', 1)) !== me) return null;
  const side = SIDES[Number(field(raw, 'side', 2))];
  const status = OPEN_STATES[Number(field(raw, 'state', 13))];
  if (!side || !status) return null;
  let remainingRaw;
  try { remainingRaw = BigInt(field(raw, 'remainingAmount', 5) ?? 0); } catch { return null; }
  if (remainingRaw <= 0n) return null;
  const crypto = resolveTokenSymbol(field(raw, 'tokenAddress', 3), supportedTokens);
  const decimals = Number.isFinite(Number(tokenDecimalsMap?.[crypto])) ? Number(tokenDecimalsMap[crypto]) : DEFAULT_DECIMALS;
  const onchainId = String(field(raw, 'id', 0));
  return {
    id: `chain-${onchainId}`,
    onchainId,
    side,
    status,
    crypto,
    totalAmount: tokenToNumber(field(raw, 'totalAmount', 4), decimals),
    remainingAmount: tokenToNumber(remainingRaw, decimals),
    minFillAmount: tokenToNumber(field(raw, 'minFillAmount', 6), decimals),
    tier: Number(field(raw, 'tier', 11) ?? 0),
    hasPrice: false,
  };
};

/**
 * [TR] orderCounter'ı okur, en yeni id'leri sınırlı eşzamanlılıkla tarar. Sayaç okunamazsa hata fırlatır;
 *      tek tek okunamayan id'ler `failedIds`'te döner.
 */
export const loadChainOpenOrders = async ({ viewer, readCounter, readOrder, supportedTokens = {}, tokenDecimalsMap = {} } = {}) => {
  const counter = typeof readCounter === 'function' ? await readCounter() : null;
  if (counter === null || counter === undefined || typeof readOrder !== 'function') throw new Error('orderCounter unreadable');
  const ids = recentOrderIds(counter);
  const raws = await runWithConcurrency(ids, (id) => readOrder(id), CHAIN_ORDERS_CONCURRENCY);
  const orders = [];
  const failedIds = [];
  ids.forEach((id, i) => {
    if (!raws[i]) { failedIds.push(id); return; }
    const mapped = mapChainOrder(raws[i], { viewer, supportedTokens, tokenDecimalsMap });
    if (mapped) orders.push(mapped);
  });
  return { orders, failedIds };
};
