import test from "node:test";
import assert from "node:assert/strict";
import { battleHeadline, orderBattles } from "../src/lib/battleOrder.ts";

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

test("the selected battle card and header share the same ranked 28-vs-28 snapshot", () => {
  const winner = { primary_guild_name: "EL WEBO MIO", players: 28, kills: 18, kill_fame: 6490000 };
  const opponent = { primary_guild_name: "VATOS LOCOS", players: 28, kills: 7, kill_fame: 2890000 };
  const detail = { id: 28, side_a: winner, side_b: opponent };
  const cached = { id: 28, side_a: opponent, side_b: winner };
  assert.equal(battleHeadline(cached, detail)[0].primary_guild_name, "EL WEBO MIO");
  assert.equal(battleHeadline(detail)[0].primary_guild_name, "EL WEBO MIO");
  assert.equal(battleHeadline({ ...cached, id: 29 }, detail)[0], opponent);
});
