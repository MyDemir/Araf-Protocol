# Proof of Peace Rewards — Ödül Sisteminin Tam Anlatımı (TR)

Bu belge ödül sisteminin koddaki mevcut davranışını anlatır. Karar mercii kontrattır; belge ile kod çelişirse kod geçerlidir. Açılış planı ayrı belgededir: [REWARDS_ROLLOUT.md](./REWARDS_ROLLOUT.md). English: [REWARDS.md](../EN/REWARDS.md).

Kaynak gösterimi `Dosya:satır` biçimindedir. Kontratlar `contracts/src/` altındadır. `rewardOutcomeRecorder.js` `backend/scripts/jobs/`, `eventListener.js` `backend/scripts/services/`, `rewards.js` ve `admin.js` `backend/scripts/routes/`, `app.js` `backend/scripts/`, `runtimeSettingDefs.js` `backend/scripts/config/`, `RewardsPanel.jsx` `frontend/src/app/contexts/profile/`, `rewardsOps.js` `contracts/scripts/` altındadır. "(çıkarım)" etiketi, ifadenin tek bir satırda yazmadığını, gösterilen koddan mantıkla çıkarıldığını belirtir.

## 1. Özet

Escrow'daki işlemlerden protokole kalan gelir `ArafRevenueVault` kasasına gider ve gelir anında iki rezerve bölünür: ödül rezervi (`rewardReserve`) ve hazine rezervi (`treasuryReserve`) (`ArafRevenueVault.sol:215-219`). Temiz release ya da kısmi uzlaşmayla kapanan, Tier 1 ve üzeri order child işlemler 30 günlük dönemlerde (epoch) ücreti 0'dan büyük olan her taraf için ağırlık üretir (`ArafRewards.sol:211-212`) (`ArafRewards.sol:187-215`). Owner ödül rezervinden bir epoch'a tahsis yapar (`ArafRewards.sol:226-237`), sponsorlar da fon ekleyebilir (`ArafRevenueVault.sol:229-259`). Epoch bitince havuz finalize edilir ve her cüzdan ağırlığı oranında payını kısa bir pencerede kendisi talep eder (`ArafRewards.sol:244-265`). Ödüller cashback değildir ve garanti değildir.

### Kim neyi yapabilir

| Aktör | Yapabildikleri | Yapamadıkları |
|---|---|---|
| Kullanıcı | İşlemini kaydettirmek (`ArafRewards.sol:165`), finalize (`ArafRewards.sol:273`), kendi payını talep (`ArafRewards.sol:244-265`), sweep (`ArafRewards.sol:295`) | Başkasının payını almak; pencere dışında talep (`ArafRewards.sol:247-249`) |
| Herkes | Kayıt, finalize, sweep, sponsor fonlaması (`ArafRewards.sol:165-179`, `ArafRewards.sol:273`, `ArafRewards.sol:295`, `ArafRevenueVault.sol:229-259`) | Alıcı, ağırlık ya da çarpan seçmek (`ArafRewards.sol:187`, `ArafRewards.sol:204-215`) |
| Relayer (backend işi) | Toplu kayıt tetiklemek (`rewardOutcomeRecorder.js:150`) | Ağırlık üretmek ya da değiştirmek (`ArafRewards.sol:187-215`) |
| Owner | Tahsis (`ArafRewards.sol:226-231`), `rewardBps` (`ArafRevenueVault.sol:124-128`), hazine payını çekmek (`ArafRevenueVault.sol:261-283`), pause (`ArafRewards.sol:323-324`, `ArafRevenueVault.sol:384-385`) | Ödül rezervini doğrudan çekmek; kayıt, finalize, talep ve sweep'i durdurmak (bkz. bölüm 8) |
| Sponsor | Güncel ya da gelecek epoch'a fon vermek (`ArafRevenueVault.sol:321-336`) | İade almak, alıcı seçmek (`ArafRevenueVault.sol:229-259`) |

## 2. Para akışı

```mermaid
flowchart LR
    E[ArafEscrow terminal yolu] -->|protokol payı| V[ArafRevenueVault.onArafRevenue]
    V -->|rewardBps| R[rewardReserve]
    V -->|kalan| T[treasuryReserve]
    S[Sponsor] --> X[externalFundingByEpoch]
    R -->|allocateEpochRewards| P[ArafRewards epochRewardPool]
    X -->|tahsis ya da finalize| P
    P -->|claim| U[Kullanıcı]
    T -->|owner çeker| H[Hazine]
```

- Escrow protokol payını güncel `treasury` adresine gönderir (`ArafEscrow.sol:1362-1373`, `ArafSettlementLib.sol:88`). Kasaya yönlendirme için escrow'un `treasury` adresinin kasa olması gerekir.
- Gelir yalnız işlem ücretlerinden oluşmaz: release ücretleri ve decay (`ArafEscrow.sol:963-968`), karşılıklı iptal kesintileri (`ArafEscrow.sol:1336-1344`), kısmi uzlaşma (`ArafEscrow.sol:1298`), auto-release cezaları (`ArafEscrow.sol:1185-1193`) ve burn (`ArafEscrow.sol:1113`) de hazine yoluna gider. Ödeme penceresi dolmasında hazineye pay gönderilmez (`ArafEscrow.sol:918`).
- Kasa yalnız escrow'dan, aynı transaction içindeki niyet kaydıyla eşleşen geliri kabul eder (`ArafRevenueVault.sol:181-208`, `ArafRevenueVault.sol:350-365`). Bakiye artışı tam olarak gelir tutarı olmalıdır (`ArafRevenueVault.sol:208`).
- **Bölüşüm:** `rewardShare = amount * rewardBps / 10000`, aşağı yuvarlanır; artan hazineye yazılır (`ArafRevenueVault.sol:215-216`). `rewardBps` 4000-7000 aralığındadır ve 4000 ile başlar (`ArafRevenueVault.sol:45-46`, `ArafRevenueVault.sol:121`). Değişiklik yalnız sonraki gelirleri etkiler; bölüşüm gelirin geldiği anda yapılır (`ArafRevenueVault.sol:124-128`, `ArafRevenueVault.sol:215-219`).
- **Muhasebe değişmezi:** yeni gelir yazılırken bakiye en az `rewardReserve + treasuryReserve + outstandingExternalFunding + amount` olmalıdır (`ArafRevenueVault.sol:212-213`).
- Vault pause ya da desteklenmeyen token gelir girişini revert ettirmez ve bölüşümü değiştirmez (`ArafRevenueVault.sol:187-194`).
- **Hook revert ederse çıkış da revert eder:** kasa bir sözleşme olarak geliri reddederse escrow'daki release/cancel/burn işlemi tümüyle geri alınır (`ArafSettlementLib.sol:119-130`).
- Kasaya ya da `ArafRewards`'a doğrudan yapılan token transferi hiçbir rezerve yazılmaz ve geri alma fonksiyonu yoktur (`ArafRevenueVault.sol:261-313`, `ArafRewards.sol:244-312`) (çıkarım).

**Sayısal örnek.** 1.000 USDT'lik Tier 1+ bir işlem, decay yok, teminat yeterli, varsayılan 15 + 15 bps ücret (`ArafEscrow.sol:263-264`), `rewardBps = 4000`:

| Kalem | Tutar |
|---|---|
| Taker ücreti (15 bps) | 1,5 USDT |
| Maker ücreti (15 bps) | 1,5 USDT |
| Kasaya gelen toplam | 3,0 USDT |
| `rewardReserve` (%40) | 1,2 USDT |
| `treasuryReserve` (%60) | 1,8 USDT |

## 3. Epoch ve zaman çizelgesi

- Epoch 30 gündür: `block.timestamp / 30 days`. Takvim ayı değildir (`ArafRewards.sol:103`, `ArafRewards.sol:150-152`).
- `claimDelay` 24 saat, `claimWindow` 7 gündür; sabittir (`ArafRewards.sol:104-105`).
- Bir işlem, terminal olduğu andaki (`terminalAt`) epoch'a yazılır (`ArafRewards.sol:188`).
- **Kayıt penceresi** epoch bitişi + 24 saatte kapanır; `block.timestamp >= deadline` ise kayıt yapılamaz (`ArafRewards.sol:193`, `ArafRewards.sol:326-328`).
- **Finalize** bu andan itibaren herkese açıktır, her epoch ve token için bir kez yapılır (`ArafRewards.sol:273-286`).
- **Talep penceresi** epoch bitişi + 1 gün ile bitiş + 8 gün arasıdır (`ArafRewards.sol:247-249`, `ArafRewards.sol:330-332`).
- Geç finalize pencereyi uzatmaz. Bir token için pencere içinde kimse finalize etmezse o token kimse tarafından talep edilemez (`ArafRewards.sol:245`, `ArafRewards.sol:249`).
- **Sweep** herkese açıktır. Tüm ağırlık talep edildiyse hemen, edilmediyse pencere bitince çağrılabilir (`ArafRewards.sol:295-301`). Kalan, sweep'in çağrıldığı andaki epoch'un havuzuna yazılır (`ArafRewards.sol:308-310`).
- **Korunum:** talep edilen + devredilen = havuz. Kaynak epoch'un `epochRewardPool` değeri sıfırlanmaz; `epochDustSwept` işaretlenir (`ArafRewards.sol:293`, `ArafRewards.sol:303-311`).

```text
|-------------- epoch N (30 gün) -------------|--- 24 sa ---|-------- 7 gün --------|
   işlemler terminal olur; kayıt açık           kayıt açık    talep açık (finalize    sweep: kalan ->
                                                              edildiyse)              güncel epoch
                                         epoch sonu     sonu+24sa               sonu+8 gün
                                                        finalize açılır
```

## 4. Kayıt, tahsis, finalize, talep ve devir akışı

1. **Kayıt** — `recordTradeOutcome(tradeId)` ya da `recordTradeOutcomes(tradeIds)`. Kim: herkes (`ArafRewards.sol:165-179`). Koşullar: daha önce kaydedilmemiş, terminal, order child, Tier 0 değil, pencere açık (`ArafRewards.sol:182-193`). Tekli çağrı koşul sağlanmazsa revert eder, toplu çağrı o id'yi atlar (`ArafRewards.sol:194-200`). Kayıt pause edilemez (`ArafRewards.sol:165`, `ArafRewards.sol:173`).
2. **Tahsis** — `allocateEpochRewards(epoch, token, amount)`. Kim: yalnız Rewards owner'ı (`ArafRewards.sol:226-231`). Koşullar: tutar > 0, o epoch/token finalize edilmemiş, `ArafRewards` pause değil (`ArafRewards.sol:230-233`), rezerv yeterli (`ArafRevenueVault.sol:306-309`). Geçmiş ama finalize edilmemiş bir epoch'a da tahsis yapılabilir (`ArafRewards.sol:232-233`). Otomatik tahsis yoktur.
3. **Finalize** — `finalizeEpochToken(epoch, token)`. Kim: herkes. Koşullar: kayıt penceresi kapanmış, daha önce finalize edilmemiş (`ArafRewards.sol:273-275`). O epoch'un bekleyen sponsor fonu havuza çekilir (`ArafRewards.sol:277-282`). Finalize'dan sonra o epoch/token'a tahsis yapılamaz (`ArafRewards.sol:233`); bu, havuz boş olsa da geçerlidir. Bu yüzden rezervden tahsisin finalize'dan önce yapılmış olması gerekir.
4. **Talep** — `claim(epoch, token)`. Kim: ağırlığı olan cüzdanın kendisi. Koşullar: finalize edilmiş, pencere içinde, `totalWeight > 0`, `userWeight > 0`, daha önce talep edilmemiş, hesaplanan tutar > 0 (`ArafRewards.sol:244-258`). Talep pause edilemez (`ArafRewards.sol:244`). Her token için ayrı talep gerekir (`ArafRewards.sol:255`). Frontend, gerekiyorsa talepten önce finalize çağırır (`RewardsPanel.jsx:131-135`); backend otomatik finalize etmez.
5. **Devir** — `sweepEpochDust(epoch, token)`. Kim: herkes. Koşullar: finalize edilmiş, süpürülmemiş, kalan > 0; pencere ya da "tüm ağırlık talep etti" koşulu (`ArafRewards.sol:295-306`). Alıcı seçilemez (`ArafRewards.sol:308-310`).

## 5. Ağırlık formülü

`weight = stableNotional × outcomeBps × tierBps / 100.000.000` (`ArafRewards.sol:78`, `ArafRewards.sol:210`). Maker ve taker aynı formülü kullanır (`ArafRewards.sol:210-214`).

| Sonuç | Çarpan | Kaynak |
|---|---|---|
| Clean release, `paidAt`'ten release'e ≤ 1 saat | ×2,5 | `ArafRewards.sol:81`, `ArafRewards.sol:342` |
| Clean release, ≤ 24 saat | ×1,5 | `ArafRewards.sol:82`, `ArafRewards.sol:343` |
| Clean release, ≤ 72 saat | ×1,0 | `ArafRewards.sol:83`, `ArafRewards.sol:344` |
| Clean release, > 72 saat ya da `paidAt = 0` | ×0,5 | `ArafRewards.sol:84`, `ArafRewards.sol:346` |
| Kısmi uzlaşma (partial settlement) | ×0,3 | `ArafRewards.sol:85`, `ArafRewards.sol:349-351` |
| Auto-release, mutual cancel, disputed release, burn, ödeme penceresi dolması | 0 (kayıtlı sayılır) | `ArafRewards.sol:204-219`, `ArafRewards.sol:353` |

| Tier | Çarpan | Kaynak |
|---|---|---|
| 1 | ×1,0 | `ArafRewards.sol:88` |
| 2 | ×1,1 | `ArafRewards.sol:89` |
| 3 | ×1,2 | `ArafRewards.sol:90` |
| 4 | ×1,3 | `ArafRewards.sol:91` |
| 0 | Kayıt edilemez | `ArafRewards.sol:192` |

- Order child olmayan (doğrudan escrow) işlemler kaydedilemez (`ArafRewards.sol:191`, `ArafEscrow.sol:1694`).
- Terminal olmayan (`NONE`) işlem kaydedilemez (`ArafRewards.sol:190`).
- Snapshot'ta ödediği ücret 0 olan tarafın ağırlığı 0'dır; diğer taraf etkilenmez (`ArafRewards.sol:211-212`).
- Ağırlık ücret miktarıyla **orantılı değildir**; ücretin yalnız sıfırdan büyük olmasına bakılır (`ArafRewards.sol:210-212`).
- `stableNotional`, işlem tutarının (`cryptoAmount`) 6 ondalığa normalize edilmiş halidir (`ArafEscrow.sol:1665-1669`, `ArafEscrow.sol:1685`). Bleeding sonrası kalan tutar değildir. Oracle yoktur; desteklenen stablecoin'lerin 1:1 olduğu varsayılır (çıkarım).
- `totalWeight` ve `userWeight` epoch başına tektir ve **tüm tokenlar için ortaktır**; havuz ise token başınadır (`ArafRewards.sol:107-111`, `ArafRewards.sol:213-215`, `ArafRewards.sol:257`). Hangi token ile işlem yaptığınız, hangi token havuzundan pay alacağınızı sınırlamaz.

**Talep tutarı:** `epochRewardPool × userWeight / totalWeight`, aşağı yuvarlanır (`ArafRewards.sol:257`).

**Sayısal örnek.** Epoch'ta iki işlem kayıtlı, iki tarafta da ücret ödenmiş:

- İşlem 1: 1.000 USDT, Tier 2, 1 saat içinde release: taraf başına `1.000 × 2,5 × 1,1 = 2.750`.
- İşlem 2: 2.000 USDT, Tier 1, 48 saatte release: taraf başına `2.000 × 1,0 × 1,0 = 2.000`.
- `totalWeight = 2 × 2.750 + 2 × 2.000 = 9.500` (birim sadeleştirildi; zincirde 6 ondalıklıdır).
- Havuz 100 USDT ise İşlem 1'in her tarafı 28,947368 USDT, İşlem 2'nin her tarafı 21,052631 USDT alır. Kalan 0,000002 USDT sweep ile devreder.

## 6. Sponsor fonu

- `fundGlobalRewards` ve `fundProductRewards` herkese açıktır. Koşullar: desteklenen token, tutar > 0, gelen tutar tam olmalı, vault pause değil (`ArafRevenueVault.sol:229-259`, `ArafRevenueVault.sol:321-331`).
- Geçmiş epoch hedeflenemez (Rewards kasaya bağlıysa); güncel epoch kabul edilir; **üst sınır yoktur** (`ArafRevenueVault.sol:324-326`).
- Fon `externalFundingByEpoch` ve `outstandingExternalFunding` içinde tutulur; ödendikçe azalır. `totalExternalFunding` kümülatif istatistiktir (`ArafRevenueVault.sol:301-304`, `ArafRevenueVault.sol:333-335`).
- Bekleyen fon en geç finalize'da havuza çekilir (`ArafRewards.sol:277-282`).
- Tahsis (A) sponsor fonunu (S) önce tüketir (`ArafRevenueVault.sol:299-310`). Sonuç: sponsor tahsisten önce geldiyse havuz `max(A, S)`, tahsisten sonra geldiyse `A + S` olur. Rezervden R eklemek isteyen operatör, tahsisten önce `externalFundingByEpoch(epoch, token)` okuyup "bekleyen fon + R" vermelidir.
- **İade yoktur.** Talep edilmeyen sponsor fonu sweep ile sonraki havuzlara devreder (`ArafRewards.sol:303-311`).
- Ürün havuzu owner tarafından `setProductPool` ile açılır (`ArafRevenueVault.sol:164-175`, `ArafRevenueVault.sol:250`). Para genel epoch havuzuna karışır; `productFundingByEpoch` yalnız analitiktir ve uygunluk üretmez (`ArafRevenueVault.sol:251-256`).

## 7. Toz ve talep edilmeyen ödül devri

- Talep edilmeyen paylar ve yuvarlama artıkları `havuz - talep edilen` olarak hesaplanır (`ArafRewards.sol:303-305`).
- Sweep çağrılınca kalan, **çağrı anındaki** epoch'un aynı token havuzuna eklenir (`ArafRewards.sol:308-310`). Geç çağrılırsa daha geç bir epoch'a gider.
- Sweep otomatik değildir; çağrılmazsa para `ArafRewards`'ta bekler (`ArafRewards.sol:295`).
- `totalWeight = 0` olan bir epoch'ta havuz varsa talep revert eder (`ArafRewards.sol:252`). Kurtarma: finalize, ardından pencere beklemeden sweep (`ArafRewards.sol:273`, `ArafRewards.sol:299`). Bu iki çağrıyı birinin yapması gerekir.
- Kalan 0 ise sweep `NothingToSweep` ile revert eder (`ArafRewards.sol:306`).

## 8. Owner neyi yapabilir, neyi yapamaz

`ArafRevenueVault` ve `ArafRewards` OpenZeppelin `Ownable` kullanır (`ArafRevenueVault.sol:24`, `ArafRewards.sol:53`). `setTreasury` ve `setFeeConfig` ise `ArafEscrow` owner'ının yetkisidir (`ArafEscrow.sol:1790`, `ArafEscrow.sol:1814`).

### Doğrudan çekim: yalnız hazine rezervi

- Owner'ın iki çekim fonksiyonu yalnız `treasuryReserve` değerini düşürür ve o tutarla sınırlıdır (`ArafRevenueVault.sol:261-283`).
- `rewardReserve`, sponsor fonu ve `ArafRewards` bakiyesi için **çekim ya da kurtarma fonksiyonu yoktur**. Kasadan token çıkaran satırlar üçtür: iki hazine çekimi (`ArafRevenueVault.sol:271`, `ArafRevenueVault.sol:281`) ve yalnız bağlı Rewards'a giden tahsis (`ArafRevenueVault.sol:296`, `ArafRevenueVault.sol:312`). `ArafRewards`'tan token çıkaran tek satır, talep eden cüzdana yapılan ödemedir (`ArafRewards.sol:262`).
- `setRewards` tek seferliktir (`ArafRevenueVault.sol:142-156`). Kontrol, adresin kod taşıması ve `revenueVault()` olarak bu kasayı döndürmesidir; kontrat yorumu bunun sahte bir kontratı tek başına engellemediğini söyler (`ArafRevenueVault.sol:145-153`). Bu yüzden bağlanan adres zincirden doğrulanmalıdır (`rewardsOps.js:57`).

### Owner'ın diğer yetkileri

| Yetki | Sınır | Kaynak |
|---|---|---|
| `setRewardBps` | 4000-7000, ileriye dönük | `ArafRevenueVault.sol:124-128` |
| `allocateEpochRewards` | rezerv ve finalize koşulları | `ArafRewards.sol:226-237` |
| `withdrawTreasuryShare`, `withdrawTreasuryShareToFinal` | yalnız hazine rezervi | `ArafRevenueVault.sol:261-283` |
| `setFinalTreasury` | hazine çekiminin varsayılan hedefi | `ArafRevenueVault.sol:130-134` |
| `setSupportedToken` | yalnız sponsor fonlamasını etkiler | `ArafRevenueVault.sol:158-162`, `ArafRevenueVault.sol:322` |
| `setProductPool` | ürün fonlamasını açar/kapatır | `ArafRevenueVault.sol:164-175` |
| `setRewards` | tek sefer | `ArafRevenueVault.sol:142-156` |
| `pause` / `unpause` | aşağıya bakın | `ArafRewards.sol:323-324`, `ArafRevenueVault.sol:384-385` |
| `transferOwnership` / `renounceOwnership` | OZ Ownable | `ArafRevenueVault.sol:24`, `ArafRewards.sol:53` |

### Nüanslar: doğrudan çekim olmadan sonucu etkileyebilen yetkiler

**Tahsis miktarı, zamanı ve epoch'u owner'dadır; takvim yoktur.** Kontrat bir tahsis programı zorlamaz (`ArafRewards.sol:226-237`). Depoda üretim tahsis otomasyonu yoktur.

**Rezerv süresiz bekleyebilir.** Tahsis edilmeyen `rewardReserve` kasada kalır. Owner tahsis etmezse kullanıcıya ulaşmaz; owner da doğrudan çekemez (`ArafRevenueVault.sol:289-296`, `ArafRevenueVault.sol:261-283`).

**Uzak ya da taşan epoch'a tahsis fonu kilitler.** Epoch için üst sınır yoktur (`ArafRewards.sol:232-233`). Uzak gelecek bir epoch'a giden fon o epoch gelene kadar fiilen kilitlidir ve geri alınamaz (`ArafRewards.sol:275`). Aşırı büyük bir epoch numarasında `(epoch + 1) × epochDuration` taşar, finalize her zaman revert eder ve fon kalıcı olarak kilitlenir (`ArafRewards.sol:326-328`).

**Seçici tahsis ve Sybil cüzdanlar.** Ağırlıklar epoch bitişi + 24 saatte kesinleşir (`ArafRewards.sol:193`, `ArafRewards.sol:326-328`). Epoch henüz finalize edilmemişse owner ağırlıklara bakıp istediği miktarı tahsis edebilir (`ArafRewards.sol:232-233`). Owner'a ait cüzdanlar ağırlığın çoğunu tutuyorsa tahsisin çoğu onlara gider (`ArafRewards.sol:257`). Self-trade engeli yalnız aynı adres içindir (`ArafEscrow.sol:762`). Ödenen ücretin hazine payı owner'a döner, ödül payı da kendi ağırlığı oranında geri alınabilir; bu yüzden owner'ın net maliyeti başka katılımcılara göre çok düşük olabilir (çıkarım). Sınır: finalize herkese açıktır; kayıt penceresi kapanınca biri finalize ederse o epoch/token'a sonradan tahsis yapılamaz (`ArafRewards.sol:233`, `ArafRewards.sol:273-285`).

<a id="settreasury"></a>

**`setTreasury` gelecekteki gelirin tamamını başka yere yönlendirebilir.** Escrow yalnız yeni adresin `escrow()` çağrısına kendi adresini döndürüp döndürmediğini kontrol eder; adresin gerçek bir `ArafRevenueVault` olduğunu kontrol etmez (`ArafEscrow.sol:1790-1797`). `escrow()` sunan ve iki gelir hook'unu boş uygulayan bir kontrat, kullanıcı payı dahil gelirin tamamını alır (`ArafSettlementLib.sol:101-131`). Yalnız gelecekteki gelir etkilenir; eski kasadaki rezervler yerinde kalır. Bugünkü `main`'de açık işlemler de etkilenir, çünkü ödeme anında güncel `treasury` okunur (`ArafEscrow.sol:1362-1373`). Açık PR #159 hazineyi işleme sabitliyor; **PR #159 birleşirse** yalnız `setTreasury` sonrasında açılan işlemler etkilenir. PR #159 bu belge yazıldığında birleşmemişti.

**`setFeeConfig` geliri ve ağırlık uygunluğunu değiştirir.** Taraf başına en çok 2.000 bps (`ArafEscrow.sol:310`, `ArafEscrow.sol:1814-1822`). Ücret order açılışında snapshot'lanır (`ArafEscrow.sol:733-736`). Ücreti 0 olan taraf ağırlık almaz (`ArafRewards.sol:211-212`).

**Pause neyi durdurur, neyi durdurmaz.**

| Pause | Durdurur | Durdurmaz |
|---|---|---|
| `ArafRewards.pause` | `allocateEpochRewards` (`ArafRewards.sol:226-231`) | kayıt, finalize, talep, sweep (`ArafRewards.sol:165`, `ArafRewards.sol:244`, `ArafRewards.sol:273`, `ArafRewards.sol:295`) |
| `ArafRevenueVault.pause` | `fundGlobalRewards`, `fundProductRewards` (`ArafRevenueVault.sol:229-249`) | gelir girişi, tahsis transferi, hazine çekimi (`ArafRevenueVault.sol:181-186`, `ArafRevenueVault.sol:261-265`, `ArafRevenueVault.sol:289-295`) |

**Ownership devri ve bırakma.** `transferOwnership` tüm owner yetkilerini yeni adrese geçirir. `renounceOwnership` sonrasında o kontratta owner fonksiyonu çağrılamaz: Rewards'ta tahsis biter (tahsis edilmemiş rezerv kasada kalır), kasada hazine çekimi ve ayarlar biter; o an pause açıksa kapatılamaz (`ArafRevenueVault.sol:24`, `ArafRewards.sol:53`, `ArafRewards.sol:226-231`, `ArafRevenueVault.sol:261-265`) (çıkarım).

### Owner'ın yapamadıkları

- Alıcı ya da ağırlık seçmek: ağırlık yalnız escrow görünümünden hesaplanır (`ArafRewards.sol:187-215`).
- Kayıt, finalize, talep ya da sweep'i durdurmak (`ArafRewards.sol:165`, `ArafRewards.sol:244`, `ArafRewards.sol:273`, `ArafRewards.sol:295`).
- Mevcut kasada ödül payını %40'ın altına indirmek (`ArafRevenueVault.sol:125`). Bu sınır gelecekteki geliri korumaz: escrow owner'ı `setTreasury` ile başka bir adres bağlayıp kullanıcı payını sıfırlayabilir (`ArafEscrow.sol:1790-1797`, `ArafEscrow.sol:1366`; [`setTreasury` notu](#settreasury)).
- Mevcut kasada geçmiş geliri yeniden bölmek (`ArafRevenueVault.sol:215-219`).
- Mevcut kasada bağlanmış Rewards adresini değiştirmek (`ArafRevenueVault.sol:144`). `setTreasury` ile başka Rewards'a bağlı yeni bir kasa gelecekteki gelir için kullanılabilir (`ArafEscrow.sol:1790-1797`; [`setTreasury` notu](#settreasury)).

## 9. Backend'in rolü

**Relayer işi.** `recordTradeOutcomes` çağrısını gönderir; yetki üretmez, ağırlığı kontrat `getRewardableTrade`'den hesaplar (`rewardOutcomeRecorder.js:3-19`, `rewardOutcomeRecorder.js:150`, `ArafRewards.sol:187`).

- Adaylar: mirror'da `MANUAL_RELEASE` ya da `PARTIAL_SETTLEMENT`, Tier ≥ 1, `epochDuration + claimDelay` (31 gün) içinde kapanmış, `reward_recorded_at` işareti olmayan işlemler (`rewardOutcomeRecorder.js:37`, `rewardOutcomeRecorder.js:103-121`).
- Saatlik çalışır (`app.js:549`, `app.js:584-587`). Batch varsayılan ve en fazla 50, aday limiti varsayılan 200'dür (`runtimeSettingDefs.js:176-186`).
- `ARAF_REWARDS_ADDRESS`, `BASE_RPC_URL` ya da `RELAYER_PRIVATE_KEY` yoksa pasiftir (`rewardOutcomeRecorder.js:53-73`).
- Kayıt herkese açıktır. Pencere kaçarsa o işlemin ağırlığı kalıcı olarak kaybolur (`ArafRewards.sol:193`).
- İş, gönderdiği tüm id'leri işaretler; kontratın atladığı id'ler de işaretlenir (`rewardOutcomeRecorder.js:150-163`, `ArafRewards.sol:195`). Mirror'daki işaret zincirde kayıt olduğunu kanıtlamaz; `recordedTrade(tradeId)` okunmalıdır (`ArafRewards.sol:110`).

**Mirror.** `RewardEpoch` (havuz, toplam ağırlık, `OPEN`/`CLAIMABLE`/`CLOSED`), `RewardClaim`, `RewardFunding` (`GLOBAL`/`PRODUCT`), `RewardEpochAllocationEvent`; gelir `RevenueEvent` içinde. Ağırlıklar saklanmaz, yalnız `reward_recorded_at` yazılır (`eventListener.js:3108-3305`).

**API (`/api/rewards`).** `/epochs/current` (duvar saati tahmini, otorite değil), `/epochs/:epoch`, `/health`, `/funding/global`, `/funding/product/:productId`, `/:wallet/claimable`, `/:wallet/history` (`rewards.js:26-99`). Admin: `/api/admin/revenue`, `/api/admin/rewards/health` (`admin.js:231`, `admin.js:238`).

**Sınırlar.** `/:wallet/claimable` her zaman `available: false` döner; backend tutar tahmin etmez (`rewards.js:73-88`). Zincirdeki `claimable()` görünümü finalize durumunu ve talep penceresini **kontrol etmez** (`ArafRewards.sol:314-321`). Sıfırdan büyük bir değer, o an talep edilebileceği anlamına gelmez; finalize öncesinde bekleyen sponsor fonunu da içermez.

## 10. Bilinen sınırlamalar ve kötüye kullanım riskleri

| Davranış | Etki | Mevcut azaltım | Kaynak |
|---|---|---|---|
| Tek katılımcılı epoch: minimum katılımcı ya da ücrete orantılı tavan yok | Tek ağırlık sahibi küçük bir işlemle havuzun tamamını alır; iki cüzdan da onunsa iki payı da alır | Aynı adresle self-trade engeli; tahsis miktarı owner kararı; owner olmayan biri mevcut ve gelecek sponsor fonu ve tahsisi hedefleyebilir ama miktarı ve epoch'u seçemez | `ArafRewards.sol:210-215`, `ArafRewards.sol:257`, `ArafEscrow.sol:762` |
| Düşük ücretli arbitraj: ücret sıfır değil ama çok düşükse ağırlık aynı | Havuzda burn, decay ya da sponsor fonu varsa farming kârlı olabilir | Ücreti 0 olan taraf ağırlık alamaz; `setFeeConfig` bu riskle birlikte değerlendirilmeli | `ArafRewards.sol:211-212` |
| Sıfır ağırlıklı epoch'a tahsis ya da fon | Talep edilemez | Finalize + sweep ile güncel epoch'a devir (elle) | `ArafRewards.sol:252`, `ArafRewards.sol:299` |
| Tahsis edilmemiş rezerv | Süresiz bekleyebilir | Kontratta yok | `ArafRewards.sol:226-231` |
| Finalize tahsisten önce gelirse | O epoch/token'a artık tahsis yapılamaz; para rezervde kalır | Tahsisi kayıt penceresi kapanmadan yapmak | `ArafRewards.sol:233`, `ArafRewards.sol:275` |
| Yuvarlama | Toz oluşur; tutarı 0'a yuvarlanan cüzdan `ZeroAmount` alır | Toz sweep ile devreder | `ArafRewards.sol:257-258`, `ArafRewards.sol:303-305` |
| Kaçan talep penceresi (ya da hiç finalize edilmemesi) | Kullanıcının o epoch/token hakkı düşer | Finalize herkese açık; frontend talepte önce finalize eder | `ArafRewards.sol:249`, `RewardsPanel.jsx:131-135` |
| Sweep çağrılmazsa | Para `ArafRewards`'ta bekler | Herkes çağırabilir | `ArafRewards.sol:295` |
| `verify:rewards` betiği `rewardBps = 4000` bekler | Owner değeri meşru biçimde artırırsa doğrulama hata verir | Treasury switch adımında `ALLOW_NON_4000_REWARD_BPS` var; `verify` adımında yok | `rewardsOps.js:60`, `rewardsOps.js:89` |

## 11. Kullanıcı için kısa kontrol listesi

- [ ] İşleminiz order child ve Tier 1 ya da üzeri mi? Değilse ağırlık yoktur (`ArafRewards.sol:191-192`).
- [ ] İşleminiz terminal olduktan sonra, o epoch'un bitişi + 24 saatten önce kaydedildi mi? `recordedTrade(tradeId)` okuyun; gerekirse `recordTradeOutcome` çağırın (`ArafRewards.sol:110`, `ArafRewards.sol:165`).
- [ ] Talebi epoch bitişi + 1 gün ile + 8 gün arasında yapın (`ArafRewards.sol:247-249`). 30 günlük epoch takvim ayı değildir.
- [ ] Her ödül tokenı için ayrı finalize ve talep gerekir (`ArafRewards.sol:245`, `ArafRewards.sol:255`).
- [ ] `claimable()` değerine tek başına güvenmeyin; pencereyi ve finalize'ı kontrol etmez (`ArafRewards.sol:314-321`).
- [ ] Talep gaz ister; çok küçük paylarda gazı tutarla karşılaştırın.

## 12. Bilinen belge tutarsızlıkları ve takip

Aşağıdaki dosyalar **bu PR'de değişmedi**:

- `README.md:181-182`: "`setTreasury` yalnız bu escrow'a bağlı `ArafRevenueVault` kabul eder" diyor; kontrat yalnız `escrow()` dönüşünü kontrol eder (`ArafEscrow.sol:1790-1797`).
- `README.md:156`: ödülü "hızlı temiz release'ler" için diye anlatıyor; yavaş release ve kısmi uzlaşma da ağırlık alır (`ArafRewards.sol:84-85`).
- `frontend/src/app/homeContent.js:99`, `frontend/src/app/homeContent.js:130`: owner yetkileri ödül tarafındaki nüansları (bölüm 8) içermiyor. `homeContent.js:130` ayrıca `README.md:181-182` ile aynı yanlış ifadeyi taşıyor ("hazine adresini bu escrow'a bağlı bir kasayla değiştirebilir"); kod adresin kasa olduğunu kontrol etmez (`ArafEscrow.sol:1790-1797`).
- `frontend/src/app/homeContent.js:152`: ağırlık almayan sonuçlar ve pencere eksik anlatılmış.
- `frontend/src/app/legal/terms.js:54`, `frontend/src/app/legal/terms.js:108`: "yalnız ileriye dönük parametreler" ifadesi tahsis yetkisini ve `setTreasury`'nin açık işlemlere etkisini içermiyor.
- `frontend/src/app/legal/terms.js:88`, `frontend/src/app/legal/terms.js:142`: finalize şartı, devrin sweep çağrısı gerektirdiği belirtilmiyor.

[REWARDS_ROLLOUT.md](./REWARDS_ROLLOUT.md) içinde owner yetkileri satırı ve uzak epoch uyarısı bu PR'de düzeltildi. Kalan TR/EN farkları değişmedi:

- `docs/TR/REWARDS_ROLLOUT.md:16-17`: admin "yalnız gözlem" ve sponsor ayrıntısı EN'de daha kısa.
- `docs/TR/REWARDS_ROLLOUT.md:77-78`: "adresler env üzerinden", "onaylı bakım penceresinde" ifadeleri EN'de yok.
- `docs/EN/REWARDS_ROLLOUT.md:107`: Türkçe kontrol listesine yönlendiriyor.
