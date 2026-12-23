import React from 'react';
import { EyeOff, LoaderCircle, ShieldAlert, TriangleAlert, X } from 'lucide-react';
import { WALLET_AGE_MIN_DAYS } from '../walletAge';
import { tx as t } from '../copy';
import { isTestnetBuild } from '../chainPolicy';
import { getExpectedChain, switchChainLabel } from '../switchNetwork';
import { isCriticalStatus, useStatusDismissals } from './statusDismissal';
import { ENV_ERROR_CODES, envError, envErrorMessage } from '../envErrorCodes';
import { useInfraHealth } from '../infraHealth';
import { safeStorage } from '../safeStorage';

const TREASURY_NOTICE_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
const treasuryDismissKey = (txHash) => `araf_treasury_dismissed:${txHash}`;


const supportedChainNames = (supportedChains) => Object.values(supportedChains || {})
  .filter(Boolean)
  .join(' / ');

export const resolveSystemStatuses = ({
  envErrors = [],
  isPaused = false,
  isConnected = false,
  isAuthenticated = false,
  authChecked = false,
  isSupportedChain = true,
  supportedChains = {},
  isWalletRegistered = null,
  isRegisteringWallet = false,
  isSwitchingChain = false,
  sybilStatus = null,
  walletAgeRemainingDays = null,
  activeTrade = null,
  ordersFeedError = false,
  chainId = null,
  deploymentChainId = null,
  backendUnreachable = false,
  rpcUnreachable = false,
  serviceDegraded = false,
  configStale = false,
  escrowMismatch = false,
  escrowMismatchReason = null,
  treasuryChanges = [],
  lang = 'EN',
}) => {
  const statuses = [];

  if (Array.isArray(envErrors) && envErrors.length > 0) {
    statuses.push({
      key: 'env_error',
      tone: 'danger',
      title: t(lang, 'Sistem yapılandırma uyarısı', 'System Configuration Warning'),
      message: t(
        lang,
        'Bazı sistem ayarları doğrulanamadı. İşlem öncesi teknik durumu kontrol edin.',
        'Some system settings could not be validated. Review technical status before proceeding.',
      ),
      details: envErrors,
    });
  }

  if (isConnected && isSupportedChain === false) {
    const names = supportedChainNames(supportedChains);
    statuses.push({
      key: 'unsupported_chain',
      tone: 'danger',
      title: t(lang, 'Desteklenmeyen ağ', 'Unsupported Network'),
      message: names
        ? t(lang, `Yanlış Ağ! Lütfen ${names} ağına geçin.`, `Wrong Network! Please switch to ${names}.`)
        : t(lang, 'Lütfen desteklenen ağa geçin.', 'Please switch to a supported network.'),
      action: 'switch_chain',
      isActionLoading: isSwitchingChain,
    });
  }

  // [TR] Backend farklı bir zincir bildiriyorsa yalnız bilgi verilir: işlemler cüzdanın (desteklenen) ağındaki kontrata gider.
  // [EN] A differing backend chain is informational only: actions go to the contract on the wallet's supported chain.
  if (isConnected && isSupportedChain !== false && Number(deploymentChainId) > 0 && Number(chainId) > 0
    && Number(deploymentChainId) !== Number(chainId)) {
    statuses.push({
      key: 'backend_chain_notice',
      tone: 'info',
      title: t(lang, 'Sunucu farklı bir ağ bildiriyor', 'The server reports a different network'),
      message: t(
        lang,
        `Sunucu farklı bir ağ bildiriyor (Chain ID ${deploymentChainId}). İşlemler yine bu sitenin kontratına (Chain ID ${chainId}) gider; emin değilseniz devam etmeyin.`,
        `The server reports a different network (Chain ID ${deploymentChainId}). Transactions still go to this site's contract (Chain ID ${chainId}); do not continue if unsure.`,
      ),
      signature: Number(deploymentChainId),
      // [TR] Uyarının gövdesi mobilde de görünür. [EN] The warning body shows on mobile too.
      showOnMobile: true,
    });
  }

  if (isPaused) {
    statuses.push({
      key: 'paused',
      tone: 'danger',
      title: t(lang, 'Protokol bakım modunda', 'Protocol in Maintenance'),
      message: t(lang, 'Sistem şu an bakım modundadır. Yeni işlem açılamaz.', 'System is currently in maintenance mode. New trades cannot be opened.'),
    });
  }

  if (isConnected && isWalletRegistered === false) {
    statuses.push({
      key: 'wallet_unregistered',
      tone: 'warning',
      title: t(lang, 'Cüzdan on-chain kayıtlı değil', 'Wallet Not Registered'),
      message: t(lang, `Anti-Sybil ${WALLET_AGE_MIN_DAYS} gün kontrolü için cüzdanınızı kaydedin.`, `Register your wallet for the ${WALLET_AGE_MIN_DAYS}-day Anti-Sybil check.`),
      action: 'register_wallet',
      isActionLoading: isRegisteringWallet,
    });
  }

  if (isConnected && isWalletRegistered === true && sybilStatus?.aged === false) {
    statuses.push({
      key: 'wallet_age_pending',
      tone: 'warning',
      title: t(lang, 'Cüzdan yaşı bekleniyor', 'Wallet Age Pending'),
      message: t(
        lang,
        `Cüzdan kayıtlı ancak ${WALLET_AGE_MIN_DAYS} günlük yaş şartı henüz dolmadı. Kalan süre: ~${walletAgeRemainingDays ?? '?'} gün.`,
        `Wallet is registered but the ${WALLET_AGE_MIN_DAYS}-day age requirement is not met yet. Remaining: ~${walletAgeRemainingDays ?? '?'} day(s).`,
      ),
    });
  }

  if (authChecked && isConnected && !isAuthenticated) {
    statuses.push({
      key: 'auth_required',
      tone: 'warning',
      title: t(lang, 'Oturum doğrulaması gerekli', 'Session Verification Required'),
      message: t(lang, 'Korunan bölümler için yeniden giriş yapın.', 'Sign in again to access protected areas.'),
    });
  }

  if (activeTrade?._pendingBackendSync) {
    statuses.push({
      key: 'pending_backend_sync',
      tone: 'info',
      title: t(lang, 'İşlem senkronizasyonu bekleniyor', 'Trade Sync Pending'),
      message: t(lang, 'İşlem zincire yazıldı; backend kaydı hazırlanıyor.', 'Trade is on-chain; backend record is being prepared.'),
      // [TR] Kapatma imzası: başka bir işlemin senkron uyarısı yeniden görünür. [EN] Dismiss signature: per trade.
      signature: activeTrade.onchainId ?? activeTrade.id ?? null,
    });
  }

  // [TR] Backend escrow kaydı uyumsuz (503 ESCROW_MISMATCH): KAPATILAMAZ. Açık işlemler kontratta güvende; çıkış eylemleri kapalı değil.
  if (escrowMismatch) {
    const rotating = escrowMismatchReason === 'rotating';
    statuses.push({
      key: 'backend_escrow_mismatch',
      tone: 'danger',
      title: rotating
        ? t(lang, 'Sistem bakımda: kontrat geçişi', 'System under maintenance: contract migration')
        : t(lang, 'Sunucu bu kontrata hizmet vermiyor', 'The server is not serving this contract'),
      message: t(
        lang,
        'Yeni işlem açılamaz. Açık işlemleriniz kontratta güvende; çıkış işlemleri kontrata doğrudan gider.',
        'New trades cannot be opened. Your open trades are safe on the contract; exit actions go directly to the contract.',
      ),
      details: [envError(ENV_ERROR_CODES.BACKEND_ESCROW_MISMATCH, `Backend escrow registry mismatch (503 ESCROW_MISMATCH, reason: ${escrowMismatchReason || 'unknown'})`)],
    });
  }

  if (backendUnreachable && !escrowMismatch) {
    statuses.push({
      key: 'backend_unreachable',
      tone: 'warning',
      title: t(lang, 'Sunucuya ulaşılamıyor', 'Server unreachable'),
      message: t(lang, 'Pazar verileri ve oturum doğrulaması şu an alınamıyor. Yeni işlem başlatma kapalı; bağlantı gelince otomatik toparlanacak.', 'Market data and session checks are unavailable. New trades are disabled; the page will recover automatically.'),
      details: [envError(ENV_ERROR_CODES.BACKEND_UNREACHABLE, 'Backend API unreachable / timed out / 5xx')],
    });
  }

  // [TR] Kısıtlı mod: backend ayakta ama bazı uçlar kapalı. Tam erişilemezlik bandı varsa o yeterlidir.
  if (serviceDegraded && !backendUnreachable && !escrowMismatch) {
    statuses.push({
      key: 'service_degraded',
      tone: 'info',
      title: t(lang, 'Sistem kısıtlı modda', 'System in restricted mode'),
      message: t(
        lang,
        'Sistem kısıtlı modda: bazı işlemler (ödeme bilgisi, dekont, işlem odası) geçici olarak kapalı. Yeni işlem açma geçici olarak kapalı. Mevcut işlemleriniz zincirde güvende.',
        'System is in restricted mode: some actions (payment details, receipts, trade room) are temporarily unavailable. Opening new trades is temporarily disabled. Your existing trades are safe on-chain.',
      ),
      details: [envError(ENV_ERROR_CODES.SERVICE_DEGRADED, 'Backend restricted mode (503 SERVICE_DEGRADED)')],
    });
  }

  if (configStale) {
    statuses.push({
      key: 'config_stale',
      tone: 'info',
      title: t(lang, 'Protokol ayarları güncel olmayabilir', 'Protocol settings may be stale'),
      message: t(
        lang,
        'Protokol ayarları son bilinen değerlerden gösteriliyor; güncel olmayabilir.',
        'Protocol settings are shown from last known values and may be out of date.',
      ),
    });
  }

  if (rpcUnreachable) {
    statuses.push({
      key: 'rpc_unreachable',
      tone: 'warning',
      title: t(lang, 'Blokzincir (RPC) erişilemiyor', 'Blockchain (RPC) unreachable'),
      message: t(lang, 'Zincir verisi okunamıyor; değerler "bilinmiyor" gösterilir ve yeni işlem başlatma kapalıdır. Otomatik yeniden denenecek.', 'On-chain data cannot be read; values show as unknown and new trades are disabled. Retrying automatically.'),
      details: [envError(ENV_ERROR_CODES.RPC_UNREACHABLE, 'Chain RPC read failed')],
    });
  }

  if (ordersFeedError && !backendUnreachable && !escrowMismatch) {
    statuses.push({
      key: 'orders_feed_unavailable',
      tone: 'warning',
      title: t(lang, 'Pazar verisi alınamıyor', 'Market data unavailable'),
      message: t(lang, 'Sunucuya ulaşılamadı; emir listesi güncel olmayabilir. Otomatik olarak yeniden denenecek.', 'The server could not be reached; the order list may be stale. Retrying automatically.'),
    });
  }

  // [TR] Son 14 gündeki en yeni hazine değişikliği (liste en yeni önce). Kapatma kalıcıdır (tx hash başına).
  const treasury = (Array.isArray(treasuryChanges) ? treasuryChanges : [])
    .find((c) => c?.txHash && Date.now() - Date.parse(c.at) <= TREASURY_NOTICE_WINDOW_MS);
  if (treasury) {
    const date = new Date(treasury.at).toLocaleDateString(lang === 'TR' ? 'tr-TR' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
    const address = `${String(treasury.newTreasury).slice(0, 6)}…${String(treasury.newTreasury).slice(-4)}`;
    statuses.push({
      key: 'treasury_changed',
      tone: 'warning',
      title: t(lang, 'Hazine adresi değişti', 'Treasury address changed'),
      message: t(
        lang,
        `Protokol hazine adresi ${date} tarihinde değişti (${address}). Ayrıntı: işlem kaydı.`,
        `The protocol treasury address changed on ${date} (${address}). Details: transaction record.`,
      ),
      details: [`tx: ${treasury.txHash}`],
      persistKey: treasury.txHash,
      showOnMobile: true,
    });
  }

  return statuses;
};

const toneClass = (tone) => {
  if (tone === 'danger') return 'bg-danger/10 border-danger/40 text-textPrimary';
  if (tone === 'warning') return 'bg-warning/10 border-warning/40 text-textPrimary';
  return 'bg-surface border-borderSubtle text-textPrimary';
};

// [TR] Kapat düğmesinin üzerine gelme/odak rengi bant tonuna göre. [EN] Dismiss hover/focus colour follows the tone.
const dismissToneClass = (tone) => {
  if (tone === 'danger') return 'hover:bg-danger/15 focus-visible:ring-brand';
  if (tone === 'warning') return 'hover:bg-warning/15 focus-visible:ring-brand';
  return 'hover:bg-elevated focus-visible:ring-brand';
};

export const SystemStatusBar = ({
  backendUnreachable: backendUnreachableProp,
  rpcUnreachable: rpcUnreachableProp,
  serviceDegraded: serviceDegradedProp,
  configStale: configStaleProp,
  escrowMismatch: escrowMismatchProp,
  escrowMismatchReason: escrowMismatchReasonProp,
  envErrors = [],
  isPaused = false,
  isConnected = false,
  isAuthenticated = false,
  authChecked = false,
  chainId = null,
  isSupportedChain = true,
  supportedChains = {},
  isWalletRegistered = null,
  isRegisteringWallet = false,
  onRegisterWallet = null,
  isSwitchingChain = false,
  onSwitchChain = null,
  sybilStatus = null,
  walletAgeRemainingDays = null,
  activeTrade = null,
  ordersFeedError = false,
  deploymentChainId = null,
  treasuryChanges = [],
  lang = 'EN',
  children = null,
  isTestnet = isTestnetBuild(),
}) => {
  const infra = useInfraHealth();
  const backendUnreachable = backendUnreachableProp ?? infra.backend;
  const rpcUnreachable = rpcUnreachableProp ?? infra.rpc;
  const serviceDegraded = serviceDegradedProp ?? infra.degraded;
  const configStale = configStaleProp ?? infra.configStale;
  const escrowMismatch = escrowMismatchProp ?? infra.escrowMismatch;
  const escrowMismatchReason = escrowMismatchReasonProp ?? infra.escrowMismatchReason;
  const statuses = resolveSystemStatuses({
    escrowMismatch,
    escrowMismatchReason,
    backendUnreachable,
    rpcUnreachable,
    serviceDegraded,
    configStale,
    envErrors,
    isPaused,
    isConnected,
    isAuthenticated,
    authChecked,
    chainId,
    deploymentChainId,
    isSupportedChain,
    supportedChains,
    isWalletRegistered,
    isRegisteringWallet,
    isSwitchingChain,
    sybilStatus,
    walletAgeRemainingDays,
    activeTrade,
    ordersFeedError,
    treasuryChanges,
    lang,
  });
  const [dismissedTx, setDismissedTx] = React.useState(null);
  const shownStatuses = statuses.filter((s) => !s.persistKey
    || (s.persistKey !== dismissedTx && !safeStorage.get(treasuryDismissKey(s.persistKey))));
  const dismissPersisted = (status) => {
    safeStorage.set(treasuryDismissKey(status.persistKey), '1');
    setDismissedTx(status.persistKey);
  };

  return (
    <SystemStatusBarView
      statuses={shownStatuses}
      onDismissPersisted={dismissPersisted}
      isTestnet={isTestnet}
      isRegisteringWallet={isRegisteringWallet}
      onRegisterWallet={onRegisterWallet}
      isSwitchingChain={isSwitchingChain}
      onSwitchChain={onSwitchChain}
      lang={lang}
    >
      {children}
    </SystemStatusBarView>
  );
};

const SystemStatusBarView = ({ statuses, onDismissPersisted, isTestnet, isRegisteringWallet, onRegisterWallet, isSwitchingChain, onSwitchChain, lang, children }) => {
  const { isDismissed, dismiss, restore, forget } = useStatusDismissals();
  const sectionRef = React.useRef(null);
  const pendingFocusRef = React.useRef(null);
  const prevKeysRef = React.useRef(null);

  // [TR] Bir uyarı listeden çıkınca kapatma kaydı silinir: koşul sonradan yeniden oluşursa (oturum düştü, akış
  //      yine koptu…) uyarı tekrar görünür. İlk çizimde silme yapılmaz; yeniden yüklemede uyarı henüz
  //      üretilmemiş olabilir (ör. akış isteği sürüyor) ve bu "listeden çıkma" sayılmaz.
  // [EN] When a warning leaves the list its dismissal is dropped, so a later recurrence shows it again.
  //      Not on first render: after a reload a warning may simply not be produced yet.
  const keySignature = statuses.map((s) => s.key).join('|');
  React.useEffect(() => {
    const current = keySignature ? keySignature.split('|') : [];
    const prev = prevKeysRef.current;
    prevKeysRef.current = current;
    if (!prev) return;
    const gone = prev.filter((k) => !current.includes(k));
    if (gone.length > 0) forget(gone);
  }, [keySignature, forget]);

  const visible = statuses.filter((s) => !isDismissed(s));
  const hidden = statuses.filter((s) => isDismissed(s));

  // [TR] Kapatınca odak kaybolmasın: "Göster" düğmesine; geri getirince ilk geri gelen uyarının kapat düğmesine.
  // [EN] Keep focus after dismiss (→ "Show") and after restore (→ first restored warning's dismiss button).
  React.useEffect(() => {
    const target = pendingFocusRef.current;
    if (!target || !sectionRef.current) return;
    pendingFocusRef.current = null;
    const selector = target === 'restore'
      ? '[data-testid="status-restore"]'
      : `[data-status-key="${target}"] [data-dismiss]`;
    sectionRef.current.querySelector(selector)?.focus();
  });

  if (visible.length === 0 && hidden.length === 0 && !children && !isTestnet) return null;

  const dismissLabel = t(lang, 'Uyarıyı kapat', 'Dismiss warning');
  const criticalLabel = t(lang, 'Güvenlik uyarısı — kapatılamaz', 'Safety warning — cannot be dismissed');
  const hiddenText = t(
    lang,
    `${hidden.length} uyarı gizlendi`,
    `${hidden.length} warning${hidden.length === 1 ? '' : 's'} hidden`,
  );

  return (
    <section ref={sectionRef} aria-label={lang === 'TR' ? 'Sistem durumu' : 'System status'} className="shrink-0 border-b border-borderSubtle" data-testid="system-status-bar">
      <div className="flex flex-col">
        {isTestnet && (
          <div role="status" className={`px-4 md:pr-44 py-1 text-xs font-bold text-center border-b bg-info border-info text-black`} data-testid="testnet-banner">
            {t(lang, 'Base Sepolia Testnet — test tokenları, gerçek para yok', 'Base Sepolia Testnet — test tokens, no real money')}
          </div>
        )}
        {visible.map((status) => {
          const critical = isCriticalStatus(status);
          return (
            <div key={status.key} className={`pl-4 pr-2 md:pr-52 py-1.5 md:py-2 text-xs md:text-sm border-b last:border-b-0 ${toneClass(status.tone)}`} data-status-key={status.key} data-critical={critical ? 'true' : undefined}>
              <div className="max-w-[1200px] mx-auto flex items-center justify-between gap-2 md:gap-3">
                <div className="min-w-0 flex-1">
                  <p className="font-bold break-words">
                    {(status.tone === 'danger' || status.tone === 'warning') && (
                      <TriangleAlert className={`inline-block w-4 h-4 mr-1.5 -mt-0.5 align-middle ${status.tone === 'danger' ? 'text-danger' : 'text-warning'}`} strokeWidth={2} aria-hidden="true" />
                    )}
                    {status.title}
                  </p>
                  {/* [TR] Mobilde bant ekranın üçte birini kaplamasın: açıklama masaüstünde görünür. */}
                  <p className={status.showOnMobile ? 'opacity-90' : 'hidden md:block opacity-90'}>{status.message}</p>
                  {Array.isArray(status.details) && status.details.length > 0 && (
                    <details className="mt-1 opacity-85">
                      <summary className="cursor-pointer">{lang === 'TR' ? 'Teknik detay' : 'Technical Details'}</summary>
                      <ul className="list-disc pl-4 mt-1 break-words">
                        {status.details.map((detail, idx) => <li key={idx}>{envErrorMessage(detail)}</li>)}
                      </ul>
                    </details>
                  )}
                </div>
                <div className="flex items-center gap-1 shrink-0 self-start md:self-center">
                  {status.action === 'register_wallet' && (
                    <button
                      type="button"
                      onClick={onRegisterWallet || undefined}
                      disabled={isRegisteringWallet}
                      className="bg-warning text-black [:root[data-theme=day]_&]:text-white px-4 py-1.5 rounded-lg text-xs font-bold hover:opacity-90 disabled:opacity-50 transition shrink-0"
                    >
                      {isRegisteringWallet ? <LoaderCircle className="w-4 h-4 animate-spin" strokeWidth={1.8} aria-hidden="true" /> : (lang === 'TR' ? 'Kaydet' : 'Register')}
                    </button>
                  )}
                  {status.action === 'switch_chain' && (
                    <button
                      type="button"
                      data-testid="status-switch-chain"
                      onClick={onSwitchChain || undefined}
                      disabled={isSwitchingChain}
                      className="bg-danger text-[color:var(--color-on-danger)] px-4 py-1.5 rounded-lg text-xs font-bold hover:opacity-90 disabled:opacity-50 transition shrink-0"
                    >
                      {isSwitchingChain ? <LoaderCircle className="w-4 h-4 animate-spin" strokeWidth={1.8} aria-hidden="true" /> : switchChainLabel(lang, getExpectedChain().name)}
                    </button>
                  )}
                  {critical ? (
                    // [TR] Kapatılamayan güvenlik uyarısında X yerine kalkan: neden kapatılamadığı ipucuyla anlatılır.
                    <span className="w-10 h-10 -my-1.5 md:-my-2 flex items-center justify-center opacity-80" title={criticalLabel} data-testid="status-critical-mark">
                      <ShieldAlert className="w-4 h-4" strokeWidth={1.8} aria-hidden="true" />
                      <span className="sr-only">{criticalLabel}</span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      data-dismiss=""
                      onClick={() => {
                        if (status.persistKey) { onDismissPersisted(status); return; }
                        pendingFocusRef.current = 'restore';
                        dismiss(status);
                      }}
                      aria-label={`${dismissLabel}: ${status.title}`}
                      title={dismissLabel}
                      className={`w-10 h-10 -my-1.5 md:-my-2 md:-mr-2 flex items-center justify-center rounded-lg opacity-80 hover:opacity-100 transition motion-reduce:transition-none outline-none focus-visible:opacity-100 focus-visible:ring-2 ${dismissToneClass(status.tone)}`}
                    >
                      <X className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
        {hidden.length > 0 && (
          <div className="pl-4 pr-2 md:pr-52 border-b last:border-b-0 bg-surface border-borderSubtle text-textSecondary text-xs" data-testid="status-hidden-indicator">
            <div className="max-w-[1200px] mx-auto flex items-center gap-2">
              <EyeOff className="w-3.5 h-3.5 shrink-0" strokeWidth={1.8} aria-hidden="true" />
              <span className="min-w-0 truncate">{hiddenText}</span>
              <button
                type="button"
                data-testid="status-restore"
                onClick={() => { pendingFocusRef.current = hidden[0]?.key || null; restore(hidden); }}
                className="h-10 px-2 -mr-2 rounded-lg font-semibold text-textPrimary underline underline-offset-2 decoration-borderStrong hover:bg-elevated outline-none focus-visible:ring-2 focus-visible:ring-brand transition-colors motion-reduce:transition-none"
              >
                {t(lang, 'Göster', 'Show')}
              </button>
            </div>
          </div>
        )}
        {children}
      </div>
    </section>
  );
};

export default SystemStatusBar;
