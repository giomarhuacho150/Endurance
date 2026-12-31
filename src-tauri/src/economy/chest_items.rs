use std::collections::HashMap;
use std::sync::LazyLock;

use super::chest_parser::normalize_key;
use crate::api::catalog::{
    build_enchanted_item_id, is_enchantable_resource, parse_enchantment_from_item_id,
    sanitize_market_item_id,
};

// Exact ES/EN names from the same formatted/items.json as ItemCatalog. The
// market index intentionally omits non-tradable items and resource variants.
pub(crate) fn localized_loot_names(id: &str) -> Option<(String, String)> {
    static LOOT: LazyLock<HashMap<&str, (&str, &str)>> = LazyLock::new(|| {
        include_str!("../../assets/chest-items.tsv")
            .lines()
            .filter_map(|row| {
                let mut fields = row.split('\t');
                let id = fields.next()?;
                let es = fields.next()?;
                let en = fields.next()?;
                Some((id, (en, es)))
            })
            .collect()
    });
    let key = id.split('@').next()?;
    let (en, es) = LOOT.get(key).or_else(|| LOOT.get(key.strip_suffix("_NONTRADABLE")?))?;
    Some(((*en).to_owned(), (*es).to_owned()))
}

static CHEST_NAMES: LazyLock<HashMap<String, &'static str>> = LazyLock::new(|| {
    let mut names = HashMap::new();
    for row in include_str!("../../assets/chest-items.tsv").lines().skip(1) {
        let mut columns = row.split('\t');
        if let Some(id) = columns.next() {
            for name in columns {
                names.insert(normalize_key(name), id);
            }
        }
    }
    names.insert("gorro de asesino del maestro".into(), "T6_HEAD_LEATHER_SET3");
    names.insert("huargo ensillado".into(), "T6_MOUNT_DIREWOLF");
    names.insert("saddled direwolf".into(), "T6_MOUNT_DIREWOLF");
    names
});

fn resource_grade(name: &str) -> Option<(&str, u8)> {
    let grade = [
        (" poco comun", 1), (" poco comunes", 1),
        (" raro", 2), (" rara", 2), (" raros", 2), (" raras", 2),
        (" excepcional", 3), (" excepcionales", 3),
        (" pristino", 4), (" pristina", 4), (" pristinos", 4), (" pristinas", 4),
    ].into_iter().find_map(|(suffix, n)| name.strip_suffix(suffix).map(|base| (base, n)))
        .or_else(|| {
            [("uncommon ", 1), ("rare ", 2), ("exceptional ", 3), ("pristine ", 4)]
                .into_iter().find_map(|(prefix, n)| name.strip_prefix(prefix).map(|base| (base, n)))
        })?;
    let id = CHEST_NAMES.get(grade.0)?;
    is_enchantable_resource(id).then_some(grade)
}

fn strip_trailing_enchant_suffix(key: &str) -> (&str, u8) {
    for (suffix, lvl) in [(" .1", 1), (" .2", 2), (" .3", 3), (" .4", 4)] {
        if let Some(base) = key.strip_suffix(suffix) {
            return (base, lvl);
        }
    }
    (key, 0)
}

pub(super) fn item_key(name: &str, level: u8) -> String {
    let normalized = normalize_key(name);
    let level = chest_enchantment(name, level);
    let (key, _) = strip_trailing_enchant_suffix(&normalized);
    let base = resource_grade(key).map_or(key, |(name, _)| name);
    let id = CHEST_NAMES.get(base).copied().unwrap_or(name);
    if let Some((_, es)) = localized_loot_names(id) {
        return format!("{}@{level}", normalize_key(&es));
    }
    format!("{base}@{level}")
}

pub(super) fn chest_enchantment(name: &str, level: u8) -> u8 {
    if level != 0 {
        return level.min(4);
    }
    let normalized = normalize_key(name);
    let (key, dot_lvl) = strip_trailing_enchant_suffix(&normalized);
    if dot_lvl != 0 {
        return dot_lvl;
    }
    resource_grade(key).map_or_else(
        || parse_enchantment_from_item_id(name),
        |(_, rarity)| rarity,
    )
}

pub(super) fn chest_item_id(name: &str, enchantment: u8) -> Option<String> {
    let normalized = normalize_key(name);
    let (key, dot_lvl) = strip_trailing_enchant_suffix(&normalized);
    let (base, inferred) = resource_grade(key).unwrap_or((key, 0));
    let level = if enchantment != 0 {
        enchantment.min(4)
    } else if dot_lvl != 0 {
        dot_lvl
    } else {
        inferred
    };
    if let Some(id) = CHEST_NAMES.get(base) {
        return Some(build_enchanted_item_id(id, level));
    }
    let sanitized = sanitize_market_item_id(name);
    if !sanitized.contains('_') || sanitized.starts_with("ITEM_") {
        return None;
    }
    Some(if level == 0 {
        sanitized
    } else {
        build_enchanted_item_id(&sanitized, level)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chest_resources_obey_cdn_rules_and_keep_gear_and_stone_distinct() {
        for (name, enchant, id) in [
            ("Mineral de runita poco común", 1, "T6_ORE_LEVEL1@1"),
            ("Troncos de roble rojo raro", 2, "T6_WOOD_LEVEL2@2"),
            ("Cáñamo fantasma poco común", 1, "T8_FIBER_LEVEL1@1"),
            ("Piel gruesa excepcional", 3, "T7_HIDE_LEVEL3@3"),
            ("Lingote de runita raro", 2, "T6_METALBAR_LEVEL2@2"),
            ("Tablas de maderablanca prístinas", 4, "T8_PLANKS_LEVEL4@4"),
            ("Tela fina rara", 2, "T4_CLOTH_LEVEL2@2"),
            ("Cuero reforzado poco común", 1, "T7_LEATHER_LEVEL1@1"),
            ("Bloque de pizarra", 3, "T6_STONEBLOCK"),
            ("Pizarra", 2, "T6_ROCK_LEVEL2@2"),
            ("T6_ROCK", 3, "T6_ROCK_LEVEL3@3"),
            ("T6_2H_BOW", 1, "T6_2H_BOW@1"),
            ("T6_ORE@1", 0, "T6_ORE_LEVEL1@1"),
            ("T6_WOOD_LEVEL2@2", 0, "T6_WOOD_LEVEL2@2"),
            ("Pristine Ghost Hemp", 0, "T8_FIBER_LEVEL4@4"),
            ("Troncos de roble rojo", 0, "T6_WOOD"),
            ("Cáñamo fantasma", 0, "T8_FIBER"),
        ] {
            assert_eq!(chest_item_id(name, enchant).as_deref(), Some(id), "{name}");
        }
        assert_eq!(item_key("MINERAL DE RUNITA poco común", 1), item_key("Mineral de runita", 1));
        assert_eq!(chest_enchantment("Tela opulenta excepcional", 0), 3);
        assert_eq!(chest_enchantment("Troncos de roble rojo raro", 0), 2);
        assert_eq!(chest_enchantment("Cáñamo fantasma poco común", 0), 1);
        assert_eq!(chest_item_id("Objeto desconocido raro", 2), None);
    }

    #[test]
    fn nine_priority_spanish_chest_items_resolve_to_exact_official_unique_names() {
        for (name, enchant, expected) in [
            ("Mineral de runita poco común", 1, "T6_ORE_LEVEL1@1"),
            ("Troncos de roble rojo raro", 2, "T6_WOOD_LEVEL2@2"),
            ("Cáñamo fantasma poco común", 1, "T8_FIBER_LEVEL1@1"),
            ("Cetro ornamental", 0, "TREASURE_CEREMONIAL_RARITY2"),
            ("Atrapa sueños", 0, "TREASURE_TRIBAL_RARITY2"),
            ("Pergamino corrompido", 0, "TREASURE_KNOWLEDGE_RARITY1"),
            ("Simple juguete de piedra", 0, "TREASURE_DECORATIVE_RARITY1"),
            ("Cáliz de sangre", 0, "TREASURE_RITUAL_RARITY2"),
            ("Hueso tallado del experto", 0, "T5_ARTEFACT_2H_BOW_KEEPER"),
        ] {
            assert_eq!(
                chest_item_id(name, enchant).as_deref(),
                Some(expected),
                "unexpected UniqueName for {name} (enchant {enchant})"
            );
        }
    }
}
