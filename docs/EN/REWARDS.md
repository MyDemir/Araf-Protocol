# Proof of Peace Rewards — Full Description of the Reward System (EN)

This document describes the current behaviour of the reward system in code. The contract is authoritative; if this document and the code disagree, the code wins. The rollout plan is a separate document: [REWARDS_ROLLOUT.md](./REWARDS_ROLLOUT.md). Türkçe: [REWARDS.md](../TR/REWARDS.md).

Sources are written as `File:line`. Contracts are under `contracts/src/`. `rewardOutcomeRecorder.js` is under `backend/scripts/jobs/`, `eventListener.js` under `backend/scripts/services/`, `rewards.js` and `admin.js` under `backend/scripts/routes/`, `app.js` under `backend/scripts/`, `runtimeSettingDefs.js` under `backend/scripts/config/`, `RewardsPanel.jsx` under `frontend/src/app/contexts/profile/`, `rewardsOps.js` under `contracts/scripts/`. The tag "(inference)" means the statement is not written on a single line but follows logically from the cited code.

## 1. Summary

Protocol revenue from escrow trades goes to the `ArafRevenueVault` and is split on arrival into two reserves: the reward reserve (`rewardReserve`) and the treasury reserve (`treasuryReserve`) (`ArafRevenueVault.sol:215-219`). Order-child trades of Tier 1 or higher that close with a clean release or a partial settlement produce weight in 30-day epochs for each side that paid a non-zero fee (`ArafRewards.sol:211-212`) (`ArafRewards.sol:187-215`). The owner allocates from the reward reserve to an epoch (`ArafRewards.sol:226-237`), and sponsors can add funds (`ArafRevenueVault.sol:229-259`). After the epoch ends the pool is finalized and each wallet claims its weighted share itself within a short window (`ArafRewards.sol:244-265`). Rewards are not cashback and are not guaranteed.

### Who can do what

| Actor | Can | Cannot |
|---|---|---|
| User | Have a trade recorded (`ArafRewards.sol:165`), finalize (`ArafRewards.sol:273`), claim their own share (`ArafRewards.sol:244-265`), sweep (`ArafRewards.sol:295`) | Take someone else's share; claim outside the window (`ArafRewards.sol:247-249`) |
| Anyone | Record, finalize, sweep, sponsor funding (`ArafRewards.sol:165-179`, `ArafRewards.sol:273`, `ArafRewards.sol:295`, `ArafRevenueVault.sol:229-259`) | Choose recipients, weights or multipliers (`ArafRewards.sol:187`, `ArafRewards.sol:204-215`) |
| Relayer (backend job) | Trigger batch recording (`rewardOutcomeRecorder.js:150`) | Create or change weight (`ArafRewards.sol:187-215`) |
| Owner | Allocate (`ArafRewards.sol:226-231`), `rewardBps` (`ArafRevenueVault.sol:124-128`), withdraw the treasury share (`ArafRevenueVault.sol:261-283`), pause (`ArafRewards.sol:323-324`, `ArafRevenueVault.sol:384-385`) | Withdraw the reward reserve directly; stop recording, finalize, claim or sweep (see section 8) |
| Sponsor | Fund the current or a future epoch (`ArafRevenueVault.sol:321-336`) | Get a refund, choose recipients (`ArafRevenueVault.sol:229-259`) |

## 2. Money flow

```mermaid
flowchart LR
    E[ArafEscrow terminal path] -->|protocol share| V[ArafRevenueVault.onArafRevenue]
    V -->|rewardBps| R[rewardReserve]
    V -->|remainder| T[treasuryReserve]
    S[Sponsor] --> X[externalFundingByEpoch]
    R -->|allocateEpochRewards| P[ArafRewards epochRewardPool]
    X -->|allocation or finalize| P
    P -->|claim| U[User]
    T -->|owner withdraws| H[Treasury]
```

- Escrow sends the protocol share to the current `treasury` address (`ArafEscrow.sol:1362-1373`, `ArafSettlementLib.sol:88`). For revenue to reach the vault, the escrow `treasury` must be the vault.
- Revenue is not only trade fees: release fees and decay (`ArafEscrow.sol:963-968`), mutual-cancel deductions (`ArafEscrow.sol:1336-1344`), partial settlement (`ArafEscrow.sol:1298`), auto-release penalties (`ArafEscrow.sol:1185-1193`) and burns (`ArafEscrow.sol:1113`) also take the treasury path. Payment-window expiry sends nothing to the treasury (`ArafEscrow.sol:918`).
- The vault accepts revenue only from escrow and only when it matches an intent recorded in the same transaction (`ArafRevenueVault.sol:181-208`, `ArafRevenueVault.sol:350-365`). The balance increase must equal the revenue amount exactly (`ArafRevenueVault.sol:208`).
- **Split:** `rewardShare = amount * rewardBps / 10000`, rounded down; the remainder goes to the treasury (`ArafRevenueVault.sol:215-216`). `rewardBps` is within 4000-7000 and starts at 4000 (`ArafRevenueVault.sol:45-46`, `ArafRevenueVault.sol:121`). A change affects later revenue only; the split happens when the revenue arrives (`ArafRevenueVault.sol:124-128`, `ArafRevenueVault.sol:215-219`).
- **Accounting invariant:** when new revenue is booked, the balance must be at least `rewardReserve + treasuryReserve + outstandingExternalFunding + amount` (`ArafRevenueVault.sol:212-213`).
- Vault pause or an unsupported token does not revert revenue intake and does not change the split (`ArafRevenueVault.sol:187-194`).
- **If the hook reverts, the exit reverts:** if a treasury contract rejects the revenue, the whole release/cancel/burn in escrow is rolled back (`ArafSettlementLib.sol:119-130`).
- Tokens transferred directly to the vault or to `ArafRewards` are not booked in any reserve and there is no recovery function (`ArafRevenueVault.sol:261-313`, `ArafRewards.sol:244-312`) (inference).

**Numeric example.** A 1,000 USDT Tier 1+ trade, no decay, sufficient bond, default 15 + 15 bps fees (`ArafEscrow.sol:263-264`), `rewardBps = 4000`:

| Item | Amount |
|---|---|
| Taker fee (15 bps) | 1.5 USDT |
| Maker fee (15 bps) | 1.5 USDT |
| Total arriving at the vault | 3.0 USDT |
| `rewardReserve` (40%) | 1.2 USDT |
| `treasuryReserve` (60%) | 1.8 USDT |

## 3. Epochs and timeline

- An epoch is 30 days: `block.timestamp / 30 days`. It is not a calendar month (`ArafRewards.sol:103`, `ArafRewards.sol:150-152`).
- `claimDelay` is 24 hours and `claimWindow` is 7 days; both are constants (`ArafRewards.sol:104-105`).
- A trade is booked to the epoch of the moment it became terminal (`terminalAt`) (`ArafRewards.sol:188`).
- The **recording window** closes at epoch end + 24 hours; once `block.timestamp >= deadline` nothing can be recorded (`ArafRewards.sol:193`, `ArafRewards.sol:326-328`).
- **Finalize** is open to anyone from that moment, once per epoch and token (`ArafRewards.sol:273-286`).
- The **claim window** runs from epoch end + 1 day to end + 8 days (`ArafRewards.sol:247-249`, `ArafRewards.sol:330-332`).
- A late finalize does not extend the window. If nobody finalizes a token within the window, nobody can claim that token (`ArafRewards.sol:245`, `ArafRewards.sol:249`).
- **Sweep** is open to anyone: immediately if all weight has claimed, otherwise after the window (`ArafRewards.sol:295-301`). The remainder is booked to the pool of the epoch in which sweep is called (`ArafRewards.sol:308-310`).
- **Conservation:** claimed + rolled over = pool. The source epoch's `epochRewardPool` is not zeroed; `epochDustSwept` is set (`ArafRewards.sol:293`, `ArafRewards.sol:303-311`).

```text
|------------- epoch N (30 days) -------------|---- 24 h ---|-------- 7 days -------|
   trades become terminal; recording open       recording     claims open (if         sweep: rest ->
                                                still open    finalized)              current epoch
                                          epoch end      end+24h                end+8 days
                                                         finalize opens
```

## 4. Record, allocate, finalize, claim and roll-over flow

1. **Record** — `recordTradeOutcome(tradeId)` or `recordTradeOutcomes(tradeIds)`. Who: anyone (`ArafRewards.sol:165-179`). Conditions: not recorded before, terminal, order child, not Tier 0, window open (`ArafRewards.sol:182-193`). The single call reverts when a condition fails, the batch call skips that id (`ArafRewards.sol:194-200`). Recording cannot be paused (`ArafRewards.sol:165`, `ArafRewards.sol:173`).
2. **Allocate** — `allocateEpochRewards(epoch, token, amount)`. Who: the Rewards owner only (`ArafRewards.sol:226-231`). Conditions: amount > 0, that epoch/token not finalized, `ArafRewards` not paused (`ArafRewards.sol:230-233`), sufficient reserve (`ArafRevenueVault.sol:306-309`). A past but not yet finalized epoch can also receive an allocation (`ArafRewards.sol:232-233`). There is no automatic allocation.
3. **Finalize** — `finalizeEpochToken(epoch, token)`. Who: anyone. Conditions: recording window closed, not finalized before (`ArafRewards.sol:273-275`). The epoch's pending sponsor funding is pulled into the pool (`ArafRewards.sol:277-282`). After finalize no allocation is possible for that epoch/token (`ArafRewards.sol:233`), even if the pool is empty. A reserve allocation therefore has to be made before finalize.
4. **Claim** — `claim(epoch, token)`. Who: the wallet that holds the weight. Conditions: finalized, inside the window, `totalWeight > 0`, `userWeight > 0`, not claimed before, computed amount > 0 (`ArafRewards.sol:244-258`). Claim cannot be paused (`ArafRewards.sol:244`). Each token is claimed separately (`ArafRewards.sol:255`). The frontend calls finalize before claiming when needed (`RewardsPanel.jsx:131-135`); the backend does not finalize automatically.
5. **Roll over** — `sweepEpochDust(epoch, token)`. Who: anyone. Conditions: finalized, not swept, remainder > 0; window over or all weight claimed (`ArafRewards.sol:295-306`). No recipient can be chosen (`ArafRewards.sol:308-310`).

## 5. Weight formula

`weight = stableNotional × outcomeBps × tierBps / 100,000,000` (`ArafRewards.sol:78`, `ArafRewards.sol:210`). Maker and taker use the same formula (`ArafRewards.sol:210-214`).

| Outcome | Multiplier | Source |
|---|---|---|
| Clean release, ≤ 1 hour from `paidAt` to release | ×2.5 | `ArafRewards.sol:81`, `ArafRewards.sol:342` |
| Clean release, ≤ 24 hours | ×1.5 | `ArafRewards.sol:82`, `ArafRewards.sol:343` |
| Clean release, ≤ 72 hours | ×1.0 | `ArafRewards.sol:83`, `ArafRewards.sol:344` |
| Clean release, > 72 hours or `paidAt = 0` | ×0.5 | `ArafRewards.sol:84`, `ArafRewards.sol:346` |
| Partial settlement | ×0.3 | `ArafRewards.sol:85`, `ArafRewards.sol:349-351` |
| Auto-release, mutual cancel, disputed release, burn, payment-window expiry | 0 (counts as recorded) | `ArafRewards.sol:204-219`, `ArafRewards.sol:353` |

| Tier | Multiplier | Source |
|---|---|---|
| 1 | ×1.0 | `ArafRewards.sol:88` |
| 2 | ×1.1 | `ArafRewards.sol:89` |
| 3 | ×1.2 | `ArafRewards.sol:90` |
| 4 | ×1.3 | `ArafRewards.sol:91` |
| 0 | Cannot be recorded | `ArafRewards.sol:192` |

- Trades that are not order children (direct escrow) cannot be recorded (`ArafRewards.sol:191`, `ArafEscrow.sol:1694`).
- A non-terminal (`NONE`) trade cannot be recorded (`ArafRewards.sol:190`).
- A side whose snapshot shows a paid fee of 0 gets weight 0; the other side is not affected (`ArafRewards.sol:211-212`).
- Weight is **not proportional** to the fee amount; only whether the fee is above zero matters (`ArafRewards.sol:210-212`).
- `stableNotional` is the trade amount (`cryptoAmount`) normalized to 6 decimals (`ArafEscrow.sol:1665-1669`, `ArafEscrow.sol:1685`). It is not the amount left after bleeding. There is no oracle; supported stablecoins are assumed to be 1:1 (inference).
- `totalWeight` and `userWeight` are one per epoch and **shared across all tokens**, while the pool is per token (`ArafRewards.sol:107-111`, `ArafRewards.sol:213-215`, `ArafRewards.sol:257`). The token you traded does not limit which token pool you take a share from.

**Claim amount:** `epochRewardPool × userWeight / totalWeight`, rounded down (`ArafRewards.sol:257`).

**Numeric example.** Two trades recorded in the epoch, fees paid on both sides:

- Trade 1: 1,000 USDT, Tier 2, released within 1 hour: per side `1,000 × 2.5 × 1.1 = 2,750`.
- Trade 2: 2,000 USDT, Tier 1, released after 48 hours: per side `2,000 × 1.0 × 1.0 = 2,000`.
- `totalWeight = 2 × 2,750 + 2 × 2,000 = 9,500` (units simplified; on-chain they carry 6 decimals).
- With a 100 USDT pool, each side of Trade 1 gets 28.947368 USDT and each side of Trade 2 gets 21.052631 USDT. The remaining 0.000002 USDT rolls over via sweep.

## 6. Sponsor funding

- `fundGlobalRewards` and `fundProductRewards` are open to anyone. Conditions: supported token, amount > 0, exact amount received, vault not paused (`ArafRevenueVault.sol:229-259`, `ArafRevenueVault.sol:321-331`).
- A past epoch cannot be targeted (when Rewards is wired to the vault); the current epoch is accepted; **there is no upper bound** (`ArafRevenueVault.sol:324-326`).
- Funds are held in `externalFundingByEpoch` and `outstandingExternalFunding` and decrease as they are paid out. `totalExternalFunding` is a cumulative statistic (`ArafRevenueVault.sol:301-304`, `ArafRevenueVault.sol:333-335`).
- Pending funding is pulled into the pool at finalize at the latest (`ArafRewards.sol:277-282`).
- An allocation (A) consumes sponsor funding (S) first (`ArafRevenueVault.sol:299-310`). Result: if the sponsor came before the allocation the pool is `max(A, S)`, if after it is `A + S`. An operator who wants to add R from the reserve should read `externalFundingByEpoch(epoch, token)` before allocating and pass "pending funding + R".
- **There are no refunds.** Unclaimed sponsor funding rolls into later pools via sweep (`ArafRewards.sol:303-311`).
- A product pool is opened by the owner with `setProductPool` (`ArafRevenueVault.sol:164-175`, `ArafRevenueVault.sol:250`). The money mixes into the general epoch pool; `productFundingByEpoch` is analytics only and creates no eligibility (`ArafRevenueVault.sol:251-256`).

## 7. Dust and unclaimed reward roll-over

- Unclaimed shares and rounding leftovers are computed as `pool - claimed` (`ArafRewards.sol:303-305`).
- When sweep is called, the remainder is added to the same token's pool of the epoch **at the time of the call** (`ArafRewards.sol:308-310`). A late call sends it to a later epoch.
- Sweep is not automatic; if nobody calls it, the money stays in `ArafRewards` (`ArafRewards.sol:295`).
- In an epoch with `totalWeight = 0` and a non-empty pool, claim reverts (`ArafRewards.sol:252`). Recovery: finalize, then sweep without waiting for the window (`ArafRewards.sol:273`, `ArafRewards.sol:299`). Somebody has to make these two calls.
- If the remainder is 0, sweep reverts with `NothingToSweep` (`ArafRewards.sol:306`).

## 8. What the owner can and cannot do

`ArafRevenueVault` and `ArafRewards` use OpenZeppelin `Ownable` (`ArafRevenueVault.sol:24`, `ArafRewards.sol:53`). `setTreasury` and `setFeeConfig` are powers of the `ArafEscrow` owner (`ArafEscrow.sol:1790`, `ArafEscrow.sol:1814`).

### Direct withdrawal: treasury reserve only

- The owner's two withdrawal functions only reduce `treasuryReserve` and are capped by it (`ArafRevenueVault.sol:261-283`).
- There is **no withdrawal or rescue function** for `rewardReserve`, sponsor funding or the `ArafRewards` balance. Three lines move tokens out of the vault: the two treasury withdrawals (`ArafRevenueVault.sol:271`, `ArafRevenueVault.sol:281`) and the allocation, which goes only to the wired Rewards contract (`ArafRevenueVault.sol:296`, `ArafRevenueVault.sol:312`). The only line that moves tokens out of `ArafRewards` is the payment to the claiming wallet (`ArafRewards.sol:262`).
- `setRewards` is single use (`ArafRevenueVault.sol:142-156`). The check is that the address has code and returns this vault from `revenueVault()`; the contract comment states that this alone does not stop a fake contract (`ArafRevenueVault.sol:145-153`). The wired address should therefore be verified on-chain (`rewardsOps.js:57`).

### The owner's other powers

| Power | Limit | Source |
|---|---|---|
| `setRewardBps` | 4000-7000, forward only | `ArafRevenueVault.sol:124-128` |
| `allocateEpochRewards` | reserve and finalize conditions | `ArafRewards.sol:226-237` |
| `withdrawTreasuryShare`, `withdrawTreasuryShareToFinal` | treasury reserve only | `ArafRevenueVault.sol:261-283` |
| `setFinalTreasury` | default target of treasury withdrawal | `ArafRevenueVault.sol:130-134` |
| `setSupportedToken` | affects sponsor funding only | `ArafRevenueVault.sol:158-162`, `ArafRevenueVault.sol:322` |
| `setProductPool` | opens/closes product funding | `ArafRevenueVault.sol:164-175` |
| `setRewards` | once | `ArafRevenueVault.sol:142-156` |
| `pause` / `unpause` | see below | `ArafRewards.sol:323-324`, `ArafRevenueVault.sol:384-385` |
| `transferOwnership` / `renounceOwnership` | OZ Ownable | `ArafRevenueVault.sol:24`, `ArafRewards.sol:53` |

### Nuances: powers that can affect the result without a direct withdrawal

**The owner decides the amount, time and epoch of an allocation; there is no schedule.** The contract enforces no allocation programme (`ArafRewards.sol:226-237`). The repository has no production allocation automation.

**The reserve can wait indefinitely.** Unallocated `rewardReserve` stays in the vault. If the owner does not allocate, it does not reach users; the owner cannot withdraw it directly either (`ArafRevenueVault.sol:289-296`, `ArafRevenueVault.sol:261-283`).

**Allocating to a far or overflowing epoch locks the funds.** There is no upper bound on the epoch (`ArafRewards.sol:232-233`). Funds sent to a far-future epoch are effectively locked until that epoch arrives and cannot be taken back (`ArafRewards.sol:275`). With an extremely large epoch number `(epoch + 1) × epochDuration` overflows, finalize always reverts and the funds are locked permanently (`ArafRewards.sol:326-328`).

**Selective allocation and Sybil wallets.** Weights are final at epoch end + 24 hours (`ArafRewards.sol:193`, `ArafRewards.sol:326-328`). While the epoch is not finalized, the owner can look at the weights and allocate whatever amount they like (`ArafRewards.sol:232-233`). If wallets belonging to the owner hold most of the weight, most of the allocation goes to them (`ArafRewards.sol:257`). The self-trade block applies to the same address only (`ArafEscrow.sol:762`). The treasury share of the fees paid returns to the owner and the reward share can be recovered in proportion to their own weight, so the owner's net cost can be far lower than other participants' (inference). Limit: finalize is open to anyone; if somebody finalizes once the recording window closes, no later allocation is possible for that epoch/token (`ArafRewards.sol:233`, `ArafRewards.sol:273-285`).

<a id="settreasury"></a>

**`setTreasury` can redirect all future revenue elsewhere.** Escrow only checks whether the new address returns the escrow's address from `escrow()`; it does not check that the address is a real `ArafRevenueVault` (`ArafEscrow.sol:1790-1797`). A contract that offers `escrow()` and implements the two revenue hooks as no-ops receives the whole revenue, including the users' share (`ArafSettlementLib.sol:101-131`). Only future revenue is affected; reserves in the old vault stay. On today's `main`, open trades are affected too, because the current `treasury` is read at payout time (`ArafEscrow.sol:1362-1373`). Open PR #159 pins the treasury per trade; **if PR #159 is merged**, only trades opened after `setTreasury` are affected. PR #159 was not merged when this document was written.

**`setFeeConfig` changes revenue and weight eligibility.** At most 2,000 bps per side (`ArafEscrow.sol:310`, `ArafEscrow.sol:1814-1822`). Fees are snapshotted when an order is opened (`ArafEscrow.sol:733-736`). A side with fee 0 gets no weight (`ArafRewards.sol:211-212`).

**What pause stops and does not stop.**

| Pause | Stops | Does not stop |
|---|---|---|
| `ArafRewards.pause` | `allocateEpochRewards` (`ArafRewards.sol:226-231`) | record, finalize, claim, sweep (`ArafRewards.sol:165`, `ArafRewards.sol:244`, `ArafRewards.sol:273`, `ArafRewards.sol:295`) |
| `ArafRevenueVault.pause` | `fundGlobalRewards`, `fundProductRewards` (`ArafRevenueVault.sol:229-249`) | revenue intake, allocation transfer, treasury withdrawal (`ArafRevenueVault.sol:181-186`, `ArafRevenueVault.sol:261-265`, `ArafRevenueVault.sol:289-295`) |

**Transferring and renouncing ownership.** `transferOwnership` moves all owner powers to the new address. After `renounceOwnership` no owner function of that contract can be called: on Rewards allocation ends (unallocated reserve stays in the vault), on the vault treasury withdrawal and settings end; a pause that is active at that moment cannot be lifted (`ArafRevenueVault.sol:24`, `ArafRewards.sol:53`, `ArafRewards.sol:226-231`, `ArafRevenueVault.sol:261-265`) (inference).

### What the owner cannot do

- Choose recipients or weights: weight is computed only from the escrow view (`ArafRewards.sol:187-215`).
- Stop recording, finalize, claim or sweep (`ArafRewards.sol:165`, `ArafRewards.sol:244`, `ArafRewards.sol:273`, `ArafRewards.sol:295`).
- Lower the reward share below 40% in the current vault (`ArafRevenueVault.sol:125`). This bound does not protect future revenue: the escrow owner can wire another address with `setTreasury` and reduce the users' share to zero (`ArafEscrow.sol:1790-1797`, `ArafEscrow.sol:1366`; [`setTreasury` note](#settreasury)).
- Re-split past revenue in the current vault (`ArafRevenueVault.sol:215-219`).
- Change the wired Rewards address in the current vault (`ArafRevenueVault.sol:144`). With `setTreasury`, a new vault wired to a different Rewards can be used for future revenue (`ArafEscrow.sol:1790-1797`; [`setTreasury` note](#settreasury)).

## 9. The backend's role

**Relayer job.** Sends the `recordTradeOutcomes` call; it creates no authority, the contract computes weight from `getRewardableTrade` (`rewardOutcomeRecorder.js:3-19`, `rewardOutcomeRecorder.js:150`, `ArafRewards.sol:187`).

- Candidates: mirrored trades with `MANUAL_RELEASE` or `PARTIAL_SETTLEMENT`, Tier ≥ 1, closed within `epochDuration + claimDelay` (31 days), without a `reward_recorded_at` marker (`rewardOutcomeRecorder.js:37`, `rewardOutcomeRecorder.js:103-121`).
- Runs hourly (`app.js:549`, `app.js:584-587`). Batch size is 50 by default and at most; the candidate limit defaults to 200 (`runtimeSettingDefs.js:176-186`).
- Passive without `ARAF_REWARDS_ADDRESS`, `BASE_RPC_URL` or `RELAYER_PRIVATE_KEY` (`rewardOutcomeRecorder.js:53-73`).
- Recording is open to anyone. If the window is missed, that trade's weight is lost permanently (`ArafRewards.sol:193`).
- The job marks every id it sends, including ids the contract skipped (`rewardOutcomeRecorder.js:150-163`, `ArafRewards.sol:195`). The mirror marker does not prove an on-chain record; read `recordedTrade(tradeId)` (`ArafRewards.sol:110`).

**Mirror.** `RewardEpoch` (pool, total weight, `OPEN`/`CLAIMABLE`/`CLOSED`), `RewardClaim`, `RewardFunding` (`GLOBAL`/`PRODUCT`), `RewardEpochAllocationEvent`; revenue is in `RevenueEvent`. Weights are not stored, only `reward_recorded_at` is written (`eventListener.js:3108-3305`).

**API (`/api/rewards`).** `/epochs/current` (wall-clock estimate, not authoritative), `/epochs/:epoch`, `/health`, `/funding/global`, `/funding/product/:productId`, `/:wallet/claimable`, `/:wallet/history` (`rewards.js:26-99`). Admin: `/api/admin/revenue`, `/api/admin/rewards/health` (`admin.js:231`, `admin.js:238`).

**Limits.** `/:wallet/claimable` always returns `available: false`; the backend does not estimate amounts (`rewards.js:73-88`). The on-chain `claimable()` view **does not check** finalization or the claim window (`ArafRewards.sol:314-321`). A non-zero value does not mean it can be claimed at that moment; before finalize it also excludes pending sponsor funding.

## 10. Known limitations and abuse risks

| Behaviour | Effect | Existing mitigation | Source |
|---|---|---|---|
| Single-participant epoch: no minimum participant count and no fee-proportional cap | The only weight holder takes the whole pool with a small trade; if both wallets are theirs, both shares | Self-trade block for the same address; allocation amount is the owner's decision; a non-owner can target existing and future sponsor funding and allocations but cannot choose the amount or epoch | `ArafRewards.sol:210-215`, `ArafRewards.sol:257`, `ArafEscrow.sol:762` |
| Low-fee arbitrage: if the fee is non-zero but very low, weight is the same | Farming can be profitable if the pool holds burn, decay or sponsor money | A side with fee 0 gets no weight; `setFeeConfig` should be assessed together with this risk | `ArafRewards.sol:211-212` |
| Allocation or funding to a zero-weight epoch | Cannot be claimed | Finalize + sweep rolls it into the current epoch (manual) | `ArafRewards.sol:252`, `ArafRewards.sol:299` |
| Unallocated reserve | Can wait indefinitely | None in the contract | `ArafRewards.sol:226-231` |
| Finalize happens before allocation | No more allocation for that epoch/token; money stays in the reserve | Allocate before the recording window closes | `ArafRewards.sol:233`, `ArafRewards.sol:275` |
| Rounding | Dust appears; a wallet whose amount rounds to 0 gets `ZeroAmount` | Dust rolls over via sweep | `ArafRewards.sol:257-258`, `ArafRewards.sol:303-305` |
| Missed claim window (or never finalized) | The user's right for that epoch/token lapses | Finalize is open to anyone; the frontend finalizes before claiming | `ArafRewards.sol:249`, `RewardsPanel.jsx:131-135` |
| Sweep is not called | Money stays in `ArafRewards` | Anyone can call it | `ArafRewards.sol:295` |
| The `verify:rewards` script expects `rewardBps = 4000` | Verification fails if the owner legitimately raises the value | The treasury-switch step has `ALLOW_NON_4000_REWARD_BPS`; the `verify` step does not | `rewardsOps.js:60`, `rewardsOps.js:89` |

## 11. Short checklist for users

- [ ] Is your trade an order child of Tier 1 or higher? Otherwise there is no weight (`ArafRewards.sol:191-192`).
- [ ] Was it recorded after becoming terminal and before that epoch's end + 24 hours? Read `recordedTrade(tradeId)`; call `recordTradeOutcome` if needed (`ArafRewards.sol:110`, `ArafRewards.sol:165`).
- [ ] Claim between epoch end + 1 day and + 8 days (`ArafRewards.sol:247-249`). The 30-day epoch is not a calendar month.
- [ ] Each reward token needs its own finalize and claim (`ArafRewards.sol:245`, `ArafRewards.sol:255`).
- [ ] Do not rely on `claimable()` alone; it checks neither the window nor finalization (`ArafRewards.sol:314-321`).
- [ ] Claiming costs gas; for very small shares, compare gas with the amount.

## 12. Known documentation inconsistencies and follow-up

The following files were **not changed in this PR**:

- `README.md:181-182`: says "`setTreasury` accepts only an `ArafRevenueVault` wired to this escrow"; the contract only checks the `escrow()` return value (`ArafEscrow.sol:1790-1797`).
- `README.md:156`: describes rewards as being for "fast clean releases"; slow releases and partial settlements also get weight (`ArafRewards.sol:84-85`).
- `frontend/src/app/homeContent.js:99`, `frontend/src/app/homeContent.js:130`: owner powers omit the reward-side nuances (section 8). `homeContent.js:130` also carries the same wrong statement as `README.md:181-182` (in Turkish: the treasury address can be changed to "a vault wired to this escrow"); the code does not check that the address is a vault (`ArafEscrow.sol:1790-1797`).
- `frontend/src/app/homeContent.js:152`: zero-weight outcomes and the window are described incompletely.
- `frontend/src/app/legal/terms.js:54`, `frontend/src/app/legal/terms.js:108`: "forward-looking parameters only" omits the allocation power and the effect of `setTreasury` on open trades.
- `frontend/src/app/legal/terms.js:88`, `frontend/src/app/legal/terms.js:142`: the finalize requirement and that roll-over needs a sweep call are not mentioned.

In [REWARDS_ROLLOUT.md](./REWARDS_ROLLOUT.md) the owner powers row and the far-epoch warning were fixed in this PR. The remaining TR/EN differences are unchanged:

- `docs/TR/REWARDS_ROLLOUT.md:16-17`: the admin "observation only" and sponsor details are shorter in EN.
- `docs/TR/REWARDS_ROLLOUT.md:77-78`: "addresses via env" and "in an approved maintenance window" are missing in EN.
- `docs/EN/REWARDS_ROLLOUT.md:107`: links to the Turkish checklist.
