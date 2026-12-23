import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import RewardsPanel from '../../frontend/src/app/contexts/profile/RewardsPanel';

vi.mock('../../frontend/src/hooks/useRewardsContract', () => ({ useRewardsContract: () => ({ isConfigured: false, isSupportedChain: true }) }));

const DAY = 86400;
const DUR = 30 * DAY;
const NOW = 100 * DUR + 10 * DAY;
const ME = '0x1111111111111111111111111111111111111111';
const USDT = '0x2222222222222222222222222222222222222222';

const trade = (id, resolvedAt, extra = {}) => ({
  _id: `m${id}`, onchain_escrow_id: String(id), status: 'RESOLVED', resolution_type: 'MANUAL_RELEASE', tier: 1,
  maker_address: ME, taker_address: USDT, timers: { resolved_at: new Date(resolvedAt * 1000).toISOString() }, ...extra,
});

const reader = (recorded = new Set()) => ({
  isConfigured: true,
  isSupportedChain: true,
  tokens: { USDT },
  currentEpoch: async () => 100n,
  epochDuration: async () => BigInt(DUR),
  claimDelay: async () => BigInt(DAY),
  claimWindow: async () => BigInt(7 * DAY),
  totalWeight: async () => 0n,
  userWeight: async () => 0n,
  epochRewardPool: async () => 0n,
  epochTokenFinalized: async () => false,
  hasClaimed: async () => false,
  isTradeRecorded: vi.fn(async (id) => recorded.has(String(id))),
  recordTradeOutcome: vi.fn(async (id) => { recorded.add(String(id)); }),
});

const renderPanel = (rewards, trades, lang = 'TR') => render(
  <RewardsPanel lang={lang} address={ME} rewardsReader={rewards} now={NOW}
    fetchClaimHistory={async () => []} fetchTradeHistory={async () => trades} />,
);

describe('ödül kaydı düğmesi', () => {
  afterEach(cleanup);
  it('kaydedilmemiş ve penceresi açık işlemde görünür; tıklanınca kaydeder ve satır Kaydedildi olur', async () => {
    const rewards = reader();
    renderPanel(rewards, [trade(7, NOW - DAY)]);
    const row = await screen.findByTestId('record-row-7');
    expect(screen.getByTestId('rewards-unrecorded').textContent).toContain('gaz ücretini siz ödersiniz');
    fireEvent.click(within(row).getByRole('button', { name: 'Ödül için kaydet' }));
    await waitFor(() => expect(within(screen.getByTestId('record-row-7')).getByText('Kaydedildi')).toBeTruthy());
    expect(rewards.recordTradeOutcome).toHaveBeenCalledWith('7');
    expect(within(screen.getByTestId('record-row-7')).queryByRole('button')).toBeNull();
  });

  it('kayıtlı, penceresi kapalı, Tier 0, RESOLVED olmayan işlemde düğme yok', async () => {
    const rewards = reader(new Set(['1']));
    renderPanel(rewards, [
      trade(1, NOW - DAY),
      trade(2, NOW - 2 * DUR),
      trade(3, NOW - DAY, { tier: 0 }),
      trade(4, NOW - DAY, { status: 'CANCELED' }),
      trade(5, NOW - DAY),
    ], 'EN');
    await screen.findByTestId('record-row-5');
    expect(screen.getAllByRole('button', { name: 'Record for rewards' })).toHaveLength(1);
    for (const id of [1, 2, 3, 4]) expect(screen.queryByTestId(`record-row-${id}`)).toBeNull();
  });

  it('kayıt durumu okunamazsa düğme gösterilmez', async () => {
    const rewards = reader();
    rewards.isTradeRecorded = vi.fn(async () => { throw new Error('rpc'); });
    renderPanel(rewards, [trade(9, NOW - DAY)]);
    await waitFor(() => expect(rewards.isTradeRecorded).toHaveBeenCalled());
    expect(screen.queryByTestId('rewards-unrecorded')).toBeNull();
  });
});
