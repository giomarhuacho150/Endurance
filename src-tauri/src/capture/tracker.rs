use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::api::catalog::{
    item_supports_quality, parse_enchantment_from_item_id, parse_tier_from_item_id,
    royal_sigil_display_names, sanitize_market_item_id, trash_display_names, ItemCatalog,
};
use crate::capture::opcodes::{
    first_bool, first_f64, first_f64_list, first_i32, first_i32_list, first_i64, first_i64_list,
    first_item_ref, first_str, first_string_list, first_u8, PhotonEventsConfig, RawItemRef,
};
use crate::capture::photon::{ParameterMap, PhotonMessage, Protocol16Value};
use crate::capture::source::PermissionDiagnostic;
use crate::core::config::AlbionServer;
use crate::storage::db::{Database, FarmingStatsDelta};

const FIX_POINT: i64 = 10_000;
const FAME_UNITS: i64 = 2 * FIX_POINT;
const MAX_HIGHLIGHTED_LOOT: usize = 12;
const MAX_RECENT_PICKUPS: usize = 200;
const MAX_ENTITY_NAMES: usize = 4_096;
const MAX_ENTITY_WEAPONS: usize = 4_096;
const MAX_ZONE_CONTAINERS: usize = 1_024;
const MAX_VERIFIED_LOOT_ITEMS: usize = 2_048;
const MAX_RECENT_BAG_SOURCES: usize = 256;
const MAX_OWN_CORPSE_ITEMS: usize = 2_048;
const MAX_PARTY_MEMBER_LOOT_ITEMS: usize = 2_048;
const MAX_PARTY_LOOT_FEED: usize = 80;
const DEDUPE_WINDOW_MS: i64 = 1_200;
const CHEST_LOOT_CONTEXT_MS: i64 = 15_000;
const BAG_LOOT_CONTEXT_MS: i64 = 12_000;
const BAG_BURST_WINDOW_MS: i64 = 2_500;
const MAX_ACTIVE_STEP_MS: i64 = 45_000;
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
        self.green + self.blue + self.purple + self.gold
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
pub struct LiveSessionPayload {
    pub status: String,
    pub started_at: Option<i64>,
    pub elapsed_ms: i64,
    pub dungeons_completed: u32,
    pub estimated_silver: i64,
    pub total_fame: i64,
    pub fame_per_hour: Option<i64>,
    pub damage_dealt: i64,
    pub healing_done: i64,
    pub dps: i64,
    pub chests: ChestCounts,
    pub loot_bags: LootBagsSummary,
    pub highlighted_loot: Vec<LiveLootHighlight>,
    pub recent_pickups: Vec<LiveLootHighlight>,
    pub zone_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detected_player_name: Option<String>,
}

impl Default for LiveSessionPayload {
    fn default() -> Self {
        Self {
            status: "waiting".to_string(),
            started_at: None,
            elapsed_ms: 0,
            dungeons_completed: 0,
            estimated_silver: 0,
            total_fame: 0,
            fame_per_hour: None,
            damage_dealt: 0,
            healing_done: 0,
            dps: 0,
            chests: ChestCounts::default(),
            loot_bags: LootBagsSummary::default(),
            highlighted_loot: Vec::new(),
            recent_pickups: Vec::new(),
            zone_name: None,
            detected_player_name: None,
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LiveCombatPlayer {
    pub player_id: Option<String>,
    pub is_leader: bool,
    pub player_name: String,
    pub weapon_id: Option<String>,
    pub damage: i64,
    pub healing: i64,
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

type Guid = [u8; 16];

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

fn guid(value: &Protocol16Value) -> Option<Guid> {
    match value {
        Protocol16Value::ByteArray(bytes) => bytes.as_slice().try_into().ok(),
        _ => None,
    }
}

fn party_guid_at(list: &Protocol16Value, index: usize) -> Option<Guid> {
    match list {
        Protocol16Value::ByteArray(bytes) => {
            bytes.get(index * 16..index * 16 + 16)?.try_into().ok()
        }
        Protocol16Value::Array(ids) => ids.get(index).and_then(guid),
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
    keys.iter().find_map(|k| params.get(k).and_then(guid))
}

#[derive(PartialEq)]
enum Actor {
    Local,
    Party(String),
}

#[derive(Debug, Clone)]
struct PartyMemberState {
    guid: Option<Guid>,
    order: usize,
    is_leader: bool,
    player_name: String,
    weapon_id: Option<String>,
    damage: i64,
    healing: i64,
    looted_items: Vec<LiveLootedItem>,
}

impl PartyMemberState {
    fn new(name: &str, weapon_id: Option<String>, order: usize) -> Self {
        Self {
            guid: None,
            order,
            is_leader: false,
            player_name: name.to_owned(),
            weapon_id,
            damage: 0,
            healing: 0,
            looted_items: Vec::new(),
        }
    }
}

#[derive(Default)]
struct PendingPrice {
    retry_at_ms: i64,
    largest_stack: i64,
    // Preserve unpriced stacks even after they fall out of both 12-item UI lists.
    local_stacks: Vec<LiveLootHighlight>,
}

#[derive(Debug, Clone)]
struct RecentDedupeKey {
    inventory: bool,
    ts_ms: i64,
    player_key: String,
    item_id: String,
    quantity: i64,
}

/// Pure, deterministic live session and CombatLoot state aggregator.
/// Stores ZERO world coordinates or entity positions (strict compliance).
pub struct SessionTracker {
    opcodes: PhotonEventsConfig,
    server: AlbionServer,
    connected: bool,
    local_object_id: Option<i64>,
    inventory_guid: Option<Guid>,
    attached_loot: Option<AttachedLoot>,
    pending_batch: Option<PendingBatch>,
    local_player_name: Option<String>,
    fallback_player_hint: Option<String>,

    // Entity registry (IDs -> names & main-hand weapons only; never positions)
    entity_names: HashMap<i64, String>,
    entity_weapons: HashMap<String, String>,
    spawned_items: HashMap<i64, SpawnedItem>,
    known_chests: HashMap<i64, KnownChest>,
    known_bags: HashMap<i64, KnownLootBag>,
    verified_loot_items: HashMap<i64, (LootSource, Option<ChestRarity>)>,
    own_corpse_item_ids: HashSet<i64>,
    recent_bag_sources: HashMap<String, i64>,

    // Zone / dungeon state
    current_zone_id: Option<String>,
    current_zone_name: Option<String>,
    in_dungeon: bool,
    dungeon_chest_opened_in_zone: bool,

    // Context windows for attributing looted items to recently opened chests/bags
    last_opened_chest: Option<(ChestRarity, i64)>,
    last_opened_bag_ms: Option<i64>,

    // Live session metrics
    started_at_ms: Option<i64>,
    last_activity_ms: Option<i64>,
    dungeons_completed: u32,
    estimated_silver: i64,
    chests: ChestCounts,
    loot_bags: LootBagsSummary,
    highlighted_loot: Vec<LiveLootHighlight>,
    recent_pickups: VecDeque<LiveLootHighlight>,
    next_highlight_seq: u64,
    pending_prices: BTreeMap<(String, u8), PendingPrice>,
    session_unit_prices: HashMap<(String, u8), (i64, i64)>,
    session_priced_quantities: HashMap<(String, u8), i64>,

    // Personal totals span party transitions. Keep half a FixPoint unit
    // so the 50% premium on an odd base never loses precision.
    fame_half_units: i64,
    damage_dealt: i64,
    healing_done: i64,
    party_id: Option<i64>,
    inferred_in_party: bool,
    has_authoritative_party_roster: bool,
    local_party_placeholder_key: Option<String>,
    party_members: BTreeMap<String, PartyMemberState>,
    party_loot_feed: VecDeque<PartyLootFeedItem>,
    next_party_feed_seq: u64,
    recent_dedupe: VecDeque<RecentDedupeKey>,
    recent_silver: VecDeque<(i64, i64, bool)>,
    silver_fraction: i64,

    // Persistent SQLite farming increment accumulator
    pending_farming: PendingFarmingDelta,
    last_active_tick_ms: Option<i64>,
}

impl SessionTracker {
    pub fn new(opcodes: PhotonEventsConfig, server: AlbionServer) -> Self {
        Self {
            opcodes,
            server,
            connected: false,
            local_object_id: None,
            inventory_guid: None,
            attached_loot: None,
            pending_batch: None,
            local_player_name: None,
            fallback_player_hint: None,
            entity_names: HashMap::new(),
            entity_weapons: HashMap::new(),
            spawned_items: HashMap::new(),
            known_chests: HashMap::new(),
            known_bags: HashMap::new(),
            verified_loot_items: HashMap::new(),
            own_corpse_item_ids: HashSet::new(),
            recent_bag_sources: HashMap::new(),
            current_zone_id: None,
            current_zone_name: None,
            in_dungeon: false,
            dungeon_chest_opened_in_zone: false,
            last_opened_chest: None,
            last_opened_bag_ms: None,
            started_at_ms: None,
            last_activity_ms: None,
            dungeons_completed: 0,
            estimated_silver: 0,
            chests: ChestCounts::default(),
            loot_bags: LootBagsSummary::default(),
            highlighted_loot: Vec::new(),
            recent_pickups: VecDeque::new(),
            next_highlight_seq: 1,
            pending_prices: BTreeMap::new(),
            session_unit_prices: HashMap::new(),
            session_priced_quantities: HashMap::new(),
            fame_half_units: 0,
            damage_dealt: 0,
            healing_done: 0,
            party_id: None,
            inferred_in_party: false,
            has_authoritative_party_roster: false,
            local_party_placeholder_key: None,
            party_members: BTreeMap::new(),
            party_loot_feed: VecDeque::new(),
            next_party_feed_seq: 1,
            recent_dedupe: VecDeque::new(),
            recent_silver: VecDeque::new(),
            silver_fraction: 0,
            pending_farming: PendingFarmingDelta::default(),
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

    fn record_active_tick(&mut self, now_ms: i64) {
        if let Some(prev) = self.last_active_tick_ms {
            let step = now_ms.saturating_sub(prev).clamp(0, MAX_ACTIVE_STEP_MS);
            if step > 0 {
                self.pending_farming.active_ms =
                    self.pending_farming.active_ms.saturating_add(step);
            }
        }
        self.last_active_tick_ms = Some(now_ms);
    }

    /// Drains accumulated live farming increments for safe upsert into SQLite `daily_farming_stats`.
    /// Keeps sub-minute remainder unless `finalize_partial_minute` is true (on disconnect/reset/shutdown).
    pub fn drain_farming_delta(
        &mut self,
        now_ms: i64,
        finalize_partial_minute: bool,
    ) -> Option<FarmingStatsDelta> {
        if self.connected {
            self.record_active_tick(now_ms);
        }

        let player_name = self.farming_target_player_name()?;

        let mut whole_minutes = self.pending_farming.active_ms / 60_000;
        let mut remainder_ms = self.pending_farming.active_ms % 60_000;
        let has_non_time_activity = self.pending_farming.estimated_silver > 0
            || self.pending_farming.dungeons_completed > 0
            || self.pending_farming.chests.total() > 0
            || self.pending_farming.items_looted > 0
            || self.pending_farming.best_drop_silver > 0;

        if finalize_partial_minute {
            if remainder_ms >= 30_000 || (whole_minutes == 0 && remainder_ms > 0 && has_non_time_activity) {
                whole_minutes += 1;
            }
            remainder_ms = 0;
        }

        if whole_minutes <= 0 && !has_non_time_activity {
            return None;
        }

        let date_utc = DateTime::<Utc>::from_timestamp_millis(now_ms)
            .unwrap_or_else(Utc::now)
            .format("%Y-%m-%d")
            .to_string();

        let delta = FarmingStatsDelta {
            server: self.server,
            player_name,
            date_utc,
            estimated_silver: self.pending_farming.estimated_silver,
            active_minutes: whole_minutes,
            dungeons_completed: self.pending_farming.dungeons_completed,
            chests_green: i64::from(self.pending_farming.chests.green),
            chests_blue: i64::from(self.pending_farming.chests.blue),
            chests_purple: i64::from(self.pending_farming.chests.purple),
            chests_gold: i64::from(self.pending_farming.chests.gold),
            items_looted: self.pending_farming.items_looted,
            best_drop_item_id: self.pending_farming.best_drop_item_id.take(),
            best_drop_name_es: self.pending_farming.best_drop_name_es.take(),
            best_drop_name_en: self.pending_farming.best_drop_name_en.take(),
            best_drop_silver: self.pending_farming.best_drop_silver,
        };

        self.pending_farming = PendingFarmingDelta {
            active_ms: remainder_ms,
            ..PendingFarmingDelta::default()
        };

        Some(delta)
    }

    pub fn set_opcodes(&mut self, opcodes: PhotonEventsConfig) {
        self.opcodes = opcodes;
    }

    pub fn server(&self) -> AlbionServer {
        self.server
    }

    pub fn set_server(&mut self, server: AlbionServer) {
        if self.server != server {
            let mut next = Self::new(self.opcodes.clone(), server);
            next.connected = self.connected;
            *self = next;
        }
    }

    pub fn set_local_player_hint(&mut self, name: Option<String>) {
        self.fallback_player_hint = name.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    }

    pub fn set_connected(&mut self, connected: bool, now_ms: i64) -> bool {
        let changed = self.connected != connected;
        self.connected = connected;
        if connected {
            if self.started_at_ms.is_none() {
                self.started_at_ms = Some(now_ms);
                self.last_activity_ms = Some(now_ms);
            }
            self.record_active_tick(now_ms);
        } else {
            self.last_active_tick_ms = None;
            // Zone object IDs and party membership cannot be trusted across an
            // interruption in capture. Require fresh evidence on reconnect.
            self.local_object_id = None;
            self.entity_names.clear();
            self.inventory_guid = None;
            self.attached_loot = None;
            self.pending_batch = None;
            self.spawned_items.clear();
            self.verified_loot_items.clear();
            self.own_corpse_item_ids.clear();
            self.party_id = None;
            self.inferred_in_party = false;
            self.has_authoritative_party_roster = false;
            self.local_party_placeholder_key = None;
            self.party_members.clear();
            self.party_loot_feed.clear();
        }
        changed
    }

    /// Resets session counters and combat/loot metrics while preserving the live connection & known entity names.
    pub fn reset_session(&mut self, now_ms: i64) {
        self.started_at_ms = if self.connected { Some(now_ms) } else { None };
        self.last_activity_ms = self.started_at_ms;
        self.last_active_tick_ms = if self.connected { Some(now_ms) } else { None };
        self.pending_farming = PendingFarmingDelta::default();
        self.dungeons_completed = 0;
        self.estimated_silver = 0;
        self.fame_half_units = 0;
        self.damage_dealt = 0;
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
        self.recent_bag_sources.clear();
        self.pending_batch = None;
        self.attached_loot = None;
        self.dungeon_chest_opened_in_zone = false;
        self.last_opened_chest = None;
        self.last_opened_bag_ms = None;
        self.party_loot_feed.clear();

        // Keep current party roster names/weapons, but reset their damage, healing, and looted items.
        for member in self.party_members.values_mut() {
            member.damage = 0;
            member.healing = 0;
            member.looted_items.clear();
        }
    }

    pub fn build_live_session_payload(&self, now_ms: i64) -> LiveSessionPayload {
        let elapsed_ms = match self.started_at_ms {
            Some(start) if self.connected => now_ms.saturating_sub(start).max(0),
            Some(start) => self
                .last_activity_ms
                .unwrap_or(start)
                .saturating_sub(start)
                .max(0),
            None => 0,
        };
        LiveSessionPayload {
            status: if self.connected {
                "active".to_string()
            } else {
                "waiting".to_string()
            },
            started_at: self.started_at_ms,
            elapsed_ms,
            dungeons_completed: self.dungeons_completed,
            estimated_silver: self.estimated_silver,
            total_fame: self.fame_half_units / FAME_UNITS,
            fame_per_hour: (elapsed_ms >= 60_000)
                .then(|| rate(self.fame_half_units, 3_600_000 / FAME_UNITS, elapsed_ms)),
            damage_dealt: self.damage_dealt,
            healing_done: self.healing_done,
            dps: rate(self.damage_dealt, 1000, elapsed_ms),
            chests: self.chests,
            loot_bags: self.loot_bags,
            highlighted_loot: self.highlighted_loot.clone(),
            recent_pickups: self.recent_pickups.iter().cloned().collect(),
            zone_name: self.current_zone_name.clone(),
            detected_player_name: self.local_player_name.clone(),
        }
    }

    pub fn is_in_party(&self) -> bool {
        self.inferred_in_party || self.party_members.len() >= 2
    }

    pub fn build_combat_loot_update(&self, now_ms: i64) -> CombatLootLiveUpdate {
        if !self.is_in_party() {
            return CombatLootLiveUpdate {
                connected: self.connected,
                in_party: false,
                party_member_count: 0,
                party_total_loot_silver: 0,
                zone_name: self.current_zone_name.clone(),
                party_members: Vec::new(),
                party_loot_feed: Vec::new(),
                updated_at_ms: now_ms,
            };
        }

        let mut roster: Vec<_> = self.party_members.values().collect();
        roster.sort_by_key(|m| m.order);
        let members: Vec<_> = roster
            .into_iter()
            .map(|m| {
                let estimated_silver = m.looted_items.iter().fold(0_i64, |acc, it| {
                    acc.saturating_add(it.quantity.saturating_mul(it.estimated_unit_value))
                });
                LiveCombatPlayer {
                    player_id: m.guid.map(|id| uuid::Uuid::from_bytes_le(id).to_string()),
                    is_leader: m.is_leader,
                    player_name: m.player_name.clone(),
                    weapon_id: m.weapon_id.clone(),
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
            in_party: !members.is_empty(),
            party_member_count: members.len(),
            party_total_loot_silver,
            zone_name: self.current_zone_name.clone(),
            party_members: members,
            party_loot_feed: self.party_loot_feed.iter().cloned().collect(),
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
        if !self.connected {
            self.connected = true;
            flags.session_changed = true;
            flags.combat_loot_changed = true;
        }
        if self.started_at_ms.is_none() {
            self.started_at_ms = Some(now_ms);
            flags.session_changed = true;
        }
        self.last_activity_ms = Some(now_ms);
        self.record_active_tick(now_ms);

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
                // Operation 231 is PartyMakeLeader. Only event 231 means disband.
                if self.opcodes.party_updates.leave_ops.contains(albion_code) {
                    self.handle_party_disbanded(&mut flags);
                }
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
                if self.opcodes.update_fame.event_codes.contains(albion_code) {
                    self.handle_update_fame(parameters, &mut flags);
                }
                if self.opcodes.health_update.event_codes.contains(albion_code) {
                    self.handle_health_update(parameters, &mut flags);
                }
                if self
                    .opcodes
                    .health_update
                    .batch_event_codes
                    .contains(albion_code)
                {
                    self.handle_health_updates_batch(parameters, &mut flags);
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
                    if let Some(gross) = first_i64(parameters, &cfg.amount_keys) {
                        let actor = first_i64(parameters, &cfg.object_id_keys);
                        // Preserve the anonymous mid-session ground-silver feed only
                        // when neither a local identity nor a known foreign actor exists.
                        if actor.is_some_and(|id| {
                            self.actor_by_id(id) == Some(Actor::Local)
                                || (self.local_object_id.is_none()
                                    && self.local_player_name.is_none()
                                    && self.fallback_player_hint.is_none()
                                    && !self.entity_names.contains_key(&id))
                        }) {
                            let net = cfg.tax_keys.iter().fold(gross, |amount, key| {
                                let tax = first_i64(parameters, &[*key]).unwrap_or(0).max(0);
                                amount.saturating_sub(tax)
                            });
                            self.record_silver(net, true, now_ms, &mut flags);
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
                    self.handle_party_silver_gained(&mut flags);
                }
                if self
                    .opcodes
                    .party_updates
                    .loot_setting_events
                    .contains(albion_code)
                    || self
                        .opcodes
                        .party_updates
                        .player_updated_events
                        .contains(albion_code)
                {
                    self.handle_party_member_updated(parameters, &mut flags);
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
                    self.pending_farming.dungeons_completed =
                        self.pending_farming.dungeons_completed.saturating_add(1);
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
        let key = name.to_ascii_lowercase();
        (self.is_in_party() && self.party_members.contains_key(&key)).then_some(Actor::Party(key))
    }

    fn actor_by_id(&self, id: i64) -> Option<Actor> {
        if id <= 0 {
            return None;
        }
        if self.local_object_id == Some(id) {
            return Some(Actor::Local);
        }
        let name = self.entity_names.get(&id)?;
        match self.actor_by_name(name) {
            Some(Actor::Local) if self.local_object_id.is_some() => None,
            actor => actor,
        }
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
        if let Some(indices) = first_i32_list(params, keys) {
            if let Some(&first_idx) = indices.first() {
                if first_idx > 0 {
                    return catalog.resolve_by_numeric_id(first_idx);
                }
            }
        }
        if let Some(names) = first_string_list(params, keys) {
            if let Some(first) = names.first() {
                let clean = first.trim();
                if !clean.is_empty() {
                    return Some(clean.to_ascii_uppercase());
                }
            }
        }
        None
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
        let weapon = self.extract_main_hand_weapon(params, &cfg.equipment_keys, catalog);

        if let Some(name) = player_name.as_deref() {
            if self
                .local_player_name
                .as_deref()
                .is_some_and(|prev| !prev.eq_ignore_ascii_case(name))
            {
                self.handle_party_disbanded(flags);
            }
        }
        let cfg = &self.opcodes.join_response;
        self.entity_names.clear();
        self.inventory_guid = first_guid(params, &cfg.inventory_guid_keys);
        self.pending_batch = None;
        self.attached_loot = None;
        self.local_object_id = obj_id.filter(|&id| id > 0);
        if let Some(id) = self.local_object_id {
            if let Some(ref name) = player_name {
                self.entity_names.insert(id, name.clone());
            }
        }
        if let Some(name) = player_name {
            let key = name.to_ascii_lowercase();
            if let Some(w) = weapon {
                self.entity_weapons.insert(key.clone(), w.clone());
                if let Some(member) = self.party_members.get_mut(&key) {
                    member.weapon_id = Some(w);
                    flags.combat_loot_changed = true;
                }
            }
            let changed = self
                .local_player_name
                .as_deref()
                .is_none_or(|prev| !prev.eq_ignore_ascii_case(&name));
            self.local_player_name = Some(name.clone());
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
        if cluster_id.is_some() || cluster_name.is_some() || cluster_type.is_some() {
            self.apply_zone_transition(
                cluster_id,
                cluster_name,
                cluster_type,
                true,
                catalog,
                flags,
            );
        }
    }

    fn handle_cluster_change(
        &mut self,
        params: &crate::capture::photon::ParameterMap,
        catalog: &ItemCatalog,
        flags: &mut TrackerUpdateFlags,
    ) {
        self.local_object_id = None;
        self.entity_names.clear();
        self.inventory_guid = None;
        self.pending_batch = None;
        self.attached_loot = None;
        let cfg = &self.opcodes.change_cluster;
        let cluster_id = first_cluster_token(params, &cfg.cluster_id_keys);
        let cluster_name = first_str(params, &cfg.cluster_name_keys).map(ToOwned::to_owned);
        let cluster_type = first_cluster_token(params, &cfg.cluster_type_keys);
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
            self.pending_farming.dungeons_completed = self
                .pending_farming
                .dungeons_completed
                .saturating_add(1);
            self.dungeon_chest_opened_in_zone = false;
            flags.session_changed = true;
        }

        let is_dungeon = self.opcodes.is_dungeon_cluster(
            cluster_id.as_deref(),
            cluster_name.as_deref(),
            cluster_type.as_deref(),
        );
        self.in_dungeon = is_dungeon;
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
            // Reset transient zone containers/chests; preserve party roster & session counters.
            self.known_chests.clear();
            self.known_bags.clear();
            self.verified_loot_items.clear();
            self.own_corpse_item_ids.clear();
            self.spawned_items.clear();
            self.last_opened_chest = None;
            self.last_opened_bag_ms = None;
            if self.entity_weapons.len() > 512 {
                let local_key = self
                    .local_player_name
                    .as_deref()
                    .map(str::to_ascii_lowercase);
                let party_keys = &self.party_members;
                self.entity_weapons.retain(|key, _| {
                    local_key.as_deref() == Some(key.as_str()) || party_keys.contains_key(key)
                });
            }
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
        let obj_id_opt = first_i64(params, &cfg.object_id_keys).filter(|&id| id > 0);
        if let Some(obj_id) = obj_id_opt {
            if self.local_object_id == Some(obj_id) {
                if self.local_player_name.is_none() {
                    // A Join can supply only an ID. Bind its matching character, never
                    // the first arbitrary NewCharacter seen on the map.
                    self.local_player_name = Some(name.clone());
                    self.reconcile_verified_local_player_in_party(&name, flags);
                    flags.detected_player_changed = true;
                    flags.session_changed = true;
                } else if !self.is_local_name(&name) {
                    self.local_object_id = None;
                }
            }
            if self.entity_names.len() >= MAX_ENTITY_NAMES
                && !self.entity_names.contains_key(&obj_id)
            {
                let local_id = self.local_object_id;
                let party_keys = &self.party_members;
                self.entity_names.retain(|id, nm| {
                    local_id == Some(*id) || party_keys.contains_key(&nm.to_ascii_lowercase())
                });
            }
            self.entity_names.insert(obj_id, name.clone());
        }
        let cfg = &self.opcodes.new_character;
        if let Some(weapon) = self.extract_main_hand_weapon(params, &cfg.equipment_keys, catalog) {
            let key = name.to_ascii_lowercase();
            if self.entity_weapons.len() >= MAX_ENTITY_WEAPONS
                && !self.entity_weapons.contains_key(&key)
            {
                let party_keys = &self.party_members;
                self.entity_weapons
                    .retain(|k, _| party_keys.contains_key(k));
            }
            self.entity_weapons.insert(key.clone(), weapon.clone());
            if let Some(member) = self.party_members.get_mut(&key) {
                if member.weapon_id.as_deref() != Some(weapon.as_str()) {
                    member.weapon_id = Some(weapon);
                    flags.combat_loot_changed = true;
                }
            }
        }
    }

    fn handle_update_fame(&mut self, params: &ParameterMap, flags: &mut TrackerUpdateFlags) {
        let cfg = &self.opcodes.update_fame;
        // UpdateFame[1] is lifetime fame. [2] already includes zone bonuses.
        let base = first_i64(params, &[cfg.base_key]).unwrap_or_default();
        if base <= 0 {
            return;
        }
        if let Some(id) = first_i64(params, &[cfg.object_id_key]).filter(|id| *id > 0) {
            if self.local_object_id.is_some_and(|local| local != id) {
                return;
            }
            // This personal notification can arrive before Join on mid-zone startup.
            self.local_object_id = Some(id);
        }
        let premium = first_bool(params, &[cfg.premium_key]).unwrap_or(false);
        let satchel = first_i64(params, &[cfg.satchel_key])
            .unwrap_or_default()
            .max(0);
        let gain = base
            .saturating_mul(if premium { 3 } else { 2 })
            .saturating_add(satchel.saturating_mul(2));
        self.fame_half_units = self.fame_half_units.saturating_add(gain);
        flags.session_changed = true;
    }

    fn apply_health_delta(
        &mut self,
        target_id: Option<i64>,
        causer_id: i64,
        delta: f64,
        flags: &mut TrackerUpdateFlags,
    ) {
        if !delta.is_finite() || delta.abs() < 0.5 {
            return;
        }
        let Some(actor) = self.actor_by_id(causer_id) else {
            return;
        };
        if delta < 0.0 && target_id == Some(causer_id) {
            return;
        }
        let amount = delta.abs().round() as i64;
        if actor == Actor::Local {
            let total = if delta < 0.0 {
                &mut self.damage_dealt
            } else {
                &mut self.healing_done
            };
            *total = total.saturating_add(amount);
            flags.session_changed = true;
        }
        if let Some(member) = self.party_actor(actor) {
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
        let Some(causer_id) = first_i64(params, &cfg.causer_id_keys) else {
            return;
        };
        self.apply_health_delta(target_id, causer_id, delta, flags);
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
        if deltas.is_empty() {
            return;
        }
        let target_list = first_i64_list(params, &cfg.target_id_keys);
        let single_target = first_i64(params, &cfg.target_id_keys);
        let causer_list = first_i64_list(params, &cfg.causer_id_keys);
        let single_causer = first_i64(params, &cfg.causer_id_keys);

        for (idx, delta) in deltas.into_iter().enumerate() {
            let causer_id = causer_list
                .as_ref()
                .and_then(|list| list.get(idx).copied())
                .or(single_causer);
            let Some(causer_id) = causer_id else {
                continue;
            };
            let target_id = target_list
                .as_ref()
                .and_then(|list| list.get(idx).copied())
                .or(single_target);
            self.apply_health_delta(target_id, causer_id, delta, flags);
        }
    }

    fn party_actor(&mut self, actor: Actor) -> Option<&mut PartyMemberState> {
        if !self.is_in_party() {
            return None;
        }
        match actor {
            Actor::Local => Some(self.ensure_local_party_member()),
            Actor::Party(key) => self.party_members.get_mut(&key),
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
        let Some((verified_source, chest_rarity)) = self.verified_loot_items.remove(&item_obj_id)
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
                        source: verified_source,
                    });
                }
            }
        }

        if let Some(mut item) = resolved {
            item.source = verified_source;
            self.record_inventory_item(item, chest_rarity, now_ms, catalog, db, flags);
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
                let Some((verified_source, verified_rarity)) = self.verified_loot_items.remove(&id)
                else {
                    continue;
                };
                if let Some(bag) = &mut self.attached_loot {
                    bag.slots.remove(&id);
                }
                if let Some(mut item) = self.spawned_items.remove(&id) {
                    // NewEquipmentItem may be reissued between the two states.
                    item.source = verified_source;
                    let rarity = verified_rarity.or(batch.chest_rarity);
                    self.record_inventory_item(item, rarity, now_ms, catalog, db, flags);
                }
            }
        }
    }

    fn record_inventory_item(
        &mut self,
        item: SpawnedItem,
        chest_rarity: Option<ChestRarity>,
        now_ms: i64,
        catalog: &ItemCatalog,
        db: &Database,
        flags: &mut TrackerUpdateFlags,
    ) {
        let resolved_rarity = if item.source == LootSource::Chest {
            chest_rarity.or_else(|| {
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
        let Some(actor) =
            first_i64(params, &cfg.harvester_id_keys).and_then(|id| self.actor_by_id(id))
        else {
            return;
        };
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
            .saturating_add(premium_qty)
            .max(1);

        self.record_item_acquisition(
            false,
            actor,
            &item_id,
            total_qty,
            1,
            LootSource::Pickup,
            None,
            None,
            now_ms,
            catalog,
            db,
            flags,
        );
    }

    fn record_silver(&mut self, raw: i64, take: bool, now_ms: i64, flags: &mut TrackerUpdateFlags) {
        if raw <= 0 {
            return;
        }
        // Pair TakeSilver with its optional loot notification one-to-one. Equal
        // consecutive piles from the same feed must still count separately.
        self.recent_silver
            .retain(|(ts, _, _)| now_ms.saturating_sub(*ts) <= DEDUPE_WINDOW_MS);
        if let Some(i) = self
            .recent_silver
            .iter()
            .position(|&(_, value, origin)| value == raw && take != origin)
        {
            self.recent_silver.remove(i);
            return;
        }
        self.recent_silver.push_back((now_ms, raw, take));
        // Albion FixPoint is in ten-thousandths. Carry fractions between pickups.
        let total = raw.saturating_add(self.silver_fraction);
        self.silver_fraction = total % FIX_POINT;
        let silver = total / FIX_POINT;
        self.estimated_silver = self.estimated_silver.saturating_add(silver);
        self.pending_farming.estimated_silver =
            self.pending_farming.estimated_silver.saturating_add(silver);
        flags.session_changed = true;
        flags.loot_changed = true;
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
        let actor = match first_str(params, &cfg.looter_name_keys) {
            Some(name) => self.actor_by_name(name),
            None => first_i64(params, &cfg.looter_id_keys).and_then(|id| self.actor_by_id(id)),
        };
        let Some(actor) = actor else { return };
        let looted_from = first_str(params, &cfg.looted_from_keys).unwrap_or("");
        // Recovering items or silver from the local player's own corpse after death
        // must never inflate session profit, bag counts, or silver/hour.
        if actor == Actor::Local && self.is_own_corpse_source(looted_from) {
            return;
        }
        if is_silver {
            if actor == Actor::Local {
                let raw = first_i64(params, &cfg.quantity_keys).unwrap_or(0);
                self.record_silver(raw, false, now_ms, flags);
            }
            return;
        }

        let quantity = first_i64(params, &cfg.quantity_keys).unwrap_or(1).max(1);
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
                if self.own_corpse_item_ids.len() + ids.len() > MAX_OWN_CORPSE_ITEMS {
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
            self.last_opened_bag_ms = Some(now_ms);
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
            if self.verified_loot_items.len() + positive_ids.len() > MAX_VERIFIED_LOOT_ITEMS {
                self.verified_loot_items.clear();
            }
            for item_obj_id in positive_ids {
                if self.own_corpse_item_ids.contains(&item_obj_id) {
                    continue;
                }
                self.verified_loot_items
                    .insert(item_obj_id, (src, chest_rarity));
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
        self.chests.increment(rarity);
        self.pending_farming.chests.increment(rarity);
        self.last_opened_chest = Some((rarity, now_ms));
        if self.in_dungeon {
            self.dungeon_chest_opened_in_zone = true;
        }
        flags.session_changed = true;
    }

    fn matches_party(&self, params: &ParameterMap, key: u8) -> bool {
        self.party_id
            .zip(first_i64(params, &[key]))
            .is_none_or(|(current, incoming)| current == incoming)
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
        let leader = first_guid(params, &[3]);
        let leader_name = first_str(params, &cfg.leader_name_keys);
        let party_id = first_i64(params, &[0]);
        let mut previous = std::mem::take(&mut self.party_members);
        if self
            .party_id
            .zip(party_id)
            .is_some_and(|(old, new)| old != new)
        {
            previous.clear();
        }
        self.party_id = party_id;
        let mut seen = HashSet::new();
        for (index, name) in names.iter().enumerate() {
            let name = name.trim();
            let id = ids.and_then(|list| party_guid_at(list, index));
            if name.is_empty()
                || (ids.is_some() && id.is_none())
                || id.is_some_and(|id| id == [0; 16] || !seen.insert(id))
            {
                continue;
            }
            let key = name.to_ascii_lowercase();
            if self.party_members.contains_key(&key) {
                continue;
            }
            let mut member = previous
                .remove(&key)
                .filter(|m| m.guid.zip(id).is_none_or(|(a, b)| a == b))
                .unwrap_or_else(|| {
                    PartyMemberState::new(
                        name,
                        self.entity_weapons.get(&key).cloned(),
                        self.party_members.len(),
                    )
                });
            member.order = self.party_members.len();
            member.guid = id.or(member.guid);
            if leader.is_some() || leader_name.is_some() {
                member.is_leader = leader.is_some_and(|l| Some(l) == member.guid)
                    || leader_name.is_some_and(|l| l.eq_ignore_ascii_case(name));
            }
            self.party_members.insert(key, member);
        }
        self.has_authoritative_party_roster = self.party_members.len() >= 2;
        self.inferred_in_party = self.party_members.len() >= 2;
        self.local_party_placeholder_key = None;
        if self.inferred_in_party {
            if let Some(verified_local) = self.local_player_name.clone() {
                self.ensure_party_member(&verified_local);
            }
        } else {
            self.party_loot_feed.clear();
        }
        flags.combat_loot_changed = true;
    }

    fn handle_party_player_joined(
        &mut self,
        params: &ParameterMap,
        flags: &mut TrackerUpdateFlags,
    ) {
        let cfg = &self.opcodes.party_player_joined;
        let Some(name) = first_str(params, &cfg.player_name_keys) else {
            return;
        };
        let id = first_guid(params, &cfg.player_id_keys);
        if id.is_some_and(|id| {
            id == [0; 16] || self.party_members.values().any(|m| m.guid == Some(id))
        }) {
            return;
        }
        if !self.is_in_party() {
            self.inferred_in_party = true;
            if self.party_id.is_none() {
                self.party_id = first_i64(params, &[0]);
            }
            self.ensure_local_party_member();
        }
        let member = self.ensure_party_member(name);
        member.guid = id.or(member.guid);
        flags.combat_loot_changed = true;
    }

    fn party_member_key(
        &self,
        params: &ParameterMap,
        id_keys: &[u8],
        name_keys: &[u8],
    ) -> Option<String> {
        if let Some(id) = first_guid(params, id_keys) {
            return self
                .party_members
                .iter()
                .find(|(_, m)| m.guid == Some(id))
                .map(|(key, _)| key.clone());
        }
        first_str(params, name_keys)
            .map(str::to_ascii_lowercase)
            .filter(|key| self.party_members.contains_key(key))
    }

    fn handle_party_player_left(&mut self, params: &ParameterMap, flags: &mut TrackerUpdateFlags) {
        let cfg = &self.opcodes.party_player_left;
        if let Some(key) = self.party_member_key(params, &cfg.player_id_keys, &cfg.player_name_keys)
        {
            let Some(left) = self.party_members.remove(&key) else {
                return;
            };
            for member in self.party_members.values_mut() {
                if member.order > left.order {
                    member.order -= 1;
                }
            }
            if self.is_local_name(&key)
                || key == LOCAL_PARTY_PLACEHOLDER_KEY
                || self.party_members.len() < 2
            {
                self.handle_party_disbanded(flags);
            }
            flags.combat_loot_changed = true;
        }
    }

    fn handle_party_leader(&mut self, params: &ParameterMap, flags: &mut TrackerUpdateFlags) {
        if let Some(leader) = self.party_member_key(params, &[1, 0], &[2, 1, 0]) {
            for (key, member) in &mut self.party_members {
                member.is_leader = *key == leader;
            }
            flags.combat_loot_changed = true;
            return;
        }

        // Mid-party startup: PartyLeaderChanged (235) or PartyMakeLeader (Op 231) only fires
        // inside an active party. Infer membership safely without admitting solo bystanders.
        let leader_guid = first_guid(params, &[1, 0]).filter(|&g| g != [0; 16]);
        let leader_name = first_str(params, &[2, 1]).filter(|s| is_plausible_character_name(s));
        if leader_guid.is_none() && leader_name.is_none() {
            return;
        }
        if !self.is_in_party() {
            self.inferred_in_party = true;
            if self.party_id.is_none() && params.get(&0).and_then(guid).is_none() {
                self.party_id = first_i64(params, &[0]);
            }
            self.ensure_local_party_member();
        }
        if let Some(name) = leader_name {
            let leader_key = name.trim().to_ascii_lowercase();
            let member = self.ensure_party_member(name.trim());
            member.guid = leader_guid.or(member.guid);
            for (key, m) in &mut self.party_members {
                m.is_leader = *key == leader_key;
            }
        }
        flags.combat_loot_changed = true;
    }

    fn handle_party_order(&mut self, params: &ParameterMap, flags: &mut TrackerUpdateFlags) {
        let Some(list) = params.get(&1) else { return };
        let count = self.party_members.len();

        // Mid-party startup: PartyChangedOrder (233) carries the packed GUID list of every
        // member in the active party (plus optional member names).
        if !self.is_in_party() {
            let mut guids = Vec::new();
            let mut seen = HashSet::new();
            for idx in 0..200 {
                let Some(g) = party_guid_at(list, idx) else {
                    break;
                };
                if g != [0; 16] && seen.insert(g) {
                    guids.push(g);
                }
            }
            if guids.len() >= 2 {
                self.inferred_in_party = true;
                if self.party_id.is_none() {
                    self.party_id = first_i64(params, &[0]);
                }
                self.ensure_local_party_member();
                if let Some(names) = first_string_list(params, &[2, 9, 5]) {
                    for (idx, raw_name) in names.iter().enumerate() {
                        let clean = raw_name.trim();
                        if !is_plausible_character_name(clean) {
                            continue;
                        }
                        let g = guids.get(idx).copied();
                        let member = self.ensure_party_member(clean);
                        member.guid = g.or(member.guid);
                    }
                }
                flags.combat_loot_changed = true;
            }
            return;
        }

        // An order change on a known roster is never evidence of a join or leave.
        // Only accept a complete permutation of the current membership.
        if party_guid_at(list, count).is_some() {
            return;
        }
        let order: HashMap<_, _> = (0..count)
            .filter_map(|i| party_guid_at(list, i).map(|id| (id, i)))
            .collect();
        if count > 1
            && order.len() == count
            && self
                .party_members
                .values()
                .all(|m| m.guid.is_some_and(|id| order.contains_key(&id)))
        {
            for member in self.party_members.values_mut() {
                if let Some(index) = member.guid.and_then(|id| order.get(&id)) {
                    member.order = *index;
                }
            }
            flags.combat_loot_changed = true;
        }
    }

    fn handle_party_silver_gained(&mut self, flags: &mut TrackerUpdateFlags) {
        // Event 237 (PartySilverGained) only arrives when the local player is in an active party.
        if !self.is_in_party() {
            self.inferred_in_party = true;
            self.ensure_local_party_member();
            flags.combat_loot_changed = true;
        }
    }

    fn handle_party_member_updated(
        &mut self,
        params: &ParameterMap,
        flags: &mut TrackerUpdateFlags,
    ) {
        // Events 236 (PartyLootSettingChangedPlayer) and 238 (PartyPlayerUpdated) only fire
        // for confirmed party members, never for random solo bystanders.
        let mut changed = false;
        if !self.is_in_party() {
            self.inferred_in_party = true;
            self.ensure_local_party_member();
            changed = true;
        }
        let member_guid = first_guid(params, &[1, 0]).filter(|&g| g != [0; 16]);
        if let Some(name) = first_str(params, &[2, 1]).filter(|s| is_plausible_character_name(s)) {
            let clean = name.trim();
            let key = clean.to_ascii_lowercase();
            let already = self.party_members.contains_key(&key);
            let member = self.ensure_party_member(clean);
            if member_guid.is_some() && member.guid != member_guid {
                member.guid = member_guid;
                changed = true;
            }
            changed |= !already;
        }
        if changed {
            flags.combat_loot_changed = true;
        }
    }

    fn handle_party_disbanded(&mut self, flags: &mut TrackerUpdateFlags) {
        self.party_id = None;
        self.inferred_in_party = false;
        self.has_authoritative_party_roster = false;
        self.local_party_placeholder_key = None;
        flags.combat_loot_changed |=
            !self.party_members.is_empty() || !self.party_loot_feed.is_empty();
        self.party_members.clear();
        self.party_loot_feed.clear();
    }

    fn ensure_party_member(&mut self, player_name: &str) -> &mut PartyMemberState {
        let key = player_name.trim().to_ascii_lowercase();
        self.ensure_party_member_with_key(&key, player_name.trim())
    }

    fn ensure_party_member_with_key(
        &mut self,
        key: &str,
        display_name: &str,
    ) -> &mut PartyMemberState {
        let order = self.party_members.len();
        let weapon_id = self.entity_weapons.get(key).cloned();
        self.party_members
            .entry(key.to_owned())
            .or_insert_with(|| PartyMemberState::new(display_name, weapon_id, order))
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
                    || self.party_members.contains_key(&hint_key)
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

    fn ensure_local_party_member(&mut self) -> &mut PartyMemberState {
        let (key, display_name, is_verified) = self.local_party_key_and_name();
        if !is_verified && !self.party_members.contains_key(&key) {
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
                if let Some(placeholder) = self.party_members.remove(&placeholder_key) {
                    for m in self.party_members.values_mut() {
                        if m.order > placeholder.order {
                            m.order -= 1;
                        }
                    }
                    if self.is_in_party() {
                        let target = self.ensure_party_member_with_key(&real_key, clean_name);
                        target.damage = target.damage.saturating_add(placeholder.damage);
                        target.healing = target.healing.saturating_add(placeholder.healing);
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

        if self.is_in_party() && !self.party_members.contains_key(&real_key) {
            self.ensure_party_member_with_key(&real_key, clean_name);
            flags.combat_loot_changed = true;
        }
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
        let farming = &mut self.pending_farming;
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

    pub(super) fn due_prices(&mut self, now_ms: i64) -> Vec<(String, u8)> {
        if !self.connected {
            return Vec::new();
        }
        // Coalesce up to 32 distinct item IDs (matching MAX_CATALOG_SLICE_ITEMS) so an entire
        // 14-player World Boss pull resolves in a single batched AODP request.
        let mut selected_ids: HashSet<String> = HashSet::new();
        let mut due_keys = Vec::new();
        for (key, pending) in &mut self.pending_prices {
            if pending.retry_at_ms > now_ms {
                continue;
            }
            if !selected_ids.contains(&key.0) && selected_ids.len() >= 32 {
                continue;
            }
            selected_ids.insert(key.0.clone());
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
        let mut resolved_map: HashMap<String, (String, String, String, u8, u8)> = HashMap::new();
        let collect_candidate =
            |raw_id: &str,
             map: &mut HashMap<String, (String, String, String, u8, u8)>| {
                if map.contains_key(raw_id) {
                    return;
                }
                let Some(idx_str) = raw_id.strip_prefix("ITEM_") else {
                    return;
                };
                let Ok(idx) = idx_str.parse::<i32>() else {
                    return;
                };
                let Some(unique_name) = catalog.resolve_by_numeric_id(idx) else {
                    return;
                };
                let clean = sanitize_market_item_id(&unique_name);
                if clean.is_empty() || clean.starts_with("ITEM_") {
                    return;
                }
                let (name_en, name_es) = catalog.resolve_display_names(&clean);
                let tier = parse_tier_from_item_id(&clean);
                let ench = parse_enchantment_from_item_id(&clean);
                map.insert(raw_id.to_string(), (clean, name_en, name_es, tier, ench));
            };

        for item in &self.recent_pickups {
            collect_candidate(&item.item_id, &mut resolved_map);
        }
        for item in &self.highlighted_loot {
            collect_candidate(&item.item_id, &mut resolved_map);
        }
        for member in self.party_members.values() {
            for item in &member.looted_items {
                collect_candidate(&item.item_id, &mut resolved_map);
            }
        }
        for entry in &self.party_loot_feed {
            collect_candidate(&entry.item_id, &mut resolved_map);
        }

        if resolved_map.is_empty() {
            return false;
        }

        for item in &mut self.recent_pickups {
            if let Some((clean, en, es, _, _)) = resolved_map.get(&item.item_id) {
                let norm_q = normalize_loot_quality(clean, item.quality);
                item.item_id = clean.clone();
                item.name_en = en.clone();
                item.name_es = es.clone();
                item.quality = norm_q;
                let price_key = (clean.clone(), norm_q);
                let unit = db.estimate_item_silver(self.server, clean, norm_q);
                if unit > 0 {
                    let gained = unit.saturating_mul(item.quantity);
                    item.estimated_silver = gained;
                    self.session_unit_prices.insert(price_key.clone(), (unit, now_ms));
                    *self.session_priced_quantities.entry(price_key).or_insert(0) += item.quantity;
                    self.estimated_silver = self.estimated_silver.saturating_add(gained);
                    self.pending_farming.estimated_silver =
                        self.pending_farming.estimated_silver.saturating_add(gained);
                } else if is_aodp_priceable_item_id(clean) {
                    let pending = self.pending_prices.entry(price_key).or_default();
                    pending.largest_stack = pending.largest_stack.max(item.quantity);
                    pending.local_stacks.push(item.clone());
                }
            }
        }

        for item in &mut self.highlighted_loot {
            if let Some((clean, en, es, _, _)) = resolved_map.get(&item.item_id) {
                let norm_q = normalize_loot_quality(clean, item.quality);
                item.item_id = clean.clone();
                item.name_en = en.clone();
                item.name_es = es.clone();
                item.quality = norm_q;
                let unit = db.estimate_item_silver(self.server, clean, norm_q);
                if unit > 0 {
                    item.estimated_silver = unit.saturating_mul(item.quantity);
                }
            }
        }
        self.rank_highlights();

        for member in self.party_members.values_mut() {
            for item in &mut member.looted_items {
                if let Some((clean, en, es, _, ench)) = resolved_map.get(&item.item_id) {
                    let norm_q = normalize_loot_quality(clean, item.quality);
                    item.item_id = clean.clone();
                    item.name_en = en.clone();
                    item.name_es = es.clone();
                    item.enchantment = *ench;
                    item.quality = norm_q;
                    let unit = db.estimate_item_silver(self.server, clean, norm_q);
                    if unit > 0 {
                        item.estimated_unit_value = unit;
                    } else if is_aodp_priceable_item_id(clean) {
                        self.pending_prices
                            .entry((clean.clone(), norm_q))
                            .or_default();
                    }
                }
            }
        }

        for entry in &mut self.party_loot_feed {
            if let Some((clean, en, es, tier, ench)) = resolved_map.get(&entry.item_id) {
                let norm_q = normalize_loot_quality(clean, entry.quality);
                entry.item_id = clean.clone();
                entry.item_name = es.clone();
                entry.name_en = en.clone();
                entry.name_es = es.clone();
                entry.tier = *tier;
                entry.enchantment = *ench;
                entry.quality = norm_q;
                let unit = db.estimate_item_silver(self.server, clean, norm_q);
                if unit > 0 {
                    entry.unit_price = unit;
                    entry.total_price = unit.saturating_mul(entry.quantity);
                }
            }
        }

        true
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
        let key = (id.to_owned(), quality);
        let priced_qty = self
            .session_priced_quantities
            .get(&key)
            .copied()
            .unwrap_or(0);
        if priced_qty > 0 {
            let delta = (new_unit - prev_unit).saturating_mul(priced_qty);
            self.estimated_silver = self.estimated_silver.saturating_add(delta).max(0);
            self.pending_farming.estimated_silver = self
                .pending_farming
                .estimated_silver
                .saturating_add(delta)
                .max(0);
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
        for member in self.party_members.values_mut() {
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
            *self
                .session_priced_quantities
                .entry((id.clone(), quality))
                .or_insert(0) += stack.quantity;
            self.credit_loot(&stack, unit.saturating_mul(pending.largest_stack));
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
        for member in self.party_members.values_mut() {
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
        now_ms: i64,
        catalog: &ItemCatalog,
        db: &Database,
        flags: &mut TrackerUpdateFlags,
    ) {
        let clean_item_id = sanitize_market_item_id(item_id);
        if clean_item_id.is_empty() || quantity <= 0 {
            return;
        }
        let player_key = match &actor {
            Actor::Local => self.effective_local_player_name().to_ascii_lowercase(),
            Actor::Party(key) => key.clone(),
        };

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
                && k.quantity == quantity
        }) {
            self.recent_dedupe.remove(i);
            return;
        }
        flags.loot_changed = true;
        self.recent_dedupe.push_back(RecentDedupeKey {
            inventory,
            ts_ms: now_ms,
            player_key,
            item_id: clean_item_id.clone(),
            quantity,
        });

        // Increment Bolsas de botín once per distinct mob/player bag pickup via Event 278
        // (deduplicated against recent AttachItemContainer openings and rapid multi-item clicks).
        if actor == Actor::Local {
            if let Some(bag_key) = pending_bag_key {
                let attached_bag_active = self
                    .last_opened_bag_ms
                    .is_some_and(|ts| now_ms.saturating_sub(ts) <= BAG_LOOT_CONTEXT_MS);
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
        let normalized_quality = normalize_loot_quality(&clean_item_id, quality);
        let price_key = (clean_item_id.clone(), normalized_quality);
        let unit_silver = if let Some(cached_unit) =
            self.lookup_session_unit_price(&price_key, now_ms)
        {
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
        } else if is_aodp_priceable_item_id(&clean_item_id) {
            self.pending_prices.entry(price_key.clone()).or_default();
        }

        if actor == Actor::Local {
            self.pending_farming.items_looted =
                self.pending_farming.items_looted.saturating_add(quantity);
            if source == LootSource::Bag {
                self.loot_bags.items_count =
                    self.loot_bags.items_count.saturating_add(quantity as u64);
            }
            match classify_artifact_relic(&clean_item_id) {
                Some(ArtifactRelicKind::Rune) => {
                    self.loot_bags.runes = self.loot_bags.runes.saturating_add(quantity as u64);
                }
                Some(ArtifactRelicKind::Soul) => {
                    self.loot_bags.souls = self.loot_bags.souls.saturating_add(quantity as u64);
                }
                Some(ArtifactRelicKind::Relic) => {
                    self.loot_bags.relics = self.loot_bags.relics.saturating_add(quantity as u64);
                }
                None => {}
            }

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
                *self
                    .session_priced_quantities
                    .entry(price_key.clone())
                    .or_insert(0) += quantity;
                self.credit_loot(&entry, total_silver);
            } else if let Some(pending) = self.pending_prices.get_mut(&price_key) {
                pending.largest_stack = pending.largest_stack.max(quantity);
                if let Some(stack) = pending
                    .local_stacks
                    .iter_mut()
                    .find(|it| it.source == source)
                {
                    stack.quantity = stack.quantity.saturating_add(quantity);
                    stack.picked_at_ms = now_ms;
                } else {
                    pending.local_stacks.push(entry.clone());
                }
            }

            // Always push to recent_pickups (newest first) so even a T1 rough stone shows up immediately!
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

        // Update CombatLoot player row (merges same item_id + quality for clean display)
        // AND push to structured party_loot_feed for both local and teammate drops.
        let ts_utc = DateTime::<Utc>::from_timestamp_millis(now_ms)
            .unwrap_or_else(Utc::now)
            .to_rfc3339();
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
                if unit_silver > 0 {
                    existing.estimated_unit_value = unit_silver;
                }
                existing.timestamp_utc = ts_utc.clone();
            } else {
                if member.looted_items.len() >= MAX_PARTY_MEMBER_LOOT_ITEMS {
                    member.looted_items.remove(0);
                }
                member.looted_items.push(LiveLootedItem {
                    item_id: clean_item_id.clone(),
                    name_es: name_es.clone(),
                    name_en: name_en.clone(),
                    enchantment,
                    quality: normalized_quality,
                    quantity,
                    estimated_unit_value: unit_silver,
                    timestamp_utc: ts_utc.clone(),
                });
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
        while self.party_loot_feed.len() > MAX_PARTY_LOOT_FEED {
            self.party_loot_feed.pop_back();
        }
        flags.combat_loot_changed = true;
    }
}

fn normalize_loot_quality(item_id: &str, raw_quality: u8) -> u8 {
    if item_supports_quality(item_id) {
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
    if trash_display_names(clean_item_id).is_some() {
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
    let has_token = |token: &str| base.split('_').any(|part| part == token);
    if has_token("RUNE") {
        Some(ArtifactRelicKind::Rune)
    } else if has_token("SOUL") {
        Some(ArtifactRelicKind::Soul)
    } else if has_token("RELIC") {
        Some(ArtifactRelicKind::Relic)
    } else {
        None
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

/// Formats a single decoded Photon message for the opt-in `pandora_events_debug.log` file.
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
            if ignored_event_codes.contains(albion_code) {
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
