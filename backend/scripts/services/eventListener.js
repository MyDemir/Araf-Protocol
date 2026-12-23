"use strict";
/*
 * eventListener.js — V3 Native Event Worker
 *
 * Tasarım hedefi:
 *   - ArafEscrow.sol authoritative kaynaktır.
 *   - Backend order/trade state üretmez; yalnız mirror eder.
 *   - Parent order ve child trade explicit bağlarla tutulur.
 *   - V3 order fill path'inde child trade authority, OrderFilled + getTrade() ile mirror edilir.
 *
 * V3 ilkeleri:
 *   - Parent order canonical katmandır.
 *   - Child trade gerçek escrow lifecycle'ıdır.
 *   - remainingAmount, reserve ve fee snapshot kontrattan gelir.
 *   - Heuristik linkage YOK; explicit orderId / tradeId / orderRef kullanılır.
 *
 * Bu sürüm, güncel V3 yüzeye göre hizalanmıştır:
 *   - OrderCreated / OrderFilled / OrderCanceled event'leri
 *   - FeeConfigUpdated / CooldownConfigUpdated / TokenConfigUpdated event'leri
 *   - getTrade(), getOrder(), getReputation() getter'ları
 *   - Trade.parentOrderId alanı
 *   - User.js ve Trade.js içindeki banka profil riski snapshot alanları
 */
const { ethers } = require("ethers");
const { isConfiguredAddress: _isConfiguredAddress } = require("../utils/onchain");
const mongoose = require("mongoose");
const { getRedisClient } = require("../config/redis");
const Trade = require("../models/Trade");
const Order = require("../models/Order");
const User = require("../models/User");
const RevenueEvent = require("../models/RevenueEvent");
const ProtocolEvent = require("../models/ProtocolEvent");
const { recordTerminalTradeStat } = require("./terminalStats");
const { escrowScopeFilter, escrowScopeFields } = require("./escrowScope");
const RewardFunding = require("../models/RewardFunding");
const RewardEpoch = require("../models/RewardEpoch");
const RewardClaim = require("../models/RewardClaim");
const RewardEpochAllocationEvent = require("../models/RewardEpochAllocationEvent");
const logger = require("../utils/logger");
const {
  updateCachedFeeConfig,
  updateCachedCooldownConfig,
  updateCachedReputationPolicy,
  updateCachedTokenConfig,
  refreshProtocolConfig,
  getConfig: getProtocolConfig,
} = require("./protocolConfig");
const { assertProviderExpectedChainOrThrow } = require("./expectedChain");
const { getSharedProvider, classifyRpcError } = require("./rpcProvider");
const { redactRpcSecrets } = require("../utils/logRedaction");

// [TR] B1-08: DLQ girdisine yazılan hata metni Redis'e ve dlqProcessor üzerinden geri taşınır; ethers hata
//      mesajları RPC URL'si (anahtar dahil) içerebilir. URL'ler maskelenir, uzunluk sınırlanır.
// [EN] B1-08: the error text stored in a DLQ entry is persisted to Redis and carried back by dlqProcessor;
//      ethers error messages can embed the RPC URL (key included). URLs are masked and length is capped.
const DLQ_ERROR_MAX_LENGTH = 500;
function _safeDlqError(message) {
  return redactRpcSecrets(message).slice(0, DLQ_ERROR_MAX_LENGTH);
}
const { inferCryptoAssetFromTokenAddress } = require("./tokenEnv");
const { readPendingMarketMeta } = require("./orderMarketMeta");

const CHECKPOINT_KEY = "worker:last_block";
const LAST_SAFE_BLOCK_KEY = "worker:last_safe_block";
// [TR] KEYS[1]=last_safe, KEYS[2]=last_block; ARGV[1]=yeni blok. Mevcut = last_safe, yoksa last_block, yoksa 0.
const CHECKPOINT_ADVANCE_LUA = `
local cur = tonumber(redis.call('get', KEYS[1]))
if cur == nil then cur = tonumber(redis.call('get', KEYS[2])) end
if cur == nil then cur = 0 end
local nxt = tonumber(ARGV[1])
if nxt > cur then
  redis.call('set', KEYS[1], ARGV[1])
  redis.call('set', KEYS[2], ARGV[1])
  return 1
end
return 0
`;
const DLQ_KEY = "worker:dlq";
const APPLIED_ORDER_KEY_PREFIX = "worker:applied_order:";
// [TR] DLQ idempotencyKey indeksleri (Redis SET): canlı DLQ, arşiv (7 gün TTL) ve kalıcı karantina.
//      Dedupe liste taraması yerine bu setlere bakar; dlqProcessor aynı anahtarları kullanır.
// [EN] DLQ idempotencyKey indexes (Redis SETs): live DLQ, archive (7-day TTL) and permanent quarantine.
//      Dedupe checks these sets instead of scanning the list; dlqProcessor uses the same keys.
const DLQ_LIVE_KEYS_SET = "worker:dlq:keys";
const DLQ_ARCHIVE_KEYS_SET = "worker:dlq:archive:keys";
const DLQ_QUARANTINE_KEYS_SET = "worker:dlq:quarantine:keys";
const RETRY_DELAY_MS = 2_000;
const MAX_RETRIES = 5;
/**
 * [TR] Worker env integer parser:
 *      - yalnız pozitif tamsayı kabul eder
 *      - invalid değerlerde sessiz/fail-safe fallback döner
 * [EN] Strict positive-integer env parser with silent fail-safe fallback.
 */
function _getPositiveIntEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || raw === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  if (!Number.isInteger(parsed)) return fallback;
  if (parsed <= 0) return fallback;
  return parsed;
}

function _sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// [TR] Lazy: ayar servisi Mongoose modellerine bağlıdır; yüklenemezse (ör. mock'lu ortam) env/varsayılan kullanılır.
let _runtimeSettingsSvc;
function _rtSvc() {
  if (_runtimeSettingsSvc === undefined) {
    try { _runtimeSettingsSvc = require("./runtimeSettings"); } catch { _runtimeSettingsSvc = null; }
  }
  return _runtimeSettingsSvc;
}

const _runtimeDefs = require("../config/runtimeSettingDefs");
const BLOCK_BATCH_SIZE = _getPositiveIntEnv("WORKER_BLOCK_BATCH_SIZE", 1_000);
// [TR] Canlı izleme "block" olayına değil zamanlayıcıya bağlıdır (Base ~2 sn'de bir blok = çok fazla eth_getLogs).
//      Alt sınır 2 sn. Her turda 1x eth_blockNumber + 1x eth_getLogs (~85 CU).
// [EN] Live polling is timer-driven, not per-block. Floor 2s. Each tick: 1x eth_blockNumber + 1x eth_getLogs.
const LIVE_POLL_INTERVAL_MS = Math.max(2_000, _getPositiveIntEnv("LIVE_POLL_INTERVAL_MS", 15_000));
// [TR] Replay/canlı batch'leri arası bekleme (saniyelik CU sınırı): 10 blokluk batch ile ~4 getLogs/sn.
const REPLAY_BATCH_DELAY_MS = (() => {
  const raw = process.env.WORKER_REPLAY_BATCH_DELAY_MS;
  if (raw === undefined || raw === "") return 250;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : 250;
})();
const RPC_BACKOFF_MAX_MS = 5 * 60 * 1000;
const RPC_MONTHLY_WAIT_MS = 30 * 60 * 1000;
const CHECKPOINT_INTERVAL_BLOCKS = _getPositiveIntEnv("WORKER_CHECKPOINT_INTERVAL_BLOCKS", 50);
const DEFAULT_WORKER_FINALITY_DEPTH = process.env.NODE_ENV === "production" ? 6 : 1;
const WORKER_FINALITY_DEPTH = _getPositiveIntEnv("WORKER_FINALITY_DEPTH", DEFAULT_WORKER_FINALITY_DEPTH);
const BLOCK_TIMESTAMP_CACHE_LIMIT = 2_048;
// [TR] B6: bu süre boyunca yeni blok görülmezse watchdog reconnect dener; reconnect sonrası da blok yoksa çıkar.
// [EN] B6: when no new block is seen for this long the watchdog reconnects; still nothing afterwards -> exit.
// [TR] /health liveness eşiği: watchdog'un iki penceresini kapsar (arka plan güvence).
// [EN] /health liveness threshold: covers two watchdog windows (backstop).
// (Eşikler artık runtime ayarlarıdır: _cfg("WORKER_BLOCK_STALE_MS" | "WORKER_WATCHDOG_INTERVAL_MS" | "WORKER_LIVENESS_STALE_MS").)

const ESCROW_EVENT_NAMES = [
  "WalletRegistered",
  "PaymentReported",
  "EscrowReleased", "DisputeOpened",
  "CancelProposed", "CancelRevoked", "EscrowCanceled", "PaymentWindowExpired",
  "MakerPinged", "ReputationUpdated",
  "BleedingDecayed", "EscrowBurned",
  "SettlementProposed", "SettlementRejected", "SettlementWithdrawn", "SettlementExpired", "SettlementFinalized",
  "OrderCreated", "OrderFilled", "OrderCanceled",
  "FeeConfigUpdated", "CooldownConfigUpdated", "TokenConfigUpdated", "TokenLimitsUpdated",
  "ReputationPolicyUpdated", "ReputationTierThresholdsUpdated",
  "ProtocolRevenueSent",
  "TreasuryUpdated",
];
// [TR] Bu event'ler escrow değil ArafRevenueVault / ArafRewards adresinden yayınlanır.
//      Escrow kontratı üzerinden sorgulanırsa hiçbir zaman bulunamazlar.
// [EN] These events are emitted by ArafRevenueVault / ArafRewards, not by the escrow.
//      Querying them on the escrow address would never return anything.
const VAULT_EVENT_NAMES = ["EscrowRevenueReceived", "ExternalRewardFunded", "ProductRewardFunded"];
// [TR] Profil damgaları sunucu saatiyle, lockedAt zincir saatiyle yazılır; saat sapmasına karşı kanıt için
//      damga lockedAt'ten EN AZ bu kadar önce olmalıdır.
// [EN] Profile stamps use server time, lockedAt uses chain time; to absorb clock skew a stamp must predate
//      lockedAt by at least this margin to count as proof.
const PROFILE_PROOF_SAFETY_MARGIN_MS = 60 * 1000;
// [TR] Mirror, zincirdeki kilit anından bu süreden sonra oluşturuluyorsa (geç/backfill) kanıt şartı devreye girer.
// [EN] If the mirror is created later than this after the on-chain lock (late/backfill), the proof requirement applies.
const LATE_MIRROR_THRESHOLD_MS = 60 * 1000;
const REPLAY_STALL_ALARM_THRESHOLD = 5;
const REWARDS_EVENT_NAMES = ["EpochRewardAllocated", "TradeOutcomeRecorded", "RewardClaimed", "EpochTokenFinalizedEvent", "EpochDustRolledOver"];
const EVENT_NAMES = [...ESCROW_EVENT_NAMES, ...VAULT_EVENT_NAMES, ...REWARDS_EVENT_NAMES];
const EVENT_NAME_SET = new Set(EVENT_NAMES);

// [TR] ethers v6 Log/EventLog nesnelerinde log sırası `index` alanındadır; `logIndex` yoktur. Eskiden
//      `event.logIndex` her zaman undefined olduğu için aynı tx'teki event'lerin idempotency anahtarları
//      çakışıyordu. DLQ kayıtları ve testler `logIndex` taşıyabildiği için ikisi de desteklenir.
// [EN] ethers v6 logs carry their position in `index`, not `logIndex`. `event.logIndex` used to be undefined,
//      so events in the same tx collided on their idempotency keys. Both spellings are accepted.
function _logIndexOf(event) {
  if (Number.isInteger(event?.logIndex)) return event.logIndex;
  if (Number.isInteger(event?.index)) return event.index;
  return undefined;
}

const ARAF_ABI = [
  "event WalletRegistered(address indexed wallet, uint256 timestamp)",
  // [TR] Kanonik V3 child trade'ler OrderFilled + getTrade() ile aynalanır. Kontrat EscrowCreated /
  //      EscrowLocked event'lerini yayınlamaz (B36: ölü handler'lar kaldırıldı).
  // [EN] Canonical V3 child trades are mirrored from OrderFilled + getTrade(). The contract never emits
  //      EscrowCreated / EscrowLocked (B36: dead handlers removed).
  "event PaymentReported(uint256 indexed tradeId, string ipfsHash, uint256 timestamp)",
  "event EscrowReleased(uint256 indexed tradeId, address indexed maker, address indexed taker, uint256 takerFee, uint256 makerFee)",
  "event DisputeOpened(uint256 indexed tradeId, address indexed challenger, uint256 timestamp)",
  "event CancelProposed(uint256 indexed tradeId, address indexed proposer)",
  "event CancelRevoked(uint256 indexed tradeId, address indexed revoker)",
  "event EscrowCanceled(uint256 indexed tradeId, uint256 makerRefund, uint256 takerRefund)",
  "event PaymentWindowExpired(uint256 indexed tradeId, uint256 makerRefund, uint256 takerRefund, uint256 takerPenalty)",
  "event MakerPinged(uint256 indexed tradeId, address indexed pinger, uint256 timestamp)",
  // [TR] ReputationUpdated arg sırası kontrat event imzasıyla birebir eşleşmelidir (index kayması mirror bozar).
  // [EN] ReputationUpdated arg order must exactly match contract event signature (index drift breaks mirroring).
  "event ReputationUpdated(address indexed wallet, uint256 successful, uint256 failed, uint256 bannedUntil, uint8 effectiveTier, uint256 manualReleaseCount, uint256 autoReleaseCount, uint256 mutualCancelCount, uint256 disputedResolvedCount, uint256 burnCount, uint256 disputeWinCount, uint256 disputeLossCount, uint256 partialSettlementCount, uint256 riskPoints, uint256 lastPositiveEventAt, uint256 lastNegativeEventAt)",
  "event BleedingDecayed(uint256 indexed tradeId, uint256 decayedAmount, uint256 timestamp)",
  "event EscrowBurned(uint256 indexed tradeId, uint256 burnedAmount)",
  "event SettlementProposed(uint256 indexed tradeId, uint256 indexed proposalId, address indexed proposer, uint16 makerShareBps, uint16 takerShareBps, uint256 expiresAt)",
  "event SettlementRejected(uint256 indexed tradeId, uint256 indexed proposalId, address indexed rejecter)",
  "event SettlementWithdrawn(uint256 indexed tradeId, uint256 indexed proposalId, address indexed proposer)",
  "event SettlementExpired(uint256 indexed tradeId, uint256 indexed proposalId)",
  "event SettlementFinalized(uint256 indexed tradeId, uint256 indexed proposalId, uint256 makerPayout, uint256 takerPayout, uint256 takerFee, uint256 makerFee)",
  "event OrderCreated(uint256 indexed orderId, address indexed owner, uint8 side, address token, uint256 totalAmount, uint256 minFillAmount, uint8 tier, uint8 paymentRiskLevel, bytes32 orderRef)",
  "event OrderFilled(uint256 indexed orderId, uint256 indexed tradeId, address indexed filler, uint256 fillAmount, uint256 remainingAmount, uint8 paymentRiskLevelSnapshot, bytes32 childListingRef)",
  "event OrderCanceled(uint256 indexed orderId, uint8 side, uint256 remainingAmount, uint256 makerBondRefund, uint256 takerBondRefund)",
  "event FeeConfigUpdated(uint256 takerFeeBps, uint256 makerFeeBps)",
  "event CooldownConfigUpdated(uint256 tier0TradeCooldown, uint256 tier1TradeCooldown)",
  "event TokenConfigUpdated(address indexed token, bool supported, bool allowSellOrders, bool allowBuyOrders)",
  // [TR] K2-08: setTokenConfig'in decimals + tier limitleri ayrı event'te (TokenConfigUpdated imzası değişmedi).
  // [EN] K2-08: decimals + tier limits of setTokenConfig in a separate event (TokenConfigUpdated is unchanged).
  "event TokenLimitsUpdated(address indexed token, uint8 decimals, uint256[4] tierMaxAmountsBaseUnit)",
  "event ReputationPolicyUpdated(uint256 cleanPeriod, uint256 manualReleaseRewardPts, uint256 autoReleasePenaltyPts, uint256 disputeWinRewardPts, uint256 disputeLossPenaltyPts, uint256 burnPenaltyPts, uint256 mutualCancelPenaltyPts, uint256 baseBanDuration, uint256 banRiskPointsThreshold)",
  "event ReputationTierThresholdsUpdated(uint32[5] minSuccessfulTrades, uint32[5] maxRiskPoints)",
  "event TreasuryUpdated(address indexed newTreasury)",
  "event ProtocolRevenueSent(address indexed token, uint256 amount, uint8 indexed kind, uint256 indexed tradeId, address treasury)",
  "event EscrowRevenueReceived(address indexed token, uint256 amount, uint256 rewardShare, uint256 treasuryShare, uint8 kind, uint256 tradeId)",
  "event ExternalRewardFunded(address indexed funder, address indexed token, uint256 amount, uint256 indexed targetEpoch, bytes32 fundingRef)",
  "event ProductRewardFunded(address indexed funder, bytes32 indexed productId, address indexed token, uint256 amount, uint256 targetEpoch, bytes32 fundingRef)",
  "event EpochRewardAllocated(uint256 indexed epoch, address indexed token, uint256 amount)",
  "event TradeOutcomeRecorded(uint256 indexed tradeId, uint256 indexed epoch, address indexed maker, address taker, uint256 makerWeight, uint256 takerWeight, uint8 outcome)",
  "event RewardClaimed(uint256 indexed epoch, address indexed user, address indexed token, uint256 amount, uint256 userWeight, uint256 totalWeight)",
  "event EpochTokenFinalizedEvent(uint256 indexed epoch, address indexed token)",
  "event EpochDustRolledOver(uint256 indexed epoch, address indexed token, uint256 indexed targetEpoch, uint256 amount)",
  "function MAKER_CHALLENGE_WINDOW() view returns (uint256)",
  "function getTrade(uint256 _tradeId) view returns ((uint64 id,uint64 parentOrderId,address maker,address taker,address tokenAddress,uint256 cryptoAmount,uint256 makerBond,uint256 takerBond,uint16 takerFeeBpsSnapshot,uint16 makerFeeBpsSnapshot,uint8 tier,uint8 paymentRiskLevelSnapshot,uint8 state,uint64 lockedAt,uint64 paidAt,uint64 challengedAt,bool cancelProposedByMaker,bool cancelProposedByTaker,uint64 pingedAt,bool pingedByTaker,uint64 challengePingedAt,bool challengePingedByMaker))",
  "function getOrder(uint256 _orderId) view returns ((uint64 id,address owner,uint8 side,address tokenAddress,uint256 totalAmount,uint256 remainingAmount,uint256 minFillAmount,uint256 remainingMakerBondReserve,uint256 remainingTakerBondReserve,uint16 takerFeeBpsSnapshot,uint16 makerFeeBpsSnapshot,uint8 tier,uint8 paymentRiskLevel,uint8 state,bytes32 orderRef))",
  // [TR] getReputation getter tuple sırası frontend + contract ile lock-step kalmalıdır.
  // [EN] Keep getReputation tuple order in lock-step with frontend + contract.
  "function getReputation(address _wallet) view returns (uint256 successful,uint256 failed,uint256 bannedUntil,uint256 consecutiveBans,uint8 effectiveTier,uint256 manualReleaseCount,uint256 autoReleaseCount,uint256 mutualCancelCount,uint256 disputedResolvedCount,uint256 burnCount,uint256 disputeWinCount,uint256 disputeLossCount,uint256 partialSettlementCount,uint256 riskPoints,uint256 lastPositiveEventAt,uint256 lastNegativeEventAt)",
  "function getRewardableTrade(uint256 _tradeId) view returns ((uint256 tradeId,uint256 parentOrderId,address maker,address taker,address token,uint256 stableNotional,uint256 takerFeePaid,uint256 makerFeePaid,uint8 tier,uint8 outcome,uint256 lockedAt,uint256 paidAt,uint256 terminalAt,bool hadChallenge,bool isOrderChild))",
];

// [TR] Kontratın TerminalOutcome enum'u → read-model resolution_type eşlemesi.
// [EN] Contract TerminalOutcome enum → read-model resolution_type mapping.
const TERMINAL_OUTCOME_TO_RESOLUTION = {
  1: "MANUAL_RELEASE",
  2: "AUTO_RELEASE",
  3: "MUTUAL_CANCEL",
  4: "PARTIAL_SETTLEMENT",
  5: "DISPUTED_RESOLUTION",
  6: "BURNED",
  7: "PAYMENT_WINDOW_EXPIRED",
};

// [TR] reportPayment / challengeTrade sonrası kontrattaki iptal onayı bayraklarının mirror karşılığı.
// [EN] Mirror equivalent of the contract clearing cancel-consent flags on reportPayment / challengeTrade.
const CLEARED_CANCEL_PROPOSAL = Object.freeze({
  "cancel_proposal.proposed_by": null,
  "cancel_proposal.proposed_at": null,
  "cancel_proposal.approved_by": null,
  "cancel_proposal.maker_signed": false,
  "cancel_proposal.taker_signed": false,
});


const EVENT_ARG_KEYS = {
  WalletRegistered: ["wallet", "timestamp"],
  PaymentReported: ["tradeId", "ipfsHash", "timestamp"],
  // [TR] EscrowReleased payload sırası kontrat ABI ile birebir eşleşmelidir:
  //      4. argüman takerFee/takerPenalty, 5. argüman makerFee/makerPenalty.
  // [EN] EscrowReleased payload order must stay ABI-aligned:
  //      4th arg is takerFee/takerPenalty, 5th arg is makerFee/makerPenalty.
  EscrowReleased: ["tradeId", "maker", "taker", "takerFee", "makerFee"],
  DisputeOpened: ["tradeId", "challenger", "timestamp"],
  CancelProposed: ["tradeId", "proposer"],
  CancelRevoked: ["tradeId", "revoker"],
  EscrowCanceled: ["tradeId", "makerRefund", "takerRefund"],
  PaymentWindowExpired: ["tradeId", "makerRefund", "takerRefund", "takerPenalty"],
  MakerPinged: ["tradeId", "pinger", "timestamp"],
  ReputationUpdated: [
    "wallet",
    "successful",
    "failed",
    "bannedUntil",
    "effectiveTier",
    "manualReleaseCount",
    "autoReleaseCount",
    "mutualCancelCount",
    "disputedResolvedCount",
    "burnCount",
    "disputeWinCount",
    "disputeLossCount",
    "partialSettlementCount",
    "riskPoints",
    "lastPositiveEventAt",
    "lastNegativeEventAt",
  ],
  BleedingDecayed: ["tradeId", "decayedAmount", "timestamp"],
  EscrowBurned: ["tradeId", "burnedAmount"],
  SettlementProposed: ["tradeId", "proposalId", "proposer", "makerShareBps", "takerShareBps", "expiresAt"],
  SettlementRejected: ["tradeId", "proposalId", "rejecter"],
  SettlementWithdrawn: ["tradeId", "proposalId", "proposer"],
  SettlementExpired: ["tradeId", "proposalId"],
  SettlementFinalized: ["tradeId", "proposalId", "makerPayout", "takerPayout", "takerFee", "makerFee"],
  OrderCreated: ["orderId", "owner", "side", "token", "totalAmount", "minFillAmount", "tier", "paymentRiskLevel", "orderRef"],
  OrderFilled: ["orderId", "tradeId", "filler", "fillAmount", "remainingAmount", "paymentRiskLevelSnapshot", "childListingRef"],
  OrderCanceled: ["orderId", "side", "remainingAmount", "makerBondRefund", "takerBondRefund"],
  FeeConfigUpdated: ["takerFeeBps", "makerFeeBps"],
  CooldownConfigUpdated: ["tier0TradeCooldown", "tier1TradeCooldown"],
  TokenConfigUpdated: ["token", "supported", "allowSellOrders", "allowBuyOrders"],
  TokenLimitsUpdated: ["token", "decimals", "tierMaxAmountsBaseUnit"],
  ReputationPolicyUpdated: ["cleanPeriod", "manualReleaseRewardPts", "autoReleasePenaltyPts", "disputeWinRewardPts", "disputeLossPenaltyPts", "burnPenaltyPts", "mutualCancelPenaltyPts", "baseBanDuration", "banRiskPointsThreshold"],
  ReputationTierThresholdsUpdated: ["minSuccessfulTrades", "maxRiskPoints"],
  ProtocolRevenueSent: ["token", "amount", "kind", "tradeId", "treasury"],
  TreasuryUpdated: ["newTreasury"],
  EscrowRevenueReceived: ["token", "amount", "rewardShare", "treasuryShare", "kind", "tradeId"],
  ExternalRewardFunded: ["funder", "token", "amount", "targetEpoch", "fundingRef"],
  ProductRewardFunded: ["funder", "productId", "token", "amount", "targetEpoch", "fundingRef"],
  EpochRewardAllocated: ["epoch", "token", "amount"],
  TradeOutcomeRecorded: ["tradeId", "epoch", "maker", "taker", "makerWeight", "takerWeight", "outcome"],
  RewardClaimed: ["epoch", "user", "token", "amount", "userWeight", "totalWeight"],
  EpochTokenFinalizedEvent: ["epoch", "token"],
  EpochDustRolledOver: ["epoch", "token", "targetEpoch", "amount"],
};

function _toNum(v) {
  return Number(v ?? 0);
}
function _toStr(v) { return v?.toString?.() ?? String(v); }

/**
 * [TR] DLQ/JSON için event argümanı serileştirici: bigint -> string, dizi -> dizi (uint32[5] vb.),
 *      bool/string/number aynen. Handler'lar string biçimini (BigInt/Number/toString) zaten kabul eder.
 * [EN] Event-arg serializer for DLQ/JSON: bigint -> string, arrays stay arrays, primitives unchanged.
 */
function _serializeArgValue(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === "bigint") return v.toString();
  if (typeof v === "boolean" || typeof v === "string" || typeof v === "number") return v;
  if (Array.isArray(v)) return Array.from(v, _serializeArgValue);
  return _toStr(v);
}

/**
 * [TR] Event'in isimli argümanlarını güvenilir kurar. ethers v6 Result'ta isimli alanlar own property
 *      değildir (Object.entries yalnız indeks döner); bu yüzden önce event.fragment.inputs kullanılır.
 *      Düz nesne args (sentetik event) ve konumsal EVENT_ARG_KEYS eşlemesi yedek yoldur.
 * [EN] Reliably builds named event args. Named fields of an ethers v6 Result are not own properties
 *      (Object.entries only yields indices), so event.fragment.inputs is used first. Plain-object args
 *      and the positional EVENT_ARG_KEYS map are fallbacks.
 */
function _namedArgsFromEvent(event) {
  const args = event?.args;
  if (!args || typeof args !== "object") return {};
  const out = {};

  const inputs = event?.fragment?.inputs;
  if (Array.isArray(inputs)) {
    inputs.forEach((input, i) => {
      if (input?.name && args[i] !== undefined) out[input.name] = _serializeArgValue(args[i]);
    });
    if (Object.keys(out).length) return out;
  }

  for (const [key, value] of Object.entries(args)) {
    if (Number.isNaN(Number(key))) out[key] = _serializeArgValue(value);
  }
  if (Object.keys(out).length) return out;

  const keys = EVENT_ARG_KEYS[event?.eventName] || [];
  keys.forEach((key, i) => {
    if (args[i] !== undefined) out[key] = _serializeArgValue(args[i]);
  });
  return out;
}

function _positionalArgsFromEvent(event) {
  const args = event?.args;
  if (!args || typeof args !== "object") return [];
  return Array.isArray(args) ? Array.from(args, _serializeArgValue) : Object.values(args).map(_serializeArgValue);
}

/**
 * [TR] Zorunlu sayısal event alanı: undefined/null/boş ya da NaN ise throw eder (sessiz NaN yazımı yok).
 * [EN] Required numeric event field: throws on undefined/null/empty or NaN (no silent NaN writes).
 */
function _requireFiniteNumber(value, fieldName, eventName) {
  if (value === undefined || value === null || value === "") {
    throw new Error(`[Worker] ${eventName}: '${fieldName}' alanı eksik.`);
  }
  const n = Number(value);
  if (!Number.isFinite(n)) {
    throw new Error(`[Worker] ${eventName}: '${fieldName}' geçerli bir sayı değil (${String(value)}).`);
  }
  return n;
}

function _toIdentityString(v, { allowZero = false } = {}) {
  const normalized = _toStr(v).trim();
  const pattern = allowZero ? /^(0|[1-9]\d*)$/ : /^[1-9]\d*$/;
  if (!pattern.test(normalized)) {
    throw new Error(`[Worker] Geçersiz zincir kimliği: ${normalized || "empty"}`);
  }
  return normalized;
}

function _buildIdentityLookup(field, rawId) {
  const idString = _toIdentityString(rawId);
  // [TR] Escrow kapsamı: aynı numara eski kontratta da olabilir; okuma (routes) ile aynı normalizasyon.
  //      Upsert'te eşitlik alanı olarak insert edilen belgeye escrow_address'i de taşır.
  return { ...escrowScopeFilter(), [field]: idString };
}

/**
 * [TR] Lock anındaki reputation/ban aynası (read-model only, non-authoritative).
 * [EN] Lock-time reputation/ban mirror (read-model only, non-authoritative).
 */
function _buildReputationContextAtLock(user) {
  return {
    success_rate: user?.reputation_cache?.success_rate ?? null,
    failed_disputes: user?.reputation_cache?.failed_disputes ?? null,
    effective_tier: user?.reputation_cache?.effective_tier ?? null,
    consecutive_bans: user?.consecutive_bans ?? null,
    is_banned: user?.is_banned ?? null,
    banned_until: user?.banned_until ?? null,
    manual_release_count: user?.reputation_breakdown?.manual_release_count ?? null,
    burn_count: user?.reputation_breakdown?.burn_count ?? null,
    auto_release_count: user?.reputation_breakdown?.auto_release_count ?? null,
    mutual_cancel_count: user?.reputation_breakdown?.mutual_cancel_count ?? null,
    disputed_resolved_count: user?.reputation_breakdown?.disputed_resolved_count ?? null,
    dispute_win_count: user?.reputation_breakdown?.dispute_win_count ?? null,
    dispute_loss_count: user?.reputation_breakdown?.dispute_loss_count ?? null,
    partial_settlement_count: user?.reputation_breakdown?.partial_settlement_count ?? null,
    risk_points: user?.reputation_breakdown?.risk_points ?? null,
  };
}

/**
 * [TR] Gösterim amaçlı fiat tutarı: base units / 10^decimals x kur, 2 ondalık (authority değil).
 *      Token decimals bilinmiyorsa tahmin edilmez; null döner.
 * [EN] Display-only fiat amount, 2 decimals. Returns null when token decimals are unknown (never guessed).
 */
function _computeFiatAmount(rawAmount, tokenAddress, exchangeRate) {
  try {
    const decimals = getProtocolConfig().tokenMap?.[String(tokenAddress).toLowerCase()]?.decimals;
    if (!Number.isInteger(decimals) || decimals < 0) return null;
    const fiat = Number(ethers.formatUnits(rawAmount, decimals)) * Number(exchangeRate);
    return Number.isFinite(fiat) ? Number(fiat.toFixed(2)) : null;
  } catch (err) {
    logger.warn(`[Worker] fiat_amount hesaplanamadı: ${err.message}`);
    return null;
  }
}

/**
 * [TR] Yalnızca *_num cache alanları için güvenli Number dönüşümü.
 *      Kimlik alanları (orderId/tradeId) bu helper'ı kullanmaz; null kimlik drift'i önlenir.
 * [EN] Safe Number conversion only for *_num cache fields.
 *      Identity fields (orderId/tradeId) must not use this helper to avoid null-id drift.
 */
function _toSafeNum(v) {
  const normalized = v ?? 0;
  const asBigInt = typeof normalized === "bigint"
    ? normalized
    : BigInt(normalized.toString ? normalized.toString() : String(normalized));

  if (asBigInt > BigInt(Number.MAX_SAFE_INTEGER) || asBigInt < BigInt(Number.MIN_SAFE_INTEGER)) {
    return null;
  }

  return Number(asBigInt);
}

function _normalizeSide(sideValue) {
  const sideNum = Number(sideValue);
  return sideNum === 1 ? "BUY_CRYPTO" : "SELL_CRYPTO";
}

function _normalizeOrderState(stateValue) {
  const n = Number(stateValue);
  if (n === 1) return "PARTIALLY_FILLED";
  if (n === 2) return "FILLED";
  if (n === 3) return "CANCELED";
  return "OPEN";
}

function _normalizeTradeState(stateValue) {
  const n = Number(stateValue);
  if (n === 1) return "LOCKED";
  if (n === 2) return "PAID";
  if (n === 3) return "CHALLENGED";
  if (n === 4) return "RESOLVED";
  if (n === 5) return "CANCELED";
  if (n === 6) return "BURNED";
  return "OPEN";
}

function _normalizePaymentRiskLevel(levelValue) {
  const n = Number(levelValue);
  if (n === 0) return "LOW";
  if (n === 2) return "HIGH";
  if (n === 3) return "RESTRICTED";
  return "MEDIUM";
}

function _toDateOrNull(unixSeconds) {
  const n = Number(unixSeconds || 0);
  return n > 0 ? new Date(n * 1000) : null;
}

function _inferCryptoAssetFromToken(tokenAddress) {
  return inferCryptoAssetFromTokenAddress(tokenAddress, { surface: "EventWorker" });
}

const TRADE_STATE_ORDER = {
  OPEN: 0,
  LOCKED: 1,
  PAID: 2,
  CHALLENGED: 3,
  RESOLVED: 4,
  CANCELED: 5,
  BURNED: 6,
};

const TERMINAL_TRADE_STATES = new Set(["RESOLVED", "CANCELED", "BURNED"]);

// [TR] Terminal geçiş uygulandı mı? (terminal status + timers.resolved_at dolu). resolved_at boşsa
//      mirror status'u getTrade ile terminale çekilmiş olsa bile geçiş (alanlar + sayaç) henüz uygulanmamıştır.
// [EN] Was the terminal transition applied? (terminal status + timers.resolved_at set). With resolved_at empty
//      the transition (fields + counters) is still pending even if the getTrade backfill already set the status.
function _isTerminalApplied(tradeDoc) {
  return TERMINAL_TRADE_STATES.has(tradeDoc?.status) && Boolean(tradeDoc?.timers?.resolved_at);
}

function _getTradeStateOrder(state) {
  return TRADE_STATE_ORDER[state] ?? -1;
}

function _isTradeStateRegression(currentState, nextState) {
  if (!currentState || !nextState) return false;
  return _getTradeStateOrder(nextState) < _getTradeStateOrder(currentState);
}

/**
 * [TR] Timer alanlarını yalnız gerçekten yeni değer geldiyse set ederiz.
 *      Böylece replay / partial mirror update sırasında null-reset oluşmaz.
 * [EN] Only set timer fields when a real new value exists, preventing null-reset.
 */
function _setIfDefined(target, key, value) {
  if (value !== undefined) {
    target[key] = value;
  }
}

function _hasRequiredPayoutSnapshot(profile) {
  return Boolean(
    profile?.rail &&
    profile?.country &&
    profile?.payout_details_enc
  );
}

class EventWorker {
  constructor() {
    this.provider = null;
    this.contract = null;
    this.vaultContract = null;
    this.rewardsContract = null;
    this.isRunning = false;
    this._lastCheckpointBlock = 0;
    this._state = "booting";
    this._reconnectPromise = null;
    this._listenersAttached = false;
    this._retrySuccessCount = 0;
    this._retryFailureCount = 0;
    this._blockAcks = new Map();
    this._ackCoverage = null;
    this._lastSeenBlock = 0;
    this._lastBlockSeenAt = 0;
    this._stopRequested = false;
    this._quarantinedCount = 0;
    this._archivedRequeueCount = 0;
    this._watchdogTimer = null;
    this._staleReconnects = 0;
    this._exitProcess = (code) => process.exit(code);
    this._lastSafeCheckpointBlock = 0;
    this._replayInProgress = false;
    this._replayFailureCount = 0;
    this._replayNextAttemptAt = 0;
    this._livePollInProgress = false;
    this._lastLivePolledBlock = 0;
    this._liveTimer = null;
    this._liveEpoch = 0;
    this._rpcRateLimited = false;
    this._rpcBackoffMs = 0;
    this._rpcRateLimitedUntil = 0;
    this._rpcRateLimitKind = null;
    this._blockTimestampCache = new Map();
    this._ignoredEventsByReason = {};
    this._reconciliation = { lastRunAt: null, lastReport: null };
  }

  async start() {
    logger.info(`[Worker] V3 event listener başlatılıyor... (finalityDepth=${WORKER_FINALITY_DEPTH})`);

    const connectResult = await this._connect();
    if (connectResult?.disabled) {
      this.isRunning = false;
      return;
    }

    if (!this.contract) {
      this.isRunning = false;
      this._setState("dry-run", "provider/contract hazır değil");
      return;
    }

    this.isRunning = true;
    this._stopRequested = false;
    await this._replayMissedEvents();
    if (this._stopRequested) return; // stop() replay sırasında çağrıldı: canlı dinleyici bağlanmaz.
    this._lastLivePolledBlock = this._lastSafeCheckpointBlock;
    this._attachLiveListeners();
    logger.info("[Worker] V3 event listener aktif.");
  }

  /**
   * [TR] B19: start() (bağlan + replay) HTTP dinlemesini bloklamasın diye arka planda çalıştırılır. Replay
   *      sürerken /ready state="replaying" raporlar. Başlatma hatası onFatal'a iletilir.
   * [EN] B19: runs start() (connect + replay) in the background so it cannot block the HTTP listener. While the
   *      replay runs /ready reports state="replaying". A start failure is handed to onFatal.
   */
  startInBackground({ onFatal } = {}) {
    this._startPromise = this.start().catch((err) => {
      logger.error(`[Worker] Arka plan başlatma hatası: ${err.message}`);
      if (typeof onFatal === "function") onFatal(err);
    });
    return this._startPromise;
  }

  async stop() {
    this.isRunning = false;
    this._stopRequested = true;
    this._stopWatchdog();
    this._stopLiveTimer();
    this._liveEpoch += 1;
    if (this.provider) this.provider.removeAllListeners();
    this._listenersAttached = false;
    this._livePollInProgress = false;
    this._blockTimestampCache.clear();
    this._setState("stopped", "worker stop çağrıldı");
    logger.info("[Worker] Event listener durduruldu.");
  }

  _setState(nextState, reason) {
    if (this._state === nextState) return;
    logger.info(`[Worker][StateMachine] ${this._state} -> ${nextState}${reason ? ` | ${reason}` : ""}`);
    this._state = nextState;
  }

  _resetConnectionState() {
    if (this.provider?.removeAllListeners) {
      try {
        this.provider.removeAllListeners();
      } catch (err) {
        logger.warn(`[Worker] removeAllListeners cleanup başarısız: ${err.message}`);
      }
    }

    this.provider = null;
    this.contract = null;
    this.vaultContract = null;
    this.rewardsContract = null;
    this._listenersAttached = false;
  }

  /**
   * [TR] Event adına göre doğru kaynak kontratı döndürür (escrow / vault / rewards).
   *      Vault/rewards adresi tanımlı değilse null döner ve o event'ler atlanır.
   * [EN] Returns the emitting contract for an event name (escrow / vault / rewards).
   *      Returns null when vault/rewards is not configured so those events are skipped.
   */
  _contractForEvent(eventName) {
    if (VAULT_EVENT_NAMES.includes(eventName)) return this.vaultContract;
    if (REWARDS_EVENT_NAMES.includes(eventName)) return this.rewardsContract;
    return this.contract;
  }

  async _connect() {
    const isProduction = process.env.NODE_ENV === "production";
    const rpcUrl = process.env.BASE_RPC_URL || null;
    const contractAddress = process.env.ARAF_ESCROW_ADDRESS;
    const isWorkerDisabled = String(process.env.WORKER_DISABLED || "").toLowerCase() === "true";

    // [TR] Worker explicit olarak devre dışıysa bağlantı kurma.
    // [EN] Do not establish provider/contract when worker is explicitly disabled.
    if (isWorkerDisabled) {
      this._resetConnectionState();
      this.isRunning = false;
      this._setState("disabled", "WORKER_DISABLED=true");
      logger.warn("[Worker] WORKER_DISABLED=true — event worker başlatılmadı.");
      return { disabled: true };
    }

    if (!contractAddress || contractAddress === "0x0000000000000000000000000000000000000000") {
      if (isProduction) {
        logger.error("[Worker] KRİTİK: ARAF_ESCROW_ADDRESS tanımlı değil. Durduruluyor.");
        process.exit(1);
      }
      this._resetConnectionState();
      this.isRunning = false;
      this._setState("dry-run", "kontrat adresi tanımlı değil");
      logger.warn("[Worker] Kontrat adresi yok — Worker kuru çalışma modunda (development).");
      return;
    }

    if (!rpcUrl) {
      throw new Error("[Worker] KRİTİK: BASE_RPC_URL zorunludur (public mainnet fallback kapalı).");
    }

    // [TR] Canlı izleme zamanlayıcı + HTTP eth_getLogs ile yapılır; WebSocket abonelikleri (newHeads/logs) de
    //      Alchemy CU yakar, bu yüzden BASE_WS_RPC_URL tanımlı olsa bile abonelik AÇILMAZ.
    // [EN] Live monitoring is timer + HTTP eth_getLogs; WS subscriptions also burn CU, so none are opened
    //      even when BASE_WS_RPC_URL is set.
    if (process.env.BASE_WS_RPC_URL) {
      logger.info("[Worker] BASE_WS_RPC_URL tanımlı ama kullanılmıyor: canlı izleme HTTP zamanlayıcı ile yapılır (abonelik yok).");
    }
    this.provider = getSharedProvider();
    if (isProduction) logger.info("[Worker] Paylaşılan HTTP RPC sağlayıcısı kullanılıyor.");

    await assertProviderExpectedChainOrThrow(this.provider, {
      rpcUrl,
      rpcEnvName: "BASE_RPC_URL",
      surface: "EventWorker",
    });

    this.contract = new ethers.Contract(contractAddress, ARAF_ABI, this.provider);
    logger.info(`[Worker] Kontrat izleniyor: ${contractAddress}`);

    const vaultAddress = process.env.ARAF_REVENUE_VAULT_ADDRESS;
    const rewardsAddress = process.env.ARAF_REWARDS_ADDRESS;
    this.vaultContract = _isConfiguredAddress(vaultAddress)
      ? new ethers.Contract(vaultAddress, ARAF_ABI, this.provider)
      : null;
    this.rewardsContract = _isConfiguredAddress(rewardsAddress)
      ? new ethers.Contract(rewardsAddress, ARAF_ABI, this.provider)
      : null;
    if (!this.vaultContract || !this.rewardsContract) {
      logger.warn("[Worker] ARAF_REVENUE_VAULT_ADDRESS / ARAF_REWARDS_ADDRESS eksik — reward mirror event'leri izlenmiyor.");
    }
    this._setState("connected", "provider + kontrat hazır");
  }

  async _getBlockTimestampDate(blockNumber) {
    if (!this.provider || !Number.isInteger(blockNumber) || blockNumber < 0) {
      return null;
    }

    const cached = this._blockTimestampCache.get(blockNumber);
    if (cached) {
      return new Date(cached.getTime());
    }

    const block = await this.provider.getBlock(blockNumber);
    if (!block || block.timestamp === undefined || block.timestamp === null) {
      return null;
    }

    const blockDate = new Date(Number(block.timestamp) * 1000);
    this._blockTimestampCache.set(blockNumber, blockDate);

    if (this._blockTimestampCache.size > BLOCK_TIMESTAMP_CACHE_LIMIT) {
      const oldestKey = this._blockTimestampCache.keys().next().value;
      if (oldestKey !== undefined) {
        this._blockTimestampCache.delete(oldestKey);
      }
    }

    return new Date(blockDate.getTime());
  }

  async _getEventDate(event, explicitUnixSeconds = null) {
    const explicitDate = _toDateOrNull(explicitUnixSeconds);
    if (explicitDate) {
      return explicitDate;
    }

    const blockNumber = event?.blockNumber;
    const blockDate = await this._getBlockTimestampDate(blockNumber);

    if (!blockDate) {
      throw new Error(
        `[Worker] BLOCK_TIMESTAMP_UNAVAILABLE: event=${event?.eventName || "unknown"} block=${blockNumber}`
      );
    }

    return blockDate;
  }

  async _replayMissedEvents() {
    if (!this.contract) return;

    const redis = getRedisClient();
    const savedBlock = await redis.get(LAST_SAFE_BLOCK_KEY) ?? await redis.get(CHECKPOINT_KEY);
    const currentHead = await this.provider.getBlockNumber();
    const finalizedToBlock = this._computeFinalizedUpTo(currentHead);

    if (savedBlock !== null && savedBlock !== undefined) {
      const checkpoint = Number(savedBlock);
      if (!Number.isInteger(checkpoint) || checkpoint < 0) {
        throw new Error(`[Worker] Geçersiz checkpoint değeri: ${savedBlock}`);
      }
      if (checkpoint > currentHead) {
        throw new Error(
          `[Worker] Checkpoint current block'u aşıyor: checkpoint=${checkpoint} current=${currentHead}`
        );
      }
      this._lastSafeCheckpointBlock = checkpoint;
    }

    if (finalizedToBlock <= 0) return;

    const fromBlock = this._resolveReplayStartBlock(savedBlock, currentHead);

    // [TR] B1-05: checkpoint yokken ilk getLogs hata verirse canlı poll 0'dan (genesis) başlamasın diye bellekteki
    //      checkpoint, Redis'e YAZILMADAN, max(mevcut, başlangıç-1) olur. Kayıtlı checkpoint varsa değişmez.
    // [EN] B1-05: with no checkpoint, a failing first getLogs must not leave the live poll starting at genesis;
    //      the in-memory checkpoint becomes max(current, start-1) WITHOUT writing Redis. Unchanged when saved.
    this._lastSafeCheckpointBlock = Math.max(this._lastSafeCheckpointBlock, fromBlock - 1);

    if (fromBlock > finalizedToBlock) {
      // [TR] B3: başlangıç bloğu finalized head'in üstündeyse replay ertelenir, ama bellekteki checkpoint
      //      max(başlangıç-1, mevcut) olur. Aksi halde start() canlı poll'u checkpoint 0'dan başlatır ve
      //      blok 1'den itibaren devasa bir aralık taranırdı.
      // [EN] B3: when the start block is above the finalized head the replay is deferred, but the in-memory
      //      checkpoint becomes max(start-1, current). Otherwise start() would begin the live poll from
      //      checkpoint 0 and scan a huge range from block 1.
      this._lastSafeCheckpointBlock = Math.max(this._lastSafeCheckpointBlock, fromBlock - 1);
      return;
    }

    const previousState = this._state;
    this._setState("replaying", `replay aralığı: ${fromBlock}-${finalizedToBlock}`);

    try {
      await this._refreshRuntimeSettings();
      const batchSize = this._cfg("WORKER_BLOCK_BATCH_SIZE");
      for (let from = fromBlock; from <= finalizedToBlock; from += batchSize) {
        // [TR] stop() süren replay'i durdurur (kapanış sırasında DB/Redis yazımı sürmesin).
        // [EN] stop() halts an in-flight replay so writes do not continue during shutdown.
        if (this._stopRequested) return;
        const to = Math.min(from + batchSize - 1, finalizedToBlock);
        let allEvents;
        try {
          allEvents = await this._fetchRangeEvents(from, to);
        } catch (err) {
          // [TR] Aralık okunamadıysa checkpoint ilerletilmez; bir sonraki replay aynı aralığı yeniden dener.
          //      (Eskiden tek bir event sorgusu düşerse o event tipi sessizce atlanıp checkpoint ilerliyordu.)
          // [EN] If the range cannot be read the checkpoint does not move; the next replay retries it.
          logger.warn(`[Worker] Replay: log sorgusu başarısız (${from}-${to}): ${redactRpcSecrets(err.message)}`);
          this._noteReplayFailure();
          if (classifyRpcError(err)) this._noteReplayRateLimited(err);
          return;
        }

        let failedEvents = 0;
        for (const event of allEvents) {
          if (this._stopRequested) return;
          // [TR] Karantinadaki (acked-poison) event atlanır; checkpoint onun yüzünden takılmaz.
          // [EN] A quarantined (acked-poison) event is skipped so the checkpoint is not stuck on it.
          if (await this._isQuarantined(event)) continue;
          try {
            await this._processEvent(event);
          } catch (err) {
            logger.error(`[Worker] Replay event işleme hatası: ${event.eventName} - ${redactRpcSecrets(err.message)}`);
            await this._addToDLQOrRequeueArchived(event, err.message);
            failedEvents += 1;
          }
        }

        if (failedEvents > 0) {
          // [TR] B2: İlk başarısız batch'te DUR. Döngü devam ederse sonraki batch'in checkpoint'i başarısız
          //      batch'i de geçerek ileri taşırdı ve o batch'in event'leri bir daha replay edilmezdi.
          //      Checkpoint, başarısız batch'in başından önce kalır.
          // [EN] B2: stop at the FIRST failed batch. Continuing would let a later batch move the checkpoint
          //      past the failed one so its events would never be replayed. The checkpoint stays before the
          //      start of the failed batch.
          logger.error(
            `[Worker] Replay durduruldu: ${from}-${to} aralığında ${failedEvents} event başarısız. ` +
            `Checkpoint ilerletilmedi (safe=${this._lastSafeCheckpointBlock}).`
          );
          this._noteReplayFailure();
          return;
        }

        await this._updateSafeCheckpointIfHigher(to);
        // [TR] Batch'ler art arda patlamasın (saniyelik CU sınırı).
        if (to < finalizedToBlock && this._cfg("WORKER_REPLAY_BATCH_DELAY_MS") > 0) await _sleep(this._cfg("WORKER_REPLAY_BATCH_DELAY_MS"));
      }

      this._noteReplaySuccess();
      logger.info("[Worker] Replay tamamlandı.");
    } finally {
      // [TR] Replay bittiğinde durum "replaying"de takılı kalmamalı (canlı periyodik replay sonrası /ready
      //      sonsuza dek 503 dönerdi).
      // [EN] The state must not stay stuck at "replaying" (after a periodic live replay /ready would be 503 forever).
      if (this._state === "replaying") {
        this._setState(previousState === "replaying" ? "connected" : previousState, "replay bitti");
      }
    }
  }

  // [TR] Replay başarısızlıklarında üstel geri çekilme (B9): canlı dinleyici her blokta (~2 sn) aynı başarısız
  //      aralığı yeniden replay edip DLQ/RPC'yi doldurmasın.
  // [EN] Exponential backoff on replay failures (B9): the live listener must not re-replay the same failing
  //      range every block (~2s) and hammer the DLQ/RPC.
  _noteReplayFailure() {
    this._replayFailureCount += 1;
    // [TR] B1-03: ardışık replay başarısızlığı sessiz kalmasın; eşikten sonra her başarısızlıkta alarm.
    // [EN] B1-03: consecutive replay failures must not be silent; alarm on every failure past the threshold.
    if (this._replayFailureCount >= REPLAY_STALL_ALARM_THRESHOLD) {
      logger.error(
        `[Worker][ALARM] Replay ${this._replayFailureCount} kez üst üste başarısız; checkpoint takılı ` +
        `(safe=${this._lastSafeCheckpointBlock}). DLQ ve RPC durumunu kontrol edin.`
      );
    }
    const delay = Math.min(
      this._cfg("WORKER_REPLAY_BACKOFF_BASE_MS") * 2 ** Math.min(this._replayFailureCount - 1, 30),
      this._cfg("WORKER_REPLAY_BACKOFF_MAX_MS")
    );
    this._replayNextAttemptAt = Date.now() + delay;
  }

  // [TR] Replay'de 429: replay geri çekilmesi en az canlı geri çekilme kadar uzatılır (checkpoint ilerlemez).
  _noteReplayRateLimited(err) {
    const kind = classifyRpcError(err);
    const floor = kind === "monthly" ? RPC_MONTHLY_WAIT_MS : Math.min(this._cfg("LIVE_POLL_INTERVAL_MS") * 2, RPC_BACKOFF_MAX_MS);
    this._replayNextAttemptAt = Math.max(this._replayNextAttemptAt, Date.now() + floor);
  }

  _noteReplaySuccess() {
    this._replayFailureCount = 0;
    this._replayNextAttemptAt = 0;
  }

  _shouldTriggerLiveReplay(blockNumber) {
    return (
      !this._replayInProgress &&
      blockNumber - this._lastSafeCheckpointBlock >= this._cfg("WORKER_CHECKPOINT_INTERVAL_BLOCKS") &&
      Date.now() >= this._replayNextAttemptAt
    );
  }

  async _runLiveReplay() {
    this._replayInProgress = true;
    try {
      await this._replayMissedEvents();
    } catch (err) {
      this._noteReplayFailure();
      throw err;
    } finally {
      this._replayInProgress = false;
    }
  }

  _attachLiveListeners() {
    if (!this.contract || this._listenersAttached) return;

    this._lastBlockSeenAt = Date.now();
    this._startWatchdog();

    this._scheduleLiveTick(this._cfg("LIVE_POLL_INTERVAL_MS"));

    this.provider.on("error", (err) => {
      logger.error(`[Worker] Provider hatası: ${err?.message}. Yeniden bağlanılıyor...`);
      this._recoverOrExit("provider error");
    });

    this._listenersAttached = true;
    this._setState("live", "canlı block-range zamanlayıcı bağlandı");
  }

  /**
   * [TR] Çalışma ayarlarını (LIVE_POLL_INTERVAL_MS, WORKER_BLOCK_BATCH_SIZE, replay/watchdog/checkpoint ayarları)
   *      ayar servisinden okur (15 sn önbellekli). Asla fırlatmaz; okunamazsa önceki değerler korunur.
   * [EN] Reads runtime settings from the service (15s cached). Never throws; keeps previous values on failure.
   */
  async _refreshRuntimeSettings() {
    try {
      const svc = _rtSvc();
      if (svc) this._rt = await svc.getEffectiveValues();
    } catch { /* fail-open: önceki / env değerleri */ }
  }

  _cfg(name) {
    const v = this._rt && this._rt[name];
    const svc = _rtSvc();
    if (svc && Number.isInteger(v) && svc.isInBounds(name, v)) return v;
    if (name === "WORKER_BLOCK_BATCH_SIZE") return BLOCK_BATCH_SIZE;
    if (name === "LIVE_POLL_INTERVAL_MS") return LIVE_POLL_INTERVAL_MS;
    if (name === "WORKER_REPLAY_BATCH_DELAY_MS") return REPLAY_BATCH_DELAY_MS;
    // [TR] Diğer ayarlar: env (sınıra kırpılmış) ya da varsayılan; liveness varsayılanı blok bayatlığına bağlıdır.
    return _runtimeDefs.resolveValues({}).values[name];
  }

  _stopLiveTimer() {
    if (this._liveTimer) clearTimeout(this._liveTimer);
    this._liveTimer = null;
  }

  _scheduleLiveTick(delayMs) {
    this._stopLiveTimer();
    if (this._stopRequested) return;
    this._liveTimer = setTimeout(() => {
      this._liveTimer = null;
      // [TR] Her tur başında admin/env/varsayılan ayarları okunur (yeniden başlatma gerekmez); hata fail-open.
      // [EN] Runtime settings are re-read at the start of every tick (no restart needed); failures are fail-open.
      this._refreshRuntimeSettings().then(() => this._liveTick()).catch((err) => logger.error(`[Worker] Live tick beklenmeyen hata: ${redactRpcSecrets(err?.message)}`));
    }, delayMs);
    if (typeof this._liveTimer.unref === "function") this._liveTimer.unref();
  }

  /**
   * [TR] Tek canlı tur: 1x eth_blockNumber, sonra [son+1, head] aralığı (WORKER_BLOCK_BATCH_SIZE parçalarıyla)
   *      eth_getLogs. Başarılı head okuması watchdog için "blok görüldü" sayılır. Hata/429'da _lastLivePolledBlock
   *      ilerlemez (parça başarıyla okunmadıkça); kaçan aralık sonraki turda okunur.
   * [EN] One live tick: one eth_blockNumber, then [last+1, head] via chunked eth_getLogs. A successful head read
   *      counts as "block seen". On error/429 _lastLivePolledBlock does not advance past unread chunks.
   */
  async _liveTick() {
    if (this._livePollInProgress || this._stopRequested || !this.provider || !this.contract) {
      if (!this._stopRequested && this._listenersAttached) this._scheduleLiveTick(this._cfg("LIVE_POLL_INTERVAL_MS"));
      return;
    }
    const epoch = this._liveEpoch;
    const stale = () => epoch !== this._liveEpoch;
    this._livePollInProgress = true;
    let nextDelay = this._cfg("LIVE_POLL_INTERVAL_MS");
    try {
      const head = await this.provider.getBlockNumber();
      if (stale()) return;
      this._lastBlockSeenAt = Date.now();
      this._staleReconnects = 0;
      await this._updateSeenBlockIfHigher(head);

      // [TR] B1-02: canlı tur finalize edilmemiş head'e değil head - WORKER_FINALITY_DEPTH'e kadar okur; sığ reorg'da
      //      taşınan/düşen blok event'i imleç ve checkpoint üzerinden atlanmaz (ek gecikme ≈ derinlik × blok süresi).
      //      head < derinlik ise sınır ≤ 0 olur ve tur boş geçer.
      // [EN] B1-02: the live tick reads up to head - WORKER_FINALITY_DEPTH, not the unfinalized head, so a shallow
      //      reorg cannot make the cursor/checkpoint skip a moved or dropped block's events. When head < depth
      //      the bound is <= 0 and the tick is empty.
      const pollUpTo = this._computeFinalizedUpTo(head);
      let from = this._lastLivePolledBlock + 1;
      while (from <= pollUpTo) {
        if (this._stopRequested || stale()) return;
        const to = Math.min(from + this._cfg("WORKER_BLOCK_BATCH_SIZE") - 1, pollUpTo);
        await this._pollLiveRange(from, to);
        if (stale()) return; // yeniden bağlanma sırasında: imleç ilerletilmez
        this._lastLivePolledBlock = to;
        from = to + 1;
        if (from <= pollUpTo && this._cfg("WORKER_REPLAY_BATCH_DELAY_MS") > 0) await _sleep(this._cfg("WORKER_REPLAY_BATCH_DELAY_MS"));
      }

      if (stale()) return;
      const finalizedUpTo = this._computeFinalizedUpTo(head);
      if (finalizedUpTo > this._lastSafeCheckpointBlock) {
        await this._advanceSafeCheckpointFromAcks(finalizedUpTo);
      }

      if (!stale() && this._shouldTriggerLiveReplay(head)) {
        await this._runLiveReplay();
      }
      if (stale()) return;
      this._noteRpcSuccess();
    } catch (err) {
      if (stale()) return;
      nextDelay = this._noteLivePollFailure(err);
    } finally {
      if (!stale()) {
        this._livePollInProgress = false;
        if (!this._stopRequested && this._listenersAttached) this._scheduleLiveTick(nextDelay);
      }
    }
  }

  /**
   * [TR] Geri çekilme bastırması SINIRLIDIR: yalnız son geri çekilme bitişi + (bir tur aralığı + 60 sn) payına
   *      kadar watchdog/liveness bastırılır. Sonrasında gerçek takılma görünür olur.
   * [EN] Backoff suppression is BOUNDED: watchdog/liveness are suppressed only until the last backoff end plus
   *      one poll interval plus 60s. After that a real stall becomes visible again.
   */
  _isRpcBackoffSuppressing() {
    if (!this._rpcRateLimited) return false;
    return Date.now() < this._rpcRateLimitedUntil + this._cfg("LIVE_POLL_INTERVAL_MS") + 60_000;
  }

  /**
   * [TR] RPC hatası sınıflandırması: 429/kapasite/aralık sınırı -> üstel geri çekilme (+jitter, aralık x2, en çok
   *      5 dk); aylık kapasite -> doğrudan uzun bekleme. Pencere başına tek warn, iyileşince tek info.
   *      Dönen değer bir sonraki turun gecikmesidir (ms).
   * [EN] Classifies the RPC error and returns the next tick delay (exponential backoff + jitter).
   */
  _noteLivePollFailure(err) {
    const kind = classifyRpcError(err);
    const safeMessage = redactRpcSecrets(err?.message);
    if (!kind) {
      // [TR] 429 dışı yeni hata: geri çekilme bastırması kalkar (gerçek takılma watchdog'a görünür olsun).
      this._rpcRateLimited = false;
      this._rpcBackoffMs = 0;
      this._rpcRateLimitedUntil = 0;
      this._rpcRateLimitKind = null;
      logger.error(`[Worker] Live block-range poll hatası: ${safeMessage}`);
      return this._cfg("LIVE_POLL_INTERVAL_MS");
    }

    const previous = this._rpcBackoffMs || this._cfg("LIVE_POLL_INTERVAL_MS");
    const base = kind === "monthly"
      ? RPC_MONTHLY_WAIT_MS
      : Math.min(previous * 2, RPC_BACKOFF_MAX_MS);
    const delay = Math.round(base * (1 + Math.random() * 0.2));
    this._rpcBackoffMs = base;
    this._rpcRateLimitedUntil = Date.now() + delay;
    this._rpcRateLimitKind = kind;

    if (kind === "range") {
      // [TR] Sessizce döngüye girme: her denemede açık yönlendirme (geri çekilme ile sınırlı sıklık).
      logger.error(
        `[Worker] RPC eth_getLogs blok aralığı sınırı aşıldı. WORKER_BLOCK_BATCH_SIZE'ı düşür ` +
        `(Alchemy ücretsiz plan: 10). Mevcut=${this._cfg("WORKER_BLOCK_BATCH_SIZE")}. ${Math.round(delay / 1000)} sn sonra yeniden denenecek. | ${safeMessage}`
      );
    }
    if (!this._rpcRateLimited) {
      this._rpcRateLimited = true;
      if (kind !== "range") {
        logger.warn(
          `[Worker] RPC ${kind === "monthly" ? "aylık kapasite sınırı" : "429/kapasite sınırı"}: ` +
          `${Math.round(delay / 1000)} sn geri çekiliyor (aralık kaybolmaz). | ${safeMessage}`
        );
      }
    }
    return delay;
  }

  _noteRpcSuccess() {
    if (!this._rpcRateLimited) return;
    this._rpcRateLimited = false;
    this._rpcBackoffMs = 0;
    this._rpcRateLimitedUntil = 0;
    this._rpcRateLimitKind = null;
    logger.info("[Worker] RPC kapasitesi normale döndü; canlı izleme sürüyor.");
  }

  /**
   * [TR] B6: ethers v6 WebSocketProvider soket kapanınca "error" yaymaz; worker sessizce dururdu. Ham soketin
   *      close/error olayları dinlenir. Eski (yok edilmiş) provider'ın kapanışı yok sayılır.
   * [EN] B6: ethers v6 WebSocketProvider emits no "error" when the socket closes, so the worker silently stalled.
   *      The raw socket's close/error events are listened to. Closes of a superseded provider are ignored.
   */
  _watchWebSocketClose(provider) {
    const socket = provider?.websocket;
    if (!socket) return;
    const onClose = (reason) => {
      if (this.provider !== provider || !this.isRunning) return;
      logger.error(`[Worker] WebSocket kapandı/hata verdi (${reason?.code ?? reason?.message ?? "unknown"}).`);
      this._recoverOrExit("websocket close");
    };
    if (typeof socket.addEventListener === "function") {
      socket.addEventListener("close", onClose);
      socket.addEventListener("error", onClose);
    } else if (typeof socket.on === "function") {
      socket.on("close", onClose);
      socket.on("error", onClose);
    }
  }

  // [TR] Yeniden bağlanmayı dener; başarısızsa süreç çıkar (Fly yeniden başlatır).
  // [EN] Tries to reconnect; on failure the process exits (Fly restarts it).
  _recoverOrExit(reason) {
    return this._reconnect().catch((err) => {
      logger.error(`[Worker] Yeniden bağlanma başarısız (${reason}): ${err?.message}`);
      this._fatalExit(`reconnect failed after ${reason}`);
    });
  }

  _fatalExit(reason) {
    logger.error(`[Worker] KRİTİK: ${reason}. process.exit(1).`);
    this._exitProcess(1);
  }

  _startWatchdog() {
    if (this._watchdogTimer) return;
    this._scheduleWatchdog();
  }

  // [TR] Aralık her turda ayardan okunur (zincirleme setTimeout): admin değişikliği bir sonraki turda uygulanır.
  _scheduleWatchdog() {
    const timer = setTimeout(async () => {
      try {
        await this._watchdogTick();
      } catch (err) {
        logger.error(`[Worker] Watchdog hatası: ${err.message}`);
      }
      // Tick sırasında durdurulup yeniden başlatıldıysa (reconnect) ikinci bir zincir kurma.
      if (this._watchdogTimer === timer) this._scheduleWatchdog();
    }, this._cfg("WORKER_WATCHDOG_INTERVAL_MS"));
    this._watchdogTimer = timer;
    if (typeof timer.unref === "function") timer.unref();
  }

  _stopWatchdog() {
    if (this._watchdogTimer) clearTimeout(this._watchdogTimer);
    this._watchdogTimer = null;
  }

  /**
   * [TR] B6 "son blok görülme" watchdog'u: BLOCK_STALE_MS boyunca blok yoksa bir kez _reconnect dener; reconnect
   *      sonrası da blok gelmezse (ya da reconnect patlarsa) process.exit(1).
   * [EN] B6 "last block seen" watchdog: with no block for BLOCK_STALE_MS it tries one _reconnect; if still no
   *      block afterwards (or the reconnect fails) it calls process.exit(1).
   */
  async _watchdogTick() {
    if (!this.isRunning || this._state === "stopped" || this._reconnectPromise) return;
    if (!this._lastBlockSeenAt) return;
    // [TR] 429/kapasite geri çekilmesi sırasında bilerek RPC'ye gidilmez; bu "blok yok" arızası değildir.
    // [EN] During a deliberate 429/capacity backoff we do not poll; that is not a stalled-block failure.
    if (this._isRpcBackoffSuppressing()) return;

    const idleMs = Date.now() - this._lastBlockSeenAt;
    if (idleMs < Math.max(this._cfg("WORKER_BLOCK_STALE_MS"), this._cfg("LIVE_POLL_INTERVAL_MS") * 3)) return;

    if (this._staleReconnects >= 1) {
      this._fatalExit(`yeniden bağlanmaya rağmen ${Math.round(idleMs / 1000)} sn blok görülmedi`);
      return;
    }

    this._staleReconnects += 1;
    logger.error(`[Worker] ${Math.round(idleMs / 1000)} sn'dir yeni blok yok; yeniden bağlanılıyor.`);
    await this._recoverOrExit("block stall");
    this._lastBlockSeenAt = Date.now();
  }

  // [TR] /health için bellek içi canlılık özeti (RPC çağırmaz).
  // [EN] In-memory liveness summary for /health (no RPC calls).
  getLivenessSnapshot() {
    const ageMs = this._lastBlockSeenAt ? Date.now() - this._lastBlockSeenAt : null;
    const watching = this.isRunning && this._state !== "replaying" && ageMs !== null;
    return {
      isRunning: this.isRunning,
      state: this._state,
      lastBlockAgeMs: ageMs,
      stale: Boolean(watching && !this._isRpcBackoffSuppressing() && ageMs > Math.max(this._cfg("WORKER_LIVENESS_STALE_MS"), this._cfg("LIVE_POLL_INTERVAL_MS") * 6)),
      rpcRateLimited: Boolean(this._rpcRateLimited),
    };
  }

  /**
   * [TR] Bir blok aralığındaki tüm izlenen event'leri TEK eth_getLogs çağrısıyla okur (escrow + vault +
   *      rewards adresleri tek filtrede). Eskiden her event tipi için ayrı sorgu (~33/aralık) atılıyordu ve
   *      canlı dinleyici bunu her blokta yapıyordu. Her log yalnız kendi kaynak kontratının izlenen event'i
   *      ise kabul edilir; sıralama blok + log index'e göredir.
   * [EN] Reads every watched event in a block range with ONE eth_getLogs call (escrow + vault + rewards
   *      addresses in one filter) instead of one query per event type (~33 per range, on every block).
   *      A log is accepted only if it is a watched event of the contract that emitted it.
   */
  async _fetchRangeEvents(fromBlock, toBlock) {
    const sources = new Map();
    for (const source of [this.contract, this.vaultContract, this.rewardsContract]) {
      const address = typeof source?.target === "string" ? source.target.toLowerCase() : null;
      if (address) sources.set(address, source);
    }
    if (sources.size === 0) return [];

    const logs = await this.provider.getLogs({ address: [...sources.keys()], fromBlock, toBlock });
    const events = [];
    for (const log of logs || []) {
      const source = sources.get(String(log.address || "").toLowerCase());
      if (!source || !log.topics?.length) continue;
      let fragment;
      try {
        fragment = source.interface.getEvent(log.topics[0]);
      } catch {
        fragment = null;
      }
      if (!fragment || !EVENT_NAME_SET.has(fragment.name)) continue;
      if (this._contractForEvent(fragment.name) !== source) continue;
      events.push(new ethers.EventLog(log, source.interface, fragment));
    }
    events.sort((a, b) => a.blockNumber - b.blockNumber || a.index - b.index);
    return events;
  }

  async _pollLiveRange(fromBlock, toBlock) {
    if (!this.contract || fromBlock > toBlock) return;

    const batchSize = this._cfg("WORKER_BLOCK_BATCH_SIZE");
    const epoch = this._liveEpoch;
    for (let from = fromBlock; from <= toBlock; from += batchSize) {
      const to = Math.min(from + batchSize - 1, toBlock);

      try {
        const allEvents = await this._fetchRangeEvents(from, to);

        for (const event of allEvents) {
          // [TR] B1-06: yeniden bağlanma sonrası eski epoch'taki döngü yeni event işlemeye devam etmez.
          // [EN] B1-06: after a reconnect a loop from an older epoch must not keep processing events.
          if (epoch !== this._liveEpoch || this._stopRequested) return;
          this._trackLiveEventSeen(event);
          // [TR] Karantinadaki event işlenmez, ack'lenmiş (acked-poison) sayılır.
          // [EN] A quarantined event is not processed and counts as acked (acked-poison).
          const success = (await this._isQuarantined(event)) || (await this._processEventWithRetry(event));
          if (success) this._trackLiveEventAck(event);
          else this._markBlockUnsafe(event.blockNumber, this._getEventId(event));
          // [TR] B1-06: İlerleme sinyali YALNIZ bir event gerçekten sonuçlandığında (işlendi ya da DLQ'ya yazıldı)
          //      verilir; olay başına ~20 sn retry beklemesi watchdog'u yanlış tetiklemesin. Askıda kalan bir
          //      çağrı sonuçlanmadığı için sinyal vermez, gerçek takılma maskelenmez.
          // [EN] B1-06: the progress signal is given ONLY when an event actually completes (processed or written
          //      to the DLQ), so ~20s of retry waiting per event does not trip the watchdog. A hung call never
          //      completes and gives no signal, so a real stall is not masked.
          if (epoch === this._liveEpoch) this._lastBlockSeenAt = Date.now();
        }
        // [TR] B1-11: boş bloklar için kayıt tutulmaz; aralığın tamamı okunup işlendiyse yalnız kapsama işaretlenir.
        // [EN] B1-11: no per-block record for empty blocks; once the whole range was read and processed only the
        //      coverage interval is noted.
        this._noteAckCoverage(from, to);
      } catch (err) {
        this._markRangeUnsafe(from, to);
        throw err;
      }
    }
  }

  _ensureBlockAckState(blockNumber) {
    const existing = this._blockAcks.get(blockNumber);
    if (existing) return existing;

    // [TR] failed: bu bloktaki başarısız event kimlikleri; rangeUnsafe: log aralığı okunamadı (event'e bağlı değil).
    // [EN] failed: ids of failed events in this block; rangeUnsafe: the log range itself could not be read.
    const state = { seen: new Set(), acked: new Set(), failed: new Set(), unsafe: false, rangeUnsafe: false };
    this._blockAcks.set(blockNumber, state);
    return state;
  }

  // [TR] B1-11: tamamen okunup işlenmiş blok aralığı (tek bitişik aralık). Bu aralıkta kaydı olmayan blok
  //      "event yok" demektir (seen=0) ve checkpoint ilerletilirken güvenli sayılır; kayıt yalnız event/unsafe
  //      bloklarda tutulur. Bitişik/örtüşen aralıklar birleşir, ayrık gelen eskisinin yerini alır
  //      (kapsam dışı blok güvenli sayılmaz).
  // [EN] B1-11: the block interval that was fully read and processed (one contiguous interval). A block without a
  //      record inside it means "no events" (seen=0) and is safe when advancing the checkpoint; records are kept
  //      only for blocks with events or an unsafe flag. Adjacent/overlapping intervals merge, a disjoint one
  //      replaces the old one (a block outside the coverage is never treated as safe).
  _noteAckCoverage(fromBlock, toBlock) {
    const cover = this._ackCoverage;
    if (cover && fromBlock <= cover.to + 1 && toBlock >= cover.from - 1) {
      cover.from = Math.min(cover.from, fromBlock);
      cover.to = Math.max(cover.to, toBlock);
    } else {
      this._ackCoverage = { from: fromBlock, to: toBlock };
    }
  }

  _isBlockCoveredEmpty(blockNumber) {
    const cover = this._ackCoverage;
    return Boolean(cover) && blockNumber >= cover.from && blockNumber <= cover.to;
  }

  _seedAckStateForRange(fromBlock, toBlock) {
    for (let b = fromBlock; b <= toBlock; b += 1) {
      this._ensureBlockAckState(b);
    }
  }

  _markRangeUnsafe(fromBlock, toBlock) {
    for (let b = fromBlock; b <= toBlock; b += 1) {
      this._markBlockUnsafe(b);
    }
  }

  async _updateSafeCheckpointIfHigher(blockNumber) {
    const redis = getRedisClient();
    let advanced;
    if (typeof redis.eval === "function") {
      // [TR] B1-10: karşılaştır + iki anahtarı yaz TEK Lua'da (atomik); çoklu yazarda checkpoint geriye gitmez ve
      //      iki anahtar ayrışmaz. Dönüş 1: ilerletildi, 0: mevcut değer >= blockNumber.
      // [EN] B1-10: compare + write both keys in ONE Lua script (atomic); a checkpoint never moves backwards and
      //      the two keys cannot diverge.
      advanced = Number(await redis.eval(CHECKPOINT_ADVANCE_LUA, {
        keys: [LAST_SAFE_BLOCK_KEY, CHECKPOINT_KEY],
        arguments: [blockNumber.toString()],
      })) === 1;
    } else {
      // [TR] Yalnız eval'i olmayan istemci (birim test taklitleri) için eski get-compare-set yolu.
      const current = parseInt(await redis.get(LAST_SAFE_BLOCK_KEY) || await redis.get(CHECKPOINT_KEY) || "0");
      advanced = blockNumber > current;
      if (advanced) {
        await redis.set(LAST_SAFE_BLOCK_KEY, blockNumber.toString());
        await redis.set(CHECKPOINT_KEY, blockNumber.toString());
      }
    }

    if (advanced) {
      this._lastSafeCheckpointBlock = blockNumber;
      // [TR] Checkpoint geçilen bloklar artık kalıcı; bellekteki ack/unsafe kayıtları da temizlenir.
      // [EN] Blocks behind the checkpoint are durable now; drop their in-memory ack/unsafe records too.
      for (const block of [...this._blockAcks.keys()]) {
        if (block <= blockNumber) this._blockAcks.delete(block);
      }
    }
  }

  async _updateSeenBlockIfHigher(blockNumber) {
    if (blockNumber > this._lastSeenBlock) this._lastSeenBlock = blockNumber;
  }

  _resolveReplayStartBlock(savedBlock, currentBlock) {
    if (savedBlock !== null && savedBlock !== undefined) {
      const checkpoint = Number(savedBlock);

      if (!Number.isInteger(checkpoint) || checkpoint < 0) {
        throw new Error(`[Worker] Geçersiz checkpoint değeri: ${savedBlock}`);
      }
      return checkpoint + 1;
    }

    const configuredStartRaw = process.env.ARAF_DEPLOYMENT_BLOCK ?? process.env.WORKER_START_BLOCK;

    if (configuredStartRaw === undefined || configuredStartRaw === null || configuredStartRaw === "") {
      if (process.env.NODE_ENV === "production") {
        throw new Error("[Worker] Production için checkpoint veya ARAF_DEPLOYMENT_BLOCK/WORKER_START_BLOCK zorunludur.");
      }
      logger.warn("[Worker] Checkpoint bulunamadı ve başlangıç bloğu tanımlı değil. Varsayılan başlangıç: 0.");
      return 0;
    }

    const configuredStart = Number(configuredStartRaw);

    if (!Number.isInteger(configuredStart) || configuredStart < 0) {
      throw new Error(`[Worker] Geçersiz başlangıç bloğu: ${configuredStartRaw}.`);
    }
    if (configuredStart > currentBlock) {
      throw new Error(
        `[Worker] Başlangıç bloğu current block'tan büyük olamaz: start=${configuredStart} current=${currentBlock}`
      );
    }

    return configuredStart;
  }

  _getEventId(event) {
    return `${event?.transactionHash || "unknown_tx"}:${Number.isInteger(_logIndexOf(event)) ? _logIndexOf(event) : -1}`;
  }

  _trackLiveEventSeen(event) {
    const state = this._ensureBlockAckState(event.blockNumber);
    state.seen.add(this._getEventId(event));
  }

  _trackLiveEventAck(event) {
    const state = this._ensureBlockAckState(event.blockNumber);
    state.acked.add(this._getEventId(event));
  }

  _markBlockUnsafe(blockNumber, eventId = null) {
    const state = this._ensureBlockAckState(blockNumber);
    state.unsafe = true;
    if (eventId) {
      if (!state.failed) state.failed = new Set();
      state.failed.add(eventId);
    } else {
      state.rangeUnsafe = true;
    }
  }

  /**
   * [TR] DLQ re-drive başarılı olunca event ack'lenir ve blok, yalnızca bu event yüzünden unsafe ise
   *      tekrar güvenli sayılır (aksi halde checkpoint sonsuza dek o blokta takılırdı).
   * [EN] A successful DLQ re-drive acks the event and clears the block's unsafe flag when this event
   *      was the only reason for it (otherwise the checkpoint would stay stuck on that block forever).
   */
  _clearEventUnsafe(event) {
    const state = this._blockAcks.get(event?.blockNumber);
    if (!state) return;
    const eventId = this._getEventId(event);
    state.seen.add(eventId);
    state.acked.add(eventId);
    if (state.failed) state.failed.delete(eventId);
    if (!state.rangeUnsafe && (!state.failed || state.failed.size === 0)) {
      state.unsafe = false;
    }
  }

  _computeFinalizedUpTo(blockNumber) {
    if (!Number.isInteger(blockNumber)) return 0;
    return blockNumber - WORKER_FINALITY_DEPTH;
  }

  /**
   * [TR] Sıralama koruması (B20): mutable mirror'lar (itibar, fee/cooldown/policy config) için scope başına
   *      son uygulanan (blockNumber, logIndex) Redis'te tutulur; daha eski bir event (replay / DLQ re-drive /
   *      canlı-poll çakışması) yeni değeri ezemez. Model şemasına dokunmadan Redis kullanılır.
   *      Eşit konum (aynı event'in tekrarı) idempotent olarak yeniden uygulanır.
   * [EN] Ordering guard (B20): for mutable mirrors (reputation, fee/cooldown/policy config) the last applied
   *      (blockNumber, logIndex) per scope lives in Redis; an older event (replay / DLQ re-drive / live-poll
   *      overlap) cannot overwrite a newer value. Redis is used so the model schema stays untouched.
   *      An equal position (the same event again) is re-applied idempotently.
   */
  _eventOrderOf(event) {
    const block = Number(event?.blockNumber);
    if (!Number.isInteger(block) || block < 0) return null;
    const index = _logIndexOf(event);
    return { block, index: Number.isInteger(index) && index > 0 ? index : 0 };
  }

  async _isStaleOrderedEvent(scope, event) {
    const order = this._eventOrderOf(event);
    if (!order) return false;

    const raw = await getRedisClient().get(`${APPLIED_ORDER_KEY_PREFIX}${scope}`);
    if (raw === null || raw === undefined || raw === "") return false;

    const [appliedBlock, appliedIndex] = String(raw).split(":").map(Number);
    if (!Number.isInteger(appliedBlock) || !Number.isInteger(appliedIndex)) return false;

    const stale =
      order.block < appliedBlock || (order.block === appliedBlock && order.index < appliedIndex);
    if (stale) {
      logger.info(
        `[Worker] Eski event yok sayıldı (sıralama koruması): scope=${scope} ` +
        `event=${order.block}:${order.index} applied=${appliedBlock}:${appliedIndex}`
      );
    }
    return stale;
  }

  async _markOrderedEventApplied(scope, event) {
    const order = this._eventOrderOf(event);
    if (!order) return;
    await getRedisClient().set(`${APPLIED_ORDER_KEY_PREFIX}${scope}`, `${order.block}:${order.index}`);
  }

  _countIgnoredEvent(reason) {
    const key = String(reason || "unknown_reason");
    this._ignoredEventsByReason[key] = (this._ignoredEventsByReason[key] || 0) + 1;
  }

  async _advanceSafeCheckpointFromAcks(finalizedUpTo) {
    if (!Number.isInteger(finalizedUpTo) || finalizedUpTo <= this._lastSafeCheckpointBlock) return;

    let nextSafe = this._lastSafeCheckpointBlock;

    for (let block = this._lastSafeCheckpointBlock + 1; block <= finalizedUpTo; block += 1) {
      const state = this._blockAcks.get(block);
      if (!state) {
        if (this._isBlockCoveredEmpty(block)) {
          nextSafe = block;
          continue;
        }
        break;
      }
      if (state.unsafe || state.acked.size < state.seen.size) break;
      nextSafe = block;
    }

    if (nextSafe > this._lastSafeCheckpointBlock) {
      await this._updateSafeCheckpointIfHigher(nextSafe);
      for (const block of [...this._blockAcks.keys()]) {
        if (block <= nextSafe) this._blockAcks.delete(block);
      }
    }
  }

  async _reconnect() {
    if (this._reconnectPromise) return this._reconnectPromise;

    this._reconnectPromise = (async () => {
      this._setState("reconnecting", "provider error sonrası yeniden bağlanma");

      const oldProvider = this.provider;
      if (oldProvider) {
        // [TR] Önce referansı bırak: yok edilen soketin close olayı yeni reconnect tetiklemesin.
        // [EN] Drop the reference first so the destroyed socket's close event cannot trigger another reconnect.
        this.provider = null;
        try {
          oldProvider.removeAllListeners();
          if (oldProvider.destroy) await oldProvider.destroy();
        } catch { /* best-effort: eski provider temizliği */ }
        this.contract = null;
        this.vaultContract = null;
        this.rewardsContract = null;
        this._listenersAttached = false;
        this._livePollInProgress = false;
        this._blockTimestampCache.clear();
      }
      this._stopLiveTimer();
      // [TR] Eski epoch'tan dönen canlı tur imleci/durumu değiştirmesin.
      // [EN] A live tick returning from an older epoch must not touch the cursor or state.
      this._liveEpoch += 1;

      await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
      await this._connect();
      await this._replayMissedEvents();

      this._lastLivePolledBlock = this._lastSafeCheckpointBlock;
      this._lastBlockSeenAt = Date.now();
      if (this.contract) this._attachLiveListeners();
    })();

    try {
      await this._reconnectPromise;
    } finally {
      this._reconnectPromise = null;
    }
  }

  async _processEventWithRetry(event, attempt = 1) {
    try {
      await this._processEvent(event);
      this._retrySuccessCount += 1;
      return true;
    } catch (err) {
      logger.error(`[Worker] ${event.eventName} başarısız (deneme ${attempt}): ${redactRpcSecrets(err.message)}`);
      if (attempt < MAX_RETRIES) {
        await new Promise((r) => setTimeout(r, RETRY_DELAY_MS * attempt));
        return this._processEventWithRetry(event, attempt + 1);
      }

      this._retryFailureCount += 1;
      await this._addToDLQOrRequeueArchived(event, err.message);
      return false;
    }
  }

  async _processEventWithRetryNoDLQ(event, attempt = 1) {
    try {
      await this._processEvent(event);
      return { success: true };
    } catch (err) {
      if (attempt < MAX_RETRIES) {
        await new Promise((r) => setTimeout(r, RETRY_DELAY_MS * attempt));
        return this._processEventWithRetryNoDLQ(event, attempt + 1);
      }
      return { success: false, error: _safeDlqError(err.message) };
    }
  }

  /**
   * [TR] Başarısız event'i DLQ'ya yazar. Kayıt idempotencyKey (txHash:logIndex) ile tekildir: aynı poison
   *      event her replay'de yeniden eklenmez (eskiden DLQ kopyalarla dolup gerçek girdiler arşive itiliyordu).
   *      namedArgs, ethers v6 Result'ın isimli alanları own property olmadığı için event.fragment.inputs
   *      üzerinden kurulur. Yeni kayıt yazıldıysa true, zaten varsa false döner.
   * [EN] Writes a failed event to the DLQ. Entries are unique per idempotencyKey (txHash:logIndex) so a
   *      poison event is not re-appended on every replay. namedArgs are built from event.fragment.inputs
   *      because named fields of an ethers v6 Result are not own properties. Returns true when a new
   *      entry was written, false when one already existed.
   */
  async _addToDLQ(event, errorMsg) {
    const redis = getRedisClient();
    const nowIso = new Date().toISOString();
    const idempotencyKey = this._getEventId(event);

    // [TR] Tekil kontrol: canlı DLQ + arşiv + karantina indeks setlerine bakılır (liste taraması yok).
    // [EN] Uniqueness check against the live-DLQ + archive + quarantine index sets (no list scan).
    for (const set of [DLQ_LIVE_KEYS_SET, DLQ_ARCHIVE_KEYS_SET, DLQ_QUARANTINE_KEYS_SET]) {
      if (await redis.sIsMember(set, idempotencyKey)) {
        logger.debug(`[Worker] DLQ kaydı zaten var (${set}), tekrar eklenmedi: ${idempotencyKey}`);
        return false;
      }
    }

    const entry = JSON.stringify({
      eventName: event.eventName,
      txHash: event.transactionHash,
      logIndex: _logIndexOf(event) ?? null,
      idempotencyKey,
      blockNumber: event.blockNumber,
      namedArgs: _namedArgsFromEvent(event),
      args: _positionalArgsFromEvent(event),
      attempt: 0,
      next_retry_at: nowIso,
      first_seen_at: nowIso,
      last_error: _safeDlqError(errorMsg),
    });

    // [TR] B1-09: sıra rPush -> sAdd. Hangi komut ya da süreç çökmesi olursa olsun olay kaybolmaz ve anahtar
    //      kuyruksuz set'te kalmaz (kalsa sonraki her çağrı sIsMember ile atlanır, blok sonsuza dek unsafe kalırdı).
    //      En kötü durum yinelenen girdi: re-drive idempotent (dlqProcessor B4-05), ilk başarıda sRem anahtarı siler.
    // [EN] B1-09: order is rPush -> sAdd. Whatever command or process fails, the event is never lost and a key is
    //      never left in the set without a queue entry (that would make every later call skip via sIsMember and
    //      freeze the block as unsafe forever). Worst case is a duplicate entry: re-drive is idempotent
    //      (dlqProcessor B4-05) and the first success removes the key.
    await redis.rPush(DLQ_KEY, entry);
    await redis.sAdd(DLQ_LIVE_KEYS_SET, idempotencyKey);
    return true;
  }

  /**
   * [TR] B1-03: Event arşiv indeksinde ise (DLQ taşmasında arşive atılmış, artık re-drive edilmiyor) ve yeniden
   *      başarısız olduysa sessizce atlanmaz: arşiv anahtarı indeksten çıkarılıp event DLQ'ya geri alınır ve alarm
   *      üretilir. Böylece MAX_REDRIVE_ATTEMPTS sonunda karantinaya (acked-poison) gidebilir; checkpoint sonsuza
   *      dek takılı kalmaz. DLQ üst sınırı dlqProcessor.archiveOverflow ile korunur. Canlı DLQ ya da karantinada
   *      olan event için davranış değişmez (zaten kuyrukta / ack'li).
   * [EN] B1-03: if the failed event sits in the archive index (pushed out on DLQ overflow, no longer re-driven)
   *      it is not silently dropped: the archive key is removed from the index, the event goes back to the DLQ
   *      and an alarm is logged, so it can reach quarantine after MAX_REDRIVE_ATTEMPTS and the checkpoint is not
   *      frozen forever. The DLQ cap stays enforced by dlqProcessor.archiveOverflow.
   */
  async _addToDLQOrRequeueArchived(event, errorMsg) {
    const added = await this._addToDLQ(event, errorMsg);
    if (added) return true;

    const redis = getRedisClient();
    const idempotencyKey = this._getEventId(event);
    const archived = await redis.sIsMember(DLQ_ARCHIVE_KEYS_SET, idempotencyKey);
    if (!archived) return false;
    if ((await redis.sIsMember(DLQ_LIVE_KEYS_SET, idempotencyKey)) || (await redis.sIsMember(DLQ_QUARANTINE_KEYS_SET, idempotencyKey))) {
      return false;
    }

    await redis.sRem(DLQ_ARCHIVE_KEYS_SET, idempotencyKey);
    const requeued = await this._addToDLQ(event, errorMsg);
    this._archivedRequeueCount += 1;
    logger.error(
      `[Worker][ALARM] Arşivlenmiş event yeniden başarısız; DLQ'ya geri alındı: ${event.eventName} ` +
      `key=${idempotencyKey} block=${event.blockNumber} toplam_geri_alinan=${this._archivedRequeueCount}`
    );
    return requeued;
  }

  async _isQuarantined(event) {
    return Boolean(await getRedisClient().sIsMember(DLQ_QUARANTINE_KEYS_SET, this._getEventId(event)));
  }

  /**
   * [TR] MAX_REDRIVE_ATTEMPTS aşılan girdi karantinaya alındığında çağrılır: event "acked-poison" sayılır,
   *      bloğun unsafe bayrağı kalkar ve checkpoint ilerleyebilir. Alarm: logger.error + sayaç (diagnostics).
   * [EN] Called when an entry exceeds MAX_REDRIVE_ATTEMPTS and is quarantined: the event becomes "acked-poison",
   *      the block's unsafe flag clears and the checkpoint may advance. Alarm: logger.error + counter.
   */
  markEventQuarantined(entry) {
    const event = this.buildSyntheticEventFromDLQEntry(entry);
    this._quarantinedCount += 1;
    this._clearEventUnsafe(event);
    logger.error(
      `[Worker][ALARM] Event karantinaya alındı (acked-poison): ${entry.eventName} key=${this._getEventId(event)} ` +
      `block=${entry.blockNumber} toplam_karantina=${this._quarantinedCount}`
    );
  }

  /**
   * [TR] DLQ kaydını sentetik event'e çevirip (buildSyntheticEventFromDLQEntry) işler. Eskiden yalnız
   *      `entry.namedArgs || {}` kullanılıyordu; namedArgs boş olduğu için handler'lar boş args ile çalışıyordu.
   *      Başarıda ack kaydı/unsafe bayrağı temizlenir, başarısızlıkta blok unsafe kalır.
   * [EN] Re-drives a DLQ entry through the synthetic-event builder. Success clears the ack/unsafe record,
   *      failure keeps the block unsafe.
   */
  async reDriveEvent(entry) {
    const event = this.buildSyntheticEventFromDLQEntry(entry);

    const result = await this._processEventWithRetryNoDLQ(event);
    if (result.success) {
      this._clearEventUnsafe(event);
    } else {
      this._markBlockUnsafe(event.blockNumber, this._getEventId(event));
    }
    return result;
  }

  async _fetchTradeFromChain(tradeId) {
    return this.contract.getTrade(tradeId);
  }

  async _fetchOrderFromChain(orderId) {
    return this.contract.getOrder(orderId);
  }

  async _fetchReputationFromChain(wallet) {
    return this.contract.getReputation(wallet);
  }

  async _fetchTerminalResolutionType(tradeId) {
    if (!this.contract?.getRewardableTrade) return null;
    // [TR] B13: okuma hatası YUTULMAZ. Eskiden null dönüp trade kalıcı "UNKNOWN" yazılıyordu; artık handler
    //      throw eder ve event standart retry/DLQ akışına girer.
    // [EN] B13: read errors are NOT swallowed. Previously null was returned and the trade was permanently
    //      written as "UNKNOWN"; now the handler throws and the event goes through the retry/DLQ flow.
    const view = await this.contract.getRewardableTrade(tradeId);
    return TERMINAL_OUTCOME_TO_RESOLUTION[_toNum(view?.outcome ?? view?.[9])] || null;
  }

  async _upsertOrderMirror(orderData, opts = {}) {
    const orderId = _toIdentityString(orderData.id);
    const payload = {
      ...escrowScopeFields(),
      onchain_order_id: orderId,
      owner_address: orderData.owner.toLowerCase(),
      side: _normalizeSide(orderData.side),
      status: _normalizeOrderState(orderData.state),
      tier: _toNum(orderData.tier),
      token_address: orderData.tokenAddress.toLowerCase(),
      // [TR] Dotted path: nested obje fiat_currency/exchange_rate enrichment'ını her fill/iptalde silerdi.
      // [EN] Dotted path: a nested object would wipe fiat_currency/exchange_rate on every fill/cancel.
      "market.crypto_asset": _inferCryptoAssetFromToken(orderData.tokenAddress),
      amounts: {
        total_amount: _toStr(orderData.totalAmount),
        total_amount_num: _toSafeNum(orderData.totalAmount),
        remaining_amount: _toStr(orderData.remainingAmount),
        remaining_amount_num: _toSafeNum(orderData.remainingAmount),
        min_fill_amount: _toStr(orderData.minFillAmount),
        min_fill_amount_num: _toSafeNum(orderData.minFillAmount),
      },
      reserves: {
        remaining_maker_bond_reserve: _toStr(orderData.remainingMakerBondReserve),
        remaining_maker_bond_reserve_num: _toSafeNum(orderData.remainingMakerBondReserve),
        remaining_taker_bond_reserve: _toStr(orderData.remainingTakerBondReserve),
        remaining_taker_bond_reserve_num: _toSafeNum(orderData.remainingTakerBondReserve),
      },
      fee_snapshot: {
        taker_fee_bps: _toNum(orderData.takerFeeBpsSnapshot),
        maker_fee_bps: _toNum(orderData.makerFeeBpsSnapshot),
      },
      payment_risk_level: _normalizePaymentRiskLevel(orderData.paymentRiskLevel),
      refs: {
        order_ref: (_toStr(orderData.orderRef) || "").toLowerCase(),
      },
      "timers.created_at_onchain": opts.createdAt || undefined,
      "timers.last_filled_at": opts.lastFilledAt || undefined,
      "timers.canceled_at": opts.canceledAt || undefined,
    };

    Object.keys(payload).forEach((key) => payload[key] === undefined && delete payload[key]);

    const orderDoc = await Order.findOneAndUpdate(
      _buildIdentityLookup("onchain_order_id", orderId),
      {
        $set: payload,
        $setOnInsert: {
          stats: {
            child_trade_count: 0,
            active_child_trade_count: 0,
            resolved_child_trade_count: 0,
            canceled_child_trade_count: 0,
            burned_child_trade_count: 0,
            total_filled_amount: "0",
            total_filled_amount_num: 0,
          },
        },
      },
      {
        upsert: true,
        returnDocument: 'after',
        session: opts.session,
        setDefaultsOnInsert: true,
      }
    );

    return this._applyPendingMarketMeta(orderDoc, opts.session);
  }

  /**
   * [TR] Maker'ın POST /orders/market-meta ile bıraktığı kur/fiat niyetini, order mirror
   *      oluştuğunda ve sahibi eşleştiğinde uygular (set-once). Güncel market bilgisini döndürür.
   * [EN] Applies the maker's pending fiat/rate intent once the order mirror exists and the
   *      owner matches (set-once). Returns the effective market enrichment.
   */
  async _applyPendingMarketMeta(orderDoc, session) {
    const currentMarket = orderDoc?.market || null;
    if (!orderDoc?.refs?.order_ref || Number(currentMarket?.exchange_rate) > 0) return currentMarket;

    const owner = String(orderDoc.owner_address || "").toLowerCase();
    let intent;
    try {
      intent = await readPendingMarketMeta(orderDoc.refs.order_ref, owner);
    } catch (err) {
      logger.warn(`[Worker] market meta niyeti okunamadı: ${err.message}`);
      return currentMarket;
    }
    if (!intent || intent.owner !== owner) return currentMarket;

    await Order.updateOne(
      { ..._buildIdentityLookup("onchain_order_id", orderDoc.onchain_order_id), "market.exchange_rate": null },
      { $set: { "market.fiat_currency": intent.fiat_currency, "market.exchange_rate": intent.exchange_rate } },
      { session }
    );
    return { ...(currentMarket || {}), fiat_currency: intent.fiat_currency, exchange_rate: intent.exchange_rate };
  }

  async _upsertTradeMirror(tradeData, opts = {}) {
    const tradeId = _toIdentityString(tradeData.id);
    const parentOrderId = _toIdentityString(tradeData.parentOrderId, { allowZero: true });
    const parentOrder =
      opts.parentOrder || (parentOrderId !== "0" ? await this._fetchOrderFromChain(parentOrderId) : null);

    const tradeOrigin = parentOrderId !== "0" ? "ORDER_CHILD" : "DIRECT_ESCROW";
    const parentOrderSide = parentOrder ? _normalizeSide(parentOrder.side) : null;
    const orderRef = parentOrder ? _toStr(parentOrder.orderRef).toLowerCase() : null;

    // [TR] Tüm nested alanlar dotted path ile set edilir. Nested obje ile $set yapmak;
    //      replay/yeniden işleme sırasında şifreli dekontu (evidence.receipt_*), decay
    //      muhasebesini (financials.total_decayed / decay_tx_hashes) ve fiat/kur
    //      zenginleştirmesini sessizce silerdi.
    // [EN] All nested fields use dotted paths. A nested-object $set would silently wipe the
    //      encrypted receipt, decay accounting and fiat/rate enrichment on replay.
    const setPayload = {
      ...escrowScopeFields(),
      onchain_escrow_id: tradeId,
      parent_order_id: parentOrderId === "0" ? null : parentOrderId,
      trade_origin: tradeOrigin,
      parent_order_side: parentOrderSide,
      maker_address: tradeData.maker.toLowerCase(),
      taker_address:
        tradeData.taker && tradeData.taker !== ethers.ZeroAddress
          ? tradeData.taker.toLowerCase()
          : null,
      token_address: tradeData.tokenAddress.toLowerCase(),
      "canonical_refs.order_ref": orderRef,
      "fee_snapshot.taker_fee_bps": _toNum(tradeData.takerFeeBpsSnapshot),
      "fee_snapshot.maker_fee_bps": _toNum(tradeData.makerFeeBpsSnapshot),
      payment_risk_level_snapshot: _normalizePaymentRiskLevel(tradeData.paymentRiskLevelSnapshot),
      "financials.crypto_amount": _toStr(tradeData.cryptoAmount),
      "financials.crypto_amount_num": _toSafeNum(tradeData.cryptoAmount),
      "financials.maker_bond": _toStr(tradeData.makerBond),
      "financials.maker_bond_num": _toSafeNum(tradeData.makerBond),
      "financials.taker_bond": _toStr(tradeData.takerBond),
      "financials.taker_bond_num": _toSafeNum(tradeData.takerBond),
      "financials.crypto_asset": _inferCryptoAssetFromToken(tradeData.tokenAddress),
      tier: _toNum(tradeData.tier),
      // [TR] B5: status burada $set EDİLMEZ. Insert'te $setOnInsert, güncellemede geriye gitmeyen koşullu
      //      ilerletme (_advanceTradeStatus) kullanılır; getTrade (head) eski/lag'li bir RPC'den geri kalırsa
      //      mirror'daki daha ileri durum ezilmez.
      // [EN] B5: status is NOT $set here. Insert uses $setOnInsert, updates use a monotonic conditional advance
      //      (_advanceTradeStatus) so a lagging RPC cannot overwrite a further-along mirror state.
      pinged_by_taker: Boolean(tradeData.pingedByTaker),
      challenge_pinged_by_maker: Boolean(tradeData.challengePingedByMaker),
    };

    if (opts.listingRef) setPayload["canonical_refs.listing_ref"] = opts.listingRef;
    // [TR] Dekont hash'i kontrat storage'ında tutulmaz; PaymentReported event'inden aynalanır.
    // [EN] The receipt hash is not in contract storage; it is mirrored from the PaymentReported event.

    // [TR] Parent order'daki maker kur/fiat bilgisi (UI enrichment) child trade'e fill anında kopyalanır.
    // [EN] Copy the maker's fiat/rate enrichment from the parent order into the child trade at fill time.
    const marketMeta = opts.marketMeta || null;
    if (marketMeta?.fiat_currency && Number(marketMeta?.exchange_rate) > 0) {
      setPayload["financials.fiat_currency"] = marketMeta.fiat_currency;
      setPayload["financials.exchange_rate"] = Number(marketMeta.exchange_rate);
      const fiatAmount = _computeFiatAmount(tradeData.cryptoAmount, tradeData.tokenAddress, marketMeta.exchange_rate);
      if (fiatAmount !== null) setPayload["financials.fiat_amount"] = fiatAmount;
    }

    _setIfDefined(setPayload, "timers.created_at_onchain", opts.createdAt);
    _setIfDefined(setPayload, "timers.resolved_at", opts.resolvedAt);

    const lockedAt = _toDateOrNull(tradeData.lockedAt);
    const paidAt = _toDateOrNull(tradeData.paidAt);
    const challengedAt = _toDateOrNull(tradeData.challengedAt);
    const pingedAt = _toDateOrNull(tradeData.pingedAt);
    const challengePingedAt = _toDateOrNull(tradeData.challengePingedAt);

    if (lockedAt) setPayload["timers.locked_at"] = lockedAt;
    if (paidAt) setPayload["timers.paid_at"] = paidAt;
    if (challengedAt) setPayload["timers.challenged_at"] = challengedAt;
    if (pingedAt) setPayload["timers.pinged_at"] = pingedAt;
    if (challengePingedAt) setPayload["timers.challenge_pinged_at"] = challengePingedAt;

    if (opts.fillAmount !== undefined) {
      setPayload["fill_metadata.fill_amount"] = _toStr(opts.fillAmount);
      setPayload["fill_metadata.fill_amount_num"] = _toSafeNum(opts.fillAmount);
      setPayload["fill_metadata.filler_address"] = opts.filler?.toLowerCase() || null;
      setPayload["fill_metadata.remaining_amount_after_fill"] = _toStr(opts.remainingAmountAfterFill ?? 0);
      setPayload["fill_metadata.remaining_amount_after_fill_num"] = _toSafeNum(opts.remainingAmountAfterFill ?? 0);
    }

    const nextStatus = _normalizeTradeState(tradeData.state);

    const result = await Trade.findOneAndUpdate(
      _buildIdentityLookup("onchain_escrow_id", tradeId),
      { $set: setPayload, $setOnInsert: { status: nextStatus } },
      {
        upsert: true,
        returnDocument: 'after',
        includeResultMetadata: true,
        session: opts.session,
        setDefaultsOnInsert: true,
      }
    );

    const inserted =
      result?.lastErrorObject?.upserted !== undefined ||
      result?.lastErrorObject?.updatedExisting === false;

    if (!inserted) {
      await this._advanceTradeStatus(tradeId, nextStatus, opts.session);
    }

    return {
      inserted,
      doc: result?.value || null,
    };
  }

  /**
   * [TR] Trade status'unu yalnız ileri (ya da aynı) yönde ve terminal olmayan bir durumdan ilerletir.
   *      Terminal durum (RESOLVED/CANCELED/BURNED) asla değiştirilmez; geriye gidiş (_isTradeStateRegression)
   *      engellenir.
   * [EN] Advances trade status only forward and only from a non-terminal state. Terminal states are never
   *      changed; regressions (_isTradeStateRegression) are blocked.
   */
  async _advanceTradeStatus(tradeId, nextStatus, session) {
    if (!Object.prototype.hasOwnProperty.call(TRADE_STATE_ORDER, nextStatus)) return;
    const advanceFrom = Object.keys(TRADE_STATE_ORDER).filter(
      (state) =>
        state !== nextStatus &&
        !TERMINAL_TRADE_STATES.has(state) &&
        !_isTradeStateRegression(state, nextStatus)
    );
    if (advanceFrom.length === 0) return;

    await Trade.updateOne(
      {
        ..._buildIdentityLookup("onchain_escrow_id", tradeId),
        status: { $in: advanceFrom },
      },
      { $set: { status: nextStatus } },
      { session }
    );
  }

  async _incrementOrderFillStatsAtomically(orderId, fillAmount, session) {
    if (!orderId) return;

    const fillAmountStr = _toStr(fillAmount);
    const fillAmountNum = _toSafeNum(fillAmount);

    await Order.updateOne(
      _buildIdentityLookup("onchain_order_id", orderId),
      [
        {
          $set: {
            "stats.child_trade_count": {
              $add: [{ $ifNull: ["$stats.child_trade_count", 0] }, 1],
            },
            "stats.active_child_trade_count": {
              $add: [{ $ifNull: ["$stats.active_child_trade_count", 0] }, 1],
            },
            "stats.resolved_child_trade_count": {
              $ifNull: ["$stats.resolved_child_trade_count", 0],
            },
            "stats.canceled_child_trade_count": {
              $ifNull: ["$stats.canceled_child_trade_count", 0],
            },
            "stats.burned_child_trade_count": {
              $ifNull: ["$stats.burned_child_trade_count", 0],
            },
            "stats.total_filled_amount": {
              $toString: {
                $add: [
                  { $toDecimal: { $ifNull: ["$stats.total_filled_amount", "0"] } },
                  { $toDecimal: fillAmountStr },
                ],
              },
            },
            "stats.total_filled_amount_num": fillAmountNum === null
              ? { $ifNull: ["$stats.total_filled_amount_num", null] }
              : { $add: [{ $ifNull: ["$stats.total_filled_amount_num", 0] }, fillAmountNum] },
          },
        },
      ],
      // [TR] Mongoose 9 pipeline güncellemelerini yalnız bu seçenekle kabul eder.
      { session, updatePipeline: true }
    );
  }

  async _processEvent(event) {
    if (!event || typeof event !== "object") {
      this._countIgnoredEvent("malformed_event_object");
      return;
    }
    if (!event.eventName) {
      this._countIgnoredEvent("missing_event_name");
      return;
    }
    if (!event.args || typeof event.args !== "object") {
      this._countIgnoredEvent("malformed_event_args");
      return;
    }
    const handlers = {
      WalletRegistered: this._onWalletRegistered.bind(this),
      PaymentReported: this._onPaymentReported.bind(this),
      EscrowReleased: this._onEscrowReleased.bind(this),
      DisputeOpened: this._onDisputeOpened.bind(this),
      CancelProposed: this._onCancelProposed.bind(this),
      CancelRevoked: this._onCancelRevoked.bind(this),
      EscrowCanceled: this._onEscrowCanceled.bind(this),
      PaymentWindowExpired: this._onPaymentWindowExpired.bind(this),
      MakerPinged: this._onMakerPinged.bind(this),
      ReputationUpdated: this._onReputationUpdated.bind(this),
      BleedingDecayed: this._onBleedingDecayed.bind(this),
      EscrowBurned: this._onEscrowBurned.bind(this),
      SettlementProposed: this._onSettlementProposed.bind(this),
      SettlementRejected: this._onSettlementRejected.bind(this),
      SettlementWithdrawn: this._onSettlementWithdrawn.bind(this),
      SettlementExpired: this._onSettlementExpired.bind(this),
      SettlementFinalized: this._onSettlementFinalized.bind(this),
      OrderCreated: this._onOrderCreated.bind(this),
      OrderFilled: this._onOrderFilled.bind(this),
      OrderCanceled: this._onOrderCanceled.bind(this),
      FeeConfigUpdated: this._onFeeConfigUpdated.bind(this),
      CooldownConfigUpdated: this._onCooldownConfigUpdated.bind(this),
      ReputationPolicyUpdated: this._onReputationPolicyUpdated.bind(this),
      ReputationTierThresholdsUpdated: this._onReputationTierThresholdsUpdated.bind(this),
      TokenConfigUpdated: this._onTokenConfigUpdated.bind(this),
      TokenLimitsUpdated: this._onTokenLimitsUpdated.bind(this),
      ProtocolRevenueSent: this._onProtocolRevenueSent.bind(this),
      TreasuryUpdated: this._onTreasuryUpdated.bind(this),
      EscrowRevenueReceived: this._onEscrowRevenueReceived.bind(this),
      ExternalRewardFunded: this._onExternalRewardFunded.bind(this),
      ProductRewardFunded: this._onProductRewardFunded.bind(this),
      EpochRewardAllocated: this._onEpochRewardAllocated.bind(this),
      TradeOutcomeRecorded: this._onTradeOutcomeRecorded.bind(this),
      RewardClaimed: this._onRewardClaimed.bind(this),
      EpochTokenFinalizedEvent: this._onEpochTokenFinalized.bind(this),
      EpochDustRolledOver: this._onEpochDustRolledOver.bind(this),
    };

    const handler = handlers[event.eventName];
    if (handler) {
      await handler(event);
      return;
    }
    this._countIgnoredEvent(`unknown_event:${event.eventName}`);
  }

  async runReconciliationReport({ limit = 100 } = {}) {
    const max = Math.max(1, Number(limit) || 100);
    const terminalStatuses = [...TERMINAL_TRADE_STATES];

    // [TR] B22: resolved_at'i eksik terminal trade'ler DOĞRUDAN sorgulanır. Eskiden sıralamasız limit(100)
    //      terminal trade çekilip yalnız o örneklemde eksik aranıyordu; eski/yeni sorunlu kayıtlar kaçabiliyordu.
    // [EN] B22: terminal trades missing resolved_at are queried DIRECTLY. Previously an unsorted limit(100) sample
    //      of terminal trades was fetched and only that sample was checked, so problem rows could be missed.
    const missingFilter = { ...escrowScopeFilter(), status: { $in: terminalStatuses }, "timers.resolved_at": null };
    const missingTerminalTimestamp = await Trade.find(missingFilter)
      .select("onchain_escrow_id status timers.resolved_at")
      .sort({ _id: -1 })
      .limit(max)
      .lean();

    let missingTerminalCount = missingTerminalTimestamp.length;
    try {
      missingTerminalCount = Math.max(missingTerminalCount, Number(await Trade.countDocuments(missingFilter)) || 0);
    } catch {
      // [TR] Sayım başarısızsa örneklem uzunluğu kullanılır.
      // [EN] If counting fails the sample length is used.
    }

    // [TR] Tekrar projeksiyonu kontrolü son terminal trade'lerin en yeni örnekleminde yapılır.
    // [EN] The duplicate-projection check runs on the newest sample of terminal trades.
    const terminalTrades = await Trade.find({ ...escrowScopeFilter(), status: { $in: terminalStatuses } })
      .select("onchain_escrow_id status timers.resolved_at")
      .sort({ _id: -1 })
      .limit(max)
      .lean();
    const seenByEscrowId = new Map();
    for (const t of terminalTrades) {
      const key = String(t.onchain_escrow_id || "").trim();
      if (key) seenByEscrowId.set(key, (seenByEscrowId.get(key) || 0) + 1);
    }

    const duplicateProjection = [...seenByEscrowId.entries()]
      .filter(([, count]) => count > 1)
      .map(([onchain_escrow_id, count]) => ({ onchain_escrow_id, count }));

    const unsafeAckBlocks = [...(this._blockAcks?.entries?.() || [])]
      .filter(([, state]) => Boolean(state?.unsafe))
      .map(([block]) => Number(block));

    let dlqPending;
    try {
      const redis = getRedisClient();
      dlqPending = Number(await redis.lLen(DLQ_KEY));
      if (!Number.isFinite(dlqPending)) dlqPending = null;
    } catch {
      dlqPending = null;
    }

    const ignoredHistogram = { ...(this._ignoredEventsByReason || {}) };
    const ignoredTotal = Object.values(ignoredHistogram).reduce((a, b) => a + Number(b || 0), 0);

    // [TR] Backfill'de kanıtlanamadığı için snapshot'sız kalan PAID/CHALLENGED trade'ler.
    // [EN] PAID/CHALLENGED trades left without a snapshot because the backfill could not prove the profile unchanged.
    let snapshotMissingCount;
    try {
      snapshotMissingCount = Number(await Trade.countDocuments({
        ...escrowScopeFilter(),
        status: { $in: ["PAID", "CHALLENGED"] },
        "payout_snapshot.captured_at": null,
        "payout_snapshot.is_complete": false,
      })) || 0;
    } catch (err) {
      // [TR] Sayılamadıysa 0 değil null: "sorun yok" ile "bilinmiyor" ayrılır.
      // [EN] Unknown is null, not 0, so a failed count never reads as "no drift".
      logger.warn(`[Worker] reconciliation snapshot sayımı başarısız: ${err.message}`);
      snapshotMissingCount = null;
    }

    const categories = {
      snapshot_missing_after_backfill: snapshotMissingCount,
      terminal_trade_drift: missingTerminalCount,
      duplicate_projection: duplicateProjection.length,
      missing_terminal_timestamp: missingTerminalCount,
      dlq_pending: Number(dlqPending || 0),
      unsafe_ack_block: unsafeAckBlocks.length,
      ignored_event_total: ignoredTotal,
    };

    const report = {
      success: true,
      checkedAt: new Date().toISOString(),
      scanned: terminalTrades.length,
      categories,
      unsafeAckBlocks,
      ignoredEventReasonHistogram: ignoredHistogram,
      duplicateProjectionSample: duplicateProjection.slice(0, 20),
      missingTerminalTimestampSample: missingTerminalTimestamp.slice(0, 20).map((t) => ({
        onchain_escrow_id: t.onchain_escrow_id,
        status: t.status,
      })),
      dlqPending,
      driftCount:
        categories.terminal_trade_drift + categories.duplicate_projection + categories.snapshot_missing_after_backfill,
    };

    this._reconciliation = { lastRunAt: report.checkedAt, lastReport: report };
    return report;
  }

  async _onWalletRegistered(event) {
    const { wallet } = event.args;
    const registeredAt = await this._getEventDate(event, event.args?.timestamp);

    await User.findOneAndUpdate(
      { wallet_address: wallet.toLowerCase() },
      {
        $setOnInsert: { wallet_address: wallet.toLowerCase() },
        $set: { last_onchain_sync_at: registeredAt },
      },
      { upsert: true }
    );
  }

  async _onOrderCreated(event) {
    const { orderId } = event.args;
    const createdAt = await this._getEventDate(event);
    const orderData = await this._fetchOrderFromChain(orderId);
    await this._upsertOrderMirror(orderData, { createdAt });
  }

  async _onOrderFilled(event) {
    // childListingRef is the contract ABI field name; backend treats it as a child-trade trace ref, not a V3 Listing primitive.
    const { orderId, tradeId, filler, fillAmount, remainingAmount, childListingRef } = event.args;
    const fillEventAt = await this._getEventDate(event);

    const session = await mongoose.startSession();
    session.startTransaction();

    try {
      const [orderData, tradeData] = await Promise.all([
        this._fetchOrderFromChain(orderId),
        this._fetchTradeFromChain(tradeId),
      ]);

      const marketMeta = await this._upsertOrderMirror(orderData, {
        lastFilledAt: fillEventAt,
        session,
      });

      const tradeUpsert = await this._upsertTradeMirror(tradeData, {
        parentOrder: orderData,
        marketMeta,
        createdAt: fillEventAt,
        listingRef: childListingRef ? _toStr(childListingRef).toLowerCase() : null,
        fillAmount,
        filler,
        remainingAmountAfterFill: remainingAmount,
        session,
      });

      // [TR] V3 child trade LOCKED snapshot'i artık OrderFilled akışında da capture edilir.
      //      Böylece EscrowLocked event'i gelmese bile mirror LOCKED + payout snapshot
      //      alanları eksiksiz oluşur.
      // [EN] Capture LOCKED snapshot directly in OrderFilled flow for V3-native child trades.
      await this._captureLockedTradeSnapshot({
        tradeId: _toIdentityString(tradeId),
        lockedAt: _toDateOrNull(tradeData.lockedAt) || fillEventAt,
        makerAddress: tradeUpsert?.doc?.maker_address || tradeData.maker?.toLowerCase?.() || null,
        takerAddress:
          tradeUpsert?.doc?.taker_address ||
          (tradeData.taker && tradeData.taker !== ethers.ZeroAddress
            ? tradeData.taker.toLowerCase()
            : null),
        // [TR] Backfill: mirror ilk kez PAID/CHALLENGED görüldüyse (OrderFilled geç işlendi) snapshot yalnız
        //      profilin kilitten sonra değişmediği KANITLANIRSA alınır.
        // [EN] Backfill: if the mirror is first seen PAID/CHALLENGED, snapshot only when provably unchanged since lock.
        advancedStatus: this._resolveAdvancedSnapshotStatus(
          _normalizeTradeState(tradeData.state),
          _toDateOrNull(tradeData.lockedAt) || fillEventAt
        ),
        session,
      });

      if (tradeUpsert.inserted) {
        await this._incrementOrderFillStatsAtomically(
          _toIdentityString(orderId),
          fillAmount,
          session
        );
      }

      await session.commitTransaction();
    } catch (err) {
      await session.abortTransaction();
      throw err;
    } finally {
      await session.endSession();
    }
  }

  async _onOrderCanceled(event) {
    const { orderId } = event.args;
    const canceledAt = await this._getEventDate(event);
    const orderData = await this._fetchOrderFromChain(orderId);
    await this._upsertOrderMirror(orderData, { canceledAt });
  }

  // [TR] Kanıt şartı: durum PAID/CHALLENGED ise ya da LOCKED ama mirror zincirdeki kilitten belirgin süre
  //      sonra oluşuyorsa (geç işleme). Canlı akışta (OrderFilled hemen işlenir) null döner.
  // [EN] Proof requirement: state PAID/CHALLENGED, or LOCKED but the mirror is created well after the lock.
  _resolveAdvancedSnapshotStatus(state, lockedAt, now = Date.now()) {
    if (state === "PAID" || state === "CHALLENGED") return state;
    if (state === "LOCKED" && lockedAt && now - lockedAt.getTime() > LATE_MIRROR_THRESHOLD_MS) return "LOCKED";
    return null;
  }

  async _captureLockedTradeSnapshot({
    tradeId,
    lockedAt,
    makerAddress,
    takerAddress,
    advancedStatus = null,
    session,
  }) {
    const tradeIdNum = _toIdentityString(tradeId);
    if (!tradeIdNum) return;

    const normalizedMaker = makerAddress?.toLowerCase?.() || null;
    const normalizedTaker = takerAddress?.toLowerCase?.() || null;

    const [makerUser, takerUser] = await Promise.all([
      normalizedMaker
        ? User.findOne({ wallet_address: normalizedMaker })
            .select(
              "payout_profile bankChangeCount7d bankChangeCount30d lastBankChangeAt " +
              "reputation_cache reputation_breakdown is_banned banned_until consecutive_bans"
            )
            .lean()
        : null,
      normalizedTaker
        ? User.findOne({ wallet_address: normalizedTaker })
            .select(
              "payout_profile bankChangeCount7d bankChangeCount30d lastBankChangeAt " +
              "reputation_cache reputation_breakdown is_banned banned_until consecutive_bans"
            )
            .lean()
        : null,
    ]);

    const makerProfile = makerUser?.payout_profile || null;
    const takerProfile = takerUser?.payout_profile || null;

    // [TR] B1-01: kontrol canlı yolda da HER ZAMAN çalışır (advancedStatus null olsa bile).
    // [TR] İLKE: işlem sırasında değişmiş bilgi ASLA snapshot'a girmez. Kilit anı geçmişse (PAID/CHALLENGED)
    //      snapshot ancak iki tarafın profili de kilit anından ÖNCE son değiştiyse (sıkı <) alınır. Zaman
    //      damgası yoksa ya da kilitten sonra/aynı anda ise kanıt yoktur: snapshot alınmaz, eksik işaretlenir
    //      ve reconciliation raporuna düşer.
    // [EN] PRINCIPLE: info changed during the trade NEVER enters the snapshot. Past the lock (PAID/CHALLENGED),
    //      capture only if both profiles last changed strictly before the lock; otherwise leave it missing.
    {
      const unchangedSinceLock = (user) => {
        const profile = user?.payout_profile;
        // [TR] Profil yoksa snapshot'a girecek bilgi de yoktur (canlı yolda eksik snapshot olarak yazılır).
        if (!user || !profile) return !advancedStatus;
        const stamps = [profile.updated_at, profile.fingerprint?.last_changed_at, user.lastBankChangeAt]
          .filter(Boolean)
          .map((d) => new Date(d).getTime());
        const hasData = Boolean(profile.payout_details_enc || profile.fingerprint?.hash || profile.rail);
        // [TR] Backfill'de damgasız dolu profil kanıtsızdır. Canlı yolda damga yoksa (eski profil) değişiklik
        //      kanıtı da yoktur: PATCH her zaman updated_at yazar; damga varsa aşağıda sıkı < ile denetlenir.
        if (advancedStatus && hasData && !profile.updated_at) return false;
        // [TR] Güvenlik payı canlı yolda da uygulanır: updated_at sunucu saati, lockedAt zincir blok zamanıdır;
        //      saat sapmasında kilitten sonraki değişim "önce" görünmesin. Damga < lockedAt - PAY olmalı.
        const limit = lockedAt.getTime() - PROFILE_PROOF_SAFETY_MARGIN_MS;
        return stamps.every((t) => t < limit);
      };
      const makerOk = !normalizedMaker || unchangedSinceLock(makerUser);
      const takerOk = !normalizedTaker || unchangedSinceLock(takerUser);
      if (!makerOk || !takerOk) {
        const reason = advancedStatus
          ? "backfill_profile_change_after_lock_unprovable"
          : "live_profile_change_after_lock_unprovable";
        logger.error(
          `[Worker] LOCKED snapshot SKIPPED (${advancedStatus ? "backfill" : "live"}, status=${advancedStatus || "LOCKED"}): trade=${tradeIdNum} reason=${reason}`
        );
        await Trade.findOneAndUpdate(
          {
            ..._buildIdentityLookup("onchain_escrow_id", tradeIdNum),
            status: { $in: advancedStatus ? [advancedStatus] : ["OPEN", "LOCKED"] },
            "payout_snapshot.captured_at": null,
          },
          { $set: { "payout_snapshot.is_complete": false, "payout_snapshot.incomplete_reason": reason } },
          { session }
        );
        return;
      }
    }

    const snapshotComplete =
      _hasRequiredPayoutSnapshot(makerProfile) && _hasRequiredPayoutSnapshot(takerProfile);
    const incompleteReasons = [];
    if (!_hasRequiredPayoutSnapshot(makerProfile)) incompleteReasons.push("maker_payout_profile_missing");
    if (!_hasRequiredPayoutSnapshot(takerProfile)) incompleteReasons.push("taker_payout_profile_missing");
    const incompleteReason = incompleteReasons.length > 0 ? incompleteReasons.join(",") : null;

    const updateSet = {
      ...(advancedStatus ? {} : { status: "LOCKED" }),
      "timers.locked_at": lockedAt,
      "payout_snapshot.maker.rail": makerProfile?.rail || null,
      "payout_snapshot.maker.country": makerProfile?.country || null,
      "payout_snapshot.maker.contact_channel": makerProfile?.contact?.channel || null,
      "payout_snapshot.maker.contact_value_enc": makerProfile?.contact?.value_enc || null,
      "payout_snapshot.maker.payout_details_enc": makerProfile?.payout_details_enc || null,
      "payout_snapshot.maker.attestation.signature_enc": makerProfile?.attestation?.signature_enc || null,
      "payout_snapshot.maker.attestation.chain_id": makerProfile?.attestation?.chain_id || null,
      "payout_snapshot.maker.fingerprint_hash_at_lock": makerProfile?.fingerprint?.hash || null,
      "payout_snapshot.maker.profile_version_at_lock": makerProfile?.fingerprint?.version ?? 0,
      "payout_snapshot.maker.bank_change_count_7d_at_lock": makerUser?.bankChangeCount7d ?? null,
      "payout_snapshot.maker.bank_change_count_30d_at_lock": makerUser?.bankChangeCount30d ?? null,
      "payout_snapshot.maker.last_bank_change_at_at_lock": makerUser?.lastBankChangeAt ?? null,
      "payout_snapshot.maker.reputation_context_at_lock": _buildReputationContextAtLock(makerUser),

      "payout_snapshot.taker.rail": takerProfile?.rail || null,
      "payout_snapshot.taker.country": takerProfile?.country || null,
      "payout_snapshot.taker.contact_channel": takerProfile?.contact?.channel || null,
      "payout_snapshot.taker.contact_value_enc": takerProfile?.contact?.value_enc || null,
      "payout_snapshot.taker.payout_details_enc": takerProfile?.payout_details_enc || null,
      "payout_snapshot.taker.fingerprint_hash_at_lock": takerProfile?.fingerprint?.hash || null,
      "payout_snapshot.taker.profile_version_at_lock": takerProfile?.fingerprint?.version ?? 0,
      "payout_snapshot.taker.bank_change_count_7d_at_lock": takerUser?.bankChangeCount7d ?? null,
      "payout_snapshot.taker.bank_change_count_30d_at_lock": takerUser?.bankChangeCount30d ?? null,
      "payout_snapshot.taker.last_bank_change_at_at_lock": takerUser?.lastBankChangeAt ?? null,
      "payout_snapshot.taker.reputation_context_at_lock": _buildReputationContextAtLock(takerUser),
      "payout_snapshot.captured_at": lockedAt,
      "payout_snapshot.snapshot_delete_at": new Date(lockedAt.getTime() + 30 * 24 * 3600 * 1000),
      "payout_snapshot.is_complete": snapshotComplete,
      "payout_snapshot.incomplete_reason": incompleteReason,
    };

    if (normalizedTaker) {
      updateSet.taker_address = normalizedTaker;
    }

    const written = await Trade.findOneAndUpdate(
      {
        ..._buildIdentityLookup("onchain_escrow_id", tradeIdNum),
        // [TR] Monotonic state kuralı:
        //      EscrowLocked yalnız OPEN/LOCKED trade'i etkileyebilir.
        //      PAID/CHALLENGED vb. ileri state'leri geriye sarmayız.
        // [EN] Enforce monotonicity for delayed/replayed EscrowLocked events.
        status: { $in: advancedStatus ? [advancedStatus] : ["OPEN", "LOCKED"] },
        // [TR] Snapshot TEK SEFERLİK: captured_at doluysa (tam ya da eksik) hiçbir şey yazılmaz.
        //      Replay / DLQ re-drive / tekrar işlenen OrderFilled mevcut snapshot'ı asla yeniden yazamaz;
        //      eksik snapshot sonradan "tamamlanmaz" (dolandırıcılık önleme). Koşul atomik (tek update).
        // [EN] One-shot snapshot: atomic conditional write, never overwrites an existing snapshot.
        "payout_snapshot.captured_at": null,
      },
      { $set: updateSet },
      { session }
    );

    if (!written) {
      logger.info(`[Worker] LOCKED snapshot already captured or trade not eligible; skipped: trade=${tradeIdNum}`);
      return;
    }

    if (!snapshotComplete) {
      logger.error(`[Worker] LOCKED snapshot incomplete: trade=${tradeIdNum} reason=${incompleteReason}`);
    }
  }

  // ── Trade lifecycle handlers (B5 / B13 / B15) ───────────────────────────────

  /**
   * [TR] B15: "trade mirror yok" ile "zaten işlenmiş / durum ileride" ayrımı. Mirror yoksa throw eder
   *      (retry/DLQ akışı); varsa mevcut belgeyi döner ve çağıran idempotent olarak sessizce geçer.
   * [EN] B15: separates "trade mirror missing" from "already processed / state is further along". Throws when
   *      the mirror is missing (retry/DLQ flow); otherwise returns the doc so the caller skips idempotently.
   */
  async _requireTradeMirror(tradeId, eventName) {
    const existing = await Trade.findOne(_buildIdentityLookup("onchain_escrow_id", tradeId))
      .select("status")
      .lean();
    if (!existing) {
      throw new Error(`${eventName} geldi ama trade mirror bulunamadı.`);
    }
    return existing;
  }

  /**
   * [TR] B5: Terminal geçiş, mirror durumu ne olursa olsun (getTrade backfill'i status'u zaten RESOLVED/CANCELED/
   *      BURNED yapmış olabilir) resolved_at / resolution_type / receipt_delete_at alanlarını idempotent yazar.
   *      "Uygulanmış" işareti timers.resolved_at'tir: null ise geçiş henüz uygulanmamıştır. Order sayaçları da
   *      bu işarete bağlı olarak tam bir kez düşülür (insert +1 active ile dengeli).
   * [EN] B5: A terminal transition idempotently writes resolved_at / resolution_type / receipt_delete_at no
   *      matter what the mirror status is (the getTrade backfill may already have set RESOLVED/CANCELED/BURNED).
   *      The "applied" marker is timers.resolved_at: null means not applied yet. Order counters are decremented
   *      exactly once based on that marker (balanced with the insert-time +1 active).
   */
  async _applyTerminalTransition({ tradeIdNum, fromStates, terminalStatus, set, statsField, session }) {
    const trade = await Trade.findOneAndUpdate(
      {
        ..._buildIdentityLookup("onchain_escrow_id", tradeIdNum),
        status: { $in: [...fromStates, terminalStatus] },
        "timers.resolved_at": null,
      },
      { $set: { status: terminalStatus, ...set } },
      { returnDocument: 'after', session }
    );

    if (!trade) return null;

    // [TR] B23: kalıcı kümülatif sayaç (trade başına bir kez, idempotent). Trade 1 yıl sonra TTL ile silinse de
    //      istatistik geriye gitmez. Aynı session/transaction içinde; hata olursa terminal geçiş de geri alınır.
    // [EN] B23: permanent cumulative counter row (once per trade, idempotent) so stats survive the Trade TTL.
    await recordTerminalTradeStat(trade, { session });

    if (trade.parent_order_id) {
      await Order.findOneAndUpdate(
        _buildIdentityLookup("onchain_order_id", trade.parent_order_id),
        { $inc: { "stats.active_child_trade_count": -1, [statsField]: 1 } },
        { session }
      );
    }
    return trade;
  }

  async _onPaymentReported(event) {
    const { tradeId, ipfsHash, timestamp } = event.args;
    const reportedAt = await this._getEventDate(event, timestamp);
    const canonicalHash = _toStr(ipfsHash);

    const updated = await Trade.findOneAndUpdate(
      {
        ..._buildIdentityLookup("onchain_escrow_id", tradeId),
        status: { $in: ["LOCKED", "PAID"] },
      },
      {
        $set: {
          status: "PAID",
          "evidence.ipfs_receipt_hash": canonicalHash,
          "evidence.receipt_timestamp": reportedAt,
          "timers.paid_at": reportedAt,
          // [TR] Kontrat reportPayment'ta iptal onaylarını sıfırlar; mirror bayat onay göstermemeli.
          // [EN] The contract clears cancel consents on reportPayment; the mirror must not show stale consent.
          ...CLEARED_CANCEL_PROPOSAL,
        },
      }
    );

    if (!updated) {
      const existing = await this._requireTradeMirror(tradeId, "PaymentReported");
      logger.info(`[Worker] PaymentReported idempotent-skip: trade=${_toStr(tradeId)} status=${existing.status}`);
    }
  }

  async _onEscrowReleased(event) {
    const { tradeId } = event.args;
    const resolvedAt = await this._getEventDate(event);
    const tradeIdNum = _toIdentityString(tradeId);
    let releaseResolutionType;

    const session = await mongoose.startSession();
    session.startTransaction();

    try {
      const existingTrade = await Trade.findOne(_buildIdentityLookup("onchain_escrow_id", tradeIdNum))
        .select("status timers.resolved_at")
        .lean();

      if (!existingTrade) {
        throw new Error("EscrowReleased geldi ama trade mirror bulunamadı.");
      }

      // [TR] Zaten uygulanmış terminal geçiş: idempotent no-op (RPC'ye bile gitmez).
      // [EN] Terminal transition already applied: idempotent no-op (does not even hit the RPC).
      if (_isTerminalApplied(existingTrade)) {
        logger.info(`[Worker] EscrowReleased idempotent-skip: trade=${tradeIdNum} status=${existingTrade.status}`);
        await session.abortTransaction();
        return;
      }

      // [TR] CHALLENGED, zincirde mirror edilen yaşam döngüsü durumudur; EscrowReleased'in CHALLENGED'dan
      //      gelmesi DISPUTED_RESOLUTION sınıflandırmasını deterministik yapar, backend otoritesi oluşturmaz.
      // [EN] CHALLENGED is an on-chain mirrored lifecycle state, so mapping EscrowReleased from CHALLENGED
      //      to DISPUTED_RESOLUTION is deterministic read-model classification, not backend authority.
      // [TR] B1-14: sınıf her durumda kontratın terminal snapshot'ından okunur (karar mercii kontrat); mirror
      //      CHALLENGED ise yalnız zincir görünümü yoksa (null) DISPUTED_RESOLUTION'a düşülür.
      //      Okuma hatası throw eder (B13): kalıcı "UNKNOWN" yazılmaz, event retry/DLQ'ya gider.
      // [EN] B1-14: the class is always read from the contract's terminal snapshot (the contract decides); a
      //      CHALLENGED mirror only falls back to DISPUTED_RESOLUTION when no chain view is available (null).
      //      A read error throws (B13): no permanent "UNKNOWN" is written, the event goes to retry/DLQ.
      releaseResolutionType = await this._fetchTerminalResolutionType(tradeIdNum)
        || (existingTrade.status === "CHALLENGED" ? "DISPUTED_RESOLUTION" : "UNKNOWN");

      const trade = await this._applyTerminalTransition({
        tradeIdNum,
        fromStates: ["LOCKED", "PAID", "CHALLENGED"],
        terminalStatus: "RESOLVED",
        set: {
          // [TR] EscrowReleased event'i release yolunu (manual vs auto) tek başına ayırt etmiyor.
          //      Backend heuristik yapmaz; outcome read-model alanını UNKNOWN olarak mirror eder.
          // [EN] EscrowReleased alone does not safely distinguish manual vs auto release.
          //      We do not infer heuristically; mirror as UNKNOWN.
          resolution_type: releaseResolutionType,
          "timers.resolved_at": resolvedAt,
          "evidence.receipt_delete_at": new Date(resolvedAt.getTime() + 24 * 3600 * 1000),
        },
        statsField: "stats.resolved_child_trade_count",
        session,
      });

      if (!trade) {
        logger.warn(`[Worker] EscrowReleased uygulanmadı (durum çelişkisi): trade=${tradeIdNum} status=${existingTrade.status}`);
        await session.abortTransaction();
        return;
      }

      await session.commitTransaction();
    } catch (err) {
      await session.abortTransaction();
      throw err;
    } finally {
      await session.endSession();
    }
  }

  async _onDisputeOpened(event) {
    const { tradeId, timestamp } = event.args;
    const challengedAt = await this._getEventDate(event, timestamp);

    const updated = await Trade.findOneAndUpdate(
      {
        ..._buildIdentityLookup("onchain_escrow_id", tradeId),
        status: { $in: ["LOCKED", "PAID", "CHALLENGED"] },
      },
      {
        $set: {
          status: "CHALLENGED",
          "timers.challenged_at": challengedAt,
          ...CLEARED_CANCEL_PROPOSAL,
        },
      }
    );

    if (!updated) {
      const existing = await this._requireTradeMirror(tradeId, "DisputeOpened");
      logger.info(`[Worker] DisputeOpened idempotent-skip: trade=${_toStr(tradeId)} status=${existing.status}`);
    }
  }

  async _onEscrowCanceled(event) {
    return this._markTradeCanceled(event, "MUTUAL_CANCEL");
  }

  // [TR] LOCKED trade'de ödeme penceresi doldu: kilit maker lehine çözüldü (taker liveness cezası).
  // [EN] Payment window expired on a LOCKED trade: the lock unwound for the maker (taker liveness penalty).
  async _onPaymentWindowExpired(event) {
    return this._markTradeCanceled(event, "PAYMENT_WINDOW_EXPIRED");
  }

  async _markTradeCanceled(event, resolutionType) {
    const { tradeId } = event.args;
    const canceledAt = await this._getEventDate(event);
    const tradeIdNum = _toIdentityString(tradeId);

    const session = await mongoose.startSession();
    session.startTransaction();
    try {
      const trade = await this._applyTerminalTransition({
        tradeIdNum,
        fromStates: ["OPEN", "LOCKED", "PAID", "CHALLENGED"],
        terminalStatus: "CANCELED",
        set: {
          resolution_type: resolutionType,
          "timers.resolved_at": canceledAt,
          "evidence.receipt_delete_at": new Date(canceledAt.getTime() + 24 * 3600 * 1000),
        },
        statsField: "stats.canceled_child_trade_count",
        session,
      });

      if (!trade) {
        const existing = await this._requireTradeMirror(tradeIdNum, event.eventName || "EscrowCanceled");
        logger.info(`[Worker] ${event.eventName || "EscrowCanceled"} idempotent-skip: trade=${tradeIdNum} status=${existing.status}`);
        await session.abortTransaction();
        return;
      }

      await session.commitTransaction();
    } catch (err) {
      await session.abortTransaction();
      throw err;
    } finally {
      await session.endSession();
    }
  }

  async _onEscrowBurned(event) {
    const { tradeId, burnedAmount } = event.args;
    const burnedAt = await this._getEventDate(event);
    const tradeIdNum = _toIdentityString(tradeId);

    const session = await mongoose.startSession();
    session.startTransaction();

    try {
      const trade = await this._applyTerminalTransition({
        tradeIdNum,
        fromStates: ["LOCKED", "PAID", "CHALLENGED"],
        terminalStatus: "BURNED",
        set: {
          resolution_type: "BURNED",
          "timers.resolved_at": burnedAt,
          // [TR] burnExpired BleedingDecayed yaymaz; yakılan toplam yalnız bu event'te gelir.
          // [EN] burnExpired emits no BleedingDecayed; the burned total only arrives here.
          "financials.burned_amount": _toStr(burnedAmount ?? 0),
          "financials.burned_amount_num": _toSafeNum(burnedAmount ?? 0),
          "evidence.receipt_delete_at": new Date(burnedAt.getTime() + 30 * 24 * 3600 * 1000),
        },
        statsField: "stats.burned_child_trade_count",
        session,
      });

      if (!trade) {
        const existing = await this._requireTradeMirror(tradeIdNum, "EscrowBurned");
        logger.info(`[Worker] EscrowBurned idempotent-skip: trade=${tradeIdNum} status=${existing.status}`);
        await session.abortTransaction();
        return;
      }

      await session.commitTransaction();
    } catch (err) {
      await session.abortTransaction();
      throw err;
    } finally {
      await session.endSession();
    }
  }

  async _onBleedingDecayed(event) {
    const { tradeId, decayedAmount, timestamp } = event.args;
    const lastDecayAt = await this._getEventDate(event, timestamp);
    const tradeIdNum = _toIdentityString(tradeId);
    const eventId = this._getEventId(event);
    const decayedAmountStr = _toStr(decayedAmount);
    const decayedAmountNum = _toSafeNum(decayedAmount);

    const decayResult = await Trade.updateOne(
      { ..._buildIdentityLookup("onchain_escrow_id", tradeIdNum), "financials.decay_tx_hashes": { $ne: eventId } },
      [
        {
          $set: {
            "timers.last_decay_at": lastDecayAt,
            "financials.total_decayed": {
              $toString: {
                $add: [
                  { $toDecimal: { $ifNull: ["$financials.total_decayed", "0"] } },
                  { $toDecimal: decayedAmountStr },
                ],
              },
            },
            "financials.total_decayed_num": decayedAmountNum === null
              ? { $ifNull: ["$financials.total_decayed_num", null] }
              : { $add: [{ $ifNull: ["$financials.total_decayed_num", 0] }, decayedAmountNum] },
            "financials.decay_tx_hashes": {
              $concatArrays: [{ $ifNull: ["$financials.decay_tx_hashes", []] }, [eventId]],
            },
            "financials.decayed_amounts": {
              $concatArrays: [{ $ifNull: ["$financials.decayed_amounts", []] }, [decayedAmountStr]],
            },
          },
        },
      ],
      { updatePipeline: true }
    );

    // [TR] B15: eşleşme yoksa ya event zaten uygulanmıştır (idempotent) ya da mirror yoktur; ikincisi throw eder.
    // [EN] B15: no match means either the event was already applied (idempotent) or the mirror is missing.
    if (decayResult?.matchedCount === 0) {
      await this._requireTradeMirror(tradeIdNum, "BleedingDecayed");
    }
  }

  async _onCancelProposed(event) {
    const { tradeId, proposer } = event.args;
    const proposedAt = await this._getEventDate(event);
    const tradeData = await this._fetchTradeFromChain(tradeId);

    const proposerAddress = proposer.toLowerCase();
    const makerAddress = tradeData.maker.toLowerCase();
    const takerAddress =
      tradeData.taker && tradeData.taker !== ethers.ZeroAddress
        ? tradeData.taker.toLowerCase()
        : null;

    const update = {
      "cancel_proposal.proposed_by": proposerAddress,
      "cancel_proposal.proposed_at": proposedAt,
      "cancel_proposal.maker_signed": Boolean(tradeData.cancelProposedByMaker),
      "cancel_proposal.taker_signed": Boolean(tradeData.cancelProposedByTaker),
    };

    if (tradeData.cancelProposedByMaker && tradeData.cancelProposedByTaker) {
      update["cancel_proposal.approved_by"] = proposerAddress;
    } else if (proposerAddress !== makerAddress && proposerAddress === takerAddress) {
      update["cancel_proposal.approved_by"] = proposerAddress;
    }

    const updated = await Trade.findOneAndUpdate(
      { ..._buildIdentityLookup("onchain_escrow_id", tradeId) },
      { $set: update }
    );

    // [TR] B15: mirror yoksa sessizce yok sayma; throw et (retry/DLQ).
    // [EN] B15: do not silently ignore a missing mirror; throw (retry/DLQ).
    if (!updated) {
      throw new Error("CancelProposed geldi ama trade mirror bulunamadı.");
    }
  }

  /**
   * [TR] K11: Taraf karşı taraf yürütmeden önce kendi iptal onayını geri çekti. Zincir durumu okunmaz;
   *      sonuç event'ten (revoker) ve mirror'ın mevcut alanlarından türetilir, bu yüzden tekrar uygulama
   *      aynı sonucu verir (idempotent). Mirror yoksa throw (retry/DLQ).
   * [EN] K11: a party withdrew its own cancel consent. No chain read; the result is derived from the event
   *      (revoker) and the current mirror fields, so re-applying yields the same state (idempotent).
   *      Missing mirror throws (retry/DLQ).
   */
  async _onCancelRevoked(event) {
    const { tradeId, revoker } = event.args;
    const tradeLookup = _buildIdentityLookup("onchain_escrow_id", tradeId);
    const revokerAddress = String(revoker).toLowerCase();

    const mirror = await Trade.findOne(tradeLookup)
      .select("maker_address taker_address cancel_proposal")
      .lean();
    if (!mirror) {
      throw new Error("CancelRevoked geldi ama trade mirror bulunamadı.");
    }

    const makerAddress = mirror.maker_address ? String(mirror.maker_address).toLowerCase() : null;
    const takerAddress = mirror.taker_address ? String(mirror.taker_address).toLowerCase() : null;
    const prev = mirror.cancel_proposal || {};

    let makerSigned = Boolean(prev.maker_signed);
    let takerSigned = Boolean(prev.taker_signed);
    if (revokerAddress === makerAddress) makerSigned = false;
    else if (revokerAddress === takerAddress) takerSigned = false;
    else {
      throw new Error("CancelRevoked revoker trade tarafı değil.");
    }

    let update;
    if (!makerSigned && !takerSigned) {
      update = { ...CLEARED_CANCEL_PROPOSAL };
    } else {
      const remaining = makerSigned ? makerAddress : takerAddress;
      update = {
        "cancel_proposal.maker_signed": makerSigned,
        "cancel_proposal.taker_signed": takerSigned,
      };
      if (String(prev.proposed_by || "").toLowerCase() === revokerAddress) {
        update["cancel_proposal.proposed_by"] = remaining;
      }
      if (String(prev.approved_by || "").toLowerCase() === revokerAddress) {
        update["cancel_proposal.approved_by"] = null;
      }
    }

    const updated = await Trade.findOneAndUpdate(tradeLookup, { $set: update });
    if (!updated) {
      throw new Error("CancelRevoked geldi ama trade mirror bulunamadı.");
    }
  }

  async _onSettlementProposed(event) {
    const { tradeId, proposalId, proposer, makerShareBps, takerShareBps, expiresAt } = event.args;
    const proposedAt = await this._getEventDate(event);
    const proposalState = "PROPOSED";
    const txHash = event?.transactionHash || null;
    const expiresAtDate = _toDateOrNull(expiresAt);
    const tradeLookup = _buildIdentityLookup("onchain_escrow_id", tradeId);

    // [TR] B1-07: sıralama koruması; DLQ re-drive / replay ile gelen eski bir settlement event'i yeni teklifi ezmez.
    // [EN] B1-07: ordering guard; an older settlement event arriving via DLQ re-drive / replay cannot overwrite a newer proposal.
    const orderScope = this._settlementOrderScope(tradeId);
    if (await this._isStaleOrderedEvent(orderScope, event)) return;

    const mirrored = await Trade.findOneAndUpdate(
      {
        ...tradeLookup,
        "settlement_proposal.state": { $ne: "FINALIZED" },
      },
      {
        $set: {
          "settlement_proposal.proposal_id": _toStr(proposalId),
          "settlement_proposal.state": proposalState,
          "settlement_proposal.proposed_by": proposer?.toLowerCase?.() || null,
          "settlement_proposal.maker_share_bps": _toNum(makerShareBps),
          "settlement_proposal.taker_share_bps": _toNum(takerShareBps),
          "settlement_proposal.proposed_at": proposedAt,
          "settlement_proposal.expires_at": expiresAtDate,
          "settlement_proposal.expired_at": null,
          "settlement_proposal.finalized_at": null,
          "settlement_proposal.tx_hash": txHash,
          "settlement_proposal.last_event_name": "SettlementProposed",
        },
      },
      { returnDocument: 'after' }
    );

    if (!mirrored) {
      const existingTrade = await Trade.findOne(tradeLookup).select("settlement_proposal.state").lean();
      if (!existingTrade) {
        // [TR] Trade mirror yoksa worker standart retry/DLQ akışı için throw edilir.
        // [EN] Throw to trigger standard retry/DLQ flow when trade mirror is missing.
        throw new Error("SettlementProposed geldi ama trade mirror bulunamadı.");
      }
      if (existingTrade?.settlement_proposal?.state === "FINALIZED") return;
      throw new Error("SettlementProposed mirror güncellemesi başarısız.");
    }
    await this._markSettlementOrderApplied(orderScope, event);
  }

  _settlementOrderScope(tradeId) {
    return `Settlement:${_toIdentityString(tradeId)}`;
  }

  // [TR] İşaret yazımı en iyi çabadır: yazılamazsa mirror yazımı zaten bitmiştir, event DLQ'ya düşürülmez.
  // [EN] Marking is best-effort: if it fails the mirror write already succeeded, so the event must not go to the DLQ.
  async _markSettlementOrderApplied(scope, event) {
    try {
      await this._markOrderedEventApplied(scope, event);
    } catch (err) {
      logger.warn(`[Worker] Settlement sıralama işareti yazılamadı: scope=${scope} ${redactRpcSecrets(err?.message)}`);
    }
  }

  // [TR] B15: FINALIZED'a takılan filtre "zaten işlenmiş"tir (idempotent); trade mirror hiç yoksa throw edilir.
  // [EN] B15: being filtered out by FINALIZED means "already processed" (idempotent); a missing trade mirror throws.
  async _updateSettlementProposalMirror(eventName, tradeId, set, event = null) {
    const orderScope = this._settlementOrderScope(tradeId);
    if (event && await this._isStaleOrderedEvent(orderScope, event)) return;
    const updated = await Trade.findOneAndUpdate(
      {
        ..._buildIdentityLookup("onchain_escrow_id", tradeId),
        "settlement_proposal.state": { $ne: "FINALIZED" },
      },
      { $set: set }
    );
    if (!updated) {
      await this._requireTradeMirror(tradeId, eventName);
    }
    if (event) await this._markSettlementOrderApplied(orderScope, event);
  }

  async _onSettlementRejected(event) {
    const { tradeId, proposalId, rejecter } = event.args;
    void rejecter;
    const txHash = event?.transactionHash || null;

    await this._updateSettlementProposalMirror("SettlementRejected", tradeId, {
      "settlement_proposal.proposal_id": _toStr(proposalId),
      "settlement_proposal.state": "REJECTED",
      "settlement_proposal.tx_hash": txHash,
      "settlement_proposal.last_event_name": "SettlementRejected",
      "settlement_proposal.finalized_at": null,
    }, event);
  }

  async _onSettlementWithdrawn(event) {
    const { tradeId, proposalId, proposer } = event.args;
    void proposer;
    const txHash = event?.transactionHash || null;

    await this._updateSettlementProposalMirror("SettlementWithdrawn", tradeId, {
      "settlement_proposal.proposal_id": _toStr(proposalId),
      "settlement_proposal.state": "WITHDRAWN",
      "settlement_proposal.tx_hash": txHash,
      "settlement_proposal.last_event_name": "SettlementWithdrawn",
      "settlement_proposal.finalized_at": null,
    }, event);
  }

  async _onSettlementExpired(event) {
    const { tradeId, proposalId } = event.args;
    const expiredAt = await this._getEventDate(event);
    const txHash = event?.transactionHash || null;

    await this._updateSettlementProposalMirror("SettlementExpired", tradeId, {
      "settlement_proposal.proposal_id": _toStr(proposalId),
      "settlement_proposal.state": "EXPIRED",
      // [TR] expires_at deadline alanıdır; event zamanı ayrı expired_at alanına yazılır.
      // [EN] Keep expires_at as proposal deadline; store event time separately at expired_at.
      "settlement_proposal.expired_at": expiredAt,
      "settlement_proposal.finalized_at": null,
      "settlement_proposal.tx_hash": txHash,
      "settlement_proposal.last_event_name": "SettlementExpired",
    }, event);
  }

  async _onSettlementFinalized(event) {
    const { tradeId, proposalId, makerPayout, takerPayout, takerFee, makerFee } = event.args;
    const finalizedAt = await this._getEventDate(event);
    const txHash = event?.transactionHash || null;
    const tradeIdNum = _toIdentityString(tradeId);

    const session = await mongoose.startSession();
    session.startTransaction();
    try {
      const trade = await this._applyTerminalTransition({
        tradeIdNum,
        fromStates: ["OPEN", "LOCKED", "PAID", "CHALLENGED"],
        terminalStatus: "RESOLVED",
        set: {
          resolution_type: "PARTIAL_SETTLEMENT",
          "timers.resolved_at": finalizedAt,
          "settlement_proposal.proposal_id": _toStr(proposalId),
          "settlement_proposal.state": "FINALIZED",
          "settlement_proposal.finalized_at": finalizedAt,
          "settlement_proposal.maker_payout": _toStr(makerPayout),
          "settlement_proposal.taker_payout": _toStr(takerPayout),
          "settlement_proposal.taker_fee": _toStr(takerFee),
          "settlement_proposal.maker_fee": _toStr(makerFee),
          "settlement_proposal.tx_hash": txHash,
          "settlement_proposal.last_event_name": "SettlementFinalized",
          "evidence.receipt_delete_at": new Date(finalizedAt.getTime() + 24 * 3600 * 1000),
        },
        statsField: "stats.resolved_child_trade_count",
        session,
      });

      if (!trade) {
        // [TR] Replay/idempotent durum: geçiş zaten uygulanmış; order stats tekrar düşülmez. Mirror yoksa throw.
        // [EN] Replay/idempotent case: transition already applied; order stats are not decremented again.
        //      A missing mirror throws.
        await this._requireTradeMirror(tradeIdNum, "SettlementFinalized");
        await session.commitTransaction();
        return;
      }

      await session.commitTransaction();
    } catch (err) {
      await session.abortTransaction();
      throw err;
    } finally {
      await session.endSession();
    }
  }


  async _onProtocolRevenueSent(event) {
    const { token, amount, kind, tradeId, treasury } = event.args;

    // [TR] B16: Escrow'un ProtocolRevenueSent'i treasury = ArafRevenueVault olduğunda AYNI transferin vault
    //      tarafındaki EscrowRevenueReceived event'i ile birebir çift kayıttır (ikisi de source ESCROW_REVENUE;
    //      admin toplamı 2x çıkıyordu). Vault izleniyorsa vault event'i birincildir (reward/treasury payı da onda);
    //      escrow event'i vault'a gidiyorsa atlanır. Vault izlenmiyorsa ya da treasury başka bir adresse
    //      (eski/harici treasury) escrow event'i tek kayıt olarak yazılır.
    // [EN] B16: when escrow's ProtocolRevenueSent targets the ArafRevenueVault it is an exact duplicate of the
    //      vault's EscrowRevenueReceived for the same transfer (both source ESCROW_REVENUE; the admin total was
    //      doubled). With the vault watched, the vault event is primary (it also carries the reward/treasury
    //      split) and the escrow event is skipped when it goes to the vault. With no vault watched, or a
    //      different (legacy/external) treasury, the escrow event is written as the single row.
    const vaultAddress =
      typeof this.vaultContract?.target === "string" ? this.vaultContract.target.toLowerCase() : null;
    if (vaultAddress && String(treasury || "").toLowerCase() === vaultAddress) {
      logger.debug(`[Worker] ProtocolRevenueSent vault'a gidiyor; EscrowRevenueReceived birincil kayıt (tx=${event.transactionHash}).`);
      return;
    }

    await RevenueEvent.findOneAndUpdate(
      { tx_hash: event.transactionHash, log_index: Number(_logIndexOf(event)) },
      {
        $setOnInsert: {
          tx_hash: event.transactionHash,
          block_number: Number(event.blockNumber || 0),
          log_index: Number(_logIndexOf(event) || 0),
          token: token?.toLowerCase?.() || null,
          amount: _toStr(amount),
          kind: _toNum(kind),
          trade_id: _toStr(tradeId),
          source: "ESCROW_REVENUE",
          created_at_onchain: await this._getEventDate(event),
        },
      },
      { upsert: true }
    );
  }

  // [TR] Hazine adresi değişikliği güvenlik açısından hassastır: uyarı log'u + kalıcı kayıt (tx+logIndex tekil).
  // [EN] A treasury change is security-sensitive: warn and persist, idempotent per tx + logIndex.
  async _onTreasuryUpdated(event) {
    const newTreasury = String(event.args?.newTreasury || "").toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(newTreasury)) throw new Error("TreasuryUpdated: newTreasury eksik.");
    const logIndex = Number(_logIndexOf(event));
    const blockTimestamp = await this._getEventDate(event);

    logger.warn(
      `[Worker] TreasuryUpdated: hazine adresi değişti new=${newTreasury} ` +
      `block=${event.blockNumber} tx=${event.transactionHash}`
    );

    await ProtocolEvent.updateOne(
      { tx_hash: event.transactionHash, log_index: logIndex },
      {
        $setOnInsert: {
          ...escrowScopeFields(),
          kind: "TREASURY_UPDATED",
          new_treasury: newTreasury,
          block_number: Number(event.blockNumber),
          tx_hash: event.transactionHash,
          log_index: logIndex,
          block_timestamp: blockTimestamp,
        },
      },
      { upsert: true }
    );
  }

  async _onEscrowRevenueReceived(event) {
    const { token, amount, rewardShare, treasuryShare, kind, tradeId } = event.args;
    await RevenueEvent.findOneAndUpdate(
      { tx_hash: event.transactionHash, log_index: Number(_logIndexOf(event)) },
      {
        $setOnInsert: {
          tx_hash: event.transactionHash,
          block_number: Number(event.blockNumber || 0),
          log_index: Number(_logIndexOf(event) || 0),
          token: token?.toLowerCase?.() || null,
          amount: _toStr(amount),
          reward_share: _toStr(rewardShare),
          treasury_share: _toStr(treasuryShare),
          kind: _toNum(kind),
          trade_id: _toStr(tradeId),
          source: "ESCROW_REVENUE",
          created_at_onchain: await this._getEventDate(event),
        },
      },
      { upsert: true }
    );
  }

  async _onExternalRewardFunded(event) {
    const { funder, token, amount, targetEpoch, fundingRef } = event.args;
    await RewardFunding.findOneAndUpdate(
      { tx_hash: event.transactionHash, log_index: Number(_logIndexOf(event)) },
      { $setOnInsert: {
        tx_hash: event.transactionHash,
        block_number: Number(event.blockNumber || 0),
        log_index: Number(_logIndexOf(event) || 0),
        funder: funder?.toLowerCase?.() || null,
        token: token?.toLowerCase?.() || null,
        amount: _toStr(amount),
        target_epoch: _toStr(targetEpoch),
        product_id: null,
        funding_ref: _toStr(fundingRef),
        type: "GLOBAL",
      } },
      { upsert: true }
    );
  }

  async _onProductRewardFunded(event) {
    const { funder, productId, token, amount, targetEpoch, fundingRef } = event.args;
    await RewardFunding.findOneAndUpdate(
      { tx_hash: event.transactionHash, log_index: Number(_logIndexOf(event)) },
      { $setOnInsert: {
        tx_hash: event.transactionHash,
        block_number: Number(event.blockNumber || 0),
        log_index: Number(_logIndexOf(event) || 0),
        funder: funder?.toLowerCase?.() || null,
        token: token?.toLowerCase?.() || null,
        amount: _toStr(amount),
        target_epoch: _toStr(targetEpoch),
        product_id: _toStr(productId),
        funding_ref: _toStr(fundingRef),
        type: "PRODUCT",
      } },
      { upsert: true }
    );
  }

  async _onEpochRewardAllocated(event) {
    const { epoch, token, amount } = event.args;
    const tx_hash = event.transactionHash;
    const log_index = Number(_logIndexOf(event) || 0);
    // [TR] B1-04: RPC çağrısı (getBlock) transaction ve allocation kaydından ÖNCE yapılır; hata olursa
    //      hiçbir şey yazılmamış olur ve tekrar denemede havuz eksik kalmaz.
    // [EN] B1-04: the RPC call runs before the transaction/allocation insert, so a failure writes nothing.
    const indexedAt = await this._getEventDate(event);

    // [TR] Allocation kaydı + epoch_pool artışı TEK transaction'da: arada hata olursa ikisi de geri alınır,
    //      retry/DLQ tekrarında kayıt "zaten var" görünmez.
    // [EN] Allocation insert + epoch_pool increment in ONE transaction; any failure rolls back both.
    const session = await mongoose.startSession();
    session.startTransaction();
    try {
      const insertResult = await RewardEpochAllocationEvent.findOneAndUpdate(
        { tx_hash, log_index },
        { $setOnInsert: { tx_hash, log_index, epoch: _toStr(epoch), token: token?.toLowerCase?.() || null, amount: _toStr(amount) } },
        // [TR] Mongoose 8'de rawResult kaldırıldı; includeResultMetadata olmadan replay'de
        //      updatedExisting okunamaz ve epoch havuzu iki kez sayılırdı.
        // [EN] rawResult was removed in Mongoose 8; without includeResultMetadata the replay
        //      guard never fires and the epoch pool is double counted.
        { upsert: true, returnDocument: 'before', includeResultMetadata: true, session }
      );
      if (insertResult?.lastErrorObject?.updatedExisting) {
        await session.commitTransaction();
        return;
      }

      const key = { epoch: _toStr(epoch), token: token?.toLowerCase?.() || null };
      const existing = await RewardEpoch.findOne(key).session(session).lean();
      const prev = BigInt(existing?.epoch_pool || "0");
      const next = (prev + BigInt(_toStr(amount))).toString();
      await RewardEpoch.findOneAndUpdate(
        key,
        {
          $set: {
            epoch_pool: next,
            indexed_at: indexedAt,
          },
          $setOnInsert: {
            status: "OPEN",
            total_weight: null,
          },
        },
        { upsert: true, session }
      );
      await session.commitTransaction();
    } catch (err) {
      await session.abortTransaction();
      throw err;
    } finally {
      await session.endSession();
    }
  }

  async _onTradeOutcomeRecorded(event) {
    // [TR] Ağırlıklar authority olarak saklanmaz (kanonik değer zincirde); yalnız recorder'ın aynı trade'i
    //      tekrar göndermemesi için kayıt anı işaretlenir.
    // [EN] Weights are not persisted as authority; only the record time is marked so the recorder skips it.
    const { tradeId } = event.args;
    const result = await Trade.updateOne(
      { ..._buildIdentityLookup("onchain_escrow_id", tradeId), "timers.reward_recorded_at": null },
      { $set: { "timers.reward_recorded_at": await this._getEventDate(event) } }
    );
    // [TR] B1-13: eşleşme yoksa "mirror yok" ile "zaten işaretli" ayrılır; mirror yoksa throw (retry/DLQ),
    //      böylece reward_recorded_at sessizce kaybolmaz.
    // [EN] B1-13: with no match, "mirror missing" is told apart from "already marked"; a missing mirror throws
    //      (retry/DLQ) so reward_recorded_at is not silently lost.
    if (result && result.matchedCount === 0) {
      await this._requireTradeMirror(tradeId, "TradeOutcomeRecorded");
    }
  }

  async _onRewardClaimed(event) {
    const { epoch, user, token, amount, userWeight, totalWeight } = event.args;
    await RewardClaim.findOneAndUpdate(
      { tx_hash: event.transactionHash, log_index: Number(_logIndexOf(event)) },
      { $setOnInsert: {
        tx_hash: event.transactionHash,
        block_number: Number(event.blockNumber || 0),
        log_index: Number(_logIndexOf(event) || 0),
        epoch: _toStr(epoch),
        user: user?.toLowerCase?.() || null,
        token: token?.toLowerCase?.() || null,
        amount: _toStr(amount),
        user_weight: _toStr(userWeight),
        total_weight: _toStr(totalWeight),
      } },
      { upsert: true }
    );
    // [TR] totalWeight kontratta epoch başına tek ve finalize sonrası sabittir; claim event'i bunu taşır.
    //      Aynı epoch'un tüm token satırlarına yazılır (idempotent $set).
    // [EN] totalWeight is per-epoch and immutable once claimable; the claim event carries it.
    await RewardEpoch.updateMany({ epoch: _toStr(epoch) }, { $set: { total_weight: _toStr(totalWeight) } });
  }

  // [TR] EpochTokenFinalizedEvent: havuz kesinleşti, claim açılabilir (claimDelay kontratta ayrıca uygulanır).
  //      CLOSED'dan geri düşürülmez (replay/sıra güvenliği).
  // [EN] Pool is final; claims can open (claimDelay still enforced on-chain). Never downgrades CLOSED.
  async _onEpochTokenFinalized(event) {
    const { epoch, token } = event.args;
    const key = { epoch: _toStr(epoch), token: token?.toLowerCase?.() || null };
    // [TR] Tek atomik güncelleme: CLOSED satır filtreye girmez. Upsert, satır CLOSED iken unique index
    //      çakışması (E11000) üretir; bu yalnız "zaten kapalı" demektir ve sessizce geçilir.
    // [EN] Single atomic update: a CLOSED row never matches. The upsert on a CLOSED row raises a duplicate-key
    //      error, which just means "already closed" and is ignored.
    try {
      await RewardEpoch.findOneAndUpdate(
        { ...key, status: { $ne: "CLOSED" } },
        {
          $set: { status: "CLAIMABLE", indexed_at: await this._getEventDate(event) },
          $setOnInsert: { epoch_pool: "0", total_weight: null },
        },
        { upsert: true }
      );
    } catch (err) {
      if (err?.code !== 11000) throw err;
    }
  }

  // [TR] EpochDustRolledOver: kalan pay devredildi, epoch kapandı.
  // [EN] Remainder rolled over; the epoch is closed.
  async _onEpochDustRolledOver(event) {
    const { epoch, token } = event.args;
    const key = { epoch: _toStr(epoch), token: token?.toLowerCase?.() || null };
    await RewardEpoch.findOneAndUpdate(
      key,
      {
        $set: { status: "CLOSED", indexed_at: await this._getEventDate(event) },
        $setOnInsert: { epoch_pool: "0", total_weight: null },
      },
      { upsert: true }
    );
  }

  async _onMakerPinged(event) {
    const { tradeId, pinger, timestamp } = event.args;
    const pingAt = await this._getEventDate(event, timestamp);

    const trade = await Trade.findOne({ ..._buildIdentityLookup("onchain_escrow_id", tradeId) }).lean();
    if (!trade) {
      throw new Error("MakerPinged geldi ama trade mirror bulunamadı.");
    }
    if (!trade.taker_address) {
      throw new Error("taker_address henüz DB'de yok — EscrowLocked gecikmiş olabilir.");
    }

    const isTakerPing = pinger.toLowerCase() === trade.taker_address.toLowerCase();
    const updateFields = isTakerPing
      ? { "timers.pinged_at": pingAt, "pinged_by_taker": true }
      : { "timers.challenge_pinged_at": pingAt, "challenge_pinged_by_maker": true };

    await Trade.findOneAndUpdate(
      { ..._buildIdentityLookup("onchain_escrow_id", tradeId) },
      { $set: updateFields }
    );
  }

  async _onReputationUpdated(event) {
    const {
      wallet,
      successful,
      failed,
      bannedUntil,
      effectiveTier,
      manualReleaseCount,
      autoReleaseCount,
      mutualCancelCount,
      disputedResolvedCount,
      burnCount,
      disputeWinCount,
      disputeLossCount,
      partialSettlementCount,
      riskPoints,
      lastPositiveEventAt,
      lastNegativeEventAt,
    } = event.args;
    const syncAt = await this._getEventDate(event);

    // [TR] B20: cüzdan başına son uygulanan (blockNumber, logIndex)'ten eski ReputationUpdated yok sayılır.
    // [EN] B20: a ReputationUpdated older than the wallet's last applied (blockNumber, logIndex) is ignored.
    const orderScope = `ReputationUpdated:${String(wallet).toLowerCase()}`;
    if (await this._isStaleOrderedEvent(orderScope, event)) return;

    const totalTrades = _toNum(successful) + _toNum(failed);
    const successRate =
      totalTrades > 0 ? Math.round((_toNum(successful) / totalTrades) * 100) : 100;

    const banTimestamp = _toNum(bannedUntil);
    const isBanned = banTimestamp > Math.floor(Date.now() / 1000);
    // [TR] Fail-soft mirroring: zincir backfill hatasında yalnızca consecutive_bans alanı degrade olur.
    // [EN] Fail-soft mirroring: on chain-backfill failure only consecutive_bans is allowed to degrade.
    const existingUser = await User.findOne({ wallet_address: wallet.toLowerCase() })
      .select("consecutive_bans")
      .lean();
    const storedConsecutiveBans =
      existingUser?.consecutive_bans !== undefined ? _toNum(existingUser.consecutive_bans) : undefined;

    let consecutiveBans = storedConsecutiveBans ?? 0;
    try {
      const rep = await this._fetchReputationFromChain(wallet);
      if (rep?.consecutiveBans !== undefined) {
        consecutiveBans = _toNum(rep.consecutiveBans);
      }
    } catch (error) {
      logger.warn(
        `[eventListener] ReputationUpdated chain backfill failed for ${wallet}; preserving stored consecutive_bans fallback`,
        { wallet, error: error?.message }
      );
    }

    await User.findOneAndUpdate(
      { wallet_address: wallet.toLowerCase() },
      {
        $set: {
          "reputation_cache.success_rate": successRate,
          "reputation_cache.total_trades": totalTrades,
          "reputation_cache.successful_trades": _toNum(successful),
          "reputation_cache.failed_disputes": _toNum(failed),
          "reputation_cache.effective_tier": _toNum(effectiveTier),
          // [TR] failure_score artık backend sınıflandırmasından değil, kontrat risk_points aynasından türetilir.
          // [EN] failure_score is now mirrored from contract risk_points, not backend-side classification.
          "reputation_cache.failure_score": _toNum(riskPoints),
          "reputation_breakdown.manual_release_count": _toNum(manualReleaseCount),
          "reputation_breakdown.auto_release_count": _toNum(autoReleaseCount),
          "reputation_breakdown.mutual_cancel_count": _toNum(mutualCancelCount),
          "reputation_breakdown.disputed_resolved_count": _toNum(disputedResolvedCount),
          "reputation_breakdown.burn_count": _toNum(burnCount),
          "reputation_breakdown.dispute_win_count": _toNum(disputeWinCount),
          "reputation_breakdown.dispute_loss_count": _toNum(disputeLossCount),
          "reputation_breakdown.partial_settlement_count": _toNum(partialSettlementCount),
          "reputation_breakdown.risk_points": _toNum(riskPoints),
          "reputation_breakdown.last_positive_event_at":
            _toNum(lastPositiveEventAt) > 0 ? new Date(_toNum(lastPositiveEventAt) * 1000) : null,
          "reputation_breakdown.last_negative_event_at":
            _toNum(lastNegativeEventAt) > 0 ? new Date(_toNum(lastNegativeEventAt) * 1000) : null,
          "is_banned": isBanned,
          "banned_until": isBanned ? new Date(banTimestamp * 1000) : null,
          // [TR] Ban geçmişi: bannedUntil zincirde kalıcıdır; decay adayı bunun üzerinden seçilir.
          "last_ban_ends_at": banTimestamp > 0 ? new Date(banTimestamp * 1000) : null,
          "consecutive_bans": consecutiveBans,
          "last_onchain_sync_at": syncAt,
        },
      },
      { upsert: true }
    );
    await this._markOrderedEventApplied(orderScope, event);
  }

  // [TR] Config event'lerinde eksik/NaN alan sessizce NaN yazıp "başarılı" dönmemeli; throw edilir
  //      (retry/DLQ'ya gider). Sıralama koruması: son uygulanan (blockNumber, logIndex)'ten eski event yok sayılır.
  // [EN] A missing/NaN field in a config event must not silently write NaN and report success; it throws
  //      (retry/DLQ). Ordering guard: an event older than the last applied (blockNumber, logIndex) is ignored.
  async _onFeeConfigUpdated(event) {
    const takerFeeBps = _requireFiniteNumber(event.args?.takerFeeBps, "takerFeeBps", "FeeConfigUpdated");
    const makerFeeBps = _requireFiniteNumber(event.args?.makerFeeBps, "makerFeeBps", "FeeConfigUpdated");

    if (await this._isStaleOrderedEvent("FeeConfigUpdated", event)) return;
    await updateCachedFeeConfig(takerFeeBps, makerFeeBps);
    await this._markOrderedEventApplied("FeeConfigUpdated", event);
  }

  async _onCooldownConfigUpdated(event) {
    const tier0TradeCooldown = _requireFiniteNumber(event.args?.tier0TradeCooldown, "tier0TradeCooldown", "CooldownConfigUpdated");
    const tier1TradeCooldown = _requireFiniteNumber(event.args?.tier1TradeCooldown, "tier1TradeCooldown", "CooldownConfigUpdated");

    if (await this._isStaleOrderedEvent("CooldownConfigUpdated", event)) return;
    await updateCachedCooldownConfig(tier0TradeCooldown, tier1TradeCooldown);
    await this._markOrderedEventApplied("CooldownConfigUpdated", event);
  }

  async _onReputationPolicyUpdated(event) {
    const a = event.args || {};
    const name = "ReputationPolicyUpdated";
    const patch = {
      cleanPeriodSec: _requireFiniteNumber(a.cleanPeriod, "cleanPeriod", name),
      manualReleaseRewardPts: _requireFiniteNumber(a.manualReleaseRewardPts, "manualReleaseRewardPts", name),
      autoReleasePenaltyPts: _requireFiniteNumber(a.autoReleasePenaltyPts, "autoReleasePenaltyPts", name),
      disputeWinRewardPts: _requireFiniteNumber(a.disputeWinRewardPts, "disputeWinRewardPts", name),
      disputeLossPenaltyPts: _requireFiniteNumber(a.disputeLossPenaltyPts, "disputeLossPenaltyPts", name),
      burnPenaltyPts: _requireFiniteNumber(a.burnPenaltyPts, "burnPenaltyPts", name),
      mutualCancelPenaltyPts: _requireFiniteNumber(a.mutualCancelPenaltyPts, "mutualCancelPenaltyPts", name),
      baseBanDurationSec: _requireFiniteNumber(a.baseBanDuration, "baseBanDuration", name),
      banRiskPointsThreshold: _requireFiniteNumber(a.banRiskPointsThreshold, "banRiskPointsThreshold", name),
    };

    if (await this._isStaleOrderedEvent(name, event)) return;
    await updateCachedReputationPolicy(patch);
    await this._markOrderedEventApplied(name, event);
  }

  async _onReputationTierThresholdsUpdated(event) {
    const name = "ReputationTierThresholdsUpdated";
    const { minSuccessfulTrades, maxRiskPoints } = event.args || {};
    if (!minSuccessfulTrades || !maxRiskPoints) {
      throw new Error(`[Worker] ${name}: eşik dizileri eksik.`);
    }
    const patch = {
      tierMinSuccessfulTrades: Array.from(minSuccessfulTrades).map((v) => _requireFiniteNumber(v, "minSuccessfulTrades", name)),
      tierMaxRiskPoints: Array.from(maxRiskPoints).map((v) => _requireFiniteNumber(v, "maxRiskPoints", name)),
    };

    if (await this._isStaleOrderedEvent(name, event)) return;
    await updateCachedReputationPolicy(patch);
    await this._markOrderedEventApplied(name, event);
  }

  async _onTokenConfigUpdated(event) {
    const { token, supported, allowSellOrders, allowBuyOrders } = event.args;
    // TokenConfigUpdated payload'ında decimals/tier limit alanları yok.
    // Bu nedenle authoritative read-model'i kontrattan tazeleyerek cache drift'i önlüyoruz.
    try {
      await refreshProtocolConfig();
    } catch (err) {
      logger.warn(`[Worker] refreshProtocolConfig başarısız, event payload ile partial patch uygulanıyor: ${err.message}`);
      await updateCachedTokenConfig(token, { supported, allowSellOrders, allowBuyOrders });
    }
  }

  // [TR] K2-08: TokenLimitsUpdated decimals + tier limitlerini taşır; cache RPC'siz yamalanır. Eksik/bozuk alan
  //      throw eder (retry/DLQ). Token başına sıralama koruması: daha eski bir event yeni limitleri ezmez.
  // [EN] K2-08: TokenLimitsUpdated carries decimals + tier limits; the cache is patched without an RPC. A missing or
  //      malformed field throws (retry/DLQ). Per-token ordering guard: an older event cannot overwrite newer limits.
  async _onTokenLimitsUpdated(event) {
    const { token } = event.args;
    if (typeof token !== "string" || !token) throw new Error("TokenLimitsUpdated: token eksik.");
    const decimals = _requireFiniteNumber(event.args?.decimals, "decimals", "TokenLimitsUpdated");
    const rawLimits = event.args?.tierMaxAmountsBaseUnit;
    const limits = rawLimits == null ? [] : Array.from(rawLimits, (v) => String(v));
    if (limits.length !== 4 || limits.some((v) => !/^\d+$/.test(v))) {
      throw new Error("TokenLimitsUpdated: tierMaxAmountsBaseUnit 4 elemanlı tam sayı dizisi olmalı.");
    }
    const scope = `TokenLimitsUpdated:${token.toLowerCase()}`;
    if (await this._isStaleOrderedEvent(scope, event)) return;
    await updateCachedTokenConfig(token, { decimals, tierMaxAmountsBaseUnit: limits });
    await this._markOrderedEventApplied(scope, event);
  }
}

const worker = new EventWorker();
worker._runtimeConfig = {
  BLOCK_BATCH_SIZE,
  CHECKPOINT_INTERVAL_BLOCKS,
  WORKER_FINALITY_DEPTH,
};
worker._getPositiveIntEnv = _getPositiveIntEnv;
worker._inferCryptoAssetFromToken = _inferCryptoAssetFromToken;

worker.buildSyntheticEventFromDLQEntry = function buildSyntheticEventFromDLQEntry(entry) {
  const mappedArgs = { ...(entry.namedArgs || {}) };

  if (!Object.keys(mappedArgs).length && Array.isArray(entry.args)) {
    const keys = EVENT_ARG_KEYS[entry.eventName] || [];
    keys.forEach((key, i) => {
      if (entry.args[i] !== undefined) mappedArgs[key] = entry.args[i];
    });
  }

  return {
    eventName: entry.eventName,
    transactionHash: entry.txHash,
    logIndex: entry.logIndex ?? -1,
    blockNumber: entry.blockNumber,
    args: mappedArgs,
  };
};

worker.reprocessDLQEntry = async function reprocessDLQEntry(entry) {
  if (!entry?.eventName) return false;

  try {
    const syntheticEvent = worker.buildSyntheticEventFromDLQEntry(entry);
    await worker._processEvent(syntheticEvent);
    return true;
  } catch (err) {
    logger.error(`[Worker] DLQ re-drive başarısız: ${entry.eventName} tx=${entry.txHash} err=${redactRpcSecrets(err.message)}`);
    return false;
  }
};

worker.getDiagnostics = function getDiagnostics() {
  const ignoredTotal = Object.values(worker._ignoredEventsByReason || {}).reduce((a, b) => a + Number(b || 0), 0);
  const unsafeAckBlocks = [...(worker._blockAcks?.entries?.() || [])]
    .filter(([, state]) => Boolean(state?.unsafe))
    .map(([block]) => block);
  return {
    retry: {
      success: worker._retrySuccessCount || 0,
      failure: worker._retryFailureCount || 0,
    },
    ignoredEventsByReason: { ...(worker._ignoredEventsByReason || {}) },
    ignoredTotal,
    unsafeAckBlocks,
    quarantinedEvents: worker._quarantinedCount || 0,
    reconciliation: worker._reconciliation || { lastRunAt: null, lastReport: null },
    reconciliationNeeded:
      ignoredTotal > 0 ||
      (worker._retryFailureCount || 0) > 0 ||
      unsafeAckBlocks.length > 0 ||
      (worker._quarantinedCount || 0) > 0,
  };
};

worker._ARAF_ABI_FOR_TESTS = ARAF_ABI;
worker._CHECKPOINT_ADVANCE_LUA_FOR_TESTS = CHECKPOINT_ADVANCE_LUA;

module.exports = worker;
