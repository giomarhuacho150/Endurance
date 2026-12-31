use std::collections::{BTreeMap, HashMap, HashSet};

use serde::{Deserialize, Serialize};

use super::chest_items::chest_item_id;
use super::nontradable::{nontradable, Nontradable};
use crate::economy::chest_parser::{normalize_key, parse_timestamp_epoch, ChestLogEntry, ExternalLootEvent};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AuditItemStatus {
    Deposited,
    LostOnDeath,
    Resolved,
    Missing,
}

impl AuditItemStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Deposited => "deposited",
            Self::LostOnDeath => "lost_on_death",
            Self::Resolved => "resolved",
            Self::Missing => "missing",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CallerLootBatch {
    pub caller_name: String,
    pub events: Vec<ExternalLootEvent>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MergedLootEvent {
    pub timestamp: String,
    pub epoch_secs: Option<i64>,
    pub player: String,
    pub item_id: Option<String>,
    pub item_name: String,
    pub enchantment: u8,
    #[serde(default)]
    pub quality: u8,
    pub quantity: i64,
    pub looted_from: Option<String>,
    pub estimated_value: i64,
    pub caller_sources: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MergeSummary {
    pub total_raw_events: usize,
    pub deduplicated_events: usize,
    pub merged_events_count: usize,
    pub callers: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DeathLossEntry {
    pub player: String,
    pub item_id: Option<String>,
    pub item_name: String,
    pub enchantment: u8,
    #[serde(default)]
    pub quality: u8,
    pub quantity: i64,
    pub kill_event_id: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ManualResolution {
    pub player: String,
    /// Can be an item_key ("item_name@ench"), item_name, or item_id.
    pub item_key: String,
    pub quantity: i64,
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditInput {
    pub caller_batches: Vec<CallerLootBatch>,
    pub chest_entries: Vec<ChestLogEntry>,
    #[serde(default)]
    pub death_losses: Vec<DeathLossEntry>,
    #[serde(default)]
    pub resolutions: Vec<ManualResolution>,
    #[serde(default)]
    pub guild_members: Vec<String>,
    #[serde(default)]
    pub price_overrides: HashMap<String, i64>,
    #[serde(default = "default_dedupe_window")]
    pub dedupe_window_secs: i64,
}

fn default_dedupe_window() -> i64 {
    5
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AuditItemRecord {
    pub item_key: String,
    pub player_name: String,
    pub item_name: String,
    pub item_id: Option<String>,
    #[serde(default)]
    pub clearing_sweep: bool,
    pub enchantment: u8,
    #[serde(default)]
    pub quality: u8,
    pub quantity_looted: i64,
    pub quantity_deposited: i64,
    pub quantity_withdrawn: i64,
    pub quantity_lost_on_death: i64,
    pub quantity_resolved: i64,
    pub quantity_missing: i64,
    pub estimated_unit_value: i64,
    pub estimated_missing_value: i64,
    pub status: AuditItemStatus,
    pub caller_sources: Vec<String>,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SuspiciousWithdrawal {
    pub player_name: String,
    pub item_name: String,
    #[serde(default)]
    pub item_id: Option<String>,
    #[serde(default)]
    pub clearing_sweep: bool,
    pub enchantment: u8,
    #[serde(default)]
    pub quality: u8,
    pub net_withdrawn: i64,
    pub timestamp: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlayerAuditSummary {
    pub player_name: String,
    pub in_guild_roster: bool,
    pub total_looted: i64,
    pub total_deposited: i64,
    pub total_lost_on_death: i64,
    pub total_resolved: i64,
    pub total_missing: i64,
    pub estimated_missing_silver: i64,
    pub suspicious_withdrawals_count: usize,
    pub status: AuditItemStatus,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct AuditStatusCounts {
    pub deposited: usize,
    pub lost_on_death: usize,
    pub resolved: usize,
    pub missing: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AuditReport {
    pub merge_summary: MergeSummary,
    /// Personal pickups do not change the accounting mode of a chest-only log.
    #[serde(default)]
    pub chest_only: bool,
    pub items: Vec<AuditItemRecord>,
    pub players: Vec<PlayerAuditSummary>,
    pub suspicious_withdrawals: Vec<SuspiciousWithdrawal>,
    pub counts_by_status: AuditStatusCounts,
    pub total_estimated_missing_silver: i64,
    #[serde(default)]
    pub nontradable_by_player: Vec<PersonalLoot>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PersonalLoot {
    pub player_name: String,
    pub bags: i64,
    pub tomes: i64,
    pub silver: i64,
}

fn trash_item(id: Option<&str>, name: &str) -> bool {
    if crate::api::catalog::trash_display_names(id.unwrap_or(name)).is_some() {
        return true;
    }
    let label = normalize_key(name);
    let tier = |s: &str| matches!(s.as_bytes(), [b't', b'1'..=b'8']);
    label == "basura" || label == "trash"
        || label.strip_prefix("basura ").is_some_and(tier)
        || label.strip_suffix(" trash").is_some_and(tier)
}

fn personal_item(id: Option<&str>, name: &str) -> Option<Nontradable> {
    if let Some(id) = id.filter(|id| !id.trim().is_empty() && !id.starts_with("ITEM_")) {
        return nontradable(id);
    }
    // Older log formats can put the UniqueName in the item name column.
    nontradable(name).or_else(|| {
        let name = normalize_key(name);
        if name.starts_with("bolsa de plata ") || name.ends_with(" bag of silver") {
            return chest_item_id(&name, 0).as_deref().and_then(nontradable);
        }
        None
    })
}

pub fn make_item_key(item_name: &str, enchantment: u8) -> String {
    super::chest_items::item_key(item_name, enchantment)
}

fn graded_key(base: &str, quality: u8) -> String {
    if quality == 0 { base.to_owned() } else { format!("{base}#q{quality}") }
}

/// Merges external loot logs from multiple callers, deduplicating identical pickups
/// observed by different callers within `dedupe_window_secs`.
pub fn merge_caller_logs(
    batches: &[CallerLootBatch],
    dedupe_window_secs: i64,
) -> (Vec<MergedLootEvent>, MergeSummary) {
    let window = dedupe_window_secs.max(0);
    let mut merged: Vec<MergedLootEvent> = Vec::new();
    // Restrict cross-caller comparisons to the same player, stack size and
    // enchantment. The normal single-caller live feed needs no comparisons.
    let mut candidates: HashMap<(String, i64, u8), Vec<usize>> = HashMap::new();
    let mut total_raw_events = 0usize;
    let mut deduplicated_events = 0usize;
    let mut callers_seen = Vec::new();
    let mut callers_set = HashSet::new();

    for batch in batches {
        let caller = if batch.caller_name.trim().is_empty() {
            "Caller".to_string()
        } else {
            batch.caller_name.trim().to_string()
        };
        if callers_set.insert(normalize_key(&caller)) {
            callers_seen.push(caller.clone());
        }

        for ev in batch.events.iter().filter(|ev| ev.quantity > 0) {
            total_raw_events = total_raw_events.saturating_add(1);
            let ev_caller = if ev.caller_source.trim().is_empty() {
                caller.clone()
            } else {
                ev.caller_source.trim().to_string()
            };
            if callers_set.insert(normalize_key(&ev_caller)) {
                callers_seen.push(ev_caller.clone());
            }

            let ev_player = normalize_key(&ev.player);
            let ev_item_key = make_item_key(&ev.item_name, ev.enchantment);
            let ev_from = ev.looted_from.as_deref().map(normalize_key);

            let indices = candidates.entry((ev_player, ev.quantity, ev.enchantment)).or_default();
            let matching_idx = if callers_set.len() == 1 { None } else {
                indices.iter().copied().find(|&idx| {
                let Some(existing) = merged.get(idx) else { return false };
                // Never collapse two events from the same caller (a player can loot two stacks).
                if existing
                    .caller_sources
                    .iter()
                    .any(|c| normalize_key(c) == normalize_key(&ev_caller))
                {
                    return false;
                }
                // Tradable and bound tomes can share a localized display name.
                if personal_item(existing.item_id.as_deref(), &existing.item_name)
                    != personal_item(ev.item_id.as_deref(), &ev.item_name)
                {
                    return false;
                }
                let same_item = make_item_key(&existing.item_name, existing.enchantment)
                    == ev_item_key
                    || (existing.item_id.is_some()
                        && existing.item_id.as_deref().map(normalize_key)
                            == ev.item_id.as_deref().map(normalize_key));
                if !same_item || (existing.quality != 0 && ev.quality != 0 && existing.quality != ev.quality) {
                    return false;
                }
                let same_from = existing.looted_from.as_deref().map(normalize_key) == ev_from
                    || existing.looted_from.is_none()
                    || ev_from.is_none();
                if !same_from {
                    return false;
                }

                match (existing.epoch_secs, ev.epoch_secs) {
                    (Some(a), Some(b)) => a.abs_diff(b) <= window as u64,
                    _ => existing.timestamp == ev.timestamp,
                }
            })};

            if let Some(target) = matching_idx.and_then(|idx| merged.get_mut(idx)) {
                deduplicated_events = deduplicated_events.saturating_add(1);
                target.caller_sources.push(ev_caller);
                if target.item_id.is_none() && ev.item_id.is_some() {
                    target.item_id = ev.item_id.clone();
                }
                if target.quality == 0 {
                    target.quality = ev.quality.min(5);
                }
                if target.estimated_value == 0 && ev.estimated_value > 0 {
                    target.estimated_value = ev.estimated_value;
                }
            } else {
                indices.push(merged.len());
                merged.push(MergedLootEvent {
                    timestamp: ev.timestamp.clone(),
                    epoch_secs: ev.epoch_secs,
                    player: ev.player.clone(),
                    item_id: ev.item_id.clone(),
                    item_name: ev.item_name.clone(),
                    enchantment: ev.enchantment,
                    quality: ev.quality.min(5),
                    quantity: ev.quantity,
                    looted_from: ev.looted_from.clone(),
                    estimated_value: ev.estimated_value,
                    caller_sources: vec![ev_caller],
                });
            }
        }
    }

    let summary = MergeSummary {
        total_raw_events,
        deduplicated_events,
        merged_events_count: merged.len(),
        callers: callers_seen,
    };

    (merged, summary)
}

#[derive(Default)]
struct LootBucket {
    player_display: String,
    item_display: String,
    item_id: Option<String>,
    enchantment: u8,
    quality: u8,
    quantity_looted: i64,
    estimated_unit_value: i64,
    caller_sources: Vec<String>,
}

#[derive(Default)]
struct ChestBucket {
    player_display: String,
    item_display: String,
    enchantment: u8,
    quality: u8,
    deposited: i64,
    withdrawn: i64,
    has_regular_withdrawal: bool,
    last_withdrawal_ts: String,
}

/// Runs the Anti-Rats cross-referencing audit across multi-caller loot logs,
/// in-game chest logs, verified death losses, and manual officer resolutions.
pub fn run_audit(input: &AuditInput) -> AuditReport {
    let (merged_events, merge_summary) =
        merge_caller_logs(&input.caller_batches, input.dedupe_window_secs);

    let roster_set: HashSet<String> = input
        .guild_members
        .iter()
        .map(|m| normalize_key(m))
        .filter(|m| !m.is_empty())
        .collect();

    // 1. Aggregate merged loot per (player_norm, item_key).
    let mut loot_map: BTreeMap<(String, String), LootBucket> = BTreeMap::new();
    let mut personal = BTreeMap::<String, PersonalLoot>::new();
    let mut grades = HashMap::<(String, String), HashSet<u8>>::new();
    for ev in &merged_events {
        let p_key = normalize_key(&ev.player);
        if trash_item(ev.item_id.as_deref(), &ev.item_name) {
            continue;
        }
        if let Some(bound) = personal_item(ev.item_id.as_deref(), &ev.item_name) {
            let row = personal.entry(p_key).or_insert_with(|| PersonalLoot {
                player_name: ev.player.trim().to_owned(), ..Default::default()
            });
            match bound {
                Nontradable::SilverBag(unit) => {
                    row.bags = row.bags.saturating_add(ev.quantity);
                    row.silver = row.silver.saturating_add(unit.saturating_mul(ev.quantity));
                }
                Nontradable::Tome => row.tomes = row.tomes.saturating_add(ev.quantity),
            }
            continue;
        }
        let known = ev.item_id.as_deref().and_then(super::chest_items::localized_loot_names);
        let name = known.as_ref().map_or(ev.item_name.as_str(), |(_, es)| es.as_str());
        let base = make_item_key(name, ev.enchantment);
        let i_key = graded_key(&base, ev.quality);
        grades.entry((p_key.clone(), base)).or_default().insert(ev.quality);
        let bucket = loot_map
            .entry((p_key, i_key))
            .or_insert_with(|| LootBucket {
                player_display: ev.player.clone(),
                item_display: ev.item_name.clone(),
                item_id: ev.item_id.clone(),
                enchantment: ev.enchantment,
                quality: ev.quality,
                ..Default::default()
            });
        bucket.quantity_looted = bucket.quantity_looted.saturating_add(ev.quantity);
        if bucket.item_id.is_none() && ev.item_id.is_some() {
            bucket.item_id = ev.item_id.clone();
        }
        if bucket.estimated_unit_value == 0 && ev.estimated_value > 0 {
            bucket.estimated_unit_value = ev.estimated_value;
        }
        for src in &ev.caller_sources {
            if !bucket.caller_sources.contains(src) {
                bucket.caller_sources.push(src.clone());
            }
        }
    }

    // 2. Aggregate chest log deposits and withdrawals per (player_norm, item_key).
    let mut chest_map: BTreeMap<(String, String), ChestBucket> = BTreeMap::new();
    for entry in &input.chest_entries {
        if trash_item(None, &entry.item_name) || personal_item(None, &entry.item_name).is_some() {
            continue;
        }
        let p_key = normalize_key(&entry.player);
        let base = make_item_key(&entry.item_name, entry.enchantment);
        // Keep pre-quality external logs usable. Never let a cheap quality
        // clear a known higher one, or credit an ambiguous deposit twice.
        let mut quality = entry.quality.min(5);
        if let Some(known) = grades.get(&(p_key.clone(), base.clone())) {
            if known.len() == 1 && (quality == 0 || known.contains(&0)) {
                quality = known.iter().copied().next().unwrap_or_default();
            }
        }
        let i_key = graded_key(&base, quality);
        let bucket = chest_map
            .entry((p_key, i_key))
            .or_insert_with(|| ChestBucket {
                player_display: entry.player.clone(),
                item_display: entry.item_name.clone(),
                enchantment: entry.enchantment,
                quality,
                ..Default::default()
            });
        if entry.amount > 0 {
            bucket.deposited = bucket.deposited.saturating_add(entry.amount);
        } else if entry.amount < 0 {
            bucket.has_regular_withdrawal |= !entry.clearing_sweep;
            bucket.withdrawn = bucket.withdrawn.saturating_add(entry.amount.saturating_abs());
            if bucket.last_withdrawal_ts.is_empty() || parse_timestamp_epoch(&entry.timestamp)
                > parse_timestamp_epoch(&bucket.last_withdrawal_ts) {
                bucket.last_withdrawal_ts.clone_from(&entry.timestamp);
            }
        }
    }

    // Detect suspicious net withdrawals from the chest tab.
    let mut suspicious_withdrawals = Vec::new();
    let mut suspicious_count_by_player: HashMap<String, usize> = HashMap::new();
    for ((p_key, _), cb) in &chest_map {
        if cb.withdrawn > cb.deposited {
            let net_w = cb.withdrawn.saturating_sub(cb.deposited);
            suspicious_withdrawals.push(SuspiciousWithdrawal {
                player_name: cb.player_display.clone(),
                item_name: cb.item_display.clone(),
                item_id: chest_item_id(&cb.item_display, cb.enchantment),
                clearing_sweep: !cb.has_regular_withdrawal,
                enchantment: cb.enchantment,
                quality: cb.quality,
                net_withdrawn: net_w,
                timestamp: cb.last_withdrawal_ts.clone(),
            });
            let count = suspicious_count_by_player.entry(p_key.clone()).or_default();
            *count = count.saturating_add(1);
        }
    }

    // A death may be identified by name and ID, or may predate quality
    // support. Both references spend the same quantity exactly once.
    let mut losses: Vec<_> = input.death_losses.iter().map(|loss| loss.quantity.max(0)).collect();
    let mut loss_index: HashMap<(String, String), Vec<usize>> = HashMap::new();
    for (index, loss) in input.death_losses.iter().enumerate() {
        for name in std::iter::once(loss.item_name.as_str()).chain(loss.item_id.as_deref()) {
            let key = (normalize_key(&loss.player), make_item_key(name, loss.enchantment));
            loss_index.entry(key).or_default().push(index);
        }
    }

    // 4. Aggregate manual resolutions per (player_norm, normalized_target_key).
    let mut resolution_map: HashMap<(String, String), (i64, Vec<String>)> = HashMap::new();
    for res in &input.resolutions {
        if res.quantity <= 0 {
            continue;
        }
        let p_key = normalize_key(&res.player);
        let target_key = normalize_key(&res.item_key);
        let entry = resolution_map.entry((p_key, target_key)).or_default();
        entry.0 = entry.0.saturating_add(res.quantity);
        if !res.note.trim().is_empty() {
            entry.1.push(res.note.trim().to_string());
        }
    }

    // Normalized price override map
    let price_overrides_norm: HashMap<String, i64> = input
        .price_overrides
        .iter()
        .map(|(k, v)| (normalize_key(k), (*v).max(0)))
        .collect();

    // 5. Cross-reference every looted bucket.
    let mut items = Vec::with_capacity(loot_map.len());
    let mut counts_by_status = AuditStatusCounts::default();
    let mut total_estimated_missing_silver = 0i64;
    let mut player_acc: BTreeMap<String, PlayerAuditSummary> = BTreeMap::new();

    // Include unmatched deposits (and chest-only players) in a mixed review.
    // Net withdrawals are separate evidence, counted as missing only when
    // no pickup data was supplied, as in older standalone audits.
    let standalone = loot_map.is_empty();
    for ((p_key, i_key), cb) in &chest_map {
        if !loot_map.contains_key(&(p_key.clone(), i_key.clone())) {
            let net_dep = (cb.deposited.saturating_sub(cb.withdrawn)).max(0);
            if net_dep == 0 && cb.withdrawn == 0 {
                continue;
            }
            let status = if cb.withdrawn > cb.deposited {
                AuditItemStatus::Missing
            } else {
                AuditItemStatus::Deposited
            };
            let missing_qty = if standalone { (cb.withdrawn.saturating_sub(cb.deposited)).max(0) } else { 0 };
            let unit_val = price_overrides_norm.get(i_key)
                .or_else(|| price_overrides_norm.get(&make_item_key(&cb.item_display, cb.enchantment)))
                .copied().unwrap_or(0);
            if !standalone && cb.withdrawn > cb.deposited {
                // Already listed in suspicious_withdrawals. No second missing row.
                continue;
            }
            let missing_val = missing_qty.saturating_mul(unit_val);
            match status {
                AuditItemStatus::Deposited => counts_by_status.deposited = counts_by_status.deposited.saturating_add(1),
                AuditItemStatus::Missing => counts_by_status.missing = counts_by_status.missing.saturating_add(1),
                _ => {}
            }
            total_estimated_missing_silver =
                total_estimated_missing_silver.saturating_add(missing_val);

            items.push(AuditItemRecord {
                item_key: i_key.clone(),
                player_name: cb.player_display.clone(),
                item_name: cb.item_display.clone(),
                item_id: chest_item_id(&cb.item_display, cb.enchantment),
                clearing_sweep: cb.withdrawn > cb.deposited && !cb.has_regular_withdrawal,
                enchantment: cb.enchantment,
                quality: cb.quality,
                quantity_looted: 0,
                quantity_deposited: net_dep,
                quantity_withdrawn: cb.withdrawn,
                quantity_lost_on_death: 0,
                quantity_resolved: 0,
                quantity_missing: missing_qty,
                estimated_unit_value: unit_val,
                estimated_missing_value: missing_val,
                status,
                caller_sources: Vec::new(),
                notes: (cb.withdrawn > cb.deposited)
                    .then(|| "Retiro neto sin respaldo".to_string()),
            });

            let p_summary = player_acc.entry(p_key.clone()).or_insert_with(|| {
                PlayerAuditSummary {
                    player_name: cb.player_display.clone(),
                    in_guild_roster: roster_set.is_empty() || roster_set.contains(p_key),
                    total_looted: 0,
                    total_deposited: 0,
                    total_lost_on_death: 0,
                    total_resolved: 0,
                    total_missing: 0,
                    estimated_missing_silver: 0,
                    suspicious_withdrawals_count: *suspicious_count_by_player
                        .get(p_key)
                        .unwrap_or(&0),
                    status: AuditItemStatus::Deposited,
                }
            });
            p_summary.total_deposited = p_summary.total_deposited.saturating_add(net_dep);
            p_summary.total_missing = p_summary.total_missing.saturating_add(missing_qty);
            p_summary.estimated_missing_silver =
                p_summary.estimated_missing_silver.saturating_add(missing_val);
            if p_summary.total_missing > 0 {
                p_summary.status = AuditItemStatus::Missing;
            }
        }
    }

    for ((p_key, i_key), loot) in loot_map {
        let (raw_dep, raw_withdrawn) = chest_map
            .get(&(p_key.clone(), i_key.clone()))
            .map(|c| (c.deposited, c.withdrawn))
            .unwrap_or((0, 0));
        let net_deposited = (raw_dep.saturating_sub(raw_withdrawn)).max(0);

        let covered_by_deposit = loot.quantity_looted.min(net_deposited);
        let rem_after_deposit = loot.quantity_looted.saturating_sub(covered_by_deposit);
        let mut covered_by_death = 0i64;
        for name in std::iter::once(loot.item_display.as_str()).chain(loot.item_id.as_deref()) {
            let key = (p_key.clone(), make_item_key(name, loot.enchantment));
            for &idx in loss_index.get(&key).into_iter().flatten() {
                let (Some(loss), Some(remaining)) = (input.death_losses.get(idx), losses.get_mut(idx)) else {
                    continue;
                };
                let quality = loss.quality;
                if quality > 0 && loot.quality > 0 && quality != loot.quality {
                    continue;
                }
                let used = (*remaining).min(rem_after_deposit.saturating_sub(covered_by_death));
                *remaining = remaining.saturating_sub(used);
                covered_by_death = covered_by_death.saturating_add(used);
            }
        }
        let rem_after_death = rem_after_deposit.saturating_sub(covered_by_death);

        // A bare name may cover several enchantments. Allocate only the
        // outstanding debt after deposits and deaths, then carry any balance.
        let mut covered_by_resolution = 0i64;
        let mut notes_vec = Vec::new();
        let base = make_item_key(&loot.item_display, loot.enchantment);
        let candidates = std::iter::once(i_key.clone())
            .chain(std::iter::once(base.clone()))
            .chain(loot.item_id.as_deref().map(normalize_key))
            .chain(std::iter::once(normalize_key(&loot.item_display)));
        for key in candidates {
            let needed = rem_after_death.saturating_sub(covered_by_resolution);
            if needed == 0 {
                break;
            }
            if let Some((qty, notes)) = resolution_map.get_mut(&(p_key.clone(), key)) {
                let used = needed.min(*qty);
                if used > 0 {
                    covered_by_resolution = covered_by_resolution.saturating_add(used);
                    *qty = qty.saturating_sub(used);
                    notes_vec.extend(notes.iter().cloned());
                }
            }
        }
        let missing = rem_after_death.saturating_sub(covered_by_resolution);

        let status = if missing > 0 {
            counts_by_status.missing = counts_by_status.missing.saturating_add(1);
            AuditItemStatus::Missing
        } else if covered_by_resolution > 0 {
            counts_by_status.resolved = counts_by_status.resolved.saturating_add(1);
            AuditItemStatus::Resolved
        } else if covered_by_death > 0 {
            counts_by_status.lost_on_death = counts_by_status.lost_on_death.saturating_add(1);
            AuditItemStatus::LostOnDeath
        } else {
            counts_by_status.deposited = counts_by_status.deposited.saturating_add(1);
            AuditItemStatus::Deposited
        };

        let unit_value = loot
            .item_id
            .as_deref()
            .and_then(|id| price_overrides_norm.get(&normalize_key(id)).copied())
            .or_else(|| price_overrides_norm.get(&i_key).copied())
            .or_else(|| price_overrides_norm.get(&base).copied())
            .or_else(|| price_overrides_norm.get(&normalize_key(&loot.item_display)).copied())
            .unwrap_or(loot.estimated_unit_value);
        let estimated_missing_value = missing.saturating_mul(unit_value);
        total_estimated_missing_silver =
            total_estimated_missing_silver.saturating_add(estimated_missing_value);

        let notes = if notes_vec.is_empty() {
            None
        } else {
            Some(notes_vec.join("; "))
        };

        let p_summary = player_acc.entry(p_key.clone()).or_insert_with(|| {
            PlayerAuditSummary {
                player_name: loot.player_display.clone(),
                in_guild_roster: roster_set.is_empty() || roster_set.contains(&p_key),
                total_looted: 0,
                total_deposited: 0,
                total_lost_on_death: 0,
                total_resolved: 0,
                total_missing: 0,
                estimated_missing_silver: 0,
                suspicious_withdrawals_count: *suspicious_count_by_player
                    .get(&p_key)
                    .unwrap_or(&0),
                status: AuditItemStatus::Deposited,
            }
        });

        p_summary.total_looted = p_summary.total_looted.saturating_add(loot.quantity_looted);
        p_summary.total_deposited = p_summary.total_deposited.saturating_add(covered_by_deposit);
        p_summary.total_lost_on_death = p_summary.total_lost_on_death.saturating_add(covered_by_death);
        p_summary.total_resolved = p_summary.total_resolved.saturating_add(covered_by_resolution);
        p_summary.total_missing = p_summary.total_missing.saturating_add(missing);
        p_summary.estimated_missing_silver = p_summary
            .estimated_missing_silver
            .saturating_add(estimated_missing_value);

        // Priority order for player-level status: Missing > Resolved > LostOnDeath > Deposited
        p_summary.status = match (p_summary.status, status) {
            (AuditItemStatus::Missing, _) | (_, AuditItemStatus::Missing) => {
                AuditItemStatus::Missing
            }
            (AuditItemStatus::Resolved, _) | (_, AuditItemStatus::Resolved) => {
                AuditItemStatus::Resolved
            }
            (AuditItemStatus::LostOnDeath, _) | (_, AuditItemStatus::LostOnDeath) => {
                AuditItemStatus::LostOnDeath
            }
            _ => AuditItemStatus::Deposited,
        };

        let resolved_item_id = loot
            .item_id
            .filter(|id| {
                let clean = id.trim();
                !clean.is_empty() && !clean.to_ascii_uppercase().starts_with("ITEM_")
            })
            .or_else(|| chest_item_id(&loot.item_display, loot.enchantment));

        items.push(AuditItemRecord {
            item_key: i_key,
            player_name: loot.player_display,
            item_id: resolved_item_id,
            item_name: loot.item_display,
            clearing_sweep: false,
            enchantment: loot.enchantment,
            quality: loot.quality,
            quantity_looted: loot.quantity_looted,
            quantity_deposited: net_deposited,
            quantity_withdrawn: raw_withdrawn,
            quantity_lost_on_death: covered_by_death,
            quantity_resolved: covered_by_resolution,
            quantity_missing: missing,
            estimated_unit_value: unit_value,
            estimated_missing_value,
            status,
            caller_sources: loot.caller_sources,
            notes,
        });
    }

    // A player can appear only in the chest log. Include them in the list,
    // without adding them to the party or inventing a missing pickup.
    for withdrawal in &suspicious_withdrawals {
        let key = normalize_key(&withdrawal.player_name);
        let player = player_acc.entry(key.clone()).or_insert_with(|| PlayerAuditSummary {
            player_name: withdrawal.player_name.clone(),
            in_guild_roster: roster_set.is_empty() || roster_set.contains(&key),
            total_looted: 0,
            total_deposited: 0,
            total_lost_on_death: 0,
            total_resolved: 0,
            total_missing: 0,
            estimated_missing_silver: 0,
            suspicious_withdrawals_count: suspicious_count_by_player.get(&key).copied().unwrap_or_default(),
            status: AuditItemStatus::Missing,
        });
        player.status = AuditItemStatus::Missing;
    }

    // Sort items: Missing first, then highest estimated missing silver, then player name.
    items.sort_by(|a, b| {
        let rank = |s: AuditItemStatus| match s {
            AuditItemStatus::Missing => 0,
            AuditItemStatus::Resolved => 1,
            AuditItemStatus::LostOnDeath => 2,
            AuditItemStatus::Deposited => 3,
        };
        rank(a.status)
            .cmp(&rank(b.status))
            .then_with(|| b.estimated_missing_value.cmp(&a.estimated_missing_value))
            .then_with(|| a.player_name.cmp(&b.player_name))
            .then_with(|| a.item_name.cmp(&b.item_name))
    });

    let mut players: Vec<PlayerAuditSummary> = player_acc.into_values().collect();
    players.sort_by(|a, b| {
        b.total_missing
            .cmp(&a.total_missing)
            .then_with(|| b.estimated_missing_silver.cmp(&a.estimated_missing_silver))
            .then_with(|| a.player_name.cmp(&b.player_name))
    });

    AuditReport {
        merge_summary,
        chest_only: standalone,
        nontradable_by_player: personal.into_values().collect(),
        items,
        players,
        suspicious_withdrawals,
        counts_by_status,
        total_estimated_missing_silver,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::economy::chest_parser::{parse_chest_log, parse_external_loot_log};

    #[test]
    fn quoted_albion_pages_match_live_loot_in_the_utc_window() {
        use crate::economy::chest_parser::{parse_chest_log_filtered, ChestTimeFilter};
        let chest = parse_chest_log_filtered(
            include_str!("../../../tests/fixtures/chest.tsv"),
            &ChestTimeFilter::RangeUtc {
                start: Some("2026-12-04 05:47:11".into()),
                end: Some("2026-12-04 05:47:26".into()),
            },
        );
        assert!(chest.warnings.is_empty());
        assert_eq!((chest.total_deposits, chest.total_withdrawals), (6, 1));
        assert_eq!(chest.entries[0].timestamp, "2026-12-04 05:47:26");
        assert_eq!(chest.entries[2].raw_line, 6);
        let loot = parse_external_loot_log(
            "timestamp,player,item_name,quantity,enchantment,quality
2026-12-04 05:40:00,ex0n1xz,Tu\u{301}nica de clerigo del anciano,3,2,4
2026-12-04 05:41:00,KAELEN,Espada tallada del anciano,1,2,4
2026-12-04 05:42:00,Miriel,Elder’s Holy Staff,1,2,3", "Live");
        let report = run_audit(&AuditInput {
            caller_batches: vec![CallerLootBatch { caller_name: "Live".into(), events: loot.events }],
            chest_entries: chest.entries, death_losses: vec![], resolutions: vec![],
            guild_members: vec![], price_overrides: HashMap::new(), dedupe_window_secs: 5,
        });
        assert_eq!(report.items.len(), 3);
        assert!(report.players.iter().all(|p| p.total_looted > 0 && p.total_missing == 0));
        assert!(report.suspicious_withdrawals.is_empty());
    }

    #[test]
    fn nontradable_stacks_are_deduplicated_per_player_and_never_owed() {
        let log = "timestamp,player,item_name,quantity,item_id,estimated_value\n\
            2026-12-31 23:56:00,Mara,Bag,2,T4_SILVERBAG_NONTRADABLE,99999\n\
            2026-12-31 23:56:10,mara,Tome,1,T4_SKILLBOOK_NONTRADABLE,88888\n\
            2026-12-31 23:56:20,Tao,T6_SILVERBAG_NONTRADABLE,3,,0\n\
            2026-12-31 23:56:30,Tao,Bolsa de plata del experto,1,,0\n\
            2026-12-31 23:56:40,Mara,Tome,1,T4_SKILLBOOK_STANDARD,100";
        let input = AuditInput {
            caller_batches: ["A", "B"].into_iter().map(|name| CallerLootBatch {
                caller_name: name.to_owned(), events: parse_external_loot_log(log, name).events,
            }).collect(),
            chest_entries: parse_chest_log("Date\tPlayer\tItem\tEnchantment\tQuality\tAmount\n2026-12-31 23:59:00\tTao\tT6_SILVERBAG_NONTRADABLE\t0\t1\t-3").entries,
            death_losses: vec![], resolutions: vec![], guild_members: vec![],
            price_overrides: HashMap::new(), dedupe_window_secs: 5,
        };
        let report = run_audit(&input);
        assert_eq!(report.merge_summary.deduplicated_events, 5);
        assert_eq!(report.nontradable_by_player, [
            PersonalLoot { player_name: "Mara".into(), bags: 2, tomes: 1, silver: 20_000 },
            PersonalLoot { player_name: "Tao".into(), bags: 4, tomes: 0, silver: 170_000 },
        ]);
        assert_eq!(report.items.len(), 1);
        assert_eq!(report.items[0].item_id.as_deref(), Some("T4_SKILLBOOK_STANDARD"));
        assert_eq!(report.counts_by_status.missing, 1);
        assert_eq!(report.total_estimated_missing_silver, 100);
        assert!(report.suspicious_withdrawals.is_empty());
    }

    #[test]
    fn mixed_zvz_grades_net_withdrawals_and_chest_only_names_are_audited_once() {
        let loot = parse_external_loot_log(
            "timestamp,player,item_name,quantity,item_id,quality,estimated_value\n\
            2026-12-31 23:56:00,Mara,Bag,2,T7_BAG,4,70000\n\
            2026-12-31 23:57:00,Mara,Bag,1,T7_BAG,2,50000", "A");
        let chest = parse_chest_log(
            "Date\tPlayer\tItem\tEnchantment\tQuality\tAmount\n\
            2027-01-01 00:01:00\tMara\tBag\t0\t2\t2\n\
            2027-01-01 00:02:00\tMara\tBag\t0\t4\t1\n\
            2027-01-01 00:12:00\tOther\tCape\t1\t3\t-3\n\
            2027-01-01 00:11:00\tOther\tCape\t1\t3\t1\n\
            2027-01-01 00:09:00\tOther\tCape\t1\t3\t-1\n\
            2027-01-01 00:05:00\tScout\tHelm\t0\t1\t1");
        let mut input = AuditInput {
            caller_batches: vec![CallerLootBatch { caller_name: "A".into(), events: loot.events }],
            chest_entries: chest.entries, death_losses: vec![], resolutions: vec![],
            guild_members: vec![], price_overrides: HashMap::new(), dedupe_window_secs: 5,
        };
        let report = run_audit(&input);
        assert_eq!(report.players.len(), 3);
        assert_eq!(report.items.len(), 3);
        let missing = &report.items[0];
        assert_eq!((missing.quality, missing.quantity_missing), (4, 1));
        assert_eq!(report.total_estimated_missing_silver, 70_000);
        assert_eq!(report.suspicious_withdrawals.len(), 1);
        let w = &report.suspicious_withdrawals[0];
        assert_eq!((w.quality, w.net_withdrawn, w.timestamp.as_str()), (3, 3, "2027-01-01 00:12:00"));
        assert_eq!(report.players.iter().find(|p| p.player_name == "Other").unwrap().total_missing, 0);
        input.chest_entries.clear();
        input.death_losses = vec![DeathLossEntry {
            player: "Mara".into(), item_id: Some("T7_BAG".into()), item_name: "Bag".into(),
            enchantment: 0, quantity: 1, kill_event_id: None, quality: 4,
        }];
        let loss = run_audit(&input);
        assert_eq!(loss.players[0].total_lost_on_death, 1);
        assert_eq!(loss.players[0].total_missing, 2);
        assert_eq!(loss.total_estimated_missing_silver, 120_000);
        input.death_losses[0].quality = 0;
        assert_eq!(run_audit(&input).players[0].total_lost_on_death, 1);
    }

    #[test]
    fn same_id_and_different_enchantments_stay_separate_and_a_return_is_consumed_once() {
        let input = |level, source: &str| CallerLootBatch {
            caller_name: source.into(),
            events: parse_external_loot_log(
                &format!("timestamp,player,item_name,quantity,item_id,enchantment\n2026-03-14 20:15:00,Luna,Bag,1,T7_BAG,{level}"),
                source
            ).events,
        };
        let mut audit = AuditInput {
            caller_batches: vec![input(1, "A"), input(2, "B")],
            chest_entries: vec![], death_losses: vec![], guild_members: vec![],
            resolutions: vec![ManualResolution {
                player: "Luna".into(), item_key: "Bag".into(), quantity: 1, note: "Returned".into()
            }],
            price_overrides: HashMap::new(), dedupe_window_secs: 5,
        };
        let report = run_audit(&audit);
        assert_eq!(report.merge_summary.merged_events_count, 2);
        assert_eq!(report.players[0].total_resolved, 1);
        assert_eq!(report.players[0].total_missing, 1);
        audit.resolutions[0].quantity = 2;
        let returned = run_audit(&audit);
        assert_eq!(returned.players[0].total_resolved, 2);
        assert_eq!(returned.players[0].total_missing, 0);
        audit.resolutions[0].quantity = 1;
        audit.chest_entries = parse_chest_log(
            "Date\tPlayer\tItem\tEnchantment\tQuality\tAmount\n2026-03-14 20:15:00\tLuna\tBag\t1\t1\t1"
        ).entries;
        let partial = run_audit(&audit);
        assert_eq!(partial.players[0].total_resolved, 1);
        assert_eq!(partial.players[0].total_deposited, 1);
        assert_eq!(partial.players[0].total_missing, 0);
    }

    #[test]
    fn extreme_withdrawals_never_turn_into_deposits_or_negative_debt() {
        let raw = format!("Date\tPlayer\tItem\tEnchantment\tQuality\tAmount\n2026-03-14 20:15:00\tLuna\tBag\t0\t1\t{}\n2026-03-14 20:15:10\tLuna\tBag\t0\t1\t-9", i64::MIN);
        let chest = parse_chest_log(&raw);
        assert_eq!(chest.total_withdrawals, i64::MAX);
        let report = run_audit(&AuditInput {
            caller_batches: vec![], chest_entries: chest.entries, death_losses: vec![],
            resolutions: vec![], guild_members: vec![], price_overrides: HashMap::new(), dedupe_window_secs: 5,
        });
        assert_eq!(report.players[0].total_missing, i64::MAX);
    }

    #[test]
    fn merges_multi_caller_logs_without_double_counting() {
        let caller1_csv = "\
timestamp_utc;looted_by__alliance;looted_by__guild;looted_by__name;item_id;item_name;quantity;looted_from__alliance;looted_from__guild;looted_from__name
2026-03-14T20:15:00Z;ALLY;WL;Kaelen;T8_2H_CLEAVER_HELL@2;Elder's Carving Sword;1;;;Boss
2026-03-14T20:15:00Z;ALLY;WL;Kaelen;T7_BAG@0;Grandmaster's Bag;1;;;Boss
2026-03-14T20:15:01Z;ALLY;WL;Kaelen;T7_BAG@0;Grandmaster's Bag;1;;;Boss
";
        let caller2_csv = "\
timestamp_utc;looted_by__alliance;looted_by__guild;looted_by__name;item_id;item_name;quantity;looted_from__alliance;looted_from__guild;looted_from__name
2026-03-14T20:15:02Z;ALLY;WL;Kaelen;T8_2H_CLEAVER_HELL@2;Elder's Carving Sword;1;;;Boss
2026-03-14T20:16:00Z;ALLY;WL;Mira;T8_HEAD_PLATE_SET1@1;Elder's Soldier Helmet;1;;;Enemy
";
        let b1 = CallerLootBatch {
            caller_name: "Caller-1".to_string(),
            events: parse_external_loot_log(caller1_csv, "Caller-1").events,
        };
        let b2 = CallerLootBatch {
            caller_name: "Caller-2".to_string(),
            events: parse_external_loot_log(caller2_csv, "Caller-2").events,
        };

        let (merged, summary) = merge_caller_logs(&[b1, b2], 5);
        assert_eq!(summary.total_raw_events, 5);
        // Carving sword within 2 seconds from different caller is deduplicated!
        assert_eq!(summary.deduplicated_events, 1);
        // Two separate bags seen by Caller-1 are NOT collapsed.
        assert_eq!(summary.merged_events_count, 4);
        assert_eq!(merged[0].caller_sources.len(), 2);
    }

    #[test]
    fn audit_classifies_deposited_lost_resolved_missing_and_anti_rat_withdrawal() {
        let loot_csv = "\
timestamp,player,item_name,quantity,item_id,estimated_value
2026-03-14 20:15:00,Kaelen,Elder's Carving Sword,1,T8_2H_CLEAVER_HELL@2,1200000
2026-03-14 20:16:00,Mira,Elder's Shadowcaller,1,T8_MAIN_CURSEDSTAFF_AVALON@1,950000
2026-03-14 20:17:00,Dario,Grandmaster's Bag,2,T7_BAG@0,80000
2026-03-14 20:18:00,RatasPlayer,Elder's Siegebow,1,T8_2H_LONGBOW@3,2500000
";
        let chest_log = "\
Date\tPlayer\tItem\tEnchantment\tQuality\tAmount
2026-03-14 20:30:00\tKaelen\tElder's Carving Sword\t2\t3\t1
2026-03-14 20:31:00\tRatasPlayer\tElder's Siegebow\t3\t2\t1
2026-03-14 20:31:15\tRatasPlayer\tElder's Siegebow\t3\t2\t-1
2026-03-14 20:32:00\tRatasPlayer\tMaster's Cape\t0\t1\t-2
";

        let batch = CallerLootBatch {
            caller_name: "MainCaller".to_string(),
            events: parse_external_loot_log(loot_csv, "MainCaller").events,
        };
        let chest = parse_chest_log(chest_log);

        let input = AuditInput {
            caller_batches: vec![batch],
            chest_entries: chest.entries,
            death_losses: vec![DeathLossEntry {
                player: "Mira".to_string(),
                item_id: Some("T8_MAIN_CURSEDSTAFF_AVALON@1".to_string()),
                item_name: "Elder's Shadowcaller".to_string(),
                enchantment: 1,
                quality: 0,
                quantity: 1,
                kill_event_id: Some(999_001),
            }],
            resolutions: vec![ManualResolution {
                player: "Dario".to_string(),
                item_key: "grandmaster's bag@0".to_string(),
                quantity: 2,
                note: "Pagó equivalente en plata al cofre".to_string(),
            }],
            guild_members: vec![
                "Kaelen".to_string(),
                "Mira".to_string(),
                "Dario".to_string(),
            ],
            price_overrides: HashMap::new(),
            dedupe_window_secs: 5,
        };

        let report = run_audit(&input);
        assert_eq!(report.counts_by_status.deposited, 1);
        assert_eq!(report.counts_by_status.lost_on_death, 1);
        assert_eq!(report.counts_by_status.resolved, 1);
        assert_eq!(report.counts_by_status.missing, 1);
        assert_eq!(report.total_estimated_missing_silver, 2_500_000);

        // RatasPlayer deposited then withdrew Siegebow -> net deposit is 0 -> Missing!
        let rat_item = report
            .items
            .iter()
            .find(|i| i.player_name == "RatasPlayer")
            .expect("RatasPlayer item");
        assert_eq!(rat_item.status, AuditItemStatus::Missing);
        assert_eq!(rat_item.quantity_deposited, 0);
        assert_eq!(rat_item.quantity_withdrawn, 1);
        assert_eq!(rat_item.quantity_missing, 1);

        // Also caught suspicious withdrawal of Master's Cape (-2)
        assert_eq!(report.suspicious_withdrawals.len(), 1);
        assert_eq!(report.suspicious_withdrawals[0].item_name, "Master's Cape");

        // RatasPlayer is not in guild_members roster
        let rat_player = report
            .players
            .iter()
            .find(|p| p.player_name == "RatasPlayer")
            .expect("RatasPlayer summary");
        assert!(!rat_player.in_guild_roster);
    }

    #[test]
    fn post_run_clearing_sweep_never_wipes_officers_real_deposits_when_auto_windowed() {
        use crate::economy::chest_parser::{parse_chest_log_filtered, ChestTimeFilter};

        let raw_chest = "\
\"Fecha\"\t\"Jugador\"\t\"Objeto\"\t\"Encantamiento\"\t\"Calidad\"\t\"Cantidad\"
\"12/29/2026 05:47:03\"\t\"B1gBrian\"\t\"Bolsa del gran maestro\"\t\"1\"\t\"3\"\t\"1\"
\"12/28/2026 05:57:29\"\t\"Ex0n1xz\"\t\"Túnica de clérigo del anciano\"\t\"2\"\t\"4\"\t\"-12\"
\"12/28/2026 05:57:10\"\t\"Ex0n1xz\"\t\"Poción de curación mayor\"\t\"0\"\t\"1\"\t\"-15\"
\"12/28/2026 05:56:41\"\t\"Ex0n1xz\"\t\"Báculo sagrado del anciano\"\t\"2\"\t\"3\"\t\"-10\"
\"12/28/2026 05:56:09\"\t\"Ex0n1xz\"\t\"Botas de guardián del gran maestro\"\t\"1\"\t\"3\"\t\"-10\"
\"12/28/2026 05:47:26\"\t\"Ex0n1xz\"\t\"Túnica de clérigo del anciano\"\t\"2\"\t\"4\"\t\"3\"
\"12/28/2026 05:47:19\"\t\"Kaelen\"\t\"Espada tallada del anciano\"\t\"2\"\t\"4\"\t\"1\"
\"12/28/2026 05:47:12\"\t\"Miriel\"\t\"Báculo sagrado del anciano\"\t\"2\"\t\"3\"\t\"2\"
\"12/28/2026 05:47:04\"\t\"Valen\"\t\"Poción de curación mayor\"\t\"0\"\t\"1\"\t\"5\"
\"12/28/2026 05:46:55\"\t\"Tamar\"\t\"Alabarda del anciano\"\t\"1\"\t\"3\"\t\"1\"
\"12/28/2026 05:46:40\"\t\"Sylva\"\t\"Botas de guardián del gran maestro\"\t\"1\"\t\"3\"\t\"2\"
\"12/28/2026 05:46:23\"\t\"Rookfall\"\t\"Cinturón de cuero del maestro\"\t\"0\"\t\"2\"\t\"4\"
";
        let initial = parse_chest_log(raw_chest);
        let rec_id = initial.recommended_window_id.as_deref().expect("recommended window");
        let rec = initial
            .detected_windows
            .iter()
            .find(|w| w.id == rec_id)
            .expect("matching window");

        let windowed = parse_chest_log_filtered(
            raw_chest,
            &ChestTimeFilter::RangeUtc {
                start: Some(rec.start_utc.clone()),
                end: Some(rec.end_utc.clone()),
            },
        );
        let loot_csv = "\
timestamp,player,item_name,quantity,item_id,enchantment,quality,estimated_value
2026-12-28 05:42:00,Ex0n1xz,Túnica de clérigo del anciano,3,T8_ARMOR_CLOTH_SET2@2,2,4,450000
2026-12-28 05:43:00,Kaelen,Espada tallada del anciano,1,T8_2H_CLEAVER_HELL@2,2,4,900000
";
        let batch = CallerLootBatch {
            caller_name: "En vivo".to_string(),
            events: parse_external_loot_log(loot_csv, "En vivo").events,
        };
        let report = run_audit(&AuditInput {
            caller_batches: vec![batch],
            chest_entries: windowed.entries,
            death_losses: vec![],
            resolutions: vec![],
            guild_members: vec![],
            price_overrides: HashMap::new(),
            dedupe_window_secs: 5,
        });

        // Ex0n1xz's 3 real deposits from Cluster A stay completely intact and accounted for!
        let ex_player = report
            .players
            .iter()
            .find(|p| p.player_name == "Ex0n1xz")
            .expect("Ex0n1xz in audit report");
        assert_eq!(ex_player.total_deposited, 3);
        assert_eq!(ex_player.total_missing, 0);
        assert_eq!(ex_player.status, AuditItemStatus::Deposited);
        assert!(report.suspicious_withdrawals.is_empty());
        assert!(report.players.iter().all(|p| p.player_name != "B1gBrian"));
    }

    #[test]
    fn spanish_chest_audit_resolves_resources_treasures_preserves_live_ids_and_tags_clearing_sweep() {
        let raw_chest = "\
\"Fecha\"\t\"Jugador\"\t\"Objeto\"\t\"Encantamiento\"\t\"Calidad\"\t\"Cantidad\"
\"12/28/2026 05:46:10\"\t\"Kaelen\"\t\"Mineral de runita poco común\"\t\"1\"\t\"1\"\t\"4\"
\"12/28/2026 05:46:12\"\t\"Kaelen\"\t\"Troncos de roble rojo raro\"\t\"2\"\t\"1\"\t\"3\"
\"12/28/2026 05:46:14\"\t\"Kaelen\"\t\"Cáñamo fantasma poco común\"\t\"1\"\t\"1\"\t\"2\"
\"12/28/2026 05:46:16\"\t\"Kaelen\"\t\"Cetro ornamental\"\t\"0\"\t\"1\"\t\"1\"
\"12/28/2026 05:46:18\"\t\"Kaelen\"\t\"Atrapa sueños\"\t\"0\"\t\"1\"\t\"1\"
\"12/28/2026 05:46:20\"\t\"Kaelen\"\t\"Pergamino corrompido\"\t\"0\"\t\"1\"\t\"1\"
\"12/28/2026 05:46:22\"\t\"Kaelen\"\t\"Simple juguete de piedra\"\t\"0\"\t\"1\"\t\"1\"
\"12/28/2026 05:46:24\"\t\"Kaelen\"\t\"Cáliz de sangre\"\t\"0\"\t\"1\"\t\"1\"
\"12/28/2026 05:46:26\"\t\"Kaelen\"\t\"Hueso tallado del experto\"\t\"0\"\t\"1\"\t\"1\"
\"12/28/2026 05:56:00\"\t\"Ex0n1xz\"\t\"Cetro ornamental\"\t\"0\"\t\"1\"\t\"-4\"
\"12/28/2026 05:56:10\"\t\"Ex0n1xz\"\t\"Cáliz de sangre\"\t\"0\"\t\"1\"\t\"-5\"
\"12/28/2026 05:56:20\"\t\"Ex0n1xz\"\t\"Atrapa sueños\"\t\"0\"\t\"1\"\t\"-6\"
";
        let chest = parse_chest_log(raw_chest);
        let loot = parse_external_loot_log(
            "timestamp,player,item_name,quantity,item_id,enchantment,quality,estimated_value\n\
            2026-12-28 05:40:00,Kaelen,Troncos de roble rojo raro,3,T6_WOOD_LEVEL2@2,2,1,5000",
            "En vivo",
        );
        let report = run_audit(&AuditInput {
            caller_batches: vec![CallerLootBatch {
                caller_name: "En vivo".to_string(),
                events: loot.events,
            }],
            chest_entries: chest.entries,
            death_losses: vec![],
            resolutions: vec![],
            guild_members: vec![],
            price_overrides: HashMap::new(),
            dedupe_window_secs: 5,
        });

        let find_id = |name: &str| {
            report
                .items
                .iter()
                .find(|i| i.player_name == "Kaelen" && i.item_name == name)
                .and_then(|i| i.item_id.as_deref())
        };
        assert_eq!(find_id("Mineral de runita poco común"), Some("T6_ORE_LEVEL1@1"));
        assert_eq!(find_id("Troncos de roble rojo raro"), Some("T6_WOOD_LEVEL2@2"));
        assert_eq!(find_id("Cáñamo fantasma poco común"), Some("T8_FIBER_LEVEL1@1"));
        assert_eq!(find_id("Cetro ornamental"), Some("TREASURE_CEREMONIAL_RARITY2"));
        assert_eq!(find_id("Atrapa sueños"), Some("TREASURE_TRIBAL_RARITY2"));
        assert_eq!(find_id("Pergamino corrompido"), Some("TREASURE_KNOWLEDGE_RARITY1"));
        assert_eq!(find_id("Simple juguete de piedra"), Some("TREASURE_DECORATIVE_RARITY1"));
        assert_eq!(find_id("Cáliz de sangre"), Some("TREASURE_RITUAL_RARITY2"));
        assert_eq!(find_id("Hueso tallado del experto"), Some("T5_ARTEFACT_2H_BOW_KEEPER"));

        assert_eq!(report.suspicious_withdrawals.len(), 3);
        assert!(report.suspicious_withdrawals.iter().all(|w| w.clearing_sweep));
        assert!(report
            .suspicious_withdrawals
            .iter()
            .any(|w| w.item_id.as_deref() == Some("TREASURE_CEREMONIAL_RARITY2")));
    }

    #[test]
    fn trash_is_never_a_chest_debt() {
        let log = "timestamp,player,item_name,quantity,item_id,estimated_value
2026-12-31 23:56:00,Mara,Basura T5,2,T5_TRASH,999
2026-12-31 23:56:01,Mara,Trash,1,T6_TRASH,500
2026-12-31 23:56:02,Mara,T7_TRASH,1,T7_TRASH,800
2026-12-31 23:56:03,Mara,Other,5,T8_MOB_TRASH,400";
        let report = run_audit(&AuditInput {
            caller_batches: vec![CallerLootBatch {
                caller_name: "A".into(), events: parse_external_loot_log(log, "A").events,
            }],
            chest_entries: vec![], death_losses: vec![], resolutions: vec![], guild_members: vec![],
            price_overrides: HashMap::new(), dedupe_window_secs: 5,
        });
        assert!(report.items.is_empty());
        assert_eq!(report.counts_by_status.missing, 0);
        assert_eq!(report.total_estimated_missing_silver, 0);
    }

    #[test]
    fn spanish_zvz_deposits_match_live_ids_and_separate_grades() {
        let cases = [
            ("Huargo", "T6_MOUNT_DIREWOLF", 0, 1),
            ("Túnica de pureza del maestro", "T6_ARMOR_CLOTH_AVALON@3", 3, 5),
            ("Armadura de demonio del gran maestro", "T7_ARMOR_PLATE_HELL@2", 2, 4),
            ("Bastón enraizado del experto", "T5_2H_SHAPESHIFTER_SET2@3", 3, 3),
            ("Gorro de asesino del maestro", "T6_HEAD_LEATHER_SET3", 0, 2),
        ];
        let mut loot = String::from("timestamp,player,item_name,quantity,item_id,enchantment,quality,estimated_value");
        let mut log = String::from("Fecha	Jugador	Objeto	Encantamiento	Calidad	Cantidad");
        for (name, id, level, quality) in cases {
            assert_eq!(chest_item_id(name, level).as_deref(), Some(id));
            let suffix = if level > 0 { format!(" .{level}") } else { String::new() };
            loot.push_str(&format!("\n2026-12-30 20:10:00,Mara,{name}{suffix},1,{id},{level},{quality},100"));
            log.push_str(&format!("\n2026-12-30 20:15:00\tMara\t{name}\t{level}\t{quality}\t1"));
        }
        let report = run_audit(&AuditInput {
            caller_batches: vec![CallerLootBatch {
                caller_name: "A".into(), events: parse_external_loot_log(&loot, "A").events,
            }],
            chest_entries: parse_chest_log(&log).entries,
            death_losses: vec![], resolutions: vec![], guild_members: vec![],
            price_overrides: HashMap::new(), dedupe_window_secs: 5,
        });
        assert_eq!(report.items.len(), cases.len());
        for (_, id, level, quality) in cases {
            let item = report.items.iter().find(|i| i.item_id.as_deref() == Some(id)).unwrap();
            assert_eq!((item.enchantment, item.quality), (level, quality));
            assert_eq!((item.quantity_looted, item.quantity_deposited, item.quantity_missing), (1, 1, 0));
        }
    }

    #[test]
    fn combat_loss_mark_and_undo_restores_exact_pending_state() {
        let loot = parse_external_loot_log(
            "timestamp,player,item_name,quantity,item_id,enchantment,quality,estimated_value\n\
            2026-04-20 19:00:00,Kaelia,Dagger,1,T8_MAIN_DAGGER@1,1,3,1895000",
            "Live",
        );
        let base = AuditInput {
            caller_batches: vec![CallerLootBatch {
                caller_name: "Live".into(),
                events: loot.events,
            }],
            chest_entries: vec![],
            death_losses: vec![],
            resolutions: vec![],
            guild_members: vec!["Kaelia".into()],
            price_overrides: HashMap::new(),
            dedupe_window_secs: 5,
        };

        let before = run_audit(&base);
        assert_eq!(before.total_estimated_missing_silver, 1_895_000);
        assert_eq!(before.players[0].total_missing, 1);
        assert_eq!(before.items[0].status, AuditItemStatus::Missing);

        // Mark lost in combat
        let mut marked = base.clone();
        marked.death_losses.push(DeathLossEntry {
            player: "Kaelia".into(),
            item_id: Some("T8_MAIN_DAGGER@1".into()),
            item_name: "Dagger".into(),
            enchantment: 1,
            quality: 3,
            quantity: 1,
            kill_event_id: None,
        });
        let after_mark = run_audit(&marked);
        assert_eq!(after_mark.total_estimated_missing_silver, 0);
        assert_eq!(after_mark.players[0].total_missing, 0);
        assert_eq!(after_mark.players[0].total_lost_on_death, 1);
        assert_eq!(after_mark.items[0].quantity_lost_on_death, 1);
        assert_eq!(after_mark.items[0].status, AuditItemStatus::LostOnDeath);

        // Undo combat loss -> restores exact original pending state & missing silver
        let mut undone = marked;
        undone.death_losses.clear();
        let after_undo = run_audit(&undone);
        assert_eq!(after_undo.total_estimated_missing_silver, before.total_estimated_missing_silver);
        assert_eq!(after_undo.players[0].total_missing, before.players[0].total_missing);
        assert_eq!(after_undo.players[0].total_lost_on_death, 0);
        assert_eq!(after_undo.items[0].quantity_missing, 1);
        assert_eq!(after_undo.items[0].quantity_lost_on_death, 0);
        assert_eq!(after_undo.items[0].estimated_missing_value, 1_895_000);
        assert_eq!(after_undo.items[0].status, AuditItemStatus::Missing);
    }
}
