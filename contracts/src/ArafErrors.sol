// SPDX-License-Identifier: Apache-2.0
/*
 * Copyright 2026 Araf Protocol
 *
 * Licensed under the Apache License, Version 2.0
 * http://www.apache.org/licenses/LICENSE-2.0
 */

pragma solidity ^0.8.24;

// ═══════════════════════════════════════════════════
//  ÖZEL HATALAR — require() string'lerine göre daha az gaz harcar
//  CUSTOM ERRORS — cheaper gas than require() strings
//  [TR] ArafEscrow, ArafReputationLib ve ArafSettlementLib ortak kullanır; ABI'de hepsi ArafEscrow'da da görünür
//       (IArafEscrowErrors kalıtımı; library'ler IArafEscrowErrors.X ile revert eder). [EN] Shared by ArafEscrow, ArafReputationLib and ArafSettlementLib; all of them stay in
//       the ArafEscrow ABI via the IArafEscrowErrors base.
// ═══════════════════════════════════════════════════
interface IArafEscrowErrors {
    error NotTradeParty();
    error InvalidState();
    error TakerBanActive();
    error MakerBanActive();
    error PaymentWindowActive(uint256 expiresAt);
    error OnlyMaker();
    error OnlyTaker();
    error AlreadyRegistered();
    error ZeroAmount();
    error InvalidTier();
    error InvalidListingRef();
    error TierNotAllowed();
    error AmountExceedsTierLimit();
    error SelfTradeForbidden();
    error WalletTooYoung();
    error InsufficientNativeBalance();
    error TierCooldownActive();
    error EmptyIpfsHash();
    error CannotReleaseInState();
    error PingCooldownNotElapsed(uint256 requiredTime);
    error AlreadyPinged();
    error MustPingFirst();
    error ResponseWindowActive();
    error BurnPeriodNotReached();
    error NoPriorBanHistory();
    error CleanPeriodNotElapsed();
    error NoBansToReset();
    error ConflictingPingPath();
    error InvalidSettlementSplit();
    error SettlementNotAllowedInState();
    error ActiveSettlementProposalExists();
    error NoActiveSettlementProposal();
    error OnlySettlementProposer();
    error OnlySettlementCounterparty();
    error SettlementProposalExpired();
    error SettlementProposalNotExpired();
    error InvalidSettlementDeadline();
    error RevenueHookFailed();

    // [TR] V3 Order katmanı için yeni özel hatalar
    // [EN] New custom errors for the V3 Order layer
    error InvalidOrderRef();
    error InvalidOrderState();
    error OnlyOrderOwner();
    error FillAmountExceedsRemaining();
    error FillAmountBelowMinimum();
    error InvalidMinFill();
    error OrderSideMismatch();
    error TokenDirectionNotAllowed();
    error FeeBpsExceedsUint16(uint256 value);
    error FeeBpsExceedsEconomicLimit(uint256 value);
    // [TR] Güncel taker/maker ücreti kullanıcının create'te verdiği _maxFeeBps'i aşıyor.
    // [EN] Current taker/maker fee exceeds the user-supplied _maxFeeBps at create.
    error FeeAboveMax();
    error InvalidTransferAmount();
    error InvalidDecimals();
    error CooldownTooHigh();
    error DecayTooHigh();
    error BanTooHigh();

    // [TR] Güvenlik düzeltmeleriyle eklenen hatalar. [EN] Errors added by the security fixes.
    // K5: acceptSettlement beklenen teklif kimliği canlı teklifle uyuşmuyor / expected proposal id mismatch.
    error SettlementProposalMismatch(uint256 expectedProposalId, uint256 liveProposalId);
    // K10: LOCKED trade'de ödeme penceresi kapandı / payment window already closed.
    error PaymentWindowClosed(uint256 expiredAt);
    // K11: geri çekilecek iptal onayı yok / no cancel consent to revoke.
    error NoCancelConsent();
    // K2(B): maker challenge penceresini kaçırdı, ping düştü / maker missed the challenge window, the ping lapsed.
    error ChallengeWindowExpired();
    // [TR] K1-02: setTreasury yalnız bu escrow'a bağlı vault'u kabul eder (vault.escrow() == address(this)).
    // [EN] K1-02: setTreasury only accepts a vault wired to this escrow (vault.escrow() == address(this)).
    error TreasuryEscrowMismatch(address treasury);
    // [TR] Açılış şartı: hazine vault'unun rewards()'ı bağlı değil (çağrı başarısız, kısa dönüş ya da address(0)).
    //      unpause ve açılış sonrası hazine değişikliği bunu ister; gelir bağsız vault'a akmaz.
    // [EN] Launch gate: the treasury vault's rewards() is not bound (call failed, short return or address(0)).
    //      Required by unpause and post-launch treasury changes; revenue never flows into an unbound vault.
    error TreasuryRewardsNotBound(address treasury);
    // [TR] Hazine zaman kilidi: bekleyen hazine önerisi yok. [EN] Treasury timelock: no pending treasury proposal.
    error NoPendingTreasury();
    // [TR] Hazine zaman kilidi: bekleme süresi dolmadı (eta). [EN] Treasury timelock: delay not elapsed yet (eta).
    error TreasuryChangeNotReady(uint256 eta);
    // [TR] K2-07: sıfır treasury/token adresi (eskiden yanıltıcı OwnableInvalidOwner). [EN] K2-07: zero treasury/token address.
    error ZeroAddress();
    // [TR] K3-09: treasury intent çağrısı nedenli revert etti ve hook da başarısız oldu; kök neden intent revert verisidir.
    // [EN] K3-09: the treasury intent call reverted with data and the hook failed too; the root cause is that data.
    error RevenueIntentFailed(bytes reason);
}
