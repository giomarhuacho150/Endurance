use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::RwLock;
use std::time::Duration;

use chrono::Utc;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::api::catalog::{
    build_enchanted_item_id, parse_enchantment_from_item_id, parse_tier_from_item_id,
    sanitize_market_item_id, strip_enchantment_from_item_id, ItemCatalog,
};

pub const AO_RAW_ITEMS_URL: &str =
    "https://raw.githubusercontent.com/ao-data/ao-bin-dumps/master/items.json";
const RECIPES_CACHE_FILENAME: &str = "recipes_cache_v2.json";
const RECIPES_CACHE_VERSION: u32 = 2;
const RECIPES_TTL_SECS: i64 = 7 * 24 * 60 * 60;

pub const CRAFTING_CITIES: &[&str] = &[
    "Martlock",
    "Bridgewatch",
    "Lymhurst",
    "Fort Sterling",
    "Thetford",
    "Caerleon",
    "Brecilien",
];

pub const HIDEOUT_LOCATION_ID: &str = "Hideout";

pub const HIDEOUT_BIOMES: &[&str] = &[
    "Thetford",
    "Lymhurst",
    "Bridgewatch",
    "Martlock",
    "Fort Sterling",
];

pub const SELL_CITIES: &[&str] = &[
    "Black Market",
    "Caerleon",
    "Martlock",
    "Bridgewatch",
    "Lymhurst",
    "Fort Sterling",
    "Thetford",
    "Brecilien",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecipeSource {
    Live,
    Cached,
    VerifiedEmbedded,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CraftingMaterial {
    pub item_id: String,
    pub name_en: String,
    pub name_es: String,
    pub quantity: u32,
    pub returnable: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CraftingRecipe {
    pub item_id: String,
    pub base_item_id: String,
    pub name_en: String,
    pub name_es: String,
    pub tier: u8,
    pub enchantment: u8,
    pub category: String,
    pub bonus_city: Option<String>,
    pub bonus_pct: u32,
    pub amount_crafted: u32,
    pub item_value: u32,
    pub base_focus_cost: u32,
    pub silver_cost: i64,
    pub materials: Vec<CraftingMaterial>,
    pub source: RecipeSource,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecipeCatalogStatus {
    pub total_recipes: usize,
    pub source: RecipeSource,
    pub updated_at: Option<i64>,
    pub warning: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CompactMaterial {
    id: String,
    qty: u32,
    ret: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CompactRecipe {
    amt: u32,
    val: u32,
    foc: u32,
    sil: i64,
    mats: Vec<CompactMaterial>,
}

#[derive(Debug, Serialize, Deserialize)]
struct CachedRecipesFile {
    version: u32,
    updated_at: i64,
    recipes: HashMap<String, CompactRecipe>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CraftingMaterialInput {
    pub item_id: String,
    pub quantity: u32,
    pub returnable: bool,
    pub unit_price_silver: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JournalInput {
    pub tier: u8,
    /// Eligible fame for a single craft, including all its output units.
    pub fame_per_craft: u32,
    pub empty_price: i64,
    pub filled_price: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CraftingProfitInput {
    #[serde(default)]
    pub total_fce: u32,
    #[serde(default)]
    pub island: bool,
    #[serde(default)]
    pub journal: Option<JournalInput>,
    #[serde(default)]
    pub comparison_prices: Vec<i64>,
    pub crafts: u32,
    pub amount_crafted: u32,
    pub item_value: u32,
    pub base_focus_cost: u32,
    pub focus_per_craft_override: Option<u32>,
    pub recipe_silver_cost: i64,
    pub crafting_city: String,
    pub bonus_city: Option<String>,
    pub bonus_pct: u32,
    pub use_focus: bool,
    pub rrr_override_pct: Option<f64>,
    pub station_fee_per_100: f64,
    pub sell_unit_price_silver: i64,
    pub premium_tax: bool,
    pub include_setup_fee: bool,
    pub materials: Vec<CraftingMaterialInput>,
    #[serde(default)]
    pub daily_bonus_pct: u32,
    #[serde(default)]
    pub ho_power_level: u8,
    #[serde(default)]
    pub ho_zone_quality: u8,
    #[serde(default)]
    pub ho_biome: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CraftingMaterialBreakdown {
    pub item_id: String,
    pub raw_total_qty: u32,
    pub effective_qty: f64,
    pub returnable: bool,
    pub unit_price_silver: i64,
    pub subtotal_silver: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CraftingProfitReport {
    pub focus_per_craft: u32,
    pub break_even_sell_price: i64,
    pub journal_fame_threshold: u32,
    pub journal_yield: u64,
    pub journal_remaining_fame: u32,
    pub journal_profit: i64,
    pub comparison_profits: Vec<i64>,
    pub ho_generalist_pct: f64,
    pub ho_specialist_pct: f64,
    pub ho_quality_pct: f64,
    pub crafts: u32,
    pub total_output_units: u32,
    pub city_bonus_active: bool,
    pub has_returnable_materials: bool,
    pub total_production_bonus_pct: f64,
    pub effective_rrr_pct: f64,
    pub materials_cost_silver: i64,
    pub station_fee_silver: i64,
    pub recipe_silver_total: i64,
    pub total_cost_silver: i64,
    pub gross_revenue_silver: i64,
    pub market_tax_pct: f64,
    pub setup_fee_pct: f64,
    pub tax_and_setup_silver: i64,
    pub net_revenue_silver: i64,
    pub net_profit: i64,
    pub net_profit_per_item: i64,
    pub roi_percent: f64,
    pub total_focus_used: u32,
    pub focus_profit_gain_silver: i64,
    pub silver_per_focus: Option<f64>,
    pub materials: Vec<CraftingMaterialBreakdown>,
}

struct RecipeInner {
    recipes: HashMap<String, CompactRecipe>,
    source: RecipeSource,
    updated_at: Option<i64>,
}

pub struct RecipeCatalog {
    cache_path: Option<PathBuf>,
    http: Client,
    inner: RwLock<RecipeInner>,
}

impl Default for RecipeCatalog {
    fn default() -> Self {
        Self::new_in_memory()
    }
}

impl RecipeCatalog {
    pub fn open(app_data_dir: &Path) -> Self {
        let cache_path = app_data_dir.join(RECIPES_CACHE_FILENAME);
        let http = Client::builder()
            .user_agent("Pandora/1.0.0 (+https://github.com/giomarhuacho150/Pandora)")
            .gzip(true)
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(35))
            .build()
            .unwrap_or_else(|_| Client::new());

        let inner = match load_recipe_cache_file(&cache_path) {
            Some((recipes, updated_at)) if !recipes.is_empty() => RecipeInner {
                recipes,
                source: RecipeSource::Cached,
                updated_at: Some(updated_at),
            },
            _ => RecipeInner {
                recipes: HashMap::new(),
                source: RecipeSource::VerifiedEmbedded,
                updated_at: None,
            },
        };

        Self {
            cache_path: Some(cache_path),
            http,
            inner: RwLock::new(inner),
        }
    }

    pub fn new_in_memory() -> Self {
        let http = Client::builder()
            .user_agent("Pandora/1.0.0")
            .gzip(true)
            .timeout(Duration::from_secs(30))
            .build()
            .unwrap_or_else(|_| Client::new());
        Self {
            cache_path: None,
            http,
            inner: RwLock::new(RecipeInner {
                recipes: HashMap::new(),
                source: RecipeSource::VerifiedEmbedded,
                updated_at: None,
            }),
        }
    }

    pub fn status(&self, warning: Option<String>) -> RecipeCatalogStatus {
        let guard = self
            .inner
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        RecipeCatalogStatus {
            total_recipes: guard.recipes.len(),
            source: guard.source,
            updated_at: guard.updated_at,
            warning,
        }
    }

    pub fn is_stale_or_empty(&self) -> bool {
        let guard = self
            .inner
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if guard.recipes.is_empty() || guard.source == RecipeSource::VerifiedEmbedded {
            return true;
        }
        let now = Utc::now().timestamp();
        match guard.updated_at {
            Some(ts) => (now - ts) > RECIPES_TTL_SECS,
            None => true,
        }
    }

    /// Downloads and caches the official `ao-bin-dumps/master/items.json` recipe table on disk.
    /// Offline or on error, gracefully retains cached or verified embedded recipes.
    pub async fn ensure_loaded(&self, force_refresh: bool) -> RecipeCatalogStatus {
        if !force_refresh && !self.is_stale_or_empty() {
            return self.status(None);
        }

        match self.http.get(AO_RAW_ITEMS_URL).send().await {
            Ok(resp) if resp.status().is_success() => match resp.text().await {
                Ok(body) => match parse_ao_bin_recipes_json(&body) {
                    Ok(parsed) if !parsed.is_empty() => {
                        let now = Utc::now().timestamp();
                        if let Some(ref path) = self.cache_path {
                            let _ = save_recipe_cache_file(path, &parsed, now);
                        }
                        let mut guard = self
                            .inner
                            .write()
                            .unwrap_or_else(|poisoned| poisoned.into_inner());
                        guard.recipes = parsed;
                        guard.source = RecipeSource::Live;
                        guard.updated_at = Some(now);
                        RecipeCatalogStatus {
                            total_recipes: guard.recipes.len(),
                            source: guard.source,
                            updated_at: guard.updated_at,
                            warning: None,
                        }
                    }
                    Ok(_) => self.status(Some(
                        "Sin recetas en el origen remoto; usando catálogo verificado local."
                            .to_string(),
                    )),
                    Err(e) => self.status(Some(format!(
                        "No se pudieron leer las recetas remotas ({e}); usando catálogo local."
                    ))),
                },
                Err(e) => self.status(Some(format!(
                    "Error descargando recetas ({e}); usando catálogo local."
                ))),
            },
            Ok(resp) => self.status(Some(format!(
                "Servidor de recetas devolvió HTTP {}; usando catálogo local.",
                resp.status()
            ))),
            Err(e) => self.status(Some(format!(
                "Sin conexión para descargar recetas ({e}); usando catálogo local."
            ))),
        }
    }

    /// Resolves a verified crafting recipe for any Albion item ID (`base_id` + optional `enchantment`).
    /// Prefers official `ao-bin-dumps` data when loaded/cached, falling back strictly to the
    /// verified embedded Albion dataset. Never fabricates material counts for unknown items.
    pub fn get_recipe(
        &self,
        catalog: &ItemCatalog,
        raw_item_id: &str,
        enchantment_override: Option<u8>,
    ) -> Option<CraftingRecipe> {
        let sanitized = sanitize_market_item_id(raw_item_id);
        if sanitized.is_empty() {
            return None;
        }
        let base_id = strip_enchantment_from_item_id(&sanitized);
        let parsed_ench = parse_enchantment_from_item_id(&sanitized);
        let ench = enchantment_override.unwrap_or(parsed_ench).min(4);
        let target_id = build_enchanted_item_id(&base_id, ench);
        let tier = parse_tier_from_item_id(&base_id);

        // 1) Check official parsed ao-bin-dumps recipes first.
        let from_store: Option<(CompactRecipe, RecipeSource)> = {
            let guard = self
                .inner
                .read()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard
                .recipes
                .get(&target_id)
                .map(|r| (r.clone(), guard.source))
        };

        let (compact, source) = match from_store {
            Some(found) => found,
            None => {
                let embedded = lookup_verified_embedded_recipe(&base_id, ench)?;
                (embedded, RecipeSource::VerifiedEmbedded)
            }
        };

        if compact.mats.is_empty() {
            return None;
        }

        let (name_en, name_es) = catalog.resolve_display_names(&target_id);
        let (bonus_city, bonus_pct, category) = crafting_bonus_for_item(&base_id)
            .map(|(city, pct, cat)| (Some(city.to_string()), pct, cat.to_string()))
            .unwrap_or_else(|| (None, 0, "Item".to_string()));

        let materials: Vec<CraftingMaterial> = compact
            .mats
            .into_iter()
            .map(|m| {
                let canonical_mat_id = sanitize_market_item_id(&m.id);
                let (mat_en, mat_es) = catalog.resolve_display_names(&canonical_mat_id);
                let returnable = m.ret && !is_non_returnable_material_id(&canonical_mat_id);
                CraftingMaterial {
                    item_id: canonical_mat_id,
                    name_en: mat_en,
                    name_es: mat_es,
                    quantity: m.qty.max(1),
                    returnable,
                }
            })
            .collect();

        let has_returnable = materials.iter().any(|m| m.returnable);
        let base_focus_cost = if !has_returnable {
            0
        } else if compact.foc > 0 {
            compact.foc
        } else {
            standard_gear_base_focus(tier.max(4), ench)
        };

        Some(CraftingRecipe {
            item_id: target_id,
            base_item_id: base_id,
            name_en,
            name_es,
            tier,
            enchantment: ench,
            category,
            bonus_city,
            bonus_pct,
            amount_crafted: compact.amt.max(1),
            item_value: compact.val,
            base_focus_cost,
            silver_cost: compact.sil.max(0),
            materials,
            source,
        })
    }
}

/// Official Albion Online city crafting & refining production bonuses:
/// returns `(CityName, BonusPct, CategoryLabel)`.
/// - Crafting specialties grant `+15%` production bonus (on top of the `18%` base city bonus).
/// - Refining specialties grant `+40%` production bonus (on top of `18%` base).
pub fn crafting_bonus_for_item(base_item_id: &str) -> Option<(&'static str, u32, &'static str)> {
    let clean = strip_enchantment_from_item_id(base_item_id);
    let tier = parse_tier_from_item_id(&clean);
    let rest = if tier > 0 {
        clean.get(3..).unwrap_or(clean.as_str())
    } else {
        clean.as_str()
    };

    // Refining specialties (+40%)
    match rest {
        "METALBAR" => return Some(("Thetford", 40, "Refining")),
        "PLANKS" => return Some(("Fort Sterling", 40, "Refining")),
        "CLOTH" => return Some(("Lymhurst", 40, "Refining")),
        "LEATHER" => return Some(("Martlock", 40, "Refining")),
        "STONEBLOCK" => return Some(("Bridgewatch", 40, "Refining")),
        _ => {}
    }

    // Brecilien (+15%): Capes, Bags, Potions
    if rest.starts_with("CAPE") || rest.contains("CAPEITEM_") {
        return Some(("Brecilien", 15, "Cape"));
    }
    if rest.starts_with("BAG") {
        return Some(("Brecilien", 15, "Bag"));
    }
    if rest.starts_with("POTION_") {
        return Some(("Brecilien", 15, "Potion"));
    }

    // Caerleon (+15%): Food, Tools, Gathering Gear, War Gloves, Shapeshifter Staffs
    if rest.starts_with("MEAL_") {
        return Some(("Caerleon", 15, "Food"));
    }
    if rest.contains("TOOL_") {
        return Some(("Caerleon", 15, "Tool"));
    }
    if rest.contains("_GATHERER_") {
        return Some(("Caerleon", 15, "Gathering Gear"));
    }
    if rest.contains("KNUCKLES") {
        return Some(("Caerleon", 15, "War Gloves"));
    }
    if rest.contains("SHAPESHIFTER") {
        return Some(("Caerleon", 15, "Shapeshifter Staff"));
    }

    // Off-Hands -> Martlock (+15%)
    if rest.starts_with("OFF_") {
        return Some(("Martlock", 15, "Off-Hand"));
    }

    // Armor slots (exact Royal City splits)
    if rest.starts_with("HEAD_PLATE_") {
        return Some(("Fort Sterling", 15, "Plate Helmet"));
    }
    if rest.starts_with("ARMOR_PLATE_") {
        return Some(("Bridgewatch", 15, "Plate Armor"));
    }
    if rest.starts_with("SHOES_PLATE_") {
        return Some(("Martlock", 15, "Plate Boots"));
    }
    if rest.starts_with("HEAD_LEATHER_") {
        return Some(("Lymhurst", 15, "Leather Hood"));
    }
    if rest.starts_with("ARMOR_LEATHER_") {
        return Some(("Thetford", 15, "Leather Jacket"));
    }
    if rest.starts_with("SHOES_LEATHER_") {
        return Some(("Lymhurst", 15, "Leather Shoes"));
    }
    if rest.starts_with("HEAD_CLOTH_") {
        return Some(("Thetford", 15, "Cloth Cowl"));
    }
    if rest.starts_with("ARMOR_CLOTH_") {
        return Some(("Fort Sterling", 15, "Cloth Robe"));
    }
    if rest.starts_with("SHOES_CLOTH_") {
        return Some(("Bridgewatch", 15, "Cloth Sandals"));
    }

    // Weapons (exact Royal City splits)
    if rest.contains("SWORD")
        || rest.contains("CLAYMORE")
        || rest.contains("CLEAVER")
        || rest.contains("SCIMITAR")
    {
        return Some(("Lymhurst", 15, "Sword"));
    }
    if rest.contains("CROSSBOW") {
        return Some(("Bridgewatch", 15, "Crossbow"));
    }
    if rest.contains("BOW") {
        return Some(("Lymhurst", 15, "Bow"));
    }
    if rest.contains("ARCANE") || rest.contains("ENIGMATIC") {
        return Some(("Lymhurst", 15, "Arcane Staff"));
    }
    if rest.contains("QUARTERSTAFF")
        || rest.contains("IRONCLADEDSTAFF")
        || rest.contains("DOUBLEBLADEDSTAFF")
        || rest.contains("COMBATSTAFF")
        || rest.contains("TWINSCYTHE")
        || rest.contains("ROCKSTAFF")
        || rest.contains("SOULSCYTHE")
    {
        return Some(("Martlock", 15, "Quarterstaff"));
    }
    if rest.contains("AXE") || rest.contains("HALBERD") || rest.contains("SCYTHE") {
        return Some(("Martlock", 15, "Axe"));
    }
    if rest.contains("FROST") || rest.contains("GLACIAL") || rest.contains("ICE") {
        return Some(("Martlock", 15, "Frost Staff"));
    }
    if rest.contains("DAGGER")
        || rest.contains("CLAWPAIR")
        || rest.contains("RAPIER")
        || rest.contains("DUALSICKLE")
    {
        return Some(("Bridgewatch", 15, "Dagger"));
    }
    if rest.contains("CURSED") || rest.contains("DEMONICSTAFF") || rest.contains("SKULLORB") {
        return Some(("Bridgewatch", 15, "Cursed Staff"));
    }
    if rest.contains("HAMMER") || rest.contains("RAM_KEEPER") {
        return Some(("Fort Sterling", 15, "Hammer"));
    }
    if rest.contains("SPEAR")
        || rest.contains("PIKE")
        || rest.contains("GLAIVE")
        || rest.contains("HARPOON")
        || rest.contains("TRIDENT")
    {
        return Some(("Fort Sterling", 15, "Spear"));
    }
    if rest.contains("HOLY") || rest.contains("DIVINESTAFF") {
        return Some(("Fort Sterling", 15, "Holy Staff"));
    }
    if rest.contains("MACE") || rest.contains("FLAIL") {
        return Some(("Thetford", 15, "Mace"));
    }
    if rest.contains("NATURE") || rest.contains("WILDSTAFF") {
        return Some(("Thetford", 15, "Nature Staff"));
    }
    if rest.contains("FIRE") || rest.contains("INFERNOSTAFF") {
        return Some(("Thetford", 15, "Fire Staff"));
    }

    None
}

/// Computes the official Albion Online Resource Return Rate (%) from total production bonus:
/// `RRR = Bonus / (100 + Bonus) * 100`.
pub fn rrr_pct_from_production_bonus(total_bonus_pct: f64) -> f64 {
    let clamped = total_bonus_pct.max(0.0);
    if clamped == 0.0 {
        return 0.0;
    }
    (clamped / (100.0 + clamped)) * 100.0
}

/// Computes Outlands Hideout Power Level generalist crafting bonus (`0%` at Lv 1 -> `+26%` at Lv 9).
pub fn hideout_power_generalist_bonus_pct(power_level: u8) -> f64 {
    const GENERALIST: [f64; 9] = [0., 6., 11., 15., 18., 20., 22., 24., 26.];
    GENERALIST[usize::from(power_level.clamp(1, 9) - 1)]
}

/// Computes Outlands Hideout Power Level biome specialist bonus (`0%` at Lv 1 -> `+30%` at Lv 9).
pub fn hideout_power_specialist_bonus_pct(power_level: u8) -> f64 {
    let lv = power_level.clamp(1, 9);
    f64::from(lv - 1) * (30.0 / 8.0)
}

/// Computes Outlands zone quality specialist bonus (`Q1: +1%` .. `Q6: +26%`).
pub fn hideout_zone_quality_specialist_bonus_pct(zone_quality: u8) -> f64 {
    match zone_quality.clamp(1, 6) {
        1 => 1.0,
        2 => 6.0,
        3 => 11.0,
        4 => 16.0,
        5 => 21.0,
        _ => 26.0,
    }
}

/// Computes the official Albion Online local production bonus (%) for Cities or Black Zone Hideouts,
/// plus Daily / Event Production Bonus (`0–50%`, e.g. `0%`, `+10%`, `+15%`, `+20%`, `+30%`)
/// and optional Focus (`+59%`).
#[allow(clippy::too_many_arguments)]
pub fn compute_location_production_bonus_pct(
    crafting_city: &str,
    bonus_city: Option<&str>,
    bonus_pct: u32,
    daily_bonus_pct: u32,
    ho_power_level: u8,
    ho_zone_quality: u8,
    ho_biome: Option<&str>,
    use_focus: bool,
) -> (f64, bool) {
    let city_trimmed = crafting_city.trim();
    let daily = f64::from(daily_bonus_pct.min(50));
    let focus_bonus = if use_focus { 59.0 } else { 0.0 };

    if city_trimmed.eq_ignore_ascii_case(HIDEOUT_LOCATION_ID) {
        if bonus_pct == 40 {
            // Outlands refining is independent of power, quality and biome.
            return (15.0 + daily + focus_bonus, false);
        }
        let generalist = hideout_power_generalist_bonus_pct(ho_power_level);
        let biome_matches = match (bonus_city, ho_biome) {
            (Some(bc), Some(biome)) => {
                !bc.trim().is_empty() && bc.trim().eq_ignore_ascii_case(biome.trim())
            }
            _ => false,
        };
        let specialist = if biome_matches {
            hideout_power_specialist_bonus_pct(ho_power_level)
                + hideout_zone_quality_specialist_bonus_pct(ho_zone_quality)
        } else {
            0.0
        };
        return (generalist + specialist + daily + focus_bonus, biome_matches);
    }

    let is_city_with_base = CRAFTING_CITIES
        .iter()
        .any(|c| c.eq_ignore_ascii_case(city_trimmed));
    let base_bonus = if is_city_with_base { 18.0 } else { 0.0 };
    let city_bonus_active = bonus_city
        .is_some_and(|bc| !bc.trim().is_empty() && bc.eq_ignore_ascii_case(city_trimmed));
    let specialty_bonus = if city_bonus_active {
        f64::from(bonus_pct)
    } else {
        0.0
    };
    (
        base_bonus + specialty_bonus + daily + focus_bonus,
        city_bonus_active,
    )
}

/// Computes the official Albion Online local production bonus (%) for a city + focus toggle.
/// - Royal Cities, Caerleon, and Brecilien provide `18%` base production bonus.
/// - Matching the item's bonus city adds `+15%` (crafting) or `+40%` (refining).
/// - Using Focus adds `+59%`.
pub fn compute_production_bonus_pct(
    crafting_city: &str,
    bonus_city: Option<&str>,
    bonus_pct: u32,
    use_focus: bool,
) -> (f64, bool) {
    compute_location_production_bonus_pct(
        crafting_city,
        bonus_city,
        bonus_pct,
        0,
        1,
        1,
        None,
        use_focus,
    )
}

fn compute_materials_cost_for_rrr(
    materials: &[CraftingMaterialInput],
    crafts: u32,
    rrr_ratio: f64,
) -> i64 {
    let mut total: i64 = 0;
    for mat in materials {
        let raw_total_qty = mat.quantity.saturating_mul(crafts);
        let effective_qty = if mat.returnable {
            f64::from(raw_total_qty) * (1.0 - rrr_ratio)
        } else {
            f64::from(raw_total_qty)
        };
        let unit_price = mat.unit_price_silver.max(0);
        let subtotal = (effective_qty * unit_price as f64).round() as i64;
        total = total.saturating_add(subtotal);
    }
    total
}

fn journal_threshold(tier: u8) -> u32 {
    match tier {
        4 => 3_600,
        5 => 7_200,
        6 => 14_400,
        7 => 28_380,
        8 => 58_590,
        _ => 0,
    }
}

fn market_fees(gross: i64, bps: i64) -> i64 {
    ((i128::from(gross) * i128::from(bps) + 5_000) / 10_000) as i64
}

/// Minimum whole unit price satisfying gross - round(gross * tax) >= required.
/// Subtracting rounded fees rounds half-silver ties down for net revenue.
fn break_even_price(required: i64, units: u32, bps: i64) -> i64 {
    if required <= 0 {
        return 0;
    }
    let denominator = i128::from(units) * i128::from(10_000 - bps);
    let numerator = i128::from(required) * 10_000 - 4_999;
    ((numerator + denominator - 1) / denominator).min(i128::from(i64::MAX)) as i64
}

/// Deterministic Albion Online crafting profit & material calculator.
pub fn calculate_crafting_profit(input: &CraftingProfitInput) -> CraftingProfitReport {
    let crafts = input.crafts.max(1);
    let amount_crafted = input.amount_crafted.max(1);
    let total_output_units = crafts.saturating_mul(amount_crafted);

    let has_returnable_materials = input.materials.iter().any(|m| m.returnable);

    let (mut bonus_without_focus_pct, city_bonus_active) = compute_location_production_bonus_pct(
        &input.crafting_city,
        input.bonus_city.as_deref(),
        input.bonus_pct,
        input.daily_bonus_pct,
        input.ho_power_level.max(1),
        input.ho_zone_quality.max(1),
        input.ho_biome.as_deref(),
        false,
    );

    let hideout = input
        .crafting_city
        .trim()
        .eq_ignore_ascii_case(HIDEOUT_LOCATION_ID);
    if input.island
        && CRAFTING_CITIES
            .iter()
            .any(|city| city.eq_ignore_ascii_case(input.crafting_city.trim()))
    {
        // Islands retain the parent city's specialty only.
        bonus_without_focus_pct -= 18.0;
    }
    let ho_generalist_pct = if !hideout {
        0.0
    } else if input.bonus_pct == 40 {
        15.0
    } else {
        hideout_power_generalist_bonus_pct(input.ho_power_level)
    };
    let (ho_specialist_pct, ho_quality_pct) = if hideout && city_bonus_active {
        (
            hideout_power_specialist_bonus_pct(input.ho_power_level),
            hideout_zone_quality_specialist_bonus_pct(input.ho_zone_quality),
        )
    } else {
        (0.0, 0.0)
    };
    let total_production_bonus_pct = if has_returnable_materials {
        bonus_without_focus_pct + if input.use_focus { 59.0 } else { 0.0 }
    } else {
        0.0
    };

    let effective_rrr_pct = if !has_returnable_materials {
        0.0
    } else {
        match input.rrr_override_pct {
            Some(override_pct) if override_pct.is_finite() => override_pct.clamp(0.0, 80.0),
            _ => rrr_pct_from_production_bonus(total_production_bonus_pct),
        }
    };
    let rrr_ratio = effective_rrr_pct / 100.0;

    let mut materials_cost_silver: i64 = 0;
    let mut material_breakdowns = Vec::with_capacity(input.materials.len());

    for mat in &input.materials {
        let raw_total_qty = mat.quantity.saturating_mul(crafts);
        let effective_qty = if mat.returnable {
            f64::from(raw_total_qty) * (1.0 - rrr_ratio)
        } else {
            f64::from(raw_total_qty)
        };
        let unit_price = mat.unit_price_silver.max(0);
        let subtotal = (effective_qty * unit_price as f64).round() as i64;
        materials_cost_silver = materials_cost_silver.saturating_add(subtotal);
        material_breakdowns.push(CraftingMaterialBreakdown {
            item_id: mat.item_id.clone(),
            raw_total_qty,
            effective_qty,
            returnable: mat.returnable,
            unit_price_silver: unit_price,
            subtotal_silver: subtotal,
        });
    }

    // Official Albion crafting station fee:
    // Nutrition = ItemValue * 0.1125; Fee = Nutrition * (usage_fee_per_100 / 100) * crafts.
    let fee_per_100 = if input.station_fee_per_100.is_finite() {
        input.station_fee_per_100.clamp(0.0, 9999.0)
    } else {
        0.0
    };
    // Round at the station per craft, before multiplying a batch.
    let fee_per_craft =
        (f64::from(input.item_value) * 0.1125 * (fee_per_100 / 100.0)).round() as i64;
    let station_fee_silver = fee_per_craft.saturating_mul(i64::from(crafts));

    let recipe_silver_total = input
        .recipe_silver_cost
        .max(0)
        .saturating_mul(i64::from(crafts));
    let total_cost_silver = materials_cost_silver
        .saturating_add(station_fee_silver)
        .saturating_add(recipe_silver_total);

    let sell_unit = input.sell_unit_price_silver.max(0);
    let gross_revenue_silver = sell_unit.saturating_mul(i64::from(total_output_units));

    let market_bps = if input.premium_tax { 400 } else { 800 };
    let setup_bps = if input.include_setup_fee { 250 } else { 0 };
    let fee_bps = market_bps + setup_bps;
    let market_tax_pct = market_bps as f64 / 100.0;
    let setup_fee_pct = setup_bps as f64 / 100.0;
    let tax_and_setup_silver = market_fees(gross_revenue_silver, fee_bps);
    let net_revenue_silver = gross_revenue_silver - tax_and_setup_silver;

    let mut journal_fame_threshold = 0;
    let mut journal_yield = 0;
    let mut journal_remaining_fame = 0;
    let mut journal_profit = 0;
    if let Some(journal) = &input.journal {
        journal_fame_threshold = journal_threshold(journal.tier);
        if journal_fame_threshold > 0 {
            let fame = u64::from(journal.fame_per_craft) * u64::from(crafts);
            journal_yield = fame / u64::from(journal_fame_threshold);
            journal_remaining_fame = (fame % u64::from(journal_fame_threshold)) as u32;
            journal_profit = (journal.filled_price.max(0) - journal.empty_price.max(0))
                .saturating_mul(journal_yield as i64);
        }
    }
    let required = total_cost_silver.saturating_sub(journal_profit);
    let break_even_sell_price = break_even_price(required, total_output_units, fee_bps);
    let net_profit = net_revenue_silver.saturating_sub(required);
    let comparison_profits = input
        .comparison_prices
        .iter()
        .map(|price| {
            let gross = (*price)
                .max(0)
                .saturating_mul(i64::from(total_output_units));
            (gross - market_fees(gross, fee_bps)).saturating_sub(required)
        })
        .collect();
    let net_profit_per_item = if total_output_units > 0 {
        (net_profit as f64 / f64::from(total_output_units)).round() as i64
    } else {
        0
    };
    let roi_percent = if total_cost_silver > 0 {
        (net_profit as f64 / total_cost_silver as f64) * 100.0
    } else {
        0.0
    };

    let focus_per_craft = input.focus_per_craft_override.unwrap_or_else(|| {
        (f64::from(input.base_focus_cost) * 0.5_f64.powf(f64::from(input.total_fce) / 10_000.0))
            .round() as u32
    });
    let total_focus_used = if input.use_focus && has_returnable_materials {
        focus_per_craft.saturating_mul(crafts)
    } else {
        0
    };

    // Authentic Albion Silver per Focus = Net Profit Gain from Focus / Total Focus Spent
    // (equals materials silver saved by Focus, since revenue/taxes/station fee are unchanged).
    let focus_profit_gain_silver = if input.use_focus && has_returnable_materials {
        let rrr_no_focus_ratio = rrr_pct_from_production_bonus(bonus_without_focus_pct) / 100.0;
        let materials_cost_no_focus =
            compute_materials_cost_for_rrr(&input.materials, crafts, rrr_no_focus_ratio);
        materials_cost_no_focus.saturating_sub(materials_cost_silver)
    } else {
        0
    };

    let silver_per_focus =
        if input.use_focus && has_returnable_materials && total_focus_used > 0 {
            Some(focus_profit_gain_silver as f64 / f64::from(total_focus_used))
        } else {
            None
        };

    CraftingProfitReport {
        focus_per_craft,
        journal_fame_threshold,
        journal_yield,
        journal_remaining_fame,
        journal_profit,
        comparison_profits,
        break_even_sell_price,
        ho_generalist_pct,
        ho_specialist_pct,
        ho_quality_pct,
        crafts,
        total_output_units,
        city_bonus_active,
        has_returnable_materials,
        total_production_bonus_pct,
        effective_rrr_pct,
        materials_cost_silver,
        station_fee_silver,
        recipe_silver_total,
        total_cost_silver,
        gross_revenue_silver,
        market_tax_pct,
        setup_fee_pct,
        tax_and_setup_silver,
        net_revenue_silver,
        net_profit,
        net_profit_per_item,
        roi_percent,
        total_focus_used,
        focus_profit_gain_silver,
        silver_per_focus,
        materials: material_breakdowns,
    }
}

fn is_non_returnable_material_id(item_id: &str) -> bool {
    let upper = item_id.to_ascii_uppercase();
    upper.contains("_ARTEFACT")
        || upper.contains("_ARTIFACT")
        || upper.contains("_TOKEN_")
        || upper.contains("QUESTITEM_")
        || upper.contains("FACTION_")
        || upper.contains("CAPEITEM_")
        || upper.ends_with("_BP")
        || upper.ends_with("_CAPE")
        || upper.contains("_CAPE@")
        || upper.contains("ROYAL_SIGIL")
        || upper.contains("FISHSAUCE")
        || upper.contains("ALCHEMY_EXTRACT")
        || upper.contains("EXTRACT_LEVEL")
        || upper.contains("_RUNE")
        || upper.contains("_SOUL")
        || upper.contains("_RELIC")
        || upper.contains("_SHARD_")
        || upper.contains("_CREST")
        || upper.contains("CREST_")
        // Base equipment items used as upgrade ingredients (e.g. Royal armor / faction upgrades)
        || upper.contains("_HEAD_")
        || upper.contains("_ARMOR_")
        || upper.contains("_SHOES_")
        || upper.contains("_2H_")
        || upper.contains("_MAIN_")
        || upper.contains("_OFF_")
        || upper.ends_with("_BAG")
        || upper.contains("_BAG@")
        || upper.contains("_MOUNT_")
}

fn json_str_attr<'a>(obj: &'a serde_json::Map<String, Value>, key: &str) -> Option<&'a str> {
    let at_key = format!("@{key}");
    obj.get(&at_key)
        .or_else(|| obj.get(key))
        .and_then(Value::as_str)
}

fn json_u32_attr(obj: &serde_json::Map<String, Value>, key: &str) -> u32 {
    let at_key = format!("@{key}");
    match obj.get(&at_key).or_else(|| obj.get(key)) {
        Some(Value::Number(n)) => n.as_u64().unwrap_or(0) as u32,
        Some(Value::String(s)) => s.trim().parse::<f64>().unwrap_or(0.0).max(0.0).round() as u32,
        _ => 0,
    }
}

fn json_i64_attr(obj: &serde_json::Map<String, Value>, key: &str) -> i64 {
    let at_key = format!("@{key}");
    match obj.get(&at_key).or_else(|| obj.get(key)) {
        Some(Value::Number(n)) => n.as_i64().unwrap_or(0),
        Some(Value::String(s)) => s.trim().parse::<f64>().unwrap_or(0.0).round() as i64,
        _ => 0,
    }
}

fn resolve_craft_resource_item_id(raw_id: &str, ench_lvl: u8) -> String {
    let trimmed = raw_id.trim().to_ascii_uppercase();
    if ench_lvl > 0 {
        if (trimmed.contains("FISHSAUCE") || trimmed.contains("ALCHEMY_EXTRACT"))
            && !trimmed.contains("_LEVEL")
        {
            return format!("{trimmed}_LEVEL{}", ench_lvl.min(3));
        }
        build_enchanted_item_id(&trimmed, ench_lvl)
    } else {
        sanitize_market_item_id(&trimmed)
    }
}

fn parse_crafting_requirements_node(
    node: &Value,
    default_item_value: u32,
    default_amount_crafted: u32,
) -> Option<CompactRecipe> {
    // `craftingrequirements` can be a single object or an array of alternative recipes.
    // Pick the first recipe that has valid `craftresource` entries (preferring non-upgrade recipes).
    let candidates: Vec<&serde_json::Map<String, Value>> = match node {
        Value::Object(map) => vec![map],
        Value::Array(arr) => arr.iter().filter_map(Value::as_object).collect(),
        _ => return None,
    };

    for req in candidates {
        let Some(res_node) = req.get("craftresource") else {
            continue;
        };
        let res_objs: Vec<&serde_json::Map<String, Value>> = match res_node {
            Value::Object(m) => vec![m],
            Value::Array(arr) => arr.iter().filter_map(Value::as_object).collect(),
            _ => continue,
        };

        let mut mats = Vec::new();
        for r in res_objs {
            let Some(raw_id) = json_str_attr(r, "uniquename") else {
                continue;
            };
            let qty = json_u32_attr(r, "count");
            if raw_id.trim().is_empty() || qty == 0 {
                continue;
            }
            let ench_lvl = json_u32_attr(r, "enchantmentlevel") as u8;
            let resolved_id = resolve_craft_resource_item_id(raw_id, ench_lvl);
            let max_ret_explicit = json_str_attr(r, "maxreturnamount").map(str::trim);
            let returnable = match max_ret_explicit {
                Some("0") => false,
                _ => !is_non_returnable_material_id(&resolved_id),
            };
            mats.push(CompactMaterial {
                id: resolved_id,
                qty,
                ret: returnable,
            });
        }

        if mats.is_empty() {
            continue;
        }

        let explicit_amt = json_u32_attr(req, "amountcrafted");
        let amt = if explicit_amt > 0 {
            explicit_amt
        } else {
            default_amount_crafted.max(1)
        };
        let foc = json_u32_attr(req, "craftingfocus");
        let sil = json_i64_attr(req, "silver").max(0);

        return Some(CompactRecipe {
            amt,
            val: default_item_value,
            foc,
            sil,
            mats,
        });
    }

    None
}

/// Parses the official `ao-bin-dumps/master/items.json` file into a compact recipe map
/// keyed by canonical Albion Item ID (including `.1–.4` enchanted variants).
fn parse_ao_bin_recipes_json(
    raw_json: &str,
) -> Result<HashMap<String, CompactRecipe>, serde_json::Error> {
    let root: Value = serde_json::from_str(raw_json)?;
    let items_root = root.get("items").unwrap_or(&root);
    let Some(root_obj) = items_root.as_object() else {
        return Ok(HashMap::new());
    };

    let mut recipes: HashMap<String, CompactRecipe> = HashMap::new();
    let sections = [
        "weapon",
        "equipmentitem",
        "consumableitem",
        "simpleitem",
        "mount",
        "farmableitem",
    ];

    for section in sections {
        let Some(section_val) = root_obj.get(section) else {
            continue;
        };
        let entries: Vec<&serde_json::Map<String, Value>> = match section_val {
            Value::Array(arr) => arr.iter().filter_map(Value::as_object).collect(),
            Value::Object(map) => vec![map],
            _ => continue,
        };

        for item in entries {
            let Some(unique_name) = json_str_attr(item, "uniquename") else {
                continue;
            };
            let base_id = sanitize_market_item_id(unique_name);
            if base_id.is_empty() {
                continue;
            }
            let base_item_value = json_u32_attr(item, "itemvalue");
            let item_amount_crafted = json_u32_attr(item, "amountcrafted").max(1);
            let mut effective_base_amt = item_amount_crafted;

            if let Some(cr_node) = item.get("craftingrequirements") {
                if let Some(recipe) =
                    parse_crafting_requirements_node(cr_node, base_item_value, item_amount_crafted)
                {
                    effective_base_amt = recipe.amt.max(item_amount_crafted);
                    recipes.entry(base_id.clone()).or_insert(recipe);
                }
            }

            // Parse enchanted crafting recipes (`enchantments.enchantment`)
            if let Some(ench_wrapper) = item.get("enchantments").and_then(Value::as_object) {
                if let Some(ench_node) = ench_wrapper.get("enchantment") {
                    let ench_list: Vec<&serde_json::Map<String, Value>> = match ench_node {
                        Value::Array(arr) => arr.iter().filter_map(Value::as_object).collect(),
                        Value::Object(map) => vec![map],
                        _ => Vec::new(),
                    };
                    for ench_obj in ench_list {
                        let lvl = json_u32_attr(ench_obj, "enchantmentlevel") as u8;
                        if !(1..=4).contains(&lvl) {
                            continue;
                        }
                        let ench_val = {
                            let explicit = json_u32_attr(ench_obj, "itemvalue");
                            if explicit > 0 {
                                explicit
                            } else {
                                base_item_value.saturating_mul(1u32 << lvl)
                            }
                        };
                        let ench_default_amt = {
                            let explicit = json_u32_attr(ench_obj, "amountcrafted");
                            if explicit > 0 {
                                explicit
                            } else {
                                effective_base_amt
                            }
                        };
                        if let Some(cr_node) = ench_obj.get("craftingrequirements") {
                            if let Some(recipe) = parse_crafting_requirements_node(
                                cr_node,
                                ench_val,
                                ench_default_amt,
                            ) {
                                let full_id = build_enchanted_item_id(&base_id, lvl);
                                recipes.entry(full_id).or_insert(recipe);
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(recipes)
}

fn load_recipe_cache_file(path: &Path) -> Option<(HashMap<String, CompactRecipe>, i64)> {
    let raw = std::fs::read_to_string(path).ok()?;
    let parsed: CachedRecipesFile = serde_json::from_str(&raw).ok()?;
    if parsed.version != RECIPES_CACHE_VERSION {
        return None;
    }
    Some((parsed.recipes, parsed.updated_at))
}

fn save_recipe_cache_file(
    path: &Path,
    recipes: &HashMap<String, CompactRecipe>,
    updated_at: i64,
) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let payload = CachedRecipesFile {
        version: RECIPES_CACHE_VERSION,
        updated_at,
        recipes: recipes.clone(),
    };
    let tmp_path = path.with_extension("json.tmp");
    let json = serde_json::to_string(&payload)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    std::fs::write(&tmp_path, json)?;
    std::fs::rename(tmp_path, path)?;
    Ok(())
}

/// Official Albion base Item Value scaling for standard gear by tier + enchantment + base material count.
/// (1 refined T4 resource = 16 Item Value; each tier or enchantment level doubles Item Value.)
fn standard_gear_item_value(tier: u8, ench: u8, total_refined_qty: u32, has_artifact: bool) -> u32 {
    if !(4..=8).contains(&tier) {
        return 0;
    }
    let exp = u32::from(tier - 4) + u32::from(ench.min(4));
    let per_mat = 16u32.saturating_mul(1u32 << exp);
    let base_val = per_mat.saturating_mul(total_refined_qty);
    if has_artifact {
        base_val.saturating_add(per_mat.saturating_mul(2))
    } else {
        base_val
    }
}

/// Official Albion base crafting focus cost by tier & enchantment for standard gear.
fn standard_gear_base_focus(tier: u8, ench: u8) -> u32 {
    let base_t4: f64 = match tier {
        4 => 145.0,
        5 => 254.0,
        6 => 444.0,
        7 => 777.0,
        8 => 1360.0,
        _ => 145.0,
    };
    let ench_mult = 1.75_f64.powi(i32::from(ench.min(4)));
    (base_t4 * ench_mult).round() as u32
}

fn mat_refined(tier: u8, ench: u8, stem: &str, qty: u32) -> CompactMaterial {
    let id = build_enchanted_item_id(&format!("T{tier}_{stem}"), ench);
    CompactMaterial {
        id,
        qty,
        ret: true,
    }
}

fn mat_non_returnable(item_id: String, qty: u32) -> CompactMaterial {
    CompactMaterial {
        id: item_id,
        qty,
        ret: false,
    }
}

fn artifact_suffix_for_gear(rest: &str) -> bool {
    let artifact_markers = [
        "_HELL",
        "_MORGANA",
        "_UNDEAD",
        "_KEEPER",
        "_AVALON",
        "_CRYSTAL",
        "_FEY",
    ];
    artifact_markers.iter().any(|m| rest.contains(m))
}

fn is_royal_gear(rest: &str) -> bool {
    rest.contains("_ROYAL")
}

/// Verified offline embedded recipe catalog strictly covering real, verified Albion Online recipes
/// (standard & artifact weapons, armor, off-hands, bags, plain & faction capes, gathering tools,
/// refined materials, and verified staples like Beef Stew).
/// Returns `None` for any exotic/uncraftable item so fake material counts are NEVER invented.
fn lookup_verified_embedded_recipe(base_id: &str, ench: u8) -> Option<CompactRecipe> {
    let clean = strip_enchantment_from_item_id(base_id);
    let tier = parse_tier_from_item_id(&clean);
    if !(4..=8).contains(&tier) {
        return None;
    }
    let rest = clean.get(3..)?;

    // Never invent recipes for raw resources, runes, artifacts, mounts, journals, or royal armor (wait for ao-bin-dumps)
    if is_royal_gear(rest) {
        return None;
    }

    // 1. Verified Refining Recipes (T4–T8)
    if matches!(rest, "METALBAR" | "PLANKS" | "CLOTH" | "LEATHER") {
        let (raw_stem, raw_qty): (&str, u32) = match (rest, tier) {
            ("METALBAR", 4) => ("ORE", 2),
            ("METALBAR", 5) => ("ORE", 3),
            ("METALBAR", 6) => ("ORE", 4),
            ("METALBAR", 7) | ("METALBAR", 8) => ("ORE", 5),
            ("PLANKS", 4) => ("WOOD", 2),
            ("PLANKS", 5) => ("WOOD", 3),
            ("PLANKS", 6) => ("WOOD", 4),
            ("PLANKS", 7) | ("PLANKS", 8) => ("WOOD", 5),
            ("CLOTH", 4) => ("FIBER", 2),
            ("CLOTH", 5) => ("FIBER", 3),
            ("CLOTH", 6) => ("FIBER", 4),
            ("CLOTH", 7) | ("CLOTH", 8) => ("FIBER", 5),
            ("LEATHER", 4) => ("HIDE", 2),
            ("LEATHER", 5) => ("HIDE", 3),
            ("LEATHER", 6) => ("HIDE", 4),
            ("LEATHER", 7) | ("LEATHER", 8) => ("HIDE", 5),
            _ => return None,
        };
        let prev_tier = tier - 1;
        let prev_refined = build_enchanted_item_id(&format!("T{prev_tier}_{rest}"), 0);
        let raw_mat = build_enchanted_item_id(&format!("T{tier}_{raw_stem}"), ench);
        let val = 16u32.saturating_mul(1u32 << (u32::from(tier - 4) + u32::from(ench)));
        let foc = (54.0 * 1.75_f64.powi(i32::from(tier - 4) + i32::from(ench))).round() as u32;
        return Some(CompactRecipe {
            amt: 1,
            val,
            foc,
            sil: 0,
            mats: vec![
                CompactMaterial {
                    id: raw_mat,
                    qty: raw_qty,
                    ret: true,
                },
                CompactMaterial {
                    id: prev_refined,
                    qty: 1,
                    ret: true,
                },
            ],
        });
    }

    // 2. Verified Standard Bag & Plain Cape
    if rest == "BAG" {
        return Some(CompactRecipe {
            amt: 1,
            val: standard_gear_item_value(tier, ench, 16, false),
            foc: standard_gear_base_focus(tier, ench),
            sil: 0,
            mats: vec![
                mat_refined(tier, ench, "CLOTH", 8),
                mat_refined(tier, ench, "LEATHER", 8),
            ],
        });
    }
    if rest == "CAPE" {
        return Some(CompactRecipe {
            amt: 1,
            val: standard_gear_item_value(tier, ench, 8, false),
            foc: standard_gear_base_focus(tier, ench),
            sil: 0,
            mats: vec![
                mat_refined(tier, ench, "CLOTH", 4),
                mat_refined(tier, ench, "LEATHER", 4),
            ],
        });
    }

    // 3. Verified Faction Capes (Plain Cape + Crest + Faction Hearts; non-returnable!)
    if let Some(faction_heart) = faction_heart_for_cape(rest) {
        let hearts_qty: u32 = match tier {
            4 => 1,
            5 | 6 => 3,
            7 => 5,
            8 => 10,
            _ => return None,
        };
        let plain_cape_id = build_enchanted_item_id(&format!("T{tier}_CAPE"), ench);
        let crest_id = format!("T{tier}_{rest}_BP");
        return Some(CompactRecipe {
            amt: 1,
            val: standard_gear_item_value(tier, ench, 8, true),
            foc: standard_gear_base_focus(tier, ench),
            sil: 0,
            mats: vec![
                mat_non_returnable(plain_cape_id, 1),
                mat_non_returnable(crest_id, 1),
                mat_non_returnable(faction_heart.to_string(), hearts_qty),
            ],
        });
    }

    // 4. Verified Multi-Output Food (10× per craft) & Potions (5× per craft) including .1–.3
    // enchanted secondary ingredients (Fish Sauces & Arcane Extracts, non-returnable).
    if clean == "T8_MEAL_STEW" && ench <= 3 {
        let mut mats = vec![
            CompactMaterial {
                id: "T8_MEAT".to_string(),
                qty: 72,
                ret: true,
            },
            CompactMaterial {
                id: "T8_PUMPKIN".to_string(),
                qty: 36,
                ret: true,
            },
            CompactMaterial {
                id: "T4_BREAD".to_string(),
                qty: 36,
                ret: true,
            },
        ];
        if ench > 0 {
            mats.push(mat_non_returnable(
                format!("T1_FISHSAUCE_LEVEL{ench}"),
                90,
            ));
        }
        return Some(CompactRecipe {
            amt: 10,
            val: 256u32.saturating_mul(1u32 << ench),
            foc: (235.0 * 1.75_f64.powi(i32::from(ench))).round() as u32,
            sil: 0,
            mats,
        });
    }

    if clean == "T7_MEAL_OMELETTE" && ench <= 3 {
        let mut mats = vec![
            CompactMaterial {
                id: "T7_CORN".to_string(),
                qty: 72,
                ret: true,
            },
            CompactMaterial {
                id: "T7_MEAT".to_string(),
                qty: 36,
                ret: true,
            },
            CompactMaterial {
                id: "T6_EGG".to_string(),
                qty: 18,
                ret: true,
            },
        ];
        if ench > 0 {
            mats.push(mat_non_returnable(
                format!("T1_FISHSAUCE_LEVEL{ench}"),
                90,
            ));
        }
        return Some(CompactRecipe {
            amt: 10,
            val: 192u32.saturating_mul(1u32 << ench),
            foc: (180.0 * 1.75_f64.powi(i32::from(ench))).round() as u32,
            sil: 0,
            mats,
        });
    }

    if clean == "T6_POTION_HEAL" && ench <= 3 {
        let mut mats = vec![
            CompactMaterial {
                id: "T6_FOXGLOVE".to_string(),
                qty: 72,
                ret: true,
            },
            CompactMaterial {
                id: "T5_EGG".to_string(),
                qty: 18,
                ret: true,
            },
            CompactMaterial {
                id: "T6_ALCOHOL".to_string(),
                qty: 18,
                ret: true,
            },
        ];
        if ench > 0 {
            mats.push(mat_non_returnable(
                format!("T1_ALCHEMY_EXTRACT_LEVEL{ench}"),
                45,
            ));
        }
        return Some(CompactRecipe {
            amt: 5,
            val: 128u32.saturating_mul(1u32 << ench),
            foc: (190.0 * 1.75_f64.powi(i32::from(ench))).round() as u32,
            sil: 0,
            mats,
        });
    }

    if clean == "T7_POTION_STONESKIN" && ench <= 3 {
        let mut mats = vec![
            CompactMaterial {
                id: "T7_MULLEIN".to_string(),
                qty: 72,
                ret: true,
            },
            CompactMaterial {
                id: "T6_FOXGLOVE".to_string(),
                qty: 36,
                ret: true,
            },
            CompactMaterial {
                id: "T6_MILK".to_string(),
                qty: 18,
                ret: true,
            },
            CompactMaterial {
                id: "T7_ALCOHOL".to_string(),
                qty: 18,
                ret: true,
            },
        ];
        if ench > 0 {
            mats.push(mat_non_returnable(
                format!("T1_ALCHEMY_EXTRACT_LEVEL{ench}"),
                90,
            ));
        }
        return Some(CompactRecipe {
            amt: 5,
            val: 256u32.saturating_mul(1u32 << ench),
            foc: (280.0 * 1.75_f64.powi(i32::from(ench))).round() as u32,
            sil: 0,
            mats,
        });
    }

    if clean == "T8_POTION_REVIVE" && ench <= 3 {
        let mut mats = vec![
            CompactMaterial {
                id: "T8_YARROW".to_string(),
                qty: 72,
                ret: true,
            },
            CompactMaterial {
                id: "T7_MULLEIN".to_string(),
                qty: 36,
                ret: true,
            },
            CompactMaterial {
                id: "T6_MILK".to_string(),
                qty: 18,
                ret: true,
            },
            CompactMaterial {
                id: "T8_ALCOHOL".to_string(),
                qty: 18,
                ret: true,
            },
        ];
        if ench > 0 {
            mats.push(mat_non_returnable(
                format!("T1_ALCHEMY_EXTRACT_LEVEL{ench}"),
                90,
            ));
        }
        return Some(CompactRecipe {
            amt: 5,
            val: 384u32.saturating_mul(1u32 << ench),
            foc: (400.0 * 1.75_f64.powi(i32::from(ench))).round() as u32,
            sil: 0,
            mats,
        });
    }

    // 5. Verified Standard Gathering Tools (6 Metal Bars + 2 Planks, non-enchantable)
    if ench == 0
        && matches!(
            rest,
            "2H_TOOL_PICK"
                | "2H_TOOL_AXE"
                | "2H_TOOL_SICKLE"
                | "2H_TOOL_KNIFE"
                | "2H_TOOL_HAMMER"
        )
    {
        return Some(CompactRecipe {
            amt: 1,
            val: standard_gear_item_value(tier, 0, 8, false),
            foc: standard_gear_base_focus(tier, 0),
            sil: 0,
            mats: vec![
                mat_refined(tier, 0, "METALBAR", 6),
                mat_refined(tier, 0, "PLANKS", 2),
            ],
        });
    }

    // 6. Verified Standard & Artifact Armor (Head = 8, Chest = 16, Shoes = 8)
    let armor_mat_and_qty: Option<(&str, u32)> = if rest.starts_with("HEAD_PLATE_") {
        Some(("METALBAR", 8))
    } else if rest.starts_with("ARMOR_PLATE_") {
        Some(("METALBAR", 16))
    } else if rest.starts_with("SHOES_PLATE_") {
        Some(("METALBAR", 8))
    } else if rest.starts_with("HEAD_LEATHER_") {
        Some(("LEATHER", 8))
    } else if rest.starts_with("ARMOR_LEATHER_") {
        Some(("LEATHER", 16))
    } else if rest.starts_with("SHOES_LEATHER_") {
        Some(("LEATHER", 8))
    } else if rest.starts_with("HEAD_CLOTH_") {
        Some(("CLOTH", 8))
    } else if rest.starts_with("ARMOR_CLOTH_") {
        Some(("CLOTH", 16))
    } else if rest.starts_with("SHOES_CLOTH_") {
        Some(("CLOTH", 8))
    } else {
        None
    };

    if let Some((mat_stem, qty)) = armor_mat_and_qty {
        let is_standard_set =
            rest.ends_with("_SET1") || rest.ends_with("_SET2") || rest.ends_with("_SET3");
        let is_art = artifact_suffix_for_gear(rest);
        if is_standard_set || is_art {
            let mut mats = vec![mat_refined(tier, ench, mat_stem, qty)];
            if is_art {
                mats.push(mat_non_returnable(format!("T{tier}_ARTEFACT_{rest}"), 1));
            }
            return Some(CompactRecipe {
                amt: 1,
                val: standard_gear_item_value(tier, ench, qty, is_art),
                foc: standard_gear_base_focus(tier, ench),
                sil: 0,
                mats,
            });
        }
    }

    // 7. Verified Standard & Artifact Off-Hands (8 refined materials total + optional artifact)
    let offhand_spec: Option<(&str, u32, &str, u32)> = match rest {
        "OFF_SHIELD"
        | "OFF_TOWERSHIELD_UNDEAD"
        | "OFF_SHIELD_HELL"
        | "OFF_SPIKEDSHIELD_MORGANA"
        | "OFF_SHIELD_AVALON" => Some(("PLANKS", 4, "METALBAR", 4)),
        "OFF_TORCH"
        | "OFF_HORN_KEEPER"
        | "OFF_LAMP_UNDEAD"
        | "OFF_JESTERCANE_HELL"
        | "OFF_TALISMAN_AVALON" => Some(("PLANKS", 4, "CLOTH", 4)),
        "OFF_BOOK"
        | "OFF_ORB_MORGANA"
        | "OFF_DEMONSKULL_HELL"
        | "OFF_TOTEM_KEEPER"
        | "OFF_CENSER_AVALON" => Some(("CLOTH", 4, "LEATHER", 4)),
        _ => None,
    };
    if let Some((m1, q1, m2, q2)) = offhand_spec {
        let is_art = artifact_suffix_for_gear(rest);
        let mut mats = vec![
            mat_refined(tier, ench, m1, q1),
            mat_refined(tier, ench, m2, q2),
        ];
        if is_art {
            mats.push(mat_non_returnable(format!("T{tier}_ARTEFACT_{rest}"), 1));
        }
        return Some(CompactRecipe {
            amt: 1,
            val: standard_gear_item_value(tier, ench, q1 + q2, is_art),
            foc: standard_gear_base_focus(tier, ench),
            sil: 0,
            mats,
        });
    }

    // 8. Verified Standard & Artifact Weapons (exact 1H=24 / 2H=32 splits + optional artifact)
    let weapon_mats = verified_weapon_materials(rest)?;
    let is_art = artifact_suffix_for_gear(rest);
    let total_qty: u32 = weapon_mats.iter().map(|(_, q)| *q).sum();
    let mut mats: Vec<CompactMaterial> = weapon_mats
        .into_iter()
        .map(|(stem, qty)| mat_refined(tier, ench, stem, qty))
        .collect();
    if is_art {
        mats.push(mat_non_returnable(format!("T{tier}_ARTEFACT_{rest}"), 1));
    }

    Some(CompactRecipe {
        amt: 1,
        val: standard_gear_item_value(tier, ench, total_qty, is_art),
        foc: standard_gear_base_focus(tier, ench),
        sil: 0,
        mats,
    })
}

fn faction_heart_for_cape(rest: &str) -> Option<&'static str> {
    match rest {
        "CAPEITEM_FW_MARTLOCK" => Some("T1_FACTION_HIGHLAND_TOKEN_1"),
        "CAPEITEM_FW_BRIDGEWATCH" => Some("T1_FACTION_STEPPE_TOKEN_1"),
        "CAPEITEM_FW_LYMHURST" => Some("T1_FACTION_FOREST_TOKEN_1"),
        "CAPEITEM_FW_FORTSTERLING" => Some("T1_FACTION_MOUNTAIN_TOKEN_1"),
        "CAPEITEM_FW_THETFORD" => Some("T1_FACTION_SWAMP_TOKEN_1"),
        "CAPEITEM_FW_CAERLEON" => Some("T1_FACTION_CAERLEON_TOKEN_1"),
        _ => None,
    }
}

fn verified_weapon_materials(rest: &str) -> Option<Vec<(&'static str, u32)>> {
    let is_2h = rest.starts_with("2H_");
    let is_1h = rest.starts_with("MAIN_");
    if !is_1h && !is_2h {
        return None;
    }

    // Swords: 1H (16 Bar + 8 Leather), 2H (20 Bar + 12 Leather)
    if matches!(
        rest,
        "MAIN_SWORD"
            | "MAIN_SCIMITAR_MORGANA"
            | "2H_CLAYMORE"
            | "2H_DUALSWORD"
            | "2H_CLEAVER_HELL"
            | "2H_DUALSCIMITAR_UNDEAD"
            | "2H_CLAYMORE_AVALON"
    ) {
        return Some(if is_2h {
            vec![("METALBAR", 20), ("LEATHER", 12)]
        } else {
            vec![("METALBAR", 16), ("LEATHER", 8)]
        });
    }

    // Axes: 1H (16 Bar + 8 Planks), 2H (20 Bar + 12 Planks)
    if matches!(
        rest,
        "MAIN_AXE"
            | "2H_AXE"
            | "2H_HALBERD"
            | "2H_HALBERD_MORGANA"
            | "2H_SCYTHE_HELL"
            | "2H_DUALAXE_KEEPER"
            | "2H_AXE_AVALON"
    ) {
        return Some(if is_2h {
            vec![("METALBAR", 20), ("PLANKS", 12)]
        } else {
            vec![("METALBAR", 16), ("PLANKS", 8)]
        });
    }

    // Maces: 1H (16 Bar + 8 Cloth), 2H (20 Bar + 12 Cloth)
    if matches!(
        rest,
        "MAIN_MACE"
            | "MAIN_ROCKMACE_KEEPER"
            | "MAIN_MACE_HELL"
            | "2H_MACE"
            | "2H_FLAIL"
            | "2H_MACE_MORGANA"
            | "2H_DUALMACE_AVALON"
    ) {
        return Some(if is_2h {
            vec![("METALBAR", 20), ("CLOTH", 12)]
        } else {
            vec![("METALBAR", 16), ("CLOTH", 8)]
        });
    }

    // Hammers: 1H (24 Bar), 2H (20 Bar + 12 Cloth)
    if matches!(
        rest,
        "MAIN_HAMMER"
            | "2H_POLEHAMMER"
            | "2H_HAMMER"
            | "2H_HAMMER_UNDEAD"
            | "2H_DUALHAMMER_HELL"
            | "2H_RAM_KEEPER"
            | "2H_HAMMER_AVALON"
    ) {
        return Some(if is_2h {
            vec![("METALBAR", 20), ("CLOTH", 12)]
        } else {
            vec![("METALBAR", 24)]
        });
    }

    // Bows: 2H (32 Planks)
    if matches!(
        rest,
        "2H_BOW"
            | "2H_WARBOW"
            | "2H_LONGBOW"
            | "2H_LONGBOW_UNDEAD"
            | "2H_BOW_HELL"
            | "2H_BOW_KEEPER"
            | "2H_BOW_AVALON"
    ) {
        return Some(vec![("PLANKS", 32)]);
    }

    // Crossbows: 1H (16 Planks + 8 Bar), 2H (20 Planks + 12 Bar)
    if matches!(
        rest,
        "MAIN_1HCROSSBOW"
            | "2H_CROSSBOW"
            | "2H_CROSSBOWLARGE"
            | "2H_REPEATINGCROSSBOW_UNDEAD"
            | "2H_DUALCROSSBOW_HELL"
            | "2H_CROSSBOWLARGE_MORGANA"
            | "2H_CROSSBOW_CANNON_AVALON"
    ) {
        return Some(if is_2h {
            vec![("PLANKS", 20), ("METALBAR", 12)]
        } else {
            vec![("PLANKS", 16), ("METALBAR", 8)]
        });
    }

    // Daggers: 1H (12 Bar + 12 Leather), 2H (16 Bar + 16 Leather)
    if matches!(
        rest,
        "MAIN_DAGGER"
            | "MAIN_RAPIER_MORGANA"
            | "2H_DAGGERPAIR"
            | "2H_CLAWPAIR"
            | "2H_DUALSICKLE_UNDEAD"
            | "2H_DAGGER_KATAR_AVALON"
    ) {
        return Some(if is_2h {
            vec![("METALBAR", 16), ("LEATHER", 16)]
        } else {
            vec![("METALBAR", 12), ("LEATHER", 12)]
        });
    }

    // Spears: 1H (16 Planks + 8 Bar), 2H (20 Planks + 12 Bar)
    if matches!(
        rest,
        "MAIN_SPEAR"
            | "MAIN_SPEAR_KEEPER"
            | "MAIN_SPEAR_LANCE_AVALON"
            | "2H_SPEAR"
            | "2H_GLAIVE"
            | "2H_HARPOON_HELL"
            | "2H_TRIDENT_UNDEAD"
    ) {
        return Some(if is_2h {
            vec![("PLANKS", 20), ("METALBAR", 12)]
        } else {
            vec![("PLANKS", 16), ("METALBAR", 8)]
        });
    }

    // Quarterstaves & War Gloves: 2H (12 Bar + 20 Leather)
    if matches!(
        rest,
        "2H_QUARTERSTAFF"
            | "2H_IRONCLADEDSTAFF"
            | "2H_DOUBLEBLADEDSTAFF"
            | "2H_COMBATSTAFF_MORGANA"
            | "2H_TWINSCYTHE_HELL"
            | "2H_ROCKSTAFF_KEEPER"
            | "2H_QUARTERSTAFF_AVALON"
            | "2H_KNUCKLES_SET1"
            | "2H_KNUCKLES_SET2"
            | "2H_KNUCKLES_SET3"
            | "2H_KNUCKLES_KEEPER"
            | "2H_KNUCKLES_HELL"
            | "2H_KNUCKLES_MORGANA"
            | "2H_KNUCKLES_AVALON"
    ) {
        return Some(vec![("METALBAR", 12), ("LEATHER", 20)]);
    }

    // Holy & Nature Staves: 1H (16 Planks + 8 Cloth), 2H (20 Planks + 12 Cloth)
    if matches!(
        rest,
        "MAIN_HOLYSTAFF"
            | "MAIN_HOLYSTAFF_MORGANA"
            | "MAIN_HOLYSTAFF_AVALON"
            | "2H_HOLYSTAFF"
            | "2H_DIVINESTAFF"
            | "2H_HOLYSTAFF_HELL"
            | "2H_HOLYSTAFF_UNDEAD"
            | "MAIN_NATURESTAFF"
            | "MAIN_NATURESTAFF_KEEPER"
            | "MAIN_NATURESTAFF_AVALON"
            | "2H_NATURESTAFF"
            | "2H_WILDSTAFF"
            | "2H_NATURESTAFF_HELL"
            | "2H_NATURESTAFF_KEEPER"
    ) {
        return Some(if is_2h {
            vec![("PLANKS", 20), ("CLOTH", 12)]
        } else {
            vec![("PLANKS", 16), ("CLOTH", 8)]
        });
    }

    // Fire, Frost, Arcane, Cursed Staves: 1H (16 Planks + 8 Bar), 2H (20 Planks + 12 Bar)
    if matches!(
        rest,
        "MAIN_FIRESTAFF"
            | "MAIN_FIRESTAFF_KEEPER"
            | "2H_FIRESTAFF"
            | "2H_INFERNOSTAFF"
            | "2H_FIRESTAFF_HELL"
            | "2H_INFERNOSTAFF_MORGANA"
            | "2H_FIRE_RINGPAIR_AVALON"
            | "MAIN_FROSTSTAFF"
            | "MAIN_FROSTSTAFF_KEEPER"
            | "MAIN_FROSTSTAFF_AVALON"
            | "2H_FROSTSTAFF"
            | "2H_GLACIALSTAFF"
            | "2H_ICEGAUNTLETS_HELL"
            | "2H_ICECRYSTAL_UNDEAD"
            | "2H_FROSTSTAFF_CRYSTAL"
            | "MAIN_ARCANESTAFF"
            | "MAIN_ARCANESTAFF_UNDEAD"
            | "2H_ARCANESTAFF"
            | "2H_ENIGMATICSTAFF"
            | "2H_ARCANESTAFF_HELL"
            | "2H_ENIGMATICORB_MORGANA"
            | "2H_ARCANE_RINGPAIR_AVALON"
            | "MAIN_CURSEDSTAFF"
            | "MAIN_CURSEDSTAFF_UNDEAD"
            | "MAIN_CURSEDSTAFF_AVALON"
            | "2H_CURSEDSTAFF"
            | "2H_DEMONICSTAFF"
            | "2H_SKULLORB_HELL"
            | "2H_CURSEDSTAFF_MORGANA"
    ) {
        return Some(if is_2h {
            vec![("PLANKS", 20), ("METALBAR", 12)]
        } else {
            vec![("PLANKS", 16), ("METALBAR", 8)]
        });
    }

    None
}

/// Collects the deduplicated list of item IDs (finished item + all recipe materials)
/// to fetch in a single batched AODP request.
pub fn collect_recipe_price_batch_ids(recipe: &CraftingRecipe) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut ids = Vec::with_capacity(recipe.materials.len() + 1);
    if seen.insert(recipe.item_id.clone()) {
        ids.push(recipe.item_id.clone());
    }
    for mat in &recipe.materials {
        if seen.insert(mat.item_id.clone()) {
            ids.push(mat.item_id.clone());
        }
    }
    ids
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_verified_carving_sword_and_faction_cape_recipes_with_correct_city_bonuses() {
        let catalog = ItemCatalog::default();
        let recipes = RecipeCatalog::new_in_memory();

        // T8.1 Carving Sword: 20 T8.1 Metal Bars + 12 T8.1 Leather + 1 T8 Artifact (non-returnable), bonus Lymhurst
        let carving = recipes
            .get_recipe(&catalog, "T8_2H_CLEAVER_HELL", Some(1))
            .expect("carving sword recipe");
        assert_eq!(carving.item_id, "T8_2H_CLEAVER_HELL@1");
        assert_eq!(carving.bonus_city.as_deref(), Some("Lymhurst"));
        assert_eq!(carving.bonus_pct, 15);
        assert_eq!(carving.materials.len(), 3);
        assert_eq!(carving.materials[0].item_id, "T8_METALBAR_LEVEL1@1");
        assert_eq!(carving.materials[0].quantity, 20);
        assert!(carving.materials[0].returnable);
        assert_eq!(carving.materials[1].item_id, "T8_LEATHER_LEVEL1@1");
        assert_eq!(carving.materials[1].quantity, 12);
        assert!(carving.materials[1].returnable);
        assert_eq!(carving.materials[2].item_id, "T8_ARTEFACT_2H_CLEAVER_HELL");
        assert_eq!(carving.materials[2].quantity, 1);
        assert!(!carving.materials[2].returnable);

        // T6 Martlock Cape: 1 Plain Cape + 1 Crest + 3 Rockhearts (all non-returnable), bonus Brecilien
        let cape = recipes
            .get_recipe(&catalog, "T6_CAPEITEM_FW_MARTLOCK", Some(0))
            .expect("martlock cape recipe");
        assert_eq!(cape.bonus_city.as_deref(), Some("Brecilien"));
        assert_eq!(cape.materials.len(), 3);
        assert!(cape.materials.iter().all(|m| !m.returnable));
        assert_eq!(cape.materials[2].item_id, "T1_FACTION_HIGHLAND_TOKEN_1");
        assert_eq!(cape.materials[2].quantity, 3);

        // Uncraftable raw ore returns None (never fabricates fake recipes)
        assert!(recipes.get_recipe(&catalog, "T8_ORE", Some(0)).is_none());
        assert!(recipes
            .get_recipe(&catalog, "T8_MOUNT_MAMMOTH_TRANSPORT", Some(0))
            .is_none());
    }

    #[test]
    fn computes_exact_albion_rrr_station_fee_tax_profit_roi_and_silver_per_focus() {
        // City bonus active (+15%) + base (18%) + focus (+59%) = 92% production bonus -> RRR = 92 / 192 = 47.916667%
        let (bonus_pct, active) =
            compute_production_bonus_pct("Lymhurst", Some("Lymhurst"), 15, true);
        assert!(active);
        assert!((bonus_pct - 92.0).abs() < 0.001);
        let rrr = rrr_pct_from_production_bonus(bonus_pct);
        assert!((rrr - 47.9166667).abs() < 0.01);

        // Non-bonus city without focus: 18 / 118 = 15.2542%
        let (non_bonus, active_nb) =
            compute_production_bonus_pct("Martlock", Some("Lymhurst"), 15, false);
        assert!(!active_nb);
        assert!((rrr_pct_from_production_bonus(non_bonus) - 15.2542).abs() < 0.01);

        // Profit calculation with returnable refined materials + non-returnable artifact
        let base_input = CraftingProfitInput {
            crafts: 10,
            amount_crafted: 1,
            item_value: 2048,
            base_focus_cost: 500,
            focus_per_craft_override: None,
            recipe_silver_cost: 0,
            crafting_city: "Lymhurst".to_string(),
            bonus_city: Some("Lymhurst".to_string()),
            bonus_pct: 15,
            use_focus: false,
            rrr_override_pct: None,
            station_fee_per_100: 500.0,
            sell_unit_price_silver: 400_000,
            premium_tax: true,
            include_setup_fee: true,
            daily_bonus_pct: 0,
            ho_power_level: 1,
            ho_zone_quality: 1,
            ho_biome: None,
            total_fce: 0,
            island: false,
            comparison_prices: vec![],
            journal: None,
            materials: vec![
                CraftingMaterialInput {
                    item_id: "T6_METALBAR".to_string(),
                    quantity: 20,
                    returnable: true,
                    unit_price_silver: 4_000,
                },
                CraftingMaterialInput {
                    item_id: "T6_LEATHER".to_string(),
                    quantity: 12,
                    returnable: true,
                    unit_price_silver: 3_500,
                },
                CraftingMaterialInput {
                    item_id: "T6_ARTEFACT_2H_CLEAVER_HELL".to_string(),
                    quantity: 1,
                    returnable: false,
                    unit_price_silver: 180_000,
                },
            ],
        };
        let report_no_focus = calculate_crafting_profit(&base_input);
        let mut focus_input = base_input;
        focus_input.use_focus = true;
        let report = calculate_crafting_profit(&focus_input);

        assert_eq!(report.total_output_units, 10);
        assert!(report.city_bonus_active);
        assert!(report.has_returnable_materials);
        // Artifact (non-returnable) must keep exact effective_qty == 10.0 (no RRR reduction!)
        assert!((report.materials[2].effective_qty - 10.0).abs() < 0.0001);
        assert_eq!(report.materials[2].subtotal_silver, 1_800_000);
        // Returnable materials get 47.9167% RRR -> effective_qty = 200 * (100/192) = 104.1667
        assert!((report.materials[0].effective_qty - (200.0 * 100.0 / 192.0)).abs() < 0.01);
        // Station fee: 2048 * 0.1125 * (500/100) * 10 = 11520
        assert_eq!(report.station_fee_silver, 11_520);
        // Gross revenue = 4,000,000; tax 4% + setup 2.5% = 6.5% = 260,000 -> net revenue = 3,740,000
        assert_eq!(report.gross_revenue_silver, 4_000_000);
        assert_eq!(report.tax_and_setup_silver, 260_000);
        assert_eq!(report.net_revenue_silver, 3_740_000);
        assert_eq!(
            report.net_profit,
            report.net_revenue_silver - report.total_cost_silver
        );
        assert!(report.net_profit > 0);
        assert!(report.roi_percent > 0.0);
        assert_eq!(report.total_focus_used, 5_000);
        // Authentic Silver per Focus = (Net Profit with Focus - Net Profit without Focus) / Total Focus Spent
        let expected_focus_gain = report.net_profit - report_no_focus.net_profit;
        assert_eq!(report.focus_profit_gain_silver, expected_focus_gain);
        let spf = report.silver_per_focus.expect("silver per focus");
        assert!((spf - (expected_focus_gain as f64 / 5_000.0)).abs() < 0.01);
    }

    #[test]
    fn handles_hideout_daily_bonus_and_non_returnable_royal_recipes() {
        // 1) Black Zone Hideout Lv 9 + Q6 + Matching Biome (Lymhurst):
        //    26% generalist + 30% power specialist + 26% Q6 quality = 82% -> RRR = 82/182 = 45.0549%
        let (ho_lv9_q6, ho_active) = compute_location_production_bonus_pct(
            HIDEOUT_LOCATION_ID,
            Some("Lymhurst"),
            15,
            0,
            9,
            6,
            Some("Lymhurst"),
            false,
        );
        assert!(ho_active);
        assert!((ho_lv9_q6 - 82.0).abs() < 0.001);
        assert!((rrr_pct_from_production_bonus(ho_lv9_q6) - 45.0549).abs() < 0.01);

        // With Focus (+59%) + Daily Bonus (+20%): 82 + 20 + 59 = 161% -> RRR = 161/261 = 61.6858%
        let (ho_max_focus, _) = compute_location_production_bonus_pct(
            HIDEOUT_LOCATION_ID,
            Some("Lymhurst"),
            15,
            20,
            9,
            6,
            Some("Lymhurst"),
            true,
        );
        assert!((ho_max_focus - 161.0).abs() < 0.001);
        assert!((rrr_pct_from_production_bonus(ho_max_focus) - 61.6858).abs() < 0.01);

        // Non-matching HO biome gets only generalist bonus (Lv 9 -> 26%, Q6 does NOT apply)
        let (ho_mismatch, ho_mismatch_active) = compute_location_production_bonus_pct(
            HIDEOUT_LOCATION_ID,
            Some("Lymhurst"),
            15,
            0,
            9,
            6,
            Some("Thetford"),
            false,
        );
        assert!(!ho_mismatch_active);
        assert!((ho_mismatch - 26.0).abs() < 0.001);

        // Custom Albion event daily bonus (+15%, +30%, clamped at max 50%) -> RRR = Bonus / (100 + Bonus)
        let (custom_15, _) = compute_location_production_bonus_pct(
            "Lymhurst",
            Some("Lymhurst"),
            15,
            15,
            1,
            1,
            None,
            false,
        );
        // 18 base + 15 specialty + 15 custom daily = 48% -> RRR = 48 / 148 = 32.4324%
        assert!((custom_15 - 48.0).abs() < 0.001);
        assert!((rrr_pct_from_production_bonus(custom_15) - (48.0 / 148.0 * 100.0)).abs() < 0.001);

        let (custom_clamped, _) = compute_location_production_bonus_pct(
            "Lymhurst",
            Some("Lymhurst"),
            15,
            75,
            1,
            1,
            None,
            false,
        );
        // 18 base + 15 specialty + 50 max clamped = 83% -> RRR = 83 / 183 = 45.3552%
        assert!((custom_clamped - 83.0).abs() < 0.001);
        assert!(
            (rrr_pct_from_production_bonus(custom_clamped) - (83.0 / 183.0 * 100.0)).abs() < 0.001
        );

        // 2) Royal armor upgrade recipe (base equipment item + Royal Sigil -> ALL non-returnable!)
        assert!(is_non_returnable_material_id("T5_HEAD_CLOTH_SET1"));
        assert!(is_non_returnable_material_id("QUESTITEM_TOKEN_ROYAL_T5"));
        let royal_report = calculate_crafting_profit(&CraftingProfitInput {
            crafts: 5,
            amount_crafted: 1,
            item_value: 256,
            base_focus_cost: 254,
            focus_per_craft_override: None,
            recipe_silver_cost: 0,
            crafting_city: "Thetford".to_string(),
            bonus_city: Some("Thetford".to_string()),
            bonus_pct: 15,
            use_focus: true,
            rrr_override_pct: None,
            station_fee_per_100: 400.0,
            sell_unit_price_silver: 120_000,
            premium_tax: true,
            include_setup_fee: true,
            daily_bonus_pct: 10,
            ho_power_level: 1,
            ho_zone_quality: 1,
            ho_biome: None,
            total_fce: 0,
            island: false,
            comparison_prices: vec![],
            journal: None,
            materials: vec![
                CraftingMaterialInput {
                    item_id: "T5_HEAD_CLOTH_SET1".to_string(),
                    quantity: 1,
                    returnable: false,
                    unit_price_silver: 10_000,
                },
                CraftingMaterialInput {
                    item_id: "QUESTITEM_TOKEN_ROYAL_T5".to_string(),
                    quantity: 4,
                    returnable: false,
                    unit_price_silver: 15_000,
                },
            ],
        });
        assert!(!royal_report.has_returnable_materials);
        assert!((royal_report.effective_rrr_pct - 0.0).abs() < 0.0001);
        assert_eq!(royal_report.total_focus_used, 0);
        assert_eq!(royal_report.focus_profit_gain_silver, 0);
        assert!(royal_report.silver_per_focus.is_none());
    }

    #[test]
    fn parses_official_ao_bin_dumps_items_json_with_enchantments_and_maxreturnamount() {
        let sample = r#"{
          "items": {
            "weapon": [
              {
                "@uniquename": "T6_2H_CLEAVER_HELL",
                "@itemvalue": "2048",
                "craftingrequirements": {
                  "@silver": "0",
                  "@craftingfocus": "444",
                  "craftresource": [
                    { "@uniquename": "T6_METALBAR", "@count": "20" },
                    { "@uniquename": "T6_LEATHER", "@count": "12" },
                    { "@uniquename": "T6_ARTEFACT_2H_CLEAVER_HELL", "@count": "1", "@maxreturnamount": "0" }
                  ]
                },
                "enchantments": {
                  "enchantment": [
                    {
                      "@enchantmentlevel": "2",
                      "@itemvalue": "8192",
                      "craftingrequirements": {
                        "@craftingfocus": "1360",
                        "craftresource": [
                          { "@uniquename": "T6_METALBAR_LEVEL2@2", "@count": "20" },
                          { "@uniquename": "T6_LEATHER_LEVEL2@2", "@count": "12" },
                          { "@uniquename": "T6_ARTEFACT_2H_CLEAVER_HELL", "@count": "1", "@maxreturnamount": "0" }
                        ]
                      }
                    }
                  ]
                }
              }
            ],
            "consumableitem": {
              "@uniquename": "T8_MEAL_STEW",
              "@itemvalue": "256",
              "craftingrequirements": {
                "@amountcrafted": "10",
                "@craftingfocus": "235",
                "craftresource": [
                  { "@uniquename": "T8_MEAT", "@count": "72" },
                  { "@uniquename": "T8_PUMPKIN", "@count": "36" },
                  { "@uniquename": "T4_BREAD", "@count": "36" }
                ]
              }
            }
          }
        }"#;

        let parsed = parse_ao_bin_recipes_json(sample).expect("parse ao-bin items.json");
        let base = parsed.get("T6_2H_CLEAVER_HELL").expect("base carving");
        assert_eq!(base.val, 2048);
        assert_eq!(base.foc, 444);
        assert_eq!(base.mats.len(), 3);
        assert!(base.mats[0].ret);
        assert!(!base.mats[2].ret);

        let ench2 = parsed
            .get("T6_2H_CLEAVER_HELL@2")
            .expect("enchanted carving @2");
        assert_eq!(ench2.val, 8192);
        assert_eq!(ench2.foc, 1360);
        assert_eq!(ench2.mats[0].id, "T6_METALBAR_LEVEL2@2");

        let stew = parsed.get("T8_MEAL_STEW").expect("beef stew");
        assert_eq!(stew.amt, 10);
        assert_eq!(stew.mats.len(), 3);
        assert_eq!(stew.mats[0].qty, 72);
    }

    #[test]
    fn preserves_enchanted_food_potion_secondary_ingredients_and_multi_output_math() {
        let sample = r#"{
          "items": {
            "consumableitem": [
              {
                "@uniquename": "T8_MEAL_STEW",
                "@itemvalue": "256",
                "@amountcrafted": "10",
                "craftingrequirements": {
                  "@craftingfocus": "235",
                  "craftresource": [
                    { "@uniquename": "T8_MEAT", "@count": "72" },
                    { "@uniquename": "T8_PUMPKIN", "@count": "36" },
                    { "@uniquename": "T4_BREAD", "@count": "36" }
                  ]
                },
                "enchantments": {
                  "enchantment": [
                    {
                      "@enchantmentlevel": "1",
                      "craftingrequirements": {
                        "@craftingfocus": "411",
                        "craftresource": [
                          { "@uniquename": "T8_MEAT", "@count": "72" },
                          { "@uniquename": "T8_PUMPKIN", "@count": "36" },
                          { "@uniquename": "T4_BREAD", "@count": "36" },
                          { "@uniquename": "T1_FISHSAUCE_LEVEL1", "@count": "90", "@maxreturnamount": "0" }
                        ]
                      }
                    }
                  ]
                }
              },
              {
                "@uniquename": "T6_POTION_HEAL",
                "@itemvalue": "128",
                "craftingrequirements": {
                  "@amountcrafted": "5",
                  "@craftingfocus": "190",
                  "craftresource": [
                    { "@uniquename": "T6_FOXGLOVE", "@count": "72" },
                    { "@uniquename": "T5_EGG", "@count": "18" },
                    { "@uniquename": "T6_ALCOHOL", "@count": "18" }
                  ]
                },
                "enchantments": {
                  "enchantment": [
                    {
                      "@enchantmentlevel": "2",
                      "craftingrequirements": {
                        "@craftingfocus": "580",
                        "craftresource": [
                          { "@uniquename": "T6_FOXGLOVE", "@count": "72" },
                          { "@uniquename": "T5_EGG", "@count": "18" },
                          { "@uniquename": "T6_ALCOHOL", "@count": "18" },
                          { "@uniquename": "T1_ALCHEMY_EXTRACT_LEVEL2", "@count": "45", "@maxreturnamount": "0" }
                        ]
                      }
                    }
                  ]
                }
              }
            ]
          }
        }"#;

        let parsed = parse_ao_bin_recipes_json(sample).expect("parse multi-output food & potion");
        let stew1 = parsed.get("T8_MEAL_STEW@1").expect("T8.1 beef stew");
        assert_eq!(stew1.amt, 10);
        assert!(stew1
            .mats
            .iter()
            .any(|m| m.id == "T1_FISHSAUCE_LEVEL1" && m.qty == 90 && !m.ret));

        let pot2 = parsed.get("T6_POTION_HEAL@2").expect("T6.2 healing potion");
        assert_eq!(pot2.amt, 5);
        assert!(pot2
            .mats
            .iter()
            .any(|m| m.id == "T1_ALCHEMY_EXTRACT_LEVEL2" && m.qty == 45 && !m.ret));

        // Verify embedded resolution + batched AODP ID collection preserve exact _LEVEL1..3 IDs
        let catalog = ItemCatalog::default();
        let recipes = RecipeCatalog::new_in_memory();
        let resolved_stew = recipes
            .get_recipe(&catalog, "T8_MEAL_STEW", Some(1))
            .expect("embedded T8.1 stew");
        assert_eq!(resolved_stew.amount_crafted, 10);
        let stew_batch = collect_recipe_price_batch_ids(&resolved_stew);
        assert!(stew_batch.contains(&"T1_FISHSAUCE_LEVEL1".to_string()));
        assert_eq!(sanitize_market_item_id("T1_FISHSAUCE_LEVEL1"), "T1_FISHSAUCE_LEVEL1");
        assert_eq!(sanitize_market_item_id("T1_FISHSAUCE_LEVEL3"), "T1_FISHSAUCE_LEVEL3");
        assert_eq!(
            sanitize_market_item_id("T1_ALCHEMY_EXTRACT_LEVEL2"),
            "T1_ALCHEMY_EXTRACT_LEVEL2"
        );

        let resolved_potion = recipes
            .get_recipe(&catalog, "T6_POTION_HEAL", Some(2))
            .expect("embedded T6.2 healing potion");
        assert_eq!(resolved_potion.amount_crafted, 5);
        let pot_batch = collect_recipe_price_batch_ids(&resolved_potion);
        assert!(pot_batch.contains(&"T1_ALCHEMY_EXTRACT_LEVEL2".to_string()));

        // Multi-output profit math: 4 crafts of 10× stew = 40 output units, fish sauce non-returnable
        let report = calculate_crafting_profit(&CraftingProfitInput {
            crafts: 4,
            amount_crafted: resolved_stew.amount_crafted,
            item_value: resolved_stew.item_value,
            base_focus_cost: resolved_stew.base_focus_cost,
            focus_per_craft_override: None,
            recipe_silver_cost: 0,
            crafting_city: "Caerleon".to_string(),
            bonus_city: resolved_stew.bonus_city.clone(),
            bonus_pct: resolved_stew.bonus_pct,
            use_focus: false,
            rrr_override_pct: Some(25.0),
            station_fee_per_100: 400.0,
            sell_unit_price_silver: 15_000,
            premium_tax: true,
            include_setup_fee: true,
            daily_bonus_pct: 0,
            ho_power_level: 1,
            ho_zone_quality: 1,
            ho_biome: None,
            total_fce: 0,
            island: false,
            comparison_prices: vec![],
            journal: None,
            materials: vec![
                CraftingMaterialInput {
                    item_id: "T8_MEAT".to_string(),
                    quantity: 72,
                    returnable: true,
                    unit_price_silver: 400,
                },
                CraftingMaterialInput {
                    item_id: "T1_FISHSAUCE_LEVEL1".to_string(),
                    quantity: 90,
                    returnable: false,
                    unit_price_silver: 700,
                },
            ],
        });

        assert_eq!(report.crafts, 4);
        assert_eq!(report.total_output_units, 40);
        // Gross revenue = 40 units * 15,000 = 600,000
        assert_eq!(report.gross_revenue_silver, 600_000);
        // Fish sauce is non-returnable: effective_qty must be exactly 360 (4 * 90), NOT reduced by 25% RRR
        assert!((report.materials[1].effective_qty - 360.0).abs() < 0.001);
        assert_eq!(report.materials[1].subtotal_silver, 252_000);
        // Meat is returnable: 4 * 72 = 288 -> 288 * 0.75 = 216
        assert!((report.materials[0].effective_qty - 216.0).abs() < 0.001);
        assert_eq!(report.materials[0].subtotal_silver, 86_400);
    }
    fn craft() -> CraftingProfitInput {
        CraftingProfitInput {
            crafts: 3,
            amount_crafted: 2,
            base_focus_cost: 501,
            item_value: 6,
            station_fee_per_100: 100.0,
            sell_unit_price_silver: 10_000,
            crafting_city: "Lymhurst".into(),
            bonus_city: Some("Lymhurst".into()),
            bonus_pct: 15,
            materials: vec![CraftingMaterialInput {
                item_id: "T4_LEATHER".into(),
                quantity: 5,
                returnable: true,
                unit_price_silver: 1000,
            }],
            ..Default::default()
        }
    }

    #[test]
    fn focus_and_station_round_each_craft_before_scaling() {
        let mut input = craft();
        input.use_focus = true;
        for (fce, cost) in [(0, 501), (5_000, 354), (10_000, 251), (20_000, 125)] {
            input.total_fce = fce;
            let report = calculate_crafting_profit(&input);
            assert_eq!(report.station_fee_silver, 3);
            assert_eq!(report.total_focus_used, 3 * cost);
            assert_eq!(report.focus_per_craft, cost);
        }
        input.focus_per_craft_override = Some(42);
        assert_eq!(calculate_crafting_profit(&input).total_focus_used, 126);
    }

    #[test]
    fn premium_and_order_fees_and_minimum_break_even_are_consistent() {
        for (premium, order, fees) in [
            (true, true, 3900),
            (true, false, 2400),
            (false, true, 6300),
            (false, false, 4800),
        ] {
            let mut input = craft();
            input.premium_tax = premium;
            input.include_setup_fee = order;
            input.comparison_prices = vec![10_000];
            let report = calculate_crafting_profit(&input);
            assert_eq!(report.tax_and_setup_silver, fees);
            assert_eq!(report.comparison_profits, vec![report.net_profit]);
            input.sell_unit_price_silver = report.break_even_sell_price;
            assert!(calculate_crafting_profit(&input).net_profit >= 0);
            input.sell_unit_price_silver -= 1;
            assert!(calculate_crafting_profit(&input).net_profit < 0);
        }
    }

    #[test]
    fn completed_journals_credit_only_the_margin_at_each_tier() {
        let mut input = craft();
        let base = calculate_crafting_profit(&input);
        for (tier, threshold) in [(4, 3600), (5, 7200), (6, 14400), (7, 28380), (8, 58590)] {
            input.journal = Some(JournalInput {
                tier,
                fame_per_craft: threshold - 1,
                empty_price: 400,
                filled_price: 1200,
            });
            let r = calculate_crafting_profit(&input);
            assert_eq!(r.journal_fame_threshold, threshold);
            assert_eq!(r.journal_yield, 2);
            assert_eq!(r.journal_remaining_fame, threshold - 3);
            assert_eq!(r.journal_profit, 1600);
            assert_eq!(r.net_profit, base.net_profit + 1600);
            assert!(r.break_even_sell_price < base.break_even_sell_price);
        }
        input.journal.as_mut().unwrap().filled_price = 100;
        assert_eq!(calculate_crafting_profit(&input).journal_profit, -600);
    }

    #[test]
    fn island_retains_specialty_and_hideout_uses_non_linear_power_table() {
        let mut input = craft();
        input.island = true;
        input.daily_bonus_pct = 10;
        let r = calculate_crafting_profit(&input);
        assert_eq!(r.total_production_bonus_pct, 25.0);
        assert_eq!(r.effective_rrr_pct, 20.0);
        input.crafting_city = "Hideout".into();
        input.ho_power_level = 5;
        input.ho_zone_quality = 3;
        input.ho_biome = Some("Lymhurst".into());
        input.daily_bonus_pct = 20;
        input.use_focus = true;
        let r = calculate_crafting_profit(&input);
        assert_eq!(
            r.total_production_bonus_pct,
            18.0 + 15.0 + 11.0 + 20.0 + 59.0
        );
        assert!((r.effective_rrr_pct - (1.0 - 1.0 / 2.23) * 100.0).abs() < 1e-10);
    }
}
