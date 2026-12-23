import React from 'react';
import {
  checkLiveProposalForAccept,
  getSettlementActionContext,
  normalizeLiveProposal,
  validateSettlementProposalInput,
  validateSettlementTradeId,
} from './settlementActionModel';
import { getChainNowMs } from '../../clock';
import { assertTradeMatchesChain, buildDisplayedTrade, resolveChainRole } from '../../chainGuards';

const getErrorMessage = (err, lang) => (
  err?.shortMessage || err?.reason || err?.message || (lang === 'TR' ? 'Settlement işlemi başarısız.' : 'Settlement transaction failed.')
);

// [TR] Kabul/önizleme anındaki canlı teklif kontrolü TIKLAMA anındaki zincir saatiyle yapılır; kartın saniyelik
//      nowTs state'i bayat olabilir.
// [EN] The live-offer check at preview/accept time uses the chain clock at CLICK time, not the card's 1s nowTs state.
const chainNowSec = () => Math.floor(getChainNowMs() / 1000);

export const useSettlementActions = ({
  activeTrade,
  userRole,
  address,
  lang = 'EN',
  contractFns = {},
  fetchMyTrades,
  showToast,
  isContractLoading,
  setIsContractLoading,
  nowTs,
}) => {
  // [TR] nowTs bağımlılığı şart: yoksa süre dolunca bağlam bayat kalır ve "süresi doldu" butonu pasif görünür.
  // [EN] nowTs must be a dependency, otherwise the context goes stale at expiry and the expire button stays disabled.
  const context = React.useMemo(
    () => getSettlementActionContext({ activeTrade, userRole, address, ...(Number.isFinite(nowTs) ? { nowTs } : {}) }),
    [activeTrade, userRole, address, nowTs],
  );

  // [TR] F3: kullanıcının onayladığı (önizlediği) teklifin zincirdeki anlık görüntüsü + değişiklik bilgisi.
  // [EN] F3: on-chain snapshot of the offer the user confirmed/previewed, plus change-review info.
  const [acceptSnapshot, setAcceptSnapshot] = React.useState(null);
  const [acceptReview, setAcceptReview] = React.useState(null);

  const readLiveProposal = React.useCallback(async (tradeId) => {
    if (typeof contractFns.getSettlementProposal !== 'function') return null;
    try {
      return await contractFns.getSettlementProposal(tradeId);
    } catch {
      return null;
    }
  }, [contractFns]);

  const refreshTradesAfterTx = React.useCallback(async () => {
    await fetchMyTrades?.();
  }, [fetchMyTrades]);

  const runTx = React.useCallback(async (fn, successMessage) => {
    try {
      setIsContractLoading(true);
      await fn();
    } catch (err) {
      showToast(getErrorMessage(err, lang), 'error');
      setIsContractLoading(false);
      return false;
    }
    // [TR] F3-05: Tx zincirde başarılı; liste yenileme hatası "işlem başarısız" olarak gösterilmez.
    // [EN] F3-05: the tx succeeded on-chain; a list-refresh failure must not surface as "transaction failed".
    showToast(successMessage, 'success');
    try {
      await refreshTradesAfterTx();
    } catch {
      showToast(lang === 'TR' ? 'İşlem başarılı; liste yenilenemedi, sayfayı yenileyin.' : 'Transaction succeeded; the list could not be refreshed, please reload.', 'info');
    } finally {
      setIsContractLoading(false);
    }
    return true;
  }, [lang, refreshTradesAfterTx, setIsContractLoading, showToast]);

  // [TR] "Siz" kim: yalnız zincirdeki getTrade maker/taker'dan. Backend/ekran rolü kullanılmaz.
  // [EN] "You" comes only from the on-chain getTrade maker/taker, never from the backend role.
  const getTradeRef = React.useRef(contractFns.getTrade);
  getTradeRef.current = contractFns.getTrade;
  const hasTradeReader = typeof contractFns.getTrade === 'function';
  const roleTradeId = validateSettlementTradeId({ tradeId: context.onchainTradeId, lang }) ? null : String(context.onchainTradeId);
  const roleKey = `${roleTradeId ?? ''}:${String(address || '').toLowerCase()}`;
  const [roleState, setRoleState] = React.useState({ key: null, role: null });
  const [roleAttempt, setRoleAttempt] = React.useState(0);
  React.useEffect(() => {
    let alive = true;
    (async () => {
      let role = null;
      if (hasTradeReader && roleTradeId && address) {
        try { role = resolveChainRole(await getTradeRef.current(BigInt(roleTradeId)), address); } catch { role = null; }
      }
      if (alive) setRoleState({ key: roleKey, role });
    })();
    return () => { alive = false; };
  }, [roleKey, roleTradeId, address, hasTradeReader, roleAttempt]);
  const chainRole = roleState.key === roleKey ? roleState.role : null;
  const roleLoading = roleState.key !== roleKey;
  const retryRole = React.useCallback(() => {
    setRoleState({ key: null, role: null });
    setRoleAttempt((n) => n + 1);
  }, []);
  const canPropose = context.canPropose && Boolean(chainRole);
  const canAccept = context.canAccept && Boolean(chainRole);

  // [TR] İmzadan önce zincir doğrulaması; hata runTx tarafından gösterilir ve imza istenmez.
  // [EN] Chain check before signing; runTx surfaces the error and nothing is signed.
  const verifyOnChain = React.useCallback((tradeId, expectedRole) => (
    (contractFns.chainGuard || assertTradeMatchesChain)({
      getTrade: contractFns.getTrade,
      onchainId: tradeId,
      viewer: address,
      expectedRole,
      displayed: buildDisplayedTrade(activeTrade, expectedRole, contractFns.supportedTokenAddresses),
      lang,
    })
  ), [activeTrade, address, contractFns, lang]);

  const block = React.useCallback((message) => {
    showToast(message, 'error');
    return false;
  }, [showToast]);

  const roleBlockedMessage = lang === 'TR' ? 'Rolünüz zincirden doğrulanamadı.' : 'Your role could not be verified on-chain.';

  const requireTradeId = React.useCallback(() => {
    const error = validateSettlementTradeId({ tradeId: context.onchainTradeId, lang });
    if (error) return { error };
    return { tradeId: BigInt(context.onchainTradeId) };
  }, [context.onchainTradeId, lang]);

  const propose = React.useCallback(async ({ makerShareBps, expiresAt }) => {
    if (isContractLoading) return false;
    if (!context.canPropose) {
      return block(lang === 'TR' ? 'Settlement teklifi şu anda oluşturulamaz.' : 'Settlement proposal cannot be created now.');
    }
    const validationError = validateSettlementProposalInput({
      tradeId: context.onchainTradeId,
      makerShareBps,
      expiresAt,
      nowTs: chainNowSec(),
      lang,
    });
    if (validationError) return block(validationError);
    if (!chainRole) return block(roleBlockedMessage);
    return runTx(
      async () => {
        await verifyOnChain(BigInt(context.onchainTradeId), chainRole);
        await contractFns.proposeSettlement(BigInt(context.onchainTradeId), Number(makerShareBps), Number(expiresAt));
      },
      lang === 'TR' ? 'Settlement teklifi zincire gönderildi.' : 'Settlement proposal submitted on-chain.',
    );
  }, [block, chainRole, context.canPropose, context.onchainTradeId, roleBlockedMessage, contractFns, isContractLoading, lang, runTx, verifyOnChain]);

  const reviewMessage = React.useCallback((reason) => {
    const tr = lang === 'TR';
    if (reason === 'UNREADABLE') return tr ? 'Teklif zincirden okunamadı; güvenli biçimde kabul edilemez. Tekrar deneyin.' : 'The offer could not be read from the chain, so it cannot be accepted safely. Try again.';
    if (reason === 'NOT_PROPOSED') return tr ? 'Teklif artık aktif değil (geri çekilmiş, reddedilmiş ya da sonuçlanmış). Sayfayı yenileyin.' : 'The offer is no longer active (withdrawn, rejected or finalized). Refresh the page.';
    if (reason === 'EXPIRED') return tr ? 'Teklifin süresi doldu; kabul edilemez.' : 'The offer has expired and cannot be accepted.';
    return tr ? 'Teklif siz onaylamadan değişti. Güncel değerleri kontrol edip yeniden onaylayın.' : 'The offer changed before you confirmed. Check the current values and confirm again.';
  }, [lang]);

  // [TR] Önizleme adımı: güncel teklifi zincirden okur ve kullanıcının göreceği/onaylayacağı değeri sabitler.
  // [EN] Preview step: reads the live offer and pins the values the user will see and confirm.
  const prepareAccept = React.useCallback(async () => {
    const { tradeId, error } = requireTradeId();
    if (error) return { ok: false, error };
    const live = await readLiveProposal(tradeId);
    const nowSec = chainNowSec();
    const normalized = normalizeLiveProposal(live);
    const check = checkLiveProposalForAccept({
      live,
      expected: normalized ? { id: normalized.id, makerShareBps: normalized.makerShareBps } : null,
      nowTs: nowSec,
    });
    if (!check.ok) {
      setAcceptSnapshot(null);
      setAcceptReview({ reason: check.reason, live: check.live });
      return { ok: false, error: reviewMessage(check.reason), reason: check.reason };
    }
    setAcceptReview(null);
    setAcceptSnapshot({ id: check.live.id, makerShareBps: check.live.makerShareBps });
    return { ok: true, live: check.live };
  }, [readLiveProposal, requireTradeId, reviewMessage]);

  // [TR] Değişiklik sonrası kullanıcı güncel teklifi bilerek onaylar (tx göndermez; yalnız anlık görüntüyü günceller).
  // [EN] After a change the user knowingly re-confirms the live offer (no tx; only refreshes the snapshot).
  const confirmAcceptReview = React.useCallback(() => {
    if (acceptReview?.reason !== 'CHANGED' || !acceptReview.live) return null;
    const live = acceptReview.live;
    setAcceptSnapshot({ id: live.id, makerShareBps: live.makerShareBps });
    setAcceptReview(null);
    return live;
  }, [acceptReview]);

  // [TR] Modal kapanınca sabitlenen anlık görüntü ve inceleme sıfırlanır; bayat snapshot sonraki kabulü etkilemez.
  // [EN] Closing the modal clears the pinned snapshot and review so a stale snapshot cannot affect a later accept.
  const resetAccept = React.useCallback(() => {
    setAcceptSnapshot(null);
    setAcceptReview(null);
  }, []);

  const accept = React.useCallback(async () => {
    if (isContractLoading) return false;
    if (!context.canAccept) return block(lang === 'TR' ? 'Settlement teklifi kabul edilemez.' : 'Settlement proposal cannot be accepted.');
    const { tradeId, error } = requireTradeId();
    if (error) return block(error);
    if (!chainRole) return block(roleBlockedMessage);
    // [TR] Kabul edilecek değer: önizlemede sabitlenen; yoksa ekrandaki (backend) teklif.
    const expected = acceptSnapshot || (context.proposal
      ? { id: context.proposal.id ?? context.proposal.proposal_id ?? null, makerShareBps: context.proposal.makerShareBps ?? context.proposal.maker_share_bps }
      : null);
    const live = await readLiveProposal(tradeId);
    const nowSec = chainNowSec();
    const check = checkLiveProposalForAccept({ live, expected, nowTs: nowSec });
    if (!check.ok) {
      setAcceptReview({ reason: check.reason, live: check.live });
      return block(reviewMessage(check.reason));
    }
    setAcceptReview(null);
    return runTx(
      async () => {
        await verifyOnChain(tradeId, chainRole);
        await contractFns.acceptSettlement(tradeId, check.live.id);
      },
      lang === 'TR' ? 'Settlement kabul edildi ve işlem on-chain kapanacak.' : 'Settlement accepted; trade will close on-chain.',
    );
  }, [acceptSnapshot, block, chainRole, context.canAccept, context.proposal, roleBlockedMessage, contractFns, isContractLoading, lang, readLiveProposal, requireTradeId, reviewMessage, runTx, verifyOnChain]);

  const reject = React.useCallback(async () => {
    if (isContractLoading) return false;
    if (!context.canReject) return block(lang === 'TR' ? 'Settlement teklifi reddedilemez.' : 'Settlement proposal cannot be rejected.');
    const { tradeId, error } = requireTradeId();
    if (error) return block(error);
    return runTx(
      async () => {
        await verifyOnChain(tradeId, chainRole || 'party');
        await contractFns.rejectSettlement(tradeId);
      },
      lang === 'TR' ? 'Settlement teklifi reddedildi.' : 'Settlement proposal rejected.',
    );
  }, [block, chainRole, context.canReject, contractFns, isContractLoading, lang, requireTradeId, runTx, verifyOnChain]);

  const withdraw = React.useCallback(async () => {
    if (isContractLoading) return false;
    if (!context.canWithdraw) return block(lang === 'TR' ? 'Settlement teklifi geri çekilemez.' : 'Settlement proposal cannot be withdrawn.');
    const { tradeId, error } = requireTradeId();
    if (error) return block(error);
    return runTx(
      async () => {
        await verifyOnChain(tradeId, chainRole || 'party');
        await contractFns.withdrawSettlement(tradeId);
      },
      lang === 'TR' ? 'Settlement teklifi geri çekildi.' : 'Settlement proposal withdrawn.',
    );
  }, [block, chainRole, context.canWithdraw, contractFns, isContractLoading, lang, requireTradeId, runTx, verifyOnChain]);

  const expire = React.useCallback(async () => {
    if (isContractLoading) return false;
    if (!context.canExpire) return block(lang === 'TR' ? 'Settlement teklifi süresi dolmuş olarak işaretlenemez.' : 'Settlement proposal cannot be marked expired.');
    const { tradeId, error } = requireTradeId();
    if (error) return block(error);
    return runTx(
      async () => {
        await verifyOnChain(tradeId, null);
        await contractFns.expireSettlement(tradeId);
      },
      lang === 'TR' ? 'Settlement teklifi süresi doldu olarak işaretlendi.' : 'Settlement proposal marked expired.',
    );
  }, [block, context.canExpire, contractFns, isContractLoading, lang, requireTradeId, runTx, verifyOnChain]);

  return React.useMemo(() => ({
    ...context,
    canPropose,
    canAccept,
    chainRole,
    roleLoading,
    retryRole,
    propose,
    accept,
    prepareAccept,
    confirmAcceptReview,
    resetAccept,
    acceptSnapshot,
    acceptReview,
    acceptReviewMessage: acceptReview ? reviewMessage(acceptReview.reason) : '',
    reject,
    withdraw,
    expire,
  }), [canPropose, canAccept, chainRole, roleLoading, retryRole, accept, acceptReview, acceptSnapshot, confirmAcceptReview, resetAccept, context, expire, prepareAccept, propose, reject, reviewMessage, withdraw]);
};

export default useSettlementActions;
