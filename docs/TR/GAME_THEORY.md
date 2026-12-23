# Araf Protocol V3 Oyun Teorisi: Order-First Escrow Çözüm Modeli

Araf V3, order-first pazar modeli üzerine kurulu, trade seviyesinde çalışan bir escrow state machine tasarımıdır. Parent order kamuya açık likidite primitifidir; her `OrderFilled` olayı ise gerçek ekonomik çözümün yürüdüğü child trade'i üretir. Bu doküman `PAID` sonrası kanonik teşvik tasarımını; liveness, dispute escalation, mutual cancel, split settlement, burn finality ve Proof of Peace Rewards ekseninde özetler.

> **Geliştirici Notu:** Bu metin, EN sürümüyle birebir aynı mimari kapsamı ve V3 anlamını koruyacak şekilde güncellenmiştir.

---

## 0. Çekirdek tez

Araf mahkeme, oracle, moderatör veya backend hakemi değildir.

Araf'ın dispute sistemi daha doğru şekilde bir **teşvik baskısı makinesi** olarak tanımlanır:

> **Protokol off-chain gerçeği ispatlamaz. Çözülmeyen çatışmayı ekonomik olarak pahalılaştırır ve hızlı temiz çözümü ekonomik olarak cazip hale getirir.**

Bu iki katmanlı bir oyun teorisi üretir:

| Katman | Teşvik mesajı | Mekanizma |
|---|---|---|
| Negatif teşvik | Oyalarsan, yalan söylersen veya çözümü reddedersen değer erir. | Bond, bleeding, terminal burn, zero reward weight |
| Pozitif teşvik | Hızlı ve temiz çözersen gelecekte reward weight kazanırsın. | Proof of Peace epoch ağırlıkları |

Bu nedenle doğru ürün dili "Araf adaleti garanti eder" değildir. Daha güçlü ve doğru iddia şudur:

> **Araf yargılamaz. Gecikmeyi, anlaşmazlığı ve kötü stratejiyi fiyatlandırır.**

---

## 1. Fill sonrası kanonik V3 akışı

```mermaid
flowchart TD
    parent_order[Parent order acik] --> fill_event[OrderFilled]
    fill_event --> child_trade[Child trade LOCKED]
    child_trade --> paid_state[PAID]
    child_trade --> pay_window[48 saatte reportPayment yoksa expirePaymentWindow]
    pay_window --> canceled_locked[CANCELED odeme penceresi asimi]
    child_trade --> cancel_dual

    paid_state --> release_call[Maker releaseFunds cagirir]
    release_call --> resolved_normal[RESOLVED clean/manual release]

    paid_state --> ping_maker[Taker pingMaker cagirir]
    ping_maker --> auto_release[Taker pencere sonrasi autoRelease cagirir]
    auto_release --> resolved_penalty[RESOLVED auto-release]

    paid_state --> ping_taker[Maker pingTakerForChallenge cagirir]
    ping_taker --> challenge_call[Maker ping+24sa ile ping+48sa arasinda challengeTrade cagirir]
    ping_taker --> ping_lapsed[Maker ping+48 saate kadar challenge acmazsa ping duser]
    ping_lapsed --> ping_maker
    challenge_call --> challenged_state[CHALLENGED]

    challenged_state --> release_after_challenge[Maker yine releaseFunds cagirabilir]
    release_after_challenge --> disputed_release[RESOLVED disputed release]

    challenged_state --> split_offer[Taraflardan biri settlement teklif eder]
    split_offer --> split_accept[Karsi taraf kabul eder]
    split_accept --> split_resolved[RESOLVED partial settlement]

    paid_state --> cancel_dual
    challenged_state --> cancel_dual[proposeOrApproveCancel cift onay]
    cancel_dual --> canceled_state[CANCELED]

    challenged_state --> burn_call[Anlasmazlik ufku sonrasi burnExpired]
    burn_call --> burn_terminal[BURNED]
```

**Karşılıklı dışlayıcılık kuralı:** Protokol `ConflictingPingPath` tarzı bir koruma uygular. `PAID` durumundan bir ping yolu açıldığında karşıt yol paralel olarak açılamaz. Bu yaklaşım, yarış koşullu yol değiştirme ve MEV tipi sıralama manipülasyonunu engeller. Tek istisna zamana bağlıdır: maker'ın challenge pingi `MAKER_CHALLENGE_WINDOW` içinde `challengeTrade` ile desteklenmezse düşer ve taker'ın liveness yolu açılır.

### 1.1 Ping zaman çizelgesi (maker challenge pingi)

`T = challengePingedAt` (maker'ın `pingTakerForChallenge` anı; en erken `paidAt + 24 saat`).

| Zaman aralığı | Maker `challengeTrade` | Taker `pingMaker` | Maker `releaseFunds` |
|---|---|---|---|
| `T ≤ t < T+24sa` (cevap penceresi) | `ResponseWindowActive` | `ConflictingPingPath` | Açık (clean release) |
| `T+24sa ≤ t < T+48sa` (challenge penceresi, `MAKER_CHALLENGE_WINDOW`) | **Açık** → `CHALLENGED` | `ConflictingPingPath` | Açık (clean release) |
| `t ≥ T+48sa` (ping düştü) | `ChallengeWindowExpired` | **Açık** (`paidAt + GRACE_PERIOD` kuralı aynen) → 24 saat sonra `autoRelease` | Açık (clean release) |

Sınır saniyesi tektir: `T+48sa` anında challenge reddedilir ve aynı saniyede `pingMaker` kabul edilir; boşluk ya da çakışma yoktur. Maker ikinci kez ping atamaz (`AlreadyPinged`), dolayısıyla döngü kurulamaz. Ping'in düştüğü bir event ile duyurulmaz; zamanla olur. Off-chain hesap `getTrade` alanlarından yapılır:

`pingDüştü = state == PAID && challengePingedByMaker && !pingedByTaker && now >= challengePingedAt + 24sa + MAKER_CHALLENGE_WINDOW`

> **Maker'a mesaj:** ping bir iddiadır. 24 saatlik cevap süresinden sonraki 24 saat içinde `challengeTrade` ile arkasında durmazsan düşer; trade taker'ın liveness yoluna (`pingMaker` → `autoRelease`) kalır.

---

## 2. Çözüm yolları özeti

| Yol | Giriş koşulu | Gerekli çağrılar | Terminal durum | Ekonomik amaç | Reward duruşu |
|---|---|---|---|---|---|
| Hızlı clean release | Taker ödemeyi işaretler, maker hızlı onaylar | `releaseFunds` | `RESOLVED` | En iyi iş birliği dengesi | En yüksek pozitif weight |
| Yavaş clean release | Taker ödemeyi işaretler, maker geç onaylar | `releaseFunds` | `RESOLVED` | Kabul edilebilir ama gecikmiş iş birliği | Daha düşük pozitif weight |
| Liveness release | `PAID` sonrası maker inaktif kalır | `pingMaker` -> bekleme -> `autoRelease` | `RESOLVED` | İnaktiviteyi cezalandırmak ve dürüst taker'ı kilitten çıkarmak | Zero weight |
| Dispute escalation | Maker ödeme sorununu bildirir | `pingTakerForChallenge` -> 24 saat -> `challengeTrade` (yalnız maker, `[ping+24sa, ping+48sa)` içinde; kaçırırsa ping düşer ve taker `pingMaker` -> `autoRelease` yolunu kullanır) | `CHALLENGED` | Çatışmayı deterministik decay penceresine taşımak | Henüz terminal reward yok |
| Disputed release | Maker challenge sonrası release eder | `CHALLENGED` durumundan `releaseFunds` | `RESOLVED` | Çatışma sonrası geç düzeltme | MVP'de zero weight |
| Partial settlement | Taraflar dispute içinde split üzerinde anlaşır | `proposeSettlement` -> `acceptSettlement(tradeId, proposalId)` (görülen teklife bağlı) | `RESOLVED` | Hakemsiz pazarlıklı çıkış | Düşük pozitif weight |
| Mutual cancel | Her iki taraf unwind konusunda uzlaşır | iki taraf da `proposeOrApproveCancel` çağırır (ikinci onaydan önce `revokeCancel` ile geri alınabilir) | `CANCELED` | Oracle yargısı olmadan çift taraflı çıkış | Zero weight |
| Ödeme penceresi aşımı | `LOCKED` sonrası 48 saatte ödeme bildirilmez | taraflardan biri `expirePaymentWindow` çağırır | `CANCELED` | Bond'suz taker'ın maker fonunu rehin tutmasını zamanla bitirmek | Zero weight + taker negatif sinyal |
| Terminal burn | Challenge ufku sonunda uzlaşma yok | `burnExpired` | `BURNED` | Permissionless deadlock kapanışı | Zero weight |

### 2.1 Ping/challenge senaryoları

| Senaryo | Ne olur | Sonuç |
|---|---|---|
| Dürüst maker, ödeme gerçekten gelmedi | Ping atar, `T+24sa`–`T+48sa` arasında `challengeTrade` açar | Bleeding başlar; uzlaşma, iptal ya da `burnExpired` ile biter. İddiasını zamanında desteklediği için ping kuralından ek kaybı yok |
| Dürüst maker, ödeme sonradan geldi | Ping attıktan sonra da `releaseFunds` çağırır (her an açık) | Clean release; ping maliyetsizdir |
| Kötü niyetli maker: ping atıp susar (fonu rehin tutmak) | `T+48sa` anında ping düşer; taker `pingMaker` → 24 saat → `autoRelease` | Taker kriptoyu alır; taraf başına max(`AUTO_RELEASE_PENALTY`, release ücreti) kesilir (K2-01), auto-release itibar sinyali. Süresiz kilit yok |
| Kötü niyetli maker: ödeme geldiği halde challenge açar | Bleeding başlar, iki tarafın bond'u ve kripto erir | Maker de kaybeder; `CHALLENGED`'dan geç release `DISPUTED_RELEASE` + maker dispute kaybı |
| Kötü niyetli taker: ödemeden `reportPayment` | Maker ping atar ve pencerede challenge açar | Bleeding taker bond'unu eritir; taker challenge açamaz, ping'i düşüremez, pencere boyunca `pingMaker` ile maker'ı aşamaz |
| Taker önce `pingMaker` atar | Maker artık ping atamaz (`ConflictingPingPath`) | Maker 24 saat içinde `releaseFunds` (ya da karşılıklı iptal) yapmazsa `autoRelease`; `PAID`'de uzlaşma teklifi açılamaz (yalnız `CHALLENGED`) |
| Maker ödemeyi zorlaştırır (K1-03 sonrası küçük teşvik) | Maker ödeme bilgisini eksik/geç verir ya da yanıt vermez; taker 48 saatte `reportPayment` yapamaz → `expirePaymentWindow` | Taker cezası (`takerBond × %2`) artık maker'a gider; bonded tier'larda maker'ın bu yoldan kazancı fill'in ≈%0,2'si (Tier 1, taker bond %10) ile ≈%0,04'ü (Tier 4, taker bond %2) arasıdır, itibar ayarı ±. Tier 0'da 0. Taker ayrıca +60 risk alır. Kontrat ödemenin neden yapılmadığını yorumlamaz. Dikkat: profil kapısı yalnız arayüz/API düzeyindedir, kontrat doğrudan çağrılarak atlanabilir ve eksik snapshot'lı işlem ödeme penceresinde çözülür (ARCHITECTURE §12.4.1); yani ödeme profili olmayan maker bu yoldan cezayı alabilir. Bu küçük teşvik bilinçli kabul edilen kalan risktir. Sybil kendi-kendine işlemde net kazanç yoktur: ceza aynı sahibin taker cüzdanından maker cüzdanına geçer, eksi gas, taker cüzdanı +60 risk ve `failedDisputes`+1 alır |

---

## 3. Teşvik ve ekonomik baskı modeli

| Mekanizma | Ne yapar | V3 açısından neden önemli |
|---|---|---|
| `PAID` karar noktası | Trade'i pasif lock durumundan aktif çözüm oyununa taşır | Tüm ödeme-sonrası stratejiyi child-trade seviyesinde toplar |
| Conflicting ping yolları | Aynı anda tek escalation şeridine izin verir | Eşzamanlı dal manipülasyonu riskini azaltır |
| Zaman kilitli escalation | `autoRelease` ve `challengeTrade` öncesi bekleme zorunlu kılar; maker'ın challenge pingi 24 saatlik challenge penceresinden sonra düşer | Sübjektif arbitraj yerine net yanıt pencereleri üretir; ping ile rehin tutmayı kapatır |
| Dispute decay yüzeyi | Çözülmeyen anlaşmazlıkta ekonomik baskı zamanla artar | Oracle olmadan tarafları uzlaşmaya iter |
| `getCurrentAmounts(tradeId)` | O anki dağıtılabilir tutarların kanonik on-chain görünümü | Decay/dispute sürecinde frontend/backend bu değeri esas almalıdır; off-chain hesaplar yalnızca yardımcıdır |
| Permissionless burn | Süresi dolan çıkmazı herhangi biri `burnExpired` ile kapatabilir | İki taraf da kaybolsa dahi protokol liveness garantisini korur |
| Proof of Peace weight | Hızlı clean resolution ve düşük çatışmalı settlement davranışını ödüllendirir | Bleeding/burn cezalarının üzerine pozitif teşvik ekler |

---

## 4. Otorite sınırları ve belirsizlik yönetimi

- **Kontrat otoriterdir:** state transition, payout matematiği, terminal outcome, rewardable outcome view ve claim accounting yalnız on-chain kurallarla belirlenir.
- **Backend mirror/coordination/read katmanıdır:** event projeksiyonu ve operasyonel akış desteği sağlar; hakemlik yapmaz ve reward eligibility üretmez.
- **Frontend guardrail/orchestration katmanıdır:** kullanıcıyı geçerli yollara ve net zaman pencerelerine yönlendirir; kontrat sonucunu override edemez.
- **Oracle-free tasarım:** protokol off-chain fiat doğruluğunu kanıtlamaz; gecikme ve çatışmayı maliyetlendirir.
- **Chargeback ve off-chain belirsizlik gerçektir:** V3 fiat katmanındaki geri çevrilebilirlik riskini yok etmez; bunu açık lifecycle sınırları, reputation context ve deterministik on-chain çözüm mekanizmasıyla sınırlar.

---

## 5. Split settlement canon (dispute-only path)

- Split/partial settlement, `PAID` sonrası normal kapanış yolu değildir.
- Yalnız trade state `CHALLENGED` olduktan sonra açılır.
- Backend settlement preview informational-only ve non-authoritative kalır.
- Final settlement economics on-chain acceptance execution ile belirlenir.
- Settlement finalization sırasında önce decay dikkate alınır; protokol fee'leri gross maker/taker split payout üzerinden hesaplanır; taraflar net payout alır.
- Partial settlement reward modelinde failure sayılmaz; fakat dispute yaşandığı için yalnız düşük pozitif multiplier alır.

Davranış mesajı şudur:

> **Settlement çıkmazdan iyidir; fakat clean release hâlâ en değerli dengedir.**

---

## 6. Pozitif oyun teorisi olarak Proof of Peace Rewards

Proof of Peace Rewards trade cashback programı değildir. Kontrat-authoritative terminal outcome'lara dayalı, pro-rata epoch allocation mekanizmasıdır.

```mermaid
flowchart TD
    outcome[ArafEscrow terminal outcome] --> view[getRewardableTrade]
    view --> record[recordTradeOutcome]
    record --> weights[epoch userWeight / totalWeight]
    vault[ArafRevenueVault reward reserve / external funding] --> allocation[allocateEpochRewards]
    weights --> claim[pro-rata claim]
    allocation --> claim
```

Reward weight bilinçli olarak outcome-sensitive tasarlanmıştır:

| Terminal outcome | Reward etkisi | Oyun teorisi nedeni |
|---|---|---|
| Hızlı clean release (`paidAt`'ten release'e ≤ 1 saat) | En yüksek pozitif weight (×2,5) | Anında iş birliğini dominant sosyal davranış haline getirir |
| ≤ 24 saat / ≤ 72 saat içinde clean release | Orta pozitif weight (×1,5 / ×1,0) | İş birliğini ödüllendirir ama gecikmeyi fiyatlandırır |
| Yavaş clean release (> 72 saat) | Düşük pozitif weight (×0,5) | Geç iş birliğini kabul eder ama ideal saymaz |
| Partial settlement | Düşük pozitif weight (×0,3) | Dispute de-escalation'ı ödüllendirir ama dispute'u kârlı hale getirmez |
| Auto-release | Zero weight | Maker inaktivitesini veya liveness failure'ı ödüllendirmez |
| Mutual cancel | Zero weight | Cancel-loop farming'i engeller; nötr çıkıştır, başarılı trade değildir |
| Disputed release | Zero weight | Stratejik challenge-sonra-release farming'i engeller |
| Ödeme penceresi aşımı (`PAYMENT_WINDOW_EXPIRED`) | Zero weight | Bildirilmeyen ödeme başarılı trade sayılmaz |
| Burned | Zero weight | Deadlock asla rewardable olmamalıdır |

Ağırlık formülü (`ArafRewards`): `weight = stableNotional × outcomeÇarpanı × tierÇarpanı`; tier çarpanı Tier 1–4 için ×1,0 / ×1,1 / ×1,2 / ×1,3, Tier 0 için kayıt yoktur. Maker ve taker aynı formülü kullanır; ancak terminal snapshot'ta ödediği ücret 0 olan taraf ağırlık almaz (K3-02), böylece sıfır ücretli wash-trade havuzu bedelsiz emmez. `stableNotional`, token tutarının 6 ondalığa normalize edilmiş halidir. Kayıt (`recordTradeOutcome` / `recordTradeOutcomes`) permissionless'tır ve epoch bitişi + 24 saatte (`claimDelay`) zamanla kapanır; ondan sonra `finalizeEpochToken` herkese açıktır.

Basit teşvik merdiveni:

```text
hızlı clean release > daha yavaş clean release > partial settlement > zero-weight terminal outcomes > burn/deadlock
```

---

## 7. Reward farming ve Sybil dayanımı duruşu

Reward modeli wash-trading riskini azaltır fakat sihirli şekilde ortadan kaldırmaz.

Temel farming stratejisi:

```text
Birden fazla cüzdan kullan -> order aç/fill et -> hızlı clean release yap -> epoch weight kazan
```

Mevcut mitigasyon duruşu:

- Tier 0 reward eligible değildir.
- Aynı wallet ile self-trade escrow katmanında engellenir.
- Taker entry wallet age, native balance dust threshold, cooldown, ban ve tier kısıtlarını kullanır.
- Rewards fixed per-trade ödeme değil, tüm epoch pool'a karşı pro-rata dağılımdır.
- Yüksek tier'lar yalnız sınırlı multiplier alır; outcome kalitesi tier'dan daha önemlidir.
- Sponsor/funder pool fonlayabilir ama recipient, weight veya multiplier seçemez.

Kalan risk:

> Farklı cüzdanlarla wash trading on-chain düzeyde tamamen çözülemez. Ekonomik olarak cazibesiz hale getirilmelidir.

Operasyonel kural:

> **Beklenen reward, sentetik hacmin tüm maliyet ve riskinden düşük kalmalıdır.**

Bu nedenle reward bütçeleri, sponsor kampanyaları ve `rewardBps` agresif büyüme teşviklerine dönüştürülmeden önce yavaş artırılmalı ve read-only analytics ile izlenmelidir.

---

## 8. Payoff matrix: dispute + rewards

| Strateji | Kısa vadeli sonuç | Uzun vadeli reward etkisi | Protokol mesajı |
|---|---|---|---|
| Öde ve hızlı release et | Trade temiz tamamlanır | Yüksek pozitif weight | En iyi denge |
| Öde ve geç release et | Trade temiz ama yavaş tamamlanır | Daha düşük pozitif weight | Gecikmenin opportunity cost'u vardır |
| Dispute'a gir ama settlement yap | Çatışma de-escalate olur | Düşük pozitif weight | Barış burn'dan iyidir |
| İnaktif kal | Auto-release çözebilir | Zero weight | İnaktivite ödüllendirilmez |
| Dispute aç sonra release et | Trade çatışma sonrası çözülür | Zero weight | Geç düzeltme mümkündür ama ödüllendirilmez |
| Mutual cancel | Taraflar birlikte çıkar | Zero weight | Nötr çıkış; farming yüzeyi değil |
| Çözümü reddet | Bleeding/burn hattı | Zero weight + ekonomik kayıp | Deadlock irrasyoneldir |

---

## 9. Ürün dili guardrail'leri

Söylenmesi gereken:

> **Proof of Peace bir barış primidir: trade'leri hızlı ve temiz çözen kullanıcılar gelecek reward epoch'larında pro-rata weight kazanır.**

Söylenmemesi gereken:

- "Rewards cashback'tir."
- "Her tamamlanan trade sabit rebate kazanır."
- "Dispute açmak reward için kârlı hale getirilebilir."
- "Protokol kimin haklı olduğunu ispatlar."
- "Araf chargeback riskini yok eder."

Kanonik ifade:

> **Araf fiat gerçeğini yargılamaz. Çözülmeyen çatışmayı pahalılaştırır ve hızlı temiz çözümü gecikmeden daha değerli hale getirir.**
