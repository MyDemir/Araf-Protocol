// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

/**
 * @notice TEST ONLY. ArafRevenueVault.setRewards bağ kontrolünü (K3-04) geçen en küçük Rewards yüzeyi:
 *         revenueVault() getter'ı, ayarlanabilir epochDuration() ve vault'un StaleTargetEpoch kontrolü için
 *         ayarlanabilir currentEpoch().
 *         Vault testleri bu adresi impersonate ederek transferEpochAllocation çağırır.
 * @notice TEST ONLY. Smallest Rewards surface that passes the setRewards binding check (K3-04).
 */
contract MockRewardsBinding {
    address public immutable revenueVault;
    uint256 public currentEpoch;
    // [TR] Vault.setRewards dönem saati eşleşmesini ister (EPOCH_DURATION); testler farklı değeri deneyebilir.
    // [EN] Vault.setRewards requires epoch clock parity (EPOCH_DURATION); tests may set a different value.
    uint256 public epochDuration = 30 days;

    constructor(address _revenueVault) {
        revenueVault = _revenueVault;
    }

    function setCurrentEpoch(uint256 _epoch) external {
        currentEpoch = _epoch;
    }

    function setEpochDuration(uint256 _epochDuration) external {
        epochDuration = _epochDuration;
    }
}
