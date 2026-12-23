import BottomSheet from '../../../components/BottomSheet';
import { listPayloadRows } from '../../payoutAttestation';
import { RAIL_LABELS } from '../../railLabels';

// [TR] Cüzdan imzasından önceki son ekran: satırlar formdan değil, imzalanacak metnin kendisinden gelir.
// [EN] Last screen before the wallet signature: rows come from the statement itself, never from the form.
const T = {
  TR: {
    title: 'İmzalayacağınız ödeme bilgisi',
    note: 'Bu bilgiler alıcıya gösterilecek ve imzanızla doğrulanacak. Formda girdiğinizle aynı olduğunu kontrol edin.',
    confirm: 'İmzala ve kaydet',
    cancel: 'Vazgeç',
    close: 'Kapat',
    wallet: 'Cüzdan',
    chain: 'Zincir',
  },
  EN: {
    title: 'Payment details you are about to sign',
    note: 'These details will be shown to the buyer and verified with your signature. Check that they match what you entered in the form.',
    confirm: 'Sign and save',
    cancel: 'Cancel',
    close: 'Close',
    wallet: 'Wallet',
    chain: 'Chain',
  },
};

// [TR] Dizi sırası satır sırasıdır. Listede olmayan yol ham adıyla, en sonda gösterilir.
// [EN] Array order is row order. Paths not listed keep their raw name and go last.
const FIELDS = [
  [['rail'], 'Ödeme yöntemi', 'Payment method'],
  [['country'], 'Ülke', 'Country'],
  [['payout_details', 'account_holder_name'], 'Hesap sahibi', 'Account holder'],
  [['payout_details', 'iban'], 'IBAN', 'IBAN'],
  [['payout_details', 'account_number'], 'Hesap no', 'Account no'],
  [['payout_details', 'routing_number'], 'Routing', 'Routing'],
  [['payout_details', 'account_type'], 'Hesap tipi', 'Account type'],
  [['payout_details', 'bank_name'], 'Banka', 'Bank'],
  [['payout_details', 'bic'], 'BIC', 'BIC'],
  [['contact', 'channel'], 'İletişim kanalı', 'Contact channel'],
  [['contact', 'value'], 'İletişim', 'Contact'],
];

// [TR] Görünmez/yön değiştiren karakterler ekranda IBAN'ı başka gösterebilir; kod noktasıyla açığa çıkarılır.
// [EN] Invisible or bidi characters could disguise a value, so they are spelled out.
const reveal = (text) => text.replace(/[\p{Cc}\p{Cf}]/gu, (c) => `⟨U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}⟩`);

export default function PayoutSignConfirm({ lang = 'EN', statement, catalogRail = null, onConfirm, onCancel }) {
  const code = lang === 'TR' ? 'TR' : 'EN';
  const t = T[code];
  const rank = (path) => {
    const i = FIELDS.findIndex(([known]) => known.length === path.length && known.every((k, n) => k === path[n]));
    return i === -1 ? FIELDS.length : i;
  };
  const labelOf = (path) => {
    const known = FIELDS[rank(path)];
    if (known) return known[code === 'TR' ? 1 : 2];
    const extra = path.length === 2 && path[0] === 'payout_details' && catalogRail?.fields?.find((f) => f.key === path[1]);
    return extra?.label?.[code] ? `${extra.label[code]} (${path[1]})` : path.join('.');
  };
  const valueOf = ({ path, value }) => {
    const name = path.length === 1 && path[0] === 'rail' ? RAIL_LABELS[value]?.[code] : null;
    return name ? `${name} (${value})` : value;
  };
  const rows = [
    ...listPayloadRows(statement.payload)
      .sort((a, b) => rank(a.path) - rank(b.path))
      .map((row) => ({ key: JSON.stringify(row.path), label: labelOf(row.path), value: valueOf(row) })),
    { key: 'wallet', label: t.wallet, value: statement.wallet },
    { key: 'chain', label: t.chain, value: String(statement.chainId) },
  ];

  return (
    <BottomSheet title={t.title} titleId="payout-sign-title" closeLabel={t.close} onClose={onCancel} testId="payout-sign-confirm" panelClassName="sm:max-w-[440px]">
      <dl className="divide-y divide-borderSubtle">
        {rows.map((row) => (
          <div key={row.key} className="flex items-start justify-between gap-4 py-2.5">
            <dt className="shrink-0 text-sm text-textSecondary">{reveal(row.label)}</dt>
            <dd className="min-w-0 whitespace-pre-wrap break-all text-right font-mono text-sm font-semibold text-textPrimary">{reveal(row.value)}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 rounded-2xl bg-warning/10 px-3.5 py-3 text-sm leading-snug text-textPrimary">{t.note}</p>
      <div className="mt-4 flex flex-col gap-2 sm:flex-row-reverse">
        <button type="button" onClick={onConfirm} className="h-12 w-full rounded-xl bg-brand text-sm font-bold text-black transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-surface sm:flex-1">
          {t.confirm}
        </button>
        <button type="button" onClick={onCancel} className="h-12 w-full rounded-xl border border-borderStrong text-sm font-semibold text-textSecondary transition hover:bg-elevated hover:text-textPrimary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand sm:w-auto sm:px-6">
          {t.cancel}
        </button>
      </div>
    </BottomSheet>
  );
}
