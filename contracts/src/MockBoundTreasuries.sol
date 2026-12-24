// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import "./MockFakeTreasury.sol";
import "./MockRevenueProbe.sol";
import "./MockRevenueIntentReverter.sol";

// [TR] Yalnız test: açılış şartı (TreasuryRewardsNotBound) unpause ve açılış sonrası hazine değişikliğinde
// hazinenin rewards() değerinin sıfır olmamasını ister. Bu sarmalayıcılar mevcut test hazinelerine sabit,
// sıfır olmayan bir rewards() ekler; davranışları aksi halde ebeveynle aynıdır.
// [EN] Test only: the launch gate (TreasuryRewardsNotBound) requires the treasury's rewards() to be non-zero on
// unpause and on post-launch treasury changes. These wrappers add a fixed non-zero rewards() to the existing
// test treasuries; otherwise they behave exactly like their parent.
address constant MOCK_BOUND_REWARDS = address(0xBEEF);

contract MockFakeTreasuryBound is MockFakeTreasury {
    constructor(address _escrow) MockFakeTreasury(_escrow) {}

    function rewards() external pure returns (address) {
        return MOCK_BOUND_REWARDS;
    }
}

contract MockRevenueProbeBound is MockRevenueProbe {
    constructor(address _escrow) MockRevenueProbe(_escrow) {}

    function rewards() external pure returns (address) {
        return MOCK_BOUND_REWARDS;
    }
}

contract MockRevenueIntentReverterBound is MockRevenueIntentReverter {
    constructor(address _escrow) MockRevenueIntentReverter(_escrow) {}

    function rewards() external pure returns (address) {
        return MOCK_BOUND_REWARDS;
    }
}
