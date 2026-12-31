import { createExampleParty } from "./party.ts";
import { boundKind, freezeOfficerLoot } from "./zvz.ts";
import { LOOT_NAMES } from "./i18n.ts";
import type { Language, PartyLootFeedItem, ZvzLoot, ZvzSnapshot } from "../types/pandora";
import type { SplitChestSnapshot } from "../components/SplitChest";

export function createZvZParty(now = Date.now()) {
  return createExampleParty(now - 8 * 60_000, true);
}

// Generate an ordinary Albion log from the same immutable pickups seen in
// Grupo. It passes through the native parser, filters and audit engine.
export function exampleChest(language: Language, party = createZvZParty()): SplitChestSnapshot {
  const members = party.rows.map(({ member }) => member);
  return {
    ...sampleLog(language, party.feed), members, activity: "castles",
    guild: members.map(player => player.player_name),
  };
}

function sampleLog(language: Language, feed: PartyLootFeedItem[], cta = false) {
  const es = language === "es";
  const first = Math.min(...feed.map(item => item.picked_at_ms));
  const last = Math.max(...feed.map(item => item.picked_at_ms));
  const lines = [es
    ? "Fecha\tJugador\tObjeto\tEncantamiento\tCalidad\tCantidad"
    : "Date\tPlayer\tItem\tEnchantment\tQuality\tAmount"];
  const move = (item: PartyLootFeedItem, quantity: number, player = item.player_name) => {
    const time = new Date(last + 120_000 + lines.length * (cta ? 1200 : 8000)).toISOString().slice(0, 19).replace("T", " ");
    lines.push([time, player, es ? item.name_es : item.name_en, item.enchantment, item.quality, quantity].join("\t"));
  };
  for (const item of feed) {
    if (boundKind(item.item_id)) continue;
    if (cta) {
      // Leave three distinct deposits outstanding in the local audit.
      if (item.player_name !== "Ashvale" && item.player_name !== "Thornfall" && item.player_name !== "Wolfsong") {
        move(item, item.quantity);
      }
      continue;
    }
    if (item.item_id === "T7_2H_HALBERD@2") continue;
    const short = item.player_name === "Valen" && item.item_id === "T8_RELIC" ? 2 : 0;
    move(item, item.quantity - short);
    if (item.player_name === "Nox") move(item, -1);
    if (item.item_id === "T8_2H_LONGBOW@2") move(item, -1, "Aster");
  }
  return {
    sample: true, feed, raw: lines.join("\n"),
    deaths: [], resolutions: [], guildName: "Valle de Ceniza",
    filter: { period: "session" as const, first, time: new Date(first).toISOString().slice(11, 16) },
  };
}

// Never publish a fixture to the capture stream or use the live roster for it.
export function createCtaSample(now = Date.now(), scope: ZvzSnapshot["scope"] = "alliance") {
  const allies = new Set<string>();
  const gear = createZvZParty(now).feed.filter(item => item.quality > 1);
  const guild_loot: ZvzLoot[] = [];
  const roots = ["Ash", "Thorn", "Wolf", "Hawk", "Storm", "Raven", "Iron", "Flint", "Frost", "Ember"];
  const endings = ["vale", "fall", "song", "thorn", "wing", "keep", "brook", "blade"];
  const drops = ["TREASURE_CEREMONIAL_RARITY3", "TREASURE_AVALON_RARITY2", "TREASURE_RITUAL_RARITY3"];
  const time = (i: number) => new Date(now - (43 - i * 0.4) * 60_000).toISOString();
  for (const [r, root] of roots.entries()) {
    for (const [e, ending] of endings.entries()) {
      const i = r * endings.length + e;
      const player_name = root + ending;
      const is_ally = i >= 68;
      if (is_ally) {
        if (scope === "guild") continue;
        allies.add(player_name);
      }
      const timestamp_utc = time(i);
      if (i % 3 !== 1) {
        const { item_id, name_es, name_en, enchantment, quality, quantity, unit_price } = gear[i % gear.length];
        guild_loot.push({
          player_name, timestamp_utc, item_id, name_es, name_en, enchantment, quality, quantity,
          estimated_unit_value: unit_price, source: "pvp", looted_from: gear[(i + 2) % gear.length].player_name,
          looted_in_combat: i === 3 || i === 27 || i === 68, is_ally,
        });
      }
      if (i % 3 !== 0) {
        const item_id = drops[Math.floor(i / 27)];
        guild_loot.push({
          player_name, timestamp_utc, item_id, name_es: LOOT_NAMES[item_id].es, name_en: LOOT_NAMES[item_id].en,
          enchantment: 0, quality: 1, quantity: 1 + i % 4, estimated_unit_value: item_id.endsWith("3") ? 25000 : 5000,
          source: "chest", looted_from: null, looted_in_combat: false, is_ally,
        });
      }
      if (i % 4 === 1) {
        const item_id = "T6_SILVERBAG_NONTRADABLE";
        const quantity = 1 + i % 3;
        guild_loot.push({
          player_name, timestamp_utc, item_id, name_es: LOOT_NAMES[item_id].es, name_en: LOOT_NAMES[item_id].en,
          enchantment: 0, quality: 1, quantity, estimated_unit_value: 0, nontradable_silver: quantity * 50000,
          source: "nontradable", looted_from: null, looted_in_combat: false, is_ally,
        });
      }
    }
  }
  return {
    session_id: "local-cta", revision: 1, scope, guild_name: "Valle de Ceniza",
    alliance_name: "Vanguardia", allies, roster_count: 68 + allies.size, anti_trash: true,
    chests_opened: 3, objectives: 3, guild_loot,
    external_loot: ["Vesper", "Duskveil", "Corvin"].map((player_name, i) => ({
      ...guild_loot[i * 3], player_name, looted_in_combat: false, is_ally: false,
    })),
  } satisfies ZvzSnapshot & { allies: Set<string> };
}

export function ctaChest(language: Language, snapshot: ZvzSnapshot, initialReview: boolean) {
  const { members, feed, names, silver } = freezeOfficerLoot(snapshot);
  const chest: SplitChestSnapshot = {
    ...sampleLog(language, feed, true), activity: "zvz", initialReview, members,
    officer: true, zone: "Avalanche Ravine", objectives: snapshot.chests_opened, guild: names,
  };
  return { names, silver, chest, missing: [] };
}
