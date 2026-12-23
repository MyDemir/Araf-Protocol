import { CalendarClock, CheckCircle2, Gift, Hourglass, LoaderCircle, RefreshCw, TimerOff } from 'lucide-react';
import React from 'react';
import { buildApiUrl } from '../../apiConfig';
import { fetchJsonWithTimeout } from '../../fetchWithTimeout';
import { formatTokenAmount } from '../../orderUiModel';
import { useRewardsContract } from '../../../hooks/useRewardsContract';
import { deriveEpochReward, REWARD_STATUS, summarizeRewards } from './rewardsModel';
import { fmtBps, localeOf, tx } from '../../copy';

const TOKEN_ADDRESSES = {
  USDT: import.meta.env.VITE_USDT_ADDRESS || '',
  USDC: import.meta.env.VITE_USDC_ADDRESS || '',
};
const EPOCHS_BACK = 5;
const NOT_CONFIGURED = 'rewards_not_configured';
// [TR] Geçmiş ucunun izin verdiği en büyük sayfa. [EN] Largest page the history endpoint allows.
const RECORD_HISTORY_LIMIT = 50;
const NO_TRADES = [];
// [TR] Diğer kapanışların ağırlığı 0'dır (ArafRewards.sol:334-354); onlar için kayıt düğmesi gösterilmez.
// [EN] Other close types carry zero weight (ArafRewards.sol:334-354), so no record button for them.
const REWARDABLE_RESOLUTIONS = new Set(['MANUAL_RELEASE', 'PARTIAL_SETTLEMENT']);

// [TR] Backend aynasındaki kapanış zamanından kayıt penceresinin sonu; süreler kontrattan (timing) gelir.
//      ArafRewards._recordingDeadline: (dönem + 1) * epochDuration + claimDelay. Bilinmiyorsa null.
// [EN] Recording window end from the mirrored close time; durations come from the contract (timing).
const recordingDeadline = (trade, timing) => {
  const resolvedAt = Math.floor(new Date(trade?.timers?.resolved_at || 0).getTime() / 1000);
  const dur = Number(timing?.epochDuration);
  if (!(resolvedAt > 0) || !(dur > 0) || timing?.claimDelay == null) return null;
  return (Math.floor(resolvedAt / dur) + 1) * dur + Number(timing.claimDelay);
};

// [TR] Toplu okuma varsa (canlı hook: multicall) onu kullanır; yoksa (UI Lab okuyucusu, testler) tek tek okur.
// [EN] Uses the batched reader when present (live hook: multicall); otherwise per-call reads (UI Lab reader, tests).
export const loadRewardsSnapshot = async (rewards, address, tokens) => {
  if (typeof rewards.readSnapshot === 'function') {
    return rewards.readSnapshot({ user: address, tokens: tokens.map(([, addr]) => addr), epochsBack: EPOCHS_BACK });
  }
  const [cur, epochDuration, claimDelay, claimWindow] = await Promise.all([
    rewards.currentEpoch(), rewards.epochDuration(), rewards.claimDelay(), rewards.claimWindow(),
  ]);
  const current = BigInt(cur);
  const timing = { epochDuration: BigInt(epochDuration), claimDelay: BigInt(claimDelay), claimWindow: BigInt(claimWindow) };
  const epochNumbers = [];
  for (let i = 0n; i <= BigInt(EPOCHS_BACK) && current - i >= 0n; i += 1n) epochNumbers.push(current - i);
  const epochs = await Promise.all(epochNumbers.map(async (epoch) => {
    const [totalWeight, userWeight] = await Promise.all([rewards.totalWeight(epoch), rewards.userWeight(epoch, address)]);
    const perToken = await Promise.all(tokens.map(async ([, token]) => {
      const [pool, finalized, claimed] = await Promise.all([
        rewards.epochRewardPool(epoch, token), rewards.epochTokenFinalized(epoch, token), rewards.hasClaimed(epoch, address, token),
      ]);
      return { token, pool, finalized, claimed };
    }));
    return { epoch, totalWeight, userWeight, tokens: perToken };
  }));
  return { current, timing, chainNow: null, epochs };
};

const fmtAmount = (raw, decimals = 6) => formatTokenAmount(raw, decimals, 2);
const fmtPct = (bps, lang) => fmtBps(bps, lang, Number(bps) < 100 ? 2 : 1);
const fmtDate = (sec, lang) => new Date(Number(sec) * 1000).toLocaleDateString(localeOf(lang), { day: 'numeric', month: 'short' });
const durDays = (sec, lang) => { const d = Number(sec) / 86400; return d >= 1 ? tx(lang, `${d} gün`, `${d} days`) : tx(lang, `${Number(sec) / 3600} saat`, `${Number(sec) / 3600} hours`); };
const fmtDateTime = (sec, lang) => new Date(Number(sec) * 1000).toLocaleString(localeOf(lang), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

const STATUS_META = {
  [REWARD_STATUS.ACCRUING]: { icon: Hourglass, tone: 'text-info bg-info/10 border-info/30', TR: 'Birikiyor', EN: 'Accruing' },
  [REWARD_STATUS.RECORDING]: { icon: CalendarClock, tone: 'text-warning bg-warning/10 border-warning/30', TR: 'Kesinleşiyor', EN: 'Finalizing' },
  [REWARD_STATUS.CLAIMABLE]: { icon: Gift, tone: 'text-success bg-success/10 border-success/30', TR: 'Talep edilebilir', EN: 'Claimable' },
  [REWARD_STATUS.CLAIMED]: { icon: CheckCircle2, tone: 'text-textSecondary bg-elevated border-borderSubtle', TR: 'Alındı', EN: 'Claimed' },
  [REWARD_STATUS.EXPIRED]: { icon: TimerOff, tone: 'text-textMuted bg-elevated border-borderSubtle', TR: 'Süresi doldu', EN: 'Expired' },
};

/**
 * [TR] Ödüller (Proof of Peace airdrop'u). Her dönem ve token için kontrattan: kullanıcı/toplam ağırlık,
 *      havuz, finalize ve talep durumu okunur; hak edilen tutar kontratın claim formülüyle hesaplanır.
 *      Alınanlar backend RewardClaim aynasından gelir. Önceden yalnız bir önceki dönemin talep edilebilir
 *      tutarı görünüyordu; hak kazanılan pay, havuz ve geçmiş hiç gösterilmiyordu.
 * [EN] Rewards (Proof of Peace airdrop): per-epoch share, pool, entitled amount and status from the contract;
 *      claimed history from the backend mirror. Sponsors cannot select recipients, weights, outcomes,
 *      multipliers, or claim lists.
 */
export const RewardsPanel = ({ lang = 'EN', address, showToast, tokenDecimalsMap = {}, rewardsReader = null, fetchClaimHistory = null, fetchTradeHistory = null, tradeHistory = NO_TRADES, now: nowOverride = null, authenticatedFetch = null }) => {
  const liveReader = useRewardsContract();
  const rewards = rewardsReader || liveReader;
  const tokens = React.useMemo(
    () => Object.entries(rewardsReader?.tokens || TOKEN_ADDRESSES).filter(([, addr]) => /^0x[0-9a-fA-F]{40}$/.test(addr)),
    [rewardsReader],
  );
  const [state, setState] = React.useState({ status: 'loading', rows: [], currentEpoch: null, timing: null, error: null });
  const [history, setHistory] = React.useState([]);
  const [busyKey, setBusyKey] = React.useState(null);
  const [refreshKey, setRefreshKey] = React.useState(0);
  const [unrecorded, setUnrecorded] = React.useState({ owner: null, trades: [] });
  // [TR] Bu oturumda kaydedilenler; yenilemede satır kaybolmasın diye ref, çizim için state.
  const recordedRef = React.useRef(new Set());
  const [recordedNow, setRecordedNow] = React.useState(() => new Set());
  const decimalsOf = (sym) => Number(tokenDecimalsMap?.[sym]) || 6;
  const symbolOfAddress = React.useCallback((addr) => {
    const hit = tokens.find(([, a]) => a.toLowerCase() === String(addr || '').toLowerCase());
    return hit ? hit[0] : null;
  }, [tokens]);

  // [TR] P4 — `lang` bağımlılıkta değil: dil değişince zincir okuması tekrarlanmasın; hata metni render'da çevrilir.
  //      Okuma toplu (multicall) yapılır; dönem/talep penceresi tarayıcı saatine değil zincir saatine göre hesaplanır.
  // [EN] P4 — `lang` is not a dependency: switching language must not refetch chain data (the error text is translated
  //      at render time). Reads are batched (multicall); epoch/claim windows use chain time, not the browser clock.
  React.useEffect(() => {
    let cancelled = false;
    if (!address) return undefined;
    if (!rewards.isConfigured) { setState({ status: 'error', rows: [], error: NOT_CONFIGURED }); return undefined; }
    if (!rewards.isSupportedChain) { setState({ status: 'blocked', rows: [], error: null }); return undefined; }
    (async () => {
      try {
        setState((s) => ({ ...s, status: s.rows.length ? 'refreshing' : 'loading', error: null }));
        const snapshot = await loadRewardsSnapshot(rewards, address, tokens);
        const localNow = Math.floor(Date.now() / 1000);
        const chainNow = nowOverride ?? snapshot.chainNow ?? localNow;
        const rows = snapshot.epochs.flatMap((e) => tokens.map(([symbol, token], ti) => {
          const t = e.tokens[ti];
          return { symbol, token, ...deriveEpochReward({ epoch: e.epoch, now: chainNow, timing: snapshot.timing, totalWeight: e.totalWeight, userWeight: e.userWeight, pool: t.pool, finalized: t.finalized, claimed: t.claimed }) };
        }));
        // [TR] Zincir-yerel saat farkı: render sırasında "kalan gün" hesabı da zincir saatine dayansın.
        const clockOffsetSec = nowOverride != null ? 0 : chainNow - localNow;
        if (!cancelled) setState({ status: 'ready', rows, currentEpoch: snapshot.current, timing: snapshot.timing, clockOffsetSec, error: null });
      } catch (err) {
        if (!cancelled) setState((s) => ({ ...s, status: 'error', error: err?.shortMessage || err?.message || 'read_failed' }));
      }
    })();
    return () => { cancelled = true; };
  }, [rewards, address, tokens, refreshKey, nowOverride]);

  React.useEffect(() => {
    let cancelled = false;
    if (!address) return undefined;
    const load = fetchClaimHistory || (async (wallet) => {
      // [TR] F4-12/F4-13: zaman aşımlı (gövde dahil) istek; cüzdan yol parçası olarak kodlanır.
      const { res, data } = await fetchJsonWithTimeout(() => buildApiUrl(`rewards/${encodeURIComponent(wallet)}/history`), { credentials: 'include' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return data?.claims || [];
    });
    load(address)
      .then((claims) => { if (!cancelled) setHistory(claims.map((c) => ({ ...c, symbol: symbolOfAddress(c.token) })).filter((c) => c.symbol)); })
      .catch(() => { if (!cancelled) setHistory([]); });
    return () => { cancelled = true; };
  }, [address, fetchClaimHistory, symbolOfAddress, refreshKey]);

  // [TR] Kaydedilmemiş kapanışlar: işlem listesi geçmiş ucundan (+ profilin elindeki sayfa), kayıt durumu kontrattan.
  //      Okunamayan ya da penceresi bilinmeyen işlem için düğme gösterilmez.
  // [EN] Unrecorded closes: trades from the history endpoint (+ the page the profile holds), recorded state from the
  //      contract. No button when the state cannot be read or the window is unknown.
  React.useEffect(() => {
    let cancelled = false;
    if (!address || !state.timing || !rewards.isConfigured || !rewards.isSupportedChain || typeof rewards.isTradeRecorded !== 'function') return undefined;
    // [TR] Oturumlu uç: authenticatedFetch (oturum yenileme + cüzdan başlığı). [EN] Authenticated endpoint.
    const load = fetchTradeHistory || (async () => {
      if (typeof authenticatedFetch !== 'function') return [];
      const res = await authenticatedFetch(buildApiUrl(`trades/history?page=1&limit=${RECORD_HISTORY_LIMIT}`));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      return data?.trades || [];
    });
    (async () => {
      const fetched = await load(address).catch(() => []);
      const me = address.toLowerCase();
      const now = nowOverride ?? (Math.floor(Date.now() / 1000) + (state.clockOffsetSec || 0));
      const byId = new Map();
      [...fetched, ...(tradeHistory || [])].forEach((trade) => {
        const id = String(trade?.onchain_escrow_id ?? '');
        const mine = [trade?.maker_address, trade?.taker_address].some((a) => String(a || '').toLowerCase() === me);
        const deadline = recordingDeadline(trade, state.timing);
        // [TR] Tier 0 kaydını kontrat reddeder (TierZeroNotRewardable).
        if (!/^\d+$/.test(id) || !mine || trade.status !== 'RESOLVED' || !REWARDABLE_RESOLUTIONS.has(trade.resolution_type) || Number(trade.tier) === 0 || deadline == null || now >= deadline) return;
        byId.set(id, { id, deadline });
      });
      const checked = await Promise.all([...byId.values()].map(async (trade) => {
        if (recordedRef.current.has(trade.id)) return trade;
        try { return (await rewards.isTradeRecorded(trade.id)) ? null : trade; } catch { return null; }
      }));
      if (!cancelled) setUnrecorded({ owner: address, trades: checked.filter(Boolean) });
    })();
    return () => { cancelled = true; };
  }, [address, rewards, state.timing, state.clockOffsetSec, tradeHistory, fetchTradeHistory, authenticatedFetch, nowOverride]);

  const handleRecord = async (id) => {
    const markRecorded = () => {
      recordedRef.current.add(id);
      setRecordedNow(new Set(recordedRef.current));
    };
    try {
      setBusyKey(`record-${id}`);
      await rewards.recordTradeOutcome(id);
      markRecorded();
      showToast?.(tx(lang, 'İşlem sonucu ödül için kaydedildi.', 'Trade outcome recorded for rewards.'), 'success');
      setRefreshKey((k) => k + 1);
    } catch (err) {
      // [TR] Relayer araya girmiş olabilir; son sözü kontrat söyler.
      if (await rewards.isTradeRecorded(id).catch(() => false)) markRecorded();
      else showToast?.(err?.shortMessage || err?.message || tx(lang, 'Kayıt başarısız.', 'Recording failed.'), 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleClaim = async (row) => {
    const key = `${row.epoch}-${row.symbol}`;
    try {
      setBusyKey(key);
      // [TR] Dönem finalize edilmediyse önce herkese açık finalize (owner beklenmez), sonra claim.
      if (row.needsFinalize && !(await rewards.epochTokenFinalized(row.epoch, row.token))) {
        await rewards.finalizeEpochToken(row.epoch, row.token);
      }
      await rewards.claim(row.epoch, row.token);
      showToast?.(tx(lang, 'Ödül cüzdanınıza gönderildi.', 'Reward sent to your wallet.'), 'success');
      setRefreshKey((k) => k + 1);
    } catch (err) {
      showToast?.(err?.shortMessage || err?.message || tx(lang, 'Talep başarısız.', 'Claim failed.'), 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const summary = summarizeRewards({ rows: state.rows, claimHistory: history, currentEpoch: state.currentEpoch });
  // [TR] F4-12: Ayna (backend) gerçeklik kaynağı değildir; yeni claim henüz indekslenmediyse "toplam alınan" zincirdeki
  //      CLAIMED satırlarının toplamının altına düşmez: token başına max(zincir CLAIMED, ayna). Kontrat otoritedir.
  // [EN] F4-12: the mirror is not authoritative; total received never drops below the on-chain CLAIMED rows.
  if (history.length) {
    const chain = summarizeRewards({ rows: state.rows, claimHistory: [], currentEpoch: state.currentEpoch });
    for (const [sym, b] of Object.entries(chain.byToken)) {
      const target = (summary.byToken[sym] ||= { claimable: 0n, claimed: 0n, currentEstimate: 0n });
      if (b.claimed > target.claimed) target.claimed = b.claimed;
    }
  }
  const currentRows = state.rows.filter((r) => state.currentEpoch != null && r.epoch === state.currentEpoch);
  const pastRows = state.rows.filter((r) => state.currentEpoch == null || r.epoch !== state.currentEpoch);
  const pastEpochs = [...new Set(pastRows.map((r) => r.epoch.toString()))];
  const epochRowsAll = (e) => pastRows.filter((r) => r.epoch.toString() === e);
  // [TR] Havuzu boş ve alınmamış token satırı ("≥ 0 USDC · havuz 0") bilgi taşımaz; gizlenir.
  const visible = (r) => r.pool > 0n || r.status === REWARD_STATUS.CLAIMED;
  // [TR] Talep kalemleri ayrı listelenir; geçmiş yalnız bilgi amaçlıdır (alındı / süresi doldu / pay yok).
  const nowSec = nowOverride ?? (Math.floor(Date.now() / 1000) + (state.clockOffsetSec || 0));
  const claimableRows = pastRows.filter((r) => r.status === REWARD_STATUS.CLAIMABLE && r.amount > 0n);
  const recordingRows = pastRows.filter((r) => r.status === REWARD_STATUS.RECORDING && visible(r));
  const HISTORY_STATES = new Set([REWARD_STATUS.CLAIMED, REWARD_STATUS.EXPIRED, REWARD_STATUS.NONE]);
  const historyEpochs = pastEpochs.filter((e) => epochRowsAll(e).some((r) => HISTORY_STATES.has(r.status)));
  const historyRowsOf = (e) => epochRowsAll(e).filter((r) => (r.status === REWARD_STATUS.CLAIMED || r.status === REWARD_STATUS.EXPIRED) && visible(r));
  const sumLine = (field) => tokens.map(([sym]) => `${fmtAmount(summary.byToken[sym]?.[field] ?? 0n, decimalsOf(sym))} ${sym}`).join(' · ');
  const current = currentRows[0];
  // [TR] Başka cüzdanın listesi gösterilmez; bu oturumda kaydedilen satır pencere boyunca "Kaydedildi" kalır.
  const recordRows = (unrecorded.owner === address ? unrecorded.trades : []).filter((r) => nowSec < r.deadline);

  return (
    <div className="grid gap-3 max-w-4xl" data-testid="profile-rewards">
      <section className="bg-surface border border-borderSubtle rounded-xl p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-textPrimary flex items-center gap-2"><Gift className="w-4 h-4 text-brand" strokeWidth={1.8} aria-hidden="true" />{tx(lang, 'Barış ödülleri (airdrop)', 'Proof of Peace rewards (airdrop)')}</h3>
            <p className="text-sm text-textMuted mt-1 max-w-xl">
              {tx(lang,
                'Tier 1+ emirlerden doğan ve temiz kapanan işlemler ağırlık kazandırır; havuz, dönemin toplam ağırlığına göre paylaştırılır. Sponsorlar alıcı, ağırlık veya çarpan seçemez.',
                'Cleanly closed trades from Tier 1+ orders earn weight; each epoch pool is split by total weight. Sponsors cannot select recipients, weights, outcomes, multipliers, or claim lists.')}
            </p>
          </div>
          <button type="button" onClick={() => setRefreshKey((k) => k + 1)} disabled={state.status === 'loading' || state.status === 'refreshing'} aria-label={tx(lang, 'Yenile', 'Refresh')} className="shrink-0 p-2 rounded-lg border border-borderSubtle text-textMuted hover:text-textPrimary hover:bg-elevated disabled:opacity-50">
            <RefreshCw className={`w-4 h-4 ${state.status === 'refreshing' ? 'animate-spin' : ''}`} strokeWidth={1.8} aria-hidden="true" />
          </button>
        </div>

        {state.status === 'blocked' && <p className="mt-3 text-sm text-warning">{tx(lang, 'Bu ağda ödüller kullanılamıyor. Cüzdanı doğru ağa geçirin.', 'Rewards are unavailable on this network. Switch your wallet network.')}</p>}
        {state.status === 'error' && <p className="mt-3 text-sm text-danger bg-danger/10 border border-danger/40 rounded-lg p-2">{tx(lang, 'Ödül verisi okunamadı', 'Could not read rewards')}: {state.error === NOT_CONFIGURED ? tx(lang, 'Ödül kontratı yapılandırılmadı.', 'Rewards contract not configured.') : String(state.error)}</p>}

        {(state.status === 'ready' || state.status === 'refreshing' || state.status === 'loading') && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 mt-4" data-testid="rewards-summary">
            {[
              { k: 'claimable', label: tx(lang, 'Talep edilebilir', 'Claimable now'), value: sumLine('claimable'), tone: 'text-success' },
              { k: 'claimed', label: tx(lang, 'Toplam alınan', 'Total received'), value: sumLine('claimed'), tone: 'text-textPrimary' },
              { k: 'current', label: tx(lang, `Bu dönem payın ${fmtPct(summary.currentShareBps, lang)}`, `This epoch share ${fmtPct(summary.currentShareBps, lang)}`), value: sumLine('currentEstimate'), tone: 'text-info', hint: tx(lang, 'Tahmini; dönem bitince kesinleşir', 'Estimate; final after the epoch ends') },
            ].map((tile) => (
              <div key={tile.k} className="bg-elevated border border-borderSubtle rounded-lg px-3 py-2.5">
                <p className="text-[11px] font-semibold text-textMuted">{tile.label}</p>
                {state.status === 'loading' ? <div className="h-6 w-28 mt-1 rounded bg-surface animate-pulse" /> : <p className={`text-base font-bold tabular-nums ${tile.tone}`}>{tile.value}</p>}
                {tile.hint && <p className="text-[11px] text-textMuted">{tile.hint}</p>}
              </div>
            ))}
          </div>
        )}
      </section>

      {current && state.timing && (
        <section className="bg-surface border border-borderSubtle rounded-xl p-4" data-testid="rewards-current-epoch">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-sm font-bold text-textPrimary">{tx(lang, 'Bu dönem', 'This epoch')} <span className="text-textMuted font-normal">#{String(current.epoch)}</span></h3>
            <span className="text-xs text-textMuted whitespace-nowrap">{tx(lang, 'Bitiş', 'Ends')} {fmtDateTime(current.epochEnd, lang)}</span>
          </div>
          <div className="mt-3">
            <div className="flex justify-between text-xs mb-1.5">
              <span className="text-textSecondary">{tx(lang, 'Havuzdaki payın', 'Your share of the pool')}</span>
              <span className="font-semibold text-textPrimary tabular-nums">{fmtPct(current.shareBps, lang)}</span>
            </div>
            <div className="h-2 rounded-full bg-elevated border border-borderSubtle overflow-hidden"><div className="h-full bg-brand" style={{ width: `${Math.min(100, current.shareBps / 100)}%` }} /></div>
          </div>
          <div className="mt-3 divide-y divide-borderSubtle text-sm">
            {currentRows.filter((r) => r.pool > 0n).map((r) => (
              <div key={r.symbol} className="flex items-center justify-between py-2">
                <span className="text-textSecondary">{r.symbol} {tx(lang, 'havuzu', 'pool')} <span className="text-textMuted">· {fmtAmount(r.pool, decimalsOf(r.symbol))}</span></span>
                <span className="font-semibold tabular-nums text-textPrimary">≈ {fmtAmount(r.amount, decimalsOf(r.symbol))} {r.symbol}</span>
              </div>
            ))}
          </div>
          {current.userWeight === 0n && (
            <p className="mt-2 text-sm text-textMuted">{tx(lang, 'Bu dönem henüz ağırlığın yok. Tier 1+ emirlerden temiz kapanan işlemler pay kazandırır.', 'No weight yet this epoch. Clean trades from Tier 1+ orders earn a share.')}</p>
          )}
        </section>
      )}

      {state.timing && recordRows.length > 0 && (
        <section className="bg-surface border border-warning/40 rounded-xl p-4" data-testid="rewards-unrecorded">
          <h3 className="text-sm font-bold text-textPrimary">{tx(lang, 'Ödül kaydı bekleyen işlemler', 'Trades awaiting a reward record')}</h3>
          <p className="text-sm text-textMuted mt-0.5 mb-2">
            {tx(lang,
              'Normalde otomatik kaydedilir. Kayıt görünmüyorsa kendiniz kaydedebilirsiniz; gaz ücretini siz ödersiniz.',
              'Outcomes are normally recorded automatically. If yours is not, you can record it yourself; you pay the gas fee.')}
          </p>
          <div className="divide-y divide-borderSubtle">
            {recordRows.map((r) => (
              <div key={r.id} className="flex items-center justify-between gap-3 py-2.5" data-testid={`record-row-${r.id}`}>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-textPrimary">{tx(lang, 'İşlem', 'Trade')} <span className="font-mono">#{r.id}</span></p>
                  <p className="text-[11px] text-textMuted">{tx(lang, 'Son kayıt', 'Record by')} {fmtDateTime(r.deadline, lang)}</p>
                </div>
                {recordedNow.has(r.id) ? (
                  <span className="shrink-0 inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-md border text-success bg-success/10 border-success/30">
                    <CheckCircle2 className="w-3 h-3" strokeWidth={1.8} aria-hidden="true" />{tx(lang, 'Kaydedildi', 'Recorded')}
                  </span>
                ) : (
                  <button type="button" onClick={() => handleRecord(r.id)} disabled={Boolean(busyKey)} className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-brand text-black text-xs font-bold hover:opacity-90 disabled:opacity-50">
                    {busyKey === `record-${r.id}` ? <LoaderCircle className="w-3.5 h-3.5 animate-spin" strokeWidth={1.8} aria-hidden="true" /> : null}
                    {tx(lang, 'Ödül için kaydet', 'Record for rewards')}
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {state.timing && claimableRows.length > 0 && (
        <section className="bg-surface border border-success/40 rounded-xl p-4" data-testid="rewards-claimable">
          <h3 className="text-sm font-bold text-textPrimary">{tx(lang, 'Talep edilebilir ödüllerin', 'Rewards ready to claim')}</h3>
          <p className="text-sm text-textMuted mt-0.5 mb-2">
            {tx(lang,
              `Kontrat, biten dönemin ödülünü ${durDays(state.timing.claimDelay, lang)} sonra açar ve ${durDays(state.timing.claimWindow, lang)} talep edilebilir tutar. Süresi dolan pay sonraki döneme devredilir.`,
              `The contract opens a finished epoch's reward after ${durDays(state.timing.claimDelay, lang)} and keeps it claimable for ${durDays(state.timing.claimWindow, lang)}. Expired shares roll into a later epoch.`)}
          </p>
          <div className="divide-y divide-borderSubtle">
            {claimableRows.map((r) => {
              const busy = busyKey === `${r.epoch}-${r.symbol}`;
              const daysLeft = Math.max(0, Math.ceil((Number(r.claimCloseAt) - nowSec) / 86400));
              return (
                <div key={`${r.epoch}-${r.symbol}`} className="flex items-center justify-between gap-3 py-2.5" data-testid={`reward-row-${r.epoch}-${r.symbol}`}>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-textPrimary tabular-nums">{r.isEstimate ? '≥ ' : ''}{fmtAmount(r.amount, decimalsOf(r.symbol))} {r.symbol}</p>
                    <p className="text-[11px] text-textMuted">
                      {fmtDate(r.epochStart, lang)}–{fmtDate(r.epochEnd, lang)} · {tx(lang, 'pay', 'share')} {fmtPct(r.shareBps, lang)} ·{' '}
                      <span className={daysLeft <= 3 ? 'text-warning font-semibold' : ''}>{tx(lang, `son ${daysLeft} gün`, `${daysLeft} days left`)}</span>
                    </p>
                  </div>
                  <button type="button" onClick={() => handleClaim(r)} disabled={Boolean(busyKey)} className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-brand text-black text-xs font-bold hover:opacity-90 disabled:opacity-50">
                    {busy ? <LoaderCircle className="w-3.5 h-3.5 animate-spin" strokeWidth={1.8} aria-hidden="true" /> : null}
                    {tx(lang, 'Talep et', 'Claim')}
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {state.timing && recordingRows.length > 0 && (
        <section className="bg-surface border border-borderSubtle rounded-xl p-4" data-testid="rewards-recording">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-sm font-bold text-textPrimary">{tx(lang, 'Kesinleşen dönem', 'Epoch being finalized')}</h3>
            <span className="text-xs text-textMuted whitespace-nowrap">{tx(lang, 'Talep', 'Claims')} {fmtDateTime(recordingRows[0].claimOpenAt, lang)}</span>
          </div>
          <p className="text-sm text-textMuted mt-0.5">{tx(lang, 'Dönem bitti; kalan işlem sonuçları kaydediliyor. Tutar talep açılınca kesinleşir.', 'The epoch has ended; remaining outcomes are being recorded. The amount is final when claims open.')}</p>
          <div className="mt-2 divide-y divide-borderSubtle text-sm">
            {recordingRows.map((r) => (
              <div key={`${r.epoch}-${r.symbol}`} className="flex items-center justify-between py-2">
                <span className="text-textSecondary">{r.symbol} · {tx(lang, 'pay', 'share')} {fmtPct(r.shareBps, lang)}</span>
                <span className="font-semibold tabular-nums text-textPrimary">≥ {fmtAmount(r.amount, decimalsOf(r.symbol))} {r.symbol}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {state.timing && historyEpochs.length > 0 && (
        <section className="bg-surface border border-borderSubtle rounded-xl p-4" data-testid="rewards-epochs">
          <h3 className="text-sm font-bold text-textPrimary mb-2">{tx(lang, 'Dönem geçmişi', 'Epoch history')}</h3>
          <div className="divide-y divide-borderSubtle">
            {historyEpochs.map((e) => {
              const rows = historyRowsOf(e);
              const head = epochRowsAll(e)[0];
              return (
                <div key={e} className="flex items-start justify-between gap-3 py-2.5 text-sm">
                  <div className="min-w-0">
                    <p className="text-textSecondary">{fmtDate(head.epochStart, lang)}–{fmtDate(head.epochEnd, lang)} <span className="text-textMuted text-xs">#{e}</span></p>
                    {head.status !== REWARD_STATUS.NONE && <p className="text-[11px] text-textMuted">{tx(lang, 'Pay', 'Share')} {fmtPct(head.shareBps, lang)}</p>}
                  </div>
                  <div className="text-right space-y-1">
                    {head.status === REWARD_STATUS.NONE || rows.length === 0 ? (
                      <span className="text-xs text-textMuted">{tx(lang, 'Pay yok', 'No share')}</span>
                    ) : rows.map((r) => {
                      const meta = STATUS_META[r.status];
                      return (
                        <div key={r.symbol} className="flex items-center justify-end gap-2">
                          <span className={`tabular-nums ${r.status === REWARD_STATUS.EXPIRED ? 'text-textMuted line-through' : 'text-textPrimary'}`}>{fmtAmount(r.amount, decimalsOf(r.symbol))} {r.symbol}</span>
                          <span className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-md border ${meta.tone}`}>
                            <meta.icon className="w-3 h-3" strokeWidth={1.8} aria-hidden="true" />{meta[lang === 'TR' ? 'TR' : 'EN']}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {history.length > 0 && (
        <section className="bg-surface border border-borderSubtle rounded-xl p-4" data-testid="rewards-history">
          <h3 className="text-sm font-bold text-textPrimary mb-2">{tx(lang, 'Alınan ödüller', 'Received rewards')}</h3>
          <div className="divide-y divide-borderSubtle text-sm">
            {history.slice(0, 20).map((c) => (
              <div key={`${c.tx_hash}-${c.log_index}`} className="flex items-center justify-between py-2">
                <span className="text-textSecondary">{tx(lang, 'Dönem', 'Epoch')} {c.epoch} <span className="text-textMuted text-xs font-mono">· {String(c.tx_hash).slice(0, 10)}…</span></span>
                <span className="font-semibold tabular-nums text-success">+{fmtAmount(c.amount, decimalsOf(c.symbol))} {c.symbol}</span>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};

export default RewardsPanel;
