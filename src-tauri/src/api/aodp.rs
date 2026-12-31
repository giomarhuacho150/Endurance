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
const MAX_RATE_LIMIT_COOLDOWN_SECS: u64 = 300;
const HISTORY_CACHE_TTL_SECS: i64 = 900;
const MAX_HISTORY_CACHE_ENTRIES: usize = 128;
pub const LOOT_PRICE_CACHE_TTL_SECS: i64 = 600;
const MAX_UNIT_PRICE_CACHE_ENTRIES: usize = 2048;
const MAX_DEDUPE_RECENT_ENTRIES: usize = 512;
const MAX_ITEMS_PER_AODP_BATCH: usize = 4;
const MAX_CRAFT_ITEMS_PER_BATCH: usize = 16;
const MAX_QUOTE_AGE_SECS: i64 = 24 * 60 * 60;
pub(crate) const MAX_CATALOG_SLICE_ITEMS: usize = 40;
pub(crate) const MAX_CATALOG_SLICE_IDS_CHARS: usize = 1600;
const LIVE_FETCH_DEDUPE_WINDOW: Duration = Duration::from_secs(5);
const LIVE_ERROR_DEDUPE_WINDOW: Duration = Duration::from_secs(2);
const AODP_USER_AGENT: &str = "Endurance-Albion-Companion/1.0";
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
    #[error("No se pudieron consultar los precios.")]
    Http(#[from] reqwest::Error),
    #[error("No se pudieron leer los precios guardados.")]
    Storage(#[from] StorageError),
    #[error("Elige un objeto para consultar precios.")]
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

// A single malformed quote should not discard every other city in the batch.
fn valid_rows<T: serde::de::DeserializeOwned>(bytes: &[u8]) -> Result<Vec<T>, serde_json::Error> {
    let rows = serde_json::from_slice::<Vec<serde_json::Value>>(bytes)?;
    let empty = rows.is_empty();
    let valid: Vec<T> = rows.into_iter().filter_map(|row| serde_json::from_value(row).ok()).collect();
    if !empty && valid.is_empty() {
        return Err(serde::de::Error::custom("Datos de mercado incompletos"));
    }
    Ok(valid)
}

async fn read_prices(response: reqwest::Response, ids: &[String]) -> Result<Vec<AodpRawPrice>, &'static str> {
    let bytes = super::http::json_bytes(response, 8 * 1024 * 1024).await?;
    let mut rows = valid_rows::<AodpRawPrice>(&bytes).map_err(|_| "Precios incompletos")?;
    let empty = rows.is_empty();
    rows.retain(|row| (1..=5).contains(&row.quality)
        && ids.iter().any(|id| id.eq_ignore_ascii_case(&row.item_id))
        && MARKET_CITIES.iter().any(|city| city.eq_ignore_ascii_case(&row.city)));
    if !empty && rows.is_empty() {
        return Err("Sin cotizaciones válidas");
    }
    Ok(rows)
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
    #[serde(default, deserialize_with = "super::http::de_vec_skip_invalid")]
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
    parse_market_history(raw.as_bytes(), days, time_scale, None)
}

fn parse_market_history(
    bytes: &[u8],
    days: usize,
    time_scale: u8,
    requested: Option<(&str, &[String], u8)>,
) -> Result<Vec<CityPriceHistory>, serde_json::Error> {
    let raw_series = valid_rows::<AodpRawHistorySeries>(bytes)?;
    let max_points = max_history_points_for_scale(days, time_scale);
    let mut result = Vec::new();

    for entry in raw_series {
        if entry.location.trim().is_empty() || entry.item_id.trim().is_empty() || !(1..=5).contains(&entry.quality) {
            continue;
        }
        if let Some((id, cities, quality)) = requested {
            if !entry.item_id.eq_ignore_ascii_case(id)
                || (quality > 0 && entry.quality != quality)
                || !cities.iter().any(|city| city.eq_ignore_ascii_case(&entry.location)) {
                continue;
            }
        }
        let mut points: Vec<PriceHistoryPoint> = entry
            .data
            .into_iter()
            .filter(|pt| pt.avg_price > 0 && (
                chrono::NaiveDateTime::parse_from_str(&pt.timestamp, "%Y-%m-%dT%H:%M:%S%.f").is_ok()
                || chrono::DateTime::parse_from_rfc3339(&pt.timestamp).is_ok()
                || chrono::NaiveDate::parse_from_str(&pt.timestamp, "%Y-%m-%d").is_ok()
            ))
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
    let mut by_bucket: BTreeMap<String, (u128, u128, i64)> = BTreeMap::new();
    for city_series in series {
        for pt in &city_series.points {
            let bucket_key = history_bucket_key(&pt.timestamp, normalized_scale);
            if pt.avg_price <= 0 { continue; }
            let entry = by_bucket.entry(bucket_key).or_default();
            let weight = pt.item_count.max(1) as u128;
            entry.0 = entry.0.saturating_add(pt.avg_price as u128 * weight);
            entry.1 += weight;
            entry.2 = entry.2.saturating_add(pt.item_count.max(0));
        }
    }

    let mut aggregated: Vec<PriceHistoryPoint> = by_bucket
        .into_iter()
        .map(|(bucket, (weighted_sum, total_weight, total_count))| {
            let avg_price = weighted_sum.checked_div(total_weight).unwrap_or(0) as i64;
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
    /// Conservative unit price for an inflated crafting ask. Keep the actual order intact.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub craft_sell_reference: Option<i64>,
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
    pub sell_stale: bool,
    pub buy_stale: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct QualityAvailability {
    pub quality: u8,
    pub active_sell_cities: usize,
    pub active_buy_cities: usize,
    pub best_sell_price: i64,
    pub best_buy_price: i64,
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
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub available_qualities: Vec<QualityAvailability>,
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
    pub resale: Option<Resale>,
    pub premium_resale: Option<Resale>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Resale {
    pub from: String,
    pub to: String,
    pub quality: u8,
    pub cost: i64,
    pub profit: i64,
    pub quoted_at: i64,
}

// Match an actual sell listing to a buy order of the SAME quality, including
// the Black Market. Filling an existing order incurs sales tax but no setup.
fn best_resale(entries: &[PriceCacheEntry], cities: &[String], quality: u8, premium: bool, now: i64) -> Option<Resale> {
    let mut asks: [Option<&PriceCacheEntry>; 5] = [None; 5];
    let mut bids: [Option<&PriceCacheEntry>; 5] = [None; 5];
    for entry in entries {
        if !(1..=5).contains(&entry.quality) || (quality != 0 && quality != entry.quality)
            || !cities.iter().any(|city| city.eq_ignore_ascii_case(&entry.city)) {
            continue;
        }
        let i = usize::from(entry.quality - 1);
        if !entry.city.eq_ignore_ascii_case("Black Market") && entry.sell_price_min > 0
            && !quote_stale(&entry.sell_price_min_date, now)
            && asks[i].is_none_or(|old| entry.sell_price_min < old.sell_price_min) {
            asks[i] = Some(entry);
        }
        if entry.buy_price_max > 0 && !quote_stale(&entry.buy_price_max_date, now) && bids[i].is_none_or(|old| entry.buy_price_max > old.buy_price_max) {
            bids[i] = Some(entry);
        }
    }
    asks.into_iter().zip(bids).filter_map(|(ask, bid)| {
        let (ask, bid) = (ask?, bid?);
        let tax = super::recipes::market_fees(bid.buy_price_max, if premium { 400 } else { 800 });
        Some(Resale {
            from: ask.city.clone(), to: bid.city.clone(), quality: ask.quality,
            cost: ask.sell_price_min, profit: bid.buy_price_max - tax - ask.sell_price_min,
            quoted_at: quote_timestamp(&ask.sell_price_min_date)?.min(quote_timestamp(&bid.buy_price_max_date)?),
        })
    }).max_by_key(|route| route.profit)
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
    pub sell_stale: bool,
    pub buy_stale: bool,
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

type HistoryCacheKey = (AlbionServer, String, u8, u8, usize, Vec<String>);
type UnitPriceCacheKey = (AlbionServer, String, u8);
type LivePriceDedupeKey = (AlbionServer, String, QueryQualityMode, u16);

// Request order does not change the set of locations represented by a quote.
fn city_mask(cities: &[String]) -> u16 {
    MARKET_CITIES.iter().enumerate().fold(0, |mask, (index, city)| {
        if cities.iter().any(|c| c.eq_ignore_ascii_case(city)) { mask | (1 << index) } else { mask }
    })
}

fn is_market_id(id: &str) -> bool {
    !id.is_empty() && !id.starts_with("ITEM_") && !id.starts_with("UNIQUE_UNLOCK_")
}

type LiveHistoryDedupeKey = (AlbionServer, String, QueryQualityMode, u8, usize, Vec<String>);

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

// AODP reports when each side was observed (usually ISO without a zone, in
// UTC). A successful HTTP/SQLite refresh does not renew an old order.
fn quote_timestamp(date: &str) -> Option<i64> {
    let date = date.trim();
    if date.is_empty() || date.starts_with("0001") { return None; }
    chrono::DateTime::parse_from_rfc3339(date).map(|d| d.timestamp()).ok()
        .or_else(|| chrono::NaiveDateTime::parse_from_str(date, "%Y-%m-%dT%H:%M:%S%.f")
            .ok().map(|d| d.and_utc().timestamp()))
}

fn quote_stale(date: &str, now: i64) -> bool {
    quote_timestamp(date).is_none_or(|t| !(-300..=MAX_QUOTE_AGE_SECS).contains(&now.saturating_sub(t)))
}

fn flag_craft_outliers(quotes: &mut [CityPriceQuote], history: &[PriceHistoryPoint], today: chrono::NaiveDate) {
    let mut units = 0i128;
    let mut sales = 0i128;
    for point in history {
        let date = point.timestamp.get(..10).and_then(|d| chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d").ok());
        let Some(day) = date else { continue };
        let age = (today - day).num_days();
        if (0..7).contains(&age) && point.item_count > 0 && point.avg_price > 0 {
            units += i128::from(point.item_count);
            sales = sales.saturating_add(i128::from(point.avg_price) * i128::from(point.item_count));
        }
    }
    let mut active: Vec<_> = quotes.iter()
        .filter(|q| !q.sell_stale && q.sell_price_min > 0 && q.city != "Black Market" && q.city != "Brecilien")
        .map(|q| q.sell_price_min)
        .collect();
    active.sort_unstable();
    // With only two markets the inflated listing would skew their midpoint.
    let median = match active.len() {
        0 | 1 => None,
        2 => Some(active[0]),
        n => Some(active[(n - 1) / 2].midpoint(active[n / 2])),
    };
    let average = sales.checked_div(units).map(|p| p as i64);
    let Some(reference) = average.into_iter().chain(median).min() else { return };
    for quote in quotes {
        if i128::from(quote.sell_price_min) * 5 >= i128::from(reference) * 8 {
            quote.craft_sell_reference = Some(reference);
        }
    }
}

fn compute_crafting_quality_availability(
    entries: &[PriceCacheEntry],
    target_cities: &[String],
    now: i64,
    ttl: i64,
    history: &[PriceHistoryPoint],
    today: chrono::NaiveDate,
) -> Vec<QualityAvailability> {
    (1u8..=4u8)
        .map(|q| {
            let mut quotes = aggregate_city_quotes(entries, target_cities, q, true, now, ttl);
            flag_craft_outliers(&mut quotes, history, today);
            let mut active_sell_cities = 0usize;
            let mut active_buy_cities = 0usize;
            let mut best_sell_price = 0i64;
            let mut best_buy_price = 0i64;
            for quote in &quotes {
                if !quote.city.eq_ignore_ascii_case("Black Market")
                    && !quote.sell_stale
                    && quote.sell_price_min > 0
                    && quote.craft_sell_reference.is_none()
                {
                    active_sell_cities += 1;
                    if best_sell_price == 0 || quote.sell_price_min < best_sell_price {
                        best_sell_price = quote.sell_price_min;
                    }
                }
                if !quote.buy_stale && quote.buy_price_max > 0 {
                    active_buy_cities += 1;
                    if quote.buy_price_max > best_buy_price {
                        best_buy_price = quote.buy_price_max;
                    }
                }
            }
            QualityAvailability {
                quality: q,
                active_sell_cities,
                active_buy_cities,
                best_sell_price,
                best_buy_price,
            }
        })
        .collect()
}

fn best_ask(quotes: &[CityPriceQuote]) -> Option<&CityPriceQuote> {
    quotes.iter().filter(|q| !q.city.eq_ignore_ascii_case("Black Market") && q.sell_price_min > 0)
        .min_by_key(|q| (q.sell_stale, q.sell_price_min))
}

fn best_bid(quotes: &[CityPriceQuote]) -> Option<&CityPriceQuote> {
    quotes.iter().filter(|q| q.buy_price_max > 0)
        .min_by_key(|q| (q.buy_stale, std::cmp::Reverse(q.buy_price_max)))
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

        let latest_fetched = city_entries.iter().map(|e| e.fetched_at).max().unwrap_or(0);
        // Prefer actionable observations. Retain the best older quote as a
        // labelled reference when that city has nothing from the last day.
        let best_sell = city_entries.iter().copied().filter(|e| e.sell_price_min > 0)
            .min_by_key(|e| (
                quote_stale(&e.sell_price_min_date, now), e.sell_price_min,
                std::cmp::Reverse(quote_timestamp(&e.sell_price_min_date)), std::cmp::Reverse(e.quality),
            ));
        let best_buy = city_entries.iter().copied().filter(|e| e.buy_price_max > 0)
            .min_by_key(|e| (
                quote_stale(&e.buy_price_max_date, now), std::cmp::Reverse(e.buy_price_max),
                std::cmp::Reverse(quote_timestamp(&e.buy_price_max_date)), e.quality,
            ));
        let sell_stale = best_sell.is_some_and(|q| quote_stale(&q.sell_price_min_date, now));
        let buy_stale = best_buy.is_some_and(|q| quote_stale(&q.buy_price_max_date, now));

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
            craft_sell_reference: None,
            city: city.clone(),
            quality: resolved_quality,
            sell_quality,
            buy_quality,
            sell_price_min,
            sell_price_min_date,
            buy_price_max,
            buy_price_max_date,
            fetched_at: latest_fetched,
            is_stale: sell_stale || buy_stale || latest_fetched == 0
                || now.saturating_sub(latest_fetched) > ttl,
            sell_stale,
            buy_stale,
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
    requested: &[String],
    now: i64,
    ttl: i64,
) -> bool {
    let Some(list) = entries else {
        return false;
    };
    let covers = |city: Option<&str>| {
        let fresh = |entry: &PriceCacheEntry| {
            city.is_none_or(|name| entry.city.eq_ignore_ascii_case(name))
                && (0..=ttl).contains(&now.saturating_sub(entry.fetched_at))
        };
        match mode {
            QueryQualityMode::NoFilter => list.iter().any(fresh),
            QueryQualityMode::Single(q) => list.iter().any(|e| e.quality == q && fresh(e)),
            QueryQualityMode::AllQualities => (1..=5).all(|q| list.iter().any(|e| e.quality == q && fresh(e))),
        }
    };
    if requested.is_empty() {
        covers(None)
    } else {
        requested.iter().all(|city| covers(Some(city)))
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
        self.fetch_price_batch(db, catalog, req, false).await
    }

    /// Keep a recipe and its ingredients together, without splitting requests by quality.
    pub async fn fetch_crafting_prices_batched(
        &self,
        db: &Database,
        catalog: &ItemCatalog,
        req: &MarketPriceRequest<'_>,
    ) -> Result<MarketQueryResponse, AodpError> {
        let mut response = self.fetch_price_batch(db, catalog, req, true).await?;
        let today = Utc::now().date_naive();
        let now = Utc::now().timestamp();
        let ttl = req.ttl_secs.max(60);
        let target_cities: Vec<String> = if req.locations.is_empty() {
            MARKET_CITIES.iter().map(|c| (*c).to_string()).collect()
        } else {
            req.locations.to_vec()
        };
        // The first ID is the output. Materials keep their purchase quotes.
        // Always apply outlier protection (including quality=0 / Automatic) so
        // inflated listings never produce fake multi-million crafting profits.
        if let Some(output) = response.items.first_mut() {
            let history = if req.cache_only || !output.quotes.iter().any(|q| q.sell_price_min > 0) {
                Vec::new()
            } else {
                let cities: Vec<_> = output.quotes.iter()
                    .filter(|q| q.city != "Black Market" && q.city != "Brecilien")
                    .map(|q| q.city.clone()).collect();
                self.fetch_item_price_history(&MarketHistoryRequest {
                    server: req.server, item_id: &output.item_id, locations: &cities,
                    quality: output.quality, days: 7, time_scale: 24,
                }).await.map(|response| response.aggregated).unwrap_or_default()
            };
            flag_craft_outliers(&mut output.quotes, &history, today);
            if output.supports_quality {
                let cached_output = db
                    .get_cached_prices(req.server, std::slice::from_ref(&output.item_id))
                    .unwrap_or_default();
                output.available_qualities = compute_crafting_quality_availability(
                    &cached_output,
                    &target_cities,
                    now,
                    ttl,
                    &history,
                    today,
                );
            }
        }
        Ok(response)
    }

    async fn fetch_price_batch(
        &self,
        db: &Database,
        catalog: &ItemCatalog,
        req: &MarketPriceRequest<'_>,
        combine_qualities: bool,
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
            if is_market_id(&norm) && !normalized_ids.contains(&norm) {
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

        // Always serve SQLite cache first before touching AODP.
        let cached_all = db.get_cached_prices(server, &normalized_ids)?;
        let mut cache_by_item: HashMap<String, Vec<PriceCacheEntry>> = HashMap::new();
        for entry in cached_all {
            cache_by_item
                .entry(entry.item_id.clone())
                .or_default()
                .push(entry);
        }

        // Use the same per-item dedupe keys in Market, crafting and the
        // catalog. Batch the union of requested qualities only after locking.
        let mode_for = |id: &str| query_quality_mode_for_item(id, if combine_qualities { 0 } else { quality });
        let mut missing_by_mode: BTreeMap<QueryQualityMode, Vec<String>> = BTreeMap::new();
        if !cache_only {
            for id in &normalized_ids {
                let mode = mode_for(id);
                if force_refresh || !cache_is_fresh_for_mode(cache_by_item.get(id), mode, &target_cities, now, ttl) {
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
                let mask = city_mask(&target_cities);
                let candidate_keys: Vec<LivePriceDedupeKey> = missing_by_mode
                    .iter()
                    .flat_map(|(mode, ids)| {
                        ids.iter()
                            .map(move |id| (server, id.clone(), *mode, mask))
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
                    for (_, id, mode, _) in keys_to_fetch {
                        let batch = if combine_qualities { QueryQualityMode::AllQualities } else { mode };
                        deduped_by_mode.entry(batch).or_default().push(id);
                    }

                    'outer: for (mode, ids_for_mode) in deduped_by_mode {
                        let qualities_param = mode.qualities_param();
                        let size = if combine_qualities { MAX_CRAFT_ITEMS_PER_BATCH } else { MAX_ITEMS_PER_AODP_BATCH };
                        for chunk in ids_for_mode.chunks(size) {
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
                                        let _status = resp.status();
                                        let elapsed_ms = started.elapsed().as_millis();
                                        let retry_hdr = format_retry_after_debug(&resp);
                                        eprintln!("[AODP] GET {url} -> {_status} ({elapsed_ms}ms) Retry-After={retry_hdr}");
                                    }
                                    cooldown_secs = self.record_prices_rate_limit(retry);
                                    rate_limited = true;
                                    break 'outer;
                                }
                                Ok(resp) if resp.status().is_success() => {
                                    #[cfg(debug_assertions)]
                                    {
                                        let _status = resp.status();
                                        let elapsed_ms = started.elapsed().as_millis();
                                        eprintln!("[AODP] GET {url} -> {_status} ({elapsed_ms}ms)");
                                    }
                                    record_recent_dedupe(
                                        &self.price_dedupe,
                                        chunk.iter().map(|id| (server, id.clone(), mode_for(id), mask)),
                                        LIVE_FETCH_DEDUPE_WINDOW,
                                    );
                                    match read_prices(resp, chunk).await {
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

                                            did_live_request = true;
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
                                        Err(_error) => {
                                            #[cfg(debug_assertions)]
                                            eprintln!(
                                                "[AODP] GET {url} -> JSON_PARSE_ERR ({}ms) err={_error}",
                                                started.elapsed().as_millis()
                                            );
                                            warning = Some("Respuesta inesperada del servidor de precios. Se muestran los precios guardados.".to_string());
                                        }
                                    }
                                }
                                Ok(resp) => {
                                    let _status = resp.status();
                                    #[cfg(debug_assertions)]
                                    {
                                        let elapsed_ms = started.elapsed().as_millis();
                                        let retry_hdr = format_retry_after_debug(&resp);
                                        eprintln!("[AODP] GET {url} -> {_status} ({elapsed_ms}ms) Retry-After={retry_hdr}");
                                    }
                                    record_recent_dedupe(
                                        &self.price_dedupe,
                                        chunk.iter().map(|id| (server, id.clone(), mode_for(id), mask)),
                                        LIVE_ERROR_DEDUPE_WINDOW,
                                    );
                                    warning = Some("Mercado no disponible. Se muestran los precios guardados.".into());
                                }
                                Err(_error) => {
                                    #[cfg(debug_assertions)]
                                    eprintln!(
                                        "[AODP] GET {url} -> ERROR ({}ms) err={_error}",
                                        started.elapsed().as_millis()
                                    );
                                    record_recent_dedupe(
                                        &self.price_dedupe,
                                        chunk.iter().map(|id| (server, id.clone(), mode_for(id), mask)),
                                        LIVE_ERROR_DEDUPE_WINDOW,
                                    );
                                    warning = Some("Sin conexión con el servidor de precios. Se muestran los precios guardados.".to_string());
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
        for (index, id) in normalized_ids.iter().enumerate() {
            let requested = if combine_qualities && index > 0 { 0 } else { quality };
            let effective_q = effective_quality_for_item(id, requested);
            let supports_q = item_supports_quality(id);
            let supports_ench = item_supports_enchantment(id);
            let entries = cache_by_item.get(id).map(Vec::as_slice).unwrap_or(&[]);
            // In crafting Automatic (quality=0) mode on the output item, aggregate across
            // standard craftable qualities 1..=4 so rare RNG Masterpiece (5) quotes never skew profit.
            let craft_auto_entries: Vec<PriceCacheEntry>;
            let aggregation_entries = if combine_qualities && index == 0 && supports_q && effective_q == 0 {
                craft_auto_entries = entries
                    .iter()
                    .filter(|e| (1..=4).contains(&e.quality))
                    .cloned()
                    .collect();
                craft_auto_entries.as_slice()
            } else {
                entries
            };

            let ordered_quotes =
                aggregate_city_quotes(aggregation_entries, &target_cities, effective_q, supports_q, now, ttl);

            let ask = best_ask(&ordered_quotes);
            let bid = best_bid(&ordered_quotes);
            let black_market = ordered_quotes.iter().find(|q| q.city.eq_ignore_ascii_case("Black Market"));
            let resale = best_resale(entries, &target_cities, effective_q, false, now);
            let premium_resale = best_resale(entries, &target_cities, effective_q, true, now);
            let arbitrage_profit_silver = resale.as_ref().map_or(0, |route| route.profit);
            let (display_name_en, display_name_es) = catalog.resolve_display_names(id);

            comparisons.push(ItemMarketComparison {
                item_id: id.clone(),
                display_name_en,
                display_name_es,
                quality: effective_q,
                supports_quality: supports_q,
                supports_enchantment: supports_ench,
                cheapest_sell_city: ask.map(|q| q.city.clone()),
                cheapest_sell_price: ask.map_or(0, |q| q.sell_price_min),
                cheapest_sell_quality: ask.map_or(0, |q| q.sell_quality),
                highest_buy_city: bid.map(|q| q.city.clone()),
                highest_buy_price: bid.map_or(0, |q| q.buy_price_max),
                highest_buy_quality: bid.map_or(0, |q| q.buy_quality),
                black_market_buy_price: black_market.map_or(0, |q| q.buy_price_max),
                black_market_buy_quality: black_market.map_or(0, |q| q.buy_quality),
                black_market_sell_price: black_market.map_or(0, |q| q.sell_price_min),
                quotes: ordered_quotes,
                available_qualities: Vec::new(),
                arbitrage_profit_silver,
                resale,
                premium_resale,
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
        if !is_market_id(&item_id) {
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
            target_cities.clone(),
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
            target_cities.clone(),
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

        let fallback = || {
            let (series, aggregated) = cached_entry.as_ref()
                .map(|cached| (cached.series.clone(), cached.aggregated.clone())).unwrap_or_default();
            MarketHistoryResponse {
                server: req.server, item_id: item_id.clone(), quality: target_quality,
                days, time_scale, series, aggregated,
                warning: Some("Historial no disponible por el momento.".into()),
                rate_limited: false, cooldown_secs: 0,
            }
        };
        let result = match self.http.get(&url).send().await {
            Ok(resp) if resp.status() == StatusCode::TOO_MANY_REQUESTS => {
                let retry = parse_retry_after_secs(&resp);
                #[cfg(debug_assertions)]
                {
                    let _status = resp.status();
                    let elapsed_ms = started.elapsed().as_millis();
                    let retry_hdr = format_retry_after_debug(&resp);
                    eprintln!("[AODP] GET {url} -> {_status} ({elapsed_ms}ms) Retry-After={retry_hdr}");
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
                    let _status = resp.status();
                    let elapsed_ms = started.elapsed().as_millis();
                    eprintln!("[AODP] GET {url} -> {_status} ({elapsed_ms}ms)");
                }
                record_recent_dedupe(
                    &self.history_dedupe,
                    [dedupe_key],
                    LIVE_FETCH_DEDUPE_WINDOW,
                );
                match super::http::json_bytes(resp, 16 * 1024 * 1024).await {
                    Ok(body) => match parse_market_history(&body, days, time_scale, Some((&item_id, &target_cities, target_quality))) {
                        Ok(raw_series) if raw_series.is_empty() && cached_entry.is_some() => Ok(fallback()),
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
                        Err(_) => Ok(fallback()),
                    },
                    Err(_) => Ok(fallback()),
                }
            }
            Ok(resp) => {
                let _status = resp.status();
                #[cfg(debug_assertions)]
                {
                    let elapsed_ms = started.elapsed().as_millis();
                    let retry_hdr = format_retry_after_debug(&resp);
                    eprintln!("[AODP] GET {url} -> {_status} ({elapsed_ms}ms) Retry-After={retry_hdr}");
                }
                record_recent_dedupe(
                    &self.history_dedupe,
                    [dedupe_key],
                    LIVE_ERROR_DEDUPE_WINDOW,
                );
                Ok(fallback())
            }
            Err(_error) => {
                #[cfg(debug_assertions)]
                eprintln!(
                    "[AODP] GET {url} -> ERROR ({}ms) err={_error}",
                    started.elapsed().as_millis()
                );
                record_recent_dedupe(
                    &self.history_dedupe,
                    [dedupe_key],
                    LIVE_ERROR_DEDUPE_WINDOW,
                );
                Ok(fallback())
            }
        };
        drop(inflight_guard);
        result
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
        quality: u8,
        ttl_secs: i64,
        cache_only: bool,
    ) -> Result<CatalogSlicePricesResponse, AodpError> {
        let requested_quality = quality.min(5);
        let mut normalized_ids: Vec<String> = Vec::new();
        for raw in item_ids {
            let norm = sanitize_market_item_id(raw);
            if is_market_id(&norm) && !normalized_ids.contains(&norm) {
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

        let slice_mode_for = |id: &str| query_quality_mode_for_item(id, requested_quality);

        let mut missing_ids: Vec<String> = Vec::new();
        if !cache_only {
            for id in &normalized_ids {
                if !cache_is_fresh_for_mode(
                    cache_by_item.get(id),
                    slice_mode_for(id),
                    &target_cities,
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

                let mask = city_mask(&target_cities);
                let candidate_keys: Vec<LivePriceDedupeKey> = bounded_missing
                    .iter()
                    .map(|id| (server, id.clone(), slice_mode_for(id), mask))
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
                        keys_to_fetch.into_iter().map(|(_, id, _, _)| id).collect();
                    let url = build_aodp_prices_url(server, &batch_ids, &target_cities, Some("1,2,3,4,5"));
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
                            record_recent_dedupe(
                                &self.price_dedupe,
                                batch_ids
                                    .iter()
                                    .map(|id| (server, id.clone(), slice_mode_for(id), mask)),
                                LIVE_FETCH_DEDUPE_WINDOW,
                            );
                            if let Ok(raw_prices) = read_prices(resp, &batch_ids).await {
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

                                did_live_request = true;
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
                                    .map(|id| (server, id.clone(), slice_mode_for(id), mask)),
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
            let supports_q = item_supports_quality(id);
            let effective_q = if supports_q { requested_quality } else { 1 };
            let city_quotes = aggregate_city_quotes(entries, &target_cities, effective_q, supports_q, now, ttl);
            let ask = best_ask(&city_quotes);
            let bid = best_bid(&city_quotes);
            quotes.push(CatalogSlicePriceQuote {
                item_id: id.clone(),
                best_sell_price: ask.map_or(0, |q| q.sell_price_min),
                best_sell_city: ask.map(|q| q.city.clone()),
                best_buy_price: bid.map_or(0, |q| q.buy_price_max),
                best_buy_city: bid.map(|q| q.city.clone()),
                sell_stale: ask.is_some_and(|q| q.sell_stale),
                buy_stale: bid.is_some_and(|q| q.buy_stale),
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

    // A real all-cities response includes explicit zeroes for vacant cells.
    fn seed_empty_market(db: &Database, server: AlbionServer, item: &str, now: i64) {
        let mut empty = Vec::new();
        for city in MARKET_CITIES {
            for quality in 1..=5 {
                empty.push(PriceCacheEntry {
                    server, item_id: item.into(), city: (*city).into(), quality, fetched_at: now,
                    sell_price_min: 0, buy_price_max: 0,
                    sell_price_min_date: String::new(), buy_price_max_date: String::new(),
                });
            }
        }
        db.upsert_cached_prices(&empty).unwrap();
    }

    #[test]
    fn market_dates_belong_to_each_side_and_old_orders_do_not_create_flips() {
        let now = quote_timestamp("2027-01-01T00:00:00Z").unwrap();
        assert!(!quote_stale("2026-12-31T00:00:00", now));
        assert!(quote_stale("2026-12-31T00:59:59+01:00", now));
        for date in ["0001-01-01T00:00:00", "bad", "2027-01-02T00:00:00"] {
            assert!(quote_stale(date, now));
        }
        let cities: Vec<String> = vec!["Thetford".into(), "Black Market".into()];
        let mut entries = vec![PriceCacheEntry {
            server: AlbionServer::Americas, item_id: "T8_2H_HALBERD".into(), city: cities[0].clone(),
            quality: 2, fetched_at: now, sell_price_min: 50, buy_price_max: 0,
            sell_price_min_date: "2026-12-29T05:30:00".into(), buy_price_max_date: String::new(),
        }];
        entries.push(PriceCacheEntry {
            city: cities[1].clone(), sell_price_min: 0, buy_price_max: 500,
            buy_price_max_date: "2026-12-31T23:10:00".into(), ..entries[0].clone()
        });
        let quotes = aggregate_city_quotes(&entries, &cities, 0, true, now, 900);
        assert!(quotes[0].sell_stale && quotes[0].is_stale);
        assert!(!quotes[1].buy_stale);
        assert!(best_resale(&entries, &cities, 0, true, now).is_none());
        entries.push(PriceCacheEntry {
            quality: 3, sell_price_min: 100, sell_price_min_date: "2026-12-31T23:10:00".into(),
            ..entries[0].clone()
        });
        let quotes = aggregate_city_quotes(&entries, &cities, 0, true, now, 900);
        assert_eq!((quotes[0].sell_price_min, quotes[0].sell_quality), (100, 3));
        assert!(!quotes[0].sell_stale);
        assert!(best_resale(&entries, &cities, 0, true, now).is_none());
    }

    #[test]
    fn crafting_replaces_inflated_asks_before_calculating_profit() {
        use crate::api::recipes::{calculate_crafting_profit, CraftingProfitInput};
        let now = Utc::now();
        let cities = ["Lymhurst".to_owned(), "Fort Sterling".to_owned()];
        let entries = [19_999_994, 8_199_000].into_iter().enumerate().map(|(i, sell_price_min)| PriceCacheEntry {
            server: AlbionServer::Europe, item_id: "T8_2H_HOLYSTAFF@3".into(),
            city: cities[i].clone(), quality: 1, sell_price_min, sell_price_min_date: now.to_rfc3339(),
            buy_price_max: 0, buy_price_max_date: String::new(), fetched_at: now.timestamp(),
        }).collect::<Vec<_>>();
        let mut quotes = aggregate_city_quotes(&entries, &cities, 1, true, now.timestamp(), 900);
        let history = [PriceHistoryPoint { timestamp: now.to_rfc3339(), avg_price: 8_150_000, item_count: 7 }];
        flag_craft_outliers(&mut quotes, &history, now.date_naive());
        assert_eq!(quotes[0].craft_sell_reference, Some(8_150_000));
        assert_eq!(quotes[1].craft_sell_reference, None);
        let report = calculate_crafting_profit(&CraftingProfitInput {
            crafts: 1, amount_crafted: 1, premium_tax: true, include_setup_fee: true,
            recipe_silver_cost: 15_800_000,
            sell_unit_price_silver: quotes[0].craft_sell_reference.unwrap_or(quotes[0].sell_price_min),
            comparison_prices: vec![quotes[1].sell_price_min],
            ..Default::default()
        });
        assert_eq!(report.net_profit, -8_179_750);
        assert_eq!(report.comparison_profits, vec![-8_133_935]);
        let mut no_history = aggregate_city_quotes(&entries, &cities, 1, true, now.timestamp(), 900);
        flag_craft_outliers(&mut no_history, &[], now.date_naive());
        assert_eq!(no_history[0].craft_sell_reference, Some(8_199_000));
    }

    #[tokio::test]
    async fn crafted_halberds_keep_correct_tier_enchantment_city_and_quality() {
        let db = Database::open_in_memory().unwrap();
        let catalog = ItemCatalog::default();
        let aodp = AodpClient::new();
        let server = AlbionServer::Americas;
        let now = Utc::now();
        let mut ids = Vec::new();
        for tier in [7, 8] {
            for level in 0..=4 {
                let base = format!("T{tier}_2H_HALBERD");
                let id = if level == 0 { base } else { format!("{base}@{level}") };
                seed_empty_market(&db, server, &id, now.timestamp());
                let quote = PriceCacheEntry {
                    server, item_id: id.clone(), city: "Thetford".into(), quality: 2,
                    sell_price_min: 349832 + level, buy_price_max: 0, fetched_at: now.timestamp(),
                    sell_price_min_date: now.to_rfc3339(), buy_price_max_date: String::new(),
                };
                db.upsert_cached_prices(&[quote.clone(), PriceCacheEntry {
                    city: "Black Market".into(), quality: 3, sell_price_min: 0, buy_price_max: 500000,
                    buy_price_max_date: now.to_rfc3339(), ..quote
                }]).unwrap();
                ids.push(id);
            }
        }
        let req = MarketPriceRequest {
            server, item_ids: &ids, locations: &[], quality: 0,
            force_refresh: false, cache_only: false, ttl_secs: 900,
        };
        let response = aodp.fetch_crafting_prices_batched(&db, &catalog, &req).await.unwrap();
        assert_eq!(response.items.len(), 10);
        assert!(response.from_cache_only && response.warning.is_none());
        for (i, cmp) in response.items.iter().enumerate() {
            assert_eq!(cmp.item_id, ids[i]);
            assert_eq!((cmp.cheapest_sell_price, cmp.cheapest_sell_quality), (349832 + i as i64 % 5, 2));
            assert_eq!((cmp.black_market_buy_price, cmp.black_market_buy_quality), (500000, 3));
            assert!(cmp.resale.is_none());
        }
        let excellent = aodp.fetch_crafting_prices_batched(&db, &catalog,
            &MarketPriceRequest { quality: 4, cache_only: true, ..req }).await.unwrap();
        assert_eq!(excellent.items[0].cheapest_sell_price, 0);
        assert_eq!(excellent.items[1].cheapest_sell_quality, 2);
        let normal = aodp.fetch_multi_city_prices(&db, &catalog,
            &MarketPriceRequest { quality: 1, ..req }).await.unwrap();
        assert!(normal.items.iter().all(|i| i.cheapest_sell_price == 0 && i.highest_buy_price == 0));
    }

    #[tokio::test]
    #[ignore = "live AODP crafting smoke test, one batch per region"]
    async fn live_crafting_halberds_all_regions() {
        let db = Database::open_in_memory().unwrap();
        let catalog = ItemCatalog::default();
        let aodp = AodpClient::new();
        let ids = ["T7_2H_HALBERD", "T8_2H_HALBERD", "T7_2H_HALBERD@1", "T8_2H_HALBERD@4",
            "T8_PLANKS", "T8_METALBAR", "T7_PLANKS_LEVEL1@1"].map(String::from);
        for server in [AlbionServer::Americas, AlbionServer::Europe, AlbionServer::Asia] {
            let req = MarketPriceRequest { server, item_ids: &ids, locations: &[], quality: 0,
                force_refresh: true, cache_only: false, ttl_secs: 900 };
            let res = aodp.fetch_crafting_prices_batched(&db, &catalog, &req).await.unwrap();
            assert!(!res.rate_limited && !res.from_cache_only && res.fetched_live_count > 0);
            assert_eq!(res.items.len(), ids.len());
            for cmp in &res.items[..4] {
                assert_eq!(cmp.quotes.len(), MARKET_CITIES.len());
                eprintln!("{server:?} {}: {} asks, {} bids", cmp.item_id,
                    cmp.quotes.iter().filter(|q| q.sell_price_min > 0).count(),
                    cmp.quotes.iter().filter(|q| q.buy_price_max > 0).count());
            }
        }
    }

    #[test]
    fn regional_quotes_require_matching_cities_quality_and_nonzero_ask() {
        let quote = |city: &str, quality, sell, buy| PriceCacheEntry {
            server: AlbionServer::Europe, item_id: "T8_BAG".into(), city: city.into(),
            quality, sell_price_min: sell, buy_price_max: buy, fetched_at: 20,
            sell_price_min_date: "1970-01-01T00:00:20Z".into(), buy_price_max_date: "1970-01-01T00:00:20Z".into(),
        };
        let cities: Vec<String> = vec!["Thetford".into(), "Black Market".into()];
        let mut entries = vec![quote("Thetford", 4, 0, 0), quote("Black Market", 4, 1, 200_000)];
        assert!(best_resale(&entries, &cities, 0, true, 30).is_none());
        entries.push(quote("Thetford", 3, 10_000, 0));
        assert!(best_resale(&entries, &cities, 0, true, 30).is_none());
        entries.push(quote("Thetford", 4, 100_000, 0));
        assert_eq!(best_resale(&entries, &cities, 4, true, 30).unwrap().profit, 92_000);
        assert_eq!(best_resale(&entries, &cities, 4, false, 30).unwrap().profit, 84_000);
        let mode = QueryQualityMode::Single(4);
        assert!(cache_is_fresh_for_mode(Some(&entries), mode, &cities, 30, 60));
        assert!(!cache_is_fresh_for_mode(Some(&entries), mode, &["Lymhurst".into()], 30, 60));
        assert_ne!(city_mask(&cities), city_mask(&["Thetford".into()]));
        assert_eq!(city_mask(&cities), city_mask(&["Black Market".into(), "Thetford".into()]));
    }

    #[tokio::test]
    async fn malformed_and_foreign_quotes_cannot_pollute_market_or_history() {
        let sample = r#"[
            null, {"city": 10},
            {"item_id":"T8_BAG","city":"Thetford","quality":2,"sell_price_min":15,"sell_price_min_date":"","buy_price_max":10,"buy_price_max_date":""},
            {"item_id":"T4_BAG","city":"Thetford","quality":1,"sell_price_min":19,"sell_price_min_date":"","buy_price_max":10,"buy_price_max_date":""}
        ]"#;
        let response = axum::http::Response::new(sample).into();
        let prices = read_prices(response, &["T8_BAG".into()]).await.unwrap();
        assert_eq!(prices.len(), 1);
        assert_eq!(prices[0].sell_price_min, 15);
        for bad in ["ITEM_602", "UNIQUE_UNLOCK_X", ""] {
            assert!(!is_market_id(bad));
        }
        let history = br#"[
            {"item_id":"T8_BAG","location":"Thetford","quality":2,"data":[
                null, {"avg_price":44,"timestamp":"yesterday"},
                {"avg_price":16,"timestamp":"2026-03-15T00:00:00Z","item_count":5}
            ]},
            {"item_id":"T4_BAG","location":"Thetford","quality":2,"data":[{"avg_price":19,"timestamp":"2026-03-15"}]}
        ]"#;
        let cities = ["Thetford".to_string()];
        let series = parse_market_history(history, 7, 24, Some(("T8_BAG", &cities, 2))).unwrap();
        assert_eq!(series.len(), 1);
        assert_eq!(series[0].points.len(), 1);
        assert_eq!(series[0].points[0].avg_price, 16);
        assert!(parse_market_history(history, 7, 24, Some(("T8_BAG", &cities, 3))).unwrap().is_empty());
    }

    #[test]
    fn huge_market_volumes_never_wrap_negative() {
        let point = PriceHistoryPoint { timestamp: "2026-03-12".into(), avg_price: i64::MAX, item_count: i64::MAX };
        let series = CityPriceHistory { city: "Martlock".into(), quality: 1, points: vec![point.clone(), point] };
        let history = aggregate_history_points(&[series], 7);
        assert_eq!(history[0].avg_price, i64::MAX);
        assert_eq!(history[0].item_count, i64::MAX);
    }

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

        seed_empty_market(&db, AlbionServer::Americas, "T8_2H_CLEAVER_HELL@1", now);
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
                sell_price_min_date: Utc::now().to_rfc3339(),
                buy_price_max: 390_000,
                buy_price_max_date: Utc::now().to_rfc3339(),
                fetched_at: now,
            },
            PriceCacheEntry {
                server: AlbionServer::Americas,
                item_id: "T8_2H_CLEAVER_HELL@1".to_string(),
                city: "Caerleon".to_string(),
                quality: 3,
                sell_price_min: 450_000,
                sell_price_min_date: Utc::now().to_rfc3339(),
                buy_price_max: 410_000,
                buy_price_max_date: Utc::now().to_rfc3339(),
                fetched_at: now,
            },
            PriceCacheEntry {
                server: AlbionServer::Americas,
                item_id: "T8_2H_CLEAVER_HELL@1".to_string(),
                city: "Caerleon".to_string(),
                quality: 4,
                sell_price_min: 520_000,
                sell_price_min_date: Utc::now().to_rfc3339(),
                buy_price_max: 430_000,
                buy_price_max_date: Utc::now().to_rfc3339(),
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
                sell_price_min_date: Utc::now().to_rfc3339(),
                buy_price_max: 370_000,
                buy_price_max_date: Utc::now().to_rfc3339(),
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
                buy_price_max_date: Utc::now().to_rfc3339(),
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
        // Q2 cannot fill the Q3 buy order. Q3 costs 450k and sells for 510k before tax.
        assert_eq!(cmp.arbitrage_profit_silver, 19_200);
        let route = cmp.premium_resale.as_ref().unwrap();
        assert_eq!((route.cost, route.profit, route.quality), (450_000, 39_600, 3));
        assert_eq!(route.to, "Black Market");
        assert!(best_resale(&seed, &["Black Market".into()], 0, false, now).is_none());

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
            locations: &["Caerleon".into()],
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
            locations: &["Fort Sterling".into()],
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
            (1 << MARKET_CITIES.len()) - 1,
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
            (1 << MARKET_CITIES.len()) - 1,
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

        seed_empty_market(&db, AlbionServer::Europe, "T6_2H_CLEAVER_HELL@1", now);
        seed_empty_market(&db, AlbionServer::Europe, "T4_ORE", now);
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
                0,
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

        // Filtering by specific quality returns only quotes for that quality.
        let q2_resp = aodp
            .fetch_catalog_slice_prices(
                &db,
                AlbionServer::Europe,
                &["T6_2H_CLEAVER_HELL@1".to_string()],
                2,
                900,
                false,
            )
            .await
            .expect("quality 2 slice query should succeed from fresh cache");
        assert_eq!(q2_resp.quotes[0].best_sell_price, 315_000);
        assert_eq!(q2_resp.quotes[0].best_sell_city.as_deref(), Some("Martlock"));
        assert_eq!(q2_resp.quotes[0].best_buy_price, 330_000);

        let q3_resp = aodp
            .fetch_catalog_slice_prices(
                &db,
                AlbionServer::Europe,
                &["T6_2H_CLEAVER_HELL@1".to_string()],
                3,
                900,
                false,
            )
            .await
            .expect("quality 3 slice query should succeed from fresh cache");
        assert_eq!(q3_resp.quotes[0].best_sell_price, 298_000);
        assert_eq!(q3_resp.quotes[0].best_sell_city.as_deref(), Some("Lymhurst"));
        assert_eq!(q3_resp.quotes[0].best_buy_price, 280_000);

        let q5_resp = aodp
            .fetch_catalog_slice_prices(
                &db,
                AlbionServer::Europe,
                &["T6_2H_CLEAVER_HELL@1".to_string()],
                5,
                900,
                true,
            )
            .await
            .expect("quality 5 cache_only query should succeed");
        assert_eq!(q5_resp.quotes[0].best_sell_price, 0);
        assert_eq!(q5_resp.quotes[0].best_buy_price, 0);

        // Non-quality resources coerce cleanly to quality 1 even when quality=5 is requested.
        db.upsert_cached_prices(&[PriceCacheEntry {
            server: AlbionServer::Europe,
            item_id: "T4_ORE".to_string(),
            city: "Fort Sterling".to_string(),
            quality: 1,
            sell_price_min: 145,
            sell_price_min_date: "2026-12-27T09:00:00".to_string(),
            buy_price_max: 130,
            buy_price_max_date: "2026-12-27T09:00:00".to_string(),
            fetched_at: now,
        }])
        .expect("seed resource cache");
        let resource_q5 = aodp
            .fetch_catalog_slice_prices(
                &db,
                AlbionServer::Europe,
                &["T4_ORE".to_string()],
                5,
                900,
                false,
            )
            .await
            .expect("resource slice query should coerce to quality 1");
        assert_eq!(resource_q5.quotes[0].best_sell_price, 145);
        assert_eq!(resource_q5.quotes[0].best_buy_price, 130);

        // Oversized slices are strictly capped at MAX_CATALOG_SLICE_ITEMS
        let oversized: Vec<String> = (1..=50).map(|i| format!("T4_ITEM_{i}")).collect();
        let capped = aodp
            .fetch_catalog_slice_prices(&db, AlbionServer::Europe, &oversized, 0, 900, true)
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
    async fn crafting_auto_quality_protects_outliers_excludes_masterpiece_and_reports_availability() {
        let db = Database::open_in_memory().expect("in-memory db");
        let catalog = ItemCatalog::default();
        let aodp = AodpClient::new();
        let now = Utc::now().timestamp();
        let fresh = Utc::now().to_rfc3339();
        let item_id = "T8_2H_CLEAVER_HELL@2";
        seed_empty_market(&db, AlbionServer::Americas, item_id, now);

        // Normal (Q1) has NO active orders at all.
        // Good (Q2) has 2 realistic cities + 1 fake 20M outlier in Lymhurst.
        // Outstanding (Q3) has 1 realistic city in Bridgewatch.
        // Excellent (Q4) has 0 active orders.
        // Masterpiece (Q5) has a 25M quote that must be excluded from Automatic crafting mode.
        db.upsert_cached_prices(&[
            PriceCacheEntry {
                server: AlbionServer::Americas,
                item_id: item_id.into(),
                city: "Martlock".into(),
                quality: 2,
                sell_price_min: 1_200_000,
                sell_price_min_date: fresh.clone(),
                buy_price_max: 1_050_000,
                buy_price_max_date: fresh.clone(),
                fetched_at: now,
            },
            PriceCacheEntry {
                server: AlbionServer::Americas,
                item_id: item_id.into(),
                city: "Fort Sterling".into(),
                quality: 2,
                sell_price_min: 1_250_000,
                sell_price_min_date: fresh.clone(),
                buy_price_max: 0,
                buy_price_max_date: String::new(),
                fetched_at: now,
            },
            PriceCacheEntry {
                server: AlbionServer::Americas,
                item_id: item_id.into(),
                city: "Lymhurst".into(),
                quality: 2,
                sell_price_min: 20_000_000,
                sell_price_min_date: fresh.clone(),
                buy_price_max: 0,
                buy_price_max_date: String::new(),
                fetched_at: now,
            },
            PriceCacheEntry {
                server: AlbionServer::Americas,
                item_id: item_id.into(),
                city: "Bridgewatch".into(),
                quality: 3,
                sell_price_min: 1_300_000,
                sell_price_min_date: fresh.clone(),
                buy_price_max: 1_100_000,
                buy_price_max_date: fresh.clone(),
                fetched_at: now,
            },
            PriceCacheEntry {
                server: AlbionServer::Americas,
                item_id: item_id.into(),
                city: "Thetford".into(),
                quality: 5,
                sell_price_min: 25_000_000,
                sell_price_min_date: fresh.clone(),
                buy_price_max: 18_000_000,
                buy_price_max_date: fresh,
                fetched_at: now,
            },
        ])
        .unwrap();

        let ids = vec![item_id.to_string()];
        let req = MarketPriceRequest {
            server: AlbionServer::Americas,
            item_ids: &ids,
            locations: &[],
            quality: 0,
            force_refresh: false,
            cache_only: true,
            ttl_secs: 900,
        };
        let resp = aodp
            .fetch_crafting_prices_batched(&db, &catalog, &req)
            .await
            .expect("crafting auto query");
        let item = &resp.items[0];
        assert_eq!(item.quality, 0);

        // Outlier 20M in Lymhurst MUST still be flagged in quality=0 mode!
        let lym = item.quotes.iter().find(|q| q.city == "Lymhurst").unwrap();
        assert!(
            lym.craft_sell_reference.is_some(),
            "20M outlier must be flagged even in Automatic (quality=0) crafting mode"
        );

        // Masterpiece (Q5) in Thetford must be excluded from Automatic crafting quotes.
        let thet = item.quotes.iter().find(|q| q.city == "Thetford").unwrap();
        assert_eq!(thet.sell_price_min, 0);
        assert_eq!(thet.buy_price_max, 0);

        // Per-quality availability accurately reflects active realistic cities across Q1..Q4.
        assert_eq!(item.available_qualities.len(), 4);
        assert_eq!(item.available_qualities[0].active_sell_cities, 0); // Q1 Normal
        assert_eq!(item.available_qualities[1].active_sell_cities, 2); // Q2 Good (2 real, 20M outlier excluded)
        assert_eq!(item.available_qualities[1].active_buy_cities, 1);
        assert_eq!(item.available_qualities[2].active_sell_cities, 1); // Q3 Outstanding
        assert_eq!(item.available_qualities[3].active_sell_cities, 0); // Q4 Excellent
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
