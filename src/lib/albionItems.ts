import { LOOT_NAMES, TEXT } from "./i18n.ts";

import type { LiveLootHighlight } from "./session";

export function untradableLoot(id: string) {
  return /(?:^|_)(?:NONTRADABLE|UNTRADABLE|SOULBOUND)(?:_|@|$)|^OVERGIVENTOMEMETA$/i.test(id.trim());
}

export function resourceKind(id: string) {
  const key = id.trim().toUpperCase();
  if (/^T[1-8]_(ORE|WOOD|HIDE|FIBER|ROCK)(?:_LEVEL[1-4])?(?:@[1-4])?$/.test(key)) return "gathering";
  if (/^T[1-8]_(FISH_[A-Z0-9_]+|SEAWEED|FISHSAUCE(?:_[A-Z0-9_]+)?|FISHCHOPS)(?:@[1-4])?$/.test(key)) return "fishing";
  return null;
}

export function resourceSummary(items: LiveLootHighlight[], kind: "gathering" | "fishing") {
  const rows = new Map<string, LiveLootHighlight>();
  let units = 0;
  let silver = 0;
  for (const item of items) {
    if (resourceKind(item.itemId) !== kind) continue;
    const key = canonicalItemId(item.itemId) || item.itemId;
    const row = rows.get(key);
    if (row) {
      row.quantity += item.quantity;
      row.estimatedSilver += item.estimatedSilver;
    } else rows.set(key, { ...item, itemId: key });
    units += item.quantity;
    silver += item.estimatedSilver;
  }
  return { units, silver, rows: sortSessionLoot([...rows.values()], true) };
}

export function sortSessionLoot<T extends { estimatedSilver: number }>(items: T[], byValue: boolean) {
  return byValue ? [...items].sort((a, b) => b.estimatedSilver - a.estimatedSilver) : items;
}

// The rendered icon already carries tier and enchantment. Preserve the full
// label when the catalog has no icon to show.
export function lootIconLabel(name: string, icon: string) {
  return icon ? name.replace(/(?:\s+(?:T[1-8](?:\.[0-4])?|\.[1-4]))+$/i, "") : name;
}

// Older saved sessions may contain the humanized label instead of the item ID.
export function isUnlockNotification(id: string): boolean {
  return /^\s*UNIQUE[_\s]+UNLOCK[_\s]+/i.test(id);
}

export function cleanLootName(name: string) {
  const clean = name.trim().replace(/[_ ]NONTRADABLE(?=@|$)/i, "");
  if (!/^[\p{L}\d]+(?:-[\p{L}\d]+)+$/u.test(clean)) return clean;
  return clean.charAt(0).toUpperCase() + clean.slice(1).replaceAll("-", " ");
}

// Until the catalog resolves a numeric pickup, use the local package icon.
// The renderer returns a valid question-mark image for these placeholders.
export function liveLootDisplay(id: string, name: string, es: boolean) {
  const lang = es ? "es" : "en";
  const key = (id.trim() || name.trim()).toUpperCase().replace(/\s+/g, "_").replace(/_RARITY_(\d+)$/, "_RARITY$1");
  const base = key.replace(/@[0-4]$/, "");
  if (/@MOB_/i.test(id + " " + name)) return { icon: "", name: TEXT[lang].itemUnknown };
  const tradable = base.replace(/_NONTRADABLE$/, "");
  if (tradable === "T8_MOUNTUPGRADE_HORSE_CURSE") return { icon: key, name: es ? "Máscara espectral" : "Spectral Mask" };
  const map = /^T([678])_RANDOM_DUNGEON_SOLO_TOKEN_D1$/.exec(tradable);
  if (map) return { icon: key, name: (es ? "Mapa de mazmorra (solo) " : "Dungeon Map (Solo) ") + "T" + map[1] + key.slice(base.length).replace("@", ".") };
  const localized = LOOT_NAMES[base]?.[lang] ?? LOOT_NAMES[tradable]?.[lang];
  if (localized) return { icon: key, name: localized };
  if (key.endsWith("_SKILLBOOK_NONTRADABLE") && /SKILLBOOK/i.test(name)) {
    return { icon: id, name: TEXT[lang].itemBoundTome };
  }
  if (/^ITEM_\d+$/i.test(id.trim())) {
    return { icon: "", name: TEXT[lang].itemUnknown };
  }
  const label = cleanLootName(name.trim() || id);
  if (/^overgiven[ _]?tome[ _]?meta$/i.test(label)) {
    return { icon: "", name: LOOT_NAMES.OVERGIVENTOMEMETA[lang] };
  }
  const clean = label.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_+/g, " ");
  return { icon: id, name: clean || TEXT[lang].itemUnknown };
}

const ENCHANTABLE_RESOURCE_STEMS = new Set([
  "ORE",
  "WOOD",
  "FIBER",
  "HIDE",
  "ROCK",
  "PLANKS",
  "METALBAR",
  "CLOTH",
  "LEATHER",
]);

const NON_QUALITY_RESOURCE_STEMS = [
  "ORE",
  "WOOD",
  "FIBER",
  "HIDE",
  "ROCK",
  "PLANKS",
  "METALBAR",
  "CLOTH",
  "LEATHER",
  "STONEBLOCK",
];

const NON_QUALITY_PREFIXES = [
  "RUNE",
  "SOUL",
  "RELIC",
  "SHARD_",
  "POTION_",
  "MEAL_",
  "SKILLBOOK_",
  "TOME_",
  "BOOK_",
  "TOKEN_",
  "ARTEFACT_",
  "ARTIFACT_",
  "JOURNAL_",
  "FARM_",
  "FISH_",
  "FISHSAUCE",
  "FISHINGBAIT_",
  "ESSENCE",
  "TREASURE_",
  "SILVERBAG_",
  "TRASH",
  "CREST_",
  "FACTION_",
  "QUESTITEM_",
  "ALCHEMY_",
  "ALCOHOL",
  "HERB_",
  "LOOTCHEST_",
  "MOUNTUPGRADE_",
  "RANDOM_DUNGEON_",
  "DUNGEON_TOKEN",
  "ROYAL_SIGIL",
  "SIGIL_",
  "HEART_",
  "FURNITUREITEM_",
  "VANITY_",
  "SKIN_",
  "UNIQUE_GVGTOKEN_",
  "CARROT",
  "BEAN",
  "WHEAT",
  "TURNIP",
  "CABBAGE",
  "POTATO",
  "CORN",
  "PUMPKIN",
  "MILK",
  "EGG",
  "BUTTER",
  "FLOUR",
  "BREAD",
  "MEAT",
  "AGARIC",
  "COMFREY",
  "BURDOCK",
  "TEASEL",
  "FOXGLOVE",
  "MULLEIN",
  "YARROW",
];

const NON_ENCHANT_PREFIXES = [
  "RUNE",
  "SOUL",
  "RELIC",
  "SHARD_",
  "SKILLBOOK_",
  "TOME_",
  "BOOK_",
  "TOKEN_",
  "ARTEFACT_",
  "ARTIFACT_",
  "JOURNAL_",
  "FARM_",
  "FISH_",
  "FISHSAUCE",
  "FISHINGBAIT_",
  "ESSENCE",
  "TREASURE_",
  "SILVERBAG_",
  "TRASH",
  "CREST_",
  "FACTION_",
  "QUESTITEM_",
  "ALCHEMY_",
  "ALCOHOL",
  "HERB_",
  "LOOTCHEST_",
  "MOUNTUPGRADE_",
  "RANDOM_DUNGEON_",
  "DUNGEON_TOKEN",
  "ROYAL_SIGIL",
  "SIGIL_",
  "HEART_",
  "FURNITUREITEM_",
  "VANITY_",
  "SKIN_",
  "UNIQUE_GVGTOKEN_",
  "STONEBLOCK",
  "CARROT",
  "BEAN",
  "WHEAT",
  "TURNIP",
  "CABBAGE",
  "POTATO",
  "CORN",
  "PUMPKIN",
  "MILK",
  "EGG",
  "BUTTER",
  "FLOUR",
  "BREAD",
  "MEAT",
  "AGARIC",
  "COMFREY",
  "BURDOCK",
  "TEASEL",
  "FOXGLOVE",
  "MULLEIN",
  "YARROW",
];

export function parseItemTier(itemId: string): number {
  const upper = itemId.trim().toUpperCase();
  const m = upper.match(/^T([1-8])_/);
  if (m) return Number(m[1]);
  const royal = upper.match(/^QUESTITEM_TOKEN_ROYAL_T([4-8])$/);
  return royal ? Number(royal[1]) : 0;
}

export function parseEnchantmentFromItemId(itemId: string): number {
  const upper = itemId.trim().toUpperCase();
  const atMatch = upper.match(/@([1-4])$/);
  if (atMatch) return Number(atMatch[1]);
  const lvlMatch = upper.match(/^T[1-8]_([A-Z]+)_LEVEL([1-4])$/);
  if (lvlMatch && ENCHANTABLE_RESOURCE_STEMS.has(lvlMatch[1])) {
    return Number(lvlMatch[2]);
  }
  return 0;
}

export function stripEnchantmentFromItemId(itemId: string): string {
  const upper = itemId.trim().toUpperCase();
  const noAt = upper.split("@")[0];
  const lvlMatch = noAt.match(/^(T[1-8]_([A-Z]+))_LEVEL[1-4]$/);
  if (lvlMatch && ENCHANTABLE_RESOURCE_STEMS.has(lvlMatch[2])) {
    return lvlMatch[1];
  }
  return noAt;
}

export function replaceItemTier(itemId: string, newTier: number): string | null {
  const clean = stripEnchantmentFromItemId(itemId);
  if (!/^T[1-8]_/.test(clean) || !Number.isInteger(newTier) || newTier < 1 || newTier > 8) return null;
  return `T${newTier}_${clean.slice(3)}`;
}

export function stripTierPrefix(baseId: string): string {
  const upper = stripEnchantmentFromItemId(baseId);
  return /^T[1-8]_/.test(upper) ? upper.slice(3) : upper;
}

/**
 * Returns the maximum valid Albion enchantment level (`0`, `3`, or `4`) for an item ID:
 * - `0` for mounts, tools, gatherer gear, cape crests (`_BP`), artifacts, faction hearts,
 *   runes/souls/relics, stone blocks, tomes, journals, and T1–T3 gear/resources/potions.
 * - `3` for meals and T4+ potions (Albion food/potions cap at `.3`, never `.4`).
 * - `4` for standard T4–T8 combat gear, bags, capes, and enchantable resources.
 */
export function maxEnchantmentForItem(itemId: string): number {
  const tier = parseItemTier(itemId);
  const rest = stripTierPrefix(itemId);
  if (!rest || !tier) return 0;
  if (tier >= 6 && rest === "RANDOM_DUNGEON_SOLO_TOKEN_D1") return 4;

  if (NON_ENCHANT_PREFIXES.some((prefix) => rest.startsWith(prefix))) {
    return 0;
  }

  if (
    rest === "MOUNT" ||
    rest.includes("MOUNT_") ||
    rest.includes("_MOUNT") ||
    rest.includes("TOOL_") ||
    rest.includes("_TOOL") ||
    rest.includes("GATHERER_") ||
    rest.includes("_GATHERER") ||
    rest.includes("FISHINGROD") ||
    rest.includes("SIEGEHAMMER") ||
    rest.includes("DEMOLITION") ||
    rest.endsWith("_BP") ||
    rest.includes("REPAIRKIT") ||
    rest.includes("TRACKING") ||
    rest.includes("_TOKEN") ||
    rest.includes("TOKEN_") ||
    rest.includes("_ARTEFACT") ||
    rest.includes("_ARTIFACT") ||
    rest.includes("_JOURNAL") ||
    rest.includes("_SEED") ||
    rest.includes("_BABY") ||
    rest.includes("_ESSENCE") ||
    rest.includes("SKILLBOOK") ||
    rest.includes("_BOOK") ||
    rest.includes("_TOME") ||
    rest.includes("TOME_") ||
    rest.includes("FISHSAUCE")
  ) {
    return 0;
  }

  if (rest.startsWith("MEAL_")) {
    return 3;
  }
  if (rest.startsWith("POTION_")) {
    return tier >= 4 ? 3 : 0;
  }
  if (tier >= 1 && tier <= 3) {
    return 0;
  }

  return 4;
}

/**
 * Returns false for non-enchantable Albion items:
 * mounts (MOUNT), repair/tracking kits & tools (TOOL_), gatherer gear, cape crests (_BP),
 * journals, books, tomes, artifacts, stone blocks, runes/souls/relics, tokens,
 * farmables, T1-T3 gear/resources.
 */
export function itemSupportsEnchantment(itemId: string): boolean {
  return maxEnchantmentForItem(itemId) > 0;
}

/**
 * Returns false for non-quality Albion items:
 * resources, refined materials, consumables, mounts, kits/tools, runes/souls/relics,
 * artifacts, journals, books/tomes, tokens, farmables.
 */
export function itemSupportsQuality(itemId: string): boolean {
  const rest = stripTierPrefix(itemId);
  if (!rest || /^ITEM_\d+$/.test(rest)) return false;

  for (const stem of NON_QUALITY_RESOURCE_STEMS) {
    if (
      rest === stem ||
      rest.startsWith(`${stem}_LEVEL`) ||
      rest.startsWith(`${stem}_`)
    ) {
      return false;
    }
  }

  if (NON_QUALITY_PREFIXES.some((prefix) => rest.startsWith(prefix))) {
    return false;
  }

  if (
    rest === "MOUNT" ||
    rest.includes("MOUNT_") ||
    rest.includes("_MOUNT") ||
    rest.includes("TOOL_") ||
    rest.includes("_TOOL") ||
    rest.includes("FISHINGROD") ||
    rest.includes("SIEGEHAMMER") ||
    rest.includes("DEMOLITION") ||
    rest.endsWith("_BP") ||
    rest.includes("REPAIRKIT") ||
    rest.includes("TRACKING") ||
    rest.includes("_TOKEN") ||
    rest.includes("TOKEN_") ||
    rest.includes("_ARTEFACT") ||
    rest.includes("_ARTIFACT") ||
    rest.includes("_JOURNAL") ||
    rest.includes("_SEED") ||
    rest.includes("_BABY") ||
    rest.includes("_ESSENCE") ||
    rest.includes("SKILLBOOK") ||
    rest.includes("_BOOK") ||
    rest.includes("_TOME") ||
    rest.includes("TOME_")
  ) {
    return false;
  }

  return true;
}

/**
 * Builds the canonical Albion item ID for a base ID + enchantment level.
 * Automatically forces `.0` (base ID) for non-enchantable items, clamps food/potions to `.3`,
 * and uses `_LEVELn@n` for enchantable resources.
 */
export function buildEnchantedItemId(
  baseId: string,
  enchantment: number,
  maxEnchantOverride?: number,
): string {
  const cleanBase = stripEnchantmentFromItemId(baseId);
  if (!cleanBase) return "";

  const ruleMax = maxEnchantmentForItem(cleanBase);
  const maxEnch =
    maxEnchantOverride !== undefined && Number.isFinite(maxEnchantOverride)
      ? Math.min(ruleMax, Math.max(0, Math.trunc(maxEnchantOverride)))
      : ruleMax;
  if (maxEnch <= 0 || !Number.isFinite(enchantment)) {
    return cleanBase;
  }

  const ench = Math.min(maxEnch, Math.max(0, Math.trunc(enchantment)));
  if (ench === 0) {
    return cleanBase;
  }

  const rest = stripTierPrefix(cleanBase);
  if (ENCHANTABLE_RESOURCE_STEMS.has(rest)) {
    return `${cleanBase}_LEVEL${ench}@${ench}`;
  }
  return `${cleanBase}@${ench}`;
}

export function canonicalItemId(value: string) {
  const id = value?.trim().toUpperCase();
  if (!id || id.length > 128 || !/^[A-Z0-9_]+(?:@[0-4])?$/.test(id)
    || /^ITEM_|^T\d+_(?!.)|^T(?:0|9|\d{2,})_/.test(id) || isUnlockNotification(id)) return "";
  return buildEnchantedItemId(id, parseEnchantmentFromItemId(id));
}

export function buildAlbionItemIconUrl(itemId: string, quality = 1, renderSize = 128): string {
  const id = canonicalItemId(itemId);
  if (!id) return "";
  const q = Number.isFinite(quality) && itemSupportsQuality(id)
    ? Math.max(1, Math.min(5, Math.trunc(quality))) : 1;
  const px = renderSize > 64 ? 128 : 64;
  return `https://render.albiononline.com/v1/item/${encodeURIComponent(id)}.png?quality=${q}&size=${px}`;
}

/**
 * Returns true ONLY for Albion Online items eligible to be bought by the Black Market:
 * combat weapons, off-hands, helmets/armor/shoes, bags, and capes (T2+).
 * Explicitly excludes gathering tools, fishing rods, kits, mounts, gatherer gear,
 * consumables, furniture, resources, refined materials, crests, artifacts, journals,
 * tokens, vanity items, and silver bags.
 */
export function isBlackMarketEligible(itemId: string): boolean {
  const clean = stripEnchantmentFromItemId(itemId);
  const tier = parseItemTier(clean);
  const rest = stripTierPrefix(clean);
  if (!rest || tier < 2) return false;

  if (
    rest.includes("TOOL_") ||
    rest.includes("_TOOL") ||
    rest.includes("FISHINGROD") ||
    rest.includes("SIEGEHAMMER") ||
    rest.includes("DEMOLITION") ||
    rest.includes("GATHERER") ||
    rest.includes("BACKPACK_") ||
    rest.includes("REPAIRKIT") ||
    rest.includes("TRACKING") ||
    rest.endsWith("_BP") ||
    rest.includes("_ARTEFACT") ||
    rest.includes("_ARTIFACT") ||
    rest.includes("MOUNT") ||
    rest.includes("SILVERBAG") ||
    rest.includes("VANITY_") ||
    rest.includes("SKIN_") ||
    rest.includes("FURNITUREITEM_") ||
    rest.includes("JOURNAL") ||
    rest.includes("TOKEN")
  ) {
    return false;
  }

  return (
    rest.startsWith("MAIN_") ||
    rest.startsWith("2H_") ||
    rest.startsWith("OFF_") ||
    rest.startsWith("HEAD_") ||
    rest.startsWith("ARMOR_") ||
    rest.startsWith("SHOES_") ||
    rest === "BAG" ||
    rest.startsWith("BAG_") ||
    rest === "CAPE" ||
    rest.startsWith("CAPEITEM_")
  );
}

/**
 * Detects whether a display label looks like a raw internal Albion ID (e.g. T8_2H_CLEAVER_HELL).
 */
export function isRawAlbionItemId(value: string): boolean {
  return /^T[1-8]_[A-Z0-9_]+(@[1-4])?$/.test(value.trim());
}
