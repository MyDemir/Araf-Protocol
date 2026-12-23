import React from 'react';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';

// [TR] App.jsx bağlantıları: yedek görünüm koşulu, zincir emir listesi ve oturumsuz iptal (ER-0001/0002).
const h = vi.hoisted(() => {
  const ME = '0x1111111111111111111111111111111111111111';
  return {
    ME,
    session: {},
    getOrderCounter: vi.fn(async () => 1n),
    getOrder: vi.fn(async () => ({
      id: 1n, owner: ME, side: 0, tokenAddress: '0x0000000000000000000000000000000000000000',
      totalAmount: 10_000_000n, remainingAmount: 10_000_000n, minFillAmount: 1_000_000n, tier: 0, state: 0,
    })),
    cancelSellOrder: vi.fn(async () => undefined),
  };
});

vi.mock('wagmi', () => ({
  useAccount: () => ({ address: h.ME, isConnected: true, connector: null }),
  useConnect: () => ({ connect: vi.fn(), connectors: [] }),
  useDisconnect: () => ({ disconnect: vi.fn() }),
  useSignMessage: () => ({ signMessageAsync: vi.fn() }),
  useSwitchChain: () => ({ switchChainAsync: vi.fn(), isPending: false }),
  useChainId: () => 31337,
  usePublicClient: () => ({}),
}));

vi.mock('../../frontend/src/hooks/useArafContract', () => ({
  useArafContract: () => ({
    getTrade: vi.fn(async () => null),
    getOrderCounter: h.getOrderCounter,
    releaseFunds: vi.fn(),
    challengeTrade: vi.fn(),
    autoRelease: vi.fn(),
    pingMaker: vi.fn(),
    pingTakerForChallenge: vi.fn(),
    fillSellOrder: vi.fn(),
    fillBuyOrder: vi.fn(),
    cancelSellOrder: h.cancelSellOrder,
    cancelBuyOrder: vi.fn(),
    expirePaymentWindow: vi.fn(),
    proposeOrApproveCancel: vi.fn(),
    getReputation: vi.fn(),
    getCurrentAmounts: vi.fn(),
    createSellOrder: vi.fn(),
    createBuyOrder: vi.fn(),
    registerWallet: vi.fn(),
    reportPayment: vi.fn(),
    burnExpired: vi.fn(),
    approveToken: vi.fn(),
    getAllowance: vi.fn(),
    getTokenDecimals: vi.fn(),
    getOrder: h.getOrder,
    getPaused: vi.fn(),
    decayReputation: vi.fn(),
    antiSybilCheck: vi.fn(),
    getCooldownRemaining: vi.fn(),
    getWalletRegisteredAt: vi.fn(),
    getTakerFeeBps: vi.fn(),
    mintToken: vi.fn(),
    getFirstSuccessfulTradeAt: vi.fn(),
  }),
}));

vi.mock('../../frontend/src/app/useAppSessionData', () => ({
  useAppSessionData: () => ({
    retryMyOrders: vi.fn(),
    isAuthenticated: false,
    setIsAuthenticated: vi.fn(),
    authChecked: true,
    authenticatedWallet: null,
    setAuthenticatedWallet: vi.fn(),
    isWalletRegistered: true,
    setIsWalletRegistered: vi.fn(),
    isRegisteringWallet: false,
    setIsRegisteringWallet: vi.fn(),
    isLoggingIn: false,
    setIsLoggingIn: vi.fn(),
    userReputation: null,
    payoutProfileDraft: {
      rail: 'TR_IBAN',
      country: 'TR',
      contact: { channel: null, value: null },
      fields: { account_holder_name: '', iban: null, routing_number: null, account_number: null, account_type: null, bic: null, bank_name: null },
    },
    setPayoutProfileDraft: vi.fn(),
    tradeHistory: [],
    historyLoading: false,
    tradeHistoryPage: 1,
    setTradeHistoryPage: vi.fn(),
    tradeHistoryTotal: 0,
    tradeHistoryLimit: 10,
    activeTrade: null,
    setActiveTrade: vi.fn(),
    resolvedTradeState: 'LOCKED',
    paymentIpfsHash: '',
    setPaymentIpfsHash: vi.fn(),
    sybilStatus: null,
    walletAgeRemainingDays: null,
    takerName: '',
    isPaused: false,
    protocolStats: null,
    statsLoading: false,
    statsError: false,
    onchainBondMap: null,
    onchainTokenMap: {},
    takerFeeBps: 10,
    tokenDecimalsMap: { USDT: 6, USDC: 6 },
    bleedingAmounts: null,
    orders: [],
    myOrders: [],
    setMyOrders: vi.fn(),
    setOrders: vi.fn(),
    activeEscrows: [],
    loading: false,
    setLoading: vi.fn(),
    clearLocalSessionState: vi.fn(),
    bestEffortBackendLogout: vi.fn(),
    authenticatedFetch: vi.fn(),
    fetchStats: vi.fn(),
    fetchMyTrades: vi.fn(),
    ...h.session,
    tradeState: 'LOCKED',
    setTradeState: vi.fn(),
    userRole: 'taker',
    setUserRole: vi.fn(),
    isBanned: false,
    setIsBanned: vi.fn(),
    cancelStatus: null,
    setCancelStatus: vi.fn(),
    chargebackAccepted: false,
    setChargebackAccepted: vi.fn(),
    formatAddress: (v) => v || '—',
    filteredOrders: [],
    activeEscrowCounts: { LOCKED: 0, PAID: 0, CHALLENGED: 0 },
    tradeTimers: {},
    canMakerPing: false,
    canMakerStartChallengeFlow: false,
    canMakerChallenge: false,
  }),
}));

vi.mock('../../frontend/src/app/AppViews', () => ({
  buildAppViews: (ctx) => ({
    __ctx: (globalThis.__lastViewsCtx = ctx),
    renderHome: () => <div data-testid="home-view">home-view</div>,
    renderMarket: () => null,
    renderProfileContext: () => null,
    renderTradeRoom: () => null,
    renderSlimRail: () => null,
    renderAdminHint: () => null,
    renderContextSidebar: () => null,
    renderMobileNav: () => null,
    renderFooter: () => null,
  }),
}));

import App from '../../frontend/src/App';

const ctx = () => globalThis.__lastViewsCtx;

beforeEach(() => {
  Object.keys(h.session).forEach((key) => delete h.session[key]);
  vi.clearAllMocks();
});
afterEach(() => cleanup());

describe('App zincir yedek bağlantıları', () => {
  it.each([
    ['oturum yok, backend sağlıklı', { isAuthenticated: false, authChecked: true }, true],
    ['oturum henüz doğrulanıyor', { isAuthenticated: false, authChecked: false }, false],
    ['oturum var, backend sağlıklı', { isAuthenticated: true, authChecked: true }, false],
  ])('%s → yedek görünüm %s', (_name, session, active) => {
    Object.assign(h.session, session);
    render(<App />);
    expect(ctx().chainFallback.active).toBe(active);
    // [TR] Sağlıklı backend'de emirler zincirden okunmaz.
    expect(ctx().chainFallback.orders.active).toBe(false);
  });

  it('backend yokken açık emir zincirden listelenir, oturumsuz iptal edilir ve listeden düşer', async () => {
    Object.assign(h.session, { isAuthenticated: false, authChecked: false, tradesBackendUnavailable: true });
    render(<App />);
    expect(h.getOrder).not.toHaveBeenCalled();
    act(() => ctx().setCurrentView('profile'));
    await waitFor(() => expect(ctx().myOrders).toHaveLength(1));
    await act(async () => { await ctx().orderActions.handleDeleteOrder(ctx().myOrders[0]); });
    expect(h.cancelSellOrder).toHaveBeenCalledWith(1n);
    expect(ctx().myOrders).toEqual([]);
  });
});

// [TR] ER-0002: yedek metin nedeni App'ten bayrakla gelir; sunucu arızası oturumsuzluktan önceliklidir.
describe('App yedek metin bayrağı (signedOut)', () => {
  it.each([
    ['oturum yok, backend sağlıklı', { isAuthenticated: false, authChecked: true }, true],
    ['backend arızası + oturum yok', { isAuthenticated: false, authChecked: true, tradesBackendUnavailable: true }, false],
    ['backend arızası + oturum var', { isAuthenticated: true, authChecked: true, tradesBackendUnavailable: true }, false],
  ])('%s → signedOut %s', (_name, session, signedOut) => {
    Object.assign(h.session, session);
    render(<App />);
    expect(ctx().chainFallback.signedOut).toBe(signedOut);
  });
});
