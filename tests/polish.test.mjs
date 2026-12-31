import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PROFILE_BANNER, resolvePlayerAvatarFrame } from "../src/lib/avatar.ts";
import { battleHeadline, representativeOrder } from "../src/lib/battleOrder.ts";
import { liveLootDisplay, resourceKind, resourceSummary, untradableLoot } from "../src/lib/albionItems.ts";
import { createIdleLiveSession, mergeSession, normalizeLiveSession, sessionEconomy, computeHourlyRate } from "../src/lib/session.ts";
import { TEXT } from "../src/lib/i18n.ts";
import { guildDepositOnly, PRESETS } from "../src/lib/presets.ts";
import { auditRows, reviewPlayers } from "../src/lib/chestReview.ts";
import { auditReceiptSpec, buildSavePayload, formatReceiptDiscordText, pingRecordToCardData, receiptSpec } from "../src/lib/splitReceipt.ts";
import { freezeOfficerLoot, summarizeLoot } from "../src/lib/zvz.ts";

test("fresh profiles use the gothic cover and Arena while saved frames take precedence", () => {
  assert.equal(DEFAULT_PROFILE_BANNER, "/assets/banners/banner-17.jpg");
  const config = { player_avatar_frames: { ash: "none", frost: "crystal" } };
  assert.equal(resolvePlayerAvatarFrame(config, "New"), "arena");
  assert.equal(resolvePlayerAvatarFrame(config, "Ash"), "none");
  assert.equal(resolvePlayerAvatarFrame(config, "Frost"), "crystal");
});

test("mob templates cannot reach officer rows, audit or display labels", () => {
  const events = ["@MOB_KEEPER", " @mob_chest", "CASTLE_CHEST"].map((looted_from, i) => ({
    looted_from, player_name: "Player" + i, item_id: "T5_RUNE", quantity: 1, estimated_unit_value: 17,
  }));
  assert.equal(summarizeLoot(events).value, 17);
  assert.deepEqual(freezeOfficerLoot({ guild_loot: events }).names, ["Player2"]);
  assert.doesNotMatch(liveLootDisplay("T5_RUNE", "@MOB_KEEPER", true).name, /MOB/i);
});

test("CTA collapses payout controls by default and bank receipts survive history without transfers", () => {
  assert.ok(guildDepositOnly({ kind: "percent", bps: PRESETS.zvz.reserveBps }));
  assert.ok(!guildDepositOnly({ kind: "percent", bps: 0 }));
  assert.ok(!guildDepositOnly({ kind: "fixed", amount_silver: 10000 }));
  const data = {
    title: "CTA", activity: "zvz", guildOnly: true, guildTax: 41500, gross: 42000, repair: 500,
    perPerson: 0, distributable: 0, zone: "Avalanche Ravine", players: 88, objectives: 5,
    participants: [{ name: "ZeroTransfer", finalPayout: 0 }], folioId: "#END-4321",
    missingPlayers: [{ playerName: "Carrier", missingCount: 7, missingSilver: 5100 }],
  };
  for (const language of ["es", "en"]) {
    const saved = pingRecordToCardData(buildSavePayload("bank", data, ""));
    const spec = receiptSpec(saved, language);
    assert.deepEqual([spec.deposit, spec.subtitle, spec.players, spec.base, spec.total],
      [true, data.zone, 88, 5, 41500]);
    assert.deepEqual(spec.payouts, []);
    assert.equal(spec.pending, "");
    const text = formatReceiptDiscordText(saved, language);
    for (const value of [data.zone, data.folioId, TEXT[language].guildDeposit, spec.title, TEXT[language].missingLoot, "88", "5"])
      assert.ok(text.includes(value));
    assert.doesNotMatch(text, /ZeroTransfer|payout|pay per player|pago base|pago final/i);
  }
});

test("pending audit and export agree across 88 players without dropping the full roster", () => {
  const report = {
    players: Array.from({ length: 88 }, (_, i) => ({ player_name: "P" + i, total_missing: i === 86 ? 4 : 0 })),
    merge_summary: { total_raw_events: 88 }, items: [],
    suspicious_withdrawals: [{ player_name: "P87", net_withdrawn: 2, clearing_sweep: true }],
  };
  const rows = reviewPlayers(report);
  const sheet = pending => auditReceiptSpec(report, "zvz", "en", "", "West", 5, "", pending);
  assert.deepEqual(auditRows(rows, true).map(p => p.name), ["P86"]);
  assert.deepEqual(sheet(true).payouts.map(p => p.name), ["P86"]);
  assert.equal(sheet(false).players, 88);
  assert.equal(auditRows(rows, false).length, 88);
});

test("MUDOS alliance totals stay intact when repairing a stale guild headline", () => {
  const guild = (guild_name, players, kills, kill_fame) => ({ guild_name, players, kills, kill_fame, alliance_name: "MUDOS" });
  const a = guild("EL WEBO MIO", 28, 18, 4490000);
  const b = guild("VATOS LOCOS", 28, 9, 2690000);
  const stale = { id: 8, side_a: { players: 56, alliance_name: "MUDOS", primary_guild_name: b.guild_name, guilds_count: 2 } };
  for (const guilds of [[a, b], [b, a]]) {
    const [side, , label] = battleHeadline(stale, { ...stale, guilds });
    assert.equal(side.players, 56);
    assert.equal(label, "[MUDOS] EL WEBO MIO");
  }
  assert.equal([guild("B", 28, 18, 4490000), guild("Z", 27, 40, 9999999), guild("A", 28, 18, 1), a]
    .sort(representativeOrder)[0].guild_name, "B");
});

test("bound bag drops stay visible and ordinary tradable tomes are distinct", () => {
  const ids = ["T4_SKILLBOOK_NONTRADABLE", "T7_SKILLBOOK_GATHER_HIDE_NONTRADABLE", "OVERGIVENTOMEMETA", "T4_SILVERBAG_NONTRADABLE"];
  const session = normalizeLiveSession({ recentPickups: [...ids, "UNIQUE_UNLOCK_SKIN"].map(itemId => ({ itemId, source: "bag" })) });
  assert.deepEqual(session.recentPickups.map(i => i.itemId), ids);
  assert.ok(session.recentPickups.every(i => untradableLoot(i.itemId) && !i.estimatedSilver));
  assert.equal(untradableLoot("T4_SKILLBOOK_STANDARD"), false);
});

test("gathering separates raw enchantments and fishing excludes gear, journals and refined goods", () => {
  for (const type of ["ORE", "WOOD", "FIBER", "HIDE", "ROCK"])
    for (const level of [1, 2, 3, 4]) assert.equal(resourceKind("T8_" + type + "@" + level), "gathering");
  for (const id of ["T1_FISHSAUCE_LEVEL1", "T5_FISH_FRESHWATER_FOREST_RARE", "T1_SEAWEED", "T1_FISHCHOPS"])
    assert.equal(resourceKind(id), "fishing");
  for (const id of ["T8_TOOL_FISHINGROD", "T5_JOURNAL_FISHING", "T4_SKILLBOOK_GATHER_HIDE", "T5_PLANKS", "T5_STONEBLOCK"])
    assert.equal(resourceKind(id), null);
  const rows = ["T6_ROCK@1", "T6_ROCK_LEVEL1@1", "T6_ROCK@2", "T1_SEAWEED"]
    .map(itemId => ({ itemId, quantity: 3, estimatedSilver: 20 }));
  const totals = resourceSummary(rows, "gathering");
  assert.deepEqual([totals.units, totals.silver, totals.rows.length, computeHourlyRate(totals.silver, 60000)], [9, 60, 2, 3600]);
  assert.equal(resourceSummary(rows, "fishing").units, 3);
});

test("net includes withheld taxes exactly once, survives snapshots and can be negative", () => {
  const initial = createIdleLiveSession();
  const next = normalizeLiveSession({ estimatedSilver: 90, silverSpent: {
    repairs: 10, purchases: 20, trades: 30, taxes: 100, other: 60, withheld: 10,
  } });
  assert.deepEqual(sessionEconomy(next), { earned: 100, spent: 220, net: -120 });
  assert.equal(mergeSession(next, normalizeLiveSession(next)), next);
  assert.equal(sessionEconomy(mergeSession(next, { ...next, silverSpent: initial.silverSpent })).net, 90);
});

test("CTA hides the rendered payout editor and Individual shows the bound item with a dash", async t => {
  const { createServer } = await import("vite");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const server = await createServer({
    configFile: false, server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true }, esbuild: { jsx: "automatic" },
  });
  t.after(() => server.close());
  globalThis.document = { body: {} };
  t.after(() => { delete globalThis.document; });
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  });
  const { LootSplitStudio } = await server.ssrLoadModule("/src/components/LootSplitStudio.tsx");
  const { CombatLootSession } = await server.ssrLoadModule("/src/components/CombatLootSession.tsx");
  const { exampleChest } = await server.ssrLoadModule("/src/lib/zvzExample.ts");
  for (const language of ["es", "en"]) {
    const chest = exampleChest(language);
    const split = activity => renderToStaticMarkup(createElement(LootSplitStudio, {
      language, activity, chest: { ...chest, activity }, initialChestSilver: 10000,
      initialParticipantNames: chest.guild, contentTitle: "Test", missingPlayers: [], onClose() {},
    }));
    assert.ok(split("tracking").includes(TEXT[language].splitPeople));
    assert.ok(!split("zvz").includes(TEXT[language].splitPeople));
    const session = normalizeLiveSession({ recentPickups: [
      { itemId: "T4_SKILLBOOK_NONTRADABLE", quantity: 1, source: "bag" },
    ] });
    const markup = renderToStaticMarkup(createElement(CombatLootSession, { language, session, elapsedMs: 500 }));
    assert.ok(markup.includes(TEXT[language].nontradable));
    assert.ok(markup.slice(markup.indexOf(TEXT[language].nontradable)).includes("—"));
  }
});
