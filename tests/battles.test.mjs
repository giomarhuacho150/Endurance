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
  const opponent = { primary_guild_name: "VATOS LOCOS", players: 28, kills: 9, kill_fame: 2690000 };
  const detail = { id: 28, side_a: winner, side_b: opponent };
  const cached = { id: 28, side_a: opponent, side_b: winner };
  assert.equal(battleHeadline(cached, detail)[0].primary_guild_name, "EL WEBO MIO");
  assert.equal(battleHeadline(detail)[0].primary_guild_name, "EL WEBO MIO");
  assert.equal(battleHeadline({ ...cached, id: 29 }, detail)[0], opponent);
});

test("a partial battle snapshot cannot hide the largest alliance on either surface", () => {
  const fores = { primary_guild_name: "Fores", alliance_name: "MUDOS", players: 281, kills: 282, kill_fame: 172900000 };
  const opponent = { primary_guild_name: "iFures", players: 54 };
  const full = { id: 190, side_a: fores, side_b: opponent, matchup_label: "[MUDOS] Fores vs iFures" };
  const partial = { id: 190, side_a: opponent, side_b: { primary_guild_name: "Smogg", players: 22 } };
  for (const [row, detail] of [[full, partial], [partial, full]]) {
    assert.deepEqual(battleHeadline(row, detail), [fores, opponent, full.matchup_label]);
  }
});

test("battleHeadline keeps real battle top-2 matchups consistent across sidebar and header", () => {
  // Battle 1: Bloody Things (39p, 52k, 24.29M) vs Catadores de Toto (32p, 50k, 21.69M), never DAEMON (26p)
  const bloody = { primary_guild_name: "Bloody Things", players: 39, kills: 52, kill_fame: 24_290_000 };
  const catadores = { primary_guild_name: "Catadores de Toto", players: 32, kills: 50, kill_fame: 21_690_000 };
  const daemon = { primary_guild_name: "DAEMON", players: 26, kills: 11, kill_fame: 7_170_000 };
  const staleBattle1 = { id: 9101, side_a: catadores, side_b: daemon, matchup_label: "Catadores de Toto vs DAEMON" };
  const fullBattle1 = { id: 9101, side_a: bloody, side_b: catadores, matchup_label: "Bloody Things vs Catadores de Toto" };
  assert.deepEqual(battleHeadline(staleBattle1, fullBattle1), [bloody, catadores, fullBattle1.matchup_label]);

  // Battle 2: Epros (22p, 22k, 10.52M) vs EL WEBO MIO (28p, 18k, 4.49M) beats stale X EL ULTIMO REINO X vs VATOS LOCOS
  const epros = { primary_guild_name: "Epros", players: 22, kills: 22, kill_fame: 10_520_000 };
  const elWebo = { primary_guild_name: "EL WEBO MIO", players: 28, kills: 18, kill_fame: 4_490_000 };
  const reino = { primary_guild_name: "X EL ULTIMO REINO X", players: 23, kills: 14, kill_fame: 10_260_000 };
  const vatos = { primary_guild_name: "VATOS LOCOS", players: 28, kills: 9, kill_fame: 2_690_000 };
  const staleBattle2 = { id: 9201, side_a: reino, side_b: vatos, matchup_label: "X EL ULTIMO REINO X vs VATOS LOCOS" };
  const fullBattle2 = { id: 9201, side_a: epros, side_b: elWebo, matchup_label: "Epros vs EL WEBO MIO" };
  assert.deepEqual(battleHeadline(staleBattle2, fullBattle2), [epros, elWebo, fullBattle2.matchup_label]);
});
