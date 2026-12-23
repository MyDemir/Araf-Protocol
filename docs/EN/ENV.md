Türkçe: [../TR/ENV.md](../TR/ENV.md)

# Araf Protocol: Environment Variables (env) Reference

> This document is derived from the code (re-verified against the main branch; last verified: 2026-12-23). At least one usage site of every variable was opened and read.
> No real values or secrets are written here; only format examples are given. Anything that could not be confirmed is marked "not verified".
> Sources: `contracts/hardhat.config.js`, `contracts/scripts/*`, `backend/scripts/**`, `frontend/src/**`,
> `.github/workflows/{ci,deploy-base-sepolia,deploy-runtime-base-sepolia,escrow-registry-adopt,rotate-escrow,scope-escrow-mirrors}.yml`, `docs/EN/DEPLOY_BASE_SEPOLIA.md`, `backend/fly.toml`, `backend/Dockerfile`, `frontend/vercel.json`, `*/.env.example`,
> `docs/TR/DEPLOYMENT_GUIDE.md`, `docs/TR/MAINNET_READINESS_CHECKLIST.md`.

## Contents
1. [Read this first](#1-read-this-first)
2. [Contracts](#2-contracts-contractsenv)
3. [Backend](#3-backend-backendenv--fly-secrets)
4. [Frontend](#4-frontend-frontendenv--vercel-build-env)
5. [Is it secret? (🔒)](#5-is-it-secret-)
6. [Legacy / unused / aliases](#6-legacy--unused--aliases)
7. [What the workflow sets automatically](#7-what-the-workflow-sets-automatically)
8. [GitHub secrets and variables (Base Sepolia)](#8-github-secrets-and-variables-base-sepolia)
9. [Runtime settings (admin panel)](#9-runtime-settings-admin-panel)

---

## 1. Read this first

Variables are entered in 4 places:

| Where | What for | How |
|---|---|---|
| **Local development** | `contracts/.env`, `backend/.env`, `frontend/.env` | `npm run init:env` (also runs at the end of `npm run setup`) creates missing `.env` files from `.env.example` and generates `JWT_SECRET`/`MASTER_ENCRYPTION_KEY` for `backend/.env`; it does not touch an existing `.env` (it warns if a placeholder is present, and `--fix-secrets` regenerates them). Manually: `cp .env.example .env`. |
| **GitHub** Secrets and Variables | Single entry point for the Base Sepolia deploy workflows | `gh secret set` / `gh variable set` (`docs/EN/DEPLOY_BASE_SEPOLIA.md`). This is the only place you enter values. |
| **Fly.io** (backend production) | All production variables of the backend | **Written by the workflow** (`flyctl secrets import --stage`, then `flyctl deploy`). `PORT`/`NODE_ENV` are already in `backend/fly.toml [env]`. Values the workflow does not write (e.g. `ORIGIN_SHARED_SECRET`, `READY_INTERNAL_TOKEN`, `SOCIAL_LINK_ALLOWED_HOSTS`) are set by hand with `fly secrets set`. |
| **Vercel** (frontend build) | `VITE_*` | **The workflow supplies the `VITE_*` values** (`vercel deploy --build-env ...`; only with `deploy_frontend=true`). Vercel Git auto deploy is off. Only the runtime value (`ORIGIN_SHARED_SECRET`) is entered by hand in the project env. |

Abbreviations: `C/.env` = `contracts/.env` · `B/.env` = `backend/.env` · `F/.env` = `frontend/.env` · `GH` = GitHub secret/variable ·
`Fly` = Fly secret (written by the workflow) · `Vercel` = Vercel build-env (supplied by the workflow) · `terminal` = set temporarily on the command line.
The "Where to set" column in the tables shows the **target location** for Base Sepolia/Mainnet; on Sepolia the workflow writes the `Fly`/`Vercel` values (see 7).

> **What you have to enter by hand for the Base Sepolia demo**: the full list, formats and behaviour are in [8. GitHub secrets and variables](#8-github-secrets-and-variables-base-sepolia). Deploy steps: [DEPLOY_BASE_SEPOLIA.md](./DEPLOY_BASE_SEPOLIA.md).
>
> Total: **12 required entries** (7 secrets + 5 variables), **15** with the frontend. In addition `ORIGIN_SHARED_SECRET` (optional) is entered by hand in two places: a Fly secret and the Vercel project env (see 3.1). Nothing is entered by hand for `contracts/.env`.
> The Fly app and the Vercel project must be created once ([One-time setup](./DEPLOY_BASE_SEPOLIA.md#one-time-setup)).

---

## 2. Contracts (`contracts/.env`)

Hardhat loads `contracts/.env`. The network is selected with `--network <hardhat|localhost|base-sepolia|base>`, not with env.
Variables in this package do not go to Fly/Vercel; the workflow passes them only to the deploy step's environment without writing `contracts/.env` (`deploy-base-sepolia.yml` 'Deploy contracts to Base Sepolia' step, see 7.3). **53 variables are read** (`NODE_PATH` included; + those that exist only in the example/docs: see 6).

Columns: L = Local, S = Base Sepolia, M = Mainnet. "Required": always / for the relevant job / optional (default).

### 2.1 Network and signer

| Variable | What it does | Required? | L | S | M | Where | Used at |
|---|---|---|---|---|---|---|---|
| `BASE_SEPOLIA_RPC_URL` | Base Sepolia RPC URL | With `--network base-sepolia`; errors if missing | not needed | `https://…alchemy…/v2/KEY` | not needed | C/.env | `hardhat.config.js` |
| `BASE_RPC_URL` | Base Mainnet RPC URL | With `--network base`; errors if missing | not needed | not needed | `https://…/v2/KEY` | C/.env | `hardhat.config.js` |
| 🔒 `DEPLOYER_PRIVATE_KEY` | Private key of the signing wallet on public networks | On public networks (if missing, the account list is empty) | not needed | `0x…64 hex` | `0x…64 hex` | C/.env | `hardhat.config.js` |
| 🔒 `ETHERSCAN_API_KEY` | Etherscan V2 API key (etherscan.io account; valid for all chains incl. Base). Replaces `BASESCAN_API_KEY` | Optional (`""`) | not needed | optional | optional | C/.env | `hardhat.config.js` (`etherscan.apiKey`) |
| 🔒 `BASESCAN_API_KEY` | **Legacy**; read only as a fallback when `ETHERSCAN_API_KEY` is empty. A basescan.org V1 key no longer verifies anything | Optional (`""`) | not needed | avoid | avoid | C/.env | `hardhat.config.js` |
| `VERIFY_AFTER_DEPLOY` | `true` = `deploy.js` waits 5 confirmations then runs `verify.js` logic; failure only warns | Optional (`false`) | ignored | optional | optional | terminal | `deploy.js` |
| `VERIFY_DRY_RUN` | `true` = `verify.js` prints the plan without network calls | Optional (`false`) | optional | optional | optional | terminal | `verify.js` |
| `VERIFY_RETRIES` / `VERIFY_RETRY_DELAY_MS` | Retries (default 5) / delay (default 20000 ms) when the explorer has not indexed the bytecode yet | Optional | optional | optional | optional | terminal | `verify.js` |
| `REPORT_GAS` | Gas report if `true` | Optional (off) | `false` | `false` | `false` | C/.env | `hardhat.config.js` |
| 🔒 `CMC_API_KEY` | CoinMarketCap key for prices in the gas report | Optional | not needed | not needed | not needed | C/.env | `hardhat.config.js` |
| `ARAF_SOLCJS_PATH` | Path to `soljson.js` in environments where the native compiler cannot be downloaded | Optional (no effect) | rarely | rarely | rarely | C/.env | `hardhat.config.js` |
| `NODE_PATH` | `hardhat.config.js` reads it, prepends `contracts/node_modules` and writes it back itself; you do not need to set it | Optional (automatic) | not needed | not needed | not needed | (do not set) | `hardhat.config.js` |
| `NODE_ENV` | If `production`, makes deploy token addresses mandatory | Optional | empty | empty | empty | C/.env, terminal | `scripts/deploy.js` |

### 2.2 Escrow deploy (`scripts/deploy.js`)

| Variable | What it does | Required? | L | S | M | Where | Used at |
|---|---|---|---|---|---|---|---|
| `CONFIRM_PUBLIC_DEPLOY` | Confirmation for deploying to a public chain (must be `yes`) | Required on public networks | not needed | `yes` | `yes` | C/.env, terminal | `deploy.js` |
| `TREASURY_ADDRESS` | Protocol treasury (escrow constructor argument); `deployRewards.js` also needs it when it has to deploy a new escrow locally | Every deploy | `0x…40 hex` | `0x…40 hex` | Gnosis Safe | C/.env | `deploy.js` |
| `FINAL_OWNER_ADDRESS` | Ownership transfer at the end of deploy; the rewards owner defaults to the deployer | Public/custom: required and different from treasury; local: defaults to treasury | optional | required | required | C/.env | `deploy.js` |
| `BASE_SEPOLIA_USDT_ADDRESS` / `_USDC_` | Sepolia token addresses | Required for a 84532 deploy (`MAINNET_*` is rejected) | not needed | `0x…40 hex` | not needed | C/.env | `deploy.js` |
| `BASE_MAINNET_USDT_ADDRESS` / `_USDC_` | Mainnet token addresses | Required for a 8453 deploy | not needed | not needed | `0x…40 hex` | C/.env | `deploy.js` |
| `USE_EXTERNAL_TOKEN_ADDRESSES` | If `true`, uses external tokens instead of mocks on local/custom | Optional (`false`) | `false` | not needed | not needed | C/.env | `deploy.js` |
| `EXTERNAL_USDT_ADDRESS` / `_USDC_` | External token addresses in the case above (non-Base chain) | `USE_EXTERNAL…=true` and not a Base chain | optional | not needed | not needed | C/.env | `deploy.js` |
| `CODESPACE_NAME` | Codespaces name; rewrites `VITE_API_URL` in `frontend/.env` | Optional; local only | automatic | not needed | not needed | Codespaces environment | `deploy.js` |
| `TEST_TOKEN_SYMBOL` / `TEST_TOKEN_NAME` | Token symbol/name for `deployTestToken.js` (defaults `tUSDT` / `Test Tether USD`) | Optional | not needed | optional | not needed | C/.env, terminal | `deployTestToken.js` |
| `CONFIRM_TEST_TOKEN_DEPLOY` | Confirmation (`yes`) for test token deploy on a public (84532) network; only 84532/31337 work | Required on Sepolia | not needed | `yes` | forbidden (errors on 8453) | C/.env, terminal | `deployTestToken.js` |
| `ARAF_DEPLOYMENTS_DIR` | Deploy manifest directory (default `contracts/deployments`); `deploy.js` and `deployRewards.js` use the same one | Optional | optional | optional | optional | terminal | `deploy.js`, `deployRewards.js` |
| `DEPLOY_CONFIRMATIONS` | Number of confirmations awaited after deploy (1 on hardhat/localhost) | Optional (`2`) | `1` | optional | optional | terminal | `lib/waitForCode.js` |
| `SKIP_FRONTEND_ENV_WRITE` | If `true`, a local deploy does not write addresses to `frontend/.env` | Optional; local only | optional | not needed | not needed | terminal | `deploy.js` |

### 2.3 Rewards deploy / operations (`deployRewards.js`, `rewardsOps.js`, `smokeRewards.js`, `gasBaseline.js`)

| Variable | What it does | Required? | L | S | M | Where | Used at |
|---|---|---|---|---|---|---|---|
| `ARAF_ESCROW_ADDRESS` | Existing escrow address | Required on public; on local, deploys a fresh escrow if missing | optional | `0x…40 hex` | `0x…40 hex` | C/.env | `deployRewards.js`, `rewardsOps.js` |
| `FINAL_TREASURY_ADDRESS` | Final treasury for rewards | Required on public; local defaults to the deployer | optional | required | required | C/.env | `deployRewards.js` |
| `CONFIRM_FRESH_ESCROW_DEPLOY` | Only changes the error message; does NOT deploy a new escrow on public | Optional | not needed | not needed | not needed | terminal | `deployRewards.js` |
| `CONFIRM_OVERWRITE_REWARDS_MANIFEST` | `yes` to overwrite the critical addresses of an existing `<network>-rewards.json` | Only when overwriting | not needed | when needed | when needed | terminal | `deployRewards.js` |
| `ARAF_REVENUE_VAULT_ADDRESS` | Revenue vault address (env first, then manifest) | For `configure`/`verify`/`switch` jobs | optional | from manifest | from manifest | C/.env | `rewardsOps.js` |
| `ARAF_REWARDS_ADDRESS` | Rewards contract address (env first, then manifest) | Same | optional | from manifest | from manifest | C/.env | `rewardsOps.js` |
| `USDT_ADDRESS` / `USDC_ADDRESS` | Token address in rewards jobs (env first, then manifest) | Same | optional | from manifest | from manifest | C/.env | `rewardsOps.js` |
| `REWARDS_OP` | `configure`/`verify`/`switch-treasury`; if empty, derived from the npm script name | Optional | not needed | optional | optional | terminal | `rewardsOps.js` |
| `CONFIRM_TREASURY_SWITCH` | `true` to switch the treasury to the vault | Only `switch-treasury` | not needed | when needed | when needed | terminal | `rewardsOps.js` |
| `EXPECTED_CURRENT_TREASURY_ADDRESS` | Current treasury address for `switch-treasury` | Only `switch-treasury` | not needed | when needed | when needed | terminal | `rewardsOps.js` |
| `EXPECT_ESCROW_TREASURY_ADDRESS` | Extra `escrow.treasury()` check in `verify` | Optional | not needed | optional | optional | terminal | `rewardsOps.js` |
| `ALLOW_NON_4000_REWARD_BPS` | If `true`, deliberately skips the rewardBps≠4000 check | Optional (off) | not needed | not needed | not needed | terminal | `rewardsOps.js` |
| `CONFIRM_SWITCH_TREASURY_TO_VAULT` | Old flag: if set during `configure`, the operation is rejected | Do not use | not needed | not needed | not needed | (not in example) | `rewardsOps.js` |
| `CONFIRM_PUBLIC_SMOKE` | Confirmation (`yes`) for the smoke test on a public network | For smoke on public | not needed | `yes` | `yes` | terminal | `smokeRewards.js` |
| `GAS_BASELINE_OUT` | JSON output path for the gas table | Optional | optional | not needed | not needed | terminal | `gasBaseline.js` |
| `CONFIRM_REDEPLOY_REWARDS` | Must be `YES` (upper case) for any tx to be sent when an existing rewards setup is found (manifest, `EXISTING_*`, or rewards bound to the vault); otherwise nothing is sent | Only when a setup exists | not needed | when needed | when needed | terminal | `deployRewards.js` |
| `EXISTING_REVENUE_VAULT_ADDRESS` / `EXISTING_REWARDS_ADDRESS` | Known existing vault/rewards address for the lock check above (the lock trips if the vault's `rewards()` is set or the address has code) | Optional | optional | optional | optional | terminal | `deployRewards.js` |
| `SKIP_ABI_EXPORT` | If `true`, ABI export is skipped at the end of the rewards deploy | Optional | optional | not needed | not needed | terminal | `deployRewards.js` |

> `verify:rewards`, `configure:rewards` and `switch:rewards:treasury` run the same `rewardsOps.js`; the operation is picked from the npm script name, so call them with `npm run` (or set `REWARDS_OP`).

---

## 3. Backend (`backend/.env` / Fly secrets)

`app.js` and the migration scripts load `backend/.env` via `dotenv`. In production (`NODE_ENV=production`, `fly.toml`)
values come from Fly secrets; on Sepolia the workflow writes them (see 7.1). **106 names are read** (80 read directly via `process.env`/helpers + runtime-setting keys + token address names; the runtime-setting keys are also listed in the last section). No backend variable is exposed to the frontend as `VITE_*`.

Shared reading: L = Local, S = Base Sepolia (still runs with `NODE_ENV=production` on Fly), M = Mainnet.
"In prod" = required when `NODE_ENV=production` (otherwise the process exits or `/ready` returns 503).

Optional integer variables use a strict parser: a non-positive, non-integer or empty value silently falls back to the default.

### 3.1 Server / Network

| Variable | What it does | Required? | L | S | M | Where | Used at |
|---|---|---|---|---|---|---|---|
| `NODE_ENV` | `production` enables all fail-fast rules | Optional (`development`); fixed to `production` on Fly | `development` | `production` | `production` | B/.env; Fly: `fly.toml [env]` | `app.js`, `fly.toml` |
| `PORT` | HTTP listen port | Optional (`4000`) | `4000` | `4000` | `4000` | B/.env; Fly: `fly.toml [env]` | `app.js`, `fly.toml` |
| `LOG_DIR` | Log directory (file `araf.log`); 25 MB × 5 rotation | Optional (`backend/logs`) | empty | empty | empty | B/.env, Fly | `utils/logger.js` |
| 🔒 `ORIGIN_SHARED_SECRET` | Shared secret. If set and the request carries the same secret in the `x-araf-origin-secret` header (constant-time compare), a valid `x-real-ip` is taken as the real client IP (rate-limit key, audit). On mismatch or absence `req.ip` (an infrastructure address) is used; the request is not rejected and the secret/header/IP are not logged. The header is added by the `request.headers` transform of the `routes` entry in `frontend/vercel.json` (value `$ORIGIN_SHARED_SECRET`, read from the Vercel project env; the same value must also be set in the Vercel Production env, see DEPLOYMENT_GUIDE). **Unverified**: that Vercel applies the transform and expands the env var has not yet been tested on a live deployment **The workflow does not write it; enter the same value by hand in two places**: `fly secrets set ORIGIN_SHARED_SECRET="<value>" -a <FLY_APP_NAME>` and Vercel → Settings → Environment Variables (Production), then redeploy. Generate with `openssl rand -hex 32` | Optional (if empty, `x-real-ip` is not trusted) | empty | long random | long random | B/.env, Fly | `utils/clientIp.js` |

### 3.2 Database and Redis

| Variable | What it does | Required? | L | S | M | Where | Used at |
|---|---|---|---|---|---|---|---|
| `MONGODB_URI` | MongoDB connection URL | Always (`connectDB` errors if missing) | `mongodb://127.0.0.1:27017/araf_protocol` | `mongodb+srv://…` | `mongodb+srv://…` | B/.env, Fly | `config/db.js`, `health.js` |
| `MONGO_MAX_POOL_SIZE` | Mongo connection pool cap (1-1000) | Optional | 100 | empty (100) | empty (100); machines × value must stay under the Atlas limit | B/.env, Fly | `config/db.js` |
| `MONGO_SOCKET_TIMEOUT_MS` | Mongo socket timeout in ms (1000-600000) | Optional | 20000 | empty (20000) | empty (20000) | B/.env, Fly | `config/db.js` |
| `MONGO_DISCONNECT_GRACE_MS` | Reconnect grace in ms (0-120000) before `exit(1)` after a disconnect | Optional | 10000 | empty (10000) | empty (10000) | B/.env, Fly | `config/db.js` |
| 🔒 `REDIS_URL` | Redis connection URL (may contain a password) | In prod; in dev `redis://127.0.0.1:6379` | `redis://127.0.0.1:6379` | `rediss://…` | `rediss://…` | B/.env, Fly | `config/redis.js` |
| `REDIS_TLS` | If `true`, TLS even with `redis://` | Optional; TLS is mandatory in prod (`rediss://` or this) | empty | `rediss://` is enough | `rediss://` is enough | B/.env, Fly | `config/redis.js` |
| `REDIS_TLS_SKIP_VERIFY` | Disables certificate verification for a self-signed dev Redis | Optional (`false`); if `true` in prod the backend will not start | `false` | never | never | B/.env | `config/redis.js` |
| `REDIS_READY_WAIT_MS` | Redis readiness wait time (ms) | Optional (`5000`) | empty | empty | empty | B/.env, Fly | `config/redis.js` |
| `REDIS_CONNECT_TIMEOUT_MS` | Redis TCP connect timeout (ms) | Optional (`10000`) | empty | empty | empty | B/.env, Fly | `config/redis.js` |

### 3.3 Identity / SIWE / JWT / CORS

| Variable | What it does | Required? | L | S | M | Where | Used at |
|---|---|---|---|---|---|---|---|
| 🔒 `JWT_SECRET` | JWT signing secret (≥64 characters, entropy ≥3.5, placeholders rejected) | **Always** (throws when the module loads) | `crypto.randomBytes(64)` hex | same method | same method | B/.env, Fly | `services/siwe.js` |
| `JWT_EXPIRES_IN` | Auth JWT lifetime. The cookie `maxAge` is a fixed 15 min | Optional (`15m`) | `15m` | `15m` | `15m` | B/.env, Fly | `siwe.js` |
| `PII_TOKEN_EXPIRES_IN` | Trade-scoped PII token lifetime. **Capped at 15 min** (the constant `PII_EXPIRES_MAX_MS` in code, not an env var); a value above 15 min, 0, or invalid silently falls back to `15m` | Optional (`15m`) | `15m` | `15m` | `15m` | B/.env, Fly | `siwe.js` |
| `JWT_BLACKLIST_TIMEOUT_MS` | Redis blacklist read timeout | Optional (`1500`) | empty | empty | empty | B/.env, Fly | `siwe.js` |
| `JWT_BLACKLIST_FAIL_MODE` | If the blacklist cannot be read: `closed` rejects, `open` lets through | Optional (`closed` in prod, `open` otherwise) | empty | empty | empty | B/.env, Fly | `siwe.js` |
| `REFRESH_ABSOLUTE_TTL_SECS` | Absolute lifetime of a refresh session (s); rotations cannot extend it (the sliding refresh window is a fixed 7 days) | Optional (`2592000`) | empty | empty | empty | B/.env, Fly | `siwe.js` |
| `REFRESH_REUSE_GRACE_MS` | Tolerance for the two-tab race (ms) | Optional (`10000`) | empty | empty | empty | B/.env, Fly | `siwe.js` |
| `REFRESH_LEGACY_SCAN` | If `false`, the one-time SCAN for legacy sessions is disabled. Turning it off ~7 days after the deploy that introduced it is recommended | Optional (on) | empty | empty | empty | B/.env, Fly | `siwe.js` |
| `SIWE_DOMAIN` | SIWE domain: host only, no `https://` | In prod (cannot be `localhost`); in dev `localhost` | `localhost` | frontend host (`app.vercel.app`) | real domain | B/.env, Fly | `siwe.js`, `app.js` |
| `SIWE_URI` | SIWE URI: must be `https://`, host must equal `SIWE_DOMAIN` | In prod; in dev `https://<SIWE_DOMAIN>` | empty | `https://app.vercel.app` | `https://app.example.xyz` | B/.env, Fly | `siwe.js`, `health.js` |
| `ALLOWED_ORIGINS` | CORS origin list (comma-separated, no path) | In prod (`*` and localhost-only are forbidden); in dev `http://localhost:5173` | `http://localhost:5173` | `https://app.vercel.app` | `https://app.example.xyz` | B/.env, Fly | `app.js` |

### 3.4 Chain and contract addresses

| Variable | What it does | Required? | L | S | M | Where | Used at |
|---|---|---|---|---|---|---|---|
| 🔒 `BASE_RPC_URL` | Chain RPC URL (the key is in the URL) | In prod (no public fallback) | `https://…/v2/KEY` | Sepolia RPC | Mainnet RPC | B/.env, Fly | `eventListener.js`, `health.js` |
| 🔒 `BASE_RPC_URL_FALLBACKS` | Comma-separated backup RPC URLs (ordered failover on 429/network error; each is chain-verified against `EXPECTED_CHAIN_ID` before first use, unverifiable URLs are never used) | Optional | empty | `https://sepolia.base.org` | 2nd provider URL | B/.env, Fly | `rpcProvider.js` |
| 🔒 `BASE_WS_RPC_URL` | **Not used for live monitoring** (no WS subscriptions are opened; they burn Alchemy CU). Kept for compatibility/readiness reporting only. Optional GitHub secret `BASE_SEPOLIA_WS_RPC_URL`: if set it must be `wss://`; if empty the workflow does not write it to Fly | Optional | empty | empty | empty | B/.env, Fly | `health.js` |
| `EXPECTED_CHAIN_ID` | Expected chain: `8453` Base, `84532` Sepolia. The code accepts any positive integer; the 8453/84532 restriction in production comes from token resolution (`tokenEnv.js`) | In prod; also in dev if `BASE_RPC_URL` is set | `84532` or `31337` | `84532` | `8453` | B/.env, Fly | `expectedChain.js`, `tokenEnv.js` |
| `ALLOW_UNSAFE_CHAIN_ID_BYPASS` | Dev only: skips the chain check when `EXPECTED_CHAIN_ID` is empty | Optional (`false`); no effect in prod | optional | never | never | B/.env | `expectedChain.js` |
| `ARAF_ESCROW_ADDRESS` | ArafEscrow address. The zero address counts as unset | In prod (worker exits if missing); in dev the worker runs "dry-run" | `0x…40 hex` | deploy output | deploy output | B/.env, Fly | `eventListener.js`, `protocolConfig.js` |
| `ARAF_REVENUE_VAULT_ADDRESS` | Rewards mirror: for vault events | Optional (if missing, the mirror is not tracked) | empty | `0x…40 hex` | `0x…40 hex` | B/.env, Fly | `eventListener.js` |
| `ARAF_REWARDS_ADDRESS` | Rewards contract; also enables `rewardOutcomeRecorder` | Optional (if missing, mirror/recorder are inactive) | empty | `0x…40 hex` | `0x…40 hex` | B/.env, Fly | `eventListener.js`, `jobs/rewardOutcomeRecorder.js` |

### 3.5 Tokens

Selection depends on `EXPECTED_CHAIN_ID` (`services/tokenEnv.js`): 8453 → `BASE_MAINNET_*`, 84532 → `BASE_SEPOLIA_*`.

| Variable | What it does | Required? | L | S | M | Where | Used at |
|---|---|---|---|---|---|---|---|
| `BASE_MAINNET_USDT_ADDRESS` / `_USDC_` | Mainnet token addresses (canonical) | In prod when 8453 and `ARAF_TRACKED_TOKENS` is missing; zero address is not accepted | optional | not needed | `0x…40 hex` | B/.env, Fly | `tokenEnv.js` |
| `BASE_SEPOLIA_USDT_ADDRESS` / `_USDC_` | Sepolia token addresses (canonical) | In prod when 84532 and `ARAF_TRACKED_TOKENS` is missing | optional | `0x…40 hex` | not needed | B/.env, Fly | `tokenEnv.js` |
| `ARAF_TRACKED_TOKENS` | List of tokens to track (comma-separated); if given, takes precedence over the pairs | Optional | empty | empty | empty | B/.env, Fly | `tokenEnv.js` |
| `MAINNET_USDT_ADDRESS` / `_USDC_` | Legacy alias (8453 only); errors on 84532 in prod | Not recommended | empty | **do not use** | empty | (see 6) | `tokenEnv.js` |
| `USDT_ADDRESS` / `USDC_ADDRESS` | Legacy fallback; only outside prod (logs a warning) | Not recommended | empty | **do not use** | **do not use** | (see 6) | `tokenEnv.js` |

### 3.6 Encryption / KMS

In prod `KMS_PROVIDER=env` is **rejected**; the only exception is a narrow testnet rule: `NODE_ENV=production` + `EXPECTED_CHAIN_ID=84532` + `ALLOW_ENV_KMS_ON_TESTNET=yes` (`encryption.js`, see 3.12). Mainnet requires `aws`/`vault`. A KMS self-test runs at startup (`app.js`, `encryption.js`).

| Variable | What it does | Required? | L | S | M | Where | Used at |
|---|---|---|---|---|---|---|---|
| `KMS_PROVIDER` | `env` / `aws` / `vault` | In prod `aws`/`vault`; `env` under the testnet exception; default `env` | `env` | `env` (written by the workflow) | `aws` | B/.env; Sepolia: Fly (workflow) | `encryption.js` |
| 🔒 `MASTER_ENCRYPTION_KEY` | Master encryption key (64 hex; first 64 characters) | When `KMS_PROVIDER=env`: dev and the testnet exception | `randomBytes(32)` hex | GH secret → Fly (workflow) | **do not set** | B/.env; GH secret | `encryption.js` |
| 🔒 `AWS_ENCRYPTED_DATA_KEY` | Data key encrypted with AWS KMS (base64 CiphertextBlob) | When `KMS_PROVIDER=aws` | not needed | not needed | base64 | Fly | `encryption.js` |
| `ALLOW_ENV_KMS_ON_TESTNET` | Flag (`yes`) that allows `KMS_PROVIDER=env` in prod on Base Sepolia only; has no effect on mainnet and causes an error | Optional; only with `NODE_ENV=production` + `EXPECTED_CHAIN_ID=84532` | not needed | `yes` (written by the workflow) | **never** | Fly (workflow: `.github/scripts/stage-runtime-env.sh`) | `encryption.js` |
| `AWS_REGION` | AWS region | Optional (`eu-west-1`) | empty | not written by the workflow | `eu-west-1` | Fly | `encryption.js` |
| `VAULT_ADDR` | Vault address | When `KMS_PROVIDER=vault` | not needed | not needed | `https://vault…:8200` | Fly | `encryption.js` |
| 🔒 `VAULT_TOKEN` | Vault access token | When `KMS_PROVIDER=vault` | not needed | not needed | token | Fly | `encryption.js` |
| `VAULT_KEY_NAME` | Transit key name | Optional (`araf-master-key`) | not needed | not needed | empty | Fly | `encryption.js` |
| 🔒 `VAULT_ENCRYPTED_DATA_KEY` | Fixed wrapped data key (`vault:v1:…`) | When `KMS_PROVIDER=vault` (fail-closed if missing) | not needed | not needed | `vault:v1:…` | Fly | `encryption.js` |

### 3.7 Worker / event listener / health

| Variable | What it does | Required? | L | S | M | Where | Used at |
|---|---|---|---|---|---|---|---|
| `ARAF_DEPLOYMENT_BLOCK` | Replay start block on first startup (takes precedence over `WORKER_START_BLOCK`) | In prod, if there is no checkpoint in Redis | empty (starts from 0) | deploy block | deploy block | B/.env, Fly | `eventListener.js`, `health.js` |
| `WORKER_START_BLOCK` | Alternative to the above | Same (one of the two) | empty | alternative | alternative | B/.env, Fly | `eventListener.js` |
| `WORKER_DISABLED` | If `true`, the worker never starts (API only) | Optional (`false`) | empty | empty | empty | B/.env, Fly | `eventListener.js` |
| `WORKER_FINALITY_DEPTH` | Block depth for the safe checkpoint | Optional (`6` in prod, `1` otherwise) | empty | empty | empty | B/.env, Fly | `eventListener.js` |
| `WORKER_BLOCK_BATCH_SIZE` | Block range per `eth_getLogs` for replay AND live ticks. **Alchemy free plan: set `10`** | Optional (`1000`) | empty | `10` (free plan) | `10` (free plan) | B/.env, Fly | `eventListener.js` |
| `LIVE_POLL_INTERVAL_MS` | Live polling period (timer, NOT per block). Each tick = 1x `eth_blockNumber` + 1x `eth_getLogs`. The value is clamped to the runtime-setting range (5000-300000); the admin value takes precedence over env | Optional (`15000`; keep ≤ 30000 so the block watchdog stays quiet) | empty | `15000` | `15000` | B/.env, Fly | `eventListener.js`, `config/runtimeSettingDefs.js` |
| `WORKER_REPLAY_BATCH_DELAY_MS` | Pause between replay / catch-up batches (per-second CU cap; with 10-block batches ≈ 4 getLogs/s ≈ 300 CU/s) | Optional (`250`) | empty | empty | empty | B/.env, Fly | `eventListener.js` |
| `WORKER_CHECKPOINT_INTERVAL_BLOCKS` | Checkpoint interval (blocks) | Optional (`50`) | empty | empty | empty | B/.env, Fly | `eventListener.js` |
| `WORKER_REPLAY_BACKOFF_BASE_MS` / `_MAX_MS` | Floor/ceiling of the replay error backoff | Optional (`5000` / `300000`) | empty | empty | empty | B/.env, Fly | `eventListener.js` |
| `WORKER_BLOCK_STALE_MS` | If no new block for this many ms, reconnect; if still none, the process exits | Optional (`75000`) | empty | empty | empty | B/.env, Fly | `eventListener.js` |
| `WORKER_WATCHDOG_INTERVAL_MS` | Watchdog check interval | Optional (`15000`) | empty | empty | empty | B/.env, Fly | `eventListener.js` |
| `WORKER_LIVENESS_STALE_MS` | `/health` 503 "stale" threshold | Optional (`BLOCK_STALE*2+30000`) | empty | empty | empty | B/.env, Fly | `eventListener.js` |
| `WORKER_MAX_LAG_BLOCKS` | Maximum block lag for `/ready` | Optional (`25`) | empty | empty | empty | B/.env, Fly | `health.js` |
| 🔒 `READY_INTERNAL_TOKEN` | `x-internal-token` value for the full `/ready` body | Optional (feature is off if missing) | empty | long random | long random | B/.env, Fly | `health.js` |
| `READY_CACHE_TTL_MS` | `/ready` cache duration (clamped to 5000-10000) | Optional (`7000`) | empty | empty | empty | B/.env, Fly | `health.js` |

### 3.7.1 RPC budget (Alchemy free plan) and recommended profile

- Live monitoring is timer-driven HTTP polling (`eth_blockNumber` + one `eth_getLogs` for all watched contracts). **No WebSocket subscription is ever opened**, even if `BASE_WS_RPC_URL` is set, because Alchemy WS subscriptions also burn CU. All HTTP users (worker, protocol config, on-chain trade state, jobs) share one provider with a static network: chain ID is verified once, not on every call.
- On 429 / "compute units" / "capacity" / block-range errors the worker backs off (interval x2 + jitter, max 5 min; monthly-capacity message: 30 min), never advances past the unread range, logs one warning per backoff window and one info on recovery. `/ready` reports `rpc_rate_limited` in `degradedReasons`.
- Free plan: `eth_getLogs` is limited to a **10-block range** -> set `WORKER_BLOCK_BATCH_SIZE=10`. A range error is logged with "WORKER_BLOCK_BATCH_SIZE'ı düşür".
- The free quota (~30M CU/month) is shared by **all apps in the same Alchemy account**. If testnet and mainnet use the same account the quota is split in two.
- Failover note: a backup RPC that lags behind the primary only adds latency (events are read later); fork/reorg differences are covered by `WORKER_FINALITY_DEPTH` (the safe checkpoint only advances past finalized blocks).
- Secrets: RPC URLs (API keys) are masked in every log/error (`/v2/[REDACTED]`).

Monthly CU estimate (`eth_getLogs` ~75 CU + `eth_blockNumber` ~10 CU = ~85 CU per tick, 30 days):

| `LIVE_POLL_INTERVAL_MS` | Ticks / month | CU / month | Fits in 30M? |
|---|---|---|---|
| 2000 (old per-block behaviour ~ same) | 1 296 000 | ~110 M | No |
| 12000 | 216 000 | ~18.4 M | Yes, but only ~1 environment |
| **15000 (default)** | 172 800 | **~14.7 M** | Yes (two environments do not fit) |
| 30000 | 86 400 | ~7.3 M | Yes (two environments fit) |

Recommended free-plan profile: `LIVE_POLL_INTERVAL_MS=15000`, `WORKER_BLOCK_BATCH_SIZE=10`, `WORKER_REPLAY_BATCH_DELAY_MS=250`, `BASE_RPC_URL_FALLBACKS=<2nd free provider>` (for Base Sepolia the public `https://sepolia.base.org` works). Other RPC load is small: `/ready` (cached 5-10 s, ~10 CU per refresh), protocol config refresh (event-driven, ~12 `eth_call`), on-chain trade state (cached 10 s), daily/hourly jobs.


### 3.8 Relayer / rewards

| Variable | What it does | Required? | L | S | M | Where | Used at |
|---|---|---|---|---|---|---|---|
| 🔒 `RELAYER_PRIVATE_KEY` | Separate, low-balance wallet that calls `decayReputation` and `recordTradeOutcomes` | Optional (if missing, the two jobs log and stay inactive) | empty | `0x…64 hex` | `0x…64 hex` | B/.env, Fly | `jobs/reputationDecay.js`, `jobs/rewardOutcomeRecorder.js` |
| `REPUTATION_DECAY_CANDIDATE_LIMIT` | Number of decay candidates | Optional (`250`) | empty | empty | empty | B/.env, Fly | `reputationDecay.js` |
| `REPUTATION_DECAY_TX_LIMIT` | Number of txs per round | Optional (`50`) | empty | empty | empty | B/.env, Fly | `reputationDecay.js` |
| `REWARD_RECORDER_CANDIDATE_LIMIT` | Number of recorder candidates | Optional (`200`) | empty | empty | empty | B/.env, Fly | `rewardOutcomeRecorder.js` |
| `REWARD_RECORDER_BATCH_LIMIT` | Recorder batch size | Optional (`50`) | empty | empty | empty | B/.env, Fly | `rewardOutcomeRecorder.js` |

### 3.9 Admin / observability and identity normalization

| Variable | What it does | Required? | L | S | M | Where | Used at |
|---|---|---|---|---|---|---|---|
| `ADMIN_WALLETS` | Wallets for `/api/admin/*` and `isAdmin` (comma-separated) | Optional but **effectively required in production**: if empty nobody is admin, the admin menu never appears and one warning is logged at startup. Fly: `fly secrets set ADMIN_WALLETS=0x…,0x…` (the deploy workflow writes it only if the GitHub variable is set); restart after changing | your own wallet | `0x…40 hex` | `0x…40 hex` | B/.env, Fly | `utils/adminWallets.js` |
| `SOCIAL_LINK_ALLOWED_HOSTS` | Allowed hostname list for footer social links (comma-separated; exact match or a subdomain after `.`). If set it REPLACES the in-code default list (narrows/changes it); cannot be changed from the admin panel. Links are `https` only, no userinfo/port/IDN/punycode | Optional; if empty the code default (x.com, github.com, warpcast.com, …) | empty | empty | empty | B/.env, Fly | `utils/socialLinks.js` |
| `IDENTITY_NORMALIZATION_GUARD` | `off` / `warn` / `enforce` (mixed numeric id guard) | Optional (`enforce` in prod, `warn` otherwise) | empty | empty | empty | B/.env, Fly | `app.js` |
| `PII_IDENTITY_NORMALIZATION_GUARD` | Separate mode for PII routes | Optional (falls back to the previous variable, then `enforce`) | empty | empty | empty | B/.env, Fly | `routes/pii.js` |
| `IDENTITY_MIGRATION_BATCH_SIZE` | Batch size for `migrate:identity` | Optional (`1000`) | empty | empty | empty | B/.env | `migrations/normalizeIdentityFields.js` |
| `ESCROW_REGISTRY_GUARD_MODE` | Escrow registry guard (mismatch between the on-chain escrow and the configured address): `off` / `warn` / `enforce`. `warn`: log only (once and on change) plus the `escrowRegistry` field in `/ready`; no HTTP status changes. `enforce`: on a mismatch (or an unreadable record, fail-closed) the worker is not started/is stopped, chain-bound scheduled jobs are skipped, escrow-bound routes (orders, trades, pii, receipts, stats, rewards, admin) return `503 ESCROW_MISMATCH` through the `requireFullService` gate; auth, client logs, social links, reference ticker, feedback and `/health` stay open; `/ready` returns 503. User exit transactions go straight to the contract and are not blocked | Optional (prod `enforce`, otherwise `warn`; an invalid value logs a warning and falls back to the default) | empty | `enforce` (workflow writes it) | empty | B/.env, Fly | `services/escrowRegistryGuard.js` |
| `ESCROW_REGISTRY_GUARD_INTERVAL_MS` | Guard check interval (ms; positive integer, otherwise default) | Optional (`60000`) | empty | empty | empty | B/.env, Fly | `app.js` |

### 3.10 Scheduled jobs (ms; positive integers only, otherwise the default; upper limit 2 147 483 647)

All are optional; set in `B/.env` or Fly; used at `app.js` (`_envMs`). The `JOB_LOCK_*` variables are read in `services/jobLock.js` (positive number, otherwise default; no upper bound rule).

| Variable | Default | Note |
|---|---|---|
| `JOB_DLQ_INTERVAL_MS` | `60000` | DLQ monitoring |
| `JOB_REPUTATION_DECAY_DELAY_MS` / `_INTERVAL_MS` | `30000` / `86400000` | |
| `JOB_REWARD_RECORDER_INTERVAL_MS` | `3600000` | |
| `JOB_STATS_SNAPSHOT_DELAY_MS` / `_INTERVAL_MS` | `60000` / `86400000` | |
| `JOB_SENSITIVE_CLEANUP_DELAY_MS` / `_INTERVAL_MS` | `120000` / `1800000` | |
| `JOB_USER_BANK_RISK_CLEANUP_DELAY_MS` / `_INTERVAL_MS` | `150000` / `21600000` | |
| `JOB_ARCHIVE_RETENTION_DELAY_MS` / `_INTERVAL_MS` | `180000` / `1800000` | Archive retention cleanup |
| `JOB_LOCK_TTL_MS` | `120000` | Job lock lifetime when running on multiple machines (renewed every ttl/3) |
| `JOB_LOCK_COMMAND_TIMEOUT_MS` | `5000` | Timeout of a single Redis lock command |
| `JOB_RECONCILIATION_ENABLED` | prod: on (`false` disables); otherwise: off (`true` enables) | `app.js` |
| `JOB_RECONCILIATION_INTERVAL_MS` | `600000` | |
| `USER_BANK_RISK_CLEANUP_CURSOR_BATCH_SIZE` | `200` | `jobs/cleanupUserBankRiskMetadata.js` |

### 3.11 Cache / limits / reference rates (all optional)

| Variable | Default | What it does | Used at |
|---|---|---|---|
| `CONFIG_CACHE_TTL_SECONDS` | `3600` | Protocol config mirror cache | `services/protocolConfig.js` |
| `MARKET_CACHE_TTL_MS` | `10000` (`0` when `NODE_ENV=test`) | `GET /api/orders` response cache; `0` disables | `routes/orders.js` |
| `RATE_LIMIT_TIER_CACHE_TTL_SECONDS` | `120` | Rate limiter tier cache | `middleware/rateLimiter.js` |
| `RUNTIME_SETTINGS_CACHE_TTL_MS` | `15000` (at most `30000`; `0` disables the cache; a non-numeric/negative value falls back to `15000`) | Runtime-settings cache; not changeable from the panel | `services/runtimeSettings.js` |
| `PAYMENT_RAILS_CACHE_TTL_MS` | `15000` (same rules) | Payment-rail enabled/disabled cache; bounds how fast a disable propagates; not changeable from the panel | `services/paymentRails.js` |
| `REFERENCE_TICKER_REFRESH_INTERVAL_MS` | `120000` | Reference rate refresh interval | `app.js` |
| `REFERENCE_TICKER_CRYPTO_TTL_SECONDS` | `120` | Crypto rate cache | `services/referenceTicker.js` |
| `REFERENCE_TICKER_FIAT_TTL_SECONDS` | `21600` | Fiat rate cache | `referenceTicker.js` |
| `REFERENCE_TICKER_LAST_GOOD_TTL_SECONDS` | `604800` | Last-good cache lifetime | `referenceTicker.js` |
| `REFERENCE_TICKER_MAX_STALE_SECONDS` | `86400` | Rows older than this are dropped from last-good too | `referenceTicker.js` |

### 3.12 Testnet exceptions

The only exception is `ALLOW_ENV_KMS_ON_TESTNET` (`encryption.js`). Three conditions must be true **together**: `NODE_ENV=production` + `EXPECTED_CHAIN_ID=84532` +
`ALLOW_ENV_KMS_ON_TESTNET=yes`; then `KMS_PROVIDER=env` + `MASTER_ENCRYPTION_KEY` is accepted in prod. At startup the RPC is verified to really be 84532
(`encryption.js`) and a large warning is logged on every start. On mainnet (8453) startup fails even if set to `yes`. Real PII must not be entered.
The workflow writes this triple itself (see 7.1). Apart from this, all other prod rules apply unchanged to Sepolia: `rediss://`, a real `SIWE_DOMAIN`, `ARAF_DEPLOYMENT_BLOCK`.

---

## 4. Frontend (`frontend/.env` / Vercel build-env)

Vite embeds only `VITE_*` variables into the browser bundle. **17 `VITE_*` variables + 3 `FARCASTER_ACCOUNT_ASSOCIATION_*` variables are read** (+ Vite's built-in `import.meta.env.PROD` / `DEV` values).
Values are fixed **at build time**; on Vercel a change requires a rebuild.

| Variable | What it does | Required? | L | S | M | Where | Used at |
|---|---|---|---|---|---|---|---|
| `VITE_API_URL` | Backend API base (`/api` is appended) | Optional. If empty in dev, `http://localhost:4000/api`; **in prod an absolute URL breaks the build**, leave empty (`/api` → `vercel.json` rewrite) | `http://localhost:4000` | **empty** | **empty** | F/.env (local); do not set on Vercel | `app/apiConfig.js` |
| `VITE_ESCROW_ADDRESS` | Escrow contract address; if zero/empty, contract actions are disabled. Compared with the backend's `deployment.escrowAddress` | Always (otherwise an env error banner) | deploy output | Sepolia escrow | Mainnet escrow | F/.env, Vercel | `App.jsx`, `hooks/useArafContract.js` |
| `VITE_USDT_ADDRESS` | USDT token address | Always | mock USDT | Sepolia USDT | Base USDT | F/.env, Vercel | `App.jsx`, `contexts/profile/RewardsPanel.jsx` |
| `VITE_USDC_ADDRESS` | USDC token address | Always | mock USDC | Sepolia USDC | Base USDC | F/.env, Vercel | `App.jsx`, `RewardsPanel.jsx` |
| `VITE_REVENUE_VAULT_ADDRESS` | Rewards vault address (mirror/read-only) | For the rewards screen; disabled if missing | empty | `0x…40 hex` | `0x…40 hex` | F/.env, Vercel | `app/envConfig.js` (`resolveRevenueVaultAddress`), `hooks/useRewardsContract.js`, `App.jsx` |
| `VITE_REWARDS_ADDRESS` | Rewards contract address | For the rewards screen | empty | `0x…40 hex` | `0x…40 hex` | F/.env, Vercel | `useRewardsContract.js`, `App.jsx` |
| `VITE_REWARDS_VAULT_ADDRESS` | Legacy alias used when `VITE_REVENUE_VAULT_ADDRESS` is empty | Not recommended | empty | **do not use** | **do not use** | (see 6) | `app/envConfig.js` (single helper; `console.warn` if read) |
| `VITE_TARGET_CHAIN` | Chain of the production build: `base` / `base-sepolia`; an unknown value warns and falls back to `base`; no effect in dev | Optional (`base`) | not needed | `base-sepolia` | `base` (or empty) | Vercel (build) | `app/chainPolicy.js` |
| `VITE_RPC_URL` | Primary RPC (public RPC remains as fallback); a non-http(s) value is ignored. Applies to Base in production, to Base Sepolia in development | Optional (public RPC) | empty | optional | optional | F/.env, Vercel | `main.jsx`, `app/rpcTransport.js` |
| `VITE_ENABLE_UI_LAB` | If `true`, the UI Lab scenario screen is included in the production build too | Optional (`false`); `false` on the public site | `false` | `false` | `false` | F/.env, Vercel | `app/uiLab.js` |
| `VITE_WALLETCONNECT_PROJECT_ID` | WalletConnect project id; must be **exactly 32 hex characters**. If missing/invalid, WalletConnect is not loaded at all (browser wallets only) | Optional | empty | optional | optional | F/.env, Vercel build | `app/walletConnectConfig.js`, `main.jsx` |
| `VITE_SOCIAL_GITHUB` | Social link: GitHub | Optional (project repo URL) | empty | empty | empty | F/.env, Vercel | `app/AppViews.jsx` |
| `VITE_SOCIAL_TWITTER` | Social link: X/Twitter | Optional (hidden if empty) | empty | empty | empty | F/.env, Vercel | `AppViews.jsx` |
| `VITE_SOCIAL_FARCASTER` | Social link: Farcaster | Optional (hidden if empty) | empty | empty | empty | F/.env, Vercel | `AppViews.jsx` |
| `VITE_PUBLIC_URL` | Public https origin (no trailing `/`); source of all absolute meta URLs and `dist/.well-known/farcaster.json` | Optional (fc:*/farcaster.json skipped + build warning if empty) | empty | empty | `https://$FRONTEND_DOMAIN` (workflow) | F/.env, Vercel build | `frontend/build/miniappMeta.js` |
| `VITE_BASE_APP_ID` | `base:app_id` meta tag value | Optional | project id | project id | optional (variable) | F/.env, Vercel build | `frontend/build/miniappMeta.js` |
| `VITE_BASE_BUILDER_CODE` | Base Builder Code (ERC-8021): appended as an attribution suffix to the calldata of every contract write; if invalid (not printable ASCII or longer than 255) no suffix is added | Optional (empty: the in-code default `bc_8rl9wmjx`) | empty | empty | empty | F/.env, Vercel build (workflow variable) | `frontend/src/app/builderCode.js` |
| `FARCASTER_ACCOUNT_ASSOCIATION_HEADER` / `_PAYLOAD` / `_SIGNATURE` | Signed domain association for farcaster.json (public but bound to the domain); all three or none | Optional | empty | empty | optional (variables) | F/.env, Vercel build | `frontend/build/miniappMeta.js` |

For a local Sepolia build, `npm run build:frontend:testnet` (`package.json`) sets `VITE_TARGET_CHAIN=base-sepolia`. `contracts/scripts/deploy.js` writes `VITE_ESCROW_ADDRESS`, `VITE_USDT_ADDRESS`, `VITE_USDC_ADDRESS` to `frontend/.env` itself only on the local network (`deploy.js`). It does not write them on a public network.

---

## 5. Is it secret? (🔒)

| Group | Variables | Rule |
|---|---|---|
| Private key / token | `DEPLOYER_PRIVATE_KEY`, `RELAYER_PRIVATE_KEY`, `FLY_API_TOKEN`, `VERCEL_TOKEN` | Never in the repo, logs, or frontend. Deployer and relayer should be different, low-balance wallets. |
| Secret / token | `JWT_SECRET`, `MASTER_ENCRYPTION_KEY` (on Sepolia it sits as a plain Fly secret; testnet only, no real PII), `AWS_ENCRYPTED_DATA_KEY`, `VAULT_TOKEN`, `VAULT_ENCRYPTED_DATA_KEY`, `READY_INTERNAL_TOKEN`, `ORIGIN_SHARED_SECRET` | Fly secrets / `.env`; never committed to the repo. |
| Key/password inside a URL | `MONGODB_URI`, `REDIS_URL`, `BASE_RPC_URL`, `BASE_WS_RPC_URL`, `BASE_SEPOLIA_RPC_URL` | The Alchemy key and DB/Redis password sit in the URL; treat them as secrets. |
| API key | `ETHERSCAN_API_KEY`, `CMC_API_KEY` | Low risk, but do not share them. |

**None of them may be set as `VITE_*` in the frontend.** `VITE_*` values are **embedded as plain text** in the JavaScript bundle at build time; anyone who opens the site can
see them (even with source maps disabled, `frontend/vite.config.js` only disables source maps; it does not prevent value embedding). So `VITE_*` must contain only public information
(contract address, public RPC, social link). For the same reason the admin wallet list is not put in the frontend; `VITE_ADMIN_WALLETS` has been removed
(`app/AppViews.jsx`), and admin status comes from `isAdmin` in `/api/auth/me`.
Addresses (`ARAF_ESCROW_ADDRESS`, token addresses) are not secrets.

---

## 6. Legacy / unused / aliases

### 6.1 Present in examples or docs but NOT read by the code

| Variable | Where it appears | Status |
|---|---|---|
| `REWARD_BPS`, `CONFIRM_CONFIGURE_REWARDS` | `contracts/.env.example` | No script reads them. Kept only for docs/regression tests (`test/contracts/rewards.goLive.readiness.test.js`). Do not delete, but they change nothing. |
| `REWARDS_READ_ONLY`, `REWARDS_SOURCE` | `backend/.env.example` | Not read; the rewards surface is always a read-only mirror. Kept for a regression test. |
| `AWS_KMS_KEY_ARN` (`KMS_KEY_ARN`) | `backend/.env.example` (says it is not read); `docs/TR/MAINNET_READINESS_CHECKLIST.md` §1 (says it is not needed) | Not read; the key ID is inside the `CiphertextBlob`. Do not set it. |
| `MIN_REWARD_BPS`, `MAX_REWARD_BPS` | `docs/TR/REWARDS_ROLLOUT.md` | Not read as env in code (contract constant; **not verified**, only seen via grep that it is not read as env). |
| `VITE_ADMIN_WALLETS` | Old docs | Removed (`AppViews.jsx`). |
| `BASESCAN_API_KEY` (as a GitHub secret) | `.github/workflows/deploy-base-sepolia.yml` | **Legacy name.** `deploy-base-sepolia.yml` reads it only as a fallback when `ETHERSCAN_API_KEY` is missing and `verify_contracts=true` (`ETHERSCAN_API_KEY \|\| BASESCAN_API_KEY`). Use `ETHERSCAN_API_KEY` for new setups. |
| `NODE_PATH` | `contracts/hardhat.config.js` | Read but you need not set it: the script prepends `contracts/node_modules` and writes it back itself (see 2.1). |

### 6.2 Aliases (which one to prefer)

| Preferred (canonical) | Alias | Behavior |
|---|---|---|
| `MONGODB_URI` | `MONGO_URI` | Deprecated. Only 3 migration scripts read it as a fallback via the `migrations/_mongoUri.js` helper and print a warning; **the application (`config/db.js`) reads only `MONGODB_URI`.** Always use `MONGODB_URI`. |
| `BASE_MAINNET_USDT/USDC_ADDRESS` | `MAINNET_USDT/USDC_ADDRESS` | Accepted only on 8453 (backend `tokenEnv.js`; contracts `deploy.js`). Errors on Base Sepolia in prod (`tokenEnv.js`, `deploy.js`). Use `BASE_MAINNET_*`. |
| `BASE_<CHAIN>_USDT/USDC_ADDRESS` | `USDT_ADDRESS` / `USDC_ADDRESS` | In the backend only outside prod, with a warning (`tokenEnv.js`). In contracts, `rewardsOps.js` reads these separately for rewards jobs (a distinct meaning; fallback if there is no manifest). |
| `VITE_REVENUE_VAULT_ADDRESS` | `VITE_REWARDS_VAULT_ADDRESS` | Deprecated; `app/envConfig.js` reads it as a fallback only when the new name is empty and prints a `console.warn` (App.jsx and useRewardsContract.js use the same helper). Use `VITE_REVENUE_VAULT_ADDRESS`. |
| `ARAF_DEPLOYMENT_BLOCK` | `WORKER_START_BLOCK` | Both do the same thing; `ARAF_DEPLOYMENT_BLOCK` takes precedence via `??` (`eventListener.js`, `health.js`). |
| `IDENTITY_NORMALIZATION_GUARD` | `PII_IDENTITY_NORMALIZATION_GUARD` | The second is for PII routes; if missing it falls back to the first (`routes/pii.js`). |

---

## 7. What the workflow sets automatically

Five workflows use `environment: base-sepolia` and are fixed to 84532 (`ci.yml` and `release.yml` do not touch the live system):

| Workflow | What it passes as env |
|---|---|
| `deploy-base-sepolia.yml` | 7.3 to the contract deploy step; Fly secrets (7.1); Vercel build-env (7.2) when `deploy_frontend=true` |
| `deploy-runtime-base-sepolia.yml` | Fly secrets (7.1) and/or Vercel build-env (7.2) without deploying a contract |
| `escrow-registry-adopt.yml`, `rotate-escrow.yml`, `scope-escrow-mirrors.yml` | Write no Fly secret/Vercel list; they pass repository secrets/variables to their own steps only (`scope-escrow-mirrors.yml`: `MONGODB_URI`, `BASE_SEPOLIA_RPC_URL`, `ARAF_ESCROW_ADDRESS`, `ARAF_DEPLOYMENT_BLOCK`) |

`deployRewards.js` runs only in a full deploy with `deploy_rewards=true` (off by default; lock and confirmation: [DEPLOY_BASE_SEPOLIA.md](./DEPLOY_BASE_SEPOLIA.md)). The Fly secret and Vercel build-env lists of both deploy workflows come from the shared script `.github/scripts/stage-runtime-env.sh`. You do **not** enter the values below by hand.

### 7.1 Fly secrets: what the workflow writes (`flyctl secrets import --stage`, then `flyctl deploy`)

Full deploy: `deploy-base-sepolia.yml` 'Stage backend secrets on Fly' step · runtime: `deploy-runtime-base-sepolia.yml` 'Stage backend secrets on Fly' step; the list lives in the shared script: `.github/scripts/stage-runtime-env.sh`. Both use the same list.

| Fly variable | Value source |
|---|---|
| `NODE_ENV` | fixed `production` |
| `JWT_EXPIRES_IN`, `PII_TOKEN_EXPIRES_IN` | fixed `15m` |
| `KMS_PROVIDER` | fixed `env` |
| `ALLOW_ENV_KMS_ON_TESTNET` | fixed `yes` |
| `EXPECTED_CHAIN_ID` | fixed `84532` |
| `ESCROW_REGISTRY_GUARD_MODE` | constant `enforce`; after the deploy the `guard-mode` step requires `escrowRegistry.mode=enforce` and `escrowRegistry.ok=true` in the live `/ready`, otherwise the job fails; the pre-rotation call checks only the mode with `GUARD_MODE_ONLY=1` |
| `ARAF_ESCROW_ADDRESS` | full: from the deploy manifest (`escrowAddress`); runtime: variable/input |
| `BASE_SEPOLIA_USDT_ADDRESS`, `BASE_SEPOLIA_USDC_ADDRESS` | full: manifest `tokens[]`; runtime: variable/input |
| `ARAF_DEPLOYMENT_BLOCK` | full: block of the `deployTxHash` receipt; runtime: variable/input (cannot be 0) |
| `SIWE_DOMAIN` | `FRONTEND_DOMAIN` variable |
| `SIWE_URI`, `ALLOWED_ORIGINS` | `https://$FRONTEND_DOMAIN` |
| `BASE_RPC_URL` | GitHub secret `BASE_SEPOLIA_RPC_URL` (name changes) |
| `BASE_WS_RPC_URL` | GitHub secret `BASE_SEPOLIA_WS_RPC_URL` (renamed); **not written when empty** (`wss://` if set) |
| `MONGODB_URI`, `REDIS_URL`, `JWT_SECRET`, `MASTER_ENCRYPTION_KEY` | GitHub secret of the same name |
| `RELAYER_PRIVATE_KEY`, `ADMIN_WALLETS` | GitHub secret / variable; **not written if empty** |

Conditional (both workflows, resolved by `.github/scripts/resolve-rewards-addresses.js`): `ARAF_REVENUE_VAULT_ADDRESS` / `ARAF_REWARDS_ADDRESS` (full deploy with `deploy_rewards=true`: the rewards manifest; otherwise the repo variables, with a non-empty runtime input first) are written to Fly under the same names. Validation: 0x+40 hex, non-zero, valid EIP-55 checksum if mixed case, both together; a manifest/variable conflict fails. If not defined, nothing is written and the reward mirror/recorder stay inactive.

Conditional, not written when empty (the Fly value is kept): `BASE_RPC_URL_FALLBACKS` (GitHub secret `BASE_SEPOLIA_RPC_URL_FALLBACKS`; RPC URLs carry keys), `LIVE_POLL_INTERVAL_MS` [workflow validation 5000-300000, same as the backend runtime-setting range; the earlier 2000 lower-bound mismatch is resolved], `WORKER_BLOCK_BATCH_SIZE` [1-2000], `WORKER_REPLAY_BATCH_DELAY_MS` [0-10000] (GitHub variables). `EXPECTED_CHAIN_ID` is always written as 84532; if the variable is set it must be 84532. `ETHERSCAN_API_KEY` is never sent to the backend.

Backend variables the workflow does not write (all optional/with defaults):
`ARAF_TRACKED_TOKENS`, `WORKER_*` other than the above, `JOB_*`, `READY_INTERNAL_TOKEN`, `AWS_*`, `VAULT_*` and other tuning variables.

### 7.2 Vercel build-env: what the workflow supplies (`vercel deploy --prod --build-env ...`)

Full: `deploy-base-sepolia.yml` 'Deploy frontend to Vercel' step · runtime: `deploy-runtime-base-sepolia.yml` 'Deploy frontend to Vercel' step (only `deploy_frontend=true`).

| Vercel variable | Value |
|---|---|
| `VITE_TARGET_CHAIN` | fixed `base-sepolia` |
| `VITE_ESCROW_ADDRESS` | deploy manifest or variable/input. Compared with the backend's `deployment.escrowAddress` |
| `VITE_USDT_ADDRESS`, `VITE_USDC_ADDRESS` | same source |
| `VITE_RPC_URL` | GitHub variable `VITE_RPC_URL`; not supplied if empty |
| `VITE_PUBLIC_URL` | `https://$FRONTEND_DOMAIN` |
| `VITE_BASE_APP_ID` | GitHub variable; omitted when empty |
| `VITE_WALLETCONNECT_PROJECT_ID` | GitHub variable; omitted when empty (the workflow warns) |
| `VITE_BASE_BUILDER_CODE` | GitHub variable; not supplied if empty |
| `FARCASTER_ACCOUNT_ASSOCIATION_HEADER`, `_PAYLOAD`, `_SIGNATURE` | GitHub variable; passed only when all three are set |

`VITE_REVENUE_VAULT_ADDRESS` / `VITE_REWARDS_ADDRESS`: passed when the resolved `REVENUE_VAULT` / `REWARDS` addresses are non-empty (same source as in 7.1); when vault/rewards are not bound to this escrow both are passed **empty** (to override a stale value in the project env).

**The workflow is the only deploy path for the frontend** (`deploy_frontend=true`). The root `vercel.json` and `frontend/vercel.json` contain `git.deploymentEnabled=false`. The real and definitive switch-off is still in the Vercel dashboard: Settings → Git → Disconnect. After a merge, check that the Vercel deployments log shows no new Git deploy. `VITE_*` values are not entered in the Vercel project env (they come from build-env); runtime values such as `ORIGIN_SHARED_SECRET` stay in the project env.

`VITE_API_URL` is deliberately not supplied (an absolute URL is rejected in production; `/api` goes through the `vercel.json` rewrite). Right before the Vercel deploy, the workflow rewrites the `/api/(.*)` rewrite target in the runner's copy of `frontend/vercel.json` to `https://${FLY_APP_NAME}.fly.dev/api/$1` (`FLY_APP_NAME` is validated against `^[a-z0-9-]+$`; the repo file does not change). The Vercel CLI version is pinned (`vercel@62.7.0`).

### 7.3 Contracts: what is passed as env to the deploy step (`contracts/.env` is not written)

`deploy-base-sepolia.yml` 'Deploy contracts to Base Sepolia' step: `CONFIRM_PUBLIC_DEPLOY=yes` (fixed), `DEPLOYER_PRIVATE_KEY`, `BASE_SEPOLIA_RPC_URL` (secrets), `TREASURY_ADDRESS`, `FINAL_OWNER_ADDRESS`,
`BASE_SEPOLIA_USDT_ADDRESS`, `BASE_SEPOLIA_USDC_ADDRESS` (variables). `ETHERSCAN_API_KEY` (falls back to the legacy `BASESCAN_API_KEY` secret) is passed in a separate step only when `verify_contracts=true` (experimental, `continue-on-error`, runs `npm run verify:base-sepolia`); it is not passed to the `deploy.js` step.

### 7.4 Names meaningful only in GitHub (not read by code)

| Name | Type | What |
|---|---|---|
| `FLY_API_TOKEN` | secret | Fly deploy token (`deploy-base-sepolia.yml` 'Ensure Fly app exists', 'Stage backend secrets on Fly' and 'Deploy backend to Fly' steps) |
| `FLY_ORG` | variable (optional) | Fly org used when the workflow creates a missing app; default `personal`. Needs an org/personal `FLY_API_TOKEN` |
| `FLY_APP_NAME` | variable | Fly app name; default `araf-protocol-backend`. During the Vercel deploy, the `vercel.json` rewrite target is rewritten on the runner according to this name (does not stop on a mismatch) |
| `FRONTEND_DOMAIN` | variable | `SIWE_DOMAIN`, `SIWE_URI`, `ALLOWED_ORIGINS` are derived from it |
| `BASE_SEPOLIA_WS_RPC_URL` | secret (optional) | `wss://` if set; becomes `BASE_WS_RPC_URL` on Fly, not written when empty |
| `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` | secret | Vercel CLI identity |
| `GH_VARIABLES_TOKEN` | secret (optional) | Fine-grained PAT (this repo only, Variables: read and write) for `gh variable set ARAF_ESCROW_ADDRESS/ARAF_DEPLOYMENT_BLOCK` after a full deploy. Not printed in logs |
| `deploy_test_usdt` | workflow input (full deploy) | If true and the `BASE_SEPOLIA_USDT_ADDRESS` variable is empty, deploys tUSDT first; ignored if the variable is set |
| `ETHERSCAN_API_KEY` (legacy: `BASESCAN_API_KEY`) | secret (optional) | Only `verify_contracts=true` (experimental) |
| `ARAF_REVENUE_VAULT_ADDRESS`, `ARAF_REWARDS_ADDRESS` | variable (optional) | If defined, passed as Fly secrets and Vercel `VITE_*` build-env |

---

## 8. GitHub secrets and variables (Base Sepolia)

GitHub → repo → Settings → Secrets and variables → Actions. Steps: [DEPLOY_BASE_SEPOLIA.md](./DEPLOY_BASE_SEPOLIA.md).

**Required secrets (7):** `DEPLOYER_PRIVATE_KEY`, `BASE_SEPOLIA_RPC_URL`, `FLY_API_TOKEN`, `MONGODB_URI`, `REDIS_URL` (`rediss://`), `JWT_SECRET` (≥64 characters), `MASTER_ENCRYPTION_KEY` (exactly 64 hex).
**Required variables (5):** `FRONTEND_DOMAIN`, `TREASURY_ADDRESS`, `FINAL_OWNER_ADDRESS` (different from treasury), `BASE_SEPOLIA_USDT_ADDRESS`, `BASE_SEPOLIA_USDC_ADDRESS`.
**Three more secrets if the frontend is deployed too:** `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`.
`ARAF_ESCROW_ADDRESS` / `ARAF_DEPLOYMENT_BLOCK` are written after a deploy (read by the runtime and registry workflows). When an optional value is empty the existing Fly value is kept.

### 8.1 Secrets (`gh secret set`)

| Name | What | Where from | Example format |
|---|---|---|---|
| `DEPLOYER_PRIVATE_KEY` | Wallet that deploys the contract (needs Base Sepolia ETH) | New wallet; ETH from a faucet | `0x` + 64 hex |
| `BASE_SEPOLIA_RPC_URL` | Alchemy HTTP RPC | Alchemy > Base Sepolia | `https://base-sepolia.g.alchemy.com/v2/KEY` |
| `BASE_SEPOLIA_WS_RPC_URL` | **Optional**; `wss://` if set, not written to Fly when empty. The backend opens no WS subscription | Same Alchemy app | `wss://base-sepolia.g.alchemy.com/v2/KEY` |
| `ETHERSCAN_API_KEY` | Optional; used only in a full deploy with `verify_contracts=true` (experimental). Replaces `BASESCAN_API_KEY` (still read as a fallback). One key from an etherscan.io account works for all chains | etherscan.io > API Keys | random string |
| `GH_VARIABLES_TOKEN` | Optional; after a full deploy (once the registry has switched to the new escrow), automatically writes the `ARAF_ESCROW_ADDRESS`/`ARAF_DEPLOYMENT_BLOCK` variables, and writes the same two back when `rotate-escrow.yml` applies `mode=restore`. Fine-grained PAT, this repo only, permission: Variables: read and write. If missing, the workflow warns and the commands in the summary are run manually | GitHub > Settings > Developer settings > Fine-grained tokens | `github_pat_...` |
| `FLY_API_TOKEN` | Fly token. Org/personal token (dashboard > Tokens) lets the workflow create a missing app; an app-scoped deploy token only works if the app already exists | `fly tokens create org` / `fly tokens create deploy -a <app>` | `FlyV1 ...` |
| `MONGODB_URI` | MongoDB Atlas connection (besides the backend, the registry/rotation steps use it too) | Atlas > Connect (IP allowlist: Fly egress or 0.0.0.0/0) | `mongodb+srv://u:p@cluster.mongodb.net/araf_protocol` |
| `REDIS_URL` | Redis, TLS REQUIRED (`rediss://`); the rotation steps also use it for DLQ/checkpoint keys | Upstash > TLS endpoint | `rediss://default:PASS@host.upstash.io:6379` |
| `JWT_SECRET` | >= 64 characters | `node -e "console.log(require('crypto').randomBytes(64).toString('hex'))"` | 128 hex |
| `MASTER_ENCRYPTION_KEY` | PII encryption key, exactly 64 hex (testnet KMS exception) | `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` | 64 hex |
| `BASE_SEPOLIA_RPC_URL_FALLBACKS` | Optional; comma-separated backup HTTPS RPCs (may contain API keys, hence a secret). Written to Fly as `BASE_RPC_URL_FALLBACKS`; when empty the Fly value is kept | 2nd provider | `https://sepolia.base.org` |
| `RELAYER_PRIVATE_KEY` | Optional; a SEPARATE low-balance wallet for reputation decay / reward recorder. If empty, those jobs stay inactive | New wallet | `0x` + 64 hex |
| `VERCEL_TOKEN` | Only `deploy_frontend=true` | Vercel > Account > Tokens | string |
| `VERCEL_ORG_ID` | Frontend only | `.vercel/project.json` > `orgId` | `team_...` |
| `VERCEL_PROJECT_ID` | Frontend only | `.vercel/project.json` > `projectId` | `prj_...` |

Important: `MASTER_ENCRYPTION_KEY` must be generated once and NEVER CHANGED (existing encrypted PII would become undecryptable). `JWT_SECRET` and `MASTER_ENCRYPTION_KEY` must not be the same value.

### 8.2 Variables (`gh variable set`)

| Name | What | Example |
|---|---|---|
| `FRONTEND_DOMAIN` | Vercel production host (NO https:// and no path); SIWE_DOMAIN/ALLOWED_ORIGINS are derived from it | `araf-demo.vercel.app` |
| `TREASURY_ADDRESS` | Fee treasury address | `0x...` |
| `FINAL_OWNER_ADDRESS` | Ownership transfer after deploy; must be DIFFERENT from TREASURY (deploy.js rejects it) | `0x...` |
| `BASE_SEPOLIA_USDT_ADDRESS` | Test USDT (6 decimals); may be EMPTY only when running the full deploy with `deploy_test_usdt=true` | `0x...` |
| `BASE_SEPOLIA_USDC_ADDRESS` | Test USDC (Circle) | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` |
| `FLY_APP_NAME` | Optional; default `araf-protocol-backend` | `araf-protocol-backend` |
| `FLY_ORG` | Optional; Fly org used when the workflow has to create the app; default `personal` | `personal` |
| `ADMIN_WALLETS` | Optional; admin panel wallets (comma-separated, each validated as an address). When empty the Fly value is kept | `0xabc...,0xdef...` |
| `FINAL_TREASURY_ADDRESS` | Only with `deploy_rewards=true`: the vault's final treasury | `0x...` |
| `LIVE_POLL_INTERVAL_MS` | Optional backend setting [5000-300000]; when empty the Fly value is kept | `15000` |
| `WORKER_BLOCK_BATCH_SIZE` | Optional [1-2000] (Alchemy free: 10) | `10` |
| `WORKER_REPLAY_BATCH_DELAY_MS` | Optional [0-10000] | `250` |
| `EXPECTED_CHAIN_ID` | Optional; must be empty or `84532` (the workflow always writes 84532) | `84532` |
| `VITE_RPC_URL` | Optional; frontend primary RPC (becomes PUBLIC, use a restricted/separate key) | `https://...` |
| `VITE_WALLETCONNECT_PROJECT_ID` | Optional; WalletConnect/Reown project id (PUBLIC; a variable, not a secret). When empty the workflow warns and WalletConnect stays off | 32 hex |
| `VITE_BASE_BUILDER_CODE` | Optional; Base Builder Code (PUBLIC; a variable, not a secret). When empty the frontend uses the in-code default | |
| `VITE_BASE_APP_ID`, `FARCASTER_ACCOUNT_ASSOCIATION_HEADER/_PAYLOAD/_SIGNATURE` | Optional; see the Farcaster section | |
| `ARAF_ESCROW_ADDRESS` | Written AFTER deploy (read by the runtime workflow, `escrow-registry-adopt.yml` and `rotate-escrow.yml`); if `GH_VARIABLES_TOKEN` exists, the full deploy writes it itself ONLY after the registry has switched to the new escrow (rotation, or the first-install registry write, succeeded). Must be EMPTY on a first install; if it is set and no registry exists the full deploy fails. During a rotation the `ACTIVE` registry must equal this variable exactly | `0x...` |
| `ARAF_DEPLOYMENT_BLOCK` | Written AFTER deploy (same way); `rotate-escrow.yml` expects a positive integer | `12345678` |
| `ARAF_REVENUE_VAULT_ADDRESS` | Written automatically after `deploy_rewards=true` (with `GH_VARIABLES_TOKEN`); can also be set manually. Both workflows pass it as a Fly secret (`ARAF_REVENUE_VAULT_ADDRESS`) and a Vercel build-env (`VITE_REVENUE_VAULT_ADDRESS`). Validation: 0x+40 hex, non-zero, valid EIP-55 checksum if mixed case; must be set together with `ARAF_REWARDS_ADDRESS`. If undefined nothing is written | `0x...` |
| `ARAF_REWARDS_ADDRESS` | Optional; same as above (`ARAF_REWARDS_ADDRESS` / `VITE_REWARDS_ADDRESS`) | `0x...` |

---

## 9. Runtime settings (admin panel)

Precedence: admin (DB) > env > default; bounds apply to every source; no restart needed (cache up to ~15 s). Groups and bounds live in `backend/scripts/config/runtimeSettingDefs.js`. A change applies from the next cycle; if the DB cannot be read the last known value is used, otherwise env/default.

- Worker: `LIVE_POLL_INTERVAL_MS` (5000-300000, default 15000), `WORKER_BLOCK_BATCH_SIZE` (1-2000, default 1000), `WORKER_REPLAY_BATCH_DELAY_MS` (0-10000, default 250), `WORKER_CHECKPOINT_INTERVAL_BLOCKS` (1-1000), `WORKER_REPLAY_BACKOFF_BASE_MS` (500-60000), `WORKER_REPLAY_BACKOFF_MAX_MS` (5000-1800000), `RPC_MAX_REQUESTS_PER_SEC` (1-50, default 4; per-RPC-URL requests-per-second limit, excess requests are queued)
- Watchdog/Health: `WORKER_BLOCK_STALE_MS` (30000-900000), `WORKER_WATCHDOG_INTERVAL_MS` (5000-120000), `WORKER_LIVENESS_STALE_MS` (60000-1800000; default 2x block stale + 30 s), `WORKER_MAX_LAG_BLOCKS` (1-100)
- Caches: `READY_CACHE_TTL_MS` (5000-10000), `MARKET_CACHE_TTL_MS` (0-60000), `CONFIG_CACHE_TTL_SECONDS` (60-21600), `RATE_LIMIT_TIER_CACHE_TTL_SECONDS` (10-600; tier cache only, not limit counts)
- Rate reference: `REFERENCE_TICKER_CRYPTO_TTL_SECONDS`, `..._FIAT_TTL_SECONDS`, `..._LAST_GOOD_TTL_SECONDS`, `..._MAX_STALE_SECONDS`
- Background jobs: `REPUTATION_DECAY_CANDIDATE_LIMIT`, `REPUTATION_DECAY_TX_LIMIT` (1-50, relayer gas), `REWARD_RECORDER_CANDIDATE_LIMIT`, `REWARD_RECORDER_BATCH_LIMIT` (1-50, relayer gas; ~100k gas per id estimated, the same ids are retried if the tx reverts)

Extreme combinations (e.g. `WORKER_BLOCK_BATCH_SIZE=1` with `WORKER_REPLAY_BATCH_DELAY_MS=0`) make the worker hammer the RPC and can exhaust the quota or trigger 429s.

Recommendation: enforce append-only at the DB role level for the audit collections (`runtimesettingaudits`, `paymentrailaudits`): grant the application role only `insert` and `find`, no `update`/`remove`. Schema-level immutability is enforced in code only; the DB role is the second layer.

RPC URLs (`BASE_RPC_URL`, `BASE_RPC_URL_FALLBACKS`) are intentionally not in the panel and stay env-only: a hijacked admin session could supply an RPC that reports the right chain ID but returns forged logs, and the worker trusts those logs. Secrets, contract addresses, `EXPECTED_CHAIN_ID`, finality, CORS, `ADMIN_WALLETS`, KMS and SEC-01 settings are also env-only.

Cross-field constraints (on effective values, `400` on violation): liveness >= 2 x block stale; replay backoff base <= max; block stale >= 3 x `LIVE_POLL_INTERVAL_MS`; ticker last-good TTL >= max stale; ticker fiat TTL <= max stale.

Intentionally not added: `PAYMENT_RAILS_CACHE_TTL_MS` (payment-rail disable propagation; env only, see 3.11), `RUNTIME_SETTINGS_CACHE_TTL_MS` (the settings' own cache; env only), `USER_BANK_RISK_CLEANUP_CURSOR_BATCH_SIZE` (PII path), `IDENTITY_MIGRATION_BATCH_SIZE` (one-off CLI), `REDIS_READY_WAIT_MS` (read at startup only; needs restart).

Startup audit: once at process start, each key's raw env value is checked. A non-integer value (ignored) or one clamped to the bounds produces a `logger.warn` (key, raw value, applied value); env/default values that violate a constraint also warn. There is no per-read logging. The admin GET reports the same violations via `constraintViolations`.

Note: the `WORKER_BLOCK_STALE_MS >= 3 x LIVE_POLL_INTERVAL_MS` constraint is enforced only when `WORKER_BLOCK_STALE_MS` is changed; raising the poll interval is not blocked. The watchdog already uses `max(WORKER_BLOCK_STALE_MS, 3 x LIVE_POLL_INTERVAL_MS)` as its threshold, so there is no false-alarm risk.
