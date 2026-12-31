import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { api } from "../src/lib/tauri.ts";
import { appendChestPage, auditRows, reviewPlayers } from "../src/lib/chestReview.ts";
import { reviewPartyChest } from "../src/lib/partyAudit.ts";

test("quoted ES/EN pages overlap once and live aliases match either language", async t => {
  const rows = readFileSync("tests/fixtures/chest.tsv", "utf8").trim().split("\n");
  const raw = appendChestPage(rows.slice(0, 3).join("\r\n"), rows.slice(3).join("\n"));
  assert.equal(raw.split("\n").length, 7);
  t.mock.method(api, "runAudit", input => input);
  const input = await reviewPartyChest({
    detected_language: "es",
    entries: [{ item_name: rows[5].split("\t")[2].slice(1, -1), enchantment: 2, quality: 3 }],
  }, {
    members: [{ player_name: "Miriel", looted_items: [{
      name_es: "Báculo sagrado del anciano .2", name_en: "Elder’s Holy Staff .2", enchantment: 2, quality: 3,
    }] }], deaths: [], resolutions: [], guild: [],
  }, "en");
  assert.equal(input.chest_entries[0].item_name, input.caller_batches[0].events[0].item_name);
  assert.equal(input.chest_entries[0].quality, 3);
});

test("delivered excludes partial, loss-only and open withdrawals", () => {
  const rows = reviewPlayers({
    merge_summary: { total_raw_events: 4 },
    players: ["Míriel", "Scout", "A", "B"].map(player_name => ({
      player_name, total_missing: Number(player_name === "A"), total_lost_on_death: Number(player_name === "B"),
    })),
    items: [" Miriel ", "Scout", "A"].map(player_name => ({ player_name, quantity_deposited: 1 })),
    suspicious_withdrawals: [{ player_name: "Scout", net_withdrawn: 1 }],
  });
  assert.deepEqual(auditRows(rows, "delivered").map(r => r.name), ["Míriel"]);
  assert.equal(auditRows(rows, true).length, 2);
});

test("an empty UTC window cannot turn all live pickups into pending returns", async t => {
  const run = t.mock.method(api, "runAudit", () => null);
  const result = await reviewPartyChest({ entries: [] }, { members: [], deaths: [], resolutions: [], guild: [] }, "es");
  assert.equal(result, undefined);
  assert.equal(run.mock.callCount(), 0);
});

test("clearing sweeps alone never trigger pending alerts", () => {
  const rows = reviewPlayers({
    chest_only: true, players: [{ player_name: "Mara", total_missing: 3 }],
    suspicious_withdrawals: [{ player_name: "Mara", net_withdrawn: 3, clearing_sweep: true }],
    items: [{ player_name: "Mara", quantity_missing: 3, quantity_deposited: 0, clearing_sweep: true }],
  });
  assert.equal(auditRows(rows, true).length, 0);
  assert.equal(auditRows(rows, "delivered").length, 0);
});
