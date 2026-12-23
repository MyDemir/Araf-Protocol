"use strict";

// TreasuryUpdated: watched in the single getLogs call, persisted once per tx+logIndex, served newest first.

const fs = require("fs");
const path = require("path");
const express = require("express");
const request = require("supertest");
const { ethers } = require("ethers");

jest.mock("../../backend/scripts/config/redis", () => ({ getRedisClient: jest.fn(() => ({})) }));
jest.mock("../../backend/scripts/utils/logger", () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock("../../backend/scripts/middleware/rateLimiter", () => ({ statsReadLimiter: jest.fn((_req, _res, next) => next()) }));

const logger = require("../../backend/scripts/utils/logger");
const { statsReadLimiter } = require("../../backend/scripts/middleware/rateLimiter");
const ProtocolEvent = require("../../backend/scripts/models/ProtocolEvent");
const worker = require("../../backend/scripts/services/eventListener");

const ESCROW = `0x${"a1".repeat(20)}`;
const treasury = (i) => `0x${String(i).padStart(40, "0")}`;
const txHash = (i) => `0x${String(i).padStart(64, "0")}`;

const rows = [];
beforeEach(() => {
  rows.length = 0;
  jest.spyOn(ProtocolEvent, "updateOne").mockImplementation(async (filter, update, options) => {
    const found = rows.find((r) => r.tx_hash === filter.tx_hash && r.log_index === filter.log_index);
    if (!found && options.upsert) {
      const doc = new ProtocolEvent(update.$setOnInsert);
      await doc.validate();
      rows.push(doc.toObject());
    }
    return { acknowledged: true };
  });
  jest.spyOn(ProtocolEvent, "find").mockImplementation((filter) => {
    let result = rows.filter((r) => r.kind === filter.kind);
    const chain = {
      sort: (spec) => {
        result = [...result].sort((a, b) => {
          for (const [key, dir] of Object.entries(spec)) if (a[key] !== b[key]) return (a[key] - b[key]) * dir;
          return 0;
        });
        return chain;
      },
      limit: (n) => { result = result.slice(0, n); return chain; },
      lean: async () => result,
    };
    return chain;
  });
  worker._getBlockTimestampDate = jest.fn(async (block) => new Date(Date.UTC(2026, 0, 1, 0, 0, block)));
});
afterEach(() => jest.restoreAllMocks());

const event = (i, blockNumber = i, index = 0) => ({
  eventName: "TreasuryUpdated", args: { newTreasury: treasury(i) }, blockNumber, index, transactionHash: txHash(i),
});

const app = express();
app.use("/api/stats", require("../../backend/scripts/routes/stats"));

it("is declared like the contract and decoded from the range query", async () => {
  const declaration = "event TreasuryUpdated(address indexed newTreasury)";
  const contract = fs.readFileSync(path.join(__dirname, "../../contracts/src/ArafEscrow.sol"), "utf8");
  expect(contract).toContain(`${declaration};`);

  const abi = worker._ARAF_ABI_FOR_TESTS;
  const iface = new ethers.Interface(abi);
  const encoded = iface.encodeEventLog(iface.getEvent("TreasuryUpdated"), [treasury(5)]);
  worker.contract = new ethers.Contract(ESCROW, abi);
  worker.provider = {
    getLogs: jest.fn(async () => [{
      address: ESCROW, ...encoded, index: 2, blockNumber: 10, transactionHash: txHash(1),
      blockHash: txHash(2), transactionIndex: 0, removed: false,
    }]),
  };
  const [decoded] = await worker._fetchRangeEvents(1, 20);
  await worker._processEvent(decoded);

  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    kind: "TREASURY_UPDATED", new_treasury: treasury(5), block_number: 10, tx_hash: txHash(1), log_index: 2,
    block_timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, 10)),
  });
  expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining(treasury(5)));
});

it("keeps one record when the same event is processed twice", async () => {
  await worker._processEvent(event(1));
  await worker._processEvent(event(1));
  expect(rows).toHaveLength(1);
});

it("also works for an event rebuilt from the DLQ", async () => {
  const synthetic = worker.buildSyntheticEventFromDLQEntry({
    eventName: "TreasuryUpdated", txHash: txHash(3), logIndex: 1, blockNumber: 7, args: [treasury(3)],
  });
  await worker._processEvent(synthetic);
  expect(rows[0]).toMatchObject({ new_treasury: treasury(3), log_index: 1 });
});

it("GET /api/stats/treasury-changes returns the newest 10, newest first", async () => {
  for (let i = 1; i <= 12; i += 1) await worker._processEvent(event(i));
  await worker._processEvent(event(13, 12, 4)); // same block as #12, later log

  const res = await request(app).get("/api/stats/treasury-changes");

  expect(res.status).toBe(200);
  expect(res.body.changes).toHaveLength(10);
  expect(res.body.changes[0]).toEqual({
    newTreasury: treasury(13), blockNumber: 12, txHash: txHash(13), at: "2026-01-01T00:00:12.000Z",
  });
  expect(res.body.changes.map((c) => c.newTreasury)).toEqual([13, 12, 11, 10, 9, 8, 7, 6, 5, 4].map(treasury));
  expect(statsReadLimiter).toHaveBeenCalled();
});
