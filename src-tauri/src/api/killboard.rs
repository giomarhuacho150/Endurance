use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use thiserror::Error;
use uuid::Uuid;

use crate::api::catalog::{parse_tier_from_item_id, ItemCatalog};
use crate::api::gameinfo::{self, KillAssist, KillGroupMember};
use crate::core::config::AlbionServer;
use crate::economy::chest_parser::normalize_key;
use crate::storage::db::{Database, RegearReviewRecord, StorageError};

const GUILD_SEARCH_CACHE_TTL_SECS: u64 = 300;
const MAX_GUILD_SEARCH_CACHE_ENTRIES: usize = 64;
/// Increment whenever `PlayerProfileSnapshot` gains new Killboard fields (e.g. `victim_inventory`, `Food`, `Potion`)
/// so stale SQLite snapshots automatically trigger a fresh background sync on first load.
pub const SNAPSHOT_SCHEMA_VERSION: u32 = 4;

#[derive(Debug, Error)]
pub enum KillboardError {
    #[error("No se pudo conectar con los servidores de Albion. Comprueba tu conexión e inténtalo de nuevo.")]
    Http(#[from] reqwest::Error),
    #[error("{}", format_http_status_es(*.0))]
    HttpStatus(u16),
    #[error("No se pudieron leer los datos guardados.")]
    Storage(#[from] StorageError),
    #[error("El servidor de Albion devolvió una respuesta temporalmente incompleta. Inténtalo de nuevo en unos segundos.")]
    Json(#[from] serde_json::Error),
    #[error("{0}")]
    UnexpectedResponse(String),
    #[error("Fecha UTC inválida: {0}")]
    InvalidUtcTimestamp(String),
    #[error("Selecciona primero un gremio válido para cargar sus bajas")]
    MissingGuildFilter,
    #[error("No se encontró el personaje '{0}' en esa región")]
    PlayerNotFound(String),
}

fn format_http_status_es(code: u16) -> String {
    match code {
        429 => "Demasiadas consultas seguidas al servidor de Albion. Espera unos segundos e inténtalo de nuevo.".to_string(),
        500..=599 => "El servidor de Albion de esta región está ocupado temporalmente. Inténtalo de nuevo en unos segundos.".to_string(),
        _ => format!("El servidor de Albion no pudo completar la consulta (HTTP {code})."),
    }
}

fn parse_json_bytes_safely<T: serde::de::DeserializeOwned>(bytes: &[u8]) -> Result<T, KillboardError> {
    let trimmed = bytes.trim_ascii();
    if trimmed.is_empty() || trimmed.starts_with(b"<") {
        return Err(KillboardError::UnexpectedResponse(
            "El servidor de Albion devolvió una respuesta temporalmente incompleta. Inténtalo de nuevo en unos segundos.".to_string(),
        ));
    }
    serde_json::from_slice::<T>(trimmed).map_err(KillboardError::Json)
}

async fn decode_killboard_json<T: serde::de::DeserializeOwned>(
    resp: reqwest::Response,
) -> Result<T, KillboardError> {
    let bytes = super::http::json_bytes(resp, 32 * 1024 * 1024)
        .await.map_err(|e| KillboardError::UnexpectedResponse(e.into()))?;
    parse_json_bytes_safely::<T>(&bytes)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RegearRole {
    Tank,
    Healer,
    Support,
    MeleeDps,
    RangedDps,
    Battlemount,
    Unknown,
}

impl RegearRole {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Tank => "tank",
            Self::Healer => "healer",
            Self::Support => "support",
            Self::MeleeDps => "melee_dps",
            Self::RangedDps => "ranged_dps",
            Self::Battlemount => "battlemount",
            Self::Unknown => "unknown",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GuildSearchHit {
    pub id: String,
    pub name: String,
    pub alliance_name: Option<String>,
    pub kill_fame: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlayerSearchHit {
    pub id: String,
    pub name: String,
    pub guild_id: Option<String>,
    pub guild_name: Option<String>,
    pub alliance_name: Option<String>,
    pub kill_fame: i64,
    pub death_fame: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct VictimInventoryItem {
    pub type_id: String,
    #[serde(default)]
    pub name_es: String,
    #[serde(default)]
    pub name_en: String,
    #[serde(default)]
    pub quality: u8,
    #[serde(default)]
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlayerCombatEntry {
    pub event_id: i64,
    pub timestamp: String,
    /// `"kill"` or `"death"`
    pub outcome: String,
    pub opponent_name: String,
    pub opponent_guild: String,
    pub opponent_alliance: String,
    pub player_weapon: Option<String>,
    pub player_weapon_quality: u8,
    pub opponent_weapon: Option<String>,
    pub opponent_weapon_quality: u8,
    pub player_item_power: i64,
    pub opponent_item_power: i64,
    pub fame: i64,
    pub participants_count: u32,
    #[serde(default)]
    pub reported_participants: u32,
    #[serde(default)]
    pub assists: Vec<KillAssist>,
    #[serde(default)]
    pub group_members: Vec<KillGroupMember>,
    pub player_equipment: KillboardEquipment,
    #[serde(default)]
    pub opponent_equipment: KillboardEquipment,
    #[serde(default)]
    pub victim_inventory: Vec<VictimInventoryItem>,
    #[serde(default)]
    pub estimated_gear_value: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct PlayerPveBreakdown {
    #[serde(default)]
    pub total: i64,
    #[serde(default)]
    pub royal: Option<i64>,
    #[serde(default)]
    pub outlands: i64,
    #[serde(default)]
    pub avalon: i64,
    #[serde(default)]
    pub mists: i64,
    #[serde(default)]
    pub hellgate: i64,
    #[serde(default)]
    pub corrupted_dungeon: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct PlayerLifetimeStats {
    #[serde(default)]
    pub pve: PlayerPveBreakdown,
    #[serde(default)]
    pub gathering_total: i64,
    #[serde(default)]
    pub crafting_total: i64,
    #[serde(default)]
    pub fishing_fame: i64,
    #[serde(default)]
    pub farming_fame: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlayerProfileSnapshot {
    #[serde(default)]
    pub schema_version: u32,
    pub server: AlbionServer,
    pub player_id: String,
    pub name: String,
    pub guild_id: Option<String>,
    pub guild_name: Option<String>,
    pub alliance_name: Option<String>,
    #[serde(default, rename = "allianceTag", alias = "alliance_tag")]
    pub alliance_tag: Option<String>,
    pub kill_fame: i64,
    pub death_fame: i64,
    #[serde(default)]
    pub pve_fame: i64,
    #[serde(default)]
    pub lifetime_stats: PlayerLifetimeStats,
    pub fame_ratio: f64,
    pub recent_kills: usize,
    pub recent_deaths: usize,
    pub latest_item_power: i64,
    pub latest_equipment: KillboardEquipment,
    pub combats: Vec<PlayerCombatEntry>,
    pub synced_at_utc: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct EquipmentSlot {
    #[serde(rename = "Type", default, deserialize_with = "de_lossy_string")]
    pub item_type: String,
    #[serde(rename = "Quality", default, deserialize_with = "de_lossy_u8")]
    pub quality: u8,
    #[serde(rename = "Count", default, deserialize_with = "de_lossy_i64")]
    pub count: i64,
}

fn null_default<'de, D, T: Deserialize<'de> + Default>(deserializer: D) -> Result<T, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(Option::<T>::deserialize(deserializer)?.unwrap_or_default())
}

fn de_lossy_string<'de, D>(deserializer: D) -> Result<String, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let val = Option::<serde_json::Value>::deserialize(deserializer)?;
    Ok(match val {
        Some(serde_json::Value::String(s)) => s,
        Some(serde_json::Value::Number(n)) => n.to_string(),
        _ => String::new(),
    })
}

fn de_lossy_opt_string<'de, D>(deserializer: D) -> Result<Option<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let val = Option::<serde_json::Value>::deserialize(deserializer)?;
    Ok(match val {
        Some(serde_json::Value::String(s)) => Some(s),
        Some(serde_json::Value::Number(n)) => Some(n.to_string()),
        _ => None,
    })
}

fn de_lossy_i64<'de, D>(deserializer: D) -> Result<i64, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let val = Option::<serde_json::Value>::deserialize(deserializer)?;
    Ok(match val {
        Some(serde_json::Value::Number(n)) => n
            .as_i64()
            .or_else(|| n.as_u64().and_then(|u| i64::try_from(u).ok()))
            .or_else(|| n.as_f64().filter(|f| f.is_finite()).map(|f| f.round() as i64))
            .unwrap_or(0),
        Some(serde_json::Value::String(s)) => s
            .trim()
            .parse::<i64>()
            .ok()
            .or_else(|| s.trim().parse::<f64>().ok().filter(|n| n.is_finite()).map(|f| f.round() as i64))
            .unwrap_or(0),
        _ => 0,
    })
}

fn de_lossy_opt_i64<'de, D>(deserializer: D) -> Result<Option<i64>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let val = Option::<serde_json::Value>::deserialize(deserializer)?;
    Ok(match val {
        Some(serde_json::Value::Number(n)) => n
            .as_i64()
            .or_else(|| n.as_u64().and_then(|u| i64::try_from(u).ok()))
            .or_else(|| n.as_f64().filter(|f| f.is_finite()).map(|f| f.round() as i64)),
        Some(serde_json::Value::String(s)) => s
            .trim()
            .parse::<i64>()
            .ok()
            .or_else(|| s.trim().parse::<f64>().ok().filter(|f| f.is_finite()).map(|f| f.round() as i64)),
        _ => None,
    })
}

fn de_lossy_f64<'de, D>(deserializer: D) -> Result<f64, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let val = Option::<serde_json::Value>::deserialize(deserializer)?;
    Ok(match val {
        Some(serde_json::Value::Number(n)) => n.as_f64().filter(|f| f.is_finite()).unwrap_or(0.0),
        Some(serde_json::Value::String(s)) => s
            .trim()
            .parse::<f64>()
            .ok()
            .filter(|f| f.is_finite())
            .unwrap_or(0.0),
        _ => 0.0,
    })
}

fn de_lossy_opt_f64<'de, D>(deserializer: D) -> Result<Option<f64>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let val = Option::<serde_json::Value>::deserialize(deserializer)?;
    Ok(match val {
        Some(serde_json::Value::Number(n)) => n.as_f64().filter(|f| f.is_finite()),
        Some(serde_json::Value::String(s)) => {
            s.trim().parse::<f64>().ok().filter(|f| f.is_finite())
        }
        _ => None,
    })
}

fn de_lossy_u32<'de, D>(deserializer: D) -> Result<u32, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let n = de_lossy_i64(deserializer)?;
    Ok(u32::try_from(n.max(0)).unwrap_or(u32::MAX))
}

fn de_lossy_u8<'de, D>(deserializer: D) -> Result<u8, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let n = de_lossy_i64(deserializer)?;
    Ok(u8::try_from(n.clamp(0, i64::from(u8::MAX))).unwrap_or(0))
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct KillboardEquipment {
    #[serde(rename = "MainHand")]
    pub main_hand: Option<EquipmentSlot>,
    #[serde(rename = "OffHand")]
    pub off_hand: Option<EquipmentSlot>,
    #[serde(rename = "Head")]
    pub head: Option<EquipmentSlot>,
    #[serde(rename = "Armor")]
    pub armor: Option<EquipmentSlot>,
    #[serde(rename = "Shoes")]
    pub shoes: Option<EquipmentSlot>,
    #[serde(rename = "Cape")]
    pub cape: Option<EquipmentSlot>,
    #[serde(rename = "Bag")]
    pub bag: Option<EquipmentSlot>,
    #[serde(rename = "Mount")]
    pub mount: Option<EquipmentSlot>,
    #[serde(rename = "Food", default)]
    pub food: Option<EquipmentSlot>,
    #[serde(rename = "Potion", default)]
    pub potion: Option<EquipmentSlot>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct KillboardActor {
    #[serde(rename = "Id", default, deserialize_with = "de_lossy_string")]
    pub id: String,
    #[serde(rename = "Name", default, deserialize_with = "de_lossy_string")]
    pub name: String,
    #[serde(rename = "GuildId", default, deserialize_with = "de_lossy_string")]
    pub guild_id: String,
    #[serde(rename = "GuildName", default, deserialize_with = "de_lossy_string")]
    pub guild_name: String,
    #[serde(rename = "AllianceName", default, deserialize_with = "de_lossy_string")]
    pub alliance_name: String,
    #[serde(rename = "AllianceTag", default, deserialize_with = "de_lossy_string")]
    pub alliance_tag: String,
    #[serde(
        rename = "AverageItemPower",
        default,
        deserialize_with = "de_lossy_f64"
    )]
    pub average_item_power: f64,
    #[serde(rename = "Equipment", default, deserialize_with = "null_default")]
    pub equipment: KillboardEquipment,
    #[serde(rename = "Inventory", default, deserialize_with = "null_default")]
    pub inventory: Vec<Option<EquipmentSlot>>,
    #[serde(
        rename = "DamageDone",
        alias = "damageDone",
        default,
        deserialize_with = "de_lossy_opt_f64"
    )]
    pub damage_done: Option<f64>,
    #[serde(
        rename = "SupportHealingDone",
        alias = "HealingDone",
        alias = "supportHealingDone",
        default,
        deserialize_with = "de_lossy_opt_f64"
    )]
    pub healing_done: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KillboardEventRaw {
    #[serde(rename = "EventId", default, deserialize_with = "de_lossy_i64")]
    pub event_id: i64,
    #[serde(rename = "TimeStamp", default, deserialize_with = "de_lossy_string")]
    pub timestamp: String,
    #[serde(rename = "BattleId", default, deserialize_with = "de_lossy_i64")]
    pub battle_id: i64,
    #[serde(
        rename = "TotalVictimKillFame",
        default,
        deserialize_with = "de_lossy_i64"
    )]
    pub total_victim_kill_fame: i64,
    #[serde(
        rename = "numberOfParticipants",
        alias = "NumberOfParticipants",
        default,
        deserialize_with = "de_lossy_u32"
    )]
    pub number_of_participants: u32,
    #[serde(
        rename = "groupMemberCount",
        alias = "GroupMemberCount",
        default,
        deserialize_with = "de_lossy_u32"
    )]
    pub group_member_count: u32,
    #[serde(rename = "Killer", default, deserialize_with = "null_default")]
    pub killer: KillboardActor,
    #[serde(rename = "Victim", default, deserialize_with = "null_default")]
    pub victim: KillboardActor,
    #[serde(
        rename = "Participants",
        alias = "participants",
        default,
        deserialize_with = "super::http::de_vec_skip_invalid"
    )]
    pub participants: Vec<KillboardActor>,
    #[serde(
        rename = "GroupMembers",
        alias = "groupMembers",
        default,
        deserialize_with = "super::http::de_vec_skip_invalid"
    )]
    pub group_members: Vec<KillGroupMember>,
}

#[derive(Debug, Clone, Deserialize)]
struct SearchApiResponse {
    #[serde(default, deserialize_with = "super::http::de_vec_skip_invalid")]
    guilds: Vec<SearchGuildRaw>,
    #[serde(default, deserialize_with = "super::http::de_vec_skip_invalid")]
    players: Vec<SearchPlayerRaw>,
}

#[derive(Debug, Clone, Deserialize)]
struct SearchPlayerRaw {
    #[serde(rename = "Id", default, deserialize_with = "de_lossy_string")]
    id: String,
    #[serde(rename = "Name", default, deserialize_with = "de_lossy_string")]
    name: String,
    #[serde(rename = "GuildId", default, deserialize_with = "de_lossy_opt_string")]
    guild_id: Option<String>,
    #[serde(rename = "GuildName", default, deserialize_with = "de_lossy_opt_string")]
    guild_name: Option<String>,
    #[serde(rename = "AllianceName", default, deserialize_with = "de_lossy_opt_string")]
    alliance_name: Option<String>,
    #[serde(rename = "KillFame", default, deserialize_with = "de_lossy_i64")]
    kill_fame: i64,
    #[serde(rename = "DeathFame", default, deserialize_with = "de_lossy_i64")]
    death_fame: i64,
}

#[derive(Debug, Clone, Default, Deserialize)]
struct PveStatisticsRaw {
    #[serde(rename = "Total", default, deserialize_with = "de_lossy_i64")]
    total: i64,
    #[serde(rename = "Royal", default, deserialize_with = "de_lossy_opt_i64")]
    royal: Option<i64>,
    #[serde(rename = "Outlands", default, deserialize_with = "de_lossy_i64")]
    outlands: i64,
    #[serde(rename = "Avalon", default, deserialize_with = "de_lossy_i64")]
    avalon: i64,
    #[serde(rename = "Mists", default, deserialize_with = "de_lossy_i64")]
    mists: i64,
    #[serde(rename = "Hellgate", default, deserialize_with = "de_lossy_i64")]
    hellgate: i64,
    #[serde(rename = "CorruptedDungeon", default, deserialize_with = "de_lossy_i64")]
    corrupted_dungeon: i64,
}

#[derive(Debug, Clone, Default, Deserialize)]
struct GatheringTotalRaw {
    #[serde(rename = "Total", default, deserialize_with = "de_lossy_i64")]
    total: i64,
}

#[derive(Debug, Clone, Default, Deserialize)]
struct GatheringStatisticsRaw {
    #[serde(rename = "All", default)]
    all: Option<GatheringTotalRaw>,
}

#[derive(Debug, Clone, Default, Deserialize)]
struct CraftingStatisticsRaw {
    #[serde(rename = "Total", default, deserialize_with = "de_lossy_i64")]
    total: i64,
}

#[derive(Debug, Clone, Default, Deserialize)]
struct LifetimeStatisticsRaw {
    #[serde(rename = "PvE", default)]
    pve: Option<PveStatisticsRaw>,
    #[serde(rename = "Gathering", default)]
    gathering: Option<GatheringStatisticsRaw>,
    #[serde(rename = "Crafting", default)]
    crafting: Option<CraftingStatisticsRaw>,
    #[serde(rename = "FishingFame", default, deserialize_with = "de_lossy_i64")]
    fishing_fame: i64,
    #[serde(rename = "FarmingFame", default, deserialize_with = "de_lossy_i64")]
    farming_fame: i64,
}

#[derive(Debug, Clone, Deserialize)]
struct PlayerDetailRaw {
    #[serde(rename = "Id", default, deserialize_with = "de_lossy_string")]
    id: String,
    #[serde(rename = "Name", default, deserialize_with = "de_lossy_string")]
    name: String,
    #[serde(rename = "GuildId", default, deserialize_with = "de_lossy_opt_string")]
    guild_id: Option<String>,
    #[serde(rename = "GuildName", default, deserialize_with = "de_lossy_opt_string")]
    guild_name: Option<String>,
    #[serde(rename = "AllianceName", default, deserialize_with = "de_lossy_opt_string")]
    alliance_name: Option<String>,
    #[serde(rename = "AllianceTag", default, deserialize_with = "de_lossy_opt_string")]
    alliance_tag: Option<String>,
    #[serde(rename = "KillFame", default, deserialize_with = "de_lossy_i64")]
    kill_fame: i64,
    #[serde(rename = "DeathFame", default, deserialize_with = "de_lossy_i64")]
    death_fame: i64,
    #[serde(rename = "FameRatio", default, deserialize_with = "de_lossy_f64")]
    fame_ratio: f64,
    #[serde(rename = "LifetimeStatistics", default)]
    lifetime_statistics: Option<LifetimeStatisticsRaw>,
}

#[derive(Debug, Clone, Deserialize)]
struct SearchGuildRaw {
    #[serde(rename = "Id", default, deserialize_with = "de_lossy_string")]
    id: String,
    #[serde(rename = "Name", default, deserialize_with = "de_lossy_string")]
    name: String,
    #[serde(rename = "AllianceName", default, deserialize_with = "de_lossy_opt_string")]
    alliance_name: Option<String>,
    #[serde(rename = "KillFame", default, deserialize_with = "de_lossy_i64")]
    kill_fame: i64,
}

#[derive(Debug, Clone, Deserialize)]
struct GuildMemberRaw {
    #[serde(rename = "Name", default, deserialize_with = "de_lossy_string")]
    name: String,
}

#[derive(Debug, Clone, Deserialize)]
struct BattleRaw {
    #[serde(default, deserialize_with = "de_lossy_i64")]
    id: i64,
    #[serde(rename = "startTime", default, deserialize_with = "de_lossy_string")]
    start_time: String,
    #[serde(rename = "endTime", default, deserialize_with = "de_lossy_string")]
    end_time: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RegearFetchResponse {
    pub reviews: Vec<RegearReviewRecord>,
    pub fetched_events: usize,
    pub matched_deaths: usize,
    pub warning: Option<String>,
}

/// Automatically classifies a player's CTA role from equipped Mount, MainHand, and Armor.
pub fn classify_role(equipment: &KillboardEquipment) -> RegearRole {
    if let Some(ref mount) = equipment.mount {
        let m = mount.item_type.to_ascii_uppercase();
        if m.contains("MOUNT_BATTLE")
            || m.contains("_BATTLE")
            || m.contains("COMMAND_MAMMOTH")
            || m.contains("MAMMOTH_BATTLE")
            || m.contains("BEHEMOTH")
            || m.contains("JUGGERNAUT")
            || m.contains("CHARIOT")
            || m.contains("BASILISK")
            || m.contains("BATTLE_RHINO")
            || m.contains("EAGLE")
            || m.contains("BALLISTA")
            || m.contains("PHALANX_BEETLE")
            || m.contains("COLOSSUS_BEETLE")
        {
            return RegearRole::Battlemount;
        }
    }

    let weapon = equipment
        .main_hand
        .as_ref()
        .map(|s| s.item_type.to_ascii_uppercase())
        .unwrap_or_default();
    let armor = equipment
        .armor
        .as_ref()
        .map(|s| s.item_type.to_ascii_uppercase())
        .unwrap_or_default();

    // Healers
    if weapon.contains("HOLYSTAFF") || weapon.contains("NATURESTAFF") {
        return RegearRole::Healer;
    }

    // Arcane / Enigmatic / Locus / Oathkeepers / Lifecurse / Shadowcaller / Rootbound support
    if weapon.contains("ARCANESTAFF")
        || weapon.contains("ENIGMATIC")
        || weapon.contains("LOCUS")
        || weapon.contains("OATHKEEPER")
        || weapon.contains("CURSEDSTAFF_AVALON")
        || weapon.contains("SHAPESHIFTER_KEEPER")
    {
        return RegearRole::Support;
    }

    // Tanks (Maces, Hammers, Quarterstaves, or Plate-heavy defensive callers)
    if weapon.contains("_MACE")
        || weapon.contains("HAMMER")
        || weapon.contains("RAM_KEEPER")
        || weapon.contains("QUARTERSTAFF")
        || weapon.contains("SOULSCYTHE")
        || (armor.contains("ARMOR_PLATE") && weapon.contains("IRONCLAD"))
    {
        return RegearRole::Tank;
    }

    // Ranged DPS
    if weapon.contains("BOW")
        || weapon.contains("CROSSBOW")
        || weapon.contains("FIRESTAFF")
        || weapon.contains("FROSTSTAFF")
        || weapon.contains("CURSEDSTAFF")
    {
        return RegearRole::RangedDps;
    }

    // Melee DPS
    if weapon.contains("SWORD")
        || weapon.contains("CLEAVER")
        || weapon.contains("AXE")
        || weapon.contains("SCYTHE")
        || weapon.contains("DAGGER")
        || weapon.contains("SPEAR")
        || weapon.contains("KNUCKLES")
        || weapon.contains("HALBERD")
        || weapon.contains("SHAPESHIFTER")
    {
        return RegearRole::MeleeDps;
    }

    if armor.contains("ARMOR_PLATE") {
        return RegearRole::Tank;
    }

    RegearRole::Unknown
}

pub fn parse_utc_bound(raw: &str) -> Result<DateTime<Utc>, KillboardError> {
    let trimmed = raw.trim();
    if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
        return Ok(dt.with_timezone(&Utc));
    }
    if let Ok(ndt) = chrono::NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%dT%H:%M") {
        return Ok(ndt.and_utc());
    }
    if let Ok(ndt) = chrono::NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M:%S") {
        return Ok(ndt.and_utc());
    }
    if let Ok(ndt) = chrono::NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M") {
        return Ok(ndt.and_utc());
    }
    Err(KillboardError::InvalidUtcTimestamp(trimmed.to_string()))
}

pub fn event_to_regear_review(
    ev: &KillboardEventRaw,
    server: AlbionServer,
    guild_profile_id: Option<String>,
    assist_threshold: u32,
    role_allowances: &BTreeMap<String, i64>,
) -> RegearReviewRecord {
    let assists_count = ev
        .number_of_participants
        .max(ev.participants.len() as u32)
        .max(1);
    let is_gank_alert = assists_count < assist_threshold;
    let role = classify_role(&ev.victim.equipment);
    let role_str = role.as_str().to_string();
    let estimated_regear_silver = role_allowances.get(&role_str).copied().unwrap_or(0);
    let item_power = ev.victim.average_item_power.round() as i64;
    let payload_json = serde_json::to_string(ev).unwrap_or_else(|_| "{}".to_string());

    RegearReviewRecord {
        id: Uuid::new_v4().to_string(),
        guild_profile_id,
        kill_event_id: ev.event_id,
        server,
        victim_name: ev.victim.name.clone(),
        guild_name: ev.victim.guild_name.clone(),
        event_time_utc: ev.timestamp.clone(),
        assists_count,
        is_gank_alert,
        detected_role: role_str,
        item_power,
        estimated_regear_silver,
        status: "pending".to_string(),
        reviewer_notes: String::new(),
        payload_json,
        updated_at: Utc::now().to_rfc3339(),
    }
}

#[derive(Debug, Clone)]
pub struct RegearFilterCriteria<'a> {
    pub server: AlbionServer,
    pub guild_id: Option<&'a str>,
    pub guild_name: Option<&'a str>,
    pub start_utc: Option<&'a str>,
    pub end_utc: Option<&'a str>,
    pub assist_threshold: u32,
    pub guild_profile_id: Option<String>,
    pub role_allowances: &'a BTreeMap<String, i64>,
}

pub fn filter_and_convert_events(
    events: &[KillboardEventRaw],
    criteria: &RegearFilterCriteria<'_>,
    start_utc: Option<DateTime<Utc>>,
    end_utc: Option<DateTime<Utc>>,
) -> Vec<RegearReviewRecord> {
    let norm_guild_name = criteria
        .guild_name
        .map(normalize_key)
        .filter(|s| !s.is_empty());
    let norm_guild_id = criteria.guild_id.map(str::trim).filter(|s| !s.is_empty());
    let mut seen_ids = HashSet::new();
    let mut out = Vec::new();

    for ev in events {
        if !seen_ids.insert(ev.event_id) {
            continue;
        }
        let guild_matches = match (norm_guild_id, &norm_guild_name) {
            (Some(gid), _) if !ev.victim.guild_id.is_empty() => {
                ev.victim.guild_id.eq_ignore_ascii_case(gid)
                    || norm_guild_name
                        .as_deref()
                        .is_some_and(|gn| normalize_key(&ev.victim.guild_name) == gn)
            }
            (_, Some(gn)) => normalize_key(&ev.victim.guild_name) == *gn,
            (Some(_), None) => false,
            (None, None) => true,
        };
        if !guild_matches {
            continue;
        }

        if let Ok(ts) = DateTime::parse_from_rfc3339(&ev.timestamp) {
            let utc_ts = ts.with_timezone(&Utc);
            if start_utc.is_some_and(|s| utc_ts < s) || end_utc.is_some_and(|e| utc_ts > e) {
                continue;
            }
        }

        out.push(event_to_regear_review(
            ev,
            criteria.server,
            criteria.guild_profile_id.clone(),
            criteria.assist_threshold,
            criteria.role_allowances,
        ));
    }

    out
}

type GuildSearchCacheKey = (AlbionServer, String);

pub struct KillboardClient {
    http: Client,
    guild_search_cache: Mutex<HashMap<GuildSearchCacheKey, (Instant, Vec<GuildSearchHit>)>>,
}

impl Default for KillboardClient {
    fn default() -> Self {
        Self::new()
    }
}

impl KillboardClient {
    pub fn new() -> Self {
        let http = Client::builder()
            .default_headers(super::http::json_headers())
            .user_agent(concat!(
                "Endurance/",
                env!("CARGO_PKG_VERSION"),
                " (+https://github.com/giomarhuacho150/Endurance)"
            ))
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(25))
            .pool_idle_timeout(Duration::from_secs(30))
            .build()
            .unwrap_or_else(|_| Client::new());
        Self {
            http,
            guild_search_cache: Mutex::new(HashMap::new()),
        }
    }

    async fn get_with_retry(
        &self,
        url: &str,
        query: &[(&str, &str)],
    ) -> Result<reqwest::Response, KillboardError> {
        let mut last_status: Option<u16> = None;
        let mut last_err: Option<reqwest::Error> = None;
        for (attempt, &backoff_ms) in [600_u64, 1400, 0].iter().enumerate() {
            let mut req = self.http.get(url);
            if !query.is_empty() {
                req = req.query(query);
            }
            match req.send().await {
                Ok(resp) if resp.status().is_success() => return Ok(resp),
                Ok(resp) => {
                    let code = resp.status().as_u16();
                    let retryable = code == 408 || code >= 500;
                    last_status = Some(code);
                    if !retryable || attempt == 2 {
                        return Err(KillboardError::HttpStatus(code));
                    }
                }
                Err(err) => {
                    last_err = Some(err);
                    if attempt == 2 {
                        break;
                    }
                }
            }
            if backoff_ms > 0 {
                tokio::time::sleep(Duration::from_millis(backoff_ms)).await;
            }
        }

        if let Some(err) = last_err {
            Err(KillboardError::Http(err))
        } else {
            Err(KillboardError::HttpStatus(last_status.unwrap_or(503)))
        }
    }

    pub async fn search_guilds(
        &self,
        server: AlbionServer,
        query: &str,
    ) -> Result<Vec<GuildSearchHit>, KillboardError> {
        let q = query.trim();
        if q.is_empty() {
            return Ok(Vec::new());
        }
        let cache_key = (server, q.to_ascii_lowercase());
        {
            let guard = self
                .guild_search_cache
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some((cached_at, hits)) = guard.get(&cache_key) {
                if cached_at.elapsed() < Duration::from_secs(GUILD_SEARCH_CACHE_TTL_SECS) {
                    return Ok(hits.clone());
                }
            }
        }

        let url = format!("{}/search", server.killboard_base_url());
        let resp = self.get_with_retry(&url, &[("q", q)]).await?;
        let parsed: SearchApiResponse = decode_killboard_json(resp).await?;
        let hits: Vec<GuildSearchHit> = parsed
            .guilds
            .into_iter()
            .filter(|g| !g.id.trim().is_empty() && !g.name.trim().is_empty())
            .map(|g| GuildSearchHit {
                id: g.id,
                name: g.name,
                alliance_name: g.alliance_name,
                kill_fame: g.kill_fame,
            })
            .collect();

        {
            let mut guard = self
                .guild_search_cache
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if guard.len() >= MAX_GUILD_SEARCH_CACHE_ENTRIES {
                guard.retain(|_, (cached_at, _)| {
                    cached_at.elapsed() < Duration::from_secs(GUILD_SEARCH_CACHE_TTL_SECS)
                });
                while guard.len() >= MAX_GUILD_SEARCH_CACHE_ENTRIES {
                    if let Some(oldest) = guard
                        .iter()
                        .min_by_key(|(_, (cached_at, _))| *cached_at)
                        .map(|(k, _)| k.clone())
                    {
                        guard.remove(&oldest);
                    } else {
                        break;
                    }
                }
            }
            guard.insert(cache_key, (Instant::now(), hits.clone()));
        }
        Ok(hits)
    }

    pub async fn session_kill_fame(
        &self, server: AlbionServer, id: &str, guild: bool, since: i64,
    ) -> Result<std::collections::BTreeMap<String, i64>, KillboardError> {
        if id.is_empty() || id.len() > 128 || !id.bytes().all(|c| c.is_ascii_alphanumeric() || b"-_=".contains(&c)) {
            return Err(KillboardError::UnexpectedResponse("ID inválido".into()));
        }
        let base = server.killboard_base_url();
        let url = if guild { format!("{base}/events") } else { format!("{base}/players/{id}/kills") };
        let mut totals = std::collections::BTreeMap::<String, i64>::new();
        let mut seen = std::collections::HashSet::new();
        for offset in (0..1000).step_by(50) {
            let start = offset.to_string();
            let query = [("guildId", id), ("limit", "50"), ("offset", start.as_str())];
            let response = self.get_with_retry(&url, if guild { &query } else { &[] }).await?;
            let events: Vec<KillboardEventRaw> = decode_killboard_json(response).await?;
            let mut last = events.len() < 50;
            let previous = seen.len();
            for event in events {
                let Ok(at) = chrono::DateTime::parse_from_rfc3339(&event.timestamp) else { continue };
                if at.timestamp_millis() < since {
                    last = true;
                    continue;
                }
                if !seen.insert(event.event_id) || (guild && event.killer.guild_id != id) { continue; }
                let mut credited = false;
                for member in event.group_members {
                    if let (Some(name), Some(fame)) = (member.name, member.fame) {
                        if fame > 0 && !name.is_empty() {
                            let total = totals.entry(name).or_default();
                            *total = total.saturating_add(fame);
                            credited = true;
                        }
                    }
                }
                if !credited && !event.killer.name.is_empty() && event.total_victim_kill_fame > 0 {
                    let total = totals.entry(event.killer.name).or_default();
                    *total = total.saturating_add(event.total_victim_kill_fame);
                }
            }
            if !guild || last || previous == seen.len() { break; }
        }
        Ok(totals)
    }

    pub async fn fetch_guild_members(
        &self,
        server: AlbionServer,
        guild_id: &str,
    ) -> Result<Vec<String>, KillboardError> {
        let gid = guild_id.trim();
        if gid.is_empty() || gid.len() > 128 || !gid.bytes().all(|c| c.is_ascii_alphanumeric() || b"-_=".contains(&c)) {
            return Err(KillboardError::MissingGuildFilter);
        }
        let url = format!("{}/guilds/{gid}/members", server.killboard_base_url());
        let resp = self.get_with_retry(&url, &[]).await?;
        let members: Vec<GuildMemberRaw> = decode_killboard_json(resp).await?;
        Ok(members
            .into_iter()
            .map(|m| m.name)
            .filter(|n| !n.trim().is_empty())
            .collect())
    }

    pub async fn fetch_cta_deaths(
        &self,
        db: &Database,
        criteria: &RegearFilterCriteria<'_>,
    ) -> Result<RegearFetchResponse, KillboardError> {
        let server = criteria.server;
        let clean_gid = criteria.guild_id.map(str::trim).filter(|s| !s.is_empty());
        let clean_gname = criteria
            .guild_name
            .map(str::trim)
            .filter(|s| {
                !s.is_empty()
                    && !s.eq_ignore_ascii_case("Endurance Guild")
                    && !s.eq_ignore_ascii_case("WhiteLedger Guild")
            });
        if clean_gid.is_none() && clean_gname.is_none() {
            return Err(KillboardError::MissingGuildFilter);
        }

        let start_utc = match criteria.start_utc.map(str::trim).filter(|s| !s.is_empty()) {
            Some(s) => Some(parse_utc_bound(s)?),
            None => None,
        };
        let end_utc = match criteria.end_utc.map(str::trim).filter(|s| !s.is_empty()) {
            Some(s) => Some(parse_utc_bound(s)?),
            None => None,
        };

        let mut collected_events: Vec<KillboardEventRaw> = Vec::new();
        let mut warning: Option<String> = None;

        // If guild_id is available, inspect recent guild battles overlapping the UTC window first.
        if let Some(gid) = clean_gid {
            let battles_url = super::battles::recent_battles_url(server, Some(gid), 0);
            match self.get_with_retry(&battles_url, &[]).await
            {
                Ok(resp) => {
                    if let Ok(mut battles) = decode_killboard_json::<Vec<BattleRaw>>(resp).await {
                        battles.sort_by_cached_key(|b| std::cmp::Reverse((
                            DateTime::parse_from_rfc3339(&b.end_time)
                                .or_else(|_| DateTime::parse_from_rfc3339(&b.start_time)).ok(),
                            b.id,
                        )));
                        let mut remaining = 15;
                        for battle in battles.into_iter().filter(|b| b.id > 0) {
                            let battle_overlaps = {
                                let b_start = DateTime::parse_from_rfc3339(&battle.start_time)
                                    .ok()
                                    .map(|d| d.with_timezone(&Utc));
                                let b_end = DateTime::parse_from_rfc3339(&battle.end_time)
                                    .ok()
                                    .map(|d| d.with_timezone(&Utc));
                                let after_start = match (start_utc, b_end) {
                                    (Some(s), Some(be)) => be >= s,
                                    _ => true,
                                };
                                let before_end = match (end_utc, b_start) {
                                    (Some(e), Some(bs)) => bs <= e,
                                    _ => true,
                                };
                                after_start && before_end
                            };
                            if !battle_overlaps {
                                continue;
                            }

                            if remaining == 0 { break; }
                            remaining -= 1;
                            let ev_url = format!(
                                "{}/events/battle/{}",
                                server.killboard_base_url(),
                                battle.id
                            );
                            if let Ok(ev_resp) = self
                                .get_with_retry(&ev_url, &[("limit", "51"), ("offset", "0")])
                                .await
                            {
                                if let Ok(mut evs) =
                                    decode_killboard_json::<Vec<KillboardEventRaw>>(ev_resp).await
                                {
                                    collected_events.append(&mut evs);
                                } else {
                                    warning = Some("Albion devolvió bajas incompletas.".to_string());
                                }
                            } else {
                                warning = Some("No se pudieron consultar todas las bajas.".to_string());
                            }
                        }
                    } else {
                        warning = Some("Albion devolvió una lista de batallas incompleta.".to_string());
                    }
                }
                Err(KillboardError::HttpStatus(code)) => {
                    warning = Some(format!(
                        "El servidor de Albion no respondió al consultar batallas (HTTP {code}). Mostrando el registro guardado."
                    ));
                }
                Err(_) => {
                    warning = Some(
                        "Sin conexión con los servidores de Albion. Mostrando el registro guardado."
                            .to_string(),
                    );
                }
            }
        } else {
            // Fallback when only guild_name is provided: check recent global events feed.
            let events_url = format!("{}/events", server.killboard_base_url());
            match self
                .get_with_retry(&events_url, &[("limit", "51"), ("offset", "0")])
                .await
            {
                Ok(resp) => {
                    if let Ok(mut evs) =
                        decode_killboard_json::<Vec<KillboardEventRaw>>(resp).await
                    {
                        collected_events.append(&mut evs);
                    }
                }
                Err(KillboardError::HttpStatus(code)) => {
                    warning = Some(format!(
                        "El servidor de Albion no respondió (HTTP {code}). Selecciona el gremio en el buscador."
                    ));
                }
                Err(_) => {
                    warning = Some(
                        "Sin conexión con los servidores de Albion. Mostrando el registro guardado."
                            .to_string(),
                    );
                }
            }
        }

        let fetched_events = collected_events.len();
        let matched = filter_and_convert_events(&collected_events, criteria, start_utc, end_utc);
        let matched_deaths = matched.len();

        if !matched.is_empty() {
            db.upsert_regear_reviews(&matched)?;
        }

        let stored = db.list_regear_reviews(Some(server), 200)?;

        Ok(RegearFetchResponse {
            reviews: stored,
            fetched_events,
            matched_deaths,
            warning,
        })
    }

    pub async fn search_players(
        &self,
        server: AlbionServer,
        query: &str,
    ) -> Result<Vec<PlayerSearchHit>, KillboardError> {
        let q = query.trim();
        if q.is_empty() {
            return Ok(Vec::new());
        }
        let url = format!("{}/search", server.killboard_base_url());
        let resp = self.get_with_retry(&url, &[("q", q)]).await?;
        let parsed: SearchApiResponse = decode_killboard_json(resp).await?;
        Ok(parsed
            .players
            .into_iter()
            .filter(|p| !p.id.trim().is_empty() && !p.name.trim().is_empty())
            .map(|p| PlayerSearchHit {
                id: p.id,
                name: p.name,
                guild_id: p.guild_id.filter(|s| !s.trim().is_empty()),
                guild_name: p.guild_name.filter(|s| !s.trim().is_empty()),
                alliance_name: p.alliance_name.filter(|s| !s.trim().is_empty()),
                kill_fame: p.kill_fame,
                death_fame: p.death_fame,
            })
            .collect())
    }

    pub async fn sync_player_profile(
        &self,
        server: AlbionServer,
        nick: &str,
        known_player_id: Option<&str>,
    ) -> Result<PlayerProfileSnapshot, KillboardError> {
        let clean_nick = nick.trim();
        if clean_nick.is_empty() && known_player_id.is_none_or(|s| s.trim().is_empty()) {
            return Err(KillboardError::PlayerNotFound(String::new()));
        }

        let (player_id, matched_official_name) =
            if let Some(pid) = known_player_id.map(str::trim).filter(|s| !s.is_empty()) {
                (pid.to_string(), None)
            } else {
                let hits = self.search_players(server, clean_nick).await?;
                let exact = find_exact_player_hit(&hits, clean_nick)
                    .ok_or_else(|| KillboardError::PlayerNotFound(clean_nick.to_string()))?;
                (exact.id.clone(), Some(exact.name.clone()))
            };

        if player_id.len() > 128 || !player_id.bytes().all(|c| c.is_ascii_alphanumeric() || b"-_=".contains(&c)) {
            return Err(KillboardError::UnexpectedResponse("Personaje no válido.".into()));
        }
        let base = server.killboard_base_url();
        let detail_url = format!("{base}/players/{player_id}");
        let kills_url = format!("{base}/players/{player_id}/kills");
        let deaths_url = format!("{base}/players/{player_id}/deaths");

        let (detail_res, kills_res, deaths_res) = tokio::join!(
            self.get_with_retry(&detail_url, &[]),
            self.get_with_retry(&kills_url, &[]),
            self.get_with_retry(&deaths_url, &[]),
        );

        let detail_resp = detail_res?;
        let mut detail: PlayerDetailRaw = decode_killboard_json(detail_resp).await?;
        if detail.name.trim().is_empty() {
            if let Some(official) = matched_official_name {
                detail.name = official;
            }
        }

        if detail.id != player_id || detail.name.trim().is_empty() {
            return Err(KillboardError::UnexpectedResponse("El perfil recibido está incompleto.".into()));
        }

        let kills: Vec<KillboardEventRaw> = match kills_res {
            Ok(resp) => decode_killboard_json(resp).await.unwrap_or_default(),
            Err(_) => Vec::new(),
        };
        let deaths: Vec<KillboardEventRaw> = match deaths_res {
            Ok(resp) => decode_killboard_json(resp).await.unwrap_or_default(),
            Err(_) => Vec::new(),
        };

        Ok(build_player_snapshot(
            server,
            detail,
            &kills,
            &deaths,
            Utc::now().to_rfc3339(),
        ))
    }

    pub fn import_offline_events_json(
        db: &Database,
        raw_json: &str,
        criteria: &RegearFilterCriteria<'_>,
    ) -> Result<RegearFetchResponse, KillboardError> {
        let events: Vec<KillboardEventRaw> = serde_json::from_str(raw_json)?;
        let start_utc = match criteria.start_utc.map(str::trim).filter(|s| !s.is_empty()) {
            Some(s) => Some(parse_utc_bound(s)?),
            None => None,
        };
        let end_utc = match criteria.end_utc.map(str::trim).filter(|s| !s.is_empty()) {
            Some(s) => Some(parse_utc_bound(s)?),
            None => None,
        };

        let fetched_events = events.len();
        let matched = filter_and_convert_events(&events, criteria, start_utc, end_utc);
        let matched_deaths = matched.len();
        if !matched.is_empty() {
            db.upsert_regear_reviews(&matched)?;
        }
        let stored = db.list_regear_reviews(Some(criteria.server), 200)?;
        Ok(RegearFetchResponse {
            reviews: stored,
            fetched_events,
            matched_deaths,
            warning: None,
        })
    }
}

fn find_exact_player_hit<'a>(
    hits: &'a [PlayerSearchHit],
    nick: &str,
) -> Option<&'a PlayerSearchHit> {
    let target = nick.trim().to_lowercase();
    if target.is_empty() {
        return None;
    }
    hits.iter()
        .find(|h| h.name.trim().to_lowercase() == target)
}

fn actor_alliance_label(actor: &KillboardActor) -> String {
    let tag = actor.alliance_tag.trim();
    if !tag.is_empty() {
        return tag.to_string();
    }
    actor.alliance_name.trim().to_string()
}

fn equipment_slots(eq: &KillboardEquipment) -> Vec<&EquipmentSlot> {
    [
        eq.main_hand.as_ref(),
        eq.off_hand.as_ref(),
        eq.head.as_ref(),
        eq.armor.as_ref(),
        eq.shoes.as_ref(),
        eq.cape.as_ref(),
        eq.bag.as_ref(),
        eq.mount.as_ref(),
    ]
    .into_iter()
    .flatten()
    .filter(|slot| !slot.item_type.trim().is_empty())
    .collect()
}

fn quality_value_multiplier(quality: u8) -> f64 {
    match quality {
        2 => 1.04,
        3 => 1.12,
        4 => 1.28,
        5 => 1.85,
        _ => 1.0,
    }
}

/// Deterministic fallback silver valuation for an equipped Albion item when SQLite
/// market prices are not yet cached for that specific item.
pub fn estimate_item_silver_fallback(item_id: &str, quality: u8) -> i64 {
    let upper = item_id.trim().to_ascii_uppercase();
    if upper.is_empty() {
        return 0;
    }

    if upper.contains("MAMMOTH_TRANSPORT") || upper.contains("MAMMOTH_BATTLE") || upper.contains("COMMAND_MAMMOTH") {
        return 140_000_000;
    }
    if upper.contains("MOUNT_BATTLE")
        || upper.contains("BEHEMOTH")
        || upper.contains("CHARIOT")
        || upper.contains("BASILISK")
        || upper.contains("BALLISTA")
    {
        return 12_000_000;
    }

    let (base, ench) = match upper.split_once('@') {
        Some((b, e)) => (b, e.parse::<u8>().unwrap_or(0)),
        None => (upper.as_str(), 0),
    };
    let tier = parse_tier_from_item_id(base);

    let tier_mult = match tier {
        1..=3 => 0.35,
        4 => 1.0,
        5 => 2.4,
        6 => 6.0,
        7 => 16.0,
        8 => 44.0,
        _ => 1.0,
    };

    let ench_mult = match ench {
        1 => 2.1,
        2 => 4.8,
        3 => 12.5,
        4 => 34.0,
        _ => 1.0,
    };

    let slot_base = if base.contains("_MOUNT_") {
        if base.contains("COUGAR")
            || base.contains("DIREBOAR")
            || base.contains("DIREWOLF")
            || base.contains("SWAMPDRAGON")
            || base.contains("MOOSE")
            || base.contains("PANTHER")
        {
            65_000.0
        } else {
            18_000.0
        }
    } else if base.contains("_2H_") {
        12_000.0
    } else if base.contains("_MAIN_") {
        9_500.0
    } else if base.contains("_ARMOR_") {
        8_000.0
    } else if base.contains("_CAPE") {
        7_000.0
    } else if base.contains("_BAG") {
        6_500.0
    } else if base.contains("_OFF_") {
        5_000.0
    } else if base.contains("_HEAD_") || base.contains("_SHOES_") {
        4_500.0
    } else {
        4_000.0
    };

    let artifact_mult = if base.contains("_AVALON") || base.contains("_CRYSTAL") {
        4.2
    } else if base.contains("CAPEITEM_FW_")
        || base.contains("CAPEITEM_HERETIC")
        || base.contains("CAPEITEM_UNDEAD")
        || base.contains("CAPEITEM_MORGANA")
        || base.contains("CAPEITEM_KEEPER")
        || base.contains("CAPEITEM_DEMON")
    {
        3.2
    } else if base.contains("_HELL")
        || base.contains("_MORGANA")
        || base.contains("_UNDEAD")
        || base.contains("_KEEPER")
        || base.contains("_ROYAL")
    {
        2.1
    } else {
        1.0
    };

    let effective_tier_mult = if base.contains("_MOUNT_") {
        // Mounts scale more gently across tiers than craftable artifact gear.
        match tier {
            1..=3 => 0.6,
            4 => 1.0,
            5 => 2.0,
            6 => 4.2,
            7 => 9.0,
            8 => 18.0,
            _ => 1.0,
        }
    } else {
        tier_mult
    };

    let raw = slot_base * effective_tier_mult * ench_mult * artifact_mult * quality_value_multiplier(quality);
    ((raw / 1_000.0).round() as i64).max(1) * 1_000
}

/// Estimates the total silver value of a full Killboard equipment loadout, preferring
/// cached SQLite AODP market prices when available and falling back to tier/enchant heuristics.
pub fn estimate_equipment_silver(
    eq: &KillboardEquipment,
    cached_prices: Option<&HashMap<(String, u8), i64>>,
) -> i64 {
    let mut total: i64 = 0;
    for slot in equipment_slots(eq) {
        let id = slot.item_type.trim().to_ascii_uppercase();
        let q = slot.quality.clamp(1, 5);
        let qty = slot.count.max(1);
        let unit = cached_prices
            .and_then(|map| {
                map.get(&(id.clone(), q))
                    .copied()
                    .filter(|&p| p > 0)
                    .or_else(|| {
                        map.get(&(id.clone(), 1))
                            .copied()
                            .filter(|&p| p > 0)
                            .map(|base_p| (base_p as f64 * quality_value_multiplier(q)).round() as i64)
                    })
            })
            .unwrap_or_else(|| estimate_item_silver_fallback(&id, q));
        total = total.saturating_add(unit.saturating_mul(qty));
    }
    total
}

/// Refines each combat's `estimated_gear_value` using any real cached AODP market quotes in SQLite.
pub fn enrich_snapshot_gear_values(snapshot: &mut PlayerProfileSnapshot, db: &Database) {
    let mut item_ids: HashSet<String> = HashSet::new();
    for combat in &snapshot.combats {
        let victim_eq = if combat.outcome == "kill" {
            &combat.opponent_equipment
        } else {
            &combat.player_equipment
        };
        for slot in equipment_slots(victim_eq) {
            item_ids.insert(slot.item_type.trim().to_ascii_uppercase());
        }
    }

    if item_ids.is_empty() {
        return;
    }

    let id_list: Vec<String> = item_ids.into_iter().collect();
    let cached_entries = match db.get_cached_prices(snapshot.server, &id_list) {
        Ok(rows) => rows,
        Err(_) => return,
    };

    let mut best_by_key: HashMap<(String, u8), i64> = HashMap::new();
    for entry in cached_entries {
        if entry.city.eq_ignore_ascii_case("Black Market") || entry.sell_price_min <= 0 {
            continue;
        }
        let key = (entry.item_id.to_ascii_uppercase(), entry.quality.clamp(1, 5));
        best_by_key
            .entry(key)
            .and_modify(|cur| {
                if entry.sell_price_min < *cur {
                    *cur = entry.sell_price_min;
                }
            })
            .or_insert(entry.sell_price_min);
    }

    for combat in &mut snapshot.combats {
        let victim_eq = if combat.outcome == "kill" {
            &combat.opponent_equipment
        } else {
            &combat.player_equipment
        };
        combat.estimated_gear_value = estimate_equipment_silver(victim_eq, Some(&best_by_key));
    }
}

pub(super) fn extract_victim_inventory(actor: &KillboardActor) -> Vec<VictimInventoryItem> {
    let mut aggregated: Vec<VictimInventoryItem> = Vec::new();
    let mut index_by_key: HashMap<(String, u8), usize> = HashMap::new();

    for slot in actor.inventory.iter().flatten() {
        let type_id = slot.item_type.trim().to_string();
        if type_id.is_empty() {
            continue;
        }
        let quality = slot.quality.clamp(1, 5);
        let count = slot.count.max(1);
        let key = (type_id.to_ascii_uppercase(), quality);
        if let Some(&idx) = index_by_key.get(&key) {
            aggregated[idx].count = aggregated[idx].count.saturating_add(count);
        } else {
            let idx = aggregated.len();
            index_by_key.insert(key, idx);
            aggregated.push(VictimInventoryItem {
                type_id,
                name_es: String::new(),
                name_en: String::new(),
                quality,
                count,
            });
        }
    }

    aggregated
}

/// Populates localized Spanish & English names for every item in each combat's `victim_inventory`.
pub fn enrich_snapshot_inventory_names(snapshot: &mut PlayerProfileSnapshot, catalog: &ItemCatalog) {
    for combat in &mut snapshot.combats {
        for item in &mut combat.victim_inventory {
            if !item.name_es.is_empty() && !item.name_en.is_empty() {
                continue;
            }
            let (name_en, name_es) = catalog.resolve_display_names(&item.type_id);
            item.name_en = name_en;
            item.name_es = name_es;
        }
    }
}

fn equipment_has_gear(eq: &KillboardEquipment) -> bool {
    eq.main_hand.is_some()
        || eq.head.is_some()
        || eq.armor.is_some()
        || eq.shoes.is_some()
        || eq.cape.is_some()
        || eq.off_hand.is_some()
}

fn build_player_snapshot(
    server: AlbionServer,
    detail: PlayerDetailRaw,
    kills: &[KillboardEventRaw],
    deaths: &[KillboardEventRaw],
    synced_at_utc: String,
) -> PlayerProfileSnapshot {
    let mut seen_ids = HashSet::new();
    let mut combats: Vec<PlayerCombatEntry> = Vec::with_capacity(kills.len() + deaths.len());

    for ev in kills {
        if !seen_ids.insert(ev.event_id) {
            continue;
        }
        let player_weapon = ev.killer.equipment.main_hand.as_ref().map(|s| s.item_type.clone());
        let player_weapon_quality = ev
            .killer
            .equipment
            .main_hand
            .as_ref()
            .map(|s| s.quality.clamp(1, 5))
            .unwrap_or(1);
        let opponent_weapon = ev.victim.equipment.main_hand.as_ref().map(|s| s.item_type.clone());
        let opponent_weapon_quality = ev
            .victim
            .equipment
            .main_hand
            .as_ref()
            .map(|s| s.quality.clamp(1, 5))
            .unwrap_or(1);
        let (participants_count, reported_participants) = gameinfo::participant_count(
            ev.number_of_participants,
            ev.participants.len(),
            ev.group_member_count.max(ev.group_members.len() as u32),
        );
        let estimated_gear_value = estimate_equipment_silver(&ev.victim.equipment, None);
        let victim_inventory = extract_victim_inventory(&ev.victim);
        combats.push(PlayerCombatEntry {
            event_id: ev.event_id,
            timestamp: ev.timestamp.clone(),
            outcome: "kill".to_string(),
            opponent_name: ev.victim.name.clone(),
            opponent_guild: ev.victim.guild_name.clone(),
            opponent_alliance: actor_alliance_label(&ev.victim),
            player_weapon,
            player_weapon_quality,
            opponent_weapon,
            opponent_weapon_quality,
            player_item_power: ev.killer.average_item_power.round() as i64,
            opponent_item_power: ev.victim.average_item_power.round() as i64,
            fame: ev.total_victim_kill_fame,
            participants_count,
            reported_participants,
            group_members: ev.group_members.clone(),
            assists: gameinfo::assists(&ev.participants, &ev.killer.name, &ev.victim.name),
            player_equipment: ev.killer.equipment.clone(),
            opponent_equipment: ev.victim.equipment.clone(),
            victim_inventory,
            estimated_gear_value,
        });
    }

    for ev in deaths {
        if !seen_ids.insert(ev.event_id) {
            continue;
        }
        let player_weapon = ev.victim.equipment.main_hand.as_ref().map(|s| s.item_type.clone());
        let player_weapon_quality = ev
            .victim
            .equipment
            .main_hand
            .as_ref()
            .map(|s| s.quality.clamp(1, 5))
            .unwrap_or(1);
        let opponent_weapon = ev.killer.equipment.main_hand.as_ref().map(|s| s.item_type.clone());
        let opponent_weapon_quality = ev
            .killer
            .equipment
            .main_hand
            .as_ref()
            .map(|s| s.quality.clamp(1, 5))
            .unwrap_or(1);
        let (participants_count, reported_participants) = gameinfo::participant_count(
            ev.number_of_participants,
            ev.participants.len(),
            ev.group_member_count.max(ev.group_members.len() as u32),
        );
        let estimated_gear_value = estimate_equipment_silver(&ev.victim.equipment, None);
        let victim_inventory = extract_victim_inventory(&ev.victim);
        combats.push(PlayerCombatEntry {
            event_id: ev.event_id,
            timestamp: ev.timestamp.clone(),
            outcome: "death".to_string(),
            opponent_name: ev.killer.name.clone(),
            opponent_guild: ev.killer.guild_name.clone(),
            opponent_alliance: actor_alliance_label(&ev.killer),
            player_weapon,
            player_weapon_quality,
            opponent_weapon,
            opponent_weapon_quality,
            player_item_power: ev.victim.average_item_power.round() as i64,
            opponent_item_power: ev.killer.average_item_power.round() as i64,
            fame: ev.total_victim_kill_fame,
            participants_count,
            reported_participants,
            group_members: ev.group_members.clone(),
            assists: gameinfo::assists(&ev.participants, &ev.killer.name, &ev.victim.name),
            player_equipment: ev.victim.equipment.clone(),
            opponent_equipment: ev.killer.equipment.clone(),
            victim_inventory,
            estimated_gear_value,
        });
    }

    // Sort newest-first by ISO-8601 UTC timestamp (fallback to event_id).
    combats.sort_by(|a, b| {
        b.timestamp
            .cmp(&a.timestamp)
            .then_with(|| b.event_id.cmp(&a.event_id))
    });

    let recent_kills = combats.iter().filter(|c| c.outcome == "kill").count();
    let recent_deaths = combats.iter().filter(|c| c.outcome == "death").count();

    let (latest_equipment, latest_item_power) = combats
        .iter()
        .find(|c| equipment_has_gear(&c.player_equipment))
        .map(|c| (c.player_equipment.clone(), c.player_item_power))
        .unwrap_or_else(|| {
            let ip = combats.first().map(|c| c.player_item_power).unwrap_or(0);
            (KillboardEquipment::default(), ip)
        });

    let computed_ratio = if detail.fame_ratio > 0.0 {
        detail.fame_ratio
    } else if detail.death_fame > 0 {
        detail.kill_fame as f64 / detail.death_fame as f64
    } else {
        0.0
    };

    let alliance_tag = detail
        .alliance_tag
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let alliance_name = detail
        .alliance_name
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| alliance_tag.clone());

    let raw_life = detail.lifetime_statistics.unwrap_or_default();
    let raw_pve = raw_life.pve.unwrap_or_default();
    let lifetime_stats = PlayerLifetimeStats {
        pve: PlayerPveBreakdown {
            total: raw_pve.total.max(0),
            royal: raw_pve.royal.map(|v| v.max(0)),
            outlands: raw_pve.outlands.max(0),
            avalon: raw_pve.avalon.max(0),
            mists: raw_pve.mists.max(0),
            hellgate: raw_pve.hellgate.max(0),
            corrupted_dungeon: raw_pve.corrupted_dungeon.max(0),
        },
        gathering_total: raw_life
            .gathering
            .and_then(|g| g.all)
            .map(|a| a.total.max(0))
            .unwrap_or(0),
        crafting_total: raw_life
            .crafting
            .map(|c| c.total.max(0))
            .unwrap_or(0),
        fishing_fame: raw_life.fishing_fame.max(0),
        farming_fame: raw_life.farming_fame.max(0),
    };
    let pve_fame = lifetime_stats.pve.total;

    PlayerProfileSnapshot {
        schema_version: SNAPSHOT_SCHEMA_VERSION,
        server,
        player_id: detail.id,
        name: detail.name.trim().to_string(),
        guild_id: detail.guild_id.filter(|s| !s.trim().is_empty()),
        guild_name: detail
            .guild_name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        alliance_name,
        alliance_tag,
        kill_fame: detail.kill_fame.max(0),
        death_fame: detail.death_fame.max(0),
        pve_fame,
        lifetime_stats,
        fame_ratio: computed_ratio,
        recent_kills,
        recent_deaths,
        latest_item_power,
        latest_equipment,
        combats,
        synced_at_utc,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn eq_with(main_hand: &str, armor: &str, mount: Option<&str>) -> KillboardEquipment {
        KillboardEquipment {
            main_hand: Some(EquipmentSlot {
                item_type: main_hand.to_string(),
                quality: 2,
                count: 1,
            }),
            armor: Some(EquipmentSlot {
                item_type: armor.to_string(),
                quality: 2,
                count: 1,
            }),
            mount: mount.map(|m| EquipmentSlot {
                item_type: m.to_string(),
                quality: 1,
                count: 1,
            }),
            ..Default::default()
        }
    }

    #[test]
    fn classifies_cta_roles_from_equipment() {
        assert_eq!(
            classify_role(&eq_with("T8_2H_HOLYSTAFF_HELL", "T8_ARMOR_CLOTH_SET2", None)),
            RegearRole::Healer
        );
        assert_eq!(
            classify_role(&eq_with("T8_2H_MACE_MORGANA", "T8_ARMOR_PLATE_SET3", None)),
            RegearRole::Tank
        );
        assert_eq!(
            classify_role(&eq_with(
                "T8_2H_ENIGMATICORB_MORGANA",
                "T8_ARMOR_PLATE_UNDEAD",
                None
            )),
            RegearRole::Support
        );
        assert_eq!(
            classify_role(&eq_with("T8_2H_BOW_KEEPER", "T8_ARMOR_CLOTH_SET2", None)),
            RegearRole::RangedDps
        );
        assert_eq!(
            classify_role(&eq_with("T8_2H_AXE_AVALON", "T8_ARMOR_LEATHER_MORGANA", None)),
            RegearRole::MeleeDps
        );
        assert_eq!(
            classify_role(&eq_with(
                "T8_MAIN_MACE_HELL",
                "T8_ARMOR_PLATE_SET2",
                Some("T8_MOUNT_MAMMOTH_BATTLE")
            )),
            RegearRole::Battlemount
        );
    }

    #[test]
    fn flags_gank_vs_cta_using_assist_threshold() {
        let mut allowances = BTreeMap::new();
        allowances.insert("tank".to_string(), 1_200_000);

        let gank_ev = KillboardEventRaw {
            event_id: 1001,
            timestamp: "2026-03-14T20:10:00Z".to_string(),
            battle_id: 50,
            total_victim_kill_fame: 150_000,
            number_of_participants: 2,
            group_member_count: 2,
            killer: KillboardActor::default(),
            victim: KillboardActor {
                name: "TankOne".to_string(),
                guild_id: "g-1".to_string(),
                guild_name: "WhiteLedger".to_string(),
                average_item_power: 1420.5,
                equipment: eq_with("T8_2H_MACE_MORGANA", "T8_ARMOR_PLATE_SET3", None),
                ..Default::default()
            },
            participants: vec![],
            group_members: vec![],
        };

        let review = event_to_regear_review(
            &gank_ev,
            AlbionServer::Europe,
            None,
            5,
            &allowances,
        );
        assert!(review.is_gank_alert);
        assert_eq!(review.detected_role, "tank");
        assert_eq!(review.estimated_regear_silver, 1_200_000);
        assert_eq!(review.item_power, 1421);
    }

    #[test]
    fn builds_player_snapshot_sorted_newest_first_with_latest_equipment() {
        let detail = PlayerDetailRaw {
            id: "p-1".to_string(),
            name: "Kaelen".to_string(),
            guild_id: Some("g-1".to_string()),
            guild_name: Some("IronVanguard".to_string()),
            alliance_name: Some("VNG".to_string()),
            alliance_tag: None,
            kill_fame: 42_500_000,
            death_fame: 8_500_000,
            fame_ratio: 5.0,
            lifetime_statistics: Some(LifetimeStatisticsRaw {
                pve: Some(PveStatisticsRaw {
                    total: 128_400_000,
                    ..Default::default()
                }),
                ..Default::default()
            }),
        };
        let kill_ev = KillboardEventRaw {
            event_id: 2002,
            timestamp: "2026-03-14T21:10:00Z".to_string(),
            battle_id: 99,
            total_victim_kill_fame: 480_000,
            number_of_participants: 3,
            group_member_count: 17,
            killer: KillboardActor {
                id: "p-1".to_string(),
                name: "Kaelen".to_string(),
                average_item_power: 1412.4,
                equipment: eq_with("T8_2H_CLEAVER_HELL@2", "T8_ARMOR_LEATHER_SET3", None),
                ..Default::default()
            },
            victim: KillboardActor {
                name: "RivalOne".to_string(),
                guild_name: "RivalGuild".to_string(),
                average_item_power: 1380.0,
                equipment: eq_with("T8_2H_BOW_KEEPER", "T8_ARMOR_CLOTH_SET2", None),
                ..Default::default()
            },
            participants: vec![KillboardActor {
                name: "Medic".into(),
                healing_done: Some(50.0),
                ..Default::default()
            }],
            group_members: vec![],
        };
        let death_ev = KillboardEventRaw {
            event_id: 2001,
            timestamp: "2026-03-14T19:00:00Z".to_string(),
            battle_id: 88,
            total_victim_kill_fame: 310_000,
            number_of_participants: 6,
            group_member_count: 6,
            killer: KillboardActor {
                name: "GankerPro".to_string(),
                guild_name: "RedSquad".to_string(),
                average_item_power: 1450.0,
                ..Default::default()
            },
            victim: KillboardActor {
                id: "p-1".to_string(),
                name: "Kaelen".to_string(),
                average_item_power: 1340.0,
                equipment: eq_with("T7_2H_AXE_AVALON", "T7_ARMOR_LEATHER_MORGANA", None),
                ..Default::default()
            },
            participants: vec![],
            group_members: vec![],
        };

        let snap = build_player_snapshot(
            AlbionServer::Americas,
            detail,
            &[kill_ev],
            &[death_ev],
            "2026-03-14T22:00:00Z".to_string(),
        );
        assert_eq!(snap.pve_fame, 128_400_000);
        assert_eq!(snap.recent_kills, 1);
        assert_eq!(snap.recent_deaths, 1);
        assert_eq!(snap.combats.len(), 2);
        assert_eq!(snap.combats[0].outcome, "kill");
        assert_eq!(snap.combats[0].fame, 480_000);
        assert_eq!(snap.combats[0].participants_count, 17);
        assert_eq!(snap.combats[0].assists[0].name, "Medic");
        assert_eq!(snap.combats[1].participants_count, 6);
        assert_eq!(snap.combats[1].outcome, "death");
        assert_eq!(snap.latest_item_power, 1412);
        assert_eq!(
            snap.latest_equipment
                .main_hand
                .as_ref()
                .map(|s| s.item_type.as_str()),
            Some("T8_2H_CLEAVER_HELL@2")
        );
    }

    #[test]
    fn exact_player_match_is_case_insensitive_and_rejects_partial_hits() {
        let hits = vec![
            PlayerSearchHit {
                id: "id-partial".to_string(),
                name: "KaelenPro".to_string(),
                guild_id: None,
                guild_name: None,
                alliance_name: None,
                kill_fame: 100,
                death_fame: 50,
            },
            PlayerSearchHit {
                id: "id-exact".to_string(),
                name: "KaeLen".to_string(),
                guild_id: None,
                guild_name: None,
                alliance_name: None,
                kill_fame: 500,
                death_fame: 100,
            },
        ];

        let matched = find_exact_player_hit(&hits, "  kAeLeN ").unwrap();
        assert_eq!(matched.id, "id-exact");
        assert_eq!(matched.name, "KaeLen");

        assert!(find_exact_player_hit(&hits, "Kael").is_none());
        assert!(find_exact_player_hit(&hits, "").is_none());
    }

    #[test]
    fn profile_serializes_tag_separately_and_accepts_legacy_snapshots() {
        let detail = serde_json::from_str(
            r#"{
            "Id":"p", "Name":"Player", "AllianceName":"Linea de eucalipto", "AllianceTag":" TIMBA "
        }"#,
        )
        .unwrap();
        let snap = build_player_snapshot(AlbionServer::Europe, detail, &[], &[], String::new());
        let mut json = serde_json::to_value(snap).unwrap();
        assert_eq!(json["allianceTag"], "TIMBA");
        assert_eq!(json["alliance_name"], "Linea de eucalipto");
        json.as_object_mut().unwrap().remove("allianceTag");
        let legacy: PlayerProfileSnapshot = serde_json::from_value(json).unwrap();
        assert_eq!(legacy.alliance_tag, None);
    }

    #[test]
    fn parses_pve_fame_and_alliance_tag_from_albion_player_json() {
        let raw = r#"{
            "Id": "p-99",
            "Name": "ShadowBlade",
            "GuildId": "g-99",
            "GuildName": "NightWatch",
            "AllianceName": "",
            "AllianceTag": "NW",
            "KillFame": 15200000,
            "DeathFame": 4000000,
            "FameRatio": 3.8,
            "LifetimeStatistics": {
                "PvE": {
                    "Total": 340500000,
                    "Royal": 9000000,
                    "Outlands": 210000000,
                    "Avalon": 65000000,
                    "Mists": 38500000,
                    "Hellgate": 12000000,
                    "CorruptedDungeon": 15000000
                },
                "Gathering": {
                    "All": { "Total": 18250000 }
                },
                "Crafting": {
                    "Total": 42700000
                },
                "FishingFame": 1250000,
                "FarmingFame": 3400000
            }
        }"#;
        let detail: PlayerDetailRaw = serde_json::from_str(raw).unwrap();
        let snap = build_player_snapshot(
            AlbionServer::Europe,
            detail,
            &[],
            &[],
            "2026-03-14T22:00:00Z".to_string(),
        );
        assert_eq!(snap.name, "ShadowBlade");
        assert_eq!(snap.alliance_name.as_deref(), Some("NW"));
        assert_eq!(snap.kill_fame, 15_200_000);
        assert_eq!(snap.pve_fame, 340_500_000);
        assert_eq!(snap.lifetime_stats.pve.total, 340_500_000);
        assert_eq!(snap.lifetime_stats.pve.royal, Some(9_000_000));
        assert_eq!(snap.lifetime_stats.pve.outlands, 210_000_000);
        assert_eq!(snap.lifetime_stats.pve.avalon, 65_000_000);
        assert_eq!(snap.lifetime_stats.pve.mists, 38_500_000);
        assert_eq!(snap.lifetime_stats.pve.hellgate, 12_000_000);
        assert_eq!(snap.lifetime_stats.pve.corrupted_dungeon, 15_000_000);
        assert_eq!(snap.lifetime_stats.gathering_total, 18_250_000);
        assert_eq!(snap.lifetime_stats.crafting_total, 42_700_000);
        assert_eq!(snap.lifetime_stats.fishing_fame, 1_250_000);
        assert_eq!(snap.lifetime_stats.farming_fame, 3_400_000);
        assert!((snap.fame_ratio - 3.8).abs() < 0.001);
    }

    #[test]
    fn estimates_gear_value_with_sqlite_price_cache_and_fallback() {
        use crate::storage::db::PriceCacheEntry;

        let db = Database::open_in_memory().expect("in-memory db");
        let now = Utc::now().timestamp();
        db.upsert_cached_prices(&[PriceCacheEntry {
            server: AlbionServer::Americas,
            item_id: "T8_2H_BOW_KEEPER".to_string(),
            city: "Caerleon".to_string(),
            quality: 2,
            sell_price_min: 1_500_000,
            sell_price_min_date: "2026-03-14T12:00:00".to_string(),
            buy_price_max: 1_300_000,
            buy_price_max_date: "2026-03-14T12:00:00".to_string(),
            fetched_at: now,
        }])
        .expect("seed cache");

        let detail = PlayerDetailRaw {
            id: "p-1".to_string(),
            name: "Kaelen".to_string(),
            guild_id: None,
            guild_name: None,
            alliance_name: None,
            alliance_tag: None,
            kill_fame: 1000,
            death_fame: 100,
            fame_ratio: 10.0,
            lifetime_statistics: None,
        };
        let kill_ev = KillboardEventRaw {
            event_id: 3001,
            timestamp: "2026-03-14T21:10:00Z".to_string(),
            battle_id: 1,
            total_victim_kill_fame: 200_000,
            number_of_participants: 1,
            group_member_count: 1,
            killer: KillboardActor {
                id: "p-1".to_string(),
                name: "Kaelen".to_string(),
                average_item_power: 1400.0,
                equipment: eq_with("T8_2H_CLEAVER_HELL", "T8_ARMOR_LEATHER_SET3", None),
                ..Default::default()
            },
            victim: KillboardActor {
                name: "Archer".to_string(),
                guild_name: "BowGuild".to_string(),
                alliance_tag: "BOW".to_string(),
                average_item_power: 1390.0,
                equipment: eq_with("T8_2H_BOW_KEEPER", "T8_ARMOR_CLOTH_SET2", None),
                ..Default::default()
            },
            participants: vec![],
            group_members: vec![],
        };

        let mut snap = build_player_snapshot(
            AlbionServer::Americas,
            detail,
            &[kill_ev],
            &[],
            "2026-03-14T22:00:00Z".to_string(),
        );
        assert!(snap.combats[0].estimated_gear_value > 0);
        assert_eq!(snap.combats[0].opponent_alliance, "BOW");
        assert!(snap.combats[0].opponent_equipment.main_hand.is_some());

        enrich_snapshot_gear_values(&mut snap, &db);
        // Should include the exact 1,500,000 cached bow price plus fallback armor estimate
        assert!(snap.combats[0].estimated_gear_value > 1_500_000);
    }

    #[test]
    fn deserializes_victim_inventory_food_and_potion_filtering_null_slots() {
        let raw_ev = r#"{
            "EventId": 9090,
            "TimeStamp": "2026-12-27T12:00:00Z",
            "BattleId": 42,
            "TotalVictimKillFame": 520000,
            "numberOfParticipants": 1,
            "groupMemberCount": 1,
            "Killer": {
                "Id": "p-1",
                "Name": "Kaelen",
                "AverageItemPower": 1450.0,
                "Equipment": {
                    "MainHand": { "Type": "T8_2H_CLEAVER_HELL@2", "Count": 1, "Quality": 3 },
                    "Food": { "Type": "T8_MEAL_STEW", "Count": 2, "Quality": 1 },
                    "Potion": { "Type": "T8_POTION_HEAL", "Count": 5, "Quality": 1 }
                },
                "Inventory": null
            },
            "Victim": {
                "Id": "p-2",
                "Name": "TargetOne",
                "GuildName": "EnemyGuild",
                "AverageItemPower": 1390.0,
                "Equipment": {
                    "MainHand": { "Type": "T7_2H_BOW_KEEPER", "Count": 1, "Quality": 2 }
                },
                "Inventory": [
                    null,
                    { "Type": "T4_RUNE", "Count": 12, "Quality": 1 },
                    null,
                    { "Type": "T4_RUNE", "Count": 5, "Quality": 1 },
                    { "Type": "T8_BAG", "Count": 1, "Quality": 3 }
                ]
            },
            "Participants": []
        }"#;

        let ev: KillboardEventRaw = serde_json::from_str(raw_ev).expect("should deserialize");
        assert_eq!(
            ev.killer.equipment.food.as_ref().map(|s| s.item_type.as_str()),
            Some("T8_MEAL_STEW")
        );
        assert_eq!(
            ev.killer.equipment.potion.as_ref().map(|s| s.item_type.as_str()),
            Some("T8_POTION_HEAL")
        );

        let detail = PlayerDetailRaw {
            id: "p-1".to_string(),
            name: "Kaelen".to_string(),
            guild_id: None,
            guild_name: None,
            alliance_name: None,
            alliance_tag: None,
            kill_fame: 500_000,
            death_fame: 100_000,
            fame_ratio: 5.0,
            lifetime_statistics: None,
        };
        let snap = build_player_snapshot(
            AlbionServer::Americas,
            detail,
            &[ev],
            &[],
            "2026-12-27T12:05:00Z".to_string(),
        );
        assert_eq!(snap.schema_version, SNAPSHOT_SCHEMA_VERSION);
        assert_eq!(snap.combats.len(), 1);
        let inv = &snap.combats[0].victim_inventory;
        assert_eq!(inv.len(), 2);
        assert_eq!(inv[0].type_id, "T4_RUNE");
        assert_eq!(inv[0].count, 17);
        assert_eq!(inv[1].type_id, "T8_BAG");
        assert_eq!(inv[1].quality, 3);
        assert_eq!(inv[1].count, 1);
    }

    #[test]
    fn europe_null_fields_and_html_errors_decode_gracefully() {
        let search_json = br#"{
            "guilds": null,
            "players": [
                {
                    "Id": "eu-1",
                    "Name": "santiago",
                    "GuildId": null,
                    "GuildName": null,
                    "AllianceName": null,
                    "KillFame": null,
                    "DeathFame": 12345.0
                },
                { "broken": true }
            ]
        }"#;
        let parsed: SearchApiResponse =
            parse_json_bytes_safely(search_json).expect("search parses despite nulls");
        assert!(parsed.guilds.is_empty());
        assert_eq!(parsed.players.len(), 2);
        assert_eq!(parsed.players[0].name, "santiago");
        assert_eq!(parsed.players[0].kill_fame, 0);
        assert_eq!(parsed.players[0].death_fame, 12345);

        let detail_json = br#"{
            "Id": "eu-1",
            "Name": "santiago",
            "GuildId": null,
            "GuildName": null,
            "AllianceName": null,
            "AllianceTag": null,
            "KillFame": null,
            "DeathFame": null,
            "FameRatio": null,
            "LifetimeStatistics": {
                "PvE": { "Total": 55000.0, "Royal": null, "Outlands": 5000 },
                "FishingFame": null,
                "FarmingFame": null
            }
        }"#;
        let detail: PlayerDetailRaw =
            parse_json_bytes_safely(detail_json).expect("detail parses with null FameRatio");
        assert_eq!(detail.name, "santiago");
        assert_eq!(detail.fame_ratio, 0.0);
        assert_eq!(detail.kill_fame, 0);
        assert_eq!(
            detail
                .lifetime_statistics
                .and_then(|l| l.pve)
                .map(|p| p.total),
            Some(55000)
        );

        let slot_json = br#"{ "Type": null, "Quality": null, "Count": null }"#;
        let slot: EquipmentSlot = parse_json_bytes_safely(slot_json).expect("slot handles nulls");
        assert_eq!(slot.item_type, "");
        assert_eq!(slot.quality, 0);
        assert_eq!(slot.count, 0);

        let html_err = parse_json_bytes_safely::<SearchApiResponse>(b"  <html>502 Bad Gateway</html>")
            .expect_err("html body rejected");
        let msg = html_err.to_string();
        assert!(!msg.to_lowercase().contains("error decoding response body"));
        assert!(msg.contains("servidor de Albion"));

        let empty_err = parse_json_bytes_safely::<SearchApiResponse>(b"   ")
            .expect_err("empty body rejected");
        assert!(!empty_err.to_string().to_lowercase().contains("error decoding response body"));

        assert!(!KillboardError::HttpStatus(429)
            .to_string()
            .to_lowercase()
            .contains("error decoding"));
    }
}
