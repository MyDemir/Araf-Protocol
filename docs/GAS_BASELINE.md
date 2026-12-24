# Gas baseline / Gas ölçümü

Measured with `npm --prefix contracts run gas:baseline` (Hardhat network, production wiring: escrow treasury =
ArafRevenueVault, rewards connected, warm wallets, median of repeated runs). Values are `gasUsed`.

`npm --prefix contracts run gas:baseline` ile ölçüldü (üretim bağlantısı: escrow treasury = RevenueVault,
rewards bağlı, ısınmış cüzdanlar, tekrarların medyanı). Değerler `gasUsed`'dır.

> Güncel değerler / Current values: "Launch gate (2026-12-23)" bölümündeki tablo / table (en altta / at the bottom).
> "Epoch reward share is automatic (2026-12-24)" bölümündeki "After" satırları bu tabloyu günceller / its "After"
> rows supersede that table.

## Storage packing (2026-09)

- Trade: 18 → 9 slots. ids `uint64`, timestamps `uint64` packed with the snapshot/state slot; cancel and ping
  flags share one slot. Reporting payment and challenging no longer open new slots.
- The receipt hash is no longer copied into storage (≈66k gas per report); its canonical record is the
  `PaymentReported` event, which the backend already mirrors. No contract decision ever read it.
- Order: `id` shares the owner/side slot. Terminal snapshot: outcome + terminalAt share a slot.
- Tier 2+ fills skip the `lastTradeAt` write (cooldown only applies to Tier 0/1 orders).
- Field order is unchanged, so every getter keeps its ABI word order apart from the removed `ipfsReceiptHash`.

Full clean Tier 2 lifecycle (create + fill + report + release): **991,978 → 809,929 gas
(-18.4%)**.

| Operation | Before | After | Δ gas | Δ % |
|---|---:|---:|---:|---:|
| `createSellOrder_t0` | 277,101 | 255,028 | -22,073 | -8.0% |
| `fillSellOrder_t0` | 245,345 | 201,383 | -43,962 | -17.9% |
| `reportPayment_t0` | 126,600 | 37,696 | -88,904 | -70.2% |
| `releaseFunds_t0` | 234,166 | 212,134 | -22,032 | -9.4% |
| `createSellOrder_t2` | 299,653 | 277,580 | -22,073 | -7.4% |
| `fillSellOrder_t2` | 303,311 | 254,271 | -49,040 | -16.2% |
| `reportPayment_t2` | 126,600 | 37,696 | -88,904 | -70.2% |
| `releaseFunds_t2` | 262,414 | 240,382 | -22,032 | -8.4% |
| `createBuyOrder_t2` | 284,741 | 262,653 | -22,088 | -7.8% |
| `fillBuyOrder_t2` | 318,076 | 268,934 | -49,142 | -15.4% |
| `fillSellOrder_t2_partial` | 310,333 | 261,293 | -49,040 | -15.8% |
| `pingTakerForChallenge` | 79,907 | 53,841 | -26,066 | -32.6% |
| `challengeTrade` | 62,400 | 36,193 | -26,207 | -42.0% |
| `proposeSettlement` | 144,813 | 144,813 | +0 | +0.0% |
| `acceptSettlement` | 319,400 | 295,202 | -24,198 | -7.6% |
| `pingMaker` | 79,995 | 53,861 | -26,134 | -32.7% |
| `autoRelease` | 316,960 | 292,948 | -24,012 | -7.6% |
| `proposeOrApproveCancel_first` | 52,962 | 35,959 | -17,003 | -32.1% |
| `proposeOrApproveCancel_final` | 213,575 | 208,780 | -4,795 | -2.2% |
| `expirePaymentWindow` | 269,145 | 245,105 | -24,040 | -8.9% |
| `burnExpired` | 251,000 | 226,772 | -24,228 | -9.7% |
| `recordTradeOutcome_single` | 159,834 | 149,406 | -10,428 | -6.5% |
| `recordTradeOutcomes_batch10` | 705,946 | 601,666 | -104,280 | -14.8% |
| `recordTradeOutcomes_perTrade` | 70,595 | 60,167 | -10,428 | -14.8% |
| `finalizeEpochToken` | 58,688 | 58,688 | +0 | +0.0% |
| `claim` | 126,626 | 126,626 | +0 | +0.0% |

## Security fixes + library split (2026-09, fix/kontrat-guvenlik)

Changes: G1 (terminal fee snapshot 3 → 2 slots, `uint128` fees), G2 (vault intent handshake in transient storage),
G3 (rewards durations are constants), G4 (treasury/code-length cache), G9 (`unchecked ++i`), G10 (single
`maxAllowedTier` write). Security fixes add work on some paths: K3/K6 read the effective tier of both order owner
and filler at fill time (cold reputation/threshold slots of a second wallet, ≈+19k on sell fills), and the
reputation/payout logic now runs in linked libraries (`ArafReputationLib`, `ArafSettlementLib`) via DELEGATECALL
(≈2.6k cold-address + ABI copy per call). Terminal paths with fees still net ≈-18k thanks to G1; zero-fee terminal
paths (LOCKED mutual cancel, burn) pay the library overhead without a G1 saving.

Güvenlik düzeltmeleri bazı yollara iş ekler: K3/K6 fill anında hem order sahibinin hem filler'ın efektif tier'ını
okur (ikinci cüzdanın soğuk slotları, satış fill'inde ≈+19k); reputation/payout mantığı DELEGATECALL ile linkli
library'lerde çalışır (çağrı başına ≈2,6k). Ücretli terminal yollar G1 sayesinde net ≈-18k.

| Operation | Before | After | Δ gas | Δ % |
|---|---:|---:|---:|---:|
| `createSellOrder_t0` | 255,028 | 255,330 | +302 | +0.1% |
| `fillSellOrder_t0` | 201,383 | 203,737 | +2,354 | +1.2% |
| `reportPayment_t0` | 37,696 | 37,844 | +148 | +0.4% |
| `releaseFunds_t0` | 212,134 | 193,967 | -18,167 | -8.6% |
| `createSellOrder_t2` | 277,580 | 277,883 | +303 | +0.1% |
| `fillSellOrder_t2` | 254,271 | 273,545 | +19,274 | +7.6% |
| `reportPayment_t2` | 37,696 | 37,844 | +148 | +0.4% |
| `releaseFunds_t2` | 240,382 | 221,994 | -18,388 | -7.6% |
| `createBuyOrder_t2` | 262,653 | 262,940 | +287 | +0.1% |
| `fillBuyOrder_t2` | 268,934 | 276,760 | +7,826 | +2.9% |
| `fillSellOrder_t2_partial` | 261,293 | 280,566 | +19,273 | +7.4% |
| `pingTakerForChallenge` | 53,841 | 53,893 | +52 | +0.1% |
| `challengeTrade` | 36,193 | 36,275 | +82 | +0.2% |
| `proposeSettlement` | 144,813 | 147,015 | +2,202 | +1.5% |
| `acceptSettlement` | 295,202 | 276,924 | -18,278 | -6.2% |
| `pingMaker` | 53,861 | 53,915 | +54 | +0.1% |
| `autoRelease` | 292,948 | 274,702 | -18,246 | -6.2% |
| `proposeOrApproveCancel_first` | 35,959 | 35,986 | +27 | +0.1% |
| `proposeOrApproveCancel_final` | 208,780 | 219,217 | +10,437 | +5.0% |
| `expirePaymentWindow` | 245,105 | 228,119 | -16,986 | -6.9% |
| `burnExpired` | 226,772 | 229,653 | +2,881 | +1.3% |
| `recordTradeOutcome_single` | 149,406 | 142,975 | -6,431 | -4.3% |
| `recordTradeOutcomes_batch10` | 601,666 | 573,356 | -28,310 | -4.7% |
| `recordTradeOutcomes_perTrade` | 60,167 | 57,336 | -2,831 | -4.7% |
| `finalizeEpochToken` | 58,688 | 54,461 | -4,227 | -7.2% |
| `claim` | 126,626 | 120,223 | -6,403 | -5.1% |

## K2(B) "ping lapses" (2026-10, fix/kontrat-k2-ping-duser)

`challengeTrade` is maker-only again and gets one extra timestamp comparison (`ChallengeWindowExpired`);
`pingMaker` checks the maker ping's age before `ConflictingPingPath`. No new storage. Other rows move by
±22–220 gas only because the function dispatcher layout shifted (new `MAKER_CHALLENGE_WINDOW` getter).
ArafEscrow runtime bytecode: 22,175 → 22,061 bytes (EIP-170 limit 24,576).

`challengeTrade` yeniden yalnız maker'a açık ve tek bir ek zaman karşılaştırması yapar; `pingMaker`
`ConflictingPingPath`'ten önce maker pinginin yaşına bakar. Yeni storage yok. Diğer satırlardaki ±22–220 gaz
fark yalnız dispatcher yerleşiminin kaymasındandır.

| Operation | Before | After | Δ gas | Δ % |
|---|---:|---:|---:|---:|
| `createSellOrder_t0` | 255,330 | 255,243 | -87 | -0.0% |
| `fillSellOrder_t0` | 203,737 | 203,737 | +0 | +0.0% |
| `reportPayment_t0` | 37,844 | 37,866 | +22 | +0.1% |
| `releaseFunds_t0` | 193,967 | 193,989 | +22 | +0.0% |
| `createSellOrder_t2` | 277,883 | 277,796 | -87 | -0.0% |
| `fillSellOrder_t2` | 273,545 | 273,327 | -218 | -0.1% |
| `reportPayment_t2` | 37,844 | 37,866 | +22 | +0.1% |
| `releaseFunds_t2` | 221,994 | 222,016 | +22 | +0.0% |
| `createBuyOrder_t2` | 262,940 | 262,853 | -87 | -0.0% |
| `fillBuyOrder_t2` | 276,760 | 276,564 | -196 | -0.1% |
| `fillSellOrder_t2_partial` | 280,566 | 280,348 | -218 | -0.1% |
| `pingTakerForChallenge` | 53,893 | 53,915 | +22 | +0.0% |
| `challengeTrade` | 36,275 | 36,409 | +134 | +0.4% |
| `proposeSettlement` | 147,015 | 147,037 | +22 | +0.0% |
| `acceptSettlement` | 276,924 | 276,946 | +22 | +0.0% |
| `pingMaker` | 53,915 | 53,954 | +39 | +0.1% |
| `autoRelease` | 274,702 | 274,724 | +22 | +0.0% |
| `proposeOrApproveCancel_first` | 35,986 | 36,008 | +22 | +0.1% |
| `proposeOrApproveCancel_final` | 219,217 | 219,239 | +22 | +0.0% |
| `expirePaymentWindow` | 228,119 | 228,141 | +22 | +0.0% |
| `burnExpired` | 229,653 | 229,675 | +22 | +0.0% |
| `recordTradeOutcome_single` | 142,975 | 142,975 | +0 | +0.0% |
| `recordTradeOutcomes_batch10` | 573,356 | 573,356 | +0 | +0.0% |
| `recordTradeOutcomes_perTrade` | 57,336 | 57,336 | +0 | +0.0% |
| `finalizeEpochToken` | 54,461 | 54,461 | +0 | +0.0% |
| `claim` | 120,223 | 120,223 | +0 | +0.0% |

## Re-verification (2026-10-06) / Yeniden doğrulama

`gasBaseline.js` was re-run on the current code (base `d154fe8`, solc 0.8.24 via solc-js, `viaIR`, optimizer 200
runs, `cancun`). All 26 rows match the "After" column of the K2(B) table above exactly. Runtime bytecode sizes:
`ArafEscrow` 22,061, `ArafReputationLib` 4,705, `ArafSettlementLib` 2,168, `ArafRevenueVault` 6,547, `ArafRewards`
7,215 bytes (EIP-170 limit 24,576).

`gasBaseline.js` güncel kodda yeniden çalıştırıldı; 26 satırın tamamı yukarıdaki K2(B) tablosunun "After"
sütunuyla birebir aynı. Bytecode boyutları yukarıdaki gibidir.

## Considered and not done / Değerlendirilip yapılmayanlar

- Shrinking `ReputationUpdated`: saves ≈2.5k gas per event but the backend would then need an RPC read per
  event to mirror counters (more infrastructure load). Kept.
- Moving analytics counters off-chain: they live in slots that are already written on every outcome, so the
  saving is near zero while the backend would become a source of truth. Kept on-chain.
- `Math.mulDiv` in reward weight: the product cannot overflow (6-decimal notional × 25,000 × 13,000). Not needed.
- Batch claim: with a 30-day epoch and a 7-day claim window at most one epoch is claimable at a time.
- `uint128` amounts: would save a further ~22–44k per fill/order but exceeded the 24,576-byte EIP-170 limit.

## Buy order wallet-age relaxation (2026-10-20) / Alış emri cüzdan yaşı gevşetmesi

- `createBuyOrder` no longer checks the 2-day wallet age; it still checks ban, registration (`WalletTooYoung` when
  never registered), DUST and cooldown, in that order. `fillBuyOrder` still runs the full `_enforceTakerEntry`,
  so an under-age owner's order is rejected there with `WalletTooYoung`.
- `createBuyOrder` artık 2 günlük cüzdan yaşına bakmaz; ban, kayıt (hiç kayıt yoksa `WalletTooYoung`), DUST ve
  cooldown kontrolleri bu sırayla sürer. `fillBuyOrder` tam `_enforceTakerEntry` çağırmaya devam eder.

Measured with `npm --prefix contracts run gas:baseline` (3 runs, identical output). Only rows that changed:

| Operation | Before | After | Δ gas | Δ % |
|---|---:|---:|---:|---:|
| `createBuyOrder_t2` | 262,853 | 262,792 | -61 | -0.0% |
| `fillBuyOrder_t2` | 276,564 | 276,635 | +71 | +0.0% |
| `fillSellOrder_t0` | 203,737 | 203,809 | +72 | +0.0% |
| `fillSellOrder_t2` | 273,327 | 273,398 | +71 | +0.0% |
| `fillSellOrder_t2_partial` | 280,348 | 280,419 | +71 | +0.0% |
| `createSellOrder_t2` | 277,796 | 277,795 | -1 | -0.0% |

`createBuyOrder` loses the age comparison but gains the registration check, so the net is -61. The fill paths
gain ~71 gas (extra internal call from splitting the DUST/cooldown part out of `_enforceTakerEntry`).
`createBuyOrder`, yaş karşılaştırmasını kaybedip kayıt kontrolünü kazandığı için net -61 gas; fill yolları ~71
gas artar (DUST/cooldown kısmının ayrı iç fonksiyona alınması).

## Wave 2: setTreasury vault match + decay rule (2026-10-21) / Dalga 2: setTreasury vault eşleşmesi + af kuralı

- K1-02: `setTreasury` now staticcalls `escrow()` on the new treasury and requires `address(this)`
  (`TreasuryEscrowMismatch`). K3-01: `decayReputation` also requires `now > lastNegativeEventAt + cleanPeriod`.
- K1-02: `setTreasury` yeni hazinede `escrow()` çağırıp `address(this)` ister (`TreasuryEscrowMismatch`).
  K3-01: `decayReputation` ayrıca `now > lastNegativeEventAt + cleanPeriod` ister.

`npm --prefix contracts run gas:baseline` before/after: all 26 measured operations are identical (neither function
is on a measured path). / 26 ölçülen işlemin hepsi aynı (iki fonksiyon da ölçülen yolda değil).

The two changed functions, measured separately (Hardhat network, same wiring as the baseline, one ban via five
mutual cancels, decay called after `bannedUntil + cleanPeriod`):

| Operation | Before | After | Δ gas | Δ % |
|---|---:|---:|---:|---:|
| `setTreasury` (vault) | 31,444 | 35,373 | +3,929 | +12.5% |
| `decayReputation` | 58,009 | 58,215 | +206 | +0.4% |

`setTreasury` pays for the external `staticcall` (cold account + the vault's immutable getter); it is a rare
owner call. `lastNegativeEventAt` sits in a separate storage slot, but `ReputationUpdated` already read it in the
same call, so the earlier read only moves the cold access forward (+206 net).
`lastNegativeEventAt` ayrı slotta; `ReputationUpdated` aynı çağrıda zaten okuduğu için soğuk erişim yalnız öne
kayar (net +206).

| Bytecode (deployed) | Before | After | Δ | EIP-170 headroom |
|---|---:|---:|---:|---:|
| `ArafEscrow` | 22,137 | 22,273 | +136 | 2,303 |
| `ArafReputationLib` | 4,705 | 4,732 | +27 | 19,844 |

## Wave 5 contract package (2026-10-21) / Dalga 5 kontrat paketi

Changes: K1-06 (terminal snapshot + reputation before payout), K2-01 (autoRelease cut ≥ release fee), K1-03
(payment-window penalty to maker), K3-02 (fee-0 side gets weight 0), K3-04 (`setRewards` binding check), K3-06
(`outstandingExternalFunding` counter + liability), K3-07 (`SettlementExpired` on overwrite), K3-09 (intent root
cause), K2-07 (`ZeroAddress`), K2-08 (`TokenLimitsUpdated`), K1-07/K2-09 (dead constants removed).
Değişiklikler yukarıdaki maddelerdir; ölçüm aynı betik ve bağlantıyla, değişiklikten önce ve sonra alındı.

| Operation | Before | After | Δ gas | Δ % |
|---|---:|---:|---:|---:|
| `releaseFunds_t0` | 193,989 | 196,141 | +2,152 | +1.1% |
| `releaseFunds_t2` | 222,016 | 224,167 | +2,151 | +1.0% |
| `proposeSettlement` | 147,037 | 147,004 | -33 | -0.0% |
| `acceptSettlement` | 276,946 | 279,135 | +2,189 | +0.8% |
| `autoRelease` | 274,724 | 277,513 | +2,789 | +1.0% |
| `proposeOrApproveCancel_final` | 219,239 | 219,144 | -95 | -0.0% |
| `expirePaymentWindow` | 228,141 | 182,948 | -45,193 | -19.8% |
| `burnExpired` | 229,675 | 231,821 | +2,146 | +0.9% |
| `recordTradeOutcome_single` | 142,975 | 143,043 | +68 | +0.0% |
| `recordTradeOutcomes_batch10` | 573,356 | 574,036 | +680 | +0.1% |
| `recordTradeOutcomes_perTrade` | 57,336 | 57,404 | +68 | +0.1% |
| `finalizeEpochToken` | 54,461 | 54,483 | +22 | +0.0% |

The other 14 measured operations are unchanged (create/fill/report/ping/challenge/claim). Every path that sends
revenue to the vault pays ≈+2.1k: `onArafRevenue` now reads the cold `outstandingExternalFunding[token]` slot
(K3-06). `autoRelease` adds ≈+0.6k for the fee floor (K2-01). `expirePaymentWindow` no longer calls the treasury
(intent + transfer + hook) because the penalty goes to the maker (K1-03). The CEI reorder (K1-06) moves work but
adds no measurable gas. Rewards recording pays +68 per trade for the per-side weight.
Vault'a gelir gönderen her yol ≈+2,1k öder (K3-06 soğuk slot okuması); `autoRelease` ücret tabanı için ≈+0,6k
(K2-01); `expirePaymentWindow` hazineye çağrı yapmadığı için -45k (K1-03).

| Bytecode (deployed) | Before | After | Δ | EIP-170 headroom |
|---|---:|---:|---:|---:|
| `ArafEscrow` | 22,273 | 22,585 | +312 | 1,991 |
| `ArafSettlementLib` | 2,168 | 2,394 | +226 | 22,182 |
| `ArafRevenueVault` | 6,547 | 6,838 | +291 | 17,738 |
| `ArafRewards` | 7,215 | 7,230 | +15 | 17,346 |
| `ArafReputationLib` | 4,732 | 4,732 | +0 | 19,844 |

## Re-verification (2026-10-22) / Yeniden doğrulama

`npm --prefix contracts run gas:baseline` was re-run on main at `071817b` (no `contracts/src` change since the
Wave 5 package). All 26 rows match the "After" columns above exactly (latest value per operation: Wave 5 table for the
12 rows it lists, the buy-order table for `createBuyOrder_t2` / `fillBuyOrder_t2` / `fillSellOrder_*` /
`createSellOrder_t2`, the K2(B) table for the rest). Deployed runtime bytecode sizes match the Wave 5 table:
`ArafEscrow` 22,585, `ArafSettlementLib` 2,394, `ArafRevenueVault` 6,838, `ArafRewards` 7,230, `ArafReputationLib`
4,732 bytes.

`gas:baseline` `071817b` üzerinde yeniden çalıştırıldı (Dalga 5'ten beri `contracts/src` değişmedi); 26 satırın
tamamı yukarıdaki son "After" değerleriyle birebir aynı, bytecode boyutları Dalga 5 tablosuyla aynıdır.

## Treasury pinned per trade (2026-12-23) / Hazine işlem açılışında sabitlenir

BLG-FL-0001 (`efb15d0`): every fill now writes the treasury address to a new storage slot (`tradeTreasury[tradeId]`),
so each fill costs ≈+24k gas. Measured with `npm --prefix contracts run gas:baseline`.

BLG-FL-0001: her fill hazine adresini yeni bir storage slotuna (`tradeTreasury[tradeId]`) yazar; fill başına
≈+24k gas. Aynı komutla ölçüldü.

| Operation | Before | After | Δ gas | Δ % |
|---|---:|---:|---:|---:|
| `fillSellOrder_t0` | 203,809 | 228,100 | +24,291 | +11.9% |
| `fillSellOrder_t2` | 273,398 | 297,907 | +24,509 | +9.0% |
| `fillBuyOrder_t2` | 276,635 | 301,166 | +24,531 | +8.9% |
| `fillSellOrder_t2_partial` | 280,419 | 304,928 | +24,509 | +8.7% |

The other 22 measured operations move by 0 to +177 gas (largest: `autoRelease` 277,513 → 277,690); the tables above
are not restated for them. / Diğer 22 işlem 0 ile +177 gas arasında oynar (en büyüğü `autoRelease`); onlar için
yukarıdaki tablolar yeniden yazılmadı.

## User fee ceiling on create (2026-12-23) / Create'te kullanıcı ücret tavanı

`createSellOrder` / `createBuyOrder` take a new last parameter `uint16 _maxFeeBps`; `_createOrder` reverts with
`FeeAboveMax()` if the current `takerFeeBps` or `makerFeeBps` exceeds it. Both fee slots are now read on every create
(tier 0 sell previously skipped the `makerFeeBps` read), plus one extra calldata word. Measured with
`npm --prefix contracts run gas:baseline`.

`createSellOrder` / `createBuyOrder` yeni son parametre `uint16 _maxFeeBps` alır; güncel `takerFeeBps` ya da
`makerFeeBps` bunu aşarsa `_createOrder` `FeeAboveMax()` ile revert eder. Her create iki ücret slotunu da okur
(tier 0 satış önceden `makerFeeBps` okumuyordu) ve bir calldata kelimesi eklenir. Aynı komutla ölçüldü.

| Operation | Before | After | Δ gas | Δ % |
|---|---:|---:|---:|---:|
| `createSellOrder_t0` | 255,380 | 257,460 | +2,080 | +0.8% |
| `createSellOrder_t2` | 277,932 | 278,012 | +80 | +0.0% |
| `createBuyOrder_t2` | 262,923 | 263,850 | +927 | +0.4% |

The other 23 measured operations move by -22 to +22 gas (dispatch order); fill/settlement paths are unchanged.
/ Diğer 23 işlem -22 ile +22 gas arasında oynar; fill/kapanış yolları değişmez.

| Bytecode (deployed) | Before | After | Δ | EIP-170 headroom |
|---|---:|---:|---:|---:|
| `ArafEscrow` | 22,888 | 23,017 | +129 | 1,559 |

## Launch gate: born paused, wired-vault unpause (2026-12-23) / Açılış şartı: paused doğum, bağlı vault ile unpause

The constructor now ends with `_pause()` and `unpause()` runs the same wiring check as `setTreasury`
(`_requireWiredTreasury`: `treasury.escrow() == address(this)`, else `TreasuryEscrowMismatch`). No trade path changes;
only the constructor, `unpause()` and `setTreasury()` (shared internal helper) are touched.
/ Constructor `_pause()` ile biter; `unpause()` `setTreasury` ile aynı bağlantı kontrolünü yapar. İşlem yolları değişmez.

| Bytecode (deployed) | Before | After | Δ | EIP-170 headroom |
|---|---:|---:|---:|---:|
| `ArafEscrow` | 23,017 | 23,056 | +39 | 1,520 |

Measured from `contracts/artifacts/src/ArafEscrow.sol/ArafEscrow.json` (`deployedBytecode`) after `hardhat compile`,
before = commit `733227e`.

Gas re-measured with `npm --prefix contracts run gas:baseline` on the current code (the script now calls
`escrow.unpause()` after `setTreasury(vault)`). These are the current values for all 26 operations. Against the latest
values in the two 2026-12-23 sections above, the listed rows match exactly except `fillBuyOrder_t2`
(301,166 -> 301,188, +22; dispatch order, within the fee-ceiling change's stated range).
/ Betik artık `setTreasury(vault)` sonrası `escrow.unpause()` çağırıyor; aynı komutla yeniden ölçüldü. Aşağıdakiler
26 işlemin güncel değerleridir. Yukarıdaki iki 2026-12-23 bölümünde listelenen satırlar birebir aynı; yalnız
`fillBuyOrder_t2` +22 (dispatch sırası).

| Operation | Current |
|---|---:|
| `createSellOrder_t0` | 257,460 |
| `fillSellOrder_t0` | 228,100 |
| `reportPayment_t0` | 37,866 |
| `releaseFunds_t0` | 196,205 |
| `createSellOrder_t2` | 278,012 |
| `fillSellOrder_t2` | 297,907 |
| `reportPayment_t2` | 37,866 |
| `releaseFunds_t2` | 224,231 |
| `createBuyOrder_t2` | 263,850 |
| `fillBuyOrder_t2` | 301,188 |
| `fillSellOrder_t2_partial` | 304,928 |
| `pingTakerForChallenge` | 53,937 |
| `challengeTrade` | 36,453 |
| `proposeSettlement` | 147,010 |
| `acceptSettlement` | 279,202 |
| `pingMaker` | 53,976 |
| `autoRelease` | 277,690 |
| `proposeOrApproveCancel_first` | 36,030 |
| `proposeOrApproveCancel_final` | 219,224 |
| `expirePaymentWindow` | 183,037 |
| `burnExpired` | 231,885 |
| `recordTradeOutcome_single` | 143,043 |
| `recordTradeOutcomes_batch10` | 574,036 |
| `recordTradeOutcomes_perTrade` | 57,404 |
| `finalizeEpochToken` | 54,483 |
| `claim` | 120,223 |

## Epoch reward share is automatic (2026-12-24) / Dönemin geliri o döneme

`ArafRevenueVault.onArafRevenue` now also books the reward share into `rewardByEpoch[block.timestamp / 30 days][token]`
(one extra mapping write per revenue event). `ArafRewards.allocateEpochRewards` (owner-only) is removed;
`finalizeEpochToken` (permissionless) pulls the epoch's sponsor funding + reward share in one `transferEpochAllocation`.
The old flow needed two transactions per epoch/token (owner allocate + finalize); the new one needs one.
/ Vault her gelirde ödül payını ayrıca `rewardByEpoch`'a yazar (gelir başına bir ek mapping yazımı). Owner'ın
`allocateEpochRewards`'ı kalktı; herkese açık `finalizeEpochToken` dönemin sponsor fonu + ödül payını tek transferle çeker.

Measured with `npm --prefix contracts run gas:baseline`; before = commit `1f61e68` sources with the script's
`allocateEpochRewards` call wrapped in `measure` (not committed), after = this change.

| Operation | Before | After | Δ gas | Δ % |
|---|---:|---:|---:|---:|
| `releaseFunds_t0` | 196,205 | 201,492 | +5,287 | +2.7% |
| `releaseFunds_t2` | 224,231 | 229,518 | +5,287 | +2.4% |
| `acceptSettlement` | 279,202 | 284,489 | +5,287 | +1.9% |
| `autoRelease` | 277,690 | 282,977 | +5,287 | +1.9% |
| `burnExpired` | 231,885 | 254,272 | +22,387 | +9.7% |
| `allocateEpochRewards` (removed) | 119,513 | — | -119,513 | — |
| `finalizeEpochToken` | 54,483 | 124,547 | +70,064 | +128.6% |
| allocate + finalize per epoch/token | 173,996 | 124,547 | -49,449 | -28.4% |

- +5,287 is a warm-epoch write (slot already non-zero this epoch); `burnExpired` is measured after time jumps and pays
  the first (zero → non-zero) write of its epoch slot, ≈+22.4k. Every epoch/token pays that once on its first revenue.
  / +5.287 dönem slotu zaten doluyken; `burnExpired` dönem slotunun ilk yazımını öder (≈+22,4k), her dönem/token bir kez.
- `finalizeEpochToken` before had nothing to pull (owner had already allocated); now it carries the transfer.
  / Önceki finalize çekecek şey bulmuyordu (owner önceden tahsis etmişti); şimdi transferi finalize yapar.
- Other rows: `recordTradeOutcome_single` and `claim` -22 (dispatch order); the rest are identical.
  / Diğer satırlar aynı; `recordTradeOutcome_single` ve `claim` -22 (dispatch sırası).

| Bytecode (deployed) | Before | After | Δ |
|---|---:|---:|---:|
| `ArafRevenueVault` | 6,838 | 7,141 | +303 |
| `ArafRewards` | 7,230 | 6,836 | -394 |
| `ArafEscrow` | 23,056 | 23,056 | 0 |

## Treasury change timelock (2026-12-24) / Hazine değişikliğine 7 gün bekleme

After the first `unpause()` (`launched = true`, never reset) `setTreasury` only proposes (`pendingTreasury`,
`pendingTreasuryEta = now + 7 days`); `executeTreasuryChange()` applies it after the delay, `cancelTreasuryChange()`
cancels. Before launch `setTreasury` still applies immediately. No trade path reads the new storage; `unpause()` writes
`launched` once. / İlk `unpause()` sonrası `setTreasury` yalnız önerir; 7 gün sonra `executeTreasuryChange()` uygular,
`cancelTreasuryChange()` iptal eder. Açılış öncesi anında. İşlem yolları yeni depolamayı okumaz.

Measured with `npm --prefix contracts run gas:baseline`; before = commit `bc86b7b` sources, after = this change.
Only rows that changed are listed; all other rows of the 2026-12-24 epoch section above are identical.

| Operation | Before | After | Δ gas |
|---|---:|---:|---:|
| `createSellOrder_t0` | 257,460 | 257,526 | +66 |
| `reportPayment_t0` | 37,866 | 37,910 | +44 |
| `releaseFunds_t0` | 201,492 | 201,536 | +44 |
| `createSellOrder_t2` | 278,012 | 278,078 | +66 |
| `reportPayment_t2` | 37,866 | 37,910 | +44 |
| `releaseFunds_t2` | 229,518 | 229,562 | +44 |
| `createBuyOrder_t2` | 263,850 | 263,982 | +132 |
| `fillBuyOrder_t2` | 301,188 | 301,276 | +88 |
| `pingTakerForChallenge` | 53,937 | 54,069 | +132 |
| `challengeTrade` | 36,453 | 36,519 | +66 |
| `proposeSettlement` | 147,010 | 147,142 | +132 |
| `acceptSettlement` | 284,489 | 284,577 | +88 |
| `pingMaker` | 53,976 | 54,108 | +132 |
| `autoRelease` | 282,977 | 283,021 | +44 |
| `proposeOrApproveCancel_first` | 36,030 | 36,118 | +88 |
| `proposeOrApproveCancel_final` | 219,224 | 219,312 | +88 |
| `expirePaymentWindow` | 183,037 | 183,169 | +132 |
| `burnExpired` | 254,272 | 254,404 | +132 |

- All deltas are multiples of 22 gas: seven new external selectors shift the function dispatch order; no trade path
  gained storage reads or writes. / Tüm farklar 22'nin katı: yedi yeni harici seçici dispatch sırasını kaydırır; işlem
  yollarına depolama okuma/yazma eklenmedi.
- Unchanged: `fillSellOrder_t0`, `fillSellOrder_t2`, `fillSellOrder_t2_partial`, `recordTradeOutcome_single`,
  `recordTradeOutcomes_batch10`, `recordTradeOutcomes_perTrade`, `finalizeEpochToken`, `claim`.

| Bytecode (deployed) | Before | After | Δ | EIP-170 headroom |
|---|---:|---:|---:|---:|
| `ArafEscrow` | 23,056 | 23,704 | +648 | 872 |

## Launch gate: rewards must be bound (2026-12-24) / Açılış şartı: rewards bağlı olmalı

`unpause()` now also requires the treasury vault's `rewards()` to be non-zero (staticcall; failure, short return or
`address(0)` reverts `TreasuryRewardsNotBound(treasury)`). After launch, `setTreasury` (proposal) and
`executeTreasuryChange` apply the same check; pre-launch `setTreasury` does not (setup order: `setTreasury` →
`vault.setRewards` → `unpause`). / `unpause()` artık hazine vault'unun `rewards()` değerinin sıfırdan farklı olmasını da
ister; açılıştan sonra öneri ve execute da aynı kontrolü yapar. Açılış öncesi `setTreasury` yapmaz.

Measured with `npm --prefix contracts run gas:baseline`; before = commit `c28168d`, after = this change.
All 26 rows are identical (no new external selector, no trade-path change). / 26 satırın hepsi aynı (yeni harici
seçici yok, işlem yolları değişmedi). Owner-only calls (`unpause`, post-launch `setTreasury`, `executeTreasuryChange`)
gain one extra staticcall; they are not in the baseline table. / Owner çağrılarına bir staticcall eklenir; tabloda yok.

| Bytecode (deployed) | Before | After | Δ | EIP-170 headroom |
|---|---:|---:|---:|---:|
| `ArafEscrow` | 23,704 | 23,875 | +171 | 701 |

## Rewards pause removed + ABI-rule rewards() read (2026-12-24) / Rewards pause kaldırıldı + rewards() ABI kuralıyla okunur

`ArafRewards`: `Pausable` (no function used `whenNotPaused`), `pause()`, `unpause()`, `paused()`, `Paused`/`Unpaused`
and the unused errors `NotAllocationSource`, `EpochTokenFinalized` are removed (user decision "Kaldır").
`ArafEscrow._requireRewardsBound` now reads the `rewards()` word under the ABI rule: dirty upper 96 bits or a zero low
20 bytes revert `TreasuryRewardsNotBound`. / `ArafRewards`'tan hiçbir fonksiyonu durdurmayan `Pausable` ve kullanılmayan
iki hata kaldırıldı; escrow `rewards()` kelimesini ABI kuralıyla okur (üst bitler kirliyse ya da adres sıfırsa revert).

Measured with `npm --prefix contracts run gas:baseline`; before = commit `db4513e`, after = this change. Only rows that
changed are listed; the other 24 rows are identical. / Yalnız değişen satırlar; diğer 24 satır aynı.

| Operation | Before | After | Δ gas |
|---|---:|---:|---:|
| `recordTradeOutcome_single` | 143,021 | 142,955 | -66 |
| `claim` | 120,201 | 120,135 | -66 |

- Deltas come from the smaller `ArafRewards` dispatch table (three fewer selectors); no storage access changed.
  `_requireRewardsBound` runs only on owner calls (`unpause`, post-launch `setTreasury`, `executeTreasuryChange`), not
  in the table. / Farklar daha küçük dispatch tablosundan; depolama erişimi değişmedi.

| Bytecode (deployed) | Before | After | Δ | EIP-170 headroom |
|---|---:|---:|---:|---:|
| `ArafEscrow` | 23,875 | 23,925 | +50 | 651 |
| `ArafRewards` | 6,836 | 6,525 | -311 | 18,051 |
