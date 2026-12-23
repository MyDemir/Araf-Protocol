// BLG-KA-0006: Tier 0/1 alış emrinde kısmi doluma izin verilince emir sahibi cooldown uyarısı görünmeli.
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { buildAppModals } from '../../frontend/src/app/AppModals';

afterEach(cleanup);

// 100 USDT x 34 = 3400 TRY; min 100 TRY => kısmi dolum mümkün.
const renderModal = (overrides = {}) => {
  const modals = buildAppModals({
    lang: 'EN',
    showMakerModal: true,
    setShowMakerModal: vi.fn(),
    makerSide: 'BUY_CRYPTO',
    makerTier: 1,
    makerToken: 'USDT',
    makerFiat: 'TRY',
    makerAmount: '100',
    makerRate: '34',
    makerMinLimit: '100',
    userReputation: { effectiveTier: 3 },
    SUPPORTED_TOKEN_ADDRESSES: { USDT: '0x1' },
    onchainTokenMap: {},
    ...overrides,
  });
  render(<div>{modals.renderMakerModal()}</div>);
};

const warning = () => screen.queryByTestId('maker-buy-cooldown-warning');

describe('buy order cooldown warning', () => {
  it.each([0, 1])('shows on tier %i buy order with a small minimum', (makerTier) => {
    renderModal({ makerTier });
    expect(warning().textContent).toContain(`Tier ${makerTier} buy order`);
    expect(warning().textContent).toContain('4 hours');
  });

  it('is translated to TR', () => {
    renderModal({ lang: 'TR' });
    expect(warning().textContent).toContain('4 saat');
  });

  it.each([
    ['sell order', { makerSide: 'SELL_CRYPTO' }],
    ['tier 2 order', { makerTier: 2 }],
    ['empty minimum (single fill)', { makerMinLimit: '' }],
    ['minimum equal to the total', { makerMinLimit: '3400' }],
    ['no amount yet', { makerAmount: '' }],
  ])('is hidden for %s', (_label, overrides) => {
    renderModal(overrides);
    expect(warning()).toBeNull();
  });
});
