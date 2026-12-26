use std::collections::{BTreeMap, HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::economy::chest_parser::{normalize_key, ChestLogEntry, ExternalLootEvent};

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
    pub enchantment: u8,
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
    pub enchantment: u8,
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
    pub items: Vec<AuditItemRecord>,
    pub players: Vec<PlayerAuditSummary>,
    pub suspicious_withdrawals: Vec<SuspiciousWithdrawal>,
    pub counts_by_status: AuditStatusCounts,
    pub total_estimated_missing_silver: i64,
}

pub fn make_item_key(item_name: &str, enchantment: u8) -> String {
    format!("{}@{}", normalize_key(item_name), enchantment)
}

/// Merges external loot logs from multiple callers, deduplicating identical pickups
/// observed by different callers within `dedupe_window_secs`.
pub fn merge_caller_logs(
    batches: &[CallerLootBatch],
    dedupe_window_secs: i64,
) -> (Vec<MergedLootEvent>, MergeSummary) {
    let window = dedupe_window_secs.max(0);
    let mut merged: Vec<MergedLootEvent> = Vec::new();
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

        for ev in &batch.events {
            total_raw_events += 1;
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

            let matching_idx = merged.iter().position(|existing| {
                // Never collapse two events from the same caller (a player can loot two stacks).
                if existing
                    .caller_sources
                    .iter()
                    .any(|c| normalize_key(c) == normalize_key(&ev_caller))
                {
                    return false;
                }
                if normalize_key(&existing.player) != ev_player {
                    return false;
                }
                if existing.quantity != ev.quantity {
                    return false;
                }
                let same_item = make_item_key(&existing.item_name, existing.enchantment)
                    == ev_item_key
                    || (existing.item_id.is_some()
                        && existing.item_id.as_deref().map(normalize_key)
                            == ev.item_id.as_deref().map(normalize_key));
                if !same_item {
                    return false;
                }
                let same_from = existing.looted_from.as_deref().map(normalize_key) == ev_from
                    || existing.looted_from.is_none()
                    || ev_from.is_none();
                if !same_from {
                    return false;
                }

                match (existing.epoch_secs, ev.epoch_secs) {
                    (Some(a), Some(b)) => (a - b).abs() <= window,
                    _ => existing.timestamp == ev.timestamp,
                }
            });

            if let Some(idx) = matching_idx {
                deduplicated_events += 1;
                let target = &mut merged[idx];
                target.caller_sources.push(ev_caller);
                if target.item_id.is_none() && ev.item_id.is_some() {
                    target.item_id = ev.item_id.clone();
                }
                if target.estimated_value == 0 && ev.estimated_value > 0 {
                    target.estimated_value = ev.estimated_value;
                }
            } else {
                merged.push(MergedLootEvent {
                    timestamp: ev.timestamp.clone(),
                    epoch_secs: ev.epoch_secs,
                    player: ev.player.clone(),
                    item_id: ev.item_id.clone(),
                    item_name: ev.item_name.clone(),
                    enchantment: ev.enchantment,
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
    quantity_looted: i64,
    estimated_unit_value: i64,
    caller_sources: Vec<String>,
}

#[derive(Default)]
struct ChestBucket {
    player_display: String,
    item_display: String,
    enchantment: u8,
    deposited: i64,
    withdrawn: i64,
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
    for ev in &merged_events {
        let p_key = normalize_key(&ev.player);
        let i_key = make_item_key(&ev.item_name, ev.enchantment);
        let bucket = loot_map
            .entry((p_key, i_key))
            .or_insert_with(|| LootBucket {
                player_display: ev.player.clone(),
                item_display: ev.item_name.clone(),
                item_id: ev.item_id.clone(),
                enchantment: ev.enchantment,
                ..Default::default()
            });
        bucket.quantity_looted += ev.quantity;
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
        let p_key = normalize_key(&entry.player);
        let i_key = make_item_key(&entry.item_name, entry.enchantment);
        let bucket = chest_map
            .entry((p_key, i_key))
            .or_insert_with(|| ChestBucket {
                player_display: entry.player.clone(),
                item_display: entry.item_name.clone(),
                enchantment: entry.enchantment,
                ..Default::default()
            });
        if entry.amount > 0 {
            bucket.deposited += entry.amount;
        } else if entry.amount < 0 {
            bucket.withdrawn += entry.amount.abs();
            bucket.last_withdrawal_ts = entry.timestamp.clone();
        }
    }

    // Detect suspicious net withdrawals from the chest tab.
    let mut suspicious_withdrawals = Vec::new();
    let mut suspicious_count_by_player: HashMap<String, usize> = HashMap::new();
    for ((p_key, _), cb) in &chest_map {
        if cb.withdrawn > cb.deposited {
            let net_w = cb.withdrawn - cb.deposited;
            suspicious_withdrawals.push(SuspiciousWithdrawal {
                player_name: cb.player_display.clone(),
                item_name: cb.item_display.clone(),
                enchantment: cb.enchantment,
                net_withdrawn: net_w,
                timestamp: cb.last_withdrawal_ts.clone(),
            });
            *suspicious_count_by_player.entry(p_key.clone()).or_insert(0) += 1;
        }
    }

    // 3. Aggregate death losses per (player_norm, key).
    let mut death_by_item_key: HashMap<(String, String), i64> = HashMap::new();
    let mut death_by_item_id: HashMap<(String, String), i64> = HashMap::new();
    for loss in &input.death_losses {
        if loss.quantity <= 0 {
            continue;
        }
        let p_key = normalize_key(&loss.player);
        let i_key = make_item_key(&loss.item_name, loss.enchantment);
        *death_by_item_key.entry((p_key.clone(), i_key)).or_insert(0) += loss.quantity;
        if let Some(ref id) = loss.item_id {
            *death_by_item_id
                .entry((p_key, normalize_key(id)))
                .or_insert(0) += loss.quantity;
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
        entry.0 += res.quantity;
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

    // If no external loot logs were supplied, surface chest deposits directly as audited deposits
    // so officers can still inspect Ctrl+V chest logs standalone.
    if loot_map.is_empty() {
        for ((p_key, i_key), cb) in &chest_map {
            let net_dep = (cb.deposited - cb.withdrawn).max(0);
            if net_dep == 0 && cb.withdrawn == 0 {
                continue;
            }
            let status = if cb.withdrawn > cb.deposited {
                AuditItemStatus::Missing
            } else {
                AuditItemStatus::Deposited
            };
            let missing_qty = (cb.withdrawn - cb.deposited).max(0);
            let unit_val = price_overrides_norm.get(&i_key.to_lowercase()).copied().unwrap_or(0);
            let missing_val = missing_qty.saturating_mul(unit_val);
            match status {
                AuditItemStatus::Deposited => counts_by_status.deposited += 1,
                AuditItemStatus::Missing => counts_by_status.missing += 1,
                _ => {}
            }
            total_estimated_missing_silver =
                total_estimated_missing_silver.saturating_add(missing_val);

            items.push(AuditItemRecord {
                item_key: i_key.clone(),
                player_name: cb.player_display.clone(),
                item_name: cb.item_display.clone(),
                item_id: None,
                enchantment: cb.enchantment,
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
            p_summary.total_deposited += net_dep;
            p_summary.total_missing += missing_qty;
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
        let net_deposited = (raw_dep - raw_withdrawn).max(0);

        let available_death = death_by_item_key
            .get(&(p_key.clone(), i_key.clone()))
            .copied()
            .unwrap_or(0)
            .max(
                loot.item_id
                    .as_deref()
                    .and_then(|id| {
                        death_by_item_id
                            .get(&(p_key.clone(), normalize_key(id)))
                            .copied()
                    })
                    .unwrap_or(0),
            );

        // Match resolution by exact item_key, bare item_name, or item_id.
        let mut resolved_available = 0i64;
        let mut notes_vec = Vec::new();
        let candidate_res_keys: Vec<String> = {
            let mut ks = vec![i_key.clone(), normalize_key(&loot.item_display)];
            if let Some(ref id) = loot.item_id {
                ks.push(normalize_key(id));
            }
            ks
        };
        for rk in candidate_res_keys {
            if let Some((qty, notes)) = resolution_map.get(&(p_key.clone(), rk)) {
                resolved_available += *qty;
                notes_vec.extend(notes.iter().cloned());
            }
        }

        let covered_by_deposit = loot.quantity_looted.min(net_deposited);
        let rem_after_deposit = loot.quantity_looted - covered_by_deposit;

        let covered_by_death = rem_after_deposit.min(available_death);
        let rem_after_death = rem_after_deposit - covered_by_death;

        let covered_by_resolution = rem_after_death.min(resolved_available);
        let missing = rem_after_death - covered_by_resolution;

        let status = if missing > 0 {
            counts_by_status.missing += 1;
            AuditItemStatus::Missing
        } else if covered_by_resolution > 0 {
            counts_by_status.resolved += 1;
            AuditItemStatus::Resolved
        } else if covered_by_death > 0 {
            counts_by_status.lost_on_death += 1;
            AuditItemStatus::LostOnDeath
        } else {
            counts_by_status.deposited += 1;
            AuditItemStatus::Deposited
        };

        let unit_value = loot
            .item_id
            .as_deref()
            .and_then(|id| price_overrides_norm.get(&normalize_key(id)).copied())
            .or_else(|| price_overrides_norm.get(&i_key).copied())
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

        p_summary.total_looted += loot.quantity_looted;
        p_summary.total_deposited += covered_by_deposit;
        p_summary.total_lost_on_death += covered_by_death;
        p_summary.total_resolved += covered_by_resolution;
        p_summary.total_missing += missing;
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

        items.push(AuditItemRecord {
            item_key: i_key,
            player_name: loot.player_display,
            item_name: loot.item_display,
            item_id: loot.item_id,
            enchantment: loot.enchantment,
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
}
