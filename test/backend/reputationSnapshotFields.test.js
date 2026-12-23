// [TR] BLG-KD-0002: temizlik alan listesi Trade şemasıyla birebir ve iki iş de hepsini siler.
jest.mock('../../backend/scripts/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const mongoose = require('../../backend/node_modules/mongoose');
const Trade = require('../../backend/scripts/models/Trade');
const { REPUTATION_SNAPSHOT_FIELDS } = require('../../backend/scripts/utils/reputationSnapshotFields');
const { runPIISnapshotCleanup } = require('../../backend/scripts/jobs/cleanupSensitiveData');
const { runArchiveRetention } = require('../../backend/scripts/jobs/archiveRetention');

const SIDES = ['maker', 'taker'];
const prefix = (side) => `payout_snapshot.${side}.reputation_context_at_lock.`;
const schemaFields = (side) =>
  Object.keys(Trade.schema.paths).filter((p) => p.startsWith(prefix(side))).map((p) => p.slice(prefix(side).length));
const expectAllNulled = ($set) => {
  for (const side of SIDES) {
    for (const f of schemaFields(side)) expect($set).toHaveProperty([`${prefix(side)}${f}`], null);
  }
};

describe('reputation snapshot field list', () => {
  afterEach(() => jest.restoreAllMocks());

  it.each(SIDES)('matches the %s reputation_context_at_lock schema sub-fields exactly', (side) => {
    expect([...REPUTATION_SNAPSHOT_FIELDS].sort()).toEqual(schemaFields(side).sort());
  });

  it('live cleanup nulls every schema sub-field', async () => {
    const updateMany = jest.spyOn(Trade, 'updateMany').mockResolvedValue({ modifiedCount: 0 });
    await runPIISnapshotCleanup(new Date('2026-01-01T00:00:00Z'));
    expectAllNulled(updateMany.mock.calls[0][1].$set);
  });

  it('archive cleanup nulls every schema sub-field', async () => {
    const updateMany = jest.fn().mockResolvedValue({ modifiedCount: 0 });
    const original = mongoose.connection.db;
    mongoose.connection.db = {
      listCollections: () => ({ toArray: async () => [{ name: `archive_8453_0x${'ab'.repeat(20)}_trades` }] }),
      collection: () => ({ updateMany }),
    };
    try {
      await runArchiveRetention(new Date('2026-06-01T00:00:00Z'));
    } finally {
      mongoose.connection.db = original;
    }
    expectAllNulled(updateMany.mock.calls[1][1].$set);
  });
});
