import { mkdir, writeFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";

const SOURCE_URL = "https://raw.githubusercontent.com/ao-data/ao-bin-dumps/master/formatted/items.json";
const OUTPUT = new URL("../public/assets/albion-catalog.json.gz", import.meta.url);
const BLOCKED_PREFIXES = [
    "QUESTITEM_",
    "SKIN_",
    "UNIQUE_UNLOCK_",
    "UNIQUE_VANITY_",
    "VANITY_",
    "UNLOCK_",
    "TREASURE_",
    "LABOURER_CONTRACT",
    "LABORER_CONTRACT",
    "DEBUG_",
    "TEST_",
    "DEV_",
    "DUMMY_",
    "INTERNAL_",
    "TEMPLATE_",
    "PLACEHOLDER_",
    "TUTORIAL_",
    "DEPRECATED_",
    "UNUSED_",
    "AVATAR_",
    "AVATARRING_",
    "WARDROBE_",
    "EMOTE_",
    "LOOTCHEST_",
    "TRASH",
];
const BLOCKED_PARTS = [
    "_QUESTITEM_",
    "QUESTITEM_",
    "_SKIN_",
    "UNIQUE_UNLOCK_",
    "_TREASURE_",
    "LABOURER_CONTRACT",
    "LABORER_CONTRACT",
    "NONTRADABLE",
    "UNTRADABLE",
    "SOULBOUND",
    "_DUMMY",
    "DUMMY_",
    "_DEBUG",
    "DEBUG_",
    "_TEST",
    "TEST_",
    "_DEPRECATED",
    "_PLACEHOLDER",
    "_TUTORIAL",
    "_INTERNAL",
    "_UNUSED",
    "_DEV_",
    "_TEMP_",
    "_FAKE",
    "CHEAT_",
    "_CHEAT",
    "GM_",
    "_GM_",
];
const NON_ENCHANTABLE = [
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
const NON_QUALITY_RESOURCES = [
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

function categoryFor(id) {
    const rest = id.replace(/^T[1-8]_/, "");
    if (/(?:^|_)(?:2H|MAIN)_/.test(id)) return "weapons";
    if (id.includes("_OFF_")) return "accessories";
    if (id.includes("_HEAD_") || id.includes("_ARMOR_") || id.includes("_SHOES_")) return "armor";
    if (id.includes("_BAG") || id.includes("_CAPE")) return "accessories";
    if (id.includes("MOUNT_") || id.includes("_MOUNT")) return "mounts";
    if (NON_QUALITY_RESOURCES.some(stem => rest === stem || rest.startsWith(`${stem}_`))) return "resources";
    return "consumables_tools";
}

function allowedItem(id, nameEn, nameEs) {
    const rest = id.replace(/^T[1-8]_/, "");
    if (BLOCKED_PREFIXES.some(prefix => id.startsWith(prefix) || rest.startsWith(prefix))) return false;
    if (BLOCKED_PARTS.some(part => id.includes(part))) return false;
    return [nameEn, nameEs].every(name => {
        const value = name.trim();
        const upper = value.toUpperCase();
        return (
            value &&
            !value.startsWith("@") &&
            !["[TEST]", "[DEBUG]"].some(token => upper.includes(token)) &&
            !["DO NOT USE", "DEPRECATED", "PLACEHOLDER", "DUMMY", "UNLOCALIZED"].some(token => upper.includes(token)) &&
            !/^(?:TEST|DEBUG)(?:\s|$)/.test(upper)
        );
    });
}

function supportsQuality(id) {
    const rest = id.replace(/^T[1-8]_/, "");
    if (NON_QUALITY_RESOURCES.some(stem => rest === stem || rest.startsWith(`${stem}_`))) return false;
    const prefixes = [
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
    return (
        !prefixes.some(prefix => rest.startsWith(prefix)) &&
        !/(?:^|_)MOUNT(?:_|$)|MOUNT_|_MOUNT|TOOL_|_TOOL|FISHINGROD|SIEGEHAMMER|DEMOLITION|_BP$|REPAIRKIT|TRACKING|_TOKEN|TOKEN_|_ARTEFACT|_ARTIFACT|_JOURNAL|_SEED|_BABY|_ESSENCE|SKILLBOOK|_BOOK|_TOME|TOME_/.test(
            rest,
        )
    );
}

function maxEnchantment(id) {
    const tier = Number(id.match(/^T([1-8])_/)?.[1] ?? 0);
    const rest = id.replace(/^T[1-8]_/, "");
    if (rest.startsWith("MEAL_")) return 3;
    if (rest.startsWith("POTION_")) return tier >= 4 ? 3 : 0;
    if (tier < 4 || NON_ENCHANTABLE.some(prefix => rest.startsWith(prefix))) return 0;
    if (
        /MOUNT_|_MOUNT|TOOL_|_TOOL|FISHINGROD|SIEGEHAMMER|REPAIRKIT|TRACKING|_TOKEN|TOKEN_|_ARTEFACT|_ARTIFACT|_JOURNAL|_SEED|_BABY|_ESSENCE|SKILLBOOK|_BOOK|_TOME|TOME_|_BP/.test(
            rest,
        )
    )
        return 0;
    return 4;
}

const response = await fetch(SOURCE_URL);
if (!response.ok) throw new Error(`ao-bin-dumps returned HTTP ${response.status}`);
const rawItems = await response.json();
const enchantedLevels = new Map();
for (const raw of rawItems) {
    const id = String(raw.UniqueName ?? "")
        .trim()
        .toUpperCase();
    if (!id) continue;
    const level = Number(id.match(/@([1-4])$/)?.[1] ?? id.match(/_LEVEL([1-4])$/)?.[1] ?? 0);
    if (level) {
        const base = id.replace(/@[1-4]$/, "").replace(/_LEVEL[1-4]$/, "");
        enchantedLevels.set(base, Math.max(enchantedLevels.get(base) ?? 0, level));
    }
}
const byId = new Map();
for (const raw of rawItems) {
    const id = String(raw.UniqueName ?? "")
        .trim()
        .toUpperCase();
    const names = raw.LocalizedNames ?? {};
    let nameEn = String(names["EN-US"] ?? "").trim();
    let nameEs = String(names["ES-ES"] ?? "").trim();
    if (!/^T[1-8]_/.test(id) || id.includes("@") || /_LEVEL[1-4]$/.test(id)) continue;
    if (!nameEn && !nameEs) continue;
    nameEn ||= nameEs;
    nameEs ||= nameEn;
    if (!allowedItem(id, nameEn, nameEs) || byId.has(id)) continue;
    const category = categoryFor(id);
    const ruleMax = maxEnchantment(id);
    const knownMax = enchantedLevels.get(id);
    const enchant = ruleMax === 0 ? 0 : knownMax == null ? ruleMax : Math.min(ruleMax, knownMax);
    byId.set(id, {
        item_id: id,
        name_en: nameEn,
        name_es: nameEs,
        category,
        tier: Number(id[1]),
        supports_quality: supportsQuality(id),
        supports_enchantment: enchant > 0,
        max_enchantment: enchant,
    });
}
const items = [...byId.values()].sort((a, b) => a.tier - b.tier || a.item_id.localeCompare(b.item_id));
await mkdir(new URL("../public/assets/", import.meta.url), { recursive: true });
const compressed = gzipSync(Buffer.from(JSON.stringify(items)), { level: 9, mtime: 0 });
await writeFile(OUTPUT, compressed);
console.log(
    `Generated ${items.length} localized catalog items (${compressed.byteLength.toLocaleString()} compressed bytes).`,
);
