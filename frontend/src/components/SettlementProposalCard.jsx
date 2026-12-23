import { Handshake } from 'lucide-react';
import React from 'react';
import { buildSettlementPreviewUrl } from '../app/apiConfig';
import SettlementPreviewModal, { formatTokenUnits } from './SettlementPreviewModal';
import { useSettlementActions } from '../app/contexts/settlement/useSettlementActions';
import { normalizeLiveProposal, normalizeSettlementState, toUnixSeconds } from '../app/contexts/settlement/settlementActionModel';
import { fmtBps } from '../app/copy';
import { fmtDateTime } from '../app/format';
import { CHAIN_FALLBACK_REFRESH_MS } from '../app/chainFallback';

const ACTIVE_ROOM_STATES = ['CHALLENGED'];
const TERMINAL_ROOM_STATES = ['RESOLVED', 'CANCELED', 'BURNED'];
const MIN_CUSTOM_EXPIRY_MINUTES = 10;
const MAX_CUSTOM_EXPIRY_MINUTES = 7 * 24 * 60;
// [TR] F18 — ArafEscrow.MIN_SETTLEMENT_EXPIRY (10 dk) aynası: `expiresAt >= blockNow + 10 dk` şartı. Tx onay bekleme,
//      blok gecikmesi ve saat kayması için küçük güvenlik payı eklenir; pay yalnız bitişi uzatır.
// [EN] F18 — mirror of ArafEscrow.MIN_SETTLEMENT_EXPIRY (10 min): `expiresAt >= blockNow + 10 min`. A small safety margin
//      covers wallet-confirm delay, block latency and clock skew; it can only extend the deadline.
export const SETTLEMENT_MIN_EXPIRY_SEC = 10 * 60;
export const SETTLEMENT_EXPIRY_SAFETY_SEC = 90;

// [TR] Bitiş anını TX ANINDAKİ zincir saatine göre hesaplar (render anındaki değer bayatlar).
// [EN] Computes the deadline from chain time at TX time (a render-time value goes stale).
export const computeSettlementExpiresAt = (chainNowSec, expiryMinutes) => {
  const minutes = Number.isFinite(Number(expiryMinutes)) ? Number(expiryMinutes) : 0;
  const floor = chainNowSec + SETTLEMENT_MIN_EXPIRY_SEC + SETTLEMENT_EXPIRY_SAFETY_SEC;
  return Math.max(chainNowSec + Math.floor(minutes * 60), floor);
};
export const SETTLEMENT_NEUTRALITY_COPY = {
  TR: 'Araf karar vermez; teklif ancak iki taraf onaylarsa geçerli olur.',
  EN: 'Araf does not decide who is right; settlement is available only in the CHALLENGED dispute phase with both parties’ signatures.',
};

const shortHash = (hash) => (hash && hash.length > 12 ? `${hash.slice(0, 8)}...${hash.slice(-4)}` : hash || '—');
export const safeDate = (v, lang = 'EN') => {
  const ts = toUnixSeconds(v);
  if (!ts) return '—';
  return fmtDateTime(ts * 1000, lang);
};

const CLOSED_PROPOSAL_STATES = ['REJECTED', 'WITHDRAWN', 'EXPIRED'];
const CLOSED_PROPOSAL_COPY = {
  REJECTED: { TR: 'Son teklif reddedildi.', EN: 'The last offer was rejected.' },
  WITHDRAWN: { TR: 'Son teklif geri çekildi.', EN: 'The last offer was withdrawn.' },
  EXPIRED: { TR: 'Son teklifin süresi doldu.', EN: 'The last offer expired.' },
};

// [TR] Yedek oda (_chainFallback): backend teklif kopyası yok, teklif kontrattan okunur ve 30 sn'de bir yenilenir.
//      Okuma başarısızsa son okunan teklif korunur ve uyarı gösterilir; eylemlerde son söz yine kontratındır.
// [EN] Fallback room: there is no backend copy, so the offer is read from the contract and refreshed every 30s.
//      A failed read keeps the last known offer and warns; the contract still has the final say on actions.
const useChainSettlementProposal = (trade, reader) => {
  const enabled = Boolean(trade?._chainFallback);
  const tradeId = String(trade?.onchainId ?? '');
  const [result, setResult] = React.useState({ tradeId: null, proposal: null, failed: false });
  const readerRef = React.useRef(reader);
  readerRef.current = reader;
  const seqRef = React.useRef(0);

  const refresh = React.useCallback(async () => {
    if (!enabled || !tradeId) return;
    seqRef.current += 1;
    const seq = seqRef.current;
    let proposal = null;
    try {
      proposal = normalizeLiveProposal(await readerRef.current?.(BigInt(tradeId)));
    } catch {
      proposal = null;
    }
    if (seq !== seqRef.current) return;
    setResult((prev) => (proposal
      ? { tradeId, proposal, failed: false }
      : { tradeId, proposal: prev.tradeId === tradeId ? prev.proposal : null, failed: true }));
  }, [enabled, tradeId]);

  React.useEffect(() => {
    if (!enabled) return undefined;
    refresh();
    const timer = setInterval(() => {
      if (!document.hidden) refresh();
    }, CHAIN_FALLBACK_REFRESH_MS);
    return () => clearInterval(timer);
  }, [enabled, refresh]);

  const current = result.tradeId === tradeId ? result : null;
  const proposal = current?.proposal ?? null;
  const effectiveTrade = React.useMemo(
    () => (enabled ? { ...trade, settlementProposal: proposal } : trade),
    [enabled, trade, proposal],
  );

  return {
    enabled,
    trade: effectiveTrade,
    loading: enabled && Boolean(tradeId) && !current,
    failed: enabled && Boolean(current?.failed),
    refresh,
  };
};

export default function SettlementProposalCard({
  activeTrade: roomTrade,
  userRole,
  address,
  lang,
  authenticatedFetch,
  settlementContractFns,
  proposeSettlement,
  acceptSettlement,
  rejectSettlement,
  withdrawSettlement,
  expireSettlement,
  fetchMyTrades,
  showToast,
  isContractLoading,
  setIsContractLoading,
  nowOffsetMs = 0,
}) {
  const [makerShareBps, setMakerShareBps] = React.useState(5000);
  const [expiryPreset, setExpiryPreset] = React.useState('2h');
  const [customMinutes, setCustomMinutes] = React.useState('120');
  const [validationError, setValidationError] = React.useState('');
  const [previewOpen, setPreviewOpen] = React.useState(false);
  const [previewLoading, setPreviewLoading] = React.useState(false);
  const [previewError, setPreviewError] = React.useState('');
  const [previewData, setPreviewData] = React.useState(null);
  const [previewMode, setPreviewMode] = React.useState('create');
  // [TR] Sunucu önizlemesi alınamadı: 'create' | 'accept' | null. Önizlemesiz düğme yalnız uyarıyla birlikte görünür.
  // [EN] Server preview failed; the no-preview button only ever renders together with the warning.
  const [previewFallback, setPreviewFallback] = React.useState(null);
  // [TR] Zincir saati farkı (işlem odasından). [EN] Chain-time offset supplied by the trade room.
  const chainNowSec = React.useCallback(() => Math.floor((Date.now() + (Number(nowOffsetMs) || 0)) / 1000), [nowOffsetMs]);
  const [nowTs, setNowTs] = React.useState(chainNowSec);

  const chain = useChainSettlementProposal(roomTrade, settlementContractFns?.getSettlementProposal);
  const activeTrade = chain.trade;
  const refreshAfterTx = chain.enabled
    ? async () => {
      try { await fetchMyTrades?.(); } catch { /* yedek odada teklif zincirden yenilenir */ }
      await chain.refresh();
    }
    : fetchMyTrades;

  const proposal = activeTrade?.settlementProposal || null;
  const proposalState = normalizeSettlementState(proposal?.state);
  const proposalIsRenderable = proposal && !['NONE', 'UNKNOWN', null].includes(proposalState);
  // [TR] Sonuçlanan tutarlar backend'den ham taban birimi gelir; token birimi + sembolle gösterilir, okunamazsa '—'.
  // [EN] Finalized payouts arrive as raw base units; show token units + symbol, '—' when unreadable.
  const fmtPayout = (value) => {
    if (value === null || value === undefined || !/^\d+$/.test(String(value).trim())) return '—';
    const text = formatTokenUnits(String(value).trim(), activeTrade?.tokenDecimals ?? 6, lang === 'TR' ? 'TR' : 'EN');
    return activeTrade?.crypto ? `${text} ${activeTrade.crypto}` : text;
  };
  const roomState = activeTrade?.state || 'LOCKED';
  const isActionableRoom = ACTIVE_ROOM_STATES.includes(roomState);
  const isTerminalRoom = TERMINAL_ROOM_STATES.includes(roomState);
  const hasBackendTradeId = Boolean(activeTrade?.id);
  const onchainTradeId = activeTrade?.onchainId ?? activeTrade?.rawTrade?.onchainId ?? null;
  const hasOnchainTradeId = onchainTradeId !== null && onchainTradeId !== undefined && onchainTradeId !== '';

  const makerAddress = (activeTrade?.makerFull || activeTrade?.rawTrade?.maker_address || null)?.toLowerCase?.() || null;
  const takerAddress = (activeTrade?.takerFull || activeTrade?.rawTrade?.taker_address || null)?.toLowerCase?.() || null;
  const userAddress = address?.toLowerCase?.() || null;
  const isTradeParty = Boolean(userAddress && (userAddress === makerAddress || userAddress === takerAddress));
  const proposer = (proposal?.proposer ?? proposal?.proposed_by)?.toLowerCase?.() || null;
  const isProposer = Boolean(isTradeParty && userAddress && proposer && userAddress === proposer);
  const isCounterparty = Boolean(isTradeParty && userAddress && proposer && userAddress !== proposer);
  const previewUnavailableMessage = lang === 'TR'
    ? 'Backend trade kaydı hazır olmadığı için settlement önizleme açılamıyor.'
    : 'Settlement preview is unavailable until backend trade record is ready.';
  const missingOnchainIdMessage = lang === 'TR' ? 'On-chain trade ID bulunamadı.' : 'Missing on-chain trade ID.';
  const contractFns = settlementContractFns || {
    proposeSettlement,
    acceptSettlement,
    rejectSettlement,
    withdrawSettlement,
    expireSettlement,
  };
  const settlementActions = useSettlementActions({
    activeTrade,
    userRole,
    address,
    lang,
    contractFns,
    fetchMyTrades: refreshAfterTx,
    showToast,
    isContractLoading,
    setIsContractLoading,
    nowTs,
  });

  const normalizedMakerShareBps = Number(makerShareBps);
  const normalizedTakerShareBps = 10000 - normalizedMakerShareBps;
  const computedExpiryMinutes = expiryPreset === 'custom'
    ? Number(customMinutes)
    : (expiryPreset === '30m' ? 30 : expiryPreset === '2h' ? 120 : 24 * 60);
  const expiresAt = toUnixSeconds(proposal?.expiresAt ?? proposal?.expires_at ?? 0);
  // [TR] Kontratla birebir: `now > expiresAt` dolmuş sayılır. [EN] Mirrors the contract: expired once now > expiresAt.
  const isExpired = expiresAt > 0 && nowTs > expiresAt;
  const isProposedState = proposalState === 'PROPOSED';
  // [TR] Canonical kural: settlement aksiyonları yalnız CHALLENGED dispute safhasında görünür.
  // [EN] Canonical rule: settlement actions render only in CHALLENGED dispute phase.
  const showActionableProposedControls = proposalIsRenderable && isProposedState && isActionableRoom;
  const showTerminalProposedHistory = proposalIsRenderable && isProposedState && isTerminalRoom;
  // [TR] Reddedilen, geri çekilen ya da süresi dolan tekliften sonra yeni teklif formu açılır (kontrat izin verir).
  // [EN] A new offer form opens after a rejected/withdrawn/expired offer (the contract allows overwriting it).
  const canOpenNewOffer = isActionableRoom && !chain.loading && (!proposalIsRenderable || CLOSED_PROPOSAL_STATES.includes(proposalState) || (isProposedState && isExpired));

  React.useEffect(() => {
    if (!proposal || proposalState !== 'PROPOSED' || !expiresAt) return undefined;
    setNowTs(chainNowSec());
    const timer = setInterval(() => setNowTs(chainNowSec()), 1000);
    return () => clearInterval(timer);
  }, [proposal, proposalState, expiresAt, chainNowSec]);

  const validateInput = React.useCallback(() => {
    if (!Number.isInteger(normalizedMakerShareBps) || normalizedMakerShareBps < 0 || normalizedMakerShareBps > 10000) {
      setValidationError(lang === 'TR' ? 'makerShareBps 0..10000 aralığında olmalı.' : 'makerShareBps must be in range 0..10000.');
      return false;
    }
    if (!Number.isInteger(computedExpiryMinutes)) {
      setValidationError(lang === 'TR' ? 'Geçerli bir süre girin.' : 'Enter a valid expiry duration.');
      return false;
    }
    if (computedExpiryMinutes < MIN_CUSTOM_EXPIRY_MINUTES || computedExpiryMinutes > MAX_CUSTOM_EXPIRY_MINUTES) {
      setValidationError(
        lang === 'TR'
          ? 'Özel süre 10 dakika ile 7 gün arasında olmalı.'
          : 'Custom expiry must be between 10 minutes and 7 days.'
      );
      return false;
    }
    setValidationError('');
    return true;
  }, [normalizedMakerShareBps, computedExpiryMinutes, lang]);

  const loadPreview = React.useCallback(async (makerBpsOverride = normalizedMakerShareBps) => {
    if (!hasBackendTradeId) {
      setPreviewError(previewUnavailableMessage);
      return false;
    }
    setPreviewLoading(true);
    setPreviewError('');
    try {
      const res = await authenticatedFetch(buildSettlementPreviewUrl(activeTrade.id), {
        method: 'POST',
        body: JSON.stringify({ makerShareBps: makerBpsOverride }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || (lang === 'TR' ? 'Settlement önizleme alınamadı.' : 'Failed to fetch settlement preview.'));
      }
      setPreviewData(data?.preview || data || null);
      return true;
    } catch (err) {
      setPreviewError(err?.message || (lang === 'TR' ? 'Önizleme hatası.' : 'Preview failed.'));
      return false;
    } finally {
      setPreviewLoading(false);
    }
  }, [activeTrade?.id, authenticatedFetch, hasBackendTradeId, lang, normalizedMakerShareBps, previewUnavailableMessage]);

  // [TR] Teklif ya da işlem değişince eski uyarı/düğme kalmaz.
  React.useEffect(() => {
    setPreviewFallback(null);
  }, [onchainTradeId, proposalState, proposal?.id, proposal?.makerShareBps, proposal?.maker_share_bps]);

  const onPreviewCreate = async () => {
    if (!validateInput()) return;
    setPreviewFallback(null);
    setPreviewMode('create');
    const ok = await loadPreview(normalizedMakerShareBps);
    if (ok) setPreviewOpen(true);
    else setPreviewFallback('create');
  };

  // [TR] Önizlemesiz gönderim: tutarları kontrat hesaplar; yalnız backend önizlemesi atlanır.
  const onSendWithoutPreview = async () => {
    if (!validateInput()) return;
    const ok = await settlementActions.propose({
      makerShareBps: normalizedMakerShareBps,
      expiresAt: computeSettlementExpiresAt(chainNowSec(), computedExpiryMinutes),
    });
    if (ok) setPreviewFallback(null);
  };

  // [TR] accept() zincirdeki canlı teklifi yeniden kontrol eder. Teklif değiştiyse ilk tık yalnız güncel değeri onaylar.
  const onAcceptWithoutPreview = async () => {
    if (settlementActions.acceptReview?.reason === 'CHANGED') {
      settlementActions.confirmAcceptReview();
      return;
    }
    const ok = await settlementActions.accept();
    if (ok) { setPreviewFallback(null); settlementActions.resetAccept?.(); }
  };

  const onConfirmCreate = async () => {
    // [TR] F18 — Bitiş, önizleme modalında beklenen süre dahil TX anında yeniden hesaplanır.
    const ok = await settlementActions.propose({
      makerShareBps: normalizedMakerShareBps,
      expiresAt: computeSettlementExpiresAt(chainNowSec(), computedExpiryMinutes),
    });
    if (ok) setPreviewOpen(false);
  };

  // [TR] F3: önizleme ve kabul zincirdeki GÜNCEL tekliften beslenir; backend kopyası bayat olabilir.
  // [EN] F3: preview and acceptance use the LIVE on-chain offer; the backend copy may be stale.
  const onPreviewAccept = async () => {
    setPreviewMode('accept');
    setPreviewError('');
    setPreviewFallback(null);
    const prepared = await settlementActions.prepareAccept();
    if (!prepared.ok) {
      // Değişiklik varsa kullanıcı güncel değerleri görüp onaylayabilsin diye modal açılır.
      if (prepared.reason === 'CHANGED') setPreviewOpen(true);
      else setPreviewError(prepared.error || '');
      return;
    }
    const ok = await loadPreview(prepared.live.makerShareBps);
    if (ok) setPreviewOpen(true);
    else setPreviewFallback('accept');
  };

  const onConfirmAccept = async () => {
    // [TR] Değişiklik bildirimi varsa ilk tık yalnız güncel teklifi onaylar (tx yok); ikinci tık gönderir.
    if (settlementActions.acceptReview?.reason === 'CHANGED') {
      const live = settlementActions.confirmAcceptReview();
      if (live) await loadPreview(live.makerShareBps);
      return;
    }
    const ok = await settlementActions.accept();
    if (ok) { setPreviewOpen(false); settlementActions.resetAccept?.(); }
  };

  // [TR] Kabul önizlemesinde gösterilen değerler: değişiklik incelemesindeki canlı teklif > sabitlenen anlık görüntü > ekrandaki teklif.
  const acceptReviewChanged = settlementActions.acceptReview?.reason === 'CHANGED';
  const acceptLive = settlementActions.acceptReview?.live || null;
  const acceptSnap = settlementActions.acceptSnapshot;
  const acceptShownMaker = acceptLive?.makerShareBps ?? acceptSnap?.makerShareBps ?? proposal?.makerShareBps ?? proposal?.maker_share_bps;
  const acceptShown = Number.isFinite(Number(acceptShownMaker))
    ? { makerShareBps: Number(acceptShownMaker), takerShareBps: 10000 - Number(acceptShownMaker) }
    : null;

  if (!activeTrade) return null;

  // [TR] Kontrat maker payını (bps) ister; kullanıcı ise "bana / karşı tarafa yüzde kaç" diye düşünür.
  // [EN] The contract takes the maker share (bps); users think in "me / counterparty percent".
  // [TR] Rol zincirden; çözülemezse "Siz" gösterilmez. [EN] Role comes from the chain; without it there is no "You".
  const chainRole = settlementActions.chainRole;
  const isMakerView = chainRole === 'maker';
  const myShareBps = Number.isFinite(normalizedMakerShareBps) ? (isMakerView ? normalizedMakerShareBps : 10000 - normalizedMakerShareBps) : 5000;
  const setMyShareBps = (bps) => setMakerShareBps(String(isMakerView ? bps : 10000 - Number(bps)));
  const pct = (bps) => fmtBps(bps, lang);
  const inputClass = 'mt-1 w-full bg-elevated border border-borderStrong rounded-lg px-3 py-2 text-sm text-textPrimary';
  const previewWarning = (
    <p role="alert" data-testid="settlement-preview-warning" className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-textPrimary">
      {lang === 'TR'
        ? 'Sunucu önizlemesi alınamadı. Tutarları kontrat kuralına göre kendiniz kontrol edin; işlem yine kontrat tarafından hesaplanır.'
        : 'The server preview could not be loaded. Check the amounts yourself against the contract rule; the contract still calculates the outcome.'}
    </p>
  );
  const secondaryClass = 'w-full py-2.5 rounded-lg text-sm font-bold border border-warning/50 text-warning hover:bg-warning hover:text-white transition disabled:opacity-50';

  return (
    <div className="mt-2 mb-2 bg-surface border border-borderStrong rounded-xl p-4" data-testid="settlement-proposal-card">
      <div className="mb-3">
        {/* [TR] Tarafsızlık notu işlem özetinde zaten var; kartta tekrar edilmez. */}
        <h3 className="text-sm font-bold text-textPrimary flex items-center gap-2" title={lang === 'TR' ? SETTLEMENT_NEUTRALITY_COPY.TR : SETTLEMENT_NEUTRALITY_COPY.EN}><Handshake className="w-4 h-4" strokeWidth={1.8} aria-hidden="true" />{lang === 'TR' ? 'Uzlaşma teklifi' : 'Settlement offer'}</h3>
      </div>

      {chain.loading && (
        <p className="text-sm text-textMuted">{lang === 'TR' ? 'Teklif zincirden okunuyor…' : 'Reading the offer from the chain…'}</p>
      )}
      {chain.failed && (
        <p role="status" data-testid="settlement-chain-read-failed" className="mb-3 text-sm text-warning">
          {lang === 'TR'
            ? 'Teklif zincirden okunamadı; gösterilen bilgi eksik ya da eski olabilir.'
            : 'The offer could not be read from the chain; what you see may be incomplete or outdated.'}
        </p>
      )}

      {!isActionableRoom && !isTerminalRoom && (
        <p className="text-sm text-textMuted">
          {lang === 'TR'
            ? 'Uzlaşma yalnız itiraz sürecinde kullanılabilir.'
            : 'Settlement is available only during CHALLENGED disputes.'}
        </p>
      )}

      {isTerminalRoom && !proposalIsRenderable && (
        <p className="text-sm text-textMuted">{lang === 'TR' ? 'İşlem sonlandı. Uzlaşma yalnız geçmiş bilgi olarak gösterilir.' : 'Trade is terminal. Settlement is shown only as history.'}</p>
      )}

      {isActionableRoom && !chainRole && (
        <div role="status" data-testid="settlement-role-unverified" className="mb-3 text-sm text-warning">
          {!hasOnchainTradeId ? (
            <p>{missingOnchainIdMessage}</p>
          ) : settlementActions.roleLoading ? (
            <p>{lang === 'TR' ? 'Rolünüz zincirden doğrulanıyor…' : 'Verifying your role on-chain…'}</p>
          ) : (
            <>
              <p>{lang === 'TR' ? 'Rolünüz zincirden doğrulanamadı' : 'Your role could not be verified on-chain'}</p>
              <button type="button" onClick={settlementActions.retryRole} className="mt-1 underline">{lang === 'TR' ? 'Tekrar dene' : 'Try again'}</button>
            </>
          )}
        </div>
      )}

      {proposalIsRenderable && proposalState === 'PROPOSED' && (
        <div className="space-y-3">
          {(() => {
            const offerMakerBps = Number(proposal?.makerShareBps ?? proposal?.maker_share_bps);
            const offerMine = chainRole && Number.isFinite(offerMakerBps) ? (isMakerView ? offerMakerBps : 10000 - offerMakerBps) : null;
            return (
              <div className="rounded-lg bg-elevated border border-borderSubtle p-3">
                <p className="text-xs text-textMuted">{isProposer ? (lang === 'TR' ? 'Gönderdiğiniz teklif' : 'Your offer') : (lang === 'TR' ? 'Karşı tarafın teklifi' : 'Counterparty offer')}</p>
                {chainRole ? (
                  <p className="mt-1 text-sm text-textPrimary">
                    {lang === 'TR' ? 'Size' : 'You'} <strong>{offerMine == null ? '—' : pct(offerMine)}</strong>
                    <span className="text-textMuted"> · </span>
                    {lang === 'TR' ? 'Karşı tarafa' : 'Counterparty'} <strong>{offerMine == null ? '—' : pct(10000 - offerMine)}</strong>
                  </p>
                ) : (
                  <p className="mt-1 text-sm text-textPrimary">
                    {lang === 'TR' ? 'Satıcıya' : 'Maker'} <strong>{Number.isFinite(offerMakerBps) ? pct(offerMakerBps) : '—'}</strong>
                    <span className="text-textMuted"> · </span>
                    {lang === 'TR' ? 'Alıcıya' : 'Taker'} <strong>{Number.isFinite(offerMakerBps) ? pct(10000 - offerMakerBps) : '—'}</strong>
                  </p>
                )}
                <p className={`mt-1 text-xs ${isExpired ? 'text-danger' : 'text-textMuted'}`}>
                  {isExpired
                    ? (lang === 'TR' ? 'Teklif süresi doldu.' : 'Proposal is expired.')
                    : `${lang === 'TR' ? 'Kalan' : 'Time left'}: ${Math.floor(Math.max(0, expiresAt - nowTs) / 60)} ${lang === 'TR' ? 'dk' : 'min'} · ${safeDate(expiresAt, lang)}`}
                </p>
              </div>
            );
          })()}

          {showTerminalProposedHistory && (
            <p className="text-sm text-textMuted">
              {lang === 'TR'
                ? 'Bu işlem terminal duruma ulaştı. Bu settlement teklifi artık işleme alınamaz.'
                : 'This trade already reached a terminal state. This settlement proposal can no longer be acted on.'}
            </p>
          )}

          {showActionableProposedControls && (
            <div className="flex flex-wrap gap-2">
              {!hasOnchainTradeId && (
                <p className="text-sm text-warning">{missingOnchainIdMessage}</p>
              )}
              {!isExpired && isProposer && (
                <button
                  onClick={settlementActions.withdraw}
                  disabled={isContractLoading || !hasOnchainTradeId || !settlementActions.canWithdraw}
                  className="px-3 py-2 text-sm rounded-lg border border-warning/50 text-warning hover:bg-warning hover:text-white transition disabled:opacity-50"
                >
                  {lang === 'TR' ? 'Geri Çek' : 'Withdraw'}
                </button>
              )}
              {!isExpired && isCounterparty && (
                <>
                  <button
                    onClick={onPreviewAccept}
                    disabled={isContractLoading || previewLoading || !hasOnchainTradeId || !settlementActions.canAccept}
                    className="px-3 py-2 text-sm rounded-lg bg-brand text-black hover:opacity-90 transition disabled:opacity-50"
                  >
                    {lang === 'TR' ? 'Kabul Et (Önizleme)' : 'Accept (Preview)'}
                  </button>
                  <button
                    onClick={settlementActions.reject}
                    disabled={isContractLoading || !hasOnchainTradeId || !settlementActions.canReject}
                    className="px-3 py-2 text-sm rounded-lg border border-danger/50 text-danger hover:bg-danger hover:text-white transition disabled:opacity-50"
                  >
                    {lang === 'TR' ? 'Reddet' : 'Reject'}
                  </button>
                </>
              )}
              {isExpired && isTradeParty && (
                <button
                  onClick={settlementActions.expire}
                  disabled={isContractLoading || !hasOnchainTradeId || !settlementActions.canExpire}
                  className="px-3 py-2 text-sm rounded-lg border border-warning/50 text-warning hover:bg-warning hover:text-white transition disabled:opacity-50"
                >
                  {lang === 'TR' ? 'Süresi Doldu Olarak İşaretle' : 'Mark as Expired'}
                </button>
              )}
            </div>
          )}

          {showActionableProposedControls && !isExpired && isCounterparty && previewFallback === 'accept' && (
            <div className="space-y-2">
              {previewWarning}
              {acceptShown && (
                <p className="text-sm text-textPrimary" data-testid="settlement-live-offer">
                  {lang === 'TR' ? 'Zincirdeki güncel teklif, size' : 'Live on-chain offer, you'} <strong>{pct(isMakerView ? acceptShown.makerShareBps : acceptShown.takerShareBps)}</strong>
                  <span className="text-textMuted"> · </span>
                  {lang === 'TR' ? 'karşı tarafa' : 'counterparty'} <strong>{pct(isMakerView ? acceptShown.takerShareBps : acceptShown.makerShareBps)}</strong>
                </p>
              )}
              {settlementActions.acceptReviewMessage && <p className="text-sm text-danger">{settlementActions.acceptReviewMessage}</p>}
              <button
                type="button"
                onClick={onAcceptWithoutPreview}
                disabled={isContractLoading || !hasOnchainTradeId || !settlementActions.canAccept || (Boolean(settlementActions.acceptReview) && !acceptReviewChanged)}
                className={secondaryClass}
              >
                {acceptReviewChanged
                  ? (lang === 'TR' ? 'Güncel teklifi onayla' : 'Confirm updated offer')
                  : (lang === 'TR' ? 'Önizlemesiz kabul et' : 'Accept without preview')}
              </button>
            </div>
          )}
        </div>
      )}

      {proposalIsRenderable && proposalState === 'FINALIZED' && (
        <div className="space-y-2 text-xs">
          <p className="text-success font-bold">{lang === 'TR' ? 'Uzlaşma tamamlandı' : 'Settlement finalized'}</p>
          <p className="text-textSecondary">{lang === 'TR' ? 'Satıcıya' : 'Maker payout'}: <span className="font-mono">{fmtPayout(proposal?.makerPayout ?? proposal?.maker_payout)}</span></p>
          <p className="text-textSecondary">{lang === 'TR' ? 'Alıcıya' : 'Taker payout'}: <span className="font-mono">{fmtPayout(proposal?.takerPayout ?? proposal?.taker_payout)}</span></p>
          <p className="text-textMuted">{lang === 'TR' ? 'Tarih' : 'Finalized at'}: {safeDate(proposal?.finalizedAt ?? proposal?.finalized_at, lang)}</p>
          <p className="text-textMuted">txHash: <span className="font-mono text-textPrimary">{shortHash(proposal?.txHash ?? proposal?.tx_hash)}</span></p>
        </div>
      )}

      {proposalIsRenderable && CLOSED_PROPOSAL_STATES.includes(proposalState) && (
        <p className="text-sm text-textMuted">{CLOSED_PROPOSAL_COPY[proposalState][lang === 'TR' ? 'TR' : 'EN']}</p>
      )}

      {canOpenNewOffer && chainRole && (
        <div className={`space-y-3${proposalIsRenderable ? ' mt-4 pt-3 border-t border-borderSubtle' : ''}`}>
          {proposalIsRenderable && (
            <p className="text-xs font-semibold text-textPrimary">{lang === 'TR' ? 'Yeni teklif verebilirsiniz' : 'You can make a new offer'}</p>
          )}
          <div>
            <div className="flex items-end justify-between text-sm">
              <span className="text-textSecondary">{lang === 'TR' ? 'Size' : 'You'} <strong className="text-textPrimary text-lg">{pct(myShareBps)}</strong></span>
              <span className="text-textSecondary">{lang === 'TR' ? 'Karşı tarafa' : 'Counterparty'} <strong className="text-textPrimary text-lg">{pct(10000 - myShareBps)}</strong></span>
            </div>
            <input
              type="range"
              min="0"
              max="10000"
              step="100"
              value={myShareBps}
              onChange={(e) => setMyShareBps(e.target.value)}
              aria-label={lang === 'TR' ? 'Sizin payınız' : 'Your share'}
              className="mt-2 w-full accent-emerald-500"
            />
            <div className="mt-2 flex gap-2">
              {[2500, 5000, 7500].map((bps) => (
                <button
                  key={bps}
                  type="button"
                  onClick={() => setMyShareBps(bps)}
                  className={`flex-1 py-1.5 rounded-lg text-xs font-bold border transition ${myShareBps === bps ? 'bg-brand/10 border-brand text-textPrimary [:root[data-theme=night]_&]:text-brand' : 'bg-elevated border-borderSubtle text-textSecondary hover:text-textPrimary'}`}
                >
                  {pct(bps)}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <label className="text-xs text-textSecondary">
              {lang === 'TR' ? 'Teklif geçerliliği' : 'Offer valid for'}
              <select
                value={expiryPreset}
                onChange={(e) => setExpiryPreset(e.target.value)}
                className={inputClass}
              >
                <option value="30m">{lang === 'TR' ? '30 dakika' : '30 minutes'}</option>
                <option value="2h">{lang === 'TR' ? '2 saat' : '2 hours'}</option>
                <option value="24h">{lang === 'TR' ? '24 saat' : '24 hours'}</option>
                <option value="custom">{lang === 'TR' ? 'Özel' : 'Custom'}</option>
              </select>
            </label>
            {expiryPreset === 'custom' && (
              <label className="text-xs text-textSecondary">
                {lang === 'TR' ? 'Özel dakika' : 'Custom minutes'}
                <input
                  type="number"
                  min={String(MIN_CUSTOM_EXPIRY_MINUTES)}
                  max={String(MAX_CUSTOM_EXPIRY_MINUTES)}
                  value={customMinutes}
                  onChange={(e) => setCustomMinutes(e.target.value)}
                  className={inputClass}
                />
              </label>
            )}
          </div>

          {validationError && <p className="text-sm text-danger">{validationError}</p>}
          {!hasBackendTradeId && <p className="text-sm text-warning">{previewUnavailableMessage}</p>}
          {!hasOnchainTradeId && <p className="text-sm text-warning">{missingOnchainIdMessage}</p>}

          <button
            onClick={onPreviewCreate}
            disabled={isContractLoading || previewLoading || !hasOnchainTradeId}
            className={`w-full py-2.5 rounded-lg text-sm font-bold transition ${isContractLoading ? 'bg-elevated text-textMuted border border-borderStrong cursor-not-allowed' : 'bg-brand hover:opacity-90 text-black disabled:opacity-50'}`}
          >
            {lang === 'TR' ? 'Teklifi önizle' : 'Preview offer'}
          </button>

          {previewFallback === 'create' && (
            <div className="space-y-2">
              {previewWarning}
              <button type="button" onClick={onSendWithoutPreview} disabled={isContractLoading || !hasOnchainTradeId} className={secondaryClass}>
                {lang === 'TR' ? 'Önizlemesiz gönder' : 'Send without preview'}
              </button>
            </div>
          )}
        </div>
      )}


      <SettlementPreviewModal
        isOpen={previewOpen}
        onClose={() => { setPreviewOpen(false); settlementActions.resetAccept?.(); }}
        lang={lang}
        isLoading={isContractLoading || previewLoading}
        error={previewError}
        notice={previewMode === 'accept' ? settlementActions.acceptReviewMessage : ''}
        makerShareBps={previewMode === 'accept' ? (acceptShown?.makerShareBps ?? '—') : normalizedMakerShareBps}
        takerShareBps={previewMode === 'accept' ? (acceptShown?.takerShareBps ?? '—') : normalizedTakerShareBps}
        previewData={previewData}
        onConfirm={previewMode === 'accept'
          ? onConfirmAccept
          : onConfirmCreate}
        confirmLabel={previewMode === 'accept'
          ? (acceptReviewChanged
            ? (lang === 'TR' ? 'Güncel teklifi onayla' : 'Confirm updated offer')
            : (lang === 'TR' ? 'Kabul et ve zincire gönder' : 'Accept and submit on-chain'))
          : (lang === 'TR' ? 'Teklifi zincire gönder' : 'Submit proposal on-chain')}
        disableConfirm={previewLoading || (Boolean(previewError) && !acceptReviewChanged) || !hasOnchainTradeId
          || (previewMode === 'accept' && Boolean(settlementActions.acceptReview) && !acceptReviewChanged)}
        userRole={chainRole}
        tokenSymbol={activeTrade?.crypto || 'USDT'}
        decimals={activeTrade?.tokenDecimals ?? 6}
      />
    </div>
  );
}
