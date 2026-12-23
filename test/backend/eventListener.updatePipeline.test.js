"use strict";

// Mongoose 9, updatePipeline seçeneği olmayan dizi güncellemelerini reddeder. Diğer testler modelleri
// mock'ladığı için bunu görmez; burada gerçek modeller kullanılır, yalnız sürücü çağrısı taklit edilir.

const mongoose = require("mongoose");
const Order = require("../../backend/scripts/models/Order");
const Trade = require("../../backend/scripts/models/Trade");
const worker = require("../../backend/scripts/services/eventListener");

afterEach(() => jest.restoreAllMocks());
afterAll(() => mongoose.disconnect());

const driver = (Model) => jest.spyOn(Model.collection, "updateOne").mockResolvedValue({ matchedCount: 1, modifiedCount: 1 });

it("emir dolum istatistiği pipeline'ı sürücüye dizi olarak ulaşır", async () => {
  const updateOne = driver(Order);
  await worker._incrementOrderFillStatsAtomically(7n, 10n);
  expect(updateOne).toHaveBeenCalledTimes(1);
  expect(Array.isArray(updateOne.mock.calls[0][1])).toBe(true);
});

it("BleedingDecayed pipeline'ı sürücüye dizi olarak ulaşır", async () => {
  const updateOne = driver(Trade);
  await worker._onBleedingDecayed({
    eventName: "BleedingDecayed", transactionHash: "0x1", index: 1,
    args: { tradeId: 5n, decayedAmount: 1n, timestamp: 1n },
  });
  expect(updateOne).toHaveBeenCalledTimes(1);
  expect(Array.isArray(updateOne.mock.calls[0][1])).toBe(true);
});
