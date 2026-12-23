"use strict";

// [TR] Beyanı konu etmeyen PUT /profile testleri için: imza doğrulaması geçer sayılır ve gövdeye sahte beyan
//      eklenir. Gerçek doğrulama auth.payoutAttestation.test.js'te sınanır.
const actual = jest.requireActual("../../../backend/scripts/services/payoutAttestation");

const moduleMock = { ...actual, verifyPayoutAttestation: async () => true };

function injectAttestation(req, _res, next) {
  if (req.method === "PUT" && req.body?.payoutProfile) {
    req.body.payout_attestation = { message: "stub", signature: `0x${"11".repeat(65)}` };
  }
  next();
}

module.exports = { moduleMock, injectAttestation };
