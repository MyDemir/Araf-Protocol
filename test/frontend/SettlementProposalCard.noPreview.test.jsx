import React from 'react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import SettlementProposalCard from '../../frontend/src/components/SettlementProposalCard';

afterEach(() => cleanup());

const MAKER = '0x1111111111111111111111111111111111111111';
const TAKER = '0x2222222222222222222222222222222222222222';
const WARNING = /Sunucu önizlemesi alınamadı\. Tutarları kontrat kuralına göre kendiniz kontrol edin; işlem yine kontrat tarafından hesaplanır\./;
const okFetch = () => vi.fn().mockResolvedValue({ ok: true, json: async () => ({ preview: { pool: '1000000' } }) });
const failFetch = () => vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));

const renderCard = async ({ authenticatedFetch, tradeId = 'db-id', proposal = null, liveBps = 6000 }) => {
  const fns = {
    getTrade: vi.fn().mockResolvedValue({ maker: MAKER, taker: TAKER }), chainGuard: vi.fn(async () => {}),
    proposeSettlement: vi.fn().mockResolvedValue(undefined),
    acceptSettlement: vi.fn().mockResolvedValue(undefined),
    getSettlementProposal: vi.fn().mockResolvedValue({ id: 3n, proposer: MAKER, makerShareBps: liveBps, expiresAt: 4_000_000_000n, state: 1 }),
  };
  render(
    <SettlementProposalCard
      activeTrade={{ id: tradeId, onchainId: '7', state: 'CHALLENGED', makerFull: MAKER, takerFull: TAKER, settlementProposal: proposal }}
      userRole={proposal ? 'taker' : 'maker'}
      address={proposal ? TAKER : MAKER}
      lang="TR"
      authenticatedFetch={authenticatedFetch}
      settlementContractFns={fns}
      fetchMyTrades={vi.fn()}
      showToast={vi.fn()}
      isContractLoading={false}
      setIsContractLoading={vi.fn()}
    />,
  );
  await act(async () => {});
  return fns;
};

const offer = { id: 3, state: 'PROPOSED', proposer: MAKER, makerShareBps: 6000, takerShareBps: 4000, expiresAt: '2099-01-01T00:00:00.000Z' };

describe('ER-0004: sunucu önizlemesi isteğe bağlı', () => {
  it.each([
    ['önizleme hata verir', { authenticatedFetch: failFetch() }],
    ['backend trade kaydı yok', { authenticatedFetch: okFetch(), tradeId: null }],
  ])('teklif (%s): uyarı ve "Önizlemesiz gönder" görünür, propose çağrılır', async (_name, props) => {
    const fns = await renderCard(props);
    expect(screen.queryByRole('button', { name: 'Önizlemesiz gönder' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Teklifi önizle' }));
    const send = await screen.findByRole('button', { name: 'Önizlemesiz gönder' });
    expect(screen.getByText(WARNING)).toBeTruthy();
    expect(fns.proposeSettlement).not.toHaveBeenCalled();
    fireEvent.click(send);
    await vi.waitFor(() => expect(fns.proposeSettlement).toHaveBeenCalledTimes(1));
  });

  it('önizleme başarılıyken ikinci düğme görünmez', async () => {
    await renderCard({ authenticatedFetch: okFetch() });
    fireEvent.click(screen.getByRole('button', { name: 'Teklifi önizle' }));
    await screen.findByRole('button', { name: 'Teklifi zincire gönder' });
    expect(screen.queryByRole('button', { name: 'Önizlemesiz gönder' })).toBeNull();
    expect(screen.queryByText(WARNING)).toBeNull();
  });

  it('kabul: canlı teklif zincirden okunur, gösterilir ve önizlemesiz kabul edilir', async () => {
    const fns = await renderCard({ authenticatedFetch: failFetch(), proposal: offer, liveBps: 7000 });
    fireEvent.click(screen.getByRole('button', { name: 'Kabul Et (Önizleme)' }));
    const accept = await screen.findByRole('button', { name: 'Önizlemesiz kabul et' });
    expect(screen.getByText(WARNING)).toBeTruthy();
    expect(screen.getByTestId('settlement-live-offer').textContent).toContain('30');
    expect(fns.acceptSettlement).not.toHaveBeenCalled();
    fireEvent.click(accept);
    await vi.waitFor(() => expect(fns.acceptSettlement).toHaveBeenCalledWith(7n, 3n));
  });

  it('kabul: teklif uyarıdan sonra değişirse tx gitmez, önce güncel değer onaylanır (CHANGED)', async () => {
    const fns = await renderCard({ authenticatedFetch: failFetch(), proposal: offer });
    fireEvent.click(screen.getByRole('button', { name: 'Kabul Et (Önizleme)' }));
    const accept = await screen.findByRole('button', { name: 'Önizlemesiz kabul et' });
    fns.getSettlementProposal.mockResolvedValue({ id: 4n, proposer: MAKER, makerShareBps: 9000, expiresAt: 4_000_000_000n, state: 1 });
    fireEvent.click(accept);
    const confirm = await screen.findByRole('button', { name: 'Güncel teklifi onayla' });
    expect(fns.acceptSettlement).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    fireEvent.click(await screen.findByRole('button', { name: 'Önizlemesiz kabul et' }));
    await vi.waitFor(() => expect(fns.acceptSettlement).toHaveBeenCalledWith(7n, 4n));
  });
});
