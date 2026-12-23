"use strict";

const Order = require("../../backend/scripts/models/Order");
const Trade = require("../../backend/scripts/models/Trade");

const paths = [
  ["Order", Order, "market.fiat_currency"],
  ["Trade", Trade, "financials.fiat_currency"],
];

describe("fiat_currency enum derives from the rail catalog", () => {
  for (const [name, Model, path] of paths) {
    const check = async (value) => {
      const doc = new Model();
      doc.set(path, value);
      try {
        await doc.validate(path);
        return undefined;
      } catch (err) {
        return err.errors[path];
      }
    };
    it(`${name}: catalog fiat (GBP, TRY, USD, EUR) and null pass`, async () => {
      for (const v of ["GBP", "TRY", "USD", "EUR", null]) expect(await check(v)).toBeUndefined();
    });
    it(`${name}: non-catalog fiat is rejected`, async () => {
      expect(await check("XYZ")).toBeDefined();
    });
  }
});
