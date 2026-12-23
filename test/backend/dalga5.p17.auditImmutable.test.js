"use strict";

// B4-18: audit değişmezliği query hook'larıyla sınırlı kalmamalı: bulkWrite ve doc.deleteOne()/doc.updateOne() de reddedilmeli.

const mongoose = require("mongoose");

const MODELS = [
  ["PaymentRailAudit", () => require("../../backend/scripts/models/PaymentRailAudit"), { rail: "US_ACH", previous_enabled: true, new_enabled: false, admin_wallet: "0xabc" }],
  ["RuntimeSettingAudit", () => require("../../backend/scripts/models/RuntimeSettingAudit"), { setting: "WORKER_MAX_LAG_BLOCKS", previous_value: null, new_value: 30, admin_wallet: "0xabc" }],
  ["SocialLinkAudit", () => require("../../backend/scripts/models/SocialLinkAudit"), { previous_links: [], new_links: [], version: 1, admin_wallet: "0xabc" }],
];

describe.each(MODELS)("%s değişmezlik", (_name, load, sample) => {
  const Model = load();

  it("Model.bulkWrite (update/delete) reddedilir", async () => {
    await expect(Model.bulkWrite([{ deleteOne: { filter: {} } }])).rejects.toThrow(/değiştirilemez/);
    await expect(Model.bulkWrite([{ updateOne: { filter: {}, update: { $set: { reason: "x" } } } }])).rejects.toThrow(/değiştirilemez/);
  });

  it("yüklenmiş belgede doc.deleteOne() reddedilir", async () => {
    const doc = new Model(sample);
    doc.isNew = false; // veritabanından yüklenmiş belge gibi
    await expect(doc.deleteOne()).rejects.toThrow(/değiştirilemez/);
  });

  it("yüklenmiş belgede doc.updateOne() reddedilir", async () => {
    const doc = new Model(sample);
    doc.isNew = false;
    await expect(doc.updateOne({ $set: { reason: "x" } })).rejects.toThrow(/değiştirilemez/);
  });

  it("mevcut query hook'ları sürer (Model.deleteMany reddedilir)", async () => {
    await expect(Model.deleteMany({})).rejects.toThrow(/değiştirilemez/);
  });

  it.each([
    ["updateOne", [{}, { $set: { reason: "x" } }]],
    ["updateMany", [{}, { $set: { reason: "x" } }]],
    ["findOneAndUpdate", [{}, { $set: { reason: "x" } }]],
    ["findOneAndReplace", [{}, sample]],
    ["replaceOne", [{}, sample]],
    ["deleteOne", [{}]],
    ["deleteMany", [{}]],
    ["findOneAndDelete", [{}]],
  ])("Model.%s reddedilir", async (op, args) => {
    await expect(Model[op](...args)).rejects.toThrow(/değiştirilemez/);
  });

  it("yüklenmiş belgede doc.save() reddedilir ve DB'ye yazılmaz", async () => {
    const insert = jest.spyOn(Model.collection, "insertOne").mockResolvedValue({ acknowledged: true });
    const update = jest.spyOn(Model.collection, "updateOne").mockResolvedValue({ matchedCount: 1 });
    const doc = new Model(sample);
    doc.isNew = false;
    doc.reason = "x";
    await expect(doc.save()).rejects.toThrow(/değiştirilemez/);
    expect(insert).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    insert.mockRestore();
    update.mockRestore();
  });

  it("append serbest kalır: yeni belge save() ve insertOne içeren bulkWrite", async () => {
    const insert = jest.spyOn(Model.collection, "insertOne").mockResolvedValue({ acknowledged: true });
    const bulk = jest.spyOn(Model.collection, "bulkWrite").mockResolvedValue({ insertedCount: 1 });
    await new Model(sample).save();
    await Model.bulkWrite([{ insertOne: { document: sample } }]);
    expect(insert).toHaveBeenCalledTimes(1);
    expect(bulk).toHaveBeenCalledTimes(1);
    insert.mockRestore();
    bulk.mockRestore();
  });
});

afterAll(() => mongoose.disconnect());
