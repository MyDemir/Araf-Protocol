import React from 'react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import {
  CHAIN_ORDERS_MAX_READS,
  loadChainOpenOrders,
  recentOrderIds,
  shouldUseChainOrders,
} from '../../frontend/src/app/chainOrders';
import { useChainOpenOrders } from '../../frontend/src/app/useChainOpenOrders';
import ProfileContextPage from '../../frontend/src/app/contexts/profile/ProfileContextPage';
import { ME, OTHER, USDT } from './chainTradeFixture';

afterEach(() => cleanup());

const chainOrder = (id, overrides = {}) => ({
  id: BigInt(id), owner: ME, side: 0, tokenAddress: USDT, totalAmount: 100_000_000n,
  remainingAmount: 40_000_000n, minFillAmount: 10_000_000n, tier: 1, state: 0, ...overrides,
});

describe('ER-0001: zincirden açık emir okuma', () => {
  it('yalnız sahibi olunan, açık ve kalanı > 0 emirleri döndürür', async () => {
    const book = {
      1: chainOrder(1),
      2: chainOrder(2, { owner: OTHER }),
      3: chainOrder(3, { state: 2 }),
      4: chainOrder(4, { state: 3 }),
      5: chainOrder(5, { remainingAmount: 0n, state: 1 }),
      6: chainOrder(6, { state: 1, side: 1 }),
    };
    const { orders, failedIds } = await loadChainOpenOrders({
      viewer: ME, readCounter: async () => 7n, readOrder: async (id) => book[id] || null,
      supportedTokens: { USDT },
    });
    expect(orders.map((o) => o.onchainId)).toEqual(['6', '1']);
    expect(orders[0]).toMatchObject({ side: 'BUY_CRYPTO', status: 'PARTIALLY_FILLED', crypto: 'USDT', remainingAmount: 40 });
    expect(failedIds).toEqual(['7']);
  });

  it('en yeniden geriye en fazla 200 id okur, aynı anda en fazla 4', async () => {
    let active = 0;
    let peak = 0;
    const readOrder = vi.fn(async (id) => {
      active += 1; peak = Math.max(peak, active);
      await Promise.resolve();
      active -= 1;
      return chainOrder(id);
    });
    const { orders } = await loadChainOpenOrders({ viewer: ME, readCounter: async () => 1000n, readOrder });
    expect(CHAIN_ORDERS_MAX_READS).toBe(200);
    expect(readOrder).toHaveBeenCalledTimes(200);
    expect(orders[0].onchainId).toBe('1000');
    expect(orders.at(-1).onchainId).toBe('801');
    expect(peak).toBeLessThanOrEqual(4);
    expect(recentOrderIds(3n)).toEqual(['3', '2', '1']);
    expect(recentOrderIds(0n)).toEqual([]);
  });

  it('sayaç okunamazsa hata verir', async () => {
    await expect(loadChainOpenOrders({ viewer: ME, readCounter: async () => null, readOrder: vi.fn() })).rejects.toThrow();
  });

  it('yalnız backend emir listesi alınamadığında açılır', () => {
    const base = { isConnected: true, address: ME };
    expect(shouldUseChainOrders({ ...base, isAuthenticated: false, backendUnavailable: true })).toBe(true);
    expect(shouldUseChainOrders({ ...base, isAuthenticated: true, myOrdersUnavailable: true })).toBe(true);
    expect(shouldUseChainOrders({ ...base, isAuthenticated: true, backendUnavailable: true })).toBe(false);
    expect(shouldUseChainOrders({ ...base, isAuthenticated: false })).toBe(false);
    expect(shouldUseChainOrders({ ...base, isConnected: false, backendUnavailable: true })).toBe(false);
  });

  it('hook yalnız etkinken okur', async () => {
    const readCounter = vi.fn(async () => 1n);
    const readOrder = vi.fn(async (id) => chainOrder(id));
    const { result, rerender } = renderHook((props) => useChainOpenOrders(props), {
      initialProps: { enabled: false, viewActive: true, address: ME, readCounter, readOrder },
    });
    expect(readCounter).not.toHaveBeenCalled();
    rerender({ enabled: true, viewActive: true, address: ME, readCounter, readOrder });
    await waitFor(() => expect(result.current.orders).toHaveLength(1));
  });

  it.each([
    ['oturumsuz (sunucu yok) profil görünümü', false],
    ['oturumlu ama orders/my alınamayan Emirlerim sekmesi', true],
  ])('%s: zincir notu ve çalışan İptal düğmesi', (_name, isAuthenticated) => {
    const handleDeleteOrder = vi.fn();
    const order = { id: 'chain-9', onchainId: '9', side: 'SELL_CRYPTO', status: 'OPEN', crypto: 'USDT', totalAmount: 10, remainingAmount: 10, minFillAmount: 1, tier: 0, hasPrice: false };
    render(
      <ProfileContextPage
        lang="TR" isConnected isAuthenticated={isAuthenticated} initialActiveTab="orders" myOrders={[order]}
        confirmDeleteId="chain-9" setConfirmDeleteId={vi.fn()} handleDeleteOrder={handleDeleteOrder}
        chainFallback={{ active: !isAuthenticated, trades: [], failedIds: [], orders: { active: true, loadedAt: 1, failedCount: 0 } }}
      />,
    );
    expect(screen.getByTestId('chain-orders-note').textContent).toContain('Zincirden okundu (sunucuya ulaşılamadı)');
    expect(screen.getByTestId('chain-orders-note').textContent).toContain('200');
    fireEvent.click(screen.getByRole('button', { name: /Evet, iptal et/ }));
    expect(handleDeleteOrder).toHaveBeenCalledWith(order);
  });
});
