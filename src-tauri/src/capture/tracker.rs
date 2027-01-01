use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};

use uuid::Uuid;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::api::aodp::{MAX_CATALOG_SLICE_IDS_CHARS, MAX_CATALOG_SLICE_ITEMS};
use crate::api::catalog::{
    item_supports_quality, parse_enchantment_from_item_id, parse_tier_from_item_id,
    royal_sigil_display_names, sanitize_market_item_id, trash_display_names, ItemCatalog,
};
use crate::capture::market_mail::MailCache;
use crate::capture::opcodes::{
    batch_id, first_bool, first_f64, first_f64_list, first_i32, first_i64, first_i64_list,
    first_item_ref, first_str, first_u8, PhotonEventsConfig, RawItemRef,
};
use crate::capture::photon::{ParameterMap, PhotonMessage, Protocol16Value};
use crate::capture::silver::{ReSpecPoints, SilverPickupTotals, SilverSpent, TakeSilver, Wallet};
use crate::capture::source::PermissionDiagnostic;
use crate::capture::zone::{self, ContentType};
use crate::capture::zvz::ZvzLedger;
use crate::core::config::AlbionServer;
use crate::economy::nontradable::{bag_silver, nontradable};
use crate::storage::db::{Database, FarmingCounters, FarmingStatsDelta};

const UTC_DAY_MS: i64 = 86_400_000;
const FIX_POINT: i64 = 10_000;
const FAME_UNITS: i64 = 2 * FIX_POINT;
const MAX_HIGHLIGHTED_LOOT: usize = 12;
const MAX_RECENT_PICKUPS: usize = 200;
const MAX_ENTITY_NAMES: usize = 4_096;

const MAX_ZONE_CONTAINERS: usize = 1_024;
const MAX_VERIFIED_LOOT_ITEMS: usize = 2_048;
const MAX_RECENT_BAG_SOURCES: usize = 256;
const MAX_OWN_CORPSE_ITEMS: usize = 2_048;
const MAX_PARTY_MEMBER_LOOT_ITEMS: usize = 2_048;
const LIVE_PARTY_FEED_SIZE: usize = 150;

const DEDUPE_WINDOW_MS: i64 = 1_200;
const CHEST_LOOT_CONTEXT_MS: i64 = 15_000;
const BAG_LOOT_CONTEXT_MS: i64 = 12_000;
const BAG_BURST_WINDOW_MS: i64 = 2_500;
const MAX_ACTIVE_STEP_MS: i64 = 45_000;
const PRICE_BATCH_MS: i64 = 700;
const SESSION_UNIT_PRICE_TTL_MS: i64 = 10 * 60 * 1_000;
const LOCAL_PARTY_PLACEHOLDER_KEY: &str = "__local__";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChestRarity {
    Green,
    Blue,
    Purple,
    Gold,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LootSource {
    Chest,
    Bag,
    Pickup,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct ChestCounts {
    pub green: u32,
    pub blue: u32,
    pub purple: u32,
    pub gold: u32,
}

impl ChestCounts {
    pub fn increment(&mut self, rarity: ChestRarity) {
        match rarity {
            ChestRarity::Green => self.green = self.green.saturating_add(1),
            ChestRarity::Blue => self.blue = self.blue.saturating_add(1),
            ChestRarity::Purple => self.purple = self.purple.saturating_add(1),
            ChestRarity::Gold => self.gold = self.gold.saturating_add(1),
        }
    }

    pub fn total(&self) -> u32 {
        self.green.saturating_add(self.blue).saturating_add(self.purple).saturating_add(self.gold)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LootBagsSummary {
    pub bags_opened: u32,
    pub items_count: u64,
    pub runes: u64,
    pub souls: u64,
    pub relics: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveLootHighlight {
    pub id: String,
    pub item_id: String,
    pub name_es: String,
    pub name_en: String,
    pub quality: u8,
    pub quantity: i64,
    pub estimated_silver: i64,
    pub source: LootSource,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chest_rarity: Option<ChestRarity>,
    #[serde(default)]
    pub picked_at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileMismatchInfo {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detected_player_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detected_server: Option<AlbionServer>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_profile_name: Option<String>,
    pub active_server: AlbionServer,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveSessionPayload {
    #[serde(skip)]
    pub(crate) server: AlbionServer,
    pub status: String,
    pub started_at: Option<i64>,
    pub elapsed_ms: i64,
    pub dungeons_completed: u32,
    pub estimated_silver: i64,
    pub total_fame: i64,
    #[serde(default)]
    pub satchel_fame: i64,
    #[serde(default)]
    pub overheal: i64,
    pub fame_per_hour: Option<i64>,
    #[serde(default)]
    pub damage_taken: i64,
    pub damage_dealt: i64,
    pub healing_done: i64,
    pub dps: i64,
    pub chests: ChestCounts,
    pub loot_bags: LootBagsSummary,
    pub highlighted_loot: Vec<LiveLootHighlight>,
    pub recent_pickups: Vec<LiveLootHighlight>,
    #[serde(default)]
    pub resources: Vec<LiveLootHighlight>,
    #[serde(default)]
    pub silver_spent: SilverSpent,
    #[serde(default)]
    pub silver_pickups: SilverPickupTotals,
    #[serde(default)]
    pub respec: ReSpecPoints,
    #[serde(default)]
    pub market_mail_income: i64,
    #[serde(default)]
    pub market_mail_spent: i64,
    #[serde(default)]
    pub market_mail_count: u32,
    #[serde(default)]
    pub zone_tier: Option<u8>,
    pub zone_name: Option<String>,
    #[serde(default)]
    pub zone_id: Option<String>,
    #[serde(default)]
    pub zone_parent_id: Option<String>,
    #[serde(default)]
    pub content_type: Option<ContentType>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detected_player_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile_mismatch: Option<ProfileMismatchInfo>,
}

impl Default for LiveSessionPayload {
    fn default() -> Self {
        Self {
            server: AlbionServer::default(),
            status: "waiting".to_string(),
            started_at: None,
            elapsed_ms: 0,
            dungeons_completed: 0,
            estimated_silver: 0,
            total_fame: 0, satchel_fame: 0, overheal: 0,
            fame_per_hour: None,
            damage_taken: 0,
            damage_dealt: 0,
            healing_done: 0,
            dps: 0,
            chests: ChestCounts::default(),
            loot_bags: LootBagsSummary::default(),
            highlighted_loot: Vec::new(),
            recent_pickups: Vec::new(),
            resources: Vec::new(),
            silver_spent: SilverSpent::default(),
            silver_pickups: SilverPickupTotals::default(),
            respec: ReSpecPoints::default(),
            market_mail_income: 0,
            market_mail_spent: 0,
            market_mail_count: 0,
            zone_tier: None,
            zone_name: None,
            zone_id: None,
            zone_parent_id: None,
            content_type: None,
            detected_player_name: None,
            profile_mismatch: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LiveLootedItem {
    pub item_id: String,
    pub name_es: String,
    pub name_en: String,
    pub enchantment: u8,
    pub quality: u8,
    pub quantity: i64,
    pub estimated_unit_value: i64,
    #[serde(default)]
    pub nontradable_silver: i64,
    pub timestamp_utc: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PartyLootFeedItem {
    pub id: String,
    pub item_id: String,
    pub item_name: String,
    pub name_es: String,
    pub name_en: String,
    pub tier: u8,
    pub enchantment: u8,
    pub quality: u8,
    pub player_name: String,
    pub quantity: i64,
    pub unit_price: i64,
    pub total_price: i64,
    pub timestamp: String,
    pub picked_at_ms: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PartyRole {
    Tank,
    Healer,
    Support,
    Dps,
    #[default]
    Unknown,
}

// Use the same estimate for desktop and QR. The meter always includes all
// observed output, even when a build plays a different role than expected.
fn party_role(weapon: Option<&str>, damage: i64, healing: i64) -> PartyRole {
    let family = weapon.unwrap_or_default().split('@').next().unwrap_or_default();
    let matches = |keys: &[&str]| keys.iter().any(|key| family.contains(key));
    if matches(&["HOLYSTAFF", "DIVINESTAFF", "NATURESTAFF", "WILDSTAFF"]) {
        PartyRole::Healer
    } else if matches(&[
        "ARCANESTAFF", "ARCANE_RINGPAIR", "ENIGMATIC", "DUALMACE_AVALON",
        "SHAPESHIFTER_SET2", "CURSEDSTAFF_UNDEAD", "CURSEDSTAFF_AVALON",
    ]) {
        PartyRole::Support
    } else if matches(&[
        "MACE", "HAMMER", "_FLAIL", "RAM_KEEPER", "QUARTERSTAFF", "TWINSCYTHE",
        "IRONCLADEDSTAFF", "COMBATSTAFF", "ROCKSTAFF", "SHAPESHIFTER_SET3", "SHAPESHIFTER_KEEPER",
    ]) {
        PartyRole::Tank
    } else if weapon.is_some() {
        PartyRole::Dps
    } else if healing > 0 && i128::from(healing) * 5 >= i128::from(damage) * 7 {
        PartyRole::Healer
    } else if damage > 0 {
        PartyRole::Dps
    } else {
        PartyRole::Unknown
    }
}

fn main_hand_id(raw: &str) -> Option<String> {
    let id = sanitize_market_item_id(raw);
    let (_, family) = id.split_once('_')?;
    let (slot, kind) = family.split_once('_')?;
    (parse_tier_from_item_id(&id) > 0
        && matches!(slot, "MAIN" | "1H" | "2H")
        && !matches!(kind.split('@').next()?, "" | "UNARMED" | "EMPTY" | "NONE" | "FISTS"))
        .then_some(id)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LiveCombatPlayer {
    #[serde(default)]
    pub is_local: bool,
    #[serde(default)]
    pub fame: Option<i64>,
    #[serde(default)]
    pub estimated_fame: i64,
    pub player_id: Option<String>,
    pub is_leader: bool,
    pub player_name: String,
    pub weapon_id: Option<String>,
    #[serde(default)]
    pub role: PartyRole,
    #[serde(default)]
    pub direct_silver: i64,
    #[serde(default)]
    pub damage_taken: i64,
    #[serde(default)]
    pub departed: bool,
    pub damage: i64,
    pub healing: i64,
    #[serde(default)]
    pub overheal: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_lethal_equipment: Option<Vec<i32>>,
    #[serde(default)]
    pub estimated_silver: i64,
    pub looted_items: Vec<LiveLootedItem>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct CombatLootLiveUpdate {
    pub connected: bool,
    pub in_party: bool,
    pub party_member_count: usize,
    #[serde(default)]
    pub party_started_at_ms: Option<i64>,
    #[serde(default)]
    pub combat_elapsed_ms: i64,
    #[serde(default)]
    pub party_total_loot_silver: i64,
    pub zone_name: Option<String>,
    pub party_members: Vec<LiveCombatPlayer>,
    #[serde(default)]
    pub party_loot_feed: Vec<PartyLootFeedItem>,
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ListenerConnectionState {
    Disabled,
    Waiting,
    Connected,
    PermissionRequired,
    Error,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ListenerStatusPayload {
    pub enabled: bool,
    pub state: ListenerConnectionState,
    pub adapter_id: Option<String>,
    pub adapter_label: Option<String>,
    pub packets_seen: u64,
    pub events_decoded: u64,
    #[serde(default)]
    pub loot_events: u64,
    pub last_packet_at_ms: Option<i64>,
    pub diagnostic: Option<PermissionDiagnostic>,
    pub error_message: Option<String>,
    pub debug_log_enabled: bool,
    pub debug_log_path: Option<String>,
    pub opcodes_config_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detected_player_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile_mismatch: Option<ProfileMismatchInfo>,
}

impl Default for ListenerStatusPayload {
    fn default() -> Self {
        Self {
            enabled: false,
            state: ListenerConnectionState::Waiting,
            adapter_id: None,
            adapter_label: None,
            packets_seen: 0,
            events_decoded: 0,
            loot_events: 0,
            last_packet_at_ms: None,
            diagnostic: None,
            error_message: None,
            debug_log_enabled: false,
            debug_log_path: None,
            opcodes_config_path: None,
            detected_player_name: None,
            profile_mismatch: None,
        }
    }
}

/// Complete live telemetry snapshot shared between Tauri desktop IPC events and the read-only LAN QR companion.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct LiveTelemetrySnapshot {
    pub session: LiveSessionPayload,
    pub combat_loot: CombatLootLiveUpdate,
    pub listener_status: ListenerStatusPayload,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct TrackerUpdateFlags {
    pub loot_changed: bool,
    pub session_changed: bool,
    pub combat_loot_changed: bool,
    pub detected_player_changed: bool,
}

#[derive(Debug, Clone, Default)]
struct PendingFarmingDelta {
    priced: HashMap<(String, u8), i64>,
    estimated_silver: i64,
    active_ms: i64,
    dungeons_completed: i64,
    chests: ChestCounts,
    items_looted: i64,
    best_drop_item_id: Option<String>,
    best_drop_name_es: Option<String>,
    best_drop_name_en: Option<String>,
    best_drop_silver: i64,
}

#[derive(Debug, Clone)]
struct SpawnedItem {
    item_id: String,
    quantity: i64,
    quality: u8,
    source: LootSource,
}

#[derive(Debug, Clone)]
struct KnownChest {
    rarity: ChestRarity,
    opened: bool,
}

#[derive(Debug, Clone)]
struct KnownLootBag {
    source_name: String,
    opened: bool,
}

type Guid = Uuid;

struct VerifiedLoot {
    source: LootSource,
    chest_rarity: Option<ChestRarity>,
    from: String,
}

struct AttachedLoot {
    guid: Guid,
    chest_rarity: Option<ChestRarity>,
    slots: HashSet<i64>,
}

struct PendingBatch {
    destination: Guid,
    chest_rarity: Option<ChestRarity>,
    requested: HashSet<i64>,
    requested_at_ms: i64,
}

fn parse_guid(bytes: &[u8]) -> Option<Uuid> {
    Some(Uuid::from_bytes_le(bytes.try_into().ok()?))
}

fn guid_value(value: &Protocol16Value) -> Option<Uuid> {
    let bytes = match value {
        Protocol16Value::ByteArray(b) | Protocol16Value::Custom { data: b, .. } => {
            return parse_guid(b)
        }
        Protocol16Value::Array(items) if items.len() == 16 => {
            let mut b = [0; 16];
            for (slot, item) in b.iter_mut().zip(items) {
                *slot = item.as_u8()?;
            }
            b
        }
        _ => return None,
    };
    parse_guid(&bytes)
}

fn party_guid_at(list: &Protocol16Value, index: usize) -> Option<Uuid> {
    match list {
        Protocol16Value::ByteArray(bytes) => {
            let bytes = bytes.get(index.checked_mul(16)?..)?.first_chunk::<16>()?;
            parse_guid(bytes)
        }
        Protocol16Value::Array(ids) => ids.get(index).and_then(guid_value),
        _ => None,
    }
}

fn rate(value: i64, scale: i64, elapsed_ms: i64) -> i64 {
    if elapsed_ms <= 0 {
        return 0;
    }
    let numerator = i128::from(value) * i128::from(scale) + i128::from(elapsed_ms / 2);
    i64::try_from(numerator / i128::from(elapsed_ms)).unwrap_or(i64::MAX)
}

fn special_instance_zone_label(raw: &str) -> Option<&'static str> {
    let upper = raw.trim().to_ascii_uppercase();
    if upper.is_empty() {
        return None;
    }
    let has_token = |token: &str| {
        upper
            .split(|c: char| !c.is_ascii_alphanumeric())
            .any(|part| part == token)
    };
    if upper.contains("HIDEOUT@") || has_token("HIDEOUT") {
        Some("Escondite")
    } else if upper.contains("ISLAND@") || has_token("ISLAND") {
        Some("Isla")
    } else if upper.contains("DUNGEON@") || upper == "DUNGEON" {
        Some("Mazmorra")
    } else if upper.contains("MISTS@")
        || upper == "MISTS"
        || upper.starts_with("MISTS_")
        || upper.starts_with("MISTS-")
    {
        Some("Nieblas")
    } else {
        None
    }
}

fn is_internal_cluster_token(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    if matches!(
        upper.as_str(),
        "OPENWORLD"
            | "SAFEAREA"
            | "PLAYERCITY"
            | "PASSAGE"
            | "YELLOW"
            | "RED"
            | "BLACK"
            | "BLUE"
            | "ROYAL"
            | "ROYALS"
            | "OUTLANDS"
            | "OUTLAND"
            | "BLACKZONE"
            | "REDZONE"
            | "YELLOWZONE"
            | "BLUEZONE"
            | "ARENA"
            | "EXPEDITION"
            | "CORRUPTED"
            | "HELLGATE"
            | "TUNNEL"
            | "ROADS"
    ) {
        return true;
    }
    name.contains('_')
        && name.chars().any(|c| c.is_ascii_alphabetic())
        && name
            .chars()
            .filter(|c| c.is_ascii_alphabetic())
            .all(|c| c.is_ascii_uppercase())
}

fn looks_like_instance_uuid(raw: &str) -> bool {
    let name = raw.trim();
    name.as_bytes()
        .windows(36)
        .any(|part| uuid::Uuid::try_parse_ascii(part).is_ok())
        || name
            .as_bytes()
            .windows(32)
            .any(|part| part.iter().all(u8::is_ascii_hexdigit))
}

fn first_cluster_token(params: &ParameterMap, keys: &[u8]) -> Option<String> {
    for k in keys {
        let Some(val) = params.get(k) else {
            continue;
        };
        match val {
            Protocol16Value::String(s) => {
                let trimmed = s.trim();
                if !trimmed.is_empty() {
                    return Some(trimmed.to_owned());
                }
            }
            Protocol16Value::Short(v) if *v > 0 => return Some(v.to_string()),
            Protocol16Value::Int(v) if *v > 0 => return Some(v.to_string()),
            Protocol16Value::Long(v) if *v > 0 => return Some(v.to_string()),
            _ => {}
        }
    }
    None
}

fn strict_special_instance_token(raw: &str) -> Option<&'static str> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let upper = trimmed.to_ascii_uppercase();
    let is_structured = upper.contains("@HIDEOUT@")
        || upper.contains("@ISLAND@")
        || upper.contains("@DUNGEON@")
        || upper.contains("@MISTS@")
        || !trimmed.chars().any(|c| c.is_ascii_lowercase());
    is_structured
        .then(|| special_instance_zone_label(trimmed))
        .flatten()
}

fn find_special_instance_in_value(val: &Protocol16Value, depth: usize) -> Option<String> {
    if depth > 3 {
        return None;
    }
    match val {
        Protocol16Value::String(s) => strict_special_instance_token(s).map(|_| s.trim().to_owned()),
        Protocol16Value::StringArray(items) => items
            .iter()
            .find(|s| strict_special_instance_token(s).is_some())
            .map(|s| s.trim().to_owned()),
        Protocol16Value::Array(items) => items
            .iter()
            .find_map(|item| find_special_instance_in_value(item, depth + 1)),
        Protocol16Value::Dictionary(pairs) => pairs
            .iter()
            .find_map(|(_, v)| find_special_instance_in_value(v, depth + 1)),
        _ => None,
    }
}

fn zone_label(raw: &str, catalog: &ItemCatalog) -> Option<String> {
    let name = raw.trim();
    if name.is_empty() {
        return None;
    }
    if let Some(special) = special_instance_zone_label(name) {
        return Some(special.to_owned());
    }
    if let Some(resolved) = catalog.resolve_cluster_name(name) {
        return Some(resolved);
    }
    if name.contains('@')
        || name.chars().all(|c| c.is_ascii_digit())
        || is_internal_cluster_token(name)
        || looks_like_instance_uuid(name)
    {
        return None;
    }
    Some(name.to_owned())
}

fn first_guid(params: &ParameterMap, keys: &[u8]) -> Option<Guid> {
    keys.iter().find_map(|k| params.get(k).and_then(guid_value))
}

#[derive(PartialEq)]
enum Actor {
    Local,
    Party(Uuid),
    Nearby(String),
}

#[derive(Debug, Clone)]
struct Player {
    fame_half_units: Option<i64>,
    in_party: bool,
    in_combat: bool,
    object: Option<i64>,
    last_health: Option<f64>,
    overheal: i64,
    equipment: Vec<i32>,
    deaths: Vec<Vec<i32>>,
    guild: Option<String>,
    alliance: Option<String>,
    guid: Option<Guid>,
    order: usize,
    is_leader: bool,
    player_name: String,
    weapon_id: Option<String>,
    damage_taken: i64,
    damage: i64,
    healing: i64,
    silver_units: i128,
    looted_items: Vec<LiveLootedItem>,
}

impl Player {
    fn has_activity(&self) -> bool {
        self.fame_half_units.is_some()
            || self.overheal > 0
            || self.damage > 0
            || self.damage_taken > 0
            || self.healing > 0
            || self.silver_units > 0
            || !self.looted_items.is_empty()
    }

    fn new(name: &str, weapon_id: Option<String>, order: usize) -> Self {
        Self {
            fame_half_units: None,
            in_party: false,
            in_combat: false,
            object: None,
            last_health: None,
            overheal: 0,
            equipment: Vec::new(),
            deaths: Vec::new(),
            guild: None,
            alliance: None,
            guid: None,
            order,
            is_leader: false,
            player_name: name.to_owned(),
            weapon_id,
            damage_taken: 0,
            damage: 0,
            healing: 0,
            silver_units: 0,
            looted_items: Vec::new(),
        }
    }
}

#[derive(Default)]
struct Mob {
    index: Option<i32>,
    last_spell: Option<i16>,
    health: Option<f64>,
    max_health: Option<f64>,
}

#[derive(Default)]
struct PendingPrice {
    retry_at_ms: i64,
    largest_stack: BTreeMap<i64, i64>,
    // Preserve unpriced stacks even after they fall out of both 12-item UI lists.
    local_stacks: Vec<LiveLootHighlight>,
}

#[derive(Debug, Clone)]
struct RecentDedupeKey {
    inventory: bool,
    local_pair: Option<uuid::Uuid>,
    anonymous: Option<LiveLootedItem>,
    ts_ms: i64,
    player_key: String,
    item_id: String,
    quality: u8,
    quantity: i64,
}

#[derive(Default)]
struct CombatWindow {
    first: Option<i64>,
    last: i64,
    accumulated: i64,
}

impl CombatWindow {
    fn record(&mut self, now_ms: i64) {
        self.first.get_or_insert(now_ms);
        self.last = self.last.max(now_ms);
    }

    fn elapsed_ms(&self) -> i64 {
        self.accumulated.saturating_add(self.first.map_or(0, |start| self.last.saturating_sub(start)))
    }

    fn close(&mut self) {
        self.accumulated = self.elapsed_ms();
        self.first = None;
    }
}

#[derive(Clone, Copy)]
enum SilverSource {
    Take = 1,
    Loot = 2,
    Party = 4,
}

struct PendingZone {
    id: Option<String>,
    map_type: Option<String>,
    map_data_type: Option<String>,
}

struct SilverPickup {
    at_ms: i64,
    raw: i64,
    sources: u8,
    credited_party: bool,
}

/// Pure, deterministic live session and CombatLoot state aggregator.
/// Stores ZERO world coordinates or entity positions (strict compliance).
pub struct SessionTracker {
    opcodes: PhotonEventsConfig,
    server: AlbionServer,
    generation: u64,
    accept_after_ms: i64,
    connected: bool,
    awaiting_cluster_join: bool,
    local_object_id: Option<i64>,
    inventory_guid: Option<Guid>,
    attached_loot: Option<AttachedLoot>,
    pending_batch: Option<PendingBatch>,
    local_player_name: Option<String>,
    fallback_player_hint: Option<String>,
    fallback_weapon_hint: Option<String>,
    detected_server: Option<AlbionServer>,
    region_candidate: Option<(AlbionServer, i64, i64)>,
    profile_mismatch: Option<ProfileMismatchInfo>,
    mismatched_object_id: Option<i64>,

    players: HashMap<Uuid, Player>,
    obj_to_guid: HashMap<i64, Uuid>,
    mobs: HashMap<i64, Mob>,
    // Legacy packets may carry only a name. Never use a name to replace a verified GUID.
    names: BTreeMap<String, Uuid>,
    local_guid: Option<Uuid>,
    satchel: i64,
    overheal: i64,
    spawned_items: HashMap<i64, SpawnedItem>,
    known_chests: HashMap<i64, KnownChest>,
    known_bags: HashMap<i64, KnownLootBag>,
    verified_loot_items: HashMap<i64, VerifiedLoot>,
    pub(super) zvz: ZvzLedger,
    own_corpse_item_ids: HashSet<i64>,
    recent_bag_sources: HashMap<String, i64>,

    // Zone / dungeon state
    current_zone_id: Option<String>,
    current_zone_name: Option<String>,
    joined_zone_id: Option<String>,
    zone_parent_id: Option<String>,
    content_type: Option<ContentType>,
    pending_zone: Option<PendingZone>,
    in_dungeon: bool,
    dungeon_chest_opened_in_zone: bool,

    // Context windows for attributing looted items to recently opened chests/bags
    last_opened_chest: Option<(ChestRarity, i64)>,
    last_opened_bag: Option<(String, i64)>,

    // Live session metrics
    started_at_ms: Option<i64>,
    paused_at_ms: Option<i64>,
    paused_ms: i64,
    last_activity_ms: Option<i64>,
    dungeons_completed: u32,
    estimated_silver: i64,
    chests: ChestCounts,
    loot_bags: LootBagsSummary,
    highlighted_loot: Vec<LiveLootHighlight>,
    recent_pickups: VecDeque<LiveLootHighlight>,
    next_highlight_seq: u64,
    pub(super) price_wake: std::sync::Arc<tokio::sync::Notify>,
    pending_prices: BTreeMap<(String, u8), PendingPrice>,
    session_unit_prices: HashMap<(String, u8), (i64, i64)>,
    session_priced_quantities: HashMap<(String, u8), i64>,

    // Personal totals span party transitions. Keep half a FixPoint unit
    // so the 50% premium on an odd base never loses precision.
    fame_half_units: i64,
    latest_fame_total: Option<i64>,
    completed_station_fame: Option<i64>,
    damage_taken: i64,
    damage_dealt: i64,
    healing_done: i64,
    personal_combat: CombatWindow,
    party_combat: CombatWindow,
    pub(super) prices_changed: bool,
    party_id: Option<i64>,
    last_disbanded_id: Option<i64>,
    party_started_at_ms: Option<i64>,
    party_active: bool,
    has_authoritative_party_roster: bool,
    local_party_placeholder_key: Option<String>,
    party_loot_feed: VecDeque<PartyLootFeedItem>,
    next_party_feed_seq: u64,
    pending_pickups: usize,
    recent_dedupe: VecDeque<RecentDedupeKey>,
    recent_silver: VecDeque<SilverPickup>,
    silver_fraction: i64,
    wallet: Wallet,
    mail_cache: MailCache,
    market_mail_income_fp: i128,
    market_mail_spent_fp: i128,
    market_mail_count: u32,
    zone_tier: Option<u8>,
    resources: BTreeMap<String, LiveLootHighlight>,

    // Persistent SQLite farming increment accumulator
    pending_farming: BTreeMap<i64, PendingFarmingDelta>,
    farming_counters: FarmingCounters,
    last_active_tick_ms: Option<i64>,
}

impl SessionTracker {
    pub fn new(opcodes: PhotonEventsConfig, server: AlbionServer) -> Self {
        Self {
            opcodes,
            server,
            generation: 0,
            accept_after_ms: i64::MIN,
            connected: false,
            awaiting_cluster_join: false,
            local_object_id: None,
            inventory_guid: None,
            attached_loot: None,
            pending_batch: None,
            local_player_name: None,
            fallback_player_hint: None,
            fallback_weapon_hint: None,
            detected_server: None,
            region_candidate: None,
            profile_mismatch: None,
            mismatched_object_id: None,
            players: HashMap::new(), obj_to_guid: HashMap::new(), mobs: HashMap::new(),
            names: BTreeMap::new(), local_guid: None, satchel: 0, overheal: 0,
            spawned_items: HashMap::new(),
            known_chests: HashMap::new(),
            known_bags: HashMap::new(),
            verified_loot_items: HashMap::new(),
            zvz: ZvzLedger::default(),
            own_corpse_item_ids: HashSet::new(),
            recent_bag_sources: HashMap::new(),
            current_zone_id: None,
            current_zone_name: None,
            joined_zone_id: None,
            zone_parent_id: None,
            content_type: None,
            pending_zone: None,
            in_dungeon: false,
            dungeon_chest_opened_in_zone: false,
            last_opened_chest: None,
            last_opened_bag: None,
            started_at_ms: None,
            paused_at_ms: None,
            paused_ms: 0,
            last_activity_ms: None,
            dungeons_completed: 0,
            estimated_silver: 0,
            chests: ChestCounts::default(),
            loot_bags: LootBagsSummary::default(),
            highlighted_loot: Vec::new(),
            recent_pickups: VecDeque::new(),
            next_highlight_seq: 1,
            price_wake: Default::default(),
            pending_prices: BTreeMap::new(),
            session_unit_prices: HashMap::new(),
            session_priced_quantities: HashMap::new(),
            fame_half_units: 0,
            latest_fame_total: None,
            completed_station_fame: None,
            damage_taken: 0,
            damage_dealt: 0,
            healing_done: 0,
            personal_combat: CombatWindow::default(),
            party_combat: CombatWindow::default(),
            prices_changed: false,
            party_id: None,
            last_disbanded_id: None,
            party_started_at_ms: None,
            party_active: false,
            has_authoritative_party_roster: false,
            local_party_placeholder_key: None,
            party_loot_feed: VecDeque::new(),
            next_party_feed_seq: 1,
            pending_pickups: 0,
            recent_dedupe: VecDeque::new(),
            recent_silver: VecDeque::new(),
            silver_fraction: 0,
            wallet: Wallet::default(),
            mail_cache: MailCache::default(),
            market_mail_income_fp: 0,
            market_mail_spent_fp: 0,
            market_mail_count: 0,
            zone_tier: None,
            resources: BTreeMap::new(),
            pending_farming: BTreeMap::new(),
            farming_counters: FarmingCounters::default(),
            last_active_tick_ms: None,
        }
    }

    pub fn opcodes(&self) -> &PhotonEventsConfig {
        &self.opcodes
    }

    pub fn detected_local_player(&self) -> Option<(AlbionServer, String)> {
        self.local_player_name
            .as_ref()
            .filter(|n| !n.trim().is_empty())
            .map(|n| (self.server, n.clone()))
    }

    fn farming_target_player_name(&self) -> Option<String> {
        self.local_player_name
            .clone()
            .or_else(|| self.fallback_player_hint.clone())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    }

    fn farming_at(&mut self, ms: i64) -> &mut PendingFarmingDelta {
        self.pending_farming.entry(ms.div_euclid(UTC_DAY_MS)).or_default()
    }

    fn record_active_tick(&mut self, now_ms: i64) {
        if let Some(prev) = self.last_active_tick_ms {
            // Credit at most one short active step. Never count the time asleep.
            let step = now_ms.saturating_sub(prev).clamp(0, MAX_ACTIVE_STEP_MS);
            let before = step.min(UTC_DAY_MS - prev.rem_euclid(UTC_DAY_MS));
            if before > 0 {
                let pending = self.farming_at(prev);
                pending.active_ms = pending.active_ms.saturating_add(before);
            }
            if step > before {
                let pending = self.farming_at(prev.saturating_add(before));
                pending.active_ms = pending.active_ms.saturating_add(step - before);
            }
        }
        self.last_active_tick_ms = Some(now_ms);
    }

    // Snapshot cumulative counters before the first event of a new UTC day and
    // at normal flushes. This also accounts for the last events on exit, without
    // relying on the timing of the throttled UI broadcast or the selected profile.
    fn persist_counters(&mut self, db: &Database, now_ms: i64) {
        let Some(date) = DateTime::<Utc>::from_timestamp_millis(now_ms) else { return };
        let mut session = self.build_live_session_payload(now_ms);
        session.detected_player_name = self.farming_target_player_name();
        if let Err(error) = self.farming_counters.observe(db, &session, date.date_naive()) {
            eprintln!("No se pudieron guardar las estadísticas diarias: {error}");
        }
    }

    pub(super) fn flush_farming(&mut self, db: &Database, now_ms: i64, finalize: bool) {
        if let Some(last) = self.last_activity_ms {
            self.persist_counters(db, last);
        }
        for delta in self.drain_farming_deltas(now_ms, finalize) {
            if let Err(error) = db.record_farming_delta(&delta) {
                eprintln!("No se pudo guardar el botín diario: {error}");
            }
        }
    }

    // A delayed price belongs to the pickup date, even after an earlier flush.
    fn drain_farming_deltas(&mut self, now_ms: i64, finalize: bool) -> Vec<FarmingStatsDelta> {
        if self.connected {
            self.record_active_tick(now_ms);
        }
        let Some(player_name) = self.farming_target_player_name() else { return Vec::new() };
        let mut deltas = Vec::new();
        for (day, pending) in std::mem::take(&mut self.pending_farming) {
            let Some(date) = DateTime::<Utc>::from_timestamp_millis(day.saturating_mul(UTC_DAY_MS)) else {
                continue;
            };
            let mut delta = FarmingStatsDelta {
                server: self.server,
                player_name: player_name.clone(),
                date_utc: date.date_naive().to_string(),
                estimated_silver: pending.estimated_silver,
                active_minutes: pending.active_ms / 60_000,
                dungeons_completed: pending.dungeons_completed,
                chests_green: i64::from(pending.chests.green),
                chests_blue: i64::from(pending.chests.blue),
                chests_purple: i64::from(pending.chests.purple),
                chests_gold: i64::from(pending.chests.gold),
                items_looted: pending.items_looted,
                best_drop_item_id: pending.best_drop_item_id,
                best_drop_name_es: pending.best_drop_name_es,
                best_drop_name_en: pending.best_drop_name_en,
                best_drop_silver: pending.best_drop_silver,
            };
            let remainder = pending.active_ms % 60_000;
            if finalize || day < now_ms.div_euclid(UTC_DAY_MS) {
                if remainder >= 30_000 || (finalize && delta.active_minutes == 0 && remainder > 0 && !delta.is_empty()) {
                    delta.active_minutes = delta.active_minutes.saturating_add(1);
                }
            } else if remainder > 0 {
                self.pending_farming.entry(day).or_default().active_ms = remainder;
            }
            if !delta.is_empty() {
                deltas.push(delta);
            }
        }
        deltas
    }

    #[cfg(test)]
    pub(super) fn drain_farming_delta(&mut self, now_ms: i64, finalize: bool) -> Option<FarmingStatsDelta> {
        let mut deltas = self.drain_farming_deltas(now_ms, finalize);
        assert!(deltas.len() <= 1, "use drain_farming_deltas for multi-day sessions");
        deltas.pop()
    }

    pub fn set_opcodes(&mut self, opcodes: PhotonEventsConfig) {
        self.opcodes = opcodes;
    }

    pub fn server(&self) -> AlbionServer {
        self.server
    }

    pub(super) fn generation(&self) -> u64 {
        self.generation
    }

    pub(super) fn accepts_packet(&self, timestamp_ms: i64) -> bool {
        timestamp_ms >= self.accept_after_ms
    }

    fn replace_session(&mut self, server: AlbionServer, now_ms: i64) {
        let mut next = Self::new(self.opcodes.clone(), server);
        next.price_wake = self.price_wake.clone();
        next.generation = self.generation.wrapping_add(1);
        next.accept_after_ms = now_ms;
        *self = next;
    }

    pub fn set_server(&mut self, server: AlbionServer) {
        if self.server != server {
            self.replace_session(server, i64::MIN);
        }
    }

    pub(super) fn select_profile(
        &mut self,
        db: &Database,
        server: AlbionServer,
        name: Option<String>,
        weapon: Option<String>,
        now_ms: i64,
    ) -> bool {
        let name = name.map(|n| n.trim().to_owned()).filter(|n| !n.is_empty());
        let current = self.fallback_player_hint.as_deref();
        let same = match (&name, current) {
            (Some(a), Some(b)) => a.eq_ignore_ascii_case(b),
            (None, None) => true,
            _ => false,
        };
        let already_detected = self.local_player_name.as_ref().zip(name.as_ref())
            .is_some_and(|(a, b)| a.eq_ignore_ascii_case(b));
        let changed = self.server != server || (!same && !already_detected);
        if changed {
            self.flush_farming(db, now_ms, true);
            self.replace_session(server, now_ms);
        } else if self.profile_mismatch.is_some() {
            self.profile_mismatch = None;
            self.mismatched_object_id = None;
            if let Some(paused_at) = self.paused_at_ms.take() {
                self.paused_ms = self
                    .paused_ms
                    .saturating_add(now_ms.saturating_sub(paused_at).max(0));
            }
        }
        self.set_local_player_hint(name);
        self.set_local_player_weapon_hint(weapon);
        changed
    }

    pub fn profile_mismatch(&self) -> Option<&ProfileMismatchInfo> {
        self.profile_mismatch.as_ref()
    }

    pub fn is_profile_mismatched(&self) -> bool {
        self.profile_mismatch.is_some()
    }

    fn expected_profile_name(&self) -> Option<&str> {
        self.fallback_player_hint
            .as_deref()
            .or(self.local_player_name.as_deref())
    }

    fn pause_for_profile_mismatch(
        &mut self,
        detected_player_name: Option<String>,
        detected_server: Option<AlbionServer>,
        db: &Database,
        now_ms: i64,
    ) -> bool {
        let was_mismatched = self.profile_mismatch.is_some();
        if !was_mismatched {
            self.flush_farming(db, now_ms, true);
            if self.started_at_ms.is_some() && self.paused_at_ms.is_none() {
                self.paused_at_ms = Some(now_ms);
            }
            self.last_active_tick_ms = None;
        }
        let next = ProfileMismatchInfo {
            detected_player_name: detected_player_name
                .or_else(|| self.profile_mismatch.as_ref().and_then(|m| m.detected_player_name.clone())),
            detected_server: detected_server
                .or(self.detected_server)
                .or_else(|| self.profile_mismatch.as_ref().and_then(|m| m.detected_server)),
            active_profile_name: self.expected_profile_name().map(str::to_owned),
            active_server: self.server,
        };
        let changed = self.profile_mismatch.as_ref() != Some(&next);
        self.profile_mismatch = Some(next);
        changed
    }

    // A successful Join is authoritative. When capture starts mid-zone, require
    // five seconds of continuous inbound world events before flagging a mismatch.
    pub(super) fn accept_capture_region(
        &mut self,
        server: Option<AlbionServer>,
        messages: &[PhotonMessage],
        now: i64,
        db: &Database,
    ) -> bool {
        if self.accept_region(server, messages) {
            self.region_candidate = None;
            return true;
        }
        let Some(region) = server else { return false };
        if !messages
            .iter()
            .any(|m| matches!(m, PhotonMessage::EventData { .. }))
        {
            return false;
        }
        let (candidate, start, last) = self.region_candidate.get_or_insert((region, now, now));
        if *candidate != region || !(0..=5000).contains(&now.saturating_sub(*last)) {
            self.region_candidate = Some((region, now, now));
            return false;
        }
        *last = now;
        if now.saturating_sub(*start) < 5000 {
            return false;
        }
        self.detected_server = Some(region);
        self.region_candidate = None;
        self.pause_for_profile_mismatch(None, Some(region), db, now);
        true
    }

    // A region probe is not a login. Only bind the region from the datagram
    // carrying a successful world join, never from a previous packet.
    pub(super) fn accept_region(
        &mut self,
        server: Option<AlbionServer>,
        messages: &[PhotonMessage],
    ) -> bool {
        let join = &self.opcodes.join_response;
        if messages.iter().any(|message| matches!(message,
            PhotonMessage::OperationResponse { albion_code, parameters, return_code: 0, .. }
                if join.op_codes.contains(albion_code)
                    && first_i64(parameters, &join.local_object_id_keys).is_some_and(|id| id > 0)
        )) {
            self.detected_server = server;
            return true;
        }
        server.is_none_or(|s| s == self.detected_server.unwrap_or(self.server))
    }

    /// Flushes the active profile's accumulated stats and starts a fresh, isolated live session
    /// for the detected character/server from the current profile mismatch.
    pub fn adopt_detected_session(
        &mut self,
        db: &Database,
        now_ms: i64,
    ) -> Option<(AlbionServer, Option<String>)> {
        let mismatch = self.profile_mismatch.take()?;
        let target_server = mismatch.detected_server.unwrap_or(self.server);
        let target_name = mismatch
            .detected_player_name
            .map(|n| n.trim().to_owned())
            .filter(|n| !n.is_empty());
        self.flush_farming(db, now_ms, true);
        self.replace_session(target_server, now_ms);
        self.set_local_player_hint(target_name.clone());
        if let Some(ref name) = target_name {
            self.local_player_name = Some(name.clone());
            self.zvz.bind_local(name);
        }
        Some((target_server, target_name))
    }

    // Only successful Join responses or a NewCharacter matching an ID-only Join
    // establish local identity. When a different character or server is detected,
    // pause capture without mutating or mixing into the active profile's session.
    fn check_profile_mismatch(
        &mut self,
        msg: &PhotonMessage,
        db: &Database,
        now_ms: i64,
    ) -> (bool, bool) {
        let detected_name: Option<String> = match msg {
            PhotonMessage::OperationResponse {
                albion_code,
                parameters,
                return_code: 0,
                ..
            } if self.opcodes.join_response.op_codes.contains(albion_code) => {
                let obj_id = first_i64(parameters, &self.opcodes.join_response.local_object_id_keys)
                    .filter(|&id| id > 0);
                let name = first_str(parameters, &self.opcodes.join_response.player_name_keys)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned);
                if name.is_none() && obj_id.is_some() && self.detected_server.is_some_and(|s| s != self.server) {
                    self.mismatched_object_id = obj_id;
                    return (true, self.pause_for_profile_mismatch(None, self.detected_server, db, now_ms));
                }
                if name.is_none() && self.profile_mismatch.is_some() {
                    self.mismatched_object_id = obj_id;
                }
                name
            }
            PhotonMessage::EventData {
                albion_code,
                parameters,
                ..
            } if self.opcodes.new_character.event_codes.contains(albion_code) => {
                let obj_id = first_i64(parameters, &self.opcodes.new_character.object_id_keys);
                let matches_mismatched = self.profile_mismatch.is_some()
                    && self.mismatched_object_id.is_some()
                    && self.mismatched_object_id == obj_id;
                let matches_id_only_local = self.profile_mismatch.is_none()
                    && self.local_player_name.is_none()
                    && self.local_object_id.is_some()
                    && self.local_object_id == obj_id
                    && self.local_guid.is_none();
                if matches_mismatched || matches_id_only_local {
                    first_str(parameters, &self.opcodes.new_character.player_name_keys)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_owned)
                } else {
                    None
                }
            }
            _ => None,
        };

        let server_mismatched = self
            .detected_server
            .is_some_and(|srv| srv != self.server);

        if let Some(name) = detected_name {
            let name_matches = self
                .expected_profile_name()
                .is_none_or(|expected| expected.eq_ignore_ascii_case(&name));
            if !name_matches || server_mismatched {
                let changed = self.pause_for_profile_mismatch(
                    Some(name),
                    self.detected_server.or(Some(self.server)),
                    db,
                    now_ms,
                );
                return (true, changed);
            }
            if self.profile_mismatch.is_some() {
                self.profile_mismatch = None;
                self.mismatched_object_id = None;
                if let Some(paused_at) = self.paused_at_ms.take() {
                    self.paused_ms = self
                        .paused_ms
                        .saturating_add(now_ms.saturating_sub(paused_at).max(0));
                }
                return (false, true);
            }
        }

        (self.profile_mismatch.is_some(), false)
    }

    pub fn set_local_player_hint(&mut self, name: Option<String>) {
        self.fallback_player_hint = name.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    }

    pub fn set_local_player_weapon_hint(&mut self, weapon: Option<String>) {
        self.fallback_weapon_hint = weapon.as_deref().and_then(main_hand_id);
    }

    pub fn set_connected(&mut self, connected: bool, now_ms: i64) -> bool {
        let changed = self.connected != connected;
        self.connected = connected;
        if connected {
            if let Some(paused_at) = self.paused_at_ms.take() {
                self.paused_ms = self.paused_ms.saturating_add(now_ms.saturating_sub(paused_at).max(0));
            }
            if self.started_at_ms.is_none() {
                self.started_at_ms = Some(now_ms);
                self.last_activity_ms = Some(now_ms);
            }
            self.record_active_tick(now_ms);
        } else {
            if changed {
                self.paused_at_ms = Some(now_ms);
            }
            self.last_active_tick_ms = None;
            self.region_candidate = None;
            self.zvz.clear_zone();
            // Object IDs expire on interruption. Only roster events change party membership.
            self.personal_combat.close();
            self.party_combat.close();
            self.local_object_id = None;
            self.current_zone_id = None;
            self.current_zone_name = None;
            self.joined_zone_id = None;
            self.zone_parent_id = None;
            self.content_type = None;
            self.pending_zone = None;
            self.zone_tier = None;
            self.wallet.rebase(None);
            self.in_dungeon = false;
            self.dungeon_chest_opened_in_zone = false;
            self.clear_objects(false);
            self.awaiting_cluster_join = false;

            self.recent_dedupe.clear();
            self.recent_silver.clear();
            self.inventory_guid = None;
            self.attached_loot = None;
            self.pending_batch = None;
            self.spawned_items.clear();
            self.verified_loot_items.clear();
            self.own_corpse_item_ids.clear();
            self.known_bags.clear();
            self.known_chests.clear();
            self.recent_bag_sources.clear();
            self.last_opened_bag = None;
            self.last_opened_chest = None;
        }
        changed
    }

    /// Resets session counters and combat/loot metrics while preserving the live connection & known entity names.
    pub fn reset_session(&mut self, now_ms: i64) {
        self.generation = self.generation.wrapping_add(1);
        self.accept_after_ms = now_ms;
        self.started_at_ms = if self.connected { Some(now_ms) } else { None };
        self.paused_at_ms = None;
        self.paused_ms = 0;
        self.last_activity_ms = self.started_at_ms;
        self.last_active_tick_ms = if self.connected { Some(now_ms) } else { None };
        self.pending_farming.clear();
        self.farming_counters = FarmingCounters::default();
        self.zvz.reset();
        self.dungeons_completed = 0;
        self.estimated_silver = 0;
        self.fame_half_units = 0;
        self.latest_fame_total = None;
        self.completed_station_fame = None;
        self.damage_taken = 0;
        self.damage_dealt = 0;
        self.personal_combat = CombatWindow::default();
        self.party_combat = CombatWindow::default();
        self.healing_done = 0;
        self.chests = ChestCounts::default();
        self.loot_bags = LootBagsSummary::default();
        self.highlighted_loot.clear();
        self.pending_prices.clear();
        self.session_unit_prices.clear();
        self.session_priced_quantities.clear();
        self.verified_loot_items.clear();
        self.own_corpse_item_ids.clear();
        self.recent_pickups.clear();
        self.recent_dedupe.clear();
        self.recent_silver.clear();
        self.silver_fraction = 0;
        self.wallet.reset();
        self.market_mail_income_fp = 0;
        self.market_mail_spent_fp = 0;
        self.market_mail_count = 0;
        self.resources.clear();
        self.recent_bag_sources.clear();
        for bag in self.known_bags.values_mut() {
            bag.opened = false;
        }
        self.pending_batch = None;
        self.attached_loot = None;
        self.dungeon_chest_opened_in_zone = false;
        self.last_opened_chest = None;
        self.last_opened_bag = None;
        self.party_loot_feed.clear();
        self.pending_pickups = 0;
        self.overheal = 0;
        self.satchel = 0;

        // Keep current party roster names/weapons, but reset their damage, healing, and looted items.
        self.party_started_at_ms = self.is_in_party().then_some(now_ms);
        for member in self.players.values_mut() {
            member.fame_half_units = None;
            member.overheal = 0;
            member.deaths.clear();
            member.last_health = None;
            member.damage_taken = 0;
            member.damage = 0;
            member.healing = 0;
            member.silver_units = 0;
            member.looted_items.clear();
        }
    }

    pub fn build_live_session_payload(&self, now_ms: i64) -> LiveSessionPayload {
        let elapsed_ms = self.started_at_ms.map_or(0, |start| {
            self.paused_at_ms.unwrap_or(now_ms)
                .saturating_sub(start).saturating_sub(self.paused_ms).max(0)
        });
        // Preserve the session counters across joins, but display the same local
        // damage and time window as the active party ranking.
        let local = self.by_name(&self.local_party_key_and_name().0)
            .filter(|_| self.is_in_party());
        let (damage_dealt, combat) = match local {
            Some(m) => (m.damage, &self.party_combat),
            None => (self.damage_dealt, &self.personal_combat),
        };
        let silver_spent = self.wallet.snapshot();
        // Session spending includes the sale tax. Restore gross proceeds here
        // without changing party loot or the persisted farming counters.
        let income = silver_spent.trade_received
            .saturating_add(silver_spent.sale_net)
            .saturating_add(silver_spent.sale_tax);
        LiveSessionPayload {
            server: self.server,
            status: if self.connected && self.profile_mismatch.is_none() {
                "active".to_string()
            } else {
                "waiting".to_string()
            },
            started_at: self.started_at_ms,
            elapsed_ms,
            dungeons_completed: self.dungeons_completed,
            estimated_silver: self.estimated_silver.saturating_add(income),
            total_fame: self.fame_half_units / FAME_UNITS,
            satchel_fame: self.satchel / FIX_POINT, overheal: self.overheal,
            fame_per_hour: (elapsed_ms >= 60_000)
                .then(|| rate(self.fame_half_units, 3_600_000 / FAME_UNITS, elapsed_ms)),
            damage_taken: self.damage_taken,
            damage_dealt,
            healing_done: self.healing_done,
            dps: rate(damage_dealt, 1000, combat.elapsed_ms()),
            chests: self.chests,
            loot_bags: self.loot_bags,
            highlighted_loot: self.highlighted_loot.clone(),
            recent_pickups: self.recent_pickups.iter().cloned().collect(),
            resources: self.resources.values().cloned().collect(),
            silver_spent,
            silver_pickups: self.wallet.silver_pickups.clone(),
            respec: self.wallet.respec.clone(),
            market_mail_income: (self.market_mail_income_fp / i128::from(FIX_POINT))
                .min(i128::from(i64::MAX)) as i64,
            market_mail_spent: (self.market_mail_spent_fp / i128::from(FIX_POINT))
                .min(i128::from(i64::MAX)) as i64,
            market_mail_count: self.market_mail_count,
            zone_tier: self.zone_tier,
            zone_name: self.current_zone_name.clone(),
            zone_id: self.joined_zone_id.clone(),
            zone_parent_id: self.zone_parent_id.clone(),
            content_type: self.content_type,
            detected_player_name: self.local_player_name.clone(),
            profile_mismatch: self.profile_mismatch.clone(),
        }
    }

    pub fn is_in_party(&self) -> bool {
        self.party_active
    }

    pub fn build_combat_loot_update(&self, now_ms: i64) -> CombatLootLiveUpdate {
        self.combat_loot_snapshot(now_ms, LIVE_PARTY_FEED_SIZE)
    }

    // Retain every pickup for audit. Send only the live window plus enough
    // overlap to join bursts larger than the window to the previous snapshot.
    pub(super) fn take_combat_update(&mut self, now_ms: i64) -> CombatLootLiveUpdate {
        let count = std::mem::take(&mut self.pending_pickups);
        self.combat_loot_snapshot(now_ms, LIVE_PARTY_FEED_SIZE.max(count + 1))
    }

    pub(super) fn combat_loot_snapshot(&self, now_ms: i64, feed_size: usize) -> CombatLootLiveUpdate {
        let mut roster: Vec<_> = self.players.values().filter(|p| p.in_party || p.has_activity()).collect();
        roster.sort_by(|a,b| (!a.in_party, a.order, &a.player_name).cmp(&(!b.in_party, b.order, &b.player_name)));
        let active = roster.iter().filter(|m| m.in_party).count();
        let (local_key, _, _) = self.local_party_key_and_name();
        let members: Vec<_> = roster.into_iter().map(|m| {
                let departed = !m.in_party;
                let direct_silver = i64::try_from(m.silver_units / i128::from(FIX_POINT))
                    .unwrap_or(i64::MAX);
                let estimated_silver = m.looted_items.iter().fold(direct_silver, |acc, it| {
                    acc.saturating_add(it.quantity.saturating_mul(it.estimated_unit_value))
                });
                let live_weapon = m
                    .weapon_id
                    .as_ref()
                    .filter(|w| !w.starts_with("ITEM_"))
                    .cloned();
                let is_local = m.player_name.eq_ignore_ascii_case(&local_key)
                    || (local_key == LOCAL_PARTY_PLACEHOLDER_KEY
                        && m.player_name == "Tú");
                // Keep the profile fallback until a live main hand is available.
                let profile_matches = self.fallback_player_hint.as_deref()
                    .is_none_or(|name| name.eq_ignore_ascii_case(&m.player_name));
                let weapon_id = live_weapon
                    .or_else(|| if is_local && profile_matches { self.fallback_weapon_hint.clone() } else { None })
                    .filter(|w| !w.is_empty());
                LiveCombatPlayer {
                    is_local,
                    fame: m.fame_half_units.map(|gain| gain / FAME_UNITS),
                    estimated_fame: 0,
                    overheal: m.overheal,
                    last_lethal_equipment: m.deaths.last().cloned(),
                    player_id: m.guid.map(|id| id.to_string()),
                    departed,
                    is_leader: m.is_leader && !departed,
                    player_name: m.player_name.clone(),
                    role: party_role(weapon_id.as_deref(), m.damage, m.healing),
                    direct_silver,
                    weapon_id,
                    damage_taken: m.damage_taken,
                    damage: m.damage,
                    healing: m.healing,
                    estimated_silver,
                    looted_items: m.looted_items.clone(),
                }
            })
            .collect();

        // Exact invariant: party_total_loot_silver is ALWAYS strictly equal to sum(member.estimated_silver).
        let party_total_loot_silver = members
            .iter()
            .fold(0_i64, |acc, m| acc.saturating_add(m.estimated_silver));

        CombatLootLiveUpdate {
            connected: self.connected,
            in_party: self.is_in_party(),
            party_member_count: active,
            party_started_at_ms: self.party_started_at_ms,
            combat_elapsed_ms: self.party_combat.elapsed_ms(),
            party_total_loot_silver,
            zone_name: self.current_zone_name.clone(),
            party_members: members,
            party_loot_feed: self.party_loot_feed.iter().take(feed_size).cloned().collect(),
            updated_at_ms: now_ms,
        }
    }

    /// Processes a single decoded Photon message and returns flags indicating which UI feeds changed.
    pub fn process_message(
        &mut self,
        msg: &PhotonMessage,
        now_ms: i64,
        catalog: &ItemCatalog,
        db: &Database,
    ) -> TrackerUpdateFlags {
        let mut flags = TrackerUpdateFlags::default();
        if !self.accepts_packet(now_ms) {
            return flags;
        }
        let (paused_for_mismatch, mismatch_changed) = self.check_profile_mismatch(msg, db, now_ms);
        if mismatch_changed {
            flags.session_changed = true;
        }
        if paused_for_mismatch {
            return flags;
        }
        if !self.connected {
            self.set_connected(true, now_ms);
            flags.session_changed = true;
            flags.combat_loot_changed = true;
        }
        if self.started_at_ms.is_none() {
            self.started_at_ms = Some(now_ms);
            flags.session_changed = true;
        }
        if let Some(prev) = self.last_activity_ms {
            if prev.div_euclid(UTC_DAY_MS) != now_ms.div_euclid(UTC_DAY_MS) {
                self.persist_counters(db, prev);
            }
        }
        self.last_activity_ms = Some(now_ms);
        self.record_active_tick(now_ms);
        flags.session_changed |= self.wallet.observe(msg, &self.opcodes, self.local_object_id, now_ms);

        match msg {
            PhotonMessage::OperationResponse {
                albion_code,
                parameters,
                return_code,
                ..
            } => {
                if *return_code != 0 {
                    return flags;
                }
                if *albion_code == 174 {
                    self.mail_cache.store(parameters);
                } else if *albion_code == 176 {
                    flags.session_changed |= self.read_market_mail(parameters, db, now_ms);
                }
                // Operation 231 is PartyMakeLeader. Only event 231 means disband.
                if self
                    .opcodes
                    .party_updates
                    .make_leader_ops
                    .contains(albion_code)
                {
                    self.handle_party_leader(parameters, &mut flags);
                }
                if self.opcodes.join_response.op_codes.contains(albion_code) {
                    self.handle_join_response(parameters, catalog, &mut flags);
                }
                if self.opcodes.change_cluster.op_codes.contains(albion_code) {
                    self.handle_cluster_change(parameters, catalog, &mut flags);
                }
            }
            PhotonMessage::EventData {
                albion_code,
                parameters,
                ..
            } => {
                if self
                    .opcodes
                    .change_cluster
                    .event_codes
                    .contains(albion_code)
                {
                    self.handle_cluster_change(parameters, catalog, &mut flags);
                }
                if self.opcodes.new_character.event_codes.contains(albion_code) {
                    self.handle_new_character(parameters, catalog, &mut flags);
                }
                if self
                    .opcodes
                    .character_equipment_changed
                    .event_codes
                    .contains(albion_code)
                {
                    self.handle_character_equipment_changed(parameters, catalog, &mut flags);
                }
                // Multiple legitimate per-item awards share a lifetime total.
                // E71 closes that batch before any retransmission arrives.
                if self.opcodes.silver_spent.station_finished_events.contains(albion_code)
                    && self.local_object_id.is_some()
                    && first_i64(parameters, &[self.opcodes.silver_spent.actor_key]) == self.local_object_id
                {
                    self.completed_station_fame = self.latest_fame_total;
                }
                if self.opcodes.update_fame.event_codes.contains(albion_code) {
                    self.handle_update_fame(parameters, &mut flags);
                }
                if self.opcodes.combat_death.event_codes.contains(albion_code) {
                    if first_bool(parameters, &[17]) != Some(false) {
                        let name =
                            first_str(parameters, &self.opcodes.combat_death.victim_name_keys);
                        let victim = first_i64(parameters, &[0])
                            .and_then(|o| self.obj_to_guid.get(&o))
                            .or_else(|| self.names.get(&name?.to_ascii_lowercase()));
                        let player = victim.and_then(|id| self.players.get_mut(id));
                        if let Some(p) = player {
                            if first_bool(parameters, &[17]) == Some(true) {
                                p.deaths.push(p.equipment.clone());
                                flags.combat_loot_changed |= p.in_party;
                            }
                            self.zvz.combat(now_ms, Some(&p.player_name));
                        } else if name.is_some() {
                            self.zvz.combat(now_ms, name);
                        }
                    }
                }
                if let Some(obj) = first_i64(parameters, &[0]).filter(|v| *v > 0) {
                    if self.opcodes.leave.event_codes.contains(albion_code) {
                        self.mobs.remove(&obj);
                    } else if self.opcodes.new_mob.event_codes.contains(albion_code) {
                        if self.mobs.len() >= MAX_ENTITY_NAMES {
                            self.mobs.retain(|_, mob| mob.index.is_some());
                            if self.mobs.len() >= MAX_ENTITY_NAMES {
                                self.mobs.clear();
                            }
                        }
                        self.mobs.insert(
                            obj,
                            Mob {
                                index: first_i32(parameters, &[1]),
                                health: first_f64(parameters, &[13]).filter(|v| v.is_finite()),
                                max_health: first_f64(parameters, &[14])
                                    .filter(|v| v.is_finite() && *v > 0.0),
                                last_spell: None,
                            },
                        );
                    } else if self.opcodes.combat_state.event_codes.contains(albion_code) {
                        let active = first_bool(parameters, &[1]).unwrap_or(false)
                            || first_bool(parameters, &[2]).unwrap_or(false);
                        if let Some(p) = self
                            .obj_to_guid
                            .get(&obj)
                            .and_then(|id| self.players.get_mut(id))
                            .filter(|p| p.in_party || self.local_object_id == Some(obj))
                        {
                            p.in_combat = active;
                            if self.local_object_id == Some(obj) {
                                self.personal_combat.record(now_ms);
                                if !active {
                                    self.personal_combat.close();
                                }
                                flags.session_changed = true;
                            }
                            if p.in_party {
                                self.party_combat.record(now_ms);
                                if !self.players.values().any(|m| m.in_party && m.in_combat) {
                                    self.party_combat.close();
                                }
                                flags.combat_loot_changed = true;
                            }
                        }
                    }
                }
                let health = &self.opcodes.health_update;
                let batch = health.batch_event_codes.contains(albion_code);
                if batch || health.event_codes.contains(albion_code) {
                    let mut hit = TrackerUpdateFlags::default();
                    if batch {
                        self.handle_health_updates_batch(parameters, &mut hit);
                    } else {
                        self.handle_health_update(parameters, &mut hit);
                    }
                    if hit.session_changed {
                        self.personal_combat.record(now_ms);
                        flags.session_changed = true;
                    }
                    if hit.combat_loot_changed {
                        self.party_combat.record(now_ms);
                        flags.combat_loot_changed = true;
                    }
                }
                if self
                    .opcodes
                    .new_simple_item
                    .event_codes
                    .contains(albion_code)
                {
                    self.handle_new_simple_item(parameters, catalog);
                }
                if self
                    .opcodes
                    .new_equipment_item
                    .event_codes
                    .contains(albion_code)
                {
                    self.handle_new_equipment_item(parameters, catalog);
                }
                if self
                    .opcodes
                    .inventory_put_item
                    .event_codes
                    .contains(albion_code)
                {
                    self.handle_inventory_put_item(parameters, now_ms, catalog, db, &mut flags);
                }
                if self
                    .opcodes
                    .inventory_batch
                    .state_event_codes
                    .contains(albion_code)
                {
                    self.handle_inventory_state(parameters, now_ms, catalog, db, &mut flags);
                }
                if self
                    .opcodes
                    .harvest_finished
                    .event_codes
                    .contains(albion_code)
                {
                    self.handle_harvest_finished(parameters, now_ms, catalog, db, &mut flags);
                }
                if self
                    .opcodes
                    .other_grabbed_loot
                    .event_codes
                    .contains(albion_code)
                {
                    self.handle_other_grabbed_loot(parameters, now_ms, catalog, db, &mut flags);
                }
                if self.opcodes.take_silver.event_codes.contains(albion_code) {
                    let cfg = &self.opcodes.take_silver;
                    if let Some(silver) = TakeSilver::parse(parameters, cfg) {
                        let actor = first_i64(parameters, &cfg.object_id_keys);
                        // Preserve the anonymous mid-session ground-silver feed only
                        // when neither a local identity nor a known foreign actor exists.
                        if actor.is_some_and(|id| {
                            self.actor_by_id(id) == Some(Actor::Local)
                                || (self.local_object_id.is_none()
                                    && self.local_player_name.is_none()
                                    && self.fallback_player_hint.is_none()
                                    && !self.obj_to_guid.contains_key(&id))
                        }) {
                            let net = silver.net();
                            let pickup = first_i64(parameters, &[cfg.timestamp_key])
                                .zip(first_i64(parameters, &[cfg.target_key]))
                                .filter(|&(stamp, target)| stamp > 0 && target > 0);
                            if self.wallet.take_silver(pickup, silver) {
                                flags.session_changed = true;
                                self.record_silver(net, SilverSource::Take, now_ms, &mut flags);
                            }
                        }
                    }
                }
                if self.opcodes.new_loot.event_codes.contains(albion_code) {
                    self.handle_new_loot(parameters);
                }
                if self
                    .opcodes
                    .attach_item_container
                    .event_codes
                    .contains(albion_code)
                {
                    self.handle_attach_item_container(parameters, now_ms, &mut flags);
                }
                if self
                    .opcodes
                    .new_loot_chest
                    .event_codes
                    .contains(albion_code)
                {
                    self.handle_new_loot_chest(parameters);
                }
                if self
                    .opcodes
                    .update_loot_chest
                    .event_codes
                    .contains(albion_code)
                {
                    self.handle_update_loot_chest(parameters, now_ms, &mut flags);
                }
                if self.opcodes.chest_opened.event_codes.contains(albion_code) {
                    self.handle_chest_opened(parameters, now_ms, &mut flags);
                }
                if self
                    .opcodes
                    .party_updates
                    .order_events
                    .contains(albion_code)
                    && self.matches_party(parameters, 0)
                {
                    self.handle_party_order(parameters, &mut flags);
                }
                if self
                    .opcodes
                    .party_updates
                    .leader_events
                    .contains(albion_code)
                    && self.matches_party(parameters, 0)
                {
                    self.handle_party_leader(parameters, &mut flags);
                }
                if self
                    .opcodes
                    .party_updates
                    .silver_events
                    .contains(albion_code)
                {

                    if let Some(raw) = first_i64(parameters, &[1]) {
                        self.record_silver(raw, SilverSource::Party, now_ms, &mut flags);
                    }
                }
                if self.opcodes.party_joined.event_codes.contains(albion_code) {
                    self.handle_party_joined(parameters, &mut flags);
                }
                if self
                    .opcodes
                    .party_disbanded
                    .event_codes
                    .contains(albion_code)
                    && self.matches_party(parameters, 1)
                {
                    self.handle_party_disbanded(&mut flags);
                }
                if self
                    .opcodes
                    .party_player_joined
                    .event_codes
                    .contains(albion_code)
                    && self.matches_party(parameters, 0)
                {
                    self.handle_party_player_joined(parameters, &mut flags);
                }
                if self
                    .opcodes
                    .party_player_left
                    .event_codes
                    .contains(albion_code)
                    && self.matches_party(parameters, 0)
                {
                    self.handle_party_player_left(parameters, &mut flags);
                }
                if self
                    .opcodes
                    .dungeon_completed
                    .event_codes
                    .contains(albion_code)
                {
                    self.dungeons_completed = self.dungeons_completed.saturating_add(1);
                    let pending = self.farming_at(now_ms);
                    pending.dungeons_completed = pending.dungeons_completed.saturating_add(1);
                    self.dungeon_chest_opened_in_zone = false;
                    flags.session_changed = true;
                }
            }
            PhotonMessage::OperationRequest {
                albion_code,
                parameters,
                ..
            } => {
                if self
                    .opcodes
                    .inventory_batch
                    .move_op_codes
                    .contains(albion_code)
                {
                    self.handle_batch_request(parameters, now_ms);
                }
            }
        }

        if self.is_in_party() {
            self.party_started_at_ms.get_or_insert(now_ms);
        } else if self.party_started_at_ms.is_none() {
            self.party_combat = CombatWindow::default();
        }
        flags
    }

    fn effective_local_player_name(&self) -> String {
        self.local_player_name
            .clone()
            .or_else(|| self.fallback_player_hint.clone())
            .unwrap_or_else(|| "Tú".to_string())
    }

    fn is_local_name(&self, name: &str) -> bool {
        self.local_player_name
            .as_deref()
            .or(self.fallback_player_hint.as_deref())
            .is_some_and(|local| local.eq_ignore_ascii_case(name))
    }

    fn is_own_corpse_source(&self, source_name: &str) -> bool {
        let clean = source_name.trim();
        !clean.is_empty() && self.is_local_name(clean)
    }

    fn actor_by_name(&self, name: &str) -> Option<Actor> {
        if self.is_local_name(name) {
            return Some(Actor::Local);
        }
        let id = *self.names.get(&name.to_ascii_lowercase())?;
        self.players.get(&id)?.in_party.then_some(Actor::Party(id))
    }

    fn actor_by_id(&self, id: i64) -> Option<Actor> {
        if id <= 0 {
            return None;
        }
        if self.local_object_id == Some(id) {
            return Some(Actor::Local);
        }
        let guid = *self.obj_to_guid.get(&id)?;
        self.players
            .get(&guid)?
            .in_party
            .then_some(Actor::Party(guid))
    }

    fn resolve_item_id(&self, raw: RawItemRef, catalog: &ItemCatalog) -> Option<String> {
        match raw {
            RawItemRef::UniqueName(name) => Some(name),
            RawItemRef::NumericIndex(idx) => catalog
                .resolve_by_numeric_id(idx)
                .or_else(|| Some(format!("ITEM_{idx}"))),
        }
    }

    fn extract_main_hand_weapon(
        &self,
        params: &crate::capture::photon::ParameterMap,
        keys: &[u8],
        catalog: &ItemCatalog,
    ) -> Option<String> {
        for key in keys {
            let Some(val) = params.get(key) else {
                continue;
            };
            // Read only slot zero. Filtering nulls shifts an offhand into the
            // main slot. A byte array can also be the character's GUID.
            let index = match val {
                Protocol16Value::ByteArray(ids) => ids.first().copied().map(i32::from),
                Protocol16Value::IntArray(ids) => ids.first().copied(),
                Protocol16Value::Array(items) => {
                    let Some(slot) = items.first() else { continue };
                    if let Some(raw) = slot.as_str() {
                        return main_hand_id(raw);
                    }
                    slot.as_i32()
                }
                Protocol16Value::StringArray(names) => {
                    if let Some(raw) = names.first() {
                        return main_hand_id(raw);
                    }
                    continue;
                }
                _ => continue,
            };
            if let Some(index) = index {
                if index <= 0 {
                    return None;
                }
                return Some(match catalog.resolve_by_numeric_id(index) {
                    Some(raw) => main_hand_id(&raw).unwrap_or_default(),
                    None => format!("ITEM_{index}"),
                });
            }
        }
        None
    }

    fn handle_character_equipment_changed(
        &mut self,
        params: &crate::capture::photon::ParameterMap,
        catalog: &ItemCatalog,
        flags: &mut TrackerUpdateFlags,
    ) {
        let cfg = &self.opcodes.character_equipment_changed;
        let Some(obj_id) = first_i64(params, &cfg.object_id_keys).filter(|&id| id > 0) else {
            return;
        };
        let Some(&id) = self.obj_to_guid.get(&obj_id) else {
            return;
        };
        let keys = cfg.equipment_keys.clone();
        self.update_equipment(id, params, &keys, catalog, flags);
    }

    fn update_equipment(
        &mut self,
        id: Uuid,
        params: &ParameterMap,
        keys: &[u8],
        catalog: &ItemCatalog,
        flags: &mut TrackerUpdateFlags,
    ) {
        let weapon = self.extract_main_hand_weapon(params, keys, catalog);
        let Some(player) = self.players.get_mut(&id) else {
            return;
        };
        if let Some(mut set) = keys.iter().find_map(|k| params.get(k)?.as_i32_list()) {
            if let Some(main) = set.first_mut() {
                if *main <= 0 {
                    *main = player.equipment.first().copied().unwrap_or_default();
                }
                player.equipment = set;
            }
        }
        if let Some(weapon) = weapon {
            if player.weapon_id.as_ref() != Some(&weapon) {
                player.weapon_id = Some(weapon);
                flags.combat_loot_changed = true;
            }
        }
    }

    fn read_market_mail(&mut self, params: &ParameterMap, db: &Database, now_ms: i64) -> bool {
        let Some(mail) = self.mail_cache.read(params) else { return false; };
        let Some(player) = self.farming_target_player_name() else { return false; };
        let Some(date) = mail.date(now_ms) else { return false; };
        match db.record_market_mail(self.server, &player, date, &mail) {
            Ok(inserted) => {
                self.mail_cache.forget(mail.id);
                if inserted {
                    let net_fp = i128::from(mail.net_fp);
                    self.market_mail_income_fp += net_fp.max(0);
                    self.market_mail_spent_fp += (-net_fp).max(0);
                    self.market_mail_count = self.market_mail_count.saturating_add(1);
                }
                inserted
            }
            Err(error) => {
                eprintln!("No se pudo guardar el correo de mercado: {error}");
                false
            }
        }
    }

    fn handle_join_response(
        &mut self,
        params: &crate::capture::photon::ParameterMap,
        catalog: &ItemCatalog,
        flags: &mut TrackerUpdateFlags,
    ) {
        let cfg = &self.opcodes.join_response;
        let obj_id = first_i64(params, &cfg.local_object_id_keys);
        let player_name = first_str(params, &cfg.player_name_keys).map(ToOwned::to_owned);
        let equipment_keys = cfg.equipment_keys.clone();
        let guild = first_str(params, &cfg.guild_name_keys)
            .filter(|s| strict_special_instance_token(s).is_none() && !looks_like_instance_uuid(s));
        let alliance = first_str(params, &cfg.alliance_name_keys);
        self.zvz.local_affiliation(guild, alliance);

        // ChangeCluster already cleared old IDs. Keep NewCharacter packets
        // from the destination that arrived before its Join response.
        if !std::mem::take(&mut self.awaiting_cluster_join) {
            self.clear_objects(false);
        }
        self.inventory_guid = first_guid(params, &self.opcodes.join_response.inventory_guid_keys);
        self.pending_batch = None;
        self.attached_loot = None;
        self.latest_fame_total = None;
        self.completed_station_fame = None;
        self.local_object_id = obj_id.filter(|&id| id > 0);
        self.local_guid = None;
        if let Some(name) = player_name {
            let id = self.identify(&name, first_guid(params, &[1]));
            self.local_guid = Some(id);
            if let Some(obj) = self.local_object_id { self.bind_object(id, obj); }
            self.update_equipment(id, params, &equipment_keys, catalog, flags);
            let changed = self
                .local_player_name
                .as_deref()
                .is_none_or(|prev| !prev.eq_ignore_ascii_case(&name));
            self.local_player_name = Some(name.clone());
            self.zvz.bind_local(&name);
            self.reconcile_verified_local_player_in_party(&name, flags);
            if changed {
                flags.detected_player_changed = true;
                flags.session_changed = true;
            }
        }

        let cfg = &self.opcodes.join_response;
        let cluster_id = first_cluster_token(params, &cfg.cluster_id_keys);
        let cluster_name = first_str(params, &cfg.cluster_name_keys).map(ToOwned::to_owned);
        let cluster_type = cfg
            .cluster_type_keys
            .iter()
            .find_map(|k| params.get(k).and_then(|v| find_special_instance_in_value(v, 0)))
            .or_else(|| first_str(params, &cfg.cluster_type_keys).map(ToOwned::to_owned))
            .or_else(|| {
                // On direct Hideout/Island/Mists login, JoinResponse[8] can carry a bare
                // instance UUID while the instance type token sits in another parameter.
                let unresolved_id = cluster_id
                    .as_deref()
                    .is_some_and(|id| zone_label(id, catalog).is_none());
                if !unresolved_id {
                    return None;
                }
                params.iter().find_map(|(k, v)| {
                    if cfg.local_object_id_keys.contains(k)
                        || cfg.inventory_guid_keys.contains(k)
                        || cfg.player_name_keys.contains(k)
                        || cfg.guild_name_keys.contains(k)
                        || cfg.equipment_keys.contains(k)
                    {
                        return None;
                    }
                    find_special_instance_in_value(v, 0)
                })
            });
        let pending = self.pending_zone.take().filter(|pending| {
            cluster_id.as_deref().is_none_or(|next| {
                pending.id.as_deref().is_none_or(|previous| {
                    next.eq_ignore_ascii_case(previous)
                        || (looks_like_instance_uuid(next) && !next.contains('@')
                            && (!looks_like_instance_uuid(previous)
                                || previous.to_ascii_uppercase().contains(&next.to_ascii_uppercase())))
                })
            })
        });
        let pending_id = pending.as_ref().and_then(|zone| zone.id.as_deref());
        let repeated_id = self.joined_zone_id.as_deref().filter(|previous| {
            cluster_id.as_deref().is_some_and(|next| {
                next.eq_ignore_ascii_case(previous)
                    || (looks_like_instance_uuid(next) && !next.contains('@')
                        && previous.to_ascii_uppercase().contains(&next.to_ascii_uppercase()))
            })
        });
        let id = pending_id.or(repeated_id).or(cluster_id.as_deref());
        let parents = [first_cluster_token(params, &[65]), first_cluster_token(params, &[66])];
        let (content, parent) = zone::classify(
            id,
            &[
                cluster_type.as_deref().filter(|raw| strict_special_instance_token(raw).is_some()),
                pending.as_ref().and_then(|zone| zone.map_type.as_deref()),
                pending.as_ref().and_then(|zone| zone.map_data_type.as_deref()),
            ],
            [parents[0].as_deref(), parents[1].as_deref()],
        );
        let repeated = repeated_id.is_some() && pending.is_none();
        let content = content.or_else(|| repeated.then_some(self.content_type).flatten());
        let joined_id = id.map(str::to_owned);
        if cluster_id.is_some() || cluster_name.is_some() || cluster_type.is_some() || joined_id.is_some() {
            self.apply_zone_transition(
                joined_id.clone().or(cluster_id),
                cluster_name,
                cluster_type,
                true,
                catalog,
                flags,
            );
            if let Some(kind) = content {
                self.in_dungeon |= kind.is_dungeon();
                if let Some(label) = kind.label().filter(|_| {
                    self.current_zone_name.as_deref().is_none_or(|name| {
                        name == "Mazmorra" || joined_id.as_deref() == Some(name)
                    })
                }) {
                    if self.current_zone_name.as_deref() != Some(label) {
                        self.current_zone_name = Some(label.to_owned());
                        flags.session_changed = true;
                        flags.combat_loot_changed = true;
                    }
                }
            }
            if self.current_zone_name.is_none() {
                self.current_zone_name = parent.as_deref().and_then(|id| catalog.resolve_cluster_name(id));
                flags.session_changed |= self.current_zone_name.is_some();
                flags.combat_loot_changed |= self.current_zone_name.is_some();
            }
            if self.zone_tier.is_none() {
                self.zone_tier = parent.as_deref().and_then(|id| catalog.resolve_cluster_tier(id));
                flags.session_changed |= self.zone_tier.is_some();
            }
        }
        let parent = parent.or_else(|| repeated.then(|| self.zone_parent_id.clone()).flatten())
            .or_else(|| joined_id.clone());
        flags.session_changed |= self.content_type != content || self.zone_parent_id != parent
            || self.joined_zone_id != joined_id;
        self.content_type = content;
        self.zone_parent_id = parent;
        self.joined_zone_id = joined_id;
    }

    fn handle_cluster_change(
        &mut self,
        params: &crate::capture::photon::ParameterMap,
        catalog: &ItemCatalog,
        flags: &mut TrackerUpdateFlags,
    ) {
        self.clear_objects(true);
        self.personal_combat.close();
        self.party_combat.close();
        self.zvz.clear_zone();
        flags.combat_loot_changed = true;
        self.awaiting_cluster_join = true;
        self.inventory_guid = None;
        self.pending_batch = None;
        self.attached_loot = None;
        let cfg = &self.opcodes.change_cluster;
        let cluster_id = first_cluster_token(params, &cfg.cluster_id_keys);
        let cluster_name = first_str(params, &cfg.cluster_name_keys).map(ToOwned::to_owned);
        let cluster_type = first_cluster_token(params, &cfg.cluster_type_keys);
        self.pending_zone = Some(PendingZone {
            id: cluster_id.clone(),
            map_type: cluster_type.clone(),
            map_data_type: first_cluster_token(params, &[1]),
        });
        if cluster_id.is_some() || cluster_name.is_some() || cluster_type.is_some() {
            self.apply_zone_transition(
                cluster_id,
                cluster_name,
                cluster_type,
                false,
                catalog,
                flags,
            );
        }
    }

    fn apply_zone_transition(
        &mut self,
        cluster_id: Option<String>,
        cluster_name: Option<String>,
        cluster_type: Option<String>,
        from_join_response: bool,
        catalog: &ItemCatalog,
        flags: &mut TrackerUpdateFlags,
    ) {
        let prev_zone_id = self.current_zone_id.clone();

        // Special instances in cluster_id (e.g. `@HIDEOUT@4314@<uuid>`) must resolve to
        // `"Escondite"` even if a parent cluster ID or type token sits in secondary keys.
        let special_from_id = cluster_id
            .as_deref()
            .and_then(special_instance_zone_label)
            .map(ToOwned::to_owned);
        let resolved_from_id = special_from_id.clone().or_else(|| {
            cluster_id
                .as_deref()
                .and_then(|s| zone_label(s, catalog))
        });

        // JoinResponse following ChangeCluster for the same instance may repeat the exact
        // cluster_id OR carry only the bare instance UUID from a prior `@HIDEOUT@...` ID.
        // Never treat exiting `@HIDEOUT@4314@<uuid>` into parent cluster `"4314"` as same instance.
        let same_instance_followup = from_join_response
            && match (&prev_zone_id, &cluster_id) {
                (Some(prev), Some(next)) => {
                    let prev_up = prev.to_ascii_uppercase();
                    let next_up = next.to_ascii_uppercase();
                    prev_up == next_up
                        || (resolved_from_id.is_none()
                            && looks_like_instance_uuid(next)
                            && prev_up.contains(&next_up))
                        || (zone_label(prev, catalog).is_none()
                            && looks_like_instance_uuid(prev)
                            && next_up.contains(&prev_up))
                }
                _ => false,
            };

        let special_from_type = cluster_type
            .as_deref()
            .and_then(special_instance_zone_label)
            .map(ToOwned::to_owned);

        // If cluster_name came from the same shared fallback key as cluster_type (e.g. key 2),
        // prefer a concrete cluster_id resolution (e.g. "4314" -> "Avalanche Ravine") over it.
        let explicit_cluster_name = cluster_name.as_deref().filter(|name| {
            cluster_type
                .as_deref()
                .is_none_or(|ty| !ty.eq_ignore_ascii_case(name))
        });

        let display_name = special_from_id
            .or_else(|| {
                (special_from_type.is_none() || resolved_from_id.is_some())
                    .then(|| explicit_cluster_name.and_then(|s| zone_label(s, catalog)))
                    .flatten()
            })
            .or(resolved_from_id)
            .or(special_from_type)
            .or_else(|| {
                cluster_name
                    .as_deref()
                    .and_then(|s| zone_label(s, catalog))
            })
            .or_else(|| {
                cluster_type
                    .as_deref()
                    .and_then(|s| zone_label(s, catalog))
            })
            .or_else(|| {
                same_instance_followup
                    .then(|| {
                        self.current_zone_id
                            .as_deref()
                            .and_then(|s| zone_label(s, catalog))
                    })
                    .flatten()
            });

        let changed_cluster = !same_instance_followup
            && match (&prev_zone_id, &cluster_id) {
                (Some(prev), Some(next)) => !prev.eq_ignore_ascii_case(next),
                (None, Some(_)) => true,
                _ => match (&self.current_zone_name, &display_name) {
                    (Some(prev), Some(next)) => prev != next,
                    (None, Some(_)) => true,
                    _ => false,
                },
            };

        if changed_cluster && self.in_dungeon && self.dungeon_chest_opened_in_zone {
            self.dungeons_completed = self.dungeons_completed.saturating_add(1);
            let pending = self.farming_at(self.last_activity_ms.unwrap_or_default());
            pending.dungeons_completed = pending.dungeons_completed.saturating_add(1);
            self.dungeon_chest_opened_in_zone = false;
            flags.session_changed = true;
        }

        let is_dungeon = self.opcodes.is_dungeon_cluster(
            cluster_id.as_deref(),
            cluster_name.as_deref(),
            cluster_type.as_deref(),
        );
        self.in_dungeon = is_dungeon;
        let tier = [cluster_id.as_deref(), cluster_type.as_deref(), cluster_name.as_deref()]
            .into_iter().flatten().find_map(|s| catalog.resolve_cluster_tier(s))
            .or_else(|| same_instance_followup.then_some(self.zone_tier).flatten());
        flags.session_changed |= self.zone_tier != tier;
        self.zone_tier = tier;
        if let Some(id) = cluster_id.clone() {
            if !same_instance_followup || prev_zone_id.as_ref().is_none_or(|p| id.len() >= p.len())
            {
                self.current_zone_id = Some(id);
            }
        }

        // If JoinResponse follows ChangeCluster for the same instance with only a bare UUID,
        // preserve the already-resolved zone label instead of wiping it.
        if !(same_instance_followup && display_name.is_none())
            && display_name != self.current_zone_name
        {
            self.current_zone_name = display_name;
            flags.session_changed = true;
            flags.combat_loot_changed = true;
        }

        if changed_cluster {
            self.zvz.clear_zone();
            // Reset transient zone containers/chests; preserve party roster & session counters.
            self.known_chests.clear();
            self.known_bags.clear();
            self.verified_loot_items.clear();
            self.own_corpse_item_ids.clear();
            self.spawned_items.clear();
            self.last_opened_chest = None;
            self.last_opened_bag = None;
            self.recent_bag_sources.clear();
        }
    }

    fn handle_new_character(
        &mut self,
        params: &crate::capture::photon::ParameterMap,
        catalog: &ItemCatalog,
        flags: &mut TrackerUpdateFlags,
    ) {
        let cfg = &self.opcodes.new_character;
        let Some(name) = first_str(params, &cfg.player_name_keys).map(ToOwned::to_owned) else {
            return;
        };
        let obj = first_i64(params, &cfg.object_id_keys).filter(|&id| id > 0);
        let guild = first_str(params, &cfg.guild_name_keys);
        let alliance = first_str(params, &cfg.alliance_name_keys);
        let equipment = cfg.equipment_keys.clone();
        let guid = first_guid(params, &[7]);
        if self.players.len() >= MAX_ENTITY_NAMES
            && !self.names.contains_key(&name.to_ascii_lowercase())
        {
            // Evict only bystanders without party history.
            self.players.retain(|id, p| {
                p.in_party
                    || p.has_activity()
                    || !p.deaths.is_empty()
                    || Some(*id) == self.local_guid
            });
            self.names.retain(|_, id| self.players.contains_key(id));
            self.obj_to_guid
                .retain(|_, id| self.players.contains_key(id));
        }
        let id = self.identify(&name, guid);
        if let Some(p) = self.players.get_mut(&id) {
            if let Some(g) = guild {
                p.guild = Some(g.to_owned());
            }
            if let Some(a) = alliance {
                p.alliance = Some(a.to_owned());
            }
        }
        if let Some(obj) = obj {
            if self.local_object_id == Some(obj)
                && self.local_player_name.is_none()
                && self.local_guid.is_none()
            {
                self.local_player_name = Some(name.clone());
                self.reconcile_verified_local_player_in_party(&name, flags);
                flags.detected_player_changed = true;
                flags.session_changed = true;
            }
            let verified = self.local_guid.and_then(|key| self.players.get(&key)?.guid);
            if self.is_local_name(&name) && verified.is_none_or(|key| key == id) {
                self.local_guid = Some(id);
                self.local_object_id = Some(obj);
                self.zvz.local_affiliation(guild, alliance);
                self.zvz.bind_local(&name);
            } else if self.local_object_id == Some(obj) {
                self.local_object_id = None;
            }
            self.bind_object(id, obj);
        }
        self.zvz.observe(&name, guild, alliance);
        self.update_equipment(id, params, &equipment, catalog, flags);
    }

    fn handle_update_fame(&mut self, params: &ParameterMap, flags: &mut TrackerUpdateFlags) {
        let cfg = &self.opcodes.update_fame;
        // UpdateFame[1] is lifetime fame. [2] already includes zone bonuses.
        let base = first_i64(params, &[cfg.base_key]).unwrap_or_default();
        if base <= 0 {
            return;
        }
        let premium = first_bool(params, &[cfg.premium_key]).unwrap_or(false);
        let satchel = first_i64(params, &[cfg.satchel_key])
            .unwrap_or_default()
            .max(0);
        let gain = base
            .saturating_mul(if premium { 3 } else { 2 })
            .saturating_add(satchel.saturating_mul(2));
        let actor = first_i64(params, &[cfg.object_id_key]).filter(|id| *id > 0);
        if actor.is_none() || actor != self.local_object_id {
            return;
        }
        let lifetime = first_i64(params, &[1]).filter(|v| *v > 0);
        if lifetime.is_some() && lifetime == self.completed_station_fame {
            return;
        }
        self.latest_fame_total = lifetime;
        self.satchel = self.satchel.saturating_add(satchel);
        if self.is_in_party() {
            let local = self.ensure_local_party_member();
            let total = local.fame_half_units.get_or_insert(0);
            *total = total.saturating_add(gain);
            flags.combat_loot_changed = true;
        }
        self.fame_half_units = self.fame_half_units.saturating_add(gain);
        flags.session_changed = true;
    }

    fn apply_health_delta(
        &mut self,
        target_id: Option<i64>,
        causer_id: Option<i64>,
        delta: f64,
        new_health: Option<f64>,
        spell: Option<i16>,
        flags: &mut TrackerUpdateFlags,
    ) {
        if !delta.is_finite() || delta == 0.0 {
            return;
        }
        let new_health = new_health.filter(|v| v.is_finite() && *v >= 0.0);
        let target_guid = target_id.and_then(|id| self.obj_to_guid.get(&id)).copied();
        let mut effective = delta.abs();
        if let Some(player) = target_guid.and_then(|id| self.players.get_mut(&id)) {
            if delta > 0.0 {
                if let Some((before, after)) = player.last_health.zip(new_health) {
                    effective = (after - before).clamp(0.0, delta);
                }
            }
            player.last_health = new_health;
        } else if let Some(obj) =
            target_id.filter(|id| *id > 0 && Some(*id) != self.local_object_id)
        {
            // NewMob may have been outside the captured AOI. An unknown mob has
            // no catalog index, but its hits still count towards damage dealt.
            if self.mobs.len() < MAX_ENTITY_NAMES || self.mobs.contains_key(&obj) {
                let mob = self.mobs.entry(obj).or_default();
                mob.health = new_health.map(|v| v.min(mob.max_health.unwrap_or(f64::MAX)));
                mob.last_spell = spell;
            }
        }
        let amount = effective.round() as i64;
        let excess = (delta - effective).max(0.0).round() as i64;
        if delta < 0.0 {
            // Incoming damage is observable even when the source is outside the AOI.
            if let Some(target) = target_id.and_then(|id| self.actor_by_id(id)) {
                if target == Actor::Local {
                    self.damage_taken = self.damage_taken.saturating_add(amount);
                    flags.session_changed = true;
                }
                if let Some(member) = self.party_actor(target) {
                    member.damage_taken = member.damage_taken.saturating_add(amount);
                    flags.combat_loot_changed = true;
                }
            }
            if target_id == causer_id {
                return;
            }
            let source_guid = causer_id.and_then(|id| self.obj_to_guid.get(&id));
            if (target_guid.is_some()
                && source_guid.is_some()
                && target_guid.as_ref() != source_guid)
                || self.zvz.is_active()
            {
                self.zvz
                    .combat(self.last_activity_ms.unwrap_or_default(), None);
            }
        } else if self.zvz.is_active()
            && target_id != causer_id
            && causer_id.is_some_and(|id| id > 0)
        {
            self.zvz
                .combat(self.last_activity_ms.unwrap_or_default(), None);
        }
        // Never substitute the recipient for a missing or unknown healer.
        let Some(actor) = causer_id.and_then(|id| self.actor_by_id(id)) else {
            return;
        };
        if actor == Actor::Local {
            self.overheal = self.overheal.saturating_add(excess);
            let total = if delta < 0.0 {
                &mut self.damage_dealt
            } else {
                &mut self.healing_done
            };
            *total = total.saturating_add(amount);
            flags.session_changed = true;
        }
        if let Some(member) = self.party_actor(actor) {
            member.overheal = member.overheal.saturating_add(excess);
            let total = if delta < 0.0 {
                &mut member.damage
            } else {
                &mut member.healing
            };
            *total = total.saturating_add(amount);
            flags.combat_loot_changed = true;
        }
    }

    fn handle_health_update(
        &mut self,
        params: &crate::capture::photon::ParameterMap,
        flags: &mut TrackerUpdateFlags,
    ) {
        let cfg = &self.opcodes.health_update;
        let Some(delta) = first_f64(params, &cfg.delta_keys) else {
            return;
        };
        let target_id = first_i64(params, &cfg.target_id_keys);
        let causer_id = first_i64(params, &cfg.causer_id_keys);
        let hp = first_f64(params, &cfg.new_health_keys);
        let spell = first_i64(params, &[7]).and_then(|n| i16::try_from(n).ok());
        self.apply_health_delta(target_id, causer_id, delta, hp, spell, flags);
    }

    fn handle_health_updates_batch(
        &mut self,
        params: &crate::capture::photon::ParameterMap,
        flags: &mut TrackerUpdateFlags,
    ) {
        let cfg = &self.opcodes.health_update;
        let Some(deltas) = first_f64_list(params, &cfg.delta_keys) else {
            return;
        };
        let health = first_f64_list(params, &cfg.new_health_keys).unwrap_or_default();
        let target_keys = cfg.target_id_keys.clone();
        let causer_keys = cfg.causer_id_keys.clone();
        for (idx, delta) in deltas.into_iter().enumerate() {
            let Some(delta) = delta else {
                continue;
            };
            let causer_id = batch_id(params, &causer_keys, idx);
            let target_id = batch_id(params, &target_keys, idx);
            let hp = health.get(idx).copied().flatten();
            let spell = batch_id(params, &[7], idx).and_then(|n| i16::try_from(n).ok());
            self.apply_health_delta(target_id, causer_id, delta, hp, spell, flags);
        }
    }

    fn party_actor(&mut self, actor: Actor) -> Option<&mut Player> {
        if !self.is_in_party() {
            return None;
        }
        match actor {
            Actor::Local => Some(self.ensure_local_party_member()),
            Actor::Party(id) => self.players.get_mut(&id),
            Actor::Nearby(_) => None,
        }
    }

    fn handle_new_simple_item(
        &mut self,
        params: &crate::capture::photon::ParameterMap,
        catalog: &ItemCatalog,
    ) {
        let cfg = &self.opcodes.new_simple_item;
        let Some(obj_id) = first_i64(params, &cfg.object_id_keys) else {
            return;
        };
        let Some(raw_item) = first_item_ref(params, &cfg.item_type_id_keys) else {
            return;
        };
        let Some(item_id) = self.resolve_item_id(raw_item, catalog) else {
            return;
        };
        let quantity = first_i64(params, &cfg.quantity_keys).unwrap_or(1).max(1);
        if self.spawned_items.len() >= 2048 && !self.spawned_items.contains_key(&obj_id) {
            let verified = &self.verified_loot_items;
            self.spawned_items.retain(|id, _| verified.contains_key(id));
            if self.spawned_items.len() >= 2048 {
                self.spawned_items.clear();
            }
        }
        self.spawned_items.insert(
            obj_id,
            SpawnedItem {
                item_id,
                quantity,
                quality: 1,
                source: LootSource::Pickup,
            },
        );
    }

    fn handle_new_equipment_item(
        &mut self,
        params: &crate::capture::photon::ParameterMap,
        catalog: &ItemCatalog,
    ) {
        let cfg = &self.opcodes.new_equipment_item;
        let Some(obj_id) = first_i64(params, &cfg.object_id_keys) else {
            return;
        };
        let Some(raw_item) = first_item_ref(params, &cfg.item_type_id_keys) else {
            return;
        };
        let Some(item_id) = self.resolve_item_id(raw_item, catalog) else {
            return;
        };
        let quantity = first_i64(params, &cfg.quantity_keys).unwrap_or(1).max(1);
        let quality = first_u8(params, &cfg.quality_keys).unwrap_or(1).clamp(1, 5);
        if self.spawned_items.len() >= 2048 && !self.spawned_items.contains_key(&obj_id) {
            let verified = &self.verified_loot_items;
            self.spawned_items.retain(|id, _| verified.contains_key(id));
            if self.spawned_items.len() >= 2048 {
                self.spawned_items.clear();
            }
        }
        self.spawned_items.insert(
            obj_id,
            SpawnedItem {
                item_id,
                quantity,
                quality,
                source: LootSource::Pickup,
            },
        );
    }

    fn handle_inventory_put_item(
        &mut self,
        params: &crate::capture::photon::ParameterMap,
        now_ms: i64,
        catalog: &ItemCatalog,
        db: &Database,
        flags: &mut TrackerUpdateFlags,
    ) {
        let cfg = &self.opcodes.inventory_put_item;
        // Event 26 also fires for deposits into storage and equipment moves.
        if let Some(destination) = first_guid(params, &cfg.container_id_keys) {
            if self.inventory_guid.is_some_and(|id| id != destination)
                || self
                    .attached_loot
                    .as_ref()
                    .is_some_and(|bag| bag.guid == destination)
            {
                return;
            }
        }
        let Some(item_obj_id) = first_i64(params, &cfg.item_object_id_keys) else {
            return;
        };
        if self.own_corpse_item_ids.remove(&item_obj_id) {
            self.verified_loot_items.remove(&item_obj_id);
            self.spawned_items.remove(&item_obj_id);
            return;
        }
        // Strict loot-source whitelist: NEVER record Event 26 unless item_obj_id was
        // explicitly attached from a verified NewLoot (98) or NewLootChest (392/393/394)
        // container. Equipment swaps, inventory moves, bank/Hideout/guild chest
        // withdrawals, market purchases, and player trades are completely ignored.
        let Some(verified) = self.verified_loot_items.remove(&item_obj_id)
        else {
            self.spawned_items.remove(&item_obj_id);
            return;
        };
        if let Some(batch) = &mut self.pending_batch {
            batch.requested.remove(&item_obj_id);
        }
        if let Some(bag) = &mut self.attached_loot {
            bag.slots.remove(&item_obj_id);
        }
        let mut resolved = self.spawned_items.remove(&item_obj_id);

        if resolved.is_none() {
            if let Some(raw_item) = first_item_ref(params, &cfg.item_type_id_keys) {
                if let Some(item_id) = self.resolve_item_id(raw_item, catalog) {
                    let quantity = first_i64(params, &cfg.quantity_keys).unwrap_or(1).max(1);
                    let quality = first_u8(params, &cfg.quality_keys).unwrap_or(1).clamp(1, 5);
                    resolved = Some(SpawnedItem {
                        item_id,
                        quantity,
                        quality,
                        source: verified.source,
                    });
                }
            }
        }

        if let Some(mut item) = resolved {
            item.source = verified.source;
            self.record_inventory_item(item, verified, now_ms, catalog, db, flags);
        }
    }

    fn handle_batch_request(&mut self, params: &ParameterMap, now_ms: i64) {
        // InventoryMoveGivenItems (39) is only intent. Restrict it to slots
        // previously attached from this loot container, never the entire backpack.
        let cfg = &self.opcodes.inventory_batch;
        let Some(bag) = &self.attached_loot else {
            return;
        };
        let Some(destination) = first_guid(params, &[cfg.destination_guid_key]) else {
            return;
        };
        if first_guid(params, &[cfg.source_guid_key]) != Some(bag.guid)
            || destination == bag.guid
            || self.inventory_guid.is_some_and(|id| id != destination)
        {
            return;
        }
        let Some(ids) = first_i64_list(params, &[cfg.requested_ids_key]) else {
            return;
        };
        self.pending_batch = Some(PendingBatch {
            destination,
            chest_rarity: bag.chest_rarity,
            requested: ids
                .into_iter()
                .filter(|id| bag.slots.contains(id))
                .collect(),
            requested_at_ms: now_ms,
        });
    }

    fn handle_inventory_state(
        &mut self,
        params: &ParameterMap,
        now_ms: i64,
        catalog: &ItemCatalog,
        db: &Database,
        flags: &mut TrackerUpdateFlags,
    ) {
        // The source is emptied first. Only the matching destination state (28)
        // proves which requested objects arrived, even on a partial transfer.
        let Some(batch) = &self.pending_batch else {
            return;
        };
        let cfg = &self.opcodes.inventory_batch;
        if first_guid(params, &[cfg.state_guid_key]) != Some(batch.destination) {
            return;
        }
        let Some(ids) = first_i64_list(params, &[cfg.state_ids_key]) else {
            return;
        };
        let Some(batch) = self.pending_batch.take() else {
            return;
        };
        if now_ms.saturating_sub(batch.requested_at_ms) > BAG_LOOT_CONTEXT_MS {
            return;
        }
        for id in ids {
            if batch.requested.contains(&id) {
                if self.own_corpse_item_ids.contains(&id) {
                    continue;
                }
                let Some(mut verified) = self.verified_loot_items.remove(&id)
                else {
                    continue;
                };
                if let Some(bag) = &mut self.attached_loot {
                    bag.slots.remove(&id);
                }
                if let Some(mut item) = self.spawned_items.remove(&id) {
                    // NewEquipmentItem may be reissued between the two states.
                    item.source = verified.source;
                    verified.chest_rarity = verified.chest_rarity.or(batch.chest_rarity);
                    self.record_inventory_item(item, verified, now_ms, catalog, db, flags);
                }
            }
        }
    }

    fn record_inventory_item(
        &mut self,
        item: SpawnedItem,
        verified: VerifiedLoot,
        now_ms: i64,
        catalog: &ItemCatalog,
        db: &Database,
        flags: &mut TrackerUpdateFlags,
    ) {
        let resolved_rarity = if item.source == LootSource::Chest {
            verified.chest_rarity.or_else(|| {
                self.last_opened_chest
                    .filter(|&(_, ts)| now_ms.saturating_sub(ts) <= CHEST_LOOT_CONTEXT_MS)
                    .map(|(r, _)| r)
            })
        } else {
            None
        };

        self.record_item_acquisition(
            true,
            Actor::Local,
            &item.item_id,
            item.quantity,
            item.quality,
            item.source,
            resolved_rarity,
            None,
            Some(&verified.from),
            now_ms,
            catalog,
            db,
            flags,
        );
    }

    fn handle_harvest_finished(
        &mut self,
        params: &crate::capture::photon::ParameterMap,
        now_ms: i64,
        catalog: &ItemCatalog,
        db: &Database,
        flags: &mut TrackerUpdateFlags,
    ) {
        let cfg = &self.opcodes.harvest_finished;
        if self.local_object_id.is_none() || first_i64(params, &cfg.harvester_id_keys) != self.local_object_id { return; }
        let Some(raw_item) = first_item_ref(params, &cfg.item_type_id_keys) else {
            return;
        };
        let Some(item_id) = self.resolve_item_id(raw_item, catalog) else {
            return;
        };
        let base_qty = first_i64(params, &cfg.quantity_keys).unwrap_or(0).max(0);
        let bonus_qty = first_i64(params, &cfg.bonus_quantity_keys)
            .unwrap_or(0)
            .max(0);
        let premium_qty = first_i64(params, &cfg.premium_quantity_keys)
            .unwrap_or(0)
            .max(0);
        let total_qty = base_qty
            .saturating_add(bonus_qty)
            .saturating_add(premium_qty);
        self.record_item_acquisition(
            false,
            Actor::Local,
            &item_id,
            total_qty,
            1,
            LootSource::Pickup,
            None,
            None,
            None,
            now_ms,
            catalog,
            db,
            flags,
        );
    }

    fn record_silver(&mut self, raw: i64, source: SilverSource, now_ms: i64, flags: &mut TrackerUpdateFlags) {
        if raw <= 0 {
            return;
        }
        // A pickup can come from all three feeds, in any order. Match each
        // source only once per pile so repeated identical drops still count.
        let bit = source as u8;
        let in_party = self.is_in_party();
        self.recent_silver
            .retain(|p| now_ms.saturating_sub(p.at_ms) <= DEDUPE_WINDOW_MS);
        if let Some(pickup) = self.recent_silver.iter_mut()
            .find(|p| p.raw == raw && p.sources & bit == 0)
        {
            pickup.sources |= bit;
            // TakeSilver can arrive before the first evidence of membership.
            if !pickup.credited_party && matches!(source, SilverSource::Party) {
                pickup.credited_party = true;
                self.record_party_silver(Actor::Local, raw, flags);
            }
            return;
        }
        self.recent_silver.push_back(SilverPickup {
            at_ms: now_ms, raw, sources: bit, credited_party: in_party,
        });
        // Credit a paired notification only once. Keep the two fractional
        // balances separate when a player joins in the middle of a session.
        self.record_party_silver(Actor::Local, raw, flags);
        let total = i128::from(raw) + i128::from(self.silver_fraction);
        self.silver_fraction = (total % i128::from(FIX_POINT)) as i64;
        let silver = (total / i128::from(FIX_POINT)) as i64;
        self.estimated_silver = self.estimated_silver.saturating_add(silver);
        let pending = self.farming_at(now_ms);
        pending.estimated_silver = pending.estimated_silver.saturating_add(silver);
        flags.session_changed = true;
        flags.loot_changed = true;
    }

    fn record_party_silver(&mut self, actor: Actor, raw: i64, flags: &mut TrackerUpdateFlags) {
        if raw > 0 {
            if let Some(member) = self.party_actor(actor) {
                member.silver_units = member.silver_units.saturating_add(i128::from(raw));
                flags.combat_loot_changed = true;
                flags.loot_changed = true;
            }
        }
    }

    fn handle_other_grabbed_loot(
        &mut self,
        params: &crate::capture::photon::ParameterMap,
        now_ms: i64,
        catalog: &ItemCatalog,
        db: &Database,
        flags: &mut TrackerUpdateFlags,
    ) {
        let cfg = &self.opcodes.other_grabbed_loot;
        let is_silver = first_bool(params, &cfg.is_silver_keys).unwrap_or(false);
        // 278[1] is the body/source. A supplied LootedBy (key 2) is authoritative,
        // even when the local player owns the body or the object ID conflicts.
        let resolve = |name: &str| self.actor_by_name(name).or_else(||
            (!is_silver && is_plausible_character_name(name)).then(|| Actor::Nearby(name.to_owned())));
        let actor = match first_str(params, &cfg.looter_name_keys) {
            Some(name) => resolve(name),
            None => first_i64(params, &cfg.looter_id_keys).and_then(|id| {
                self.actor_by_id(id).or_else(|| {
                    let name = &self.players.get(self.obj_to_guid.get(&id)?)?.player_name;
                    (!is_silver && !self.is_local_name(name)).then(|| Actor::Nearby(name.clone()))
                })
            }),
        };
        let Some(actor) = actor else { return };
        let looted_from = first_str(params, &cfg.looted_from_keys).unwrap_or("");
        // Recovering items or silver from the local player's own corpse after death
        // must never inflate session profit, bag counts, or silver/hour.
        if actor == Actor::Local && self.is_own_corpse_source(looted_from) {
            return;
        }
        if is_silver {
            let raw = first_i64(params, &cfg.quantity_keys).unwrap_or(0);
            if actor == Actor::Local {
                self.record_silver(raw, SilverSource::Loot, now_ms, flags);
            } else {
                self.record_party_silver(actor, raw, flags);
            }
            return;
        }

        let quantity = first_i64(params, &cfg.quantity_keys).unwrap_or(1);
        if quantity <= 0 {
            return;
        }
        let Some(raw_item) = first_item_ref(params, &cfg.item_type_id_keys) else {
            return;
        };
        let Some(item_id) = self.resolve_item_id(raw_item, catalog) else {
            return;
        };
        let quality = first_u8(params, &cfg.quality_keys).unwrap_or(1).clamp(1, 5);

        let (source, chest_rarity, pending_bag_key) = if actor != Actor::Local {
            // A party pickup must never mutate the local bag/chest counters.
            (LootSource::Pickup, None, None)
        } else if let Some(rarity) = classify_chest_rarity(Some(looted_from), None)
            .filter(|_| looted_from.to_ascii_uppercase().contains("CHEST"))
        {
            (LootSource::Chest, Some(rarity), None)
        } else if let Some((rarity, _)) = self
            .last_opened_chest
            .filter(|_| looted_from.trim().is_empty())
            .filter(|&(_, ts)| now_ms.saturating_sub(ts) <= CHEST_LOOT_CONTEXT_MS)
        {
            (LootSource::Chest, Some(rarity), None)
        } else {
            // Event 278 (OtherGrabbedLoot) only fires for world loot bags or loot chests.
            // Defer incrementing bags_opened until after dedupe confirms this isn't an echo
            // of an already-counted AttachItemContainer + InventoryPutItem/InventoryState.
            let clean_src = looted_from.trim();
            let bag_key = if clean_src.is_empty() {
                "__anon_bag__".to_string()
            } else {
                clean_src.to_ascii_lowercase()
            };
            (LootSource::Bag, None, Some(bag_key))
        };

        self.record_item_acquisition(
            false,
            actor,
            &item_id,
            quantity,
            quality,
            source,
            chest_rarity,
            pending_bag_key,
            Some(looted_from),
            now_ms,
            catalog,
            db,
            flags,
        );
    }

    fn handle_new_loot(&mut self, params: &crate::capture::photon::ParameterMap) {
        let cfg = &self.opcodes.new_loot;
        let Some(container_id) = first_i64(params, &cfg.container_id_keys) else {
            return;
        };
        let source_name = first_str(params, &cfg.source_name_keys)
            .unwrap_or("Mob")
            .to_string();
        if self.known_bags.len() >= MAX_ZONE_CONTAINERS {
            self.known_bags.clear();
        }
        self.known_bags.entry(container_id).or_insert(KnownLootBag {
            source_name,
            opened: false,
        });
    }

    fn handle_attach_item_container(
        &mut self,
        params: &crate::capture::photon::ParameterMap,
        now_ms: i64,
        flags: &mut TrackerUpdateFlags,
    ) {
        let cfg = &self.opcodes.attach_item_container;
        let Some(container_id) = first_i64(params, &cfg.container_id_keys) else {
            return;
        };

        let batch = &self.opcodes.inventory_batch;
        let container_guid = first_guid(params, &[batch.attach_guid_key]);
        // Opening any other container (bank/Hideout/guild chest or personal bag)
        // clears the active loot container so stale "Coger todo" batches never match it.
        self.attached_loot = None;
        if container_guid.is_some() && container_guid == self.inventory_guid {
            return;
        }
        if Some(container_id) == self.local_object_id {
            return;
        }

        let is_known_chest = self.known_chests.contains_key(&container_id);
        let is_known_bag = self.known_bags.contains_key(&container_id);
        // Strict loot-source whitelist: NEVER treat an unknown container (bank chest,
        // Hideout chest, guild chest, island chest, trade window, or mount bag) as a
        // combat/world loot container.
        if !is_known_chest && !is_known_bag {
            return;
        }

        let item_ids = first_i64_list(params, &cfg.item_object_ids_keys);
        if !is_known_chest
            && self
                .known_bags
                .get(&container_id)
                .is_some_and(|bag| self.is_own_corpse_source(&bag.source_name))
        {
            // Ignore local player's own corpse bag across both single-click and "Coger todo".
            if let Some(ids) = item_ids {
                if self.own_corpse_item_ids.len().saturating_add(ids.len()) > MAX_OWN_CORPSE_ITEMS {
                    self.own_corpse_item_ids.clear();
                }
                for item_obj_id in ids {
                    if item_obj_id > 0 {
                        self.own_corpse_item_ids.insert(item_obj_id);
                        self.verified_loot_items.remove(&item_obj_id);
                        self.spawned_items.remove(&item_obj_id);
                    }
                }
            }
            return;
        }

        let (src, chest_rarity) = if is_known_chest {
            let rarity = self.known_chests.get(&container_id).map(|c| c.rarity);
            (LootSource::Chest, rarity)
        } else {
            if let Some(bag) = self.known_bags.get_mut(&container_id) {
                if !bag.opened {
                    bag.opened = true;
                    self.loot_bags.bags_opened = self.loot_bags.bags_opened.saturating_add(1);
                    flags.loot_changed = true;
                    self.recent_bag_sources
                        .insert(bag.source_name.to_ascii_lowercase(), now_ms);
                    flags.session_changed = true;
                }
            }
            self.last_opened_chest = None;
            self.last_opened_bag = self
                .known_bags
                .get(&container_id)
                .map(|bag| (bag.source_name.to_ascii_lowercase(), now_ms));
            (LootSource::Bag, None)
        };

        if let Some(item_ids) = item_ids {
            let positive_ids: HashSet<i64> = item_ids.into_iter().filter(|&id| id > 0).collect();
            if let Some(guid) = container_guid {
                self.attached_loot = Some(AttachedLoot {
                    guid,
                    chest_rarity,
                    slots: positive_ids.clone(),
                });
            }
            if self.verified_loot_items.len().saturating_add(positive_ids.len()) > MAX_VERIFIED_LOOT_ITEMS {
                self.verified_loot_items.clear();
            }
            for item_obj_id in positive_ids {
                if self.own_corpse_item_ids.contains(&item_obj_id) {
                    continue;
                }
                let from = self.known_bags.get(&container_id)
                    .filter(|_| !is_known_chest)
                    .map(|b| b.source_name.clone()).unwrap_or_default();
                self.verified_loot_items.insert(item_obj_id, VerifiedLoot {
                    source: src, chest_rarity, from,
                });
                if let Some(item) = self.spawned_items.get_mut(&item_obj_id) {
                    item.source = src;
                }
            }
        }
    }

    fn handle_new_loot_chest(&mut self, params: &crate::capture::photon::ParameterMap) {
        let cfg = &self.opcodes.new_loot_chest;
        let Some(obj_id) = first_i64(params, &cfg.object_id_keys) else {
            return;
        };
        let template = first_str(params, &cfg.template_name_keys);
        let rarity_num = first_i32(params, &cfg.rarity_keys);
        let rarity = classify_chest_rarity(template, rarity_num).unwrap_or(ChestRarity::Green);
        if self.known_chests.len() >= MAX_ZONE_CONTAINERS {
            self.known_chests.clear();
        }
        self.known_chests.entry(obj_id).or_insert(KnownChest {
            rarity,
            opened: false,
        });
    }

    fn handle_update_loot_chest(
        &mut self,
        params: &crate::capture::photon::ParameterMap,
        now_ms: i64,
        flags: &mut TrackerUpdateFlags,
    ) {
        let cfg = &self.opcodes.update_loot_chest;
        let Some(obj_id) = first_i64(params, &cfg.object_id_keys) else {
            return;
        };

        let status_is_opened = first_i32(params, &cfg.status_keys)
            .is_some_and(|st| cfg.opened_status_values.contains(&st))
            || first_str(params, &cfg.status_keys).is_some_and(|st| {
                let up = st.to_ascii_uppercase();
                up.contains("OPEN") || up.contains("LOOT")
            });

        if !status_is_opened {
            return;
        }

        let template = first_str(params, &cfg.template_name_keys);
        let rarity_num = first_i32(params, &cfg.rarity_keys);
        let inferred = classify_chest_rarity(template, rarity_num);
        self.mark_chest_opened(obj_id, inferred, now_ms, flags);
    }

    fn handle_chest_opened(
        &mut self,
        params: &crate::capture::photon::ParameterMap,
        now_ms: i64,
        flags: &mut TrackerUpdateFlags,
    ) {
        let cfg = &self.opcodes.chest_opened;
        let obj_id = first_i64(params, &cfg.object_id_keys).unwrap_or(now_ms);
        let template = first_str(params, &cfg.template_name_keys);
        let rarity_num = first_i32(params, &cfg.rarity_keys);
        let inferred = classify_chest_rarity(template, rarity_num);
        self.mark_chest_opened(obj_id, inferred, now_ms, flags);
    }

    fn mark_chest_opened(
        &mut self,
        obj_id: i64,
        inferred_rarity: Option<ChestRarity>,
        now_ms: i64,
        flags: &mut TrackerUpdateFlags,
    ) {
        let entry = self.known_chests.entry(obj_id).or_insert(KnownChest {
            rarity: inferred_rarity.unwrap_or(ChestRarity::Green),
            opened: false,
        });
        if let Some(r) = inferred_rarity {
            entry.rarity = r;
        }
        if entry.opened {
            return;
        }
        entry.opened = true;
        let rarity = entry.rarity;
        flags.loot_changed = true;
        self.zvz.chest(now_ms, true);
        self.chests.increment(rarity);
        self.farming_at(now_ms).chests.increment(rarity);
        self.last_opened_chest = Some((rarity, now_ms));
        if self.in_dungeon {
            self.dungeon_chest_opened_in_zone = true;
        }
        flags.session_changed = true;
    }

    fn matches_party(&self, params: &ParameterMap, key: u8) -> bool {
        first_i64(params, &[key]).is_none_or(|incoming| match self.party_id {
            Some(current) => current == incoming,
            None => self.last_disbanded_id != Some(incoming),
        })
    }

    fn handle_party_joined(&mut self, params: &ParameterMap, flags: &mut TrackerUpdateFlags) {
        let cfg = &self.opcodes.party_joined;
        // Current PartyJoined uses packed GUIDs at 8 and names at 9. Older
        // servers sent an array of GUIDs at 4 and names at 5. Pair by slot.
        let Some((slot, names)) = cfg.member_names_keys.iter().enumerate().find_map(|(i, k)| {
            let names = match params.get(k)? {
                Protocol16Value::StringArray(names) => names.clone(),
                // Legacy slot 9 may contain a numeric array. Never treat it
                // as a roster, or drop empty slots and shift the GUIDs.
                Protocol16Value::Array(values) if values.iter().any(|v| v.as_str().is_some()) => {
                    values
                        .iter()
                        .map(|v| v.as_str().unwrap_or_default().to_owned())
                        .collect()
                }
                _ => return None,
            };
            Some((i, names))
        }) else {
            return;
        };
        let ids = cfg.member_ids_keys.get(slot).and_then(|k| params.get(k));
        if ids.is_some_and(|ids| match ids {
            Protocol16Value::ByteArray(bytes) => bytes.len() < names.len().saturating_mul(16),
            Protocol16Value::Array(list) => list.len() < names.len(),
            _ => true,
        }) {
            return;
        }
        let leader = first_guid(params, &[3]);
        let leader_name = first_str(params, &cfg.leader_name_keys);
        let party_id = first_i64(params, &[0]);
        let mut seen = HashSet::new();
        let mut roster = Vec::new();
        for (index, name) in names.iter().enumerate() {
            let name = name.trim();
            let id = ids.and_then(|list| party_guid_at(list, index));
            if !is_plausible_character_name(name)
                || (ids.is_some() && id.is_none())
                || id.is_some_and(|id| id.is_nil() || !seen.insert(id))
            {
                continue;
            }
            roster.push((name, id));
        }
        if roster.is_empty() && !names.is_empty() {
            return;
        }
        self.archive_roster();
        self.party_id = party_id.or(self.party_id);
        self.last_disbanded_id = None;
        self.has_authoritative_party_roster = true;
        self.party_active = true;
        for (order, (name, id)) in roster.into_iter().enumerate() {
            let key = self.identify(name, id);
            let Some(player) = self.players.get_mut(&key) else {
                continue;
            };
            player.in_party = true;
            player.order = order;
            player.is_leader = leader.is_some_and(|l| Some(l) == player.guid)
                || leader_name.is_some_and(|l| l.eq_ignore_ascii_case(name));
        }
        if self.local_player_name.is_some() || self.local_party_placeholder_key.is_some() {
            self.ensure_local_party_member();
        }
        if self.party_count() < 2 {
            self.handle_party_disbanded(flags);
        }
        flags.combat_loot_changed = true;
    }

    fn handle_party_player_joined(
        &mut self,
        params: &ParameterMap,
        flags: &mut TrackerUpdateFlags,
    ) {
        let cfg = &self.opcodes.party_player_joined;
        let Some(name) =
            first_str(params, &cfg.player_name_keys).filter(|n| is_plausible_character_name(n))
        else {
            return;
        };
        let id = first_guid(params, &cfg.player_id_keys);
        if id.is_some_and(|g| g.is_nil()) {
            return;
        }
        self.party_id = self.party_id.or_else(|| first_i64(params, &[0]));
        if !self.party_active {
            self.party_active = true;
            self.ensure_local_party_member();
        }
        self.identify(name, id);
        self.ensure_party_member_with_key(&name.to_ascii_lowercase(), name);
        flags.combat_loot_changed = true;
    }

    fn party_member_key(&self, params: &ParameterMap, ids: &[u8], names: &[u8]) -> Option<Uuid> {
        let id = first_guid(params, ids);
        if let Some(id) = id {
            if id.is_nil() {
                return None;
            }
            if self.players.get(&id).is_some_and(|p| p.in_party) {
                return Some(id);
            }
        }
        let key = self
            .names
            .get(&first_str(params, names)?.to_ascii_lowercase())?;
        let p = self.players.get(key)?;
        (p.in_party && (id.is_none() || p.guid.is_none())).then_some(*key)
    }

    fn handle_party_player_left(&mut self, params: &ParameterMap, flags: &mut TrackerUpdateFlags) {
        let cfg = &self.opcodes.party_player_left;
        let Some(key) = self.party_member_key(params, &cfg.player_id_keys, &cfg.player_name_keys)
        else {
            return;
        };
        let local = self.names.get(&self.local_party_key_and_name().0) == Some(&key);
        let Some(left) = self.players.get_mut(&key) else {
            return;
        };
        left.in_party = false;
        left.in_combat = false;
        let order = left.order;
        for m in self
            .players
            .values_mut()
            .filter(|p| p.in_party && p.order > order)
        {
            m.order -= 1;
        }
        if local || self.party_count() < 2 {
            self.handle_party_disbanded(flags);
        }
        flags.combat_loot_changed = true;
    }

    fn handle_party_leader(&mut self, params: &ParameterMap, flags: &mut TrackerUpdateFlags) {
        if let Some(leader) = self.party_member_key(params, &[1, 0], &[2, 1, 0]) {
            for (key, member) in &mut self.players {
                member.is_leader = *key == leader;
            }
            flags.combat_loot_changed = true;
        }
    }

    fn handle_party_order(&mut self, params: &ParameterMap, flags: &mut TrackerUpdateFlags) {
        let Some(list) = params.get(&1) else { return };
        let count = self.party_count();
        if count < 2 || party_guid_at(list, count).is_some() {
            return;
        }
        let order: HashMap<_, _> = (0..count)
            .filter_map(|i| party_guid_at(list, i).map(|id| (id, i)))
            .collect();
        if order.len() == count
            && order
                .keys()
                .all(|id| self.players.get(id).is_some_and(|p| p.in_party))
        {
            for (id, i) in order {
                if let Some(p) = self.players.get_mut(&id) {
                    p.order = i;
                }
            }
            flags.combat_loot_changed = true;
        }
    }

    fn handle_party_disbanded(&mut self, flags: &mut TrackerUpdateFlags) {
        self.last_disbanded_id = self.party_id.take().or(self.last_disbanded_id);
        flags.combat_loot_changed |= self.party_active;
        self.party_active = false;
        self.has_authoritative_party_roster = false;
        self.local_party_placeholder_key = None;
        self.archive_roster();
    }

    fn archive_roster(&mut self) {
        for p in self.players.values_mut() {
            p.in_party = false;
            p.in_combat = false;
            p.is_leader = false;
        }
        if !self.players.values().any(Player::has_activity) {
            self.party_started_at_ms = None;
        }
    }

    fn party_count(&self) -> usize {
        self.players.values().filter(|p| p.in_party).count()
    }

    fn by_name(&self, key: &str) -> Option<&Player> {
        self.players.get(self.names.get(key)?)
    }

    fn identify(&mut self, name: &str, guid: Option<Uuid>) -> Uuid {
        let key = name.trim().to_ascii_lowercase();
        let old = self.names.get(&key).copied();
        let guid = guid.filter(|id| !id.is_nil());
        let id = guid.or(old).unwrap_or_else(Uuid::new_v4);
        if let Some(old) = old.filter(|old| *old != id) {
            // Promote a name-only record without losing its counters or its current object.
            if self.players.get(&old).is_some_and(|p| p.guid.is_none())
                && !self.players.contains_key(&id)
            {
                if let Some(p) = self.players.remove(&old) {
                    if let Some(obj) = p.object {
                        self.obj_to_guid.insert(obj, id);
                    }
                    if self.local_guid == Some(old) {
                        self.local_guid = Some(id);
                    }
                    self.players.insert(id, p);
                }
            }
        }
        let p = self
            .players
            .entry(id)
            .or_insert_with(|| Player::new(name, None, 0));
        if !p.player_name.eq_ignore_ascii_case(name) {
            self.names.remove(&p.player_name.to_ascii_lowercase());
            p.player_name = name.to_owned();
        }
        p.guid = guid.or(p.guid);
        self.names.insert(key, id);
        id
    }

    fn bind_object(&mut self, id: Uuid, object: i64) {
        self.mobs.remove(&object);
        if let Some(old) = self.obj_to_guid.insert(object, id).filter(|g| *g != id) {
            if let Some(p) = self.players.get_mut(&old) {
                p.object = None;
                p.last_health = None;
            }
        }
        if let Some(p) = self.players.get_mut(&id) {
            if let Some(old) = p.object.replace(object).filter(|v| *v != object) {
                self.obj_to_guid.remove(&old);
                p.last_health = None;
            }
        }
    }

    fn clear_objects(&mut self, keep_local: bool) {
        self.mobs.clear();
        self.obj_to_guid
            .retain(|_, id| keep_local && Some(*id) == self.local_guid);
        for (id, p) in &mut self.players {
            if !keep_local || Some(*id) != self.local_guid {
                p.object = None;
            }
            p.last_health = None;
            p.in_combat = false;
        }
    }

    fn ensure_party_member_with_key(&mut self, key: &str, name: &str) -> &mut Player {
        let id = if key == LOCAL_PARTY_PLACEHOLDER_KEY {
            *self
                .names
                .entry(key.to_owned())
                .or_insert_with(Uuid::new_v4)
        } else {
            self.names
                .get(key)
                .copied()
                .unwrap_or_else(|| self.identify(name, None))
        };
        let order = if self.players.get(&id).is_some_and(|p| p.in_party) {
            None
        } else {
            Some(self.party_count())
        };
        let p = self
            .players
            .entry(id)
            .or_insert_with(|| Player::new(name, None, 0));
        if let Some(order) = order {
            p.order = order;
            p.in_party = true;
        }
        p
    }

    fn local_party_key_and_name(&self) -> (String, String, bool) {
        if let Some(ref verified) = self.local_player_name {
            let clean = verified.trim();
            if !clean.is_empty() {
                return (clean.to_ascii_lowercase(), clean.to_string(), true);
            }
        }
        if let Some(ref hint) = self.fallback_player_hint {
            let clean = hint.trim();
            if !clean.is_empty() {
                let hint_key = clean.to_ascii_lowercase();
                if !self.has_authoritative_party_roster
                    || self.by_name(&hint_key).is_some_and(|p| p.in_party)
                {
                    return (hint_key, clean.to_string(), false);
                }
            }
        }
        (
            LOCAL_PARTY_PLACEHOLDER_KEY.to_string(),
            "Tú".to_string(),
            false,
        )
    }

    fn ensure_local_party_member(&mut self) -> &mut Player {
        let (key, display_name, is_verified) = self.local_party_key_and_name();
        if !is_verified && !self.by_name(&key).is_some_and(|p| p.in_party) {
            self.local_party_placeholder_key = Some(key.clone());
        }
        self.ensure_party_member_with_key(&key, &display_name)
    }

    fn reconcile_verified_local_player_in_party(
        &mut self,
        verified_name: &str,
        flags: &mut TrackerUpdateFlags,
    ) {
        let clean_name = verified_name.trim();
        if clean_name.is_empty() {
            return;
        }
        let real_key = clean_name.to_ascii_lowercase();

        if let Some(placeholder_key) = self.local_party_placeholder_key.take() {
            if placeholder_key != real_key {
                if let Some(placeholder) = self.names.remove(&placeholder_key).and_then(|id| self.players.remove(&id)) {
                    for m in self.players.values_mut() {
                        if m.order > placeholder.order {
                            m.order = m.order.saturating_sub(1);
                        }
                    }
                    if self.is_in_party() {
                        let fallback_weapon = placeholder.weapon_id;
                        let target = self.ensure_party_member_with_key(&real_key, clean_name);
                        if target.weapon_id.is_none() {
                            target.weapon_id = fallback_weapon;
                        }
                        target.damage_taken = target.damage_taken.saturating_add(placeholder.damage_taken);
                        target.damage = target.damage.saturating_add(placeholder.damage);
                        target.healing = target.healing.saturating_add(placeholder.healing);
                        target.overheal = target.overheal.saturating_add(placeholder.overheal);
                        target.fame_half_units = target.fame_half_units.or(placeholder.fame_half_units);
                        target.silver_units = target.silver_units.saturating_add(placeholder.silver_units);
                        for item in placeholder.looted_items {
                            if let Some(existing) = target.looted_items.iter_mut().find(|it| {
                                it.item_id == item.item_id && it.quality == item.quality
                            }) {
                                existing.quantity =
                                    existing.quantity.saturating_add(item.quantity);
                                if existing.estimated_unit_value == 0
                                    && item.estimated_unit_value > 0
                                {
                                    existing.estimated_unit_value = item.estimated_unit_value;
                                }
                            } else {
                                target.looted_items.push(item);
                            }
                        }
                        for entry in &mut self.party_loot_feed {
                            if entry
                                .player_name
                                .eq_ignore_ascii_case(&placeholder.player_name)
                            {
                                entry.player_name = clean_name.to_string();
                            }
                        }
                    }
                    flags.combat_loot_changed = true;
                }
            }
        }

        if self.is_in_party() && !self.by_name(&real_key).is_some_and(|p| p.in_party) {
            self.ensure_party_member_with_key(&real_key, clean_name);
            flags.combat_loot_changed = true;
        }
    }

    // Keep per-resource totals independently of the 200-row chronological feed.
    fn add_resource(&mut self, item: &LiveLootHighlight) {
        let Some((_, stem)) = item.item_id.split_once('_') else { return };
        if !matches!(stem.split('_').next(), Some("ORE" | "WOOD" | "HIDE" | "FIBER" | "ROCK" |
            "FISH" | "SEAWEED" | "FISHSAUCE" | "FISHCHOPS")) {
            return;
        }
        self.resources.entry(item.item_id.clone()).and_modify(|row| {
            row.quantity = row.quantity.saturating_add(item.quantity);
            row.estimated_silver = row.estimated_silver.saturating_add(item.estimated_silver);
            row.picked_at_ms = item.picked_at_ms;
        }).or_insert_with(|| item.clone());
    }

    fn rank_highlights(&mut self) {
        self.highlighted_loot.sort_by(|a, b| {
            b.estimated_silver
                .cmp(&a.estimated_silver)
                .then_with(|| b.picked_at_ms.cmp(&a.picked_at_ms))
        });
        self.highlighted_loot.truncate(MAX_HIGHLIGHTED_LOOT);
    }

    fn credit_loot(&mut self, item: &LiveLootHighlight, best_stack: i64) {
        self.estimated_silver = self.estimated_silver.saturating_add(item.estimated_silver);
        let farming = self.farming_at(item.picked_at_ms);
        let quantity = farming.priced.entry((item.item_id.clone(), item.quality)).or_default();
        *quantity = quantity.saturating_add(item.quantity);
        farming.estimated_silver = farming
            .estimated_silver
            .saturating_add(item.estimated_silver);
        if best_stack > farming.best_drop_silver {
            farming.best_drop_silver = best_stack;
            farming.best_drop_item_id = Some(item.item_id.clone());
            farming.best_drop_name_es = Some(item.name_es.clone());
            farming.best_drop_name_en = Some(item.name_en.clone());
        }
    }

    // BTreeMap groups quality variants together. The oldest eligible key
    // bounds latency even if new loot keeps arriving throughout a fight.
    pub(super) fn price_batch_delay_ms(&self, now_ms: i64) -> i64 {
        let mut delay = i64::MAX;
        if !self.connected {
            return delay;
        }
        let mut last_id = None;
        let mut count = 0;
        for ((id, _), pending) in &self.pending_prices {
            if id.starts_with("ITEM_") {
                continue;
            }
            delay = delay.min(pending.retry_at_ms.saturating_add(PRICE_BATCH_MS).saturating_sub(now_ms));
            if pending.retry_at_ms <= now_ms && last_id != Some(id) {
                last_id = Some(id);
                count += 1;
                if count >= MAX_CATALOG_SLICE_ITEMS {
                    return 0;
                }
            }
        }
        delay.max(0)
    }

    pub(super) fn due_prices(&mut self, now_ms: i64) -> Vec<(String, u8)> {
        if !self.connected {
            return Vec::new();
        }
        let mut last_id = None;
        let mut count = 0;
        let mut chars = 0;
        let mut due_keys = Vec::new();
        for (key, pending) in &mut self.pending_prices {
            if key.0.starts_with("ITEM_") || pending.retry_at_ms > now_ms {
                continue;
            }
            if last_id != Some(&key.0) {
                chars += key.0.len() + usize::from(count > 0);
                if count >= MAX_CATALOG_SLICE_ITEMS || chars > MAX_CATALOG_SLICE_IDS_CHARS {
                    break;
                }
                last_id = Some(&key.0);
                count += 1;
            }
            pending.retry_at_ms = now_ms.saturating_add(15_000);
            due_keys.push(key.clone());
        }
        due_keys
    }

    pub(super) fn reschedule_pending_price(
        &mut self,
        server: AlbionServer,
        key: (String, u8),
        next_retry_ms: i64,
    ) {
        if server != self.server {
            return;
        }
        if let Some(pending) = self.pending_prices.get_mut(&key) {
            pending.retry_at_ms = next_retry_ms;
        }
    }

    /// Re-resolves any early `ITEM_{numeric_idx}` placeholders once the background catalog
    /// finishes loading `items.json`, queueing them immediately for deterministic AODP pricing.
    pub(super) fn upgrade_unresolved_numeric_items(
        &mut self,
        catalog: &ItemCatalog,
        db: &Database,
        now_ms: i64,
    ) -> bool {
        let mut weapons_upgraded = false;
        for weapon in self.players.values_mut().filter_map(|m| m.weapon_id.as_mut()) {
            if let Some(index) = weapon.strip_prefix("ITEM_").and_then(|s| s.parse().ok()) {
                if let Some(raw) = catalog.resolve_by_numeric_id(index) {
                    *weapon = main_hand_id(&raw).unwrap_or_default();
                    weapons_upgraded = true;
                }
            }
        }

        // Pending stacks outlive the bounded feed and recent-pickup lists. Migrate
        // their keys first, then use the same pricing path as an ordinary late quote.
        let resolved: Vec<_> = self
            .pending_prices
            .keys()
            .filter_map(|key| {
                let index = key.0.strip_prefix("ITEM_")?.parse().ok()?;
                let id = sanitize_market_item_id(&catalog.resolve_by_numeric_id(index)?);
                (!id.is_empty() && !id.starts_with("ITEM_")).then(|| (key.clone(), id))
            })
            .collect();
        if resolved.is_empty() {
            return weapons_upgraded;
        }
        let mut keys = HashSet::new();
        for (old, id) in resolved {
            let Some(mut pending) = self.pending_prices.remove(&old) else {
                continue;
            };
            // A cold catalog can identify a notification only after it has
            // appeared as an unpriced numeric placeholder. Remove it everywhere.
            if id.starts_with("UNIQUE_UNLOCK_") {
                self.zvz.discard(&old);
                let keep = |id: &str, quality| id != old.0 || quality != old.1;
                self.recent_pickups.retain(|i| keep(&i.item_id, i.quality));
                self.highlighted_loot
                    .retain(|i| keep(&i.item_id, i.quality));
                self.party_loot_feed.retain(|i| keep(&i.item_id, i.quality));
                for member in self.players.values_mut() {
                    member.looted_items.retain(|i| keep(&i.item_id, i.quality));
                }
                for stack in pending.local_stacks {
                    if stack.source == LootSource::Bag {
                        self.loot_bags.items_count = self
                            .loot_bags
                            .items_count
                            .saturating_sub(stack.quantity as u64);
                    }
                }
                continue;
            }
            let quality = normalize_loot_quality(&id, old.1);
            let (en, es) = catalog.resolve_display_names(&id);
            let enchantment = parse_enchantment_from_item_id(&id);
            self.zvz.resolve(&old, &id, quality, &en, &es, enchantment);
            for item in self
                .recent_pickups
                .iter_mut()
                .chain(self.highlighted_loot.iter_mut())
                .chain(pending.local_stacks.iter_mut())
            {
                if item.item_id == old.0 && item.quality == old.1 {
                    item.item_id.clone_from(&id);
                    item.name_en.clone_from(&en);
                    item.name_es.clone_from(&es);
                    item.quality = quality;
                }
            }
            for member in self.players.values_mut() {
                for item in &mut member.looted_items {
                    if item.item_id == old.0 && item.quality == old.1 {
                        item.item_id.clone_from(&id);
                        item.name_en.clone_from(&en);
                        item.name_es.clone_from(&es);
                        item.enchantment = enchantment;
                        item.nontradable_silver = bag_silver(&id, item.quantity);
                        item.quality = quality;
                    }
                }
            }
            for entry in &mut self.party_loot_feed {
                if entry.item_id == old.0 && entry.quality == old.1 {
                    entry.item_id.clone_from(&id);
                    entry.item_name.clone_from(&es);
                    entry.name_en.clone_from(&en);
                    entry.name_es.clone_from(&es);
                    entry.tier = parse_tier_from_item_id(&id);
                    entry.enchantment = enchantment;
                    entry.quality = quality;
                }
            }
            for stack in &pending.local_stacks {
                self.count_artifact_currency(&id, stack.quantity as u64);
                self.add_resource(stack);
            }
            if is_aodp_priceable_item_id(&id) {
                let key = (id, quality);
                keys.insert(key.clone());
                let target = self.pending_prices.entry(key).or_insert_with(|| PendingPrice {
                    retry_at_ms: now_ms, ..Default::default()
                });
                for (day, qty) in pending.largest_stack {
                    let largest = target.largest_stack.entry(day).or_default();
                    *largest = (*largest).max(qty);
                }
                target.local_stacks.append(&mut pending.local_stacks);
            }
        }
        for key in keys {
            let unit = self
                .lookup_session_unit_price(&key, now_ms)
                .unwrap_or_else(|| db.estimate_item_silver(self.server, &key.0, key.1));
            if unit > 0 {
                self.apply_price(self.server, key, unit);
            }
        }
        true
    }

    fn count_artifact_currency(&mut self, id: &str, quantity: u64) {
        let count = match classify_artifact_relic(id) {
            Some(ArtifactRelicKind::Rune) => &mut self.loot_bags.runes,
            Some(ArtifactRelicKind::Soul) => &mut self.loot_bags.souls,
            Some(ArtifactRelicKind::Relic) => &mut self.loot_bags.relics,
            None => return,
        };
        *count = count.saturating_add(quantity);
    }

    fn lookup_session_unit_price(&self, key: &(String, u8), now_ms: i64) -> Option<i64> {
        self.session_unit_prices
            .get(key)
            .filter(|&&(unit, ts)| {
                unit > 0 && now_ms.saturating_sub(ts) <= SESSION_UNIT_PRICE_TTL_MS
            })
            .map(|&(unit, _)| unit)
    }

    fn reconcile_session_unit_price(&mut self, id: &str, quality: u8, prev_unit: i64, new_unit: i64) {
        if prev_unit <= 0 || new_unit <= 0 || prev_unit == new_unit {
            return;
        }
        self.zvz.price(id, quality, new_unit);
        if let Some(row) = self.resources.get_mut(id) {
            row.estimated_silver = row.quantity.saturating_mul(new_unit);
        }
        let key = (id.to_owned(), quality);
        let priced_qty = self
            .session_priced_quantities
            .get(&key)
            .copied()
            .unwrap_or(0);
        if priced_qty > 0 {
            let delta = new_unit.saturating_sub(prev_unit).saturating_mul(priced_qty);
            self.estimated_silver = self.estimated_silver.saturating_add(delta).max(0);
            // Only adjust uncommitted pickups. Already persisted daily totals
            // must not be recredited to a later day on an in-session reprice.
            for pending in self.pending_farming.values_mut() {
                if let Some(qty) = pending.priced.get(&key) {
                    let change = new_unit.saturating_sub(prev_unit).saturating_mul(*qty);
                    pending.estimated_silver = pending.estimated_silver.saturating_add(change).max(0);
                }
            }
        }
        for item in &mut self.recent_pickups {
            if item.item_id == id && item.quality == quality && item.estimated_silver > 0 {
                item.estimated_silver = new_unit.saturating_mul(item.quantity);
            }
        }
        for item in &mut self.highlighted_loot {
            if item.item_id == id && item.quality == quality && item.estimated_silver > 0 {
                item.estimated_silver = new_unit.saturating_mul(item.quantity);
            }
        }
        self.rank_highlights();
        for member in self.players.values_mut() {
            for item in &mut member.looted_items {
                if item.item_id == id && item.quality == quality && item.estimated_unit_value > 0 {
                    item.estimated_unit_value = new_unit;
                }
            }
        }
        for entry in &mut self.party_loot_feed {
            if entry.item_id == id && entry.quality == quality && entry.unit_price > 0 {
                entry.unit_price = new_unit;
                entry.total_price = new_unit.saturating_mul(entry.quantity);
            }
        }
    }

    pub(super) fn apply_price(
        &mut self,
        server: AlbionServer,
        key: (String, u8),
        unit: i64,
    ) -> bool {
        if server != self.server || unit <= 0 {
            return false;
        }
        let Some(pending) = self.pending_prices.remove(&key) else {
            return false;
        };
        let ts = self.last_activity_ms.unwrap_or(0);
        let prev_unit = self.session_unit_prices.insert(key.clone(), (unit, ts)).map(|(u, _)| u);
        let (id, quality) = key;
        self.zvz.price(&id, quality, unit);
        if let Some(row) = self.resources.get_mut(&id) {
            row.estimated_silver = row.quantity.saturating_mul(unit);
        }
        if let Some(old) = prev_unit {
            self.reconcile_session_unit_price(&id, quality, old, unit);
        }
        for item in &mut self.recent_pickups {
            if item.item_id == id && item.quality == quality && item.estimated_silver == 0 {
                item.estimated_silver = unit.saturating_mul(item.quantity);
            }
        }
        for mut stack in pending.local_stacks {
            stack.estimated_silver = unit.saturating_mul(stack.quantity);
            let quantity = self.session_priced_quantities.entry((id.clone(), quality)).or_default();
            *quantity = quantity.saturating_add(stack.quantity);
            let day = stack.picked_at_ms.div_euclid(UTC_DAY_MS);
            let largest = pending.largest_stack.get(&day).copied().unwrap_or(stack.quantity);
            self.credit_loot(&stack, unit.saturating_mul(largest));
            if let Some(item) = self
                .highlighted_loot
                .iter_mut()
                .find(|it| it.item_id == id && it.quality == quality && it.source == stack.source)
            {
                item.estimated_silver =
                    item.estimated_silver.saturating_add(stack.estimated_silver);
            } else {
                self.highlighted_loot.push(stack);
            }
        }
        self.rank_highlights();
        for member in self.players.values_mut() {
            for item in &mut member.looted_items {
                if item.item_id == id && item.quality == quality && item.estimated_unit_value == 0 {
                    item.estimated_unit_value = unit;
                }
            }
        }
        for entry in &mut self.party_loot_feed {
            if entry.item_id == id && entry.quality == quality && entry.unit_price == 0 {
                entry.unit_price = unit;
                entry.total_price = unit.saturating_mul(entry.quantity);
            }
        }
        true
    }

    #[allow(clippy::too_many_arguments)]
    fn record_item_acquisition(
        &mut self,
        inventory: bool,
        actor: Actor,
        item_id: &str,
        quantity: i64,
        quality: u8,
        source: LootSource,
        chest_rarity: Option<ChestRarity>,
        pending_bag_key: Option<String>,
        looted_from: Option<&str>,
        now_ms: i64,
        catalog: &ItemCatalog,
        db: &Database,
        flags: &mut TrackerUpdateFlags,
    ) {
        let clean_item_id = sanitize_market_item_id(item_id);
        if clean_item_id.is_empty() || clean_item_id.starts_with("UNIQUE_UNLOCK_") || quantity <= 0
        {
            return;
        }
        let player_name = match &actor {
            Actor::Local => self.effective_local_player_name(),
            Actor::Party(id) => {
                let Some(player) = self.players.get(id) else {
                    return;
                };
                player.player_name.clone()
            }
            Actor::Nearby(name) => name.clone(),
        };
        let player_key = player_name.to_ascii_lowercase();

        let normalized_quality = normalize_loot_quality(&clean_item_id, quality);
        // Short-window dedupe so picking up 1 item that fires multiple Photon events counts once.
        while let Some(front) = self.recent_dedupe.front() {
            if now_ms.saturating_sub(front.ts_ms) > DEDUPE_WINDOW_MS {
                self.recent_dedupe.pop_front();
            } else {
                break;
            }
        }
        // Pair each inventory insertion with at most one loot/harvest notification.
        // Equal stacks from two different slots in "Coger todo" are distinct.
        if let Some(i) = self.recent_dedupe.iter().position(|k| {
            k.inventory != inventory
                && k.player_key == player_key
                && k.item_id == clean_item_id
                && k.quality == normalized_quality
                && k.quantity == quantity
        }) {
            if let (Some(key), Some(from)) = (self.recent_dedupe.remove(i), looted_from) {
                if let Some(pair) = key.local_pair {
                    self.zvz
                        .reconcile_source(pair, from, source == LootSource::Chest, now_ms);
                } else if let Some(stack) = key.anonymous {
                    self.zvz.record(
                        &player_name,
                        true,
                        stack,
                        from,
                        source == LootSource::Chest,
                        key.ts_ms,
                    );
                }
            }
            return;
        }
        flags.loot_changed |= !matches!(actor, Actor::Nearby(_));
        self.recent_dedupe.push_back(RecentDedupeKey {
            inventory,
            local_pair: None,
            anonymous: None,
            ts_ms: now_ms,
            player_key,
            item_id: clean_item_id.clone(),
            quality: normalized_quality,
            quantity,
        });

        // Increment Bolsas de botín once per distinct mob/player bag pickup via Event 278
        // (deduplicated against recent AttachItemContainer openings and rapid multi-item clicks).
        if actor == Actor::Local {
            if let Some(bag_key) = pending_bag_key {
                let attached_bag_active =
                    self.last_opened_bag.as_ref().is_some_and(|(source, ts)| {
                        (bag_key == "__anon_bag__" || *source == bag_key)
                            && now_ms.saturating_sub(*ts) <= BAG_LOOT_CONTEXT_MS
                    });
                let same_bag_burst = self
                    .recent_bag_sources
                    .get(&bag_key)
                    .is_some_and(|&ts| now_ms.saturating_sub(ts) <= BAG_BURST_WINDOW_MS);
                if !attached_bag_active && !same_bag_burst {
                    self.loot_bags.bags_opened = self.loot_bags.bags_opened.saturating_add(1);
                    flags.session_changed = true;
                }
                if self.recent_bag_sources.len() >= MAX_RECENT_BAG_SOURCES {
                    self.recent_bag_sources
                        .retain(|_, ts| now_ms.saturating_sub(*ts) <= BAG_LOOT_CONTEXT_MS);
                }
                self.recent_bag_sources.insert(bag_key, now_ms);
            }
        }

        let (name_en, name_es) = catalog.resolve_display_names(&clean_item_id);
        let price_key = (clean_item_id.clone(), normalized_quality);
        let unit_silver = if clean_item_id.starts_with("ITEM_")
            || nontradable(&clean_item_id).is_some()
            || ["NONTRADABLE", "UNTRADABLE", "SOULBOUND"].iter().any(|tag| clean_item_id.contains(tag))
            || trash_display_names(&clean_item_id).is_some()
        {
            0
        } else if let Some(cached_unit) = self.lookup_session_unit_price(&price_key, now_ms) {
            cached_unit
        } else {
            let fresh = db.estimate_item_silver(self.server, &clean_item_id, normalized_quality);
            if fresh > 0 {
                let prev = self
                    .session_unit_prices
                    .insert(price_key.clone(), (fresh, now_ms))
                    .map(|(u, _)| u);
                if let Some(old) = prev {
                    self.reconcile_session_unit_price(
                        &clean_item_id,
                        normalized_quality,
                        old,
                        fresh,
                    );
                }
            }
            fresh
        };
        let total_silver = unit_silver.saturating_mul(quantity);
        let enchantment = parse_enchantment_from_item_id(&clean_item_id);
        let tier = parse_tier_from_item_id(&clean_item_id);

        if unit_silver > 0 {
            // Another market view may have filled the cache between live ticks.
            if self.apply_price(self.server, price_key.clone(), unit_silver) {
                flags.session_changed = true;
                flags.combat_loot_changed = true;
            }
        } else if clean_item_id.starts_with("ITEM_") || is_aodp_priceable_item_id(&clean_item_id) {
            self.pending_prices.entry(price_key.clone()).or_insert_with(|| {
                self.price_wake.notify_one();
                PendingPrice { retry_at_ms: now_ms, ..Default::default() }
            });
        }

        if actor == Actor::Local {
            let farming = self.farming_at(now_ms);
            farming.items_looted = farming.items_looted.saturating_add(quantity);
            if source == LootSource::Bag {
                self.loot_bags.items_count =
                    self.loot_bags.items_count.saturating_add(quantity as u64);
            }
            self.count_artifact_currency(&clean_item_id, quantity as u64);

            let entry = LiveLootHighlight {
                id: format!("live-{}-{}", self.next_highlight_seq, clean_item_id),
                item_id: clean_item_id.clone(),
                name_es: name_es.clone(),
                name_en: name_en.clone(),
                quality: normalized_quality,
                quantity,
                estimated_silver: total_silver,
                source,
                chest_rarity,
                picked_at_ms: now_ms,
            };
            self.next_highlight_seq = self.next_highlight_seq.saturating_add(1);

            if total_silver > 0 {
                let count = self.session_priced_quantities.entry(price_key.clone()).or_default();
                *count = count.saturating_add(quantity);
                self.credit_loot(&entry, total_silver);
            } else if let Some(pending) = self.pending_prices.get_mut(&price_key) {
                let day = now_ms.div_euclid(UTC_DAY_MS);
                let largest = pending.largest_stack.entry(day).or_default();
                *largest = (*largest).max(quantity);
                if let Some(stack) = pending
                    .local_stacks
                    .iter_mut()
                    .find(|it| it.source == source && it.picked_at_ms.div_euclid(UTC_DAY_MS) == day)
                {
                    stack.quantity = stack.quantity.saturating_add(quantity);
                    stack.picked_at_ms = now_ms;
                } else {
                    pending.local_stacks.push(entry.clone());
                }
            }

            // Always push to recent_pickups (newest first) so even a T1 rough stone shows up immediately!
            self.add_resource(&entry);
            self.recent_pickups.push_front(entry.clone());
            while self.recent_pickups.len() > MAX_RECENT_PICKUPS {
                self.recent_pickups.pop_back();
            }

            // Merge or insert into highlightedLoot sorted by highest estimated silver.
            if let Some(existing) = self.highlighted_loot.iter_mut().find(|h| {
                h.item_id == entry.item_id && h.quality == entry.quality && h.source == entry.source
            }) {
                existing.quantity = existing.quantity.saturating_add(entry.quantity);
                existing.estimated_silver = existing
                    .estimated_silver
                    .saturating_add(entry.estimated_silver);
                existing.picked_at_ms = now_ms;
            } else {
                self.highlighted_loot.push(entry);
            }
            self.rank_highlights();
            flags.session_changed = true;
        }

        // HarvestFinished is the only non-inventory source without a world origin.
        if !inventory && looted_from.is_none() { return; }

        // Update CombatLoot player row (merges same item_id + quality for clean display)
        // AND push to structured party_loot_feed for both local and teammate drops.
        let ts_utc = DateTime::<Utc>::from_timestamp_millis(now_ms)
            .unwrap_or_else(Utc::now)
            .to_rfc3339();
        let stack = LiveLootedItem {
            item_id: clean_item_id.clone(),
            name_es: name_es.clone(),
            name_en: name_en.clone(),
            enchantment,
            quality: normalized_quality,
            quantity,
            estimated_unit_value: unit_silver,
            nontradable_silver: bag_silver(&clean_item_id, quantity),
            timestamp_utc: ts_utc.clone(),
        };
        if let (Some(from), Some(key)) = (looted_from, self.recent_dedupe.back_mut()) {
            if inventory && (from.is_empty() || from == "Mob") && source != LootSource::Chest {
                // Keep the unidentified inventory half in the short dedupe window only.
                key.anonymous = Some(stack.clone());
            } else {
                key.local_pair = self.zvz.record(
                    &player_name,
                    actor == Actor::Local,
                    stack.clone(),
                    from,
                    source == LootSource::Chest,
                    now_ms,
                );
            }
        }
        let member_player_name = {
            let Some(member) = self.party_actor(actor) else {
                return;
            };
            let display_name = member.player_name.clone();
            if let Some(existing) = member
                .looted_items
                .iter_mut()
                .find(|it| it.item_id == clean_item_id && it.quality == normalized_quality)
            {
                existing.quantity = existing.quantity.saturating_add(quantity);
                existing.nontradable_silver = bag_silver(&clean_item_id, existing.quantity);
                if unit_silver > 0 {
                    existing.estimated_unit_value = unit_silver;
                }
                existing.timestamp_utc = ts_utc.clone();
            } else {
                if member.looted_items.len() >= MAX_PARTY_MEMBER_LOOT_ITEMS {
                    member.looted_items.remove(0);
                }
                member.looted_items.push(stack);
            }
            display_name
        };

        let feed_entry = PartyLootFeedItem {
            id: format!("party-{}-{}", self.next_party_feed_seq, clean_item_id),
            item_id: clean_item_id,
            item_name: name_es.clone(),
            name_es,
            name_en,
            tier,
            enchantment,
            quality: normalized_quality,
            player_name: member_player_name,
            quantity,
            unit_price: unit_silver,
            total_price: total_silver,
            timestamp: ts_utc,
            picked_at_ms: now_ms,
        };
        self.next_party_feed_seq = self.next_party_feed_seq.saturating_add(1);
        self.party_loot_feed.push_front(feed_entry);
        self.pending_pickups += 1;
        flags.combat_loot_changed = true;
    }
}

fn normalize_loot_quality(item_id: &str, raw_quality: u8) -> u8 {
    if item_id.starts_with("ITEM_") || item_supports_quality(item_id) {
        raw_quality.clamp(1, 5)
    } else {
        1
    }
}

fn is_plausible_character_name(raw: &str) -> bool {
    let trimmed = raw.trim();
    !trimmed.is_empty()
        && trimmed.len() <= 32
        && !trimmed.contains('@')
        && !trimmed.chars().all(|c| c.is_ascii_digit())
}

fn is_aodp_priceable_item_id(clean_item_id: &str) -> bool {
    if clean_item_id.is_empty()
        || clean_item_id.starts_with("ITEM_")
        || clean_item_id.len() > 96
        || !clean_item_id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'@'))
    {
        return false;
    }
    if royal_sigil_display_names(clean_item_id).is_some() {
        return true;
    }
    if nontradable(clean_item_id).is_some() || trash_display_names(clean_item_id).is_some() {
        return false;
    }

    const NON_PRICEABLE_PATTERNS: &[&str] = &[
        "QUESTITEM_",
        "NONTRADABLE",
        "UNTRADABLE",
        "SOULBOUND",
        "SKIN_",
        "_SKIN_",
        "UNIQUE_UNLOCK_",
        "UNIQUE_VANITY_",
        "VANITY_",
        "UNLOCK_",
        "LABOURER_CONTRACT",
        "LABORER_CONTRACT",
        "AVATAR_",
        "AVATARRING_",
        "WARDROBE_",
        "EMOTE_",
        "LOOTCHEST_",
        "DUMMY_",
        "_DUMMY",
        "DEBUG_",
        "_DEBUG",
        "TEST_",
        "_TEST",
        "INTERNAL_",
        "_INTERNAL",
        "TEMPLATE_",
        "PLACEHOLDER_",
        "_PLACEHOLDER",
        "TUTORIAL_",
        "_TUTORIAL",
        "DEPRECATED_",
        "_DEPRECATED",
        "UNUSED_",
        "_UNUSED",
        "CHEAT_",
        "_CHEAT",
        "GM_",
        "_GM_",
    ];
    !NON_PRICEABLE_PATTERNS
        .iter()
        .any(|pat| clean_item_id.contains(pat))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArtifactRelicKind {
    Rune,
    Soul,
    Relic,
}

/// Classifies Albion artifact currency drops (`RUNE`, `SOUL`, `RELIC`) without false positives
/// on unrelated items such as `RUNITE` ore/bars.
pub fn classify_artifact_relic(item_id: &str) -> Option<ArtifactRelicKind> {
    let upper = item_id.trim().to_ascii_uppercase();
    let base = upper.split_once('@').map_or(upper.as_str(), |(b, _)| b);
    let currency = if parse_tier_from_item_id(base) > 0 {
        &base[3..]
    } else {
        base
    };
    match currency {
        "RUNE" => Some(ArtifactRelicKind::Rune),
        "SOUL" => Some(ArtifactRelicKind::Soul),
        "RELIC" => Some(ArtifactRelicKind::Relic),
        _ => None,
    }
}

/// Classifies Albion chest rarity from a template/object name or numeric rarity code.
pub fn classify_chest_rarity(
    template_name: Option<&str>,
    rarity_code: Option<i32>,
) -> Option<ChestRarity> {
    if let Some(raw) = template_name {
        let up = raw.to_ascii_uppercase();
        if up.contains("GOLD")
            || up.contains("LEGENDARY")
            || up.contains("MYTHIC")
            || up.contains("ORANGE")
        {
            return Some(ChestRarity::Gold);
        }
        if up.contains("PURPLE") || up.contains("RARE") || up.contains("EPIC") {
            return Some(ChestRarity::Purple);
        }
        if up.contains("BLUE") || up.contains("UNCOMMON") {
            return Some(ChestRarity::Blue);
        }
        if up.contains("GREEN") || up.contains("COMMON") || up.contains("STANDARD") {
            return Some(ChestRarity::Green);
        }
    }
    match rarity_code {
        Some(3) => Some(ChestRarity::Gold),
        Some(2) => Some(ChestRarity::Purple),
        Some(1) => Some(ChestRarity::Blue),
        Some(0) => Some(ChestRarity::Green),
        _ => None,
    }
}

/// Formats a single decoded Photon message for the opt-in `endurance_events_debug.log` file.
pub fn format_debug_log_line(
    msg: &PhotonMessage,
    ignored_event_codes: &[i32],
    now_ms: i64,
) -> Option<String> {
    let ts = DateTime::<Utc>::from_timestamp_millis(now_ms)
        .unwrap_or_else(Utc::now)
        .format("%Y-%m-%dT%H:%M:%S%.3fZ");

    let (kind, raw_code, albion_code, params) = match msg {
        PhotonMessage::EventData {
            event_code,
            albion_code,
            parameters,
        } => {
            if *albion_code == 3 || ignored_event_codes.contains(albion_code) {
                return None;
            }
            ("Event", *event_code, *albion_code, parameters)
        }
        PhotonMessage::OperationRequest {
            op_code,
            albion_code,
            parameters,
        } => ("OpReq", *op_code, *albion_code, parameters),
        PhotonMessage::OperationResponse {
            op_code,
            albion_code,
            parameters,
            ..
        } => ("OpResp", *op_code, *albion_code, parameters),
    };

    let mut pairs = Vec::with_capacity(params.len());
    for (k, v) in params {
        pairs.push(format!("{k}:{}", v.debug_summary()));
    }
    Some(format!(
        "[{ts}] kind={kind} code={albion_code} raw={raw_code} keys={{{}}}",
        pairs.join(", ")
    ))
}
