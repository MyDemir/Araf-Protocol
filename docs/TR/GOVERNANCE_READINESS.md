# Araf Governance Readiness — Owner Kontrollü Yüzeyler

> Kapsam: `ArafEscrow.sol`, `ArafRevenueVault.sol`, `ArafRewards.sol` ve deploy/configure/switch script yüzeyleri.
>
> Bu doküman **runtime davranışı değiştirmez**; uygulanmış on-chain guard'ları ve önerilen operasyonel kontrolleri ayırır.

## 1) Temel governance prensipleri

### Uygulanmış guard'lar
- Owner-only fonksiyonlar Solidity `onlyOwner` guard'ı ile korunur.
- Pause/unpause yüzeyleri OpenZeppelin `Pausable` kullanır ve yalnız belirli yeni giriş akışlarını durdurur: `ArafEscrow`'da yalnız `createSellOrder` / `createBuyOrder` / `fillSellOrder` / `fillBuyOrder`; order iptali ve tüm trade kapanış yolları (release, cancel, ping/autoRelease, challenge, settlement, burn, `expirePaymentWindow`) pause'dan etkilenmez. `ArafEscrow` paused doğar (constructor `_pause()`); `unpause()` mevcut hazine bu escrow'a bağlı vault değilse `TreasuryEscrowMismatch(treasury)` ile revert eder (`setTreasury` ile aynı kontrol), her unpause'da. Vault ve rewards pause kapsamı aşağıdaki tablolardadır.
- Fee, cooldown, reward bps, token config, reputation policy gibi bazı parametrelerde contract seviyesinde üst/alt sınırlar vardır: fee taraf başına ≤ 2000 bps; cooldown ≤ 30 gün; `rewardBps` 4000–7000; token decimals 1–18 ve token'ın `decimals()` değerine eşit, dört tier tavanı da sıfırdan büyük; `cleanPeriod` 7–365 gün, `baseBanDuration` 1 sn–365 gün, `banRiskPointsThreshold` 1 ile `tierMaxRiskPoints[0]` arası, her puan delta'sı ≤ ban eşiği; tier eşikleri `minSuccessfulTrades` artan, `maxRiskPoints` azalan ve `maxRiskPoints[0] ≥ banRiskPointsThreshold`.
- `renounceOwnership()` OpenZeppelin `Ownable`'dan miras gelir ve üç kontratta da kapatılmamıştır; çağrılırsa owner yüzeyleri kalıcı olarak kilitlenir. Production'da çağrılmamalıdır.
- Deploy script public/custom deploy modunda `FINAL_OWNER_ADDRESS` ve `TREASURY_ADDRESS` ayrımını zorlar.
- Rewards treasury switch ayrı script ve explicit env confirmation ile yapılır.

### Operasyonel öneriler — kodda otomatik garanti değildir
- Production owner **kişisel hot wallet olmamalıdır**; multisig veya eşdeğer operasyonel kontrol kullanılmalıdır.
- Multisig/timelock varlığı bu repo tarafından otomatik deploy edilmez. Kullanılacak kontrol modeli deploy öncesi zincir üzerinde ayrıca doğrulanmalıdır.
- Public/custom deploy'larda **final owner** ve **treasury** ayrılmalıdır.
- Config değişiklikleri önceden duyurulmalı, change ticket/runbook ile loglanmalı ve işlem sonrası on-chain getter/event ile doğrulanmalıdır.
- Reward/treasury switch initial deployment ile bundle edilmemelidir; smoke + verify sonrası ayrı change window'da yapılmalıdır.

## 2) Ortak change süreci

Her owner-controlled değişiklik için minimum süreç:

1. **Ön duyuru**: değişiklik amacı, etkilenen kontrat, fonksiyon, parametre, beklenen etki.
2. **Pre-check**: mevcut on-chain değerler, owner adresi, treasury/funding adresleri, token decimals ve chain id.
3. **Execution**: multisig/operasyonel kontrol üzerinden tek amaçlı transaction.
4. **Post-check**: getter/event/manifest/backend readiness doğrulaması.
5. **Log**: tx hash, block, önceki değer, yeni değer, onaylayanlar, rollback/mitigation notu.

## 3) ArafEscrow.sol owner yüzeyleri

| Fonksiyon | Authority kimde olmalı? | Production kontrol modeli | Yanlış konfigürasyon riski | Pre-change checks | Post-change verification |
|---|---|---|---|---|---|
| `transferOwnership(address)` | Final protocol owner | Multisig/eşdeğer; kişisel hot wallet değil | Tüm owner yüzeylerinin kaybı veya tek kişide toplanması | Yeni owner adresi, multisig threshold, chain, zero-address değil, treasury'den ayrı mı? | `owner()` yeni adresi gösteriyor; manifest/runbook güncellendi |
| `setTreasury(address)` | Final owner multisig | Ayrı change window; özellikle vault switch için explicit approval | Yeni işlemlerin protokol gelirleri yanlış adrese yönlenir; rewards/vault wiring bozulabilir. Yalnız çağrıdan sonra açılan işlemleri etkiler: her işlem hazineyi açılışta sabitler (`tradeTreasury(tradeId)`), açık işlemler kapanana kadar sabit hazinelerine öder. Tek yönlü: constructor'da EOA hazine verilebilir, ama `setTreasury` ile değiştirildikten sonra EOA/multisig hazineye geri dönülemez | Mevcut `treasury()`, hedef vault/treasury adresi, hedefin `escrow()` değeri escrow adresine eşit olmalı (aksi hâlde `TreasuryEscrowMismatch`), `EXPECTED_CURRENT_TREASURY_ADDRESS`, vault wiring, smoke/verify sonuçları | `treasury()` hedef adres; geçişten sonra açılan bir işlemin `tradeTreasury(id)` değeri hedefe eşit; revenue event/smoke; backend config güncel |
| `setFeeConfig(uint256,uint256)` | Final owner multisig | Duyurulu parametre değişikliği | Aşırı fee, kullanıcı güven kaybı, eski aktif trade'lerde snapshot beklenti karışıklığı | Mevcut `getFeeConfig()`, max 2000 bps guard, ekonomik analiz, UI copy/env etkisi | `getFeeConfig()` yeni değer; `FeeConfigUpdated`; yeni order snapshot testi |
| `setCooldownConfig(uint256,uint256)` | Final owner multisig | Anti-sybil/risk ekibi onayı | Kullanıcı girişleri gereksiz kilitlenir veya sybil koruması zayıflar | Mevcut `getCooldownConfig()`, max cooldown guard, tier etkisi, support planı | `getCooldownConfig()` yeni değer; `CooldownConfigUpdated`; taker entry smoke |
| `setTokenConfig(address,bool,bool,bool,uint8,uint256[4])` | Final owner multisig | Token onboarding/offboarding runbook'u; girilen decimals kontratta token'ın `decimals()` değeriyle doğrulanır (uyuşmazsa/çağrı başarısızsa `InvalidDecimals`) | Yanlış token, yanlış decimals, yön izinleri veya tier limitleri fon kaybı/revert/market outage yaratır | Token contract adresi, decimals, supported/sell/buy flags, tier max array, liquidity ve frontend/backend env uyumu | `getTokenConfig()` (`decimals` ve `tierMaxAmountsBaseUnit` dahil), `TokenConfigUpdated`, create/fill smoke |
| `setReputationPolicy(...)` | Final owner multisig | Risk/governance onayı | Ban/decay/reward/penalty ekonomisi bozulur; kullanıcılar haksız kısıtlanabilir | Mevcut policy (event geçmişi; politika için ayrı getter yok, `cleanPeriod()` hariç), clean period 7–365 gün, ban süresi ≤ 365 gün, ban threshold ≤ `tierMaxRiskPoints[0]`, delta'lar ≤ threshold, simülasyon. Değişiklik yalnız gelecekteki outcome kayıtlarına uygulanır | `ReputationPolicyUpdated`; birkaç outcome read-model kontrolü |
| `setReputationTierThresholds(uint32[5],uint32[5])` | Final owner multisig | Risk/governance onayı | Tier progression aşırı kolay/zor olur; bond/eligibility ekonomisi bozulur | Array sıraları, max risk monotonic kuralı, ban threshold uyumu, örnek kullanıcı hesapları | `ReputationTierThresholdsUpdated`; `getReputation()` effective tier örnekleri |
| `pause()` | Final owner multisig veya acil durum multisig modülü | Emergency runbook; sebep ve kapsam loglanmalı | Yalnız yeni order oluşturma ve fill durur; order iptali ve açık trade'lerin tüm kapanış yolları çalışmaya devam eder; kullanıcı panik/support yükü | Incident tanımı, hangi akışların duracağı, kapanış akışları açık mı, iletişim metni | `paused()==true`; create/fill revert; close/read smoke |
| `unpause()` | Final owner multisig | Incident kapanış onayı | Sorun çözülmeden yeniden açılırsa tekrar exploit/outage olabilir | Root cause, patch/config doğrulaması, smoke, monitoring; `escrow.treasury()` bu escrow'a bağlı vault olmalı, değilse `unpause()` `TreasuryEscrowMismatch` ile revert eder (deploy sonrası ilk açılış dahil) | `paused()==false`; create/fill smoke; incident log kapanışı |

**İşlem başına sabit hazine (BLG-FL-0001) ve riski.** `ArafEscrow` işlem açılırken o anki `treasury` değerini
`tradeTreasury(tradeId)`'ye yazar; işlemin tüm protokol geliri (ücret, ceza, decay, `burnExpired`) ve vault hook
çağrıları bu sabit adrese gider. Bu yüzden sonraki bir `setTreasury` açık işlemleri kilitleyemez ve fonlarını
alamaz. Bedeli: token işlemin sabit hazinesini kara listeye alırsa ya da o hazinenin gelir hook'u revert ederse, o
işlemin hazineye sıfırdan büyük tutar gönderen her çıkışı revert eder (release, auto-release, uzlaşma, ücretli
PAID/CHALLENGED iptali, `burnExpired`). Owner bu işlemleri artık hazineyi değiştirerek kurtaramaz; yeni hazine
yalnız yeni işlemlere uygulanır. Hazineye hiçbir şey göndermeyen çıkışlar çalışmaya devam eder: `expirePaymentWindow`
(hazine payı 0) ve LOCKED durumda karşılıklı iptal (ücret ve decay yok). Geçişten sonra eski vault, geçişten önce
açılmış işlemlerin gelirini almaya devam eder; bu işlemler kapanana kadar çalışır ve izlenir durumda tutulmalıdır.

## 4) ArafRevenueVault.sol owner yüzeyleri

| Fonksiyon | Authority kimde olmalı? | Production kontrol modeli | Yanlış konfigürasyon riski | Pre-change checks | Post-change verification |
|---|---|---|---|---|---|
| `transferOwnership(address)` | Rewards/vault governance owner | Multisig/eşdeğer | Vault treasury/reward ayarları kaybedilir | Yeni owner multisig, manifest, zero-address değil | `owner()` doğrulaması |
| `setRewardBps(uint256)` | Rewards governance owner | Duyurulu reward split değişikliği | Treasury/reward paylaşımı beklenenden sapar; sürdürülebilirlik bozulur | Mevcut `rewardBps`, 4000–7000 guard, bütçe analizi, mainnet checklist hedefi | `rewardBps()`, `RewardBpsUpdated`, revenue split smoke |
| `setFinalTreasury(address)` | Rewards/vault governance owner | Treasury ops onayı | Treasury share yanlış adrese çekilir | Hedef adres, muhasebe/onay, zero-address değil | `finalTreasury()`, `FinalTreasuryUpdated`, küçük withdraw smoke gerekirse |
| `setRewards(address)` | Rewards/vault governance owner | Sadece doğrulanmış ArafRewards adresi; **yalnız bir kez** ayarlanabilir (ikinci çağrı `RewardsAlreadySet`), owner rewards'ı sonradan başka adrese çeviremez | Reward reserve yetkisiz/yanlış kontrata allocation verebilir | Rewards adresi, `rewards.revenueVault()==vault`, manifest, verify script | `rewards()`, `RewardsUpdated`, allocation dry/smoke |
| `setSupportedToken(address,bool)` | Rewards/vault governance owner | Token support runbook'u | Revenue/funding yanlış token için açılır/kapanır | Token adresi, decimals/env, escrow token config ile uyum | `supportedToken(token)`, `SupportedTokenUpdated` |
| `setProductPool(bytes32,bool,string)` | Rewards/vault governance owner | Product/campaign ops onayı | Sponsor funding yanlış kampanyaya yönlenir; analytics yanıltır | `productId`, metadata URI, enabled flag, campaign owner | `productPools(productId)`, `ProductPoolUpdated` |
| `withdrawTreasuryShare(address,uint256,address)` | Treasury ops multisig | Muhasebe kontrollü withdrawal | Yanlış recipient veya tutar; treasury reserve azalır | `treasuryReserve`, recipient, amount, supported token, accounting approval | `TreasuryShareWithdrawn`, balance/reserve değişimi |
| `withdrawTreasuryShareToFinal(address,uint256)` | Treasury ops multisig | Tercih edilen production withdrawal | Final treasury yanlışsa fon yanlış adrese gider | `finalTreasury`, reserve, amount, accounting approval | Event recipient `finalTreasury`; balances |
| `pause()` / `unpause()` | Rewards/vault governance owner | Emergency runbook | Yalnız sponsor fonlaması (`fundGlobalRewards`, `fundProductRewards`) durur. Escrow revenue hook'ları (`noteEscrowRevenueIntent`, `onArafRevenue`) ve `transferEpochAllocation` bilinçli olarak pause edilemez; böylece vault pause'u escrow çıkışlarını ve epoch finalize/allocation akışını kilitleyemez | Incident, escrow treasury current target, rewards state | `paused()`, sponsor funding revert; revenue hook ve allocation smoke'u çalışmaya devam eder |

## 5) ArafRewards.sol owner yüzeyleri

| Fonksiyon | Authority kimde olmalı? | Production kontrol modeli | Yanlış konfigürasyon riski | Pre-change checks | Post-change verification |
|---|---|---|---|---|---|
| `transferOwnership(address)` | Rewards governance owner | Multisig/eşdeğer | Epoch allocation/finalization/sweep yetkisi kaybedilir | Yeni owner, manifest, threshold | `owner()` doğrulaması |
| `allocateEpochRewards(uint256,address,uint256)` | Rewards governance owner | Epoch allocation runbook'u | Yanlış epoch/token/tutar; reward reserve tüketimi veya claimable yanlışlığı | Epoch durumu, `epochTokenFinalized=false`, vault reserve/external funding, token supported, totalWeight | `epochRewardPool`, `epochTokenAllocated`, `EpochRewardAllocated`, vault reserve değişimi |
| `finalizeEpochToken(uint256,address)` | **Permissionless** (owner yetkisi değil) | Kayıt penceresi (epoch sonu + claimDelay) kapanınca herkes çağırır; epoch'a hedeflenmiş sponsor fonunu havuza çeker | Owner claim'i geciktiremez | — | `epochTokenFinalized`, `EpochTokenFinalizedEvent`, claimable smoke |
| `sweepEpochDust(uint256,address)` | **Permissionless**, alıcı seçilemez | Claim penceresi sonrası kalan pay içinde bulunulan epoch havuzuna devredilir | Talep edilmeyen ödül treasury'ye çekilemez | `epochTokenFinalized`, claim window, claimed weight | `EpochDustRolledOver`, pool conservation |
| `pause()` / `unpause()` | Rewards governance owner | Emergency runbook | Yalnız owner allocation'ı durur; outcome kaydı, finalize ve claim pause'dan etkilenmez (sansür/süpürme kaldıracı yok) | Incident, pending claims, allocation state, user comms | `paused()`, record/claim behavior smoke |

## 6) Deploy/configure/switch script governance yüzeyleri

| Script / yüzey | Authority kimde olmalı? | Production kontrol modeli | Yanlış konfigürasyon riski | Pre-change checks | Post-change verification |
|---|---|---|---|---|---|
| `contracts/scripts/deploy.js` — `ArafReputationLib` + `ArafSettlementLib` deploy, linkli `ArafEscrow` constructor `treasury`, ardından `setTokenConfig(...)`, ardından `transferOwnership(FINAL_OWNER_ADDRESS)` | Treasury ops için treasury; final owner için governance multisig | Public chain'de `CONFIRM_PUBLIC_DEPLOY=yes`; public/custom deploy final owner ile treasury ayrılmış bitmeli | Constructor treasury veya token config yanlış olur ya da ownership deployer/hot wallet'ta kalır | `TREASURY_ADDRESS`, `FINAL_OWNER_ADDRESS`, `CONFIRM_PUBLIC_DEPLOY`, token env'leri, decimals, tier max array'leri, chain id, separation | `escrow.treasury()`, `escrow.owner()`, `getTokenConfig(...)`, deployment manifest, ownership transfer log |
| `contracts/scripts/deployRewards.js` — `ArafRevenueVault(..., finalTreasury, owner)`, `ArafRewards(..., owner)`, `vault.setRewards(...)`, `vault.setSupportedToken(...)` | Rewards governance/deploy ops; final treasury treasury/accounting kontrolünde | Sadece vault/rewards deploy + ilk wiring; **escrow treasury switch yok** | Yanlış vault/rewards owner, yanlış final treasury, yanlış supported token veya public ağda yanlışlıkla fresh escrow deploy | `FINAL_OWNER_ADDRESS`, `FINAL_TREASURY_ADDRESS`, `ARAF_ESCROW_ADDRESS`, USDT/USDC env'leri, `CONFIRM_FRESH_ESCROW_DEPLOY`, manifest overwrite guard `CONFIRM_OVERWRITE_REWARDS_MANIFEST` | Manifest adresleri, `vault.owner()`, `rewards.owner()`, `vault.finalTreasury()`, `vault.rewards()`, supported token'lar, `rewardBps=4000` |
| `contracts/scripts/rewardsOps.js` (configure) — `vault.setRewards(...)`, `vault.setSupportedToken(...)` | Rewards governance ops | Deploy sonrası sadece wiring; treasury switch açıkça yasak | Configure adımı yanlışlıkla treasury switch'e dönüşür veya yanlış rewards/token adresleri wire edilir | Env/manifest adresleri, `CONFIRM_SWITCH_TREASURY_TO_VAULT` yokluğu, vault owner authority, token env'leri | `vault.rewards()`, `supportedToken(usdt/usdc)`, `escrow.treasury()` değişmedi |
| `contracts/scripts/rewardsOps.js` (verify) — read-only owner-readiness doğrulaması | Read-only ops | Go-live readiness verification; authority değiştiren tx değildir | Eksik/mismatched owner, treasury, rewards veya token wiring fark edilmez | Env/manifest adresleri, optional `EXPECT_ESCROW_TREASURY_ADDRESS`, RPC/chain id | OK/fail çıktıları; `vault.owner`, `rewards.owner`, `rewardBps=4000`, token support, optional treasury match |
| `contracts/scripts/rewardsOps.js` (switch-treasury) — `escrow.setTreasury(vault)` | Final owner multisig | Ayrı explicit change window; `CONFIRM_TREASURY_SWITCH=true` | Escrow treasury yanlış vault'a geçer; revenue redirect riski | Vault/rewards/escrow wiring (`vault.escrow()` escrow adresine eşit olmalı, aksi hâlde `TreasuryEscrowMismatch`), token support, `rewardBps` (script go-live için 4000 ister; farklıysa `ALLOW_NON_4000_REWARD_BPS=true` gerekir), `EXPECTED_CURRENT_TREASURY_ADDRESS`, smoke/verify tamam; geçiş tek yönlü (EOA/multisig hazineye dönüş yok) | `escrow.treasury()==vault`, revenue hook smoke, readiness log |
| `contracts/scripts/smokeRewards.js` — local `vault.setRewards(...)`, `vault.setSupportedToken(...)`, `setRewardBps(...)` guard kontrolleri | Sadece deploy/QA ops | Validation-only; production governance değişikliği için kullanılmaz | Public smoke production owner credential'larıyla çalışırsa yanıltıcı olur veya state değiştirir | Local/staging mi; public ise `CONFIRM_PUBLIC_SMOKE=yes`; adres/signer'ların production governance adresleri olmadığı | Smoke çıktısı; hiçbir production owner state değişmediği doğrulaması |

## 7) Go-live governance kapıları

Bu kapılar tek ana listededir: [MAINNET_READINESS_CHECKLIST.md §7](./MAINNET_READINESS_CHECKLIST.md#7-mainnet-açılış-listesi).
