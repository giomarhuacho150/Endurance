use std::cmp::Reverse;
use std::collections::{BTreeMap, HashMap};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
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
const ZVZ_MIN_PLAYERS: usize = 50;
const ZVZ_QUIET_MIN: usize = 30;
const ZVZ_MIN_MATCHES: usize = 5;
const ZVZ_MAX_AGE: chrono::Duration = chrono::Duration::hours(42);
const ZVZ_SOURCE_TIMEOUT: Duration = Duration::from_secs(5);
// The recent feed can contain incomplete, single-party snapshots. Keep
// these as candidates until the richer record for the same ID is merged.
const PARTY_SIZE: usize = 20;
const PAGE_SIZE: usize = 50;
const MAX_ZVZ_PAGES: usize = 3;
const FEED_DELAY: chrono::Duration = chrono::Duration::hours(2);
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
    pub warning: Option<BattleListWarning>,
    /// Only set when the unfiltered regional feed itself is behind.
    pub delayed_since: Option<DateTime<Utc>>,
    pub next_page: Option<BattlePage>,
    #[serde(skip)]
    feed_head: Option<DateTime<Utc>>,
}

/// Separate offsets: the recent feed can consume several sparse pages while
/// the leaderboard advances by one. None means that source is exhausted.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct BattlePage {
    recent_offset: Option<usize>,
    fame_offset: Option<usize>,
    weekly: bool,
    strict: bool,
    fresh: bool,
}

impl BattleListResponse {
    fn empty(server: AlbionServer, scope: BattleScope) -> Self {
        Self {
            server,
            scope: scope.as_str().to_string(),
            battles: Vec::new(),
            cached: false,
            warning: None,
            delayed_since: None,
            next_page: None,
            feed_head: None,
        }
    }

    fn track_recent(&mut self, offset: usize, count: usize) {
        self.next_page = next_offset(offset, count).map(|offset| BattlePage {
            recent_offset: Some(offset),
            ..BattlePage::default()
        });
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BattleListWarning {
    Saved,
    Empty,
    Partial,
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
    response: BattleListResponse,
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
    fame_cache: Mutex<HashMap<AlbionServer, (String, CachedBattleList)>>,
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
            .default_headers(super::http::json_headers())
            .user_agent("Endurance-Albion-Companion/1.0")
            .gzip(true)
            .connect_timeout(Duration::from_secs(6))
            .timeout(Duration::from_secs(12))
            .build()
            .unwrap_or_else(|_| Client::new());

        Self {
            http,
            list_cache: Mutex::new(HashMap::new()),
            fame_cache: Mutex::new(HashMap::new()),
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
    ) -> Option<BattleListResponse> {
        let guard = self
            .list_cache
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        let entry = guard.get(key)?;
        if allow_stale || entry.fetched_at.elapsed() < LIST_CACHE_TTL {
            let mut response = entry.response.clone();
            response.cached = true;
            Some(response)
        } else {
            None
        }
    }

    fn write_list_cache(&self, key: ListCacheKey, response: BattleListResponse) {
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
                response,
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

    pub async fn fetch_battles(
        &self,
        server: AlbionServer,
        scope_raw: &str,
        guild_id: Option<&str>,
        query: Option<&str>,
        force_refresh: bool,
    ) -> Result<BattleListResponse, String> {
        let scope = BattleScope::parse_lossy(scope_raw);
        let key = (server, scope, guild_id.unwrap_or_default().trim().to_owned());
        self.fetch_page(key, query, force_refresh, None).await
    }

    pub async fn fetch_more_battles(
        &self,
        server: AlbionServer,
        scope_raw: &str,
        guild_id: Option<&str>,
        query: Option<&str>,
        page: BattlePage,
    ) -> Result<BattleListResponse, String> {
        let scope = BattleScope::parse_lossy(scope_raw);
        let key = (server, scope, guild_id.unwrap_or_default().trim().to_owned());
        self.fetch_page(key, query, false, Some(page)).await
    }

    async fn fetch_page(
        &self,
        key: ListCacheKey,
        query: Option<&str>,
        force_refresh: bool,
        page: Option<BattlePage>,
    ) -> Result<BattleListResponse, String> {
        let (_, scope, ref guild_id) = key;
        let guild = (!guild_id.is_empty()).then_some(guild_id.as_str());
        let fetch = |url: String| async move {
            self.fetch_raw_battle_list(&url, guild, force_refresh).await
        };
        let now = Utc::now();
        // Keep the search and display order independent of the source offsets.
        let mut response = if scope == BattleScope::Zvz {
            self.load_zvz(&key, force_refresh, page, now, fetch).await?
        } else if let Some(page) = page {
            self.more_recent(&key, page.recent_offset, fetch).await?
        } else {
            self.load_list(key.clone(), force_refresh, now, fetch).await?
        };
        if let Some(q) = query.map(str::trim).filter(|q| !q.is_empty()) {
            response.battles = filter_battles_by_query(&response.battles, q);
        }
        Ok(response)
    }

    async fn more_recent<F: std::future::Future<Output = Result<Vec<BattleSummaryItem>, String>>>(
        &self,
        key: &ListCacheKey,
        offset: Option<usize>,
        fetch: impl FnOnce(String) -> F,
    ) -> Result<BattleListResponse, String> {
        let (server, scope, ref guild) = *key;
        let mut response = BattleListResponse::empty(server, scope);
        let Some(offset) = offset else { return Ok(response) };
        if scope == BattleScope::Guild && guild.is_empty() {
            return Ok(response);
        }
        let filter = (scope == BattleScope::Guild).then_some(guild.as_str());
        let mut rows = fetch(recent_battles_url(server, filter, offset)).await?;
        response.track_recent(offset, rows.len());
        if scope == BattleScope::Guild {
            rows.retain(|b| b.contains_player_guild);
        }
        response.battles = unique_battles(rows);
        Ok(response)
    }

    async fn load_zvz<F: std::future::Future<Output = Result<Vec<BattleSummaryItem>, String>> + Send>(
        &self,
        key: &ListCacheKey,
        force: bool,
        page: Option<BattlePage>,
        now: DateTime<Utc>,
        fetch: impl Fn(String) -> F + Copy + Send,
    ) -> Result<BattleListResponse, String> {
        let (server, _, ref guild) = *key;
        let recent = async {
            if let Some(cursor) = page {
                self.more_recent(key, cursor.recent_offset, fetch).await
            } else {
                self.load_list(key.clone(), force, now, fetch).await
            }
        };
        let fame = self.load_fame(key, force, page, now, fetch);
        let (recent, fame) = tokio::join!(
            tokio::time::timeout(ZVZ_SOURCE_TIMEOUT, recent),
            tokio::time::timeout(ZVZ_SOURCE_TIMEOUT, fame),
        );
        let recent = recent.unwrap_or_else(|_| Err("timeout".into()));
        let fame = fame.unwrap_or_else(|_| Err("timeout".into()));
        // An exhausted feed is not a successful fallback. Leave the cursor
        // retryable when the only remaining source is temporarily unavailable.
        if let Some(cursor) = page {
            if cursor.recent_offset.is_none() {
                fame.as_ref().map_err(Clone::clone)?;
            }
            if cursor.fame_offset.is_none() {
                recent.as_ref().map_err(Clone::clone)?;
            }
        }
        // A CTA already seen under the active guild is useful evidence when
        // either regional snapshot is incomplete. Never mix servers or guilds.
        let guild_rows = if page.is_none() && !guild.is_empty() {
            self.read_list_cache(&(server, BattleScope::Guild, guild.clone()), true)
                .map(|r| r.battles)
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        combine_zvz(server, now, page.unwrap_or_default(), recent, fame, guild_rows)
    }

    async fn load_fame<F: std::future::Future<Output = Result<Vec<BattleSummaryItem>, String>>>(
        &self,
        key: &ListCacheKey,
        force: bool,
        page: Option<BattlePage>,
        now: DateTime<Utc>,
        fetch: impl Fn(String) -> F,
    ) -> Result<BattleListResponse, String> {
        let (server, _, ref guild) = *key;
        let mut response = BattleListResponse::empty(server, BattleScope::Zvz);
        let cursor = page.unwrap_or_default();
        let Some(offset) = page.map_or(Some(0), |p| p.fame_offset) else { return Ok(response) };
        let started = Instant::now();
        let cached = if page.is_none() {
            let cache = self.fame_cache.lock().unwrap_or_else(|p| p.into_inner());
            cache.get(&server).filter(|(id, _)| id == guild).map(|(_, v)| v.clone())
        } else {
            None
        };
        if let Some(saved) = &cached {
            if !force && saved.fetched_at.elapsed() < LIST_CACHE_TTL {
                let mut hit = saved.response.clone();
                hit.cached = true;
                return Ok(hit);
            }
        }

        let mut weekly = cursor.weekly;
        let mut rows = match fetch(fame_battles_url(server, offset, weekly)).await {
            Ok(rows) => rows,
            Err(error) => {
                let mut saved = cached.ok_or(error)?.response;
                saved.warning = Some(BattleListWarning::Saved);
                saved.cached = true;
                return Ok(saved);
            }
        };
        // Some GameInfo edges return the previous week for range=day. Only
        // follow a replacement chart if its head really is newer.
        if page.is_none() && !rows.iter().any(|b| fresh_battle(b, now)) {
            match fetch(fame_battles_url(server, 0, true)).await {
                Ok(check) if newest(&check) > newest(&rows) => {
                    rows = check;
                    weekly = true;
                }
                Err(_) => response.warning = Some(BattleListWarning::Partial),
                _ => {}
            }
        }
        response.next_page = next_offset(offset, rows.len()).map(|offset| BattlePage {
            fame_offset: Some(offset),
            weekly,
            ..BattlePage::default()
        });
        response.battles = rows;
        if page.is_none() {
            let mut cache = self.fame_cache.lock().unwrap_or_else(|p| p.into_inner());
            if let Some((id, saved)) = cache.get(&server) {
                if id == guild && (saved.fetched_at > started
                    || newest(&saved.response.battles) > newest(&response.battles))
                {
                    let mut hit = saved.response.clone();
                    hit.cached = true;
                    hit.warning = Some(BattleListWarning::Saved);
                    return Ok(hit);
                }
            }
            cache.insert(server, (guild.clone(), CachedBattleList {
                fetched_at: started,
                response: response.clone(),
            }));
        }
        Ok(response)
    }

    async fn load_list<F: std::future::Future<Output = Result<Vec<BattleSummaryItem>, String>> + Send>(
        &self,
        key: ListCacheKey,
        force_refresh: bool,
        now: DateTime<Utc>,
        mut fetch: impl FnMut(String) -> F + Send,
    ) -> Result<BattleListResponse, String> {
        let (server, scope, ref guild) = key;
        let mut response = BattleListResponse::empty(server, scope);
        if scope == BattleScope::Guild && guild.is_empty() {
            return Ok(response);
        }
        if !force_refresh {
            if let Some(hit) = self.read_list_cache(&key, false) {
                return Ok(hit);
            }
        }

        let guild_filter = (scope == BattleScope::Guild).then_some(guild.as_str());
        let mut rows = match fetch(recent_battles_url(server, guild_filter, 0)).await {
            Ok(rows) => rows,
            Err(error) => {
                let mut saved = self.read_list_cache(&key, true).ok_or(error)?;
                saved.warning = Some(BattleListWarning::Saved);
                saved.delayed_since = None;
                return Ok(saved);
            }
        };
        let mut head = rows.iter().filter_map(battle_time).max();
        let mut confirmed = true;
        // A GameInfo edge can serve an old page on the first hit while it
        // revalidates. Try one other recent head, never a fame leaderboard.
        if head.is_none_or(|t| now - t > FEED_DELAY) {
            match fetch(battles_url(server, guild_filter, 0, "week")).await {
                Ok(check) => {
                    let checked_head = check.iter().filter_map(battle_time).max();
                    confirmed = checked_head.is_some();
                    if checked_head > head {
                        rows = check;
                        head = checked_head;
                    }
                }
                Err(_) => {
                    confirmed = false;
                    response.warning = Some(BattleListWarning::Partial);
                }
            }
        }
        response.track_recent(0, rows.len());
        let mut empty_feed = rows.is_empty();
        if scope == BattleScope::Guild {
            rows.retain(|b| b.contains_player_guild);
            // A quiet guild is not evidence of an outage. Check the regional head
            // and recover any missing guild rows before showing a delay notice.
            if head.is_none_or(|t| now - t > FEED_DELAY) || rows.is_empty() {
                head = None;
                match fetch(recent_battles_url(server, None, 0)).await {
                    Ok(regional) => {
                        empty_feed = regional.is_empty();
                        head = regional.iter().filter_map(battle_time).max();
                        confirmed = head.is_some();
                        rows.extend(regional.into_iter().filter(|b| b.contains_player_guild));
                    }
                    Err(_) => response.warning = Some(BattleListWarning::Partial),
                }
            }
        } else if scope == BattleScope::Zvz {
            // Sample sparse recent pages for party-size candidates. The strict
            // regional threshold is applied once, after joining the charts.
            rows.retain(|b| b.total_players >= PARTY_SIZE);
            for _ in 1..MAX_ZVZ_PAGES {
                let Some(offset) = response.next_page.and_then(|p| p.recent_offset) else { break };
                if rows.iter().filter(|b| b.total_players >= ZVZ_MIN_PLAYERS).count() >= ZVZ_MIN_MATCHES {
                    break;
                }
                match fetch(recent_battles_url(server, None, offset)).await {
                    Ok(next) => {
                        response.track_recent(offset, next.len());
                        rows.extend(next.into_iter().filter(|b| b.total_players >= PARTY_SIZE));
                    }
                    Err(_) => {
                        response.warning = Some(BattleListWarning::Partial);
                        break;
                    }
                }
            }
        }
        response.feed_head = head;
        response.delayed_since = head.filter(|t| confirmed && now - *t > FEED_DELAY);
        rows = unique_battles(rows);
        if scope != BattleScope::Zvz { rows.truncate(PAGE_SIZE); }
        if let Some(mut saved) = self.read_list_cache(&key, true) {
            let previous = saved.battles.first().and_then(battle_time);
            // Never replace a newer snapshot with an older edge response.
            if previous > rows.first().and_then(battle_time)
                && (scope != BattleScope::Zvz || !rows.is_empty() || empty_feed || response.warning.is_some())
            {
                saved.warning = Some(BattleListWarning::Saved);
                saved.delayed_since = None;
                return Ok(saved);
            }
        }
        if empty_feed {
            response.warning = Some(BattleListWarning::Empty);
            return Ok(response);
        }
        response.battles = rows;
        self.write_list_cache(key, response.clone());
        Ok(response)
    }

    async fn fetch_raw_battle_list(
        &self,
        url: &str,
        player_guild_id: Option<&str>,
        force_refresh: bool,
    ) -> Result<Vec<BattleSummaryItem>, String> {
        self.polite_wait().await.map_err(|_| "Muchas consultas seguidas. Espera unos segundos.")?;
        let mut request = self.http.get(url);
        if force_refresh {
            request = request.header(reqwest::header::CACHE_CONTROL, "no-cache");
        }
        let resp = request.send()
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

        let bytes = super::http::json_bytes(resp, 32 * 1024 * 1024).await?;
        let body = std::str::from_utf8(&bytes).map_err(|_| "No se pudo leer la respuesta de batallas.")?;

        parse_battles_list_json(body, player_guild_id)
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

        let bytes = super::http::json_bytes(resp, 32 * 1024 * 1024).await?;
        let body = std::str::from_utf8(&bytes).map_err(|_| "No se pudo leer el detalle de la batalla.")?;

        let detail = parse_battle_detail_json(body, server)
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
        let response = self.http.get(url).send().await.map_err(|_| "No se pudo consultar la baja.")?;
        if response.status() == StatusCode::TOO_MANY_REQUESTS {
            self.record_rate_limit();
            return Err("Muchas consultas seguidas. Espera unos segundos.".into());
        }
        let data = super::http::json_bytes(response, 2 * 1024 * 1024).await?;
        let event: Value = serde_json::from_slice(&data).map_err(|_| "No se pudo leer la baja.")?;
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

        let bytes = super::http::json_bytes(resp, 32 * 1024 * 1024).await?;
        let body = std::str::from_utf8(&bytes).map_err(|_| "No se pudieron leer las bajas de la batalla.")?;

        let kills = parse_battle_notable_kills_json(body)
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

fn next_offset(offset: usize, received: usize) -> Option<usize> {
    if received < PAGE_SIZE { return None; }
    offset.checked_add(PAGE_SIZE)
}

fn newest(rows: &[BattleSummaryItem]) -> Option<DateTime<Utc>> {
    rows.iter().filter_map(battle_time).max()
}

fn fresh_battle(battle: &BattleSummaryItem, now: DateTime<Utc>) -> bool {
    battle_time(battle).is_some_and(|time| now - time <= ZVZ_MAX_AGE)
}

fn unique_battles(mut rows: Vec<BattleSummaryItem>) -> Vec<BattleSummaryItem> {
    // At equal timestamps prefer the complete snapshot. Preserve the guild
    // marker if one of the feeds omitted the guild list.
    rows.sort_by_cached_key(|row| std::cmp::Reverse((
        battle_time(row), row.total_players, row.total_fame, row.total_kills,
    )));
    let mut by_id = HashMap::new();
    for row in rows {
        by_id.entry(row.id)
            .and_modify(|b: &mut BattleSummaryItem| b.contains_player_guild |= row.contains_player_guild)
            .or_insert(row);
    }
    let mut rows: Vec<_> = by_id.into_values().collect();
    sort_battles(&mut rows);
    rows
}

fn combine_zvz(
    server: AlbionServer,
    now: DateTime<Utc>,
    cursor: BattlePage,
    recent: Result<BattleListResponse, String>,
    fame: Result<BattleListResponse, String>,
    guild: Vec<BattleSummaryItem>,
) -> Result<BattleListResponse, String> {
    let empty = || BattleListResponse::empty(server, BattleScope::Zvz);
    let mut result = empty();
    let mut partial = recent.is_err() || fame.is_err();
    let (recent, fame) = match (recent, fame) {
        (Err(error), Err(_)) if guild.is_empty() => return Err(error),
        (recent, fame) => (recent.unwrap_or_else(|_| empty()), fame.unwrap_or_else(|_| empty())),
    };
    result.cached = recent.cached && fame.cached;
    partial |= [recent.warning, fame.warning].into_iter().any(|w| {
        matches!(w, Some(BattleListWarning::Partial | BattleListWarning::Saved))
    });
    let head = [recent.feed_head, newest(&recent.battles), newest(&fame.battles), newest(&guild)]
        .into_iter().flatten().max();
    let fresh = cursor.fresh || head.is_some_and(|time| now - time <= ZVZ_MAX_AGE);
    result.delayed_since = recent.delayed_since.filter(|time| Some(*time) == head);
    let mut rows = recent.battles;
    rows.extend(fame.battles);
    rows.extend(guild);
    let empty_feed = rows.is_empty() && head.is_none();
    if fresh {
        rows.retain(|b| fresh_battle(b, now));
    }
    let mut rows = unique_battles(rows);
    let strict = cursor.strict ||
        rows.iter().filter(|b| b.total_players >= ZVZ_MIN_PLAYERS).count() >= ZVZ_MIN_MATCHES;
    let floor = if strict { ZVZ_MIN_PLAYERS } else { ZVZ_QUIET_MIN };
    rows.retain(|b| b.total_players >= floor);
    result.battles = rows;
    let recent_offset = recent.next_page.and_then(|p| p.recent_offset);
    let fame_offset = fame.next_page.and_then(|p| p.fame_offset);
    if recent_offset.is_some() || fame_offset.is_some() {
        result.next_page = Some(BattlePage {
            recent_offset,
            fame_offset,
            weekly: fame.next_page.is_some_and(|p| p.weekly),
            strict,
            fresh,
        });
    }
    result.warning = if partial {
        Some(BattleListWarning::Partial)
    } else if empty_feed {
        Some(BattleListWarning::Empty)
    } else {
        None
    };
    Ok(result)
}

fn fame_battles_url(server: AlbionServer, offset: usize, weekly: bool) -> String {
    let base = server.killboard_base_url();
    let range = if weekly { "week" } else { "day" };
    format!("{base}/battles?range={range}&limit={PAGE_SIZE}&offset={offset}&sort=totalFame")
}

pub(super) fn recent_battles_url(server: AlbionServer, guild: Option<&str>, offset: usize) -> String {
    battles_url(server, guild, offset, "day")
}

fn battles_url(server: AlbionServer, guild: Option<&str>, offset: usize, range: &str) -> String {
    let base = server.killboard_base_url();
    let mut url = format!("{base}/battles?range={range}&limit={PAGE_SIZE}&offset={offset}&sort=recent");
    if let Some(id) = guild {
        url.push_str("&guildId=");
        url.push_str(&encode_query_component(id));
    }
    url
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
    val_i64(obj, keys).clamp(0, i64::from(u32::MAX)) as u32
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

fn battle_time(battle: &BattleSummaryItem) -> Option<DateTime<Utc>> {
    [&battle.end_time, &battle.start_time].iter().find_map(|raw| {
        let time = raw.trim();
        if time.is_empty() || time.starts_with("0001") { return None; }
        DateTime::parse_from_rfc3339(time)
            .or_else(|_| DateTime::parse_from_rfc3339(&format!("{time}Z")))
            .ok().map(|t| t.to_utc())
    })
}

fn sort_battles(list: &mut [BattleSummaryItem]) {
    list.sort_by_cached_key(|battle| std::cmp::Reverse((battle_time(battle), battle.id)));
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

// Both API payloads use this rank for each alliance representative and
// for the opposing sides. The guild table has its own user-selected order.
fn headline_rank(
    players: usize, kills: u32, kill_fame: i64, name: &str,
) -> (Reverse<usize>, Reverse<u32>, Reverse<i64>, &str) {
    (Reverse(players), Reverse(kills), Reverse(kill_fame), name)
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

fn force_stats(key: String, row: &serde_json::Map<String, Value>) -> Option<BattleGuildStat> {
    let count = ["players", "Players", "count", "Count", "playerCount", "PlayerCount",
        "totalPlayers", "TotalPlayers"].into_iter().map(|field| match row.get(field) {
            Some(Value::Array(entries)) => entries.len(),
            Some(Value::Object(entries)) => entries.len(),
            _ => val_u32(row, &[field]) as usize,
        }).max().unwrap_or_default();
    Some(BattleGuildStat {
        guild_id: val_opt_str(row, &["id", "Id"]).unwrap_or(key),
        guild_name: val_opt_str(row, &["name", "Name", "guildName", "GuildName"])?,
        alliance_id: val_opt_str(row, &["allianceId", "AllianceId"]),
        alliance_name: val_opt_str(row, &["alliance", "Alliance", "allianceName", "AllianceName"]),
        players: count,
        kills: val_u32(row, &["kills", "Kills"]),
        deaths: val_u32(row, &["deaths", "Deaths"]),
        kill_fame: val_i64(row, &["killFame", "KillFame"]).max(0),
        kd_ratio: 0.0,
    })
}

// Composite side dominance score (60% players, 25% kills, 15% kill fame)
// using exact integer math so inflated low-impact alliances never bury a
// clearly dominant guild, while tiny bomb squads cannot displace real zergs.
fn side_dominance_score(
    players: usize,
    kills: u32,
    kill_fame: i64,
    max_players: usize,
    max_kills: u32,
    max_fame: i64,
) -> u128 {
    const SCALE: u128 = 1_000_000;
    let p = (players as u128)
        .saturating_mul(SCALE)
        .checked_div(max_players.max(1) as u128)
        .unwrap_or(0);
    let k = (u128::from(kills))
        .saturating_mul(SCALE)
        .checked_div(u128::from(max_kills.max(1)))
        .unwrap_or(0);
    let f = (kill_fame.max(0) as u128)
        .saturating_mul(SCALE)
        .checked_div(max_fame.max(1) as u128)
        .unwrap_or(0);
    p.saturating_mul(60)
        .saturating_add(k.saturating_mul(25))
        .saturating_add(f.saturating_mul(15))
}

fn ranked_forces(
    guilds: &[BattleGuildStat],
    alliances: &[BattleGuildStat],
) -> Vec<BattleSideSummary> {
    struct SideAcc<'a> {
        primary: &'a BattleGuildStat,
        guilds_count: usize,
        players: usize,
        kills: u32,
        deaths: u32,
        kill_fame: i64,
    }

    let mut side_map: HashMap<String, SideAcc> = HashMap::new();
    for g in guilds {
        let side_key = match &g.alliance_name {
            Some(ally) if !ally.is_empty() => format!("ally:{}", ally.to_ascii_lowercase()),
            _ => format!("guild:{}", g.guild_id.to_ascii_lowercase()),
        };
        let acc = side_map.entry(side_key).or_insert(SideAcc {
            primary: g,
            guilds_count: 0,
            players: 0,
            kills: 0,
            deaths: 0,
            kill_fame: 0,
        });
        acc.guilds_count += 1;
        acc.players = acc.players.saturating_add(g.players);
        acc.kills = acc.kills.saturating_add(g.kills);
        acc.deaths = acc.deaths.saturating_add(g.deaths);
        acc.kill_fame = acc.kill_fame.saturating_add(g.kill_fame);
        let current = acc.primary;
        if headline_rank(g.players, g.kills, g.kill_fame, &g.guild_name)
            < headline_rank(current.players, current.kills, current.kill_fame, &current.guild_name)
        {
            acc.primary = g;
        }
    }

    // A summary may include more participants than its partial guild breakdown.
    // Keep the strongest named guild as representative and never add totals twice.
    for alliance in alliances {
        let key = format!("ally:{}", alliance.guild_name.to_ascii_lowercase());
        if alliance.players == 0 && !side_map.contains_key(&key) {
            continue;
        }
        let acc = side_map.entry(key).or_insert(SideAcc {
            primary: alliance,
            guilds_count: 0,
            players: 0,
            kills: 0,
            deaths: 0,
            kill_fame: 0,
        });
        acc.players = acc.players.max(alliance.players);
        acc.kills = acc.kills.max(alliance.kills);
        acc.deaths = acc.deaths.max(alliance.deaths);
        acc.kill_fame = acc.kill_fame.max(alliance.kill_fame);
    }

    let mut sides: Vec<BattleSideSummary> = side_map
        .into_values()
        .map(|acc| {
            let mut summary = BattleSideSummary {
                label: String::new(),
                alliance_name: acc.primary.alliance_name.clone(),
                primary_guild_name: acc.primary.guild_name.clone(),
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

    let max_players = sides.iter().map(|s| s.players).max().unwrap_or(1).max(1);
    let max_kills = sides.iter().map(|s| s.kills).max().unwrap_or(1).max(1);
    let max_fame = sides.iter().map(|s| s.kill_fame).max().unwrap_or(1).max(1);

    sides.sort_by(|a, b| {
        let score_a = side_dominance_score(
            a.players,
            a.kills,
            a.kill_fame,
            max_players,
            max_kills,
            max_fame,
        );
        let score_b = side_dominance_score(
            b.players,
            b.kills,
            b.kill_fame,
            max_players,
            max_kills,
            max_fame,
        );
        score_b
            .cmp(&score_a)
            .then_with(|| {
                headline_rank(a.players, a.kills, a.kill_fame, &a.primary_guild_name)
                    .cmp(&headline_rank(b.players, b.kills, b.kill_fame, &b.primary_guild_name))
            })
            .then_with(|| a.label.cmp(&b.label))
    });

    sides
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

    let mut alliances = Vec::new();
    let mut alliance_names = HashMap::new();
    for (key, row) in collect_object_entries(obj.get("alliances").or_else(|| obj.get("Alliances"))) {
        if let Some(mut alliance) = force_stats(key, row) {
            alliance_names.insert(
                alliance.guild_id.to_ascii_lowercase(),
                alliance.guild_name.clone(),
            );
            alliance.alliance_name = Some(alliance.guild_name.clone());
            alliances.push(alliance);
        }
    }

    let mut guilds = Vec::new();
    let mut by_id = HashMap::new();
    let mut by_name = HashMap::new();
    for (key, row) in collect_object_entries(obj.get("guilds").or_else(|| obj.get("Guilds"))) {
        if let Some(mut guild) = force_stats(key, row) {
            if let Some(aid) = guild.alliance_id.as_ref() {
                let aid_key = aid.to_ascii_lowercase();
                if let Some(name) = alliance_names.get(&aid_key) {
                    guild.alliance_name = Some(name.clone());
                } else if let Some(ref name) = guild.alliance_name {
                    alliance_names.insert(aid_key, name.clone());
                }
            }
            by_id.insert(guild.guild_id.to_ascii_lowercase(), guilds.len());
            by_name.insert(guild.guild_name.to_ascii_lowercase(), guilds.len());
            guilds.push(guild);
        }
    }

    // Reconcile each participant once, even when some rows only carry the guild name.
    // Keep roster totals separate so a partial roster cannot shrink a reported force.
    let raw_players = collect_object_entries(obj.get("players").or_else(|| obj.get("Players")));
    let mut players = Vec::with_capacity(raw_players.len());
    let mut roster = vec![(0usize, 0u32, 0u32, 0i64); guilds.len()];
    for (key, row) in raw_players {
        let guild_id = val_opt_str(row, &["guildId", "GuildId"]);
        let guild_name = val_opt_str(row, &["guildName", "GuildName"]);
        let alliance_id = val_opt_str(row, &["allianceId", "AllianceId"]);
        let alliance_name = alliance_id
            .as_ref()
            .and_then(|id| alliance_names.get(&id.to_ascii_lowercase()))
            .cloned()
            .or_else(|| val_opt_str(row, &["allianceName", "AllianceName", "alliance", "Alliance"]));
        let kills = val_u32(row, &["kills", "Kills"]);
        let deaths = val_u32(row, &["deaths", "Deaths"]);
        let kill_fame = val_i64(row, &["killFame", "KillFame"]).max(0);
        let mut index = guild_id
            .as_ref()
            .and_then(|id| by_id.get(&id.to_ascii_lowercase()))
            .copied();
        if let Some(name) = &guild_name {
            let normalized = name.to_ascii_lowercase();
            index = Some(index.or_else(|| by_name.get(&normalized).copied()).unwrap_or_else(|| {
                let i = guilds.len();
                by_name.insert(normalized, i);
                guilds.push(BattleGuildStat {
                    guild_id: guild_id.clone().unwrap_or_else(|| name.clone()),
                    guild_name: name.clone(),
                    alliance_id: alliance_id.clone(),
                    alliance_name: alliance_name.clone(),
                    players: 0, kills: 0, deaths: 0, kill_fame: 0, kd_ratio: 0.0,
                });
                roster.push((0, 0, 0, 0));
                i
            }));
        }
        if let Some(i) = index {
            if let Some(id) = &guild_id {
                by_id.insert(id.to_ascii_lowercase(), i);
            }
            if guilds[i].alliance_name.is_none() {
                guilds[i].alliance_name.clone_from(&alliance_name);
            }
            let stats = &mut roster[i];
            stats.0 += 1;
            stats.1 = stats.1.saturating_add(kills);
            stats.2 = stats.2.saturating_add(deaths);
            stats.3 = stats.3.saturating_add(kill_fame);
        }
        if let Some(name) = val_opt_str(row, &["name", "Name"]) {
            players.push(BattlePlayerMvp {
                id: val_opt_str(row, &["id", "Id"]).unwrap_or(key),
                name, guild_id, guild_name, alliance_name, kills, deaths, kill_fame,
            });
        }
    }
    let contains_player_guild = player_guild_id.is_some_and(|id| {
        !id.is_empty()
            && (by_id.contains_key(&id.to_ascii_lowercase())
                || players
                    .iter()
                    .any(|p| p.guild_id.as_deref().is_some_and(|gid| gid.eq_ignore_ascii_case(id))))
    });
    let mut alliance_set = BTreeMap::new();
    for name in alliance_names.into_values() {
        alliance_set.insert(name.to_ascii_lowercase(), name);
    }
    for (g, (count, kills, deaths, fame)) in guilds.iter_mut().zip(roster) {
        g.players = g.players.max(count);
        if g.kills == 0 { g.kills = kills; }
        if g.deaths == 0 { g.deaths = deaths; }
        if g.kill_fame == 0 { g.kill_fame = fame; }
        g.kd_ratio = (f64::from(g.kills) / f64::from(g.deaths.max(1)) * 100.0).round() / 100.0;
        if let Some(name) = &g.alliance_name {
            alliance_set.insert(name.to_ascii_lowercase(), name.clone());
        }
    }
    guilds.sort_by_key(|g| Reverse((g.kill_fame, g.players, g.kills)));
    let sides = ranked_forces(&guilds, &alliances);
    let total_players = sides.iter().map(|s| s.players).fold(0usize, usize::saturating_add)
        .max(players.len())
        .max(val_u32(obj, &["playerCount", "PlayerCount", "totalPlayers", "TotalPlayers"]) as usize);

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
        return Err(serde::de::Error::custom("Lista de batallas incompleta"));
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

    if !arr.is_empty() && out.is_empty() {
        return Err(serde::de::Error::custom("Lista de batallas sin registros válidos"));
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
        weapons: collect_object_entries(obj.get("players").or_else(|| obj.get("Players")))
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

    #[test]
    fn sorts_by_completion_in_utc_and_falls_back_to_start() {
        let mut rows = parse_battles_list_json(r#"[
            {"id":1,"totalFame":30,"endTime":"2026-03-15T17:00:00+02:00"},
            {"id":2,"totalFame":10,"startTime":"2026-03-15T10:00:00Z","endTime":"2026-03-15T16:00:00Z"},
            {"id":3,"totalFame":20,"startTime":"2026-03-15T15:40:00","endTime":"0001-01-01T00:00:00Z"},
            {"id":4,"endTime":"unknown"}
        ]"#, None).unwrap();
        sort_battles(&mut rows);
        assert_eq!(rows.iter().map(|b| b.id).collect::<Vec<_>>(), [2,3,1,4]);
    }

    #[test]
    fn regional_feed_uses_recent_and_encodes_opaque_ids() {
        for (server, suffix) in [
            (AlbionServer::Americas, ""), (AlbionServer::Europe, "-ams"),
            (AlbionServer::Asia, "-sgp"),
        ] {
            let url = recent_battles_url(server, Some("A/B+&C="), 50);
            assert_eq!(url, format!("https://gameinfo{suffix}.albiononline.com/api/gameinfo/battles?range=day&limit=50&offset=50&sort=recent&guildId=A%2FB%2B%26C%3D"));
            assert!(!recent_battles_url(server, None, 0).contains("guildId"));
        }
    }

    fn clock() -> DateTime<Utc> {
        "2026-12-30T06:25:00Z".parse().unwrap()
    }

    fn feed() -> Vec<BattleSummaryItem> {
        parse_battles_list_json(r#"[
            {"id":1,"playerCount":250,"totalFame":9999,"endTime":"2026-12-27T23:50:00Z"},
            {"id":2,"playerCount":20,"endTime":"2026-12-30T06:18:49.300079500Z"},
            {"id":3,"playerCount":19,"endTime":"2026-12-30T06:20:49Z"}
        ]"#, None).unwrap()
    }

    #[tokio::test]
    async fn manual_refresh_bypasses_warm_cache_and_keeps_saved_rows_on_failure() {
        let client = BattlesClient::new();
        let key = (AlbionServer::Europe, BattleScope::Zvz, String::new());
        let mut calls = 0;
        let mut fetch = |_| {
            calls += 1;
            let mut rows = feed();
            if calls <= 2 { rows.truncate(1); }
            std::future::ready(Ok(rows))
        };
        let old = client.load_list(key.clone(), false, clock(), &mut fetch).await.unwrap();
        assert_eq!(old.delayed_since, battle_time(&feed()[0]));
        let cached = client.load_list(key.clone(), false, clock(), &mut fetch).await.unwrap();
        assert!(cached.cached);
        assert_eq!(cached.delayed_since, old.delayed_since);
        let fresh = client.load_list(key.clone(), true, clock(), &mut fetch).await.unwrap();
        assert_eq!(calls, 3);
        assert!(!fresh.cached);
        assert_eq!(fresh.delayed_since, None);
        assert_eq!(fresh.battles.iter().map(|b| b.id).collect::<Vec<_>>(), [2, 1]);
        for failure in [Ok(vec![]), Err("offline".to_owned())] {
            let saved = client.load_list(key.clone(), true, clock(), |_| std::future::ready(failure.clone())).await.unwrap();
            assert!(saved.cached);
            assert_eq!(saved.battles, fresh.battles);
            assert_eq!(saved.warning, Some(BattleListWarning::Saved));
            assert_eq!(saved.delayed_since, None);
        }
        client.list_cache.lock().unwrap().get_mut(&key).unwrap().fetched_at -= LIST_CACHE_TTL;
        assert!(client.read_list_cache(&key, false).is_none());
    }

    #[tokio::test]
    async fn stale_edge_is_rechecked_before_warning_and_never_replaces_newer_data() {
        let client = BattlesClient::new();
        let key = (AlbionServer::Europe, BattleScope::Recent, String::new());
        let latest = client.load_list(key.clone(), true, clock(), |url: String| async move {
            Ok(if url.contains("range=day") { vec![feed()[0].clone()] } else { feed() })
        }).await.unwrap();
        assert_eq!(latest.delayed_since, None);
        assert_eq!(latest.battles[0].id, 3);
        let older = client.load_list(key, true, clock(), |_| async { Ok(vec![feed()[0].clone()]) }).await.unwrap();
        assert_eq!(older.battles, latest.battles);
        assert_eq!(older.warning, Some(BattleListWarning::Saved));
    }

    #[tokio::test]
    async fn empty_and_quiet_scopes_are_not_mistaken_for_regional_delay() {
        let client = BattlesClient::new();
        let key = (AlbionServer::Asia, BattleScope::Recent, String::new());
        let empty = client.load_list(key, false, clock(), |_| async { Ok(vec![]) }).await.unwrap();
        assert_eq!(empty.warning, Some(BattleListWarning::Empty));
        assert_eq!(empty.delayed_since, None);
        let key = (AlbionServer::Asia, BattleScope::Guild, "g".to_owned());
        let mut old = feed()[0].clone();
        old.contains_player_guild = true;
        let quiet = client.load_list(key.clone(), true, clock(), |url: String| {
            std::future::ready(Ok(if url.contains("guildId=g") { vec![old.clone()] } else { feed() }))
        }).await.unwrap();
        assert_eq!(quiet.battles.len(), 1);
        assert_eq!(quiet.delayed_since, None);
        let delayed = client.load_list(key, true, clock(), |_| std::future::ready(Ok(vec![old.clone()]))).await.unwrap();
        assert_eq!(delayed.delayed_since, battle_time(&old));
        let key = (AlbionServer::Asia, BattleScope::Zvz, String::new());
        let small = client.load_list(key, false, clock(), |_| async { Ok(vec![feed()[2].clone()]) }).await.unwrap();
        assert!(small.battles.is_empty());
        assert_eq!((small.warning, small.delayed_since), (None, None));
    }

    #[tokio::test]
    async fn zvz_paging_is_bounded_and_reports_partial_results() {
        let client = BattlesClient::new();
        let key = (AlbionServer::Americas, BattleScope::Zvz, String::new());
        let mut offsets = Vec::new();
        let page = client.load_list(key, true, clock(), |url: String| {
            offsets.push(url);
            if offsets.len() == 3 { return std::future::ready(Err("429".into())); }
            let mut rows = vec![feed()[2].clone(); PAGE_SIZE];
            rows[0] = feed()[1].clone();
            std::future::ready(Ok(rows))
        }).await.unwrap();
        assert_eq!(page.warning, Some(BattleListWarning::Partial));
        assert_eq!(page.battles.len(), 1);
        assert!(offsets[2].contains("offset=100"));
    }

    fn cta(id: i64, size: usize, hours: i64) -> BattleSummaryItem {
        let mut row = feed()[1].clone();
        row.id = id;
        row.total_players = size;
        row.end_time = (clock() - chrono::Duration::hours(hours)).to_rfc3339();
        row
    }

    #[tokio::test]
    async fn zvz_joins_the_two_sources_and_deduplicates_before_counting() {
        let client = BattlesClient::new();
        let key = (AlbionServer::Europe, BattleScope::Zvz, String::new());
        let barrier = tokio::sync::Barrier::new(2);
        let barrier = &barrier;
        let page = client.load_zvz(&key, false, None, clock(), |url| async move {
            let fame = url.contains("sort=totalFame");
            assert!(url.contains("range=day"));
            assert!(fame || url.contains("sort=recent"));
            barrier.wait().await;
            Ok(if fame {
                vec![cta(1, 500, 12), cta(2, 150, 8), cta(3, 70, 5), cta(4, 50, 2)]
            } else {
                let mut duplicate = cta(1, 100, 12);
                duplicate.contains_player_guild = true;
                vec![cta(5, 37, 0), duplicate, cta(6, 21, 0)]
            })
        }).await.unwrap();
        assert_eq!(page.warning, None);
        assert_eq!(page.battles.iter().map(|b| b.id).collect::<Vec<_>>(), [5, 4, 3, 2, 1]);
        let large = page.battles.last().unwrap();
        assert_eq!(large.total_players, 500);
        assert!(large.contains_player_guild);
        assert!(page.next_page.is_none());
    }

    #[tokio::test]
    async fn zvz_recovers_a_stale_day_chart_and_filters_old_snapshots_before_ranking() {
        let client = BattlesClient::new();
        let key = (AlbionServer::Europe, BattleScope::Zvz, "g".to_owned());
        let mut guild = BattleListResponse::empty(key.0, BattleScope::Guild);
        guild.battles = vec![cta(500, 500, 10), cta(800, 800, 80)];
        client.write_list_cache((key.0, BattleScope::Guild, key.2.clone()), guild);
        let page = client.load_zvz(&key, true, None, clock(), |url| async move {
            if url.contains("sort=recent") {
                return Ok(vec![cta(1, 49, 0), cta(2, 50, 1), cta(3, 30, 0)]);
            }
            if url.contains("range=week") {
                return Ok(vec![cta(4, 100, 9), cta(5, 250, 11), cta(6, 150, 42), cta(7, 700, 43)]);
            }
            Ok(vec![cta(8, 999, 55)])
        }).await.unwrap();
        assert_eq!(page.battles.iter().map(|b| b.id).collect::<Vec<_>>(), [2, 4, 500, 5, 6]);
        assert!(page.battles.iter().all(|b| b.total_players >= 50));
        assert_eq!(page.delayed_since, None);
    }

    #[tokio::test]
    async fn zvz_keeps_either_successful_source_and_only_falls_back_to_thirty() {
        let key = (AlbionServer::Americas, BattleScope::Zvz, String::new());
        for fail_fame in [true, false] {
            let client = BattlesClient::new();
            let page = client.load_zvz(&key, true, None, clock(), |url| async move {
                if url.contains("sort=totalFame") == fail_fame {
                    Err(if fail_fame { "429" } else { "timeout" }.into())
                } else {
                    Ok(vec![cta(1, 29, 0), cta(2, 30, 1), cta(3, 295, 9), cta(4, 500, 68)])
                }
            }).await.unwrap();
            assert_eq!(page.warning, Some(BattleListWarning::Partial));
            assert_eq!(page.battles.iter().map(|b| b.id).collect::<Vec<_>>(), [2, 3]);
        }
        let empty = BattlesClient::new().load_zvz(&key, true, None, clock(),
            |_| async { Err("offline".into()) }).await;
        assert!(empty.is_err());
    }

    #[tokio::test]
    async fn zvz_continues_each_source_at_its_own_offset_without_relaxing_the_floor() {
        let client = BattlesClient::new();
        let key = (AlbionServer::Asia, BattleScope::Zvz, String::new());
        let page = client.load_zvz(&key, false, None, clock(), |url| async move {
            if url.contains("sort=recent") {
                return Ok(vec![cta(42, 29, 0); PAGE_SIZE]);
            }
            if url.contains("range=day") {
                return Ok(vec![cta(10, 300, 58)]);
            }
            Ok((0..50).map(|id| cta(id + 100, 170, 12)).collect())
        }).await.unwrap();
        let cursor = page.next_page.unwrap();
        assert_eq!(cursor.recent_offset, Some(150));
        assert_eq!(cursor.fame_offset, Some(50));
        assert!(cursor.weekly && cursor.strict && cursor.fresh);
        let next = client.load_zvz(&key, false, Some(cursor), clock(), |url| async move {
            if url.contains("sort=recent") {
                assert!(url.contains("offset=150"));
                return Ok(vec![cta(99, 32, 2)]);
            }
            assert!(url.contains("range=week") && url.contains("offset=50"));
            Ok(vec![cta(200, 201, 15), cta(201, 400, 62)])
        }).await.unwrap();
        assert_eq!(next.battles.iter().map(|b| b.id).collect::<Vec<_>>(), [200]);
        assert_eq!(next.next_page, None);
        assert_eq!(next_offset(usize::MAX, PAGE_SIZE), None);
    }

    #[tokio::test]
    #[ignore = "live GameInfo smoke test, requires internet"]
    async fn live_recent_battles_and_guild_filters() {
        let client = BattlesClient::new();
        for server in [AlbionServer::Americas, AlbionServer::Europe, AlbionServer::Asia] {
            let rows = client.fetch_battles(server, "recent", None, None, true).await.unwrap().battles;
            let latest = battle_time(&rows[0]).unwrap();
            assert!(rows.windows(2).all(|pair| battle_time(&pair[0]) >= battle_time(&pair[1])));
            let detail = client.fetch_battle_detail(server, rows[0].id).await.unwrap();
            assert_eq!(detail.total_players, rows[0].total_players);
            if let Some(guild) = detail.guilds.first() {
                let guild_rows = client.fetch_battles(server, "guild", Some(&guild.guild_id), None, true).await.unwrap().battles;
                assert!(!guild_rows.is_empty() && guild_rows.iter().all(|b| b.contains_player_guild));
            }
            let zvz = client.fetch_battles(server, "zvz", None, None, true).await.unwrap();
            assert!(zvz.battles.iter().all(|b| b.total_players >= ZVZ_MIN_PLAYERS));
            eprintln!("{server:?} latest {latest}, {} battles, {} ZvZ", rows.len(), zvz.battles.len());
        }
    }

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
    fn sidebar_and_detail_use_the_same_headline_for_tied_guilds() {
        let raw = r#"{"id":28,"players":[{"name":"P","guildId":"b"}],"guilds":{
            "a":{"name":"VATOS LOCOS","players":28,"kills":9,"killFame":2690000},
            "b":{"name":"EL WEBO MIO","players":28,"kills":18,"killFame":6490000}
        }}"#;
        for battle in [raw.to_string(), raw.replace("2690000", "9990000")] {
            let list = parse_battles_list_json(&format!("[{battle}]"), None).unwrap();
            let detail = parse_battle_detail_json(&battle, AlbionServer::Americas).unwrap();
            assert_eq!(list[0].matchup_label, "EL WEBO MIO vs VATOS LOCOS");
            assert_eq!(detail.side_a.as_ref().unwrap().primary_guild_name, "EL WEBO MIO");
            assert_eq!(list[0].side_a, detail.side_a);
            assert_eq!(list[0].side_b, detail.side_b);
        }
    }

    #[test]
    fn dominant_alliance_survives_partial_guild_and_player_maps() {
        let raw = r#"{"id":190,"alliances":{"m":{"name":"MUDOS","players":281}},
            "guilds":{
                "f":{"name":"Fores","allianceId":"m","playerCount":190,"kills":282,"killFame":172900000},
                "c":{"name":"Commotion","alliance":"MUDOS","players":52},
                "i":{"name":"iFures","players":54,"killFame":14000000},
                "s":{"name":"Smogg","players":22}
            },
            "players":[{"name":"P","guildId":"f"},{"name":"Q","guildName":"Fores"}]
        }"#;
        let mut battle: Value = serde_json::from_str(raw).unwrap();
        for n in 0..39 {
            battle["players"].as_array_mut().unwrap().push(serde_json::json!({
                "name":format!("D{n}"), "guildName":"Dondfaib", "allianceId":"m"
            }));
        }
        let list = parse_battles_list_json(&format!("[{battle}]"), None).unwrap();
        let detail = parse_battle_detail_json(&battle.to_string(), AlbionServer::Americas).unwrap();
        assert_eq!(list[0].matchup_label, "[MUDOS] Fores vs iFures");
        assert_eq!(list[0].side_a, detail.side_a);
        assert_eq!(list[0].side_b, detail.side_b);
        let first = detail.side_a.unwrap();
        assert_eq!((first.guilds_count, first.players, first.kills, first.kill_fame), (3, 281, 282, 172_900_000));
        assert_eq!(detail.guilds[0].players, 190);
        assert_eq!(detail.total_players, 357);
    }

    #[test]
    fn mudos_representative_matches_on_feed_and_detail() {
        let raw = r#"{"id":28,"guilds":{
            "a":{"name":"VATOS LOCOS","alliance":"MUDOS","players":28,"kills":9,"killFame":2690000},
            "b":{"name":"EL WEBO MIO","alliance":"MUDOS","players":28,"kills":18,"killFame":4490000}
        }}"#;
        let list = parse_battles_list_json(&format!("[{raw}]"), None).unwrap();
        let detail = parse_battle_detail_json(raw, AlbionServer::Americas).unwrap();
        assert_eq!(detail.matchup_label, "[MUDOS] EL WEBO MIO");
        assert_eq!(list[0].side_a, detail.side_a);
    }

    #[test]
    fn alliance_headline_prioritizes_players_then_kills_then_fame_then_name() {
        let raw = r#"{"id":29,"guilds":{
            "a":{"name":"Small","alliance":"A","players":27,"kills":50,"killFame":900},
            "b":{"name":"Rich","alliance":"A","players":28,"kills":7,"killFame":800},
            "c":{"name":"Low fame","alliance":"A","players":28,"kills":18,"killFame":100},
            "d":{"name":"Zulu","alliance":"A","players":28,"kills":18,"killFame":500},
            "e":{"name":"Alpha","alliance":"A","players":28,"kills":18,"killFame":500}
        }}"#;
        let detail = parse_battle_detail_json(raw, AlbionServer::Americas).unwrap();
        assert_eq!(detail.matchup_label, "[A] Alpha");
    }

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

    #[test]
    fn real_battle_1_never_omits_number_one_guild_bloody_things_behind_daemon() {
        // Real Battle 1 (solo): Bloody Things leads in every metric (39p, 52k, 24.29M)
        // over Catadores de Toto (32p, 50k, 21.69M) and DAEMON (26p, 11k, 7.17M).
        let solo_raw = r#"{
            "id": 9101,
            "guilds": {
                "bt": { "name": "Bloody Things", "players": 39, "kills": 52, "deaths": 18, "killFame": 24290000 },
                "ct": { "name": "Catadores de Toto", "players": 32, "kills": 50, "deaths": 22, "killFame": 21690000 },
                "dm": { "name": "DAEMON", "players": 26, "kills": 11, "deaths": 31, "killFame": 7170000 }
            }
        }"#;
        let list = parse_battles_list_json(&format!("[{solo_raw}]"), None).unwrap();
        let detail = parse_battle_detail_json(solo_raw, AlbionServer::Americas).unwrap();
        assert_eq!(list[0].matchup_label, "Bloody Things vs Catadores de Toto");
        assert_eq!(detail.matchup_label, list[0].matchup_label);
        assert_eq!(detail.side_a.as_ref().unwrap().primary_guild_name, "Bloody Things");
        assert_eq!(detail.side_b.as_ref().unwrap().primary_guild_name, "Catadores de Toto");

        // Real Battle 1 (alliance headcount inflation): even when Catadores and DAEMON sit
        // inside multi-guild alliances whose raw headcount exceeds 39 players, Bloody Things
        // (39p, 52k, 24.29M) must still beat DAEMON's low-impact alliance (42p, 14k, 7.8M).
        let allied_raw = r#"{
            "id": 9102,
            "alliances": {
                "a1": { "name": "TOTO", "players": 44, "kills": 54, "killFame": 22500000 },
                "a2": { "name": "DMN", "players": 42, "kills": 14, "killFame": 7800000 }
            },
            "guilds": {
                "bt": { "name": "Bloody Things", "players": 39, "kills": 52, "deaths": 18, "killFame": 24290000 },
                "ct": { "name": "Catadores de Toto", "allianceId": "a1", "players": 32, "kills": 50, "killFame": 21690000 },
                "ct2": { "name": "Toto Wing", "allianceId": "a1", "players": 12, "kills": 4, "killFame": 810000 },
                "dm": { "name": "DAEMON", "allianceId": "a2", "players": 26, "kills": 11, "killFame": 7170000 },
                "dm2": { "name": "Daemon Rats", "allianceId": "a2", "players": 16, "kills": 3, "killFame": 630000 }
            }
        }"#;
        let list_allied = parse_battles_list_json(&format!("[{allied_raw}]"), None).unwrap();
        let detail_allied = parse_battle_detail_json(allied_raw, AlbionServer::Americas).unwrap();
        assert_eq!(list_allied[0].matchup_label, detail_allied.matchup_label);
        let top_two = [
            detail_allied.side_a.as_ref().unwrap().primary_guild_name.as_str(),
            detail_allied.side_b.as_ref().unwrap().primary_guild_name.as_str(),
        ];
        assert!(top_two.contains(&"Bloody Things"), "Bloody Things must be in top 2: {top_two:?}");
        assert!(top_two.contains(&"Catadores de Toto"), "Catadores de Toto must be in top 2: {top_two:?}");
        assert!(!top_two.contains(&"DAEMON"), "DAEMON must not displace Bloody Things: {top_two:?}");
    }

    #[test]
    fn real_battle_2_picks_dominant_forces_and_never_prefers_vatos_locos_over_el_webo_mio() {
        // Real Battle 2 (independent guilds): Epros (22p, 22k, 10.52M), X EL ULTIMO REINO X
        // (23p, 14k, 10.26M), EL WEBO MIO (28p, 18k, 4.49M), VATOS LOCOS (28p, 9k, 2.69M).
        let solo_raw = r#"{
            "id": 9201,
            "guilds": {
                "ep": { "name": "Epros", "players": 22, "kills": 22, "deaths": 11, "killFame": 10520000 },
                "ur": { "name": "X EL ULTIMO REINO X", "players": 23, "kills": 14, "deaths": 15, "killFame": 10260000 },
                "wm": { "name": "EL WEBO MIO", "players": 28, "kills": 18, "deaths": 19, "killFame": 4490000 },
                "vl": { "name": "VATOS LOCOS", "players": 28, "kills": 9, "deaths": 24, "killFame": 2690000 }
            }
        }"#;
        let list = parse_battles_list_json(&format!("[{solo_raw}]"), None).unwrap();
        let detail = parse_battle_detail_json(solo_raw, AlbionServer::Americas).unwrap();
        assert_eq!(list[0].matchup_label, detail.matchup_label);
        let top_two = [
            detail.side_a.as_ref().unwrap().primary_guild_name.as_str(),
            detail.side_b.as_ref().unwrap().primary_guild_name.as_str(),
        ];
        assert_eq!(top_two, ["Epros", "EL WEBO MIO"]);
        assert!(!top_two.contains(&"VATOS LOCOS"));

        // Real Battle 2 (alliance variant where Epros + X EL ULTIMO REINO X share an alliance
        // and VATOS LOCOS has a 2-player ally pushing raw headcount to 30 vs EL WEBO MIO's 28):
        // EL WEBO MIO (28p, 18k, 4.49M) must still beat VATOS LOCOS (30p, 9k, 2.69M).
        let allied_raw = r#"{
            "id": 9202,
            "alliances": {
                "rx": { "name": "REINO", "players": 45, "kills": 36, "killFame": 20780000 },
                "va": { "name": "LOCO", "players": 30, "kills": 9, "killFame": 2690000 }
            },
            "guilds": {
                "ep": { "name": "Epros", "allianceId": "rx", "players": 22, "kills": 22, "killFame": 10520000 },
                "ur": { "name": "X EL ULTIMO REINO X", "allianceId": "rx", "players": 23, "kills": 14, "killFame": 10260000 },
                "wm": { "name": "EL WEBO MIO", "players": 28, "kills": 18, "killFame": 4490000 },
                "vl": { "name": "VATOS LOCOS", "allianceId": "va", "players": 28, "kills": 9, "killFame": 2690000 },
                "vl2": { "name": "Vatos Alt", "allianceId": "va", "players": 2, "kills": 0, "killFame": 0 }
            }
        }"#;
        let list_allied = parse_battles_list_json(&format!("[{allied_raw}]"), None).unwrap();
        let detail_allied = parse_battle_detail_json(allied_raw, AlbionServer::Americas).unwrap();
        assert_eq!(list_allied[0].matchup_label, detail_allied.matchup_label);
        assert_eq!(
            detail_allied.side_b.as_ref().unwrap().primary_guild_name,
            "EL WEBO MIO"
        );
        assert_ne!(
            detail_allied.side_b.as_ref().unwrap().primary_guild_name,
            "VATOS LOCOS"
        );
    }
}
