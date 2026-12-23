// [TR] BLG-KD-0003: ayraçlı IBAN maskelenir, normal metin korunur. Örnek IBAN'lar yayımlanmış test değerleridir.
jest.mock('../../backend/scripts/middleware/auth', () => ({ requireAuth: jest.fn(), requireSessionWalletMatch: jest.fn() }));
jest.mock('../../backend/scripts/middleware/rateLimiter', () => ({ feedbackLimiter: jest.fn() }));
const { maskFeedbackPii } = require('../../backend/scripts/routes/feedback');

describe('maskFeedbackPii IBAN separators', () => {
  it.each([
    ['hyphenated', 'TR33-0006-1005-1978-6457-8413-26'],
    ['dotted', 'TR33.0006.1005.1978.6457.8413.26'],
    ['spaced', 'TR33 0006 1005 1978 6457 8413 26'],
    ['double spaced', 'TR33  0006  1005  1978  6457  8413  26'],
    ['mixed', 'tr33 - 0006.1005-1978 6457.8413-26'],
    ['split check digits', 'TR 33 0006 1005 1978 6457 8413 26'],
    ['en dash', 'TR33\u20130006\u20131005\u20131978\u20136457\u20138413\u201326'],
    ['foreign hyphenated', 'DE89-3704-0044-0532-0130-00'],
    ['foreign bank code dotted', 'GB29.NWBK.6016.1331.9268.19'],
  ])('redacts a %s IBAN entirely', (_label, iban) => {
    expect(maskFeedbackPii(`hesap ${iban} teşekkürler`)).toBe('hesap [REDACTED] teşekkürler');
  });

  it.each([
    '23.12.2026 tarihinde 1.500,75 TL gönderdim',
    'tutar 12.500.000,00 TRY - saat 14.30 - 23-12-2026',
    'sürüm 2.4.1, emir no 12345, oran 34.25',
    'on 12.03.2026 I paid 15000.50 and 2500.00 more',
    'tr 24 saat içinde 3 kez denedim - olmadı',
  ])('leaves ordinary text untouched: %s', (text) => {
    expect(maskFeedbackPii(text)).toBe(text);
  });
});
