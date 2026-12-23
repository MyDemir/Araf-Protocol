import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { verifyMessage } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import fixture from './fixtures/payoutAttestation.fixture.json';

const chain = vi.hoisted(() => {
  vi.stubEnv('VITE_ESCROW_ADDRESS', '0x2222222222222222222222222222222222222222');
  return { access: null, publicClient: null };
});
vi.mock('wagmi', async (orig) => ({
  ...(await orig()),
  usePublicClient: () => chain.publicClient,
  useAccount: () => ({ chainId: 84532 }),
}));
vi.mock('../../frontend/src/hooks/useArafContract', async (orig) => {
  const actual = await orig();
  return { ...actual, usePayoutChainAccess: () => chain.access || actual.usePayoutChainAccess() };
});

const pii = vi.hoisted(() => ({ override: null }));
vi.mock('../../frontend/src/hooks/usePII', async (orig) => {
  const actual = await orig();
  return { usePII: (...hookArgs) => { const real = actual.usePII(...hookArgs); return pii.override || real; } };
});

import PIIDisplay from '../../frontend/src/components/PIIDisplay';
import PaymentProfilePanel from '../../frontend/src/app/contexts/profile/PaymentProfilePanel';
import { SystemStatusBar } from '../../frontend/src/app/shell/SystemStatusBar';
import { buildProfileActions } from '../../frontend/src/app/actions/contractLifecycleActions';
import { parseAttestationMessage, verifyPayoutAttestation } from '../../frontend/src/app/payoutAttestation';

const UNSIGNED = /has not signed the payout info. Do not pay/;
const MISMATCH = /does not match the seller's signature. Do not pay/;
const UNAVAILABLE = /Could not verify, please try again/;
const IBAN_SHOWN = /TR33/;

const account = privateKeyToAccount(generatePrivateKey());
const stranger = privateKeyToAccount(generatePrivateKey());
const messageFor = (wallet) => fixture.message.replace(fixture.wallet, wallet.toLowerCase());
const signed = async (signer = account, message = messageFor(account.address)) => ({
  message,
  signature: await signer.signMessage({ message }),
});
const taker = privateKeyToAccount(generatePrivateKey());
const TOKEN = '0x3333333333333333333333333333333333333333';
const tradeOnChain = (over = {}) => ({ maker: account.address, taker: taker.address, tokenAddress: TOKEN, cryptoAmount: 100n, state: 1, ...over });
const onScreen = (over = {}) => ({ cryptoAmountRaw: '100', tokenAddress: TOKEN, counterparty: account.address, ...over });
const args = (over = {}) => ({
  chainTrade: tradeOnChain(),
  viewer: taker.address,
  displayedTrade: onScreen(),
  expectedChainId: 8453,
  displayed: structuredClone(fixture.payoutProfile),
  verifyMessage,
  ...over,
});
const changed = (path, value) => {
  const profile = structuredClone(fixture.payoutProfile);
  const keys = path.split('.');
  keys.slice(0, -1).reduce((o, k) => o[k], profile)[keys.at(-1)] = value;
  return profile;
};

afterEach(() => { cleanup(); chain.access = null; chain.publicClient = null; pii.override = null; localStorage.clear(); sessionStorage.clear(); });

describe('parseAttestationMessage', () => {
  it('parses the sample the backend test builds byte for byte, and its content matches', async () => {
    const parsed = parseAttestationMessage(fixture.message);
    expect(parsed).toMatchObject({ wallet: fixture.wallet, chainId: 8453 });
    await expect(verifyPayoutAttestation({
      attestation: { message: fixture.message, signature: '0x1' },
      chainTrade: tradeOnChain({ maker: fixture.wallet }),
      viewer: taker.address,
      displayedTrade: onScreen({ counterparty: fixture.wallet }),
      expectedChainId: 8453,
      displayed: fixture.payoutProfile,
      verifyMessage: async () => true,
    })).resolves.toEqual({ ok: true, reason: null });
  });

  it.each([
    ['not a string', null],
    ['extra line', `${fixture.message}\n`],
    ['wrong header', fixture.message.replace('Araf', 'Arf')],
    ['wrong version', fixture.message.replace('Sürüm: 1', 'Sürüm: 2')],
    ['upper-case wallet', fixture.message.replace(fixture.wallet, fixture.wallet.toUpperCase())],
    ['bad chain', fixture.message.replace('Zincir: 8453', 'Zincir: 0x1')],
    ['bad JSON', fixture.message.replace('Bilgi: {', 'Bilgi: {{')],
  ])('returns null for %s', (_name, message) => {
    expect(parseAttestationMessage(message)).toBeNull();
  });
});

describe('verifyPayoutAttestation', () => {
  it('accepts a real EOA signature by the on-chain maker', async () => {
    await expect(verifyPayoutAttestation(args({ attestation: await signed() }))).resolves.toEqual({ ok: true, reason: null });
  });

  it.each([
    ['unsigned', async () => ({ attestation: null })],
    ['malformed', async () => ({ attestation: { message: 'x', signature: '0x1' } })],
    ['wallet_mismatch', async () => ({ attestation: await signed(), chainTrade: tradeOnChain({ maker: stranger.address }), displayedTrade: onScreen({ counterparty: stranger.address }) })],
    ['not_party', async () => ({ attestation: await signed(), chainTrade: tradeOnChain({ taker: stranger.address }) })],
    ['not_party', async () => ({ attestation: await signed(), viewer: account.address })],
    ['not_party', async () => ({ attestation: await signed(), viewer: undefined })],
    ['trade_mismatch', async () => ({ attestation: await signed(), chainTrade: tradeOnChain({ cryptoAmount: 101n }) })],
    ['trade_mismatch', async () => ({ attestation: await signed(), chainTrade: tradeOnChain({ tokenAddress: stranger.address }) })],
    ['trade_mismatch', async () => ({ attestation: await signed(), displayedTrade: onScreen({ counterparty: stranger.address }) })],
    ['trade_mismatch', async () => ({ attestation: await signed(), displayedTrade: null })],
    ['chain_mismatch', async () => ({ attestation: await signed(), expectedChainId: 84532 })],
    ['bad_signature', async () => ({ attestation: await signed(stranger) })],
    ['content_mismatch', async () => ({ attestation: await signed(), displayed: changed('fields.iban', 'TR963456789012345678901234') })],
    ['content_mismatch', async () => ({ attestation: await signed(), displayed: changed('fields.account_holder_name', 'Mallory') })],
    ['content_mismatch', async () => ({ attestation: await signed(), displayed: changed('rail', 'SEPA_IBAN') })],
    ['content_mismatch', async () => ({ attestation: await signed(), displayed: changed('country', 'DE') })],
    ['content_mismatch', async () => ({ attestation: await signed(), displayed: changed('contact.value', 'mallory') })],
    ['content_mismatch', async () => ({ attestation: await signed(), displayed: changed('fields.sort_code', '123456') })],
  ])('reports %s', async (reason, over) => {
    await expect(verifyPayoutAttestation(args(await over()))).resolves.toEqual({ ok: false, reason });
  });

  // [TR] TradeState: OPEN, LOCKED, PAID, CHALLENGED, RESOLVED, CANCELED, BURNED.
  it.each([[1], [2]])('accepts on-chain state %s', async (state) => {
    await expect(verifyPayoutAttestation(args({ attestation: await signed(), chainTrade: tradeOnChain({ state }) })))
      .resolves.toEqual({ ok: true, reason: null });
  });

  it.each([[0], [3], [4], [5], [6], [undefined]])('rejects on-chain state %s', async (state) => {
    await expect(verifyPayoutAttestation(args({ attestation: await signed(), chainTrade: tradeOnChain({ state }) })))
      .resolves.toEqual({ ok: false, reason: 'trade_mismatch' });
  });
});

const mockReveal = (attestation, payoutProfile = fixture.payoutProfile) => vi.fn()
  .mockResolvedValueOnce({ ok: true, json: async () => ({ piiToken: 't' }) })
  .mockResolvedValueOnce({ ok: true, json: async () => ({ payoutProfile, attestation }) });

const reveal = async (authenticatedFetch, lang = 'EN') => {
  const user = userEvent.setup();
  render(<PIIDisplay tradeId="t1" onchainId="7" viewer={taker.address} displayedTrade={onScreen()} lang={lang} authenticatedFetch={authenticatedFetch} />);
  await user.click(screen.getByRole('button', { name: /Reveal|göster/i }));
  return user;
};

describe('PIIDisplay seller verification', () => {
  const access = (over = {}) => ({ expectedChainId: 8453, getChainTrade: vi.fn(async () => tradeOnChain()), verifyMessage, ...over });
  const expectHidden = () => {
    expect(screen.queryByText('Ayşe Yılmaz')).not.toBeInTheDocument();
    expect(screen.queryByText(IBAN_SHOWN)).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Copy/i })).not.toBeInTheDocument();
  };

  it('shows the details with the verified mark, reading the parties of this on-chain trade', async () => {
    chain.access = access();
    await reveal(mockReveal(await signed()));
    expect(await screen.findByTestId('pii-attested')).toHaveTextContent("Verified with the seller's signature");
    expect(screen.getByText('Ayşe Yılmaz')).toBeInTheDocument();
    expect(screen.getByText(IBAN_SHOWN)).toBeInTheDocument();
    expect(chain.access.getChainTrade).toHaveBeenCalledWith('7');
  });

  it.each([
    ['unsigned', UNSIGNED, async () => null],
    ['malformed', MISMATCH, async () => ({ message: 'x', signature: '0x1' })],
    // [TR] Beyandaki cüzdan backend'in maker'ı ve imzası geçerli; ama zincirdeki maker başkası.
    ['wallet_mismatch', MISMATCH, async () => signed(stranger, messageFor(stranger.address))],
    ['chain_mismatch', MISMATCH, async () => signed(account, messageFor(account.address).replace('Zincir: 8453', 'Zincir: 1'))],
    ['bad_signature', MISMATCH, async () => signed(stranger)],
  ])('hides everything for %s', async (_reason, warning, build) => {
    chain.access = access();
    await reveal(mockReveal(await build()));
    expect(await screen.findByRole('alert')).toHaveTextContent(warning);
    expectHidden();
  });

  it('hides everything when the backend swapped the IBAN (content_mismatch), in Turkish too', async () => {
    chain.access = access();
    await reveal(mockReveal(await signed(), changed('fields.iban', 'TR963456789012345678901234')), 'TR');
    expect(await screen.findByRole('alert')).toHaveTextContent('Ödeme bilgisi satıcının imzasıyla uyuşmuyor. Ödeme yapmayın.');
    expectHidden();
  });

  // [TR] DB'de onchain_escrow_id izleyicinin satıcı olduğu başka bir işleme çevrilmiş ve beyan kendi geçerli imzası.
  it.each([
    ['the id points to a trade with another taker', { taker: stranger.address }],
    ['the id points to a trade where the viewer is the seller', { maker: taker.address, taker: stranger.address }],
    ['the on-chain amount differs from the screen', { cryptoAmount: 999n }],
  ])('hides everything when %s', async (_name, over) => {
    const trade = tradeOnChain(over);
    chain.access = access({ getChainTrade: vi.fn(async () => trade), verifyMessage: vi.fn(async () => true) });
    await reveal(mockReveal(await signed(account, messageFor(trade.maker))), 'TR');
    expect(await screen.findByRole('alert')).toHaveTextContent('Ödeme bilgisi satıcının imzasıyla uyuşmuyor. Ödeme yapmayın.');
    expectHidden();
  });

  it('claims no verification when there is no payout profile', async () => {
    pii.override = { pii: { payoutProfile: null }, fetchPII: async () => ({ payoutProfile: {} }), clearPII: () => {} };
    chain.access = access();
    await reveal(vi.fn());
    expect(screen.getByRole('button', { name: /Hide/i })).toBeInTheDocument();
    expect(screen.queryByTestId('pii-attested')).not.toBeInTheDocument();
    expect(screen.queryByText("Verified with the seller's signature")).not.toBeInTheDocument();
  });

  it('hides everything when the chain read fails and verifies on retry', async () => {
    chain.access = access({ getChainTrade: vi.fn().mockRejectedValueOnce(new Error('rpc')).mockResolvedValue(tradeOnChain()) });
    const user = await reveal(mockReveal(await signed()));
    expect(await screen.findByRole('alert')).toHaveTextContent(UNAVAILABLE);
    expectHidden();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Ayşe Yılmaz')).toBeInTheDocument();
  });

  it('hides everything when signature verification itself fails', async () => {
    chain.access = access({ verifyMessage: vi.fn().mockRejectedValue(new Error('rpc')) });
    await reveal(mockReveal(await signed()));
    expect(await screen.findByRole('alert')).toHaveTextContent(UNAVAILABLE);
    expectHidden();
  });

  it('reads getTrade and verifies through the public client of the expected chain', async () => {
    chain.publicClient = {
      readContract: vi.fn(async () => tradeOnChain()),
      verifyMessage: vi.fn(async () => true),
    };
    await reveal(mockReveal(await signed(account, messageFor(account.address).replace('Zincir: 8453', 'Zincir: 84532'))));
    expect(await screen.findByTestId('pii-attested')).toBeInTheDocument();
    expect(chain.publicClient.readContract).toHaveBeenCalledWith(expect.objectContaining({ functionName: 'getTrade', args: [7n] }));
    expect(chain.publicClient.verifyMessage).toHaveBeenCalledWith(expect.objectContaining({ address: account.address }));
  });
});

describe('handleUpdatePII signs the statement before saving', () => {
  const profile = { rail: 'TR_IBAN', fields: {} };
  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  const setup = (over = {}) => {
    const deps = {
      lang: 'EN', isContractLoading: false, requireSignedSessionForActiveWallet: () => true,
      payoutProfileDraft: profile, canonicalizePayoutProfileDraft: (x) => x, address: fixture.wallet,
      authenticatedFetch: vi.fn().mockResolvedValueOnce(ok({ message: fixture.message })).mockResolvedValue(ok({})),
      signMessageAsync: vi.fn().mockResolvedValue('0xsigned'),
      showToast: vi.fn(), setIsContractLoading: vi.fn(), setHasPayoutProfile: vi.fn(), setPayoutAttested: vi.fn(),
      ...over,
    };
    const confirm = vi.fn().mockResolvedValue(true);
    return { deps, confirm, run: (ask = confirm) => buildProfileActions(deps).handleUpdatePII({ preventDefault: vi.fn() }, ask) };
  };
  const calls = (deps) => deps.authenticatedFetch.mock.calls.map(([url, o]) => [url.replace(/^.*\/auth\//, ''), o.method, JSON.parse(o.body)]);

  it('fetches the message, signs it, then PUTs with payout_attestation', async () => {
    const { deps, run } = setup();
    await run();
    expect(deps.signMessageAsync).toHaveBeenCalledWith({ message: fixture.message });
    expect(calls(deps)).toEqual([
      ['profile/attestation-message', 'POST', { payoutProfile: profile }],
      ['profile', 'PUT', { payoutProfile: profile, payout_attestation: { message: fixture.message, signature: '0xsigned' } }],
    ]);
    expect(deps.setPayoutAttested).toHaveBeenCalledWith(true);
  });

  it.each([[false], ['timeout'], [undefined]])('neither signs nor PUTs when the confirmation resolves %s', async (answer) => {
    const { deps, confirm, run } = setup();
    confirm.mockResolvedValue(answer);
    await run();
    expect(confirm).toHaveBeenCalledWith(parseAttestationMessage(fixture.message));
    expect(deps.signMessageAsync).not.toHaveBeenCalled();
    expect(deps.authenticatedFetch).toHaveBeenCalledTimes(1);
    expect(deps.setIsContractLoading).toHaveBeenLastCalledWith(false);
  });

  it('signs nothing when no confirmation step is wired', async () => {
    const { deps, run } = setup();
    await run(null);
    expect(deps.signMessageAsync).not.toHaveBeenCalled();
    expect(deps.authenticatedFetch).toHaveBeenCalledTimes(1);
  });

  describe('confirmation screen', () => {
    const SWAPPED = 'TR963456789012345678901234';
    const typed = { rail: 'TR_IBAN', country: 'TR', contact: {}, fields: { account_holder_name: 'Ayşe Yılmaz', iban: fixture.payoutProfile.fields.iban } };
    const served = (mutate = () => {}) => {
      const payload = structuredClone(parseAttestationMessage(fixture.message).payload);
      mutate(payload);
      return fixture.message.replace(/Bilgi: .*$/, () => `Bilgi: ${JSON.stringify(payload)}`);
    };
    const save = async (message, lang = 'TR') => {
      const { deps } = setup({ lang, payoutProfileDraft: typed, authenticatedFetch: vi.fn().mockResolvedValueOnce(ok({ message })).mockResolvedValue(ok({})) });
      const user = userEvent.setup();
      const view = render(<PaymentProfilePanel lang={lang} payoutProfileDraft={typed} setPayoutProfileDraft={vi.fn()} handleUpdatePII={buildProfileActions(deps).handleUpdatePII} />);
      await user.click(screen.getByRole('button', { name: lang === 'TR' ? 'Kaydet' : 'Save' }));
      return { deps, user, view };
    };

    it('shows the IBAN and name from the server statement, not from the form', async () => {
      const { deps } = await save(served((p) => { p.payout_details.iban = SWAPPED; p.payout_details.account_holder_name = 'Mallory Example'; }));
      const dialog = await screen.findByRole('dialog', { name: 'İmzalayacağınız ödeme bilgisi' });
      expect(dialog).toHaveTextContent(SWAPPED);
      expect(dialog).toHaveTextContent('Mallory Example');
      expect(dialog).not.toHaveTextContent(typed.fields.iban);
      expect(dialog).not.toHaveTextContent('Ayşe Yılmaz');
      expect(dialog).toHaveTextContent(fixture.wallet);
      expect(dialog).toHaveTextContent('Zincir8453');
      expect(dialog).toHaveTextContent('Formda girdiğinizle aynı olduğunu kontrol edin.');
      expect(deps.signMessageAsync).not.toHaveBeenCalled();
    });

    it('lists unknown fields, hides null ones and spells out invisible characters', async () => {
      await save(served((p) => { p.payout_details.iban = `TR\u202E12`; p.payout_details.bic = null; p.extra = 'surprise'; }), 'EN');
      const dialog = await screen.findByRole('dialog', { name: 'Payment details you are about to sign' });
      expect(dialog).toHaveTextContent('TR⟨U+202E⟩12');
      expect(dialog).toHaveTextContent('extrasurprise');
      expect(dialog).not.toHaveTextContent('BIC');
    });

    it.each([['Vazgeç'], ['Kapat']])('%s neither signs nor PUTs', async (name) => {
      const { deps, user } = await save(served());
      await user.click(await screen.findByRole('button', { name }));
      await waitFor(() => expect(deps.setIsContractLoading).toHaveBeenLastCalledWith(false));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(deps.signMessageAsync).not.toHaveBeenCalled();
      expect(deps.authenticatedFetch).toHaveBeenCalledTimes(1);
    });

    it('leaving the page neither signs nor PUTs', async () => {
      const { deps, view } = await save(served());
      await screen.findByRole('dialog');
      view.unmount();
      await waitFor(() => expect(deps.setIsContractLoading).toHaveBeenLastCalledWith(false));
      expect(deps.signMessageAsync).not.toHaveBeenCalled();
      expect(deps.authenticatedFetch).toHaveBeenCalledTimes(1);
    });

    it('signs exactly the server statement and PUTs after confirmation', async () => {
      const message = served();
      const { deps, user } = await save(message);
      await user.click(await screen.findByRole('button', { name: 'İmzala ve kaydet' }));
      await waitFor(() => expect(deps.setPayoutAttested).toHaveBeenCalledWith(true));
      expect(deps.signMessageAsync).toHaveBeenCalledWith({ message });
      expect(calls(deps).map(([path, method]) => [path, method])).toEqual([['profile/attestation-message', 'POST'], ['profile', 'PUT']]);
    });

    it('does not open for a message that is not a payout statement', async () => {
      const { deps } = await save('example.org wants you to sign in');
      await waitFor(() => expect(deps.showToast).toHaveBeenCalled());
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(deps.signMessageAsync).not.toHaveBeenCalled();
    });
  });

  it('logs no statement text when saving fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = Object.assign(new Error(`signing failed: ${fixture.message}`), { name: 'SignError', code: -32603, shortMessage: 'signing failed' });
    const { run } = setup({ signMessageAsync: vi.fn().mockRejectedValue(error) });
    await run();
    expect(log).toHaveBeenCalledWith('PII update error:', { name: 'SignError', code: -32603, shortMessage: 'signing failed' });
    log.mockRestore();
  });

  it.each([
    ['has no short message', {}, 'Ödeme bilgisi kaydedilemedi.'],
    ['has a short message', { shortMessage: 'signing failed' }, 'signing failed'],
  ])('never toasts the message body of a wallet error that %s', async (_name, extra, toast) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const error = Object.assign(new Error(`signing failed: ${fixture.message}`), extra);
    const { deps, run } = setup({ lang: 'TR', signMessageAsync: vi.fn().mockRejectedValue(error) });
    await run();
    expect(deps.showToast.mock.calls).toEqual([[toast, 'error']]);
    log.mockRestore();
  });

  it('does not PUT when the signature is rejected', async () => {
    const { deps, run } = setup({ signMessageAsync: vi.fn().mockRejectedValue(Object.assign(new Error('User rejected the request'), { code: 4001 })) });
    await run();
    expect(deps.authenticatedFetch).toHaveBeenCalledTimes(1);
    expect(deps.showToast).toHaveBeenLastCalledWith('Signature rejected; payout profile was not saved.', 'error');
    expect(deps.setPayoutAttested).not.toHaveBeenCalled();
  });

  it.each([
    ['text that is not a payout statement', 'example.org wants you to sign in'],
    ["another wallet's statement", messageFor(stranger.address)],
  ])('never asks the wallet to sign %s', async (_name, message) => {
    const { deps, run } = setup({ authenticatedFetch: vi.fn().mockResolvedValue(ok({ message })) });
    await run();
    expect(deps.signMessageAsync).not.toHaveBeenCalled();
    expect(deps.authenticatedFetch).toHaveBeenCalledTimes(1);
  });

  it('shows the validation error from the message endpoint and signs nothing', async () => {
    const { deps, run } = setup({ authenticatedFetch: vi.fn().mockResolvedValue({ ok: false, status: 400, json: async () => ({ error: 'IBAN geçersiz' }) }) });
    await run();
    expect(deps.signMessageAsync).not.toHaveBeenCalled();
    expect(deps.showToast).toHaveBeenLastCalledWith('IBAN geçersiz', 'error');
  });
});

describe('unsigned payout profile warning', () => {
  const panel = (payoutAttested) => render(
    <PaymentProfilePanel lang="TR" payoutAttested={payoutAttested} setPayoutProfileDraft={vi.fn()} handleUpdatePII={vi.fn()} payoutProfileDraft={{ rail: 'TR_IBAN', country: 'TR', contact: {}, fields: {} }} />,
  );

  it('appears only when the saved profile is unsigned and leads to the Save button', async () => {
    panel(false);
    expect(screen.getByRole('alert')).toHaveTextContent('Ödeme bilginiz imzalı değil. Alıcılar doğrulayamaz; profilinizi yeniden kaydedip imzalayın.');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Kaydet düğmesine git' }));
    expect(screen.getByRole('button', { name: 'Kaydet' })).toHaveFocus();
  });

  it.each([[true], [null]])('is absent when payoutAttested is %s', (value) => {
    panel(value);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('treasury change notice', () => {
  const NOW = new Date('2026-12-23T12:00:00Z');
  const change = (daysAgo, txHash = '0xaaa') => ({
    newTreasury: '0x1234000000000000000000000000000000abcdef', blockNumber: 1, txHash,
    at: new Date(NOW.getTime() - daysAgo * 86400000).toISOString(),
  });
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
  afterEach(() => vi.useRealTimers());
  const bar = (treasuryChanges) => render(<SystemStatusBar lang="TR" isTestnet={false} treasuryChanges={treasuryChanges} />);

  it('shows a change from the last 14 days', () => {
    bar([change(13)]);
    expect(screen.getByText('Protokol hazine adresi 10 Aralık 2026 tarihinde değişti (0x1234…cdef). Ayrıntı: işlem kaydı.')).toBeInTheDocument();
    expect(screen.getByText('tx: 0xaaa')).toBeInTheDocument();
    expect(document.querySelector('[data-status-key="treasury_changed"]')).toHaveClass('bg-warning/10');
  });

  it.each([['older than 14 days', [change(15)]], ['no data (endpoint failed)', []]])('is absent when %s', (_name, changes) => {
    bar(changes);
    expect(screen.queryByText(/Protokol hazine adresi/)).not.toBeInTheDocument();
  });

  it('stays dismissed per transaction hash', async () => {
    const first = bar([change(1)]);
    await userEvent.setup().click(screen.getByRole('button', { name: /Uyarıyı kapat/ }));
    expect(screen.queryByText(/Protokol hazine adresi/)).not.toBeInTheDocument();
    first.unmount();
    const second = bar([change(1)]);
    expect(screen.queryByText(/Protokol hazine adresi/)).not.toBeInTheDocument();
    second.unmount();
    bar([change(0, '0xbbb'), change(1)]);
    expect(screen.getByText(/Protokol hazine adresi/)).toBeInTheDocument();
  });
});
