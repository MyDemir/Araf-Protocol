import React from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const contractMocks = vi.hoisted(() => ({
  releaseFunds: vi.fn(),
  challengeTrade: vi.fn(),
  autoRelease: vi.fn(),
  pingMaker: vi.fn(),
  pingTakerForChallenge: vi.fn(),
  reportPayment: vi.fn(),
  burnExpired: vi.fn(),
  proposeOrApproveCancel: vi.fn(),
  expirePaymentWindow: vi.fn(),
}));

vi.mock('wagmi', () => ({
  useAccount: () => ({ address: '0xTaker000000000000000000000000000000000001', isConnected: true, connector: null }),
  useConnect: () => ({ connect: vi.fn(), connectors: [] }),
  useDisconnect: () => ({ disconnect: vi.fn() }),
  useSignMessage: () => ({ signMessageAsync: vi.fn() }),
  useSwitchChain: () => ({ switchChainAsync: vi.fn(), isPending: false }),
  useChainId: () => 31337,
  usePublicClient: () => ({}),
}));

vi.mock('../../frontend/src/hooks/useArafContract', () => ({
  usePayoutChainAccess: () => ({ expectedChainId: 31337, getChainTrade: vi.fn(), verifyMessage: vi.fn() }),
  useArafContract: () => ({
    releaseFunds: contractMocks.releaseFunds,
    challengeTrade: contractMocks.challengeTrade,
    autoRelease: contractMocks.autoRelease,
    pingMaker: contractMocks.pingMaker,
    pingTakerForChallenge: contractMocks.pingTakerForChallenge,
    reportPayment: contractMocks.reportPayment,
    burnExpired: contractMocks.burnExpired,
    proposeOrApproveCancel: contractMocks.proposeOrApproveCancel,
    expirePaymentWindow: contractMocks.expirePaymentWindow,
    fillSellOrder: vi.fn(),
    fillBuyOrder: vi.fn(),
    cancelSellOrder: vi.fn(),
    cancelBuyOrder: vi.fn(),
    getReputation: vi.fn(),
    getCurrentAmounts: vi.fn(),
    createSellOrder: vi.fn(),
    createBuyOrder: vi.fn(),
    registerWallet: vi.fn(),
    approveToken: vi.fn(),
    getAllowance: vi.fn(),
    getTokenDecimals: vi.fn(),
    getOrder: vi.fn(),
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
    isAuthenticated: true,
    setIsAuthenticated: vi.fn(),
    authChecked: true,
    authenticatedWallet: '0xTaker000000000000000000000000000000000001',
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

vi.mock('../../frontend/src/app/AppModals', () => ({
  buildAppModals: () => ({
    renderWalletModal: () => null,
    renderFeedbackModal: () => null,
    renderMakerModal: () => null,
    renderProfileModal: () => null,
    renderTermsModal: () => null,
    renderFillConfirm: () => null,
  }),
}));

vi.mock('../../frontend/src/app/shell/AppShell', () => ({
  default: ({ navigation, panel, mobileBottom, outlet, modals }) => (
    <div>
      {navigation}
      {panel}
      {mobileBottom}
      {outlet}
      {modals}
    </div>
  ),
}));

import AppProviders from '../../frontend/src/app/providers/AppProviders.jsx';
import App from '../../frontend/src/App.jsx';
import { loadUiLab } from '../../frontend/src/app/uiLab';

// [TR] KÖK NEDEN (ara sıra kırılan test): App, UI Lab modülünü `loadUiLab()` ile tembel (dynamic import) yükler ve
//      "Open dev scenario controller" düğmesi ancak o import çözülünce görünür. İlk testte bu modül ağacı vitest
//      worker'ında soğuk derlenir; paralel koşuda CPU doygunken bu >1 sn sürüp findBy zaman aşımını (varsayılan 1000 ms)
//      aşıyordu. Zaman aşımı büyütülmez: modül ağacı testlerden ÖNCE ısıtılır, böylece test yalnız App davranışını bekler.
// [EN] ROOT CAUSE (intermittent failure): App lazy-loads the UI Lab via dynamic import and the controller button only
//      exists once it resolves. On a cold vitest worker under CPU contention that first compile exceeded findBy's
//      default 1000 ms. We do not raise the timeout; the module graph is warmed before the tests run.
beforeAll(async () => { await loadUiLab(); });

const renderApp = () => render(<AppProviders><App /></AppProviders>);

const applyTradeRoomScenario = async (label) => {
  fireEvent.click(await screen.findByRole('button', { name: /Open dev scenario controller/i }));
  fireEvent.click(screen.getByRole('button', { name: label }));
  fireEvent.click(screen.getByRole('button', { name: 'Apply to real App view' }));
  await waitFor(() => expect(screen.getByText(/Active: tradeRoom/i)).toBeInTheDocument());
};

const openActionLog = () => {
  const controller = screen.getByTestId('dev-scenario-controller');
  return within(controller).getByTestId('ui-lab-action-log');
};

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('App-level Trade Room dev scenarios', () => {
  it('renders locked-taker through the real TradeRoomPage flow with payment proof guidance', async () => {
    renderApp();

    await applyTradeRoomScenario('LOCKED / taker');

    expect(screen.getByText('Payment proof is needed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Report Payment' })).toBeInTheDocument();
    expect(screen.getAllByText('Payment proof is required.').length).toBeGreaterThan(0);
  });

  it('renders paid-maker release CTA and logs the mock action instead of calling real contracts', async () => {
    renderApp();

    await applyTradeRoomScenario('PAID / maker');
    fireEvent.click(screen.getByRole('button', { name: 'Release Funds' }));

    expect(contractMocks.releaseFunds).not.toHaveBeenCalled();
    expect(contractMocks.challengeTrade).not.toHaveBeenCalled();
    expect(openActionLog()).toHaveTextContent('release_funds');
    expect(openActionLog()).toHaveTextContent('paid-maker');
  });

  it('renders challenged-maker settlement guidance inside the real TradeRoomPage flow', async () => {
    renderApp();

    await applyTradeRoomScenario('CHALLENGED / maker');

    // [TR] Maker itiraz sonrası da onaylayabilir; uzlaşma kartı ve eriyen süreler tek yerde gösterilir.
    expect(screen.getByText(/Araf does not decide/i)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Release Funds/i })).toHaveLength(1);
    expect(screen.getByTestId('settlement-proposal-card')).toBeInTheDocument();
    expect(screen.queryByText(/What is happening\?/i)).not.toBeInTheDocument();
  });
});
