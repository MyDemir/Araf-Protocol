"use strict";

jest.mock("../../backend/scripts/config/redis", () => ({
  getRedisClient: jest.fn(() => ({
    get: jest.fn(),
    setEx: jest.fn(),
    del: jest.fn(),
    rPush: jest.fn(),
  })),
}));

jest.mock("../../backend/scripts/utils/logger", () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}));

const mockGetConfig = jest.fn();
jest.mock("../../backend/scripts/services/protocolConfig", () => ({
  getConfig: () => mockGetConfig(),
  updateCachedFeeConfig: jest.fn(),
  updateCachedCooldownConfig: jest.fn(),
  updateCachedTokenConfig: jest.fn(),
}));

const mockFindOneAndUpdateOrder = jest.fn().mockResolvedValue({});
const mockUpdateOneOrder = jest.fn().mockResolvedValue({});
jest.mock("../../backend/scripts/models/Order", () => ({
  findOneAndUpdate: (...args) => mockFindOneAndUpdateOrder(...args),
  updateOne: (...args) => mockUpdateOneOrder(...args),
}));

const mockFindOneAndUpdateTrade = jest.fn().mockResolvedValue({
  lastErrorObject: { updatedExisting: false },
  value: { maker_address: "0x3333333333333333333333333333333333333333", taker_address: "0x1111111111111111111111111111111111111111" },
});
jest.mock("../../backend/scripts/models/Trade", () => ({
  findOneAndUpdate: (...args) => mockFindOneAndUpdateTrade(...args),
  updateOne: jest.fn().mockResolvedValue({}),
  findOne: jest.fn().mockReturnValue({
    select: jest.fn().mockReturnValue({
      lean: jest.fn().mockResolvedValue({ status: "LOCKED", maker_address: "0x3333333333333333333333333333333333333333", taker_address: "0x1111111111111111111111111111111111111111" }),
    }),
  }),
}));

jest.mock("../../backend/scripts/models/User", () => ({
  findOne: jest.fn().mockReturnValue({
    select: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(null) }),
  }),
  findOneAndUpdate: jest.fn().mockResolvedValue({}),
}));

jest.mock("mongoose", () => ({
  startSession: jest.fn().mockResolvedValue({
    startTransaction: jest.fn(),
    commitTransaction: jest.fn().mockResolvedValue(),
    abortTransaction: jest.fn().mockResolvedValue(),
    endSession: jest.fn().mockResolvedValue(),
  }),
}));

const worker = require("../../backend/scripts/services/eventListener");

describe("eventListener OrderFilled mirror hardening", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    worker._fetchOrderFromChain = jest.fn().mockResolvedValue({
      id: 7n,
      owner: "0x1111111111111111111111111111111111111111",
      side: 0,
      tokenAddress: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      totalAmount: 1000n,
      remainingAmount: 700n,
      minFillAmount: 100n,
      remainingMakerBondReserve: 10n,
      remainingTakerBondReserve: 0n,
      takerFeeBpsSnapshot: 15,
      makerFeeBpsSnapshot: 15,
      tier: 2,
      paymentRiskLevel: 2,
      state: 1,
      orderRef: "0x" + "11".repeat(32),
    });
    worker._fetchTradeFromChain = jest.fn().mockResolvedValue({
      id: 99n,
      parentOrderId: 7n,
      maker: "0x3333333333333333333333333333333333333333",
      taker: "0x1111111111111111111111111111111111111111",
      tokenAddress: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      cryptoAmount: 300n,
      makerBond: 10n,
      takerBond: 5n,
      takerFeeBpsSnapshot: 15,
      makerFeeBpsSnapshot: 15,
      tier: 2,
      paymentRiskLevelSnapshot: 2,
      state: 1,
      lockedAt: 1710000000n,
      paidAt: 0n,
      challengedAt: 0n,
      ipfsReceiptHash: "",
      pingedByTaker: false,
      challengePingedByMaker: false,
      pingedAt: 0n,
      challengePingedAt: 0n,
    });
    worker._captureLockedTradeSnapshot = jest.fn().mockResolvedValue();
    worker._getEventDate = jest.fn().mockResolvedValue(new Date("2026-01-01T00:00:00.000Z"));
    worker._getEventId = jest.fn().mockReturnValue("tx:1");
  });

  it("writes ABI child trace ref into compatibility canonical_refs.listing_ref during OrderFilled processing", async () => {
    await worker._onOrderFilled({
      eventName: "OrderFilled",
      blockNumber: 123,
      transactionHash: "0xabc",
      logIndex: 0,
      args: {
        orderId: 7n,
        tradeId: 99n,
        filler: "0x3333333333333333333333333333333333333333",
        fillAmount: 300n,
        remainingAmount: 700n,
        paymentRiskLevelSnapshot: 2,
        childListingRef: "0x" + "ab".repeat(32),
      },
    });

    const tradeSetPayload = mockFindOneAndUpdateTrade.mock.calls[0][1].$set;
    expect(tradeSetPayload["canonical_refs.listing_ref"]).toBe("0x" + "ab".repeat(32));
    expect(tradeSetPayload.payment_risk_level_snapshot).toBe("HIGH");

    const orderSetPayload = mockFindOneAndUpdateOrder.mock.calls[0][1].$set;
    expect(orderSetPayload.payment_risk_level).toBe("HIGH");
  });

  it("does not write unsafe precision number cache for uint256 > MAX_SAFE_INTEGER", async () => {
    const hugeId = 9007199254740993n;
    await worker._upsertOrderMirror({
      id: hugeId,
      owner: "0x1111111111111111111111111111111111111111",
      side: 0,
      tokenAddress: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      totalAmount: 9007199254740993n,
      remainingAmount: 9007199254740993n,
      minFillAmount: 1n,
      remainingMakerBondReserve: 9007199254740993n,
      remainingTakerBondReserve: 0n,
      takerFeeBpsSnapshot: 15,
      makerFeeBpsSnapshot: 15,
      tier: 1,
      paymentRiskLevel: 1,
      state: 0,
      orderRef: "0x" + "12".repeat(32),
    });

    const [orderFilter, orderUpdate] = mockFindOneAndUpdateOrder.mock.calls[0];
    const orderPayload = orderUpdate.$set;
    expect(orderFilter.onchain_order_id).toBe("9007199254740993");
    expect(orderPayload.onchain_order_id).toBe("9007199254740993");
    expect(orderPayload.amounts.total_amount_num).toBeNull();
    expect(orderPayload.amounts.remaining_amount_num).toBeNull();
    expect(orderPayload.reserves.remaining_maker_bond_reserve_num).toBeNull();
  });

  it("validates_amount_with_token_specific_decimals", async () => {
    await worker._upsertTradeMirror({
      id: 501n,
      parentOrderId: 7n,
      maker: "0x3333333333333333333333333333333333333333",
      taker: "0x1111111111111111111111111111111111111111",
      tokenAddress: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      cryptoAmount: 123456789n, // 6-decimals style
      makerBond: 1000n,
      takerBond: 500n,
      takerFeeBpsSnapshot: 15,
      makerFeeBpsSnapshot: 15,
      tier: 1,
      paymentRiskLevelSnapshot: 1,
      state: 1,
      lockedAt: 1710000000n,
      paidAt: 0n,
      challengedAt: 0n,
      ipfsReceiptHash: "",
      pingedByTaker: false,
      challengePingedByMaker: false,
      pingedAt: 0n,
      challengePingedAt: 0n,
    });

    await worker._upsertTradeMirror({
      id: 502n,
      parentOrderId: 8n,
      maker: "0x3333333333333333333333333333333333333333",
      taker: "0x1111111111111111111111111111111111111111",
      tokenAddress: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      cryptoAmount: 123456789000000000000n, // 18-decimals style
      makerBond: 1000n,
      takerBond: 500n,
      takerFeeBpsSnapshot: 15,
      makerFeeBpsSnapshot: 15,
      tier: 1,
      paymentRiskLevelSnapshot: 1,
      state: 1,
      lockedAt: 1710000000n,
      paidAt: 0n,
      challengedAt: 0n,
      ipfsReceiptHash: "",
      pingedByTaker: false,
      challengePingedByMaker: false,
      pingedAt: 0n,
      challengePingedAt: 0n,
    });

    const firstPayload = mockFindOneAndUpdateTrade.mock.calls[0][1].$set;
    const secondPayload = mockFindOneAndUpdateTrade.mock.calls[1][1].$set;

    expect(firstPayload["financials.crypto_amount"]).toBe("123456789");
    expect(secondPayload["financials.crypto_amount"]).toBe("123456789000000000000");
  });

  describe("financials.fiat_amount enrichment", () => {
    const TOKEN_6 = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const TOKEN_18 = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const meta = { fiat_currency: "TRY", exchange_rate: 34.567 };
    const upsert = async (tokenAddress, cryptoAmount, marketMeta) => {
      const tradeData = await worker._fetchTradeFromChain();
      await worker._upsertTradeMirror(
        { ...tradeData, tokenAddress, cryptoAmount },
        { parentOrder: await worker._fetchOrderFromChain(), marketMeta }
      );
      return mockFindOneAndUpdateTrade.mock.calls.at(-1)[1].$set;
    };

    beforeEach(() => {
      mockGetConfig.mockReturnValue({ tokenMap: { [TOKEN_6]: { decimals: 6 }, [TOKEN_18]: { decimals: 18 } } });
    });

    it.each([
      [TOKEN_6, 100_500000n],
      [TOKEN_18, 100_500000000000000000n],
    ])("writes human amount x rate (2 decimals) using the decimals of %s", async (token, raw) => {
      const set = await upsert(token, raw, meta);
      expect(set["financials.fiat_amount"]).toBe(3473.98);
      expect(set["financials.fiat_currency"]).toBe("TRY");
    });

    it("leaves fiat_amount unset without a rate", async () => {
      const set = await upsert(TOKEN_6, 100_000000n, { fiat_currency: null, exchange_rate: null });
      expect(set).not.toHaveProperty(["financials.fiat_amount"]);
    });

    it.each([
      ["unknown token", () => ({ tokenMap: {} })],
      ["null decimals", () => ({ tokenMap: { [TOKEN_6]: { decimals: null } } })],
      ["config unavailable", () => { throw new Error("CONFIG_UNAVAILABLE"); }],
    ])("does not guess decimals: %s", async (_label, config) => {
      mockGetConfig.mockImplementation(config);
      const set = await upsert(TOKEN_6, 100_000000n, meta);
      expect(set).not.toHaveProperty(["financials.fiat_amount"]);
      expect(set["financials.exchange_rate"]).toBe(34.567);
    });

    it("is written through the OrderFilled flow from the parent order market", async () => {
      mockFindOneAndUpdateOrder.mockResolvedValueOnce({ market: meta });
      worker._fetchTradeFromChain.mockResolvedValue({
        ...(await worker._fetchTradeFromChain()), cryptoAmount: 2_000000n,
      });
      await worker._onOrderFilled({
        eventName: "OrderFilled", blockNumber: 1, transactionHash: "0xabc", logIndex: 0,
        args: { orderId: 7n, tradeId: 99n, filler: "0x3333333333333333333333333333333333333333", fillAmount: 2_000000n, remainingAmount: 0n },
      });
      expect(mockFindOneAndUpdateTrade.mock.calls[0][1].$set["financials.fiat_amount"]).toBe(69.13);
    });
  });
});
