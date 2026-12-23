# Araf Governance Readiness — Owner-Controlled Surfaces

> Scope: `ArafEscrow.sol`, `ArafRevenueVault.sol`, `ArafRewards.sol`, and deploy/configure/switch scripts.
>
> This document does **not** change runtime behavior; it separates implemented on-chain guards from recommended operational controls.

## 1) Baseline governance principles

### Implemented guards
- Owner-only functions are protected by Solidity `onlyOwner`.
- Pause/unpause surfaces use OpenZeppelin `Pausable` and only stop specific new-entry flows: in `ArafEscrow` only `createSellOrder` / `createBuyOrder` / `fillSellOrder` / `fillBuyOrder`; order cancellation and every trade exit path (release, cancel, ping/autoRelease, challenge, settlement, burn, `expirePaymentWindow`) ignore pause. `ArafEscrow` is born paused (constructor `_pause()`), and its `unpause()` reverts with `TreasuryEscrowMismatch(treasury)` unless the current treasury is a vault wired to this escrow (the same check as `setTreasury`), on every unpause. Vault and rewards pause scope is listed in the tables below.
- Some parameters have contract-level bounds, including fees, cooldowns, reward bps, token config, and reputation policy values: fee ≤ 2000 bps per side; cooldown ≤ 30 days; `rewardBps` 4000–7000; token decimals 1–18 and equal to the token's own `decimals()`, all four tier caps non-zero; `cleanPeriod` 7–365 days, `baseBanDuration` 1 s–365 days, `banRiskPointsThreshold` between 1 and `tierMaxRiskPoints[0]`, every point delta ≤ the ban threshold; tier thresholds with ascending `minSuccessfulTrades`, descending `maxRiskPoints` and `maxRiskPoints[0] ≥ banRiskPointsThreshold`.
- `renounceOwnership()` is inherited from OpenZeppelin `Ownable` and is not disabled in any of the three contracts; calling it locks every owner surface permanently. It must not be called in production.
- The deploy script enforces separation between `FINAL_OWNER_ADDRESS` and `TREASURY_ADDRESS` in public/custom deployment modes.
- Rewards treasury switching is isolated in a separate script with explicit environment confirmation.

### Operational recommendations — not automatic code guarantees
- The production owner should be a multisig or equivalent operational control, **not a personal hot wallet**.
- This repository does not automatically deploy a multisig or timelock. Any such control must be independently deployed and verified before use.
- For public/custom deployments, **final owner** and **treasury** should be separated.
- Config changes should be announced in advance, logged with a change ticket/runbook, and verified afterward with on-chain getters/events.
- Reward/treasury switching must not be bundled with initial deployment; it should happen only after smoke and verification in a separate change window.

## 2) Common change process

Every owner-controlled change should follow at least this process:

1. **Announcement**: purpose, contract, function, parameters, expected impact.
2. **Pre-check**: current on-chain values, owner address, treasury/funding addresses, token decimals, and chain id.
3. **Execution**: single-purpose transaction through multisig/operational control.
4. **Post-check**: getter/event/manifest/backend readiness verification.
5. **Log**: tx hash, block, old value, new value, approvers, rollback/mitigation note.

## 3) ArafEscrow.sol owner surfaces

| Function | Who should hold authority? | Expected production control model | Risk if misconfigured | Recommended pre-change checks | Recommended post-change verification |
|---|---|---|---|---|---|
| `transferOwnership(address)` | Final protocol owner | Multisig/equivalent; not a personal hot wallet | Loss of all owner surfaces or concentration under one person | New owner address, multisig threshold, chain, non-zero, separated from treasury? | `owner()` shows new address; manifest/runbook updated |
| `setTreasury(address)` | Final owner multisig | Separate change window; explicit approval for vault switch | Protocol revenue of new trades routed to wrong address; rewards/vault wiring can break. Affects only trades created after the call: each trade pins the treasury at creation (`tradeTreasury(tradeId)`), so open trades keep paying their pinned treasury until they close. One-way: the constructor accepts an EOA treasury, but once changed with `setTreasury` the treasury can never return to an EOA/multisig | Current `treasury()`, target vault/treasury, target `escrow()` must equal the escrow address (otherwise `TreasuryEscrowMismatch`), `EXPECTED_CURRENT_TREASURY_ADDRESS`, vault wiring, smoke/verify results | `treasury()` target address; `tradeTreasury(id)` of a trade opened after the switch equals the target; revenue event/smoke; backend config updated |
| `setFeeConfig(uint256,uint256)` | Final owner multisig | Announced parameter change | Excessive fees, user trust loss, snapshot confusion on active trades | Current `getFeeConfig()`, max 2000 bps guard, economic analysis, UI/env impact | `getFeeConfig()` new values; `FeeConfigUpdated`; new-order snapshot test |
| `setCooldownConfig(uint256,uint256)` | Final owner multisig | Anti-sybil/risk approval | Users can be unnecessarily blocked or sybil protection weakened | Current `getCooldownConfig()`, max cooldown guard, tier impact, support plan | `getCooldownConfig()` new values; `CooldownConfigUpdated`; taker-entry smoke |
| `setTokenConfig(address,bool,bool,bool,uint8,uint256[4])` | Final owner multisig | Token onboarding/offboarding runbook; supplied decimals are checked on-chain against the token's `decimals()` (mismatch/failed call → `InvalidDecimals`) | Wrong token, decimals, direction flags, or tier limits can cause fund/revert/market outages | Token contract, decimals, supported/sell/buy flags, tier max array, liquidity, frontend/backend env alignment | `getTokenConfig()` (including `decimals` and `tierMaxAmountsBaseUnit`), `TokenConfigUpdated`, create/fill smoke |
| `setReputationPolicy(...)` | Final owner multisig | Risk/governance approval | Ban/decay/reward/penalty economics can become unfair or unsafe | Current policy (from event history; no policy getter except `cleanPeriod()`), clean period 7–365 days, ban duration ≤ 365 days, ban threshold ≤ `tierMaxRiskPoints[0]`, deltas ≤ threshold, simulation. Changes only apply to future outcome recordings | `ReputationPolicyUpdated`; sample outcome read-model checks |
| `setReputationTierThresholds(uint32[5],uint32[5])` | Final owner multisig | Risk/governance approval | Tier progression becomes too easy/hard; bond/eligibility economics break | Array ordering, max-risk monotonic rule, ban-threshold fit, sample user calculations | `ReputationTierThresholdsUpdated`; sample `getReputation()` effective tiers |
| `pause()` | Final owner multisig or emergency multisig module | Emergency runbook; reason and scope logged | Only new order creation and fills stop; order cancellation and every exit path of open trades keep working; user panic/support load | Incident definition, impacted flows, close flows remain available?, comms copy | `paused()==true`; create/fill reverts; close/read smoke |
| `unpause()` | Final owner multisig | Incident closure approval | Reopening before root cause fix can repeat exploit/outage | Root cause, patch/config verification, smoke, monitoring; `escrow.treasury()` must be the vault wired to this escrow, otherwise `unpause()` reverts with `TreasuryEscrowMismatch` (also the first launch after deploy) | `paused()==false`; create/fill smoke; incident log closed |

**Per-trade treasury pinning (BLG-FL-0001) and its risk.** `ArafEscrow` writes the current `treasury` into
`tradeTreasury(tradeId)` when a trade is created; every protocol revenue transfer of that trade (fees, penalties,
decay, `burnExpired`) and the vault hook calls go to that pinned address. A later `setTreasury` therefore cannot
block or collect the funds of open trades. The trade-off: if the token blacklists a trade's pinned treasury, or
that treasury's revenue hook reverts, every exit of that trade that sends a non-zero amount to the treasury reverts
(release, auto-release, settlement, a fee-bearing PAID/CHALLENGED cancel, `burnExpired`). The owner can no longer
recover such trades by switching the treasury; a new treasury applies only to new trades. Exits that send nothing to
the treasury keep working: `expirePaymentWindow` (treasury share is 0) and a mutual cancel while LOCKED (no fee, no
decay). After a switch, the old vault keeps receiving revenue from trades opened before it; keep it operational and
monitored until those trades are closed.

## 4) ArafRevenueVault.sol owner surfaces

| Function | Who should hold authority? | Expected production control model | Risk if misconfigured | Recommended pre-change checks | Recommended post-change verification |
|---|---|---|---|---|---|
| `transferOwnership(address)` | Rewards/vault governance owner | Multisig/equivalent | Vault treasury/reward settings are lost | New owner multisig, manifest, non-zero | `owner()` verification |
| `setRewardBps(uint256)` | Rewards governance owner | Announced reward split change | Treasury/reward split deviates from expectations; sustainability risk | Current `rewardBps`, 4000–7000 guard, budget analysis, mainnet checklist target | `rewardBps()`, `RewardBpsUpdated`, revenue split smoke |
| `setFinalTreasury(address)` | Rewards/vault governance owner | Treasury ops approval | Treasury share withdrawn to wrong address | Target address, accounting approval, non-zero | `finalTreasury()`, `FinalTreasuryUpdated`, optional small withdraw smoke |
| `setRewards(address)` | Rewards/vault governance owner | Only verified ArafRewards address; **set-once** (second call reverts `RewardsAlreadySet`), the owner cannot repoint rewards later | Reward reserve allocation power goes to wrong contract | Rewards address, `rewards.revenueVault()==vault`, manifest, verify script | `rewards()`, `RewardsUpdated`, allocation dry/smoke |
| `setSupportedToken(address,bool)` | Rewards/vault governance owner | Token support runbook | Revenue/funding opens/closes for wrong token | Token address, decimals/env, escrow token config alignment | `supportedToken(token)`, `SupportedTokenUpdated` |
| `setProductPool(bytes32,bool,string)` | Rewards/vault governance owner | Product/campaign ops approval | Sponsor funding goes to wrong campaign; analytics misleading | `productId`, metadata URI, enabled flag, campaign owner | `productPools(productId)`, `ProductPoolUpdated` |
| `withdrawTreasuryShare(address,uint256,address)` | Treasury ops multisig | Accounting-controlled withdrawal | Wrong recipient or amount; treasury reserve reduced | `treasuryReserve`, recipient, amount, supported token, accounting approval | `TreasuryShareWithdrawn`, balance/reserve deltas |
| `withdrawTreasuryShareToFinal(address,uint256)` | Treasury ops multisig | Preferred production withdrawal | Funds go to wrong address if final treasury is wrong | `finalTreasury`, reserve, amount, accounting approval | Event recipient is `finalTreasury`; balances |
| `pause()` / `unpause()` | Rewards/vault governance owner | Emergency runbook | Only sponsor funding (`fundGlobalRewards`, `fundProductRewards`) stops. The escrow revenue hooks (`noteEscrowRevenueIntent`, `onArafRevenue`) and `transferEpochAllocation` are deliberately not pausable, so a vault pause cannot block escrow exits or epoch finalize/allocation | Incident, current escrow treasury target, rewards state | `paused()`, sponsor funding reverts; revenue hook and allocation smoke keep working |

## 5) ArafRewards.sol owner surfaces

| Function | Who should hold authority? | Expected production control model | Risk if misconfigured | Recommended pre-change checks | Recommended post-change verification |
|---|---|---|---|---|---|
| `transferOwnership(address)` | Rewards governance owner | Multisig/equivalent | Epoch allocation/finalization/sweep authority lost | New owner, manifest, threshold | `owner()` verification |
| `allocateEpochRewards(uint256,address,uint256)` | Rewards governance owner | Epoch allocation runbook | Wrong epoch/token/amount; reward reserve depletion or wrong claimable state | Epoch state, `epochTokenFinalized=false`, vault reserve/external funding, token supported, totalWeight | `epochRewardPool`, `epochTokenAllocated`, `EpochRewardAllocated`, vault reserve delta |
| `finalizeEpochToken(uint256,address)` | **Permissionless** (not an owner power) | Anyone calls it once the recording window (epoch end + claimDelay) closes; pulls epoch-targeted sponsor funding into the pool | Owner cannot delay claims | — | `epochTokenFinalized`, `EpochTokenFinalizedEvent`, claimable smoke |
| `sweepEpochDust(uint256,address)` | **Permissionless**, no recipient choice | After the claim window the remainder rolls into the current epoch pool | Unclaimed rewards cannot be pulled to treasury | `epochTokenFinalized`, claim window, claimed weight | `EpochDustRolledOver`, pool conservation |
| `pause()` / `unpause()` | Rewards governance owner | Emergency runbook | Only owner allocation stops; outcome recording, finalize and claim ignore pause (no censorship / sweep lever) | Incident, pending claims, allocation state, user comms | `paused()`, record/claim behavior smoke |

## 6) Deploy/configure/switch script governance surfaces

| Script / surface | Who should hold authority? | Expected production control model | Risk if misconfigured | Recommended pre-change checks | Recommended post-change verification |
|---|---|---|---|---|---|
| `contracts/scripts/deploy.js` — deploy `ArafReputationLib` + `ArafSettlementLib`, linked `ArafEscrow` constructor `treasury`, then `setTokenConfig(...)`, then `transferOwnership(FINAL_OWNER_ADDRESS)` | Treasury ops for treasury; governance multisig for final owner | `CONFIRM_PUBLIC_DEPLOY=yes` on public chains; public/custom deploy must end with final owner separated from treasury | Constructor treasury or token config is wrong, or ownership remains with deployer/hot wallet | `TREASURY_ADDRESS`, `FINAL_OWNER_ADDRESS`, `CONFIRM_PUBLIC_DEPLOY`, token envs, decimals, tier max arrays, chain id, separation | `escrow.treasury()`, `escrow.owner()`, `getTokenConfig(...)`, deployment manifest, ownership transfer log |
| `contracts/scripts/deployRewards.js` — `ArafRevenueVault(..., finalTreasury, owner)`, `ArafRewards(..., owner)`, `vault.setRewards(...)`, `vault.setSupportedToken(...)` | Rewards governance/deploy ops; final treasury under treasury/accounting control | Vault/rewards deploy + initial wiring only; **no escrow treasury switch** | Wrong vault/rewards owner, wrong final treasury, wrong supported token, or accidental fresh public escrow deployment | `FINAL_OWNER_ADDRESS`, `FINAL_TREASURY_ADDRESS`, `ARAF_ESCROW_ADDRESS`, USDT/USDC envs, `CONFIRM_FRESH_ESCROW_DEPLOY`, manifest overwrite guard `CONFIRM_OVERWRITE_REWARDS_MANIFEST` | Manifest addresses, `vault.owner()`, `rewards.owner()`, `vault.finalTreasury()`, `vault.rewards()`, supported tokens, `rewardBps=4000` |
| `contracts/scripts/rewardsOps.js` (configure) — `vault.setRewards(...)`, `vault.setSupportedToken(...)` | Rewards governance ops | Wiring-only post-deploy configure; treasury switch explicitly forbidden | Configure step accidentally becomes a treasury switch or wires wrong rewards/token addresses | Env/manifest addresses, no `CONFIRM_SWITCH_TREASURY_TO_VAULT`, owner authority for vault, token envs | `vault.rewards()`, `supportedToken(usdt/usdc)`, no `escrow.treasury()` change |
| `contracts/scripts/rewardsOps.js` (verify) — read-only owner-readiness verification | Read-only ops | Go-live readiness verification, not an authority-changing transaction | Missing/mismatched owner, treasury, rewards, or token wiring goes unnoticed | Env/manifest addresses, optional `EXPECT_ESCROW_TREASURY_ADDRESS`, RPC/chain id | OK/fail outputs; `vault.owner`, `rewards.owner`, `rewardBps=4000`, token support, optional treasury match |
| `contracts/scripts/rewardsOps.js` (switch-treasury) — `escrow.setTreasury(vault)` | Final owner multisig | Separate explicit change window; `CONFIRM_TREASURY_SWITCH=true` | Escrow treasury switches to wrong vault; revenue redirect risk | Vault/rewards/escrow wiring (`vault.escrow()` must equal the escrow address, otherwise `TreasuryEscrowMismatch`), token support, `rewardBps` (the script requires 4000 for go-live; anything else needs `ALLOW_NON_4000_REWARD_BPS=true`), `EXPECTED_CURRENT_TREASURY_ADDRESS`, smoke/verify complete; switching is one-way (no return to an EOA/multisig treasury) | `escrow.treasury()==vault`, revenue-hook smoke, readiness log |
| `contracts/scripts/smokeRewards.js` — local `vault.setRewards(...)`, `vault.setSupportedToken(...)`, guard checks for `setRewardBps(...)` | Deploy/QA ops only | Validation-only; not used for production governance changes | Public smoke can mislead or mutate state if run with production owner credentials | Local/staging? if public, `CONFIRM_PUBLIC_SMOKE=yes`; confirm addresses/signers are not production governance addresses | Smoke output; confirm no production owner state changed |

## 7) Go-live governance gates

These gates are kept in the single master list (Turkish): [MAINNET_READINESS_CHECKLIST.md §7](../TR/MAINNET_READINESS_CHECKLIST.md#7-mainnet-açılış-listesi).
