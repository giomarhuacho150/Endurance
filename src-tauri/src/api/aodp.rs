use std::collections::{BTreeMap, HashMap};
use std::time::Duration;

use chrono::Utc;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::api::catalog::ItemCatalog;
use crate::core::config::AlbionServer;
use crate::storage::db::{Database, PriceCacheEntry, StorageError};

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
    pub quotes: Vec<CityPriceQuote>,
    pub cheapest_sell_city: Option<String>,
    pub cheapest_sell_price: i64,
    pub highest_buy_city: Option<String>,
    pub highest_buy_price: i64,
    pub black_market_buy_price: i64,
    pub black_market_sell_price: i64,
    pub arbitrage_profit_silver: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MarketQueryResponse {
    pub server: AlbionServer,
    pub items: Vec<ItemMarketComparison>,
    pub from_cache_only: bool,
    pub fetched_live_count: usize,
    pub warning: Option<String>,
}

pub struct AodpClient {
    http: Client,
}

impl Default for AodpClient {
    fn default() -> Self {
        Self::new()
    }
}

#[derive(Debug, Clone)]
pub struct MarketPriceRequest<'a> {
    pub server: AlbionServer,
    pub item_ids: &'a [String],
    pub locations: &'a [String],
    pub quality: u8,
    pub force_refresh: bool,
    pub ttl_secs: i64,
}

impl AodpClient {
    pub fn new() -> Self {
        let http = Client::builder()
            .user_agent("WhiteLedger/0.1.0 (+https://github.com/giomarhuacho150/WhiteLedger)")
            .timeout(Duration::from_secs(15))
            .build()
            .unwrap_or_else(|_| Client::new());
        Self { http }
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
        let ttl_secs = req.ttl_secs;
        let normalized_ids: Vec<String> = item_ids
            .iter()
            .map(|s| s.trim().to_ascii_uppercase())
            .filter(|s| !s.is_empty())
            .collect();
        if normalized_ids.is_empty() {
            return Err(AodpError::EmptyItemList);
        }

        let target_cities: Vec<String> = if locations.is_empty() {
            MARKET_CITIES.iter().map(|c| (*c).to_string()).collect()
        } else {
            locations.to_vec()
        };
        let target_quality = quality.clamp(1, 5);
        let now = Utc::now().timestamp();
        let ttl = ttl_secs.max(60);

        let cached_all = db.get_cached_prices(server, &normalized_ids)?;
        let mut cache_by_item: HashMap<String, Vec<PriceCacheEntry>> = HashMap::new();
        for entry in cached_all {
            if entry.quality == target_quality {
                cache_by_item
                    .entry(entry.item_id.clone())
                    .or_default()
                    .push(entry);
            }
        }

        let mut missing_or_stale: Vec<String> = Vec::new();
        for id in &normalized_ids {
            if force_refresh {
                missing_or_stale.push(id.clone());
                continue;
            }
            let entries = cache_by_item.get(id);
            let is_fresh_enough = entries.is_some_and(|list| {
                !list.is_empty() && list.iter().all(|e| now - e.fetched_at <= ttl)
            });
            if !is_fresh_enough {
                missing_or_stale.push(id.clone());
            }
        }

        let mut fetched_live_count = 0usize;
        let mut warning: Option<String> = None;

        if !missing_or_stale.is_empty() {
            let joined_items = missing_or_stale.join(",");
            let joined_locations = target_cities.join(",");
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
                    ("qualities", &target_quality.to_string()),
                ])
                .send()
                .await
            {
                Ok(resp) if resp.status().is_success() => match resp.json::<Vec<AodpRawPrice>>().await {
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

                        fetched_live_count = new_entries.len();
                        db.upsert_cached_prices(&new_entries)?;

                        for entry in new_entries {
                            let list = cache_by_item.entry(entry.item_id.clone()).or_default();
                            if let Some(existing) = list
                                .iter_mut()
                                .find(|e| e.city == entry.city && e.quality == entry.quality)
                            {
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
                },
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

        let mut comparisons = Vec::with_capacity(normalized_ids.len());
        for id in &normalized_ids {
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
                        quality: target_quality,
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
                quality: target_quality,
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
        })
    }
}
