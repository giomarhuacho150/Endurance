use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

use chrono::{Duration as ChronoDuration, NaiveDate, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use thiserror::Error;
use uuid::Uuid;

use crate::core::config::{AlbionServer, AppConfig};
use crate::core::guild_profile::GuildProfile;
use crate::storage::migrations::run_migrations;

#[derive(Debug, Error)]
pub enum StorageError {
    #[error("La sesión de almacenamiento ha terminado")]
    Closed,
    #[error("Mes no válido. Usa AAAA-MM.")]
    InvalidMonth,
    #[error("Error de SQLite: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("Error de serialización JSON: {0}")]
    Serde(#[from] serde_json::Error),
    #[error("No se pudo adquirir lock de base de datos")]
    LockPoisoned,
    #[error("No se pudo crear directorio de datos: {0}")]
    Io(#[from] std::io::Error),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditSessionRecord {
    pub id: String,
    pub guild_profile_id: Option<String>,
    pub title: String,
    pub activity_type: String,
    pub status: String,
    pub raw_chest_logs: String,
    pub raw_loot_logs: String,
    pub summary_json: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditItemDbRow {
    pub id: String,
    pub session_id: String,
    pub player_name: String,
    pub item_name: String,
    pub item_id: Option<String>,
    pub enchantment: u8,
    pub quantity_looted: i64,
    pub quantity_deposited: i64,
    pub quantity_lost: i64,
    pub quantity_resolved: i64,
    pub quantity_missing: i64,
    pub estimated_unit_value: i64,
    pub status: String,
    pub caller_source: Option<String>,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SplitDbRecord {
    pub id: String,
    pub session_id: Option<String>,
    pub guild_profile_id: Option<String>,
    pub title: String,
    pub activity_type: String,
    pub gross_silver: i64,
    pub valuation_mode: String,
    pub tab_discount_bps: u32,
    pub expenses_silver: i64,
    pub guild_tax_silver: i64,
    pub net_distributable_silver: i64,
    pub input_json: String,
    pub result_json: String,
    pub discord_markdown: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PingSplitRecord {
    pub id: String,
    pub title: String,
    pub activity_type: String,
    pub utc_stamp: String,
    pub gross_silver: i64,
    pub bank_repair_silver: i64,
    pub net_chest_silver: i64,
    pub participants_count: i64,
    pub party_cap: Option<i64>,
    pub caller_pct: f64,
    pub caller_silver: i64,
    pub scout_count: i64,
    pub scouts_total_silver: i64,
    pub per_scout_silver: i64,
    pub distributable_silver: i64,
    pub per_person_silver: i64,
    pub missing_players_json: String,
    pub discord_markdown: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RegearReviewRecord {
    pub id: String,
    pub guild_profile_id: Option<String>,
    pub kill_event_id: i64,
    pub server: AlbionServer,
    pub victim_name: String,
    pub guild_name: String,
    pub event_time_utc: String,
    pub assists_count: u32,
    pub is_gank_alert: bool,
    pub detected_role: String,
    pub item_power: i64,
    pub estimated_regear_silver: i64,
    pub status: String,
    pub reviewer_notes: String,
    pub payload_json: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PriceCacheEntry {
    pub server: AlbionServer,
    pub item_id: String,
    pub city: String,
    pub quality: u8,
    pub sell_price_min: i64,
    pub sell_price_min_date: String,
    pub buy_price_max: i64,
    pub buy_price_max_date: String,
    pub fetched_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CacheStats {
    pub price_cache_rows: usize,
    pub audit_sessions_count: usize,
    pub split_records_count: usize,
    pub regear_reviews_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MarketplaceCommentRecord {
    pub id: String,
    pub listing_id: String,
    pub author_name: String,
    pub offer_silver: Option<i64>,
    pub message: String,
    pub created_at_utc: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MarketplaceListingRecord {
    pub id: String,
    pub server: AlbionServer,
    pub kind: String,
    pub item_id: String,
    pub item_name_es: String,
    pub item_name_en: String,
    pub enchantment: u8,
    pub quality: u8,
    pub supports_quality: bool,
    pub quantity: i64,
    pub price_silver: i64,
    pub city: String,
    pub seller_name: String,
    pub description: String,
    pub created_at_utc: String,
    #[serde(default)]
    pub comments: Vec<MarketplaceCommentRecord>,
}

const VERIFIED_LOCAL_PLAYERS_KEY: &str = "verified_local_players";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct VerifiedLocalPlayer {
    pub server: AlbionServer,
    pub player_name: String,
    pub last_seen_at_utc: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FarmingRange {
    #[serde(alias = "hoy")]
    Today,
    #[serde(rename = "7d", alias = "7D")]
    Days7,
    #[serde(rename = "30d", alias = "30D")]
    Days30,
    #[serde(alias = "all")]
    Total,
}

impl FarmingRange {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Today => "today",
            Self::Days7 => "7d",
            Self::Days30 => "30d",
            Self::Total => "total",
        }
    }

    pub fn parse_lossy(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "today" | "hoy" | "1d" => Self::Today,
            "7d" | "7" | "week" => Self::Days7,
            "30d" | "30" | "month" => Self::Days30,
            _ => Self::Total,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct FarmingStatsDelta {
    pub server: AlbionServer,
    pub player_name: String,
    pub date_utc: String,
    pub estimated_silver: i64,
    pub active_minutes: i64,
    pub dungeons_completed: i64,
    pub chests_green: i64,
    pub chests_blue: i64,
    pub chests_purple: i64,
    pub chests_gold: i64,
    pub items_looted: i64,
    pub best_drop_item_id: Option<String>,
    pub best_drop_name_es: Option<String>,
    pub best_drop_name_en: Option<String>,
    pub best_drop_silver: i64,
}

impl FarmingStatsDelta {
    pub fn is_empty(&self) -> bool {
        self.estimated_silver <= 0
            && self.active_minutes <= 0
            && self.dungeons_completed <= 0
            && self.chests_green <= 0
            && self.chests_blue <= 0
            && self.chests_purple <= 0
            && self.chests_gold <= 0
            && self.items_looted <= 0
            && self.best_drop_silver <= 0
    }
}

#[derive(Debug, Serialize)]
pub struct FarmingDay {
    date_utc: String,
    estimated_silver: i64,
    fame: Option<i64>,
    chests: i64,
    loot_bags: Option<i64>,
}

#[derive(Debug, Default, Serialize)]
pub struct FarmingMonth {
    market_mail_net: i64,
    market_mail_net_total: i64,
    days: Vec<FarmingDay>,
    best_session_silver: Option<i64>,
    estimated_silver: i64,
    fame: Option<i64>,
    chests: i64,
    loot_bags: Option<i64>,
}

/// Session counters are cumulative. Keep the high-water marks across UTC midnight
/// and reconnects, and restart them only when the session itself changes.
#[derive(Default)]
pub struct FarmingCounters {
    started_at: Option<i64>,
    player: String,
    server: AlbionServer,
    fame: i64,
    bags: i64,
    last_date: String,
    session_silver: i64,
}

impl FarmingCounters {
    pub fn observe(
        &mut self,
        db: &Database,
        session: &crate::capture::tracker::LiveSessionPayload,
        date: NaiveDate,
    ) -> Result<(), StorageError> {
        let Some(start) = session.started_at else {
            return Ok(());
        };
        let Some(name) = session
            .detected_player_name
            .as_deref()
            .map(str::trim)
            .filter(|n| !n.is_empty())
        else {
            return Ok(());
        };
        let same_profile = self.server == session.server && self.player.eq_ignore_ascii_case(name);
        if same_profile && self.started_at.is_some_and(|prev| prev > start) {
            return Ok(());
        }
        if !same_profile || self.started_at != Some(start) {
            *self = Self {
                started_at: Some(start),
                server: session.server,
                player: name.to_string(),
                ..Self::default()
            };
        }
        let fame = session.total_fame.max(self.fame);
        let bags = i64::from(session.loot_bags.bags_opened).max(self.bags);
        let date = date.to_string();
        // This is a separate session total, never added to daily silver.
        // Attribute a session spanning midnight to the day it first earned silver.
        if self.session_silver != session.estimated_silver {
            let conn = db.connection()?;
            conn.execute(
                "INSERT INTO farming_sessions
                 (server,player_name_key,started_at,date_utc,estimated_silver)
                 VALUES (?1,?2,?3,?4,?5)
                 ON CONFLICT(server,player_name_key,started_at) DO UPDATE SET
                 estimated_silver=excluded.estimated_silver",
                params![
                    self.server.as_str(),
                    name.to_ascii_lowercase(),
                    start,
                    date,
                    session.estimated_silver
                ],
            )?;
            self.session_silver = session.estimated_silver;
        }
        if fame == self.fame && bags == self.bags {
            if self.last_date == date || session.status != "active" {
                return Ok(());
            }
            // Avoid creating a day for an idle connection.
            if session.estimated_silver == 0
                && session.chests.total() == 0
                && session.elapsed_ms < 60_000
            {
                return Ok(());
            }
        }
        let conn = db.connection()?;
        conn.execute(
            "INSERT INTO daily_farming_stats
              (server,player_name_key,player_name,date_utc,fame,loot_bags,updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7)
             ON CONFLICT(server,player_name_key,date_utc) DO UPDATE SET
               fame=CAST(COALESCE(fame,0)+excluded.fame AS INTEGER),
               loot_bags=CAST(COALESCE(loot_bags,0)+excluded.loot_bags AS INTEGER),
               updated_at=excluded.updated_at",
            params![
                self.server.as_str(),
                name.to_ascii_lowercase(),
                name,
                date,
                fame.saturating_sub(self.fame),
                bags.saturating_sub(self.bags),
                Utc::now().to_rfc3339()
            ],
        )?;
        self.fame = fame;
        self.bags = bags;
        self.last_date = date;
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FarmingBestDrop {
    pub item_id: String,
    pub name_es: String,
    pub name_en: String,
    pub estimated_silver: i64,
    pub date_utc: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DailyFarmingPoint {
    pub date_utc: String,
    pub estimated_silver: i64,
    pub active_minutes: i64,
    pub dungeons_completed: i64,
    pub chests_green: i64,
    pub chests_blue: i64,
    pub chests_purple: i64,
    pub chests_gold: i64,
    pub chests_total: i64,
    pub items_looted: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FarmingSummary {
    pub server: AlbionServer,
    pub player_name: String,
    pub range: String,
    pub estimated_silver: i64,
    pub active_minutes: i64,
    pub dungeons_completed: i64,
    pub chests_green: i64,
    pub chests_blue: i64,
    pub chests_purple: i64,
    pub chests_gold: i64,
    pub chests_total: i64,
    pub items_looted: i64,
    pub active_days: usize,
    pub best_drop: Option<FarmingBestDrop>,
    pub daily_series: Vec<DailyFarmingPoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct NewsTranslationRecord {
    pub cache_key: String,
    pub target_lang: String,
    pub provider: String,
    pub texts: Vec<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct NewsArticleBodyCacheRecord {
    pub url: String,
    pub image_url: Option<String>,
    pub source: String,
    pub is_spanish: bool,
    pub body_blocks_json: String,
    pub updated_at: String,
}

pub struct Database {
    conn: Mutex<Option<Connection>>,
}

// No raw database handle escapes the guard. Only close_on_exit can take the
// connection and it cannot do so while a query or transaction holds this lock.
struct ActiveConnection<'a>(std::sync::MutexGuard<'a, Option<Connection>>);

impl std::ops::Deref for ActiveConnection<'_> {
    type Target = Connection;

    fn deref(&self) -> &Connection {
        self.0.as_ref().expect("active connection guard")
    }
}

impl std::ops::DerefMut for ActiveConnection<'_> {
    fn deref_mut(&mut self) -> &mut Connection {
        self.0.as_mut().expect("active connection guard")
    }
}

const SQLITE_BUSY_TIMEOUT_MS: u64 = 5_000;

impl Database {
    fn connection(&self) -> Result<ActiveConnection<'_>, StorageError> {
        let guard = self.conn.lock().map_err(|_| StorageError::LockPoisoned)?;
        if guard.is_none() {
            return Err(StorageError::Closed);
        }
        Ok(ActiveConnection(guard))
    }

    /// Best effort only. Never wait for another writer or truncate another
    /// reader's WAL. If busy, normal SQLite recovery/last-owner drop applies.
    pub(crate) fn close_on_exit(&self) {
        let Ok(mut guard) = self.conn.try_lock() else { return };
        let Some(conn) = guard.take() else { return };
        drop(guard);
        let _ = conn.busy_timeout(Duration::ZERO);
        if let Err(error) = conn.query_row("PRAGMA wal_checkpoint(PASSIVE)", [], |_| Ok(())) {
            eprintln!("SQLite WAL: {error}");
        }
        if let Err((_, error)) = conn.close() {
            eprintln!("SQLite: {error}");
        }
    }

    /// Keep a damaged or read-only user file intact. The UI explicitly reports
    /// that writes go to this session only when the on-disk database is unavailable.
    pub fn open_or_temporary(path: &Path) -> Result<(Self, bool), StorageError> {
        match Self::open(path) {
            Ok(db) => Ok((db, false)),
            Err(error) => {
                eprintln!("SQLite no disponible, se usará memoria temporal ({error})");
                Self::open_in_memory().map(|db| (db, true))
            }
        }
    }

    pub fn open(path: &Path) -> Result<Self, StorageError> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let mut conn = Connection::open(path)?;
        conn.busy_timeout(Duration::from_millis(SQLITE_BUSY_TIMEOUT_MS))?;
        run_migrations(&mut conn)?;
        let db = Self {
            conn: Mutex::new(Some(conn)),
        };
        db.ensure_defaults()?;
        Ok(db)
    }

    pub fn open_in_memory() -> Result<Self, StorageError> {
        let mut conn = Connection::open_in_memory()?;
        conn.busy_timeout(Duration::from_millis(SQLITE_BUSY_TIMEOUT_MS))?;
        run_migrations(&mut conn)?;
        let db = Self {
            conn: Mutex::new(Some(conn)),
        };
        db.ensure_defaults()?;
        Ok(db)
    }

    fn ensure_defaults(&self) -> Result<(), StorageError> {
        let has_rows: bool = self.connection()?
            .query_row("SELECT EXISTS(SELECT 1 FROM guild_profiles)", [], |r| r.get(0))?;
        if !has_rows {
            let default_profile = GuildProfile::default_profile();
            self.upsert_guild_profile(&default_profile, true)?;
            let mut config = self.get_app_config()?;
            config.active_profile_id = Some(default_profile.id);
            self.save_app_config(&config)?;
        }
        Ok(())
    }

    pub fn get_app_config(&self) -> Result<AppConfig, StorageError> {
        Ok(self.get_setting_raw("app_config")?
            .as_deref().map(AppConfig::from_storage).unwrap_or_default())
    }

    pub fn save_app_config(&self, config: &AppConfig) -> Result<(), StorageError> {
        let conn = self.connection()?;
        let json = serde_json::to_string(config)?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO app_settings (key, value, updated_at)
             VALUES ('app_config', ?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            params![json, now],
        )?;
        Ok(())
    }

    /// Reads a raw JSON value from the generic `app_settings` key/value table.
    pub fn get_setting_raw(&self, key: &str) -> Result<Option<String>, StorageError> {
        let conn = self.connection()?;
        Ok(conn
            .query_row(
                "SELECT value FROM app_settings WHERE key = ?1",
                params![key],
                |row| Ok(row.get_ref(0)?.as_str().ok().map(str::to_owned)),
            )
            .optional()?.flatten())
    }

    /// Upserts a raw JSON value into the generic `app_settings` key/value table.
    pub fn set_setting_raw(&self, key: &str, value: &str) -> Result<(), StorageError> {
        let conn = self.connection()?;
        conn.execute(
            "INSERT INTO app_settings (key, value, updated_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
            params![key, value, Utc::now().to_rfc3339()],
        )?;
        Ok(())
    }

    /// Removes a key from the generic `app_settings` table.
    pub fn delete_setting_raw(&self, key: &str) -> Result<bool, StorageError> {
        let conn = self.connection()?;
        let affected = conn.execute("DELETE FROM app_settings WHERE key = ?1", params![key])?;
        Ok(affected > 0)
    }

    pub fn list_guild_profiles(&self) -> Result<Vec<GuildProfile>, StorageError> {
        let conn = self.connection()?;
        let mut stmt = conn.prepare(
            "SELECT profile_json FROM guild_profiles ORDER BY is_active DESC, updated_at DESC",
        )?;
        let mut rows = stmt.query([])?;
        let mut profiles = Vec::new();
        while let Some(row) = rows.next()? {
            let Ok(json) = row.get_ref(0)?.as_str() else { continue };
            let Ok(profile) = serde_json::from_str::<GuildProfile>(json) else { continue };
            if profile.id.trim().is_empty() || profile.validate().is_err() {
                continue;
            }
            profiles.push(profile);
        }
        // Never overwrite an unreadable profile just because it cannot be loaded.
        if profiles.is_empty() {
            profiles.push(GuildProfile::default_profile());
        }
        Ok(profiles)
    }

    pub fn get_active_guild_profile(&self) -> Result<GuildProfile, StorageError> {
        Ok(self.list_guild_profiles()?.into_iter().next()
            .unwrap_or_else(GuildProfile::default_profile))
    }

    pub fn upsert_guild_profile(
        &self,
        profile: &GuildProfile,
        set_active: bool,
    ) -> Result<(), StorageError> {
        let mut conn = self.connection()?;
        let tx = conn.transaction()?;
        if set_active {
            tx.execute("UPDATE guild_profiles SET is_active = 0", [])?;
        }
        let now = Utc::now().to_rfc3339();
        let json = serde_json::to_string(profile)?;
        tx.execute(
            "INSERT INTO guild_profiles (id, name, server, guild_id, profile_json, is_active, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(id) DO UPDATE SET
               name = excluded.name,
               server = excluded.server,
               guild_id = excluded.guild_id,
               profile_json = excluded.profile_json,
               is_active = CASE WHEN ?6 = 1 THEN 1 ELSE guild_profiles.is_active END,
               updated_at = excluded.updated_at",
            params![
                profile.id,
                profile.name,
                profile.server.as_str(),
                profile.guild_id,
                json,
                i32::from(set_active),
                now,
                now,
            ],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn set_active_guild_profile(&self, profile_id: &str) -> Result<(), StorageError> {
        let mut conn = self.connection()?;
        let tx = conn.transaction()?;
        tx.execute("UPDATE guild_profiles SET is_active = 0", [])?;
        if tx.execute(
            "UPDATE guild_profiles SET is_active = 1 WHERE id = ?1",
            params![profile_id],
        )? == 0 {
            return Err(rusqlite::Error::QueryReturnedNoRows.into());
        }
        tx.commit()?;
        Ok(())
    }

    pub fn delete_guild_profile(&self, profile_id: &str) -> Result<(), StorageError> {
        let conn = self.connection()?;
        conn.execute(
            "DELETE FROM guild_profiles WHERE id = ?1",
            params![profile_id],
        )?;
        Ok(())
    }

    pub fn save_audit_session(
        &self,
        session: &AuditSessionRecord,
        items: &[AuditItemDbRow],
    ) -> Result<(), StorageError> {
        let mut conn = self.connection()?;
        let tx = conn.transaction()?;
        tx.execute(
            "INSERT INTO audit_sessions (
                id, guild_profile_id, title, activity_type, status,
                raw_chest_logs, raw_loot_logs, summary_json, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT(id) DO UPDATE SET
                title = excluded.title,
                activity_type = excluded.activity_type,
                status = excluded.status,
                raw_chest_logs = excluded.raw_chest_logs,
                raw_loot_logs = excluded.raw_loot_logs,
                summary_json = excluded.summary_json,
                updated_at = excluded.updated_at",
            params![
                session.id,
                session.guild_profile_id,
                session.title,
                session.activity_type,
                session.status,
                session.raw_chest_logs,
                session.raw_loot_logs,
                session.summary_json,
                session.created_at,
                session.updated_at,
            ],
        )?;
        tx.execute(
            "DELETE FROM audit_items WHERE session_id = ?1",
            params![session.id],
        )?;
        for item in items {
            tx.execute(
                "INSERT INTO audit_items (
                    id, session_id, player_name, item_name, item_id, enchantment,
                    quantity_looted, quantity_deposited, quantity_lost, quantity_resolved,
                    quantity_missing, estimated_unit_value, status, caller_source, notes
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
                params![
                    if item.id.is_empty() {
                        Uuid::new_v4().to_string()
                    } else {
                        item.id.clone()
                    },
                    session.id,
                    item.player_name,
                    item.item_name,
                    item.item_id,
                    i32::from(item.enchantment),
                    item.quantity_looted,
                    item.quantity_deposited,
                    item.quantity_lost,
                    item.quantity_resolved,
                    item.quantity_missing,
                    item.estimated_unit_value,
                    item.status,
                    item.caller_source,
                    item.notes,
                ],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn list_audit_sessions(&self, limit: usize) -> Result<Vec<AuditSessionRecord>, StorageError> {
        let conn = self.connection()?;
        let mut stmt = conn.prepare(
            "SELECT id, guild_profile_id, title, activity_type, status,
                    raw_chest_logs, raw_loot_logs, summary_json, created_at, updated_at
             FROM audit_sessions
             ORDER BY updated_at DESC
             LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit as i64], |row| {
            Ok(AuditSessionRecord {
                id: row.get(0)?,
                guild_profile_id: row.get(1)?,
                title: row.get(2)?,
                activity_type: row.get(3)?,
                status: row.get(4)?,
                raw_chest_logs: row.get(5)?,
                raw_loot_logs: row.get(6)?,
                summary_json: row.get(7)?,
                created_at: row.get(8)?,
                updated_at: row.get(9)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    pub fn save_split_record(&self, record: &SplitDbRecord) -> Result<(), StorageError> {
        let conn = self.connection()?;
        conn.execute(
            "INSERT INTO split_records (
                id, session_id, guild_profile_id, title, activity_type,
                gross_silver, valuation_mode, tab_discount_bps, expenses_silver,
                guild_tax_silver, net_distributable_silver, input_json,
                result_json, discord_markdown, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
             ON CONFLICT(id) DO UPDATE SET
                title = excluded.title,
                gross_silver = excluded.gross_silver,
                result_json = excluded.result_json,
                discord_markdown = excluded.discord_markdown",
            params![
                record.id,
                record.session_id,
                record.guild_profile_id,
                record.title,
                record.activity_type,
                record.gross_silver,
                record.valuation_mode,
                record.tab_discount_bps,
                record.expenses_silver,
                record.guild_tax_silver,
                record.net_distributable_silver,
                record.input_json,
                record.result_json,
                record.discord_markdown,
                record.created_at,
            ],
        )?;
        Ok(())
    }

    pub fn list_split_records(&self, limit: usize) -> Result<Vec<SplitDbRecord>, StorageError> {
        let conn = self.connection()?;
        let mut stmt = conn.prepare(
            "SELECT id, session_id, guild_profile_id, title, activity_type,
                    gross_silver, valuation_mode, tab_discount_bps, expenses_silver,
                    guild_tax_silver, net_distributable_silver, input_json,
                    result_json, discord_markdown, created_at
             FROM split_records
             ORDER BY created_at DESC
             LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit as i64], |row| {
            Ok(SplitDbRecord {
                id: row.get(0)?,
                session_id: row.get(1)?,
                guild_profile_id: row.get(2)?,
                title: row.get(3)?,
                activity_type: row.get(4)?,
                gross_silver: row.get(5)?,
                valuation_mode: row.get(6)?,
                tab_discount_bps: row.get(7)?,
                expenses_silver: row.get(8)?,
                guild_tax_silver: row.get(9)?,
                net_distributable_silver: row.get(10)?,
                input_json: row.get(11)?,
                result_json: row.get(12)?,
                discord_markdown: row.get(13)?,
                created_at: row.get(14)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    pub fn delete_split_record(&self, id: &str) -> Result<bool, StorageError> {
        let conn = self.connection()?;
        let affected = conn.execute("DELETE FROM split_records WHERE id = ?1", params![id])?;
        Ok(affected > 0)
    }

    pub fn save_ping_split(&self, record: &PingSplitRecord) -> Result<(), StorageError> {
        let conn = self.connection()?;
        conn.execute(
            "INSERT INTO ping_splits (
                id, title, activity_type, utc_stamp, gross_silver, bank_repair_silver,
                net_chest_silver, participants_count, party_cap, caller_pct, caller_silver,
                scout_count, scouts_total_silver, per_scout_silver, distributable_silver,
                per_person_silver, missing_players_json, discord_markdown, created_at
             ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19
             )
             ON CONFLICT(id) DO UPDATE SET
                title = excluded.title,
                activity_type = excluded.activity_type,
                utc_stamp = excluded.utc_stamp,
                gross_silver = excluded.gross_silver,
                bank_repair_silver = excluded.bank_repair_silver,
                net_chest_silver = excluded.net_chest_silver,
                participants_count = excluded.participants_count,
                party_cap = excluded.party_cap,
                caller_pct = excluded.caller_pct,
                caller_silver = excluded.caller_silver,
                scout_count = excluded.scout_count,
                scouts_total_silver = excluded.scouts_total_silver,
                per_scout_silver = excluded.per_scout_silver,
                distributable_silver = excluded.distributable_silver,
                per_person_silver = excluded.per_person_silver,
                missing_players_json = excluded.missing_players_json,
                discord_markdown = excluded.discord_markdown",
            params![
                record.id,
                record.title,
                record.activity_type,
                record.utc_stamp,
                record.gross_silver,
                record.bank_repair_silver,
                record.net_chest_silver,
                record.participants_count,
                record.party_cap,
                record.caller_pct,
                record.caller_silver,
                record.scout_count,
                record.scouts_total_silver,
                record.per_scout_silver,
                record.distributable_silver,
                record.per_person_silver,
                record.missing_players_json,
                record.discord_markdown,
                record.created_at,
            ],
        )?;
        Ok(())
    }

    pub fn list_ping_splits(
        &self,
        activity_type: Option<&str>,
        limit: usize,
    ) -> Result<Vec<PingSplitRecord>, StorageError> {
        let conn = self.connection()?;
        let filter = activity_type
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != "all");

        let sql = if filter.is_some() {
            "SELECT id, title, activity_type, utc_stamp, gross_silver, bank_repair_silver,
                    net_chest_silver, participants_count, party_cap, caller_pct, caller_silver,
                    scout_count, scouts_total_silver, per_scout_silver, distributable_silver,
                    per_person_silver, missing_players_json, discord_markdown, created_at
             FROM ping_splits
             WHERE activity_type = ?1
             ORDER BY created_at DESC, rowid DESC
             LIMIT ?2"
        } else {
            "SELECT id, title, activity_type, utc_stamp, gross_silver, bank_repair_silver,
                    net_chest_silver, participants_count, party_cap, caller_pct, caller_silver,
                    scout_count, scouts_total_silver, per_scout_silver, distributable_silver,
                    per_person_silver, missing_players_json, discord_markdown, created_at
             FROM ping_splits
             ORDER BY created_at DESC, rowid DESC
             LIMIT ?1"
        };

        let mut stmt = conn.prepare(sql)?;
        let map_row = |row: &rusqlite::Row<'_>| -> rusqlite::Result<PingSplitRecord> {
            Ok(PingSplitRecord {
                id: row.get(0)?,
                title: row.get(1)?,
                activity_type: row.get(2)?,
                utc_stamp: row.get(3)?,
                gross_silver: row.get(4)?,
                bank_repair_silver: row.get(5)?,
                net_chest_silver: row.get(6)?,
                participants_count: row.get(7)?,
                party_cap: row.get(8)?,
                caller_pct: row.get(9)?,
                caller_silver: row.get(10)?,
                scout_count: row.get(11)?,
                scouts_total_silver: row.get(12)?,
                per_scout_silver: row.get(13)?,
                distributable_silver: row.get(14)?,
                per_person_silver: row.get(15)?,
                missing_players_json: row.get(16)?,
                discord_markdown: row.get(17)?,
                created_at: row.get(18)?,
            })
        };

        let rows = if let Some(act) = filter {
            stmt.query_map(params![act, limit as i64], map_row)?
                .collect::<Result<Vec<_>, _>>()?
        } else {
            stmt.query_map(params![limit as i64], map_row)?
                .collect::<Result<Vec<_>, _>>()?
        };
        Ok(rows)
    }

    pub fn delete_ping_split(&self, id: &str) -> Result<bool, StorageError> {
        let conn = self.connection()?;
        let affected = conn.execute("DELETE FROM ping_splits WHERE id = ?1", params![id])?;
        Ok(affected > 0)
    }

    pub fn upsert_regear_reviews(&self, records: &[RegearReviewRecord]) -> Result<(), StorageError> {
        let mut conn = self.connection()?;
        let tx = conn.transaction()?;
        for rec in records {
            tx.execute(
                "INSERT INTO regear_reviews (
                    id, guild_profile_id, kill_event_id, server, victim_name, guild_name,
                    event_time_utc, assists_count, is_gank_alert, detected_role, item_power,
                    estimated_regear_silver, status, reviewer_notes, payload_json, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)
                 ON CONFLICT(kill_event_id) DO UPDATE SET
                    assists_count = excluded.assists_count,
                    is_gank_alert = excluded.is_gank_alert,
                    detected_role = excluded.detected_role,
                    item_power = excluded.item_power,
                    payload_json = excluded.payload_json,
                    updated_at = excluded.updated_at",
                params![
                    rec.id,
                    rec.guild_profile_id,
                    rec.kill_event_id,
                    rec.server.as_str(),
                    rec.victim_name,
                    rec.guild_name,
                    rec.event_time_utc,
                    rec.assists_count,
                    i32::from(rec.is_gank_alert),
                    rec.detected_role,
                    rec.item_power,
                    rec.estimated_regear_silver,
                    rec.status,
                    rec.reviewer_notes,
                    rec.payload_json,
                    rec.updated_at,
                ],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn list_regear_reviews(
        &self,
        server: Option<AlbionServer>,
        limit: usize,
    ) -> Result<Vec<RegearReviewRecord>, StorageError> {
        let conn = self.connection()?;
        let sql = if server.is_some() {
            "SELECT id, guild_profile_id, kill_event_id, server, victim_name, guild_name,
                    event_time_utc, assists_count, is_gank_alert, detected_role, item_power,
                    estimated_regear_silver, status, reviewer_notes, payload_json, updated_at
             FROM regear_reviews
             WHERE server = ?1
             ORDER BY event_time_utc DESC
             LIMIT ?2"
        } else {
            "SELECT id, guild_profile_id, kill_event_id, server, victim_name, guild_name,
                    event_time_utc, assists_count, is_gank_alert, detected_role, item_power,
                    estimated_regear_silver, status, reviewer_notes, payload_json, updated_at
             FROM regear_reviews
             ORDER BY event_time_utc DESC
             LIMIT ?1"
        };

        let mut stmt = conn.prepare(sql)?;
        let map_row = |row: &rusqlite::Row<'_>| -> rusqlite::Result<RegearReviewRecord> {
            let server_str: String = row.get(3)?;
            Ok(RegearReviewRecord {
                id: row.get(0)?,
                guild_profile_id: row.get(1)?,
                kill_event_id: row.get(2)?,
                server: AlbionServer::from_code(&server_str),
                victim_name: row.get(4)?,
                guild_name: row.get(5)?,
                event_time_utc: row.get(6)?,
                assists_count: row.get(7)?,
                is_gank_alert: row.get::<_, i32>(8)? != 0,
                detected_role: row.get(9)?,
                item_power: row.get(10)?,
                estimated_regear_silver: row.get(11)?,
                status: row.get(12)?,
                reviewer_notes: row.get(13)?,
                payload_json: row.get(14)?,
                updated_at: row.get(15)?,
            })
        };

        let rows = if let Some(srv) = server {
            stmt.query_map(params![srv.as_str(), limit as i64], map_row)?
                .collect::<Result<Vec<_>, _>>()?
        } else {
            stmt.query_map(params![limit as i64], map_row)?
                .collect::<Result<Vec<_>, _>>()?
        };
        Ok(rows)
    }

    pub fn update_regear_review(
        &self,
        kill_event_id: i64,
        status: &str,
        reviewer_notes: &str,
        estimated_regear_silver: i64,
    ) -> Result<bool, StorageError> {
        let conn = self.connection()?;
        let affected = conn.execute(
            "UPDATE regear_reviews
             SET status = ?1, reviewer_notes = ?2, estimated_regear_silver = ?3, updated_at = ?4
             WHERE kill_event_id = ?5",
            params![
                status,
                reviewer_notes,
                estimated_regear_silver,
                Utc::now().to_rfc3339(),
                kill_event_id,
            ],
        )?;
        Ok(affected > 0)
    }

    pub fn get_cached_prices(
        &self,
        server: AlbionServer,
        item_ids: &[String],
    ) -> Result<Vec<PriceCacheEntry>, StorageError> {
        if item_ids.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.connection()?;
        // A catalog can exceed SQLite's bound parameter limit. Bind strings by
        // reference and read in batches even on older SQLite builds.
        let mut result = Vec::new();
        for batch in item_ids.chunks(900) {
            let placeholders = vec!["?"; batch.len()].join(", ");
            let sql = format!(
                "SELECT server, item_id, city, quality, sell_price_min, sell_price_min_date,
                        buy_price_max, buy_price_max_date, fetched_at
                 FROM price_cache
                 WHERE server = ? AND item_id IN ({placeholders})"
            );
            let mut stmt = conn.prepare(&sql)?;
            let params = std::iter::once(server.as_str()).chain(batch.iter().map(String::as_str));
            let rows = stmt.query_map(rusqlite::params_from_iter(params), |row| {
                Ok(PriceCacheEntry {
                    server,
                    item_id: row.get(1)?,
                    city: row.get(2)?,
                    quality: row.get::<_, u8>(3)?.clamp(1, 5),
                    sell_price_min: row.get::<_, i64>(4)?.max(0),
                    sell_price_min_date: row.get(5)?,
                    buy_price_max: row.get::<_, i64>(6)?.max(0),
                    buy_price_max_date: row.get(7)?,
                    fetched_at: row.get(8)?,
                })
            })?;
            for row in rows {
                match row {
                    Ok(entry) => result.push(entry),
                    Err(rusqlite::Error::InvalidColumnType(..)
                        | rusqlite::Error::IntegralValueOutOfRange(..)
                        | rusqlite::Error::FromSqlConversionFailure(..)) => continue,
                    Err(error) => return Err(error.into()),
                }
            }
        }
        Ok(result)
    }

    pub fn upsert_cached_prices(&self, entries: &[PriceCacheEntry]) -> Result<(), StorageError> {
        let mut conn = self.connection()?;
        let tx = conn.transaction()?;
        for entry in entries {
            tx.execute(
                "INSERT INTO price_cache (
                    server, item_id, city, quality, sell_price_min,
                    sell_price_min_date, buy_price_max, buy_price_max_date, fetched_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                 ON CONFLICT(server, item_id, city, quality) DO UPDATE SET
                    sell_price_min = excluded.sell_price_min,
                    sell_price_min_date = excluded.sell_price_min_date,
                    buy_price_max = excluded.buy_price_max,
                    buy_price_max_date = excluded.buy_price_max_date,
                    fetched_at = excluded.fetched_at",
                params![
                    entry.server.as_str(),
                    entry.item_id,
                    entry.city,
                    i32::from(entry.quality),
                    entry.sell_price_min,
                    entry.sell_price_min_date,
                    entry.buy_price_max,
                    entry.buy_price_max_date,
                    entry.fetched_at,
                ],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn get_cache_stats(&self) -> Result<CacheStats, StorageError> {
        let conn = self.connection()?;
        let price_cache_rows: i64 =
            conn.query_row("SELECT COUNT(*) FROM price_cache", [], |r| r.get(0))?;
        let audit_sessions_count: i64 =
            conn.query_row("SELECT COUNT(*) FROM audit_sessions", [], |r| r.get(0))?;
        let split_records_count: i64 = conn.query_row(
            "SELECT (SELECT COUNT(*) FROM split_records) + (SELECT COUNT(*) FROM ping_splits)",
            [],
            |r| r.get(0),
        )?;
        let regear_reviews_count: i64 =
            conn.query_row("SELECT COUNT(*) FROM regear_reviews", [], |r| r.get(0))?;
        Ok(CacheStats {
            price_cache_rows: price_cache_rows.max(0) as usize,
            audit_sessions_count: audit_sessions_count.max(0) as usize,
            split_records_count: split_records_count.max(0) as usize,
            regear_reviews_count: regear_reviews_count.max(0) as usize,
        })
    }

    pub fn clear_price_cache(&self) -> Result<usize, StorageError> {
        let conn = self.connection()?;
        let deleted = conn.execute("DELETE FROM price_cache", [])?;
        Ok(deleted)
    }

    /// Estimates a single item's unit silver value from the local SQLite price cache.
    /// Keep enchantment and region exact. A base quote must not hide a missing
    /// enchanted quote and prevent the live tracker from fetching it.
    pub fn estimate_item_silver(&self, server: AlbionServer, item_id: &str, quality: u8) -> i64 {
        let id = crate::api::catalog::sanitize_market_item_id(item_id);
        let entries = match self.get_cached_prices(server, std::slice::from_ref(&id)) {
            Ok(rows) if !rows.is_empty() => rows,
            _ => return 0,
        };
        estimate_deterministic_unit_price(&entries, quality)
    }

    pub fn save_marketplace_listing(
        &self,
        listing: &MarketplaceListingRecord,
    ) -> Result<(), StorageError> {
        let conn = self.connection()?;
        conn.execute(
            "INSERT INTO marketplace_listings (
                id, server, kind, item_id, item_name_es, item_name_en,
                enchantment, quality, supports_quality, quantity, price_silver,
                city, seller_name, description, created_at_utc
             ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15
             )
             ON CONFLICT(id) DO UPDATE SET
                kind = excluded.kind,
                quantity = excluded.quantity,
                price_silver = excluded.price_silver,
                city = excluded.city,
                description = excluded.description",
            params![
                listing.id,
                listing.server.as_str(),
                listing.kind,
                listing.item_id,
                listing.item_name_es,
                listing.item_name_en,
                i32::from(listing.enchantment),
                i32::from(listing.quality),
                i32::from(listing.supports_quality),
                listing.quantity,
                listing.price_silver,
                listing.city,
                listing.seller_name,
                listing.description,
                listing.created_at_utc,
            ],
        )?;
        Ok(())
    }

    pub fn list_marketplace_listings(
        &self,
        server: Option<AlbionServer>,
    ) -> Result<Vec<MarketplaceListingRecord>, StorageError> {
        let conn = self.connection()?;
        let sql = if server.is_some() {
            "SELECT id, server, kind, item_id, item_name_es, item_name_en,
                    enchantment, quality, supports_quality, quantity, price_silver,
                    city, seller_name, description, created_at_utc
             FROM marketplace_listings
             WHERE server = ?1
             ORDER BY created_at_utc DESC, rowid DESC"
        } else {
            "SELECT id, server, kind, item_id, item_name_es, item_name_en,
                    enchantment, quality, supports_quality, quantity, price_silver,
                    city, seller_name, description, created_at_utc
             FROM marketplace_listings
             ORDER BY created_at_utc DESC, rowid DESC"
        };

        let mut stmt = conn.prepare(sql)?;
        let map_row = |row: &rusqlite::Row<'_>| -> rusqlite::Result<MarketplaceListingRecord> {
            let srv: String = row.get(1)?;
            Ok(MarketplaceListingRecord {
                id: row.get(0)?,
                server: AlbionServer::from_code(&srv),
                kind: row.get(2)?,
                item_id: row.get(3)?,
                item_name_es: row.get(4)?,
                item_name_en: row.get(5)?,
                enchantment: row.get::<_, i32>(6)? as u8,
                quality: row.get::<_, i32>(7)? as u8,
                supports_quality: row.get::<_, i32>(8)? != 0,
                quantity: row.get(9)?,
                price_silver: row.get(10)?,
                city: row.get(11)?,
                seller_name: row.get(12)?,
                description: row.get(13)?,
                created_at_utc: row.get(14)?,
                comments: Vec::new(),
            })
        };

        let mut listings = if let Some(srv) = server {
            stmt.query_map(params![srv.as_str()], map_row)?
                .collect::<Result<Vec<_>, _>>()?
        } else {
            stmt.query_map([], map_row)?
                .collect::<Result<Vec<_>, _>>()?
        };

        if !listings.is_empty() {
            let mut c_stmt = conn.prepare(
                "SELECT id, listing_id, author_name, offer_silver, message, created_at_utc
                 FROM marketplace_comments
                 ORDER BY created_at_utc ASC, rowid ASC",
            )?;
            let all_comments = c_stmt
                .query_map([], |row| {
                    Ok(MarketplaceCommentRecord {
                        id: row.get(0)?,
                        listing_id: row.get(1)?,
                        author_name: row.get(2)?,
                        offer_silver: row.get(3)?,
                        message: row.get(4)?,
                        created_at_utc: row.get(5)?,
                    })
                })?
                .collect::<Result<Vec<_>, _>>()?;

            for comment in all_comments {
                if let Some(target) = listings.iter_mut().find(|l| l.id == comment.listing_id) {
                    target.comments.push(comment);
                }
            }
        }

        Ok(listings)
    }

    pub fn delete_marketplace_listing(&self, id: &str) -> Result<bool, StorageError> {
        let conn = self.connection()?;
        let affected = conn.execute(
            "DELETE FROM marketplace_listings WHERE id = ?1",
            params![id],
        )?;
        Ok(affected > 0)
    }

    pub fn add_marketplace_comment(
        &self,
        comment: &MarketplaceCommentRecord,
    ) -> Result<(), StorageError> {
        let conn = self.connection()?;
        conn.execute(
            "INSERT INTO marketplace_comments (
                id, listing_id, author_name, offer_silver, message, created_at_utc
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                comment.id,
                comment.listing_id,
                comment.author_name,
                comment.offer_silver,
                comment.message,
                comment.created_at_utc,
            ],
        )?;
        Ok(())
    }

    pub fn delete_marketplace_comment(&self, id: &str) -> Result<bool, StorageError> {
        let conn = self.connection()?;
        let affected = conn.execute(
            "DELETE FROM marketplace_comments WHERE id = ?1",
            params![id],
        )?;
        Ok(affected > 0)
    }

    /// Lists character names automatically detected on this PC by the passive UDP engine.
    pub fn list_verified_local_players(&self) -> Result<Vec<VerifiedLocalPlayer>, StorageError> {
        let Some(raw) = self.get_setting_raw(VERIFIED_LOCAL_PLAYERS_KEY)? else {
            return Ok(Vec::new());
        };
        Ok(serde_json::from_str::<Vec<VerifiedLocalPlayer>>(&raw).unwrap_or_default())
    }

    /// Persists a character name detected by the passive UDP engine on this PC.
    pub fn record_verified_local_player(
        &self,
        server: AlbionServer,
        player_name: &str,
    ) -> Result<Vec<VerifiedLocalPlayer>, StorageError> {
        let clean = player_name.trim();
        if clean.is_empty() {
            return self.list_verified_local_players();
        }
        let mut list = self.list_verified_local_players()?;
        let now = Utc::now().to_rfc3339();
        if let Some(existing) = list
            .iter_mut()
            .find(|p| p.server == server && p.player_name.eq_ignore_ascii_case(clean))
        {
            existing.player_name = clean.to_string();
            existing.last_seen_at_utc = now;
        } else {
            list.push(VerifiedLocalPlayer {
                server,
                player_name: clean.to_string(),
                last_seen_at_utc: now,
            });
        }
        list.sort_by(|a, b| b.last_seen_at_utc.cmp(&a.last_seen_at_utc));
        let json = serde_json::to_string(&list)?;
        self.set_setting_raw(VERIFIED_LOCAL_PLAYERS_KEY, &json)?;
        Ok(list)
    }

    /// Upserts incremental daily farming totals for `(server, player_name, date_utc)`
    /// while preserving the highest single drop recorded that day.
    pub fn record_farming_delta(&self, delta: &FarmingStatsDelta) -> Result<(), StorageError> {
        let clean_player = delta.player_name.trim();
        if clean_player.is_empty() || delta.is_empty() {
            return Ok(());
        }
        let player_key = clean_player.to_ascii_lowercase();
        let date_utc = if delta.date_utc.trim().len() == 10
            && NaiveDate::parse_from_str(delta.date_utc.trim(), "%Y-%m-%d").is_ok()
        {
            delta.date_utc.trim().to_string()
        } else {
            Utc::now().format("%Y-%m-%d").to_string()
        };

        let best_drop_id = delta
            .best_drop_item_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_ascii_uppercase());
        let best_drop_silver = if best_drop_id.is_some() {
            delta.best_drop_silver.max(0)
        } else {
            0
        };
        let best_drop_es = best_drop_id.as_ref().map(|id| {
            delta
                .best_drop_name_es
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(id.as_str())
                .to_string()
        });
        let best_drop_en = best_drop_id.as_ref().map(|id| {
            delta
                .best_drop_name_en
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(id.as_str())
                .to_string()
        });

        let conn = self.connection()?;
        conn.execute(
            "INSERT INTO daily_farming_stats (
                server, player_name_key, player_name, date_utc,
                estimated_silver, active_minutes, dungeons_completed,
                chests_green, chests_blue, chests_purple, chests_gold,
                items_looted, best_drop_item_id, best_drop_name_es,
                best_drop_name_en, best_drop_silver, updated_at
             ) VALUES (
                ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17
             )
             ON CONFLICT(server, player_name_key, date_utc) DO UPDATE SET
                player_name = excluded.player_name,
                estimated_silver = CAST(daily_farming_stats.estimated_silver + excluded.estimated_silver AS INTEGER),
                active_minutes = CAST(daily_farming_stats.active_minutes + excluded.active_minutes AS INTEGER),
                dungeons_completed = CAST(daily_farming_stats.dungeons_completed + excluded.dungeons_completed AS INTEGER),
                chests_green = CAST(daily_farming_stats.chests_green + excluded.chests_green AS INTEGER),
                chests_blue = CAST(daily_farming_stats.chests_blue + excluded.chests_blue AS INTEGER),
                chests_purple = CAST(daily_farming_stats.chests_purple + excluded.chests_purple AS INTEGER),
                chests_gold = CAST(daily_farming_stats.chests_gold + excluded.chests_gold AS INTEGER),
                items_looted = CAST(daily_farming_stats.items_looted + excluded.items_looted AS INTEGER),
                best_drop_item_id = CASE
                    WHEN excluded.best_drop_item_id IS NOT NULL
                         AND excluded.best_drop_silver > daily_farming_stats.best_drop_silver
                    THEN excluded.best_drop_item_id
                    ELSE daily_farming_stats.best_drop_item_id
                END,
                best_drop_name_es = CASE
                    WHEN excluded.best_drop_item_id IS NOT NULL
                         AND excluded.best_drop_silver > daily_farming_stats.best_drop_silver
                    THEN excluded.best_drop_name_es
                    ELSE daily_farming_stats.best_drop_name_es
                END,
                best_drop_name_en = CASE
                    WHEN excluded.best_drop_item_id IS NOT NULL
                         AND excluded.best_drop_silver > daily_farming_stats.best_drop_silver
                    THEN excluded.best_drop_name_en
                    ELSE daily_farming_stats.best_drop_name_en
                END,
                best_drop_silver = CASE
                    WHEN excluded.best_drop_item_id IS NOT NULL
                         AND excluded.best_drop_silver > daily_farming_stats.best_drop_silver
                    THEN excluded.best_drop_silver
                    ELSE daily_farming_stats.best_drop_silver
                END,
                updated_at = excluded.updated_at",
            params![
                delta.server.as_str(),
                player_key,
                clean_player,
                date_utc,
                delta.estimated_silver.max(0),
                delta.active_minutes.max(0),
                delta.dungeons_completed.max(0),
                delta.chests_green.max(0),
                delta.chests_blue.max(0),
                delta.chests_purple.max(0),
                delta.chests_gold.max(0),
                delta.items_looted.max(0),
                best_drop_id,
                best_drop_es,
                best_drop_en,
                best_drop_silver,
                Utc::now().to_rfc3339(),
            ],
        )?;
        Ok(())
    }

    pub(crate) fn record_market_mail(
        &self,
        server: AlbionServer,
        player: &str,
        date: NaiveDate,
        mail: &crate::capture::market_mail::MarketMail,
    ) -> Result<bool, StorageError> {
        let payload = serde_json::to_string(mail)?;
        let inserted = self.connection()?.execute(
            "INSERT INTO market_mail (server, player_name_key, mail_id, date_utc, net_fp, payload_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(server, player_name_key, mail_id) DO NOTHING",
            params![server.as_str(), player.trim().to_ascii_lowercase(), mail.id,
                date.to_string(), mail.net_fp, payload],
        )?;
        Ok(inserted != 0)
    }

    pub fn farming_month(
        &self,
        server: AlbionServer,
        player: &str,
        month: &str,
    ) -> Result<FarmingMonth, StorageError> {
        let first = NaiveDate::parse_from_str(&format!("{month}-01"), "%Y-%m-%d")
            .map_err(|_| StorageError::InvalidMonth)?;
        if month.len() != 7
            || first.format("%Y-%m").to_string() != month
            || month.starts_with("0000")
        {
            return Err(StorageError::InvalidMonth);
        }
        let conn = self.connection()?;
        let mut query = conn.prepare(
            "SELECT date_utc, estimated_silver, fame,
                    CAST(chests_green+chests_blue+chests_purple+chests_gold AS INTEGER), loot_bags
             FROM daily_farming_stats
             WHERE server=?1 AND player_name_key=?2 AND date_utc BETWEEN ?3 AND ?4
             ORDER BY date_utc",
        )?;
        let rows = query.query_map(
            params![
                server.as_str(),
                player.trim().to_ascii_lowercase(),
                first.to_string(),
                format!("{month}-31")
            ],
            |r| {
                Ok(FarmingDay {
                    date_utc: r.get(0)?,
                    estimated_silver: r.get(1)?,
                    fame: r.get(2)?,
                    chests: r.get(3)?,
                    loot_bags: r.get(4)?,
                })
            },
        )?;
        let mut result = FarmingMonth {
            best_session_silver: conn.query_row(
                "SELECT MAX(estimated_silver) FROM farming_sessions
                 WHERE server=?1 AND player_name_key=?2 AND date_utc BETWEEN ?3 AND ?4",
                params![
                    server.as_str(),
                    player.trim().to_ascii_lowercase(),
                    first.to_string(),
                    format!("{month}-31")
                ],
                |row| row.get(0),
            )?,
            ..Default::default()
        };
        for row in rows {
            let day = row?;
            result.estimated_silver = result.estimated_silver.saturating_add(day.estimated_silver);
            result.chests = result.chests.saturating_add(day.chests);
            if let Some(value) = day.fame {
                let total = result.fame.get_or_insert(0);
                *total = total.saturating_add(value);
            }
            if let Some(value) = day.loot_bags {
                let total = result.loot_bags.get_or_insert(0);
                *total = total.saturating_add(value);
            }
            result.days.push(day);
        }
        let mut mail_query = conn.prepare(
            "SELECT date_utc, net_fp FROM market_mail WHERE server=?1 AND player_name_key=?2",
        )?;
        let mail_rows = mail_query.query_map(
            params![server.as_str(), player.trim().to_ascii_lowercase()],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
        )?;
        let (mut mail_month, mut mail_total) = (0i128, 0i128);
        for row in mail_rows {
            let (date, net) = row?;
            if date.starts_with(month) {
                mail_month += i128::from(net);
            }
            mail_total += i128::from(net);
        }
        let whole = |fp: i128| (fp / 10_000).clamp(i128::from(i64::MIN), i128::from(i64::MAX)) as i64;
        result.market_mail_net = whole(mail_month);
        result.market_mail_net_total = whole(mail_total);
        Ok(result)
    }

    /// Aggregates persistent daily farming stats for `(server, player_name)` over `Today`, `7D`, `30D`, or `Total`.
    pub fn get_farming_summary(
        &self,
        server: AlbionServer,
        player_name: &str,
        range: FarmingRange,
    ) -> Result<FarmingSummary, StorageError> {
        self.get_farming_summary_at(server, player_name, range, Utc::now().date_naive())
    }

    pub fn get_farming_summary_at(
        &self,
        server: AlbionServer,
        player_name: &str,
        range: FarmingRange,
        reference_date_utc: NaiveDate,
    ) -> Result<FarmingSummary, StorageError> {
        let clean_player = player_name.trim();
        let player_key = clean_player.to_ascii_lowercase();

        let start_date: Option<NaiveDate> = match range {
            FarmingRange::Today => Some(reference_date_utc),
            FarmingRange::Days7 => Some(reference_date_utc.checked_sub_signed(ChronoDuration::days(6)).unwrap_or(NaiveDate::MIN)),
            FarmingRange::Days30 => Some(reference_date_utc.checked_sub_signed(ChronoDuration::days(29)).unwrap_or(NaiveDate::MIN)),
            FarmingRange::Total => None,
        };

        struct RawRow {
            date_utc: String,
            estimated_silver: i64,
            active_minutes: i64,
            dungeons_completed: i64,
            chests_green: i64,
            chests_blue: i64,
            chests_purple: i64,
            chests_gold: i64,
            items_looted: i64,
            best_drop_item_id: Option<String>,
            best_drop_name_es: Option<String>,
            best_drop_name_en: Option<String>,
            best_drop_silver: i64,
        }

        let rows: Vec<RawRow> = if player_key.is_empty() {
            Vec::new()
        } else {
            let conn = self.connection()?;
            let map_row = |row: &rusqlite::Row<'_>| -> rusqlite::Result<RawRow> {
                Ok(RawRow {
                    date_utc: row.get(0)?,
                    estimated_silver: row.get(1)?,
                    active_minutes: row.get(2)?,
                    dungeons_completed: row.get(3)?,
                    chests_green: row.get(4)?,
                    chests_blue: row.get(5)?,
                    chests_purple: row.get(6)?,
                    chests_gold: row.get(7)?,
                    items_looted: row.get(8)?,
                    best_drop_item_id: row.get(9)?,
                    best_drop_name_es: row.get(10)?,
                    best_drop_name_en: row.get(11)?,
                    best_drop_silver: row.get(12)?,
                })
            };

            if let Some(since) = start_date {
                let start_str = since.format("%Y-%m-%d").to_string();
                let end_str = reference_date_utc.format("%Y-%m-%d").to_string();
                let mut stmt = conn.prepare(
                    "SELECT date_utc, estimated_silver, active_minutes, dungeons_completed,
                            chests_green, chests_blue, chests_purple, chests_gold, items_looted,
                            best_drop_item_id, best_drop_name_es, best_drop_name_en, best_drop_silver
                     FROM daily_farming_stats
                     WHERE server = ?1 AND player_name_key = ?2
                       AND date_utc >= ?3 AND date_utc <= ?4
                     ORDER BY date_utc ASC",
                )?;
                let collected = stmt
                    .query_map(params![server.as_str(), player_key, start_str, end_str], map_row)?
                    .collect::<Result<Vec<_>, _>>()?;
                collected
            } else {
                let mut stmt = conn.prepare(
                    "SELECT date_utc, estimated_silver, active_minutes, dungeons_completed,
                            chests_green, chests_blue, chests_purple, chests_gold, items_looted,
                            best_drop_item_id, best_drop_name_es, best_drop_name_en, best_drop_silver
                     FROM daily_farming_stats
                     WHERE server = ?1 AND player_name_key = ?2
                     ORDER BY date_utc ASC",
                )?;
                let collected = stmt
                    .query_map(params![server.as_str(), player_key], map_row)?
                    .collect::<Result<Vec<_>, _>>()?;
                collected
            }
        };

        let mut estimated_silver = 0_i64;
        let mut active_minutes = 0_i64;
        let mut dungeons_completed = 0_i64;
        let mut chests_green = 0_i64;
        let mut chests_blue = 0_i64;
        let mut chests_purple = 0_i64;
        let mut chests_gold = 0_i64;
        let mut items_looted = 0_i64;
        let mut active_days = 0_usize;
        let mut best_drop: Option<FarmingBestDrop> = None;
        let mut by_date: HashMap<String, DailyFarmingPoint> = HashMap::with_capacity(rows.len());

        for r in rows {
            let chests_total = r.chests_green.saturating_add(r.chests_blue).saturating_add(r.chests_purple).saturating_add(r.chests_gold);
            estimated_silver = estimated_silver.saturating_add(r.estimated_silver);
            active_minutes = active_minutes.saturating_add(r.active_minutes);
            dungeons_completed = dungeons_completed.saturating_add(r.dungeons_completed);
            chests_green = chests_green.saturating_add(r.chests_green);
            chests_blue = chests_blue.saturating_add(r.chests_blue);
            chests_purple = chests_purple.saturating_add(r.chests_purple);
            chests_gold = chests_gold.saturating_add(r.chests_gold);
            items_looted = items_looted.saturating_add(r.items_looted);

            if r.estimated_silver > 0
                || r.active_minutes > 0
                || r.dungeons_completed > 0
                || chests_total > 0
                || r.items_looted > 0
            {
                active_days = active_days.saturating_add(1);
            }

            if let Some(ref item_id) = r.best_drop_item_id {
                if r.best_drop_silver > 0 {
                    let replace = match &best_drop {
                        None => true,
                        Some(curr) => {
                            r.best_drop_silver > curr.estimated_silver
                                || (r.best_drop_silver == curr.estimated_silver
                                    && r.date_utc >= curr.date_utc)
                        }
                    };
                    if replace {
                        best_drop = Some(FarmingBestDrop {
                            item_id: item_id.clone(),
                            name_es: r
                                .best_drop_name_es
                                .clone()
                                .unwrap_or_else(|| item_id.clone()),
                            name_en: r
                                .best_drop_name_en
                                .clone()
                                .unwrap_or_else(|| item_id.clone()),
                            estimated_silver: r.best_drop_silver,
                            date_utc: r.date_utc.clone(),
                        });
                    }
                }
            }

            by_date.insert(
                r.date_utc.clone(),
                DailyFarmingPoint {
                    date_utc: r.date_utc,
                    estimated_silver: r.estimated_silver,
                    active_minutes: r.active_minutes,
                    dungeons_completed: r.dungeons_completed,
                    chests_green: r.chests_green,
                    chests_blue: r.chests_blue,
                    chests_purple: r.chests_purple,
                    chests_gold: r.chests_gold,
                    chests_total,
                    items_looted: r.items_looted,
                },
            );
        }

        let daily_series = match start_date {
            Some(since) => {
                let mut series = Vec::new();
                let mut cursor = since;
                while cursor <= reference_date_utc {
                    let key = cursor.format("%Y-%m-%d").to_string();
                    if let Some(pt) = by_date.remove(&key) {
                        series.push(pt);
                    } else {
                        series.push(DailyFarmingPoint {
                            date_utc: key,
                            estimated_silver: 0,
                            active_minutes: 0,
                            dungeons_completed: 0,
                            chests_green: 0,
                            chests_blue: 0,
                            chests_purple: 0,
                            chests_gold: 0,
                            chests_total: 0,
                            items_looted: 0,
                        });
                    }
                    let Some(next) = cursor.succ_opt() else { break };
                    cursor = next;
                }
                series
            }
            None => {
                let mut series: Vec<DailyFarmingPoint> = by_date.into_values().collect();
                series.sort_by(|a, b| a.date_utc.cmp(&b.date_utc));
                series
            }
        };

        Ok(FarmingSummary {
            server,
            player_name: clean_player.to_string(),
            range: range.as_str().to_string(),
            estimated_silver,
            active_minutes,
            dungeons_completed,
            chests_green,
            chests_blue,
            chests_purple,
            chests_gold,
            chests_total: chests_green.saturating_add(chests_blue).saturating_add(chests_purple).saturating_add(chests_gold),
            items_looted,
            active_days,
            best_drop,
            daily_series,
        })
    }

    pub fn get_news_translation(
        &self,
        cache_key: &str,
    ) -> Result<Option<NewsTranslationRecord>, StorageError> {
        let conn = self.connection()?;
        let row: Option<(String, String, String, String)> = conn
            .query_row(
                "SELECT target_lang, provider, texts_json, created_at
                 FROM news_translations
                 WHERE cache_key = ?1",
                params![cache_key],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;
        match row {
            Some((target_lang, provider, texts_json, created_at)) => {
                let Ok(texts) = serde_json::from_str::<Vec<String>>(&texts_json) else {
                    return Ok(None);
                };
                Ok(Some(NewsTranslationRecord {
                    cache_key: cache_key.to_string(),
                    target_lang,
                    provider,
                    texts,
                    created_at,
                }))
            }
            None => Ok(None),
        }
    }

    pub fn save_news_translation(
        &self,
        cache_key: &str,
        target_lang: &str,
        provider: &str,
        texts: &[String],
    ) -> Result<(), StorageError> {
        let conn = self.connection()?;
        let texts_json = serde_json::to_string(texts)?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO news_translations (cache_key, target_lang, provider, texts_json, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(cache_key) DO UPDATE SET
               target_lang = excluded.target_lang,
               provider = excluded.provider,
               texts_json = excluded.texts_json,
               created_at = excluded.created_at",
            params![cache_key, target_lang, provider, texts_json, now],
        )?;
        Ok(())
    }

    pub fn get_news_article_body(
        &self,
        url: &str,
    ) -> Result<Option<NewsArticleBodyCacheRecord>, StorageError> {
        let conn = self.connection()?;
        let row: Option<(Option<String>, String, i64, String, String)> = conn
            .query_row(
                "SELECT image_url, source, is_spanish, body_blocks_json, updated_at
                 FROM news_article_bodies
                 WHERE url = ?1",
                params![url],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .optional()?;
        Ok(row.map(
            |(image_url, source, is_spanish, body_blocks_json, updated_at)| {
                NewsArticleBodyCacheRecord {
                    url: url.to_string(),
                    image_url,
                    source,
                    is_spanish: is_spanish != 0,
                    body_blocks_json,
                    updated_at,
                }
            },
        ))
    }

    pub fn save_news_article_body(
        &self,
        url: &str,
        image_url: Option<&str>,
        source: &str,
        is_spanish: bool,
        body_blocks_json: &str,
    ) -> Result<(), StorageError> {
        let conn = self.connection()?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "INSERT INTO news_article_bodies (url, image_url, source, is_spanish, body_blocks_json, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(url) DO UPDATE SET
               image_url = excluded.image_url,
               source = excluded.source,
               is_spanish = excluded.is_spanish,
               body_blocks_json = excluded.body_blocks_json,
               updated_at = excluded.updated_at",
            params![
                url,
                image_url,
                source,
                if is_spanish { 1_i64 } else { 0_i64 },
                body_blocks_json,
                now
            ],
        )?;
        Ok(())
    }
}

/// Deterministically estimates a single item's unit silver value from market cache rows.
/// Prioritizes Royal Cities (excluding Black Market) and computes the exact median across
/// deduplicated city quotes so lookup results never oscillate with SQLite row order or
/// partial Black Market outliers.
pub fn estimate_deterministic_unit_price(entries: &[PriceCacheEntry], quality: u8) -> i64 {
    if entries.is_empty() {
        return 0;
    }

    let median_for = |exact_quality: Option<u8>, royal_only: bool, use_sell: bool| -> i64 {
        let mut by_city: std::collections::BTreeMap<String, i64> =
            std::collections::BTreeMap::new();
        for entry in entries {
            if exact_quality.is_some_and(|q| entry.quality != q) {
                continue;
            }
            if royal_only && entry.city.eq_ignore_ascii_case("Black Market") {
                continue;
            }
            let price = if use_sell {
                entry.sell_price_min
            } else {
                entry.buy_price_max
            };
            if price <= 0 {
                continue;
            }
            let city_key = entry.city.trim().to_ascii_lowercase();
            if city_key.is_empty() {
                continue;
            }
            by_city
                .entry(city_key)
                .and_modify(|existing| {
                    if use_sell {
                        *existing = (*existing).min(price);
                    } else {
                        *existing = (*existing).max(price);
                    }
                })
                .or_insert(price);
        }

        if by_city.is_empty() {
            return 0;
        }
        let mut prices: Vec<i64> = by_city.into_values().collect();
        prices.sort_unstable();
        let mid = prices.len() / 2;
        let Some(&upper) = prices.get(mid) else { return 0 };
        if prices.len().is_multiple_of(2) {
            let lower = prices.get(mid.saturating_sub(1)).copied().unwrap_or(upper);
            lower.midpoint(upper)
        } else {
            upper
        }
    };

    let target_q = Some(quality.clamp(1, 5));
    for (exact_q, royal_only, use_sell) in [
        (target_q, true, true),
        (target_q, true, false),
        (None, true, true),
        (None, true, false),
        (target_q, false, true),
        (target_q, false, false),
        (None, false, true),
        (None, false, false),
    ] {
        let price = median_for(exact_q, royal_only, use_sell);
        if price > 0 {
            return price;
        }
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn corrupted_database_falls_back_without_replacing_user_data() {
        let file = std::env::temp_dir().join(format!("endurance-{}.sqlite", Uuid::new_v4()));
        let bytes = b"invalid SQLite header for Endurance test";
        std::fs::write(&file, bytes).unwrap();
        let (db, temporary) = Database::open_or_temporary(&file).unwrap();
        assert!(temporary);
        assert!(db.get_active_guild_profile().is_ok());
        assert_eq!(std::fs::read(&file).unwrap(), bytes);
        std::fs::remove_file(file).unwrap();
    }

    #[test]
    fn broken_json_and_extreme_dates_do_not_block_startup_or_history() {
        let db = Database::open_in_memory().unwrap();
        db.set_setting_raw("app_config", "{invalid").unwrap();
        assert!(db.get_app_config().unwrap().region_sessions.is_empty());
        db.connection().unwrap().execute("UPDATE guild_profiles SET profile_json='{'", []).unwrap();
        assert!(db.get_active_guild_profile().unwrap().validate().is_ok());
        let mut other = GuildProfile::default_profile();
        other.id = "valid-profile".into();
        db.upsert_guild_profile(&other, false).unwrap();
        assert_eq!(db.get_active_guild_profile().unwrap().id, other.id);
        for date in [NaiveDate::MIN, NaiveDate::MAX] {
            let stats = db.get_farming_summary_at(AlbionServer::Europe, "Eva", FarmingRange::Days30, date).unwrap();
            assert!((1..=30).contains(&stats.daily_series.len()));
        }
        let items: Vec<_> = (0..33_000).map(|i| format!("item-{i}")).collect();
        assert!(db.get_cached_prices(AlbionServer::Asia, &items).unwrap().is_empty());
    }

    #[test]
    fn migrations_and_crud_work_in_memory() {
        let db = Database::open_in_memory().expect("in-memory sqlite should open");
        let profiles = db.list_guild_profiles().expect("list profiles");
        assert_eq!(profiles.len(), 1);
        assert_eq!(profiles[0].name, "Endurance Guild");

        let entry = PriceCacheEntry {
            server: AlbionServer::Europe,
            item_id: "T8_BAG".to_string(),
            city: "Caerleon".to_string(),
            quality: 1,
            sell_price_min: 185_000,
            sell_price_min_date: "2026-01-01T00:00:00".to_string(),
            buy_price_max: 170_000,
            buy_price_max_date: "2026-01-01T00:00:00".to_string(),
            fetched_at: 1_700_000_000,
        };
        db.upsert_cached_prices(&[entry]).expect("upsert price");
        let fetched = db
            .get_cached_prices(AlbionServer::Europe, &["T8_BAG".to_string()])
            .expect("get cached prices");
        assert_eq!(fetched.len(), 1);
        assert_eq!(fetched[0].sell_price_min, 185_000);
    }

    #[test]
    fn ping_splits_save_dedupe_filter_and_delete() {
        let db = Database::open_in_memory().expect("in-memory sqlite should open");

        let wb = PingSplitRecord {
            id: "ping-wb-1".to_string(),
            title: "World Boss · 20:00 UTC".to_string(),
            activity_type: "world_boss".to_string(),
            utc_stamp: "2026-12-26 · 20:00 UTC".to_string(),
            gross_silver: 19_000_000,
            bank_repair_silver: 400_000,
            net_chest_silver: 18_600_000,
            participants_count: 10,
            party_cap: Some(10),
            caller_pct: 5.0,
            caller_silver: 930_000,
            scout_count: 2,
            scouts_total_silver: 2_000_000,
            per_scout_silver: 1_000_000,
            distributable_silver: 15_670_000,
            per_person_silver: 1_567_000,
            missing_players_json: r#"[{"playerName":"DpsZed","missingCount":1,"missingSilver":3200000}]"#.to_string(),
            discord_markdown: "**Endurance · World Boss · 20:00 UTC**".to_string(),
            created_at: "2026-12-26T20:00:00Z".to_string(),
        };

        let ava = PingSplitRecord {
            id: "ping-ava-1".to_string(),
            title: "Ava 8.2 · 22:00 UTC".to_string(),
            activity_type: "avalonian".to_string(),
            utc_stamp: "2026-12-26 · 22:00 UTC".to_string(),
            gross_silver: 42_000_000,
            bank_repair_silver: 0,
            net_chest_silver: 42_000_000,
            participants_count: 20,
            party_cap: Some(20),
            caller_pct: 0.0,
            caller_silver: 0,
            scout_count: 1,
            scouts_total_silver: 2_000_000,
            per_scout_silver: 2_000_000,
            distributable_silver: 40_000_000,
            per_person_silver: 2_000_000,
            missing_players_json: "[]".to_string(),
            discord_markdown: "**Endurance · Ava 8.2 · 22:00 UTC** (Avaloniana)".to_string(),
            created_at: "2026-12-26T22:00:00Z".to_string(),
        };

        let zvz = PingSplitRecord {
            id: "ping-zvz-1".to_string(),
            title: "CTA Castillo".to_string(),
            activity_type: "zvz".to_string(),
            utc_stamp: "2026-12-26 · 23:00 UTC".to_string(),
            gross_silver: 30_000_000,
            bank_repair_silver: 1_000_000,
            net_chest_silver: 29_000_000,
            participants_count: 25,
            party_cap: None,
            caller_pct: 0.0,
            caller_silver: 0,
            scout_count: 0,
            scouts_total_silver: 0,
            per_scout_silver: 0,
            distributable_silver: 29_000_000,
            per_person_silver: 1_160_000,
            missing_players_json: "[]".to_string(),
            discord_markdown: "**Endurance · CTA Castillo**".to_string(),
            created_at: "2026-12-26T23:00:00Z".to_string(),
        };

        db.save_ping_split(&wb).expect("save wb ping");
        db.save_ping_split(&ava).expect("save ava ping");
        db.save_ping_split(&zvz).expect("save zvz ping");

        // Deduplicate repeated saves on the same summary ID
        let mut wb_updated = wb.clone();
        wb_updated.bank_repair_silver = 500_000;
        wb_updated.net_chest_silver = 18_500_000;
        db.save_ping_split(&wb_updated)
            .expect("upsert same ping id should deduplicate");

        let all = db.list_ping_splits(None, 50).expect("list all pings");
        assert_eq!(all.len(), 3);
        assert_eq!(all[0].id, "ping-zvz-1");
        assert_eq!(all[0].party_cap, None);
        assert_eq!(all[1].id, "ping-ava-1");
        assert_eq!(all[2].id, "ping-wb-1");
        assert_eq!(all[2].bank_repair_silver, 500_000);
        assert_eq!(all[2].net_chest_silver, 18_500_000);

        // Filter by activity
        let wb_only = db
            .list_ping_splits(Some("world_boss"), 50)
            .expect("filter wb");
        assert_eq!(wb_only.len(), 1);
        assert_eq!(wb_only[0].id, "ping-wb-1");

        let gank_only = db
            .list_ping_splits(Some("ganking"), 50)
            .expect("filter ganking");
        assert!(gank_only.is_empty());

        // Respect limit
        let limited = db.list_ping_splits(None, 2).expect("limited list");
        assert_eq!(limited.len(), 2);

        // Delete existing and missing
        assert!(db.delete_ping_split("ping-ava-1").expect("delete ava"));
        assert!(!db
            .delete_ping_split("ping-ava-1")
            .expect("second delete should be false"));

        let after_delete = db.list_ping_splits(None, 50).expect("list after delete");
        assert_eq!(after_delete.len(), 2);
        assert!(after_delete.iter().all(|r| r.id != "ping-ava-1"));

        let stats = db.get_cache_stats().expect("cache stats");
        assert_eq!(stats.split_records_count, 2);
    }

    #[test]
    fn unicode_database_exit_does_not_wait_on_queries_or_other_wal_readers() {
        let root = std::env::temp_dir().join(format!("José-潘-{}", Uuid::new_v4()));
        let path = root.join("endurance.sqlite");
        let db = Database::open(&path).unwrap();
        let held = db.connection().unwrap();
        db.close_on_exit(); // Would deadlock on a blocking connection lock.
        drop(held);
        let reader = Connection::open(&path).unwrap();
        reader.execute_batch("BEGIN; SELECT * FROM app_settings;").unwrap();
        db.set_setting_raw("perfil", "José").unwrap();
        db.close_on_exit();
        db.close_on_exit();
        assert!(matches!(db.get_app_config(), Err(StorageError::Closed)));
        reader.execute_batch("ROLLBACK;").unwrap();
        drop(reader);
        let db = Database::open(&path).unwrap();
        assert_eq!(db.get_setting_raw("perfil").unwrap().as_deref(), Some("José"));
        db.close_on_exit();
        assert!(!root.join("endurance.sqlite-wal").exists());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn sqlite_enables_wal_and_busy_timeout_on_disk() {
        let tmp = std::env::temp_dir().join(format!(
            "endurance_wal_test_{}.sqlite",
            Uuid::new_v4()
        ));
        let db = Database::open(&tmp).expect("open disk sqlite");
        let (journal_mode, busy_timeout): (String, i64) = {
            let conn = db.connection().expect("lock db");
            let jm: String = conn
                .query_row("PRAGMA journal_mode", [], |r| r.get(0))
                .expect("journal_mode");
            let bt: i64 = conn
                .query_row("PRAGMA busy_timeout", [], |r| r.get(0))
                .expect("busy_timeout");
            (jm, bt)
        };
        assert_eq!(journal_mode.to_ascii_lowercase(), "wal");
        assert!(busy_timeout >= 5000);
        drop(db);
        let _ = std::fs::remove_file(&tmp);
        let _ = std::fs::remove_file(format!("{}-wal", tmp.display()));
        let _ = std::fs::remove_file(format!("{}-shm", tmp.display()));
    }

    #[test]
    fn split_records_save_list_and_delete() {
        let db = Database::open_in_memory().expect("in-memory sqlite should open");
        let rec = SplitDbRecord {
            id: "split-1".to_string(),
            session_id: None,
            guild_profile_id: None,
            title: "Static Test".to_string(),
            activity_type: "static_dungeon".to_string(),
            gross_silver: 10_000_000,
            valuation_mode: "manual_closed_price".to_string(),
            tab_discount_bps: 0,
            expenses_silver: 250_000,
            guild_tax_silver: 0,
            net_distributable_silver: 9_750_000,
            input_json: "{}".to_string(),
            result_json: "{}".to_string(),
            discord_markdown: "**Endurance**".to_string(),
            created_at: "2026-12-26T18:00:00Z".to_string(),
        };
        db.save_split_record(&rec).expect("save split record");
        let listed = db.list_split_records(10).expect("list split records");
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, "split-1");

        assert!(db.delete_split_record("split-1").expect("delete split"));
        assert!(!db
            .delete_split_record("split-1")
            .expect("delete again returns false"));
        assert!(db
            .list_split_records(10)
            .expect("list empty")
            .is_empty());
    }

    #[test]
    fn marketplace_listings_and_comments_crud_and_cascade_delete() {
        let db = Database::open_in_memory().expect("in-memory sqlite should open");
        let listing = MarketplaceListingRecord {
            id: "lst-1".to_string(),
            server: AlbionServer::Americas,
            kind: "sell".to_string(),
            item_id: "T8_2H_CLEAVER_HELL@2".to_string(),
            item_name_es: "Espada tallada del anciano".to_string(),
            item_name_en: "Elder's Carving Sword".to_string(),
            enchantment: 2,
            quality: 4,
            supports_quality: true,
            quantity: 1,
            price_silver: 2_800_000,
            city: "Caerleon".to_string(),
            seller_name: "eldrinsilver".to_string(),
            description: "Precio negociable.\nEntrego en Caerleon.".to_string(),
            created_at_utc: "2026-12-26 15:40".to_string(),
            comments: Vec::new(),
        };
        db.save_marketplace_listing(&listing).expect("save listing");

        let comment = MarketplaceCommentRecord {
            id: "cmt-1".to_string(),
            listing_id: "lst-1".to_string(),
            author_name: "BuyerOne".to_string(),
            offer_silver: Some(2_500_000),
            message: "Te doy 2.5M en mano en Caerleon".to_string(),
            created_at_utc: "2026-12-26 15:45".to_string(),
        };
        db.add_marketplace_comment(&comment).expect("add comment");

        let listed = db
            .list_marketplace_listings(Some(AlbionServer::Americas))
            .expect("list listings");
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].description, "Precio negociable.\nEntrego en Caerleon.");
        assert_eq!(listed[0].comments.len(), 1);
        assert_eq!(listed[0].comments[0].offer_silver, Some(2_500_000));

        // Different server should be isolated
        assert!(db
            .list_marketplace_listings(Some(AlbionServer::Europe))
            .expect("list europe")
            .is_empty());

        // Delete listing cascades to comments
        assert!(db
            .delete_marketplace_listing("lst-1")
            .expect("delete listing"));
        assert!(!db
            .delete_marketplace_comment("cmt-1")
            .expect("comment should be cascade-deleted"));
    }

    #[test]
    fn farming_month_is_scoped_and_preserves_historical_unknowns() {
        let db = Database::open_in_memory().unwrap();
        let server = AlbionServer::Americas;
        for (day, name, region) in [
            ("2024-02-29", "Solo", server),
            ("2024-02-01", "SOLO", server),
            ("2024-01-31", "Solo", server),
            ("2024-03-01", "Solo", server),
            ("2024-02-02", "Other", server),
            ("2024-02-03", "Solo", AlbionServer::Europe),
        ] {
            db.record_farming_delta(&FarmingStatsDelta {
                server: region,
                player_name: name.into(),
                date_utc: day.into(),
                estimated_silver: 107,
                chests_green: 3,
                chests_gold: 1,
                ..Default::default()
            })
            .unwrap();
        }
        let month = db.farming_month(server, " solo ", "2024-02").unwrap();
        assert_eq!(
            (month.days.len(), month.estimated_silver, month.chests),
            (2, 214, 8)
        );
        assert_eq!(month.days[0].date_utc, "2024-02-01");
        assert_eq!((month.fame, month.loot_bags), (None, None));
        assert!(db
            .farming_month(server, "Solo", "2025-02")
            .unwrap()
            .days
            .is_empty());
        for malformed in ["2025-00", "2025-13", "2024-2", "2024-02-20", ""] {
            assert!(db.farming_month(server, "Solo", malformed).is_err());
        }
    }

    #[test]
    fn best_session_tracks_repricing_and_does_not_duplicate_daily_silver() {
        let db = Database::open_in_memory().unwrap();
        let server = db.get_app_config().unwrap().active_server;
        let mut counters = FarmingCounters::default();
        let mut session = crate::capture::tracker::LiveSessionPayload {
            started_at: Some(1),
            detected_player_name: Some("Solo".into()),
            estimated_silver: 150,
            total_fame: 10,
            ..Default::default()
        };
        let day = NaiveDate::from_ymd_opt(2026, 12, 31).unwrap();
        counters.observe(&db, &session, day).unwrap();
        session.estimated_silver = 115;
        counters.observe(&db, &session, day.succ_opt().unwrap()).unwrap();
        session.started_at = Some(2);
        session.estimated_silver = 80;
        counters.observe(&db, &session, day.succ_opt().unwrap()).unwrap();
        let dec = db.farming_month(server, "solo", "2026-12").unwrap();
        assert_eq!(dec.best_session_silver, Some(115));
        assert_eq!(dec.estimated_silver, 0);
        let jan = db.farming_month(server, "solo", "2027-01").unwrap();
        assert_eq!(jan.best_session_silver, Some(80));
        let other = db.farming_month(server, "other", "2027-01").unwrap();
        assert_eq!(other.best_session_silver, None);
    }

    #[test]
    fn farming_counters_dedupe_snapshots_across_midnight_and_session_reset() {
        let db = Database::open_in_memory().unwrap();
        let server = db.get_app_config().unwrap().active_server;
        let mut counters = FarmingCounters::default();
        let mut session = crate::capture::tracker::LiveSessionPayload {
            started_at: Some(1),
            detected_player_name: Some("Solo".into()),
            total_fame: 10,
            ..Default::default()
        };
        session.loot_bags.bags_opened = 1;
        let day = NaiveDate::from_ymd_opt(2026, 12, 31).unwrap();
        counters.observe(&db, &session, day).unwrap();
        counters.observe(&db, &session, day).unwrap();
        let next = day.succ_opt().unwrap();
        session.total_fame = 31;
        counters.observe(&db, &session, next).unwrap();
        session.started_at = Some(2);
        session.total_fame = 3;
        counters.observe(&db, &session, next).unwrap();
        db.record_farming_delta(&FarmingStatsDelta {
            server,
            player_name: "Solo".into(),
            date_utc: next.to_string(),
            estimated_silver: 750,
            ..Default::default()
        })
        .unwrap();
        let dec = db.farming_month(server, "solo", "2026-12").unwrap();
        let jan = db.farming_month(server, "solo", "2027-01").unwrap();
        assert_eq!((dec.fame, dec.loot_bags), (Some(10), Some(1)));
        assert_eq!(
            (jan.fame, jan.loot_bags, jan.estimated_silver),
            (Some(24), Some(1), 750)
        );
    }

    #[test]
    fn daily_farming_stats_upserts_and_aggregates_today_7d_30d_and_total() {
        let db = Database::open_in_memory().expect("in-memory sqlite should open");
        let ref_date = NaiveDate::from_ymd_opt(2026, 12, 27).expect("valid date");

        // Today (2026-12-27): two incremental flushes on same day with different casing
        db.record_farming_delta(&FarmingStatsDelta {
            server: AlbionServer::Americas,
            player_name: "Eldrin".to_string(),
            date_utc: "2026-12-27".to_string(),
            estimated_silver: 1_200_000,
            active_minutes: 35,
            dungeons_completed: 2,
            chests_green: 2,
            chests_blue: 1,
            chests_purple: 0,
            chests_gold: 0,
            items_looted: 18,
            best_drop_item_id: Some("T7_BAG".to_string()),
            best_drop_name_es: Some("Bolsa del gran maestro".to_string()),
            best_drop_name_en: Some("Grandmaster's Bag".to_string()),
            best_drop_silver: 420_000,
        })
        .expect("record flush 1");

        db.record_farming_delta(&FarmingStatsDelta {
            server: AlbionServer::Americas,
            player_name: "eldrin".to_string(),
            date_utc: "2026-12-27".to_string(),
            estimated_silver: 800_000,
            active_minutes: 25,
            dungeons_completed: 1,
            chests_green: 1,
            chests_blue: 0,
            chests_purple: 1,
            chests_gold: 0,
            items_looted: 12,
            best_drop_item_id: Some("T4_RUNE".to_string()),
            best_drop_name_es: Some("Runa del adepto".to_string()),
            best_drop_name_en: Some("Adept's Rune".to_string()),
            best_drop_silver: 25_000, // lower than 420k -> must NOT overwrite T7_BAG
        })
        .expect("record flush 2");

        // 4 days ago (2026-12-23): inside 7D & 30D & Total, with higher drop
        db.record_farming_delta(&FarmingStatsDelta {
            server: AlbionServer::Americas,
            player_name: "Eldrin".to_string(),
            date_utc: "2026-12-23".to_string(),
            estimated_silver: 3_500_000,
            active_minutes: 90,
            dungeons_completed: 4,
            chests_green: 3,
            chests_blue: 2,
            chests_purple: 1,
            chests_gold: 1,
            items_looted: 45,
            best_drop_item_id: Some("T8_2H_CLEAVER_HELL".to_string()),
            best_drop_name_es: Some("Espada tallada del anciano".to_string()),
            best_drop_name_en: Some("Elder's Carving Sword".to_string()),
            best_drop_silver: 1_900_000,
        })
        .expect("record 4d ago");

        // 15 days ago (2026-12-12): outside 7D, inside 30D & Total
        db.record_farming_delta(&FarmingStatsDelta {
            server: AlbionServer::Americas,
            player_name: "Eldrin".to_string(),
            date_utc: "2026-12-12".to_string(),
            estimated_silver: 2_000_000,
            active_minutes: 60,
            dungeons_completed: 3,
            chests_green: 0,
            chests_blue: 2,
            chests_purple: 0,
            chests_gold: 0,
            items_looted: 20,
            best_drop_item_id: Some("T8_CAPE".to_string()),
            best_drop_name_es: Some("Capa del anciano".to_string()),
            best_drop_name_en: Some("Elder's Cape".to_string()),
            best_drop_silver: 650_000,
        })
        .expect("record 15d ago");

        // 45 days ago (2026-11-12): outside 30D, inside Total only, with biggest ever drop
        db.record_farming_delta(&FarmingStatsDelta {
            server: AlbionServer::Americas,
            player_name: "Eldrin".to_string(),
            date_utc: "2026-11-12".to_string(),
            estimated_silver: 10_000_000,
            active_minutes: 120,
            dungeons_completed: 5,
            chests_green: 1,
            chests_blue: 1,
            chests_purple: 1,
            chests_gold: 2,
            items_looted: 60,
            best_drop_item_id: Some("T8_MOUNT_MAMMOTH_TRANSPORT".to_string()),
            best_drop_name_es: Some("Mamut de transporte del anciano".to_string()),
            best_drop_name_en: Some("Elder's Transport Mammoth".to_string()),
            best_drop_silver: 8_500_000,
        })
        .expect("record 45d ago");

        // Another server or player must remain isolated
        db.record_farming_delta(&FarmingStatsDelta {
            server: AlbionServer::Europe,
            player_name: "Eldrin".to_string(),
            date_utc: "2026-12-27".to_string(),
            estimated_silver: 9_999_999,
            active_minutes: 50,
            dungeons_completed: 1,
            chests_green: 1,
            chests_blue: 0,
            chests_purple: 0,
            chests_gold: 0,
            items_looted: 5,
            best_drop_item_id: None,
            best_drop_name_es: None,
            best_drop_name_en: None,
            best_drop_silver: 0,
        })
        .expect("record eu isolated");

        // 1. Today
        let today = db
            .get_farming_summary_at(AlbionServer::Americas, "Eldrin", FarmingRange::Today, ref_date)
            .expect("today summary");
        assert_eq!(today.estimated_silver, 2_000_000);
        assert_eq!(today.active_minutes, 60);
        assert_eq!(today.dungeons_completed, 3);
        assert_eq!(today.chests_green, 3);
        assert_eq!(today.chests_blue, 1);
        assert_eq!(today.chests_purple, 1);
        assert_eq!(today.chests_gold, 0);
        assert_eq!(today.chests_total, 5);
        assert_eq!(today.items_looted, 30);
        assert_eq!(today.active_days, 1);
        assert_eq!(today.daily_series.len(), 1);
        assert_eq!(
            today.best_drop.as_ref().map(|d| (d.item_id.as_str(), d.estimated_silver)),
            Some(("T7_BAG", 420_000))
        );

        // 2. 7D (2026-12-21 ..= 2026-12-27 -> 7 padded points)
        let d7 = db
            .get_farming_summary_at(AlbionServer::Americas, "ELDRIN", FarmingRange::Days7, ref_date)
            .expect("7d summary");
        assert_eq!(d7.estimated_silver, 5_500_000);
        assert_eq!(d7.active_minutes, 150);
        assert_eq!(d7.dungeons_completed, 7);
        assert_eq!(d7.chests_total, 12);
        assert_eq!(d7.chests_gold, 1);
        assert_eq!(d7.items_looted, 75);
        assert_eq!(d7.active_days, 2);
        assert_eq!(d7.daily_series.len(), 7);
        assert_eq!(d7.daily_series[0].date_utc, "2026-12-21");
        assert_eq!(d7.daily_series[6].date_utc, "2026-12-27");
        assert_eq!(
            d7.best_drop.as_ref().map(|d| (d.item_id.as_str(), d.estimated_silver)),
            Some(("T8_2H_CLEAVER_HELL", 1_900_000))
        );

        // 3. 30D (2026-11-28 ..= 2026-12-27 -> 30 padded points)
        let d30 = db
            .get_farming_summary_at(AlbionServer::Americas, "Eldrin", FarmingRange::Days30, ref_date)
            .expect("30d summary");
        assert_eq!(d30.estimated_silver, 7_500_000);
        assert_eq!(d30.active_minutes, 210);
        assert_eq!(d30.dungeons_completed, 10);
        assert_eq!(d30.chests_total, 14);
        assert_eq!(d30.items_looted, 95);
        assert_eq!(d30.active_days, 3);
        assert_eq!(d30.daily_series.len(), 30);
        assert_eq!(
            d30.best_drop.as_ref().map(|d| d.item_id.as_str()),
            Some("T8_2H_CLEAVER_HELL")
        );

        // 4. Total (all 4 recorded days)
        let total = db
            .get_farming_summary_at(AlbionServer::Americas, "Eldrin", FarmingRange::Total, ref_date)
            .expect("total summary");
        assert_eq!(total.estimated_silver, 17_500_000);
        assert_eq!(total.active_minutes, 330);
        assert_eq!(total.dungeons_completed, 15);
        assert_eq!(total.chests_total, 19);
        assert_eq!(total.chests_gold, 3);
        assert_eq!(total.items_looted, 155);
        assert_eq!(total.active_days, 4);
        assert_eq!(total.daily_series.len(), 4);
        assert_eq!(
            total.best_drop.as_ref().map(|d| (d.item_id.as_str(), d.estimated_silver)),
            Some(("T8_MOUNT_MAMMOTH_TRANSPORT", 8_500_000))
        );

        // 5. Verified local players round-trip
        let verified = db
            .record_verified_local_player(AlbionServer::Americas, "Eldrin")
            .expect("record verified");
        assert_eq!(verified.len(), 1);
        assert_eq!(verified[0].player_name, "Eldrin");
        let verified_again = db
            .record_verified_local_player(AlbionServer::Americas, "eldrin")
            .expect("dedupe case-insensitively");
        assert_eq!(verified_again.len(), 1);
        assert_eq!(verified_again[0].player_name, "eldrin");
    }

    #[test]
    fn news_translations_persist_and_reload_from_sqlite() {
        let db = Database::open_in_memory().expect("in-memory sqlite should open");
        let texts = vec![
            "Notas de parche: Reinos Divididos".to_string(),
            "Ajustes de combate y botín.".to_string(),
        ];
        db.save_news_translation("es:steam-999:2", "es", "google-gtx", &texts)
            .expect("save translation");

        let loaded = db
            .get_news_translation("es:steam-999:2")
            .expect("query translation")
            .expect("translation should exist");
        assert_eq!(loaded.target_lang, "es");
        assert_eq!(loaded.provider, "google-gtx");
        assert_eq!(loaded.texts, texts);

        assert!(db
            .get_news_translation("es:missing:1")
            .expect("missing key query")
            .is_none());
    }

    #[test]
    fn news_article_bodies_persist_and_reload_from_sqlite() {
        let db = Database::open_in_memory().expect("in-memory sqlite should open");
        let url = "https://albiononline.com/es/news/reinos-divididos";
        let blocks_json = r#"[{"kind":"paragraph","text":"Contenido completo del artículo oficial."}]"#;
        db.save_news_article_body(
            url,
            Some("https://assets.albiononline.com/cover.jpg"),
            "albiononline.com",
            true,
            blocks_json,
        )
        .expect("save article body");

        let loaded = db
            .get_news_article_body(url)
            .expect("load article body")
            .expect("article body should exist");
        assert_eq!(loaded.source, "albiononline.com");
        assert!(loaded.is_spanish);
        assert_eq!(
            loaded.image_url.as_deref(),
            Some("https://assets.albiononline.com/cover.jpg")
        );
        assert_eq!(loaded.body_blocks_json, blocks_json);
    }
}
