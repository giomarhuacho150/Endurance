import test from "node:test";
import assert from "node:assert/strict";
import { sessionLootType, buildAlbionItemIconUrl, buildEnchantedItemId, canonicalItemId, parseItemTier, parseEnchantmentFromItemId, replaceItemTier, stripEnchantmentFromItemId, liveLootDisplay } from "../src/lib/albionItems.ts";

test("TREASURE_TRIBAL_RARITY1 uses localized Albion names in both live and legacy loot", () => {
  for (const id of ["TREASURE_TRIBAL_RARITY1", "Treasure Tribal Rarity 1", ""]) {
    const raw = "Treasure Tribal Rarity 1";
    assert.deepEqual(liveLootDisplay(id, raw, true), { icon: "TREASURE_TRIBAL_RARITY1", name: "Talismán de pluma" });
    assert.equal(liveLootDisplay(id, raw, false).name, "Feather Talisman");
  }
});

test("tier, enchantment and resource identifiers round-trip at all levels", () => {
  for (let tier = 4; tier <= 8; tier++) {
    for (let level = 1; level <= 4; level++) {
      for (const stem of ["ORE", "WOOD", "FIBER", "HIDE", "CLOTH", "LEATHER", "PLANKS", "METALBAR"]) {
        const base = `T${tier}_${stem}`;
        const full = `${base}_LEVEL${level}@${level}`;
        assert.equal(canonicalItemId(full), full);
        assert.equal(canonicalItemId(`${base}@${level}`), full);
        assert.equal(canonicalItemId(`${base}_LEVEL${level}`), full);
        assert.equal(parseEnchantmentFromItemId(full), level);
        assert.equal(stripEnchantmentFromItemId(full), base);
        assert.equal(parseItemTier(full), tier);
      }
      const weapon = `T${tier}_MAIN_MACE@${level}`;
      assert.equal(canonicalItemId(weapon.toLowerCase()), weapon);
    }
  }
  assert.equal(buildEnchantedItemId("T8_MEAL_STEW",4), "T8_MEAL_STEW@3");
  assert.equal(buildEnchantedItemId("T8_MAIN_MACE",NaN), "T8_MAIN_MACE");
  assert.equal(replaceItemTier("T8_MAIN_MACE",NaN), null);
  assert.equal(canonicalItemId(" T3_MAIN_MACE@1 "), "T3_MAIN_MACE");
  assert.equal(canonicalItemId("T6_MOUNT_DIREWOLF@2"), "T6_MOUNT_DIREWOLF");
});

test("cold, malformed and unlock identifiers never request a remote icon", () => {
  for (const id of ["ITEM_983", "", "T9_ROCK", "T7_BOW@9", "T4_BOW@1@2", "UNIQUE_UNLOCK_X", "../x", "T4_A?x"]) {
    assert.equal(buildAlbionItemIconUrl(id), "");
  }
  assert.equal(liveLootDisplay("ITEM_983", "Item", true).icon, "");
  assert.match(buildAlbionItemIconUrl("T6_MAIN_MACE@4", 9), /MACE%404.png\?quality=5&size=128$/);
  for (const q of [0, -3, NaN, Infinity]) assert.match(buildAlbionItemIconUrl("T6_MAIN_MACE", q, 32), /quality=1&size=64/);
  assert.match(buildAlbionItemIconUrl("T6_ORE@1", 5), /ORE_LEVEL1%401.png\?quality=1/);
});

test("session tabs classify equipment from mob bags by type, independently of source", () => {
  const loot = [
    { itemId: "T4_OFF_TORCH", source: "bag" },
    { itemId: "T8_2H_CLAYMORE@2", source: "bag" },
    { itemId: "T4_SILVERBAG_NONTRADABLE", source: "chest" },
    { itemId: "T8_RUNE", source: "pickup" },
  ];
  const tab = type => loot.filter(item => sessionLootType(item.itemId) === type);
  assert.deepEqual(tab("items"), loot.slice(0, 2));
  assert.deepEqual(tab("drops"), loot.slice(2));
  for (const id of ["T4_SOUL", "T5_RELIC", "OvergivenTomeMeta", "T4_SKILLBOOK_STANDARD", "T8_RANDOM_DUNGEON_SOLO_TOKEN_1@2"]) {
    assert.equal(sessionLootType(id), "drops");
  }
  for (const id of ["T4_OFF_TOME", "T6_ARTEFACT_OFF_TORCH", "T5_ORE", "T6_POTION_HEAL", "T4_BAG"]) {
    assert.equal(sessionLootType(id), "items");
  }
});
