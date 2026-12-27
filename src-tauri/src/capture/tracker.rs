use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::api::catalog::{
    is_tradable_catalog_item, parse_enchantment_from_item_id, sanitize_market_item_id, ItemCatalog,
};
use crate::capture::opcodes::{
    first_bool, first_f64, first_i32, first_i32_list, first_i64, first_i64_list, first_item_ref,
    first_str, first_string_list, first_u8, PhotonEventsConfig, RawItemRef,
};
use crate::capture::photon::{ParameterMap, PhotonMessage, Protocol16Value};
use crate::capture::source::PermissionDiagnostic;
use crate::core::config::AlbionServer;
use crate::storage::db::{Database, FarmingStatsDelta};

const MAX_HIGHLIGHTED_LOOT: usize = 12;
const MAX_RECENT_PICKUPS: usize = 12;
const MAX_ENTITY_NAMES: usize = 4_096;
const MAX_ENTITY_WEAPONS: usize = 4_096;
const MAX_ZONE_CONTAINERS: usize = 1_024;
const MAX_RECENT_BAG_SOURCES: usize = 256;
const MAX_PARTY_MEMBER_LOOT_ITEMS: usize = 500;
const DEDUPE_WINDOW_MS: i64 = 1_200;
const CHEST_LOOT_CONTEXT_MS: i64 = 15_000;
const BAG_LOOT_CONTEXT_MS: i64 = 12_000;
const MAX_ACTIVE_STEP_MS: i64 = 45_000;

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
pub struct LiveCombatPlayer {
    pub player_name: String,
    pub weapon_id: Option<String>,
    pub damage: i64,
    pub healing: i64,
    pub looted_items: Vec<LiveLootedItem>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct CombatLootLiveUpdate {
    pub connected: bool,
    pub in_party: bool,
    pub zone_name: Option<String>,
    pub party_members: Vec<LiveCombatPlayer>,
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
    source: LootSource,
    slots: HashSet<i64>,
}

struct PendingBatch {
    destination: Guid,
    source: LootSource,
    requested: HashSet<i64>,
    requested_at_ms: i64,
}

fn guid(value: &Protocol16Value) -> Option<Guid> {
    match value {
        Protocol16Value::ByteArray(bytes) => bytes.as_slice().try_into().ok(),
        _ => None,
    }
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
    player_name: String,
    weapon_id: Option<String>,
    damage: i64,
    healing: i64,
    looted_items: Vec<LiveLootedItem>,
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

    // CombatLoot state
    in_party: bool,
    party_members: BTreeMap<String, PartyMemberState>,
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
            in_party: false,
            party_members: BTreeMap::new(),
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
            self.in_party = false;
            let local = self.effective_local_player_name();
            self.party_members.retain(|name, _| name.eq_ignore_ascii_case(&local));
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
        self.chests = ChestCounts::default();
        self.loot_bags = LootBagsSummary::default();
        self.highlighted_loot.clear();
        self.pending_prices.clear();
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

        // Keep current party roster names/weapons, but reset their damage, healing, and looted items.
        for member in self.party_members.values_mut() {
            member.damage = 0;
            member.healing = 0;
            member.looted_items.clear();
        }
        if !self.in_party {
            self.party_members.clear();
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
            chests: self.chests,
            loot_bags: self.loot_bags,
            highlighted_loot: self.highlighted_loot.clone(),
            recent_pickups: self.recent_pickups.iter().cloned().collect(),
            zone_name: self.current_zone_name.clone(),
            detected_player_name: self.local_player_name.clone(),
        }
    }

    pub fn build_combat_loot_update(&self, now_ms: i64) -> CombatLootLiveUpdate {
        let mut members: Vec<LiveCombatPlayer> = self
            .party_members
            .values()
            .map(|m| LiveCombatPlayer {
                player_name: m.player_name.clone(),
                weapon_id: m.weapon_id.clone(),
                damage: m.damage,
                healing: m.healing,
                looted_items: m.looted_items.clone(),
            })
            .collect();

        members.sort_by(|a, b| {
            (b.damage + b.healing)
                .cmp(&(a.damage + a.healing))
                .then_with(|| a.player_name.cmp(&b.player_name))
        });

        CombatLootLiveUpdate {
            connected: self.connected,
            in_party: self.in_party,
            zone_name: self.current_zone_name.clone(),
            party_members: members,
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
                if self.opcodes.join_response.op_codes.contains(albion_code) {
                    self.handle_join_response(parameters, catalog, &mut flags);
                }
                if self.opcodes.change_cluster.op_codes.contains(albion_code) {
                    self.handle_cluster_change(parameters, &mut flags);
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
                    self.handle_cluster_change(parameters, &mut flags);
                }
                if self.opcodes.new_character.event_codes.contains(albion_code) {
                    self.handle_new_character(parameters, catalog, &mut flags);
                }
                if self.opcodes.health_update.event_codes.contains(albion_code) {
                    self.handle_health_update(parameters, &mut flags);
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
                if self.opcodes.party_joined.event_codes.contains(albion_code) {
                    self.handle_party_joined(parameters, &mut flags);
                }
                if self
                    .opcodes
                    .party_disbanded
                    .event_codes
                    .contains(albion_code)
                {
                    self.handle_party_disbanded(&mut flags);
                }
                if self
                    .opcodes
                    .party_player_joined
                    .event_codes
                    .contains(albion_code)
                {
                    self.handle_party_player_joined(parameters, &mut flags);
                }
                if self
                    .opcodes
                    .party_player_left
                    .event_codes
                    .contains(albion_code)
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

    fn actor_by_name(&self, name: &str) -> Option<Actor> {
        if self.is_local_name(name) {
            return Some(Actor::Local);
        }
        let key = name.to_ascii_lowercase();
        (self.in_party && self.party_members.contains_key(&key)).then_some(Actor::Party(key))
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
            if self.farming_target_player_name().is_some() && !self.is_local_name(name) {
                self.handle_party_disbanded(flags);
            } else if let Some(mut anonymous) = self.party_members.remove("tú") {
                anonymous.player_name = name.to_owned();
                self.party_members
                    .entry(name.to_ascii_lowercase())
                    .or_insert(anonymous);
                flags.combat_loot_changed = true;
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
            self.local_player_name = Some(name);
            if changed {
                flags.detected_player_changed = true;
                flags.session_changed = true;
            }
        }

        let cluster_id = first_str(params, &cfg.cluster_id_keys).map(ToOwned::to_owned);
        let cluster_name = first_str(params, &cfg.cluster_name_keys).map(ToOwned::to_owned);
        if cluster_id.is_some() || cluster_name.is_some() {
            self.apply_zone_transition(cluster_id, cluster_name, None, flags);
        }
    }

    fn handle_cluster_change(
        &mut self,
        params: &crate::capture::photon::ParameterMap,
        flags: &mut TrackerUpdateFlags,
    ) {
        self.local_object_id = None;
        self.entity_names.clear();
        self.inventory_guid = None;
        self.pending_batch = None;
        self.attached_loot = None;
        let cfg = &self.opcodes.change_cluster;
        let cluster_id = first_str(params, &cfg.cluster_id_keys).map(ToOwned::to_owned);
        let cluster_name = first_str(params, &cfg.cluster_name_keys).map(ToOwned::to_owned);
        let cluster_type = first_str(params, &cfg.cluster_type_keys).map(ToOwned::to_owned);
        if cluster_id.is_some() || cluster_name.is_some() || cluster_type.is_some() {
            self.apply_zone_transition(cluster_id, cluster_name, cluster_type, flags);
        }
    }

    fn apply_zone_transition(
        &mut self,
        cluster_id: Option<String>,
        cluster_name: Option<String>,
        cluster_type: Option<String>,
        flags: &mut TrackerUpdateFlags,
    ) {
        let changed_cluster = match (&self.current_zone_id, &cluster_id) {
            (Some(prev), Some(next)) => prev != next,
            (None, Some(_)) => true,
            _ => match (&self.current_zone_name, &cluster_name) {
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
        if let Some(id) = cluster_id {
            self.current_zone_id = Some(id);
        }
        let display_name = cluster_name.or_else(|| self.current_zone_id.clone());
        if display_name != self.current_zone_name {
            self.current_zone_name = display_name;
            flags.session_changed = true;
            flags.combat_loot_changed = true;
        }

        if changed_cluster {
            // Reset transient zone containers/chests; preserve party roster & session counters.
            self.known_chests.clear();
            self.known_bags.clear();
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
        if let Some(obj_id) = first_i64(params, &cfg.object_id_keys).filter(|&id| id > 0) {
            if self.local_object_id == Some(obj_id) {
                if self.local_player_name.is_none() {
                    // A Join can supply only an ID. Bind its matching character, never
                    // the first arbitrary NewCharacter seen on the map.
                    self.local_player_name = Some(name.clone());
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

    fn handle_health_update(
        &mut self,
        params: &crate::capture::photon::ParameterMap,
        flags: &mut TrackerUpdateFlags,
    ) {
        let cfg = &self.opcodes.health_update;
        let Some(delta) = first_f64(params, &cfg.delta_keys) else {
            return;
        };
        if !delta.is_finite() || delta.abs() < 0.5 {
            return;
        }
        let target_id = first_i64(params, &cfg.target_id_keys);
        let Some(causer_id) = first_i64(params, &cfg.causer_id_keys) else {
            return;
        };

        let Some(actor) = self.actor_by_id(causer_id) else {
            return;
        };
        let causer_name = match actor {
            Actor::Local => self.effective_local_player_name(),
            Actor::Party(key) => key,
        };

        let amount = delta.abs().round() as i64;
        if amount <= 0 {
            return;
        }

        if delta < 0.0 {
            // Do not count self-damage as outgoing DPS.
            if target_id == Some(causer_id) {
                return;
            }
            let member = self.ensure_party_member(&causer_name);
            member.damage = member.damage.saturating_add(amount);
            flags.combat_loot_changed = true;
        } else {
            let member = self.ensure_party_member(&causer_name);
            member.healing = member.healing.saturating_add(amount);
            flags.combat_loot_changed = true;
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
        self.spawned_items.insert(
            obj_id,
            SpawnedItem {
                item_id,
                quantity,
                quality: 1,
                source: LootSource::Pickup,
            },
        );
        if self.spawned_items.len() > 2048 {
            self.spawned_items.clear();
        }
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
        self.spawned_items.insert(
            obj_id,
            SpawnedItem {
                item_id,
                quantity,
                quality,
                source: LootSource::Pickup,
            },
        );
        if self.spawned_items.len() > 2048 {
            self.spawned_items.clear();
        }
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
        let mut resolved = first_i64(params, &cfg.item_object_id_keys).and_then(|id| {
            if let Some(batch) = &mut self.pending_batch {
                batch.requested.remove(&id);
            }
            self.spawned_items.remove(&id)
        });

        if resolved.is_none() {
            if let Some(raw_item) = first_item_ref(params, &cfg.item_type_id_keys) {
                if let Some(item_id) = self.resolve_item_id(raw_item, catalog) {
                    let quantity = first_i64(params, &cfg.quantity_keys).unwrap_or(1).max(1);
                    let quality = first_u8(params, &cfg.quality_keys).unwrap_or(1).clamp(1, 5);
                    resolved = Some(SpawnedItem {
                        item_id,
                        quantity,
                        quality,
                        source: LootSource::Pickup,
                    });
                }
            }
        }

        if let Some(item) = resolved {
            self.record_inventory_item(item, now_ms, catalog, db, flags);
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
            source: bag.source,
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
                if let Some(mut item) = self.spawned_items.remove(&id) {
                    // NewEquipmentItem may be reissued between the two states.
                    item.source = batch.source;
                    self.record_inventory_item(item, now_ms, catalog, db, flags);
                }
            }
        }
    }

    fn record_inventory_item(
        &mut self,
        mut item: SpawnedItem,
        now_ms: i64,
        catalog: &ItemCatalog,
        db: &Database,
        flags: &mut TrackerUpdateFlags,
    ) {
        let mut chest_rarity = None;
        if item.source == LootSource::Pickup {
            if let Some((rarity, ts)) = self.last_opened_chest {
                if now_ms.saturating_sub(ts) <= CHEST_LOOT_CONTEXT_MS {
                    item.source = LootSource::Chest;
                    chest_rarity = Some(rarity);
                }
            } else if let Some(ts) = self.last_opened_bag_ms {
                if now_ms.saturating_sub(ts) <= BAG_LOOT_CONTEXT_MS {
                    item.source = LootSource::Bag;
                }
            }
        }

        self.record_item_acquisition(
            true,
            Actor::Local,
            &item.item_id,
            item.quantity,
            item.quality,
            item.source,
            chest_rarity,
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
        self.silver_fraction = total % 10_000;
        let silver = total / 10_000;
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
        let looted_from = first_str(params, &cfg.looted_from_keys).unwrap_or("");

        let (source, chest_rarity) = if actor != Actor::Local {
            // A party pickup must never mutate the local bag/chest counters.
            (LootSource::Pickup, None)
        } else if let Some(rarity) = classify_chest_rarity(Some(looted_from), None)
            .filter(|_| looted_from.to_ascii_uppercase().contains("CHEST"))
        {
            (LootSource::Chest, Some(rarity))
        } else if let Some((rarity, _)) = self
            .last_opened_chest
            .filter(|&(_, ts)| now_ms.saturating_sub(ts) <= CHEST_LOOT_CONTEXT_MS)
        {
            (LootSource::Chest, Some(rarity))
        } else if !looted_from.is_empty() {
            // Attribute mob/corpse loot to a bag and count distinct bag openings cleanly.
            let bag_key = looted_from.to_ascii_lowercase();
            let recently_opened = self
                .recent_bag_sources
                .get(&bag_key)
                .is_some_and(|&ts| now_ms.saturating_sub(ts) <= BAG_LOOT_CONTEXT_MS);
            if !recently_opened
                && !self
                    .last_opened_bag_ms
                    .is_some_and(|ts| now_ms.saturating_sub(ts) <= 3_000)
            {
                self.loot_bags.bags_opened = self.loot_bags.bags_opened.saturating_add(1);
                flags.loot_changed = true;
                flags.session_changed = true;
            }
            if self.recent_bag_sources.len() >= MAX_RECENT_BAG_SOURCES {
                self.recent_bag_sources
                    .retain(|_, ts| now_ms.saturating_sub(*ts) <= BAG_LOOT_CONTEXT_MS);
            }
            self.recent_bag_sources.insert(bag_key, now_ms);
            (LootSource::Bag, None)
        } else if self
            .last_opened_bag_ms
            .is_some_and(|ts| now_ms.saturating_sub(ts) <= BAG_LOOT_CONTEXT_MS)
        {
            (LootSource::Bag, None)
        } else {
            (LootSource::Pickup, None)
        };

        self.record_item_acquisition(
            false,
            actor,
            &item_id,
            quantity,
            quality,
            source,
            chest_rarity,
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

        let is_known_chest = self.known_chests.contains_key(&container_id);
        let batch = &self.opcodes.inventory_batch;
        let container_guid = first_guid(params, &[batch.attach_guid_key]);
        self.attached_loot = None;
        if container_guid.is_some() && container_guid == self.inventory_guid {
            return;
        }
        // Private storage also attaches a full slot array, with a second GUID.
        if !is_known_chest
            && !self.known_bags.contains_key(&container_id)
            && first_guid(params, &[batch.private_guid_key]).is_some()
        {
            return;
        }
        let item_ids = first_i64_list(params, &cfg.item_object_ids_keys);
        if !is_known_chest {
            // Attach also describes personal inventory on login.
            if Some(container_id) == self.local_object_id
                || (!self.known_bags.contains_key(&container_id)
                    && !item_ids
                        .as_ref()
                        .is_some_and(|ids| ids.iter().any(|&id| id != 0)))
            {
                return;
            }
            if self.known_bags.len() >= MAX_ZONE_CONTAINERS
                && !self.known_bags.contains_key(&container_id)
            {
                self.known_bags.clear();
            }
            let bag = self.known_bags.entry(container_id).or_insert(KnownLootBag {
                source_name: "Mob".to_string(),
                opened: false,
            });
            if !bag.opened {
                bag.opened = true;
                self.loot_bags.bags_opened = self.loot_bags.bags_opened.saturating_add(1);
                flags.loot_changed = true;
                self.recent_bag_sources
                    .insert(bag.source_name.to_ascii_lowercase(), now_ms);
                flags.session_changed = true;
            }
            self.last_opened_chest = None;
            self.last_opened_bag_ms = Some(now_ms);
        }

        if let Some(item_ids) = item_ids {
            let src = if is_known_chest {
                LootSource::Chest
            } else {
                LootSource::Bag
            };
            if let Some(guid) = container_guid {
                self.attached_loot = Some(AttachedLoot {
                    guid,
                    source: src,
                    slots: item_ids.iter().copied().filter(|&id| id > 0).collect(),
                });
            }
            for item_obj_id in item_ids {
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

    fn handle_party_joined(
        &mut self,
        params: &crate::capture::photon::ParameterMap,
        flags: &mut TrackerUpdateFlags,
    ) {
        let cfg = &self.opcodes.party_joined;
        let roster = first_string_list(params, &cfg.member_names_keys);
        let has_roster = roster.is_some();
        let mut names = roster.unwrap_or_default();
        if let Some(leader) = first_str(params, &cfg.leader_name_keys) {
            if !names.iter().any(|n| n.eq_ignore_ascii_case(leader)) {
                names.push(leader.to_string());
            }
        }
        if names.is_empty() {
            if has_roster {
                self.handle_party_disbanded(flags);
            }
            return;
        }

        let ids = cfg
            .member_ids_keys
            .iter()
            .find_map(|key| match params.get(key) {
                Some(Protocol16Value::Array(ids)) => Some(ids),
                _ => None,
            });
        if let Some(local) = self.farming_target_player_name() {
            if !names
                .iter()
                .any(|name| name.trim().eq_ignore_ascii_case(&local))
            {
                names.push(local);
            }
        }
        let mut next_members = BTreeMap::new();
        for (index, raw_name) in names.into_iter().enumerate() {
            let clean = raw_name.trim().to_string();
            if clean.is_empty() {
                continue;
            }
            let key = clean.to_ascii_lowercase();
            let member_guid = ids.and_then(|list| list.get(index)).and_then(guid);
            let existing = self.party_members.remove(&key);
            let known_weapon = self.entity_weapons.get(&key).cloned();
            next_members.insert(
                key,
                match existing {
                    Some(mut prev) => {
                        prev.guid = member_guid.or(prev.guid);
                        if prev.weapon_id.is_none() {
                            prev.weapon_id = known_weapon;
                        }
                        prev
                    }
                    None => PartyMemberState {
                        guid: member_guid,
                        player_name: clean,
                        weapon_id: known_weapon,
                        damage: 0,
                        healing: 0,
                        looted_items: Vec::new(),
                    },
                },
            );
        }

        self.party_members = next_members;
        self.in_party = self
            .party_members
            .keys()
            .any(|key| !self.is_local_name(key));
        flags.combat_loot_changed = true;
    }

    fn handle_party_player_joined(
        &mut self,
        params: &crate::capture::photon::ParameterMap,
        flags: &mut TrackerUpdateFlags,
    ) {
        let cfg = &self.opcodes.party_player_joined;
        let Some(name) = first_str(params, &cfg.player_name_keys).map(ToOwned::to_owned) else {
            return;
        };
        let member_guid = first_guid(params, &cfg.player_id_keys);
        let member = self.ensure_party_member(&name);
        member.guid = member_guid.or(member.guid);
        if let Some(local) = self.farming_target_player_name() {
            self.ensure_party_member(&local);
        }
        self.in_party = self
            .party_members
            .keys()
            .any(|key| !self.is_local_name(key));
        flags.combat_loot_changed = true;
    }

    fn handle_party_player_left(
        &mut self,
        params: &crate::capture::photon::ParameterMap,
        flags: &mut TrackerUpdateFlags,
    ) {
        let cfg = &self.opcodes.party_player_left;
        let key = first_guid(params, &cfg.player_id_keys)
            .and_then(|id| self.party_members.iter().find(|(_, m)| m.guid == Some(id)))
            .map(|(key, _)| key.clone())
            .or_else(|| first_str(params, &cfg.player_name_keys).map(str::to_ascii_lowercase));
        if let Some(key) = key {
            if self.is_local_name(&key) {
                self.handle_party_disbanded(flags);
            } else if self.party_members.remove(&key).is_some() {
                self.in_party = self.party_members.keys().any(|k| !self.is_local_name(k));
                flags.combat_loot_changed = true;
            }
        }
    }

    fn handle_party_disbanded(&mut self, flags: &mut TrackerUpdateFlags) {
        if self.in_party || !self.party_members.is_empty() {
            self.in_party = false;
            self.party_members.clear();
            flags.combat_loot_changed = true;
        }
    }

    fn ensure_party_member(&mut self, player_name: &str) -> &mut PartyMemberState {
        let clean = player_name.trim().to_string();
        let key = clean.to_ascii_lowercase();
        let known_weapon = self.entity_weapons.get(&key).cloned();
        self.party_members
            .entry(key)
            .or_insert_with(|| PartyMemberState {
                guid: None,
                player_name: clean,
                weapon_id: known_weapon,
                damage: 0,
                healing: 0,
                looted_items: Vec::new(),
            })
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
        self.pending_prices
            .iter_mut()
            .filter(|(_, pending)| pending.retry_at_ms <= now_ms)
            .take(16)
            .map(|(key, pending)| {
                pending.retry_at_ms = now_ms.saturating_add(120_000);
                key.clone()
            })
            .collect()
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
        let (id, quality) = key;
        for item in &mut self.recent_pickups {
            if item.item_id == id && item.quality == quality && item.estimated_silver == 0 {
                item.estimated_silver = unit.saturating_mul(item.quantity);
            }
        }
        for mut stack in pending.local_stacks {
            stack.estimated_silver = unit.saturating_mul(stack.quantity);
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

        let (name_en, name_es) = catalog.resolve_display_names(&clean_item_id);
        let unit_silver = db.estimate_item_silver(self.server, &clean_item_id, quality);
        let total_silver = unit_silver.saturating_mul(quantity);
        let enchantment = parse_enchantment_from_item_id(&clean_item_id);

        let price_key = (clean_item_id.clone(), quality);
        if unit_silver > 0 {
            // Another market view may have filled the cache between live ticks.
            flags.session_changed |= self.apply_price(self.server, price_key.clone(), unit_silver);
        } else if !clean_item_id.starts_with("ITEM_")
            && is_tradable_catalog_item(&clean_item_id, &name_en, &name_es)
            && clean_item_id.len() <= 96
            && clean_item_id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'@'))
        {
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
                quality: quality.clamp(1, 5),
                quantity,
                estimated_silver: total_silver,
                source,
                chest_rarity,
                picked_at_ms: now_ms,
            };
            self.next_highlight_seq = self.next_highlight_seq.saturating_add(1);

            if total_silver > 0 {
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

        // Update CombatLoot player row (merges same item_id + quality for clean display).
        let member = match actor {
            Actor::Local => self.ensure_party_member(&self.effective_local_player_name()),
            Actor::Party(key) => {
                let Some(member) = self.party_members.get_mut(&key) else {
                    return;
                };
                member
            }
        };
        let ts_utc = DateTime::<Utc>::from_timestamp_millis(now_ms)
            .unwrap_or_else(Utc::now)
            .to_rfc3339();
        if let Some(existing) = member
            .looted_items
            .iter_mut()
            .find(|it| it.item_id == clean_item_id && it.quality == quality.clamp(1, 5))
        {
            existing.quantity = existing.quantity.saturating_add(quantity);
            if existing.estimated_unit_value == 0 && unit_silver > 0 {
                existing.estimated_unit_value = unit_silver;
            }
            existing.timestamp_utc = ts_utc;
        } else {
            if member.looted_items.len() >= MAX_PARTY_MEMBER_LOOT_ITEMS {
                member.looted_items.remove(0);
            }
            member.looted_items.push(LiveLootedItem {
                item_id: clean_item_id,
                name_es,
                name_en,
                enchantment,
                quality: quality.clamp(1, 5),
                quantity,
                estimated_unit_value: unit_silver,
                timestamp_utc: ts_utc,
            });
        }
        flags.combat_loot_changed = true;
    }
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
