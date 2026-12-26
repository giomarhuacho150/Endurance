use std::path::Path;
use std::sync::Mutex;

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use thiserror::Error;
use uuid::Uuid;

use crate::core::config::{AlbionServer, AppConfig};
use crate::core::guild_profile::GuildProfile;
use crate::storage::migrations::run_migrations;

#[derive(Debug, Error)]
pub enum StorageError {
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

pub struct Database {
    conn: Mutex<Connection>,
}

impl Database {
    pub fn open(path: &Path) -> Result<Self, StorageError> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let mut conn = Connection::open(path)?;
        run_migrations(&mut conn)?;
        let db = Self {
            conn: Mutex::new(conn),
        };
        db.ensure_defaults()?;
        Ok(db)
    }

    pub fn open_in_memory() -> Result<Self, StorageError> {
        let mut conn = Connection::open_in_memory()?;
        run_migrations(&mut conn)?;
        let db = Self {
            conn: Mutex::new(conn),
        };
        db.ensure_defaults()?;
        Ok(db)
    }

    fn ensure_defaults(&self) -> Result<(), StorageError> {
        let profiles = self.list_guild_profiles()?;
        if profiles.is_empty() {
            let default_profile = GuildProfile::default_profile();
            self.upsert_guild_profile(&default_profile, true)?;
            let mut config = self.get_app_config()?;
            config.active_profile_id = Some(default_profile.id);
            self.save_app_config(&config)?;
        }
        Ok(())
    }

    pub fn get_app_config(&self) -> Result<AppConfig, StorageError> {
        let conn = self.conn.lock().map_err(|_| StorageError::LockPoisoned)?;
        let raw: Option<String> = conn
            .query_row(
                "SELECT value FROM app_settings WHERE key = 'app_config'",
                [],
                |row| row.get(0),
            )
            .optional()?;
        match raw {
            Some(json) => Ok(serde_json::from_str(&json)?),
            None => Ok(AppConfig::default()),
        }
    }

    pub fn save_app_config(&self, config: &AppConfig) -> Result<(), StorageError> {
        let conn = self.conn.lock().map_err(|_| StorageError::LockPoisoned)?;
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
        let conn = self.conn.lock().map_err(|_| StorageError::LockPoisoned)?;
        Ok(conn
            .query_row(
                "SELECT value FROM app_settings WHERE key = ?1",
                params![key],
                |row| row.get(0),
            )
            .optional()?)
    }

    /// Upserts a raw JSON value into the generic `app_settings` key/value table.
    pub fn set_setting_raw(&self, key: &str, value: &str) -> Result<(), StorageError> {
        let conn = self.conn.lock().map_err(|_| StorageError::LockPoisoned)?;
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
        let conn = self.conn.lock().map_err(|_| StorageError::LockPoisoned)?;
        let affected = conn.execute("DELETE FROM app_settings WHERE key = ?1", params![key])?;
        Ok(affected > 0)
    }

    pub fn list_guild_profiles(&self) -> Result<Vec<GuildProfile>, StorageError> {
        let conn = self.conn.lock().map_err(|_| StorageError::LockPoisoned)?;
        let mut stmt = conn.prepare(
            "SELECT profile_json FROM guild_profiles ORDER BY is_active DESC, updated_at DESC",
        )?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        let mut profiles = Vec::new();
        for row in rows {
            let json = row?;
            let profile: GuildProfile = serde_json::from_str(&json)?;
            profiles.push(profile);
        }
        Ok(profiles)
    }

    pub fn get_active_guild_profile(&self) -> Result<GuildProfile, StorageError> {
        let conn = self.conn.lock().map_err(|_| StorageError::LockPoisoned)?;
        let raw: Option<String> = conn
            .query_row(
                "SELECT profile_json FROM guild_profiles ORDER BY is_active DESC, updated_at DESC LIMIT 1",
                [],
                |row| row.get(0),
            )
            .optional()?;
        match raw {
            Some(json) => Ok(serde_json::from_str(&json)?),
            None => Ok(GuildProfile::default_profile()),
        }
    }

    pub fn upsert_guild_profile(
        &self,
        profile: &GuildProfile,
        set_active: bool,
    ) -> Result<(), StorageError> {
        let mut conn = self.conn.lock().map_err(|_| StorageError::LockPoisoned)?;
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
        let mut conn = self.conn.lock().map_err(|_| StorageError::LockPoisoned)?;
        let tx = conn.transaction()?;
        tx.execute("UPDATE guild_profiles SET is_active = 0", [])?;
        tx.execute(
            "UPDATE guild_profiles SET is_active = 1 WHERE id = ?1",
            params![profile_id],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn delete_guild_profile(&self, profile_id: &str) -> Result<(), StorageError> {
        let conn = self.conn.lock().map_err(|_| StorageError::LockPoisoned)?;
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
        let mut conn = self.conn.lock().map_err(|_| StorageError::LockPoisoned)?;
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
        let conn = self.conn.lock().map_err(|_| StorageError::LockPoisoned)?;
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
        let conn = self.conn.lock().map_err(|_| StorageError::LockPoisoned)?;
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
        let conn = self.conn.lock().map_err(|_| StorageError::LockPoisoned)?;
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
        let conn = self.conn.lock().map_err(|_| StorageError::LockPoisoned)?;
        let affected = conn.execute("DELETE FROM split_records WHERE id = ?1", params![id])?;
        Ok(affected > 0)
    }

    pub fn save_ping_split(&self, record: &PingSplitRecord) -> Result<(), StorageError> {
        let conn = self.conn.lock().map_err(|_| StorageError::LockPoisoned)?;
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
        let conn = self.conn.lock().map_err(|_| StorageError::LockPoisoned)?;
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
        let conn = self.conn.lock().map_err(|_| StorageError::LockPoisoned)?;
        let affected = conn.execute("DELETE FROM ping_splits WHERE id = ?1", params![id])?;
        Ok(affected > 0)
    }

    pub fn upsert_regear_reviews(&self, records: &[RegearReviewRecord]) -> Result<(), StorageError> {
        let mut conn = self.conn.lock().map_err(|_| StorageError::LockPoisoned)?;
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
        let conn = self.conn.lock().map_err(|_| StorageError::LockPoisoned)?;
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
        let conn = self.conn.lock().map_err(|_| StorageError::LockPoisoned)?;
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
        let conn = self.conn.lock().map_err(|_| StorageError::LockPoisoned)?;
        let placeholders = (0..item_ids.len())
            .map(|idx| format!("?{}", idx + 2))
            .collect::<Vec<_>>()
            .join(", ");
        let sql = format!(
            "SELECT server, item_id, city, quality, sell_price_min, sell_price_min_date,
                    buy_price_max, buy_price_max_date, fetched_at
             FROM price_cache
             WHERE server = ?1 AND item_id IN ({placeholders})"
        );
        let mut stmt = conn.prepare(&sql)?;
        let mut params_vec: Vec<rusqlite::types::Value> = Vec::with_capacity(item_ids.len() + 1);
        params_vec.push(rusqlite::types::Value::Text(server.as_str().to_string()));
        for id in item_ids {
            params_vec.push(rusqlite::types::Value::Text(id.clone()));
        }

        let rows = stmt.query_map(rusqlite::params_from_iter(params_vec), |row| {
            let srv: String = row.get(0)?;
            Ok(PriceCacheEntry {
                server: AlbionServer::from_code(&srv),
                item_id: row.get(1)?,
                city: row.get(2)?,
                quality: row.get::<_, i32>(3)? as u8,
                sell_price_min: row.get(4)?,
                sell_price_min_date: row.get(5)?,
                buy_price_max: row.get(6)?,
                buy_price_max_date: row.get(7)?,
                fetched_at: row.get(8)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    pub fn upsert_cached_prices(&self, entries: &[PriceCacheEntry]) -> Result<(), StorageError> {
        let mut conn = self.conn.lock().map_err(|_| StorageError::LockPoisoned)?;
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
        let conn = self.conn.lock().map_err(|_| StorageError::LockPoisoned)?;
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
        let conn = self.conn.lock().map_err(|_| StorageError::LockPoisoned)?;
        let deleted = conn.execute("DELETE FROM price_cache", [])?;
        Ok(deleted)
    }

    /// Estimates a single item's unit silver value from the local SQLite price cache.
    /// Prefers exact `(server, item_id, quality)` non-zero sell prices, falling back to any cached
    /// quality, buy orders, or the base item ID if enchanted quotes are not cached yet.
    pub fn estimate_item_silver(&self, server: AlbionServer, item_id: &str, quality: u8) -> i64 {
        let upper = item_id.trim().to_ascii_uppercase();
        if upper.is_empty() {
            return 0;
        }
        let mut candidates = vec![upper.clone()];
        if let Some((base, _)) = upper.split_once('@') {
            let clean_base = base
                .strip_suffix("_LEVEL1")
                .or_else(|| base.strip_suffix("_LEVEL2"))
                .or_else(|| base.strip_suffix("_LEVEL3"))
                .or_else(|| base.strip_suffix("_LEVEL4"))
                .unwrap_or(base)
                .to_string();
            if !clean_base.is_empty() && clean_base != upper {
                candidates.push(clean_base);
            }
        }

        let entries = match self.get_cached_prices(server, &candidates) {
            Ok(rows) if !rows.is_empty() => rows,
            _ => return 0,
        };

        let pick_best = |filter_item: &str, exact_quality: Option<u8>| -> i64 {
            let mut sells: Vec<i64> = entries
                .iter()
                .filter(|e| {
                    e.item_id == filter_item
                        && exact_quality.is_none_or(|q| e.quality == q)
                        && e.sell_price_min > 0
                })
                .map(|e| e.sell_price_min)
                .collect();
            if !sells.is_empty() {
                sells.sort_unstable();
                return sells[sells.len() / 2];
            }
            let mut buys: Vec<i64> = entries
                .iter()
                .filter(|e| {
                    e.item_id == filter_item
                        && exact_quality.is_none_or(|q| e.quality == q)
                        && e.buy_price_max > 0
                })
                .map(|e| e.buy_price_max)
                .collect();
            if !buys.is_empty() {
                buys.sort_unstable();
                return buys[buys.len() / 2];
            }
            0
        };

        let q = quality.clamp(1, 5);
        for candidate in &candidates {
            let exact = pick_best(candidate, Some(q));
            if exact > 0 {
                return exact;
            }
            let any_q = pick_best(candidate, None);
            if any_q > 0 {
                return any_q;
            }
        }
        0
    }

    pub fn save_marketplace_listing(
        &self,
        listing: &MarketplaceListingRecord,
    ) -> Result<(), StorageError> {
        let conn = self.conn.lock().map_err(|_| StorageError::LockPoisoned)?;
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
        let conn = self.conn.lock().map_err(|_| StorageError::LockPoisoned)?;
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
        let conn = self.conn.lock().map_err(|_| StorageError::LockPoisoned)?;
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
        let conn = self.conn.lock().map_err(|_| StorageError::LockPoisoned)?;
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
        let conn = self.conn.lock().map_err(|_| StorageError::LockPoisoned)?;
        let affected = conn.execute(
            "DELETE FROM marketplace_comments WHERE id = ?1",
            params![id],
        )?;
        Ok(affected > 0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrations_and_crud_work_in_memory() {
        let db = Database::open_in_memory().expect("in-memory sqlite should open");
        let profiles = db.list_guild_profiles().expect("list profiles");
        assert_eq!(profiles.len(), 1);
        assert_eq!(profiles[0].name, "Pandora Guild");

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
            discord_markdown: "**Pandora · World Boss · 20:00 UTC**".to_string(),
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
            discord_markdown: "**Pandora · Ava 8.2 · 22:00 UTC** (Avaloniana)".to_string(),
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
            discord_markdown: "**Pandora · CTA Castillo**".to_string(),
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
            discord_markdown: "**Pandora**".to_string(),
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
            seller_name: "giomarhuacho".to_string(),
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
}
