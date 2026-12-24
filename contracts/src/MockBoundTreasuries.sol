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

// [TR] Yalnız test: rewards() ham 32 baytlık bir kelime döndürür (ABI kuralı dışı değerler dahil: üst 96 bit kirli,
// alt 20 bayt sıfır vb.). Escrow'un rewards() dönüşünü ABI kuralıyla okuduğunu göstermek için kullanılır.
// [EN] Test only: rewards() returns a raw 32-byte word (including non-ABI-conformant values: dirty upper 96 bits,
// zero low 20 bytes, etc.). Used to show the escrow reads the rewards() return under the ABI rule.
contract MockFakeTreasuryRawRewards is MockFakeTreasury {
    bytes32 public rawRewardsWord;

    constructor(address _escrow, bytes32 _word) MockFakeTreasury(_escrow) {
        rawRewardsWord = _word;
    }

    function setRawRewardsWord(bytes32 _word) external {
        rawRewardsWord = _word;
    }

    function rewards() external view returns (address) {
        bytes32 word = rawRewardsWord;
        assembly {
            mstore(0x00, word)
            return(0x00, 0x20)
        }
    }
}
