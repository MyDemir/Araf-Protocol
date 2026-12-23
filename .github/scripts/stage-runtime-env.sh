#!/usr/bin/env bash
# [TR] deploy-base-sepolia.yml ve deploy-runtime-base-sepolia.yml için ORTAK runtime env betiği.
#      Fly secret listesi, Vercel build-env listesi ve health/ready kontrolü tek yerde tanımlıdır.
#      Gizli değerler asla stdout/stderr'e basılmaz (fly-secrets doğrudan flyctl stdin'ine akar).
# [EN] Shared runtime env script for both Base Sepolia deploy workflows. Secrets are never printed.
#
# Kullanım / usage:
#   stage-runtime-env.sh validate        # adresler + opsiyonel backend değişkenleri
#   stage-runtime-env.sh validate-optional  # yalnız opsiyonel backend değişkenleri (adres gerekmez)
#   stage-runtime-env.sh fly-secrets     # NAME=VALUE satırlarını flyctl secrets import --stage'e verir
#   stage-runtime-env.sh vercel-deploy   # vercel deploy --prod (build-env listesiyle)
#   stage-runtime-env.sh health          # /health zorunlu (200), /ready degraded ise ::warning::
#   stage-runtime-env.sh guard-mode     # K4-01: canlı /ready escrowRegistry.mode == "enforce" ve .ok == true değilse ::error:: + çıkış 1
#                                        # GUARD_MODE_ONLY=1: yalnız mode (rotasyon öncesi)
#   stage-runtime-env.sh rewards-binding # vault/rewards ESCROW'a bağlı mı (eth_call); ON_MISMATCH=error|clear
#                                        # clear: REVENUE_VAULT/REWARDS boşaltılır, REWARDS_UNBOUND=1 (Fly/Vercel'de silinir)
#   stage-runtime-env.sh fly-secret-lines | vercel-build-env   # yalnız test içindir; workflow'da kullanılmaz
#
# Girdi env (GitHub tarafı adlar):
#   ESCROW USDT USDC DEPLOY_BLOCK FRONTEND_DOMAIN FLY_APP_NAME
#   MONGODB_URI REDIS_URL JWT_SECRET MASTER_ENCRYPTION_KEY BASE_SEPOLIA_RPC_URL  (secret)
#   BASE_SEPOLIA_WS_RPC_URL                                                                              (secret, opsiyonel)
#   RELAYER_PRIVATE_KEY BASE_SEPOLIA_RPC_URL_FALLBACKS                                                   (secret, opsiyonel)
#   ADMIN_WALLETS LIVE_POLL_INTERVAL_MS WORKER_BLOCK_BATCH_SIZE WORKER_REPLAY_BATCH_DELAY_MS EXPECTED_CHAIN_ID (variable, opsiyonel)
#   REVENUE_VAULT REWARDS  (resolve-rewards-addresses.js çıktısı)
#   VERCEL_TOKEN VITE_RPC_URL VITE_BASE_APP_ID VITE_BASE_BUILDER_CODE VITE_WALLETCONNECT_PROJECT_ID FARCASTER_ACCOUNT_ASSOCIATION_{HEADER,PAYLOAD,SIGNATURE}
set -euo pipefail

TARGET_CHAIN_ID=84532
ADDRESS_RE='^0x[a-fA-F0-9]{40}$'
ZERO_ADDRESS='0x0000000000000000000000000000000000000000'

die() { echo "::error::$*" >&2; exit 1; }
val() { printf '%s' "${!1-}"; }

int_in_range() { # name min max
  local v; v="$(val "$1")"
  [ -z "$v" ] && return 0
  [[ "$v" =~ ^[0-9]+$ ]] || die "$1 must be an integer in [$2-$3]."
  (( 10#$v >= $2 && 10#$v <= $3 )) || die "$1 must be in [$2-$3] (got $v)."
}

address_ok() { [[ "$1" =~ $ADDRESS_RE && "${1,,}" != "$ZERO_ADDRESS" ]]; }

# K4-14: yalın host[:port]; küçük harf, boşluk/satır sonu yok (değer SIWE_*/ALLOWED_ORIGINS ve flyctl import satırlarına girer).
DOMAIN_RE='^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?$'
check_frontend_domain() {
  local d; d="$(val FRONTEND_DOMAIN)"
  [[ "$d" =~ $DOMAIN_RE ]] || die "FRONTEND_DOMAIN must be a lowercase bare host[:port] (no scheme, path, spaces or newlines)."
  [[ "${d%%:*}" != "localhost" ]] || die "FRONTEND_DOMAIN cannot be localhost."
}

cmd_validate() {
  local n v
  for n in ESCROW USDT USDC; do address_ok "$(val "$n")" || die "$n is missing or invalid."; done
  [ "$(val ESCROW | tr '[:upper:]' '[:lower:]')" != "$(val USDT | tr '[:upper:]' '[:lower:]')" ] || die "ESCROW and USDT must differ."
  [ "$(val ESCROW | tr '[:upper:]' '[:lower:]')" != "$(val USDC | tr '[:upper:]' '[:lower:]')" ] || die "ESCROW and USDC must differ."
  [ "$(val USDT | tr '[:upper:]' '[:lower:]')" != "$(val USDC | tr '[:upper:]' '[:lower:]')" ] || die "USDT and USDC must differ."
  check_frontend_domain
  [[ "$(val DEPLOY_BLOCK)" =~ ^[1-9][0-9]*$ ]] || die "DEPLOY_BLOCK (ARAF_DEPLOYMENT_BLOCK) is missing or invalid."
  for n in REVENUE_VAULT REWARDS; do
    v="$(val "$n")"
    if [ -n "$v" ]; then address_ok "$v" || die "$n must be a non-zero 0x + 40 hex address."; fi
  done
  if [ -n "$(val REVENUE_VAULT)" ] && [ -z "$(val REWARDS)" ]; then die "REVENUE_VAULT and REWARDS must be set together."; fi
  if [ -z "$(val REVENUE_VAULT)" ] && [ -n "$(val REWARDS)" ]; then die "REVENUE_VAULT and REWARDS must be set together."; fi
  cmd_validate_optional
  echo "Runtime env validated."
}

# Adres gerektirmeyen opsiyonel backend değişkenleri (deploy öncesi "Validate required config" adımında da çalışır).
cmd_validate_optional() {
  local v
  # Sınırlar backend çalışma ayarı sınırlarıyla uyumlu (config/runtimeSettingDefs.js LIVE_POLL_INTERVAL_MS 5000-300000).
  int_in_range LIVE_POLL_INTERVAL_MS 5000 300000
  int_in_range WORKER_BLOCK_BATCH_SIZE 1 2000
  int_in_range WORKER_REPLAY_BATCH_DELAY_MS 0 10000
  v="$(val EXPECTED_CHAIN_ID)"
  if [ -n "$v" ] && [ "$v" != "$TARGET_CHAIN_ID" ]; then die "EXPECTED_CHAIN_ID variable must be empty or $TARGET_CHAIN_ID for Base Sepolia (got $v)."; fi
  v="$(val ADMIN_WALLETS)"
  if [ -n "$v" ]; then
    local w; IFS=',' read -ra _ws <<< "$v"
    for w in "${_ws[@]}"; do w="${w//[[:space:]]/}"; address_ok "$w" || die "ADMIN_WALLETS must be comma-separated 0x addresses."; done
  fi
  v="$(val BASE_SEPOLIA_RPC_URL_FALLBACKS)"
  if [ -n "$v" ]; then
    local u; IFS=',' read -ra _us <<< "$v"
    for u in "${_us[@]}"; do u="${u//[[:space:]]/}"; [[ "$u" == https://* ]] || die "BASE_SEPOLIA_RPC_URL_FALLBACKS entries must be https:// URLs (value not shown)."; done
  fi
}

# Zorunlu + opsiyonel backend env listesi. Opsiyonel olanlar boşsa YAZILMAZ (Fly'daki mevcut değer korunur).
# ETHERSCAN_API_KEY bilerek yoktur (yalnız verify).
cmd_fly_secret_lines() {
  local n
  for n in MONGODB_URI REDIS_URL JWT_SECRET MASTER_ENCRYPTION_KEY BASE_SEPOLIA_RPC_URL ESCROW USDT USDC DEPLOY_BLOCK FRONTEND_DOMAIN; do
    [ -n "$(val "$n")" ] || die "$n is required for Fly secrets."
  done
  check_frontend_domain
  printf '%s=%s\n' NODE_ENV production
  printf '%s=%s\n' MONGODB_URI "$MONGODB_URI"
  printf '%s=%s\n' REDIS_URL "$REDIS_URL"
  printf '%s=%s\n' JWT_SECRET "$JWT_SECRET"
  printf '%s=%s\n' JWT_EXPIRES_IN 15m
  printf '%s=%s\n' PII_TOKEN_EXPIRES_IN 15m
  printf '%s=%s\n' KMS_PROVIDER env
  printf '%s=%s\n' ALLOW_ENV_KMS_ON_TESTNET yes
  printf '%s=%s\n' MASTER_ENCRYPTION_KEY "$MASTER_ENCRYPTION_KEY"
  printf '%s=%s\n' EXPECTED_CHAIN_ID "$TARGET_CHAIN_ID"
  printf '%s=%s\n' BASE_RPC_URL "$BASE_SEPOLIA_RPC_URL"
  # WS isteğe bağlı: backend WS aboneliği açmaz (services/eventListener.js); boşsa BASE_WS_RPC_URL hiç stage edilmez.
  if [ -n "$(val BASE_SEPOLIA_WS_RPC_URL)" ]; then printf '%s=%s\n' BASE_WS_RPC_URL "$BASE_SEPOLIA_WS_RPC_URL"; fi
  printf '%s=%s\n' ARAF_ESCROW_ADDRESS "$ESCROW"
  printf '%s=%s\n' BASE_SEPOLIA_USDT_ADDRESS "$USDT"
  printf '%s=%s\n' BASE_SEPOLIA_USDC_ADDRESS "$USDC"
  printf '%s=%s\n' ARAF_DEPLOYMENT_BLOCK "$DEPLOY_BLOCK"
  # K4-01: Base Sepolia'da escrow registry bekçisi zorlayıcı (kod varsayılanı warn; yerel geliştirme etkilenmez).
  # Doğrulama: `guard-mode` komutu (canlı /ready). Sıra/ilk kurulum notu: docs/*/DEPLOYMENT_GUIDE.md "İlk kurulum sırası".
  printf '%s=%s\n' ESCROW_REGISTRY_GUARD_MODE enforce
  printf '%s=%s\n' SIWE_DOMAIN "$FRONTEND_DOMAIN"
  printf '%s=%s\n' SIWE_URI "https://$FRONTEND_DOMAIN"
  printf '%s=%s\n' ALLOWED_ORIGINS "https://$FRONTEND_DOMAIN"
  if [ -n "$(val RELAYER_PRIVATE_KEY)" ]; then printf '%s=%s\n' RELAYER_PRIVATE_KEY "$RELAYER_PRIVATE_KEY"; fi
  if [ -n "$(val BASE_SEPOLIA_RPC_URL_FALLBACKS)" ]; then printf '%s=%s\n' BASE_RPC_URL_FALLBACKS "${BASE_SEPOLIA_RPC_URL_FALLBACKS//[[:space:]]/}"; fi
  if [ -n "$(val ADMIN_WALLETS)" ]; then printf '%s=%s\n' ADMIN_WALLETS "${ADMIN_WALLETS//[[:space:]]/}"; fi
  if [ -n "$(val LIVE_POLL_INTERVAL_MS)" ]; then printf '%s=%s\n' LIVE_POLL_INTERVAL_MS "$LIVE_POLL_INTERVAL_MS"; fi
  if [ -n "$(val WORKER_BLOCK_BATCH_SIZE)" ]; then printf '%s=%s\n' WORKER_BLOCK_BATCH_SIZE "$WORKER_BLOCK_BATCH_SIZE"; fi
  if [ -n "$(val WORKER_REPLAY_BATCH_DELAY_MS)" ]; then printf '%s=%s\n' WORKER_REPLAY_BATCH_DELAY_MS "$WORKER_REPLAY_BATCH_DELAY_MS"; fi
  if [ -n "$(val REVENUE_VAULT)" ]; then printf '%s=%s\n' ARAF_REVENUE_VAULT_ADDRESS "$REVENUE_VAULT"; fi
  if [ -n "$(val REWARDS)" ]; then printf '%s=%s\n' ARAF_REWARDS_ADDRESS "$REWARDS"; fi
}

cmd_fly_secrets() {
  [ -n "$(val FLY_APP_NAME)" ] || die "FLY_APP_NAME is required."
  local lines
  lines="$(cmd_fly_secret_lines)"
  printf '%s\n' "$lines" | flyctl secrets import --stage -a "$FLY_APP_NAME" >/dev/null
  echo "Staged Fly secrets: $(printf '%s\n' "$lines" | cut -d= -f1 | paste -sd' ' -)"
  # Bu escrow'a bağlı olmayan eski vault/rewards canlıda kalmasın.
  if [ "$(val REWARDS_UNBOUND)" = "1" ]; then
    # Koşulsuz unset: yalnız "not found" türü hata tolere edilir; başka hatada iş durur (eski değer canlıda kalmasın).
    local k out
    for k in ARAF_REVENUE_VAULT_ADDRESS ARAF_REWARDS_ADDRESS; do
      if out="$(flyctl secrets unset --stage -a "$FLY_APP_NAME" "$k" 2>&1)"; then
        echo "Unset stale Fly secret $k (not bound to this escrow)."
      else
        shopt -s nocasematch
        if [[ "$out" =~ (not[[:space:]]+found|does[[:space:]]+not[[:space:]]+exist|no[[:space:]]+such) ]]; then
          shopt -u nocasematch
          echo "Fly secret $k was not set; nothing to unset."
        else
          shopt -u nocasematch
          die "Could not unset stale Fly secret $k; the old vault/rewards would stay live. Fix Fly access and re-run."
        fi
      fi
    done
  fi
}

cmd_rewards_binding() {
  node "$(dirname "${BASH_SOURCE[0]}")/check-rewards-binding.js"
}

# Bir satır = bir --build-env değeri (NAME=VALUE). VERCEL_TOKEN burada yoktur.
cmd_vercel_build_env() {
  local n
  for n in ESCROW USDT USDC FRONTEND_DOMAIN; do [ -n "$(val "$n")" ] || die "$n is required for Vercel."; done
  echo "VITE_TARGET_CHAIN=base-sepolia"
  echo "VITE_ESCROW_ADDRESS=$ESCROW"
  echo "VITE_USDT_ADDRESS=$USDT"
  echo "VITE_USDC_ADDRESS=$USDC"
  echo "VITE_PUBLIC_URL=https://$FRONTEND_DOMAIN"
  if [ -n "$(val VITE_RPC_URL)" ]; then echo "VITE_RPC_URL=$VITE_RPC_URL"; fi
  # Farcaster / Base mini app (opsiyonel; imza FRONTEND_DOMAIN'e bağlıdır, docs/*/DEPLOY_BASE_SEPOLIA.md)
  if [ -n "$(val VITE_BASE_APP_ID)" ]; then echo "VITE_BASE_APP_ID=$VITE_BASE_APP_ID"; fi
  # Base Builder Code (ERC-8021; public; boşsa yazılmaz → frontend koddaki varsayılanı kullanır)
  if [ -n "$(val VITE_BASE_BUILDER_CODE)" ]; then echo "VITE_BASE_BUILDER_CODE=$VITE_BASE_BUILDER_CODE"; fi
  # WalletConnect / Reown proje kimliği (public; boşsa yazılmaz → frontend WalletConnect'i hiç yüklemez)
  if [ -n "$(val VITE_WALLETCONNECT_PROJECT_ID)" ]; then
    echo "VITE_WALLETCONNECT_PROJECT_ID=$VITE_WALLETCONNECT_PROJECT_ID"
  else
    # stdout --build-env satırlarıdır; uyarı stderr'e (değer yazdırılmaz).
    echo "::warning::VITE_WALLETCONNECT_PROJECT_ID boş: WalletConnect kapalı olacak. GitHub > Settings > Secrets and variables > Actions > Variables sekmesine repository variable olarak ekleyin (secret değil)." >&2
  fi
  if [ -n "$(val FARCASTER_ACCOUNT_ASSOCIATION_HEADER)" ] && [ -n "$(val FARCASTER_ACCOUNT_ASSOCIATION_PAYLOAD)" ] && [ -n "$(val FARCASTER_ACCOUNT_ASSOCIATION_SIGNATURE)" ]; then
    echo "FARCASTER_ACCOUNT_ASSOCIATION_HEADER=$FARCASTER_ACCOUNT_ASSOCIATION_HEADER"
    echo "FARCASTER_ACCOUNT_ASSOCIATION_PAYLOAD=$FARCASTER_ACCOUNT_ASSOCIATION_PAYLOAD"
    echo "FARCASTER_ACCOUNT_ASSOCIATION_SIGNATURE=$FARCASTER_ACCOUNT_ASSOCIATION_SIGNATURE"
  fi
  # Frontend adları: frontend/src/app/envConfig.js (VITE_REVENUE_VAULT_ADDRESS), hooks/useRewardsContract.js (VITE_REWARDS_ADDRESS).
  if [ -n "$(val REVENUE_VAULT)" ]; then echo "VITE_REVENUE_VAULT_ADDRESS=$REVENUE_VAULT"; fi
  if [ -n "$(val REWARDS)" ]; then echo "VITE_REWARDS_ADDRESS=$REWARDS"; fi
  # Bağlı olmayan vault/rewards: proje env'inde eski değer varsa boş build-env ile ezilir.
  if [ "$(val REWARDS_UNBOUND)" = "1" ]; then echo "VITE_REVENUE_VAULT_ADDRESS="; echo "VITE_REWARDS_ADDRESS="; fi
}

cmd_vercel_deploy() {
  [ -n "$(val VERCEL_TOKEN)" ] || die "VERCEL_TOKEN is required."
  local entries args=() e
  entries="$(cmd_vercel_build_env)"
  while IFS= read -r e; do [ -n "$e" ] && args+=(--build-env "$e"); done <<< "$entries"
  # K4-05: token argv'ye girmez; Vercel CLI VERCEL_TOKEN env'ini okur (export: alt süreçlere geçsin).
  # [kaynak: vercel/vercel packages/cli/src/index.ts:352-353 (process.env.VERCEL_TOKEN okunur; denetçi doğruladı)]
  # [kaynak: https://vercel.com/docs/cli/global-options (Token bölümü: env değişkeni --token'a alternatif, CI için önerilir)]
  export VERCEL_TOKEN
  vercel pull --yes --environment=production
  vercel deploy --prod --yes "${args[@]}"
}

# /health 200 olmalı (yoksa deploy başarısız). /ready 503 + "degraded":true ise uyarı; deploy başarılı sayılır.
cmd_health() {
  local base="${HEALTH_BASE_URL:-https://$(val FLY_APP_NAME).fly.dev}"
  local retries="${HEALTH_RETRIES:-12}" delay="${HEALTH_RETRY_DELAY:-10}"
  [ "${HEALTH_INITIAL_SLEEP:-15}" = "0" ] || sleep "${HEALTH_INITIAL_SLEEP:-15}"
  curl --connect-timeout 5 --max-time 15 --fail --show-error --silent --retry "$retries" --retry-delay "$delay" --retry-all-errors "$base/health" >/dev/null \
    || die "Backend /health did not return 200 at $base/health."
  echo "Backend /health OK."
  local tmp code
  tmp="$(mktemp)"
  code="$(curl --connect-timeout 5 --max-time 15 --silent --show-error --output "$tmp" --write-out '%{http_code}' "$base/ready" || true)"
  if [ "$code" = "200" ]; then
    echo "Backend /ready OK."
  elif [ "$code" = "503" ] && grep -Eq '"degraded"[[:space:]]*:[[:space:]]*true' "$tmp"; then
    echo "::warning::Backend is up in DEGRADED mode (/ready 503 degraded:true; e.g. RPC unreachable). Check RPC secrets and Fly logs."
  else
    echo "::warning::Backend /ready returned HTTP ${code:-n/a} (not ready yet or not degraded-aware). /health is OK, deploy counted as successful."
  fi
  rm -f "$tmp"
}

# K4-01: Deploy edilmiş backend'in registry bekçisi modu "enforce" ve kaydı env ile uyumlu (ok=true) olmalı. /ready kimliksiz
# görünümde `escrowRegistry.{mode,ok}` gövdede her durum kodunda (200/503) bulunur; karar yalnız bu iki alandan verilir.
# GUARD_MODE_ONLY=1: yalnız mode (rotasyon öncesi enforce + escrow_mismatch 503'ü beklenen durumdur).
# Mod okunamıyorsa (erişilemez, JSON değil, alan yok) doğrulanamadığı için de hata. Gizli değer okunmaz/basılmaz.
cmd_guard_mode() {
  local base="${HEALTH_BASE_URL:-https://$(val FLY_APP_NAME).fly.dev}"
  local retries="${HEALTH_RETRIES:-12}" delay="${HEALTH_RETRY_DELAY:-10}"
  local mode_only="${GUARD_MODE_ONLY:-0}"
  local tmp mode="" ok="" i=0 code=""
  tmp="$(mktemp)"
  # Rolling deploy'da eski makine warn/off dönebilir: koşul sağlanınca çık, aksi halde HEALTH_RETRIES bitene kadar dene.
  while :; do
    code="$(curl --connect-timeout 5 --max-time 15 --silent --output "$tmp" --write-out '%{http_code}' "$base/ready" || true)"
    # Yalnız üst düzey escrowRegistry.mode / .ok; JSON değilse ya da alan yoksa boş.
    mode="" ok=""
    read -r mode ok <<< "$(node -e 'let b="";process.stdin.on("data",d=>b+=d).on("end",()=>{try{const r=JSON.parse(b).escrowRegistry;const m=r?.mode;if(typeof m==="string")process.stdout.write(m.slice(0,16).replace(/[^a-z]/gi,"")+" "+(r.ok===true))}catch{}})' < "$tmp" || true)" || true
    if [ "$mode" = "enforce" ] && { [ "$mode_only" = "1" ] || [ "$ok" = "true" ]; }; then break; fi
    [ "$i" -lt "$retries" ] || break
    i=$((i + 1)); sleep "$delay"
  done
  rm -f "$tmp"
  [ -n "$mode" ] || die "Could not read escrowRegistry.mode from $base/ready (HTTP ${code:-n/a}); cannot verify ESCROW_REGISTRY_GUARD_MODE=enforce."
  [ "$mode" = "enforce" ] || die "ESCROW_REGISTRY_GUARD_MODE must be enforce on Base Sepolia, but the live backend reports '$mode'. Re-run deploy-runtime-base-sepolia (it stages enforce) and check the Fly secrets."
  if [ "$mode_only" = "1" ]; then echo "Escrow registry guard mode: enforce (verified via /ready)."; return 0; fi
  [ "$ok" = "true" ] || die "escrow registry mismatch: /ready escrowRegistry.ok is not true; check ARAF_ESCROW_ADDRESS and chain vs Mongo escrow_registry (state/address/chain; run Escrow Registry Adopt with dry_run=true)"
  echo "Escrow registry guard mode: enforce, ok: true (verified via /ready)."
}

case "${1:-}" in
  validate) cmd_validate ;;
  validate-optional) cmd_validate_optional; echo "Optional runtime env validated." ;;
  fly-secrets) cmd_fly_secrets ;;
  fly-secret-lines) cmd_fly_secret_lines ;;
  vercel-build-env) cmd_vercel_build_env ;;
  vercel-deploy) cmd_vercel_deploy ;;
  health) cmd_health ;;
  guard-mode) cmd_guard_mode ;;
  rewards-binding) cmd_rewards_binding ;;
  *) die "usage: $0 validate|fly-secrets|vercel-deploy|health|guard-mode" ;;
esac
