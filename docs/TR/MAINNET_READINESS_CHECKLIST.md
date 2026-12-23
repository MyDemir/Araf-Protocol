# Mainnet Hazırlık Checklist'i (Stabilization / Runbook)

> Governance notu: Owner-controlled tüm protocol yüzeyleri, pre/post-change kontrolleri ve production owner modeli için bkz. [`docs/TR/GOVERNANCE_READINESS.md`](./GOVERNANCE_READINESS.md).

> Amaç: Bu doküman **mainnet deploy zorunluluğu** getirmez; production/staging güvenlik doğrulaması için kullanılır.
>
> Mainnet için **tek ana liste** budur; DEPLOYMENT_GUIDE, GOVERNANCE_READINESS ve REWARDS_ROLLOUT buraya bağlanır.

## 1) Zorunlu Ortam Değişkenleri (Production fail-closed)

### Backend core
- `MONGODB_URI`
- `REDIS_URL`
- `JWT_SECRET`
- `ALLOWED_ORIGINS` (production'da wildcard değil, açık origin listesi)
- `ARAF_ESCROW_ADDRESS`
- `BASE_RPC_URL`
- `EXPECTED_CHAIN_ID` (kanonik chain env; Base Mainnet için `8453`)
- `SIWE_DOMAIN`
- `SIWE_URI`

Kritik not:
- `BASE_RPC_URL` zorunludur; backend worker artık public `https://mainnet.base.org` fallback kullanmaz.
- `ARAF_ESCROW_ADDRESS` tanımlı ve worker aktifken `BASE_RPC_URL` eksikse worker fail-closed davranır.

### Worker / replay güvenliği
- `WORKER_START_BLOCK` **veya** `ARAF_DEPLOYMENT_BLOCK` (checkpoint yoksa production'da zorunlu)
- `BASE_WS_RPC_URL` (opsiyonel; WS aboneliği açılmaz, canlı izleme HTTP yoklamasıdır)
- `WORKER_FINALITY_DEPTH` (production varsayılanı `6`; daha düşük verilmemeli)

### Opsiyonel backend env
- `RELAYER_PRIVATE_KEY` — yalnız permissionless bakım çağrıları için (`decayReputation`, `ArafRewards.recordTradeOutcomes`); tanımsızsa reputation decay ve reward outcome recorder job'ları çalışmaz. Fon taşıyan bir anahtar olmamalıdır.
- `READY_INTERNAL_TOKEN` — `/ready` ayrıntılı görünümü için; yoksa kimliksiz çağrı redakte görünüm alır.
- `ADMIN_WALLETS` — `/api/admin` paneline erişebilecek cüzdanlar. Panel okuma yanında yalnız operasyonel ayar yazar (ödeme rayı anahtarları, runtime ayarlar, sosyal bağlantılar; yazmalar sıkı limitli ve denetim kayıtlıdır); fon taşıyamaz, kontrat yetkisi yoktur.
- `ESCROW_REGISTRY_GUARD_MODE` (`off` | `warn` | `enforce`) — Mongo `escrow_registry` kaydı ile env'deki escrow/chain uyuşmazsa (ya da kayıt okunamazsa) `enforce`'ta worker/işler/escrow route'ları kapanır. `NODE_ENV=production`'da varsayılan `enforce`, diğerlerinde `warn`. Kayıt ilk kez `escrow-registry-adopt` workflow'u ile yazılır; bkz. [`docs/TR/DEPLOYMENT_GUIDE.md`](./DEPLOYMENT_GUIDE.md).

### Rewards rollout env (backend/frontend + contracts uyumu)
- `ARAF_REVENUE_VAULT_ADDRESS`
- `ARAF_REWARDS_ADDRESS`
- `FINAL_TREASURY_ADDRESS`
- Base Mainnet token env:
  - `BASE_MAINNET_USDT_ADDRESS`
  - `BASE_MAINNET_USDC_ADDRESS`
- Base Sepolia token env:
  - `BASE_SEPOLIA_USDT_ADDRESS`
  - `BASE_SEPOLIA_USDC_ADDRESS`

### Deploy ownership güvenliği
- `TREASURY_ADDRESS`
- `FINAL_OWNER_ADDRESS` (public/custom deploy için zorunlu, `TREASURY_ADDRESS` ile aynı olamaz)

### KMS / encryption
- `KMS_PROVIDER`
- `KMS_PROVIDER=env` production'da kullanılmamalı.
- HKDF değişikliğinden önce yazılmış PII ciphertext'leri için migration/runbook gereksinimi ayrıca doğrulanmalı: [`docs/TR/PII_ENCRYPTION_MIGRATION.md`](./PII_ENCRYPTION_MIGRATION.md).
- KMS seçimine göre ilgili env'ler:
  - AWS: `AWS_ENCRYPTED_DATA_KEY`, `AWS_REGION` (`AWS_KMS_KEY_ARN` gerekmez, kod okumaz)
  - Vault: `VAULT_ADDR`, `VAULT_TOKEN`, `VAULT_KEY_NAME`

---

## 2) Proof of Peace Rewards — Final Go-Live Sırası (zorunlu sıra)

Aşağıdaki sıra **bozulmamalıdır**:

1. **Contracts deployed**
   - `ArafReputationLib` → `ArafSettlementLib` → linkli `ArafEscrow` (`contracts/scripts/deploy.js`; var olan deployment veya ayrı migration). Library adresleri manifest'te doğrulanmalı.
   - ArafRevenueVault
   - ArafRewards
   - Hedef ağ EIP-1153 transient storage'ı desteklemeli (vault `tstore`/`tload` kullanır; derleme hedefi `cancun`).
2. **Vault/Rewards configured**
   - `vault.rewards == ArafRewards` (`setRewards` yalnız bir kez çağrılabilir; yanlış adres sonradan düzeltilemez)
   - USDT/USDC `supportedToken=true`
   - `rewardBps == 4000` başlangıç doğrulaması
3. **Backend/frontend env updated**
   - Kontrat adresleri ve chain-aware token env'leri güncellendi
   - Backend mirror-only, frontend authority-free davranışı doğrulandı
4. **Smoke verified**
   - Local/staging smoke senaryoları geçti
   - Public chain'de yalnız kontrollü doğrulama komutları çalıştırıldı
5. **Yalnız bundan sonra** `ArafEscrow.treasury -> ArafRevenueVault` switch
   - Ayrı change window
   - `EXPECTED_CURRENT_TREASURY_ADDRESS` ile guard zorunlu

> Kritik: Treasury switch deployment ile aynı adımda yapılmamalıdır. `setTreasury` yalnız bu escrow'a bağlı bir `ArafRevenueVault` kabul eder (`vault.escrow() == escrow`); aksi hâlde `TreasuryEscrowMismatch` ile geri döner.

---

## 3) Rewards Model Doğrulama Maddeleri

- Rewards, **trade cashback değildir**.
- Eligibility yalnız **ArafEscrow terminal outcome** verisinden üretilir.
- Backend yalnız mirror/read-model katmanıdır; recipient seçemez.
- Admin recipient seçemez.
- Sponsor/funder recipient seçemez.
- `paymentRiskLevel` reward multiplier değildir.
- MVP'de auto-release / burn / mutual cancel / disputed release / ödeme penceresi aşımı zero-weight'tir.
- MVP'de Tier 0 reward eligibility dışıdır.
- Protokol ücreti ödemeyen tarafın (snapshot ücreti 0) ağırlığı 0'dır; sıfır ücretli wash-trade havuzu bedelsiz emmemelidir (K3-02).
- `rewardBps` yalnız 4000–7000 aralığındadır (başlangıç 4000).

### 3.1 Oyun teorisi doğrulama maddeleri

- Fast clean release, en yüksek pozitif weight sınıfı olarak doğrulanmalıdır.
- Slow clean release, fast clean release'ten daha düşük weight üretmelidir.
- Partial settlement düşük pozitif weight üretmeli; clean release ile aynı sınıfa konmamalıdır.
- Auto-release zero-weight kalmalıdır; maker inaktivitesi rewardable olmamalıdır.
- Mutual cancel zero-weight kalmalıdır; cancel-loop farming yüzeyi açılmamalıdır.
- Disputed release zero-weight kalmalıdır; challenge-sonra-release farming teşvik edilmemelidir.
- Burn zero-weight kalmalıdır; deadlock hiçbir koşulda rewardable olmamalıdır.
- Ödeme penceresi aşımı (`PAYMENT_WINDOW_EXPIRED`) zero-weight kalmalıdır.
- Beklenen reward, sentetik hacim / wash trading maliyetinden düşük kalacak şekilde rollout bütçesi izlenmelidir.
- Reward dili kullanıcıya cashback, getiri garantisi veya işlem başına sabit rebate olarak sunulmamalıdır.

---

## 4) Stabilization Doğrulama Adımları (Deploy gerektirmez)

Komutlar kök dizinden çalışır.

1. **Token config doğrulaması (kanonik getter)**: `deploy.js` her token için `getTokenConfig` değerini geri okuyup karşılaştırır; testleri `npm --prefix contracts test -- --grep "deploy script"`. Dağıtılmış kontratta ayrı bir salt okunur komut henüz yazılmadı.
2. **Ownership doğrulaması**: vault/rewards için `REWARDS_OP=verify` (`npm --prefix contracts run verify:rewards`, base-sepolia; mainnet'te `REWARDS_OP=verify npx hardhat run scripts/rewardsOps.js --network base`, `contracts/` içinden). `escrow.owner()` için ayrı komut henüz yazılmadı.
3. **Chain fail-closed doğrulaması**: `npm --prefix backend test -- expectedChain`
4. **Worker checkpoint + finality doğrulaması**: `npm --prefix backend test -- eventListener.finalityDepth eventListener.replayCheckpoint`
5. **Health / readiness doğrulaması**: §5'teki `curl` komutları; canlı backend'de `FLY_APP_NAME=<app> bash .github/scripts/stage-runtime-env.sh health` ve `... guard-mode` (`escrowRegistry.mode=enforce` ve `escrowRegistry.ok=true` ister; workflow'daki rotasyon öncesi çağrı `GUARD_MODE_ONLY=1` ile yalnız modu kontrol eder).
6. **Frontend production policy doğrulaması**: `npm --prefix frontend test -- chainPolicy`
7. **Reward/game-theory guardrail doğrulaması**: `npm --prefix contracts test -- --grep "ArafRewards|Proof of Peace|partial settlement"`

---

## 5) Smoke Test Komutları (local/staging)

- `npm run test:all` (kökten: backend + frontend + contracts + ABI drift)
- `npm run test:abi-drift`
- `cd backend && npm test -- --runInBand`
- `cd contracts && npm test -- --grep "deploy script|rewards"`
- `cd contracts && npm test -- --grep "ArafRewards|Proof of Peace|partial settlement"`
- `cd frontend && npm test`
- `cd frontend && npm run build`
- `curl -s http://localhost:4000/health`  (varsayılan `PORT=4000`)
- `curl -s -o /dev/null -w "%{http_code}\n" http://localhost:4000/ready`

---

## 6) Rollback Notları

1. Önce backend worker süreçlerini durdur.
2. Önceki backend/frontend sürümünü geri alıp yeniden başlat.
3. Checkpoint'i sadece en son güvenli işlenmiş bloğa geri al (asla ileri alma).
4. Trafiği açmadan readiness ve smoke kontrollerini tekrar çalıştır.

## 7) Mainnet açılış listesi

**Kararlar ve ön koşullar**
- [ ] Harici akıllı kontrat güvenlik denetimi tamamlandı, bulgular çözüldü
- [ ] **Mainnet token kararı** verildi (açık: Base USDT `0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2` köprülü tokendır, Tether resmî desteği yoktur)
- [ ] Gnosis Safe multisig yapılandırıldı (en az 3/5); treasury ve final owner adresleri belli ve farklı; production owner kişisel hot wallet değil
- [ ] Rewards `FINAL_TREASURY_ADDRESS` muhasebe/treasury kontrolünde
- [ ] Mainnet için ayrı Fly app, ayrı Vercel hedefi, ayrı Mongo/Redis/RPC/JWT ve KMS
- [ ] **Mainnet deploy workflow'u henüz yok**: beş workflow 84532'ye sabittir; yol (yeni ya da parametreli workflow, ya da elle adımlar) belirlendi

**Deploy**
- [ ] AWS KMS (ya da Vault) aktif, şifreli data key ve KMS self-test sınandı
- [ ] `NODE_ENV=production`; MockERC20 deploy edilmedi
- [ ] `BASE_MAINNET_USDT_ADDRESS` / `BASE_MAINNET_USDC_ADDRESS` tanımlı
- [ ] `setTokenConfig` sonrası zincir üstü doğrulama loglarda görüldü (`getTokenConfig(token).supported == true`)
- [ ] Kontrat ve iki library BaseScan'de doğrulandı
- [ ] Ownership final owner'a devredildi; `pause()` / `unpause()` Safe'ten çalışıyor (`unpause()` yalnız `escrow.treasury()` bağlı vault iken geçer; değilse `TreasuryEscrowMismatch`)
- [ ] Escrow registry kaydı elle adopt edildi ([DEPLOYMENT_GUIDE Adım 4b](./DEPLOYMENT_GUIDE.md#adım-4b--escrow-registry-kaydı-backend-deployundan-önce))

**Doğrulama**
- [ ] `GET /health` yalnız liveness (bayat worker'da `503`); `GET /ready` readiness kapısı ve `escrowRegistry.ok: true`
- [ ] Event listener logları temiz (canlı izleme HTTP yoklaması; WS aboneliği açılmaz)
- [ ] DLQ derinliği `GET /api/admin/summary` (`dlq`) ile izleniyor (yerleşik alarm webhook'u yok)
- [ ] Frontend'de gerçek token adresleri doğru; frontend `.env` auto-write production'da atlandı (beklenen)
- [ ] SIWE domain production domain'iyle eşleşiyor; rate limit testleri geçti
- [ ] Verify/smoke geçti

**Treasury switch ve kayıt**
- [ ] Deploy ve configure tamamlandı; treasury switch henüz yapılmadı
- [ ] Treasury switch için ayrı duyuru, ayrı tx, ayrı post-check var
- [ ] Tüm config değişiklikleri tx hash ve önce/sonra değerlerle loglandı

## 8) Olay Runbook'u: Bir Token'ın Desteğini Kapatma

`setTokenConfig` ile desteği kapatmak yalnız **yeni emir açılmasını** durdurur; `fillSellOrder` / `fillBuyOrder` token ayarını kontrol etmez, açık emirler dolmaya devam eder.

1. Owner `setTokenConfig(token, false, false, false, decimals, tierLimits)` çağırır (`decimals` ve tier limitleri mevcut değerlerle; sıfır limit reddedilir).
2. Açık emirlerin dolması da durmalıysa owner `pause()` çağırır. Tek durdurma yolu budur ve **tüm token'ları** etkiler: emir açma ve doldurma durur; iptal ve mevcut trade'lerin çıkışları açık kalır.
3. İlgili token'ın açık emirlerini listeleyin ve sahiplerinden iptal etmelerini isteyin (emri yalnız sahibi iptal edebilir; pause sırasında da çalışır).
4. `unpause()` öncesi o token'da açık emir kalmadığını doğrulayın; kalan emirler unpause sonrası yeniden doldurulabilir. `unpause()` her seferinde hazinenin bu escrow'a bağlı vault olduğunu denetler; değilse `TreasuryEscrowMismatch(treasury)` ile revert eder.

## Go-Live Öncesi Doğrulama
- Vault kontrat adresi deployment manifest/config üzerinden doğrulanmalıdır.
- Rewards kontrat adresi deployment manifest/config üzerinden doğrulanmalıdır.
- Supported token seti USDT/USDC olmalıdır.
- `rewardBps` başlangıcı 4000 olmalıdır.
- Backend/frontend read-only / mirror-only kalmalıdır.
- Backend/frontend reward eligibility, weight, outcome, recipient veya claimable authority tanımlamamalıdır.
- Treasury switch deployment sürecinin parçası değildir.
- Treasury switch doğrulama sonrası ayrı ve açık bir operasyon olarak yürütülmelidir.
- Production adresleri hardcode edilmemelidir.
- Treasury switch öncesi smoke ve verify komutları başarılı olmalıdır (`npm run smoke:rewards` yerel Hardhat ağında çalışır; `npm run verify:rewards` salt okunur wiring kontrolüdür; `npm run switch:rewards:treasury` `CONFIRM_TREASURY_SWITCH=true` ve `EXPECTED_CURRENT_TREASURY_ADDRESS` ister; `contracts/` içinden).
- Escrow kontrat gereği paused doğar (constructor `_pause()`; `deploy.js` yalnız `paused() == true` doğrular). `unpause()` yalnız `escrow.treasury()` bu escrow'a bağlı vault iken geçer, değilse `TreasuryEscrowMismatch(treasury)`; hazine işlem başına sabitlendiği için hiçbir işlem geçici hazineye bağlanamaz. Sıra: `verify:rewards` → `switch:rewards:treasury` → `escrow.treasury() == vault` doğrula → multisig'ten `escrow.unpause()` → `paused() == false` kontrol (bkz. [`DEPLOYMENT_GUIDE.md` §7](./DEPLOYMENT_GUIDE.md#7-kontrat-deploy-sırası)).
- Fast clean release / partial settlement / zero-weight outcome kayıtları staging'de doğrulanmalıdır.
- Sponsor/funder recipient seçememelidir.
- Admin reward reserve'i treasury gibi çekememelidir.
- Reward bütçesi wash-trade maliyetiyle karşılaştırılarak kontrollü tutulmalıdır.
- Rewards abuse için read-only observability planı dashboard/runbook olarak takip edilmelidir: [`docs/TR/REWARDS_ABUSE_OBSERVABILITY.md`](./REWARDS_ABUSE_OBSERVABILITY.md).
