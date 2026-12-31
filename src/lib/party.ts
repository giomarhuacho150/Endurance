import { fraction, nonNegative, perSecond } from "./combatMath.ts";
import { parseEnchantmentFromItemId, parseItemTier } from "./albionItems.ts";
import { formatSilver } from "./i18n.ts";
import type { Language, LiveCombatPlayer, PartyLootFeedItem, PartyRole } from "../types/endurance";

export function compareRanking(a: { name: string; value: number }, b: { name: string; value: number }) {
  return b.value - a.value || a.name.toLowerCase().localeCompare(b.name.toLowerCase(), "en")
    || a.name.localeCompare(b.name, "en");
}

export function partyRowsFor(members: LiveCombatPlayer[]) {
  return members.map((player) => {
    const member = {
      ...player,
      damage: nonNegative(player.damage),
      healing: nonNegative(player.healing),
      damage_taken: nonNegative(player.damage_taken ?? 0),
    };
    const quantity = member.looted_items.reduce((sum, item) => sum + nonNegative(item.quantity), 0);
    const silver = member.looted_items.reduce(
      (sum, item) => sum + nonNegative(item.quantity) * nonNegative(item.estimated_unit_value),
      nonNegative(member.direct_silver),
    );
    return { member, quantity, silver: nonNegative(silver) };
  });
}

// View-only fixtures. Never dispatch them to the live listener or observeParty.
export function createExampleParty(now = Date.now(), zvz = false) {
  const members: LiveCombatPlayer[] = [];
  const fame = [268_430, 271_850, 294_170, 307_520, 262_940, 251_460,
    282_610, 278_420, 286_730, 255_190, 311_650, 248_380];
  function add(name: string, role: PartyRole, weapon: string, damage: number, healing: number, silver: number, damage_taken: number) {
    members.push({
      player_id: null, player_name: name, is_leader: members.length === 0,
      fame: zvz ? fame[members.length] : Math.round(fame[members.length] / 7),
      role, weapon_id: weapon, damage, healing, damage_taken, direct_silver: silver, looted_items: [],
    });
  }
  add("Rookfall", "tank", "T8_MAIN_MACE_HELL@2", 47340, 1800, 28124, 156420);
  add("Sylva", "healer", "T8_MAIN_HOLYSTAFF_AVALON@2", 6480, 188280, 22040, 38940);
  add("Valen", "dps", "T8_2H_CLEAVER_HELL@2", 234900, 3240, 20200, 87860);
  add("Kaelia", "dps", "T8_2H_BOW_KEEPER@3", 281160, 1080, 16400, 39250);
  add("Aster", "support", "T8_2H_ENIGMATICORB_MORGANA@2", 28620, 2160, 15136, 57140);

  if (zvz) {
    add("Calder", "tank", "T8_2H_MACE@1", 43110, 0, 11200, 134730);
    add("Míriel", "healer", "T7_2H_HOLYSTAFF_HELL@2", 8240, 223910, 16700, 45920);
    add("Tamar", "dps", "T8_2H_HALBERD@1", 195300, 1270, 35000, 93560);
    add("Nox", "dps", "T7_2H_LONGBOW@2", 195920, 680, 18300, 31650);
    add("Eira", "support", "T7_2H_ARCANESTAFF@2", 30500, 1840, 14800, 49680);
    add("Kepler", "dps", "T8_2H_FIRESTAFF@1", 290520, 0, 18500, 36210);
    add("Senda", "tank", "T7_2H_HAMMER@2", 73820, 1210, 9500, 120890);
  }

  const feed: PartyLootFeedItem[] = [];
  function drop(index: number, item_id: string, name_es: string, name_en: string, quality: number, quantity: number, unit_price: number) {
    const player = members[index];
    const picked_at_ms = now - (5 + feed.length * 22) * 1000;
    const timestamp = new Date(picked_at_ms).toISOString();
    const enchantment = parseEnchantmentFromItemId(item_id);
    const item = { item_id, name_es, name_en, enchantment, quality, quantity };
    player.looted_items.push({ ...item, estimated_unit_value: unit_price, timestamp_utc: timestamp });
    feed.push({
      ...item, item_name: name_es, tier: parseItemTier(item_id), player_name: player.player_name,
      id: "example-" + feed.length, unit_price, total_price: quantity * unit_price, timestamp, picked_at_ms,
    });
  }
  drop(3, "T7_2H_BOW_KEEPER@1", "Arco de Badon", "Bow of Badon", 3, 1, 268000);
  drop(2, "T8_RELIC", "Reliquia del anciano", "Elder’s Relic", 1, 6, 22300);
  drop(0, "T6_ARMOR_PLATE_SET3@2", "Armadura de guardián", "Guardian Armor", 4, 1, 129000);
  drop(1, "T7_BAG@1", "Bolsa del gran maestro", "Grandmaster’s Bag", 2, 1, 85700);
  drop(4, "T7_SOUL", "Alma del gran maestro", "Grandmaster’s Soul", 1, 15, 3500);
  drop(2, "T6_RUNE", "Runa del maestro", "Master’s Rune", 1, 42, 320);
  if (zvz) {
    // Illustrative unit prices shared by Roaming and CTA. Two-handed weapons
    // use 32 refined materials, helmets and capes use eight.
    drop(5, "T8_2H_HALBERD@1", "Alabarda del anciano", "Elder’s Halberd", 3, 1, 598_000);
    drop(6, "T7_HEAD_PLATE_SET3@2", "Casco de guardián del gran maestro", "Grandmaster’s Guardian Helmet", 4, 1, 168_000);
    drop(7, "T8_2H_LONGBOW@2", "Arco largo del anciano", "Elder’s Longbow", 4, 1, 1_890_000);
    drop(8, "T7_BAG@1", "Bolsa del gran maestro", "Grandmaster’s Bag", 3, 2, 98200);
    drop(9, "T8_ARMOR_CLOTH_SET2@1", "Túnica de clérigo del anciano", "Elder’s Cleric Robe", 2, 1, 288500);
    drop(10, "T6_POTION_HEAL", "Poción de curación mayor", "Major Healing Potion", 1, 11, 4210);
    drop(11, "T8_SHOES_PLATE_SET1@1", "Botas de soldado del anciano", "Elder’s Soldier Boots", 3, 1, 175900);
    drop(3, "T7_2H_HALBERD@2", "Alabarda del gran maestro", "Grandmaster’s Halberd", 4, 1, 648_000);
    drop(1, "T7_CAPE@2", "Capa del gran maestro", "Grandmaster’s Cape", 2, 1, 162_000);
    drop(0, "T8_RELIC", "Reliquia del anciano", "Elder’s Relic", 1, 8, 22300);
    drop(7, "T8_BAG", "Bolsa del anciano", "Elder’s Bag", 2, 1, 96000);
    drop(10, "T8_ARMOR_PLATE_SET2", "Armadura de caballero del anciano", "Elder’s Knight Armor", 3, 1, 187000);
  }
  const rows = partyRowsFor(members);
  return { rows, feed, silver: rows.reduce((sum, row) => sum + row.silver, 0), zone: zvz ? "Arthur’s Rest" : "Avalon", elapsedMs: zvz ? 1_260_000 : 180_000 };
}

function formatRankingLines(
  entries: readonly { name: string; value: number }[],
  heading: string,
  rateUnit: "DPS" | "HPS",
  elapsedMs: number,
  language: Language,
): string {
  const es = language === "es";
  const fmt = (n: number) => formatSilver(n, language);
  const total = entries.reduce((sum, entry) => sum + entry.value, 0);
  if (total <= 0) return "";

  const lines = [`${heading} · ${fmt(total)}`];
  for (let i = 0; i < entries.length; i += 1) {
    const { name, value } = entries[i];
    const pctRaw = (fraction(value, total) * 100).toFixed(1);
    const pct = es ? pctRaw.replace(".", ",") : pctRaw;
    const rate = fmt(perSecond(value, elapsedMs));
    lines.push(`${i + 1}. ${name} — ${fmt(value)} (${pct}% · ${rate} ${rateUnit})`);
  }
  return lines.join("\n");
}

export function formatPartyHealingCopy(
  members: readonly LiveCombatPlayer[],
  elapsedMs: number,
  language: Language,
): string {
  const es = language === "es";
  const positive = members
    .map((member) => ({
      name: member.player_name.trim(),
      role: member.role ?? "unknown",
      value: nonNegative(member.healing),
    }))
    .filter((entry) => entry.name.length > 0 && entry.value > 0);

  if (positive.length === 0) return "";

  // Dedicated healer separation: whenever at least one Healer has healing > 0,
  // copy strictly Healers so Support/DPS/Tank self-heal noise never pollutes the report.
  const dedicatedHealers = positive
    .filter((entry) => entry.role === "healer")
    .sort(compareRanking);

  let selected = dedicatedHealers;
  if (selected.length === 0) {
    const partyTotal = positive.reduce((sum, entry) => sum + entry.value, 0);
    const meaningful = positive
      .filter((entry) => fraction(entry.value, partyTotal) >= 0.05)
      .sort(compareRanking);
    selected = meaningful.length > 0 ? meaningful : [...positive].sort(compareRanking);
  }

  return formatRankingLines(
    selected,
    es ? "Top Curación" : "Top Healing",
    "HPS",
    elapsedMs,
    language,
  );
}

export function formatPartyRankingCopyText(
  members: readonly LiveCombatPlayer[],
  metric: "damage" | "healing",
  elapsedMs: number,
  language: Language,
): string {
  if (metric === "healing") {
    return formatPartyHealingCopy(members, elapsedMs, language);
  }
  const es = language === "es";
  const active = members
    .map((member) => ({
      name: member.player_name.trim(),
      value: nonNegative(member.damage),
    }))
    .filter((entry) => entry.name.length > 0 && entry.value > 0)
    .sort(compareRanking);

  return formatRankingLines(
    active,
    es ? "Top Daño" : "Top Damage",
    "DPS",
    elapsedMs,
    language,
  );
}

// Synthetic view data only. Keep the same IDs across successive frames.
export function stressParty(players: number, count: number, tick = 0) {
  const base = createExampleParty(1_750_000_000_000, true);
  const members: LiveCombatPlayer[] = Array.from({ length: players }, (_, i) => ({
    ...base.rows[i % base.rows.length].member,
    player_name: "Player" + String(i).padStart(2, "0"),
    is_leader: i === 0, fame: (base.rows[i % base.rows.length].member.fame ?? 0) + tick, looted_items: [],
  }));
  const feed = Array.from({ length: count }, (_, i) => {
    const item = base.feed[i % base.feed.length];
    const member = members[i % players];
    const picked_at_ms = 1_750_000_000_000 + i * 10;
    const timestamp = new Date(picked_at_ms).toISOString();
    member.damage += tick;
    member.looted_items.push({
      item_id: item.item_id, name_es: item.name_es, name_en: item.name_en,
      quality: item.quality, enchantment: item.enchantment, quantity: 1,
      estimated_unit_value: item.unit_price, timestamp_utc: timestamp,
    });
    return { ...item, player_name: member.player_name, id: "stress-" + i, timestamp,
      picked_at_ms, quantity: 1, total_price: item.unit_price };
  }).reverse();
  const rows = partyRowsFor(members);
  return { ...base, rows, feed, silver: rows.reduce((sum, row) => sum + row.silver, 0) };
}
