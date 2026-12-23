# Araf Protokol: Ortam Değişkenleri (env) Başvuru Belgesi

> Bu belge koddan çıkarılmıştır (ana dal üzerinde doğrulandı; son doğrulama: 2026-12-23). Her değişkenin en az bir kullanım yeri açılıp okunmuştur.
> Gerçek değer/sır yazılmaz; yalnız biçim örnekleri verilir. Emin olunamayan yerler "doğrulanmadı" diye işaretlidir.
> Kaynaklar: `contracts/hardhat.config.js`, `contracts/scripts/*`, `backend/scripts/**`, `frontend/src/**`,
> `.github/workflows/{ci,deploy-base-sepolia,deploy-runtime-base-sepolia,escrow-registry-adopt,rotate-escrow,scope-escrow-mirrors}.yml`, `docs/TR/DEPLOY_BASE_SEPOLIA.md`, `backend/fly.toml`, `backend/Dockerfile`, `frontend/vercel.json`, `*/.env.example`,
> `docs/TR/DEPLOYMENT_GUIDE.md`, `docs/TR/MAINNET_READINESS_CHECKLIST.md`.

## İçindekiler
1. [Önce bunu oku](#1-önce-bunu-oku)
2. [Contracts](#2-contracts-contractsenv)
3. [Backend](#3-backend-backendenv--fly-secrets)
4. [Frontend](#4-frontend-frontendenv--vercel-build-env)
5. [Gizli mi? (🔒)](#5-gizli-mi-)
6. [Eski / kullanılmayan / takma adlar](#6-eski--kullanılmayan--takma-adlar)
7. [Workflow'un otomatik ayarladıkları](#7-workflowun-otomatik-ayarladıkları)
8. [GitHub Secrets ve Variables (Base Sepolia)](#8-github-secrets-ve-variables-base-sepolia)
9. [Çalışma ayarları (admin panelinden)](#9-çalışma-ayarları-admin-panelinden)

---

## 1. Önce bunu oku

Değişkenler 4 yere girilir:

| Nereye | Ne için | Nasıl |
|---|---|---|
| **Yerel geliştirme** | `contracts/.env`, `backend/.env`, `frontend/.env` | `npm run init:env` (`npm run setup` sonunda da çalışır) eksik `.env` dosyalarını `.env.example`'dan oluşturur ve `backend/.env` için `JWT_SECRET`/`MASTER_ENCRYPTION_KEY` üretir; var olan `.env`'ye dokunmaz (placeholder varsa uyarır, `--fix-secrets` ile yeniler). Elle: `cp .env.example .env`. |
| **GitHub** Secrets ve Variables | Base Sepolia deploy workflow'ları için tek giriş noktası | `gh secret set` / `gh variable set` (`docs/TR/DEPLOY_BASE_SEPOLIA.md`). Sen yalnız buraya girersin. |
| **Fly.io** (backend production) | Backend'in tüm production değişkenleri | **Workflow yazar** (`flyctl secrets import --stage`, sonra `flyctl deploy`). `PORT`/`NODE_ENV` zaten `backend/fly.toml [env]`'de. Workflow'un yazmadığı değerler (ör. `ORIGIN_SHARED_SECRET`, `READY_INTERNAL_TOKEN`, `SOCIAL_LINK_ALLOWED_HOSTS`) elle `fly secrets set` ile girilir. |
| **Vercel** (frontend build) | `VITE_*` | **`VITE_*` değerlerini workflow verir** (`vercel deploy --build-env ...`; yalnız `deploy_frontend=true` iken). Vercel Git otomatik deploy'u kapalıdır. Proje env'ine yalnız runtime değeri (`ORIGIN_SHARED_SECRET`) elle girilir. |

Kısaltmalar: `C/.env` = `contracts/.env` · `B/.env` = `backend/.env` · `F/.env` = `frontend/.env` · `GH` = GitHub secret/variable ·
`Fly` = Fly secret (workflow yazar) · `Vercel` = Vercel build-env (workflow verir) · `terminal` = komut satırında geçici.
Tablolardaki "Nereye girilir" sütunu Base Sepolia/Mainnet için **hedef yeri** gösterir; Sepolia'da `Fly`/`Vercel` değerlerini workflow yazar (bkz. 7).

> **Base Sepolia demosu için elle girmen gerekenler**: tam liste, biçim ve davranış [8. GitHub Secrets ve Variables](#8-github-secrets-ve-variables-base-sepolia) bölümündedir. Deploy adımları: [DEPLOY_BASE_SEPOLIA.md](./DEPLOY_BASE_SEPOLIA.md).
>
> Toplam: **12 zorunlu giriş** (7 secret + 5 variable), frontend ile **15**. Ayrıca `ORIGIN_SHARED_SECRET` (isteğe bağlı) elle iki yere girilir: Fly secret ve Vercel proje env (bkz. 3.1). `contracts/.env` için elle giriş yoktur.
> Fly uygulaması ve Vercel projesi bir kez oluşturulmalıdır ([Tek seferlik hazırlık](./DEPLOY_BASE_SEPOLIA.md#tek-seferlik-hazırlık)).

---

## 2. Contracts (`contracts/.env`)

Hardhat `contracts/.env` dosyasını yükler. Ağ, env ile değil `--network <hardhat|localhost|base-sepolia|base>` ile seçilir.
Bu paketteki değişkenler Fly/Vercel'e girmez; workflow bunları `contracts/.env` yazmadan, yalnız deploy adımının ortamına verir (`deploy-base-sepolia.yml` 'Deploy contracts to Base Sepolia' adımı, bkz. 7.3). **53 değişken okunuyor** (`NODE_PATH` dahil; + yalnız örnekte/belgede olanlar: bkz. 6).

Sütunlar: Y = Yerel, S = Base Sepolia, M = Mainnet. "Zorunlu": her zaman / ilgili işte / opsiyonel (varsayılan).

### 2.1 Ağ ve imzalayıcı

| Değişken | Ne işe yarar | Zorunlu mu? | Y | S | M | Nereye | Kullanıldığı yer |
|---|---|---|---|---|---|---|---|
| `BASE_SEPOLIA_RPC_URL` | Base Sepolia RPC adresi | `--network base-sepolia` iken; yoksa hata | gerekmez | `https://…alchemy…/v2/KEY` | gerekmez | C/.env | `hardhat.config.js` |
| `BASE_RPC_URL` | Base Mainnet RPC adresi | `--network base` iken; yoksa hata | gerekmez | gerekmez | `https://…/v2/KEY` | C/.env | `hardhat.config.js` |
| 🔒 `DEPLOYER_PRIVATE_KEY` | Public ağlarda imzalayan cüzdanın özel anahtarı | Public ağlarda (yoksa hesap listesi boş kalır) | gerekmez | `0x…64 hex` | `0x…64 hex` | C/.env | `hardhat.config.js` |
| 🔒 `ETHERSCAN_API_KEY` | Etherscan V2 API anahtarı (etherscan.io hesabı; Base dahil tüm zincirlerde geçerli). `BASESCAN_API_KEY` yerine geçer | Opsiyonel (`""`) | gerekmez | opsiyonel | opsiyonel | C/.env | `hardhat.config.js` (`etherscan.apiKey`) |
| 🔒 `BASESCAN_API_KEY` | **Eski**; yalnız `ETHERSCAN_API_KEY` boşsa yedek okunur. basescan.org V1 anahtarı artık hiçbir şeyi doğrulamaz | Opsiyonel (`""`) | gerekmez | kaçının | kaçının | C/.env | `hardhat.config.js` |
| `VERIFY_AFTER_DEPLOY` | `true` = `deploy.js` 5 onay bekler, sonra `verify.js` mantığını çalıştırır; hata yalnız uyarır | Opsiyonel (`false`) | yok sayılır | opsiyonel | opsiyonel | terminal | `deploy.js` |
| `VERIFY_DRY_RUN` | `true` = `verify.js` ağ çağrısı yapmadan planı yazdırır | Opsiyonel (`false`) | opsiyonel | opsiyonel | opsiyonel | terminal | `verify.js` |
| `VERIFY_RETRIES` / `VERIFY_RETRY_DELAY_MS` | Explorer bytecode'u henüz indekslemediyse deneme sayısı (varsayılan 5) / bekleme (varsayılan 20000 ms) | Opsiyonel | opsiyonel | opsiyonel | opsiyonel | terminal | `verify.js` |
| `REPORT_GAS` | `true` ise gas raporu | Opsiyonel (kapalı) | `false` | `false` | `false` | C/.env | `hardhat.config.js` |
| 🔒 `CMC_API_KEY` | Gas raporunda fiyat için CoinMarketCap anahtarı | Opsiyonel | gerekmez | gerekmez | gerekmez | C/.env | `hardhat.config.js` |
| `ARAF_SOLCJS_PATH` | Native derleyici indirilemeyen ortamda `soljson.js` yolu | Opsiyonel (etkisiz) | nadiren | nadiren | nadiren | C/.env | `hardhat.config.js` |
| `NODE_PATH` | `hardhat.config.js` bunu okur ve `contracts/node_modules` ekleyip kendisi geri yazar; sizin girmeniz gerekmez | Opsiyonel (otomatik) | gerekmez | gerekmez | gerekmez | (girmeyin) | `hardhat.config.js` |
| `NODE_ENV` | `production` ise deploy token adreslerini zorunlu kılar | Opsiyonel | boş | boş | boş | C/.env, terminal | `scripts/deploy.js` |

### 2.2 Escrow deploy (`scripts/deploy.js`)

| Değişken | Ne işe yarar | Zorunlu mu? | Y | S | M | Nereye | Kullanıldığı yer |
|---|---|---|---|---|---|---|---|
| `CONFIRM_PUBLIC_DEPLOY` | Public zincir deploy onayı (`yes` olmalı) | Public ağda zorunlu | gerekmez | `yes` | `yes` | C/.env, terminal | `deploy.js` |
| `TREASURY_ADDRESS` | Protokol kasası (escrow constructor argümanı); `deployRewards.js` yerelde yeni escrow deploy edecekse de ister | Her deploy'da | `0x…40 hex` | `0x…40 hex` | Gnosis Safe | C/.env | `deploy.js` |
| `FINAL_OWNER_ADDRESS` | Deploy sonu sahiplik devri; rewards owner varsayılanı deployer | Public/custom: zorunlu ve treasury'den farklı; local: varsayılan treasury | opsiyonel | zorunlu | zorunlu | C/.env | `deploy.js` |
| `BASE_SEPOLIA_USDT_ADDRESS` / `_USDC_` | Sepolia token adresleri | 84532 deploy'unda zorunlu (`MAINNET_*` reddedilir) | gerekmez | `0x…40 hex` | gerekmez | C/.env | `deploy.js` |
| `BASE_MAINNET_USDT_ADDRESS` / `_USDC_` | Mainnet token adresleri | 8453 deploy'unda zorunlu | gerekmez | gerekmez | `0x…40 hex` | C/.env | `deploy.js` |
| `USE_EXTERNAL_TOKEN_ADDRESSES` | `true` ise local/custom'da mock yerine harici token | Opsiyonel (`false`) | `false` | gerekmez | gerekmez | C/.env | `deploy.js` |
| `EXTERNAL_USDT_ADDRESS` / `_USDC_` | Yukarıdaki durumda harici token adresleri (Base dışı zincir) | `USE_EXTERNAL…=true` ve Base zinciri değilse | opsiyonel | gerekmez | gerekmez | C/.env | `deploy.js` |
| `CODESPACE_NAME` | Codespaces adı; `frontend/.env`'deki `VITE_API_URL`'i yeniden yazar | Opsiyonel; yalnız local | otomatik | gerekmez | gerekmez | Codespaces ortamı | `deploy.js` |
| `TEST_TOKEN_SYMBOL` / `TEST_TOKEN_NAME` | `deployTestToken.js` token sembolü/adı (varsayılan `tUSDT` / `Test Tether USD`) | Opsiyonel | gerekmez | opsiyonel | gerekmez | C/.env, terminal | `deployTestToken.js` |
| `CONFIRM_TEST_TOKEN_DEPLOY` | Public (84532) ağda test token deploy onayı (`yes`); yalnız 84532/31337 çalışır | Sepolia'da zorunlu | gerekmez | `yes` | yasak (8453'te hata) | C/.env, terminal | `deployTestToken.js` |
| `ARAF_DEPLOYMENTS_DIR` | Deploy manifest klasörü (varsayılan `contracts/deployments`); `deploy.js` ve `deployRewards.js` aynı klasörü kullanır | Opsiyonel | opsiyonel | opsiyonel | opsiyonel | terminal | `deploy.js`, `deployRewards.js` |
| `DEPLOY_CONFIRMATIONS` | Deploy sonrası beklenen onay sayısı (hardhat/localhost'ta 1) | Opsiyonel (`2`) | `1` | opsiyonel | opsiyonel | terminal | `lib/waitForCode.js` |
| `SKIP_FRONTEND_ENV_WRITE` | `true` ise local deploy `frontend/.env`'e adres yazmaz | Opsiyonel; yalnız local | opsiyonel | gerekmez | gerekmez | terminal | `deploy.js` |

### 2.3 Rewards deploy / işletme (`deployRewards.js`, `rewardsOps.js`, `smokeRewards.js`, `gasBaseline.js`)

| Değişken | Ne işe yarar | Zorunlu mu? | Y | S | M | Nereye | Kullanıldığı yer |
|---|---|---|---|---|---|---|---|
| `ARAF_ESCROW_ADDRESS` | Var olan escrow adresi | Public'te zorunlu; local'de yoksa taze escrow deploy eder | opsiyonel | `0x…40 hex` | `0x…40 hex` | C/.env | `deployRewards.js`, `rewardsOps.js` |
| `FINAL_TREASURY_ADDRESS` | Rewards için nihai treasury | Public'te zorunlu; local varsayılan deployer | opsiyonel | zorunlu | zorunlu | C/.env | `deployRewards.js` |
| `CONFIRM_FRESH_ESCROW_DEPLOY` | Yalnız hata metnini değiştirir; public'te yeni escrow deploy ETMEZ | Opsiyonel | gerekmez | gerekmez | gerekmez | terminal | `deployRewards.js` |
| `CONFIRM_OVERWRITE_REWARDS_MANIFEST` | Mevcut `<ağ>-rewards.json` kritik adreslerini ezmek için `yes` | Yalnız ezerken | gerekmez | gerektiğinde | gerektiğinde | terminal | `deployRewards.js` |
| `ARAF_REVENUE_VAULT_ADDRESS` | Revenue vault adresi (önce env, sonra manifest) | `configure`/`verify`/`switch` işlerinde | opsiyonel | manifestten | manifestten | C/.env | `rewardsOps.js` |
| `ARAF_REWARDS_ADDRESS` | Rewards kontratı adresi (önce env, sonra manifest) | Aynı | opsiyonel | manifestten | manifestten | C/.env | `rewardsOps.js` |
| `USDT_ADDRESS` / `USDC_ADDRESS` | Rewards işlerinde token adresi (önce env, sonra manifest) | Aynı | opsiyonel | manifestten | manifestten | C/.env | `rewardsOps.js` |
| `REWARDS_OP` | `configure`/`verify`/`switch-treasury`; boşsa npm script adından çıkar | Opsiyonel | gerekmez | opsiyonel | opsiyonel | terminal | `rewardsOps.js` |
| `CONFIRM_TREASURY_SWITCH` | Treasury'yi vault'a geçirmek için `true` | Yalnız `switch-treasury` | gerekmez | gerektiğinde | gerektiğinde | terminal | `rewardsOps.js` |
| `EXPECTED_CURRENT_TREASURY_ADDRESS` | `switch-treasury` için mevcut treasury adresi | Yalnız `switch-treasury` | gerekmez | gerektiğinde | gerektiğinde | terminal | `rewardsOps.js` |
| `EXPECT_ESCROW_TREASURY_ADDRESS` | `verify`'da `escrow.treasury()` ek kontrolü | Opsiyonel | gerekmez | opsiyonel | opsiyonel | terminal | `rewardsOps.js` |
| `ALLOW_NON_4000_REWARD_BPS` | `true` ise rewardBps≠4000 kontrolünü bilerek atlar | Opsiyonel (kapalı) | gerekmez | gerekmez | gerekmez | terminal | `rewardsOps.js` |
| `CONFIRM_SWITCH_TREASURY_TO_VAULT` | Eski bayrak: `configure`'da set edilirse işlemi reddeder | Kullanmayın | gerekmez | gerekmez | gerekmez | (örnekte yok) | `rewardsOps.js` |
| `CONFIRM_PUBLIC_SMOKE` | Public ağda smoke testi onayı (`yes`) | Public'te smoke için | gerekmez | `yes` | `yes` | terminal | `smokeRewards.js` |
| `GAS_BASELINE_OUT` | Gas tablosunun JSON çıktı yolu | Opsiyonel | opsiyonel | gerekmez | gerekmez | terminal | `gasBaseline.js` |
| `CONFIRM_REDEPLOY_REWARDS` | Var olan rewards kurulumu (manifest, `EXISTING_*` ya da vault'a bağlı rewards) bulunursa tx gönderilmesi için `YES` (büyük harf) olmalı; yoksa hiçbir tx gitmez | Yalnız mevcut kurulum varken | gerekmez | gerektiğinde | gerektiğinde | terminal | `deployRewards.js` |
| `EXISTING_REVENUE_VAULT_ADDRESS` / `EXISTING_REWARDS_ADDRESS` | Yukarıdaki kilit kontrolünde bilinen mevcut vault/rewards adresi (vault'un `rewards()` değeri dolu ya da adreste kod varsa kilit devreye girer) | Opsiyonel | opsiyonel | opsiyonel | opsiyonel | terminal | `deployRewards.js` |
| `SKIP_ABI_EXPORT` | `true` ise rewards deploy sonunda ABI dışa aktarımı yapılmaz | Opsiyonel | opsiyonel | gerekmez | gerekmez | terminal | `deployRewards.js` |

> `verify:rewards`, `configure:rewards` ve `switch:rewards:treasury` aynı `rewardsOps.js`'i çalıştırır; işlem npm script adından seçilir, bu yüzden `npm run` ile çağırın (ya da `REWARDS_OP` verin).

---

## 3. Backend (`backend/.env` / Fly secrets)

`app.js` ve migration script'leri `dotenv` ile `backend/.env`'i yükler. Production'da (`NODE_ENV=production`, `fly.toml`)
değerler Fly secrets'tan gelir; Sepolia'da bunları workflow yazar (bkz. 7.1). **106 ad okunuyor** (80 doğrudan `process.env`/yardımcı okuması + çalışma ayarı anahtarları + token adresi adları; çalışma ayarı anahtarları ayrıca son bölümde). Hiçbir backend değişkeni `VITE_*` olarak frontend'e konmaz.

Ortak okuma: Y = Yerel, S = Base Sepolia (Fly'da yine `NODE_ENV=production` çalışır), M = Mainnet.
"Prod'da" = `NODE_ENV=production` iken zorunlu (yoksa süreç çıkar ya da `/ready` 503 olur).

Opsiyonel tamsayı değişkenler katı bir parser kullanır: pozitif olmayan, tamsayı olmayan ya da boş değer sessizce varsayılana düşer.

### 3.1 Sunucu / Ağ

| Değişken | Ne işe yarar | Zorunlu mu? | Y | S | M | Nereye | Kullanıldığı yer |
|---|---|---|---|---|---|---|---|
| `NODE_ENV` | `production` tüm fail-fast kurallarını açar | Opsiyonel (`development`); Fly'da sabit `production` | `development` | `production` | `production` | B/.env; Fly: `fly.toml [env]` | `app.js`, `fly.toml` |
| `PORT` | HTTP dinleme portu | Opsiyonel (`4000`) | `4000` | `4000` | `4000` | B/.env; Fly: `fly.toml [env]` | `app.js`, `fly.toml` |
| `LOG_DIR` | Log klasörü (dosya `araf.log`); 25 MB × 5 rotasyon | Opsiyonel (`backend/logs`) | boş | boş | boş | B/.env, Fly | `utils/logger.js` |
| 🔒 `ORIGIN_SHARED_SECRET` | Ortak sır. Tanımlıysa ve istek `x-araf-origin-secret` başlığında aynı sırrı taşıyorsa (sabit zamanlı karşılaştırma) geçerli `x-real-ip` gerçek istemci IP'si sayılır (rate limit anahtarı, audit). Eşleşmezse ya da yoksa `req.ip` (altyapı adresi) kullanılır; istek reddedilmez, sır/başlık/IP loglanmaz. Başlığı `frontend/vercel.json` `routes` girdisindeki `request.headers` transform'u ekler (değer `$ORIGIN_SHARED_SECRET`, Vercel proje env'inden okunur; aynı değer Vercel Production env'ine de girilmelidir, bkz. DEPLOYMENT_GUIDE). **Doğrulanamadı**: canlı Vercel'de transform'un gerçekten uygulandığı ve env'in genişletildiği henüz canlıda sınanmadı **Workflow yazmaz; elle iki yere aynı değer girilir**: `fly secrets set ORIGIN_SHARED_SECRET="<değer>" -a <FLY_APP_NAME>` ve Vercel → Settings → Environment Variables (Production), sonra yeniden deploy. Üretmek için: `openssl rand -hex 32` | Opsiyonel (boşsa `x-real-ip`'ye güvenilmez) | boş | uzun rastgele | uzun rastgele | B/.env, Fly | `utils/clientIp.js` |

### 3.2 Veritabanı ve Redis

| Değişken | Ne işe yarar | Zorunlu mu? | Y | S | M | Nereye | Kullanıldığı yer |
|---|---|---|---|---|---|---|---|
| `MONGODB_URI` | MongoDB bağlantı adresi | Her zaman (yoksa `connectDB` hata verir) | `mongodb://127.0.0.1:27017/araf_protocol` | `mongodb+srv://…` | `mongodb+srv://…` | B/.env, Fly | `config/db.js`, `health.js` |
| `MONGO_MAX_POOL_SIZE` | Mongo bağlantı havuzu üst sınırı (1-1000) | Opsiyonel | 100 | boş (100) | boş (100); makine sayısı × değer Atlas limitini aşmamalı | B/.env, Fly | `config/db.js` |
| `MONGO_SOCKET_TIMEOUT_MS` | Mongo socket zaman aşımı ms (1000-600000) | Opsiyonel | 20000 | boş (20000) | boş (20000) | B/.env, Fly | `config/db.js` |
| `MONGO_DISCONNECT_GRACE_MS` | Bağlantı kopunca süreç çıkmadan önce yeniden bağlanma süresi ms (0-120000); dolunca `exit(1)` | Opsiyonel | 10000 | boş (10000) | boş (10000) | B/.env, Fly | `config/db.js` |
| 🔒 `REDIS_URL` | Redis bağlantı adresi (şifre içerebilir) | Prod'da; dev'de `redis://127.0.0.1:6379` | `redis://127.0.0.1:6379` | `rediss://…` | `rediss://…` | B/.env, Fly | `config/redis.js` |
| `REDIS_TLS` | `true` ise `redis://` ile de TLS | Opsiyonel; prod'da TLS şart (`rediss://` ya da bu) | boş | `rediss://` yeter | `rediss://` yeter | B/.env, Fly | `config/redis.js` |
| `REDIS_TLS_SKIP_VERIFY` | Self-signed dev Redis için sertifika doğrulamayı kapatır | Opsiyonel (`false`); prod'da `true` ise backend başlamaz | `false` | asla | asla | B/.env | `config/redis.js` |
| `REDIS_READY_WAIT_MS` | Redis hazır olma bekleme süresi (ms) | Opsiyonel (`5000`) | boş | boş | boş | B/.env, Fly | `config/redis.js` |
| `REDIS_CONNECT_TIMEOUT_MS` | Redis TCP bağlantı zaman aşımı (ms) | Opsiyonel (`10000`) | boş | boş | boş | B/.env, Fly | `config/redis.js` |

### 3.3 Kimlik / SIWE / JWT / CORS

| Değişken | Ne işe yarar | Zorunlu mu? | Y | S | M | Nereye | Kullanıldığı yer |
|---|---|---|---|---|---|---|---|
| 🔒 `JWT_SECRET` | JWT imza sırrı (≥64 karakter, entropi ≥3.5, placeholder reddedilir) | **Her zaman** (modül yüklenirken throw) | `crypto.randomBytes(64)` hex | aynı yöntem | aynı yöntem | B/.env, Fly | `services/siwe.js` |
| `JWT_EXPIRES_IN` | Auth JWT ömrü. Cookie `maxAge` sabit 15 dk'dır | Opsiyonel (`15m`) | `15m` | `15m` | `15m` | B/.env, Fly | `siwe.js` |
| `PII_TOKEN_EXPIRES_IN` | Trade-scoped PII token ömrü. **Üst sınır 15 dk** (koddaki sabit `PII_EXPIRES_MAX_MS`, env değil); 15 dk'yı aşan, 0 ya da geçersiz değer sessizce `15m`'e düşer | Opsiyonel (`15m`) | `15m` | `15m` | `15m` | B/.env, Fly | `siwe.js` |
| `JWT_BLACKLIST_TIMEOUT_MS` | Redis blacklist okuma zaman aşımı | Opsiyonel (`1500`) | boş | boş | boş | B/.env, Fly | `siwe.js` |
| `JWT_BLACKLIST_FAIL_MODE` | Blacklist okunamazsa: `closed` reddeder, `open` geçirir | Opsiyonel (prod `closed`, diğer `open`) | boş | boş | boş | B/.env, Fly | `siwe.js` |
| `REFRESH_ABSOLUTE_TTL_SECS` | Refresh oturumunun mutlak ömrü (sn); rotasyonlar uzatamaz (kayan refresh penceresi sabit 7 gündür) | Opsiyonel (`2592000`) | boş | boş | boş | B/.env, Fly | `siwe.js` |
| `REFRESH_REUSE_GRACE_MS` | İki-sekme yarışı toleransı (ms) | Opsiyonel (`10000`) | boş | boş | boş | B/.env, Fly | `siwe.js` |
| `REFRESH_LEGACY_SCAN` | `false` ise eski oturumlar için tek seferlik SCAN kapanır. Bunu getiren deploy'dan ~7 gün sonra kapatılması önerilir | Opsiyonel (açık) | boş | boş | boş | B/.env, Fly | `siwe.js` |
| `SIWE_DOMAIN` | SIWE alan adı: yalnız host, `https://` yok | Prod'da (`localhost` olamaz); dev'de `localhost` | `localhost` | frontend host'u (`app.vercel.app`) | gerçek domain | B/.env, Fly | `siwe.js`, `app.js` |
| `SIWE_URI` | SIWE URI: `https://` olmalı, host'u `SIWE_DOMAIN` ile aynı | Prod'da; dev'de `https://<SIWE_DOMAIN>` | boş | `https://app.vercel.app` | `https://app.example.xyz` | B/.env, Fly | `siwe.js`, `health.js` |
| `ALLOWED_ORIGINS` | CORS origin listesi (virgüllü, path'siz) | Prod'da (`*` ve yalnız-localhost yasak); dev'de `http://localhost:5173` | `http://localhost:5173` | `https://app.vercel.app` | `https://app.example.xyz` | B/.env, Fly | `app.js` |

### 3.4 Zincir ve kontrat adresleri

| Değişken | Ne işe yarar | Zorunlu mu? | Y | S | M | Nereye | Kullanıldığı yer |
|---|---|---|---|---|---|---|---|
| 🔒 `BASE_RPC_URL` | Zincir RPC adresi (anahtar URL'de olur) | Prod'da (public fallback yok) | `https://…/v2/KEY` | Sepolia RPC | Mainnet RPC | B/.env, Fly | `eventListener.js`, `health.js` |
| 🔒 `BASE_RPC_URL_FALLBACKS` | Virgülle ayrık yedek RPC URL'leri (429/ağ hatasında sıralı failover; her biri ilk kullanımdan önce `EXPECTED_CHAIN_ID` ile zincir doğrulamasından geçer, doğrulanamayan URL hiç kullanılmaz) | Opsiyonel | boş | `https://sepolia.base.org` | 2. sağlayıcı URL'si | B/.env, Fly | `rpcProvider.js` |
| 🔒 `BASE_WS_RPC_URL` | **Canlı izlemede kullanılmaz** (WS aboneliği açılmaz; Alchemy CU yakar). Yalnız uyumluluk/readiness raporu için tutulur. İsteğe bağlı GitHub secret `BASE_SEPOLIA_WS_RPC_URL`: verilirse `wss://` olmalı; boşsa workflow Fly'a yazmaz | Opsiyonel | boş | boş | boş | B/.env, Fly | `health.js` |
| `EXPECTED_CHAIN_ID` | Beklenen zincir: `8453` Base, `84532` Sepolia. Kod her pozitif tamsayıyı kabul eder; production'da 8453/84532 kısıtı token çözümlemesinden (`tokenEnv.js`) gelir | Prod'da; `BASE_RPC_URL` varsa dev'de de | `84532` ya da `31337` | `84532` | `8453` | B/.env, Fly | `expectedChain.js`, `tokenEnv.js` |
| `ALLOW_UNSAFE_CHAIN_ID_BYPASS` | Yalnız dev: `EXPECTED_CHAIN_ID` boşken zincir kontrolünü atlar | Opsiyonel (`false`); prod'da etkisiz | opsiyonel | asla | asla | B/.env | `expectedChain.js` |
| `ARAF_ESCROW_ADDRESS` | ArafEscrow adresi. Sıfır adres tanımsız sayılır | Prod'da (yoksa worker çıkar); dev'de worker "dry-run" | `0x…40 hex` | deploy çıktısı | deploy çıktısı | B/.env, Fly | `eventListener.js`, `protocolConfig.js` |
| `ARAF_REVENUE_VAULT_ADDRESS` | Rewards mirror: vault event'leri için | Opsiyonel (yoksa mirror izlenmez) | boş | `0x…40 hex` | `0x…40 hex` | B/.env, Fly | `eventListener.js` |
| `ARAF_REWARDS_ADDRESS` | Rewards kontratı; ayrıca `rewardOutcomeRecorder`'ı açar | Opsiyonel (yoksa mirror/recorder pasif) | boş | `0x…40 hex` | `0x…40 hex` | B/.env, Fly | `eventListener.js`, `jobs/rewardOutcomeRecorder.js` |

### 3.5 Tokenlar

Seçim `EXPECTED_CHAIN_ID`'ye bağlıdır (`services/tokenEnv.js`): 8453 → `BASE_MAINNET_*`, 84532 → `BASE_SEPOLIA_*`.

| Değişken | Ne işe yarar | Zorunlu mu? | Y | S | M | Nereye | Kullanıldığı yer |
|---|---|---|---|---|---|---|---|
| `BASE_MAINNET_USDT_ADDRESS` / `_USDC_` | Mainnet token adresleri (kanonik) | Prod'da 8453 ve `ARAF_TRACKED_TOKENS` yoksa; sıfır adres kabul edilmez | opsiyonel | gerekmez | `0x…40 hex` | B/.env, Fly | `tokenEnv.js` |
| `BASE_SEPOLIA_USDT_ADDRESS` / `_USDC_` | Sepolia token adresleri (kanonik) | Prod'da 84532 ve `ARAF_TRACKED_TOKENS` yoksa | opsiyonel | `0x…40 hex` | gerekmez | B/.env, Fly | `tokenEnv.js` |
| `ARAF_TRACKED_TOKENS` | İzlenecek token listesi (virgüllü); verilirse çiftlerden önceliklidir | Opsiyonel | boş | boş | boş | B/.env, Fly | `tokenEnv.js` |
| `MAINNET_USDT_ADDRESS` / `_USDC_` | Eski takma ad (yalnız 8453); prod'da 84532'de hata | Önerilmez | boş | **kullanma** | boş | (bkz. 6) | `tokenEnv.js` |
| `USDT_ADDRESS` / `USDC_ADDRESS` | Eski yedek; yalnız prod dışında (uyarı loglar) | Önerilmez | boş | **kullanma** | **kullanma** | (bkz. 6) | `tokenEnv.js` |

### 3.6 Şifreleme / KMS

Prod'da `KMS_PROVIDER=env` **reddedilir**; tek istisna dar testnet kuralıdır: `NODE_ENV=production` + `EXPECTED_CHAIN_ID=84532` + `ALLOW_ENV_KMS_ON_TESTNET=yes` (`encryption.js`, bkz. 3.12). Mainnet için `aws`/`vault` şart. Açılışta KMS self-test çalışır (`app.js`, `encryption.js`).

| Değişken | Ne işe yarar | Zorunlu mu? | Y | S | M | Nereye | Kullanıldığı yer |
|---|---|---|---|---|---|---|---|
| `KMS_PROVIDER` | `env` / `aws` / `vault` | Prod'da `aws`/`vault`; testnet istisnasında `env`; varsayılan `env` | `env` | `env` (workflow yazar) | `aws` | B/.env; Sepolia: Fly (workflow) | `encryption.js` |
| 🔒 `MASTER_ENCRYPTION_KEY` | Ana şifreleme anahtarı (64 hex; ilk 64 karakter) | `KMS_PROVIDER=env` iken: dev ve testnet istisnası | `randomBytes(32)` hex | GH secret → Fly (workflow) | **konma** | B/.env; GH secret | `encryption.js` |
| 🔒 `AWS_ENCRYPTED_DATA_KEY` | AWS KMS ile şifreli data key (base64 CiphertextBlob) | `KMS_PROVIDER=aws` iken | gerekmez | gerekmez | base64 | Fly | `encryption.js` |
| `ALLOW_ENV_KMS_ON_TESTNET` | Yalnız Base Sepolia'da prod'da `KMS_PROVIDER=env`'e izin veren bayrak (`yes`); mainnet'te etkisiz ve hata verir | Opsiyonel; yalnız `NODE_ENV=production` + `EXPECTED_CHAIN_ID=84532` ile | gerekmez | `yes` (workflow yazar) | **asla** | Fly (workflow: `.github/scripts/stage-runtime-env.sh`) | `encryption.js` |
| `AWS_REGION` | AWS bölgesi | Opsiyonel (`eu-west-1`) | boş | workflow yazmaz | `eu-west-1` | Fly | `encryption.js` |
| `VAULT_ADDR` | Vault adresi | `KMS_PROVIDER=vault` iken | gerekmez | gerekmez | `https://vault…:8200` | Fly | `encryption.js` |
| 🔒 `VAULT_TOKEN` | Vault erişim token'ı | `KMS_PROVIDER=vault` iken | gerekmez | gerekmez | token | Fly | `encryption.js` |
| `VAULT_KEY_NAME` | Transit anahtar adı | Opsiyonel (`araf-master-key`) | gerekmez | gerekmez | boş | Fly | `encryption.js` |
| 🔒 `VAULT_ENCRYPTED_DATA_KEY` | Sabit wrapped data key (`vault:v1:…`) | `KMS_PROVIDER=vault` iken (yoksa fail-closed) | gerekmez | gerekmez | `vault:v1:…` | Fly | `encryption.js` |

### 3.7 Worker / event listener / health

| Değişken | Ne işe yarar | Zorunlu mu? | Y | S | M | Nereye | Kullanıldığı yer |
|---|---|---|---|---|---|---|---|
| `ARAF_DEPLOYMENT_BLOCK` | İlk açılışta replay başlangıç bloğu (`WORKER_START_BLOCK`'tan öncelikli) | Prod'da, Redis'te checkpoint yoksa | boş (0'dan başlar) | deploy bloğu | deploy bloğu | B/.env, Fly | `eventListener.js`, `health.js` |
| `WORKER_START_BLOCK` | Yukarıdakine alternatif | Aynı (ikisinden biri) | boş | alternatif | alternatif | B/.env, Fly | `eventListener.js` |
| `WORKER_DISABLED` | `true` ise worker hiç başlamaz (yalnız API) | Opsiyonel (`false`) | boş | boş | boş | B/.env, Fly | `eventListener.js` |
| `WORKER_FINALITY_DEPTH` | Safe checkpoint için blok derinliği | Opsiyonel (prod `6`, diğer `1`) | boş | boş | boş | B/.env, Fly | `eventListener.js` |
| `WORKER_BLOCK_BATCH_SIZE` | Replay VE canlı turlarda `eth_getLogs` başına blok aralığı. **Alchemy ücretsiz plan: `10` yapın** | Opsiyonel (`1000`) | boş | `10` (ücretsiz plan) | `10` (ücretsiz plan) | B/.env, Fly | `eventListener.js` |
| `LIVE_POLL_INTERVAL_MS` | Canlı yoklama periyodu (zamanlayıcı, blok başına DEĞİL). Her tur = 1x `eth_blockNumber` + 1x `eth_getLogs`. Değer çalışma ayarı sınırına (5000-300000) kırpılır; admin değeri env'den önceliklidir | Opsiyonel (`15000`; blok watchdog'u sessiz kalsın diye ≤ 30000 tutun) | boş | `15000` | `15000` | B/.env, Fly | `eventListener.js`, `config/runtimeSettingDefs.js` |
| `WORKER_REPLAY_BATCH_DELAY_MS` | Replay / geri yetişme batch'leri arası bekleme (saniyelik CU sınırı; 10 blokluk batch ile ≈ 4 getLogs/sn ≈ 300 CU/sn) | Opsiyonel (`250`) | boş | boş | boş | B/.env, Fly | `eventListener.js` |
| `WORKER_CHECKPOINT_INTERVAL_BLOCKS` | Checkpoint aralığı (blok) | Opsiyonel (`50`) | boş | boş | boş | B/.env, Fly | `eventListener.js` |
| `WORKER_REPLAY_BACKOFF_BASE_MS` / `_MAX_MS` | Replay hata backoff'u taban/tavan | Opsiyonel (`5000` / `300000`) | boş | boş | boş | B/.env, Fly | `eventListener.js` |
| `WORKER_BLOCK_STALE_MS` | Bu kadar ms yeni blok yoksa reconnect, hâlâ yoksa süreç çıkar | Opsiyonel (`75000`) | boş | boş | boş | B/.env, Fly | `eventListener.js` |
| `WORKER_WATCHDOG_INTERVAL_MS` | Watchdog kontrol aralığı | Opsiyonel (`15000`) | boş | boş | boş | B/.env, Fly | `eventListener.js` |
| `WORKER_LIVENESS_STALE_MS` | `/health` 503 "stale" eşiği | Opsiyonel (`BLOCK_STALE*2+30000`) | boş | boş | boş | B/.env, Fly | `eventListener.js` |
| `WORKER_MAX_LAG_BLOCKS` | `/ready` için en büyük blok gecikmesi | Opsiyonel (`25`) | boş | boş | boş | B/.env, Fly | `health.js` |
| 🔒 `READY_INTERNAL_TOKEN` | `/ready` tam gövdesi için `x-internal-token` değeri | Opsiyonel (yoksa özellik kapalı) | boş | uzun rastgele | uzun rastgele | B/.env, Fly | `health.js` |
| `READY_CACHE_TTL_MS` | `/ready` önbellek süresi (5000-10000'e sıkıştırılır) | Opsiyonel (`7000`) | boş | boş | boş | B/.env, Fly | `health.js` |

### 3.7.1 RPC bütçesi (Alchemy ücretsiz plan) ve önerilen profil

- Canlı izleme, zamanlayıcıyla HTTP yoklamadır (`eth_blockNumber` + izlenen tüm kontratlar için tek `eth_getLogs`). `BASE_WS_RPC_URL` tanımlı olsa bile **hiçbir WebSocket aboneliği açılmaz**; çünkü Alchemy WS abonelikleri de CU yakar. Tüm HTTP kullanıcıları (worker, protokol config, zincir üstü trade durumu, job'lar) statik ağlı tek sağlayıcıyı paylaşır: zincir kimliği her çağrıda değil, bir kez doğrulanır.
- 429 / "compute units" / "capacity" / blok aralığı hatalarında worker geri çekilir (aralık x2 + jitter, en çok 5 dk; aylık kapasite mesajında 30 dk), okunmamış aralığı atlamaz, geri çekilme penceresi başına tek uyarı ve iyileşince tek info yazar. `/ready` `degradedReasons` içinde `rpc_rate_limited` bildirir.
- Ücretsiz planda `eth_getLogs` **10 blok aralığıyla** sınırlıdır -> `WORKER_BLOCK_BATCH_SIZE=10`. Aralık hatası "WORKER_BLOCK_BATCH_SIZE'ı düşür" mesajıyla loglanır.
- Ücretsiz kota (~30M CU/ay) **aynı Alchemy hesabındaki tüm uygulamalar** arasında paylaşılır. Testnet ve mainnet aynı hesabı kullanırsa kota ikiye bölünür.
- Failover notu: birincilin gerisinde kalan bir yedek RPC yalnız gecikme yaratır (olaylar daha geç okunur); fork/reorg farkı `WORKER_FINALITY_DEPTH` ile korunur (safe checkpoint yalnız finalize bloklara ilerler).
- Sırlar: RPC URL'leri (API anahtarı) her log/hata mesajında maskelenir (`/v2/[REDACTED]`).

Aylık CU tahmini (`eth_getLogs` ~75 CU + `eth_blockNumber` ~10 CU = tur başına ~85 CU, 30 gün):

| `LIVE_POLL_INTERVAL_MS` | Tur / ay | CU / ay | 30M'e sığar mı? |
|---|---|---|---|
| 2000 (eski blok-başı davranışla yaklaşık aynı) | 1 296 000 | ~110 M | Hayır |
| 12000 | 216 000 | ~18,4 M | Evet, ama yalnız ~1 ortam |
| **15000 (varsayılan)** | 172 800 | **~14,7 M** | Evet (iki ortam sığmaz) |
| 30000 | 86 400 | ~7,3 M | Evet (iki ortam sığar) |

Önerilen ücretsiz plan profili: `LIVE_POLL_INTERVAL_MS=15000`, `WORKER_BLOCK_BATCH_SIZE=10`, `WORKER_REPLAY_BATCH_DELAY_MS=250`, `BASE_RPC_URL_FALLBACKS=<2. ücretsiz sağlayıcı>` (Base Sepolia için herkese açık `https://sepolia.base.org` kullanılabilir). Diğer RPC yükü küçüktür: `/ready` (5-10 sn önbellek, yenilemede ~10 CU), protokol config yenilemesi (olay tetikli, ~12 `eth_call`), zincir üstü trade durumu (10 sn önbellek), günlük/saatlik job'lar.


### 3.8 Relayer / ödüller

| Değişken | Ne işe yarar | Zorunlu mu? | Y | S | M | Nereye | Kullanıldığı yer |
|---|---|---|---|---|---|---|---|
| 🔒 `RELAYER_PRIVATE_KEY` | `decayReputation` ve `recordTradeOutcomes` çağıran ayrı, düşük bakiyeli cüzdan | Opsiyonel (yoksa iki görev log yazıp pasif kalır) | boş | `0x…64 hex` | `0x…64 hex` | B/.env, Fly | `jobs/reputationDecay.js`, `jobs/rewardOutcomeRecorder.js` |
| `REPUTATION_DECAY_CANDIDATE_LIMIT` | Decay aday sayısı | Opsiyonel (`250`) | boş | boş | boş | B/.env, Fly | `reputationDecay.js` |
| `REPUTATION_DECAY_TX_LIMIT` | Tur başına tx sayısı | Opsiyonel (`50`) | boş | boş | boş | B/.env, Fly | `reputationDecay.js` |
| `REWARD_RECORDER_CANDIDATE_LIMIT` | Recorder aday sayısı | Opsiyonel (`200`) | boş | boş | boş | B/.env, Fly | `rewardOutcomeRecorder.js` |
| `REWARD_RECORDER_BATCH_LIMIT` | Recorder batch boyutu | Opsiyonel (`50`) | boş | boş | boş | B/.env, Fly | `rewardOutcomeRecorder.js` |

### 3.9 Admin / gözlem ve kimlik normalizasyonu

| Değişken | Ne işe yarar | Zorunlu mu? | Y | S | M | Nereye | Kullanıldığı yer |
|---|---|---|---|---|---|---|---|
| `ADMIN_WALLETS` | `/api/admin/*` ve `isAdmin` için cüzdanlar (virgüllü) | Opsiyonel ama **üretimde fiilen gerekli**: boşsa kimse admin değil, admin menüsü hiç görünmez ve açılışta tek uyarı loglanır. Fly: `fly secrets set ADMIN_WALLETS=0x…,0x…` (deploy workflow'u yalnız GitHub variable doluysa yazar); değişince yeniden başlat | kendi cüzdanın | `0x…40 hex` | `0x…40 hex` | B/.env, Fly | `utils/adminWallets.js` |
| `SOCIAL_LINK_ALLOWED_HOSTS` | Footer sosyal linklerinde izinli hostname listesi (virgüllü; tam eşleşme ya da `.` ile alt alan adı). Doluysa kod içi varsayılan listenin YERİNE geçer (daraltır/değiştirir); admin panelinden değiştirilemez. Linkler yalnız `https`, userinfo/port/IDN/punycode yok | Opsiyonel; boşsa kod varsayılanı (x.com, github.com, warpcast.com, …) | boş | boş | boş | B/.env, Fly | `utils/socialLinks.js` |
| `IDENTITY_NORMALIZATION_GUARD` | `off` / `warn` / `enforce` (karışık numeric id guard'ı) | Opsiyonel (prod `enforce`, diğer `warn`) | boş | boş | boş | B/.env, Fly | `app.js` |
| `PII_IDENTITY_NORMALIZATION_GUARD` | PII route'ları için ayrı mod | Opsiyonel (önceki değişken, o da yoksa `enforce`) | boş | boş | boş | B/.env, Fly | `routes/pii.js` |
| `IDENTITY_MIGRATION_BATCH_SIZE` | `migrate:identity` batch boyutu | Opsiyonel (`1000`) | boş | boş | boş | B/.env | `migrations/normalizeIdentityFields.js` |
| `ESCROW_REGISTRY_GUARD_MODE` | Escrow kayıt bekçisi (zincirdeki escrow ile yapılandırılan adres uyuşmazlığı): `off` / `warn` / `enforce`. `warn`: yalnız log (tek seferlik ve değişince) ve `/ready` içinde `escrowRegistry` bilgi alanı; HTTP kodu değişmez. `enforce`: uyumsuzlukta (ya da kayıt okunamazsa, fail-closed) worker başlatılmaz/durdurulur, zincire bağlı zamanlanmış işler atlanır, escrow'a bağlı route'lar (orders, trades, pii, receipts, stats, rewards, admin) `requireFullService` kapısıyla `503 ESCROW_MISMATCH` döner; auth, istemci logu, sosyal bağlantılar, referans ticker, feedback ve `/health` açık kalır; `/ready` 503 döner. Kullanıcı çıkış işlemleri doğrudan kontrata gittiği için engellenmez | Opsiyonel (prod `enforce`, diğer `warn`; geçersiz değer uyarı loglar ve varsayılana düşer) | boş | `enforce` (workflow yazar) | boş | B/.env, Fly | `services/escrowRegistryGuard.js` |
| `ESCROW_REGISTRY_GUARD_INTERVAL_MS` | Bekçi kontrol aralığı (ms; pozitif tam sayı, aksi halde varsayılan) | Opsiyonel (`60000`) | boş | boş | boş | B/.env, Fly | `app.js` |

### 3.10 Zamanlanmış işler (ms; yalnız pozitif tam sayı, aksi halde varsayılan; üst sınır 2 147 483 647)

Hepsi opsiyoneldir; `B/.env` ya da Fly'a girilir; kullanıldığı yer `app.js` (`_envMs`). `JOB_LOCK_*` değişkenleri `services/jobLock.js` içinde okunur (pozitif sayı, aksi halde varsayılan; üst sınır kuralı yok).

| Değişken | Varsayılan | Not |
|---|---|---|
| `JOB_DLQ_INTERVAL_MS` | `60000` | DLQ izleme |
| `JOB_REPUTATION_DECAY_DELAY_MS` / `_INTERVAL_MS` | `30000` / `86400000` | |
| `JOB_REWARD_RECORDER_INTERVAL_MS` | `3600000` | |
| `JOB_STATS_SNAPSHOT_DELAY_MS` / `_INTERVAL_MS` | `60000` / `86400000` | |
| `JOB_SENSITIVE_CLEANUP_DELAY_MS` / `_INTERVAL_MS` | `120000` / `1800000` | |
| `JOB_USER_BANK_RISK_CLEANUP_DELAY_MS` / `_INTERVAL_MS` | `150000` / `21600000` | |
| `JOB_ARCHIVE_RETENTION_DELAY_MS` / `_INTERVAL_MS` | `180000` / `1800000` | Arşiv saklama temizliği |
| `JOB_LOCK_TTL_MS` | `120000` | Çok makineli çalışmada iş kilidi ömrü (ttl/3'te bir yenilenir) |
| `JOB_LOCK_COMMAND_TIMEOUT_MS` | `5000` | Tek Redis kilit komutunun zaman aşımı |
| `JOB_RECONCILIATION_ENABLED` | prod: açık (`false` kapatır); diğer: kapalı (`true` açar) | `app.js` |
| `JOB_RECONCILIATION_INTERVAL_MS` | `600000` | |
| `USER_BANK_RISK_CLEANUP_CURSOR_BATCH_SIZE` | `200` | `jobs/cleanupUserBankRiskMetadata.js` |

### 3.11 Önbellek / limit / referans kur (hepsi opsiyonel)

| Değişken | Varsayılan | Ne işe yarar | Kullanıldığı yer |
|---|---|---|---|
| `CONFIG_CACHE_TTL_SECONDS` | `3600` | Protokol config mirror önbelleği | `services/protocolConfig.js` |
| `MARKET_CACHE_TTL_MS` | `10000` (`NODE_ENV=test` iken `0`) | `GET /api/orders` yanıt önbelleği; `0` kapatır | `routes/orders.js` |
| `RATE_LIMIT_TIER_CACHE_TTL_SECONDS` | `120` | Rate limiter tier önbelleği | `middleware/rateLimiter.js` |
| `RUNTIME_SETTINGS_CACHE_TTL_MS` | `15000` (en çok `30000`; `0` önbelleği kapatır; sayı olmayan/negatif değer `15000`'e düşer) | Çalışma ayarları önbelleği; panelde değiştirilemez | `services/runtimeSettings.js` |
| `PAYMENT_RAILS_CACHE_TTL_MS` | `15000` (aynı kurallar) | Ödeme yöntemi (rail) açık/kapalı önbelleği; kapatma yayılımını sınırlar; panelde değiştirilemez | `services/paymentRails.js` |
| `REFERENCE_TICKER_REFRESH_INTERVAL_MS` | `120000` | Referans kur yenileme aralığı | `app.js` |
| `REFERENCE_TICKER_CRYPTO_TTL_SECONDS` | `120` | Kripto kur önbelleği | `services/referenceTicker.js` |
| `REFERENCE_TICKER_FIAT_TTL_SECONDS` | `21600` | Fiat kur önbelleği | `referenceTicker.js` |
| `REFERENCE_TICKER_LAST_GOOD_TTL_SECONDS` | `604800` | Son-iyi önbellek ömrü | `referenceTicker.js` |
| `REFERENCE_TICKER_MAX_STALE_SECONDS` | `86400` | Bundan eski satırlar son-iyiden de düşer | `referenceTicker.js` |

### 3.12 Testnet istisnaları

Tek istisna `ALLOW_ENV_KMS_ON_TESTNET` (`encryption.js`). Üç koşul **birlikte** doğru olmalı: `NODE_ENV=production` + `EXPECTED_CHAIN_ID=84532` +
`ALLOW_ENV_KMS_ON_TESTNET=yes`; o zaman prod'da `KMS_PROVIDER=env` + `MASTER_ENCRYPTION_KEY` kabul edilir. Açılışta RPC'nin gerçekten 84532 olduğu doğrulanır
(`encryption.js`) ve her başlatmada büyük uyarı loglanır. Mainnet'te (8453) `yes` olsa bile başlatma hata verir. Gerçek PII girilmemeli.
Workflow bu üçlüyü kendisi yazar (bkz. 7.1). Sepolia için bunun dışındaki prod kuralları aynen geçerlidir: `rediss://`, gerçek `SIWE_DOMAIN`, `ARAF_DEPLOYMENT_BLOCK`.

---

## 4. Frontend (`frontend/.env` / Vercel build-env)

Vite yalnız `VITE_*` değişkenlerini tarayıcı paketine gömer. **17 `VITE_*` değişkeni + 3 `FARCASTER_ACCOUNT_ASSOCIATION_*` değişkeni okunuyor** (+ Vite'ın yerleşik `import.meta.env.PROD` / `DEV` değerleri).
Değerler **build sırasında** sabitlenir; Vercel'de değişiklik için yeniden build gerekir.

| Değişken | Ne işe yarar | Zorunlu mu? | Y | S | M | Nereye | Kullanıldığı yer |
|---|---|---|---|---|---|---|---|
| `VITE_API_URL` | Backend API tabanı (`/api` eklenir) | Opsiyonel. Dev boşsa `http://localhost:4000/api`; **prod'da mutlak URL build'i bozar**, boş bırakın (`/api` → `vercel.json` rewrite) | `http://localhost:4000` | **boş** | **boş** | F/.env (yerel); Vercel'de girmeyin | `app/apiConfig.js` |
| `VITE_ESCROW_ADDRESS` | Escrow kontrat adresi; sıfır/boş ise kontrat aksiyonları kapanır. Backend'in `deployment.escrowAddress` değeriyle karşılaştırılır | Her zaman (yoksa env hata bandı) | deploy çıktısı | Sepolia escrow | Mainnet escrow | F/.env, Vercel | `App.jsx`, `hooks/useArafContract.js` |
| `VITE_USDT_ADDRESS` | USDT token adresi | Her zaman | mock USDT | Sepolia USDT | Base USDT | F/.env, Vercel | `App.jsx`, `contexts/profile/RewardsPanel.jsx` |
| `VITE_USDC_ADDRESS` | USDC token adresi | Her zaman | mock USDC | Sepolia USDC | Base USDC | F/.env, Vercel | `App.jsx`, `RewardsPanel.jsx` |
| `VITE_REVENUE_VAULT_ADDRESS` | Rewards vault adresi (mirror/salt-okunur) | Rewards ekranı için; yoksa kapalı | boş | `0x…40 hex` | `0x…40 hex` | F/.env, Vercel | `app/envConfig.js` (`resolveRevenueVaultAddress`), `hooks/useRewardsContract.js`, `App.jsx` |
| `VITE_REWARDS_ADDRESS` | Rewards kontratı adresi | Rewards ekranı için | boş | `0x…40 hex` | `0x…40 hex` | F/.env, Vercel | `useRewardsContract.js`, `App.jsx` |
| `VITE_REWARDS_VAULT_ADDRESS` | `VITE_REVENUE_VAULT_ADDRESS` boşsa kullanılan eski takma ad | Önerilmez | boş | **kullanma** | **kullanma** | (bkz. 6) | `app/envConfig.js` (tek yardımcı; okunursa `console.warn`) |
| `VITE_TARGET_CHAIN` | Production build'in zinciri: `base` / `base-sepolia`; bilinmeyen değer uyarı verir ve `base`'e düşer; dev'de etkisiz | Opsiyonel (`base`) | gerekmez | `base-sepolia` | `base` (ya da boş) | Vercel (build) | `app/chainPolicy.js` |
| `VITE_RPC_URL` | Birincil RPC (public RPC yedek kalır); http(s) olmayan değer yok sayılır. Production'da Base'e, geliştirmede Base Sepolia'ya uygulanır | Opsiyonel (public RPC) | boş | opsiyonel | opsiyonel | F/.env, Vercel | `main.jsx`, `app/rpcTransport.js` |
| `VITE_ENABLE_UI_LAB` | `true` ise UI Lab senaryo ekranı production build'e de girer | Opsiyonel (`false`); public sitede `false` | `false` | `false` | `false` | F/.env, Vercel | `app/uiLab.js` |
| `VITE_WALLETCONNECT_PROJECT_ID` | WalletConnect proje kimliği; **tam 32 hex karakter** olmalı. Yoksa/geçersizse WalletConnect hiç yüklenmez (yalnız tarayıcı cüzdanları) | Opsiyonel | boş | opsiyonel | opsiyonel | F/.env, Vercel build | `app/walletConnectConfig.js`, `main.jsx` |
| `VITE_SOCIAL_GITHUB` | Sosyal bağlantı: GitHub | Opsiyonel (proje repo URL'si) | boş | boş | boş | F/.env, Vercel | `app/AppViews.jsx` |
| `VITE_SOCIAL_TWITTER` | Sosyal bağlantı: X/Twitter | Opsiyonel (boşsa gizli) | boş | boş | boş | F/.env, Vercel | `AppViews.jsx` |
| `VITE_SOCIAL_FARCASTER` | Sosyal bağlantı: Farcaster | Opsiyonel (boşsa gizli) | boş | boş | boş | F/.env, Vercel | `AppViews.jsx` |
| `VITE_PUBLIC_URL` | Genel https origin (sonda `/` yok); tüm mutlak meta URL'lerinin ve `dist/.well-known/farcaster.json` kaynağı | Opsiyonel (boşsa fc:*/farcaster.json üretilmez + build uyarısı) | boş | boş | `https://$FRONTEND_DOMAIN` (workflow) | F/.env, Vercel build | `frontend/build/miniappMeta.js` |
| `VITE_BASE_APP_ID` | `base:app_id` meta etiketi değeri | Opsiyonel | proje kimliği | proje kimliği | opsiyonel (variable) | F/.env, Vercel build | `frontend/build/miniappMeta.js` |
| `VITE_BASE_BUILDER_CODE` | Base Builder Code (ERC-8021): her kontrat yazmasının calldata sonuna atıf eki olarak eklenir; geçersizse (basılabilir ASCII değil ya da 255'ten uzun) ek konmaz | Opsiyonel (boşsa koddaki varsayılan `bc_8rl9wmjx`) | boş | boş | boş | F/.env, Vercel build (workflow variable) | `frontend/src/app/builderCode.js` |
| `FARCASTER_ACCOUNT_ASSOCIATION_HEADER` / `_PAYLOAD` / `_SIGNATURE` | farcaster.json için imzalı alan adı ilişkisi (gizli değil ama alan adına bağlı); üçü birlikte ya hiçbiri | Opsiyonel | boş | boş | opsiyonel (variable) | F/.env, Vercel build | `frontend/build/miniappMeta.js` |

Yerelde Sepolia build'i için `npm run build:frontend:testnet` (`package.json`) `VITE_TARGET_CHAIN=base-sepolia` verir. `contracts/scripts/deploy.js` yalnız local ağda `VITE_ESCROW_ADDRESS`, `VITE_USDT_ADDRESS`, `VITE_USDC_ADDRESS` değerlerini `frontend/.env`'e kendisi yazar (`deploy.js`). Public ağda yazmaz.

---

## 5. Gizli mi? (🔒)

| Grup | Değişkenler | Kural |
|---|---|---|
| Özel anahtar / token | `DEPLOYER_PRIVATE_KEY`, `RELAYER_PRIVATE_KEY`, `FLY_API_TOKEN`, `VERCEL_TOKEN` | Asla repoya, log'a ya da frontend'e. Deployer ve relayer farklı, düşük bakiyeli cüzdan olsun. |
| Sır / token | `JWT_SECRET`, `MASTER_ENCRYPTION_KEY` (Sepolia'da düz Fly secret olarak durur; yalnız testnet, gerçek PII yok), `AWS_ENCRYPTED_DATA_KEY`, `VAULT_TOKEN`, `VAULT_ENCRYPTED_DATA_KEY`, `READY_INTERNAL_TOKEN`, `ORIGIN_SHARED_SECRET` | Fly secrets / `.env`; repoya girmez. |
| URL içinde anahtar/şifre | `MONGODB_URI`, `REDIS_URL`, `BASE_RPC_URL`, `BASE_WS_RPC_URL`, `BASE_SEPOLIA_RPC_URL` | Alchemy anahtarı ve DB/Redis şifresi URL'de durur; sır gibi davranın. |
| API anahtarı | `ETHERSCAN_API_KEY`, `CMC_API_KEY` | Düşük risk ama paylaşmayın. |

**Hiçbiri `VITE_*` olarak frontend'e konmamalıdır.** `VITE_*` değerleri build sırasında JavaScript paketine **düz metin olarak gömülür**; siteyi açan herkes
görebilir (kaynak haritası kapalı olsa da `frontend/vite.config.js` yalnız kaynak haritasını kapatır, değer gömülmesini engellemez). Bu yüzden `VITE_*` içinde yalnız herkese açık bilgi
(kontrat adresi, public RPC, sosyal link) olmalı. Admin cüzdan listesi de bu yüzden frontend'e konmaz; `VITE_ADMIN_WALLETS` kaldırılmıştır
(`app/AppViews.jsx`), admin bilgisi `/api/auth/me` içindeki `isAdmin`'den gelir.
Adresler (`ARAF_ESCROW_ADDRESS`, token adresleri) sır değildir.

---

## 6. Eski / kullanılmayan / takma adlar

### 6.1 Örnekte ya da belgede olup kodda OKUNMAYANLAR

| Değişken | Nerede geçiyor | Durum |
|---|---|---|
| `REWARD_BPS`, `CONFIRM_CONFIGURE_REWARDS` | `contracts/.env.example` | Hiçbir script okumaz. Yalnız belge/regresyon testi için tutulur (`test/contracts/rewards.goLive.readiness.test.js`). Silmeyin ama bir şeyi değiştirmez. |
| `REWARDS_READ_ONLY`, `REWARDS_SOURCE` | `backend/.env.example` | Okunmaz; rewards yüzeyi her zaman salt-okunur mirror'dır. Regresyon testi için tutulur. |
| `AWS_KMS_KEY_ARN` (`KMS_KEY_ARN`) | `backend/.env.example` (okunmaz der); `docs/TR/MAINNET_READINESS_CHECKLIST.md` §1 (gerekmez der) | Okunmaz; anahtar kimliği `CiphertextBlob` içindedir. Girmeyin. |
| `MIN_REWARD_BPS`, `MAX_REWARD_BPS` | `docs/TR/REWARDS_ROLLOUT.md` | Kodda env olarak okunmaz (kontrat sabiti; **doğrulanmadı**, env olarak okunmadığı grep ile görüldü). |
| `VITE_ADMIN_WALLETS` | Eski belgeler | Kaldırıldı (`AppViews.jsx`). |
| `BASESCAN_API_KEY` (GitHub secret olarak) | `.github/workflows/deploy-base-sepolia.yml` | **Eski ad.** `deploy-base-sepolia.yml` yalnız `verify_contracts=true` iken `ETHERSCAN_API_KEY` yoksa yedek olarak okur (`ETHERSCAN_API_KEY \|\| BASESCAN_API_KEY`). Yeni kurulumda `ETHERSCAN_API_KEY` kullanın. |
| `NODE_PATH` | `contracts/hardhat.config.js` | Okunur ama girilmesi gerekmez: script `contracts/node_modules`'i ekleyip kendisi geri yazar (bkz. 2.1). |

### 6.2 Takma adlar (hangisi tercih edilir)

| Tercih edilen (kanonik) | Takma ad | Davranış |
|---|---|---|
| `MONGODB_URI` | `MONGO_URI` | Kullanımdan kalktı. Yalnız 3 migration script'i `migrations/_mongoUri.js` yardımcısıyla yedek olarak okur ve uyarı basar; **uygulama (`config/db.js`) yalnız `MONGODB_URI` okur.** Hep `MONGODB_URI` kullanın. |
| `BASE_MAINNET_USDT/USDC_ADDRESS` | `MAINNET_USDT/USDC_ADDRESS` | Yalnız 8453'te kabul edilir (backend `tokenEnv.js`; contracts `deploy.js`). Base Sepolia'da prod'da hata (`tokenEnv.js`, `deploy.js`). `BASE_MAINNET_*` kullanın. |
| `BASE_<ZİNCİR>_USDT/USDC_ADDRESS` | `USDT_ADDRESS` / `USDC_ADDRESS` | Backend'de yalnız prod dışında, uyarıyla (`tokenEnv.js`). Contracts'ta `rewardsOps.js` rewards işleri için bunları ayrıca okur (ayrı bir anlam; manifest yoksa yedek). |
| `VITE_REVENUE_VAULT_ADDRESS` | `VITE_REWARDS_VAULT_ADDRESS` | Kullanımdan kalktı; `app/envConfig.js` yalnız yeni ad boşsa yedek okur ve `console.warn` basar (App.jsx ve useRewardsContract.js aynı yardımcıyı kullanır). `VITE_REVENUE_VAULT_ADDRESS` kullanın. |
| `ARAF_DEPLOYMENT_BLOCK` | `WORKER_START_BLOCK` | İkisi de aynı iş; `??` ile `ARAF_DEPLOYMENT_BLOCK` öncelikli (`eventListener.js`, `health.js`). |
| `IDENTITY_NORMALIZATION_GUARD` | `PII_IDENTITY_NORMALIZATION_GUARD` | İkincisi PII route'ları içindir; yoksa birinciye düşer (`routes/pii.js`). |

---

## 7. Workflow'un otomatik ayarladıkları

Beş workflow `environment: base-sepolia` kullanır ve 84532'ye sabittir (`ci.yml` ve `release.yml` canlıya dokunmaz):

| Workflow | Env olarak ne yazar |
|---|---|
| `deploy-base-sepolia.yml` | Kontrat deploy adımına 7.3; Fly secrets (7.1); `deploy_frontend=true` ise Vercel build-env (7.2) |
| `deploy-runtime-base-sepolia.yml` | Kontrat deploy etmeden Fly secrets (7.1) ve/veya Vercel build-env (7.2) |
| `escrow-registry-adopt.yml`, `rotate-escrow.yml`, `scope-escrow-mirrors.yml` | Fly secret/Vercel listesi yazmaz; repo secret/variable'larını yalnız kendi adımlarına verir (`scope-escrow-mirrors.yml`: `MONGODB_URI`, `BASE_SEPOLIA_RPC_URL`, `ARAF_ESCROW_ADDRESS`, `ARAF_DEPLOYMENT_BLOCK`) |

`deployRewards.js` yalnız tam deploy'da `deploy_rewards=true` iken çalışır (varsayılan kapalı; kilit ve onay: [DEPLOY_BASE_SEPOLIA.md](./DEPLOY_BASE_SEPOLIA.md)). Fly secret ve Vercel build-env listesi iki deploy workflow'unda da ortak betikten gelir: `.github/scripts/stage-runtime-env.sh`. Kullanıcı aşağıdaki değerleri **elle girmez**.

### 7.1 Fly secrets: workflow'un yazdıkları (`flyctl secrets import --stage`, sonra `flyctl deploy`)

Tam deploy: `deploy-base-sepolia.yml` 'Stage backend secrets on Fly' adımı · runtime: `deploy-runtime-base-sepolia.yml` 'Stage backend secrets on Fly' adımı; liste ortak betikte: `.github/scripts/stage-runtime-env.sh`. İkisinde liste aynıdır.

| Fly değişkeni | Değer nereden |
|---|---|
| `NODE_ENV` | sabit `production` |
| `JWT_EXPIRES_IN`, `PII_TOKEN_EXPIRES_IN` | sabit `15m` |
| `KMS_PROVIDER` | sabit `env` |
| `ALLOW_ENV_KMS_ON_TESTNET` | sabit `yes` |
| `EXPECTED_CHAIN_ID` | sabit `84532` |
| `ESCROW_REGISTRY_GUARD_MODE` | sabit `enforce`; deploy sonrası `guard-mode` adımı canlı `/ready` içinde `escrowRegistry.mode=enforce` ve `escrowRegistry.ok=true` ister, aksi hâlde job kırmızı; rotasyon öncesi çağrı `GUARD_MODE_ONLY=1` ile yalnız modu kontrol eder |
| `ARAF_ESCROW_ADDRESS` | tam: deploy manifestinden (`escrowAddress`); runtime: variable/girdi |
| `BASE_SEPOLIA_USDT_ADDRESS`, `BASE_SEPOLIA_USDC_ADDRESS` | tam: manifest `tokens[]`; runtime: variable/girdi |
| `ARAF_DEPLOYMENT_BLOCK` | tam: `deployTxHash` receipt bloğu; runtime: variable/girdi (0 olamaz) |
| `SIWE_DOMAIN` | `FRONTEND_DOMAIN` variable |
| `SIWE_URI`, `ALLOWED_ORIGINS` | `https://$FRONTEND_DOMAIN` |
| `BASE_RPC_URL` | GitHub secret `BASE_SEPOLIA_RPC_URL` (ad değişir) |
| `BASE_WS_RPC_URL` | GitHub secret `BASE_SEPOLIA_WS_RPC_URL` (ad değişir); **boşsa yazılmaz** (verilirse `wss://`) |
| `MONGODB_URI`, `REDIS_URL`, `JWT_SECRET`, `MASTER_ENCRYPTION_KEY` | aynı adlı GitHub secret |
| `RELAYER_PRIVATE_KEY`, `ADMIN_WALLETS` | GitHub secret / variable; **boşsa yazılmaz** |

Koşullu (iki workflow'da da, `.github/scripts/resolve-rewards-addresses.js` ile çözülür): `ARAF_REVENUE_VAULT_ADDRESS` / `ARAF_REWARDS_ADDRESS` (tam deploy `deploy_rewards=true`: rewards manifest'i; aksi halde repo variable, runtime'da dolu input önce) aynı adlarla Fly secret'a yazılır. Doğrulama: 0x+40 hex, sıfır değil, karışık harfliyse EIP-55 checksum, ikisi birlikte; manifest ile variable çelişirse hata. Tanımlı değilse hiçbir şey yazılmaz ve reward mirror/recorder pasif kalır.

Koşullu, boşsa yazılmaz (Fly'daki değer korunur): `BASE_RPC_URL_FALLBACKS` (GitHub secret `BASE_SEPOLIA_RPC_URL_FALLBACKS`; RPC URL'leri anahtar içerir), `LIVE_POLL_INTERVAL_MS` [workflow doğrulaması 5000-300000, backend çalışma ayarı sınırıyla aynı; önceki 2000 alt sınır çelişkisi giderildi], `WORKER_BLOCK_BATCH_SIZE` [1-2000], `WORKER_REPLAY_BATCH_DELAY_MS` [0-10000] (GitHub variable). `EXPECTED_CHAIN_ID` her zaman 84532 yazılır; variable tanımlıysa 84532 olmalı. `ETHERSCAN_API_KEY` backend'e hiç gönderilmez.

Workflow'un yazmadığı backend değişkenleri (hepsi opsiyonel/varsayılanlı):
`ARAF_TRACKED_TOKENS`, yukarıdakiler dışındaki `WORKER_*`, `JOB_*`, `READY_INTERNAL_TOKEN`, `AWS_*`, `VAULT_*` ve diğer ayar değişkenleri.

### 7.2 Vercel build-env: workflow'un verdikleri (`vercel deploy --prod --build-env ...`)

Tam: `deploy-base-sepolia.yml` 'Deploy frontend to Vercel' adımı · runtime: `deploy-runtime-base-sepolia.yml` 'Deploy frontend to Vercel' adımı (yalnız `deploy_frontend=true`).

| Vercel değişkeni | Değer |
|---|---|
| `VITE_TARGET_CHAIN` | sabit `base-sepolia` |
| `VITE_ESCROW_ADDRESS` | deploy manifesti ya da variable/girdi. Backend'in `deployment.escrowAddress` değeriyle karşılaştırılır |
| `VITE_USDT_ADDRESS`, `VITE_USDC_ADDRESS` | aynı kaynak |
| `VITE_RPC_URL` | GitHub variable `VITE_RPC_URL`; boşsa verilmez |
| `VITE_PUBLIC_URL` | `https://$FRONTEND_DOMAIN` |
| `VITE_BASE_APP_ID` | GitHub variable; boşsa verilmez |
| `VITE_WALLETCONNECT_PROJECT_ID` | GitHub variable; boşsa verilmez (workflow uyarır) |
| `VITE_BASE_BUILDER_CODE` | GitHub variable; boşsa verilmez |
| `FARCASTER_ACCOUNT_ASSOCIATION_HEADER`, `_PAYLOAD`, `_SIGNATURE` | GitHub variable; yalnız üçü birlikte doluysa verilir |

`VITE_REVENUE_VAULT_ADDRESS` / `VITE_REWARDS_ADDRESS`: çözülen `REVENUE_VAULT` / `REWARDS` adresleri doluysa verilir (kaynak 7.1'deki gibi); vault/rewards bu escrow'a bağlı değilse ikisi de **boş** değerle verilir (proje env'indeki eski değer ezilsin diye).

**Frontend'in tek deploy yolu workflow'dur** (`deploy_frontend=true`). Kök `vercel.json` ve `frontend/vercel.json` `git.deploymentEnabled=false` içerir. Asıl ve kesin kapatma yine panelden Settings → Git → Disconnect. Merge sonrası Vercel deployments kaydında yeni bir Git deploy'u olmadığını kontrol edin. `VITE_*` değerleri Vercel proje env'ine girilmez (build-env'den gelir); proje env'inde `ORIGIN_SHARED_SECRET` gibi runtime değerleri kalır.

`VITE_API_URL` bilerek verilmez (production'da mutlak URL reddedilir; `/api` `vercel.json` rewrite'ından gider). Vercel deploy'undan hemen önce workflow, runner üzerindeki `frontend/vercel.json` kopyasında `/api/(.*)` rewrite hedefini `https://${FLY_APP_NAME}.fly.dev/api/$1` olarak yeniden yazar (`FLY_APP_NAME` `^[a-z0-9-]+$` doğrulanır; repo dosyası değişmez). Vercel CLI sürümü sabit (`vercel@62.7.0`).

### 7.3 Contracts: deploy adımına env olarak verilenler (`contracts/.env` yazılmaz)

`deploy-base-sepolia.yml` 'Deploy contracts to Base Sepolia' adımı: `CONFIRM_PUBLIC_DEPLOY=yes` (sabit), `DEPLOYER_PRIVATE_KEY`, `BASE_SEPOLIA_RPC_URL` (secret), `TREASURY_ADDRESS`, `FINAL_OWNER_ADDRESS`,
`BASE_SEPOLIA_USDT_ADDRESS`, `BASE_SEPOLIA_USDC_ADDRESS` (variable). `ETHERSCAN_API_KEY` (yoksa eski `BASESCAN_API_KEY` secret'ı) yalnız `verify_contracts=true` iken (deneysel, `continue-on-error`, `npm run verify:base-sepolia` çalıştırır) ayrı adımda verilir; `deploy.js` adımına verilmez.

### 7.4 Yalnız GitHub'da anlamı olan adlar (kodda okunmaz)

| Ad | Tür | Ne |
|---|---|---|
| `FLY_API_TOKEN` | secret | Fly deploy token'ı (`deploy-base-sepolia.yml` 'Ensure Fly app exists', 'Stage backend secrets on Fly' ve 'Deploy backend to Fly' adımları) |
| `FLY_ORG` | variable (opsiyonel) | Workflow eksik app'i oluştururken kullanılan Fly org'u; varsayılan `personal`. Org/kişisel `FLY_API_TOKEN` gerekir |
| `FLY_APP_NAME` | variable | Fly uygulama adı; varsayılan `araf-protocol-backend`. Vercel deploy'unda `vercel.json` rewrite hedefi runner üzerinde bu ada göre yeniden yazılır (uyuşmazlıkta durmaz) |
| `FRONTEND_DOMAIN` | variable | `SIWE_DOMAIN`, `SIWE_URI`, `ALLOWED_ORIGINS` buradan türer |
| `BASE_SEPOLIA_WS_RPC_URL` | secret (opsiyonel) | Verilirse `wss://`; Fly'da `BASE_WS_RPC_URL` olur, boşsa yazılmaz |
| `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` | secret | Vercel CLI kimliği |
| `GH_VARIABLES_TOKEN` | secret (opsiyonel) | Tam deploy sonrası `gh variable set ARAF_ESCROW_ADDRESS/ARAF_DEPLOYMENT_BLOCK` için fine-grained PAT (yalnız bu repo, Variables: read and write). Log'a basılmaz |
| `deploy_test_usdt` | workflow girdisi (tam deploy) | true ve `BASE_SEPOLIA_USDT_ADDRESS` variable'ı boşsa önce tUSDT deploy eder; variable doluysa yok sayılır |
| `ETHERSCAN_API_KEY` (eski: `BASESCAN_API_KEY`) | secret (opsiyonel) | Yalnız `verify_contracts=true` (deneysel) |
| `ARAF_REVENUE_VAULT_ADDRESS`, `ARAF_REWARDS_ADDRESS` | variable (opsiyonel) | Tanımlıysa Fly secret ve Vercel `VITE_*` build-env olarak geçer |

---

## 8. GitHub Secrets ve Variables (Base Sepolia)

GitHub → repo → Settings → Secrets and variables → Actions. Adımlar: [DEPLOY_BASE_SEPOLIA.md](./DEPLOY_BASE_SEPOLIA.md).

**Zorunlu secrets (7):** `DEPLOYER_PRIVATE_KEY`, `BASE_SEPOLIA_RPC_URL`, `FLY_API_TOKEN`, `MONGODB_URI`, `REDIS_URL` (`rediss://`), `JWT_SECRET` (≥64 karakter), `MASTER_ENCRYPTION_KEY` (tam 64 hex).
**Zorunlu variables (5):** `FRONTEND_DOMAIN`, `TREASURY_ADDRESS`, `FINAL_OWNER_ADDRESS` (treasury'den farklı), `BASE_SEPOLIA_USDT_ADDRESS`, `BASE_SEPOLIA_USDC_ADDRESS`.
**Frontend de deploy edilecekse ek 3 secret:** `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`.
`ARAF_ESCROW_ADDRESS` / `ARAF_DEPLOYMENT_BLOCK` deploy sonrası yazılır (runtime ve registry workflow'ları okur). Opsiyoneller boşsa Fly'daki mevcut değer korunur.

### 8.1 Secrets (`gh secret set`)

| Ad | Ne | Nereden | Örnek format |
|---|---|---|---|
| `DEPLOYER_PRIVATE_KEY` | Kontratı deploy eden cüzdan (Base Sepolia ETH gerekir) | Yeni cüzdan; faucet'ten ETH | `0x` + 64 hex |
| `BASE_SEPOLIA_RPC_URL` | Alchemy HTTP RPC | Alchemy > Base Sepolia | `https://base-sepolia.g.alchemy.com/v2/KEY` |
| `BASE_SEPOLIA_WS_RPC_URL` | **Opsiyonel**; verilirse `wss://` olmalı, boşsa Fly'a yazılmaz. Backend WS aboneliği açmaz | Aynı Alchemy app | `wss://base-sepolia.g.alchemy.com/v2/KEY` |
| `ETHERSCAN_API_KEY` | Opsiyonel; yalnız tam deploy'da `verify_contracts=true` iken kullanılır (deneysel). `BASESCAN_API_KEY` yerine geçer (yedek olarak hâlâ okunur). etherscan.io hesabından alınan tek anahtar tüm zincirlerde geçerlidir | etherscan.io > API Keys | rastgele string |
| `GH_VARIABLES_TOKEN` | Opsiyonel; tam deploy sonrası (registry yeni escrow'a geçince) `ARAF_ESCROW_ADDRESS`/`ARAF_DEPLOYMENT_BLOCK` variable'larını, `rotate-escrow.yml` `mode=restore` uygulanınca da bu ikisini geri yazar. Fine-grained PAT, yalnız bu repo, izin: Variables: read and write. Yoksa workflow uyarı verir, özetteki komutlar elle çalıştırılır | GitHub > Settings > Developer settings > Fine-grained tokens | `github_pat_...` |
| `FLY_API_TOKEN` | Fly token. Org/kişisel token (dashboard > Tokens) eksik app'i workflow'un oluşturmasını sağlar; app-scoped deploy token yalnız app zaten varsa çalışır | `fly tokens create org` / `fly tokens create deploy -a <app>` | `FlyV1 ...` |
| `MONGODB_URI` | MongoDB Atlas bağlantısı (backend'e ek olarak registry/rotasyon adımları da kullanır) | Atlas > Connect (IP allowlist: Fly çıkışı veya 0.0.0.0/0) | `mongodb+srv://u:p@cluster.mongodb.net/araf_protocol` |
| `REDIS_URL` | Redis, TLS ZORUNLU (`rediss://`); rotasyon adımları DLQ/checkpoint anahtarları için de kullanır | Upstash > TLS endpoint | `rediss://default:PASS@host.upstash.io:6379` |
| `JWT_SECRET` | >= 64 karakter | `node -e "console.log(require('crypto').randomBytes(64).toString('hex'))"` | 128 hex |
| `MASTER_ENCRYPTION_KEY` | PII şifreleme anahtarı, tam 64 hex (testnet KMS istisnası) | `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` | 64 hex |
| `BASE_SEPOLIA_RPC_URL_FALLBACKS` | Opsiyonel; virgüllü yedek HTTPS RPC'ler (API anahtarı içerebilir, bu yüzden secret). Fly'a `BASE_RPC_URL_FALLBACKS` olarak yazılır; boşsa Fly'daki değer korunur | 2. sağlayıcı | `https://sepolia.base.org` |
| `RELAYER_PRIVATE_KEY` | Opsiyonel; reputation decay / reward recorder için AYRI düşük bakiyeli cüzdan. Boşsa o işler pasif | Yeni cüzdan | `0x` + 64 hex |
| `VERCEL_TOKEN` | Yalnız `deploy_frontend=true` | Vercel > Account > Tokens | string |
| `VERCEL_ORG_ID` | Yalnız frontend | `.vercel/project.json` > `orgId` | `team_...` |
| `VERCEL_PROJECT_ID` | Yalnız frontend | `.vercel/project.json` > `projectId` | `prj_...` |

Önemli: `MASTER_ENCRYPTION_KEY` bir kez üretilip DEĞİŞTİRİLMEMELİ (mevcut şifreli PII çözülemez olur). `JWT_SECRET` ve `MASTER_ENCRYPTION_KEY` aynı değer olmasın.

### 8.2 Variables (`gh variable set`)

| Ad | Ne | Örnek |
|---|---|---|
| `FRONTEND_DOMAIN` | Vercel production host'u (https:// ve path YOK); SIWE_DOMAIN/ALLOWED_ORIGINS buradan türer | `araf-demo.vercel.app` |
| `TREASURY_ADDRESS` | Fee treasury adresi | `0x...` |
| `FINAL_OWNER_ADDRESS` | Deploy sonrası ownership devri; TREASURY'den FARKLI olmalı (deploy.js reddeder) | `0x...` |
| `BASE_SEPOLIA_USDT_ADDRESS` | Test USDT (6 decimals); yalnız `deploy_test_usdt=true` ile tam deploy'da BOŞ olabilir | `0x...` |
| `BASE_SEPOLIA_USDC_ADDRESS` | Test USDC (Circle) | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` |
| `FLY_APP_NAME` | Opsiyonel; varsayılan `araf-protocol-backend` | `araf-protocol-backend` |
| `FLY_ORG` | Opsiyonel; workflow app'i oluşturmak zorunda kalırsa kullanılan Fly org'u; varsayılan `personal` | `personal` |
| `ADMIN_WALLETS` | Opsiyonel; admin paneli cüzdanları (virgüllü, her biri adres olarak doğrulanır). Boşsa Fly'daki değer korunur | `0xabc...,0xdef...` |
| `FINAL_TREASURY_ADDRESS` | Yalnız `deploy_rewards=true`: vault'un final treasury'si | `0x...` |
| `LIVE_POLL_INTERVAL_MS` | Opsiyonel backend ayarı [5000-300000]; boşsa Fly'daki değer korunur | `15000` |
| `WORKER_BLOCK_BATCH_SIZE` | Opsiyonel [1-2000] (Alchemy ücretsiz: 10) | `10` |
| `WORKER_REPLAY_BATCH_DELAY_MS` | Opsiyonel [0-10000] | `250` |
| `EXPECTED_CHAIN_ID` | Opsiyonel; boş ya da `84532` olmalı (workflow her zaman 84532 yazar) | `84532` |
| `VITE_RPC_URL` | Opsiyonel; frontend birincil RPC (PUBLIC olur, kısıtlı/ayrı key kullanın) | `https://...` |
| `VITE_WALLETCONNECT_PROJECT_ID` | Opsiyonel; WalletConnect/Reown proje kimliği (PUBLIC; secret değil, variable). Boşsa workflow uyarı verir ve WalletConnect kapalı olur | 32 hex |
| `VITE_BASE_BUILDER_CODE` | Opsiyonel; Base Builder Code (PUBLIC; secret değil, variable). Boşsa frontend koddaki varsayılanı kullanır | |
| `VITE_BASE_APP_ID`, `FARCASTER_ACCOUNT_ASSOCIATION_HEADER/_PAYLOAD/_SIGNATURE` | Opsiyonel; bkz. Farcaster bölümü | |
| `ARAF_ESCROW_ADDRESS` | Deploy SONRASI yazılır (runtime workflow, `escrow-registry-adopt.yml` ve `rotate-escrow.yml` bunu okur); `GH_VARIABLES_TOKEN` varsa tam deploy YALNIZ registry yeni escrow'a geçtikten sonra (rotasyon ya da ilk kurulum registry yazımı başarılı) kendisi yazar. İlk kurulumda BOŞ olmalı; dolu ve registry yoksa tam deploy hata verir. Rotasyonda `ACTIVE` registry bu değişkenle birebir aynı olmak zorundadır | `0x...` |
| `ARAF_DEPLOYMENT_BLOCK` | Deploy SONRASI yazılır (aynı şekilde); `rotate-escrow.yml` pozitif tamsayı bekler | `12345678` |
| `ARAF_REVENUE_VAULT_ADDRESS` | `deploy_rewards=true` sonrası (`GH_VARIABLES_TOKEN` varsa) otomatik yazılır; elle de girilebilir. İki workflow da Fly secret (`ARAF_REVENUE_VAULT_ADDRESS`) ve Vercel build-env (`VITE_REVENUE_VAULT_ADDRESS`) olarak geçirir. Doğrulama: 0x+40 hex, sıfır değil, karışık harfliyse EIP-55 checksum; `ARAF_REWARDS_ADDRESS` ile birlikte verilmeli. Tanımsızsa hiçbir şey yazılmaz | `0x...` |
| `ARAF_REWARDS_ADDRESS` | Opsiyonel; yukarıdakiyle aynı (`ARAF_REWARDS_ADDRESS` / `VITE_REWARDS_ADDRESS`) | `0x...` |

---

## 9. Çalışma ayarları (admin panelinden)

Öncelik: admin (DB) > env > varsayılan; sınırlar her kaynak için uygulanır; değişiklik yeniden başlatma gerektirmez (en fazla ~15 sn önbellek). Gruplar ve sınırlar `backend/scripts/config/runtimeSettingDefs.js` içindedir. Değişiklik sonraki turdan itibaren geçerlidir; DB okunamazsa son bilinen değer, o da yoksa env/varsayılan.

- Worker: `LIVE_POLL_INTERVAL_MS` (5000-300000, varsayılan 15000), `WORKER_BLOCK_BATCH_SIZE` (1-2000, varsayılan 1000), `WORKER_REPLAY_BATCH_DELAY_MS` (0-10000, varsayılan 250), `WORKER_CHECKPOINT_INTERVAL_BLOCKS` (1-1000), `WORKER_REPLAY_BACKOFF_BASE_MS` (500-60000), `WORKER_REPLAY_BACKOFF_MAX_MS` (5000-1800000), `RPC_MAX_REQUESTS_PER_SEC` (1-50, varsayılan 4; RPC URL başına saniyelik istek sınırı, aşan istekler kuyruğa girer)
- Watchdog/Sağlık: `WORKER_BLOCK_STALE_MS` (30000-900000), `WORKER_WATCHDOG_INTERVAL_MS` (5000-120000), `WORKER_LIVENESS_STALE_MS` (60000-1800000; varsayılan 2x blok bayatlık + 30 sn), `WORKER_MAX_LAG_BLOCKS` (1-100)
- Önbellekler: `READY_CACHE_TTL_MS` (5000-10000), `MARKET_CACHE_TTL_MS` (0-60000), `CONFIG_CACHE_TTL_SECONDS` (60-21600), `RATE_LIMIT_TIER_CACHE_TTL_SECONDS` (10-600; yalnız tier önbelleği, limit sayıları değil)
- Kur referansı: `REFERENCE_TICKER_CRYPTO_TTL_SECONDS`, `..._FIAT_TTL_SECONDS`, `..._LAST_GOOD_TTL_SECONDS`, `..._MAX_STALE_SECONDS`
- Arka plan işleri: `REPUTATION_DECAY_CANDIDATE_LIMIT`, `REPUTATION_DECAY_TX_LIMIT` (1-50, relayer gas'ı), `REWARD_RECORDER_CANDIDATE_LIMIT`, `REWARD_RECORDER_BATCH_LIMIT` (1-50, relayer gas'ı; id başına ~100k gas tahmini, revert olursa aynı id'ler yeniden denenir)

Uç kombinasyonlar (ör. `WORKER_BLOCK_BATCH_SIZE=1` ile `WORKER_REPLAY_BATCH_DELAY_MS=0`) RPC'yi çok yoğun sorgulatır ve 429/kota tükenmesine yol açabilir.

Öneri: `runtimesettings`/`runtimesettingaudits` ve `paymentrailaudits` koleksiyonlarında uygulama DB rolüne DB rolü düzeyinde append-only izin verin (audit koleksiyonlarında yalnız `insert` ve `find`; `update`/`remove` yok). Şema düzeyindeki değiştirilemezlik kodla sınırlıdır; DB rolü ikinci katmandır.

RPC URL'leri (`BASE_RPC_URL`, `BASE_RPC_URL_FALLBACKS`) bilerek panelde yoktur ve yalnız env'de kalır: ele geçirilmiş bir admin oturumu doğru zincir ID'siyle sahte log döndüren bir RPC verebilir ve worker o log'lara güvenir. Gizli anahtarlar, kontrat adresleri, `EXPECTED_CHAIN_ID`, finality, CORS, `ADMIN_WALLETS`, KMS ve SEC-01 ayarları da yalnız env'dir.

Alanlar arası kısıtlar (etkin değerler üzerinden, ihlalde `400`): liveness >= 2 x blok bayatlık; replay backoff base <= max; blok bayatlık >= 3 x `LIVE_POLL_INTERVAL_MS`; kur last-good TTL >= max stale; kur fiat TTL <= max stale.

Bilerek eklenmeyenler: `PAYMENT_RAILS_CACHE_TTL_MS` (ödeme yöntemi kapatma yayılımı; yalnız env, bkz. 3.11), `RUNTIME_SETTINGS_CACHE_TTL_MS` (ayarların kendi önbelleği; yalnız env), `USER_BANK_RISK_CLEANUP_CURSOR_BATCH_SIZE` (PII yolu), `IDENTITY_MIGRATION_BATCH_SIZE` (tek seferlik CLI), `REDIS_READY_WAIT_MS` (yalnız açılışta okunur; yeniden başlatma gerektirir).

Açılış denetimi: süreç başlarken bir kez, her anahtar için env ham değeri kontrol edilir. Tam sayı değilse (yok sayılır) ya da sınıra kırpılıyorsa `logger.warn` yazılır (anahtar, ham değer, uygulanan değer); env/varsayılan değerler kısıtları ihlal ediyorsa ayrıca uyarı yazılır. Okuma başına log yoktur. Admin GET yanıtı aynı ihlalleri `constraintViolations` ile gösterir.

Not: `WORKER_BLOCK_STALE_MS >= 3 x LIVE_POLL_INTERVAL_MS` kısıtı yalnız `WORKER_BLOCK_STALE_MS` değiştirilirken zorlanır; poll yükseltmesi engellenmez. Watchdog zaten `max(WORKER_BLOCK_STALE_MS, 3 x LIVE_POLL_INTERVAL_MS)` eşiğini kullanır, yanlış alarm riski yoktur.
