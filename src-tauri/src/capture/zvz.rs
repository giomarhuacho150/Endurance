//! Desktop officer ledger. It survives party changes and is never broadcast over LAN.
//! Store the pickup once and partition on read so a late roster or a scope change
//! cannot duplicate a stack or lose an external looter.
use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use super::tracker::LiveLootedItem;
use crate::api::catalog::{infer_category, trash_display_names};
use crate::api::guild_roster::{member_keys, GuildRoster};
use crate::api::killboard::PlayerProfileSnapshot;
use crate::core::config::AlbionServer;
use crate::economy::nontradable::{bag_silver, nontradable};
use crate::storage::db::Database;

const COMBAT_WINDOW_MS: i64 = 15_000;
const CHEST_BURST_MS: i64 = 5_000;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ZvzScope {
    #[default]
    Guild,
    Alliance,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LootKind {
    Pvp,
    Chest,
    Objective,
    Nontradable,
}

#[derive(Debug, Clone, Serialize)]
pub struct ZvzLoot {
    pub player_name: String,
    #[serde(flatten)]
    pub item: LiveLootedItem,
    pub source: LootKind,
    pub looted_from: Option<String>,
    pub looted_in_combat: bool,
    #[serde(default)]
    pub is_ally: bool,
}

#[derive(Debug, Serialize)]
pub struct ZvzSnapshot {
    pub session_id: String,
    pub revision: u64,
    pub scope: ZvzScope,
    pub guild_name: Option<String>,
    pub alliance_name: Option<String>,
    pub roster_count: usize,
    pub anti_trash: bool,
    pub chests_opened: u32,
    pub objectives: u32,
    pub guild_loot: Vec<ZvzLoot>,
    pub external_loot: Vec<ZvzLoot>,
}

#[derive(Default, Deserialize)]
pub struct ZvzControls {
    pub session_id: String,
    pub scope: Option<ZvzScope>,
    pub anti_trash: Option<bool>,
    pub objective_delta: Option<i32>,
}

#[derive(Default, Debug, PartialEq, Eq)]
pub(super) struct GuildContext {
    pub id: Option<String>,
    pub name: Option<String>,
    pub alliance: Option<String>,
    pub roster: HashSet<String>,
    pub player: Option<String>,
}

fn clean(value: Option<&str>) -> Option<String> {
    value
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn matches_name(a: Option<&str>, b: Option<&str>) -> bool {
    a.zip(b)
        .is_some_and(|(a, b)| !a.is_empty() && a.eq_ignore_ascii_case(b))
}

impl GuildContext {
    pub fn load(db: &Database, server: AlbionServer, player: Option<&str>) -> Self {
        let profile = db
            .get_active_guild_profile()
            .ok()
            .filter(|p| p.server == server);
        let snapshot = db
            .get_setting_raw(&crate::region_snapshot_cache_key(server))
            .ok()
            .flatten()
            .and_then(|json| serde_json::from_str::<PlayerProfileSnapshot>(&json).ok())
            .filter(|s| s.server == server && matches_name(player, Some(&s.name)));
        let mut context = Self::default();
        if let Some(s) = &snapshot {
            context.player = Some(s.name.clone());
            context.id = clean(s.guild_id.as_deref());
            context.name = clean(s.guild_name.as_deref());
            context.alliance =
                clean(s.alliance_tag.as_deref()).or_else(|| clean(s.alliance_name.as_deref()));
        }
        // Never combine a saved officer profile with a different character's guild.
        if let Some(p) = profile.filter(|p| {
            snapshot.is_none()
                || match (&context.id, &p.guild_id) {
                    (Some(a), Some(b)) => a == b,
                    _ => matches_name(context.name.as_deref(), Some(&p.name)),
                }
        }) {
            context.id = context.id.or(p.guild_id);
            if !matches!(p.name.as_str(), "Endurance Guild" | "WhiteLedger Guild") {
                context.name = context.name.or_else(|| clean(Some(&p.name)));
            }
            context.alliance = context
                .alliance
                .or_else(|| clean(p.alliance_tag.as_deref()));
            context.roster = member_keys(&p.members);
        }
        if let Some(cached) = context
            .id
            .as_deref()
            .and_then(|id| GuildRoster::cached(db, server, id))
        {
            context.roster = cached.members;
        }
        context
    }
}

#[derive(Default, PartialEq, Eq)]
struct Affiliation {
    guild: Option<String>,
    alliance: Option<String>,
}

fn mob_source(from: &str) -> bool {
    from.trim().get(..5).is_some_and(|s| s.eq_ignore_ascii_case("@MOB_"))
}

struct Pickup {
    awaiting_source: bool,
    local_pair: Option<Uuid>,
    key: String,
    local: bool,
    loot: ZvzLoot,
    combat_at_pickup: bool,
    trash: bool,
}

impl Pickup {
    fn classify(&mut self, origin: LootKind) {
        let item = &mut self.loot.item;
        self.loot.source = if nontradable(&item.item_id).is_some() {
            LootKind::Nontradable
        } else {
            origin
        };
        item.nontradable_silver = bag_silver(&item.item_id, item.quantity);
        self.trash = trash_display_names(&item.item_id).is_some();
        // Quality support alone is not proof of gear. Leave numeric
        // placeholders neutral until the game's item index resolves them.
        let gear = matches!(
            infer_category(&item.item_id),
            "Weapon" | "Off-Hand" | "Head" | "Armor" | "Shoes" | "Cape" | "Bag" | "Mount" | "Tool"
        );
        self.loot.looted_in_combat = self.combat_at_pickup
            && self.loot.source == LootKind::Pvp
            && gear
            && !self.trash;
    }
}

pub(super) struct ZvzLedger {
    pub session_id: String,
    pub revision: u64,
    pub guild: GuildContext,
    live: Affiliation,
    characters: HashMap<String, Affiliation>,
    looters: HashSet<String>,
    victims: HashSet<String>,
    scope: ZvzScope,
    anti_trash: bool,
    last_combat_ms: Option<i64>,
    last_chest_ms: Option<i64>,
    inferred_chest: bool,
    chests_opened: u32,
    pickups: Vec<Pickup>,
}

impl Default for ZvzLedger {
    fn default() -> Self {
        Self {
            session_id: Uuid::new_v4().to_string(),
            revision: 0,
            guild: GuildContext::default(),
            live: Affiliation::default(),
            characters: HashMap::new(),
            looters: HashSet::new(),
            victims: HashSet::new(),
            scope: ZvzScope::Guild,
            anti_trash: true,
            last_combat_ms: None,
            last_chest_ms: None,
            inferred_chest: false,
            chests_opened: 0,
            pickups: Vec::new(),
        }
    }
}

impl ZvzLedger {
    fn changed(&mut self) {
        self.revision = self.revision.wrapping_add(1);
    }

    pub fn reset(&mut self) {
        *self = Self {
            guild: std::mem::take(&mut self.guild),
            live: std::mem::take(&mut self.live),
            characters: std::mem::take(&mut self.characters),
            ..Default::default()
        };
    }

    pub fn clear_zone(&mut self) {
        self.last_combat_ms = None;
        self.last_chest_ms = None;
        self.inferred_chest = false;
        self.victims.clear();
        // Keep only affiliations needed to reconcile already observed loot.
        self.characters
            .retain(|name, _| self.looters.contains(name));
    }

    pub fn configure(&mut self, guild: GuildContext) {
        if self
            .live
            .guild
            .as_ref()
            .zip(guild.name.as_ref())
            .is_some_and(|(a, b)| !a.eq_ignore_ascii_case(b))
        {
            return;
        }
        if self.guild == guild {
            return;
        }
        if self
            .guild
            .id
            .as_ref()
            .zip(guild.id.as_ref())
            .is_some_and(|(a, b)| a != b)
            || self
                .guild
                .name
                .as_ref()
                .zip(guild.name.as_ref())
                .is_some_and(|(a, b)| !a.eq_ignore_ascii_case(b))
        {
            *self = Self::default();
        }
        self.guild = guild;
        self.changed();
    }

    pub fn install_roster(&mut self, session_id: &str, id: &str, members: HashSet<String>) {
        if self.session_id == session_id
            && self.guild.id.as_deref() == Some(id)
            && self.guild.roster != members
        {
            self.guild.roster = members;
            self.changed();
        }
    }

    pub fn set_controls(&mut self, update: ZvzControls) {
        if update.session_id != self.session_id {
            return;
        }
        if let Some(scope) = update.scope {
            self.scope = scope;
        }
        if let Some(enabled) = update.anti_trash {
            self.anti_trash = enabled;
        }
        if let Some(delta) = update.objective_delta {
            self.chests_opened = self.chests_opened.saturating_add_signed(delta);
        }
        self.changed();
    }

    pub fn local_affiliation(&mut self, guild: Option<&str>, alliance: Option<&str>) {
        if let Some(name) = clean(guild) {
            if self
                .live
                .guild
                .as_ref()
                .is_some_and(|old| !name.eq_ignore_ascii_case(old))
            {
                *self = Self::default();
            }
            if self
                .guild
                .name
                .as_ref()
                .is_some_and(|old| !name.eq_ignore_ascii_case(old))
            {
                self.guild = GuildContext::default();
            }
            self.live.guild = Some(name);
        }
        if let Some(tag) = clean(alliance) {
            self.live.alliance = Some(tag);
        }
        self.changed();
    }

    pub fn observe(&mut self, name: &str, guild: Option<&str>, alliance: Option<&str>) {
        let key = name.trim().to_lowercase();
        let affiliation = Affiliation {
            guild: clean(guild),
            alliance: clean(alliance),
        };
        if self.characters.get(&key) != Some(&affiliation) {
            // Walking past a crowd does not invalidate the officer's entire log.
            if self.looters.contains(&key) {
                self.changed();
            }
            self.characters.insert(key, affiliation);
        }
    }

    pub fn bind_local(&mut self, name: &str) {
        if self.looters.remove("tú") {
            let key = name.trim().to_lowercase();
            for pickup in self.pickups.iter_mut().filter(|p| p.local && p.key == "tú") {
                pickup.key.clone_from(&key);
                pickup.loot.player_name = name.to_owned();
            }
            self.looters.insert(key);
            self.changed();
        }
    }

    fn guild_name(&self) -> Option<&str> {
        self.live.guild.as_deref().or(self.guild.name.as_deref())
    }

    fn alliance_name(&self) -> Option<&str> {
        self.live
            .alliance
            .as_deref()
            .or(self.guild.alliance.as_deref())
    }

    fn classify_membership(&self, pickup: &Pickup) -> ScopeMembership {
        let affiliation = self.characters.get(&pickup.key);
        let observed = affiliation.and_then(|a| a.guild.as_deref());
        // A live, explicitly different guild supersedes an obsolete offline entry.
        if pickup.local
            && (self.live.guild.is_some()
                || (self.guild.name.is_some()
                    && matches_name(self.guild.player.as_deref(), Some(&pickup.key))))
            || matches_name(observed, self.guild_name())
            || ((observed.is_none() || self.guild_name().is_none())
                && self.guild.roster.contains(&pickup.key))
        {
            return ScopeMembership::Guild;
        }
        if self.scope == ZvzScope::Alliance
            && matches_name(
                affiliation.and_then(|a| a.alliance.as_deref()),
                self.alliance_name(),
            )
        {
            return ScopeMembership::Ally;
        }
        ScopeMembership::External
    }

    pub fn combat(&mut self, now: i64, victim: Option<&str>) {
        self.last_combat_ms = Some(now);
        if let Some(victim) = victim {
            self.victims.insert(victim.trim().to_lowercase());
        }
    }

    // Explicit, distinct object IDs are counted by the tracker. If the open packet
    // was outside the AOI, count a short burst of named chest loot just once.
    pub fn chest(&mut self, now: i64, explicit: bool) {
        let recent = self
            .last_chest_ms
            .is_some_and(|t| (0..=CHEST_BURST_MS).contains(&(now.saturating_sub(t))));
        if !recent || (explicit && !self.inferred_chest) {
            self.chests_opened = self.chests_opened.saturating_add(1);
            self.changed();
        }
        if explicit || !recent {
            self.inferred_chest = !explicit;
        }
        self.last_chest_ms = Some(now);
    }

    fn origin(&self, from: &str, chest: bool) -> Option<LootKind> {
        let key = from.trim().to_lowercase();
        if chest {
            return Some(LootKind::Chest);
        }
        if self.characters.contains_key(&key)
            || self.victims.contains(&key)
            || self.guild.roster.contains(&key)
        {
            return Some(LootKind::Pvp);
        }
        if key.contains("chest") || key.contains("cofre") || key.starts_with("treasure_") {
            return Some(LootKind::Chest);
        }
        // An unnamed container or an unrecognized bag is not evidence of a CTA.
        key.split(|c: char| !c.is_alphanumeric())
            .any(|token| matches!(token, "boss" | "castle" | "outpost" | "territory" | "objective"))
            .then_some(LootKind::Objective)
    }

    pub fn record(
        &mut self,
        player: &str,
        local: bool,
        item: LiveLootedItem,
        from: &str,
        chest: bool,
        now: i64,
    ) -> Option<Uuid> {
        if mob_source(from) {
            return None;
        }
        let source = self.origin(from, chest);
        if source.is_none() && !local {
            return None;
        }
        // Keep the local inventory half private until its world echo identifies it.
        let origin = source.unwrap_or(LootKind::Objective);
        if origin == LootKind::Chest {
            self.chest(now, false);
        }
        let local_pair = local.then(Uuid::new_v4);
        let mut pickup = Pickup {
            awaiting_source: source.is_none(),
            local_pair,
            key: player.trim().to_lowercase(),
            local,
            trash: false,
            combat_at_pickup: self
                .last_combat_ms
                .is_some_and(|t| (0..=COMBAT_WINDOW_MS).contains(&now.saturating_sub(t))),
            loot: ZvzLoot {
                player_name: player.to_owned(),
                item,
                source: origin,
                looted_from: clean(Some(from)),
                looted_in_combat: false,
                is_ally: false,
            },
        };
        pickup.classify(origin);
        self.looters.insert(pickup.key.clone());
        self.pickups.push(pickup);
        self.changed();
        local_pair
    }

    // The verified inventory insertion and the named world pickup can arrive
    // in either order. The second message can identify an anonymous container
    // without adding another stack or moving the original combat window.
    pub fn reconcile_source(&mut self, pair: Uuid, from: &str, chest: bool, now: i64) {
        if mob_source(from) {
            if let Some(index) = self.pickups.iter().rposition(|p| p.local_pair == Some(pair)) {
                self.pickups.remove(index);
                self.changed();
            }
            return;
        }
        let Some(origin) = self.origin(from, chest) else {
            return;
        };
        let Some(pickup) = self.pickups.iter_mut().rev().find(|p| p.local_pair == Some(pair)) else {
            return;
        };
        if !pickup.awaiting_source && pickup.loot.source != LootKind::Objective {
            return;
        }
        pickup.awaiting_source = false;
        pickup.loot.looted_from = clean(Some(from));
        pickup.classify(origin);
        if origin == LootKind::Chest {
            self.chest(now, false);
        }
        self.changed();
    }

    pub fn price(&mut self, id: &str, quality: u8, unit: i64) {
        let mut changed = false;
        for pickup in &mut self.pickups {
            let item = &mut pickup.loot.item;
            if item.item_id == id && item.quality == quality && item.estimated_unit_value != unit {
                item.estimated_unit_value = unit;
                changed = true;
            }
        }
        if changed {
            self.changed();
        }
    }

    pub fn discard(&mut self, old: &(String, u8)) {
        self.pickups
            .retain(|p| p.loot.item.item_id != old.0 || p.loot.item.quality != old.1);
        self.changed();
    }

    pub fn resolve(
        &mut self,
        old: &(String, u8),
        id: &str,
        quality: u8,
        en: &str,
        es: &str,
        enchantment: u8,
    ) {
        let mut changed = false;
        for pickup in &mut self.pickups {
            let item = &mut pickup.loot.item;
            if item.item_id == old.0 && item.quality == old.1 {
                item.item_id = id.to_owned();
                item.name_en = en.to_owned();
                item.name_es = es.to_owned();
                item.quality = quality;
                item.enchantment = enchantment;
                pickup.classify(pickup.loot.source);
                changed = true;
            }
        }
        if changed {
            self.changed();
        }
    }

    pub fn snapshot(&self) -> ZvzSnapshot {
        let mut guild_loot = Vec::new();
        let mut external_loot = Vec::new();
        for pickup in &self.pickups {
            if pickup.awaiting_source || (self.anti_trash && pickup.trash) {
                continue;
            }
            match self.classify_membership(pickup) {
                ScopeMembership::Guild => {
                    let mut row = pickup.loot.clone();
                    row.is_ally = false;
                    guild_loot.push(row);
                }
                ScopeMembership::Ally => {
                    let mut row = pickup.loot.clone();
                    row.is_ally = true;
                    guild_loot.push(row);
                }
                ScopeMembership::External => {
                    let mut row = pickup.loot.clone();
                    row.is_ally = false;
                    row.looted_in_combat = false;
                    external_loot.push(row);
                }
            }
        }
        ZvzSnapshot {
            session_id: self.session_id.clone(),
            revision: self.revision,
            scope: self.scope,
            guild_name: self.guild_name().map(str::to_owned),
            alliance_name: self.alliance_name().map(str::to_owned),
            roster_count: self.guild.roster.len(),
            anti_trash: self.anti_trash,
            chests_opened: self.chests_opened,
            objectives: self.chests_opened,
            guild_loot,
            external_loot,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ScopeMembership {
    Guild,
    Ally,
    External,
}
