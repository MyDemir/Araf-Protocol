// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

interface IFakeTreasuryERC20 {
    function balanceOf(address) external view returns (uint256);
    function transfer(address, uint256) external returns (bool);
}

/**
 * @notice TEST ONLY. BLG-FL-0001 saldırı repro'su: owner'ın setTreasury ile bağladığı sahte hazine.
 *         escrow() doğru adresi döndürür (K1-02 kontrolünü geçer); seçilen tradeId için onArafRevenue revert eder
 *         (o işlemin ücretli çıkışlarını kilitler); aldığı token'ları sahibine çekebilir.
 * @notice TEST ONLY. BLG-FL-0001 attack repro: fake treasury wired by the owner via setTreasury.
 *         escrow() returns the right address (passes K1-02); onArafRevenue reverts for the chosen tradeId
 *         (locking that trade's fee-bearing exits); collected tokens can be swept to its owner.
 */
contract MockFakeTreasury {
    address public immutable escrow;
    address public immutable owner;
    uint256 public blockedTradeId;
    uint256 public hookCount;

    constructor(address _escrow) {
        escrow = _escrow;
        owner = msg.sender;
    }

    function setBlockedTradeId(uint256 _tradeId) external {
        blockedTradeId = _tradeId;
    }

    function noteEscrowRevenueIntent(address, uint256, uint8, uint256) external {}

    function onArafRevenue(address, uint256, uint8, uint256 _tradeId) external {
        if (_tradeId == blockedTradeId) revert("FAKE_TREASURY_BLOCK");
        hookCount++;
    }

    function sweep(address _token) external {
        IFakeTreasuryERC20(_token).transfer(owner, IFakeTreasuryERC20(_token).balanceOf(address(this)));
    }
}
