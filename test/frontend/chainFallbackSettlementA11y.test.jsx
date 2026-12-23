import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../../frontend/src/components/PIIDisplay', () => ({ default: () => <div data-testid="pii-display" /> }));

import { buildAppViews } from '../../frontend/src/app/AppViews';
import ChainFallbackTradesPanel, { ChainFallbackNotice, ChainFallbackReceiptPicker } from '../../frontend/src/app/contexts/trade-room/ChainFallbackTradesPanel';
import { mapChainTradeToRoomTrade } from '../../frontend/src/app/chainFallback';
import { ME, OTHER, USDT, chainTrade } from './chainTradeFixture';

afterEach(() => { cleanup(); vi.useRealTimers(); });

const H = 3600;
const NOW_SEC = Math.floor(Date.now() / 1000);
const liveOffer = (over = {}) => ({ id: 3n, tradeId: 7n, proposer: OTHER, makerShareBps: 7000, takerShareBps: 3000, proposedAt: BigInt(NOW_SEC - 60), expiresAt: BigInt(NOW_SEC + H), state: 1, ...over });

const renderRoom = (tradeOpts, extra = {}) => {
  const mapped = mapChainTradeToRoomTrade('7', chainTrade(tradeOpts), { viewer: ME, supportedTokens: { USDT }, tokenDecimalsMap: { USDT: 6 } });
  const { role, cancelStatus, ...trade } = mapped;
  const fns = {
    getTrade: vi.fn().mockResolvedValue(chainTrade(tradeOpts)),
    supportedTokenAddresses: { USDT },
    getSettlementProposal: vi.fn().mockResolvedValue(liveOffer()),
    proposeSettlement: vi.fn().mockResolvedValue(undefined),
    acceptSettlement: vi.fn().mockResolvedValue(undefined),
  };
  const ctx = {
    lang: 'TR', setLang: vi.fn(), isConnected: true, isAuthenticated: false, isContractLoading: false, isPaused: false, currentView: 'tradeRoom',
    setCurrentView: vi.fn(), address: ME, chainId: 84532, activeEscrows: [], SUPPORTED_TOKEN_ADDRESSES: { USDT }, isSupportedChainId: () => true,
    activeEscrowCounts: {}, takerFeeBps: 10, setActiveTrade: vi.fn(), setUserRole: vi.fn(), setTradeState: vi.fn(), setCancelStatus: vi.fn(),
    setChargebackAccepted: vi.fn(), paymentIpfsHash: '', chargebackAccepted: false, tokenDecimalsMap: { USDT: 6 }, formatTokenAmountFromRaw: () => '0',
    rawTokenToDisplayNumber: (raw, d) => Number(raw) / 10 ** d, formatAddress: (a) => String(a).slice(0, 6), fetchMyTrades: vi.fn(), setIsContractLoading: vi.fn(),
    authenticatedFetch: undefined, showToast: vi.fn(), settlementContractFns: fns,
    chainFallback: { active: true, trades: [], loading: false, loadedAt: 1, submitManualId: vi.fn(), openTrade: vi.fn() },
    activeTrade: trade, userRole: role, tradeState: trade.state, resolvedTradeState: trade.state, cancelStatus, ...extra,
  };
  render(<div>{buildAppViews(ctx).renderTradeRoom()}</div>);
  return { fns, ctx };
};

const challenged = { state: 'CHALLENGED', paidAt: NOW_SEC - 30 * H, challengedAt: NOW_SEC - H };

describe('yedek odada uzlaşma kartı (zincirden)', () => {
  it('notla birlikte görünür, zincirdeki teklifi gösterir; authenticatedFetch olmadan önizlemesiz kabul edilir', async () => {
    const { fns } = renderRoom(challenged);
    expect(screen.getByTestId('chain-fallback-notice')).toBeInTheDocument();
    const card = screen.getByTestId('settlement-proposal-card');
    await vi.waitFor(() => expect(card).toHaveTextContent('Karşı tarafın teklifi'));
    expect(card).toHaveTextContent(/Size %\s?70/);
    expect(fns.getSettlementProposal).toHaveBeenCalledWith(7n);

    fireEvent.click(screen.getByRole('button', { name: 'Kabul Et (Önizleme)' }));
    const accept = await screen.findByRole('button', { name: 'Önizlemesiz kabul et' });
    expect(screen.getByTestId('settlement-preview-warning')).toBeInTheDocument();
    expect(fns.acceptSettlement).not.toHaveBeenCalled();
    fireEvent.click(accept);
    await vi.waitFor(() => expect(fns.acceptSettlement).toHaveBeenCalledWith(7n, 3n));
    // Tx sonrası teklif zincirden yeniden okunur (ilk okuma + önizleme + kabul kontrolü + yenileme).
    await vi.waitFor(() => expect(fns.getSettlementProposal).toHaveBeenCalledTimes(4));
  });

  it('teklif yoksa (NONE) form açılır ve önizlemesiz gönderilir; hata vermez', async () => {
    const fns = { getTrade: vi.fn().mockResolvedValue(chainTrade(challenged)), supportedTokenAddresses: { USDT }, getSettlementProposal: vi.fn().mockResolvedValue(liveOffer({ id: 0n, state: 0 })), proposeSettlement: vi.fn().mockResolvedValue(undefined) };
    const next = renderRoom(challenged, { settlementContractFns: fns });
    fireEvent.click(await screen.findByRole('button', { name: 'Teklifi önizle' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Önizlemesiz gönder' }));
    await vi.waitFor(() => expect(fns.proposeSettlement).toHaveBeenCalledTimes(1));
    expect(next.ctx.authenticatedFetch).toBeUndefined();
  });

  it('zincir okuması başarısızsa uyarı görünür; 30 sn sonra yeniden okunur', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const read = vi.fn().mockResolvedValueOnce(null).mockResolvedValue(liveOffer());
    renderRoom(challenged, { settlementContractFns: { getSettlementProposal: read } });
    expect(await screen.findByTestId('settlement-chain-read-failed')).toBeInTheDocument();
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.waitFor(() => expect(screen.getByTestId('settlement-proposal-card')).toHaveTextContent('Karşı tarafın teklifi'));
    expect(screen.queryByTestId('settlement-chain-read-failed')).not.toBeInTheDocument();
  });

  it('CHALLENGED dışındaki yedek odada kart yok', () => {
    renderRoom({ state: 'PAID', paidAt: NOW_SEC - H });
    expect(screen.queryByTestId('settlement-proposal-card')).not.toBeInTheDocument();
  });
});

const SIGNED_OUT_TR = 'Oturum açmadınız. İşlemleriniz zincirden okunuyor; çıkış düğmeleri kontrata gider. Sohbet ve dekont için oturum açın.';
const SIGNED_OUT_EN = 'You are not signed in. Your trades are read from the chain; the exit buttons go to the contract. Sign in for chat and receipts.';

describe('yedek metin: oturumsuz / sunucu arızası', () => {
  it.each([['TR', SIGNED_OUT_TR, /Sunucuya ulaşılamıyor|Sunucu işlem listesini/], ['EN', SIGNED_OUT_EN, /server is unreachable|server cannot provide/i]])('%s', (lang, signedOutCopy, outage) => {
    render(<><ChainFallbackNotice lang={lang} signedOut /><ChainFallbackTradesPanel lang={lang} chainFallback={{ active: true, signedOut: true, loadedAt: 1 }} /></>);
    expect(screen.getAllByText(signedOutCopy)).toHaveLength(2);
    expect(screen.queryByText(outage)).not.toBeInTheDocument();
    cleanup();
    render(<><ChainFallbackNotice lang={lang} /><ChainFallbackTradesPanel lang={lang} chainFallback={{ active: true, signedOut: false, loadedAt: 1 }} /></>);
    expect(screen.queryByText(signedOutCopy)).not.toBeInTheDocument();
    expect(screen.getAllByText(outage)).toHaveLength(2);
  });

  it('oda notu bayrağı chainFallback.signedOut değerinden alır', () => {
    renderRoom({ state: 'PAID', paidAt: NOW_SEC - H }, { chainFallback: { active: true, signedOut: true } });
    expect(screen.getByTestId('chain-fallback-notice')).toHaveTextContent(SIGNED_OUT_TR);
  });
});

describe('ER-0007: dekont seçici klavyeyle kullanılabilir', () => {
  const check = async (id) => {
    const input = document.getElementById(id);
    expect(input).toHaveClass('sr-only', 'peer');
    expect(input).not.toHaveClass('hidden');
    const label = document.querySelector(`label[for="${id}"]`);
    expect(label.previousElementSibling).toBe(input);
    expect(label).toHaveClass('peer-focus-visible:ring-2', 'peer-focus-visible:ring-brand');
    const user = userEvent.setup();
    for (let i = 0; i < 40 && document.activeElement !== input; i += 1) await user.tab();
    expect(input).toHaveFocus();
  };

  it('normal oda (receipt-upload)', async () => {
    renderRoom({ maker: OTHER, taker: ME, state: 'LOCKED', lockedAt: NOW_SEC - H }, { chainFallback: { active: false }, isAuthenticated: true });
    await check('receipt-upload');
  });

  it('yedek oda (receipt-local)', async () => {
    render(<ChainFallbackReceiptPicker lang="TR" onSelect={vi.fn()} />);
    await check('receipt-local');
  });
});
