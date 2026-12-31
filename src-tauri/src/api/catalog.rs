use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::RwLock;
use std::time::Duration;

use chrono::Utc;
use reqwest::Client;
use serde::{Deserialize, Serialize};

use crate::economy::chest_parser::normalize_key;

pub const AO_ITEMS_URL: &str =
    "https://raw.githubusercontent.com/ao-data/ao-bin-dumps/master/formatted/items.json";
pub const AO_WORLD_URL: &str =
    "https://raw.githubusercontent.com/ao-data/ao-bin-dumps/master/formatted/world.json";
const CATALOG_CACHE_FILENAME: &str = "item_catalog_v1.json";
const ITEM_INDEX_CACHE_FILENAME: &str = "item_index_map_v1.json";
const WORLD_ZONES_CACHE_FILENAME: &str = "world_zones_v1.json";
const CATALOG_CACHE_VERSION: u32 = 1;
const CATALOG_TTL_SECS: i64 = 7 * 24 * 60 * 60;

fn default_supports_quality() -> bool {
    true
}

fn default_supports_enchantment() -> bool {
    true
}

fn default_max_enchantment() -> u8 {
    4
}

fn default_browse_limit() -> usize {
    32
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CatalogItem {
    pub item_id: String,
    pub name_en: String,
    pub name_es: String,
    pub category: String,
    pub tier: u8,
    #[serde(default = "default_supports_quality")]
    pub supports_quality: bool,
    #[serde(default = "default_supports_enchantment")]
    pub supports_enchantment: bool,
    #[serde(default = "default_max_enchantment")]
    pub max_enchantment: u8,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CatalogBrowseRequest {
    pub branch: String,
    #[serde(default)]
    pub sub_filter: Option<String>,
    #[serde(default)]
    pub slot_filter: Option<String>,
    #[serde(default)]
    pub tier: Option<u8>,
    #[serde(default)]
    pub offset: usize,
    #[serde(default = "default_browse_limit")]
    pub limit: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct CatalogBrowseResponse {
    pub items: Vec<CatalogItem>,
    pub total: usize,
    pub has_more: bool,
    pub supports_enchantment: bool,
    pub max_enchantment: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CatalogSource {
    Live,
    Cached,
    Fallback,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CatalogStatus {
    pub total_items: usize,
    pub source: CatalogSource,
    pub updated_at: Option<i64>,
    pub warning: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
struct CachedCatalogFile {
    version: u32,
    updated_at: i64,
    items: Vec<CatalogItem>,
}

#[derive(Debug, Deserialize)]
struct RawLocalizedNames {
    #[serde(rename = "EN-US")]
    en_us: Option<String>,
    #[serde(rename = "ES-ES")]
    es_es: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RawAoItem {
    #[serde(rename = "Index", default, deserialize_with = "deserialize_optional_i32")]
    index: Option<i32>,
    #[serde(rename = "UniqueName")]
    unique_name: Option<String>,
    #[serde(rename = "LocalizedNames")]
    localized_names: Option<RawLocalizedNames>,
}

#[derive(Debug, Deserialize)]
struct RawAoWorldCluster {
    #[serde(rename = "Index", default, deserialize_with = "deserialize_optional_string")]
    index: Option<String>,
    #[serde(rename = "UniqueName", default)]
    unique_name: Option<String>,
    #[serde(rename = "DisplayString", default)]
    display_string: Option<String>,
    #[serde(rename = "Tier", alias = "tier", alias = "@tier", default, deserialize_with = "deserialize_optional_string")]
    tier: Option<String>,
}

// String entries keep pre-tier world caches readable.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub enum WorldZone {
    Name(String),
    Tiered { name: String, tier: u8 },
}

impl WorldZone {
    pub fn name(&self) -> &str {
        match self {
            Self::Name(name) | Self::Tiered { name, .. } => name,
        }
    }
}

fn cluster_tier(token: &str) -> Option<u8> {
    token.split(['_', '@', '-']).find_map(|part| match part.as_bytes() {
        [b'T' | b't', n @ b'1'..=b'8'] => Some(n - b'0'),
        _ => None,
    })
}

fn deserialize_optional_string<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let opt = Option::<serde_json::Value>::deserialize(deserializer)?;
    let Some(val) = opt else {
        return Ok(None);
    };
    match val {
        serde_json::Value::String(s) => Ok(Some(s)),
        serde_json::Value::Number(n) => Ok(Some(n.to_string())),
        _ => Ok(None),
    }
}

fn deserialize_optional_i32<'de, D>(deserializer: D) -> Result<Option<i32>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let opt = Option::<serde_json::Value>::deserialize(deserializer)?;
    let Some(val) = opt else {
        return Ok(None);
    };
    match val {
        serde_json::Value::Number(n) => Ok(n.as_i64().and_then(|v| i32::try_from(v).ok())),
        serde_json::Value::String(s) => Ok(s.trim().parse::<i32>().ok()),
        _ => Ok(None),
    }
}

struct IndexedCatalogItem {
    item: CatalogItem,
    norm_id: String,
    norm_en: String,
    norm_es: String,
    norm_cat: String,
}

struct CatalogInner {
    entries: Vec<IndexedCatalogItem>,
    by_id: HashMap<String, usize>,
    by_name: HashMap<String, Option<usize>>,
    by_index: HashMap<i32, String>,
    world_zones: HashMap<String, WorldZone>,
    source: CatalogSource,
    updated_at: Option<i64>,
}

impl CatalogInner {
    fn from_items(
        items: Vec<CatalogItem>,
        by_index: HashMap<i32, String>,
        world_zones: HashMap<String, WorldZone>,
        source: CatalogSource,
        updated_at: Option<i64>,
    ) -> Self {
        // Collect clean base IDs (no @e and no _LEVELn) so we can deduplicate
        // redundant enchantment/level variants even when loading an older disk cache.
        let mut base_ids: HashSet<String> = HashSet::with_capacity(items.len());
        for item in &items {
            let key = item.item_id.trim().to_ascii_uppercase();
            if !key.is_empty()
                && !key.contains('@')
                && strip_resource_level_suffix(&key).is_none()
                && is_tradable_catalog_item(&key, &item.name_en, &item.name_es)
            {
                base_ids.insert(key);
            }
        }

        let mut by_id = HashMap::with_capacity(items.len());
        let mut by_name = HashMap::new();
        let mut entries = Vec::with_capacity(items.len());
        for mut item in items {
            let key = item.item_id.trim().to_ascii_uppercase();
            if key.is_empty()
                || by_id.contains_key(&key)
                || !is_tradable_catalog_item(&key, &item.name_en, &item.name_es)
            {
                continue;
            }
            if is_redundant_enchanted_variant(&key, &base_ids) {
                continue;
            }
            item.item_id = key.clone();
            if let Some((sigil_en, sigil_es)) = royal_sigil_display_names(&key) {
                item.name_en = sigil_en.to_string();
                item.name_es = sigil_es.to_string();
                item.tier = parse_tier_from_item_id(&key);
            }
            item.category = infer_category(&key).to_string();
            item.supports_quality = item_supports_quality(&key);
            let rule_max_ench = item_max_enchantment(&key);
            let resolved_max = if rule_max_ench == 0 {
                0
            } else if item.max_enchantment <= 4 && item.max_enchantment < rule_max_ench {
                item.max_enchantment
            } else {
                rule_max_ench
            };
            item.max_enchantment = resolved_max;
            item.supports_enchantment = resolved_max > 0;
            let idx = entries.len();
            let norm_id = normalize_key(&item.item_id);
            let norm_en = normalize_key(&item.name_en);
            let norm_es = normalize_key(&item.name_es);
            let norm_cat = normalize_key(&item.category);
            by_id.insert(key, idx);
            for name in [&norm_es, &norm_en] {
                if !name.is_empty() {
                    by_name.entry(name.clone()).and_modify(|previous| {
                        if *previous != Some(idx) { *previous = None; }
                    }).or_insert(Some(idx));
                }
            }
            entries.push(IndexedCatalogItem {
                item,
                norm_id,
                norm_en,
                norm_es,
                norm_cat,
            });
        }
        Self {
            entries,
            by_id,
            by_name,
            by_index,
            world_zones,
            source,
            updated_at,
        }
    }
}

pub struct ItemCatalog {
    cache_path: Option<PathBuf>,
    index_cache_path: Option<PathBuf>,
    world_zones_cache_path: Option<PathBuf>,
    http: Client,
    inner: RwLock<CatalogInner>,
}

impl Default for ItemCatalog {
    fn default() -> Self {
        Self::new_in_memory(bundled_fallback_catalog(), CatalogSource::Fallback)
    }
}

impl ItemCatalog {
    pub fn open(app_data_dir: &Path) -> Self {
        let cache_path = app_data_dir.join(CATALOG_CACHE_FILENAME);
        let index_cache_path = app_data_dir.join(ITEM_INDEX_CACHE_FILENAME);
        let world_zones_cache_path = app_data_dir.join(WORLD_ZONES_CACHE_FILENAME);
        let http = Client::builder()
            .default_headers(super::http::json_headers())
            .user_agent(concat!(
                "Endurance/",
                env!("CARGO_PKG_VERSION"),
                " (+https://github.com/giomarhuacho150/Endurance)"
            ))
            .timeout(Duration::from_secs(25))
            .build()
            .unwrap_or_else(|_| Client::new());

        let by_index = load_index_cache_file(&index_cache_path)
            .filter(|m| !m.is_empty())
            .unwrap_or_else(bundled_fallback_item_indices);

        let mut world_zones = bundled_fallback_world_zones();
        if let Some(cached_zones) = load_world_zones_cache_file(&world_zones_cache_path) {
            world_zones.extend(cached_zones);
        }

        let inner = match load_cache_file(&cache_path) {
            Some((items, updated_at)) if !items.is_empty() => CatalogInner::from_items(
                items,
                by_index,
                world_zones,
                CatalogSource::Cached,
                Some(updated_at),
            ),
            _ => CatalogInner::from_items(
                bundled_fallback_catalog(),
                by_index,
                world_zones,
                CatalogSource::Fallback,
                None,
            ),
        };

        Self {
            cache_path: Some(cache_path),
            index_cache_path: Some(index_cache_path),
            world_zones_cache_path: Some(world_zones_cache_path),
            http,
            inner: RwLock::new(inner),
        }
    }

    pub fn new_in_memory(items: Vec<CatalogItem>, source: CatalogSource) -> Self {
        let http = Client::builder()
            .default_headers(super::http::json_headers())
            .user_agent(concat!("Endurance/", env!("CARGO_PKG_VERSION")))
            .timeout(Duration::from_secs(25))
            .build()
            .unwrap_or_else(|_| Client::new());
        Self {
            cache_path: None,
            index_cache_path: None,
            world_zones_cache_path: None,
            http,
            inner: RwLock::new(CatalogInner::from_items(
                items,
                bundled_fallback_item_indices(),
                bundled_fallback_world_zones(),
                source,
                None,
            )),
        }
    }

    /// Creates an in-memory catalog with an explicit numeric Albion item-index map (used in tests).
    pub fn with_item_indices(
        items: Vec<CatalogItem>,
        by_index: HashMap<i32, String>,
        source: CatalogSource,
    ) -> Self {
        let http = Client::builder()
            .default_headers(super::http::json_headers())
            .user_agent(concat!("Endurance/", env!("CARGO_PKG_VERSION")))
            .timeout(Duration::from_secs(25))
            .build()
            .unwrap_or_else(|_| Client::new());
        Self {
            cache_path: None,
            index_cache_path: None,
            world_zones_cache_path: None,
            http,
            inner: RwLock::new(CatalogInner::from_items(
                items,
                by_index,
                bundled_fallback_world_zones(),
                source,
                None,
            )),
        }
    }

    /// Resolves an Albion world cluster index (e.g. `"4314"` -> `"Avalanche Ravine"`)
    /// from the synced `world.json` table or bundled fallback map.
    pub fn resolve_cluster_name(&self, cluster_id: &str) -> Option<String> {
        let key = cluster_id.trim();
        if key.is_empty() {
            return None;
        }
        let guard = self
            .inner
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard
            .world_zones
            .get(key)
            .or_else(|| guard.world_zones.get(&key.to_ascii_uppercase()))
            .map(|zone| zone.name().to_owned())
    }

    pub fn resolve_cluster_tier(&self, id: &str) -> Option<u8> {
        let guard = self.inner.read().unwrap_or_else(|e| e.into_inner());
        match guard.world_zones.get(&id.trim().to_ascii_uppercase()) {
            Some(WorldZone::Tiered { tier, .. }) if (1..=8).contains(tier) => Some(*tier),
            _ => cluster_tier(id),
        }
    }

    /// Resolves a numeric Albion item index (as sent over live game network packets) to its UniqueName.
    pub fn resolve_by_numeric_id(&self, index: i32) -> Option<String> {
        let guard = self
            .inner
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.by_index.get(&index).cloned()
    }

    pub fn status(&self, warning: Option<String>) -> CatalogStatus {
        let guard = self
            .inner
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        CatalogStatus {
            total_items: guard.entries.len(),
            source: guard.source,
            updated_at: guard.updated_at,
            warning,
        }
    }

    pub fn is_stale_or_fallback(&self) -> bool {
        let guard = self
            .inner
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if guard.source == CatalogSource::Fallback {
            return true;
        }
        if self.index_cache_path.is_some() && guard.by_index.len() < 100 {
            return true;
        }
        if self.world_zones_cache_path.is_some() && guard.world_zones.len() < 100 {
            return true;
        }
        let now = Utc::now().timestamp();
        match guard.updated_at {
            Some(ts) => (now - ts) > CATALOG_TTL_SECS,
            None => true,
        }
    }

    fn items_need_refresh(&self) -> bool {
        let guard = self
            .inner
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if guard.source == CatalogSource::Fallback {
            return true;
        }
        if self.index_cache_path.is_some() && guard.by_index.len() < 100 {
            return true;
        }
        let now = Utc::now().timestamp();
        match guard.updated_at {
            Some(ts) => (now - ts) > CATALOG_TTL_SECS,
            None => true,
        }
    }

    async fn refresh_world_zones(&self) {
        if let Ok(resp) = self.http.get(AO_WORLD_URL).send().await {
            if resp.status().is_success() {
                if let Ok(body) = resp.text().await {
                    if let Ok(parsed) = parse_ao_world_json(&body) {
                        if !parsed.is_empty() {
                            if let Some(ref path) = self.world_zones_cache_path {
                                let _ = save_world_zones_cache_file(path, &parsed);
                            }
                            let mut merged = bundled_fallback_world_zones();
                            merged.extend(parsed);
                            let mut guard = self
                                .inner
                                .write()
                                .unwrap_or_else(|poisoned| poisoned.into_inner());
                            guard.world_zones = merged;
                        }
                    }
                }
            }
        }
    }

    /// Ensures the full ao-bin-dumps ES/EN catalog and world zone map are fetched and cached locally.
    /// Gracefully preserves the cached or bundled fallback catalog when offline.
    pub async fn ensure_loaded(&self, force_refresh: bool) -> CatalogStatus {
        if !force_refresh && !self.is_stale_or_fallback() {
            return self.status(None);
        }

        self.refresh_world_zones().await;

        if !force_refresh && !self.items_need_refresh() {
            return self.status(None);
        }

        match self.http.get(AO_ITEMS_URL).send().await {
            Ok(resp) if resp.status().is_success() => match resp.text().await {
                Ok(body) => match parse_ao_items_and_indices(&body) {
                    Ok((items, by_index)) if !items.is_empty() => {
                        let now = Utc::now().timestamp();
                        if let Some(ref path) = self.cache_path {
                            let _ = save_cache_file(path, &items, now);
                        }
                        if let Some(ref idx_path) = self.index_cache_path {
                            let _ = save_index_cache_file(idx_path, &by_index);
                        }
                        let merged_indices = if by_index.is_empty() {
                            bundled_fallback_item_indices()
                        } else {
                            by_index
                        };
                        let mut guard = self
                            .inner
                            .write()
                            .unwrap_or_else(|poisoned| poisoned.into_inner());
                        let world_zones = guard.world_zones.clone();
                        *guard = CatalogInner::from_items(
                            items,
                            merged_indices,
                            world_zones,
                            CatalogSource::Live,
                            Some(now),
                        );
                        CatalogStatus {
                            total_items: guard.entries.len(),
                            source: guard.source,
                            updated_at: guard.updated_at,
                            warning: None,
                        }
                    }
                    Ok(_) => self.status(Some(
                        "El catálogo remoto llegó vacío. Usando catálogo local.".to_string(),
                    )),
                    Err(_) => self.status(Some("Datos incompletos. Se mantienen los datos guardados.".into())),
                },
                Err(_) => self.status(Some("Descarga interrumpida. Se mantienen los datos guardados.".into())),
            },
            Ok(response) if response.status().as_u16() == 429 => self.status(Some(
                "Muchas consultas seguidas. Se mantienen los datos guardados.".into(),
            )),
            _ => self.status(Some("No se pudo actualizar. Se mantienen los datos guardados.".into())),
        }
    }

    /// Looks up a real catalog item by its exact Item ID (O(1) lookup).
    pub fn get_by_id(&self, item_id: &str) -> Option<CatalogItem> {
        let upper = item_id.trim().to_ascii_uppercase();
        if upper.is_empty() {
            return None;
        }
        let guard = self
            .inner
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard
            .by_id
            .get(&upper)
            .map(|&idx| guard.entries[idx].item.clone())
    }

    /// Only unambiguous exact matches are safe to put on a player's card.
    pub fn id_by_name(&self, name: &str, enchantment: u8) -> Option<String> {
        let guard = self.inner.read().unwrap_or_else(|p| p.into_inner());
        let idx = guard.by_name.get(&normalize_key(name)).copied().flatten()?;
        let item = &guard.entries.get(idx)?.item;
        Some(build_enchanted_item_id(&item.item_id, enchantment))
    }

    /// Resolves localized (EN, ES) display names for an Albion Item ID (including `@1..@4` and `_LEVEL1@1`).
    pub fn resolve_display_names(&self, item_id: &str) -> (String, String) {
        let upper = sanitize_market_item_id(item_id);
        if let Some((sigil_en, sigil_es)) = royal_sigil_display_names(&upper) {
            return (sigil_en.to_string(), sigil_es.to_string());
        }
        if let Some(trash_names) = trash_display_names(&upper) {
            return trash_names;
        }
        if upper == "OVERGIVENTOMEMETA" {
            return ("Tome".into(), "Tomo".into());
        }
        if upper.starts_with("TREASURE_") || upper.ends_with("_NONTRADABLE")
            || upper.contains("_RANDOM_DUNGEON_SOLO_TOKEN_D1") || upper == "T8_MOUNTUPGRADE_HORSE_CURSE"
            || upper.contains("_MOUNT_") || upper.contains("_JOURNAL_") || upper.contains("_SKILLBOOK_")
        {
            if let Some(names) = crate::economy::chest_items::localized_loot_names(&upper) {
                return names;
            }
        }
        let guard = self
            .inner
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());

        if let Some(&idx) = guard.by_id.get(&upper) {
            let item = &guard.entries[idx].item;
            return (item.name_en.clone(), item.name_es.clone());
        }

        if let Some((base, ench)) = upper.split_once('@') {
            let allow_ench = item_supports_enchantment(base);
            if let Some(&idx) = guard.by_id.get(base) {
                let item = &guard.entries[idx].item;
                return if allow_ench {
                    (
                        format!("{} .{ench}", item.name_en),
                        format!("{} .{ench}", item.name_es),
                    )
                } else {
                    (item.name_en.clone(), item.name_es.clone())
                };
            }
            // Handle enchanted resource IDs like T8_ORE_LEVEL2@2 -> look up T8_ORE.
            if let Some(root) = strip_resource_level_suffix(base) {
                if let Some(&idx) = guard.by_id.get(root) {
                    let item = &guard.entries[idx].item;
                    return (
                        format!("{} .{ench}", item.name_en),
                        format!("{} .{ench}", item.name_es),
                    );
                }
            }
        }

        if upper.ends_with("_SKILLBOOK_NONTRADABLE") {
            return ("Tome of Insight".into(), "Tomo de conocimiento".into());
        }
        let fallback = if !item_id.contains('_') && item_id.chars().any(|c| c.is_ascii_lowercase()) {
            let mut spaced = String::new();
            let mut lower = false;
            for c in item_id.trim().chars() {
                if lower && c.is_ascii_uppercase() {
                    spaced.push(' ');
                }
                lower = c.is_ascii_lowercase();
                spaced.push(c);
            }
            spaced
        } else {
            humanize_item_id(&upper)
        };
        (fallback.clone(), fallback)
    }

    /// Searches the catalog by Spanish/English name, Item ID, or category, with optional tier filter.
    pub fn search(&self, query: &str, tier: Option<u8>, limit: usize) -> Vec<CatalogItem> {
        let limit = limit.clamp(1, 100);
        let guard = self
            .inner
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());

        let q = normalize_key(query);
        if q.is_empty() {
            return default_suggestions(&guard, tier, limit);
        }

        let raw_upper = query.trim().to_ascii_uppercase();
        let explicit_ench = raw_upper.split_once('@').and_then(|(base, ench)| {
            let ench_trimmed = ench.trim();
            if ench_trimmed.len() == 1 && matches!(ench_trimmed, "1" | "2" | "3" | "4") {
                let ench_num = ench_trimmed.as_bytes()[0] - b'0';
                let clean_base = strip_resource_level_suffix(base).unwrap_or(base);
                Some((clean_base.to_string(), ench_num))
            } else {
                None
            }
        });

        let effective_q = explicit_ench
            .as_ref()
            .map(|(base, _)| normalize_key(base))
            .unwrap_or_else(|| q.clone());
        let tokens: Vec<&str> = effective_q.split_whitespace().collect();

        // Tuple: (match_rank, category_priority, best_name_len, Reverse(tier), entry_idx)
        let mut scored: Vec<(u8, u8, usize, Reverse<u8>, usize)> = Vec::new();
        for (idx, entry) in guard.entries.iter().enumerate() {
            if let Some(target_tier) = tier {
                if entry.item.tier != target_tier {
                    continue;
                }
            }

            let rank = if entry.norm_id == effective_q
                || entry.norm_en == effective_q
                || entry.norm_es == effective_q
            {
                Some(0)
            } else if entry.norm_es.starts_with(&effective_q)
                || entry.norm_en.starts_with(&effective_q)
                || entry.norm_id.starts_with(&effective_q)
            {
                Some(1)
            } else if contains_word_prefix(&entry.norm_es, &effective_q)
                || contains_word_prefix(&entry.norm_en, &effective_q)
            {
                Some(2)
            } else if entry.norm_es.contains(&effective_q)
                || entry.norm_en.contains(&effective_q)
                || entry.norm_id.contains(&effective_q)
            {
                Some(3)
            } else if tokens.len() > 1
                && (tokens.iter().all(|tok| entry.norm_es.contains(tok))
                    || tokens.iter().all(|tok| entry.norm_en.contains(tok))
                    || tokens.iter().all(|tok| entry.norm_id.contains(tok)))
            {
                Some(4)
            } else if tokens.iter().all(|tok| {
                entry.norm_es.contains(tok)
                    || entry.norm_en.contains(tok)
                    || entry.norm_id.contains(tok)
                    || entry.norm_cat.contains(tok)
            }) {
                Some(5)
            } else {
                None
            };

            if let Some(score) = rank {
                let cat_prio = category_search_priority(&entry.item.category);
                let matched_len = if entry.norm_es.starts_with(&effective_q)
                    || contains_word_prefix(&entry.norm_es, &effective_q)
                {
                    entry.norm_es.len()
                } else if entry.norm_en.starts_with(&effective_q)
                    || contains_word_prefix(&entry.norm_en, &effective_q)
                {
                    entry.norm_en.len()
                } else {
                    entry.norm_en.len().min(entry.norm_es.len())
                };
                scored.push((
                    score,
                    cat_prio,
                    matched_len,
                    Reverse(entry.item.tier),
                    idx,
                ));
            }
        }

        scored.sort_by(|a, b| {
            a.0.cmp(&b.0)
                .then_with(|| a.1.cmp(&b.1))
                .then_with(|| a.2.cmp(&b.2))
                .then_with(|| a.3.cmp(&b.3))
                .then_with(|| {
                    guard.entries[a.4]
                        .item
                        .item_id
                        .cmp(&guard.entries[b.4].item.item_id)
                })
        });

        let mut results: Vec<CatalogItem> = scored
            .into_iter()
            .take(limit)
            .map(|(_, _, _, _, idx)| guard.entries[idx].item.clone())
            .collect();

        // If the user explicitly typed an enchantment suffix like T8_2H_CLEAVER_HELL@2 or T5_ORE@1,
        // promote an entry with the canonical enchanted ID at the top (only for enchantable items).
        if let Some((ref base_id, ench_num)) = explicit_ench {
            let parsed_tier = parse_tier_from_item_id(base_id);
            let tier_ok = tier.is_none_or(|t| parsed_tier == 0 || parsed_tier == t);
            if tier_ok && item_supports_enchantment(base_id) {
                let full_id = build_enchanted_item_id(base_id, ench_num);
                if let Some(&idx) = guard.by_id.get(base_id) {
                    let base_item = &guard.entries[idx].item;
                    results.retain(|m| m.item_id != full_id && m.item_id != *base_id);
                    results.insert(
                        0,
                        CatalogItem {
                            item_id: full_id.clone(),
                            name_en: format!("{} .{ench_num}", base_item.name_en),
                            name_es: format!("{} .{ench_num}", base_item.name_es),
                            category: base_item.category.clone(),
                            tier: base_item.tier,
                            supports_quality: item_supports_quality(&full_id),
                            supports_enchantment: base_item.max_enchantment > 0,
                            max_enchantment: base_item.max_enchantment,
                        },
                    );
                    results.truncate(limit);
                }
            }
        }

        // Allow directly querying any valid tradable raw Albion Item ID (e.g. T8_2H_CLEAVER_HELL@3)
        // even if not present in the local catalog.
        if raw_upper.starts_with('T')
            && raw_upper.contains('_')
            && !raw_upper.contains(' ')
        {
            let sanitized_id = sanitize_market_item_id(&raw_upper);
            let parsed_tier = parse_tier_from_item_id(&sanitized_id);
            let tier_ok = tier.is_none_or(|t| parsed_tier == 0 || parsed_tier == t);
            if tier_ok
                && is_tradable_catalog_item(&sanitized_id, &sanitized_id, &sanitized_id)
                && !results.iter().any(|m| m.item_id == sanitized_id)
            {
                let (name_en, name_es) = self.resolve_display_names(&sanitized_id);
                results.insert(
                    0,
                    CatalogItem {
                        item_id: sanitized_id.clone(),
                        name_en,
                        name_es,
                        category: infer_category(&sanitized_id).to_string(),
                        tier: parsed_tier,
                        supports_quality: item_supports_quality(&sanitized_id),
                        supports_enchantment: item_supports_enchantment(&sanitized_id),
                        max_enchantment: item_max_enchantment(&sanitized_id),
                    },
                );
                results.truncate(limit);
            }
        }

        results
    }

    /// Browses verified items in the loaded catalog by real Albion Online branches and sub-filters.
    /// When `tier` is `None`, deduplicates multi-tier item families keeping each item's highest
    /// verified tier so every displayed card maps to an authentic catalog entry.
    pub fn browse(&self, req: &CatalogBrowseRequest) -> CatalogBrowseResponse {
        let guard = self
            .inner
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());

        let branch = req.branch.trim().to_ascii_lowercase();
        let sub = req
            .sub_filter
            .as_deref()
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty() && s != "all");
        let slot = req
            .slot_filter
            .as_deref()
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty() && s != "all");
        let limit = req.limit.clamp(1, 120);

        let mut matched: Vec<&CatalogItem> = guard
            .entries
            .iter()
            .map(|e| &e.item)
            .filter(|item| {
                if let Some(t) = req.tier {
                    if item.tier != t {
                        return false;
                    }
                }
                matches_browse_branch(item, &branch, sub.as_deref(), slot.as_deref())
            })
            .collect();

        // When browsing all tiers, collapse multi-tier variants (T4..T8) by tierless stem,
        // keeping the highest real tier that exists for each item in the loaded catalog.
        if req.tier.is_none() {
            let mut by_stem: HashMap<String, &CatalogItem> = HashMap::with_capacity(matched.len());
            for item in matched {
                let (_, rest) = split_tier_and_rest(&item.item_id);
                let stem = strip_resource_level_suffix(&rest)
                    .unwrap_or(&rest)
                    .to_string();
                match by_stem.get(&stem) {
                    Some(prev) if prev.tier > item.tier => {}
                    Some(prev) if prev.tier == item.tier && prev.item_id <= item.item_id => {}
                    _ => {
                        by_stem.insert(stem, item);
                    }
                }
            }
            matched = by_stem.into_values().collect();
        }

        // Sort deterministically: higher tier first, then localized Spanish name, then item_id.
        matched.sort_by(|a, b| {
            b.tier
                .cmp(&a.tier)
                .then_with(|| a.name_es.cmp(&b.name_es))
                .then_with(|| a.item_id.cmp(&b.item_id))
        });

        let max_enchantment = matched
            .iter()
            .map(|i| i.max_enchantment)
            .max()
            .unwrap_or(0);
        let supports_enchantment = max_enchantment > 0;
        let total = matched.len();
        let start = req.offset.min(total);
        let end = (start + limit).min(total);
        let items: Vec<CatalogItem> = matched[start..end].iter().copied().cloned().collect();

        CatalogBrowseResponse {
            items,
            total,
            has_more: end < total,
            supports_enchantment,
            max_enchantment,
        }
    }
}

fn default_suggestions(
    guard: &CatalogInner,
    tier: Option<u8>,
    limit: usize,
) -> Vec<CatalogItem> {
    let mut out = Vec::with_capacity(limit);
    let mut seen = HashSet::new();

    // Prioritize curated popular Albion items first so empty-query chips are immediately useful.
    for fallback in bundled_fallback_catalog() {
        if let Some(t) = tier {
            if fallback.tier != t {
                continue;
            }
        }
        let item = guard
            .by_id
            .get(&fallback.item_id)
            .map(|&idx| guard.entries[idx].item.clone())
            .unwrap_or(fallback);
        if seen.insert(item.item_id.clone()) {
            out.push(item);
            if out.len() >= limit {
                return out;
            }
        }
    }

    // Fill remaining slots from the full catalog matching the requested tier (preferring gear).
    for entry in &guard.entries {
        if let Some(t) = tier {
            if entry.item.tier != t {
                continue;
            }
        }
        if seen.insert(entry.item.item_id.clone()) {
            out.push(entry.item.clone());
            if out.len() >= limit {
                break;
            }
        }
    }

    out
}

pub fn royal_sigil_display_names(item_id: &str) -> Option<(&'static str, &'static str)> {
    match item_id.trim().to_ascii_uppercase().as_str() {
        "QUESTITEM_TOKEN_ROYAL_T4" | "T4_ROYAL_SIGIL" => {
            Some(("Adept's Royal Sigil", "Sello real del adepto"))
        }
        "QUESTITEM_TOKEN_ROYAL_T5" | "T5_ROYAL_SIGIL" => {
            Some(("Expert's Royal Sigil", "Sello real del experto"))
        }
        "QUESTITEM_TOKEN_ROYAL_T6" | "T6_ROYAL_SIGIL" => {
            Some(("Master's Royal Sigil", "Sello real del maestro"))
        }
        "QUESTITEM_TOKEN_ROYAL_T7" | "T7_ROYAL_SIGIL" => {
            Some(("Grandmaster's Royal Sigil", "Sello real del gran maestro"))
        }
        "QUESTITEM_TOKEN_ROYAL_T8" | "T8_ROYAL_SIGIL" => {
            Some(("Elder's Royal Sigil", "Sello real del anciano"))
        }
        _ => None,
    }
}

/// Resolves localized `(EN, ES)` display names for Albion trash items (`TRASH`, `T1_TRASH..T8_TRASH`, `*_TRASH`)
/// so live loot feeds render clean Spanish labels (`Basura T3`, etc.) instead of raw humanized `T3 Trash`.
pub fn trash_display_names(item_id: &str) -> Option<(String, String)> {
    let upper = item_id.trim().to_ascii_uppercase();
    if upper.is_empty() {
        return None;
    }
    let (tier, rest) = split_tier_and_rest(&upper);
    let is_trash = upper == "TRASH"
        || rest.ends_with("_TRASH")
        || rest == "TRASH"
        || rest.starts_with("TRASH_");
    if !is_trash {
        return None;
    }
    if tier > 0 {
        Some((format!("T{tier} Trash"), format!("Basura T{tier}")))
    } else {
        Some(("Trash".to_string(), "Basura".to_string()))
    }
}

pub fn parse_tier_from_item_id(item_id: &str) -> u8 {
    let item_id = item_id.trim();
    let bytes = item_id.as_bytes();
    if bytes.len() >= 3
        && (bytes[0] == b'T' || bytes[0] == b't')
        && bytes[2] == b'_'
        && (b'1'..=b'8').contains(&bytes[1])
    {
        return bytes[1] - b'0';
    }
    let upper = item_id.trim().to_ascii_uppercase();
    if let Some(rest) = upper.strip_prefix("QUESTITEM_TOKEN_ROYAL_T") {
        if rest.len() == 1 {
            let b = rest.as_bytes()[0];
            if (b'4'..=b'8').contains(&b) {
                return b - b'0';
            }
        }
    }
    0
}

fn contains_word_prefix(haystack: &str, needle: &str) -> bool {
    if haystack.is_empty() || needle.is_empty() {
        return false;
    }
    if haystack.starts_with(needle) {
        return true;
    }
    for (idx, _) in haystack.match_indices(needle) {
        if idx == 0 || haystack.as_bytes()[idx - 1] == b' ' {
            return true;
        }
    }
    false
}

fn category_search_priority(category: &str) -> u8 {
    match category {
        "Weapon" | "Armor" | "Head" | "Shoes" | "Off-Hand" | "Bag" | "Cape" | "Mount"
        | "Resource" | "Tool" | "Consumable" => 0,
        _ => 1,
    }
}

fn is_redundant_enchanted_variant(item_id: &str, base_ids: &HashSet<String>) -> bool {
    if let Some((base, _)) = item_id.split_once('@') {
        if base_ids.contains(base) {
            return true;
        }
        if let Some(root) = strip_resource_level_suffix(base) {
            if base_ids.contains(root) {
                return true;
            }
        }
    }
    if let Some(root) = strip_resource_level_suffix(item_id) {
        if base_ids.contains(root) {
            return true;
        }
    }
    false
}

/// Filters out non-tradable Albion junk, quest items, vanity skins/unlocks,
/// silver treasures, labourer contracts, and hidden/internal test entries.
pub fn is_tradable_catalog_item(item_id: &str, name_en: &str, name_es: &str) -> bool {
    let upper = item_id.trim().to_ascii_uppercase();
    if upper.is_empty() {
        return false;
    }
    if royal_sigil_display_names(&upper).is_some() {
        return true;
    }
    let (_, rest) = split_tier_and_rest(&upper);

    const BLOCKED_PREFIXES: &[&str] = &[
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
    if BLOCKED_PREFIXES
        .iter()
        .any(|p| upper.starts_with(p) || rest.starts_with(p))
    {
        return false;
    }

    const BLOCKED_CONTAINS: &[&str] = &[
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
    if BLOCKED_CONTAINS.iter().any(|pat| upper.contains(pat)) {
        return false;
    }

    for name in [name_en, name_es] {
        let trimmed = name.trim();
        if trimmed.is_empty() || trimmed.starts_with('@') {
            return false;
        }
        let n_up = trimmed.to_ascii_uppercase();
        if n_up.contains("[TEST]")
            || n_up.contains("[DEBUG]")
            || n_up.contains("DO NOT USE")
            || n_up.contains("DEPRECATED")
            || n_up.contains("PLACEHOLDER")
            || n_up.contains("DUMMY")
            || n_up.contains("UNLOCALIZED")
            || n_up.starts_with("TEST ")
            || n_up.starts_with("DEBUG ")
            || n_up == "TEST"
            || n_up == "DEBUG"
        {
            return false;
        }
    }

    true
}

pub const ENCHANTABLE_RESOURCE_STEMS: &[&str] = &[
    "ORE",
    "ROCK",
    "WOOD",
    "FIBER",
    "HIDE",
    "METALBAR",
    "PLANKS",
    "CLOTH",
    "LEATHER",
];

pub fn is_enchantable_resource(item_id: &str) -> bool {
    let (_, rest) = split_tier_and_rest(item_id);
    let root = strip_resource_level_suffix(&rest).unwrap_or(&rest);
    ENCHANTABLE_RESOURCE_STEMS.contains(&root)
}

pub fn parse_enchantment_from_item_id(item_id: &str) -> u8 {
    let upper = item_id.trim().to_ascii_uppercase();
    if let Some((_, ench)) = upper.split_once('@') {
        if let Ok(n) = ench.trim().parse::<u8>() {
            return if n <= 4 { n } else { 0 };
        }
    }
    let base = upper.split_once('@').map_or(upper.as_str(), |(b, _)| b);
    if strip_resource_level_suffix(base).is_some() {
        for (suffix, lvl) in [
            ("_LEVEL1", 1),
            ("_LEVEL2", 2),
            ("_LEVEL3", 3),
            ("_LEVEL4", 4),
        ] {
            if base.ends_with(suffix) {
                return lvl;
            }
        }
    }
    0
}

pub fn strip_enchantment_from_item_id(item_id: &str) -> String {
    let upper = item_id.trim().to_ascii_uppercase();
    let no_at = upper.split_once('@').map_or(upper.as_str(), |(b, _)| b);
    strip_resource_level_suffix(no_at)
        .unwrap_or(no_at)
        .to_string()
}

/// Builds the canonical Albion/AODP Item ID for a base item ID and enchantment level (0..=4).
/// - Enchantable raw & refined resources (`ORE`, `WOOD`, `FIBER`, `HIDE`, `METALBAR`,
///   `PLANKS`, `CLOTH`, `LEATHER`) use `_LEVEL{e}@{e}` (e.g. `T5_ORE_LEVEL1@1`, `T6_METALBAR_LEVEL2@2`).
/// - Regular enchantable gear/weapons/bags/capes/food/potions use `@{e}` (e.g. `T8_2H_CLEAVER_HELL@1`).
/// - Non-enchantable items always return their clean `.0` base ID.
pub fn build_enchanted_item_id(base_id: &str, enchantment: u8) -> String {
    let clean_base = strip_enchantment_from_item_id(base_id);
    if clean_base.is_empty() {
        return clean_base;
    }
    let max_ench = item_max_enchantment(&clean_base);
    if max_ench == 0 {
        return clean_base;
    }
    let ench = enchantment.min(max_ench);
    if ench == 0 {
        return clean_base;
    }
    if is_enchantable_resource(&clean_base) {
        format!("{clean_base}_LEVEL{ench}@{ench}")
    } else {
        format!("{clean_base}@{ench}")
    }
}

fn split_tier_and_rest_raw(item_id: &str) -> (u8, &str) {
    let tier = parse_tier_from_item_id(item_id);
    let rest = if tier > 0 {
        item_id.get(3..).unwrap_or(item_id)
    } else {
        item_id
    };
    (tier, rest)
}

fn strip_resource_level_suffix(base: &str) -> Option<&str> {
    for lvl in ["_LEVEL1", "_LEVEL2", "_LEVEL3", "_LEVEL4"] {
        if let Some(root) = base.strip_suffix(lvl) {
            let (_, rest) = split_tier_and_rest_raw(root);
            if ENCHANTABLE_RESOURCE_STEMS.contains(&rest) {
                return Some(root);
            }
        }
    }
    None
}

fn split_tier_and_rest(item_id: &str) -> (u8, String) {
    let upper = item_id.trim().to_ascii_uppercase();
    let base = upper.split_once('@').map_or(upper.as_str(), |(b, _)| b);
    let tier = parse_tier_from_item_id(base);
    let rest = if tier > 0 {
        base.get(3..).unwrap_or(base)
    } else {
        base
    };
    (tier, rest.to_string())
}

fn humanize_item_id(item_id: &str) -> String {
    let upper = item_id.trim().to_ascii_uppercase();
    let (base, ench) = match upper.split_once('@') {
        Some((b, e)) => (b, Some(e)),
        None => (upper.as_str(), None),
    };
    let clean_base = strip_resource_level_suffix(base).unwrap_or(base);
    let tier = parse_tier_from_item_id(clean_base);
    let body = if tier > 0 {
        clean_base.get(3..).unwrap_or(clean_base)
    } else {
        clean_base
    };

    let words: Vec<String> = body
        .split('_')
        .filter(|tok| {
            !tok.is_empty()
                && !matches!(
                    *tok,
                    "2H" | "MAIN" | "OFF" | "1H" | "SET1" | "SET2" | "SET3" | "SET4" | "ITEM"
                )
        })
        .map(|tok| {
            let mut chars = tok.chars();
            match chars.next() {
                Some(first) => format!(
                    "{}{}",
                    first.to_ascii_uppercase(),
                    chars.as_str().to_ascii_lowercase()
                ),
                None => String::new(),
            }
        })
        .collect();

    let mut label = if words.is_empty() {
        clean_base.to_string()
    } else if tier > 0 {
        format!("T{tier} {}", words.join(" "))
    } else {
        words.join(" ")
    };

    if let Some(e) = ench {
        if item_supports_enchantment(clean_base) {
            label.push_str(&format!(" .{e}"));
        }
    }
    label
}

const NON_QUALITY_RESOURCE_STEMS: &[&str] = &[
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

const NON_QUALITY_PREFIXES: &[&str] = &[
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

fn is_non_enchantable_misc(rest: &str) -> bool {
    const NON_ENCHANT_PREFIXES: &[&str] = &[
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
    if NON_ENCHANT_PREFIXES.iter().any(|p| rest.starts_with(p)) {
        return true;
    }

    rest.contains("MOUNT_")
        || rest.contains("_MOUNT")
        || rest == "MOUNT"
        || rest.contains("TOOL_")
        || rest.contains("_TOOL")
        || rest.contains("GATHERER_")
        || rest.contains("_GATHERER")
        || rest.contains("FISHINGROD")
        || rest.contains("SIEGEHAMMER")
        || rest.contains("DEMOLITION")
        || rest.ends_with("_BP")
        || rest.contains("REPAIRKIT")
        || rest.contains("TRACKING")
        || rest.contains("_TOKEN")
        || rest.contains("TOKEN_")
        || rest.contains("_ARTEFACT")
        || rest.contains("_ARTIFACT")
        || rest.contains("_JOURNAL")
        || rest.contains("_SEED")
        || rest.contains("_BABY")
        || rest.contains("_ESSENCE")
        || rest.contains("SKILLBOOK")
        || rest.contains("_BOOK")
        || rest.contains("_TOME")
        || rest.contains("TOME_")
        || rest.contains("FISHSAUCE")
}

/// Returns the maximum valid Albion enchantment level (`0`, `3`, or `4`) for an item ID:
/// - `0` for mounts, tools, gatherer gear, cape crests (`_BP`), artifacts, faction hearts,
///   runes/souls/relics, stone blocks, tomes, journals, and T1–T3 gear/resources/potions.
/// - `3` for meals and T4+ potions (Albion food/potions cap at `.3`, never `.4`).
/// - `4` for standard T4–T8 combat gear, bags, capes, and enchantable resources.
pub fn item_max_enchantment(item_id: &str) -> u8 {
    let (tier, rest) = split_tier_and_rest(item_id);
    if (6..=8).contains(&tier) && rest == "RANDOM_DUNGEON_SOLO_TOKEN_D1" { return 4; }
    if tier == 0 || rest.is_empty() || is_non_enchantable_misc(&rest) {
        return 0;
    }
    if rest.starts_with("MEAL_") {
        return 3;
    }
    if rest.starts_with("POTION_") {
        return if tier >= 4 { 3 } else { 0 };
    }
    if (1..=3).contains(&tier) {
        return 0;
    }
    4
}

/// Returns `false` for mounts, repair/tracking kits (`TOOL_`), gatherer gear, journals, books, tomes,
/// artifacts, stone blocks, runes/souls/relics, and other non-enchantable Albion items.
pub fn item_supports_enchantment(item_id: &str) -> bool {
    item_max_enchantment(item_id) > 0
}

/// Canonicalizes an Albion/AODP market Item ID:
/// - Strips enchantment suffixes (`@1..@4`, `_LEVEL1..4`) when an item cannot be enchanted.
/// - Converts buggy resource IDs like `T5_ORE@1` or `T6_METALBAR@2` into canonical
///   `T5_ORE_LEVEL1@1` / `T6_METALBAR_LEVEL2@2`.
/// - Preserves regular gear enchantment IDs like `T8_2H_CLEAVER_HELL@2`.
pub fn sanitize_market_item_id(item_id: &str) -> String {
    let upper = item_id.trim().to_ascii_uppercase();
    if upper.is_empty() || upper.len() > 128
        || !upper.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'@')
        || upper.split_once('@').is_some_and(|(base, ench)| base.is_empty()
            || !matches!(ench, "0" | "1" | "2" | "3" | "4"))
        || upper.split_once('_').is_some_and(|(prefix, rest)| {
            prefix.strip_prefix('T').is_some_and(|n| !n.is_empty()
                && n.bytes().all(|c| c.is_ascii_digit())
                && (parse_tier_from_item_id(&upper) == 0 || rest.is_empty()))
        })
    {
        return String::new();
    }
    let ench = parse_enchantment_from_item_id(&upper);
    build_enchanted_item_id(&upper, ench)
}

/// Returns `false` for resources, refined materials, consumables, mounts, kits/tools, tokens, artifacts,
/// journals, books/tomes, farmables, runes/souls/relics, and other Albion items that should be queried
/// without gear quality filtering (or quality 1).
pub fn item_supports_quality(item_id: &str) -> bool {
    let (_, rest) = split_tier_and_rest(item_id);
    if rest.is_empty() {
        return false;
    }

    for stem in NON_QUALITY_RESOURCE_STEMS {
        if rest == *stem
            || rest.starts_with(&format!("{stem}_LEVEL"))
            || rest.starts_with(&format!("{stem}_"))
        {
            return false;
        }
    }

    if NON_QUALITY_PREFIXES.iter().any(|p| rest.starts_with(p)) {
        return false;
    }

    if rest == "MOUNT"
        || rest.contains("MOUNT_")
        || rest.contains("_MOUNT")
        || rest.contains("TOOL_")
        || rest.contains("_TOOL")
        || rest.contains("FISHINGROD")
        || rest.contains("SIEGEHAMMER")
        || rest.contains("DEMOLITION")
        || rest.ends_with("_BP")
        || rest.contains("REPAIRKIT")
        || rest.contains("TRACKING")
        || rest.contains("_TOKEN")
        || rest.contains("TOKEN_")
        || rest.contains("_ARTEFACT")
        || rest.contains("_ARTIFACT")
        || rest.contains("_JOURNAL")
        || rest.contains("_SEED")
        || rest.contains("_BABY")
        || rest.contains("_ESSENCE")
        || rest.contains("SKILLBOOK")
        || rest.contains("_BOOK")
        || rest.contains("_TOME")
        || rest.contains("TOME_")
    {
        return false;
    }

    true
}

pub fn infer_category(item_id: &str) -> &'static str {
    let u = item_id.to_ascii_uppercase();
    if u.contains("_ARTEFACT") || u.contains("_ARTIFACT") || u.ends_with("_BP") {
        "Artifact"
    } else if u.contains("TOOL_")
        || u.contains("_TOOL")
        || u.contains("FISHINGROD")
        || u.contains("SIEGEHAMMER")
        || u.contains("REPAIRKIT")
        || u.contains("TRACKING")
    {
        "Tool"
    } else if u.contains("_BAG") && !u.contains("SILVERBAG") {
        "Bag"
    } else if u.contains("_CAPE") {
        "Cape"
    } else if u.contains("MOUNT_") || u.contains("_MOUNT") {
        "Mount"
    } else if u.contains("_HEAD_") {
        "Head"
    } else if u.contains("_ARMOR_") {
        "Armor"
    } else if u.contains("_SHOES_") {
        "Shoes"
    } else if u.contains("_2H_") || u.contains("_MAIN_") {
        "Weapon"
    } else if u.contains("_OFF_") {
        "Off-Hand"
    } else if u.contains("_POTION_") || u.contains("_MEAL_") || u.contains("_SKILLBOOK_") {
        "Consumable"
    } else if u.contains("_FURNITUREITEM_") || u.starts_with("FURNITUREITEM_") {
        "Furniture"
    } else if u.contains("_FARM_") || u.starts_with("FARM_") {
        "Farmable"
    } else if u.contains("_ORE")
        || u.contains("_WOOD")
        || u.contains("_HIDE")
        || u.contains("_FIBER")
        || u.contains("_ROCK")
        || u.contains("_METALBAR")
        || u.contains("_PLANKS")
        || u.contains("_LEATHER")
        || u.contains("_CLOTH")
        || u.contains("_STONEBLOCK")
        || u.contains("_RUNE")
        || u.contains("_SOUL")
        || u.contains("_RELIC")
        || u.contains("FACTION_")
        || u.contains("HEART_")
        || u.contains("SHARD_AVALONIAN")
    {
        "Resource"
    } else {
        "Item"
    }
}

fn classify_weapon_family(rest: &str) -> Option<&'static str> {
    if !(rest.starts_with("2H_") || rest.starts_with("MAIN_")) {
        return None;
    }
    if rest.contains("TOOL_")
        || rest.contains("_TOOL")
        || rest.contains("FISHINGROD")
        || rest.contains("SIEGEHAMMER")
        || rest.contains("DEMOLITION")
        || rest.contains("TRACKING")
        || rest.contains("ARTEFACT")
        || rest.contains("ARTIFACT")
    {
        return None;
    }
    if rest.contains("SHAPESHIFTER") {
        return Some("shapeshifter");
    }
    if rest.contains("KNUCKLES") {
        return Some("gloves");
    }
    if rest.contains("CROSSBOW") {
        return Some("crossbows");
    }
    if rest.contains("BOW") {
        return Some("bows");
    }
    if rest.contains("CURSEDSTAFF") || rest.contains("DEMONICSTAFF") || rest.contains("SKULLORB") {
        return Some("cursed");
    }
    if rest.contains("ARCANESTAFF")
        || rest.contains("ENIGMATICSTAFF")
        || rest.contains("ENIGMATICORB")
        || rest.contains("ARCANE_")
    {
        return Some("arcane");
    }
    if rest.contains("FIRESTAFF") || rest.contains("INFERNOSTAFF") || rest.contains("FIRE_") {
        return Some("fire");
    }
    if rest.contains("FROSTSTAFF")
        || rest.contains("GLACIALSTAFF")
        || rest.contains("ICEGAUNTLETS")
        || rest.contains("ICECRYSTAL")
    {
        return Some("frost");
    }
    if rest.contains("HOLYSTAFF") || rest.contains("DIVINESTAFF") {
        return Some("holy");
    }
    if rest.contains("NATURESTAFF") || rest.contains("WILDSTAFF") {
        return Some("nature");
    }
    if rest.contains("DAGGER")
        || rest.contains("CLAWPAIR")
        || rest.contains("RAPIER")
        || rest.contains("DUALSICKLE")
    {
        return Some("daggers");
    }
    if rest.contains("SPEAR")
        || rest.contains("GLAIVE")
        || rest.contains("HARPOON")
        || rest.contains("TRIDENT")
    {
        return Some("spears");
    }
    if rest.contains("MACE") || rest.contains("FLAIL") {
        return Some("maces");
    }
    if rest.contains("HAMMER") || rest.contains("RAM_") || rest.contains("POLEHAMMER") {
        return Some("hammers");
    }
    if rest.contains("AXE") || rest.contains("HALBERD") || rest.contains("SCYTHE") {
        return Some("axes");
    }
    if rest.contains("SWORD")
        || rest.contains("CLAYMORE")
        || rest.contains("CLEAVER")
        || rest.contains("SCIMITAR")
    {
        return Some("swords");
    }
    None
}

fn matches_browse_branch(
    item: &CatalogItem,
    branch: &str,
    sub_filter: Option<&str>,
    slot_filter: Option<&str>,
) -> bool {
    let (_, rest) = split_tier_and_rest(&item.item_id);
    if rest.is_empty() {
        return false;
    }

    match branch {
        "weapons" => {
            let Some(family) = classify_weapon_family(&rest) else {
                return false;
            };
            match sub_filter {
                Some(f) => family == f,
                None => true,
            }
        }
        "armor" => {
            if rest.contains("GATHERER")
                || rest.contains("ARTEFACT")
                || rest.contains("ARTIFACT")
                || rest.contains("VANITY")
                || rest.ends_with("_BP")
            {
                return false;
            }
            let slot_kind = if rest.starts_with("HEAD_") {
                "head"
            } else if rest.starts_with("ARMOR_") {
                "chest"
            } else if rest.starts_with("SHOES_") {
                "shoes"
            } else {
                return false;
            };
            let material_kind = if rest.contains("_CLOTH_") {
                "cloth"
            } else if rest.contains("_LEATHER_") {
                "leather"
            } else if rest.contains("_PLATE_") {
                "plate"
            } else {
                return false;
            };
            let mat_ok = sub_filter.is_none_or(|m| m == material_kind);
            let slot_ok = slot_filter.is_none_or(|s| s == slot_kind);
            mat_ok && slot_ok
        }
        "accessories" => {
            if rest.contains("ARTEFACT")
                || rest.contains("ARTIFACT")
                || rest.ends_with("_BP")
                || rest.contains("SILVERBAG")
                || rest.contains("GATHERER")
                || rest.contains("TOOL_")
            {
                return false;
            }
            let kind = if rest == "CAPE" || rest.starts_with("CAPEITEM_") {
                "capes"
            } else if rest == "BAG" || rest.starts_with("BAG_") {
                "bags"
            } else if rest.starts_with("OFF_") {
                "offhand"
            } else {
                return false;
            };
            sub_filter.is_none_or(|k| k == kind)
        }
        "mounts" => {
            (rest.starts_with("MOUNT_") || rest.starts_with("UNIQUE_MOUNT_"))
                && !rest.contains("FARM_")
                && !rest.contains("_BABY")
                && !rest.contains("ARTEFACT")
                && !rest.contains("ARTIFACT")
        }
        "resources" => {
            let root = strip_resource_level_suffix(&rest).unwrap_or(&rest);
            let is_raw = matches!(root, "ORE" | "WOOD" | "FIBER" | "HIDE" | "ROCK");
            let is_refined = matches!(
                root,
                "METALBAR" | "PLANKS" | "CLOTH" | "LEATHER" | "STONEBLOCK"
            );
            let is_heart_or_artifact = rest.starts_with("FACTION_")
                || rest.starts_with("HEART_")
                || rest.starts_with("ARTEFACT_")
                || rest.starts_with("ARTIFACT_")
                || rest.contains("_ARTEFACT_")
                || rest.contains("_ARTIFACT_")
                || rest.ends_with("_BP")
                || matches!(root, "RUNE" | "SOUL" | "RELIC")
                || rest.starts_with("SHARD_AVALONIAN")
                || rest.starts_with("ROYAL_SIGIL");

            match sub_filter {
                Some("raw") => is_raw,
                Some("refined") => is_refined,
                Some("hearts_artifacts") => is_heart_or_artifact,
                _ => is_raw || is_refined || is_heart_or_artifact,
            }
        }
        "consumables_tools" => {
            if rest.contains("ARTEFACT") || rest.contains("ARTIFACT") {
                return false;
            }
            let is_meal = rest.starts_with("MEAL_");
            let is_potion = rest.starts_with("POTION_");
            let is_tome = rest.starts_with("SKILLBOOK_") || rest.starts_with("TOME_");
            let is_tool = rest.contains("TOOL_")
                || rest.contains("_TOOL")
                || rest.contains("FISHINGROD")
                || rest.contains("SIEGEHAMMER")
                || rest.contains("REPAIRKIT")
                || rest.contains("TRACKING");

            match sub_filter {
                Some("meals") => is_meal,
                Some("potions") => is_potion,
                Some("tomes") => is_tome,
                Some("tools") => is_tool,
                _ => is_meal || is_potion || is_tome || is_tool,
            }
        }
        _ => false,
    }
}

/// Parses `ao-bin-dumps/master/formatted/items.json` into both the deduplicated tradable ES/EN
/// catalog and a full numeric `Index -> UniqueName` lookup map for live packet decoding.
pub fn parse_ao_items_and_indices(
    raw_json: &str,
) -> Result<(Vec<CatalogItem>, HashMap<i32, String>), serde_json::Error> {
    let raw_items: Vec<RawAoItem> = serde_json::from_str(raw_json)?;

    let mut by_index: HashMap<i32, String> = HashMap::with_capacity(raw_items.len());
    let mut base_ids: HashSet<String> = HashSet::with_capacity(raw_items.len() / 2);
    let mut seen_max_ench: HashMap<String, u8> = HashMap::new();
    for raw in &raw_items {
        if let Some(ref uid) = raw.unique_name {
            let trimmed = uid.trim().to_ascii_uppercase();
            if !trimmed.is_empty() {
                if let Some(idx) = raw.index {
                    by_index.entry(idx).or_insert_with(|| trimmed.clone());
                }
                let ench_lvl = parse_enchantment_from_item_id(&trimmed);
                if ench_lvl > 0 {
                    let clean_base = strip_enchantment_from_item_id(&trimmed);
                    let entry = seen_max_ench.entry(clean_base).or_insert(0);
                    if ench_lvl > *entry {
                        *entry = ench_lvl;
                    }
                }
            }
            if !trimmed.is_empty()
                && !trimmed.contains('@')
                && strip_resource_level_suffix(&trimmed).is_none()
            {
                if let Some(ref n) = raw.localized_names {
                    let en = n.en_us.as_deref().unwrap_or("").trim();
                    let es = n.es_es.as_deref().unwrap_or("").trim();
                    let (eff_en, eff_es) = match (!en.is_empty(), !es.is_empty()) {
                        (true, true) => (en, es),
                        (true, false) => (en, en),
                        (false, true) => (es, es),
                        (false, false) => continue,
                    };
                    if is_tradable_catalog_item(&trimmed, eff_en, eff_es) {
                        base_ids.insert(trimmed);
                    }
                }
            }
        }
    }
    let has_full_enchant_dump = seen_max_ench.len() >= 100;

    let mut seen: HashSet<String> = HashSet::with_capacity(base_ids.len());
    let mut items = Vec::with_capacity(base_ids.len());

    for raw in raw_items {
        let Some(uid_raw) = raw.unique_name else {
            continue;
        };
        let item_id = uid_raw.trim().to_ascii_uppercase();
        if item_id.is_empty() {
            continue;
        }
        // Skip @1..@4 and _LEVEL1..4 duplicates when the base item is already present.
        if is_redundant_enchanted_variant(&item_id, &base_ids) {
            continue;
        }
        let (name_en, name_es) = if let Some((sigil_en, sigil_es)) = royal_sigil_display_names(&item_id) {
            (sigil_en.to_string(), sigil_es.to_string())
        } else {
            let Some(names) = raw.localized_names else {
                continue;
            };
            let en_opt = names
                .en_us
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let es_opt = names
                .es_es
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            match (en_opt, es_opt) {
                (Some(en), Some(es)) => (en, es),
                (Some(en), None) => (en.clone(), en),
                (None, Some(es)) => (es.clone(), es),
                (None, None) => continue,
            }
        };

        if !is_tradable_catalog_item(&item_id, &name_en, &name_es) {
            continue;
        }

        if !seen.insert(item_id.clone()) {
            continue;
        }

        let tier = parse_tier_from_item_id(&item_id);
        let category = infer_category(&item_id).to_string();
        let supports_quality = item_supports_quality(&item_id);
        let rule_max = item_max_enchantment(&item_id);
        let max_enchantment = if rule_max == 0 {
            0
        } else if has_full_enchant_dump {
            seen_max_ench.get(&item_id).copied().unwrap_or(0).min(rule_max)
        } else {
            rule_max
        };
        let supports_enchantment = max_enchantment > 0;

        items.push(CatalogItem {
            item_id,
            name_en,
            name_es,
            category,
            tier,
            supports_quality,
            supports_enchantment,
            max_enchantment,
        });
    }

    Ok((items, by_index))
}

pub fn parse_ao_items_json(raw_json: &str) -> Result<Vec<CatalogItem>, serde_json::Error> {
    parse_ao_items_and_indices(raw_json).map(|(items, _)| items)
}

fn load_index_cache_file(path: &Path) -> Option<HashMap<i32, String>> {
    let raw = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

fn save_index_cache_file(path: &Path, map: &HashMap<i32, String>) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp_path = path.with_extension("json.tmp");
    let json = serde_json::to_string(map)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    std::fs::write(&tmp_path, json)?;
    std::fs::rename(tmp_path, path)?;
    Ok(())
}

fn load_world_zones_cache_file(path: &Path) -> Option<HashMap<String, WorldZone>> {
    let raw = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

fn save_world_zones_cache_file(
    path: &Path,
    map: &HashMap<String, WorldZone>,
) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp_path = path.with_extension("json.tmp");
    let json = serde_json::to_string(map)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    std::fs::write(&tmp_path, json)?;
    std::fs::rename(tmp_path, path)?;
    Ok(())
}

/// Parses Albion Online `formatted/world.json` from ao-bin-dumps into a cluster ID -> display name map.
pub fn parse_ao_world_json(raw_json: &str) -> Result<HashMap<String, WorldZone>, serde_json::Error> {
    let raw_clusters: Vec<RawAoWorldCluster> = serde_json::from_str(raw_json)?;
    let mut map = HashMap::with_capacity(raw_clusters.len());
    for cluster in raw_clusters {
        let Some(index) = cluster
            .index
            .map(|s| s.trim().to_ascii_uppercase())
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let label = cluster
            .display_string
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                cluster
                    .unique_name
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            });
        if let Some(name) = label {
            let tier = cluster.tier.as_deref()
                .and_then(|s| s.trim().trim_start_matches(['t', 'T']).parse::<u8>().ok())
                .filter(|t| (1..=8).contains(t))
                .or_else(|| cluster.unique_name.as_deref().and_then(cluster_tier));
            let zone = match tier {
                Some(tier) => WorldZone::Tiered { name: name.into(), tier },
                None => WorldZone::Name(name.into()),
            };
            map.insert(index, zone);
        }
    }
    Ok(map)
}

/// Offline world cluster fallback for cities, portals, and common zones before the full
/// remote `world.json` finishes syncing.
pub fn bundled_fallback_world_zones() -> HashMap<String, WorldZone> {
    HashMap::from([
        ("0000".to_string(), "Swamp Cross".to_string()),
        ("0007".to_string(), "Thetford".to_string()),
        ("0301".to_string(), "Thetford Portal".to_string()),
        ("1000".to_string(), "Forest Cross".to_string()),
        ("1002".to_string(), "Lymhurst".to_string()),
        ("1301".to_string(), "Lymhurst Portal".to_string()),
        ("2000".to_string(), "Steppe Cross".to_string()),
        ("2004".to_string(), "Bridgewatch".to_string()),
        ("2301".to_string(), "Bridgewatch Portal".to_string()),
        ("3000".to_string(), "Highland Cross".to_string()),
        ("3003".to_string(), "Black Market".to_string()),
        ("3005".to_string(), "Caerleon".to_string()),
        ("3008".to_string(), "Martlock".to_string()),
        ("3301".to_string(), "Martlock Portal".to_string()),
        ("4000".to_string(), "Mountain Cross".to_string()),
        ("4002".to_string(), "Fort Sterling".to_string()),
        ("4301".to_string(), "Fort Sterling Portal".to_string()),
        ("4313".to_string(), "Avalanche Incline".to_string()),
        ("4314".to_string(), "Avalanche Ravine".to_string()),
        ("4315".to_string(), "Cathedral of Light".to_string()),
        ("4316".to_string(), "Driftwood Glen".to_string()),
        ("4317".to_string(), "Unhallowed Cloister".to_string()),
        ("5000".to_string(), "Brecilien".to_string()),
        ("5003".to_string(), "Brecilien".to_string()),
    ]).into_iter().map(|(id, name)| (id, WorldZone::Name(name))).collect()
}

/// Small offline index fallback for starter resources & artifact drops before the full remote
/// item table finishes syncing.
pub fn bundled_fallback_item_indices() -> HashMap<i32, String> {
    HashMap::from([
        (754, "T1_ROCK".to_string()),
        (755, "T2_ROCK".to_string()),
        (756, "T3_ROCK".to_string()),
        (757, "T4_ROCK".to_string()),
        (434, "T1_WOOD".to_string()),
        (366, "T4_RUNE".to_string()),
        (367, "T5_RUNE".to_string()),
        (368, "T6_RUNE".to_string()),
        (369, "T7_RUNE".to_string()),
        (370, "T8_RUNE".to_string()),
        (371, "T4_SOUL".to_string()),
        (372, "T5_SOUL".to_string()),
        (373, "T6_SOUL".to_string()),
        (374, "T7_SOUL".to_string()),
        (375, "T8_SOUL".to_string()),
        (376, "T4_RELIC".to_string()),
        (377, "T5_RELIC".to_string()),
        (378, "T6_RELIC".to_string()),
        (379, "T7_RELIC".to_string()),
        (380, "T8_RELIC".to_string()),
    ])
}

fn load_cache_file(path: &Path) -> Option<(Vec<CatalogItem>, i64)> {
    let raw = std::fs::read_to_string(path).ok()?;
    let parsed: CachedCatalogFile = serde_json::from_str(&raw).ok()?;
    if parsed.version != CATALOG_CACHE_VERSION {
        return None;
    }
    Some((parsed.items, parsed.updated_at))
}

fn save_cache_file(path: &Path, items: &[CatalogItem], updated_at: i64) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let payload = CachedCatalogFile {
        version: CATALOG_CACHE_VERSION,
        updated_at,
        items: items.to_vec(),
    };
    let tmp_path = path.with_extension("json.tmp");
    let json = serde_json::to_string(&payload)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    std::fs::write(&tmp_path, json)?;
    std::fs::rename(tmp_path, path)?;
    Ok(())
}

/// Compact offline fallback catalog covering popular T4–T8 items in ES and EN.
pub fn bundled_fallback_catalog() -> Vec<CatalogItem> {
    let items = [
        ("T8_2H_CLEAVER_HELL", "Elder's Carving Sword", "Espada tallada del anciano", "Weapon", 8),
        ("T7_2H_CLEAVER_HELL", "Grandmaster's Carving Sword", "Espada tallada del gran maestro", "Weapon", 7),
        ("T6_2H_CLEAVER_HELL", "Master's Carving Sword", "Espada tallada del maestro", "Weapon", 6),
        ("T5_2H_CLEAVER_HELL", "Expert's Carving Sword", "Espada tallada del experto", "Weapon", 5),
        ("T4_2H_CLEAVER_HELL", "Adept's Carving Sword", "Espada tallada del adepto", "Weapon", 4),
        ("T8_BAG", "Elder's Bag", "Bolsa del anciano", "Bag", 8),
        ("T7_BAG", "Grandmaster's Bag", "Bolsa del gran maestro", "Bag", 7),
        ("T6_BAG", "Master's Bag", "Bolsa del maestro", "Bag", 6),
        ("T5_BAG", "Expert's Bag", "Bolsa del experto", "Bag", 5),
        ("T4_BAG", "Adept's Bag", "Bolsa del adepto", "Bag", 4),
        ("T8_CAPEITEM_FW_MARTLOCK", "Elder's Martlock Cape", "Capa de Martlock del anciano", "Cape", 8),
        ("T6_CAPEITEM_FW_MARTLOCK", "Master's Martlock Cape", "Capa de Martlock del maestro", "Cape", 6),
        ("T4_CAPEITEM_FW_MARTLOCK", "Adept's Martlock Cape", "Capa de Martlock del adepto", "Cape", 4),
        ("T8_CAPEITEM_FW_FORTSTERLING", "Elder's Fort Sterling Cape", "Capa de Fort Sterling del anciano", "Cape", 8),
        ("T8_CAPEITEM_FW_LYMHURST", "Elder's Lymhurst Cape", "Capa de Lymhurst del anciano", "Cape", 8),
        ("T8_CAPEITEM_FW_BRECILIEN", "Elder's Brecilien Cape", "Capa de Brecilien del anciano", "Cape", 8),
        ("T8_CAPEITEM_UNDEAD", "Elder's Undead Cape", "Capa de no muerto del anciano", "Cape", 8),
        ("T8_CAPEITEM_DEMON", "Elder's Demon Cape", "Capa demoníaca del anciano", "Cape", 8),
        ("T8_CAPE", "Elder's Cape", "Capa del anciano", "Cape", 8),
        ("T8_2H_SCYTHE_HELL", "Elder's Infernal Scythe", "Guadaña infernal del anciano", "Weapon", 8),
        ("T8_2H_AXE_AVALON", "Elder's Realmbreaker", "Romperreinos del anciano", "Weapon", 8),
        ("T6_2H_AXE_AVALON", "Master's Realmbreaker", "Romperreinos del maestro", "Weapon", 6),
        ("T8_MAIN_CURSEDSTAFF_AVALON", "Elder's Shadowcaller", "Invocador de sombras del anciano", "Weapon", 8),
        ("T6_MAIN_CURSEDSTAFF_AVALON", "Master's Shadowcaller", "Invocador de sombras del maestro", "Weapon", 6),
        ("T8_2H_MACE_MORGANA", "Elder's Camlann Mace", "Maza de Camlann del anciano", "Weapon", 8),
        ("T8_MAIN_MACE_HELL", "Elder's Incubus Mace", "Maza de íncubo del anciano", "Weapon", 8),
        ("T8_2H_HAMMER_AVALON", "Elder's Hand of Justice", "Mano de la justicia del anciano", "Weapon", 8),
        ("T8_2H_RAM_KEEPER", "Elder's Grovekeeper", "Guardabosques del anciano", "Weapon", 8),
        ("T8_2H_HOLYSTAFF_HELL", "Elder's Fallen Staff", "Bastón caído del anciano", "Weapon", 8),
        ("T8_2H_NATURESTAFF_HELL", "Elder's Blight Staff", "Bastón de plaga del anciano", "Weapon", 8),
        ("T8_2H_ENIGMATICORB_MORGANA", "Elder's Malevolent Locus", "Locus malévolo del anciano", "Weapon", 8),
        ("T8_2H_ARCANE_RINGPAIR_AVALON", "Elder's Astral Staff", "Bastón astral del anciano", "Weapon", 8),
        ("T8_2H_LONGBOW", "Elder's Longbow", "Arco largo del anciano", "Weapon", 8),
        ("T8_2H_BOW_KEEPER", "Elder's Bow of Badon", "Arco de Badon del anciano", "Weapon", 8),
        ("T8_2H_FROSTSTAFF_CRYSTAL", "Elder's Permafrost Prism", "Prisma de escarcha del anciano", "Weapon", 8),
        ("T8_2H_FIRESTAFF_HELL", "Elder's Brimstone Staff", "Bastón de azufre del anciano", "Weapon", 8),
        ("T8_2H_CROSSBOW_CANNON_AVALON", "Elder's Energy Shaper", "Modelador de energía del anciano", "Weapon", 8),
        ("T8_2H_DUALCROSSBOW_HELL", "Elder's Boltcasters", "Lanzavirotes del anciano", "Weapon", 8),
        ("T8_MAIN_DAGGER_HELL", "Elder's Demonfang", "Colmillo demoníaco del anciano", "Weapon", 8),
        ("T8_2H_DUALSICKLE_UNDEAD", "Elder's Deathgivers", "Dagas de la muerte del anciano", "Weapon", 8),
        ("T8_MAIN_SPEAR_KEEPER", "Elder's Heron Spear", "Lanza de garza del anciano", "Weapon", 8),
        ("T8_2H_TRIDENT_UNDEAD", "Elder's Trinity Spear", "Lanza de la trinidad del anciano", "Weapon", 8),
        ("T8_2H_KNUCKLES_AVALON", "Elder's Fists of Avalon", "Puños de Ávalon del anciano", "Weapon", 8),
        ("T8_2H_KNUCKLES_HELL", "Elder's Hellfire Hands", "Manos de fuego infernal del anciano", "Weapon", 8),
        ("T8_2H_SHAPESHIFTER_SET1", "Elder's Prowling Staff", "Bastón acechador del anciano", "Weapon", 8),
        ("T8_2H_SHAPESHIFTER_HELL", "Elder's Hellspawn Staff", "Bastón engendro infernal del anciano", "Weapon", 8),
        ("T8_ARMOR_PLATE_SET2", "Elder's Knight Armor", "Armadura de caballero del anciano", "Armor", 8),
        ("T8_ARMOR_PLATE_SET3", "Elder's Guardian Armor", "Armadura de guardián del anciano", "Armor", 8),
        ("T8_ARMOR_PLATE_UNDEAD", "Elder's Judicator Armor", "Armadura de judicador del anciano", "Armor", 8),
        ("T8_HEAD_PLATE_SET2", "Elder's Knight Helmet", "Casco de caballero del anciano", "Head", 8),
        ("T8_SHOES_PLATE_SET2", "Elder's Knight Boots", "Botas de caballero del anciano", "Shoes", 8),
        ("T8_ARMOR_CLOTH_SET2", "Elder's Cleric Robe", "Túnica de clérigo del anciano", "Armor", 8),
        ("T6_ARMOR_CLOTH_SET2", "Master's Cleric Robe", "Túnica de clérigo del maestro", "Armor", 6),
        ("T4_ARMOR_CLOTH_SET2", "Adept's Cleric Robe", "Túnica de clérigo del adepto", "Armor", 4),
        ("T8_HEAD_CLOTH_MORGANA", "Elder's Fiend Cowl", "Hábito demoníaco del anciano", "Head", 8),
        ("T8_SHOES_CLOTH_SET2", "Elder's Cleric Sandals", "Sandalias de clérigo del anciano", "Shoes", 8),
        ("T8_ARMOR_LEATHER_MORGANA", "Elder's Stalker Jacket", "Chaqueta de acechador del anciano", "Armor", 8),
        ("T8_ARMOR_LEATHER_SET3", "Elder's Assassin Jacket", "Chaqueta de asesino del anciano", "Armor", 8),
        ("T8_HEAD_LEATHER_SET3", "Elder's Assassin Hood", "Capucha de asesino del anciano", "Head", 8),
        ("T8_SHOES_LEATHER_SET3", "Elder's Assassin Shoes", "Zapatos de asesino del anciano", "Shoes", 8),
        ("T8_OFF_SHIELD", "Elder's Shield", "Escudo del anciano", "Off-Hand", 8),
        ("T8_OFF_BOOK", "Elder's Tome of Spells", "Tomo de hechizos del anciano", "Off-Hand", 8),
        ("T8_OFF_TORCH", "Elder's Torch", "Antorcha del anciano", "Off-Hand", 8),
        ("T8_OFF_HORN_KEEPER", "Elder's Mistcaller", "Llamador de niebla del anciano", "Off-Hand", 8),
        ("T8_OFF_CENSER_AVALON", "Elder's Celestial Censer", "Incensario celestial del anciano", "Off-Hand", 8),
        ("T8_OFF_DEMONSKULL_HELL", "Elder's Muisak", "Muisak del anciano", "Off-Hand", 8),
        ("T6_MOUNT_DIREWOLF", "Saddled Direwolf", "Huargo ensillado", "Mount", 6),
        ("T5_MOUNT_COUGAR_KEEPER", "Swiftclaw", "Garrapresta", "Mount", 5),
        ("T4_MOUNT_HORSE", "Adept's Riding Horse", "Caballo de montar del adepto", "Mount", 4),
        ("T6_MOUNT_OX", "Master's Transport Ox", "Buey de transporte del maestro", "Mount", 6),
        ("T7_MOUNT_DIREBOAR", "Grandmaster's Saddled Direboar", "Jabalí temible ensillado", "Mount", 7),
        ("T8_MOUNT_MAMMOTH_TRANSPORT", "Elder's Transport Mammoth", "Mamut de transporte del anciano", "Mount", 8),
        ("T8_MOUNT_ARMORED_HORSE", "Elder's Armored Horse", "Caballo blindado del anciano", "Mount", 8),
        ("T5_MOUNT_ARMORED_HORSE", "Expert's Armored Horse", "Caballo blindado del experto", "Mount", 5),
        ("T1_FACTION_FOREST_TOKEN_1", "Treeheart", "Corazón de árbol", "Resource", 1),
        ("T1_FACTION_HIGHLAND_TOKEN_1", "Rockheart", "Corazón de roca", "Resource", 1),
        ("T1_FACTION_STEPPE_TOKEN_1", "Beastheart", "Corazón de bestia", "Resource", 1),
        ("T1_FACTION_MOUNTAIN_TOKEN_1", "Mountainheart", "Corazón de montaña", "Resource", 1),
        ("T1_FACTION_SWAMP_TOKEN_1", "Vineheart", "Corazón de vid", "Resource", 1),
        ("T1_FACTION_CAERLEON_TOKEN_1", "Shadowheart", "Corazón de sombra", "Resource", 1),
        ("QUESTITEM_TOKEN_ROYAL_T4", "Adept's Royal Sigil", "Sello real del adepto", "Resource", 4),
        ("QUESTITEM_TOKEN_ROYAL_T5", "Expert's Royal Sigil", "Sello real del experto", "Resource", 5),
        ("QUESTITEM_TOKEN_ROYAL_T6", "Master's Royal Sigil", "Sello real del maestro", "Resource", 6),
        ("QUESTITEM_TOKEN_ROYAL_T7", "Grandmaster's Royal Sigil", "Sello real del gran maestro", "Resource", 7),
        ("QUESTITEM_TOKEN_ROYAL_T8", "Elder's Royal Sigil", "Sello real del anciano", "Resource", 8),
        ("T4_SKILLBOOK_STANDARD", "Tome of Insight", "Tomo de conocimiento", "Consumable", 4),
        ("T6_POTION_HEAL", "Major Healing Potion", "Poción curativa mayor", "Consumable", 6),
        ("T7_POTION_STONESKIN", "Major Resistance Potion", "Poción de resistencia mayor", "Consumable", 7),
        ("T8_POTION_REVIVE", "Major Gigantify Potion", "Poción de agigantamiento mayor", "Consumable", 8),
        ("T8_MEAL_STEW", "Beef Stew", "Estofado de ternera", "Consumable", 8),
        ("T7_MEAL_OMELETTE", "Pork Omelette", "Tortilla de cerdo", "Consumable", 7),
        // Enchanted food & potion secondary ingredients (Fish Sauces & Arcane Extracts) + staples
        ("T1_FISHSAUCE_LEVEL1", "Basic Fish Sauce", "Salsa de pescado básica", "Resource", 1),
        ("T1_FISHSAUCE_LEVEL2", "Fancy Fish Sauce", "Salsa de pescado elegante", "Resource", 1),
        ("T1_FISHSAUCE_LEVEL3", "Special Fish Sauce", "Salsa de pescado especial", "Resource", 1),
        ("T1_ALCHEMY_EXTRACT_LEVEL1", "Basic Arcane Extract", "Extracto arcano básico", "Resource", 1),
        ("T1_ALCHEMY_EXTRACT_LEVEL2", "Refined Arcane Extract", "Extracto arcano refinado", "Resource", 1),
        ("T1_ALCHEMY_EXTRACT_LEVEL3", "Pure Arcane Extract", "Extracto arcano puro", "Resource", 1),
        ("T8_MEAT", "Raw Beef", "Ternera cruda", "Resource", 8),
        ("T8_PUMPKIN", "Pumpkin", "Calabaza", "Resource", 8),
        ("T4_BREAD", "Bread", "Pan", "Resource", 4),
        ("T7_CORN", "Bundle of Corn", "Manojo de maíz", "Resource", 7),
        ("T7_MEAT", "Raw Pork", "Cerdo crudo", "Resource", 7),
        ("T5_EGG", "Goose Eggs", "Huevos de ganso", "Resource", 5),
        ("T6_EGG", "Goose Eggs", "Huevos de ganso", "Resource", 6),
        ("T6_MILK", "Sheep's Milk", "Leche de oveja", "Resource", 6),
        ("T6_FOXGLOVE", "Elusive Foxglove", "Dedalera esquiva", "Resource", 6),
        ("T7_MULLEIN", "Firetouched Mullein", "Gordolobo tocado por fuego", "Resource", 7),
        ("T8_YARROW", "Ghoul Yarrow", "Milenrama necrófaga", "Resource", 8),
        ("T6_ALCOHOL", "Potato Schnapps", "Aguardiente de patata", "Resource", 6),
        ("T7_ALCOHOL", "Corn Hooch", "Licor de maíz", "Resource", 7),
        ("T8_ALCOHOL", "Pumpkin Moonshine", "Destilado de calabaza", "Resource", 8),
        ("T4_RUNE", "Adept's Rune", "Runa del adepto", "Resource", 4),
        ("T5_RUNE", "Expert's Rune", "Runa del experto", "Resource", 5),
        ("T6_RUNE", "Master's Rune", "Runa del maestro", "Resource", 6),
        ("T7_RUNE", "Grandmaster's Rune", "Runa del gran maestro", "Resource", 7),
        ("T8_RUNE", "Elder's Rune", "Runa del anciano", "Resource", 8),
        ("T4_SOUL", "Adept's Soul", "Alma del adepto", "Resource", 4),
        ("T5_SOUL", "Expert's Soul", "Alma del experto", "Resource", 5),
        ("T6_SOUL", "Master's Soul", "Alma del maestro", "Resource", 6),
        ("T7_SOUL", "Grandmaster's Soul", "Alma del gran maestro", "Resource", 7),
        ("T8_SOUL", "Elder's Soul", "Alma del anciano", "Resource", 8),
        ("T4_RELIC", "Adept's Relic", "Reliquia del adepto", "Resource", 4),
        ("T5_RELIC", "Expert's Relic", "Reliquia del experto", "Resource", 5),
        ("T6_RELIC", "Master's Relic", "Reliquia del maestro", "Resource", 6),
        ("T7_RELIC", "Grandmaster's Relic", "Reliquia del gran maestro", "Resource", 7),
        ("T8_RELIC", "Elder's Relic", "Reliquia del anciano", "Resource", 8),
        // Starter gathering resources so live stone/wood pickup has immediate ES/EN labels offline
        ("T1_ROCK", "Rough Stone", "Piedra tosca", "Resource", 1),
        ("T2_ROCK", "Limestone", "Caliza", "Resource", 2),
        ("T3_ROCK", "Sandstone", "Arenisca", "Resource", 3),
        ("T1_WOOD", "Rough Logs", "Troncos toscos", "Resource", 1),
        // Core raw & refined resources (T4–T8) so offline searches for "mineral" / "ore" / "wood" / etc. work immediately
        ("T4_ORE", "Iron Ore", "Mineral de hierro", "Resource", 4),
        ("T5_ORE", "Titanium Ore", "Mineral de titanio", "Resource", 5),
        ("T6_ORE", "Runite Ore", "Mineral de runita", "Resource", 6),
        ("T7_ORE", "Meteorite Ore", "Mineral de meteorito", "Resource", 7),
        ("T8_ORE", "Adamantium Ore", "Mineral de adamantio", "Resource", 8),
        ("T4_METALBAR", "Steel Bar", "Lingote de acero", "Resource", 4),
        ("T5_METALBAR", "Titanium Steel Bar", "Lingote de acero de titanio", "Resource", 5),
        ("T6_METALBAR", "Runite Steel Bar", "Lingote de acero de runita", "Resource", 6),
        ("T7_METALBAR", "Meteorite Steel Bar", "Lingote de acero de meteorito", "Resource", 7),
        ("T8_METALBAR", "Adamantium Steel Bar", "Lingote de acero de adamantio", "Resource", 8),
        ("T4_WOOD", "Pine Logs", "Troncos de pino", "Resource", 4),
        ("T5_WOOD", "Cedar Logs", "Troncos de cedro", "Resource", 5),
        ("T6_WOOD", "Bloodoak Logs", "Troncos de roble sangriento", "Resource", 6),
        ("T7_WOOD", "Ashenbark Logs", "Troncos de corteza cenicienta", "Resource", 7),
        ("T8_WOOD", "Whitewood Logs", "Troncos de madera blanca", "Resource", 8),
        ("T4_PLANKS", "Pine Planks", "Tablones de pino", "Resource", 4),
        ("T6_PLANKS", "Bloodoak Planks", "Tablones de roble sangriento", "Resource", 6),
        ("T8_PLANKS", "Whitewood Planks", "Tablones de madera blanca", "Resource", 8),
        ("T4_FIBER", "Hemp", "Cáñamo", "Resource", 4),
        ("T6_FIBER", "Amberleaf Cotton", "Algodón hoja ámbar", "Resource", 6),
        ("T8_FIBER", "Ghost Hemp", "Cáñamo fantasma", "Resource", 8),
        ("T4_CLOTH", "Fine Cloth", "Tela fina", "Resource", 4),
        ("T6_CLOTH", "Lavish Cloth", "Tela lujosa", "Resource", 6),
        ("T8_CLOTH", "Baroque Cloth", "Tela barroca", "Resource", 8),
        ("T4_HIDE", "Medium Hide", "Piel mediana", "Resource", 4),
        ("T6_HIDE", "Robust Hide", "Piel robusta", "Resource", 6),
        ("T8_HIDE", "Resilient Hide", "Piel resistente", "Resource", 8),
        ("T4_LEATHER", "Worked Leather", "Cuero trabajado", "Resource", 4),
        ("T6_LEATHER", "Reinforced Leather", "Cuero reforzado", "Resource", 6),
        ("T8_LEATHER", "Fortified Leather", "Cuero fortificado", "Resource", 8),
        ("T4_ROCK", "Travertine", "Travertino", "Resource", 4),
        ("T6_ROCK", "Slate", "Pizarra", "Resource", 6),
        ("T8_ROCK", "Marble", "Mármol", "Resource", 8),
        ("T4_STONEBLOCK", "Travertine Block", "Bloque de travertino", "Resource", 4),
        ("T6_STONEBLOCK", "Slate Block", "Bloque de pizarra", "Resource", 6),
        ("T8_STONEBLOCK", "Marble Block", "Bloque de mármol", "Resource", 8),
        ("T4_2H_TOOL_TRACKING", "Adept's Tracking Toolkit", "Kit de rastreo del adepto", "Tool", 4),
        ("T5_2H_TOOL_TRACKING", "Expert's Tracking Toolkit", "Kit de rastreo del experto", "Tool", 5),
        ("T6_2H_TOOL_TRACKING", "Master's Tracking Toolkit", "Kit de rastreo del maestro", "Tool", 6),
        ("T7_2H_TOOL_TRACKING", "Grandmaster's Tracking Toolkit", "Kit de rastreo del gran maestro", "Tool", 7),
        ("T8_2H_TOOL_TRACKING", "Elder's Tracking Toolkit", "Kit de rastreo del anciano", "Tool", 8),
        ("T8_2H_TOOL_PICK", "Elder's Pickaxe", "Pico del anciano", "Tool", 8),
        ("T8_2H_TOOL_AXE", "Elder's Axe", "Hacha del anciano", "Tool", 8),
        ("T8_2H_TOOL_SICKLE", "Elder's Sickle", "Hoz del anciano", "Tool", 8),
        ("T8_2H_TOOL_KNIFE", "Elder's Skinning Knife", "Cuchillo de desollador del anciano", "Tool", 8),
        ("T8_2H_TOOL_HAMMER", "Elder's Stone Hammer", "Martillo de piedra del anciano", "Tool", 8),
        ("T8_2H_TOOL_FISHINGROD", "Elder's Fishing Rod", "Caña de pescar del anciano", "Tool", 8),
        ("T8_JOURNAL_WARRIOR_EMPTY", "Blacksmith's Journal (Empty)", "Diario de herrero del anciano (vacío)", "Journal", 8),
        ("T8_SHARD_AVALONIAN", "Elder's Avalonian Shard", "Fragmento avaloniano del anciano", "Resource", 8),
    ];

    items
        .into_iter()
        .map(|(id, en, es, cat, tier)| {
            let max_enchantment = item_max_enchantment(id);
            CatalogItem {
                item_id: id.to_string(),
                name_en: en.to_string(),
                name_es: es.to_string(),
                category: cat.to_string(),
                tier,
                supports_quality: item_supports_quality(id),
                supports_enchantment: max_enchantment > 0,
                max_enchantment,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_AO_ITEMS_JSON: &str = r#"[
        {
            "UniqueName": "T4_BAG",
            "LocalizedNames": {
                "EN-US": "Adept's Bag",
                "ES-ES": "Bolsa del adepto"
            }
        },
        {
            "UniqueName": "T4_BAG@1",
            "LocalizedNames": {
                "EN-US": "Adept's Bag",
                "ES-ES": "Bolsa del adepto"
            }
        },
        {
            "UniqueName": "T8_BAG",
            "LocalizedNames": {
                "EN-US": "Elder's Bag",
                "ES-ES": "Bolsa del anciano"
            }
        },
        {
            "UniqueName": "T6_2H_CLEAVER_HELL",
            "LocalizedNames": {
                "EN-US": "Master's Carving Sword",
                "ES-ES": "Espada tallada del maestro"
            }
        },
        {
            "UniqueName": "T8_2H_CLEAVER_HELL",
            "LocalizedNames": {
                "EN-US": "Elder's Carving Sword",
                "ES-ES": "Espada tallada del anciano"
            }
        },
        {
            "UniqueName": "T8_2H_CLEAVER_HELL@3",
            "LocalizedNames": {
                "EN-US": "Elder's Carving Sword",
                "ES-ES": "Espada tallada del anciano"
            }
        },
        {
            "UniqueName": "T7_2H_HOLYSTAFF_HELL",
            "LocalizedNames": {
                "EN-US": "Grandmaster's Fallen Staff",
                "ES-ES": "Bastón caído del gran maestro"
            }
        },
        {
            "UniqueName": "T8_ORE_LEVEL1@1",
            "LocalizedNames": {
                "EN-US": "Uncommon Titanium Ore",
                "ES-ES": "Mineral de titanio poco común"
            }
        },
        {
            "UniqueName": "INTERNAL_NO_NAME",
            "LocalizedNames": null
        }
    ]"#;

    #[test]
    fn parses_ao_bin_dumps_deduplicating_base_enchantments_and_skipping_unnamed() {
        let parsed = parse_ao_items_json(SAMPLE_AO_ITEMS_JSON).expect("valid items.json");
        let ids: Vec<&str> = parsed.iter().map(|i| i.item_id.as_str()).collect();
        assert!(ids.contains(&"T4_BAG"));
        assert!(ids.contains(&"T8_BAG"));
        assert!(ids.contains(&"T6_2H_CLEAVER_HELL"));
        assert!(ids.contains(&"T8_2H_CLEAVER_HELL"));
        assert!(ids.contains(&"T7_2H_HOLYSTAFF_HELL"));
        // Enchanted resource with distinct base name (T8_ORE_LEVEL1 not a base item) is retained
        assert!(ids.contains(&"T8_ORE_LEVEL1@1"));
        // Redundant @1 / @3 gear variants are deduplicated
        assert!(!ids.contains(&"T4_BAG@1"));
        assert!(!ids.contains(&"T8_2H_CLEAVER_HELL@3"));
        // Unnamed internal entries are ignored
        assert!(!ids.contains(&"INTERNAL_NO_NAME"));
    }

    #[test]
    fn searches_by_spanish_and_english_names_including_accents_and_tokens() {
        let items = parse_ao_items_json(SAMPLE_AO_ITEMS_JSON).expect("valid");
        let catalog = ItemCatalog::new_in_memory(items, CatalogSource::Live);

        // Spanish search with diacritic-insensitive matching ("baston caido")
        let es_hits = catalog.search("baston caido", None, 10);
        assert_eq!(es_hits.len(), 1);
        assert_eq!(es_hits[0].item_id, "T7_2H_HOLYSTAFF_HELL");

        // Spanish multi-token search ("espada anciano")
        let es_token_hits = catalog.search("espada anciano", None, 10);
        assert_eq!(es_token_hits.len(), 1);
        assert_eq!(es_token_hits[0].item_id, "T8_2H_CLEAVER_HELL");

        // English search ("Carving Sword") returns both T8 and T6
        let en_hits = catalog.search("Carving Sword", None, 10);
        assert_eq!(en_hits.len(), 2);
        assert_eq!(en_hits[0].item_id, "T8_2H_CLEAVER_HELL");
        assert_eq!(en_hits[1].item_id, "T6_2H_CLEAVER_HELL");
    }

    #[test]
    fn filters_by_tier_and_resolves_enchanted_item_ids() {
        let items = parse_ao_items_json(SAMPLE_AO_ITEMS_JSON).expect("valid");
        let catalog = ItemCatalog::new_in_memory(items, CatalogSource::Live);

        // Filter bags to T4 only
        let t4_bags = catalog.search("bolsa", Some(4), 10);
        assert_eq!(t4_bags.len(), 1);
        assert_eq!(t4_bags[0].item_id, "T4_BAG");
        assert_eq!(t4_bags[0].tier, 4);

        // Filter Carving Sword to T6 only
        let t6_carving = catalog.search("carving", Some(6), 10);
        assert_eq!(t6_carving.len(), 1);
        assert_eq!(t6_carving[0].item_id, "T6_2H_CLEAVER_HELL");

        // Searching explicit enchanted ID promotes it with localized name + .2
        let ench_hits = catalog.search("T8_2H_CLEAVER_HELL@2", None, 10);
        assert!(!ench_hits.is_empty());
        assert_eq!(ench_hits[0].item_id, "T8_2H_CLEAVER_HELL@2");
        assert_eq!(ench_hits[0].name_es, "Espada tallada del anciano .2");
        assert_eq!(ench_hits[0].name_en, "Elder's Carving Sword .2");

        // Display name resolution works for enchanted IDs
        let (en, es) = catalog.resolve_display_names("T6_2H_CLEAVER_HELL@3");
        assert_eq!(en, "Master's Carving Sword .3");
        assert_eq!(es, "Espada tallada del maestro .3");
    }

    #[test]
    fn empty_query_respects_tier_filter() {
        let catalog = ItemCatalog::default();
        let t4_items = catalog.search("", Some(4), 10);
        assert!(!t4_items.is_empty());
        assert!(t4_items.iter().all(|item| item.tier == 4));

        let t8_items = catalog.search("", Some(8), 10);
        assert!(!t8_items.is_empty());
        assert!(t8_items.iter().all(|item| item.tier == 8));
    }

    #[test]
    fn persists_and_reloads_catalog_cache_on_disk() {
        let temp_dir = std::env::temp_dir().join(format!(
            "whiteledger_catalog_test_{}",
            uuid::Uuid::new_v4()
        ));
        let cache_path = temp_dir.join(CATALOG_CACHE_FILENAME);
        let items = parse_ao_items_json(SAMPLE_AO_ITEMS_JSON).expect("valid");
        let ts = 1_750_000_000;
        save_cache_file(&cache_path, &items, ts).expect("save cache");

        let reopened = ItemCatalog::open(&temp_dir);
        let st = reopened.status(None);
        assert_eq!(st.source, CatalogSource::Cached);
        assert_eq!(st.updated_at, Some(ts));
        assert_eq!(st.total_items, items.len());

        let hits = reopened.search("titanio", Some(8), 5);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].item_id, "T8_ORE_LEVEL1@1");
        assert!(!hits[0].supports_quality);

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn detects_non_quality_resources_and_preserves_equipment_quality() {
        // Resources & refined materials do not have quality 2-5
        assert!(!item_supports_quality("T4_ORE"));
        assert!(!item_supports_quality("T8_ORE_LEVEL1@1"));
        assert!(!item_supports_quality("T6_METALBAR"));
        assert!(!item_supports_quality("T5_WOOD"));
        assert!(!item_supports_quality("T7_PLANKS_LEVEL2@2"));
        assert!(!item_supports_quality("T4_FIBER"));
        assert!(!item_supports_quality("T6_CLOTH"));
        assert!(!item_supports_quality("T8_HIDE"));
        assert!(!item_supports_quality("T8_LEATHER"));
        assert!(!item_supports_quality("T4_ROCK"));
        assert!(!item_supports_quality("T8_STONEBLOCK"));
        assert!(!item_supports_quality("T8_POTION_REVIVE"));
        assert!(!item_supports_quality("T8_MEAL_STEW"));
        assert!(!item_supports_quality("T4_SKILLBOOK_STANDARD"));
        assert!(!item_supports_quality("T8_RUNE"));
        assert!(!item_supports_quality("T4_FACTION_FOREST_TOKEN_1"));
        assert!(!item_supports_quality("T8_ARTEFACT_2H_CLEAVER_HELL"));

        // Equipment (including cloth/leather/gatherer armor) DOES support quality
        assert!(item_supports_quality("T8_2H_CLEAVER_HELL"));
        assert!(item_supports_quality("T8_2H_CLEAVER_HELL@2"));
        assert!(item_supports_quality("T8_BAG"));
        assert!(item_supports_quality("T8_ARMOR_CLOTH_SET2"));
        assert!(item_supports_quality("T8_ARMOR_LEATHER_MORGANA"));
        assert!(item_supports_quality("T8_ARMOR_GATHERER_ORE"));
        assert!(item_supports_quality("T8_CAPEITEM_FW_MARTLOCK"));

        // Mounts are treated as non-quality items for clean AODP lookups
        assert!(!item_supports_quality("T7_MOUNT_DIREBOAR"));
        assert!(!item_supports_quality("T6_MOUNT_DIREWOLF"));

        // Fallback catalog includes minerals/ores for immediate ES/EN search
        let fallback = ItemCatalog::default();
        let es_mineral = fallback.search("mineral", None, 10);
        assert!(!es_mineral.is_empty());
        assert!(es_mineral.iter().all(|i| !i.supports_quality));
    }

    #[test]
    fn enforces_real_albion_enchantment_and_kit_quality_rules() {
        // Non-enchantable items
        assert!(!item_supports_enchantment("T7_MOUNT_DIREBOAR"));
        assert!(!item_supports_enchantment("T6_MOUNT_DIREWOLF"));
        assert!(!item_supports_enchantment("T8_MOUNT_MAMMOTH_TRANSPORT"));
        assert!(!item_supports_enchantment("T8_2H_TOOL_TRACKING"));
        assert!(!item_supports_enchantment("T6_TOOL_REPAIRKIT"));
        assert!(!item_supports_enchantment("T8_ARMOR_GATHERER_ORE"));
        assert!(!item_supports_enchantment("T8_CAPEITEM_FW_MARTLOCK_BP"));
        assert!(!item_supports_enchantment("T8_JOURNAL_WARRIOR_EMPTY"));
        assert!(!item_supports_enchantment("T4_SKILLBOOK_STANDARD"));
        assert!(!item_supports_enchantment("T8_ARTEFACT_2H_CLEAVER_HELL"));
        assert!(item_supports_enchantment("T8_ROCK"));
        assert!(!item_supports_enchantment("T8_STONEBLOCK"));
        assert!(!item_supports_enchantment("T8_RUNE"));
        assert!(!item_supports_enchantment("T8_SOUL"));
        assert!(!item_supports_enchantment("T8_RELIC"));

        // Kits/tools & mounts do not support quality filtering
        assert!(!item_supports_quality("T8_2H_TOOL_TRACKING"));
        assert!(!item_supports_quality("T6_TOOL_REPAIRKIT"));
        assert!(!item_supports_quality("T8_JOURNAL_WARRIOR_EMPTY"));
        assert!(!item_supports_quality("T7_MOUNT_DIREBOAR"));
        assert!(!item_supports_quality("T6_MOUNT_DIREWOLF"));

        // Enchantable gear and resources (with real Albion caps: food/potions cap at .3)
        assert_eq!(item_max_enchantment("T8_2H_CLEAVER_HELL"), 4);
        assert_eq!(item_max_enchantment("T8_BAG"), 4);
        assert_eq!(item_max_enchantment("T8_ORE"), 4);
        assert_eq!(item_max_enchantment("T8_METALBAR"), 4);
        assert_eq!(item_max_enchantment("T8_POTION_REVIVE"), 3);
        assert_eq!(item_max_enchantment("T8_MEAL_STEW"), 3);
        assert_eq!(build_enchanted_item_id("T8_MEAL_STEW", 4), "T8_MEAL_STEW@3");

        // Sanitizer strips invalid enchantment from mounts and kits
        assert_eq!(
            sanitize_market_item_id("T7_MOUNT_DIREBOAR@2"),
            "T7_MOUNT_DIREBOAR"
        );
        assert_eq!(
            sanitize_market_item_id("T8_2H_TOOL_TRACKING@3"),
            "T8_2H_TOOL_TRACKING"
        );
        assert_eq!(
            sanitize_market_item_id("T8_2H_CLEAVER_HELL@2"),
            "T8_2H_CLEAVER_HELL@2"
        );

        // Resource level display name resolves cleanly against fallback catalog
        let fallback = ItemCatalog::default();
        let (en, es) = fallback.resolve_display_names("T8_ORE_LEVEL2@2");
        assert_eq!(en, "Adamantium Ore .2");
        assert_eq!(es, "Mineral de adamantio .2");
    }

    #[test]
    fn builds_and_sanitizes_enchanted_resource_vs_gear_ids() {
        // Enchantable raw & refined resources MUST use _LEVEL{e}@{e}
        assert_eq!(build_enchanted_item_id("T5_ORE", 0), "T5_ORE");
        assert_eq!(build_enchanted_item_id("T5_ORE", 1), "T5_ORE_LEVEL1@1");
        assert_eq!(build_enchanted_item_id("T6_METALBAR", 2), "T6_METALBAR_LEVEL2@2");
        assert_eq!(build_enchanted_item_id("T7_WOOD", 3), "T7_WOOD_LEVEL3@3");
        assert_eq!(build_enchanted_item_id("T8_PLANKS", 4), "T8_PLANKS_LEVEL4@4");
        assert_eq!(build_enchanted_item_id("T4_FIBER", 1), "T4_FIBER_LEVEL1@1");
        assert_eq!(build_enchanted_item_id("T5_CLOTH", 2), "T5_CLOTH_LEVEL2@2");
        assert_eq!(build_enchanted_item_id("T6_HIDE", 3), "T6_HIDE_LEVEL3@3");
        assert_eq!(build_enchanted_item_id("T8_LEATHER", 4), "T8_LEATHER_LEVEL4@4");

        // Re-enchanting an already enchanted resource switches cleanly without doubling suffixes
        assert_eq!(build_enchanted_item_id("T5_ORE_LEVEL1@1", 2), "T5_ORE_LEVEL2@2");
        assert_eq!(build_enchanted_item_id("T5_ORE_LEVEL1@1", 0), "T5_ORE");

        // Regular gear, bags, capes, food, potions use @{e}
        assert_eq!(build_enchanted_item_id("T8_2H_CLEAVER_HELL", 0), "T8_2H_CLEAVER_HELL");
        assert_eq!(build_enchanted_item_id("T8_2H_CLEAVER_HELL", 1), "T8_2H_CLEAVER_HELL@1");
        assert_eq!(build_enchanted_item_id("T8_2H_CLEAVER_HELL", 2), "T8_2H_CLEAVER_HELL@2");
        assert_eq!(build_enchanted_item_id("T8_BAG", 3), "T8_BAG@3");
        assert_eq!(build_enchanted_item_id("T8_CAPEITEM_FW_MARTLOCK", 1), "T8_CAPEITEM_FW_MARTLOCK@1");
        assert_eq!(build_enchanted_item_id("T8_POTION_REVIVE", 1), "T8_POTION_REVIVE@1");
        assert_eq!(build_enchanted_item_id("T8_MEAL_STEW", 3), "T8_MEAL_STEW@3");

        // Non-enchantable items strip enchantment completely
        assert_eq!(build_enchanted_item_id("T6_MOUNT_DIREWOLF", 2), "T6_MOUNT_DIREWOLF");
        assert_eq!(build_enchanted_item_id("T8_2H_TOOL_TRACKING", 3), "T8_2H_TOOL_TRACKING");
        assert_eq!(build_enchanted_item_id("T6_ROCK", 1), "T6_ROCK_LEVEL1@1");
        assert_eq!(build_enchanted_item_id("T6_STONEBLOCK", 2), "T6_STONEBLOCK");
        assert_eq!(build_enchanted_item_id("T3_ORE", 1), "T3_ORE");

        // Sanitizer repairs buggy T5_ORE@1 / T6_METALBAR@2 / bare _LEVEL1 inputs into canonical AODP IDs
        assert_eq!(sanitize_market_item_id("T5_ORE@1"), "T5_ORE_LEVEL1@1");
        assert_eq!(sanitize_market_item_id("T6_METALBAR@2"), "T6_METALBAR_LEVEL2@2");
        assert_eq!(sanitize_market_item_id("T5_ORE_LEVEL1"), "T5_ORE_LEVEL1@1");
        assert_eq!(sanitize_market_item_id("T5_ORE_LEVEL2@2"), "T5_ORE_LEVEL2@2");
        assert_eq!(sanitize_market_item_id("T8_2H_CLEAVER_HELL@2"), "T8_2H_CLEAVER_HELL@2");
        assert_eq!(sanitize_market_item_id("T8_2H_CLEAVER_HELL@0"), "T8_2H_CLEAVER_HELL");

        // Searching explicit T5_ORE@1 promotes canonical T5_ORE_LEVEL1@1
        let fallback = ItemCatalog::default();
        let ore_ench = fallback.search("T5_ORE@1", None, 5);
        assert_eq!(ore_ench[0].item_id, "T5_ORE_LEVEL1@1");
    }

    #[test]
    fn filters_nontradable_junk_and_ranks_clean_spanish_and_english_queries() {
        let noisy_json = r#"[
            { "UniqueName": "QUESTITEM_MINERAL_SAMPLE", "LocalizedNames": { "EN-US": "Mineral Quest Sample", "ES-ES": "Mineral de prueba" } },
            { "UniqueName": "T4_TREASURE_MINERAL_RELIC", "LocalizedNames": { "EN-US": "Mineral Treasure", "ES-ES": "Mineral tesoro" } },
            { "UniqueName": "T2_LABOURER_CONTRACT_MINER", "LocalizedNames": { "EN-US": "Mineral Labourer Contract", "ES-ES": "Mineral contrato" } },
            { "UniqueName": "T5_ORE", "LocalizedNames": { "EN-US": "Titanium Ore", "ES-ES": "Mineral de titanio" } },
            { "UniqueName": "T5_ORE_LEVEL1@1", "LocalizedNames": { "EN-US": "Uncommon Titanium Ore", "ES-ES": "Mineral de titanio poco común" } },
            { "UniqueName": "T4_ORE", "LocalizedNames": { "EN-US": "Iron Ore", "ES-ES": "Mineral de hierro" } },
            { "UniqueName": "SKIN_MOUNT_DIREWOLF_GHOST", "LocalizedNames": { "EN-US": "Direwolf Ghost Skin", "ES-ES": "Huargo fantasmal" } },
            { "UniqueName": "UNIQUE_UNLOCK_MOUNT_DIREWOLF_01", "LocalizedNames": { "EN-US": "Direwolf Unlock", "ES-ES": "Huargo desbloqueo" } },
            { "UniqueName": "T6_MOUNT_DIREWOLF_NONTRADABLE", "LocalizedNames": { "EN-US": "Saddled Direwolf", "ES-ES": "Huargo ensillado" } },
            { "UniqueName": "T6_MOUNT_DIREWOLF", "LocalizedNames": { "EN-US": "Saddled Direwolf", "ES-ES": "Huargo ensillado" } },
            { "UniqueName": "T6_FARM_DIREWOLF_BABY", "LocalizedNames": { "EN-US": "Direwolf Pup", "ES-ES": "Cachorro de huargo" } },
            { "UniqueName": "TEST_2H_CLEAVER_HELL", "LocalizedNames": { "EN-US": "Carving Sword", "ES-ES": "Espada tallada" } },
            { "UniqueName": "T8_2H_CLEAVER_HELL", "LocalizedNames": { "EN-US": "Elder's Carving Sword", "ES-ES": "Espada tallada del anciano" } },
            { "UniqueName": "T6_2H_CLEAVER_HELL", "LocalizedNames": { "EN-US": "Master's Carving Sword", "ES-ES": "Espada tallada del maestro" } },
            { "UniqueName": "T4_2H_TOOL_TRACKING_DUMMY", "LocalizedNames": { "EN-US": "Tracking Toolkit Dummy", "ES-ES": "Kit de rastreo" } },
            { "UniqueName": "T4_2H_TOOL_TRACKING", "LocalizedNames": { "EN-US": "Adept's Tracking Toolkit", "ES-ES": "Kit de rastreo del adepto" } },
            { "UniqueName": "T8_2H_TOOL_TRACKING", "LocalizedNames": { "EN-US": "Elder's Tracking Toolkit", "ES-ES": "Kit de rastreo del anciano" } },
            { "UniqueName": "T8_2H_SWORD_DEV", "LocalizedNames": { "EN-US": "[TEST] Dev Sword", "ES-ES": "Espada tallada [TEST]" } }
        ]"#;

        let parsed = parse_ao_items_json(noisy_json).expect("parse noisy catalog");
        let ids: Vec<&str> = parsed.iter().map(|i| i.item_id.as_str()).collect();
        assert!(!ids.contains(&"QUESTITEM_MINERAL_SAMPLE"));
        assert!(!ids.contains(&"T4_TREASURE_MINERAL_RELIC"));
        assert!(!ids.contains(&"T2_LABOURER_CONTRACT_MINER"));
        assert!(!ids.contains(&"T5_ORE_LEVEL1@1"));
        assert!(!ids.contains(&"SKIN_MOUNT_DIREWOLF_GHOST"));
        assert!(!ids.contains(&"UNIQUE_UNLOCK_MOUNT_DIREWOLF_01"));
        assert!(!ids.contains(&"T6_MOUNT_DIREWOLF_NONTRADABLE"));
        assert!(!ids.contains(&"TEST_2H_CLEAVER_HELL"));
        assert!(!ids.contains(&"T4_2H_TOOL_TRACKING_DUMMY"));
        assert!(!ids.contains(&"T8_2H_SWORD_DEV"));

        let catalog = ItemCatalog::new_in_memory(parsed, CatalogSource::Live);

        // 1. "mineral" -> clean ores at the top
        let mineral_hits = catalog.search("mineral", None, 10);
        assert_eq!(mineral_hits.len(), 2);
        assert!(mineral_hits.iter().all(|h| h.item_id.ends_with("_ORE")));

        // 2. "espada tallada" -> clean carving swords at the top
        let carving_hits = catalog.search("espada tallada", None, 10);
        assert_eq!(carving_hits.len(), 2);
        assert_eq!(carving_hits[0].item_id, "T8_2H_CLEAVER_HELL");
        assert_eq!(carving_hits[1].item_id, "T6_2H_CLEAVER_HELL");

        // 3. "huargo" -> tradable T6_MOUNT_DIREWOLF at the top, ahead of pup, with skins/unlocks removed
        let wolf_hits = catalog.search("huargo", None, 10);
        assert!(!wolf_hits.is_empty());
        assert_eq!(wolf_hits[0].item_id, "T6_MOUNT_DIREWOLF");
        assert!(!wolf_hits[0].supports_quality);
        assert!(!wolf_hits[0].supports_enchantment);

        // 4. "kit de rastreo" -> clean tracking toolkits at the top
        let track_hits = catalog.search("kit de rastreo", None, 10);
        assert_eq!(track_hits.len(), 2);
        assert!(track_hits.iter().all(|h| h.item_id.ends_with("_2H_TOOL_TRACKING")));
        assert!(track_hits.iter().all(|h| !h.supports_quality && !h.supports_enchantment));

        // Bundled offline fallback catalog also serves all 4 queries cleanly
        let fallback = ItemCatalog::default();
        assert!(fallback.search("mineral", None, 5)[0].item_id.ends_with("_ORE"));
        assert!(fallback.search("espada tallada", None, 5)[0].item_id.ends_with("_2H_CLEAVER_HELL"));
        assert_eq!(fallback.search("huargo", None, 5)[0].item_id, "T6_MOUNT_DIREWOLF");
        assert!(fallback.search("kit de rastreo", None, 5)[0].item_id.ends_with("_2H_TOOL_TRACKING"));
    }

    #[test]
    fn browses_real_albion_branches_with_subfilters_and_valid_direboar_id() {
        let fallback = ItemCatalog::default();

        // Mounts include real T7_MOUNT_DIREBOAR and never support enchantment
        let mounts = fallback.browse(&CatalogBrowseRequest {
            branch: "mounts".to_string(),
            sub_filter: None,
            slot_filter: None,
            tier: None,
            offset: 0,
            limit: 50,
        });
        assert!(!mounts.supports_enchantment);
        assert_eq!(mounts.max_enchantment, 0);
        assert!(mounts.items.iter().any(|i| i.item_id == "T7_MOUNT_DIREBOAR"));
        assert!(!mounts.items.iter().any(|i| i.item_id == "T8_MOUNT_DIREBOAR"));

        // Armor filters by material (plate) + slot (chest)
        let plate_chest = fallback.browse(&CatalogBrowseRequest {
            branch: "armor".to_string(),
            sub_filter: Some("plate".to_string()),
            slot_filter: Some("chest".to_string()),
            tier: None,
            offset: 0,
            limit: 50,
        });
        assert!(!plate_chest.items.is_empty());
        assert!(plate_chest
            .items
            .iter()
            .all(|i| i.item_id.contains("_ARMOR_PLATE_")));

        // Weapons filter by family (shapeshifter)
        let shapeshifter = fallback.browse(&CatalogBrowseRequest {
            branch: "weapons".to_string(),
            sub_filter: Some("shapeshifter".to_string()),
            slot_filter: None,
            tier: None,
            offset: 0,
            limit: 50,
        });
        assert!(!shapeshifter.items.is_empty());
        assert!(shapeshifter
            .items
            .iter()
            .all(|i| i.item_id.contains("_SHAPESHIFTER_")));

        // Resources -> hearts & artifacts disables enchantment
        let hearts = fallback.browse(&CatalogBrowseRequest {
            branch: "resources".to_string(),
            sub_filter: Some("hearts_artifacts".to_string()),
            slot_filter: None,
            tier: None,
            offset: 0,
            limit: 50,
        });
        assert!(!hearts.supports_enchantment);
        assert!(hearts
            .items
            .iter()
            .any(|i| i.item_id == "T1_FACTION_FOREST_TOKEN_1"));
    }

    #[test]
    fn live_treasure_localization_survives_a_cold_market_catalog() {
        assert_eq!(
            ItemCatalog::default().resolve_display_names("TREASURE_TRIBAL_RARITY1"),
            ("Feather Talisman".to_owned(), "Talismán de pluma".to_owned())
        );
    }

    #[test]
    fn resolves_royal_sigils_with_clean_spanish_and_english_names() {
        let catalog = ItemCatalog::default();
        let expected = [
            ("QUESTITEM_TOKEN_ROYAL_T4", "Adept's Royal Sigil", "Sello real del adepto", 4),
            ("QUESTITEM_TOKEN_ROYAL_T5", "Expert's Royal Sigil", "Sello real del experto", 5),
            ("QUESTITEM_TOKEN_ROYAL_T6", "Master's Royal Sigil", "Sello real del maestro", 6),
            ("QUESTITEM_TOKEN_ROYAL_T7", "Grandmaster's Royal Sigil", "Sello real del gran maestro", 7),
            ("QUESTITEM_TOKEN_ROYAL_T8", "Elder's Royal Sigil", "Sello real del anciano", 8),
        ];

        for (id, en, es, tier) in expected {
            assert_eq!(parse_tier_from_item_id(id), tier);
            assert!(is_tradable_catalog_item(id, "Glamchen Token Royal T5", "Glamchen Token Royal T5"));
            assert!(!item_supports_quality(id));
            assert!(!item_supports_enchantment(id));
            let (res_en, res_es) = catalog.resolve_display_names(id);
            assert_eq!(res_en, en);
            assert_eq!(res_es, es);
        }

        // Even if ao-bin-dumps or disk cache had broken "Glamchen" labels, parsing overrides them cleanly.
        let broken_dump = r#"[
            {
                "UniqueName": "QUESTITEM_TOKEN_ROYAL_T5",
                "LocalizedNames": {
                    "EN-US": "Glamchen Token Royal T5",
                    "ES-ES": "Glamchen Token Royal T5"
                }
            }
        ]"#;
        let parsed = parse_ao_items_json(broken_dump).expect("parse royal sigil");
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].name_en, "Expert's Royal Sigil");
        assert_eq!(parsed[0].name_es, "Sello real del experto");
        assert_eq!(parsed[0].tier, 5);
    }
}
