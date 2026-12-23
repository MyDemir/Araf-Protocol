import React from 'react';
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertOrderMatchesChain, assertTradeMatchesChain } from '../../frontend/src/app/chainGuards';
import { buildStartTradeAction, buildTradeRoomActions } from '../../frontend/src/app/actions/contractLifecycleActions';
import { useSettlementActions } from '../../frontend/src/app/contexts/settlement/useSettlementActions';
import SettlementProposalCard from '../../frontend/src/components/SettlementProposalCard';
import { resolveSystemStatuses } from '../../frontend/src/app/shell/SystemStatusBar';
import ProfileContextPage from '../../frontend/src/app/contexts/profile/ProfileContextPage';
import RewardsPanel from '../../frontend/src/app/contexts/profile/RewardsPanel';
import { markInfraOk, markInfraFailure } from '../../frontend/src/app/infraHealth';
import { ME, OTHER, THIRD, USDT, chainTrade } from './chainTradeFixture';

vi.mock('../../frontend/src/hooks/useRewardsContract', () => ({ useRewardsContract: () => ({ isConfigured: false, isSupportedChain: true }) }));

afterEach(() => cleanup());

const MISMATCH = 'do not match the chain';
const displayed = { cryptoAmountRaw: '100000000', tokenAddress: USDT, counterparty: OTHER };
const check = (over = {}) => assertTradeMatchesChain({ getTrade: async () => chainTrade(), onchainId: '1', viewer: ME, expectedRole: 'maker', displayed, ...over });

describe('assertTradeMatchesChain', () => {
  it('passes when role, amount, token and counterparty match', async () => {
    await expect(check()).resolves.toBeTruthy();
    await expect(check({ viewer: OTHER, expectedRole: 'taker', displayed: { ...displayed, counterparty: ME } })).resolves.toBeTruthy();
  });

  it.each([
    ['wrong role', { expectedRole: 'taker' }],
    ['stranger wallet', { viewer: THIRD }],
    ['amount', { displayed: { ...displayed, cryptoAmountRaw: '1' } }],
    ['unknown amount', { displayed: { ...displayed, cryptoAmountRaw: null } }],
    ['token', { displayed: { ...displayed, tokenAddress: THIRD } }],
    ['counterparty', { displayed: { ...displayed, counterparty: THIRD } }],
    ['no record', { displayed: null }],
  ])('rejects a %s mismatch', async (_name, over) => {
    await expect(check(over)).rejects.toMatchObject({ code: 'TRADE_MISMATCH' });
  });

  it.each([
    ['throws', async () => { throw new Error('rpc'); }],
    ['returns null', async () => null],
  ])('fails closed when the read %s', async (_name, getTrade) => {
    await expect(check({ getTrade })).rejects.toMatchObject({ code: 'UNREADABLE' });
  });

  it('skips the role for permissionless actions but still checks amount and token', async () => {
    await expect(check({ viewer: THIRD, expectedRole: null })).resolves.toBeTruthy();
    await expect(check({ viewer: THIRD, expectedRole: null, displayed: { ...displayed, cryptoAmountRaw: '2' } })).rejects.toMatchObject({ code: 'TRADE_MISMATCH' });
  });
});

const roomTrade = { id: 'db', onchainId: '1', crypto: 'USDT', cryptoAmountRaw: '100000000', makerFull: ME, takerFull: OTHER };
const roomDeps = (over = {}) => ({
  lang: 'EN', address: ME, userRole: 'maker', supportedTokenAddresses: { USDT }, activeTrade: roomTrade, activeEscrows: [],
  isContractLoading: false, setIsContractLoading: vi.fn(), showToast: vi.fn(), getTrade: vi.fn(async () => chainTrade({ state: 'PAID' })),
  releaseFunds: vi.fn(async () => undefined), burnExpired: vi.fn(async () => undefined), autoRelease: vi.fn(async () => undefined),
  authenticatedFetch: vi.fn(async () => ({ ok: true })), setActiveTrade: vi.fn(), setTradeState: vi.fn(), setCurrentView: vi.fn(),
  fetchMyTrades: vi.fn(), sleep: vi.fn(async () => undefined), setCancelStatus: vi.fn(), setChargebackAccepted: vi.fn(), ...over,
});

describe('trade room actions verify the chain before signing', () => {
  it('signs when the screen matches the chain', async () => {
    const deps = roomDeps();
    await buildTradeRoomActions(deps).handleRelease();
    expect(deps.releaseFunds).toHaveBeenCalledWith(1n);
  });

  it.each([
    ['role', { userRole: 'maker', address: OTHER }],
    ['amount', { activeTrade: { ...roomTrade, cryptoAmountRaw: '5' } }],
    ['token', { supportedTokenAddresses: { USDT: THIRD } }],
  ])('blocks release on a %s mismatch, before any backend or chain write', async (_name, over) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const deps = roomDeps(over);
    await buildTradeRoomActions(deps).handleRelease();
    expect(deps.releaseFunds).not.toHaveBeenCalled();
    expect(deps.authenticatedFetch).not.toHaveBeenCalled();
    expect(deps.showToast).toHaveBeenCalledWith(expect.stringContaining(MISMATCH), 'error');
    expect(deps.setIsContractLoading).toHaveBeenLastCalledWith(false);
  });

  it('blocks when the chain cannot be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const deps = roomDeps({ getTrade: vi.fn(async () => null) });
    await buildTradeRoomActions(deps).handleRelease();
    expect(deps.releaseFunds).not.toHaveBeenCalled();
    expect(deps.showToast).toHaveBeenCalledWith(expect.stringContaining('Could not verify on-chain'), 'error');
  });

  it('takes the displayed values of the requested tradeId from the escrow list (auto release)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const escrow = { onchainId: '1', rawTrade: { ...roomTrade, cryptoAmountRaw: '5' } };
    const base = { address: OTHER, userRole: 'taker', activeTrade: null };
    const bad = roomDeps({ ...base, activeEscrows: [escrow] });
    await buildTradeRoomActions(bad).handleAutoRelease('1');
    expect(bad.autoRelease).not.toHaveBeenCalled();
    const good = roomDeps({ ...base, activeEscrows: [{ onchainId: '1', rawTrade: roomTrade }] });
    await buildTradeRoomActions(good).handleAutoRelease('1');
    expect(good.autoRelease).toHaveBeenCalledWith(1n);
  });
});

const order = { id: 'o', onchainId: 12, crypto: 'USDT', side: 'BUY_CRYPTO', ownerAddress: OTHER, remainingAmountRaw: '100000000' };
const onchainOrder = { owner: OTHER, side: 1, state: 0, tokenAddress: USDT, remainingAmount: 100_000_000n, minFillAmount: 1n, tier: 1 };
const fillDeps = (chain = {}) => ({
  lang: 'EN', address: ME, isContractLoading: () => false, supportedTokenAddresses: { USDT }, hasPayoutProfile: true,
  getOrder: vi.fn(async () => ({ ...onchainOrder, ...chain })), getAllowance: vi.fn(async () => 10n ** 12n), approveToken: vi.fn(),
  fillSellOrder: vi.fn(), fillBuyOrder: vi.fn(async () => ({ tradeId: 1n })), confirmFn: vi.fn(() => true), sleep: vi.fn(async () => undefined),
  authenticatedFetch: vi.fn(async () => ({ ok: true, json: async () => ({ trade: { _id: 'db' } }) })),
  showToast: vi.fn(), setIsContractLoading: vi.fn(), setLoadingText: vi.fn(), setActiveTrade: vi.fn(), setUserRole: vi.fn(),
  setTradeState: vi.fn(), setCancelStatus: vi.fn(), setChargebackAccepted: vi.fn(), setCurrentView: vi.fn(),
});

describe('fill is blocked when the order differs from the chain', () => {
  it.each([
    ['owner', { owner: THIRD }],
    ['side', { side: 0 }],
    ['token', { tokenAddress: THIRD }],
    ['state', { state: 2 }],
    ['remaining amount', { remainingAmount: 60_000_000n }],
  ])('%s', async (_name, chain) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const deps = fillDeps(chain);
    await buildStartTradeAction(deps)(order);
    expect(deps.approveToken).not.toHaveBeenCalled();
    expect(deps.fillBuyOrder).not.toHaveBeenCalled();
    expect(deps.showToast).toHaveBeenCalledWith(expect.stringContaining(MISMATCH), 'error');
  });

  it('assertOrderMatchesChain rejects an amount other than the shown one', () => {
    const args = { onchainOrder, order, side: 'BUY_CRYPTO', tokenAddress: USDT, fillAmountRaw: 5n };
    expect(() => assertOrderMatchesChain({ ...args, shownAmountRaw: '6' })).toThrow();
    expect(() => assertOrderMatchesChain({ ...args, shownAmountRaw: '5' })).not.toThrow();
  });

  it('after a BUY order fill the room record has filler=maker, owner=taker and the next action is not blocked', async () => {
    const deps = fillDeps();
    await buildStartTradeAction(deps)(order);
    expect(deps.fillBuyOrder).toHaveBeenCalledTimes(1);
    const room = deps.setActiveTrade.mock.calls[0][0];
    expect(room).toMatchObject({ makerFull: ME, takerFull: OTHER, cryptoAmountRaw: '100000000' });
    const next = roomDeps({ activeTrade: room, getTrade: vi.fn(async () => chainTrade({ state: 'PAID' })) });
    await buildTradeRoomActions(next).handleRelease();
    expect(next.releaseFunds).toHaveBeenCalledTimes(1);
  });
});

const settlementDeps = (over = {}) => ({
  activeTrade: { ...roomTrade, state: 'CHALLENGED' }, userRole: 'maker', address: ME, lang: 'EN',
  contractFns: { getTrade: vi.fn(async () => chainTrade({ state: 'CHALLENGED' })), supportedTokenAddresses: { USDT }, proposeSettlement: vi.fn(async () => undefined) },
  fetchMyTrades: vi.fn(), showToast: vi.fn(), isContractLoading: false, setIsContractLoading: vi.fn(), ...over,
});
const propose = async (deps) => {
  const hook = renderHook(() => useSettlementActions(deps));
  await act(async () => {});
  await act(async () => { await hook.result.current.propose({ makerShareBps: 5000, expiresAt: Math.floor(Date.now() / 1000) + 3600 }); });
  return hook;
};

describe('settlement role and pre-sign check come from getTrade', () => {
  it('uses the chain role, not the screen role', async () => {
    const hook = renderHook(() => useSettlementActions(settlementDeps({ userRole: 'taker' })));
    await act(async () => {});
    expect(hook.result.current.chainRole).toBe('maker');
  });

  it('proposes when matching; blocks on an amount mismatch', async () => {
    const good = settlementDeps();
    await propose(good);
    expect(good.contractFns.proposeSettlement).toHaveBeenCalledTimes(1);
    const bad = settlementDeps({ activeTrade: { ...roomTrade, state: 'CHALLENGED', cryptoAmountRaw: '9' } });
    await propose(bad);
    expect(bad.contractFns.proposeSettlement).not.toHaveBeenCalled();
    expect(bad.showToast).toHaveBeenCalledWith(expect.stringContaining(MISMATCH), 'error');
  });

  it('closes propose when the role cannot be read', async () => {
    const deps = settlementDeps();
    deps.contractFns.getTrade = vi.fn(async () => null);
    const hook = await propose(deps);
    expect(hook.result.current.chainRole).toBeNull();
    expect(hook.result.current.canPropose).toBe(false);
    expect(deps.contractFns.proposeSettlement).not.toHaveBeenCalled();
  });

  const renderCard = async (trade) => {
    render(
      <SettlementProposalCard
        activeTrade={{ ...roomTrade, state: 'CHALLENGED', settlementProposal: { id: 1, state: 'PROPOSED', proposer: OTHER, makerShareBps: 7000, expiresAt: 4_000_000_000 } }}
        userRole="taker" address={ME} lang="EN" fetchMyTrades={vi.fn()} showToast={vi.fn()} setIsContractLoading={vi.fn()} isContractLoading={false}
        settlementContractFns={{ getTrade: vi.fn(async () => trade), supportedTokenAddresses: { USDT } }}
      />,
    );
    await act(async () => {});
  };

  it('"You" follows the chain role (maker 70%) even if the screen role says taker', async () => {
    await renderCard(chainTrade({ state: 'CHALLENGED' }));
    expect(screen.getByTestId('settlement-proposal-card').textContent).toMatch(/You\s*70/);
  });

  it('shows no "You" when the role cannot be verified', async () => {
    await renderCard(null);
    const card = screen.getByTestId('settlement-proposal-card').textContent;
    expect(card).toContain('Your role could not be verified on-chain');
    expect(card).not.toMatch(/You\s*\d/);
  });
});

describe('backend chain difference is informational', () => {
  const statuses = (over) => resolveSystemStatuses({ isConnected: true, chainId: 84532, lang: 'EN', ...over });

  it('shows a note, no block, when the backend reports another chain', () => {
    const list = statuses({ isSupportedChain: true, deploymentChainId: 8453 });
    expect(list.map((s) => s.key)).toEqual(['backend_chain_notice']);
    expect(list[0].tone).toBe('info');
    expect(list[0].message).toContain('Chain ID 8453');
    expect(list[0].message).toContain('Chain ID 84532');
  });

  it('keeps the block on an unsupported wallet chain and stays quiet when chains match', () => {
    expect(statuses({ isSupportedChain: false, deploymentChainId: 8453, chainId: 1 }).map((s) => s.key)).toEqual(['unsupported_chain']);
    expect(statuses({ isSupportedChain: true, deploymentChainId: 84532 })).toEqual([]);
  });
});

describe('profile sign-in note for orders', () => {
  const page = (over = {}) => render(<ProfileContextPage lang="EN" isConnected isAuthenticated={false} {...over} />);

  it('shows with a healthy backend and no session; hidden otherwise', () => {
    page();
    expect(screen.getByTestId('profile-orders-signin-note').textContent).toContain('Sign in to see your orders');
    cleanup();
    page({ isConnected: false });
    expect(screen.queryByTestId('profile-orders-signin-note')).toBeNull();
    cleanup();
    act(() => { markInfraFailure('backend', async () => false); });
    page();
    expect(screen.queryByTestId('profile-orders-signin-note')).toBeNull();
    act(() => { markInfraOk('backend'); });
  });
});

describe('rewards record button', () => {
  const DUR = 30 * 86400;
  const NOW = 100 * DUR + 10 * 86400;
  const reader = {
    isConfigured: true, isSupportedChain: true, tokens: { USDT },
    currentEpoch: async () => 100n, epochDuration: async () => BigInt(DUR), claimDelay: async () => 86400n, claimWindow: async () => 7n * 86400n,
    totalWeight: async () => 0n, userWeight: async () => 0n, epochRewardPool: async () => 0n, epochTokenFinalized: async () => false,
    hasClaimed: async () => false, isTradeRecorded: async () => false,
  };
  const trade = (id, resolution_type) => ({
    onchain_escrow_id: String(id), status: 'RESOLVED', tier: 1, resolution_type, maker_address: ME, taker_address: OTHER,
    timers: { resolved_at: new Date((NOW - 86400) * 1000).toISOString() },
  });

  it('reads history via authenticatedFetch and offers only rewardable resolutions', async () => {
    const authenticatedFetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({ trades: [trade(1, 'MANUAL_RELEASE'), trade(2, 'PARTIAL_SETTLEMENT'), trade(3, 'AUTO_RELEASE'), trade(4, null)] }),
    }));
    render(<RewardsPanel lang="EN" address={ME} rewardsReader={reader} now={NOW} fetchClaimHistory={async () => []} authenticatedFetch={authenticatedFetch} />);
    await screen.findByTestId('record-row-1');
    expect(screen.getByTestId('record-row-2')).toBeTruthy();
    expect(screen.queryByTestId('record-row-3')).toBeNull();
    expect(screen.queryByTestId('record-row-4')).toBeNull();
    expect(String(authenticatedFetch.mock.calls[0][0])).toContain('trades/history');
  });
});
