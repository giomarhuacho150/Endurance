import assert from "node:assert/strict";
import test from "node:test";
import { matchesBattle, mergeBattlePage, orderBattles } from "../src/lib/battleOrder.ts";

const now = Date.parse("2026-12-30T12:00:00Z");
const next = { recent_offset: 150, fame_offset: 50, weekly: true, fresh: true, strict: false };
function battle(id, size, hours = 1) {
  return {
    id, total_players: size, total_fame: id * 100,
    end_time: new Date(now - hours * 3600000).toISOString(),
    matchup_label: "East vs West", guild_names: ["Cénit"], alliance_names: ["ICE"],
  };
}

test("battle pagination keeps the largest snapshot, both orders and a single ID per battle", () => {
  const first = mergeBattlePage(undefined, [battle(5, 500, 12), battle(1, 150)], "zvz", next, now);
  const second = mergeBattlePage(first, [battle(5, 75, 12), battle(3, 300, 6)], "zvz", next, now);
  assert.equal(first.rows.length, 2);
  assert.equal(second.rows.find(b => b.id === 5).total_players, 500);
  assert.deepEqual(orderBattles(second.rows, "zvz", "fame").map(b => b.id), [5, 3, 1]);
  assert.deepEqual(orderBattles(second.rows, "zvz", "recent").map(b => b.id), [1, 3, 5]);
  for (const repeated of [[], [battle(3, 310, 6)], [battle(8, 999, 44)]]) {
    assert.equal(mergeBattlePage(second, repeated, "zvz", next, now).next, null);
  }
});

test("five unique large fights across pages retire the 30-player fallback", () => {
  const quiet = mergeBattlePage(undefined, [battle(1, 29), battle(2, 30), battle(3, 50)], "zvz", next, now);
  assert.deepEqual(quiet.rows.map(b => b.id), [2, 3]);
  const active = mergeBattlePage(quiet, [4, 5, 6, 7].map(id => battle(id, 67)), "zvz", next, now);
  assert.deepEqual(active.rows.map(b => b.id), [3, 4, 5, 6, 7]);
  assert.equal(active.next.strict, true);
  assert.equal(mergeBattlePage(active, [battle(9, 49)], "zvz", next, now).next, null);
});

test("guild and recent pages keep small fights and search all fetched pages without network races", () => {
  for (const scope of ["guild", "recent"]) {
    const first = mergeBattlePage(undefined, [battle(91, 6, 90)], scope, next, now);
    const second = mergeBattlePage(first, [battle(98, 4)], scope, null, now);
    assert.equal(second.rows.length, 2);
    assert.deepEqual(second.rows.filter(b => matchesBattle(b, "98")).map(b => b.id), [98]);
    for (const term of [" CÉNIT ", "Ice", "east"]) assert.ok(matchesBattle(first.rows[0], term));
  }
});
