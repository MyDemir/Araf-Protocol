# Base Sepolia Deploy (GitHub Actions)

Beş workflow (hepsi `workflow_dispatch`, `environment: base-sepolia`, aynı `deploy-base-sepolia` concurrency grubu: aynı anda ikisi çalışmaz). `ci.yml` ve `release.yml` canlıya dokunmaz.

| Workflow | Ne yapar |
|---|---|
| `deploy-base-sepolia.yml` | **Yeni escrow üretir** + Fly backend + opsiyonel Vercel frontend; escrow registry'yi okur/yazar, ACTIVE ise eski escrow'u arşivler |
| `deploy-runtime-base-sepolia.yml` | Kontrat deploy etmeden backend/frontend yeniden deploy |
| `escrow-registry-adopt.yml` | Mevcut canlı escrow'u registry'ye bir kez kaydeder |
| `scope-escrow-mirrors.yml` | Mongo aynalarına `escrow_address`/`chain_id` kapsamı yazar (veri silmez) |
| `rotate-escrow.yml` | Rotasyon ön kontrolü / yarım kalan rotasyonu tamamlama / arşivi geri yükleme |

> ⚠️ **`deploy-base-sepolia.yml` her çalıştırmada yeni bir escrow üretir ve eski adres terk edilir.** Yalnız yeni kontrat istendiğinde çalıştırın; kod, secret ya da ayar güncellemesi için `deploy-runtime-base-sepolia.yml` kullanın.
Tam deploy, `deploy_rewards=true` ile revenue vault + rewards'ı da deploy edebilir (varsayılan kapalı; aşağıda güvenlik kilidi). Elle yol hâlâ geçerli: `npm --prefix contracts run deploy:rewards:base-sepolia`.

## Doğru sıra

Vercel'in Git otomatik deploy'u kapalıdır ve `deploy_frontend` girdisinin varsayılanı `false`'tur; girdi verilmezse frontend canlıya çıkmaz.

**İlk kurulum** (registry ve `ARAF_ESCROW_ADDRESS` boş): `deploy-base-sepolia.yml` `deploy_frontend=true` ile (registry'yi kendisi yazar).

**Çalışan kurulumu güncel koda taşıma** (kontrat aynı):

1. `escrow-registry-adopt.yml` (yalnız registry kaydı yoksa; önce `dry_run=true`).
2. Varsa daha eski escrow'ları owner/multisig ile `pause()` edin.
3. **Scope Escrow Mirrors** `mode=dry-run`, ardından `mode=apply` (ayrıntı: [kapsam göçü](./DEPLOYMENT_GUIDE.md#66c-escrow-kapsamlı-mongo-göçü-scope-escrow-mirrorsyml)).
4. `deploy-runtime-base-sepolia.yml` `deploy_frontend=true` ile (frontend backend ile aynı anda çıksın).
5. **Scope Escrow Mirrors**'ı bir kez daha çalıştırın (dry-run, sonra apply); geciktirmeyin.
6. `/ready` içinde `escrowRegistry.ok: true` olduğunu kontrol edin.

**Yeni kontrat**: eski escrow'u `pause()` edin → `deploy-base-sepolia.yml` `deploy_frontend=true` ile (rotasyon içinde çalışır) → yalnız yarım kalırsa `rotate-escrow.yml` (`mode=rotate` öncesi repo değişkenlerini elle güncelleyin: [6.6b](./DEPLOYMENT_GUIDE.md#66b-escrow-rotasyonu-faz-2b)).

`rotate-escrow.yml` frontend deploy etmez: yarım kalan rotasyonu tamamladıktan ya da restore yaptıktan sonra `deploy-runtime-base-sepolia.yml`'i `deploy_frontend=true` ile çalıştırın.

### Rotasyon mu, kapsam göçü mü?

| Durum | Kullan |
|---|---|
| Yeni escrow kontratı deploy edilecek; eski escrow'un verisi arşive alınmalı | Rotasyon: `deploy-base-sepolia.yml` içinde otomatik (registry `ACTIVE`) |
| Rotasyon yarıda kaldı (`ROTATING`) ya da geri alınacak | `rotate-escrow.yml` (`mode=rotate` / `mode=restore`) |
| Kontrat aynı; canlı veride `escrow_address` alanı olmayan belgeler var ve kapsamlı backend çıkacak | `scope-escrow-mirrors.yml` (+ runtime deploy) |
| Kontrat ve veri kapsamı hazır; yalnız kod/ayar değişti | `deploy-runtime-base-sepolia.yml` |

## Hangi workflow ne zaman?

| | `deploy-base-sepolia.yml` (tam deploy) | `deploy-runtime-base-sepolia.yml` (runtime) |
|---|---|---|
| Ne zaman | İlk kurulum; yeni escrow gerektiğinde (kontrat değişti); ilk kez ya da bilinçli olarak yeniden vault/rewards (`deploy_rewards=true`) | Kontrat aynı; backend/frontend kodu, secret ya da ayar değişti; vault/rewards adresini elle bağlamak |
| Kontrat | Library'ler + `ArafEscrow` (+ opsiyonel tUSDT, + opsiyonel vault/rewards) deploy eder | Deploy ETMEZ |
| Adres kaynağı | Bu çalıştırmanın manifest'leri (`deployments/base-sepolia*.json`); `deploy_rewards=false` iken vault/rewards için variable yedeği | Repo variable'ları (`ARAF_ESCROW_ADDRESS`, `ARAF_DEPLOYMENT_BLOCK`, `BASE_SEPOLIA_USDT/USDC_ADDRESS`, `ARAF_REVENUE_VAULT_ADDRESS`, `ARAF_REWARDS_ADDRESS`); dolu input override'ı önceliklidir |
| Fly secret / Vercel env | Ortak betik `.github/scripts/stage-runtime-env.sh` (aynı liste) | Aynı betik |
| Health | `/health` 200 zorunlu; `/ready` 503 `degraded:true` ise yalnız uyarı; ardından canlı `/ready` `escrowRegistry.mode == enforce` ve `escrowRegistry.ok == true` doğrulanır (değilse job kırmızı; tam deploy'da rotasyon öncesi çağrı `GUARD_MODE_ONLY=1` ile yalnız modu kontrol eder) | Aynı (yalnız `deploy_backend=true` iken) |
| Geri alınamaz adım | Yeni escrow (eski adres terk edilir); `deploy_rewards=true` ise `vault.setRewards` (tek sefer) | Yok |
| Escrow registry | Kontrat deploy'undan önce durumu okur (`none` / `ACTIVE` / `ROTATING`): `none` + `ARAF_ESCROW_ADDRESS` variable'ı boş = ilk kurulum (checkpoint sıfırlama + registry'ye ilk yazım); `none` + variable dolu = hata (önce `escrow-registry-adopt.yml`); `ACTIVE` = ön kontrol + rotasyon (aşağıda); `ROTATING` = kontrat deploy edilmeden durur (`rotate-escrow.yml`, `mode=rotate`) | Registry'ye yazmaz; `araf_escrow_address` override'ı registry'den farklıysa backend bekçisi `escrow_mismatch` bildirir |

## Secrets ve Variables

Tam liste, zorunlu/opsiyonel ayrımı, biçim ve davranış tek yerde: [ENV.md → 8. GitHub Secrets ve Variables](./ENV.md#8-github-secrets-ve-variables-base-sepolia). Girmeden önce okuyun: `MASTER_ENCRYPTION_KEY` bir kez üretilir ve değiştirilmez.

## Yalnız web arayüzüyle (mobil) deploy

Bilgisayar ya da yerel CLI gerekmez; her şey tarayıcıdan yapılır.

1. **GitHub secret/variable**: repo > Settings > Secrets and variables > Actions. Secret'lar için "Secrets" sekmesi > New repository secret; variable'lar için "Variables" sekmesi > New repository variable ([ENV.md tabloları](./ENV.md#8-github-secrets-ve-variables-base-sepolia)). Workflow'un test USDT'yi deploy etmesini istiyorsan `BASE_SEPOLIA_USDT_ADDRESS`'i BOŞ bırak (tanımlama).
2. **Fly.io**: Fly dashboard'da Tokens sayfasını aç (dashboard > Tokens) ve bir **org token** üret (app-scoped deploy token app oluşturamaz). `FLY_API_TOKEN`'a yaz. App yoksa workflow kendisi oluşturur (`FLY_APP_NAME`; org opsiyonel `FLY_ORG` variable'ından, varsayılan `personal`). Deploy token kullanırsan app'i dashboard'dan (Launch an app / Create app) `FLY_APP_NAME` ile birebir aynı adla kendin oluştur.
3. **Vercel**: dashboard > projeyi oluştur (Root Directory boş). Git bağlantısı kurmayın; kuruluysa kesin (bkz. [Frontend deploy yolu](#frontend-deploy-yolu)). `VERCEL_PROJECT_ID`: Project > Settings > General > Project ID. `VERCEL_ORG_ID`: Team Settings > General > Team ID (kişisel hesapta: Account Settings > General > Your ID). Token: Account Settings > Tokens.
4. **Alchemy** (dashboard.alchemy.com): Base Sepolia app oluştur; HTTPS URL'sini kopyala (WSS opsiyonel). **Upstash** (console.upstash.com): TLS'li Redis DB oluştur, `rediss://` URL'sini kopyala. **MongoDB Atlas** (cloud.mongodb.com): ücretsiz cluster, veritabanı kullanıcısı, Network Access > `0.0.0.0/0` izni, Connect > Drivers'tan `mongodb+srv://` URL'si.
5. **Çalıştır** (yalnız ilk kurulum ya da yeni kontrat): GitHub > Actions > "Deploy Base Sepolia" > Run workflow. `deploy_frontend=true` ve `deploy_test_usdt=true` seç, Run.
6. **Test USDT davranışı**: `deploy_test_usdt=true` ve `BASE_SEPOLIA_USDT_ADDRESS` variable'ı boşsa workflow kontratlardan önce `tUSDT` (MockERC20) deploy eder, adresi doğrular ve kullanır. Variable zaten doluysa girdi yok sayılır (log'a not düşer). Opsiyonel `GH_VARIABLES_TOKEN` secret'ı varsa adres variable'a yazılır; yoksa job özetinde `gh variable set` komutu çıkar (ya da web arayüzünden variable'ı elle ekle).

## Tek seferlik hazırlık

1. **Fly**: `fly apps create araf-protocol-backend` (ad farklıysa `FLY_APP_NAME` ayarla). `fly.toml` zaten `backend/` içinde. Volume/secret elle gerekmez; workflow secrets'ı yükler.
2. **Vercel**: frontend için proje oluştur; Project Settings > Root Directory BOŞ bırak (CLI `frontend/` içinden çalışır). Proje env'lerinde `VITE_API_URL` TANIMLAMA (prod mutlak URL'i reddeder). `frontend/vercel.json` `/api` rewrite'ı repo'da `https://araf-protocol-backend.fly.dev` adresine gider; workflow Vercel deploy'undan hemen önce runner üzerindeki kopyada hedefi `https://${FLY_APP_NAME}.fly.dev/api/$1` olarak yeniden yazar (`FLY_APP_NAME` `^[a-z0-9-]+$` doğrulanır; repo dosyası değişmez, sonuç log'a basılır). Vercel CLI sürümü workflow'da sabittir (`vercel@62.7.0`).
3. **MongoDB Atlas**: ücretsiz cluster, DB kullanıcısı, network access.
4. **Upstash Redis**: TLS endpoint'i (`rediss://`).
5. **Alchemy**: Base Sepolia app; HTTP URL (WSS opsiyonel).
6. **Etherscan**: etherscan.io hesabından API key (opsiyonel; `verify_contracts` için; Base'de de geçerli).
7. **Test USDC**: https://faucet.circle.com/ (Base Sepolia, USDC). Adres yukarıdaki örnek, doğrula.
8. **Test USDT**: Circle faucet USDT vermez. `contracts/scripts/deployTestToken.js` 6 decimals'lı `MockERC20` deploy eder (yalnız chainId 84532 ve 31337; mainnet'te hata verir). deploy.js public ağda mock deploy ETMEZ; bu ayrı bir test aracıdır.
   ```bash
   cd contracts
   CONFIRM_TEST_TOKEN_DEPLOY=yes TEST_TOKEN_SYMBOL=tUSDT TEST_TOKEN_NAME="Test Tether USD" \
     npm run deploy:test-token:base-sepolia
   ```
   Gerekli env: `BASE_SEPOLIA_RPC_URL`, `DEPLOYER_PRIVATE_KEY`, `CONFIRM_TEST_TOKEN_DEPLOY=yes`; opsiyonel `TEST_TOKEN_SYMBOL` (varsayılan `tUSDT`), `TEST_TOKEN_NAME` (varsayılan `Test Tether USD`). Çıktı: token adresi ve sonraki adım; kayıt `contracts/deployments/base-sepolia-test-tokens.json`'a (`symbol, address, decimals, txHash, deployedAt`) eklenir. Sonra: `gh variable set BASE_SEPOLIA_USDT_ADDRESS --body <adres>`. Token basmak için `mint()` (saatte 1000) veya owner `mint(to, amount)`.
9. Deployer cüzdanına Base Sepolia ETH yükle (Coinbase/Alchemy faucet).

## Frontend deploy yolu

Frontend **yalnız workflow** ile çıkar (`deploy_frontend=true`; tam ya da runtime deploy).

- Kök `vercel.json` ve `frontend/vercel.json` `git.deploymentEnabled=false` içerir. Asıl ve kesin kapatma yine panelden Settings → Git → Disconnect. Merge sonrası Vercel deployments kaydında yeni bir Git deploy'u olmadığını kontrol edin.
- `VITE_*` değerleri workflow build-env'inden gelir ([ENV.md 7.2](./ENV.md#72-vercel-build-env-workflowun-verdikleri-vercel-deploy---prod---build-env-)); Vercel proje env'ine girmeyin.
- Vercel proje env'inde runtime değerleri kalır: `ORIGIN_SHARED_SECRET`.
- **`ORIGIN_SHARED_SECRET` elle iki yere girilir** (workflow yazmaz): `fly secrets set ORIGIN_SHARED_SECRET="<değer>" -a <FLY_APP_NAME>` ve Vercel → Settings → Environment Variables (Production), sonra frontend'i yeniden deploy edin. Ayrıntı: [ENV.md 3.1](./ENV.md#31-sunucu--ağ).

## Komutlar

Tam deploy girdileri: `deploy_frontend` (Vercel), `deploy_test_usdt` (variable boşsa otomatik test USDT; varsayılan false), `deploy_rewards` (vault + rewards; varsayılan false), `confirm_redeploy_rewards` (`YES` = mevcut rewards kurulumunu bilerek değiştir), `confirm_archive_active_trades` (`YES` = escrow rotasyonunda eski escrow'da hâlâ açık trade/order varken devam et; boş ya da tam `YES` olmalı), `verify_contracts` (deneysel; rewards deploy edildiyse vault ve rewards'ı da doğrular).

```bash
gh secret set DEPLOYER_PRIVATE_KEY < key.txt        # veya --body "..."
gh secret set BASE_SEPOLIA_RPC_URL --body "https://base-sepolia.g.alchemy.com/v2/KEY"
# opsiyonel: gh secret set BASE_SEPOLIA_WS_RPC_URL --body "wss://base-sepolia.g.alchemy.com/v2/KEY"
gh secret set FLY_API_TOKEN --body "FlyV1 ..."
gh secret set MONGODB_URI --body "mongodb+srv://..."
gh secret set REDIS_URL --body "rediss://default:PASS@host:6379"
gh secret set JWT_SECRET --body "$(node -e "console.log(require('crypto').randomBytes(64).toString('hex'))")"
gh secret set MASTER_ENCRYPTION_KEY --body "$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")"
gh secret set VERCEL_TOKEN; gh secret set VERCEL_ORG_ID; gh secret set VERCEL_PROJECT_ID

gh variable set FRONTEND_DOMAIN --body "araf-demo.vercel.app"
gh variable set TREASURY_ADDRESS --body "0x..."
gh variable set FINAL_OWNER_ADDRESS --body "0x..."
gh variable set BASE_SEPOLIA_USDC_ADDRESS --body "0x036CbD53842c5426634e7929541eC2318f3dCF7e"
gh variable set BASE_SEPOLIA_USDT_ADDRESS --body "0x..."
```

Deploy:

```bash
gh workflow run deploy-base-sepolia.yml -f deploy_frontend=true
# opsiyonel (deneysel) Basescan doğrulama: -f verify_contracts=true  (ETHERSCAN_API_KEY secret opsiyonel; eski BASESCAN_API_KEY hâlâ okunur; Sourcify + Blockscout anahtarsız çalışır)
gh run watch
```

`GH_VARIABLES_TOKEN` (opsiyonel): `gh secret set GH_VARIABLES_TOKEN` (fine-grained PAT, yalnız bu repo, Variables: read and write).

Registry, kapsam göçü ve rotasyon workflow'ları:

```bash
# Mevcut (adopt edilmemiş) canlı escrow'u registry'ye bir kez kaydet. Varsayılan dry_run=true; yazmak için dry_run=false
gh workflow run escrow-registry-adopt.yml                      # dry-run
gh workflow run escrow-registry-adopt.yml -f dry_run=false     # yazar

# Kapsam göçü (varsayılan dry-run; apply için expected_* dry-run toplamları)
gh workflow run scope-escrow-mirrors.yml -f mode=dry-run
gh workflow run scope-escrow-mirrors.yml -f mode=apply -f expected_active=<N> -f expected_legacy=<M>

# Rotasyon ön kontrolü (salt okur) ve yarım kalan rotasyonu tamamlama (dry_run varsayılan true)
gh workflow run rotate-escrow.yml -f mode=precheck
gh workflow run rotate-escrow.yml -f mode=rotate -f old_escrow_address=0x<eski> -f dry_run=false
gh workflow run rotate-escrow.yml -f mode=restore -f archive_id=84532:0x<eski> -f confirm="RESTORE 0x<eski>" -f dry_run=false
```

## Deploy sonrası

`GH_VARIABLES_TOKEN` tanımlıysa tam deploy workflow'u aşağıdaki iki variable'ı, registry yeni escrow'a geçtikten sonra kendisi yazar (sonraki health/Vercel adımları başarısız olsa da; token log'a basılmaz). Tanımlı değilse workflow "token tanımlı değil" uyarısı verir; run summary'deki adresleri elle yaz. Sonraki backend/frontend güncellemeleri kontratı yeniden deploy etmez:

```bash
gh variable set ARAF_ESCROW_ADDRESS --body "0x..."
gh variable set ARAF_DEPLOYMENT_BLOCK --body "12345678"
gh workflow run deploy-runtime-base-sepolia.yml -f deploy_backend=true -f deploy_frontend=true
gh run watch
```

Girdi override'ları: `araf_escrow_address`, `usdt_address`, `usdc_address`, `deployment_block`, `revenue_vault_address` + `rewards_address` (ikisi birlikte).

Health: `/health` 200 dönmezse deploy başarısızdır. Backend RPC'ye ulaşamadan açıldıysa `/ready` 503 `degraded:true` döner; bu durumda iş başarılı sayılır ama `::warning::` yazar (RPC secret'larını ve Fly loglarını kontrol edin). `/health` adımından sonra `stage-runtime-env.sh guard-mode` canlı `/ready` gövdesinde `escrowRegistry.mode == enforce` ve `escrowRegistry.ok == true` ister; aksi hâlde (ya da okunamazsa) job kırmızı olur. Tam deploy'da rotasyondan önceki çağrı `GUARD_MODE_ONLY=1` ile yalnız modu kontrol eder (o anda `escrow_mismatch` beklenir). `fly-secrets` her çalışmada `ESCROW_REGISTRY_GUARD_MODE=enforce` yazdığı için elle ayar gerekmez.

## Escrow registry ve rotasyon

Backend, Mongo `escrow_registry` içindeki `_id:"active"` belgesini `ARAF_ESCROW_ADDRESS`/`EXPECTED_CHAIN_ID` ile karşılaştırır; `enforce` modunda uyumsuzlukta worker kapalı kalır ve escrow route'ları `503 ESCROW_MISMATCH` döner. Belgeyi yalnız workflow'lar yazar (`.github/scripts/escrow-registry.js`). Ayrıntı ve kod referansı: `DEPLOYMENT_GUIDE.md` §6.6a ve §6.6b.

- **Zaten çalışan kurulum (registry yok)**: önce `escrow-registry-adopt.yml` (`dry_run=true`, çıktıyı okuyun, sonra `dry_run=false`). Aksi halde tam deploy `ARAF_ESCROW_ADDRESS` dolu olduğu için hata verir ve `deploy-runtime` sonrası backend `registry_missing` ile engelli açılır.
- **İlk kurulum (registry ve `ARAF_ESCROW_ADDRESS` boş)**: tam deploy Fly deploy'undan sonra worker checkpoint'ini sıfırlar ve registry'ye yeni escrow'u yazar.
- **Yeni escrow (registry `ACTIVE`)**: önce eski escrow'u owner/multisig ile `pause()` edin (workflow pause ETMEZ; owner anahtarı yoktur). İstersen `rotate-escrow.yml` `mode=precheck`. Tam deploy kontrat deploy'undan ÖNCE aynı ön kontrolü çalıştırır (registry == `ARAF_ESCROW_ADDRESS`, chain 84532, eski escrow paused, açık trade/order yok ya da `confirm_archive_active_trades=YES`); başarısızsa kontrat yayınlanmaz. Fly deploy'undan sonra "Rotate escrow state" makineleri durdurur, Mongo koleksiyonlarını `archive_<chainId>_<eskiEscrow>_*` adlarına taşır, Redis DLQ/checkpoint anahtarlarını işler ve registry'yi `ROTATING` -> `ACTIVE` (commit noktası) yapar.
- **Yarım kalmış rotasyon (`ROTATING`)**: tam deploy kontrat yayınlamadan durur. `rotate-escrow.yml` `mode=rotate`, `old_escrow_address=<eski>`, `dry_run=false` ile kaldığı yerden devam eder.
- **Geri alma**: `mode=restore`, `archive_id=<chainId>:<0x eski>`, `confirm=RESTORE <0x eski>`, `dry_run=false`.
- `rotate-escrow.yml` ve rotasyon adımlarının env'inde `JWT_SECRET`/`MASTER_ENCRYPTION_KEY` yoktur (PII çözülmez). `dry_run` varsayılan `true`: hiçbir şey yazılmaz, makineler durdurulmaz.

## Revenue vault + rewards (`deploy_rewards`)

Varsayılan `false`: rewards bir go-live kararıdır (bkz. `REWARDS_ROLLOUT.md`) ve `vault.setRewards` tek seferliktir; her tam deploy'da otomatik yeni vault/rewards üretmek eskilerini sessizce terk ederdi. `true` seçilince aynı job'da escrow'dan sonra `deployRewards.js` çalışır:

1. `ArafRevenueVault(escrow, FINAL_TREASURY_ADDRESS, deployer)` → `ArafRewards(escrow, vault, deployer)`.
2. `vault.setRewards(rewards)` (**geri alınamaz**, `RewardsAlreadySet`), `setSupportedToken(USDT/USDC)`, `rewardBps == 4000` kontrolü.
3. Vault ve rewards ownership'i `FINAL_OWNER_ADDRESS`'e devredilir; zincirden tekrar okunup doğrulanır. Ownable **tek adımlıdır** (Ownable2Step değil): yanlış adrese devir geri alınamaz. Log, final owner'da kod olup olmadığını (multisig mi EOA mı) yazar. Wiring yarıda kalırsa manifest `status: "pending"` kalır ve hata çıktısı adresleri ve "deployer hâlâ owner" bilgisini basar.
4. Manifest `deployments/base-sepolia-rewards.json`; adresler buradan okunur, Fly (`ARAF_REVENUE_VAULT_ADDRESS`, `ARAF_REWARDS_ADDRESS`) ve Vercel (`VITE_REVENUE_VAULT_ADDRESS`, `VITE_REWARDS_ADDRESS`) env'ine yazılır; `GH_VARIABLES_TOKEN` varsa repo variable'larına da kaydedilir.

**Güvenlik kilidi** (hiçbir tx gönderilmeden). CI runner her çalışmada temiz checkout'tur, manifest taşınmaz; bu yüzden CI'da **asıl dayanak repo variable'larıdır** (`ARAF_REVENUE_VAULT_ADDRESS`/`ARAF_REWARDS_ADDRESS`). `GH_VARIABLES_TOKEN` tanımlı değilse workflow bu variable'ları yazamaz ve bir sonraki çalıştırmadaki kilit önceki rewards deploy'unu GÖREMEZ: ya token'ı tanımlayın ya da özetteki `gh variable set` satırlarını hemen elle çalıştırın. Zincir üstü kontroller yalnız variable'larda (ya da yerel manifest'te) adres varsa ek güvence sağlar.
- "Validate required config": `deploy_rewards=true` iken `ARAF_REVENUE_VAULT_ADDRESS`/`ARAF_REWARDS_ADDRESS` variable'larından biri doluysa iş, escrow deploy'undan ÖNCE durur. `FINAL_TREASURY_ADDRESS` zorunludur.
- `deployRewards.js`: aynı ağın rewards manifest'i varsa (`pending` dahil; yerelde), variable'daki vault'un `rewards()`'ı doluysa (staticcall), variable'daki rewards adresinde kod varsa ya da `escrow.treasury()` rewards'ı bağlı bir vault ise durur.
- Bilinçli yeniden deploy yalnız `confirm_redeploy_rewards=YES` (büyük harf, birebir) ile. Eski vault/rewards terk edilir; içlerindeki bakiye eski owner'da kalır.
- Manifest ile variable'lar çelişirse (onaysız) adres çözümü hata verir.

**Bağlılık kontrolü** (`.github/scripts/check-rewards-binding.js`, `eth_call`): `vault.escrow() == ESCROW`, `rewards.escrow() == ESCROW`, `rewards.revenueVault() == vault`. Okuma hatası (RPC) uyumsuzluk **sayılmaz**: geçici hatalar yeniden denenir, sonra `BASE_SEPOLIA_RPC_URL_FALLBACKS` denenir; yine okunamazsa her iki modda da `::error::` ile durur ve hiçbir şey boşaltılmaz. Gerçek uyumsuzlukta:
- Tam deploy, `deploy_rewards=true`: uyumsuzluk `::error::`.
- Tam deploy, `deploy_rewards=false`: her çalıştırma YENİ escrow ürettiği için variable'daki vault/rewards neredeyse her zaman eski escrow'a bağlıdır. Uyumsuzlukta iş DURMAZ (escrow deploy'u tamamlandı, yarım kalmasın); vault/rewards Fly'a ve Vercel'e verilmez, Fly'daki `ARAF_REVENUE_VAULT_ADDRESS`/`ARAF_REWARDS_ADDRESS` silinir (unset), Vercel build'ine boş `VITE_REVENUE_VAULT_ADDRESS`/`VITE_REWARDS_ADDRESS` verilir ve özet "vault/rewards bu escrow'a bağlı değil, runtime'a verilmedi; deploy_rewards=true ile yeniden çalıştırın" yazar.
- Runtime workflow: uyumsuzluk `::error::` (kontrat deploy'u yok, durmak güvenli); `araf_escrow_address` override'ı ile variable'daki vault'un karışması da burada yakalanır.

**Elle yapılması gerekenler** (workflow YAPMAZ): escrow `FINAL_OWNER_ADDRESS`'e (multisig) devredildiği için `escrow.setTreasury(vault)` yalnız owner tarafından yapılabilir. Önce `REWARDS_OP=verify`, sonra `CONFIRM_TREASURY_SWITCH=true EXPECTED_CURRENT_TREASURY_ADDRESS=<treasury> REWARDS_OP=switch-treasury` (bkz. `DEPLOYMENT_GUIDE.md` §7). `setTreasury` yalnız `escrow()` getter'ı bu escrow'u döndüren kontratı kabul eder (aksi hâlde `TreasuryEscrowMismatch`); owner EOA'ya ya da rastgele adrese dönemez, ama bu escrow'u döndüren kendi yazdığı bir kontratı yine atayabilir (K8, belgelenmiş owner yetkisi).

Escrow kontrat gereği **paused doğar** (workflow pause tx'i göndermez). `escrow.unpause()` yalnız `escrow.treasury()` bu escrow'a bağlı vault iken geçer; değilse `TreasuryEscrowMismatch(treasury)` ile revert eder. Açılış sırası: verify → switch-treasury → `escrow.treasury() == vault` doğrula → multisig'ten `escrow.unpause()`. O zamana kadar create/fill revert eder (`whenNotPaused`).


## Farcaster / Base mini app

- Workflow, Vercel build'ine `VITE_PUBLIC_URL=https://$FRONTEND_DOMAIN` geçirir; build bundan `fc:miniapp` meta etiketlerini ve `/.well-known/farcaster.json` dosyasını üretir.
- `accountAssociation` imzası alan adına bağlıdır; her yeni `FRONTEND_DOMAIN` için yeniden üretilmelidir: bir kez deploy edin, Farcaster developer tools (Manifest tool) ya da Base Build manifest aracını açın, alan adını girin, Farcaster hesabıyla imzalayın ve üç değeri kopyalayın.
- Bunları GitHub variable olarak `FARCASTER_ACCOUNT_ASSOCIATION_HEADER`, `FARCASTER_ACCOUNT_ASSOCIATION_PAYLOAD`, `FARCASTER_ACCOUNT_ASSOCIATION_SIGNATURE` (üçü birlikte ya da hiçbiri) ve istenirse `VITE_BASE_APP_ID` olarak kaydedip frontend deploy'unu yeniden çalıştırın. Yoksa farcaster.json `accountAssociation`'sız üretilir (uygulama çalışır; mini app doğrulaması geçmez).

## Notlar

- Testnet KMS istisnası: `NODE_ENV=production` + `EXPECTED_CHAIN_ID=84532` + `ALLOW_ENV_KMS_ON_TESTNET=yes` ile `KMS_PROVIDER=env` kabul edilir (backend istisnası ana dalda mevcut: `backend/scripts/services/encryption.js`; RPC'nin 84532 olduğu da doğrulanır). Mainnet için AWS/Vault KMS gerekir.
- Frontend `VITE_TARGET_CHAIN=base-sepolia` bayrağını gerektirir (ana dalda mevcut: `frontend/src/app/chainPolicy.js`; workflow bunu Vercel build-env olarak verir); onsuz prod build yalnız Base Mainnet'e bağlıdır.
- Deployment bloğu `deploy.js` çıktısında yoktur; workflow `deployTxHash` receipt'inden okur.
- Secret değerlerinde boşluk/tırnak/`#` olmasın (`flyctl secrets import` dotenv biçimi).
- Contract verify (Basescan) **deneysel**: tam deploy'da `verify_contracts=true` (varsayılan false) + `ETHERSCAN_API_KEY` ile `contracts/scripts/verify.js` çalışır (Etherscan V2 + Sourcify yedek); library'leri (`ArafReputationLib`, `ArafSettlementLib`) ve linkli `ArafEscrow`'u doğrular, constructor argümanları deploy manifestinden okunur. Adım Fly deploy, rotasyon ve health'ten SONRA koşar, `continue-on-error: true`'dur ve 12 dakikalık kendi zaman sınırı vardır; başarısız olursa deploy etkilenmez; o durumda elle doğrula: `npm --prefix contracts run verify:base-sepolia` (`contracts/.env`'de `BASE_SEPOLIA_RPC_URL` ve `ETHERSCAN_API_KEY` gerekir).
- Rewards: tam deploy'da `deploy_rewards=true` (yukarı bakın) ya da elle deploy edip `ARAF_REVENUE_VAULT_ADDRESS`/`ARAF_REWARDS_ADDRESS` variable'larını girin; workflow'lar backend ve frontend'e geçirir. `deploy_rewards=false` iken tam deploy yeni escrow üretir ama variable'daki vault eski escrow'a bağlıdır (`vault.escrow` değişmez); bağlılık kontrolü bunu yakalar ve runtime değerlerini boşaltır (yukarıya bakın).
- `ETHERSCAN_API_KEY` yalnız verify adımında kullanılır, backend'e gönderilmez.
- Worker checkpoint sıfırlama: backend olay checkpoint'ini Redis'te escrow adresine bağlı olmayan sabit anahtarlarda (`worker:last_block`, `worker:last_safe_block`) tutar ve mevcut checkpoint `ARAF_DEPLOYMENT_BLOCK`'u geçersiz kılar. Bu yüzden tam deploy, `flyctl deploy` sonrası tüm Fly makinelerini durdurur, `stopped` olduklarını doğrular (en çok 3 deneme), YALNIZ bu iki anahtarı siler ve makineleri tekrar başlatır (hata olsa da; yalnız başlangıçta açık olanlar). İlk kurulumda bunu `.github/scripts/reset-worker-checkpoint.sh` yapar (TLS üzerinden `REDIS_URL`; log'a yalnız silinen anahtar sayısı yazılır); registry `ACTIVE` iken aynı iki anahtar rotasyon adımında (`rotate-escrow-state.sh`) manifeste yazılıp silinir. Yeni süreç `ARAF_DEPLOYMENT_BLOCK`'tan başlar. Runtime workflow'u bunu yapmaz.
