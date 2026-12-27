use std::collections::{BTreeMap, HashMap};
use std::hash::Hash;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use chrono::Utc;
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT};
use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use thiserror::Error;
use tokio::sync::watch;

use crate::api::catalog::{
    item_supports_enchantment, item_supports_quality, sanitize_market_item_id, ItemCatalog,
};
use crate::core::config::AlbionServer;
use crate::storage::db::{Database, PriceCacheEntry, StorageError};

const DEFAULT_RATE_LIMIT_COOLDOWN_SECS: u64 = 5;
const MAX_RATE_LIMIT_COOLDOWN_SECS: u64 = 10;
const HISTORY_CACHE_TTL_SECS: i64 = 900;
const MAX_HISTORY_CACHE_ENTRIES: usize = 128;
pub const LOOT_PRICE_CACHE_TTL_SECS: i64 = 600;
const MAX_UNIT_PRICE_CACHE_ENTRIES: usize = 2048;
const MAX_DEDUPE_RECENT_ENTRIES: usize = 512;
const MAX_ITEMS_PER_AODP_BATCH: usize = 4;
const MAX_CATALOG_SLICE_ITEMS: usize = 32;
const MAX_CATALOG_SLICE_IDS_CHARS: usize = 1600;
const LIVE_FETCH_DEDUPE_WINDOW: Duration = Duration::from_secs(5);
const LIVE_ERROR_DEDUPE_WINDOW: Duration = Duration::from_secs(2);
const AODP_USER_AGENT: &str = "Pandora-Albion-Companion/1.0";
pub const EMPTY_MARKET_MESSAGE: &str = "Sin cotizaciones recientes en este servidor";

pub const MARKET_CITIES: &[&str] = &[
    "Caerleon",
    "Bridgewatch",
    "Fort Sterling",
    "Lymhurst",
    "Martlock",
    "Thetford",
    "Brecilien",
    "Black Market",
];

#[derive(Debug, Error)]
pub enum AodpError {
    #[error("Error HTTP consultando precios de mercado: {0}")]
    Http(#[from] reqwest::Error),
    #[error("Error de caché local: {0}")]
    Storage(#[from] StorageError),
    #[error("Debe especificar al menos un item_id para consultar precios")]
    EmptyItemList,
}

#[derive(Debug, Clone, Deserialize)]
struct AodpRawPrice {
    item_id: String,
    city: String,
    quality: u8,
    sell_price_min: i64,
    sell_price_min_date: String,
    buy_price_max: i64,
    buy_price_max_date: String,
}

#[derive(Debug, Clone, Deserialize)]
struct AodpRawHistoryPoint {
    #[serde(default)]
    item_count: i64,
    #[serde(default)]
    avg_price: i64,
    #[serde(default)]
    timestamp: String,
}

#[derive(Debug, Clone, Deserialize)]
struct AodpRawHistorySeries {
    #[serde(default)]
    location: String,
    #[serde(default)]
    item_id: String,
    #[serde(default = "default_history_quality")]
    quality: u8,
    #[serde(default)]
    data: Vec<AodpRawHistoryPoint>,
}

fn default_history_quality() -> u8 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PriceHistoryPoint {
    pub timestamp: String,
    pub avg_price: i64,
    pub item_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CityPriceHistory {
    pub city: String,
    pub quality: u8,
    pub points: Vec<PriceHistoryPoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MarketHistoryResponse {
    pub server: AlbionServer,
    pub item_id: String,
    pub quality: u8,
    pub days: usize,
    #[serde(default = "default_history_time_scale")]
    pub time_scale: u8,
    pub series: Vec<CityPriceHistory>,
    pub aggregated: Vec<PriceHistoryPoint>,
    pub warning: Option<String>,
    #[serde(default)]
    pub rate_limited: bool,
    #[serde(default)]
    pub cooldown_secs: u64,
}

#[derive(Debug, Clone)]
pub struct MarketHistoryRequest<'a> {
    pub server: AlbionServer,
    pub item_id: &'a str,
    pub locations: &'a [String],
    pub quality: u8,
    pub days: usize,
    pub time_scale: u8,
}

pub fn default_history_time_scale() -> u8 {
    24
}

pub fn normalize_history_time_scale(raw: u8) -> u8 {
    match raw {
        1 => 1,
        6 => 6,
        _ => 24,
    }
}

pub fn max_history_points_for_scale(days: usize, time_scale: u8) -> usize {
    match normalize_history_time_scale(time_scale) {
        1 => (days.clamp(1, 7) * 24).clamp(24, 168),
        6 => (days.clamp(1, 30) * 4).clamp(4, 120),
        _ => days.clamp(1, 90),
    }
}

pub fn parse_aodp_history_json(
    raw: &str,
    days: usize,
) -> Result<Vec<CityPriceHistory>, serde_json::Error> {
    parse_aodp_history_json_with_scale(raw, days, 24)
}

pub fn parse_aodp_history_json_with_scale(
    raw: &str,
    days: usize,
    time_scale: u8,
) -> Result<Vec<CityPriceHistory>, serde_json::Error> {
    let raw_series: Vec<AodpRawHistorySeries> = serde_json::from_str(raw)?;
    let max_points = max_history_points_for_scale(days, time_scale);
    let mut result = Vec::new();

    for entry in raw_series {
        if entry.location.trim().is_empty() || entry.item_id.trim().is_empty() {
            continue;
        }
        let mut points: Vec<PriceHistoryPoint> = entry
            .data
            .into_iter()
            .filter(|pt| pt.avg_price > 0 && !pt.timestamp.trim().is_empty())
            .map(|pt| PriceHistoryPoint {
                timestamp: pt.timestamp,
                avg_price: pt.avg_price,
                item_count: pt.item_count.max(0),
            })
            .collect();

        points.sort_by(|a, b| a.timestamp.cmp(&b.timestamp));
        if points.len() > max_points {
            let start = points.len() - max_points;
            points = points.split_off(start);
        }

        if !points.is_empty() {
            result.push(CityPriceHistory {
                city: entry.location,
                quality: entry.quality,
                points,
            });
        }
    }

    Ok(result)
}

fn history_bucket_key(timestamp: &str, time_scale: u8) -> String {
    let trimmed = timestamp.trim();
    match normalize_history_time_scale(time_scale) {
        24 => {
            if trimmed.chars().count() >= 10 {
                trimmed.chars().take(10).collect()
            } else {
                trimmed.to_string()
            }
        }
        _ => {
            if trimmed.chars().count() >= 13 {
                let prefix: String = trimmed.chars().take(13).collect();
                format!("{prefix}:00:00")
            } else {
                trimmed.to_string()
            }
        }
    }
}

pub fn aggregate_history_points(
    series: &[CityPriceHistory],
    days: usize,
) -> Vec<PriceHistoryPoint> {
    aggregate_history_points_with_scale(series, days, 24)
}

pub fn aggregate_history_points_with_scale(
    series: &[CityPriceHistory],
    days: usize,
    time_scale: u8,
) -> Vec<PriceHistoryPoint> {
    let normalized_scale = normalize_history_time_scale(time_scale);
    // Group by timestamp bucket (YYYY-MM-DD for daily, YYYY-MM-DDTHH:00:00 for 1h/6h)
    // using volume-weighted average price when item_count > 0.
    let mut by_bucket: BTreeMap<String, (i128, i64, i64, i64)> = BTreeMap::new();
    for city_series in series {
        for pt in &city_series.points {
            let bucket_key = history_bucket_key(&pt.timestamp, normalized_scale);
            let entry = by_bucket.entry(bucket_key).or_insert((0, 0, 0, 0));
            let weight = pt.item_count.max(1);
            entry.0 += i128::from(pt.avg_price) * i128::from(weight);
            entry.1 += weight;
            entry.2 += pt.item_count;
            entry.3 += 1;
        }
    }

    let mut aggregated: Vec<PriceHistoryPoint> = by_bucket
        .into_iter()
        .map(|(bucket, (weighted_sum, total_weight, total_count, _))| {
            let avg_price = if total_weight > 0 {
                (weighted_sum / i128::from(total_weight)) as i64
            } else {
                0
            };
            PriceHistoryPoint {
                timestamp: bucket,
                avg_price,
                item_count: total_count,
            }
        })
        .collect();

    let max_points = max_history_points_for_scale(days, normalized_scale);
    if aggregated.len() > max_points {
        let start = aggregated.len() - max_points;
        aggregated = aggregated.split_off(start);
    }

    aggregated
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CityPriceQuote {
    pub city: String,
    pub quality: u8,
    #[serde(default)]
    pub sell_quality: u8,
    #[serde(default)]
    pub buy_quality: u8,
    pub sell_price_min: i64,
    pub sell_price_min_date: String,
    pub buy_price_max: i64,
    pub buy_price_max_date: String,
    pub fetched_at: i64,
    pub is_stale: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ItemMarketComparison {
    pub item_id: String,
    pub display_name_en: String,
    pub display_name_es: String,
    pub quality: u8,
    pub supports_quality: bool,
    #[serde(default = "default_supports_enchantment")]
    pub supports_enchantment: bool,
    pub quotes: Vec<CityPriceQuote>,
    pub cheapest_sell_city: Option<String>,
    pub cheapest_sell_price: i64,
    #[serde(default)]
    pub cheapest_sell_quality: u8,
    pub highest_buy_city: Option<String>,
    pub highest_buy_price: i64,
    #[serde(default)]
    pub highest_buy_quality: u8,
    pub black_market_buy_price: i64,
    #[serde(default)]
    pub black_market_buy_quality: u8,
    pub black_market_sell_price: i64,
    pub arbitrage_profit_silver: i64,
}

fn default_supports_enchantment() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MarketQueryResponse {
    pub server: AlbionServer,
    pub items: Vec<ItemMarketComparison>,
    pub from_cache_only: bool,
    pub fetched_live_count: usize,
    pub warning: Option<String>,
    #[serde(default)]
    pub rate_limited: bool,
    #[serde(default)]
    pub cooldown_secs: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CatalogSlicePriceQuote {
    pub item_id: String,
    pub best_sell_price: i64,
    pub best_sell_city: Option<String>,
    pub best_buy_price: i64,
    pub best_buy_city: Option<String>,
    pub from_cache: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CatalogSlicePricesResponse {
    pub server: AlbionServer,
    pub quotes: Vec<CatalogSlicePriceQuote>,
    pub from_cache_only: bool,
    pub fetched_live_count: usize,
    #[serde(default)]
    pub rate_limited: bool,
    #[serde(default)]
    pub cooldown_secs: u64,
}

#[derive(Debug, Default)]
struct ThrottleState {
    prices_cooldown_until: Option<Instant>,
    history_cooldown_until: Option<Instant>,
}

type HistoryCacheKey = (AlbionServer, String, u8, u8, usize);
type UnitPriceCacheKey = (AlbionServer, String, u8);
type LivePriceDedupeKey = (AlbionServer, String, QueryQualityMode);
type LiveHistoryDedupeKey = (AlbionServer, String, QueryQualityMode, u8, usize);

#[derive(Debug, Clone, Copy)]
struct CachedUnitPrice {
    unit_silver: i64,
    cached_at: i64,
}

#[derive(Debug, Clone)]
struct CachedHistoryEntry {
    fetched_at: i64,
    series: Vec<CityPriceHistory>,
    aggregated: Vec<PriceHistoryPoint>,
}

struct DedupeState<K> {
    in_flight: HashMap<K, watch::Receiver<bool>>,
    recent: HashMap<K, Instant>,
}

impl<K> Default for DedupeState<K> {
    fn default() -> Self {
        Self {
            in_flight: HashMap::new(),
            recent: HashMap::new(),
        }
    }
}

struct InFlightGuard<'a, K: Eq + Hash> {
    state: &'a Mutex<DedupeState<K>>,
    keys: Vec<K>,
    tx: watch::Sender<bool>,
}

impl<K: Eq + Hash> Drop for InFlightGuard<'_, K> {
    fn drop(&mut self) {
        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        for key in &self.keys {
            guard.in_flight.remove(key);
        }
        drop(guard);
        let _ = self.tx.send(true);
    }
}

pub struct AodpClient {
    http: Client,
    throttle: Mutex<ThrottleState>,
    history_cache: Mutex<HashMap<HistoryCacheKey, CachedHistoryEntry>>,
    unit_price_cache: Mutex<HashMap<UnitPriceCacheKey, CachedUnitPrice>>,
    price_dedupe: Mutex<DedupeState<LivePriceDedupeKey>>,
    history_dedupe: Mutex<DedupeState<LiveHistoryDedupeKey>>,
}

impl Default for AodpClient {
    fn default() -> Self {
        Self::new()
    }
}

/// Computes the effective AODP quality for a given item ID.
/// - Non-quality items (resources, refined materials, consumables, mounts, tools/kits)
///   always normalize to quality 1 (and query AODP without quality filtering).
/// - Quality-enabled gear supports `0` ("All qualities" -> `qualities=1,2,3,4,5`) as well as `1..=5`.
pub fn effective_quality_for_item(item_id: &str, requested_quality: u8) -> u8 {
    if !item_supports_quality(item_id) {
        return 1;
    }
    if requested_quality == 0 {
        0
    } else {
        requested_quality.clamp(1, 5)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum QueryQualityMode {
    /// Non-quality items: query AODP without quality filtering so resources/consumables/tools
    /// and any available mount listings are returned cleanly.
    NoFilter,
    /// `quality = 0` ("Todas" / All qualities) for gear: query `qualities=1,2,3,4,5`.
    AllQualities,
    /// Specific gear quality `1..=5`: query `qualities={q}`.
    Single(u8),
}

impl QueryQualityMode {
    pub fn qualities_param(self) -> Option<String> {
        match self {
            Self::NoFilter => None,
            Self::AllQualities => Some("1,2,3,4,5".to_string()),
            Self::Single(q) => Some(q.to_string()),
        }
    }
}

pub fn query_quality_mode_for_item(item_id: &str, requested_quality: u8) -> QueryQualityMode {
    if !item_supports_quality(item_id) {
        return QueryQualityMode::NoFilter;
    }
    if requested_quality == 0 {
        QueryQualityMode::AllQualities
    } else {
        QueryQualityMode::Single(requested_quality.clamp(1, 5))
    }
}

fn encode_aodp_location(city: &str) -> String {
    let mut out = String::with_capacity(city.len() + 6);
    for byte in city.trim().bytes() {
        let is_unreserved = byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~');
        if is_unreserved {
            out.push(byte as char);
        } else {
            out.push('%');
            out.push_str(&format!("{byte:02X}"));
        }
    }
    out
}

/// Builds a canonical AODP prices URL with regional host, comma-separated item IDs,
/// RFC 3986 percent-encoded locations (`Fort%20Sterling`, `Black%20Market`), and optional qualities.
pub fn build_aodp_prices_url(
    server: AlbionServer,
    item_ids: &[String],
    locations: &[String],
    qualities_param: Option<&str>,
) -> String {
    let joined_items = item_ids.join(",");
    let encoded_locations = locations
        .iter()
        .map(|city| encode_aodp_location(city))
        .collect::<Vec<_>>()
        .join(",");
    let mut url = format!(
        "{}/api/v2/stats/prices/{}.json?locations={}",
        server.aodp_base_url(),
        joined_items,
        encoded_locations
    );
    if let Some(q) = qualities_param {
        if !q.is_empty() {
            url.push_str("&qualities=");
            url.push_str(q);
        }
    }
    url
}

/// Builds a canonical AODP history URL with regional host, time-scale (`1`, `6`, `24`),
/// percent-encoded locations, and optional qualities.
pub fn build_aodp_history_url(
    server: AlbionServer,
    item_id: &str,
    locations: &[String],
    qualities_param: Option<&str>,
    time_scale: u8,
) -> String {
    let scale = normalize_history_time_scale(time_scale);
    let encoded_locations = locations
        .iter()
        .map(|city| encode_aodp_location(city))
        .collect::<Vec<_>>()
        .join(",");
    let mut url = format!(
        "{}/api/v2/stats/history/{}.json?time-scale={}&locations={}",
        server.aodp_base_url(),
        item_id,
        scale,
        encoded_locations
    );
    if let Some(q) = qualities_param {
        if !q.is_empty() {
            url.push_str("&qualities=");
            url.push_str(q);
        }
    }
    url
}

fn is_valid_aodp_date(date: &str) -> bool {
    let trimmed = date.trim();
    !trimmed.is_empty() && !trimmed.starts_with("0001")
}

/// Aggregates cached/live AODP price entries per target city.
/// - For `quality = 0` ("All qualities") on gear, or for non-quality items, considers all
///   available qualities (`1..=5`) and picks the lowest non-zero `sell_price_min` (with its
///   `sell_quality`) and highest non-zero `buy_price_max` (with its `buy_quality`) per city.
/// - For a specific gear quality (`1..=5`), considers only entries matching that quality.
pub fn aggregate_city_quotes(
    entries: &[PriceCacheEntry],
    target_cities: &[String],
    effective_quality: u8,
    supports_quality: bool,
    now: i64,
    ttl: i64,
) -> Vec<CityPriceQuote> {
    let filtered: Vec<&PriceCacheEntry> = entries
        .iter()
        .filter(|e| {
            if supports_quality && effective_quality >= 1 {
                e.quality == effective_quality
            } else if supports_quality {
                (1..=5).contains(&e.quality)
            } else {
                true
            }
        })
        .collect();

    let mut ordered_quotes = Vec::with_capacity(target_cities.len());
    for city in target_cities {
        let city_entries: Vec<&PriceCacheEntry> = filtered
            .iter()
            .copied()
            .filter(|e| e.city.eq_ignore_ascii_case(city))
            .collect();

        let mut best_sell: Option<&PriceCacheEntry> = None;
        let mut best_buy: Option<&PriceCacheEntry> = None;
        let mut latest_fetched = 0i64;

        for entry in city_entries {
            if entry.fetched_at > latest_fetched {
                latest_fetched = entry.fetched_at;
            }
            if entry.sell_price_min > 0 {
                let replace = match best_sell {
                    None => true,
                    Some(cur) => {
                        if entry.sell_price_min != cur.sell_price_min {
                            entry.sell_price_min < cur.sell_price_min
                        } else if is_valid_aodp_date(&entry.sell_price_min_date)
                            && is_valid_aodp_date(&cur.sell_price_min_date)
                            && entry.sell_price_min_date != cur.sell_price_min_date
                        {
                            entry.sell_price_min_date > cur.sell_price_min_date
                        } else {
                            entry.quality > cur.quality
                        }
                    }
                };
                if replace {
                    best_sell = Some(entry);
                }
            }
            if entry.buy_price_max > 0 {
                let replace = match best_buy {
                    None => true,
                    Some(cur) => {
                        if entry.buy_price_max != cur.buy_price_max {
                            entry.buy_price_max > cur.buy_price_max
                        } else if is_valid_aodp_date(&entry.buy_price_max_date)
                            && is_valid_aodp_date(&cur.buy_price_max_date)
                            && entry.buy_price_max_date != cur.buy_price_max_date
                        {
                            entry.buy_price_max_date > cur.buy_price_max_date
                        } else {
                            entry.quality < cur.quality
                        }
                    }
                };
                if replace {
                    best_buy = Some(entry);
                }
            }
        }

        let (sell_price_min, sell_price_min_date, sell_quality) = match best_sell {
            Some(e) => (e.sell_price_min, e.sell_price_min_date.clone(), e.quality),
            None => (0, String::new(), 0),
        };
        let (buy_price_max, buy_price_max_date, buy_quality) = match best_buy {
            Some(e) => (e.buy_price_max, e.buy_price_max_date.clone(), e.quality),
            None => (0, String::new(), 0),
        };

        let resolved_quality = if sell_quality > 0 {
            sell_quality
        } else if buy_quality > 0 {
            buy_quality
        } else {
            effective_quality
        };

        ordered_quotes.push(CityPriceQuote {
            city: city.clone(),
            quality: resolved_quality,
            sell_quality,
            buy_quality,
            sell_price_min,
            sell_price_min_date,
            buy_price_max,
            buy_price_max_date,
            fetched_at: latest_fetched,
            is_stale: latest_fetched == 0 || (now - latest_fetched) > ttl,
        });
    }

    ordered_quotes
}

fn merge_history_series_by_city(
    series: Vec<CityPriceHistory>,
    days: usize,
    time_scale: u8,
) -> Vec<CityPriceHistory> {
    let mut grouped: BTreeMap<String, Vec<CityPriceHistory>> = BTreeMap::new();
    for s in series {
        grouped.entry(s.city.clone()).or_default().push(s);
    }

    let mut merged = Vec::with_capacity(grouped.len());
    for (city, city_series) in grouped {
        if city_series.len() == 1 {
            merged.extend(city_series);
        } else {
            let points = aggregate_history_points_with_scale(&city_series, days, time_scale);
            if !points.is_empty() {
                merged.push(CityPriceHistory {
                    city,
                    quality: 0,
                    points,
                });
            }
        }
    }
    merged
}

fn cache_is_fresh_for_mode(
    entries: Option<&Vec<PriceCacheEntry>>,
    mode: QueryQualityMode,
    now: i64,
    ttl: i64,
) -> bool {
    let Some(list) = entries else {
        return false;
    };
    match mode {
        QueryQualityMode::NoFilter => list
            .iter()
            .map(|e| e.fetched_at)
            .max()
            .is_some_and(|latest| now - latest <= ttl),
        QueryQualityMode::Single(q) => list
            .iter()
            .filter(|e| e.quality == q)
            .map(|e| e.fetched_at)
            .max()
            .is_some_and(|latest| now - latest <= ttl),
        QueryQualityMode::AllQualities => (1u8..=5u8).all(|q| {
            list.iter()
                .filter(|e| e.quality == q)
                .map(|e| e.fetched_at)
                .max()
                .is_some_and(|latest| now - latest <= ttl)
        }),
    }
}

fn parse_retry_after_secs(resp: &reqwest::Response) -> Option<u64> {
    if let Some(secs) = resp
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u64>().ok())
    {
        return Some(secs);
    }
    for header_name in ["ratelimit-reset", "x-ratelimit-reset"] {
        if let Some(reset_epoch) = resp
            .headers()
            .get(header_name)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.trim().parse::<i64>().ok())
        {
            let now = Utc::now().timestamp();
            if reset_epoch > now {
                return Some((reset_epoch - now) as u64);
            }
        }
    }
    None
}

#[cfg(debug_assertions)]
fn format_retry_after_debug(resp: &reqwest::Response) -> String {
    let retry_after = resp
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let reset = resp
        .headers()
        .get("ratelimit-reset")
        .or_else(|| resp.headers().get("x-ratelimit-reset"))
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    match (retry_after, reset) {
        (Some(ra), Some(rs)) => format!("{ra} (ratelimit-reset={rs})"),
        (Some(ra), None) => ra.to_string(),
        (None, Some(rs)) => format!("none (ratelimit-reset={rs})"),
        (None, None) => "none".to_string(),
    }
}

#[cfg(debug_assertions)]
fn body_snippet(body: &str) -> String {
    let collapsed = body.split_whitespace().collect::<Vec<_>>().join(" ");
    const MAX_CHARS: usize = 200;
    if collapsed.chars().count() > MAX_CHARS {
        let truncated: String = collapsed.chars().take(MAX_CHARS).collect();
        format!("{truncated}...")
    } else {
        collapsed
    }
}

fn record_recent_dedupe<K: Eq + Hash>(
    state: &Mutex<DedupeState<K>>,
    keys: impl IntoIterator<Item = K>,
    window: Duration,
) {
    let mut guard = state
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let now = Instant::now();
    guard.recent.retain(|_, expiry| *expiry > now);
    if guard.recent.len() >= MAX_DEDUPE_RECENT_ENTRIES {
        guard.recent.clear();
    }
    let expires_at = now + window;
    for key in keys {
        guard.recent.insert(key, expires_at);
    }
}

async fn acquire_dedupe_slots<'a, K: Clone + Eq + Hash>(
    state: &'a Mutex<DedupeState<K>>,
    candidates: &[K],
) -> (Vec<K>, Option<InFlightGuard<'a, K>>, bool) {
    let mut waited_for_inflight = false;
    loop {
        let mut waiters: Vec<watch::Receiver<bool>> = Vec::new();
        let mut to_fetch: Vec<K> = Vec::new();
        {
            let mut guard = state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let now = Instant::now();
            guard.recent.retain(|_, expiry| *expiry > now);

            for key in candidates {
                if let Some(rx) = guard.in_flight.get(key) {
                    waiters.push(rx.clone());
                } else if !guard.recent.contains_key(key) && !to_fetch.contains(key) {
                    to_fetch.push(key.clone());
                }
            }

            if waiters.is_empty() {
                if to_fetch.is_empty() {
                    return (Vec::new(), None, waited_for_inflight);
                }
                let (tx, rx) = watch::channel(false);
                for key in &to_fetch {
                    guard.in_flight.insert(key.clone(), rx.clone());
                }
                let inflight_guard = InFlightGuard {
                    state,
                    keys: to_fetch.clone(),
                    tx,
                };
                return (to_fetch, Some(inflight_guard), waited_for_inflight);
            }
        }

        waited_for_inflight = true;
        for mut rx in waiters {
            let _ = rx.wait_for(|&done| done).await;
        }
    }
}

#[derive(Debug, Clone)]
pub struct MarketPriceRequest<'a> {
    pub server: AlbionServer,
    pub item_ids: &'a [String],
    pub locations: &'a [String],
    pub quality: u8,
    pub force_refresh: bool,
    pub cache_only: bool,
    pub ttl_secs: i64,
}

impl AodpClient {
    pub fn new() -> Self {
        let mut default_headers = HeaderMap::new();
        default_headers.insert(ACCEPT, HeaderValue::from_static("application/json"));
        let http = Client::builder()
            .user_agent(AODP_USER_AGENT)
            .default_headers(default_headers)
            .gzip(true)
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(15))
            .build()
            .unwrap_or_else(|_| Client::new());
        Self {
            http,
            throttle: Mutex::new(ThrottleState::default()),
            history_cache: Mutex::new(HashMap::new()),
            unit_price_cache: Mutex::new(HashMap::new()),
            price_dedupe: Mutex::new(DedupeState::default()),
            history_dedupe: Mutex::new(DedupeState::default()),
        }
    }

    pub fn get_cached_unit_price(
        &self,
        server: AlbionServer,
        item_id: &str,
        quality: u8,
    ) -> Option<i64> {
        self.get_cached_unit_price_at(server, item_id, quality, Utc::now().timestamp())
    }

    pub fn get_cached_unit_price_at(
        &self,
        server: AlbionServer,
        item_id: &str,
        quality: u8,
        now_secs: i64,
    ) -> Option<i64> {
        let id = sanitize_market_item_id(item_id);
        if id.is_empty() {
            return None;
        }
        let key = (server, id, quality.clamp(1, 5));
        let guard = self
            .unit_price_cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.get(&key).and_then(|entry| {
            (entry.unit_silver > 0 && now_secs - entry.cached_at <= LOOT_PRICE_CACHE_TTL_SECS)
                .then_some(entry.unit_silver)
        })
    }

    pub fn cache_unit_price_at(
        &self,
        server: AlbionServer,
        item_id: &str,
        quality: u8,
        unit_silver: i64,
        now_secs: i64,
    ) {
        let id = sanitize_market_item_id(item_id);
        if id.is_empty() || unit_silver <= 0 {
            return;
        }
        let key = (server, id, quality.clamp(1, 5));
        let mut guard = self
            .unit_price_cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if guard.len() >= MAX_UNIT_PRICE_CACHE_ENTRIES && !guard.contains_key(&key) {
            guard.retain(|_, v| now_secs - v.cached_at <= LOOT_PRICE_CACHE_TTL_SECS);
            if guard.len() >= MAX_UNIT_PRICE_CACHE_ENTRIES {
                if let Some(oldest) = guard
                    .iter()
                    .min_by_key(|(_, v)| v.cached_at)
                    .map(|(k, _)| k.clone())
                {
                    guard.remove(&oldest);
                }
            }
        }
        guard.insert(
            key,
            CachedUnitPrice {
                unit_silver,
                cached_at: now_secs,
            },
        );
    }

    pub fn invalidate_unit_prices_for_item(&self, server: AlbionServer, item_id: &str) {
        let id = sanitize_market_item_id(item_id);
        if id.is_empty() {
            return;
        }
        let mut guard = self
            .unit_price_cache
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.retain(|(srv, cached_id, _), _| *srv != server || cached_id != &id);
    }

    /// Resolves a deterministic unit silver price for `(server, item_id, quality)`,
    /// serving the in-memory TTL cache first so repeated lookups within minutes never oscillate.
    pub fn resolve_unit_price(
        &self,
        db: &Database,
        server: AlbionServer,
        item_id: &str,
        quality: u8,
    ) -> i64 {
        self.resolve_unit_price_at(db, server, item_id, quality, Utc::now().timestamp())
    }

    pub fn resolve_unit_price_at(
        &self,
        db: &Database,
        server: AlbionServer,
        item_id: &str,
        quality: u8,
        now_secs: i64,
    ) -> i64 {
        let id = sanitize_market_item_id(item_id);
        if id.is_empty() {
            return 0;
        }
        let q = quality.clamp(1, 5);
        if let Some(cached) = self.get_cached_unit_price_at(server, &id, q, now_secs) {
            return cached;
        }
        let unit = db.estimate_item_silver(server, &id, q);
        if unit > 0 {
            self.cache_unit_price_at(server, &id, q, unit, now_secs);
        }
        unit
    }

    fn remaining_prices_cooldown_secs(&self) -> Option<u64> {
        let guard = self
            .throttle
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let until = guard.prices_cooldown_until?;
        let now = Instant::now();
        if until > now {
            Some((until - now).as_secs().max(1))
        } else {
            None
        }
    }

    fn remaining_history_cooldown_secs(&self) -> Option<u64> {
        let guard = self
            .throttle
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let until = guard.history_cooldown_until?;
        let now = Instant::now();
        if until > now {
            Some((until - now).as_secs().max(1))
        } else {
            None
        }
    }

    fn record_prices_rate_limit(&self, retry_after_secs: Option<u64>) -> u64 {
        let secs = retry_after_secs
            .unwrap_or(DEFAULT_RATE_LIMIT_COOLDOWN_SECS)
            .clamp(3, MAX_RATE_LIMIT_COOLDOWN_SECS);
        let mut guard = self
            .throttle
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.prices_cooldown_until = Some(Instant::now() + Duration::from_secs(secs));
        secs
    }

    fn record_history_rate_limit(&self, retry_after_secs: Option<u64>) -> u64 {
        let secs = retry_after_secs
            .unwrap_or(DEFAULT_RATE_LIMIT_COOLDOWN_SECS)
            .clamp(3, MAX_RATE_LIMIT_COOLDOWN_SECS);
        let mut guard = self
            .throttle
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.history_cooldown_until = Some(Instant::now() + Duration::from_secs(secs));
        secs
    }

    pub async fn fetch_multi_city_prices(
        &self,
        db: &Database,
        catalog: &ItemCatalog,
        req: &MarketPriceRequest<'_>,
    ) -> Result<MarketQueryResponse, AodpError> {
        let server = req.server;
        let item_ids = req.item_ids;
        let locations = req.locations;
        let quality = req.quality;
        let force_refresh = req.force_refresh;
        let cache_only = req.cache_only;
        let ttl_secs = req.ttl_secs;

        let mut normalized_ids: Vec<String> = Vec::new();
        for raw in item_ids {
            let norm = sanitize_market_item_id(raw);
            if !norm.is_empty() && !normalized_ids.contains(&norm) {
                normalized_ids.push(norm);
            }
        }
        if normalized_ids.is_empty() {
            return Err(AodpError::EmptyItemList);
        }

        let target_cities: Vec<String> = if locations.is_empty() {
            MARKET_CITIES.iter().map(|c| (*c).to_string()).collect()
        } else {
            locations.to_vec()
        };
        let now = Utc::now().timestamp();
        let ttl = ttl_secs.max(60);

        let effective_qualities: HashMap<String, u8> = normalized_ids
            .iter()
            .map(|id| (id.clone(), effective_quality_for_item(id, quality)))
            .collect();
        let query_modes: HashMap<String, QueryQualityMode> = normalized_ids
            .iter()
            .map(|id| (id.clone(), query_quality_mode_for_item(id, quality)))
            .collect();

        // Always serve SQLite cache first before touching AODP.
        let cached_all = db.get_cached_prices(server, &normalized_ids)?;
        let mut cache_by_item: HashMap<String, Vec<PriceCacheEntry>> = HashMap::new();
        for entry in cached_all {
            cache_by_item
                .entry(entry.item_id.clone())
                .or_default()
                .push(entry);
        }

        let mut missing_by_mode: BTreeMap<QueryQualityMode, Vec<String>> = BTreeMap::new();
        if !cache_only {
            for id in &normalized_ids {
                let mode = query_modes
                    .get(id)
                    .copied()
                    .unwrap_or(QueryQualityMode::NoFilter);
                if force_refresh {
                    missing_by_mode.entry(mode).or_default().push(id.clone());
                    continue;
                }
                let entries = cache_by_item.get(id);
                if !cache_is_fresh_for_mode(entries, mode, now, ttl) {
                    missing_by_mode.entry(mode).or_default().push(id.clone());
                }
            }
        }

        let mut fetched_live_count = 0usize;
        let mut did_live_request = false;
        let mut warning: Option<String> = None;
        let mut rate_limited = false;
        let mut cooldown_secs = 0u64;

        if !missing_by_mode.is_empty() {
            if let Some(rem) = self.remaining_prices_cooldown_secs() {
                rate_limited = true;
                cooldown_secs = rem;
            } else {
                let candidate_keys: Vec<LivePriceDedupeKey> = missing_by_mode
                    .iter()
                    .flat_map(|(mode, ids)| {
                        ids.iter()
                            .map(move |id| (server, id.clone(), *mode))
                    })
                    .collect();

                let (keys_to_fetch, inflight_guard, waited_for_inflight) =
                    acquire_dedupe_slots(&self.price_dedupe, &candidate_keys).await;

                if waited_for_inflight {
                    // Refresh SQLite cache in case the coalesced in-flight request populated it.
                    let refreshed = db.get_cached_prices(server, &normalized_ids)?;
                    cache_by_item.clear();
                    for entry in refreshed {
                        cache_by_item
                            .entry(entry.item_id.clone())
                            .or_default()
                            .push(entry);
                    }
                }

                if let Some(rem) = self.remaining_prices_cooldown_secs() {
                    drop(inflight_guard);
                    rate_limited = true;
                    cooldown_secs = rem;
                } else if !keys_to_fetch.is_empty() {
                    let mut deduped_by_mode: BTreeMap<QueryQualityMode, Vec<String>> =
                        BTreeMap::new();
                    for (_, id, mode) in keys_to_fetch {
                        deduped_by_mode.entry(mode).or_default().push(id);
                    }

                    'outer: for (mode, ids_for_mode) in deduped_by_mode {
                        let qualities_param = mode.qualities_param();
                        for chunk in ids_for_mode.chunks(MAX_ITEMS_PER_AODP_BATCH) {
                            if let Some(rem) = self.remaining_prices_cooldown_secs() {
                                rate_limited = true;
                                cooldown_secs = rem;
                                break 'outer;
                            }

                            let url = build_aodp_prices_url(
                                server,
                                chunk,
                                &target_cities,
                                qualities_param.as_deref(),
                            );
                            #[cfg(debug_assertions)]
                            let started = Instant::now();

                            match self.http.get(&url).send().await {
                                Ok(resp) if resp.status() == StatusCode::TOO_MANY_REQUESTS => {
                                    let retry = parse_retry_after_secs(&resp);
                                    #[cfg(debug_assertions)]
                                    {
                                        let status = resp.status();
                                        let elapsed_ms = started.elapsed().as_millis();
                                        let retry_hdr = format_retry_after_debug(&resp);
                                        let body = resp.text().await.unwrap_or_default();
                                        eprintln!(
                                            "[AODP] GET {url} -> {status} ({elapsed_ms}ms) Retry-After={retry_hdr} body={:?}",
                                            body_snippet(&body)
                                        );
                                    }
                                    cooldown_secs = self.record_prices_rate_limit(retry);
                                    rate_limited = true;
                                    break 'outer;
                                }
                                Ok(resp) if resp.status().is_success() => {
                                    #[cfg(debug_assertions)]
                                    {
                                        let status = resp.status();
                                        let elapsed_ms = started.elapsed().as_millis();
                                        eprintln!("[AODP] GET {url} -> {status} ({elapsed_ms}ms)");
                                    }
                                    did_live_request = true;
                                    record_recent_dedupe(
                                        &self.price_dedupe,
                                        chunk.iter().map(|id| (server, id.clone(), mode)),
                                        LIVE_FETCH_DEDUPE_WINDOW,
                                    );
                                    match resp.json::<Vec<AodpRawPrice>>().await {
                                        Ok(raw_prices) => {
                                            let new_entries: Vec<PriceCacheEntry> = raw_prices
                                                .into_iter()
                                                .map(|raw| PriceCacheEntry {
                                                    server,
                                                    item_id: raw.item_id.to_ascii_uppercase(),
                                                    city: raw.city,
                                                    quality: raw.quality,
                                                    sell_price_min: raw.sell_price_min.max(0),
                                                    sell_price_min_date: raw.sell_price_min_date,
                                                    buy_price_max: raw.buy_price_max.max(0),
                                                    buy_price_max_date: raw.buy_price_max_date,
                                                    fetched_at: now,
                                                })
                                                .collect();

                                            fetched_live_count += new_entries.len();
                                            if !new_entries.is_empty() {
                                                db.upsert_cached_prices(&new_entries)?;
                                            }
                                            if force_refresh {
                                                for id in chunk {
                                                    self.invalidate_unit_prices_for_item(server, id);
                                                }
                                            }

                                            for entry in new_entries {
                                                let list = cache_by_item
                                                    .entry(entry.item_id.clone())
                                                    .or_default();
                                                if let Some(existing) = list.iter_mut().find(|e| {
                                                    e.city.eq_ignore_ascii_case(&entry.city)
                                                        && e.quality == entry.quality
                                                }) {
                                                    *existing = entry;
                                                } else {
                                                    list.push(entry);
                                                }
                                            }
                                        }
                                        Err(e) => {
                                            #[cfg(debug_assertions)]
                                            eprintln!(
                                                "[AODP] GET {url} -> JSON_PARSE_ERR ({}ms) err={e}",
                                                started.elapsed().as_millis()
                                            );
                                            warning = Some(format!(
                                                "Respuesta inesperada del servidor de precios ({e}). Mostrando caché local."
                                            ));
                                        }
                                    }
                                }
                                Ok(resp) => {
                                    let status = resp.status();
                                    #[cfg(debug_assertions)]
                                    {
                                        let elapsed_ms = started.elapsed().as_millis();
                                        let retry_hdr = format_retry_after_debug(&resp);
                                        let body = resp.text().await.unwrap_or_default();
                                        eprintln!(
                                            "[AODP] GET {url} -> {status} ({elapsed_ms}ms) Retry-After={retry_hdr} body={:?}",
                                            body_snippet(&body)
                                        );
                                    }
                                    record_recent_dedupe(
                                        &self.price_dedupe,
                                        chunk.iter().map(|id| (server, id.clone(), mode)),
                                        LIVE_ERROR_DEDUPE_WINDOW,
                                    );
                                    warning = Some(format!(
                                        "El servidor de precios devolvió HTTP {status}. Mostrando caché local."
                                    ));
                                }
                                Err(e) => {
                                    #[cfg(debug_assertions)]
                                    eprintln!(
                                        "[AODP] GET {url} -> ERROR ({}ms) err={e}",
                                        started.elapsed().as_millis()
                                    );
                                    record_recent_dedupe(
                                        &self.price_dedupe,
                                        chunk.iter().map(|id| (server, id.clone(), mode)),
                                        LIVE_ERROR_DEDUPE_WINDOW,
                                    );
                                    warning = Some(format!(
                                        "Sin conexión con el servidor de precios ({e}). Mostrando caché local."
                                    ));
                                }
                            }
                        }
                    }
                    drop(inflight_guard);
                } else {
                    drop(inflight_guard);
                }
            }
        }

        let mut comparisons = Vec::with_capacity(normalized_ids.len());
        for id in &normalized_ids {
            let effective_q = effective_qualities.get(id).copied().unwrap_or(1);
            let supports_q = item_supports_quality(id);
            let supports_ench = item_supports_enchantment(id);
            let entries = cache_by_item.get(id).map(Vec::as_slice).unwrap_or(&[]);

            let ordered_quotes =
                aggregate_city_quotes(entries, &target_cities, effective_q, supports_q, now, ttl);

            let mut cheapest_sell: Option<(String, i64, u8)> = None;
            let mut highest_buy: Option<(String, i64, u8)> = None;
            let mut bm_buy = 0i64;
            let mut bm_buy_quality = 0u8;
            let mut bm_sell = 0i64;

            for q in &ordered_quotes {
                if q.city.eq_ignore_ascii_case("Black Market") {
                    bm_buy = q.buy_price_max;
                    bm_buy_quality = q.buy_quality;
                    bm_sell = q.sell_price_min;
                } else if q.sell_price_min > 0 {
                    match &cheapest_sell {
                        Some((_, cur, _)) if q.sell_price_min >= *cur => {}
                        _ => cheapest_sell = Some((q.city.clone(), q.sell_price_min, q.sell_quality)),
                    }
                }
                if q.buy_price_max > 0 {
                    match &highest_buy {
                        Some((_, cur, _)) if q.buy_price_max <= *cur => {}
                        _ => highest_buy = Some((q.city.clone(), q.buy_price_max, q.buy_quality)),
                    }
                }
            }

            let (cheapest_sell_city, cheapest_sell_price, cheapest_sell_quality) =
                match cheapest_sell {
                    Some((c, p, qual)) => (Some(c), p, qual),
                    None => (None, 0, 0),
                };
            let (highest_buy_city, highest_buy_price, highest_buy_quality) = match highest_buy {
                Some((c, p, qual)) => (Some(c), p, qual),
                None => (None, 0, 0),
            };

            let best_exit = bm_buy.max(highest_buy_price);
            let arbitrage_profit_silver =
                if cheapest_sell_price > 0 && best_exit > cheapest_sell_price {
                    best_exit - cheapest_sell_price
                } else {
                    0
                };

            let (display_name_en, display_name_es) = catalog.resolve_display_names(id);

            comparisons.push(ItemMarketComparison {
                item_id: id.clone(),
                display_name_en,
                display_name_es,
                quality: effective_q,
                supports_quality: supports_q,
                supports_enchantment: supports_ench,
                quotes: ordered_quotes,
                cheapest_sell_city,
                cheapest_sell_price,
                cheapest_sell_quality,
                highest_buy_city,
                highest_buy_price,
                highest_buy_quality,
                black_market_buy_price: bm_buy,
                black_market_buy_quality: bm_buy_quality,
                black_market_sell_price: bm_sell,
                arbitrage_profit_silver,
            });
        }

        let all_cities_zero = comparisons
            .iter()
            .all(|item| item.quotes.iter().all(|q| q.sell_price_min == 0 && q.buy_price_max == 0));
        if !rate_limited && warning.is_none() && all_cities_zero && (did_live_request || !cache_only) {
            warning = Some(EMPTY_MARKET_MESSAGE.to_string());
        }

        Ok(MarketQueryResponse {
            server,
            items: comparisons,
            from_cache_only: !did_live_request,
            fetched_live_count,
            warning,
            rate_limited,
            cooldown_secs,
        })
    }

    pub async fn fetch_item_price_history(
        &self,
        req: &MarketHistoryRequest<'_>,
    ) -> Result<MarketHistoryResponse, AodpError> {
        let item_id = sanitize_market_item_id(req.item_id);
        if item_id.is_empty() {
            return Err(AodpError::EmptyItemList);
        }

        let target_cities: Vec<String> = if req.locations.is_empty() {
            MARKET_CITIES.iter().map(|c| (*c).to_string()).collect()
        } else {
            req.locations.to_vec()
        };
        let target_quality = effective_quality_for_item(&item_id, req.quality);
        let time_scale = normalize_history_time_scale(req.time_scale);
        let days = req.days.clamp(1, 90);
        let now = Utc::now().timestamp();
        let cache_key: HistoryCacheKey = (
            req.server,
            item_id.clone(),
            target_quality,
            time_scale,
            days,
        );

        // Serve fresh in-memory history cache first so item/timeframe switches don't trigger extra AODP calls.
        let cached_entry = {
            let guard = self
                .history_cache
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            guard.get(&cache_key).cloned()
        };
        if let Some(ref cached) = cached_entry {
            if now - cached.fetched_at <= HISTORY_CACHE_TTL_SECS {
                return Ok(MarketHistoryResponse {
                    server: req.server,
                    item_id,
                    quality: target_quality,
                    days,
                    time_scale,
                    series: cached.series.clone(),
                    aggregated: cached.aggregated.clone(),
                    warning: None,
                    rate_limited: false,
                    cooldown_secs: 0,
                });
            }
        }

        // Respect active history 429 cooldown gracefully without blocking prices.
        if let Some(rem) = self.remaining_history_cooldown_secs() {
            let (series, aggregated) = cached_entry
                .map(|c| (c.series, c.aggregated))
                .unwrap_or_default();
            return Ok(MarketHistoryResponse {
                server: req.server,
                item_id,
                quality: target_quality,
                days,
                time_scale,
                series,
                aggregated,
                warning: None,
                rate_limited: true,
                cooldown_secs: rem,
            });
        }

        let history_mode = query_quality_mode_for_item(&item_id, req.quality);
        let dedupe_key: LiveHistoryDedupeKey = (
            req.server,
            item_id.clone(),
            history_mode,
            time_scale,
            days,
        );
        let (keys_to_fetch, inflight_guard, waited_for_inflight) =
            acquire_dedupe_slots(&self.history_dedupe, std::slice::from_ref(&dedupe_key)).await;

        if waited_for_inflight || keys_to_fetch.is_empty() {
            let refreshed = {
                let guard = self
                    .history_cache
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                guard.get(&cache_key).cloned()
            };
            if let Some(cached) = refreshed {
                drop(inflight_guard);
                let warning = if cached.aggregated.is_empty() {
                    Some(
                        "Sin registros históricos recientes para este objeto en el servidor seleccionado."
                            .to_string(),
                    )
                } else {
                    None
                };
                return Ok(MarketHistoryResponse {
                    server: req.server,
                    item_id,
                    quality: target_quality,
                    days,
                    time_scale,
                    series: cached.series,
                    aggregated: cached.aggregated,
                    warning,
                    rate_limited: false,
                    cooldown_secs: 0,
                });
            }
            if let Some(rem) = self.remaining_history_cooldown_secs() {
                drop(inflight_guard);
                let (series, aggregated) = cached_entry
                    .map(|c| (c.series, c.aggregated))
                    .unwrap_or_default();
                return Ok(MarketHistoryResponse {
                    server: req.server,
                    item_id,
                    quality: target_quality,
                    days,
                    time_scale,
                    series,
                    aggregated,
                    warning: None,
                    rate_limited: true,
                    cooldown_secs: rem,
                });
            }
            if keys_to_fetch.is_empty() {
                drop(inflight_guard);
                let (series, aggregated) = cached_entry
                    .map(|c| (c.series, c.aggregated))
                    .unwrap_or_default();
                return Ok(MarketHistoryResponse {
                    server: req.server,
                    item_id,
                    quality: target_quality,
                    days,
                    time_scale,
                    series,
                    aggregated,
                    warning: Some(
                        "Sin registros históricos recientes para este objeto en el servidor seleccionado."
                            .to_string(),
                    ),
                    rate_limited: false,
                    cooldown_secs: 0,
                });
            }
        }

        let qualities_param = history_mode.qualities_param();
        let url = build_aodp_history_url(
            req.server,
            &item_id,
            &target_cities,
            qualities_param.as_deref(),
            time_scale,
        );
        #[cfg(debug_assertions)]
        let started = Instant::now();

        let result = match self.http.get(&url).send().await {
            Ok(resp) if resp.status() == StatusCode::TOO_MANY_REQUESTS => {
                let retry = parse_retry_after_secs(&resp);
                #[cfg(debug_assertions)]
                {
                    let status = resp.status();
                    let elapsed_ms = started.elapsed().as_millis();
                    let retry_hdr = format_retry_after_debug(&resp);
                    let body = resp.text().await.unwrap_or_default();
                    eprintln!(
                        "[AODP] GET {url} -> {status} ({elapsed_ms}ms) Retry-After={retry_hdr} body={:?}",
                        body_snippet(&body)
                    );
                }
                let rem = self.record_history_rate_limit(retry);
                let (series, aggregated) = cached_entry
                    .map(|c| (c.series, c.aggregated))
                    .unwrap_or_default();
                Ok(MarketHistoryResponse {
                    server: req.server,
                    item_id,
                    quality: target_quality,
                    days,
                    time_scale,
                    series,
                    aggregated,
                    warning: None,
                    rate_limited: true,
                    cooldown_secs: rem,
                })
            }
            Ok(resp) if resp.status().is_success() => {
                #[cfg(debug_assertions)]
                {
                    let status = resp.status();
                    let elapsed_ms = started.elapsed().as_millis();
                    eprintln!("[AODP] GET {url} -> {status} ({elapsed_ms}ms)");
                }
                record_recent_dedupe(
                    &self.history_dedupe,
                    [dedupe_key],
                    LIVE_FETCH_DEDUPE_WINDOW,
                );
                match resp.text().await {
                    Ok(body) => match parse_aodp_history_json_with_scale(&body, days, time_scale) {
                        Ok(raw_series) => {
                            let series = if target_quality == 0 || !item_supports_quality(&item_id)
                            {
                                merge_history_series_by_city(raw_series, days, time_scale)
                            } else {
                                raw_series
                            };
                            let royal_series: Vec<CityPriceHistory> = series
                                .iter()
                                .filter(|s| !s.city.eq_ignore_ascii_case("Black Market"))
                                .cloned()
                                .collect();
                            let agg_source = if royal_series.is_empty() {
                                series.as_slice()
                            } else {
                                royal_series.as_slice()
                            };
                            let aggregated =
                                aggregate_history_points_with_scale(agg_source, days, time_scale);
                            {
                                let mut guard = self
                                    .history_cache
                                    .lock()
                                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                                if guard.len() >= MAX_HISTORY_CACHE_ENTRIES {
                                    guard.retain(|_, v| now - v.fetched_at <= HISTORY_CACHE_TTL_SECS);
                                    if guard.len() >= MAX_HISTORY_CACHE_ENTRIES {
                                        if let Some(oldest_key) = guard
                                            .iter()
                                            .min_by_key(|(_, v)| v.fetched_at)
                                            .map(|(k, _)| k.clone())
                                        {
                                            guard.remove(&oldest_key);
                                        }
                                    }
                                }
                                guard.insert(
                                    cache_key,
                                    CachedHistoryEntry {
                                        fetched_at: now,
                                        series: series.clone(),
                                        aggregated: aggregated.clone(),
                                    },
                                );
                            }
                            let warning = if aggregated.is_empty() {
                                Some(
                                    "Sin registros históricos recientes para este objeto en el servidor seleccionado."
                                        .to_string(),
                                )
                            } else {
                                None
                            };
                            Ok(MarketHistoryResponse {
                                server: req.server,
                                item_id,
                                quality: target_quality,
                                days,
                                time_scale,
                                series,
                                aggregated,
                                warning,
                                rate_limited: false,
                                cooldown_secs: 0,
                            })
                        }
                        Err(e) => Ok(MarketHistoryResponse {
                            server: req.server,
                            item_id,
                            quality: target_quality,
                            days,
                            time_scale,
                            series: Vec::new(),
                            aggregated: Vec::new(),
                            warning: Some(format!(
                                "No se pudo interpretar el historial de precios ({e})."
                            )),
                            rate_limited: false,
                            cooldown_secs: 0,
                        }),
                    },
                    Err(e) => Ok(MarketHistoryResponse {
                        server: req.server,
                        item_id,
                        quality: target_quality,
                        days,
                        time_scale,
                        series: Vec::new(),
                        aggregated: Vec::new(),
                        warning: Some(format!("Error leyendo respuesta histórica ({e}).")),
                        rate_limited: false,
                        cooldown_secs: 0,
                    }),
                }
            }
            Ok(resp) => {
                let status = resp.status();
                #[cfg(debug_assertions)]
                {
                    let elapsed_ms = started.elapsed().as_millis();
                    let retry_hdr = format_retry_after_debug(&resp);
                    let body = resp.text().await.unwrap_or_default();
                    eprintln!(
                        "[AODP] GET {url} -> {status} ({elapsed_ms}ms) Retry-After={retry_hdr} body={:?}",
                        body_snippet(&body)
                    );
                }
                record_recent_dedupe(
                    &self.history_dedupe,
                    [dedupe_key],
                    LIVE_ERROR_DEDUPE_WINDOW,
                );
                Ok(MarketHistoryResponse {
                    server: req.server,
                    item_id,
                    quality: target_quality,
                    days,
                    time_scale,
                    series: Vec::new(),
                    aggregated: Vec::new(),
                    warning: Some(format!(
                        "El servidor de historial devolvió HTTP {status}."
                    )),
                    rate_limited: false,
                    cooldown_secs: 0,
                })
            }
            Err(e) => {
                #[cfg(debug_assertions)]
                eprintln!(
                    "[AODP] GET {url} -> ERROR ({}ms) err={e}",
                    started.elapsed().as_millis()
                );
                record_recent_dedupe(
                    &self.history_dedupe,
                    [dedupe_key],
                    LIVE_ERROR_DEDUPE_WINDOW,
                );
                Ok(MarketHistoryResponse {
                    server: req.server,
                    item_id,
                    quality: target_quality,
                    days,
                    time_scale,
                    series: Vec::new(),
                    aggregated: Vec::new(),
                    warning: Some(format!(
                        "Sin conexión para obtener tendencia histórica ({e})."
                    )),
                    rate_limited: false,
                    cooldown_secs: 0,
                })
            }
        };
        drop(inflight_guard);
        result
    }

    /// Fetches live AODP prices for a crafting target AND all its required materials in a
    /// SINGLE batched HTTP GET request (no quality-mode splitting, zero 429 burst spam),
    /// persisting every quote into SQLite cache.
    pub async fn fetch_crafting_prices_batched(
        &self,
        db: &Database,
        catalog: &ItemCatalog,
        req: &MarketPriceRequest<'_>,
    ) -> Result<MarketQueryResponse, AodpError> {
        let server = req.server;
        let ttl = req.ttl_secs.max(60);
        let now = Utc::now().timestamp();

        let mut normalized_ids: Vec<String> = Vec::new();
        for raw in req.item_ids {
            let norm = sanitize_market_item_id(raw);
            if !norm.is_empty() && !normalized_ids.contains(&norm) {
                normalized_ids.push(norm);
            }
        }
        if normalized_ids.is_empty() {
            return Err(AodpError::EmptyItemList);
        }

        let target_cities: Vec<String> = if req.locations.is_empty() {
            MARKET_CITIES.iter().map(|c| (*c).to_string()).collect()
        } else {
            req.locations.to_vec()
        };

        let cached_all = db.get_cached_prices(server, &normalized_ids)?;
        let mut cache_by_item: HashMap<String, Vec<PriceCacheEntry>> = HashMap::new();
        for entry in cached_all {
            cache_by_item
                .entry(entry.item_id.clone())
                .or_default()
                .push(entry);
        }

        let mut missing_ids: Vec<String> = Vec::new();
        if !req.cache_only {
            for id in &normalized_ids {
                if req.force_refresh {
                    missing_ids.push(id.clone());
                    continue;
                }
                let mode = query_quality_mode_for_item(id, req.quality);
                if !cache_is_fresh_for_mode(cache_by_item.get(id), mode, now, ttl) {
                    missing_ids.push(id.clone());
                }
            }
        }

        let mut fetched_live_count = 0usize;
        let mut did_live_request = false;
        let mut warning: Option<String> = None;
        let mut rate_limited = false;
        let mut cooldown_secs = 0u64;

        if !missing_ids.is_empty() {
            if let Some(rem) = self.remaining_prices_cooldown_secs() {
                rate_limited = true;
                cooldown_secs = rem;
            } else {
                let candidate_keys: Vec<LivePriceDedupeKey> = missing_ids
                    .iter()
                    .map(|id| (server, id.clone(), QueryQualityMode::NoFilter))
                    .collect();

                let (keys_to_fetch, inflight_guard, waited_for_inflight) =
                    acquire_dedupe_slots(&self.price_dedupe, &candidate_keys).await;

                if waited_for_inflight {
                    let refreshed = db.get_cached_prices(server, &normalized_ids)?;
                    cache_by_item.clear();
                    for entry in refreshed {
                        cache_by_item
                            .entry(entry.item_id.clone())
                            .or_default()
                            .push(entry);
                    }
                }

                if let Some(rem) = self.remaining_prices_cooldown_secs() {
                    drop(inflight_guard);
                    rate_limited = true;
                    cooldown_secs = rem;
                } else if !keys_to_fetch.is_empty() {
                    let batch_ids: Vec<String> =
                        keys_to_fetch.into_iter().map(|(_, id, _)| id).collect();
                    // Single batched request omitting `qualities=` returns quality 1 for materials
                    // AND qualities 1..5 for gear in ONE HTTP call.
                    let url = build_aodp_prices_url(server, &batch_ids, &target_cities, None);
                    #[cfg(debug_assertions)]
                    let started = Instant::now();

                    match self.http.get(&url).send().await {
                        Ok(resp) if resp.status() == StatusCode::TOO_MANY_REQUESTS => {
                            let retry = parse_retry_after_secs(&resp);
                            cooldown_secs = self.record_prices_rate_limit(retry);
                            rate_limited = true;
                        }
                        Ok(resp) if resp.status().is_success() => {
                            #[cfg(debug_assertions)]
                            eprintln!(
                                "[AODP-CRAFT] GET {url} -> {} ({}ms)",
                                resp.status(),
                                started.elapsed().as_millis()
                            );
                            did_live_request = true;
                            record_recent_dedupe(
                                &self.price_dedupe,
                                batch_ids
                                    .iter()
                                    .map(|id| (server, id.clone(), QueryQualityMode::NoFilter)),
                                LIVE_FETCH_DEDUPE_WINDOW,
                            );
                            match resp.json::<Vec<AodpRawPrice>>().await {
                                Ok(raw_prices) => {
                                    let new_entries: Vec<PriceCacheEntry> = raw_prices
                                        .into_iter()
                                        .map(|raw| PriceCacheEntry {
                                            server,
                                            item_id: raw.item_id.to_ascii_uppercase(),
                                            city: raw.city,
                                            quality: raw.quality,
                                            sell_price_min: raw.sell_price_min.max(0),
                                            sell_price_min_date: raw.sell_price_min_date,
                                            buy_price_max: raw.buy_price_max.max(0),
                                            buy_price_max_date: raw.buy_price_max_date,
                                            fetched_at: now,
                                        })
                                        .collect();

                                    fetched_live_count += new_entries.len();
                                    if !new_entries.is_empty() {
                                        db.upsert_cached_prices(&new_entries)?;
                                    }
                                    for entry in new_entries {
                                        let list = cache_by_item
                                            .entry(entry.item_id.clone())
                                            .or_default();
                                        if let Some(existing) = list.iter_mut().find(|e| {
                                            e.city.eq_ignore_ascii_case(&entry.city)
                                                && e.quality == entry.quality
                                        }) {
                                            *existing = entry;
                                        } else {
                                            list.push(entry);
                                        }
                                    }
                                }
                                Err(e) => {
                                    warning = Some(format!(
                                        "Respuesta inesperada del servidor de precios ({e}). Mostrando caché local."
                                    ));
                                }
                            }
                        }
                        Ok(resp) => {
                            let status = resp.status();
                            record_recent_dedupe(
                                &self.price_dedupe,
                                batch_ids
                                    .iter()
                                    .map(|id| (server, id.clone(), QueryQualityMode::NoFilter)),
                                LIVE_ERROR_DEDUPE_WINDOW,
                            );
                            warning = Some(format!(
                                "El servidor de precios devolvió HTTP {status}. Mostrando caché local."
                            ));
                        }
                        Err(e) => {
                            record_recent_dedupe(
                                &self.price_dedupe,
                                batch_ids
                                    .iter()
                                    .map(|id| (server, id.clone(), QueryQualityMode::NoFilter)),
                                LIVE_ERROR_DEDUPE_WINDOW,
                            );
                            warning = Some(format!(
                                "Sin conexión con el servidor de precios ({e}). Mostrando caché local."
                            ));
                        }
                    }
                    drop(inflight_guard);
                } else {
                    drop(inflight_guard);
                }
            }
        }

        let mut comparisons = Vec::with_capacity(normalized_ids.len());
        for id in &normalized_ids {
            let effective_q = effective_quality_for_item(id, req.quality);
            let supports_q = item_supports_quality(id);
            let supports_ench = item_supports_enchantment(id);
            let entries = cache_by_item.get(id).map(Vec::as_slice).unwrap_or(&[]);

            let ordered_quotes =
                aggregate_city_quotes(entries, &target_cities, effective_q, supports_q, now, ttl);

            let mut cheapest_sell: Option<(String, i64, u8)> = None;
            let mut highest_buy: Option<(String, i64, u8)> = None;
            let mut bm_buy = 0i64;
            let mut bm_buy_quality = 0u8;
            let mut bm_sell = 0i64;

            for q in &ordered_quotes {
                if q.city.eq_ignore_ascii_case("Black Market") {
                    bm_buy = q.buy_price_max;
                    bm_buy_quality = q.buy_quality;
                    bm_sell = q.sell_price_min;
                } else if q.sell_price_min > 0 {
                    match &cheapest_sell {
                        Some((_, cur, _)) if q.sell_price_min >= *cur => {}
                        _ => {
                            cheapest_sell =
                                Some((q.city.clone(), q.sell_price_min, q.sell_quality))
                        }
                    }
                }
                if q.buy_price_max > 0 {
                    match &highest_buy {
                        Some((_, cur, _)) if q.buy_price_max <= *cur => {}
                        _ => {
                            highest_buy = Some((q.city.clone(), q.buy_price_max, q.buy_quality))
                        }
                    }
                }
            }

            let (cheapest_sell_city, cheapest_sell_price, cheapest_sell_quality) =
                match cheapest_sell {
                    Some((c, p, qual)) => (Some(c), p, qual),
                    None => (None, 0, 0),
                };
            let (highest_buy_city, highest_buy_price, highest_buy_quality) = match highest_buy {
                Some((c, p, qual)) => (Some(c), p, qual),
                None => (None, 0, 0),
            };

            let best_exit = bm_buy.max(highest_buy_price);
            let arbitrage_profit_silver =
                if cheapest_sell_price > 0 && best_exit > cheapest_sell_price {
                    best_exit - cheapest_sell_price
                } else {
                    0
                };

            let (display_name_en, display_name_es) = catalog.resolve_display_names(id);

            comparisons.push(ItemMarketComparison {
                item_id: id.clone(),
                display_name_en,
                display_name_es,
                quality: effective_q,
                supports_quality: supports_q,
                supports_enchantment: supports_ench,
                quotes: ordered_quotes,
                cheapest_sell_city,
                cheapest_sell_price,
                cheapest_sell_quality,
                highest_buy_city,
                highest_buy_price,
                highest_buy_quality,
                black_market_buy_price: bm_buy,
                black_market_buy_quality: bm_buy_quality,
                black_market_sell_price: bm_sell,
                arbitrage_profit_silver,
            });
        }

        Ok(MarketQueryResponse {
            server,
            items: comparisons,
            from_cache_only: !did_live_request,
            fetched_live_count,
            warning,
            rate_limited,
            cooldown_secs,
        })
    }

    /// Lightweight visible-slice batch price loader for Mercado catalog tiles.
    /// Reads SQLite cache first, then fetches ONLY missing/stale items for the visible
    /// slice (capped to `MAX_CATALOG_SLICE_ITEMS`) in AT MOST 1 single batched AODP request.
    /// Never bulk-scrapes the catalog and degrades cleanly to cached quotes on 429/offline.
    pub async fn fetch_catalog_slice_prices(
        &self,
        db: &Database,
        server: AlbionServer,
        item_ids: &[String],
        ttl_secs: i64,
        cache_only: bool,
    ) -> Result<CatalogSlicePricesResponse, AodpError> {
        let mut normalized_ids: Vec<String> = Vec::new();
        for raw in item_ids {
            let norm = sanitize_market_item_id(raw);
            if !norm.is_empty() && !normalized_ids.contains(&norm) {
                normalized_ids.push(norm);
                if normalized_ids.len() >= MAX_CATALOG_SLICE_ITEMS {
                    break;
                }
            }
        }
        if normalized_ids.is_empty() {
            return Ok(CatalogSlicePricesResponse {
                server,
                quotes: Vec::new(),
                from_cache_only: true,
                fetched_live_count: 0,
                rate_limited: false,
                cooldown_secs: 0,
            });
        }

        let target_cities: Vec<String> = MARKET_CITIES.iter().map(|c| (*c).to_string()).collect();
        let now = Utc::now().timestamp();
        let ttl = ttl_secs.max(60);

        let cached_all = db.get_cached_prices(server, &normalized_ids)?;
        let mut cache_by_item: HashMap<String, Vec<PriceCacheEntry>> = HashMap::new();
        for entry in cached_all {
            cache_by_item
                .entry(entry.item_id.clone())
                .or_default()
                .push(entry);
        }

        let mut missing_ids: Vec<String> = Vec::new();
        if !cache_only {
            for id in &normalized_ids {
                if !cache_is_fresh_for_mode(
                    cache_by_item.get(id),
                    QueryQualityMode::NoFilter,
                    now,
                    ttl,
                ) {
                    missing_ids.push(id.clone());
                }
            }
        }

        let mut fetched_live_count = 0usize;
        let mut did_live_request = false;
        let mut rate_limited = false;
        let mut cooldown_secs = 0u64;
        let mut live_updated_ids: std::collections::HashSet<String> =
            std::collections::HashSet::new();

        if !missing_ids.is_empty() {
            if let Some(rem) = self.remaining_prices_cooldown_secs() {
                rate_limited = true;
                cooldown_secs = rem;
            } else {
                // Keep the single batched URL well below AODP's safe URL length budget.
                let mut bounded_missing: Vec<String> = Vec::new();
                let mut chars_used = 0usize;
                for id in missing_ids {
                    let add_len = id.len() + usize::from(!bounded_missing.is_empty());
                    if !bounded_missing.is_empty()
                        && chars_used + add_len > MAX_CATALOG_SLICE_IDS_CHARS
                    {
                        break;
                    }
                    chars_used += add_len;
                    bounded_missing.push(id);
                }

                let candidate_keys: Vec<LivePriceDedupeKey> = bounded_missing
                    .iter()
                    .map(|id| (server, id.clone(), QueryQualityMode::NoFilter))
                    .collect();

                let (keys_to_fetch, inflight_guard, waited_for_inflight) =
                    acquire_dedupe_slots(&self.price_dedupe, &candidate_keys).await;

                if waited_for_inflight {
                    let refreshed = db.get_cached_prices(server, &normalized_ids)?;
                    cache_by_item.clear();
                    for entry in refreshed {
                        cache_by_item
                            .entry(entry.item_id.clone())
                            .or_default()
                            .push(entry);
                    }
                }

                if let Some(rem) = self.remaining_prices_cooldown_secs() {
                    drop(inflight_guard);
                    rate_limited = true;
                    cooldown_secs = rem;
                } else if !keys_to_fetch.is_empty() {
                    let batch_ids: Vec<String> =
                        keys_to_fetch.into_iter().map(|(_, id, _)| id).collect();
                    let url = build_aodp_prices_url(server, &batch_ids, &target_cities, None);
                    #[cfg(debug_assertions)]
                    let started = Instant::now();

                    match self.http.get(&url).send().await {
                        Ok(resp) if resp.status() == StatusCode::TOO_MANY_REQUESTS => {
                            let retry = parse_retry_after_secs(&resp);
                            cooldown_secs = self.record_prices_rate_limit(retry);
                            rate_limited = true;
                        }
                        Ok(resp) if resp.status().is_success() => {
                            #[cfg(debug_assertions)]
                            eprintln!(
                                "[AODP-SLICE] GET {} items -> {} ({}ms)",
                                batch_ids.len(),
                                resp.status(),
                                started.elapsed().as_millis()
                            );
                            did_live_request = true;
                            record_recent_dedupe(
                                &self.price_dedupe,
                                batch_ids
                                    .iter()
                                    .map(|id| (server, id.clone(), QueryQualityMode::NoFilter)),
                                LIVE_FETCH_DEDUPE_WINDOW,
                            );
                            if let Ok(raw_prices) = resp.json::<Vec<AodpRawPrice>>().await {
                                let new_entries: Vec<PriceCacheEntry> = raw_prices
                                    .into_iter()
                                    .map(|raw| PriceCacheEntry {
                                        server,
                                        item_id: raw.item_id.to_ascii_uppercase(),
                                        city: raw.city,
                                        quality: raw.quality,
                                        sell_price_min: raw.sell_price_min.max(0),
                                        sell_price_min_date: raw.sell_price_min_date,
                                        buy_price_max: raw.buy_price_max.max(0),
                                        buy_price_max_date: raw.buy_price_max_date,
                                        fetched_at: now,
                                    })
                                    .collect();

                                fetched_live_count += new_entries.len();
                                if !new_entries.is_empty() {
                                    db.upsert_cached_prices(&new_entries)?;
                                }
                                for entry in new_entries {
                                    live_updated_ids.insert(entry.item_id.clone());
                                    let list = cache_by_item
                                        .entry(entry.item_id.clone())
                                        .or_default();
                                    if let Some(existing) = list.iter_mut().find(|e| {
                                        e.city.eq_ignore_ascii_case(&entry.city)
                                            && e.quality == entry.quality
                                    }) {
                                        *existing = entry;
                                    } else {
                                        list.push(entry);
                                    }
                                }
                            }
                        }
                        Ok(_) | Err(_) => {
                            record_recent_dedupe(
                                &self.price_dedupe,
                                batch_ids
                                    .iter()
                                    .map(|id| (server, id.clone(), QueryQualityMode::NoFilter)),
                                LIVE_ERROR_DEDUPE_WINDOW,
                            );
                        }
                    }
                    drop(inflight_guard);
                } else {
                    drop(inflight_guard);
                }
            }
        }

        let mut quotes = Vec::with_capacity(normalized_ids.len());
        for id in &normalized_ids {
            let entries = cache_by_item.get(id).map(Vec::as_slice).unwrap_or(&[]);
            let mut best_royal_sell: Option<(String, i64)> = None;
            let mut best_any_sell: Option<(String, i64)> = None;
            let mut best_buy: Option<(String, i64)> = None;

            for entry in entries {
                let is_bm = entry.city.eq_ignore_ascii_case("Black Market");
                if entry.sell_price_min > 0 {
                    match &best_any_sell {
                        Some((_, cur)) if entry.sell_price_min >= *cur => {}
                        _ => best_any_sell = Some((entry.city.clone(), entry.sell_price_min)),
                    }
                    if !is_bm {
                        match &best_royal_sell {
                            Some((_, cur)) if entry.sell_price_min >= *cur => {}
                            _ => {
                                best_royal_sell = Some((entry.city.clone(), entry.sell_price_min));
                            }
                        }
                    }
                }
                if entry.buy_price_max > 0 {
                    match &best_buy {
                        Some((_, cur)) if entry.buy_price_max <= *cur => {}
                        _ => best_buy = Some((entry.city.clone(), entry.buy_price_max)),
                    }
                }
            }

            let chosen_sell = best_royal_sell.or(best_any_sell);
            let (best_sell_city, best_sell_price) = match chosen_sell {
                Some((c, p)) => (Some(c), p),
                None => (None, 0),
            };
            let (best_buy_city, best_buy_price) = match best_buy {
                Some((c, p)) => (Some(c), p),
                None => (None, 0),
            };

            quotes.push(CatalogSlicePriceQuote {
                item_id: id.clone(),
                best_sell_price,
                best_sell_city,
                best_buy_price,
                best_buy_city,
                from_cache: !live_updated_ids.contains(id),
            });
        }

        Ok(CatalogSlicePricesResponse {
            server,
            quotes,
            from_cache_only: !did_live_request,
            fetched_live_count,
            rate_limited,
            cooldown_secs,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_aggregates_aodp_history_payload() {
        let sample = r#"[
            {
                "location": "Caerleon",
                "item_id": "T8_BAG",
                "quality": 1,
                "data": [
                    { "item_count": 10, "avg_price": 190000, "timestamp": "2026-03-12T00:00:00" },
                    { "item_count": 0,  "avg_price": 0,      "timestamp": "2026-03-11T00:00:00" },
                    { "item_count": 20, "avg_price": 180000, "timestamp": "2026-03-10T00:00:00" },
                    { "item_count": 15, "avg_price": 185000, "timestamp": "2026-03-11T00:00:00" }
                ]
            },
            {
                "location": "Lymhurst",
                "item_id": "T8_BAG",
                "quality": 1,
                "data": [
                    { "item_count": 10, "avg_price": 210000, "timestamp": "2026-03-12T00:00:00" },
                    { "item_count": 5,  "avg_price": 195000, "timestamp": "2026-03-11T00:00:00" }
                ]
            }
        ]"#;

        let series = parse_aodp_history_json(sample, 7).expect("history json should parse");
        assert_eq!(series.len(), 2);

        // Zero-price point filtered out and timestamps sorted chronologically.
        assert_eq!(series[0].city, "Caerleon");
        assert_eq!(series[0].points.len(), 3);
        assert_eq!(series[0].points[0].timestamp, "2026-03-10T00:00:00");
        assert_eq!(series[0].points[2].timestamp, "2026-03-12T00:00:00");

        // Aggregated daily points should be volume-weighted across cities.
        let agg = aggregate_history_points(&series, 7);
        assert_eq!(agg.len(), 3);
        assert_eq!(agg[0].timestamp, "2026-03-10");
        assert_eq!(agg[0].avg_price, 180_000);
        // 2026-03-11: (185000*15 + 195000*5) / 20 = 187500
        assert_eq!(agg[1].timestamp, "2026-03-11");
        assert_eq!(agg[1].avg_price, 187_500);
        assert_eq!(agg[1].item_count, 20);
        // 2026-03-12: (190000*10 + 210000*10) / 20 = 200000
        assert_eq!(agg[2].timestamp, "2026-03-12");
        assert_eq!(agg[2].avg_price, 200_000);
    }

    #[test]
    fn clamps_history_points_to_requested_day_window_and_handles_empty() {
        let empty = parse_aodp_history_json("[]", 7).expect("empty array should parse");
        assert!(empty.is_empty());
        assert!(aggregate_history_points(&empty, 7).is_empty());

        let sample = r#"[
            {
                "location": "Martlock",
                "item_id": "T8_2H_CLEAVER_HELL",
                "quality": 2,
                "data": [
                    { "item_count": 3, "avg_price": 1000000, "timestamp": "2026-03-01T00:00:00" },
                    { "item_count": 4, "avg_price": 1100000, "timestamp": "2026-03-02T00:00:00" },
                    { "item_count": 5, "avg_price": 1200000, "timestamp": "2026-03-03T00:00:00" },
                    { "item_count": 6, "avg_price": 1300000, "timestamp": "2026-03-04T00:00:00" }
                ]
            }
        ]"#;

        let clamped = parse_aodp_history_json(sample, 2).expect("clamped history should parse");
        assert_eq!(clamped[0].points.len(), 2);
        assert_eq!(clamped[0].points[0].timestamp, "2026-03-03T00:00:00");
        assert_eq!(clamped[0].points[1].timestamp, "2026-03-04T00:00:00");
    }

    #[test]
    fn parses_and_aggregates_multi_timescale_history_24h_7d_30d() {
        let cities: Vec<String> = MARKET_CITIES.iter().map(|c| (*c).to_string()).collect();

        // Verify URL construction across 24H (time-scale=1), 7D (time-scale=6), 30D (time-scale=24)
        let url_24h = build_aodp_history_url(
            AlbionServer::Americas,
            "T8_2H_CLEAVER_HELL",
            &cities,
            Some("1,2,3,4,5"),
            1,
        );
        assert!(url_24h.contains("time-scale=1&locations="));
        assert!(url_24h.contains("Black%20Market"));

        let url_7d = build_aodp_history_url(
            AlbionServer::Europe,
            "T8_2H_CLEAVER_HELL",
            &cities,
            None,
            6,
        );
        assert!(url_7d.contains("time-scale=6&locations="));

        let url_30d = build_aodp_history_url(
            AlbionServer::Asia,
            "T8_2H_CLEAVER_HELL",
            &cities,
            Some("2"),
            99, // invalid time_scale normalizes to 24
        );
        assert!(url_30d.contains("time-scale=24&locations="));

        // Hourly (time-scale=1) and 6-hour (time-scale=6) buckets must preserve intra-day timestamps
        let intraday = r#"[
            {
                "location": "Caerleon",
                "item_id": "T8_BAG",
                "quality": 1,
                "data": [
                    { "item_count": 4, "avg_price": 200000, "timestamp": "2026-12-26T06:00:00" },
                    { "item_count": 6, "avg_price": 210000, "timestamp": "2026-12-26T12:00:00" },
                    { "item_count": 8, "avg_price": 220000, "timestamp": "2026-12-26T18:00:00" }
                ]
            },
            {
                "location": "Martlock",
                "item_id": "T8_BAG",
                "quality": 1,
                "data": [
                    { "item_count": 4, "avg_price": 220000, "timestamp": "2026-12-26T06:00:00" },
                    { "item_count": 6, "avg_price": 230000, "timestamp": "2026-12-26T12:00:00" }
                ]
            }
        ]"#;

        let parsed_1h =
            parse_aodp_history_json_with_scale(intraday, 1, 1).expect("1h history should parse");
        assert_eq!(parsed_1h[0].points.len(), 3);
        let agg_1h = aggregate_history_points_with_scale(&parsed_1h, 1, 1);
        assert_eq!(agg_1h.len(), 3);
        assert_eq!(agg_1h[0].timestamp, "2026-12-26T06:00:00");
        assert_eq!(agg_1h[0].avg_price, 210_000);
        assert_eq!(agg_1h[0].item_count, 8);
        assert_eq!(agg_1h[1].timestamp, "2026-12-26T12:00:00");
        assert_eq!(agg_1h[1].avg_price, 220_000);
        assert_eq!(agg_1h[2].timestamp, "2026-12-26T18:00:00");
        assert_eq!(agg_1h[2].avg_price, 220_000);

        let parsed_6h =
            parse_aodp_history_json_with_scale(intraday, 7, 6).expect("6h history should parse");
        let agg_6h = aggregate_history_points_with_scale(&parsed_6h, 7, 6);
        assert_eq!(agg_6h.len(), 3);

        // Daily (time-scale=24) collapses same-day entries cleanly into YYYY-MM-DD
        let agg_24h = aggregate_history_points_with_scale(&parsed_6h, 30, 24);
        assert_eq!(agg_24h.len(), 1);
        assert_eq!(agg_24h[0].timestamp, "2026-12-26");
    }

    #[test]
    fn coerces_non_quality_items_to_quality_one_and_preserves_all_qualities_for_gear() {
        assert_eq!(effective_quality_for_item("T4_ORE", 4), 1);
        assert_eq!(effective_quality_for_item("T4_ORE", 0), 1);
        assert_eq!(effective_quality_for_item("T8_METALBAR", 5), 1);
        assert_eq!(effective_quality_for_item("T6_PLANKS_LEVEL1@1", 3), 1);
        assert_eq!(effective_quality_for_item("T8_POTION_REVIVE", 4), 1);
        assert_eq!(effective_quality_for_item("T6_MOUNT_DIREWOLF", 0), 1);
        assert_eq!(effective_quality_for_item("T8_2H_TOOL_TRACKING", 0), 1);

        // Gear preserves quality=0 ("All qualities") and specific qualities 1..=5
        assert_eq!(effective_quality_for_item("T8_2H_CLEAVER_HELL", 0), 0);
        assert_eq!(effective_quality_for_item("T8_2H_CLEAVER_HELL", 4), 4);
        assert_eq!(effective_quality_for_item("T8_ARMOR_CLOTH_SET2", 3), 3);

        // Query modes distinguish non-quality (no filter), quality=0 (1,2,3,4,5), and single quality
        assert_eq!(
            query_quality_mode_for_item("T5_ORE_LEVEL1@1", 0).qualities_param(),
            None
        );
        assert_eq!(
            query_quality_mode_for_item("T6_MOUNT_DIREWOLF", 0).qualities_param(),
            None
        );
        assert_eq!(
            query_quality_mode_for_item("T8_2H_TOOL_TRACKING", 2).qualities_param(),
            None
        );
        assert_eq!(
            query_quality_mode_for_item("T8_2H_CLEAVER_HELL", 0).qualities_param().as_deref(),
            Some("1,2,3,4,5")
        );
        assert_eq!(
            query_quality_mode_for_item("T8_2H_CLEAVER_HELL", 3).qualities_param().as_deref(),
            Some("3")
        );
    }

    #[test]
    fn builds_canonical_regional_aodp_urls_with_encoded_cities() {
        let cities: Vec<String> = MARKET_CITIES.iter().map(|c| (*c).to_string()).collect();

        // Americas + gear with quality=0 -> west host + qualities=1,2,3,4,5
        let west_url = build_aodp_prices_url(
            AlbionServer::Americas,
            &["T8_2H_CLEAVER_HELL@2".to_string()],
            &cities,
            Some("1,2,3,4,5"),
        );
        assert!(west_url.starts_with("https://west.albion-online-data.com/api/v2/stats/prices/T8_2H_CLEAVER_HELL@2.json?"));
        assert!(west_url.contains("Fort%20Sterling"));
        assert!(west_url.contains("Black%20Market"));
        assert!(west_url.ends_with("&qualities=1,2,3,4,5"));

        // Europe + enchanted resource -> europe host + _LEVEL1@1 + no qualities param
        let eu_url = build_aodp_prices_url(
            AlbionServer::Europe,
            &["T5_ORE_LEVEL1@1".to_string()],
            &cities,
            None,
        );
        assert!(eu_url.starts_with("https://europe.albion-online-data.com/api/v2/stats/prices/T5_ORE_LEVEL1@1.json?"));
        assert!(!eu_url.contains("qualities="));

        // Asia -> east host
        let asia_url = build_aodp_prices_url(
            AlbionServer::Asia,
            &["T6_MOUNT_DIREWOLF".to_string()],
            &cities,
            None,
        );
        assert!(asia_url.starts_with("https://east.albion-online-data.com/api/v2/stats/prices/T6_MOUNT_DIREWOLF.json?"));
    }

    #[tokio::test]
    async fn quality_zero_aggregates_lowest_nonzero_sell_and_highest_nonzero_buy_per_city() {
        let db = Database::open_in_memory().expect("in-memory db");
        let catalog = ItemCatalog::default();
        let aodp = AodpClient::new();
        let now = Utc::now().timestamp();

        // Seed all 5 qualities across cities with mixed zeros so quality=0 must pick
        // the lowest non-zero sell (with its sell_quality) and highest non-zero buy (with its buy_quality).
        let seed = vec![
            // Caerleon: Q1 sell=0 (ignore!), Q2 sell=480k buy=390k, Q3 sell=450k buy=410k, Q4 sell=520k buy=430k, Q5 sell=0 buy=0
            PriceCacheEntry {
                server: AlbionServer::Americas,
                item_id: "T8_2H_CLEAVER_HELL@1".to_string(),
                city: "Caerleon".to_string(),
                quality: 1,
                sell_price_min: 0,
                sell_price_min_date: "0001-01-01T00:00:00".to_string(),
                buy_price_max: 0,
                buy_price_max_date: "0001-01-01T00:00:00".to_string(),
                fetched_at: now,
            },
            PriceCacheEntry {
                server: AlbionServer::Americas,
                item_id: "T8_2H_CLEAVER_HELL@1".to_string(),
                city: "Caerleon".to_string(),
                quality: 2,
                sell_price_min: 480_000,
                sell_price_min_date: "2026-03-14T11:00:00".to_string(),
                buy_price_max: 390_000,
                buy_price_max_date: "2026-03-14T11:00:00".to_string(),
                fetched_at: now,
            },
            PriceCacheEntry {
                server: AlbionServer::Americas,
                item_id: "T8_2H_CLEAVER_HELL@1".to_string(),
                city: "Caerleon".to_string(),
                quality: 3,
                sell_price_min: 450_000,
                sell_price_min_date: "2026-03-14T12:00:00".to_string(),
                buy_price_max: 410_000,
                buy_price_max_date: "2026-03-14T12:00:00".to_string(),
                fetched_at: now,
            },
            PriceCacheEntry {
                server: AlbionServer::Americas,
                item_id: "T8_2H_CLEAVER_HELL@1".to_string(),
                city: "Caerleon".to_string(),
                quality: 4,
                sell_price_min: 520_000,
                sell_price_min_date: "2026-03-14T12:05:00".to_string(),
                buy_price_max: 430_000,
                buy_price_max_date: "2026-03-14T12:05:00".to_string(),
                fetched_at: now,
            },
            PriceCacheEntry {
                server: AlbionServer::Americas,
                item_id: "T8_2H_CLEAVER_HELL@1".to_string(),
                city: "Caerleon".to_string(),
                quality: 5,
                sell_price_min: 0,
                sell_price_min_date: "0001-01-01T00:00:00".to_string(),
                buy_price_max: 0,
                buy_price_max_date: "0001-01-01T00:00:00".to_string(),
                fetched_at: now,
            },
            // Fort Sterling: Q2 sell=420k (overall cheapest sell!), buy=370k
            PriceCacheEntry {
                server: AlbionServer::Americas,
                item_id: "T8_2H_CLEAVER_HELL@1".to_string(),
                city: "Fort Sterling".to_string(),
                quality: 2,
                sell_price_min: 420_000,
                sell_price_min_date: "2026-03-14T12:10:00".to_string(),
                buy_price_max: 370_000,
                buy_price_max_date: "2026-03-14T12:10:00".to_string(),
                fetched_at: now,
            },
            // Black Market: Q3 buy=510k (highest buy & BM exit!)
            PriceCacheEntry {
                server: AlbionServer::Americas,
                item_id: "T8_2H_CLEAVER_HELL@1".to_string(),
                city: "Black Market".to_string(),
                quality: 3,
                sell_price_min: 0,
                sell_price_min_date: "0001-01-01T00:00:00".to_string(),
                buy_price_max: 510_000,
                buy_price_max_date: "2026-03-14T12:15:00".to_string(),
                fetched_at: now,
            },
        ];
        db.upsert_cached_prices(&seed).expect("seed all qualities");

        let items = vec!["T8_2H_CLEAVER_HELL@1".to_string()];
        let req = MarketPriceRequest {
            server: AlbionServer::Americas,
            item_ids: &items,
            locations: &[],
            quality: 0,
            force_refresh: false,
            cache_only: false,
            ttl_secs: 900,
        };
        let resp = aodp
            .fetch_multi_city_prices(&db, &catalog, &req)
            .await
            .expect("should aggregate from fresh cache");

        assert!(resp.from_cache_only);
        assert!(!resp.rate_limited);
        assert_eq!(resp.warning, None);
        let cmp = &resp.items[0];
        assert_eq!(cmp.quality, 0);
        assert!(cmp.supports_quality);
        assert_eq!(cmp.cheapest_sell_city.as_deref(), Some("Fort Sterling"));
        assert_eq!(cmp.cheapest_sell_price, 420_000);
        assert_eq!(cmp.cheapest_sell_quality, 2);
        assert_eq!(cmp.highest_buy_city.as_deref(), Some("Black Market"));
        assert_eq!(cmp.highest_buy_price, 510_000);
        assert_eq!(cmp.highest_buy_quality, 3);
        assert_eq!(cmp.black_market_buy_price, 510_000);
        assert_eq!(cmp.black_market_buy_quality, 3);
        assert_eq!(cmp.arbitrage_profit_silver, 90_000);

        // Verify Caerleon picked Q3 for best sell (450k) and Q4 for best buy (430k)
        let caerleon = cmp.quotes.iter().find(|q| q.city == "Caerleon").expect("Caerleon row");
        assert_eq!(caerleon.sell_price_min, 450_000);
        assert_eq!(caerleon.sell_quality, 3);
        assert_eq!(caerleon.buy_price_max, 430_000);
        assert_eq!(caerleon.buy_quality, 4);
    }

    #[tokio::test]
    async fn canonicalizes_enchanted_resource_id_and_surfaces_empty_market_without_rate_limit() {
        let db = Database::open_in_memory().expect("in-memory db");
        let catalog = ItemCatalog::default();
        let aodp = AodpClient::new();
        let now = Utc::now().timestamp();

        // Seed fresh all-zero rows for T5_ORE_LEVEL1@1 (simulating HTTP 200 with zero prices)
        db.upsert_cached_prices(&[PriceCacheEntry {
            server: AlbionServer::Asia,
            item_id: "T5_ORE_LEVEL1@1".to_string(),
            city: "Caerleon".to_string(),
            quality: 1,
            sell_price_min: 0,
            sell_price_min_date: "0001-01-01T00:00:00".to_string(),
            buy_price_max: 0,
            buy_price_max_date: "0001-01-01T00:00:00".to_string(),
            fetched_at: now,
        }])
        .expect("seed zero cache");

        // Request using buggy T5_ORE@1 -> must normalize to T5_ORE_LEVEL1@1, never trigger rate limit,
        // and surface clear empty-market message when all cities are 0.
        let items = vec!["T5_ORE@1".to_string()];
        let req = MarketPriceRequest {
            server: AlbionServer::Asia,
            item_ids: &items,
            locations: &[],
            quality: 0,
            force_refresh: false,
            cache_only: false,
            ttl_secs: 900,
        };
        let resp = aodp
            .fetch_multi_city_prices(&db, &catalog, &req)
            .await
            .expect("empty zero response should succeed");

        assert!(!resp.rate_limited);
        assert_eq!(resp.cooldown_secs, 0);
        assert!(aodp.remaining_prices_cooldown_secs().is_none());
        assert_eq!(resp.warning.as_deref(), Some(EMPTY_MARKET_MESSAGE));
        assert_eq!(resp.items[0].item_id, "T5_ORE_LEVEL1@1");
        assert!(!resp.items[0].supports_quality);
        assert!(resp.items[0].supports_enchantment);
    }

    #[tokio::test]
    async fn serves_fresh_sqlite_cache_for_ore_even_when_high_quality_requested() {
        let db = Database::open_in_memory().expect("in-memory db");
        let catalog = ItemCatalog::default();
        let aodp = AodpClient::new();
        let now = Utc::now().timestamp();

        db.upsert_cached_prices(&[PriceCacheEntry {
            server: AlbionServer::Americas,
            item_id: "T4_ORE".to_string(),
            city: "Fort Sterling".to_string(),
            quality: 1,
            sell_price_min: 145,
            sell_price_min_date: "2026-03-14T12:00:00".to_string(),
            buy_price_max: 132,
            buy_price_max_date: "2026-03-14T12:00:00".to_string(),
            fetched_at: now,
        }])
        .expect("seed cache");

        let items = vec!["T4_ORE".to_string()];
        let req = MarketPriceRequest {
            server: AlbionServer::Americas,
            item_ids: &items,
            locations: &[],
            quality: 4, // User had Excellent selected; must coerce to 1 for ORE
            force_refresh: false,
            cache_only: false,
            ttl_secs: 900,
        };
        let resp = aodp
            .fetch_multi_city_prices(&db, &catalog, &req)
            .await
            .expect("should return cached ore prices");

        assert!(resp.from_cache_only);
        assert!(!resp.rate_limited);
        assert_eq!(resp.items.len(), 1);
        assert_eq!(resp.items[0].quality, 1);
        assert!(!resp.items[0].supports_quality);
        assert_eq!(resp.items[0].cheapest_sell_city.as_deref(), Some("Fort Sterling"));
        assert_eq!(resp.items[0].cheapest_sell_price, 145);
    }

    #[tokio::test]
    async fn respects_rate_limit_cooldown_without_hitting_network() {
        let db = Database::open_in_memory().expect("in-memory db");
        let catalog = ItemCatalog::default();
        let aodp = AodpClient::new();
        let _ = aodp.record_prices_rate_limit(Some(10));

        let items = vec!["T8_BAG".to_string()];
        let req = MarketPriceRequest {
            server: AlbionServer::Europe,
            item_ids: &items,
            locations: &[],
            quality: 2,
            force_refresh: true,
            cache_only: false,
            ttl_secs: 900,
        };
        let resp = aodp
            .fetch_multi_city_prices(&db, &catalog, &req)
            .await
            .expect("should short-circuit during cooldown");

        assert!(resp.rate_limited);
        assert!(resp.cooldown_secs > 0);
        assert!(resp.from_cache_only);
        assert!(resp.warning.is_none());
    }

    #[tokio::test]
    async fn history_429_does_not_block_prices_and_cache_only_serves_immediately() {
        let db = Database::open_in_memory().expect("in-memory db");
        let catalog = ItemCatalog::default();
        let aodp = AodpClient::new();
        let old_ts = Utc::now().timestamp() - 7200;

        db.upsert_cached_prices(&[PriceCacheEntry {
            server: AlbionServer::Americas,
            item_id: "T7_MOUNT_DIREBOAR".to_string(),
            city: "Caerleon".to_string(),
            quality: 1,
            sell_price_min: 750_000,
            sell_price_min_date: "2026-03-14T10:00:00".to_string(),
            buy_price_max: 700_000,
            buy_price_max_date: "2026-03-14T10:00:00".to_string(),
            fetched_at: old_ts,
        }])
        .expect("seed stale cache");

        // History 429 must NOT trigger prices cooldown
        let _ = aodp.record_history_rate_limit(Some(10));
        assert!(aodp.remaining_prices_cooldown_secs().is_none());
        assert!(aodp.remaining_history_cooldown_secs().is_some());

        // cache_only serves SQLite cache immediately even when stale and strips invalid mount enchant
        let items = vec!["T7_MOUNT_DIREBOAR@3".to_string()];
        let req = MarketPriceRequest {
            server: AlbionServer::Americas,
            item_ids: &items,
            locations: &[],
            quality: 1,
            force_refresh: false,
            cache_only: true,
            ttl_secs: 900,
        };
        let resp = aodp
            .fetch_multi_city_prices(&db, &catalog, &req)
            .await
            .expect("cache_only should succeed immediately");

        assert!(resp.from_cache_only);
        assert!(!resp.rate_limited);
        assert_eq!(resp.items[0].item_id, "T7_MOUNT_DIREBOAR");
        assert!(!resp.items[0].supports_enchantment);
        assert!(!resp.items[0].supports_quality);
        assert_eq!(resp.items[0].cheapest_sell_price, 750_000);
    }

    #[tokio::test]
    async fn deduplicates_recent_live_fetch_and_preserves_empty_market_without_429() {
        let db = Database::open_in_memory().expect("in-memory db");
        let catalog = ItemCatalog::default();
        let aodp = AodpClient::new();

        // Simulate a live HTTP 200 for T8_2H_TOOL_TRACKING that completed moments ago with empty rows.
        let key = (
            AlbionServer::Americas,
            "T8_2H_TOOL_TRACKING".to_string(),
            QueryQualityMode::NoFilter,
        );
        record_recent_dedupe(&aodp.price_dedupe, [key], LIVE_FETCH_DEDUPE_WINDOW);

        // Even with force_refresh=true and empty SQLite cache, the short-window dedupe
        // prevents firing a duplicate live HTTP call, never triggers 429, and surfaces empty-market.
        let items = vec!["T8_2H_TOOL_TRACKING".to_string()];
        let req = MarketPriceRequest {
            server: AlbionServer::Americas,
            item_ids: &items,
            locations: &[],
            quality: 0,
            force_refresh: true,
            cache_only: false,
            ttl_secs: 900,
        };
        let resp = aodp
            .fetch_multi_city_prices(&db, &catalog, &req)
            .await
            .expect("deduplicated request should succeed without network");

        assert!(resp.from_cache_only);
        assert!(!resp.rate_limited);
        assert_eq!(resp.cooldown_secs, 0);
        assert!(aodp.remaining_prices_cooldown_secs().is_none());
        assert_eq!(resp.warning.as_deref(), Some(EMPTY_MARKET_MESSAGE));
    }

    #[tokio::test]
    async fn coalesces_inflight_duplicate_price_request_without_second_http_call() {
        use std::sync::Arc;

        let db = Arc::new(Database::open_in_memory().expect("in-memory db"));
        let catalog = Arc::new(ItemCatalog::default());
        let aodp = Arc::new(AodpClient::new());

        let key = (
            AlbionServer::Americas,
            "T8_2H_TOOL_TRACKING".to_string(),
            QueryQualityMode::NoFilter,
        );
        let (tx, rx) = watch::channel(false);
        {
            let mut guard = aodp
                .price_dedupe
                .lock()
                .unwrap_or_else(|p| p.into_inner());
            guard.in_flight.insert(key.clone(), rx);
        }

        let db_bg = Arc::clone(&db);
        let aodp_bg = Arc::clone(&aodp);
        let key_bg = key.clone();
        let completer = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(30)).await;
            let now = Utc::now().timestamp();
            db_bg
                .upsert_cached_prices(&[PriceCacheEntry {
                    server: AlbionServer::Americas,
                    item_id: "T8_2H_TOOL_TRACKING".to_string(),
                    city: "Lymhurst".to_string(),
                    quality: 1,
                    sell_price_min: 239_999,
                    sell_price_min_date: "2026-12-25T22:50:00".to_string(),
                    buy_price_max: 0,
                    buy_price_max_date: "0001-01-01T00:00:00".to_string(),
                    fetched_at: now,
                }])
                .expect("upsert simulated live result");
            record_recent_dedupe(&aodp_bg.price_dedupe, [key_bg.clone()], LIVE_FETCH_DEDUPE_WINDOW);
            {
                let mut guard = aodp_bg
                    .price_dedupe
                    .lock()
                    .unwrap_or_else(|p| p.into_inner());
                guard.in_flight.remove(&key_bg);
            }
            let _ = tx.send(true);
        });

        let items = vec!["T8_2H_TOOL_TRACKING".to_string()];
        let req = MarketPriceRequest {
            server: AlbionServer::Americas,
            item_ids: &items,
            locations: &[],
            quality: 0,
            force_refresh: false,
            cache_only: false,
            ttl_secs: 900,
        };
        let resp = aodp
            .fetch_multi_city_prices(&db, &catalog, &req)
            .await
            .expect("coalesced request should resolve from in-flight cache update");
        completer.await.expect("completer task");

        assert!(resp.from_cache_only);
        assert!(!resp.rate_limited);
        assert_eq!(resp.items[0].cheapest_sell_city.as_deref(), Some("Lymhurst"));
        assert_eq!(resp.items[0].cheapest_sell_price, 239_999);
    }

    #[tokio::test]
    async fn catalog_slice_prices_serves_sqlite_cache_and_caps_batch_size() {
        let db = Database::open_in_memory().expect("in-memory db");
        let aodp = AodpClient::new();
        let now = Utc::now().timestamp();

        db.upsert_cached_prices(&[
            PriceCacheEntry {
                server: AlbionServer::Europe,
                item_id: "T6_2H_CLEAVER_HELL@1".to_string(),
                city: "Martlock".to_string(),
                quality: 2,
                sell_price_min: 315_000,
                sell_price_min_date: "2026-12-27T09:00:00".to_string(),
                buy_price_max: 270_000,
                buy_price_max_date: "2026-12-27T09:00:00".to_string(),
                fetched_at: now,
            },
            PriceCacheEntry {
                server: AlbionServer::Europe,
                item_id: "T6_2H_CLEAVER_HELL@1".to_string(),
                city: "Lymhurst".to_string(),
                quality: 3,
                sell_price_min: 298_000,
                sell_price_min_date: "2026-12-27T09:00:00".to_string(),
                buy_price_max: 280_000,
                buy_price_max_date: "2026-12-27T09:00:00".to_string(),
                fetched_at: now,
            },
            PriceCacheEntry {
                server: AlbionServer::Europe,
                item_id: "T6_2H_CLEAVER_HELL@1".to_string(),
                city: "Black Market".to_string(),
                quality: 2,
                sell_price_min: 180_000,
                sell_price_min_date: "2026-12-27T09:00:00".to_string(),
                buy_price_max: 330_000,
                buy_price_max_date: "2026-12-27T09:00:00".to_string(),
                fetched_at: now,
            },
        ])
        .expect("seed cache");

        // Fresh SQLite cache should satisfy cache_only=false with zero live HTTP calls,
        // preferring lowest royal-city sell price (Lymhurst 298k) over Black Market sell.
        let resp = aodp
            .fetch_catalog_slice_prices(
                &db,
                AlbionServer::Europe,
                &["T6_2H_CLEAVER_HELL@1".to_string()],
                900,
                false,
            )
            .await
            .expect("slice query should succeed offline from fresh cache");

        assert!(resp.from_cache_only);
        assert_eq!(resp.fetched_live_count, 0);
        assert_eq!(resp.quotes.len(), 1);
        assert_eq!(resp.quotes[0].best_sell_price, 298_000);
        assert_eq!(resp.quotes[0].best_sell_city.as_deref(), Some("Lymhurst"));
        assert_eq!(resp.quotes[0].best_buy_price, 330_000);
        assert_eq!(
            resp.quotes[0].best_buy_city.as_deref(),
            Some("Black Market")
        );
        assert!(resp.quotes[0].from_cache);

        // Oversized slices are strictly capped at MAX_CATALOG_SLICE_ITEMS
        let oversized: Vec<String> = (1..=50).map(|i| format!("T4_ITEM_{i}")).collect();
        let capped = aodp
            .fetch_catalog_slice_prices(&db, AlbionServer::Europe, &oversized, 900, true)
            .await
            .expect("capped cache_only query should succeed");
        assert_eq!(capped.quotes.len(), MAX_CATALOG_SLICE_ITEMS);
    }

    #[test]
    fn history_bucket_key_handles_malformed_non_ascii_timestamps_without_panicking() {
        assert_eq!(history_bucket_key("2026-12-27T15:30:00", 24), "2026-12-27");
        assert_eq!(
            history_bucket_key("2026-12-27T15:30:00", 6),
            "2026-12-27T15:00:00"
        );
        // Non-ASCII multi-byte UTF-8 input where byte indices 10/13 are NOT char boundaries
        let malformed = "áéíóúñáéíóúñáéíóú";
        assert_eq!(history_bucket_key(malformed, 24).chars().count(), 10);
        assert!(history_bucket_key(malformed, 6).ends_with(":00:00"));
        assert_eq!(history_bucket_key("", 24), "");
    }

    #[tokio::test]
    #[ignore = "hits live west.albion-online-data.com API; run manually with -- --ignored --nocapture"]
    async fn live_smoke_fetches_west_aodp_tracking_tool_and_carving_sword() {
        let db = Database::open_in_memory().expect("in-memory db");
        let catalog = ItemCatalog::default();
        let aodp = AodpClient::new();

        for item_id in ["T8_2H_TOOL_TRACKING", "T6_2H_CLEAVER_HELL"] {
            let items = vec![item_id.to_string()];
            let req = MarketPriceRequest {
                server: AlbionServer::Americas,
                item_ids: &items,
                locations: &[],
                quality: 0,
                force_refresh: true,
                cache_only: false,
                ttl_secs: 900,
            };
            let resp = aodp
                .fetch_multi_city_prices(&db, &catalog, &req)
                .await
                .expect("live AODP fetch should succeed");

            assert!(
                !resp.rate_limited,
                "{item_id} unexpectedly hit HTTP 429 (cooldown={}s)",
                resp.cooldown_secs
            );
            assert_eq!(resp.cooldown_secs, 0, "{item_id} should have 0 cooldown");
            assert!(
                !resp.from_cache_only,
                "{item_id} should have performed a live HTTP request"
            );
            assert!(
                resp.fetched_live_count > 0,
                "{item_id} should return live AODP rows"
            );
            assert_eq!(resp.items.len(), 1);

            let cmp = &resp.items[0];
            eprintln!(
                "[LIVE SMOKE] {} -> cheapest_sell={:?} ({} silver, q={}), highest_buy={:?} ({} silver, q={}), rows={}",
                cmp.item_id,
                cmp.cheapest_sell_city,
                cmp.cheapest_sell_price,
                cmp.cheapest_sell_quality,
                cmp.highest_buy_city,
                cmp.highest_buy_price,
                cmp.highest_buy_quality,
                resp.fetched_live_count
            );
            for quote in &cmp.quotes {
                if quote.sell_price_min > 0 || quote.buy_price_max > 0 {
                    eprintln!(
                        "  - {:<14} sell={} (q{}) | buy={} (q{})",
                        quote.city,
                        quote.sell_price_min,
                        quote.sell_quality,
                        quote.buy_price_max,
                        quote.buy_quality
                    );
                }
            }
            assert!(
                cmp.cheapest_sell_price > 0 || cmp.highest_buy_price > 0,
                "{item_id} should have at least one non-zero live market quote on Americas"
            );
        }
    }
}
