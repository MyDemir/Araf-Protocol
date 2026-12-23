Türkçe: [../TR/DEPLOY_BASE_SEPOLIA.md](../TR/DEPLOY_BASE_SEPOLIA.md)

# Base Sepolia Deploy (GitHub Actions)

Five workflows (all `workflow_dispatch`, `environment: base-sepolia`, same `deploy-base-sepolia` concurrency group, so no two run at once). `ci.yml` and `release.yml` do not touch the live system.

| Workflow | What it does |
|---|---|
| `deploy-base-sepolia.yml` | **Creates a new escrow** + Fly backend + optional Vercel frontend; reads/writes the escrow registry and archives the old escrow when it is ACTIVE |
| `deploy-runtime-base-sepolia.yml` | Redeploys backend/frontend without deploying the contract |
| `escrow-registry-adopt.yml` | Records the existing live escrow in the registry once |
| `scope-escrow-mirrors.yml` | Writes the `escrow_address`/`chain_id` scope onto the Mongo mirrors (deletes no data) |
| `rotate-escrow.yml` | Rotation precheck / completing an interrupted rotation / restoring an archive |

> ⚠️ **`deploy-base-sepolia.yml` creates a new escrow on every run and abandons the old address.** Run it only when you want a new contract; for code, secret or settings updates use `deploy-runtime-base-sepolia.yml`.
The full deploy can also deploy the revenue vault + rewards with `deploy_rewards=true` (off by default; safety lock below). The manual path still works: `npm --prefix contracts run deploy:rewards:base-sepolia`.

## The right order

Vercel's automatic Git deploy is turned off and the `deploy_frontend` input defaults to `false`; without it the frontend does not go live.

**First install** (registry and `ARAF_ESCROW_ADDRESS` empty): `deploy-base-sepolia.yml` with `deploy_frontend=true` (it writes the registry itself).

**Moving a running install to current code** (same contract):

1. `escrow-registry-adopt.yml` (only if there is no registry record; `dry_run=true` first).
2. `pause()` any older escrows with the owner/multisig.
3. **Scope Escrow Mirrors** `mode=dry-run`, then `mode=apply` (details: [scope migration](./DEPLOYMENT_GUIDE.md#66c-escrow-scoped-mongo-migration-scope-escrow-mirrorsyml)).
4. `deploy-runtime-base-sepolia.yml` with `deploy_frontend=true` (so the frontend ships together with the backend).
5. Run **Scope Escrow Mirrors** once more (dry-run, then apply); do not delay.
6. Check that `/ready` shows `escrowRegistry.ok: true`.

**New contract**: `pause()` the old escrow → `deploy-base-sepolia.yml` with `deploy_frontend=true` (the rotation runs inside it) → `rotate-escrow.yml` only if it stops midway (update the repository variables by hand before `mode=rotate`: [6.6b](./DEPLOYMENT_GUIDE.md#66b-escrow-rotation-phase-2b)).

`rotate-escrow.yml` does not deploy the frontend: after completing an interrupted rotation or after a restore, run `deploy-runtime-base-sepolia.yml` with `deploy_frontend=true`.

### Rotation or scope migration?

| Situation | Use |
|---|---|
| A new escrow contract will be deployed; the old escrow's data must be archived | Rotation: automatic inside `deploy-base-sepolia.yml` (registry `ACTIVE`) |
| A rotation stopped midway (`ROTATING`) or must be undone | `rotate-escrow.yml` (`mode=rotate` / `mode=restore`) |
| Same contract; live data has documents without `escrow_address` and the scoped backend is about to ship | `scope-escrow-mirrors.yml` (+ runtime deploy) |
| Contract and data scope already in place; only code/settings changed | `deploy-runtime-base-sepolia.yml` |

## Which workflow when?

| | `deploy-base-sepolia.yml` (full deploy) | `deploy-runtime-base-sepolia.yml` (runtime) |
|---|---|---|
| When | First setup; whenever a new escrow is needed (contract changed); first or deliberate vault/rewards redeploy (`deploy_rewards=true`) | Contracts unchanged; backend/frontend code, secrets or settings changed; wiring vault/rewards addresses manually |
| Contracts | Deploys the libraries + `ArafEscrow` (+ optional tUSDT, + optional vault/rewards) | Deploys NOTHING |
| Address source | This run's manifests (`deployments/base-sepolia*.json`); with `deploy_rewards=false` the vault/rewards variables are the fallback | Repository variables (`ARAF_ESCROW_ADDRESS`, `ARAF_DEPLOYMENT_BLOCK`, `BASE_SEPOLIA_USDT/USDC_ADDRESS`, `ARAF_REVENUE_VAULT_ADDRESS`, `ARAF_REWARDS_ADDRESS`); a non-empty input override wins |
| Fly secrets / Vercel env | Shared script `.github/scripts/stage-runtime-env.sh` (same list) | Same script |
| Health | `/health` must be 200; `/ready` 503 `degraded:true` is only a warning; then the live `/ready` `escrowRegistry.mode == enforce` and `escrowRegistry.ok == true` are verified (the job fails otherwise; in the full deploy the pre-rotation call checks only the mode with `GUARD_MODE_ONLY=1`) | Same (only when `deploy_backend=true`) |
| Irreversible step | New escrow (the old address is abandoned); with `deploy_rewards=true`, `vault.setRewards` (one-shot) | None |
| Escrow registry | Reads the state before the contract deploy (`none` / `ACTIVE` / `ROTATING`): `none` + empty `ARAF_ESCROW_ADDRESS` variable = first install (checkpoint reset + first registry write); `none` + variable set = error (run `escrow-registry-adopt.yml` first); `ACTIVE` = precheck + rotation (below); `ROTATING` = stops without deploying a contract (`rotate-escrow.yml`, `mode=rotate`) | Does not write the registry; if an `araf_escrow_address` override differs from the registry the backend guard reports `escrow_mismatch` |

## Secrets and variables

The full list, required/optional split, formats and behaviour live in one place: [ENV.md → 8. GitHub secrets and variables](./ENV.md#8-github-secrets-and-variables-base-sepolia). Read before entering them: `MASTER_ENCRYPTION_KEY` is generated once and never changed.

## Web-only (mobile) deploy

No computer or local CLI needed; everything is done from the browser.

1. **GitHub secrets/variables**: repo > Settings > Secrets and variables > Actions. "Secrets" tab > New repository secret for secrets; "Variables" tab > New repository variable for variables ([ENV.md tables](./ENV.md#8-github-secrets-and-variables-base-sepolia)). Leave `BASE_SEPOLIA_USDT_ADDRESS` EMPTY (or undefined) if you want the workflow to deploy the test USDT.
2. **Fly.io**: in the Fly dashboard open Tokens (dashboard > Tokens) and create an **org token** (an app-scoped deploy token cannot create the app). Put it in `FLY_API_TOKEN`. The workflow creates the app itself if it does not exist (`FLY_APP_NAME`, org from the optional `FLY_ORG` variable, default `personal`). If you use a deploy token instead, create the app yourself in the dashboard (Launch an app / Create app) with the exact `FLY_APP_NAME`.
3. **Vercel**: dashboard > create the project (Root Directory empty). Do not connect Git; disconnect it if connected (see [Frontend deploy path](#frontend-deploy-path)). `VERCEL_PROJECT_ID`: Project > Settings > General > Project ID. `VERCEL_ORG_ID`: Team Settings > General > Team ID (for a personal account: Account Settings > General > Your ID). Token: Account Settings > Tokens.
4. **Alchemy** (dashboard.alchemy.com): create a Base Sepolia app; copy the HTTPS URL (WSS is optional). **Upstash** (console.upstash.com): create a Redis DB with TLS, copy the `rediss://` URL. **MongoDB Atlas** (cloud.mongodb.com): free cluster, database user, Network Access > allow `0.0.0.0/0`, Connect > Drivers for the `mongodb+srv://` URL.
5. **Run** (first install or a new contract only): GitHub > Actions > "Deploy Base Sepolia" > Run workflow. Set `deploy_frontend=true` and `deploy_test_usdt=true`, then Run.
6. **Test USDT behavior**: with `deploy_test_usdt=true` and an empty `BASE_SEPOLIA_USDT_ADDRESS` variable, the workflow deploys `tUSDT` (MockERC20) before the contracts, validates the address, and uses it. If the variable is already set the input is ignored (a log note is written). With the optional `GH_VARIABLES_TOKEN` secret the address is saved to the variable; otherwise the job summary shows the `gh variable set` command (or add the variable by hand in the web UI).

## One-time setup

1. **Fly**: `fly apps create araf-protocol-backend` (if the name differs, set `FLY_APP_NAME`). `fly.toml` is already in `backend/`. No manual volume/secret needed; the workflow loads the secrets.
2. **Vercel**: create a project for the frontend; leave Project Settings > Root Directory EMPTY (the CLI runs from inside `frontend/`). Do NOT define `VITE_API_URL` in the project env (prod rejects an absolute URL). The `/api` rewrite in `frontend/vercel.json` points to `https://araf-protocol-backend.fly.dev` in the repo; right before the Vercel deploy, the workflow rewrites the target in the runner's copy to `https://${FLY_APP_NAME}.fly.dev/api/$1` (`FLY_APP_NAME` is validated against `^[a-z0-9-]+$`; the repo file does not change, and the result is printed to the log). The Vercel CLI version is pinned in the workflow (`vercel@62.7.0`).
3. **MongoDB Atlas**: free cluster, DB user, network access.
4. **Upstash Redis**: TLS endpoint (`rediss://`).
5. **Alchemy**: Base Sepolia app; HTTP URL (WSS optional).
6. **Etherscan**: API key from an etherscan.io account (optional; for `verify_contracts`; valid on Base too).
7. **Test USDC**: https://faucet.circle.com/ (Base Sepolia, USDC). The address is the example above, verify it.
8. **Test USDT**: The Circle faucet does not give USDT. `contracts/scripts/deployTestToken.js` deploys a `MockERC20` with 6 decimals (only chainId 84532 and 31337; errors on mainnet). deploy.js does NOT deploy mocks on a public network; this is a separate test tool.
   ```bash
   cd contracts
   CONFIRM_TEST_TOKEN_DEPLOY=yes TEST_TOKEN_SYMBOL=tUSDT TEST_TOKEN_NAME="Test Tether USD" \
     npm run deploy:test-token:base-sepolia
   ```
   Required env: `BASE_SEPOLIA_RPC_URL`, `DEPLOYER_PRIVATE_KEY`, `CONFIRM_TEST_TOKEN_DEPLOY=yes`; optional `TEST_TOKEN_SYMBOL` (default `tUSDT`), `TEST_TOKEN_NAME` (default `Test Tether USD`). Output: the token address and the next step; the record is appended to `contracts/deployments/base-sepolia-test-tokens.json` (`symbol, address, decimals, txHash, deployedAt`). Then: `gh variable set BASE_SEPOLIA_USDT_ADDRESS --body <address>`. To mint tokens use `mint()` (1000 per hour) or the owner's `mint(to, amount)`.
9. Fund the deployer wallet with Base Sepolia ETH (Coinbase/Alchemy faucet).

## Frontend deploy path

The frontend ships **only through the workflow** (`deploy_frontend=true`; full or runtime deploy).

- The root `vercel.json` and `frontend/vercel.json` contain `git.deploymentEnabled=false`. The real and definitive switch-off is still in the Vercel dashboard: Settings → Git → Disconnect. After a merge, check that the Vercel deployments log shows no new Git deploy.
- `VITE_*` values come from the workflow build-env ([ENV.md 7.2](./ENV.md#72-vercel-build-env-what-the-workflow-supplies-vercel-deploy---prod---build-env-)); do not enter them in the Vercel project env.
- Runtime values stay in the Vercel project env: `ORIGIN_SHARED_SECRET`.
- **`ORIGIN_SHARED_SECRET` is entered by hand in two places** (the workflow does not write it): `fly secrets set ORIGIN_SHARED_SECRET="<value>" -a <FLY_APP_NAME>` and Vercel → Settings → Environment Variables (Production), then redeploy the frontend. Details: [ENV.md 3.1](./ENV.md#31-server--network).

## Commands

Full-deploy inputs: `deploy_frontend` (Vercel), `deploy_test_usdt` (auto test USDT when the variable is empty; default false), `deploy_rewards` (vault + rewards; default false), `confirm_redeploy_rewards` (`YES` = deliberately replace an existing rewards setup), `confirm_archive_active_trades` (`YES` = continue the escrow rotation although the old escrow still has open trades/orders; must be empty or exactly `YES`), `verify_contracts` (experimental; also verifies vault and rewards when deployed).

```bash
gh secret set DEPLOYER_PRIVATE_KEY < key.txt        # or --body "..."
gh secret set BASE_SEPOLIA_RPC_URL --body "https://base-sepolia.g.alchemy.com/v2/KEY"
# optional: gh secret set BASE_SEPOLIA_WS_RPC_URL --body "wss://base-sepolia.g.alchemy.com/v2/KEY"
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
# optional (experimental) Basescan verification: -f verify_contracts=true  (ETHERSCAN_API_KEY secret optional; legacy BASESCAN_API_KEY still read; Sourcify + Blockscout work without a key)
gh run watch
```

`GH_VARIABLES_TOKEN` (optional): `gh secret set GH_VARIABLES_TOKEN` (fine-grained PAT, this repo only, Variables: read and write).

Registry, scope migration and rotation workflows:

```bash
# Record the existing (not yet adopted) live escrow in the registry once. dry_run defaults to true; set dry_run=false to write
gh workflow run escrow-registry-adopt.yml                      # dry-run
gh workflow run escrow-registry-adopt.yml -f dry_run=false     # writes

# Scope migration (dry-run by default; apply needs the dry-run totals as expected_*)
gh workflow run scope-escrow-mirrors.yml -f mode=dry-run
gh workflow run scope-escrow-mirrors.yml -f mode=apply -f expected_active=<N> -f expected_legacy=<M>

# Rotation precheck (read-only) and completing an interrupted rotation (dry_run defaults to true)
gh workflow run rotate-escrow.yml -f mode=precheck
gh workflow run rotate-escrow.yml -f mode=rotate -f old_escrow_address=0x<old> -f dry_run=false
gh workflow run rotate-escrow.yml -f mode=restore -f archive_id=84532:0x<old> -f confirm="RESTORE 0x<old>" -f dry_run=false
```

## After deploy

If `GH_VARIABLES_TOKEN` is defined, the full-deploy workflow writes the two variables below itself once the registry has switched to the new escrow (even if later health/Vercel steps fail; the token is not printed to the log). If it is not defined, the workflow warns "token is not defined"; enter the addresses from the run summary manually. Later backend/frontend updates do not redeploy the contract:

```bash
gh variable set ARAF_ESCROW_ADDRESS --body "0x..."
gh variable set ARAF_DEPLOYMENT_BLOCK --body "12345678"
gh workflow run deploy-runtime-base-sepolia.yml -f deploy_backend=true -f deploy_frontend=true
gh run watch
```

Input overrides: `araf_escrow_address`, `usdt_address`, `usdc_address`, `deployment_block`, `revenue_vault_address` + `rewards_address` (together).

Health: the deploy fails if `/health` is not 200. If the backend started without reaching the RPC, `/ready` returns 503 `degraded:true`; the job still succeeds but emits a `::warning::` (check the RPC secrets and Fly logs). After the health step, `stage-runtime-env.sh guard-mode` requires `escrowRegistry.mode == enforce` and `escrowRegistry.ok == true` in the live `/ready` body; otherwise (or if unreadable) the job fails. In the full deploy the call before the rotation checks only the mode with `GUARD_MODE_ONLY=1` (an `escrow_mismatch` is expected at that point). `fly-secrets` writes `ESCROW_REGISTRY_GUARD_MODE=enforce` on every run, so no manual setting is needed.

## Escrow registry and rotation

The backend compares the Mongo `escrow_registry` `_id:"active"` document with `ARAF_ESCROW_ADDRESS`/`EXPECTED_CHAIN_ID`; in `enforce` mode a mismatch keeps the worker closed and escrow routes return `503 ESCROW_MISMATCH`. Only the workflows write the document (`.github/scripts/escrow-registry.js`). Details and code references: `DEPLOYMENT_GUIDE.md` §6.6a and §6.6b.

- **Already-running install (no registry)**: run `escrow-registry-adopt.yml` first (`dry_run=true`, read the output, then `dry_run=false`). Otherwise the full deploy fails because `ARAF_ESCROW_ADDRESS` is set, and after `deploy-runtime` the backend starts blocked with `registry_missing`.
- **First install (registry and `ARAF_ESCROW_ADDRESS` empty)**: after the Fly deploy the full deploy resets the worker checkpoint and writes the new escrow to the registry.
- **New escrow (registry `ACTIVE`)**: first `pause()` the old escrow with the owner/multisig (the workflow does NOT pause; it has no owner key). Optionally run `rotate-escrow.yml` `mode=precheck`. The full deploy runs the same precheck BEFORE the contract deploy (registry == `ARAF_ESCROW_ADDRESS`, chain 84532, old escrow paused, no open trades/orders or `confirm_archive_active_trades=YES`); if it fails no contract is deployed. After the Fly deploy, "Rotate escrow state" stops the machines, moves the Mongo collections to `archive_<chainId>_<oldEscrow>_*` names, handles the Redis DLQ/checkpoint keys and switches the registry `ROTATING` -> `ACTIVE` (the commit point).
- **Interrupted rotation (`ROTATING`)**: the full deploy stops without deploying a contract. Resume with `rotate-escrow.yml` `mode=rotate`, `old_escrow_address=<old>`, `dry_run=false`.
- **Rollback**: `mode=restore`, `archive_id=<chainId>:<0x old>`, `confirm=RESTORE <0x old>`, `dry_run=false`.
- `JWT_SECRET`/`MASTER_ENCRYPTION_KEY` are not in the environment of `rotate-escrow.yml` or the rotation steps (PII is not decrypted). `dry_run` defaults to `true`: nothing is written and no machine is stopped.

## Revenue vault + rewards (`deploy_rewards`)

Default `false`: rewards is a go-live decision (see `REWARDS_ROLLOUT.md`) and `vault.setRewards` is one-shot; creating a new vault/rewards on every full deploy would silently orphan the old ones. With `true`, `deployRewards.js` runs in the same job after the escrow:

1. `ArafRevenueVault(escrow, FINAL_TREASURY_ADDRESS, deployer)` → `ArafRewards(escrow, vault, deployer)`.
2. `vault.setRewards(rewards)` (**irreversible**, `RewardsAlreadySet`), `setSupportedToken(USDT/USDC)`, `rewardBps == 4000` check.
3. Vault and rewards ownership is transferred to `FINAL_OWNER_ADDRESS` and re-read on chain. Ownable is **single-step** (not Ownable2Step): a transfer to a wrong address cannot be undone. The log states whether the final owner has code (multisig or EOA). If the wiring fails midway the manifest stays `status: "pending"` and the error output prints the addresses and "deployer still owner".
4. Manifest `deployments/base-sepolia-rewards.json`; the addresses are read from it and written to Fly (`ARAF_REVENUE_VAULT_ADDRESS`, `ARAF_REWARDS_ADDRESS`) and Vercel (`VITE_REVENUE_VAULT_ADDRESS`, `VITE_REWARDS_ADDRESS`); with `GH_VARIABLES_TOKEN` they are also saved as repository variables.

**Safety lock** (before any tx). The CI runner is a fresh checkout every run and manifests are not carried over, so in CI **the real anchor is the repository variables** (`ARAF_REVENUE_VAULT_ADDRESS`/`ARAF_REWARDS_ADDRESS`). Without `GH_VARIABLES_TOKEN` the workflow cannot write them and the next run's lock CANNOT see the previous rewards deploy: define the token or run the `gh variable set` lines from the summary right away. The on-chain checks only add assurance when an address exists in the variables (or a local manifest).
- "Validate required config": with `deploy_rewards=true`, if `ARAF_REVENUE_VAULT_ADDRESS`/`ARAF_REWARDS_ADDRESS` is set, the job stops BEFORE the escrow deploy. `FINAL_TREASURY_ADDRESS` is required.
- `deployRewards.js` stops if this network's rewards manifest exists (including `pending`; local), the variable's vault has `rewards()` set (staticcall), the variable's rewards address has code, or `escrow.treasury()` is a vault already wired to rewards.
- A deliberate redeploy needs `confirm_redeploy_rewards=YES` (exact, uppercase). The old vault/rewards are orphaned; their balances stay with the old owner.
- If the manifest and the variables conflict (without confirmation) address resolution fails.

**Binding check** (`.github/scripts/check-rewards-binding.js`, `eth_call`): `vault.escrow() == ESCROW`, `rewards.escrow() == ESCROW`, `rewards.revenueVault() == vault`. A read (RPC) error is **not** a mismatch: transient errors are retried, then `BASE_SEPOLIA_RPC_URL_FALLBACKS`; if it still cannot be read both modes stop with `::error::` and nothing is cleared. On a real mismatch:
- Full deploy, `deploy_rewards=true`: mismatch is `::error::`.
- Full deploy, `deploy_rewards=false`: every run creates a NEW escrow, so the variables' vault/rewards are almost always bound to the old escrow. On mismatch the job does NOT stop (the escrow deploy already happened; no half-finished run); vault/rewards are not given to Fly or Vercel, the Fly `ARAF_REVENUE_VAULT_ADDRESS`/`ARAF_REWARDS_ADDRESS` secrets are unset, the Vercel build gets empty `VITE_REVENUE_VAULT_ADDRESS`/`VITE_REWARDS_ADDRESS`, and the summary says the vault/rewards are not bound to this escrow and to re-run with `deploy_rewards=true`.
- Runtime workflow: mismatch is `::error::` (no contract deploy, stopping is safe); this also catches an `araf_escrow_address` override mixed with the variable's vault.

**Manual steps** (NOT done by the workflow): the escrow is owned by `FINAL_OWNER_ADDRESS` (multisig), so only the owner can call `escrow.setTreasury(vault)`. Run `REWARDS_OP=verify`, then `CONFIRM_TREASURY_SWITCH=true EXPECTED_CURRENT_TREASURY_ADDRESS=<treasury> REWARDS_OP=switch-treasury` (see `DEPLOYMENT_GUIDE.md` §7). `setTreasury` only accepts a contract whose `escrow()` getter returns this escrow (otherwise `TreasuryEscrowMismatch`); the owner cannot switch back to an EOA or an arbitrary address, but can still assign a contract of its own that returns this escrow (K8, documented owner power).

The escrow is **born paused** by the contract (the workflow sends no pause tx). `escrow.unpause()` only succeeds while `escrow.treasury()` is a vault wired to this escrow; otherwise it reverts with `TreasuryEscrowMismatch(treasury)`. Opening order: verify → switch-treasury → confirm `escrow.treasury() == vault` → `escrow.unpause()` from the multisig. Until then create/fill revert (`whenNotPaused`).


## Farcaster / Base mini app

- The workflow passes `VITE_PUBLIC_URL=https://$FRONTEND_DOMAIN` to the Vercel build; the build generates the `fc:miniapp` meta tags and `/.well-known/farcaster.json` from it.
- The `accountAssociation` signature is bound to the domain, so it must be regenerated for every new `FRONTEND_DOMAIN`: deploy once, open the Farcaster developer tools (Manifest tool) or the Base Build manifest tool, enter the domain, sign with the Farcaster account, and copy the three values.
- Store them as GitHub variables `FARCASTER_ACCOUNT_ASSOCIATION_HEADER`, `FARCASTER_ACCOUNT_ASSOCIATION_PAYLOAD`, `FARCASTER_ACCOUNT_ASSOCIATION_SIGNATURE` (all three or none), optionally `VITE_BASE_APP_ID`, then re-run the frontend deploy. Without them farcaster.json is emitted without `accountAssociation` (the app still works; mini app verification will not pass).

## Notes

- Testnet KMS exception: with `NODE_ENV=production` + `EXPECTED_CHAIN_ID=84532` + `ALLOW_ENV_KMS_ON_TESTNET=yes`, `KMS_PROVIDER=env` is accepted (the backend exception exists on the main branch: `backend/scripts/services/encryption.js`; the RPC is also verified to be 84532). Mainnet requires AWS/Vault KMS.
- The frontend requires the `VITE_TARGET_CHAIN=base-sepolia` flag (exists on the main branch: `frontend/src/app/chainPolicy.js`; the workflow supplies it as a Vercel build-env); without it, a prod build connects only to Base Mainnet.
- The deployment block is not in the `deploy.js` output; the workflow reads it from the `deployTxHash` receipt.
- Secret values must not contain spaces/quotes/`#` (`flyctl secrets import` dotenv format).
- Contract verify (Basescan) is **experimental**: in a full deploy, `contracts/scripts/verify.js` runs with `verify_contracts=true` (default false) + `ETHERSCAN_API_KEY` (Etherscan V2, plus Sourcify fallback); it verifies the libraries (`ArafReputationLib`, `ArafSettlementLib`) and the linked `ArafEscrow`, with constructor arguments read from the deploy manifest. The step runs AFTER the Fly deploy, rotation and health, is `continue-on-error: true` and has its own 12-minute timeout, so if it fails the deploy is unaffected; in that case verify manually: `npm --prefix contracts run verify:base-sepolia` (needs `BASE_SEPOLIA_RPC_URL` and `ETHERSCAN_API_KEY` in `contracts/.env`).
- Rewards: use `deploy_rewards=true` in the full deploy (see above) or deploy manually and set the `ARAF_REVENUE_VAULT_ADDRESS`/`ARAF_REWARDS_ADDRESS` variables; the workflows pass them to the backend and frontend. With `deploy_rewards=false` the full deploy creates a new escrow while the variable's vault stays bound to the old escrow (`vault.escrow` is immutable); the binding check catches this and clears the runtime values (see above).
- `ETHERSCAN_API_KEY` is only used by the verify step and never sent to the backend.
- Worker checkpoint reset: the backend keeps its event checkpoint in Redis under fixed keys (`worker:last_block`, `worker:last_safe_block`) that do not depend on the escrow address, and a stored checkpoint overrides `ARAF_DEPLOYMENT_BLOCK`. After `flyctl deploy`, the full deploy therefore stops all Fly machines, verifies they are `stopped` (up to 3 attempts), deletes ONLY those two keys and starts the machines again (also on failure; only those that were running at the start). On a first install `.github/scripts/reset-worker-checkpoint.sh` does this (`REDIS_URL` over TLS; only the deleted-key count is logged); when the registry is `ACTIVE` the same two keys are written to the manifest and deleted in the rotation step (`rotate-escrow-state.sh`). The new process then starts from `ARAF_DEPLOYMENT_BLOCK`. The runtime workflow does not do this.
