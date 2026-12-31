import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LOOT_NAMES, TEXT, activityLabel, formatCompactSilver } from "../src/lib/i18n.ts";
import { ACTIVITIES, PRESETS, addUnnamedPlayers, buildInitialRoster } from "../src/lib/presets.ts";
import { freezeOfficerLoot, personalLoot, summarizeLoot } from "../src/lib/zvz.ts";
import {
  addCombatLoss,
  appendChestPage,
  lootOverview,
  removeCombatLoss,
  reviewPlayers,
} from "../src/lib/chestReview.ts";
import { sameParty, pickupsSince } from "../src/lib/partyHistory.ts";
import { auditPendingReturns, chestLogIsStale } from "../src/lib/partyAudit.ts";
import {
  auditReceiptSpec, buildSavePayload, computeReceiptLayoutFromData, formatReceiptDiscordText,
  pingRecordToCardData, receiptSpec,
} from "../src/lib/splitReceipt.ts";

test("Spanish and English dictionaries, activity labels and chest catalog stay aligned", () => {
  assert.deepEqual(Object.keys(TEXT.es).sort(), Object.keys(TEXT.en).sort());
  assert.equal(TEXT.en.combatTabSolo, "Solo");
  const tsv = readFileSync("src-tauri/assets/chest-items.tsv", "utf8").trim().split(/\r?\n/);
  for (const row of tsv) {
    const [id, es, en] = row.split("\t");
    if (id.startsWith("TREASURE_") || id.endsWith("_SILVERBAG_NONTRADABLE")) {
      assert.deepEqual(LOOT_NAMES[id], { es, en });
    }
  }
  for (const id of ACTIVITIES) {
    for (const lang of ["es", "en"]) {
      assert.ok(activityLabel(id, lang).trim());
      assert.ok(TEXT[lang][PRESETS[id].hint].trim());
    }
  }
});

test("presets configure economics and workflow independently of the roster", () => {
  assert.deepEqual(new Set(ACTIVITIES), new Set(Object.keys(PRESETS)));
  for (const preset of Object.values(PRESETS)) {
    assert.equal(preset.reserveBps, preset === PRESETS.zvz ? 10_000 : 0);
    assert.deepEqual(Object.keys(preset).sort(), ["bags", "hint", "objectives", "reserveBps", "scouts"]);
  }
  assert.equal(PRESETS.world_boss.scouts, true);
  assert.equal(PRESETS.castles.objectives, true);
});

test("officers can add arbitrary numbers to an existing carrier roster without changing roles or duplicating names", () => {
  const roster = buildInitialRoster(["member 1", "Member 1 ", "Carrier", " CARRIER "]);
  roster[1].role = "caller";
  roster[1].penaltyValue = 15;
  assert.deepEqual(buildInitialRoster([]), []);
  assert.equal(addUnnamedPlayers([], 1, "Member", "member").length, 1);
  const enlarged = addUnnamedPlayers(roster, 500, "Member", "scout");
  assert.equal(enlarged.length, 502);
  assert.equal(enlarged[2].name, "Member 2");
  assert.equal(enlarged.at(-1).role, "scout");
  assert.equal(enlarged[1], roster[1]);
  assert.equal(enlarged[1].penaltyValue, 15);
  assert.equal(enlarged[1].role, "caller");
  assert.equal(new Set(enlarged.map(p => p.id)).size, 502);
});

function pickup(player_name, item_id, quantity, second, silver = 0) {
  return {
    player_name, item_id, quality: 1, enchantment: 0, quantity, estimated_unit_value: 150,
    name_es: item_id, name_en: item_id, timestamp_utc: new Date(1700000000000 + second * 1000).toISOString(),
    source: item_id.endsWith("_NONTRADABLE") ? "nontradable" : "pvp",
    nontradable_silver: silver, looted_in_combat: false,
  };
}

test("single-carrier handoff keeps the guild ledger and period bag balances independent of external rats", () => {
  const snapshot = {
    guild_loot: [
      pickup("Mara", "T4_SILVERBAG_NONTRADABLE", 3, 10, 30000),
      pickup("MARA", "T4_SILVERBAG_NONTRADABLE", 2, 20, 20000),
      pickup("mara", "T4_SKILLBOOK_NONTRADABLE", 4, 20),
      { ...pickup("Mara", "T5_HEAD_PLATE_SET1", 1, 21), looted_in_combat: true },
      pickup("Mara", "T4_SKILLBOOK_STANDARD", 2, 22),
    ],
    external_loot: [pickup("Rat", "T8_MAIN_SWORD", 999, 13)],
  };
  const totals = summarizeLoot(snapshot.guild_loot);
  assert.equal(totals.rows.length, 1);
  assert.equal(totals.rows[0].combat, 1);
  assert.deepEqual([totals.quantity, totals.value], [3, 450]);
  const { names, members, feed, silver } = freezeOfficerLoot(snapshot);
  assert.deepEqual(names, ["Mara"]);
  assert.equal(silver, 450);
  assert.equal(feed.length, 5);
  assert.equal(members[0].looted_items.length, 4);
  assert.equal(lootOverview(members, true).unpriced, 0);
  assert.equal(lootOverview(members, true).quantity, 3);
  assert.deepEqual(personalLoot(members), [{ player_name: "Mara", silver: 50000, bags: 5, tomes: 4 }]);
  assert.deepEqual(personalLoot(pickupsSince(members, feed, 1700000015000)),
    [{ player_name: "Mara", silver: 20000, bags: 2, tomes: 4 }]);
});

test("stale logs use all UTC windows at second precision, even across midnight", () => {
  const pickup = Date.parse("2026-12-30T00:00:02.880Z");
  const old = { end_utc: "2026-12-29 23:59:52" };
  assert.equal(chestLogIsStale([old], pickup), true);
  assert.equal(chestLogIsStale([{ end_utc: "2026-12-30 00:00:02" }, old], pickup), false);
  assert.equal(chestLogIsStale([old, { end_utc: "2026-12-30 00:00:13" }], pickup), false);
  assert.equal(chestLogIsStale([old], null), false);
  assert.equal(chestLogIsStale([], pickup), false);
});

test("351 players and offsets survive history, text, receipt and audit projection without truncation", () => {
  const count = 351;
  const { names, silver } = freezeOfficerLoot({
    guild_loot: Array.from({ length: count }, (_, n) => pickup("P" + n, "T5_HEAD_PLATE_SET1", 1, n)),
  });
  assert.equal(names.length, count);
  const split = {
    title: "Lymhurst", activity: "castles", gross: silver, objectives: 3,
    repair: 0, guildTax: 0, callerPct: 0, callerSilver: 0, activeScouts: 0,
    scoutsTotalSilver: 0, perScoutSilver: 0, perPerson: 150, netAfterRepair: silver,
    players: count, nontradableToGuild: 100, distributable: silver - 100, utcStamp: "22:40 UTC",
    missingPlayers: names.map(playerName => ({ playerName, missingCount: 1, missingSilver: 150 })),
    participants: names.map((name, n) => ({
      name, role: "member", penaltySilver: 0, bonusSilver: 0, basePayout: 150,
      nontradableDeducted: n === count - 1 ? 100 : 0, finalPayout: n === count - 1 ? 50 : 150,
    })),
  };
  const payload = buildSavePayload("fixture", split, "");
  assert.equal(payload.party_cap, null);
  const loaded = pingRecordToCardData(payload);
  assert.equal(loaded.players, count);
  assert.equal(loaded.participants.length, count);
  assert.equal(loaded.missingPlayers.length, count);
  const spec = receiptSpec(loaded, "es");
  assert.equal(spec.subtitle, "3 cofres de castillo");
  for (const language of ["es", "en"]) {
    const label = activityLabel("castles", language);
    assert.equal(receiptSpec({ ...loaded, title: label + " · 22:40 UTC" }, language).title, label);
  }
  assert.equal(spec.payouts[count - 1].amount, 50);
  assert.equal(spec.payouts[count - 1].attention, false);
  assert.equal(spec.payouts[count - 1].pending, "Falta loot");
  const singlePending = { ...loaded, missingPlayers: [
    { playerName: " " + names[0].toLowerCase() + " ", missingCount: 1, missingSilver: 0 },
    { playerName: names[1], missingCount: 0, missingSilver: 0 },
  ] };
  const en = receiptSpec(singlePending, "en");
  assert.equal(en.payouts[0].pending, "Missing loot");
  assert.equal(en.pending, "");
  assert.equal(spec.pending, "");
  assert.ok(!formatReceiptDiscordText(singlePending, "en").includes(TEXT.en.pendingChest));
  assert.ok(receiptSpec({ ...singlePending, participants: [] }, "en").pending.includes(TEXT.en.pendingChest));
  assert.equal(en.payouts.filter(p => p.pending).length, 1);
  assert.ok(formatReceiptDiscordText(singlePending, "en").includes(names[0] + " · Missing loot"));
  assert.equal(spec.summary.find(e => e.label === TEXT.es.boundRetained).amount, -100);
  assert.equal(computeReceiptLayoutFromData(loaded, "es").rows, 88);
  assert.match(formatReceiptDiscordText(loaded, "en"), /3 castle chests/);
  assert.match(formatReceiptDiscordText(loaded, "en"), /Bags deducted/);

  const audit = auditReceiptSpec({
    players: names.map(player_name => ({ player_name, total_missing: 1 })),
    items: names.map(player_name => ({ player_name, quantity_deposited: 0, estimated_missing_value: 150 })),
    suspicious_withdrawals: [], merge_summary: { total_raw_events: count },
  }, "castles", "es", "Lymhurst", "Guild", 3, "22:40 UTC");
  assert.equal(audit.audit, true);
  assert.equal(audit.payouts.length, count);
  assert.equal(audit.total, silver);
  assert.equal(audit.base, count);
});

test("a chest clearing plus personal pickups cannot generate duplicate pending returns", () => {
  const report = {
    chest_only: true, merge_summary: { total_raw_events: 2 },
    nontradable_by_player: [{ player_name: "Nix", silver: 10000, bags: 1, tomes: 1 }],
    players: [{ player_name: "Nix", total_missing: 4 }],
    items: [{ player_name: "Nix", quantity_missing: 4, quantity_deposited: 0, clearing_sweep: true, estimated_missing_value: 230 }],
    suspicious_withdrawals: [{ player_name: "Nix", net_withdrawn: 4, clearing_sweep: true }],
  };
  assert.deepEqual(auditPendingReturns(report, [{ player_name: "Nix" }]), []);
  assert.equal(reviewPlayers(report)[0].clearingOnly, true);
  const sheet = auditReceiptSpec(report, "zvz", "es", "", undefined, 0, "");
  assert.equal(sheet.payouts[0].badge, TEXT.es.chestClearing);
  assert.equal(sheet.base, 0);
  assert.equal(sheet.total, 0);
});

test("the receipt distinguishes World Boss Scout bonuses, regear and guild-bank settlements", () => {
  const data = {
    activity: "world_boss", title: "Lymhurst", gross: 100000, guildTax: 10000,
    repair: 0, perPerson: 40000, distributable: 90000, scoutsTotalSilver: 10000,
    players: 2, missingPlayers: [], participants: [
      { name: "Guard", role: "scout", finalPayout: 50000, basePayout: 40000, roleBonusSilver: 10000, penaltySilver: 0 },
      { name: "Carrier", role: "member", finalPayout: 40000, basePayout: 40000, penaltySilver: 0 },
    ],
  };
  for (const language of ["es", "en"]) {
    const t = TEXT[language];
    const boss = receiptSpec(data, language);
    assert.equal(boss.payouts[0].badge, "Scout");
    assert.equal(boss.summary.find(e => e.label === t.presetReserve).amount, -10000);
    assert.equal(boss.summary.find(e => e.label === t.presetScouts).amount, 10000);
    const cta = receiptSpec({
      ...data, activity: "zvz", guildTax: 100000, distributable: 0,
      participants: [], scoutsTotalSilver: 0, perPerson: 0,
    }, language);
    assert.equal(cta.deposit, true);
    assert.equal(cta.total, 100000);
    assert.deepEqual(cta.payouts, []);
  }
});

test("chest pages preserve earlier rows and ignore exact overlaps", () => {
  const one = "Date\tPlayer\tItem\n10:00\tMara\tHuargo";
  const two = one + "\n10:01\tMara\tHuargo";
  const combined = appendChestPage(one, two.replaceAll("\n", "\r\n"));
  assert.equal(combined, two);
  assert.equal(appendChestPage(combined, one), two);
});

test("large party snapshots ignore ticks and retain late changes outside the feed", () => {
  const { members } = freezeOfficerLoot({
    guild_loot: Array.from({ length: 412 }, (_, i) => pickup("P" + i % 19, "T5_BAG_" + i, 1, i)),
  });
  const first = { party_members: members, updated_at_ms: 100 };
  const next = structuredClone(first);
  next.updated_at_ms += 850;
  assert.equal(sameParty(first, next), true);
  next.party_members[18].looted_items.at(-1).estimated_unit_value++;
  assert.equal(sameParty(first, next), false);
  next.party_members[18].looted_items.at(-1).estimated_unit_value--;
  next.party_members[0].damage_taken = 500;
  assert.equal(sameParty(first, next), false);
});

test("audit PNG separates missing pickups, net withdrawals and chest clearing in both languages", () => {
  const item = { player_name: "Ashvale", item_name: "Alabarda del gran maestro", enchantment: 2,
    quantity_missing: 1, quantity_deposited: 0, estimated_missing_value: 34000 };
  const withdrawal = { player_name: "Leo", item_name: "Capa .1", enchantment: 1, net_withdrawn: 2 };
  const report = {
    players: [{ player_name: "Ashvale", total_missing: 1 }],
    items: [item, { ...item, quantity_missing: 0, item_name: "Devuelta", estimated_missing_value: 0 }],
    suspicious_withdrawals: [withdrawal, { ...withdrawal, player_name: "Ashvale", clearing_sweep: true }],
    merge_summary: { total_raw_events: 2 },
  };
  const sheet = auditReceiptSpec(report, "castles", "es", "", "Guild", 3, "");
  assert.equal(sheet.total, 34000);
  assert.equal(sheet.base, 3);
  const ash = sheet.payouts.find(p => p.name === "Ashvale");
  assert.deepEqual(ash.missing, ["1× Alabarda del gran maestro .2"]);
  assert.equal(ash.badge, "Pendiente");
  assert.equal(ash.silver, 34000);
  const leo = sheet.payouts.find(p => p.name === "Leo");
  assert.deepEqual(leo.missing, ["2× Capa .1"]);
  assert.equal(leo.badge, "Retiró");
  const standalone = auditReceiptSpec({
    chest_only: true, merge_summary: { total_raw_events: 0 },
    players: [{ player_name: "Leo", total_missing: 2 }],
    items: [{ ...item, ...withdrawal, item_name: "Cape", quantity_missing: 2 }],
    suspicious_withdrawals: [withdrawal],
  }, "zvz", "en", "", undefined, 0, "");
  assert.equal(standalone.base, 2);
  assert.equal(standalone.payouts[0].badge, "Withdrew");
  assert.deepEqual(standalone.payouts[0].missing, ["2× Cape .1"]);
  assert.equal(standalone.headings.detail, TEXT.en.auditMissingDetail);
});

test("chest tabs rank by silver then quantity across completed statuses", () => {
  const item = (player_name, quantity_missing, quantity_deposited, estimated_unit_value) => ({
    player_name, quantity_missing, quantity_deposited, estimated_unit_value,
    estimated_missing_value: quantity_missing * estimated_unit_value,
  });
  const items = [
    item("Ada", 8, 0, 100), item("Zed", 1, 0, 450000), item("Kai", 2, 0, 225000),
    item("Leo", 0, 8, 50), item("Bo", 0, 1, 5000000),
    item("Zoe", 0, 2, 2000000), item("Zoe", 0, 1, 1000000),
  ];
  const players = items.map(({ player_name, quantity_missing }) => ({
    player_name, total_missing: quantity_missing, total_lost_on_death: player_name === "Leo" ? 1 : 0,
  }));
  const rows = reviewPlayers({ items, players, suspicious_withdrawals: [], merge_summary: { total_raw_events: 8 } });
  assert.deepEqual(rows.map(row => row.name), ["Kai", "Zed", "Ada", "Zoe", "Bo", "Leo"]);
  assert.equal(formatCompactSilver(-rows[0].missingSilver, "en", true), "-450.0K");
  assert.equal(formatCompactSilver(rows[3].depositedSilver, "es", true), "5,0M");
});

test("marking an item as lost in combat and clicking Undo restores exact pending state", () => {
  const pendingItem = {
    item_key: "t8_main_dagger@1|q3",
    player_name: "Kaelia",
    item_id: "T8_MAIN_DAGGER@1",
    item_name: "Dagger",
    enchantment: 1,
    quality: 3,
    quantity_looted: 1,
    quantity_deposited: 0,
    quantity_withdrawn: 0,
    quantity_lost_on_death: 0,
    quantity_resolved: 0,
    quantity_missing: 1,
    estimated_unit_value: 1_895_000,
    estimated_missing_value: 1_895_000,
  };
  const otherItem = {
    ...pendingItem,
    item_key: "t8_head_cloth_set1|q2",
    player_name: "Rookfall",
    item_id: "T8_HEAD_CLOTH_SET1",
    item_name: "Cowl",
    enchantment: 0,
    quality: 2,
    estimated_unit_value: 420_000,
    estimated_missing_value: 420_000,
  };

  // Mark Kaelia's dagger as lost in combat -> added to deaths, moves from Pending (0) to Delivered/With losses (1).
  let deaths = addCombatLoss([], pendingItem);
  deaths = addCombatLoss(deaths, otherItem);
  assert.equal(deaths.length, 2);

  const afterMark = reviewPlayers({
    items: [{
      ...pendingItem,
      quantity_lost_on_death: 1,
      quantity_missing: 0,
      estimated_missing_value: 0,
    }],
    players: [{ player_name: "Kaelia", total_missing: 0, total_lost_on_death: 1 }],
    suspicious_withdrawals: [],
    merge_summary: { total_raw_events: 1 },
  });
  assert.equal(afterMark[0].status, 1);
  assert.equal(afterMark[0].missing, 0);
  assert.equal(afterMark[0].lost, 1);

  // Undo Kaelia's combat loss -> removes only Kaelia's loss entry, leaving Rookfall untouched.
  const afterUndoDeaths = removeCombatLoss(deaths, {
    ...pendingItem,
    quantity_lost_on_death: 1,
    quantity_missing: 0,
  });
  assert.equal(afterUndoDeaths.length, 1);
  assert.equal(afterUndoDeaths[0].player, "Rookfall");

  // Re-audited state returns Kaelia cleanly back to Pending (0) with full missing silver restored.
  const restored = reviewPlayers({
    items: [pendingItem],
    players: [{ player_name: "Kaelia", total_missing: 1, total_lost_on_death: 0 }],
    suspicious_withdrawals: [],
    merge_summary: { total_raw_events: 1 },
  });
  assert.equal(restored[0].status, 0);
  assert.equal(restored[0].missing, 1);
  assert.equal(restored[0].lost, 0);
  assert.equal(restored[0].missingSilver, 1_895_000);
});
