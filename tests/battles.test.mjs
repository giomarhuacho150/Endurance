import test from "node:test";
import assert from "node:assert/strict";
import { orderBattles } from "../src/lib/battleOrder.ts";

test("battle ordering uses end time, fallback, offset and a stable tie break without mutating cache", () => {
  const rows = [
    { id: 1, total_fame: 10, end_time: "2026-03-04T20:00:00+02:00" },
    { id: 2, total_fame: 80, start_time: "2026-03-04T15:00:00Z", end_time: "2026-03-04T19:00:00Z" },
    { id: 3, total_fame: 60, start_time: "2026-03-04T20:00:00", end_time: "0001-01-01" },
    { id: 4, total_fame: 10, start_time: "unknown" },
    { id: 5, total_fame: 10, start_time: "2026-03-04T18:00:00Z" },
  ];
  for (const scope of ["guild", "recent", "zvz"]) {
    assert.deepEqual(orderBattles(rows, scope, "recent").map(b => b.id), [3, 2, 5, 1, 4]);
    assert.deepEqual(orderBattles(rows, scope, "fame").map(b => b.id),
      scope === "zvz" ? [2, 3, 5, 1, 4] : [3, 2, 5, 1, 4]);
  }
  assert.deepEqual(rows.map(b => b.id), [1, 2, 3, 4, 5]);
});
