import test from "node:test";
import assert from "node:assert/strict";
import { summarizeLoot } from "../src/lib/zvz.ts";
import { exampleChest, createZvZParty, createCtaSample, ctaChest } from "../src/lib/zvzExample.ts";
import {
  lootOverview,
  playerSummary,
  resolveAuditIconId,
  reviewPlayers,
} from "../src/lib/chestReview.ts";
import { canonicalItemId } from "../src/lib/albionItems.ts";
import {
  formatDetectedWindowLabel,
  isValidUtcRangeInput,
  pickAutoDetectedWindow,
} from "../src/lib/partyAudit.ts";

test("ZvZ fixture stays out of the capture stream and both languages use the exact party pickups", () => {
  const party = createZvZParty(Date.parse("2027-01-01T00:09:00Z"));
  for (const language of ["es", "en"]) {
    const chest = exampleChest(language, party);
    assert.ok(chest.sample && !("party_members" in chest));
    assert.deepEqual(chest.members.map(m => m.player_name), party.rows.map(r => r.member.player_name));
    assert.notEqual(chest.deaths, exampleChest(language, party).deaths);
    const totals = lootOverview(chest.members, true);
    assert.equal(totals.players, 12);
    assert.equal(totals.silver, party.silver);
    assert.equal(totals.quantity, party.feed.reduce((sum, item) => sum + item.quantity, 0));
    assert.equal(totals.unpriced, 0);
    assert.equal(lootOverview(chest.members, false).silver, party.silver - totals.direct);
    assert.equal(chest.filter.first, Math.min(...party.feed.map(f => f.picked_at_ms)));
    for (const item of chest.feed) assert.equal(canonicalItemId(item.item_id), item.item_id);
    const raw = chest.raw.split("\n").slice(1).map(row => row.split("\t"));
    assert.ok(raw.every(cols => cols.length === 6 && cols[1] && cols[2]));
    assert.equal(raw.filter(cols => Number(cols[5]) < 0).length, 2);
    assert.ok(raw.some(cols => cols[1] === "Valen" && cols[5] === "4"));
  }
});

test("per-player summaries separate withdrawals from missing pickups even with standalone logs", () => {
  const report = {
    players: [{ player_name: "Mara", total_missing: 2 }, { player_name: "Nov", total_missing: 0 }],
    items: [{ player_name: "Nov", quantity_deposited: 3 }],
    suspicious_withdrawals: [{ player_name: "MARA", net_withdrawn: 2 }],
    merge_summary: { total_raw_events: 0 },
  };
  const [standalone, clear] = reviewPlayers(report);
  assert.deepEqual([standalone.missing, standalone.withdrawn, standalone.withdrawals.length], [0, 2, 0]);
  assert.equal(clear.deposited, 3);
  assert.equal(clear.status, 2);
  report.merge_summary.total_raw_events = 4;
  const [mixed] = reviewPlayers(report);
  assert.deepEqual([mixed.missing, mixed.withdrawn, mixed.withdrawals.length], [2, 2, 1]);
  assert.match(playerSummary(mixed, true), /Sacó del cofre \(-2\)/);
});

test("auto chest time-window picker isolates main deposit burst and labels sweeps cleanly", () => {
  const windows = [
    {
      id: "w-1",
      kind: "deposit_burst",
      start_utc: "2026-12-28 05:46:23",
      end_utc: "2026-12-28 05:47:26",
      entry_count: 7,
      player_count: 7,
      depositor_count: 7,
      total_deposits: 18,
      total_withdrawals: 0,
      primary_player: "Ex0n1xz",
    },
    {
      id: "w-2",
      kind: "clearing_sweep",
      start_utc: "2026-12-28 05:56:09",
      end_utc: "2026-12-28 05:57:29",
      entry_count: 4,
      player_count: 1,
      depositor_count: 0,
      total_deposits: 0,
      total_withdrawals: 47,
      primary_player: "Ex0n1xz",
    },
    {
      id: "w-3",
      kind: "deposit_burst",
      start_utc: "2026-12-29 05:47:03",
      end_utc: "2026-12-29 05:47:03",
      entry_count: 1,
      player_count: 1,
      depositor_count: 1,
      total_deposits: 1,
      total_withdrawals: 0,
      primary_player: "B1gBrian",
    },
  ];

  // Without a live session, selects main 7-player burst over clearing sweep & stray next-day deposit.
  assert.equal(pickAutoDetectedWindow(windows, "w-1", null)?.id, "w-1");
  // With a live session near Dec 29 05:40 UTC, matches Dec 29 burst.
  const dec29Session = Date.parse("2026-12-29T05:40:00Z");
  assert.equal(pickAutoDetectedWindow(windows, "w-1", dec29Session)?.id, "w-3");

  assert.equal(
    formatDetectedWindowLabel(windows[0], "es"),
    "28 dic · 05:46–05:47 UTC · 7 jug.",
  );
  assert.equal(
    formatDetectedWindowLabel(windows[1], "es"),
    "Vaciado · 05:56–05:57 · Ex0n1xz (-47)",
  );
  assert.equal(isValidUtcRangeInput("05:46"), true);
  assert.equal(isValidUtcRangeInput("2026-12-28 05:46:23"), true);
  assert.equal(isValidUtcRangeInput("25:99"), false);
});

test("officer clearing sweep receives neutral status and exact chest item IDs stay preserved", () => {
  const report = {
    players: [
      { player_name: "Ex0n1xz", total_missing: 47, estimated_missing_silver: 0 },
      { player_name: "Kaelen", total_missing: 0, estimated_missing_silver: 0 },
    ],
    items: [
      {
        player_name: "Ex0n1xz",
        item_name: "Cetro ornamental",
        item_id: "TREASURE_CEREMONIAL_RARITY2",
        clearing_sweep: true,
        enchantment: 0,
        quantity_deposited: 0,
        quantity_missing: 47,
      },
      {
        player_name: "Kaelen",
        item_name: "Troncos de roble rojo raro",
        item_id: "T6_WOOD_LEVEL2@2",
        clearing_sweep: false,
        enchantment: 2,
        quantity_deposited: 3,
        quantity_missing: 0,
      },
    ],
    suspicious_withdrawals: [
      {
        player_name: "Ex0n1xz",
        item_name: "Cetro ornamental",
        item_id: "TREASURE_CEREMONIAL_RARITY2",
        clearing_sweep: true,
        enchantment: 0,
        net_withdrawn: 47,
        timestamp: "2026-12-28 05:57:29",
      },
    ],
    merge_summary: { total_raw_events: 0 },
  };
  const rows = reviewPlayers(report);
  const officer = rows.find((r) => r.name === "Ex0n1xz");
  assert.equal(officer.clearingOnly, true);
  assert.equal(officer.status, 3);
  assert.match(playerSummary(officer, true), /Vaciado de cofre 47/);
  assert.match(playerSummary(officer, false), /Chest clearing 47/);

  // Exact item IDs from Rust/capture must never be overridden by market catalog entries.
  assert.equal(
    resolveAuditIconId("T6_WOOD_LEVEL2@2", "Troncos de roble rojo raro", 2, {
      "Troncos de roble rojo raro": "T7_WOOD",
    }),
    "T6_WOOD_LEVEL2@2",
  );
  assert.equal(
    resolveAuditIconId("T8_FIBER_LEVEL1@1", "Cáñamo fantasma poco común", 1, {}),
    "T8_FIBER_LEVEL1@1",
  );
  assert.equal(
    resolveAuditIconId("TREASURE_CEREMONIAL_RARITY2", "Cetro ornamental", 0, {}),
    "TREASURE_CEREMONIAL_RARITY2",
  );
});

test("CTA sample shares 68 guild looters and 12 allies, tradable pot and 3 objectives across audit and split", () => {
  const snapshot = createCtaSample(Date.parse("2027-01-01T00:09:00Z"));
  const guild = summarizeLoot(snapshot.guild_loot);
  assert.equal(guild.rows.length, 80);
  const local = createCtaSample(Date.parse("2027-01-01T00:09:00Z"), "guild");
  const guildOnly = summarizeLoot(local.guild_loot);
  assert.equal(guildOnly.rows.length, 68);
  assert.equal(snapshot.allies.size, 12);
  const myGuildSplit = summarizeLoot(snapshot.guild_loot.filter(item => !item.is_ally));
  const alliesSplit = summarizeLoot(snapshot.guild_loot.filter(item => Boolean(item.is_ally)));
  assert.equal(myGuildSplit.rows.length, 68);
  assert.equal(alliesSplit.rows.length, 12);
  assert.equal(myGuildSplit.value + alliesSplit.value, guild.value);
  assert.ok(alliesSplit.value > 0);
  assert.ok(guildOnly.value < guild.value);
  assert.deepEqual(guildOnly.rows, guild.rows.filter(row => !snapshot.allies.has(row.name)));
  const scopedSplit = ctaChest("es", local, false);
  assert.equal(scopedSplit.silver, guildOnly.value);
  assert.equal(scopedSplit.names.length, 68);
  assert.ok(scopedSplit.chest.feed.every(item => !snapshot.allies.has(item.player_name)));
  assert.equal(guild.rows.filter(row => row.combat).length, 3);
  assert.equal(snapshot.external_loot.length, 3);
  assert.ok(guild.bound.silver > 0);
  for (const language of ["es", "en"]) {
    const { names, silver, chest } = ctaChest(language, snapshot, true);
    const split = ctaChest(language, snapshot, false);
    assert.equal(split.chest.zone, undefined);
    assert.deepEqual(names, split.names);
    assert.equal(silver, guild.value);
    assert.equal(split.silver, silver);
    assert.equal(chest.objectives, 3);
    assert.ok(chest.sample && split.chest.sample);
    assert.deepEqual(chest, { ...split.chest, initialReview: true });
    assert.ok(snapshot.external_loot.every(e => !names.includes(e.player_name)));
    assert.ok(chest.feed.some(e => e.item_id.includes("SILVERBAG")));
    assert.doesNotMatch(chest.raw, /Bolsa de plata|Bag of Silver/);
    const depositors = new Set(chest.raw.split("\n").slice(1).map(row => row.split("\t")[1]));
    assert.equal(depositors.size, 77);
  }
});

test("Roaming and CTA carry the same enchanted gear values through the chest audit", () => {
  const party = createZvZParty();
  const cta = createCtaSample();
  const bow = party.feed.find(item => item.item_id === "T8_2H_LONGBOW@2");
  const halberd = party.feed.find(item => item.item_id === "T7_2H_HALBERD@2");
  assert.ok(bow.unit_price > 1_000_000 && bow.unit_price > halberd.unit_price);
  const copies = cta.guild_loot.filter(item => item.item_id === bow.item_id);
  assert.ok(copies.length > 0);
  assert.ok(copies.every(item => item.estimated_unit_value === bow.unit_price));
  const audit = ctaChest("es", cta, true).chest;
  assert.ok(audit.feed.some(item => item.item_id === bow.item_id && item.total_price === item.quantity * bow.unit_price));
});
