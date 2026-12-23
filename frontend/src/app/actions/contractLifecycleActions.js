import { enforceTxGate } from '../txGate';
import { keccak256, stringToHex } from 'viem';
import { assertOrderMatchesChain, assertTradeMatchesChain, buildDisplayedTrade, ChainGuardError } from '../chainGuards';
import { buildApiUrl } from '../apiConfig';
import { parseAttestationMessage } from '../payoutAttestation';
import { resolveValidatedFillAmountRaw } from '../fillAmountPolicy';
import { hashLocalReceipt } from '../localReceiptHash';
import { normalizeOrderSide, removeOrderByOnchainId, resolveOrderActionFns } from '../orderUiModel';
import { WALLET_AGE_MIN_DAYS } from '../walletAge';
import { isTerminalTradeState, mapChainTradeState, resolveConfirmedState } from '../tradeStateSync';
import { computeFillAllowance } from './allowanceMath';
import { checkTokenBalance } from './balanceGuard';
import { buildFillConfirmSummary } from '../fillConfirmSummary';
import { clearAppHashRoute } from './tradeNavigationActions';
import { getChainNowMs } from '../clock';
import { RECEIPT_UNCERTAIN_NAMES } from '../contractErrors';
import { isUserRejection } from '../walletRpcDiagnosis';
import { isOwnerRailDisabled, ownerRailDisabledMessage, isOwnerPayoutProfileMissing, isPayoutProfileSaved, ownerProfileMissingMessage, profileRequiredMessage } from '../payoutProfileGate';

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

const getOnchainOrderField = (onchainOrder, namedKey, tupleIndex) => {
  if (!onchainOrder) return undefined;
  return typeof onchainOrder[namedKey] !== 'undefined' ? onchainOrder[namedKey] : onchainOrder[tupleIndex];
};

const isUsableChainTokenAddress = (tokenAddress) => Boolean(
  tokenAddress
  && typeof tokenAddress === 'string'
  && tokenAddress !== ZERO_ADDRESS,
);

const isPositiveOnchainId = (value) => {
  if (value === null || value === undefined || value === '') return false;
  try {
    return BigInt(value) > 0n;
  } catch {
    return false;
  }
};

// [TR] window.confirm yoksa (gömülü/kısıtlı tarayıcı) eskiden sessizce "hayır" sayılıyor, kullanıcı butona
//      basıp hiçbir şey olmadığını görüyordu. Artık null döner ve çağıran kullanıcıya bildirir.
// [EN] A missing window.confirm used to silently mean "no"; now callers get null and tell the user.
const getConfirm = () => {
  if (typeof window !== 'undefined' && typeof window.confirm === 'function') return window.confirm.bind(window);
  return null;
};

const resolveLoadingState = (isContractLoading) => (
  typeof isContractLoading === 'function' ? isContractLoading() : Boolean(isContractLoading)
);

const isSameTrade = (trade, onchainId) => {
  const current = String(trade?.onchainId ?? '');
  return current !== '' && current === String(onchainId ?? '');
};

// [TR] Onay penceresi en fazla bu kadar kez "koşullar değişti" ile yeniden açılır.
const MAX_CONFIRM_ROUNDS = 5;
const fetchAttempts = 6;
const FETCH_RETRY_MS = 2000;

/**
 * [TR] Fill tx'i zincire yazıldı ama OrderFilled olayından tradeId okunamadıysa "tekrar dene" demek çifte doldurma
 *      riskidir. Bunun yerine backend'in /trades/my kaydında parent order + doldurulan tutar + rol ile trade aranır.
 * [EN] The fill is already on chain; "retry" would double-fill. Find the trade in /trades/my by parent order,
 *      filled amount and role instead.
 */
// [TR] /trades/my sayfalıdır; yalnız ilk sayfaya bakmak çok işlemi olan cüzdanlarda trade'i kaçırıyordu. Her denemede
//      sayfalar sırayla taranır (üst sınırlı: döngüye/aşırı isteğe karşı).
// [EN] /trades/my is paginated; scanning only page 1 missed the trade for busy wallets. Each attempt walks the pages
//      (bounded to avoid runaway requests).
export const FIND_TRADE_PAGE_LIMIT = 50;
export const FIND_TRADE_MAX_PAGES = 10;

const findFilledTradeViaBackend = async ({ authenticatedFetch, order, address, side, fillAmountRaw, sleep }) => {
  const me = String(address || '').toLowerCase();
  const matches = (t) => {
    if (String(t?.parent_order_id ?? '') !== String(order.onchainId)) return false;
    // Sell emrini dolduran taker, buy emrini dolduran maker olur.
    const mine = side === 'BUY_CRYPTO' ? t?.maker_address : t?.taker_address;
    if (String(mine || '').toLowerCase() !== me) return false;
    return String(t?.financials?.crypto_amount ?? '') === fillAmountRaw.toString();
  };
  for (let attempt = 0; attempt < fetchAttempts; attempt += 1) {
    try {
      for (let page = 1; page <= FIND_TRADE_MAX_PAGES; page += 1) {
        const res = await authenticatedFetch(buildApiUrl(`trades/my?page=${page}&limit=${FIND_TRADE_PAGE_LIMIT}`));
        if (!res?.ok) break;
        const data = await res.json();
        const trades = data?.trades || [];
        // [TR] F2-15: aynı emir + aynı tutarla birden çok dolum varsa en yeni (en büyük zincir id) seçilir; id'ler artandır.
        const found = trades.filter(matches).reduce((best, t) => {
          if (!best) return t;
          try { return BigInt(t.onchain_escrow_id) > BigInt(best.onchain_escrow_id) ? t : best; } catch { return best; }
        }, null);
        if (found?.onchain_escrow_id !== undefined && found?.onchain_escrow_id !== null && found?._id) {
          return { onchainId: String(found.onchain_escrow_id), id: found._id };
        }
        // Son sayfa: kısa sayfa ya da toplam aşıldı.
        const total = Number(data?.total);
        const limit = Number(data?.limit) || FIND_TRADE_PAGE_LIMIT;
        if (trades.length < limit || (Number.isFinite(total) && page * limit >= total)) break;
      }
    } catch (_) {}
    if (attempt < fetchAttempts - 1) await sleep(FETCH_RETRY_MS);
  }
  return null;
};

export const buildStartTradeAction = ({
  lang = 'EN',
  address,
  isBanned,
  isContractLoading,
  supportedTokenAddresses,
  getOrder,
  getAllowance,
  getTokenBalance,
  getTokenDecimals,
  approveToken,
  fillSellOrder,
  fillBuyOrder,
  createSellOrder,
  createBuyOrder,
  cancelSellOrder,
  cancelBuyOrder,
  authenticatedFetch,
  showToast,
  setIsContractLoading,
  setLoadingText,
  setActiveTrade,
  setTradeState,
  setCancelStatus,
  setChargebackAccepted,
  setCurrentView,
  // [TR] Fill sonrası rol: buy emrini dolduran maker, sell emrini dolduran taker olur.
  setUserRole = null,
  fetchMyTrades = null,
  // [TR] Tam approve tutarı için (yoksa muhafazakâr üst sınır): backend bondMap + cüzdan itibarı okuyucusu.
  bondMap = null,
  getReputation = null,
  // [TR] Backend'deki KAYITLI profil durumu (true/false/null=bilinmiyor) — yalnız true iken doldurulabilir (fail-closed).
  hasPayoutProfile = null,
  openProfilePage = null,
  confirmFn = null,
  // [TR] Onay penceresi (async, özet alır, true/false döner). Verilirse window.confirm yerine kullanılır ve özet
  //      zincirden okunan/hesaplanan değerlerle kurulabilsin diye okumalardan SONRA, approve'dan ÖNCE sorulur.
  //      Okumalar tx değildir; vazgeçilirse hiçbir tx gönderilmez.
  // [EN] Async confirmation sheet (takes a summary, resolves true/false). When given it replaces window.confirm and is
  //      asked after the read-only chain calls (so it shows the exact amounts) but before any approve/fill tx.
  confirmFill = null,
  // [TR] Fail-closed kapı (getter ya da nesne): approve'dan ÖNCE değerlendirilir.
  txGate = null,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) => async (order) => {
  if (txGate && !enforceTxGate(txGate, showToast)) return;
  // [TR] Ödeme profili kapısı (arayüz düzeyi): kayıtlı profili olmayan ya da durumu bilinmeyen kullanıcı doldurmaz;
  //      emir sahibinin kayıtlı profili yoksa da doldurma kapalıdır.
  if (!isPayoutProfileSaved(hasPayoutProfile)) {
    showToast(profileRequiredMessage(lang), 'error');
    if (typeof openProfilePage === 'function') openProfilePage('account');
    return;
  }
  if (isOwnerPayoutProfileMissing(order)) {
    showToast(ownerProfileMissingMessage(lang), 'error');
    return;
  }
  if (isOwnerRailDisabled(order)) {
    showToast(ownerRailDisabledMessage(lang), 'error');
    return;
  }
  const useSheet = typeof confirmFill === 'function';
  if (!useSheet) {
    const confirm = confirmFn || getConfirm();
    if (!confirm) {
      showToast(
        lang === 'TR'
          ? 'Bu tarayıcıda onay penceresi kullanılamıyor. Lütfen işlemi standart bir tarayıcıdan yapın.'
          : 'Confirmation dialogs are unavailable in this browser. Please use a standard browser to continue.',
        'error'
      );
      return;
    }
    if (!confirm(lang === 'TR' ? 'İşlemi onaylıyor musunuz?' : 'Do you confirm the transaction?')) return;
  }
  if (isBanned) {
    showToast(
      lang === 'TR'
        ? 'Taker kısıtlamanız aktif. Süre için on-chain kaydınızı kontrol edin.'
        : 'Taker restriction active. Check on-chain record for duration.',
      'error'
    );
    return;
  }
  if (!order?.onchainId) {
    showToast(
      lang === 'TR'
        ? 'Bu order için on-chain ID henüz yok. Lütfen daha sonra tekrar deneyin.'
        : 'This order has no on-chain ID yet. Please try again later.',
      'error'
    );
    return;
  }
  if (resolveLoadingState(isContractLoading)) return;

  let tokenAddress;

  try {
    setIsContractLoading(true);
    tokenAddress = supportedTokenAddresses[order.crypto || 'USDT'];

    if (!tokenAddress) {
      showToast(
        lang === 'TR'
          ? `${order.crypto} token adresi .env dosyasında tanımlı değil.`
          : `${order.crypto} token address not configured.`,
        'error'
      );
      return;
    }

    // [TR] Zincir okumaları + hesap tek yerde: onay penceresi kapandıktan sonra AYNI fonksiyon yeniden çağrılır, böylece
    //      gösterilen ile approve/fill'in kullanacağı değer aynı kaynaktan gelir. Dönüş null = işlem durdu (mesaj verildi).
    // [EN] Chain reads + math in one place: after the sheet closes the SAME function runs again, so what was shown and
    //      what approve/fill use come from the same source. null = stopped (toast already shown).
    const readFillState = async ({ compareWithScreen = false } = {}) => {
      const onchainOrder = await getOrder(BigInt(order.onchainId));
      if (!onchainOrder) throw new ChainGuardError('UNREADABLE', lang);
      const orderRemaining = getOnchainOrderField(onchainOrder, 'remainingAmount', 5) ?? 0n;
      const tokenFromChain = getOnchainOrderField(onchainOrder, 'tokenAddress', 3) ?? null;

      const remainingAmountRaw = BigInt(orderRemaining || 0n);
      if (remainingAmountRaw <= 0n) {
        showToast(
          lang === 'TR'
            ? 'Order dolu veya geçersiz görünüyor. Lütfen listeyi yenileyin.'
            : 'Order appears filled/invalid. Please refresh order feed.',
          'error'
        );
        return null;
      }
      const orderMinFill = getOnchainOrderField(onchainOrder, 'minFillAmount', 6) ?? 0n;

      // [TR] Partial-fill input parse/guard fail-closed:
      //      geçersiz değerlerde sessiz remaining fallback YOK.
      // [EN] Partial-fill parse/guard is fail-closed:
      //      no silent fallback to remaining on invalid input.
      const fillAmountRaw = resolveValidatedFillAmountRaw({
        fillAmountRaw: order.fillAmountRaw,
        remainingAmountRaw,
        minFillAmountRaw: BigInt(orderMinFill || 0n),
        lang,
      });

      const side = normalizeOrderSide(String(order.side || '').toUpperCase());
      if (side === 'UNKNOWN') {
        throw new Error(lang === 'TR' ? 'Geçersiz order side. İşlem başlatılamadı.' : 'Invalid order side. Cannot start trade.');
      }
      // [TR] Karar mercii kontrat: sahip/yön/token/durum ve (ilk okumada) ekranda görülen miktar uyuşmalı.
      //      Sonraki turlarda kullanıcının gördüğü miktar onay penceresindekidir (parmak izi döngüsü).
      // [EN] Owner/side/token/state and, on the first read, the on-screen amount must match the chain. Later rounds
      //      are covered by the confirmation sheet fingerprint loop.
      const hasEnteredAmount = order.fillAmountRaw !== undefined && order.fillAmountRaw !== null && String(order.fillAmountRaw).trim() !== '';
      assertOrderMatchesChain({
        onchainOrder,
        order,
        side,
        tokenAddress,
        fillAmountRaw,
        shownAmountRaw: compareWithScreen ? (hasEnteredAmount ? order.fillAmountRaw : order.remainingAmountRaw ?? null) : undefined,
        lang,
      });

      // [TR] Approve tutarı kontratın çekeceği tam miktardır (fill + teminat ya da yalnız teminat; tier + itibara
      //      göre, aşağı yuvarlı). Eski "fill * 2" gereğinden çok büyük izin istiyordu. İtibar okunamazsa
      //      muhafazakâr üst sınır kullanılır. Başarısızlıkta otomatik approve(0) istenmez.
      // [EN] Approve the exact amount the contract pulls (fill + bond, or bond only). Not 2x; no auto approve(0).
      let reputation = null;
      if (typeof getReputation === 'function') {
        try { reputation = await getReputation(address); } catch (_) { reputation = null; }
      }
      const tier = getOnchainOrderField(onchainOrder, 'tier', 11);
      const requiredAllowance = computeFillAllowance({ side, fillAmountRaw, tier, bondMap, reputation });
      const takerFeeBpsSnapshot = getOnchainOrderField(onchainOrder, 'takerFeeBpsSnapshot', 9);
      const makerFeeBpsSnapshot = getOnchainOrderField(onchainOrder, 'makerFeeBpsSnapshot', 10);
      const orderState = getOnchainOrderField(onchainOrder, 'state', 13);
      // [TR] Onaydan önce/sonra karşılaştırılan parmak izi: miktar, allowance, kalan, emir durumu, tier, ücret, token.
      const fingerprint = [fillAmountRaw, requiredAllowance, remainingAmountRaw, orderState, tier, takerFeeBpsSnapshot, makerFeeBpsSnapshot, tokenFromChain, Boolean(reputation)]
        .map((v) => String(v ?? ''))
        .join('|');
      return { side, tokenFromChain, fillAmountRaw, reputation, requiredAllowance, tier, takerFeeBpsSnapshot, makerFeeBpsSnapshot, fingerprint };
    };

    let current = await readFillState({ compareWithScreen: true });
    if (!current) return;

    if (useSheet) {
      // [TR] Onaydan sonra approve'dan ÖNCE yeniden okunur. Değer değiştiyse (itibar bozuldu, kalan miktar azaldı, emir
      //      durumu değişti...) işlem durur ve pencere yeni değerlerle "Koşullar değişti" notuyla tekrar açılır; gösterilenden
      //      fazla teminat çekilmez, bayat miktar için gereksiz approve yapılmaz. Pencere 2 dk sonra kapanır (tx yok).
      // [EN] After confirmation and BEFORE approve the state is re-read. If anything changed, stop and re-open the sheet
      //      with the new values and a "conditions changed" note. The sheet times out after 2 minutes (no tx).
      let conditionsChanged = false;
      for (let round = 0; ; round += 1) {
        if (round >= MAX_CONFIRM_ROUNDS) {
          showToast(
            lang === 'TR'
              ? 'Koşullar tekrar tekrar değişti; işlem durduruldu. Lütfen listeyi yenileyip tekrar deneyin.'
              : 'Conditions kept changing; the transaction was stopped. Please refresh and try again.',
            'error'
          );
          return;
        }
        setLoadingText(lang === 'TR' ? 'Onayınız bekleniyor...' : 'Waiting for your confirmation...');
        const accepted = await confirmFill(buildFillConfirmSummary({
          order,
          side: current.side,
          tier: current.tier,
          fillAmountRaw: current.fillAmountRaw,
          requiredAllowance: current.requiredAllowance,
          takerFeeBpsSnapshot: current.takerFeeBpsSnapshot,
          makerFeeBpsSnapshot: current.makerFeeBpsSnapshot,
          bondIsUpperBound: !current.reputation,
          conditionsChanged,
        }));
        if (accepted === 'timeout') {
          showToast(
            lang === 'TR'
              ? 'Onay süresi doldu; işlem gönderilmedi. İsterseniz tekrar deneyin.'
              : 'Confirmation timed out; nothing was sent. Try again if you still want to continue.',
            'info'
          );
          return;
        }
        if (accepted !== true) return;
        // [TR] Pencere açıkken altyapı arızası başladıysa approve'a geçilmez (kapı approve'dan önce yeniden değerlendirilir).
        if (txGate && !enforceTxGate(txGate, showToast)) return;
        setLoadingText(lang === 'TR' ? 'Koşullar doğrulanıyor...' : 'Verifying conditions...');
        const fresh = await readFillState();
        if (!fresh) return;
        if (fresh.fingerprint === current.fingerprint) break;
        current = fresh;
        conditionsChanged = true;
      }
    }

    const { side, tokenFromChain, fillAmountRaw, requiredAllowance } = current;
    const { fillFn: fillOrderFn } = resolveOrderActionFns(side, { fillBuyOrder, fillSellOrder, createBuyOrder, createSellOrder, cancelBuyOrder, cancelSellOrder });
    if (isUsableChainTokenAddress(tokenFromChain)) {
      tokenAddress = tokenFromChain;
    }

    const balanceError = await checkTokenBalance({
      getTokenBalance,
      getTokenDecimals,
      tokenAddress,
      owner: address,
      required: requiredAllowance,
      symbol: order.crypto,
      lang,
      // [TR] Sell emrini dolduran taker yalnız teminat öder; buy emrini dolduran maker tutar + teminat öder.
      detailTr: side === 'BUY_CRYPTO' ? 'tutar + teminat' : 'teminat',
      detailEn: side === 'BUY_CRYPTO' ? 'amount + bond' : 'bond',
    });
    if (balanceError) {
      showToast(balanceError, 'error');
      return;
    }

    const currentAllowance = await getAllowance(tokenAddress, address);
    if (currentAllowance < requiredAllowance) {
      setLoadingText(
        lang === 'TR'
          ? `Adım 1/2: ${order.crypto} izni veriliyor...`
          : `Step 1/2: Approving ${order.crypto}...`
      );
      await approveToken(tokenAddress, requiredAllowance);
    }

    setLoadingText(
      lang === 'TR'
        ? 'Adım 2/2: Order fill işlemi gönderiliyor...'
        : 'Step 2/2: Submitting order fill...'
    );
    const childTradeRef = `fill:${order.onchainId}:${Date.now()}:${Math.random()}`;
    const childRefHash = keccak256(stringToHex(childTradeRef));
    const fillResult = await fillOrderFn(BigInt(order.onchainId), fillAmountRaw, childRefHash);
    let onchainTradeId = fillResult?.tradeId ? fillResult.tradeId.toString() : null;
    let realTradeId = null;
    // [TR] Buy emrini dolduran maker, sell emrini dolduran taker olur (kontrat: fillBuyOrder → maker = msg.sender).
    const myRole = side === 'BUY_CRYPTO' ? 'maker' : 'taker';
    // [TR] Oda kaydı child trade'i anlatır: taraflar ve tutar bu dolumdan gelir (emir kaydındaki makerFull emir
    //      sahibidir; buy emrinde emir sahibi taker olur). Yanlış olsaydı imza öncesi doğrulama meşru işlemi durdururdu.
    // [EN] The room record describes the child trade: parties and amount come from this fill.
    const makerFull = side === 'BUY_CRYPTO' ? address : order.ownerAddress;
    const takerFull = side === 'BUY_CRYPTO' ? order.ownerAddress : address;
    const childTrade = {
      ...order,
      makerFull,
      takerFull,
      maker: `${String(makerFull).slice(0, 6)}…${String(makerFull).slice(-4)}`,
      crypto: order.crypto || 'USDT',
      cryptoAmountRaw: fillAmountRaw.toString(),
    };

    // [TR] Trade odası state'i order id ile değil child trade id ile açılmalıdır. Tx zincire yazıldıysa ama olaydan
    //      id okunamadıysa "tekrar dene" çifte doldurma riskidir: trade backend kaydından bulunur.
    // [EN] Trade room state must use the child trade id. If the fill is on chain but the id could not be decoded,
    //      look the trade up via the backend instead of asking the user to retry (double fill).
    if (!onchainTradeId) {
      const found = await findFilledTradeViaBackend({ authenticatedFetch, order, address, side, fillAmountRaw, sleep });
      if (!found) {
        showToast(
          lang === 'TR'
            ? 'Doldurma işlemi zincire yazıldı ancak işlem kimliği okunamadı. Tekrar denemeyin; "Aktif İşlemler" ekranını kontrol edin.'
            : 'The fill was confirmed on-chain but the trade id could not be read. Do not retry; check "Active Trades".',
          'info'
        );
        if (typeof fetchMyTrades === 'function') {
          try { await fetchMyTrades(); } catch (_) {}
        }
        return;
      }
      onchainTradeId = found.onchainId;
      realTradeId = found.id;
    }

    // Backend trade kaydı listener gecikmesiyle gelebilir.
    // Bu yüzden birkaç deneme yapılır; gerçek trade ID yoksa sahte/fallback ID ile devam edilmez.
    for (let attempt = 0; !realTradeId && attempt < fetchAttempts; attempt++) {
      try {
        const res = await authenticatedFetch(buildApiUrl(`trades/by-escrow/${onchainTradeId}`));
        if (res.ok) {
          const data = await res.json();
          realTradeId = data.trade?._id;
          if (realTradeId) break;
        }
      } catch (_) {}
      if (attempt < fetchAttempts - 1) await sleep(FETCH_RETRY_MS);
    }

    if (!realTradeId) {
      showToast(
        lang === 'TR'
          ? 'İşlem zincire yazıldı ancak backend kaydı henüz oluşmadı. Birkaç saniye sonra "Aktif İşlemler" ekranını kontrol edin.'
          : 'Trade was written on-chain but backend record is not ready yet. Check "Active Trades" in a few seconds.',
        'info'
      );

      setActiveTrade({
        ...childTrade,
        id: null,
        onchainId: onchainTradeId,
        _pendingBackendSync: true,
      });
      if (typeof setUserRole === 'function') setUserRole(myRole);
      setTradeState('LOCKED');
      setCancelStatus(null);
      setChargebackAccepted(false);
      setCurrentView('tradeRoom');
      return;
    }

    setActiveTrade({ ...childTrade, id: realTradeId, onchainId: onchainTradeId });
    if (typeof setUserRole === 'function') setUserRole(myRole);
    setTradeState('LOCKED');
    setCancelStatus(null);
    setChargebackAccepted(false);
    setCurrentView('tradeRoom');
    showToast(lang === 'TR' ? 'İşlem başarıyla kilitlendi!' : 'Trade locked successfully!', 'success');
  } catch (err) {
    console.error('handleStartTrade error:', err);

    let errorMessage = err.shortMessage || err.reason || err.message || (lang === 'TR' ? 'İşlem kilitlenemedi.' : 'Failed to lock trade.');
    // [TR] K6: fill'de kontrat emir sahibinin ban'ını da kontrol eder. Hata kullanıcının kendisine değil emir sahibine aittir.
    const filledSide = normalizeOrderSide(String(order?.side || '').toUpperCase());
    if (err?.arafErrorName === 'MakerBanActive' && filledSide === 'SELL_CRYPTO') {
      errorMessage = lang === 'TR' ? 'Emir sahibi (satıcı) şu an kısıtlı; bu emir doldurulamaz. Başka bir emir deneyin.' : 'The order owner (seller) is currently restricted; this order cannot be filled. Try another order.';
    } else if (err?.arafErrorName === 'TakerBanActive' && filledSide === 'BUY_CRYPTO') {
      errorMessage = lang === 'TR' ? 'Emir sahibi (alıcı) şu an kısıtlı; bu emir doldurulamaz. Başka bir emir deneyin.' : 'The order owner (buyer) is currently restricted; this order cannot be filled. Try another order.';
    }
    showTxError(showToast, err, errorMessage, lang, lang === 'TR' ? 'İşlem iptal edildi.' : 'Transaction cancelled.');
  } finally {
    setIsContractLoading(false);
    setLoadingText('');
  }
};

const getTxErrorMessage = (err, fallback) => err?.shortMessage || err?.reason || err?.message || fallback;
// [TR] F2-05: kullanıcı reddi hata NESNESİNDEN (code 4001 / ACTION_REJECTED / UserRejected) anlaşılır; mesajdaki "rejected"
//      alt-dizgisi RevenueHookFailed ("treasury rejected") gibi kontrat hatalarını da iptal sanıyordu.
// [EN] F2-05: detect rejection from the error object, not a "rejected" substring in the message.
export const isUserRejectedError = (err) => isUserRejection(err);
// [TR] F2-06: receipt zaman aşımı/bulunamadı = tx gönderildi, sonuç belirsiz; "başarısız" denmez, tekrar denetilmez.
export const isReceiptUncertainError = (err) => RECEIPT_UNCERTAIN_NAMES.test(String(err?.name || ''));
export const receiptUncertainMessage = (lang) => (lang === 'TR'
  ? 'İşlem gönderildi, zincirde doğrulanıyor. Tekrar göndermeden önce birkaç dakika bekleyip durumu kontrol edin.'
  : 'Transaction sent, verifying on-chain. Wait a few minutes and check the status before sending it again.');
export const showTxError = (showToast, err, errorMessage, lang, cancelledText) => {
  if (isUserRejectedError(err)) showToast(cancelledText, 'error');
  else if (isReceiptUncertainError(err)) showToast(receiptUncertainMessage(lang), 'info');
  else showToast(errorMessage, 'error');
};

export const buildMintAction = ({
  lang = 'EN',
  isConnected,
  isFaucetEnabled,
  supportedTokenAddresses,
  mintToken,
  showToast,
  setIsContractLoading,
  setLoadingText,
}) => async (tokenName) => {
  if (!isConnected) {
    showToast(lang === 'TR' ? 'Önce cüzdanınızı bağlayın.' : 'Please connect your wallet first.', 'error');
    return;
  }
  try {
    if (!isFaucetEnabled) {
      throw new Error(lang === 'TR'
        ? "Musluk yalnız testnet'te kullanılabilir."
        : 'Faucet is only available on testnet.');
    }
    setIsContractLoading(true);
    setLoadingText(lang === 'TR' ? `${tokenName} alınıyor...` : `Minting ${tokenName}...`);
    const tokenAddr = supportedTokenAddresses[tokenName];
    if (!tokenAddr) throw new Error(lang === 'TR' ? `Test ${tokenName} adresi tanımlı değil.` : `Test ${tokenName} address not defined.`);
    await mintToken(tokenAddr);
    showToast(lang === 'TR' ? `Test ${tokenName} başarıyla alındı!` : `Test ${tokenName} minted successfully!`, 'success');
  } catch (err) {
    showToast(getTxErrorMessage(err, lang === 'TR' ? 'İşlem başarısız.' : 'Transaction failed.'), 'error');
  } finally {
    setIsContractLoading(false);
    setLoadingText('');
  }
};

export const buildTradeRoomActions = ({
  lang = 'EN',
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  activeTrade,
  activeEscrows = [],
  paymentIpfsHash = '',
  resolvedTradeState,
  chargebackAccepted,
  isContractLoading,
  canMakerStartChallengeFlow,
  canMakerChallenge,
  reportPayment,
  proposeOrApproveCancel,
  revokeCancel,
  expirePaymentWindow,
  cancelStatus = null,
  releaseFunds,
  pingTakerForChallenge,
  challengeTrade,
  pingMaker,
  autoRelease,
  burnExpired,
  authenticatedFetch,
  showToast,
  fetchMyTrades,
  setIsContractLoading,
  setActiveTrade,
  setTradeState,
  setPaymentIpfsHash,
  setCancelStatus,
  setChargebackAccepted,
  setCurrentView,
  // [TR] Tx sonrası durumu kontrattan okumak (getTrade) ve backend aynası yetişene kadar pin'lemek için.
  getTrade = null,
  pinTradeState = null,
  // [TR] İmza öncesi zincir doğrulaması için: bağlı cüzdan, ekrandaki rol ve yapılandırılmış token adresleri.
  //      chainGuard yalnız UI Lab'de (kontrat yazımı olmayan sahte akış) değiştirilir.
  // [EN] Inputs for the pre-signature chain check; chainGuard is only overridden by the UI Lab.
  address = null,
  userRole = null,
  supportedTokenAddresses = {},
  chainGuard = assertTradeMatchesChain,
  // [TR] P4: kapanan işlem bilinen işlemler kaydından çıkarılır (yedek görünüm onu bir daha okumaz).
  onTradeFinished = null,
  fetchFn = fetch,
}) => {
  // [TR] fetchMyTrades hatası, zincirde başarılı olmuş bir tx'i "başarısız" gösterdiği için ayrı korunur.
  // [EN] A refresh failure must not make an already-confirmed tx look failed.
  const refreshTrades = async () => {
    if (typeof fetchMyTrades !== 'function') return;
    try {
      await fetchMyTrades();
    } catch (err) {
      console.error('fetchMyTrades after tx failed:', err);
    }
  };

  // [TR] İyimser durum yerine kontrattaki gerçek durum okunur; RPC geride kalırsa beklenen durum kullanılır.
  //      Sonuç pin'lenir: gecikmeli backend aynası daha eski bir durumla ezmez.
  // [EN] Read the real state from the contract after a tx (fall back to the expected one) and pin it so a lagging
  //      mirror cannot overwrite it.
  const confirmTradeState = async (onchainId, expectedState) => {
    let chainState = null;
    if (typeof getTrade === 'function') {
      try { chainState = mapChainTradeState(await getTrade(onchainId)); } catch (_) { chainState = null; }
    }
    const state = resolveConfirmedState(chainState, expectedState);
    if (typeof pinTradeState === 'function') pinTradeState(onchainId, state);
    return state;
  };

  const finishTrade = async (state, onchainId = activeTrade?.onchainId) => {
    const confirmed = await confirmTradeState(onchainId, state);
    if (typeof onTradeFinished === 'function' && isTerminalTradeState(confirmed)) {
      try { onTradeFinished(onchainId, confirmed); } catch (_) { /* kayıt hatası tx sonucunu etkilemez */ }
    }
    // [TR] Oda yalnız biten trade açıksa kapatılır; başka bir trade'in odası ezilmez.
    if (!isSameTrade(activeTrade, onchainId)) return confirmed;
    setTradeState(confirmed);
    setActiveTrade(null);
    setCancelStatus(null);
    setChargebackAccepted(false);
    // [TR] Odadan çıkışta #/trade/.. hash'i temizlenir; yoksa yenileme/hashchange kullanıcıyı geri çeker.
    clearAppHashRoute();
    setCurrentView('home');
    return confirmed;
  };

  const applyConfirmedState = async (onchainId, expectedState, patch = {}) => {
    const confirmed = await confirmTradeState(onchainId, expectedState);
    // [TR] Yalnız hâlâ aynı trade açıksa: başka/null trade ezilmez.
    if (isSameTrade(activeTrade, onchainId)) setTradeState(confirmed);
    setActiveTrade((prev) => (isSameTrade(prev, onchainId) ? { ...prev, state: confirmed, ...patch } : prev));
    return confirmed;
  };

  const invalidOnchainIdMessage = lang === 'TR' ? 'On-chain işlem ID bulunamadı.' : 'On-chain trade ID not found.';
  const requireActiveOnchainId = () => {
    if (isPositiveOnchainId(activeTrade?.onchainId)) return true;
    showToast(invalidOnchainIdMessage, 'error');
    return false;
  };
  const requireOnchainIdValue = (tradeId) => {
    if (isPositiveOnchainId(tradeId)) return true;
    showToast(invalidOnchainIdMessage, 'error');
    return false;
  };

  // [TR] Ekrandaki kayıt: id açık odayla aynıysa odadaki kayıt, değilse o id'nin listedeki kaydı.
  // [EN] The on-screen record for an id: the open room if it matches, otherwise that id's list entry.
  const recordFor = (tradeId) => {
    if (isSameTrade(activeTrade, tradeId)) return activeTrade;
    const escrow = activeEscrows.find((e) => String(e?.onchainId ?? '') === String(tradeId));
    return escrow?.rawTrade || null;
  };
  const partyRole = () => (userRole === 'maker' || userRole === 'taker' ? userRole : 'party');
  const verifyOnChain = async (onchainId, expectedRole) => {
    try {
      await chainGuard({
        getTrade,
        onchainId,
        viewer: address,
        expectedRole,
        displayed: buildDisplayedTrade(recordFor(onchainId), expectedRole, supportedTokenAddresses),
        lang,
      });
      return true;
    } catch (err) {
      console.error('chain verification blocked the signature:', err?.code || err?.message);
      showToast(err instanceof ChainGuardError ? err.message : new ChainGuardError('UNREADABLE', lang).message, 'error');
      return false;
    }
  };

  const handleFileUpload = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    if (!requireActiveOnchainId()) return;
    try {
      setIsContractLoading(true);
      const formData = new FormData();
      formData.append('receipt', file);
      formData.append('onchainEscrowId', String(activeTrade.onchainId));
      // [TR] Backend requireSessionWalletMatch x-wallet-address başlığı ister; düz fetch ile her
      //      yükleme 401 dönüyordu. authenticatedFetch başlığı ekler ve oturumu yeniler.
      // [EN] Backend requires the x-wallet-address header; a plain fetch always got 401.
      const doFetch = authenticatedFetch || fetchFn;
      const res = await doFetch(buildApiUrl('receipts/upload'), {
        method: 'POST',
        body: formData,
        credentials: 'include',
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.hash) {
        setPaymentIpfsHash(data.hash);
        showToast(lang === 'TR' ? 'Dekont yüklendi.' : 'Receipt uploaded.', 'success');
      } else {
        throw new Error(data.error || 'Upload failed');
      }
    } catch (err) {
      console.error('Dekont yükleme hatası:', err);
      const detail = err?.message && err.message !== 'Upload failed' ? ` ${err.message}` : '';
      showToast((lang === 'TR' ? 'Dekont yüklenemedi.' : 'Failed to upload receipt.') + detail, 'error');
    } finally {
      if (e?.target) e.target.value = '';
      setIsContractLoading(false);
    }
  };

  // [TR] P4 yedek mod: dekont cihazda özetlenir (SHA-256); dosya ağa gitmez, loglanmaz. Özet, çıplak hex'ten
  //      ayrışan "local-sha256:" önekiyle paymentIpfsHash'e yazılır; ödeme bildirimi mevcut akışla gider.
  // [EN] P4 backup mode: hash the receipt on-device; nothing is uploaded or logged.
  const handleLocalReceiptSelect = async (e) => {
    const file = e?.target?.files?.[0];
    if (!file) return;
    if (!requireActiveOnchainId()) return;
    try {
      setPaymentIpfsHash(await hashLocalReceipt(file));
      showToast(lang === 'TR' ? 'Dekont özeti cihazda hesaplandı.' : 'Receipt digest computed on this device.', 'success');
    } catch (err) {
      const tooLarge = err?.message === 'file_too_large';
      showToast(tooLarge
        ? (lang === 'TR' ? 'Dosya çok büyük (en fazla 25 MB).' : 'File is too large (25 MB max).')
        : (lang === 'TR' ? 'Dekont özeti hesaplanamadı.' : 'Could not compute the receipt digest.'), 'error');
    } finally {
      if (e?.target) e.target.value = '';
    }
  };

  const handleReportPayment = async () => {
    if (!requireActiveOnchainId()) return;
    if (!paymentIpfsHash.trim()) {
      showToast(lang === 'TR' ? 'Önce bir dekont yüklemelisiniz.' : 'You must upload a receipt first.', 'error');
      return;
    }
    if (isContractLoading) return;
    try {
      setIsContractLoading(true);
      if (!(await verifyOnChain(activeTrade.onchainId, 'taker'))) return;
      showToast(lang === 'TR' ? 'Ödeme bildirimi gönderiliyor... Cüzdanınızdan onaylayın.' : 'Reporting payment... Confirm in wallet.', 'info');
      await reportPayment(BigInt(activeTrade.onchainId), paymentIpfsHash.trim());
      await applyConfirmedState(activeTrade.onchainId, 'PAID');
      setPaymentIpfsHash('');
      showToast(lang === 'TR' ? 'Ödeme bildirildi! 48 saatlik grace period başladı.' : 'Payment reported! 48h grace period started.', 'success');
    } catch (err) {
      console.error('handleReportPayment error:', err);
      const errorMessage = getTxErrorMessage(err, lang === 'TR' ? 'Ödeme bildirimi başarısız.' : 'Payment report failed.');
      showTxError(showToast, err, errorMessage, lang, (lang === 'TR' ? 'İşlem iptal edildi.' : 'Transaction cancelled.'));
    } finally {
      setIsContractLoading(false);
    }
  };

  const handleProposeCancel = async () => {
    if (!requireActiveOnchainId()) return;
    if (isContractLoading) return;
    try {
      setIsContractLoading(true);
      if (!(await verifyOnChain(activeTrade.onchainId, partyRole()))) return;
      showToast(lang === 'TR' ? 'İptal onayı gönderiliyor... Cüzdanınızdan onaylayın.' : 'Sending cancel consent... Confirm in wallet.', 'info');
      // [TR] İptal tamamen on-chain: her taraf kendi tx'ini gönderir, ikinci onay iptali yürütür.
      //      Ayrı imza/backend rölesi yok; karşı tarafın onayı mirror'daki CancelProposed'dan bilinir.
      // [EN] Cancel is fully on-chain: each party sends its own tx and the second consent executes it.
      //      No separate signature or backend relay; counterparty consent comes from the mirrored CancelProposed.
      const counterpartyAlreadyConsented = cancelStatus === 'proposed_by_other';
      const onchainId = activeTrade.onchainId;
      await proposeOrApproveCancel(onchainId);

      // [TR] İkinci onay iptali yürüttü mü, kontrattan okunur; okunamazsa aynadaki bilgi (cancelStatus) kullanılır.
      let chainState = null;
      if (typeof getTrade === 'function') {
        try { chainState = mapChainTradeState(await getTrade(onchainId)); } catch (_) { chainState = null; }
        // [TR] F2-08: karşı taraf zaten onaylamışsa bu tx iptali yürütmüş olmalı; okuma bir düğüm geride kalabilir
        //      (fallback transport). Beklenen durum görünene kadar en fazla 2 kez kısa aralıkla yeniden okunur.
        for (let i = 0; counterpartyAlreadyConsented && chainState && chainState !== 'CANCELED' && i < 2; i += 1) {
          await sleep(1500);
          try { chainState = mapChainTradeState(await getTrade(onchainId)); } catch (_) { break; }
        }
      }
      const executed = chainState ? chainState === 'CANCELED' : counterpartyAlreadyConsented;

      if (executed) {
        await finishTrade('CANCELED', onchainId);
        showToast(lang === 'TR' ? 'İşlem iptal edildi.' : 'Trade cancelled.', 'success');
      } else {
        setCancelStatus('proposed_by_me');
        showToast(lang === 'TR' ? 'İptal teklifi gönderildi. Karşı taraf onaylayınca işlem kapanır.' : 'Cancel proposed. It completes when the counterparty approves.', 'success');
      }
      refreshTrades();
    } catch (err) {
      console.error('handleProposeCancel error:', err);
      const errorMessage = getTxErrorMessage(err, lang === 'TR' ? 'İptal teklifi başarısız.' : 'Cancel proposal failed.');
      showTxError(showToast, err, errorMessage, lang, (lang === 'TR' ? 'İşlem iptal edildi.' : 'Transaction cancelled.'));
    } finally {
      setIsContractLoading(false);
    }
  };

  // [TR] K11: kendi iptal onayını, karşı taraf onaylamadan önce geri çeker (revokeCancel).
  // [EN] K11: withdraws the caller's own cancel consent before the counterparty consents.
  const handleRevokeCancel = async () => {
    if (!requireActiveOnchainId()) return;
    if (isContractLoading) return;
    if (typeof revokeCancel !== 'function') return;
    try {
      setIsContractLoading(true);
      if (!(await verifyOnChain(activeTrade.onchainId, partyRole()))) return;
      showToast(lang === 'TR' ? 'İptal onayı geri çekiliyor... Cüzdanınızdan onaylayın.' : 'Withdrawing cancel consent... Confirm in wallet.', 'info');
      await revokeCancel(activeTrade.onchainId);
      setCancelStatus(null);
      showToast(lang === 'TR' ? 'İptal onayınız geri çekildi.' : 'Your cancel consent was withdrawn.', 'success');
      refreshTrades();
    } catch (err) {
      console.error('handleRevokeCancel error:', err);
      const errorMessage = getTxErrorMessage(err, lang === 'TR' ? 'İptal onayı geri çekilemedi.' : 'Could not withdraw cancel consent.');
      showTxError(showToast, err, errorMessage, lang, (lang === 'TR' ? 'İşlem iptal edildi.' : 'Transaction cancelled.'));
    } finally {
      setIsContractLoading(false);
    }
  };

  // [TR] LOCKED trade'de 48 saatlik ödeme penceresi dolduysa kilit zamanla çözülür (maker tam iade alır).
  // [EN] Once the 48h payment window on a LOCKED trade has passed, the lock unwinds by time (maker refunded in full).
  const handleExpirePaymentWindow = async () => {
    if (isContractLoading || !requireActiveOnchainId()) return;
    try {
      setIsContractLoading(true);
      if (!(await verifyOnChain(activeTrade.onchainId, partyRole()))) return;
      showToast(lang === 'TR' ? 'Kilit çözülüyor... Cüzdanınızdan onaylayın.' : 'Unlocking... Confirm in wallet.', 'info');
      await expirePaymentWindow(activeTrade.onchainId);
      await finishTrade('CANCELED');
      showToast(lang === 'TR' ? 'Ödeme süresi doldu; fonlar satıcıya iade edildi.' : 'Payment window expired; funds returned to the seller.', 'success');
      refreshTrades();
    } catch (err) {
      console.error('expirePaymentWindow error:', err);
      showToast(getTxErrorMessage(err, lang === 'TR' ? 'Kilit çözülemedi.' : 'Unlock failed.'), 'error');
    } finally {
      setIsContractLoading(false);
    }
  };

  const handleChargebackAck = (checked) => { setChargebackAccepted(checked); };

  const handleRelease = async () => {
    if (resolvedTradeState === 'PAID' && !chargebackAccepted) {
      showToast(lang === 'TR' ? 'Lütfen ters ibraz riskini kabul edin.' : 'Please acknowledge the chargeback risk.', 'error');
      return;
    }
    if (!requireActiveOnchainId()) return;
    if (isContractLoading) return;
    try {
      setIsContractLoading(true);
      if (!(await verifyOnChain(activeTrade.onchainId, 'maker'))) return;
      // [TR] Backend kaydı (id) henüz yoksa (_pendingBackendSync) istek "trades/null/..." olurdu; atlanır.
      if (activeTrade.id) {
        try {
          await authenticatedFetch(buildApiUrl(`trades/${activeTrade.id}/chargeback-ack`), { method: 'POST' });
        } catch (err) {
          console.error('Backend chargeback-ack log hatası:', err);
        }
      }
      showToast(lang === 'TR' ? 'İşlem cüzdanınıza gönderildi, onaylayın...' : 'Transaction sent to wallet, please confirm...', 'info');
      await releaseFunds(BigInt(activeTrade.onchainId));
      await finishTrade('RESOLVED');
      // [TR] Sabit "USDT" yerine trade'in gerçek token sembolü (USDC işlemi "USDT serbest bırakıldı" demesin).
      const symbol = activeTrade.crypto || activeTrade.cryptoAsset || 'USDT';
      showToast(lang === 'TR' ? `${symbol} başarıyla serbest bırakıldı!` : `${symbol} successfully released!`, 'success');
    } catch (err) {
      console.error('releaseFunds error:', err);
      const errorMessage = getTxErrorMessage(err, lang === 'TR' ? 'Kontrat işlemi başarısız oldu.' : 'Contract transaction failed.');
      showTxError(showToast, err, errorMessage, lang, (lang === 'TR' ? 'İşlem sizin tarafınızdan iptal edildi.' : 'Transaction cancelled by you.'));
    } finally {
      setIsContractLoading(false);
    }
  };

  const handleChallenge = async () => {
    if (!requireActiveOnchainId() || isContractLoading) return;
    const tradeDetails = activeEscrows.find((e) => e.id === `#${activeTrade.onchainId}`);
    const challengePingedAt = activeTrade?.challengePingedAt || tradeDetails?.challengePingedAt;
    // [TR] Bayraklar işlev olabilir: karar TIKLAMA anındaki zincir saatiyle verilir (render anındaki değer bayatlar).
    const readFlag = (flag) => (typeof flag === 'function' ? Boolean(flag()) : Boolean(flag));
    if (!challengePingedAt && !readFlag(canMakerStartChallengeFlow)) {
      showToast(lang === 'TR' ? 'Ping için 24 saat dolmadan işlem gönderemezsiniz.' : 'You cannot ping before the 24-hour cooldown ends.', 'error');
      return;
    }
    if (challengePingedAt && !readFlag(canMakerChallenge)) {
      showToast(lang === 'TR' ? 'Resmi itiraz için ping sonrası 24 saat beklenmeli.' : 'You must wait 24h after ping before opening a challenge.', 'error');
      return;
    }
    if (!challengePingedAt) {
      try {
        setIsContractLoading(true);
        if (!(await verifyOnChain(activeTrade.onchainId, 'maker'))) return;
        showToast(lang === 'TR' ? 'Alıcıya uyarı gönderiliyor...' : 'Pinging taker...', 'info');
        const onchainId = activeTrade.onchainId;
        await pingTakerForChallenge(BigInt(onchainId));
        const pingedAt = new Date(getChainNowMs()).toISOString();
        setActiveTrade((prev) => (isSameTrade(prev, onchainId) ? { ...prev, challengePingedAt: pingedAt } : prev));
        await refreshTrades();
        showToast(lang === 'TR' ? 'Alıcı uyarıldı. İtiraz, 24. ile 48. saat arasında açılabilir; kaçırırsanız ping düşer.' : 'Taker pinged. You can challenge between hour 24 and hour 48; if you miss it the ping lapses.', 'success');
      } catch (err) {
        console.error('pingTakerForChallenge error:', err);
        const errorMessage = getTxErrorMessage(err, lang === 'TR' ? 'Uyarı gönderilemedi.' : 'Failed to send ping.');
        showToast(errorMessage.includes('ConflictingPingPath') ? (lang === 'TR' ? 'Karşı taraf farklı bir uyarı/itiraz akışı başlattı. Bu yolu artık kullanamazsınız.' : 'Counterparty already started another ping/challenge path. This flow is no longer available.') : errorMessage, 'error');
      } finally {
        setIsContractLoading(false);
      }
      return;
    }
    try {
      setIsContractLoading(true);
      if (!(await verifyOnChain(activeTrade.onchainId, 'maker'))) return;
      showToast(lang === 'TR' ? 'İtiraz işlemi cüzdanınıza gönderildi...' : 'Challenge transaction sent to wallet...', 'info');
      const onchainId = activeTrade.onchainId;
      await challengeTrade(BigInt(onchainId));
      await applyConfirmedState(onchainId, 'CHALLENGED', { challengedAt: new Date(getChainNowMs()).toISOString() });
      await refreshTrades();
      showToast(lang === 'TR' ? 'İtiraz başlatıldı. Bleeding Escrow aktif.' : 'Challenge opened. Bleeding Escrow active.', 'success');
    } catch (err) {
      console.error('challengeTrade error:', err);
      const errorMessage = getTxErrorMessage(err, lang === 'TR' ? 'İtiraz işlemi başarısız.' : 'Challenge failed.');
      showToast(errorMessage.includes('ConflictingPingPath') ? (lang === 'TR' ? 'Karşı taraf farklı bir uyarı/itiraz akışı başlattı. Bu yolu artık kullanamazsınız.' : 'Counterparty already started another ping/challenge path. This flow is no longer available.') : errorMessage, 'error');
    } finally {
      setIsContractLoading(false);
    }
  };

  const handlePingMaker = async (tradeId) => {
    if (!requireOnchainIdValue(tradeId) || isContractLoading) return;
    try {
      setIsContractLoading(true);
      if (!(await verifyOnChain(tradeId, 'taker'))) return;
      showToast(lang === 'TR' ? 'Uyarı işlemi cüzdanınıza gönderiliyor...' : 'Pinging maker, please confirm in wallet...', 'info');
      await pingMaker(BigInt(tradeId));
      const pingedAt = new Date(getChainNowMs()).toISOString();
      setActiveTrade((prev) => (isSameTrade(prev, tradeId) ? { ...prev, pingedAt } : prev));
      showToast(lang === 'TR' ? 'Maker uyarıldı. Yanıt için 24 saati var.' : 'Maker has been pinged. They have 24h to respond.', 'success');
    } catch (err) {
      console.error('pingMaker error:', err);
      const errorMessage = getTxErrorMessage(err, lang === 'TR' ? 'Ping işlemi başarısız oldu.' : 'Ping failed.');
      if (errorMessage.includes('ConflictingPingPath')) {
        showToast(lang === 'TR' ? 'Karşı taraf farklı bir uyarı/itiraz akışı başlattı. Bu yolu artık kullanamazsınız.' : 'Counterparty already started another ping/challenge path. This flow is no longer available.', 'error');
      } else {
        showTxError(showToast, err, errorMessage, lang, lang === 'TR' ? 'İşlem iptal edildi.' : 'Transaction cancelled.');
      }
    } finally {
      setIsContractLoading(false);
    }
  };

  const handleAutoRelease = async (tradeId) => {
    if (!requireOnchainIdValue(tradeId) || isContractLoading) return;
    try {
      setIsContractLoading(true);
      if (!(await verifyOnChain(tradeId, 'taker'))) return;
      showToast(lang === 'TR' ? 'Otomatik serbest bırakma işlemi cüzdanınıza gönderiliyor...' : 'Auto-release transaction sent to wallet...', 'info');
      await autoRelease(BigInt(tradeId));
      await finishTrade('RESOLVED', tradeId);
      showToast(lang === 'TR' ? 'İşlem başarıyla sonlandırıldı. Fonlar cüzdanınıza aktarıldı.' : 'Trade successfully resolved. Funds transferred to your wallet.', 'success');
    } catch (err) {
      console.error('autoRelease error:', err);
      const errorMessage = getTxErrorMessage(err, lang === 'TR' ? 'Otomatik serbest bırakma başarısız oldu.' : 'Auto-release failed.');
      showTxError(showToast, err, errorMessage, lang, (lang === 'TR' ? 'İşlem iptal edildi.' : 'Transaction cancelled.'));
    } finally {
      setIsContractLoading(false);
    }
  };


  const handleBurnExpired = async () => {
    if (isContractLoading || !requireActiveOnchainId()) return;
    try {
      setIsContractLoading(true);
      if (!(await verifyOnChain(activeTrade.onchainId, null))) return;
      showToast(lang === 'TR' ? 'Hazineye aktarım işlemi gönderiliyor... Cüzdanınızdan onaylayın.' : 'Treasury transfer transaction sent... Confirm in wallet.', 'info');
      await burnExpired(BigInt(activeTrade.onchainId));
      await finishTrade('BURNED');
      showToast(lang === 'TR' ? 'Süre doldu: kilitli tutar ve teminatlar hazineye aktarıldı.' : 'Expired: locked amount and bonds moved to treasury.', 'success');
    } catch (err) {
      console.error('burnExpired error:', err);
      const reason = getTxErrorMessage(err, lang === 'TR' ? 'Hazineye aktarım işlemi başarısız.' : 'Treasury transfer failed.');
      showToast(reason, 'error');
    } finally {
      setIsContractLoading(false);
    }
  };

  return {
    handleFileUpload,
    handleLocalReceiptSelect,
    handleReportPayment,
    handleProposeCancel,
    handleRevokeCancel,
    handleChargebackAck,
    handleRelease,
    handleChallenge,
    handlePingMaker,
    handleAutoRelease,
    handleBurnExpired,
    handleExpirePaymentWindow,
  };
};

// [TR] Metni bizim kurduğumuz, kullanıcıya aynen gösterilebilen hata.
const uiError = (text) => Object.assign(new Error(text), { isUiMessage: true });

export const buildProfileActions = ({
  lang = 'EN',
  isContractLoading,
  isRegisteringWallet,
  isWalletRegistered,
  payoutProfileDraft,
  requireSignedSessionForActiveWallet,
  authenticatedFetch,
  canonicalizePayoutProfileDraft,
  address = null,
  signMessageAsync,
  setPayoutAttested = null,
  registerWallet,
  showToast,
  setIsContractLoading,
  setIsRegisteringWallet,
  setIsWalletRegistered,
  setHasPayoutProfile = null,
  setPayoutRailDisabled = null,
  clearPayoutProfileDraft = null,
}) => {
  // [TR] confirmStatement(parsed) yalnız `true` dönerse imzalatılır; verilmezse hiçbir şey imzalanmaz.
  // [EN] Nothing is signed unless confirmStatement(parsed) resolves to exactly `true`.
  const handleUpdatePII = async (e, confirmStatement) => {
    e.preventDefault();
    if (isContractLoading) return;
    if (!requireSignedSessionForActiveWallet()) return;
    try {
      setIsContractLoading(true);
      const payoutProfile = canonicalizePayoutProfileDraft(payoutProfileDraft);
      // [TR] İmzalanacak metni sunucu kurar (normalizasyon burada kopyalanmaz); satıcı cüzdanıyla imzalar.
      // [EN] The server builds the statement so its normalization is not duplicated here.
      const messageRes = await authenticatedFetch(buildApiUrl('auth/profile/attestation-message'), {
        method: 'POST',
        body: JSON.stringify({ payoutProfile }),
      });
      const messageBody = await messageRes.json().catch(() => ({}));
      if (messageBody?.code === 'SESSION_WALLET_MISMATCH') return;
      if (!messageRes.ok) {
        throw uiError(messageBody?.error || (lang === 'TR' ? 'Güncelleme başarısız oldu.' : 'Update failed.'));
      }
      const { message } = messageBody;
      // [TR] Körlemesine imza yok: yalnız kendi cüzdanımıza ait beyan biçimindeki metin imzalatılır.
      // [EN] No blind signing: only a payout statement for the connected wallet reaches the wallet.
      const statement = parseAttestationMessage(message);
      if (!address || statement?.wallet !== String(address).toLowerCase()) {
        throw uiError(lang === 'TR' ? 'Sunucudan gelen imza metni beklenen biçimde değil; imzalanmadı.' : 'The statement from the server is not in the expected form; nothing was signed.');
      }
      // [TR] Satıcı, imzalayacağı metnin içeriğini cüzdan isteğinden önce okur (farklı IBAN fark edilsin).
      // [EN] The seller reads the statement's content before the wallet prompt, so a swapped IBAN is visible.
      if ((await confirmStatement?.(statement)) !== true) return;
      let signature;
      try {
        signature = await signMessageAsync({ message });
      } catch (signErr) {
        if (!isUserRejectedError(signErr)) throw signErr;
        showToast(lang === 'TR' ? 'İmza reddedildi; ödeme profili kaydedilmedi.' : 'Signature rejected; payout profile was not saved.', 'error');
        return;
      }
      const res = await authenticatedFetch(buildApiUrl('auth/profile'), {
        method: 'PUT',
        body: JSON.stringify({ payoutProfile, payout_attestation: { message, signature } }),
      });
      // [TR] Durum önce kontrol edilir, gövde güvenli okunur (JSON olmayan/boş yanıt akışı kırmaz).
      const readBody = async () => {
        try { return (await res.json()) || {}; } catch { return {}; }
      };
      if (res.status === 409) {
        const body = await readBody();
        // Oturum-cüzdan uyuşmazlığı authenticatedFetch tarafından zaten işlendi (çıkış + bildirim); yanıltıcı
        // "aktif trade" mesajı gösterme.
        if (body.code === 'SESSION_WALLET_MISMATCH') return;
        // [TR] Eşzamanlı yazım çakışması (başka oturum profili güncelledi) "aktif trade" değildir; ayrı mesaj.
        if (body.code === 'PROFILE_UPDATE_CONFLICT') {
          throw uiError(lang === 'TR' ? 'Profil başka bir oturumda güncellendi, lütfen yeniden deneyin.' : 'Your profile was updated elsewhere, please try again.');
        }
        throw uiError(lang === 'TR' ? 'Aktif trade varken ödeme profili oluşturulamaz ya da değiştirilemez.' : 'Payout profile cannot be created or changed during active trades.');
      }
      if (!res.ok) {
        const body = await readBody();
        throw uiError(body.error || (lang === 'TR' ? 'Güncelleme başarısız oldu.' : 'Update failed.'));
      }
      // [TR] Kayıt başarılı: kayıtlı profil artık var (emir oluşturma/doldurma kapısı açılır).
      if (typeof setHasPayoutProfile === 'function') setHasPayoutProfile(true);
      if (typeof setPayoutAttested === 'function') setPayoutAttested(true);
      showToast(lang === 'TR' ? 'Ödeme profili güncellendi.' : 'Payout profile updated.', 'success');
    } catch (err) {
      // [TR] Hata nesnesi imzalanan metni (düz PII) taşıyabilir: yalnız ad, kod ve kısa mesaj loglanır.
      // [EN] The error object may carry the signed statement (plain PII): log name, code and short message only.
      console.error('PII update error:', { name: err?.name, code: err?.code, shortMessage: err?.shortMessage });
      // [TR] Cüzdan/kütüphane hatasının mesaj gövdesi beyanı içerebilir: yalnız kendi metnimiz ya da shortMessage gösterilir.
      // [EN] A wallet error's message body may carry the statement: show only our own text or shortMessage.
      const fallback = lang === 'TR' ? 'Ödeme bilgisi kaydedilemedi.' : 'Payout info could not be saved.';
      showToast((err?.isUiMessage ? err.message : err?.shortMessage) || fallback, 'error');
    } finally {
      setIsContractLoading(false);
    }
  };

  const handleDeletePII = async () => {
    if (isContractLoading) return;
    if (!requireSignedSessionForActiveWallet()) return;
    try {
      setIsContractLoading(true);
      const res = await authenticatedFetch(buildApiUrl('auth/profile'), { method: 'DELETE' });
      const readBody = async () => {
        try { return (await res.json()) || {}; } catch { return {}; }
      };
      if (!res.ok) {
        const body = await readBody();
        if (res.status === 409) {
          // [TR] Oturum-cüzdan uyuşmazlığını authenticatedFetch işler; burada sessiz dönülür.
          if (body.code === 'SESSION_WALLET_MISMATCH') return;
          if (body.code === 'PROFILE_LOCKED_OPEN_ACTIVITY') {
            throw new Error(lang === 'TR'
              ? 'Açık işlem ya da emir varken ödeme profili silinemez. Önce emirlerinizi kapatın ve işlemlerinizi tamamlayın.'
              : 'Payout profile cannot be deleted while you have open trades or orders. Close your orders and complete your trades first.');
          }
          if (body.code === 'PROFILE_UPDATE_CONFLICT') {
            throw new Error(lang === 'TR' ? 'Profil başka bir oturumda güncellendi, lütfen yeniden deneyin.' : 'Your profile was updated elsewhere, please try again.');
          }
        }
        throw new Error(body.error || (lang === 'TR' ? 'Silme başarısız oldu.' : 'Delete failed.'));
      }
      if (typeof setHasPayoutProfile === 'function') setHasPayoutProfile(false);
      // [TR] Silinen profilin rail'i de yok; "rail kapalı" durumu ve formdaki eski değerler temizlenir.
      if (typeof setPayoutRailDisabled === 'function') setPayoutRailDisabled(false);
      if (typeof clearPayoutProfileDraft === 'function') clearPayoutProfileDraft();
      showToast(lang === 'TR' ? 'Ödeme profili silindi.' : 'Payout profile deleted.', 'success');
    } catch (err) {
      console.error('PII delete error:', err);
      showToast(err.message || (lang === 'TR' ? 'Profil silme başarısız.' : 'Profile deletion failed.'), 'error');
    } finally {
      setIsContractLoading(false);
    }
  };

  const handleRegisterWallet = async () => {
    if (isRegisteringWallet || isWalletRegistered) return;
    try {
      setIsRegisteringWallet(true);
      showToast(lang === 'TR' ? 'Cüzdan kaydediliyor... Cüzdanınızdan onaylayın.' : 'Registering wallet... Confirm in wallet.', 'info');
      await registerWallet();
      setIsWalletRegistered(true);
      showToast(lang === 'TR' ? `Cüzdan kaydedildi! ${WALLET_AGE_MIN_DAYS} gün sonra Taker olarak işlem başlatabilirsiniz.` : `Wallet registered! You can start as Taker after ${WALLET_AGE_MIN_DAYS} days.`, 'success');
    } catch (err) {
      console.error('handleRegisterWallet error:', err);
      const errorMessage = getTxErrorMessage(err, lang === 'TR' ? 'Kayıt başarısız.' : 'Registration failed.');
      if (err?.arafErrorName === 'AlreadyRegistered' || errorMessage.includes('AlreadyRegistered')) {
        setIsWalletRegistered(true);
        showToast(lang === 'TR' ? 'Cüzdan zaten kayıtlı.' : 'Wallet already registered.', 'info');
      } else if (isUserRejectedError(err)) {
        showToast(lang === 'TR' ? 'İşlem iptal edildi.' : 'Transaction cancelled.', 'error');
      } else if (RECEIPT_UNCERTAIN_NAMES.test(String(err?.name || ''))) {
        // [TR] Receipt beklerken zaman aşımı/RPC hatası: tx gönderildi, sonucu belirsiz (useArafContract pending kaydını
        //      aynı sınıflandırmayla saklar). "Başarısız" denmez; kayıt durumu setIsRegisteringWallet(false) ile yeniden okunur.
        showToast(lang === 'TR' ? 'İşlem gönderildi, zincirde doğrulanıyor.' : 'Transaction sent, verifying on-chain.', 'info');
      } else {
        showToast(errorMessage, 'error');
      }
    } finally {
      setIsRegisteringWallet(false);
    }
  };

  return { handleUpdatePII, handleDeletePII, handleRegisterWallet };
};

export const buildOrderActions = ({
  lang = 'EN',
  isContractLoading,
  isConnected = false,
  fillSellOrder,
  fillBuyOrder,
  createSellOrder,
  createBuyOrder,
  cancelSellOrder,
  cancelBuyOrder,
  showToast,
  setIsContractLoading,
  setOrders,
  setMyOrders,
  setConfirmDeleteId,
}) => ({
  handleDeleteOrder: async (order) => {
    if (order?.onchainId == null || isContractLoading) return;
    // [TR] İptal bir kontrat çıkışıdır: backend oturumu istenmez (sunucu yokken de çalışmalı); sahipliği kontrat
    //      msg.sender ile denetler. Yalnız bağlı cüzdan gerekir.
    // [EN] Cancel is a contract exit: no backend session required; the contract checks ownership via msg.sender.
    if (!isConnected) {
      showToast(lang === 'TR' ? 'Önce cüzdanınızı bağlayın.' : 'Connect your wallet first.', 'error');
      return;
    }
    try {
      setIsContractLoading(true);
      showToast(lang === 'TR' ? 'Order zincirde iptal ediliyor... Cüzdanınızdan onaylayın.' : 'Cancelling order on-chain... Confirm in wallet.', 'info');
      const normalizedSide = normalizeOrderSide(order?.side);
      if (normalizedSide === 'UNKNOWN') {
        throw new Error(lang === 'TR' ? 'Geçersiz order side. İptal işlemi durduruldu.' : 'Invalid order side. Cancel blocked.');
      }
      const { cancelFn } = resolveOrderActionFns(normalizedSide, { fillBuyOrder, fillSellOrder, createBuyOrder, createSellOrder, cancelBuyOrder, cancelSellOrder });
      await cancelFn(BigInt(order.onchainId));
      setOrders((prev) => removeOrderByOnchainId(prev, order.onchainId));
      setMyOrders((prev) => removeOrderByOnchainId(prev, order.onchainId));
      setConfirmDeleteId(null);
      showToast(lang === 'TR' ? 'Order iptal edildi.' : 'Order canceled.', 'success');
    } catch (err) {
      console.error('handleDeleteOrder error:', err);
      const errorMessage = getTxErrorMessage(err, lang === 'TR' ? 'Order iptal edilemedi.' : 'Failed to cancel order.');
      showTxError(showToast, err, errorMessage, lang, (lang === 'TR' ? 'İşlem iptal edildi.' : 'Transaction cancelled.'));
    } finally {
      setIsContractLoading(false);
    }
  },
});
