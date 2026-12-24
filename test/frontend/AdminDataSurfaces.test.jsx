import React from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import AdminChainPanel from '../../frontend/src/app/contexts/admin/AdminChainPanel';
import AdminRevenuePanel from '../../frontend/src/app/contexts/admin/AdminRevenuePanel';
import { readProtocolConfig, REWARDS_ADMIN_ABI } from '../../frontend/src/app/contexts/admin/adminChainConfig';
import { createMockAdminFetch, createMockProtocolConfigReader } from '../ui-lab/mocks/mockAdminFetch';
import { labTokenSymbols } from '../ui-lab/fixtures/adminFixtures';

describe('Admin surfaces for contract + backend data that were not shown before', () => {
  it('On-chain tab shows owner settings read-only and warns about EOA owners', async () => {
    render(<AdminChainPanel lang="EN" readProtocolConfig={createMockProtocolConfigReader({ chainMode: 'eoa' })} />);
    await waitFor(() => expect(screen.getByText('ArafEscrow')).toBeInTheDocument());
    expect(screen.getAllByText('0.10% (10 bps)')).toHaveLength(2);
    expect(screen.getByText(/single-key wallets \(EOA\)/)).toBeInTheDocument();
    expect(screen.getByText('30.00% (3000 bps)')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /pause|set|withdraw/i })).not.toBeInTheDocument();
  });

  // [TR] ArafRewards'ta pause yüzeyi kaldırıldı: rewards için paused okunmaz ve Durum satırı gösterilmez;
  //      escrow/vault paused okumaları sürer.
  // [EN] ArafRewards' pause surface was removed: paused is not read for rewards and no Status row is shown;
  //      escrow/vault paused reads remain.
  it('On-chain tab reads paused for escrow and vault but not for rewards', async () => {
    const escrowAddress = '0x' + 'e'.repeat(40);
    const vaultAddress = '0x' + 'd'.repeat(40);
    const rewardsAddress = '0x' + '8'.repeat(40);
    const calls = [];
    const publicClient = {
      readContract: async ({ address, functionName }) => { calls.push([address, functionName]); return functionName === 'paused' ? true : null; },
      getBytecode: async () => '0x',
    };
    const result = await readProtocolConfig({ publicClient, escrowAddress, vaultAddress, rewardsAddress });
    expect(REWARDS_ADMIN_ABI.some((item) => item.name === 'paused')).toBe(false);
    expect(calls.filter(([a, fn]) => a === rewardsAddress && fn === 'paused')).toHaveLength(0);
    expect(calls.some(([a, fn]) => a === rewardsAddress && fn === 'currentEpoch')).toBe(true);
    expect(calls.filter(([, fn]) => fn === 'paused').map(([a]) => a).sort()).toEqual([vaultAddress, escrowAddress].sort());
    expect(result.escrow.paused).toBe(true);
    expect(result.vault.paused).toBe(true);
    expect('paused' in result.rewards).toBe(false);
  });

  it('On-chain tab shows a Status row for escrow and vault only, not for rewards', async () => {
    const { container } = render(<AdminChainPanel lang="EN" readProtocolConfig={createMockProtocolConfigReader({ chainMode: 'eoa' })} />);
    const view = within(container);
    await waitFor(() => expect(view.getByText('ArafRewards')).toBeInTheDocument());
    const card = (title) => view.getByRole('heading', { name: title }).closest('section');
    expect(within(card('ArafEscrow')).getByText('Status')).toBeInTheDocument();
    expect(within(card('ArafRevenueVault')).getByText('Status')).toBeInTheDocument();
    expect(within(card('ArafRewards')).queryByText('Status')).not.toBeInTheDocument();
    expect(within(card('ArafRewards')).getByText('Current epoch')).toBeInTheDocument();
  });

  it('On-chain tab reports an unreachable RPC instead of blank data', async () => {
    render(<AdminChainPanel lang="EN" readProtocolConfig={createMockProtocolConfigReader({ chainMode: 'error' })} />);
    await waitFor(() => expect(screen.getByText(/Could not read contracts/)).toBeInTheDocument());
  });

  it('Revenue tab renders /admin/revenue rows with contract RevenueKind labels and reward counts', async () => {
    render(<AdminRevenuePanel lang="EN" authenticatedFetch={createMockAdminFetch({ responseMode: 'healthy' })} tokenSymbols={labTokenSymbols} />);
    await waitFor(() => expect(screen.getByText('Manual release fee')).toBeInTheDocument());
    expect(screen.getByText('Expired trade residual')).toBeInTheDocument();
    expect(screen.getByText('31')).toBeInTheDocument();
  });

  it('Revenue tab respects 403', async () => {
    render(<AdminRevenuePanel lang="EN" authenticatedFetch={createMockAdminFetch({ responseMode: 'forbidden' })} />);
    await waitFor(() => expect(screen.getByText('Unauthorized Access')).toBeInTheDocument());
  });
});
