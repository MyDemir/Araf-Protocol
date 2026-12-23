"use strict";

/**
 * [TR] payout_snapshot.*.reputation_context_at_lock alt alanlarının TEK listesi. Temizlik işleri
 *      (cleanupSensitiveData, archiveRetention) bunu kullanır; Trade şemasıyla birebirliği testle korunur.
 * [EN] The single list of reputation_context_at_lock sub-fields used by both cleanup jobs; a test keeps
 *      it identical to the Trade schema.
 */
const REPUTATION_SNAPSHOT_FIELDS = Object.freeze([
  "success_rate", "failed_disputes", "effective_tier", "consecutive_bans", "is_banned",
  "banned_until", "manual_release_count", "burn_count", "auto_release_count",
  "mutual_cancel_count", "disputed_resolved_count", "dispute_win_count", "dispute_loss_count",
  "partial_settlement_count", "risk_points",
]);

module.exports = { REPUTATION_SNAPSHOT_FIELDS };
