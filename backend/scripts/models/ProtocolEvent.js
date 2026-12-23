"use strict";

const mongoose = require("mongoose");
if (typeof mongoose.Schema !== "function") {
  // [TR] Mongoose'u taklit eden worker testleri için (RevenueEvent.js ile aynı koruma).
  module.exports = { updateOne: async () => ({}), find: () => ({ sort: () => ({ limit: () => ({ lean: async () => [] }) }) }) };
} else {

/** [TR] Protokol düzeyindeki yönetim olaylarının kalıcı kaydı (mirror; authority kontrattır). */
const protocolEventSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: ["TREASURY_UPDATED"], required: true },
    new_treasury: { type: String, required: true, lowercase: true },
    block_number: { type: Number, required: true },
    tx_hash: { type: String, required: true },
    log_index: { type: Number, required: true },
    block_timestamp: { type: Date, required: true },
    escrow_address: { type: String, default: null, lowercase: true },
    chain_id: { type: Number, default: null },
  },
  { timestamps: { createdAt: "created_at", updatedAt: "updated_at" }, versionKey: false }
);

protocolEventSchema.index({ tx_hash: 1, log_index: 1 }, { unique: true });
protocolEventSchema.index({ kind: 1, block_number: -1, log_index: -1 });

module.exports = mongoose.model("ProtocolEvent", protocolEventSchema);

}
