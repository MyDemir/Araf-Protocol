// [TR] BLG-IA-0005: child trade projeksiyonundaki cancel_proposal alanları şemada olmalı.
const fs = require('fs');
const path = require('path');
const Trade = require('../../backend/scripts/models/Trade');

const source = fs.readFileSync(path.join(__dirname, '../../backend/scripts/routes/orders.js'), 'utf8');

describe('orders child trade projection', () => {
  it('selects only cancel_proposal fields that exist in the Trade schema', () => {
    const fields = source.match(/(?<=")cancel_proposal\.\w+(?=")/g) || [];
    expect(fields.length).toBeGreaterThan(0);
    expect(fields.filter((f) => !Trade.schema.path(f))).toEqual([]);
  });
});
