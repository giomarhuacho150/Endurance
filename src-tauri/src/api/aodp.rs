use std::collections::{BTreeMap, HashMap};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use chrono::Utc;
use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::api::catalog::{
    item_supports_enchantment, item_supports_quality, sanitize_market_item_id, ItemCatalog,
};
use crate::core::config::AlbionServer;
use crate::storage::db::{Database, PriceCacheEntry, StorageError};

const DEFAULT_RATE_LIMIT_COOLDOWN_SECS: u64 = 5;
const MAX_RATE_LIMIT_COOLDOWN_SECS: u64 = 10;
const HISTORY_CACHE_TTL_SECS: i64 = 900;
const MAX_ITEMS_PER_AODP_BATCH: usize = 4;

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
}

pub fn parse_aodp_history_json(
    raw: &str,
    days: usize,
) -> Result<Vec<CityPriceHistory>, serde_json::Error> {
    let raw_series: Vec<AodpRawHistorySeries> = serde_json::from_str(raw)?;
    let max_points = days.clamp(1, 90);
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

pub fn aggregate_history_points(
    series: &[CityPriceHistory],
    days: usize,
) -> Vec<PriceHistoryPoint> {
    // Group by date bucket (YYYY-MM-DD) using volume-weighted average price when item_count > 0.
    let mut by_day: BTreeMap<String, (i128, i64, i64, i64)> = BTreeMap::new();
    for city_series in series {
        for pt in &city_series.points {
            let day_key = if pt.timestamp.len() >= 10 {
                pt.timestamp[..10].to_string()
            } else {
                pt.timestamp.clone()
            };
            let entry = by_day.entry(day_key).or_insert((0, 0, 0, 0));
            let weight = pt.item_count.max(1);
            entry.0 += i128::from(pt.avg_price) * i128::from(weight);
            entry.1 += weight;
            entry.2 += pt.item_count;
            entry.3 += 1;
        }
    }

    let mut aggregated: Vec<PriceHistoryPoint> = by_day
        .into_iter()
        .map(|(day, (weighted_sum, total_weight, total_count, _))| {
            let avg_price = if total_weight > 0 {
                (weighted_sum / i128::from(total_weight)) as i64
            } else {
                0
            };
            PriceHistoryPoint {
                timestamp: day,
                avg_price,
                item_count: total_count,
            }
        })
        .collect();

    let max_points = days.clamp(1, 90);
    if aggregated.len() > max_points {
        let start = aggregated.len() - max_points;
        aggregated = aggregated.split_off(start);
    }

    aggregated
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CityPriceQuote {
    pub city: String,
    pub quality: u8,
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
    pub highest_buy_city: Option<String>,
    pub highest_buy_price: i64,
    pub black_market_buy_price: i64,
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

#[derive(Debug, Default)]
struct ThrottleState {
    prices_cooldown_until: Option<Instant>,
    history_cooldown_until: Option<Instant>,
}

type HistoryCacheKey = (AlbionServer, String, u8, usize);

#[derive(Debug, Clone)]
struct CachedHistoryEntry {
    fetched_at: i64,
    series: Vec<CityPriceHistory>,
    aggregated: Vec<PriceHistoryPoint>,
}

pub struct AodpClient {
    http: Client,
    throttle: Mutex<ThrottleState>,
    history_cache: Mutex<HashMap<HistoryCacheKey, CachedHistoryEntry>>,
}

impl Default for AodpClient {
    fn default() -> Self {
        Self::new()
    }
}

/// Computes the effective AODP quality for a given item ID.
/// Resources, refined materials, consumables, and tokens only exist at quality 1.
pub fn effective_quality_for_item(item_id: &str, requested_quality: u8) -> u8 {
    if item_supports_quality(item_id) {
        requested_quality.clamp(1, 5)
    } else {
        1
    }
}

fn parse_retry_after_secs(resp: &reqwest::Response) -> Option<u64> {
    resp.headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u64>().ok())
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
        let http = Client::builder()
            .user_agent("Pandora/0.1.0 (+https://github.com/giomarhuacho150/Pandora)")
            .timeout(Duration::from_secs(15))
            .build()
            .unwrap_or_else(|_| Client::new());
        Self {
            http,
            throttle: Mutex::new(ThrottleState::default()),
            history_cache: Mutex::new(HashMap::new()),
        }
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

        // Always serve SQLite cache first before touching AODP.
        let cached_all = db.get_cached_prices(server, &normalized_ids)?;
        let mut cache_by_item: HashMap<String, Vec<PriceCacheEntry>> = HashMap::new();
        for entry in cached_all {
            let expected_q = effective_qualities
                .get(&entry.item_id)
                .copied()
                .unwrap_or(1);
            if entry.quality == expected_q {
                cache_by_item
                    .entry(entry.item_id.clone())
                    .or_default()
                    .push(entry);
            }
        }

        let mut missing_by_quality: BTreeMap<u8, Vec<String>> = BTreeMap::new();
        if !cache_only {
            for id in &normalized_ids {
                let eq = effective_qualities.get(id).copied().unwrap_or(1);
                if force_refresh {
                    missing_by_quality.entry(eq).or_default().push(id.clone());
                    continue;
                }
                let entries = cache_by_item.get(id);
                // Treat item as fresh if its most recently fetched city row is within TTL.
                let is_fresh_enough = entries.is_some_and(|list| {
                    list.iter()
                        .map(|e| e.fetched_at)
                        .max()
                        .is_some_and(|latest| now - latest <= ttl)
                });
                if !is_fresh_enough {
                    missing_by_quality.entry(eq).or_default().push(id.clone());
                }
            }
        }

        let mut fetched_live_count = 0usize;
        let mut warning: Option<String> = None;
        let mut rate_limited = false;
        let mut cooldown_secs = 0u64;

        if !missing_by_quality.is_empty() {
            if let Some(rem) = self.remaining_prices_cooldown_secs() {
                rate_limited = true;
                cooldown_secs = rem;
            } else {
                let joined_locations = target_cities.join(",");
                'outer: for (eq, ids_for_q) in missing_by_quality {
                    for chunk in ids_for_q.chunks(MAX_ITEMS_PER_AODP_BATCH) {
                        if let Some(rem) = self.remaining_prices_cooldown_secs() {
                            rate_limited = true;
                            cooldown_secs = rem;
                            break 'outer;
                        }

                        let joined_items = chunk.join(",");
                        let url = format!(
                            "{}/api/v2/stats/prices/{}.json",
                            server.aodp_base_url(),
                            joined_items
                        );

                        match self
                            .http
                            .get(&url)
                            .query(&[
                                ("locations", joined_locations.as_str()),
                                ("qualities", &eq.to_string()),
                            ])
                            .send()
                            .await
                        {
                            Ok(resp) if resp.status() == StatusCode::TOO_MANY_REQUESTS => {
                                let retry = parse_retry_after_secs(&resp);
                                cooldown_secs = self.record_prices_rate_limit(retry);
                                rate_limited = true;
                                break 'outer;
                            }
                            Ok(resp) if resp.status().is_success() => {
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
                                        db.upsert_cached_prices(&new_entries)?;

                                        for entry in new_entries {
                                            let list = cache_by_item
                                                .entry(entry.item_id.clone())
                                                .or_default();
                                            if let Some(existing) = list.iter_mut().find(|e| {
                                                e.city == entry.city && e.quality == entry.quality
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
                                warning = Some(format!(
                                    "El servidor de precios devolvió HTTP {}. Mostrando caché local.",
                                    resp.status()
                                ));
                            }
                            Err(e) => {
                                warning = Some(format!(
                                    "Sin conexión con el servidor de precios ({e}). Mostrando caché local."
                                ));
                            }
                        }
                    }
                }
            }
        }

        let mut comparisons = Vec::with_capacity(normalized_ids.len());
        for id in &normalized_ids {
            let effective_q = effective_qualities.get(id).copied().unwrap_or(1);
            let supports_q = item_supports_quality(id);
            let supports_ench = item_supports_enchantment(id);
            let entries = cache_by_item.get(id).cloned().unwrap_or_default();
            let mut quotes_by_city: BTreeMap<String, CityPriceQuote> = BTreeMap::new();
            for entry in entries {
                if !target_cities.iter().any(|c| c.eq_ignore_ascii_case(&entry.city)) {
                    continue;
                }
                quotes_by_city.insert(
                    entry.city.clone(),
                    CityPriceQuote {
                        city: entry.city,
                        quality: entry.quality,
                        sell_price_min: entry.sell_price_min,
                        sell_price_min_date: entry.sell_price_min_date,
                        buy_price_max: entry.buy_price_max,
                        buy_price_max_date: entry.buy_price_max_date,
                        fetched_at: entry.fetched_at,
                        is_stale: (now - entry.fetched_at) > ttl,
                    },
                );
            }

            // Ensure cities are ordered consistently as MARKET_CITIES.
            let mut ordered_quotes = Vec::new();
            for city in &target_cities {
                if let Some(q) = quotes_by_city.remove(city) {
                    ordered_quotes.push(q);
                } else {
                    ordered_quotes.push(CityPriceQuote {
                        city: city.clone(),
                        quality: effective_q,
                        sell_price_min: 0,
                        sell_price_min_date: String::new(),
                        buy_price_max: 0,
                        buy_price_max_date: String::new(),
                        fetched_at: 0,
                        is_stale: true,
                    });
                }
            }

            let mut cheapest_sell: Option<(String, i64)> = None;
            let mut highest_buy: Option<(String, i64)> = None;
            let mut bm_buy = 0i64;
            let mut bm_sell = 0i64;

            for q in &ordered_quotes {
                if q.city.eq_ignore_ascii_case("Black Market") {
                    bm_buy = q.buy_price_max;
                    bm_sell = q.sell_price_min;
                } else if q.sell_price_min > 0 {
                    match &cheapest_sell {
                        Some((_, cur)) if q.sell_price_min >= *cur => {}
                        _ => cheapest_sell = Some((q.city.clone(), q.sell_price_min)),
                    }
                }
                if q.buy_price_max > 0 {
                    match &highest_buy {
                        Some((_, cur)) if q.buy_price_max <= *cur => {}
                        _ => highest_buy = Some((q.city.clone(), q.buy_price_max)),
                    }
                }
            }

            let (cheapest_sell_city, cheapest_sell_price) = match cheapest_sell {
                Some((c, p)) => (Some(c), p),
                None => (None, 0),
            };
            let (highest_buy_city, highest_buy_price) = match highest_buy {
                Some((c, p)) => (Some(c), p),
                None => (None, 0),
            };

            let best_exit = bm_buy.max(highest_buy_price);
            let arbitrage_profit_silver = if cheapest_sell_price > 0 && best_exit > cheapest_sell_price {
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
                highest_buy_city,
                highest_buy_price,
                black_market_buy_price: bm_buy,
                black_market_sell_price: bm_sell,
                arbitrage_profit_silver,
            });
        }

        Ok(MarketQueryResponse {
            server,
            items: comparisons,
            from_cache_only: fetched_live_count == 0,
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
            MARKET_CITIES
                .iter()
                .filter(|c| **c != "Black Market")
                .map(|c| (*c).to_string())
                .collect()
        } else {
            req.locations.to_vec()
        };
        let target_quality = effective_quality_for_item(&item_id, req.quality);
        let days = req.days.clamp(1, 90);
        let now = Utc::now().timestamp();
        let cache_key: HistoryCacheKey = (req.server, item_id.clone(), target_quality, days);

        // Serve fresh in-memory history cache first so item switches don't trigger extra AODP calls.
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
                series,
                aggregated,
                warning: None,
                rate_limited: true,
                cooldown_secs: rem,
            });
        }

        let url = format!(
            "{}/api/v2/stats/history/{}.json",
            req.server.aodp_base_url(),
            item_id
        );
        let joined_locations = target_cities.join(",");

        match self
            .http
            .get(&url)
            .query(&[
                ("time-scale", "24"),
                ("locations", joined_locations.as_str()),
                ("qualities", &target_quality.to_string()),
            ])
            .send()
            .await
        {
            Ok(resp) if resp.status() == StatusCode::TOO_MANY_REQUESTS => {
                let retry = parse_retry_after_secs(&resp);
                let rem = self.record_history_rate_limit(retry);
                let (series, aggregated) = cached_entry
                    .map(|c| (c.series, c.aggregated))
                    .unwrap_or_default();
                Ok(MarketHistoryResponse {
                    server: req.server,
                    item_id,
                    quality: target_quality,
                    days,
                    series,
                    aggregated,
                    warning: None,
                    rate_limited: true,
                    cooldown_secs: rem,
                })
            }
            Ok(resp) if resp.status().is_success() => match resp.text().await {
                Ok(body) => match parse_aodp_history_json(&body, days) {
                    Ok(series) => {
                        let aggregated = aggregate_history_points(&series, days);
                        {
                            let mut guard = self
                                .history_cache
                                .lock()
                                .unwrap_or_else(|poisoned| poisoned.into_inner());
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
                    series: Vec::new(),
                    aggregated: Vec::new(),
                    warning: Some(format!("Error leyendo respuesta histórica ({e}).")),
                    rate_limited: false,
                    cooldown_secs: 0,
                }),
            },
            Ok(resp) => Ok(MarketHistoryResponse {
                server: req.server,
                item_id,
                quality: target_quality,
                days,
                series: Vec::new(),
                aggregated: Vec::new(),
                warning: Some(format!(
                    "El servidor de historial devolvió HTTP {}.",
                    resp.status()
                )),
                rate_limited: false,
                cooldown_secs: 0,
            }),
            Err(e) => Ok(MarketHistoryResponse {
                server: req.server,
                item_id,
                quality: target_quality,
                days,
                series: Vec::new(),
                aggregated: Vec::new(),
                warning: Some(format!(
                    "Sin conexión para obtener tendencia histórica ({e})."
                )),
                rate_limited: false,
                cooldown_secs: 0,
            }),
        }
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
    fn coerces_non_quality_items_to_quality_one() {
        assert_eq!(effective_quality_for_item("T4_ORE", 4), 1);
        assert_eq!(effective_quality_for_item("T8_METALBAR", 5), 1);
        assert_eq!(effective_quality_for_item("T6_PLANKS_LEVEL1@1", 3), 1);
        assert_eq!(effective_quality_for_item("T8_POTION_REVIVE", 4), 1);
        assert_eq!(effective_quality_for_item("T8_2H_CLEAVER_HELL", 4), 4);
        assert_eq!(effective_quality_for_item("T8_ARMOR_CLOTH_SET2", 3), 3);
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
            item_id: "T8_MOUNT_DIREBOAR".to_string(),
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
        let items = vec!["T8_MOUNT_DIREBOAR@3".to_string()];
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
        assert_eq!(resp.items[0].item_id, "T8_MOUNT_DIREBOAR");
        assert!(!resp.items[0].supports_enchantment);
        assert!(resp.items[0].supports_quality);
        assert_eq!(resp.items[0].cheapest_sell_price, 750_000);
    }
}
