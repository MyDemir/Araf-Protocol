/**
 * useArafContract — Kontrat Etkileşim Hook'u
 *
 * ABI, runtime'da generated JSON artifact'e bağlı değildir;
 * main branch yaklaşımıyla inline minimal parseAbi tanımı kullanılır.
 *
 * Desteklenen işlemler:
 * - registerWallet
 * - createSellOrder / fillSellOrder / cancelSellOrder
 * - createBuyOrder / fillBuyOrder / cancelBuyOrder
 * - reportPayment / releaseFunds / challengeTrade / autoRelease / burnExpired / expirePaymentWindow
 * - Karşılıklı iptal: her taraf kendi proposeOrApproveCancel(tradeId) işlemini gönderir (imza yok);
 *   karşı taraf onaylamadan önce revokeCancel(tradeId) ile geri çekilebilir
 *
 * Kullanım (App.jsx'te):
 * const { releaseFunds, proposeOrApproveCancel } = useArafContract();
 */

import { useCallback, useEffect, useMemo } from 'react';
import { usePublicClient, useWalletClient, useChainId, useAccount } from 'wagmi';
import { getExpectedChain } from '../app/switchNetwork';
import { parseAbi, getAddress, decodeEventLog } from 'viem';
import { resolveClientErrorLogUrl } from '../app/apiConfig';
import { setMakerChallengeWindowMs } from '../app/contexts/trade-room/tradeTimeline';
import { getSupportedChainsMap, isConfiguredTestToken, isFaucetChainId, isMintTokenEnabled, isSupportedChainId } from '../app/chainPolicy';
import { ARAF_CONTRACT_ERROR_ABI, decorateContractError, RECEIPT_UNCERTAIN_NAMES, describeContractErrorName, extractContractErrorName } from '../app/contractErrors';
import { diagnoseWriteError, applyDiagnosis, stripAddresses, isUserRejection } from '../app/walletRpcDiagnosis';
import { addKnownTradeIds } from '../app/knownTrades';
import { safeStorage } from '../app/safeStorage';
import { prepareTxParams } from '../app/txGasFee';
import { BUILDER_SUFFIX_PARAMS } from '../app/builderCode';
import { ESCROW_ADMIN_ABI } from '../app/contexts/admin/adminChainConfig';

const ArafEscrowABI = parseAbi([
  'function registerWallet()',
  'function createSellOrder(address _token, uint256 _totalAmount, uint256 _minFillAmount, uint8 _tier, bytes32 _orderRef, uint8 _paymentRiskLevel) returns (uint256 orderId)',
  'function fillSellOrder(uint256 _orderId, uint256 _fillAmount, bytes32 _childListingRef) returns (uint256 tradeId)',
  'function cancelSellOrder(uint256 _orderId)',
  'function createBuyOrder(address _token, uint256 _totalAmount, uint256 _minFillAmount, uint8 _tier, bytes32 _orderRef, uint8 _paymentRiskLevel) returns (uint256 orderId)',
  'function fillBuyOrder(uint256 _orderId, uint256 _fillAmount, bytes32 _childListingRef) returns (uint256 tradeId)',
  'function cancelBuyOrder(uint256 _orderId)',
  'function reportPayment(uint256 _tradeId, string _ipfsHash)',
  'function releaseFunds(uint256 _tradeId)',
  'function challengeTrade(uint256 _tradeId)',
  'function autoRelease(uint256 _tradeId)',
  'function burnExpired(uint256 _tradeId)',
  'function expirePaymentWindow(uint256 _tradeId)',
  'function proposeOrApproveCancel(uint256 _tradeId)',
  'function revokeCancel(uint256 _tradeId)',
  'function proposeSettlement(uint256 _tradeId, uint16 _makerShareBps, uint64 _expiresAt)',
  'function rejectSettlement(uint256 _tradeId)',
  'function withdrawSettlement(uint256 _tradeId)',
  'function expireSettlement(uint256 _tradeId)',
  'function acceptSettlement(uint256 _tradeId, uint256 _expectedProposalId)',
  'function pingMaker(uint256 _tradeId)',
  'function pingTakerForChallenge(uint256 _tradeId)',
  'function decayReputation(address _wallet)',
  'function getReputation(address _wallet) view returns (uint256 successful, uint256 failed, uint256 bannedUntil, uint256 consecutiveBans, uint8 effectiveTier, uint256 manualReleaseCount, uint256 autoReleaseCount, uint256 mutualCancelCount, uint256 disputedResolvedCount, uint256 burnCount, uint256 disputeWinCount, uint256 disputeLossCount, uint256 partialSettlementCount, uint256 riskPoints, uint256 lastPositiveEventAt, uint256 lastNegativeEventAt)',
  'function antiSybilCheck(address _wallet) view returns (bool aged, bool funded, bool cooldownOk)',
  'function getCooldownRemaining(address _wallet) view returns (uint256)',
  'function walletRegisteredAt(address) view returns (uint256)',
  'function getFeeConfig() view returns (uint256 currentTakerFeeBps, uint256 currentMakerFeeBps)',
  'function getFirstSuccessfulTradeAt(address _wallet) view returns (uint256)',
  'function getTrade(uint256 _tradeId) view returns ((uint64 id, uint64 parentOrderId, address maker, address taker, address tokenAddress, uint256 cryptoAmount, uint256 makerBond, uint256 takerBond, uint16 takerFeeBpsSnapshot, uint16 makerFeeBpsSnapshot, uint8 tier, uint8 paymentRiskLevelSnapshot, uint8 state, uint64 lockedAt, uint64 paidAt, uint64 challengedAt, bool cancelProposedByMaker, bool cancelProposedByTaker, uint64 pingedAt, bool pingedByTaker, uint64 challengePingedAt, bool challengePingedByMaker))',
  'function getSettlementProposal(uint256 _tradeId) view returns ((uint256 id, uint256 tradeId, address proposer, uint16 makerShareBps, uint16 takerShareBps, uint64 proposedAt, uint64 expiresAt, uint8 state))',
  'function getOrder(uint256 _orderId) view returns ((uint64 id, address owner, uint8 side, address tokenAddress, uint256 totalAmount, uint256 remainingAmount, uint256 minFillAmount, uint256 remainingMakerBondReserve, uint256 remainingTakerBondReserve, uint16 takerFeeBpsSnapshot, uint16 makerFeeBpsSnapshot, uint8 tier, uint8 paymentRiskLevel, uint8 state, bytes32 orderRef))',
  'function getCurrentAmounts(uint256 _tradeId) view returns (uint256 currentCrypto, uint256 currentMakerBond, uint256 currentTakerBond, uint256 totalDecayed)',
  'function paused() view returns (bool)',
  'function MAKER_CHALLENGE_WINDOW() view returns (uint256)',
  'event OrderCreated(uint256 indexed orderId, address indexed owner, uint8 side, address token, uint256 totalAmount, uint256 minFillAmount, uint8 tier, uint8 paymentRiskLevel, bytes32 orderRef)',
  'event OrderFilled(uint256 indexed orderId, uint256 indexed tradeId, address indexed filler, uint256 fillAmount, uint256 remainingAmount, uint8 paymentRiskLevelSnapshot, bytes32 childListingRef)',
  // [TR] Custom error tanımları: bunlar olmadan viem revert nedenini çözemez ("execution reverted").
  // [EN] Custom error fragments: without them viem cannot decode revert reasons.
  ...ARAF_CONTRACT_ERROR_ABI,
]);

// ERC-20 approve ABI — create/fill order akışlarında safeTransferFrom için zorunlu.
// Escrow kontratına izin vermeden transferFrom çağrısı revert eder.
const ERC20_ABI = parseAbi([
  'function approve(address spender, uint256 amount) returns (bool)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function balanceOf(address account) view returns (uint256)',
  'function decimals() view returns (uint8)',
  ...ARAF_CONTRACT_ERROR_ABI,
]);

/**
 * [TR] viem waitForTransactionReceipt revert olmuş tx'i de "başarılı" döndürür; status kontrol edilmezse
 *      UI zincirde başarısız olan işlemi tamamlandı sanar.
 * [EN] viem returns a receipt for reverted txs too; without a status check the UI reports false success.
 */
export function assertReceiptSucceeded(receipt, functionName = 'transaction') {
  if (receipt && receipt.status && receipt.status !== 'success') {
    const err = new Error(`${functionName} zincirde başarısız oldu (reverted).`);
    err.shortMessage = err.message;
    err.receipt = receipt;
    throw err;
  }
  return receipt;
}

/**
 * [TR] viem çoklu dönüşü dizi olarak verir; UI isimli alan bekliyor. Tek normalize nokta.
 * [EN] viem returns multi-output reads as arrays; UI expects named fields.
 */
export function normalizeCurrentAmounts(raw) {
  if (!raw) return null;
  const pick = (name, index) => {
    const value = Array.isArray(raw) ? raw[index] : raw?.[name];
    try { return BigInt(value ?? 0); } catch { return 0n; }
  };
  const currentCrypto = pick('currentCrypto', 0);
  const currentMakerBond = pick('currentMakerBond', 1);
  const currentTakerBond = pick('currentTakerBond', 2);
  const totalDecayed = pick('totalDecayed', 3);
  return {
    currentCrypto,
    currentMakerBond,
    currentTakerBond,
    totalDecayed,
    makerBondRemaining: currentMakerBond,
    takerBondRemaining: currentTakerBond,
  };
}

const ESCROW_ADDRESS = import.meta.env.VITE_ESCROW_ADDRESS;

// [TR] V3 kontrat authority tuple sırası — frontend bu sırayı açıkça doğrular.
// [EN] V3 contract-authority tuple order — frontend validates this explicitly.
const REPUTATION_V3_KEYS = [
  'successful',
  'failed',
  'bannedUntil',
  'consecutiveBans',
  'effectiveTier',
  'manualReleaseCount',
  'autoReleaseCount',
  'mutualCancelCount',
  'disputedResolvedCount',
  'burnCount',
  'disputeWinCount',
  'disputeLossCount',
  'partialSettlementCount',
  'riskPoints',
  'lastPositiveEventAt',
  'lastNegativeEventAt',
];

const toBigIntSafe = (value, fallback = 0n) => {
  try {
    return BigInt(value ?? fallback);
  } catch {
    return fallback;
  }
};

const PAYMENT_RISK_LEVEL_TO_ENUM = { LOW: 0, MEDIUM: 1, HIGH: 2, RESTRICTED: 3 };

function normalizePaymentRiskLevelInput(rawLevel) {
  if (typeof rawLevel === 'number' && Number.isInteger(rawLevel) && rawLevel >= 0 && rawLevel <= 3) return rawLevel;
  const normalized = String(rawLevel || 'MEDIUM').toUpperCase();
  return PAYMENT_RISK_LEVEL_TO_ENUM[normalized] ?? PAYMENT_RISK_LEVEL_TO_ENUM.MEDIUM;
}

export function normalizeTradeIdOrThrow(tradeId) {
  try {
    if (tradeId === null || tradeId === undefined || String(tradeId).trim() === '') {
      throw new Error('Trade ID boş olamaz.');
    }
    const normalized = BigInt(tradeId);
    if (normalized <= 0n) throw new Error('Trade ID pozitif olmalı.');
    return normalized;
  } catch {
    throw new Error('Geçersiz tradeId. Lütfen işlemi yenileyin.');
  }
}

// [TR] K5: acceptSettlement teklif kimliğini ister; 0 "teklif yok" demektir, kabul edilemez.
// [EN] K5: acceptSettlement takes the proposal id; 0 means "no proposal" and is never acceptable.
export function normalizeProposalIdOrThrow(proposalId) {
  try {
    if (proposalId === null || proposalId === undefined || String(proposalId).trim() === '') throw new Error('empty');
    const normalized = BigInt(proposalId);
    if (normalized <= 0n) throw new Error('non-positive');
    return normalized;
  } catch {
    throw new Error('Geçersiz teklif kimliği (proposalId). Teklifi yenileyin.');
  }
}

export function normalizeMakerShareBpsOrThrow(makerShareBps) {
  const value = Number(makerShareBps);
  if (!Number.isInteger(value) || value < 0 || value > 10000) {
    throw new Error('makerShareBps 0-10000 aralığında tam sayı olmalı.');
  }
  return value;
}

export function normalizeUnixSecondsOrThrow(expiresAt) {
  const value = Number(expiresAt);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error('expiresAt geçerli bir Unix saniye değeri olmalı.');
  }
  return BigInt(Math.trunc(value));
}

export function normalizeV3Reputation(rawReputation) {
  if (!rawReputation || (typeof rawReputation !== 'object' && !Array.isArray(rawReputation))) {
    return null;
  }

  const normalized = {};
  for (let i = 0; i < REPUTATION_V3_KEYS.length; i += 1) {
    const key = REPUTATION_V3_KEYS[i];
    const namedValue = rawReputation?.[key];
    const tupleValue = Array.isArray(rawReputation) ? rawReputation[i] : undefined;
    const resolved = typeof namedValue !== 'undefined' ? namedValue : tupleValue;

    // [TR] Varsayım yok: alanlardan biri bile eksikse stale/malformed response kabul ederiz.
    // [EN] No assumptions: any missing field means stale/malformed response.
    if (typeof resolved === 'undefined') {
      return null;
    }
    normalized[key] = toBigIntSafe(resolved, 0n);
  }

  return normalized;
}

export function normalizeTokenDecimalsOrThrow(rawDecimals) {
  const normalized = Number(rawDecimals);
  if (!Number.isInteger(normalized) || normalized <= 0 || normalized > 18) {
    throw new Error("Invalid token decimals");
  }
  return normalized;
}

/**
 * [TR] OrderFilled eventini escrow adresi + beklenen orderId ile sıkı filtreler.
 * [EN] Strictly filters OrderFilled by escrow address + expected orderId.
 */
export function extractOrderFilledArgs(receipt, expectedOrderId, escrowAddress = ESCROW_ADDRESS) {
  if (!receipt?.logs?.length || !escrowAddress) return null;

  const normalizedEscrow = getAddress(escrowAddress);
  const expected = BigInt(expectedOrderId);

  for (const log of receipt.logs) {
    try {
      if (!log?.address || getAddress(log.address) !== normalizedEscrow) continue;

      const decoded = decodeEventLog({
        abi: ArafEscrowABI,
        data: log.data,
        topics: log.topics,
        strict: false,
      });

      if (decoded?.eventName !== 'OrderFilled') continue;
      if (BigInt(decoded?.args?.orderId ?? -1) !== expected) continue;
      return decoded.args || null;
    } catch (_) {
      // malformed/unrelated log
    }
  }

  return null;
}


//Kontrat adresi geçerlilik kontrolü — hem write hem read fonksiyonları için
const _isValidAddress = ESCROW_ADDRESS && ESCROW_ADDRESS !== "0x0000000000000000000000000000000000000000";

/**
 * [TR] Ağ kontrolü CÜZDANIN gerçek zincirine bakar. wagmi useChainId() cüzdanın değil yapılandırmanın (config)
 *      aktif zincirini döndürür; cüzdan yanlış ağdayken bile "doğru" görünürdü. useAccount().chainId cüzdanın
 *      zinciridir. Ölçüt yalnız build'in desteklediği ağlardır; backend'in bildirdiği zincir engel üretmez.
 * [EN] The network guard checks the WALLET's real chain. useChainId() returns the config's chain, so a wallet on
 *      the wrong network still looked fine. Only the build's supported chains count, not the backend-reported one.
 * @returns {string|null} hata mesajı; null = uygun
 */
export function resolveChainMismatch({ walletChainId, supportedChains = {} }) {
  const chain = Number(walletChainId);
  const supportedNames = Object.values(supportedChains).join(' veya ');
  if (walletChainId === null || walletChainId === undefined || !Number.isFinite(chain) || !supportedChains[chain]) {
    return `Yanlış ağ! Cüzdanınız şu an Chain ID ${walletChainId ?? 'bilinmiyor'} üzerinde. ` +
      `Araf Protocol sadece ${supportedNames} üzerinde çalışır. ` +
      `Lütfen cüzdanınızdan ağı değiştirin.`;
  }
  return null;
}

/**
 * [TR] Okuma hataları varsayılan değerle maskelenmez: bilinmeyen durum çağırana hata olarak iletilir.
 * [EN] Read failures are surfaced to the caller instead of being masked by defaults.
 */
// [TR] Yedek görünüm için toplu getTrade okuması: Multicall3 olan zincirde tek eth_call (allowFailure: tek id
//      hatası diğerlerini düşürmez). Multicall yoksa null döner; çağıran sınırlı eşzamanlılıkla tek tek okur.
// [EN] Batched getTrade for the chain fallback; null when multicall is unavailable (caller reads one by one).
const supportsMulticall = (publicClient) =>
  typeof publicClient?.multicall === 'function'
  && (publicClient.chain === undefined || publicClient.chain?.contracts?.multicall3 !== undefined);

export async function readTradesBatch(publicClient, tradeIds, escrowAddress = ESCROW_ADDRESS) {
  if (!Array.isArray(tradeIds) || tradeIds.length === 0) return [];
  if (!escrowAddress || !supportsMulticall(publicClient)) return null;
  const address = getAddress(escrowAddress);
  const results = await publicClient.multicall({
    contracts: tradeIds.map((id) => ({ address, abi: ArafEscrowABI, functionName: 'getTrade', args: [BigInt(id)] })),
    allowFailure: true,
  });
  return results.map((r) => (r?.status === 'success' ? r.result : null));
}

// [TR] Fill receipt'inden çıkan tradeId bilinen işlemler kaydına yazılır (cüzdan+escrow+zincir anahtarlı). Kayıt
//      hatası fill akışını asla bozmaz.
export function rememberFilledTradeId({ wallet, chainId, tradeId, escrowAddress = ESCROW_ADDRESS, storage } = {}) {
  if (tradeId === null || tradeId === undefined) return;
  try {
    addKnownTradeIds({ wallet, escrow: escrowAddress, chainId }, [tradeId], storage);
  } catch { /* depolama yok: yedek görünüm bu id'yi bilmez, akış sürer */ }
}

const requireEscrowConfigured = () => {
  if (!_isValidAddress) throw new Error('VITE_ESCROW_ADDRESS tanımlı değil.');
};

// [TR] Alıcının ödeme beyanı doğrulaması için salt okunur erişim. Okumalar uygulamanın beklediği zincire sabitlenir;
//      hata yutulmaz (çağıran "doğrulanamadı" gösterir).
// [EN] Read-only access for verifying the seller's payout statement, pinned to the expected chain; errors propagate.
export function usePayoutChainAccess() {
  const account = useAccount();
  const expectedChainId = isSupportedChainId(account?.chainId) ? account.chainId : getExpectedChain().chainId;
  const publicClient = usePublicClient({ chainId: expectedChainId });
  return useMemo(() => ({
    expectedChainId,
    getChainTrade: async (onchainId) => {
      requireEscrowConfigured();
      const trade = await publicClient.readContract({
        address: getAddress(ESCROW_ADDRESS),
        abi: ArafEscrowABI,
        functionName: 'getTrade',
        args: [BigInt(onchainId)],
      });
      if (!trade?.maker || BigInt(trade.maker) === 0n) throw new Error('trade not found on chain');
      return { maker: trade.maker, taker: trade.taker, tokenAddress: trade.tokenAddress, cryptoAmount: trade.cryptoAmount, state: trade.state };
    },
    verifyMessage: (args) => publicClient.verifyMessage(args),
  }), [expectedChainId, publicClient]);
}

export function useArafContract() {
  const publicClient = usePublicClient();
  const { data: walletClient } = useWalletClient();
  const configChainId = useChainId();
  const account = useAccount();
  // [TR] Cüzdan bağlı değilse (chainId yok) config zincirine düşülür; yazma zaten walletClient ister.
  const chainId = account?.chainId ?? configChainId;
  // [TR] F2-13: getSupportedChainsMap her çağrıda yeni nesne üretir; memoize edilmezse writeContract ve türevleri her render'da değişir.
  const supportedChains = useMemo(() => getSupportedChainsMap(), []);
  // [TR] Bilinen işlem kaydının zincir anahtarı: tx'in gönderildiği cüzdan zinciri (App/useAppSessionData ile aynı kaynak).
  const knownTradesChainId = chainId;
  const accountAddress = account?.address ?? null;

  // [TR] MAKER_CHALLENGE_WINDOW bir kez okunur; okunamazsa timeline 24 saat yedeğini kullanır.
  // [EN] Read MAKER_CHALLENGE_WINDOW once; on failure the timeline keeps its 24h fallback.
  useEffect(() => {
    if (!_isValidAddress || !publicClient) return undefined;
    let alive = true;
    (async () => {
      try {
        const seconds = await publicClient.readContract({
          address: getAddress(ESCROW_ADDRESS),
          abi: ArafEscrowABI,
          functionName: 'MAKER_CHALLENGE_WINDOW',
        });
        if (alive) setMakerChallengeWindowMs(Number(seconds) * 1000);
      } catch { /* fallback stays 24h */ }
    })();
    return () => { alive = false; };
  }, [publicClient]);

  /*
   * @throws {Error} Desteklenmeyen ağ algılandığında
   */
  const _validateChain = useCallback(() => {
    const message = resolveChainMismatch({ walletChainId: chainId, supportedChains });
    if (message) throw new Error(message);
  }, [chainId, supportedChains]);

  /**
   * @dev Temel kontrat çağrısı yardımcisi ve Her işlem öncesi chain ID doğrulanır.
   */
  const writeContract = useCallback(async (functionName, args = []) => {
    const preflightChecks = () => {
      //Cüzdan bağlantı kontrolü
      if (!walletClient) {
        throw new Error("Cüzdan bağlı ancak imzalı oturum bulunmuyor olabilir. Lütfen aktif cüzdanla yeniden giriş yapın.");
      }
      //Kontrat adresi yapılandırma kontrolü (CON-02 Fix)
      if (!_isValidAddress) {
        throw new Error(
          "Kontrat adresi yapılandırılmamış. " +
          "VITE_ESCROW_ADDRESS .env dosyasında geçerli bir adres olarak tanımlı olmalı."
        );
      }
      //Ağ doğrulama kontrolü (CON-09 Fix)
      _validateChain();
    };

    let submittedHash = null;
    let writeAttempted = false;
    try {
      // İşlem göndermeden önce tüm kontrolleri yap
      preflightChecks();

      const txParams = await prepareTxParams({
        publicClient, account: walletClient.account?.address,
        address: getAddress(ESCROW_ADDRESS), abi: ArafEscrowABI, functionName, args,
      });

      writeAttempted = true;
      const hash = await walletClient.writeContract({
        //Adresin geçerli ve checksum formatında olduğundan emin ol.
        address: getAddress(ESCROW_ADDRESS),
        abi:     ArafEscrowABI,
        functionName,
        args,
        ...txParams,
        ...BUILDER_SUFFIX_PARAMS,
      });

      submittedHash = hash;
      // [TR] Pending tx hash'ini sakla — sayfa yenilense bile işlem izi kaybolmasın
      // [EN] Persist pending tx hash so refresh does not lose transaction trace
      // [TR] Depolama hatası başarılı gönderimi hataya çevirmez (safeStorage asla fırlatmaz).
      safeStorage.set("araf_pending_tx", JSON.stringify({
        hash,
        functionName,
        createdAt: Date.now(),
        chainId,
        escrow: getAddress(ESCROW_ADDRESS),
      }));

      // İşlem onayını bekle
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      safeStorage.remove("araf_pending_tx");
      try {
        return assertReceiptSucceeded(receipt, functionName);
      } catch (revertErr) {
        // [TR] F2-21: zincirde revert olan tx'in nedeni, blok öncesi durumda simülasyonla çıkarılır (yalnız teşhis).
        try {
          if (receipt?.blockNumber && typeof publicClient.simulateContract === 'function') {
            await publicClient.simulateContract({
              account: walletClient.account?.address, address: getAddress(ESCROW_ADDRESS), abi: ArafEscrowABI,
              functionName, args, blockNumber: BigInt(receipt.blockNumber) - 1n,
            });
          }
        } catch (simError) {
          const name = extractContractErrorName(simError);
          if (name) {
            revertErr.arafErrorName = name;
            const friendly = describeContractErrorName(name);
            if (friendly) revertErr.shortMessage = friendly;
          }
        }
        throw revertErr;
      }
    } catch (error) {
      // [TR] Kesin başarısız olan işlemin izi silinir; aksi halde yenilemede "bekleyen işlem onaylandı" kurtarması
      //      başarısız işlemi de başarı gibi gösterirdi. Yalnız bu çağrının kaydı silinir; sonucu belirsiz
      //      (zaman aşımı) işlemler kurtarma için saklanır.
      // [EN] Definitively failed txs drop their pending record; timeouts keep it (outcome unknown).
      if (submittedHash && !RECEIPT_UNCERTAIN_NAMES.test(String(error?.name || ''))) {
        try {
          const stored = JSON.parse(safeStorage.get("araf_pending_tx") || 'null');
          if (stored?.hash === submittedHash) safeStorage.remove("araf_pending_tx");
        } catch {
          safeStorage.remove("araf_pending_tx");
        }
      }
      decorateContractError(error);
      //Revert hatalarını daha okunabilir hale getir
      const rawMessage = error.shortMessage || error.reason || error.message || "Bilinmeyen Kontrat Hatası";
      // [TR] Cüzdan hatası çözülemediyse (gönderim denemesi başarısız, kullanıcı reddi değil) bizim RPC'de bir kez
      //      simüle edip kullanıcıya gösterilen shortMessage'ı zenginleştir. Yalnız teşhis; işlemi engellemez.
      // [EN] Undecoded wallet failure: one simulation on our RPC to enrich the user-facing shortMessage.
      let diag = { kind: 'unknown', selector: null, rpcCode: null };
      if (writeAttempted && !submittedHash) {
        try {
          diag = await diagnoseWriteError({
            error, publicClient, account: walletClient?.account?.address,
            address: getAddress(ESCROW_ADDRESS), abi: ArafEscrowABI, functionName, args, chainId,
          });
          applyDiagnosis(error, diag);
        } catch { /* teşhis asla asıl hatayı gölgelemez */ }
      }
      const errorMessage = stripAddresses(rawMessage);
      
      //Hatayı sessizce backend log dosyasına gönder (Kullanıcı arayüzünü dondurmaz)
      // [TR] Kullanıcı cüzdanda reddettiyse hata değildir: backend'e log gönderilmez.
      // [EN] Wallet rejection is not an error: nothing is sent to the backend.
      const logUrl = resolveClientErrorLogUrl();
      if (!isUserRejection(error) && !error?.arafPreflight) fetch(logUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          level: "ERROR",
          message: `[CONTRACT-REVERT] ${functionName}: ${errorMessage}`,
          diag: diag.kind,
          rpcCode: diag.rpcCode ?? undefined,
          selector: diag.selector ?? undefined,
          url: window.location.href,
          wallet: walletClient?.account?.address
        })
      }).catch(() => {}); // Log atılamazsa sessiz kal, döngüye girme

      console.error(`[ArafContract] ${functionName} işlemi başarısız:`, errorMessage);
      throw error; // Hatanın üst katmanlara da iletilmesi için
    }
  }, [walletClient, publicClient, _validateChain, chainId]); // Sabitler dependency array'den kaldırıldı.

  // ── Kontrat Fonksiyonları ─────────────────────────────────────────────────

  const registerWallet = useCallback(() =>
    writeContract("registerWallet"), [writeContract]);

  const createSellOrder = useCallback(
    (token, totalAmount, minFillAmount, tier, orderRef, paymentRiskLevel = "MEDIUM") =>
      writeContract("createSellOrder", [token, totalAmount, minFillAmount, tier, orderRef, normalizePaymentRiskLevelInput(paymentRiskLevel)]),
    [writeContract]
  );

  const fillSellOrder = useCallback(
    async (orderId, fillAmount, childTradeRef) => {
      const receipt = await writeContract("fillSellOrder", [orderId, fillAmount, childTradeRef]);
      const args = extractOrderFilledArgs(receipt, orderId, ESCROW_ADDRESS);
      const tradeId = args?.tradeId ? BigInt(args.tradeId) : null;
      rememberFilledTradeId({ wallet: accountAddress, chainId: knownTradesChainId, tradeId });
      return {
        receipt,
        tradeId,
      };
    },
    [writeContract, accountAddress, knownTradesChainId]
  );

  const cancelSellOrder = useCallback(
    (orderId) => writeContract("cancelSellOrder", [orderId]),
    [writeContract]
  );

  const createBuyOrder = useCallback(
    (token, totalAmount, minFillAmount, tier, orderRef, paymentRiskLevel = "MEDIUM") =>
      writeContract("createBuyOrder", [token, totalAmount, minFillAmount, tier, orderRef, normalizePaymentRiskLevelInput(paymentRiskLevel)]),
    [writeContract]
  );

  const fillBuyOrder = useCallback(
    async (orderId, fillAmount, childTradeRef) => {
      const receipt = await writeContract("fillBuyOrder", [orderId, fillAmount, childTradeRef]);
      const args = extractOrderFilledArgs(receipt, orderId, ESCROW_ADDRESS);
      const tradeId = args?.tradeId ? BigInt(args.tradeId) : null;
      rememberFilledTradeId({ wallet: accountAddress, chainId: knownTradesChainId, tradeId });
      return {
        receipt,
        tradeId,
      };
    },
    [writeContract, accountAddress, knownTradesChainId]
  );

  const cancelBuyOrder = useCallback(
    (orderId) => writeContract("cancelBuyOrder", [orderId]),
    [writeContract]
  );

  const reportPayment = useCallback((tradeId, ipfsHash) =>
    writeContract("reportPayment", [tradeId, ipfsHash]), [writeContract]);

  const releaseFunds = useCallback((tradeId) =>
    writeContract("releaseFunds", [tradeId]), [writeContract]);

  const challengeTrade = useCallback((tradeId) =>
    writeContract("challengeTrade", [tradeId]), [writeContract]);

  const autoRelease = useCallback((tradeId) =>
    writeContract("autoRelease", [tradeId]), [writeContract]);

  const burnExpired = useCallback((tradeId) =>
    writeContract("burnExpired", [tradeId]), [writeContract]);

  const pingMaker = useCallback((tradeId) =>
    writeContract("pingMaker", [tradeId]), [writeContract]);

  const pingTakerForChallenge = useCallback((tradeId) =>
    writeContract("pingTakerForChallenge", [tradeId]), [writeContract]);

  const decayReputation = useCallback((wallet) =>
    writeContract("decayReputation", [wallet]), [writeContract]);

  // ── Partial Settlement (Faz 2 Core) ──
  /**
   * [TR] On-chain split settlement teklifi oluşturur.
   * [EN] Creates an on-chain split settlement proposal.
   */
  const proposeSettlement = useCallback((tradeId, makerShareBps, expiresAt) =>
    writeContract("proposeSettlement", [
      normalizeTradeIdOrThrow(tradeId),
      normalizeMakerShareBpsOrThrow(makerShareBps),
      normalizeUnixSecondsOrThrow(expiresAt),
    ]), [writeContract]);

  /**
   * [TR] Karşı taraf aktif settlement teklifini reddeder.
   * [EN] Counterparty rejects active settlement proposal.
   */
  const rejectSettlement = useCallback((tradeId) =>
    writeContract("rejectSettlement", [normalizeTradeIdOrThrow(tradeId)]), [writeContract]);

  /**
   * [TR] Teklif sahibi aktif settlement teklifini geri çeker.
   * [EN] Proposer withdraws active settlement proposal.
   */
  const withdrawSettlement = useCallback((tradeId) =>
    writeContract("withdrawSettlement", [normalizeTradeIdOrThrow(tradeId)]), [writeContract]);

  /**
   * [TR] Süresi dolmuş settlement teklifini expire eder.
   * [EN] Expires a timed-out settlement proposal.
   */
  const expireSettlement = useCallback((tradeId) =>
    writeContract("expireSettlement", [normalizeTradeIdOrThrow(tradeId)]), [writeContract]);

  /**
   * [TR] Karşı taraf aktif settlement teklifini kabul edip split payout'u finalize eder.
   * [EN] Counterparty accepts active settlement proposal and finalizes split payout.
   */
  const acceptSettlement = useCallback((tradeId, expectedProposalId) =>
    writeContract("acceptSettlement", [
      normalizeTradeIdOrThrow(tradeId),
      normalizeProposalIdOrThrow(expectedProposalId),
    ]), [writeContract]);

  // ── ERC-20 Token Onayı ──
  /**
   *ERC-20 approve — create/fill order akışlarında zorunlu.
   *
   * Kontrat safeTransferFrom kullanır; bu işlem için önce token sahibinin
   * ESCROW_ADDRESS'e yeterli allowance vermesi gerekir.
   *
   * @param {string}  tokenAddress   USDT/USDC adresi
   * @param {bigint}  amount         Onaylanacak miktar (token decimals cinsinden)
   * @returns {Promise<Receipt>}
   */
  const approveToken = useCallback(async (tokenAddress, amount) => {
    if (!walletClient) throw new Error("İşlem için aktif wallet client bulunamadı. Cüzdan bağlantınızı ve oturum imzanızı kontrol edin.");
    _validateChain();
    if (!_isValidAddress) throw new Error("VITE_ESCROW_ADDRESS tanımlı değil.");

    try {
      const approveArgs = [getAddress(ESCROW_ADDRESS), amount];
      const txParams = await prepareTxParams({
        publicClient, account: walletClient.account?.address,
        address: getAddress(tokenAddress), abi: ERC20_ABI, functionName: 'approve', args: approveArgs,
      });
      const hash = await walletClient.writeContract({
        address: getAddress(tokenAddress),
        abi: ERC20_ABI,
        functionName: 'approve',
        args: approveArgs,
        ...txParams,
        ...BUILDER_SUFFIX_PARAMS,
      });
      return assertReceiptSucceeded(await publicClient.waitForTransactionReceipt({ hash }), 'approve');
    } catch (error) {
      decorateContractError(error);
      // Token Onayı iptallerini backend'e logla
      const errorMessage = error.shortMessage || error.message || "Bilinmeyen Onay Hatası";
      const logUrl = resolveClientErrorLogUrl();
      if (!isUserRejection(error) && !error?.arafPreflight) fetch(logUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          level: "ERROR",
          message: `[TOKEN-APPROVE-REVERT] ${errorMessage}`,
          url: window.location.href,
          wallet: walletClient.account.address
        })
      }).catch(() => {});
      throw error;
    }
  }, [walletClient, publicClient, _validateChain]);

  /**
   * Token kontratından test bakiyesi basar.
   */
  const mintToken = useCallback(async (tokenAddress) => {
    if (!walletClient) throw new Error("İşlem için aktif wallet client bulunamadı. Cüzdan bağlantınızı ve oturum imzanızı kontrol edin.");
    if (!isMintTokenEnabled()) {
      throw new Error("Musluk yalnız testnet'te kullanılabilir (mainnet'te test faucet (mint) devre dışıdır).");
    }
    if (!isFaucetChainId(chainId)) {
      throw new Error("Musluk yalnız Base Sepolia (84532) veya Hardhat (31337) ağında kullanılabilir. Cüzdan ağınızı değiştirin.");
    }
    if (!isConfiguredTestToken(tokenAddress)) {
      throw new Error("Bu adres yapılandırılmış bir test token'ı değil; mint denenmedi.");
    }
    _validateChain();
    
    try {
      const mintAbi = parseAbi(['function mint()']); // Sabit parametresiz mint işlemi
      const txParams = await prepareTxParams({
        publicClient, account: walletClient.account?.address,
        address: getAddress(tokenAddress), abi: mintAbi, functionName: 'mint', args: [],
      });
      const hash = await walletClient.writeContract({
        address: getAddress(tokenAddress),
        abi: mintAbi,
        functionName: 'mint',
        ...txParams,
        ...BUILDER_SUFFIX_PARAMS,
      });
      return assertReceiptSucceeded(await publicClient.waitForTransactionReceipt({ hash }), 'mint');
    } catch (error) {
       // Faucet iptallerini backend'e logla
       const errorMessage = error.shortMessage || error.message || "Bilinmeyen Faucet Hatası";
       const logUrl = resolveClientErrorLogUrl();
       if (!isUserRejection(error) && !error?.arafPreflight) fetch(logUrl, {
         method: 'POST',
         headers: { 'Content-Type': 'application/json' },
         body: JSON.stringify({
           level: "ERROR",
           message: `[FAUCET-REVERT] ${errorMessage}`,
           url: window.location.href,
           wallet: walletClient.account.address
         })
       }).catch(() => {});
       throw error;
    }
  }, [walletClient, publicClient, _validateChain, chainId]);
 /**
   * Mevcut allowance'ı okur — approve gerekip gerekmediğini anlamak için.
   * @param {string} tokenAddress
   * @param {string} ownerAddress
   * @returns {Promise<bigint>}
   */
  const getAllowance = useCallback(async (tokenAddress, ownerAddress) => {
    if (!_isValidAddress) return BigInt(0);
    try {
      return await publicClient.readContract({
        address: getAddress(tokenAddress),
        abi: ERC20_ABI,
        functionName: 'allowance',
        args: [getAddress(ownerAddress), getAddress(ESCROW_ADDRESS)],
      });
    } catch {
      return BigInt(0);
    }
  }, [publicClient]);

  /**
   * Cüzdanın token bakiyesini okur. Okunamazsa null (bilinmiyor; işlemi engellememeli, 0n DEĞİL).
   * @returns {Promise<bigint|null>}
   */
  const getTokenBalance = useCallback(async (tokenAddress, ownerAddress) => {
    try {
      if (!_isValidAddress) return null;
      return await publicClient.readContract({
        address: getAddress(tokenAddress),
        abi: ERC20_ABI,
        functionName: 'balanceOf',
        args: [getAddress(ownerAddress)],
      });
    } catch {
      return null;
    }
  }, [publicClient]);

  /**
   * Token decimals değerini on-chain okur.
   * Decimals okunamazsa veya güvenli aralık dışındaysa işlem bloklanır.
   *
   * @param {string} tokenAddress
   * @returns {Promise<number>}
   */
  const getTokenDecimals = useCallback(async (tokenAddress) => {
    if (!_isValidAddress) {
      throw new Error("Escrow contract address is not configured.");
    }

    try {
      const decimals = await publicClient.readContract({
        address: getAddress(tokenAddress),
        abi: ERC20_ABI,
        functionName: 'decimals',
      });

      return normalizeTokenDecimalsOrThrow(decimals);
    } catch (error) {
      throw new Error(error?.message || "Token decimals could not be read safely.", { cause: error });
    }
  }, [publicClient]);

  // ── EIP-712 Cancel İmzalama ───────────────────────────────────────────────

  /**
   * Karşılıklı iptal onayı. Her taraf kendi işlemini gönderir; ikinci onay iptali yürütür.
   * msg.sender kimliği kanıtladığı için ayrı bir EIP-712 imzası gerekmez.
   * [EN] Mutual-cancel consent. Each party sends its own tx; the second consent executes the cancel.
   */
  const proposeOrApproveCancel = useCallback((tradeId) =>
    writeContract("proposeOrApproveCancel", [BigInt(tradeId)]),
  [writeContract]);

  /**
   * [TR] Kendi iptal onayını geri çeker (karşı taraf ikinci onayı vermeden önce).
   * [EN] Withdraws the caller's own cancel consent (before the counterparty's second consent).
   */
  const revokeCancel = useCallback((tradeId) =>
    writeContract("revokeCancel", [BigInt(tradeId)]),
  [writeContract]);

  /**
   * LOCKED trade'de ödeme penceresi (48 saat) dolduysa kilidi çözer.
   * [EN] Unwinds a LOCKED trade once the 48h payment window has passed.
   */
  const expirePaymentWindow = useCallback((tradeId) =>
    writeContract("expirePaymentWindow", [BigInt(tradeId)]),
  [writeContract]);

  return {
    // Temel işlemler
    registerWallet,
    createSellOrder,
    fillSellOrder,
    cancelSellOrder,
    createBuyOrder,
    fillBuyOrder,
    cancelBuyOrder,
    reportPayment,
    releaseFunds,
    challengeTrade,
    autoRelease,
    burnExpired,
    expirePaymentWindow,
    pingMaker, // App.jsx için export listesine eklendi
    pingTakerForChallenge, //App.jsx için export listesine eklendi
    decayReputation,
    proposeOrApproveCancel,
    revokeCancel,
    proposeSettlement,
    rejectSettlement,
    withdrawSettlement,
    expireSettlement,
    acceptSettlement,
  
    getCurrentAmounts: useCallback(
      async (tradeId) => {
        if (!_isValidAddress) return null;
        try {
          return normalizeCurrentAmounts(await publicClient.readContract({
            address: getAddress(ESCROW_ADDRESS),
            abi: ArafEscrowABI,
            functionName: 'getCurrentAmounts',
            args: [BigInt(tradeId)],
          }));
        } catch (err) {
          console.error('[ArafContract] getCurrentAmounts hatası:', err.message);
          return null;
        }
      },
      [publicClient]
    ),
    getSettlementProposal: useCallback(
      async (tradeId) => {
        if (!_isValidAddress) return null;
        try {
          return await publicClient.readContract({
            address: getAddress(ESCROW_ADDRESS),
            abi: ArafEscrowABI,
            functionName: 'getSettlementProposal',
            args: [BigInt(tradeId)],
          });
        } catch (err) {
          console.error('[ArafContract] getSettlementProposal hatası:', err.message);
          return null;
        }
      },
      [publicClient]
    ),
    getPaused: useCallback(
      async () => {
        if (!_isValidAddress) return null;
        try {
          return await publicClient.readContract({
            address: getAddress(ESCROW_ADDRESS),
            abi: ArafEscrowABI,
            functionName: 'paused',
          });
        } catch (err) {
          console.error("[ArafContract] paused okuma hatası:", err.message);
          return null;
        }
      },
      [publicClient]
    ),
    //antiSybilCheck artık 3 değer döndürüyor (aged, funded, cooldownOk)
    antiSybilCheck: useCallback(
      async (address) => {
        if (!_isValidAddress) return null;
        try {
          return await publicClient.readContract({
            address: getAddress(ESCROW_ADDRESS),
            abi: ArafEscrowABI,
            functionName: 'antiSybilCheck',
            args: [getAddress(address)],
          });
        } catch (err) {
          console.error("[ArafContract] antiSybilCheck hatası:", err.message);
          return null;
        }
      },
      [publicClient]
    ),
    getCooldownRemaining: useCallback(
      async (address) => {
        requireEscrowConfigured();
        return publicClient.readContract({
          address: getAddress(ESCROW_ADDRESS),
          abi: ArafEscrowABI,
          functionName: 'getCooldownRemaining',
          args: [getAddress(address)],
        });
      },
      [publicClient]
    ),
    getWalletRegisteredAt: useCallback(
      async (address) => {
        // [TR] Hata 0n'e çevrilmez: 0n "kayıtsız" demektir; okunamayan durum çağırana fırlatılır.
        requireEscrowConfigured();
        return publicClient.readContract({
          address: getAddress(ESCROW_ADDRESS),
          abi: ArafEscrowABI,
          functionName: 'walletRegisteredAt',
          args: [getAddress(address)],
        });
      },
      [publicClient]
    ),
    getTakerFeeBps: useCallback(
      async () => {
        requireEscrowConfigured();
        const feeConfig = await publicClient.readContract({
          address: getAddress(ESCROW_ADDRESS),
          abi: ArafEscrowABI,
          functionName: 'getFeeConfig',
        });
        const takerFee = typeof feeConfig?.currentTakerFeeBps !== 'undefined'
          ? feeConfig.currentTakerFeeBps
          : feeConfig?.[0];
        if (takerFee === undefined || takerFee === null) throw new Error('getFeeConfig yanıtı geçersiz.');
        return BigInt(takerFee);
      },
      [publicClient]
    ),
    /**
     * Adres geçersizse null döner — caller tarafında handle edilmeli.
     */
    getReputation: useCallback(
      async (address) => {
        // Guard — ESCROW_ADDRESS tanımsızsa null döndür
        if (!_isValidAddress) {
          console.warn("[ArafContract] getReputation: ESCROW_ADDRESS tanımsız, null döndürülüyor.");
          return null;
        }
        try {
          const rawReputation = await publicClient.readContract({
            address: getAddress(ESCROW_ADDRESS),
            abi: ArafEscrowABI,
            functionName: 'getReputation',
            args: [getAddress(address)],
          });
          const normalized = normalizeV3Reputation(rawReputation);
          if (!normalized) {
            console.error('[ArafContract] getReputation V3 response malformed or stale shape detected.');
            return null;
          }
          return normalized;
        } catch (err) {
          console.error("[ArafContract] getReputation hatası:", err.message);
          return null;
        }
      },
      [publicClient]
    ),
    
    getFirstSuccessfulTradeAt: useCallback(
      async (address) => {
        requireEscrowConfigured();
        return publicClient.readContract({
          address: getAddress(ESCROW_ADDRESS),
          abi: ArafEscrowABI,
          functionName: 'getFirstSuccessfulTradeAt',
          args: [getAddress(address)],
        });
      },
      [publicClient]
    ),
    //Token onayı — create/fill order akışlarında zorunlu
    mintToken,
    approveToken,
    getAllowance,
    getTokenBalance,
    getTokenDecimals,
    //getTrade on-chain okuma — backend bağımlılığını azaltır
    getTrade: useCallback(
      async (tradeId) => {
        if (!_isValidAddress) return null;
        try {
          return await publicClient.readContract({
            address: getAddress(ESCROW_ADDRESS),
            abi: ArafEscrowABI,
            functionName: 'getTrade',
            args: [BigInt(tradeId)],
          });
        } catch (err) {
          console.error('[ArafContract] getTrade hatası:', err.message);
          return null;
        }
      },
      [publicClient]
    ),
    // [TR] Yedek görünüm toplu okuyucusu; multicall yoksa null (çağıran tek tek okur).
    getTradesBatch: useCallback(
      async (tradeIds) => {
        if (!_isValidAddress) return null;
        try {
          return await readTradesBatch(publicClient, tradeIds);
        } catch (err) {
          console.error('[ArafContract] getTradesBatch hatası:', err.message);
          return null;
        }
      },
      [publicClient]
    ),
    // [TR] En son emir id'si (yedek emir listesi buradan geriye tarar). [EN] Latest order id.
    getOrderCounter: useCallback(
      async () => {
        if (!_isValidAddress) return null;
        try {
          return await publicClient.readContract({
            address: getAddress(ESCROW_ADDRESS),
            abi: ESCROW_ADMIN_ABI,
            functionName: 'orderCounter',
          });
        } catch (err) {
          console.error('[ArafContract] getOrderCounter hatası:', err.message);
          return null;
        }
      },
      [publicClient]
    ),
    getOrder: useCallback(
      async (orderId) => {
        if (!_isValidAddress) return null;
        try {
          return await publicClient.readContract({
            address: getAddress(ESCROW_ADDRESS),
            abi: ArafEscrowABI,
            functionName: 'getOrder',
            args: [BigInt(orderId)],
          });
        } catch (err) {
          console.error('[ArafContract] getOrder hatası:', err.message);
          return null;
        }
      },
      [publicClient]
    ),
  };
}
