import test from "node:test";
import assert from "node:assert/strict";
import { utcMonth, shiftMonth } from "../src/lib/farmingMonth.ts";

test("profit months follow UTC across local New Year and support historical navigation", () => {
  assert.equal(utcMonth(Date.parse("2027-01-01T00:59:59+01:00")), "2026-12");
  assert.equal(utcMonth(Date.parse("2026-12-31T19:00:00-05:00")), "2027-01");
  assert.equal(shiftMonth("2026-12", 1), "2027-01");
  assert.equal(shiftMonth("2027-01", -1), "2026-12");
  assert.equal(shiftMonth("2024-02", 1), "2024-03");
});
