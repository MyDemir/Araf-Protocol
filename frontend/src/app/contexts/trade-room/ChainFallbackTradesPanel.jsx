import React from 'react';
import { getStateLabel } from '../../copy/states';
import { formatTokenAmount } from '../../orderUiModel';
import { tx as t } from '../../copy';

// [TR] Yedek mod iki nedenle açılır: sunucuya ulaşılamıyor (varsayılan) ya da imzalı oturum yok (signedOut).
// [EN] The fallback opens for two reasons: server unreachable (default) or no signed session (signedOut).
const signedOutText = (lang) => t(lang,
  'Oturum açmadınız. İşlemleriniz zincirden okunuyor; çıkış düğmeleri kontrata gider. Sohbet ve dekont için oturum açın.',
  'You are not signed in. Your trades are read from the chain; the exit buttons go to the contract. Sign in for chat and receipts.');

// [TR] Backend'e bağlı parçaların (ödeme bilgisi, sohbet, dekont) yerine gösterilen tek not.
// [EN] The single note shown in place of backend-bound parts (payment details, chat, receipt).
export const ChainFallbackNotice = ({ lang = 'EN', className = 'mb-4', signedOut = false }) => (
  <p data-testid="chain-fallback-notice" role="status" className={`${className} rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-textPrimary`}>
    {signedOut ? signedOutText(lang) : t(lang,
      'Sunucuya ulaşılamıyor; ödeme bilgileri gösterilemiyor. Kontrat işlemleri çalışır.',
      'The server is unreachable; payment details cannot be shown. Contract actions still work.')}
  </p>
);

// [TR] Yedek mod ödeme bildirimi: dekont seçilir, SHA-256 özeti cihazda hesaplanır; dosya karşı tarafa ya da
//      sunucuya gitmez. Yalnız özet zincire yazılır.
// [EN] Backup-mode payment report: the receipt is hashed on-device; only the digest goes on-chain.
export const ChainFallbackReceiptPicker = ({ lang = 'EN', hash = '', onSelect }) => (
  <div data-testid="chain-fallback-receipt">
    <input type="file" onChange={onSelect} accept="image/*,.pdf" className="peer sr-only" id="receipt-local" />
    <label htmlFor="receipt-local" className={`peer-focus-visible:ring-2 peer-focus-visible:ring-brand w-full px-4 py-3 rounded-lg border text-sm flex items-center justify-center gap-2 cursor-pointer transition ${hash ? 'border-success/40 bg-success/10 text-success' : 'border-dashed border-borderStrong bg-elevated text-textPrimary hover:border-brand'}`}>
      {hash
        ? t(lang, 'Dekont özeti hazır (değiştirmek için dokun)', 'Receipt digest ready (tap to change)')
        : t(lang, 'Dekont seç (cihazda özetlenir)', 'Select receipt (hashed on this device)')}
    </label>
    {hash && <p data-testid="chain-fallback-receipt-hash" className="mt-1 text-[11px] font-mono text-textMuted text-center break-all">{hash.length > 28 ? `${hash.slice(0, 26)}…` : hash}</p>}
    <p data-testid="chain-fallback-receipt-warning" role="note" className="mt-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-textPrimary">
      {t(lang,
        'Dekont karşı tarafa iletilmeyecek; yalnızca özeti zincire yazılır. Dekontu sakla, uyuşmazlıkta göstermen gerekebilir.',
        'The receipt will not be sent to the counterparty; only its digest is written on-chain. Keep the receipt, you may need to show it in a dispute.')}
    </p>
  </div>
);

const manualMessage = (status, lang) => {
  switch (status) {
    case 'invalid': return t(lang, 'Geçerli bir işlem numarası girin (pozitif tam sayı).', 'Enter a valid trade number (positive integer).');
    case 'not_party': return t(lang, 'Bu işlemde tarafınız yok.', 'You are not a party to this trade.');
    case 'not_found': return t(lang, 'Bu numarayla bir işlem bulunamadı.', 'No trade was found with this number.');
    case 'terminal': return t(lang, 'Bu işlem kapanmış; yapılacak kontrat işlemi yok.', 'This trade is closed; there is no contract action left.');
    case 'read_error': return t(lang, 'İşlem zincirden okunamadı. Biraz sonra tekrar deneyin.', 'The trade could not be read from the chain. Try again shortly.');
    case 'disabled': return t(lang, 'Sunucu yeniden erişilebilir; işlemleriniz normal listede.', 'The server is reachable again; your trades are in the normal list.');
    default: return null;
  }
};

/**
 * [TR] Yedek işlem listesi + "İşlem numarasıyla aç" alanı. Liste yalnız bağlı cüzdanın taraf olduğu, kapanmamış
 *      işlemleri içerir (filtre chainFallback.js'tedir). Açma eylemi işlem odasını zincir verisiyle açar.
 * [EN] Chain fallback list + "open by trade number". Only the viewer's open trades are listed.
 */
export const ChainFallbackTradesPanel = ({ lang = 'EN', chainFallback, compact = false }) => {
  const [input, setInput] = React.useState('');
  const [pending, setPending] = React.useState(false);
  const [message, setMessage] = React.useState(null);
  if (!chainFallback?.active) return null;
  const { signedOut = false, trades = [], loading = false, loadedAt = 0, failedIds = [], submitManualId, openTrade } = chainFallback;
  const failedCount = Array.isArray(failedIds) ? failedIds.length : 0;

  const onSubmit = async (e) => {
    e.preventDefault();
    if (pending || typeof submitManualId !== 'function') return;
    setPending(true);
    setMessage(null);
    try {
      const result = await submitManualId(input);
      if (result?.status === 'ok' && result.trade) {
        setInput('');
        if (typeof openTrade === 'function') openTrade(result.trade);
      } else {
        setMessage({ status: result?.status || 'read_error', text: manualMessage(result?.status || 'read_error', lang) });
      }
    } finally {
      setPending(false);
    }
  };

  return (
    <section data-testid="chain-fallback-panel" className={`${compact ? 'mb-6' : 'mb-4'} min-w-0 rounded-2xl border border-warning/40 bg-surface p-4`}>
      <h2 className="text-sm font-bold text-textPrimary">{t(lang, 'Zincirden okunan işlemleriniz', 'Your trades read from the chain')}</h2>
      <p className="mt-1 text-sm text-textSecondary">
        {signedOut ? signedOutText(lang) : t(lang,
          'Sunucu işlem listesini veremiyor. Bu cihazda bilinen işlem numaraları doğrudan kontrattan okunur; kontrat son söz sahibidir.',
          'The server cannot provide your trade list. Trade numbers known on this device are read directly from the contract, which has the final say.')}
      </p>

      {failedCount > 0 && (
        <p data-testid="chain-fallback-failed" role="status" className="mt-3 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-textPrimary">
          {t(lang,
            `${failedCount} işlem okunamadı, bilgiler eski olabilir.`,
            `${failedCount} ${failedCount === 1 ? 'trade' : 'trades'} could not be read, information may be outdated.`)}
        </p>
      )}

      <ul className="mt-3 space-y-2" data-testid="chain-fallback-list" aria-busy={loading ? 'true' : 'false'}>
        {trades.map((trade) => (
          <li key={trade.onchainId} data-testid="chain-fallback-row" className="flex min-w-0 items-center justify-between gap-3 rounded-xl border border-borderSubtle bg-elevated/60 p-3">
            <div className="min-w-0">
              <p className="text-xs text-textMuted">#{trade.onchainId} · {trade.role === 'maker' ? t(lang, 'Satıcı', 'Maker') : t(lang, 'Alıcı', 'Taker')}</p>
              <p className="truncate text-sm font-semibold text-textPrimary">
                {formatTokenAmount(trade.cryptoAmountRaw, trade.tokenDecimals, 4, lang)} {trade.crypto}
                <span className="ml-2 text-xs font-normal text-warning">{getStateLabel(trade.state, lang)}</span>
              </p>
            </div>
            <button type="button" onClick={() => openTrade?.(trade)} className="shrink-0 rounded-lg bg-brand px-3 py-2 text-xs font-bold text-black hover:opacity-90">
              {t(lang, 'Odayı aç', 'Open room')}
            </button>
          </li>
        ))}
        {!trades.length && (
          <li className="rounded-xl border border-borderSubtle bg-elevated/40 p-3 text-sm italic text-textMuted">
            {loading || !loadedAt
              ? t(lang, 'Zincirden okunuyor…', 'Reading from the chain…')
              : t(lang, 'Bu cihazda bilinen açık işlem yok. İşlem numaranızı biliyorsanız aşağıdan açabilirsiniz.', 'No open trade is known on this device. If you know your trade number you can open it below.')}
          </li>
        )}
      </ul>

      <form onSubmit={onSubmit} className="mt-3" data-testid="chain-fallback-manual">
        <label htmlFor="chain-fallback-trade-id" className="block text-xs font-semibold text-textSecondary">{t(lang, 'İşlem numarasıyla aç', 'Open by trade number')}</label>
        <div className="mt-1 flex gap-2">
          <input
            id="chain-fallback-trade-id"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            maxLength={78}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={t(lang, 'ör. 42', 'e.g. 42')}
            className="min-w-0 flex-1 rounded-lg border border-borderStrong bg-elevated px-3 py-2 text-sm text-textPrimary"
          />
          <button type="submit" disabled={pending || !input.trim()} className="shrink-0 rounded-lg border border-borderStrong bg-elevated px-4 py-2 text-sm font-bold text-textPrimary hover:bg-surface disabled:opacity-50">
            {pending ? '…' : t(lang, 'Aç', 'Open')}
          </button>
        </div>
        {message?.text && <p role="alert" data-testid="chain-fallback-manual-message" data-status={message.status} className="mt-1.5 text-sm text-warning">{message.text}</p>}
      </form>
    </section>
  );
};

export default ChainFallbackTradesPanel;
