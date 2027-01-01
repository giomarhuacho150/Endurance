use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::capture::photon::{ParameterMap, Protocol16Value};

pub const PHOTON_EVENTS_FILENAME: &str = "photon_events.json";
pub const DEFAULT_PHOTON_EVENTS_JSON: &str = include_str!("default_photon_events.json");

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct JoinResponseMapping {
    #[serde(default)]
    pub op_codes: Vec<i32>,
    #[serde(default)]
    pub local_object_id_keys: Vec<u8>,
    #[serde(default = "inventory_guid_keys")]
    pub inventory_guid_keys: Vec<u8>,
    #[serde(default)]
    pub player_name_keys: Vec<u8>,
    #[serde(default)]
    pub cluster_id_keys: Vec<u8>,
    #[serde(default)]
    pub cluster_name_keys: Vec<u8>,
    #[serde(default = "default_join_cluster_type_keys")]
    pub cluster_type_keys: Vec<u8>,
    #[serde(default)]
    pub guild_name_keys: Vec<u8>,
    #[serde(default = "join_alliance_keys")]
    pub alliance_name_keys: Vec<u8>,
    #[serde(default)]
    pub equipment_keys: Vec<u8>,
}

fn default_join_cluster_type_keys() -> Vec<u8> {
    vec![58, 59, 60, 62, 63, 68, 69, 70, 71, 72, 74, 75, 103]
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ChangeClusterMapping {
    #[serde(default)]
    pub event_codes: Vec<i32>,
    #[serde(default)]
    pub op_codes: Vec<i32>,
    #[serde(default)]
    pub cluster_id_keys: Vec<u8>,
    #[serde(default)]
    pub cluster_name_keys: Vec<u8>,
    #[serde(default)]
    pub cluster_type_keys: Vec<u8>,
    #[serde(default)]
    pub dungeon_keywords: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct NewCharacterMapping {
    #[serde(default)]
    pub event_codes: Vec<i32>,
    #[serde(default)]
    pub object_id_keys: Vec<u8>,
    #[serde(default)]
    pub player_name_keys: Vec<u8>,
    #[serde(default)]
    pub guild_name_keys: Vec<u8>,
    #[serde(default = "character_alliance_keys")]
    pub alliance_name_keys: Vec<u8>,
    #[serde(default)]
    pub equipment_keys: Vec<u8>,
}

fn join_alliance_keys() -> Vec<u8> {
    vec![79]
}

fn character_alliance_keys() -> Vec<u8> {
    vec![51]
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct CombatDeathMapping {
    pub event_codes: Vec<i32>,
    pub victim_name_keys: Vec<u8>,
}

impl Default for CombatDeathMapping {
    fn default() -> Self {
        Self { event_codes: vec![163, 164], victim_name_keys: vec![2] }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CharacterEquipmentChangedMapping {
    #[serde(default)]
    pub event_codes: Vec<i32>,
    #[serde(default)]
    pub object_id_keys: Vec<u8>,
    #[serde(default)]
    pub equipment_keys: Vec<u8>,
}

impl Default for CharacterEquipmentChangedMapping {
    fn default() -> Self {
        Self {
            event_codes: vec![90],
            object_id_keys: vec![0],
            equipment_keys: vec![2, 5, 40, 38],
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct HealthUpdateMapping {
    #[serde(default)]
    pub event_codes: Vec<i32>,
    #[serde(default = "default_health_batch_event_codes")]
    pub batch_event_codes: Vec<i32>,
    #[serde(default)]
    pub target_id_keys: Vec<u8>,
    #[serde(default)]
    pub causer_id_keys: Vec<u8>,
    #[serde(default)]
    pub delta_keys: Vec<u8>,
    #[serde(default)]
    pub new_health_keys: Vec<u8>,
}

fn default_health_batch_event_codes() -> Vec<i32> {
    vec![7]
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateFameMapping {
    pub event_codes: Vec<i32>,
    pub object_id_key: u8,
    pub base_key: u8,
    pub premium_key: u8,
    pub satchel_key: u8,
}

impl Default for UpdateFameMapping {
    fn default() -> Self {
        Self {
            event_codes: vec![82],
            object_id_key: 0,
            base_key: 2,
            premium_key: 5,
            satchel_key: 10,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PartyUpdatesMapping {
    pub order_events: Vec<i32>,
    pub leader_events: Vec<i32>,
    #[serde(default = "default_party_loot_setting_events")]
    pub loot_setting_events: Vec<i32>,
    #[serde(default = "default_party_silver_events")]
    pub silver_events: Vec<i32>,
    #[serde(default = "default_party_player_updated_events")]
    pub player_updated_events: Vec<i32>,
    pub make_leader_ops: Vec<i32>,
    pub leave_ops: Vec<i32>,
}

fn default_party_loot_setting_events() -> Vec<i32> {
    vec![236]
}

fn default_party_silver_events() -> Vec<i32> {
    vec![237]
}

fn default_party_player_updated_events() -> Vec<i32> {
    vec![238]
}

impl Default for PartyUpdatesMapping {
    fn default() -> Self {
        Self {
            order_events: vec![233],
            leader_events: vec![235],
            loot_setting_events: default_party_loot_setting_events(),
            silver_events: default_party_silver_events(),
            player_updated_events: default_party_player_updated_events(),
            make_leader_ops: vec![231],
            leave_ops: vec![229],
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct NewSimpleItemMapping {
    #[serde(default)]
    pub event_codes: Vec<i32>,
    #[serde(default)]
    pub object_id_keys: Vec<u8>,
    #[serde(default)]
    pub item_type_id_keys: Vec<u8>,
    #[serde(default)]
    pub quantity_keys: Vec<u8>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct NewEquipmentItemMapping {
    #[serde(default)]
    pub event_codes: Vec<i32>,
    #[serde(default)]
    pub object_id_keys: Vec<u8>,
    #[serde(default)]
    pub item_type_id_keys: Vec<u8>,
    #[serde(default)]
    pub quantity_keys: Vec<u8>,
    #[serde(default)]
    pub quality_keys: Vec<u8>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct InventoryPutItemMapping {
    #[serde(default)]
    pub event_codes: Vec<i32>,
    #[serde(default)]
    pub item_object_id_keys: Vec<u8>,
    #[serde(default)]
    pub item_type_id_keys: Vec<u8>,
    #[serde(default)]
    pub quantity_keys: Vec<u8>,
    #[serde(default)]
    pub quality_keys: Vec<u8>,
    #[serde(default)]
    pub container_id_keys: Vec<u8>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct InventoryBatchMapping {
    pub move_op_codes: Vec<i32>,
    pub source_guid_key: u8,
    pub destination_guid_key: u8,
    pub requested_ids_key: u8,
    pub state_event_codes: Vec<i32>,
    pub state_ids_key: u8,
    pub state_guid_key: u8,
    pub attach_guid_key: u8,
    pub private_guid_key: u8,
}

fn inventory_guid_keys() -> Vec<u8> {
    vec![54]
}

fn default_inventory_batch() -> InventoryBatchMapping {
    InventoryBatchMapping {
        move_op_codes: vec![39],
        source_guid_key: 0,
        destination_guid_key: 2,
        requested_ids_key: 4,
        state_event_codes: vec![28],
        state_ids_key: 0,
        state_guid_key: 2,
        attach_guid_key: 1,
        private_guid_key: 2,
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct HarvestFinishedMapping {
    #[serde(default)]
    pub event_codes: Vec<i32>,
    #[serde(default)]
    pub harvester_id_keys: Vec<u8>,
    #[serde(default)]
    pub item_type_id_keys: Vec<u8>,
    #[serde(default)]
    pub quantity_keys: Vec<u8>,
    #[serde(default)]
    pub bonus_quantity_keys: Vec<u8>,
    #[serde(default)]
    pub premium_quantity_keys: Vec<u8>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default = "default_take_silver")]
pub struct TakeSilverMapping {
    pub timestamp_key: u8,
    pub target_key: u8,
    pub event_codes: Vec<i32>,
    pub object_id_keys: Vec<u8>,
    pub amount_keys: Vec<u8>,
    pub tax_keys: Vec<u8>,
    pub premium_key: u8,
}

// Existing override files predate TakeSilver.
fn default_take_silver() -> TakeSilverMapping {
    TakeSilverMapping {
        timestamp_key: 1,
        target_key: 2,
        event_codes: vec![62],
        object_id_keys: vec![0],
        amount_keys: vec![3],
        tax_keys: vec![4, 5, 6],
        premium_key: 7,
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct OtherGrabbedLootMapping {
    #[serde(default)]
    pub event_codes: Vec<i32>,
    #[serde(default)]
    pub looted_from_keys: Vec<u8>,
    #[serde(default)]
    pub looter_id_keys: Vec<u8>,
    #[serde(default)]
    pub looter_name_keys: Vec<u8>,
    #[serde(default)]
    pub is_silver_keys: Vec<u8>,
    #[serde(default)]
    pub item_type_id_keys: Vec<u8>,
    #[serde(default)]
    pub quantity_keys: Vec<u8>,
    #[serde(default)]
    pub quality_keys: Vec<u8>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct NewLootMapping {
    #[serde(default)]
    pub event_codes: Vec<i32>,
    #[serde(default)]
    pub container_id_keys: Vec<u8>,
    #[serde(default)]
    pub source_name_keys: Vec<u8>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AttachItemContainerMapping {
    #[serde(default)]
    pub event_codes: Vec<i32>,
    #[serde(default)]
    pub container_id_keys: Vec<u8>,
    #[serde(default)]
    pub item_object_ids_keys: Vec<u8>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct NewLootChestMapping {
    #[serde(default)]
    pub event_codes: Vec<i32>,
    #[serde(default)]
    pub object_id_keys: Vec<u8>,
    #[serde(default)]
    pub template_name_keys: Vec<u8>,
    #[serde(default)]
    pub rarity_keys: Vec<u8>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UpdateLootChestMapping {
    #[serde(default)]
    pub event_codes: Vec<i32>,
    #[serde(default)]
    pub object_id_keys: Vec<u8>,
    #[serde(default)]
    pub status_keys: Vec<u8>,
    #[serde(default)]
    pub opened_status_values: Vec<i32>,
    #[serde(default)]
    pub template_name_keys: Vec<u8>,
    #[serde(default)]
    pub rarity_keys: Vec<u8>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ChestOpenedMapping {
    #[serde(default)]
    pub event_codes: Vec<i32>,
    #[serde(default)]
    pub object_id_keys: Vec<u8>,
    #[serde(default)]
    pub template_name_keys: Vec<u8>,
    #[serde(default)]
    pub rarity_keys: Vec<u8>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PartyJoinedMapping {
    #[serde(default)]
    pub event_codes: Vec<i32>,
    #[serde(default)]
    pub member_ids_keys: Vec<u8>,
    #[serde(default)]
    pub member_names_keys: Vec<u8>,
    #[serde(default)]
    pub leader_name_keys: Vec<u8>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PartyMemberDeltaMapping {
    #[serde(default)]
    pub event_codes: Vec<i32>,
    #[serde(default)]
    pub player_id_keys: Vec<u8>,
    #[serde(default)]
    pub player_name_keys: Vec<u8>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SimpleEventMapping {
    #[serde(default)]
    pub event_codes: Vec<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct SilverSpentMapping {
    pub balance_events: Vec<i32>,
    pub actor_key: u8,
    pub balance_key: u8,
    pub join_balance_key: u8,
    pub building_events: Vec<i32>,
    pub action_key: u8,
    pub repair_actions: Vec<i64>,
    pub station_actions: Vec<i64>,
    pub sell_order_list_ops: Vec<i32>,
    pub direct_buy_op: i32,
    pub direct_quantity_key: u8,
    pub direct_order_key: u8,
    pub place_buy_op: i32,
    pub buy_quantity_key: u8,
    pub buy_price_key: u8,
    pub station_op: i32,
    pub station_fee_key: u8,
    pub station_finished_events: Vec<i32>,
    pub trade_cancel_events: Vec<i32>,
    pub building_timestamp_key: u8,
    pub purchase_ops: Vec<i32>,
    pub buy_order_list_ops: Vec<i32>,
    pub orders_key: u8,
    pub instant_sale_ops: Vec<i32>,
    pub order_id_key: u8,
    pub sale_quantity_key: u8,
    pub trade_update_events: Vec<i32>,
    pub trade_id_key: u8,
    pub trade_revision_key: u8,
    pub trade_local_key: u8,
    pub trade_partner_key: u8,
    pub trade_events: Vec<i32>,
    pub tax_ops: Vec<i32>,
    pub other_ops: Vec<i32>,
}

impl Default for SilverSpentMapping {
    fn default() -> Self {
        Self {
            balance_events: vec![81], actor_key: 0, balance_key: 1, join_balance_key: 33,
            building_events: vec![66], action_key: 4, repair_actions: vec![2], station_actions: vec![1],
            sell_order_list_ops: vec![81],
            direct_buy_op: 83,
            direct_quantity_key: 1,
            direct_order_key: 2,
            place_buy_op: 80,
            buy_quantity_key: 2,
            buy_price_key: 5,
            station_op: 55,
            station_fee_key: 4,
            station_finished_events: vec![71],
            trade_cancel_events: vec![177],
            building_timestamp_key: 1,
            purchase_ops: vec![80, 83, 261, 459],
            buy_order_list_ops: vec![82], orders_key: 0,
            instant_sale_ops: vec![315], order_id_key: 1, sale_quantity_key: 4,
            trade_update_events: vec![178],
            trade_id_key: 0,
            trade_revision_key: 1,
            trade_local_key: 2,
            trade_partner_key: 4,
            trade_events: vec![179],
            tax_ops: vec![79, 85, 88, 489], other_ops: vec![201],
        }
    }
}

/// Externalizable mapping of Albion Online Photon event/operation codes and parameter keys.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhotonEventsConfig {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub ignored_debug_event_codes: Vec<i32>,
    pub join_response: JoinResponseMapping,
    pub change_cluster: ChangeClusterMapping,
    #[serde(default = "default_leave")]
    pub leave: SimpleEventMapping,
    #[serde(default = "default_new_mob")]
    pub new_mob: SimpleEventMapping,
    #[serde(default = "default_combat_state")]
    pub combat_state: SimpleEventMapping,
    pub new_character: NewCharacterMapping,
    #[serde(default)]
    pub character_equipment_changed: CharacterEquipmentChangedMapping,
    #[serde(default)]
    pub update_fame: UpdateFameMapping,
    #[serde(default)]
    pub party_updates: PartyUpdatesMapping,
    pub health_update: HealthUpdateMapping,
    #[serde(default)]
    pub combat_death: CombatDeathMapping,
    pub new_simple_item: NewSimpleItemMapping,
    pub new_equipment_item: NewEquipmentItemMapping,
    pub inventory_put_item: InventoryPutItemMapping,
    #[serde(default = "default_inventory_batch")]
    pub inventory_batch: InventoryBatchMapping,
    pub harvest_finished: HarvestFinishedMapping,
    #[serde(default = "default_take_silver")]
    pub take_silver: TakeSilverMapping,
    #[serde(default)]
    pub silver_spent: SilverSpentMapping,
    pub other_grabbed_loot: OtherGrabbedLootMapping,
    pub new_loot: NewLootMapping,
    pub attach_item_container: AttachItemContainerMapping,
    pub new_loot_chest: NewLootChestMapping,
    pub update_loot_chest: UpdateLootChestMapping,
    pub chest_opened: ChestOpenedMapping,
    pub party_joined: PartyJoinedMapping,
    pub party_disbanded: SimpleEventMapping,
    pub party_player_joined: PartyMemberDeltaMapping,
    pub party_player_left: PartyMemberDeltaMapping,
    pub dungeon_completed: SimpleEventMapping,
}

fn default_schema_version() -> u32 {
    1
}

impl Default for PhotonEventsConfig {
    fn default() -> Self {
        serde_json::from_str(DEFAULT_PHOTON_EVENTS_JSON).unwrap_or_else(|_| Self {
            schema_version: default_schema_version(),
            ignored_debug_event_codes: Vec::new(),
            join_response: JoinResponseMapping::default(),
            change_cluster: ChangeClusterMapping::default(),
            leave: default_leave(),
            new_mob: default_new_mob(),
            combat_state: default_combat_state(),
            new_character: NewCharacterMapping::default(),
            character_equipment_changed: CharacterEquipmentChangedMapping::default(),
            update_fame: UpdateFameMapping::default(),
            party_updates: PartyUpdatesMapping::default(),
            health_update: HealthUpdateMapping::default(),
            combat_death: CombatDeathMapping::default(),
            new_simple_item: NewSimpleItemMapping::default(),
            new_equipment_item: NewEquipmentItemMapping::default(),
            inventory_put_item: InventoryPutItemMapping::default(),
            inventory_batch: default_inventory_batch(),
            harvest_finished: HarvestFinishedMapping::default(),
            take_silver: default_take_silver(),
            silver_spent: SilverSpentMapping::default(),
            other_grabbed_loot: OtherGrabbedLootMapping::default(),
            new_loot: NewLootMapping::default(),
            attach_item_container: AttachItemContainerMapping::default(),
            new_loot_chest: NewLootChestMapping::default(),
            update_loot_chest: UpdateLootChestMapping::default(),
            chest_opened: ChestOpenedMapping::default(),
            party_joined: PartyJoinedMapping::default(),
            party_disbanded: SimpleEventMapping::default(),
            party_player_joined: PartyMemberDeltaMapping::default(),
            party_player_left: PartyMemberDeltaMapping::default(),
            dungeon_completed: SimpleEventMapping::default(),
        })
    }
}

impl PhotonEventsConfig {
    /// Loads `photon_events.json` from `config_dir` if present and valid,
    /// falling back gracefully to embedded defaults.
    pub fn load_from_dir(config_dir: &Path) -> (Self, PathBuf) {
        let path = config_dir.join(PHOTON_EVENTS_FILENAME);
        if let Ok(raw) = std::fs::read_to_string(&path) {
            if let Ok(mut parsed) = serde_json::from_str::<Self>(&raw) {
                if parsed.join_response.guild_name_keys == [57] {
                    parsed.join_response.guild_name_keys.insert(0, 58);
                }
                // Older overrides used only the pre-1.32 roster slots.
                if parsed.party_joined.member_ids_keys == [4]
                    && parsed.party_joined.member_names_keys == [5]
                {
                    parsed.party_joined.member_ids_keys.insert(0, 8);
                    parsed.party_joined.member_names_keys.insert(0, 9);
                }
                // Older overrides used pre-1.32 ChangeCluster opcode 35 instead of 41.
                if parsed.change_cluster.op_codes == [35] {
                    parsed.change_cluster.op_codes = vec![41];
                }
                return (parsed, path);
            }
        }
        (Self::default(), path)
    }

    pub fn is_dungeon_cluster(&self, cluster_id: Option<&str>, cluster_name: Option<&str>, cluster_type: Option<&str>) -> bool {
        let combined = format!(
            "{} {} {}",
            cluster_id.unwrap_or(""),
            cluster_name.unwrap_or(""),
            cluster_type.unwrap_or("")
        )
        .to_ascii_uppercase();
        if combined.trim().is_empty() {
            return false;
        }
        self.change_cluster
            .dungeon_keywords
            .iter()
            .any(|kw| !kw.is_empty() && combined.contains(&kw.to_ascii_uppercase()))
    }
}

pub fn first_i64(params: &ParameterMap, keys: &[u8]) -> Option<i64> {
    keys.iter().find_map(|k| params.get(k).and_then(Protocol16Value::as_i64))
}

pub fn first_i32(params: &ParameterMap, keys: &[u8]) -> Option<i32> {
    keys.iter().find_map(|k| params.get(k).and_then(Protocol16Value::as_i32))
}

pub fn first_u8(params: &ParameterMap, keys: &[u8]) -> Option<u8> {
    keys.iter().find_map(|k| params.get(k).and_then(Protocol16Value::as_u8))
}

pub fn first_f64(params: &ParameterMap, keys: &[u8]) -> Option<f64> {
    keys.iter().find_map(|k| params.get(k).and_then(Protocol16Value::as_f64))
}

pub fn first_bool(params: &ParameterMap, keys: &[u8]) -> Option<bool> {
    keys.iter().find_map(|k| params.get(k).and_then(Protocol16Value::as_bool))
}

pub fn first_str<'a>(params: &'a ParameterMap, keys: &[u8]) -> Option<&'a str> {
    keys.iter().find_map(|k| {
        params
            .get(k)
            .and_then(Protocol16Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
    })
}

pub fn first_string_list(params: &ParameterMap, keys: &[u8]) -> Option<Vec<String>> {
    keys.iter()
        .find_map(|k| params.get(k).and_then(Protocol16Value::as_string_list))
}

pub fn first_i32_list(params: &ParameterMap, keys: &[u8]) -> Option<Vec<i32>> {
    keys.iter()
        .find_map(|k| params.get(k).and_then(Protocol16Value::as_i32_list))
}

pub fn first_i64_list(params: &ParameterMap, keys: &[u8]) -> Option<Vec<i64>> {
    keys.iter()
        .find_map(|k| params.get(k).and_then(Protocol16Value::as_i64_list))
}

// A batch is a set of parallel columns. Never compact a column when an
// individual slot is invalid, or the next hit will be credited to a different actor.
pub fn first_f64_list(params: &ParameterMap, keys: &[u8]) -> Option<Vec<Option<f64>>> {
    keys.iter().find_map(|k| match params.get(k)? {
        Protocol16Value::Array(items) => Some(items.iter().map(Protocol16Value::as_f64).collect()),
        Protocol16Value::IntArray(items) => Some(items.iter().map(|&v| Some(f64::from(v))).collect()),
        _ => None,
    })
}

pub fn batch_id(params: &ParameterMap, keys: &[u8], slot: usize) -> Option<i64> {
    match keys.iter().find_map(|key| params.get(key))? {
        Protocol16Value::Array(items) => items.get(slot)?.as_i64(),
        Protocol16Value::IntArray(items) => Some(i64::from(*items.get(slot)?)),
        Protocol16Value::ByteArray(items) => Some(i64::from(*items.get(slot)?)),
        single => single.as_i64(),
    }
}

/// Extracts either a string Albion Item UniqueName (e.g. `"T1_ROCK"`) or a numeric item index.
pub enum RawItemRef {
    UniqueName(String),
    NumericIndex(i32),
}

pub fn first_item_ref(params: &ParameterMap, keys: &[u8]) -> Option<RawItemRef> {
    for k in keys {
        let Some(val) = params.get(k) else {
            continue;
        };
        match val {
            Protocol16Value::String(s) => {
                let clean = s.trim();
                if clean.is_empty() {
                    continue;
                }
                if let Ok(idx) = clean.parse::<i32>() {
                    if idx > 0 {
                        return Some(RawItemRef::NumericIndex(idx));
                    }
                    continue;
                }
                return Some(RawItemRef::UniqueName(clean.to_ascii_uppercase()));
            }
            _ => {
                if let Some(idx) = val.as_i32() {
                    if idx > 0 {
                        return Some(RawItemRef::NumericIndex(idx));
                    }
                }
            }
        }
    }
    None
}

fn default_leave() -> SimpleEventMapping {
    SimpleEventMapping { event_codes: vec![1] }
}

fn default_new_mob() -> SimpleEventMapping {
    SimpleEventMapping { event_codes: vec![123] }
}

fn default_combat_state() -> SimpleEventMapping {
    SimpleEventMapping { event_codes: vec![277] }
}
