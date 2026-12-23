import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { buildProfileActions } from '../../frontend/src/app/actions/contractLifecycleActions';
import PaymentProfilePanel from '../../frontend/src/app/contexts/profile/PaymentProfilePanel';
import { ProfileContextPage } from '../../frontend/src/app/contexts/profile/ProfileContextPage';

const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

const setup = (response, overrides = {}) => {
  const deps = {
    lang: 'EN',
    isContractLoading: false,
    requireSignedSessionForActiveWallet: vi.fn(() => true),
    authenticatedFetch: vi.fn().mockResolvedValue(response),
    showToast: vi.fn(),
    setIsContractLoading: vi.fn(),
    setHasPayoutProfile: vi.fn(),
    setPayoutRailDisabled: vi.fn(),
    clearPayoutProfileDraft: vi.fn(),
    ...overrides,
  };
  return { deps, ...buildProfileActions(deps) };
};

const expectUntouched = (deps) => {
  expect(deps.setHasPayoutProfile).not.toHaveBeenCalled();
  expect(deps.setPayoutRailDisabled).not.toHaveBeenCalled();
  expect(deps.clearPayoutProfileDraft).not.toHaveBeenCalled();
};

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('handleDeletePII', () => {
  it('200: sends DELETE, clears saved profile state and reports success', async () => {
    const { deps, handleDeletePII } = setup(reply(200, { success: true }));
    await handleDeletePII();
    expect(deps.authenticatedFetch).toHaveBeenCalledWith(expect.stringContaining('auth/profile'), { method: 'DELETE' });
    expect(deps.setHasPayoutProfile).toHaveBeenCalledWith(false);
    expect(deps.setPayoutRailDisabled).toHaveBeenCalledWith(false);
    expect(deps.clearPayoutProfileDraft).toHaveBeenCalled();
    expect(deps.showToast).toHaveBeenCalledWith('Payout profile deleted.', 'success');
    expect(deps.setIsContractLoading.mock.calls).toEqual([[true], [false]]);
  });

  it.each([
    ['EN', 'Payout profile cannot be deleted while you have open trades or orders. Close your orders and complete your trades first.'],
    ['TR', 'Açık işlem ya da emir varken ödeme profili silinemez. Önce emirlerinizi kapatın ve işlemlerinizi tamamlayın.'],
  ])('409 PROFILE_LOCKED_OPEN_ACTIVITY (%s): explains what to close', async (lang, message) => {
    const { deps, handleDeletePII } = setup(reply(409, { code: 'PROFILE_LOCKED_OPEN_ACTIVITY', error: 'raw' }), { lang });
    await handleDeletePII();
    expect(deps.showToast).toHaveBeenCalledWith(message, 'error');
    expectUntouched(deps);
  });

  it('409 PROFILE_UPDATE_CONFLICT: asks to retry', async () => {
    const { deps, handleDeletePII } = setup(reply(409, { code: 'PROFILE_UPDATE_CONFLICT' }));
    await handleDeletePII();
    expect(deps.showToast).toHaveBeenCalledWith('Your profile was updated elsewhere, please try again.', 'error');
    expectUntouched(deps);
  });

  it('409 SESSION_WALLET_MISMATCH: stays silent', async () => {
    const { deps, handleDeletePII } = setup(reply(409, { code: 'SESSION_WALLET_MISMATCH' }));
    await handleDeletePII();
    expect(deps.showToast).not.toHaveBeenCalled();
    expectUntouched(deps);
    expect(deps.setIsContractLoading).toHaveBeenLastCalledWith(false);
  });

  it('other failures: body.error, else a generic message', async () => {
    const withBody = setup(reply(429, { error: 'Too many requests' }));
    await withBody.handleDeletePII();
    expect(withBody.deps.showToast).toHaveBeenCalledWith('Too many requests', 'error');
    const noBody = setup({ ok: false, status: 500, json: async () => { throw new Error('not json'); } });
    await noBody.handleDeletePII();
    expect(noBody.deps.showToast).toHaveBeenCalledWith('Delete failed.', 'error');
    expectUntouched(noBody.deps);
  });

  it('does nothing while busy or without a signed session', async () => {
    const busy = setup(reply(200, {}), { isContractLoading: true });
    await busy.handleDeletePII();
    const unsigned = setup(reply(200, {}), { requireSignedSessionForActiveWallet: () => false });
    await unsigned.handleDeletePII();
    expect(busy.deps.authenticatedFetch).not.toHaveBeenCalled();
    expect(unsigned.deps.authenticatedFetch).not.toHaveBeenCalled();
  });
});

const panel = (props = {}) => (
  <PaymentProfilePanel lang="EN" payoutProfileDraft={{ rail: 'TR_IBAN', fields: {} }} setPayoutProfileDraft={() => {}}
    handleUpdatePII={() => {}} hasPayoutProfile {...props} />
);
const deleteButton = () => screen.queryByRole('button', { name: 'Delete payout profile' });

describe('PaymentProfilePanel delete confirmation', () => {
  it('first click only opens the confirmation; Yes deletes', () => {
    const handleDeletePII = vi.fn();
    const handleUpdatePII = vi.fn();
    const confirmSpy = vi.spyOn(window, 'confirm');
    render(panel({ handleDeletePII, handleUpdatePII }));
    fireEvent.click(deleteButton());
    expect(handleDeletePII).not.toHaveBeenCalled();
    expect(screen.getByText('Are you sure? This permanently deletes your saved payment details.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete' }));
    expect(handleDeletePII).toHaveBeenCalledTimes(1);
    expect(handleUpdatePII).not.toHaveBeenCalled();
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(screen.queryByTestId('payout-delete-confirm')).not.toBeInTheDocument();
  });

  it('Cancel closes the confirmation without deleting', () => {
    const handleDeletePII = vi.fn();
    render(panel({ handleDeletePII }));
    fireEvent.click(deleteButton());
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(handleDeletePII).not.toHaveBeenCalled();
    expect(screen.queryByTestId('payout-delete-confirm')).not.toBeInTheDocument();
    expect(deleteButton()).toBeInTheDocument();
  });

  it('is hidden without a saved profile, shown when the saved rail is closed, disabled while loading', () => {
    const handleDeletePII = vi.fn();
    const { rerender } = render(panel({ handleDeletePII, hasPayoutProfile: false }));
    expect(deleteButton()).not.toBeInTheDocument();
    rerender(panel({ handleDeletePII, hasPayoutProfile: null }));
    expect(deleteButton()).not.toBeInTheDocument();
    rerender(panel({ handleDeletePII, hasPayoutProfile: false, payoutRailDisabled: true }));
    expect(deleteButton()).toBeInTheDocument();
    rerender(panel({ handleDeletePII, isContractLoading: true }));
    expect(deleteButton()).toBeDisabled();
  });

  it('receives the handler through ProfileContextPage', () => {
    const handleDeletePII = vi.fn();
    render(<ProfileContextPage lang="EN" isConnected isAuthenticated initialActiveTab="payment" hasPayoutProfile
      payoutProfileDraft={{ rail: 'TR_IBAN', fields: {} }} setPayoutProfileDraft={() => {}} handleUpdatePII={() => {}} handleDeletePII={handleDeletePII} />);
    fireEvent.click(deleteButton());
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete' }));
    expect(handleDeletePII).toHaveBeenCalledTimes(1);
  });
});
