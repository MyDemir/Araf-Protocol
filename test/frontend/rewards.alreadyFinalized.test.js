// BLG-IA-0003: finalize yarışında kontratın EpochTokenAlreadyFinalized revert'i çözülüp TR/EN mesaja dönmeli.
import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContractFunctionExecutionError, ContractFunctionRevertedError, toFunctionSelector } from 'viem';
import { describeContractErrorName } from '../../frontend/src/app/contractErrors';
import { APP_LANG_STORAGE_KEY } from '../../frontend/src/app/bootstrapState';

const writeContract = vi.fn();

vi.mock('wagmi', () => ({
  usePublicClient: () => ({ waitForTransactionReceipt: vi.fn() }),
  useWalletClient: () => ({ data: { writeContract } }),
  useAccount: () => ({ chainId: 8453 }),
}));

vi.mock('../../frontend/src/app/chainPolicy', async (importOriginal) => ({
  ...(await importOriginal()),
  getSupportedChainsMap: () => ({ 8453: { name: 'Base' } }),
}));

describe('EpochTokenAlreadyFinalized', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    window.localStorage.clear();
  });

  it.each(['TR', 'EN'])('finalize race revert is decoded by the hook ABI and translated (%s)', async (lang) => {
    vi.stubEnv('VITE_REWARDS_ADDRESS', '0x1111111111111111111111111111111111111111');
    vi.resetModules();
    window.localStorage.setItem(APP_LANG_STORAGE_KEY, lang);
    // Yalnız selector gönderilir: hata adı ancak hook'un verdiği ABI'da tanımlıysa çözülür.
    writeContract.mockImplementation(async ({ abi, functionName, args }) => {
      const cause = new ContractFunctionRevertedError({ abi, functionName, data: toFunctionSelector('EpochTokenAlreadyFinalized()') });
      throw new ContractFunctionExecutionError(cause, { abi, functionName, args });
    });
    const { useRewardsContract } = await import('../../frontend/src/hooks/useRewardsContract');
    const { result } = renderHook(() => useRewardsContract());
    const err = await result.current.finalizeEpochToken(1, '0x2222222222222222222222222222222222222222').catch((e) => e);
    expect(err.arafErrorName).toBe('EpochTokenAlreadyFinalized');
    expect(err.shortMessage).toBe(describeContractErrorName('EpochTokenAlreadyFinalized', lang));
    expect(err.shortMessage).toBeTruthy();
  });
});
