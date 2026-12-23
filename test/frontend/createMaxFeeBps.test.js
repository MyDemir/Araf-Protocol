import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildCreateOrderAction,
  resolveCreateMaxFeeBps,
} from '../../frontend/src/app/actions/orderCreationActions';

vi.mock('wagmi', () => ({
  usePublicClient: () => ({}),
  useWalletClient: () => ({ data: null }),
  useChainId: () => 84532,
  useAccount: () => ({ chainId: 84532 }),
}));

// [TR] create* _maxFeeBps: imzadaki ücret üst sınırı kullanıcıya gösterilen ücret config'idir (ek tolerans yok).
// [EN] create* _maxFeeBps: the signed fee ceiling is the fee config shown to the user (no extra tolerance).
const makeDeps = (overrides = {}) => {
  const state = {
    makerTier: 1, makerAmount: '100', makerRate: '34', makerMinLimit: '', makerFiat: 'TRY',
    makerToken: 'USDT', makerSide: 'SELL_CRYPTO', ...(overrides.state || {}),
  };
  return {
    getFormState: () => state,
    resetForm: vi.fn(),
    requireSignedSessionForActiveWallet: vi.fn(() => true),
    supportedTokens: { USDT: { address: '0x0000000000000000000000000000000000000001', decimalsRequired: true } },
    address: '0xabc0000000000000000000000000000000000000',
    lang: 'EN',
    isContractLoading: vi.fn(() => false),
    setIsContractLoading: vi.fn(),
    setLoadingText: vi.fn(),
    setShowMakerModal: vi.fn(),
    showToast: vi.fn(),
    getTokenDecimals: vi.fn(async () => 6),
    getAllowance: vi.fn(async () => 1_000_000_000_000n),
    approveToken: vi.fn(async () => undefined),
    createSellOrder: vi.fn(async () => undefined),
    createBuyOrder: vi.fn(async () => undefined),
    fillSellOrder: vi.fn(), fillBuyOrder: vi.fn(), cancelSellOrder: vi.fn(), cancelBuyOrder: vi.fn(),
    canonicalizePayoutProfileDraft: vi.fn((v) => ({ rail: v.rail || 'TR_IBAN', country: v.country || 'TR' })),
    payoutProfileDraft: { rail: 'TR_IBAN', country: 'TR' },
    paymentRiskConfig: { TR: { TR_IBAN: { riskLevel: 'MEDIUM', enabled: true } } },
    hasPayoutProfile: true,
    effectiveTier: 4,
    feeConfig: { takerFeeBps: 15, makerFeeBps: 15 },
    ...overrides,
  };
};

describe('create _maxFeeBps', () => {
  it('resolveCreateMaxFeeBps: larger of taker/maker, no tolerance; unknown or invalid -> null', () => {
    expect(resolveCreateMaxFeeBps({ takerFeeBps: 15, makerFeeBps: 15 })).toBe(15);
    expect(resolveCreateMaxFeeBps({ takerFeeBps: 20, makerFeeBps: 50 })).toBe(50);
    expect(resolveCreateMaxFeeBps({ takerFeeBps: 50, makerFeeBps: 20 })).toBe(50);
    expect(resolveCreateMaxFeeBps({ takerFeeBps: 0, makerFeeBps: 0 })).toBe(0);
    expect(resolveCreateMaxFeeBps(null)).toBeNull();
    expect(resolveCreateMaxFeeBps({ takerFeeBps: 15 })).toBeNull();
    expect(resolveCreateMaxFeeBps({ takerFeeBps: 1.5, makerFeeBps: 15 })).toBeNull();
    expect(resolveCreateMaxFeeBps({ takerFeeBps: -1, makerFeeBps: 15 })).toBeNull();
    expect(resolveCreateMaxFeeBps({ takerFeeBps: 70000, makerFeeBps: 15 })).toBeNull();
  });

  it('SELL and BUY pass the displayed fee as the 7th create argument', async () => {
    const sell = makeDeps({ feeConfig: { takerFeeBps: 15, makerFeeBps: 30 } });
    await buildCreateOrderAction(sell)();
    expect(sell.createSellOrder).toHaveBeenCalledTimes(1);
    expect(sell.createSellOrder.mock.calls[0]).toHaveLength(7);
    expect(sell.createSellOrder.mock.calls[0][6]).toBe(30);

    const buy = makeDeps({ state: { makerSide: 'BUY_CRYPTO' }, feeConfig: { takerFeeBps: 40, makerFeeBps: 15 } });
    await buildCreateOrderAction(buy)();
    expect(buy.createBuyOrder).toHaveBeenCalledTimes(1);
    expect(buy.createBuyOrder.mock.calls[0][6]).toBe(40);
  });

  it.each([null, undefined, {}, { takerFeeBps: 'x', makerFeeBps: 15 }])(
    'unknown fee config (%j): no approve, no create, error toast (fail-closed)',
    async (feeConfig) => {
      const deps = makeDeps({ feeConfig, getAllowance: vi.fn(async () => 0n) });
      await buildCreateOrderAction(deps)();
      expect(deps.approveToken).not.toHaveBeenCalled();
      expect(deps.createSellOrder).not.toHaveBeenCalled();
      expect(deps.showToast).toHaveBeenCalledWith(expect.stringContaining('Protocol fee could not be read'), 'error');
    },
  );

  it('useArafContract: normalizeMaxFeeBpsInput has no default and rejects non-uint16', async () => {
    vi.stubEnv('VITE_ESCROW_ADDRESS', '0x00000000000000000000000000000000000000AA');
    const { normalizeMaxFeeBpsInput } = await import('../../frontend/src/hooks/useArafContract');
    expect(normalizeMaxFeeBpsInput(15)).toBe(15);
    expect(normalizeMaxFeeBpsInput(0)).toBe(0);
    expect(normalizeMaxFeeBpsInput(65535)).toBe(65535);
    for (const bad of [undefined, null, '', -1, 65536, 1.5, 'abc']) {
      expect(() => normalizeMaxFeeBpsInput(bad)).toThrow(/_maxFeeBps/);
    }
    vi.unstubAllEnvs();
  });

  it('ABI fragments end with uint16 _maxFeeBps', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../frontend/src/hooks/useArafContract.js'), 'utf8');
    for (const fn of ['createSellOrder', 'createBuyOrder']) {
      expect(src).toContain(`'function ${fn}(address _token, uint256 _totalAmount, uint256 _minFillAmount, uint8 _tier, bytes32 _orderRef, uint8 _paymentRiskLevel, uint16 _maxFeeBps) returns (uint256 orderId)'`);
    }
  });
});

describe('FeeAboveMax revert is decodable and translated', () => {
  it('has an ABI fragment and distinct TR/EN copy', async () => {
    const { ARAF_CONTRACT_ERROR_ABI, describeContractErrorName } = await import('../../frontend/src/app/contractErrors');
    expect(ARAF_CONTRACT_ERROR_ABI).toContain('error FeeAboveMax()');
    expect(describeContractErrorName('FeeAboveMax', 'TR')).toMatch(/ücret/);
    expect(describeContractErrorName('FeeAboveMax', 'EN')).toMatch(/fee/);
  });
});
