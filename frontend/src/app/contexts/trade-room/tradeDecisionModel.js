import { getTradeTerm, langKey, tx as t } from '../../copy';
import { deriveTradeTimeline } from './tradeTimeline';

const labels = {
  state: {
    LOCKED: { TR: 'Kilitli', EN: 'Locked' },
    PAID: { TR: 'Ödeme Bildirildi', EN: 'Payment Reported' },
    CHALLENGED: { TR: 'İtiraz Süreci', EN: 'Challenge Phase' },
    RESOLVED: { TR: 'Tamamlandı', EN: 'Completed' },
    CANCELED: { TR: 'İptal Edildi', EN: 'Canceled' },
    BURNED: { TR: 'Hazineye aktarıldı', EN: 'Sent to treasury' },
  },
  role: {
    taker: { TR: 'Alıcı', EN: 'Taker' },
    maker: { TR: 'Satıcı', EN: 'Maker' },
  },
};

const timerLabels = {
  paymentWindow: { TR: 'Ödeme süresi', EN: 'Payment window' },
  gracePeriod: { TR: getTradeTerm('gracePeriod', 'TR'), EN: getTradeTerm('gracePeriod', 'EN') },
  makerPing: { TR: 'Satıcı uyarı penceresi', EN: 'Maker ping window' },
  makerChallengePing: { TR: 'Alıcı uyarı penceresi', EN: 'Buyer ping window' },
  makerChallenge: { TR: 'İtiraz penceresi açılışı', EN: 'Challenge window opens' },
  makerChallengeDeadline: { TR: 'İtiraz için son süre', EN: 'Challenge deadline' },
  bleeding: { TR: getTradeTerm('bleedingEscrow', 'TR'), EN: getTradeTerm('bleedingEscrow', 'EN') },
  principalProtection: { TR: 'Ana para koruması', EN: 'Principal protection' },
};


const formatTimerValue = (timer, lang) => {
  if (!timer || typeof timer !== 'object') return null;
  if (timer.isFinished) return t(lang, 'Süre doldu', 'Elapsed');

  // [TR] Birimler dile göre: TR "1 g 22 sa 59 dk 57 sn", EN "1d 22h 59m 57s". Sayaç mantığı aynı.
  const units = langKey(lang) === 'TR' ? { d: ' g', h: ' sa', m: ' dk', s: ' sn' } : { d: 'd', h: 'h', m: 'm', s: 's' };
  const parts = [];
  if (Number.isFinite(Number(timer.days)) && Number(timer.days) > 0) parts.push(`${Number(timer.days)}${units.d}`);
  if (Number.isFinite(Number(timer.hours))) parts.push(`${String(Number(timer.hours)).padStart(2, '0')}${units.h}`);
  if (Number.isFinite(Number(timer.minutes))) parts.push(`${String(Number(timer.minutes)).padStart(2, '0')}${units.m}`);
  if (Number.isFinite(Number(timer.seconds))) parts.push(`${String(Number(timer.seconds)).padStart(2, '0')}${units.s}`);

  return parts.length ? parts.join(' ') : null;
};

// [TR] Her durumda yalnız o anda karar etkileyen sayaçlar gösterilir; diğerleri gürültüdür.
// [EN] Only timers that affect a decision in the current state/role are shown; the rest is noise.
const RELEVANT_TIMERS = {
  LOCKED: { taker: ['paymentWindow'], maker: ['paymentWindow'] },
  PAID: { taker: ['gracePeriod', 'makerPing'], maker: ['gracePeriod', 'makerChallengePing', 'makerChallenge', 'makerChallengeDeadline'] },
  CHALLENGED: { taker: ['bleeding', 'principalProtection'], maker: ['bleeding', 'principalProtection'] },
};

const buildTimerCards = (timers = {}, lang = 'EN', state = null, role = 'taker') => {
  if (!timers || typeof timers !== 'object') return [];
  const allowed = RELEVANT_TIMERS[state]?.[role] || null;
  return Object.entries(timers)
    .filter(([key]) => !allowed || allowed.includes(key))
    .map(([key, timer]) => {
      const summary = formatTimerValue(timer, lang);
      if (!summary) return null;
      return {
        key,
        label: timerLabels[key]?.[langKey(lang)] || key,
        summary,
        finished: Boolean(timer.isFinished),
      };
    })
    .filter(Boolean);
};

const MAKER_PING_RULE = (lang) => t(lang,
  'Ping bir iddiadır: 24 saatlik pencere içinde itiraz açmazsan ping düşer ve alıcı ödemeyi otomatik serbest bırakma yoluna geçebilir.',
  'A ping is a claim: if you do not open a challenge within the 24-hour window the ping lapses and the buyer may move to the auto-release path.');

const action = (type, key, label, description, extra = {}) => ({ type, key, label, description, ...extra });

const decisionCopy = {
  LOCKED: {
    taker: {
      headline: { TR: 'Ödeme kanıtı bekleniyor', EN: 'Payment proof is needed' },
      subheadline: { TR: 'Ödemeyi yapın, dekontu yükleyin ve bildirin.', EN: 'Pay, upload the receipt and report it.' },
      nowLabel: { TR: 'Şimdi', EN: 'Now' },
      nowDescription: { TR: 'Dekontu yükleyin ve ödeme bildirimi aksiyonunu kullanın. Frontend sizi yönlendirir; kontrat durumu belirler.', EN: 'Upload payment proof and use the report payment action. The frontend guides you; the contract state remains authoritative.' },
      nextLabel: { TR: 'Süre devam ederse', EN: 'If time continues' },
      nextDescription: { TR: 'Ödeme bildirilmezse işlem kilitli kalır ve mevcut süreler sonraki kontrat seçeneklerini belirler.', EN: 'If payment is not reported, the trade remains locked and the existing timers determine the next contract options.' },
    },
    maker: {
      headline: { TR: 'Alıcının ödeme bildirimi bekleniyor', EN: 'Waiting for the buyer to report payment' },
      subheadline: { TR: 'Fonlar kilitli; alıcının ödemesini bekleyin.', EN: 'Funds are locked; wait for the buyer to pay.' },
      nowLabel: { TR: 'Şimdi', EN: 'Now' },
      nowDescription: { TR: 'Ödeme bildirimi gelene kadar kontrat aksiyonu bekleme durumundadır.', EN: 'Contract actions remain in a waiting state until payment is reported.' },
      nextLabel: { TR: 'Süre devam ederse', EN: 'If time continues' },
      nextDescription: { TR: 'Ödeme bildirimi yapılırsa ödeme kontrolü aşamasına geçersiniz; yapılmazsa mevcut süreler sonraki seçenekleri belirler.', EN: 'If payment is reported, you move to payment review; otherwise existing timers determine the next options.' },
    },
  },
  PAID: {
    maker: {
      headline: { TR: 'Ödeme bildirildi; kontrol sizde', EN: 'Payment was reported; review it now' },
      subheadline: { TR: 'Hesabınızda tutarı ve gönderen adını kontrol edin.', EN: 'Check the amount and sender name in your account.' },
      nowLabel: { TR: 'Şimdi', EN: 'Now' },
      nowDescription: { TR: 'Ödemeyi doğruladıysanız fonları serbest bırakın. Ödeme yoksa mevcut itiraz akışını başlatabilirsiniz.', EN: 'If payment checks out, release the funds. If it did not arrive, you can start the existing challenge flow.' },
      nextLabel: { TR: 'Risk sürerse', EN: 'If risk continues' },
      nextDescription: { TR: 'Yanıt verilmezse zamanlayıcılar alıcının uyarı ve otomatik serbest bırakma yollarını etkileyebilir. Araf hakem değildir.', EN: 'If there is no response, timers may affect the buyer ping and auto-release paths. Araf is not an arbitrator.' },
    },
    taker: {
      headline: { TR: 'Ödeme bildirildi; satıcı onayı bekleniyor', EN: 'Payment reported; waiting for maker review' },
      subheadline: { TR: 'Satıcı ödemeyi doğrulayıp fonları gönderecek.', EN: 'The maker will verify and release the funds.' },
      nowLabel: { TR: 'Şimdi', EN: 'Now' },
      nowDescription: { TR: 'Kanıt ve işlem detaylarını hazır tutun. Gerekli süreler dolunca mevcut uyarı veya otomatik serbest bırakma seçenekleri kullanılabilir.', EN: 'Keep proof and trade details ready. When required timers expire, existing ping or auto-release options may become available.' },
      nextLabel: { TR: 'Süre devam ederse', EN: 'If time continues' },
      nextDescription: { TR: 'Satıcı pasif kalırsa zamanlayıcılar uyarı ve otomatik serbest bırakma yollarını belirler; frontend sadece bu yolları gösterir.', EN: 'If the maker remains inactive, timers determine the ping and auto-release paths; the frontend only presents those paths.' },
    },
  },
  CHALLENGED: {
    maker: {
      headline: { TR: 'İtiraz süreci başladı', EN: 'Challenge phase is active' },
      subheadline: { TR: 'Araf karar vermez; süre uzadıkça teminatlar erir. Uzlaşın veya onaylayın.', EN: 'Araf does not decide; bonds bleed over time. Settle or release.' },
      nowLabel: { TR: 'Şimdi', EN: 'Now' },
      nowDescription: { TR: 'Mevcut settlement kartındaki taraf aksiyonlarını takip edin. Kontrat ve taraf imzaları otoritedir.', EN: 'Follow party actions in the existing settlement card. The contract and party signatures remain authoritative.' },
      nextLabel: { TR: 'Süre / risk devam ederse', EN: 'If time or risk continues' },
      nextDescription: { TR: 'Uzlaşma olmazsa süre dolumu ve hazineye aktarım bilgileri mevcut panellerde kalır; Araf hakemlik yapmaz.', EN: 'If settlement does not happen, expiry and treasury transfer information remains in the existing panels; Araf does not arbitrate.' },
    },
    taker: {
      headline: { TR: 'İtiraz süreci başladı', EN: 'Challenge phase is active' },
      subheadline: { TR: 'Araf karar vermez; süre uzadıkça teminatlar erir. Uzlaşın veya onaylayın.', EN: 'Araf does not decide; bonds bleed over time. Settle or release.' },
      nowLabel: { TR: 'Şimdi', EN: 'Now' },
      nowDescription: { TR: 'Mevcut settlement kartındaki taraf aksiyonlarını takip edin. Kontrat ve taraf imzaları otoritedir.', EN: 'Follow party actions in the existing settlement card. The contract and party signatures remain authoritative.' },
      nextLabel: { TR: 'Süre / risk devam ederse', EN: 'If time or risk continues' },
      nextDescription: { TR: 'Uzlaşma olmazsa süre dolumu ve hazineye aktarım bilgileri mevcut panellerde kalır; Araf hakemlik yapmaz.', EN: 'If settlement does not happen, expiry and treasury transfer information remains in the existing panels; Araf does not arbitrate.' },
    },
  },
};

// [TR] Kapanmış işlemler: kontrat son sözü söyledi; odada yapılacak aksiyon yoktur.
// [EN] Closed trades: the contract has settled it; there is nothing left to do in the room.
const terminalCopy = {
  RESOLVED: { headline: { TR: 'İşlem tamamlandı', EN: 'Trade completed' }, subheadline: { TR: 'Fonlar kontrat tarafından dağıtıldı.', EN: 'Funds were distributed by the contract.' } },
  CANCELED: { headline: { TR: 'İşlem iptal edildi', EN: 'Trade canceled' }, subheadline: { TR: 'Kilit çözüldü; fonlar kontrat kurallarına göre iade edildi.', EN: 'The lock was released; funds were returned under contract rules.' } },
  BURNED: { headline: { TR: 'Hazineye aktarıldı', EN: 'Sent to treasury' }, subheadline: { TR: '240 saatlik süre dolduğu için kalan değer hazineye aktarıldı.', EN: 'The 240h window ran out, so the remaining value was sent to the treasury.' } },
};
export const TERMINAL_TRADE_STATES = Object.freeze(['RESOLVED', 'CANCELED', 'BURNED']);

const localizeDecisionCopy = (copy, lang) => ({
  headline: copy?.headline?.[langKey(lang)] || t(lang, 'İşlem durumu güncellendi', 'Trade status updated'),
  subheadline: copy?.subheadline?.[langKey(lang)] || t(lang, 'Mevcut işlem durumuna göre bir sonraki adımı izleyin.', 'Follow the next step for the current trade state.'),
  nowLabel: copy?.nowLabel?.[langKey(lang)] || t(lang, 'Şimdi', 'Now'),
  nowDescription: copy?.nowDescription?.[langKey(lang)] || t(lang, 'Frontend rehberlik eder; kontrat otoritedir.', 'The frontend guides you; the contract remains authoritative.'),
  nextLabel: copy?.nextLabel?.[langKey(lang)] || t(lang, 'Sonraki adım', 'Next'),
  nextDescription: copy?.nextDescription?.[langKey(lang)] || t(lang, 'Mevcut süreler ve kontrat kuralları sonraki seçenekleri belirler.', 'Existing timers and contract rules determine the next options.'),
});

const buildDecisionSummary = (state, role, lang) => localizeDecisionCopy(terminalCopy[state] || decisionCopy[state]?.[role] || decisionCopy[state]?.taker, lang);

export function buildTradeDecisionModel({
  trade,
  tradeState,
  userRole,
  paymentIpfsHash,
  timers,
  isConnected,
  isAuthenticated,
  isSupportedChain,
  isPaused,
  lang = 'EN',
  canBurnExpired = false,
  paymentWindowExpired = false,
  cancelStatus = null,
  nowMs = Date.now(),
  // [TR] P4 yedek oda: backend'e bağlı adımlar (dekont, uzlaşma) yerine gerçek çıkış yolları anlatılır.
  chainFallback = false,
}) {
  const normalizedState = String(tradeState || trade?.state || 'LOCKED').toUpperCase();
  const normalizedRole = String(userRole || 'taker').toLowerCase();

  const globalDisabledReasons = [];
  if (!isConnected) globalDisabledReasons.push(t(lang, 'Cüzdan bağlı değil.', 'Wallet not connected.'));
  if (!isAuthenticated) globalDisabledReasons.push(t(lang, 'Oturum doğrulanmamış.', 'Session is not authenticated.'));
  if (!isSupportedChain) globalDisabledReasons.push(t(lang, 'Desteklenmeyen ağ.', 'Unsupported network.'));
  // [TR] F2-04: Zincirden okunamayan işlemin korunan (eski) kaydı: zincire yazan aksiyonlar arayüzde kapalı.
  //      Karar kontrattadır; bu yalnız eski bilgiyle yanlış aksiyonu önleyen kapıdır.
  // [EN] F2-04: kept (stale) record of a trade whose chain read failed: on-chain actions are disabled in the UI only.
  if (trade?.stale === true) globalDisabledReasons.push(t(lang,
    'İşlem bilgisi zincirden yenilenemedi (eski olabilir); yenilenene kadar işlem yapılamaz.',
    'Trade data could not be refreshed from the chain (it may be outdated); actions are disabled until it refreshes.'));
  // [TR] F3-01: Kontratta yalnız createSellOrder/fillSellOrder/createBuyOrder/fillBuyOrder whenNotPaused'tır.
  //      Pause'da release/ping/itiraz/iptal/yakım kapanmaz; bu yüzden isPaused kapı nedeni değil, yalnız bilgidir.
  // [EN] F3-01: only order create/fill are whenNotPaused on-chain. Exit actions stay open during a pause, so
  //      isPaused is an informational notice here, not a disabled reason.

  const primaryDisabledReasons = [...globalDisabledReasons];

  let primaryAction = action('waiting', 'waiting', t(lang, 'Bekle', 'Wait'), t(lang, 'Bir sonraki kontrat aksiyonu mevcut durum tarafından belirlenir.', 'Next contract action is determined by the current state.'));
  let secondaryActions = [];
  const guidance = [];
  const { flags, timers: derivedTimers } = deriveTradeTimeline(trade || {}, { state: normalizedState, now: nowMs });
  // [TR] Maker'ın itiraz penceresi şu an açık mı (T+24s <= şimdi < T+48s)?
  // [EN] Is the maker's challenge window open right now?
  const makerWindowOpen = normalizedState === 'PAID' && normalizedRole === 'maker' && flags.canMakerChallenge;
  const makerWindowDeadline = makerWindowOpen
    ? formatTimerValue(derivedTimers.makerChallengeDeadline, lang)
    : null;

  if (normalizedState === 'LOCKED' && normalizedRole === 'taker') {
    primaryAction = action(
      'contract',
      'report_payment',
      t(lang, 'Ödemeyi Bildir', 'Report Payment'),
      null,
      {
        requiresPaymentProof: !paymentIpfsHash,
      },
    );
    // [TR] Yedek mod + kontratta yaşayan (onchainId'li) LOCKED işlem + taker: ödeme bildirimi açılır; dekont cihazda
    //      özetlenir (localReceiptHash.js). Bu yalnız ipucudur; süre ve durum kararı reportPayment'ta kontrattadır.
    // [EN] Backup mode + live on-chain LOCKED trade + taker: reporting opens with a device-side digest (hint only).
    const hasOnchainId = trade?.onchainId !== null && trade?.onchainId !== undefined && trade?.onchainId !== '';
    const localReportOpen = chainFallback && hasOnchainId && !paymentWindowExpired;
    if (localReportOpen) {
      if (!paymentIpfsHash) primaryDisabledReasons.push(t(lang, 'Dekont dosyası seçin (cihazda özetlenir).', 'Select the receipt file (hashed on this device).'));
    } else if (chainFallback) primaryDisabledReasons.push(t(lang,
      'Sunucuya ulaşılamadığı için ödeme bildirilemiyor (dekont sunucuya yüklenir). Ödeme penceresi dolmadan sunucu dönmezse: ödeme yaptıysanız karşı tarafla karşılıklı iptali birlikte onaylayın.',
      'Payment cannot be reported while the server is unreachable (the receipt is uploaded to the server). If the server does not return before the payment window ends and you have paid, agree on a mutual cancel with the counterparty.'));
    else if (!paymentIpfsHash) primaryDisabledReasons.push(t(lang, 'Dekont gerekli.', 'Payment proof is required.'));
  }

  if (normalizedState === 'LOCKED' && normalizedRole === 'maker') {
    primaryAction = action('waiting', 'waiting_payment_notification', t(lang, 'Ödeme bekleniyor', 'Waiting for payment'), null);
  }

  if (normalizedState === 'PAID' && normalizedRole === 'maker') {
    primaryAction = action('contract', 'release_funds', t(lang, 'Ödemeyi Onayla', 'Release Funds'), trade?.pingedAt
      ? t(lang, 'Alıcı sizi uyardı: 24 saat içinde onaylamazsanız alıcı fonları otomatik serbest bırakabilir.', 'The taker pinged you: if you do not release within 24h, the taker can auto-release.')
      : null);
    // [TR] Aynı buton iki kontrat adımıdır: önce pingTakerForChallenge, 24 saat sonra (ve 48. saatten önce) challengeTrade.
    const makerPinged = Boolean(trade?.challengePingedAt);
    secondaryActions = [action('contract', 'start_challenge', makerPinged
      ? t(lang, 'İtiraz Başlat', 'Open Challenge')
      : t(lang, 'Ödeme Gelmedi — Alıcıyı Uyar', 'Payment Not Received — Ping Taker'), null)];
    // [TR] F3-07: Taker ping attıysa maker ping atamaz (ConflictingPingPath); doğru rehber "24 saat içinde serbest bırakın"dır.
    // [EN] F3-07: once the taker pinged, the maker cannot ping (ConflictingPingPath); the right hint is "release within 24h".
    if (flags.takerPinged) guidance.push(t(lang,
      'Alıcı sizi uyardı: ödemeyi kontrol edip 24 saat içinde serbest bırakın; aksi halde alıcı fonları otomatik serbest bırakabilir.',
      'The buyer pinged you: check the payment and release within 24 hours, otherwise the buyer can auto-release the funds.'));
    else if (!makerPinged) guidance.push(MAKER_PING_RULE(lang));
    else if (makerWindowOpen) guidance.push(t(lang,
      `Şu an itiraz açabilirsin — son süre: ${makerWindowDeadline}`,
      `You can open a challenge right now — deadline: ${makerWindowDeadline}`));
    else if (flags.pingLapsed) guidance.push(t(lang, 'İtiraz süresi doldu: ping düştü; alıcı artık sizi uyarıp otomatik serbest bırakma yoluna geçebilir. Ödeme geldiyse fonları serbest bırakın.', 'The challenge window closed: your ping lapsed; the taker can now ping you and move to auto-release. Release the funds if the payment arrived.'));
    else {
      // [TR] F3-07: Ping atıldı, T+24s dolmadı: itiraz penceresi henüz kapalı (kontrat: ResponseWindowActive).
      //      Mevcut test beklentisi (guidance[0] genel kural) korunur; bekleme süresi ek satır olarak eklenir.
      guidance.push(MAKER_PING_RULE(lang));
      const opensIn = formatTimerValue(derivedTimers.makerChallenge, lang);
      guidance.push(opensIn
        ? t(lang, `Ping gönderildi: itiraz penceresi ping + 24 saatte açılır (kalan: ${opensIn}).`, `Ping sent: the challenge window opens 24 hours after the ping (remaining: ${opensIn}).`)
        : t(lang, 'Ping gönderildi: itiraz penceresi ping + 24 saatte açılır.', 'Ping sent: the challenge window opens 24 hours after the ping.'));
    }
  }

  if (normalizedState === 'PAID' && normalizedRole === 'taker') {
    const makerPinged = Boolean(trade?.challengePingedAt);
    primaryAction = action('waiting', 'waiting_for_maker', t(lang, 'Satıcı Bekleniyor', 'Waiting for Maker'), makerPinged && !flags.pingLapsed
      ? t(lang, 'Satıcı ödemenin gelmediğini bildirdi; 24. ile 48. saat arasında itiraz açabilir. Ödeme kanıtınızı kontrol edin veya iptal teklif edin.', 'The maker reported the payment as missing and can open a challenge between hour 24 and hour 48. Check your proof or propose a cancel.')
      : null);
    // [TR] Ping geçerliyken taker uyarı yolu kapalıdır; ping düşünce (T+48s) pingMaker açılır.
    //      Uyarı öncesi yalnız "Satıcıyı Uyar", sonrası yalnız "Otomatik Serbest Bırak" anlamlıdır.
    secondaryActions = [trade?.pingedAt
      ? action('conditional', 'auto_release', t(lang, 'Otomatik Serbest Bırak', 'Auto-Release Funds'), null)
      : action('conditional', 'ping_maker', t(lang, 'Satıcıyı Uyar', 'Ping Maker'), flags.pingLapsed
        ? t(lang, 'Satıcının itiraz süresi doldu — artık satıcıyı uyarabilirsin.', 'The maker\'s challenge window has passed — you can now ping the maker.')
        : null)];
    if (flags.pingLapsed) guidance.push(t(lang, 'Satıcının itiraz süresi doldu — artık satıcıyı uyarabilirsin.', 'The maker\'s challenge window has passed — you can now ping the maker.'));
    else if (makerPinged) guidance.push(t(lang, 'Satıcının ping\'i geçerli olduğu sürece uyarı yolu kapalıdır. Satıcı 48. saate kadar itiraz açmazsa ping düşer ve yol açılır.', 'While the maker\'s ping is valid the ping path is closed. If the maker does not challenge by hour 48 the ping lapses and the path opens.'));
  }

  if (normalizedState === 'CHALLENGED') {
    // [TR] Maker itiraz sonrası da her an serbest bırakabilir; taker'ın yolu uzlaşma kartıdır.
    // [EN] The maker can still release at any time; the taker's path is the settlement card.
    primaryAction = normalizedRole === 'maker'
      ? action('contract', 'release_funds', t(lang, 'Ödemeyi Onayla', 'Release Funds'), t(lang,
        'Ödemeyi onaylarsanız itirazınızdan vazgeçmiş olursunuz: işlem "itirazlı serbest bırakma" olarak kapanır ve itibar kaydınıza işlenir. Göndermeden önce onay penceresi açılır.',
        'Releasing abandons your challenge: the trade closes as a disputed release and is recorded in your reputation. A confirmation step opens before anything is sent.'))
      : chainFallback
        ? action('waiting', 'chain_fallback_exits', t(lang, 'Uzlaşma teklifleri şu an gösterilemiyor', 'Settlement offers cannot be shown right now'), t(lang,
          'Sunucuya ulaşılamıyor. Kontrattaki çıkışlar açık: karşılıklı iptal teklif edebilirsiniz; satıcı her an serbest bırakabilir; 240 saatlik süre dolunca kalanın hazineye aktarımını herkes tetikleyebilir.',
          'The server is unreachable. Contract exits remain open: you can propose a mutual cancel; the maker can release at any time; after 240 hours anyone can send the rest to the treasury.'))
        : action('settlement', 'settlement_guidance', t(lang, 'Uzlaşma teklifi', 'Settlement offer'), t(lang, 'Aşağıdaki uzlaşma kartından teklif verin veya yanıtlayın.', 'Propose or answer in the settlement card below.'));
  }

  if (normalizedState === 'LOCKED' && paymentWindowExpired) {
    // [TR] Kontrat: süre dolunca iki taraf da kilidi çözebilir; alıcı teminatından küçük ceza kesilir ve
    //      alıcıya negatif sinyal yazılır. Taker ödeme bildirimi hâlâ mümkündür ama satıcıyla yarışır.
    if (normalizedRole === 'taker') {
      // [TR] K10: süre dolduktan sonra ödeme bildirilemez (PaymentWindowClosed); birincil buton kapanır.
      primaryAction = action('waiting', 'payment_window_closed', t(lang, 'Süre doldu', 'Time expired'),
        t(lang, '48 saatlik ödeme süresi doldu: ödeme artık bildirilemez, satıcı işlemi her an iptal edebilir. Ödediyseniz satıcıyla iptali birlikte onaylayın.', 'The 48h payment window has passed: payment can no longer be reported and the maker can unwind the trade at any time. If you paid, agree on a mutual cancel with the maker.'));
      // [TR] F3-06: Süre dolunca "Dekont gerekli"/yedek mod gerekçesi anlamsızdır; yalnız genel kapı nedenleri kalır.
      // [EN] F3-06: once the window closed, the proof/fallback reasons are moot; only global gate reasons remain.
      primaryDisabledReasons.length = 0;
      primaryDisabledReasons.push(...globalDisabledReasons);
      secondaryActions.push(action('contract', 'expire_payment_window', t(lang, 'Ödemedim — kilidi çöz (teminattan ceza)', 'I did not pay — unlock (bond penalty)'), null));
    } else {
      primaryAction = action('contract', 'expire_payment_window', t(lang, 'Kilidi Çöz (48 saat doldu)', 'Unlock (48h passed)'), t(lang, 'Alıcı süresinde ödeme bildirmedi. Kilidi çözerseniz fonlarınız ve teminatınız iade edilir.', 'The taker did not report payment in time. Unlocking returns your funds and bond.'));
    }
  }


  // [TR] İptal teklifi zaten varsa tekrar teklif butonu gösterilmez; yanıt iptal kartındadır.
  if (['LOCKED', 'PAID', 'CHALLENGED'].includes(normalizedState) && !cancelStatus) {
    secondaryActions.push(action('contract', 'propose_cancel', t(lang, 'İptal Teklif Et', 'Propose Cancel'), t(lang, 'Karşılıklı iptal için mevcut iptal teklif akışını kullanın.', 'Use the existing cancel proposal flow for mutual cancellation.')));
  }

  if (normalizedState === 'CHALLENGED' && canBurnExpired) {
    secondaryActions.push(action('contract', 'burn_expired', t(lang, 'Süresi doldu: hazineye aktar', 'Expired: send to treasury'), t(lang, '10 günlük süre dolduysa kalan her şeyi hazineye aktarabilirsiniz.', 'If the 10-day deadline has passed, you can send everything left to the treasury.')));
  }

  if (TERMINAL_TRADE_STATES.includes(normalizedState)) {
    // Headline already states the outcome; the panel only carries the next-step buttons.
    primaryAction = action('info', 'trade_closed', '', null);
    secondaryActions = [];
    primaryDisabledReasons.length = 0;
  }

  if (isPaused && !TERMINAL_TRADE_STATES.includes(normalizedState)) {
    guidance.push(t(lang,
      'Sistem bakım modunda: yeni işlem açılamaz, mevcut işlemler kapanabilir.',
      'System is paused: new trades cannot be opened, existing trades can still be closed.'));
  }

  const decisionSummary = buildDecisionSummary(normalizedState, normalizedRole, lang);

  return {
    ...decisionSummary,
    decisionSummary,
    stateLabel: labels.state[normalizedState]?.[langKey(lang)] || normalizedState,
    roleLabel: labels.role[normalizedRole]?.[langKey(lang)] || normalizedRole,
    primaryAction,
    secondaryActions,
    disabledReasons: primaryDisabledReasons,
    globalDisabledReasons,
    timerCards: TERMINAL_TRADE_STATES.includes(normalizedState) ? [] : buildTimerCards(timers, lang, normalizedState, normalizedRole)
      // [TR] Pencere açıkken "açılış" kartı geçmişi gösterir; gizlenir, son süre kartı kalır.
      .filter((card) => !(makerWindowOpen && card.key === 'makerChallenge')),
    guidance,
    makerChallengeWindow: { open: makerWindowOpen, deadline: makerWindowDeadline },
    riskCopy: {
      chargeback: t(lang, 'Chargeback riski kullanıcı sorumluluğundadır.', 'Chargeback risk remains user responsibility.'),
      settlement: t(lang, 'Settlement sonucu kontrat kurallarıyla belirlenir.', 'Settlement outcomes are governed by contract rules.'),
    },
    technicalDetails: {
      tradeId: trade?.id ?? null,
      onchainId: trade?.onchainId ?? null,
      tradeState: normalizedState,
      userRole: normalizedRole,
    },
  };
}

export default buildTradeDecisionModel;
