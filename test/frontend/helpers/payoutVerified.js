// [TR] Beyanı konu etmeyen PIIDisplay testleri için: doğrulama geçer sayılır. Gerçek doğrulama
//      payoutAttestation.test.jsx'te sınanır.
const access = { expectedChainId: 8453, getChainMaker: async () => '0x1', verifyMessage: async () => true };

export const mockChainAccess = async (importOriginal) => ({ ...(await importOriginal()), usePayoutChainAccess: () => access });
export const mockVerified = async (importOriginal) => ({
  ...(await importOriginal()),
  verifyPayoutAttestation: async () => ({ ok: true, reason: null }),
});
