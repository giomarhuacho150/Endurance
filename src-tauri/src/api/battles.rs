use std::collections::{BTreeMap, HashMap};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use chrono::DateTime;
use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::api::gameinfo::{self, KillAssist, KillGroupMember};
use crate::api::killboard::{
    extract_victim_inventory, KillboardActor, KillboardEquipment, VictimInventoryItem,
};
use crate::core::config::AlbionServer;

const LIST_CACHE_TTL: Duration = Duration::from_secs(60);
const DETAIL_CACHE_TTL: Duration = Duration::from_secs(600);
const RATE_LIMIT_COOLDOWN: Duration = Duration::from_millis(1200);
const MIN_REQUEST_SPACING: Duration = Duration::from_millis(350);
const ZVZ_MIN_PLAYERS: usize = 20;
const MAX_LIST_CACHE_ENTRIES: usize = 32;
const MAX_DETAIL_CACHE_ENTRIES: usize = 64;
const MAX_EVENTS_CACHE_ENTRIES: usize = 64;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BattleScope {
    Guild,
    Zvz,
    Recent,
}

impl BattleScope {
    pub fn parse_lossy(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "guild" | "gremio" => Self::Guild,
            "zvz" | "large" => Self::Zvz,
            _ => Self::Recent,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Guild => "guild",
            Self::Zvz => "zvz",
            Self::Recent => "recent",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BattleSideSummary {
    pub label: String,
    pub alliance_name: Option<String>,
    pub primary_guild_name: String,
    pub guilds_count: usize,
    pub players: usize,
    pub kills: u32,
    pub deaths: u32,
    pub kill_fame: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BattleSummaryItem {
    pub id: i64,
    pub start_time: String,
    pub end_time: String,
    pub duration_secs: i64,
    pub total_fame: i64,
    pub total_kills: u32,
    pub total_players: usize,
    pub matchup_label: String,
    pub side_a: Option<BattleSideSummary>,
    pub side_b: Option<BattleSideSummary>,
    pub other_sides_count: usize,
    pub guild_names: Vec<String>,
    pub alliance_names: Vec<String>,
    pub contains_player_guild: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BattleListResponse {
    pub server: AlbionServer,
    pub scope: String,
    pub battles: Vec<BattleSummaryItem>,
    pub cached: bool,
    pub warning: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BattleGuildStat {
    pub guild_id: String,
    pub guild_name: String,
    pub alliance_id: Option<String>,
    pub alliance_name: Option<String>,
    pub players: usize,
    pub kills: u32,
    pub deaths: u32,
    pub kd_ratio: f64,
    pub kill_fame: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BattlePlayerMvp {
    pub id: String,
    pub name: String,
    pub guild_id: Option<String>,
    pub guild_name: Option<String>,
    pub alliance_name: Option<String>,
    pub kills: u32,
    pub deaths: u32,
    pub kill_fame: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BattleDetail {
    pub id: i64,
    pub server: AlbionServer,
    pub start_time: String,
    pub end_time: String,
    pub duration_secs: i64,
    pub total_fame: i64,
    pub total_kills: u32,
    pub total_players: usize,
    pub matchup_label: String,
    pub side_a: Option<BattleSideSummary>,
    pub side_b: Option<BattleSideSummary>,
    pub other_sides_count: usize,
    pub guilds: Vec<BattleGuildStat>,
    pub top_killers: Vec<BattlePlayerMvp>,
    pub top_fame: Vec<BattlePlayerMvp>,
    pub weapons: Vec<BattleWeapon>,
    pub cached: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BattleWeapon {
    pub name: String,
    pub guild: Option<String>,
    pub alliance: Option<String>,
    pub weapon: String,
    pub quality: u8,
}

#[derive(Debug, Clone, Serialize)]
pub struct BattleKillDetail {
    pub summary: BattleNotableKill,
    pub killer_equipment: KillboardEquipment,
    pub victim_equipment: KillboardEquipment,
    pub victim_inventory: Vec<VictimInventoryItem>,
    pub assists: Vec<KillAssist>,
    pub group_members: Vec<KillGroupMember>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BattleNotableKill {
    pub weapons: Vec<BattleWeapon>,
    pub event_id: i64,
    pub timestamp: String,
    pub killer_name: String,
    pub killer_guild: Option<String>,
    pub killer_alliance: Option<String>,
    pub killer_weapon: Option<String>,
    pub killer_weapon_quality: u8,
    pub killer_ip: i64,
    pub victim_name: String,
    pub victim_guild: Option<String>,
    pub victim_alliance: Option<String>,
    pub victim_weapon: Option<String>,
    pub victim_weapon_quality: u8,
    pub victim_ip: i64,
    pub kill_fame: i64,
    pub participants: u32,
    pub reported_participants: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BattleNotableKillsResponse {
    pub battle_id: i64,
    pub server: AlbionServer,
    pub kills: Vec<BattleNotableKill>,
    pub cached: bool,
}

#[derive(Debug, Clone)]
struct CachedBattleList {
    fetched_at: Instant,
    battles: Vec<BattleSummaryItem>,
}

#[derive(Debug, Clone)]
struct CachedBattleDetail {
    fetched_at: Instant,
    detail: BattleDetail,
}

#[derive(Debug, Clone)]
struct CachedBattleEvents {
    fetched_at: Instant,
    kills: Vec<BattleNotableKill>,
}

#[derive(Debug, Default)]
struct RateLimitState {
    next_allowed_at: Option<Instant>,
    cooldown_until: Option<Instant>,
}

type ListCacheKey = (AlbionServer, BattleScope, String);
type DetailCacheKey = (AlbionServer, i64);

pub struct BattlesClient {
    http: Client,
    list_cache: Mutex<HashMap<ListCacheKey, CachedBattleList>>,
    detail_cache: Mutex<HashMap<DetailCacheKey, CachedBattleDetail>>,
    events_cache: Mutex<HashMap<DetailCacheKey, CachedBattleEvents>>,
    rate_limit: Mutex<RateLimitState>,
}

impl Default for BattlesClient {
    fn default() -> Self {
        Self::new()
    }
}

impl BattlesClient {
    pub fn new() -> Self {
        let http = Client::builder()
            .user_agent("Pandora-Albion-Companion/1.0")
            .gzip(true)
            .connect_timeout(Duration::from_secs(6))
            .timeout(Duration::from_secs(12))
            .build()
            .unwrap_or_else(|_| Client::new());

        Self {
            http,
            list_cache: Mutex::new(HashMap::new()),
            detail_cache: Mutex::new(HashMap::new()),
            events_cache: Mutex::new(HashMap::new()),
            rate_limit: Mutex::new(RateLimitState::default()),
        }
    }

    async fn polite_wait(&self) -> Result<(), String> {
        let sleep_dur = {
            let mut guard = self
                .rate_limit
                .lock()
                .unwrap_or_else(|p| p.into_inner());
            let now = Instant::now();
            if let Some(until) = guard.cooldown_until {
                if until > now {
                    return Err("rate_limited".to_string());
                }
                guard.cooldown_until = None;
            }
            let slot = guard
                .next_allowed_at
                .filter(|scheduled| *scheduled > now)
                .unwrap_or(now);
            guard.next_allowed_at = Some(slot + MIN_REQUEST_SPACING);
            slot.checked_duration_since(now)
        };

        if let Some(dur) = sleep_dur {
            tokio::time::sleep(dur).await;
        }
        Ok(())
    }

    fn record_rate_limit(&self) {
        let mut guard = self
            .rate_limit
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        let until = Instant::now() + RATE_LIMIT_COOLDOWN;
        guard.cooldown_until = Some(until);
        guard.next_allowed_at = Some(until);
    }

    fn read_list_cache(
        &self,
        key: &ListCacheKey,
        allow_stale: bool,
    ) -> Option<Vec<BattleSummaryItem>> {
        let guard = self
            .list_cache
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        let entry = guard.get(key)?;
        if allow_stale || entry.fetched_at.elapsed() < LIST_CACHE_TTL {
            Some(entry.battles.clone())
        } else {
            None
        }
    }

    fn write_list_cache(&self, key: ListCacheKey, battles: Vec<BattleSummaryItem>) {
        let mut guard = self
            .list_cache
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        if guard.len() >= MAX_LIST_CACHE_ENTRIES {
            guard.retain(|_, v| v.fetched_at.elapsed() < LIST_CACHE_TTL * 3);
            while guard.len() >= MAX_LIST_CACHE_ENTRIES {
                if let Some(oldest) = guard
                    .iter()
                    .min_by_key(|(_, v)| v.fetched_at)
                    .map(|(k, _)| k.clone())
                {
                    guard.remove(&oldest);
                } else {
                    break;
                }
            }
        }
        guard.insert(
            key,
            CachedBattleList {
                fetched_at: Instant::now(),
                battles,
            },
        );
    }

    fn read_detail_cache(&self, key: &DetailCacheKey, allow_stale: bool) -> Option<BattleDetail> {
        let guard = self
            .detail_cache
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        let entry = guard.get(key)?;
        if allow_stale || entry.fetched_at.elapsed() < DETAIL_CACHE_TTL {
            let mut detail = entry.detail.clone();
            detail.cached = true;
            Some(detail)
        } else {
            None
        }
    }

    fn write_detail_cache(&self, key: DetailCacheKey, detail: BattleDetail) {
        let mut guard = self
            .detail_cache
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        if guard.len() >= MAX_DETAIL_CACHE_ENTRIES {
            guard.retain(|_, v| v.fetched_at.elapsed() < DETAIL_CACHE_TTL * 2);
            while guard.len() >= MAX_DETAIL_CACHE_ENTRIES {
                if let Some(oldest) = guard
                    .iter()
                    .min_by_key(|(_, v)| v.fetched_at)
                    .map(|(k, _)| *k)
                {
                    guard.remove(&oldest);
                } else {
                    break;
                }
            }
        }
        guard.insert(
            key,
            CachedBattleDetail {
                fetched_at: Instant::now(),
                detail,
            },
        );
    }

    fn read_events_cache(
        &self,
        key: &DetailCacheKey,
        allow_stale: bool,
    ) -> Option<Vec<BattleNotableKill>> {
        let guard = self
            .events_cache
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        let entry = guard.get(key)?;
        if allow_stale || entry.fetched_at.elapsed() < DETAIL_CACHE_TTL {
            Some(entry.kills.clone())
        } else {
            None
        }
    }

    fn write_events_cache(&self, key: DetailCacheKey, kills: Vec<BattleNotableKill>) {
        let mut guard = self
            .events_cache
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        if guard.len() >= MAX_EVENTS_CACHE_ENTRIES {
            guard.retain(|_, v| v.fetched_at.elapsed() < DETAIL_CACHE_TTL * 2);
            while guard.len() >= MAX_EVENTS_CACHE_ENTRIES {
                if let Some(oldest) = guard
                    .iter()
                    .min_by_key(|(_, v)| v.fetched_at)
                    .map(|(k, _)| *k)
                {
                    guard.remove(&oldest);
                } else {
                    break;
                }
            }
        }
        guard.insert(
            key,
            CachedBattleEvents {
                fetched_at: Instant::now(),
                kills,
            },
        );
    }

    /// Fetches battles for the given region and scope (`guild`, `zvz`, `recent`) with
    /// 60s in-memory caching, polite rate limiting, and resilient JSON parsing.
    pub async fn fetch_battles(
        &self,
        server: AlbionServer,
        scope_raw: &str,
        guild_id: Option<&str>,
        query: Option<&str>,
    ) -> Result<BattleListResponse, String> {
        let scope = BattleScope::parse_lossy(scope_raw);
        let clean_guild_id = guild_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        let clean_query = query.map(str::trim).unwrap_or("");

        if scope == BattleScope::Guild && clean_guild_id.is_none() {
            return Ok(BattleListResponse {
                server,
                scope: scope.as_str().to_string(),
                battles: Vec::new(),
                cached: false,
                warning: None,
            });
        }

        let cache_key: ListCacheKey = (
            server,
            scope,
            clean_guild_id
                .as_deref()
                .unwrap_or_default()
                .to_ascii_lowercase(),
        );

        if let Some(cached_list) = self.read_list_cache(&cache_key, false) {
            return Ok(BattleListResponse {
                server,
                scope: scope.as_str().to_string(),
                battles: filter_battles_by_query(&cached_list, clean_query),
                cached: true,
                warning: None,
            });
        }

        if self.polite_wait().await.is_err() {
            if let Some(stale) = self.read_list_cache(&cache_key, true) {
                return Ok(BattleListResponse {
                    server,
                    scope: scope.as_str().to_string(),
                    battles: filter_battles_by_query(&stale, clean_query),
                    cached: true,
                    warning: Some("Pausa breve de consultas; mostrando batallas recientes.".to_string()),
                });
            }
            return Err("Muchas consultas seguidas. Espera unos segundos.".to_string());
        }

        let base = server.killboard_base_url();
        let primary_url = match scope {
            BattleScope::Guild => format!(
                "{base}/battles?range=month&limit=30&offset=0&sort=recent&guildId={}",
                encode_query_component(clean_guild_id.as_deref().unwrap_or_default())
            ),
            BattleScope::Zvz => format!("{base}/battles?range=day&limit=50&offset=0&sort=totalFame"),
            BattleScope::Recent => format!("{base}/battles?range=day&limit=40&offset=0&sort=recent"),
        };

        let mut parsed = match self.fetch_raw_battle_list(&primary_url, clean_guild_id.as_deref()).await {
            Ok(list) => list,
            Err(err) => {
                if let Some(stale) = self.read_list_cache(&cache_key, true) {
                    return Ok(BattleListResponse {
                        server,
                        scope: scope.as_str().to_string(),
                        battles: filter_battles_by_query(&stale, clean_query),
                        cached: true,
                        warning: Some(err),
                    });
                }
                return Err(err);
            }
        };

        if scope == BattleScope::Zvz {
            parsed.retain(|b| b.total_players >= ZVZ_MIN_PLAYERS);
            // If fewer than 8 large ZvZs happened today, pull from the past week.
            if parsed.len() < 8 && self.polite_wait().await.is_ok() {
                let week_url = format!("{base}/battles?range=week&limit=50&offset=0&sort=totalFame");
                if let Ok(mut week_list) =
                    self.fetch_raw_battle_list(&week_url, clean_guild_id.as_deref()).await
                {
                    week_list.retain(|b| b.total_players >= ZVZ_MIN_PLAYERS);
                    let mut by_id: HashMap<i64, BattleSummaryItem> = HashMap::new();
                    for item in parsed.into_iter().chain(week_list) {
                        by_id.entry(item.id).or_insert(item);
                    }
                    parsed = by_id.into_values().collect();
                    parsed.sort_by(|a, b| {
                        b.total_fame
                            .cmp(&a.total_fame)
                            .then_with(|| b.start_time.cmp(&a.start_time))
                    });
                }
            }
        } else {
            parsed.sort_by(|a, b| {
                b.start_time
                    .cmp(&a.start_time)
                    .then_with(|| b.id.cmp(&a.id))
            });
        }

        self.write_list_cache(cache_key, parsed.clone());

        Ok(BattleListResponse {
            server,
            scope: scope.as_str().to_string(),
            battles: filter_battles_by_query(&parsed, clean_query),
            cached: false,
            warning: None,
        })
    }

    async fn fetch_raw_battle_list(
        &self,
        url: &str,
        player_guild_id: Option<&str>,
    ) -> Result<Vec<BattleSummaryItem>, String> {
        let resp = self
            .http
            .get(url)
            .send()
            .await
            .map_err(|_| "No se pudo conectar con los servidores de Albion.".to_string())?;

        if resp.status() == StatusCode::TOO_MANY_REQUESTS {
            self.record_rate_limit();
            return Err("Muchas consultas seguidas. Espera unos segundos.".to_string());
        }
        if !resp.status().is_success() {
            return Err(format!(
                "El servidor de batallas respondió HTTP {}.",
                resp.status().as_u16()
            ));
        }

        let body = resp
            .text()
            .await
            .map_err(|_| "No se pudo leer la respuesta de batallas.".to_string())?;

        parse_battles_list_json(&body, player_guild_id)
            .map_err(|_| "No se pudo interpretar la lista de batallas.".to_string())
    }

    /// Fetches full guild, alliance, and player MVP detail for a specific battle ID
    /// with 5-minute in-memory caching.
    pub async fn fetch_battle_detail(
        &self,
        server: AlbionServer,
        battle_id: i64,
    ) -> Result<BattleDetail, String> {
        if battle_id <= 0 {
            return Err("ID de batalla inválido.".to_string());
        }
        let cache_key: DetailCacheKey = (server, battle_id);
        if let Some(cached) = self.read_detail_cache(&cache_key, false) {
            return Ok(cached);
        }

        if self.polite_wait().await.is_err() {
            if let Some(stale) = self.read_detail_cache(&cache_key, true) {
                return Ok(stale);
            }
            return Err("Muchas consultas seguidas. Espera unos segundos.".to_string());
        }

        let url = format!("{}/battles/{}", server.killboard_base_url(), battle_id);
        let resp = match self.http.get(&url).send().await {
            Ok(r) => r,
            Err(_) => {
                if let Some(stale) = self.read_detail_cache(&cache_key, true) {
                    return Ok(stale);
                }
                return Err("No se pudo conectar con los servidores de Albion.".to_string());
            }
        };

        if resp.status() == StatusCode::TOO_MANY_REQUESTS {
            self.record_rate_limit();
            if let Some(stale) = self.read_detail_cache(&cache_key, true) {
                return Ok(stale);
            }
            return Err("Muchas consultas seguidas. Espera unos segundos.".to_string());
        }

        if !resp.status().is_success() {
            if let Some(stale) = self.read_detail_cache(&cache_key, true) {
                return Ok(stale);
            }
            return Err(format!(
                "No se pudo cargar la batalla (HTTP {}).",
                resp.status().as_u16()
            ));
        }

        let body = resp
            .text()
            .await
            .map_err(|_| "No se pudo leer el detalle de la batalla.".to_string())?;

        let detail = parse_battle_detail_json(&body, server)
            .map_err(|_| "No se pudo interpretar el detalle de la batalla.".to_string())?;

        self.write_detail_cache(cache_key, detail.clone());
        Ok(detail)
    }

    pub async fn fetch_kill_detail(
        &self,
        server: AlbionServer,
        event_id: i64,
    ) -> Result<BattleKillDetail, String> {
        if event_id <= 0 {
            return Err("ID de baja inválido.".into());
        }
        self.polite_wait().await?;
        let url = format!("{}/events/{}", server.killboard_base_url(), event_id);
        let response = self.http.get(url).send().await.map_err(|e| e.to_string())?;
        if response.status() == StatusCode::TOO_MANY_REQUESTS {
            self.record_rate_limit();
            return Err("rate_limited".into());
        }
        let event = response
            .error_for_status()
            .map_err(|e| e.to_string())?
            .json::<Value>()
            .await
            .map_err(|e| e.to_string())?;
        parse_kill_detail(&event, event_id).ok_or_else(|| "No se pudo leer la baja.".to_string())
    }

    /// Fetches and caches up to 20 notable kills (`/api/gameinfo/events/battle/{id}`, limit 20,
    /// sorted by kill fame descending) for the inspected battle.
    pub async fn fetch_battle_notable_kills(
        &self,
        server: AlbionServer,
        battle_id: i64,
    ) -> Result<BattleNotableKillsResponse, String> {
        if battle_id <= 0 {
            return Err("ID de batalla inválido.".to_string());
        }
        let cache_key: DetailCacheKey = (server, battle_id);
        if let Some(cached_kills) = self.read_events_cache(&cache_key, false) {
            return Ok(BattleNotableKillsResponse {
                battle_id,
                server,
                kills: cached_kills,
                cached: true,
            });
        }

        if self.polite_wait().await.is_err() {
            if let Some(stale) = self.read_events_cache(&cache_key, true) {
                return Ok(BattleNotableKillsResponse {
                    battle_id,
                    server,
                    kills: stale,
                    cached: true,
                });
            }
            return Err("Muchas consultas seguidas. Espera unos segundos.".to_string());
        }

        let url = format!(
            "{}/events/battle/{}?limit=20&offset=0",
            server.killboard_base_url(),
            battle_id
        );
        let resp = match self.http.get(&url).send().await {
            Ok(r) => r,
            Err(_) => {
                if let Some(stale) = self.read_events_cache(&cache_key, true) {
                    return Ok(BattleNotableKillsResponse {
                        battle_id,
                        server,
                        kills: stale,
                        cached: true,
                    });
                }
                return Err("No se pudo cargar las bajas destacadas.".to_string());
            }
        };

        if resp.status() == StatusCode::TOO_MANY_REQUESTS {
            self.record_rate_limit();
            if let Some(stale) = self.read_events_cache(&cache_key, true) {
                return Ok(BattleNotableKillsResponse {
                    battle_id,
                    server,
                    kills: stale,
                    cached: true,
                });
            }
            return Err("Muchas consultas seguidas. Espera unos segundos.".to_string());
        }

        if !resp.status().is_success() {
            if let Some(stale) = self.read_events_cache(&cache_key, true) {
                return Ok(BattleNotableKillsResponse {
                    battle_id,
                    server,
                    kills: stale,
                    cached: true,
                });
            }
            return Err(format!(
                "No se pudieron cargar las bajas (HTTP {}).",
                resp.status().as_u16()
            ));
        }

        let body = resp
            .text()
            .await
            .map_err(|_| "No se pudieron leer las bajas de la batalla.".to_string())?;

        let kills = parse_battle_notable_kills_json(&body)
            .map_err(|_| "No se pudieron interpretar las bajas de la batalla.".to_string())?;

        self.write_events_cache(cache_key, kills.clone());
        Ok(BattleNotableKillsResponse {
            battle_id,
            server,
            kills,
            cached: false,
        })
    }
}

fn encode_query_component(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for byte in raw.bytes() {
        let safe = byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~');
        if safe {
            out.push(byte as char);
        } else {
            out.push('%');
            out.push_str(&format!("{byte:02X}"));
        }
    }
    out
}

pub fn filter_battles_by_query(
    battles: &[BattleSummaryItem],
    query: &str,
) -> Vec<BattleSummaryItem> {
    let q = query.trim().to_ascii_lowercase();
    if q.is_empty() {
        return battles.to_vec();
    }
    battles
        .iter()
        .filter(|b| {
            b.matchup_label.to_ascii_lowercase().contains(&q)
                || b.id.to_string().contains(&q)
                || b.guild_names
                    .iter()
                    .any(|g| g.to_ascii_lowercase().contains(&q))
                || b.alliance_names
                    .iter()
                    .any(|a| a.to_ascii_lowercase().contains(&q))
        })
        .cloned()
        .collect()
}

fn val_str(obj: &serde_json::Map<String, Value>, keys: &[&str]) -> String {
    for k in keys {
        if let Some(Value::String(s)) = obj.get(*k) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }
    String::new()
}

fn val_opt_str(obj: &serde_json::Map<String, Value>, keys: &[&str]) -> Option<String> {
    let s = val_str(obj, keys);
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

fn val_i64(obj: &serde_json::Map<String, Value>, keys: &[&str]) -> i64 {
    for k in keys {
        match obj.get(*k) {
            Some(Value::Number(n)) => {
                if let Some(v) = n.as_i64() {
                    return v;
                }
                if let Some(f) = n.as_f64() {
                    return f.round() as i64;
                }
            }
            Some(Value::String(s)) => {
                if let Ok(v) = s.trim().parse::<i64>() {
                    return v;
                }
            }
            _ => {}
        }
    }
    0
}

fn val_u32(obj: &serde_json::Map<String, Value>, keys: &[&str]) -> u32 {
    val_i64(obj, keys).max(0) as u32
}

fn collect_object_entries(node: Option<&Value>) -> Vec<(String, &serde_json::Map<String, Value>)> {
    match node {
        Some(Value::Object(map)) => map
            .iter()
            .filter_map(|(k, v)| v.as_object().map(|obj| (k.clone(), obj)))
            .collect(),
        Some(Value::Array(arr)) => arr
            .iter()
            .enumerate()
            .filter_map(|(idx, v)| v.as_object().map(|obj| (idx.to_string(), obj)))
            .collect(),
        _ => Vec::new(),
    }
}

fn compute_duration_secs(start_time: &str, end_time: &str) -> i64 {
    let Ok(start) = DateTime::parse_from_rfc3339(start_time) else {
        return 0;
    };
    let Ok(end) = DateTime::parse_from_rfc3339(end_time) else {
        return 0;
    };
    (end - start).num_seconds().max(0)
}

struct ParsedBattleCore {
    id: i64,
    start_time: String,
    end_time: String,
    duration_secs: i64,
    total_fame: i64,
    total_kills: u32,
    total_players: usize,
    matchup_label: String,
    side_a: Option<BattleSideSummary>,
    side_b: Option<BattleSideSummary>,
    other_sides_count: usize,
    guilds: Vec<BattleGuildStat>,
    players: Vec<BattlePlayerMvp>,
    alliance_names: Vec<String>,
    contains_player_guild: bool,
}

fn format_side_headline(side: &BattleSideSummary) -> String {
    match &side.alliance_name {
        Some(ally) if !ally.is_empty() => {
            if side.primary_guild_name.is_empty() || side.primary_guild_name.eq_ignore_ascii_case(ally) {
                format!("[{ally}]")
            } else {
                format!("[{ally}] {}", side.primary_guild_name)
            }
        }
        _ => side.primary_guild_name.clone(),
    }
}

fn parse_battle_object(
    obj: &serde_json::Map<String, Value>,
    player_guild_id: Option<&str>,
) -> Option<ParsedBattleCore> {
    let id = val_i64(obj, &["id", "Id"]);
    if id <= 0 {
        return None;
    }

    let start_time = val_str(obj, &["startTime", "StartTime"]);
    let end_time = val_str(obj, &["endTime", "EndTime"]);
    let duration_secs = compute_duration_secs(&start_time, &end_time);
    let total_fame = val_i64(obj, &["totalFame", "TotalFame"]).max(0);
    let total_kills = val_u32(obj, &["totalKills", "TotalKills"]);

    // 1. Parse players map/array
    let raw_players = collect_object_entries(obj.get("players"));
    let mut players: Vec<BattlePlayerMvp> = Vec::with_capacity(raw_players.len());
    let mut players_by_guild_id: HashMap<String, usize> = HashMap::new();
    let mut players_by_guild_name: HashMap<String, usize> = HashMap::new();

    for (map_key, p_obj) in raw_players {
        let p_id = val_opt_str(p_obj, &["id", "Id"]).unwrap_or(map_key);
        let p_name = val_str(p_obj, &["name", "Name"]);
        if p_name.is_empty() {
            continue;
        }
        let guild_id = val_opt_str(p_obj, &["guildId", "GuildId"]);
        let guild_name = val_opt_str(p_obj, &["guildName", "GuildName"]);
        let alliance_name = val_opt_str(p_obj, &["allianceName", "AllianceName", "alliance"]);
        let kills = val_u32(p_obj, &["kills", "Kills"]);
        let deaths = val_u32(p_obj, &["deaths", "Deaths"]);
        let kill_fame = val_i64(p_obj, &["killFame", "KillFame"]).max(0);

        if let Some(ref gid) = guild_id {
            *players_by_guild_id.entry(gid.to_ascii_lowercase()).or_insert(0) += 1;
        }
        if let Some(ref gname) = guild_name {
            *players_by_guild_name
                .entry(gname.to_ascii_lowercase())
                .or_insert(0) += 1;
        }

        players.push(BattlePlayerMvp {
            id: p_id,
            name: p_name,
            guild_id,
            guild_name,
            alliance_name,
            kills,
            deaths,
            kill_fame,
        });
    }

    // 2. Parse guilds map/array
    let raw_guilds = collect_object_entries(obj.get("guilds"));
    let mut guilds: Vec<BattleGuildStat> = Vec::with_capacity(raw_guilds.len());
    let mut alliance_set: BTreeMap<String, String> = BTreeMap::new();
    let mut contains_player_guild = false;

    for (map_key, g_obj) in raw_guilds {
        let guild_id = val_opt_str(g_obj, &["id", "Id"]).unwrap_or(map_key);
        let guild_name = val_str(g_obj, &["name", "Name"]);
        if guild_name.is_empty() {
            continue;
        }
        let alliance_id = val_opt_str(g_obj, &["allianceId", "AllianceId"]);
        let alliance_name = val_opt_str(g_obj, &["alliance", "allianceName", "AllianceName"]);
        let kills = val_u32(g_obj, &["kills", "Kills"]);
        let deaths = val_u32(g_obj, &["deaths", "Deaths"]);
        let kill_fame = val_i64(g_obj, &["killFame", "KillFame"]).max(0);

        let counted_players = players_by_guild_id
            .get(&guild_id.to_ascii_lowercase())
            .copied()
            .or_else(|| {
                players_by_guild_name
                    .get(&guild_name.to_ascii_lowercase())
                    .copied()
            })
            .unwrap_or_else(|| val_u32(g_obj, &["count", "players", "playerCount"]) as usize);

        if let Some(target_gid) = player_guild_id {
            if !target_gid.is_empty() && guild_id.eq_ignore_ascii_case(target_gid) {
                contains_player_guild = true;
            }
        }
        if let Some(ref ally) = alliance_name {
            alliance_set
                .entry(ally.to_ascii_lowercase())
                .or_insert_with(|| ally.clone());
        }

        let kd_ratio = if deaths == 0 {
            f64::from(kills)
        } else {
            ((f64::from(kills) / f64::from(deaths)) * 100.0).round() / 100.0
        };

        guilds.push(BattleGuildStat {
            guild_id,
            guild_name,
            alliance_id,
            alliance_name,
            players: counted_players,
            kills,
            deaths,
            kd_ratio,
            kill_fame,
        });
    }

    // If the payload omitted guilds map but had players with guild names, synthesize guild rows.
    if guilds.is_empty() && !players.is_empty() {
        let mut by_guild: HashMap<String, BattleGuildStat> = HashMap::new();
        for p in &players {
            let gname = p
                .guild_name
                .clone()
                .unwrap_or_else(|| "Sin gremio".to_string());
            let gid = p.guild_id.clone().unwrap_or_else(|| gname.clone());
            let entry = by_guild
                .entry(gid.to_ascii_lowercase())
                .or_insert_with(|| BattleGuildStat {
                    guild_id: gid,
                    guild_name: gname,
                    alliance_id: None,
                    alliance_name: p.alliance_name.clone(),
                    players: 0,
                    kills: 0,
                    deaths: 0,
                    kd_ratio: 0.0,
                    kill_fame: 0,
                });
            entry.players += 1;
            entry.kills = entry.kills.saturating_add(p.kills);
            entry.deaths = entry.deaths.saturating_add(p.deaths);
            entry.kill_fame = entry.kill_fame.saturating_add(p.kill_fame);
        }
        for g in by_guild.values_mut() {
            g.kd_ratio = if g.deaths == 0 {
                f64::from(g.kills)
            } else {
                ((f64::from(g.kills) / f64::from(g.deaths)) * 100.0).round() / 100.0
            };
        }
        guilds = by_guild.into_values().collect();
    }

    // Also harvest alliances map names if any extra alliances exist.
    for (_, a_obj) in collect_object_entries(obj.get("alliances")) {
        if let Some(name) = val_opt_str(a_obj, &["name", "Name"]) {
            alliance_set
                .entry(name.to_ascii_lowercase())
                .or_insert(name);
        }
    }

    guilds.sort_by(|a, b| {
        b.kill_fame
            .cmp(&a.kill_fame)
            .then_with(|| b.players.cmp(&a.players))
            .then_with(|| b.kills.cmp(&a.kills))
    });

    // 3. Aggregate opposing factions (alliance-grouped or independent guilds) for Side A vs Side B
    struct SideAcc {
        alliance_name: Option<String>,
        primary_guild_name: String,
        primary_guild_weight: (usize, i64),
        guilds_count: usize,
        players: usize,
        kills: u32,
        deaths: u32,
        kill_fame: i64,
    }

    let mut side_map: HashMap<String, SideAcc> = HashMap::new();
    for g in &guilds {
        let side_key = match &g.alliance_name {
            Some(ally) if !ally.is_empty() => format!("ally:{}", ally.to_ascii_lowercase()),
            _ => format!("guild:{}", g.guild_id.to_ascii_lowercase()),
        };
        let weight = (g.players, g.kill_fame);
        let acc = side_map.entry(side_key).or_insert_with(|| SideAcc {
            alliance_name: g.alliance_name.clone(),
            primary_guild_name: g.guild_name.clone(),
            primary_guild_weight: weight,
            guilds_count: 0,
            players: 0,
            kills: 0,
            deaths: 0,
            kill_fame: 0,
        });
        acc.guilds_count += 1;
        acc.players += g.players;
        acc.kills = acc.kills.saturating_add(g.kills);
        acc.deaths = acc.deaths.saturating_add(g.deaths);
        acc.kill_fame = acc.kill_fame.saturating_add(g.kill_fame);
        if weight > acc.primary_guild_weight {
            acc.primary_guild_weight = weight;
            acc.primary_guild_name = g.guild_name.clone();
        }
    }

    let mut sides: Vec<BattleSideSummary> = side_map
        .into_values()
        .map(|acc| {
            let mut summary = BattleSideSummary {
                label: String::new(),
                alliance_name: acc.alliance_name,
                primary_guild_name: acc.primary_guild_name,
                guilds_count: acc.guilds_count,
                players: acc.players,
                kills: acc.kills,
                deaths: acc.deaths,
                kill_fame: acc.kill_fame,
            };
            summary.label = format_side_headline(&summary);
            summary
        })
        .collect();

    sides.sort_by(|a, b| {
        b.players
            .cmp(&a.players)
            .then_with(|| b.kill_fame.cmp(&a.kill_fame))
            .then_with(|| b.kills.cmp(&a.kills))
    });

    let total_players = if !players.is_empty() {
        players.len()
    } else {
        guilds.iter().map(|g| g.players).sum()
    };

    let side_a = sides.first().cloned();
    let side_b = sides.get(1).cloned();
    let other_sides_count = sides.len().saturating_sub(2);

    let matchup_label = match (&side_a, &side_b) {
        (Some(a), Some(b)) => format!("{} vs {}", a.label, b.label),
        (Some(a), None) => a.label.clone(),
        _ => format!("Battle #{id}"),
    };

    Some(ParsedBattleCore {
        id,
        start_time,
        end_time,
        duration_secs,
        total_fame,
        total_kills,
        total_players,
        matchup_label,
        side_a,
        side_b,
        other_sides_count,
        guilds,
        players,
        alliance_names: alliance_set.into_values().collect(),
        contains_player_guild,
    })
}

pub fn parse_battles_list_json(
    raw_json: &str,
    player_guild_id: Option<&str>,
) -> Result<Vec<BattleSummaryItem>, serde_json::Error> {
    let root: Value = serde_json::from_str(raw_json)?;
    let Some(arr) = root.as_array() else {
        return Ok(Vec::new());
    };

    let mut out = Vec::with_capacity(arr.len());
    for entry in arr {
        let Some(obj) = entry.as_object() else {
            continue;
        };
        if let Some(core) = parse_battle_object(obj, player_guild_id) {
            let guild_names: Vec<String> = core.guilds.iter().map(|g| g.guild_name.clone()).collect();
            out.push(BattleSummaryItem {
                id: core.id,
                start_time: core.start_time,
                end_time: core.end_time,
                duration_secs: core.duration_secs,
                total_fame: core.total_fame,
                total_kills: core.total_kills,
                total_players: core.total_players,
                matchup_label: core.matchup_label,
                side_a: core.side_a,
                side_b: core.side_b,
                other_sides_count: core.other_sides_count,
                guild_names,
                alliance_names: core.alliance_names,
                contains_player_guild: core.contains_player_guild,
            });
        }
    }

    Ok(out)
}

pub fn parse_battle_detail_json(
    raw_json: &str,
    server: AlbionServer,
) -> Result<BattleDetail, serde_json::Error> {
    let root: Value = serde_json::from_str(raw_json)?;
    let obj = root
        .as_object()
        .ok_or_else(|| serde_json::Error::io(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "battle detail root is not an object",
        )))?;

    let core = parse_battle_object(obj, None).ok_or_else(|| {
        serde_json::Error::io(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "missing battle id",
        ))
    })?;

    let mut top_killers = core.players.clone();
    top_killers.sort_by(|a, b| {
        b.kills
            .cmp(&a.kills)
            .then_with(|| b.kill_fame.cmp(&a.kill_fame))
            .then_with(|| a.deaths.cmp(&b.deaths))
    });
    top_killers.retain(|p| p.kills > 0 || p.kill_fame > 0);
    top_killers.truncate(5);

    let mut top_fame = core.players;
    top_fame.sort_by(|a, b| {
        b.kill_fame
            .cmp(&a.kill_fame)
            .then_with(|| b.kills.cmp(&a.kills))
    });
    top_fame.retain(|p| p.kill_fame > 0);
    top_fame.truncate(5);

    Ok(BattleDetail {
        id: core.id,
        server,
        start_time: core.start_time,
        end_time: core.end_time,
        duration_secs: core.duration_secs,
        total_fame: core.total_fame,
        total_kills: core.total_kills,
        total_players: core.total_players,
        matchup_label: core.matchup_label,
        side_a: core.side_a,
        side_b: core.side_b,
        other_sides_count: core.other_sides_count,
        guilds: core.guilds,
        top_killers,
        top_fame,
        weapons: collect_object_entries(obj.get("players"))
            .into_iter()
            .filter_map(|(_, player)| battle_weapon(player))
            .collect(),
        cached: false,
    })
}

fn extract_actor_weapon(actor: &serde_json::Map<String, Value>) -> (Option<String>, u8) {
    let Some(eq) = actor
        .get("Equipment")
        .or_else(|| actor.get("equipment"))
        .and_then(Value::as_object)
    else {
        return (None, 1);
    };
    let Some(main_hand) = eq
        .get("MainHand")
        .or_else(|| eq.get("mainHand"))
        .and_then(Value::as_object)
    else {
        return (None, 1);
    };
    let weapon = val_opt_str(main_hand, &["Type", "type"]);
    let quality = (val_i64(main_hand, &["Quality", "quality"]).clamp(1, 5)) as u8;
    (weapon, quality)
}

fn battle_weapon(actor: &serde_json::Map<String, Value>) -> Option<BattleWeapon> {
    let (weapon, quality) = extract_actor_weapon(actor);
    Some(BattleWeapon {
        name: val_opt_str(actor, &["Name", "name"])?,
        guild: val_opt_str(actor, &["GuildName", "guildName"]),
        alliance: val_opt_str(
            actor,
            &[
                "AllianceTag",
                "allianceTag",
                "AllianceName",
                "allianceName",
                "alliance",
            ],
        ),
        weapon: weapon?,
        quality,
    })
}

pub fn parse_kill_detail(event: &Value, id: i64) -> Option<BattleKillDetail> {
    let summary = parse_notable_kill(event)?;
    if summary.event_id != id {
        return None;
    }
    let actor = |value: &Value| serde_json::from_value::<KillboardActor>(value.clone()).ok();
    let victim = actor(&event["Victim"])?;
    let contributors: Vec<_> = event
        .get("Participants")
        .or_else(|| event.get("participants"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(actor)
        .collect();
    Some(BattleKillDetail {
        group_members: event
            .get("GroupMembers")
            .or_else(|| event.get("groupMembers"))
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|member| serde_json::from_value(member.clone()).ok())
            .collect(),
        assists: gameinfo::assists(&contributors, &summary.killer_name, &summary.victim_name),
        summary,
        killer_equipment: actor(&event["Killer"])?.equipment,
        victim_inventory: extract_victim_inventory(&victim),
        victim_equipment: victim.equipment,
    })
}

fn parse_notable_kill(entry: &Value) -> Option<BattleNotableKill> {
    let obj = entry.as_object()?;
    let event_id = val_i64(obj, &["EventId", "eventId"]);
    let killer = obj.get("Killer")?.as_object()?;
    let victim = obj.get("Victim")?.as_object()?;
    let killer_name = val_str(killer, &["Name", "name"]);
    let victim_name = val_str(victim, &["Name", "name"]);
    if event_id <= 0 || killer_name.is_empty() || victim_name.is_empty() {
        return None;
    }

    let (killer_weapon, killer_weapon_quality) = extract_actor_weapon(killer);
    let (victim_weapon, victim_weapon_quality) = extract_actor_weapon(victim);
    let killer_ip = val_i64(killer, &["AverageItemPower", "averageItemPower"]).max(0);
    let victim_ip = val_i64(victim, &["AverageItemPower", "averageItemPower"]).max(0);
    let kill_fame = val_i64(obj, &["TotalVictimKillFame", "totalVictimKillFame"]).max(0);
    let participants_list = obj
        .get("Participants")
        .or_else(|| obj.get("participants"))
        .and_then(Value::as_array);
    let group_len = obj
        .get("GroupMembers")
        .or_else(|| obj.get("groupMembers"))
        .and_then(Value::as_array)
        .map_or(0, Vec::len);
    let (participants, reported_participants) = gameinfo::participant_count(
        val_u32(obj, &["numberOfParticipants", "NumberOfParticipants"]),
        participants_list.map_or(0, Vec::len),
        val_u32(obj, &["groupMemberCount", "GroupMemberCount"]).max(group_len as u32),
    );

    let weapons = [killer, victim]
        .into_iter()
        .chain(
            participants_list
                .into_iter()
                .flatten()
                .filter_map(Value::as_object),
        )
        .filter_map(battle_weapon)
        .collect();
    Some(BattleNotableKill {
        weapons,
        event_id,
        timestamp: val_str(obj, &["TimeStamp", "timestamp"]),
        killer_name,
        killer_guild: val_opt_str(killer, &["GuildName", "guildName"]),
        killer_alliance: val_opt_str(
            killer,
            &["AllianceTag", "allianceTag", "AllianceName", "allianceName"],
        ),
        killer_weapon,
        killer_weapon_quality,
        killer_ip,
        victim_name,
        victim_guild: val_opt_str(victim, &["GuildName", "guildName"]),
        victim_alliance: val_opt_str(
            victim,
            &["AllianceTag", "allianceTag", "AllianceName", "allianceName"],
        ),
        victim_weapon,
        victim_weapon_quality,
        victim_ip,
        kill_fame,
        participants,
        reported_participants,
    })
}

/// Parses Albion Gameinfo `/events/battle/{id}` JSON array into top notable kills
/// sorted descending by `TotalVictimKillFame` (capped at 20).
pub fn parse_battle_notable_kills_json(
    raw_json: &str,
) -> Result<Vec<BattleNotableKill>, serde_json::Error> {
    let root: Value = serde_json::from_str(raw_json)?;
    let Some(arr) = root.as_array() else {
        return Ok(Vec::new());
    };

    let mut out: Vec<BattleNotableKill> = Vec::with_capacity(arr.len());
    let mut seen = std::collections::HashSet::new();

    for kill in arr.iter().filter_map(parse_notable_kill) {
        if seen.insert(kill.event_id) {
            out.push(kill);
        }
    }

    out.sort_by(|a, b| {
        b.kill_fame
            .cmp(&a.kill_fame)
            .then_with(|| b.event_id.cmp(&a.event_id))
    });
    out.truncate(20);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_BATTLE_JSON: &str = r#"{
      "id": 123456789,
      "startTime": "2026-12-27T08:00:00.0000000Z",
      "endTime": "2026-12-27T08:12:30.0000000Z",
      "totalFame": 18500000,
      "totalKills": 24,
      "guilds": {
        "g-alpha": {
          "id": "g-alpha",
          "name": "Iron Vanguard",
          "kills": 15,
          "deaths": 5,
          "killFame": 12000000,
          "alliance": "COAL",
          "allianceId": "a-coal"
        },
        "g-beta": {
          "id": "g-beta",
          "name": "Dawn Guard",
          "kills": 4,
          "deaths": 3,
          "killFame": 2500000,
          "alliance": "COAL",
          "allianceId": "a-coal"
        },
        "g-omega": {
          "id": "g-omega",
          "name": "Shadow Pact",
          "kills": 5,
          "deaths": 16,
          "killFame": 4000000,
          "alliance": "DARK",
          "allianceId": "a-dark"
        }
      },
      "alliances": {
        "a-coal": { "id": "a-coal", "name": "COAL", "kills": 19, "deaths": 8, "killFame": 14500000 },
        "a-dark": { "id": "a-dark", "name": "DARK", "kills": 5, "deaths": 16, "killFame": 4000000 }
      },
      "players": {
        "p1": { "id": "p1", "name": "Kaelen", "kills": 8, "deaths": 0, "killFame": 6400000, "guildId": "g-alpha", "guildName": "Iron Vanguard", "allianceName": "COAL" },
        "p2": { "id": "p2", "name": "Vex", "kills": 4, "deaths": 1, "killFame": 7100000, "guildId": "g-alpha", "guildName": "Iron Vanguard", "allianceName": "COAL" },
        "p3": { "id": "p3", "name": "Lyra", "kills": 3, "deaths": 2, "killFame": 1500000, "guildId": "g-beta", "guildName": "Dawn Guard", "allianceName": "COAL" },
        "p4": { "id": "p4", "name": "Draven", "kills": 5, "deaths": 3, "killFame": 3200000, "guildId": "g-omega", "guildName": "Shadow Pact", "allianceName": "DARK" },
        "p5": { "id": "p5", "name": "Nyx", "kills": 0, "deaths": 2, "killFame": 0, "guildId": "g-omega", "guildName": "Shadow Pact", "allianceName": "DARK" }
      }
    }"#;

    #[test]
    fn parses_battle_detail_aggregates_sides_kd_and_mvps() {
        let detail = parse_battle_detail_json(SAMPLE_BATTLE_JSON, AlbionServer::Americas)
            .expect("should parse battle detail");

        assert_eq!(detail.id, 123456789);
        assert_eq!(detail.duration_secs, 750);
        assert_eq!(detail.total_players, 5);
        assert_eq!(detail.total_kills, 24);
        assert_eq!(detail.total_fame, 18_500_000);
        assert_eq!(detail.matchup_label, "[COAL] Iron Vanguard vs [DARK] Shadow Pact");

        let side_a = detail.side_a.expect("side A");
        assert_eq!(side_a.alliance_name.as_deref(), Some("COAL"));
        assert_eq!(side_a.guilds_count, 2);
        assert_eq!(side_a.players, 3);
        assert_eq!(side_a.kills, 19);
        assert_eq!(side_a.deaths, 8);
        assert_eq!(side_a.kill_fame, 14_500_000);

        let side_b = detail.side_b.expect("side B");
        assert_eq!(side_b.alliance_name.as_deref(), Some("DARK"));
        assert_eq!(side_b.players, 2);
        assert_eq!(side_b.kills, 5);
        assert_eq!(side_b.deaths, 16);

        // Guild table sorted by kill fame descending with accurate per-guild player counts & K/D
        assert_eq!(detail.guilds.len(), 3);
        assert_eq!(detail.guilds[0].guild_name, "Iron Vanguard");
        assert_eq!(detail.guilds[0].players, 2);
        assert!((detail.guilds[0].kd_ratio - 3.0).abs() < 0.01);

        // Top killers vs Top kill fame MVPs
        assert_eq!(detail.top_killers[0].name, "Kaelen");
        assert_eq!(detail.top_killers[0].kills, 8);
        assert_eq!(detail.top_fame[0].name, "Vex");
        assert_eq!(detail.top_fame[0].kill_fame, 7_100_000);
    }

    #[test]
    fn parses_battles_list_filters_queries_and_tolerates_sparse_fields() {
        let list_json = format!(
            r#"[{SAMPLE_BATTLE_JSON}, {{"id": 999, "startTime": "2026-12-27T07:00:00Z", "endTime": "2026-12-27T07:02:00Z", "totalFame": 50000, "totalKills": 2, "guilds": null, "alliances": [], "players": {{}}}}]"#
        );

        let items = parse_battles_list_json(&list_json, Some("g-alpha"))
            .expect("should parse battles list");
        assert_eq!(items.len(), 2);
        assert!(items[0].contains_player_guild);
        assert!(!items[1].contains_player_guild);
        assert_eq!(items[1].matchup_label, "Battle #999");

        let by_alliance = filter_battles_by_query(&items, "coal");
        assert_eq!(by_alliance.len(), 1);
        assert_eq!(by_alliance[0].id, 123456789);

        let by_guild = filter_battles_by_query(&items, "shadow pact");
        assert_eq!(by_guild.len(), 1);
        assert_eq!(by_guild[0].id, 123456789);
    }

    #[test]
    fn battle_caches_store_and_return_fresh_entries() {
        let client = BattlesClient::new();
        let detail = parse_battle_detail_json(SAMPLE_BATTLE_JSON, AlbionServer::Europe).unwrap();
        client.write_detail_cache((AlbionServer::Europe, detail.id), detail.clone());

        let hit = client
            .read_detail_cache(&(AlbionServer::Europe, detail.id), false)
            .expect("cached battle detail");
        assert!(hit.cached);
        assert_eq!(hit.id, detail.id);
        assert!(client
            .read_detail_cache(&(AlbionServer::Americas, detail.id), false)
            .is_none());
    }

    #[test]
    fn battle_weapons_skip_absent_equipment_and_read_player_main_hands() {
        let detail = parse_battle_detail_json(SAMPLE_BATTLE_JSON, AlbionServer::Asia).unwrap();
        assert!(detail.weapons.is_empty());
        let mut raw: Value = serde_json::from_str(SAMPLE_BATTLE_JSON).unwrap();
        raw["players"]["p1"]["equipment"] = serde_json::json!({
            "mainHand": {"type": "T7_MAIN_NATURESTAFF@1", "quality": 3}
        });
        let detail = parse_battle_detail_json(&raw.to_string(), AlbionServer::Asia).unwrap();
        assert_eq!(detail.weapons.len(), 1);
        assert_eq!(detail.weapons[0].name, "Kaelen");
        assert_eq!(detail.weapons[0].quality, 3);
        assert_eq!(detail.weapons[0].weapon, "T7_MAIN_NATURESTAFF@1");
        assert_eq!(detail.weapons[0].alliance.as_deref(), Some("COAL"));
    }

    #[test]
    fn kill_counts_follow_the_event_in_both_list_and_detail() {
        for (reported, group, listed, expected) in [
            (1, 1, 1, 1),
            (2, 1, 2, 2),
            (4, 4, 4, 4),
            (4, 18, 4, 18),
            (16, 2, 4, 16),
            (4, 0, 15, 15),
        ] {
            let roster: Vec<_> = (0..listed)
                .map(|i| serde_json::json!({"Name":format!("P{i}")}))
                .collect();
            let event = serde_json::json!({
                "EventId": 51, "Killer":{"Name":"P0"}, "Victim":{"Name":"V"},
                "Participants":roster, "numberOfParticipants":reported, "groupMemberCount":group
            });
            assert_eq!(parse_notable_kill(&event).unwrap().participants, expected);
            let detail = parse_kill_detail(&event, 51).unwrap();
            assert_eq!(detail.summary.participants, expected);
            assert_eq!(detail.assists.len(), listed - 1);
            assert_eq!(
                detail.summary.reported_participants,
                reported.max(listed) as u32
            );
        }
    }

    #[test]
    fn kill_assists_only_credit_listed_players_and_use_reported_totals() {
        let event = serde_json::json!({
            "EventId": 5, "Killer":{"Name":"K"}, "Victim":{"Name":"V","Inventory":[null,{"Type":"T6_BAG","Count":2}]},
            "GroupMembers":[{"Name":"K"},{"Name":"Unlisted","KillFame":330}],
            "Participants":[{"Name":"K","DamageDone":75.0}, {"Name":"A","GuildName":"Fox","AllianceName":"TAG",
            "Equipment":{"MainHand":{"Type":"T7_MAIN_AXE","Quality":4}},"AverageItemPower":1320.6,
            "DamageDone":25.0,"SupportHealingDone":450}, {"Name":"a"}, {"Name":"V"}]
        });
        let detail = parse_kill_detail(&event, 5).unwrap();
        assert_eq!(detail.victim_inventory[0].count, 2);
        assert_eq!(detail.group_members[1].name.as_deref(), Some("Unlisted"));
        assert_eq!(detail.group_members[1].fame, Some(330));
        assert_eq!(detail.assists.len(), 1);
        let a = &detail.assists[0];
        assert_eq!(
            (&a.name[..], &a.guild[..], &a.alliance[..]),
            ("A", "Fox", "TAG")
        );
        assert_eq!(a.weapon.as_deref(), Some("T7_MAIN_AXE"));
        assert_eq!((a.ip, a.quality), (1321, 4));
        assert_eq!((a.damage_pct, a.healing_pct), (Some(25.0), Some(100.0)));
    }

    #[test]
    fn kill_detail_checks_event_and_keeps_real_slots_and_assists() {
        let event = serde_json::json!({
            "EventId": 123, "TotalVictimKillFame": 90500,
            "Killer": { "Name": "A", "GuildName": "One", "Equipment": {
                "MainHand": { "Type": "T8_MAIN_AXE@3", "Quality": 4 },
                "Potion": { "Type": "T6_POTION_HEAL", "Count": 2 }
            }},
            "Victim": { "Name": "B", "AverageItemPower": 1349.7, "Equipment": {
                "OffHand": null, "Head": { "Type": "T7_HEAD_PLATE_SET1" }
            }},
            "Participants": [
                { "Name": "C", "AllianceTag": "ALLY", "Equipment": {
                    "MainHand": { "Type": "T6_MAIN_HOLYSTAFF" }
                }},
                { "Name": "D", "Equipment": null }
            ]
        });
        assert!(parse_kill_detail(&event, 122).is_none());
        let kill = parse_kill_detail(&event, 123).unwrap();
        assert_eq!(kill.summary.weapons.len(), 2);
        assert_eq!(kill.summary.weapons[1].alliance.as_deref(), Some("ALLY"));
        assert_eq!(kill.summary.participants, 2);
        assert_eq!(kill.summary.victim_ip, 1350);
        assert_eq!(kill.killer_equipment.potion.unwrap().count, 2);
        assert_eq!(kill.killer_equipment.main_hand.unwrap().quality, 4);
        assert!(kill.victim_equipment.off_hand.is_none());
        assert_eq!(
            kill.victim_equipment.head.unwrap().item_type,
            "T7_HEAD_PLATE_SET1"
        );
    }

    #[test]
    fn parses_and_sorts_battle_notable_kills_with_weapons_and_ip() {
        let events_json = r#"[
          {
            "EventId": 9001,
            "TimeStamp": "2026-12-27T08:05:00Z",
            "TotalVictimKillFame": 320000,
            "numberOfParticipants": 12,
            "Killer": {
              "Name": "Vex",
              "GuildName": "Iron Vanguard",
              "AllianceTag": "COAL",
              "AverageItemPower": 1488.6,
              "Equipment": { "MainHand": { "Type": "T8_2H_AXE_AVALON@2", "Quality": 4 } }
            },
            "Victim": {
              "Name": "Nyx",
              "GuildName": "Shadow Pact",
              "AllianceTag": "DARK",
              "AverageItemPower": 1360.2,
              "Equipment": { "MainHand": { "Type": "T8_2H_HOLYSTAFF_HELL@1", "Quality": 3 } }
            }
          },
          {
            "EventId": 9002,
            "TimeStamp": "2026-12-27T08:07:00Z",
            "TotalVictimKillFame": 1850000,
            "numberOfParticipants": 18,
            "Killer": {
              "Name": "Kaelen",
              "GuildName": "Iron Vanguard",
              "AllianceTag": "COAL",
              "AverageItemPower": 1540.0,
              "Equipment": { "MainHand": { "Type": "T8_2H_CLEAVER_HELL@3", "Quality": 5 } }
            },
            "Victim": {
              "Name": "Draven",
              "GuildName": "Shadow Pact",
              "AllianceTag": "DARK",
              "AverageItemPower": 1510.4,
              "Equipment": { "MainHand": { "Type": "T8_2H_MACE_MORGANA@3", "Quality": 4 } }
            }
          }
        ]"#;

        let kills = parse_battle_notable_kills_json(events_json).expect("should parse notable kills");
        assert_eq!(kills.len(), 2);
        // Sorted by kill_fame descending
        assert_eq!(kills[0].event_id, 9002);
        assert_eq!(kills[0].killer_name, "Kaelen");
        assert_eq!(kills[0].victim_name, "Draven");
        assert_eq!(kills[0].killer_weapon.as_deref(), Some("T8_2H_CLEAVER_HELL@3"));
        assert_eq!(kills[0].killer_weapon_quality, 5);
        assert_eq!(kills[0].victim_weapon.as_deref(), Some("T8_2H_MACE_MORGANA@3"));
        assert_eq!(kills[0].killer_ip, 1540);
        assert_eq!(kills[0].victim_ip, 1510);
        assert_eq!(kills[0].kill_fame, 1_850_000);
        assert_eq!(kills[1].event_id, 9001);

        let client = BattlesClient::new();
        client.write_events_cache((AlbionServer::Americas, 123456789), kills.clone());
        let cached = client
            .read_events_cache(&(AlbionServer::Americas, 123456789), false)
            .expect("cached events");
        assert_eq!(cached.len(), 2);
        assert_eq!(cached[0].event_id, 9002);
    }
}
