# PII Encryption HKDF Migration Runbook

> Scope: encrypted PII payloads produced by `backend/scripts/services/encryption.js`.
>
> This is a **migration/runbook requirement**. The code now uses Node.js native `crypto.hkdf()`, but existing encrypted records are not automatically re-encrypted. Do not run a destructive migration unless format detection, tests, backups, and rollback have been prepared.

## 1) What changed

`ArafEncryption` derives a per-wallet data encryption key (DEK) from the configured master key and the normalized wallet address. The current implementation uses Node.js native `crypto.hkdf("sha256", masterKey, salt, info, 32)` with:

- salt: `sha256("araf-pii-salt-v1:<normalized-wallet>")`
- info: `"araf-pii-dek-v1"`
- output: 32-byte AES-256-GCM key

The previous implementation used two chained HMAC operations instead of RFC 5869-compatible HKDF. AES-GCM payload framing stayed the same (`iv` + `authTag` + `ciphertext` as hex), so old and new payloads can look identical at the storage-format level.

### 1.1) Master key sources (`KMS_PROVIDER`)

The master key is resolved once per process (in-memory cache) and must be exactly 32 bytes. The cache is zeroed on shutdown (`clearMasterKeyCache`, `app.js:358`). An empty `KMS_PROVIDER` defaults to `env`; an unknown value throws (`encryption.js:125`, `:292`).

- `env` — `MASTER_ENCRYPTION_KEY`: must be at least 64 characters and the **first 64 characters must all be hex**; only the first 64 characters are used. A short value throws "missing or too short", a non-hex character throws "must contain only hex characters (first 64 chars)" (so a non-hex character cannot silently yield a short buffer) (`encryption.js:136-143`). **Development only**; production rejects it with a `SEC-01 BLOCKER` error (except the narrow exception below).
  - **Testnet exception:** if `NODE_ENV=production` + `EXPECTED_CHAIN_ID=84532` + `ALLOW_ENV_KMS_ON_TESTNET=yes` are **all** true, `env` is accepted in production and a large warning is logged on every start. The startup self-test then verifies that the RPC really is chain 84532: it retries transient errors (429, network) at 1/3/9 s, and startup stops on a different chain or when `BASE_RPC_URL` is missing (the error may carry `SEC01_WRONG_CHAIN` / `definitiveWrongChain`) (`encryption.js:69-98`, `:307-361`). There is no exception on mainnet (8453). Real PII must not be entered.
- `aws` — `AWS_ENCRYPTED_DATA_KEY` (base64 `CiphertextBlob`) decrypted with AWS KMS (`AWS_REGION`, default `eu-west-1`). `AWS_KMS_KEY_ARN` is not read by the code. The call times out after 10 s; while the cache is empty, concurrent requests share one KMS Decrypt call (single-flight); a result that is not exactly 32 bytes is rejected; the buffer returned by KMS is zeroed (`encryption.js:29-30`, `:164-217`).
- `vault` — HashiCorp Vault Transit: the **fixed wrapped data key** `VAULT_ENCRYPTED_DATA_KEY` (`vault:v1:…`) is decrypted through `transit/decrypt/<VAULT_KEY_NAME>` (`VAULT_ADDR`, `VAULT_TOKEN`; key name default `araf-master-key`). The call times out after 10 s; the Vault response body is never put in the error message, only the HTTP status code. The wrapped key must be created once and kept: generating a new data key per start would make all existing PII undecryptable, so a missing `VAULT_ADDR`, `VAULT_TOKEN` or `VAULT_ENCRYPTED_DATA_KEY` fails closed (`encryption.js:243-289`).

### 1.1.1) Startup self-test and degraded mode (`KMS_UNAVAILABLE_DEGRADED`)

- The self-test (`runProductionKmsStartupSelfTest`) runs **before** `connectDB` (`app.js:444`, `:452`). It is skipped unless `NODE_ENV=production`. In production: for `env` the SEC-01 rule (plus the RPC chain check under the exception); for `aws`/`vault` the presence of the required variables; then it resolves the key and checks it is 32 bytes (`encryption.js:374-412`).
- If the self-test fails with a **transient** RPC error (e.g. 429, network), the process does not exit: it enters degraded mode and `blockKeyLoadingUntilSelfTest()` closes key loading. The cache is cleared and `_getMasterKey` throws an error with `code: "KMS_UNAVAILABLE_DEGRADED"`, so no encryption or decryption can happen (fail-closed) (`app.js:446-450`, `encryption.js:52-55`, `:120-124`).
- The gate opens only when the self-test re-verifies the chain successfully (the first step of the recovery loop is `sec01_kms`); there is no other bypass. A failed retry leaves the gate closed (`app.js:492-493`, `encryption.js:364-372`).
- If the cache is invalidated while an AWS call is in flight (`clearMasterKeyCache` / `blockKeyLoadingUntilSelfTest`), that call also fails with `KMS_UNAVAILABLE_DEGRADED` and its result is not written to the cache (`encryption.js:197-202`, `:210-214`).
- Non-transient errors (wrong chain, missing/invalid configuration, unknown provider) do not take this path; the process exits (`app.js:447`).

### 1.2) Purpose-separated HMAC (fingerprints and IP hashes)

Besides the per-wallet DEK, the same master key derives purpose-separated HMAC keys with HKDF-SHA256: salt `sha256("araf-hmac-salt-v1")`, info `"araf-hmac:<purpose>"`, output 32 bytes. The digest is `HMAC-SHA256(key, value)` (hex). Purposes in use:

- `payout-fingerprint` — payout-profile fingerprint (`User.payout_profile.fingerprint.hash`, scheme **`hmac-v1`**), computed over the key-sorted, trimmed JSON of the payout details. The input does not include the wallet, so identical details hash identically across wallets; without the master key the hash cannot be brute-forced from the low-entropy IBAN space.
- `chargeback-ip` — caller IP of `POST /api/trades/:id/chargeback-ack` (`chargeback_ack.ip_hash`).

Fingerprint schemes (`payout_profile.fingerprint.hash_scheme`):

| Scheme | Meaning |
|---|---|
| `hmac-v1` | Current. Written for every new/updated profile. |
| `sha256` (or missing/`null`) | Legacy unsalted SHA-256. Never written for new records; only kept as a comparison path (`payoutFingerprintMatches`). |

`PUT /api/auth/profile` computes **both** sides (existing and incoming details) with the HMAC scheme before comparing, so a legacy `sha256` record is upgraded to `hmac-v1` on the first save without a false "bank profile changed" signal. The lock-time snapshot copies only the hash (`payout_snapshot.<role>.fingerprint_hash_at_lock`), not the scheme, so snapshots taken before and after the upgrade are not comparable to each other.

## 2) Stored fields that may be affected

Any field encrypted with `encryptField(...)` before the HKDF change may require migration:

| Collection / document | Field | Notes |
|---|---|---|
| `users` | `payout_profile.payout_details_enc` | Encrypted JSON payout details for the wallet owner. |
| `users` | `payout_profile.contact.value_enc` | Optional encrypted Telegram/email/phone contact value. |
| `trades` | `payout_snapshot.maker.payout_details_enc` | Encrypted payout snapshot copied at lock time. |
| `trades` | `payout_snapshot.maker.contact_value_enc` | Optional encrypted maker contact snapshot. |
| `trades` | `payout_snapshot.taker.payout_details_enc` | Encrypted payout snapshot copied at lock time. |
| `trades` | `payout_snapshot.taker.contact_value_enc` | Optional encrypted taker contact snapshot. |
| `trades` | `evidence.receipt_encrypted` | Encrypted receipt/base64 payload. Cleared by retention once the trade is terminal and `receipt_delete_at` (terminal time + 24h for `RESOLVED`/`CANCELED`, + 30 days for `BURNED`) has passed. |

Non-encrypted metadata such as `rail`, `country`, fingerprint hashes, profile version, timestamps, and bank-change counters is not re-encrypted by this migration. Payout snapshots (`payout_snapshot.*`, including `fingerprint_hash_at_lock`) are wiped by the retention job 30 days after the lock once the trade is terminal (`jobs/cleanupSensitiveData.js`). For archived trade collections (`archive_<chainId>_<escrow>_trades`), `jobs/archiveRetention.js` clears the same fields with no status filter; the deadline is `min(existing delete_at, _archive.archived_at + 30 days)` and encrypted fields are never decrypted by this job.

Hash-type fields (`payout_profile.fingerprint.hash`, `payout_snapshot.*.fingerprint_hash_at_lock`, `chargeback_ack.ip_hash`) are not ciphertext, but they depend on the master key (section 1.2). They are unaffected by the HKDF DEK change (that change only touches the `*_enc` fields above), yet they do change if the master key is ever rotated.

## 3) Safe old-payload detection

There is no reliable byte-level version marker in the current ciphertext format. A hex string with valid length can be either old or new because both use AES-256-GCM framing.

Use a read-only diagnostic approach first:

1. Work from a database snapshot or staging clone, never directly on production.
2. Select only record ids, owner wallet addresses, field paths, ciphertext length, and timestamps.
3. Attempt decrypt with the **current HKDF derivation** using the expected owner wallet.
4. Treat authentication failure as `current_hkdf_failed`, not as proof of corruption.
5. If an old derivation diagnostic exists, run it only in staging and report aggregate counts such as:
   - `current_hkdf_ok`
   - `legacy_derivation_ok`
   - `both_failed`
   - `missing_or_empty`
6. Never log plaintext, decrypted JSON, receipt contents, raw ciphertext, master keys, DEKs, or KMS responses.

Because there is no embedded `kdf_version`, the safest production marker should be added only after successful re-encryption, for example an internal migration ledger keyed by collection/id/field or a future schema field such as `encryption.kdf_version`. Do not infer migration state from ciphertext shape alone.

## 4) Staging migration procedure

1. **Freeze assumptions**
   - Confirm the exact commit that introduced native `crypto.hkdf()`.
   - Confirm the active `KMS_PROVIDER` and master-key material source used for the staging clone.
   - Confirm wallet-address ownership rules for every affected field.

2. **Backup and clone**
   - Take a production backup/snapshot.
   - Restore into staging with production-like KMS access controls.
   - Disable outbound user notifications and any job that could mutate PII while testing.

3. **Run read-only inventory**
   - Count affected fields by collection and field path.
   - Count empty/null fields separately.
   - Count current-HKDF decrypt successes/failures without printing plaintext.

4. **Build a tested migration tool before any write**
   - The first version must be read-only diagnostic.
   - Write mode must require an explicit environment guard, dry-run output, and a backup id.
   - Unit tests must cover current payloads, legacy payloads, malformed hex, wrong-wallet decrypt, missing fields, and idempotency.

5. **Re-encrypt in staging**
   - For records that decrypt with the legacy derivation, decrypt in memory and immediately re-encrypt with current `encryptField(...)`.
   - Zero or discard plaintext buffers/strings as soon as possible.
   - Write only the new ciphertext plus migration metadata/ledger entry.
   - Do not log plaintext or raw ciphertext.

6. **Verify staging**
   - Current code decrypts all migrated fields.
   - Legacy-only diagnostic count drops to zero for migrated scope.
   - PII reveal endpoints work with authorized trade-scoped tokens.
   - Receipt access/retention behavior remains unchanged.
   - Error logs and app logs contain no plaintext PII.

## 5) Rollback plan

- Keep the pre-migration database backup until production verification and retention windows are complete.
- For production, prefer batch-sized writes with an external migration ledger containing record id, field path, old ciphertext hash, new ciphertext hash, timestamp, and operator/change id. Store hashes only, not ciphertext or plaintext.
- If verification fails before traffic is resumed, restore the database snapshot or replay the ledger to replace new ciphertext with the previous ciphertext values from the secure backup process.
- If only a small batch fails, stop the migration, quarantine the batch ids, restore those fields from backup, and keep the app on the pre-migration deployment until root cause is fixed.
- Do not rotate the master key during this HKDF migration unless a separate key-rotation runbook and tests are ready. A rotation would also invalidate every DEK (all `*_enc` fields) and every `hmac-v1` fingerprint / `ip_hash`.

## 6) Production safety checks

Before production migration:

- [ ] Change approved with a named owner, scheduled window, and rollback owner.
- [ ] Verified backup restore in staging.
- [ ] Read-only diagnostic completed with aggregate counts only.
- [ ] Migration write mode has tests and an explicit production confirmation guard.
- [ ] `KMS_PROVIDER=env` is not used in production (except under the documented Base Sepolia exception; never on mainnet).
- [ ] No degraded-mode / `KMS_UNAVAILABLE_DEGRADED` warning at startup; the migration is not started while degraded.
- [ ] App, worker, and migration process use the same KMS provider (for `vault`: the same fixed `VAULT_ENCRYPTED_DATA_KEY`; for `aws`: the same `AWS_ENCRYPTED_DATA_KEY`) and expected chain/environment config.
- [ ] PII endpoints are monitored for decrypt/auth failures without logging plaintext.
- [ ] All logs are checked for PII redaction before and after the migration.
- [ ] Support/comms plan is ready for temporary PII reveal unavailability.

After production migration:

- [ ] Aggregate counts match staging expectations.
- [ ] Sample authorized PII reveal flows succeed without plaintext logs.
- [ ] Receipt retention cleanup still runs.
- [ ] Migration ledger and backup retention dates are recorded.
